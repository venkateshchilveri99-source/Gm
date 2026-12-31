/* DRAW & GUESS: peer-to-peer. The room creator's browser is the server. */
const ME = Math.random().toString(36).slice(2, 12);
const PID = c => "drawguess-v1-" + c;
let peer = null, hostConn = null, hosting = false, roomCode = null, offset = 0, seq = 0;
let store = {};
const conns = new Set(), subs = [], waiting = {};
const now = () => Date.now() + offset;
const copyVal = v => v === undefined || v === null ? null : JSON.parse(JSON.stringify(v));
const get = path => path.split("/").reduce((o, k) => o?.[k], store) ?? null;

function put(path, val) {
  const keys = path.split("/");
  if (keys.some(k => ["__proto__", "constructor", "prototype"].includes(k))) return;
  const last = keys.pop();
  let o = store;
  for (const k of keys) o = o[k] ||= {};
  if (val === null) delete o[last]; else o[last] = val;
}

function apply(changes) {
  changes.forEach(([p, v]) => put(p, v));
  subs.slice().forEach(s => {
    if (changes.some(([p]) => (p + "/").startsWith(s.path + "/") || (s.path + "/").startsWith(p + "/")))
      s.fn(snap(s.path));
  });
}
const snap = path => ({ val: () => get(path), exists: () => get(path) !== null });

// Host only: apply changes and send them to everyone
function commit(changes) {
  changes = changes.filter(([p, v]) => JSON.stringify(get(p)) !== JSON.stringify(v));
  if (!changes.length) return;
  conns.forEach(c => c.open && c.send({ changes, time: Date.now() }));
  apply(changes);
}

// test = [path, expectedJSON] makes joining safe when two people join at once
function write(changes, test) {
  if (hosting) { commit(changes); return Promise.resolve(true); }
  if (!hostConn?.open) return Promise.resolve(false);
  return new Promise(done => {
    waiting[++seq] = done;
    hostConn.send({ id: seq, changes, test });
  });
}

function closeNet() {
  const p = peer;
  peer = hostConn = roomCode = null;
  hosting = false; offset = 0; store = {}; conns.clear(); subs.length = 0;
  Object.values(waiting).forEach(done => done(false));
  p?.destroy();
}

function openHost(c) {
  closeNet();
  return new Promise((ok, fail) => {
    const p = peer = new Peer(PID(c));
    p.on("error", e => fail(Error("Could not create the room: " + e.type)));
    p.on("disconnected", () => !p.destroyed && p.reconnect());
    p.on("open", () => { hosting = true; roomCode = c; ok(); });
    p.on("connection", conn => {
      const who = String(conn.metadata);
      const root = "rooms/" + c;
      conn.on("open", () => {
        conns.add(conn);
        conn.send({ changes: [[root, get(root)]], time: Date.now(), hello: true });
      });
      conn.on("data", m => {
        const safe = m.changes.every(([path]) => path === root || path.startsWith(root + "/"));
        const ok = safe && (!m.test || JSON.stringify(get(m.test[0])) === m.test[1]);
        if (ok) commit(m.changes);
        conn.send({ ack: m.id, ok });
      });
      conn.on("close", () => {
        conns.delete(conn);
        if (get(`${root}/players/${who}`)) commit([[`${root}/players/${who}/online`, false]]);
      });
    });
  });
}

function openClient(c) {
  closeNet();
  return new Promise((ok, fail) => {
    const p = peer = new Peer();
    const t = setTimeout(() => fail(Error("Could not reach that room.")), 10000);
    p.on("error", () => { clearTimeout(t); fail(Error("Room not found.")); });
    p.on("open", () => {
      const conn = hostConn = p.connect(PID(c), { metadata: ME, reliable: true });
      conn.on("data", m => {
        if (m.ack) { waiting[m.ack]?.(m.ok); delete waiting[m.ack]; return; }
        offset = m.time - Date.now();
        apply(m.changes);
        if (m.hello) { clearTimeout(t); roomCode = c; ok(); }
      });
      conn.on("close", () => {
        if (hostConn !== conn) return;
        hostConn = null;
        apply([["rooms/" + c, null]]);
      });
    });
  });
}

