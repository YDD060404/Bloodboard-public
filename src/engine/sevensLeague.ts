import { eligibleSkills, rollRandomSkill, type SkillCat } from './advancement';
import { journeymenFor, playerValue, teamValue } from './league';
import { matchKey, plagueHireOffer, raisedDead, recordGettingEven } from './spp';
import { SEVENS_DRAFT, playerCategories, teamBudget, teamCost, validateTeamDef, type TeamDef, type TeamPlayerDef } from './teams';
import { ROSTER_BY_ID } from './rosters';
import { playerFromRoster } from './teams';
import type { GameState, TeamId } from './types';

export type SevensDie = (sides: number) => number;
export type SevensAdvancement =
  | { kind: 'primary'; player: string; category: SkillCat; nominees: [string, string, string] }
  | { kind: 'secondary'; category?: SkillCat; skill?: string };

interface ScoutedPlayer {
  player: string;
  roll: number;
  price: number;
}

interface Postgame {
  key: string;
  winnings: number;
  fanRoll?: number;
  eligible: string[];
  journeymen: TeamPlayerDef[];
  specialHires?: Array<{ player: TeamPlayerDef; price: number }>;
  outcome: 'win' | 'loss' | 'draw';
  score: Record<TeamId, number>;
  secondary?: { player: string; category?: SkillCat; choices?: string[]; rolls?: number[][] };
  advancement?: { player: string; skill: string; value: number; selectionRoll?: number };
  offers?: ScoutedPlayer[];
  scoutRolls?: Array<{ player: string; roll: number }>;
}

interface Redraft {
  budget: number;
  retainable: string[];
  hatredRolls: Array<{ player: string; keyword: string; roll: number }>;
  callUps: Array<{ player: string; roll: number }>;
}

export interface SevensLeagueRecord {
  matches: string[];
  /** Wins in the current season. */
  wins: number;
  season: number;
  lastFixture?: { key: string; outcome: Postgame['outcome']; score: Record<TeamId, number>; winnings: number; expensiveMistake?: { roll: number; extra: number[]; loss: number } };
  pending?: Postgame;
  redraft?: Redraft;
}

function copy(t: TeamDef): TeamDef {
  if (t.kind !== 'league' || t.variant !== 'sevens') throw new Error('A Sevens League team is required.');
  return JSON.parse(JSON.stringify(t)) as TeamDef;
}

function die(roll: SevensDie, sides: number): number {
  const face = roll(sides);
  if (!Number.isInteger(face) || face < 1 || face > sides) throw new Error(`Invalid D${sides} result.`);
  return face;
}

function ordered(t: TeamDef): TeamPlayerDef[] {
  return t.players.slice().sort((a, b) => a.number - b.number);
}

export function sevensLeagueTreasury(t: TeamDef): number {
  return t.treasury ?? Math.max(0, teamBudget(t) - teamCost(t).total);
}

