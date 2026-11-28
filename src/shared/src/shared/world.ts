// Shared arena layout and player physics. Used by the server (authoritative)
// and by the client (prediction), so both simulate identically.

export const TICK_RATE = 30;
export const DT = 1 / TICK_RATE;
export const R = 0.45; // player radius
export const H = 1.7; // player height
export const GRAV = 30;
export const JUMP = 11.5;
export const SPEED = 8.5;
export const KILL_Y = -16;
export const SWEEP_W = 1.35;
export const SWEEP_LEN = 13;
export const CRUMBLE_TIME = 0.9;

export type BoxKind = "tile" | "static" | "moving" | "ring" | "step";
export interface Box {
  id: number;
  kind: BoxKind;
  x: number; y: number; z: number; // center (base position)
  sx: number; sy: number; sz: number; // full size
  fragile: boolean; // crumbles when stood on
  safe: boolean; // never removed by sudden death
  mv?: { ax: number; az: number; amp: number; speed: number; phase: number };
  color: number;
}

export const TILE_N = 5;
export const TILE_SIZE = 6;
export const TILE_PITCH = 6.4;

function build(): { boxes: Box[]; spawns: [number, number, number][] } {
  const boxes: Box[] = [];
  const add = (b: Omit<Box, "id">) => boxes.push({ ...b, id: boxes.length });
  const spawns: [number, number, number][] = [];
  // 25 floor tiles (ids 0..24)
  for (let i = 0; i < TILE_N; i++) {
    for (let j = 0; j < TILE_N; j++) {
      const x = (i - 2) * TILE_PITCH;
      const z = (j - 2) * TILE_PITCH;
      const fragile = (i + j) % 2 === 1;
      const corner = (i === 0 || i === 4) && (j === 0 || j === 4);
      const hub = i === 2 && j === 2;
      add({ kind: "tile", x, y: -0.5, z, sx: TILE_SIZE, sy: 1, sz: TILE_SIZE, fragile, safe: corner || hub,
        color: fragile ? 0xffb35c : (i + j) % 4 === 0 ? 0x7a5cff : 0x5c8bff });
    }
  }
  // spawn tiles: a ring of 8 solid tiles
  for (const [i, j] of [[0, 2], [1, 1], [2, 0], [3, 1], [4, 2], [3, 3], [2, 4], [1, 3]]) {
    spawns.push([(i - 2) * TILE_PITCH, 0.05, (j - 2) * TILE_PITCH]);
  }
  // corner pillars
  for (const [i, j] of [[0, 0], [0, 4], [4, 0], [4, 4]]) {
    add({ kind: "static", x: (i - 2) * TILE_PITCH, y: 1.5, z: (j - 2) * TILE_PITCH, sx: 2, sy: 3, sz: 2, fragile: false, safe: true, color: 0xff5c9a });
  }
  // low walls near the hub to jump over
  add({ kind: "static", x: 0, y: 0.5, z: -3.2, sx: 5, sy: 1, sz: 0.8, fragile: false, safe: true, color: 0x39e0c0 });
  add({ kind: "static", x: 0, y: 0.5, z: 3.2, sx: 5, sy: 1, sz: 0.8, fragile: false, safe: true, color: 0x39e0c0 });
  // moving bridges toward diagonal ring platforms
  const dirs: [number, number][] = [[1, 1], [-1, 1], [-1, -1], [1, -1]];
  dirs.forEach(([dx, dz], k) => {
    const n = Math.SQRT1_2;
    const r = 28;
    add({ kind: "moving", x: dx * n * r, y: 0.7, z: dz * n * r, sx: 4, sy: 1, sz: 4, fragile: false, safe: true,
      mv: { ax: dx * n, az: dz * n, amp: 3.2, speed: 0.7, phase: k * 1.3 }, color: 0xffd23f });
    const rr = 38;
    add({ kind: "ring", x: dx * n * rr, y: 2, z: dz * n * rr, sx: 7, sy: 1, sz: 7, fragile: false, safe: true, color: 0x39e0c0 });
  });
  // stair chains going up to a high platform
  for (const base of [20, 200]) {
    for (let k = 0; k < 6; k++) {
      const a = ((base + k * 14) * Math.PI) / 180;
      const rad = 19 + k * 1.2;
      const top = 1.0 + k * 1.1;
      add({ kind: "step", x: Math.cos(a) * rad, y: top - 0.3, z: Math.sin(a) * rad, sx: 3.2, sy: 0.6, sz: 3.2, fragile: false, safe: true, color: k % 2 ? 0xff5c9a : 0xb86bff });
    }
    const a = ((base + 6 * 14 + 4) * Math.PI) / 180;
    add({ kind: "step", x: Math.cos(a) * 27, y: 7.1, z: Math.sin(a) * 27, sx: 6, sy: 1, sz: 6, fragile: false, safe: true, color: 0xffd23f });
  }
  return { boxes, spawns };
}

const built = build();
export const BOXES: Box[] = built.boxes;
export const SPAWNS = built.spawns;
export const TILE_COUNT = TILE_N * TILE_N;