// Small stand-in for the Firebase database calls used below
function makeRef(path) {
  return {
    child: k => makeRef(path + "/" + k),
    push: v => {
      const r = makeRef(path + "/s" + now().toString(36) + Math.random().toString(36).slice(2, 6));
      if (v !== undefined) r.set(v);
      return r;
    },
    set: v => write([[path, copyVal(v)]]),
    remove: () => write([[path, null]]),
    update: o => write(Object.entries(o).map(([k, v]) => [path + "/" + k, copyVal(v)])),
    async transaction(fn) {
      for (let i = 0; i < 10; i++) {
        const before = JSON.stringify(get(path));
        const next = fn(JSON.parse(before));
        if (next === undefined) break;
        if (await write([[path, copyVal(next)]], [path, before])) return { committed: true };
      }
      return { committed: false };
    },
    on: (_, fn) => { subs.push({ path, fn }); fn(snap(path)); },
    off: () => { for (let i = subs.length; i--;) if ((subs[i].path + "/").startsWith(path + "/")) subs.splice(i, 1); },
    once: async () => snap(path),
    onDisconnect: () => ({ set() {} })   // the host handles disconnects
  };
}
const db = { ref: makeRef };

// 2. HELPERS
const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];

const esc = t => String(t ?? "").replace(/[&<>"']/g, c => ({
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;"
}[c]));

const COLORS = [
  "#111111", "#e53935", "#1e66f5",
  "#2e9e44", "#f5c400", "#fb8500",
  "#8e44ad", "#ec5fa0", "#8b5a2b"
];

const AVATARS = [..."🐱🐶🦊🐼🐸🐵🦁🐙🦄🐧"];

const WORDS = {
  easy: [
    "Lighthouse", "Volcano", "Parachute", "Telescope", "Windmill", "Octopus", "Astronaut", "Scarecrow", "Treasure Chest", "Roller Coaster", "Skeleton", "Waterfall", "Jellyfish", "Submarine", "Pyramid", "Hourglass", "Compass", "Dreamcatcher", "Fire Extinguisher", "Traffic Light"
  ],
  medium: [
    "Stethoscope", "Chandelier", "Excavator", "Typewriter", "Accordion", "Escalator", "Periscope", "Catapult", "Boomerang", "Chameleon", "Gondola", "Quicksand", "Ventriloquist", "Lumberjack", "Tightrope Walker", "Suspension Bridge", "Vending Machine", "Solar Eclipse", "Message in a Bottle", "Scuba Diver"
  ],
  hard: [
    "Photosynthesis", "Gravity", "Hibernation", "Archaeologist", "Evolution", "Nightmare", "Camouflage", "Echo", "Jet Lag", "Time Travel", "Mirage", "Sleepwalking", "Stock Market", "Black Hole", "Rush Hour", "Deja Vu", "Global Warming", "Brainstorm", "Electricity", "Orchestra"
  ]
};

// 3. GAME STATE
let uid = ME;
let code = null;
let roomRef = null;
let roomData = null;
let avatar = "🐱";
let page = "home";

let strokes = {};
let currentStroke = null;
let redoStack = [];

let color = COLORS[0];
let size = 10;
let tool = "pen";

let timer = null;
let gameInterval = null;
let typingTime = 0;
let lastTurn = 0;
let lastPhase = "";
let currentStrokeRef = null;

let connected = false;
let changingRoom = false;

// 4. NOTIFICATIONS
function toast(message) {
  const el = $("#toast");
  el.textContent = message;
  el.classList.add("on");

  clearTimeout(el.t);
  el.t = setTimeout(() => el.classList.remove("on"), 2500);
}

// 5. NAVIGATION
function go(id) {
  if (id === page) return;

  const old = $("#" + page);
  page = id;

  old?.classList.add("out");

  setTimeout(() => {
    $$(".page").forEach(p =>
      p.classList.remove("on", "out")
    );

    $("#" + page)?.classList.add("on");
    window.scrollTo(0, 0);
  }, 200);

  if (id === "board") hall();
}

// 6. RANDOM ROOM CODE
function generateCode() {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let result = "";

  for (let i = 0; i < 5; i++) {
    result += chars[Math.floor(Math.random() * chars.length)];
  }

  return result;
}

// 7. RANDOM WORD
function randomWord(difficulty, used = []) {
  let pool = difficulty === "surprise"
    ? Object.values(WORDS).flat()
    : WORDS[difficulty] || WORDS.easy;

  let available = pool.filter(w => !used.includes(w));

  if (!available.length) available = pool;

  return available[Math.floor(Math.random() * available.length)];
}

// 8. PLAYER LIST
function getPlayers() {
  return Object.entries(roomData?.players || {})
    .map(([id, p]) => ({ ...p, uid: id }))
    .sort((a, b) => a.seat - b.seat);
}

function isHost() {
  return roomData?.host === uid;
}

function isDrawer() {
  return roomData?.drawer === uid;
}

