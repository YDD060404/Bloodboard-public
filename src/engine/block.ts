import { adjacent, eq, fmt, inBounds, neighbours, pushSquares } from './board';
import { ballDisplacedBy, bounce, checkTouchdown, throwIn } from './ball';
import { ActionStop, Ctx, IllegalAction } from './context';
import { BLOCK_FACE_LABEL, blockFace, type BlockFace } from './dice';
import { armourAndInjury, bothKnockedDown, blockSkillAvailable, crowdInjury, finishMultipleBlockInjuries, goDown, moveOffPitch, trapdoorCheck } from './injury';
import { payMovement, pickUp } from './move';
import { cheeringBonus, useCheeringBonus } from './match';
import { lonerValue, mascotAvailable, mascotCaptainFree, mascotCheck, proAvailable, rerollFailedProCheck, rollTest, teamRerollsAvailable, useLeaderReroll, useTeamReroll, VETERAN_RULE } from './roll';
import { R } from './rules';
import { foulAppearance, pileDriver, targetReactions } from './reactions';
import { BLOCKS_BEING_BLOCKED, gated, SKILL_BY_ID } from './skills';
import { canUse, faq2026, ffbParity, hasBall, hasSkill, hasTackleZone, heldInPlace, isChomped, label, markersOf, pitchPlayers, playerAt, skillKeywords } from './state';
import type { Activation, Coord, DecisionOption, GameState, Player, TeamId } from './types';
import { askStar, grabForbidden, grantTempSkill, spendStar, STAR_BY_ID, starReady } from './stars';

export interface BlockContext {
  isBlitz: boolean;
  /** The attacker declared a Block Action (Grab, Brawler need a declared Block). */
  declaredBlock: boolean;
  /**
   * Ball & Chain (p.124): the Block made when the player moves into a Standing
   * player's square — team-mates too (their coach picks the result), Foul
   * Appearance and Trickster are ignored, Fend cannot be used.
   */
  ballAndChain?: boolean;
  /** Squig Rage declared a regular Block. Ball & Chain still makes the follow-up compulsory. */
  rageChain?: boolean;
  /** Multiple Block (p.132): one of two simultaneous Blocks — no Follow-up. */
  multiple?: boolean;
  /**
   * Historical FFB-style Multiple Block excludes both targets from assisting.
   * The May 2026 FAQ permits eligible defensive assists from the other target.
   */
  multipleTargets?: string[];
  /** Multiple Block snapshots the attacker's Mighty Blow before either result. */
  multipleMightyBlow?: boolean;
  /**
   * Multiple Block, second target: no Cheering Fans assist (FFB b53c682 StepBlockRollMultiple 223-236 counts the dice of
   * each target in turn and removes the team's additional assist — granted by Cheering Fans, StepApplyKickoffResult
   * 477-517 — after the first one).
   */
  noCheering?: boolean;
  /** Multiple Block: the attacker is already down from the other Block — only the target is affected. */
  attackerDown?: boolean;
  /** Maple Highgrove's Vicious Vines (p.204): the target is 2 squares away — no Follow-up. */
  reach?: boolean;
}

export interface StrengthInfo {
  attST: number;
  defST: number;
  attBase: number;
  offAssists: Player[];
  defAssists: Player[];
  dice: number;
  chooser: 'attacker' | 'defender';
  notes: string[];
}

function assistEligible(ctx: Ctx, helper: Player, target: Player, other: Player, helperIsAttackerSide: boolean): boolean {
  void other;
  return assistReason(ctx.s, helper, target, helperIsAttackerSide) === null;
}

/**
 * Why `helper` cannot assist against `target` (p.61, Guard p.129), or null if
 * it assists. `target` is the player being helped against (the defender for
 * offensive assists, the attacker for defensive ones).
 */
export function assistReason(s: GameState, helper: Player, target: Player, helperIsAttackerSide: boolean): string | null {
  if (helper.location !== 'pitch' || !helper.pos) return 'not on the pitch';
  if (helper.stance !== 'standing') return helper.stance === 'prone' ? 'Prone (no Tackle Zone)' : 'Stunned (no Tackle Zone)';
  if (helper.distracted) return 'Distracted (no Tackle Zone)';
  if (!hasTackleZone(helper) || helper.eyeGouged) return 'has no Tackle Zone';
  if (!target.pos || !adjacent(helper.pos, target.pos)) return `not adjacent to ${label(target)} (does not Mark them)`;
  const markers = markersOf(s, helper.pos, helper.team).filter((m) => m.id !== target.id);
  if (!markers.length) return null;
  const who = markers.map((m) => label(m)).join(', ');
  if (!canUse(helper, 'guard')) return `Marked by ${who}`;
  // Defensive (p.127): during its opponent's Turn, players it Marks cannot use Guard.
  if (helperIsAttackerSide) {
    const defensive = markersOf(s, helper.pos, helper.team).some((m) => canUse(m, 'defensive') && m.team !== s.turn.active);
    if (defensive) return `Marked by ${who}; Guard is cancelled by Defensive`;
  }
  return null;
}

/** Strength comparison including assists (p.60-61). `attBase` may be raised by Dauntless. */
export function blockStrength(ctx: Ctx, att: Player, def: Player, bc: BlockContext, attBaseOverride?: number): StrengthInfo {
  const notes: string[] = [];
  const attBase = attBaseOverride ?? att.st;
  let attST = attBase;
  if (bc.isBlitz && canUse(att, 'horns')) {
    attST += 1;
    notes.push('Horns +1');
  }
  // A Ball & Chain Block against a team-mate: strength against strength, no assists (interpretation, docs/RULES_COVERAGE.md).
  const sameTeam = def.team === att.team;
  const notTarget = (q: Player) => !bc.multipleTargets?.includes(q.id);
  const offAssists = sameTeam ? [] : pitchPlayers(ctx.s, att.team).filter((q) => q.id !== att.id && notTarget(q) && assistEligible(ctx, q, def, att, true));
  const defAssists = sameTeam ? [] : pitchPlayers(ctx.s, def.team).filter((q) => q.id !== def.id && notTarget(q) && assistEligible(ctx, q, att, def, false));
  attST += offAssists.length;
  // Cheering Fans (p.48): +1 Offensive Assist on the team's first Block of its next Turn. FFB b53c682: bb2025
  // RollMechanic.getTotalAttackerStrength adds the team's additional assist to any block (Block, Blitz, …) and bb2025
  // StepBlockRoll removes it once that block is rolled.
  if (cheeringApplies(ctx.s, bc) && cheeringBonus(ctx.s, att.team)) {
    attST += 1;
    notes.push('Cheering Fans +1 Offensive Assist');
  }
  const defST = def.st + defAssists.length;
  let dice = 1;
  let chooser: 'attacker' | 'defender' = 'attacker';
  if (attST > defST) {
    dice = attST > 2 * defST ? 3 : 2;
  } else if (defST > attST) {
    dice = defST > 2 * attST ? 3 : 2;
    chooser = 'defender';
  }
  return { attST, defST, attBase, offAssists, defAssists, dice, chooser, notes };
}

export function blockBlockedReason(ctx: Ctx, att: Player, def: Player, bc?: BlockContext): string | null {
  if (def.team === att.team && !bc?.ballAndChain) return 'You can only Block opposition players.';
  if (def.location !== 'pitch' || def.stance !== 'standing') return 'The target of a Block must be a Standing player (p.60).';
  if (!hasTackleZone(att)) return 'The blocker must be Standing and not Distracted to Mark the target (p.60).';
  if (bc?.reach) {
    if (!att.pos || !def.pos || Math.max(Math.abs(att.pos.x - def.pos.x), Math.abs(att.pos.y - def.pos.y)) !== 2) return 'Vicious Vines: the target must be exactly 2 squares away.';
  } else if (!att.pos || !def.pos || !adjacent(att.pos, def.pos)) return 'The target must be adjacent (Marked by the blocker).';
  for (const id of BLOCKS_BEING_BLOCKED) {
    if (hasSkill(def, id) && gated(id)) return `Not available yet: Blocks against a player with ${SKILL_BY_ID[id]?.name ?? id} are disabled in this version.`;
  }
  if (hasSkill(def, 'dumpOff') && hasBall(ctx.s, def) && gated('dumpOff')) return 'Not available yet: Blocks against a ball carrier with Dump-off are disabled in this version.';
  return null;
}

type Pool = BlockFace[];

/** Block dice judged for the difficulty house rule: the value of the face the choosing coach would take, for `team`. */
type PoolJudge = { team: TeamId; value: (fresh: Pool) => number };

function rollPool(ctx: Ctx, n: number, judge?: PoolJudge): Pool {
  const r = ctx.roll({
    dice: Array.from({ length: n }, () => 6),
    interpret: (faces) => faces.map(blockFace).sort(),
    key: (v) => v.join(','),
    cacheKey: `block${n}`,
    display: 'block',
    ...(judge ? { judge: judge.value, judgeFor: judge.team } : {}),
  });
  return r.value;
}

