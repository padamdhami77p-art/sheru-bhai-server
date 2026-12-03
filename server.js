const express = require("express");
const http = require("http");
const { Server } = require("socket.io");

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static("public"));

const PORT = process.env.PORT || 3000;
const MAX_PLAYERS = 10;

const players = {};
const items = [
  { id: "sheru", name: "Sheru", price: 50, rarity: "Common", income: 2 },
  { id: "pahadi", name: "Pahadi Sheru", price: 150, rarity: "Rare", income: 6 },
  { id: "gold", name: "Golden Sheru", price: 500, rarity: "Epic", income: 15 },
  { id: "king", name: "Sheru King", price: 1500, rarity: "Legendary", income: 40 },
  { id: "mythic", name: "Mythic Sheru", price: 5000, rarity: "Mythic", income: 120 }
];

let tsunami = false;
let nextId = 1;

function publicPlayer(p) {
  return {
    id: p.id,
    name: p.name,
    x: p.x,
    z: p.z,
    rotation: p.rotation,
    coins: p.coins,
    owned: p.owned,
    baseLevel: p.baseLevel,
    emote: p.emote
  };
}

function broadcast() {
  io.emit("gameState", {
    players: Object.values(players).map(publicPlayer),
    tsunami,
    items
  });
}

io.on("connection", socket => {
  if (Object.keys(players).length >= MAX_PLAYERS) {
    socket.emit("serverFull");
    socket.disconnect(true);
    return;
  }

  const player = {
    id: socket.id,
    name: "Player" + nextId++,
    x: Math.random() * 12 - 6,
    z: Math.random() * 12 - 6,
    rotation: 0,
    coins: 500,
    owned: [],
    baseLevel: 1,
    emote: ""
  };

  players[socket.id] = player;
  socket.emit("welcome", {
    id: socket.id,
    name: player.name,
    items
  });

  broadcast();

  socket.on("setName", name => {
    if (typeof name !== "string") return;
    player.name = name.trim().slice(0, 16) || player.name;
    broadcast();
  });

  socket.on("move", data => {
    if (!data || typeof data.x !== "number" ||
        typeof data.z !== "number" ||
        typeof data.rotation !== "number") return;

    if (!Number.isFinite(data.x) ||
        !Number.isFinite(data.z) ||
        !Number.isFinite(data.rotation)) return;

    const dx = data.x - player.x;
    const dz = data.z - player.z;

    if (Math.hypot(dx, dz) > 5) return;

    player.x = Math.max(-180, Math.min(180, data.x));
    player.z = Math.max(-180, Math.min(180, data.z));
    player.rotation = data.rotation;

    socket.broadcast.emit("playerMoved", publicPlayer(player));
  });

  socket.on("buyCharacter", id => {
    const item = items.find(i => i.id === id);
    if (!item || player.coins < item.price) return;
    if (player.owned.includes(id)) return;

    player.coins -= item.price;
    player.owned.push(id);
    socket.emit("notice", "You bought " + item.name + "!");
    broadcast();
  });

  socket.on("upgradeBase", () => {
    const price = player.baseLevel * 300;
    if (player.coins < price || player.baseLevel >= 10) return;

    player.coins -= price;
    player.baseLevel++;
    socket.emit("notice", "Base upgraded to level " + player.baseLevel);
    broadcast();
  });

  socket.on("emote", name => {
    const allowed = ["dance", "wave", "cheer"];
    if (!allowed.includes(name)) return;
    player.emote = name;
    io.emit("playerEmote", { id: player.id, name });
  });

  socket.on("tradeRequest", targetId => {
    const target = players[targetId];
    if (!target || target.id === player.id) return;

    io.to(target.id).emit("tradeIncoming", {
      from: player.id,
      name: player.name
    });
  });

  socket.on("tradeAccept", fromId => {
    const other = players[fromId];
    if (!other || !player.owned.length || !other.owned.length) return;

    const a = player.owned[0];
    const b = other.owned[0];

    player.owned[0] = b;
    other.owned[0] = a;

    socket.emit("notice", "Trade completed!");
    io.to(fromId).emit("notice", "Trade completed!");
    broadcast();
  });

  socket.on("disconnect", () => {
    delete players[socket.id];
    broadcast();
  });
});

setInterval(() => {
  for (const p of Object.values(players)) {
    const income = p.owned.reduce((sum, id) => {
      const item = items.find(i => i.id === id);
      return sum + (item ? item.income : 0);
    }, 0);

    p.coins += income * p.baseLevel;
  }
  broadcast();
}, 5000);

setInterval(() => {
  tsunami = true;
  io.emit("tsunami", true);

  setTimeout(() => {
    tsunami = false;
    io.emit("tsunami", false);
    broadcast();
  }, 15000);
}, 90000);

app.get("/health", (req, res) => {
  res.json({ status: "ok", players: Object.keys(players).length });
});

app.get("*", (req, res) => {
  res.sendFile(__dirname + "/public/index.html");
});

server.listen(PORT, "0.0.0.0", () => {
  console.log("STEAL A SHERU BHAI running on " + PORT);
});
