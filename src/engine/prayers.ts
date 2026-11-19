/**
 * Prayers to Nuffle (Inducement, 0-3 at 10,000 gp, p.142; table p.143), V5 step 4.
 *
 * For each Prayer a team bought, roll a D16 in the pre-game (re-rolling results the team already has);
 * the effects last until the end of the game. Players selected by a Prayer are never Star Players. "Randomly select" is a die roll; "Select" is the coach's choice.
 *
 * The four SPP Prayers (10 Perfect Passing, 11 Dazzling Catching, 12 Fan Interaction, 13 Fouling Frenzy) are
 * credited as their own SPP tally kinds (advancement.ts SPP_AWARD) in League matches, which record Star Player
 * Points; Tournament / Exhibition teams earn none, so there they change nothing. Native lifetime: every Prayer stays
 * in match.prayers for the whole game — FFB b53c682 declares every bb2025 Prayer UNTIL_END_OF_GAME (Prayer.java); its full
 * deactivation chain and historical builds are not verified here.
 */
import type { Ctx } from './context';
import { hasSkill, label, other, pitchPlayers } from './state';
import type { GameState, Player, RuleRef, TeamId } from './types';
import { SKILL_TABLE, skillCategory } from './advancement';
import { SKILL_BY_ID } from './skills';
import { ROSTER_BY_ID } from './rosters';
import { RULESETS } from './variant';

export const PRAYER_RULE: RuleRef = { page: 143, title: 'Prayers to Nuffle' };

// The texts are written into the pre-game log and compared when a saved match is replayed, so they are kept verbatim.
// Throw a Rock's actual timing/targets (between two Turns, Standing opponents) are in throwARockReason / match.ts.
export const PRAYERS: Record<number, { name: string; text: string }> = {
  1: { name: 'Treacherous Trapdoor', text: 'Each time a player from either team enters a Trapdoor square, roll a D6: on a 1 the player falls through (an Injury Roll as if Pushed into the Crowd; the ball Bounces from the Trapdoor).' },
  2: { name: 'Friends with the Ref', text: 'When you Argue the Call, a 5 or 6 keeps the player.' },
  3: { name: 'Stiletto', text: 'A random player of your team gains Stab for the game.' },
  4: { name: 'Iron Man', text: 'A player of your choice improves their AV by 1 (max 11+) for the game.' },
  5: { name: 'Knuckle Dusters', text: 'A player of your choice gains Mighty Blow for the game.' },
  6: { name: 'Bad Habits', text: 'D3 random opposition players gain Loner (2+) for the game.' },
  7: { name: 'Greasy Cleats', text: 'A random opposition player has MA −1 (min 1) for the game.' },
  8: { name: 'Blessing of Nuffle', text: 'A random player of your team gains Pro for the game.' },
  9: { name: 'Moles under the Pitch', text: 'Opposition players apply −1 when they Rush.' },
  10: { name: 'Perfect Passing', text: 'Completions earn 2 SPP (League play only).' },
  11: { name: 'Dazzling Catching', text: 'Catching a Pass earns 1 SPP (League play only).' },
  12: { name: 'Fan Interaction', text: 'A Casualty from a Push into the Crowd earns the pusher 2 SPP (League play only).' },
  13: { name: 'Fouling Frenzy', text: 'A Casualty from a Foul earns 2 SPP (League play only).' },
  14: { name: 'Throw a Rock', text: 'Once per game, at the start of your Turn before any activation: a random opposition player on the pitch; D6 4+ and they are Knocked Down.' },
  15: { name: 'Under Scrutiny', text: 'An opposition player who Fouls is automatically Sent-off if they break armour.' },
  16: { name: 'Intensive Training', text: 'A random player of your team gains one Primary skill of your choice for the game.' },
};

/** The Prayers a team received in this match (D16 results). */
export function prayersOf(s: GameState, team: TeamId): number[] {
  return s.match?.prayers?.[team] ?? [];
}
export function hasPrayer(s: GameState, team: TeamId, n: number): boolean {
  return prayersOf(s, team).includes(n);
}

/** Players of `team` playing this game (any not already out of the match). Star Players are never selected by a Prayer (p.142). */
function playing(s: GameState, team: TeamId): Player[] {
  return s.players.filter((p) => p.team === team && !p.star && (p.location === 'pitch' || p.location === 'reserves'));
}

