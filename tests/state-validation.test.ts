/**
 * validateState is the gate for states from outside the engine: parseSaveFile (a loaded file) and the LAN room's start
 * (a client's match state). A state-mutation fuzz (one leaf corrupted, JSON round trip) found fields it did not check,
 * where an "accepted" state then crashed the engine or the AI with a TypeError: player keywords / pos / usage,
 * turn.used / stunnedAtStart / activation, a pending decision, team specialRules, the ball's square or carrier, and
 * match.options. Also: duplicate player ids and two players on one square.
 * Controls: every state in the real match files and examples still validates, as does a pending (mid-action) state and
 * a mid-match state after a JSON round trip; the checks only reject what the types already forbid.
 */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import * as E from '../src/engine/index';

const load = (f: string): E.GameState => {
  const p = E.parseSaveFile(readFileSync(f, 'utf8'));
  assert.ok(p.ok, f);
  return (p as { save: { state: E.GameState } }).save.state;
};
const clone = <T,>(x: T): T => JSON.parse(JSON.stringify(x));

/** A mid-action state waiting for the attacker's block die (example 02: A2 blocks the carrier B1, two dice). */
function pendingState(): E.GameState {
  const s = load('examples/02-blitz-the-carrier.json');
  const r = E.execute(s, { kind: 'playerAction', playerId: 'A2', action: 'block', path: [], blockTarget: 'B1' }, undefined, () => new E.ScriptedDice([1, 6]));
  assert.equal(r.status, 'awaitingDecision', r.error);
  return r.state;
}

function rejects(s: E.GameState, mutate: (x: any) => void, why: RegExp) {
  const x = clone(s);
  mutate(x);
  const y = clone(x); // as it arrives from a file or the network
  const errs = E.validateState(y);
  assert.ok(errs.some((e) => why.test(e)), `expected ${why}, got ${JSON.stringify(errs)}`);
  const p = E.parseSaveFile(JSON.stringify(y));
  assert.equal(p.ok, false, 'parseSaveFile refuses it too');
}

test('players: keywords, pos, usage, duplicate ids and shared squares are checked', () => {
  const s = load('examples/01-two-dodges-to-glory.json');
  const i = s.players.findIndex((p) => p.location === 'pitch');
  const j = s.players.findIndex((p, k) => k !== i && p.location === 'pitch');
  rejects(s, (x) => (x.players[i].keywords = 99), /keywords must be a list of strings/);
  rejects(s, (x) => (x.players[i].keywords = [[]]), /keywords must be a list of strings/);
  rejects(s, (x) => delete x.players[i].keywords, /keywords must be a list of strings/);
  rejects(s, (x) => (x.players[i].pos = {}), /pos must have integer x and y/);
  rejects(s, (x) => (x.players[i].pos = { x: 40, y: 3 }), /pos is off the pitch/);
  rejects(s, (x) => (x.players[i].pos = { x: 3, y: -1 }), /pos is off the pitch/);
  rejects(s, (x) => (x.players[i].usage = null), /usage must be an object/);
  rejects(s, (x) => (x.players[j].id = x.players[i].id), /used twice/);
  rejects(s, (x) => (x.players[j].pos = { ...x.players[i].pos }), /two players stand on square/);
});

test('turn, team, ball and match fields that the engine reads are checked', () => {
  const s = load('examples/02-blitz-the-carrier.json');
  rejects(s, (x) => (x.turn.used = 'x'), /turn\.used/);
  rejects(s, (x) => (x.turn.used.blitz = 1), /turn\.used/);
  rejects(s, (x) => (x.turn.used.foulBy = 'A1'), /turn\.used/);
  rejects(s, (x) => (x.turn.stunnedAtStart = { x: 40, y: 3 }), /stunnedAtStart/);
  rejects(s, (x) => (x.turn.activation = 7), /turn\.activation/);
  rejects(s, (x) => (x.teams.B.specialRules = -1), /specialRules/);
  rejects(s, (x) => (x.ball = { kind: 'ground', pos: null }), /ball\.pos must be a square on the pitch/);
  rejects(s, (x) => (x.ball = { kind: 'ground', pos: { x: 26, y: 0 } }), /ball\.pos must be a square on the pitch/);
  rejects(s, (x) => (x.ball = { kind: 'held', playerId: 'nobody' }), /held by an unknown player/);
  rejects(s, (x) => (x.players.find((p: E.Player) => p.id === 'B1')!.location = 'reserves'), /held by a player who is not on the pitch/);
  const m = E.createMatch('league', E.newTeamDef('league', 'human', 'h', 'h'), E.newTeamDef('league', 'orc', 'o', 'o'), { rules: 'full' }, 1);
  if (m.ok) {
    assert.deepEqual(E.validateState(clone(m.state)), []);
    rejects(m.state as E.GameState, (x) => delete x.match.options, /match\.options/);
  }
});

