import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as Engine from '../src/engine/index';
import { bindEngine, decideAction, nextMove } from '../src/ai/index';
import { c, p, Pos, runScripted } from './helpers';

bindEngine(Engine);

for (const [roster, position, special] of [['darkElf', 'assassin', 'stab'], ['goblin', 'loony', 'chainsaw']] as const) {
  test(`Balanced uses ${special} against the adjacent Wardancer carrying the ball`, () => {
    const b = new Pos({ sevens: true });
    b.add('A', roster, position, c(8, 5), { id: 'attacker' });
    const carrier = b.add('B', 'woodElf', 'wardancer', c(9, 5), { id: 'carrier' });
    b.add('B', 'woodElf', 'lineman', c(9, 6), { id: 'support' });
    const s = b.give(carrier).start();
    const d = decideAction(s, 'A', { style: 'balanced' });
    assert.deepEqual(Engine.validateInput(s, d.input), []);
    assert.ok(d.input.kind === 'playerAction' && d.input.special === special, d.reason);
    assert.equal(d.input.kind === 'playerAction' && d.input.specialTarget, carrier.id);
    const faces = special === 'chainsaw' ? [3, 6, 6, 4, 4, 1] : [6, 6, 4, 4, 1];
    const result = runScripted(s, d.input, faces, req => req.options[0].id);
    assert.equal(result.status, 'completed');
    assert.equal(p(result.state, carrier.id).location, 'ko');
    assert.notDeepEqual(result.state.ball, s.ball);
  });
}

test('Balanced can move to apply Hypnotic Gaze to a marker after the team has spent its Blitz', () => {
  const b = new Pos({ sevens: true });
  b.add('A', 'vampire', 'runner', c(6, 5), { id: 'vamp' });
  const ball = b.add('A', 'human', 'thrower', c(9, 5), { id: 'ball' });
  b.add('B', 'orc', 'blitzer', c(9, 6), { id: 'marker' });
  const s = b.give(ball).start();
  s.turn.used.blitz = true;
  const d = decideAction(s, 'A', { style: 'balanced' });
  const gaze = d.candidates.find(q => q.input.kind === 'playerAction' && q.input.special === 'hypnoticGaze' && q.input.specialTarget === 'marker' && q.input.path?.length);
  assert.ok(gaze && !gaze.error && Number.isFinite(gaze.gain), 'missing evaluated Gaze route to the marker');
  assert.deepEqual(Engine.validateInput(s, gaze!.input), []);
});

test('Balanced evaluates bombs against a distant cluster and respects an already spent Throw Bomb', () => {
  const b = new Pos({ sevens: true });
  b.add('A', 'goblin', 'bomma', c(17, 5), { id: 'bomma' });
  const carrier = b.add('B', 'human', 'thrower', c(6, 5), { id: 'carrier' });
  for (const pos of [c(6, 6), c(7, 5), c(7, 6), c(6, 4)]) b.add('B', 'human', 'lineman', pos);
  const s = b.give(carrier).start();
  s.turn.used.blitz = true;
  const d = decideAction(s, 'A', { style: 'balanced' });
  const bombs = d.candidates.filter(q => q.input.kind === 'playerAction' && q.input.special === 'bombardier' && Number.isFinite(q.gain) && !q.error);
  assert.ok(d.input.kind === 'playerAction' && d.input.special === 'bombardier', d.reason);
  assert.ok(bombs.length, 'missing evaluated throw against enemy cluster');
  for (const bomb of bombs) assert.deepEqual(Engine.validateInput(s, bomb.input), []);
  s.turn.used.bomb = true;
  const after = decideAction(s, 'A', { style: 'balanced' });
  assert.ok(after.candidates.every(q => q.input.kind !== 'playerAction' || q.input.special !== 'bombardier'));
});

test('Balanced keeps the bomb away from its own carrier and adjacent teammates', () => {
  const b = new Pos({ sevens: true });
  b.add('A', 'goblin', 'bomma', c(8, 5), { id: 'bomma' });
  const carrier = b.add('A', 'human', 'thrower', c(12, 5), { id: 'carrier' });
  b.add('A', 'human', 'lineman', c(12, 6), { id: 'guard' });
  b.add('B', 'human', 'lineman', c(13, 5), { id: 'marker' });
  const s = b.give(carrier).start();
  for (const q of s.players) if (q.team === 'A' && q.id !== 'bomma') q.activated = true;
  s.turn.used.blitz = true;
  const d = decideAction(s, 'A', { style: 'balanced' });
  assert.deepEqual(Engine.validateInput(s, d.input), []);
  if (d.input.kind === 'playerAction' && d.input.special === 'bombardier') {
    const target = d.input.bombTarget;
    assert.ok(target);
    assert.ok(Math.max(Math.abs(target!.x - 12), Math.abs(target!.y - 5)) > 1, d.reason);
  }
});

test('Balanced takes a Ball & Chain step towards opponents with the edge of the pitch behind it', () => {
  const b = new Pos({ sevens: true });
  b.add('A', 'goblin', 'fanatic', c(0, 5), { id: 'fanatic' });
  const carrier = b.add('B', 'human', 'thrower', c(1, 5), { id: 'carrier' });
  b.add('B', 'human', 'lineman', c(1, 4), { id: 'guard1' });
  b.add('B', 'human', 'lineman', c(1, 6), { id: 'guard2' });
  const s = b.give(carrier).start();
  const d = decideAction(s, 'A', { style: 'balanced' });
  assert.deepEqual(Engine.validateInput(s, d.input), []);
  assert.ok(d.input.kind === 'playerAction' && d.input.special === 'ballAndChain' && d.input.facing === 'x+', d.reason);
});

