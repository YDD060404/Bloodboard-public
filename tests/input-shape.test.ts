/**
 * Input shape at the engine boundary (inputShape.ts). The LAN room forwards a client's JSON input to describeInput and
 * execute unchanged, so a wrongly-typed field must come back as an illegal input with the state untouched — before
 * this check some threw a TypeError (non-list path, unknown team, bad Desperate Measure), forgo with an unknown id
 * threw a plain Error, and an unknown input kind was "completed" and logged.
 * Controls: well-formed inputs (with unknown extra fields, as saved inputs may carry) behave exactly as before, and every
 * input recorded in the real match files and examples passes the check.
 */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import * as E from '../src/engine/index';

function example(): E.GameState {
  const p = E.parseSaveFile(readFileSync('examples/01-two-dodges-to-glory.json', 'utf8'));
  assert.ok(p.ok);
  return (p as { save: { state: E.GameState } }).save.state;
}

function match(): E.GameState {
  const t = (id: string, r: string) => {
    const d = E.newTeamDef('league', r, `${r} ${id}`, id);
    for (let n = 1; n <= 11; n++) d.players.push(E.playerFromRoster(E.ROSTER_BY_ID[r], 'lineman', n, `${id}-${n}`));
    return d;
  };
  const r = E.createMatch('league', t('h', 'human'), t('o', 'orc'), { rules: 'introductory' }, 5);
  assert.ok(r.ok, r.errors.join());
  return r.state as E.GameState;
}

function noThrow(f: () => unknown, what: string) {
  try {
    f();
  } catch (e) {
    assert.ok(false, `${what} threw: ${String(e)}`);
  }
}

/** execute, validateInput, planAction and describeInput: none throws; the input is refused and the state is unchanged. */
function refused(s: E.GameState, input: unknown, why: RegExp) {
  const before = JSON.stringify(s);
  const errs = E.validateInput(s, input as E.ActionInput);
  assert.ok(errs.length, `validateInput refuses ${JSON.stringify(input)}`);
  assert.match(errs[0], why);
  const r = E.execute(s, input as E.ActionInput);
  assert.equal(r.status, 'illegal', JSON.stringify(input));
  assert.match(r.error ?? '', why);
  assert.equal(r.state, s);
  noThrow(() => E.describeInput(s, input as E.ActionInput), 'describeInput');
  noThrow(() => E.planAction(s, input as E.ActionInput), 'planAction');
  assert.equal(JSON.stringify(s), before, 'state untouched');
}

test('an unknown input kind is refused, not completed and logged', () => {
  const s = example();
  refused(s, { kind: 'foo' }, /Unknown input kind "foo"/);
  refused(s, null, /must be an object/);
  refused(s, [], /must be an object/);
  refused(s, 'endTurn', /must be an object/);
});

test('Forego with an unknown player id is an illegal input (was a plain Error thrown out of execute)', () => {
  const s = example();
  refused(s, { kind: 'forgo', playerId: 'Z9' }, /Unknown player/);
});

test('player actions: wrongly-typed fields are refused before any rule reads them', () => {
  const s = example();
  const id = s.players.find((p) => p.team === s.turn.active && p.pos)!.id;
  const base = { kind: 'playerAction', playerId: id, action: 'move', path: [] };
  refused(s, { ...base, path: 'B6' }, /path must be a list of steps/);
  refused(s, { ...base, path: null }, /path must be a list of steps/);
  refused(s, { ...base, path: undefined }, /path must be a list of steps/);
  refused(s, { ...base, path: [null] }, /path must be a list of steps/);
  refused(s, { ...base, path: [{ to: { x: 1.5, y: 2 }, kind: 'step' }] }, /path must be a list of steps/);
  refused(s, { ...base, path: [{ to: { x: 3, y: 3 }, kind: 'teleport' }] }, /move kind/);
  refused(s, { ...base, playerId: 7 }, /playerId must be a player id/);
  refused(s, { ...base, action: 'fly' }, /action must be one of/);
  refused(s, { ...base, action: 'pass', passTarget: { x: '3', y: 4 } }, /passTarget must be a square/);
  refused(s, { ...base, action: 'block', blockTarget: { id: 'B1' } }, /blockTarget must be a player id/);
  refused(s, { ...base, hailMary: 'yes' }, /hailMary must be true or false/);
  refused(s, { ...base, desperate: 'teamwork' }, /desperate must be a Desperate Measure/);
  refused(s, { ...base, special: 'fireball' }, /special must be a Special Action/);
  refused(s, { ...base, facing: 'north' }, /facing must be/);
});

test('team-scoped inputs: a team other than A or B is refused (was a TypeError reading teams[team])', () => {
  const s = example();
  refused(s, { kind: 'wizard', team: 'C', spell: 'zap', target: 'A1' }, /team must be A or B/);
  refused(s, { kind: 'wizard', team: 'A', spell: 'lightning' }, /spell must be/);
  const m = match();
  refused(m, { kind: 'throwARock', team: { to: null } }, /team must be A or B/);
  refused(m, { kind: 'weatherMage', team: 'A', modifier: 1.5 }, /modifier must be an integer/);
  refused(m, { kind: 'setupTeam', team: [], positions: {} }, /team must be A or B/);
  refused(m, { kind: 'setupTeam', team: 'A', positions: { x: 'here' } }, /positions must be/);
  refused(m, { kind: 'kickoff', kicker: 3, target: { x: 5, y: 5 } }, /kicker must be a player id/);
  refused(m, { kind: 'mvp', team: 'A', nominees: 'A1' }, /nominees must be a list/);
});

