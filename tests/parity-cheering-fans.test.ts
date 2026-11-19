/**
 * Cheering Fans' extra assist goes to the team's first Block of its Turn whatever the Action — FFB b53c682:
 * bb2025 RollMechanic.getTotalAttackerStrength (583-596) adds GameState.getAdditionalAssist(acting team) with no check
 * of the Action, and bb2025 StepBlockRoll (215) removes it once a block is rolled. Before: native gave it to a declared
 * Block Action only (never a Blitz). Control: it is spent by that first Block — the next one has no bonus.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { PlayerActionInput } from '../src/engine/index';
import { Pos, c, runScripted } from './helpers';

const texts = (r: { events: { text: string }[] }) => r.events.map((e) => e.text).join('\n');

test('a Blitz receives the Cheering Fans assist and spends it; a later Block in that Turn does not get it', () => {
  const b = new Pos();
  b.add('A', 'human', 'lineman', c(8, 7), { id: 'A1', skills: [{ id: 'block' }] });
  b.add('A', 'human', 'lineman', c(14, 7), { id: 'A2', skills: [{ id: 'block' }] });
  b.add('B', 'orc', 'lineman', c(11, 7), { id: 'B1', skills: [] });
  b.add('B', 'orc', 'lineman', c(15, 7), { id: 'B2', skills: [] });
  b.ball(c(1, 1));
  const s = b.start();
  s.match = { cheering: [{ team: 'A', turn: s.teams.A.turn, used: false }] } as never;
  const blitz: PlayerActionInput = { kind: 'playerAction', playerId: 'A1', action: 'blitz', path: [{ to: c(9, 7), kind: 'step' }, { to: c(10, 7), kind: 'step' }], blitzTarget: 'B1', blockTarget: 'B1' };
  // ST 3 +1 Cheering v 3 → 2 dice: 3,3 Push.
  const r = runScripted(s, blitz, [3, 3, 3, 3], (q) => q.options[0].id);
  assert.notEqual(r.status, 'illegal', r.error);
  assert.match(texts(r), /Strength 4 vs 3 .*Cheering Fans/);
  assert.equal((r.state.match as unknown as { cheering: { used: boolean }[] }).cheering[0].used, true, 'spent by the Blitz');
  const block: PlayerActionInput = { kind: 'playerAction', playerId: 'A2', action: 'block', path: [], blockTarget: 'B2' };
  const r2 = runScripted(r.state, block, [3, 3, 3], (q) => q.options[0].id);
  assert.notEqual(r2.status, 'illegal', r2.error);
  assert.match(texts(r2), /Strength 3 vs 3 /);
  assert.doesNotMatch(texts(r2), /Cheering Fans/);
});

test('a game saved before this build (no options.ffbParity) keeps its original rule: no Cheering Fans on a Blitz', () => {
  const b = new Pos();
  b.add('A', 'human', 'lineman', c(8, 7), { id: 'A1', skills: [{ id: 'block' }] });
  b.add('B', 'orc', 'lineman', c(11, 7), { id: 'B1', skills: [] });
  b.ball(c(1, 1));
  const s = b.start();
  delete s.options.ffbParity;
  s.match = { cheering: [{ team: 'A', turn: s.teams.A.turn, used: false }] } as never;
  const blitz: PlayerActionInput = { kind: 'playerAction', playerId: 'A1', action: 'blitz', path: [{ to: c(9, 7), kind: 'step' }, { to: c(10, 7), kind: 'step' }], blitzTarget: 'B1', blockTarget: 'B1' };
  const r = runScripted(s, blitz, [3, 3, 3, 3], (q) => q.options[0].id);
  assert.match(texts(r), /Strength 3 vs 3 /);
  assert.equal((r.state.match as unknown as { cheering: { used: boolean }[] }).cheering[0].used, false);
});
