export const MAX_PLAYERS = 8;
export const MATCH_SECONDS = 120;
export const COUNTDOWN_SECONDS = 3;
export const COLORS = [0xff4d6d, 0x4dabff, 0x5cff8a, 0xffd23f, 0xb86bff, 0xff9f43, 0x39e0c0, 0xff7ad9];
export type RoomState = "lobby" | "countdown" | "playing" | "ended";

export interface PlayerInfo {
  id: string; name: string; slot: number; connected: boolean; host: boolean; alive: boolean; place: number;
}
export interface RoomInfo {
  code: string; isPublic: boolean; state: RoomState; hostId: string; players: PlayerInfo[];
  winners: string[]; // ids
  timedOut: boolean;
}
// snapshot row: [id, x, y, z, yaw, anim, alive, vx, vy, vz, kx, kz, g, pid, ack]
export type SnapRow = [string, number, number, number, number, number, number, number, number, number, number, number, number, number, number];
export interface Snap {
  t: number; // room clock seconds
  st: RoomState;
  cd: number; // seconds left in countdown, or match elapsed
  tiles: string;
  p: SnapRow[];
}
export interface InputMsg { seq: number; mx: number; mz: number; j: boolean }
export interface Ack { ok: boolean; error?: string; code?: string; you?: string }