// 9. ROOM CREATION AND JOINING
async function enter(requestedCode, button) {
  if (!uid) {
  try {
    const result = await auth.signInAnonymously();
    uid = result.user.uid;
  } catch (error) {
    console.error(error);
    return toast("Firebase login failed: " + error.message);
  }
}

  const name = $("#" + page + " .name").value.trim();

  if (!name) return toast("Enter your player name.");

  if (requestedCode === "") {
    return toast("Enter the room code.");
  }

  button?.classList.add("busy");

  try {
    let roomCode = requestedCode;

    // Create a new room
    if (roomCode === null) {
      let created = false;

      for (let i = 0; i < 10; i++) {
        roomCode = generateCode();

        await openHost(roomCode).catch(() => {});
        if (!hosting) continue;
        const ref = db.ref("rooms/" + roomCode);

        const result = await ref.transaction(current => {
          if (current !== null) return;

          return {
            host: uid,
            phase: "lobby",
            secs: 60,
            rounds: 3,
            diff: "easy",
            round: 0,
            turn: -1,
            drawer: null,
            word: "",
            used: [],
            endsAt: 0,
            turnId: 0,
            banned: {},
            players: {},
            msgs: {},
            strokes: {}
          };
        });

        if (result.committed) {
          created = true;
          break;
        }
      }

      if (!created) throw Error("Could not create a room. Try again.");

      for (const el of $$("#create select")) {
        await db.ref(`rooms/${roomCode}/${el.dataset.k}`)
          .set(el.dataset.k === "diff" ? el.value : Number(el.value));
      }
    }

    roomCode = roomCode.toUpperCase();

    if (!hosting) await openClient(roomCode);
    const ref = db.ref("rooms/" + roomCode);

    // Join room transaction
    const result = await ref.transaction(room => {
      if (!room) return;

      if (room.banned?.[uid]) return;

      room.players ||= {};

      const existing = room.players[uid];

      if (existing) {
        existing.name = name.slice(0, 16);
        existing.avatar = avatar;
        existing.online = true;
        return room;
      }

      if (room.phase !== "lobby") return;

      const players = Object.values(room.players);

      if (players.length >= 10) return;

      const usedSeats = players.map(p => p.seat);

      let seat = 0;
      while (usedSeats.includes(seat)) seat++;

      room.players[uid] = {
        name: name.slice(0, 16),
        avatar,
        seat,
        score: 0,
        correct: 0,
        gained: 0,
        guessed: false,
        online: true,
        lastGuess: 0
      };

      return room;
    });

    if (!result.committed) {
      throw Error("Room unavailable, full, or game already started.");
    }

    code = roomCode;

    localStorage.setItem("dg", JSON.stringify({
      code,
      name
    }));

    connect();

  } catch (error) {
    closeNet();
    toast(error.message);
  }

  button?.classList.remove("busy");
}

// 10. CONNECT TO ROOM
function connect() {
  if (!code || changingRoom) return;

  changingRoom = true;

  roomRef = db.ref("rooms/" + code);

  // Mark player online
  const playerRef = roomRef.child("players/" + uid);

  playerRef.child("online").onDisconnect().set(false);

  playerRef.child("online").set(true);

  // Listen to complete room state
  roomRef.on("value", snapshot => {
    const data = snapshot.val();

    if (!data) {
      leave(false);
      toast("Room no longer exists.");
      return;
    }

    roomData = data;
    render(data);
  });

  // Listen to drawing updates
  roomRef.child("strokes").on("value", snapshot => {
    strokes = snapshot.val() || {};
    if (!currentStroke) redraw();   // do not overwrite the line being drawn
  });

  // Keep player presence alive
  clearInterval(timer);

  timer = setInterval(() => {
    playerRef.child("online").set(true).catch(() => {});
    syncGame();
  }, 2000);

  changingRoom = false;
}

// 11. ROOM SYNCHRONIZATION
async function syncGame() {
  if (!roomRef || !roomData || !isHost()) return;

  const phase = roomData.phase;
  const now = Date.now() + offset;

  const others = getPlayers().filter(p => p.online && p.uid !== roomData.drawer);
  const allGuessed = phase === "draw" && others.length && others.every(p => p.guessed);

  if (now < roomData.endsAt && !allGuessed) return;

  try {
    if (phase === "choose") {
      await roomRef.child("phase").transaction(v =>
        v === "choose" ? "draw" : v
      );

      await roomRef.update({
        endsAt: now + roomData.secs * 1000
      });

    } else if (phase === "draw") {
      await roomRef.child("phase").transaction(v =>
        v === "draw" ? "results" : v
      );

      await roomRef.update({
        endsAt: now + 12000
      });

    } else if (phase === "results") {
      await nextTurn();
    }

  } catch (error) {
    console.error(error);
  }
}

// 12. LEAVE ROOM
async function leave(tell = true) {
  clearInterval(timer);
  clearInterval(gameInterval);

  if (roomRef) {
    roomRef.off();

    if (tell && uid) {
      await roomRef.child("players/" + uid).remove().catch(() => {});
    }

    if (roomData?.host === uid) {
      const players = getPlayers().filter(p => p.uid !== uid && p.online);

      if (players.length) {
        await roomRef.child("host").set(players[0].uid);
      }
    }

    if (!Object.keys(roomData?.players || {}).filter(id => id !== uid).length) {
      await roomRef.remove().catch(() => {});
    }
  }

  code = null;
  roomRef = null;
  roomData = null;
  strokes = {};
  currentStroke = null;

  closeNet();

  document.body.className = "";
  go("home");
}

