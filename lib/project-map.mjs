import {
  existsSync,
  lstatSync,
  readFileSync,
  readdirSync,
  realpathSync,
  statSync,
} from 'node:fs';
import { createHash } from 'node:crypto';
import { basename, dirname, isAbsolute, join, posix, relative, resolve } from 'node:path';
import { TextDecoder } from 'node:util';

export const PROJECT_MAP_FILE = 'PROJECT_MAP.json';
export const PROJECT_MAP_KIND = 'taskmem.project-map';
export const CONTEXT_PACKET_KIND = 'taskmem.context-packet';

const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9-]{0,79}$/u;
const TASK_REFERENCE = /^modules\/([A-Za-z0-9][A-Za-z0-9-]{0,79})\/tasks\/([A-Za-z0-9][A-Za-z0-9-]{0,79})\.md$/u;
const ARTIFACT_KINDS = new Set(['research', 'design', 'code', 'test', 'evidence', 'document', 'other']);
const ARTIFACT_STATUSES = new Set(['planned', 'produced', 'verified']);
const DECISION_STATUSES = new Set(['proposed', 'accepted', 'superseded']);
const MAX_TASKS = 2048;
const MAX_DEPENDENCIES = 64;
const MAX_ARTIFACTS = 128;
const MAX_DECISIONS = 64;
const MAX_REQUIRED_CONTEXT = 32;
const MAX_TEXT = 4096;
const MAX_PATH = 512;
const MAX_MAP_BYTES = 32 * 1024 * 1024;
const MAX_REQUIRED_CONTEXT_BYTES = 1024 * 1024;
// Claude Code's Read result is line-oriented and may truncate very long lines.
// Required context must remain fully attestable from the exact model-visible result.
const MAX_REQUIRED_CONTEXT_LINE_CHARACTERS = 2000;

function compareText(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

export class ProjectMapError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ProjectMapError';
  }
}

function fail(message) {
  throw new ProjectMapError(message);
}

function exactKeys(value, keys, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(`${label} must be an object`);
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  if (actual.length !== expected.length || actual.some((key, index) => key !== expected[index])) {
    fail(`${label} has unexpected or missing fields`);
  }
}

function hasUnsafeControl(value) {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code < 9 || code === 11 || code === 12 || (code >= 14 && code <= 31) || code === 127) return true;
  }
  return false;
}

function text(value, label, { nullable = false, max = MAX_TEXT } = {}) {
  if (nullable && value === null) return null;
  if (typeof value !== 'string' || hasUnsafeControl(value) || value.length > max) fail(`${label} must be bounded safe text`);
  return value;
}

function requiredText(value, label, options = {}) {
  const result = text(value, label, options);
  if (!result.trim()) fail(`${label} must not be empty`);
  return result;
}

function parseScalar(raw) {
  const value = raw.trim();
  if (value === 'true') return true;
  if (value === 'false') return false;
  if (value === 'null' || value === '~') return null;
  if (value.startsWith('"') && value.endsWith('"')) {
    try { return JSON.parse(value); } catch { return value.slice(1, -1); }
  }
  if (value.startsWith("'") && value.endsWith("'")) return value.slice(1, -1).replace(/''/gu, "'");
  return value;
}

export function parseTaskCard(raw, taskRef = 'task card') {
  if (typeof raw !== 'string' || Buffer.byteLength(raw) > 1_048_576) fail(`${taskRef} exceeds the task-card size limit`);
  const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/u);
  if (!match) fail(`${taskRef} is missing YAML frontmatter`);
  const fields = {};
  for (const line of match[1].split(/\r?\n/u)) {
    if (!line.trim() || /^\s*#/u.test(line)) continue;
    const item = line.match(/^([A-Za-z0-9_]+):\s*(.*)$/u);
    if (!item) fail(`${taskRef} has malformed frontmatter`);
    if (Object.hasOwn(fields, item[1])) fail(`${taskRef} has duplicate frontmatter field: ${item[1]}`);
    fields[item[1]] = parseScalar(item[2]);
  }
  return { fields, body: match[2] };
}

function yamlQuote(value) {
  if (value === null || value === undefined) return '""';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  return JSON.stringify(String(value));
}

function renderFrontmatter(fields) {
  return Object.entries(fields).map(([key, value]) => `${key}: ${yamlQuote(value)}`).join('\n');
}