test('control: well-formed inputs behave as before, unknown extra fields are still ignored', () => {
  const s = example();
  const id = s.players.find((p) => p.team === s.turn.active && p.pos && !p.activated)!.id;
  const plain = { kind: 'playerAction', playerId: id, action: 'move', path: [] } as E.ActionInput;
  const extra = { ...plain, pathSummary: { steps: 0 }, note: 'saved by an older client' } as unknown as E.ActionInput;
  assert.deepEqual(E.validateInput(s, plain), E.validateInput(s, extra));
  const a = E.execute(s, plain), b = E.execute(s, extra);
  assert.equal(a.status, b.status);
  assert.notEqual(a.status, 'illegal');
  assert.deepEqual(a.state.players, b.state.players);
  assert.equal(E.execute(s, { kind: 'endTurn' }).status === 'illegal', false);
  assert.equal(E.inputShapeReason({ kind: 'forgo', playerId: id }), null);
  assert.equal(E.inputShapeReason({ kind: 'nextDrive' }), null);
  assert.equal(E.inputShapeReason({ kind: 'coachChange', team: 'A', coach: null }), null);
  assert.equal(E.inputShapeReason({ kind: 'setupTeam', team: 'B', positions: { B1: { x: 13, y: 7 }, B2: null } }), null);
});

test('control: every input recorded in the real match files and examples passes the shape check', () => {
  let n = 0;
  const visit = (v: unknown, where: string): void => {
    if (!v || typeof v !== 'object') return;
    if (Array.isArray(v)) return v.forEach((x) => visit(x, where));
    const o = v as Record<string, unknown>;
    const i = o.input as { kind?: unknown } | undefined;
    if (i && typeof i === 'object' && typeof i.kind === 'string') {
      n++;
      assert.equal(E.inputShapeReason(i), null, `${where}: ${JSON.stringify(i).slice(0, 200)}`);
    }
    for (const k of Object.keys(o)) visit(o[k], where);
  };
  const files = [
    ...['teams', 'gamehistory'].flatMap((d) => readdirSync(`tests/fixtures/real-matches/${d}`).filter((f) => f.endsWith('.json')).map((f) => `tests/fixtures/real-matches/${d}/${f}`)),
    ...readdirSync('examples').filter((f) => f.endsWith('.json')).map((f) => `examples/${f}`),
  ];
  for (const f of files) visit(JSON.parse(readFileSync(f, 'utf8')), f);
  assert.ok(n > 1000, `${n} recorded inputs checked`);
});

test('seeded malformed-input sweep: no throw from any entry point, always refused, state untouched', () => {
  const states = [example(), match()];
  let seed = 7;
  const rnd = () => (seed = (seed * 1103515245 + 12345) >>> 0) / 4294967296;
  const pick = <T,>(a: T[]): T => a[Math.floor(rnd() * a.length)];
  const BAD: unknown[] = [null, 'B6', 7, -1, 1.5, true, {}, [], [1, 2], { x: 'a', y: 2 }, { x: 3 }, [null], [{}], [{ to: { x: 3, y: 3 } }], 'constructor', '__proto__'];
  const FIELDS = ['kind', 'playerId', 'action', 'path', 'blockTarget', 'passTarget', 'hailMary', 'special', 'desperate', 'facing', 'team', 'spell', 'square', 'target', 'modifier', 'positions', 'moves', 'kicker', 'nominees'];
  let n = 0;
  for (const s of states) {
    const p = s.players.find((q) => q.team === s.turn.active)!;
    const bases: Record<string, unknown>[] = [
      { kind: 'playerAction', playerId: p.id, action: 'block', path: [], blockTarget: p.id, passTarget: { x: 4, y: 4 } },
      { kind: 'wizard', team: 'A', spell: 'zap', target: p.id },
      { kind: 'throwARock', team: 'A' },
      { kind: 'weatherMage', team: 'B', modifier: 1 },
      { kind: 'forgo', playerId: p.id },
      { kind: 'setupTeam', team: 'A', positions: { [p.id]: null } },
      { kind: 'kickoff', kicker: p.id, target: { x: 5, y: 5 } },
      { kind: 'quickSnap', moves: { [p.id]: { x: 5, y: 5 } } },
      { kind: 'mvp', team: 'A', nominees: [p.id] },
    ];
    for (let k = 0; k < 400; k++) {
      const base = pick(bases);
      const field = pick(FIELDS.filter((f) => f in base));
      const input = { ...base, [field]: pick(BAD) };
      if (E.inputShapeReason(input) === null) continue; // e.g. a player id that happens to be a string
      n++;
      const before = JSON.stringify(s);
      noThrow(() => E.validateInput(s, input as E.ActionInput), JSON.stringify(input));
      const r = E.execute(s, input as E.ActionInput);
      assert.equal(r.status, 'illegal', JSON.stringify(input));
      noThrow(() => E.describeInput(s, input as E.ActionInput), 'describeInput');
      assert.equal(JSON.stringify(s), before);
    }
  }
  assert.ok(n > 500, `${n} malformed inputs`);
});
