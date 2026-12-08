// People dropping out of online games, over the fake Firebase.
//   node tests/browser/drops.mjs [scenario]      (no scenario = all, one after another; about 4 minutes)
// Scenarios:
//   lobbyDrop     guest drops in the lobby                -> seat frees up
//   guestLeaves   guest quits with New Game               -> host: a computer takes her seat, game goes on
//   hostClose     host closes the tab mid-game            -> guest sees "Corey closed the game"
//   hostBlip      host drops, back in 8 s                 -> guest's notice, then clears; game continues
//   hostGone      host drops for good                     -> guest countdown, then "didn't come back"
//   guestBlip     guest drops, back in 8 s                -> host sees Offline, then Online; no prompt
//   guestReplace  guest drops; host lets a computer play  -> game finishes; guest told when back
// Code: © Corey J Ruff
import { start, report, openPlayer, botStep, hostAndJoin, clickButton } from './setup.mjs';

const ALL = ['lobbyDrop', 'guestLeaves', 'hostClose', 'hostBlip', 'hostGone', 'guestBlip', 'guestReplace'];
const which = process.argv[2] ? [process.argv[2]] : ALL;
const secs = (t0) => ((Date.now() - t0) / 1000).toFixed(1);
const winText = (p) => p.evaluate(() => [...document.querySelectorAll('.win')].map((w) => w.innerText).join(' | '));
const label = (p, seat) => p.evaluate((s) => window.table.seatLabel(s), seat);
const scores = (p) => p.evaluate(() => window.table.engine.players.map((x) => x.score).join('-'));
let failed = 0;

