
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: '*' }
});

app.use(express.static('public'));

app.get('/health', (req, res) => {
  res.json({ ok: true, game: 'STEAL A SHERU BHAI' });
});

const PORT = process.env.PORT || 3000;
const MAX = 10;

const rawDefs = [
  ['Sheru','Common',10,50],
  ['Chotu Sheru','Common',15,75],
  ['Babu Sheru','Common',20,100],
  ['Ninja Sheru','Common',25,125],
  ['Police Sheru','Common',30,150],
  ['Farmer Sheru','Common',35,175],
  ['DJ Sheru','Rare',60,300],
  ['King Sheru','Rare',75,375],
  ['Robot Sheru','Rare',90,450],
  ['Fire Sheru','Rare',110,550],
  ['Ice Sheru','Rare',130,650],
  ['Ninja Master','Rare',150,750],
  ['Golden Sheru','Epic',220,1100],
  ['Shadow Sheru','Epic',260,1300],
  ['Thunder Sheru','Epic',300,1500],
  ['Galaxy Sheru','Epic',360,1800],
  ['Dragon Sheru','Epic',420,2100],
  ['Diamond Sheru','Epic',500,2500],
  ['Phoenix Sheru','Legendary',700,3500],
  ['Titan Sheru','Legendary',850,4250],
  ['Cosmic Sheru','Legendary',1000,5000],
  ['Samurai Sheru','Legendary',1200,6000],
  ['Emperor Sheru','Legendary',1500,7500],
  ['Rainbow Sheru','Legendary',1800,9000],
  ['Void Sheru','Mythic',2500,12500],
  ['God Sheru','Mythic',3200,16000],
  ['Eternal Sheru','Mythic',4000,20000],
  ['Ultra Sheru','Mythic',5000,25000],
  ['Infinity Sheru','Mythic',6500,32500],
  ['SUPREME SHERU','Mythic',9000,45000]
];

const defs = rawDefs.map((d, i) => ({
  id: i,
  name: d[0],
  rarity: d[1],
  rate: d[2],
  price: d[3]
}));

const players = {};
const bases = {};
const conveyor = [];
let event = { name: '', ends: 0 };

function randChar() {
  return defs[Math.floor(Math.random() * defs.length)];
}

function spawn() {
  if (conveyor.length < 8) {
    conveyor.push({
      uid: Math.random().toString(36).slice(2),
      char: randChar(),
      x: Math.random() * 5 - 2.5
    });
  }
}

for (let i = 0; i < 8; i++) spawn();

function pub(p) {
  return {
    id: p.id,
    name: p.name,
    x: p.x,
    z: p.z,
    coins: p.coins,
    base: p.base,
    owned: p.owned,
    level: p.level,
    shield: p.shield,
    boost: p.boost
  };
}

function snapshot() {
  return {
    players: Object.values(players).map(pub),
    bases,
    conveyor,
    event,
    defs
  };
}

function emit() {
  io.emit('state', snapshot());
}

function msg(id, text) {
  io.to(id).emit('notice', text);
}

function updateBase(p) {
  bases[p.base] = {
    owner: p.id,
    name: p.name,
    owned: p.owned,
    level: p.level,
    shield: p.shield
  };
}

