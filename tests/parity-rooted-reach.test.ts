/**
 * Separate audit (Rooted / held in place): routes.reachableSquares must not offer squares to a player the engine will
 * not let move — Rooted (Take Root, p.137). FFB status-bit mapping (e.g. 0x20000) is consumer-side and NOT covered.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { reachableSquares, planAction, type PlayerActionInput } from '../src/engine/index';
import { c, p, Pos, runScripted } from './helpers';

function base(rooted: boolean) {
  const b = new Pos();
  b.add('A', 'human', 'lineman', c(10, 7), { id: 'A1' });
  b.add('B', 'orc', 'lineman', c(20, 7), { id: 'B1' });
  b.ball(c(1, 1));
  const s = b.start();
  if (rooted) p(s, 'A1').rooted = true;
  return s;
}
const mv: PlayerActionInput = { kind: 'playerAction', playerId: 'A1', action: 'move', path: [{ to: c(11, 7), kind: 'step' }] };

test('Rooted: no reachable squares, and the engine refuses the move', () => {
  const s = base(true);
  assert.deepEqual(reachableSquares(s, 'A1'), []);
  const r = runScripted(s, mv, []);
  assert.match(r.events.map((e) => e.text).join('\n'), /Rooted and cannot move/);
  assert.deepEqual(p(r.state, 'A1').pos, c(10, 7), 'execution does not move a Rooted player');
});

test('Rooted control: the same player not Rooted reaches squares', () => {
  const s = base(false);
  assert.ok(reachableSquares(s, 'A1').length > 0);
  assert.ok(planAction(s, mv).ok);
});
