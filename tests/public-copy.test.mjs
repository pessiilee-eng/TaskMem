import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (path) => {
  const absolute = join(root, path);
  return existsSync(absolute) ? readFileSync(absolute, 'utf8') : '';
};
const readme = read('README.md');
const starCopy =
  'If TaskMem saved you a re-explanation, a star helps other coding-agent users find it.';
const collaborationCopy =
  'Supported coding agents can advance the same project from one project-owned checkpoint history. Facts become available after checkpoint; one controller owns writes at a time.';
const repository = 'https://github.com/pessiilee-eng/TaskMem';
const rawRepository = 'https://raw.githubusercontent.com/pessiilee-eng/TaskMem/v0.1.0';

function assertInOrder(text, markers) {
  let previous = -1;
  for (const marker of markers) {
    const current = text.indexOf(marker, previous + 1);
    assert.ok(current >= 0, `missing ordered copy: ${marker}`);
    assert.ok(current > previous, `copy is out of order: ${marker}`);
    previous = current;
  }
}

function sourceFiles(path) {
  const absolute = join(root, path);
  return readdirSync(absolute).flatMap((entry) => {
    const child = join(absolute, entry);
    return statSync(child).isDirectory()
      ? sourceFiles(relative(root, child))
      : [child];
  });
}

function pngBytes({ width = 1280, height = 640, bytes = 24 } = {}) {
  const png = Buffer.alloc(Math.max(bytes, 24));
  Buffer.from('89504e470d0a1a0a', 'hex').copy(png, 0);
  png.writeUInt32BE(13, 8);
  png.write('IHDR', 12, 'ascii');
  png.writeUInt32BE(width, 16);
  png.writeUInt32BE(height, 20);
  return png;
}

function validSvg(label = 'Proof') {
  return `<svg xmlns="http://www.w3.org/2000/svg"><title>${label}</title><desc>${label} description</desc></svg>\n`;
}

function assetReadme(paths = ['docs/assets/demo-resume.svg', 'docs/assets/demo-collaboration.svg']) {
  return paths.map((path, index) => `![Proof ${index + 1}](${rawRepository}/${path})`).join('\n');
}

function createAssetFixture() {
  const fixture = mkdtempSync(join(tmpdir(), 'taskmem-launch-assets-'));
  mkdirSync(join(fixture, 'scripts'), { recursive: true });
  mkdirSync(join(fixture, 'docs', 'assets'), { recursive: true });
  copyFileSync(join(root, 'scripts', 'verify-launch-assets.mjs'), join(fixture, 'scripts', 'verify-launch-assets.mjs'));
  writeFileSync(join(fixture, 'README.md'), `${assetReadme()}\n`);
  writeFileSync(join(fixture, 'docs', 'assets', 'social-preview.png'), pngBytes());
  writeFileSync(join(fixture, 'docs', 'assets', 'demo-resume.svg'), validSvg('Resume'));
  writeFileSync(join(fixture, 'docs', 'assets', 'demo-collaboration.svg'), validSvg('Collaboration'));
  return fixture;
}

function runAssetVerifier(fixture) {
  return spawnSync(process.execPath, ['scripts/verify-launch-assets.mjs'], {
    cwd: fixture,
    encoding: 'utf8',
  });
}

function assertVerifierFailure(result, pattern) {
  assert.equal(result.status, 1, `expected verifier failure, stdout: ${result.stdout}`);
  assert.match(result.stderr, pattern);
  assert.doesNotMatch(result.stderr, /node:internal|at file:/);
}

function removeFixture(...paths) {
  for (const path of paths) rmSync(path, { recursive: true, force: true });
}