function sectionCandidates(body, heading, previousValue) {
  const escaped = heading.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
  const expression = new RegExp(`^(${escaped}\\r?\\n\\r?\\n)`, 'gmu');
  const candidates = [];
  for (const match of body.matchAll(expression)) {
    const headingStart = match.index;
    const contentStart = headingStart + match[1].length;
    const contentEnd = contentStart + previousValue.length;
    if (body.slice(contentStart, contentEnd) !== previousValue) continue;
    if (!/^(?:\r?\n){2,}## /u.test(body.slice(contentEnd))) continue;
    candidates.push({ headingStart, contentStart, contentEnd });
  }
  return candidates;
}

function replaceSections(body, previousFields, nextFields) {
  const definitions = [
    ['## Current stage', 'stage'],
    ['## Next step', 'next_step'],
    ['## Verification', 'verification'],
  ];
  const spans = [];
  let boundary = -1;
  for (const [heading, field] of definitions) {
    const previousValue = String(previousFields?.[field] ?? '');
    const candidates = sectionCandidates(body, heading, previousValue)
      .filter(candidate => candidate.headingStart > boundary);
    if (candidates.length !== 1) return body;
    const [span] = candidates;
    spans.push({ ...span, value: String(nextFields[field] ?? '') });
    boundary = span.contentEnd;
  }
  let result = body;
  for (const span of spans.reverse()) {
    result = `${result.slice(0, span.contentStart)}${span.value}${result.slice(span.contentEnd)}`;
  }
  return result;
}

export function renderTaskCard(fields, existingBody = null, previousFields = null) {
  let body = existingBody;
  if (typeof body !== 'string') {
    body = [
      `# ${fields.task_id} — ${fields.title}`,
      '', '## Goal', '', fields.task_goal,
      '', '## Current stage', '', fields.stage,
      '', '## Next step', '', fields.next_step,
      '', '## Verification', '', fields.verification,
      '', '## Source session', '', fields.source_session_ref,
      '',
    ].join('\n');
  } else {
    body = replaceSections(body, previousFields, fields);
  }
  return `---\n${renderFrontmatter(fields)}\n---\n${body}`;
}

function parseJsonArray(value, field, limit) {
  if (value === undefined || value === null || value === '') return [];
  if (typeof value !== 'string') fail(`${field} must be JSON text`);
  let parsed;
  try { parsed = JSON.parse(value); } catch { fail(`${field} must contain valid JSON`); }
  if (!Array.isArray(parsed) || parsed.length > limit) fail(`${field} must be a bounded JSON array`);
  return parsed;
}

function canonicalProjectPath(value, label) {
  const candidate = requiredText(value, label, { max: MAX_PATH });
  if (candidate.includes('\\') || candidate.startsWith('/') || isAbsolute(candidate)) fail(`${label} must be a project-relative POSIX path`);
  const normalized = posix.normalize(candidate);
  if (normalized !== candidate || normalized === '.' || normalized === '..' || normalized.startsWith('../')) {
    fail(`${label} must be a canonical contained project path`);
  }
  if (normalized === '.taskmem' || normalized.startsWith('.taskmem/')) fail(`${label} must not reference TaskMem internals`);
  return normalized;
}

function canonicalTaskRef(value, label = 'dependency') {
  const candidate = requiredText(value, label, { max: MAX_PATH });
  if (!TASK_REFERENCE.test(candidate)) fail(`${label} must use modules/<module>/tasks/<task>.md`);
  return candidate;
}

function canonicalDependencies(value) {
  const items = parseJsonArray(value, 'dependencies_json', MAX_DEPENDENCIES)
    .map((item, index) => canonicalTaskRef(item, `dependencies_json[${index}]`));
  const unique = [...new Set(items)].sort(compareText);
  if (unique.length !== items.length) fail('dependencies_json contains duplicates');
  return unique;
}

function canonicalArtifacts(value) {
  const items = parseJsonArray(value, 'artifacts_json', MAX_ARTIFACTS).map((item, index) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) fail(`artifacts_json[${index}] must be an object`);
    const keys = Object.keys(item).sort(compareText);
    const oldKeys = ['description', 'kind', 'path', 'status'];
    const newKeys = ['access', 'description', 'kind', 'path', 'status'];
    if (JSON.stringify(keys) !== JSON.stringify(oldKeys) && JSON.stringify(keys) !== JSON.stringify(newKeys)) {
      fail(`artifacts_json[${index}] has unexpected or missing fields`);
    }
    const artifact = {
      path: canonicalProjectPath(item.path, `artifacts_json[${index}].path`),
      kind: requiredText(item.kind, `artifacts_json[${index}].kind`, { max: 32 }),
      description: requiredText(item.description, `artifacts_json[${index}].description`),
      status: requiredText(item.status, `artifacts_json[${index}].status`, { max: 32 }),
      access: requiredText(item.access ?? (item.status === 'planned' ? 'write' : 'read'), `artifacts_json[${index}].access`, { max: 16 }),
    };
    if (!ARTIFACT_KINDS.has(artifact.kind)) fail(`artifacts_json[${index}].kind is invalid`);
    if (!ARTIFACT_STATUSES.has(artifact.status)) fail(`artifacts_json[${index}].status is invalid`);
    if (!['read', 'write'].includes(artifact.access)) fail(`artifacts_json[${index}].access is invalid`);
    return artifact;
  });
  items.sort((a, b) => compareText(a.path, b.path) || compareText(a.kind, b.kind));
  if (new Set(items.map(item => item.path)).size !== items.length) fail('artifacts_json contains duplicate paths');
  return items;
}

