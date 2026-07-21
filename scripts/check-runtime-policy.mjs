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
const groupingExpressionEnding = /[A-Za-z0-9_$.)\]}"'`]/;
const fixedTemplateExpression = new RegExp(`^${javascriptTokenGap}(['"])([^'"\\\\]*)\\1${javascriptTokenGap}$`);
const ansiCNumericEscape = /\\{1,2}(?:x[0-9A-Fa-f]{2}|u[0-9A-Fa-f]{1,4}|U[0-9A-Fa-f]{1,8}|[0-7]{1,3})/;
const javascriptSyntaxTimeoutMs = 2_000;
const javascriptSyntaxMaxBuffer = 64 * 1024;
const javascriptAnalysisMaxCharacters = 100_000;
const javascriptTemplateWorkBudget = 200_000;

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

function consumeTemplateWork(work, amount = 1) {
  work.used += amount;
  return work.used <= javascriptTemplateWorkBudget;
}

function fixedTemplateSubstitution(source, opener, work) {
  const expressionStart = opener + 2;
  let index = expressionStart;
  let quote = null;
  while (index < source.length) {
    if (!consumeTemplateWork(work)) return { exhausted: true };
    const character = source[index];
    if (quote) {
      if (character === '\\') {
        if (!consumeTemplateWork(work)) return { exhausted: true };
        index += 2;
      } else {
        index += 1;
        if (character === quote) quote = null;
      }
      continue;
    }
    if (character === "'" || character === '"') { quote = character; index += 1; continue; }
    if (source.startsWith('//', index)) {
      index += 2;
      while (index < source.length && !/[\r\n\u2028\u2029]/.test(source[index])) {
        if (!consumeTemplateWork(work)) return { exhausted: true };
        index += 1;
      }
      continue;
    }
    if (source.startsWith('/*', index)) {
      const closer = source.indexOf('*/', index + 2);
      if (closer === -1) return { supported: false, end: opener + 2 };
      if (!consumeTemplateWork(work, closer + 2 - index)) return { exhausted: true };
      index = closer + 2;
      continue;
    }
    if (character === '`' || character === '{') return { supported: false, end: opener + 2 };
    if (character === '}') {
      const expression = expandedLiterals(source.slice(expressionStart, index));
      const fixed = fixedTemplateExpression.exec(expression);
      return fixed
        ? { supported: true, end: index + 1, value: fixed[2] }
        : { supported: false, end: index + 1 };
    }
    index += 1;
  }
  return { supported: false, end: opener + 2 };
}

function scanFixedTemplateCandidate(source, opener, work) {
  let index = opener + 1;
  let segmentStart = index;
  let surface = '';
  let supported = true;
  while (index < source.length) {
    if (!consumeTemplateWork(work)) return { exhausted: true };
    const character = source[index];
    if (character === '\\') {
      if (!consumeTemplateWork(work)) return { exhausted: true };
      index += 2;
      continue;
    }
    if (character === '`') {
      if (supported) surface += source.slice(segmentStart, index);
      return { closed: true, supported, surface };
    }
    if (character === '$' && source[index + 1] === '{') {
      const substitution = fixedTemplateSubstitution(source, index, work);
      if (substitution.exhausted) return substitution;
      if (substitution.supported && supported) {
        surface += source.slice(segmentStart, index) + substitution.value;
        segmentStart = substitution.end;
      } else {
        supported = false;
      }
      index = substitution.end;
      continue;
    }
    index += 1;
  }
  return { closed: false, supported: false };
}

function independentTemplateSurfaces(source) {
  if (source.length > javascriptAnalysisMaxCharacters) return { exhausted: true, surfaces: [] };
  const work = { used: 0 };
  const surfaces = [];
  let backslashes = 0;
  for (let index = 0; index < source.length; index += 1) {
    if (!consumeTemplateWork(work)) return { exhausted: true, surfaces: [] };
    const character = source[index];
    if (character === '`' && backslashes % 2 === 0) {
      const candidate = scanFixedTemplateCandidate(source, index, work);
      if (candidate.exhausted) return { exhausted: true, surfaces: [] };
      if (candidate.closed && candidate.supported) surfaces.push(candidate.surface);
    }
    backslashes = character === '\\' ? backslashes + 1 : 0;
  }
  return { exhausted: false, surfaces };
}