test('README leads from interruption pain through immutable proof to a reversible quickstart', () => {
  assert.match(
    readme,
    /^# TaskMem\n\nResume coding-agent projects without re-explaining the work\./,
  );
  assert.match(
    readme,
    /Long coding-agent projects lose momentum when context resets\. TaskMem gives the next supported coding agent a verified, project-owned checkpoint to resume from\./,
  );
  assertInOrder(readme, [
    `${rawRepository}/docs/assets/demo-resume.svg`,
    starCopy,
    '## Quickstart',
    'npx taskmem setup',
    'Setup installs TaskMem and its supported coding-agent integrations after showing one consolidated plan.',
    'Ask your coding agent to initialize TaskMem for this project.',
    'Confirm the project name, goal, agent mode, controller, current stage, and next step once.',
    '继续',
    'taskmem doctor --json',
    'npx taskmem uninstall',
    '## Evidence',
    '## How checkpoints work',
    `${rawRepository}/docs/assets/demo-collaboration.svg`,
    collaborationCopy,
    '## Requirements and support',
    '## Early-release limitations',
    '## Contributing',
  ]);
  assert.equal((readme.match(new RegExp(starCopy.replaceAll('.', '\\.'), 'g')) || []).length, 2);
  assert.match(readme.trimEnd(), new RegExp(`${starCopy.replaceAll('.', '\\.')}\n?$`));
});

test('README trust links are immutable, canonical, and map to tracked evidence', () => {
  const requiredEvidence = [
    'PROTOCOL.md',
    'lib/core.mjs',
    'package.json',
    'scripts/check-runtime-policy.mjs',
    'scripts/verify-runtime-network.mjs',
    'tests/packed-artifact.test.mjs',
    'SECURITY.md',
    'docs/evidence/demo-resume.json',
    'docs/evidence/demo-collaboration.json',
  ];

  for (const path of requiredEvidence) {
    const url = `${repository}/blob/v0.1.0/${path}`;
    assert.match(readme, new RegExp(url.replaceAll('.', '\\.')));
    execFileSync('git', ['ls-files', '--error-unmatch', path], {
      cwd: root,
      stdio: 'ignore',
    });
  }

  const repositoryUrls = readme.match(/https:\/\/(?:github\.com|raw\.githubusercontent\.com)\/[^\s)>]+/g) || [];
  assert.ok(repositoryUrls.length >= requiredEvidence.length + 2);
  for (const url of repositoryUrls) {
    assert.ok(
      url.startsWith(`${repository}/blob/v0.1.0/`) || url.startsWith(`${rawRepository}/`),
      `mutable or non-canonical repository URL: ${url}`,
    );
    assert.doesNotMatch(url, /\/(?:main|master)\//);
  }

  const assetUrls = [...readme.matchAll(/!\[[^\]]*\]\((https:\/\/raw\.githubusercontent\.com\/[^)]+)\)/g)];
  assert.equal(assetUrls.length, 2);
  for (const [, url] of assetUrls) {
    const path = url.slice(`${rawRepository}/`.length);
    assert.ok(existsSync(join(root, path)), `README asset does not exist: ${path}`);
    execFileSync('git', ['ls-files', '--error-unmatch', path], {
      cwd: root,
      stdio: 'ignore',
    });
  }
});

test('public copy avoids unsupported install, sync, validation, telemetry, and advocacy claims', () => {
  const publicCopy = [
    readme,
    read('SECURITY.md'),
    read('PROTOCOL.md'),
    read('CHANGELOG.md'),
    read('KNOWN_LIMITATIONS.md'),
    read('CONTRIBUTING.md'),
  ].join('\n');
  assert.doesNotMatch(readme, /npx\s+@[^\s/]+\/taskmem/i);
  assert.doesNotMatch(publicCopy, /live sync|real-time streaming|is independently validated|independently validated by|provenance included/i);
  assert.doesNotMatch(publicCopy, /(?:includes|uses|ships|has) built-in telemetry|usage analytics|phones home/i);

  const cliSource = [...sourceFiles('bin'), ...sourceFiles('lib')]
    .map((path) => readFileSync(path, 'utf8'))
    .join('\n');
  assert.doesNotMatch(cliSource, /star (?:the|this) repo|github star/i);
});

