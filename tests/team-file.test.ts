/**
 * Team files are outside data (imported by the coach). A corruption fuzz over valid team files found that parseTeamDef
 * accepted player entries that validateTeamDef / createMatch then threw on (skills or keywords not lists, a player that
 * is not an object), and that wrongly-typed numbers (stats, shirt number, PA, Re-rolls) became a match state that
 * validateState rejects — a match that could not be saved and loaded again.
 * Now: parseTeamDef refuses only what cannot be read; a team with wrongly-typed numbers still loads (its owner can fix
 * it) and validateTeamDef lists them as errors; createMatch refuses such a team, and never returns a state that fails
 * validateState.
 * Controls: every roster's ready-made team (11-a-side and Sevens) still makes a valid match; valid files still parse.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as E from '../src/engine/index';

function team(r: string, id: string): E.TeamDef {
  const R = E.ROSTER_BY_ID[r];
  const t = E.newTeamDef('tournament', r, `${r} ${id}`, id);
  const line = R.positions.find((x) => x.keywords.includes('Lineman'))!;
  for (let n = 1; n <= 11; n++) t.players.push(E.playerFromRoster(R, line.id, n, `${id}-${n}`));
  t.rerolls = 2;
  return t;
}
const corrupt = (t: E.TeamDef, f: (x: any) => void): string => {
  const x = JSON.parse(JSON.stringify(t));
  f(x);
  return JSON.stringify(x);
};

test('unreadable player entries are refused by parseTeamDef (validateTeamDef / createMatch used to throw)', () => {
  const t = team('human', 'h');
  for (const [f, why] of [
    [(x: any) => (x.players[2].skills = true), /players\[2\]\.skills must be a list/],
    [(x: any) => (x.players[2].skills = [null]), /players\[2\]\.skills must be a list/],
    [(x: any) => (x.players[3].keywords = 99), /players\[3\]\.keywords must be a list of text/],
    [(x: any) => delete x.players[3].keywords, /players\[3\]\.keywords must be a list of text/],
    [(x: any) => (x.players[4] = 'lineman'), /players\[4\] must be an object/],
  ] as const) {
    const r = E.parseTeamDef(corrupt(t, f));
    assert.equal(r.ok, false);
    assert.match((r as { errors: string[] }).errors.join(' '), why);
  }
  // A caller that skips parseTeamDef gets the same answer, not an exception.
  const raw = JSON.parse(corrupt(t, (x) => (x.players[2].skills = null)));
  assert.match(E.validateTeamDef(raw).map((i) => i.text).join(' '), /skills must be a list/);
  const m = E.createMatch('tournament', raw, team('orc', 'o'), { rules: 'full' }, 1);
  assert.equal(m.ok, false);
});

test('wrongly-typed numbers: the team still loads and lists the errors; createMatch refuses it (it used to build an unsaveable match)', () => {
  const t = team('human', 'h');
  for (const [f, why] of [
    [(x: any) => (x.players[1].st = '3'), /players\[1\]\.st must be a whole number/],
    [(x: any) => (x.players[1].number = 1.5), /players\[1\]\.number must be a whole number/],
    [(x: any) => delete x.players[1].pa, /players\[1\]\.pa must be a whole number or null/],
    [(x: any) => (x.rerolls = ''), /rerolls must be a whole number/],
  ] as const) {
    const p = E.parseTeamDef(corrupt(t, f));
    assert.ok(p.ok, 'it loads');
    const team1 = (p as { team: E.TeamDef }).team;
    assert.match(E.validateTeamDef(team1).filter((i) => i.level === 'error').map((i) => i.text).join(' '), why);
    const m = E.createMatch('tournament', team1, team('orc', 'o'), { rules: 'full' }, 1);
    assert.equal(m.ok, false);
    assert.match(m.errors.join(' '), why);
  }
});

test('control: every roster ready-made team makes a match whose state validates (11-a-side and Sevens)', () => {
  let n = 0;
  for (const format of ['standard', 'sevens'] as const) {
    const infos = E.rosterInfos(format, 'exhibition').filter((i) => E.builtinTeam(i.id, { format, play: 'exhibition', id: 'x' }));
    for (let k = 0; k < infos.length; k++) {
      const a = E.builtinTeam(infos[k].id, { format, play: 'exhibition', id: `a-${k}`, name: 'A' })!;
      const b = E.builtinTeam(infos[(k + 1) % infos.length].id, { format, play: 'exhibition', id: `b-${k}`, name: 'B' })!;
      assert.deepEqual(E.parseTeamDef(JSON.stringify(a)).ok, true);
      const m = E.createMatch('tournament', a, b, { rules: 'full' }, k + 1);
      assert.ok(m.ok, `${infos[k].id} (${format}): ${m.errors.join('; ')}`);
      assert.deepEqual(E.validateState(JSON.parse(JSON.stringify(m.state))), []);
      n++;
    }
  }
  assert.ok(n >= 40, `${n} matches`);
});
