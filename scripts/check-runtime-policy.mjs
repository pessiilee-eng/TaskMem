#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync } from 'node:fs';
import { isAbsolute, posix, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const runtimePrefixes = ['package/bin/', 'package/lib/', 'package/adapters/'];
const runtimeExtensions = /\.(?:[cm]?js|sh)$/;
const networkModules = '(?:node:)?(?:http|https|http2|net|tls|dgram|dns)(?:\/promises)?';
const forbiddenCommands = new Set(['curl', 'wget', 'nc', 'ssh', 'scp', 'socat']);
const commandToken = /[^\s;&|()<>="'`]+/g;
const javascriptTokenGap = String.raw`(?:(?:\s+)|(?:\/\*(?:[^*]|\*(?!\/))*\*\/)|(?:\/\/[^\r\n\u2028\u2029]*(?:\r\n|[\r\n\u2028\u2029]|$)))*`;
const javascriptDirectMemberAccess = `${javascriptTokenGap}(?:\\?\\.|\\.)${javascriptTokenGap}`;
const javascriptComputedMemberAccess = `${javascriptTokenGap}(?:\\?\\.${javascriptTokenGap}\\[|\\[)${javascriptTokenGap}`;
const trailingJavascriptTokenGap = new RegExp(`${javascriptTokenGap}$`);
const groupingPrefixKeywords = new Set([
  'await', 'case', 'default', 'delete', 'do', 'else', 'extends', 'in',
  'instanceof', 'new', 'of', 'return', 'throw', 'typeof', 'void', 'yield',
]);
const regexPrefixKeywords = new Set([
  'await', 'case', 'default', 'delete', 'do', 'else', 'extends', 'in', 'instanceof', 'new', 'of',
  'return', 'throw', 'typeof', 'void', 'yield',
]);
const controlHeaderKeywords = new Set(['if', 'while', 'for', 'with']);
const groupingExpressionEnding = /[A-Za-z0-9_$.)\]}"'`]/;
const fixedTemplateExpression = new RegExp(`^${javascriptTokenGap}(['"])([^'"\\\\]*)\\1${javascriptTokenGap}$`);

function fail(message) { throw new Error(message); }

