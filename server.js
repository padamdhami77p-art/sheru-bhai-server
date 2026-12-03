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

const characters = [
  { id: "sheru", name: "Baby Sheru", price: 50, rarity: "Common", income: 2, color: "#f5b942" },
  { id: "pahadi", name: "Pahadi Sheru", price: 150, rarity: "Rare", income: 6, color: "#45b8a0" },
  { id: "ninja", name: "Ninja Sheru", price: 300, rarity: "Rare", income: 10, color: "#5266d9" },
  { id: "gold", name: "Golden Sheru", price: 700, rarity: "Epic", income: 20, color: "#ffcc35" },
  { id: "king", name: "Sheru King", price: 1500, rarity: "Legendary", income: 45, color: "#e66d37" },
  { id: "dragon", name: "Dragon Sheru", price: 3500, rarity: "Mythic", income: 100, color: "#b45ee8" }
];

let tsunamiActive = false;
let nextPlayer = 1;

function safePlayer(p) {
  return {
    id: p.id,
    name: p.name,
    x: p.x,
    z: p.z,
    rotation: p.rotation,
    coins: p.coins,
    owned: p.owned,
    baseLevel: p.baseLevel
  };
}

function broadcast() {
  io.emit("gameState", {
    players: Object.values(players).map(safePlayer),
    tsunami: tsunamiActive
  });
}

function notice(id, message) {
  io.to(id).emit("notice", message);
}

io.on("connection", socket => {
  if (Object.keys(players).length >= MAX_PLAYERS) {
    socket.emit("serverFull");
    socket.disconnect(true);
    return;
  }

  const p = {
    id: socket.id,
    name: "SheruPlayer" + nextPlayer++,
    x: Math.random() * 10 - 5,
    z: Math.random() * 10 - 5,
    rotation: 0,
    coins: 500,
    owned: [],
    baseLevel: 1
  };

  players[socket.id] = p;

  socket.emit("welcome", {
    id: p.id,
    name: p.name,
    characters
  });

  broadcast();

  socket.on("setName", name => {
    if (typeof name !== "string") return;
    p.name = name.trim().slice(0, 16) || p.name;
    broadcast();
  });

  socket.on("move", data => {
    if (!data) return;

    const x = Number(data.x);
    const z = Number(data.z);
    const rotation = Number(data.rotation);

    if (![x, z, rotation].every(Number.isFinite)) return;

    const distance = Math.hypot(x - p.x, z - p.z);

    // Reject implausibly large movement updates.
    if (distance > 2) return;

    p.x = Math.max(-180, Math.min(180, x));
    p.z = Math.max(-180, Math.min(180, z));
    p.rotation = rotation;

    socket.broadcast.emit("playerMoved", safePlayer(p));
  });

  socket.on("buyCharacter", id => {
    const item = characters.find(c => c.id === id);

    if (!item) return;
    if (p.coins < item.price) {
      notice(p.id, "Not enough coins!");
      return;
    }

    p.coins -= item.price;
    p.owned.push(item.id);

    notice(p.id, "You bought " + item.name + "!");
    broadcast();
  });

  socket.on("upgradeBase", () => {
    const price = p.baseLevel * 300;

    if (p.baseLevel >= 10) {
      notice(p.id, "Maximum base level reached!");
      return;
    }

    if (p.coins < price) {
      notice(p.id, "Not enough coins for upgrade!");
      return;
    }

    p.coins -= price;
    p.baseLevel++;

    notice(p.id, "Base upgraded to level " + p.baseLevel);
    broadcast();
  });

  socket.on("tradeOffer", data => {
    if (!data || typeof data.targetId !== "string" ||
        typeof data.characterId !== "string") return;

    const target = players[data.targetId];

    if (!target || target.id === p.id) return;
    if (!p.owned.includes(data.characterId)) return;

    io.to(target.id).emit("tradeIncoming", {
      from: p.id,
      name: p.name,
      characterId: data.characterId
    });

    notice(p.id, "Trade request sent!");
  });

  socket.on("tradeAccept", data => {
    if (!data || typeof data.from !== "string" ||
        typeof data.characterId !== "string") return;

    const other = players[data.from];

    if (!other || !other.owned.length) return;
    if (!other.owned.includes(data.characterId)) return;
    if (!p.owned.length) {
      notice(p.id, "You need a character to trade!");
      return;
    }

    const theirItem = data.characterId;
    const myItem = p.owned[0];

    other.owned.splice(other.owned.indexOf(theirItem), 1);
    p.owned.splice(p.owned.indexOf(myItem), 1);

    p.owned.push(theirItem);
    other.owned.push(myItem);

    notice(p.id, "Trade completed!");
    notice(other.id, "Trade completed!");
    broadcast();
  });

  socket.on("disconnect", () => {
    delete players[p.id];
    broadcast();
  });
});

setInterval(() => {
  for (const p of Object.values(players)) {
    let income = 0;

    for (const id of p.owned) {
      const item = characters.find(c => c.id === id);
      if (item) income += item.income;
    }

    p.coins += income * p.baseLevel;
  }

  broadcast();
}, 5000);

setInterval(() => {
  tsunamiActive = true;
  io.emit("tsunami", true);

  setTimeout(() => {
    tsunamiActive = false;
    io.emit("tsunami", false);
    broadcast();
  }, 18000);
}, 90000);

app.get("/health", (req, res) => {
  res.json({
    status: "ok",
    players: Object.keys(players).length
  });
});

app.get("*", (req, res) => {
  res.sendFile(__dirname + "/public/index.html");
});

server.listen(PORT, "0.0.0.0", () => {
  console.log("STEAL A SHERU BHAI 7.0 running on port " + PORT);
});