// 13. GAME ACTIONS
async function act(action, value = "") {
  if (!roomRef || !roomData) return;

  try {
    const ref = roomRef;

    if (action === "draw") {
      if (!isDrawer() || roomData.phase !== "choose") return;

      await ref.update({
        phase: "draw",
        endsAt: now() + roomData.secs * 1000
      });

    } else if (action === "shuffle") {
      if (!isDrawer() || roomData.phase !== "choose") return;

      const word = randomWord(roomData.diff, roomData.used || []);

      await ref.update({
        word,
        used: [...(roomData.used || []), word]
      });

    } else if (action === "start") {
      if (!isHost()) return;

      const players = getPlayers().filter(p => p.online);

      if (players.length < 2) {
        return toast("You need at least 2 players.");
      }

      await ref.update({
        phase: "lobby",
        round: 0,
        turn: -1
      });

      await nextTurn(true);

    } else if (action === "next") {
      if (!isHost()) return;
      await nextTurn();

    } else if (action === "lobby") {
      if (!isHost()) return;

      await ref.update({
        phase: "lobby",
        round: 0,
        turn: -1,
        drawer: null
      });

    } else if (["secs", "rounds", "diff"].includes(action)) {
      if (!isHost() || roomData.phase !== "lobby") return;

      const allowed = {
        secs: [30, 60, 90, 120],
        rounds: [1, 2, 3, 5, 10],
        diff: ["easy", "medium", "hard", "surprise"]
      };

      const val = action === "diff" ? value : Number(value);

      if (!allowed[action].includes(val)) return;

      await ref.child(action).set(val);

    } else if (action === "kick") {
      if (!isHost() || value === uid) return;

      await ref.update({
        ["players/" + value]: null,
        ["banned/" + value]: true
      });

    } else if (action === "leave") {
      await leave();

    }

  } catch (error) {
    toast(error.message);
  }
}

// 14. NEXT DRAWER
async function nextTurn(first = false) {
  if (!roomRef || !roomData || !isHost()) return;

  const players = getPlayers()
    .filter(p => p.online)
    .sort((a, b) => a.seat - b.seat);

  if (players.length < 2) {
    await roomRef.update({ phase: "over", endsAt: 0 });
    return;
  }

  let round = first ? 1 : roomData.round;
  let index = first ? -1 : players.findIndex(p => p.uid === roomData.drawer);

  if (!first && index >= players.length - 1) {
    round++;
    index = -1;
  }

  if (round > roomData.rounds) {
    const ranked = [...getPlayers()].sort((a, b) => b.score - a.score);

    await roomRef.update({
      phase: "over",
      winner: ranked[0]?.uid || null,
      endsAt: 0
    });

    return;
  }

  const drawer = players[index + 1];

  if (!drawer) return;

  const word = randomWord(roomData.diff, roomData.used || []);

  const updates = {
    phase: "choose",
    round,
    turn: drawer.seat,
    drawer: drawer.uid,
    word,
    used: [...(roomData.used || []), word],
    endsAt: now() + 15000,
    turnId: (roomData.turnId || 0) + 1,
    strokes: {}
  };

  for (const p of players) {
    updates["players/" + p.uid + "/guessed"] = false;
    updates["players/" + p.uid + "/gained"] = 0;
  }

  await roomRef.update(updates);
}

