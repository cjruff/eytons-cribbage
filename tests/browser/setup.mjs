// Shared setup for the browser tests: serves the game from this project folder,
// starts Chrome, and (optionally) swaps Firebase for the fake one in ./mockfb.
// Code: © Corey J Ruff
import { chromium } from 'playwright';
import http from 'http';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = process.env.ROOT || path.resolve(HERE, '..', '..');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
  '.webp': 'image/webp', '.png': 'image/png', '.webmanifest': 'application/json', '.json': 'application/json' };

/** Start a web server and a browser. mock: true = use the fake Firebase. */
export async function start({ port = 9310, mock = true, viewport = { width: 1100, height: 700 } } = {}) {
  const server = http.createServer((req, res) => {
    const u = decodeURIComponent(req.url.split('?')[0]);
    const file = path.join(ROOT, u === '/' ? 'index.html' : u);
    if (!file.startsWith(ROOT)) { res.writeHead(403); return res.end(); }
    fs.readFile(file, (err, data) => {
      if (err) { res.writeHead(404); return res.end(); }
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
      res.end(data);
    });
  });
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  // Uses your installed Chrome. Set CHROME=<path to chrome> to pick another browser.
  const browser = await chromium.launch(process.env.CHROME
    ? { executablePath: process.env.CHROME, args: ['--no-proxy-server'] }
    : { channel: 'chrome', args: ['--no-proxy-server'] });
  const ctx = await browser.newContext({ viewport });
  if (mock) {
    await ctx.route(/https:\/\/www\.gstatic\.com\/firebasejs\/.*/, (route) => route.fulfill({
      status: 200, contentType: 'text/javascript',
      body: fs.readFileSync(path.join(HERE, 'mockfb', route.request().url().split('/').pop())),
    }));
  }
  const errors = [];
  const watch = (page, who) => {
    page.on('pageerror', (e) => errors.push(`${who}: ${e.message}`));
    page.on('console', (m) => { if (m.type() === 'error' && !/404|Failed to load/.test(m.text())) errors.push(`${who}: ${m.text()}`); });
  };
  return {
    browser, ctx, errors, watch,
    base: `http://127.0.0.1:${port}/`,
    async close() { await browser.close(); server.close(); },
  };
}

/** Report checks the same way in every test. Returns the exit code. */
export function report(title, checks, errors) {
  console.log(`== ${title}`);
  for (const [name, ok] of checks) console.log(`${ok ? 'PASS' : 'FAIL'} ${name}`);
  console.log(errors.length ? 'PAGE ERRORS:\n' + [...new Set(errors)].slice(0, 10).join('\n') : 'no page errors');
  return checks.every(([, ok]) => ok) && !errors.length ? 0 : 1;
}


/** Open the game in a new tab as player `name` (a new profile), ready at the New Game window. */
export async function openPlayer(env, name, query) {
  const p = await env.ctx.newPage();
  env.watch(p, name);
  await p.goto(env.base + 'index.html' + query);
  await p.waitForFunction(() => window.app && document.querySelector('.win'));
  // "Who's playing?": add this player, like a person would
  await p.locator('.win input').first().fill(name);
  await p.locator('.win button', { hasText: 'Add player' }).click();
  await p.waitForSelector('.win.setup');
  await p.evaluate(() => app.updateSettings({ speed: 'Fast' }));
  return p;
}

/** Click a button (by its text) in the top window. */
export async function clickButton(p, text) {
  await p.locator('.win', { hasText: text }).last().locator('button', { hasText: text }).first().click();
}

/**
 * One move for this device, if it has one, through the same table methods a tap uses.
 * Returns what it did ('' = nothing to do).
 */
export async function botStep(p) {
  return p.evaluate(() => {
    const t = window.table, e = t.engine;
    if (!e || e.over || t.overlay) return '';
    if (document.querySelector('.win') && !document.querySelector('.win.youlose')) return '';
    if (e.phase === 'cutdeal') {
      if (t.cutStage === 'pick' && !t.sent) {
        const taken = new Set(e.cutPicks.values());
        const free = [...Array(e.cutDeck.length).keys()].filter((i) => !taken.has(i));
        t.humanCut(free[Math.floor(Math.random() * free.length)]);
        return 'cut';
      }
      if ((t.cutStage === 'done' || t.cutStage === 'tie')) {
        const st = t._gateState();
        if (st && st.mine) return '';
        t.primaryAction(); return 'continue';
      }
      return '';
    }
    if (e.phase === 'discard' && !t.busy && !t.sent && !e.hasDiscarded(e.human)) {
      const mine = e.players[e.human].hand;
      if (mine.length < e.nDiscard) return '';
      t.selected = new Set();
      for (const c of mine.slice(0, e.nDiscard)) t.toggleSelect(c);
      t.doDiscard();
      return 'discard';
    }
    const a = t.myAwait();
    if (a === 'play' && !t.busy) { t.humanPlay(e.legal(e.human)[0]); return 'play'; }
    if (a === 'go' && !t.busy) { t.humanGo(); return 'go'; }
    if (e.phase === 'show' && !t.hideTotal) {
      const st = t._gateState();
      if (st && st.mine) return '';
      t.primaryAction(); return 'continue';
    }
    return '';
  });
}

/** Host a game on page h; guests join it.  Returns the room code once everyone is in the lobby. */
export async function hostAndJoin(h, guests, { players = 2 } = {}) {
  if (players === 3) await h.locator('.win.setup .seg button', { hasText: '3' }).click();
  await h.locator('.win.setup button.online-btn').click();
  await clickButton(h, 'Host a game');
  await h.waitForFunction(() => /^[A-Z]{4}$/.test(document.querySelector('.room-code')?.textContent || ''));
  const code = await h.locator('.room-code').textContent();
  for (const g of guests) {
    await g.locator('.win.setup button.online-btn').click();
    await clickButton(g, 'Join a game');
    await g.locator('input.code-input').fill(code);
    await g.locator('.win button', { hasText: 'Join' }).last().click();
    await g.waitForSelector('.wait-host', { timeout: 15000 });
  }
  await h.waitForFunction((n) => document.querySelectorAll('.seat-row.guest').length === n, guests.length);
  return code;
}
