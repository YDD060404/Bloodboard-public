import assert from 'node:assert/strict';
import { test } from 'node:test';
import { previewDecision, type ExecutionResult, type PlayerActionInput } from '../src/engine/index';
import { c, Pos, runScripted } from './helpers';

const pass = (x: number): PlayerActionInput => ({ kind: 'playerAction', action: 'pass', playerId: 'A1', path: [], passTarget: c(x, 7) });
const testOutcome = (r: ExecutionResult, kind: string) =>
  r.events.filter((event) => event.type === 'roll' && event.data?.kind === kind && typeof event.data.outcome === 'string').pop()?.data?.outcome;

test('Accurate can be declined after seeing the die and chosen independently on the re-roll', () => {
  const b = new Pos();
  const thrower = b.add('A', 'human', 'thrower', c(10, 7), { id: 'A1', pa: 3, skills: [{ id: 'accurate' }, { id: 'pass' }] });
  b.add('A', 'human', 'lineman', c(13, 7), { id: 'A2' });
  b.give(thrower);
  const state = b.start();
  const order: string[] = [];
  const r = runScripted(state, pass(13), [2, 2, 6], (req, pending) => {
    order.push(req.type);
    if (req.type === 'reroll') return 'skill';
    assert.equal(req.context?.skillModifier, true);
    assert.equal(req.context?.natural, 2);
    return order.length === 1 ? req.options[req.options.length - 1].id : previewDecision(pending, req);
  });
  assert.deepEqual(order, ['skill', 'reroll', 'skill']);
  assert.equal(testOutcome(r, 'pass'), 'accurate');
  assert.deepEqual(r.state.ball, { kind: 'held', playerId: 'A2' });
  state.options.ffbParity = 4;
  const old = runScripted(state, pass(13), [2, 6]);
  assert.equal(testOutcome(old, 'pass'), 'accurate');
});

test('Accurate and Nerves of Steel can be combined or declined to produce all three pass results', () => {
  const b = new Pos();
  const thrower = b.add('A', 'human', 'thrower', c(10, 7), { id: 'A1', pa: 3, skills: [{ id: 'accurate' }, { id: 'nervesOfSteel' }] });
  b.add('A', 'human', 'lineman', c(13, 7), { id: 'A2' });
  b.add('B', 'human', 'lineman', c(9, 6), { id: 'B1' });
  b.add('B', 'human', 'lineman', c(9, 8), { id: 'B2' });
  b.give(thrower);
  const state = b.start();
  for (const [choice, dice, expected] of [
    ['Apply Nerves of Steel and Accurate', [3, 6], 'accurate'],
    ['Apply Accurate', [3, 5, 4, 2, 8], 'inaccurate'],
    ['Decline the optional modifiers', [3, 5], 'fumble'],
  ] as const) {
    const r = runScripted(state, pass(13), [...dice], (req) => {
      if (req.type === 'interceptor') return 'none';
      const option = req.options.find((o) => o.label === choice);
      if (!option) throw new Error(req.options.map((o) => o.label).join(', '));
      return option.id;
    });
    assert.equal(testOutcome(r, 'pass'), expected);
  }
});

test('Cannoneer is optional on a Long Pass', () => {
  const b = new Pos();
  const thrower = b.add('A', 'human', 'thrower', c(10, 7), { id: 'A1', pa: 3, skills: [{ id: 'cannoneer' }] });
  b.add('A', 'human', 'lineman', c(18, 7), { id: 'A2' });
  b.give(thrower);
  const r = runScripted(b.start(), pass(18), [4, 6], (req) => {
    assert.match(req.options[0].label, /Cannoneer/);
    return req.options[0].id;
  });
  assert.equal(testOutcome(r, 'pass'), 'accurate');
});

