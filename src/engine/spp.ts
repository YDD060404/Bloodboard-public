/**
 * Star Player Points earned during a League match (p.96): recorded in
 * match.spp by player id, so the interface can add them to the saved League
 * teams after the game. Nothing is recorded in practice positions, previews,
 * or Tournament / Exhibition games (those teams do not advance).
 */
import { BRAWLIN_BRUTES_PAGE, SPP_AWARD, SPP_LABEL, sppAward, worsenedCharacteristic, type SppKind } from './advancement';
import type { Ctx } from './context';
import { ROSTER_BY_ID, type Roster } from './rosters';
import { ffbParity, label } from './state';
import { draftTemplate, playerFromRoster, type TeamDef, type TeamPlayerDef } from './teams';
import type { GameState, MatchState, Player, SppTally, TeamId } from './types';

export const SPP_RULE = { page: 96, title: 'Earning Star Player Points' };

export function awardSpp(ctx: Ctx, p: Player | undefined, kind: SppKind): void {
  const m = ctx.s.match;
  // Star Players never earn Star Player Points (p.148).
  if (!p || !m || m.kind !== 'league' || ctx.s.variant === 'sevens' || ctx.mode === 'plan' || p.star) return;
  const book = (m.spp ??= {});
  const t = (book[p.id] ??= {});
  t[kind] = (t[kind] ?? 0) + 1;
  const rules = ctx.s.teams[p.team].specialRules;
  const n = sppAward(kind, rules);
  const brutes = n !== SPP_AWARD[kind];
  ctx.emit('note', `${label(p)} earns ${n} SPP (${SPP_LABEL[kind]}${brutes ? ", Brawlin' Brutes" : ''}).`, brutes ? { page: BRAWLIN_BRUTES_PAGE, title: "Brawlin' Brutes" } : SPP_RULE, { spp: kind, playerId: p.id });
}

/** Total SPP of one tally (with the team's special rules: Brawlin' Brutes, p.154). */
export function sppTotal(t: SppTally | undefined, specialRules?: readonly string[]): number {
  if (!t) return 0;
  let n = 0;
  for (const k of Object.keys(SPP_AWARD) as SppKind[]) n += (t[k] ?? 0) * sppAward(k, specialRules);
  return n;
}

/** SPP earned in the match by every player (by in-match player id). */
export function matchSpp(m: MatchState | undefined, s?: GameState): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [id, t] of Object.entries(m?.spp ?? {})) {
    const team = s?.players.find((p) => p.id === id)?.team;
    out[id] = sppTotal(t, team ? s?.teams[team].specialRules : undefined);
  }
  return out;
}

/** Identifies a match for its saved teams (dice seed + the two team ids), so its SPP are never added twice (even after Undo). */
export function matchKey(s: GameState): string {
  return `${s.rng.seed}:${s.match?.teamIds.A ?? ''}:${s.match?.teamIds.B ?? ''}`;
}

/** Players of `team` who were set up for at least one Drive of the match (MVP nominees, p.96). */
export function mvpEligible(s: GameState, team: TeamId): Player[] {
  const played = s.match?.played;
  return s.players.filter((p) => p.team === team && !p.star && (played ? played.includes(p.id) : true)).sort((a, b) => a.number - b.number);
}

/** One line of the post-game Star Player Points table. */
export interface PostGameRow {
  id: string;
  defId?: string;
  number: number;
  name: string;
  tally: SppTally;
  total: number;
}

/** Players of `team` who earned SPP in this match (MVP included once rolled), most SPP first. */
export function postGameSpp(s: GameState, team: TeamId): PostGameRow[] {
  const book = s.match?.spp ?? {};
  const rows: PostGameRow[] = [];
  for (const p of s.players) {
    if (p.team !== team) continue;
    const t = book[p.id];
    const total = sppTotal(t, s.teams[team].specialRules);
    if (total > 0) rows.push({ id: p.id, defId: p.defId, number: p.number, name: p.name, tally: { ...t }, total });
  }
  return rows.sort((a, b) => b.total - a.total || a.number - b.number);
}

