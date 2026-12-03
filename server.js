
const express = require("express");
const http = require("http");
const { Server } = require("socket.io");

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: "*" }
});

app.use(express.static("public"));

const PORT = process.env.PORT || 3000;
const MAX_PLAYERS = 10;
const players = {};
const pendingTrades = {};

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

function distance(a,b) {
  return Math.hypot(a.x-b.x,a.z-b.z);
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
    rebirths:p.rebirths
  };
}

function broadcast() {
  io.emit("gameState", {
    players:Object.values(players).map(safePlayer),
    tsunami:tsunamiActive,
    characters
  });
}

function notice(id,message) {
  io.to(id).emit("notice",message);
}

io.on("connection",socket => {
  if(Object.keys(players).length>=MAX_PLAYERS) {
    socket.emit("serverFull");
    socket.disconnect(true);
    return;
  }

  const p = {
    id:socket.id,
    name:"SheruPlayer"+nextPlayer++,
    x:Math.random()*10-5,
    z:Math.random()*10-5,
    rotation:0,
    coins:500,
    owned:[],
    baseLevel:1,
    shieldUntil:0,
    rebirths:0,
    lastSteal:0,
    lastDaily:0
  };

  players[p.id]=p;

  socket.emit("welcome",{
    id:p.id,
    name:p.name,
    characters
  });

  broadcast();

  socket.on("setName",name => {
    if(typeof name!=="string")return;
    p.name=name.trim().slice(0,16)||p.name;
    broadcast();
  });

  socket.on("move",data => {
    if(!data)return;

    const x=Number(data.x);
    const z=Number(data.z);
    const rotation=Number(data.rotation);

    if(![x,z,rotation].every(Number.isFinite))return;

    const d=Math.hypot(x-p.x,z-p.z);
    if(d>2)return;

    p.x=Math.max(-180,Math.min(180,x));
    p.z=Math.max(-180,Math.min(180,z));
    p.rotation=rotation;

    socket.broadcast.emit("playerMoved",safePlayer(p));
  });

  socket.on("buyCharacter",id => {
    const item=characters.find(c=>c.id===id);
    if(!item)return;

    if(p.coins<item.price) {
      notice(p.id,"Not enough coins!");
      return;
    }

    p.coins-=item.price;
    p.owned.push(item.id);

    notice(p.id,"You bought "+item.name+"!");
    broadcast();
  });

  socket.on("upgradeBase",() => {
    const price=p.baseLevel*300;

    if(p.baseLevel>=10) {
      notice(p.id,"Maximum base level reached!");
      return;
    }

    if(p.coins<price) {
      notice(p.id,"Not enough coins!");
      return;
    }

    p.coins-=price;
    p.baseLevel++;
    notice(p.id,"Base upgraded!");
    broadcast();
  });

  // Protect your base for 60 seconds.
  socket.on("protectBase",() => {
    const price=200*p.baseLevel;

    if(p.coins<price) {
      notice(p.id,"Not enough coins for protection!");
      return;
    }

    p.coins-=price;
    p.shieldUntil=Date.now()+60000;
    notice(p.id,"🛡 Base protected for 60 seconds!");
    broadcast();
  });

  // Steal from a nearby player.
  socket.on("stealCharacter",data => {
    if(!data || typeof data.targetId!=="string" ||
       typeof data.characterId!=="string")return;

    const target=players[data.targetId];
    if(!target || target.id===p.id)return;

    if(distance(p,target)>8) {
      notice(p.id,"Move closer to the player!");
      return;
    }

    if(Date.now()<p.lastSteal+15000) {
      notice(p.id,"Wait before stealing again!");
      return;
    }

    if(Date.now()<target.shieldUntil) {
      notice(p.id,"🛡 This player's base is protected!");
      return;
    }

    if(!target.owned.includes(data.characterId))return;

    target.owned.splice(target.owned.indexOf(data.characterId),1);
    p.owned.push(data.characterId);
    p.lastSteal=Date.now();

    const item=characters.find(c=>c.id===data.characterId);
    notice(p.id,"You stole "+(item?item.name:"a character")+"!");
    notice(target.id,"Someone stole one of your characters!");
    broadcast();
  });

  socket.on("dailyReward",() => {
    const now=Date.now();
    const DAY=24*60*60*1000;

    if(p.lastDaily && now-p.lastDaily<DAY) {
      notice(p.id,"Daily reward already claimed!");
      return;
    }

    p.lastDaily=now;
    p.coins+=500;
    notice(p.id,"🎁 Daily reward: 500 coins!");
    broadcast();
  });

  socket.on("rebirth",() => {
    if(p.baseLevel<10 || p.coins<10000) {
      notice(p.id,"Need Base Level 10 and 10,000 coins!");
      return;
    }

    p.coins=1000;
    p.owned=[];
    p.baseLevel=1;
    p.rebirths++;

    notice(p.id,"🌟 Rebirth complete! Rebirths: "+p.rebirths);
    broadcast();
  });

  socket.on("tradeOffer",data => {
    if(!data || typeof data.targetId!=="string" ||
       typeof data.characterId!=="string")return;

    const target=players[data.targetId];

    if(!target || target.id===p.id)return;
    if(!p.owned.includes(data.characterId))return;
    if(distance(p,target)>12) {
      notice(p.id,"Move closer to trade!");
      return;
    }

    const tradeKey=target.id;
    pendingTrades[tradeKey]={
      from:p.id,
      to:target.id,
      characterId:data.characterId,
      expires:Date.now()+30000
    };

    io.to(target.id).emit("tradeIncoming",{
      from:p.id,
      name:p.name,
      characterId:data.characterId
    });

    notice(p.id,"Trade request sent!");
  });

  socket.on("tradeAccept",data => {
    if(!data || typeof data.from!=="string")return;

    const trade=pendingTrades[p.id];
    const other=players[data.from];

    if(!trade || trade.from!==data.from ||
       trade.expires<Date.now() || !other) {
      notice(p.id,"Trade request expired!");
      delete pendingTrades[p.id];
      return;
    }

    if(distance(p,other)>12 ||
       !other.owned.includes(trade.characterId) ||
       !p.owned.length) {
      notice(p.id,"Trade could not be completed!");
      delete pendingTrades[p.id];
      return;
    }

    const theirItem=trade.characterId;
    const myItem=p.owned[0];

    other.owned.splice(other.owned.indexOf(theirItem),1);
    p.owned.splice(p.owned.indexOf(myItem),1);

    p.owned.push(theirItem);
    other.owned.push(myItem);

    delete pendingTrades[p.id];

    notice(p.id,"Trade completed!");
    notice(other.id,"Trade completed!");
    broadcast();
  });

  socket.on("disconnect",() => {
    delete players[p.id];

    for(const key in pendingTrades) {
      if(pendingTrades[key].from===p.id ||
         pendingTrades[key].to===p.id) {
        delete pendingTrades[key];
      }
    }

    broadcast();
  });
});

// Character income every 5 seconds.
setInterval(() => {
  for(const p of Object.values(players)) {
    let income=0;

    for(const id of p.owned) {
      const item=characters.find(c=>c.id===id);
      if(item)income+=item.income;
    }

    p.coins+=income*p.baseLevel;
  }

  broadcast();
},5000);

// Tsunami event.
setInterval(() => {
  tsunamiActive=true;
  io.emit("tsunami",true);

  setTimeout(() => {
    tsunamiActive=false;
    io.emit("tsunami",false);
    broadcast();
  },18000);
},90000);

app.get("/health",(req,res) => {
  res.json({
    status:"ok",
    players:Object.keys(players).length,
    characters:characters.length
  });
});

app.get("*",(req,res) => {
  res.sendFile(__dirname+"/public/index.html");
});

server.listen(PORT,"0.0.0.0",() => {
  console.log("STEAL A SHERU BHAI 8.0 running on port "+PORT);
});
