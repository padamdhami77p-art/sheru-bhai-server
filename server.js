
const express = require("express");
const http = require("http");
const crypto = require("crypto");
const bcrypt = require("bcryptjs");
const { Pool } = require("pg");
const { Server } = require("socket.io");

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: "*" },
  maxHttpBufferSize: 1e5
});

const PORT = process.env.PORT || 3000;
const MAX_PLAYERS = 10;
const SECRET = process.env.AUTH_SECRET;
const DATABASE_URL = process.env.DATABASE_URL;

if (!SECRET || !DATABASE_URL) {
  throw new Error("DATABASE_URL and AUTH_SECRET are required.");
}

const pool = new Pool({
  connectionString: DATABASE_URL,
  ssl: { rejectUnauthorized: false }
});

app.use(express.json({ limit: "20kb" }));
app.use(express.static("public"));

const players = {};
const pendingTrades = {};
const chatHistory = [];

const characters = [
  ["baby","Baby Sheru",50,"Common",2,"#f5b942"],
  ["pup","Sheru Pup",80,"Common",3,"#e8a45b"],
  ["fox","Mountain Fox",100,"Common",4,"#d87936"],
  ["bear","Little Bear",130,"Common",5,"#98633e"],
  ["wolf","Snow Wolf",160,"Common",6,"#d8e8f5"],
  ["panda","Panda Sheru",200,"Common",7,"#eeeeee"],
  ["pahadi","Pahadi Sheru",300,"Rare",10,"#45b8a0"],
  ["ninja","Ninja Sheru",400,"Rare",13,"#5266d9"],
  ["samurai","Samurai Sheru",500,"Rare",16,"#d94d4d"],
  ["ice","Ice Sheru",600,"Rare",19,"#65c8ed"],
  ["fire","Fire Sheru",700,"Rare",22,"#ed6335"],
  ["shadow","Shadow Sheru",800,"Rare",25,"#39334e"],
  ["gold","Golden Sheru",1100,"Epic",35,"#ffcc35"],
  ["robot","Robot Sheru",1300,"Epic",40,"#8a9baa"],
  ["wizard","Wizard Sheru",1500,"Epic",45,"#9a63d9"],
  ["samurai2","Dragon Samurai",1800,"Epic",50,"#c44b43"],
  ["thunder","Thunder Sheru",2100,"Epic",55,"#e5dc4b"],
  ["crystal","Crystal Sheru",2400,"Epic",60,"#65e3ed"],
  ["king","Sheru King",3000,"Legendary",80,"#e66d37"],
  ["queen","Sheru Queen",3500,"Legendary",90,"#ed75c3"],
  ["phoenix","Phoenix Sheru",4000,"Legendary",100,"#ff6c24"],
  ["guardian","Sheru Guardian",4500,"Legendary",115,"#4a9b76"],
  ["titan","Sheru Titan",5000,"Legendary",130,"#7388a7"],
  ["cosmic","Cosmic Sheru",6000,"Legendary",150,"#6655d9"],
  ["dragon","Dragon Sheru",8000,"Mythic",200,"#b45ee8"],
  ["celestial","Celestial Sheru",10000,"Mythic",250,"#f7e8a0"],
  ["void","Void Sheru",12000,"Mythic",300,"#382052"],
  ["galaxy","Galaxy Sheru",15000,"Mythic",400,"#7c57d9"],
  ["eternal","Eternal Sheru",18000,"Mythic",500,"#f4d45e"],
  ["overlord","Sheru Overlord",25000,"Mythic",700,"#e54c73"]
].map(c => ({
  id:c[0], name:c[1], price:c[2],
  rarity:c[3], income:c[4], color:c[5]
}));

let tsunamiActive = false;
let nextPlayer = 1;

function cleanText(value, max = 24) {
  if (typeof value !== "string") return "";
  return value.replace(/[\u0000-\u001F\u007F]/g, "")
    .trim().slice(0, max);
}

function signToken(username) {
  const payload = Buffer.from(JSON.stringify({
    username,
    exp: Date.now() + 30 * 24 * 60 * 60 * 1000
  })).toString("base64url");

  const signature = crypto
    .createHmac("sha256", SECRET)
    .update(payload)
    .digest("base64url");

  return payload + "." + signature;
}

function verifyToken(token) {
  try {
    if (typeof token !== "string") return null;
    const parts = token.split(".");
    if (parts.length !== 2) return null;

    const expected = crypto.createHmac("sha256", SECRET)
      .update(parts[0]).digest();

    const actual = Buffer.from(parts[1], "base64url");
    if (actual.length !== expected.length) return null;
    if (!crypto.timingSafeEqual(actual, expected)) return null;

    const payload = JSON.parse(
      Buffer.from(parts[0], "base64url").toString()
    );

    if (!payload.username || payload.exp < Date.now()) return null;
    return payload.username;
  } catch {
    return null;
  }
}

