// BP shares the room's seats, journal and mutation queue. Its draft revision is
// separate from the per-fixture board revision and its private preview is never sent.
import { randomUUID } from 'node:crypto';

const fail = (code, message, extra = {}) => ({ ok: false, code, message, ...extra });
const initialOpening = () => [1, 2, 3, 4, 5, 6, 7];
const ackLimit = 400;
const firstSide = room => (room.seedFn() & 1) ? 'B' : 'A';

export function supportsBP(room) {
  const E = room.E;
  return typeof E.newSeries === 'function' && typeof E.expireBPTurn === 'function' &&
    typeof E.bpTurnKey === 'function' && Number.isFinite(E.BP_TURN_SECONDS);
}

export function bpView(room, now = Date.now()) {
  const durable = room._txSnap;
  const bp = durable ? durable.bp : room.bp;
  if (!bp) return null;
  const boardRev = durable ? durable.rev : room.rev;
  const manual = durable ? durable.state : room.state;
  const progress = room.bpProgress?.fixture === bp.initial?.match?.matchId ? room.bpProgress?.state : null;
  const board = bp.board ?? (bp.series.phase === 'playing' ?
    (bp.mode === 'manual' ? manual : progress ?? bp.initial) : null);
  const visible = board ? room._publicState(board) : null;
  if (visible && bp.mode === 'balanced' && bp.series.phase === 'playing') visible.log = visible.log.slice(-40);
  return {
    rev: bp.rev, series: bp.series, deadline: bp.deadline, now, opening: bp.opening,
    ready: bp.ready, mode: bp.mode, board: visible, boardRev,
    boardSeq: board?.log.length ?? 0, ...(bp.error ? { error: bp.error } : {}),
  };
}

function broadcastBP(room, now) {
  room._later(() => {
    const bp = bpView(room, now);
    if (bp) room._broadcast({ type: 'bp', bp });
  });
}

function saveBP(room, next, now, { ack, privateOnly = false } = {}) {
  next.rev = privateOnly ? room.bp.rev : (room.bp?.rev ?? 0) + 1;
  room.bp = next;
  if (ack) {
    room.bpAcks.set(ack, next.rev);
    if (room.bpAcks.size > ackLimit) room.bpAcks.delete(room.bpAcks.keys().next().value);
  }
  room._write({ k: 'bp', bp: next, ack, at: new Date(now).toISOString() });
  if (!privateOnly) broadcastBP(room, now);
  return { ok: true, rev: next.rev };
}

/** Draft changes only copy the state edited by the engine. Boards are replaced, never mutated. */
const edit = bp => ({ ...bp, series: structuredClone(bp.series), opening: { ...bp.opening }, ready: { ...bp.ready } });

function updateClock(room, next, now, oldTurn = null) {
  const turn = room.E.bpTurnKey(next.series, room.E);
  if (!turn) next.deadline = null;
  else if (turn !== oldTurn || next.deadline === null) next.deadline = now + room.E.BP_TURN_SECONDS * 1000;
}

export function expireBP(room, now) {
  const active = room.bp;
  if (!active || active.deadline === null || now < active.deadline || active.series.phase !== 'draft') return false;
  const next = edit(active);
  const oldTurn = room.E.bpTurnKey(next.series, room.E);
  room.E.expireBPTurn(next.series, room.E, next.pending ?? undefined);
  next.pending = null;
  updateClock(room, next, now, oldTurn);
  saveBP(room, next, now);
  return true;
}

function beginFixture(room, bp) {
  const E = room.E;
  const teams = E.startRound(bp.series);
  const result = E.createMatch('tournament', teams.A, teams.B, {
    rules: 'full', play: 'exhibition', overtime: true, bpOpening: bp.opening, bpLonerSuppressors: bp.series.suppressors,
  }, room.seedFn() >>> 0);
  if (!result.ok || !result.state?.match) throw new Error(result.errors?.[0] ?? 'Could not start the BP match.');
  const state = result.state;
  state.match.matchId = randomUUID();
  state.title = 'All-Star BO3 · Game ' + bp.series.round;
  bp.initial = state;
  if (bp.mode === 'manual') {
    room._begin(state);
    room.acks.clear();
    room._finalHistory = null;
  }
}

