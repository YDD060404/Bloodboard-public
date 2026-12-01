import type { App } from './app';
import { clear, h } from './dom';
import { coachRef, resolveAIFile } from './computer';
import { E, type BPSeries, type TeamId } from './engine-global';
import { starArtIcon } from './star-art';
import { rosterArtIcon } from './player-art';
import { openLan, type BPMode, type LanSession } from './lanclient';
import { BP_TURN_SECONDS, bpTurnKey, expireBPTurn } from './bp-timer';

const {
  BP_BY_ID, BP_POOL, FALLBACK_ID, REROLL_COST, RESERVE_COST, ROSTER_MAX, STARTERS, SUPPRESSOR_COST,
  beginNextRound, choiceError, choose, currentStep, draftSpent, finishRound, futureReserve, newSeries,
  passBench, remaining, rerollError, seriesWinner, setRerolls, skipBan, startRound, suppressorError, setSuppressors,
} = E;

const KEY = 'bloodboard.bp-series.v1';
const SIDES = ['A', 'B'] as const;
const randomSide = (): TeamId => Math.random() < 0.5 ? 'A' : 'B';
const gp = (n: number) => (n / 1000) + 'k';
export const bpText = (en: string, zh: string) => document.documentElement.lang === 'zh-CN' ? zh : en;
const L = bpText;
const side = (t: TeamId) => t === 'A' ? L('Blue', '蓝方') : L('Red', '红方');
type Opening = Record<TeamId, number[]>;
type Filter = 'all' | 'star' | 'position';
type Card = (typeof BP_POOL)[number];
interface Fixture { id: string; seed: number; ready: BPSeries }

export interface BPWorkspace {
  series: BPSeries;
  opening: Opening;
  mode: BPMode;
  fixture?: Fixture;
  search: string;
  filter: Filter;
  poolScroll: number;
  clock?: { turn: string; deadline: number };
  selected?: string;
  swap: Partial<Record<TeamId, number>>;
}

function defaultOpening(): Opening {
  const numbers = () => Array.from({ length: STARTERS }, (_, i) => i + 1);
  return { A: numbers(), B: numbers() };
}

function workspace(series: BPSeries, opening = defaultOpening(), fixture?: Fixture): BPWorkspace {
  return { series, opening, mode: 'balanced', fixture, search: '', filter: 'all', poolScroll: 0, clock: undefined, swap: {} };
}

function save(bp: BPWorkspace) {
  const { series, opening, mode, fixture, clock, selected } = bp;
  try { sessionStorage.setItem(KEY, JSON.stringify({ series, opening, mode, fixture, clock, selected })); } catch { /* Storage is optional. */ }
}

export function restoreBP(app: App) {
  try {
    const data = JSON.parse(sessionStorage.getItem(KEY) ?? 'null') as Pick<BPWorkspace, 'series' | 'opening' | 'mode' | 'fixture' | 'clock' | 'selected'> | null;
    if (!data) return;
    const s = data.series;
    if (![1, 2, 3].includes(s.round) || !['draft', 'ready', 'playing', 'between', 'complete'].includes(s.phase) ||
        !Array.isArray(s.locked) || !Array.isArray(s.results) ||
        !SIDES.every(t => Array.isArray(s.picks?.[t]) && s.picks[t].every(id => !!BP_BY_ID[id]) &&
          Array.isArray(s.bans?.[t]) && Number.isSafeInteger(s.budget?.[t]) &&
          Array.isArray(data.opening?.[t]))) return;
    app.bp = workspace(s, data.opening, data.fixture);
    if (data.mode === 'manual') app.bp.mode = 'manual';
    if (typeof data.clock?.turn === 'string' && Number.isFinite(data.clock.deadline)) app.bp.clock = data.clock;
    if (data.selected && !choiceError(s, data.selected)) app.bp.selected = data.selected;
  } catch { /* Leave the normal Home screen usable if the checkpoint is unreadable. */ }
}

