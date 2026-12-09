// A whole ordinary (not online) game against the computer, to check single-player still works.
// Run from the web folder:  node tests/browser/solo.mjs [players]
// Code: © Corey J Ruff
import { start, report, openPlayer, botStep } from './setup.mjs';

const players = Number(process.argv[2] || 2);
const env = await start({ mock: true, port: 9390 });
const checks = [];
try {
  const p = await openPlayer(env, 'Corey', '');
  const btn = await p.locator('.win.setup button.online-btn').textContent();
  const { ONLINE_ENABLED } = await import('../../js/online.js');
  checks.push([`Play Online button: "${btn}"`, ONLINE_ENABLED ? btn === 'Play Online' : /coming soon/.test(btn)]);
  if (players === 3) await p.locator('.win.setup .seg button', { hasText: '3' }).click();
  await p.locator('.win.setup button.deal').click();
  const before = await p.evaluate(() => app.stats.aggregate().games_played);
  const t0 = Date.now();
  let moves = 0;
  while (Date.now() - t0 < 5 * 60000 && !(await p.evaluate(() => table.engine.over))) { if (await botStep(p)) moves++; await p.waitForTimeout(40); }
  checks.push([`game finished (${moves} moves, ${Math.round((Date.now() - t0) / 1000)} s)`, await p.evaluate(() => table.engine.over)]);
  await p.waitForTimeout(500);
  checks.push(['stats recorded the game', (await p.evaluate(() => app.stats.aggregate().games_played)) === before + 1]);
  checks.push(['log still says "you"', await p.evaluate(() => table.engine.log.some((l) => /^You /.test(l) || / your /.test(l)))]);
} catch (err) {
  checks.push([`no crash: ${err.message.split('\n')[0]}`, false]);
} finally {
  const code = report(`Single-player game, ${players} players`, checks, env.errors);
  await env.close();
  process.exit(code);
}