async function initializeDatabase() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS game_users (
      username TEXT PRIMARY KEY,
      password_hash TEXT NOT NULL,
      coins BIGINT NOT NULL DEFAULT 500,
      owned JSONB NOT NULL DEFAULT '[]'::jsonb,
      base_level INTEGER NOT NULL DEFAULT 1,
      rebirths INTEGER NOT NULL DEFAULT 0,
      shield_until BIGINT NOT NULL DEFAULT 0,
      last_daily BIGINT NOT NULL DEFAULT 0,
      base_health INTEGER NOT NULL DEFAULT 100,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
}

app.post("/api/register", async (req, res) => {
  try {
    const username = cleanText(req.body.username, 16);
    const password = typeof req.body.password === "string"
      ? req.body.password : "";

    if (!/^[a-zA-Z0-9_]{3,16}$/.test(username)) {
      return res.status(400).json({
        error: "Username must be 3-16 letters, numbers or underscores."
      });
    }

    if (password.length < 8 || password.length > 72) {
      return res.status(400).json({
        error: "Password must be 8-72 characters."
      });
    }

    const passwordHash = await bcrypt.hash(password, 12);

    await pool.query(
      `INSERT INTO game_users(username,password_hash)
       VALUES($1,$2)`,
      [username.toLowerCase(), passwordHash]
    );

    res.json({
      token: signToken(username.toLowerCase()),
      username: username.toLowerCase()
    });
  } catch (error) {
    if (error.code === "23505") {
      return res.status(409).json({ error: "Username already exists." });
    }
    console.error(error);
    res.status(500).json({ error: "Registration failed." });
  }
});

app.post("/api/login", async (req, res) => {
  try {
    const username = cleanText(req.body.username, 16).toLowerCase();
    const password = typeof req.body.password === "string"
      ? req.body.password : "";

    const result = await pool.query(
      "SELECT username,password_hash FROM game_users WHERE username=$1",
      [username]
    );

    if (!result.rows.length ||
        !await bcrypt.compare(password, result.rows[0].password_hash)) {
      return res.status(401).json({
        error: "Incorrect username or password."
      });
    }

    res.json({
      token: signToken(username),
      username
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "Login failed." });
  }
});

app.get("/health", (req, res) => {
  res.json({
    status: "ok",
    players: Object.keys(players).length,
    characters: characters.length,
    database: "configured"
  });
});

function distance(a, b) {
  return Math.hypot(a.x - b.x, a.z - b.z);
}

function safePlayer(p) {
  return {
    id:p.id,
    name:p.name,
    x:p.x,
    z:p.z,
    rotation:p.rotation,
    coins:p.coins,
    owned:[...p.owned],
    baseLevel:p.baseLevel,
    shieldUntil:p.shieldUntil,
    rebirths:p.rebirths,
    baseHealth:p.baseHealth
  };
}

function notice(id, message) {
  io.to(id).emit("notice", message);
}

function broadcast() {
  io.emit("gameState", {
    players:Object.values(players).map(safePlayer),
    tsunami:tsunamiActive,
    characters
  });
}

function sendSystemChat(message) {
  const entry = {
    type:"system",
    name:"SERVER",
    message,
    time:Date.now()
  };
  chatHistory.push(entry);
  if (chatHistory.length > 40) chatHistory.shift();
  io.emit("chatMessage", entry);
}

async function savePlayer(p) {
  if (!p || !p.username) return;
  await pool.query(`
    UPDATE game_users SET
      coins=$2, owned=$3::jsonb, base_level=$4,
      rebirths=$5, shield_until=$6, last_daily=$7,
      base_health=$8, updated_at=NOW()
    WHERE username=$1
  `, [
    p.username, p.coins, JSON.stringify(p.owned),
    p.baseLevel, p.rebirths, p.shieldUntil,
    p.lastDaily, p.baseHealth
  ]);
}

function socketAuth(socket, next) {
  const username = verifyToken(socket.handshake.auth?.token);
  if (!username) return next(new Error("Please log in again."));
  socket.username = username;
  next();
}

io.use(socketAuth);

