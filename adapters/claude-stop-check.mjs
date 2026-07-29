#!/usr/bin/env node
import { readStopPayload, stopDecision } from './stop-check.mjs';

try {
  const response = stopDecision(readStopPayload(), {
    environmentKey: 'CLAUDE_PROJECT_DIR',
    controller: 'claude_code',
    agent: 'claude_code',
  });
  if (response) process.stdout.write(`${JSON.stringify(response)}\n`);
} catch {
  // Stop checks are soft guards and silently decline when their bounded inspection cannot complete.
}
