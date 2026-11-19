/**
 * On the Ball (p.132): when an opposition player performs a Pass Action,
 * after the target square has been declared and before the Passing Ability
 * Test, players with this Skill may each move up to 3 squares (normal Move
 * rules, no Rush), one at a time; if one Falls Over, their move ends, the
 * Pass resumes and no further On the Ball moves are made. At the kick-off,
 * after the kick Deviates and before the Kick-off Event, one Open receiving
 * player with the Skill may move up to 3 squares, not into the opposition half
 * (not after a Touchback). In Blood Bowl Sevens that includes the team's side of
 * No Man's Land (GW Designer's Commentary: "Yes"; V5.5) — unless the match uses the optional NAF recommendation.
 *
 * The coach chooses a player, a destination and, where eligible, whether to
 * walk, Jump, Leap or Pogo. Each type uses the route with the fewest Dodges,
 * then the fewest squares.
 */
import { fmt, inBounds, key, neighbours } from './board';
import { ActionStop, Ctx } from './context';
import { jumpedSquare, maxRushes, moveStep } from './move';
import { gated } from './skills';
import { canUse, ffbParity, heldInPlace, hasTackleZone, isOpen, label, markersOf, pitchPlayers, playerAt } from './state';
import type { Activation, Coord, PathStep, Player, TeamId } from './types';
import { isSevens } from './variant';

export const OTB_RULE = { page: 132, title: 'On the Ball' };
type ShortMove = { to: Coord; path: PathStep[]; dodges: number };
const moveKind = ({ path }: ShortMove): PathStep['kind'] => path.find((step) => step.kind !== 'step')?.kind ?? 'step';
const MOVE_LABEL = { step: 'Walk', jump: 'Jump', leap: 'Leap', pogo: 'Pogo' };
const dodgeLabel = (n: number): string => n ? ` (${n} Dodge${n === 1 ? '' : 's'})` : '';

/** Destinations within the movement budget and the best route for each movement type. */
export function shortMoves(ctx: Ctx | { s: Ctx['s'] }, p: Player, limit: number, allowed: (c: Coord) => boolean): ShortMove[] {
  const s = ctx.s;
  if (ffbParity(s, 4)) return shortMoveRoutes(s, p, limit, allowed);
  const start = p.pos as Coord;
  type Node = { c: Coord; path: PathStep[]; dodges: number };
  const best = new Map<string, Node>();
  let frontier: Node[] = [{ c: start, path: [], dodges: 0 }];
  best.set(`${start.x},${start.y}`, frontier[0]);
  for (let step = 0; step < limit; step++) {
    const next: Node[] = [];
    for (const n of frontier) {
      const leaving = markersOf(s, n.c, p.team).length > 0;
      for (const c of neighbours(n.c)) {
        if (!inBounds(c) || playerAt(s, c)) continue;
        const k = `${c.x},${c.y}`;
        const node = { c, path: [...n.path, { to: c, kind: 'step' as const }], dodges: n.dodges + (leaving ? 1 : 0) };
        const old = best.get(k);
        if (old && (old.dodges < node.dodges || (old.dodges === node.dodges && old.path.length <= node.path.length))) continue;
        best.set(k, node);
        next.push(node);
      }
    }
    frontier = next;
  }
  const out: ShortMove[] = [];
  for (const n of best.values()) if (n.path.length && allowed(n.c)) out.push({ to: n.c, path: n.path, dodges: n.dodges });
  out.sort((a, b) => a.dodges - b.dodges || a.path.length - b.path.length || a.to.x - b.to.x || a.to.y - b.to.y);
  return out;
}

