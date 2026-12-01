import { ROSTER_BY_ID, ROSTERS } from './rosters';
import { STAR_BY_ID, STARS, starChoiceKey, starSupported } from './stars';
import { SEVENS_DRAFT, newTeamDef, playerFromRoster, playerFromStar, type TeamDef } from './teams';
import type { SkillRef, TeamId } from './types';

export const SERIES_BUDGET = 3_000_000;
export const STARTERS = SEVENS_DRAFT.minPlayers;
export const ROSTER_MAX = SEVENS_DRAFT.maxPlayers;
export const BENCH_MAX = ROSTER_MAX - STARTERS;
export const REROLL_COST = SEVENS_DRAFT.rerollCost;
export const SUPPRESSOR_COST = 100_000;
export const MAX_REROLLS = SEVENS_DRAFT.maxRerolls;
export const FALLBACK_ID = 'position:snotling:lineman';

interface CardBase {
  id: string;
  name: string;
  cost: number;
  line: boolean;
  slots: 1 | 2;
  max: number;
  ma: number;
  st: number;
  ag: number;
  pa: number | null;
  av: number;
  skills: readonly SkillRef[];
}

export type BPCard = CardBase & (
  | { kind: 'position'; roster: string; rosterName: string; position: string }
  | { kind: 'star'; star: string; stars: readonly string[] }
);

export const BP_POOL: readonly BPCard[] = [
  ...STARS.flatMap((star): BPCard[] => {
    const partner = star.pair ? STAR_BY_ID[star.pair] : undefined;
    if (partner && star.id > partner.id) return [];
    return [{
      ...star,
      id: 'star:' + starChoiceKey(star.id),
      name: partner ? star.name + ' & ' + partner.name : star.name,
      kind: 'star',
      line: false,
      slots: partner ? 2 : 1,
      max: 1,
      star: star.id,
      stars: partner ? [star.id, partner.id] : [star.id],
    }];
  }),
  ...ROSTERS.flatMap(roster => roster.positions.map((position): BPCard => ({
    ...position,
    id: ['position', roster.id, position.id].join(':'),
    kind: 'position',
    roster: roster.id,
    rosterName: roster.name,
    position: position.id,
    line: position.keywords.includes('Lineman'),
    slots: 1,
    max: Number(position.qty.split('-')[1]),
  }))),
];

export const BP_BY_ID: Readonly<Record<string, BPCard>> = Object.fromEntries(BP_POOL.map(card => [card.id, card]));
const FALLBACK_COST = BP_BY_ID[FALLBACK_ID].cost;
export const RESERVE_COST = STARTERS * FALLBACK_COST;

type RoundNumber = 1 | 2 | 3;
type Sides<T> = Record<TeamId, T>;
type DraftAction = 'ban' | 'pick' | 'bench';

export interface BPStep {
  team: TeamId;
  kind: DraftAction;
  count: number;
}

export interface BPMatchResult {
  winner: TeamId;
  score: Sides<number>;
  shootout?: Sides<number>;
}

export interface BPRoundResult extends BPMatchResult {
  round: RoundNumber;
  first: TeamId;
  spent: Sides<number>;
  picks: Sides<string[]>;
  bans: Sides<string[]>;
}

export interface BPSeries {
  round: RoundNumber;
  first: TeamId;
  openingFirst: TeamId;
  phase: 'draft' | 'ready' | 'playing' | 'between' | 'complete';
  step: number;
  stepUsed: number;
  benchTurn: TeamId;
  picks: Sides<string[]>;
  bans: Sides<string[]>;
  rerolls: Sides<number>;
  suppressors: Sides<number>;
  /** Unspent series cash before debiting the draft in progress. */
  budget: Sides<number>;
  locked: string[];
  passed: Sides<boolean>;
  wins: Sides<number>;
  results: BPRoundResult[];
}

const ORDER: readonly BPStep[] = [
  { team: 'A', kind: 'ban', count: 1 },
  { team: 'B', kind: 'ban', count: 1 },
  { team: 'A', kind: 'pick', count: 1 },
  { team: 'B', kind: 'pick', count: 2 },
  { team: 'A', kind: 'pick', count: 2 },
  { team: 'B', kind: 'pick', count: 1 },
  { team: 'B', kind: 'ban', count: 1 },
  { team: 'A', kind: 'ban', count: 1 },
  { team: 'B', kind: 'pick', count: 1 },
  { team: 'A', kind: 'pick', count: 2 },
  { team: 'B', kind: 'pick', count: 2 },
  { team: 'A', kind: 'pick', count: 2 },
  { team: 'B', kind: 'pick', count: 1 },
];

const otherSide = (side: TeamId): TeamId => side === 'A' ? 'B' : 'A';

