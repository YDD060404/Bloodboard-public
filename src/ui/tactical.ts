import type { App } from './app';
import { h } from './dom';
import { E, type ActionInput, type GameState, type TeamId } from './engine-global';
import { waitingFor, type AIMove } from '../ai/index';
import { tacticalBridge, openOnlineCoaches } from './onlinecoaches';
import { TACTICAL_COACH } from './tactical-id';

type Seat = TeamId | 'advisor';
type Route = { provider: string; model: string };
type Provider = { id: string; name: string; connected?: boolean | 'unknown'; configured?: boolean };
const providers = ['codex', 'luna', 'deepseek'];
const labels = ['Codex', 'ChatGPT Luna', 'DeepSeek'];
const defaults: Route = { provider: 'codex', model: 'gpt-6.2-sol' };
const retiredLuna = 'gpt-5.6-luna';
const saved = new Map<Seat,Route>();
function route(seat: Seat): Route {
  if (!saved.has(seat)) {
    try {
      const raw = JSON.parse(localStorage.getItem('bloodboard.tactical.'+seat) || 'null') as Route | null;
      if (raw && providers.includes(raw.provider) && typeof raw.model === 'string') {
        if (raw.model === retiredLuna) save(seat,{...raw,model:'gpt-6-luna'});
        else saved.set(seat,raw);
      }
    } catch { /* use default */ }
  }
  return saved.get(seat) ?? defaults;
}
function save(seat: Seat, value: Route) {
  saved.set(seat,value);
  try { localStorage.setItem('bloodboard.tactical.'+seat,JSON.stringify(value)); } catch { /* session only */ }
}
type Directory = { models: Array<{ id: string; name?: string }>; status: string };
const directories = new Map<string, Directory>();
const loading = new Set<string>();
async function discover(app: App, provider: string) {
  if (loading.has(provider)) return;
  loading.add(provider);
  try {
    const status = await tacticalBridge<{ providers: Provider[] }>('/status');
    const p = status.providers.find(x => x.id === provider);
    if (!(p?.connected === true || (p?.id === 'deepseek' && p.configured))) throw new Error('尚未连接此账户');
    const directory = await tacticalBridge<{models: Directory['models']}>('/providers/'+provider+'/models');
    const models = directory.models.filter(m => m.id !== retiredLuna);
    const preferred = ['gpt-6.2-sol', 'gpt-6.1-terra'];
    const ordered = [...preferred.flatMap(id => models.filter(m => m.id === id)), ...models.filter(m => !preferred.includes(m.id))];
    directories.set(provider, { models:ordered, status: models.length ? '已连接' : '账户未返回可用模型' });
  } catch (e) {
    directories.set(provider,{models:[], status:(e as Error).message});
  } finally { loading.delete(provider); app.emit(); }
}
export function tacticalPicker(app: App, seat: Seat): HTMLElement {
  const r = route(seat);
  const directory = directories.get(r.provider);
  if (!directory) void discover(app,r.provider);
  const list = directory?.models ?? [];
  const available = list.some(m => m.id === r.model);
  return h('div',{class:'coachctl', 'data-tactical-seat':seat},
    h('span',{class:'small'},'模型账户'),
    h('select',{'aria-label':'模型账户', onchange:(e:Event) => {
      const provider = (e.target as HTMLSelectElement).value;
      save(seat,{ provider, model:provider === 'codex' ? defaults.model : '' }); app.emit();
    }},providers.map((p,i) => h('option',{value:p,selected:p===r.provider},labels[i]))),
    h('select',{'aria-label':'教练模型',disabled:!list.length,onchange:(e:Event) => {
      save(seat,{provider:r.provider,model:(e.target as HTMLSelectElement).value}); app.emit();
    }},!available ? h('option',{value:'',selected:true,disabled:true},r.model ? r.model+'（待确认）' : '选择模型') : null,
      list.map(m => h('option',{value:m.id,selected:m.id===r.model},m.name && m.name!==m.id ? m.name+' · '+m.id : m.id))),
    h('span',{class:'small muted'},directory?.status ?? '读取账户模型中…'),
    h('button',{class:'btn small ghost',onclick:() => void discover(app,r.provider)},'刷新'),
    h('button',{class:'btn small ghost',onclick:() => openOnlineCoaches(app)},'连接账户'));
}