// 15. GUESSING
async function guess() {
  const input = $("#guess");
  const answer = input.value.trim();

  if (!answer) return toast("Type a guess first.");

  input.value = "";

  if (!roomRef || !roomData || roomData.phase !== "draw") return;

  if (isDrawer()) return;

  const player = roomData.players?.[uid];

  if (!player || player.guessed) return;

  const now = Date.now() + offset;

  if (now - (player.lastGuess || 0) < 700) {
    return toast("Slow down a little.");
  }

  const clean = s => s.toLowerCase().replace(/[^a-z0-9]/g, "");

  const a = clean(answer);
  const b = clean(roomData.word || "");

  if (!a) return;

  if (a === b) {
    const points = Math.round(
      50 + 150 * Math.max(0, roomData.endsAt - now) /
      (roomData.secs * 1000)
    );

    const updates = {};

    updates["players/" + uid + "/guessed"] = true;
    updates["players/" + uid + "/score"] =
      (player.score || 0) + points;
    updates["players/" + uid + "/gained"] = points;
    updates["players/" + uid + "/correct"] =
      (player.correct || 0) + 1;
    updates["players/" + uid + "/lastGuess"] = now;

    const drawer = roomData.players?.[roomData.drawer];

    if (drawer) {
      updates["players/" + roomData.drawer + "/score"] =
        (drawer.score || 0) + 40;

      updates["players/" + roomData.drawer + "/gained"] =
        (drawer.gained || 0) + 40;
    }

    await roomRef.update(updates);

    await roomRef.child("msgs").push({
      body: player.name + " guessed correctly!",
      time: now
    });

    effect(true, "Correct! You won the round 🎉");
    confetti();

  } else {
    await roomRef.child("players/" + uid + "/lastGuess").set(now);

    if (b.includes(a) || a.includes(b) ||
        (a.length > 3 && b.length > 3 &&
         levenshtein(a, b) <= 2)) {
      effect(false, "Almost! Try again.");
    }
    if (!(b.includes(a) || a.includes(b) ||
        (a.length > 3 && b.length > 3 && levenshtein(a, b) <= 2))) {
      effect(false, "Wrong! Try again.");
    }
    if (!a.includes(b)) {
      await roomRef.child("msgs").push({
        body: player.name + ": " + answer.slice(0, 40),
        time: now
      });
    }
  }
}

// 16. LEVENSHTEIN DISTANCE
function levenshtein(a, b) {
  const dp = Array.from({ length: b.length + 1 }, (_, i) => [i]);

  for (let j = 1; j <= a.length; j++) dp[0][j] = j;

  for (let i = 1; i <= b.length; i++) {
    for (let j = 1; j <= a.length; j++) {
      dp[i][j] = Math.min(
        dp[i - 1][j] + 1,
        dp[i][j - 1] + 1,
        dp[i - 1][j - 1] + (b[i - 1] === a[j - 1] ? 0 : 1)
      );
    }
  }

  return dp[b.length][a.length];
}

// 17. RENDER GAME
let lastWin = 0;

function render(s) {
  const previous = roomData;
  roomData = s;

  const host = isHost();
  const mine = isDrawer();

  const players = getPlayers();
  const ranked = [...players].sort((a, b) => b.score - a.score);

  const me = s.players?.[uid];
  const artist = s.players?.[s.drawer];

  document.body.className = host ? "host-view" : "guest-view";

  if (s.turnId !== lastTurn) {
    lastTurn = s.turnId;
    redoStack = [];
    $("#guess").value = "";
    $("#ownWord").value = "";
    strokes = {};
    redraw();
  }

  // Tell everyone when someone guesses the word
  const win = Object.values(s.msgs || {})
    .filter(m => m.body.endsWith(" guessed correctly!"))
    .sort((a, b) => a.time - b.time).pop();
  if (win && win.time !== lastWin) {
    lastWin = win.time;
    if (!win.body.startsWith((me?.name || "") + " guessed")) toast("🎉 " + win.body);
  }

  const changed = s.phase !== lastPhase;
  lastPhase = s.phase;

  // Settings
  $$("#lobbySet select, #nextDiff").forEach(el => {
    const key = el.dataset.k || "diff";
    el.value = s[key];
    el.disabled = !host;
  });

  // Lobby
  if (s.phase === "lobby") {
    go("lobby");

    $("#code").textContent = s.code || code;
    $("#count").textContent = `${players.length}/10 players`;

    $("#slots").innerHTML = Array.from({ length: 10 }, (_, i) => {
      const p = players.find(x => x.seat === i);

      if (p) {
        return `
          <div class="slot">
            <i>${esc(p.avatar)}</i>
            <b>${esc(p.name)}</b>
            <p>${p.uid === s.host ? "Host, " : ""}
            ${p.online ? "connected" : "disconnected"}</p>
            ${host && p.uid !== uid
              ? `<button class="link" data-kick="${p.uid}">Remove</button>`
              : ""}
          </div>`;
      }

      return `<div class="slot empty">Open seat ${i + 1}</div>`;
    }).join("");

    return;
  }

  // Game
  if (s.phase === "choose" || s.phase === "draw") {
    go("game");

    $("#round").textContent = `ROUND ${s.round}/${s.rounds}`;

    $("#drawer").textContent = mine
      ? "You are drawing"
      : `${artist?.name || "Someone"} is ${
          s.phase === "draw" ? "drawing" : "getting ready"
        }`;

    $("#num").textContent = `${players.length} players`;

    $("#hint").textContent =
      !mine && s.phase === "draw" ? halfWord(s.word || "") : "";

    $("#secret").hidden = !mine;
    $("#secret h2").textContent = mine ? (s.word || "").toUpperCase() : "";

    $("#pre").hidden = s.phase !== "choose";

    $("#tools").style.visibility = mine ? "visible" : "hidden";

    $("#guessBar").hidden =
      mine || me?.guessed || s.phase !== "draw";

    html($(".live"), rows(ranked));

    const correct = players.filter(p => p.guessed).length;

    const messages = Object.values(s.msgs || {})
      .sort((a, b) => a.time - b.time)
      .slice(-20);

    html($("#chat"),
      (correct > 1
        ? `<li><b>${correct} players got it right!</b></li>`
        : "") +
      (messages.map(m => {
        const ok = m.body.endsWith(" guessed correctly!");
        return `<li style="color:${ok ? "#0a7d32" : "#c62828"}">${ok ? "✅" : "❌"} ${esc(m.body)}</li>`;
      }).join("") || "<li>💬 Guesses appear here</li>")
    );
    $("#chat").scrollTop = $("#chat").scrollHeight;

    return;
  }

  // Results
  if (s.phase === "results") {
    go("results");

    $("#answer").textContent = (s.word || "").toUpperCase();

    $("#artist").textContent =
      `Drawn by ${artist?.name || "a player who left"}. ` +
      `${players.filter(p => p.guessed).map(p => p.name).join(", ") ||
      "Nobody"} guessed correctly.`;

    html($(".res"), rows(ranked, true));

    return;
  }

  // Game over
  if (s.phase === "over") {
    go("over");

    $("#winner").textContent = ranked[0]?.name || "No winner";

    html($(".podium"), rows(ranked.slice(0, 3)));

    if (changed) {
      saveLeaderboard();
      confetti();
    }
  }
}