export function isBPBoard(app: App) {
  if (app.lan?.active && app.lan.bp && app.game.match?.matchId === app.lan.bp.board?.match?.matchId) return true;
  return !!app.bp?.fixture && app.st.ctx.kind === 'match' && app.st.matchId === app.bp.fixture.id;
}

export function openBP(app: App) {
  if (app.lan && app.lan.status !== 'closed') {
    openLan(app);
    return;
  }
  app.bp ??= workspace(newSeries(randomSide()));
  save(app.bp);
  app.set({ screen: app.bp.series.phase === 'playing' && isBPBoard(app) ? 'board' : 'bpSeries' });
}

function update(app: App, action: () => void, next?: 'bpSeries') {
  try {
    action();
    save(app.bp!);
    if (next) app.set({ screen: next });
    else app.emit();
  } catch (e) { app.toast(e instanceof Error ? e.message : String(e), 'error'); }
}

function play(app: App, bp: BPWorkspace, restart = false) {
  if (app.lan && app.lan.status !== 'closed') return;
  const fixture = restart ? bp.fixture : {
    id: E.newMatchId(), seed: Math.floor(Math.random() * 2 ** 31), ready: bp.series,
  };
  if (!fixture) return;
  try {
    const staged = structuredClone(fixture.ready);
    const teams = startRound(staged);
    const balanced = coachRef(resolveAIFile('bloodboard-balanced', 'balanced', 'sevens').entry);
    const result = E.createMatch('tournament', teams.A, teams.B, {
      rules: 'full', play: 'exhibition', overtime: true, bpOpening: bp.opening, bpLonerSuppressors: staged.suppressors,
      ...(bp.mode === 'balanced' ? { computer: { team: 'A', style: 'balanced' },
        coaches: { A: balanced, B: { ...balanced } } } as const : {}),
    }, fixture.seed);
    if (!result.ok || !result.state?.match) return app.toast(result.errors.join(' '), 'error');
    const game = result.state;
    result.state.match.matchId = fixture.id;
    game.title = 'All-Star BO3 · Game ' + staged.round;
    if (!restart) bp.series = staged;
    bp.fixture = fixture;
    save(bp);
    app.openBoard(game, { kind: 'match', matchKind: 'tournament' }, {
      matchId: fixture.id, initial: E.cloneState(game), docName: game.title,
    });
  } catch (e) { app.toast(e instanceof Error ? e.message : String(e), 'error'); }
}

export function renderBPBoardBanner(app: App): HTMLElement | null {
  const network = networkDraft(app);
  if (network?.bp && isBPBoard(app)) {
    const { mode, series } = network.bp;
    return h('div', { class: 'bp-board-banner' },
      h('b', null, L('Online BO3 · Game ', '联机 BO3 · 第 ') + series.round + L('', ' 局')),
      h('span', null, mode === 'balanced' ? L('Watching Balanced', '观看 Balanced') : L('Manual play', '双方手动对战')),
      h('span', null, side('A') + ' ' + series.wins.A + ' – ' + series.wins.B + ' ' + side('B')));
  }
  const bp = app.bp;
  if (!bp || !isBPBoard(app) || bp.series.phase !== 'playing') return null;
  const s = bp.series;
  const result = app.game.match?.result;
  const winner = result?.winner;
  const final = app.game.phase === 'fullTime' && !!winner && !app.playbackActive();
  return h('div', { class: 'bp-board-banner' },
    h('b', null, L('All-Star BO3 · Game ' + s.round, '全明星 BO3 · 第 ' + s.round + ' 局')),
    h('span', null, side('A') + ' ' + s.wins.A + ' – ' + s.wins.B + ' ' + side('B')),
    final && h('button', { class: 'btn primary small', id: 'bp-settle', onclick: () => {
      if (!isBPBoard(app) || s.phase !== 'playing') return;
      update(app, () => {
        finishRound(s, { winner, score: result.score, shootout: result.penalties });
        delete bp.fixture;
      }, 'bpSeries');
    } }, L('Record result', '结算本局')));
}