function tar(tarball, operation, entries = []) {
  const result = spawnSync('tar', [operation, tarball, ...(entries.length ? ['--', ...entries] : [])], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  if (result.status !== 0) fail(result.stderr || result.stdout || 'Unable to inspect tarball');
  return result.stdout;
}

function archiveEntries(tarball) {
  const names = tar(tarball, '-tzf').split('\n').filter(Boolean);
  const verbose = tar(tarball, '-tvzf').split('\n').filter(Boolean);
  if (names.length !== verbose.length) fail('Tarball entry listing is ambiguous');
  return names.map((name, index) => {
    if (name.startsWith('/') || isAbsolute(name) || name.includes('\\')) fail(`Unsafe tarball path: ${name}`);
    const normalized = posix.normalize(name).replace(/\/$/, '');
    if (normalized !== name.replace(/\/$/, '')) fail(`Unsafe tarball path: ${name}`);
    if (!name.startsWith('package/') && name !== 'package') fail(`Tarball entry is outside package/: ${name}`);
    if (name.split('/').includes('..')) fail(`Unsafe tarball path: ${name}`);
    const type = verbose[index][0];
    if (!['-', 'd'].includes(type)) fail(`Tarball contains a non-regular entry: ${name}`);
    return { name, type };
  });
}

function allowsTransparentGrouping(input, offset) {
  const prefix = input.slice(0, offset).replace(trailingJavascriptTokenGap, '');
  if (!prefix || !groupingExpressionEnding.test(prefix.at(-1))) return true;
  const keyword = prefix.match(/[A-Za-z_$][A-Za-z0-9_$]*$/)?.[0];
  if (!groupingPrefixKeywords.has(keyword)) return false;
  const beforeKeyword = prefix.slice(0, -keyword.length).replace(trailingJavascriptTokenGap, '');
  return !/[.#]$/.test(beforeKeyword);
}

function expandedLiterals(source) {
  let expanded = source;
  const groupedSimpleLiteral = new RegExp(`\\(${javascriptTokenGap}(['"])([^'"\\\\]*)\\1${javascriptTokenGap}\\)`, 'g');
  const concatenated = new RegExp(`(['"])([^'"\\\\]*)\\1${javascriptTokenGap}\\+${javascriptTokenGap}(['"])([^'"\\\\]*)\\3`, 'g');
  let previous;
  do {
    previous = expanded;
    expanded = expanded.replace(groupedSimpleLiteral, (all, quote, value, offset, input) => {
      return allowsTransparentGrouping(input, offset) ? `${quote}${value}${quote}` : all;
    });
    expanded = expanded.replace(concatenated, (_all, quote, left, _rightQuote, right) => `${quote}${left}${right}${quote}`);
  } while (expanded !== previous);
  return expanded;
}

function expandedTemplateSubstitutions(surface) {
  const fixedSubstitution = new RegExp(`\\$\\{${javascriptTokenGap}(['"])([^'"\\\\]*)\\1${javascriptTokenGap}\\}`, 'g');
  return surface.replace(fixedSubstitution, (all, _quote, value, offset, input) => {
    const escapes = input.slice(0, offset).match(/\\+$/)?.[0].length || 0;
    return escapes % 2 ? all : value;
  });
}

function isJavascriptLineTerminator(character) {
  return character === '\n' || character === '\r' || character === '\u2028' || character === '\u2029';
}

function skipJavascriptLineComment(source, index) {
  while (index < source.length && !isJavascriptLineTerminator(source[index])) index += 1;
  if (source[index] === '\r' && source[index + 1] === '\n') return index + 2;
  return Math.min(index + 1, source.length);
}

function skipJavascriptBlockComment(source, index) {
  const closer = source.indexOf('*/', index);
  return closer === -1 ? source.length : closer + 2;
}

function skipJavascriptString(source, index, quote) {
  index += 1;
  while (index < source.length) {
    if (source[index] === '\\') {
      index += source[index + 1] === '\r' && source[index + 2] === '\n' ? 3 : 2;
      continue;
    }
    if (source[index] === quote) return index + 1;
    if (isJavascriptLineTerminator(source[index])) return index;
    index += 1;
  }
  return source.length;
}

function skipJavascriptRegex(source, index) {
  let characterClass = false;
  index += 1;
  while (index < source.length) {
    const character = source[index];
    if (character === '\\') { index += 2; continue; }
    if (isJavascriptLineTerminator(character)) return index;
    if (character === '[') characterClass = true;
    else if (character === ']') characterClass = false;
    else if (character === '/' && !characterClass) {
      index += 1;
      while (/[A-Za-z]/.test(source[index] || '')) index += 1;
      return index;
    }
    index += 1;
  }
  return source.length;
}

function scanJavascriptToken(source, index, memberProperty) {
  const identifier = source.slice(index).match(/^[A-Za-z_$][A-Za-z0-9_$]*/)?.[0];
  if (identifier) {
    return {
      end: index + identifier.length,
      regexMayFollow: !memberProperty && regexPrefixKeywords.has(identifier),
      memberProperty: false,
      controlHeader: !memberProperty && controlHeaderKeywords.has(identifier),
    };
  }
  const number = source.slice(index).match(/^(?:\d[\dA-Za-z_.]*|\.[0-9][\dA-Za-z_.]*)/)?.[0];
  if (number) return { end: index + number.length, regexMayFollow: false, memberProperty: false, controlHeader: false };
  if (source.startsWith('...', index)) return { end: index + 3, regexMayFollow: true, memberProperty: false, controlHeader: false };
  const pair = source.slice(index, index + 2);
  if (pair === '?.') return { end: index + 2, regexMayFollow: false, memberProperty: true, controlHeader: false };
  if (pair === '++' || pair === '--') return { end: index + 2, regexMayFollow: false, memberProperty: false, controlHeader: false };
  return {
    end: index + 1,
    regexMayFollow: !/[)\]}.]/.test(source[index]),
    memberProperty: source[index] === '.',
    controlHeader: false,
  };
}

