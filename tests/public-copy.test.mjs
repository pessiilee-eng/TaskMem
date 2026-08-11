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
const readmeZh = read('README.zh-CN.md');
const starCopy =
  'If TaskMem saved you a re-explanation, a star helps other coding-agent users find it.';
const collaborationCopy =
  'Supported coding agents can advance the same project from one project-owned checkpoint history. Facts become available after checkpoint; one controller owns writes at a time.';
const repository = 'https://github.com/pessiilee-eng/TaskMem';
const rawRepository = 'https://raw.githubusercontent.com/pessiilee-eng/TaskMem/v0.2.0';
const launchDocumentPaths = [
  'docs/launch/README.md',
  'docs/launch/quiet-window.md',
  'docs/launch/channel-drafts.md',
  'docs/launch/response-playbook.md',
  'docs/launch/scorecard.md',
  'docs/launch/retro-template.md',
  'docs/launch/human-delivery.md',
];
const entryDocumentPaths = [
  'README.zh-CN.md',
  'docs/git-and-sync.md',
  'docs/platform-compatibility.md',
];
const entryChecklist = [
  'private repository creation has separate authorization and private-visibility readback',
  'private first push has separate authorization and commit readback',
  'private exact-artifact CI has separate authorization and passing matrix readback',
  'immutable tag creation and push has separate authorization and tag readback',
  'authenticated private-visibility tag evidence is passing and recorded',
  'exact npm publication has separate authorization and package/version readback',
  'rendered-page and registry verification has separate network authorization and evidence readback',
  'repository visibility change has separate authorization and public-visibility readback',
];
const verificationChecklist = [
  'fresh HOME and cache registry setup from the exact public package',
  'rendered npm README, package metadata, and rendered package page',
  'all now-public repository links from the rendered surfaces',
  'both demos from the published artifact against committed references',
  'taskmem doctor --json with a recorded redacted result',
  'uninstall with project history preserved',
  'both issue forms checked without creating an issue',
  'security reporting routed to SECURITY.md without sensitive public details',
  'known limitations checked on rendered and repository surfaces',
  'maintainer response capacity confirmed for the current and next channel',
];
const stopChecklist = [
  'untriaged credible security report',
  'reproducible setup/state-loss/resume P0',
  'published/verified artifact mismatch',
  'wrong command/rendered docs',
  'reply backlog beyond the promised window',
  'no capacity for the next channel',
];
const signoffEvidencePaths = [
  'evidence/registry.json',
  'evidence/visibility.json',
  'evidence/entry.md',
  'evidence/verification.md',
  'evidence/hour-24.md',
  'evidence/hour-48.md',
  'evidence/capacity.md',
];
const humanDeliveryActions = [
  'create the private GitHub repository',
  'add the GitHub remote',
  'make the private first push',
  'dispatch the private exact-commit CI/release-artifact workflow',
  'create and push the immutable tag',
  'delete a private tag during destructive recovery',
  'run the immediate networked pre-publish npm view availability check',
  'publish the exact npm artifact',
  'run networked public-registry verification',
  'perform a registry remediation action',
  'change GitHub repository visibility to public',
  'change the GitHub topics setting',
  'change the GitHub social-preview setting',
  'change the GitHub issue-configuration setting',
  'change the GitHub branch/security setting',
  'change the GitHub private-vulnerability-reporting setting',
  'create the GitHub Release',
  'start the quiet public window',
  'configure the npm trusted publisher',
  'configure the protected npm-stage environment',
  'configure the npm stage-publish permission',
  'configure the npm 2FA requirement',
  'configure the npm traditional-token disallow setting',
  'configure npm provenance enablement',
  'create a later-version npm stage',
  'promote the exact npm stage',
  'make a further provenance-affecting mutation',
  'post to Show HN',
  'publish one personal-network post',
  'send the newsletter pitch',
  'publish one selected-community post',
  'make the later Product Hunt decision',
  'send one message',
  'identify a reporter',
  'quote a reporter',
  'perform one outreach action',
];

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

function markdownFiles(path) {
  return existsSync(join(root, path))
    ? sourceFiles(path).filter((file) => file.endsWith('.md'))
    : [];
}

function publicLaunchFiles() {
  return [
    join(root, 'README.md'),
    ...entryDocumentPaths.map(path => join(root, path)),
    ...markdownFiles('docs/launch'),
    ...markdownFiles('docs/release'),
  ];
}

function createClaimFixture() {
  const fixture = mkdtempSync(join(tmpdir(), 'taskmem-public-claims-'));
  for (const path of ['bin', 'lib', 'docs/launch', 'docs/release']) {
    mkdirSync(join(fixture, path), { recursive: true });
  }

  for (const absolute of publicLaunchFiles()) {
    const path = relative(root, absolute);
    const target = join(fixture, path);
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(absolute, target);
  }
  writeFileSync(join(fixture, 'bin', 'taskmem.mjs'), 'export const cli = true;\n');
  writeFileSync(join(fixture, 'lib', 'core.mjs'), 'export const core = true;\n');
  return fixture;
}

function runClaimChecker(fixture = root) {
  return spawnSync(
    process.execPath,
    [join(root, 'scripts', 'check-public-claims.mjs'), '--root', fixture],
    { cwd: root, encoding: 'utf8' },
  );
}

function assertClaimFailure(result, pattern) {
  assert.equal(result.status, 1, `expected claim-checker failure, stdout: ${result.stdout}`);
  assert.match(result.stderr, pattern);
  assert.doesNotMatch(result.stderr, /node:internal|at file:/);
}

function fixturePath(fixture, path) {
  return join(fixture, path);
}

function appendFixture(fixture, path, copy) {
  const absolute = fixturePath(fixture, path);
  writeFileSync(absolute, `${readFileSync(absolute, 'utf8')}\n${copy}\n`);
}

function validQuietWindowRecord() {
  return `# Quiet-window fixture

## Entry gate

${entryChecklist.map((item) => `- [x] ${item}`).join('\n')}

## Verification during the window

${verificationChecklist.map((item) => `- [x] ${item}`).join('\n')}

## Stop conditions

${stopChecklist.map((item) => `- [ ] ${item}`).join('\n')}

## Sign-off record

<!-- quiet-window-signoff-v1 -->
\`\`\`yaml
quiet_window_status: signed_off
signed_off_by: maintainer-example
public_visibility_at: 2026-07-01T00:00:00Z
hour_24_checked_at: 2026-07-02T00:00:00Z
hour_48_checked_at: 2026-07-03T00:00:00Z
signed_off_at: 2026-07-03T00:15:00Z
registry_evidence_path: evidence/registry.json
public_visibility_readback_path: evidence/visibility.json
entry_evidence_path: evidence/entry.md
verification_evidence_path: evidence/verification.md
hour_24_checkpoint_evidence_path: evidence/hour-24.md
hour_48_checkpoint_evidence_path: evidence/hour-48.md
response_capacity_evidence_path: evidence/capacity.md
\`\`\`
<!-- /quiet-window-signoff-v1 -->
`;
}