/** How good a Block result is for the attacker, −1…+1 (the same scale the plan previews rank faces by). */
export function blockFaceValue(face: BlockFace, att: Player, def: Player, isBlitz: boolean): number {
  let f = face;
  if (f === 'stumble') f = canUse(def, 'dodge') && !canUse(att, 'tackle') ? 'push' : 'pow';
  switch (f) {
    case 'pow':
      return 1;
    case 'push':
      return 0.33;
    case 'playerDown':
      return -1;
    case 'bothDown': {
      const attUp = canUse(att, 'block');
      const defUp = canUse(def, 'block');
      let sc: number;
      if (attUp && !defUp) sc = 1;
      else if (attUp && defUp) sc = 0;
      else if (!attUp && !defUp) sc = canUse(att, 'wrestle') ? 0.17 : -0.5;
      else sc = canUse(att, 'wrestle') ? 0 : -1;
      if (isBlitz && canUse(att, 'juggernaut')) sc = Math.max(sc, 0.33);
      return sc;
    }
    default:
      return 0;
  }
}

function poolText(pool: Pool): string {
  return pool.map((f) => BLOCK_FACE_LABEL[f]).join(' / ');
}

function effectiveFace(f: BlockFace, att: Player, def: Player): BlockFace {
  if (f !== 'stumble') return f;
  const dodge = canUse(def, 'dodge') && !canUse(att, 'tackle');
  return dodge ? 'push' : 'pow';
}

function blockInterruptedByReactions(ctx: Ctx, att: Player, def: Player, bc: BlockContext, act: Activation): boolean {
  const interrupted = ffbParity(ctx.s, 5) ? blockBlockedReason(ctx, att, def, bc) : null;
  if (!interrupted) return false;
  ctx.emit('note', `The Block cannot continue after the reactions: ${interrupted}`, R.block);
  act.blocksDone += 1;
  if (!bc.isBlitz || ctx.turnover) act.over = true;
  return true;
}

/** Withergrasp counts as having Dodge for the first opposing Block of the Drive (p.210). */
function startWatchOut(ctx: Ctx, att: Player, def: Player): boolean {
  const watchOut = def.team !== att.team && starReady(ctx.s, def, 'withergrasp') && grantTempSkill(def, 'dodge', 'activation');
  if (watchOut) spendStar(ctx, def, `the first Block against ${label(def)} this Drive — he counts as having Dodge for it.`);
  return watchOut;
}

function endWatchOut(def: Player): void {
  def.skills = def.skills.filter((k) => !(k.id === 'dodge' && k.until));
}

/** Perform a full Block (p.60-63). Throws ActionStop if the attacker's activation ends. */
export function performBlock(ctx: Ctx, att: Player, def: Player, bc: BlockContext, act: Activation, second = false): void {
  const why = blockBlockedReason(ctx, att, def, bc);
  if (why) throw new IllegalAction(why);
  let attFrom = att.pos as Coord;

  ctx.emit('block', `${label(att)} ${second ? 'blocks again (Frenzy)' : 'blocks'} ${label(def)} in ${fmt(def.pos)}.`, bc.isBlitz ? R.blitz : R.block, { attacker: att.id, defender: def.id });

  // Foul Appearance goes first (p.128). A Frenzy second Block runs the same sequence again.
  if (!bc.ballAndChain) foulAppearance(ctx, att, def, act, 'Block');
  // FUMBBL bb2025 Block resolves Dump-off, then Dauntless, then Trickster before counting assists.
  const tricksterAfterDauntless = ffbParity(ctx.s, 9) && !bc.ballAndChain && canUse(def, 'trickster');
  targetReactions(ctx, att, def, { trickster: !bc.ballAndChain && !tricksterAfterDauntless });
  if (blockInterruptedByReactions(ctx, att, def, bc, act)) return;
  if (ffbParity(ctx.s, 5)) attFrom = att.pos as Coord;
  let earlyAttBase: number | undefined;
  if (tricksterAfterDauntless) {
    earlyAttBase = dauntless(ctx, att, def);
    targetReactions(ctx, att, def, { trickster: true, dumpOff: false });
    if (blockInterruptedByReactions(ctx, att, def, bc, act)) return;
  }

  const watchOut = startWatchOut(ctx, att, def);
  try {
    const attBase = earlyAttBase ?? dauntless(ctx, att, def);
    const st = blockStrength(ctx, att, def, bc, attBase);
    if (cheeringApplies(ctx.s, { ...bc, noCheering: false })) useCheeringBonus(ctx.s, att.team);
    const eff = blockDiceAndChoice(ctx, att, def, bc, act, st);
    resolveBlockResult(ctx, att, def, eff, bc, act, attFrom);
  } finally {
    if (watchOut) endWatchOut(def);
  }
}

/**
 * Whether this Block can take the Cheering Fans assist. Games created by this build (options.ffbParity ≥ 1): any Block
 * (FFB b53c682 — Blitz included). Games saved before: a declared Block Action only, as they were played (their logs
 * replay unchanged).
 */
function cheeringApplies(s: GameState, bc: BlockContext): boolean {
  if (bc.noCheering) return false;
  return ffbParity(s) || (bc.declaredBlock && !bc.isBlitz);
}

/** p.127 uses unmodified Strength for the test. Old Multiple Block replays use the FFB reduction first. */
function dauntless(ctx: Ctx, att: Player, def: Player, multiple = false): number {
  const applyMultiplePenaltyLast = multiple && ffbParity(ctx.s, 4);
  const base = multiple && !applyMultiplePenaltyLast ? Math.max(1, att.st - 2) : att.st;
  let attBase = base;
  // FFB b53c682 rolls only when the gap is under 6 — single Block: mixed/DauntlessBehaviour 59 (strength < defender and
  // strength + 6 > defender); Multiple Block: requiresRoll 125-129. With a gap of 6 or more there is no roll at all.
  if (canUse(att, 'dauntless') && def.st > base && ((!multiple && !ffbParity(ctx.s)) || base + 6 > def.st)) {
    const need = def.st - base + 1;
    const d = rollTest(ctx, {
      kind: 'dauntless',
      player: att,
      label: `Dauntless (D6 + ST ${base}${multiple && !applyMultiplePenaltyLast ? ' (Multiple Block −2)' : ''} must beat ST ${def.st})`,
      target: need,
      mods: [],
      outcome: (n) => (n + base > def.st ? 'S' : 'F'),
      outcomeKey: `daunt${base}v${def.st}`,
      rule: { page: 127, title: 'Dauntless' },
      // Akhorne the Squirrel's Blind Rage (p.195): he may re-roll the D6 for Dauntless.
      skillReroll: starReady(ctx.s, att, 'akhorne') ? { id: 'dauntless', name: "Blind Rage (Akhorne the Squirrel)", available: true } : undefined,
      teamReroll: true,
      proAllowed: true,
      onFail: `Strength stays ${base}`,
    });
    if (d.success) {
      attBase = Math.max(base, def.st);
      ctx.emit('block', `Dauntless: ${label(att)} counts as ST ${def.st} for this Block.`, { page: 127, title: 'Dauntless' });
      // Karla von Kill's Indomitable (p.203): once per game, double the target's ST instead.
      if (starReady(ctx.s, att, 'karla') && askStar(ctx, att, `Dauntless worked. Raise her ST to double the target's (${2 * def.st}) for this Block?`, `Use Indomitable: ST ${2 * def.st}`, true)) {
        attBase = Math.max(base, 2 * def.st);
        spendStar(ctx, att, `${label(att)} counts as ST ${attBase} for this Block.`);
      }
    }
  }
  return applyMultiplePenaltyLast ? Math.max(1, attBase - 2) : attBase;
}

/** Roll the Block dice, offer re-rolls and let the chooser pick the result (p.60-62). Returns the effective result. */
/** A rolled pool of Block dice and how the choosing coach values it (difficulty house rule). */
interface PoolState {
  pool: Pool;
  whole: PoolJudge | undefined;
  poolValue: (p: Pool) => number;
}

function blockDiceAndChoice(ctx: Ctx, att: Player, def: Player, bc: BlockContext, act: Activation, st: StrengthInfo): BlockFace {
  const ps = blockRoll(ctx, att, def, bc, act, st);
  blockReroll(ctx, att, def, bc, act, st, ps);
  return blockChoose(ctx, att, def, bc, st, ps);
}

/** The Block dice are rolled (strength line, plan step, the pool). */
function blockRoll(ctx: Ctx, att: Player, def: Player, bc: BlockContext, act: Activation, st: StrengthInfo): PoolState {
  const s = ctx.s;
  goredByTheBull(ctx, att, bc, act, st);
  const assistTxt = `${st.offAssists.length} offensive / ${st.defAssists.length} defensive assist${st.defAssists.length === 1 ? '' : 's'}`;
  ctx.emit('block', `Strength ${st.attST} vs ${st.defST} (${assistTxt}${st.notes.length ? ', ' + st.notes.join(', ') : ''}) → ${st.dice} block ${st.dice === 1 ? 'die' : 'dice'}${st.dice > 1 ? `, ${st.chooser === 'attacker' ? 'attacker' : 'defender'} chooses` : ''}.`, R.assists, {
    attST: st.attST,
    defST: st.defST,
    dice: st.dice,
    chooser: st.chooser,
    offAssists: st.offAssists.map((p) => p.id),
    defAssists: st.defAssists.map((p) => p.id),
  });

  if (ctx.mode === 'plan') {
    ctx.step({
      kind: 'block',
      label: `Block ${label(def)}: ST ${st.attST} vs ${st.defST}`,
      playerId: att.id,
      dice: `${st.dice} block ${st.dice === 1 ? 'die' : 'dice'}`,
      mods: [],
      pSingle: null,
      rerolls: [],
      onFail: '',
      rule: R.blockDice,
      extra: { dice: st.dice, chooser: st.chooser, attST: st.attST, defST: st.defST, offAssists: st.offAssists.length, defAssists: st.defAssists.length, defenderId: def.id },
    });
  }

  // Difficulty house rule: the dice are judged by the face the choosing coach would take (from the attacker's side).
  const poolValue = (p: Pool) => {
    const v = p.map((f) => blockFaceValue(f, att, def, !!bc.isBlitz));
    return st.chooser === 'attacker' ? Math.max(...v) : Math.min(...v);
  };
  const whole: PoolJudge | undefined = def.team !== att.team ? { team: att.team, value: poolValue } : undefined;
  const pool = rollPool(ctx, st.dice, whole);
  ctx.emit('roll', `Block dice: ${poolText(pool)}.`, R.blockDice, { pool });

  return { pool, whole, poolValue };
}

