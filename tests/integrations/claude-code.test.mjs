import test from 'node:test';
import assert from 'node:assert/strict';
import { claudeCodeIntegration } from '../../lib/integrations/claude-code.mjs';

const runtime = {
  launcher: '/home/dev/.local/bin/taskmem', taskmemHome: '/home/dev/.taskmem', projectParent: '/home/dev/projects', claudeHome: '/home/dev/.claude',
};

test('Claude Code plans a global policy and exact handlers inside matcher groups', () => {
  const settings = JSON.stringify({ hooks: {
    SessionStart: [{ matcher: 'startup', hooks: [{ type: 'command', command: 'echo unrelated group' }] }, { matcher: '', hooks: [{ type: 'command', command: 'echo unrelated' }] }],
    Stop: [{ matcher: '', hooks: [{ type: 'command', command: 'echo preserve' }] }],
  } });
  const plan = claudeCodeIntegration.planSetup({ ...runtime, files: { 'CLAUDE.md': 'User guide\n', 'settings.json': settings } });
  assert.equal(plan.writes, false);
  assert.equal(plan.targets[0].target, '/home/dev/.claude/CLAUDE.md');
  const jsonTargets = plan.targets.slice(1);
  assert.deepEqual(jsonTargets.map(target => target.target), ['/home/dev/.claude/settings.json', '/home/dev/.claude/settings.json']);
  const next = JSON.parse(jsonTargets[1].plan.after);
  assert.deepEqual(next.hooks.SessionStart[0].hooks[0], { type: 'command', command: 'echo unrelated group' });
  assert.deepEqual(next.hooks.SessionStart[1].hooks[0], { type: 'command', command: 'echo unrelated' });
  assert.deepEqual(next.hooks.SessionStart[1].hooks.at(-1), {
    type: 'command', command: 'bash "$HOME/.taskmem/adapters/claude-session-start.sh"', timeout: 10,
  });
  assert.deepEqual(next.hooks.Stop[0].hooks[0], { type: 'command', command: 'echo preserve' });
  assert.deepEqual(next.hooks.Stop[0].hooks.at(-1), {
    type: 'command', command: 'bash "$HOME/.taskmem/adapters/claude-stop-check.sh"', timeout: 10,
  });
});

test('Claude Code rejects conflicting TaskMem handlers and shell-quotes a non-default home', () => {
  const conflicting = JSON.stringify({ hooks: { SessionStart: [{ matcher: '', hooks: [{ type: 'command', command: 'bash "$HOME/.taskmem/adapters/other-taskmem.sh"' }] }] } });
  assert.throws(() => claudeCodeIntegration.planSetup({ ...runtime, files: { 'settings.json': conflicting } }), /TaskMem/);
  const plan = claudeCodeIntegration.planSetup({ ...runtime, taskmemHome: "/home/dev/taskmem home", files: { 'settings.json': '{}' } });
  assert.match(plan.targets[1].plan.after, /'\/home\/dev\/taskmem home\/adapters\/claude-session-start\.sh'/);
});
