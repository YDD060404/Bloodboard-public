import { BUNDLED_FILES, coachById, DEFAULT_AI_ID, waitingFor } from '../ai/index';
import { E, type ActionInput, type GameState, type TeamId } from './engine-global';

const API = '/api/solo-ai';
const SUPPORTED_STEPS = 64;
const BODY_LIMIT = 256 * 1024;
const REPLY_LIMIT = 68 * 1024;
const tokenPattern = /^[a-f0-9]{64}$/;
const profile = BUNDLED_FILES.find(file => file.id === DEFAULT_AI_ID)!;

export interface BackgroundJob {
  jobId: string;
  baseHash: string;
  rulesHash: string;
  /** Keeps the exact original board local. Only baseHash goes to the server. */
  localHash: string;
}

export type BackgroundCommand = { kind: 'action'; input: ActionInput }
  | { kind: 'decision'; requestId: string; optionId: string };
type JobResult = {
  ok: true;
  jobId: string;
  baseHash: string;
  rulesHash: string;
  status: 'running' | 'done' | 'partial' | 'failed';
  commands: BackgroundCommand[];
};
export type BackgroundStatus = JobResult | { ok: false; code: string };
export interface BackgroundReplay {
  game: GameState;
  steps: { before: GameState; command: BackgroundCommand }[];
}

export function canUseBackgroundJobs(): boolean {
  return !!globalThis.crypto?.subtle &&
    (location.protocol === 'https:' || location.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(location.hostname));
}

function recordedComputer(game: GameState): TeamId | null {
  if (!game.match || game.options.ffbParity !== E.FFB_PARITY || game.rulesEdition !== 'faq2026') return null;
  const a = E.coachOf(game, 'A'), b = E.coachOf(game, 'B');
  if (!!a === !!b) return null;
  const recording = a ?? b;
  if (!recording || recording.takeover || recording.ai !== profile.id ||
      (recording.version && recording.version !== profile.version)) return null;
  return a ? 'A' : 'B';
}

function originalComputerTurn(game: GameState): TeamId | null {
  if (game.phase !== 'play' || (game.match?.pendingPhase && game.match.pendingPhase.type !== 'charge')) return null;
  const team = recordedComputer(game);
  return waitingFor(game) === team ? team : null;
}

function installedComputer(game: GameState): TeamId | null {
  if (!canUseBackgroundJobs()) return null;
  const team = recordedComputer(game);
  const installed = coachById(profile.id);
  if (!team || installed?.kind !== 'parameters' || installed.version !== profile.version ||
      installed.implementation !== profile.implementation ||
      JSON.stringify(installed.profile?.parameters) !== JSON.stringify(profile.parameters)) return null;
  return team;
}

export function supportsBackgroundMatch(game: GameState): boolean {
  return game.phase !== 'fullTime' && installedComputer(game) !== null;
}

export function eligibleBackgroundCoach(game: GameState): TeamId | null {
  return installedComputer(game) ? originalComputerTurn(game) : null;
}

/** Current rules data only; the local replay retains the full match record and names. */
function backgroundState(game: GameState): GameState {
  const { clock, title, notes, ...state } = game;
  void clock; void title; void notes;
  return {
    ...state,
    log: [],
    teams: {
      A: { ...game.teams.A, name: 'A', color: '', accent: '' },
      B: { ...game.teams.B, name: 'B', color: '', accent: '' },
    },
    players: game.players.map(p => {
      const { defId, ...player } = p;
      void defId;
      return { ...player, name: p.id };
    }),
    match: game.match ? {
      ...game.match,
      matchId: undefined,
      teamIds: { A: 'A', B: 'B' },
      ...('missedForInjury' in game.match ? { missedForInjury: undefined } : {}),
      mirror: undefined,
      options: {
        ...game.match.options,
        coaches: game.match.options.coaches && Object.fromEntries(Object.entries(game.match.options.coaches)
          .map(([team, coach]) => [team, { ai: coach.ai, version: coach.version, style: coach.style, takeover: coach.takeover }])),
      },
    } : undefined,
    pending: game.pending ? {
      ...game.pending,
      base: backgroundState(game.pending.base),
      request: {
        ...game.pending.request, prompt: '',
        options: game.pending.request.options.map(option => ({ ...option, label: '' })),
      },
      decisions: game.pending.decisions.map(decision => ({ ...decision, prompt: '', label: '' })),
      events: [], plan: undefined,
    } : null,
  };
}

const asHex = (bytes: Uint8Array) => Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
const encoded = (text: string) => new TextEncoder().encode(text);
async function hash(text: string): Promise<string> {
  return asHex(new Uint8Array(await crypto.subtle.digest('SHA-256', encoded(text))));
}
const localFingerprint = (game: GameState) => hash(JSON.stringify({ ...game, clock: undefined }));

export async function prepareBackgroundJob(game: GameState): Promise<BackgroundJob> {
  if (!eligibleBackgroundCoach(game)) throw new Error('No supported computer turn is waiting.');
  const [baseHash, localHash] = await Promise.all([hash(JSON.stringify(backgroundState(game))), localFingerprint(game)]);
  return { jobId: asHex(crypto.getRandomValues(new Uint8Array(32))), baseHash, rulesHash: E.BUILD_FINGERPRINT.rulesHash, localHash };
}