function html(el, content) {
  if (el && el._h !== content) {
    el._h = content;
    el.innerHTML = content;
  }
}

function rows(list, gained = false) {
  return list.map((p, i) => `
    <li>
      <b>${i + 1}</b>
      <span>
        ${esc(p.avatar)} ${esc(p.name)}
        ${p.uid === roomData.drawer && !gained ? " ✏️" : ""}
        <small>${p.correct || 0} correct${p.online ? "" : ", disconnected"}</small>
      </span>
      ${gained ? `<em>+${p.gained || 0}</em>` : ""}
      <b>${p.score || 0}</b>
    </li>
  `).join("");
}

// 18. TIMER
setInterval(() => {
  if (!roomData) return;

  const left = Math.max(
    0,
    Math.ceil((roomData.endsAt - now()) / 1000)
  );

  const total = roomData.phase === "draw"
    ? roomData.secs
    : 15;

  $("#time").textContent = left;

  $("#arc").style.strokeDashoffset =
    100 - 100 * Math.min(1, left / total);

  $(".ring").classList.toggle(
    "low",
    roomData.phase === "draw" && left <= 10
  );

}, 250);

// 19. LEADERBOARD (saved on each device)
const scores = () => {
  try { return JSON.parse(localStorage.getItem("dg-hall")) || []; } catch { return []; }
};

function hall() {
  $("#hall").innerHTML = scores().map((p, i) =>
    `<li><b>${i + 1}</b><span>${esc(p.name)}</span><b>${Number(p.score)}</b></li>`
  ).join("") || "<li>No finished games yet.</li>";
}

// 20. SAVE LEADERBOARD
function saveLeaderboard() {
  const w = getPlayers().sort((a, b) => b.score - a.score)[0];
  if (!w?.score) return;
  localStorage.setItem("dg-hall", JSON.stringify(
    [...scores(), { name: w.name, score: w.score }]
      .sort((a, b) => b.score - a.score).slice(0, 10)));
}

// Show the guesses right under the drawing board
$(".mid").insertBefore($("#chat"), $("#typing"));
$("#chat").style.maxHeight = "130px";

// Big correct / wrong effect. Placed high so a phone keyboard does not cover it.
document.head.insertAdjacentHTML("beforeend", `<style>
#fx{position:fixed;left:50%;top:28%;translate:-50% -50%;width:min(86vw,340px);padding:22px 16px;border-radius:24px;
 color:#fff;text-align:center;font-weight:700;font-size:1.5rem;z-index:15;pointer-events:none}
#fx b{display:block;font-size:4rem;line-height:1.2}
#fx.ok{background:#0a7d32;animation:pop .5s both}
#fx.no{background:#c62828;animation:shake .5s both}
@keyframes pop{from{opacity:0;scale:.3}70%{scale:1.1}}
@keyframes shake{20%,60%{transform:translateX(-18px)}40%,80%{transform:translateX(18px)}}
</style>`);

let fxTimer;
function effect(ok, text) {
  $("#fx")?.remove();
  document.body.insertAdjacentHTML("beforeend",
    `<div id="fx" class="${ok ? "ok" : "no"}" role="alert"><b>${ok ? "✅" : "❌"}</b>${esc(text)}</div>`);
  navigator.vibrate?.(ok ? [80, 40, 80] : 200);
  clearTimeout(fxTimer);
  fxTimer = setTimeout(() => $("#fx")?.remove(), ok ? 2500 : 1300);
}