function writeSignoffEvidence(fixture, omittedPath = null) {
  for (const path of signoffEvidencePaths) {
    if (path === omittedPath) continue;
    const absolute = fixturePath(fixture, path);
    mkdirSync(dirname(absolute), { recursive: true });
    writeFileSync(absolute, `${path}\n`);
  }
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

function assetReadme(paths = ['docs/assets/demo-resume.svg', 'docs/assets/demo-collaboration.svg', 'docs/assets/demo-new-project.svg']) {
  return paths.map((path, index) => `![Proof ${index + 1}](${rawRepository}/${path})`).join('\n');
}

function createAssetFixture() {
  const fixture = mkdtempSync(join(tmpdir(), 'taskmem-launch-assets-'));
  mkdirSync(join(fixture, 'scripts'), { recursive: true });
  mkdirSync(join(fixture, 'docs', 'assets'), { recursive: true });
  copyFileSync(join(root, 'scripts', 'verify-launch-assets.mjs'), join(fixture, 'scripts', 'verify-launch-assets.mjs'));
  writeFileSync(join(fixture, 'README.md'), `${assetReadme()}\n`);
  writeFileSync(join(fixture, 'README.zh-CN.md'), '![中文介绍](docs/assets/demo-new-project.zh-CN.svg)\n');
  writeFileSync(join(fixture, 'docs', 'assets', 'social-preview.png'), pngBytes());
  writeFileSync(join(fixture, 'docs', 'assets', 'demo-resume.svg'), validSvg('Resume'));
  writeFileSync(join(fixture, 'docs', 'assets', 'demo-collaboration.svg'), validSvg('Collaboration'));
  writeFileSync(join(fixture, 'docs', 'assets', 'demo-new-project.svg'), validSvg('New project'));
  writeFileSync(join(fixture, 'docs', 'assets', 'demo-new-project.zh-CN.svg'), validSvg('中文新项目'));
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

test('README leads with cross-session continuity and cross-Agent cross-session handoff before activation and proof', () => {
  assert.match(
    readme,
    /^# TaskMem\n\nEnglish · \[简体中文\]\(README\.zh-CN\.md\)\n\nKeep coding work moving — across sessions and across agents\./,
  );
  assert.match(
    readme,
    /Continue across sessions[\s\S]*Hand off across agents and sessions/,
  );
  assertInOrder(readme, [
    'docs/assets/demo-new-project.svg',
    '**Project-owned:**',
    'TaskMem stores bounded work state, not chat transcripts or a shared AI brain.',
    '## Quickstart',
    'Setup first shows one consolidated plan.',
    'npx taskmem setup',
    '#### Claude Code, Codex Desktop, Hermes, and more',
    'Opening a folder alone does not make an agent speak.',
    'You: Help me build a simple to-do app.',
    'Coding agent: This project has not enabled TaskMem.',
    'Enable TaskMem',
    '.taskmem/READY exists',
    '#### Ask the agent to create the directory too',
    'Create a new TaskMem project for a simple personal to-do app.',
    'Continue',
    'taskmem doctor --json',
    'npx taskmem uninstall',
    '## How checkpoints work',
    `${rawRepository}/docs/assets/demo-collaboration.svg`,
    collaborationCopy,
    '## TaskMem and Git',
    '## Platforms and integrations',
    '## Evidence',
    '## Requirements and limits',
    '## Contributing',
    starCopy,
  ]);
  assert.equal((readme.match(new RegExp(starCopy.replaceAll('.', '\\.'), 'g')) || []).length, 1);
  assert.match(readme.trimEnd(), new RegExp(`${starCopy.replaceAll('.', '\\.')}\n?$`));
  assert.doesNotMatch(readme, /benchmarking/i);
  assert.doesNotMatch(readme.replace('[简体中文]', ''), /[一-龥]/);
  assert.match(readmeZh, /跨会话继续工作[\s\S]*跨 Agent、跨会话协同/);
  assert.match(readmeZh, /Claude Code、Codex 桌面端、Hermes 等/);
  assert.match(readmeZh, /你：帮我做一个简单的待办事项应用。/);
  assert.match(readmeZh, /docs\/assets\/demo-new-project\.zh-CN\.svg/);
  const englishMainStory = readme.split('## Platforms and integrations')[0];
  const chineseMainStory = readmeZh.split('## 平台支持')[0];
  assert.match(englishMainStory, /Claude Code, Codex, Hermes, and more/);
  assert.match(chineseMainStory, /Claude Code、Codex、Hermes 等受支持 Agent 会话/);
  assert.doesNotMatch(englishMainStory, /Qoder|WorkBuddy|TRAE/);
  assert.doesNotMatch(chineseMainStory, /Qoder|WorkBuddy|TRAE/);
});

test('English and Simplified Chinese entry pages keep first-use commands and capability boundaries aligned', () => {
  for (const copy of [readme, readmeZh]) {
    for (const marker of [
      'npx taskmem setup',
      '.taskmem/READY',
      'taskmem doctor --json',
      'npx taskmem uninstall',
      'Node.js 20',
      'Qoder',
      'TRAE',
      'WorkBuddy',
    ]) assert.ok(copy.includes(marker), `missing synchronized entry marker: ${marker}`);
  }
  for (const marker of ['Enable TaskMem', 'Continue']) {
    assert.ok(readme.includes(marker), `missing English entry marker: ${marker}`);
    assert.ok(!readmeZh.includes(marker), `English marker leaked into Chinese introduction: ${marker}`);
  }
  for (const marker of ['启用 TaskMem', '继续']) {
    assert.ok(readmeZh.includes(marker), `missing Chinese entry marker: ${marker}`);
    assert.ok(!readme.includes(marker), `Chinese marker leaked into English introduction: ${marker}`);
  }
  assert.match(readmeZh, /init → validate → adapter resume/);
  assert.match(readmeZh, /任务开始或切换、验收通过、暂停、交接、会话结束/);
  assert.match(readmeZh, /\[SECURITY\.md\]\(SECURITY\.md\)/);
  assert.match(readmeZh, /\[KNOWN_LIMITATIONS\.md\]\(KNOWN_LIMITATIONS\.md\)/);
  assert.match(readmeZh, /QoderWork：.*TaskMem Skill/);
  assert.match(readmeZh, /WorkBuddy：.*用户主动创建\/导入/);
  assert.match(readme, /QoderWork:.*managed TaskMem Skill/);
  assert.match(readme, /WorkBuddy:.*user-mediated custom-Skill source template/);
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
    const url = `${repository}/blob/v0.2.0/${path}`;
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
      url.startsWith(`${repository}/blob/v0.2.0/`) || url.startsWith(`${rawRepository}/`),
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
  assert.match(readme, /!\[[^\]]+\]\(docs\/assets\/demo-new-project\.svg\)/);
  assert.ok(existsSync(join(root, 'docs/assets/demo-new-project.svg')));
  assert.match(readmeZh, /!\[[^\]]+\]\(docs\/assets\/demo-new-project\.zh-CN\.svg\)/);
  assert.ok(existsSync(join(root, 'docs/assets/demo-new-project.zh-CN.svg')));
  assert.notEqual(
    readme.match(/docs\/assets\/demo-new-project[^)]*\.svg/)?.[0],
    readmeZh.match(/docs\/assets\/demo-new-project[^)]*\.svg/)?.[0],
  );
});

