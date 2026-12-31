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
    "Apple", "Ball", "Cat", "Dog", "House", "Car",
    "Sun", "Moon", "Chair", "Table", "Book", "Pencil",
    "Phone", "Pizza", "Ice Cream", "Tree", "Flower",
    "Fish", "Clock", "Shoes", "Bottle", "Cup", "Banana",
    "Umbrella", "Bicycle", "Key", "Bed", "Door", "Star",
    "Cloud", "Cake", "Shirt", "Train", "Bus", "Bird",
    "Rabbit", "Football", "Glasses", "Camera", "Mountain",
    "Heart", "Crown", "School", "Hat", "Candle", "Spoon",
    "Egg", "Guitar", "Boat"
  ],

  medium: [
    "Airplane", "Rainbow", "Elephant", "Kangaroo", "Robot",
    "Castle", "Dinosaur", "Helicopter", "Snowman", "Backpack",
    "Lighthouse", "Volcano", "Football Stadium", "Skateboard",
    "Washing Machine", "Toothbrush", "Parachute", "Telescope",
    "Aquarium", "Firefighter", "Traffic Light", "Windmill",
    "Roller Coaster", "Octopus", "Astronaut", "Shopping Cart",
    "Treasure Chest", "Dragon", "Police Car", "Water Bottle",
    "Camping Tent", "Popcorn Machine", "Coffee Machine",
    "Spider Web", "Bowling Alley", "Birthday Party",
    "Ice Skating", "Scarecrow", "Hot Air Balloon", "Pirate Ship",
    "Snowboard", "Chessboard", "Fireworks"
  ],

  hard: [
    "Microscope", "Submarine", "Saxophone", "Pyramid",
    "Spaceship", "Hourglass", "Chandelier", "Stethoscope",
    "Excavator", "Typewriter", "Jellyfish", "Accordion",
    "Printing Machine", "Rattlesnake", "Dragonfly",
    "Dreamcatcher", "Escalator", "Camouflage",
    "Mechanical Clock", "Observatory", "Thermometer",
    "Compass", "Skeleton", "Satellite", "Waterfall",
    "Xylophone", "Astronomer", "Laboratory", "Archaeologist",
    "Magnifying Glass", "Sewing Machine", "Electric Guitar",
    "Planetarium", "Periscope", "Construction Crane",
    "Robot Vacuum", "Wind Turbine", "Fire Extinguisher"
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
    redraw();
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
  const now = now();

  if (now < roomData.endsAt) return;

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

  const now = now();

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

    toast("Correct! 🎉");
    confetti();

  } else {
    await roomRef.child("players/" + uid + "/lastGuess").set(now);

    if (b.includes(a) || a.includes(b) ||
        (a.length > 3 && b.length > 3 &&
         levenshtein(a, b) <= 2)) {
      toast("Almost! Try again.");
    } else {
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
 