function sidePanel(app: App, bp: BPWorkspace, team: TeamId, network?: LanSession) {
  const s = bp.series;
  const players = s.picks[team].flatMap<{ name: string; star?: string }>(id => {
    const card = BP_BY_ID[id];
    return card.kind === 'star' ? card.stars.map(star => ({ name: E.STAR_BY_ID[star].name, star })) : [{ name: card.name, star: undefined }];
  });
  const ready = s.phase === 'ready';
  const numbers = bp.opening[team];
  const isStarter = (n: number) => numbers.includes(n);
  const canEdit = !network || (network.status === 'online' && network.mySeat === team && !network.bp?.ready[team] && !network.busy);
  const equipmentRow = (equipment: 'rerolls' | 'suppressors') => {
    const reroll = equipment === 'rerolls';
    const count = reroll ? s.rerolls[team] : s.suppressors?.[team] ?? 0;
    const label = reroll ? L('Team re-roll', '球队重掷') : L('Loner suppressant', '独来独往抑制剂');
    const error = reroll ? rerollError : suppressorError;
    const assign = reroll ? setRerolls : setSuppressors;
    const button = (delta: number) => h('button', { class: 'btn small', type: 'button', [reroll ? 'data-bp-reroll' : 'data-bp-suppressor']: team + ':' + delta,
      'aria-label': (delta < 0 ? L('Remove ', '移除') : L('Buy ', '购买')) + label,
      disabled: !canEdit || !!error(s, team, count + delta),
      onclick: () => network ? void network.commandBP({ kind: equipment, count: count + delta }) :
        update(app, () => assign(s, team, count + delta)),
    }, delta < 0 ? '−' : '+');
    return h('div', { class: 'bp-rerolls' }, h('span', { title: !reroll ? L('Each: +1 to this team’s Loner dice this game', '每份使全队本局独来独往掷骰结果 +1') : undefined },
      label, ' · ', gp(reroll ? REROLL_COST : SUPPRESSOR_COST), !reroll && count ? ' (+' + count + ')' : ''),
      h('div', null, button(-1), h('b', null, count), button(1)));
  };
  return h('section', { class: 'bp-side side-' + team + (currentStep(s)?.team === team ? ' bp-active' : '') },
    h('div', { class: 'bp-side-head' }, h('h2', null, side(team)), h('b', null, players.length + '/' + ROSTER_MAX)),
    h('dl', { class: 'bp-money' },
      h('dt', null, L('Series balance', '系列赛余额')), h('dd', null, gp(remaining(s, team))),
      h('dt', null, L('This game', '本局已花')), h('dd', null, gp(draftSpent(s, team))),
      h('dt', null, L('Future reserve', '后续预留')), h('dd', null, gp(futureReserve(s)))),
    h('div', { class: 'bp-bans' }, h('b', null, L('Bans', '禁用')),
      s.bans[team].length ? s.bans[team].map(id => h('span', null, BP_BY_ID[id].name)) : h('span', null, '—')),
    h('div', { class: 'bp-roster' }, players.length ? players.map((p, i) => {
      const n = i + 1;
      const children = [h('span', { class: 'bp-number' }, '#' + n), starArtIcon(p.star),
        h('span', null, p.name), h('small', null, isStarter(n) ? '' : L('Reserve', '替补'))];
      if (!ready || !canEdit || players.length === STARTERS) return h('div', { class: 'bp-roster-row' }, children);
      return h('button', { class: 'bp-roster-row', 'data-bp-lineup': team + ':' + n, type: 'button',
        'aria-pressed': String(bp.swap[team] === n), onclick: () => {
          const previous = bp.swap[team];
          if (previous === n) delete bp.swap[team];
          else if (!previous || isStarter(previous) === isStarter(n)) bp.swap[team] = n;
          else {
            const from = isStarter(n) ? n : previous;
            const to = isStarter(n) ? previous : n;
            const next = numbers.map(number => number === from ? to : number);
            delete bp.swap[team];
            if (network) { void network.commandBP({ kind: 'opening', numbers: next }); return; }
            bp.opening[team] = next;
          }
          if (network) app.emit();
          else update(app, () => undefined);
        },
      }, children);
    }) : h('p', null, L('No players picked', '还未选人'))),
    ready && equipmentRow('rerolls'),
    ready && equipmentRow('suppressors'));
}