test('public copy avoids unsupported install, sync, validation, telemetry, and advocacy claims', () => {
  const publicCopy = [
    readme,
    readmeZh,
    read('SECURITY.md'),
    read('PROTOCOL.md'),
    read('CHANGELOG.md'),
    read('KNOWN_LIMITATIONS.md'),
    read('CONTRIBUTING.md'),
    read('docs/git-and-sync.md'),
    read('docs/platform-compatibility.md'),
  ].join('\n');
  assert.doesNotMatch(readme, /npx\s+@[^\s/]+\/taskmem/i);
  assert.doesNotMatch(publicCopy, /live sync|real-time streaming|is independently validated|independently validated by|provenance included/i);
  assert.doesNotMatch(publicCopy, /(?:includes|uses|ships|has) built-in telemetry|usage analytics|phones home/i);

  const cliSource = [...sourceFiles('bin'), ...sourceFiles('lib')]
    .map((path) => readFileSync(path, 'utf8'))
    .join('\n');
  assert.doesNotMatch(cliSource, /star (?:the|this) repo|github star/i);
});

test('launch operations publish every required local surface without prohibited public claims', () => {
  for (const path of launchDocumentPaths) {
    assert.ok(existsSync(join(root, path)), `missing launch document: ${path}`);
  }

  const prohibited = [
    /upvote|booster comment|vote for us/i,
    /star target|goal of [0-9]+ stars/i,
    /(?:customer|user|private-tester) testimonials? (?:say|show|prove)/i,
    /independently validated|private testers proved/i,
    /downloads? (?:equal|mean) users?/i,
    /stars? (?:equal|mean) successful installs?/i,
    /(?:automatically publish|auto-publish|publish automatically)/i,
    /live sync|real-time streaming/i,
  ];
  for (const file of publicLaunchFiles()) {
    const copy = readFileSync(file, 'utf8');
    for (const pattern of prohibited) assert.doesNotMatch(copy, pattern, relative(root, file));
  }
});

test('quiet-window checklist encodes prerequisites, timing, checks, stops, and gated resume', () => {
  const quietWindow = read('docs/launch/quiet-window.md');
  assertInOrder(quietWindow, [
    'separately authorized private repository creation',
    'private first push',
    'private exact-artifact CI',
    'immutable tag creation and push',
    'passing authenticated private-visibility tag evidence',
    'exact npm publication',
    'passing rendered-page and registry evidence',
    'repository visibility is later changed to public',
    'at least 24 hours before Show HN',
    'hour 48',
  ]);
  for (const prerequisite of entryChecklist) {
    assert.match(
      quietWindow,
      new RegExp(`^- \\[ \\] ${prerequisite.replaceAll('.', '\\.')}\\.$`, 'im'),
      `entry prerequisite lacks its own authorization/readback checkbox: ${prerequisite}`,
    );
  }
  for (const check of verificationChecklist) {
    assert.match(
      quietWindow,
      new RegExp(`^- \\[ \\] ${check.replaceAll('.', '\\.')}\\.$`, 'im'),
      `quiet-window verification checklist is missing ${check}`,
    );
  }
  for (const stop of stopChecklist) {
    assert.match(quietWindow, new RegExp(`^- \\[ \\] ${stop}$`, 'im'), `missing stop condition: ${stop}`);
  }
  assert.match(quietWindow, /Any checked stop condition halts all channel activity\./);
  assert.match(
    quietWindow,
    /Resume only after classification, verified fix or visible limitation, zero open P0, and response capacity\./,
  );
  assert.match(quietWindow, /whenever any gate is red, the quiet window extends beyond hour 48/i);
});

test('channel drafts are channel-specific, disclosed, non-duplicative, and evidence-led', () => {
  const drafts = read('docs/launch/channel-drafts.md');
  assert.match(
    drafts,
    /Show HN: TaskMem – resume coding-agent projects without re-explaining the work/,
  );
  for (const phrase of [
    'Demo 1',
    'npx taskmem setup',
    'early release',
    'try the resume path',
    'report failures',
    'Personal technical network',
    'maintainer disclosure',
    'no HN voting link',
    'Newsletter pitch',
    'two-paragraph',
    'repository and demo links',
    'Community name',
    'Rule URL',
    'Genuine participation evidence',
    'Audience fit',
    'Rewritten local framing',
    'Disclosure',
    'Same-day response slot',
    'Skip decision',
    'never duplicate this template across multiple communities',
    'retro-template.md',
  ]) {
    assert.match(drafts, new RegExp(phrase, 'i'), `channel drafts are missing ${phrase}`);
  }
});

test('response playbook keeps triage reproducible, bounded, and versioned', () => {
  const playbook = read('docs/launch/response-playbook.md');
  for (const phrase of [
    'TaskMem version',
    'Operating system',
    'Node version',
    'Coding agent',
    'Exact command',
    'Expected result',
    'Actual result',
    'Reproduction steps',
    'Redacted doctor output',
    'security',
    'issue conversion',
    'maintainer response window',
    'versioned remediation',
  ]) {
    assert.match(playbook, new RegExp(phrase, 'i'), `response playbook is missing ${phrase}`);
  }
  for (const row of [
    '| P0 | Reproducible state loss, resume corruption, unsafe overwrite, artifact mismatch, or credible security impact. | Acknowledge within 2 hours during the reserved window; classify or route privately immediately. | Stop all new channel activity. |',
    '| P1 | Reproducible setup, doctor, uninstall, rendered-command, or supported-platform failure without state loss. | Acknowledge the same calendar day during the reserved window. | Hold the next channel until triaged. |',
    '| P2 | Bounded documentation, ergonomics, unsupported-environment, or feature request with a safe workaround. | Acknowledge within 2 business days. | Continue only if the backlog remains within the stated window. |',
  ]) {
    assert.ok(playbook.includes(row), `response playbook is missing exact severity row: ${row}`);
  }
  assert.match(
    playbook,
    /If response capacity cannot meet these windows, mark the quiet-window stop condition instead of opening another channel\./,
  );
  assert.match(playbook, /private route in `SECURITY\.md`/);
  assert.match(
    playbook,
    /Convert a public conversation into a repository issue only with the reporter's consent and after removing sensitive data\./,
  );
  assertInOrder(playbook, [
    'Reproduce against the reported public version and record the failing journey.',
    'Add a regression test and verify the fix against a new candidate artifact.',
    'Record the affected and fixed versions, commit, artifact SHA-256, and workaround or limitation.',
    'Use the release runbook and a separately authorized versioned release for distribution.',
    'Re-run the public journey before changing the issue state.',
  ]);
  assert.match(playbook, /A published broken version is never silently replaced\./i);
});

test('scorecard separates reproducible evidence from directional no-telemetry signals', () => {
  const scorecard = read('docs/launch/scorecard.md');
  assert.match(scorecard, /no product telemetry/i);
  for (const phrase of [
    'CI matrix result',
    'public-registry journey',
    'doctor',
    'uninstall',
    'issue severity',
    'issue count',
    'first-response time',
    'permissioned independent results',
    '14-day traffic snapshot',
    'clones',
    'referrers',
    'popular content',
    'stars',
    'issue activity',
    'npm download activity',
    'channel timestamps',
    'denominator',
    'limitation',
  ]) {
    assert.match(scorecard, new RegExp(phrase, 'i'), `scorecard is missing ${phrase}`);
  }
  for (const statement of [
    'Full clones are not fetches.',
    'Downloads are not unique users.',
    'Visitors, stars, and downloads do not prove successful setup or resume.',
    'No ratio is causal conversion.',
    'Absence of a week-one independent success report is reported plainly.',
  ]) {
    assert.match(scorecard, new RegExp(statement.replaceAll('.', '\\.'), 'i'));
  }
});