function shortMoveRoutes(s: Ctx['s'], p: Player, limit: number, allowed: (c: Coord) => boolean): ShortMove[] {
  const best = new Map<string, ShortMove>();
  // Explore each prefix before ranking routes to avoid dropping valid endpoints
  // when a lower-risk path to the same square has already spent more movement.
  function visit(from: Coord, path: PathStep[], dodges: number, remaining: number): void {
    if (!remaining) return;
    const leavingMarked = markersOf(s, from, p.team).length > 0;
    function add(to: Coord, kind: PathStep['kind'], cost: number): void {
      const move = { to, path: [...path, { to, kind }], dodges: dodges + (kind === 'step' && leavingMarked ? 1 : 0) };
      const id = `${key(to)}:${moveKind(move)}`;
      const old = best.get(id);
      if (!old || move.dodges < old.dodges || (move.dodges === old.dodges && move.path.length < old.path.length)) best.set(id, move);
      visit(to, move.path, move.dodges, remaining - cost);
    }
    for (const to of neighbours(from)) {
      if (allowed(to) && !playerAt(s, to)) add(to, 'step', 1);
    }
    if (remaining < 2) return;
    for (let dx = -2; dx <= 2; dx++) {
      for (let dy = -2; dy <= 2; dy++) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== 2) continue;
        const to = { x: from.x + dx, y: from.y + dy };
        if (!inBounds(to) || !allowed(to) || playerAt(s, to)) continue;
        for (const kind of ['jump', 'leap', 'pogo'] as const) {
          if (jumpedSquare(s, p, from, to, kind, allowed)) add(to, kind, 2);
        }
      }
    }
  }
  visit(p.pos as Coord, [], 0, limit);
  return [...best.values()].sort((a, b) => a.dodges - b.dodges || a.path.length - b.path.length || a.to.x - b.to.x || a.to.y - b.to.y);
}

/** Move a player along a short path outside their own activation. False stops the reaction window. */
function freeMove(ctx: Ctx, p: Player, path: PathStep[], duringDumpOff: boolean, reactionPasserId?: string): boolean {
  const limit = path.reduce((cost, step) => cost + (step.kind === 'step' ? 1 : 2), 0);
  const tmp: Activation = { playerId: p.id, action: 'move', maUsed: Math.max(0, p.ma - limit), rushesUsed: maxRushes(p), blocksDone: 0, ballActionDone: false, proUsed: true, stallingCandidate: false, over: false };
  try {
    for (const st of path) moveStep(ctx, p, tmp, st, { noPickup: true, reactionMove: ffbParity(ctx.s, 4), reactionPasserId });
  } catch (e) {
    if (e instanceof ActionStop) {
      if (!duringDumpOff && !ffbParity(ctx.s, 6)) return false;
      // Only a fall stops the other responders. The normal turnover rule
      // (p.35) already handles the currently activated player falling.
      return e.reason !== 'fell' || (p.stance === 'standing' && p.location === 'pitch');
    }
    throw e;
  }
  return true;
}

/** On the Ball during an opposition Pass Action (after the target is declared). */
export function onTheBallPass(ctx: Ctx, passer: Player): void {
  const s = ctx.s;
  if (gated('onTheBall')) return;
  const team: TeamId = passer.team === 'A' ? 'B' : 'A';
  const duringDumpOff = ffbParity(s, 5) && team === s.turn.active;
  const reactionPasserId = ffbParity(s, 6) ? passer.id : undefined;
  // In Dump-off, the player performing the original action stays in that action.
  const interruptedPlayerId = reactionPasserId && duringDumpOff ? s.turn.activation?.playerId : undefined;
  const moved = new Set<string>();
  for (let guard = 0; guard < 16; guard++) {
    const cands = pitchPlayers(s, team).filter((q) => q.id !== interruptedPlayerId && !moved.has(q.id) && canUse(q, 'onTheBall') && !heldInPlace(s, q) && Math.min(3, q.ma) > 0);
    if (!cands.length) return;
    const pick = ctx.ask({
      type: 'onTheBall',
      team,
      prompt: `${label(passer)} is about to pass. Move a player with On the Ball (up to 3 squares, no Rush) before the Passing Ability Test?`,
      options: [{ id: 'none', label: 'No (more) On the Ball moves' }, ...cands.map((q) => ({ id: q.id, label: `Move ${label(q)}`, square: q.pos as Coord }))],
      rule: OTB_RULE,
    });
    if (pick === 'none') return;
    const q = cands.find((c) => c.id === pick) as Player;
    moved.add(q.id);
    if (!moveOnTheBall(ctx, q, () => true, duringDumpOff, reactionPasserId)) return;
  }
}

