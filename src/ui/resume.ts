import { capturePosition, type App, type MatchResumeState } from './app';
import { resetClockSample } from './clock';
import { interruptComputer } from './computer';
import { E, type GameState, type SaveFile } from './engine-global';
import { backgroundJobsAvailable, eligibleBackgroundCoach, prepareBackgroundJob, readBackgroundJob, replayBackgroundJob, startBackgroundJob, supportsBackgroundMatch, type BackgroundJob } from './solo-background';

const PREFIX = 'bloodboard.match-resume.v1';
const TAB = `${PREFIX}.tab`;
const LAST = `${PREFIX}.last`;

interface LocalMatch {
  position: SaveFile;
  saveFile: string | null;
  ui?: MatchResumeState;
  backgroundJob?: BackgroundJob;
  attemptedTurn?: string;
}

interface Checkpoint {
  version: 1;
  revision: number;
  match: LocalMatch | null;
}

const store = (kind: 'localStorage' | 'sessionStorage') => {
  try { return window[kind]; } catch { return null; }
};
function read(storage: Storage | null, key: string): string | null {
  try { return storage?.getItem(key) ?? null; } catch { return null; }
}
function write(storage: Storage | null, key: string, value: string): boolean {
  try {
    if (!storage) return false;
    storage.setItem(key, value);
    return true;
  } catch { return false; }
}

let database: Promise<IDBDatabase | null> | undefined;
function openDatabase(): Promise<IDBDatabase | null> {
  return database ??= new Promise(resolve => {
    try {
      const request = indexedDB.open(PREFIX, 1);
      request.onupgradeneeded = () => request.result.createObjectStore('tabs');
      request.onsuccess = () => resolve(request.result);
      request.onerror = request.onblocked = () => resolve(null);
    } catch { resolve(null); }
  });
}

async function readLarge(key: string): Promise<string | null> {
  const db = await openDatabase();
  if (!db) return null;
  return new Promise(resolve => {
    try {
      const request = db.transaction('tabs').objectStore('tabs').get(key);
      request.onsuccess = () => resolve(typeof request.result === 'string' ? request.result : null);
      request.onerror = () => resolve(null);
    } catch { resolve(null); }
  });
}

async function writeLarge(key: string, text: string): Promise<boolean> {
  const db = await openDatabase();
  if (!db) return false;
  return new Promise(resolve => {
    try {
      const transaction = db.transaction('tabs', 'readwrite');
      transaction.oncomplete = () => resolve(true);
      transaction.onabort = transaction.onerror = () => resolve(false);
      transaction.objectStore('tabs').put(text, key);
    } catch { resolve(false); }
  });
}

function decode(text: string | null): Checkpoint | null {
  try {
    const value = JSON.parse(text ?? 'null') as Checkpoint | null;
    if (value?.version !== 1 || !Number.isSafeInteger(value.revision)) return null;
    if (value.match === null) return value;
    const match = value.match;
    const parsed = E.parseSaveFile(JSON.stringify(match.position));
    if (!parsed.ok || !parsed.save.state.match) return null;
    const ui = match.ui;
    const pb = ui?.playback;
    const usableUi = ui && typeof ui.paused === 'boolean' && typeof ui.pauseDice === 'boolean' && Array.isArray(ui.draftHistory) &&
      (!ui.draft || Array.isArray(ui.draft.path)) &&
      (!pb || Array.isArray(pb.events) && Array.isArray(pb.before?.players) &&
        Number.isSafeInteger(pb.shown) && pb.shown >= 0 && pb.shown <= pb.events.length);
    return { ...value, match: { ...match, position: parsed.save, ui: usableUi ? ui : undefined } };
  } catch { return null; }
}

export function isBrowserLocalMatch(app: App): boolean {
  return app.store.kind === 'browser' && app.st.screen === 'board' && app.st.ctx.kind === 'match' && !!app.game.match &&
    (!app.lan || app.lan.status === 'closed' && app.lan.room !== app.st.matchId);
}

async function timed<T>(run: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 4000);
  try { return await run(controller.signal); }
  finally { clearTimeout(timeout); }
}

export async function toggleSoloBackground(app: App): Promise<void> {
  const context = app.st.ctx;
  if (app.st.computer.background) app.st.computer.background = false;
  else {
    const available = await timed(backgroundJobsAvailable);
    if (app.st.ctx !== context || !isBrowserLocalMatch(app) || !supportsBackgroundMatch(app.game)) return;
    if (!available) return app.toast('The server cannot run a computer turn in the background right now.', 'error');
    app.st.computer.background = true;
  }
  app.emit();
}

