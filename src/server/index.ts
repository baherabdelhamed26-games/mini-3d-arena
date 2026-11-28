import express from "express";
import { createServer } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import fs from "node:fs";
import { Server, type Socket } from "socket.io";
import { Room, makeCode, type Player } from "./room.js";
import { DT } from "../shared/world.js";
import { MAX_PLAYERS, type Ack, type InputMsg } from "../shared/protocol.js";

const PORT = Number(process.env.PORT) || 3001;
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const http = createServer(app);
const io = new Server(http, {
  cors: { origin: process.env.CORS_ORIGIN || "*" },
  pingInterval: 5000, pingTimeout: 8000, maxHttpBufferSize: 1e4,
});

const rooms = new Map<string, Room>();
const hooks = {
  emitRoom: (r: Room) => io.to(r.code).emit("room", r.info()),
  emitSnap: (r: Room, s: unknown) => io.to(r.code).volatile.emit("snap", s),
  emitEvent: (r: Room, ev: Record<string, unknown>) => io.to(r.code).emit("ev", ev),
  empty: (r: Room) => { rooms.delete(r.code); },
};

function cleanName(n: unknown): string {
  const s = String(n ?? "").replace(/[^\p{L}\p{N} _\-.]/gu, "").trim().slice(0, 14);
  return s || "Player" + Math.floor(Math.random() * 900 + 100);
}
function cleanToken(t: unknown): string { return String(t ?? "").replace(/[^a-zA-Z0-9]/g, "").slice(0, 40) || Math.random().toString(36).slice(2); }

interface Session { room: Room; player: Player }
const sessions = new Map<string, Session>();

function newRoom(isPublic: boolean): Room {
  let code = makeCode();
  while (rooms.has(code)) code = makeCode();
  const r = new Room(code, isPublic, hooks);
  rooms.set(code, r);
  return r;
}

function leave(sock: Socket, explicit: boolean) {
  const s = sessions.get(sock.id);
  if (!s) return;
  sessions.delete(sock.id);
  sock.leave(s.room.code);
  if (explicit) s.room.remove(s.player);
  else if (s.player.sid === sock.id) s.room.disconnect(s.player);
}

function enter(sock: Socket, room: Room, token: string, name: string, cb: (a: Ack) => void) {
  const existing = room.byToken(token);
  if (!existing && room.isFull()) return cb({ ok: false, error: "Room is full" });
  if (existing?.sid && existing.sid !== sock.id) {
    const old = io.sockets.sockets.get(existing.sid);
    if (old) { sessions.delete(old.id); old.leave(room.code); }
  }
  leave(sock, true);
  sock.join(room.code);
  const p = room.addPlayer(sock.id, token, name);
  if (!p) { sock.leave(room.code); return cb({ ok: false, error: "Room is full" }); }
  sessions.set(sock.id, { room, player: p });
  cb({ ok: true, code: room.code, you: p.id });
}

io.on("connection", (sock) => {
  io.emit("online", io.engine.clientsCount);
  let hits = 0;
  const rl = setInterval(() => { hits = 0; }, 1000);

  sock.on("quick", (d: { name?: string; token?: string }, cb: (a: Ack) => void) => {
    if (typeof cb !== "function") return;
    let room: Room | undefined;
    for (const r of rooms.values()) if (r.isPublic && r.state === "lobby" && !r.isFull() && r.connectedCount() > 0) { room = r; break; }
    if (!room) room = newRoom(true);
    enter(sock, room, cleanToken(d?.token), cleanName(d?.name), cb);
  });
  sock.on("create", (d: { name?: string; token?: string }, cb: (a: Ack) => void) => {
    if (typeof cb !== "function") return;
    enter(sock, newRoom(false), cleanToken(d?.token), cleanName(d?.name), cb);
  });
  sock.on("join", (d: { code?: string; name?: string; token?: string }, cb: (a: Ack) => void) => {
    if (typeof cb !== "function") return;
    const code = String(d?.code ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 5);
    const room = rooms.get(code);
    if (!room) return cb({ ok: false, error: "Room not found" });
    enter(sock, room, cleanToken(d?.token), cleanName(d?.name), cb);
  });
  sock.on("start", () => {
    const s = sessions.get(sock.id);
    if (s && s.room.canStart(s.player)) s.room.start();
  });
  sock.on("leave", () => leave(sock, true));
  sock.on("input", (m: InputMsg) => {
    const s = sessions.get(sock.id);
    if (!s || !m || ++hits > 120) return;
    const seq = Number(m.seq);
    if (!Number.isFinite(seq)) return;
    const q = s.player.queue;
    if (q.length >= 8) q.shift();
    q.push({ seq, mx: Number(m.mx) || 0, mz: Number(m.mz) || 0, j: !!m.j });
  });
  sock.on("ping2", (cb: () => void) => { if (typeof cb === "function") cb(); });
  sock.on("disconnect", () => { clearInterval(rl); leave(sock, false); io.emit("online", io.engine.clientsCount); });
});

setInterval(() => { for (const r of rooms.values()) r.tick(); }, DT * 1000);

app.get("/health", (_q, res) => res.json({ ok: true, rooms: rooms.size, online: io.engine.clientsCount, maxPlayers: MAX_PLAYERS }));
app.get("/api/online", (_q, res) => res.json({ online: io.engine.clientsCount }));
// Static client: either ../../dist (normal layout) or a flat folder next to the bundled server (hosted layout).
const normal = path.resolve(__dirname, "../../dist");
const flat = fs.existsSync(path.join(__dirname, "index.html"));
const dist = flat ? __dirname : normal;
if (fs.existsSync(path.join(dist, "index.html"))) {
  const allowed = /^\/(index\.html|index-[\w-]+\.(js|css))?$/;
  app.use((req, res, next) => (flat && !allowed.test(req.path) ? next() : express.static(dist, { maxAge: "1h", index: "index.html" })(req, res, next)));
  app.get("*", (_q, res) => res.sendFile(path.join(dist, "index.html")));
}
http.listen(PORT, () => console.log(`MINI 3D ARENA server on :${PORT}`));