test('retro template records artifacts, denominators, journeys, permission, gaps, and deferral', () => {
  const retro = read('docs/launch/retro-template.md');
  for (const field of [
    'Time window',
    'Public artifact version',
    'Public artifact SHA-256',
    'Channel exposure',
    'Denominators',
    'Successful reproducible journeys',
    'Failed reproducible journeys',
    'Severity',
    'Fixes',
    'Unresolved limitations',
    'First independent result',
    'Permission status',
    'Evidence gaps',
    'Product Hunt defer/proceed reasoning',
  ]) {
    assert.match(retro, new RegExp(field, 'i'), `retro template is missing ${field}`);
  }
});

test('human delivery is a non-executable authorization and evidence gate index', () => {
  const delivery = read('docs/launch/human-delivery.md');
  assert.match(delivery, /gate index, not an executable continuation/i);
  const actionLines = delivery.split('\n').filter((line) => /Action:/i.test(line));
  assert.equal(actionLines.length, humanDeliveryActions.length);
  for (const line of actionLines) {
    assert.match(line, /^Requires fresh explicit user authorization:/);
    assert.match(line, /\[Evidence prerequisite\]\([^)]+\)/);
    assert.equal((line.match(/Action:/g) || []).length, 1, `combined action line: ${line}`);
  }
  const actions = actionLines.map((line) => line.match(/Action: (.+)\.$/)?.[1]);
  assert.deepEqual(actions, humanDeliveryActions);
});

test('public claim checker accepts the approved local launch surface', () => {
  const result = runClaimChecker();
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.ok, true);
  assert.equal(report.earned_star_sentences, 1);
  assert.equal(report.quiet_window_signed_off, false);
  assert.equal(report.public_registry_success_claims, 0);
  assert.ok(report.markdown_files >= 14);
  assert.ok(report.cli_files > 0);
});

test('public claim checker contains scans within a real declared repository root', async (t) => {
  await t.test('ordinary real fixture directories remain valid', () => {
    const fixture = createClaimFixture();
    try {
      const result = runClaimChecker(fixture);
      assert.equal(result.status, 0, result.stderr);
    } finally {
      removeFixture(fixture);
    }
  });

  await t.test('declared repository root cannot be a symlink', () => {
    const fixture = createClaimFixture();
    const holder = mkdtempSync(join(tmpdir(), 'taskmem-public-root-link-'));
    const rootLink = join(holder, 'repository');
    try {
      symlinkSync(fixture, rootLink, 'dir');
      assertClaimFailure(runClaimChecker(rootLink), /repository root|symbolic link|symlink/i);
    } finally {
      removeFixture(holder, fixture);
    }
  });

  await t.test('docs ancestor cannot symlink to an external valid tree', () => {
    const fixture = createClaimFixture();
    const external = mkdtempSync(join(tmpdir(), 'taskmem-public-external-docs-'));
    const externalDocs = join(external, 'docs');
    try {
      for (const absolute of publicLaunchFiles().filter((path) => path.startsWith(join(root, 'docs')))) {
        const target = join(externalDocs, relative(join(root, 'docs'), absolute));
        mkdirSync(dirname(target), { recursive: true });
        copyFileSync(absolute, target);
      }
      rmSync(fixturePath(fixture, 'docs'), { recursive: true, force: true });
      symlinkSync(externalDocs, fixturePath(fixture, 'docs'), 'dir');
      assertClaimFailure(runClaimChecker(fixture), /repository root|outside|symbolic link|symlink/i);
    } finally {
      removeFixture(fixture, external);
    }
  });
});

