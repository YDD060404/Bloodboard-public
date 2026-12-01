import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  BP_BY_ID, BP_POOL, FALLBACK_ID, RESERVE_COST, REROLL_COST, SERIES_BUDGET, SUPPRESSOR_COST,
  beginNextRound, choiceError, choose, currentStep, draftSpent, finishRound,
  futureReserve, newSeries, passBench, pickedCount, remaining, rerollError,
  seriesWinner, setRerolls, setSuppressors, skipBan, startRound, suppressorError, type BPSeries,
} from '../src/engine/bp-series';
import { planAction, startPlay, validateState, type PlayerActionInput } from '../src/engine/index';
import { createMatch, setupCandidates } from '../src/engine/match';
import { ROSTERS } from '../src/engine/rosters';
import { STARS } from '../src/engine/stars';
import { teamCost } from '../src/engine/teams';
import type { TeamId } from '../src/engine/types';
import { c, runScripted } from './helpers';

const griff = 'star:griff';
const pair = 'star:crumbleberry+grak';
const humanBlitzer = 'position:human:blitzer';
const orcBlitzer = 'position:orc:blitzer';

function fillStarters(s: BPSeries, card = () => FALLBACK_ID): void {
  while (currentStep(s)?.kind !== 'bench') {
    if (currentStep(s)?.kind === 'ban') skipBan(s);
    else choose(s, card());
  }
}

function runFallbackGame(s: BPSeries, winner: TeamId): void {
  fillStarters(s);
  passBench(s);
  passBench(s);
  const squads = startRound(s);
  for (const team of Object.values(squads)) assert.equal(team.players.length, 7);
  finishRound(s, { winner, score: { A: Number(winner === 'A'), B: Number(winner === 'B') } });
}

test('the draft pool keeps origin profiles, every star, and the 15k fallback', () => {
  const ordinary = BP_POOL.filter(c => c.kind === 'position');
  const stars = BP_POOL.filter(c => c.kind === 'star');
  assert.equal(ordinary.length, ROSTERS.reduce((n, r) => n + r.positions.length, 0));
  assert.deepEqual(stars.flatMap(c => c.stars).sort(), STARS.map(c => c.id).sort());
  assert.equal(new Set(BP_POOL.map(c => c.id)).size, BP_POOL.length);
  assert.deepEqual([BP_BY_ID[FALLBACK_ID].cost, BP_BY_ID[FALLBACK_ID].st], [15_000, 1]);
  assert.equal(RESERVE_COST, 105_000);
});

test('ordinary linemen stay available to both seats and in subsequent games', () => {
  const lineman = 'position:orc:lineman';
  const s = newSeries('A');
  fillStarters(s, () => lineman);
  choose(s, lineman);
  choose(s, lineman);
  passBench(s);
  passBench(s);
  startRound(s);
  assert.deepEqual(s.locked, []);
  finishRound(s, { winner: 'A', score: { A: 1, B: 0 } });
  beginNextRound(s);
  skipBan(s);
  skipBan(s);
  assert.equal(choiceError(s, lineman), null);
});

test('two sets of public bans alternate around three and four player picks', () => {
  const s = newSeries('B');
  const order = [];
  while (currentStep(s)?.kind !== 'bench') {
    const step = currentStep(s)!;
    if (!s.stepUsed) order.push([step.team, step.kind, step.count]);
    if (step.kind === 'ban') skipBan(s);
    else choose(s, FALLBACK_ID);
  }
  assert.deepEqual(order, [
    ['B', 'ban', 1], ['A', 'ban', 1], ['B', 'pick', 1], ['A', 'pick', 2],
    ['B', 'pick', 2], ['A', 'pick', 1], ['A', 'ban', 1], ['B', 'ban', 1],
    ['A', 'pick', 1], ['B', 'pick', 2], ['A', 'pick', 2], ['B', 'pick', 2], ['A', 'pick', 1],
  ]);
  assert.deepEqual([pickedCount(s, 'A'), pickedCount(s, 'B')], [7, 7]);
});

