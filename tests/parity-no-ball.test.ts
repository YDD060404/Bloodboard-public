/**
 * Parity: No Ball (p.132 / FFB) — the player may not declare a Pass, Hand-off, Secure the Ball or Punt. Move, Block,
 * Blitz and Foul stay legal. Checked at the declaration gate (actionOptions), the input validator and the preview.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { actionOptions, planAction, validateInput, type PlayerActionInput } from '../src/engine/index';
import { c, p, Pos } from './helpers';

/** A1 Human Lineman (+Punt, ±No Ball) at (10,7) next to standing B1 (11,7); B2 Prone at (9,9); the ball loose at (10,3). */
function base(noBall: boolean) {
  const b = new Pos();
  b.add('A', 'human', 'lineman', c(10, 7), { id: 'A1', extraSkills: [{ id: 'punt' }, ...(noBall ? [{ id: 'noBall' }] : [])] });
  b.add('A', 'human', 'lineman', c(10, 8), { id: 'A2' });
  b.add('B', 'orc', 'lineman', c(11, 7), { id: 'B1' });
  b.add('B', 'orc', 'lineman', c(9, 9), { id: 'B2', stance: 'prone' });
  b.ball(c(10, 3));
  return b.start();
}
const key = (o: { action: string; special?: string }) => (o.special ? `special:${o.special}` : o.action);
const enabled = (noBall: boolean) => {
  const s = base(noBall);
  return Object.fromEntries(actionOptions(s, p(s, 'A1')).map((o) => [key(o), o.enabled ? 'ok' : o.reason ?? 'disabled']));
};

test('No Ball: Pass, Hand-off, Secure the Ball and Punt cannot be declared', () => {
  const e = enabled(true);
  assert.match(String(e.pass), /No Ball/);
  assert.match(String(e.handoff), /No Ball/);
  assert.match(String(e.secure), /No Ball/);
  assert.match(String(e['special:punt']), /No Ball/);
});

test('No Ball control: Move, Block, Blitz and Foul stay legal', () => {
  const e = enabled(true);
  for (const k of ['move', 'block', 'blitz', 'foul']) assert.equal(e[k], 'ok', k);
});

test('No Ball control: the same player without No Ball may declare all of them', () => {
  const e = enabled(false);
  for (const k of ['move', 'block', 'blitz', 'foul', 'pass', 'handoff', 'secure', 'special:punt']) assert.equal(e[k], 'ok', `${k}: ${e[k]}`);
});

test('No Ball: the validator and the preview reject the declarations; a Move is still accepted', () => {
  const s = base(true);
  const ins: PlayerActionInput[] = [
    { kind: 'playerAction', playerId: 'A1', action: 'pass', path: [], passTarget: c(10, 8) },
    { kind: 'playerAction', playerId: 'A1', action: 'handoff', path: [], handoffTarget: 'A2' },
    { kind: 'playerAction', playerId: 'A1', action: 'secure', path: [] },
    { kind: 'playerAction', playerId: 'A1', action: 'special', special: 'punt', path: [] } as PlayerActionInput,
  ];
  for (const i of ins) {
    assert.ok(validateInput(s, i).some((m) => /No Ball/.test(m)), `${i.action}: ${validateInput(s, i).join('; ')}`);
    const plan = planAction(s, i);
    assert.equal(plan.ok, false, i.action);
  }
  const mv: PlayerActionInput = { kind: 'playerAction', playerId: 'A1', action: 'move', path: [{ to: c(10, 6), kind: 'step' }] };
  assert.deepEqual(validateInput(s, mv), []);
  assert.ok(planAction(s, mv).ok);
});
