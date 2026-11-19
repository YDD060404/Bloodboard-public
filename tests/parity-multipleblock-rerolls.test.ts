/**
 * Multiple Block re-rolls and result choices as FFB b53c682 bb2025 StepBlockRollMultiple runs them: both pools are
 * rolled first (223-239); the attacker, seeing both, picks which pool to re-roll (each at most once; a Team Re-roll is
 * then spent for the Turn) and chooses the results of the attacker's pools; then the defender chooses for the others
 * (decideNextStep 300-331). Rulebook p.132: both Blocks are made at the same time. Games saved before this build keep
 * the target-by-target order they were played with (roll, re-roll, choose; then the next target).
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { planAction, previewDecision, type DecisionRequest, type ExecutionResult, type GameState, type PlayerActionInput } from '../src/engine/index';
import { Pos, c, runScripted } from './helpers';

const mb: PlayerActionInput = { kind: 'playerAction', playerId: 'A1', action: 'block', path: [], blockTarget: 'B1', blockTarget2: 'B2' };
const texts = (r: ExecutionResult) => r.events.map((e) => e.text);

function base(opts: { b1st?: number; b2st?: number; rerolls?: number } = {}): GameState {
  const b = new Pos({ rerollsA: opts.rerolls ?? 1 });
  b.s.options.ffbParity = 3; // Match the fixed FFB pools before the FAQ restored target assists.
  b.add('A', 'human', 'blitzer', c(10, 7), { id: 'A1', st: 5, skills: [{ id: 'block' }, { id: 'multipleBlock' }] });
  b.add('B', 'orc', 'lineman', c(11, 6), { id: 'B1', ...(opts.b1st ? { st: opts.b1st } : {}) });
  b.add('B', 'orc', 'goblin', c(11, 8), { id: 'B2', ...(opts.b2st ? { st: opts.b2st } : {}) });
  b.ball(c(1, 1));
  return b.start();
}

test('both pools are rolled before any re-roll; the attacker picks the pool to re-roll with the Team Re-roll', () => {
  const asked: DecisionRequest[] = [];
  // B1: 3 v 3 → 1 die: 1 (Player Down). B2: 3 v 2 → 2 dice: 6,6. Re-roll B1's pool (Team Re-roll): 3 → Push.
  const r = runScripted(base(), mb, [1, 6, 6, 3, 2, 2, 2, 2], (q) => {
    asked.push(q);
    if (q.type === 'reroll' && q.options.some((o) => o.id === 'target:B1')) return 'target:B1';
    if (q.type === 'reroll' && q.options.some((o) => o.id === 'team')) return 'team';
    return q.options[0].id;
  });
  assert.notEqual(r.status, 'illegal', r.error);
  const t = texts(r);
  const i1 = t.findIndex((x) => x === 'Block dice: Player Down.');
  const i2 = t.findIndex((x) => /^Block dice: POW! \/ POW!/.test(x));
  const i3 = t.findIndex((x) => /^Block dice re-rolled: Push Back/.test(x));
  assert.ok(i1 >= 0 && i2 > i1 && i3 > i2, t.join('\n'));
  const pick = asked.find((q) => q.context?.kind === 'multipleBlockDice')!;
  assert.deepEqual(pick.options.map((o) => o.id), ['target:B1', 'target:B2', 'none'], 'both pools are offered, seen together');
  assert.equal(r.state.teams.A.rerolls, 0);
});

for (const revision of [undefined, 1]) test(`revision ${revision ?? 'unversioned'}: the first pool is re-rolled before rolling the second`, () => {
  const s = base();
  if (revision === undefined) delete s.options.ffbParity;
  else s.options.ffbParity = revision;
  // B1: 1 (Player Down) → Team Re-roll: 3 (Push); B2: 6,6.
  const r = runScripted(s, mb, [1, 3, 6, 6, 2, 2, 2, 2], (q) => (q.type === 'reroll' && q.options.some((o) => o.id === 'team') ? 'team' : q.options[0].id));
  assert.notEqual(r.status, 'illegal', r.error);
  const t = texts(r);
  const i3 = t.findIndex((x) => /^Block dice re-rolled: Push Back/.test(x));
  const i2 = t.findIndex((x) => /^Block dice: POW! \/ POW!/.test(x));
  assert.ok(i3 >= 0 && i2 > i3, t.join('\n'));
});

test('the attacker chooses its results before the defender chooses (decideNextStep)', () => {
  const order: string[] = [];
  // B1 ST 4: 3 v 4 → 2 dice, defender chooses. B2 (Goblin ST 2): 3 v 2 → 2 dice, attacker chooses.
  const r = runScripted(base({ b1st: 4, rerolls: 0 }), mb, [3, 6, 6, 3, 2, 2, 2, 2, 2, 2], (q) => {
    if (q.type === 'blockDie') order.push(`${q.team}:${q.context?.defender as string}`);
    return q.options[0].id;
  });
  assert.notEqual(r.status, 'illegal', r.error);
  assert.deepEqual(order, ['A:B2', 'B:B1']);
});

test('legacy game: results are chosen target by target', () => {
  const order: string[] = [];
  const s = base({ b1st: 4, rerolls: 0 });
  delete s.options.ffbParity;
  runScripted(s, mb, [3, 6, 6, 3, 2, 2, 2, 2, 2, 2], (q) => {
    if (q.type === 'blockDie') order.push(`${q.team}:${q.context?.defender as string}`);
    return q.options[0].id;
  });
  assert.deepEqual(order, ['B:B1', 'A:B2']);
});

test('a pool is re-rolled at most once; the other pool may still be re-rolled (bb2025: several Team Re-rolls per Turn)', () => {
  const asked: DecisionRequest[] = [];
  // Two Team Re-rolls. B1: 1 → re-rolled: 1. B2: 1,1 → re-rolled: 3,3. FFB bb2025 sets no once-per-Turn flag
  // (TurnData.setReRollUsed is only called by the bb2016 RollMechanic), so the second pool may use the second one.
  const r = runScripted(base({ rerolls: 2 }), mb, [1, 1, 1, 1, 3, 3, 2, 2, 2, 2, 2, 2, 2, 2], (q) => {
    asked.push(q);
    if (q.type === 'reroll' && q.options.some((o) => o.id === 'target:B1')) return 'target:B1';
    if (q.type === 'reroll' && q.options.some((o) => o.id === 'team')) return 'team';
    return q.options[q.options.length - 1].id;
  });
  assert.notEqual(r.status, 'illegal', r.error);
  assert.equal(r.state.teams.A.rerolls, 0);
  assert.equal(texts(r).filter((x) => x.startsWith('Block dice re-rolled')).length, 2, 'each pool once');
  assert.equal(asked.filter((q) => q.context?.kind === 'multipleBlockDice').length, 1, 'after B1, only B2 is left: its own question');
});

for (const safe of [false, true]) test(`automatic combined re-roll selection: ${safe ? 'keep safe pools' : 're-roll the adverse pool'}`, () => {
  const picks: string[] = [];
  const result = runScripted(base(), mb, [safe ? 3 : 1, 6, 6, 3, 2, 2, 2, 2], (req, state) => {
    const choice = previewDecision(state, req);
    if (req.type === 'reroll') picks.push(choice);
    return choice;
  });
  assert.equal(result.status, 'completed', result.error);
  assert.deepEqual(picks, safe ? ['none'] : ['target:B1', 'team']);
  assert.equal(result.state.teams.A.rerolls, safe ? 1 : 0);
});

test('default Multiple Block analysis includes the Team Re-roll in the turnover probability', () => {
  const plan = planAction(base({ b2st: 3 }), mb);
  assert.ok(plan.ok);
  const enabled = plan.withTeamRerolls!;
  const disabled = plan.withoutTeamRerolls!;
  assert.ok(enabled.pTurnover + enabled.unresolved < disabled.pTurnover,
    `Enabled: ${enabled.pTurnover} (+ ${enabled.unresolved} unresolved); disabled: ${disabled.pTurnover}`);
});
