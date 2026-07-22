#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const FINAL_REPOSITORY = 'https://github.com/pessiilee-eng/TaskMem';
const PUBLIC_NPM_REGISTRY = 'https://registry.npmjs.org';
const INTERRUPTION_STAGE = 'registry-interruption-checkpoint';
const INTERRUPTION_NEXT_STEP = 'Resume after the public registry interruption checkpoint';
const verifierRoot = dirname(dirname(fileURLToPath(import.meta.url)));

function fail(message) { throw new Error(message); }
function json(result, label) {
  if (result.status !== 0) fail(`${label} failed: ${result.error?.message || result.stderr || result.stdout}`);
  try { return JSON.parse(result.stdout); }
  catch { fail(`${label} did not emit JSON`); }
}
function run(command, args, options = {}) {
  return spawnSync(command, args, {
    cwd: options.cwd, env: options.env, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024,
  });
}
function confirmed(command, args, context, label) {
  const preview = json(run(command, [...args, '--dry-run', '--json'], context), `${label} preview`);
  return json(run(command, [...args, '--confirm-plan', preview.plan_sha256, '--json'], context), label);
}
function normalizeRepository(value) {
  return String(value || '').replace(/^git\+/, '').replace(/\.git$/, '');
}
function inside(root, path) {
  const rel = relative(resolve(root), resolve(path));
  return rel === '' || (!rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel));
}

export function evaluateInterruptionEvidence({ activation, checkpoint, resume, projectName }) {
  const checkpointPassed = activation?.activation_complete === true
    && typeof activation.updated_at === 'string'
    && typeof checkpoint?.updated_at === 'string'
    && checkpoint.updated_at !== activation.updated_at
    && checkpoint.stage === INTERRUPTION_STAGE
    && checkpoint.next_step === INTERRUPTION_NEXT_STEP;
  const resumePassed = checkpointPassed
    && resume?.project_name === projectName
    && resume.updated_at === checkpoint.updated_at
    && resume.stage === INTERRUPTION_STAGE
    && resume.next_step === INTERRUPTION_NEXT_STEP;
  return { checkpoint: checkpointPassed, interruption_resume: resumePassed };
}

export async function acquirePublicArtifact(context, {
  baseEnv = process.env,
  runCommand = run,
  fetchPage = fetch,
} = {}) {
  const env = { ...baseEnv };
  const proxyVariables = new Set(['http_proxy', 'https_proxy', 'all_proxy', 'no_proxy']);
  for (const key of Object.keys(env)) {
    const normalized = key.toLowerCase();
    if (normalized.startsWith('npm_config_') || proxyVariables.has(normalized)) delete env[key];
  }
  Object.assign(env, {
    HOME: context.home,
    npm_config_cache: context.cache,
    npm_config_audit: 'false',
    npm_config_fund: 'false',
  });
  const spec = `${context.packageName}@${context.version}`;
  const packed = json(runCommand('npm', [
    'pack', spec, '--json', '--ignore-scripts', '--pack-destination', context.workspace,
    '--registry', PUBLIC_NPM_REGISTRY,
  ], { cwd: context.workspace, env }), 'public npm pack');
  if (!Array.isArray(packed) || packed.length !== 1 || !packed[0]?.filename) fail('Public npm pack returned an unexpected artifact');
  const tarball = join(context.workspace, packed[0].filename);
  const metadata = json(runCommand('npm', [
    'view', spec, 'name', 'version', 'repository', '--json',
    '--registry', PUBLIC_NPM_REGISTRY,
  ], { cwd: context.workspace, env }), 'public npm metadata');
  const response = await fetchPage(`https://www.npmjs.com/package/${encodeURIComponent(context.packageName)}/v/${encodeURIComponent(context.version)}`);
  if (!response.ok) fail(`Public npm page fetch failed with HTTP ${response.status}`);
  return { bytes: readFileSync(tarball), tarball, metadata, npmPage: await response.text() };
}

