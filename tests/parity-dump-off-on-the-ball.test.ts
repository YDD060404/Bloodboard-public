import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type DecisionRequest, type ExecutionResult, type PlayerActionInput } from '../src/engine/index';
import { c, p, Pos, runScripted } from './helpers';

const block: PlayerActionInput = { kind: 'playerAction', action: 'block', playerId: 'A1', path: [], blockTarget: 'B1' };
const onBall = [{ id: 'onTheBall' }];

function scene(opts: { attackerMoves?: boolean; markedMover?: boolean; animosity?: boolean; attackerX?: number; multiple?: boolean } = {}) {
  const b = new Pos();
  b.add('A', 'human', 'lineman', c(opts.attackerX ?? 10, 7), { id: 'A1', extraSkills: opts.attackerMoves ? onBall : [] });
  if (!opts.attackerMoves) {
    b.add('A', 'human', 'lineman', c(12, opts.markedMover ? 6 : 5), { id: 'A2', extraSkills: onBall, ma: 1 });
    b.add('A', 'human', 'lineman', c(15, 9), { id: 'A3', extraSkills: onBall });
  }
  const skills = opts.animosity ? [{ id: 'dumpOff' }, { id: 'animosity', keyword: 'all' }] : [{ id: 'dumpOff' }];
  const carrier = b.add('B', 'human', 'lineman', c(11, 7), { id: 'B1', skills });
  b.add('B', 'human', 'lineman', c(13, 8), { id: 'B2' });
  if (opts.multiple) b.add('B', 'human', 'lineman', c(10, 8), { id: 'B3' });
  b.give(carrier);
  return b.start();
}

function answer(req: DecisionRequest) {
  if (req.type === 'dumpOff') return '13,8';
  if (req.type === 'followUp') return 'no';
  if (req.type === 'interceptor') return 'none';
  return req.options[0].id;
}

function assertOrder(r: ExecutionResult, ...matches: RegExp[]) {
  let last = -1;
  for (const match of matches) {
    const at = r.events.findIndex((e, i) => i > last && match.test(e.text));
    assert.ok(at > last, `Missing ${match}: ${r.events.map((e) => e.text).join('\n')}`);
    last = at;
  }
}

test('Blitz movement precedes Dump-off, then On the Ball updates the pass modifiers before the Block dice', () => {
  const state = scene({ attackerX: 9 });
  const r = runScripted(state, { ...block, action: 'blitz', blitzTarget: 'B1', path: [{ to: c(10, 7), kind: 'step' }] }, [6, 6, 6, 6, 2, 2], (req) => {
    if (req.type !== 'onTheBall') return answer(req);
    assert.equal(req.team, 'A');
    if (req.context?.mover === 'A2') return '12,6';
    return req.options.some((o) => o.id === 'A2') ? 'A2' : 'none';
  });
  assert.equal(r.status, 'completed', r.error);
  assert.equal(r.events.find((e) => e.data?.kind === 'pass' && e.data?.outcome)?.data?.modifier, -2);
  assert.deepEqual(r.state.ball, { kind: 'held', playerId: 'B2' });
  assertOrder(r, /moves J8 → K8/, /dumps the ball off/, /uses On the Ball/, /Passing Ability Test .*rolled/, /catches the pass/, /Block dice/);
});

test('An unactivated responder who Falls Over stops further On the Ball moves and does not cause a Turnover (pp.35, 132)', () => {
  const r = runScripted(scene({ markedMover: true }), block, [1, 2, 2, 6, 6, 6, 2, 2], (req) => {
    if (req.type !== 'onTheBall') return answer(req);
    if (req.context?.mover === 'A2') return '12,5';
    assert.ok(req.options.some((o) => o.id === 'A2'), 'no further mover after the fall');
    return 'A2';
  });
  assert.equal(r.status, 'completed', r.error);
  assert.equal(r.state.turn.active, 'A');
  assert.equal(p(r.state, 'A2').stance, 'prone');
  assert.equal(p(r.state, 'B1').stance, 'prone');
  assert.deepEqual(r.state.ball, { kind: 'held', playerId: 'B2' });
  assertOrder(r, /uses On the Ball/, /Falls Over/, /Passing Ability Test .*rolled/, /Block dice/);
});

