/**
 * Parity: Plague Ridden (p.133 / FFB) — the recruitment is capped by the TEAM's shared raised-dead count (once per
 * game for the team), not only per Plague Ridden player. Scope: the main recruitment path of a Nurgle Rotter Lineman
 * during a match and the optional permanent League hire after full time.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyMatchSpp, createMatch, decide, defaultFormation, execute, newTeamDef, plagueHireOffer, playerFromRoster, ROSTER_BY_ID, ScriptedDice, type ActionInput, type GameState, type MatchKind, type TeamDef, type TeamId } from '../src/engine/index';
import { c } from './helpers';

function team(id: string, kind: MatchKind, rosterId: string, comp: Array<[string, number]>): TeamDef {
  const t = newTeamDef(kind, rosterId, `${rosterId} ${id}`, id);
  let n = 1;
  for (const [pos, k] of comp) for (let i = 0; i < k; i++) t.players.push(playerFromRoster(ROSTER_BY_ID[rosterId], pos, n, `${id}-${n++}`));
  t.rerolls = 2;
  return t;
}
function first(s: GameState, input: ActionInput) {
  let res = execute(s, input);
  let g = 0;
  while (res.status === 'awaitingDecision' && res.decision && g++ < 80) res = decide(res.state, { requestId: res.decision.id, optionId: res.decision.options[0].id });
  return res;
}
/** A league match Nurgle (A) v Human (B), advanced to the first Turn in play. */
function inPlay(): GameState {
  const r = createMatch('league', team('nu', 'league', 'nurgle', [['rotter', 11]]), team('hum', 'league', 'human', [['lineman', 11]]), { rules: 'introductory' }, 7);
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
    s = first(s, input).state;
  }
  assert.equal(s.phase, 'play');
  return s;
}
/** Two Rotters (R1 at (6,3), R2 at (6,10)) each next to a Human Lineman (H1 (7,3), H2 (7,10)); everyone else off the pitch. */
function arena() {
  const s = structuredClone(inPlay());
  const nu = s.players.filter((q) => q.team === 'A');
  const hu = s.players.filter((q) => q.team === 'B');
  for (const q of s.players) (q.location = 'reserves'), (q.pos = null), (q.activated = false), (q.stance = 'standing');
  const put = (q: (typeof nu)[number], x: number, y: number, id: string) => ((q.location = 'pitch'), (q.pos = { x, y }), (q.id = id));
  put(nu[0], 6, 3, 'R1');
  put(nu[1], 6, 10, 'R2');
  put(hu[0], 7, 3, 'H1');
  put(hu[1], 7, 10, 'H2');
  s.ball = { kind: 'ground', pos: { x: 20, y: 7 } };
  s.turn.active = 'A';
  s.turn.activation = undefined as never;
  return s;
}
/** Block, POW; armour 6+6; injury 6+6; Casualty D16 16 = Dead; keep any Apothecary. */
function killBlock(s: GameState, by: string, target: string, plague: 'yes' | 'no', asked: string[]) {
  const dice = [6, 6, 6, 6, 6, 16, 16];
  let res = execute(s, { kind: 'playerAction', playerId: by, action: 'block', path: [], blockTarget: target }, undefined, () => new ScriptedDice(dice));
  let g = 0;
  while (res.status === 'awaitingDecision' && g++ < 20) {
    const req = res.decision!;
    asked.push(req.type);
    const opt = req.type === 'plagueRidden' ? plague : req.type === 'apothecary' ? (req.options.find((o) => o.id === 'keep')?.id ?? req.options[req.options.length - 1].id) : req.type === 'followUp' ? 'no' : req.options[0].id;
    res = decide(res.state, { requestId: req.id, optionId: opt }, () => new ScriptedDice(dice));
  }
  assert.notEqual(res.status, 'illegal', res.error);
  assert.match(res.events.map((e) => e.text).join('\n'), /Dead/);
  return res.state;
}
const nurgleCount = (s: GameState) => s.players.filter((q) => q.team === 'A').length;

test('Plague Ridden: after R1 recruits, a second eligible Rotter R2 on the same team cannot recruit again', () => {
  const s0 = arena();
  const n0 = nurgleCount(s0);
  const asked: string[] = [];
  const s1 = killBlock(s0, 'R1', 'H1', 'yes', asked);
  assert.ok(asked.includes('plagueRidden'));
  assert.equal(nurgleCount(s1), n0 + 1);
  asked.length = 0;
  const s2 = killBlock(s1, 'R2', 'H2', 'yes', asked);
  assert.ok(!asked.includes('plagueRidden'), `asked ${asked.join(',')}`);
  assert.equal(nurgleCount(s2), n0 + 1, 'no second recruit for the team');
});

test('Plague Ridden control: R2 alone (no prior team recruitment) is offered and recruits', () => {
  const s0 = arena();
  const asked: string[] = [];
  const s1 = killBlock(s0, 'R2', 'H2', 'yes', asked);
  assert.ok(asked.includes('plagueRidden'));
  assert.equal(nurgleCount(s1), nurgleCount(s0) + 1);
});

test('Plague Ridden control: declining does not consume the team cap — R2 may still recruit', () => {
  const s0 = arena();
  const asked: string[] = [];
  const s1 = killBlock(s0, 'R1', 'H1', 'no', asked);
  assert.ok(asked.includes('plagueRidden'));
  assert.equal(nurgleCount(s1), nurgleCount(s0));
  asked.length = 0;
  const s2 = killBlock(s1, 'R2', 'H2', 'yes', asked);
  assert.ok(asked.includes('plagueRidden'));
  assert.equal(nurgleCount(s2), nurgleCount(s0) + 1);
});

test('Plague Ridden League hire is optional, charges the hiring fee and retains earned SPP', () => {
  const setup = arena();
  setup.options.ffbParity = 4;
  const s = killBlock(setup, 'R1', 'H1', 'yes', []);
  s.phase = 'fullTime';
  const recruit = s.players.find((p) => p.plagueRecruit === 'rotter');
  if (!recruit || !s.match) throw new Error('No League Plague Ridden recruit');
  s.match.spp = { ...s.match.spp, [recruit.id]: { touchdown: 1 } };
  const saved = team('nu', 'league', 'nurgle', [['rotter', 11]]);
  saved.treasury = 50_000;
  assert.equal(plagueHireOffer(saved, s, 'A')?.position.cost, 40_000);

  const decline = applyMatchSpp(saved, s, 'A').team;
  assert.equal(decline.players.length, 11);
  assert.equal(decline.treasury, 50_000);

  const result = applyMatchSpp(saved, s, 'A', { hirePlague: true });
  assert.equal(result.team.players.length, 12);
  assert.equal(result.team.treasury, 10_000);
  assert.equal(result.team.players[11].positionId, 'rotter');
  assert.equal(result.team.players[11].spp, 2, 'Brawlin’ Brutes touchdown value is retained');
  assert.equal(saved.players.length, 11);
  assert.equal(saved.treasury, 50_000);
  assert.throws(() => applyMatchSpp(result.team, s, 'A', { hirePlague: true }), /already been added/);
  assert.throws(() => applyMatchSpp({ ...saved, treasury: 39_999 }, s, 'A', { hirePlague: true }), /Treasury/);
  assert.throws(() => applyMatchSpp({ ...team('nu', 'league', 'nurgle', [['rotter', 16]]), treasury: 50_000 }, s, 'A', { hirePlague: true }), /Draft List is full/);
  s.options.ffbParity = 3;
  assert.equal(plagueHireOffer(saved, s, 'A'), undefined);
});