/** The re-roll options for a rolled pool (p.33): Team / Leader / Mascot / Veteran re-roll the pool; Pro, Brawler, Hatred and Star Player rules one die. */
function blockRerollOptions(ctx: Ctx, att: Player, def: Player, bc: BlockContext, act: Activation, st: StrengthInfo, pool: Pool): DecisionOption[] {
  const s = ctx.s;
  const opts: DecisionOption[] = [];
  const tr = teamRerollsAvailable(ctx, att);
  const lonerX = lonerValue(att);
  if (tr.team) opts.push({ id: 'team', label: `Team Re-roll: re-roll all dice (${s.teams[att.team].rerolls} left)${lonerX ? ` — Loner ${lonerX}+` : ''}` });
  if (tr.leader) opts.push({ id: 'leader', label: `Leader Re-roll: re-roll all dice${lonerX ? ` — Loner ${lonerX}+` : ''}` });
  if (mascotAvailable(ctx, att.team)) opts.push({ id: 'mascot', label: `Team Mascot's Team Re-roll (D6 4+ first): re-roll all dice${lonerX ? ` — Loner ${lonerX}+` : ''}` });
  // Sevens Veteran (Spike! 22 p.13): once per game, re-roll the dice when its own Block would Knock it Down.
  if (att.veteran === 'ready' && veteranWouldGoDown(pool, st.chooser === 'attacker' || def.team === att.team, att)) opts.push({ id: 'veteran', label: 'Veteran re-roll: re-roll all dice (once per game)' });
  const uniq = [...new Set(pool)];
  if (proAvailable(ctx, att)) for (const f of uniq) opts.push({ id: `pro:${f}`, label: `Pro (3+): re-roll one ${BLOCK_FACE_LABEL[f]} die` });
  if (bc.declaredBlock && canUse(att, 'brawler') && !(faq2026(s) && act.brawlerUsed) && pool.includes('bothDown')) opts.push({ id: 'brawler', label: 'Brawler: re-roll one Both Down die' });
  const hk = skillKeywords(att, 'hatred');
  if (canUse(att, 'hatred') && pool.includes('playerDown') && hk.some((k) => def.keywords.includes(k))) opts.push({ id: 'hatred', label: `Hatred (${hk.join(', ')}): re-roll one Player Down die` });
  // Star Player special rules (pp.195-211): re-roll one Block die, or any number of them (Anqi Panqi).
  const one = starOneDie(ctx, att, def, bc, pool, st);
  if (one) for (const f of uniq) opts.push({ id: `star1:${f}`, label: `${one}: re-roll one ${BLOCK_FACE_LABEL[f]} die` });
  if (!bc.ballAndChain && starReady(s, att, 'anqiPanqi')) for (const sub of faceSubsets(pool)) opts.push({ id: `anqi:${sub.join('+')}`, label: `Savage Blow (Anqi Panqi, once per game): re-roll ${sub.map((f) => BLOCK_FACE_LABEL[f]).join(' + ')}` });
  return opts;
}

/** Asks the attacker's coach about re-rolling this pool and applies the choice (the pool in `ps` is updated). */
function blockReroll(ctx: Ctx, att: Player, def: Player, bc: BlockContext, act: Activation, st: StrengthInfo, ps: PoolState, ready?: DecisionOption[]): void {
  const s = ctx.s;
  let pool = ps.pool;
  const { whole, poolValue } = ps;
  const opts = ready ?? blockRerollOptions(ctx, att, def, bc, act, st, pool);
  const lonerX = lonerValue(att);
  if (opts.length) {
    opts.push({ id: 'none', label: 'Keep these dice' });
    const ask = (options: DecisionOption[]) =>
      ctx.ask({
        type: 'reroll',
        team: att.team,
        prompt: `Block dice: ${poolText(pool)} (${st.chooser === 'attacker' ? 'you choose' : 'the defender chooses'}). Re-roll?`,
        options,
        rule: R.rerolls,
        context: { pool, chooser: st.chooser, kind: 'blockDice', attacker: att.id, defender: def.id },
      });
    let choice = ask(opts);
    // Team Mascot (p.144): 1-3 and its re-roll is lost for the half — another re-roll may be used instead.
    if (choice === 'mascot' && !mascotCheck(ctx, att.team)) {
      const rest = opts.filter((o) => o.id !== 'mascot');
      choice = rest.length > 1 ? ask(rest) : 'none';
    }
    if (choice === 'veteran') {
      att.veteran = 'used';
      ctx.emit('reroll', `${label(att)} uses the Veteran's once-per-game re-roll on the block dice.`, VETERAN_RULE, { playerId: att.id });
      pool = rollPool(ctx, st.dice, whole);
      ctx.emit('roll', `Block dice re-rolled: ${poolText(pool)}.`, R.blockDice, { pool });
    } else if (choice === 'team' || choice === 'leader' || choice === 'mascot') {
      if (choice === 'team') useTeamReroll(ctx, att.team, ' on the block dice');
      else if (choice === 'leader') useLeaderReroll(ctx, att.team, true);
      else if (choice === 'mascot') {
        ctx.emit('reroll', "Team Mascot's Team Re-roll used on the block dice.", { page: 144, title: 'Team Mascot' });
        if (faq2026(s)) mascotCaptainFree(ctx, att.team);
      }
      let ok = true;
      if (lonerX) {
        const lr = ctx.roll({ dice: [6], interpret: ([n]) => (n >= lonerX ? 'S' : 'F'), cacheKey: `loner${lonerX}`, by: att.team, judge: (v) => (v === 'S' ? 1 : -1) });
        ok = lr.value === 'S';
        ctx.emit('roll', `Loner (${lonerX}+): rolled ${lr.faces[0]} — ${ok ? 're-roll allowed' : 'the Team Re-roll is lost'}.`, { page: 131, title: 'Loner' });
      }
      if (ok) {
        pool = rollPool(ctx, st.dice, whole);
        ctx.emit('roll', `Block dice re-rolled: ${poolText(pool)}.`, R.blockDice, { pool });
      }
    } else if (choice.startsWith('anqi:')) {
      const faces = choice.slice(5).split('+') as BlockFace[];
      spendStar(ctx, att, `re-rolls ${faces.length === 1 ? 'one Block die' : `${faces.length} Block dice`} (${faces.map((f) => BLOCK_FACE_LABEL[f]).join(', ')}).`);
      const rest = pool.slice();
      for (const f of faces) rest.splice(rest.indexOf(f), 1);
      const fresh = rollPool(ctx, faces.length, whole ? { team: att.team, value: (f) => poolValue([...rest, ...f]) } : undefined);
      pool = [...rest, ...fresh].sort();
      ctx.emit('roll', `Savage Blow: ${faces.length} ${faces.length === 1 ? 'die' : 'dice'} re-rolled → ${poolText(fresh)}. Dice now: ${poolText(pool)}.`, R.blockDice, { pool });
    } else if (choice !== 'none') {
      let face: BlockFace;
      let allowed = true;
      if (choice.startsWith('star1:')) {
        face = choice.slice(6) as BlockFace;
        spendStar(ctx, att, `re-rolls one ${BLOCK_FACE_LABEL[face]} Block die.`);
      } else if (choice.startsWith('pro:')) {
        face = choice.slice(4) as BlockFace;
        act.proUsed = true;
        const pr = ctx.roll({ dice: [6], interpret: ([n]) => (n >= 3 ? 'S' : 'F'), cacheKey: 'pro3', by: att.team, judge: (v) => (v === 'S' ? 1 : -1) });
        allowed = pr.value === 'S';
        ctx.emit('roll', `Pro: rolled ${pr.faces[0]}; needs 3+ — ${allowed ? 're-roll' : ffbParity(s, 16) ? 'Pro check failed' : 'no re-roll'}.`, { page: 133, title: 'Pro' });
        if (!allowed) allowed = rerollFailedProCheck(ctx, att);
      } else {
        face = choice === 'brawler' ? 'bothDown' : 'playerDown';
        if (choice === 'brawler') act.brawlerUsed = true;
      }
      if (allowed) {
        const idx0 = pool.indexOf(face);
        const others = [...pool.slice(0, idx0), ...pool.slice(idx0 + 1)];
        const one = ctx.roll({ dice: [6], interpret: ([n]) => blockFace(n), cacheKey: 'blockface1', display: 'block', ...(whole ? { judge: (f: BlockFace) => poolValue([...others, f]), judgeFor: att.team } : {}) });
        const idx = pool.indexOf(face);
        pool = [...pool.slice(0, idx), ...pool.slice(idx + 1), one.value].sort();
        ctx.emit('roll', `${choice.startsWith('star1') ? 'Star Player re-roll' : choice.startsWith('pro') ? 'Pro' : choice === 'brawler' ? 'Brawler' : 'Hatred'}: one ${BLOCK_FACE_LABEL[face]} die re-rolled → ${BLOCK_FACE_LABEL[one.value]}. Dice now: ${poolText(pool)}.`, R.blockDice, { pool });
      }
    }
  }
  ps.pool = pool;
}