export function applyBPAction(room, command, now = Date.now()) {
  if (!supportsBP(room)) return fail('bp_unavailable', 'This room uses a version without online All-Star BO3.');
  if (!command || typeof command !== 'object') return fail('bad_request', 'A BP command is required.');
  const seat = room.seatOf(command.token);
  if (seat !== 'A' && seat !== 'B') return fail(seat ? 'spectator' : 'unauthorized', seat ? 'Spectators cannot draft.' : 'Unknown seat token.');
  if (typeof command.commandId !== 'string' || !/^[A-Za-z0-9_-]{6,64}$/.test(command.commandId)) {
    return fail('bad_request', 'commandId must be 6-64 characters (letters, digits, - _).');
  }
  const ack = seat + ':' + command.commandId;
  const revision = room.bpAcks.get(ack);
  if (revision !== undefined) return { ok: true, rev: revision, duplicate: true };
  expireBP(room, now);
  const active = room.bp;
  if (command.baseRev !== (active?.rev ?? 0)) return fail('stale', 'This draft turn has changed. Resynchronise and try again.', { rev: active?.rev ?? 0 });
  const action = command.action;
  if (!action || typeof action.kind !== 'string') return fail('bad_request', 'An action is required.');
  const E = room.E;
  if (action.kind === 'create') {
    if (seat !== 'A') return fail('forbidden', 'Only Player 1 starts the series.');
    if (room.state || active) return fail('already_started', 'This room already has a match or series.');
    if (!room.seats.B) return fail('waiting_for_peer', 'Player 2 must join before the draft starts.');
    const next = {
      series: E.newSeries(firstSide(room)), deadline: null, pending: null,
      opening: { A: initialOpening(), B: initialOpening() }, ready: { A: false, B: false },
      mode: 'balanced', initial: null, board: null, error: null, completedAt: null,
    };
    updateClock(room, next, now);
    return saveBP(room, next, now, { ack });
  }
  if (!active) return fail('not_started', 'Start a series first.');
  const next = edit(active);
  const { series } = next;
  const step = E.currentStep(series);
  try {
    switch (action.kind) {
      case 'preview':
      case 'choose':
      case 'pass': {
        if (!step || step.team !== seat) return fail('not_your_turn', 'It is the other seat’s turn or the draft is closed.');
        if (action.kind === 'preview') {
          if (action.id !== null && typeof action.id !== 'string') return fail('bad_request', 'A card or null is required.');
          if (action.id !== null) {
            const why = E.choiceError(series, action.id);
            if (why) return fail('illegal', why);
          }
          next.pending = action.id;
          return saveBP(room, next, now, { ack, privateOnly: true });
        }
        if (action.kind === 'choose') {
          if (typeof action.id !== 'string') return fail('bad_request', 'A card is required.');
          E.choose(series, action.id);
        } else {
          if (step.kind === 'ban') E.skipBan(series);
          else E.passBench(series);
        }
        next.pending = null;
        updateClock(room, next, now, E.bpTurnKey(active.series, E));
        break;
      }
      case 'rerolls':
      case 'suppressors':
      case 'opening': {
        if (series.phase !== 'ready' || next.ready[seat]) return fail('illegal', 'Only an unready seat can change its line-up.');
        if (action.kind === 'rerolls') E.setRerolls(series, seat, action.count);
        else if (action.kind === 'suppressors') E.setSuppressors(series, seat, action.count);
        else {
          const nums = action.numbers;
          if (!Array.isArray(nums) || nums.length !== E.STARTERS || new Set(nums).size !== E.STARTERS ||
              !nums.every(n => Number.isInteger(n) && n >= 1 && n <= E.pickedCount(series, seat))) {
            return fail('illegal', 'Select seven distinct players from your roster.');
          }
          next.opening[seat] = [...nums];
        }
        break;
      }
      case 'mode':
        if (seat !== 'A') return fail('forbidden', 'Only Player 1 chooses how the match is played.');
        if (series.phase !== 'ready' || next.ready.A) return fail('illegal', 'Choose a match mode before Player 1 is ready.');
        if (action.mode !== 'balanced' && action.mode !== 'manual') return fail('bad_request', 'Choose Balanced or manual play.');
        if (next.mode !== action.mode) {
          next.mode = action.mode;
          next.ready.B = false;
        }
        break;
      case 'ready':
        if (series.phase === 'playing' && next.error && seat === 'A' && next.mode === 'balanced') {
          next.error = null; // retry the same fixture and dice without another debit
          break;
        }
        if (series.phase !== 'ready') return fail('illegal', 'The series is not ready to play this fixture.');
        next.ready[seat] = true;
        if (next.ready.A && next.ready.B) beginFixture(room, next);
        break;
      case 'next':
        if (seat !== 'A') return fail('forbidden', 'Only Player 1 starts the next draft.');
        E.beginNextRound(series, series.round === 2 ? firstSide(room) : undefined);
        next.initial = next.board = next.pending = next.error = null;
        next.opening = { A: initialOpening(), B: initialOpening() };
        next.ready = { A: false, B: false };
        updateClock(room, next, now);
        break;
      default:
        return fail('bad_request', 'Unknown BP action.');
    }
  } catch (error) {
    return fail('illegal', error.message);
  }
  return saveBP(room, next, now, { ack });
}