/** Record regular earnings, fans and injuries once, before choosing how to advance (rulebook p.95, Spike! pp.12,16). */
export function startSevensPostgame(def: TeamDef, s: GameState, side: TeamId, roll: SevensDie): TeamDef {
  const t = copy(def);
  const m = s.match;
  if (s.variant !== 'sevens' || s.phase !== 'fullTime' || m?.kind !== 'league' || !m.result || m.teamIds[side] !== t.id || m.mirror?.team === side) {
    throw new Error('This saved team must have completed the Sevens League match.');
  }
  const key = matchKey(s);
  const record = (t.sevensLeague ??= { matches: [], wins: 0, season: 1 });
  if (record.matches.includes(key)) throw new Error('This match was already applied.');
  if (record.pending?.key === key) return t;
  if (record.pending || record.redraft) throw new Error('Finish the pending League work first.');

  const actual = m.result.concession?.playedScore ?? m.result.score;
  const stalling = s.log.some((entry) => entry.team === side && entry.events.some((e) => e.rule?.title === 'Stalling' && e.type === 'note'));
  const fans = m.fanFactor ?? m.dedicatedFans;
  const winnings = ((fans.A + fans.B) / 2 + actual[side] + (stalling ? 0 : 1)) * 10_000;
  t.treasury = sevensLeagueTreasury(t) + winnings;
  let fanRoll: number | undefined;
  if (m.result.winner) {
    fanRoll = die(roll, 6);
    if (m.result.winner === side) {
      record.wins++;
      if (fanRoll >= t.dedicatedFans) t.dedicatedFans = Math.min(SEVENS_DRAFT.maxFans, t.dedicatedFans + 1);
    } else if (fanRoll < t.dedicatedFans) t.dedicatedFans = Math.max(1, t.dedicatedFans - 1);
  }

  const participants = s.players.filter((p) => p.team === side);
  const permanent = participants.filter(p => !p.star && !p.mercenary && !p.journeyman);
  t.players = t.players.filter((p) => !permanent.some((q) => q.defId === p.id && (q.casualtyResult === 'Dead' || q.casualtyResult === 'Eaten')));
  for (const p of t.players) {
    const played = permanent.find(q => q.defId === p.id);
    if (played && m.played?.includes(played.id) && p.sevensPlayedSeason !== record.season) {
      p.sevensPlayedSeason = record.season;
      p.sevensSeasons = (p.sevensSeasons ?? 0) + 1;
    }
    p.unavailable = (played?.location === 'cas' && played.casualtyResult === 'Seriously Hurt') || undefined;
    if (played) recordGettingEven(p, played);
  }
  const eligible = ordered(t).filter((p) => !permanent.some((q) => q.defId === p.id && q.location === 'cas')).map((p) => p.id);
  const journeymen = journeyCandidates(def, s, side);
  eligible.push(...journeymen.filter((q) => !participants.some((a) => a.defId === q.id && a.location === 'cas')).map((q) => q.id));
  const roster = t.rosterId ? ROSTER_BY_ID[t.rosterId] : undefined;
  const specialHires: NonNullable<Postgame['specialHires']> = [];
  if (roster) {
    for (const q of raisedDead(s, side)) {
      if (q.casualtyResult === 'Dead' || q.casualtyResult === 'Eaten' || !roster.positions.some((pos) => pos.id === q.raised)) continue;
      const player = playerFromRoster(roster, q.raised!, q.number, `${t.id}-raised-${key}-${q.id}`);
      recordGettingEven(player, q);
      player.unavailable = q.casualtyResult === 'Seriously Hurt' || undefined;
      specialHires.push({ player, price: 0 });
    }
    const plague = plagueHireOffer(t, s, side);
    if (plague) {
      const player = playerFromRoster(roster, plague.position.id, plague.player.number, `${t.id}-plague-${key}-${plague.player.id}`);
      recordGettingEven(player, plague.player);
      player.unavailable = plague.player.casualtyResult === 'Seriously Hurt' || undefined;
      specialHires.push({ player, price: plague.position.cost });
    }
  }
  record.pending = {
    key, winnings, fanRoll, eligible, journeymen, specialHires,
    outcome: m.result.winner === side ? 'win' : m.result.winner ? 'loss' : 'draw', score: { ...m.result.score },
  };
  return t;
}

function journeyCandidates(def: TeamDef, s: GameState, side: TeamId): TeamPlayerDef[] {
  const roster = def.rosterId ? ROSTER_BY_ID[def.rosterId] : undefined;
  if (!roster) return [];
  return journeymenFor(def).flatMap((q) => {
    const played = s.players.find((p) => p.team === side && p.defId === q.id && p.journeyman && s.match?.played?.includes(p.id));
    if (!played || played.casualtyResult === 'Dead' || played.casualtyResult === 'Eaten') return [];
    const candidate = playerFromRoster(roster, q.positionId!, q.number, q.id);
    recordGettingEven(candidate, played);
    candidate.unavailable = played.casualtyResult === 'Seriously Hurt' || undefined;
    return [candidate];
  });
}

export function sevensPostgamePlayers(t: TeamDef): TeamPlayerDef[] {
  return [...t.players, ...(t.sevensLeague?.pending?.journeymen ?? [])];
}

export const sevensSkills = (p: TeamPlayerDef, cat: SkillCat): string[] => eligibleSkills(p, cat).filter((id) => id !== 'leader' && id !== 'pro');

export function sevensAdvancementCategories(t: TeamDef, p: TeamPlayerDef, mode: 'primary' | 'secondary'): SkillCat[] {
  return playerCategories(t, p)[mode].filter((cat) => sevensSkills(p, cat).length >= (mode === 'primary' ? 3 : 1));
}

function newAdvancement(t: TeamDef): Postgame {
  const pending = t.sevensLeague?.pending;
  if (!pending || pending.offers) throw new Error('No Sevens advancement is pending.');
  return pending;
}

