#!/usr/bin/env node
import { readHookPayload } from './session-start-context.mjs';
import { refreshClaudeContext } from '../lib/context-gate.mjs';

try {
  const payload = readHookPayload();
  if (payload.hook_event_name === 'UserPromptSubmit') {
    const context = refreshClaudeContext(payload);
    if (context) {
      process.stdout.write(`${JSON.stringify({
        hookSpecificOutput: {
          hookEventName: 'UserPromptSubmit',
          additionalContext: JSON.stringify(context),
        },
      })}\n`);
    }
  }
} catch {
  // Projects without a safe TaskMem context gate retain normal Claude behavior.
}
