#!/usr/bin/env node
import { readStopPayload, stopDecision } from './stop-check.mjs';

try {
  const response = stopDecision(readStopPayload(), {
    environmentKey: 'QODERWORK_PROJECT_DIR',
    controller: 'qoder_work',
    agent: 'qoder_work',
  });
  if (response) {
    process.stderr.write(`${response.reason}\n`);
    process.exitCode = 2;
  }
} catch {
  // QoderWork documents exit 2 as a blocking hook; invalid input remains a soft decline.
}
