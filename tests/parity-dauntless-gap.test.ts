/**
 * Dauntless is not rolled when the defender's ST exceeds the blocker's by 6 or more — FFB b53c682
 * skillbehaviour/mixed/DauntlessBehaviour.java 59 (BB2020/BB2025): strengthInRange = ST < defender ST && ST + 6 > defender
 * ST. Before: a single Block rolled anyway (a 6 succeeded). Control: a gap of 5 is still rolled.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { PlayerActionInput } from '../src/engine/index';
import { Pos, c, runScripted } from './helpers';

const texts = (r: { events: { text: string }[] }) => r.events.map((e) => e.text).join('\n');
const block: PlayerActionInput = { kind: 'playerAction', playerId: 'A1', action: 'block', path: [], blockTarget: 'B1' };

function run(defST: number) {
  const b = new Pos();
  b.add('A', 'human', 'lineman', c(10, 7), { id: 'A1', st: 1, skills: [{ id: 'dauntless' }] });
  b.add('B', 'orc', 'lineman', c(11, 7), { id: 'B1', st: defST, skills: [] });
  b.ball(c(1, 1));
  return runScripted(b.start(), block, [6, 3, 3, 3, 3, 3], (q) => q.options[q.options.length - 1].id);
}

test('gap of 6 (ST 1 v 7): no Dauntless roll', () => {
  const r = run(7);
  assert.notEqual(r.status, 'illegal', r.error);
  assert.doesNotMatch(texts(r), /Dauntless/);
});

test('control: gap of 5 (ST 1 v 6): Dauntless is rolled (6 → matches ST 6)', () => {
  const r = run(6);
  assert.match(texts(r), /Dauntless/);
});