test('public claim checker normalizes ordinary persuasion and unsupported-claim variants', async (t) => {
  const cases = [
    {
      name: 'comma-separated unrelated denial before direct vote request',
      mutate(fixture) {
        appendFixture(
          fixture,
          'docs/launch/channel-drafts.md',
          'This is not paid placement, so please vote for TaskMem.',
        );
      },
      error: /vote solicitation/i,
    },
    {
      name: 'public Markdown star solicitation outside earned copy',
      mutate(fixture) {
        appendFixture(fixture, 'README.md', 'Please star the repository.');
      },
      error: /public star (?:solicitation|advocacy)|star solicitation/i,
    },
    {
      name: 'CI actively releases package to npm',
      mutate(fixture) {
        appendFixture(fixture, 'docs/launch/channel-drafts.md', 'CI releases the package to npm.');
      },
      error: /direct CI publishing/i,
    },
    {
      name: 'package passively published to npm by CI',
      mutate(fixture) {
        appendFixture(fixture, 'docs/launch/channel-drafts.md', 'The package is published to npm by CI.');
      },
      error: /direct CI publishing/i,
    },
    {
      name: 'direct positive user reliability claim',
      mutate(fixture) {
        appendFixture(fixture, 'docs/launch/channel-drafts.md', 'A user says TaskMem resumes projects reliably.');
      },
      error: /testimonial claim|positive reliability/i,
    },
    {
      name: 'unrelated paid-placement denial before voting request',
      mutate(fixture) {
        appendFixture(
          fixture,
          'docs/launch/channel-drafts.md',
          'This is not paid placement; please support our Show HN submission by voting.',
        );
      },
      error: /vote solicitation/i,
    },
    {
      name: 'Show HN voting support request',
      mutate(fixture) {
        appendFixture(fixture, 'docs/launch/channel-drafts.md', 'Please support our Show HN submission by voting.');
      },
      error: /vote solicitation/i,
    },
    {
      name: 'aim-for numeric GitHub stars',
      mutate(fixture) {
        appendFixture(fixture, 'docs/launch/channel-drafts.md', 'We aim for 250 GitHub stars.');
      },
      error: /fixed star target/i,
    },
    {
      name: 'private testers found reliability',
      mutate(fixture) {
        appendFixture(fixture, 'docs/launch/channel-drafts.md', 'Private testers found the release reliable.');
      },
      error: /private-beta validation|testimonial claim/i,
    },
    {
      name: 'downloads became successful resumes',
      mutate(fixture) {
        appendFixture(fixture, 'docs/launch/scorecard.md', 'Half of all downloads became successful resumes.');
      },
      error: /download.*resume|causal conversion/i,
    },
    {
      name: 'package passively auto-published by CI',
      mutate(fixture) {
        appendFixture(fixture, 'docs/launch/channel-drafts.md', 'The package is automatically published to npm by CI.');
      },
      error: /direct CI publishing/i,
    },
    {
      name: 'agents coordinate live across projects',
      mutate(fixture) {
        appendFixture(fixture, 'docs/launch/channel-drafts.md', 'Agents coordinate live across projects.');
      },
      error: /instant or real-time synchronization/i,
    },
    {
      name: 'direct vote request',
      mutate(fixture) {
        appendFixture(fixture, 'docs/launch/channel-drafts.md', 'Please vote for TaskMem.');
      },
      error: /vote solicitation/i,
    },
    {
      name: 'goal-is numeric GitHub stars',
      mutate(fixture) {
        appendFixture(fixture, 'docs/launch/channel-drafts.md', 'Our goal is 250 GitHub stars.');
      },
      error: /fixed star target/i,
    },
    {
      name: 'private tester reliability claim',
      mutate(fixture) {
        appendFixture(fixture, 'docs/launch/channel-drafts.md', 'A private tester says TaskMem is reliable.');
      },
      error: /private-beta validation|testimonial claim/i,
    },
    {
      name: 'download causal resume claim',
      mutate(fixture) {
        appendFixture(fixture, 'docs/launch/scorecard.md', 'Downloads drove half of our successful resumes.');
      },
      error: /download.*resume|causal conversion/i,
    },
    {
      name: 'npm automatically releases from CI',
      mutate(fixture) {
        appendFixture(fixture, 'docs/launch/channel-drafts.md', 'npm releases automatically from CI.');
      },
      error: /direct CI publishing/i,
    },
    {
      name: 'real-time coordination claim',
      mutate(fixture) {
        appendFixture(fixture, 'docs/launch/channel-drafts.md', 'TaskMem provides real-time coordination across agents.');
      },
      error: /instant or real-time synchronization/i,
    },
    {
      name: 'vote support with Markdown emphasis',
      mutate(fixture) {
        appendFixture(fixture, 'docs/launch/channel-drafts.md', 'Please **support** TaskMem with your vote.');
      },
      error: /vote solicitation/i,
    },
    {
      name: 'numeric GitHub star target',
      mutate(fixture) {
        appendFixture(fixture, 'docs/launch/channel-drafts.md', 'Help us reach **250** GitHub stars.');
      },
      error: /fixed star target/i,
    },
    {
      name: 'testimonial wording',
      mutate(fixture) {
        appendFixture(fixture, 'docs/launch/channel-drafts.md', 'A customer review says TaskMem never loses work.');
      },
      error: /testimonial claim/i,
    },
    {
      name: 'private beta validation',
      mutate(fixture) {
        appendFixture(fixture, 'docs/launch/channel-drafts.md', 'Private-beta participants confirmed TaskMem is reliable.');
      },
      error: /private-beta validation/i,
    },
    {
      name: 'download and user equivalence',
      mutate(fixture) {
        appendFixture(fixture, 'docs/launch/scorecard.md', 'Each download represents one active user.');
      },
      error: /download-to-user equivalence/i,
    },
    {
      name: 'star and install equivalence',
      mutate(fixture) {
        appendFixture(fixture, 'docs/launch/scorecard.md', 'Every GitHub star represents a successful install.');
      },
      error: /star-to-install equivalence/i,
    },
    {
      name: 'trusted provenance claim',
      mutate(fixture) {
        appendFixture(fixture, 'docs/launch/channel-drafts.md', 'This package ships with **trusted provenance**.');
      },
      error: /unsupported provenance claim/i,
    },
    {
      name: 'enabled npm provenance assertion',
      mutate(fixture) {
        appendFixture(fixture, 'docs/launch/channel-drafts.md', 'npm provenance is enabled for this package.');
      },
      error: /unsupported provenance claim/i,
    },
    {
      name: 'direct CI publishing',
      mutate(fixture) {
        appendFixture(fixture, 'docs/launch/channel-drafts.md', 'CI pushes releases straight to npm.');
      },
      error: /direct CI publishing/i,
    },
    {
      name: 'CI runs npm publish for every release',
      mutate(fixture) {
        appendFixture(fixture, 'docs/launch/channel-drafts.md', 'CI runs npm publish for every release.');
      },
      error: /direct CI publishing/i,
    },
    {
      name: 'unrelated CI test negation before npm publish command',
      mutate(fixture) {
        appendFixture(
          fixture,
          'docs/launch/channel-drafts.md',
          'CI does not test but runs npm publish for every release.',
        );
      },
      error: /direct CI publishing/i,
    },
    {
      name: 'unrelated CI test negation before still-running npm publish command',
      mutate(fixture) {
        appendFixture(
          fixture,
          'docs/launch/channel-drafts.md',
          'CI does not test but still runs npm publish for every release.',
        );
      },
      error: /direct CI publishing/i,
    },
    {
      name: 'instant synchronization',
      mutate(fixture) {
        appendFixture(fixture, 'docs/launch/channel-drafts.md', 'Task state syncs instantly across agents.');
      },
      error: /instant or real-time synchronization/i,
    },
    {
      name: 'real time synchronization',
      mutate(fixture) {
        appendFixture(fixture, 'docs/launch/channel-drafts.md', 'Agents synchronize in real time.');
      },
      error: /instant or real-time synchronization/i,
    },
    {
      name: 'CLI click Star prompt',
      mutate(fixture) {
        writeFileSync(fixturePath(fixture, 'bin/taskmem.mjs'), "console.log('Click Star to support TaskMem');\n");
      },
      error: /CLI star advocacy/i,
    },
    {
      name: 'CLI consider starring prompt',
      mutate(fixture) {
        writeFileSync(fixturePath(fixture, 'bin/taskmem.mjs'), "console.log('Consider starring the repository.');\n");
      },
      error: /CLI star advocacy/i,
    },
    {
      name: 'CLI unrelated context-loss denial before starring prompt',
      mutate(fixture) {
        writeFileSync(
          fixturePath(fixture, 'bin/taskmem.mjs'),
          "console.log('Do not lose context; consider starring the repository.');\n",
        );
      },
      error: /CLI star advocacy/i,
    },
    {
      name: 'direct imperative TaskMem star in public Markdown',
      mutate(fixture) {
        appendFixture(fixture, 'docs/launch/channel-drafts.md', 'Star TaskMem on GitHub.');
      },
      error: /public star (?:solicitation|advocacy)|star solicitation/i,
    },
    {
      name: 'unrelated hesitation negation before TaskMem star in public Markdown',
      mutate(fixture) {
        appendFixture(fixture, 'docs/launch/channel-drafts.md', 'Do not hesitate star TaskMem on GitHub.');
      },
      error: /public star (?:solicitation|advocacy)|star solicitation/i,
    },
    {
      name: 'direct imperative TaskMem star in CLI output',
      mutate(fixture) {
        writeFileSync(fixturePath(fixture, 'bin/taskmem.mjs'), "console.log('Star TaskMem on GitHub.');\n");
      },
      error: /CLI star advocacy/i,
    },
    {
      name: 'unrelated hesitation negation before TaskMem star in CLI output',
      mutate(fixture) {
        writeFileSync(
          fixturePath(fixture, 'bin/taskmem.mjs'),
          "console.log('Do not hesitate star TaskMem on GitHub.');\n",
        );
      },
      error: /CLI star advocacy/i,
    },
    {
      name: 'scoped npx namespace after flag',
      mutate(fixture) {
        appendFixture(fixture, 'README.md', 'npx --yes @example/taskmem setup');
      },
      error: /scoped npx setup or install namespace/i,
    },
    {
      name: 'version-suffixed scoped npx namespace',
      mutate(fixture) {
        appendFixture(fixture, 'README.md', 'npx --yes @example/taskmem@latest setup');
      },
      error: /scoped npx setup or install namespace/i,
    },
    {
      name: 'range-suffixed scoped npx namespace',
      mutate(fixture) {
        appendFixture(fixture, 'README.md', 'npx @example/taskmem@^1.2.3 setup');
      },
      error: /scoped npx setup or install namespace/i,
    },
    {
      name: 'tilde-range-suffixed scoped npx namespace',
      mutate(fixture) {
        appendFixture(fixture, 'README.md', 'npx @example/taskmem@~1.2.3 setup');
      },
      error: /scoped npx setup or install namespace/i,
    },
    {
      name: 'scoped npx equals package option',
      mutate(fixture) {
        appendFixture(fixture, 'README.md', 'npx --package=@example/taskmem taskmem setup');
      },
      error: /scoped npx setup or install namespace/i,
    },
    {
      name: 'scoped npx separated package option',
      mutate(fixture) {
        appendFixture(fixture, 'README.md', 'npx --package @example/taskmem taskmem setup');
      },
      error: /scoped npx setup or install namespace/i,
    },
    {
      name: 'scoped npx short package option',
      mutate(fixture) {
        appendFixture(fixture, 'README.md', 'npx -p @example/taskmem taskmem setup');
      },
      error: /scoped npx setup or install namespace/i,
    },
    {
      name: 'double-quoted scoped npx namespace',
      mutate(fixture) {
        appendFixture(fixture, 'README.md', 'npx "@example/taskmem" setup');
      },
      error: /scoped npx setup or install namespace/i,
    },
    {
      name: 'single-quoted scoped npx namespace',
      mutate(fixture) {
        appendFixture(fixture, 'README.md', "npx '@example/taskmem' setup");
      },
      error: /scoped npx setup or install namespace/i,
    },
    {
      name: 'scoped npx namespace before argument delimiter',
      mutate(fixture) {
        appendFixture(fixture, 'README.md', 'npx @example/taskmem -- setup');
      },
      error: /scoped npx setup or install namespace/i,
    },
    {
      name: 'Markdown-linked scoped npx namespace',
      mutate(fixture) {
        appendFixture(
          fixture,
          'README.md',
          'npx [@example/taskmem](https://www.npmjs.com/package/@example/taskmem) setup',
        );
      },
      error: /scoped npx setup or install namespace/i,
    },
    {
      name: 'second earned-star sentence',
      mutate(fixture) {
        appendFixture(fixture, 'README.md', starCopy);
      },
      error: /exactly one earned-star sentence/i,
    },
  ];

  for (const fixtureCase of cases) {
    await t.test(fixtureCase.name, () => {
      const fixture = createClaimFixture();
      try {
        fixtureCase.mutate(fixture);
        assertClaimFailure(runClaimChecker(fixture), fixtureCase.error);
      } finally {
        removeFixture(fixture);
      }
    });
  }
});

