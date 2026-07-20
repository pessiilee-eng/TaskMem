import test from 'node:test';
import assert from 'node:assert/strict';
import {
  planJsonEntry,
  planJsonNestedArrayEntry,
  planMarkdownBlock,
  durableManagedPlan,
  removeManagedRegion,
  sha256Text,
  verifyManagedRegion,
} from '../lib/managed-files.mjs';

const block = {
  owner: 'taskmem-core-v3',
  open: '<!-- taskmem-core-v3 -->',
  close: '<!-- /taskmem-core-v3 -->',
  content: 'Managed TaskMem instructions\n',
};

const safeTarget = text => ({
  exists: true,
  type: 'file',
  mode: 0o600,
  owner: 1000,
  sha256: sha256Text(text),
});

test('markdown planning preserves user text, newline style, and idempotently adopts exact content', () => {
  const first = planMarkdownBlock('User rule\n', block);
  assert.equal(first.action, 'append-managed-block');
  assert.match(first.after, /^User rule\n/);
  assert.deepEqual(Object.keys(first).sort(), ['action', 'after', 'after_sha256', 'before_sha256', 'locator', 'managed_sha256', 'uninstall_sha256']);
  const second = planMarkdownBlock(first.after, block);
  assert.equal(second.action, 'adopt-managed-block');
  assert.equal(second.after, first.after);

  const crlf = planMarkdownBlock('User rule\r\n', block);
  assert.match(crlf.after, /\r\n/);
  const noFinalNewline = planMarkdownBlock('User rule', block);
  assert.match(noFinalNewline.after, /^User rule\n\n/);
});

test('markdown planners fail closed on changed, duplicate, and malformed owned markers', () => {
  assert.throws(() => planMarkdownBlock(`${block.open}\nchanged\n${block.close}\n`, block), /managed block differs/);
  assert.throws(() => planMarkdownBlock(`${block.open}\n${block.content}${block.close}\n${block.open}\n${block.content}${block.close}\n`, block), /duplicate managed block/);
  assert.throws(() => planMarkdownBlock(`${block.open}\nmissing close\n`, block), /malformed managed block/);
  assert.throws(() => planMarkdownBlock('ordinary <!-- taskmem-core-v3 --> prose\n', block), /managed marker/);
  assert.throws(() => planMarkdownBlock('', { ...block, content: `owned ${block.open} content\n` }), /marker text/);
});

test('markdown migration requires an exact known digest and semantic superset', () => {
  const legacy = `${block.open}\nlegacy policy\n${block.close}`;
  const current = `User rule\n\n${legacy}\n`;
  const legacyEntry = { label: 'known-v2', sha256: sha256Text(legacy), semantic_clause_ids: ['runtime-authority'] };
  const next = { ...block, clauseIds: ['runtime-authority', 'checkpoint-cas'] };
  const migrated = planMarkdownBlock(current, next, { legacyBlocks: [legacyEntry] });
  assert.equal(migrated.action, 'replace-legacy-managed-block');
  assert.equal(migrated.locator.legacy_label, 'known-v2');
  assert.equal(migrated.locator.legacy_managed_sha256, legacyEntry.sha256);
  assert.equal(migrated.after, `User rule\n\n${block.open}\n${block.content}${block.close}\n`);

  assert.throws(() => planMarkdownBlock(current, next), /unknown managed block digest/);
  assert.throws(() => planMarkdownBlock(current, next, { legacyBlocks: [{ ...legacyEntry, sha256: sha256Text('other') }] }), /unknown managed block digest/);
  assert.throws(() => planMarkdownBlock(current, { ...next, clauseIds: [] }, { legacyBlocks: [legacyEntry] }), /semantic superset/);
  assert.throws(() => planMarkdownBlock(current, next, { legacyBlocks: [{ label: 'malformed', sha256: legacyEntry.sha256 }] }), /legacy digest entry/);
});

