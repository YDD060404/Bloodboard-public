/**
 * A zapped Secret Weapon player is still Sent-off at the end of the Drive. FFB b53c682 bb2025 StepEndTurn
 * markPlayedAndSecretWeapons (673-681): a ZappedPlayer counts as having used its Secret Weapon when its ORIGINAL player
 * has getsSentOffAtEndOfDrive. Before: native checked the Frog's own skills (Secret Weapon replaced) and let the player
 * stay. Control: a zapped player without Secret Weapon is not Sent-off; both become players again (restoration).
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as E from '../src/engine/index';
import { turnIntoFrog } from '../src/engine/wizard';
import { runScripted } from './helpers';

function goblins(): E.TeamDef {
  const R = E.ROSTER_BY_ID.goblin;
  const t = E.newTeamDef('tournament', 'goblin', 'Goblins', 'g');
  t.league = R.leagues[0];
  t.players.push(E.playerFromRoster(R, 'loony', 1, 'g-loony'));
  for (let n = 2; n <= 11; n++) t.players.push(E.playerFromRoster(R, 'lineman', n, `g-${n}`));
  return t;
}
function orcs(): E.TeamDef {
  const t = E.newTeamDef('tournament', 'orc', 'Orcs', 'o');
  for (let n = 1; n <= 11; n++) t.players.push(E.playerFromRoster(E.ROSTER_BY_ID.orc, 'lineman', n, `o-${n}`));
  return t;
}

test('end of the Drive: a Frog that was a Secret Weapon player is Sent-off; a zapped Lineman is not', () => {
  const m = E.createMatch('tournament', goblins(), orcs(), { rules: 'full' }, 3);
  assert.ok(m.ok, m.errors.join());
  const s = m.state!;
  const loony = s.players.find((q) => q.team === 'A' && E.hasSkill(q, 'secretWeapon'))!;
  const line = s.players.find((q) => q.team === 'A' && q.keywords.includes('Lineman'))!;
  for (const q of [loony, line]) {
    q.inDrive = true;
    turnIntoFrog(q);
  }
  assert.equal(E.hasSkill(loony, 'secretWeapon'), false, 'the Frog itself has no Secret Weapon');
  s.phase = 'halfOver';
  s.match!.drive = 1;
  // Answer every question with its last option (do not Argue the Call / do not use a Bribe).
  const r = runScripted(s, { kind: 'nextDrive' }, Array(60).fill(3), (q) => q.options[q.options.length - 1].id);
  assert.notEqual(r.status, 'illegal', r.error);
  const t = r.events.map((e) => e.text).join('\n');
  assert.match(t, /Frog is Sent-off \(Secret Weapon/);
  const after = (id: string) => r.state.players.find((q) => q.id === id)!;
  assert.equal(after(loony.id).location, 'sentOff');
  assert.notEqual(after(line.id).location, 'sentOff');
  assert.equal(after(line.id).frog, undefined, 'the Frog is the player again');
  assert.ok(E.hasSkill(after(loony.id), 'secretWeapon'), 'restored with its skills');
});
