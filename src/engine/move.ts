import { askBananaSkin } from './desperate';
import { molesUnder } from './prayers';
import { adjacent, dist, eq, fmt, inBounds, inScoringEndZone } from './board';
import { ballDisplacedBy, checkTouchdown } from './ball';
import { ActionStop, Ctx, IllegalAction, type Mod } from './context';
import { d6Success } from './dice';
import { goDown, trapdoorCheck } from './injury';
import { plainD6, rollTest, type TestResult } from './roll';
import { R } from './rules';
import { ballHolder, canUse, faq2026, ffbParity, hasBall, hasSkill, hasTackleZone, heldInPlace, isOpen, label, markersOf, other, pitchPlayers, playerAt } from './state';
import { bounce } from './ball';
import { canScoreWithoutDice } from './turn';
import type { Activation, Coord, DecisionRequest, GameState, PathStep, Player } from './types';
import { askStar, spendStar, starReady } from './stars';

export function maxRushes(p: Player): number {
  return 2 + (canUse(p, 'sprint') ? 1 : 0);
}

export function breakTackleValue(p: Player): number {
  return p.st >= 5 ? 3 : p.st === 4 ? 2 : 1;
}

/** Stand up at the start of a move (p.54). Returns false if the activation ended. */
export function standUp(ctx: Ctx, p: Player, act: Activation): boolean {
  if (p.stance !== 'prone') return true;
  if (canUse(p, 'jumpUp')) {
    p.stance = 'standing';
    ctx.emit('move', `${label(p)} stands up for free (Jump Up).`, { page: 130, title: 'Jump Up' }, { playerId: p.id, standUp: true });
    return true;
  }
  if (p.ma <= 2) {
    const mods: Mod[] = [];
    if (hasSkill(p, 'timmmber')) {
      const helpers = pitchPlayers(ctx.s, p.team).filter((q) => q.id !== p.id && adjacent(q.pos as Coord, p.pos as Coord) && isOpen(ctx.s, q)).length;
      if (helpers) mods.push({ label: `Timmm-ber! x${helpers}`, value: helpers });
    }
    const res = rollTest(ctx, {
      kind: 'standUp',
      player: p,
      label: `${label(p)} stands up (MA ${p.ma})`,
      target: 4,
      mods,
      rule: R.standUp,
      teamReroll: true,
      proAllowed: true,
      onFail: 'stays Prone and the activation ends',
    });
    if (!res.success) {
      ctx.emit('status', `${label(p)} fails to stand up and remains Prone; the activation ends.`, R.standUp);
      act.over = true;
      return false;
    }
    p.stance = 'standing';
    act.maUsed = Math.max(act.maUsed, p.ma);
    ctx.emit('move', `${label(p)} stands up using their full Move Allowance.`, R.standUp, { playerId: p.id, standUp: true });
    return true;
  }
  p.stance = 'standing';
  act.maUsed += 3;
  ctx.emit('move', `${label(p)} stands up (3 squares of Move Allowance).`, R.standUp, { playerId: p.id, standUp: true });
  return true;
}

/** Pay `cost` squares of movement, rushing as needed (p.58). Throws ActionStop if a Rush fails. */
export function payMovement(ctx: Ctx, p: Player, act: Activation, cost: number, fallAt: Coord | null, why: string, leaveBall = false): void {
  const maLeft = Math.max(0, p.ma - act.maUsed);
  const rushNeeded = Math.max(0, cost - maLeft);
  if (rushNeeded > maxRushes(p) - act.rushesUsed) throw new IllegalAction(`${label(p)} does not have enough movement to ${why}.`);
  act.maUsed += Math.min(cost, maLeft);
  for (let i = 0; i < rushNeeded; i++) {
    act.rushesUsed += 1;
    const mods: Mod[] = [];
    if (ctx.s.weather === 'blizzard') mods.push({ label: 'Blizzard', value: -1 });
    if (hasSkill(p, 'drunkard')) mods.push({ label: 'Drunkard', value: -1 });
    if (molesUnder(ctx.s, p)) mods.push({ label: 'Moles under the Pitch', value: -1 });
    const res = rollTest(ctx, {
      kind: 'rush',
      player: p,
      at: fallAt ?? (p.pos as Coord),
      label: `Rush ${act.rushesUsed} to ${why}`,
      target: 2,
      mods,
      rule: R.rush,
      skillReroll: { id: 'sureFeet', name: 'Sure Feet', available: canUse(p, 'sureFeet') && !p.usage.sureFeet, markUsed: () => (p.usage.sureFeet = true) },
      teamReroll: true,
      proAllowed: true,
      onFail: 'falls over — Turnover',
    });
    if (!res.success) {
      if (fallAt && !eq(fallAt, p.pos)) {
        const from = p.pos as Coord;
        if (leaveBall) leaveBallBehind(ctx, p);
        p.pos = { ...fallAt };
        ctx.emit('move', `${label(p)} rushes from ${fmt(from)} into ${fmt(fallAt)} and trips.`, R.rush, { playerId: p.id, from, to: fallAt });
      }
      // FAQ May 2026 p.136: a successful Steady Footing means the player did not fall over, so the submitted movement goes on.
      if (!(goDown(ctx, p, { kind: 'fellOver', reason: 'failed Rush' }).avoided && faq2026(ctx.s))) throw new ActionStop('fell');
    }
  }
}

