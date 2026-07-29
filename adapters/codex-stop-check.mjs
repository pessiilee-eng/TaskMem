#!/usr/bin/env node
import { readStopPayload, stopDecision } from './stop-check.mjs';

try {
  const response = stopDecision(readStopPayload(), {
    environmentKey: 'CODEX_PROJECT_DIR',
    controller: 'codex',
    agent: 'codex',
  });
  if (response) process.stdout.write(`${JSON.stringify(response)}\n`);
} catch {
  // Stop checks are soft guards and silently decline when their bounded inspection cannot complete.
}
