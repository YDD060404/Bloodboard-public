// Compare mobile density against a supplied build using a local deterministic fixture.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { launchTestBrowser } from './ui-helpers.mjs';

const web = resolve(process.env.BB_WEB_DIR || 'dist/web');
const output = resolve(process.env.BB_DENSITY_OUT || join(tmpdir(), 'bb-density-qa'));
const label = process.env.BB_DENSITY_LABEL || 'current';
const target = process.env.BB_DENSITY_URL || pathToFileURL(join(web, 'index.html')).href;
const readOnly = new URL(target).protocol === 'https:' || process.env.BB_DENSITY_READ_ONLY === '1';
const checkLayout = process.env.BB_DENSITY_ASSERT === '1';
const sizes = [
  ['reference', 667, 315],
  ['wide-short', 844, 330],
  ['wide', 844, 390],
  ['portrait', 390, 844],
  ['small-portrait', 320, 568],
];
mkdirSync(output, { recursive: true });

async function openFixture(page) {
  await page.goto(target, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.bloodboard && window.BloodboardEngine);
  const build = await page.evaluate(() => {
    const engine = window.BloodboardEngine;
    const teamA = engine.newTeamDef('league', 'human', 'Home', 'qa-a', 'sevens');
    const teamB = engine.newTeamDef('league', 'orc', 'Away', 'qa-b', 'sevens');
    for (const [team, roster] of [[teamA, 'human'], [teamB, 'orc']]) {
      for (let i = 0; i < 7; i++) team.players.push(engine.playerFromRoster(engine.ROSTER_BY_ID[roster], 'lineman', i + 1, `${team.id}-${i}`));
      engine.setVeteran(team, team.players[0].id);
    }
    const match = engine.createMatch('league', teamA, teamB, { rules: 'full' }, 248);
    return { rulesHash: engine.BUILD_FINGERPRINT?.rulesHash, leagueOk: match.ok, leagueErrors: match.errors };
  });
  assert.ok(build.rulesHash, 'loaded engine must expose its rulesHash');
  assert.equal(build.leagueOk, true, `Sevens League match: ${JSON.stringify(build.leagueErrors)}`);
  console.log('Loaded rulesHash:', build.rulesHash, '; Sevens League match: OK');
  await page.evaluate(natural => {
    const app = window.bloodboard;
    const engine = window.BloodboardEngine;
    const teamA = engine.buildTeam('tombKings', { format: 'sevens', play: 'exhibition', id: 'tombs', name: 'Tomb Kings' });
    const teamB = engine.buildTeam('bretonnian', { format: 'sevens', play: 'exhibition', id: 'brets', name: 'Bretonnian' });
    const result = engine.createMatch('tournament', teamA, teamB, { format: 'sevens', rules: 'full' }, 42);
    if (!result.ok) throw new Error(JSON.stringify(result.errors));
    const game = result.state;
    game.phase = 'play';
    game.turn.active = 'A';
    game.turn.activation = null;
    game.pending = null;
    game.rng = { seed: 42, counter: 0 };
    game.teams.A.rerolls = 0;
    game.teams.A.turn = 2;
    game.teams.B.turn = 2;
    for (const team of ['A', 'B']) {
      const players = game.players.filter(p => p.team === team);
      players.forEach((player, index) => {
        player.location = index < 7 ? 'pitch' : 'reserves';
        player.pos = index < 7 ? { x: team === 'A' ? 6 : 13, y: 2 + index } : null;
        player.stance = 'standing';
        player.activated = false;
      });
    }
    const player = game.players.find(p => p.team === 'A' && p.pos);
    player.ma = 1;
    player.skills = [];
    game.ball = { kind: 'none' };
    app.openBoard(game, { kind: 'match', matchKind: 'exhibition' }, { docName: 'Density test' });
    app.st.pauseDice = true;
    if (!natural) {
      app.st.pitchOrientation = 'horizontal';
      app.st.pitchFit = false;
      app.st.pitchZoom = 1;
    }
    app.emit();
    app.runSimple({
      kind: 'playerAction', playerId: player.id, action: 'move',
      path: [{ to: { x: 7, y: 2 }, kind: 'step' }, { to: { x: 8, y: 2 }, kind: 'step' }],
    });
  }, process.env.BB_DENSITY_VIEW === 'natural');
  await page.waitForTimeout(800);
  return build;
}

