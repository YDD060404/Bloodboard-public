import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyMatchSpp, createMatch, newTeamDef, playerFromRoster, ROSTER_BY_ID } from '../src/engine/index';
import { c, p, runScripted } from './helpers';

function leagueTeam(roster: 'orc' | 'human', positions: string[]) {
  const team = newTeamDef('league', roster, roster, roster);
  team.players = positions.map((position, index) => playerFromRoster(ROSTER_BY_ID[roster], position, index + 1, `${roster}-${index + 1}`));
  team.rerolls = 0;
  return team;
}

test('Always Hungry removes the eaten player from the saved League roster when the result is applied', () => {
  const orcs = leagueTeam('orc', ['troll', 'goblin', ...Array<string>(9).fill('lineman')]);
  const humans = leagueTeam('human', Array<string>(11).fill('lineman'));
  const match = createMatch('league', orcs, humans, { rules: 'introductory' }, 20);
  if (!match.state) throw new Error(match.errors.join());
  const state = match.state;
  const troll = state.players.find((player) => player.defId === 'orc-1')!;
  const goblin = state.players.find((player) => player.defId === 'orc-2')!;
  troll.location = goblin.location = 'pitch';
  troll.pos = c(8, 7);
  goblin.pos = c(9, 7);
  state.phase = 'play';
  state.ball = { kind: 'ground', pos: c(13, 7) };
  state.options.ffbParity = 4;
  const result = runScripted(state, {
    kind: 'playerAction', action: 'ttm', playerId: troll.id, path: [], thrownPlayerId: goblin.id, throwTarget: c(10, 7),
  }, [6, 1, 1]);
  assert.equal(p(result.state, goblin.id).casualtyResult, 'Eaten', result.error);
  result.state.phase = 'fullTime';

  const updated = applyMatchSpp(orcs, result.state, 'A').team;
  assert.deepEqual(updated.players.map((player) => player.id), orcs.players.map((player) => player.id).filter((id) => id !== goblin.defId));
  assert.equal(orcs.players.length, 11);
  assert.throws(() => applyMatchSpp(updated, result.state, 'A'), /already been added/);
  assert.equal(applyMatchSpp(humans, result.state, 'B').team.players.length, humans.players.length);

  result.state.options.ffbParity = 3;
  assert.equal(applyMatchSpp(orcs, result.state, 'A').team.players.length, 11);
});
