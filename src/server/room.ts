import { randomBytes } from "node:crypto";
import {
  BOXES, DT, KILL_Y, SPAWNS, TILE_COUNT, CRUMBLE_TIME, R, H, newState, stepPlayer, type PState, type Inp,
} from "../shared/world.js";
import {
  COUNTDOWN_SECONDS, MATCH_SECONDS, MAX_PLAYERS, type PlayerInfo, type RoomInfo, type RoomState, type Snap, type SnapRow,
} from "../shared/protocol.js";

const GRACE_MS = 15000;
const SUDDEN_DEATH_AT = 40;

export interface Player {
  id: string; token: string; sid: string | null; name: string; slot: number;
  connected: boolean; discAt: number; st: PState; alive: boolean; place: number;
  queue: (Inp & { seq: number })[]; ack: number; yaw: number; anim: number;
  budget: number;
}

export interface RoomHooks {
  emitRoom(room: Room): void;
  emitSnap(room: Room, snap: Snap): void;
  emitEvent(room: Room, ev: Record<string, unknown>): void;
  empty(room: Room): void;
}

const CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export function makeCode(): string {
  const b = randomBytes(5);
  let s = "";
  for (let i = 0; i < 5; i++) s += CODE_CHARS[b[i] % CODE_CHARS.length];
  return s;
}

export class Room {
  players = new Map<string, Player>();
  state: RoomState = "lobby";
  hostId = "";
  t0 = Date.now();
  tiles = new Uint8Array(TILE_COUNT);
  tileTimer = new Float32Array(TILE_COUNT);
  countdownEnd = 0;
  matchStart = 0;
  nextSudden = 0;
  winners: string[] = [];
  timedOut = false;
  placeCounter = 0;
  startedWith = 0;
  endedAt = 0;

  constructor(public code: string, public isPublic: boolean, private hooks: RoomHooks) {}

  now() { return (Date.now() - this.t0) / 1000; }
  connectedCount() { let n = 0; for (const p of this.players.values()) if (p.connected) n++; return n; }
  isFull() { return this.players.size >= MAX_PLAYERS; }

  freeSlot(): number {
    const used = new Set([...this.players.values()].map((p) => p.slot));
    for (let i = 0; i < MAX_PLAYERS; i++) if (!used.has(i)) return i;
    return -1;
  }

  addPlayer(sid: string, token: string, name: string): Player | null {
    // rejoin by token
    for (const p of this.players.values()) {
      if (p.token === token) {
        p.sid = sid; p.connected = true; p.name = name || p.name;
        this.hooks.emitRoom(this);
        return p;
      }
    }
    const slot = this.freeSlot();
    if (slot < 0) return null;
    if (this.state === "playing" || this.state === "countdown") {
      // late joiners spectate until the next round
    }
    const id = randomBytes(4).toString("hex");
    const p: Player = {
      id, token, sid, name, slot, connected: true, discAt: 0, st: newState(SPAWNS[slot]),
      alive: this.state === "lobby" || this.state === "ended", place: 0, queue: [], ack: 0, yaw: 0, anim: 0, budget: 3,
    };
    this.players.set(id, p);
    if (!this.hostId) this.hostId = id;
    this.hooks.emitRoom(this);
    return p;
  }

  byToken(token: string) { for (const p of this.players.values()) if (p.token === token) return p; return undefined; }

  disconnect(p: Player) {
    p.connected = false; p.sid = null; p.discAt = Date.now(); p.queue.length = 0;
    this.reassignHost();
    this.hooks.emitRoom(this);
  }

  remove(p: Player) {
    this.players.delete(p.id);
    if (this.state === "playing" && p.alive) { p.alive = false; this.checkWin(); }
    this.reassignHost();
    if (this.players.size === 0) { this.hooks.empty(this); return; }
    this.hooks.emitRoom(this);
  }

  reassignHost() {
    const h = this.players.get(this.hostId);
    if (h && h.connected) return;
    for (const p of this.players.values()) if (p.connected) { this.hostId = p.id; return; }
  }

  canStart(requester: Player): boolean {
    if (this.state === "lobby") return requester.id === this.hostId;
    if (this.state === "ended") return Date.now() - this.endedAt > 1500;
    return false;
  }

  start() {
    this.tiles.fill(0); this.tileTimer.fill(0);
    this.winners = []; this.timedOut = false; this.placeCounter = 0;
    let i = 0;
    for (const p of [...this.players.values()]) {
      if (!p.connected) { this.players.delete(p.id); continue; }
      p.slot = i++;
      p.st = newState(SPAWNS[p.slot]); p.alive = true; p.place = 0; p.queue.length = 0;
    }
    this.reassignHost();
    this.startedWith = this.players.size;
    this.state = "countdown";
    this.countdownEnd = Date.now() + COUNTDOWN_SECONDS * 1000;
    this.hooks.emitRoom(this);
    this.hooks.emitEvent(this, { type: "countdown" });
  }

  eliminate(p: Player, reason: string) {
    if (!p.alive) return;
    p.alive = false;
    let alive = 0;
    for (const q of this.players.values()) if (q.alive) alive++;
    p.place = alive + 1; // alive already excludes p
    this.hooks.emitEvent(this, { type: "elim", id: p.id, name: p.name, place: p.place, reason });
    this.hooks.emitRoom(this);
    this.checkWin();
  }

  checkWin() {
    if (this.state !== "playing") return;
    const alive = [...this.players.values()].filter((p) => p.alive);
    const done = this.startedWith > 1 ? alive.length <= 1 : alive.length === 0;
    if (!done) return;
    this.finish(alive.map((p) => p.id), false);
  }