test('bans are local, pairs use two slots for one fee and reserves lock by roster entry', () => {
  const s = newSeries('A');
  assert.match(choiceError(s, FALLBACK_ID)!, /cannot be banned/);
  choose(s, griff);
  skipBan(s);
  assert.match(choiceError(s, griff)!, /Banned/);
  assert.match(choiceError(s, pair)!, /two open slots/);
  choose(s, humanBlitzer);
  assert.match(choiceError(s, humanBlitzer)!, /Already picked/);
  choose(s, pair);
  assert.equal(pickedCount(s, 'B'), 2);
  assert.equal(draftSpent(s, 'B'), 250_000);
  const beforeDuplicate = structuredClone(s);
  assert.throws(() => choose(s, humanBlitzer), /Already picked/);
  assert.deepEqual(s, beforeDuplicate);
  choose(s, FALLBACK_ID);
  choose(s, FALLBACK_ID);
  choose(s, FALLBACK_ID);
  assert.match(choiceError(s, pair)!, /Already picked/);
  fillStarters(s);
  choose(s, orcBlitzer);
  assert.match(choiceError(s, orcBlitzer)!, /Already picked/);
  passBench(s);
  passBench(s);
  const squads = startRound(s);
  assert.equal(squads.A.players.length, 8);
  assert.deepEqual(squads.B.players.flatMap(p => p.star ? [p.star] : []), ['crumbleberry', 'grak']);
  assert.equal(teamCost(squads.A).total, draftSpent(s, 'A'));
  assert.equal(teamCost(squads.B).total, draftSpent(s, 'B'));
  assert.deepEqual(new Set(s.locked), new Set([humanBlitzer, orcBlitzer, pair]));
  assert.throws(() => startRound(s), /Finish drafting/);
  finishRound(s, { winner: 'A', score: { A: 1, B: 0 } });
  beginNextRound(s);
  assert.equal(currentStep(s)?.team, 'B');
  assert.equal(choiceError(s, griff), null, 'a game-one ban does not carry over');
  assert.match(choiceError(s, orcBlitzer)!, /earlier game/);
  assert.match(choiceError(s, pair)!, /earlier game/);
});

test('future cash and replacement reserves constrain hires, and a sweep ends the series', () => {
  const s = newSeries('A');
  assert.equal(remaining(s, 'A'), SERIES_BUDGET);
  assert.equal(futureReserve(s), 210_000);
  fillStarters(s);
  assert.equal(remaining(s, 'A'), 2_895_000);
  s.budget.A = 315_000;
  assert.equal(remaining(s, 'A'), 210_000);
  assert.match(choiceError(s, FALLBACK_ID)!, /seven players/);
  assert.match(rerollError(s, 'A', 1)!, /seven players/);
  passBench(s);
  passBench(s);
  startRound(s);
  assert.equal(remaining(s, 'A'), 210_000);
  finishRound(s, { winner: 'A', score: { A: 1, B: 0 } });
  beginNextRound(s);
  assert.equal(futureReserve(s), 105_000);
  runFallbackGame(s, 'A');
  assert.deepEqual(s.wins, { A: 2, B: 0 });
  assert.equal(s.phase, 'complete');
  assert.equal(seriesWinner(s), 'A');
  assert.equal(remaining(s, 'A'), 105_000);
  assert.equal(futureReserve(s), 0);
  assert.throws(() => beginNextRound(s, 'A'), /no next game/);
});

test('a split opens game three, pays independently, and keeps final results', () => {
  const s = newSeries('B');
  runFallbackGame(s, 'B');
  beginNextRound(s);
  runFallbackGame(s, 'A');
  assert.equal(s.phase, 'between');
  assert.throws(() => beginNextRound(s), /picks first/);
  beginNextRound(s, 'B');
  assert.equal(futureReserve(s), 0);
  setRerolls(s, 'A', 2);
  runFallbackGame(s, 'A');
  assert.equal(s.phase, 'complete');
  assert.equal(remaining(s, 'A'), SERIES_BUDGET - 3 * RESERVE_COST - 200_000);
  assert.deepEqual(s.wins, { A: 2, B: 1 });
  assert.equal(seriesWinner(s), 'A');
  assert.deepEqual(s.results.map(r => [r.round, r.first, r.winner]), [[1, 'B', 'B'], [2, 'A', 'A'], [3, 'B', 'A']]);
});

