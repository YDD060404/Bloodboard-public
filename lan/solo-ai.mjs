// Optional hosted work for a private, single-player match. This module has no room or store reference.
import { createHash } from 'node:crypto';
import { Worker } from 'node:worker_threads';

const TOKEN = /^[a-f0-9]{64}$/;
const isToken = value => typeof value === 'string' && TOKEN.test(value);
const TURN_LIMIT = 64;
const RESULT_LIMIT = 64 * 1024;
export const SOLO_BODY_LIMIT = 256 * 1024;

export function soloAiTeam(engine, state, profile) {
  if (state?.phase !== 'play' || !state.match || state.options?.ffbParity !== engine.FFB_PARITY ||
      state.rulesEdition !== 'faq2026' || (state.match.pendingPhase && state.match.pendingPhase.type !== 'charge')) return null;
  const a = engine.coachOf(state, 'A'), b = engine.coachOf(state, 'B');
  if (!!a === !!b) return null;
  const coach = a ?? b;
  const team = a ? 'A' : 'B';
  if (coach.takeover || coach.ai !== profile.id || (coach.version && coach.version !== profile.version)) return null;
  return engine.waitingFor(state) === team ? team : null;
}

export function createSoloAi({ builds, profile, deadlineMs = 35_000, ttlMs = 20 * 60_000 }) {
  const jobs = new Map();
  const recentStarts = new Map();
  let active = false;
  const reply = (status, body) => ({ status, body });
  const error = (status, code) => reply(status, { ok: false, code });
  const result = job => reply(job.status === 'running' ? 202 : 200, {
    ok: true, jobId: job.id, baseHash: job.baseHash, rulesHash: job.rulesHash,
    status: job.status, commands: job.status === 'running' ? [] : job.commands,
  });
  function prune(now) {
    for (const [id, job] of jobs) if (job.status !== 'running' && job.expires <= now) jobs.delete(id);
    for (const [ip, entry] of recentStarts) if (entry.expires <= now) recentStarts.delete(ip);
  }
  function start(id, payload, ip, now) {
    if (!payload || !isToken(payload.baseHash) || !isToken(payload.rulesHash)) return error(400, 'bad_request');
    const { baseHash, rulesHash, state } = payload;
    const build = builds.get(rulesHash);
    if (!build) return error(409, 'incompatible_rules');
    const bytes = JSON.stringify(state);
    if (!bytes || createHash('sha256').update(bytes).digest('hex') !== baseHash) return error(409, 'wrong_base');
    const previous = jobs.get(id);
    if (previous) return previous.baseHash === baseHash && previous.rulesHash === rulesHash
      ? result(previous) : error(409, 'wrong_base');
    if (active || jobs.size >= 96) return error(429, 'busy');
    const rate = recentStarts.get(ip) ?? { count: 0, expires: now + 60_000 };
    if ((recentStarts.size >= 256 && !recentStarts.has(ip)) || rate.count >= 8) return error(429, 'busy');
    rate.count++;
    recentStarts.set(ip, rate);
    const job = { id, baseHash, rulesHash, status: 'running', commands: [], expires: now + ttlMs, worker: null, timer: null };
    const worker = new Worker(new URL('./solo-ai-worker.mjs', import.meta.url), {
      workerData: { moduleUrl: build, profile, state, rulesHash, turnLimit: TURN_LIMIT },
      resourceLimits: { maxOldGenerationSizeMb: 128, maxYoungGenerationSizeMb: 24 },
      // A worker never receives the host environment or its room/store credentials.
      env: {},
      execArgv: [],
    });
    job.worker = worker;
    active = true;
    jobs.set(id, job);

    function finish(status) {
      if (job.status !== 'running') return;
      clearTimeout(job.timer);
      job.status = status === 'done' ? status : job.commands.length ? 'partial' : 'failed';
      job.expires = Date.now() + ttlMs;
      void worker.terminate().catch(() => undefined).finally(() => { job.worker = null; active = false; });
    }
    let resultBytes = 0;
    worker.on('message', message => {
      if (job.status !== 'running') return;
      if (message.status) return finish(message.status);
      resultBytes += Buffer.byteLength(JSON.stringify(message.command));
      if (job.commands.length >= TURN_LIMIT || resultBytes > RESULT_LIMIT) return finish('partial');
      job.commands.push(message.command);
    });
    worker.on('error', () => finish('failed'));
    worker.on('exit', () => finish('partial'));
    job.timer = setTimeout(() => finish('partial'), deadlineMs).unref();
    return result(job);
  }
  return {
    handle(method, auth, ip, payload) {
      const now = Date.now();
      prune(now);
      if (method === 'GET' && !auth) return reply(200, { ok: true, available: true });
      const token = typeof auth === 'string' && auth.startsWith('Bearer ') ? auth.slice(7) : '';
      if (!isToken(token)) return error(401, 'unauthorized');
      if (method === 'POST') return start(token, payload, ip, now);
      if (method === 'GET') {
        const job = jobs.get(token);
        return job ? result(job) : error(404, 'not_found');
      }
      return error(405, 'method_not_allowed');
    },
    close() {
      for (const job of jobs.values()) {
        clearTimeout(job.timer);
        if (job.worker) void job.worker.terminate().catch(() => undefined);
      }
      jobs.clear();
    },
  };
}
