#!/usr/bin/env node
import { readFileSync } from 'node:fs';

const newer = readFileSync(0, 'utf8');
const response = {
  decision: 'block',
  reason: `[taskmem] Checkpoint required for newer files (${newer}…). Run: taskmem checkpoint --held <updated_at> --reason <checkpoint>.`,
};
process.stdout.write(`${JSON.stringify(response)}\n`);