test('public claim checker preserves explicit limitations and neutral release instructions', async (t) => {
  const cases = [
    {
      name: 'approved earned-star sentence',
      mutate() {},
    },
    {
      name: 'unsupported simultaneous writers limitation',
      mutate(fixture) {
        appendFixture(fixture, 'docs/launch/channel-drafts.md', 'Simultaneous writers are unsupported.');
      },
    },
    {
      name: 'parallel-writer refusal',
      mutate(fixture) {
        appendFixture(fixture, 'docs/launch/channel-drafts.md', 'Parallel writers may not update the shared record.');
      },
    },
    {
      name: 'neutral manual npm release instruction',
      mutate(fixture) {
        appendFixture(
          fixture,
          'docs/launch/channel-drafts.md',
          'A maintainer publishes the exact npm artifact only after fresh authorization.',
        );
      },
    },
    {
      name: 'explicit denial of automatic CI publishing',
      mutate(fixture) {
        appendFixture(fixture, 'docs/launch/channel-drafts.md', 'The package is not automatically published to npm by CI.');
      },
    },
    {
      name: 'CI publishes documentation about npm',
      mutate(fixture) {
        appendFixture(fixture, 'docs/launch/channel-drafts.md', 'CI publishes documentation about npm.');
      },
    },
    {
      name: 'scorecard records stars without a target',
      mutate(fixture) {
        appendFixture(fixture, 'docs/launch/scorecard.md', 'The 14-day scorecard records stars without a target.');
      },
    },
    {
      name: 'direct TaskMem GitHub star prompt is locally negated',
      mutate(fixture) {
        appendFixture(fixture, 'docs/launch/channel-drafts.md', 'Do not star TaskMem on GitHub.');
      },
    },
    {
      name: 'TaskMem GitHub stars are measured neutrally',
      mutate(fixture) {
        appendFixture(fixture, 'docs/launch/scorecard.md', 'Record TaskMem stars on GitHub.');
      },
    },
    {
      name: 'explicit no-votes statement',
      mutate(fixture) {
        appendFixture(fixture, 'docs/launch/channel-drafts.md', 'This post asks for no votes.');
      },
    },
    {
      name: 'negated active CI package release',
      mutate(fixture) {
        appendFixture(fixture, 'docs/launch/channel-drafts.md', 'CI does not release the package to npm.');
      },
    },
    {
      name: 'negated CI npm publish command',
      mutate(fixture) {
        appendFixture(fixture, 'docs/launch/channel-drafts.md', 'CI does not run npm publish for releases.');
      },
    },
    {
      name: 'subject-local no CI npm publish command',
      mutate(fixture) {
        appendFixture(fixture, 'docs/launch/channel-drafts.md', 'No CI runs npm publish.');
      },
    },
    {
      name: 'negated passive CI package publication',
      mutate(fixture) {
        appendFixture(fixture, 'docs/launch/channel-drafts.md', 'The package is not published to npm by CI.');
      },
    },
    {
      name: 'curly-apostrophe negated passive CI publication',
      mutate(fixture) {
        appendFixture(fixture, 'docs/launch/channel-drafts.md', 'The package isn’t published to npm by CI.');
      },
    },
    {
      name: 'straight-apostrophe negated passive CI publication',
      mutate(fixture) {
        appendFixture(fixture, 'docs/launch/channel-drafts.md', "The package isn't published to npm by CI.");
      },
    },
    {
      name: 'real-time modifier is locally negated',
      mutate(fixture) {
        appendFixture(fixture, 'docs/launch/channel-drafts.md', 'Agents synchronize, but not in real time.');
      },
    },
    {
      name: 'trusted provenance is locally negated',
      mutate(fixture) {
        appendFixture(fixture, 'docs/launch/channel-drafts.md', 'The package does not ship with trusted provenance.');
      },
    },
    {
      name: 'enabled npm provenance assertion is locally negated',
      mutate(fixture) {
        appendFixture(fixture, 'docs/launch/channel-drafts.md', 'npm provenance is not enabled for this package.');
      },
    },
    {
      name: 'negative user failure report',
      mutate(fixture) {
        appendFixture(fixture, 'docs/launch/channel-drafts.md', 'A user says the command failed.');
      },
    },
    {
      name: 'unsupported concurrent controllers',
      mutate(fixture) {
        appendFixture(fixture, 'docs/launch/channel-drafts.md', 'Concurrent controllers are unsupported.');
      },
    },
    {
      name: 'range-suffixed unscoped npx package',
      mutate(fixture) {
        appendFixture(fixture, 'README.md', 'npx taskmem@^1.2.3 setup');
      },
    },
    {
      name: 'tilde-range-suffixed unscoped npx package',
      mutate(fixture) {
        appendFixture(fixture, 'README.md', 'npx taskmem@~1.2.3 setup');
      },
    },
    {
      name: 'unscoped npx equals package option',
      mutate(fixture) {
        appendFixture(fixture, 'README.md', 'npx --package=taskmem taskmem setup');
      },
    },
    {
      name: 'unscoped npx separated package option',
      mutate(fixture) {
        appendFixture(fixture, 'README.md', 'npx --package taskmem taskmem setup');
      },
    },
    {
      name: 'unscoped npx short package option',
      mutate(fixture) {
        appendFixture(fixture, 'README.md', 'npx -p taskmem taskmem setup');
      },
    },
    {
      name: 'double-quoted unscoped npx package',
      mutate(fixture) {
        appendFixture(fixture, 'README.md', 'npx "taskmem" setup');
      },
    },
    {
      name: 'single-quoted unscoped npx package',
      mutate(fixture) {
        appendFixture(fixture, 'README.md', "npx 'taskmem' setup");
      },
    },
    {
      name: 'unscoped npx package before argument delimiter',
      mutate(fixture) {
        appendFixture(fixture, 'README.md', 'npx taskmem -- setup');
      },
    },
    {
      name: 'Markdown-linked unscoped npx package',
      mutate(fixture) {
        appendFixture(
          fixture,
          'README.md',
          'npx [taskmem](https://www.npmjs.com/package/taskmem) setup',
        );
      },
    },
  ];

  for (const fixtureCase of cases) {
    await t.test(fixtureCase.name, () => {
      const fixture = createClaimFixture();
      try {
        fixtureCase.mutate(fixture);
        const result = runClaimChecker(fixture);
        assert.equal(result.status, 0, result.stderr);
        const report = JSON.parse(result.stdout);
        assert.equal(report.earned_star_sentences, 1);
      } finally {
        removeFixture(fixture);
      }
    });
  }
});

