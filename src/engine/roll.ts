import { Ctx, testWeights, type Mod } from './context';
import { clampD6, d6AtLeastW, d6Success } from './dice';

/** The modified D6 value shown in the log: FAQ May 2026 lets it fall below 1; matches started before it keep the old floor of 1 (exact replay). */
const shownD6 = (s: { rulesEdition?: string }, v: number): number => (s.rulesEdition === 'faq2026' ? clampD6(v) : Math.max(1, clampD6(v)));
import { R } from './rules';
import { SKILL_BY_ID } from './skills';
import { canUse, faq2026, ffbParity, hasSkill, label, leaderOnPitch, pitchPlayers, skillValue } from './state';
import type { DecisionOption, GameState, Player, RuleRef, TeamId, TeamState } from './types';
import { askStar, spendStar, starPassOn2, starReady, starTestBonus, starTestReroll } from './stars';

/**
 * Generic D6 test with the full re-roll procedure (p.33):
 *  - modifiers that may be applied after the roll (Break Tackle, p.126),
 *  - one re-roll per dice from a skill, Pro (3+), or a Team / Leader Re-roll
 *    (with the Loner check), never re-rolling a re-roll,
 *  - an optional malus applied after all re-rolls (Diving Tackle, p.127).
 */
export interface TestSpec {
  kind: string;
  player: Player;
  label: string;
  target: number;
  mods: Mod[];
  /** Resolve modifiers whose effect depends on other modifiers selected for the same roll. */
  effectiveMods?: (selected: Mod[]) => Mod[];
  rule: RuleRef;
  /** Outcome for a natural roll and a total modifier. Default: 'S' / 'F'. */
  outcome?: (natural: number, mod: number) => string;
  /** Identifies a custom outcome function for caching (required with `outcome`). */
  outcomeKey?: string;
  isSuccess?: (o: string) => boolean;
  /** Skill that grants a re-roll of this test. */
  skillReroll?: { id: string; name: string; available: boolean; markUsed?: () => void };
  /** Team re-rolls may be used for this kind of roll. */
  teamReroll: boolean;
  /** Label for keeping an already successful outcome that a coach may try to improve. */
  keepSuccessfulOutcome?: (outcome: string) => string | undefined;
  /** Pro may be used for this kind of roll. */
  proAllowed: boolean;
  /** Bonus that may be applied after the roll (Break Tackle). */
  bonus?: { id: string; name: string; value: number; markUsed: () => void };
  /** Malus the opposing coach may apply after all re-rolls (Diving Tackle: -2). */
  lateMalus?: number;
  onFail: string;
  /** Automatic failure without rolling (e.g. No Ball). */
  autoFail?: string;
  extra?: Record<string, unknown>;
  /** Square where the roll happens (drawn on the pitch in previews). */
  at?: { x: number; y: number };
  /** Not the ball (a bomb): the Sevens Veteran re-roll does not apply. */
  notBall?: boolean;
  /** Jump / Leap / Pogo for a 'jump' test (Jordell Freshbreeze's Swift as the Breeze covers a Leap, not a Jump). */
  subkind?: string;
}

/**
 * Blood Bowl Sevens Veteran (Spike! 22 p.13): once per game, when the Veteran fails to pick up the ball,
 * catch the ball or make a Pass Action (a Passing Ability Test that is not Accurate), it may re-roll the
 * dice. Not a Team Re-roll (no Loner roll); a die is still never re-rolled twice.
 */
const VETERAN_KINDS = new Set(['pickup', 'secure', 'catch', 'pass']);
export const VETERAN_RULE: RuleRef = { page: 13, title: 'Veterans', source: 'sevens' };

export function veteranRerollFor(spec: Pick<TestSpec, 'kind' | 'player' | 'notBall'>): boolean {
  return spec.player.veteran === 'ready' && VETERAN_KINDS.has(spec.kind) && !spec.notBall;
}

export interface TestResult {
  outcome: string;
  success: boolean;
  natural: number;
  modTotal: number;
  rerolled: boolean;
  /** Outcome if the late malus is applied. */
  lateOutcome?: string;
}

export function modSum(mods: Mod[]): number {
  return mods.reduce((a, m) => a + m.value, 0);
}

export function fmtMods(mods: Mod[]): string {
  if (!mods.length) return 'no modifiers';
  return mods.map((m) => `${m.value >= 0 ? '+' : ''}${m.value} ${m.label}`).join(', ');
}

/**
 * Spend one Team Re-roll. A free re-roll from Brilliant Coaching (p.48) is
 * lost at the end of the Drive, so it is always the one spent first.
 */
export function spendTeamReroll(t: TeamState, n = 1): void {
  t.rerolls -= n;
  if (t.bonusRerolls) t.bonusRerolls = Math.max(0, t.bonusRerolls - n);
}