async function measureLayout(page) {
  return page.evaluate(() => {
    const rect = element => {
      if (!element) return null;
      const box = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      return { x: box.x, y: box.y, width: box.width, height: box.height,
        visible: style.visibility !== 'hidden' && style.display !== 'none', text: element.textContent?.trim().slice(0, 150) };
    };
    const host = document.querySelector('.pitchhost');
    const svg = host?.querySelector('svg');
    const hostBox = host?.getBoundingClientRect();
    const svgBox = svg?.getBoundingClientRect();
    const viewBox = svg?.viewBox.baseVal;
    const scale = svgBox && viewBox ? Math.min(svgBox.width / viewBox.width, svgBox.height / viewBox.height) : 0;
    const intersection = hostBox && svgBox ? {
      width: Math.max(0, Math.min(hostBox.right, svgBox.right, innerWidth) - Math.max(hostBox.left, svgBox.left, 0)),
      height: Math.max(0, Math.min(hostBox.bottom, svgBox.bottom, innerHeight) - Math.max(hostBox.top, svgBox.top, 0)),
    } : null;
    const game = window.bloodboard.game;
    return {
      phase: game.phase, variant: game.variant, teams: [game.teams.A.name, game.teams.B.name],
      playback: window.bloodboard.playbackActive(), host: rect(host), pitch: rect(svg), intersection,
      viewRotation: svg?.dataset.viewRotation, homeTeam: svg?.dataset.homeTeam,
      cell: 34 * scale, visibleCells: intersection ? { x: intersection.width / (34 * scale), y: intersection.height / (34 * scale) } : null,
      continue: rect(document.querySelector('#tray-continue')), tray: rect(document.querySelector('.trayhost')),
      tools: rect(document.querySelector('.pitchtools')), menu: rect(document.querySelector('#phone-menu-toggle')),
      tabs: rect(document.querySelector('.phone-panes')), score: rect(document.querySelector('.scorewrap')), rng: game.rng,
    };
  });
}

async function checkNavigation(page) {
  const interactions = {};
  for (const pane of ['rail', 'log', 'pitch']) {
    try {
      const tab = page.locator(`.phone-panes [data-pane=${pane}]`);
      await tab.tap({ timeout: 1500 });
      interactions[pane] = await tab.getAttribute('aria-pressed') === 'true';
    } catch { interactions[pane] = false; }
  }
  try {
    const menu = page.locator('#phone-menu-toggle');
    await menu.tap({ timeout: 1500 });
    interactions.menu = await menu.getAttribute('aria-expanded') === 'true';
    if (!await page.locator('#pitch-fit').isVisible()) await menu.tap();
    await page.locator('#pitch-fit').tap({ timeout: 1500 });
    interactions.fit = await page.evaluate(() => window.bloodboard.st.pitchFit);
    if (!await page.locator('#pitch-fit').isVisible()) await menu.tap();
    await page.locator('#pitch-fit').tap({ timeout: 1500 });
    if (await menu.getAttribute('aria-expanded') === 'true') await menu.tap();
  } catch { interactions.menu = false; interactions.fit = false; }
  return interactions;
}

async function fullyVisible(page, selector) {
  return page.locator(selector).evaluate(element => {
    const box = element.getBoundingClientRect();
    const host = element.closest('.trayhost')?.getBoundingClientRect();
    return box.width > 0 && box.height > 0 && box.left >= 0 && box.right <= innerWidth &&
      box.top >= 0 && box.bottom <= innerHeight && (!host || box.top >= host.top && box.bottom <= host.bottom);
  });
}