const defaultDependencies = {
  async createFreshRoots() {
    const root = mkdtempSync(join(tmpdir(), 'taskmem-public-registry-'));
    const home = join(root, 'home');
    const cache = join(root, 'npm-cache');
    const workspace = join(root, 'workspace');
    mkdirSync(home, { mode: 0o700 });
    mkdirSync(cache, { mode: 0o700 });
    mkdirSync(workspace, { mode: 0o700 });
    return {
      home, cache, workspace, home_was_empty: readdirSync(home).length === 0,
      cache_was_empty: readdirSync(cache).length === 0,
      cleanup: () => rmSync(root, { recursive: true, force: true }),
    };
  },
  acquire: acquirePublicArtifact,
  async journey(context) {
    const env = {
      ...process.env, HOME: context.home, USERPROFILE: context.home,
      TASKMEM_HOME: join(context.home, '.taskmem'), CODEX_HOME: join(context.home, '.codex'),
      npm_config_cache: context.cache, npm_config_audit: 'false', npm_config_fund: 'false',
    };
    const projectParent = join(context.workspace, 'projects');
    mkdirSync(projectParent, { recursive: true });
    const npx = ['npx', '--yes', '--offline', '--package', context.tarball, 'taskmem'];
    const setupArgs = ['setup', '--agents', 'codex', '--project-parent', projectParent];
    const setup = confirmed(npx[0], [...npx.slice(1), ...setupArgs], { cwd: context.workspace, env }, 'public npx taskmem setup');
    const proposal = {
      kind: 'new', project_name: 'Registry Verification', slug: 'registry-verification',
      project_goal: 'Verify the public TaskMem release', project_parent: projectParent,
      agent_mode: 'single', controller: 'codex', stage: 'verification',
      next_step: 'Resume from the public artifact', source_session: 'public-registry-verification',
    };
    const activateArgs = ['activate', '--proposal-json', JSON.stringify(proposal)];
    const activation = confirmed(npx[0], [...npx.slice(1), ...activateArgs], { cwd: context.workspace, env }, 'public activation');
    const project = join(projectParent, proposal.slug);
    const adapter = join(env.TASKMEM_HOME, 'adapters', 'codex.mjs');
    const checkpointReason = 'Public registry interruption checkpoint';
    const checkpoint = json(run(process.execPath, [
      adapter, 'log', '--root', project, '--held', activation.updated_at,
      '--reason', checkpointReason,
      '--stage', INTERRUPTION_STAGE, '--next-step', INTERRUPTION_NEXT_STEP,
      '--json',
    ], { cwd: context.workspace, env }), 'public interruption checkpoint');
    const resume = json(run(process.execPath, [adapter, 'resume', '--root', project, '--json'], {
      cwd: context.workspace, env,
    }), 'public post-interruption resume');
    const doctor = json(run(npx[0], [...npx.slice(1), 'doctor', '--json'], { cwd: context.workspace, env }), 'public doctor');
    const uninstall = confirmed(npx[0], [...npx.slice(1), 'uninstall'], { cwd: context.workspace, env }, 'public uninstall');
    const interruption = evaluateInterruptionEvidence({
      activation, checkpoint, resume, projectName: proposal.project_name,
    });
    return {
      setup: setup.ok === true, activation: activation.activation_complete === true,
      ...interruption,
      doctor: doctor.ok === true, uninstall: uninstall.uninstalled === true,
      runtime_source: 'downloaded-artifact', checkout_used: false,
    };
  },
};

function validateInputs(options) {
  if (!options?.packageName || !/^[a-z0-9][a-z0-9._-]*$/.test(options.packageName)) fail('Expected package name is required');
  if (!/^\d+\.\d+\.\d+$/.test(options.expectedVersion || '')) fail('Expected version is invalid');
  if (!/^[a-f0-9]{64}$/.test(options.expectedSha256 || '')) fail('Expected artifact SHA-256 is invalid');
  if (options.repository !== FINAL_REPOSITORY) fail(`Repository mismatch: expected ${FINAL_REPOSITORY}`);
  const tag = options.tagEvidence;
  if (!tag || tag.kind !== 'taskmem.tag-evidence' || tag.version !== 1 || tag.passed !== true || tag.linked_paths !== 'passed') fail('Passed private-tag evidence is required');
  if (tag.repository_visibility !== 'private') fail('Tag evidence must prove private repository visibility');
  if (tag.repository !== options.repository) fail('Tag evidence repository mismatch');
  if (tag.tag !== `v${options.expectedVersion}`) fail('Tag evidence version mismatch');
  if (!/^[a-f0-9]{40}$/.test(tag.commit || '')) fail('Tag evidence commit is invalid');
  if (tag.artifact_sha256 !== options.expectedSha256) fail('Tag evidence artifact SHA-256 mismatch');
  return tag;
}

