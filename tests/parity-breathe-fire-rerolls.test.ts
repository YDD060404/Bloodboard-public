import assert from 'node:assert/strict';
import { test } from 'node:test';
import { planAction, type PlayerActionInput } from '../src/engine/index';
import { c, p, Pos, runScripted } from './helpers';

const attack: PlayerActionInput = {
  kind: 'playerAction', playerId: 'fire', action: 'special', special: 'breatheFire', specialTarget: 'target', path: [],
};

function scene(revision = 6, strength = 3, skills: string[] = []) {
  const b = new Pos({ rerollsA: 1 });
  b.s.options.ffbParity = revision;
  b.add('A', 'human', 'lineman', c(10, 7), { id: 'fire', extraSkills: [...skills, 'breatheFire'].map((id) => ({ id })) });
  b.add('B', 'human', 'lineman', c(11, 7), { id: 'target', st: strength });
  b.ball(c(2, 2));
  return b.start();
}

test('Breathe Fire can keep or re-roll a Placed Prone result in revision 6', () => {
  const s = scene();
  const keep = runScripted(s, attack, [4], (req, pending) => {
    assert.equal(req.type, 'reroll');
    assert.equal(req.context?.optionalUpgrade, true);
    assert.match(req.options.find((o) => o.id === 'none')?.label ?? '', /Placed Prone/);
    assert.equal(p(pending, 'target').stance, 'standing', 'the effect waits for the re-roll decision');
    return 'none';
  });
  assert.equal(p(keep.state, 'target').stance, 'prone');
  assert.equal(keep.state.teams.A.rerolls, 1);
  assert.ok(!keep.events.some((e) => /Armour Roll/.test(e.text)));

  const improve = runScripted(s, attack, [4, 6, 2, 2], ['team']);
  assert.equal(p(improve.state, 'target').stance, 'prone');
  assert.equal(improve.state.teams.A.rerolls, 0);
  assert.ok(improve.events.some((e) => /Armour Roll/.test(e.text)), 'natural 6 knocks down instead of placing prone');
  const old = runScripted(scene(5), attack, [4]);
  assert.equal(p(old.state, 'target').stance, 'prone');
  assert.equal(old.state.teams.A.rerolls, 1);
});

test('Breathe Fire keeps the new result even if an upgrade attempt backfires', () => {
  const s = scene(6, 5);
  const backfire = runScripted(s, attack, [5, 2, 2, 2], ['team']);
  assert.equal(backfire.status, 'turnover');
  assert.equal(p(backfire.state, 'fire').stance, 'prone', 'ST 5 modifies the re-roll of 2 to 1');
  assert.equal(p(backfire.state, 'target').stance, 'standing');
  const knockdown = runScripted(s, attack, [6, 2, 2]);
  assert.equal(p(knockdown.state, 'target').stance, 'prone');
  assert.equal(knockdown.state.teams.A.rerolls, 1, 'natural 6 skips a re-roll even against ST 5');
});

test('Breathe Fire offers Pro and never re-rolls a re-roll', () => {
  const s = scene(6, 3, ['pro']);
  const failedPro = runScripted(s, attack, [4, 2], ['pro']);
  assert.equal(p(failedPro.state, 'target').stance, 'prone');
  assert.equal(failedPro.state.teams.A.rerolls, 1);
  const miss = runScripted(s, attack, [4, 3, 3], ['pro']);
  assert.equal(p(miss.state, 'target').stance, 'standing');
  assert.equal(miss.state.teams.A.rerolls, 1);
});

test('Breathe Fire triggers Steady Footing for Knock Down only, after the re-roll window', () => {
  const s = scene();
  p(s, 'target').skills.push({ id: 'steadyFooting' });
  const prone = runScripted(s, attack, [4], ['none']);
  assert.equal(p(prone.state, 'target').stance, 'prone');
  const standing = runScripted(s, attack, [4, 6, 6], (req) => {
    if (req.type === 'reroll') return 'team';
    assert.equal(req.context?.skill, 'steadyFooting');
    assert.equal(req.team, 'B');
    return 'yes';
  });
  assert.equal(p(standing.state, 'target').stance, 'standing');
  assert.ok(!standing.events.some((e) => /Armour Roll/.test(e.text)));
});

test('Breathe Fire applies Loner and consumes only the selected Team Re-roll source', () => {
  const s = scene(6, 3, ['leader', 'loner']);
  s.teams.A.leaderReroll = true;
  s.teams.A.mascotReroll = true;
  const r = runScripted(s, attack, [4, 2, 3], ['mascot', 'leader']);
  assert.equal(p(r.state, 'target').stance, 'prone', 'failed Mascot and Loner checks leave the original outcome');
  assert.equal(r.state.teams.A.mascotReroll, false);
  assert.equal(r.state.teams.A.leaderReroll, false);
  assert.equal(r.state.teams.A.rerolls, 1);
});

test('Breathe Fire preview keeps a Placed Prone result and re-rolls only misses or backfires', () => {
  const result = planAction(scene(), attack);
  assert.ok(result.ok, result.errors.join('; '));
  const step = result.steps.find((s) => s.kind === 'breatheFire');
  assert.equal(step?.pSingle, 0.5);
  assert.ok(Math.abs((result.withTeamRerolls?.pTurnover ?? 0) - 1 / 12) < 1e-9);
});
