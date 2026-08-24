#!/usr/bin/env node
import { readHookPayload, sessionStartContext } from './session-start-context.mjs';

try {
  const payload = readHookPayload();
  if (payload.hook_event_name === 'SessionStart') {
    const envelope = sessionStartContext(payload, {
      environmentKey: 'CODEX_PROJECT_DIR',
      adapter: 'codex',
      controller: 'codex',
      includeControllerContext: true,
    });
    if (envelope) {
      process.stdout.write(`${JSON.stringify({
        hookSpecificOutput: {
          hookEventName: 'SessionStart',
          additionalContext: JSON.stringify(envelope),
        },
      })}\n`);
    }
  }
} catch {
  // Automatic context injection is optional and must silently decline unsafe or invalid project data.
}