function stats(c: Card): string {
  return 'MA ' + c.ma + ' · ST ' + c.st + ' · AG ' + c.ag + '+ · PA ' + (c.pa === null ? '–' : c.pa + '+') + ' · AV ' + c.av + '+';
}

function playerPreview(card: Card) {
  const players = card.kind === 'star'
    ? card.stars.map(id => ({ profile: E.STAR_BY_ID[id], art: starArtIcon(id, 128) }))
    : [{ profile: E.findPosition(E.ROSTER_BY_ID[card.roster], card.position) ?? card, art: rosterArtIcon(card.roster, card.position, 128) }];
  return players.map(({ profile, art }) => h('article', { class: 'bp-profile' },
    h('div', { class: 'bp-profile-art' }, art ?? h('span', { class: 'bp-no-art' }, L('No portrait', '暂无立绘'))),
    h('div', { class: 'bp-profile-data' },
      h('h3', null, profile.name),
      h('p', { class: 'bp-keywords' }, 'keywords' in profile ? profile.keywords.join(' · ') : ''),
      h('dl', { class: 'bp-profile-stats' }, [
        ['MA', L('Movement', '移动'), profile.ma],
        ['ST', L('Strength', '力量'), profile.st],
        ['AG', L('Agility', '敏捷'), profile.ag + '+'],
        ['PA', L('Passing', '传球'), profile.pa === null ? '—' : profile.pa + '+'],
        ['AV', L('Armour', '护甲'), profile.av + '+'],
      ].map(([short, label, value]) => h('div', null, h('dt', { title: label }, short), h('dd', null, value)))),
      'rule' in profile && h('div', { class: 'bp-star-rule' }, h('b', null, profile.rule.name), h('p', null, profile.rule.summary)),
      h('div', { class: 'bp-profile-skills' }, profile.skills.length ? profile.skills.map(skill => {
        const def = E.SKILL_BY_ID[skill.id];
        return h('details', null, h('summary', null, E.skillName(skill)),
          def?.summary && h('p', null, def.summary));
      }) : h('p', null, L('No skills or traits', '无技能或特性'))))));
}