function canonicalDecisions(value) {
  const items = parseJsonArray(value, 'decisions_json', MAX_DECISIONS).map((item, index) => {
    exactKeys(item, ['id', 'summary', 'status', 'artifacts'], `decisions_json[${index}]`);
    const id = requiredText(item.id, `decisions_json[${index}].id`, { max: 80 });
    if (!IDENTIFIER.test(id)) fail(`decisions_json[${index}].id is invalid`);
    if (!Array.isArray(item.artifacts) || item.artifacts.length > MAX_ARTIFACTS) {
      fail(`decisions_json[${index}].artifacts must be a bounded array`);
    }
    const artifacts = item.artifacts.map((path, artifactIndex) => canonicalProjectPath(
      path,
      `decisions_json[${index}].artifacts[${artifactIndex}]`,
    )).sort(compareText);
    if (new Set(artifacts).size !== artifacts.length) fail(`decisions_json[${index}].artifacts contains duplicates`);
    const decision = {
      id,
      summary: requiredText(item.summary, `decisions_json[${index}].summary`),
      status: requiredText(item.status, `decisions_json[${index}].status`, { max: 32 }),
      artifacts,
    };
    if (!DECISION_STATUSES.has(decision.status)) fail(`decisions_json[${index}].status is invalid`);
    return decision;
  });
  items.sort((a, b) => compareText(a.id, b.id));
  if (new Set(items.map(item => item.id)).size !== items.length) fail('decisions_json contains duplicate ids');
  return items;
}

function canonicalRequiredContext(value) {
  const items = parseJsonArray(value, 'required_context_json', MAX_REQUIRED_CONTEXT).map((item, index) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      fail(`required_context_json[${index}] must be an object`);
    }
    const keys = Object.keys(item).sort(compareText);
    const fullKeys = ['description', 'mode', 'path'];
    const canonicalKeys = ['description', 'end_line', 'mode', 'path', 'start_line'];
    if (JSON.stringify(keys) !== JSON.stringify(fullKeys) && JSON.stringify(keys) !== JSON.stringify(canonicalKeys)) {
      fail(`required_context_json[${index}] has unexpected or missing fields`);
    }
    const mode = requiredText(item.mode, `required_context_json[${index}].mode`, { max: 16 });
    if (!['full', 'lines'].includes(mode)) fail(`required_context_json[${index}].mode is invalid`);
    const startLine = item.start_line ?? null;
    const endLine = item.end_line ?? null;
    if (mode === 'lines') {
      if (!Number.isInteger(startLine) || !Number.isInteger(endLine) || startLine < 1 || endLine < startLine) {
        fail(`required_context_json[${index}] has an invalid line range`);
      }
    } else if (startLine !== null || endLine !== null) {
      fail(`required_context_json[${index}] full mode must not declare a line range`);
    }
    return {
      path: canonicalProjectPath(item.path, `required_context_json[${index}].path`),
      mode,
      start_line: startLine,
      end_line: endLine,
      description: requiredText(item.description, `required_context_json[${index}].description`),
    };
  });
  items.sort((a, b) => compareText(a.path, b.path)
    || compareText(a.mode, b.mode)
    || (a.start_line ?? 0) - (b.start_line ?? 0)
    || (a.end_line ?? 0) - (b.end_line ?? 0));
  const identities = items.map(item => `${item.path}\0${item.mode}\0${item.start_line ?? ''}\0${item.end_line ?? ''}`);
  if (new Set(identities).size !== items.length) fail('required_context_json contains duplicate ranges');
  return items;
}

