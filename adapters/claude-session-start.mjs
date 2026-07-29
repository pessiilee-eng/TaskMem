#!/usr/bin/env node
import { readHookPayload, sessionStartContext } from './session-start-context.mjs';

try {
  const envelope = sessionStartContext(readHookPayload(), {
    environmentKey: 'CLAUDE_PROJECT_DIR',
    adapter: 'claude_code',
  });
  if (envelope) process.stdout.write(`${JSON.stringify(envelope)}\n`);
} catch {
  // Automatic context injection is optional and must silently decline unsafe or invalid project data.
}