io.on("connection", async socket => {
  try {
    if (Object.keys(players).length >= MAX_PLAYERS) {
      socket.emit("serverFull");
      socket.disconnect(true);
      return;
    }

    const result = await pool.query(
      "SELECT * FROM game_users WHERE username=$1",
      [socket.username]
    );

    if (!result.rows.length) {
      socket.disconnect(true);
      return;
    }

    const saved = result.rows[0];

    if (Object.values(players).some(p => p.username === socket.username)) {
      socket.emit("notice", "This account is already playing.");
      socket.disconnect(true);
      return;
    }

    const p = {
      id:socket.id,
      username:saved.username,
      name:saved.username,
      x:Math.random() * 10 - 5,
      z:Math.random() * 10 - 5,
      rotation:0,
      coins:Number(saved.coins),
      owned:saved.owned || [],
      baseLevel:saved.base_level,
      shieldUntil:Number(saved.shield_until),
      rebirths:saved.rebirths,
      baseHealth:saved.base_health,
      lastSteal:0,
      lastDaily:Number(saved.last_daily),
      lastChat:0
    };

    players[p.id] = p;

    socket.emit("welcome", {
      id:p.id,
      name:p.name,
      characters,
      baseHealth:p.baseHealth
    });

    socket.emit("chatHistory", chatHistory);
    sendSystemChat(p.name + " joined the game!");
    broadcast();

    socket.on("chatMessage", raw => {
      const message = cleanText(raw, 180);
      if (!message) return;

      const now = Date.now();
      if (now - p.lastChat < 900) {
        return notice(p.id, "Please wait before sending another message.");
      }
      p.lastChat = now;

      const entry = {
        type:"player", id:p.id, name:p.name, message, time:now
      };
      chatHistory.push(entry);
      if (chatHistory.length > 40) chatHistory.shift();
      io.emit("chatMessage", entry);
    });

    // Server-authoritative movement with world boundaries.
    socket.on("move", data => {
      if (!data) return;
      const x = Number(data.x);
      const z = Number(data.z);
      const rotation = Number(data.rotation);
      if (![x,z,rotation].every(Number.isFinite)) return;
      if (Math.hypot(x-p.x,z-p.z) > 2) return;

      p.x = Math.max(-180, Math.min(180, x));
      p.z = Math.max(-180, Math.min(180, z));
      p.rotation = rotation;
      socket.broadcast.emit("playerMoved", safePlayer(p));
    });

    socket.on("buyCharacter", async id => {
      const item = characters.find(c => c.id === id);
      if (!item) return;
      if (p.coins < item.price) return notice(p.id, "Not enough coins!");

      p.coins -= item.price;
      p.owned.push(item.id);
      await savePlayer(p);
      notice(p.id, "You bought " + item.name + "!");
      broadcast();
    });

    socket.on("upgradeBase", async () => {
      const price = p.baseLevel * 300;
      if (p.baseLevel >= 10) return notice(p.id, "Maximum base level reached!");
      if (p.coins < price) return notice(p.id, "Not enough coins!");

      p.coins -= price;
      p.baseLevel++;
      p.baseHealth = Math.min(100 + p.baseLevel * 30, p.baseHealth + 30);
      await savePlayer(p);
      notice(p.id, "Base upgraded!");
      broadcast();
    });

    socket.on("protectBase", async () => {
      const price = 200 * p.baseLevel;
      if (p.coins < price) return notice(p.id, "Not enough coins!");

      p.coins -= price;
      p.shieldUntil = Date.now() + 60000;
      await savePlayer(p);
      notice(p.id, "Base protected for 60 seconds!");
      broadcast();
    });

    socket.on("teleportBase", () => {
      // Each account has a stable assigned plot.
      const hash = crypto.createHash("sha256")
        .update(p.username).digest();
      const slot = hash.readUInt16BE(0) % 10;
      const angle = slot * Math.PI * 2 / 10;
      p.x = Math.cos(angle) * 65;
      p.z = Math.sin(angle) * 65;
      socket.emit("teleportBase", { x:p.x, z:p.z });
      broadcast();
    });

    socket.on("stealCharacter", async data => {
      if (!data || typeof data.targetId !== "string" ||
          typeof data.characterId !== "string") return;
      const target = players[data.targetId];
      if (!target || target.id === p.id) return;
      if (distance(p,target) > 8) return notice(p.id, "Move closer!");
      if (Date.now() < p.lastSteal + 15000) {
        return notice(p.id, "Wait before stealing again!");
      }
      if (Date.now() < target.shieldUntil) {
        return notice(p.id, "This player's base is protected!");
      }

      const index = target.owned.indexOf(data.characterId);
      if (index === -1) return;

      target.owned.splice(index,1);
      p.owned.push(data.characterId);
      p.lastSteal = Date.now();

      await Promise.all([savePlayer(p), savePlayer(target)]);
      notice(p.id, "Character stolen!");
      notice(target.id, "Someone stole one of your characters!");
      broadcast();
    });

    socket.on("dailyReward", async () => {
      const now = Date.now();
      const DAY = 24 * 60 * 60 * 1000;
      if (p.lastDaily && now-p.lastDaily < DAY) {
        return notice(p.id, "Daily reward already claimed!");
      }
      p.lastDaily = now;
      p.coins += 500;
      await savePlayer(p);
      notice(p.id, "Daily reward: 500 coins!");
      broadcast();
    });

    socket.on("rebirth", async () => {
      if (p.baseLevel < 10 || p.coins < 10000) {
        return notice(p.id, "Need Base Level 10 and 10,000 coins!");
      }
      p.coins = 1000;
      p.owned = [];
      p.baseLevel = 1;
      p.baseHealth = 100;
      p.rebirths++;
      await savePlayer(p);
      notice(p.id, "Rebirth complete!");
      broadcast();
    });

    socket.on("tradeOffer", data => {
      if (!data || typeof data.targetId !== "string" ||
          typeof data.characterId !== "string") return;
      const target = players[data.targetId];
      if (!target || target.id === p.id ||
          !p.owned.includes(data.characterId)) return;
      if (distance(p,target) > 12) return notice(p.id, "Move closer to trade!");

      pendingTrades[target.id] = {
        from:p.id, to:target.id,
        characterId:data.characterId,
        expires:Date.now()+30000
      };

      io.to(target.id).emit("tradeIncoming", {
        from:p.id, name:p.name, characterId:data.characterId
      });
      notice(p.id, "Trade request sent!");
    });

    socket.on("tradeAccept", async data => {
      if (!data || typeof data.from !== "string") return;
      const trade = pendingTrades[p.id];
      const other = players[data.from];

      if (!trade || trade.from !== data.from ||
          trade.expires < Date.now() || !other) {
        delete pendingTrades[p.id];
        return notice(p.id, "Trade request expired!");
      }

      if (distance(p,other) > 12 ||
          !other.owned.includes(trade.characterId) ||
          !p.owned.length) {
        delete pendingTrades[p.id];
        return notice(p.id, "Trade could not be completed!");
      }

      const theirItem = trade.characterId;
      const myItem = p.owned[0];
      other.owned.splice(other.owned.indexOf(theirItem),1);
      p.owned.splice(p.owned.indexOf(myItem),1);
      p.owned.push(theirItem);
      other.owned.push(myItem);
      delete pendingTrades[p.id];

      await Promise.all([savePlayer(p), savePlayer(other)]);
      notice(p.id, "Trade completed!");
      notice(other.id, "Trade completed!");
      broadcast();
    });

    socket.on("disconnect", async () => {
      await savePlayer(p).catch(console.error);
      delete players[p.id];

      for (const key in pendingTrades) {
        if (pendingTrades[key].from === p.id ||
            pendingTrades[key].to === p.id) {
          delete pendingTrades[key];
        }
      }

      sendSystemChat(p.name + " left the game.");
      broadcast();
    });
  } catch (error) {
    console.error("Connection setup error:", error);
    socket.disconnect(true);
  }
});

