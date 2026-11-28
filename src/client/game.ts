import * as THREE from "three";
import {
  BOXES, DT, TILE_COUNT, SWEEP_LEN, boxPos, newState, stepPlayer, sweeperAngle, SPAWNS, type PState,
} from "../shared/world";
import { COLORS, type Snap, type SnapRow, type RoomState } from "../shared/protocol";
import { net } from "./net";
import { audio } from "./audio";
import { controls, axis, jumpHeld } from "./controls";

interface Avatar {
  id: string; slot: number; name: string;
  group: THREE.Group; body: THREE.Group; legL: THREE.Group; legR: THREE.Group; armL: THREE.Group; armR: THREE.Group;
  label: THREE.Sprite; buf: { rt: number; x: number; y: number; z: number; yaw: number; anim: number }[];
  yaw: number; anim: number; phase: number;
  x: number; y: number; z: number;
}

export interface Hud { st: RoomState; cd: number; alive: number; total: number; meAlive: boolean }

function makeLabel(text: string, color: number): THREE.Sprite {
  const c = document.createElement("canvas"); c.width = 320; c.height = 80;
  const g = c.getContext("2d")!;
  g.fillStyle = "rgba(10,12,40,0.72)";
  g.beginPath(); g.roundRect(6, 8, 308, 64, 28); g.fill();
  g.lineWidth = 5; g.strokeStyle = "#" + color.toString(16).padStart(6, "0"); g.stroke();
  g.fillStyle = "#fff"; g.font = "700 38px Baloo 2, Arial, sans-serif"; g.textAlign = "center"; g.textBaseline = "middle";
  g.fillText(text, 160, 42, 290);
  const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false }));
  s.scale.set(2.4, 0.6, 1);
  return s;
}

function mat(color: number, extra: Partial<THREE.MeshStandardMaterialParameters> = {}) {
  return new THREE.MeshStandardMaterial({ color, roughness: 0.65, metalness: 0.05, flatShading: true, ...extra });
}

export class Game {
  renderer: THREE.WebGLRenderer;
  scene = new THREE.Scene();
  camera: THREE.PerspectiveCamera;
  sun: THREE.DirectionalLight;
  avatars = new Map<string, Avatar>();
  tileMeshes: THREE.Mesh[] = [];
  tileFall = new Float32Array(TILE_COUNT);
  tileVel = new Float32Array(TILE_COUNT);
  boxMeshes: THREE.Object3D[] = [];
  sweeper!: THREE.Mesh;
  clouds: THREE.Mesh[] = [];
  tiles = new Uint8Array(TILE_COUNT);
  hud: Hud = { st: "lobby", cd: 0, alive: 0, total: 0, meAlive: true };
  raf = 0; last = performance.now(); acc = 0; seq = 0;
  me: PState = newState(SPAWNS[0]); prev: PState = { ...this.me };
  meInit = false; meAlive = true;
  pending: { seq: number; mx: number; mz: number; j: boolean }[] = [];
  vis = new THREE.Vector3();
  serverT = 0; recvAt = 0;
  camPos = new THREE.Vector3(); camTarget = new THREE.Vector3(); camInit = false;
  lastState: RoomState = "lobby"; lastBeep = -1;
  disposers: (() => void)[] = [];
  elapsed = 0;
  ready: Promise<void>;