async function checkCompactLayout(page, name, interactions) {
  assert.ok(await fullyVisible(page, '.traydice .die'), 'actual die fully visible');
  assert.ok(await fullyVisible(page, '#tray-continue'), 'Continue fully visible without scrolling');
  assert.equal(await page.locator('.traydice .die').getAttribute('title'), 'D6: 5');
  assert.match(await page.locator('.traytext').first().innerText(), /成功/, 'dice result is translated');

  const options = page.locator('#tray-options');
  await options.tap();
  assert.equal(await options.getAttribute('aria-expanded'), 'true');
  for (const selector of ['#tray-end-turn', '#pause-dice-toggle', '#anim-toggle']) {
    assert.ok(await page.locator(selector).isVisible(), `${selector} in action details`);
  }
  assert.ok(await page.getByRole('button', { name: /显示剩余结果|Show the rest/ }).isVisible());
  await page.screenshot({ path: join(output, `${label}-${name}-options.png`) });
  await options.tap();

  const score = page.locator('#score-strip-toggle');
  await score.tap();
  assert.equal(await score.getAttribute('aria-expanded'), 'true');
  assert.ok(await page.locator('#score-details .sb-weather').isVisible());
  assert.match(await page.locator('#score-details .sb-weather').innerText(), /理想|Perfect/);
  assert.match(await page.locator('#score-details').innerText(), /0:00/);
  await page.screenshot({ path: join(output, `${label}-${name}-score.png`) });
  await score.tap();
  assert.equal(await score.getAttribute('aria-expanded'), 'false');

  for (const key of ['rail', 'log', 'pitch', 'menu', 'fit']) assert.equal(interactions[key], true, `${key} touch works`);
  const before = await page.evaluate(() => document.querySelector('.trayhost').scrollTop);
  const button = await page.locator('#tray-continue').boundingBox();
  await page.touchscreen.tap(button.x + button.width / 2, button.y + button.height / 2);
  await page.waitForTimeout(100);
  assert.equal(await page.evaluate(() => window.bloodboard.playbackActive()), false, 'Continue direct tap advances playback');
  assert.equal(await page.evaluate(() => document.querySelector('.trayhost').scrollTop), before, 'Continue needed no scroll');
  interactions.asserted = true;
  interactions.continue = true;
}

const browser = await launchTestBrowser();
const results = [];
try {
  for (const [name, width, height] of sizes) {
    const context = await browser.newContext({ viewport: { width, height }, screen: { width, height }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
    let blockedWrites = 0;
    if (readOnly) {
      await context.route('**/*', async route => {
        if (!['GET', 'HEAD'].includes(route.request().method())) {
          blockedWrites++;
          await route.abort('blockedbyclient');
        } else await route.continue();
      });
    }
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    try {
      const build = await openFixture(page);
      if (readOnly) {
        const before = blockedWrites;
        await page.evaluate(() => fetch('/__density_write_block_check__', { method: 'POST' }).catch(() => null));
        assert.equal(blockedWrites, before + 1, 'read-only route blocks a POST before network access');
      }
      const data = await measureLayout(page);
      await page.screenshot({ path: join(output, `${label}-${name}.png`) });
      const interactions = await checkNavigation(page);
      if (checkLayout) await checkCompactLayout(page, name, interactions);
      if (!interactions.asserted) {
        try {
          await page.locator('#tray-continue').tap({ timeout: 2500 });
          interactions.continue = !await page.evaluate(() => window.bloodboard.playbackActive());
        } catch (error) {
          interactions.continue = false;
          interactions.continueError = error.message.slice(0, 150);
        }
      }
      if (checkLayout) {
        if (process.env.BB_DENSITY_VIEW === 'natural') {
          assert.equal(data.homeTeam, 'A', 'local fixture follows its active coach');
          assert.equal(Number(data.viewRotation), height > width ? -90 : 180, 'natural view puts the coach end at bottom or right');
        }
        for (const key of ['rail', 'log', 'pitch', 'menu', 'fit', 'continue']) assert.equal(interactions[key], true, `${name} ${key}`);
        assert.equal(errors.length, 0, 'no page errors');
      }
      results.push({ name, width, height, build, blockedWrites, ...data, interactions, errors });
      console.log(name, JSON.stringify({ intersection: data.intersection, visibleCells: data.visibleCells, continue: data.continue, interactions, errors }));
    } catch (error) {
      process.exitCode = 1;
      results.push({ name, error: error.message, errors });
      console.error(name, error.message);
    } finally {
      await context.close();
    }
  }
} finally {
  await browser.close();
  writeFileSync(join(output, `${label}.json`), JSON.stringify({ target, readOnly, results }, null, 2));
}
