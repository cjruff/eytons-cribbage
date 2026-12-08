// Two (or three) tabs play a whole online game of cribbage against each other.
// Run from the web folder:  node tests/browser/game.mjs [players]      (2 or 3; 3 = two people + a computer)
//   LINK=local node tests/browser/game.mjs   tabs linked directly instead of the fake Firebase
// Code: © Corey J Ruff
import { start, report, openPlayer, botStep, hostAndJoin, clickButton } from './setup.mjs';

const players = Number(process.argv[2] || 2);
const local = process.env.LINK === 'local';
const env = await start({ mock: !local });
const q = local ? '?online=local' : '?online=1';
const checks = [];
try {
  const host = await openPlayer(env, 'Corey', q);
  const guest = await openPlayer(env, 'Lori', q);
  const before = await guest.evaluate(() => app.stats.aggregate().games_played);
  await hostAndJoin(host, [guest], { players });
  await clickButton(host, 'Start game');
  await guest.waitForFunction(() => window.table && table.net && table.net.started && table.engine.n > 0, null, { timeout: 15000 });
  checks.push(['guest sees the game start', true]);
  const label = await guest.evaluate(() => table.seatLabel(0));
  checks.push([`guest sees the host as "Online" (got "${label}")`, label === 'Online']);

  const t0 = Date.now();
  let moves = 0;
  while (Date.now() - t0 < 8 * 60 * 1000) {
    const over = await Promise.all([host, guest].map((p) => p.evaluate(() => !!(table.engine && table.engine.over))));
    if (over.every(Boolean)) break;
    for (const p of [host, guest]) if (await botStep(p)) moves++;
    await host.waitForTimeout(60);
  }
  const hs = await host.evaluate(() => ({ scores: table.engine.players.map((p) => p.score), hands: table.engine.handsPlayed, winner: table.engine.winner, log: table.engine.log.slice(-10) }));
  const gs = await guest.evaluate(() => ({ scores: table.engine.players.map((p) => p.score), hands: table.engine.handsPlayed, winner: table.engine.winner, log: table.engine.log.slice(-10), over: table.engine.over }));
  checks.push([`game finished on both devices (${moves} moves, ${hs.hands} hands, ${Math.round((Date.now() - t0) / 1000)} s)`, gs.over && hs.winner !== null]);
  checks.push([`same scores on both (${hs.scores.join('-')})`, JSON.stringify(hs.scores) === JSON.stringify(gs.scores) && hs.winner === gs.winner]);
  checks.push(['same game log on both', JSON.stringify(hs.log) === JSON.stringify(gs.log)]);
  await guest.waitForTimeout(500);
  const after = await guest.evaluate(() => app.stats.aggregate().games_played);
  checks.push([`guest's stats recorded the game (${before} -> ${after})`, after === before + 1]);
  const res = await guest.evaluate(() => !!document.querySelector('.win.results') || table.overlay === 'gameover');
  checks.push(['guest sees the results', res]);
} catch (err) {
  checks.push([`no crash: ${err.message.split('\n')[0]}`, false]);
} finally {
  const code = report(`Online game, ${players} players, ${local ? 'tabs linked directly' : 'fake Firebase'}`, checks, env.errors);
  await env.close();
  process.exit(code);
}