test('public claim checker enforces canonical or sentence-local checkpoint collaboration', async (t) => {
  const cases = [
    {
      name: 'equivalent wording omits facts availability',
      copy: 'Supported agents can collaborate after checkpoint; one controller owns writes at a time.',
    },
    {
      name: 'canonical copy followed by a writer contradiction',
      copy: `${collaborationCopy} Meanwhile, multiple controllers write simultaneously.`,
    },
    {
      name: 'canonical copy followed by a parallel-writer contradiction',
      copy: `${collaborationCopy} Parallel writers may update the shared record.`,
    },
    {
      name: 'continue from shared checkpoints without controller rule',
      copy: 'Multiple coding agents can continue the same project from shared checkpoints.',
    },
    {
      name: 'resume same project from shared checkpoints without controller rule',
      copy: 'Multiple coding agents resume the same project from shared checkpoints.',
    },
    {
      name: 'concurrent controllers update shared state',
      copy: 'Concurrent controllers update shared state.',
    },
    {
      name: 'qualifiers only in the next sentence',
      copy: 'Supported coding agents can collaborate on the same project. Facts become available after checkpoint; one controller owns writes at a time.',
    },
    {
      name: 'collaboration before checkpoint',
      copy: 'Supported coding agents can collaborate before checkpoint; one controller owns writes at a time.',
    },
    {
      name: 'contradictory simultaneous writers',
      copy: 'Supported coding agents can collaborate after checkpoint; one controller owns writes at a time, while simultaneous writers update shared state.',
    },
  ];

  for (const fixtureCase of cases) {
    await t.test(fixtureCase.name, () => {
      const fixture = createClaimFixture();
      try {
        appendFixture(fixture, 'docs/launch/README.md', fixtureCase.copy);
        assertClaimFailure(runClaimChecker(fixture), /checkpoint-qualified collaboration wording/i);
      } finally {
        removeFixture(fixture);
      }
    });
  }
});

