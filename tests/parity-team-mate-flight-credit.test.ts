import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMatch, newTeamDef, playerFromRoster, ROSTER_BY_ID, type PlayerActionInput } from '../src/engine/index';
import { c, p, Pos, runScripted } from './helpers';

test('Bullseye is optional after a Superb Throw', () => {
  const b = new Pos();
  b.add('A', 'human', 'ogre', c(10, 7), { id: 'O', extraSkills: [{ id: 'bullseye' }] });
  b.add('A', 'human', 'halfling', c(11, 7), { id: 'H' });
  b.ball(c(2, 2));
  const state = b.start();
  const action: PlayerActionInput = {
    kind: 'playerAction', action: 'ttm', playerId: 'O', path: [], thrownPlayerId: 'H', throwTarget: c(13, 7),
  };
  state.options.ffbParity = 4;
  const apply = runScripted(state, action, [4, 6, 6], (decision) => {
    assert.equal(decision.context?.skill, 'bullseye');
    return 'use';
  });
  assert.deepEqual(p(apply.state, 'H').pos, c(13, 7));
  const decline = runScripted(state, action, [4, 6, 4, 5, 5, 6], ['no']);
  assert.deepEqual(p(decline.state, 'H').pos, c(14, 7));
  state.options.ffbParity = 3;
  const legacy = runScripted(state, action, [4, 6, 6]);
  assert.deepEqual(p(legacy.state, 'H').pos, c(13, 7));
});

test('Swoop and Lethal Flight require the thrown player to start standing and alert', () => {
  const b = new Pos();
  b.add('A', 'human', 'ogre', c(10, 7), { id: 'O' });
  b.add('A', 'human', 'halfling', c(11, 7), { id: 'H', extraSkills: [{ id: 'swoop' }, { id: 'lethalFlight' }] });
  b.add('B', 'orc', 'lineman', c(14, 7), { id: 'E' });
  b.ball(c(2, 2));
  const state = b.start();
  const action: PlayerActionInput = {
    kind: 'playerAction', action: 'ttm', playerId: 'O', path: [], thrownPlayerId: 'H', throwTarget: c(13, 7),
  };
  for (const condition of ['prone', 'stunned', 'distracted'] as const) {
    const thrown = p(state, 'H');
    thrown.stance = condition === 'distracted' ? 'standing' : condition;
    thrown.distracted = condition === 'distracted';
    for (const revision of [4, 3]) {
      state.options.ffbParity = revision;
      const choices: string[] = [];
      const result = runScripted(state, action, [4, 6, 4, 5, 5, 5, 4, 5, 1, 1], (decision) => {
        choices.push(decision.type);
        return decision.type === 'swoop' ? 'scatter' : 'save';
      });
      assert.equal(result.status, 'completed', result.error);
      assert.equal(p(result.state, 'E').stance, 'prone');
      assert.deepEqual(choices, revision === 4 ? [] : ['swoop', 'lethalFlight']);
    }
  }
});

test('a Kick Team-mate collision can earn casualty credit for both the kicker and the kicked player', () => {
  const humans = newTeamDef('league', 'human', 'Humans', 'humans');
  const orcs = newTeamDef('league', 'orc', 'Orcs', 'orcs');
  humans.rerolls = orcs.rerolls = 0;
  const humanPositions = ['ogre', 'halfling', ...Array<string>(9).fill('lineman')];
  humans.players = humanPositions.map((position, index) => playerFromRoster(ROSTER_BY_ID.human, position, index + 1, `human-${index + 1}`));
  orcs.players = Array.from({ length: 11 }, (_, index) => playerFromRoster(ROSTER_BY_ID.orc, 'lineman', index + 1, `orc-${index + 1}`));
  const match = createMatch('league', humans, orcs, { rules: 'introductory' }, 20);
  if (!match.state) throw new Error(match.errors.join());
  const state = match.state;
  state.options.ffbParity = 4;
  state.phase = 'play';
  state.ball = { kind: 'ground', pos: c(2, 2) };
  const kicker = state.players.find((player) => player.defId === 'human-1')!;
  const kicked = state.players.find((player) => player.defId === 'human-2')!;
  const opponent = state.players.find((player) => player.defId === 'orc-1')!;
  kicker.location = kicked.location = opponent.location = 'pitch';
  kicker.pos = c(10, 7);
  kicked.pos = c(11, 7);
  opponent.pos = c(14, 7);
  kicker.skills = [{ id: 'kickTeamMate' }, { id: 'violentInnovator' }];
  opponent.skills = [{ id: 'regeneration' }];
  const action: PlayerActionInput = {
    kind: 'playerAction', action: 'special', special: 'kickTeamMate', playerId: kicker.id, path: [], thrownPlayerId: kicked.id, throwTarget: c(13, 7),
  };
  for (const lethalFlight of [false, true]) {
    kicked.skills = [{ id: 'rightStuff' }, ...(lethalFlight ? [{ id: 'lethalFlight' }] : [])];
    const result = runScripted(state, action, [6, 4, 5, 5, 6, 6, 6, 6, 6, 5, 1, 1], (decision) => decision.options[decision.options.length - 1].id);
    assert.equal(result.status, 'completed', result.error);
    assert.equal(p(result.state, opponent.id).location, 'reserves', 'the opponent Regenerated');
    assert.equal(result.state.match?.spp?.[kicker.id]?.casualty, 1);
    assert.equal(result.state.match?.spp?.[kicked.id]?.casualty, lethalFlight ? 1 : undefined);
  }
});
