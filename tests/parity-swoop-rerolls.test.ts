import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { PlayerActionInput } from '../src/engine/index';
import { c, p, Pos, runScripted } from './helpers';

function scene(rerollsA: number, revision = 5) {
  const pitch = new Pos({ rerollsA });
  pitch.add('A', 'human', 'lineman', c(10, 7), {
    id: 'T', extraSkills: [{ id: 'throwTeamMate' }, { id: 'kickTeamMate' }, { id: 'pro' }],
  });
  pitch.add('A', 'goblin', 'doomDiver', c(11, 7), { id: 'S', extraSkills: [{ id: 'pro' }] });
  pitch.ball(c(2, 2));
  const state = pitch.start();
  state.options.ffbParity = revision;
  return state;
}

const ttm: PlayerActionInput = {
  kind: 'playerAction', action: 'ttm', playerId: 'T', path: [], thrownPlayerId: 'S', throwTarget: c(13, 7),
};

test('Swoop can spend a Team Re-roll on each die, finishing direction before rolling distance', () => {
  const prompts: string[] = [];
  const result = runScripted(scene(2), ttm, [6, 1, 3, 1, 5, 6], (req) => {
    assert.equal(req.type, 'swoop');
    if (req.options.some(({ id }) => id === 'x+')) return 'x+';
    prompts.push(req.prompt);
    assert.deepEqual(req.options.map(({ id }) => id), ['keep', 'team']);
    return 'team';
  });
  assert.equal(result.status, 'completed', result.error);
  assert.deepEqual(prompts, ['Swoop direction D6 1. Re-roll it?', 'Swoop distance 1. Re-roll it?']);
  assert.deepEqual(p(result.state, 'S').pos, c(18, 7));
  assert.equal(p(result.state, 'S').stance, 'standing');
  assert.equal(result.state.teams.A.rerolls, 0);
});

test('Swoop applies Loner to the thrown player and keeps the die on a failed check', () => {
  const state = scene(1);
  p(state, 'S').skills.push({ id: 'loner', value: 4 });
  const result = runScripted(state, ttm, [6, 3, 2, 1, 6], (req) => {
    if (req.options.some(({ id }) => id === 'x+')) return 'x+';
    assert.equal(req.type, 'swoop');
    assert.match(req.prompt, /direction/);
    assert.match(req.options.find(({ id }) => id === 'team')?.label ?? '', /Loner 4\+/);
    assert.ok(!req.options.some(({ id }) => id === 'pro'));
    return 'team';
  });
  assert.equal(result.status, 'completed', result.error);
  assert.deepEqual(p(result.state, 'S').pos, c(14, 7));
  assert.equal(result.state.teams.A.rerolls, 0);
});

test('Kick Team-mate inherits Swoop travel re-rolls and the separate Swoop landing re-roll', () => {
  const input: PlayerActionInput = { ...ttm, action: 'special', special: 'kickTeamMate' };
  const result = runScripted(scene(1), input, [6, 3, 1, 4, 1, 5], ['x+', 'keep', 'team', 'skill']);
  assert.equal(result.status, 'completed', result.error);
  assert.deepEqual(p(result.state, 'S').pos, c(17, 7));
  assert.equal(p(result.state, 'S').stance, 'standing');
  assert.equal(result.state.teams.A.rerolls, 0);
  assert.ok(result.events.some(({ text }) => /uses Swoop to re-roll/.test(text)));
});

test('revision 4 Swoop keeps its grouped dice record and offers no travel re-roll decision', () => {
  const result = runScripted(scene(2, 4), ttm, [6, 3, 2, 6], ['x+']);
  assert.equal(result.status, 'completed', result.error);
  assert.deepEqual(p(result.state, 'S').pos, c(15, 7));
  assert.equal(result.state.teams.A.rerolls, 2);
  assert.deepEqual(result.events.find(({ text }) => /swoops from/.test(text))?.dice, [{ kind: 'd6', faces: [3, 2] }]);
});
