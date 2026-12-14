// Eyton's Cribbage — Play Online: the lobby windows, and the link between the table and the room.
// Code: (c) Corey J Ruff
//
// The host's device runs the real game (ui/table.js, as usual).  This file:
//   • opens the room and shows who has joined (host), or joins one (guest)
//   • host: sends each guest their view after every change, with the game events since the
//     last view (so the guest's medals, stats and thought bubbles follow along)
//   • guest: passes the host's views to the table, and the table's moves to the host
//   • handles people dropping out (see MULTIPLAYER.md)
import { HostRoom, GuestRoom, newRoomCode, cleanCode, linkName } from "./online.js";
import { openWindow, confirmBox, windowOpen, h } from "./ui/windows.js";
import { computerNames, computerLevels, isPreset, baseName, forcedLevel, FAMILY_OPPONENTS, PET_OPPONENTS } from "./settings.js";
import { DIFFICULTIES } from "./ai.js";

const LOST_WAIT = 20000;          // host: ask about a dropped player after this long
const HOST_WAIT = 60;             // guest: seconds to wait for a dropped host

/** A short message at the top of the screen. */
export function netToast(msg) {
  let box = document.getElementById("netToast");
  if (!box) { box = h("div#netToast"); document.body.append(box); }
  const t = h("div.net-toast", {}, msg);
  box.append(t);
  setTimeout(() => t.classList.add("gone"), 3600);
  setTimeout(() => t.remove(), 4200);
}

const okName = (n) => !!(n || "").trim() && n.trim().toLowerCase() !== "you";
const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;

// ------------------------------------------------------------- the controller the table talks to
export class NetGame {
  constructor(app, role) {
    this.app = app;
    this.role = role;
    this.table = null;
    this.room = null;
    this.code = "";
    this.photos = [];             // a picture per seat (from the lobby), or null
    this.offline = new Map();     // host: seat -> when it dropped
    this.timers = {};
    this.outbox = new Map();      // host: seat -> [[event, data, view at that moment]]
    this.started = false;
    this.closed = false;
  }

  // ----- used by the table -----
  attach(engine, table) {
    this.table = table;
    if (this.role !== "host") return;
    engine.observers.push((ev, data) => {
      for (const seat of this.room.guestSeats()) {
        if (!engine.players[seat] || !engine.players[seat].remote) continue;
        if (!this.outbox.has(seat)) this.outbox.set(seat, []);
        this.outbox.get(seat).push([ev, JSON.parse(JSON.stringify(data ?? {})), engine.viewFor(seat, { log: false })]);
      }
    });
  }
  /** Host: send every guest their view (several changes in a row go out as one). */
  publish() {
    if (this.role !== "host" || this.closed || this._queued) return;
    this._queued = true;
    queueMicrotask(() => {
      this._queued = false;
      const t = this.table, e = t && t.engine;
      if (!e || this.closed) return;
      for (const seat of this.room.guestSeats()) {
        if (!e.players[seat] || !e.players[seat].remote) continue;
        const view = e.viewFor(seat);
        view.table = t.tableInfo();
        const evs = this.outbox.get(seat) || [];
        this.outbox.set(seat, []);
        this.room.sendView(seat, view, evs);
      }
    });
  }
  isOffline(seat) { return this.offline.has(seat); }
  send(action) { if (this.room && !this.closed) this.room.sendMove(action); }

  close() {
    if (this.closed) return;
    this.closed = true;
    for (const t of Object.values(this.timers)) { clearTimeout(t); clearInterval(t); }
    if (this.win) this.win.close();
    if (this.lostWin) this.lostWin.close();
    try { this.room.close(); } catch { /* already closed */ }
  }