/** A default MVP nomination: up to six players who played, those who earned the most SPP first, then by number. */
export function defaultMvpNominees(s: GameState, team: TeamId): string[] {
  const earned = matchSpp(s.match, s);
  return mvpEligible(s, team)
    .slice()
    .sort((a, b) => (earned[b.id] ?? 0) - (earned[a.id] ?? 0) || a.number - b.number)
    .slice(0, 6)
    .map((p) => p.id);
}

type DraftPlayer = Pick<TeamPlayerDef, 'id'> & Partial<TeamPlayerDef>;
type SppTeam = Pick<TeamDef, 'rosterId' | 'sppMatches' | 'treasury' | 'variant'> & {
  id?: string;
  players: DraftPlayer[];
};
type UnresolvedLasting = { defId: string; name: string; count: number };

/** Final medical outcomes. Older archives retain a list or only the worst result, without the characteristic D6. */
export function leagueInjuriesFor(player: Player): NonNullable<Player['leagueInjuries']> {
  if (player.casualtyResult === 'Eaten') return [{ result: 'Eaten' }];
  if (player.leagueInjuries?.length) return player.leagueInjuries;
  const results = player.casualtyResults?.length ? player.casualtyResults : player.casualtyResult ? [player.casualtyResult] : [];
  return results.map(result => ({ result }));
}

function lostFromDraft(p: Player, s: GameState): boolean {
  return leagueInjuriesFor(p).some(({ result }) => result === 'Dead' || (result === 'Eaten' && ffbParity(s, 4)));
}

function permanentParticipants(s: GameState, team: TeamId) {
  return s.players.filter(p => p.team === team && p.defId && !p.journeyman && !p.star && !p.mercenary);
}

function survivingDraft<T extends { id: string }>(players: T[], s: GameState, team: TeamId): T[] {
  const dead = new Set(permanentParticipants(s, team).filter(p => lostFromDraft(p, s)).map(p => p.defId));
  return players.filter(p => !dead.has(p.id));
}

/** Living raised players who fit after permanent casualties have left the roster (p.155). */
export function raisedHireCandidates(def: SppTeam, s: GameState, team: TeamId): Player[] {
  const vacancies = Math.max(0, 16 - survivingDraft(def.players, s, team).length);
  return raisedDead(s, team).filter(p => !lostFromDraft(p, s)).slice(0, vacancies);
}

/** Copy confirmed awards only. A matching starting skill keeps its original provenance. */
export function recordGettingEven(draft: DraftPlayer, player: Player): void {
  for (const wound of leagueInjuriesFor(player)) {
    const keyword = wound.gettingEven;
    if (!keyword || draft.skills?.some(skill => skill.id === 'hatred' && skill.keyword === keyword)) continue;
    draft.skills = [...(draft.skills ?? []), { id: 'hatred', keyword }];
    draft.gettingEven = [...(draft.gettingEven ?? []), keyword];
  }
}

/** Mutates only the post-game copy/new hire. Multiple wounds stack, with just one match of absence. */
function recordWounds(draft: DraftPlayer, p: Player, unresolved: UnresolvedLasting[]) {
  recordGettingEven(draft, p);
  let unknown = 0;
  for (const wound of leagueInjuriesFor(p)) {
    if (wound.result === 'Serious Injury') {
      draft.nigglingInjuries = (draft.nigglingInjuries ?? 0) + 1;
    } else if (wound.result === 'Lasting Injury') {
      if (wound.characteristic) {
        const char = wound.characteristic;
        const before = draft[char];
        if (typeof before === 'number') draft[char] = worsenedCharacteristic(char, before)!;
      } else unknown++;
    } else if (wound.result !== 'Seriously Hurt') continue;
    draft.unavailable = true;
  }
  if (unknown) {
    draft.unresolvedLastingInjuries = (draft.unresolvedLastingInjuries ?? 0) + unknown;
    unresolved.push({ defId: draft.id, name: p.name, count: unknown });
  }
}