for (const [i, SCEN] of which.entries()) {
  const env = await start({ port: 9340 + i, mock: true });
  const checks = [];
  const ok = (n, v) => checks.push([n, !!v]);
  try {
    const host = await openPlayer(env, 'Corey', '?online=1');
    const guest = await openPlayer(env, 'Lori', '?online=1');
    await hostAndJoin(host, [guest]);
    const pages = [host, guest];
    const playFor = async (ms, who = pages) => {
      let n = 0; const t1 = Date.now();
      while (Date.now() - t1 < ms) {
        for (const p of who) if (await botStep(p).catch(() => '')) n++;
        await host.waitForTimeout(120);
      }
      return n;
    };

    if (SCEN === 'lobbyDrop') {
      await guest.evaluate(() => window.__mockDrop());
      const t0 = Date.now();
      await host.waitForFunction(() => !document.querySelector('.seat-row.guest'), null, { timeout: 8000 }).catch(() => {});
      ok(`host's lobby frees Lori's seat (${secs(t0)}s)`, !(await host.locator('.seat-row.guest').count()));
      ok('Start game goes back to disabled', await host.locator('.win button', { hasText: 'Start game' }).isDisabled());
    } else {
      await clickButton(host, 'Start game');
      await guest.waitForFunction(() => window.table.net && window.table.net.started, null, { timeout: 8000 });
      await playFor(6000);

      if (SCEN === 'guestLeaves') {
        await guest.evaluate(() => { app.newGame(); });
        await clickButton(guest, 'Yes');
        await host.waitForFunction(() => !window.table.engine.players[1].remote, null, { timeout: 8000 }).catch(() => {});
        ok(`host: a computer took Lori's seat (label "${await label(host, 1)}")`, (await label(host, 1)) === 'Medium');
        ok('guest is back at the New Game window, not online', await guest.evaluate(() => !app.net && !!document.querySelector('.win.setup')));
        const t1 = Date.now();
        while (Date.now() - t1 < 4 * 60000 && !(await host.evaluate(() => window.table.engine.over))) { await botStep(host); await host.waitForTimeout(80); }
        ok(`host's game finishes with the computer playing for Lori (${secs(t1)}s)`, await host.evaluate(() => window.table.engine.over));
      }

      if (SCEN === 'hostClose') {
        const t0 = Date.now();
        await host.close({ runBeforeUnload: true });
        await guest.waitForFunction(() => /closed the game/.test(document.body.innerText), null, { timeout: 8000 }).catch(() => {});
        ok(`guest told "Corey closed the game." (${secs(t0)}s)`, /Corey closed the game/.test(await winText(guest)));
        ok('guest is no longer online', await guest.evaluate(() => !app.net && !window.table.net));
      }

      if (SCEN === 'hostBlip' || SCEN === 'hostGone') {
        const t0 = Date.now();
        await host.evaluate(() => window.__mockDrop());
        await guest.waitForFunction(() => /Lost connection to Corey/.test(document.body.innerText), null, { timeout: 8000 }).catch(() => {});
        ok(`guest sees "Lost connection to Corey" (${secs(t0)}s)`, /Lost connection to Corey/.test(await winText(guest)));
        if (SCEN === 'hostBlip') {
          await guest.waitForTimeout(8000);
          await host.evaluate(() => window.__mockRestore());
          await guest.waitForFunction(() => !/Lost connection/.test(document.body.innerText), null, { timeout: 8000 }).catch(() => {});
          ok('notice clears when Corey comes back', !/Lost connection/.test(await winText(guest)));
          ok('game carries on afterwards', (await playFor(10000)) > 2);
          await guest.waitForTimeout(1500);
          ok('both screens agree on the scores', (await scores(host)) === (await scores(guest)));
        } else {
          await guest.waitForFunction(() => /didn't come back/.test(document.body.innerText), null, { timeout: 75000 }).catch(() => {});
          ok(`after the countdown: "Corey didn't come back" (${secs(t0)}s)`, /didn't come back/.test(await winText(guest)));
          ok('guest is no longer online', await guest.evaluate(() => !app.net));
        }
      }

      if (SCEN === 'guestBlip' || SCEN === 'guestReplace') {
        const t0 = Date.now();
        await guest.evaluate(() => window.__mockDrop());
        await host.waitForFunction(() => window.table.seatLabel(1) === 'Offline', null, { timeout: 8000 }).catch(() => {});
        ok(`host's table shows Lori as Offline (${secs(t0)}s)`, (await label(host, 1)) === 'Offline');
        if (SCEN === 'guestBlip') {
          await host.waitForTimeout(8000);
          await guest.evaluate(() => window.__mockRestore());
          await host.waitForFunction(() => window.table.seatLabel(1) === 'Online', null, { timeout: 8000 }).catch(() => {});
          ok('back to Online when she returns', (await label(host, 1)) === 'Online');
          await host.waitForTimeout(14000);
          ok('no "lost connection" question after she came back', !/lost connection/.test(await winText(host)));
          ok('game carries on with Lori', (await playFor(10000)) > 2);
          await guest.waitForTimeout(1500);
          ok('both screens agree on the scores', (await scores(host)) === (await scores(guest)));
        } else {
          const t1 = Date.now();
          while (Date.now() - t1 < 40000 && !/Computer plays for Lori/.test(await winText(host))) { await botStep(host); await host.waitForTimeout(300); }
          ok(`host asked "Computer plays for Lori" (${secs(t0)}s after the drop)`, /Computer plays for Lori/.test(await winText(host)));
          await clickButton(host, 'Computer plays for Lori');
          await host.waitForTimeout(500);
          ok(`her seat now shows a computer level ("${await label(host, 1)}")`, (await label(host, 1)) === 'Medium');
          await guest.evaluate(() => window.__mockRestore());
          await guest.waitForFunction(() => /away too long/.test(document.body.innerText), null, { timeout: 8000 }).catch(() => {});
          ok('when Lori comes back she is told a computer took her seat', /away too long/.test(await winText(guest)));
          const t2 = Date.now();
          while (Date.now() - t2 < 4 * 60000 && !(await host.evaluate(() => window.table.engine.over))) { await botStep(host); await host.waitForTimeout(80); }
          ok(`host's game finishes (${secs(t2)}s)`, await host.evaluate(() => window.table.engine.over));
        }
      }
    }
  } catch (err) {
    ok(`no crash: ${err.message.split('\n')[0]}`, false);
  }
  if (report(SCEN, checks, env.errors)) failed++;
  await env.close();
}
process.exit(failed ? 1 : 0);
