import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { compileProjectContext, recoveryEnvelope, resumeProject } from '../lib/core.mjs';

const SESSION_START_CONTEXT_LIMIT = 64 * 1024;

export function readHookPayload() {
  const input = readFileSync(0, 'utf8').trim();
  if (!input) return {};
  const payload = JSON.parse(input);
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new Error('Hook payload must be an object');
  return payload;
}

function startingDirectory(payload, environmentKey) {
  if (typeof payload?.cwd === 'string' && payload.cwd.length > 0) return payload.cwd;
  const fallback = process.env[environmentKey];
  return typeof fallback === 'string' && fallback.length > 0 ? fallback : process.cwd();
}

export function findTaskmemProject(start) {
  const supplied = resolve(start);
  const entry = lstatSync(supplied);
  if (entry.isSymbolicLink() || !entry.isDirectory()) return null;
  let current = realpathSync(supplied);
  while (true) {
    if (existsSync(join(current, '.taskmem'))) return current;
    const parent = dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

export function sessionStartContext(payload, {
  environmentKey,
  adapter,
  controller = null,
  includeControllerContext = false,
}) {
  const root = findTaskmemProject(startingDirectory(payload, environmentKey));
  if (!root) return null;
  const summary = resumeProject(root, adapter);
  if (controller !== null && summary.controller !== controller) return null;
  const envelope = recoveryEnvelope(summary);
  if (includeControllerContext && summary.active_task && summary.active_task_consistent && !summary.project_map_repair_required) {
    try {
      envelope.controller_context = compileProjectContext({
        root,
        task: summary.active_task,
        audience: 'controller',
        agent: summary.controller,
      });
      if (Buffer.byteLength(JSON.stringify(envelope)) > SESSION_START_CONTEXT_LIMIT) delete envelope.controller_context;
    } catch {
      // Compact recovery remains available when optional controller context cannot be compiled safely.
    }
  }
  return envelope;
}