function scanTemplateSubstitution(source, index) {
  let braceDepth = 0;
  let nestedTemplate = false;
  let regexMayFollow = true;
  let memberProperty = false;
  let pendingControlHeader = false;
  const parentheses = [];
  while (index < source.length) {
    const character = source[index];
    if (/\s/.test(character)) { index += 1; continue; }
    if (character === "'" || character === '"') {
      index = skipJavascriptString(source, index, character);
      regexMayFollow = false;
      memberProperty = false;
      pendingControlHeader = false;
      continue;
    }
    if (character === '/' && source[index + 1] === '/') {
      index = skipJavascriptLineComment(source, index + 2);
      continue;
    }
    if (character === '/' && source[index + 1] === '*') {
      index = skipJavascriptBlockComment(source, index + 2);
      continue;
    }
    if (character === '/' && regexMayFollow) {
      index = skipJavascriptRegex(source, index);
      regexMayFollow = false;
      memberProperty = false;
      pendingControlHeader = false;
      continue;
    }
    if (character === '`') {
      const nested = scanTemplateLiteral(source, index);
      nestedTemplate = true;
      index = nested.end;
      regexMayFollow = false;
      memberProperty = false;
      pendingControlHeader = false;
      continue;
    }
    if (character === '{') {
      braceDepth += 1;
      index += 1;
      regexMayFollow = true;
      memberProperty = false;
      pendingControlHeader = false;
      continue;
    }
    if (character === '}') {
      if (braceDepth === 0) return { closed: true, end: index, nestedTemplate };
      braceDepth -= 1;
      index += 1;
      regexMayFollow = false;
      memberProperty = false;
      pendingControlHeader = false;
      continue;
    }
    if (character === '(') {
      parentheses.push(pendingControlHeader);
      index += 1;
      regexMayFollow = true;
      memberProperty = false;
      pendingControlHeader = false;
      continue;
    }
    if (character === ')') {
      regexMayFollow = parentheses.pop() === true;
      index += 1;
      memberProperty = false;
      pendingControlHeader = false;
      continue;
    }
    const token = scanJavascriptToken(source, index, memberProperty);
    index = token.end;
    regexMayFollow = token.regexMayFollow;
    memberProperty = token.memberProperty;
    pendingControlHeader = token.controlHeader;
  }
  return { closed: false, end: source.length, nestedTemplate };
}

function scanTemplateLiteral(source, opener) {
  let index = opener + 1;
  let supported = true;
  while (index < source.length) {
    if (source[index] === '\\') { index += 2; continue; }
    if (source[index] === '`') {
      return { closed: true, end: index + 1, surface: source.slice(opener + 1, index), supported };
    }
    if (source[index] === '$' && source[index + 1] === '{') {
      const expressionStart = index + 2;
      const substitution = scanTemplateSubstitution(source, expressionStart);
      if (!substitution.closed) return { closed: false, end: source.length, supported: false };
      const expression = source.slice(expressionStart, substitution.end);
      if (substitution.nestedTemplate || !fixedTemplateExpression.test(expression)) supported = false;
      index = substitution.end + 1;
      continue;
    }
    index += 1;
  }
  return { closed: false, end: source.length, supported: false };
}

