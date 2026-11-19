/**
 * Parity: Treacherous Trapdoor (Prayer 1) uses the trapdoor cells the SOURCE provides (match.trapdoors, e.g. a replay's
 * trapdoor field markers) instead of assuming the native fixed squares; Throw a Rock (Prayer 14) availability and
 * consumption controls. Native behaviour only: it does not prove that a given FFB report's markers are complete.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as Engine from '../src/engine/index';
import { createMatch, decide, defaultFormation, execute, newTeamDef, playerFromRoster, ROSTER_BY_ID, ScriptedDice, trapdoors, validateInput, type ActionInput, type GameState, type TeamDef, type TeamId } from '../src/engine/index';
import { c } from './helpers';

function team(id: string, rosterId: string): TeamDef {
  const t = newTeamDef('tournament', rosterId, `${rosterId} ${id}`, id);
  for (let n = 1; n <= 11; n++) t.players.push(playerFromRoster(ROSTER_BY_ID[rosterId], 'lineman', n, `${id}-${n}`));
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
  const r = createMatch('tournament', team('hum', 'human'), team('orc', 'orc'), { rules: 'introductory' }, 21);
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
  cached = s;
  return structuredClone(s);
}
/** One Human (A) at `at`, one Orc (B) far away; Team A active; Prayer 1 for team B. */
function arena(at: { x: number; y: number }) {
  const s = inPlay();
  for (const q of s.players) (q.location = 'reserves'), (q.pos = null), (q.activated = false), (q.stance = 'standing');
  const h = s.players.find((q) => q.team === 'A')!;
  const o = s.players.find((q) => q.team === 'B')!;
  h.location = 'pitch';
  h.pos = { ...at };
  o.location = 'pitch';
  o.pos = { x: 24, y: 13 };
  s.ball = { kind: 'ground', pos: { x: 1, y: 13 } };
  s.turn.active = 'A';
  s.turn.activation = undefined as never;
  s.turn.used = {} as never;
  s.match!.prayers = { A: [], B: [1] };
  return { s, h: h.id };
}
function go(s: GameState, input: ActionInput, dice: number[]) {
  let res = execute(s, input, undefined, () => new ScriptedDice(dice));
  let g = 0;
  while (res.status === 'awaitingDecision' && g++ < 30) res = decide(res.state, { requestId: res.decision!.id, optionId: res.decision!.options.some((o) => o.id === 'none') ? 'none' : res.decision!.options[0].id }, () => new ScriptedDice(dice));
  assert.notEqual(res.status, 'illegal', res.error);
  return res;
}
const step = (id: string, to: { x: number; y: number }): ActionInput => ({ kind: 'playerAction', playerId: id, action: 'move', path: [{ to: c(to.x, to.y), kind: 'step' }] });
const txt = (r: { events: { text: string }[] }) => r.events.map((e) => e.text).join('\n');

test('Trapdoor: a source-provided cell is a Trapdoor (D6 1 falls through; Turnover) and the native fixed square is not', () => {
  const { s, h } = arena({ x: 10, y: 6 });
  s.match!.trapdoors = [{ x: 10, y: 7 }, { x: 15, y: 3 }];
  assert.deepEqual(trapdoors(s), [c(10, 7), c(15, 3)], 'the cells shown/used are the source cells');
  const r = go(s, step(h, { x: 10, y: 7 }), [1, 3, 3]);
  assert.match(txt(r), /Treacherous Trapdoor in .*: .* rolls 1 — the Trapdoor falls open!/);
  assert.equal(r.status, 'turnover');
  const { s: s2, h: h2 } = arena({ x: 6, y: 2 });
  s2.match!.trapdoors = [{ x: 10, y: 7 }];
  const r2 = go(s2, step(h2, { x: 6, y: 1 }), [1, 1, 1]);
  assert.doesNotMatch(txt(r2), /Trapdoor/, 'the native square (6,1) is no Trapdoor when the source gives other cells');
});

test('Trapdoor control: without source cells the native fixed squares are used (6,1 yes; 10,7 no)', () => {
  const { s, h } = arena({ x: 6, y: 2 });
  assert.match(txt(go(s, step(h, { x: 6, y: 1 }), [4])), /Treacherous Trapdoor in .* rolls 4 — it holds/);
  const { s: s2, h: h2 } = arena({ x: 10, y: 6 });
  assert.doesNotMatch(txt(go(s2, step(h2, { x: 10, y: 7 }), [1, 1, 1])), /Trapdoor/);
});

test('Trapdoor control: source cells need the Prayer — no Treacherous Trapdoor, no roll', () => {
  const { s, h } = arena({ x: 10, y: 6 });
  s.match!.trapdoors = [{ x: 10, y: 7 }];
  s.match!.prayers = { A: [], B: [] };
  assert.doesNotMatch(txt(go(s, step(h, { x: 10, y: 7 }), [1, 1, 1])), /Trapdoor/);
});