/** Randomly pick a casualty-free player before the coach chooses a Secondary category (Spike! p.16). */
export function sevensSecondaryPlayer(def: TeamDef, roll: SevensDie): TeamDef {
  const t = copy(def);
  const p = newAdvancement(t);
  if (p.secondary) return t;
  const choices = sevensPostgamePlayers(t).sort((a, b) => a.number - b.number).filter((q) => p.eligible.includes(q.id) && sevensAdvancementCategories(t, q, 'secondary').length);
  if (!choices.length) throw new Error('No player is eligible for a Secondary skill.');
  p.secondary = { player: choices[die(roll, choices.length) - 1].id };
  return t;
}

/** Persist both p.97 skill rolls before allowing the coach to choose one. */
export function sevensSecondarySkills(def: TeamDef, category: SkillCat, roll: SevensDie): TeamDef {
  const t = copy(def);
  const p = newAdvancement(t);
  const q = sevensPostgamePlayers(t).find((q) => q.id === p.secondary?.player);
  if (!p.secondary || !q || !sevensAdvancementCategories(t, q, 'secondary').includes(category)) throw new Error('Choose an eligible Secondary category.');
  if (p.secondary.choices) throw new Error('The Secondary skill dice have already been rolled.');
  const result = rollRandomSkill({ ...q, skills: [...q.skills, { id: 'pro' }, { id: 'leader' }] }, category, () => die(roll, 6));
  p.secondary.category = category;
  p.secondary.choices = result.choices;
  p.secondary.rolls = result.rolls;
  return t;
}

/** Resolve the skill and roll once per developed roster player for professional offers (Spike! pp.16–17). */
export function sevensAdvance(def: TeamDef, choice: SevensAdvancement | null, roll: SevensDie): TeamDef {
  const t = copy(def);
  const p = newAdvancement(t);
  let player: TeamPlayerDef | undefined;
  let skill: string | undefined;
  let cat: SkillCat | undefined;
  let selectionRoll: number | undefined;
  if (choice?.kind === 'primary') {
    if (p.secondary) throw new Error('The Secondary path has already been started.');
    player = sevensPostgamePlayers(t).find((q) => q.id === choice.player && p.eligible.includes(q.id));
    cat = choice.category;
    if (!player || !sevensAdvancementCategories(t, player, 'primary').includes(cat) || new Set(choice.nominees).size !== 3 || choice.nominees.length !== 3 ||
        !choice.nominees.every((id) => sevensSkills(player!, cat!).includes(id))) throw new Error('Nominate three distinct eligible Primary skills in one category.');
    selectionRoll = die(roll, 3);
    skill = choice.nominees[selectionRoll - 1];
  } else if (choice?.kind === 'secondary') {
    player = sevensPostgamePlayers(t).find((q) => q.id === p.secondary?.player);
    cat = p.secondary?.category;
    skill = choice.skill;
    if (!player || !cat || !skill || !p.secondary?.choices?.includes(skill)) throw new Error('Choose a rolled Secondary skill.');
  } else if (sevensPostgamePlayers(t).some((q) => p.eligible.includes(q.id) && (sevensAdvancementCategories(t, q, 'primary').length || sevensAdvancementCategories(t, q, 'secondary').length))) {
    throw new Error('One eligible player must advance.');
  }

  if (player && skill && choice) {
    const extra = player.advancements?.filter((a) => a.skill).length ?? 0;
    const value = (choice.kind === 'primary' ? 10_000 : 20_000) + (extra ? 10_000 : 0);
    player.skills.push({ id: skill });
    player.advancements = [...(player.advancements ?? []), { kind: choice.kind === 'primary' ? 'randomPrimary' : 'secondary', skill, cat, spp: 0, value,
      ...(p.secondary?.rolls ? { rolls: p.secondary.rolls } : {}) }];
    p.advancement = { player: player.id, skill, value, selectionRoll };
  }

  p.offers = [];
  p.scoutRolls = [];
  for (const q of ordered(t)) {
    const count = q.advancements?.filter((a) => a.skill).length ?? 0;
    if (!count) continue;
    const face = die(roll, 6);
    p.scoutRolls.push({ player: q.id, roll: face });
    if (face <= count) p.offers.push({ player: q.id, roll: face, price: playerValue(t, q) });
  }
  return t;
}

export interface SevensHiring {
  journeymen?: string[];
  specialHires?: string[];
  positions?: string[];
  rerolls?: number;
  assistantCoaches?: number;
  cheerleaders?: number;
  apothecary?: boolean;
}

