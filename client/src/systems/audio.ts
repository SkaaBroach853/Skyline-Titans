// Fully synthesized audio (WebAudio): ability sounds, impacts, explosions,
// UI, a city ambience bed and a looping heroic music track. No audio files.
import { getSettings, subscribeSettings } from "./settings";

type Wave = OscillatorType;

class AudioSystem {
  ctx: AudioContext | null = null;
  private master!: GainNode;
  private sfx!: GainNode;
  private music!: GainNode;
  private ambience!: GainNode;
  private noiseBuf!: AudioBuffer;
  private comp!: DynamicsCompressorNode;
  private musicTimer = 0;
  private musicStep = 0;
  private musicOn = false;
  private musicIntensity = 0;
  private lastPlay = new Map<string, number>();
  private listener = { x: 0, y: 0, z: 0, yaw: 0 };
  /** Extra start delay for the sound being built (sound travels ~343 m/s). */
  private dly = 0;

  /** Must be called from a user gesture. */
  unlock() {
    if (this.ctx) {
      if (this.ctx.state === "suspended") void this.ctx.resume();
      return;
    }
    const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    this.ctx = ctx;
    this.comp = ctx.createDynamicsCompressor();
    this.comp.threshold.value = -14;
    this.comp.ratio.value = 4;
    this.master = ctx.createGain();
    this.sfx = ctx.createGain();
    this.music = ctx.createGain();
    this.ambience = ctx.createGain();
    this.sfx.connect(this.comp);
    this.music.connect(this.comp);
    this.ambience.connect(this.comp);
    this.comp.connect(this.master);
    this.master.connect(ctx.destination);
    const len = ctx.sampleRate * 2;
    this.noiseBuf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = this.noiseBuf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    this.applyVolumes();
    subscribeSettings(() => this.applyVolumes());
    this.startAmbience();
  }

  private applyVolumes() {
    if (!this.ctx) return;
    const s = getSettings();
    const t = this.ctx.currentTime;
    this.master.gain.setTargetAtTime(s.master, t, 0.05);
    this.sfx.gain.setTargetAtTime(s.sfx, t, 0.05);
    this.music.gain.setTargetAtTime(s.music * 0.55, t, 0.1);
    this.ambience.gain.setTargetAtTime(s.sfx * 0.5, t, 0.1);
  }

  setListener(x: number, y: number, z: number, yaw: number) {
    this.listener.x = x;
    this.listener.y = y;
    this.listener.z = z;
    this.listener.yaw = yaw;
  }

  /** Distance attenuation + stereo pan for a world position (null = UI / local). */
  private spatial(pos?: { x: number; y: number; z: number } | null): { gain: number; pan: number; d: number } {
    if (!pos) return { gain: 1, pan: 0, d: 0 };
    const dx = pos.x - this.listener.x;
    const dy = pos.y - this.listener.y;
    const dz = pos.z - this.listener.z;
    const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
    const gain = 1 / (1 + Math.max(0, d - 6) / 22);
    if (gain < 0.03) return { gain: 0, pan: 0, d };
    // Right vector for yaw (0 looks -Z): (cos yaw, 0, -sin yaw)
    const rx = Math.cos(this.listener.yaw);
    const rz = -Math.sin(this.listener.yaw);
    const pan = d > 0.5 ? Math.max(-1, Math.min(1, ((dx * rx + dz * rz) / d) * 0.8)) : 0;
    return { gain, pan, d };
  }

  /** Output chain for one sound; far-away sounds lose their highs (air absorbs them). */
  private out(gain: number, pan: number, d = 0): AudioNode {
    const ctx = this.ctx!;
    const g = ctx.createGain();
    g.gain.value = gain;
    let tail: AudioNode = g;
    if (d > 30) {
      const lp = ctx.createBiquadFilter();
      lp.type = "lowpass";
      lp.frequency.value = Math.max(700, 20000 / (1 + d / 70));
      lp.Q.value = 0.5;
      g.connect(lp);
      tail = lp;
    }
    if (pan !== 0 && ctx.createStereoPanner) {
      const p = ctx.createStereoPanner();
      p.pan.value = pan;
      tail.connect(p);
      p.connect(this.sfx);
    } else tail.connect(this.sfx);
    return g;
  }

