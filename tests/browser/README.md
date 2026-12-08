# Browser tests

Whole games in Chrome, driving the same table methods a tap uses. Online tests use a **fake
Firebase** (`mockfb/`, copied from Moe's Dominoes) so they need no internet and never touch the
real database. Code: © Corey J Ruff

## One-time setup

From the web folder:

```
npm install --no-save playwright
```

The tests use the Chrome already installed on your PC. (To use another browser: set `CHROME`
to its path.)

## Running

```
node tests/browser/game.mjs                 # Corey hosts, Lori joins: a whole 2-player game
node tests/browser/game.mjs 3               # 3 players: two people and a computer
LINK=local node tests/browser/game.mjs      # tabs linked directly instead of the fake Firebase
                                            #   (PowerShell: $env:LINK="local"; node tests/browser/game.mjs)
node tests/browser/drops.mjs                # all seven drop-out scenarios (about 4 minutes)
node tests/browser/drops.mjs hostClose      # just one
node tests/browser/solo.mjs                 # an ordinary single-player game still works
```

Each prints PASS/FAIL lines. A check with a time limit can occasionally fail on a busy PC; run it
again before worrying.

The fake Firebase: tabs share it through `localStorage` + `BroadcastChannel`. Like the real one it
drops empty values, refuses taking over someone else's room, runs `onDisconnect` when a tab closes
or "loses connection" (`window.__mockDrop()` / `window.__mockRestore()`), and catches a tab up on
missed messages when it reconnects.