export function boxPos(b: Box, t: number): { x: number; y: number; z: number } {
  if (!b.mv) return b;
  const o = Math.sin(t * b.mv.speed + b.mv.phase) * b.mv.amp;
  return { x: b.x + b.mv.ax * o, y: b.y, z: b.z + b.mv.az * o };
}

export interface PState {
  x: number; y: number; z: number;
  vx: number; vy: number; vz: number;
  kx: number; kz: number;
  g: boolean; pid: number;
}
export interface Inp { mx: number; mz: number; j: boolean }

export function newState(spawn: [number, number, number]): PState {
  return { x: spawn[0], y: spawn[1], z: spawn[2], vx: 0, vy: 0, vz: 0, kx: 0, kz: 0, g: true, pid: -1 };
}

function resolveAxis(p: PState, t: number, tiles: Uint8Array, axis: "x" | "z") {
  for (const b of BOXES) {
    if (b.id < TILE_COUNT && tiles[b.id] === 2) continue;
    const c = boxPos(b, t);
    const top = c.y + b.sy / 2;
    const bot = c.y - b.sy / 2;
    if (!(p.y + H > bot && p.y < top - 0.3)) continue;
    const dx = p.x - c.x;
    const dz = p.z - c.z;
    const px = b.sx / 2 + R - Math.abs(dx);
    const pz = b.sz / 2 + R - Math.abs(dz);
    if (px <= 0 || pz <= 0) continue;
    if (axis === "x") { p.x = c.x + Math.sign(dx || 1) * (b.sx / 2 + R); p.vx = 0; p.kx = 0; }
    else { p.z = c.z + Math.sign(dz || 1) * (b.sz / 2 + R); p.vz = 0; p.kz = 0; }
  }
}

export function sweeperAngle(t: number) { return t * SWEEP_W; }

export function stepPlayer(p: PState, inp: Inp, t: number, tiles: Uint8Array): void {
  let mx = Number.isFinite(inp.mx) ? inp.mx : 0;
  let mz = Number.isFinite(inp.mz) ? inp.mz : 0;
  const len = Math.hypot(mx, mz);
  if (len > 1) { mx /= len; mz /= len; }
  const a = Math.min(1, (p.g ? 16 : 5) * DT);
  p.vx += (mx * SPEED - p.vx) * a;
  p.vz += (mz * SPEED - p.vz) * a;
  const kd = Math.pow(0.04, DT);
  p.kx *= kd; p.kz *= kd;
  if (inp.j && p.g) { p.vy = JUMP; p.g = false; }
  p.vy -= GRAV * DT;
  if (p.vy < -45) p.vy = -45;
  // carry with moving platform
  if (p.g && p.pid >= 0) {
    const b = BOXES[p.pid];
    if (b.mv) {
      const a0 = boxPos(b, t - DT), a1 = boxPos(b, t);
      p.x += a1.x - a0.x; p.z += a1.z - a0.z;
    }
  }
  p.x += (p.vx + p.kx) * DT; resolveAxis(p, t, tiles, "x");
  p.z += (p.vz + p.kz) * DT; resolveAxis(p, t, tiles, "z");
  // sweeper bar over the main floor
  if (p.y < 1.1 && p.y > -1) {
    const ang = sweeperAngle(t);
    const dxn = Math.cos(ang), dzn = Math.sin(ang);
    const nx = -dzn, nz = dxn;
    const along = p.x * dxn + p.z * dzn;
    const perp = p.x * nx + p.z * nz;
    if (Math.abs(along) < SWEEP_LEN && Math.abs(along) > 0.9 && Math.abs(perp) < 0.3 + R) {
      const s = Math.sign(along);
      p.kx = nx * s * 17; p.kz = nz * s * 17;
      if (p.g) { p.vy = 5; p.g = false; }
    }
  }
  // vertical
  const prev = p.y;
  let ny = p.y + p.vy * DT;
  let landed = false;
  if (p.vy <= 0) {
    let best = -Infinity, bid = -1;
    for (const b of BOXES) {
      if (b.id < TILE_COUNT && tiles[b.id] === 2) continue;
      const c = boxPos(b, t);
      const top = c.y + b.sy / 2;
      if (Math.abs(p.x - c.x) < b.sx / 2 + R * 0.7 && Math.abs(p.z - c.z) < b.sz / 2 + R * 0.7 &&
          prev >= top - 0.3 && ny <= top && top > best) { best = top; bid = b.id; }
    }
    if (bid >= 0) { ny = best; p.vy = 0; landed = true; p.pid = bid; }
  } else {
    for (const b of BOXES) {
      if (b.id < TILE_COUNT && tiles[b.id] === 2) continue;
      const c = boxPos(b, t);
      const bot = c.y - b.sy / 2;
      if (Math.abs(p.x - c.x) < b.sx / 2 + R * 0.7 && Math.abs(p.z - c.z) < b.sz / 2 + R * 0.7 &&
          prev + H <= bot + 0.01 && ny + H > bot) { ny = bot - H; p.vy = 0; }
    }
  }
  p.y = ny;
  p.g = landed;
  if (!landed) p.pid = -1;
}