export const CAPTAIN_RULE: RuleRef = { page: 155, title: 'Team Captain' };

/** The team's Team Captain (p.155) if it is on the pitch (standing, Prone or Stunned). */
export function captainOnPitch(s: GameState, team: TeamId): Player | undefined {
  if (!s.teams[team].specialRules?.includes('Team Captain')) return undefined;
  return pitchPlayers(s, team).find((p) => p.captain);
}

/**
 * Use one Team Re-roll (p.33). Team Captain (p.155): while the Captain is on
 * the pitch the coach rolls a D6 — on a natural 6 the Team Re-roll is free
 * (given back, including a Brilliant Coaching one).
 */
export function useTeamReroll(ctx: Ctx, team: TeamId, what = ''): void {
  const t = ctx.s.teams[team];
  const bonus = (t.bonusRerolls ?? 0) > 0;
  spendTeamReroll(t);
  ctx.emit('reroll', `Team Re-roll used${what} (${t.rerolls} Team Re-roll${t.rerolls === 1 ? '' : 's'} left).`, R.rerolls);
  applyCaptainRefund(ctx, team, () => {
    t.rerolls += 1;
    if (bonus) t.bonusRerolls = (t.bonusRerolls ?? 0) + 1;
  });
}

function applyCaptainRefund(ctx: Ctx, team: TeamId, refund: () => void): void {
  const cap = captainOnPitch(ctx.s, team);
  if (!cap) return;
  const r = ctx.roll({ dice: [6], interpret: ([n]) => (n === 6 ? 'S' : 'F'), cacheKey: 'captain6', by: team, judge: (v) => (v === 'S' ? 1 : -1) });
  const free = r.value === 'S';
  if (free) refund();
  ctx.emit('roll', `Team Captain ${label(cap)}: rolled ${r.faces[0]} — ${free ? 'a natural 6, the Team Re-roll is free' : 'the Team Re-roll is spent'}.`, CAPTAIN_RULE, { playerId: cap.id, captainFree: free });
}

/** Leader follows the ordinary Team Re-roll rules (p.130), including Team Captain (p.155). */
export function useLeaderReroll(ctx: Ctx, team: TeamId, onBlock = false): void {
  const t = ctx.s.teams[team];
  t.leaderReroll = false;
  const message = onBlock
    ? `Leader Re-roll used on the block dice (${t.rerolls} left).`
    : `Leader Re-roll used (${t.rerolls} Team Re-roll${t.rerolls === 1 ? '' : 's'} left).`;
  ctx.emit('reroll', message, R.rerolls);
  if (ffbParity(ctx.s, 13)) {
    applyCaptainRefund(ctx, team, () => { t.leaderReroll = true; });
  }
}

function canSpendTeamReroll(s: GameState, team: TeamId): boolean {
  // The ball lands after the kick-off event (p.49). Charge! activations remain in play and may re-roll (May 2026 FAQ).
  return s.turn.active === team && (s.phase !== 'kickoff' || !ffbParity(s, 10));
}

/** Team Mascot (Inducement, p.144): its extra Team Re-roll can be used by the active team this half. */
export function mascotAvailable(ctx: Ctx, team: TeamId): boolean {
  return canSpendTeamReroll(ctx.s, team) && !!ctx.s.teams[team].mascotReroll;
}

/** Team Mascot: roll a D6 before using its Team Re-roll — 4+ it is used (and spent), 1-3 it is lost for this half. */
export function mascotCheck(ctx: Ctx, team: TeamId): boolean {
  const t = ctx.s.teams[team];
  t.mascotReroll = false;
  const r = ctx.roll({ dice: [6], interpret: ([n]) => (n >= 4 ? 'S' : 'F'), cacheKey: 'mascot4', by: team, judge: (v) => (v === 'S' ? 1 : -1) });
  const rule = { page: 144, title: 'Team Mascot' };
  ctx.emit('roll', `Team Mascot: ${r.faces[0]} — ${r.value === 'S' ? 'the Team Re-roll can be used' : 'the Mascot is ineffective: its Team Re-roll is lost for this half'}.`, rule);
  return r.value === 'S';
}

/**
 * Team Captain with the Team Mascot (FAQ May 2026 p.144): after the Mascot's re-roll was used (its D6 4+ succeeded), the coach
 * may test whether it is free, as for any Team Re-roll — a natural 6 gives the Mascot's Team Re-roll back. Every later use
 * needs its own D6 4+ (the Mascot can be ineffective the second time).
 */
