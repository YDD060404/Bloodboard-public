import assert from 'node:assert/strict';
import { test } from 'node:test';
import { solveBallChain } from '../src/engine/ball';
import { createMatch, defaultFormation, newTeamDef, planAction, playerFromRoster, ROSTER_BY_ID, type PlayerActionInput } from '../src/engine/index';
import { c, Pos, runScripted, type Chooser } from './helpers';

const divingCatch = { id: 'divingCatch' };
const first: Chooser = (request) => request.options[0].id;
const pass = (playerId: string): PlayerActionInput => ({ kind: 'playerAction', playerId, action: 'pass', path: [], passTarget: c(8, 7) });

function passingPosition() {
  const b = new Pos();
  b.give(b.add('A', 'human', 'thrower', c(5, 7), { id: 'T' }));
  b.add('A', 'human', 'lineman', c(8, 7), { id: 'R', ag: 2 });
  b.add('A', 'human', 'lineman', c(8, 8), { id: 'D', ag: 2, extraSkills: [divingCatch] });
  b.add('B', 'orc', 'lineman', c(22, 2), { id: 'B' });
  return b.start();
}

test('Diving Catch can take an occupied pass landing before the regular catch', () => {
  const s = passingPosition();
  const dive = runScripted(s, pass('T'), [6, 2], first);
  assert.equal(dive.status, 'completed', dive.error);
  assert.deepEqual(dive.state.ball, { kind: 'held', playerId: 'D' });

  const decline = runScripted(s, pass('T'), [6, 2], (request) => {
    assert.equal(request.type, 'divingCatch');
    return 'none';
  });
  assert.deepEqual(decline.state.ball, { kind: 'held', playerId: 'R' });

  s.options.ffbParity = 3;
  const legacy = runScripted(s, pass('T'), [6, 2]);
  assert.deepEqual(legacy.state.ball, { kind: 'held', playerId: 'R' });
});

test('A failed Diving Catch bounces from the diver square without a separate catch by the receiver', () => {
  const s = passingPosition();
  const dive = runScripted(s, pass('T'), [6, 1, 7], first);
  assert.equal(dive.status, 'turnover');
  assert.deepEqual(dive.state.ball, { kind: 'ground', pos: c(8, 9) });
});

test('Pass forecasts show the actual planned diver and exact chains keep legacy results separately', () => {
  const s = passingPosition();
  const forecast = planAction(s, pass('T'));
  assert.ok(forecast.ok, forecast.errors.join(', '));
  assert.equal(forecast.steps.find((step) => step.kind === 'catch')?.playerId, 'D');
  assert.ok(!forecast.steps.find((step) => step.kind === 'catch')?.mods.some(({ label }) => label.includes('target square')));

  const policy = { useSkillRerolls: false, usePro: false, useTeamRerolls: false };
  const start = { t: 'arrive', sq: c(8, 7), kind: 'passTarget' } as const;
  const modern = solveBallChain(s, start, policy);
  s.options.ffbParity = 3;
  const legacy = solveBallChain(s, start, policy);
  assert.ok(modern.outcomes.some((outcome) => outcome.holder === 'D' && outcome.p >= 5 / 6));
  assert.ok(legacy.outcomes.some((outcome) => outcome.holder === 'R' && outcome.p >= 5 / 6));
});

function kickPosition() {
  function team(roster: 'human' | 'orc') {
    const t = newTeamDef('league', roster, roster, roster);
    for (let i = 1; i <= 11; i++) t.players.push(playerFromRoster(ROSTER_BY_ID[roster], 'lineman', i, `${roster}-${i}`));
    return t;
  }
  const match = createMatch('league', team('human'), team('orc'), { rules: 'introductory' }, 7);
  assert.ok(match.ok, match.errors.join(', '));
  assert.ok(match.state);
  let s = runScripted(match.state!, { kind: 'pregame' }, [5, 2], first).state;
  const kicking = s.match!.kicking!;
  assert.equal(kicking, 'B');
  s = runScripted(s, { kind: 'setupTeam', team: kicking, positions: defaultFormation(s, kicking) }, [], first).state;
  s = runScripted(s, { kind: 'setupTeam', team: 'A', positions: defaultFormation(s, 'A') }, [], first).state;
  assert.equal(s.phase, 'kickoff');
  const [diver, receiver, thrower] = s.players.filter((p) => p.team === 'A' && p.location === 'pitch');
  const kicker = s.players.find((p) => p.team === kicking && p.location === 'pitch' && p.pos && p.pos.x > 13)!;
  diver.pos = c(4, 8);
  diver.skills.push(divingCatch);
  receiver.pos = c(4, 7);
  return { s, kicker, diver, receiver, thrower };
}

test('Diving Catch can take an occupied kick-off landing and bounces from the diver square on failure', () => {
  const { s, kicker, diver } = kickPosition();
  const kick = { kind: 'kickoff', kicker: kicker.id, target: c(2, 7) } as const;
  const chooseDive: Chooser = (request) => {
    assert.equal(request.type, 'divingCatch');
    assert.equal(request.team, 'A');
    return diver.id;
  };
  const caught = runScripted(s, kick, [5, 2, 6], chooseDive);
  assert.equal(caught.status, 'completed', caught.error);
  assert.deepEqual(caught.state.ball, { kind: 'held', playerId: diver.id });
  const failed = runScripted(s, kick, [5, 2, 1, 7], chooseDive);
  assert.equal(failed.status, 'completed', failed.error);
  assert.deepEqual(failed.state.ball, { kind: 'ground', pos: c(4, 9) });
});

test('The kick-off cannot be dived for from across the halfway line in the kicking half', () => {
  const { s, kicker, receiver } = kickPosition();
  const land = c(12, 7);
  const adjacent = c(13, 7);
  const receiving = s.players.find((p) => p.team === 'A' && p.location === 'pitch' && p.pos?.x === land.x && p.pos.y === land.y) ?? receiver;
  const opposing = s.players.find((p) => p.team === 'B' && p.location === 'pitch' && p.pos?.x === adjacent.x && p.pos.y === adjacent.y)
    ?? s.players.find((p) => p.team === 'B' && p.location === 'pitch' && p.id !== kicker.id)!;
  receiving.pos = land;
  opposing.pos = adjacent;
  opposing.skills.push(divingCatch);
  const result = runScripted(s, { kind: 'kickoff', kicker: kicker.id, target: c(10, 7) }, [5, 2, 6]);
  assert.equal(result.status, 'completed', result.error);
  assert.deepEqual(result.state.ball, { kind: 'held', playerId: receiving.id });
});

test('An Accurate Pass caught by Diving Catch earns a Completion before any bounce', () => {
  const { s, kicker, diver, receiver, thrower } = kickPosition();
  const opened = runScripted(s, { kind: 'kickoff', kicker: kicker.id, target: c(2, 7) }, [5, 2, 6], first);
  assert.equal(opened.status, 'completed', opened.error);
  const state = opened.state;
  const positions = new Map([[thrower.id, c(5, 7)], [receiver.id, c(8, 7)], [diver.id, c(8, 8)], [kicker.id, c(22, 2)]]);
  for (const player of state.players) {
    player.pos = positions.get(player.id) ?? null;
    player.location = player.pos ? 'pitch' : 'reserves';
  }
  state.ball = { kind: 'held', playerId: thrower.id };
  const result = runScripted(state, pass(thrower.id), [6, 6], first);
  assert.equal(result.status, 'completed', result.error);
  assert.deepEqual(result.state.ball, { kind: 'held', playerId: diver.id });
  assert.equal(result.state.match!.spp?.[thrower.id]?.completion, 1);
});
