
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

app.use(express.json({ limit: "20kb" }));
app.use(express.static("public"));

const PORT = process.env.PORT || 3000;
const SECRET = process.env.GAME_SECRET || "change-this-secret-before-launch";
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_URL
    ? { rejectUnauthorized: false } : false
});

const MAX_PLAYERS = 10;
const players = new Map();
const sockets = new Map();
const world = { line: [], nextSpawn: 0 };
let tsunamiActive = false;

const characters = [
  ["Sheru","Common",100,5],
  ["Mini Sheru","Common",150,8],
  ["Baby Sheru","Common",200,10],
  ["Street Sheru","Common",250,12],
  ["Funny Sheru","Common",300,15],
  ["Ninja Sheru","Rare",500,25],
  ["Blue Sheru","Rare",650,30],
  ["Fire Sheru","Rare",800,40],
  ["Ice Sheru","Rare",950,45],
  ["Shadow Sheru","Rare",1200,55],
  ["King Sheru","Epic",1500,75],
  ["Cyber Sheru","Epic",1800,90],
  ["Samurai Sheru","Epic",2200,110],
  ["Wizard Sheru","Epic",2800,130],
  ["Space Sheru","Epic",3500,160],
  ["Dragon Sheru","Legendary",5000,250],
  ["Thunder Sheru","Legendary",6500,320],
  ["Phoenix Sheru","Legendary",8000,400],
  ["Galaxy Sheru","Legendary",10000,500],
  ["Titan Sheru","Legendary",12000,600],
  ["Golden Sheru","Mythic",15000,800],
  ["Diamond Sheru","Mythic",20000,1100],
  ["Rainbow Sheru","Mythic",25000,1400],
  ["Cosmic Sheru","Mythic",35000,1900],
  ["God Sheru","Mythic",50000,2500],
  ["Secret Sheru","Secret",100000,6000],
  ["Void Sheru","Secret",150000,9000],
  ["Glitch Sheru","Secret",200000,12000],
  ["Kingdom Sheru","Secret",300000,18000],
  ["Ultimate Sheru","Secret",500000,30000],
  ["Hidden Sheru","Secret",750000,45000],
  ["Eternal Sheru","Secret",1000000,65000]
].map((a,i)=>({
  id:"sheru_"+i,
  name:a[0], rarity:a[1], price:a[2], income:a[3]
}));

function signToken(username) {
  const data = Buffer.from(JSON.stringify({
    username, exp: Date.now() + 30*86400000
  })).toString("base64url");
  const sig = crypto.createHmac("sha256",SECRET)
    .update(data).digest("base64url");
  return data+"."+sig;
}

