import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decide, execute, ScriptedDice, type GameState, type PlayerActionInput } from '../src/engine/index';
import { c, p, Pos, runScripted } from './helpers';

function scene(revision = 4) {
  const b = new Pos();
  b.s.options.ffbParity = revision;
  b.add('A', 'human', 'lineman', c(7, 7), { id: 'bomber', extraSkills: [{ id: 'bombardier' }] });
  b.add('B', 'human', 'lineman', c(10, 7), { extraSkills: [{ id: 'hailMaryPass' }] });
  b.ball(c(2, 2));
  return b.start();
}

const action: PlayerActionInput = {
  kind: 'playerAction', playerId: 'bomber', action: 'special', special: 'bombardier', path: [], bombTarget: c(10, 7),
};

function rethrowDecision(state: GameState) {
  const dice = () => new ScriptedDice([6, 6]);
  const result = execute(state, action, undefined, dice);
  const next = result.decision?.type === 'interceptor'
    ? decide(result.state, { requestId: result.decision.id, optionId: 'none' }, dice)
    : result;
  assert.equal(next.decision?.type, 'bombThrow');
  return next.decision;
}

test('a bomb catcher may rethrow into a legal empty square away from all players', () => {
  const result = runScripted(scene(), action, [6, 6, 6], (decision) => decision.type === 'interceptor' ? 'none' : '13,7');
  assert.equal(result.status, 'completed');
  assert.deepEqual(result.events.find((event) => event.data?.explosion)?.data?.explosion, c(13, 7));
});

test('a catcher with Hail Mary Pass can rethrow a bomb beyond normal range', () => {
  const result = runScripted(scene(), action, [6, 6, 6, 1, 8, 1], (decision) => {
    if (decision.type === 'interceptor') return 'none';
    assert.equal(decision.type, 'bombThrow');
    assert.ok(!decision.options.some((option) => option.id === '25,14'));
    return 'hailMary:25,14';
  });
  assert.equal(result.status, 'completed');
  assert.ok(result.events.some((event) => /throws a bomb \(Hail Mary\)/.test(event.text)));
  assert.deepEqual(result.events.find((event) => event.data?.explosion)?.data?.explosion, c(24, 13));
});

test('Blizzard and historical bomb rethrows retain their target restrictions', () => {
  const historical = rethrowDecision(scene(3));
  const blizzardState = scene();
  blizzardState.weather = 'blizzard';
  const blizzard = rethrowDecision(blizzardState);
  for (const decision of [historical, blizzard]) {
    assert.ok(!decision?.options.some((option) => option.id.startsWith('hailMary:')));
  }
  assert.ok(!historical?.options.some((option) => option.id === '13,7'));
  assert.ok(blizzard?.options.some((option) => option.id === '13,7'));
  assert.ok(!blizzard?.options.some((option) => option.id === '20,7'));
});

for (const interception of [false, true]) {
  test(`a PA dash player chooses a bomb return target after ${interception ? 'intercepting' : 'catching'} and automatically fumbles`, () => {
    const b = new Pos();
    b.s.options.ffbParity = 6;
    b.add('A', 'human', 'lineman', c(7, 7), { id: 'bomber', extraSkills: [{ id: 'bombardier' }] });
    b.add('B', 'human', 'lineman', c(10, 7), { id: 'receiver', pa: null, extraSkills: [{ id: 'pass' }, { id: 'safePass' }] });
    b.ball(c(2, 2));
    const state = b.start();
    const input = interception ? { ...action, bombTarget: c(12, 7) } : action;
    const requests: string[] = [];
    const result = runScripted(state, input, [6, 6, 2, 2], (decision) => {
      if (decision.type === 'interceptor') return interception ? 'receiver' : 'none';
      assert.equal(decision.type, 'bombThrow');
      requests.push(decision.type);
      return '11,7';
    });
    assert.equal(result.status, 'completed');
    assert.deepEqual(requests, ['bombThrow']);
    assert.deepEqual(result.events.find((event) => event.data?.explosion)?.data?.explosion, c(10, 7));
    assert.ok(result.events.some((event) => /rethrow is automatically Fumbled/.test(event.text)));
    assert.equal(result.events.filter((event) => /Passing Ability Test/.test(event.text)).length, 1);
    assert.equal(p(result.state, 'receiver').stance, 'prone');
    assert.deepEqual(result.state.ball, state.ball);

    if (!interception) {
      state.options.ffbParity = 5;
      const old = runScripted(state, input, [6, 6, 2, 2], (decision) => {
        assert.equal(decision.type, 'interceptor');
        return 'none';
      });
      assert.deepEqual(old.events.find((event) => event.data?.explosion)?.data?.explosion, c(10, 7));
      assert.ok(old.events.some((event) => /cannot throw the bomb: it explodes in their hands/.test(event.text)));
    }
  });
}

test('a bomb scattered into the crowd stops rolling and has no on-pitch blast or Throw-in', () => {
  const b = new Pos();
  b.s.options.ffbParity = 6;
  b.add('A', 'human', 'lineman', c(2, 7), { id: 'bomber', extraSkills: [{ id: 'bombardier' }] });
  b.add('B', 'human', 'lineman', c(0, 8), { id: 'boundary' });
  b.ball(c(9, 2));
  const state = b.start();
  for (const x of [0, 1]) {
    const result = runScripted(state, { ...action, bombTarget: c(x, 7) }, [2, ...Array(x + 1).fill(4)]);
    assert.equal(result.status, 'completed');
    assert.equal(result.events.flatMap((event) => event.dice ?? []).filter((die) => die.kind === 'd8').flatMap((die) => die.faces).length, x + 1);
    assert.ok(result.events.some((event) => /explodes harmlessly off the pitch/.test(event.text)));
    assert.ok(!result.events.some((event) => event.data?.explosion || /Throw-in/.test(event.text)));
    assert.equal(p(result.state, 'boundary').stance, 'standing');
    assert.deepEqual(result.state.ball, state.ball);
  }
  state.options.ffbParity = 5;
  const old = runScripted(state, { ...action, bombTarget: c(0, 7) }, [2, 4, 5, 5]);
  assert.deepEqual(old.events.flatMap((event) => event.dice ?? []).filter((die) => die.kind === 'd8'), [{ kind: 'd8', faces: [4, 5, 5] }]);
});

test('Bombardier applies the shared Passing Ability grade to a PA 1+ thrower on a modified 1', () => {
  const b = new Pos();
  b.s.options.ffbParity = 6;
  b.add('A', 'human', 'lineman', c(7, 7), { id: 'bomber', pa: 1, extraSkills: [{ id: 'bombardier' }] });
  b.add('B', 'human', 'lineman', c(7, 8));
  b.ball(c(2, 2));
  const state = b.start();
  const current = runScripted(state, action, [2], (decision) => {
    assert.equal(decision.type, 'interceptor');
    return 'none';
  });
  assert.equal(current.status, 'completed');
  assert.deepEqual(current.events.find((event) => event.data?.explosion)?.data?.explosion, c(10, 7));
  state.options.ffbParity = 5;
  const old = runScripted(state, action, [2, 1, 2, 2]);
  assert.equal(old.status, 'turnover');
  assert.deepEqual(old.events.find((event) => event.data?.explosion)?.data?.explosion, c(7, 7));
});
