/**
 * Contract (FFB b53c682 follow-up 7): no Wizard / Throw a Rock window during a Drive's set-up and kick-off, and the window
 * opened by a voluntary End Turn.
 *  - StepInitKickoff (68-73) and StepSetup (103-106) insert BEFORE_SETUP inducement phases; StepEndKickoff inserts
 *    AFTER_KICKOFF_TO_OPPONENT. StepInitInducement.findUseableInducements (157-171) offers SPELL / THROW_ROCK only in
 *    END_OF_OWN_TURN / END_OF_OPPONENT_TURN (START_OF_OWN_TURN: weather only) — so none of those phases offers them.
 *  - CLIENT_END_TURN (StepInitSelecting 331-339, 487-492) → GOTO END_SELECTING → StepEndSelecting (246-251) →
 *    EndPlayerAction(endTurn) → END_FEEDING → the END_OF_* phases (StepEndFeeding 97-112). [StepInitFeeding's relay of
 *    END_TURN to StepEndFeeding was not supplied.]
 * Native: the pre-play phases (pregame / driveSetup / kickoff) and the first Turn of a Drive are closed; an End Turn opens
 * the gap for both teams. Native-only evidence; not historical-replay parity.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as E from '../src/engine/index';
import { throwARockReason } from '../src/engine/prayers';
import { c } from './helpers';

function team(id: string, r: string, ind?: Record<string, number>) {
  const d = E.newTeamDef('tournament', r, `${r} ${id}`, id);
  for (let n = 1; n <= 11; n++) d.players.push(E.playerFromRoster(E.ROSTER_BY_ID[r], 'lineman', n, `${id}-${n}`));
  if (ind) d.inducements = ind;
  return d;
}
function run(s: E.GameState, input: E.ActionInput) {
  let res = E.execute(s, input);
  for (let g = 0; res.status === 'awaitingDecision' && g < 80; g++) res = E.decide(res.state, { requestId: res.decision!.id, optionId: res.decision!.options[0].id });
  assert.notEqual(res.status, 'illegal', `${input.kind}: ${res.error}`);
  return res.state;
}
const closed = (s: E.GameState, where: string) => {
  for (const t of ['A', 'B'] as const) {
    assert.notEqual(E.wizardReason(s, t), null, `Wizard ${t} ${where}`);
    assert.notEqual(throwARockReason(s, t), null, `Rock ${t} ${where}`);
  }
};

test('Drive set-up and kick-off (BEFORE_SETUP / AFTER_KICKOFF phases): no Wizard and no Throw a Rock; first Turn closed; End Turn opens both', () => {
  const r = E.createMatch('tournament', team('h', 'human', { wizard: 1 }), team('o', 'orc', { wizard: 1 }), { rules: 'introductory' }, 7);
  assert.ok(r.ok, r.errors.join());
  let s = r.state as E.GameState;
  const seen = new Set<string>();
  for (let i = 0; i < 40 && s.phase !== 'play'; i++) {
    s.match!.prayers = { A: [14], B: [14] };
    seen.add(s.phase);
    closed(s, s.phase);
    const m = s.match!;
    let input: E.ActionInput;
    if (s.phase === 'pregame') input = { kind: 'pregame' };
    else if (s.phase === 'driveSetup') {
      const t = (m.setupDone[m.kicking as 'A' | 'B'] ? (m.kicking === 'A' ? 'B' : 'A') : m.kicking) as 'A' | 'B';
      input = { kind: 'setupTeam', team: t, positions: E.defaultFormation(s, t) };
    } else {
      const k = m.kicking as 'A' | 'B';
      const kicker = s.players.find((q) => q.team === k && q.location === 'pitch' && q.pos && q.pos.x !== (k === 'A' ? 12 : 13))!;
      input = { kind: 'kickoff', kicker: kicker.id, target: c(k === 'A' ? 20 : 5, 7) };
    }
    s = run(s, input);
  }
  assert.ok(seen.has('driveSetup') && seen.has('kickoff'), [...seen].join());
  assert.equal(s.phase, 'play');
  s.match!.prayers = { A: [14], B: [14] };
  closed(s, 'first Turn of the Drive');
  const ended = s.turn.active;
  s = run(s, { kind: 'endTurn' });
  assert.equal(s.turn.betweenTurns, true);
  for (const t of ['A', 'B'] as const) {
    assert.equal(E.wizardReason(s, t), null, `Wizard ${t} after End Turn (${ended} ended)`);
    assert.equal(throwARockReason(s, t), null, `Rock ${t} after End Turn`);
  }
});