  finish(winnerIds: string[], timedOut: boolean) {
    this.state = "ended"; this.winners = winnerIds; this.timedOut = timedOut; this.endedAt = Date.now();
    for (const id of winnerIds) { const p = this.players.get(id); if (p) p.place = 1; }
    this.hooks.emitRoom(this);
    this.hooks.emitEvent(this, { type: "winner", ids: winnerIds, timedOut });
  }

  respawn(p: Player) {
    p.st = newState(SPAWNS[p.slot]); p.queue.length = 0;
  }

  tick() {
    const t = this.now();
    const nowMs = Date.now();
    // drop players disconnected too long
    for (const p of [...this.players.values()]) {
      if (!p.connected && nowMs - p.discAt > GRACE_MS) this.remove(p);
    }
    if (this.players.size === 0) return;
    if (this.state === "countdown" && nowMs >= this.countdownEnd) {
      this.state = "playing"; this.matchStart = t; this.nextSudden = SUDDEN_DEATH_AT;
      this.hooks.emitRoom(this);
      this.hooks.emitEvent(this, { type: "go" });
    }
    const playing = this.state === "playing";
    const frozen = this.state === "countdown";
    for (const p of this.players.values()) {
      p.budget = Math.min(3, p.budget + 1);
      let steps = 0;
      while (p.queue.length && steps < (p.queue.length > 3 ? 3 : 2)) {
        const inp = p.queue.shift()!;
        p.ack = inp.seq; steps++;
        if (!p.alive || frozen || !p.connected) continue;
        stepPlayer(p.st, inp, t, this.tiles);
      }
      if (!p.alive && this.state !== "lobby" && this.state !== "ended") {
        // spectator: keep simple body parked below the arena
        continue;
      }
      if (!p.connected && p.alive && !frozen) {
        stepPlayer(p.st, { mx: 0, mz: 0, j: false }, t, this.tiles);
      }
      if (p.st.y < KILL_Y) {
        if (playing && p.alive) this.eliminate(p, "fell");
        else this.respawn(p);
      }
      // speed sanity: cap horizontal travel per tick
      const sp = Math.hypot(p.st.vx + p.st.kx, p.st.vz + p.st.kz);
      p.anim = p.st.g ? (sp > 0.8 ? 1 : 0) : p.st.vy > 0 ? 2 : 3;
      if (sp > 0.8) p.yaw = Math.atan2(p.st.vx + p.st.kx * 0.2, p.st.vz + p.st.kz * 0.2);
    }
    // player bumping
    const list = [...this.players.values()].filter((p) => p.alive && p.connected);
    for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
      const a = list[i].st, b = list[j].st;
      if (Math.abs(a.y - b.y) > H) continue;
      const dx = b.x - a.x, dz = b.z - a.z;
      const d = Math.hypot(dx, dz);
      if (d < R * 2 && d > 1e-4) {
        const nx = dx / d, nz = dz / d, ov = (R * 2 - d) / 2;
        a.x -= nx * ov; a.z -= nz * ov; b.x += nx * ov; b.z += nz * ov;
        a.kx -= nx * 3; a.kz -= nz * 3; b.kx += nx * 3; b.kz += nz * 3;
      }
    }
    if (playing) {
      // crumbling tiles
      for (const p of this.players.values()) {
        if (!p.alive || !p.st.g) continue;
        const id = p.st.pid;
        if (id >= 0 && id < TILE_COUNT && BOXES[id].fragile && this.tiles[id] === 0) {
          this.tiles[id] = 1; this.tileTimer[id] = CRUMBLE_TIME;
        }
      }
      const elapsed = t - this.matchStart;
      if (elapsed > this.nextSudden) {
        this.nextSudden += 4.5;
        const cand: number[] = [];
        for (let i = 0; i < TILE_COUNT; i++) if (this.tiles[i] === 0 && !BOXES[i].safe) cand.push(i);
        if (cand.length) {
          const id = cand[Math.floor(Math.random() * cand.length)];
          this.tiles[id] = 1; this.tileTimer[id] = 1.4;
        }
      }
      for (let i = 0; i < TILE_COUNT; i++) {
        if (this.tiles[i] === 1) { this.tileTimer[i] -= DT; if (this.tileTimer[i] <= 0) this.tiles[i] = 2; }
      }
      if (elapsed >= MATCH_SECONDS && this.state === "playing") {
        const alive = [...this.players.values()].filter((p) => p.alive).map((p) => p.id);
        this.finish(alive, true);
      }
    }
    // snapshot
    const rows: SnapRow[] = [];
    const r3 = (n: number) => Math.round(n * 1000) / 1000;
    for (const p of this.players.values()) {
      const s = p.st;
      const hidden = !p.alive && this.state !== "lobby" && this.state !== "ended";
      rows.push([p.id, r3(s.x), r3(hidden ? -50 : s.y), r3(s.z), r3(p.yaw), p.anim, p.alive ? 1 : 0,
        r3(s.vx), r3(s.vy), r3(s.vz), r3(s.kx), r3(s.kz), s.g ? 1 : 0, s.pid, p.ack]);
    }
    const cd = this.state === "countdown" ? Math.max(0, (this.countdownEnd - nowMs) / 1000)
      : this.state === "playing" ? t - this.matchStart : 0;
    this.hooks.emitSnap(this, { t: r3(t), st: this.state, cd: r3(cd), tiles: Array.from(this.tiles).join(""), p: rows });
  }

  info(): RoomInfo {
    const players: PlayerInfo[] = [...this.players.values()].map((p) => ({
      id: p.id, name: p.name, slot: p.slot, connected: p.connected, host: p.id === this.hostId, alive: p.alive, place: p.place,
    }));
    return { code: this.code, isPublic: this.isPublic, state: this.state, hostId: this.hostId, players, winners: this.winners, timedOut: this.timedOut };
  }
}