function pool(app: App, bp: BPWorkspace, network?: LanSession) {
  const s = bp.series;
  const step = currentStep(s)!;
  const ban = step.kind === 'ban', bench = step.kind === 'bench';
  const turn = bpTurnKey(s, E)!;
  if (!network && bp.clock?.turn !== turn) {
    bp.clock = { turn, deadline: Date.now() + BP_TURN_SECONDS * 1000 };
    save(bp);
  }
  const deadline = network ? network.bpDeadline : bp.clock!.deadline;
  const canAct = !network || (network.mySeat === step.team && network.status === 'online' && !network.busy);
  const clock = h('span', { class: 'bp-countdown', id: 'bp-timer', role: 'timer',
    'aria-label': L('Draft time remaining', '本手剩余时间') });
  const bar = h('progress', { class: 'bp-time-bar', max: BP_TURN_SECONDS * 1000, 'aria-hidden': 'true' });
  const kind = ban ? L('Ban', '禁用') : bench ? L('Buy a reserve', '选替补') : L('Pick', '选人');
  const list = h('div', { class: 'bp-pool-list', 'aria-label': L('Player pool', '球员选池'),
    onscroll: () => { bp.poolScroll = list.scrollTop; } });
  const preview = h('section', { class: 'bp-expanded', id: 'bp-preview', 'aria-label': L('Player profile', '球员资料') });
  const prompt = h('p');
  const lock = h('button', { class: 'btn primary', id: 'bp-lock', type: 'button', 'aria-keyshortcuts': 'Enter',
    onclick: () => {
      const id = bp.selected;
      if (!canAct || expireIfDue() || !id || choiceError(s, id)) return;
      bp.poolScroll = list.scrollTop;
      if (network) { void network.commandBP({ kind: 'choose', id }); return; }
      update(app, () => { choose(s, id); delete bp.selected; });
      document.getElementById('bp-search')?.focus({ preventScroll: true });
    },
  }, L('Lock in', '锁定'), h('kbd', null, '↵'));
  const select = (id: string) => {
    if (canAct && expireIfDue()) return;
    bp.selected = id;
    if (!network) save(bp);
    else if (canAct) network.previewBP(id);
    renderPreview();
    lock.focus({ preventScroll: true });
    if (lock.getBoundingClientRect().top < 0 || lock.getBoundingClientRect().bottom > window.innerHeight)
      lock.scrollIntoView({ block: 'nearest' });
  };
  function cancelPreview() {
    const card = list.querySelector<HTMLButtonElement>('[aria-pressed="true"]');
    delete bp.selected;
    if (!network) save(bp);
    else if (canAct) network.previewBP();
    renderPreview();
    (card ?? document.getElementById('bp-search'))?.focus({ preventScroll: true });
  }
  function renderPreview() {
    const card = bp.selected ? BP_BY_ID[bp.selected] : undefined;
    lock.disabled = !canAct || !card || !!choiceError(s, card.id);
    prompt.textContent = !canAct ? L('Waiting for the active coach', '等待当前教练操作') :
      card ? L('Awaiting confirmation', '待确认') : L('Select a player to preview', '选择球员查看资料');
    for (const button of list.querySelectorAll<HTMLButtonElement>('[data-bp-card]'))
      button.setAttribute('aria-pressed', String(button.dataset.bpCard === bp.selected));
    clear(preview);
    preview.hidden = !card;
    if (!card) return;
    preview.append(
      h('div', { class: 'bp-expanded-head' },
        h('span', null, card.kind === 'star' ? L('Star Player', '明星球员') : card.rosterName, ' · ', gp(card.cost)),
        h('button', { class: 'btn ghost small', id: 'bp-preview-close', type: 'button', 'aria-keyshortcuts': 'Escape', onclick: cancelPreview },
          L('Close', '收起'), h('kbd', null, 'Esc'))),
      h('div', { class: 'bp-profile-list' }, playerPreview(card)),
      !ban ? h('p', { class: 'bp-preview-cost' },
        L('Series balance after lock-in', '锁定后系列赛余额'), ' ', h('strong', null, gp(remaining(s, step.team) - card.cost))) :
        h('p', { class: 'bp-preview-cost' }, L('Banned in this game only', '仅本局禁用')));
  }
  const filters: Array<[Filter, string]> = [['all', L('All', '全部')], ['star', L('Stars', '明星')], ['position', L('Ordinary', '普通球员')]];
  function renderCards() {
    clear(list);
    const query = bp.search.trim().toLowerCase();
    const visible = BP_POOL.filter(c => (bp.filter === 'all' || bp.filter === c.kind) &&
      (!query || [c.name, c.kind === 'position' ? c.rosterName : '', c.id, c.id === FALLBACK_ID ? '鼻涕精线卫' : ''].join(' ').toLowerCase().includes(query)));
    for (const c of visible) {
      const why = choiceError(s, c.id);
      const label = s.locked.includes(c.id) ? L('Series lock', '全局锁定') :
        SIDES.some(t => s.bans[t].includes(c.id)) ? L('Banned this game', '本局被禁') :
        c.slots === 2 ? L('Pair · 2 players', '双人组合 · 占 2 位') : c.kind === 'position' ? c.rosterName : L('Star Player', '明星球员');
      list.appendChild(h('button', { class: 'bp-pool-item', type: 'button', 'data-bp-card': c.id, disabled: !!why,
        'aria-pressed': String(bp.selected === c.id), 'aria-controls': 'bp-preview', title: why ?? stats(c),
        onclick: () => select(c.id),
      }, h('span', { class: 'bp-pool-art', 'aria-hidden': 'true' }, (c.kind === 'star' ? starArtIcon(c.star) : rosterArtIcon(c.roster, c.position, 26)) ?? (c.line ? 'L' : 'P')),
        h('span', { class: 'bp-pool-label' }, h('b', null, c.name), h('small', null, label)), h('strong', null, gp(c.cost))));
    }
    if (!visible.length) list.append(h('p', null, L('No matching players', '没有找到球员')));
  }
  renderCards();
  renderPreview();
  const scroll = bp.poolScroll;
  if (scroll) queueMicrotask(() => { if (list.isConnected) list.scrollTop = scroll; });
  const root = h('section', { class: 'bp-pool', onkeydown: (event: KeyboardEvent) => {
    if (event.isComposing) return;
    if (event.key === 'Escape' && bp.selected) {
      event.preventDefault();
      cancelPreview();
    }
    if (event.key === 'Enter' && event.repeat) event.preventDefault();
  } },
    h('div', { class: 'bp-turn side-' + step.team, 'data-bp-step': step.kind, 'data-team': step.team, 'aria-live': 'polite' },
      h('h2', null, side(step.team) + ' · ' + kind),
      h('div', { class: 'bp-turn-meta' },
        h('span', null, bench ? L('Optional', '可跳过') : L('Phase ', '轮次 ') + (s.step >= 6 ? 2 : 1),
          ban ? '' : L(' · Slots left: ', ' · 剩余名额 ') + step.count), clock)),
    bar,
    h('div', { class: 'bp-filter-row' },
      h('input', { type: 'search', id: 'bp-search', value: bp.search, autocomplete: 'off',
        placeholder: L('Search players or teams', '搜索球员或球队'), 'aria-label': L('Search players or teams', '搜索球员或球队'),
        oninput: (event: Event) => { bp.search = (event.target as HTMLInputElement).value; bp.poolScroll = list.scrollTop = 0; renderCards(); } }),
      h('div', { class: 'bp-filters' }, filters.map(([filter, label]) => h('button', { class: 'btn small', type: 'button',
        'aria-pressed': String(bp.filter === filter), onclick: (event: Event) => { bp.filter = filter; bp.poolScroll = list.scrollTop = 0; renderCards();
          const siblings = (event.currentTarget as HTMLElement).parentElement!;
          for (const button of siblings.querySelectorAll('button')) button.setAttribute('aria-pressed', String(button === event.currentTarget)); },
      }, label)))),
    h('div', { class: 'bp-selection' },
      prompt,
      h('div', { class: 'bp-actions' },
        !ban && h('button', { class: 'btn small', id: 'bp-fallback', type: 'button',
          disabled: !!choiceError(s, FALLBACK_ID), onclick: () => select(FALLBACK_ID),
        }, L('Snotling · 15k', '鼻涕精 · 15k')),
        (ban || bench) && h('button', { class: 'btn small ghost', id: 'bp-pass', type: 'button', disabled: !canAct, onclick: () => {
          if (!canAct || expireIfDue()) return;
          if (network) { void network.commandBP({ kind: 'pass' }); return; }
          update(app, () => {
            if (ban) skipBan(s); else passBench(s);
            delete bp.selected;
          });
        } }, ban ? L('Skip ban', '跳过禁用') : L('Done buying', '结束补选')),
        lock)),
    preview,
    list);
  function expireIfDue() {
    if (deadline === null || Date.now() < deadline) return false;
    if (network) return true;
    if (root.isConnected && app.bp === bp && bpTurnKey(s, E) === turn) {
      const focused = root.contains(document.activeElement);
      update(app, () => {
        expireBPTurn(s, E, bp.selected);
        delete bp.selected;
      });
      app.toast(L('Draft time expired', '本手时间到'));
      if (focused) document.getElementById('bp-search')?.focus({ preventScroll: true });
    }
    return true;
  }
  function tick() {
    if (!root.isConnected) return;
    if (deadline === null) { clock.textContent = '—'; return; }
    const ms = Math.max(0, deadline - Date.now());
    const label = Math.ceil(ms / 1000) + 's';
    if (clock.textContent !== label) clock.textContent = label;
    clock.classList.toggle('bp-time-low', ms <= 5000);
    bar.value = ms;
    if (!expireIfDue()) setTimeout(tick, Math.min(200, ms));
  }
  queueMicrotask(tick);
  return root;
}