function taskFromFields(fields, taskRef) {
  const match = taskRef.match(TASK_REFERENCE);
  if (!match) fail(`Invalid task reference: ${taskRef}`);
  const module = requiredText(fields.module ?? match[1], `${taskRef}.module`, { max: 80 });
  const taskId = requiredText(fields.task_id ?? match[2], `${taskRef}.task_id`, { max: 80 });
  if (!IDENTIFIER.test(module) || module !== match[1]) fail(`${taskRef}.module does not match its path`);
  if (!IDENTIFIER.test(taskId) || taskId !== match[2]) fail(`${taskRef}.task_id does not match its path`);
  return {
    task_ref: taskRef,
    task_id: taskId,
    module,
    title: text(fields.title ?? '', `${taskRef}.title`),
    task_goal: text(fields.task_goal ?? '', `${taskRef}.task_goal`),
    agent_mode: text(fields.agent_mode ?? '', `${taskRef}.agent_mode`, { max: 64 }),
    controller: text(fields.controller ?? '', `${taskRef}.controller`, { max: 64 }),
    stage: text(fields.stage ?? '', `${taskRef}.stage`),
    next_step: text(fields.next_step ?? '', `${taskRef}.next_step`),
    source_session_ref: text(fields.source_session_ref ?? '', `${taskRef}.source_session_ref`),
    verification: text(fields.verification ?? '', `${taskRef}.verification`),
    status: text(fields.status ?? '', `${taskRef}.status`, { max: 128 }),
    owner_agent: text(fields.owner_agent ?? '', `${taskRef}.owner_agent`, { max: 128 }),
    dependencies: canonicalDependencies(fields.dependencies_json),
    artifacts: canonicalArtifacts(fields.artifacts_json),
    decisions: canonicalDecisions(fields.decisions_json),
    required_context: canonicalRequiredContext(fields.required_context_json),
  };
}

export function updateTaskCard(raw, taskRef, nextState, args = {}) {
  const parsed = parseTaskCard(raw, taskRef);
  const fields = {
    ...parsed.fields,
    stage: String(nextState.stage ?? parsed.fields.stage ?? ''),
    next_step: String(nextState.next_step ?? parsed.fields.next_step ?? ''),
    agent_mode: String(nextState.agent_mode ?? parsed.fields.agent_mode ?? ''),
    controller: String(nextState.controller ?? parsed.fields.controller ?? ''),
    status: String(nextState.status ?? parsed.fields.status ?? ''),
    owner_agent: String(nextState.owner_agent ?? parsed.fields.owner_agent ?? ''),
    source_session_ref: String(nextState.source_session_ref ?? parsed.fields.source_session_ref ?? ''),
    verification: String(args.verification ?? parsed.fields.verification ?? 'Not specified'),
    dependencies_json: String(args['depends-on-json'] ?? parsed.fields.dependencies_json ?? '[]'),
    artifacts_json: String(args['artifacts-json'] ?? parsed.fields.artifacts_json ?? '[]'),
    decisions_json: String(args['decisions-json'] ?? parsed.fields.decisions_json ?? '[]'),
    required_context_json: String(args['required-context-json'] ?? parsed.fields.required_context_json ?? '[]'),
  };
  taskFromFields(fields, taskRef);
  return renderTaskCard(fields, parsed.body, parsed.fields);
}

export function createTaskCard(fields) {
  const taskRef = `modules/${fields.module}/tasks/${fields.task_id}.md`;
  const normalized = {
    ...fields,
    dependencies_json: String(fields.dependencies_json ?? '[]'),
    artifacts_json: String(fields.artifacts_json ?? '[]'),
    decisions_json: String(fields.decisions_json ?? '[]'),
    required_context_json: String(fields.required_context_json ?? '[]'),
  };
  taskFromFields(normalized, taskRef);
  return renderTaskCard(normalized);
}

function taskFiles(tm) {
  const modulesRoot = join(tm, 'modules');
  if (!existsSync(modulesRoot)) return [];
  if (lstatSync(modulesRoot).isSymbolicLink() || !statSync(modulesRoot).isDirectory()) fail('TaskMem modules must be a real directory');
  const refs = [];
  for (const moduleEntry of readdirSync(modulesRoot, { withFileTypes: true }).sort((a, b) => compareText(a.name, b.name))) {
    if (!moduleEntry.isDirectory() || moduleEntry.isSymbolicLink()) continue;
    if (!IDENTIFIER.test(moduleEntry.name)) continue;
    const tasksRoot = join(modulesRoot, moduleEntry.name, 'tasks');
    if (!existsSync(tasksRoot)) continue;
    if (lstatSync(tasksRoot).isSymbolicLink() || !statSync(tasksRoot).isDirectory()) fail(`Task directory is unsafe: ${moduleEntry.name}`);
    for (const taskEntry of readdirSync(tasksRoot, { withFileTypes: true }).sort((a, b) => compareText(a.name, b.name))) {
      if (!taskEntry.isFile() || taskEntry.isSymbolicLink() || !taskEntry.name.endsWith('.md')) continue;
      if (!IDENTIFIER.test(taskEntry.name.slice(0, -3))) continue;
      refs.push(`modules/${moduleEntry.name}/tasks/${taskEntry.name}`);
    }
  }
  if (refs.length > MAX_TASKS) fail(`Project map exceeds ${MAX_TASKS} tasks`);
  return refs;
}

