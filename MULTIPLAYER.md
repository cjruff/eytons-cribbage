# Eyton's Cribbage — online play

Code: © Corey J Ruff

How Play Online works, how it's set up, how to test it, and what we learned (December 2026).
It follows the same design as Moe's Dominoes (see that project's `MULTIPLAYER.md`).

## How it works

- **The host's device runs the real game** (`ui/table.js` and `engine.js`, as in single-player).
  Everyone else is a guest.
- **Moves are plain data** ("actions"), checked and applied by `engine.apply(seat, action)`:
  `{ type: 'cut', index }`, `{ type: 'discard', cards }`, `{ type: 'play', card }`, `{ type: 'go' }`.
  A move that isn't allowed changes nothing, and the guest's view is re-sent.
- **`{ type: 'ready', gate }`** is the one table-level action: online, **Deal**, **Cut Again**,
  **Continue** and **Next Hand** wait until every person has pressed them ("Waiting for Lori").
  Computers never hold anyone up.
- **After every change, the host sends each guest a "view"** (`engine.viewFor(seat)`): only what
  that seat may see. Other hands and the crib are `-1` (so the number of cards still shows);
  other players' kept cards appear once pegging is over (they've all been played by then); the
  crib appears when it is counted; only picked cards of the cut deck are shown.
- **Guests run a copy** (`CribbageEngine.fromView`, then `loadView` for each new view). A guest's
  game never deals, cuts or plays for anyone.
- **Medals, stats and thought bubbles on guests:** each view comes with the game events since the
  last one, each with the view *at that moment*. The guest replays them into its own copy, so its
  own achievements tracker and personalities see exactly what they would have seen on the host.
  Each person's stats numbers (hands counted, pegging points...) are kept per seat on the host
  (`engine.tallies`) and sent in their view.
- **Crib discards happen at the same time.** The host waits until every seat has discarded
  (`engine.discard` moves to the cut only when all have); "Waiting for Lori to choose crib cards".
- **Cut for deal**: people pick their own card in any order; computers pick after you.
- **Seats:** `human` = the person on this device; `remote` = a person on another device. On a
  guest's device the host is `remote`. Online games are filed in stats under the strongest
  *computer* opponent's level, or Medium if everyone is a person; family names (e.g. a real
  "Lori") also count in the "vs Lori" records.
- **The log names everyone online** ("Lori plays 5♥") because everyone reads it. Discards are
  logged without the cards.

## Files