/** The choosing coach picks the result from the (possibly re-rolled) pool. */
function blockChoose(ctx: Ctx, att: Player, def: Player, bc: BlockContext, st: StrengthInfo, ps: PoolState): BlockFace {
  const pool = ps.pool;
  // Choose the result (a Ball & Chain player's coach always chooses against a team-mate, p.124)
  const chooserTeam = st.chooser === 'attacker' || def.team === att.team ? att.team : def.team;
  const faces = [...new Set(pool)];
  const choice = ctx.ask({
    type: 'blockDie',
    team: chooserTeam,
    prompt: `${st.chooser === 'attacker' ? 'Attacker' : 'Defender'} chooses the block result: ${poolText(pool)}.`,
    options: faces.map((f) => ({ id: f, label: BLOCK_FACE_LABEL[f], detail: faceDetail(f, att, def, bc) })),
    rule: R.blockDice,
    context: { pool, attacker: att.id, defender: def.id },
  });
  const chosen = choice as BlockFace;
  let eff = effectiveFace(chosen, att, def);
  let stumble = '';
  if (chosen === 'stumble') {
    if (eff === 'push' && ffbParity(ctx.s, 6)) {
      const use = ctx.ask({
        type: 'skill',
        team: def.team,
        prompt: `${label(def)}: use Dodge to stay Standing on the Stumble?`,
        options: [{ id: 'yes', label: 'Use Dodge (Push Back)' }, { id: 'no', label: 'Decline Dodge (Knocked Down)' }],
        context: { skill: 'dodge' },
        rule: { page: 127, title: 'Dodge' },
      });
      if (use === 'no') eff = 'pow';
      stumble = use === 'yes' ? ' (used Dodge → Push Back)' : ' (declined Dodge → POW!)';
    } else {
      stumble = eff === 'push' ? ' (target has Dodge → Push Back)' : canUse(def, 'dodge') ? ' (Tackle cancels Dodge → POW!)' : ' (no Dodge → POW!)';
    }
  }
  ctx.emit('block', `Result: ${BLOCK_FACE_LABEL[chosen]}${stumble}.`, R.blockDice, { result: chosen, effective: eff });
  if (chosen === 'stumble' && eff === 'push') {
    const automatic = ffbParity(ctx.s, 6) ? '' : ' (always beneficial, applied automatically)';
    ctx.emit('note', `${label(def)} uses Dodge against the Stumble${automatic}.`, { page: 127, title: 'Dodge' });
  }
  return eff;
}

/** "<Star>'s <rule> (once per game)" for option labels. */
function starRuleLabel(id: string): string {
  const d = STAR_BY_ID[id];
  return `${d.rule.name} (${d.name}${d.rule.per === 'game' ? ', once per game' : d.rule.per === 'half' ? ', once per half' : ''})`;
}

/**
 * The Star Player special rule that lets the attacker re-roll ONE Block die now, or null: Lord Borak's Lord of
 * Chaos (p.204), H'Thark's Unstoppable Momentum (Blitz, p.202), Willow Rosebark's Woodland Fury (a Block that would
 * Knock her Down, p.210), Lucien Swift's Working in Tandem (target also Marked by Valen, p.209), Puggy
 * Baconbreath's Halfling Luck and Ripper Bolgrot's Thinking Man's Troll (any single die, pp.206).
 */
function starOneDie(ctx: Ctx, att: Player, def: Player, bc: BlockContext, pool: Pool, st: StrengthInfo): string | null {
  const s = ctx.s;
  if (bc.ballAndChain) return null;
  if (starReady(s, att, 'lordBorak')) return starRuleLabel('lordBorak');
  if (bc.isBlitz && starReady(s, att, 'hthark')) return starRuleLabel('hthark');
  if (starReady(s, att, 'willow') && veteranWouldGoDown(pool, st.chooser === 'attacker' || def.team === att.team, att)) return starRuleLabel('willow');
  if (starReady(s, att, 'lucien') && s.players.some((v) => v.star === 'valen' && v.team === att.team && hasTackleZone(v) && !!v.pos && !!def.pos && adjacent(v.pos, def.pos))) return starRuleLabel('lucien');
  if (starReady(s, att, 'puggy')) return starRuleLabel('puggy');
  if (starReady(s, att, 'ripper')) return starRuleLabel('ripper');
  return null;
}

/** Every different non-empty selection of dice from a pool (as sorted face lists), e.g. for Anqi Panqi's Savage Blow. */
export function faceSubsets(pool: Pool): BlockFace[][] {
  const counts = new Map<BlockFace, number>();
  for (const f of pool) counts.set(f, (counts.get(f) ?? 0) + 1);
  let out: BlockFace[][] = [[]];
  for (const [f, c] of counts) {
    const next: BlockFace[][] = [];
    for (const base of out) for (let k = 0; k <= c; k++) next.push([...base, ...Array.from({ length: k }, () => f)]);
    out = next;
  }
  return out.filter((x) => x.length).map((x) => x.sort()).sort((a, b) => a.length - b.length || a.join().localeCompare(b.join()));
}

/**
 * Grashnak Blackhoof's Gored by the Bull (p.200): once per game, blocking during a Blitz, one more Block die
 * (at most three) whatever the target's ST; a Frenzy second Block of that activation benefits too.
 */
function goredByTheBull(ctx: Ctx, att: Player, bc: BlockContext, act: Activation, st: StrengthInfo): void {
  if (!bc.isBlitz || att.star !== 'grashnak' || st.dice >= 3) return;
  let use = !!act.starFlags?.includes('gored');
  if (!use && starReady(ctx.s, att, 'grashnak')) {
    use = askStar(ctx, att, `Roll one more Block die (${st.dice} → ${st.dice + 1})${st.chooser === 'defender' ? ' — the defender still chooses the result' : ''}?`, `Use Gored by the Bull: ${st.dice + 1} dice`, st.chooser === 'attacker');
    if (use) {
      spendStar(ctx, att, `one more Block die for this Blitz (also for a Frenzy second Block).`);
      act.starFlags = [...(act.starFlags ?? []), 'gored'];
    }
  }
  if (!use) return;
  st.dice += 1;
  st.notes.push('Gored by the Bull +1 die');
}

/**
 * Would these block dice Knock the (Sevens Veteran) attacker Down? Player Down always does; Both Down unless
 * the attacker has Block. When the attacker chooses, only if every die does; when the defender chooses, if
 * any die does (docs/SEVENS_RULES.md, interpretation 3).
 */
export function veteranWouldGoDown(pool: BlockFace[], attackerChooses: boolean, att: Player): boolean {
  const down = (f: BlockFace) => f === 'playerDown' || (f === 'bothDown' && !canUse(att, 'block'));
  return attackerChooses ? pool.every(down) : pool.some(down);
}

/**
 * Multiple Block (p.132): two Blocks against two different opposition players the blocker Marks, without Follow-up.
 * Strength (FFB b53c682 RollMechanic bb2025/bb2020: attacker modifier −2, defender modifier 0): the blocker's ST is
 * −2 (minimum 1) for both Blocks, before Dauntless; the targets are not modified and give no assists. Both strengths are
 * fixed and both targets' dice rolled and results chosen before any Block is evaluated (FFB StepBlockRollMultiple); the
 * evaluations run in target order, and the second result is applied only if the blocker is still Standing after the
 * first (native gate; NOT established by the supplied FFB excerpts).
 */
/**
 * Multiple Block dice as FFB b53c682 bb2025 StepBlockRollMultiple runs them: both pools are rolled first (firstRun,
 * 223-239); then the attacker, seeing both, may re-roll each pool once (CLIENT_BLOCK_OR_RE_ROLL_CHOICE_FOR_TARGET: a
 * pool's re-rolls are cleared once used; Team Re-roll / Pro are spent for the Turn as usual) and chooses the results
 * of the pools that are the attacker's choice; then the defender chooses for the others (decideNextStep 300-331).
 */