export function settleBP(room, board, now = Date.now()) {
  const active = room.bp;
  if (board.phase !== 'fullTime' || active?.series.phase !== 'playing' ||
      board.match?.matchId !== active.initial?.match?.matchId) return false;
  const result = board.match.result;
  if (!result?.winner) throw new Error('The BP fixture did not determine a winner.');
  const next = edit(active);
  room.E.finishRound(next.series, { winner: result.winner, score: result.score, shootout: result.penalties });
  next.board = board;
  next.initial = null;
  next.completedAt = next.series.phase === 'complete' ? now : null;
  saveBP(room, next, now);
  return true;
}

export function restoreBPRecord(room, record) {
  const next = record.bp;
  if (next.mode === 'manual' && next.initial?.match?.matchId &&
      room.bp?.initial?.match?.matchId !== next.initial.match.matchId) {
    room._begin(next.initial);
    room.acks.clear();
    room._finalHistory = null;
  }
  room.bp = next;
  if (record.ack) {
    room.bpAcks.set(record.ack, next.rev);
    if (room.bpAcks.size > ackLimit) room.bpAcks.delete(room.bpAcks.keys().next().value);
  }
}

// The controller runs after a durable mutation, never during a store write.
// Timer and worker callbacks join the same queue used by the room and its archive.
export function createBPService({ getRoom, mutate, blocked, runFixture, now }) {
  let timer, scheduled, job;
  function stopJob() {
    if (!job) return;
    const old = job;
    job = undefined;
    clearTimeout(old.retry);
    old.cancel?.();
  }
  function stop() {
    clearTimeout(timer);
    timer = scheduled = undefined;
    stopJob();
  }
  function sync() {
    const room = getRoom();
    const bp = room.bp;
    if (blocked() || !bp) return stop();
    if (bp.deadline !== null && scheduled?.deadline !== bp.deadline) {
      clearTimeout(timer);
      const stamp = scheduled = { room, deadline: bp.deadline };
      timer = setTimeout(() => {
        if (scheduled !== stamp) return;
        timer = scheduled = undefined;
        void mutate(async () => {
          if (getRoom() === room && !blocked()) {
            const saved = await room.tx(() => expireBP(room, now()));
            if (saved?.ok === false) {
              timer = setTimeout(sync, 500);
              timer.unref?.();
              return;
            }
          }
          sync();
        }).catch(() => {
          timer = setTimeout(sync, 500);
          timer.unref?.();
        });
      }, Math.max(0, bp.deadline - now()));
      timer.unref?.();
    } else if (bp.deadline === null && scheduled) {
      clearTimeout(timer);
      timer = scheduled = undefined;
    }

    const fixture = bp.series.phase === 'playing' && bp.mode === 'balanced' && !bp.error ? bp.initial?.match?.matchId : null;
    if (!fixture) return stopJob();
    if (job?.fixture === fixture && job.room === room) return;
    stopJob();
    const current = job = { fixture, room };
    const active = () => job === current && !blocked() && getRoom() === room && room.bp?.initial?.match?.matchId === fixture;
    const finish = (state, error) => {
      if (!active()) return;
      void mutate(async () => {
        if (!active()) return;
        const saved = await room.tx(() => {
          if (error) saveBP(room, { ...room.bp, error: 'Balanced could not complete this fixture. The host can retry.' }, now());
          else settleBP(room, state, now());
        });
        if (saved?.ok === false) {
          current.retry = setTimeout(() => finish(state, error), 1000);
          current.retry.unref?.();
        } else sync();
      }).catch(() => {
        if (active()) finish(null, true);
      });
    };
    try {
      current.cancel = runFixture({
        initial: bp.initial,
        onProgress(state) {
          if (!active()) return;
          room.bpProgress = { fixture, state };
          broadcastBP(room, now());
        },
        onResult: state => finish(state, false),
        onError: () => {
          if (active()) finish(null, true);
        },
      });
    } catch { finish(null, true); }
  }
  return { sync, stop };
}
