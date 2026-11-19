import assert from 'node:assert/strict';
import { test } from 'node:test';
import { passingGrade } from '../src/engine/dice';
import { createMatch, newTeamDef, planAction, playerFromRoster, ROSTER_BY_ID, type ExecutionResult, type PlayerActionInput } from '../src/engine/index';
import { c, p, Pos, runScripted, type Chooser } from './helpers';

function testResult(r: ExecutionResult, kind: string) {
  return r.events.find((event) => event.type === 'roll' && event.data?.kind === kind && event.data?.outcome)?.data?.outcome;
}

const noIntercept: Chooser = (req) => req.type === 'interceptor' ? 'none' : req.options[0].id;

test('The natural face and the PA threshold distinguish a modified 1 from a Fumble', () => {
  assert.equal(passingGrade(1, 1, 4, true), 'fumble', 'natural 1 always fails');
  assert.equal(passingGrade(6, 6, -8, true), 'accurate', 'natural 6 always succeeds');
  assert.equal(passingGrade(2, 1, -2, true), 'fumble', 'modified 0 fails and fumbles');
  assert.equal(passingGrade(2, 1, -1, true), 'accurate', 'modified 1 passes PA 1+');
  assert.equal(passingGrade(2, 2, -1, true), 'fumble', 'modified 1 fails PA 2+');
  assert.equal(passingGrade(3, 3, -1, true), 'inaccurate', 'modified 2 fails without a fumble');
  assert.equal(passingGrade(2, 1, -1, false), 'fumble', 'legacy grades modified 1 before the PA threshold');
});

test('Passing and its preview both use the successful PA 1+ modified 1', () => {
  const b = new Pos();
  const thrower = b.add('A', 'human', 'lineman', c(10, 7), { id: 'T', pa: 1 });
  b.add('B', 'human', 'lineman', c(9, 7), { id: 'M' });
  b.add('A', 'human', 'lineman', c(13, 7), { id: 'R' });
  b.give(thrower);
  const s = b.start();
  const action: PlayerActionInput = { kind: 'playerAction', playerId: 'T', action: 'pass', path: [], passTarget: c(13, 7) };
  const modern = runScripted(s, action, [2, 6], noIntercept);
  assert.equal(testResult(modern, 'pass'), 'accurate');
  assert.deepEqual(modern.state.ball, { kind: 'held', playerId: 'R' });
  const plan = planAction(s, action);
  assert.ok(plan.ok);
  assert.ok(Math.abs((plan.pass?.pAccurate ?? 0) - 5 / 6) < 1e-9);
  s.options.ffbParity = 5;
  const legacy = runScripted(s, action, [2, 5], noIntercept);
  assert.equal(testResult(legacy, 'pass'), 'fumble');
  assert.equal(legacy.status, 'turnover');
  assert.ok(Math.abs((planAction(s, action).pass?.pAccurate ?? 0) - 4 / 6) < 1e-9);
});

test('A PA 1+ Dump-off caught without bouncing is a League Completion', () => {
  const b = new Pos();
  b.add('A', 'human', 'lineman', c(10, 7), { id: 'A1' });
  const thrower = b.add('B', 'human', 'lineman', c(11, 7), { id: 'B1', pa: 1, extraSkills: [{ id: 'dumpOff' }] });
  b.add('B', 'human', 'lineman', c(13, 7), { id: 'R' });
  b.give(thrower);
  const teams = ['A', 'B'].map((id) => {
    const team = newTeamDef('league', 'human', id, id);
    for (let n = 1; n <= 11; n++) team.players.push(playerFromRoster(ROSTER_BY_ID.human, 'lineman', n, `${id}-${n}`));
    return team;
  });
  const match = createMatch('league', teams[0], teams[1], { rules: 'introductory' }, 12345).state?.match;
  if (!match) throw new Error('Could not initialize the League match');
  const s = b.start();
  s.match = match;
  const action: PlayerActionInput = { kind: 'playerAction', playerId: 'A1', action: 'block', path: [], blockTarget: 'B1' };
  const r = runScripted(s, action, [2, 6, 6, 2, 2], (req, state) => {
    if (req.type === 'dumpOff') return '13,7';
    if (req.type === 'followUp') return 'no';
    return noIntercept(req, state);
  });
  assert.equal(r.status, 'completed', r.error);
  assert.equal(testResult(r, 'pass'), 'accurate');
  assert.equal(r.state.match?.spp?.B1.completion, 1);
  assert.deepEqual(r.state.ball, { kind: 'held', playerId: 'R' });
});

test('Throw Team-mate and Kick Team-mate grade a PA 1+ modified 1 as Superb', () => {
  const b = new Pos();
  b.add('A', 'human', 'lineman', c(10, 7), { id: 'T', pa: 1, extraSkills: [{ id: 'throwTeamMate' }, { id: 'kickTeamMate' }] });
  b.add('B', 'human', 'lineman', c(9, 7), { id: 'M' });
  b.add('A', 'human', 'halfling', c(11, 7), { id: 'H' });
  b.ball(c(2, 2));
  const s = b.start();
  const action: PlayerActionInput = { kind: 'playerAction', playerId: 'T', path: [], action: 'ttm', thrownPlayerId: 'H', throwTarget: c(13, 7) };
  for (const input of [action, { ...action, action: 'special', special: 'kickTeamMate' } as const]) {
    const r = runScripted(s, input, [2, 5, 5, 5, 6], noIntercept);
    assert.equal(testResult(r, 'ttm'), 'superb');
    assert.deepEqual(p(r.state, 'H').pos, c(16, 7));
  }
});