function multipleBlockDice(ctx: Ctx, att: Player, pairs: Array<{ d: Player; st: StrengthInfo }>, bc: BlockContext, act: Activation, attFrom: Coord, rule: { page: number; title: string }, onStop: (e: ActionStop) => void): Array<{ d: Player; eff: BlockFace } | null> {
  const rolled: Array<{ d: Player; st: StrengthInfo; ps: PoolState; rerolled: boolean } | null> = [];
  let stopped = false;
  const guard = (f: () => void): void => {
    if (stopped) return;
    try {
      f();
    } catch (e) {
      if (!(e instanceof ActionStop)) throw e;
      stopped = true;
      onStop(e);
    }
  };
  for (const { d, st } of pairs) {
    if (d.location !== 'pitch' || d.stance !== 'standing' || !d.pos || !adjacent(attFrom, d.pos)) {
      ctx.emit('note', `${label(d)} is no longer a Standing player next to the blocker: that Block has no effect.`, rule);
      rolled.push(null);
      continue;
    }
    ctx.emit('block', `${label(att)} blocks ${label(d)} in ${fmt(d.pos)} (Multiple Block).`, rule, { attacker: att.id, defender: d.id });
    let r: { d: Player; st: StrengthInfo; ps: PoolState; rerolled: boolean } | null = null;
    guard(() => (r = { d, st, ps: blockRoll(ctx, att, d, bc, act, st), rerolled: false }));
    rolled.push(r);
  }
  // Re-rolls: the attacker picks which pool to re-roll (each at most once) until keeping the dice.
  for (;;) {
    if (stopped) break;
    const open = rolled.filter((x): x is NonNullable<typeof x> => !!x && !x.rerolled).map((x) => ({ x, opts: blockRerollOptions(ctx, att, x.d, bc, act, x.st, x.ps.pool) })).filter((o) => o.opts.length);
    if (!open.length) break;
    let pick = open[0];
    if (open.length > 1) {
      const id = ctx.ask({
        type: 'reroll',
        team: att.team,
        prompt: `Multiple Block: ${rolled.filter(Boolean).map((x) => `${label(x!.d)} ${poolText(x!.ps.pool)}`).join('; ')}. Re-roll the dice against one of them?`,
        options: [...open.map((o) => ({ id: `target:${o.x.d.id}`, label: `Re-roll against ${label(o.x.d)} (${poolText(o.x.ps.pool)})` })), { id: 'none', label: 'Keep all these dice' }],
        rule: R.rerolls,
        context: {
          kind: 'multipleBlockDice',
          attacker: att.id,
          pools: rolled.flatMap((x) => x ? [{
            defender: x.d.id,
            pool: x.ps.pool,
            chooser: x.st.chooser,
            rerolls: open.find((entry) => entry.x === x)?.opts.map((o) => o.id) ?? [],
          }] : []),
        },
      });
      if (id === 'none') break;
      pick = open.find((o) => `target:${o.x.d.id}` === id) ?? open[0];
    }
    const before = pick.x.ps.pool.join();
    const asked = pick.opts.length;
    guard(() => blockReroll(ctx, att, pick.x.d, bc, act, pick.x.st, pick.x.ps, pick.opts));
    pick.x.rerolled = true;
    // With a single pool left to consider, its own question (with "Keep these dice") was the last chance.
    if (open.length === 1 && pick.x.ps.pool.join() === before && asked) break;
  }
  // Results: the attacker's choices first, then the defender's (StepBlockRollMultiple.decideNextStep).
  const out: Array<{ d: Player; eff: BlockFace } | null> = rolled.map(() => null);
  for (const pass of ['attacker', 'defender'] as const) {
    rolled.forEach((x, i) => {
      if (!x || stopped) return;
      const attackerPicks = x.st.chooser === 'attacker' || x.d.team === att.team;
      if (attackerPicks !== (pass === 'attacker')) return;
      guard(() => (out[i] = { d: x.d, eff: blockChoose(ctx, att, x.d, bc, x.st, x.ps) }));
    });
  }
  return out;
}

export function performMultipleBlock(ctx: Ctx, att: Player, d1: Player, d2: Player, act: Activation): void {
  if (d1.id === d2.id) throw new IllegalAction('Multiple Block needs two different targets (p.132).');
  for (const d of [d1, d2]) {
    const why = blockBlockedReason(ctx, att, d);
    if (why) throw new IllegalAction(why);
  }
  let attFrom = att.pos as Coord;
  const rule = { page: 132, title: 'Multiple Block' };
  const bc: BlockContext = { isBlitz: false, declaredBlock: true, multiple: true, multipleTargets: [d1.id, d2.id] };
  if (ffbParity(ctx.s, 4)) {
    bc.multipleTargets = undefined;
    bc.multipleMightyBlow = canUse(att, 'mightyBlow');
  }
  ctx.emit('block', `${label(att)} uses Multiple Block on ${label(d1)} and ${label(d2)} (ST −2 for both Blocks).`, rule, { attacker: att.id, defender: d1.id, defender2: d2.id });
  // FFB b53c682 order: Foul Appearance and the Dump-off dispatch for the targets (MultiBlock.pushSequence 32-34), then
  // StepMultipleBlockFork (90-98): Dauntless for all targets, then per target Trickster (and its pick-up), then the
  // block rolls — so the strengths (assists) are counted after Trickster.
  const audited = ffbParity(ctx.s, 4);
  let targets = [d1, d2].filter((d) => foulAppearance(ctx, att, d, act, 'Block', !audited));
  if (!targets.length) {
    act.over = true;
    throw new ActionStop('foul appearance');
  }
  for (const d of targets) {
    if (ffbParity(ctx.s, 5) && blockBlockedReason(ctx, att, d, bc)) continue;
    targetReactions(ctx, att, d, { trickster: false });
  }
  if (ffbParity(ctx.s, 5)) {
    // A Dump-off reaction may move the attacker or take a target down.
    targets = targets.filter((d) => !blockBlockedReason(ctx, att, d, bc));
    if (!targets.length) {
      ctx.emit('note', 'Neither Block can continue after the reactions.', rule);
      act.over = true;
      return;
    }
    attFrom = att.pos as Coord;
  }
  // ST −2 (minimum 1) applies to the attacker for both Blocks. See dauntless() for ordering.
  const bases = targets.map((d) => dauntless(ctx, att, d, true));
  for (const d of targets) targetReactions(ctx, att, d, { trickster: true, dumpOff: false });
  const pairs: Array<{ d: Player; st: StrengthInfo }> = [];
  targets.forEach((d, i) => {
    // Cheering Fans: only the first Block rolled receives the extra assist.
    pairs.push({ d, st: blockStrength(ctx, att, d, i === 0 ? bc : { ...bc, noCheering: true }, bases[i]) });
  });
  useCheeringBonus(ctx.s, att.team);
  let stop: ActionStop | null = null;
  // FFB b53c682 StepBlockRollMultiple (223-239, 300-331, 450-495): the dice of EVERY target are rolled and every result
  // is chosen before any Block is evaluated; then the evaluations run in target order.
  const chooseDice = () => {
    const watching = ffbParity(ctx.s, 12) ? pairs.filter(({ d }) =>
      d.location === 'pitch' && d.stance === 'standing' && d.pos && adjacent(attFrom, d.pos) && startWatchOut(ctx, att, d)) : [];
    try {
      return multipleBlockDice(ctx, att, pairs, bc, act, attFrom, rule, (e) => (stop = stop ?? e));
    } finally {
      for (const { d } of watching) endWatchOut(d);
    }
  };
  const chosen: Array<{ d: Player; eff: BlockFace } | null> = ffbParity(ctx.s, 2) ? chooseDice() : pairs.map(({ d, st }) => {
    // Games saved before this build: roll, re-roll and choose target by target, as they were played.
    if (stop) return null;
    if (d.location !== 'pitch' || d.stance !== 'standing' || !d.pos || !adjacent(attFrom, d.pos)) {
      ctx.emit('note', `${label(d)} is no longer a Standing player next to the blocker: that Block has no effect.`, rule);
      return null;
    }
    ctx.emit('block', `${label(att)} blocks ${label(d)} in ${fmt(d.pos)} (Multiple Block).`, rule, { attacker: att.id, defender: d.id });
    try {
      return { d, eff: blockDiceAndChoice(ctx, att, d, bc, act, st) };
    } catch (e) {
      if (!(e instanceof ActionStop)) throw e;
      stop = stop ?? e;
      return null;
    }
  });
  const knockedDown: Player[] = [];
  if (ffbParity(ctx.s, 19)) ctx.multipleBlock = {
    attacker: att.id,
    attackerSkills: new Set(att.skills.map(sk => sk.id).filter(id => canUse(att, id))),
    injuries: [],
  };
  for (const c of chosen) {
    if (!c) continue;
    // FFB b53c682 bb2025 StepBlockRollMultiple.generateBlockEvaluationSequence pushes an evaluation for every target, and
    // neither StepBlockChoice nor bb2025 StepDropFallingPlayers stops when the blocker went down in the first one: the
    // second result is applied too (see resolveBlockResult for a blocker who is already down).
    const attDown = att.location !== 'pitch' || att.stance !== 'standing';
    // Games saved before this build (no ffbParity) keep their original rule: no second result once the blocker is down.
    if (attDown && !ffbParity(ctx.s)) {
      ctx.emit('note', `${label(att)} is no longer Standing: the second Block's result against ${label(c.d)} is not applied.`, rule);
      continue;
    }
    if (c.d.location !== 'pitch' || c.d.stance !== 'standing' || !c.d.pos || !adjacent(attFrom, c.d.pos)) {
      ctx.emit('note', `${label(c.d)} is no longer a Standing player next to the blocker: that Block has no effect.`, rule);
      continue;
    }
    try {
      resolveBlockResult(ctx, att, c.d, c.eff, { ...bc, attackerDown: attDown }, act, attFrom);
    } catch (e) {
      if (!(e instanceof ActionStop)) throw e;
      stop = stop ?? e;
    }
    if (c.d.stance !== 'standing') knockedDown.push(c.d);
  }
  act.blocksDone = 2;
  act.over = true;
  if (ctx.multipleBlock) finishMultipleBlockInjuries(ctx);
  checkTouchdown(ctx, true);
  if (stop || ctx.turnover) throw stop ?? new ActionStop('turnover');
  if (audited) pileDriver(ctx, att, knockedDown, act);
  hitAndRun(ctx, att, act);
}

