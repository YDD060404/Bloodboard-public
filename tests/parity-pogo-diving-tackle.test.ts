/**
 * Parity: Pogo (p.133 / FFB) ignores all negative modifiers on its Agility Test, so a Diving Tackle (a −2 applied
 * after the roll) is never offered against a Pogo. An otherwise identical Leap (and a Dodge) still offers it.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { planAction, type PlayerActionInput } from '../src/engine/index';
import { c, p, Pos, runScripted } from './helpers';

function base(skill: 'pogo' | 'leap') {
  const b = new Pos();
  b.add('A', 'human', 'lineman', c(10, 7), { id: 'A1', ag: 3, extraSkills: [{ id: skill }] });
  b.add('B', 'orc', 'lineman', c(11, 7), { id: 'B1', extraSkills: [{ id: 'divingTackle' }] });
  b.ball(c(1, 1));
  return b.start();
}
const jump = (kind: 'pogo' | 'leap'): PlayerActionInput => ({ kind: 'playerAction', playerId: 'A1', action: 'move', path: [{ to: c(8, 7), kind }] });
const dodge: PlayerActionInput = { kind: 'playerAction', playerId: 'A1', action: 'move', path: [{ to: c(9, 7), kind: 'step' }] };

test('Pogo: no Diving Tackle candidate is offered; a 3 lands the Pogo', () => {
  const s = base('pogo');
  const asked: string[] = [];
  const r = runScripted(s, jump('pogo'), [3], (req) => (asked.push(req.type), req.type === 'divingTackle' ? 'B1' : req.options[0].id));
  assert.equal(r.status, 'completed', r.events.map((e) => e.text).join('\n'));
  assert.ok(!asked.includes('divingTackle'), `asked ${asked.join(',')}`);
  assert.deepEqual(p(r.state, 'A1').pos, c(8, 7));
  assert.deepEqual(p(r.state, 'B1').pos, c(11, 7));
  assert.equal(p(r.state, 'B1').stance, 'standing');
  const plan = planAction(s, jump('pogo'));
  assert.ok(plan.ok, plan.errors.join());
  assert.equal(plan.steps[0].extra?.pIfDivingTackle, undefined, 'the preview shows no Diving Tackle risk for Pogo');
});

test('Pogo control: an equivalent Leap still offers Diving Tackle (3 −1 Leap → 4+ passes on a 4; −2 fails it)', () => {
  const s = base('leap');
  const r = runScripted(s, jump('leap'), [4, 1, 1], (req) => (req.type === 'divingTackle' ? 'B1' : req.options[0].id));
  assert.equal(r.status, 'turnover', r.events.map((e) => e.text).join('\n'));
  assert.deepEqual(p(r.state, 'B1').pos, c(10, 7));
  assert.equal(p(r.state, 'B1').stance, 'prone');
  assert.notEqual(planAction(s, jump('leap')).steps[0].extra?.pIfDivingTackle, undefined);
});

test('Pogo control: a Dodge by the Pogo player still offers Diving Tackle', () => {
  const s = base('pogo');
  const asked: string[] = [];
  const r = runScripted(s, dodge, [4, 1, 1], (req) => (asked.push(req.type), req.type === 'divingTackle' ? 'B1' : req.options[0].id));
  assert.ok(asked.includes('divingTackle'));
  assert.equal(r.status, 'turnover');
});