/** Journeymen who played and survived (pp.99,145), including Riotous Rookies added on match day with no draft id. */
export function journeymanHireOffers(def: SppTeam, s: GameState, team: TeamId) {
  const m = s.match;
  const roster = def.rosterId ? ROSTER_BY_ID[def.rosterId] : undefined;
  if (!roster || !m || m.kind !== 'league' || s.variant === 'sevens' || s.phase !== 'fullTime' || m.teamIds[team] !== def.id || m.mirror?.team === team || def.rosterId !== s.teams[team].rosterId) return [];
  return s.players.flatMap(player => {
    if (player.team !== team || !player.journeyman || player.star || player.mercenary || lostFromDraft(player, s)) return [];
    const played = m.played?.includes(player.id) ?? (player.location !== 'reserves' || player.inDrive || !!m.spp?.[player.id] || !!player.casualtyResult);
    if (!played) return [];
    const position = roster.positions.find(p => p.name === (player.frog?.position ?? player.position));
    if (!position) return [];
    return [{ player, position, roster, price: position.cost }];
  });
}

/** Plague Ridden (pp.99,133) is an optional paid hire, distinct from Masters of Undeath's free hire. */
export function plagueHireOffer(def: SppTeam, s: GameState, team: TeamId) {
  if (s.phase !== 'fullTime' || s.match?.kind !== 'league' || !ffbParity(s, 4) || def.rosterId !== s.teams[team].rosterId) return undefined;
  const player = s.players.find((p) => p.team === team && p.plagueRecruit && !lostFromDraft(p, s));
  const roster = def.rosterId ? ROSTER_BY_ID[def.rosterId] : undefined;
  const position = roster?.positions.find((p) => p.id === player?.plagueRecruit);
  if (!player || !position || !roster) return undefined;
  const players = survivingDraft(def.players, s, team);
  let reason: string | undefined;
  if (players.length >= draftTemplate(def).maxPlayers) reason = 'The Team Draft List is full.';
  else if (players.filter((p) => p.positionId === position.id).length >= Number(position.qty.split('-')[1])) reason = 'The roster position limit is reached.';
  else if ((def.treasury ?? 0) < position.cost) reason = 'The Treasury cannot cover the hiring fee.';
  return { player, roster, position, reason };
}

/**
 * Add the SPP `team` earned in this League match to its saved roster (by
 * TeamPlayerDef id), recover the players who missed the match and record final injuries. Returns an updated copy; the
 * caller marks the match (`match.sppApplied`) so it is never added twice.
 */