export async function verifyPublicRegistry(options, dependencies = defaultDependencies) {
  const tag = validateInputs(options);
  const roots = await dependencies.createFreshRoots();
  try {
    if (!roots?.home_was_empty) fail('Registry verification requires a fresh HOME');
    if (!roots?.cache_was_empty) fail('Registry verification requires a fresh npm cache');
    for (const key of ['home', 'cache', 'workspace']) if (typeof roots[key] !== 'string' || !roots[key]) fail(`Fresh roots are missing ${key}`);
    const projectRoot = options.projectRoot || verifierRoot;
    for (const key of ['home', 'cache', 'workspace']) {
      if (inside(projectRoot, roots[key])) fail(`Fresh ${key} must be outside the source checkout`);
    }
    const context = {
      packageName: options.packageName, version: options.expectedVersion,
      expectedSha256: options.expectedSha256, repository: options.repository,
      home: roots.home, cache: roots.cache, workspace: roots.workspace,
    };
    const acquired = await dependencies.acquire(context);
    if (!acquired?.bytes || !Buffer.isBuffer(acquired.bytes)) fail('Registry acquisition did not return tarball bytes');
    const actual = createHash('sha256').update(acquired.bytes).digest('hex');
    if (actual !== options.expectedSha256) fail('Public registry tarball bytes do not match expected SHA-256');
    if (acquired.metadata?.name !== options.packageName || acquired.metadata?.version !== options.expectedVersion) fail('Public package metadata identity mismatch');
    if (normalizeRepository(acquired.metadata?.repository?.url || acquired.metadata?.repository) !== options.repository) fail('Public repository metadata mismatch');
    if (typeof acquired.npmPage !== 'string' || !acquired.npmPage) fail('Public npm page fetch did not return content');
    if (!/<h1(?:\s[^>]*)?>\s*TaskMem\s*<\/h1>/i.test(acquired.npmPage)) fail('Rendered npm page is missing the README headline');
    for (const required of [options.expectedVersion, 'npx taskmem setup', options.repository]) {
      if (!acquired.npmPage.includes(required)) fail(`Rendered npm page is missing required content: ${required}`);
    }
    const journey = await dependencies.journey({ ...context, tarball: acquired.tarball, bytes: acquired.bytes });
    if (journey?.runtime_source !== 'downloaded-artifact' || journey?.checkout_used !== false) fail('Journey must use only the downloaded artifact and never the checkout');
    for (const gate of ['setup', 'activation', 'checkpoint', 'interruption_resume', 'doctor', 'uninstall']) {
      if (journey[gate] !== true) fail(`Public registry journey ${gate} gate failed`);
    }
    return {
      kind: 'taskmem.registry-evidence', version: 1, package: options.packageName,
      release: options.expectedVersion, repository: options.repository,
      prepublish_repository_visibility: 'private', tag: tag.tag, commit: tag.commit,
      artifact_sha256: options.expectedSha256, fresh_home: true, fresh_npm_cache: true,
      npm_page: 'passed', rendered_readme: 'passed', repository_metadata: 'passed',
      journey: 'passed', passed: true,
    };
  } finally { await roots?.cleanup?.(); }
}

function parse(argv) {
  const options = { repository: FINAL_REPOSITORY };
  const allowed = new Set(['package', 'version', 'expected-sha256-file', 'tag-evidence', 'repository', 'output']);
  for (let index = 0; index < argv.length; index += 2) {
    const token = argv[index];
    if (!token?.startsWith('--') || !allowed.has(token.slice(2))) fail(`Unknown argument: ${token}`);
    const value = argv[index + 1];
    if (!value || value.startsWith('--')) fail(`${token} requires a value`);
    const key = token.slice(2);
    if (key !== 'repository' && options[key]) fail(`Duplicate ${token}`);
    options[key] = value;
  }
  for (const key of ['package', 'version', 'expected-sha256-file', 'tag-evidence', 'output']) if (!options[key]) fail(`--${key} is required`);
  return options;
}

function checksumFromFile(path) {
  const match = readFileSync(resolve(path), 'utf8').match(/^([a-f0-9]{64})  [A-Za-z0-9._-]+\.tgz\n$/);
  if (!match) fail('Expected SHA-256 file is invalid');
  return match[1];
}

if (resolve(process.argv[1] || '') === fileURLToPath(import.meta.url)) {
  try {
    const args = parse(process.argv.slice(2));
    const tagEvidence = JSON.parse(readFileSync(resolve(args['tag-evidence']), 'utf8'));
    const evidence = await verifyPublicRegistry({
      packageName: args.package, expectedVersion: args.version,
      expectedSha256: checksumFromFile(args['expected-sha256-file']),
      tagEvidence, repository: args.repository,
    });
    writeFileSync(resolve(args.output), `${JSON.stringify(evidence, null, 2)}\n`, { flag: 'wx', mode: 0o644 });
  } catch (error) { process.stderr.write(`${error.message}\n`); process.exitCode = 1; }
}
