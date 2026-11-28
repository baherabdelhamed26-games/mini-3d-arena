// Fully synthesized audio (WebAudio): no asset downloads, so it stays light.
type Settings = { music: number; sfx: number; muted: boolean; quality: "high" | "low" };
const KEY = "m3a_settings";
const defaults: Settings = { music: 0.5, sfx: 0.8, muted: false, quality: matchMedia("(pointer:coarse)").matches ? "low" : "high" };

class AudioMgr {
  settings: Settings = { ...defaults, ...JSON.parse(localStorage.getItem(KEY) || "{}") };
  ctx: AudioContext | null = null;
  master!: GainNode; musicG!: GainNode; sfxG!: GainNode;
  private timer = 0; private step = 0; private nextT = 0; private playing = false;

  private ensure() {
    if (!this.ctx) {
      this.ctx = new (window.AudioContext || (window as any).webkitAudioContext)();
      this.master = this.ctx.createGain(); this.musicG = this.ctx.createGain(); this.sfxG = this.ctx.createGain();
      this.musicG.connect(this.master); this.sfxG.connect(this.master); this.master.connect(this.ctx.destination);
      this.apply();
    }
    if (this.ctx.state === "suspended") void this.ctx.resume();
    return this.ctx;
  }
  save() { localStorage.setItem(KEY, JSON.stringify(this.settings)); this.apply(); }
  private apply() {
    if (!this.ctx) return;
    this.master.gain.value = this.settings.muted ? 0 : 1;
    this.musicG.gain.value = this.settings.music * 0.35;
    this.sfxG.gain.value = this.settings.sfx;
  }
  unlock() { this.ensure(); this.startMusic(); }

  private tone(type: OscillatorType, f0: number, f1: number, dur: number, vol: number, when = 0, dest?: GainNode) {
    const c = this.ensure(); const t = c.currentTime + when;
    const o = c.createOscillator(); const g = c.createGain();
    o.type = type; o.frequency.setValueAtTime(f0, t);
    if (f1 !== f0) o.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t + dur);
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(vol, t + 0.01); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g); g.connect(dest || this.sfxG); o.start(t); o.stop(t + dur + 0.05);
  }
  click() { this.tone("triangle", 660, 990, 0.08, 0.3); }
  hover() { this.tone("sine", 880, 880, 0.04, 0.08); }
  jump() { this.tone("square", 260, 620, 0.16, 0.18); }
  land() { this.tone("sine", 140, 70, 0.1, 0.25); }
  fall() { this.tone("sawtooth", 700, 70, 0.9, 0.2); }
  beep(high = false) { this.tone("square", high ? 880 : 440, high ? 880 : 440, high ? 0.5 : 0.18, 0.2); }
  victory() { [523, 659, 784, 1047, 1319].forEach((f, i) => this.tone("triangle", f, f, 0.35, 0.3, i * 0.14)); }
  lose() { [392, 330, 262].forEach((f, i) => this.tone("triangle", f, f * 0.98, 0.35, 0.25, i * 0.2)); }

  startMusic() {
    if (this.playing) return;
    const c = this.ensure(); this.playing = true; this.nextT = c.currentTime + 0.1; this.step = 0;
    const bass = [55, 55, 82.4, 55, 65.4, 65.4, 98, 65.4];
    const arp = [220, 330, 392, 330, 262, 392, 523, 392, 247, 330, 440, 330, 196, 294, 392, 294];
    const spb = 60 / 126 / 4;
    const sched = () => {
      while (this.nextT < c.currentTime + 0.3) {
        const s = this.step; const t = this.nextT - c.currentTime;
        const bar = Math.floor(s / 16) % 4;
        if (s % 2 === 0) this.tone("triangle", bass[(Math.floor(s / 2) + bar * 2) % 8] * (bar === 3 ? 1.12 : 1), bass[(Math.floor(s / 2) + bar * 2) % 8], spb * 1.8, 0.5, t, this.musicG);
        const a = arp[(s + bar * 4) % 16] * (bar % 2 ? 1.2 : 1);
        this.tone("square", a, a, spb * 0.9, 0.12, t, this.musicG);
        if (s % 4 === 0) this.tone("sine", 150, 40, 0.12, 0.7, t, this.musicG);
        if (s % 4 === 2) this.tone("sawtooth", 9000, 9000, 0.03, 0.05, t, this.musicG);
        this.step++; this.nextT += spb;
      }
    };
    this.timer = window.setInterval(sched, 100);
  }
}
export const audio = new AudioMgr();
