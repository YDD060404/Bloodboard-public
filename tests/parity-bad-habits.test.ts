/**
 * Bad Habits (Prayer 6): D3 random opposition players WITHOUT Loner gain Loner (2+).
 * Native defect: the prayer overwrote an existing Loner, so e.g. the Human Ogre's Loner (3+) became Loner (2+) — the opponent's prayer
 * IMPROVED him. Evidence: the engine's own rule for prayer-granted skills (addSkill never overwrites; Knuckle Dusters skips a
 * player who already has Mighty Blow) and FFB b53c682 bb2025 Prayer.java line 66 (enum description: "D3 random opponent
 * players available to play this game without Loner gain Loner (2+)"; the selection handler itself was not supplied).
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as E from '../src/engine/index';

function team(id: string, ogre: boolean, prayers = 0) {
  const d = E.newTeamDef('tournament', 'human', `human ${id}`, id);
  let n = 1;
  if (ogre) d.players.push(E.playerFromRoster(E.ROSTER_BY_ID.human, 'ogre', n, `${id}-${n++}`));
  while (d.players.length < 11) d.players.push(E.playerFromRoster(E.ROSTER_BY_ID.human, 'lineman', n, `${id}-${n++}`));
  if (prayers) d.inducements = { prayer: prayers };
  return d;
}
function pregame(seed: number) {
  const r = E.createMatch('tournament', team('a', false, 3), team('b', true), { rules: 'introductory' }, seed);
  assert.ok(r.ok, r.errors.join());
  let res = E.execute(r.state as E.GameState, { kind: 'pregame' });
  for (let g = 0; res.status === 'awaitingDecision' && g < 40; g++) res = E.decide(res.state, { requestId: res.decision!.id, optionId: res.decision!.options[0].id });
  return res.state;
}

test('Bad Habits never picks an opponent who already has Loner; it only adds Loner (2+) to players without it', () => {
  let rolled = 0;
  for (let seed = 1; seed <= 400 && rolled < 40; seed++) {
    const s = pregame(seed);
    if (!s.match?.prayers?.A.includes(6)) continue;
    rolled++;
    const ogre = s.players.find((q) => q.team === 'B' && q.position === 'Ogre')!;
    const printed = E.ROSTER_BY_ID.human.positions.find((p) => p.id === 'ogre')!.skills.filter((k) => k.id === 'loner');
    assert.deepEqual(ogre.skills.filter((k) => k.id === 'loner'), printed, `seed ${seed}: the Ogre keeps its printed Loner`);
    const gained = s.players.filter((q) => q.team === 'B' && q.id !== ogre.id && q.skills.some((k) => k.id === 'loner'));
    assert.ok(gained.length >= 1 && gained.length <= 3, `seed ${seed}: ${gained.length}`);
    for (const q of gained) assert.deepEqual(q.skills.filter((k) => k.id === 'loner'), [{ id: 'loner', value: 2 }]);
  }
  assert.ok(rolled >= 5, `Bad Habits was rolled in ${rolled} seeds`);
});
