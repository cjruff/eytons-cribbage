// Online play tests: moves as data, what each seat may see, and a guest's copy of the game.
// Run:  npm test   (or  node --test tests/online.test.js)
// Code: (c) Corey J Ruff
import { test } from "node:test";
import assert from "node:assert/strict";
import { ComputerAI } from "../js/ai.js";
import { CribbageEngine, WIN_SCORE } from "../js/engine.js";
import { SeededRng } from "../js/rng.js";
import { AchievementTracker } from "../js/achievements.js";

const wire = (x) => JSON.parse(JSON.stringify(x));        // what another device receives

/**
 * Play a whole online-style game: seat 0 is this device, `remote` seats are people elsewhere,
 * the rest are computers.  People's choices come from seeded computer players.
 * viaActions: send every person's move as JSON through apply().  step(e) runs after every change.
 */
function playGame({ n, seed, remote, viaActions = true, step = () => {} }) {
  const e = new CribbageEngine(n, ["Hard", "Medium"].slice(0, n - 1), {
    deckRng: new SeededRng(seed), aiRngs: [new SeededRng(seed + 2), new SeededRng(seed + 3)],
    remote, online: true,
  });
  const bots = e.players.map((_, i) => new ComputerAI("Medium", new SeededRng(seed + 10 + i)));
  const persons = [...Array(n).keys()].filter((i) => e.isPerson(i));
  const act = (pi, a) => (viaActions ? e.apply(pi, wire(a)) :
    a.type === "cut" ? e.pickCut(pi, a.index) : a.type === "discard" ? e.discard(pi, a.cards) :
    a.type === "play" ? e.seatPlay(pi, a.card) : e.seatGo(pi));

  // cut for deal: people pick a card, computers pick theirs
  for (;;) {
    e.startCut();
    step(e);
    for (let pi = 0; pi < n; pi++) {
      if (e.isPerson(pi)) {
        const free = [...Array(52).keys()].filter((i) => ![...e.cutPicks.values()].includes(i));
        assert.ok(act(pi, { type: "cut", index: bots[pi].rng.choice(free) }));
      } else e.aiPickCut(pi);
      step(e);
    }
    if (e.resolveCut()) break;
  }
  step(e);
  e.startRound();
  for (let k = 0; k < 200; k++) {
    step(e);
    e.aiDiscards();
    step(e);
    for (const pi of persons) {
      assert.equal(e.phase, "discard");
      const p = e.players[pi];
      assert.ok(act(pi, { type: "discard", cards: bots[pi].chooseDiscards(p.hand, e.nDiscard, e.dealer === pi, n) }));
      step(e);
    }
    assert.equal(e.phase, "cut");
    if (e.cutStarter()) break;
    e.startPegging();
    step(e);
    for (;;) {
      const st = e.pegAdvance();
      if (st === "human_play") {
        const pi = e.turn, p = e.players[pi];
        assert.ok(e.isPerson(pi));
        assert.ok(act(pi, { type: "play", card: bots[pi].choosePlay(p.pegHand, [...e.seq], e.count, e.unseenFor(pi), e.players[e.nxt(pi)].pegHand.length) }));
      } else if (st === "human_go") assert.ok(act(e.turn, { type: "go" }));
      step(e);
      if (st === "done" || st === "over") break;
    }
    if (e.over) break;
    e.startShow();
    step(e);
    while (e.showNext()) { step(e); if (e.over) break; }
    if (e.over) break;
    e.nextRound();
  }
  step(e);
  assert.ok(e.over);
  assert.equal(e.players[e.winner].score, WIN_SCORE);
  return e;
}

const CONFIGS = [
  { n: 2, remote: [true] },
  { n: 3, remote: [true, false] },
  { n: 3, remote: [false, true] },
  { n: 3, remote: [true, true] },
];

test("moves sent as text give exactly the same game as direct calls", () => {
  let games = 0;
  for (const cfg of CONFIGS) {
    for (let seed = 1; seed <= 12; seed++) {
      const a = playGame({ ...cfg, seed, viaActions: false });
      const b = playGame({ ...cfg, seed, viaActions: true });
      assert.deepEqual(b.log, a.log, `n=${cfg.n} seed ${seed}`);
      assert.deepEqual(b.players.map((p) => p.score), a.players.map((p) => p.score));
      assert.deepEqual(b.tallies, a.tallies);
      games++;
    }
  }
  assert.equal(games, 48);
});

test("moves that aren't allowed are refused and change nothing", () => {
  const e = new CribbageEngine(2, "Medium", { deckRng: new SeededRng(5), remote: [true], online: true });
  e.cutForDeal();
  e.startRound();
  const before = JSON.stringify(e.viewFor(1));
  const other = e.players[0].hand;
  const mine = e.players[1].hand;
  for (const bad of [null, {}, { type: "cheat" }, { type: "play", card: mine[0] }, { type: "go" },
    { type: "discard", cards: other.slice(0, 2) },                // someone else's cards
    { type: "discard", cards: [mine[0], mine[0]] },              // the same card twice
    { type: "discard", cards: mine.slice(0, 1) },                // too few
    { type: "cut", index: 3 }]) {                                 // not cutting now
    assert.equal(e.apply(1, wire(bad)), false, JSON.stringify(bad));
  }
  assert.equal(JSON.stringify(e.viewFor(1)), before);
  assert.equal(e.apply(1, { type: "discard", cards: mine.slice(0, 2) }), true);
  assert.equal(e.apply(1, { type: "discard", cards: e.players[1].hand.slice(0, 2) }), false);   // only once
  // a computer seat can't be moved for from another device
  const c = new CribbageEngine(3, "Medium", { deckRng: new SeededRng(6), remote: [true, false], online: true });
  c.cutForDeal(); c.startRound();
  assert.equal(c.apply(2, { type: "discard", cards: c.players[2].hand.slice(0, 1) }), false);
});

