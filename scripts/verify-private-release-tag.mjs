#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateAggregatedCiEvidence } from './aggregate-ci-evidence.mjs';

const FINAL_REPOSITORY = 'https://github.com/pessiilee-eng/TaskMem';

function fail(message) { throw new Error(message); }

function repositorySlug(repository) {
  const match = String(repository).match(/^https:\/\/github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)$/);
  if (!match) fail(`Repository must be a canonical GitHub URL: ${repository}`);
  return match[1];
}

function run(command, args) {
  const result = spawnSync(command, args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  if (result.status !== 0) fail(`${command} ${args.join(' ')} failed: ${result.error?.message || result.stderr || result.stdout}`);
  return result.stdout;
}

const defaultDependencies = {
  async github(operation, { slug }) {
    if (operation === 'auth') {
      run('gh', ['auth', 'status', '--hostname', 'github.com']);
      return { authenticated: true };
    }
    if (operation === 'repository') return JSON.parse(run('gh', ['api', `repos/${slug}`]));
    fail(`Unsupported GitHub operation: ${operation}`);
  },
  async git(args) { return run('git', args); },
};

function validateCiEvidence(value) {
  try { return validateAggregatedCiEvidence(value); }
  catch (error) { fail(`CI evidence is invalid: ${error.message}`); }
}

function tagTarget(output, tag) {
  const rows = String(output).trim().split(/\r?\n/).filter(Boolean).map(line => line.split(/\s+/));
  const direct = rows.find(([, ref]) => ref === `refs/tags/${tag}`)?.[0];
  const peeled = rows.find(([, ref]) => ref === `refs/tags/${tag}^{}`)?.[0];
  const target = peeled || direct;
  if (!target) fail(`Remote tag ${tag} does not exist`);
  if (!/^[a-f0-9]{40}$/.test(target)) fail(`Remote tag ${tag} returned an invalid target`);
  return target;
}

function linkedProofPaths(readme, repository, tag) {
  const escaped = repository.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const allProofLinks = [...String(readme).matchAll(new RegExp(`${escaped}\\/(?:blob|raw)\\/([^/]+)\\/(docs\\/(?:assets|evidence)\\/[^)\\s"'?#]+)`, 'g'))];
  if (!allProofLinks.length) fail('README must contain immutable tagged evidence links');
  const mutable = allProofLinks.filter(match => match[1] !== tag);
  if (mutable.length) fail(`README evidence links must use immutable tag ${tag}, not ${mutable[0][1]}`);
  return [...new Set(allProofLinks.map(match => match[2]))].sort();
}

export async function verifyPrivateReleaseTag(options, dependencies = defaultDependencies) {
  const repository = options?.repository || FINAL_REPOSITORY;
  if (repository !== FINAL_REPOSITORY) fail(`Repository mismatch: expected ${FINAL_REPOSITORY}`);
  const slug = repositorySlug(repository);
  const tag = options?.tag;
  if (!/^v\d+\.\d+\.\d+$/.test(tag || '')) fail('Tag must be an immutable semantic release tag');
  const ci = validateCiEvidence(options?.ciEvidence);

  const auth = await dependencies.github('auth', { repository, slug });
  if (auth?.authenticated !== true) fail('Authenticated GitHub repository verification is required');
  const metadata = await dependencies.github('repository', { repository, slug });
  const metadataUrl = metadata?.html_url || metadata?.url;
  const metadataSlug = metadata?.full_name || metadata?.nameWithOwner;
  if (metadata?.visibility !== 'private') fail('Repository visibility must be exactly private');
  if (metadataSlug !== slug || metadataUrl !== repository) fail('Authenticated repository metadata does not match the final repository');

  const remote = await dependencies.git(['ls-remote', repository, `refs/tags/${tag}`, `refs/tags/${tag}^{}`]);
  const target = tagTarget(remote, tag);
  if (target !== ci.commit) fail(`Remote tag target does not match CI commit ${ci.commit}`);
  const readme = await dependencies.git(['show', `${target}:README.md`]);
  const linkedPaths = linkedProofPaths(readme, repository, tag);
  const tree = new Set(String(await dependencies.git(['ls-tree', '-r', '--name-only', target])).split(/\r?\n/).filter(Boolean));
  const missing = linkedPaths.filter(path => !tree.has(path));
  if (missing.length) fail(`Tagged tree is missing linked path: ${missing.join(', ')}`);
  return {
    kind: 'taskmem.tag-evidence', version: 1, repository,
    repository_visibility: 'private', tag, commit: ci.commit,
    artifact_sha256: ci.artifact_sha256, linked_paths: 'passed', passed: true,
  };
}

function parse(argv) {
  const options = { repository: FINAL_REPOSITORY };
  const allowed = new Set(['repository', 'tag', 'ci-evidence', 'output']);
  for (let index = 0; index < argv.length; index += 2) {
    const token = argv[index];
    if (!token?.startsWith('--') || !allowed.has(token.slice(2))) fail(`Unknown argument: ${token}`);
    const value = argv[index + 1];
    if (!value || value.startsWith('--')) fail(`${token} requires a value`);
    const key = token.slice(2);
    if (key !== 'repository' && options[key]) fail(`Duplicate ${token}`);
    options[key] = value;
  }
  for (const key of ['tag', 'ci-evidence', 'output']) if (!options[key]) fail(`--${key} is required`);
  return options;
}

if (resolve(process.argv[1] || '') === fileURLToPath(import.meta.url)) {
  try {
    const args = parse(process.argv.slice(2));
    const ciEvidence = JSON.parse(readFileSync(resolve(args['ci-evidence']), 'utf8'));
    const evidence = await verifyPrivateReleaseTag({ repository: args.repository, tag: args.tag, ciEvidence });
    writeFileSync(resolve(args.output), `${JSON.stringify(evidence, null, 2)}\n`, { flag: 'wx', mode: 0o644 });
  } catch (error) { process.stderr.write(`${error.message}\n`); process.exitCode = 1; }
}