  // ----- host: people coming and going -----
  presence(seat, connected) {
    const e = this.table && this.table.engine, p = e && e.players[seat];
    if (!p || !p.remote || this.closed) return;
    if (connected) {
      if (!this.offline.has(seat)) return;
      this.offline.delete(seat);
      clearTimeout(this.timers["lost" + seat]);
      if (this.promptSeat === seat && this.promptWin) this.promptWin.close();
      netToast(`${p.name} is back`);
      this.publish();
    } else {
      if (this.offline.has(seat) || e.over) return;
      this.offline.set(seat, Date.now());
      netToast(`${p.name} lost connection`);
      this.askLater(seat, LOST_WAIT);
    }
    this.table.requestRedraw();
  }
  askLater(seat, ms) {
    clearTimeout(this.timers["lost" + seat]);
    this.timers["lost" + seat] = setTimeout(() => this.askAboutSeat(seat), ms);
  }
  /** Ask whether to wait for a dropped player or let a computer play for them. */
  askAboutSeat(seat) {
    const e = this.table && this.table.engine, p = e && e.players[seat];
    if (this.closed || !p || !p.remote || !this.offline.has(seat) || e.over) return;
    if (windowOpen()) { this.askLater(seat, 4000); return; }        // after the window that's open now
    this.promptSeat = seat;
    this.promptWin = openWindow({
      title: `${p.name} lost connection`, width: 440,
      body: h("p.msg", {}, "They may be back in a moment, or their phone may have gone to sleep."),
      buttons: [["Keep waiting", () => this.askLater(seat, 30000)], [`Computer plays for ${p.name}`, () => this.computerTakes(seat, "away"), true]],
      onClose: () => { this.promptWin = null; this.promptSeat = null; },
    });
  }
  /** A computer takes over a seat whose player left (why = "left") or is away too long ("away"). */
  computerTakes(seat, why) {
    const e = this.table && this.table.engine, p = e && e.players[seat];
    if (!p || !p.remote) return;
    this.offline.delete(seat);
    clearTimeout(this.timers["lost" + seat]);
    if (why === "away") this.room.replaceSeat(seat);              // tell their device, in case it comes back
    this.table.takeOver(seat);
    netToast(`${p.name} ${why === "left" ? "left" : "is away"} - a computer player takes over`);
    this.publish();
  }

  // ----- guest: views from the host -----
  async view(seat, view, evs) {
    if (this.closed) return;
    if (this.starting) { this.queue.push([view, evs]); return; }
    if (!this.started) {
      this.started = true;
      this.starting = true;
      this.queue = [];
      if (this.win) this.win.close();
      await this.app.startOnlineGame(this, { view });
      this.starting = false;
      this.table.applyView(view, evs);
      for (const [v, ev] of this.queue.splice(0)) this.table.applyView(v, ev);
      return;
    }
    this.table.applyView(view, evs);
  }
  hostPresence(connected) {
    if (this.closed) return;
    const name = this.hostName || "the host";
    if (connected) { this.stopHostLost(); return; }
    if (this.lostWin || (this.table && this.table.engine && this.table.engine.over)) return;
    let left = HOST_WAIT;
    const count = h("p.lost-count");
    this.lostWin = openWindow({
      title: `Lost connection to ${name}`, width: 420,
      body: [h("p.msg", {}, this.started ? "The game picks up where it left off if they come back." : "Waiting for them to come back..."), count],
      buttons: [["Leave game", () => { this.app.onlineEnded(null); }]],
      onClose: () => { this.lostWin = null; clearInterval(this.timers.hostLost); },
    });
    const tick = () => {
      if (left <= 0) { this.app.onlineEnded(`${name} didn't come back, so the game has ended.`); return; }
      count.textContent = `Waiting ${plural(left, "second")}...`;
      left--;
    };
    tick();
    this.timers.hostLost = setInterval(tick, 1000);
  }
  stopHostLost() {
    clearInterval(this.timers.hostLost);
    if (this.lostWin) this.lostWin.close();
  }
}

// ------------------------------------------------------------- windows
function seatPic(st) {
  return st.photo ? h("img.seat-pic", { src: st.photo, alt: "" })
    : isPreset(st.name) ? h("img.seat-pic", { src: `assets/portraits/${encodeURIComponent(baseName(st.name))}.webp`, alt: "" })
    : h("span.seat-pic.blank", {}, (st.name || "?").slice(0, 1).toUpperCase());
}