/** Local games resume from a saved state. The online room journal remains authoritative for network games. */
export function installMatchRecovery(app: App) {
  if (app.store.kind !== 'browser') return () => {};
  const local = store('localStorage');
  const session = store('sessionStorage');
  const locks = navigator.locks;
  // Older engines without Web Locks can recover their own tab without writing a shared slot.
  const disk = locks ? local : session;
  let slot = '';
  let owned = false;
  let release: (() => void) | undefined;
  let revision = 0;
  let ready = false;
  let active = false;
  let previous: unknown[] = [];
  let warned = false;
  let largeWrites = Promise.resolve(true);
  let attemptedTurn: string | undefined;
  let delegated: { game: GameState; ticket: BackgroundJob } | null = null;
  let launching = false;
  let showing = false;
  let polling: AbortController | null = null;
  const initialContext = app.st.ctx;

  const roomConnected = () => !!app.lan && app.lan.status !== 'closed';
  const localMatch = () => isBrowserLocalMatch(app);
  function claim(id: string): Promise<boolean> {
    if (!locks) return Promise.resolve(true);
    return new Promise(resolve => {
      void locks.request(`${PREFIX}:${id}`, { ifAvailable: true }, lock => {
        if (!lock) { resolve(false); return; }
        return new Promise<void>(unlock => {
          release = unlock;
          resolve(true);
        });
      }).catch(() => resolve(false));
    });
  }

  function adopt(id: string) {
    slot = id;
    owned = true;
    write(session, TAB, id);
  }

  function persist(force = false): Promise<boolean> {
    if (!ready || !owned) return Promise.resolve(false);
    const current = localMatch();
    if (!current && !active) return Promise.resolve(true);
    const ui = current ? app.captureMatchResume() : null;
    const backgroundJob = delegated?.game === app.game ? delegated.ticket : undefined;
    const signature = [app.st.ctx, current, app.game, app.game.rng.counter, app.game.log.length,
      ui?.selected, ui?.paused, ui?.background, ui?.pauseDice, ui?.draft, ui?.draftHistory.length, ui?.stage, ui?.followUp,
      ui?.setupDraft?.positions, ui?.kickDraft?.kicker, ui?.kickDraft?.target, ui?.kickDraft?.useKick,
      ui?.wizardDraft, ui?.playback, ui?.playback?.shown, ui?.dirty, app.st.docName, app.st.saveFile, backgroundJob, attemptedTurn];
    if (!force && signature.every((part, i) => part === previous[i])) return largeWrites;
    previous = signature;
    active = current;
    const key = `${PREFIX}:${slot}`;
    const rev = ++revision;
    const saveFile = app.st.saveFile;
    const match = ui ? { position: capturePosition(app, app.st.docName ?? app.game.title ?? 'Match'), saveFile, ui, backgroundJob, attemptedTurn } : null;
    const text = JSON.stringify({ version: 1, revision: rev, match } satisfies Checkpoint);
    const publish = async (ok: boolean) => {
      if (revision !== rev || slot !== key.slice(PREFIX.length + 1)) return ok;
      if (ok && current && locks && !write(local, LAST, slot)) ok = await writeLarge(LAST, slot);
      if (ok) {
        warned = false;
      } else if (!warned) {
        warned = true;
        app.toast('Could not save this match for automatic recovery. Use File to save or export it.', 'error');
      }
      return ok;
    };
    if (write(disk, key, text)) return publish(true);
    if (!locks) return publish(false);
    // Queue IndexedDB writes so a later checkpoint (or explicit exit) cannot be undone by an older async write.
    largeWrites = largeWrites.then(async () => publish(await writeLarge(key, text)));
    return largeWrites;
  }

  async function start() {
    const tab = read(session, TAB);
    const candidate = tab ?? (locks ? read(local, LAST) ?? await readLarge(LAST) : null);
    const stillStarting = app.st.ctx === initialContext && app.st.screen === 'home' && !roomConnected();
    let saved: Checkpoint | null = null;
    if (candidate && stillStarting && await claim(candidate)) {
      adopt(candidate);
      const key = `${PREFIX}:${candidate}`;
      saved = decode(read(disk, key));
      const large = locks ? decode(await readLarge(key)) : null;
      if (large && (!saved || large.revision > saved.revision)) saved = large;
    } else {
      const fresh = E.newMatchId();
      if (await claim(fresh)) adopt(fresh);
    }
    revision = saved?.revision ?? 0;
    const match = saved?.match;
    // Loading browser storage must not take over a room or a board the user opened while waiting.
    if (match && app.st.ctx === initialContext && app.st.screen === 'home' && !app.st.modal && !roomConnected()) {
      const { position } = match;
      active = true;
      attemptedTurn = match.attemptedTurn;
      if (match.backgroundJob && match.ui?.background) {
        delegated = { game: position.state, ticket: match.backgroundJob };
        app.localComputerSuspended = true;
      }
      app.openBoard(position.state, { kind: 'match', matchKind: position.state.match!.kind }, {
        docName: typeof position.name === 'string' ? position.name : null,
        saveFile: typeof match.saveFile === 'string' ? match.saveFile : null, matchId: position.meta?.matchId,
        initial: position.meta?.initial, resume: match.ui ? { state: match.ui, coachContext: position.meta?.coachContext } : undefined,
      });
    }
    ready = true;
    void persist();
    if (!document.hidden) void show();
  }

  function forgetJob() {
    delegated = null;
    polling?.abort();
    app.localComputerSuspended = false;
  }

  function offerComputerTurn() {
    const g = app.game;
    if (!ready || !owned || delegated || launching || !app.st.computer.background ||
        !localMatch() || app.st.computer.paused || app.playbackActive()) return;
    const team = eligibleBackgroundCoach(g);
    if (!team) return;
    const turn = `${app.st.matchId}:${g.match?.half}:${g.match?.drive}:${g.turn.active}:${g.teams[g.turn.active].turn}:${team}`;
    if (turn === attemptedTurn) return;
    attemptedTurn = turn;
    interruptComputer(app);
    // Claim the baseline before driveComputer sees it. Submit once in the foreground so a mobile process freeze
    // cannot prevent a deliberately enabled server job from starting at the first eligible point.
    app.localComputerSuspended = true;
    void delegate(g);
  }

  async function delegate(game: GameState) {
    launching = true;
    try {
      const ticket = await prepareBackgroundJob(game).catch(() => null);
      if (!ticket || !owned || !localMatch() || !app.st.computer.background ||
          app.st.computer.paused || app.game !== game || app.playbackActive()) return;
      const job = { game, ticket };
      delegated = job;
      if (!await persist(true)) {
        if (delegated === job) forgetJob();
        return;
      }
      if (delegated !== job) return;
      // The opaque ticket and exact base were saved before the request. A lost answer is resolved by querying that ticket.
      await timed(signal => startBackgroundJob(ticket, game, signal));
      if (!document.hidden && delegated === job) await recoverJob();
    } finally {
      launching = false;
      if (!delegated) {
        app.localComputerSuspended = false;
        if (!document.hidden && localMatch()) app.emit();
      }
    }
  }

  async function recoverJob() {
    const job = delegated;
    if (!job) return;
    const controller = new AbortController();
    polling = controller;
    const timeout = setTimeout(() => controller.abort(), 8000);
    try {
      for (let attempt = 0; attempt < 8 && !controller.signal.aborted && !document.hidden && job === delegated; attempt++) {
        const result = await readBackgroundJob(job.ticket, controller.signal);
        if (!result.ok ? result.code === 'not_found' && attempt < 2 : result.status === 'running') {
          await new Promise(resolve => setTimeout(resolve, 700));
          continue;
        }
        if (result.ok && (result.status === 'done' || result.status === 'partial')) {
          const replayed = await replayBackgroundJob(job.game, job.ticket, result);
          if (replayed && job === delegated && app.game === job.game && localMatch() && !document.hidden && app.st.computer.background) {
            delegated = null;
            app.applyBackgroundMatch(replayed.game, replayed.steps.some(step => step.command.kind === 'action'));
            app.toast(`Recovered ${replayed.steps.length} computer steps from the server.`);
          }
        }
        break;
      }
    } finally {
      clearTimeout(timeout);
      if (polling === controller) polling = null;
      if (!document.hidden && delegated === job) forgetJob();
      if (!document.hidden && !delegated) app.localComputerSuspended = false;
    }
  }

  function hide() {
    if (!localMatch()) return;
    interruptComputer(app);
    polling?.abort();
    resetClockSample();
    void persist(true);
    offerComputerTurn();
  }

  async function show() {
    if (!ready || showing) return;
    showing = true;
    try {
      resetClockSample();
      if (!owned && slot) {
        if (await claim(slot)) owned = true;
        else {
          const fresh = E.newMatchId();
          if (await claim(fresh)) {
            adopt(fresh);
            revision = 0;
            forgetJob();
          }
        }
      }
      if (!localMatch() || document.hidden) return;
      if (delegated && !launching) await recoverJob();
      if (document.hidden || !localMatch()) return;
      resetClockSample();
      void persist(true);
      app.emit();
    } finally {
      showing = false;
    }
  }

  app.onChange(() => {
    if (delegated && (!localMatch() || app.game !== delegated.game || !app.st.computer.background || app.st.computer.paused)) forgetJob();
    void persist();
    offerComputerTurn();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) hide();
    else void show();
  });
  window.addEventListener('pagehide', () => {
    hide();
    // A cached page releases ownership too. Reclaim it (or use a new slot) if it later returns.
    release?.();
    release = undefined;
    owned = false;
  });
  window.addEventListener('pageshow', event => { if (event.persisted) void show(); });
  return start;
}