// Passive income and automatic saving.
setInterval(async () => {
  for (const p of Object.values(players)) {
    let income = 0;
    for (const id of p.owned) {
      const item = characters.find(c => c.id === id);
      if (item) income += item.income;
    }
    p.coins += income * p.baseLevel;
    await savePlayer(p).catch(console.error);
  }
  broadcast();
}, 5000);

// Tsunami: players and bases are affected during the event.
// High ground (y is client-side) is not yet validated server-side.
setInterval(() => {
  tsunamiActive = true;
  io.emit("tsunami", true);

  const damageTimer = setInterval(async () => {
    for (const p of Object.values(players)) {
      if (Date.now() < p.shieldUntil) continue;
      p.baseHealth = Math.max(0, p.baseHealth - 5);
      await savePlayer(p).catch(console.error);
      notice(p.id, "🌊 Tsunami damaged your base! Health: " + p.baseHealth);
    }
    broadcast();
  }, 3000);

  setTimeout(() => {
    clearInterval(damageTimer);
    tsunamiActive = false;
    io.emit("tsunami", false);
    broadcast();
  }, 18000);
}, 90000);

initializeDatabase().then(() => {
  server.listen(PORT, "0.0.0.0", () => {
    console.log("STEAL A SHERU BHAI running on port " + PORT);
  });
}).catch(error => {
  console.error("Database initialization failed:", error);
  process.exit(1);
});