/**
 * Host lobby: an open seat the host can still change - which computer opponent sits there
 * and how well it plays (used if nobody joins that seat).  onPick(name, level).
 */
function openSeatEditor(app, seats, i, onPick) {
  const st = seats[i];
  const taken = seats.filter((x, k) => k !== i && (x.kind === "open" || x.kind === "cpu")).map((x) => (x.name || "").toLowerCase());
  const opt = (nm) => h("option", { value: nm, selected: nm.toLowerCase() === (st.name || "").toLowerCase(), disabled: taken.includes(nm.toLowerCase()) }, nm);
  const custom = app.store.opponents();
  const known = [...custom, ...FAMILY_OPPONENTS, ...PET_OPPONENTS].map((x) => x.toLowerCase());
  const who = h("select.opp-pick", { "aria-label": `Computer player ${i}` },
    ...(known.includes((st.name || "").toLowerCase()) ? [] : [opt(st.name)]),          // e.g. a peg-colour name
    ...custom.map(opt),
    h("optgroup", { label: "── Rouech / Ruff Family ──" }, ...FAMILY_OPPONENTS.map(opt)),
    h("optgroup", { label: "── Furry Friends ──" }, ...PET_OPPONENTS.map(opt)));
  const lock = forcedLevel(st.name);                                 // Corey: Expert only
  const skill = h("select.skill", { "aria-label": "Skill" },
    ...DIFFICULTIES.map((d) => h("option", { value: d, selected: d === (lock || st.level), disabled: !!lock && d !== lock }, d)));
  who.addEventListener("change", () => onPick(who.value, forcedLevel(who.value) || skill.value));
  skill.addEventListener("change", () => onPick(who.value, skill.value));
  return h("div.seat-row.open.edit", {}, seatPic(st), who, skill);
}

function seatList(seats, meIdx, editor = null) {
  return h("div.seat-list", {}, ...seats.map((st, i) => {
    if (editor && st.kind === "open") return editor(i);
    const tag = i === meIdx ? "You" : st.kind === "me" ? "Host" : st.kind === "guest" ? "Joined"
      : `Computer (${st.level || "Medium"}) unless someone joins`;
    return h("div.seat-row." + st.kind, {}, seatPic(st), h("b", {}, st.name || "Open seat"), h("span", {}, tag));
  }));
}

/**
 * Play Online, from the New Game window.  choices = what's picked there (players, opponents,
 * skills, peg colours, board); hosting uses them.
 */
export function playOnlineWindow(app, choices) {
  const name = app.playerName();
  if (!okName(name)) {
    openWindow({ title: "Play Online", width: 440, body: h("p.msg", {}, "The other players will see your player name, so pick or add a player with your real name first (Game > Switch Player).") });
    return;
  }
  const win = openWindow({
    title: "Play Online", width: "min(440px, 96vw)", cls: "online",
    body: [
      h("p", {}, "Play with family on other phones and computers."),
      h("p.hint", {}, "You'll play as ", h("b", {}, name), "."),
      h("div.ol-choice", {},
        h("button.deal", { type: "button", on: { click: () => { win.close(); hostGame(app, choices); } } }, "Host a game"),
        h("p.hint", {}, `Uses the players, computer opponents and peg colours you picked (${choices.players} players).`),
        h("button.deal.secondary", { type: "button", on: { click: () => { win.close(); joinWindow(app); } } }, "Join a game"),
        h("p.hint", {}, "Type the 4-letter code the host gives you.")),
    ],
    buttons: [["Back", () => { setTimeout(() => app.newGame(true), 0); }]],
  });
}