// Half-shown word for guessers
$("#secret").insertAdjacentHTML("afterend",
  `<p id="hint" style="text-align:center;font-size:1.6rem;font-weight:700;letter-spacing:3px;color:#111;white-space:pre-wrap"></p>`);
const halfWord = w => w.split(" ")
  .map(part => [...part].map((c, i) => i % 2 ? "_" : c.toUpperCase()).join(" "))
  .join("    ");

// The drawer can type their own word
$("#pre").insertAdjacentHTML("beforeend",
  `<div style="margin-top:8px"><input id="ownWord" maxlength="30" placeholder="Or type your own word" aria-label="Your own word">
   <button class="btn" id="useWord">Use my word</button></div>`);

// Give extra time once the drawer starts typing
$("#ownWord").onfocus = () => {
  if (isDrawer() && roomData.phase === "choose") roomRef.child("endsAt").set(now() + 45000);
};

$("#useWord").onclick = async () => {
  const word = $("#ownWord").value.trim().replace(/\s+/g, " ");
  if (!/^[a-z0-9 ]{2,30}$/i.test(word)) return toast("Use 2 to 30 English letters or numbers.");
  if (!isDrawer() || roomData.phase !== "choose") return;
  await roomRef.update({ word });
  await act("draw");
};

// 21. CANVAS
const cv = $("canvas");
const ctx = cv.getContext("2d");

function point(e) {
  const r = cv.getBoundingClientRect();

  return [
    Math.round((e.clientX - r.left) * 800 / r.width),
    Math.round((e.clientY - r.top) * 600 / r.height)
  ];
}

function drawStroke(s) {
  if (!s) return;

  if (s.clear) {
    ctx.clearRect(0, 0, 800, 600);
    return;
  }

  const p = s.points || [];

  if (p.length < 2) return;

  ctx.strokeStyle = s.color;
  ctx.lineWidth = s.width;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  ctx.beginPath();
  ctx.moveTo(p[0], p[1]);

  for (let i = 2; i < p.length; i += 2) {
    ctx.lineTo(p[i], p[i + 1]);
  }

  ctx.stroke();
}

function redraw() {
  ctx.clearRect(0, 0, 800, 600);

  Object.values(strokes).forEach(drawStroke);
}

// 22. START DRAWING
cv.onpointerdown = async e => {
  if (!roomData || !isDrawer() || roomData.phase !== "draw") return;

  cv.setPointerCapture(e.pointerId);

  redoStack = [];

  const p = point(e);

  currentStroke = {
    color: tool === "eraser" ? "#ffffff" : color,
    width: size,
    points: [...p, ...p]
  };

  currentStrokeRef = roomRef.child("strokes").push();

  drawStroke(currentStroke);

  await currentStrokeRef.set(currentStroke);
};

// 23. LIVE DRAWING
let lastWrite = 0;

cv.onpointermove = e => {
  if (!currentStroke || !currentStrokeRef) return;

  // Draw only the new pieces on this screen, so it feels instant
  const events = e.getCoalescedEvents?.();
  for (const ev of events?.length ? events : [e]) {
    const last = currentStroke.points.slice(-2);
    const p = point(ev);
    currentStroke.points.push(...p);
    drawStroke({ ...currentStroke, points: [...last, ...p] });
  }

  // Send to other players about 30 times a second
  if (now() - lastWrite > 33) {
    lastWrite = now();
    currentStrokeRef.set(currentStroke).catch(console.error);
  }
};

cv.onpointerup = () => {
  if (!currentStroke || !currentStrokeRef) return;

  currentStrokeRef.set(currentStroke).catch(console.error);

  currentStroke = null;
  currentStrokeRef = null;
};

cv.onpointercancel = cv.onpointerup;

// 24. UNDO / REDO / CLEAR
async function edit(action) {
  if (!roomData || !isDrawer() || roomData.phase !== "draw") return;

  const keys = Object.keys(strokes);

  if (action === "undo" && keys.length) {
    const key = keys[keys.length - 1];

    redoStack.push(strokes[key]);

    await roomRef.child("strokes/" + key).remove();

  } else if (action === "redo" && redoStack.length) {
    const stroke = redoStack.pop();

    await roomRef.child("strokes").push(stroke);

  } else if (action === "clear") {
    redoStack = [];
    await roomRef.child("strokes").remove();
  }
}

// 25. COLOUR BUTTONS
$("#colors").innerHTML = COLORS.map((c, i) => `
  <button
    data-color="${c}"
    style="background:${c}"
    class="${i === 0 ? "sel" : ""}"
    aria-label="Colour ${i + 1}">
  </button>
`).join("");