export interface StepOptions {
  /** Moving onto the ball does not trigger a normal pick-up (Secure the Ball's final square). */
  noPickup?: boolean;
  /** Moving outside an activation makes a loose ball Bounce instead of attempting a pick-up (p.57). */
  reactionMove?: boolean;
  /** Keep the passer at the declared origin during On the Ball reactions. */
  reactionPasserId?: string;
  /** Fumblerooski means leaving the ball when the carrier actually vacates the square. */
  leaveBall?: boolean;
}

/** Execute the submitted route, stopping at the actual position if an avoided fall changes it. */
export function movePath(ctx: Ctx, p: Player, act: Activation, path: PathStep[], opts: StepOptions & { noPickupOnLast?: boolean } = {}): void {
  let leaveBall = opts.leaveBall;
  for (let i = 0; i < path.length; i++) {
    const moved = moveStep(ctx, p, act, path[i], {
      ...opts,
      leaveBall,
      noPickup: opts.noPickup || (opts.noPickupOnLast && i === path.length - 1),
    });
    if (moved) {
      leaveBall = false;
    } else {
      const next = path[i + 1];
      if (!next || stepTargetReason(ctx.s, p, next)) throw new ActionStop('movement path changed');
    }
  }
}

function leaveBallBehind(ctx: Ctx, p: Player): void {
  if (!p.pos || !hasBall(ctx.s, p)) return;
  ctx.s.ball = { kind: 'ground', pos: { ...p.pos } };
  ctx.emit('ball', `${label(p)} leaves the ball in ${fmt(p.pos)} (Fumblerooski, no Turnover).`, { page: 128, title: 'Fumblerooski' }, { to: p.pos });
}

function chooseOne(ctx: Ctx, list: Player[], type: 'tentacles' | 'shadowing' | 'divingTackle', prompt: string, rule: { page: number; title: string }, allowDecline: boolean, context?: DecisionRequest['context']): Player | null {
  if (!list.length) return null;
  const opts = list.map((q) => ({ id: q.id, label: `Use ${label(q)}`, square: q.pos ?? undefined }));
  if (allowDecline) opts.push({ id: 'none', label: 'Do not use it', square: undefined });
  const choice = ctx.ask({ type, team: list[0].team, prompt, options: opts, rule, ...(context ? { context } : {}) });
  if (choice === 'none') return null;
  return list.find((q) => q.id === choice) ?? null;
}

function offerDivingTackle(ctx: Ctx, p: Player, candidates: Player[], from: Coord, result: TestResult, action: string, boundingLeap = false): Player | null {
  // A natural 1 on a Jump leaves the player in their original square (p.56).
  if (!candidates.length || result.outcome === 'F1') return null;
  const causesFailure = result.success && result.lateOutcome === 'F';
  if (!causesFailure && !ffbParity(ctx.s, 4)) return null;
  const rule = { page: 127, title: 'Diving Tackle' };
  const description = !result.success ? `failed the ${action}` : action === 'Dodge' ? 'dodged successfully' : `landed the ${action}`;
  const modifier = boundingLeap ? 'Bounding Leap ignores the −2' : '−2';
  const prompt = `${label(p)} ${description} (rolled ${result.natural}). Use Diving Tackle (${modifier}, the tackler is Placed Prone in ${fmt(from)})?`;
  const diver = chooseOne(ctx, candidates, 'divingTackle', prompt, rule, true, causesFailure ? undefined : { affectsOutcome: false });
  if (diver) {
    const effect = boundingLeap ? 'ignored by Bounding Leap' : causesFailure ? `turns the ${action} into a failure` : `applied to the ${action}`;
    ctx.emit('roll', `Diving Tackle by ${label(diver)}: −2 ${effect}.`, rule);
  }
  return diver;
}

