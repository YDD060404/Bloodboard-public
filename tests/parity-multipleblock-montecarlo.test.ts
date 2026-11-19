/**
 * Multiple Block preview = execution (Monte Carlo), after the FFB b53c682 changes (−2 before Dauntless, no target assists,
 * Cheering Fans first target only, both pools rolled and chosen before evaluation, second result only if Standing).
 * Samples real execution with the planner's own decision policy and compares with the exact preview.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_POLICY } from '../src/engine/context';
import { decide, execute, planAction, type GameState, type PlayerActionInput } from '../src/engine/index';
import { makeDecider } from '../src/engine/planner';
import { c, Pos } from './helpers';

function base(st: number, block: boolean) {
  const b = new Pos({ rerollsA: 1 });
  b.s.options.ffbParity = 3; // Historical parity benchmark. The current FAQ assist count has independent fixtures.
  b.add('A', 'human', 'blitzer', c(10, 7), { id: 'A1', st, skills: [...(block ? [{ id: 'block' }] : []), { id: 'tackle' }, { id: 'multipleBlock' }] });
  b.add('B', 'orc', 'lineman', c(11, 6), { id: 'B1' });
  b.add('B', 'orc', 'goblin', c(11, 8), { id: 'B2' });
  b.add('B', 'orc', 'lineman', c(9, 6), { id: 'B3' });
  b.ball(c(1, 1));
  return b.start();
}
const mb: PlayerActionInput = { kind: 'playerAction', playerId: 'A1', action: 'block', path: [], blockTarget: 'B1', blockTarget2: 'B2' };

function sample(state: GameState, runs: number, useTeamRerolls: boolean, seed0: number) {
  const decider = makeDecider({ ...DEFAULT_POLICY, useTeamRerolls });
  let t1 = 0, t2 = 0, to = 0;
  for (let i = 0; i < runs; i++) {
    const s0: GameState = JSON.parse(JSON.stringify(state));
    s0.rng = { seed: (seed0 + i * 7919) >>> 0, counter: 0 };
    let res = execute(s0, mb);
    for (let g = 0; res.status === 'awaitingDecision' && res.decision; g++) {
      if (g > 60) throw new Error('decision loop');
      res = decide(res.state, { requestId: res.decision.id, optionId: decider(res.decision, { s: res.state, steps: [] } as never) });
    }
    if (res.status === 'illegal') throw new Error(res.error);
    const down = (id: string) => { const q = res.state.players.find((p) => p.id === id)!; return q.location !== 'pitch' || q.stance !== 'standing'; };
    if (down('B1')) t1++;
    if (down('B2')) t2++;
    if (res.status === 'turnover') to++;
  }
  return { t1: t1 / runs, t2: t2 / runs, to: to / runs };
}
const close = (label: string, obs: number, p: number, n: number) => {
  const sd = Math.sqrt(Math.max(p * (1 - p), 1e-9) / n);
  assert.ok(Math.abs(obs - p) <= 4.5 * sd + 1e-9, `${label}: simulated ${obs.toFixed(4)} vs exact ${p.toFixed(4)} (n=${n})`);
};

for (const [st, block] of [[5, true], [3, false], [4, true]] as const) {
  test(`Monte Carlo: Multiple Block preview matches execution (ST ${st}, Block ${block})`, () => {
    const s = base(st, block);
    // ST 3 without Block and with Team Re-rolls exceeds the default 60,000-leaf budget (13% reported unresolved — since both
    // pools are rolled and re-roll-decided before either Block is evaluated, and both are evaluated even after the blocker
    // fell); a larger explicit budget makes it exact.
    const plan = planAction(s, mb, st === 3 ? { maxLeaves: 3000000 } : undefined);
    assert.ok(plan.ok, plan.errors.join());
    for (const trr of [false, true]) {
      const sum = (trr ? plan.withTeamRerolls : plan.withoutTeamRerolls)!;
      assert.ok(sum.unresolved < 1e-4, `unresolved ${sum.unresolved}`);
      const n = 3000;
      const o = sample(s, n, trr, trr ? 101 : 202);
      close(`B1 down (TRR ${trr})`, o.t1, sum.pTargetDown, n);
      close(`B2 down (TRR ${trr})`, o.t2, sum.pTarget2Down, n);
      close(`turnover (TRR ${trr})`, o.to, sum.pTurnover, n);
    }
  });
}
