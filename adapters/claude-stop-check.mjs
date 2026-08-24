#!/usr/bin/env node
import { readStopPayload, stopDecision } from './stop-check.mjs';
import { claudeContextGateApplies, claudeStopContextDecision } from '../lib/context-gate.mjs';

let payload = {};
try {
  payload = readStopPayload();
  const options = {
    environmentKey: 'CLAUDE_PROJECT_DIR',
    controller: 'claude_code',
    agent: 'claude_code',
  };
  const response = claudeStopContextDecision(payload, options) || stopDecision(payload, options);
  if (response) process.stdout.write(`${JSON.stringify(response)}\n`);
} catch {
  if (payload?.stop_hook_active !== true && claudeContextGateApplies(payload)) {
    process.stdout.write(`${JSON.stringify({
      decision: 'block',
      reason: '[taskmem] The stop gate failed unexpectedly. Repair TaskMem setup before ending this turn.',
    })}\n`);
  }
}