/**
 * Tentacles (p.137): when leaving a Tentacles player's Tackle Zone by a Dodge,
 * Jump or Leap. Resolved before the Agility Test. Returns true if held.
 */
function tentacles(ctx: Ctx, p: Player, from: Coord): boolean {
  const rule = { page: 137, title: 'Tentacles' };
  const ts = markersOf(ctx.s, from, p.team).filter((q) => canUse(q, 'tentacles'));
  const t = chooseOne(ctx, ts, 'tentacles', `${label(p)} is trying to leave ${fmt(from)}. Use Tentacles to hold them in place?`, rule, true);
  if (!t) return false;
  if (ffbParity(ctx.s, 11) && ctx.s.phase === 'play' && t.team === ctx.s.turn.active) {
    const held = rollTest(ctx, {
      kind: 'tentacles',
      player: t,
      label: `Tentacles (${label(t)}) against ${label(p)}`,
      target: 6,
      mods: [{ label: `Strength ${t.st} − ${p.st}`, value: t.st - p.st }],
      rule,
      teamReroll: true,
      proAllowed: false,
      onFail: 'no effect',
    }).success;
    if (held) ctx.emit('status', `${label(p)} is held by Tentacles and cannot continue moving.`, rule);
    return held;
  }
  const r = ctx.roll({
    dice: [6],
    interpret: ([n]) => (n === 6 || (n !== 1 && n + t.st - p.st >= 6) ? 'held' : 'free'),
    cacheKey: `tent|${t.st - p.st}`,
    by: t.team,
    judge: (v) => (v === 'held' ? 1 : -1),
    prefer: (v) => v === 'free',
  });
  const n = r.faces[0];
  ctx.emit('roll', `Tentacles (${label(t)}): rolled ${n} +${t.st} ST −${p.st} ST = ${n + t.st - p.st}; needs 6+ — ${r.value === 'held' ? `${label(p)} is held and the activation ends` : 'no effect'}.`, rule);
  return r.value === 'held';
}

function stepTargetReason(s: GameState, p: Player, step: PathStep): string | null {
  const from = p.pos as Coord;
  const to = step.to;
  if (!inBounds(to)) return 'Players can never voluntarily move off the pitch.';
  if (playerAt(s, to)) return `${fmt(to)} is occupied.`;
  const held = heldInPlace(s, p);
  if (held) return held;
  if (step.kind === 'step') return adjacent(from, to) ? null : `${fmt(to)} is not adjacent to ${fmt(from)}.`;
  if (dist(from, to) !== 2) return 'A Jump/Leap must land two squares away.';
  return jumpedSquare(s, p, from, to, step.kind) ? null : `No valid square to ${step.kind} over between ${fmt(from)} and ${fmt(to)}.`;
}

