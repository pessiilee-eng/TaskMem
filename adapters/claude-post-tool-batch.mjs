#!/usr/bin/env node
import { readHookPayload } from './session-start-context.mjs';
import { recordClaudeRead } from '../lib/context-gate.mjs';

try {
  recordClaudeRead(readHookPayload());
} catch {
  // Read receipts are optional outside a valid controller-owned TaskMem gate.
}