test('a pending decision must be a request with options, a readable input and a valid base state', () => {
  const s = pendingState();
  assert.deepEqual(E.validateState(clone(s)), [], 'control: a real pending state validates');
  rejects(s, (x) => (x.pending = { x: -1, y: 0 }), /pending must hold a decision request/);
  rejects(s, (x) => (x.pending.request.options = []), /pending must hold a decision request/);
  rejects(s, (x) => (x.pending.input = { kind: 'foo' }), /pending\.input: Unknown input kind/);
  rejects(s, (x) => (x.pending.base.players[0].keywords = null), /pending\.base: .*keywords/);
  rejects(s, (x) => delete x.pending.events, /pending\.decisions and \.events/);
  // A mid-action snapshot can sit between two steps of one action (self-play, Sevens seed 45: a carrier pushed into
  // the crowd is in the Reserves Box while the Apothecary is asked, before the throw-in): only types are checked there.
  const mid = clone(s);
  const carrier = (mid.ball as { playerId: string }).playerId;
  const cp = mid.players.find((p) => p.id === carrier)!;
  cp.location = 'reserves';
  cp.pos = null as never;
  assert.deepEqual(E.validateState(clone(mid)), [], 'a pending snapshot may hold the ball for a player just removed');
  rejects(s, (x) => (x.pending.base.players.find((p: E.Player) => p.id === carrier)!.location = 'reserves'), /pending\.base: state\.ball is held by a player who is not on the pitch/);
});

test('control: every state in the real match files and examples validates (incl. replay starts)', () => {
  let n = 0;
  const visit = (v: unknown): void => {
    if (!v || typeof v !== 'object') return;
    if (Array.isArray(v)) return v.forEach(visit);
    const o = v as Record<string, unknown>;
    if (o.format === 'bloodboard-state') {
      n++;
      assert.deepEqual(E.validateState(o), []);
    }
    for (const k of Object.keys(o)) visit(o[k]);
  };
  for (const d of ['teams', 'gamehistory']) for (const f of readdirSync(`tests/fixtures/real-matches/${d}`)) if (f.endsWith('.json')) visit(JSON.parse(readFileSync(`tests/fixtures/real-matches/${d}/${f}`, 'utf8')));
  for (const f of readdirSync('examples')) if (f.endsWith('.json')) visit(JSON.parse(readFileSync(`examples/${f}`, 'utf8')));
  assert.ok(n >= 15, `${n} states`);
});

test('control: a whole computer match validates after every step (11-a-side and Sevens)', async () => {
  const { bindEngine, nextMove, waitingFor } = await import('../src/ai/index');
  bindEngine(E);
  for (const sevens of [false, true]) {
    const t = (id: string, r: string) => {
      const d = E.newTeamDef('tournament', r, `${r} ${id}`, id, sevens ? 'sevens' : undefined);
      for (let n = 1; n <= (sevens ? 7 : 11); n++) d.players.push(E.playerFromRoster(E.ROSTER_BY_ID[r], 'lineman', n, `${id}-${n}`));
      if (sevens) E.setVeteran(d, d.players[0].id);
      return d;
    };
    const m = E.createMatch('tournament', t('h', 'human'), t('o', 'orc'), { rules: 'full' }, 11);
    assert.ok(m.ok, m.ok ? '' : m.errors.join());
    let s = m.state as E.GameState;
    let steps = 0;
    let pending = 0;
    for (; steps < 100 && s.phase !== 'fullTime'; steps++) {
      const who = waitingFor(s);
      let r: E.ExecutionResult;
      if (!who) r = E.execute(s, s.phase === 'pregame' ? { kind: 'pregame' } : { kind: 'nextDrive' });
      else {
        const mv = nextMove(s, who, 'balanced', { maxExplored: 2 });
        assert.ok(mv, `a move at step ${steps}`);
        r = mv!.type === 'decision' ? E.decide(s, { requestId: mv!.requestId, optionId: mv!.optionId }) : E.execute(s, mv!.input);
      }
      assert.notEqual(r.status, 'illegal', r.error);
      s = r.state;
      if (s.pending) pending++;
      assert.deepEqual(E.validateState(clone(s)), [], `step ${steps}`);
    }
    assert.ok(steps === 100 || s.phase === 'fullTime', `played ${steps} steps`);
    assert.ok(pending > 0, 'pending decision states were validated too');
  }
});
