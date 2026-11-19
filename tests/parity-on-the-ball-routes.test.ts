import assert from 'node:assert/strict';
import { test } from 'node:test';
import { shortMoves } from '../src/engine/onTheBall';
import type { PlayerActionInput } from '../src/engine/types';
import { c, p, Pos, runScripted } from './helpers';

test('On the Ball lets the coach Jump when there is also a walking route', () => {
  const b = new Pos();
  b.give(b.add('A', 'human', 'thrower', c(5, 7), { id: 'T' }));
  b.add('A', 'human', 'catcher', c(8, 7), { id: 'R' });
  b.add('A', 'human', 'lineman', c(5, 9), { stance: 'prone' });
  b.add('B', 'orc', 'lineman', c(5, 10), { id: 'B', ma: 2, extraSkills: [{ id: 'onTheBall' }] });
  const s = b.start();
  const input: PlayerActionInput = { kind: 'playerAction', playerId: 'T', action: 'pass', path: [], passTarget: c(8, 7) };
  const picked = ['B', '5,8', 'jump'];
  const jumped = runScripted(s, input, [6, 6, 6], (req) => {
    if (req.type === 'interceptor') return 'none';
    assert.equal(req.type, 'onTheBall');
    assert.ok(req.options.filter((option) => option.square).every(({ square }) => Math.abs(square!.y - 10) <= 2));
    if (picked.length === 1) assert.deepEqual(req.options.map((option) => option.id).sort(), ['jump', 'step']);
    return picked.shift()!;
  });
  assert.equal(picked.length, 0);
  assert.equal(jumped.status, 'completed', jumped.error);
  assert.deepEqual(p(jumped.state, 'B').pos, c(5, 8));
  assert.ok(jumped.events.some((event) => /jumps/.test(event.text)));
  assert.ok(!jumped.events.some((event) => /Rush/.test(event.text)));

  s.options.ffbParity = 3;
  const legacy = runScripted(s, input, [6, 6], (req) => req.type === 'interceptor' ? 'none' : req.options.some((o) => o.id === 'B') ? 'B' : '5,8');
  assert.equal(legacy.status, 'completed', legacy.error);
  assert.ok(!legacy.events.some((event) => /jumps/.test(event.text)));
});

test('On the Ball offers Leap and Pogo with their own movement tests and the full three-square budget', () => {
  for (const kind of ['leap', 'pogo'] as const) {
    const b = new Pos();
    b.add('B', 'orc', 'lineman', c(8, 7), { id: 'B', extraSkills: [{ id: 'onTheBall' }, { id: kind }] });
    const s = b.start();
    const moves = shortMoves({ s }, p(s, 'B'), 3, () => true);
    assert.ok(moves.some(({ to, path }) => to.x === 11 && to.y === 7 && path.some((step) => step.kind === kind)));
    assert.ok(moves.every(({ path }) => path.reduce((cost, step) => cost + (step.kind === 'step' ? 1 : 2), 0) <= 3));
  }
});

test('Kick-off On the Ball cannot jump over a player across the half when no in-half jump exists', () => {
  const b = new Pos();
  b.add('B', 'orc', 'lineman', c(13, 5), { id: 'B', extraSkills: [{ id: 'onTheBall' }] });
  b.add('A', 'human', 'lineman', c(12, 6), { stance: 'prone' });
  const s = b.start();
  const receivingHalf = (square: { x: number; y: number }) => square.x >= 13;
  const moves = () => shortMoves({ s }, p(s, 'B'), 2, receivingHalf);
  const boundaryJump = () => moves().some(({ to, path }) => to.x === 13 && to.y === 7 && path.some((step) => step.kind === 'jump'));
  assert.ok(!boundaryJump());
  assert.ok(moves().every(({ path }) => path.every((step) => receivingHalf(step.to))));
  s.players.find((player) => player.team === 'A')!.pos = c(13, 6);
  assert.ok(boundaryJump());
});