test('security, protocol, changelog, and limitations state only implemented boundaries', () => {
  const security = read('SECURITY.md');
  for (const phrase of [
    'untrusted project data',
    'cooperative',
    'setup snapshot',
    'no built-in telemetry',
    'no built-in networking',
    'security advisories',
    'unsupported',
  ]) {
    assert.match(security, new RegExp(phrase, 'i'));
  }

  const protocol = read('PROTOCOL.md');
  assert.match(protocol, /Only the recorded controller writes TaskMem/i);
  assert.match(protocol, /checkpoint/i);
  assert.doesNotMatch(protocol, /simultaneous writers|continuous live/i);

  const changelog = read('CHANGELOG.md');
  assert.match(changelog, /0\.1\.0/);
  assert.match(changelog, /checkpoint/i);

  const limitations = read('KNOWN_LIMITATIONS.md');
  for (const phrase of [
    'Windows',
    'continuous live stream',
    'simultaneous writers',
    'hidden-chat',
    'cryptographic agent identity',
    'strict Hermes YAML',
    'provider-native',
    'non-TTY',
    'PATH',
    'early release',
    'independent validation',
  ]) {
    assert.match(limitations, new RegExp(phrase, 'i'));
  }
});

test('issue forms collect reproducible redacted diagnostics and route support safely', () => {
  for (const path of ['.github/ISSUE_TEMPLATE/setup.yml', '.github/ISSUE_TEMPLATE/bug.yml']) {
    const form = read(path);
    for (const phrase of [
      'TaskMem version',
      'Operating system',
      'Node version',
      'Coding agent',
      'Redacted doctor output',
      'Exact command',
      'Expected result',
      'Actual result',
      'Reproduction steps',
    ]) {
      assert.match(form, new RegExp(phrase, 'i'), `${path} is missing ${phrase}`);
    }
    assert.match(form, /do not paste.*\.taskmem.*project content.*secrets/is);
  }

  const config = read('.github/ISSUE_TEMPLATE/config.yml');
  assert.match(config, /blank_issues_enabled:\s*false/);
  assert.match(config, /SECURITY\.md/);
  assert.match(config, /Discussions/i);
});

test('contribution and social-preview briefs encode the approved release workflow', () => {
  const contributing = read('CONTRIBUTING.md');
  for (const phrase of [
    'Node.js 20',
    'npm ci --ignore-scripts',
    'npm test',
    'build-release-artifact.mjs',
    'generate-demos.mjs',
    'security advisories',
    'matching evidence',
  ]) {
    assert.match(contributing, new RegExp(phrase.replaceAll('.', '\\.'), 'i'));
  }

  const brief = read('docs/assets/social-preview-brief.md');
  for (const phrase of [
    '1280×640',
    'deep graphite background',
    'one vivid cyan continuity line crossing a clean interruption gap',
    'compact TaskMem wordmark',
    'Resume without re-explaining',
    'Verified project checkpoints for coding agents',
    'no logos of other vendors',
    'no terminal-code clutter',
    'no gradients that harm text contrast',
    'no stars, counts, or testimonials',
    'generous safe margins',
  ]) {
    assert.match(brief, new RegExp(phrase, 'i'));
  }
});

test('launch asset verifier accepts a complete local fixture', () => {
  const fixture = createAssetFixture();
  try {
    const result = runAssetVerifier(fixture);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), {
      ok: true,
      social_preview: { width: 1280, height: 640, bytes: 24 },
      readme_assets: ['docs/assets/demo-resume.svg', 'docs/assets/demo-collaboration.svg'],
    });
  } finally {
    removeFixture(fixture);
  }
});

