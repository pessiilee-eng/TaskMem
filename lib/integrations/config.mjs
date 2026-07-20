import { accessSync, constants, existsSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, isAbsolute, join } from 'node:path';

function environment(args) {
  return args.env === undefined ? process.env : args.env;
}

export function resolveProviderHome(args, { explicitKey, envKey, directory }) {
  const env = environment(args);
  const explicit = args[explicitKey] || env?.[envKey];
  const resolved = explicit || join(args.home || env?.HOME || homedir(), directory);
  if (typeof resolved !== 'string' || !isAbsolute(resolved)) throw new Error(`${envKey} must resolve to an absolute path`);
  return resolved;
}

export function resolveTaskmemHome(args) {
  const env = environment(args);
  const resolved = args.taskmemHome || env?.TASKMEM_HOME || join(args.home || env?.HOME || homedir(), '.taskmem');
  if (typeof resolved !== 'string' || !isAbsolute(resolved)) throw new Error('TASKMEM_HOME must resolve to an absolute path');
  return resolved;
}

export function isDefaultTaskmemHome(args, resolved = resolveTaskmemHome(args), providerHome = undefined) {
  const env = environment(args);
  const userHome = args.home || (providerHome ? dirname(providerHome) : env?.HOME || homedir());
  return !env?.TASKMEM_HOME && resolved === join(userHome, '.taskmem');
}

export function detectProvider(args, options) {
  const home = resolveProviderHome(args, options);
  const exists = args.exists || existsSync;
  const homeDetected = Boolean(exists(home));
  let executableDetected;
  if (typeof args.executableExists === 'function') executableDetected = Boolean(args.executableExists(options.executable));
  else {
    const env = environment(args);
    const path = args.path === undefined ? env?.PATH : args.path;
    executableDetected = typeof path === 'string' && path.split(delimiter).filter(Boolean).some(directory => {
      const candidate = join(directory, options.executable);
      if (typeof args.executableInfo === 'function') {
        const info = args.executableInfo(candidate);
        return info?.isFile === true && info?.executable === true;
      }
      try {
        if (!statSync(candidate).isFile()) return false;
        accessSync(candidate, constants.X_OK);
        return true;
      } catch { return false; }
    });
  }
  return { home, executable: options.executable, home_detected: homeDetected, executable_detected: executableDetected, detected: homeDetected || executableDetected };
}