/** Cards seat `s` may know about right now, worked out separately from viewFor(). */
function knownTo(e, s) {
  const k = new Set([...e.players[s].dealt, ...e.played]);
  if (e.starter !== null) k.add(e.starter);
  for (const i of e.cutPicks.values()) k.add(e.cutDeck[i]);
  for (const c of e.cutCards) k.add(c);
  if (e.phase === "peg_done" || e.phase === "show" || (e.phase === "over" && e.showCurrent !== null)) for (const p of e.players) for (const c of p.kept) k.add(c);
  if (e.showCurrent !== null) {
    for (const c of e.showCurrent[2]) k.add(c);
    const ci = e.showSteps.findIndex(([, kind]) => kind === "crib");
    if (e.showI >= ci) for (const c of e.crib) k.add(c);
  }
  return k;
}

test("no view ever shows a card that seat shouldn't see", () => {
  let views = 0;
  for (const cfg of CONFIGS) {
    for (let seed = 20; seed < 28; seed++) {
      playGame({ ...cfg, seed, step: (e) => {
        for (let s = 0; s < e.n; s++) {
          const v = wire(e.viewFor(s));
          const known = knownTo(e, s);
          const cards = [
            ...v.players.flatMap((p) => [...p.hand, ...p.dealt, ...p.kept, ...p.pegHand]),
            ...v.crib, ...v.cribFrom.map(([c]) => c), ...v.cutDeck, ...v.cutCards, ...v.seq, ...v.prevSeq, ...v.played,
            ...(v.starter === null ? [] : [v.starter]), ...(v.showCurrent ? v.showCurrent[2] : []),
            ...(v.showCurrent ? v.showCurrent[3].flatMap((it) => it[1]) : []),
          ];
          for (const c of cards) if (c !== -1) assert.ok(known.has(c), `seat ${s} saw card ${c} (phase ${e.phase}, seed ${seed})`);
          // counts still show
          v.players.forEach((p, i) => assert.equal(p.pegHand.length, e.players[i].pegHand.length));
          assert.equal(v.crib.length, e.crib.length);
          assert.ok(v.cribFrom.every(([, from]) => from === s));
          assert.equal(v.tally.hands, e.tallies[s].hands);
          views++;
        }
      } });
    }
  }
  assert.ok(views > 5000, `${views} views`);
});

test("a guest's copy of the game earns the same medals and stats as the real game", () => {
  for (const cfg of CONFIGS) {
    const seat = cfg.remote.indexOf(true) + 1;
    for (let seed = 40; seed < 52; seed++) {
      // Reference: a tracker on the real game that treats `seat` as "you"
      let ref = null, guest = null, gtr = null, outbox = [];
      playGame({ ...cfg, seed, step: (e) => {
        if (!ref) {
          const proxy = new Proxy(e, { get(t, k) {
            if (k === "human") return seat;
            if (k === "tally") return t.tallies[seat];
            const v = Reflect.get(t, k);
            return typeof v === "function" ? v.bind(proxy) : v;
          } });
          ref = new AchievementTracker(null, { date: () => "2026-12-08" });
          ref.attach(proxy);
          e.observers.push((ev, data) => outbox.push([ev, wire(data), wire(e.viewFor(seat, { log: false }))]));
          guest = CribbageEngine.fromView(wire(e.viewFor(seat)));
          gtr = new AchievementTracker(null, { date: () => "2026-12-08" });
          gtr.attach(guest);
        }
        // what the guest's device does with each message from the host
        for (const [ev, data, snap] of outbox.splice(0)) { guest.loadView(snap); guest._emit(ev, data); }
        guest.loadView(wire(e.viewFor(seat)));
      } });
      assert.deepEqual(gtr.data.metrics, ref.data.metrics, `n=${cfg.n} seat ${seat} seed ${seed}`);
      assert.deepEqual(Object.keys(gtr.data.unlocked).sort(), Object.keys(ref.data.unlocked).sort());
      assert.deepEqual({ ...guest.tally }, { ...ref.engine.tally });
      assert.deepEqual(guest.result(), ref.engine.result());
    }
  }
});

test("online games are filed under the computers' level; all-people games under Medium", () => {
  assert.equal(new CribbageEngine(3, ["Expert", "Easy"], { remote: [true, false] }).difficulty, "Easy");
  assert.equal(new CribbageEngine(3, ["Easy", "Hard"], { remote: [false, false] }).difficulty, "Hard");
  assert.equal(new CribbageEngine(2, ["Expert"], { remote: [true] }).difficulty, "Medium");
});