function faceDetail(f: BlockFace, att: Player, def: Player, bc: BlockContext): string {
  switch (effectiveFace(f, att, def)) {
    case 'playerDown':
      return 'Attacker is Knocked Down (Turnover).';
    case 'bothDown': {
      const a = canUse(att, 'block') ? 'attacker stays up (Block)' : 'attacker down (Turnover)';
      const d = canUse(def, 'block') ? 'defender stays up (Block)' : 'defender down';
      return `${a}; ${d}${bc.isBlitz && canUse(att, 'juggernaut') ? '; Juggernaut may treat as Push' : ''}.`;
    }
    case 'push':
      return f === 'stumble' ? 'Defender Dodges: Push Back.' : 'Defender is Pushed Back.';
    default:
      return 'Defender is Pushed Back and Knocked Down.';
  }
}

function protectsOnBothDown(ctx: Ctx, player: Player): boolean {
  if (!blockSkillAvailable(ctx, player, 'block')) return false;
  if (!ffbParity(ctx.s, 3)) return true;
  const alreadyDown = player.stance !== 'standing';
  return ctx.ask({
    type: 'skill',
    team: player.team,
    prompt: alreadyDown ? `Both Down: use Block to prevent a second Knock Down on ${label(player)}?` : `Both Down: use Block to keep ${label(player)} Standing?`,
    context: { skill: 'block' },
    options: [
      { id: 'yes', label: alreadyDown ? 'Use Block (avoid the second hit)' : 'Use Block (stay Standing)' },
      { id: 'no', label: 'Do not use Block' },
    ],
    rule: { page: 124, title: 'Block' },
  }) === 'yes';
}

function resolveBlockResult(ctx: Ctx, att: Player, def: Player, eff: BlockFace, bc: BlockContext, act: Activation, attFrom: Coord): void {
  const jugg = bc.isBlitz && canUse(att, 'juggernaut');
  if (bc.attackerDown && (!ctx.multipleBlock || att.location !== 'pitch') && (eff === 'playerDown' || eff === 'bothDown')) {
    // Multiple Block, the blocker already went down in the other Block. FFB b53c682: StepBlockChoice (SKULL) and
    // mixed/block/StepBothDown set the blocker FALLING again from Prone (Both Down: unless they use Block; the target
    // falls unless it uses Block), and bb2025 StepDropFallingPlayers makes the Armour Roll for each FALLING player
    // still on the pitch — the target first, then the blocker.
    const attFalls = eff === 'playerDown' || !canUse(att, 'block');
    ctx.emit('note', `${label(att)} is already down: the ${eff === 'playerDown' ? 'Player Down' : 'Both Down'} result ${attFalls ? `knocks them down again (another Armour Roll)` : `only affects ${label(def)}`}.`, { page: 132, title: 'Multiple Block' });
    if (eff === 'bothDown' && !protectsOnBothDown(ctx, def)) goDown(ctx, def, { kind: 'knockedDown', by: att, inBlock: true, reason: 'Both Down', mightyBlow: bc.multipleMightyBlow });
    if (attFalls && att.location === 'pitch' && att.pos) armourAndInjury(ctx, att, { kind: 'knockedDown', by: def, inBlock: true, reason: eff === 'playerDown' ? 'Player Down' : 'Both Down' });
    checkTouchdown(ctx, false);
    return;
  }
  if (eff === 'playerDown') {
    const down = goDown(ctx, att, { kind: 'knockedDown', by: def, inBlock: true, reason: 'Player Down' });
    if (ctx.multipleBlock && down.avoided) return;
    act.over = true;
    checkTouchdown(ctx, false);
    throw new ActionStop('attacker down');
  }
  if (eff === 'bothDown') {
    let asPush = false;
    if (jugg) {
      const c = ctx.ask({
        type: 'juggernaut',
        team: att.team,
        prompt: 'Both Down: use Juggernaut to treat it as a Push Back?',
        options: [
          { id: 'push', label: 'Treat as Push Back (Juggernaut)' },
          { id: 'both', label: 'Keep Both Down' },
        ],
        rule: { page: 129, title: 'Juggernaut' },
      });
      asPush = c === 'push';
    }
    if (asPush) {
      ctx.emit('block', 'Juggernaut: Both Down is treated as Push Back.', { page: 129, title: 'Juggernaut' });
      resolvePush(ctx, att, def, bc, act, attFrom, false);
      return;
    }
    // Wrestle (p.138): either player may use it; both are Placed Prone.
    let wrestle = false;
    if (blockSkillAvailable(ctx, att, 'wrestle')) {
      const c = ctx.ask({
        type: 'wrestle',
        team: att.team,
        prompt: 'Both Down: use Wrestle? Both players are Placed Prone (no Armour Rolls).',
        options: [
          { id: 'yes', label: 'Use Wrestle (both Placed Prone)' },
          { id: 'no', label: 'Do not use Wrestle' },
        ],
        rule: { page: 138, title: 'Wrestle' },
      });
      wrestle = c === 'yes';
    }
    if (!wrestle && canUse(def, 'wrestle') && !jugg) {
      const c = ctx.ask({
        type: 'wrestle',
        team: def.team,
        prompt: `Both Down: ${label(def)} may use Wrestle — both players are Placed Prone (no Armour Rolls).`,
        options: [
          { id: 'yes', label: 'Use Wrestle (both Placed Prone)' },
          { id: 'no', label: 'Do not use Wrestle' },
        ],
        rule: { page: 138, title: 'Wrestle' },
      });
      wrestle = c === 'yes';
    }
    if (wrestle) {
      ctx.emit('block', 'Wrestle: both players are Placed Prone.', { page: 138, title: 'Wrestle' });
      // Put the non-carrier down first so neither wrestler can catch the ball as it drops.
      const defenderFirst = ffbParity(ctx.s, 3) && hasBall(ctx.s, att);
      goDown(ctx, defenderFirst ? def : att, { kind: 'placedProne', reason: 'Wrestle' });
      goDown(ctx, defenderFirst ? att : def, { kind: 'placedProne', reason: 'Wrestle' });
      act.over = true;
      checkTouchdown(ctx, false);
      throw new ActionStop('wrestle');
    }
    const attBlock = protectsOnBothDown(ctx, att);
    const defBlock = protectsOnBothDown(ctx, def);
    const legacyNote = ffbParity(ctx.s, 3) ? '' : ' (always beneficial, applied automatically)';
    if (attBlock) ctx.emit('note', `${label(att)} uses Block and is not Knocked Down${legacyNote}.`, { page: 124, title: 'Block' });
    if (defBlock) ctx.emit('note', `${label(def)} uses Block and is not Knocked Down${legacyNote}.`, { page: 124, title: 'Block' });
    // Resolve both halves of Both Down with the skills available before either player falls (p.131).
    const attackerMightyBlow = bc.multipleMightyBlow ?? (ffbParity(ctx.s, 4) ? canUse(att, 'mightyBlow') : undefined);
    let attackerDown = false;
    let defDown = false;
    if (!attBlock && !defBlock && (!bc.multiple || ctx.multipleBlock) && ffbParity(ctx.s, 18)) {
      ({ attackerDown, defDown } = bothKnockedDown(ctx, att, def, !!attackerMightyBlow));
    } else {
      if (!attBlock) attackerDown = !goDown(ctx, att, { kind: 'knockedDown', by: def, inBlock: true, reason: 'Both Down' }).avoided;
      if (!defBlock) defDown = !goDown(ctx, def, { kind: 'knockedDown', by: att, inBlock: true, reason: 'Both Down', mightyBlow: attackerMightyBlow }).avoided;
    }
    checkTouchdown(ctx, false);
    if (attackerDown) {
      act.over = true;
      throw new ActionStop('attacker down');
    }
    // Pile Driver is not used with Multiple Block (interpretation: the two Blocks are simultaneous and without Follow-up).
    if (defDown && !bc.multiple) pileDriver(ctx, att, def, act);
    afterBlock(ctx, att, def, bc, act, false, false);
    return;
  }
  resolvePush(ctx, att, def, bc, act, attFrom, eff === 'pow');
}

export interface PushOutcome {
  moved: boolean;
  crowd: boolean;
  to: Coord | null;
}

interface PushEffects {
  moved: Player[];
  deferCrowd?: boolean;
  resolveCrowd?: () => void;
  stopBlockedChain?: boolean;
  chainStopped?: boolean;
}