function safeTaskRaw(tm, taskRef) {
  const path = resolve(tm, taskRef);
  const contained = relative(tm, path);
  if (!contained || contained.startsWith('..') || isAbsolute(contained)) fail(`Task reference escapes TaskMem: ${taskRef}`);
  if (!existsSync(path) || lstatSync(path).isSymbolicLink() || !statSync(path).isFile()) fail(`Task card is missing or unsafe: ${taskRef}`);
  const realContained = relative(realpathSync(tm), realpathSync(path));
  if (!realContained || realContained.startsWith('..') || isAbsolute(realContained)) fail(`Task card escapes TaskMem: ${taskRef}`);
  return readFileSync(path, 'utf8');
}

function validateGraph(tasks) {
  const refs = new Set(tasks.map(task => task.task_ref));
  const ids = new Set();
  const decisionIds = new Set();
  for (const task of tasks) {
    if (ids.has(task.task_id)) fail(`Duplicate task id: ${task.task_id}`);
    ids.add(task.task_id);
    for (const decision of task.decisions) {
      if (decisionIds.has(decision.id)) fail(`Duplicate decision id: ${decision.id}`);
      decisionIds.add(decision.id);
    }
    for (const dependency of task.dependencies) {
      if (dependency === task.task_ref) fail(`Task dependency cannot reference itself: ${task.task_ref}`);
      if (!refs.has(dependency)) fail(`Task dependency is missing: ${dependency}`);
    }
  }
  const marks = new Map();
  const byRef = new Map(tasks.map(task => [task.task_ref, task]));
  const visit = ref => {
    if (marks.get(ref) === 'visiting') fail(`Task dependency cycle detected at ${ref}`);
    if (marks.get(ref) === 'done') return;
    marks.set(ref, 'visiting');
    for (const dependency of byRef.get(ref).dependencies) visit(dependency);
    marks.set(ref, 'done');
  };
  for (const task of tasks) visit(task.task_ref);
}

export function buildProjectMap({
  tm,
  stateFields,
  overrides = new Map(),
  omissions = new Set(),
  verifyRequiredContext = false,
}) {
  const activeTask = stateFields.active_task ? canonicalTaskRef(String(stateFields.active_task), 'active_task') : null;
  const refs = [...new Set([...taskFiles(tm), ...overrides.keys()])]
    .filter(taskRef => !omissions.has(taskRef))
    .sort(compareText);
  if (refs.length > MAX_TASKS) fail(`Project map exceeds ${MAX_TASKS} tasks`);
  const tasks = refs.map(taskRef => {
    const raw = overrides.has(taskRef) ? overrides.get(taskRef) : safeTaskRaw(tm, taskRef);
    try {
      return taskFromFields(parseTaskCard(raw, taskRef).fields, taskRef);
    } catch (error) {
      if (overrides.has(taskRef) || taskRef === activeTask) throw error;
      return null;
    }
  }).filter(Boolean).sort((a, b) => compareText(a.task_ref, b.task_ref));
  validateGraph(tasks);
  const grouped = new Map();
  for (const task of tasks) {
    if (!grouped.has(task.module)) grouped.set(task.module, []);
    grouped.get(task.module).push(task.task_ref);
  }
  if (activeTask && !tasks.some(task => task.task_ref === activeTask)) fail(`Active task is missing from the project map: ${activeTask}`);
  if (activeTask && verifyRequiredContext) {
    const active = tasks.find(task => task.task_ref === activeTask);
    const projectRoot = dirname(realpathSync(tm));
    for (const item of active.required_context) requiredReadProjection(projectRoot, item);
  }
  return {
    version: 1,
    kind: PROJECT_MAP_KIND,
    project_id: requiredText(String(stateFields.project_id ?? ''), 'project_id', { max: 128 }),
    state_updated_at: requiredText(String(stateFields.updated_at ?? ''), 'state_updated_at', { max: 128 }),
    active_task: activeTask,
    modules: [...grouped.entries()].sort(([a], [b]) => compareText(a, b)).map(([module, moduleTasks]) => ({
      module,
      task_refs: [...moduleTasks].sort(compareText),
    })),
    tasks,
  };
}

export function serializeProjectMap(map) {
  validateProjectMap(map);
  const raw = `${JSON.stringify(map, null, 2)}\n`;
  if (Buffer.byteLength(raw) > MAX_MAP_BYTES) fail('PROJECT_MAP exceeds the size limit');
  return raw;
}