/** False means Steady Footing prevented a fall in the square the player was trying to leave. */
function moveStep(ctx: Ctx, p: Player, act: Activation, step: PathStep, opts: StepOptions): boolean {
  const s = ctx.s;
  const reason = stepTargetReason(s, p, step);
  if (reason) throw new IllegalAction(reason);
  const from = p.pos as Coord;
  const to = step.to;
  const isJump = step.kind !== 'step';
  const cost = isJump ? 2 : 1;
  // Rowana Forestfoot's Bounding Leap (p.207): once per game, declared before any dice for the Leap are rolled —
  // no negative modifiers to its Agility Test, and she may re-roll it.
  let bounding = false;
  if (step.kind === 'leap' && starReady(s, p, 'rowana')) {
    const hurt = Math.max(markersOf(s, from, p.team).length, markersOf(s, to, p.team).length) > 0;
    bounding = askStar(ctx, p, `Leap ${fmt(from)} → ${fmt(to)} with no negative modifiers, and a re-roll if it fails?`, 'Use Bounding Leap', hurt);
    if (bounding) spendStar(ctx, p, `no negative modifiers for this Leap, and she may re-roll it.`);
  }
  // Rushes come first (p.58). A failed Rush for a normal step falls in the target square;
  // a failed Rush before a Jump falls in the current square (p.56).
  payMovement(ctx, p, act, cost, isJump ? null : to, `move to ${fmt(to)}`, opts.leaveBall);

  const markersFrom = markersOf(s, from, p.team);
  const leaving = markersFrom.length > 0;
  const incorporeal = !!act.starFlags?.includes('incorporeal');
  const displacementMarkers = opts.reactionPasserId ? markersFrom.filter((q) => q.id !== opts.reactionPasserId) : markersFrom;
  const failedMove = ffbParity(s, 6) && opts.reactionMove ? 'falls over (ends the reaction moves)' : 'falls over — Turnover';

  if (leaving && (isJump || !incorporeal || !ffbParity(s, 12)) && tentacles(ctx, p, from)) {
    act.over = true;
    throw new ActionStop('held');
  }

  // Pogo (p.133; FFB) ignores every negative modifier, so Diving Tackle's −2 cannot apply and is never offered.
  const dtCandidates = leaving && step.kind !== 'pogo' ? displacementMarkers.filter((q) => canUse(q, 'divingTackle')) : [];
  const ptCount = leaving && markersFrom.some((q) => canUse(q, 'prehensileTail')) ? 1 : 0;
  const armBar = markersFrom.filter((q) => canUse(q, 'armBar'));

  if (!isJump) {
    // move into the square first, then Dodge if leaving a Marked square (p.55)
    if (opts.leaveBall) leaveBallBehind(ctx, p);
    p.pos = { ...to };
    ctx.emit('move', `${label(p)} moves ${fmt(from)} → ${fmt(to)}.`, R.move, { playerId: p.id, from, to });
    // Gretchen Wächter's Incorporeal (p.200): no Dodge rolls for the rest of her activation (nor Diving Tackle on them).
    if (leaving && incorporeal) ctx.emit('note', `${label(p)} leaves ${fmt(from)} without a Dodge roll (Incorporeal).`, { page: 200, title: 'Gretchen Wächter: Incorporeal' });
    if (leaving && !incorporeal) {
      const markersTo = markersOf(s, to, p.team).filter((q) => !hasSkill(q, 'titchy'));
      const mods: Mod[] = [];
      if (markersTo.length && !hasSkill(p, 'stunty')) mods.push({ label: `Marked x${markersTo.length} in ${fmt(to)}`, value: -markersTo.length });
      if (ptCount) {
        mods.push({ label: 'Prehensile Tail', value: -1, ...(ffbParity(s, 6) ? { optionalSkill: 'prehensileTail', optionalTeam: other(p.team) } : {}) });
      }
      if (canUse(p, 'twoHeads')) mods.push({ label: 'Two Heads', value: 1, optionalSkill: 'twoHeads' });
      if (hasSkill(p, 'titchy')) mods.push({ label: 'Titchy', value: 1 });
      const tackle = markersFrom.some((q) => canUse(q, 'tackle'));
      const btAvail = canUse(p, 'breakTackle') && !p.usage.breakTackle;
      const res = rollTest(ctx, {
        kind: 'dodge',
        player: p,
        label: `Dodge from ${fmt(from)} to ${fmt(to)}`,
        target: p.ag,
        mods,
        rule: R.dodge,
        skillReroll: { id: 'dodge', name: tackle ? 'Dodge (cancelled by Tackle)' : 'Dodge', available: canUse(p, 'dodge') && !p.usage.dodgeReroll && !tackle, markUsed: () => (p.usage.dodgeReroll = true) },
        teamReroll: true,
        proAllowed: true,
        bonus: btAvail ? { id: 'breakTackle', name: 'Break Tackle', value: breakTackleValue(p), markUsed: () => (p.usage.breakTackle = true) } : undefined,
        lateMalus: dtCandidates.length ? -2 : undefined,
        onFail: failedMove,
        extra: tackle ? { tackle: true } : undefined,
      });
      const dt = offerDivingTackle(ctx, p, dtCandidates, from, res, 'Dodge');
      const ok = dt ? res.lateOutcome === 'S' : res.success;
      if (dt) {
        dt.pos = { ...from };
        goDown(ctx, dt, { kind: 'placedProne', reason: 'Diving Tackle' });
      }
      // FAQ May 2026 p.55: Shadowing happens only after a SUCCESSFUL Dodge (a Dodge turned into a failure by Diving Tackle is a failure).
      if (ok || !faq2026(ctx.s)) shadowing(ctx, p, from, displacementMarkers);
      if (!ok) {
        // Steady Footing (FAQ May 2026 p.136): the player stays Standing in the square entered and the movement continues.
        if (!(goDown(ctx, p, { kind: 'fellOver', reason: 'failed Dodge', armBar }).avoided && faq2026(ctx.s))) throw new ActionStop('fell');
      }
    }
  } else {
    const carrier = ballHolder(s);
    const choiceCanMatter = ctx.mode === 'execute' && ffbParity(s, 11) && !bounding && !opts.reactionMove
      && s.turn.active === p.team && !s.match?.pendingPhase && s.teams[p.team].turn <= 6
      && (step.kind === 'pogo' || step.kind === 'leap') && carrier?.team === p.team && carrier.id !== p.id
      && !carrier.activated && canScoreWithoutDice(s, carrier);
    const mods = jumpMods(s, p, from, to, step.kind, bounding, choiceCanMatter);
    const ignoresDivingTackle = bounding && ffbParity(s, 12);
    const verb = step.kind === 'step' ? 'Move' : step.kind === 'jump' ? 'Jump' : step.kind === 'leap' ? 'Leap' : 'Pogo';
    const res = rollTest(ctx, {
      kind: 'jump',
      player: p,
      at: to,
      label: `${verb} from ${fmt(from)} to ${fmt(to)}`,
      target: p.ag,
      mods,
      effectiveMods: choiceCanMatter ? (selected) => resolveJumpModifiers(selected, step.kind) : undefined,
      rule: step.kind === 'jump' ? R.jump : { page: step.kind === 'leap' ? 130 : 133, title: verb },
      outcome: (n, m) => (n === 1 ? 'F1' : d6Success(n, p.ag, m) ? 'S' : 'F'),
      outcomeKey: `jump${p.ag}`,
      subkind: step.kind,
      skillReroll: bounding ? { id: 'leap', name: 'Bounding Leap (Rowana Forestfoot)', available: true } : undefined,
      teamReroll: true,
      proAllowed: true,
      lateMalus: dtCandidates.length ? (ignoresDivingTackle ? 0 : -2) : undefined,
      onFail: failedMove,
    });
    const diver = offerDivingTackle(ctx, p, dtCandidates, from, res, verb, ignoresDivingTackle);
    const outcome = diver ? res.lateOutcome : res.outcome;
    if (outcome === 'F1') {
      if (ffbParity(s, 10)) ctx.emit('move', `${label(p)} rolled a natural 1 and does not leave ${fmt(from)}.`, R.jump);
      else ctx.emit('move', `${label(p)} rolled a natural 1 and falls over in ${fmt(from)}.`, R.jump);
      const fall = goDown(ctx, p, { kind: 'fellOver', reason: `failed ${verb} (natural 1)`, armBar });
      if (fall.avoided && ffbParity(s, 10)) return false;
      throw new ActionStop('fell');
    }
    if (opts.leaveBall) leaveBallBehind(ctx, p);
    p.pos = { ...to };
    ctx.emit('move', `${label(p)} ${verb === 'Pogo' ? 'pogoes' : verb.toLowerCase() + 's'} ${fmt(from)} → ${fmt(to)}.`, step.kind === 'jump' ? R.jump : { page: 130, title: verb }, { playerId: p.id, from, to, kind: step.kind });
    if (diver) {
      diver.pos = { ...from };
      goDown(ctx, diver, { kind: 'placedProne', reason: 'Diving Tackle' });
    }
    if (outcome !== 'S') {
      if (!(goDown(ctx, p, { kind: 'fellOver', reason: `failed ${verb}`, armBar }).avoided && faq2026(ctx.s))) throw new ActionStop('fell');
    }
  }

  // Sevens Desperate Measure Discarded Banana Skin (Spike! 22 p.15): entering a Tackle Zone of the team that has it.
  if (askBananaSkin(ctx, p, from)) {
    goDown(ctx, p, { kind: 'placedProne', reason: 'Discarded Banana Skin' });
    act.over = true;
    throw new ActionStop('banana skin');
  }
  // Treacherous Trapdoor (Prayer to Nuffle, p.143).
  if (trapdoorCheck(ctx, p)) throw new ActionStop('trapdoor');
  // Picking up the ball (p.57)
  if (opts.reactionMove) {
    ballDisplacedBy(ctx, p);
  } else if (s.ball.kind === 'ground' && eq(s.ball.pos, p.pos) && !opts.noPickup) {
    pickUp(ctx, p);
  }
  if (hasBall(s, p) && inScoringEndZone(p.team, p.pos as Coord)) checkTouchdown(ctx, true);
  return true;
}

