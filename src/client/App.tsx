import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { net } from "./net";
import { audio } from "./audio";
import { Game, type Hud } from "./game";
import { controls } from "./controls";
import { COLORS, MATCH_SECONDS, MAX_PLAYERS } from "../shared/protocol";

const hex = (c: number) => "#" + c.toString(16).padStart(6, "0");
function useNet() { useSyncExternalStore((f) => net.subscribe(f), () => net.version); return net; }

function Btn(props: React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: string }) {
  const { variant = "primary", onClick, ...rest } = props;
  return <button {...rest} className={`btn ${variant} ${rest.className || ""}`} onMouseEnter={() => audio.hover()}
    onClick={(e) => { audio.unlock(); audio.click(); onClick?.(e); }} />;
}

function Settings({ onClose }: { onClose: () => void }) {
  const [, force] = useState(0);
  const s = audio.settings;
  const upd = (p: Partial<typeof s>) => { Object.assign(audio.settings, p); audio.save(); force((n) => n + 1); };
  return (
    <div className="modal" onClick={onClose}>
      <div className="card" onClick={(e) => e.stopPropagation()}>
        <h2>Settings</h2>
        <label className="row">Music <input type="range" min={0} max={1} step={0.05} value={s.music} onChange={(e) => upd({ music: +e.target.value })} /></label>
        <label className="row">Sound effects <input type="range" min={0} max={1} step={0.05} value={s.sfx} onChange={(e) => upd({ sfx: +e.target.value })} /></label>
        <label className="row">Mute all <input type="checkbox" checked={s.muted} onChange={(e) => upd({ muted: e.target.checked })} /></label>
        <label className="row">Graphics
          <select value={s.quality} onChange={(e) => upd({ quality: e.target.value as "high" | "low" })}>
            <option value="high">High (shadows)</option><option value="low">Low (faster)</option>
          </select>
        </label>
        <p className="hint">Graphics changes apply the next time you enter a room.</p>
        <Btn onClick={onClose}>Done</Btn>
      </div>
    </div>
  );
}

function Menu({ onSettings }: { onSettings: () => void }) {
  const n = useNet();
  const [name, setName] = useState(n.name || "");
  const [joining, setJoining] = useState(false);
  const [code, setCode] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const go = async (fn: () => Promise<{ ok: boolean; error?: string }>) => {
    if (busy) return; setBusy(true); setErr("");
    net.setName(name.trim().slice(0, 14));
    const r = await fn();
    if (!r.ok) setErr(r.error || "Could not connect");
    setBusy(false);
  };
  return (
    <div className="menu">
      <div className="floaters">{Array.from({ length: 14 }).map((_, i) => <i key={i} style={{ left: `${(i * 37) % 100}%`, animationDelay: `${-i * 1.3}s`, background: hex(COLORS[i % 8]), width: 16 + (i % 4) * 14, height: 16 + (i % 4) * 14, animationDuration: `${9 + (i % 5) * 3}s` }} />)}</div>
      <div className="logo"><span>MINI</span><b>3D ARENA</b></div>
      <div className="panel">
        <input className="name" maxLength={14} placeholder="Your nickname" value={name} onChange={(e) => setName(e.target.value)} />
        <Btn disabled={busy} onClick={() => go(() => net.quick())}>▶ Play</Btn>
        <Btn disabled={busy} variant="alt" onClick={() => go(() => net.create())}>＋ Create Room</Btn>
        {!joining ? <Btn variant="ghost" onClick={() => setJoining(true)}>Join Room</Btn> : (
          <div className="joinrow">
            <input className="name code" maxLength={5} placeholder="CODE" value={code} autoFocus onChange={(e) => setCode(e.target.value.toUpperCase())}
              onKeyDown={(e) => e.key === "Enter" && code.length >= 4 && go(() => net.join(code))} />
            <Btn disabled={busy || code.length < 4} onClick={() => go(() => net.join(code))}>Join</Btn>
          </div>
        )}
        <Btn variant="ghost" onClick={onSettings}>⚙ Settings</Btn>
        <div className="err">{err}</div>
      </div>
      <div className="online"><span className={`dot ${n.status}`} />{n.status === "online" ? `${n.online} online` : n.status === "connecting" ? "Connecting…" : "Server offline, retrying…"}</div>
      <div className="foot">WASD / arrows to move · Space to jump · drag mouse to look · up to {MAX_PLAYERS} players per room</div>
    </div>
  );
}

