#!/usr/bin/env node
import { readHookPayload } from './session-start-context.mjs';
import { claudeContextGateApplies, claudePreToolDecision } from '../lib/context-gate.mjs';

let payload = {};
try {
  payload = readHookPayload();
  const decision = claudePreToolDecision(payload);
  if (decision?.deny) {
    process.stdout.write(`${JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: decision.reason,
      },
    })}\n`);
  }
} catch {
  if (claudeContextGateApplies(payload)) {
    process.stdout.write(`${JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: '[taskmem] The context gate failed unexpectedly. Repair TaskMem setup before substantive tools.',
      },
    })}\n`);
  }
}