function shadowing(ctx: Ctx, p: Player, from: Coord, markersFrom: Player[]): void {
  const revised = ffbParity(ctx.s, 10);
  const cands = markersFrom.filter((q) => canUse(q, 'shadowing') && (q.usage.shadowing ?? 0) < q.ma && (!revised || !heldInPlace(ctx.s, q)));
  if (!cands.length || playerAt(ctx.s, from)) return;
  const rule = { page: 135, title: 'Shadowing' };
  const sh = chooseOne(ctx, cands, 'shadowing', `${label(p)} dodged out of ${fmt(from)}. Use Shadowing (4+) to follow into the vacated square?`, rule, true);
  if (!sh) return;
  sh.usage.shadowing = (sh.usage.shadowing ?? 0) + 1;
  const name = `Shadowing (${label(sh)})`;
  const follows = ffbParity(ctx.s, 6) && ctx.s.phase === 'play' && sh.team === ctx.s.turn.active
    ? rollTest(ctx, { kind: 'shadowing', player: sh, label: name, target: 4, mods: [], rule, teamReroll: true, proAllowed: false, onFail: 'stays where they are' }).success
    : plainD6(ctx, `${name} needs 4+`, rule, (n) => n >= 4, 'shadow4', 'F', sh.team).ok;
  if (follows && !playerAt(ctx.s, from)) {
    const old = sh.pos as Coord;
    sh.pos = { ...from };
    ctx.emit('move', `${label(sh)} shadows from ${fmt(old)} into ${fmt(from)}.`, rule, { playerId: sh.id, from: old, to: from });
    if (revised && !trapdoorCheck(ctx, sh)) ballDisplacedBy(ctx, sh);
  }
}