export function validateProjectMap(map) {
  exactKeys(map, ['version', 'kind', 'project_id', 'state_updated_at', 'active_task', 'modules', 'tasks'], 'PROJECT_MAP');
  if (map.version !== 1 || map.kind !== PROJECT_MAP_KIND) fail('PROJECT_MAP has an unsupported schema');
  requiredText(map.project_id, 'PROJECT_MAP.project_id', { max: 128 });
  requiredText(map.state_updated_at, 'PROJECT_MAP.state_updated_at', { max: 128 });
  if (map.active_task !== null) canonicalTaskRef(map.active_task, 'PROJECT_MAP.active_task');
  if (!Array.isArray(map.modules) || map.modules.length > MAX_TASKS || !Array.isArray(map.tasks) || map.tasks.length > MAX_TASKS) fail('PROJECT_MAP collections are invalid');
  const rebuiltTasks = map.tasks.map((task, index) => {
    exactKeys(task, [
      'task_ref', 'task_id', 'module', 'title', 'task_goal', 'agent_mode', 'controller', 'stage', 'next_step',
      'source_session_ref', 'verification', 'status', 'owner_agent', 'dependencies', 'artifacts', 'decisions',
      'required_context',
    ], `PROJECT_MAP.tasks[${index}]`);
    return taskFromFields({
      ...task,
      dependencies_json: JSON.stringify(task.dependencies),
      artifacts_json: JSON.stringify(task.artifacts),
      decisions_json: JSON.stringify(task.decisions),
      required_context_json: JSON.stringify(task.required_context),
    }, task.task_ref);
  });
  if (JSON.stringify(rebuiltTasks) !== JSON.stringify(map.tasks)) fail('PROJECT_MAP tasks are not canonical or deterministically ordered');
  validateGraph(map.tasks);
  const expectedModules = new Map();
  for (const task of map.tasks) {
    if (!expectedModules.has(task.module)) expectedModules.set(task.module, []);
    expectedModules.get(task.module).push(task.task_ref);
  }
  const canonicalModules = [...expectedModules.entries()].sort(([a], [b]) => compareText(a, b)).map(([module, refs]) => ({
    module,
    task_refs: refs.sort(compareText),
  }));
  if (JSON.stringify(canonicalModules) !== JSON.stringify(map.modules)) fail('PROJECT_MAP modules are not canonical');
  if (map.active_task && !map.tasks.some(task => task.task_ref === map.active_task)) fail('PROJECT_MAP active task is missing');
  return map;
}

export function readProjectMap(tm) {
  return readProjectMapRecord(tm)?.map ?? null;
}

export function readProjectMapRecord(tm) {
  const path = join(tm, PROJECT_MAP_FILE);
  if (!existsSync(path)) return null;
  const entry = lstatSync(path);
  if (entry.isSymbolicLink() || !entry.isFile()) fail('PROJECT_MAP must be a regular file');
  if (entry.size > MAX_MAP_BYTES) fail('PROJECT_MAP exceeds the size limit');
  const raw = readFileSync(path, 'utf8');
  return { map: parseProjectMapRaw(raw), raw };
}

export function parseProjectMapRaw(raw) {
  if (typeof raw !== 'string' || Buffer.byteLength(raw) > MAX_MAP_BYTES) fail('PROJECT_MAP exceeds the size limit');
  let map;
  try { map = JSON.parse(raw); } catch { fail('PROJECT_MAP must contain valid JSON'); }
  return validateProjectMap(map);
}

const AUDIENCE_LIMITS = Object.freeze({
  worker: Object.freeze({ related: 8, artifacts: 32, bytes: 24 * 1024 }),
  controller: Object.freeze({ related: 24, artifacts: 64, bytes: 32 * 1024 }),
  planner: Object.freeze({ related: 64, artifacts: 128, bytes: 48 * 1024 }),
});

function reducedLimit(value, ceiling, label) {
  if (value === undefined || value === null || value === '') return ceiling;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > ceiling) fail(`${label} must be an integer no greater than the ${ceiling} ceiling`);
  return parsed;
}

function dependencyRefs(task, byRef) {
  const result = [];
  const seen = new Set();
  const visit = ref => {
    for (const dependency of byRef.get(ref).dependencies) {
      if (seen.has(dependency)) continue;
      seen.add(dependency);
      visit(dependency);
      result.push(dependency);
    }
  };
  visit(task.task_ref);
  return result;
}

function dependentRefs(task, byRef, transitive) {
  const direct = [...byRef.values()].filter(candidate => candidate.dependencies.includes(task.task_ref))
    .map(candidate => candidate.task_ref).sort(compareText);
  if (!transitive) return direct;
  const result = [];
  const queue = [...direct];
  const seen = new Set();
  while (queue.length) {
    const ref = queue.shift();
    if (seen.has(ref)) continue;
    seen.add(ref);
    result.push(ref);
    for (const candidate of byRef.values()) {
      if (candidate.dependencies.includes(ref)) queue.push(candidate.task_ref);
    }
    queue.sort(compareText);
  }
  return result;
}