function newDraft(first: TeamId) {
  return {
    first,
    phase: 'draft' as const,
    step: 0,
    stepUsed: 0,
    benchTurn: first,
    picks: { A: [] as string[], B: [] as string[] },
    bans: { A: [] as string[], B: [] as string[] },
    rerolls: { A: 0, B: 0 },
    suppressors: { A: 0, B: 0 },
    passed: { A: false, B: false },
  };
}

export function newSeries(first: TeamId): BPSeries {
  return {
    ...newDraft(first),
    openingFirst: first,
    round: 1,
    budget: { A: SERIES_BUDGET, B: SERIES_BUDGET },
    locked: [],
    wins: { A: 0, B: 0 },
    results: [],
  };
}

export function currentStep(series: BPSeries): BPStep | null {
  if (series.phase !== 'draft') return null;
  const step = ORDER[series.step];
  if (!step) return {
    team: series.benchTurn,
    kind: 'bench',
    count: ROSTER_MAX - pickedCount(series, series.benchTurn),
  };
  return {
    team: step.team === 'A' ? series.first : otherSide(series.first),
    kind: step.kind,
    count: step.count - series.stepUsed,
  };
}

export function pickedCount(series: BPSeries, team: TeamId): number {
  return series.picks[team].reduce((total, id) => total + BP_BY_ID[id].slots, 0);
}

export function draftSpent(series: BPSeries, team: TeamId): number {
  const gear = series.rerolls[team] * REROLL_COST + (series.suppressors?.[team] ?? 0) * SUPPRESSOR_COST;
  return series.picks[team].reduce((total, id) => total + BP_BY_ID[id].cost, gear);
}

export function remaining(series: BPSeries, team: TeamId): number {
  const pending = series.phase === 'draft' || series.phase === 'ready';
  return series.budget[team] - (pending ? draftSpent(series, team) : 0);
}

export function futureReserve(series: BPSeries): number {
  return series.phase === 'complete' ? 0 : (3 - series.round) * RESERVE_COST;
}

function startersReserve(series: BPSeries, team: TeamId, newSlots = 0): number {
  return Math.max(0, STARTERS - pickedCount(series, team) - newSlots) * FALLBACK_COST;
}

export function choiceError(series: BPSeries, id: string): string | null {
  const step = currentStep(series);
  if (!step) return 'The draft is closed.';
  const card = Object.hasOwnProperty.call(BP_BY_ID, id) ? BP_BY_ID[id] : undefined;
  if (!card) return 'Unknown player.';
  if (series.locked.includes(id)) return 'Used in an earlier game.';
  if (series.bans.A.includes(id) || series.bans.B.includes(id)) return 'Banned for this game.';
  const ours = series.picks[step.team];
  const theirs = series.picks[otherSide(step.team)];

  if (step.kind === 'ban') {
    if (card.line) return 'Lineman positions cannot be banned.';
    if (ours.includes(id) || theirs.includes(id)) return 'Already picked for this game.';
    return null;
  }
  if (card.kind === 'star' && card.stars.some(star => !starSupported(star))) return 'This Star Player’s special rule is unavailable.';
  if (!card.line && (ours.includes(id) || theirs.includes(id))) return 'Already picked for this game.';
  if (ours.filter(pick => pick === id).length >= card.max) return 'Position quantity limit reached.';
  if (card.slots > step.count) return 'This pair needs two open slots in the current pick.';
  if (remaining(series, step.team) < card.cost + futureReserve(series) + startersReserve(series, step.team, card.slots)) {
    return 'Keep enough cash for seven players in this and every remaining game.';
  }
  return null;
}

function advanceDraft(series: BPSeries, step: BPStep, used: number): void {
  if (used === step.count) {
    series.step += 1;
    series.stepUsed = 0;
  } else {
    series.stepUsed += used;
  }
}

function advanceBench(series: BPSeries, from: TeamId): void {
  const eligible = (team: TeamId) => !series.passed[team] && pickedCount(series, team) < ROSTER_MAX;
  const other = otherSide(from);
  if (eligible(other)) series.benchTurn = other;
  else if (eligible(from)) series.benchTurn = from;
  else series.phase = 'ready';
}

export function choose(series: BPSeries, id: string): void {
  const issue = choiceError(series, id);
  if (issue) throw new Error(issue);
  const step = currentStep(series)!;
  if (step.kind === 'ban') {
    series.bans[step.team].push(id);
    advanceDraft(series, step, 1);
    return;
  }
  const card = BP_BY_ID[id];
  series.picks[step.team].push(id);
  if (step.kind === 'bench') advanceBench(series, step.team);
  else advanceDraft(series, step, card.slots);
}

export function skipBan(series: BPSeries): void {
  const step = currentStep(series);
  if (step?.kind !== 'ban') throw new Error('It is not the ban phase.');
  advanceDraft(series, step, 1);
}