test('equipment is bought separately at 100k, with money held for every mandatory roster', () => {
  const s = newSeries('A');
  assert.equal(REROLL_COST, 100_000);
  assert.equal(SUPPRESSOR_COST, 100_000);
  assert.match(suppressorError(s, 'A', -1)!, /whole number/);
  assert.match(suppressorError(s, 'A', 0.5)!, /whole number/);
  assert.match(suppressorError(s, 'A', 27)!, /seven players/);
  // Legacy drafts had no equipment key.
  Reflect.deleteProperty(s, 'suppressors');
  assert.equal(remaining(s, 'A'), SERIES_BUDGET);
  setRerolls(s, 'A', 1);
  setSuppressors(s, 'A', 2);
  assert.equal(remaining(s, 'A'), SERIES_BUDGET - 300_000);
  assert.equal(remaining(s, 'B'), SERIES_BUDGET);
  runFallbackGame(s, 'A');
  assert.equal(s.results[0].spent.A, 405_000);
  assert.match(suppressorError(s, 'A', 1)!, /closed/);
  beginNextRound(s);
  assert.deepEqual(s.suppressors, { A: 0, B: 0 });
  assert.equal(remaining(s, 'A'), SERIES_BUDGET - 405_000);
});

test('stacked equipment changes actual Loner rolls and exact preview, never a natural 1 or the other team', () => {
  const draft = newSeries('A');
  fillStarters(draft);
  passBench(draft);
  passBench(draft);
  const teams = startRound(draft);
  const lineup = [1, 2, 3, 4, 5, 6, 7];
  const options = { rules: 'introductory', bpOpening: { A: lineup, B: lineup } } as const;
  assert.equal(createMatch('tournament', teams.A, teams.B, { ...options, bpLonerSuppressors: { A: -1, B: 0 } }).ok, false);

  for (const [count, natural, success, side] of [
    [0, 2, false, 'A'], [1, 3, true, 'A'], [2, 2, true, 'A'], [10, 1, false, 'A'],
    [10, 2, true, 'A'], [4, 2, false, 'B'], [0, 6, true, 'A'],
  ] as const) {
    const game = createMatch('tournament', teams.A, teams.B, { ...options, bpLonerSuppressors: { A: count, B: 0 } }).state!;
    assert.ok(game);
    assert.deepEqual(validateState(game), []);
    const runner = game.players.find(p => p.id === side + '1')!;
    runner.skills = [{ id: 'loner', value: 4 }];
    runner.pos = c(4, 5);
    runner.location = 'pitch';
    runner.ma = 1;
    game.turn.active = side;
    game.teams[side].rerolls = 1;
    game.ball = { kind: 'ground', pos: c(10, 5) };
    const state = startPlay(game);
    const input: PlayerActionInput = {
      kind: 'playerAction', playerId: runner.id, action: 'move',
      path: [{ kind: 'step', to: c(5, 5) }, { kind: 'step', to: c(6, 5) }],
    };
    const run = runScripted(state, input, [1, natural, 4, 1, 1], ['team']);
    assert.equal(run.status, success ? 'completed' : 'turnover');
    const log = run.events.find(e => e.text.startsWith('Loner (4+):'));
    assert.match(log?.text ?? '', new RegExp('rolled ' + natural + '(?: \\+| —)'));
    const preview = planAction(state, input, { threshold: 0 });
    const passLoner = (7 - Math.max(2, 4 - (side === 'A' ? count : 0))) / 6;
    const expected = 5 / 6 + (1 / 6) * passLoner * (5 / 6);
    assert.ok(Math.abs((preview.withTeamRerolls?.pCompleted ?? -1) - expected) < 1e-12, 'exact preview uses raw Loner success probability');
  }
});

