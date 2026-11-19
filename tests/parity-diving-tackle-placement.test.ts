import assert from 'node:assert/strict';
import { test } from 'node:test';
import { planAction, type PlayerActionInput } from '../src/engine/index';
import { c, p, Pos, runScripted } from './helpers';

const dodge: PlayerActionInput = {
  kind: 'playerAction',
  playerId: 'A1',
  action: 'move',
  path: [{ kind: 'step', to: c(9, 7) }],
};

function position(withJumpObstacle = false) {
  const b = new Pos();
  b.add('A', 'human', 'lineman', c(10, 7), { id: 'A1', extraSkills: [{ id: 'leap' }] });
  if (withJumpObstacle) b.add('A', 'human', 'lineman', c(9, 7), { id: 'A2', stance: 'prone' });
  b.add('B', 'orc', 'lineman', c(11, 7), { id: 'B1', extraSkills: [{ id: 'divingTackle' }] });
  b.add('B', 'orc', 'lineman', c(11, 8), { id: 'B2', extraSkills: [{ id: 'shadowing' }] });
  b.ball(c(1, 1));
  return b.start();
}

test('Diving Tackle may place the defender Prone even when the Dodge still succeeds, blocking Shadowing', () => {
  const s = position();
  const decisions: string[] = [];
  const r = runScripted(s, dodge, [6], (req) => {
    decisions.push(req.type);
    return req.type === 'divingTackle' ? 'B1' : 'none';
  });
  assert.equal(r.status, 'completed');
  assert.deepEqual(decisions, ['divingTackle']);
  assert.deepEqual(p(r.state, 'A1').pos, c(9, 7));
  assert.deepEqual(p(r.state, 'B1').pos, c(10, 7));
  assert.equal(p(r.state, 'B1').stance, 'prone');

  const plan = planAction(s, dodge);
  assert.ok(plan.ok);
  assert.ok(Math.abs(plan.withoutTeamRerolls!.pCompleted - 2 / 6) < 1e-12);
});

test('Diving Tackle can follow a final failed Dodge after its reroll', () => {
  const s = position();
  const mover = p(s, 'A1');
  mover.skills.push({ id: 'dodge' });
  const decisions: string[] = [];
  const r = runScripted(s, dodge, [1, 2, 1, 1], (req) => {
    decisions.push(req.type);
    return req.type === 'reroll' ? 'skill' : 'B1';
  });
  assert.equal(r.status, 'turnover');
  assert.deepEqual(decisions, ['reroll', 'divingTackle']);
  assert.deepEqual(p(r.state, 'B1').pos, c(10, 7));
  assert.equal(p(r.state, 'B1').stance, 'prone');
});

test('Dodge may re-roll a success threatened by Diving Tackle before the opposing coach decides', () => {
  const s = position();
  p(s, 'A1').skills.push({ id: 'dodge' });
  const decisions: string[] = [];
  const r = runScripted(s, dodge, [3, 6], (req) => {
    decisions.push(req.type);
    if (req.type === 'reroll') {
      assert.equal(req.team, 'A');
      assert.equal(req.context?.threatenedByDivingTackle, true);
      return 'skill';
    }
    assert.equal(req.team, 'B');
    return 'B1';
  });
  assert.equal(r.status, 'completed');
  assert.deepEqual(decisions, ['reroll', 'divingTackle']);
  assert.equal(p(r.state, 'A1').usage.dodgeReroll, true);
  assert.equal(p(r.state, 'B1').stance, 'prone');
  assert.ok(Math.abs(planAction(s, dodge).withoutTeamRerolls!.pCompleted - 5 / 9) < 1e-12);

  s.options.ffbParity = 5;
  const old = runScripted(s, dodge, [3, 2, 2], ['B1']);
  assert.equal(old.status, 'turnover');
});

test('A successful Jump threatened by Diving Tackle may spend a Team Re-roll before placement', () => {
  const s = position(true);
  s.teams.A.rerolls = 1;
  const input: PlayerActionInput = { ...dodge, path: [{ kind: 'jump', to: c(8, 7) }] };
  const r = runScripted(s, input, [5, 6], (req) => req.type === 'reroll' ? 'team' : 'B1');
  assert.equal(r.status, 'completed');
  assert.equal(r.state.teams.A.rerolls, 0);
  assert.deepEqual(p(r.state, 'A1').pos, c(8, 7));
  assert.deepEqual(p(r.state, 'B1').pos, c(10, 7));
});

test('A Jump that lands allows Diving Tackle; a natural 1 leaves the origin occupied', () => {
  for (const kind of ['jump', 'leap'] as const) {
    const input: PlayerActionInput = { ...dodge, path: [{ kind, to: c(8, 7) }] };
    const s = position(true);
    const r = runScripted(s, input, [2, 1, 1], ['B1']);
    assert.equal(r.status, 'turnover');
    assert.deepEqual(p(r.state, 'A1').pos, c(8, 7));
    assert.deepEqual(p(r.state, 'B1').pos, c(10, 7));
    assert.equal(p(r.state, 'B1').stance, 'prone');

    const origin = runScripted(s, input, [1, 1, 1]);
    assert.equal(origin.status, 'turnover');
    assert.deepEqual(p(origin.state, 'A1').pos, c(10, 7));
    assert.deepEqual(p(origin.state, 'B1').pos, c(11, 7));
    assert.equal(p(origin.state, 'B1').stance, 'standing');
  }
});

test('Existing revision 3 games retain their Diving Tackle decision sequence', () => {
  const s = position();
  s.options = { ...s.options!, ffbParity: 3 };
  const decisions: string[] = [];
  const r = runScripted(s, dodge, [6], (req) => {
    decisions.push(req.type);
    return 'none';
  });
  assert.equal(r.status, 'completed');
  assert.deepEqual(decisions, ['shadowing']);
  assert.deepEqual(p(r.state, 'B1').pos, c(11, 7));
});

test('Break Tackle can protect an otherwise successful Dodge before Diving Tackle is decided', () => {
  const s = position();
  const mover = p(s, 'A1');
  mover.st = 5;
  mover.skills.push({ id: 'breakTackle' });
  const decisions: string[] = [];
  const r = runScripted(s, dodge, [3], (req) => {
    decisions.push(req.type);
    return req.type === 'breakTackle' ? 'use' : 'B1';
  });
  assert.equal(r.status, 'completed');
  assert.deepEqual(decisions, ['breakTackle', 'divingTackle']);
  assert.equal(p(r.state, 'A1').usage.breakTackle, true);
  assert.equal(p(r.state, 'B1').stance, 'prone');

  const declined = runScripted(s, dodge, [3, 1, 1], ['no', 'B1']);
  assert.equal(declined.status, 'turnover');

  const plan = planAction(s, dodge);
  assert.ok(plan.ok);
  assert.ok(Math.abs(plan.withoutTeamRerolls!.pCompleted - 5 / 6) < 1e-12);
  assert.ok(Math.abs((plan.steps[0].extra?.pIfDivingTackle as number) - 5 / 6) < 1e-12);

  s.options = { ...s.options!, ffbParity: 3 };
  assert.equal(runScripted(s, dodge, [3, 1, 1], ['B1']).status, 'turnover');
});

test('Diving Tackle still offers placement after Jordell succeeds regardless of modifiers', () => {
  const s = position();
  p(s, 'A1').star = 'jordell';
  const r = runScripted(s, dodge, [2], (req) => req.type === 'divingTackle' ? 'B1' : req.options[0].id);
  assert.equal(r.status, 'completed', r.error);
  assert.equal(p(r.state, 'B1').stance, 'prone');
});
