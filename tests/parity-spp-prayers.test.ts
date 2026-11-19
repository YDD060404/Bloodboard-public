/**
 * Parity: the SPP Prayers to Nuffle (p.143) — 10 Perfect Passing (a Completion earns 2 SPP), 11 Dazzling Catching
 * (catching a Pass earns 1 SPP), 12 Fan Interaction (a Casualty from a Push into the Crowd earns the pusher 2 SPP),
 * 13 Fouling Frenzy (a Casualty from a Foul earns the fouler 2 SPP). League matches only. Lifetime: the native engine
 * keeps every Prayer in match.prayers for the whole game (prayers.ts header, p.142); FFB per-prayer half/drive
 * lifetimes could not be checked in this session (FFB source inaccessible), so lifetime parity stays unverified.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMatch, decide, defaultFormation, execute, matchSpp, newTeamDef, playerFromRoster, ROSTER_BY_ID, ScriptedDice, type ActionInput, type GameState, type Player, type TeamDef, type TeamId } from '../src/engine/index';
import { c } from './helpers';

function team(id: string, rosterId: string, comp: Array<[string, number]>): TeamDef {
  const t = newTeamDef('league', rosterId, `${rosterId} ${id}`, id);
  let n = 1;
  for (const [pos, k] of comp) for (let i = 0; i < k; i++) t.players.push(playerFromRoster(ROSTER_BY_ID[rosterId], pos, n, `${id}-${n++}`));
  t.rerolls = 0;
  return t;
}
function first(s: GameState, input: ActionInput) {
  let res = execute(s, input);
  let g = 0;
  while (res.status === 'awaitingDecision' && res.decision && g++ < 80) res = decide(res.state, { requestId: res.decision.id, optionId: res.decision.options[0].id });
  return res.state;
}
let cached: GameState | undefined;
function inPlay(): GameState {
  if (cached) return structuredClone(cached);
  const r = createMatch('league', team('hum', 'human', [['lineman', 7], ['thrower', 2], ['catcher', 2]]), team('orc', 'orc', [['lineman', 11]]), { rules: 'introductory' }, 7);
  assert.ok(r.ok, r.errors.join());
  let s = r.state as GameState;
  for (let i = 0; i < 60 && !(s.phase === 'play' && !s.match!.pendingPhase); i++) {
    const m = s.match!;
    let input: ActionInput;
    if (s.phase === 'pregame') input = { kind: 'pregame' };
    else if (s.phase === 'driveSetup') {
      const t = (m.setupDone[m.kicking as TeamId] ? (m.kicking === 'A' ? 'B' : 'A') : m.kicking) as TeamId;
      input = { kind: 'setupTeam', team: t, positions: defaultFormation(s, t) };
    } else if (s.phase === 'kickoff') {
      const k = m.kicking as TeamId;
      const kicker = s.players.find((q) => q.team === k && q.location === 'pitch' && q.pos && q.pos.x !== (k === 'A' ? 12 : 13))!;
      input = { kind: 'kickoff', kicker: kicker.id, target: c(k === 'A' ? 20 : 5, 7) };
    } else input = { kind: 'endTurn' };
    s = first(s, input);
  }
  assert.equal(s.phase, 'play');
  cached = s;
  return structuredClone(s);
}
/** Clear the pitch, then place the named players. Team A (Humans) is active. */
function arena(prayersA: number[], place: Array<[TeamId, string, number, number, Player['stance']?]>) {
  const s = inPlay();
  for (const q of s.players) (q.location = 'reserves'), (q.pos = null), (q.activated = false), (q.stance = 'standing');
  const used = new Set<string>();
  const ids: Record<string, string> = {};
  for (const [t, pos, x, y, st] of place) {
    const q = s.players.find((z) => z.team === t && !used.has(z.id) && (pos === '*' || z.position.toLowerCase().includes(pos)))!;
    used.add(q.id);
    q.location = 'pitch';
    q.pos = { x, y };
    q.stance = st ?? 'standing';
    ids[`${t}${Object.keys(ids).filter((k) => k[0] === t).length + 1}`] = q.id;
  }
  s.ball = { kind: 'ground', pos: { x: 1, y: 1 } };
  s.turn.active = 'A';
  s.turn.activation = undefined as never;
  s.turn.used = {} as never;
  s.match!.prayers = { A: prayersA, B: [] };
  s.match!.spp = {};
  s.match!.cheering = undefined;
  return { s, ids };
}
function go(s: GameState, input: ActionInput, dice: number[], pick: Record<string, string> = {}) {
  let res = execute(s, input, undefined, () => new ScriptedDice(dice));
  const events = [...res.events];
  let g = 0;
  while (res.status === 'awaitingDecision' && g++ < 30) {
    const req = res.decision!;
    const ids = req.options.map((o) => o.id);
    const opt = pick[req.type] ?? (req.type === 'apothecary' ? (ids.includes('keep') ? 'keep' : ids[ids.length - 1]) : req.type === 'followUp' ? 'no' : req.type === 'interceptor' ? 'none' : req.type === 'reroll' ? (ids.includes('none') ? 'none' : ids[ids.length - 1]) : ids[0]);
    res = decide(res.state, { requestId: req.id, optionId: opt }, () => new ScriptedDice(dice));
    events.push(...res.events);
  }
  assert.notEqual(res.status, 'illegal', res.error);
  return { ...res, events };
}
const tallies = (s: GameState) => s.match!.spp ?? {};