test('an equipped Swoop preserves the raw Loner face and only re-rolls flight after a passed check', () => {
  const draft = newSeries('A');
  fillStarters(draft);
  passBench(draft);
  passBench(draft);
  const teams = startRound(draft);
  const lineup = [1, 2, 3, 4, 5, 6, 7];
  const game = createMatch('tournament', teams.A, teams.B, {
    rules: 'introductory', bpOpening: { A: lineup, B: lineup }, bpLonerSuppressors: { A: 2, B: 0 },
  }).state!;
  const thrower = game.players.find(p => p.id === 'A1')!;
  const swooper = game.players.find(p => p.id === 'A2')!;
  Object.assign(thrower, { pos: c(6, 5), location: 'pitch', skills: [{ id: 'throwTeamMate' }] });
  Object.assign(swooper, { pos: c(7, 5), location: 'pitch', skills: [{ id: 'rightStuff' }, { id: 'swoop' }, { id: 'loner', value: 4 }] });
  game.ball = { kind: 'ground', pos: c(2, 2) };
  game.teams.A.rerolls = 1;
  const state = startPlay(game);
  const input: PlayerActionInput = {
    kind: 'playerAction', action: 'ttm', playerId: thrower.id, path: [], thrownPlayerId: swooper.id, throwTarget: c(9, 5),
  };
  for (const [natural, rerolled] of [[1, false], [2, true]] as const) {
    const faces = rerolled ? [6, 3, natural, 3, 1, 6] : [6, 3, natural, 1, 6];
    const result = runScripted(state, input, faces, ['x+', 'team']);
    assert.equal(result.status, 'completed', result.error);
    assert.equal(result.events.some(e => e.text.includes('Swoop direction re-rolled')), rerolled);
    const log = result.events.find(e => e.data?.kind === 'loner');
    assert.equal(log?.data?.natural, natural);
    assert.equal(log?.data?.modifier, 2);
    assert.equal(log?.data?.outcome, rerolled ? 'S' : 'F');
  }
});

test('game one can be settled by penalties and no game accepts a draw', () => {
  const s = newSeries('A');
  fillStarters(s);
  passBench(s);
  passBench(s);
  startRound(s);
  assert.throws(() => finishRound(s, { winner: null as never, score: { A: 0, B: 0 } }), /must have a winner/);
  assert.equal(s.phase, 'playing');
  assert.equal(s.results.length, 0);
  finishRound(s, { winner: 'B', score: { A: 0, B: 0 }, shootout: { A: 2, B: 3 } });
  assert.deepEqual(s.wins, { A: 0, B: 1 });
  assert.deepEqual(s.results[0].shootout, { A: 2, B: 3 });
  beginNextRound(s);
  runFallbackGame(s, 'B');
  assert.equal(seriesWinner(s), 'B');
  assert.equal(s.results.length, 2);
});

test('the real Sevens engine accepts a mixed draft with more than four non-linemen and four reserves', () => {
  const s = newSeries('A');
  const names = ['griff', 'varag', 'karla', 'glart', 'rumbelow', 'hakflem', 'morgNThorg'];
  fillStarters(s, () => currentStep(s)?.team === 'A' ? 'star:' + names.shift()! : FALLBACK_ID);
  setRerolls(s, 'A', 1);
  choose(s, humanBlitzer);
  passBench(s);
  while (currentStep(s)?.kind === 'bench') choose(s, FALLBACK_ID);
  assert.equal(pickedCount(s, 'A'), 11);
  assert.equal(s.phase, 'ready');
  const { A, B } = startRound(s);
  const openers = [2, 3, 4, 5, 6, 7, 8];
  const match = createMatch('tournament', A, B, {
    rules: 'full', overtime: true, play: 'exhibition',
    bpOpening: { A: openers, B: [1, 2, 3, 4, 5, 6, 7] },
  }, 51);
  assert.ok(match.ok && match.state, match.errors.join(' | '));
  const game = match.state!;
  assert.equal(game.variant, 'sevens');
  assert.equal(game.players.length, 18);
  assert.equal(game.teams.A.rerolls, 1);
  assert.equal(game.players.filter(p => p.star).length, 7);
  assert.equal(game.players.find(p => p.team === 'A' && p.number === 8)?.position, 'Human Blitzer');
  game.phase = 'driveSetup';
  game.match!.drive = 1;
  assert.deepEqual(setupCandidates(game, 'A').map(player => player.number), openers);
  game.match!.drive = 2;
  assert.equal(setupCandidates(game, 'A').length, 11, 'bench is eligible at the next drive');
});
