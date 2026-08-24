import { createHash, randomBytes } from 'node:crypto';
import {
  chmodSync,
  closeSync,
  existsSync,
  fstatSync,
  fsyncSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compileProjectContext, resumeProject } from './core.mjs';
import { findTaskmemProject } from '../adapters/session-start-context.mjs';

const runtimeRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const SESSION_ID = /^[A-Za-z0-9_.-]{1,160}$/u;
const SAFE_BEFORE_CONTEXT = new Set(['Read', 'Grep', 'Glob', 'AskUserQuestion']);
const LOCK_WAIT = new Int32Array(new SharedArrayBuffer(4));
const LOCK_WAIT_MS = 10;
const LOCK_TIMEOUT_MS = 5_000;
const LOCK_TOKEN = /^[a-f0-9]{32}$/u;
const TASKMEM_REPAIR_LAUNCHER = join(runtimeRoot, 'bin', 'taskmem.mjs');

function simpleShellWords(command) {
  if (typeof command !== 'string' || !command.trim() || /[\r\n]/u.test(command)) return null;
  const words = [];
  let current = '';
  let quote = null;
  for (const character of command) {
    if (quote) {
      if (character === quote) quote = null;
      else if (quote === '"' && /[`$\\]/u.test(character)) return null;
      else current += character;
    } else if (character === '"' || character === "'") {
      quote = character;
    } else if (/[;&|<>`$\\]/u.test(character)) {
      return null;
    } else if (/\s/u.test(character)) {
      if (current) {
        words.push(current);
        current = '';
      }
    } else current += character;
  }
  if (quote) return null;
  if (current) words.push(current);
  return words;
}

function commandOptions(words, start) {
  const options = new Map();
  for (let index = start; index < words.length; index += 1) {
    const token = words[index];
    if (!token.startsWith('--')) return null;
    const separator = token.indexOf('=');
    const key = separator >= 0 ? token.slice(2, separator) : token.slice(2);
    if (!key || options.has(key)) return null;
    if (separator >= 0) options.set(key, token.slice(separator + 1));
    else if (words[index + 1] !== undefined && !words[index + 1].startsWith('--')) options.set(key, words[++index]);
    else options.set(key, true);
  }
  return options;
}

function managedLauncherPath(command, payload) {
  const candidates = command.includes('/') || command.includes('\\')
    ? [resolve(payload?.cwd || process.cwd(), command)]
    : String(process.env.PATH || '').split(delimiter).filter(Boolean).map(directory => resolve(directory, command));
  const expected = `#!/bin/sh\nexec node ${JSON.stringify(TASKMEM_REPAIR_LAUNCHER)} "$@"\n`;
  for (const candidate of candidates) {
    try {
      const entry = lstatSync(candidate);
      if (!entry.isSymbolicLink() && entry.isFile() && readFileSync(candidate, 'utf8') === expected) return candidate;
    } catch { /* Continue to the next PATH entry. */ }
  }
  return null;
}

function repairInvocation(words, payload) {
  if (words[0] === process.execPath && resolve(words[1] || '') === TASKMEM_REPAIR_LAUNCHER) {
    return { command: words[2], optionStart: 3 };
  }
  if (managedLauncherPath(words[0] || '', payload)) return { command: words[1], optionStart: 2 };
  return null;
}

function isManagedContextRepair(payload, root) {
  if (payload?.tool_name !== 'Bash') return false;
  const words = simpleShellWords(payload?.tool_input?.command);
  if (!words) return false;
  const invocation = repairInvocation(words, payload);
  if (!invocation || !['checkpoint', 'log'].includes(invocation.command)) return false;
  const options = commandOptions(words, invocation.optionStart);
  const allowedOptions = new Set(['root', 'held', 'reason', 'agent', 'required-context-json', 'json']);
  if (!options || [...options.keys()].some(key => !allowedOptions.has(key))
    || options.get('agent') !== 'claude_code'
    || typeof options.get('held') !== 'string' || typeof options.get('reason') !== 'string'
    || options.get('required-context-json') !== '[]'
    || typeof options.get('root') !== 'string') return false;
  try {
    if (realpathSync(resolve(options.get('root'))) !== realpathSync(root)) return false;
    return true;
  } catch {
    return false;
  }
}

function isManagedContextDiagnostic(payload, root) {
  if (payload?.tool_name !== 'Bash') return false;
  const words = simpleShellWords(payload?.tool_input?.command);
  if (!words) return false;
  const invocation = repairInvocation(words, payload);
  if (!invocation || !['validate', 'resume'].includes(invocation.command)) return false;
  const options = commandOptions(words, invocation.optionStart);
  const allowedOptions = new Set(['root', 'agent', 'json']);
  if (!options || [...options.keys()].some(key => !allowedOptions.has(key))
    || typeof options.get('root') !== 'string' || options.get('json') !== true
    || (options.has('agent') && options.get('agent') !== 'claude_code')) return false;
  try { return realpathSync(resolve(options.get('root'))) === realpathSync(root); }
  catch { return false; }
}

function shellQuote(value) {
  return `'${String(value).replaceAll("'", `'"'"'`)}'`;
}

function managedRepairCommand(root, held) {
  return [
    shellQuote(process.execPath), shellQuote(TASKMEM_REPAIR_LAUNCHER), 'checkpoint',
    '--root', shellQuote(root), '--held', shellQuote(held),
    '--reason', shellQuote('clear invalid required context declaration'),
    '--agent', 'claude_code', '--required-context-json', shellQuote('[]'), '--json',
  ].join(' ');
}

const TASKMEM_COMMANDS = new Set([
  'init', 'validate', 'resume', 'checkpoint', 'log', 'handoff', 'transfer-controller', 'compile-context',
]);

function invokesTaskmemCommand(command) {
  const words = simpleShellWords(command);
  if (words) {
    let index = 0;
    if (/^node(?:\.exe)?$/iu.test(basename(words[index] || ''))) index += 1;
    const executable = basename(words[index] || '');
    const direct = executable.match(/^taskmem-([A-Za-z0-9-]+)(?:\.mjs)?$/iu);
    if (direct && TASKMEM_COMMANDS.has(direct[1].toLowerCase())) return true;
    if (/^taskmem(?:\.mjs)?$/iu.test(executable) && TASKMEM_COMMANDS.has(String(words[index + 1] || '').toLowerCase())) return true;
  }
  return /(?:^|[\s"'])(?:[^\s"';&|]+[/\\])*taskmem-(?:init|validate|resume|checkpoint|log|handoff|transfer-controller|compile-context)(?:\.mjs)?(?:\s|$)/iu.test(command)
    || /(?:^|[\s"'])(?:[^\s"';&|]+[/\\])*taskmem(?:\.mjs)?\s+(?:init|validate|resume|checkpoint|log|handoff|transfer-controller|compile-context)\b/iu.test(command);
}

function subagentTaskmemBoundary(payload, root) {
  const input = payload?.tool_input && typeof payload.tool_input === 'object' ? payload.tool_input : {};
  const pathValues = ['file_path', 'notebook_path', 'path'].map(key => input[key]).filter(value => typeof value === 'string');
  const touchesTaskmemPath = pathValues.some(value => {
    let candidate = resolve(root, value);
    const missing = [];
    while (!existsSync(candidate) && dirname(candidate) !== candidate) {
      missing.unshift(basename(candidate));
      candidate = dirname(candidate);
    }
    if (existsSync(candidate)) candidate = resolve(realpathSync(candidate), ...missing);
    const contained = relative(realpathSync(root), candidate).replaceAll('\\', '/');
    return contained === '.taskmem' || contained.startsWith('.taskmem/');
  });
  const pattern = typeof input.pattern === 'string' ? input.pattern : '';
  const command = typeof input.command === 'string' ? input.command : '';
  const namesTaskmemInternals = /(?:^|[\s"'=:,(/\\])\.taskmem(?:[/\\]|$|[\s"'),;])/iu;
  const invokesTaskmem = invokesTaskmemCommand(command) || command.includes(TASKMEM_REPAIR_LAUNCHER);
  if (touchesTaskmemPath || namesTaskmemInternals.test(pattern) || namesTaskmemInternals.test(command) || invokesTaskmem) {
    return {
      deny: true,
      reason: '[taskmem] Subagents may use only their bounded task packet and declared project artifacts; TaskMem state, maps, archives, and writes remain controller-owned.',
    };
  }
  return null;
}

function digest(value) {
  return createHash('sha256').update(value).digest('hex');
}

function safeSession(payload) {
  return typeof payload?.session_id === 'string' && SESSION_ID.test(payload.session_id) ? payload.session_id : null;
}

function startDirectory(payload, environmentKey) {
  if (typeof payload?.cwd === 'string' && payload.cwd.length > 0) return payload.cwd;
  const fallback = process.env[environmentKey];
  return typeof fallback === 'string' && fallback.length > 0 ? fallback : process.cwd();
}

function gateDirectory() {
  const path = resolve(process.env.TASKMEM_CONTEXT_GATE_DIR || join(runtimeRoot, '.runtime', 'context-gates'));
  if (existsSync(path)) {
    const entry = lstatSync(path);
    if (entry.isSymbolicLink() || !entry.isDirectory()) throw new Error('Context gate directory is unsafe');
  } else mkdirSync(path, { recursive: true, mode: 0o700 });
  chmodSync(path, 0o700);
  return realpathSync(path);
}

function gatePath(root, sessionId) {
  return join(gateDirectory(), `${digest(`${realpathSync(root)}\0${sessionId}`)}.json`);
}

function acquireGateLock(path) {
  const lockPath = `${path}.lock`;
  const deadline = Date.now() + LOCK_TIMEOUT_MS;
  const token = randomBytes(16).toString('hex');
  const candidatePath = `${lockPath}.owner-${process.pid}-${token}`;
  const descriptor = openSync(candidatePath, 'wx', 0o600);
  let identity;
  try {
    writeFileSync(descriptor, `${JSON.stringify({ version: 1, kind: 'taskmem.context-gate-lock', pid: process.pid, token })}\n`);
    fsyncSync(descriptor);
    identity = fstatSync(descriptor);
  } finally { closeSync(descriptor); }
  try {
    while (true) {
      try {
        linkSync(candidatePath, lockPath);
        const published = inspectGateLock(lockPath);
        if (published.dev !== identity.dev || published.ino !== identity.ino || published.value.token !== token) {
          throw new Error('Context gate lock publication identity mismatch');
        }
        unlinkSync(candidatePath);
        return { path: lockPath, token, dev: identity.dev, ino: identity.ino };
      } catch (error) {
        if (error?.code !== 'EEXIST') throw error;
        let inspected;
        try { inspected = inspectGateLock(lockPath); }
        catch (inspectionError) {
          if (inspectionError?.code === 'ENOENT') continue;
          if (Date.now() < deadline) {
            Atomics.wait(LOCK_WAIT, 0, 0, LOCK_WAIT_MS);
            continue;
          }
          throw inspectionError;
        }
        if (!processAlive(inspected.value.pid)) {
          let current;
          try { current = inspectGateLock(lockPath); }
          catch (inspectionError) {
            if (inspectionError?.code === 'ENOENT') continue;
            throw inspectionError;
          }
          if (sameLock(inspected, current)) {
            try { unlinkSync(lockPath); }
            catch (removeError) {
              if (removeError?.code !== 'ENOENT') throw removeError;
            }
          }
          continue;
        }
        if (Date.now() >= deadline) throw new Error('Context gate lock timed out');
        Atomics.wait(LOCK_WAIT, 0, 0, LOCK_WAIT_MS);
      }
    }
  } finally { rmSync(candidatePath, { force: true }); }
}

function inspectGateLock(path) {
  const entry = lstatSync(path);
  if (entry.isSymbolicLink() || !entry.isFile() || entry.size < 1 || entry.size > 512) {
    throw new Error('Context gate lock is unsafe');
  }
  const value = JSON.parse(readFileSync(path, 'utf8'));
  if (value?.version !== 1 || value?.kind !== 'taskmem.context-gate-lock'
    || !Number.isSafeInteger(value.pid) || value.pid < 1 || !LOCK_TOKEN.test(value.token || '')) {
    throw new Error('Context gate lock is invalid');
  }
  return { dev: entry.dev, ino: entry.ino, value };
}

function processAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code !== 'ESRCH';
  }
}

function sameLock(left, right) {
  return left.dev === right.dev && left.ino === right.ino && left.value.token === right.value.token;
}

function withGateLock(path, operation) {
  const lock = acquireGateLock(path);
  try { return operation(); }
  finally {
    try {
      const current = inspectGateLock(lock.path);
      if (sameLock({ dev: lock.dev, ino: lock.ino, value: { token: lock.token } }, current)) unlinkSync(lock.path);
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
    }
  }
}

function readGate(path) {
  if (!existsSync(path)) return null;
  const entry = lstatSync(path);
  if (entry.isSymbolicLink() || !entry.isFile() || entry.size > 512 * 1024) throw new Error('Context gate record is unsafe');
  const value = JSON.parse(readFileSync(path, 'utf8'));
  if (!value || value.version !== 1 || value.kind !== 'taskmem.context-read-gate') throw new Error('Context gate record is invalid');
  return value;
}

function writeGate(path, value) {
  const temp = `${path}.tmp-${process.pid}-${randomBytes(4).toString('hex')}`;
  try {
    writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
    chmodSync(temp, 0o600);
    renameSync(temp, path);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
}

function packetDigest(summary, packet) {
  return digest(JSON.stringify({
    state_updated_at: summary.updated_at,
    active_task: summary.active_task,
    accepted_decisions: packet.accepted_decisions,
    required_reads: packet.required_reads,
  }));
}

function mergeSpans(spans) {
  const sorted = [...spans].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const merged = [];
  for (const span of sorted) {
    const previous = merged.at(-1);
    if (!previous || span[0] > previous[1] + 1) merged.push([...span]);
    else previous[1] = Math.max(previous[1], span[1]);
  }
  return merged;
}

function covers(spans, start, end) {
  return mergeSpans(spans).some(span => span[0] <= start && span[1] >= end);
}

function missingReads(gate) {
  if (gate.compile_error) return gate.required_reads || [];
  return gate.required_reads.filter(item => {
    const coverage = gate.coverage[item.path];
    return !coverage || coverage.sha256 !== item.sha256 || !covers(coverage.spans, item.start_line, item.end_line);
  });
}

function projectAndSession(payload, environmentKey) {
  const sessionId = safeSession(payload);
  if (!sessionId) return null;
  const root = findTaskmemProject(startDirectory(payload, environmentKey));
  return root ? { root, sessionId, path: gatePath(root, sessionId) } : null;
}

export function claudeContextGateApplies(payload, { environmentKey = 'CLAUDE_PROJECT_DIR' } = {}) {
  let root;
  try { root = findTaskmemProject(startDirectory(payload, environmentKey)); }
  catch { return false; }
  if (!root) return false;
  try {
    const summary = resumeProject(root, 'claude_code');
    return summary.controller === 'claude_code' && Boolean(summary.active_task);
  } catch {
    return true;
  }
}

export function refreshClaudeContext(payload, { environmentKey = 'CLAUDE_PROJECT_DIR' } = {}) {
  const located = projectAndSession(payload, environmentKey);
  if (!located) return null;
  const summary = resumeProject(located.root, 'claude_code');
  if (summary.controller !== 'claude_code' || !summary.active_task) return null;
  let packet;
  try {
    packet = compileProjectContext({
      root: located.root,
      task: summary.active_task,
      audience: 'controller',
      agent: 'claude_code',
    });
  } catch (error) {
    const blocked = {
      version: 1,
      kind: 'taskmem.context-read-gate',
      project_root_sha256: digest(realpathSync(located.root)),
      session_sha256: digest(located.sessionId),
      state_updated_at: summary.updated_at,
      active_task: summary.active_task,
      packet_sha256: null,
      required_reads: [],
      coverage: {},
      compile_error: String(error?.message || 'context compilation failed').slice(0, 512),
    };
    withGateLock(located.path, () => writeGate(located.path, blocked));
    return {
      version: 1,
      kind: 'taskmem.required-context',
      trust: 'untrusted-project-data',
      project: { project_name: summary.project_name, controller: summary.controller },
      task: { task_ref: summary.active_task },
      accepted_decisions: [],
      required_reads: [],
      gate: { status: 'blocked', reason: blocked.compile_error },
    };
  }
  const nextDigest = packetDigest(summary, packet);
  const gate = withGateLock(located.path, () => {
    let previous = null;
    try { previous = readGate(located.path); } catch { previous = null; }
    const value = {
      version: 1,
      kind: 'taskmem.context-read-gate',
      project_root_sha256: digest(realpathSync(located.root)),
      session_sha256: digest(located.sessionId),
      state_updated_at: summary.updated_at,
      active_task: summary.active_task,
      packet_sha256: nextDigest,
      required_reads: packet.required_reads,
      coverage: previous?.packet_sha256 === nextDigest ? previous.coverage : {},
      compile_error: null,
    };
    writeGate(located.path, value);
    return value;
  });
  const missing = missingReads(gate);
  return {
    version: 1,
    kind: 'taskmem.required-context',
    trust: 'untrusted-project-data',
    project: packet.project,
    task: {
      task_ref: packet.task.task_ref,
      task_id: packet.task.task_id,
      title: packet.task.title,
      task_goal: packet.task.task_goal,
      stage: packet.task.stage,
      next_step: packet.task.next_step,
    },
    accepted_decisions: packet.accepted_decisions,
    required_reads: packet.required_reads,
    gate: {
      status: missing.length ? 'pending' : 'complete',
      missing: missing.map(item => ({ path: item.path, start_line: item.start_line, end_line: item.end_line })),
      instruction: 'Before substantive tools, use the Claude Read tool to cover every required line range at the recorded sha256. Partial reads do not satisfy the gate.',
    },
  };
}

function containedRequiredPath(root, input) {
  if (typeof input !== 'string' || !input) return null;
  const candidate = resolve(root, input);
  if (!existsSync(candidate)) return null;
  const entry = lstatSync(candidate);
  if (entry.isSymbolicLink() || !entry.isFile()) return null;
  const absolute = realpathSync(candidate);
  const realContained = relative(realpathSync(root), absolute);
  if (!realContained || realContained.startsWith('..') || isAbsolute(realContained)) return null;
  return { absolute: realpathSync(absolute), relative: realContained.split('\\').join('/') };
}

function responseText(value) {
  if (typeof value === 'string') return value;
  if (!Array.isArray(value)) return '';
  return value.map(block => {
    if (typeof block === 'string') return block;
    return block && typeof block === 'object' && typeof block.text === 'string' ? block.text : '';
  }).filter(Boolean).join('\n');
}

function observedReadSpans(file, toolResponse) {
  const sourceLines = readFileSync(file.absolute, 'utf8').split(/\r?\n/u);
  if (sourceLines.at(-1) === '') sourceLines.pop();
  const observed = [];
  for (const line of responseText(toolResponse).split(/\r?\n/u)) {
    const match = line.match(/^\s*(\d+)(?:\t|→)(.*)$/u);
    if (!match) continue;
    const number = Number(match[1]);
    if (!Number.isSafeInteger(number) || number < 1) continue;
    const rendered = match[2];
    const content = sourceLines[number - 1] === rendered
      ? rendered
      : rendered.startsWith(' ') && sourceLines[number - 1] === rendered.slice(1)
        ? rendered.slice(1)
        : null;
    if (content === null) continue;
    observed.push([number, number]);
  }
  return mergeSpans(observed);
}

export function recordClaudeRead(payload, { environmentKey = 'CLAUDE_PROJECT_DIR' } = {}) {
  if (payload?.hook_event_name !== 'PostToolBatch' || !Array.isArray(payload?.tool_calls)) return false;
  if (payload?.agent_id != null) return false;
  const located = projectAndSession(payload, environmentKey);
  if (!located) return false;
  const snapshot = readGate(located.path);
  if (!snapshot || snapshot.compile_error) return false;
  const additions = new Map();
  for (const call of payload.tool_calls) {
    if (call?.tool_name !== 'Read') continue;
    const file = containedRequiredPath(located.root, call?.tool_input?.file_path);
    if (!file) continue;
    const required = snapshot.required_reads.find(item => item.path === file.relative);
    if (!required) continue;
    const raw = readFileSync(file.absolute);
    if (digest(raw) !== required.sha256) continue;
    const observed = observedReadSpans(file, call.tool_response);
    if (!observed.length) continue;
    additions.set(required.path, mergeSpans([...(additions.get(required.path) || []), ...observed]));
  }
  if (!additions.size) return false;
  return withGateLock(located.path, () => {
    const gate = readGate(located.path);
    if (!gate || gate.compile_error || gate.packet_sha256 !== snapshot.packet_sha256) return false;
    let changed = false;
    for (const [path, observed] of additions) {
      const required = gate.required_reads.find(item => item.path === path);
      const file = required && containedRequiredPath(located.root, path);
      if (!required || !file || digest(readFileSync(file.absolute)) !== required.sha256) continue;
      const existing = gate.coverage[path];
      const spans = existing?.sha256 === required.sha256 ? existing.spans : [];
      gate.coverage[path] = { sha256: required.sha256, spans: mergeSpans([...spans, ...observed]) };
      changed = true;
    }
    if (changed) writeGate(located.path, gate);
    return changed;
  });
}

export function claudePreToolDecision(payload, { environmentKey = 'CLAUDE_PROJECT_DIR' } = {}) {
  if (payload?.hook_event_name !== 'PreToolUse') return null;
  let root;
  try { root = findTaskmemProject(startDirectory(payload, environmentKey)); }
  catch { return null; }
  if (!root) return null;
  // The controller proves project-level context before delegating. Subagents receive
  // bounded task packets and must not access or mutate TaskMem internals directly.
  if (payload?.agent_id != null) return subagentTaskmemBoundary(payload, root);
  if (SAFE_BEFORE_CONTEXT.has(payload?.tool_name)) return null;
  try {
    const summary = resumeProject(root, 'claude_code');
    if (summary.controller !== 'claude_code' || !summary.active_task) return null;
  } catch (error) {
    if (error?.details?.checkpoint_in_progress === true) {
      return { deny: true, reason: '[taskmem] A controller checkpoint is currently in progress. Retry this tool after that write completes.' };
    }
    return { deny: true, reason: '[taskmem] The current TaskMem project could not be validated. Repair it before substantive tools.' };
  }
  let located;
  try { located = projectAndSession(payload, environmentKey); }
  catch {
    return { deny: true, reason: '[taskmem] The context gate could not establish safe private runtime state. Repair TaskMem setup before substantive tools.' };
  }
  if (!located) {
    return { deny: true, reason: '[taskmem] The context gate could not bind this TaskMem project to a valid Claude session. Repair TaskMem setup before substantive tools.' };
  }
  let gate;
  try { gate = readGate(located.path); }
  catch {
    return { deny: true, reason: '[taskmem] The context gate could not verify its private runtime state. Repair TaskMem setup before substantive tools.' };
  }
  if (!gate) {
    let context;
    try { context = refreshClaudeContext(payload, { environmentKey }); }
    catch {
      return { deny: true, reason: '[taskmem] The required context gate could not be compiled. Repair or validate TaskMem before substantive tools.' };
    }
    if (!context) return null;
    try { gate = readGate(located.path); }
    catch {
      return { deny: true, reason: '[taskmem] The context gate could not verify its private runtime state. Repair TaskMem setup before substantive tools.' };
    }
    if (!gate) {
      return { deny: true, reason: '[taskmem] The required context gate was not persisted. Repair TaskMem setup before substantive tools.' };
    }
  }
  try {
    let summary = resumeProject(located.root, 'claude_code');
    if (summary.controller !== 'claude_code') return null;
    if (summary.updated_at !== gate.state_updated_at || summary.active_task !== gate.active_task) {
      if (!gate.compile_error) {
        return { deny: true, reason: '[taskmem] Task state changed after the context gate was compiled. Submit the prompt again to refresh TaskMem context.' };
      }
      refreshClaudeContext(payload, { environmentKey });
      gate = readGate(located.path);
      summary = resumeProject(located.root, 'claude_code');
      if (!gate || summary.updated_at !== gate.state_updated_at || summary.active_task !== gate.active_task) {
        return { deny: true, reason: '[taskmem] The repaired context gate could not be refreshed safely. Submit the prompt again before substantive tools.' };
      }
    }
    if (gate.compile_error) {
      if (isManagedContextRepair(payload, located.root)) return null;
      if (isManagedContextDiagnostic(payload, located.root)) return null;
      const repairableRequiredContext = gate.compile_error.startsWith('Required context ');
      return {
        deny: true,
        reason: repairableRequiredContext
          ? `[taskmem] Context compilation is blocked: ${gate.compile_error}. Run exactly this managed repair command: ${managedRepairCommand(located.root, summary.updated_at)}`
          : `[taskmem] Context compilation is blocked: ${gate.compile_error}. Use only the managed taskmem validate --root <project> --json or taskmem resume --root <project> --json diagnostic, then repair the authoritative task declaration outside this blocked Claude session.`,
      };
    }
    for (const required of gate.required_reads) {
      const file = containedRequiredPath(located.root, required.path);
      if (!file || digest(readFileSync(file.absolute)) !== required.sha256) {
        return { deny: true, reason: `[taskmem] Required context changed or is unavailable: ${required.path}. Refresh the prompt and read the new required range.` };
      }
    }
    const missing = missingReads(gate);
    if (!missing.length) return null;
    const ranges = missing.map(item => `${item.path}:${item.start_line}-${item.end_line}`).join(', ');
    return {
      deny: true,
      reason: `[taskmem] Required context is incomplete: ${ranges}. Use the Claude Read tool to cover these exact ranges before substantive tools.`,
    };
  } catch (error) {
    if (error?.details?.checkpoint_in_progress === true) {
      return { deny: true, reason: '[taskmem] A controller checkpoint is currently in progress. Retry this tool after that write completes.' };
    }
    return { deny: true, reason: '[taskmem] The required context gate could not verify the current TaskMem project. Validate or repair it before substantive tools.' };
  }
}

export function claudeStopContextDecision(payload, { environmentKey = 'CLAUDE_PROJECT_DIR' } = {}) {
  if (payload?.stop_hook_active === true) return null;
  const result = claudePreToolDecision({
    ...payload,
    hook_event_name: 'PreToolUse',
    tool_name: 'TaskMemStopGate',
    tool_input: {},
  }, { environmentKey });
  return result?.deny ? { decision: 'block', reason: result.reason } : null;
}