function validJob(job: BackgroundJob): boolean {
  return !!job && job.rulesHash === E.BUILD_FINGERPRINT.rulesHash &&
    [job.jobId, job.baseHash, job.localHash].every(value => typeof value === 'string' && tokenPattern.test(value));
}

function matchesReply(job: BackgroundJob, reply: JobResult): boolean {
  return reply.jobId === job.jobId && reply.baseHash === job.baseHash && reply.rulesHash === job.rulesHash &&
    ['running', 'done', 'partial', 'failed'].includes(reply.status) &&
    Array.isArray(reply.commands) && reply.commands.length <= SUPPORTED_STEPS;
}

export async function backgroundJobsAvailable(signal?: AbortSignal): Promise<boolean> {
  if (!canUseBackgroundJobs()) return false;
  try {
    const response = await fetch(API, { signal, credentials: 'omit', redirect: 'error', cache: 'no-store' });
    return response.ok && (await response.json()).available === true;
  } catch {
    return false;
  }
}

async function request(job: BackgroundJob, method: 'GET' | 'POST', body: string | undefined, signal?: AbortSignal): Promise<BackgroundStatus> {
  if (!canUseBackgroundJobs() || !validJob(job)) return { ok: false, code: 'unavailable' };
  try {
    const headers: Record<string, string> = { Authorization: 'Bearer ' + job.jobId };
    if (body) headers['Content-Type'] = 'application/json';
    const response = await fetch(API, { method, body, headers, signal, credentials: 'omit', redirect: 'error', cache: 'no-store', keepalive: method === 'POST' && !!body && encoded(body).byteLength < 60 * 1024 });
    const text = await response.text();
    if (encoded(text).byteLength > REPLY_LIMIT) return { ok: false, code: 'invalid_reply' };
    const data = JSON.parse(text);
    if (!response.ok) return { ok: false, code: typeof data?.code === 'string' ? data.code : 'unavailable' };
    return data?.ok === true && matchesReply(job, data) ? data : { ok: false, code: 'invalid_reply' };
  } catch {
    return { ok: false, code: 'unavailable' };
  }
}

export async function startBackgroundJob(job: BackgroundJob, game: GameState, signal?: AbortSignal): Promise<BackgroundStatus> {
  if (!canUseBackgroundJobs() || !validJob(job) || !eligibleBackgroundCoach(game) ||
      await localFingerprint(game) !== job.localHash) return { ok: false, code: 'wrong_base' };
  const body = JSON.stringify({ baseHash: job.baseHash, rulesHash: job.rulesHash, state: backgroundState(game) });
  if (encoded(body).byteLength > BODY_LIMIT) return { ok: false, code: 'too_large' };
  return request(job, 'POST', body, signal);
}

export function readBackgroundJob(job: BackgroundJob, signal?: AbortSignal): Promise<BackgroundStatus> {
  return request(job, 'GET', undefined, signal);
}

function allowedComputerInput(state: GameState, cpu: TeamId, input: ActionInput): boolean {
  switch (input.kind) {
    case 'playerAction':
    case 'activateSquig':
    case 'forgo':
      return state.players.some(p => p.id === input.playerId && p.team === cpu);
    case 'wizard':
    case 'throwARock':
      return input.team === cpu;
    case 'endCharge':
      return state.match?.pendingPhase?.type === 'charge' && state.match.pendingPhase.team === cpu;
    case 'endTurn':
    case 'endActivation':
      return state.turn.active === cpu || state.match?.pendingPhase?.type === 'charge' && state.match.pendingPhase.team === cpu;
    default:
      return false;
  }
}

export async function replayBackgroundJob(game: GameState, job: BackgroundJob, reply: BackgroundStatus): Promise<BackgroundReplay | null> {
  if (!validJob(job) || !reply.ok || !matchesReply(job, reply) ||
      (reply.status !== 'done' && reply.status !== 'partial') || !reply.commands.length ||
      await localFingerprint(game) !== job.localHash) return null;
  const cpu = eligibleBackgroundCoach(game);
  if (!cpu || !game.match) return null;
  const turn = game.teams[cpu].turn, half = game.match.half;
  const steps: BackgroundReplay['steps'] = [];
  let state = game;
  const computerStillOwnsTurn = () => originalComputerTurn(state) === cpu && state.teams[cpu].turn === turn && state.match?.half === half;
  try {
    for (const command of reply.commands) {
      if (!computerStillOwnsTurn() || !command || typeof command !== 'object') return null;
      const pending = state.pending?.request;
      let next;
      if (command.kind === 'action' && !pending && command.input && allowedComputerInput(state, cpu, command.input)) next = E.execute(state, command.input);
      else if (command.kind === 'decision' && pending?.id === command.requestId && pending.team === cpu) next = E.decide(state, command);
      else return null;
      if (next.status === 'illegal') return null;
      steps.push({ before: state, command });
      state = next.state;
    }
  } catch {
    return null;
  }
  if (reply.status === 'done' && computerStillOwnsTurn()) return null;
  return { game: state, steps };
}