/** A random player from `list` (one Dn roll), or undefined. */
function randomPlayer(ctx: Ctx, list: Player[], team: TeamId, why: string): Player | undefined {
  if (!list.length) return undefined;
  if (list.length === 1) return list[0];
  const r = ctx.roll({ dice: [list.length], interpret: ([n]) => n, by: team });
  const p = list[r.value - 1];
  ctx.emit('roll', `${why}: D${list.length} ${r.value} — ${label(p)}.`, PRAYER_RULE, { playerId: p.id });
  return p;
}

function choosePlayer(ctx: Ctx, list: Player[], team: TeamId, prompt: string, order: (a: Player, b: Player) => number): Player | undefined {
  if (!list.length) return undefined;
  const sorted = list.slice().sort(order);
  const id = ctx.ask({ type: 'prayerPick', team, prompt, options: sorted.map((p) => ({ id: p.id, label: `${label(p)} (${p.position}, ST ${p.st}, AV ${p.av}+)` })), rule: PRAYER_RULE });
  return sorted.find((p) => p.id === id) ?? sorted[0];
}

const addSkill = (p: Player, id: string, value?: number) => {
  if (!p.skills.some((k) => k.id === id)) p.skills.push(value !== undefined ? { id, value } : { id });
};

/** Pre-game: roll and apply `count` Prayers to Nuffle for `team` (D16, duplicates re-rolled). */
/**
 * Blood Bowl Sevens (Spike! 22 p.15): its own D8 Prayers to Nuffle table — eight results of the rulebook table with
 * the same wording (Treacherous Trapdoor, Stiletto, Iron Man, Knuckle Dusters, Blessing of Nuffle, Moles under the
 * Pitch, Under Scrutiny, Intensive Training). D8 result → the rulebook's D16 number.
 */
export const SEVENS_PRAYERS: Record<number, number> = { 1: 1, 2: 3, 3: 4, 4: 5, 5: 8, 6: 9, 7: 15, 8: 16 };
export const SEVENS_PRAYER_RULE: RuleRef = { page: 15, title: 'Prayers to Nuffle (Blood Bowl Sevens, Spike! Journal 22)' };

export function rollPrayers(ctx: Ctx, team: TeamId, count: number): void {
  const s = ctx.s;
  const m = s.match!;
  const got: number[] = [];
  const sevens = s.variant === 'sevens';
  const die = sevens ? 8 : 16;
  const rule = sevens ? SEVENS_PRAYER_RULE : PRAYER_RULE;
  for (let i = 0; i < Math.min(count, die); i++) {
    let n = 0;
    let face = 0;
    for (let guard = 0; guard < 100; guard++) {
      const r = ctx.roll({ dice: [die], interpret: ([x]) => x, cacheKey: sevens ? 'prayer8' : 'prayer16', by: team });
      face = r.value;
      n = sevens ? SEVENS_PRAYERS[face] : face;
      if (!got.includes(n)) break;
      ctx.emit('roll', `Prayer to Nuffle (${s.teams[team].name}): D${die} ${face} — already received, rolled again.`, rule);
    }
    got.push(n);
    ctx.emit('roll', `Prayer to Nuffle (${s.teams[team].name}): D${die} ${face} — ${PRAYERS[n].name}: ${PRAYERS[n].text}`, rule, { team, prayer: n });
    applyPrayer(ctx, team, n);
  }
  m.prayers = { A: m.prayers?.A ?? [], B: m.prayers?.B ?? [], [team]: [...(m.prayers?.[team] ?? []), ...got] } as Record<TeamId, number[]>;
}