test('Revision 5 replays an attacker who Falls Over using On the Ball and cannot resolve the pending Block', () => {
  const state = scene({ attackerMoves: true });
  state.options.ffbParity = 5;
  const r = runScripted(state, block, [1, 2, 2, 6, 6], (req) => {
    if (req.type !== 'onTheBall') return answer(req);
    return req.context?.mover ? '9,7' : 'A1';
  });
  assert.equal(r.status, 'turnover', r.error);
  assert.equal(p(r.state, 'A1').stance, 'prone');
  assert.equal(p(r.state, 'B1').stance, 'standing');
  assert.deepEqual(r.state.ball, { kind: 'held', playerId: 'B2' });
  assertOrder(r, /Falls Over/, /Passing Ability Test .*rolled/, /Block cannot continue/);
  assert.ok(!r.events.some((e) => e.dice?.some((d) => d.kind === 'block')));
});

test('Revision 5 replays Multiple Block resolving only the legal target after the attacker moves away', () => {
  const state = scene({ attackerMoves: true, multiple: true });
  state.options.ffbParity = 5;
  p(state, 'A1').skills.push({ id: 'multipleBlock' });
  p(state, 'A1').st = 5;
  const r = runScripted(state, { ...block, blockTarget2: 'B3' }, [6, 6, 6, 6, 2, 2], (req) => {
    if (req.type === 'onTheBall') return req.context?.mover ? '9,7' : 'A1';
    return answer(req);
  });
  assert.equal(r.status, 'completed', r.error);
  assert.deepEqual(p(r.state, 'A1').pos, c(9, 7));
  assert.equal(p(r.state, 'B1').stance, 'standing');
  assert.equal(p(r.state, 'B3').stance, 'prone');
});

test('The interrupted blocker stays in their action while a teammate can respond with On the Ball', () => {
  const state = scene();
  p(state, 'A1').skills.push({ id: 'onTheBall' });
  let choseResponder = false;
  const r = runScripted(state, block, [6, 6, 6, 2, 2], (req) => {
    if (req.type !== 'onTheBall') return answer(req);
    if (req.context?.mover) return '12,4';
    assert.ok(!req.options.some((o) => o.id === 'A1'));
    if (choseResponder) return 'none';
    choseResponder = true;
    return 'A2';
  });
  assert.ok(choseResponder);
  assert.deepEqual(p(r.state, 'A1').pos, c(10, 7));
  assert.deepEqual(p(r.state, 'A2').pos, c(12, 4));
  assert.equal(p(r.state, 'B1').stance, 'prone');
});

test('A Dump-off responder may use Dodge or an active-team re-roll, without using Pro outside an activation', () => {
  for (const reroll of ['skill', 'team'] as const) {
    const state = scene({ markedMover: true });
    state.teams.A.rerolls = 1;
    p(state, 'A2').skills.push({ id: 'dodge' }, { id: 'pro' });
    let asked = false;
    const r = runScripted(state, block, [1, 6, 6, 6, 6, 2, 2], (req) => {
      if (req.type === 'onTheBall') {
        if (req.context?.mover) return '12,5';
        return req.options.some((o) => o.id === 'A2') ? 'A2' : 'none';
      }
      if (req.type === 'reroll' && req.context?.kind === 'dodge') {
        asked = true;
        assert.equal(req.team, 'A');
        assert.deepEqual(req.options.map((o) => o.id), ['skill', 'team', 'none']);
        return reroll;
      }
      if (req.type === 'reroll') return 'none';
      return answer(req);
    });
    assert.ok(asked);
    assert.equal(r.status, 'completed', r.error);
    assert.deepEqual(p(r.state, 'A2').pos, c(12, 5));
    assert.equal(p(r.state, 'A2').usage.dodgeReroll === true, reroll === 'skill');
    assert.equal(r.state.teams.A.rerolls, reroll === 'team' ? 0 : 1);
  }
});

test('The active team can re-roll a failed Dump-off Interception', () => {
  const state = scene();
  state.teams.A.rerolls = 1;
  p(state, 'A2').pos = c(12, 8);
  let asked = false;
  const r = runScripted(state, block, [6, 1, 6, 6, 2, 2], (req) => {
    if (req.type === 'onTheBall') return 'none';
    if (req.type === 'interceptor') return 'A2';
    if (req.type === 'reroll' && req.context?.kind === 'intercept') {
      asked = true;
      assert.equal(req.team, 'A');
      assert.deepEqual(req.options.map((o) => o.id), ['team', 'none']);
      return 'team';
    }
    return answer(req);
  });
  assert.ok(asked);
  assert.equal(r.status, 'completed', r.error);
  assert.equal(r.state.teams.A.rerolls, 0);
  assert.deepEqual(r.state.ball, { kind: 'held', playerId: 'A2' });
});