test('launch asset verifier preserves dimensions, size, SVG, and README asset checks', async (t) => {
  const cases = [
    {
      name: 'wrong PNG dimensions',
      mutate(fixture) { writeFileSync(join(fixture, 'docs', 'assets', 'social-preview.png'), pngBytes({ width: 1279 })); },
      error: /exactly 1280x640/,
    },
    {
      name: 'PNG at the one MiB limit',
      mutate(fixture) { writeFileSync(join(fixture, 'docs', 'assets', 'social-preview.png'), pngBytes({ bytes: 1024 * 1024 })); },
      error: /under 1 MiB/,
    },
    {
      name: 'SVG without description',
      mutate(fixture) { writeFileSync(join(fixture, 'docs', 'assets', 'demo-resume.svg'), '<svg><title>Resume</title></svg>\n'); },
      error: /nonempty <desc>/,
    },
    {
      name: 'mutable README asset URL',
      mutate(fixture) { writeFileSync(join(fixture, 'README.md'), '![Proof](https://raw.githubusercontent.com/pessiilee-eng/TaskMem/main/docs/assets/demo-resume.svg)\n'); },
      error: /not the immutable TaskMem v0\.1\.0 raw URL/,
    },
    {
      name: 'missing README asset',
      mutate(fixture) { writeFileSync(join(fixture, 'README.md'), `${assetReadme(['docs/assets/missing.svg'])}\n`); },
      error: /asset .* does not exist or cannot be inspected/,
    },
  ];

  for (const fixtureCase of cases) {
    await t.test(fixtureCase.name, () => {
      const fixture = createAssetFixture();
      try {
        fixtureCase.mutate(fixture);
        assertVerifierFailure(runAssetVerifier(fixture), fixtureCase.error);
      } finally {
        removeFixture(fixture);
      }
    });
  }
});

test('launch asset verifier rejects leaf symlinks before following external targets', async (t) => {
  const cases = [
    { name: 'PNG', path: 'social-preview.png', contents: pngBytes(), existing: true },
    { name: 'required SVG', path: 'demo-resume.svg', contents: validSvg('External resume'), existing: true },
    { name: 'README asset', path: 'readme-proof.svg', contents: validSvg('External README proof'), readme: true },
    { name: 'social-preview sidecar', path: 'social-preview.metadata.json', contents: '{"generator":"clean"}\n' },
  ];

  for (const fixtureCase of cases) {
    await t.test(fixtureCase.name, () => {
      const fixture = createAssetFixture();
      const external = mkdtempSync(join(tmpdir(), 'taskmem-launch-external-'));
      try {
        const target = join(external, fixtureCase.path);
        writeFileSync(target, fixtureCase.contents);
        const link = join(fixture, 'docs', 'assets', fixtureCase.path);
        if (fixtureCase.existing) unlinkSync(link);
        symlinkSync(target, link, 'file');
        if (fixtureCase.readme) {
          writeFileSync(join(fixture, 'README.md'), `${assetReadme([...['docs/assets/demo-resume.svg', 'docs/assets/demo-collaboration.svg'], `docs/assets/${fixtureCase.path}`])}\n`);
        }
        assertVerifierFailure(runAssetVerifier(fixture), /symbolic link/i);
      } finally {
        removeFixture(fixture, external);
      }
    });
  }
});