function applyPrayer(ctx: Ctx, team: TeamId, n: number): void {
  const s = ctx.s;
  const opp = other(team);
  switch (n) {
    case 3: {
      const p = randomPlayer(ctx, playing(s, team), team, 'Stiletto');
      if (p) {
        addSkill(p, 'stab');
        ctx.emit('status', `Stiletto: ${label(p)} gains Stab for the game.`, PRAYER_RULE, { playerId: p.id });
      }
      break;
    }
    case 4: {
      const p = choosePlayer(ctx, playing(s, team).filter((q) => q.av < 11), team, 'Iron Man: choose a player to improve their AV by 1 (max 11+).', (a, b) => b.st - a.st || b.ag - a.ag);
      if (p) {
        p.av = Math.min(11, p.av + 1);
        ctx.emit('status', `Iron Man: ${label(p)} has AV ${p.av}+ for the game.`, PRAYER_RULE, { playerId: p.id });
      }
      break;
    }
    case 5: {
      const p = choosePlayer(ctx, playing(s, team).filter((q) => !hasSkill(q, 'mightyBlow')), team, 'Knuckle Dusters: choose a player to gain Mighty Blow.', (a, b) => b.st - a.st || Number(hasSkill(b, 'block')) - Number(hasSkill(a, 'block')));
      if (p) {
        addSkill(p, 'mightyBlow');
        ctx.emit('status', `Knuckle Dusters: ${label(p)} gains Mighty Blow for the game.`, PRAYER_RULE, { playerId: p.id });
      }
      break;
    }
    case 6: {
      const k = ctx.roll({ dice: [3], interpret: ([x]) => x, by: team }).value;
      ctx.emit('roll', `Bad Habits: D3 ${k} opposition players.`, PRAYER_RULE);
      const done: string[] = [];
      for (let i = 0; i < k; i++) {
        // Only players WITHOUT Loner (a prayer never replaces a skill the player has — a Loner (3+)/(4+) player would
        // otherwise be improved by the opponent's prayer; FFB b53c682 bb2025 Prayer.java 66: "... without Loner gain Loner (2+)").
        const p = randomPlayer(ctx, playing(s, opp).filter((q) => !done.includes(q.id) && !hasSkill(q, 'loner')), team, 'Bad Habits');
        if (!p) break;
        done.push(p.id);
        p.skills.push({ id: 'loner', value: 2 });
        ctx.emit('status', `Bad Habits: ${label(p)} gains Loner (2+) for the game.`, PRAYER_RULE, { playerId: p.id });
      }
      break;
    }
    case 7: {
      const p = randomPlayer(ctx, playing(s, opp), team, 'Greasy Cleats');
      if (p) {
        p.ma = Math.max(1, p.ma - 1);
        ctx.emit('status', `Greasy Cleats: ${label(p)} has MA ${p.ma} for the game.`, PRAYER_RULE, { playerId: p.id });
      }
      break;
    }
    case 8: {
      const p = randomPlayer(ctx, playing(s, team), team, 'Blessing of Nuffle');
      if (p) {
        addSkill(p, 'pro');
        ctx.emit('status', `Blessing of Nuffle: ${label(p)} gains Pro for the game.`, PRAYER_RULE, { playerId: p.id });
      }
      break;
    }
    case 16: {
      const p = randomPlayer(ctx, playing(s, team), team, 'Intensive Training');
      if (!p) break;
      const r = ROSTER_BY_ID[s.teams[team].rosterId ?? ''];
      const pos = r?.positions.find((x) => x.name === p.position);
      const cats = pos?.primary ?? [];
      const skills = cats.flatMap((c) => SKILL_TABLE[c] ?? []).filter((id) => !hasSkill(p, id) && SKILL_BY_ID[id]);
      if (!skills.length) {
        ctx.emit('note', `Intensive Training: ${label(p)} has no Primary skill left to learn.`, PRAYER_RULE);
        break;
      }
      const id = ctx.ask({ type: 'prayerPick', team, prompt: `Intensive Training: choose a Primary skill for ${label(p)} (${cats.join(', ')}).`, options: skills.map((k) => ({ id: k, label: `${SKILL_BY_ID[k].name} (${skillCategory(k) ?? ''})` })), rule: PRAYER_RULE });
      addSkill(p, skills.includes(id) ? id : skills[0]);
      ctx.emit('status', `Intensive Training: ${label(p)} gains ${SKILL_BY_ID[skills.includes(id) ? id : skills[0]].name} for the game.`, PRAYER_RULE, { playerId: p.id });
      break;
    }
    default:
      break;
  }
}

