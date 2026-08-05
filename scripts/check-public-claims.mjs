#!/usr/bin/env node

import {
  existsSync,
  lstatSync,
  readFileSync,
  readdirSync,
} from 'node:fs';
import {
  dirname,
  extname,
  join,
  relative,
  resolve,
  sep,
} from 'node:path';
import { fileURLToPath } from 'node:url';

const defaultRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const earnedStarSentence =
  'If TaskMem saved you a re-explanation, a star helps other coding-agent users find it.';
const canonicalCollaborationCopy =
  'Supported coding agents can advance the same project from one project-owned checkpoint history. Facts become available after checkpoint; one controller owns writes at a time.';
const requiredLaunchDocuments = [
  'docs/launch/README.md',
  'docs/launch/quiet-window.md',
  'docs/launch/channel-drafts.md',
  'docs/launch/response-playbook.md',
  'docs/launch/scorecard.md',
  'docs/launch/retro-template.md',
  'docs/launch/human-delivery.md',
];
const requiredEntryDocuments = [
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
const signoffKeys = [
  'quiet_window_status',
  'signed_off_by',
  'public_visibility_at',
  'hour_24_checked_at',
  'hour_48_checked_at',
  'signed_off_at',
  'registry_evidence_path',
  'public_visibility_readback_path',
  'entry_evidence_path',
  'verification_evidence_path',
  'hour_24_checkpoint_evidence_path',
  'hour_48_checkpoint_evidence_path',
  'response_capacity_evidence_path',
];
const scopedPackageSpec = /^@[a-z0-9._-]+\/[a-z0-9._-]+(?:@[^\s`]+)?$/i;
const collaborationClaim = /\b(?:supported |multiple )?(?:coding )?agents? (?:can |may )?(?:collaborate|advance (?:the )?same project|continue (?:the )?same project|resume (?:the )?same project)\b|\bcross agent collaboration\b/;

function fail(message) {
  throw new Error(message);
}

function parseRoot(argv) {
  if (argv.length === 0) return defaultRoot;
  if (argv.length === 2 && argv[0] === '--root' && argv[1]) return resolve(argv[1]);
  fail('usage: node scripts/check-public-claims.mjs [--root <repository>]');
}

function repositoryRoot(root) {
  if (!existsSync(root)) fail(`missing repository root: ${root}`);
  const status = lstatSync(root);
  if (status.isSymbolicLink()) fail(`repository root cannot be a symbolic link: ${root}`);
  if (!status.isDirectory()) fail(`repository root must be a directory: ${root}`);
  return root;
}

function repositoryPath(root, path, kind, description = path) {
  const absolute = resolve(root, path);
  const descendant = absolute.startsWith(`${root}${sep}`);
  if (!descendant) fail(`${description} must remain inside the repository root`);

  const segments = relative(root, absolute).split(sep);
  let current = root;
  let status;
  for (const [index, segment] of segments.entries()) {
    current = join(current, segment);
    if (!existsSync(current)) fail(`missing ${description}`);
    status = lstatSync(current);
    if (status.isSymbolicLink()) {
      fail(`${description} cannot traverse a symbolic link: ${relative(root, current)}`);
    }
    if (index < segments.length - 1 && !status.isDirectory()) {
      fail(`${description} has a non-directory ancestor: ${relative(root, current)}`);
    }
  }

  if (kind === 'file' && !status.isFile()) fail(`${description} must be a regular file`);
  if (kind === 'directory' && !status.isDirectory()) fail(`${description} must be a directory`);
  return absolute;
}

function requiredFile(root, path) {
  return repositoryPath(root, path, 'file', `required file: ${path}`);
}

function filesUnder(root, path, predicate = () => true) {
  const absolute = repositoryPath(root, path, 'directory', `required directory: ${path}`);

  const visit = (directory) => readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const child = join(directory, entry.name);
    if (entry.isSymbolicLink()) fail(`refusing symbolic link while scanning ${relative(root, child)}`);
    if (entry.isDirectory()) return visit(child);
    return entry.isFile() && predicate(child) ? [child] : [];
  });
  return visit(absolute).sort();
}

function read(absolute) {
  return readFileSync(absolute, 'utf8');
}

function occurrences(text, exact) {
  let count = 0;
  let offset = 0;
  while ((offset = text.indexOf(exact, offset)) !== -1) {
    count += 1;
    offset += exact.length;
  }
  return count;
}

function normalizeProse(text) {
  return text
    .normalize('NFKC')
    .replaceAll('’', "'")
    .replace(/\b(?:isn't|aren't|wasn't|weren't|don't|doesn't|didn't|can't|couldn't|won't|wouldn't|shouldn't|hasn't|haven't|hadn't)\b/gi, (contraction) => ({
      "isn't": 'is not',
      "aren't": 'are not',
      "wasn't": 'was not',
      "weren't": 'were not',
      "don't": 'do not',
      "doesn't": 'does not',
      "didn't": 'did not',
      "can't": 'cannot',
      "couldn't": 'could not',
      "won't": 'will not',
      "wouldn't": 'would not',
      "shouldn't": 'should not',
      "hasn't": 'has not',
      "haven't": 'have not',
      "hadn't": 'had not',
    })[contraction.toLowerCase()])
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/[`*_~>#|]/g, ' ')
    .replace(/[‐‑‒–—−/\\]/g, ' ')
    .replace(/[^\p{L}\p{N}@.]+/gu, ' ')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizedSentences(text) {
  return text
    .replace(/\r/g, '')
    .split(/(?<=[.!?])(?:\s+|$)|\n+/)
    .map((sentence) => normalizeProse(sentence))
    .filter(Boolean);
}

function normalizedClauses(text) {
  return text
    .replace(/\r/g, '')
    .split(/(?<=[.!?])(?:\s+|$)|[;:]+|[‐‑‒–—−]+|\n+/)
    .map((clause) => normalizeProse(clause))
    .filter(Boolean);
}

function wordTokens(sentence) {
  return sentence.match(/[\p{L}\p{N}@]+/gu) ?? [];
}

function wordSet(sentence) {
  return new Set(wordTokens(sentence));
}

function commandToken(token) {
  const cleaned = token
    .replace(/^[([{]+/, '')
    .replace(/[)\]},;:.]+$/, '');
  const quote = cleaned[0];
  return cleaned.length >= 2
    && ['"', "'"].includes(quote)
    && cleaned.at(-1) === quote
    ? cleaned.slice(1, -1)
    : cleaned;
}

function hasScopedNpxInstall(line) {
  const tokens = line
    .replace(/\[([^\]\r\n]+)\]\(([^)\s\r\n]+)\)/g, '$1')
    .replace(/[`*_]/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .map(commandToken);

  for (let npx = 0; npx < tokens.length; npx += 1) {
    if (tokens[npx].toLowerCase() !== 'npx') continue;

    let cursor = npx + 1;
    let scopedPackageOption = false;
    while (cursor < tokens.length && tokens[cursor].startsWith('-')) {
      const option = tokens[cursor];
      if (option === '--package' || option === '-p') {
        const packageSpec = tokens[cursor + 1];
        if (!packageSpec) break;
        scopedPackageOption ||= scopedPackageSpec.test(packageSpec);
        cursor += 2;
        continue;
      }
      const packageMatch = option.match(/^(?:--package|-p)=(.+)$/);
      if (packageMatch) scopedPackageOption ||= scopedPackageSpec.test(packageMatch[1]);
      cursor += 1;
    }

    const executable = tokens[cursor] ?? '';
    const delimiterOffset = tokens[cursor + 1] === '--' ? 1 : 0;
    const action = (tokens[cursor + 1 + delimiterOffset] ?? '').toLowerCase();
    if ((scopedPackageOption || scopedPackageSpec.test(executable))
      && ['setup', 'install'].includes(action)) return true;
  }
  return false;
}

function hasAny(words, candidates) {
  return candidates.some((candidate) => words.has(candidate));
}

function wordPositions(tokens, candidates) {
  return tokens
    .map((token, index) => candidates.includes(token) ? index : -1)
    .filter((index) => index >= 0);
}

function predicateIsNegated(tokens, predicateIndex) {
  const predicate = tokens[predicateIndex];
  const negators = new Set(['cannot', 'never', 'no', 'not', 'without']);
  const modifiers = new Set([
    'actively', 'automatically', 'currently', 'directly', 'ever', 'immediately', 'publicly', 'yet',
  ]);
  const limitations = new Set(['forbidden', 'prohibited', 'unsupported']);

  if (negators.has(tokens[predicateIndex - 1])) return true;
  if (modifiers.has(tokens[predicateIndex - 1])
    && negators.has(tokens[predicateIndex - 2])) return true;
  if (predicate === 'real'
    && tokens[predicateIndex - 1] === 'in'
    && negators.has(tokens[predicateIndex - 2])) return true;
  if (predicate === 'target'
    && ['a', 'any'].includes(tokens[predicateIndex - 1])
    && tokens[predicateIndex - 2] === 'without') return true;
  if (['guaranteed', 'included', 'trusted', 'verified'].includes(predicate)
    && tokens[predicateIndex - 1] === 'with'
    && ['ship', 'ships', 'shipped'].includes(tokens[predicateIndex - 2])
    && negators.has(tokens[predicateIndex - 3])) return true;

  return limitations.has(tokens[predicateIndex + 1])
    || (['are', 'is', 'remain', 'remains'].includes(tokens[predicateIndex + 1])
      && limitations.has(tokens[predicateIndex + 2]));
}

function predicateIsPrerequisite(tokens, predicateIndex) {
  const nearby = new Set(tokens.slice(Math.max(0, predicateIndex - 3), predicateIndex + 4));
  return hasAny(nearby, ['must', 'pending', 'required', 'until'])
    || (nearby.has('only') && nearby.has('after'));
}

function actorContinuesToRun(tokens, actorIndex, runIndex) {
  const actorEnd = tokens[actorIndex] === 'github' && tokens[actorIndex + 1] === 'actions'
    ? actorIndex + 1
    : actorIndex;
  if (runIndex <= actorEnd || runIndex - actorEnd > 7) return false;

  const bridge = tokens.slice(actorEnd + 1, runIndex);
  const auxiliaries = new Set([
    'are', 'can', 'could', 'did', 'do', 'does', 'had', 'has', 'have', 'is', 'may', 'might',
    'must', 'shall', 'should', 'was', 'were', 'will', 'would',
  ]);
  const negators = new Set(['cannot', 'never', 'no', 'not', 'without']);
  const modifiers = new Set([
    'actively', 'also', 'automatically', 'currently', 'directly', 'ever', 'immediately', 'now',
    'publicly', 'still', 'then', 'yet',
  ]);
  const directBridge = new Set([...auxiliaries, ...modifiers]);
  if (bridge.length <= 2 && bridge.every((token) => directBridge.has(token))) return true;

  const coordinatorIndex = Math.max(
    bridge.lastIndexOf('and'),
    bridge.lastIndexOf('but'),
    bridge.lastIndexOf('yet'),
  );
  if (coordinatorIndex < 0) return false;

  const priorPredicate = bridge.slice(0, coordinatorIndex);
  const continuation = bridge.slice(coordinatorIndex + 1);
  const predicatePrefixes = new Set([...auxiliaries, ...negators, ...modifiers]);
  return priorPredicate.length >= 1
    && priorPredicate.length <= 4
    && priorPredicate.slice(0, -1).every((token) => predicatePrefixes.has(token))
    && continuation.length <= 2
    && continuation.every((token) => modifiers.has(token));
}

function isVoteSolicitation(sentence, words) {
  const tokens = wordTokens(sentence);
  const voting = wordPositions(tokens, ['vote', 'votes', 'voting', 'upvote']);
  const solicitation = hasAny(words, ['please', 'support', 'help', 'booster', 'request', 'requested']);
  return voting.some((index) => !predicateIsNegated(tokens, index)
    && (tokens[index] === 'upvote' || solicitation
      || /\bvote for (?:taskmem|us|the project)\b/.test(sentence)));
}

function isFixedStarTarget(sentence, words) {
  const tokens = wordTokens(sentence);
  const numeric = [...words].some((word) => /^\d+$/.test(word));
  const stars = hasAny(words, ['star', 'stars']);
  const targetIntent = wordPositions(tokens, ['aim', 'aims', 'aiming', 'goal', 'reach', 'target']);
  return numeric && stars && targetIntent.some((index) => !predicateIsNegated(tokens, index));
}

function isTestimonialClaim(sentence, words) {
  const tokens = wordTokens(sentence);
  const source = hasAny(words, ['customer', 'customers', 'user', 'users', 'tester', 'testers']);
  const artifact = hasAny(words, ['review', 'reviews', 'testimonial', 'testimonials', 'quote', 'quotes']);
  const attribution = hasAny(words, ['say', 'says', 'said', 'show', 'shows', 'proved', 'proves', 'claims', 'confirmed']);
  const positive = wordPositions(tokens, [
    'reliable', 'reliably', 'resume', 'resumes', 'successful', 'works',
  ]).some((index) => !predicateIsNegated(tokens, index));
  return source && attribution && (artifact || positive);
}

function isPrivateValidationClaim(sentence, words) {
  if (!words.has('private')) return false;
  const tokens = wordTokens(sentence);
  const tester = hasAny(words, ['beta', 'participant', 'participants', 'tester', 'testers', 'user', 'users']);
  const validation = wordPositions(tokens, [
    'confirm', 'confirmed', 'demonstrated', 'found', 'proved', 'reliable', 'showed', 'validated',
  ]).some((index) => !predicateIsNegated(tokens, index));
  return tester && validation;
}

function isDownloadResumeConversion(sentence, words) {
  const tokens = wordTokens(sentence);
  const downloads = hasAny(words, ['download', 'downloads']);
  const resumes = hasAny(words, ['resume', 'resumes']);
  const conversion = wordPositions(tokens, ['became', 'caused', 'converted', 'drove', 'produced', 'resulted'])
    .some((index) => !predicateIsNegated(tokens, index));
  const led = tokens.findIndex((token, index) => token === 'led' && tokens[index + 1] === 'to');
  return downloads && resumes && (conversion || (led >= 0 && !predicateIsNegated(tokens, led)));
}

function isDirectCiPublishing(sentence, words) {
  const tokens = wordTokens(sentence);
  const actorPositions = wordPositions(tokens, ['ci', 'workflow']);
  for (let index = 0; index < tokens.length - 1; index += 1) {
    if (tokens[index] === 'github' && tokens[index + 1] === 'actions') actorPositions.push(index);
  }
  const actors = actorPositions.filter((actor) => tokens[actor - 1] !== 'no');
  const npmTargets = wordPositions(tokens, ['npm']);
  const activeActions = wordPositions(tokens, [
    'publish', 'publishes', 'push', 'pushes', 'release', 'releases', 'ship', 'ships',
  ]);
  const passiveActions = wordPositions(tokens, ['published', 'pushed', 'released', 'shipped']);
  const runActions = wordPositions(tokens, ['run', 'runs']);
  const subjects = wordPositions(tokens, ['artifact', 'package', 'release']);
  const activeObjects = wordPositions(tokens, ['artifact', 'package', 'release', 'releases']);
  const automatically = words.has('automatically');

  const active = actors.some((actor) => activeActions.some((action) => !predicateIsNegated(tokens, action)
    && action > actor
    && action - actor <= 4
    && npmTargets.some((npm) => npm > action && npm - action <= 6
      && (activeObjects.some((object) => object > action && object < npm)
        || tokens.slice(action + 1, npm).some((token) => ['on', 'to'].includes(token))))));
  const reverse = automatically && npmTargets.some((npm) => activeActions.some((action) => !predicateIsNegated(tokens, action)
    && action > npm
    && actors.some((actor) => actor > action && actor - action <= 4)));
  const passive = subjects.some((subject) => passiveActions.some((action) => !predicateIsNegated(tokens, action)
    && action > subject
    && npmTargets.some((npm) => npm > action && npm - action <= 4
      && actors.some((actor) => actor > npm && actor - npm <= 4))));
  const runCommand = actors.some((actor) => runActions.some((action) => !predicateIsNegated(tokens, action)
    && actorContinuesToRun(tokens, actor, action)
    && tokens[action + 1] === 'npm'
    && tokens[action + 2] === 'publish'));
  return active || reverse || passive || runCommand;
}

function isRealtimeCoordination(sentence, words) {
  const tokens = wordTokens(sentence);
  const subject = hasAny(words, ['agent', 'agents', 'controller', 'controllers', 'state', 'taskmem']);
  const coordination = wordPositions(tokens, [
    'coordinate', 'coordinates', 'coordination', 'stream', 'streaming', 'streams', 'sync', 'syncs',
    'synchronization', 'synchronize', 'synchronizes', 'update', 'updates',
  ]).some((index) => !predicateIsNegated(tokens, index));
  const realtimePositions = wordPositions(tokens, ['immediately', 'instant', 'instantly', 'live']);
  for (let index = 0; index < tokens.length - 1; index += 1) {
    if (tokens[index] === 'real' && tokens[index + 1] === 'time') realtimePositions.push(index);
  }
  const realtime = realtimePositions.some((index) => !predicateIsNegated(tokens, index));
  return subject && coordination && realtime;
}

function isProvenanceClaim(sentence, words) {
  if (!words.has('provenance')) return false;
  const tokens = wordTokens(sentence);
  return wordPositions(tokens, ['enabled', 'guaranteed', 'included', 'trusted', 'verified'])
    .some((index) => !predicateIsNegated(tokens, index));
}

function isStarAdvocacy(sentence, words) {
  const tokens = wordTokens(sentence);
  const starring = wordPositions(tokens, ['star', 'starring']);
  const target = hasAny(words, ['github', 'repo', 'repository', 'taskmem']);
  const directImperative = starring.some((index) => tokens[index] === 'star'
    && hasAny(new Set(tokens.slice(index + 1, index + 5)), ['github', 'repo', 'repository', 'taskmem']));
  const solicitation = (target && hasAny(words, ['click', 'consider', 'give', 'please']))
    || directImperative
    || /\bstar (?:the|this|our) (?:repo|repository)\b/.test(sentence)
    || /\bgive (?:us|the repo) a star\b/.test(sentence);
  return solicitation && starring.some((index) => !predicateIsNegated(tokens, index));
}

function isMultiWriterContradiction(sentence, words) {
  const tokens = wordTokens(sentence);
  const multipleWriters = hasAny(words, ['concurrent', 'concurrently', 'parallel', 'simultaneous', 'simultaneously'])
    || (words.has('multiple') && hasAny(words, ['controller', 'controllers', 'writer', 'writers']));
  const writeAction = wordPositions(tokens, ['edit', 'edits', 'update', 'updates', 'write', 'writes', 'writing'])
    .some((index) => !predicateIsNegated(tokens, index));
  return multipleWriters && writeAction;
}

function isPublicRegistrySuccess(sentence, words = wordSet(sentence)) {
  if (!hasAny(words, ['npm', 'registry'])) return false;
  const tokens = wordTokens(sentence);
  return wordPositions(tokens, ['available', 'live', 'passed', 'published', 'succeeded', 'verified'])
    .some((index) => !predicateIsNegated(tokens, index) && !predicateIsPrerequisite(tokens, index));
}

const prohibitedClaims = [
  ['vote solicitation', isVoteSolicitation],
  ['public star solicitation', isStarAdvocacy],
  ['fixed star target', isFixedStarTarget],
  ['testimonial claim', isTestimonialClaim],
  ['private-beta validation', isPrivateValidationClaim],
  ['download-to-user equivalence', (sentence) => /\b(?:each |every |one )?downloads? (?:equals?|means?|represents?|maps? to|is|are) (?:one )?(?:active |real |unique )?users?\b/.test(sentence)],
  ['download-to-resume causal conversion', isDownloadResumeConversion],
  ['star-to-install equivalence', (sentence) => /\b(?:each |every |one )?(?:github )?stars? (?:equals?|means?|represents?|maps? to|is|are) (?:(?:one|a) )?(?:successful |working )?installs?\b/.test(sentence)],
  ['unsupported provenance claim', isProvenanceClaim],
  ['direct CI publishing', isDirectCiPublishing],
  ['instant or real-time synchronization', isRealtimeCoordination],
];

function escapePattern(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function checkboxMark(text, label) {
  const matches = [...text.matchAll(new RegExp(`^- \\[([ xX])\\] ${escapePattern(label)}\\.?$`, 'gm'))];
  if (matches.length !== 1) {
    fail(`quiet-window sign-off requires exactly one checkbox for: ${label}`);
  }
  return matches[0][1].toLowerCase();
}

function parseSignoffRecord(text) {
  const openingDelimiter = '<!-- quiet-window-signoff-v1 -->';
  const closingDelimiter = '<!-- /quiet-window-signoff-v1 -->';
  const openingCount = occurrences(text, openingDelimiter);
  const closingCount = occurrences(text, closingDelimiter);
  if (openingCount !== 1 || closingCount !== 1) {
    fail(`quiet-window sign-off requires exactly one opening and one closing delimiter; found ${openingCount} opening and ${closingCount} closing`);
  }
  const pattern = /<!-- quiet-window-signoff-v1 -->\s*```yaml\s*\n([\s\S]*?)\n```\s*<!-- \/quiet-window-signoff-v1 -->/g;
  const blocks = [...text.matchAll(pattern)];
  if (blocks.length !== 1) {
    fail(`quiet-window sign-off requires exactly one structured record; found ${blocks.length}`);
  }

  const record = {};
  for (const line of blocks[0][1].split('\n')) {
    const match = line.match(/^([a-z0-9_]+):\s*(.*)$/);
    if (!match) fail(`quiet-window sign-off contains malformed record line: ${JSON.stringify(line)}`);
    const [, key, rawValue] = match;
    if (Object.hasOwn(record, key)) fail(`quiet-window sign-off contains duplicate key: ${key}`);
    record[key] = rawValue.trim().replace(/^(["'])(.*)\1$/, '$2');
  }

  const actualKeys = Object.keys(record).sort();
  const expectedKeys = [...signoffKeys].sort();
  if (JSON.stringify(actualKeys) !== JSON.stringify(expectedKeys)) {
    fail('quiet-window sign-off record keys are incomplete or unsupported');
  }
  return record;
}

function isoTimestamp(value, key) {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(value)) {
    fail(`quiet-window sign-off ${key} must be an ISO UTC timestamp`);
  }
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) fail(`quiet-window sign-off ${key} is not a valid timestamp`);
  const canonical = new Date(timestamp).toISOString().replace('.000Z', 'Z');
  if (canonical !== value) fail(`quiet-window sign-off ${key} is not a real UTC calendar timestamp`);
  if (timestamp > Date.now()) fail(`quiet-window sign-off ${key} cannot be in the future`);
  return timestamp;
}

function safeEvidenceReference(value, key) {
  const segments = value.split('/');
  const safe = /^[A-Za-z0-9][A-Za-z0-9._-]*(?:\/[A-Za-z0-9][A-Za-z0-9._-]*)+$/.test(value)
    && !value.includes('\\')
    && !segments.includes('.')
    && !segments.includes('..')
    && !/^[a-z][a-z0-9+.-]*:/i.test(value);
  if (!safe) fail(`quiet-window sign-off ${key} must be a safe repository-relative evidence reference`);
}

function quietWindowSignedOff(text, root) {
  const record = parseSignoffRecord(text);
  if (!['pending', 'signed_off'].includes(record.quiet_window_status)) {
    fail('quiet-window sign-off status must be pending or signed_off');
  }
  for (const label of [...entryChecklist, ...verificationChecklist, ...stopChecklist]) {
    checkboxMark(text, label);
  }
  if (record.quiet_window_status === 'pending') return false;

  for (const label of [...entryChecklist, ...verificationChecklist]) {
    if (checkboxMark(text, label) !== 'x') {
      fail(`quiet-window sign-off requires completed entry and verification checks: ${label}`);
    }
  }
  for (const label of stopChecklist) {
    if (checkboxMark(text, label) !== ' ') {
      fail(`quiet-window sign-off cannot proceed with an active stop condition: ${label}`);
    }
  }

  if (!/^[A-Za-z0-9][A-Za-z0-9._ -]{1,80}$/.test(record.signed_off_by)) {
    fail('quiet-window sign-off requires a populated maintainer identifier');
  }
  const publicVisibilityAt = isoTimestamp(record.public_visibility_at, 'public_visibility_at');
  const hour24At = isoTimestamp(record.hour_24_checked_at, 'hour_24_checked_at');
  const hour48At = isoTimestamp(record.hour_48_checked_at, 'hour_48_checked_at');
  const signedOffAt = isoTimestamp(record.signed_off_at, 'signed_off_at');
  const hour = 60 * 60 * 1000;
  if (hour24At - publicVisibilityAt < 24 * hour) {
    fail('quiet-window sign-off requires at least 24 elapsed hours before the hour-24 checkpoint');
  }
  if (hour48At - publicVisibilityAt < 48 * hour || hour48At < hour24At) {
    fail('quiet-window sign-off requires an ordered hour-48 checkpoint');
  }
  if (signedOffAt < hour48At) fail('quiet-window sign-off cannot precede the hour-48 checkpoint');

  for (const key of [
    'registry_evidence_path',
    'public_visibility_readback_path',
    'entry_evidence_path',
    'verification_evidence_path',
    'hour_24_checkpoint_evidence_path',
    'hour_48_checkpoint_evidence_path',
    'response_capacity_evidence_path',
  ]) {
    safeEvidenceReference(record[key], key);
    repositoryPath(
      root,
      record[key],
      'file',
      `quiet-window sign-off ${key} evidence`,
    );
  }
  return true;
}

function main() {
  const root = repositoryRoot(parseRoot(process.argv.slice(2)));
  const readmePath = requiredFile(root, 'README.md');
  for (const path of requiredLaunchDocuments) requiredFile(root, path);
  const entryDocuments = requiredEntryDocuments.map(path => requiredFile(root, path));

  const publicMarkdown = [
    readmePath,
    ...entryDocuments,
    ...filesUnder(root, 'docs/launch', (path) => extname(path) === '.md'),
    ...filesUnder(root, 'docs/release', (path) => extname(path) === '.md'),
  ];
  const publicCopies = publicMarkdown.map((path) => ({
    path: relative(root, path),
    text: read(path),
  }));

  for (const { path, text } of publicCopies) {
    const scannableText = text.replaceAll(earnedStarSentence, ' ');
    for (const sentence of normalizedClauses(scannableText)) {
      const words = wordSet(sentence);
      for (const [label, predicate] of prohibitedClaims) {
        if (predicate(sentence, words)) {
          fail(`prohibited public claim (${label}) in ${path}: ${JSON.stringify(sentence)}`);
        }
      }
    }
  }

  const readme = read(readmePath);
  const earnedStarSentences = occurrences(readme, earnedStarSentence);
  if (earnedStarSentences !== 1) {
    fail(`README must contain exactly one earned-star sentence; found ${earnedStarSentences}`);
  }

  const scopedNamespace = publicCopies.find(({ text }) => text
    .split('\n')
    .some(hasScopedNpxInstall));
  if (scopedNamespace) {
    fail(`scoped npx setup or install namespace in ${scopedNamespace.path}`);
  }

  const cliFiles = [
    ...filesUnder(root, 'bin'),
    ...filesUnder(root, 'lib'),
  ];
  for (const file of cliFiles) {
    for (const sentence of normalizedClauses(read(file))) {
      if (isStarAdvocacy(sentence, wordSet(sentence))) {
        fail(`CLI star advocacy in ${relative(root, file)}: ${JSON.stringify(sentence)}`);
      }
    }
  }

  let qualifiedCollaborationClaims = 0;
  for (const { path, text } of publicCopies) {
    qualifiedCollaborationClaims += occurrences(text, canonicalCollaborationCopy);
    for (const sentence of normalizedSentences(text)) {
      if (isMultiWriterContradiction(sentence, wordSet(sentence))) {
        fail(`public copy requires checkpoint-qualified collaboration wording in ${path}: multi-writer contradiction`);
      }
    }
    const remaining = text.replaceAll(canonicalCollaborationCopy, ' ');
    for (const sentence of normalizedSentences(remaining)) {
      if (!collaborationClaim.test(sentence)) continue;
      const contradictory = /\bbefore (?:a )?checkpoint\b|\b(?:simultaneous|live|real time|instant|continuous)\b/.test(sentence);
      const afterCheckpoint = /\bafter (?:a )?checkpoint\b|\bfrom (?:one |a )?(?:project owned )?checkpoint\b/.test(sentence);
      const factsAvailable = /\bfacts (?:become|are) available after (?:a )?checkpoint\b/.test(sentence);
      const singleWriter = /\bone controller owns writes at a time\b/.test(sentence);
      if (contradictory || !afterCheckpoint || !factsAvailable || !singleWriter) {
        fail(`public copy requires checkpoint-qualified collaboration wording in ${path}: ${JSON.stringify(sentence)}`);
      }
      qualifiedCollaborationClaims += 1;
    }
  }

  const quietWindow = read(requiredFile(root, 'docs/launch/quiet-window.md'));
  const signedOff = quietWindowSignedOff(quietWindow, root);
  const successClaims = publicCopies.flatMap(({ path, text }) => {
    const claims = [];
    for (const sentence of normalizedClauses(text)) {
      if (isPublicRegistrySuccess(sentence)) claims.push({ path, claim: sentence });
    }
    return claims;
  });
  if (successClaims.length > 0 && !signedOff) {
    fail(`public-registry success requires a complete quiet-window sign-off record; found ${JSON.stringify(successClaims[0])}`);
  }

  process.stdout.write(`${JSON.stringify({
    ok: true,
    markdown_files: publicMarkdown.length,
    cli_files: cliFiles.length,
    earned_star_sentences: earnedStarSentences,
    checkpoint_qualified_collaboration_claims: qualifiedCollaborationClaims,
    quiet_window_signed_off: signedOff,
    public_registry_success_claims: successClaims.length,
  }, null, 2)}\n`);
}

try {
  main();
} catch (error) {
  process.stderr.write(`public claims check failed: ${error.message}\n`);
  process.exitCode = 1;
}