function Joystick() {
  const base = useRef<HTMLDivElement>(null); const knob = useRef<HTMLDivElement>(null);
  const id = useRef(-1);
  const upd = (cx: number, cy: number) => {
    const r = base.current!.getBoundingClientRect();
    let dx = cx - (r.left + r.width / 2), dy = cy - (r.top + r.height / 2);
    const max = r.width / 2; const l = Math.hypot(dx, dy);
    if (l > max) { dx = (dx / l) * max; dy = (dy / l) * max; }
    knob.current!.style.transform = `translate(${dx}px,${dy}px)`;
    controls.joyX = dx / max; controls.joyY = -dy / max;
  };
  const end = () => { id.current = -1; controls.joyX = controls.joyY = 0; if (knob.current) knob.current.style.transform = ""; };
  return (
    <div ref={base} className="joy" onTouchStart={(e) => { e.stopPropagation(); const t = e.changedTouches[0]; id.current = t.identifier; upd(t.clientX, t.clientY); audio.unlock(); }}
      onTouchMove={(e) => { e.stopPropagation(); for (const t of Array.from(e.changedTouches)) if (t.identifier === id.current) upd(t.clientX, t.clientY); }}
      onTouchEnd={end} onTouchCancel={end}>
      <div ref={knob} className="knob" />
    </div>
  );
}

function Touch() {
  return (
    <div className="touch">
      <Joystick />
      <div className="jump" onTouchStart={(e) => { e.stopPropagation(); controls.jumpTouch = true; }} onTouchEnd={() => { controls.jumpTouch = false; }} onTouchCancel={() => { controls.jumpTouch = false; }}>JUMP</div>
    </div>
  );
}

function fmt(s: number) { const m = Math.floor(s / 60); return `${m}:${String(Math.floor(s % 60)).padStart(2, "0")}`; }