/** Push the target back, handle follow-up, ball, knock-down (for POW), Frenzy. */
function resolvePush(ctx: Ctx, att: Player, def: Player, bc: BlockContext, act: Activation, attFrom: Coord, pow: boolean): void {
  const s = ctx.s;
  const jugg = bc.isBlitz && canUse(att, 'juggernaut');
  const defFrom = def.pos as Coord;
  let standFirm = false;
  if (def.rooted) {
    standFirm = true;
    ctx.emit('push', `${label(def)} is Rooted and cannot be Pushed Back.`, { page: 137, title: 'Take Root' });
  } else if (canUse(def, 'standFirm') && !jugg) {
    const c = ctx.ask({
      type: 'standFirm',
      team: def.team,
      prompt: `${label(def)} may use Stand Firm and not be Pushed Back.`,
      options: [
        { id: 'yes', label: 'Use Stand Firm (stay put)' },
        { id: 'no', label: 'Allow the push' },
      ],
      rule: { page: 136, title: 'Stand Firm' },
    });
    standFirm = c === 'yes';
  }
  let out: PushOutcome = { moved: false, crowd: false, to: null };
  const effects: PushEffects = { moved: [], deferCrowd: ffbParity(s, 8), stopBlockedChain: ffbParity(s, 9) };
  if (standFirm) {
    if (!def.rooted) ctx.emit('push', `${label(def)} uses Stand Firm and is not pushed.`, { page: 136, title: 'Stand Firm' });
  } else {
    out = pushPlayer(ctx, att, attFrom, def, true, bc, jugg, effects);
    if (out.moved && canUse(att, 'eyeGouge')) {
      def.eyeGouged = true;
      ctx.emit('note', `Eye Gouge: ${label(def)} cannot provide assists until next activated.`, { page: 128, title: 'Eye Gouge' });
    }
  }

  // Follow-up (p.63)
  let followed = false;
  const chainFollow = bc.ballAndChain || bc.rageChain;
  // A Ball & Chain player's movement is compulsory, so Chomped does not stop the move into the target's square (FAQ May 2026 p.124; empty squares already ignore it).
  const cannotFollow = bc.multiple || bc.reach || att.rooted || (isChomped(s, att) && !(bc.ballAndChain && faq2026(s)));
  if (out.moved && !playerAt(s, defFrom) && att.stance === 'standing' && att.pos && eq(att.pos, attFrom) && cannotFollow) {
    ctx.emit('note', bc.multiple ? 'Multiple Block: no Follow-up (p.132).' : bc.reach ? 'Vicious Vines: no Follow-up (p.204).' : `${label(att)} cannot leave their square: no Follow-up.`, bc.multiple ? { page: 132, title: 'Multiple Block' } : bc.reach ? { page: 204, title: 'Maple Highgrove: Vicious Vines' } : att.rooted ? { page: 137, title: 'Take Root' } : { page: 131, title: 'Monstrous Mouth' });
  } else if (out.moved && !playerAt(s, defFrom) && att.stance === 'standing' && att.pos && eq(att.pos, attFrom)) {
    const frenzy = hasSkill(att, 'frenzy') && canUse(att, 'frenzy');
    const fendBlocks = canUse(def, 'fend') && !jugg && !out.crowd && !chainFollow;
    let fend = false;
    if (fendBlocks && !frenzy) {
      const c = ctx.ask({
        type: 'fend',
        team: def.team,
        prompt: `${label(def)} may use Fend to stop ${label(att)} following up.`,
        options: [
          { id: 'yes', label: 'Use Fend (no Follow-up)' },
          { id: 'no', label: 'Allow Follow-up' },
        ],
        rule: { page: 128, title: 'Fend' },
      });
      fend = c === 'yes';
    } else if (fendBlocks && frenzy) {
      const c = ctx.ask({
        type: 'fend',
        team: def.team,
        prompt: `${label(def)} may use Fend to stop the Frenzied ${label(att)} following up.`,
        options: [
          { id: 'yes', label: 'Use Fend (no Follow-up)' },
          { id: 'no', label: 'Allow Follow-up' },
        ],
        rule: { page: 128, title: 'Fend' },
      });
      fend = c === 'yes';
    }
    if (fend) {
      ctx.emit('push', `${label(def)} uses Fend: no Follow-up.`, { page: 128, title: 'Fend' });
    } else if (bc.rageChain || (bc.ballAndChain && ffbParity(s, 7))) {
      followed = true;
      ctx.emit('note', 'Ball & Chain: the player must move into the vacated square.', { page: 124, title: 'Ball & Chain' });
    } else if (frenzy) {
      followed = true;
      ctx.emit('note', 'Frenzy: the blocker must Follow-up.', { page: 128, title: 'Frenzy' });
    } else {
      let forced = false;
      if (canUse(def, 'taunt') && !att.rooted) {
        const c = ctx.ask({
          type: 'taunt',
          team: def.team,
          prompt: `${label(def)} may use Taunt to force ${label(att)} to Follow-up.`,
          options: [
            { id: 'yes', label: 'Force the Follow-up (Taunt)' },
            { id: 'no', label: 'Do not use Taunt' },
          ],
          rule: { page: 137, title: 'Taunt' },
        });
        forced = c === 'yes';
      }
      if (forced) {
        followed = true;
        ctx.emit('note', 'Taunt: the blocker must Follow-up.', { page: 137, title: 'Taunt' });
      } else {
        const c = ctx.ask({
          type: 'followUp',
          team: att.team,
          prompt: `Follow-up into ${fmt(defFrom)}?`,
          options: [
            { id: 'yes', label: `Follow-up into ${fmt(defFrom)}`, square: defFrom },
            { id: 'no', label: 'Stay put' },
          ],
          rule: R.followUp,
        });
        followed = c === 'yes';
      }
    }
    if (followed) {
      att.pos = { ...defFrom };
      ctx.emit('move', `${label(att)} follows up into ${fmt(defFrom)} (free move).`, R.followUp, { playerId: att.id, from: attFrom, to: defFrom });
    }
  }

  // The Follow-up decision precedes the crowd's Injury Roll and Throw-in (p.63).
  effects.resolveCrowd?.();

  // Strip Ball (p.136): after the Follow-up, before becoming Prone.
  if (out.moved && !out.crowd && hasBall(s, def) && canUse(att, 'stripBall') && !canUse(def, 'sureHands') && !canUse(def, 'monstrousMouth')) {
    const c = ctx.ask({
      type: 'stripBall',
      team: att.team,
      prompt: `Use Strip Ball to make ${label(def)} drop the ball in ${fmt(def.pos)}?`,
      options: [
        { id: 'yes', label: 'Strip the ball' },
        { id: 'no', label: 'Do not use Strip Ball' },
      ],
      rule: { page: 136, title: 'Strip Ball' },
    });
    if (c === 'yes') {
      ctx.emit('ball', `${label(def)} drops the ball (Strip Ball).`, { page: 136, title: 'Strip Ball' });
      s.ball = { kind: 'ground', pos: { ...(def.pos as Coord) } };
      bounce(ctx, def.pos as Coord);
    }
  }

  // Players pushed onto a loose ball make it bounce (no Turnover).
  for (const q of effects.moved) if (q.location === 'pitch') ballDisplacedBy(ctx, q);

  // POW: knocked down where the push leaves the target (unless in the crowd).
  if (pow && def.location === 'pitch' && def.stance === 'standing') {
    const down = !goDown(ctx, def, { kind: 'knockedDown', by: att, inBlock: true, reason: 'POW!', mightyBlow: bc.multipleMightyBlow }).avoided;
    if (down && !bc.multiple) pileDriver(ctx, att, def, act);
  }
  // Treacherous Trapdoor (Prayer to Nuffle, p.143): pushed players and a Follow-up onto a Trapdoor, once the Block is resolved.
  for (const q of [...effects.moved, ...(att.pos && !eq(att.pos, attFrom) ? [att] : [])]) trapdoorCheck(ctx, q);
  afterBlock(ctx, att, def, bc, act, true, out.moved || standFirm || effects.chainStopped === true);
}

/**
 * Plain push squares (p.62) leave no choice but the crowd: none of them is an
 * empty square on the pitch and at least one is off the pitch (p.63). This is
 * the exact condition `pushPlayer` uses; skills that change the push (Stand
 * Firm, Sidestep, Grab) are not considered here — see `crowdPushRisk`.
 */
export function pushesIntoCrowd(s: GameState, fromSq: Coord, victimPos: Coord): boolean {
  const sq = pushSquares(fromSq, victimPos);
  if (sq.some((c) => inBounds(c) && !playerAt(s, c))) return false;
  return sq.some((c) => !inBounds(c));
}

/**
 * Read-only query for coaches and the computer (no dice, no state change):
 * the squares next to `victim` from which a Block would push them into the
 * crowd, taking their own Stand Firm / Sidestep into account (an attacker
 * with Juggernaut or Grab is not assumed). Empty when a push cannot send them
 * off the pitch.
 */
export function crowdPushSquares(s: GameState, victim: Player): Coord[] {
  const v = victim.pos;
  if (!v || victim.location !== 'pitch' || victim.rooted) return [];
  if (canUse(victim, 'standFirm')) return [];
  if (canUse(victim, 'sidestep') && neighbours(v).some((c) => inBounds(c) && !playerAt(s, c))) return [];
  return neighbours(v).filter((a) => inBounds(a) && pushesIntoCrowd(s, a, v));
}

/**
 * Push a player away from `fromSq` outside a Block (Ball & Chain moving into
 * a Prone or Stunned player, p.124): chain pushes and the crowd as normal;
 * players moved onto a loose ball make it bounce.
 */
export function pushAway(ctx: Ctx, att: Player, fromSq: Coord, victim: Player): PushOutcome {
  const effects: PushEffects = { moved: [] };
  if (victim.rooted) {
    ctx.emit('push', `${label(victim)} is Rooted and cannot be Pushed Back.`, { page: 137, title: 'Take Root' });
    return { moved: false, crowd: false, to: null };
  }
  const out = pushPlayer(ctx, att, fromSq, victim, false, { isBlitz: false, declaredBlock: false, ballAndChain: true }, false, effects);
  for (const q of effects.moved) if (q.location === 'pitch') ballDisplacedBy(ctx, q);
  for (const q of effects.moved) trapdoorCheck(ctx, q);
  return out;
}

/**
 * Push `victim` away from `fromSq` (p.62-63). Recursively resolves chain
 * pushes. Returns where the victim went.
 */