export function mascotCaptainFree(ctx: Ctx, team: TeamId): boolean {
  const cap = captainOnPitch(ctx.s, team);
  if (!cap) return false;
  const r = ctx.roll({ dice: [6], interpret: ([n]) => (n === 6 ? 'S' : 'F'), cacheKey: 'captain6', by: team, judge: (v) => (v === 'S' ? 1 : -1) });
  const free = r.value === 'S';
  if (free) ctx.s.teams[team].mascotReroll = true;
  ctx.emit('roll', `Team Captain ${label(cap)}: rolled ${r.faces[0]} — ${free ? "a natural 6, the Team Mascot's re-roll is free and can be used again (with a new D6 4+)" : "the Team Mascot's re-roll is spent"}.`, CAPTAIN_RULE, { playerId: cap.id, captainFree: free, mascot: true });
  return free;
}

export function teamRerollsAvailable(ctx: Ctx, p: Player): { team: boolean; leader: boolean } {
  const s = ctx.s;
  if (!canSpendTeamReroll(s, p.team)) return { team: false, leader: false };
  const t = s.teams[p.team];
  return { team: t.rerolls > 0, leader: t.leaderReroll && leaderOnPitch(s, p.team) };
}

export function proAvailable(ctx: Ctx, p: Player): boolean {
  const a = ctx.s.turn.activation;
  return !!a && a.playerId === p.id && !a.proUsed && canUse(p, 'pro');
}

export function lonerSuppressorBonus(s: GameState, p: Player): number {
  return s.match?.options.bpLonerSuppressors?.[p.team] ?? 0;
}

/** The raw face needed after the team's equipment bonus. Natural 1 still fails and natural 6 passes. */
export function lonerValue(p: Player, s?: GameState): number | undefined {
  if (!hasSkill(p, 'loner')) return undefined;
  const printed = skillValue(p, 'loner') ?? 4;
  const bonus = s ? lonerSuppressorBonus(s, p) : 0;
  return bonus ? Math.max(2, Math.min(6, printed - bonus)) : printed;
}

export function checkLoner(ctx: Ctx, p: Player, successText: string): boolean {
  const target = lonerValue(p, ctx.s);
  if (!target) return true;
  const result = ctx.roll({ dice: [6], interpret: ([n]) => (n >= target ? 'S' : 'F'), cacheKey: `loner${target}`, by: p.team, judge: (v) => (v === 'S' ? 1 : -1) });
  const ok = result.value === 'S';
  const bonus = lonerSuppressorBonus(ctx.s, p);
  const printed = skillValue(p, 'loner') ?? 4;
  const applied = bonus ? ` + ${bonus} (Loner Suppressant)` : '';
  ctx.emit('roll', `Loner (${printed}+): rolled ${result.faces[0]}${applied} — ${ok ? successText : 'the Team Re-roll is lost'}.`, { page: 131, title: 'Loner' });
  return ok;
}

/** Spend a chosen Team Re-roll and, if necessary, check Loner. The Mascot's 4+ has already succeeded. */
export function grantTestTeamReroll(ctx: Ctx, p: Player, choice: string): boolean {
  if (choice === 'team') useTeamReroll(ctx, p.team);
  else if (choice === 'leader') useLeaderReroll(ctx, p.team);
  else if (faq2026(ctx.s)) mascotCaptainFree(ctx, p.team);
  return checkLoner(ctx, p, 'the re-roll can be used');
}

export function testTeamRerollOptions(ctx: Ctx, p: Player, what: string): DecisionOption[] {
  const available = teamRerollsAvailable(ctx, p);
  const options: DecisionOption[] = [];
  if (available.team) options.push({ id: 'team', label: `Use a Team Re-roll on the ${what}` });
  if (available.leader) options.push({ id: 'leader', label: `Use the Leader Re-roll on the ${what}` });
  if (mascotAvailable(ctx, p.team)) options.push({ id: 'mascot', label: `Use the Team Mascot on the ${what} (4+ first)` });
  return options;
}

/** The Pro 3+ is a separate die (pp.33, 133). A Team Re-roll can retry that check once. */
export function rerollFailedProCheck(ctx: Ctx, p: Player): boolean {
  if (!ffbParity(ctx.s, 16)) return false;
  for (;;) {
    const options = testTeamRerollOptions(ctx, p, 'Pro check');
    if (!options.length) return false;
    const loner = lonerValue(p, ctx.s);
    const choice = ctx.ask({
      type: 'reroll', team: p.team, rule: R.rerolls,
      prompt: `${label(p)} failed Pro. Re-roll the Pro check (3+)${loner ? ` after a Loner ${loner}+ check` : ''}?`,
      options: [...options, { id: 'none', label: 'Keep the failed Pro check' }],
      context: { kind: 'proCheck', playerId: p.id, target: 3 },
    });
    if (choice === 'none') return false;
    if (choice === 'mascot' && !mascotCheck(ctx, p.team)) continue;
    if (!grantTestTeamReroll(ctx, p, choice)) return false;
    const retry = ctx.roll({ dice: [6], interpret: ([n]) => n >= 3 ? 'S' : 'F', cacheKey: 'pro3', by: p.team, judge: (v) => v === 'S' ? 1 : -1 });
    ctx.emit('roll', `Pro check re-rolled: ${retry.faces[0]} — ${retry.value === 'S' ? 'the original die is re-rolled' : 'the original die stands'}.`, { page: 133, title: 'Pro' });
    return retry.value === 'S';
  }
}