  constructor(private canvas: HTMLCanvasElement) {
    const low = audio.settings.quality === "low";
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: !low, powerPreference: "high-performance" });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, low ? 1.25 : 2));
    this.renderer.shadowMap.enabled = !low;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.camera = new THREE.PerspectiveCamera(60, 1, 0.1, 400);
    this.sun = new THREE.DirectionalLight(0xfff1dd, 2.4);
    this.buildWorld(low);
    this.bindInput();
    this.resize();
    const onResize = () => this.resize();
    window.addEventListener("resize", onResize);
    this.disposers.push(() => window.removeEventListener("resize", onResize));
    net.onSnap = (s) => this.onSnap(s);
    net.onEvent = (e) => this.onEvent(e);
    this.ready = new Promise((r) => requestAnimationFrame(() => { this.renderer.render(this.scene, this.camera); r(); }));
    this.loop = this.loop.bind(this);
    this.raf = requestAnimationFrame(this.loop);
  }

  resize() {
    const w = this.canvas.clientWidth || window.innerWidth, h = this.canvas.clientHeight || window.innerHeight;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.fov = w / h < 1 ? 78 : 60;
    this.camera.updateProjectionMatrix();
  }

  // ---------------------------------------------------------------- world
  buildWorld(low: boolean) {
    const sc = this.scene;
    sc.fog = new THREE.Fog(0x3a2a8a, 70, 220);
    // sky dome with vertex-based gradient shader
    const sky = new THREE.Mesh(
      new THREE.SphereGeometry(300, 24, 16),
      new THREE.ShaderMaterial({
        side: THREE.BackSide, depthWrite: false, fog: false,
        vertexShader: "varying vec3 vP; void main(){ vP = position; gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.0);}",
        fragmentShader: "varying vec3 vP; void main(){ float h = normalize(vP).y; vec3 low = vec3(1.0,0.55,0.75); vec3 mid = vec3(0.55,0.35,0.95); vec3 top = vec3(0.1,0.12,0.45); vec3 c = h<0.0 ? mix(low, vec3(0.2,0.1,0.5), clamp(-h*2.0,0.0,1.0)) : (h<0.35 ? mix(low, mid, h/0.35) : mix(mid, top, clamp((h-0.35)/0.65,0.0,1.0))); gl_FragColor = vec4(c,1.0);}",
      }),
    );
    sc.add(sky);
    // stars
    const sp: number[] = [];
    for (let i = 0; i < (low ? 150 : 400); i++) {
      const v = new THREE.Vector3().randomDirection().multiplyScalar(280); if (v.y < 20) v.y = 20 + Math.random() * 200;
      sp.push(v.x, v.y, v.z);
    }
    const sg = new THREE.BufferGeometry(); sg.setAttribute("position", new THREE.Float32BufferAttribute(sp, 3));
    sc.add(new THREE.Points(sg, new THREE.PointsMaterial({ color: 0xffffff, size: 1.6, sizeAttenuation: false, fog: false })));

    sc.add(new THREE.HemisphereLight(0xcdb8ff, 0x2a1a6a, 1.15));
    this.sun.position.set(30, 55, 20);
    this.sun.castShadow = !low;
    this.sun.shadow.mapSize.set(low ? 512 : 2048, low ? 512 : 2048);
    const sh = this.sun.shadow.camera; sh.left = -55; sh.right = 55; sh.top = 55; sh.bottom = -55; sh.near = 5; sh.far = 160;
    this.sun.shadow.bias = -0.0006;
    sc.add(this.sun);

    // arena boxes
    for (const b of BOXES) {
      const g = new THREE.Group();
      const m = new THREE.Mesh(new THREE.BoxGeometry(b.sx, b.sy, b.sz), mat(b.color));
      m.castShadow = true; m.receiveShadow = true;
      g.add(m);
      if (b.kind === "tile") {
        const inset = new THREE.Mesh(new THREE.BoxGeometry(b.sx - 0.7, 0.06, b.sz - 0.7), mat(b.fragile ? 0xffe0b0 : 0x9fb6ff, { flatShading: false }));
        inset.position.y = b.sy / 2 + 0.005; inset.receiveShadow = true; g.add(inset);
        this.tileMeshes[b.id] = m;
      } else if (b.kind === "moving") {
        const arrow = new THREE.Mesh(new THREE.BoxGeometry(b.sx - 0.8, 0.06, b.sz - 0.8), mat(0xfff4a8, { flatShading: false }));
        arrow.position.y = b.sy / 2 + 0.005; g.add(arrow);
      } else if (b.kind === "ring" || (b.kind === "step" && b.sx > 5)) {
        const gem = new THREE.Mesh(new THREE.OctahedronGeometry(0.6), mat(0xffffff, { emissive: b.color, emissiveIntensity: 0.6 }));
        gem.position.set(b.sx / 2 - 1, b.sy / 2 + 1.1, b.sz / 2 - 1); gem.castShadow = true; g.add(gem);
      }
      g.position.set(b.x, b.y, b.z);
      sc.add(g);
      this.boxMeshes[b.id] = g;
    }
    // hub + sweeper
    const hub = new THREE.Mesh(new THREE.CylinderGeometry(1.1, 1.3, 1.4, 12), mat(0xff3d6e));
    hub.position.set(0, 0.7, 0); hub.castShadow = true; sc.add(hub);
    this.sweeper = new THREE.Mesh(new THREE.BoxGeometry(SWEEP_LEN * 2, 1.0, 0.6), mat(0xff3d6e, { emissive: 0xff1a55, emissiveIntensity: 0.25 }));
    this.sweeper.position.y = 0.55; this.sweeper.castShadow = true; sc.add(this.sweeper);
    for (const s of [-1, 1]) {
      const cap = new THREE.Mesh(new THREE.SphereGeometry(0.7, 10, 8), mat(0xffd23f));
      cap.position.x = s * (SWEEP_LEN - 0.3); this.sweeper.add(cap);
    }

    // decor: clouds, floating rocks, crystals
    const cm = new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0xffc6e8, emissiveIntensity: 0.35, flatShading: true, transparent: true, opacity: 0.92 });
    for (let i = 0; i < (low ? 8 : 16); i++) {
      const c = new THREE.Mesh(new THREE.IcosahedronGeometry(4 + Math.random() * 4, 0), cm);
      const a = Math.random() * Math.PI * 2, r = 80 + Math.random() * 90;
      c.position.set(Math.cos(a) * r, -25 + Math.random() * 70, Math.sin(a) * r);
      c.scale.set(1.8, 0.7, 1.2); this.clouds.push(c); sc.add(c);
    }
    const rockM = [mat(0x6a55c9), mat(0x4d3aa8), mat(0x8a6bff)];
    for (let i = 0; i < (low ? 8 : 18); i++) {
      const a = (i / 18) * Math.PI * 2 + Math.random(), r = 60 + Math.random() * 60;
      const g = new THREE.Group();
      const top = new THREE.Mesh(new THREE.CylinderGeometry(5, 4.5, 1.5, 7), mat([0x5cff8a, 0x39e0c0, 0xff9f43][i % 3]));
      const rock = new THREE.Mesh(new THREE.ConeGeometry(4.5, 9, 7), rockM[i % 3]); rock.rotation.x = Math.PI; rock.position.y = -5.2;
      g.add(top, rock);
      const tree = new THREE.Mesh(new THREE.ConeGeometry(1.4, 3.5, 6), mat(0x2dd47a)); tree.position.set(1, 2.4, 0.5); g.add(tree);
      g.position.set(Math.cos(a) * r, -6 + Math.random() * 26, Math.sin(a) * r);
      g.scale.setScalar(0.8 + Math.random() * 1.2);
      this.clouds.push(g as unknown as THREE.Mesh); sc.add(g);
    }
    // void glow
    const glow = new THREE.Mesh(new THREE.CircleGeometry(160, 32), new THREE.MeshBasicMaterial({ color: 0xff3d9a, transparent: true, opacity: 0.22, fog: false }));
    glow.rotation.x = -Math.PI / 2; glow.position.y = -28; sc.add(glow);
  }

  // ------------------------------------------------------------ characters
  makeAvatar(id: string, slot: number, name: string): Avatar {
    const color = COLORS[slot % COLORS.length];
    const group = new THREE.Group();
    const body = new THREE.Group(); group.add(body);
    const skin = mat(color);
    const dark = mat(0x1b1840);
    const torso = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.5, 0.8, 8), skin); torso.position.y = 0.85; torso.castShadow = true; body.add(torso);
    const belly = new THREE.Mesh(new THREE.BoxGeometry(0.62, 0.22, 0.6), mat(0xffffff)); belly.position.y = 0.62; body.add(belly);
    const head = new THREE.Mesh(new THREE.IcosahedronGeometry(0.46, 1), mat(0xffe2c4)); head.position.y = 1.5; head.castShadow = true; body.add(head);
    for (const s of [-1, 1]) {
      const eye = new THREE.Mesh(new THREE.SphereGeometry(0.075, 6, 6), dark); eye.position.set(s * 0.17, 1.55, 0.4); body.add(eye);
      const hl = new THREE.Mesh(new THREE.SphereGeometry(0.025, 4, 4), mat(0xffffff, { emissive: 0xffffff })); hl.position.set(s * 0.17 + 0.02, 1.58, 0.46); body.add(hl);
    }
    const mouth = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.04, 0.04), dark); mouth.position.set(0, 1.4, 0.44); body.add(mouth);
    const limb = (x: number, y: number, w: number, h: number, c: THREE.Material) => {
      const g = new THREE.Group(); g.position.set(x, y, 0);
      const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, w), c); m.position.y = -h / 2 + 0.05; m.castShadow = true; g.add(m); body.add(g); return g;
    };
    const legL = limb(-0.2, 0.55, 0.22, 0.55, dark), legR = limb(0.2, 0.55, 0.22, 0.55, dark);
    const armL = limb(-0.58, 1.15, 0.2, 0.55, skin), armR = limb(0.58, 1.15, 0.2, 0.55, skin);
    // accessory is unique per slot
    const acc = [
      () => { const m = new THREE.Mesh(new THREE.SphereGeometry(0.5, 8, 6, 0, Math.PI * 2, 0, Math.PI / 2), mat(0xffffff)); m.position.y = 1.62; return [m]; },
      () => { const m = new THREE.Mesh(new THREE.ConeGeometry(0.34, 0.7, 7), mat(0xffd23f)); m.position.y = 2.15; return [m]; },
      () => { const a = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 0.5, 5), dark); a.position.y = 2.15; const b = new THREE.Mesh(new THREE.SphereGeometry(0.12, 8, 6), mat(0xff3d6e, { emissive: 0xff3d6e })); b.position.y = 2.45; return [a, b]; },
      () => [-1, 1].map((s) => { const m = new THREE.Mesh(new THREE.ConeGeometry(0.16, 0.5, 5), skin); m.position.set(s * 0.32, 2.0, 0); m.rotation.z = -s * 0.3; return m; }),
      () => [-1, 1].map((s) => { const m = new THREE.Mesh(new THREE.ConeGeometry(0.1, 0.4, 5), mat(0xfff3d6)); m.position.set(s * 0.3, 1.95, 0); m.rotation.z = -s * 0.5; return m; }),
      () => { const a = new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.5, 0.6), dark); a.position.y = 2.05; const b = new THREE.Mesh(new THREE.CylinderGeometry(0.55, 0.55, 0.06, 8), dark); b.position.y = 1.85; return [a, b]; },
      () => { const m = new THREE.Mesh(new THREE.CylinderGeometry(0.4, 0.3, 0.3, 5), mat(0xffd23f, { emissive: 0xaa7a00 })); m.position.y = 1.95; return [m]; },
      () => [-1, 1].map((s) => { const m = new THREE.Mesh(new THREE.SphereGeometry(0.1, 6, 6), mat(0xff7ad9)); m.position.set(s * 0.33, 1.42, 0.3); return m; }),
    ][slot % 8]();
    acc.forEach((m) => { m.castShadow = true; body.add(m); });
    const label = makeLabel(name, color); label.position.y = 2.9; group.add(label);
    this.scene.add(group);
    return { id, slot, name, group, body, legL, legR, armL, armR, label, buf: [], yaw: 0, anim: 0, phase: Math.random() * 6, x: 0, y: 0, z: 0 };
  }

  pose(a: Avatar, dt: number, speed: number) {
    a.phase += dt * (a.anim === 1 ? 13 : 6);
    const s = Math.sin(a.phase);
    const lerp = (v: number, t: number) => v + (t - v) * Math.min(1, dt * 18);
    let ll = 0, lr = 0, al = 0, ar = 0, bob = 0, lean = 0, az = 0;
    if (a.anim === 1) { ll = s * 0.9; lr = -s * 0.9; al = -s * 0.9; ar = s * 0.9; bob = Math.abs(s) * 0.09; lean = 0.2; }
    else if (a.anim === 2) { ll = 0.5; lr = -0.3; al = -2.6; ar = -2.6; az = 0.4; lean = -0.1; }
    else if (a.anim === 3) { const f = Math.sin(a.phase * 3); ll = f * 0.7; lr = -f * 0.7; al = -2.4 + f * 0.5; ar = -2.4 - f * 0.5; az = 0.6; lean = 0.15; }
    else { bob = s * 0.02; al = s * 0.05; ar = -s * 0.05; }
    a.legL.rotation.x = lerp(a.legL.rotation.x, ll); a.legR.rotation.x = lerp(a.legR.rotation.x, lr);
    a.armL.rotation.x = lerp(a.armL.rotation.x, al); a.armR.rotation.x = lerp(a.armR.rotation.x, ar);
    a.armL.rotation.z = lerp(a.armL.rotation.z, az); a.armR.rotation.z = lerp(a.armR.rotation.z, -az);
    a.body.position.y = lerp(a.body.position.y, bob); a.body.rotation.x = lerp(a.body.rotation.x, lean);
    void speed;
  }

  // ---------------------------------------------------------------- network
  clock() { return this.serverT + (performance.now() - this.recvAt) / 1000 + Math.min(0.3, net.rtt / 1000); }

  onSnap(s: Snap) {
    const now = performance.now();
    this.serverT = s.t; this.recvAt = now;
    this.tiles = Uint8Array.from(s.tiles, (c) => Number(c));
    const prevState = this.lastState;
    this.lastState = s.st;
    if (s.st === "countdown") {
      const n = Math.ceil(s.cd);
      if (n !== this.lastBeep && n > 0) { this.lastBeep = n; audio.beep(false); }
    } else this.lastBeep = -1;
    if (prevState === "countdown" && s.st === "playing") audio.beep(true);
    let alive = 0;
    const seen = new Set<string>();
    for (const r of s.p) {
      seen.add(r[0]);
      if (r[6]) alive++;
      if (r[0] === net.you) this.reconcile(r, s);
      else this.pushRemote(r, now);
    }
    for (const [id, a] of this.avatars) if (!seen.has(id)) { this.scene.remove(a.group); this.avatars.delete(id); }
    this.hud = { st: s.st, cd: s.cd, alive, total: s.p.length, meAlive: this.meAlive };
  }

  slotOf(id: string): { slot: number; name: string } {
    const p = net.room?.players.find((x) => x.id === id);
    return { slot: p?.slot ?? 0, name: p?.name ?? "..." };
  }

  pushRemote(r: SnapRow, now: number) {
    let a = this.avatars.get(r[0]);
    if (!a) { const i = this.slotOf(r[0]); a = this.makeAvatar(r[0], i.slot, i.name); this.avatars.set(r[0], a); a.x = r[1]; a.y = r[2]; a.z = r[3]; }
    a.buf.push({ rt: now, x: r[1], y: r[2], z: r[3], yaw: r[4], anim: r[5] });
    if (a.buf.length > 12) a.buf.shift();
  }

  reconcile(r: SnapRow, s: Snap) {
    const serverAlive = !!r[6];
    const wasAlive = this.meAlive;
    this.meAlive = serverAlive || s.st === "lobby" || s.st === "ended";
    if (wasAlive && !this.meAlive) { audio.fall(); audio.lose(); }
    const st: PState = { x: r[1], y: r[2], z: r[3], vx: r[7], vy: r[8], vz: r[9], kx: r[10], kz: r[11], g: !!r[12], pid: r[13] };
    const ack = r[14];
    this.pending = this.pending.filter((p) => p.seq > ack);
    if (!this.meAlive) { this.meInit = true; if (r[2] > -40) this.me = st; return; }
    if (s.st !== "countdown") {
      let t = this.clock() - this.pending.length * DT;
      for (const p of this.pending) { stepPlayer(st, p, t, this.tiles); t += DT; }
    } else this.pending.length = 0;
    if (!this.meInit) { this.me = st; this.prev = { ...st }; this.meInit = true; return; }
    const dx = st.x - this.me.x, dy = st.y - this.me.y, dz = st.z - this.me.z;
    const d = Math.hypot(dx, dy, dz);
    if (d > 3.5) { this.vis.set(0, 0, 0); this.me = st; this.prev = { ...st }; }
    else { this.vis.x -= dx; this.vis.y -= dy; this.vis.z -= dz; this.me = st; }
  }

  onEvent(e: any) {
    if (e.type === "elim" && e.id !== net.you) audio.fall();
    if (e.type === "winner") { if (e.ids.includes(net.you)) audio.victory(); }
  }

  // ----------------------------------------------------------------- input
  bindInput() {
    const kd = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.tagName === "INPUT") return;
      if (["Space", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(e.code)) e.preventDefault();
      controls.keys.add(e.code);
    };
    const ku = (e: KeyboardEvent) => controls.keys.delete(e.code);
    const blur = () => { controls.keys.clear(); controls.jumpTouch = false; };
    window.addEventListener("keydown", kd); window.addEventListener("keyup", ku); window.addEventListener("blur", blur);
    const cv = this.canvas;
    const md = () => { audio.unlock(); if (!matchMedia("(pointer:coarse)").matches && document.pointerLockElement !== cv) cv.requestPointerLock?.(); };
    const mm = (e: MouseEvent) => {
      if (document.pointerLockElement === cv || (e.buttons & 1)) {
        controls.yaw -= e.movementX * 0.0045;
        controls.pitch = Math.min(1.35, Math.max(0.08, controls.pitch + e.movementY * 0.0035));
      }
    };
    cv.addEventListener("mousedown", md); window.addEventListener("mousemove", mm);
    let tid = -1, lx = 0, ly = 0;
    const ts = (e: TouchEvent) => {
      audio.unlock();
      for (const t of Array.from(e.changedTouches)) if (tid < 0 && t.clientX > window.innerWidth * 0.35) { tid = t.identifier; lx = t.clientX; ly = t.clientY; }
    };
    const tm = (e: TouchEvent) => {
      for (const t of Array.from(e.changedTouches)) if (t.identifier === tid) {
        controls.yaw -= (t.clientX - lx) * 0.006;
        controls.pitch = Math.min(1.35, Math.max(0.08, controls.pitch + (t.clientY - ly) * 0.004));
        lx = t.clientX; ly = t.clientY; e.preventDefault();
      }
    };
    const te = (e: TouchEvent) => { for (const t of Array.from(e.changedTouches)) if (t.identifier === tid) tid = -1; };
    cv.addEventListener("touchstart", ts, { passive: true }); cv.addEventListener("touchmove", tm, { passive: false });
    cv.addEventListener("touchend", te); cv.addEventListener("touchcancel", te);
    this.disposers.push(() => {
      window.removeEventListener("keydown", kd); window.removeEventListener("keyup", ku); window.removeEventListener("blur", blur);
      cv.removeEventListener("mousedown", md); window.removeEventListener("mousemove", mm);
      cv.removeEventListener("touchstart", ts); cv.removeEventListener("touchmove", tm); cv.removeEventListener("touchend", te); cv.removeEventListener("touchcancel", te);
    });
  }

  // ------------------------------------------------------------------ loop
  loop() {
    this.raf = requestAnimationFrame(this.loop);
    const now = performance.now();
    const dt = Math.min(0.1, (now - this.last) / 1000); this.last = now;
    this.elapsed += dt;
    const st = this.lastState;
    const canMove = this.meInit && this.meAlive && (st === "lobby" || st === "playing" || st === "ended") && net.status === "online";
    this.acc += dt;
    let steps = 0;
    while (this.acc >= DT && steps < 5) {
      this.acc -= DT; steps++;
      if (!canMove) { this.prev = { ...this.me }; continue; }
      this.prev = { ...this.me };
      const a = axis();
      const sn = Math.sin(controls.yaw), cs = Math.cos(controls.yaw);
      const mx = -sn * a.y + cs * a.x, mz = -cs * a.y - sn * a.x;
      const inp = { seq: ++this.seq, mx, mz, j: jumpHeld() && controls.enabled };
      if (!controls.enabled) { inp.mx = 0; inp.mz = 0; }
      net.sendInput(inp);
      this.pending.push(inp); if (this.pending.length > 90) this.pending.shift();
      const wasG = this.me.g, vyBefore = this.me.vy;
      stepPlayer(this.me, inp, this.clock(), this.tiles);
      if (wasG && !this.me.g && this.me.vy > 5) audio.jump();
      if (!wasG && this.me.g && vyBefore < -9) audio.land();
    }
    if (steps >= 5) this.acc = 0;
    this.render(dt);
  }

  render(dt: number) {
    const t = this.clock();
    // moving platforms + sweeper
    for (const b of BOXES) if (b.mv) { const p = boxPos(b, t); this.boxMeshes[b.id].position.set(p.x, p.y, p.z); }
    this.sweeper.rotation.y = -sweeperAngle(t);
    // tiles
    for (let i = 0; i < TILE_COUNT; i++) {
      const g = this.boxMeshes[i]; const s = this.tiles[i];
      const m = this.tileMeshes[i].material as THREE.MeshStandardMaterial;
      if (s === 0) { this.tileFall[i] = 0; this.tileVel[i] = 0; g.visible = true; g.rotation.set(0, 0, 0); g.position.set(BOXES[i].x, BOXES[i].y, BOXES[i].z); m.emissive.setHex(0); }
      else if (s === 1) { g.position.set(BOXES[i].x + Math.sin(this.elapsed * 70 + i) * 0.06, BOXES[i].y, BOXES[i].z + Math.cos(this.elapsed * 63 + i) * 0.06); m.emissive.setHex(0xff2200); m.emissiveIntensity = 0.45 + 0.4 * Math.sin(this.elapsed * 20); }
      else {
        this.tileVel[i] += 30 * dt; this.tileFall[i] -= this.tileVel[i] * dt;
        g.position.set(BOXES[i].x, BOXES[i].y + this.tileFall[i], BOXES[i].z);
        g.rotation.x += dt * 1.2; g.rotation.z += dt * 0.8; m.emissive.setHex(0); g.visible = this.tileFall[i] > -40;
      }
    }
    for (const c of this.clouds) { c.rotation.y += dt * 0.05; c.position.y += Math.sin(this.elapsed * 0.5 + c.position.x) * dt * 0.3; }

    // local avatar
    let me = this.avatars.get(net.you);
    if (net.you && this.meInit && !me) { const i = this.slotOf(net.you); me = this.makeAvatar(net.you, i.slot, i.name); this.avatars.set(net.you, me); }
    const alpha = this.acc / DT;
    let focus: THREE.Vector3 | null = null;
    if (me && this.meInit) {
      const p = this.me, q = this.prev;
      this.vis.multiplyScalar(Math.exp(-dt * 9));
      me.x = q.x + (p.x - q.x) * alpha + this.vis.x; me.y = q.y + (p.y - q.y) * alpha + this.vis.y; me.z = q.z + (p.z - q.z) * alpha + this.vis.z;
      const sp = Math.hypot(p.vx + p.kx, p.vz + p.kz);
      me.anim = p.g ? (sp > 0.8 ? 1 : 0) : p.vy > 0 ? 2 : 3;
      if (sp > 0.8) me.yaw = Math.atan2(p.vx + p.kx * 0.2, p.vz + p.kz * 0.2);
      me.group.visible = this.meAlive || me.y > -40;
      if (this.meAlive || me.y > -40) focus = new THREE.Vector3(me.x, Math.max(me.y, -10), me.z);
    }
    // remote avatars (interpolated ~110ms behind)
    const rt = performance.now() - 110;
    let spectate: Avatar | null = null;
    for (const a of this.avatars.values()) {
      if (a.id === net.you) continue;
      const b = a.buf;
      if (b.length) {
        let i = b.length - 1; while (i > 0 && b[i - 1].rt > rt) i--;
        const n = b[i], p = i > 0 ? b[i - 1] : b[i];
        const f = n.rt > p.rt ? Math.min(1, Math.max(0, (rt - p.rt) / (n.rt - p.rt))) : 1;
        const tx = p.x + (n.x - p.x) * f, ty = p.y + (n.y - p.y) * f, tz = p.z + (n.z - p.z) * f;
        const far = Math.hypot(tx - a.x, tz - a.z) > 6;
        a.x = far ? tx : a.x + (tx - a.x) * Math.min(1, dt * 25); a.y = ty; a.z = far ? tz : a.z + (tz - a.z) * Math.min(1, dt * 25);
        let dy = n.yaw - a.yaw; while (dy > Math.PI) dy -= Math.PI * 2; while (dy < -Math.PI) dy += Math.PI * 2;
        a.yaw += dy * Math.min(1, dt * 12); a.anim = n.anim;
        a.group.visible = ty > -40;
        if (a.group.visible && !spectate) spectate = a;
      }
    }
    if (!focus && spectate) focus = new THREE.Vector3(spectate.x, spectate.y, spectate.z);
    if (!focus) focus = new THREE.Vector3(0, 0, 0);
    for (const [id, a] of [...this.avatars]) {
      const info = net.room?.players.find((x) => x.id === id);
      if (info && (info.slot !== a.slot || info.name !== a.name)) {
        this.scene.remove(a.group);
        const n = this.makeAvatar(id, info.slot, info.name); n.buf = a.buf; n.x = a.x; n.y = a.y; n.z = a.z; n.yaw = a.yaw;
        this.avatars.set(id, n);
        continue;
      }
      a.group.position.set(a.x, a.y, a.z);
      a.group.rotation.y = a.yaw;
      a.label.position.y = 2.9; // sprite is child of rotating group; scale only, sprites face camera
      this.pose(a, dt, 0);
    }
    // camera
    const d = 9.5, cp = Math.cos(controls.pitch), sp = Math.sin(controls.pitch);
    const tgt = focus.clone().add(new THREE.Vector3(0, 1.4, 0));
    if (!this.camInit) { this.camTarget.copy(tgt); this.camInit = true; }
    this.camTarget.lerp(tgt, 1 - Math.exp(-dt * 10));
    const want = new THREE.Vector3(this.camTarget.x + Math.sin(controls.yaw) * cp * d, this.camTarget.y + sp * d, this.camTarget.z + Math.cos(controls.yaw) * cp * d);
    this.camPos.copy(want);
    this.camera.position.copy(this.camPos);
    this.camera.lookAt(this.camTarget);
    this.sun.target.position.copy(new THREE.Vector3(0, 0, 0)); this.sun.target.updateMatrixWorld();
    this.renderer.render(this.scene, this.camera);
  }

  dispose() {
    cancelAnimationFrame(this.raf);
    this.disposers.forEach((f) => f());
    net.onSnap = null; net.onEvent = null;
    this.scene.traverse((o) => {
      const m = o as THREE.Mesh;
      m.geometry?.dispose?.();
      const mt = m.material as THREE.Material | THREE.Material[] | undefined;
      if (Array.isArray(mt)) mt.forEach((x) => x.dispose()); else mt?.dispose?.();
    });
    this.renderer.dispose();
  }
}