// 26. SETTINGS
const OPTS = {
  secs: ["Drawing time", [30, 60, 90, 120], 60],
  rounds: ["Rounds", [1, 2, 3, 5, 10], 3],
  diff: ["Difficulty", ["easy", "medium", "hard", "surprise"], "easy"]
};

const options = key => OPTS[key][1].map(v => `
  <option value="${v}" ${v === OPTS[key][2] ? "selected" : ""}>
    ${v}${key === "secs" ? " seconds" : ""}
  </option>
`).join("");

$$(".settings").forEach(box => {
  box.innerHTML = Object.keys(OPTS).map(key => `
    <label>
      ${OPTS[key][0]}
      <select data-k="${key}">${options(key)}</select>
    </label>
  `).join("");
});

$("#nextDiff").innerHTML = options("diff");

// 27. AVATARS
$$(".avatars").forEach(box => {
  box.innerHTML = AVATARS.map(a => `
    <button data-av="${a}" class="${a === avatar ? "sel" : ""}">
      ${a}
    </button>
  `).join("");
});

// 28. GUESS INPUT
$("#send").onclick = guess;

$("#guess").onkeydown = e => {
  if (e.key === "Enter") guess();
};

$("#guess").oninput = () => {
  if (now() - typingTime > 1000) {
    typingTime = now();

    if (roomData) {
      roomRef.child("typing/" + uid).set(now());
    }
  }
};

// 29. BUTTON CONTROLS
document.addEventListener("click", e => {
  const b = e.target.closest("button");

  if (!b) return;

  if (b.classList.contains("btn")) {
    const r = b.getBoundingClientRect();
    const ripple = document.createElement("span");

    ripple.className = "ripple";

    ripple.style.cssText =
      `left:${e.clientX - r.left - 10}px;top:${e.clientY - r.top - 10}px`;

    b.append(ripple);

    setTimeout(() => ripple.remove(), 600);
  }

  const d = b.dataset;

  const pick = selector => {
    $$(selector).forEach(x => x.classList.remove("sel"));
    b.classList.add("sel");
  };

  if (d.go) {
    code ? toast("Exit the room first.") : go(d.go);
  }

  if (d.scroll) {
    go("home");
    setTimeout(() => $("#" + d.scroll).scrollIntoView(), 260);
  }

  if (d.act) act(d.act);

  if (d.kick) act("kick", d.kick);

  if (d.leave !== undefined) leave();

  if (d.av) {
    avatar = d.av;

    $$(".avatars button").forEach(x =>
      x.classList.toggle("sel", x.dataset.av === avatar)
    );
  }

  if (d.tool) {
    tool = d.tool;
    pick("[data-tool]");
  }

  if (d.color) {
    color = d.color;
    tool = "pen";
    pick("[data-color]");
  }

  if (d.size) {
    size = Number(d.size);
    pick("[data-size]");
  }

  if (d.edit) edit(d.edit);
});

// 30. CREATE AND JOIN BUTTONS
$("#createBtn").onclick = e =>
  enter(null, e.currentTarget);

$("#joinBtn").onclick = e =>
  enter($("#codeIn").value.trim().toUpperCase(), e.currentTarget);

// 31. COPY ROOM CODE AND INVITATION
async function copy(text) {
  try {
    await navigator.clipboard.writeText(text);
    toast("Copied!");
  } catch {
    toast(text);
  }
}

$("#copyCode").onclick = () => copy(code);

$("#copyLink").onclick = () =>
  copy(`${location.origin}${location.pathname}?room=${code}`);

// 32. CONFETTI
function confetti() {
  for (let i = 0; i < 90; i++) {
    const c = document.createElement("i");

    c.className = "confetti";

    c.style.cssText = `
      left:${Math.random() * 100}vw;
      background:${COLORS[i % COLORS.length]};
      animation-delay:${Math.random()}s
    `;

    document.body.append(c);

    setTimeout(() => c.remove(), 4500);
  }
}

// 33. INITIAL LOADER
$("#loader h1").innerHTML = [..."DRAW & GUESS"]
  .map((c, i) => `<span style="animation-delay:${i * 0.07}s">${esc(c)}</span>`).join("");

setTimeout(() => {
  $("#loader").style.opacity = 0;

  setTimeout(() => $("#loader")?.remove(), 500);
}, 1700);

// 34. INVITATION LINKS
const invite = new URLSearchParams(location.search).get("room");
if (invite) {
  $("#codeIn").value = invite.toUpperCase();
  go("join");
}

// 35. CURSOR EFFECT
addEventListener("pointermove", e => {
  $("#dot").style.left = e.clientX + "px";
  $("#dot").style.top = e.clientY + "px";
});

$("#side").open = true;