export function rollTest(ctx: Ctx, spec: TestSpec): TestResult {
  const outcomeOf = spec.outcome ?? ((n: number, m: number) => (d6Success(n, spec.target, m) ? 'S' : 'F'));
  const isSuccess = spec.isSuccess ?? ((o: string) => o === 'S');
  const effectiveMods = spec.effectiveMods ?? ((selected: Mod[]) => selected);
  let mods = effectiveMods(spec.mods);
  let mod = modSum(mods);
  const late = spec.lateMalus;
  const bonus = spec.bonus;
  // Star Player special rules for this test (stars.ts): a modifier after the roll, a pass on 2+, a re-roll.
  const sb = starTestBonus(ctx.s, spec.player, spec.kind);
  const s2 = starPassOn2(ctx.s, spec.player, spec.kind, spec.subkind);
  const starRr = starTestReroll(ctx.s, spec.player, spec.kind);
  const outcomes = (n: number, value: number): Record<string, string> => {
    const v: Record<string, string> = { o: outcomeOf(n, value) };
    if (bonus) v.b = outcomeOf(n, value + bonus.value);
    if (late !== undefined) {
      v.l = outcomeOf(n, value + late);
      if (bonus) v.bl = outcomeOf(n, value + bonus.value + late);
    }
    if (sb) {
      v.g = outcomeOf(n, value + sb.value);
      if (late !== undefined) v.gl = outcomeOf(n, value + sb.value + late);
    }
    if (s2) v.j = n >= 2 ? 'S' : v.o;
    return v;
  };

  if (ctx.mode === 'plan') recordStep(ctx, spec, outcomeOf, isSuccess, mod);

  if (spec.autoFail) {
    ctx.emit('roll', `${spec.label}: automatically fails (${spec.autoFail}).`, spec.rule, { kind: spec.kind, playerId: spec.player.id, auto: true });
    return { outcome: 'F', success: false, natural: 1, modTotal: mod, rerolled: false, lateOutcome: 'F' };
  }

  const choicesEnabled = ctx.mode === 'execute' && ffbParity(ctx.s, 5);
  const opposed = choicesEnabled && ffbParity(ctx.s, 6)
    ? spec.mods.find((m) => m.optionalSkill && m.optionalTeam && m.optionalTeam !== spec.player.team)
    : undefined;
  const optional = choicesEnabled
    ? [...new Set(spec.mods.flatMap((m) => m.optionalSkill && m !== opposed ? [m.optionalSkill] : []))]
    : [];
  const hasChoices = optional.length > 0 || !!opposed;
  const combinations = !hasChoices ? [] : optional.reduce<string[][]>(
    (combinations, skill) => [...combinations, ...combinations.map((off) => [...off, skill])],
    [[]],
  );
  const buildChoices = (available: Mod[]) => combinations.map((off) => {
    const selected = effectiveMods(available.filter((m) => !m.optionalSkill || !off.includes(m.optionalSkill)));
    return { off, mods: selected, mod: modSum(selected) };
  });
  const withOpposition = buildChoices(spec.mods);
  const withoutOpposition = opposed ? buildChoices(spec.mods.filter((m) => m !== opposed)) : [];
  const chooseModifiers = (n: number) => {
    if (!hasChoices) return;
    let reported = false;
    const reportDie = () => {
      if (reported) return;
      ctx.emit('roll', `${spec.label}: rolled ${n}. Choose any optional modifiers before resolving the result.`, spec.rule,
        { kind: spec.kind, playerId: spec.player.id, natural: n, target: spec.target });
      reported = true;
    };
    let choices = withOpposition;
    if (opposed && withOpposition.some((choice, i) =>
      JSON.stringify(outcomes(n, choice.mod)) !== JSON.stringify(outcomes(n, withoutOpposition[i].mod)))) {
      const skill = SKILL_BY_ID[opposed.optionalSkill!];
      reportDie();
      const pick = ctx.ask({
        type: 'skill',
        team: opposed.optionalTeam!,
        prompt: `${spec.label}: rolled ${n}. Apply ${skill.name} (${opposed.value})?`,
        options: [{ id: 'yes', label: `Apply ${skill.name}` }, { id: 'no', label: `Decline ${skill.name}` }],
        context: { skillModifier: true, skill: skill.id, natural: n },
        rule: { page: skill.page, title: skill.name },
      });
      if (pick === 'no') choices = withoutOpposition;
    }
    const seen = new Set<string>();
    const options = choices.flatMap((choice, i) => {
      const result = outcomes(n, choice.mod);
      const signature = JSON.stringify(result);
      if (seen.has(signature)) return [];
      seen.add(signature);
      const picked = optional.filter((id) => !choice.off.includes(id)).map((id) => SKILL_BY_ID[id].name);
      const detail = `Total modifier ${choice.mod >= 0 ? '+' : ''}${choice.mod}. ${isSuccess(result.o) ? 'Success' : result.o === 'F' || result.o === 'F1' ? 'Fails' : result.o}.`;
      return [{ id: String(i), label: picked.length ? `Apply ${picked.join(' and ')}` : 'Decline the optional modifiers', detail }];
    });
    let selection = choices[0];
    if (options.length > 1) {
      reportDie();
      const pick = ctx.ask({
        type: 'skill',
        team: spec.player.team,
        prompt: `${spec.label}: rolled ${n}. Which skill modifiers do you want to apply?`,
        options,
        context: { skillModifier: true, natural: n },
        rule: optional.length === 1 ? { page: SKILL_BY_ID[optional[0]].page, title: SKILL_BY_ID[optional[0]].name } : { page: 121, title: 'Skill use' },
      });
      selection = choices[Number(pick)];
    }
    mods = selection.mods;
    mod = selection.mod;
  };

  const cacheable = !spec.outcome || !!spec.outcomeKey;
  const fullModifier = mod;
  const doRoll = () =>
    ctx.roll({
      dice: [6],
      interpret: ([n]) => outcomes(n, fullModifier),
      by: spec.player.team,
      // Difficulty house rule: a success is good for the tested player's team (with any help that turns it into one).
      judge: (v) => (isSuccess(v.o) || (!!sb && isSuccess(v.g)) || (!!s2 && isSuccess(v.j)) ? 1 : -1),
      // Plan traces follow the outcome that is good for the ACTIVE team.
      prefer: spec.player.team === ctx.s.turn.active ? (v) => isSuccess(v.o) && (late === undefined || isSuccess(v.l)) : (v) => !isSuccess(v.o),
      cacheKey: cacheable ? `t|${spec.outcomeKey ?? 'std'}|${spec.target}|${fullModifier}|${bonus?.value ?? 0}|${late ?? 'x'}|${sb?.value ?? 0}|${s2 ? 1 : 0}` : undefined,
    });

  let bonusUsed = false;
  let starModifier: number | undefined;
  let starIgnoresModifiers = false;
  const describe = (n: number, o: string, prefix: string) => {
    const tot = mod + (bonusUsed && bonus ? bonus.value : 0);
    const modTxt = mods.length || bonusUsed ? `, ${fmtMods(mods)}${bonusUsed && bonus ? `, +${bonus.value} ${bonus.name}` : ''}` : '';
    const res = isSuccess(o) ? 'success' : o === 'F' ? 'failed' : o;
    ctx.emit('roll', `${prefix}${spec.label}: rolled ${n}${tot ? ` (counts as ${shownD6(ctx.s, n + tot)})` : ''}; needs ${spec.target}+${modTxt} — ${res}.`, spec.rule, {
      kind: spec.kind,
      playerId: spec.player.id,
      natural: n,
      target: spec.target,
      modifier: tot,
      outcome: o,
    });
  };

  let r = doRoll();
  let natural = r.faces[0];
  chooseModifiers(natural);
  let v = hasChoices ? outcomes(natural, mod) : r.value;
  let outcome = v.o;
  describe(natural, outcome, '');
  let rerolled = false;

  const offerBonus = () => {
    if (!bonus || bonusUsed || !isSuccess(v.b)) return;
    const protectsDodge = isSuccess(outcome) && ffbParity(ctx.s, 4) && late !== undefined && !isSuccess(v.l) && isSuccess(v.bl);
    if (isSuccess(outcome) && !protectsDodge) return;
    const purpose = protectsDodge ? 'to protect the Dodge against Diving Tackle' : 'to succeed';
    const choice = ctx.ask({
      type: 'breakTackle',
      team: spec.player.team,
      prompt: `${label(spec.player)} rolled ${natural} for ${spec.label}. Apply ${bonus.name} (+${bonus.value}, once per turn) ${purpose}?`,
      options: [
        { id: 'use', label: `Use ${bonus.name} (+${bonus.value})` },
        { id: 'no', label: `Keep ${bonus.name} for later` },
      ],
      rule: { page: 126, title: bonus.name },
    });
    if (choice === 'use') {
      bonusUsed = true;
      bonus.markUsed();
      outcome = v.b;
      const effect = protectsDodge ? 'is protected against Diving Tackle' : 'succeeds';
      ctx.emit('roll', `${bonus.name} applied (+${bonus.value}): ${spec.label} ${effect}.`, { page: 126, title: bonus.name });
    }
  };

  offerBonus();

  // Griff Oberwald's Consummate Professional (+1 to an Agility Test, p.200), Skrull Halfheight's Strong Passing Game
  // (+ST to a Passing Ability Test, p.208), Jordell Freshbreeze's Swift as the Breeze (a Dodge, Leap or Rush passes on
  // a 2+, p.203): once per game each, chosen after seeing the roll.
  const offerStar = () => {
    const revised = ffbParity(ctx.s, 12);
    const successful = isSuccess(outcome);
    const threatened = revised && successful && late !== undefined && !isSuccess(bonusUsed ? v.bl : v.l);
    if (successful && !threatened) return;
    const beforeStar = mod + (revised && bonusUsed && bonus ? bonus.value : 0);
    const withStar = sb ? outcomeOf(natural, beforeStar + sb.value) : undefined;
    const improves = threatened && sb ? isSuccess(outcomeOf(natural, beforeStar + sb.value + (late ?? 0))) : withStar !== undefined && isSuccess(withStar);
    if (sb && withStar !== undefined && improves && starReady(ctx.s, spec.player, sb.id)) {
      const purpose = threatened ? 'to protect the test against Diving Tackle' : 'to succeed';
      if (askStar(ctx, spec.player, `${spec.label}: rolled ${natural}. Apply +${sb.value} (${sb.what}) ${purpose}?`, `Use it: +${sb.value}`, true, 'Keep it for later')) {
        spendStar(ctx, spec.player, `+${sb.value} to ${spec.label} — ${natural} counts as ${shownD6(ctx.s, natural + beforeStar + sb.value)}.`);
        starModifier = sb.value;
        outcome = withStar;
      }
    } else if (s2 && v.j !== undefined && isSuccess(v.j) && starReady(ctx.s, spec.player, 'jordell')) {
      if (askStar(ctx, spec.player, `${spec.label}: rolled ${natural}. Pass it on a 2+ regardless of modifiers?`, 'Use it: the test passes', true, 'Keep it for later')) {
        spendStar(ctx, spec.player, `${spec.label} passes on a 2+ regardless of modifiers (rolled ${natural}).`);
        starIgnoresModifiers = true;
        outcome = v.j;
      }
    }
  };
  offerStar();

  const currentLateOutcome = () => {
    if (late === undefined) return undefined;
    if (ffbParity(ctx.s, 4)) {
      if (starIgnoresModifiers) return outcome;
      if (starModifier !== undefined) {
        const usedBonus = ffbParity(ctx.s, 12) && bonusUsed && bonus ? bonus.value : 0;
        return outcomeOf(natural, mod + usedBonus + starModifier + late);
      }
    }
    return bonusUsed ? v.bl : v.l;
  };

  while (!rerolled) {
    const success = isSuccess(outcome);
    const lateResult = currentLateOutcome();
    // p.55 FAQ and p.127: resolve any re-roll before the opposing coach
    // decides whether to turn a successful Agility Test into a failure.
    const threatened = success && ffbParity(ctx.s, 6) && lateResult !== undefined && !isSuccess(lateResult);
    const keepUpgrade = spec.keepSuccessfulOutcome?.(outcome);
    const keepSuccess = keepUpgrade ?? (threatened ? 'Keep the roll (Diving Tackle may still apply)' : undefined);
    if (success && !keepSuccess) break;
    const options: DecisionOption[] = [];
    if (spec.skillReroll?.available && canUse(spec.player, spec.skillReroll.id)) {
      options.push({ id: 'skill', label: `Re-roll with ${spec.skillReroll.name}` });
    }
    if (spec.proAllowed && proAvailable(ctx, spec.player)) {
      options.push({ id: 'pro', label: 'Use Pro (needs 3+ to re-roll)' });
    }
    if (veteranRerollFor(spec)) options.push({ id: 'veteran', label: 'Use the Veteran re-roll (once per game)' });
    if (starRr && starReady(ctx.s, spec.player, starRr.id)) options.push({ id: 'star', label: `Re-roll with ${starRr.what}` });
    const tr = teamRerollsAvailable(ctx, spec.player);
    const lonerX = lonerValue(spec.player, ctx.s);
    if (spec.teamReroll && tr.team) {
      options.push({ id: 'team', label: `Use a Team Re-roll (${ctx.s.teams[spec.player.team].rerolls} left)${lonerX ? ` — Loner ${lonerX}+ check` : ''}` });
    }
    if (spec.teamReroll && tr.leader) {
      options.push({ id: 'leader', label: `Use the Leader Re-roll${lonerX ? ` — Loner ${lonerX}+ check` : ''}` });
    }
    if (spec.teamReroll && mascotAvailable(ctx, spec.player.team)) {
      options.push({ id: 'mascot', label: `Use the Team Mascot's Team Re-roll (D6 4+ first)${lonerX ? ` — Loner ${lonerX}+ check` : ''}` });
    }
    if (!options.length) break;
    options.push({ id: 'none', label: keepSuccess ?? `No re-roll (${spec.onFail})` });
    let prompt = `${label(spec.player)} — ${spec.label} failed (rolled ${natural}, needs ${spec.target}+${mods.length ? ` with ${fmtMods(mods)}` : ''}). Re-roll?`;
    if (threatened) prompt = `${spec.label}: rolled ${natural}. Diving Tackle could still make this fail. Keep the roll or re-roll it first?`;
    else if (keepSuccess) prompt = `${spec.label}: rolled ${natural}. Keep this outcome or re-roll?`;
    const choice = ctx.ask({
      type: 'reroll',
      team: spec.player.team,
      prompt,
      options,
      rule: R.rerolls,
      context: { natural, target: spec.target, mods, kind: spec.kind, ...(keepUpgrade ? { optionalUpgrade: true } : {}), ...(threatened ? { threatenedByDivingTackle: true } : {}) },
    });
    if (choice === 'none') break;
    if (choice === 'mascot' && !mascotCheck(ctx, spec.player.team)) continue; // lost for the half: another re-roll may be used
    rerolled = true;
    if (choice === 'skill') {
      spec.skillReroll?.markUsed?.();
      ctx.emit('reroll', `${label(spec.player)} uses ${spec.skillReroll?.name} to re-roll.`, spec.rule);
    } else if (choice === 'veteran') {
      spec.player.veteran = 'used';
      ctx.emit('reroll', `${label(spec.player)} uses the Veteran's once-per-game re-roll.`, VETERAN_RULE, { playerId: spec.player.id });
    } else if (choice === 'star') {
      spendStar(ctx, spec.player, `re-roll of ${spec.label}.`);
    } else if (choice === 'pro') {
      const act = ctx.s.turn.activation;
      if (act) act.proUsed = true;
      const pro = ctx.roll({ dice: [6], interpret: ([n]) => (n >= 3 ? 'S' : 'F'), cacheKey: 'pro3', by: spec.player.team, judge: (v) => (v === 'S' ? 1 : -1) });
      ctx.emit('roll', `Pro: rolled ${pro.faces[0]}; needs 3+ — ${pro.value === 'S' ? 'the dice is re-rolled' : ffbParity(ctx.s, 16) ? 'Pro check failed' : 'no re-roll'}.`, { page: 133, title: 'Pro' });
      if (pro.value !== 'S' && !rerollFailedProCheck(ctx, spec.player)) break;
    } else if (choice === 'team' || choice === 'leader' || choice === 'mascot') {
      if (!grantTestTeamReroll(ctx, spec.player, choice)) break;
    }
    r = doRoll();
    natural = r.faces[0];
    chooseModifiers(natural);
    v = hasChoices ? outcomes(natural, mod) : r.value;
    outcome = bonusUsed ? v.b : v.o;
    describe(natural, outcome, 'Re-roll — ');
    offerBonus();
    offerStar();
  }

  return { outcome, success: isSuccess(outcome), natural, modTotal: mod + (bonusUsed && bonus ? bonus.value : 0), rerolled, lateOutcome: currentLateOutcome() };
}