function hostGame(app, choices) {
  let s = app.saveChoices(choices);
  const names = computerNames(s), levels = computerLevels(s, names);
  const seats = [{ kind: "me", name: app.playerName(), photo: app.store.photo(app.pid) || null }];
  names.forEach((nm, i) => seats.push({ kind: "open", name: nm, level: levels[i],
    photo: isPreset(nm) ? null : app.store.opponentPhoto(baseName(nm)) || null }));
  const net = new NetGame(app, "host");
  net.code = newRoomCode();
  app.setNet(net);
  let opened = false;
  net.room = new HostRoom(net.code, seats, { players: s.players }, {
    onReady: () => { opened = true; render(); },
    onError: (err) => {
      if (net.started) { netToast("Connection problem - moves may not reach the other players"); return; }
      app.leaveOnline();
      openWindow({ title: "Play Online", width: 440, body: [h("p.msg", {}, err.message), h("p.hint", {}, "Check your internet connection and try again.")],
        buttons: [["Back", () => { setTimeout(() => app.newGame(true), 0); }], ["Try again", () => { setTimeout(() => hostGame(app, choices), 0); }, true]] });
    },
    onLobby: () => { if (!net.started) render(); },
    onMove: (seat, action) => { if (net.table) net.table.remoteMove(seat, action); net.publish(); },   // refused moves: their view is re-sent
    onRejoin: () => net.publish(),
    onLeave: (seat) => { if (net.started) net.computerTakes(seat, "left"); },
    onPresence: (seat, connected) => { if (net.started) net.presence(seat, connected); },
  });

  /** The host changed the computer opponent (and skill) in seat i before starting. */
  const pickComputer = (i, name, level) => {
    const st = net.room.seats[i];
    if (!st || st.kind !== "open" || net.started) return;
    const cpu = i - 1;                                                // computer 1 = seat 1
    const cpuNames = [...s.cpu_names], lv = [...s.levels];
    cpuNames[cpu] = name; lv[cpu] = forcedLevel(name) || level;
    s = app.saveChoices({ ...s, cpu_names: cpuNames, levels: lv, difficulty: lv[0] });
    Object.assign(st, { name, level: lv[cpu], photo: isPreset(name) ? null : app.store.opponentPhoto(baseName(name)) || null });
    net.room.sendLobby();
    render();
  };

  const body = h("div.lobby");
  const start = h("button.deal", { type: "button", disabled: true, on: { click: () => startGame() } }, "Start game");
  const render = () => {
    const joined = net.room.seats.filter((x) => x.kind === "guest").length;
    body.replaceChildren(
      h("p.room-code-label", {}, "Room code"), h("div.room-code", {}, net.code),
      h("p.hint", {}, "Tell the other players this code. They tap ", h("b", {}, "Play Online"), ", then ", h("b", {}, "Join a game"), "."),
      seatList(net.room.seats, 0, (i) => openSeatEditor(app, net.room.seats, i, (nm, lv) => pickComputer(i, nm, lv))),
      h("p.hint", {}, joined ? `${joined} joined.` : "Waiting for players to join...", " Empty seats are played by the computer players shown - change who and how well they play until you start."),
      ...(linkName() ? [h("p.hint.link-name", {}, linkName())] : []),
      h("p.join-msg", {}, opened ? "" : "Opening the room..."),
      start);
    start.disabled = !joined;
  };
  render();
  net.win = openWindow({ title: "Play Online", width: "min(480px, 96vw)", cls: "online", body,
    buttons: [["Cancel", null]],
    onClose: () => { net.win = null; if (!net.started) { app.leaveOnline(); setTimeout(() => app.newGame(true), 0); } } });

  async function startGame() {
    const room = net.room;
    if (!room.seats.some((x) => x.kind === "guest") || net.started) return;
    net.started = true;
    // everyone needs a different name at the table
    const used = new Set();
    for (const st of room.seats) {
      let nm = (st.name || "Guest").trim().slice(0, 16) || "Guest";
      const base = nm;
      for (let k = 2; used.has(nm.toLowerCase()); k++) nm = `${base} ${k}`;
      used.add(nm.toLowerCase());
      st.name = nm;
    }
    net.photos = room.seats.map((x) => x.photo || null);
    room.start();
    if (net.win) net.win.close();
    await app.startOnlineGame(net, { seats: room.seats.slice(1).map((x) => ({ name: x.name, remote: x.kind === "guest" })) });
  }
}