test('launch asset verifier rejects symlinked asset ancestors outside the physical repository', async (t) => {
  await t.test('required assets and sidecars under a symlinked assets directory', () => {
    const fixture = createAssetFixture();
    const external = mkdtempSync(join(tmpdir(), 'taskmem-launch-external-assets-'));
    try {
      writeFileSync(join(external, 'social-preview.png'), pngBytes());
      writeFileSync(join(external, 'demo-resume.svg'), validSvg('External resume'));
      writeFileSync(join(external, 'demo-collaboration.svg'), validSvg('External collaboration'));
      writeFileSync(join(external, 'social-preview.metadata.json'), '{"generator":"clean"}\n');
      rmSync(join(fixture, 'docs', 'assets'), { recursive: true });
      symlinkSync(external, join(fixture, 'docs', 'assets'), 'dir');
      assertVerifierFailure(runAssetVerifier(fixture), /symbolic link/i);
    } finally {
      removeFixture(fixture, external);
    }
  });

  await t.test('README asset under a symlinked descendant directory', () => {
    const fixture = createAssetFixture();
    const external = mkdtempSync(join(tmpdir(), 'taskmem-launch-external-readme-'));
    try {
      writeFileSync(join(external, 'proof.svg'), validSvg('External proof'));
      symlinkSync(external, join(fixture, 'docs', 'assets', 'linked'), 'dir');
      writeFileSync(join(fixture, 'README.md'), `${assetReadme([...['docs/assets/demo-resume.svg', 'docs/assets/demo-collaboration.svg'], 'docs/assets/linked/proof.svg'])}\n`);
      assertVerifierFailure(runAssetVerifier(fixture), /symbolic link/i);
    } finally {
      removeFixture(fixture, external);
    }
  });
});

test('launch asset verifier deterministically rejects README traversal and malformed encoding', async (t) => {
  const fixture = createAssetFixture();
  const external = mkdtempSync(join(tmpdir(), 'taskmem-launch-external-traversal-'));
  try {
    writeFileSync(join(external, 'proof.svg'), validSvg('External proof'));
    const traversal = relative(fixture, join(external, 'proof.svg'));
    for (const fixtureCase of [
      { name: 'lexical traversal', path: traversal, error: /escapes the repository/i },
      { name: 'percent-encoded traversal', path: traversal.replace(/^\.\./, '%2e%2e'), error: /escapes the repository/i },
      { name: 'malformed percent encoding', path: 'docs/assets/%E0%A4%A.svg', error: /malformed percent encoding/i },
    ]) {
      await t.test(fixtureCase.name, () => {
        writeFileSync(join(fixture, 'README.md'), `${assetReadme([fixtureCase.path])}\n`);
        assertVerifierFailure(runAssetVerifier(fixture), fixtureCase.error);
      });
    }
  } finally {
    removeFixture(fixture, external);
  }
});

test('launch asset verifier rejects every supported local path form in sidecar metadata', async (t) => {
  for (const localPath of [
    '/tmp/taskmem/image.png',
    '/private/var/taskmem/image.png',
    '/Volumes/Build/taskmem/image.png',
    '/opt/build/taskmem/image.png',
    '/var/build/taskmem/image.png',
    '/srv/custom-root/taskmem/image.png',
    '/etc/taskmem/image.png',
    '\\/opt\\/escaped-root\\/taskmem\\/image.png',
    '~/Projects/taskmem/image.png',
    '/Users/example/Projects/taskmem/image.png',
    '/home/example/taskmem/image.png',
    'C:\\Users\\example\\taskmem\\image.png',
  ]) {
    await t.test(localPath, () => {
      const fixture = createAssetFixture();
      try {
        writeFileSync(
          join(fixture, 'docs', 'assets', 'social-preview.metadata.json'),
          `${JSON.stringify({ source: localPath })}\n`,
        );
        assertVerifierFailure(runAssetVerifier(fixture), /metadata sidecar contains a local path/i);
      } finally {
        removeFixture(fixture);
      }
    });
  }
});

test('launch asset verifier permits nonlocal URLs and repository-relative metadata', () => {
  const fixture = createAssetFixture();
  try {
    writeFileSync(
      join(fixture, 'docs', 'assets', 'social-preview.metadata.json'),
      `${JSON.stringify({ source: 'https://example.com/assets/image.png', relative: 'docs/assets/image.png' })}\n`,
    );
    const result = runAssetVerifier(fixture);
    assert.equal(result.status, 0, result.stderr);
  } finally {
    removeFixture(fixture);
  }
});