export function passBench(series: BPSeries): void {
  const step = currentStep(series);
  if (step?.kind !== 'bench') throw new Error('It is not the bench phase.');
  series.passed[step.team] = true;
  advanceBench(series, step.team);
}

export function rerollError(series: BPSeries, team: TeamId, count: number): string | null {
  if (series.phase !== 'draft' && series.phase !== 'ready') return 'The draft is closed.';
  if (!Number.isInteger(count) || count < 0 || count > MAX_REROLLS) return 'Team Re-rolls: 0–' + MAX_REROLLS + '.';
  const delta = (count - series.rerolls[team]) * REROLL_COST;
  if (remaining(series, team) < delta + futureReserve(series) + startersReserve(series, team)) {
    return 'Keep enough cash for seven players in this and every remaining game.';
  }
  return null;
}

export function setRerolls(series: BPSeries, team: TeamId, count: number): void {
  const issue = rerollError(series, team, count);
  if (issue) throw new Error(issue);
  series.rerolls[team] = count;
}

export function suppressorError(series: BPSeries, team: TeamId, count: number): string | null {
  if (series.phase !== 'draft' && series.phase !== 'ready') return 'The draft is closed.';
  if (!Number.isSafeInteger(count) || count < 0) return 'Loner Suppressants: enter a nonnegative whole number.';
  const delta = (count - (series.suppressors?.[team] ?? 0)) * SUPPRESSOR_COST;
  if (remaining(series, team) < delta + futureReserve(series) + startersReserve(series, team)) {
    return 'Keep enough cash for seven players in this and every remaining game.';
  }
  return null;
}

export function setSuppressors(series: BPSeries, team: TeamId, count: number): void {
  const issue = suppressorError(series, team, count);
  if (issue) throw new Error(issue);
  series.suppressors ??= { A: 0, B: 0 };
  series.suppressors[team] = count;
}

function buildSide(series: BPSeries, side: TeamId): TeamDef {
  const id = ['bp-game', series.round, side].join('-');
  const team = newTeamDef('tournament', undefined, side === 'A' ? 'Blue' : 'Red', id, 'sevens');
  team.bpSeries = true;
  team.play = 'exhibition';
  team.color = side === 'A' ? '#1f4e9c' : '#9f2f43';
  team.rerolls = series.rerolls[side];
  team.budget = draftSpent(series, side);
  team.budgetCustom = true;
  for (const key of series.picks[side]) {
    const card = BP_BY_ID[key];
    if (card.kind === 'star') {
      for (const star of card.stars) {
        const number = team.players.length + 1;
        team.players.push(playerFromStar(star, number, id + '-' + number));
      }
    } else {
      const number = team.players.length + 1;
      const player = playerFromRoster(ROSTER_BY_ID[card.roster], card.position, number, id + '-' + number);
      player.positionId = card.id;
      team.players.push(player);
    }
  }
  return team;
}

export function startRound(series: BPSeries): Sides<TeamDef> {
  if (series.phase !== 'ready') throw new Error('Finish drafting both teams first.');
  const A = buildSide(series, 'A');
  const B = buildSide(series, 'B');
  series.budget.A -= draftSpent(series, 'A');
  series.budget.B -= draftSpent(series, 'B');
  series.locked = [...new Set([...series.locked, ...series.picks.A, ...series.picks.B].filter(id => !BP_BY_ID[id].line))];
  series.phase = 'playing';
  return { A, B };
}

export function finishRound(series: BPSeries, result: BPMatchResult): void {
  if (series.phase !== 'playing') throw new Error('There is no game in progress.');
  if (result.winner !== 'A' && result.winner !== 'B') throw new Error('Every game must have a winner.');
  series.results.push({
    ...result,
    score: { ...result.score },
    ...(result.shootout ? { shootout: { ...result.shootout } } : {}),
    round: series.round,
    first: series.first,
    spent: { A: draftSpent(series, 'A'), B: draftSpent(series, 'B') },
    picks: { A: [...series.picks.A], B: [...series.picks.B] },
    bans: { A: [...series.bans.A], B: [...series.bans.B] },
  });
  series.wins[result.winner] += 1;
  series.phase = series.wins[result.winner] === 2 ? 'complete' : 'between';
}

export function seriesWinner(series: BPSeries): TeamId | null {
  if (series.phase !== 'complete') return null;
  return series.wins.A === 2 ? 'A' : 'B';
}

export function beginNextRound(series: BPSeries, deciderFirst?: TeamId): void {
  if (series.phase !== 'between') throw new Error('There is no next game to draft.');
  if (series.round === 2 && !deciderFirst) throw new Error('Decide who picks first in game three.');
  const first = series.round === 1 ? otherSide(series.openingFirst) : deciderFirst!;
  series.round = series.round === 1 ? 2 : 3;
  Object.assign(series, newDraft(first));
}
