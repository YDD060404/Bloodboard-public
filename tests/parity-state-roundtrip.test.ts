/**
 * State compatibility of the fields added on this branch: match.trapdoors (source Trapdoor cells), the SPP-prayer tally
 * kinds and the shared raiseDeadUsed flag survive toSaveFile → JSON → parseSaveFile, validate, and keep their effect.
 * Also: a malformed trapdoors field is rejected by validateState (fail-closed).
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as E from '../src/engine/index';
import { c } from './helpers';

function match(): E.GameState {
  const t = (id: string, r: string) => {
    const d = E.newTeamDef('league', r, `${r} ${id}`, id);
    for (let n = 1; n <= 11; n++) d.players.push(E.playerFromRoster(E.ROSTER_BY_ID[r], 'lineman', n, `${id}-${n}`));
    return d;
  };
  const r = E.createMatch('league', t('h', 'human'), t('o', 'orc'), { rules: 'introductory' }, 3);
  assert.ok(r.ok, r.errors.join());
  return r.state as E.GameState;
}

test('round trip: trapdoors, SPP prayer tallies and raiseDeadUsed survive save/parse and validate', () => {
  let s = E.withTrapdoors(match(), [c(4, 4), c(20, 10)]);
  const pid = s.players[0].id;
  s.match!.spp = { [pid]: { completion: 1, perfectPassing: 1, dazzlingCatch: 2, crowdCasualty: 1, foulCasualty: 1 } };
  s.teams.A.raiseDeadUsed = true;
  const text = JSON.stringify(E.toSaveFile(s, 'roundtrip'));
  const p = E.parseSaveFile(text);
  assert.ok(p.ok, p.ok ? '' : p.errors.join());
  if (!p.ok) return;
  const back = p.save.state;
  assert.deepEqual(E.validateState(back), []);
  assert.deepEqual(E.trapdoors(back), [c(4, 4), c(20, 10)]);
  assert.deepEqual(back.match!.spp![pid], s.match!.spp![pid]);
  assert.equal(E.matchSpp(back.match, back)[pid], 1 + 1 + 2 + 2 + 2);
  assert.equal(back.teams.A.raiseDeadUsed, true);
});

test('validateState rejects malformed source trapdoors (fail-closed)', () => {
  const s = match() as unknown as { match: Record<string, unknown> };
  for (const bad of [[], [{ x: 1 }], 'x', [{ x: 1.5, y: 2 }]]) {
    s.match.trapdoors = bad;
    assert.ok(E.validateState(s).some((e) => /trapdoors/.test(e)), JSON.stringify(bad));
  }
});