/** Record a plan step for a D6 test without rolling (used by exact sub-solvers). */
export function recordTestStep(ctx: Ctx, spec: TestSpec): void {
  if (ctx.mode !== 'plan') return;
  const outcomeOf = spec.outcome ?? ((n: number, m: number) => (d6Success(n, spec.target, m) ? 'S' : 'F'));
  const isSuccess = spec.isSuccess ?? ((o: string) => o === 'S');
  recordStep(ctx, spec, outcomeOf, isSuccess, modSum(spec.mods));
}

function recordStep(ctx: Ctx, spec: TestSpec, outcomeOf: (n: number, m: number) => string, isSuccess: (o: string) => boolean, mod: number) {
  let pSingle = 0;
  let pAfterLate = 0;
  // A Star Player's once-per-game help after the roll (Griff's +1, Skrull's +ST, Jordell's 2+) is used whenever it
  // turns a failure into a success — as the decision policy does in the match — so the step's odds include it.
  const sb = starTestBonus(ctx.s, spec.player, spec.kind);
  const s2 = starPassOn2(ctx.s, spec.player, spec.kind, spec.subkind);
  const passesWithStar = (f: number, modifier: number) => (!!sb && isSuccess(outcomeOf(f, modifier + sb.value))) || (s2 && f >= 2);
  const okFace = (f: number) => isSuccess(outcomeOf(f, mod)) || passesWithStar(f, mod);
  // Face probabilities of this roll: standard, or the optional difficulty house rule judging success / failure —
  // exactly as the match rolls it.
  const w = testWeights(ctx.s, spec.player.team, okFace);
  const pf = (f: number) => (w ? w[f - 1] : 1 / 6);
  const dodgeBonus = spec.lateMalus !== undefined && ffbParity(ctx.s, 4) ? spec.bonus : undefined;
  const passesWithBonus = (face: number, modifier: number) => !!dodgeBonus && isSuccess(outcomeOf(face, modifier + dodgeBonus.value));
  for (let f = 1; f <= 6; f++) {
    if (okFace(f) || passesWithBonus(f, mod)) pSingle += pf(f);
    if (spec.lateMalus !== undefined) {
      const lateMod = mod + spec.lateMalus;
      if (isSuccess(outcomeOf(f, lateMod)) || passesWithBonus(f, lateMod) || (ffbParity(ctx.s, 12) && passesWithStar(f, lateMod))) pAfterLate += pf(f);
    }
  }
  if (spec.autoFail) pSingle = 0;
  const rerolls: string[] = [];
  let q = 0;
  if (spec.skillReroll?.available && canUse(spec.player, spec.skillReroll.id)) {
    rerolls.push(spec.skillReroll.name);
    q = 1;
  }
  const tr = teamRerollsAvailable(ctx, spec.player);
  const lonerX = lonerValue(spec.player, ctx.s);
  const mascot = mascotAvailable(ctx, spec.player.team);
  const lonerPass = lonerX ? d6AtLeastW(lonerX, testWeights(ctx.s, spec.player.team, (f) => f >= lonerX)) : 1;
  const mascotPass = mascot ? d6AtLeastW(4, testWeights(ctx.s, spec.player.team, (f) => f >= 4)) : 0;
  const teamGrant = (tr.team || tr.leader ? 1 : mascotPass) * lonerPass;
  if (spec.teamReroll) {
    if (tr.team || tr.leader) rerolls.push(lonerX ? `Team Re-roll (Loner ${lonerX}+)` : 'Team Re-roll');
    if (mascot) rerolls.push(lonerX ? `Team Mascot (4+, then Loner ${lonerX}+)` : 'Team Mascot (4+)');
    q = Math.max(q, teamGrant);
  }
  if (spec.proAllowed && proAvailable(ctx, spec.player)) {
    rerolls.push('Pro (3+)');
    const proPass = d6AtLeastW(3, testWeights(ctx.s, spec.player.team, (f) => f >= 3));
    const retry = ffbParity(ctx.s, 16) ? (1 - proPass) * teamGrant * proPass : 0;
    q = Math.max(q, proPass + retry);
  }
  if (veteranRerollFor(spec)) {
    rerolls.push('Veteran (once per game)');
    q = 1;
  }
  const starRr = starTestReroll(ctx.s, spec.player, spec.kind);
  if (starRr && starReady(ctx.s, spec.player, starRr.id)) {
    rerolls.push(starRr.what);
    q = 1;
  }
  const extra: Record<string, unknown> = { ...(spec.extra ?? {}) };
  if (spec.lateMalus !== undefined) extra.pIfDivingTackle = pAfterLate;
  if (spec.bonus) extra.bonus = `${spec.bonus.name} +${spec.bonus.value} available`;
  if (sb) extra.star = `${sb.what}: +${sb.value} after the roll if it turns a failure into a success (included)`;
  else if (s2) extra.star = "Jordell Freshbreeze's Swift as the Breeze: passes on a 2+ (included)";
  ctx.step({
    kind: spec.kind,
    label: spec.label,
    playerId: spec.player.id,
    at: spec.at ?? (spec.player.pos ? { ...spec.player.pos } : undefined),
    dice: 'D6',
    target: spec.target,
    mods: spec.mods,
    pSingle,
    rerolls,
    pWithReroll: rerolls.length && !spec.autoFail ? pSingle + (1 - pSingle) * q * pSingle : undefined,
    onFail: spec.onFail,
    rule: spec.rule,
    extra,
    by: spec.player.team === ctx.s.turn.active ? 'active' : 'opponent',
  });
}

/** A roll that is never re-rolled here (e.g. Tentacles, Shadowing, Steady Footing). */
export function plainD6(
  ctx: Ctx,
  text: string,
  rule: RuleRef,
  success: (n: number) => boolean,
  cacheKey: string,
  /** Which result the acting coach hopes for (used by plan traces). */
  hopeFor: 'S' | 'F' = 'S',
  /** The coach who makes the roll (D6 difficulty house rule); unset = neutral. */
  by?: 'A' | 'B',
): { n: number; ok: boolean } {
  const r = ctx.roll({ dice: [6], interpret: ([n]) => (success(n) ? 'S' : 'F'), cacheKey, prefer: (v) => v === hopeFor, by });
  const n = r.faces[0];
  ctx.emit('roll', `${text}: rolled ${n} — ${r.value === 'S' ? 'success' : 'failed'}.`, rule, { natural: n });
  return { n, ok: r.value === 'S' };
}