test('Trapdoor: withTrapdoors validates the source geometry and returns a copy', () => {
  const { s } = arena({ x: 10, y: 6 });
  const fn = (Engine as unknown as { withTrapdoors?: (s: GameState, c: unknown) => GameState }).withTrapdoors;
  assert.equal(typeof fn, 'function');
  const out = fn!(s, [{ x: 3, y: 4 }]);
  assert.deepEqual(trapdoors(out), [c(3, 4)]);
  assert.equal(s.match!.trapdoors, undefined, 'the input state is not changed');
  assert.throws(() => fn!(s, []), /at least one/);
  assert.throws(() => fn!(s, [{ x: 26, y: 0 }]), /not a square on the pitch/);
  assert.throws(() => fn!(s, [{ x: 1, y: 1 }, { x: 1, y: 1 }]), /twice/);
});

test('Throw a Rock: needs Prayer 14; consumed on a miss; once per game, not restored at half-time', () => {
  const { s } = arena({ x: 10, y: 6 });
  s.match!.prayers = { A: [14], B: [] };
  s.turn.betweenTurns = true;
  assert.deepEqual(validateInput(s, { kind: 'throwARock', team: 'A' }), []);
  assert.match(validateInput(s, { kind: 'throwARock', team: 'B' }).join(), /did not receive Throw a Rock/);
  const r = go(s, { kind: 'throwARock', team: 'A' }, [2]); // one opponent: no D1 roll; D6 2 misses
  assert.match(txt(r), /Throw a Rock .*D6 2 — it misses/);
  assert.equal(r.state.teams.A.induceUsed?.throwARock, 1, 'consumed even when it misses');
  assert.match(validateInput(r.state, { kind: 'throwARock', team: 'A' }).join(), /once per game/);
  const later = structuredClone(r.state);
  later.match!.half = 2;
  later.turn.half = 2;
  assert.match(validateInput(later, { kind: 'throwARock', team: 'A' }).join(), /once per game/, 'not restored at half-time');
});

// Timing — FFB b53c682 bb2025 StepInitInducement.findUseableInducements (157-165): THROW_ROCK is offered at
// END_OF_OWN_TURN and END_OF_OPPONENT_TURN (not after a Touchdown), never at START_OF_OWN_TURN (weather only).
test('Throw a Rock timing: usable at the end of the OWN Turn (opponent now active, before its first activation)', () => {
  const { s } = arena({ x: 10, y: 6 });
  s.match!.prayers = { A: [], B: [14] };
  s.turn.active = 'A'; // B's Turn has ended, A's has not started: the end of B's own Turn
  s.turn.betweenTurns = true;
  assert.deepEqual(validateInput(s, { kind: 'throwARock', team: 'B' }), []);
  const r = go(s, { kind: 'throwARock', team: 'B' }, [5, 2, 2]);
  assert.match(txt(r), /Throw a Rock .*the rock hits: Knocked Down/);
  assert.equal(r.state.turn.betweenTurns, true, 'the gap stays open for the other team');
});

test('Throw a Rock timing: usable at the end of the OPPONENT\'s Turn (start of the own Turn, before any activation)', () => {
  const { s } = arena({ x: 10, y: 6 });
  s.match!.prayers = { A: [14], B: [] };
  s.turn.betweenTurns = true;
  assert.deepEqual(validateInput(s, { kind: 'throwARock', team: 'A' }), []);
});