test('json planners adopt exact entries, preserve unrelated hook order, and fail closed on conflicts', () => {
  const owned = { type: 'command', command: 'node /home/dev/.taskmem/adapters/claude-session-start.sh', timeout: 10 };
  const locator = { path: ['hooks', 'SessionStart'], collection: 'array' };
  const current = '{\n  "hooks": {\n    "SessionStart": [{"command":"keep"}],\n    "Stop": [{"command":"leave"}]\n  }\n}\n';
  const first = planJsonEntry(current, locator, owned);
  assert.equal(first.action, 'append-managed-json-entry');
  assert.deepEqual(JSON.parse(first.after).hooks.SessionStart, [{ command: 'keep' }, owned]);
  assert.deepEqual(Object.keys(JSON.parse(first.after).hooks), ['SessionStart', 'Stop']);
  const second = planJsonEntry(first.after, locator, owned);
  assert.equal(second.action, 'adopt-managed-json-entry');
  assert.equal(second.after, first.after);
  assert.throws(() => planJsonEntry('{not json', locator, owned), /Invalid JSON/);
  assert.throws(() => planJsonEntry('{"hooks":{"SessionStart":[{"type":"command","command":"different taskmem command"}]}}', locator, owned), /managed JSON entry differs/);
  const reordered = planJsonEntry('{"hooks":{"SessionStart":[{"timeout":10,"command":"node /home/dev/.taskmem/adapters/claude-session-start.sh","type":"command"}]}}', locator, owned);
  assert.equal(reordered.action, 'adopt-managed-json-entry');
  assert.throws(() => planJsonEntry('{"hooks":{"SessionStart":[]}}', { path: ['hooks', 'SessionStart', 'lost'], collection: 'array' }, owned), /parent is not an object/);
});

test('exact existing JSON array and object entries adopt with canonical managed hashes', () => {
  const owned = { type: 'command', command: 'node taskmem', timeout: 10 };
  const arrayPlan = planJsonEntry('{"hooks":{"SessionStart":[{"timeout":10,"command":"node taskmem","type":"command"}]}}', { path: ['hooks', 'SessionStart'], collection: 'array' }, owned);
  assert.equal(arrayPlan.action, 'adopt-managed-json-entry');
  assert.equal(verifyManagedRegion(arrayPlan.after, arrayPlan, safeTarget(arrayPlan.after)).verified, true);
  const objectPlan = planJsonEntry('{"taskmem":{"timeout":10,"command":"node taskmem","type":"command"}}', { path: ['taskmem'] }, owned);
  assert.equal(objectPlan.action, 'adopt-managed-json-entry');
  assert.equal(verifyManagedRegion(objectPlan.after, objectPlan, safeTarget(objectPlan.after)).verified, true);
});

test('nested JSON planning owns only the exact handler within one matcher group', () => {
  const owned = { type: 'command', command: 'node taskmem', timeout: 10 };
  const locator = { path: ['hooks', 'SessionStart'], match: { matcher: '' }, nestedPath: ['hooks'] };
  const before = '{"hooks":{"SessionStart":[{"matcher":"startup","hooks":[{"command":"keep-startup"}]},{"matcher":"","hooks":[{"command":"keep"}]}]}}';
  const plan = planJsonNestedArrayEntry(before, locator, owned);
  const after = JSON.parse(plan.after);
  assert.deepEqual(after.hooks.SessionStart[0], { matcher: 'startup', hooks: [{ command: 'keep-startup' }] });
  assert.deepEqual(after.hooks.SessionStart[1].hooks, [{ command: 'keep' }, owned]);
  assert.equal(verifyManagedRegion(plan.after, plan, safeTarget(plan.after)).verified, true);
  assert.deepEqual(JSON.parse(removeManagedRegion(plan.after, plan, safeTarget(plan.after)).after).hooks.SessionStart[1].hooks, [{ command: 'keep' }]);
  assert.throws(() => planJsonNestedArrayEntry('{"hooks":{"SessionStart":[{"matcher":"","hooks":[]},{"matcher":"","hooks":[]}]}}', locator, owned), /ambiguous/);
});