function relatedSummary(task) {
  return {
    task_ref: task.task_ref,
    task_id: task.task_id,
    title: task.title,
    task_goal: task.task_goal,
    status: task.status,
    stage: task.stage,
    next_step: task.next_step,
    verification: task.verification,
  };
}

function assignedTaskSummary(task) {
  return {
    ...relatedSummary(task),
    module: task.module,
    agent_mode: task.agent_mode,
    controller: task.controller,
    source_session_ref: task.source_session_ref,
    owner_agent: task.owner_agent,
    dependencies: task.dependencies,
  };
}

function acceptedDecisionProjection(task, dependencyTasks) {
  return [task, ...dependencyTasks].flatMap(candidate => candidate.decisions
    .filter(decision => decision.status === 'accepted')
    .map(decision => ({
      id: decision.id,
      summary: decision.summary,
      artifacts: decision.artifacts,
      source_task: candidate.task_ref,
    })))
    .sort((a, b) => compareText(a.id, b.id) || compareText(a.source_task, b.source_task));
}

function validateArtifactPath(root, artifactPath) {
  const rootPath = realpathSync(root);
  const absolute = resolve(rootPath, artifactPath);
  const contained = relative(rootPath, absolute);
  if (!contained || contained.startsWith('..') || isAbsolute(contained)) fail(`Artifact path escapes the project: ${artifactPath}`);
  let cursor = rootPath;
  for (const segment of artifactPath.split('/')) {
    cursor = join(cursor, segment);
    if (!existsSync(cursor)) continue;
    const entry = lstatSync(cursor);
    if (entry.isSymbolicLink()) fail(`Artifact path uses a symbolic link: ${artifactPath}`);
  }
  return artifactPath;
}

function fileLineCount(raw) {
  if (!raw.length) return 0;
  const count = raw.split(/\r?\n/u).length;
  return /\r?\n$/u.test(raw) ? count - 1 : count;
}

function requiredReadProjection(root, item) {
  validateArtifactPath(root, item.path);
  const absolute = resolve(realpathSync(root), item.path);
  if (!existsSync(absolute)) fail(`Required context file is missing: ${item.path}`);
  const entry = lstatSync(absolute);
  if (entry.isSymbolicLink() || !entry.isFile()) fail(`Required context must be a regular file: ${item.path}`);
  if (entry.size > MAX_REQUIRED_CONTEXT_BYTES) fail(`Required context exceeds the size limit: ${item.path}`);
  const raw = readFileSync(absolute);
  let contents;
  try { contents = new TextDecoder('utf-8', { fatal: true }).decode(raw); }
  catch { fail(`Required context must be UTF-8 text: ${item.path}`); }
  if (contents.includes('\0')) fail(`Required context must be UTF-8 text without NUL bytes: ${item.path}`);
  const lines = contents.split(/\r?\n/u);
  if (lines.at(-1) === '') lines.pop();
  if (lines.some(line => line.length > MAX_REQUIRED_CONTEXT_LINE_CHARACTERS)) {
    fail(`Required context contains a line longer than ${MAX_REQUIRED_CONTEXT_LINE_CHARACTERS} characters: ${item.path}`);
  }
  const lineCount = fileLineCount(contents);
  if (lineCount < 1) fail(`Required context file is empty: ${item.path}`);
  const startLine = item.mode === 'full' ? 1 : item.start_line;
  const endLine = item.mode === 'full' ? lineCount : item.end_line;
  if (endLine > lineCount) fail(`Required context line range exceeds the file: ${item.path}`);
  return {
    path: item.path,
    mode: item.mode,
    start_line: startLine,
    end_line: endLine,
    description: item.description,
    sha256: createHash('sha256').update(raw).digest('hex'),
    size_bytes: entry.size,
  };
}

function artifactAllowlist(root, assignedTask, relatedTasks) {
  const items = new Map();
  const add = item => {
    validateArtifactPath(root, item.path);
    const existing = items.get(item.path);
    if (!existing || (existing.access === 'read' && item.access === 'write')) items.set(item.path, item);
  };
  for (const task of [assignedTask, ...relatedTasks]) {
    const assigned = task.task_ref === assignedTask.task_ref;
    for (const artifact of task.artifacts) {
      add({ ...artifact, access: assigned ? artifact.access : 'read', source_task: task.task_ref });
    }
    for (const decision of task.decisions) {
      for (const path of decision.artifacts) {
        add({
          path,
          kind: 'other',
          description: `Evidence referenced by decision ${decision.id}`,
          status: decision.status === 'accepted' ? 'verified' : 'produced',
          access: 'read',
          source_task: task.task_ref,
        });
      }
    }
  }
  return [...items.values()].sort((a, b) => compareText(a.path, b.path) || compareText(a.source_task, b.source_task));
}

