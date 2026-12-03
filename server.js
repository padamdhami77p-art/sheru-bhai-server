
const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const { Pool } = require("pg");
const bcrypt = require("bcryptjs");
const crypto = require("crypto");

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: "*" },
  maxHttpBufferSize: 1e5
});

app.use(express.json());
app.use(express.static("public"));

const PORT = process.env.PORT || 3000;
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_URL
    ? { rejectUnauthorized: false }
    : false
});

const MAX_PLAYERS = 10;
const players = new Map();
const tokens = new Map();

const characters = [
  ["Sheru", "Common", 100, 5],
  ["Mini Sheru", "Common", 150, 8],
  ["Ninja Sheru", "Rare", 500, 20],
  ["King Sheru", "Epic", 1500, 60],
  ["Dragon Sheru", "Legendary", 5000, 180],
  ["Golden Sheru", "Mythic", 15000, 500]
].map(([name, rarity, price, income], i) => ({
  id: "sheru_" + i,
  name, rarity, price, income
}));

async function setup() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS game_users (
      username TEXT PRIMARY KEY,
      password_hash TEXT NOT NULL,
      coins BIGINT DEFAULT 500,
      inventory JSONB DEFAULT '[]',
      base_level INT DEFAULT 1,
      rebirths INT DEFAULT 0,
      base_health INT DEFAULT 100,
      last_daily BIGINT DEFAULT 0
    )
  `);
}

function makeToken(username) {
  const token = crypto.randomBytes(32).toString("hex");
  tokens.set(token, username);
  return token;
}

app.post("/api/register", async (req, res) => {
  try {
    const username = String(req.body.username || "").trim();
    const password = String(req.body.password || "");

    if (!/^[a-zA-Z0-9_]{3,18}$/.test(username))
      return res.status(400).json({ error: "Username: 3-18 letters/numbers" });

    if (password.length < 8)
      return res.status(400).json({ error: "Password must be 8+ characters" });

    const hash = await bcrypt.hash(password, 12);

    await pool.query(
      "INSERT INTO game_users(username,password_hash) VALUES($1,$2)",
      [username, hash]
    );

    const token = makeToken(username);
    res.json({ success: true, token, username });
  } catch (e) {
    if (e.code === "23505")
      return res.status(409).json({ error: "Username already exists" });

    console.error(e);
    res.status(500).json({ error: "Registration failed" });
  }
});

app.post("/api/login", async (req, res) => {
  try {
    const username = String(req.body.username || "").trim();
    const password = String(req.body.password || "");

    const result = await pool.query(
      "SELECT * FROM game_users WHERE username=$1",
      [username]
    );

    const user = result.rows[0];

    if (!user || !(await bcrypt.compare(password, user.password_hash)))
      return res.status(401).json({ error: "Incorrect username or password" });

    const token = makeToken(username);
    res.json({ success: true, token, username });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Login failed" });
  }
});

app.get("/health", (req, res) => res.send("STEAL A SHERU BHAI ONLINE"));

io.use((socket, next) => {
  const username = tokens.get(socket.handshake.auth?.token);
  if (!username) return next(new Error("Please login first"));
  socket.username = username;
  next();
});

io.on("connection", async socket => {
  if (players.size >= MAX_PLAYERS) {
    socket.emit("errorMessage", "Server full");
    return socket.disconnect();
  }

  const username = socket.username;
  const result = await pool.query(
    "SELECT * FROM game_users WHERE username=$1",
    [username]
  );
  const db = result.rows[0];

  const player = {
    username,
    coins: Number(db.coins),
    inventory: db.inventory || [],
    baseLevel: db.base_level,
    rebirths: db.rebirths,
    baseHealth: db.base_health,
    x: 0, z: 0
  };

  players.set(socket.id, player);

  socket.emit("welcome", {
    player,
    characters,
    online: players.size
  });

  io.emit("players", [...players.values()]);

  socket.on("move", data => {
    if (!data || !Number.isFinite(data.x) || !Number.isFinite(data.z))
      return;

    player.x = Math.max(-500, Math.min(500, data.x));
    player.z = Math.max(-500, Math.min(500, data.z));

    socket.broadcast.emit("playerMoved", {
      username, x: player.x, z: player.z
    });
  });

  socket.on("buyCharacter", async id => {
    const c = characters.find(x => x.id === id);
    if (!c || player.coins < c.price) return;

    player.coins -= c.price;
    player.inventory.push(c);

    await savePlayer(player);
    socket.emit("gameState", player);
  });

  socket.on("upgradeBase", async () => {
    const cost = player.baseLevel * 1000;
    if (player.coins < cost) return;

    player.coins -= cost;
    player.baseLevel++;
    await savePlayer(player);
    socket.emit("gameState", player);
  });

  socket.on("dailyReward", async () => {
    const now = Date.now();
    if (now - Number(db.last_daily) < 86400000) return;

    player.coins += 500;
    db.last_daily = now;

    await pool.query(
      "UPDATE game_users SET last_daily=$1 WHERE username=$2",
      [now, username]
    );

    await savePlayer(player);
    socket.emit("gameState", player);
  });

  socket.on("teleportBase", () => {
    socket.emit("teleportBase", { x: 0, z: 0 });
  });

  socket.on("chat", message => {
    const clean = String(message || "").slice(0, 150);
    if (!clean.trim()) return;
    io.emit("chat", { username, message: clean });
  });

  socket.on("disconnect", () => {
    players.delete(socket.id);
    io.emit("players", [...players.values()]);
  });
});

async function savePlayer(p) {
  await pool.query(`
    UPDATE game_users SET
      coins=$1, inventory=$2, base_level=$3,
      rebirths=$4, base_health=$5
    WHERE username=$6
  `, [
    p.coins, JSON.stringify(p.inventory),
    p.baseLevel, p.rebirths, p.baseHealth, p.username
  ]);
}

setInterval(async () => {
  for (const p of players.values()) {
    p.coins += p.inventory.reduce((sum, c) => sum + c.income, 0);
    await savePlayer(p);
    const socket = [...io.sockets.sockets.values()]
      .find(s => s.username === p.username);
    socket?.emit("gameState", p);
  }
}, 5000);

setInterval(() => {
  io.emit("tsunamiWarning", "🌊 TSUNAMI INCOMING!");
  setTimeout(() => {
    for (const p of players.values()) {
      p.baseHealth = Math.max(0, p.baseHealth - 10);
      savePlayer(p);
      const socket = [...io.sockets.sockets.values()]
        .find(s => s.username === p.username);
      socket?.emit("gameState", p);
    }
    io.emit("tsunamiEnded");
  }, 10000);
}, 90000);

setup().then(() => {
  server.listen(PORT, () => console.log("Sheru server running", PORT));
}).catch(console.error);
