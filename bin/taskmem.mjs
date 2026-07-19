#!/usr/bin/env node
import { fail, output, parseArgs, runCli, TaskmemError } from '../lib/core.mjs';
import { doctorTaskmem, installTaskmem, uninstallTaskmem } from '../lib/install.mjs';

const [command = 'help', ...argv] = process.argv.slice(2);
const coreOperations = new Map([
  ['init', 'init'],
  ['validate', 'validate'],
  ['resume', 'resume'],
  ['log', 'log'],
  ['checkpoint', 'log'],
  ['handoff', 'handoff'],
  ['transfer-controller', 'transfer-controller'],
]);

if (coreOperations.has(command)) {
  runCli(coreOperations.get(command), argv);
} else {
  const args = parseArgs(argv);
  try {
    let result;
    if (command === 'install') result = installTaskmem(args);
    else if (command === 'doctor') result = doctorTaskmem(args);
    else if (command === 'uninstall') result = uninstallTaskmem(args);
    else if (command === '--version' || command === 'version') result = '0.1.0';
    else if (command === 'help' || command === '--help') {
      result = 'Usage: taskmem <init|validate|resume|checkpoint|handoff|transfer-controller|install|doctor|uninstall> [options]';
    } else {
      throw new TaskmemError(`Unknown command: ${command}`);
    }
    output(result, args);
  } catch (error) {
    fail(error, args);
  }
}