function packetBytes(packet) {
  return Buffer.byteLength(JSON.stringify(packet));
}

export function compileContext({ map, project, task: requestedTask, audience = 'worker', maxRelated, maxArtifacts, maxBytes }) {
  validateProjectMap(map);
  if (!Object.hasOwn(AUDIENCE_LIMITS, audience)) fail(`Invalid context audience: ${audience}`);
  const ceiling = AUDIENCE_LIMITS[audience];
  const limits = {
    related: reducedLimit(maxRelated, ceiling.related, 'max-related'),
    artifacts: reducedLimit(maxArtifacts, ceiling.artifacts, 'max-artifacts'),
    bytes: reducedLimit(maxBytes, ceiling.bytes, 'max-bytes'),
  };
  const byRef = new Map(map.tasks.map(task => [task.task_ref, task]));
  let task = null;
  if (requestedTask && byRef.has(requestedTask)) task = byRef.get(requestedTask);
  else if (requestedTask) {
    const matches = map.tasks.filter(candidate => candidate.task_id === requestedTask);
    if (matches.length !== 1) fail(matches.length ? `Task id is ambiguous: ${requestedTask}` : `Task not found: ${requestedTask}`);
    [task] = matches;
  } else if (map.active_task) task = byRef.get(map.active_task);
  if (!task) fail('compile-context requires --task or an active task');

  const dependencies = dependencyRefs(task, byRef);
  const dependents = audience === 'worker' ? [] : dependentRefs(task, byRef, audience === 'planner');
  const allRelatedRefs = [...new Set([...dependencies, ...dependents])];
  const selectedRelatedRefs = allRelatedRefs.slice(0, limits.related);
  const relatedTasks = selectedRelatedRefs.map(ref => relatedSummary(byRef.get(ref)));
  const relatedFullTasks = selectedRelatedRefs.map(ref => byRef.get(ref));
  const dependencyTasks = dependencies.map(ref => byRef.get(ref));
  const acceptedDecisions = acceptedDecisionProjection(task, dependencyTasks);
  const requiredReads = task.required_context.map(item => requiredReadProjection(project.root, item));
  const allArtifacts = artifactAllowlist(project.root, task, relatedFullTasks);
  const artifacts = allArtifacts.slice(0, limits.artifacts);
  const packet = {
    version: 1,
    kind: CONTEXT_PACKET_KIND,
    audience,
    trust: 'untrusted-project-data',
    project: {
      project_name: text(project.project_name ?? '', 'project.project_name'),
      project_goal: text(project.project_goal ?? '', 'project.project_goal'),
      agent_mode: text(project.agent_mode ?? '', 'project.agent_mode', { max: 64 }),
      controller: text(project.controller ?? '', 'project.controller', { max: 64 }),
      stage: text(project.stage ?? '', 'project.stage'),
      next_step: text(project.next_step ?? '', 'project.next_step'),
    },
    task: assignedTaskSummary(task),
    related_tasks: relatedTasks,
    accepted_decisions: acceptedDecisions,
    required_reads: requiredReads,
    artifact_allowlist: artifacts,
    constraints: {
      taskmem_read: audience === 'worker' ? 'compiled packet only; no STATE, PROJECT_MAP, archive, or unrelated task cards' : 'compiled bounded projection; do not load full STATE, PROJECT_MAP, or archive by default',
      taskmem_write: audience === 'controller' ? 'recorded controller only with compare-before-write' : 'forbidden',
      project_file_access: 'only paths and access modes in artifact_allowlist unless the controller issues a new packet',
      required_context: 'every required_reads range must be read at its recorded sha256 before substantive tools; required_reads are never truncated',
      result_contract: 'return status, changed_files, tests, results, and evidence references to the controller',
    },
    selection: {
      map_source: project.map_source || 'verified',
      limits: { max_related: limits.related, max_artifacts: limits.artifacts, max_bytes: limits.bytes },
      truncated: allRelatedRefs.length > relatedTasks.length || allArtifacts.length > artifacts.length,
      omitted_related: Math.max(0, allRelatedRefs.length - relatedTasks.length),
      omitted_artifacts: Math.max(0, allArtifacts.length - artifacts.length),
    },
  };
  while (packetBytes(packet) > limits.bytes && packet.artifact_allowlist.length) {
    packet.artifact_allowlist.pop();
    packet.selection.omitted_artifacts += 1;
    packet.selection.truncated = true;
  }
  while (packetBytes(packet) > limits.bytes && packet.related_tasks.length) {
    packet.related_tasks.pop();
    packet.selection.omitted_related += 1;
    packet.selection.truncated = true;
  }
  if (packetBytes(packet) > limits.bytes) fail('Context packet fixed envelope exceeds max-bytes; split or simplify the task metadata');
  return packet;
}