  private throttle(key: string, ms: number) {
    const now = performance.now();
    if ((this.lastPlay.get(key) ?? 0) + ms > now) return false;
    this.lastPlay.set(key, now);
    return true;
  }

  private tone(dest: AudioNode, type: Wave, f0: number, f1: number, dur: number, vol: number, delay = 0, attack = 0.005) {
    const ctx = this.ctx!;
    const t = ctx.currentTime + delay + this.dly;
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = type;
    o.frequency.setValueAtTime(f0, t);
    o.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t + dur);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vol, t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g);
    g.connect(dest);
    o.start(t);
    o.stop(t + dur + 0.05);
  }

  private noise(dest: AudioNode, dur: number, vol: number, type: BiquadFilterType, f0: number, f1: number, q = 1, delay = 0, attack = 0.004) {
    const ctx = this.ctx!;
    const t = ctx.currentTime + delay + this.dly;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    src.loop = true;
    const f = ctx.createBiquadFilter();
    f.type = type;
    f.Q.value = q;
    f.frequency.setValueAtTime(f0, t);
    f.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vol, t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(f);
    f.connect(g);
    g.connect(dest);
    src.start(t, Math.random());
    src.stop(t + dur + 0.05);
  }

  /** Play a named sound, optionally at a world position. */
  play(name: SoundName, pos?: { x: number; y: number; z: number } | null, vol = 1) {
    if (!this.ctx || this.ctx.state !== "running") return;
    const sp = this.spatial(pos);
    if (sp.gain <= 0) return;
    if (!this.throttle(name + (pos ? `${Math.round(pos.x / 4)},${Math.round(pos.z / 4)}` : ""), 30)) return;
    const o = this.out(sp.gain * vol, sp.pan, sp.d);
    // the flash comes first, the bang arrives later (capped so far fights still feel connected)
    const travels = name === "explosion" || name === "bigboom" || name === "sonicboom" || name === "collapse";
    this.dly = travels ? Math.min(0.9, sp.d / 343) : 0;
    const rnd = Math.random;
    switch (name) {
      case "blast":
        // repulsor: a punch of air, a hard crack, an electric zap and the rush behind it
        this.tone(o, "sine", 150, 46, 0.18, 0.55, 0, 0.003);
        this.noise(o, 0.06, 0.38, "bandpass", 3800, 1300, 1.3, 0, 0.002);
        this.tone(o, "sawtooth", 1100, 160, 0.14, 0.11);
        this.tone(o, "square", 2200, 700, 0.08, 0.04, 0.005);
        this.noise(o, 0.35, 0.13, "lowpass", 1600, 220, 0.7, 0.02, 0.01);
        break;
      case "missile":
        this.noise(o, 0.5, 0.18, "bandpass", 600, 2400, 1.5, 0, 0.05);
        this.tone(o, "square", 220, 520, 0.4, 0.05);
        break;
      case "zap":
        this.noise(o, 0.18, 0.25, "highpass", 2500, 6000, 0.7);
        this.tone(o, "square", 1800, 240, 0.12, 0.08);
        this.tone(o, "sawtooth", 120, 60, 0.15, 0.08);
        break;
      case "punch":
        this.tone(o, "sine", 160, 45, 0.22, 0.55);
        this.noise(o, 0.1, 0.35, "lowpass", 2400, 300, 1);
        break;
      case "slash":
        this.noise(o, 0.16, 0.25, "bandpass", 5000, 1500, 3);
        break;
      case "whoosh":
        this.noise(o, 0.42, 0.22, "bandpass", 400, 2200, 1.2, 0, 0.12);
        break;
      case "web":
        this.noise(o, 0.12, 0.2, "highpass", 3000, 7000, 1);
        this.tone(o, "triangle", 1300, 500, 0.1, 0.06);
        break;
      case "explosion":
        // crack -> roaring body -> sub thump -> falling debris crackle
        this.noise(o, 0.07, 0.85, "highpass", 2600, 900, 0.7, 0, 0.002);
        this.noise(o, 1.5, 0.8, "lowpass", 2400, 70, 0.9, 0.004, 0.006);
        this.tone(o, "sine", 115, 30, 0.75, 0.95, 0, 0.003);
        this.tone(o, "triangle", 62, 24, 1.1, 0.35, 0.02);
        for (let i = 0; i < 6; i++) this.noise(o, 0.04 + rnd() * 0.07, 0.1 + rnd() * 0.12, "bandpass", 1400 + rnd() * 3200, 700, 2, 0.25 + rnd() * 1.1, 0.002);
        break;
      case "bigboom":
        this.noise(o, 0.09, 1, "highpass", 2200, 700, 0.7, 0, 0.002);
        this.noise(o, 2.4, 0.95, "lowpass", 1800, 35, 0.9, 0.005, 0.008);
        this.tone(o, "sine", 85, 19, 1.9, 1, 0, 0.004);
        this.noise(o, 3.2, 0.4, "lowpass", 220, 40, 1, 0.15, 0.25);
        this.noise(o, 0.6, 0.3, "highpass", 2000, 500, 0.5, 0.05);
        for (let i = 0; i < 10; i++) this.noise(o, 0.04 + rnd() * 0.09, 0.1 + rnd() * 0.15, "bandpass", 1200 + rnd() * 3500, 600, 2, 0.35 + rnd() * 1.8, 0.002);
        break;
      case "ice":
        this.tone(o, "triangle", 2400, 1600, 0.3, 0.12);
        this.tone(o, "triangle", 3200, 2600, 0.25, 0.08, 0.04);
        this.noise(o, 0.3, 0.15, "highpass", 5000, 8000, 1);
        break;
      case "fire":
        this.noise(o, 0.5, 0.35, "lowpass", 900, 300, 0.8, 0, 0.04);
        this.noise(o, 0.4, 0.12, "bandpass", 2500, 900, 1, 0.03);
        break;
      case "wind":
        this.noise(o, 0.9, 0.3, "bandpass", 300, 1200, 0.8, 0, 0.2);
        break;
      case "gravity":
        this.tone(o, "sine", 60, 30, 1.2, 0.5, 0, 0.1);
        this.tone(o, "sawtooth", 200, 80, 0.8, 0.05, 0.05);
        break;
      case "heal":
        [523, 659, 784, 1046].forEach((f, i) => this.tone(o, "sine", f, f, 0.45, 0.1, i * 0.06, 0.02));
        break;
      case "blink":
        this.tone(o, "sine", 1400, 200, 0.22, 0.15);
        this.noise(o, 0.2, 0.12, "bandpass", 4000, 1000, 3);
        break;
      case "beam":
        this.tone(o, "sawtooth", 110, 110, 0.4, 0.12, 0, 0.05);
        this.tone(o, "sine", 880, 660, 0.4, 0.08, 0, 0.05);
        break;
      case "arrow":
        this.noise(o, 0.14, 0.2, "bandpass", 2500, 900, 4);
        this.tone(o, "triangle", 420, 180, 0.08, 0.1);
        break;
      case "shield":
        this.tone(o, "sine", 330, 660, 0.4, 0.15, 0, 0.05);
        this.tone(o, "triangle", 990, 1320, 0.35, 0.06, 0.05);
        break;
      case "roar":
        this.noise(o, 0.9, 0.5, "lowpass", 500, 150, 2, 0, 0.08);
        this.tone(o, "sawtooth", 90, 55, 0.9, 0.25, 0, 0.08);
        break;
      case "hit":
        this.tone(o, "square", 1500, 1400, 0.05, 0.08);
        break;
      case "hurt":
        this.tone(o, "sine", 220, 90, 0.18, 0.3);
        this.noise(o, 0.12, 0.2, "lowpass", 1200, 300, 1);
        break;
      case "ko":
        this.tone(o, "square", 880, 880, 0.08, 0.14);
        this.tone(o, "square", 1320, 1320, 0.16, 0.14, 0.08);
        break;
      case "koed":
        this.tone(o, "sawtooth", 300, 60, 0.9, 0.25);
        break;
      case "credit":
        this.tone(o, "triangle", 1568, 1568, 0.1, 0.1);
        this.tone(o, "triangle", 2093, 2093, 0.22, 0.1, 0.07);
        break;
      case "wave":
        this.tone(o, "sawtooth", 196, 196, 1.2, 0.18, 0, 0.1);
        this.tone(o, "sawtooth", 247, 247, 1.2, 0.12, 0.15, 0.1);
        this.tone(o, "sawtooth", 294, 294, 1.2, 0.12, 0.3, 0.1);
        break;
      case "alarm":
        for (let i = 0; i < 3; i++) {
          this.tone(o, "square", 660, 440, 0.32, 0.12, i * 0.4);
        }
        break;
      case "victory":
        [392, 523, 659, 784, 1046].forEach((f, i) => this.tone(o, "triangle", f, f, 0.5, 0.14, i * 0.11, 0.02));
        break;
      case "defeat":
        [392, 330, 262, 196].forEach((f, i) => this.tone(o, "sawtooth", f, f * 0.98, 0.6, 0.1, i * 0.22, 0.02));
        break;
      case "jump":
        this.noise(o, 0.12, 0.1, "bandpass", 700, 1500, 1);
        break;
      case "land":
        this.tone(o, "sine", 120, 50, 0.2, 0.35);
        this.noise(o, 0.15, 0.2, "lowpass", 900, 200, 1);
        break;
      case "denied":
        this.tone(o, "square", 180, 150, 0.12, 0.08);
        break;
      case "click":
        this.tone(o, "triangle", 900, 700, 0.05, 0.06);
        break;
      case "hover":
        this.tone(o, "sine", 1200, 1200, 0.03, 0.025);
        break;
      case "buy":
        [659, 784, 988, 1319].forEach((f, i) => this.tone(o, "triangle", f, f, 0.3, 0.12, i * 0.07));
        break;
      case "ult":
        this.tone(o, "sawtooth", 110, 440, 0.6, 0.2, 0, 0.05);
        this.noise(o, 0.8, 0.3, "bandpass", 300, 3000, 1, 0, 0.1);
        break;
      case "stomp":
        this.tone(o, "sine", 70, 30, 0.5, 0.6);
        this.noise(o, 0.3, 0.3, "lowpass", 600, 100, 1);
        break;
      case "sonicboom":
        // Double crack (N-wave) followed by a rolling low rumble.
        this.noise(o, 0.09, 0.7, "highpass", 900, 300, 0.7);
        this.noise(o, 0.09, 0.6, "highpass", 900, 300, 0.7, 0.11);
        this.tone(o, "sine", 90, 28, 1.4, 0.55, 0.02);
        this.noise(o, 1.6, 0.32, "lowpass", 500, 60, 1, 0.05, 0.02);
        break;
      case "laser":
        this.tone(o, "sawtooth", 1800, 600, 0.5, 0.12, 0, 0.01);
        this.tone(o, "square", 2400, 1200, 0.45, 0.05, 0.02);
        this.noise(o, 0.5, 0.1, "bandpass", 5000, 2500, 4);
        break;
      case "crash":
        this.noise(o, 0.45, 0.5, "bandpass", 1800, 400, 0.8);
        this.tone(o, "square", 160, 60, 0.25, 0.12);
        this.noise(o, 0.25, 0.25, "highpass", 4000, 2000, 1, 0.06);
        break;
      case "collapse":
        this.noise(o, 3.2, 0.55, "lowpass", 400, 50, 1, 0, 0.15);
        this.tone(o, "sine", 55, 25, 3, 0.5, 0, 0.2);
        for (let i = 0; i < 6; i++) this.noise(o, 0.3, 0.2, "bandpass", 1400 - i * 150, 300, 1.5, 0.2 + i * 0.35);
        break;
      case "rubble":
        this.noise(o, 0.35, 0.3, "bandpass", 900, 200, 1.2);
        this.noise(o, 0.2, 0.15, "highpass", 2500, 1200, 1, 0.08);
        break;
      case "launch":
        this.noise(o, 1.4, 0.45, "bandpass", 300, 2800, 1.2, 0, 0.08);
        this.tone(o, "sawtooth", 80, 400, 1.2, 0.15, 0, 0.1);
        break;
      case "splash":
        this.noise(o, 0.6, 0.4, "bandpass", 1600, 400, 0.9);
        this.noise(o, 0.9, 0.15, "highpass", 3000, 5000, 1, 0.1, 0.05);
        break;
      case "door":
        this.tone(o, "square", 300, 280, 0.06, 0.08);
        this.tone(o, "square", 200, 190, 0.08, 0.08, 0.09);
        break;
      case "horn":
        this.tone(o, "square", 392, 392, 0.4, 0.12, 0, 0.02);
        this.tone(o, "square", 494, 494, 0.4, 0.1, 0, 0.02);
        break;
    }
    this.dly = 0;
  }

  // -------------------------------------------------------------------------
  // Continuous loops: car engine and flight thrusters
  // -------------------------------------------------------------------------
  private engineNodes: { osc: OscillatorNode; osc2: OscillatorNode; flt: BiquadFilterNode; gain: GainNode } | null = null;
  private thrustNodes: { flt: BiquadFilterNode; gain: GainNode } | null = null;

  /** Car engine: level 0 = off, rpm 0..1 (speed/throttle). */
  setEngine(level: number, rpm: number) {
    if (!this.ctx || this.ctx.state !== "running") return;
    const ctx = this.ctx;
    if (!this.engineNodes) {
      if (level <= 0) return;
      const osc = ctx.createOscillator();
      osc.type = "sawtooth";
      const osc2 = ctx.createOscillator();
      osc2.type = "square";
      const flt = ctx.createBiquadFilter();
      flt.type = "lowpass";
      flt.Q.value = 3;
      const gain = ctx.createGain();
      gain.gain.value = 0;
      osc.connect(flt);
      osc2.connect(flt);
      flt.connect(gain);
      gain.connect(this.sfx);
      osc.start();
      osc2.start();
      this.engineNodes = { osc, osc2, flt, gain };
    }
    const n = this.engineNodes;
    const t = ctx.currentTime;
    const r = Math.max(0, Math.min(1.3, rpm));
    const f = 38 + r * 120;
    n.osc.frequency.setTargetAtTime(f, t, 0.06);
    n.osc2.frequency.setTargetAtTime(f * 0.5, t, 0.06);
    n.flt.frequency.setTargetAtTime(300 + r * 1500, t, 0.08);
    n.gain.gain.setTargetAtTime(level * (0.05 + r * 0.06), t, 0.08);
  }

  /** Flight thrusters: level 0..1 (boost strength). */
  setThrust(level: number) {
    if (!this.ctx || this.ctx.state !== "running") return;
    const ctx = this.ctx;
    if (!this.thrustNodes) {
      if (level <= 0) return;
      const src = ctx.createBufferSource();
      src.buffer = this.noiseBuf;
      src.loop = true;
      const flt = ctx.createBiquadFilter();
      flt.type = "bandpass";
      flt.Q.value = 0.7;
      const gain = ctx.createGain();
      gain.gain.value = 0;
      src.connect(flt);
      flt.connect(gain);
      gain.connect(this.sfx);
      src.start();
      this.thrustNodes = { flt, gain };
    }
    const n = this.thrustNodes;
    const t = ctx.currentTime;
    const l = Math.max(0, Math.min(1, level));
    n.flt.frequency.setTargetAtTime(400 + l * 1400, t, 0.1);
    n.gain.gain.setTargetAtTime(l * 0.16, t, 0.12);
  }

  // -------------------------------------------------------------------------
  // Ambience + music
  // -------------------------------------------------------------------------
  private startAmbience() {
    const ctx = this.ctx!;
    // City bed: filtered noise (distant traffic + wind) with slow modulation.
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    src.loop = true;
    const lp = ctx.createBiquadFilter();
    lp.type = "lowpass";
    lp.frequency.value = 420;
    const g = ctx.createGain();
    g.gain.value = 0.06;
    const lfo = ctx.createOscillator();
    lfo.frequency.value = 0.07;
    const lfoG = ctx.createGain();
    lfoG.gain.value = 160;
    lfo.connect(lfoG);
    lfoG.connect(lp.frequency);
    src.connect(lp);
    lp.connect(g);
    g.connect(this.ambience);
    src.start();
    lfo.start();
  }

  /** 0 = calm exploration, 1 = combat. */
  setIntensity(v: number) {
    this.musicIntensity += (Math.max(0, Math.min(1, v)) - this.musicIntensity) * 0.05;
  }

  startMusic() {
    if (!this.ctx || this.musicOn) return;
    this.musicOn = true;
    const stepDur = 60 / 112 / 2; // 112 BPM eighth notes
    // A minor heroic progression: Am - F - C - G
    const roots = [57, 53, 48, 55];
    const tick = () => {
      if (!this.musicOn || !this.ctx) return;
      const ctx = this.ctx;
      const bar = Math.floor(this.musicStep / 8) % 4;
      const step = this.musicStep % 8;
      const root = roots[bar];
      const midi = (m: number) => 440 * Math.pow(2, (m - 69) / 12);
      const t = ctx.currentTime + 0.02;
      const mk = (type: Wave, f: number, dur: number, vol: number, cutoff = 2000) => {
        const o = ctx.createOscillator();
        const g = ctx.createGain();
        const flt = ctx.createBiquadFilter();
        flt.type = "lowpass";
        flt.frequency.value = cutoff;
        o.type = type;
        o.frequency.value = f;
        g.gain.setValueAtTime(0.0001, t);
        g.gain.exponentialRampToValueAtTime(vol, t + 0.02);
        g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
        o.connect(flt);
        flt.connect(g);
        g.connect(this.music);
        o.start(t);
        o.stop(t + dur + 0.05);
      };
      const inten = this.musicIntensity;
      // Pad on bar start
      if (step === 0) {
        for (const iv of [0, 3, 7, 12]) mk("sawtooth", midi(root - 12 + iv + (iv === 3 && (bar === 1 || bar === 2) ? 1 : 0)), stepDur * 8.2, 0.025, 900);
      }
      // Bass pulse
      if (step % 2 === 0 || inten > 0.5) mk("square", midi(root - 24), stepDur * 0.9, 0.05 + inten * 0.04, 500);
      // Arp
      const arp = [0, 7, 12, 7, 3, 7, 12, 15];
      const third = bar === 1 || bar === 2 ? 4 : 3;
      const n = arp[step] === 3 ? third : arp[step] === 15 ? 12 + third : arp[step];
      mk("triangle", midi(root + n), stepDur * 0.8, 0.03 + inten * 0.02, 3000);
      // Drums when intense
      if (inten > 0.25) {
        if (step % 4 === 0) {
          const o = ctx.createOscillator();
          const g = ctx.createGain();
          o.frequency.setValueAtTime(140, t);
          o.frequency.exponentialRampToValueAtTime(40, t + 0.15);
          g.gain.setValueAtTime(0.25 * inten, t);
          g.gain.exponentialRampToValueAtTime(0.0001, t + 0.18);
          o.connect(g);
          g.connect(this.music);
          o.start(t);
          o.stop(t + 0.2);
        }
        if (step % 4 === 2) {
          const s = ctx.createBufferSource();
          s.buffer = this.noiseBuf;
          const f = ctx.createBiquadFilter();
          f.type = "highpass";
          f.frequency.value = 1800;
          const g = ctx.createGain();
          g.gain.setValueAtTime(0.12 * inten, t);
          g.gain.exponentialRampToValueAtTime(0.0001, t + 0.12);
          s.connect(f);
          f.connect(g);
          g.connect(this.music);
          s.start(t, Math.random());
          s.stop(t + 0.15);
        }
      }
      this.musicStep++;
      this.musicTimer = window.setTimeout(tick, stepDur * 1000);
    };
    tick();
  }

  stopMusic() {
    this.musicOn = false;
    clearTimeout(this.musicTimer);
    this.setEngine(0, 0);
    this.setThrust(0);
  }
}

export type SoundName =
  | "blast"
  | "missile"
  | "zap"
  | "punch"
  | "slash"
  | "whoosh"
  | "web"
  | "explosion"
  | "bigboom"
  | "ice"
  | "fire"
  | "wind"
  | "gravity"
  | "heal"
  | "blink"
  | "beam"
  | "arrow"
  | "shield"
  | "roar"
  | "hit"
  | "hurt"
  | "ko"
  | "koed"
  | "credit"
  | "wave"
  | "alarm"
  | "victory"
  | "defeat"
  | "jump"
  | "land"
  | "denied"
  | "click"
  | "hover"
  | "buy"
  | "ult"
  | "stomp"
  | "sonicboom"
  | "laser"
  | "crash"
  | "collapse"
  | "rubble"
  | "launch"
  | "splash"
  | "door"
  | "horn";

export const audio = new AudioSystem();