test('public claim checker requires one complete fail-closed quiet-window sign-off', async (t) => {
  const successClaim = 'The public registry journey passed.';
  const cases = [
    {
      name: 'extra opening delimiter',
      quiet: `${validQuietWindowRecord()}\n<!-- quiet-window-signoff-v1 -->\n`,
    },
    {
      name: 'extra closing delimiter',
      quiet: `${validQuietWindowRecord()}\n<!-- /quiet-window-signoff-v1 -->\n`,
    },
    {
      name: 'malformed record marker',
      quiet: validQuietWindowRecord().replaceAll('quiet-window-signoff-v1', 'quiet-window-signoff-v2'),
    },
    {
      name: 'incomplete capacity evidence',
      quiet: validQuietWindowRecord().replace(/^response_capacity_evidence_path:.*\n/m, ''),
    },
    {
      name: 'duplicate structured records',
      quiet: `${validQuietWindowRecord()}\n${validQuietWindowRecord()}`,
    },
    {
      name: 'unchecked entry gate',
      quiet: validQuietWindowRecord().replace('- [x] private repository creation', '- [ ] private repository creation'),
    },
    {
      name: 'active stop condition',
      quiet: validQuietWindowRecord().replace('- [ ] untriaged credible security report', '- [x] untriaged credible security report'),
    },
    {
      name: 'less than 24 elapsed hours',
      quiet: validQuietWindowRecord().replace('hour_24_checked_at: 2026-07-02T00:00:00Z', 'hour_24_checked_at: 2026-07-01T12:00:00Z'),
    },
    {
      name: 'impossible calendar timestamp',
      quiet: validQuietWindowRecord()
        .replace('public_visibility_at: 2026-07-01T00:00:00Z', 'public_visibility_at: 2026-02-31T00:00:00Z')
        .replace('hour_24_checked_at: 2026-07-02T00:00:00Z', 'hour_24_checked_at: 2026-03-04T00:00:00Z')
        .replace('hour_48_checked_at: 2026-07-03T00:00:00Z', 'hour_48_checked_at: 2026-03-05T00:00:00Z')
        .replace('signed_off_at: 2026-07-03T00:15:00Z', 'signed_off_at: 2026-03-05T00:15:00Z'),
    },
    {
      name: 'ordered timestamps entirely in the future',
      quiet: validQuietWindowRecord()
        .replace('public_visibility_at: 2026-07-01T00:00:00Z', 'public_visibility_at: 2099-07-01T00:00:00Z')
        .replace('hour_24_checked_at: 2026-07-02T00:00:00Z', 'hour_24_checked_at: 2099-07-02T00:00:00Z')
        .replace('hour_48_checked_at: 2026-07-03T00:00:00Z', 'hour_48_checked_at: 2099-07-03T00:00:00Z')
        .replace('signed_off_at: 2026-07-03T00:15:00Z', 'signed_off_at: 2099-07-03T00:15:00Z'),
    },
    {
      name: 'unsafe evidence reference',
      quiet: validQuietWindowRecord().replace('registry_evidence_path: evidence/registry.json', 'registry_evidence_path: https://example.com/registry.json'),
    },
  ];

  for (const fixtureCase of cases) {
    await t.test(fixtureCase.name, () => {
      const fixture = createClaimFixture();
      try {
        writeFileSync(fixturePath(fixture, 'docs/launch/quiet-window.md'), fixtureCase.quiet);
        appendFixture(fixture, 'docs/launch/scorecard.md', successClaim);
        assertClaimFailure(runClaimChecker(fixture), /quiet-window sign-off/i);
      } finally {
        removeFixture(fixture);
      }
    });
  }

  await t.test('pending sign-off cannot support a Markdown-formatted registry claim', () => {
    const fixture = createClaimFixture();
    try {
      appendFixture(fixture, 'docs/launch/scorecard.md', 'The public **registry** journey passed.');
      assertClaimFailure(runClaimChecker(fixture), /public-registry success.*quiet-window sign-off/i);
    } finally {
      removeFixture(fixture);
    }
  });

  await t.test('pending sign-off cannot support a registry-live claim', () => {
    const fixture = createClaimFixture();
    try {
      appendFixture(fixture, 'docs/launch/scorecard.md', 'The package is now live on the public registry.');
      assertClaimFailure(runClaimChecker(fixture), /public-registry success.*quiet-window sign-off/i);
    } finally {
      removeFixture(fixture);
    }
  });

  await t.test('pending sign-off cannot support an npm-live claim', () => {
    const fixture = createClaimFixture();
    try {
      appendFixture(fixture, 'docs/launch/scorecard.md', 'TaskMem is now live on npm.');
      assertClaimFailure(runClaimChecker(fixture), /public-registry success.*quiet-window sign-off/i);
    } finally {
      removeFixture(fixture);
    }
  });

  await t.test('unrelated required review cannot mask an achieved registry claim', () => {
    const fixture = createClaimFixture();
    try {
      appendFixture(
        fixture,
        'docs/launch/scorecard.md',
        'The public registry journey passed, but a response review is required before launch.',
      );
      assertClaimFailure(runClaimChecker(fixture), /public-registry success.*quiet-window sign-off/i);
    } finally {
      removeFixture(fixture);
    }
  });

  await t.test('unrelated privacy denial cannot exempt a registry-live claim', () => {
    const fixture = createClaimFixture();
    try {
      appendFixture(
        fixture,
        'docs/launch/scorecard.md',
        'The release is not private; the package is live on the public registry.',
      );
      assertClaimFailure(runClaimChecker(fixture), /public-registry success.*quiet-window sign-off/i);
    } finally {
      removeFixture(fixture);
    }
  });

  await t.test('pending sign-off permits a prerequisite registry verification statement', () => {
    const fixture = createClaimFixture();
    try {
      appendFixture(
        fixture,
        'docs/launch/scorecard.md',
        'A successful registry verification is required before launch.',
      );
      const result = runClaimChecker(fixture);
      assert.equal(result.status, 0, result.stderr);
      const report = JSON.parse(result.stdout);
      assert.equal(report.public_registry_success_claims, 0);
    } finally {
      removeFixture(fixture);
    }
  });

  await t.test('pending sign-off permits a negated npm-live statement', () => {
    const fixture = createClaimFixture();
    try {
      appendFixture(fixture, 'docs/launch/scorecard.md', 'TaskMem is not live on npm.');
      const result = runClaimChecker(fixture);
      assert.equal(result.status, 0, result.stderr);
      const report = JSON.parse(result.stdout);
      assert.equal(report.public_registry_success_claims, 0);
    } finally {
      removeFixture(fixture);
    }
  });

  for (const missingPath of signoffEvidencePaths) {
    await t.test(`signed-off record requires existing evidence: ${missingPath}`, () => {
      const fixture = createClaimFixture();
      try {
        writeFileSync(fixturePath(fixture, 'docs/launch/quiet-window.md'), validQuietWindowRecord());
        writeSignoffEvidence(fixture, missingPath);
        assertClaimFailure(runClaimChecker(fixture), /evidence|quiet-window sign-off|regular file/i);
      } finally {
        removeFixture(fixture);
      }
    });
  }

  await t.test('signed-off evidence cannot be a symlink', () => {
    const fixture = createClaimFixture();
    try {
      writeFileSync(fixturePath(fixture, 'docs/launch/quiet-window.md'), validQuietWindowRecord());
      writeSignoffEvidence(fixture, 'evidence/registry.json');
      writeFileSync(fixturePath(fixture, 'evidence/registry-target.json'), 'registry evidence\n');
      symlinkSync('registry-target.json', fixturePath(fixture, 'evidence/registry.json'));
      assertClaimFailure(runClaimChecker(fixture), /evidence|quiet-window sign-off|regular file|symbolic link|symlink/i);
    } finally {
      removeFixture(fixture);
    }
  });

  await t.test('signed-off evidence cannot be a directory', () => {
    const fixture = createClaimFixture();
    try {
      writeFileSync(fixturePath(fixture, 'docs/launch/quiet-window.md'), validQuietWindowRecord());
      writeSignoffEvidence(fixture, 'evidence/registry.json');
      mkdirSync(fixturePath(fixture, 'evidence/registry.json'), { recursive: true });
      assertClaimFailure(runClaimChecker(fixture), /evidence|quiet-window sign-off|regular file/i);
    } finally {
      removeFixture(fixture);
    }
  });

  await t.test('complete sign-off permits an evidence-bound success claim', () => {
    const fixture = createClaimFixture();
    try {
      writeFileSync(fixturePath(fixture, 'docs/launch/quiet-window.md'), validQuietWindowRecord());
      writeSignoffEvidence(fixture);
      appendFixture(fixture, 'docs/launch/scorecard.md', successClaim);
      const result = runClaimChecker(fixture);
      assert.equal(result.status, 0, result.stderr);
      const report = JSON.parse(result.stdout);
      assert.equal(report.quiet_window_signed_off, true);
      assert.equal(report.public_registry_success_claims, 1);
    } finally {
      removeFixture(fixture);
    }
  });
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
      readme_assets: [
        'docs/assets/demo-resume.svg',
        'docs/assets/demo-collaboration.svg',
        'docs/assets/demo-new-project.svg',
        'docs/assets/demo-new-project.zh-CN.svg',
      ],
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
      error: /not the immutable TaskMem v0\.2\.0 raw URL/,
    },
    {
      name: 'missing README asset',
      mutate(fixture) { writeFileSync(join(fixture, 'README.md'), `${assetReadme(['docs/assets/missing.svg'])}\n`); },
      error: /asset .* does not exist or cannot be inspected/,
    },
    {
      name: 'missing localized README asset',
      mutate(fixture) { unlinkSync(join(fixture, 'docs', 'assets', 'demo-new-project.zh-CN.svg')); },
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
          writeFileSync(join(fixture, 'README.md'), `${assetReadme([...['docs/assets/demo-resume.svg', 'docs/assets/demo-collaboration.svg', 'docs/assets/demo-new-project.svg'], `docs/assets/${fixtureCase.path}`])}\n`);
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
      writeFileSync(join(external, 'demo-new-project.svg'), validSvg('External new project'));
      writeFileSync(join(external, 'demo-new-project.zh-CN.svg'), validSvg('External Chinese new project'));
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
      writeFileSync(join(fixture, 'README.md'), `${assetReadme([...['docs/assets/demo-resume.svg', 'docs/assets/demo-collaboration.svg', 'docs/assets/demo-new-project.svg'], 'docs/assets/linked/proof.svg'])}\n`);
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