io.on('connection', socket => {
  if (Object.keys(players).length >= MAX) {
    socket.emit('full');
    socket.disconnect(true);
    return;
  }

  const slot = Array.from({ length: MAX }, (_, i) => i)
    .find(i => !Object.values(players).some(p => p.base === i));

  const p = players[socket.id] = {
    id: socket.id,
    name: 'Player' + Math.floor(100 + Math.random() * 900),
    x: (slot % 5) * 9 - 18,
    z: slot < 5 ? -9 : 9,
    coins: 500,
    base: slot,
    owned: [],
    level: 1,
    shield: 0,
    boost: 1
  };

  updateBase(p);
  socket.emit('welcome', { id: socket.id, base: slot, defs });

  socket.on('name', name => {
    p.name = String(name || 'Player')
      .replace(/[<>]/g, '')
      .slice(0, 16);
    updateBase(p);
    emit();
  });

  socket.on('move', v => {
    if (!v || !Number.isFinite(v.x) || !Number.isFinite(v.z)) return;

    const dx = Math.max(-1, Math.min(1, v.x));
    const dz = Math.max(-1, Math.min(1, v.z));

    p.x = Math.max(-27, Math.min(27, p.x + dx * 0.65));
    p.z = Math.max(-24, Math.min(24, p.z + dz * 0.65));
    emit();
  });

  socket.on('buy', uid => {
    const i = conveyor.findIndex(c => c.uid === uid);
    if (i < 0) return;

    const c = conveyor[i];

    if (p.coins < c.char.price) {
      msg(socket.id, 'Not enough coins!');
      return;
    }

    if (p.owned.length >= 10) {
      msg(socket.id, 'Your base is full!');
      return;
    }

    p.coins -= c.char.price;
    p.owned.push({
      ...c.char,
      serial: Date.now() + Math.random()
    });

    conveyor.splice(i, 1);
    spawn();
    updateBase(p);
    msg(socket.id, 'Purchased ' + c.char.name + '!');
    emit();
  });

  socket.on('collect', () => {
    const gain = p.owned.reduce((a, c) => a + c.rate, 0)
      * p.level * p.boost;

    p.coins += Math.floor(gain);
    msg(socket.id, 'Collected +$' + Math.floor(gain));
    emit();
  });

  socket.on('upgrade', () => {
    const cost = p.level * 1500;

    if (p.level >= 10) {
      msg(socket.id, 'Maximum base level reached!');
      return;
    }

    if (p.coins < cost) {
      msg(socket.id, 'Upgrade costs $' + cost);
      return;
    }

    p.coins -= cost;
    p.level++;
    updateBase(p);
    msg(socket.id, 'Base upgraded to level ' + p.level);
    emit();
  });

  socket.on('shield', () => {
    if (p.shield > Date.now()) {
      msg(socket.id, 'Your base shield is already active!');
      return;
    }

    if (p.coins < 1000) {
      msg(socket.id, 'Shield costs $1,000');
      return;
    }

    p.coins -= 1000;
    p.shield = Date.now() + 30000;
    updateBase(p);
    msg(socket.id, 'Base protected for 30 seconds!');
    emit();
  });

  socket.on('steal', targetId => {
    const target = players[targetId];

    if (!target || target.id === p.id) return;

    if (Math.hypot(p.x - target.x, p.z - target.z) > 4) {
      msg(socket.id, 'Move closer to steal!');
      return;
    }

    if (target.shield > Date.now()) {
      msg(socket.id, 'That base is protected!');
      return;
    }

    if (!target.owned.length) {
      msg(socket.id, 'That base has no characters!');
      return;
    }

    const character = target.owned.pop();
    p.owned.push(character);

    updateBase(target);
    updateBase(p);

    msg(socket.id, 'You stole ' + character.name + '!');
    msg(target.id, p.name + ' stole ' + character.name + '!');
    emit();
  });

  socket.on('boost', () => {
    if (p.coins < 2500) {
      msg(socket.id, '2x boost costs $2,500');
      return;
    }

    p.coins -= 2500;
    p.boost = 2;

    setTimeout(() => {
      if (players[socket.id]) {
        p.boost = 1;
        emit();
      }
    }, 60000);

    msg(socket.id, '2x income for 60 seconds!');
    emit();
  });

  socket.on('disconnect', () => {
    delete players[socket.id];
    delete bases[p.base];
    emit();
  });

  emit();
});

setInterval(() => {
  spawn();

  for (const p of Object.values(players)) {
    if (p.owned.length) {
      p.coins += Math.floor(
        p.owned.reduce((a, c) => a + c.rate, 0)
        * p.level * p.boost / 5
      );
    }
  }

  if (event.ends && Date.now() > event.ends) {
    event = { name: '', ends: 0 };
    for (const p of Object.values(players)) p.boost = 1;
  }

  emit();
}, 1000);

setInterval(() => {
  if (!event.ends) {
    event = {
      name: 'TSUNAMI WARNING!',
      ends: Date.now() + 20000
    };

    for (const p of Object.values(players)) p.boost = 2;

    io.emit('notice',
      '🌊 TSUNAMI! Get to the high safe platform!'
    );

    emit();
  }
}, 120000);

server.listen(PORT, '0.0.0.0', () => {
  console.log('STEAL A SHERU BHAI running on ' + PORT);
});