test('Balanced can use Stab as the Block part of a moving Blitz, then respects the spent Blitz', () => {
  const b = new Pos({ sevens: true });
  b.add('A', 'darkElf', 'assassin', c(6, 5), { id: 'assassin' });
  const carrier = b.add('B', 'woodElf', 'wardancer', c(10, 5), { id: 'carrier' });
  b.add('B', 'woodElf', 'lineman', c(10, 6), { id: 'support' });
  const s = b.give(carrier).start();
  const d = decideAction(s, 'A', { style: 'balanced' });
  assert.deepEqual(Engine.validateInput(s, d.input), []);
  assert.ok(d.input.kind === 'playerAction' && d.input.action === 'blitz' && d.input.special === 'stab' && d.input.specialTarget === carrier.id && d.input.path?.length, d.reason);
  s.turn.used.blitz = true;
  const after = decideAction(s, 'A', { style: 'balanced' });
  assert.ok(after.candidates.every(q => q.input.kind !== 'playerAction' || q.input.special !== 'stab'));
});

test('Balanced evaluates Chomp and its victim cannot walk away on a successful roll', () => {
  const b = new Pos({ sevens: true });
  b.add('A', 'human', 'lineman', c(8, 5), { id: 'biter', extraSkills: [{ id: 'monstrousMouth' }] });
  const carrier = b.add('B', 'woodElf', 'wardancer', c(9, 5), { id: 'carrier' });
  const s = b.give(carrier).start();
  const d = decideAction(s, 'A', { style: 'balanced' });
  const chomp = d.candidates.find(q => q.input.kind === 'playerAction' && q.input.special === 'monstrousMouth' && q.input.specialTarget === carrier.id);
  assert.ok(chomp && Number.isFinite(chomp.gain) && !chomp.error);
  const result = runScripted(s, chomp!.input, [6]);
  assert.equal(p(result.state, carrier.id).chompedBy, 'biter');
  const next = Engine.cloneState(result.state);
  next.turn.active = 'B';
  next.turn.activation = null;
  assert.match(Engine.validateInput(next, { kind: 'playerAction', playerId: carrier.id, action: 'move', path: [{ kind: 'step', to: c(10, 5) }] }).join(), /Chomped/);
});

test('Balanced takes the best last-turn equalising Kick Team-mate and can end the turn if the kick was spent', () => {
  function roster(id: string, positions: string[]) {
    const team = Engine.newTeamDef('tournament', id, id, id, 'sevens');
    const list = Engine.ROSTER_BY_ID[id];
    team.league = list.leagues[0];
    team.players = positions.map((pos, i) => Engine.playerFromRoster(list, pos, i + 1, id + (i + 1)));
    Engine.setVeteran(team, team.players.find(q => q.keywords.includes('Lineman'))!.id);
    return team;
  }
  const ogres = roster('ogre', ['runtPunter', ...Array(6).fill('gnoblar')]);
  const humans = roster('human', Array(7).fill('lineman'));
  const match = Engine.createMatch('tournament', ogres, humans, { rules: 'full' }, 11);
  assert.ok(match.ok, match.errors.join());
  const s = match.state!;
  s.phase = 'play';
  s.match!.half = 2;
  s.match!.drive = 4;
  s.match!.kicking = 'B';
  s.turn.half = 2;
  s.turn.active = 'A';
  s.turn.used.blitz = true;
  s.teams.A.turn = s.teams.B.turn = 6;
  s.teams.B.score = 1;
  // The carrier has already acted. Three markers surround the Gnoblar. All other Ogres are KO'd.
  const places: Record<string, Engine.Coord> = { A1: c(15, 5), A2: c(15, 6), B1: c(2, 2), B2: c(14, 7), B3: c(15, 7), B4: c(16, 7) };
  for (const q of s.players) {
    q.pos = places[q.id] ?? null;
    q.location = q.pos ? 'pitch' : 'ko';
    q.activated = q.id === 'A2';
  }
  s.ball = { kind: 'held', playerId: 'A2' };

  const shot = nextMove(s, 'A', 'balanced');
  if (shot?.type !== 'action') throw new Error('Expected an on-pitch action');
  assert.deepEqual(Engine.validateInput(s, shot.input), []);
  assert.ok(shot.input.kind === 'playerAction' && shot.input.special === 'kickTeamMate', shot.why);
  const chances = shot.decision.candidates.map(q => q.pTouchdown ?? 0);
  const best = Math.max(...chances);
  assert.ok(best > 0);
  assert.equal(shot.decision.chosen?.pTouchdown, best);

  s.turn.used.ktm = true;
  const spent = nextMove(s, 'A', 'balanced');
  if (spent?.type !== 'action') throw new Error('Expected an on-pitch action');
  assert.ok(spent.decision.candidates.every(q => !q.pTouchdown));
  assert.deepEqual(spent.input, { kind: 'endTurn' });
});
