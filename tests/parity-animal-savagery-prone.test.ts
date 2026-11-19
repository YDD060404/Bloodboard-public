import assert from 'node:assert/strict';
import { test } from 'node:test';
import { c, p, Pos, runScripted } from './helpers';

test('a prone Animal Savagery player can stand up after lashing out under the May FAQ', () => {
  for (const revision of [4, 3]) {
    const b = new Pos();
    b.s.options.ffbParity = revision;
    b.add('A', 'skaven', 'ratOgre', c(10, 7), { id: 'rat', stance: 'prone' });
    b.add('A', 'orc', 'lineman', c(10, 8), { id: 'mate' });
    b.add('B', 'orc', 'lineman', c(14, 7));
    b.ball(c(2, 2));
    const result = runScripted(b.start(), {
      kind: 'playerAction', action: 'move', playerId: 'rat', path: [{ kind: 'step', to: c(11, 7) }],
    }, [3, 2, 2], ['mate']);
    assert.notEqual(result.status, 'illegal', result.error);
    assert.equal(p(result.state, 'mate').stance, 'prone');
    assert.equal(result.state.turn.active, 'A');
    assert.equal(p(result.state, 'rat').stance, revision === 4 ? 'standing' : 'prone');
    assert.deepEqual(p(result.state, 'rat').pos, revision === 4 ? c(11, 7) : c(10, 7));
  }
});
