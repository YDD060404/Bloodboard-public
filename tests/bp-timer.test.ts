import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as E from '../src/engine/bp-series';
import { BP_TURN_SECONDS, bpTurnKey, expireBPTurn } from '../src/ui/bp-timer';

function draftUntilBench(series: E.BPSeries): void {
  while (E.currentStep(series)?.kind !== 'bench') expireBPTurn(series, E);
}

test('timeout skips an empty or invalid ban and locks a legal selection', () => {
  const series = E.newSeries('A');
  assert.equal(BP_TURN_SECONDS, 30);
  expireBPTurn(series, E, 'star:griff');
  assert.deepEqual(series.bans.A, ['star:griff']);
  expireBPTurn(series, E, E.FALLBACK_ID);
  assert.deepEqual(series.bans.B, []);
  assert.deepEqual(E.currentStep(series), { team: 'A', kind: 'pick', count: 1 });
});

test('a two-pick turn keeps its clock after a manual pick and auto-fills only its own remaining slot', () => {
  const series = E.newSeries('A');
  expireBPTurn(series, E);
  expireBPTurn(series, E);
  expireBPTurn(series, E);
  const key = bpTurnKey(series, E);
  assert.deepEqual(E.currentStep(series), { team: 'B', kind: 'pick', count: 2 });
  E.choose(series, 'star:griff');
  assert.equal(bpTurnKey(series, E), key);
  expireBPTurn(series, E, 'star:griff');
  assert.deepEqual(series.picks, { A: [E.FALLBACK_ID], B: ['star:griff', E.FALLBACK_ID] });
  assert.deepEqual(E.currentStep(series), { team: 'A', kind: 'pick', count: 2 });
  assert.notEqual(bpTurnKey(series, E), key);
});

test('a valid selection is locked before filling open slots, while a paired star fills both', () => {
  const series = E.newSeries('A');
  expireBPTurn(series, E);
  expireBPTurn(series, E);
  expireBPTurn(series, E);
  expireBPTurn(series, E, 'star:griff');
  assert.deepEqual(series.picks.B, ['star:griff', E.FALLBACK_ID]);
  expireBPTurn(series, E, 'star:crumbleberry+grak');
  assert.deepEqual(series.picks.A, [E.FALLBACK_ID, 'star:crumbleberry+grak']);
  assert.equal(E.pickedCount(series, 'A'), 3);
});

test('bench options each get a new timer, even when only one team is still taking turns', () => {
  const series = E.newSeries('A');
  draftUntilBench(series);
  const initial = E.currentStep(series)!.team;
  const key = bpTurnKey(series, E);
  expireBPTurn(series, E);
  assert.equal(series.passed[initial], true);
  assert.notEqual(bpTurnKey(series, E), key);
  const next = E.currentStep(series)!.team;
  const nextKey = bpTurnKey(series, E);
  expireBPTurn(series, E, 'star:griff');
  assert.equal(E.currentStep(series)?.team, next);
  assert.notEqual(bpTurnKey(series, E), nextKey);
  assert.equal(E.pickedCount(series, next), 8);
  expireBPTurn(series, E);
  assert.equal(bpTurnKey(series, E), null);
  assert.equal(series.phase, 'ready');
  expireBPTurn(series, E, 'star:griff');
  assert.equal(series.phase, 'ready');
});