function joinWindow(app, msg = "", code = "") {
  const inp = h("input.code-input", { maxlength: 4, autocomplete: "off", autocapitalize: "characters", spellcheck: "false", value: code, placeholder: "ABCD", autofocus: true });
  const note = h("p.join-msg", { html: msg });
  inp.addEventListener("input", () => { inp.value = cleanCode(inp.value); });
  let net = null;
  const go = () => {
    const c = cleanCode(inp.value);
    if (c.length !== 4) { note.textContent = "Room codes are 4 letters."; inp.focus(); return false; }
    note.textContent = `Looking for room ${c}...`;
    net = joinGame(app, c, win);
    return false;                                       // the window stays open until the lobby shows
  };
  const win = openWindow({
    title: "Join a game", width: "min(420px, 96vw)", cls: "online",
    body: [h("div.field", {}, h("label.flabel", {}, "Room code"), inp), h("p.hint", {}, "You'll play as ", h("b", {}, app.playerName()), "."), note],
    buttons: [["Back", () => { if (net) app.leaveOnline(); setTimeout(() => playOnlineWindow(app, app.settings), 0); }], ["Join", go, true]],
    onClose: () => { if (net && !net.lobbyShown && !net.started && app.net === net) app.leaveOnline(); },
  });
  win.retry = (m) => { note.innerHTML = m; };
  return win;
}

function joinGame(app, code, joinWin) {
  app.leaveOnline();
  const net = new NetGame(app, "guest");
  net.code = code;
  app.setNet(net);
  const back = (m) => {                                   // back to the code window with a message
    app.leaveOnline();
    if (joinWin && document.body.contains(joinWin.el)) joinWin.retry(m);
    else { if (net.win) net.win.close(); joinWindow(app, m, code); }
  };
  const body = h("div.lobby");
  net.room = new GuestRoom(code, app.playerName(), app.store.photo(app.pid) || null, {
    onLobby: (info) => {
      net.photos = info.seats.map((x) => x.photo || null);
      net.hostName = info.seats[0].name;
      if (net.started) return;
      const meIdx = info.seats.findIndex((x) => x.id === net.room.me);
      body.replaceChildren(
        h("p.room-code-label", {}, "Room"), h("div.room-code", {}, code),
        seatList(info.seats, meIdx),
        h("p.hint.wait-host", {}, `Waiting for ${info.seats[0].name} to start the game...`));
      if (!net.lobbyShown) {
        net.lobbyShown = true;
        if (joinWin) joinWin.close();
        net.win = openWindow({ title: "Play Online", width: "min(480px, 96vw)", cls: "online", body, buttons: [["Leave", null]],
          onClose: () => { net.win = null; if (!net.started) { app.leaveOnline(); setTimeout(() => app.newGame(true), 0); } } });
      }
    },
    onView: (seat, view, evs) => net.view(seat, view, evs),
    onFull: () => back("That game is full or has already started."),
    onError: (err) => back(`${err.message} Check your internet connection and try again.`),
    onNoHost: () => back(`No game found with code <b>${code}</b>. Check the code, and that the host still has the room open.`),
    onEnd: () => {
      const e = net.table && net.table.engine;
      if (e && e.over) { app.leaveOnline(); return; }                 // the result stays on screen
      app.onlineEnded(`${net.hostName || "The host"} closed the game.`);
    },
    onReplaced: () => app.onlineEnded("You were away too long, so a computer player took your seat."),
    onHostPresence: (connected) => net.hostPresence(connected),
  });
  return net;
}

/** What to ask before leaving an online game part way through (null = not in one). */
export function leaveQuestion(net) {
  if (!net || !net.started) return null;
  return net.role === "host" ? "This ends the online game for everyone." : "A computer player will take your seat.";
}
export { confirmBox };
