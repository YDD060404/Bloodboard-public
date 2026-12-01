/**
 * Entry point of the Node bundle used by the LAN/internet match server (lan/engine.mjs): the authoritative rules engine plus the
 * 'who must act' helper and the built-in coach, used by component tests and by server-side Balanced workers.
 */
import * as Engine from '../engine/index';
import { bindEngine } from '../ai/engine';
import { nextMove, waitingFor } from '../ai/driver';

bindEngine(Engine);

export * from '../engine/index';
export { nextMove, waitingFor };
export { buildTeam } from './research/teams';
export { bpTurnKey, expireBPTurn, BP_TURN_SECONDS } from '../ui/bp-timer';
