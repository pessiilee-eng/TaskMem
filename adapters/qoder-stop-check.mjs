#!/usr/bin/env node
import { readStopPayload, stopDecision } from './stop-check.mjs';

try {
  const response = stopDecision(readStopPayload(), {
    environmentKey: 'QODER_PROJECT_DIR',
    controller: 'qoder',
    agent: 'qoder',
  });
  if (response) process.stdout.write(`${JSON.stringify(response)}\n`);
} catch {
  // Stop checks are soft guards and silently decline when inspection cannot complete.
}
