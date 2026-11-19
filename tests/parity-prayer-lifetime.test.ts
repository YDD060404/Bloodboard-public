/**
 * Prayers to Nuffle lifetime.
 * SOURCE FACT (FFB b53c682 ffb-common/.../inducement/bb2025/Prayer.java lines 107-118; Prayers.java lines 8-23, supplied
 * excerpts): IDs 9-14 map to MOLES_UNDER_THE_PITCH, PERFECT_PASSING, DAZZLING_CATCHING, FAN_INTERACTION, FOULING_FRENZY and
 * THROW_A_ROCK, each declared InducementDuration.UNTIL_END_OF_GAME; IDs 1-16 map to the same names as native PRAYERS.
 * NATIVE: every Prayer stays in match.prayers for the whole game (prayers.ts) — this matches the declared duration of 9-14.
 * FOLLOW-UP (Prayer.java 19-104, 120-122; StepEndTurn 488-513, 875-907; InducementDuration 8-12): prayers 1-8, 15 and 16 are
 * also UNTIL_END_OF_GAME, so all 16 are. StepEndTurn deactivates prayers whose duration is UNTIL_END_OF_TURN /
 * UNTIL_END_OF_OPPONENTS_TURN (every turn end), UNTIL_END_OF_DRIVE (new half or touchdown) and UNTIL_END_OF_HALF (new half);
 * no UNTIL_END_OF_GAME deactivation appears there, and overtime (half 3) starts without one. Throw a Rock is also removed
 * when used (StepThrowARock 101).
 * NOT ESTABLISHED: other deactivation call sites outside the excerpts, and whether any historical game was recorded with
 * this source build. Native has no overtime.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMatch, decide, defaultFormation, execute, newTeamDef, playerFromRoster, ROSTER_BY_ID, type ActionInput, type GameState, type TeamDef, type TeamId } from '../src/engine/index';
import { c } from './helpers';
import { PRAYERS } from '../src/engine/prayers';

function team(id: string, rosterId: string, prayers: number): TeamDef {
  const t = newTeamDef('tournament', rosterId, `${rosterId} ${id}`, id);
  for (let n = 1; n <= 11; n++) t.players.push(playerFromRoster(ROSTER_BY_ID[rosterId], 'lineman', n, `${id}-${n}`));
  t.rerolls = 0;
  if (prayers) t.inducements = { prayer: prayers };
  return t;
}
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
    const kicker = s.players.find((q) => q.team === k && q.location === 'pitch' && q.pos && q.pos.x !== (k === 'A' ? 12 : 13))!;
    input = { kind: 'kickoff', kicker: kicker.id, target: c(k === 'A' ? 20 : 5, 7) };
  } else if (s.phase === 'play') input = { kind: 'endTurn' };
  else input = { kind: 'nextDrive' };
  return first(s, input);
}
const snapshot = (s: GameState) => s.players.map((p) => ({ id: p.id, ma: p.ma, av: p.av, skills: p.skills.filter((k) => !k.until).map((k) => `${k.id}${k.value ?? ''}`).sort().join(',') }));

for (const seed of [3, 8, 19]) {
  test(`Prayers (native whole-game contract), seed ${seed}: match.prayers and granted effects persist into the second half`, () => {
    const r = createMatch('tournament', team('h', 'human', 3), team('o', 'orc', 2), { rules: 'introductory' }, seed);
    assert.ok(r.ok, r.errors.join());
    let s = r.state as GameState;
    for (let i = 0; i < 40 && s.phase !== 'play'; i++) s = step(s);
    const prayers = structuredClone(s.match!.prayers);
    assert.equal(prayers!.A.length, 3);
    assert.equal(prayers!.B.length, 2);
    const before = snapshot(s);
    for (let i = 0; i < 300 && s.match!.half === 1 && s.phase !== 'fullTime'; i++) s = step(s);
    for (let i = 0; i < 40 && s.phase !== 'play'; i++) s = step(s);
    assert.equal(s.match!.half, 2);
    assert.deepEqual(s.match!.prayers, prayers, 'match.prayers unchanged');
    // Players still in the game (not Casualties) keep every prayer-granted skill and MA/AV change.
    const now = new Map(snapshot(s).map((x) => [x.id, x]));
    for (const b of before) {
      const p = s.players.find((q) => q.id === b.id)!;
      if (p.location === 'cas' || p.location === 'sentOff') continue;
      assert.deepEqual(now.get(b.id), b, `${b.id} keeps its game-long prayer effects`);
    }
  });
}

/** FFB b53c682 bb2025 Prayers.java lines 8-23 (supplied excerpt) — ID → enum constant. */
const FFB_BB2025_PRAYERS: Record<number, string> = {
  1: 'TREACHEROUS_TRAPDOOR', 2: 'FRIENDS_WITH_THE_REF', 3: 'STILETTO', 4: 'IRON_MAN', 5: 'KNUCKLE_DUSTERS', 6: 'BAD_HABITS',
  7: 'GREASY_CLEATS', 8: 'BLESSING_OF_NUFFLE', 9: 'MOLES_UNDER_THE_PITCH', 10: 'PERFECT_PASSING', 11: 'DAZZLING_CATCHING',
  12: 'FAN_INTERACTION', 13: 'FOULING_FRENZY', 14: 'THROW_A_ROCK', 15: 'UNDER_SCRUTINY', 16: 'INTENSIVE_TRAINING',
};
/** Prayer.java lines 19-122 (both excerpts): every prayer 1-16 is declared InducementDuration.UNTIL_END_OF_GAME. */
const FFB_UNTIL_END_OF_GAME = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16];

test('Prayers: native IDs 1-16 correspond to the FFB bb2025 Prayers map (by name)', () => {
  const norm = (n: string) => n.toUpperCase().replace(/[^A-Z]+/g, '_');
  for (let id = 1; id <= 16; id++) assert.equal(norm(PRAYERS[id].name), FFB_BB2025_PRAYERS[id], `prayer ${id}`);
});

test('Prayers 1-16: FFB declares UNTIL_END_OF_GAME for all; native keeps all for the whole game (contract, not the full FFB chain)', () => {
  // Native lifetime is structural: effects read match.prayers (hasPrayer) or were applied to players in the pre-game, and
  // nothing native clears them; the seeded matches above show them unchanged into the second half.
  assert.deepEqual(FFB_UNTIL_END_OF_GAME, Object.keys(PRAYERS).map(Number).sort((a, b) => a - b));
});