test('adopted nested JSON uses the same byte-preserving remover for its uninstall outcome', () => {
  const owned = { type: 'command', command: 'node taskmem', timeout: 10 };
  const locator = { path: ['hooks', 'SessionStart'], match: { matcher: '' }, nestedPath: ['hooks'] };
  const current = '{\n  "hooks" : {\n    "SessionStart" : [\n      {\n        "matcher" : "",\n        "hooks" : [\n          {"command":"keep"},\n          { "timeout": 10, "command": "node taskmem", "type": "command" }\n        ]\n      }\n    ]\n  },\n  "unrelated" :  true\n}\n';
  const expected = '{\n  "hooks" : {\n    "SessionStart" : [\n      {\n        "matcher" : "",\n        "hooks" : [\n          {"command":"keep"}\n        ]\n      }\n    ]\n  },\n  "unrelated" :  true\n}\n';
  const plan = planJsonNestedArrayEntry(current, locator, owned);
  assert.equal(plan.action, 'adopt-managed-json-entry');
  const removal = removeManagedRegion(plan.after, plan, safeTarget(plan.after));
  assert.equal(removal.after_sha256, plan.uninstall_sha256);
  assert.equal(removal.after, expected);
});

test('nested JSON restore-empty undo is accepted only when canonical replay recreates the installed bytes', () => {
  const owned = { type: 'command', command: 'node taskmem', timeout: 10 };
  const locator = { path: ['hooks', 'SessionStart'], match: { matcher: '' }, nestedPath: ['hooks'] };
  const empty = planJsonNestedArrayEntry('', locator, owned);
  assert.equal(removeManagedRegion(empty.after, empty, safeTarget(empty.after)).after, '');

  const user = planJsonNestedArrayEntry('{"user":true}', locator, owned);
  const tampered = structuredClone(user);
  tampered.locator.undo = { kind: 'restore-empty-document' };
  tampered.uninstall_sha256 = sha256Text('');
  assert.throws(() => removeManagedRegion(user.after, tampered, safeTarget(user.after)), /replay|undo/i);
});

test('json planning supports empty files and missing object paths but rejects duplicate keys and prototype paths', () => {
  const owned = { type: 'command', command: 'node taskmem', timeout: 10 };
  const locator = { path: ['hooks', 'SessionStart'], collection: 'array' };
  assert.deepEqual(JSON.parse(planJsonEntry('', locator, owned).after), { hooks: { SessionStart: [owned] } });
  assert.deepEqual(JSON.parse(planJsonEntry('{"unrelated":true}', locator, owned).after), { unrelated: true, hooks: { SessionStart: [owned] } });
  assert.throws(() => planJsonEntry('{"hooks":{},"hooks":{}}', locator, owned), /duplicate JSON key/);
  delete Object.prototype.taskmemPolluted;
  assert.throws(() => planJsonEntry('{}', { path: ['__proto__', 'taskmemPolluted'], collection: 'array' }, owned), /forbidden/);
  assert.equal(Object.prototype.taskmemPolluted, undefined);
  assert.throws(() => planJsonEntry('{}', { path: ['constructor', 'prototype'], collection: 'array' }, owned), /forbidden/);
});

test('whitespace-only JSON is malformed rather than an absent file', () => {
  const owned = { type: 'command', command: 'node taskmem', timeout: 10 };
  const locator = { path: ['hooks', 'SessionStart'], collection: 'array' };
  assert.equal(planJsonEntry('', locator, owned).action, 'append-managed-json-entry');
  assert.throws(() => planJsonEntry(' \n\t', locator, owned), /Invalid JSON/);
});

test('nested JSON insertion records enough provenance to remove TaskMem-created parents byte-for-byte', () => {
  const owned = { type: 'command', command: 'node taskmem', timeout: 10 };
  const locator = { path: ['hooks', 'SessionStart'], collection: 'array' };
  const before = '{\n  "unrelated": true\n}\n';
  const plan = planJsonEntry(before, locator, owned);
  assert.equal(verifyManagedRegion(plan.after, plan, safeTarget(plan.after)).verified, true);
  assert.equal(removeManagedRegion(plan.after, plan, safeTarget(plan.after)).after, before);
});

