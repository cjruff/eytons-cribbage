// Game engine (no screen code).  The user interface drives it and handles timing.
// Code: (c) Corey J Ruff
import { RANK, VAL, cardName, cardsText, sortCards, newDeck } from "./cards.js";
import { scoreHand, handBreakdown, pegScore } from "./scoring.js";
import { ComputerAI, DIFFICULTIES } from "./ai.js";
import { CryptoRng } from "./rng.js";

export const WIN_SCORE = 121;
export const SKUNK_LINE = 91;          // finishing below 91 = skunk
export const DOUBLE_SKUNK_LINE = 61;   // finishing below 61 = double skunk
export const DEFAULT_PEG_COLORS = ["#d62828", "#2563eb", "#f2c40f"];
const LOG_MAX = 200;

export class Player {
  constructor(name, human, color, level = null, rng = null) {
    this.name = name;
    this.human = human;      // the person on THIS device
    this.remote = false;     // a person playing on another device (online)
    this.color = color;
    this.level = level;
    this.ai = human ? null : new ComputerAI(level, rng);
    this.score = 0;
    this.back = -1;          // back peg (-1 / 0 = start holes)
    this.hand = [];          // current cards (during discard)
    this.dealt = [];         // all cards dealt this round (computer knowledge)
    this.kept = [];          // 4 cards kept for the show
    this.pegHand = [];       // cards not yet pegged
    this.lastGain = 0;
  }
}

/** Per-game numbers for the human that feed the lifetime statistics. */
export class HumanTally {
  constructor() {
    this.hands = 0; this.handPoints = 0; this.highestHand = 0; this.highestHandCards = "";
    this.cribs = 0; this.cribPoints = 0; this.highestCrib = 0;
    this.pegPoints = 0; this.highestPeg = 0; this.twentyNines = 0; this.zeroHands = 0;
  }
}

export class CribbageEngine {
  /**
   * @param nPlayers 2 or 3
   * @param levels one skill for every computer, or an array (one per computer)
   * @param opts { humanName, deckRng, colors, names, aiRngs, remote, online }
   *   aiRngs: optional array of random generators, one per computer (tests use seeded ones)
   *   remote: optional array, one per computer seat: true = a person on another device plays it
   *   online: true = an online game (the log names everyone instead of saying "you")
   */
  constructor(nPlayers, levels, opts = {}) {
    if (nPlayers !== 2 && nPlayers !== 3) throw new Error("2 or 3 players");
    this.n = nPlayers;
    if (typeof levels === "string") levels = new Array(nPlayers - 1).fill(levels);
    this.levels = levels.slice(0, nPlayers - 1);
    this.online = !!opts.online;
    const colors = opts.colors || DEFAULT_PEG_COLORS;
    this.deckRng = opts.deckRng || new CryptoRng();
    const defaults = nPlayers === 2 ? ["Computer"] : ["Lefty", "Righty"];
    const names = defaults.map((d, i) => (opts.names && opts.names[i]) || d);
    this.players = [new Player(opts.humanName || "You", true, colors[0])];
    names.forEach((nm, i) => {
      const rng = opts.aiRngs ? opts.aiRngs[i] : null;
      this.players.push(new Player(nm, false, colors[i + 1], this.levels[i], rng));
    });
    (opts.remote || []).forEach((r, i) => { if (r && this.players[i + 1]) this.players[i + 1].remote = true; });
    // Stats are filed under the strongest computer opponent's level (Medium if everyone is a person).
    const cpu = this.levels.filter((_, i) => !this.players[i + 1].remote);
    this.difficulty = (cpu.length ? cpu : ["Medium"]).reduce((a, b) => (DIFFICULTIES.indexOf(b) > DIFFICULTIES.indexOf(a) ? b : a));
    this.human = 0;
    this.dealer = 0;
    this.phase = "cutdeal";
    this.log = [];
    this.tallies = this.players.map(() => new HumanTally());   // one per person (online: each player's own stats)
    this.winner = null;
    this.deck = []; this.crib = []; this.starter = null;
    this.cribFrom = new Map();
    this.cutCards = [];
    this.cutDeck = []; this.cutPicks = new Map(); this.cutResult = null;
    this.lastEvent = "";
    this.observers = [];         // functions (event, data) - achievements, personalities...
    this.lastPlay = "";          // e.g. "Computer plays K♣  -  count 10"
    this.lastScore = "";         // e.g. "Computer: Fifteen for 2"
    this.handsPlayed = 0;
    this._resetPegState();
    this.showSteps = []; this.showI = -1; this.showCurrent = null; this.showCommitted = true;
  }