export function finishSevensPostgame(def: TeamDef, retain: string[], roll: SevensDie, hiring: SevensHiring = {}): TeamDef {
  const t = copy(def);
  const r = t.sevensLeague;
  const p = r?.pending;
  if (!r || !p?.offers) throw new Error('Finish the Sevens advancement before saving the fixture.');
  const chosen = new Set(retain);
  if (chosen.size !== retain.length || retain.some((id) => !p.offers!.some((o) => o.player === id))) throw new Error('Only players with an offer can be retained.');
  const cost = p.offers.filter((o) => chosen.has(o.player)).reduce((total, o) => total + o.price, 0);
  if (cost > sevensLeagueTreasury(t)) throw new Error('The Treasury cannot cover these contracts.');
  t.treasury = sevensLeagueTreasury(t) - cost;
  t.players = t.players.filter((q) => chosen.has(q.id) || !p.offers!.some((o) => o.player === q.id));
  for (const q of t.players) if (chosen.has(q.id)) q.sevensRaise = (q.sevensRaise ?? 0) + 15_000;
  hire(t, p, hiring);
  const expensiveMistake = applyExpensiveMistake(t, roll);
  r.lastFixture = { key: p.key, outcome: p.outcome, score: p.score, winnings: p.winnings, expensiveMistake };
  r.matches.push(p.key);
  delete r.pending;
  return t;
}

function hire(t: TeamDef, p: Postgame, hiring: SevensHiring): void {
  const roster = t.rosterId ? ROSTER_BY_ID[t.rosterId] : undefined;
  if (!roster) throw new Error('Choose a valid Team Roster.');
  let cost = 0;
  for (const pos of hiring.positions ?? []) {
    const position = roster.positions.find((q) => q.id === pos);
    if (!position) throw new Error('That position is not on this Team Roster.');
    const number = nextShirt(t);
    t.players.push(playerFromRoster(roster, pos, number, `${t.id}-hire-${p.key}-${number}`));
    cost += position.cost;
  }
  const chosen = new Set(hiring.journeymen ?? []);
  if (chosen.size !== (hiring.journeymen ?? []).length || [...chosen].some((id) => !p.journeymen.some((q) => q.id === id))) throw new Error('That Journeyman did not play.');
  for (const q of p.journeymen) {
    if (!chosen.has(q.id)) continue;
    const number = nextShirt(t);
    const hired = { ...q, number, id: `${t.id}-journeyman-${p.key}-${number}`,
      sevensSeasons: 1, sevensPlayedSeason: t.sevensLeague?.season };
    t.players.push(hired);
    cost += playerValue(t, hired);
  }
  const specials = new Set(hiring.specialHires ?? []);
  if (specials.size !== (hiring.specialHires ?? []).length || [...specials].some((id) => !p.specialHires?.some((q) => q.player.id === id))) throw new Error('That special recruit is unavailable.');
  for (const q of p.specialHires ?? []) {
    if (!specials.has(q.player.id)) continue;
    t.players.push({ ...q.player, number: nextShirt(t) });
    cost += q.price;
  }
  const staff = { rerolls: hiring.rerolls ?? 0, assistantCoaches: hiring.assistantCoaches ?? 0, cheerleaders: hiring.cheerleaders ?? 0 };
  for (const [key, value] of Object.entries(staff) as Array<[keyof typeof staff, number]>) {
    if (!Number.isInteger(value) || value < 0) throw new Error('Staff and re-rolls can only be added.');
    t[key] += value;
  }
  // Spike! 22 p.9 gives the same price at drafting and during a league.
  cost += staff.rerolls * SEVENS_DRAFT.rerollCost + staff.assistantCoaches * SEVENS_DRAFT.assistantCost + staff.cheerleaders * SEVENS_DRAFT.cheerleaderCost;
  if (hiring.apothecary) {
    if (t.apothecary) throw new Error('The team already has an Apothecary.');
    t.apothecary = true;
    cost += SEVENS_DRAFT.apothecaryCost;
  }
  if (cost > sevensLeagueTreasury(t)) throw new Error('The Treasury cannot cover these hires.');
  t.treasury = sevensLeagueTreasury(t) - cost;
  const errors = validateTeamDef(t).filter((issue) => issue.level === 'error');
  if (errors.length) throw new Error(errors.map((issue) => issue.text).join(' '));
}

function nextShirt(t: TeamDef): number {
  let n = 1;
  while (t.players.some((q) => q.number === n)) n++;
  return n;
}