test('Throw a Rock timing: not in the first Turn of a Drive (no Turn has ended), not after an activation; after a Touchdown kept closed (OPEN)', () => {
  const { s } = arena({ x: 10, y: 6 });
  s.match!.prayers = { A: [14], B: [] };
  s.turn.betweenTurns = false; // start of a Drive: no end-of-Turn moment has happened
  assert.match(validateInput(s, { kind: 'throwARock', team: 'A' }).join(), /end of a Turn, before the next Turn begins/);
  const act = structuredClone(s);
  act.turn.betweenTurns = true;
  act.players.find((q) => q.team === 'A' && q.location === 'pitch')!.activated = true;
  assert.match(validateInput(act, { kind: 'throwARock', team: 'A' }).join(), /before the next Turn's first activation/);
  // After a Touchdown during A's Turn: A's END_OF_OWN_TURN phase runs before StepEndTurn clears the ball (FFB b53c682
  // follow-up 5: StepStack push/pop, StepEndFeeding 104-112, StepEndInducement 102/115-116), so checkTouchdown is true and
  // THROW_ROCK is not offered (StepInitInducement 122/159) — source-backed for the team whose Turn ended.
  const td = structuredClone(s);
  td.turn.betweenTurns = true;
  td.phase = 'touchdown';
  td.touchdown = { team: 'A', playerId: td.players.find((q) => q.team === 'A')!.id, duringTeamTurn: 'A' };
  assert.notDeepEqual(validateInput(td, { kind: 'throwARock', team: 'A' }), []);
  // The OTHER team: its queued END_OF_OPPONENT_TURN phase lies below the whole Kick-off that StepEndTurn pushes (394; Kickoff
  // 24-62; StepExecutor runs the top, gotos stay inside the Kick-off; StepEndKickoff pushes more on top) — so it cannot come
  // before the next kick-off is complete (FFB b53c682 follow-up 6). Native already refused it; now source-backed.
  const other = structuredClone(td);
  other.match!.prayers = { A: [], B: [14] };
  assert.notDeepEqual(validateInput(other, { kind: 'throwARock', team: 'B' }), []);
});

test('Throw a Rock timing: usable at the end of the last Turn of a half (halfOver, before the half transition) — FFB b53c682', () => {
  // StepEndFeeding 97-112 pushes END_OF_OWN_TURN / END_OF_OPPONENT_TURN for any ending REGULAR Turn (no end-of-half test);
  // StepInitInducement 122/157 only excludes checkTouchdown (UtilServerSteps 96-114), not checkEndOfHalf (116-119).
  // The previous native rule (and test) also refused 'halfOver' — that rested on reading fTouchdownOrEndOfHalf by its name.
  for (const team of ['A', 'B'] as const) {
    const { s } = arena({ x: 10, y: 6 });
    s.match!.prayers = { A: [], B: [], [team]: [14] } as never;
    s.phase = 'halfOver';
    s.turn.betweenTurns = true;
    for (const q of s.players) if (q.team === s.turn.active && q.location === 'pitch') q.activated = true; // the last Turn was played
    assert.deepEqual(validateInput(s, { kind: 'throwARock', team }), [], team);
  }
});
// Targets — FFB b53c682 StepThrowARock.start (82-104): opposition players on the field that are not Prone or Stunned;
// if there are none it returns BEFORE spending the use; then one use is spent and a random eligible player is chosen.
function rockArena() {
  const { s } = arena({ x: 10, y: 6 });
  const b = s.players.filter((q) => q.team === 'B');
  for (const [i, st] of (['prone', 'standing', 'stunned'] as const).entries()) {
    b[i].location = 'pitch';
    b[i].pos = { x: 20, y: 3 + i * 3 };
    b[i].stance = st;
  }
  s.match!.prayers = { A: [14], B: [] };
  s.turn.betweenTurns = true;
  return { s, standing: b[1].id, prone: b[0].id, stunned: b[2].id };
}

test('Throw a Rock targets: only Standing opponents can be picked (Prone / Stunned are skipped)', () => {
  const { s, standing, prone } = rockArena();
  // One eligible player → no D(n) roll; D6 4 hits the Standing one (armour 2+2).
  const r = go(s, { kind: 'throwARock', team: 'A' }, [4, 2, 2]);
  const t = txt(r);
  assert.match(t, /the rock hits: Knocked Down/, t);
  assert.equal(r.state.players.find((q) => q.id === standing)!.stance, 'prone');
  assert.equal(r.state.players.find((q) => q.id === prone)!.stance, 'prone');
});

test('Throw a Rock targets: no Standing opponent → refused and NOT spent', () => {
  const { s, standing } = rockArena();
  s.players.find((q) => q.id === standing)!.stance = 'prone';
  assert.match(validateInput(s, { kind: 'throwARock', team: 'A' }).join(), /No Standing opposition player/);
  assert.equal(s.teams.A.induceUsed?.throwARock, undefined);
});

test('Throw a Rock at a REAL end of half: the last Turn ends → halfOver; the rock is accepted and resolved, then the half moves on', () => {
  let s = inPlay();
  s.match!.prayers = { A: [14], B: [] };
  for (let i = 0; i < 40 && s.phase === 'play'; i++) s = first(s, { kind: 'endTurn' });
  assert.equal(s.phase, 'halfOver');
  assert.equal(s.turn.betweenTurns, true);
  assert.deepEqual(validateInput(s, { kind: 'throwARock', team: 'A' }), []);
  const r = go(s, { kind: 'throwARock', team: 'A' }, [1, 1, 1, 1]);
  assert.match(txt(r), /Throw a Rock/);
  assert.equal(r.state.teams.A.induceUsed?.throwARock, 1);
  assert.equal(r.state.phase, 'halfOver', 'still before the half transition');
  assert.deepEqual(validateInput(r.state, { kind: 'nextDrive' }), [], 'the half transition is still available');
});
