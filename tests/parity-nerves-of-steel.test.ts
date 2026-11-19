/**
 * Official p.132 limits Nerves of Steel to Pass and Catch. Older games preserve the FFB Interception extension.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { interceptMods, planAction, type PlayerActionInput } from '../src/engine/index';
import { c, p, Pos, runScripted } from './helpers';

/** A1 Thrower (10,7) with the ball passes to A2 (14,7); B1 Elf Catcher (12,8) is under the ruler, Marked by A3 at (12,9). */
function base(opts: { nos: boolean; distracted?: boolean; rain?: boolean }) {
  const b = new Pos({ b: 'elvenUnion' });
  const thr = b.add('A', 'human', 'thrower', c(10, 7), { id: 'A1' });
  b.add('A', 'human', 'catcher', c(14, 7), { id: 'A2' });
  b.add('A', 'human', 'lineman', c(12, 9), { id: 'A3' });
  b.add('B', 'elvenUnion', 'catcher', c(12, 8), { id: 'B1', ag: 2, skills: opts.nos ? [{ id: 'nervesOfSteel' }] : [], distracted: opts.distracted });
  b.give(thr);
  const s = b.start();
  if (opts.rain) s.weather = 'pouringRain';
  return s;
}
const pass: PlayerActionInput = { kind: 'playerAction', playerId: 'A1', action: 'pass', path: [], passTarget: c(14, 7) };
const labels = (m: { label: string; value: number }[]) => m.map((x) => `${x.label}:${x.value}`);

test('Nerves of Steel: a usable skill drops the Marked modifier from interceptMods (other modifiers kept)', () => {
  const s = base({ nos: true, rain: true });
  s.options.ffbParity = 3;
  assert.deepEqual(labels(interceptMods({ s } as never, p(s, 'B1'), true)), ['Accurate Pass:-3', 'Pouring Rain:-1']);
});

test('Nerves of Steel control: no skill keeps the Marked modifier', () => {
  const s = base({ nos: false, rain: true });
  assert.deepEqual(labels(interceptMods({ s } as never, p(s, 'B1'), true)), ['Accurate Pass:-3', 'Marked x1:-1', 'Pouring Rain:-1']);
});

test('Nerves of Steel control: an unusable skill (no Tackle Zone) keeps the Marked modifier', () => {
  const s = base({ nos: true, distracted: true });
  assert.deepEqual(labels(interceptMods({ s } as never, p(s, 'B1'), true)), ['Accurate Pass:-3', 'Marked x1:-1']);
});

test('Nerves of Steel: the match resolution uses it — AG2+ −3 accurate intercepts on a 5 while Marked', () => {
  const s = base({ nos: true });
  s.options.ffbParity = 3;
  assert.ok(planAction(s, pass).ok);
  const r = runScripted(s, pass, [5, 5], (req) => (req.type === 'interceptor' ? 'B1' : req.options[0].id));
  assert.equal(r.status, 'turnover', r.events.map((e) => e.text).join('\n'));
  assert.deepEqual(r.state.ball, { kind: 'held', playerId: 'B1' });
});

test('Nerves of Steel control: without the skill the same 5 fails (−4 total needs a 6)', () => {
  const s = base({ nos: false });
  const r = runScripted(s, pass, [5, 5, 6, 6, 6], (req) => (req.type === 'interceptor' ? 'B1' : req.options[0].id));
  assert.notDeepEqual(r.state.ball, { kind: 'held', playerId: 'B1' }, r.events.map((e) => e.text).join('\n'));
});

test('Nerves of Steel does not cancel marking on the Interception test in a new game', () => {
  const s = base({ nos: true });
  assert.deepEqual(labels(interceptMods({ s } as never, p(s, 'B1'), true)), ['Accurate Pass:-3', 'Marked x1:-1']);
  const result = runScripted(s, pass, [5, 5, 6, 6, 6], (req) => req.type === 'interceptor' ? 'B1' : req.options[0].id);
  assert.notDeepEqual(result.state.ball, { kind: 'held', playerId: 'B1' });
});