function templateLiteralSurfaces(source) {
  const surfaces = [];
  let index = 0;
  let regexMayFollow = true;
  let memberProperty = false;
  let pendingControlHeader = false;
  const parentheses = [];
  while (index < source.length) {
    const character = source[index];
    if (/\s/.test(character)) { index += 1; continue; }
    if (character === "'" || character === '"') {
      index = skipJavascriptString(source, index, character);
      regexMayFollow = false;
      memberProperty = false;
      pendingControlHeader = false;
      continue;
    }
    if (character === '/' && source[index + 1] === '/') {
      index = skipJavascriptLineComment(source, index + 2);
      continue;
    }
    if (character === '/' && source[index + 1] === '*') {
      index = skipJavascriptBlockComment(source, index + 2);
      continue;
    }
    if (character === '/' && regexMayFollow) {
      index = skipJavascriptRegex(source, index);
      regexMayFollow = false;
      memberProperty = false;
      pendingControlHeader = false;
      continue;
    }
    if (character === '\\') { index += 2; memberProperty = false; pendingControlHeader = false; continue; }
    if (character === '`') {
      const template = scanTemplateLiteral(source, index);
      if (template.closed && template.supported) surfaces.push(template.surface);
      index = template.end;
      regexMayFollow = false;
      memberProperty = false;
      pendingControlHeader = false;
      continue;
    }
    if (character === '(') {
      parentheses.push(pendingControlHeader);
      index += 1;
      regexMayFollow = true;
      memberProperty = false;
      pendingControlHeader = false;
      continue;
    }
    if (character === ')') {
      regexMayFollow = parentheses.pop() === true;
      index += 1;
      memberProperty = false;
      pendingControlHeader = false;
      continue;
    }
    const token = scanJavascriptToken(source, index, memberProperty);
    index = token.end;
    regexMayFollow = token.regexMayFollow;
    memberProperty = token.memberProperty;
    pendingControlHeader = token.controlHeader;
  }
  return surfaces;
}

