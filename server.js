const express = require("express");
const http = require("http");
const WebSocket = require("ws");
const crypto = require("crypto");

const PORT = process.env.PORT || 3000;
const app = express();
app.use(express.static("public"));
app.get("/health", (_req, res) => res.json({ ok: true }));
const server = http.createServer(app);
const wss = new WebSocket.Server({ server });

const rooms = new Map();
const MAX_PLAYERS = 4;
const ARENA = 24;
const TICK_MS = 50;

const randCode = () => String(Math.floor(100000 + Math.random() * 900000));
const send = (ws, data) => {
  if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(data));
};
const broadcast = (room, data) => {
  for (const p of room.players.values()) send(p.ws, data);
};
const publicPlayers = room => [...room.players.values()].map(p => ({
  id: p.id, name: p.name, x: p.x, z: p.z, yaw: p.yaw,
  hp: p.hp, score: p.score, alive: p.hp > 0
}));
function makeRoom() {
  let code;
  do { code = randCode(); } while (rooms.has(code));
  const room = { code, players: new Map(), started: false, createdAt: Date.now() };
  rooms.set(code, room);
  return room;
}
function leave(ws) {
  const code = ws.roomCode;
  if (!code) return;
  const room = rooms.get(code);
  if (!room) return;
  room.players.delete(ws.playerId);
  ws.roomCode = null;
  ws.playerId = null;
  if (room.players.size === 0) rooms.delete(code);
  else {
    if (room.players.size < 2) room.started = false;
    broadcast(room, { type: "state", started: room.started, players: publicPlayers(room) });
    broadcast(room, { type: "notice", text: "有玩家离开了房间" });
  }
}
function join(ws, code, name) {
  const room = rooms.get(code);
  if (!room) return send(ws, { type: "error", message: "房间号不存在，请检查后重试。" });
  if (room.players.size >= MAX_PLAYERS) return send(ws, { type: "error", message: "房间已满，最多 4 人。" });
  if (room.started) return send(ws, { type: "error", message: "游戏已经开始，暂时不能加入。" });
  const id = crypto.randomUUID();
  const index = room.players.size;
  const spawn = [{x:-7,z:-7},{x:7,z:7},{x:-7,z:7},{x:7,z:-7}][index];
  const player = {
    id, name: String(name || "玩家").slice(0, 12), ws,
    x: spawn.x, z: spawn.z, yaw: 0, hp: 100, score: 0,
    input: { forward:0, right:0, yaw:0, shoot:false },
    lastShot: 0
  };
  room.players.set(id, player);
  ws.roomCode = code; ws.playerId = id;
  send(ws, { type: "joined", code, id, host: index === 0, players: publicPlayers(room), started: room.started });
  broadcast(room, { type: "state", started: room.started, players: publicPlayers(room) });
  broadcast(room, { type: "notice", text: `${player.name} 加入了房间` });
}
function startGame(room, playerId) {
  if ([...room.players.keys()][0] !== playerId) return;
  if (room.players.size < 2) return broadcast(room, { type: "notice", text: "至少需要 2 名玩家才能开始。" });
  room.started = true;
  for (const p of room.players.values()) {
    p.hp = 100; p.score = 0; p.lastShot = 0;
  }
  broadcast(room, { type: "started" });
  broadcast(room, { type: "state", started: true, players: publicPlayers(room) });
}
function handleShot(room, shooter) {
  const now = Date.now();
  if (now - shooter.lastShot < 450 || shooter.hp <= 0) return;
  shooter.lastShot = now;
  let target = null, best = 18;
  const dx = -Math.sin(shooter.yaw), dz = -Math.cos(shooter.yaw);
  for (const p of room.players.values()) {
    if (p.id === shooter.id || p.hp <= 0) continue;
    const vx = p.x - shooter.x, vz = p.z - shooter.z;
    const dist = Math.hypot(vx, vz);
    if (dist > best || dist < 0.1) continue;
    const dot = (vx * dx + vz * dz) / dist;
    if (dot > 0.94) { best = dist; target = p; }
  }
  broadcast(room, { type: "shot", from: shooter.id, hit: target?.id || null });
  if (target) {
    target.hp = Math.max(0, target.hp - 25);
    if (target.hp === 0) shooter.score += 1;
    broadcast(room, { type: "hit", target: target.id, hp: target.hp, by: shooter.id });
    if ([...room.players.values()].filter(p => p.hp > 0).length <= 1) {
      const winner = [...room.players.values()].sort((a,b) => b.score-a.score)[0];
      room.started = false;
      broadcast(room, { type: "gameover", winner: winner?.name || "无人" });
    }
  }
}
wss.on("connection", ws => {
  ws.on("message", raw => {
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch { return; }
    if (msg.type === "create") {
      if (ws.roomCode) leave(ws);
      const room = makeRoom();
      join(ws, room.code, msg.name);
    } else if (msg.type === "join") {
      if (ws.roomCode) leave(ws);
      join(ws, String(msg.code || "").trim(), msg.name);
    } else if (msg.type === "start") {
      const room = rooms.get(ws.roomCode);
      if (room) startGame(room, ws.playerId);
    } else if (msg.type === "input") {
      const room = rooms.get(ws.roomCode);
      const p = room?.players.get(ws.playerId);
      if (!p || !room.started) return;
      p.input = {
        forward: Math.max(-1, Math.min(1, Number(msg.forward) || 0)),
        right: Math.max(-1, Math.min(1, Number(msg.right) || 0)),
        yaw: Number.isFinite(msg.yaw) ? msg.yaw : p.yaw,
        shoot: !!msg.shoot
      };
    } else if (msg.type === "leave") leave(ws);
  });
  ws.on("close", () => leave(ws));
});

setInterval(() => {
  for (const room of rooms.values()) {
    if (!room.started) continue;
    for (const p of room.players.values()) {
      if (p.hp <= 0) continue;
      const i = p.input, speed = 0.24;
      p.yaw = i.yaw;
      p.x += (-Math.sin(p.yaw) * i.forward + Math.cos(p.yaw) * i.right) * speed;
      p.z += (-Math.cos(p.yaw) * i.forward - Math.sin(p.yaw) * i.right) * speed;
      p.x = Math.max(-ARENA + 1, Math.min(ARENA - 1, p.x));
      p.z = Math.max(-ARENA + 1, Math.min(ARENA - 1, p.z));
      if (i.shoot) handleShot(room, p);
    }
    broadcast(room, { type: "state", started: room.started, players: publicPlayers(room) });
  }
}, TICK_MS);

server.listen(PORT, () => console.log(`Room Battle 3D running on http://localhost:${PORT}`));