test('The active team can re-roll Shadowing a mover during an ordinary pass', () => {
  const b = new Pos({ rerollsA: 1 });
  const passer = b.add('A', 'human', 'lineman', c(10, 7), { id: 'A1' });
  b.add('A', 'human', 'lineman', c(13, 7), { id: 'A2' });
  b.add('A', 'human', 'lineman', c(11, 6), { id: 'A3', extraSkills: [{ id: 'shadowing' }, { id: 'pro' }] });
  b.add('B', 'human', 'lineman', c(12, 6), { id: 'B1', extraSkills: onBall });
  b.give(passer);
  const r = runScripted(b.start(), { kind: 'playerAction', action: 'pass', playerId: 'A1', path: [], passTarget: c(13, 7) }, [6, 1, 6, 6, 6], (req) => {
    if (req.type === 'onTheBall') return req.context?.mover ? '12,5' : 'B1';
    if (req.type === 'shadowing') return 'A3';
    if (req.type === 'reroll') {
      assert.equal(req.context?.kind, 'shadowing');
      assert.equal(req.team, 'A');
      assert.deepEqual(req.options.map((o) => o.id), ['team', 'none']);
      return 'team';
    }
    return answer(req);
  });
  assert.equal(r.status, 'completed', r.error);
  assert.deepEqual(p(r.state, 'A3').pos, c(12, 6));
  assert.equal(p(r.state, 'A3').usage.shadowing, 1);
  assert.equal(r.state.teams.A.rerolls, 0);
  assertOrder(r, /uses On the Ball/, /shadows from/, /Passing Ability Test .*rolled/);
});

test('The passer still Marks and may use Tentacles, but cannot displace themselves reacting to On the Ball', () => {
  const b = new Pos();
  const passer = b.add('A', 'human', 'lineman', c(10, 7), { id: 'A1', extraSkills: [{ id: 'divingTackle' }, { id: 'shadowing' }, { id: 'tentacles' }] });
  b.add('A', 'human', 'lineman', c(13, 7), { id: 'A2' });
  b.add('B', 'human', 'lineman', c(11, 7), { id: 'B1', ma: 1, extraSkills: onBall });
  b.give(passer);
  const state = b.start();
  for (const revision of [5, 6]) {
    state.options.ffbParity = revision;
    const seen: string[] = [];
    const r = runScripted(state, { kind: 'playerAction', action: 'pass', playerId: 'A1', path: [], passTarget: c(13, 7) }, [4, 6, 6], (req) => {
      if (req.type === 'onTheBall') return req.context?.mover ? '11,6' : 'B1';
      if (req.type === 'tentacles' || req.type === 'shadowing' || req.type === 'divingTackle') {
        seen.push(req.type);
        return 'none';
      }
      return answer(req);
    });
    assert.deepEqual(seen, revision === 5 ? ['tentacles', 'divingTackle', 'shadowing'] : ['tentacles']);
    assert.equal(r.events.find((e) => e.data?.kind === 'dodge')?.data?.modifier, -1);
    assert.deepEqual(p(r.state, 'A1').pos, c(10, 7));
    assert.deepEqual(r.state.ball, { kind: 'held', playerId: 'A2' });
  }
});

test('Dump-off grants no On the Ball window when declined, when Animosity fails, or in revision 4', () => {
  for (const condition of ['declined', 'animosity', 'revision4'] as const) {
    const state = scene({ animosity: condition === 'animosity' });
    if (condition === 'revision4') state.options.ffbParity = 4;
    const dice = condition === 'declined' ? [6, 2, 2, 6] : condition === 'animosity' ? [1, 6, 2, 2, 6] : [6, 6, 6, 2, 2];
    const r = runScripted(state, block, dice, (req) => {
      assert.notEqual(req.type, 'onTheBall', condition);
      return req.type === 'dumpOff' && condition === 'declined' ? 'no' : answer(req);
    });
    assert.equal(p(r.state, 'B1').stance, 'prone', condition);
  }
});