/** Pickup modifiers, including the non-Agility Secure roll (FAQ p.59). */
export function pickUpMods(ctx: Ctx, p: Player, secure = false): Mod[] {
  const s = ctx.s;
  const mods: Mod[] = [];
  const m = secure ? 0 : markersOf(s, p.pos as Coord, p.team).length;
  const rain = s.weather === 'pouringRain' ? 1 : 0;
  const big = canUse(p, 'bigHand') && (!secure || ffbParity(s, 4));
  const canDecline = big && ffbParity(s, 5);
  if (m && (!big || canDecline)) mods.push({ label: `Marked x${m}`, value: -m });
  if (rain && (!big || canDecline)) mods.push({ label: 'Pouring Rain', value: -1 });
  if (canDecline && m + rain) mods.push({ label: 'Big Hand', value: m + rain, optionalSkill: 'bigHand' });
  if (!secure && canUse(p, 'extraArms')) mods.push({ label: 'Extra Arms', value: 1, optionalSkill: 'extraArms' });
  return mods;
}

/** Voluntary pick-up of the ball (p.57). Throws ActionStop on failure (Turnover). */
export function pickUp(ctx: Ctx, p: Player): void {
  const s = ctx.s;
  const res = rollTest(ctx, {
    kind: 'pickup',
    player: p,
    label: `${label(p)} picks up the ball in ${fmt(p.pos)}`,
    target: p.ag,
    mods: pickUpMods(ctx, p),
    rule: R.pickUp,
    skillReroll: { id: 'sureHands', name: 'Sure Hands', available: canUse(p, 'sureHands') },
    teamReroll: true,
    proAllowed: true,
    onFail: 'the ball bounces — Turnover',
    autoFail: hasSkill(p, 'noBall') ? 'No Ball' : undefined,
  });
  if (res.success) {
    s.ball = { kind: 'held', playerId: p.id };
    ctx.emit('ball', `${label(p)} picks up the ball.`, R.pickUp, { holder: p.id });
    return;
  }
  ctx.setTurnover(`${label(p)} failed to pick up the ball`, R.turnover);
  const act = s.turn.activation;
  if (act) act.over = true;
  bounce(ctx, p.pos as Coord);
  throw new ActionStop('pickup failed');
}