function networkDraft(app: App): LanSession | undefined {
  return app.lan?.bp && app.lan.status !== 'closed' ? app.lan : undefined;
}

function networkWorkspace(network: LanSession): BPWorkspace {
  const model = network.bp!;
  let view = network.bpView;
  if (!view || view.series.round !== model.series.round) {
    view = workspace(model.series, model.opening);
    network.bpView = view;
  } else if (view.series.phase !== model.series.phase ||
      bpTurnKey(view.series, E) !== bpTurnKey(model.series, E) ||
      view.series.stepUsed !== model.series.stepUsed) {
    delete view.selected;
    view.swap = {};
  }
  view.series = model.series;
  view.opening = model.opening;
  view.mode = model.mode;
  return view;
}

function chooseMode(app: App, bp: BPWorkspace, network?: LanSession) {
  const canChange = !network || (network.mySeat === 'A' && network.status === 'online' && !network.busy &&
    !network.bp?.ready.A);
  return h('div', { class: 'bp-mode-switch', 'aria-label': L('Who plays this game', '本局执教方式') },
    (['balanced', 'manual'] as const).map(mode => h('button', { class: 'btn small', type: 'button',
      'data-bp-mode': mode, 'aria-pressed': String(bp.mode === mode), disabled: !canChange,
      onclick: () => network ? void network.commandBP({ kind: 'mode', mode }) : update(app, () => { bp.mode = mode; }),
    }, mode === 'balanced' ? 'Balanced' : L('Manual', '手动对战'))));
}

