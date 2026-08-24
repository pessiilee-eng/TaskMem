import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { javascriptSyntaxTimeoutMs } from '../scripts/check-runtime-policy.mjs';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const checker = join(root, 'scripts', 'check-runtime-policy.mjs');
const networkVerifier = join(root, 'scripts', 'verify-runtime-network.mjs');

function fixture(files) {
  const temporary = mkdtempSync(join(tmpdir(), 'taskmem-runtime-policy-'));
  const packageRoot = join(temporary, 'package');
  for (const [name, content] of Object.entries(files)) {
    const path = join(packageRoot, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
  }
  const tarball = join(temporary, 'fixture.tgz');
  const packed = spawnSync('tar', ['-czf', tarball, '-C', temporary, 'package'], { encoding: 'utf8' });
  assert.equal(packed.status, 0, packed.stderr || packed.stdout);
  return { temporary, tarball };
}

test('runtime network classifier allows AF_UNIX and rejects AF_INET families', async () => {
  const { classifyStrace } = await import('../scripts/verify-runtime-network.mjs');
  assert.deepEqual(classifyStrace('socket(AF_UNIX, SOCK_STREAM, 0) = 3\n'), { ok: true, violations: [] });
  for (const family of ['AF_INET', 'AF_INET6']) {
    const result = classifyStrace(`socket(${family}, SOCK_STREAM, IPPROTO_IP) = 3\n`);
    assert.equal(result.ok, false);
    assert.equal(result.violations.length, 1);
    assert.match(result.violations[0], new RegExp(family));
  }
});

test('runtime network verifier emits one structured Linux-only skip on macOS', () => {
  if (process.platform !== 'darwin') return;
  const result = spawnSync(process.execPath, [networkVerifier, '/tmp/not-acquired-by-verifier.tgz'], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.deepEqual(JSON.parse(result.stdout), {
    kind: 'taskmem.runtime-network-verification',
    ok: true,
    skipped: true,
    platform: 'darwin',
    reason: 'linux-only',
    evidence: 'deferred-to-task-10-ci',
  });
});

function run(tarball, options = {}) {
  return spawnSync(process.execPath, [checker, tarball], { encoding: 'utf8', ...options });
}

test('runtime policy accepts offline runtime code and emits one JSON result', () => {
  const fx = fixture({
    'package.json': '{"name":"fixture"}\n',
    'bin/cli.mjs': "import { readFileSync } from 'node:fs';\nreadFileSync('local');\n",
    'lib/value.mjs': "export const controlCharacters = /[\\u0000-\\u001f\\u007f]/u;\nexport const message = 'c\"ur\"led normally';\nexport const groupedMessage = (/* before */'cu'/* after */) + (/* before */'rled normally'/* after */);\nexport const upperMessage = 'CURLed normally';\nexport const rootMarker = '$';\nexport const value = 1;\n",
    'adapters/session.sh': '#!/bin/sh\nlabel=c"ur"led\nupper_label=CURLed\nexec /usr/bin/env node "${0%.sh}.mjs"\n',
    'adapters/stop.sh': '#!/bin/sh\nexec /usr/bin/env node "${0%.sh}.mjs"\n',
  });
  try {
    const result = run(fx.tarball);
    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.deepEqual(JSON.parse(result.stdout), {
      kind: 'taskmem.runtime-policy', ok: true, tarball: fx.tarball,
      scanned_files: 4, violations: [],
    });
  } finally { rmSync(fx.temporary, { recursive: true, force: true }); }
});

test('runtime policy bounds token-gap scanning across large parenthesized whitespace', () => {
  const fx = fixture({
    'package.json': '{"name":"fixture","type":"module"}\n',
    'lib/value.mjs': `export const value = (\n${' '.repeat(20_000)}1\n);\n`,
  });
  try {
    // The parent must leave enough overhead for the checker to return a structured result.
    const result = run(fx.tarball, { timeout: javascriptSyntaxTimeoutMs + 3_000 });
    assert.notEqual(result.error?.code, 'ETIMEDOUT');
    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.equal(JSON.parse(result.stdout).ok, true);
  } finally { rmSync(fx.temporary, { recursive: true, force: true }); }
});

const controlHeaderRejectFixtures = [
  ['if-header regex odd backtick before fixed template', "if ((ready && check(value))) /stray`/.test(value);\nexecSync(`cu${\"rl\"} --fail https://example.invalid`);\n"],
  ['while-header regex even backticks before multiline fixed template', "while ((ready)) /stray``/.test(value);\nexecSync(`\nwg${'et'} --quiet https://example.invalid`);\n"],
  ['for-header regex odd backtick before fixed template', "for (; (ready && check(value)); ) /stray`/.test(value);\nexecSync(`n${\"c\"} -vz example.invalid 443`);\n"],
  ['with-header regex even backticks before multiline fixed template', "with ((context)) /stray``/.test(value);\nexecSync(`\ns${'sh'} -T git@example.invalid`);\n"],
  ['switch-block regex odd backtick before fixed template', "switch ((value)) { case 1: /stray`/.test(value); break; default: break; }\nexecSync(`s${\"cp\"} file git@example.invalid:/tmp/file`);\n"],
  ['catch-block regex even backticks before multiline fixed template', "try { work(); } catch (error) { /stray``/.test(value); }\nexecSync(`\nso${'cat'} TCP:example.invalid:443 STDIO`);\n"],
];

const controlHeaderPseudoTemplateFixtures = [
  ['JavaScript if-header regex pseudo template', "if ((ready && check(value))) /`curl --version`/.test(value);\n"],
  ['JavaScript while-header regex pseudo template', "while ((ready)) /`wget --version`/.test(value);\n"],
  ['JavaScript switch-block regex pseudo template', "switch (value) { case 1: /`curl --version`/.test(value); break; default: break; }\n"],
  ['JavaScript catch-block regex pseudo template', "try { work(); } catch (error) { /`wget --version`/.test(value); }\n"],
];

const exportDefaultRegexRejectFixture = "export default /stray`/;\nexecSync(`cu${\"rl\"} --fail https://example.invalid`);\n";
const exportDefaultRegexPseudoTemplateFixture = "export default /`curl --version`/;\n";
const classExtendsRegexRejectFixture = "const execSync = value => value;\nRegExp.prototype.Base = class {};\nclass Value extends /stray`/.Base {}\nexecSync(`cu${\"rl\"} --fail https://example.invalid`);\n";
const classExtendsRegexPseudoTemplateFixture = "RegExp.prototype.Base = class {};\nclass Value extends /`curl --version`/.Base {}\nnew Value();\n";
const blockCloseRejectFixtures = [
  ['if block-close regex before fixed template', "const execSync = value => value;\nif (false) {} /stray`/.test('');\nexecSync(`cu${\"rl\"} --fail https://example.invalid`);\n"],
  ['bare block-close regex before fixed template', "const execSync = value => value;\n{} /stray`/.test('');\nexecSync(`wg${\"et\"} --quiet https://example.invalid`);\n"],
  ['function declaration-close regex before fixed template', "const execSync = value => value;\nfunction work() {} /stray`/.test('');\nexecSync(`n${\"c\"} -vz example.invalid 443`);\n"],
  ['class declaration-close regex before fixed template', "const execSync = value => value;\nclass Value {} /stray`/.test('');\nexecSync(`s${\"sh\"} -T git@example.invalid`);\n"],
  ['arrow block ASI regex before fixed template', "const execSync = value => value;\nconst work = () => {}\n/stray`/.test('');\nexecSync(`s${\"cp\"} file git@example.invalid:/tmp/file`);\n"],
];

for (const [label, source] of [...controlHeaderRejectFixtures, ...controlHeaderPseudoTemplateFixtures, ...blockCloseRejectFixtures]) {
  test(`Node 24 parses ${label}`, () => {
    const result = spawnSync(process.execPath, ['--check', '-'], { input: source, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr || result.stdout);
  });
}

for (const [label, source] of [
  ['export default regex before fixed template', exportDefaultRegexRejectFixture],
  ['export default regex pseudo template', exportDefaultRegexPseudoTemplateFixture],
]) {
  test(`Node 24 parses ${label}`, () => {
    const result = spawnSync(process.execPath, ['--check', '--input-type=module', '-'], { input: source, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr || result.stdout);
  });
}

for (const [label, source] of [
  ['class extends regex before fixed template', classExtendsRegexRejectFixture],
  ['class extends regex pseudo template', classExtendsRegexPseudoTemplateFixture],
]) {
  test(`Node 24 executes ${label}`, () => {
    const result = spawnSync(process.execPath, ['--input-type=module', '-'], { input: source, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr || result.stdout);
  });
}

test('runtime policy rejects fixed template after export default regex backtick', () => {
  const fx = fixture({ 'package.json': '{}\n', 'lib/bad.mjs': exportDefaultRegexRejectFixture });
  try {
    const result = run(fx.tarball);
    assert.notEqual(result.status, 0, result.stdout);
    const parsed = JSON.parse(result.stdout);
    assert.equal(parsed.ok, false);
    assert.equal(parsed.violations.some(item => item.rule === 'network-command'), true);
  } finally { rmSync(fx.temporary, { recursive: true, force: true }); }
});

test('runtime policy rejects fixed template after class extends regex backtick', () => {
  const fx = fixture({ 'package.json': '{}\n', 'lib/bad.mjs': classExtendsRegexRejectFixture });
  try {
    const result = run(fx.tarball);
    assert.notEqual(result.status, 0, result.stdout);
    const parsed = JSON.parse(result.stdout);
    assert.equal(parsed.ok, false);
    assert.equal(parsed.violations.some(item => item.rule === 'network-command'), true);
  } finally { rmSync(fx.temporary, { recursive: true, force: true }); }
});

for (const [label, source] of blockCloseRejectFixtures) {
  test(`runtime policy rejects ${label}`, () => {
    const fx = fixture({ 'package.json': '{}\n', 'lib/bad.cjs': source });
    try {
      const result = run(fx.tarball);
      assert.notEqual(result.status, 0, result.stdout);
      const parsed = JSON.parse(result.stdout);
      assert.equal(parsed.ok, false);
      assert.equal(parsed.violations.some(item => item.rule === 'network-command'), true);
    } finally { rmSync(fx.temporary, { recursive: true, force: true }); }
  });
}

for (const [label, packageJson, path, source] of [
  ['invalid module syntax', '{"type":"module"}\n', 'lib/bad.mjs', 'const = 1;\n'],
  ['invalid CommonJS syntax', '{"type":"commonjs"}\n', 'lib/bad.cjs', 'const = 1;\n'],
  ['invalid root-type JavaScript syntax', '{"type":"module"}\n', 'lib/bad.js', 'const = 1;\n'],
]) {
  test(`runtime policy reports stable syntax violation for ${label}`, () => {
    const fx = fixture({ 'package.json': packageJson, [path]: source });
    try {
      const result = run(fx.tarball);
      assert.notEqual(result.status, 0, result.stdout);
      assert.deepEqual(JSON.parse(result.stdout).violations, [
        { path: `package/${path}`, rule: 'javascript-syntax', match: 'invalid' },
      ]);
    } finally { rmSync(fx.temporary, { recursive: true, force: true }); }
  });
}

test('runtime policy clears NODE_OPTIONS for its bounded syntax check', async () => {
  const fx = fixture({ 'package.json': '{}\n', 'lib/bad.cjs': 'const = 1;\n' });
  const previous = process.env.NODE_OPTIONS;
  try {
    process.env.NODE_OPTIONS = '--require=/definitely/missing/taskmem-syntax-hook.cjs';
    const { checkRuntimePolicy } = await import('../scripts/check-runtime-policy.mjs');
    assert.deepEqual(checkRuntimePolicy(fx.tarball).violations, [
      { path: 'package/lib/bad.cjs', rule: 'javascript-syntax', match: 'invalid' },
    ]);
  } finally {
    if (previous === undefined) delete process.env.NODE_OPTIONS;
    else process.env.NODE_OPTIONS = previous;
    rmSync(fx.temporary, { recursive: true, force: true });
  }
});

test('runtime policy syntax check never executes packed JavaScript', () => {
  const fx = fixture({ 'package.json': '{"type":"module"}\n', 'lib/value.js': 'process.exit(77);\n' });
  try {
    const result = run(fx.tarball);
    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.deepEqual(JSON.parse(result.stdout).violations, []);
  } finally { rmSync(fx.temporary, { recursive: true, force: true }); }
});

test('runtime policy applies the packed root JavaScript module goal', () => {
  const fx = fixture({ 'package.json': '{"type":"module"}\n', 'lib/bad.js': 'with ({}) {}\n' });
  try {
    const result = run(fx.tarball);
    assert.notEqual(result.status, 0, result.stdout);
    assert.deepEqual(JSON.parse(result.stdout).violations, [
      { path: 'package/lib/bad.js', rule: 'javascript-syntax', match: 'invalid' },
    ]);
  } finally { rmSync(fx.temporary, { recursive: true, force: true }); }
});

test('runtime policy fails closed for an unknown packed root JavaScript goal', () => {
  const fx = fixture({ 'package.json': '{"type":"future"}\n', 'lib/value.js': 'const value = 1;\n' });
  try {
    const result = run(fx.tarball);
    assert.notEqual(result.status, 0, result.stdout);
    assert.deepEqual(JSON.parse(result.stdout).violations, [
      { path: 'package/lib/value.js', rule: 'javascript-analysis', match: 'unknown-goal' },
    ]);
  } finally { rmSync(fx.temporary, { recursive: true, force: true }); }
});

test('runtime policy fails closed when the deterministic candidate budget is exhausted', () => {
  const fx = fixture({ 'package.json': '{}\n', 'lib/large.cjs': `const values = [${'``,'.repeat(43_000)}];\n` });
  try {
    const started = Date.now();
    const result = run(fx.tarball);
    assert.notEqual(result.status, 0, result.stdout);
    assert.deepEqual(JSON.parse(result.stdout).violations, [
      { path: 'package/lib/large.cjs', rule: 'javascript-analysis', match: 'budget-exhausted' },
    ]);
    assert.equal(Date.now() - started < 5_000, true);
  } finally { rmSync(fx.temporary, { recursive: true, force: true }); }
});

for (const [label, source] of [
  ['node-prefixed import', "import 'node:https';\n"],
  ['bare import', "import net from 'net';\n"],
  ['dynamic import', "await import('node:dns/promises');\n"],
  ['require', "require('http2');\n"],
  ['network global', "globalThis['fetch']('https://example.invalid');\n"],
  ['constructed network global', "globalThis['Web' + 'Socket'];\n"],
  ['child command literal', "spawnSync('/usr/bin/env', ['curl', 'example.invalid']);\n"],
  ['variable-composed dynamic import', "const prefix = 'node:'; const family = 'net'; await import(prefix + family);\n"],
  ['variable-composed dynamic require', "const prefix = 'node:'; const family = 'dns'; require(prefix + family);\n"],
  ['createRequire alias loader', "import { createRequire } from 'node:module';\nconst load = createRequire(import.meta.url);\nload('node:net');\n"],
  ['later require alias assignment', "let load;\nload = require;\nload('node:net');\n"],
  ['process getBuiltinModule alias', "const load = process.getBuiltinModule;\nload('node:net');\n"],
  ['module require bind', "const load = module.require.bind(module);\nload('node:net');\n"],
  ['destructured module require', "const { require: load } = module;\nload('node:net');\n"],
  ['require passed as an argument', "acceptLoader(require);\n"],
  ['computed process builtin loader', "const left = 'getBuiltin'; const right = 'Module';\nprocess[left + right]('node:net');\n"],
  ['process binding', "process.binding('tcp_wrap');\n"],
  ['process linked binding', "process._linkedBinding('tcp_wrap');\n"],
  ['Module internal load', "Module._load('node:net');\n"],
  ['module constructor load', "module.constructor._load('node:net');\n"],
  ['eval code generation', "eval(source);\n"],
  ['Function code generation', "const Build = Function;\nBuild(source);\n"],
  ['computed process access', "process[key];\n"],
  ['computed module access', "module[key];\n"],
  ['computed globalThis access', "globalThis[key];\n"],
  ['Unicode-escaped network identifier', "globalThis.f\\u0065tch('https://example.invalid');\n"],
  ['Unicode-escaped network property', "globalTh\\u0069s['f\\u0065tch']('https://example.invalid');\n"],
  ['braced Unicode-escaped network property', "globalTh\\u{69}s['f\\u{65}tch']('https://example.invalid');\n"],
  ['hex-escaped network property', "globalTh\\u0069s['f\\x65tch']('https://example.invalid');\n"],
  ['Unicode-escaped require identifier', "r\\u0065quire('node:net');\n"],
  ['Unicode-escaped builtin loader property', "process.g\\u0065tBuiltinModule('node:net');\n"],
]) {
  test(`runtime policy rejects ${label}`, () => {
    const fx = fixture({ 'package.json': '{}\n', 'lib/bad.mjs': source });
    try {
      const result = run(fx.tarball);
      assert.notEqual(result.status, 0, result.stdout);
      const parsed = JSON.parse(result.stdout);
      assert.equal(parsed.ok, false);
      assert.equal(parsed.violations.length > 0, true);
    } finally { rmSync(fx.temporary, { recursive: true, force: true }); }
  });
}

for (const [family, spelling, args] of [
  ['curl', 'CURL', '--fail https://example.invalid'],
  ['wget', 'WgEt', '--quiet https://example.invalid'],
  ['nc', 'NC', '-vz example.invalid 443'],
  ['ssh', 'SsH', '-T git@example.invalid'],
  ['scp', 'ScP', 'file git@example.invalid:/tmp/file'],
  ['socat', 'SoCaT', 'TCP:example.invalid:443 STDIO'],
]) {
  for (const [surface, path, source] of [
    ['shell bare', 'adapters/bad.sh', `#!/bin/sh\n${spelling} ${args}\n`],
    ['shell absolute', 'adapters/bad.sh', `#!/bin/sh\n/usr/bin/${spelling} ${args}\n`],
    ['JavaScript bare', 'lib/bad.mjs', `exec('${spelling} ${args}');\n`],
    ['JavaScript absolute', 'lib/bad.mjs', `exec('/usr/bin/${spelling} ${args}');\n`],
  ]) {
    test(`runtime policy rejects ${surface} ASCII case variant for ${family}`, () => {
      const fx = fixture({ 'package.json': '{}\n', [path]: source });
      try {
        const result = run(fx.tarball);
        assert.notEqual(result.status, 0, result.stdout);
        const parsed = JSON.parse(result.stdout);
        assert.equal(parsed.ok, false);
        assert.equal(parsed.violations.some(item => item.rule === 'network-command'), true);
      } finally { rmSync(fx.temporary, { recursive: true, force: true }); }
    });
  }
}

for (const [label, source, rule, matchPrefix] of [
  ['static import block-comment token gap', "import/* gap */'node:https';\n", 'network-module', 'import'],
  ['static import line-comment token gap', "import// gap\n'node:https';\n", 'network-module', 'import'],
  ['static from block-comment token gap', "import value from/* gap */'net';\n", 'network-module', 'from'],
  ['static from line-comment token gap', "import value from// gap\u2028'net';\n", 'network-module', 'from'],
  ['dynamic import literal block-comment token gap', "await import/* gap */(/* gap */'node:dns/promises');\n", 'network-module', 'import'],
  ['dynamic import literal line-comment token gap', "await import// gap\r\n(// gap\r\n'node:dns/promises');\n", 'network-module', 'import'],
  ['dynamic import construction block-comment token gap', "const prefix = 'node:'; const family = 'net'; await import/* gap */(/* gap */prefix + family);\n", 'dynamic-module-construction', 'import'],
  ['dynamic import construction line-comment token gap', "const prefix = 'node:'; const family = 'net'; await import// gap\r(// gap\rprefix + family);\n", 'dynamic-module-construction', 'import'],
  ['require literal block-comment token gap', "require/* gap */(/* gap */'http2');\n", 'network-module', 'require'],
  ['require literal line-comment token gap', "require// gap\n(// gap\n'http2');\n", 'network-module', 'require'],
  ['require construction block-comment token gap', "const prefix = 'node:'; const family = 'dns'; require/* gap */(/* gap */prefix + family);\n", 'dynamic-module-construction', 'require'],
  ['require construction line-comment token gap', "const prefix = 'node:'; const family = 'dns'; require// gap\u2029(// gap\u2029prefix + family);\n", 'dynamic-module-construction', 'require'],
  ['computed network global block-comment token gap', "globalThis/* gap */[/* gap */'fetch'/* gap */]('https://example.invalid');\n", 'network-global', 'globalThis'],
  ['computed network global line-comment token gap', "globalThis// gap\u2028[// gap\u2028'EventSource'// gap\u2028];\n", 'network-global', 'globalThis'],
  ['computed capability block-comment token gap', "process/* gap */[/* gap */key/* gap */];\n", 'computed-capability-access', 'process'],
  ['computed capability line-comment token gap', "module// gap\u2029[// gap\u2029key// gap\u2029];\n", 'computed-capability-access', 'module'],
  ['process loader block-comment token gap', "process/* gap */./* gap */getBuiltinModule('node:net');\n", 'builtin-module-loader', 'process'],
  ['process loader line-comment token gap', "process// gap\n.// gap\ngetBuiltinModule('node:net');\n", 'builtin-module-loader', 'process'],
  ['process binding block-comment token gap', "process/* gap */./* gap */binding('tcp_wrap');\n", 'node-internal-binding', 'process'],
  ['process binding line-comment token gap', "process// gap\r.// gap\rbinding('tcp_wrap');\n", 'node-internal-binding', 'process'],
  ['Module loader block-comment token gap', "Module/* gap */./* gap */_load('node:net');\n", 'node-module-loader', 'Module'],
  ['module loader line-comment token gap', "module// gap\n.// gap\nrequire('node:net');\n", 'node-module-loader', 'module'],
  ['constructor block-comment token gap', "value./* gap */constructor;\n", 'runtime-code-generation', '.'],
  ['constructor line-comment token gap', "value.// gap\r\nconstructor;\n", 'runtime-code-generation', '.'],
]) {
  test(`runtime policy rejects ${label}`, () => {
    const fx = fixture({ 'package.json': '{}\n', 'lib/bad.mjs': source });
    try {
      const result = run(fx.tarball);
      assert.notEqual(result.status, 0, result.stdout);
      const parsed = JSON.parse(result.stdout);
      assert.equal(parsed.ok, false);
      assert.equal(parsed.violations.some(item => item.rule === rule && item.match.startsWith(matchPrefix)), true);
    } finally { rmSync(fx.temporary, { recursive: true, force: true }); }
  });
}

for (const [label, source, rule, matchNeedle] of [
  ['process optional builtin member', "process?.getBuiltinModule('node:net');\n", 'builtin-module-loader', '?.'],
  ['process optional binding member with block-comment gaps', "process/* before */?./* after */binding('tcp_wrap');\n", 'node-internal-binding', '?.'],
  ['process optional linked binding member with line-comment gaps', "process// before\n?.// after\n_linkedBinding('tcp_wrap');\n", 'node-internal-binding', '?.'],
  ['Module optional loader member with block-comment gaps', "Module/* before */?./* after */_load('node:net');\n", 'node-module-loader', '?.'],
  ['module optional loader member with line-comment gaps', "module// before\n?.// after\nrequire('node:net');\n", 'node-module-loader', '?.'],
  ['optional constructor member with line-comment gaps', "value// before\n?.// after\nconstructor;\n", 'runtime-code-generation', '?.'],
  ['process optional computed member', "process?.[key];\n", 'computed-capability-access', '?.['],
  ['module optional computed member with block-comment gap before operator', "module/* before */?. [/* key */key];\n", 'computed-capability-access', '?.'],
  ['globalThis optional computed member with line-comment gaps', "globalThis// before\n?.// after\n[// key\nkey];\n", 'computed-capability-access', '?.'],
  ['optional computed network global with block-comment gap after operator', "globalThis?./* after */[/* key */'fetch']('https://example.invalid');\n", 'network-global', '?.'],
]) {
  test(`runtime policy rejects ${label}`, () => {
    const fx = fixture({ 'package.json': '{}\n', 'lib/bad.mjs': source });
    try {
      const result = run(fx.tarball);
      assert.notEqual(result.status, 0, result.stdout);
      const parsed = JSON.parse(result.stdout);
      assert.equal(parsed.ok, false);
      assert.equal(parsed.violations.some(item => item.rule === rule && item.match.includes(matchNeedle)), true);
    } finally { rmSync(fx.temporary, { recursive: true, force: true }); }
  });
}

for (const [label, source, matchNeedle] of [
  ['capital Module computed member with block-comment gaps', "Module/* before */[/* key */key];\n", '['],
  ['capital Module optional computed member with line-comment gaps', "Module// before\n?.// after\n[// key\nkey];\n", '?.'],
]) {
  test(`runtime policy rejects ${label}`, () => {
    const fx = fixture({ 'package.json': '{}\n', 'lib/bad.mjs': source });
    try {
      const result = run(fx.tarball);
      assert.notEqual(result.status, 0, result.stdout);
      const parsed = JSON.parse(result.stdout);
      assert.equal(parsed.ok, false);
      assert.equal(parsed.violations.some(item => item.rule === 'computed-capability-access' && item.match.includes(matchNeedle)), true);
    } finally { rmSync(fx.temporary, { recursive: true, force: true }); }
  });
}

for (const [label, source, rule, matchNeedle] of [
  ['parenthesized process direct member with block-comment gaps', "(/* before */process/* after */)/* member */./* property */binding('tcp_wrap');\n", 'node-internal-binding', 'process'],
  ['nested-parenthesized process optional direct member with line-comment gaps', "(// outer\n(// inner\nprocess// inner\n)// outer\n)// member\n?.// property\n_linkedBinding('tcp_wrap');\n", 'node-internal-binding', 'process'],
  ['parenthesized Module direct member with block-comment gaps', "(/* before */Module/* after */)/* member */./* property */_load('node:net');\n", 'node-module-loader', 'Module'],
  ['nested-parenthesized Module optional direct member with line-comment gaps', "(// outer\n(// inner\nModule// inner\n)// outer\n)// member\n?.// property\n_load('node:net');\n", 'node-module-loader', 'Module'],
  ['parenthesized module direct member with line-comment gaps', "(// before\nmodule// after\n)// member\n.// property\nrequire('node:net');\n", 'node-module-loader', 'module'],
  ['nested-parenthesized module optional direct member with block-comment gaps', "(/* outer */(/* inner */module/* inner */)/* outer */)/* member */?./* property */require('node:net');\n", 'node-module-loader', 'module'],
  ['parenthesized process computed member with block-comment gaps', "(/* before */process/* after */)/* member */[/* key */key];\n", 'computed-capability-access', 'process'],
  ['nested-parenthesized process optional computed member with line-comment gaps', "(// outer\n(// inner\nprocess// inner\n)// outer\n)// member\n?.// bracket\n[// key\nkey];\n", 'computed-capability-access', 'process'],
  ['nested-parenthesized Module computed member with block-comment gaps', "(/* outer */(/* inner */Module/* inner */)/* outer */)/* member */[/* key */key];\n", 'computed-capability-access', 'Module'],
  ['parenthesized Module optional computed member with line-comment gaps', "(// before\nModule// after\n)// member\n?.// bracket\n[// key\nkey];\n", 'computed-capability-access', 'Module'],
  ['parenthesized module computed member with block-comment gaps', "(/* before */module/* after */)/* member */[/* key */key];\n", 'computed-capability-access', 'module'],
  ['nested-parenthesized module optional computed member with line-comment gaps', "(// outer\n(// inner\nmodule// inner\n)// outer\n)// member\n?.// bracket\n[// key\nkey];\n", 'computed-capability-access', 'module'],
  ['nested-parenthesized globalThis computed member with block-comment gaps', "(/* outer */(/* inner */globalThis/* inner */)/* outer */)/* member */[/* key */key];\n", 'computed-capability-access', 'globalThis'],
  ['parenthesized globalThis optional computed member with line-comment gaps', "(// before\nglobalThis// after\n)// member\n?.// bracket\n[// key\nkey];\n", 'computed-capability-access', 'globalThis'],
]) {
  test(`runtime policy rejects ${label}`, () => {
    const fx = fixture({ 'package.json': '{}\n', 'lib/bad.mjs': source });
    try {
      const result = run(fx.tarball);
      assert.notEqual(result.status, 0, result.stdout);
      const parsed = JSON.parse(result.stdout);
      assert.equal(parsed.ok, false);
      assert.equal(parsed.violations.some(item => item.rule === rule && item.match.includes(matchNeedle)), true);
    } finally { rmSync(fx.temporary, { recursive: true, force: true }); }
  });
}

for (const [label, source] of [
  ['known receiver used as a call argument', "wrap(/* before */process/* after */).binding('tcp_wrap');\n"],
  ['known receiver used within a larger expression', "(/* before */enabled/* left */&&/* right */process/* after */).binding('tcp_wrap');\n"],
]) {
  test(`runtime policy accepts ${label}`, () => {
    const fx = fixture({ 'package.json': '{}\n', 'lib/value.mjs': source });
    try {
      const result = run(fx.tarball);
      assert.equal(result.status, 0, result.stderr || result.stdout);
      assert.equal(JSON.parse(result.stdout).ok, true);
    } finally { rmSync(fx.temporary, { recursive: true, force: true }); }
  });
}

for (const [label, source, rule, matchNeedle] of [
  ['return-prefixed grouped process receiver', "function value() { return/* prefix */(/* receiver */process/* receiver */)/* member */./* property */binding('tcp_wrap'); }\n", 'node-internal-binding', 'process'],
  ['throw-prefixed nested Module receiver', "throw/* prefix */(// outer\n(// inner\nModule// inner\n)// outer\n)// member\n?.// property\n_load('node:net');\n", 'node-module-loader', 'Module'],
  ['await-prefixed nested module receiver', "await/* prefix */(/* outer */(/* inner */module/* inner */)/* outer */)/* member */[/* key */key];\n", 'computed-capability-access', 'module'],
  ['yield-prefixed grouped globalThis receiver', "function* value() { yield// prefix\n(// receiver\nglobalThis// receiver\n)// member\n?.// bracket\n[// key\nkey]; }\n", 'computed-capability-access', 'globalThis'],
  ['void-prefixed nested process receiver', "void/* prefix */(/* outer */(/* inner */process/* inner */)/* outer */)/* member */./* property */binding('tcp_wrap');\n", 'node-internal-binding', 'process'],
  ['typeof-prefixed nested Module receiver', "typeof// prefix\n(// outer\n(// inner\nModule// inner\n)// outer\n)// member\n[// key\nkey];\n", 'computed-capability-access', 'Module'],
  ['delete-prefixed nested module receiver', "delete/* prefix */(/* outer */(/* inner */module/* inner */)/* outer */)/* member */?./* bracket */[/* key */key];\n", 'computed-capability-access', 'module'],
  ['new-prefixed nested process receiver', "new// prefix\n(// outer\n(// inner\nprocess// inner\n)// outer\n)// member\n.// property\nbinding('tcp_wrap');\n", 'node-internal-binding', 'process'],
]) {
  test(`runtime policy rejects ${label}`, () => {
    const fx = fixture({ 'package.json': '{}\n', 'lib/bad.mjs': source });
    try {
      const result = run(fx.tarball);
      assert.notEqual(result.status, 0, result.stdout);
      const parsed = JSON.parse(result.stdout);
      assert.equal(parsed.ok, false);
      assert.equal(parsed.violations.some(item => item.rule === rule && item.match.includes(matchNeedle)), true);
    } finally { rmSync(fx.temporary, { recursive: true, force: true }); }
  });
}

for (const [label, source] of [
  ['return-prefixed grouped deterministic command', "function value() { return/* prefix */(/* group */'cu'/* group */)/* plus */+/* right */'rl --fail https://example.invalid'; }\n"],
  ['throw-prefixed nested deterministic command', 'throw/* prefix */(// outer\n(// inner\n"wg"// inner\n)// outer\n)// plus\n+// right\n"et --quiet https://example.invalid";\n'],
  ['await-prefixed both-grouped deterministic command', "await/* prefix */(/* left */'n'/* left */)/* plus */+/* plus */(/* right */'c -vz example.invalid 443'/* right */);\n"],
  ['yield-prefixed nested deterministic command', "function* value() { yield// prefix\n(// outer\n(// inner\n's'// inner\n)// outer\n)// plus\n+// right\n'sh -T git@example.invalid'; }\n"],
  ['void-prefixed grouped deterministic command', "void/* prefix */(/* group */'s'/* group */)/* plus */+/* right */'cp file git@example.invalid:/tmp/file';\n"],
  ['typeof-prefixed grouped deterministic command', 'typeof// prefix\n(// group\n"so"// group\n)// plus\n+// right\n"cat TCP:example.invalid:443 STDIO";\n'],
]) {
  test(`runtime policy rejects ${label}`, () => {
    const fx = fixture({ 'package.json': '{}\n', 'lib/bad.mjs': source });
    try {
      const result = run(fx.tarball);
      assert.notEqual(result.status, 0, result.stdout);
      const parsed = JSON.parse(result.stdout);
      assert.equal(parsed.ok, false);
      assert.equal(parsed.violations.some(item => item.rule === 'network-command'), true);
    } finally { rmSync(fx.temporary, { recursive: true, force: true }); }
  });
}

for (const [label, source] of [
  ['identifier callee before grouped receiver', "wrap/* call */(/* receiver */process/* receiver */).binding('tcp_wrap');\n"],
  ['member callee before grouped receiver', "api.wrap// call\n(// receiver\nprocess// receiver\n).binding('tcp_wrap');\n"],
  ['optional-member callee before grouped receiver', "api?.wrap/* call */(/* receiver */process/* receiver */).binding('tcp_wrap');\n"],
  ['completed call before grouped receiver', "wrap()/* call */(/* receiver */process/* receiver */).binding('tcp_wrap');\n"],
  ['completed tag before grouped receiver', "tag`value`/* call */(/* receiver */process/* receiver */).binding('tcp_wrap');\n"],
  ['keyword-named property before grouped receiver', "api.return/* call */(/* receiver */process/* receiver */).binding('tcp_wrap');\n"],
  ['identifier callee before grouped deterministic literal', "wrap/* call */(/* group */'cu'/* group */)/* plus */+/* right */'rl --fail https://example.invalid';\n"],
  ['keyword-named property before grouped deterministic literal', "api.return// call\n(// group\n'wg'// group\n)// plus\n+// right\n'et --quiet https://example.invalid';\n"],
]) {
  test(`runtime policy accepts ${label}`, () => {
    const fx = fixture({ 'package.json': '{}\n', 'lib/value.mjs': source });
    try {
      const result = run(fx.tarball);
      assert.equal(result.status, 0, result.stderr || result.stdout);
      assert.equal(JSON.parse(result.stdout).ok, true);
    } finally { rmSync(fx.temporary, { recursive: true, force: true }); }
  });
}

for (const [label, source] of [
  ['left-parenthesized single-quoted grouped simple literal', "exec((/* grouped */'cu')/* plus */+/* right */'rl --fail https://example.invalid');\n"],
  ['left-parenthesized double-quoted grouped simple literal', 'exec((/* grouped */"wg")/* plus */+/* right */"et --quiet https://example.invalid");\n'],
  ['right-parenthesized single-quoted grouped simple literal', "exec('n'/* plus */+ (/* grouped */'c -vz example.invalid 443'));\n"],
  ['right-parenthesized double-quoted grouped simple literal', 'exec("s"/* plus */+ (/* grouped */"sh -T git@example.invalid"));\n'],
  ['both-parenthesized single-quoted grouped simple literals', "exec((/* grouped */'s')/* plus */+/* plus */(/* grouped */'cp file git@example.invalid:/tmp/file'));\n"],
  ['both-parenthesized double-quoted grouped simple literals', 'exec((/* grouped */"so")/* plus */+/* plus */(/* grouped */"cat TCP:example.invalid:443 STDIO"));\n'],
  ['nested-parenthesized single-quoted grouped simple literals', "exec((/* outer */(/* grouped */'cu'))/* plus */+/* plus */((/* grouped */'rl --fail https://example.invalid')));\n"],
  ['nested-parenthesized double-quoted grouped simple literals with line-comment gaps', 'exec((// outer\n(// inner\n"wg"// inner\n)// outer\n)// plus\n+// plus\n((// outer\n"et --quiet https://example.invalid"// outer\n)));\n'],
]) {
  test(`runtime policy rejects ${label}`, () => {
    const fx = fixture({ 'package.json': '{}\n', 'lib/bad.mjs': source });
    try {
      const result = run(fx.tarball);
      assert.notEqual(result.status, 0, result.stdout);
      const parsed = JSON.parse(result.stdout);
      assert.equal(parsed.ok, false);
      assert.equal(parsed.violations.some(item => item.rule === 'network-command'), true);
    } finally { rmSync(fx.temporary, { recursive: true, force: true }); }
  });
}

for (const [label, source] of [
  ['fixed-point left-grouped single-quoted concatenation', "exec((/* group */'c'/* inner */+/* inner */'u')/* outer */+/* outer */'rl --fail https://example.invalid');\n"],
  ['fixed-point nested-left double-quoted concatenation', 'exec(((/* group */"w"/* inner */+/* inner */"g"))/* outer */+/* outer */"et --quiet https://example.invalid");\n'],
  ['fixed-point right-grouped single-quoted concatenation', "exec('n'/* outer */+/* outer */(/* group */'c'/* inner */+/* inner */' -vz example.invalid 443'));\n"],
  ['fixed-point nested-right double-quoted concatenation', 'exec("s"/* outer */+/* outer */((/* group */"s"/* inner */+/* inner */"h -T git@example.invalid")));\n'],
  ['fixed-point both-grouped single-quoted concatenations', "exec((/* left */'s'/* inner */+/* inner */'')/* outer */+/* outer */(/* right */'c'/* inner */+/* inner */'p file git@example.invalid:/tmp/file'));\n"],
  ['fixed-point nested-both double-quoted concatenations', 'exec(((/* left */"s"/* inner */+/* inner */"o"))/* outer */+/* outer */((/* right */"c"/* inner */+/* inner */"at TCP:example.invalid:443 STDIO")));\n'],
]) {
  test(`runtime policy rejects ${label}`, () => {
    const fx = fixture({ 'package.json': '{}\n', 'lib/bad.mjs': source });
    try {
      const result = run(fx.tarball);
      assert.notEqual(result.status, 0, result.stdout);
      const parsed = JSON.parse(result.stdout);
      assert.equal(parsed.ok, false);
      assert.equal(parsed.violations.some(item => item.rule === 'network-command'), true);
    } finally { rmSync(fx.temporary, { recursive: true, force: true }); }
  });
}

for (const [label, source] of [
  ['left-grouped fixed-point longer command name', "exec((/* group */'cu'/* inner */+/* inner */'r')/* outer */+/* outer */'led --version');\n"],
  ['right-grouped fixed-point longer command name', "exec('down'/* outer */+/* outer */((/* group */'load'/* inner */+/* inner */'er --version')));\n"],
]) {
  test(`runtime policy accepts ${label}`, () => {
    const fx = fixture({ 'package.json': '{}\n', 'lib/value.mjs': source });
    try {
      const result = run(fx.tarball);
      assert.equal(result.status, 0, result.stderr || result.stdout);
      assert.equal(JSON.parse(result.stdout).ok, true);
    } finally { rmSync(fx.temporary, { recursive: true, force: true }); }
  });
}

test('runtime policy does not merge literals across separate block-comment terminators', () => {
  const fx = fixture({
    'package.json': '{}\n',
    'lib/value.mjs': "const prefix = ('cu'/* first */);/* second */ + 'rl --fail https://example.invalid';\n",
  });
  try {
    const result = run(fx.tarball);
    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.equal(JSON.parse(result.stdout).ok, true);
  } finally { rmSync(fx.temporary, { recursive: true, force: true }); }
});

for (const [label, path, source] of [
  ['JavaScript template double-quoted fixed substitution', 'lib/bad.mjs', "execSync(`cu${\"rl\"} --fail https://example.invalid`);\n"],
  ['JavaScript template single-quoted fixed substitution with comment gaps', 'lib/bad.mjs', "execSync(`wg${/* before */'et'/* after */} --quiet https://example.invalid`);\n"],
  ['JavaScript template fixed concatenation substitution', 'lib/bad.mjs', "execSync(`n${/* before */('' + 'c')/* after */} -vz example.invalid 443`);\n"],
  ['JavaScript template nested fixed concatenation substitution', 'lib/bad.mjs', "execSync(`s${/* before */(('s' + ''))/* after */}h -T git@example.invalid`);\n"],
  ['shell straight-line self-reassignment with braced reference', 'adapters/bad.sh', '#!/bin/sh\nclient=cu\nclient="${client}rl"\n"$client" --fail https://example.invalid\n'],
  ['shell straight-line self-reassignment with unbraced reference', 'adapters/bad.sh', '#!/bin/sh\nclient=n\nclient=$client"c"\n${client} -vz example.invalid 443\n'],
  ['shell straight-line adjacent quote fragments', 'adapters/bad.sh', "#!/bin/sh\nclient=s\nclient=\"${client}\"'c'\nclient=${client}p\n\"${client}\" file git@example.invalid:/tmp/file\n"],
  ['shell straight-line absolute command composition', 'adapters/bad.sh', "#!/bin/sh\nclient=/usr/bin/so\nclient=${client}'cat'\n\"$client\" TCP:example.invalid:443 STDIO\n"],
]) {
  test(`runtime policy rejects ${label}`, () => {
    const fx = fixture({ 'package.json': '{}\n', [path]: source });
    try {
      const result = run(fx.tarball);
      assert.notEqual(result.status, 0, result.stdout);
      const parsed = JSON.parse(result.stdout);
      assert.equal(parsed.ok, false);
      assert.equal(parsed.violations.some(item => item.rule === 'network-command'), true);
    } finally { rmSync(fx.temporary, { recursive: true, force: true }); }
  });
}

for (const [label, source] of [
  ['LF multiline template fixed substitution', "execSync(`\ncu${\"rl\"} --fail https://example.invalid`);\n"],
  ['CRLF multiline template fixed substitution', "execSync(`\r\nwg${'et'} --quiet https://example.invalid`);\r\n"],
  ['lone-CR multiline template fixed substitution', "execSync(`\rn${\"c\"} -vz example.invalid 443`);\r"],
  ['U+2028 multiline template fixed substitution', "execSync(`\u2028s${'sh'} -T git@example.invalid`);\n"],
  ['U+2029 multiline template fixed substitution', "execSync(`\u2029s${\"cp\"} file git@example.invalid:/tmp/file`);\n"],
]) {
  test(`runtime policy rejects ${label}`, () => {
    const fx = fixture({ 'package.json': '{}\n', 'lib/bad.mjs': source });
    try {
      const result = run(fx.tarball);
      assert.notEqual(result.status, 0, result.stdout);
      const parsed = JSON.parse(result.stdout);
      assert.equal(parsed.ok, false);
      assert.equal(parsed.violations.some(item => item.rule === 'network-command'), true);
    } finally { rmSync(fx.temporary, { recursive: true, force: true }); }
  });
}

for (const [label, source] of [
  ['block comment odd backtick before fixed template', "/* stray ` */\nexecSync(`cu${\"rl\"} --fail https://example.invalid`);\n"],
  ['block comment even backticks before multiline fixed template', "/* stray `` */\nexecSync(`\nwg${'et'} --quiet https://example.invalid`);\n"],
  ['LF line comment backtick before fixed template', "// stray `\nexecSync(`n${\"c\"} -vz example.invalid 443`);\n"],
  ['CRLF line comment backtick before multiline fixed template', "// stray `\r\nexecSync(`\r\ns${'sh'} -T git@example.invalid`);\r\n"],
  ['lone-CR line comment backtick before fixed template', "// stray `\rexecSync(`s${\"cp\"} file git@example.invalid:/tmp/file`);\r"],
  ['U+2028 line comment backtick before fixed template', "// stray `\u2028execSync(`cu${'rl'} --fail https://example.invalid`);\n"],
  ['U+2029 line comment even backticks before fixed template', "// stray ``\u2029execSync(`wg${\"et\"} --quiet https://example.invalid`);\n"],
  ['single-quoted string backtick before fixed template', "const note = 'stray `';\nexecSync(`n${\"c\"} -vz example.invalid 443`);\n"],
  ['double-quoted string even backticks before multiline fixed template', "const note = \"stray ``\";\nexecSync(`\ns${'sh'} -T git@example.invalid`);\n"],
  ['regular expression backtick before fixed template', "const pattern = /stray`/;\nexecSync(`s${\"cp\"} file git@example.invalid:/tmp/file`);\n"],
  ['regular expression character-class backtick before multiline fixed template', "const pattern = /[abc`]/;\nexecSync(`\ncu${'rl'} --fail https://example.invalid`);\n"],
  ['keyword-named property division before fixed template', "const result = api.return / `wg${\"et\"} --quiet https://example.invalid`;\n"],
  ['optional keyword-named property division before fixed template', "const result = api?.throw / `n${'c'} -vz example.invalid 443`;\n"],
  ['block comment inside fixed template substitution', "execSync(`wg${/* stray ` */\"et\"} --quiet https://example.invalid`);\n"],
  ['line comment inside fixed template substitution', "execSync(`n${// stray `\n'c'} -vz example.invalid 443`);\n"],
  ['dynamic template with regex backtick before later fixed template', "const ignored = `prefix ${condition ? /stray`/.test(value) : suffix}`;\nexecSync(`cu${\"rl\"} --fail https://example.invalid`);\n"],
  ['unsupported nested template before later fixed template', "const ignored = `prefix ${`nested ${value}`}`;\nexecSync(`wg${'et'} --quiet https://example.invalid`);\n"],
  ...controlHeaderRejectFixtures,
  ['ordinary call division before fixed template', "const result = invoke(value) / `cu${\"rl\"} --fail https://example.invalid`;\n"],
  ['grouped expression division before multiline fixed template', "const result = (value + other) / `\nwg${'et'} --quiet https://example.invalid`;\n"],
  ['control-keyword property call division before fixed template', "const result = api.if(value) / `n${\"c\"} -vz example.invalid 443`;\n"],
  ['control-keyword optional-property call division before fixed template', "const result = api?.while(value) / `s${'sh'} -T git@example.invalid`;\n"],
  ['default property division before fixed template', "const result = api.default / `s${\"cp\"} file git@example.invalid:/tmp/file`;\n"],
  ['optional default property division before multiline fixed template', "const result = api?.default / `\nso${'cat'} TCP:example.invalid:443 STDIO`;\n"],
  ['extends property division before fixed template', "const result = api.extends / `cu${\"rl\"} --fail https://example.invalid`;\n"],
  ['optional extends property division before multiline fixed template', "const result = api?.extends / `\nwg${'et'} --quiet https://example.invalid`;\n"],
  ['object literal division before fixed template', "const result = {} / `cu${\"rl\"} --fail https://example.invalid`;\n"],
  ['function expression division before fixed template', "const result = function () {} / `wg${\"et\"} --quiet https://example.invalid`;\n"],
  ['class expression division before fixed template', "const result = class {} / `n${\"c\"} -vz example.invalid 443`;\n"],
  ['arrow object-return division before fixed template', "const result = (() => ({}))() / `s${\"sh\"} -T git@example.invalid`;\n"],
]) {
  test(`runtime policy rejects ${label}`, () => {
    const fx = fixture({ 'package.json': '{}\n', 'lib/bad.cjs': source });
    try {
      const result = run(fx.tarball);
      assert.notEqual(result.status, 0, result.stdout);
      const parsed = JSON.parse(result.stdout);
      assert.equal(parsed.ok, false);
      assert.equal(parsed.violations.some(item => item.rule === 'network-command'), true);
    } finally { rmSync(fx.temporary, { recursive: true, force: true }); }
  });
}

for (const [label, path, source] of [
  ['JavaScript block-comment fixed pseudo template', 'lib/value.mjs', "/* `cu${\"rl\"} --version` */\n"],
  ['JavaScript line-comment fixed pseudo template', 'lib/value.mjs', "// `wg${'et'} --version`\u2028const value = 1;\n"],
  ['JavaScript single-quoted fixed pseudo template', 'lib/value.mjs', "const text = '`cu${\"rl\"} --version`';\n"],
  ['JavaScript double-quoted fixed pseudo template', 'lib/value.mjs', "const text = \"`wg${'et'} --version`\";\n"],
  ['JavaScript regex fixed pseudo template', 'lib/value.mjs', "const pattern = /`curl --version`/;\n"],
  ['JavaScript return-prefixed regex fixed pseudo template', 'lib/value.cjs', "return /`curl --version`/;\n"],
  ...controlHeaderPseudoTemplateFixtures.map(([label, source]) => [label, 'lib/value.cjs', source]),
  ['JavaScript export default regex fixed pseudo template', 'lib/value.mjs', exportDefaultRegexPseudoTemplateFixture],
  ['JavaScript class extends regex fixed pseudo template', 'lib/value.mjs', classExtendsRegexPseudoTemplateFixture],
]) {
  test(`runtime policy conservatively rejects ${label}`, () => {
    const fx = fixture({ 'package.json': '{}\n', [path]: source });
    try {
      const result = run(fx.tarball);
      assert.notEqual(result.status, 0, result.stdout);
      const parsed = JSON.parse(result.stdout);
      assert.equal(parsed.ok, false);
      assert.equal(parsed.violations.some(item => item.rule === 'network-command'), true);
    } finally { rmSync(fx.temporary, { recursive: true, force: true }); }
  });
}

for (const [label, path, source] of [
  ['JavaScript template longer fixed command name', 'lib/value.mjs', "execSync(`cu${\"rled\"} --version`);\n"],
  ['JavaScript template dynamic identifier substitution', 'lib/value.mjs', "execSync(`cu${suffix} --version`);\n"],
  ['JavaScript template mixed fixed and dynamic substitution', 'lib/value.mjs', "execSync(`cu${'r' + suffix} --version`);\n"],
  ['JavaScript template escaped substitution text', 'lib/value.mjs', "execSync(`cu\\${\"rl\"} --version`);\n"],
  ['JavaScript multiline template dynamic substitution', 'lib/value.mjs', "execSync(`\ncu${suffix} --version`);\n"],
  ['JavaScript multiline template escaped substitution text', 'lib/value.mjs', "execSync(`\r\ncu\\${\"rl\"} --version`);\n"],
  ['JavaScript multiline template longer fixed command name', 'lib/value.mjs', "execSync(`\rcu${\"rled\"} --version`);\n"],
  ['JavaScript multiline template escaped backtick', 'lib/value.mjs', "execSync(`\u2028cu\\`rled --version`);\n"],
  ['JavaScript escaped template delimiters in regex', 'lib/value.mjs', "const marker = /\\`curl --version\\`/;\n"],
  ['JavaScript benign block-comment backticks', 'lib/value.mjs', '/* `curled normally` */\n'],
  ['JavaScript benign single-quoted backticks', 'lib/value.mjs', "const text = '`curled normally`';\n"],
  ['JavaScript benign regex backticks', 'lib/value.mjs', 'const pattern = /`curled normally`/;\n'],
  ['JavaScript benign regex character-class backticks', 'lib/value.mjs', "const pattern = /[`]wget\\/safe[`]/;\n"],
  ['JavaScript benign template', 'lib/value.mjs', 'const label = `curled normally`;\n'],
  ['JavaScript adjacent templates around a dollar string', 'lib/value.mjs', "const first = `alpha`;\nconst marker = '$';\nconst second = `beta`;\n"],
  ['JavaScript adjacent templates around separate dollar and quote strings', 'lib/value.mjs', "const first = `alpha`;\nconst marker = '$' + \"'\";\nconst second = `beta`;\n"],
  ['JavaScript benign embedded ANSI-C plain quote text', 'lib/value.mjs', "const label = `c$'urled' normally`;\n"],
  ['JavaScript benign embedded lowercase Unicode ANSI-C-like text', 'lib/value.mjs', "const label = `c$'\\\\u-not-hex'rl normally`;\n"],
  ['JavaScript benign embedded uppercase Unicode ANSI-C-like text', 'lib/value.mjs', "const label = `c$'\\\\U-not-hex'rl normally`;\n"],
  ['JavaScript benign export default regex backticks', 'lib/value.mjs', 'export default /`curled normally`/;\n'],
  ['JavaScript benign class extends regex backticks', 'lib/value.mjs', 'RegExp.prototype.Base = class {};\nclass Value extends /`curled normally`/.Base {}\nnew Value();\n'],
  ['JavaScript unsupported nested template', 'lib/value.mjs', "const value = `cu${`rl`} --version`;\n"],
  ['JavaScript unsupported dynamic template containing fixed-looking text', 'lib/value.mjs', "const value = `cu${condition ? \"rl\" : suffix} --version`;\n"],
  ['shell straight-line longer command name', 'adapters/value.sh', '#!/bin/sh\nclient=cu\nclient="${client}rled"\n"$client" --version\n'],
  ['shell command-substitution reassignment', 'adapters/value.sh', '#!/bin/sh\nclient=cu\nclient="${client}$(printf rl)"\n"$client" --version\n'],
  ['shell parameter-operator reassignment', 'adapters/value.sh', '#!/bin/sh\nclient=cu\nclient="${client}${suffix:-rl}"\n"$client" --version\n'],
  ['shell external-value reassignment', 'adapters/value.sh', '#!/bin/sh\nclient=cu\nclient="${client}${EXTERNAL_SUFFIX}"\n"$client" --version\n'],
  ['shell arithmetic reassignment', 'adapters/value.sh', '#!/bin/sh\nclient=cu\nclient="${client}$((value + 1))"\n"$client" --version\n'],
  ['shell array reassignment', 'adapters/value.sh', '#!/bin/sh\nclient=cu\nclient=("${client}" rl)\n"$client" --version\n'],
  ['shell conditional reassignment', 'adapters/value.sh', '#!/bin/sh\nclient=cu\nif condition; then\n  client="${client}rl"\nfi\n"$client" --version\n'],
  ['shell function-local reassignment', 'adapters/value.sh', '#!/bin/sh\nclient=cu\nbuild_client() {\n  client="${client}rl"\n}\nbuild_client\n"$client" --version\n'],
  ['shell unset before reassignment', 'adapters/value.sh', '#!/bin/sh\nclient=cu\nunset client\nclient="${client}rl"\n"$client" --version\n'],
  ['shell function-keyword reassignment', 'adapters/value.sh', '#!/bin/bash\nfunction build_client {\n  client=cu\n  client="${client}rl"\n  "$client" --version\n}\n'],
  ['shell subshell reassignment', 'adapters/value.sh', '#!/bin/sh\n(\n  client=cu\n  client="${client}rl"\n  "$client" --version\n)\n'],
  ['shell multi-name unset before reassignment', 'adapters/value.sh', '#!/bin/sh\nclient=cu\nsuffix=rl\nunset suffix client\nclient="${client}rl"\n"$client" --version\n'],
]) {
  test(`runtime policy accepts ${label}`, () => {
    const fx = fixture({ 'package.json': '{}\n', [path]: source });
    try {
      const result = run(fx.tarball);
      assert.equal(result.status, 0, result.stderr || result.stdout);
      assert.equal(JSON.parse(result.stdout).ok, true);
    } finally { rmSync(fx.temporary, { recursive: true, force: true }); }
  });
}

for (const [label, path, source] of [
  ['shell LF line continuation', 'adapters/bad.sh', '#!/bin/sh\ncu\\\nrl --fail https://example.invalid\n'],
  ['shell absolute LF line continuation', 'adapters/bad.sh', '#!/bin/sh\n/usr/bin/cu\\\nrl --fail https://example.invalid\n'],
  ['shell CRLF line continuation', 'adapters/bad.sh', '#!/bin/sh\r\ncu\\\r\nrl --fail https://example.invalid\r\n'],
  ['JavaScript single-quoted LF line continuation', 'lib/bad.mjs', "exec('cu\\\nrl --fail https://example.invalid');\n"],
  ['JavaScript single-quoted CRLF line continuation', 'lib/bad.mjs', "exec('cu\\\r\nrl --fail https://example.invalid');\n"],
  ['JavaScript double-quoted LF line continuation', 'lib/bad.mjs', 'exec("cu\\\nrl --fail https://example.invalid");\n'],
  ['JavaScript double-quoted CRLF line continuation', 'lib/bad.mjs', 'exec("cu\\\r\nrl --fail https://example.invalid");\n'],
  ['JavaScript lone-CR line continuation', 'lib/bad.mjs', "exec('cu\\\rrl --fail https://example.invalid');\n"],
  ['JavaScript U+2028 line continuation', 'lib/bad.mjs', 'exec("cu\\\u2028rl --fail https://example.invalid");\n'],
  ['JavaScript U+2029 line continuation', 'lib/bad.mjs', "exec('cu\\\u2029rl --fail https://example.invalid');\n"],
  ['JavaScript template ANSI-C hex literal', 'lib/bad.mjs', "exec(`$'c\\x75rl' --fail https://example.invalid`);\n"],
  ['JavaScript template ANSI-C octal literal', 'lib/bad.mjs', "exec(`$'c\\\\165rl' --fail https://example.invalid`);\n"],
  ['JavaScript template fragment-style ANSI-C hex literal', 'lib/bad.mjs', "exec(`c$'\\\\x75'rl --fail https://example.invalid`);\n"],
  ['JavaScript template fragment-style ANSI-C octal literal', 'lib/bad.mjs', "exec(`c$'\\\\165'rl --fail https://example.invalid`);\n"],
  ['JavaScript template fragment-style ANSI-C lowercase Unicode literal', 'lib/bad.mjs', "exec(`c$'\\\\u75'rl --fail https://example.invalid`);\n"],
  ['JavaScript template fragment-style ANSI-C uppercase Unicode literal', 'lib/bad.mjs', "exec(`c$'\\\\U00000075'rl --fail https://example.invalid`);\n"],
  ['shell ANSI-C hex literal', 'adapters/bad.sh', "#!/bin/sh\n$'c\\x75rl' --fail https://example.invalid\n"],
  ['shell ANSI-C octal literal', 'adapters/bad.sh', "#!/bin/sh\n$'c\\165rl' --fail https://example.invalid\n"],
]) {
  test(`runtime policy rejects ${label}`, () => {
    const fx = fixture({ 'package.json': '{}\n', [path]: source });
    try {
      const result = run(fx.tarball);
      assert.notEqual(result.status, 0, result.stdout);
      const parsed = JSON.parse(result.stdout);
      assert.equal(parsed.ok, false);
      assert.equal(parsed.violations.some(item => item.rule === 'command-obfuscation'), true);
    } finally { rmSync(fx.temporary, { recursive: true, force: true }); }
  });
}

for (const [label, source] of [
  ['exec curl command string', "exec('curl --fail https://example.invalid');\n"],
  ['spawn shell command string', "spawn('/bin/sh', ['-c', 'wget --quiet https://example.invalid']);\n"],
  ['spawnSync shell command string', "spawnSync('/usr/bin/env', ['sh', '-c', '/usr/bin/nc -vz example.invalid 443']);\n"],
  ['absolute curl with arguments', "run('/usr/bin/curl --fail https://example.invalid');\n"],
  ['absolute wget with arguments', "run('/opt/local/bin/wget --quiet https://example.invalid');\n"],
  ['absolute nc with arguments', "run('/usr/bin/nc -vz example.invalid 443');\n"],
  ['ssh with arguments', "run('ssh -T git@example.invalid');\n"],
  ['absolute scp with arguments', "run('/usr/bin/scp file git@example.invalid:/tmp/file');\n"],
  ['absolute socat with arguments', "run('/usr/local/bin/socat TCP:example.invalid:443 STDIO');\n"],
  ['current-relative curl command', "exec('./curl --fail https://example.invalid');\n"],
  ['parent-relative wget command', "exec('../../tools/wget --quiet https://example.invalid');\n"],
  ['tilde-home curl command string', "exec('~/bin/curl --fail https://example.invalid');\n"],
  ['environment-home curl command string', "exec('$HOME/bin/curl --fail https://example.invalid');\n"],
  ['braced-home curl command string', "exec('${HOME}/bin/curl --fail https://example.invalid');\n"],
  ['fixed backslash curl command string', "exec('c\\\\url --fail https://example.invalid');\n"],
  ['fixed quoted-fragment curl command string', "exec('c\"ur\"l --fail https://example.invalid');\n"],
]) {
  test(`runtime policy rejects ${label}`, () => {
    const fx = fixture({ 'package.json': '{}\n', 'lib/bad.mjs': source });
    try {
      const result = run(fx.tarball);
      assert.notEqual(result.status, 0, result.stdout);
      const parsed = JSON.parse(result.stdout);
      assert.equal(parsed.ok, false);
      assert.equal(parsed.violations.some(item => item.rule === 'network-command'), true);
    } finally { rmSync(fx.temporary, { recursive: true, force: true }); }
  });
}

for (const [label, source] of [
  ['shell direct command', '#!/bin/sh\ncurl --fail https://example.invalid\n'],
  ['shell assigned command', '#!/bin/sh\ndownloader=/usr/bin/wget\n"$downloader" --quiet https://example.invalid\n'],
  ['shell backslash-prefixed command', '#!/bin/sh\n\\curl --fail https://example.invalid\n'],
  ['shell current-relative command', '#!/bin/sh\n./curl --fail https://example.invalid\n'],
  ['shell parent-relative command', '#!/bin/sh\n../bin/curl --fail https://example.invalid\n'],
  ['shell tilde-home command', '#!/bin/sh\n~/bin/curl --fail https://example.invalid\n'],
  ['shell environment-home command', '#!/bin/sh\n$HOME/bin/curl --fail https://example.invalid\n'],
  ['shell braced-home command', '#!/bin/sh\n${HOME}/bin/curl --fail https://example.invalid\n'],
  ['shell quoted environment-home command', '#!/bin/sh\n"$HOME/bin/curl" --fail https://example.invalid\n'],
  ['shell double-quoted fragment command', '#!/bin/sh\nc"ur"l --fail https://example.invalid\n'],
  ['shell single-quoted fragment command', "#!/bin/sh\nc'ur'l --fail https://example.invalid\n"],
  ['shell absolute quoted-fragment command', '#!/bin/sh\n/usr/bin/c"ur"l --fail https://example.invalid\n'],
  ['shell ANSI-C quoted-fragment command', "#!/bin/sh\nc$'ur'l --fail https://example.invalid\n"],
  ['shell locale quoted-fragment command', '#!/bin/sh\nc$"ur"l --fail https://example.invalid\n'],
  ['shell escaped curl name', '#!/bin/sh\nc\\url --fail https://example.invalid\n'],
  ['shell escaped wget name', '#!/bin/sh\nw\\get --quiet https://example.invalid\n'],
  ['shell escaped nc name', '#!/bin/sh\nn\\c -vz example.invalid 443\n'],
  ['shell escaped ssh name', '#!/bin/sh\ns\\sh -T git@example.invalid\n'],
  ['shell escaped scp name', '#!/bin/sh\ns\\cp file git@example.invalid:/tmp/file\n'],
  ['shell escaped socat name', '#!/bin/sh\nso\\cat TCP:example.invalid:443 STDIO\n'],
]) {
  test(`runtime policy rejects ${label}`, () => {
    const fx = fixture({ 'package.json': '{}\n', 'adapters/bad.sh': source });
    try {
      const result = run(fx.tarball);
      assert.notEqual(result.status, 0, result.stdout);
      const parsed = JSON.parse(result.stdout);
      assert.equal(parsed.ok, false);
      assert.equal(parsed.violations.some(item => item.rule === 'network-command'), true);
    } finally { rmSync(fx.temporary, { recursive: true, force: true }); }
  });
}
