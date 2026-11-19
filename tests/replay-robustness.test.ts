/**
 * Replay and history import read files from outside the engine. A corruption fuzz over histories and saves built from
 * the real match files found that a malformed log entry (not an object, decisions not a list, no input) threw out of
 * assessReplay / importHistories (TypeError, or SyntaxError from cloning `undefined`), and that a corrupted initial
 * state either threw or — when the corruption did not change any die (an unknown skill id, a non-integer PA) — was
 * graded "verified". Now: applyEntry refuses a malformed entry, verifyLog refuses an initial state validateState rejects.
 * Controls: the real files still replay; display-only fields stay outside the verified contract (documented).
 */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import * as E from '../src/engine/index';

const dir = 'tests/fixtures/real-matches/gamehistory';
const file = readdirSync(dir).filter((f) => f.endsWith('.json')).sort()[0];
const text = readFileSync(`${dir}/${file}`, 'utf8');
const clone = <T,>(x: T): T => JSON.parse(JSON.stringify(x));

function save(): E.SaveFile {
  const p = E.parseSaveFile(text);
  assert.ok(p.ok);
  return (p as { save: E.SaveFile }).save;
}

function assess(mutate: (s: any) => void): E.ReplayableMatch {
  const v = JSON.parse(text);
  mutate(v.state);
  const p = E.parseSaveFile(JSON.stringify(v));
  assert.ok(p.ok, 'the save itself still parses (the log entries are not part of validateState)');
  let r: E.ReplayableMatch | undefined;
  try {
    r = E.assessReplay((p as { save: E.SaveFile }).save.state, (p as { save: E.SaveFile }).save.meta?.initial as never);
  } catch (e) {
    assert.ok(false, `assessReplay threw: ${String(e)}`);
  }
  return r!;
}

test(`control: the real file ${file} replays`, () => {
  const s = save();
  assert.match(E.assessReplay(s.state, s.meta?.initial as never).assessment.grade, /^replayable/);
});

test('save replay: a malformed log entry is a reasoned non-replayable grade, not an exception', () => {
  const k = 3;
  for (const [mutate, why] of [
    [(s: any) => (s.log[k] = 'x'), /log entry is not an object/],
    [(s: any) => (s.log[k].decisions = { x: 40, y: 3 }), /recorded decisions are malformed/],
    [(s: any) => delete s.log[k].input, /recorded input is malformed/],
    [(s: any) => (s.log[k].input = { kind: 'foo' }), /Unknown input kind/],
    [(s: any) => (s.log[k].outcome = 'won'), /recorded outcome is malformed/],
  ] as const) {
    const r = assess(mutate);
    assert.equal(r.assessment.grade, 'position-only');
    assert.match(r.assessment.reason, why);
    assert.equal(r.assessment.firstMismatch, k);
  }
});

function history(): E.HistoryFile {
  const s = save();
  const h = E.toHistory(s.state, { source: 'game', initial: (s.meta?.initial as never) ?? null, createdAt: '2026-01-01T00:00:00Z' });
  assert.ok(h.ok, h.ok ? '' : h.error);
  return (h as { history: E.HistoryFile }).history;
}

function imported(h: unknown): E.BatchEntryReport {
  let r: ReturnType<typeof E.importHistories> | undefined;
  try {
    r = E.importHistories(JSON.stringify(h));
  } catch (e) {
    assert.ok(false, `importHistories threw: ${String(e)}`);
  }
  assert.ok(r!.ok);
  return (r as { reports: E.BatchEntryReport[] }).reports[0];
}

test('history import: malformed entries and an invalid initial state are refused with a reason', () => {
  const h = history();
  assert.match(imported(h).grade, /^verified/, 'control: the exported history verifies');
  const cases: [(x: any) => void, RegExp][] = [
    [(x) => (x.log[2].decisions = {}), /entry 3: the recorded decisions are malformed/],
    [(x) => delete x.log[2].input, /entry 3: the recorded input is malformed/],
    [(x) => (x.initial.turn = { x: 40, y: 3 }), /initial state is not valid/],
    [(x) => (x.initial.players[0].skills = true), /initial state is not valid/],
    // Not a die changes, yet the history is not what the engine could have written: refused, no longer "verified".
    [(x) => (x.initial.players[0].skills = [...x.initial.players[0].skills, { id: 'notASkill' }]), /initial state is not valid.*unknown skill/],
    [(x) => (x.initial.players[0].pa = 'x'), /initial state is not valid.*pa must be/],
  ];
  for (const [mutate, why] of cases) {
    const x = clone(h);
    mutate(x);
    const r = imported(x);
    assert.equal(r.grade, 'refused', JSON.stringify(r));
    assert.match(r.reason, why);
  }
});

test('documented limit: display-only fields of an entry (title, plan, labels) are not part of verification', () => {
  const x = clone(history()) as any;
  x.log[2].title = 'edited title';
  x.log[2].plan = undefined;
  assert.match(imported(x).grade, /^verified/, 'verification covers inputs, decisions, dice, events, outcomes and the result');
});
