
const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const path = require("path");

const app = express();
const server = http.createServer(app);

const io = new Server(server, {
  cors: { origin: "*" },
  maxHttpBufferSize: 1e5
});

app.use(express.static(path.join(__dirname, "public")));

const PORT = process.env.PORT || 3000;
const MAX_PLAYERS = 10;

const players = {};

app.get("/", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

io.on("connection", (socket) => {
  if (Object.keys(players).length >= MAX_PLAYERS) {
    socket.emit("serverFull");
    socket.disconnect(true);
    return;
  }

  players[socket.id] = {
    id: socket.id,
    name: "Player",
    x: 0,
    y: 0,
    z: 0
  };

  socket.emit("currentPlayers", players);
  socket.broadcast.emit("newPlayer", players[socket.id]);

  socket.on("playerMove", (data) => {
    if (!players[socket.id]) return;

    players[socket.id].x = Number(data.x) || 0;
    players[socket.id].y = Number(data.y) || 0;
    players[socket.id].z = Number(data.z) || 0;

    socket.broadcast.emit("playerMoved", players[socket.id]);
  });

  socket.on("setName", (name) => {
    if (typeof name !== "string") return;

    players[socket.id].name = name.slice(0, 20);
    io.emit("playerUpdated", players[socket.id]);
  });

  socket.on("disconnect", () => {
    delete players[socket.id];
    io.emit("playerDisconnected", socket.id);
  });
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`STEAL A SHERU BHAI running on port ${PORT}`);
});