function javascriptCommandSurfaces(source) {
  const expanded = expandedLiterals(source);
  const ordinary = [...expanded.matchAll(/(["'])((?:\\.|(?!\1)[^\\\r\n])*)\1/g)]
    .map(match => match[2]);
  const templates = templateLiteralSurfaces(expanded).map(expandedTemplateSubstitutions);
  return [...ordinary, ...templates];
}

function expandedKnownReceivers(source) {
  let expanded = source;
  const groupedKnownReceiver = new RegExp(`\\(${javascriptTokenGap}(process|Module|module|globalThis)${javascriptTokenGap}\\)`, 'g');
  let previous;
  do {
    previous = expanded;
    expanded = expanded.replace(groupedKnownReceiver, (all, receiver, offset, input) => {
      return allowsTransparentGrouping(input, offset) ? receiver : all;
    });
  } while (expanded !== previous);
  return expanded;
}

function normalizeLiteralShellWords(surface) {
  let normalized = surface;
  let previous;
  do {
    previous = normalized;
    normalized = normalized.replace(/\\([\\A-Za-z/"'])/g, '$1');
  } while (normalized !== previous);
  return normalized.replace(/\$(?=["'])/g, '').replace(/["']/g, '');
}

function knownShellReference(surface, offset, known) {
  const reference = surface.slice(offset).match(/^\$\{([A-Za-z_][A-Za-z0-9_]*)\}|^\$([A-Za-z_][A-Za-z0-9_]*)/);
  if (!reference) return null;
  const name = reference[1] || reference[2];
  if (!known.has(name)) return null;
  return { value: known.get(name), end: offset + reference[0].length };
}

function fixedShellWord(surface, known, stopAtWhitespace = false) {
  let value = '';
  let quote = null;
  let index = 0;
  while (index < surface.length) {
    const character = surface[index];
    if (quote === "'") {
      if (character === "'") quote = null;
      else value += character;
      index += 1;
      continue;
    }
    if (quote === '"') {
      if (character === '"') { quote = null; index += 1; continue; }
      if (character === '`') return null;
      if (character === '$') {
        const reference = knownShellReference(surface, index, known);
        if (!reference) return null;
        value += reference.value;
        index = reference.end;
        continue;
      }
      if (character === '\\') {
        if (index + 1 >= surface.length) return null;
        const escaped = surface[index + 1];
        value += /[$`"\\]/.test(escaped) ? escaped : `\\${escaped}`;
        index += 2;
        continue;
      }
      value += character;
      index += 1;
      continue;
    }
    if (/\s/.test(character)) return stopAtWhitespace ? { value, end: index } : null;
    if (character === "'" || character === '"') { quote = character; index += 1; continue; }
    if (character === '$') {
      const reference = knownShellReference(surface, index, known);
      if (!reference) return null;
      value += reference.value;
      index = reference.end;
      continue;
    }
    if (character === '`' || /[;&|<>()*?\[\]{}~]/.test(character)) return null;
    if (character === '\\') {
      if (index + 1 >= surface.length) return null;
      value += surface[index + 1];
      index += 2;
      continue;
    }
    value += character;
    index += 1;
  }
  return quote ? null : { value, end: index };
}

function straightLineShellCommandWords(source) {
  const known = new Map();
  const commands = [];
  let controlDepth = 0;
  for (const rawLine of source.split(/\r\n|[\n\r\u2028\u2029]/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const opensControl = /^(?:if|for|while|until|case|select)\b/.test(line)
      || /^(?:function\s+[A-Za-z_][A-Za-z0-9_]*(?:\s*\(\s*\))?|[A-Za-z_][A-Za-z0-9_]*\s*\(\s*\))\s*\{/.test(line)
      || line === '{' || line === '(';
    const closesControl = /^(?:fi|done|esac)\b/.test(line) || line === '}' || line === ')';
    if (controlDepth || opensControl) {
      if (opensControl) controlDepth += 1;
      if (closesControl && controlDepth) controlDepth -= 1;
      known.clear();
      continue;
    }
    const assignment = line.match(/^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
    if (assignment) {
      const [, name, right] = assignment;
      const resolved = fixedShellWord(right, known);
      if (resolved && resolved.end === right.length) known.set(name, resolved.value);
      else known.delete(name);
      continue;
    }
    const unsupportedAssignment = line.match(/^([A-Za-z_][A-Za-z0-9_]*)(?:\+|\[[^\]]*\])?=/);
    if (unsupportedAssignment) { known.delete(unsupportedAssignment[1]); continue; }
    const unset = line.match(/^unset(?:\s+--)?((?:\s+[A-Za-z_][A-Za-z0-9_]*)+)\s*$/);
    if (unset) {
      for (const name of unset[1].trim().split(/\s+/)) known.delete(name);
      continue;
    }
    if (/^unset\b/.test(line)) { known.clear(); continue; }
    const command = fixedShellWord(line, known, true);
    if (command?.value) commands.push(command.value);
    known.clear();
  }
  return commands;
}

function commandViolations(path, source) {
  const violations = [];
  for (const match of source.matchAll(/\\(?:\r\n|[\n\r\u2028\u2029])/g)) {
    violations.push({ path, rule: 'command-obfuscation', match: match[0] });
  }
  const surfaces = path.endsWith('.sh')
    ? [source, ...straightLineShellCommandWords(source)]
    : javascriptCommandSurfaces(source);
  for (const surface of surfaces) {
    for (const match of surface.matchAll(/\$'/g)) {
      violations.push({ path, rule: 'command-obfuscation', match: match[0] });
    }
    const commandSurface = normalizeLiteralShellWords(surface);
    for (const match of commandSurface.matchAll(commandToken)) {
      const token = match[0];
      const basename = token.slice(token.lastIndexOf('/') + 1);
      const normalizedBasename = basename.replace(/[A-Z]/g, character => String.fromCharCode(character.charCodeAt(0) + 32));
      if (forbiddenCommands.has(normalizedBasename)) {
        violations.push({ path, rule: 'network-command', match: token });
      }
    }
  }
  return violations;
}

function scanSource(path, source) {
  const violations = commandViolations(path, source);
  if (path.endsWith('.sh')) return violations;
  const expanded = expandedKnownReceivers(expandedLiterals(source));
  const escapeSurface = expanded.replaceAll(String.raw`/[\u0000-\u001f\u007f]/u`, '');
  for (const match of escapeSurface.matchAll(/\\(?:u(?:[0-9a-fA-F]{4}|\{[0-9a-fA-F]{1,6}\})|x[0-9a-fA-F]{2})/g)) {
    violations.push({ path, rule: 'javascript-escape-obfuscation', match: match[0] });
  }
  const checks = [
    ['network-module', new RegExp(`(?:from${javascriptTokenGap}|import${javascriptTokenGap}(?:\\(${javascriptTokenGap})?|require${javascriptTokenGap}\\(${javascriptTokenGap})['\"]${networkModules}['\"]`, 'g')],
    ['network-global', new RegExp(`\\b(?:fetch|WebSocket|EventSource)\\b|globalThis${javascriptComputedMemberAccess}['"](?:fetch|WebSocket|EventSource)['"]${javascriptTokenGap}\\]`, 'g')],
    ['commonjs-loader-capability', /\brequire\b/g],
    ['module-loader-factory', /\bcreateRequire\b/g],
    ['builtin-module-loader', new RegExp(`\\b(?:process${javascriptDirectMemberAccess})?getBuiltinModule\\b`, 'g')],
    ['node-internal-binding', new RegExp(`\\bprocess${javascriptDirectMemberAccess}(?:binding|_linkedBinding|dlopen|mainModule)\\b`, 'g')],
    ['node-module-loader', new RegExp(`\\b(?:Module|module)${javascriptDirectMemberAccess}`, 'g')],
    ['runtime-code-generation', new RegExp(`\\b(?:eval|Function)\\b|${javascriptDirectMemberAccess}constructor\\b`, 'g')],
    ['computed-capability-access', new RegExp(`\\b(?:process|Module|module|globalThis)${javascriptComputedMemberAccess}`, 'g')],
  ];
  for (const [rule, pattern] of checks) {
    for (const match of expanded.matchAll(pattern)) violations.push({ path, rule, match: match[0] });
  }
  const dynamicModuleCall = new RegExp(`\\b(import|require)${javascriptTokenGap}\\(${javascriptTokenGap}([\\s\\S]*?)\\)`, 'g');
  for (const match of expanded.matchAll(dynamicModuleCall)) {
    const argument = match[2].trim();
    if (!/^(['"])[A-Za-z0-9_@./:-]+\1$/.test(argument)) {
      violations.push({ path, rule: 'dynamic-module-construction', match: match[0] });
    }
  }
  return violations;
}

export function checkRuntimePolicy(tarballPath) {
  const tarball = resolve(tarballPath);
  if (!existsSync(tarball)) fail(`Tarball does not exist: ${tarball}`);
  const entry = lstatSync(tarball);
  if (entry.isSymbolicLink() || !entry.isFile()) fail(`Tarball must be a regular file: ${tarball}`);
  const entries = archiveEntries(tarball);
  const runtime = entries.filter(item => item.type === '-' && runtimePrefixes.some(prefix => item.name.startsWith(prefix)) && runtimeExtensions.test(item.name));
  const violations = [];
  for (const item of runtime) {
    const extracted = tar(tarball, '-xOzf', [item.name]);
    violations.push(...scanSource(item.name, extracted));
  }
  return { kind: 'taskmem.runtime-policy', ok: violations.length === 0, tarball, scanned_files: runtime.length, violations };
}

if (resolve(process.argv[1] || '') === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.length !== 3) fail('Usage: check-runtime-policy.mjs <artifact.tgz>');
    const result = checkRuntimePolicy(process.argv[2]);
    process.stdout.write(`${JSON.stringify(result)}\n`);
    if (!result.ok) process.exitCode = 1;
  } catch (error) { process.stderr.write(`${error.message}\n`); process.exitCode = 1; }
}
