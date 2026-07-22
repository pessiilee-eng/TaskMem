#!/usr/bin/env node
import { readFileSync } from 'node:fs';

const newer = readFileSync(0, 'utf8');
const root = process.env.TM_ROOT || '<project-root>';
const held = process.env.TM_HELD || '<updated_at>';
const response = {
  decision: 'block',
  reason: `[taskmem] Checkpoint required for newer files (${newer}…). Run: taskmem checkpoint --root ${root} --held ${held} --reason <checkpoint>.`,
};
process.stdout.write(`${JSON.stringify(response)}\n`);