export function renderBP(app: App): HTMLElement {
  const network = networkDraft(app);
  const bp = network ? networkWorkspace(network) : app.bp!;
  const s = bp.series;
  const champion = seriesWinner(s);
  const complete = s.phase === 'complete';
  const ready = h('section', { class: 'bp-intermission' }, h('h2', null, L('Ready for kick-off', '开球准备')),
    h('p', null, L('Tied games go to extra time, then a shoot-out if still tied.', '常规时间打平就打加时，加时仍平则踢点球。')),
    h('p', null, L('Click a starter and a reserve to exchange them.', '依次点击一名首发和一名替补即可互换。')),
    h('div', { class: 'bp-match-options' }, chooseMode(app, bp, network),
      network && h('span', { class: 'bp-connection' },
        side('A') + ' ' + (network.bp?.ready.A ? '✓' : '…') + ' · ' + side('B') + ' ' + (network.bp?.ready.B ? '✓' : '…'))),
    h('button', { class: 'btn primary', id: 'bp-start',
      disabled: !!network && (!network.mySeat || network.status !== 'online' || network.busy || network.bp!.ready[network.mySeat]),
      onclick: () => network ? void network.commandBP({ kind: 'ready' }) : play(app, bp),
    }, network ? L('Ready', '确认准备') : L('Play game', '开始本局')));
  const results = h('section', { class: 'bp-intermission', id: complete ? 'bp-complete' : undefined },
    h('h2', null, champion ? side(champion) + L(' win the series', '赢下系列赛') : L('Game complete', '本局结束')),
    h('div', { class: 'bp-result-list' }, s.results.map(r => h('div', { class: 'bp-result-row' },
      h('span', null, L('Game ', '第 ') + r.round + L('', ' 局')), h('b', null, r.score.A + ' – ' + r.score.B),
      h('span', null, side(r.winner) + L(' win', '获胜'), r.shootout ? L(' · Shoot-out ', ' · 点球 ') + r.shootout.A + '–' + r.shootout.B : ''),
      h('span', null, gp(r.spent.A) + ' / ' + gp(r.spent.B))))),
    h('p', null, side('A') + ' ' + gp(remaining(s, 'A')) + ' · ' + side('B') + ' ' + gp(remaining(s, 'B'))),
    complete && network ? h('button', { class: 'btn', onclick: () => openLan(app) }, L('Room options', '房间选项')) :
    complete ? h('button', { class: 'btn primary', id: 'bp-new', onclick: () => {
      app.bp = workspace(newSeries(randomSide()));
      save(app.bp);
      app.emit();
    } }, L('New series', '开始新系列赛')) :
    h('button', { class: 'btn primary', id: 'bp-next',
      disabled: !!network && (network.mySeat !== 'A' || network.status !== 'online' || network.busy),
      onclick: () => {
        if (network) { void network.commandBP({ kind: 'next' }); return; }
        update(app, () => {
          beginNextRound(s, s.round === 2 ? randomSide() : undefined);
          const mode = bp.mode;
          Object.assign(bp, workspace(s));
          bp.mode = mode;
          delete bp.selected;
        });
      },
    }, network && network.mySeat !== 'A' ? L('Waiting for host', '等待房主开启下一局') : L('Draft next game', '进入下一局 BP')));
  const playing = h('section', { class: 'bp-intermission' }, h('h2', null, L('Game in progress', '本局进行中')),
    network?.bp?.error ? h('p', { role: 'alert' }, network.bp.error) : null,
    network ? h('button', { class: 'btn primary', id: 'bp-return',
      disabled: !!network.bp?.error && (network.mySeat !== 'A' || network.status !== 'online'),
      onclick: () => network.bp?.error ? void network.commandBP({ kind: 'ready' }) : app.set({ screen: 'board' }),
    }, network.bp?.error ? L('Retry game', '重试本局') : L('Return to game', '返回本局')) :
    h('button', { class: 'btn primary', id: 'bp-return', onclick: () => {
      if (isBPBoard(app)) app.set({ screen: 'board' });
      else app.confirmModal(L('Restart this game?', '重新开始本局？'),
        L('The board is unavailable. Restart this game with the same roster and dice seed.', '当前棋盘无法恢复。可保留阵容、预算和骰子种子，从开球重新开始。'),
        L('Replay game', '重开本局'), () => play(app, bp, true), false);
    } }, L('Return to game', '返回本局')));
  const content = s.phase === 'draft' || s.phase === 'ready'
    ? h('div', { class: 'bp-layout' }, sidePanel(app, bp, 'A', network), s.phase === 'draft' ? pool(app, bp, network) : ready, sidePanel(app, bp, 'B', network))
    : s.phase === 'playing' ? playing : results;
  return h('main', { id: 'bp-series', class: 'bp-workspace' },
    h('header', { class: 'bp-header' }, h('div', null, h('h1', null, L('All-Star BO3', '全明星 BO3')),
      h('p', null, L('Sevens', '七人制') + ' · ' + (bp.mode === 'balanced' ? L('Balanced vs Balanced', 'Balanced 对 Balanced') : L('Manual play', '双方手动对战')))),
    h('div', { class: 'bp-series-score', 'aria-label': L('Series score', '系列赛比分') },
      h('span', { class: 'bp-blue' }, side('A')), h('b', null, s.wins.A + ' : ' + s.wins.B), h('span', { class: 'bp-red' }, side('B'))),
    h('div', { class: 'bp-game-strip' }, [1, 2, 3].map(n => {
      const played = s.results.find(r => r.round === n);
      return h('span', { class: played ? 'side-' + played.winner : '', 'aria-current': n === s.round ? 'step' : undefined },
        L('Game ' + n, '第 ' + n + ' 局') + (played ? ' · ' + played.score.A + '–' + played.score.B : ''));
    }))),
    network && h('div', { class: 'bp-network-strip' },
      h('strong', null, network.mySeat ? L('Your seat', '你的座位') + ' · ' + side(network.mySeat) : L('Spectator', '观战中')),
      h('span', { class: 'bp-connection' }, network.status === 'online' ? L('Connected', '房间已连接') : L('Reconnecting', '正在重连')),
      h('button', { class: 'btn small ghost', onclick: () => openLan(app) }, L('Network room', '联机房间'))),
    content,
    h('footer', { class: 'bp-footer' },
      h('span', null, L('7–11 players · ' + gp(RESERVE_COST) + ' held per future game', '名单 7–11 人 · 每个后续小局预留 ' + gp(RESERVE_COST))),
      h('button', { class: 'btn small ghost', type: 'button', onclick: () => app.set({ screen: 'home' }) }, L('Home', '首页'))));
}