function GameView({ onSettings }: { onSettings: () => void }) {
  const n = useNet();
  const cv = useRef<HTMLCanvasElement>(null);
  const game = useRef<Game | null>(null);
  const [loading, setLoading] = useState(true);
  const [hud, setHud] = useState<Hud>({ st: "lobby", cd: 0, alive: 0, total: 0, meAlive: true });
  const [copied, setCopied] = useState(false);
  const coarse = useMemo(() => matchMedia("(pointer:coarse)").matches, []);
  useEffect(() => {
    const g = new Game(cv.current!); game.current = g;
    g.ready.then(() => setTimeout(() => setLoading(false), 500));
    const iv = setInterval(() => setHud({ ...g.hud }), 100);
    return () => { clearInterval(iv); g.dispose(); game.current = null; };
  }, []);
  const room = n.room;
  if (!room) return null;
  const me = room.players.find((p) => p.id === n.you);
  const isHost = room.hostId === n.you;
  const winners = room.players.filter((p) => room.winners.includes(p.id));
  const iWon = room.winners.includes(n.you);
  const ranking = [...room.players].sort((a, b) => (a.place || 99) - (b.place || 99));
  const left = Math.max(0, MATCH_SECONDS - hud.cd);
  return (
    <div className="gameview">
      <canvas ref={cv} className="cv" />
      <div className="hud-tl">
        <div className="chip code" onClick={() => { navigator.clipboard?.writeText(room.code); setCopied(true); setTimeout(() => setCopied(false), 1200); }}>
          Room <b>{room.code}</b> <small>{copied ? "copied!" : room.isPublic ? "public" : "private · tap to copy"}</small>
        </div>
        <div className="plist">
          {room.players.map((p) => (
            <div key={p.id} className={`pl ${p.alive || room.state === "lobby" || room.state === "ended" ? "" : "out"} ${p.id === n.you ? "me" : ""}`}>
              <i style={{ background: hex(COLORS[p.slot % 8]) }} />
              <span>{p.name}{p.host ? " 👑" : ""}</span>
              <em className={p.connected ? "on" : "off"}>{p.connected ? "●" : "reconnecting"}</em>
            </div>
          ))}
        </div>
      </div>
      <div className="hud-top">
        {room.state === "playing" && <><div className="chip big">⏱ {fmt(left)}</div><div className="chip big">👥 {hud.alive} left</div></>}
        {room.state === "lobby" && <div className="chip big">Lobby · {room.players.length}/{MAX_PLAYERS}</div>}
      </div>
      <div className="hud-tr">
        <div className="chip"><span className={`dot ${n.status}`} /> {n.status === "online" ? `${Math.round(n.rtt)} ms` : n.status}</div>
        <Btn variant="icon" onClick={onSettings}>⚙</Btn>
        <Btn variant="icon" onClick={() => net.leave()}>✕</Btn>
      </div>
      {room.state === "countdown" && <div className="center big-count" key={Math.ceil(hud.cd)}>{Math.max(1, Math.ceil(hud.cd))}</div>}
      {room.state === "playing" && hud.cd < 1.2 && <div className="center go">GO!</div>}
      {room.state === "playing" && !hud.meAlive && me && <div className="banner">You fell! Spectating… {hud.alive} still in</div>}
      {room.state === "lobby" && (
        <div className="lobbybar">
          <div>Run around while you wait! Share code <b>{room.code}</b> with friends.</div>
          {isHost ? <Btn onClick={() => net.start()}>Start match{room.players.length < 2 ? " (solo)" : ""}</Btn> : <div className="wait">Waiting for the host to start…</div>}
        </div>
      )}
      {room.state === "ended" && (
        <div className="modal win"><div className="card">
          <div className="trophy">🏆</div>
          <h2>{winners.length === 0 ? "Everyone fell!" : room.timedOut && winners.length > 1 ? "Draw!" : iWon ? "You win!" : `${winners[0]?.name} wins!`}</h2>
          <div className="rank">
            {ranking.map((p, i) => <div key={p.id} className={p.id === n.you ? "me" : ""}><span>#{p.place || i + 1}</span><i style={{ background: hex(COLORS[p.slot % 8]) }} />{p.name}</div>)}
          </div>
          <div className="btns"><Btn onClick={() => net.start()}>Play Again</Btn><Btn variant="ghost" onClick={() => net.leave()}>Leave</Btn></div>
        </div></div>
      )}
      {n.status !== "online" && (
        <div className="modal"><div className="card"><div className="spin" /><h2>Connection lost</h2><p>Reconnecting… you keep your spot for 15 seconds.</p><Btn variant="ghost" onClick={() => net.leave()}>Leave room</Btn></div></div>
      )}
      {coarse && !loading && <Touch />}
      {!coarse && !loading && room.state !== "ended" && <div className="keys">WASD move · Space jump · mouse look (click to capture, Esc to release)</div>}
      {loading && <Loading text="Building the arena…" />}
    </div>
  );
}

function Loading({ text }: { text: string }) {
  return <div className="loading"><div className="logo small"><span>MINI</span><b>3D ARENA</b></div><div className="bar"><i /></div><p>{text}</p></div>;
}

export function App() {
  const n = useNet();
  const [booting, setBooting] = useState(true);
  const [settings, setSettings] = useState(false);
  useEffect(() => { const t = setTimeout(() => setBooting(false), 1400); return () => clearTimeout(t); }, []);
  useEffect(() => { controls.enabled = !settings; }, [settings]);
  return (
    <>
      {n.room ? <GameView onSettings={() => setSettings(true)} /> : <Menu onSettings={() => setSettings(true)} />}
      {settings && <Settings onClose={() => setSettings(false)} />}
      {booting && <Loading text="Loading…" />}
    </>
  );
}