export function applyMatchSpp<T extends SppTeam>(
  def: T,
  s: GameState,
  team: TeamId,
  opts: {
    hireRaised?: boolean;
    hirePlague?: boolean;
    /** Match player ids selected for permanent contracts at the post-game hiring step. */
    journeymen?: string[];
    /** Saved-team player ids confirmed to have sat out a legacy fixture without a matchday absence list. */
    servedAbsences?: string[];
  } = {},
): { team: T; added: Array<{ defId: string; name: string; spp: number }>; hired: string[]; plagueHire?: string; unresolvedLasting: UnresolvedLasting[] } {
  const m = s.match;
  if (!m || m.kind !== 'league') throw new Error('Only League matches award Star Player Points (p.96).');
  if (s.variant === 'sevens') throw new Error('Sevens League uses its own post-game player advancements.');
  if (s.phase !== 'fullTime') throw new Error('Star Player Points are added after the final whistle.');
  if (m.mirror?.team === team || (def.id !== undefined && def.id !== m.teamIds[team])) throw new Error('The saved team must be the original team for this side of the match.');
  const key = matchKey(s);
  if (m.sppApplied?.[team] || def.sppMatches?.includes(key)) throw new Error('These Star Player Points have already been added to the team.');
  const out = {
    ...def,
    players: survivingDraft(def.players, s, team).map((p) => ({ ...p })),
    sppMatches: [...(def.sppMatches ?? []), key],
  } as T;
  const unresolvedLasting: UnresolvedLasting[] = [];
  const participants = new Map(permanentParticipants(s, team).map(p => [p.defId, p]));
  const missed = m.missedForInjury?.[team] ?? opts.servedAbsences;
  for (const tp of out.players) {
    const participant = participants.get(tp.id);
    if (participant) recordWounds(tp, participant, unresolvedLasting);
    else if (tp.unavailable && (!missed || missed.includes(tp.id))) delete tp.unavailable;
  }
  const added: Array<{ defId: string; name: string; spp: number }> = [];
  for (const row of postGameSpp(s, team)) {
    const tp = row.defId && participants.get(row.defId)?.id === row.id ? out.players.find(p => p.id === row.defId) : undefined;
    if (!tp) continue;
    tp.spp = (tp.spp ?? 0) + row.total;
    added.push({ defId: tp.id, name: row.name, spp: row.total });
  }
  function sign(player: Player, roster: Roster, positionId: string, id: string) {
    const used = new Set(out.players.map(p => p.number));
    let number = player.number;
    if (!Number.isInteger(number) || number < 1 || number > 99 || used.has(number)) {
      number = 1;
      while (used.has(number)) number++;
    }
    if (out.players.some(p => p.id === id)) {
      const base = id;
      let suffix = 0;
      do { id = `${base}-${++suffix}`; } while (out.players.some(p => p.id === id));
    }
    const hire = playerFromRoster(roster, positionId, number, id);
    hire.name = player.name;
    recordWounds(hire, player, unresolvedLasting);
    const earned = sppTotal(m?.spp?.[player.id], s.teams[team].specialRules);
    if (earned) {
      hire.spp = earned;
      added.push({ defId: hire.id, name: hire.name, spp: earned });
    }
    out.players.push(hire);
    return hire;
  }
  let plagueHire: string | undefined;
  if (opts.hirePlague) {
    const offer = plagueHireOffer(def, s, team);
    if (!offer) throw new Error('No Plague Ridden Lineman is available to hire (p.133).');
    if (offer.reason) throw new Error(offer.reason);
    const { player, roster, position } = offer;
    const hire = sign(player, roster, position.id, `${key}-plague-${player.id}`);
    out.treasury = (out.treasury ?? 0) - position.cost;
    plagueHire = `#${hire.number} ${hire.name} for ${position.cost.toLocaleString('en-GB')} gp`;
  }
  // Masters of Undeath (p.155) fills available spaces before the ordinary post-game contracts.
  const hired: string[] = [];
  const r = def.rosterId ? ROSTER_BY_ID[def.rosterId] : undefined;
  if (opts.hireRaised !== false && r) {
    for (const p of raisedHireCandidates(def, s, team)) {
      if (out.players.length >= 16) break;
      const np = sign(p, r, p.raised!, `${key}-raised-${p.id}`);
      hired.push(`#${np.number} ${np.name}`);
    }
  }
  if (opts.journeymen?.length) {
    const selected = new Set(opts.journeymen);
    const contracts = journeymanHireOffers(def, s, team).filter(offer => selected.has(offer.player.id));
    if (contracts.length !== opts.journeymen.length) throw new Error('Only eligible Journeymen who played can be hired once.');
    if (out.players.length + contracts.length > 16) throw new Error('The Team Draft List is full.');
    const total = contracts.reduce((sum, q) => sum + q.price, 0);
    if (total > (out.treasury ?? 0)) throw new Error('The Treasury cannot cover the hiring fee.');
    for (const { player, roster, position } of contracts) {
      if (out.players.filter(p => p.positionId === position.id).length >= Number(position.qty.split('-')[1])) throw new Error('The roster position limit is reached.');
      sign(player, roster, position.id, `${key}-journeyman-${player.id}`);
    }
    out.treasury = (out.treasury ?? 0) - total;
  }
  return { team: out, added, hired, unresolvedLasting, ...(plagueHire ? { plagueHire } : {}) };
}

/** Masters of Undeath (p.155): the Linemen `team` raised during this game. */
export function raisedDead(s: GameState, team: TeamId): Player[] {
  return s.players.filter((p) => p.team === team && p.raised);
}
