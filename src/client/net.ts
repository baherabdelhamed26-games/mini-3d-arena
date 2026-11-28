import { io, type Socket } from "socket.io-client";
import type { Ack, InputMsg, RoomInfo, Snap } from "../shared/protocol";

type Status = "connecting" | "online" | "offline";
type Listener = () => void;

function getToken() {
  let t = sessionStorage.getItem("m3a_token");
  if (!t) { t = Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2); sessionStorage.setItem("m3a_token", t); }
  return t;
}

class Net {
  socket: Socket;
  status: Status = "connecting";
  online = 0;
  room: RoomInfo | null = null;
  you = "";
  rtt = 60;
  name = localStorage.getItem("m3a_name") || "";
  lastCode = "";
  onSnap: ((s: Snap) => void) | null = null;
  onEvent: ((e: any) => void) | null = null;
  private subs = new Set<Listener>();
  version = 0;

  constructor() {
    const url = (import.meta as any).env?.VITE_SERVER_URL || undefined;
    this.socket = io(url, { transports: ["websocket", "polling"], reconnectionDelay: 500, reconnectionDelayMax: 3000 });
    this.socket.on("connect", () => {
      this.set("online");
      if (this.lastCode && this.room) {
        this.socket.emit("join", { code: this.lastCode, name: this.name, token: getToken() }, (a: Ack) => {
          if (!a.ok) { this.room = null; this.lastCode = ""; this.you = ""; this.notify(); } else this.you = a.you || this.you;
        });
      }
    });
    this.socket.on("disconnect", () => this.set("offline"));
    this.socket.on("connect_error", () => this.set("offline"));
    this.socket.on("online", (n: number) => { this.online = n; this.notify(); });
    this.socket.on("room", (r: RoomInfo) => { this.room = r; this.notify(); });
    this.socket.on("snap", (s: Snap) => this.onSnap?.(s));
    this.socket.on("ev", (e: any) => this.onEvent?.(e));
    fetch("/api/online").then((r) => r.json()).then((j) => { this.online = j.online; this.notify(); }).catch(() => {});
    setInterval(() => {
      if (!this.socket.connected) return;
      const t0 = performance.now();
      this.socket.emit("ping2", () => { this.rtt = this.rtt * 0.7 + (performance.now() - t0) * 0.3; this.notify(); });
    }, 2000);
  }
  private set(s: Status) { this.status = s; this.notify(); }
  subscribe(f: Listener) { this.subs.add(f); return () => { this.subs.delete(f); }; }
  notify() { this.version++; this.subs.forEach((f) => f()); }

  private enter(ev: string, extra: object): Promise<Ack> {
    return new Promise((res) => {
      if (!this.socket.connected) return res({ ok: false, error: "Not connected to server" });
      this.socket.emit(ev, { name: this.name, token: getToken(), ...extra }, (a: Ack) => {
        if (a.ok) { this.you = a.you || ""; this.lastCode = a.code || ""; }
        res(a);
      });
    });
  }
  setName(n: string) { this.name = n; localStorage.setItem("m3a_name", n); }
  quick() { return this.enter("quick", {}); }
  create() { return this.enter("create", {}); }
  join(code: string) { return this.enter("join", { code }); }
  start() { this.socket.emit("start"); }
  leave() { this.socket.emit("leave"); this.room = null; this.lastCode = ""; this.you = ""; this.notify(); }
  sendInput(m: InputMsg) { this.socket.volatile.emit("input", m); }
}
export const net = new Net();