| File | What it does |
|---|---|
| `js/online.js` | The switch (`ONLINE_ENABLED`), room codes, device ids, the links, `HostRoom`, `GuestRoom` (copied from Dominoes; own database area and storage keys) |
| `js/online-ui.js` | Play Online / lobby / join windows, `NetGame` (publishing views, drop-outs, the guest's "lost connection" countdown) |
| `js/engine.js` | `remote` seats, `tallies`, `discard()`, `seatPlay()`, `seatGo()`, `apply()`, `viewFor()`, `loadView()`, `fromView()` |
| `js/ui/table.js` → "online play" section | `remoteMove()`, `takeOver()`, `applyView()`, the Continue gate, `myAwait()` |
| `js/app.js` | Starting/leaving online games, photos from the lobby |
| `js/ui/dialogs.js` | The **Play Online** button and the 5-tap unlock on the New Game window |
| `tests/online.test.js` | Moves as text == direct calls; no view leaks a card; a guest's copy earns the same medals and stats |
| `tests/browser/` | Whole games in Chrome (two tabs), drop-outs, and a single-player check (see its README) |

## Messages

Same as Dominoes. All carry `t` (type) and `from` (the sender's device id); some carry `to`.

| `t` | From → to | Meaning |
|---|---|---|
| `join` | guest → host | name, photo; also used to rejoin after a reload |
| `lobby` | host → all | seats (with photos), settings, started |
| `full` | host → guest | game full or already started |
| `view` | host → one guest | `seat`, `view` (with `view.table`: cut stage and Continue gate), `events` |
| `move` | guest → host | `action` |
| `leave` | guest → host | left on purpose (a computer takes the seat) |
| `replaced` | host → guest | you were away too long; a computer has your seat |
| `end` | host → all | the host closed the game |

A view is about 1.5 KB; pictures travel once, in the lobby.

## Firebase (project `latent-image-development`)

Cribbage uses the **same project and the same Realtime Database** as Dominoes. Nothing new to
create: the web app config, anonymous sign-in and the GitHub Pages domain are already set up.
Cribbage rooms live under `cribbage/rooms/<CODE>`; Dominoes keeps `rooms/<CODE>`, so the two
games can never pick up each other's room codes.

```
cribbage/rooms/<CODE>/owner        the host's sign-in id
cribbage/rooms/<CODE>/created
cribbage/rooms/<CODE>/msgs/<id>    { uid, d: "<message as JSON>" }   (append-only)
cribbage/rooms/<CODE>/present/<deviceId> = true                       (while connected)
```

**Realtime Database → Rules** (both games; replace everything there with this, then **Publish**):

```json
{
  "rules": {
    "rooms": {
      "$code": {
        ".read": "auth != null",
        ".write": "auth != null && (data.exists() ? data.child('owner').val() === auth.uid : newData.child('owner').val() === auth.uid)",
        "msgs": {
          "$id": {
            ".write": "auth != null && !data.exists() && root.child('rooms').child($code).child('owner').exists()",
            ".validate": "newData.child('uid').val() === auth.uid && newData.child('d').isString() && newData.child('d').val().length < 200000"
          }
        },
        "present": {
          "$device": {
            ".write": "auth != null && root.child('rooms').child($code).child('owner').exists()",
            ".validate": "!newData.exists() || newData.val() === true"
          }
        }
      }
    },
    "cribbage": {
      "rooms": {
        "$code": {
          ".read": "auth != null",
          ".write": "auth != null && (data.exists() ? data.child('owner').val() === auth.uid : newData.child('owner').val() === auth.uid)",
          "msgs": {
            "$id": {
              ".write": "auth != null && !data.exists() && root.child('cribbage').child('rooms').child($code).child('owner').exists()",
              ".validate": "newData.child('uid').val() === auth.uid && newData.child('d').isString() && newData.child('d').val().length < 200000"
            }
          },
          "present": {
            "$device": {
              ".write": "auth != null && root.child('cribbage').child('rooms').child($code).child('owner').exists()",
              ".validate": "!newData.exists() || newData.val() === true"
            }
          }
        }
      }
    }
  }
}
```

## Turning it on and off

- `ONLINE_ENABLED` in `js/online.js`: `false` now (the New Game window shows
  "Play Online - coming soon"). Set it to `true` to open it to everyone.
- While `false`, testers unlock it per device by opening the page once with `?online=1`, or by
  tapping the **Code: © Corey J Ruff** line on the New Game window 5 times (for home-screen apps).
  5 more taps turn it off again.
- After changing any game file, run `python tools/build_sw.py` (offline copy), as always.

## Drop-outs

| What happens | What people see |
|---|---|
| Host closes the app/tab | Guests: "Corey closed the game." |
| Host's connection drops | Guests: "Lost connection to Corey", 60-second countdown, **Leave game**. Back in time: play carries on. |
| Guest leaves (New Game / Switch Player / Quit, after a confirm) | Host: "Lori left - a computer player takes over" |
| Guest's connection drops | Host: Lori shows **Offline**; after 20 s: **Computer plays for Lori** / **Keep waiting**. If she returns after a computer took over: "You were away too long..." |
| Guest drops in the lobby | Their seat opens up again |
| Game over | Everyone sees their own results; the room closes when the host starts a new game |

## Testing

```
npm test                              # all unit tests, including tests/online.test.js
node --test tests/online.test.js      # just the online ones (a few seconds)
```

Browser tests (need `npm install --no-save playwright` once, and Chrome): see `tests/browser/README.md`.

By hand on one PC: Live Server, then the game in two different browsers (e.g. Edge hosts, Chrome
joins) with `?online=1`, each with its own player. **Ctrl+F5** both after changes. On the guest's
screen the host's score card should say **Online**; if it says a skill level, that tab is running
old code.

## Known limits

- Anyone in a room could read every view with browser developer tools (fine for family games).
- The game lives on the host's device; if the host's app closes for good, the game ends.
- "Count your own hand" (manual count) works for the host only; guests see the count.
- A guest who reloads can rejoin with the same code (same tab); a closed phone app can't take its
  seat back once a computer has it.

## Lessons learned (Cribbage)

- **Dominoes' design carried over**: `online.js` changed only in names; the work was in the engine
  (more than one person) and the table (waiting for people instead of assuming the next step).
- **"It's someone's turn" isn't "it's my turn"**: the engine now waits for any person
  (`awaiting`), so the table checks `myAwait()` (turn === this device's seat) before showing
  "Your turn".
- **Replay events with the view of that moment.** The achievements read the game while each event
  happens; replaying events against the final view would count things wrongly. A test proves the
  guest's medals match a tracker on the real game.
- **Don't log hidden cards online.** "You put 5♥ 5♣ in Lori's crib" was fine alone, but the log is
  sent to everyone.
- **One branch.** Online play stays behind `ONLINE_ENABLED = false` on `main`, so the live game
  never changes until it's switched on.