/**
 * Throw a Rock (Prayer 14): can `team` use it now (between two Turns, not used yet)?
 * FFB b53c682 bb2025: StepEndFeeding (92-112) pushes the END_OF_OWN_TURN and END_OF_OPPONENT_TURN inducement phases
 * whenever a REGULAR Turn ends — with no end-of-half condition; StepInitInducement (122, 157-165) offers SPELL and
 * THROW_ROCK there unless UtilServerSteps.checkTouchdown (96-114: a Standing ball carrier in the opposing End Zone) is
 * true; checkEndOfHalf (116-119) is a separate method it does not call. Natively:
 *  - the gap between two Turns (turn.betweenTurns: from the end of a Turn until the next Turn's first activation; not
 *    open at the start of a Drive), for either team, in play;
 *  - the end of the last Turn of a half (phase 'halfOver', before the half transition) — the same END_OF_* phases;
 *  - NOT the 'touchdown' phase: whether checkTouchdown is still true when those phases run depends on the step order
 *    around StepEndTurn (which clears the ball, 382-383), not supplied — kept closed (consumer gate).
 */
export function throwARockReason(s: GameState, team: TeamId): string | null {
  if (!hasPrayer(s, team, 14)) return `${s.teams[team].name} did not receive Throw a Rock.`;
  if (s.teams[team].induceUsed?.throwARock) return 'Throw a Rock is used once per game.';
  const halfEnd = s.phase === 'halfOver' && s.turn.betweenTurns && !s.pending;
  if (!halfEnd) {
    if (s.phase !== 'play' || s.match?.pendingPhase || s.pending || !s.turn.betweenTurns) return 'Throw a Rock is used at the end of a Turn, before the next Turn begins (not after a Touchdown).';
    if (s.turn.activation || s.players.some((p) => p.team === s.turn.active && p.activated)) return 'Throw a Rock is used before the next Turn\'s first activation.';
  }
  // FFB b53c682 StepThrowARock (82-89): only opposition players on the pitch that are not Prone or Stunned; none → no use.
  if (!pitchPlayers(s, other(team)).some((p) => p.stance === 'standing')) return 'No Standing opposition player is on the pitch.';
  return null;
}

/**
 * Trapdoor squares of the current match: the cells the source provided (match.trapdoors, see withTrapdoors) or else
 * the native fixed squares (one in a Wide Zone of each half, drawn on the pitch, p.23; Sevens p.7).
 */
export function trapdoors(s: GameState): Array<{ x: number; y: number }> {
  if (s.match?.trapdoors) return s.match.trapdoors.map((t) => ({ x: t.x, y: t.y }));
  return nativeTrapdoors(s);
}

/** Why `cells` cannot be this match's Trapdoor squares (null: they can): a match, 1+ distinct integer squares on the pitch. */
export function trapdoorCellsReason(s: GameState, cells: ReadonlyArray<{ x: number; y: number }>): string | null {
  if (!s.match) return 'Trapdoor cells belong to a match (state.match).';
  if (!Array.isArray(cells) || !cells.length) return 'Give at least one Trapdoor cell.';
  const { w: W, h: H } = RULESETS[s.variant === 'sevens' ? 'sevens' : 'standard'].pitch;
  const seen = new Set<string>();
  for (const c of cells) {
    if (!c || !Number.isInteger(c.x) || !Number.isInteger(c.y) || c.x < 0 || c.y < 0 || c.x >= W || c.y >= H) return `Trapdoor cell ${JSON.stringify(c)} is not a square on the pitch.`;
    const k = `${c.x},${c.y}`;
    if (seen.has(k)) return `Trapdoor cell ${k} is given twice.`;
    seen.add(k);
  }
  return null;
}

/** A copy of `s` whose Trapdoor squares are the source-provided `cells` (throws if they are invalid). */
export function withTrapdoors(s: GameState, cells: ReadonlyArray<{ x: number; y: number }>): GameState {
  const why = trapdoorCellsReason(s, cells);
  if (why) throw new Error(why);
  const out = structuredClone(s);
  out.match!.trapdoors = cells.map((c) => ({ x: c.x, y: c.y }));
  return out;
}

function nativeTrapdoors(s: GameState): Array<{ x: number; y: number }> {
  return s.variant === 'sevens'
    ? [
        { x: 5, y: 1 },
        { x: 14, y: 9 },
      ]
    : [
        { x: 6, y: 1 },
        { x: 19, y: 13 },
      ];
}

/** Moles under the Pitch (Prayer to Nuffle 9, p.143): the opposing team received it, so this player's Rushes are at −1. */
export function molesUnder(s: GameState, p: Player): boolean {
  return hasPrayer(s, p.team === 'A' ? 'B' : 'A', 9);
}
