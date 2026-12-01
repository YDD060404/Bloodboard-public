import type { GameState, Player } from '../engine/index';
import { E } from './engine';
import { cheb, playerWorth } from './evaluate';
import type { Candidate } from './types';

/** Rank plausible blast centres before the engine explores interceptions, rethrows, fumbles and injuries. */
export function bombCandidates(s: GameState, p: Player): Candidate[] {
  if (!p.pos || p.pa === null) return [];
  const holder = E.ballHolder(s);
  const players = s.players.filter(E.onPitch);
  const targets: Candidate[] = [];
  for (const target of E.bombTargets(s, p)) {
    const info = E.passInfo({ s }, p, p.pos, target, false, true);
    if (typeof info === 'string') continue;
    let blast = 0;
    for (const q of players) {
      if (!q.pos) continue;
      const distance = cheb(q.pos, target);
      if (distance > 1) continue;
      const weight = playerWorth(q) + (q.id === holder?.id ? 4 : 0);
      blast += (q.team === p.team ? -1.5 : 1) * (distance === 0 ? 1 : 0.5) * weight;
    }
    if (blast <= 0) continue;
    // An opponent standing in the target square may catch it and throw it back.
    const occupant = E.playerAt(s, target);
    if (occupant && occupant.team !== p.team && E.hasTackleZone(occupant) && !E.hasSkill(occupant, 'noBall') && !E.starReady(s, p, 'bomber')) {
      blast *= 1 - E.d6SuccessProb(occupant.ag, 0);
    }
    const modifier = info.mods.reduce((sum, mod) => sum + mod.value, 0);
    targets.push({
      kind: 'bomb', playerId: p.id, prescore: 6 * blast * E.d6SuccessProb(p.pa, modifier),
      input: { kind: 'playerAction', playerId: p.id, action: 'special', special: 'bombardier', path: [], bombTarget: target },
      label: `${E.label(p)}: throw a bomb at ${E.board.fmt(target)}`,
    });
  }
  return targets.sort((a, b) => b.prescore - a.prescore).slice(0, 2);
}