function passCase(prayers: number[]) {
  const { s, ids } = arena(prayers, [['A', 'thrower', 10, 7], ['A', 'catcher', 13, 7], ['B', '*', 22, 12]]);
  s.ball = { kind: 'held', playerId: ids.A1 };
  // Pass roll 6 (accurate), catch 6.
  const r = go(s, { kind: 'playerAction', playerId: ids.A1, action: 'pass', path: [], passTarget: c(13, 7) }, [6, 6]);
  assert.equal(r.state.ball.kind === 'held' && r.state.ball.playerId, ids.A2, r.events.map((e) => e.text).join('\n'));
  return { r, ids };
}

test('Perfect Passing (10): a Completion earns 2 SPP; Dazzling Catching (11): the catcher earns 1 SPP', () => {
  const { r, ids } = passCase([10, 11]);
  const t = tallies(r.state);
  assert.deepEqual(t[ids.A1], { completion: 1, perfectPassing: 1 });
  assert.deepEqual(t[ids.A2], { dazzlingCatch: 1 });
  const total = matchSpp(r.state.match, r.state);
  assert.equal(total[ids.A1], 2);
  assert.equal(total[ids.A2], 1);
});

test('SPP Prayers control: without Prayers 10/11 a Completion is 1 SPP and the catch earns nothing', () => {
  const { r, ids } = passCase([]);
  assert.deepEqual(tallies(r.state)[ids.A1], { completion: 1 });
  assert.equal(tallies(r.state)[ids.A2], undefined);
  assert.equal(matchSpp(r.state.match, r.state)[ids.A1], 1);
});

/** A1 blocks B1 standing on the sideline (y=0 → pushed off the pitch): POW; crowd Injury 6+6 → Casualty; D16 1 Badly Hurt. */
function crowdCase(prayers: number[]) {
  const { s, ids } = arena(prayers, [['A', 'lineman', 10, 1], ['B', '*', 10, 0]]);
  const r = go(s, { kind: "playerAction", playerId: ids.A1, action: "block", path: [], blockTarget: ids.B1 }, [6, 6, 6, 1, 1, 1]);
  return { r, ids };
}

test('Fan Interaction (12): a Casualty from a Push into the Crowd earns the pusher 2 SPP', () => {
  const { r, ids } = crowdCase([12]);
  assert.match(r.events.map((e) => e.text).join('\n'), /crowd/i);
  assert.deepEqual(tallies(r.state)[ids.A1], { crowdCasualty: 1 });
  assert.equal(matchSpp(r.state.match, r.state)[ids.A1], 2);
});

test('Fan Interaction control: without Prayer 12 a Crowd Casualty earns nothing', () => {
  const { r, ids } = crowdCase([]);
  assert.equal(tallies(r.state)[ids.A1], undefined);
});

/** A1 fouls Prone B1: armour 6+5 (not a double) broken; injury 6+4 Casualty (no double); D16 1 Badly Hurt. */
function foulCase(prayers: number[]) {
  const { s, ids } = arena(prayers, [['A', 'lineman', 10, 7], ['B', '*', 11, 7, 'prone']]);
  return { r: go(s, { kind: 'playerAction', playerId: ids.A1, action: 'foul', path: [], foulTarget: ids.B1 }, [6, 5, 6, 4, 1, 1, 1]), ids };
}