/**
 * The square jumped over between `from` and `to`, or null if not allowed.
 * Jump (p.56): over a Prone/Stunned player into a square adjacent to them and
 * not adjacent to the jumper. Leap/Pogo (p.130/133): over any adjacent square.
 */
export function jumpedSquare(s: Ctx['s'], p: Player, from: Coord, to: Coord, kind: PathStep['kind'], allowed?: (square: Coord) => boolean): Coord | null {
  if (dist(from, to) !== 2) return null;
  const cands: Coord[] = [];
  for (let dx = -1; dx <= 1; dx++)
    for (let dy = -1; dy <= 1; dy++) {
      if (!dx && !dy) continue;
      const c = { x: from.x + dx, y: from.y + dy };
      if (!inBounds(c) || (allowed && !allowed(c))) continue;
      if (adjacent(c, to) && !adjacent(from, to)) cands.push(c);
    }
  for (const c of cands) {
    const occ = playerAt(s, c);
    if (kind === 'jump') {
      if (occ && occ.stance !== 'standing') return c;
    } else if (kind === 'leap' && canUse(p, 'leap')) return c;
    else if (kind === 'pogo' && canUse(p, 'pogo')) return c;
  }
  return null;
}

/**
 * The modifiers of the Agility Test for a Jump (p.56), Leap (p.130) or Pogo (p.133) from `from` to `to` — the
 * one function used both to roll the test and to show it while planning (so the shown odds are the rolled odds).
 * Jump: −1 per opponent Marking the square left or the square jumped into, whichever is higher (Prehensile Tail −1
 * more); Leap reduces that by 1 to a minimum of −1; Pogo and Bounding Leap ignore negative modifiers; Very Long Legs +1.
 */
export function jumpMods(s: Ctx['s'], p: Player, from: Coord, to: Coord, kind: PathStep['kind'], bounding = false, allowDecline = false): Mod[] {
  const markersFrom = markersOf(s, from, p.team);
  const ptCount = markersFrom.length > 0 && markersFrom.some((q) => canUse(q, 'prehensileTail')) ? 1 : 0;
  const markersTo = markersOf(s, to, p.team).filter((q) => q.id !== p.id).length;
  const worst = Math.max(markersFrom.length, markersTo);
  let neg = -worst - ptCount;
  const autoLeap = kind === 'leap' && !allowDecline;
  if (autoLeap && neg < 0) neg = Math.min(-1, neg + 1);
  if ((kind === 'pogo' && !allowDecline) || bounding) neg = 0;
  const mods: Mod[] = [];
  if (neg) {
    const marking = `Marked (max of ${markersFrom.length}/${markersTo})`;
    const leap = autoLeap ? ', Leap −1' : '';
    if (ffbParity(s, 6) && ptCount) {
      const base = autoLeap ? Math.min(-1, 1 - worst) : -worst;
      mods.push({ label: marking + leap, value: base });
      if (neg < base) mods.push({ label: 'Prehensile Tail', value: neg - base, optionalSkill: 'prehensileTail', optionalTeam: other(p.team) });
    } else {
      mods.push({ label: marking + (ptCount ? ' + Prehensile Tail' : '') + leap, value: neg });
    }
  }
  if (allowDecline && kind === 'pogo' && neg < 0) mods.push({ label: 'Pogo', value: 0, optionalSkill: 'pogo' });
  if (allowDecline && kind === 'leap' && neg < -1) mods.push({ label: 'Leap', value: 0, optionalSkill: 'leap' });
  if (canUse(p, 'veryLongLegs')) mods.push({ label: 'Very Long Legs', value: 1, optionalSkill: 'veryLongLegs' });
  return mods;
}

function resolveJumpModifiers(mods: Mod[], kind: PathStep['kind']): Mod[] {
  const skill = mods.find((mod) => mod.optionalSkill === kind);
  if (!skill) return mods;
  if (kind === 'pogo') return mods.filter((mod) => mod !== skill && mod.value >= 0);
  const penalties = mods.filter((mod) => mod.value < 0).reduce((sum, mod) => sum + mod.value, 0);
  if (penalties >= -1) return mods.filter((mod) => mod !== skill);
  return mods.map((mod) => mod === skill ? { ...mod, value: 1 } : mod);
}

export function playerCanActivate(p: Player): boolean {
  return p.location === 'pitch' && (p.stance === 'standing' || p.stance === 'prone') && !p.activated;
}

export { hasTackleZone };
