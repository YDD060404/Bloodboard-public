/**
 * Parity audit: Star Player identities and special-rule usage periods (gate native_star_catalog_rule_and_period_usage_unverified).
 * Proves the NATIVE behaviour only: hired Stars keep their catalog id/profile (never replaced by a regular player),
 * Griff Oberwald's Consummate Professional applies once per game, and once-per-game / -half / -Drive markers reset at
 * the right boundaries of a real match lifecycle; a Frog (Zap!) cannot use the rule until restored. It does not prove
 * FUMBBL/FFB catalog correspondence (no FFB source available in this session) and the engine has no overtime.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addStar, createMatch, decide, defaultFormation, execute, newTeamDef, playerFromRoster, playerFromStar, ROSTER_BY_ID, STAR_BY_ID, starMarker, starReady, type ActionInput, type GameState, type TeamDef, type TeamId } from '../src/engine/index';
import { c } from './helpers';
import { starSkills } from '../src/engine/stars';

function team(id: string, rosterId: string, n = 11): TeamDef {
  const t = newTeamDef('tournament', rosterId, `${rosterId} ${id}`, id);
  for (let i = 1; i <= n; i++) t.players.push(playerFromRoster(ROSTER_BY_ID[rosterId], 'lineman', i, `${id}-${i}`));
  t.rerolls = 2;
  const r = ROSTER_BY_ID[rosterId];
  if (r.leagues.length > 1) t.league = r.leagues[0];
  return t;
}
let uid = 0;
const nid = () => `star-${++uid}`;
function first(s: GameState, input: ActionInput) {
  let res = execute(s, input);
  let g = 0;
  while (res.status === 'awaitingDecision' && res.decision && g++ < 80) res = decide(res.state, { requestId: res.decision.id, optionId: res.decision.options[0].id });
  assert.notEqual(res.status, 'illegal', res.error);
  return res.state;
}
function step(s: GameState): GameState {
  const m = s.match!;
  let input: ActionInput;
  if (s.phase === 'pregame') input = { kind: 'pregame' };
  else if (s.phase === 'driveSetup') {
    const t = (m.setupDone[m.kicking as TeamId] ? (m.kicking === 'A' ? 'B' : 'A') : m.kicking) as TeamId;
    input = { kind: 'setupTeam', team: t, positions: defaultFormation(s, t) };
  } else if (s.phase === 'kickoff') {
    const k = m.kicking as TeamId;
    const kicker = s.players.find((q) => q.team === k && q.location === 'pitch' && q.pos && q.pos.x !== (k === 'A' ? 12 : 13) && !q.star)!;
    input = { kind: 'kickoff', kicker: kicker.id, target: c(k === 'A' ? 20 : 5, 7) };
  } else if (s.phase === 'play') input = { kind: 'endTurn' };
  else input = { kind: 'nextDrive' };
  return first(s, input);
}
function match() {
  const a = team('a', 'human', 10);
  addStar(a, 'griff', nid);
  const b = team('b', 'orc', 10);
  addStar(b, 'ripper', nid);
  const r = createMatch('tournament', a, b, { rules: 'introductory' }, 11);
  assert.ok(r.ok, r.errors.join());
  return { s: r.state as GameState, a, b };
}

test('Stars: hired Star Players keep their catalog id, printed profile and skills in the match (no regular-player substitution)', () => {
  const { s, a, b } = match();
  for (const [def, id] of [[a, 'griff'], [b, 'ripper']] as const) {
    const st = STAR_BY_ID[id];
    const d = def.players.find((q) => q.star === id)!;
    const pl = s.players.find((q) => q.star === id)!;
    assert.equal(pl.defId, d.id, 'team-definition id preserved (defId)');
    assert.equal(pl.star, id, 'catalog id preserved');
    assert.equal(pl.position, st.name);
    assert.deepEqual([pl.ma, pl.st, pl.ag, pl.pa, pl.av], [st.ma, st.st, st.ag, st.pa, st.av]);
    assert.deepEqual(pl.skills.map((k) => k.id).sort(), starSkills(st).map((k) => k.id).sort());
    assert.ok(!pl.skills.some((k) => k.id === 'lineman'));
  }
  assert.equal(playerFromStar('griff', 7, 'x').star, 'griff');
  assert.throws(() => playerFromStar('notAStar', 7, 'y'), /Unknown Star Player/);
});

test('Stars: once-per-game (Griff) stays spent across half-time; once-per-half (Ripper) resets at half-time', () => {
  let { s } = match();
  for (let i = 0; i < 40 && s.phase !== 'play'; i++) s = step(s);
  assert.equal(s.phase, 'play');
  const griff = () => s.players.find((q) => q.star === 'griff')!;
  const ripper = () => s.players.find((q) => q.star === 'ripper')!;
  assert.ok(starReady(s, griff(), 'griff') && starReady(s, ripper(), 'ripper'));
  griff().starUsed = [starMarker(s, 'game')];
  ripper().starUsed = [starMarker(s, 'half')];
  assert.ok(!starReady(s, griff(), 'griff') && !starReady(s, ripper(), 'ripper'), 'spent in half 1');
  for (let i = 0; i < 200 && s.match!.half === 1 && s.phase !== 'fullTime'; i++) s = step(s);
  assert.equal(s.match!.half, 2);
  assert.ok(!starReady(s, griff(), 'griff'), 'once per game: still spent in half 2');
  assert.ok(starReady(s, ripper(), 'ripper'), 'once per half: ready again in half 2');
});

test('Stars: a once-per-Drive marker (Ivar Eriksson) resets for the next Drive only; a Frog cannot use the rule until restored', () => {
  const a = team('a', 'human', 10);
  addStar(a, 'ivar', nid);
  const r = createMatch('tournament', a, team('b', 'orc'), { rules: 'introductory' }, 5);
  assert.ok(r.ok, r.errors.join());
  let s = r.state as GameState;
  for (let i = 0; i < 40 && s.phase !== 'play'; i++) s = step(s);
  const ivar = s.players.find((q) => q.star === 'ivar')!;
  ivar.starUsed = [starMarker(s, 'drive')];
  assert.equal(starReady(s, ivar, 'ivar'), false);
  s.match!.drive += 1;
  assert.equal(starReady(s, ivar, 'ivar'), true, 'next Drive');
  ivar.frog = { ma: ivar.ma, st: ivar.st, ag: ivar.ag, pa: ivar.pa, av: ivar.av, skills: ivar.skills } as never;
  assert.equal(starReady(s, ivar, 'ivar'), false, 'as a Frog');
  ivar.frog = undefined;
  assert.equal(starReady(s, ivar, 'ivar'), true, 'restored');
});

test('Stars (fail-closed identity): unknown catalog id, a changed printed profile and a duplicate are errors', async () => {
  const { validateTeamDef, STARS, STAR_RULES_IMPLEMENTED } = await import('../src/engine/index');
  const errs = (t: TeamDef) => validateTeamDef(t).filter((i) => i.level === 'error').map((i) => i.text).join(' | ');
  const base = () => {
    const t = team('x', 'human', 10);
    addStar(t, 'griff', nid);
    return t;
  };
  assert.doesNotMatch(errs(base()), /Griff|Star Player/);
  const unknown = base();
  unknown.players.find((q) => q.star)!.star = 'notAStar';
  assert.match(errs(unknown), /unknown Star Player "notAStar"/);
  const changed = base();
  changed.players.find((q) => q.star)!.st = 3;
  assert.match(errs(changed), /play with their printed profile/);
  const twice = base();
  addStar(twice, 'griff', nid);
  twice.players.push({ ...twice.players.find((q) => q.star)!, id: 'dup', number: 40 });
  assert.match(errs(twice), /hired twice/);
  // Catalog integrity: unique ids, a known usage period for every rule, implemented set ⊆ catalog.
  const ids = STARS.map((x) => x.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const x of STARS) assert.ok(['game', 'half', 'drive', 'activation', 'always'].includes(x.rule.per), `${x.id}: ${x.rule.per}`);
  for (const id of STAR_RULES_IMPLEMENTED) assert.ok(ids.includes(id), id);
});