function applyExpensiveMistake(t: TeamDef, roll: SevensDie): NonNullable<SevensLeagueRecord['lastFixture']>['expensiveMistake'] {
  const treasury = sevensLeagueTreasury(t);
  if (treasury < 100_000) return undefined;
  // Each column from rulebook p.100 lists its D6 results in ascending order.
  const table = ['m-----', 'mm----', 'Mmm---', 'MMmm--', 'CMMmm-', 'CCMMmm'];
  const n = die(roll, 6);
  const kind = table[Math.min(5, Math.floor(treasury / 100_000) - 1)][n - 1];
  const extra: number[] = [];
  if (kind === 'm') {
    extra.push(die(roll, 3));
    t.treasury = treasury - 10_000 * extra[0];
  } else if (kind === 'M') {
    t.treasury = 5_000 * Math.floor(treasury / 10_000);
  } else if (kind === 'C') {
    extra.push(die(roll, 6), die(roll, 6));
    t.treasury = 10_000 * (extra[0] + extra[1]);
  }
  return { roll: n, extra, loss: treasury - sevensLeagueTreasury(t) };
}

/** Heal miss-next-game injuries, roll Emergency Call-ups, and record the season's capped budget (Spike! p.17). */
export function startSevensRedraft(def: TeamDef, roll: SevensDie): TeamDef {
  const t = copy(def);
  const r = t.sevensLeague;
  if (!r?.matches.length || r.pending || r.redraft) throw new Error('Complete all post-game steps before re-drafting.');
  const hatredRolls: Redraft['hatredRolls'] = [];
  const roster = t.rosterId ? ROSTER_BY_ID[t.rosterId] : undefined;
  for (const q of ordered(t)) {
    q.unavailable = undefined;
    const inherent = roster?.positions.find((pos) => pos.id === q.positionId)?.skills ?? [];
    q.skills = q.skills.filter((skill) => {
      if (skill.id !== 'hatred' || !skill.keyword || inherent.some((k) => k.id === 'hatred' && k.keyword === skill.keyword)) return true;
      // Sevens files from before provenance was recorded inferred earned Hatred from the printed position.
      if (q.gettingEven && !q.gettingEven.includes(skill.keyword)) return true;
      const face = die(roll, 6);
      hatredRolls.push({ player: q.id, keyword: skill.keyword, roll: face });
      return face < 4;
    });
    if (q.gettingEven) q.gettingEven = q.gettingEven.filter(keyword => q.skills.some(skill => skill.id === 'hatred' && skill.keyword === keyword));
  }
  const callUps: Redraft['callUps'] = [];
  for (const q of ordered(t)) {
    if (q.advancements?.some((a) => a.skill)) callUps.push({ player: q.id, roll: die(roll, 6) });
  }
  t.players = t.players.filter((q) => !callUps.some((x) => x.player === q.id && x.roll === 1));
  const budget = Math.min(750_000, 600_000 + sevensLeagueTreasury(def) + 10_000 * r.wins);
  t.dedicatedFans = 1;
  r.redraft = { budget, retainable: t.players.map((q) => q.id), callUps, hatredRolls };
  return t;
}

export function sevensRedraftCost(t: TeamDef): number {
  const r = t.sevensLeague?.redraft;
  if (!r) throw new Error('No season re-draft is in progress.');
  return teamValue(t) + (t.dedicatedFans - 1) * SEVENS_DRAFT.fanCost + t.players.filter((q) => r.retainable.includes(q.id)).reduce((cost, q) => cost + 20_000 * (q.sevensSeasons ?? 0), 0);
}

/** Commit the edited re-draft, charging Current Value plus agent fees and preserving carried profiles (rulebook p.106). */
export function finishSevensRedraft(def: TeamDef): TeamDef {
  const t = copy(def);
  const r = t.sevensLeague;
  if (!r?.redraft) throw new Error('No season re-draft is in progress.');
  if (t.players.length < SEVENS_DRAFT.minPlayers || t.players.filter((p) => p.veteran).length !== 1) throw new Error('Re-draft at least seven players with one Veteran.');
  const errors = validateTeamDef(t).filter((e) => e.level === 'error');
  if (errors.length) throw new Error(errors.map((e) => e.text).join(' '));
  const cost = sevensRedraftCost(t);
  if (cost > r.redraft.budget) throw new Error('The team exceeds its re-draft budget.');
  for (const q of t.players) if (!r.redraft.retainable.includes(q.id)) q.sevensSeasons = 0;
  t.treasury = r.redraft.budget - cost;
  r.season++;
  r.wins = 0;
  delete r.redraft;
  return t;
}