  // ----- helpers -----
  _emit(ev, data = {}) {
    for (const fn of [...this.observers]) {
      try { fn(ev, data); } catch (e) { console.error("observer error:", ev, e); }  // never break the game
    }
  }
  say(msg) {
    this.log.push(msg);
    if (this.log.length > LOG_MAX) this.log.shift();
    this.lastEvent = msg;
  }
  nxt(i) { return (i + 1) % this.n; }
  /** This device's player's numbers for the lifetime stats. */
  get tally() { return this.tallies[this.human]; }
  /** A real person (on this device or another one), not a computer. */
  isPerson(pi) { const p = this.players[pi]; return !!p && (p.human || p.remote); }
  /** Talk to the player as "you"?  Only offline: an online log is read by everyone. */
  _2nd(p) { return p.human && !this.online; }
  get nDiscard() { return this.n === 2 ? 2 : 1; }
  get over() { return this.winner !== null; }

  /** Peg points.  Returns true when this wins the game. */
  award(pi, pts, reason, kind) {
    if (pts <= 0 || this.over) return false;
    const p = this.players[pi];
    p.back = p.score;
    p.score = Math.min(WIN_SCORE, p.score + pts);
    p.lastGain = pts;
    this.say(`${p.name}: ${reason}  (+${pts}, total ${p.score})`);
    const pegKind = kind === "peg" || kind === "go" || kind === "heels";
    if (pegKind) this.lastScore = `${p.name}: ${reason}`;
    if (this.isPerson(pi) && pegKind) {
      const t = this.tallies[pi];
      t.pegPoints += pts;
      if (kind === "peg") t.highestPeg = Math.max(t.highestPeg, pts);
    }
    const won = p.score >= WIN_SCORE;
    if (won) {
      this.winner = pi;
      this.phase = "over";
      this.say(`*** ${p.name} ${this._2nd(p) ? "win" : "wins"} the game! ***`);
    }
    this._emit("award", { pi, pts, kind });
    return won;
  }

  // ----- cut for deal -----
  startCut() {
    this.cutDeck = newDeck(this.deckRng);
    this.cutPicks = new Map();      // player index -> position in cutDeck
    this.cutResult = null;          // null | "tie" | "done"
    this.phase = "cutdeal";
  }
  pickCut(pi, idx) {
    const taken = [...this.cutPicks.values()];
    if (this.cutPicks.has(pi) || taken.includes(idx) || idx < 0 || idx >= this.cutDeck.length) return false;
    this.cutPicks.set(pi, idx);
    this.say(`${this.players[pi].name} cut ${cardName(this.cutDeck[idx])}`);
    return true;
  }
  aiPickCut(pi) {
    const taken = [...this.cutPicks.values()];
    const free = [];
    for (let i = 0; i < this.cutDeck.length; i++) if (!taken.includes(i)) free.push(i);
    this.pickCut(pi, this.players[pi].ai.rng.choice(free));
  }
  /** Lowest card deals.  Returns true when settled, false on a tie (cut again). */
  resolveCut() {
    const ranks = [...this.cutPicks].map(([pi, i]) => [pi, RANK[this.cutDeck[i]]]);
    const low = Math.min(...ranks.map(([, r]) => r));
    const lows = ranks.filter(([, r]) => r === low).map(([pi]) => pi);
    if (lows.length > 1) {
      this.cutResult = "tie";
      this.say("Tie for low card - cut again.");
      return false;
    }
    this.dealer = lows[0];
    this.cutCards = this.players.map((_, i) => this.cutDeck[this.cutPicks.get(i)]);
    this.cutResult = "done";
    this._emit("cutdeal", { cards: [...this.cutCards], dealer: this.dealer });
    const d = this.players[this.dealer];
    this.say(`Low card deals: ${d.name} ${this._2nd(d) ? "deal" : "deals"} first.`);
    return true;
  }
  /** Automatic cut (simulations / tests). */
  cutForDeal() {
    for (;;) {
      this.startCut();
      for (let pi = 0; pi < this.n; pi++) {
        const taken = [...this.cutPicks.values()];
        const free = [];
        for (let i = 0; i < 52; i++) if (!taken.includes(i)) free.push(i);
        this.pickCut(pi, this.deckRng.choice(free));
      }
      if (this.resolveCut()) break;
    }
  }