test('Strong Arm can change a Subpar Throw to Superb and can be declined', () => {
  const b = new Pos();
  b.add('A', 'human', 'ogre', c(10, 7), { id: 'A1', pa: 4, skills: [{ id: 'throwTeamMate' }, { id: 'strongArm' }] });
  b.add('A', 'human', 'halfling', c(11, 7), { id: 'A2' });
  b.ball(c(2, 2));
  const action: PlayerActionInput = { kind: 'playerAction', playerId: 'A1', action: 'ttm', path: [], thrownPlayerId: 'A2', throwTarget: c(13, 7) };
  const state = b.start();
  for (const [apply, expected] of [[true, 'superb'], [false, 'subpar']] as const) {
    const r = runScripted(state, action, [3, 5, 5, 5, 6], (req) => {
      assert.equal(req.context?.natural, 3);
      assert.match(req.options[0].label, /Strong Arm/);
      return req.options[apply ? 0 : 1].id;
    });
    assert.equal(testOutcome(r, 'ttm'), expected);
  }
});

test('Two Heads and the later Diving Tackle decision see the same chosen modifier', () => {
  const b = new Pos();
  b.add('A', 'human', 'lineman', c(10, 7), { id: 'A1', extraSkills: [{ id: 'twoHeads' }] });
  b.add('B', 'human', 'lineman', c(9, 7), { id: 'B1', extraSkills: [{ id: 'divingTackle' }] });
  b.ball(c(2, 2));
  const state = b.start();
  const input: PlayerActionInput = { kind: 'playerAction', playerId: 'A1', action: 'move', path: [{ to: c(11, 7), kind: 'step' }] };
  for (const apply of [true, false]) {
    const r = runScripted(state, input, [4, 2, 2], (req) => {
      if (req.type === 'skill') return req.options[apply ? 0 : 1].id;
      assert.equal(req.type, 'divingTackle');
      return 'B1';
    });
    assert.equal(r.status, apply ? 'completed' : 'turnover');
  }
});

test('Only one Prehensile Tail may apply, and its own coach decides before the dodger selects Two Heads', () => {
  const b = new Pos();
  b.add('A', 'human', 'lineman', c(10, 7), { id: 'A1', extraSkills: [{ id: 'twoHeads' }] });
  b.add('B', 'human', 'lineman', c(11, 7), { id: 'B1', extraSkills: [{ id: 'prehensileTail' }] });
  b.add('B', 'human', 'lineman', c(11, 8), { id: 'B2', extraSkills: [{ id: 'prehensileTail' }] });
  b.ball(c(2, 2));
  const state = b.start();
  const input: PlayerActionInput = { kind: 'playerAction', playerId: 'A1', action: 'move', path: [{ to: c(9, 7), kind: 'step' }] };
  const decisions: string[] = [];
  const r = runScripted(state, input, [3], (req) => {
    decisions.push(req.team);
    assert.equal(req.context?.natural, 3);
    return req.options[0].id;
  });
  assert.equal(r.status, 'completed');
  assert.deepEqual(decisions, ['B', 'A']);
  assert.equal(r.events.find((e) => e.data?.kind === 'dodge' && e.data?.outcome)?.data?.modifier, 0);

  const declined = runScripted(state, input, [3], (req) => {
    assert.equal(req.team, 'B');
    return 'no';
  });
  assert.equal(declined.status, 'completed');
});

test('Prehensile Tail is optional on Jump, and Leap still reduces the total only to a minimum of -1', () => {
  const b = new Pos();
  b.add('A', 'human', 'lineman', c(10, 7), { id: 'A1', extraSkills: [{ id: 'leap' }] });
  b.add('A', 'human', 'lineman', c(9, 7), { id: 'A2', stance: 'prone' });
  b.add('B', 'human', 'lineman', c(11, 7), { id: 'B1', extraSkills: [{ id: 'prehensileTail' }] });
  b.ball(c(2, 2));
  const state = b.start();
  for (const kind of ['jump', 'leap'] as const) {
    const input: PlayerActionInput = { kind: 'playerAction', playerId: 'A1', action: 'move', path: [{ kind, to: c(8, 7) }] };
    let asked = false;
    const r = runScripted(state, input, [4], (req) => {
      asked = true;
      assert.equal(req.context?.skill, 'prehensileTail');
      assert.equal(req.team, 'B');
      return 'no';
    });
    assert.equal(r.status, 'completed');
    assert.equal(asked, kind === 'jump');
  }
});