function verifyToken(token) {
  try {
    const [data,sig] = String(token || "").split(".");
    const expected = crypto.createHmac("sha256",SECRET)
      .update(data).digest("base64url");
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    if(a.length!==b.length || !crypto.timingSafeEqual(a,b)) return null;
    const payload = JSON.parse(Buffer.from(data,"base64url").toString());
    if(payload.exp < Date.now()) return null;
    return payload.username;
  } catch { return null; }
}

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
      last_daily BIGINT DEFAULT 0,
      base_locked BOOLEAN DEFAULT false
    )
  `);
  await pool.query(`
    ALTER TABLE game_users
    ADD COLUMN IF NOT EXISTS base_locked BOOLEAN DEFAULT false
  `);
}

app.post("/api/register", async(req,res)=>{
  try {
    const username=String(req.body.username||"").trim();
    const password=String(req.body.password||"");
    if(!/^[a-zA-Z0-9_]{3,18}$/.test(username))
      return res.status(400).json({error:"Username must be 3-18 letters/numbers"});
    if(password.length<8)
      return res.status(400).json({error:"Password must be at least 8 characters"});
    const hash=await bcrypt.hash(password,12);
    await pool.query(
      "INSERT INTO game_users(username,password_hash) VALUES($1,$2)",
      [username,hash]
    );
    res.json({success:true,token:signToken(username),username});
  } catch(e) {
    if(e.code==="23505") return res.status(409).json({error:"Username already exists"});
    console.error(e);
    res.status(500).json({error:"Registration failed"});
  }
});

app.post("/api/login",async(req,res)=>{
  try {
    const username=String(req.body.username||"").trim();
    const password=String(req.body.password||"");
    const r=await pool.query("SELECT * FROM game_users WHERE username=$1",[username]);
    const u=r.rows[0];
    if(!u || !(await bcrypt.compare(password,u.password_hash)))
      return res.status(401).json({error:"Incorrect username or password"});
    res.json({success:true,token:signToken(username),username});
  } catch(e) {
    console.error(e);
    res.status(500).json({error:"Login failed"});
  }
});

app.get("/api/me",async(req,res)=>{
  const username=verifyToken(req.headers.authorization?.replace(/^Bearer /,""));
  if(!username) return res.status(401).json({error:"Login expired"});
  try {
    const r=await pool.query("SELECT * FROM game_users WHERE username=$1",[username]);
    if(!r.rows[0]) return res.status(404).json({error:"Account not found"});
    res.json(publicPlayer(r.rows[0]));
  } catch(e) { res.status(500).json({error:"Could not load account"}); }
});

app.get("/health",(req,res)=>res.send("STEAL A SHERU BHAI ONLINE"));

function publicPlayer(p) {
  return {
    username:p.username, coins:Number(p.coins),
    inventory:p.inventory||[], baseLevel:p.base_level,
    rebirths:p.rebirths, baseHealth:p.base_health,
    baseLocked:p.base_locked
  };
}

async function savePlayer(p) {
  await pool.query(`
    UPDATE game_users SET coins=$1,inventory=$2,base_level=$3,
    rebirths=$4,base_health=$5,base_locked=$6 WHERE username=$7
  `,[
    Math.max(0,Math.floor(p.coins)),
    JSON.stringify(p.inventory),p.baseLevel,p.rebirths,
    p.baseHealth,p.baseLocked,p.username
  ]);
}

function sendState(p) {
  const s=sockets.get(p.username);
  if(s?.connected) s.emit("gameState",p);
}

function notice(s,msg) {
  s.emit("notice",msg);
}

function broadcastPlayers() {
  io.emit("players",[...players.values()].map(p=>({
    username:p.username,x:p.x,z:p.z,baseSlot:p.baseSlot
  })));
}

function getFreeBaseSlot() {
  const used=new Set([...players.values()].map(p=>p.baseSlot));
  for(let i=0;i<MAX_PLAYERS;i++) if(!used.has(i)) return i;
  return -1;
}

function distance(a,b) {
  return Math.hypot(a.x-b.x,a.z-b.z);
}

function spawnCharacter() {
  const c=characters[Math.floor(Math.random()*characters.length)];
  const item={...c,spawnId:crypto.randomUUID()};
  world.line.push(item);
  if(world.line.length>12) world.line.shift();
  io.emit("conveyor",world.line);
}

function randomSpawn() {
  spawnCharacter();
}

for(let i=0;i<8;i++) randomSpawn();
setInterval(spawnCharacter,7000);

io.use((socket,next)=>{
  const username=verifyToken(socket.handshake.auth?.token);
  if(!username) return next(new Error("Please login again"));
  socket.username=username;
  next();
});

io.on("connection",async socket=>{
  try {
    if(players.size>=MAX_PLAYERS) {
      socket.emit("errorMessage","Server full. Try another server.");
      return socket.disconnect(true);
    }

    const username=socket.username;
    const result=await pool.query(
      "SELECT * FROM game_users WHERE username=$1",[username]
    );
    const db=result.rows[0];
    if(!db) return socket.disconnect(true);

    const old=sockets.get(username);
    if(old && old.id!==socket.id) old.disconnect(true);

    const player={
      ...publicPlayer(db),
      x:0,z:0,baseSlot:getFreeBaseSlot(),
      lastHit:0,lastSteal:0,lastMove:0
    };

    players.set(username,player);
    sockets.set(username,socket);
    socket.emit("welcome",{
      player,characters,conveyor:world.line,
      online:players.size,maxPlayers:MAX_PLAYERS
    });
    broadcastPlayers();

    socket.on("move",data=>{
      if(!data || !Number.isFinite(data.x)||!Number.isFinite(data.z)) return;
      if(Date.now()-player.lastMove<40) return;
      player.lastMove=Date.now();
      const dx=data.x-player.x,dz=data.z-player.z;
      if(Math.hypot(dx,dz)>8) return;
      player.x=Math.max(-120,Math.min(120,data.x));
      player.z=Math.max(-120,Math.min(120,data.z));
      socket.broadcast.emit("playerMoved",{
        username,x:player.x,z:player.z
      });
    });

    socket.on("buyCharacter",async spawnId=>{
      const index=world.line.findIndex(c=>c.spawnId===spawnId);
      if(index<0) return notice(socket,"That character is no longer available!");
      const c=world.line[index];
      if(distance(player,{x:0,z:-25})>150) return;
      if(player.coins<c.price) return notice(socket,"Not enough coins!");
      player.coins-=c.price;
      player.inventory.push({...c,spawnId:undefined});
      world.line.splice(index,1);
      await savePlayer(player);
      socket.emit("conveyor",world.line);
      io.emit("conveyor",world.line);
      sendState(player);
      notice(socket,"You bought "+c.name+"!");
    });

    socket.on("upgradeBase",async()=>{
      const cost=player.baseLevel*1000;
      if(player.baseLevel>=10) return notice(socket,"Your base is max level!");
      if(player.coins<cost) return notice(socket,"Need "+cost+" coins!");
      player.coins-=cost;
      player.baseLevel++;
      await savePlayer(player);
      sendState(player);
      notice(socket,"Base upgraded to level "+player.baseLevel+"!");
    });

    socket.on("dailyReward",async()=>{
      const r=await pool.query("SELECT last_daily FROM game_users WHERE username=$1",[username]);
      if(Date.now()-Number(r.rows[0]?.last_daily||0)<86400000)
        return notice(socket,"Daily reward already claimed!");
      player.coins+=500;
      await pool.query("UPDATE game_users SET last_daily=$1 WHERE username=$2",[Date.now(),username]);
      await savePlayer(player);
      sendState(player);
      notice(socket,"Daily reward: +500 coins!");
    });

    socket.on("toggleBaseLock",async()=>{
      player.baseLocked=!player.baseLocked;
      await savePlayer(player);
      sendState(player);
      notice(socket,player.baseLocked?"Base locked":"Base unlocked");
      io.emit("baseLock",{username,locked:player.baseLocked});
    });

    socket.on("stealCharacter",async targetName=>{
      if(Date.now()-player.lastSteal<5000) return notice(socket,"Wait before stealing again!");
      const target=players.get(String(targetName));
      if(!target || target===player) return;
      if(target.baseLocked) return notice(socket,"That base is locked!");
      if(distance(player,target)>12) return notice(socket,"Get closer to the other player!");
      if(!target.inventory.length) return notice(socket,"That base has no characters!");
      const index=Math.floor(Math.random()*target.inventory.length);
      const stolen=target.inventory.splice(index,1)[0];
      player.inventory.push(stolen);
      player.lastSteal=Date.now();
      await Promise.all([savePlayer(player),savePlayer(target)]);
      sendState(player);sendState(target);
      notice(socket,"You stole "+stolen.name+"!");
      const ts=sockets.get(target.username);
      if(ts) notice(ts,player.username+" stole "+stolen.name+"!");
    });

    socket.on("batHit",async targetName=>{
      if(Date.now()-player.lastHit<1800) return notice(socket,"Bat is recharging!");
      const target=players.get(String(targetName));
      if(!target || target===player) return;
      if(distance(player,target)>5) return notice(socket,"Move closer to hit!");
      player.lastHit=Date.now();
      const ts=sockets.get(target.username);
      io.emit("hitEffect",{attacker:username,target:target.username});
      if(ts) {
        ts.emit("knockback",{from:{x:player.x,z:player.z}});
        notice(ts,"You were hit! Respawning...");
        setTimeout(()=>{
          if(!players.has(target.username)) return;
          target.x=target.baseSlot*18-81;
          target.z=0;
          ts.emit("respawn",{x:target.x,z:target.z});
          ts.emit("gameState",target);
          broadcastPlayers();
        },1200);
      }
      notice(socket,"Bat hit!");
    });

    socket.on("rebirth",async()=>{
      if(player.baseLevel<10) return notice(socket,"Upgrade your base to level 10 first!");
      if(player.coins<100000) return notice(socket,"Need 100,000 coins to rebirth!");
      player.coins=500;
      player.baseLevel=1;
      player.inventory=[];
      player.rebirths++;
      await savePlayer(player);
      sendState(player);
      notice(socket,"REBIRTH! Your multiplier increased!");
    });

    socket.on("chat",message=>{
      const clean=String(message||"").replace(/[<>]/g,"").slice(0,150).trim();
      if(clean) io.emit("chat",{username,message:clean});
    });

    socket.on("teleportBase",()=>{
      player.x=player.baseSlot*18-81;
      player.z=0;
      socket.emit("respawn",{x:player.x,z:player.z});
      broadcastPlayers();
    });

    socket.on("disconnect",async()=>{
      if(players.get(username)===player) {
        players.delete(username);
        sockets.delete(username);
        await savePlayer(player).catch(console.error);
        broadcastPlayers();
      }
    });
  } catch(e) {
    console.error("Connection error:",e);
    socket.disconnect(true);
  }
});

setInterval(async()=>{
  for(const p of players.values()) {
    const multiplier=1+(p.rebirths*0.25);
    const income=p.inventory.reduce((sum,c)=>sum+(Number(c.income)||0),0);
    p.coins+=Math.floor(income*multiplier);
    await savePlayer(p).catch(console.error);
    sendState(p);
  }
},5000);

setInterval(()=>{
  tsunamiActive=true;
  io.emit("tsunamiWarning","🌊 TSUNAMI INCOMING! GET TO YOUR BASE!");
  setTimeout(async()=>{
    for(const p of players.values()) {
      if(Math.abs(p.z)>35) {
        p.baseHealth=Math.max(0,p.baseHealth-10);
        if(p.baseHealth===0) {
          p.baseHealth=100;
          p.x=p.baseSlot*18-81;
          p.z=0;
          sockets.get(p.username)?.emit("respawn",{x:p.x,z:p.z});
        }
        await savePlayer(p).catch(console.error);
        sendState(p);
      }
    }
    tsunamiActive=false;
    io.emit("tsunamiEnded");
  },10000);
},120000);

setup().then(()=>{
  server.listen(PORT,()=>console.log("STEAL A SHERU BHAI running on",PORT));
}).catch(e=>{
  console.error("Database setup failed:",e);
  process.exit(1);
});