  // ----- round -----
  startRound() {
    this.deck = newDeck(this.deckRng);
    this.crib = []; this.starter = null;
    this.cribFrom = new Map();      // crib card -> player who put it there (null = off the deck)
    for (const p of this.players) { p.hand = []; p.kept = []; p.pegHand = []; p.dealt = []; }
    const per = this.n === 2 ? 6 : 5;
    let i = this.nxt(this.dealer);
    for (let k = 0; k < per * this.n; k++) {
      this.players[i].hand.push(this.deck.pop());
      i = this.nxt(i);
    }
    if (this.n === 3) {
      this.crib.push(this.deck.pop());
      this.cribFrom.set(this.crib[this.crib.length - 1], null);
    }
    for (const p of this.players) { p.hand = sortCards(p.hand); p.dealt = [...p.hand]; }
    this.handsPlayed++;
    this.showSteps = []; this.showI = -1; this.showCurrent = null;
    const d = this.players[this.dealer];
    this.say(`--- Hand ${this.handsPlayed}: ${d.name} ${this._2nd(d) ? "deal" : "deals"} ---`);
    this.phase = "discard";
    this._resetPegState();
    this._emit("round");
  }
  aiDiscards() {
    this.players.forEach((p, i) => { if (!p.human && !p.remote) this.aiDiscardFor(i, false); });
    this._emit("discards", {});                      // report only (bubbles)
  }
  /** A computer chooses its crib cards (also used when a computer takes over an online player's seat). */
  aiDiscardFor(i, check = true) {
    const p = this.players[i];
    if (this.hasDiscarded(i) || !p.ai) return;
    const disc = p.ai.chooseDiscards(p.hand, this.nDiscard, i === this.dealer, this.n);
    for (const c of disc) p.hand.splice(p.hand.indexOf(c), 1);
    this.crib.push(...disc);
    for (const c of disc) this.cribFrom.set(c, i);
    p.kept = [...p.hand];
    if (check) this._allDiscarded();
  }
  hasDiscarded(pi) { return this.players[pi].kept.length > 0; }
  _allDiscarded() {
    if (this.phase === "discard" && this.players.every((_, i) => this.hasDiscarded(i))) this.phase = "cut";
    return this.phase === "cut";
  }
  /** A person puts cards in the crib.  Returns false (and changes nothing) if the cards aren't allowed. */
  discard(pi, cards) {
    const p = this.players[pi];
    if (this.phase !== "discard" || !p || this.hasDiscarded(pi) || !Array.isArray(cards) || cards.length !== this.nDiscard ||
        new Set(cards).size !== cards.length || !cards.every((c) => p.hand.includes(c))) return false;
    for (const c of cards) p.hand.splice(p.hand.indexOf(c), 1);
    this.crib.push(...cards);
    for (const c of cards) this.cribFrom.set(c, pi);
    p.kept = [...p.hand];
    const d = this.players[this.dealer];
    if (this._2nd(p)) this.say(`You put ${cardsText(cards)} in ${this.dealer === pi ? "your" : `${d.name}'s`} crib.`);
    else if (this.online) this.say(`${p.name} ${cards.length > 1 ? "puts 2 cards" : "puts a card"} in ${this.dealer === pi ? "their own" : `${d.name}'s`} crib.`);
    this._allDiscarded();
    return true;
  }
  humanDiscard(cards) {
    if (!this.discard(this.human, cards)) throw new Error("bad discard");
  }
  /** The player to the dealer's right cuts for the starter. */
  get cutter() { return (this.dealer - 1 + this.n) % this.n; }
  cutStarter() {
    this.starter = this.deck.splice(this.deckRng.randrange(this.deck.length), 1)[0];
    const c = this.players[this.cutter];
    this.say(`${c.name} ${this._2nd(c) ? "cut" : "cuts"} - starter card: ${cardName(this.starter)}`);
    this._emit("starter", { card: this.starter, dealer: this.dealer, cutter: this.cutter });
    if (RANK[this.starter] === 11 && this.award(this.dealer, 2, "His Heels (Jack cut) for 2", "heels")) return true;
    return false;
  }

  // ----- pegging -----
  _resetPegState() {
    this.seq = []; this.prevSeq = []; this.count = 0;
    this.lastPlayer = null; this.saidGo = new Set();
    this.turn = 0; this.played = [];
    this.awaiting = null;
  }
  startPegging() {
    for (const p of this.players) p.pegHand = [...p.kept];
    this.seq = []; this.prevSeq = []; this.count = 0;
    this.lastPlayer = null; this.saidGo = new Set(); this.played = [];
    this.turn = this.nxt(this.dealer);
    this.phase = "peg";
    this.awaiting = null;
    this.lastPlay = this.lastScore = "";
  }
  legal(pi) { return this.players[pi].pegHand.filter((c) => VAL[c] + this.count <= 31); }
  _resetCount() {
    this.prevSeq = this.seq;
    this.seq = []; this.count = 0; this.saidGo = new Set();
  }
  /** One automatic pegging step: "human_play" | "human_go" | "acted" | "quick" | "done" | "over". */
  pegAdvance() {
    if (this.over) return "over";
    if (this.players.every((p) => !p.pegHand.length)) {
      if (this.seq.length && this.count !== 31 && this.lastPlayer !== null) {
        if (this.award(this.lastPlayer, 1, "Last card for 1", "go")) return "over";
      }
      this.phase = "peg_done";
      this._emit("pegdone", {});
      return "done";
    }
    if (!this.players.some((_, i) => this.legal(i).length)) {
      const lp = this.lastPlayer;
      if (lp !== null && this.count !== 31) {
        if (this.award(lp, 1, "Go for 1", "go")) return "over";
      }
      this._resetCount();
      this.turn = lp !== null ? this.nxt(lp) : this.nxt(this.dealer);
      return "acted";
    }
    const p = this.players[this.turn];
    if (!p.pegHand.length) { this.turn = this.nxt(this.turn); return "quick"; }
    const legal = this.legal(this.turn);
    if (!legal.length) {
      if (this.saidGo.has(this.turn)) { this.turn = this.nxt(this.turn); return "quick"; }
      if (p.human || p.remote) { this.awaiting = "go"; return "human_go"; }
      this.saidGo.add(this.turn);
      this._emit("go", { pi: this.turn });
      this.say(`${p.name}: Go`);
      this.lastScore = `${p.name} says Go`;
      this.turn = this.nxt(this.turn);
      return "acted";
    }
    if (p.human || p.remote) { this.awaiting = "play"; return "human_play"; }
    const card = p.ai.choosePlay(p.pegHand, [...this.seq], this.count, this.unseenFor(this.turn),
      this.players[this.nxt(this.turn)].pegHand.length, this.n);
    this.playCard(this.turn, card);
    return this.over ? "over" : "acted";
  }
  /** Cards player pi has not seen (its knowledge for pegging decisions). */
  unseenFor(pi) {
    const known = new Set([...this.players[pi].dealt, ...this.played]);
    if (this.starter !== null) known.add(this.starter);
    const out = [];
    for (let c = 0; c < 52; c++) if (!known.has(c)) out.push(c);
    return out;
  }
  playCard(pi, card) {
    const p = this.players[pi];
    p.pegHand.splice(p.pegHand.indexOf(card), 1);
    const prev = [...this.seq];
    this.seq.push(card);
    this.played.push(card);
    this.count += VAL[card];
    this.prevSeq = [];
    this.lastPlay = `${p.name} ${this._2nd(p) ? "play" : "plays"} ${cardName(card)}  -  count ${this.count}`;
    this.lastScore = "";
    this.say(this.lastPlay);
    const [pts, reasons] = pegScore(this.seq);
    this._emit("play", { pi, card, prev, seq: [...this.seq], count: this.count, pts, reasons });
    this.lastPlayer = pi;
    if (pts && this.award(pi, pts, reasons.join(", "), "peg")) return;
    if (this.count === 31) this._resetCount();
    this.turn = this.nxt(pi);
  }
  humanPlay(card) { return this.seatPlay(this.human, card); }
  humanGo() { return this.seatGo(this.human); }
  /** A person plays a card on their turn.  false = not allowed (nothing changes). */
  seatPlay(pi, card) {
    if (this.phase !== "peg" || this.awaiting !== "play" || this.turn !== pi || !this.legal(pi).includes(card)) return false;
    this.awaiting = null;
    this.playCard(pi, card);
    return true;
  }
  seatGo(pi) {
    if (this.phase !== "peg" || this.awaiting !== "go" || this.turn !== pi) return false;
    const p = this.players[pi];
    this.awaiting = null;
    this.saidGo.add(pi);
    this._emit("go", { pi });
    this.say(this._2nd(p) ? "You: Go" : `${p.name}: Go`);
    this.lastScore = this._2nd(p) ? "You say Go" : `${p.name} says Go`;
    this.turn = this.nxt(this.turn);
    return true;
  }

  // ----- online play: moves as data, and what each seat may see -----
  /**
   * A person's move as plain data (it can travel between devices):
   *   { type: "cut", index } | { type: "discard", cards } | { type: "play", card } | { type: "go" }
   * Returns true if it was made, false if it isn't allowed right now (nothing changes).
   */
  apply(pi, a) {
    if (!a || typeof a !== "object" || !this.isPerson(pi) || this.over) return false;
    if (a.type === "cut") return this.phase === "cutdeal" && this.cutResult === null && Number.isInteger(a.index) && this.pickCut(pi, a.index);
    if (a.type === "discard") return this.discard(pi, a.cards);
    if (a.type === "play") return this.seatPlay(pi, a.card);
    if (a.type === "go") return this.seatGo(pi);
    return false;
  }

  /**
   * Everything seat `seat` may see, as plain data.  Cards it may not see are -1 (the number of
   * cards still shows).  Other players' kept cards are shown once they have all been played.
   */
  viewFor(seat, { log = true } = {}) {
    const hide = (a) => a.map(() => -1);
    const revealKept = this.phase === "peg_done" || this.phase === "show" || (this.phase === "over" && this.showCurrent !== null);
    const cribStep = this.showSteps.findIndex(([, k]) => k === "crib");
    const cribOpen = this.showCurrent !== null && cribStep >= 0 && this.showI >= cribStep;
    const picked = new Set(this.cutPicks.values());
    const v = {
      v: 1, seat, n: this.n, levels: [...this.levels], difficulty: this.difficulty, online: this.online,
      dealer: this.dealer, phase: this.phase, winner: this.winner, handsPlayed: this.handsPlayed,
      lastEvent: this.lastEvent, lastPlay: this.lastPlay, lastScore: this.lastScore,
      players: this.players.map((p, i) => {
        const mine = i === seat;
        return {
          name: p.name, color: p.color, level: p.level, person: this.isPerson(i),
          score: p.score, back: p.back, lastGain: p.lastGain,
          hand: mine ? [...p.hand] : hide(p.hand),
          dealt: mine ? [...p.dealt] : [],
          kept: mine || revealKept ? [...p.kept] : hide(p.kept),
          pegHand: mine ? [...p.pegHand] : hide(p.pegHand),
        };
      }),
      crib: cribOpen ? [...this.crib] : hide(this.crib),
      cribFrom: [...this.cribFrom].filter(([, from]) => from === seat),
      starter: this.starter, deckLen: this.deck.length,
      cutDeck: this.cutDeck.map((c, i) => (picked.has(i) ? c : -1)),
      cutPicks: [...this.cutPicks], cutResult: this.cutResult, cutCards: [...this.cutCards],
      seq: [...this.seq], prevSeq: [...this.prevSeq], count: this.count, lastPlayer: this.lastPlayer,
      saidGo: [...this.saidGo], turn: this.turn, played: [...this.played], awaiting: this.awaiting,
      showSteps: this.showSteps.map((s) => [...s]), showI: this.showI,
      showCurrent: this.showCurrent === null ? null : JSON.parse(JSON.stringify(this.showCurrent)),
      showCommitted: this.showCommitted,
      tally: { ...this.tallies[seat] },
    };
    if (log) v.log = this.log.slice(-40);
    return v;
  }

  /** Become what a view shows (another device's game, as seen from seat view.seat). */
  loadView(v) {
    const seat = v.seat;
    if (this.players.length !== v.players.length) this.players = v.players.map((q) => new Player(q.name, true, q.color));
    v.players.forEach((q, i) => {
      const p = this.players[i];
      Object.assign(p, {
        name: q.name, color: q.color, level: q.level, human: i === seat, remote: q.person && i !== seat, ai: null,
        score: q.score, back: q.back, lastGain: q.lastGain,
        hand: [...q.hand], dealt: [...q.dealt], kept: [...q.kept], pegHand: [...q.pegHand],
      });
    });
    Object.assign(this, {
      n: v.n, human: seat, levels: [...v.levels], difficulty: v.difficulty, online: v.online,
      dealer: v.dealer, phase: v.phase, winner: v.winner, handsPlayed: v.handsPlayed,
      lastEvent: v.lastEvent, lastPlay: v.lastPlay, lastScore: v.lastScore,
      crib: [...v.crib], cribFrom: new Map(v.cribFrom), starter: v.starter, deck: new Array(v.deckLen).fill(-1),
      cutDeck: [...v.cutDeck], cutPicks: new Map(v.cutPicks), cutResult: v.cutResult, cutCards: [...v.cutCards],
      seq: [...v.seq], prevSeq: [...v.prevSeq], count: v.count, lastPlayer: v.lastPlayer,
      saidGo: new Set(v.saidGo), turn: v.turn, played: [...v.played], awaiting: v.awaiting,
      showSteps: v.showSteps.map((s) => [...s]), showI: v.showI, showCurrent: v.showCurrent, showCommitted: v.showCommitted,
    });
    if (!this.tallies || this.tallies.length !== v.n) this.tallies = this.players.map(() => new HumanTally());
    Object.assign(this.tallies[seat], v.tally);
    if (v.log) this.log = [...v.log];
  }

  /** A copy of another device's game, seen from view.seat (online guests). */
  static fromView(v) {
    const e = new CribbageEngine(v.n, "Medium", { online: true });
    e.loadView(v);
    return e;
  }

  // ----- the show -----
  startShow() {
    this.phase = "show";
    this.showSteps = [];
    for (let i = 0; i < this.n; i++) this.showSteps.push([(this.dealer + 1 + i) % this.n, "hand"]);
    this.showSteps.push([this.dealer, "crib"]);
    this.showI = -1;
    this.showCurrent = null;
  }
  /** Count the next hand; false when all are shown.  defer = prepare without scoring (call commitShow). */
  showNext(defer = false) {
    this.showI++;
    if (this.showI >= this.showSteps.length) return false;
    const [pi, kind] = this.showSteps[this.showI];
    const cards = sortCards(kind === "hand" ? this.players[pi].kept : this.crib);
    const items = handBreakdown(cards, this.starter, kind === "crib");
    const total = items.reduce((t, it) => t + it[2], 0);
    this.showCurrent = [pi, kind, cards, items, total];
    this.showCommitted = false;
    if (!defer) this.commitShow();
    return true;
  }
  /** Peg the points for the hand prepared by showNext(). */
  commitShow() {
    if (this.showCurrent === null || this.showCommitted) return;
    this.showCommitted = true;
    const [pi, kind, cards, items, total] = this.showCurrent;
    const p = this.players[pi];
    const person = this.isPerson(pi);
    this._emit("show", { pi, kind, cards: [...cards], items, total, starter: this.starter,
      base: scoreHand(cards, null, kind === "crib") });
    const label = kind === "hand" ? "hand" : "crib";
    if (person) {
      const t = this.tallies[pi];
      if (kind === "hand") {
        t.hands++;
        t.handPoints += total;
        if (total >= t.highestHand) {
          t.highestHand = total;
          t.highestHandCards = `${cardsText(cards)} | ${cardName(this.starter)}`;
        }
        if (total === 29) t.twentyNines++;
        if (total === 0) t.zeroHands++;
      } else {
        t.cribs++;
        t.cribPoints += total;
        t.highestCrib = Math.max(t.highestCrib, total);
      }
    }
    if (total === 0) this.say(`${p.name}'s ${label}: ${cardsText(cards)} - nineteen (0)`);
    else this.award(pi, total, `${label} ${cardsText(cards)} for ${total}`, "show");
  }
  nextRound() {
    this.dealer = this.nxt(this.dealer);
    this.startRound();
  }

  // ----- results -----
  /** Outcome summary for stats (valid once the game is over). */
  result() {
    const hs = this.players[this.human].score;
    const losers = this.players.filter((_, i) => i !== this.winner);
    const cat = (s) => (s < DOUBLE_SKUNK_LINE ? "double" : s < SKUNK_LINE ? "skunk" : null);
    const won = this.winner === this.human;
    const res = { won, humanScore: hs, skunkGiven: null, skunked: null, margin: 0 };
    if (won) {
      const cats = losers.map((p) => cat(p.score));
      res.skunkGiven = cats.includes("double") ? "double" : cats.includes("skunk") ? "skunk" : null;
      res.margin = WIN_SCORE - Math.max(...losers.map((p) => p.score));
    } else {
      res.skunked = cat(hs);
    }
    return res;
  }
}