function javascriptCommandSurfaces(source) {
  const templates = independentTemplateSurfaces(source);
  if (templates.exhausted) return templates;
  const expanded = expandedLiterals(source);
  const ordinary = [...expanded.matchAll(/(["'])((?:\\.|(?!\1)[^\\\r\n])*)\1/g)]
    .map(match => match[2]);
  return {
    exhausted: false,
    surfaces: [
      ...ordinary.map(value => ({ value, broadObfuscation: true })),
      ...templates.surfaces.map(value => ({ value, broadObfuscation: false })),
    ],
  };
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
  const javascriptSurfaces = path.endsWith('.sh') ? null : javascriptCommandSurfaces(source);
  if (javascriptSurfaces?.exhausted) {
    return [{ path, rule: 'javascript-analysis', match: 'budget-exhausted' }];
  }
  const violations = [];
  for (const match of source.matchAll(/\\(?:\r\n|[\n\r\u2028\u2029])/g)) {
    violations.push({ path, rule: 'command-obfuscation', match: match[0] });
  }
  const surfaces = path.endsWith('.sh')
    ? [source, ...straightLineShellCommandWords(source)].map(value => ({ value, broadObfuscation: true }))
    : javascriptSurfaces.surfaces;
  for (const surface of surfaces) {
    const obfuscatedOffsets = new Set();
    if (surface.broadObfuscation) {
      for (const match of surface.value.matchAll(/\$'/g)) obfuscatedOffsets.add(match.index);
    } else {
      for (const match of surface.value.matchAll(/(?:^|[\s;&|()<>=])(\$')/g)) {
        obfuscatedOffsets.add(match.index + match[0].length - match[1].length);
      }
      for (const match of surface.value.matchAll(/\$'((?:\\.|[^'\\])*)'/g)) {
        if (ansiCNumericEscape.test(match[1])) obfuscatedOffsets.add(match.index);
      }
    }
    for (const offset of obfuscatedOffsets) {
      violations.push({ path, rule: 'command-obfuscation', match: surface.value.slice(offset, offset + 2) });
    }
    const commandSurface = normalizeLiteralShellWords(surface.value);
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

function javascriptGoal(path, packedRootType) {
  if (path.endsWith('.mjs')) return 'module';
  if (path.endsWith('.cjs')) return 'commonjs';
  if (!path.endsWith('.js')) return null;
  if (packedRootType === 'module' || packedRootType === 'commonjs') return packedRootType;
  return null;
}

function javascriptSyntaxViolation(path, source, packedRootType) {
  const goal = javascriptGoal(path, packedRootType);
  if (!goal) return { path, rule: 'javascript-analysis', match: 'unknown-goal' };
  const checked = spawnSync(process.execPath, ['--check', `--input-type=${goal}`, '-'], {
    input: source,
    encoding: 'utf8',
    timeout: javascriptSyntaxTimeoutMs,
    maxBuffer: javascriptSyntaxMaxBuffer,
    env: { ...process.env, NODE_OPTIONS: '' },
  });
  if (checked.status === 0) return null;
  if (checked.error?.code === 'ETIMEDOUT') return { path, rule: 'javascript-analysis', match: 'syntax-timeout' };
  if (checked.signal) return { path, rule: 'javascript-analysis', match: 'syntax-signal' };
  if (checked.error) return { path, rule: 'javascript-analysis', match: 'syntax-check-failed' };
  return { path, rule: 'javascript-syntax', match: 'invalid' };
}

function packedRootType(tarball, entries) {
  const metadata = entries.find(item => item.type === '-' && item.name === 'package/package.json');
  if (!metadata) return null;
  try {
    const type = JSON.parse(tar(tarball, '-xOzf', [metadata.name])).type;
    if (type === undefined || type === 'commonjs') return 'commonjs';
    if (type === 'module') return 'module';
    return null;
  } catch { return null; }
}

function scanSource(path, source, rootType) {
  if (!path.endsWith('.sh')) {
    const syntaxViolation = javascriptSyntaxViolation(path, source, rootType);
    if (syntaxViolation) return [syntaxViolation];
  }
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
  const rootType = packedRootType(tarball, entries);
  const violations = [];
  for (const item of runtime) {
    const extracted = tar(tarball, '-xOzf', [item.name]);
    violations.push(...scanSource(item.name, extracted, rootType));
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