test('verification and removal bind exact hashes, structure, and safe target metadata', () => {
  const plan = planMarkdownBlock('User rule\n', block);
  assert.equal(verifyManagedRegion(plan.after, plan, safeTarget(plan.after)).verified, true);
  assert.throws(() => verifyManagedRegion(plan.after, plan), /metadata is required/);
  assert.throws(() => verifyManagedRegion(plan.after, plan, { exists: true, type: 'file' }), /metadata is incomplete/);
  assert.throws(() => verifyManagedRegion(`${plan.after}drift\n`, plan, safeTarget(`${plan.after}drift\n`)), /after hash differs/);
  assert.throws(() => verifyManagedRegion(plan.after, { ...plan, managed_sha256: sha256Text('wrong') }, safeTarget(plan.after)), /managed hash differs/);
  assert.throws(() => verifyManagedRegion(plan.after, plan, { ...safeTarget(plan.after), type: 'symlink' }), /symbolic link/);
  assert.throws(() => verifyManagedRegion(plan.after, plan, { ...safeTarget(plan.after), type: 'socket' }), /regular file/);
  assert.throws(() => verifyManagedRegion(plan.after, plan, { ...safeTarget(plan.after), sha256: sha256Text('drift') }), /metadata hash/);
  const removed = removeManagedRegion(plan.after, plan, safeTarget(plan.after));
  assert.equal(removed.action, 'remove-managed-block');
  assert.equal(removed.after, 'User rule\n');
  assert.equal(removed.before_sha256, plan.after_sha256);
  assert.throws(() => removeManagedRegion(`${plan.after}drift`, plan, safeTarget(`${plan.after}drift`)), /after hash differs/);
});

test('complete absent target metadata is valid only as before-phase evidence', () => {
  const plan = planMarkdownBlock('', block);
  const absent = { exists: false, type: 'absent', mode: null, owner: null, sha256: null };
  assert.deepEqual(verifyManagedRegion('', plan, absent), { verified: true, phase: 'before', sha256: sha256Text('') });
  assert.throws(() => verifyManagedRegion('', plan, { ...absent, sha256: '' }), /metadata is incomplete/);
  assert.throws(() => verifyManagedRegion(plan.after, plan, absent), /existing regular target/);
  assert.throws(() => verifyManagedRegion('not an absent target', plan, absent), /before phase/);
});

test('markdown verification binds the locator managed hash independently of top-level hashes', () => {
  const plan = planMarkdownBlock('User rule\n', block);
  const tampered = { ...plan, locator: { ...plan.locator, managed_sha256: sha256Text('tampered') } };
  assert.throws(() => verifyManagedRegion(plan.after, tampered, safeTarget(plan.after)), /locator managed hash/);
});

test('json plans verify and remove with canonical hashes while restoring unrelated formatting exactly', () => {
  const owned = { type: 'command', command: 'node taskmem', timeout: 10 };
  const locator = { path: ['hooks', 'SessionStart'], collection: 'array' };
  const before = '{\r\n  "hooks": {\r\n    "SessionStart": [ { "command": "keep" } ]\r\n  }\r\n}';
  const plan = planJsonEntry(before, locator, owned);
  assert.equal(verifyManagedRegion(plan.after, plan, safeTarget(plan.after)).verified, true);
  const removed = removeManagedRegion(plan.after, plan, safeTarget(plan.after));
  assert.equal(removed.after, before);
});

test('durable plan projection excludes complete user before and after text', () => {
  const plan = planMarkdownBlock('private user text\n', block);
  const durable = durableManagedPlan(plan);
  assert.deepEqual(Object.keys(durable).sort(), ['action', 'after_sha256', 'before_sha256', 'locator', 'managed_sha256', 'uninstall_sha256']);
  assert.match(durable.uninstall_sha256, /^[a-f0-9]{64}$/);
  assert.equal(JSON.stringify(durable).includes('private user text'), false);
  assert.equal(JSON.stringify(durable).includes(plan.after), false);
});
