
const express = require("express");
const http = require("http");
const { Server } = require("socket.io");

const app = express();
const server = http.createServer(app);

const io = new Server(server);

const PORT = process.env.PORT || 3000;
const MAX_PLAYERS = 10;

app.use(express.static("public"));

let players = {};

const characters = [
  {id:"sheru",name:"Sheru",price:100,income:5},
  {id:"tiger",name:"Tiger Bhai",price:500,income:20},
  {id:"dragon",name:"Dragon Sheru",price:1500,income:60},
  {id:"king",name:"King Sheru",price:5000,income:150},
  {id:"mythic",name:"Mythic Sheru",price:15000,income:500}
];

app.get("/",(req,res)=>{
  res.sendFile(__dirname + "/public/index.html");
});

app.get("/health",(req,res)=>{
  res.json({status:"online"});
});

io.on("connection",socket=>{
  if(Object.keys(players).length>=MAX_PLAYERS){
    socket.emit("serverFull","Server is full");
    socket.disconnect();
    return;
  }

  players[socket.id]={
    id:socket.id,
    name:"Player",
    x:400,
    z:400,
    coins:1000,
    characters:[],
    baseLevel:1
  };

  socket.emit("welcome",{id:socket.id});

  function update(){
    io.emit("gameState",{
      players:Object.values(players),
      characters
    });
  }

  update();

  socket.on("joinGame",name=>{
    if(typeof name!=="string")return;
    players[socket.id].name=name.slice(0,16);
    update();
  });

  socket.on("move",data=>{
    const p=players[socket.id];
    if(!p||!data)return;

    const x=Number(data.x);
    const z=Number(data.z);

    if(!Number.isFinite(x)||!Number.isFinite(z))return;
    if(Math.abs(x-p.x)>100||Math.abs(z-p.z)>100)return;

    p.x=x;
    p.z=z;
    update();
  });

  socket.on("buyCharacter",id=>{
    const p=players[socket.id];
    const c=characters.find(c=>c.id===id);
    if(!p||!c)return;

    if(p.coins<c.price){
      socket.emit("message","Not enough coins!");
      return;
    }

    p.coins-=c.price;
    p.characters.push({...c});
    socket.emit("message","Character purchased!");
    update();
  });

  socket.on("upgradeBase",()=>{
    const p=players[socket.id];
    if(!p)return;

    const price=p.baseLevel*500;
    if(p.coins<price)return;

    p.coins-=price;
    p.baseLevel++;
    update();
  });

  socket.on("collectIncome",()=>{
    const p=players[socket.id];
    if(!p)return;

    p.coins+=p.characters.reduce((a,c)=>a+c.income,0);
    update();
  });

  socket.on("disconnect",()=>{
    delete players[socket.id];
    update();
  });
});

server.listen(PORT,"0.0.0.0",()=>{
  console.log("STEAL A SHERU BHAI server running on port "+PORT);
});