test('Fouling Frenzy (13): a Casualty from a Foul earns the fouler 2 SPP', () => {
  const { r, ids } = foulCase([13]);
  assert.match(r.events.map((e) => e.text).join('\n'), /Casualty/);
  assert.deepEqual(tallies(r.state)[ids.A1], { foulCasualty: 1 });
  assert.equal(matchSpp(r.state.match, r.state)[ids.A1], 2);
});

test('Fouling Frenzy control: without Prayer 13 a Foul Casualty earns nothing (and Prayer 13 of the OTHER team does not help)', () => {
  const { r, ids } = foulCase([]);
  assert.equal(tallies(r.state)[ids.A1], undefined);
  const { s, ids: i2 } = arena([], [['A', 'lineman', 10, 7], ['B', '*', 11, 7, 'prone']]);
  s.match!.prayers = { A: [], B: [13] };
  const r2 = go(s, { kind: 'playerAction', playerId: i2.A1, action: 'foul', path: [], foulTarget: i2.B1 }, [6, 5, 6, 4, 1, 1, 1]);
  assert.equal(tallies(r2.state)[i2.A1], undefined);
});

test('Perfect Passing (10) still applies in a later Drive of the second half (native whole-game; FFB UNTIL_END_OF_GAME)', () => {
  const { s, ids } = arena([10], [['A', 'thrower', 10, 7], ['A', 'catcher', 13, 7], ['B', '*', 22, 12]]);
  s.match!.half = 2;
  s.turn.half = 2;
  s.match!.drive = 4;
  s.ball = { kind: 'held', playerId: ids.A1 };
  const r = go(s, { kind: 'playerAction', playerId: ids.A1, action: 'pass', path: [], passTarget: c(13, 7) }, [6, 6]);
  assert.deepEqual(tallies(r.state)[ids.A1], { completion: 1, perfectPassing: 1 });
});

test('Dazzling Catching control: the OTHER team\'s Prayer 11 gives the thrower\'s team-mate nothing', () => {
  // FFB b53c682: DazzlingCatchingHandler.initEffect adds only the praying team; SppMechanic.addCatch credits the catcher
  // only if the CATCHER's team is in that set (StepEndPassing 208-212).
  const { s, ids } = arena([], [['A', 'thrower', 10, 7], ['A', 'catcher', 13, 7], ['B', '*', 22, 12]]);
  s.match!.prayers = { A: [], B: [11] };
  s.ball = { kind: 'held', playerId: ids.A1 };
  const r = go(s, { kind: 'playerAction', playerId: ids.A1, action: 'pass', path: [], passTarget: c(13, 7) }, [6, 6]);
  assert.equal(tallies(r.state)[ids.A2], undefined);
});

/** A1 throws an inaccurate pass at (13,7): PA roll 2; scatter D8 5,5,5 → (16,7) where B1 catches it (D6 6). */
function opponentCatch(prayers: { A: number[]; B: number[] }) {
  const { s, ids } = arena([], [['A', 'thrower', 10, 7], ['A', 'catcher', 13, 7], ['B', '*', 16, 7]]);
  s.match!.prayers = prayers;
  s.ball = { kind: 'held', playerId: ids.A1 };
  const r = go(s, { kind: 'playerAction', playerId: ids.A1, action: 'pass', path: [], passTarget: c(13, 7) }, [2, 5, 5, 5, 6]);
  assert.equal(r.state.ball.kind === 'held' && r.state.ball.playerId, ids.B1, r.events.map((e) => e.text).join('\n'));
  return { r, ids };
}

test('Dazzling Catching: an opponent who catches an inaccurate pass earns 1 SPP when their team has Prayer 11', () => {
  const { r, ids } = opponentCatch({ A: [], B: [11] });
  assert.deepEqual(tallies(r.state)[ids.B1], { dazzlingCatch: 1 });
  assert.equal(tallies(r.state)[ids.A1], undefined, 'no Completion for the thrower');
});

test('Dazzling Catching control: the thrower\'s Prayer 11 does not pay an opposing catcher', () => {
  const { r, ids } = opponentCatch({ A: [11], B: [] });
  assert.equal(tallies(r.state)[ids.B1], undefined);
});
