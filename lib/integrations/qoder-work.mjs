import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, relative } from 'node:path';
import {
  planJsonNestedArrayEntry,
  sha256Text,
} from '../managed-files.mjs';
import { planLifecycleUninstall, verifyLifecycle } from './lifecycle.mjs';
import { detectProvider, isDefaultTaskmemHome, resolveProviderHome, resolveTaskmemHome } from './config.mjs';

const skillDirectory = fileURLToPath(new URL('../../templates/integrations/qoder-work', import.meta.url));
const skillSource = readFileSync(join(skillDirectory, 'SKILL.md'), 'utf8');
const skillParts = skillSource.match(/^(---\r?\n[\s\S]*?\r?\n---\r?\n)([\s\S]*)$/u);
if (!skillParts) throw new Error('Packaged QoderWork Skill is missing YAML frontmatter');
const managedSkill = skillParts[2].trimEnd().match(
  /^<!-- taskmem-qoderwork-skill -->\r?\n([\s\S]*)\r?\n<!-- \/taskmem-qoderwork-skill -->$/u,
);
if (!managedSkill) throw new Error('Packaged QoderWork Skill is missing its managed boundary');

function hash(value) { return createHash('sha256').update(value).digest('hex'); }

function directorySnapshot(root) {
  const rootEntry = lstatSync(root);
  const records = [];
  const entries = [];
  function visit(current) {
    for (const name of readdirSync(current).sort()) {
      const path = join(current, name);
      const entry = lstatSync(path);
      const rel = relative(root, path);
      const mode = entry.mode & 0o777;
      if (entry.isSymbolicLink()) throw new Error(`Packaged QoderWork Skill contains a symbolic link: ${rel}`);
      if (entry.isDirectory()) {
        records.push(`${rel}\0directory\0${mode.toString(8)}\0`);
        entries.push({ path: rel, type: 'directory', mode });
        visit(path);
      } else if (entry.isFile()) {
        const sha256 = hash(readFileSync(path));
        records.push(`${rel}\0file\0${mode.toString(8)}\0${sha256}`);
        entries.push({ path: rel, type: 'file', mode, sha256 });
      } else throw new Error(`Packaged QoderWork Skill contains an unsupported entry: ${rel}`);
    }
  }
  if (!rootEntry.isDirectory() || rootEntry.isSymbolicLink()) throw new Error('Packaged QoderWork Skill must be a real directory');
  visit(root);
  return Object.freeze({
    exists: true,
    type: 'directory',
    mode: rootEntry.mode & 0o777,
    sha256: hash(records.join('\n')),
    entries: Object.freeze(entries),
  });
}

const packagedSkill = directorySnapshot(skillDirectory);
const absentDigest = sha256Text('');

function shellQuote(value) {
  return `'${String(value).replace(/'/g, `'"'"'`)}'`;
}

function handler(taskmemHome, defaultHome) {
  const target = defaultHome
    ? '"$HOME/.taskmem/adapters/qoder-work-stop-check.mjs"'
    : shellQuote(join(taskmemHome, 'adapters', 'qoder-work-stop-check.mjs'));
  return { type: 'command', command: `/usr/bin/env node ${target}`, timeout: 10 };
}

function targets(args) {
  const home = resolveProviderHome(args, {
    explicitKey: 'qoderWorkHome', envKey: 'QODERWORK_CONFIG_DIR', directory: '.qoderwork',
  });
  return {
    home,
    skill: join(home, 'skills', 'taskmem'),
    settings: join(home, 'settings.json'),
  };
}

function skillPlan(current) {
  const exists = current?.exists === true;
  if (exists && (current.type !== 'directory' || current.mode !== packagedSkill.mode
    || current.sha256 !== packagedSkill.sha256)) {
    throw new Error('Refusing to replace an existing unmanaged QoderWork Skill directory');
  }
  return {
    action: exists ? 'adopt-managed-directory' : 'create-managed-directory',
    before_sha256: exists ? packagedSkill.sha256 : absentDigest,
    after_sha256: packagedSkill.sha256,
    uninstall_sha256: absentDigest,
    managed_sha256: packagedSkill.sha256,
    locator: {
      kind: 'managed-directory',
      root_mode: packagedSkill.mode,
      entries: packagedSkill.entries,
      managed_sha256: packagedSkill.sha256,
    },
  };
}

function stopPlan(args, home) {
  const before = args.files?.['settings.json'] || '{}';
  const taskmemHome = resolveTaskmemHome(args);
  return planJsonNestedArrayEntry(before, {
    path: ['hooks', 'Stop'], match: { matcher: '' }, nestedPath: ['hooks'],
  }, handler(taskmemHome, isDefaultTaskmemHome(args, taskmemHome, home)));
}

export const qoderWorkIntegration = {
  id: 'qoder_work',
  detect(args = {}) {
    return { id: 'qoder_work', ...detectProvider(args, {
      explicitKey: 'qoderWorkHome', envKey: 'QODERWORK_CONFIG_DIR', directory: '.qoderwork', executable: 'qoderwork',
    }) };
  },
  planSetup(args = {}) {
    const resolved = targets(args);
    return {
      provider: 'qoder_work', operation: 'setup', writes: false,
      targets: [
        {
          kind: 'managed-directory', target: resolved.skill, owner: 'taskmem-qoderwork-skill',
          plan: skillPlan(args.directories?.taskmem || { exists: false, type: 'absent', mode: null, sha256: null }),
        },
        {
          kind: 'json-nested-array-entry', target: resolved.settings, owner: 'taskmem-qoderwork-stop-hook',
          plan: stopPlan(args, resolved.home),
        },
      ],
    };
  },
  verify(args = {}) {
    const resolved = targets(args);
    return verifyLifecycle('qoder_work', args, { expectedTargets: [resolved.skill, resolved.settings] });
  },
  planUninstall(args = {}) {
    const resolved = targets(args);
    return planLifecycleUninstall('qoder_work', args, { expectedTargets: [resolved.skill, resolved.settings] });
  },
};