/** The move itself. False stops the reaction window. */
function moveOnTheBall(ctx: Ctx, q: Player, allowed: (c: Coord) => boolean, duringDumpOff = false, reactionPasserId?: string): boolean {
  const moves = shortMoves(ctx, q, Math.min(3, q.ma), allowed);
  if (!moves.length) return true;
  const bySquare = new Map<string, ShortMove[]>();
  for (const move of moves) {
    const id = key(move.to);
    const options = bySquare.get(id);
    if (options) options.push(move);
    else bySquare.set(id, [move]);
  }
  const destinations = [...bySquare].map(([id, [first, ...alternates]]) => {
    const kind = moveKind(first);
    const method = kind === 'step' ? '' : ` (${MOVE_LABEL[kind]})`;
    const details = alternates.length ? ' (choose route)' : method + dodgeLabel(first.dodges);
    return { id, label: fmt(first.to) + details, square: first.to };
  });
  const dest = ctx.ask({
    type: 'onTheBall',
    team: q.team,
    prompt: ffbParity(ctx.s, 4) ? `On the Ball: where does ${label(q)} move?` : `On the Ball: where does ${label(q)} move (route with the fewest Dodges)?`,
    options: [{ id: 'stay', label: 'Stay put' }, ...destinations],
    rule: OTB_RULE,
    context: { mover: q.id },
  });
  if (dest === 'stay') return true;
  const routes = bySquare.get(dest)!;
  let move = routes[0];
  if (routes.length > 1) {
    const route = ctx.ask({
      type: 'onTheBall',
      team: q.team,
      prompt: `On the Ball: choose the route to ${fmt(move.to)}.`,
      options: routes.map((m) => ({ id: moveKind(m), label: `${MOVE_LABEL[moveKind(m)]}${dodgeLabel(m.dodges)}`, detail: m.path.map((step) => fmt(step.to)).join(' → ') })),
      rule: OTB_RULE,
      context: { mover: q.id },
    });
    move = routes.find((m) => moveKind(m) === route)!;
  }
  ctx.emit('move', `${label(q)} uses On the Ball.`, OTB_RULE, { playerId: q.id });
  const ok = freeMove(ctx, q, move.path, duringDumpOff, reactionPasserId);
  if (!ok) ctx.emit('note', `${label(q)}'s On the Ball move ends.`, OTB_RULE);
  return ok;
}

/** On the Ball at the kick-off: one Open receiving player, not into the opposition half. */
export function onTheBallKickoff(ctx: Ctx, receiving: TeamId, ownHalf: (c: Coord) => boolean): void {
  const s = ctx.s;
  if (gated('onTheBall')) return;
  const cands = pitchPlayers(s, receiving).filter((q) => canUse(q, 'onTheBall') && hasTackleZone(q) && isOpen(s, q) && !heldInPlace(s, q));
  if (!cands.length) return;
  const pick = ctx.ask({
    type: 'onTheBall',
    team: receiving,
    prompt: isSevens(s)
      ? "On the Ball: move one Open player up to 3 squares — No Man's Land included, not past the halfway line — before the Kick-off Event?"
      : 'On the Ball: move one Open player up to 3 squares in your half before the Kick-off Event?',
    options: [{ id: 'none', label: 'No On the Ball move' }, ...cands.map((q) => ({ id: q.id, label: `Move ${label(q)}`, square: q.pos as Coord }))],
    rule: OTB_RULE,
  });
  if (pick === 'none') return;
  moveOnTheBall(ctx, cands.find((c) => c.id === pick) as Player, ownHalf);
}