export function tacticalDraftRequester(seat: TeamId) {
  const selected = route(seat);
  return async (stage: 'roster' | 'build', request: object): Promise<Record<string, unknown>> => {
    if (!selected.model || route(seat) !== selected) throw new Error('请确认这一席选择的模型。');
    const response = await tacticalBridge<{ answer: Record<string, unknown> }>(
      '/sol-sevens/prematch', { ...selected, team: seat, stage, request }, AbortSignal.timeout(125000));
    if (route(seat) !== selected) throw new Error('这一席的模型选择已变更。');
    return response.answer;
  };
}

// The BO3 build changes setup only for fixtures with a drafted opening lineup.
const TACTICAL_RULES = new Set([
  '28e2a7f83fb7173490d48c3a948a28670989d1a16d80ca325eac45229038b76e',
  '1e51cbbf79fe97f3e7db47c64771926d9a6b3fbf19cd46c17202343395920680',
  '89ca68a4cc732d073010ef4db60ef52c0ef8e372879fd81606951c6a2495811f',
]);

export async function tacticalMove(app: App, s: GameState, team: TeamId, stale: () => boolean, advisory = false, takeover = false): Promise<AIMove> {
  const start = performance.now();
  if (s.match?.options.bpOpening || !TACTICAL_RULES.has(E.BUILD_FINGERPRINT.rulesHash)) throw new Error('本机规则引擎与战术教练的裁判版本不一致。');
  const seat = advisory || takeover ? 'advisor' : team;
  const r = route(seat);
  if (!r.model) throw new Error('请在战术教练的模型列表中选择一个模型。');
  if (waitingFor(s) !== team || s.variant !== 'sevens') throw new Error('当前局面不属于该七人制教练。');
  const ctx = advisory ? undefined : app.coachStore.ticket(team, [TACTICAL_COACH.id,r.provider,r.model].join('/'),{version:TACTICAL_COACH.version, schema:TACTICAL_COACH.contextSchema, logLength:s.log.length+1});
  const {title, notes, clock, match, ...board} = s;
  const pendingInput = s.pending?.input;
  const blockEffect = s.pending?.events.slice().reverse().find(e => e.type === 'block' && typeof e.data?.effective === 'string')?.data?.effective;
  const game = {...board, match:match ? {...match, matchId:undefined} : undefined,
    rng:{seed:1,counter:0},log:[],pending:s.pending ? {request:s.pending.request, input:pendingInput, blockEffect} : null};
  const recent = s.log.slice(-8).flatMap(row => row.events.map(e => e.text)).slice(-8);
  const controller = new AbortController();
  const expire = setTimeout(() => controller.abort(),305000);
  const watch = setInterval(() => { if (stale() || route(seat) !== r) controller.abort(); },350);
  type Answer = { input?: ActionInput; optionId?: string; why?: string; coachContext?: unknown };
  let res: Answer;
  try {
    res = await tacticalBridge<Answer>('/sol-sevens/decision', {...r,team,game,recent,coachContext:ctx?.value,
      windowHidden:document.hidden,maxMs:300000},controller.signal);
  } finally { clearTimeout(expire); clearInterval(watch); }
  if (stale() || (ctx && !ctx.current()) || r.provider !== route(seat).provider || r.model !== route(seat).model) throw new Error('局面或模型选择已经改变。');
  const why = res.why || r.model;
  let move: AIMove;
  if (s.pending) {
    const req = s.pending.request;
    if (!res.optionId || !req.options.some(o => o.id === res.optionId) || res.input) throw new Error('返回的裁判选项已无效。');
    move = {type:'decision',requestId:req.id,optionId:res.optionId,why};
  } else {
    const input = res.input;
    if (!input || res.optionId || ['coachChange','concedeWithoutPenalty','pregame','nextDrive'].includes(input.kind)
      || ('team' in input && input.team !== team)
      || ('playerId' in input && !s.players.some(p => p.id === input.playerId && p.team === team))) throw new Error('教练返回了不属于本席的操作。');
    const errors = E.validateInput(s,input);
    if (errors.length) throw new Error(errors.join(' '));
    move = s.phase === 'play' ? {type:'action',input,why,decision:{input,reason:why,
      objective:{id:'position',urgent:false,why},candidates:[],chosen:null,value:0,terms:{},support:0,millis:Math.round(performance.now()-start)}} : {type:'step',input,why};
  }
  if (res.coachContext !== undefined) ctx?.commit(res.coachContext);
  ctx?.markSeen(s.log.length);
  return move;
}