function pushPlayer(ctx: Ctx, att: Player, fromSq: Coord, victim: Player, first: boolean, bc: BlockContext, jugg: boolean, effects: PushEffects): PushOutcome {
  const s = ctx.s;
  const vFrom = victim.pos as Coord;
  const grab = canUse(att, 'grab') && !grabForbidden(s, att);
  const grabUse = first && bc.declaredBlock && grab;
  // Grab: the TARGET of a declared Block cannot Sidestep (p.128). FAQ May 2026 p.128: not on a Blitz, and not the other players of a Chain Push.
  const sidestepBlocked = faq2026(s) ? grabUse : grab;
  const empty = (c: Coord) => inBounds(c) && !playerAt(s, c);
  let candidates: Coord[] = [];
  let decider = att.team;
  let decType: 'pushSquare' | 'sidestepSquare' | 'grabSquare' = 'pushSquare';

  const adjEmpty = neighbours(vFrom).filter(empty);
  if (canUse(victim, 'sidestep') && !(sidestepBlocked && victim.team !== att.team) && adjEmpty.length) {
    const c = ctx.ask({
      type: 'skill',
      team: victim.team,
      prompt: `${label(victim)} may use Sidestep and choose the push square.`,
      context: { skill: 'sidestep' },
      options: [
        { id: 'yes', label: 'Use Sidestep' },
        { id: 'no', label: 'Let the opponent choose' },
      ],
      rule: { page: 135, title: 'Sidestep' },
    });
    if (c === 'yes') {
      candidates = adjEmpty;
      decider = victim.team;
      decType = 'sidestepSquare';
    }
  }
  if (!candidates.length && grabUse && adjEmpty.length) {
    const c = ctx.ask({
      type: 'skill',
      team: att.team,
      prompt: `${label(att)} may use Grab to push ${label(victim)} into any unoccupied adjacent square.`,
      context: { skill: 'grab' },
      options: [
        { id: 'yes', label: 'Use Grab' },
        { id: 'no', label: 'Normal push' },
      ],
      rule: { page: 128, title: 'Grab' },
    });
    if (c === 'yes') {
      candidates = adjEmpty;
      decType = 'grabSquare';
    }
  }
  let crowd = false;
  if (!candidates.length) {
    const sq = pushSquares(fromSq, vFrom);
    const free = sq.filter(empty);
    if (free.length) candidates = free;
    else if (pushesIntoCrowd(s, fromSq, vFrom)) crowd = true;
    else candidates = sq.filter((c) => inBounds(c));
  }

  if (crowd) {
    const offSq = pushSquares(fromSq, vFrom).find((c) => !inBounds(c)) as Coord;
    ctx.emit('push', `${label(victim)} is pushed out of ${fmt(vFrom)} into the crowd!`, R.crowdPush, { playerId: victim.id, from: vFrom, crowd: true });
    const hadBall = hasBall(s, victim);
    moveOffPitch(victim, 'reserves');
    const resolveCrowd = () => {
      if (victim.team === s.turn.active) ctx.setTurnover(`${label(victim)} was pushed into the crowd`, R.crowdPush);
      crowdInjury(ctx, victim, att);
      if (hadBall) {
        ctx.emit('ball', `The ball goes into the crowd with ${label(victim)} and is thrown in.`, R.crowdPush);
        throwIn(ctx, vFrom, offSq);
      }
    };
    if (effects.deferCrowd) {
      if (hadBall) s.ball = { kind: 'none' };
      effects.resolveCrowd = resolveCrowd;
    } else {
      resolveCrowd();
    }
    return { moved: true, crowd: true, to: null };
  }

  // A blocked chain stops altogether in revision 9. Earlier games can reselect.
  let options = candidates.slice();
  for (;;) {
    if (!options.length) {
      ctx.emit('push', `${label(victim)} cannot be pushed anywhere and stays in ${fmt(vFrom)}.`, R.chainPush);
      return { moved: false, crowd: false, to: null };
    }
    const pick = ctx.ask({
      type: decType,
      team: decider,
      prompt: `Choose where ${label(victim)} is pushed${options.some((c) => playerAt(s, c)) ? ' (occupied squares cause a Chain Push)' : ''}.`,
      options: options.map((c) => ({ id: `${c.x},${c.y}`, label: `${fmt(c)}${playerAt(s, c) ? ` (chain push ${label(playerAt(s, c) as Player)})` : ''}`, square: c })),
      context: { victim: victim.id, from: vFrom, attacker: att.id },
      rule: decType === 'pushSquare' ? R.push : decType === 'sidestepSquare' ? { page: 135, title: 'Sidestep' } : { page: 128, title: 'Grab' },
    });
    const [x, y] = pick.split(',').map(Number);
    const to = { x, y };
    const occ = playerAt(s, to);
    if (occ) {
      // Chain push (p.63). A Rooted player cannot be pushed (p.137).
      let blocked = false;
      if (occ.rooted) {
        blocked = true;
        ctx.emit('push', `${label(occ)} is Rooted; ${label(victim)} cannot be pushed into ${fmt(to)}.`, { page: 137, title: 'Take Root' });
      } else if (canUse(occ, 'standFirm') && !(jugg && occ.team !== att.team)) {
        const c = ctx.ask({
          type: 'standFirm',
          team: occ.team,
          prompt: `${label(occ)} is about to be chain-pushed. Use Stand Firm?`,
          options: [
            { id: 'yes', label: 'Use Stand Firm' },
            { id: 'no', label: 'Allow the chain push' },
          ],
          rule: { page: 136, title: 'Stand Firm' },
        });
        if (c === 'yes') {
          blocked = true;
          ctx.emit('push', `${label(occ)} uses Stand Firm; ${label(victim)} cannot be pushed into ${fmt(to)}.`, { page: 136, title: 'Stand Firm' });
        }
      }
      if (blocked) {
        if (effects.stopBlockedChain) {
          effects.chainStopped = true;
          return { moved: false, crowd: false, to: null };
        }
        options = options.filter((c2) => !eq(c2, to));
        continue;
      }
      ctx.emit('push', `Chain push: ${label(occ)} in ${fmt(to)} will be pushed too.`, R.chainPush);
      const sub = pushPlayer(ctx, att, vFrom, occ, false, bc, jugg, effects);
      if (!sub.moved) {
        if (effects.chainStopped) return sub;
        options = options.filter((c2) => !eq(c2, to));
        continue;
      }
    }
    victim.pos = { ...to };
    effects.moved.push(victim);
    ctx.emit('push', `${label(victim)} is pushed ${fmt(vFrom)} → ${fmt(to)}.`, first ? R.push : R.chainPush, { playerId: victim.id, from: vFrom, to });
    return { moved: true, crowd: false, to };
  }
}

/** After the block result: TD check, Frenzy second block, Hit and Run. */
function afterBlock(ctx: Ctx, att: Player, def: Player, bc: BlockContext, act: Activation, wasPush: boolean, pushResolved: boolean): void {
  checkTouchdown(ctx, true);
  if (ctx.turnover) throw new ActionStop('turnover');
  if (bc.multiple) return;
  act.blocksDone += 1;
  // Frenzy (p.128): second Block if the target was Pushed Back and is still Standing.
  if (wasPush && pushResolved && hasSkill(att, 'frenzy') && canUse(att, 'frenzy') && act.blocksDone === 1 && def.location === 'pitch' && def.stance === 'standing' && att.pos && def.pos && adjacent(att.pos, def.pos)) {
    if (bc.isBlitz) {
      const maLeft = att.ma - act.maUsed;
      const rushLeft = 2 + (canUse(att, 'sprint') ? 1 : 0) - act.rushesUsed;
      if (maLeft <= 0 && rushLeft <= 0) {
        ctx.emit('note', 'Frenzy: no movement left, so no second Block.', { page: 128, title: 'Frenzy' });
        hitAndRun(ctx, att, act);
        return;
      }
      payMovement(ctx, att, act, 1, null, 'make the second Frenzy Block');
    }
    ctx.emit('note', 'Frenzy: the target is still Standing — the blocker must Block again.', { page: 128, title: 'Frenzy' });
    performBlock(ctx, att, def, bc, act, true);
    return;
  }
  hitAndRun(ctx, att, act);
}

export function hitAndRun(ctx: Ctx, att: Player, act: Activation): void {
  if (!canUse(att, 'hitAndRun') || !att.pos || heldInPlace(ctx.s, att)) return;
  const s = ctx.s;
  const opp = pitchPlayers(s, att.team === 'A' ? 'B' : 'A');
  const squares = neighbours(att.pos).filter((c) => !playerAt(s, c) && !opp.some((q) => adjacent(q.pos as Coord, c)));
  if (!squares.length) return;
  const c = ctx.ask({
    type: 'hitAndRun',
    team: att.team,
    prompt: 'Hit and Run: move one free square ending away from all opposition players?',
    options: [{ id: 'stay', label: 'Stay' }, ...squares.map((q) => ({ id: `${q.x},${q.y}`, label: `Move to ${fmt(q)}`, square: q }))],
    rule: { page: 129, title: 'Hit and Run' },
  });
  if (c === 'stay') return;
  const [x, y] = c.split(',').map(Number);
  const from = att.pos;
  att.pos = { x, y };
  ctx.emit('move', `${label(att)} uses Hit and Run: ${fmt(from)} → ${fmt(att.pos)}.`, { page: 129, title: 'Hit and Run' });
  if (s.ball.kind === 'ground' && eq(s.ball.pos, att.pos)) pickUp(ctx, att);
  checkTouchdown(ctx, true);
  void act;
}
