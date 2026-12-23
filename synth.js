// Sleep music synthesizer. Pure DSP, no browser APIs, so it runs in a Worker
// (the app) and in Node (tools/check.js).
//
// Everything musical is a function of (seed, absolute session time). Two
// pieces that overlap in time therefore contain the same notes in the same
// places, and cross-fading from one to the next is inaudible.
(function (root) {
'use strict';
const SR = 32000, BLOCK = 64, TAU = Math.PI * 2;

// ---------- random ----------
function rng(a) {
  a >>>= 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
// A generator for item k of stream s: the same whichever piece asks for it.
const at = (seed, s, k) => { const r = rng(Math.imul(seed ^ (s * 7919), 2654435761) + Math.imul(k + 9973, 1597334677)); r(); return r; };

// ---------- filters ----------
class LP { // one pole
  constructor() { this.y = 0; this.a = 1; }
  set(f) { this.a = 1 - Math.exp(-TAU * f / SR); return this; }
  run(x) { return this.y += this.a * (x - this.y); }
}
class Pink { // Paul Kellet's economy filter
  constructor(r) { this.r = r; this.a = this.b = this.c = 0; }
  run() {
    const w = this.r() * 2 - 1;
    this.a = 0.99765 * this.a + w * 0.0990460;
    this.b = 0.96300 * this.b + w * 0.2965164;
    this.c = 0.57000 * this.c + w * 1.0526913;
    return (this.a + this.b + this.c + w * 0.1848) * 0.25;
  }
}

// ---------- reverb: eight-line feedback delay network ----------
class Reverb {
  constructor(rt, damp) {
    this.n = [1123, 1361, 1583, 1871, 2137, 2423, 2711, 3019];
    this.d = this.n.map(n => new Float32Array(n));
    this.i = new Int32Array(8); this.z = new Float64Array(8); this.o = new Float64Array(8);
    this.g = this.n.map(n => Math.pow(10, -3 * n / (rt * SR)));
    this.k = 1 - Math.exp(-TAU * damp / SR);
    this.L = this.R = 0;
  }
  run(l, r) {
    const { d, i, z, o, g, k } = this; let sum = 0;
    for (let j = 0; j < 8; j++) { z[j] += k * (d[j][i[j]] - z[j]); sum += (o[j] = z[j] * g[j]); }
    sum *= 0.25;
    for (let j = 0; j < 8; j++) {
      d[j][i[j]] = o[j] - sum + (j & 1 ? r : l) + 1e-20;
      if (++i[j] === this.n[j]) i[j] = 0;
    }
    this.L = (o[0] - o[2] + o[4] - o[6]) * 0.5;
    this.R = (o[1] - o[3] + o[5] - o[7]) * 0.5;
  }
}

// ---------- continuous beds ----------
// Each returns {block(t), run(out)}: slow movement once per block, noise per sample.
const swell = t => {
  const a = 0.5 + 0.5 * Math.sin(TAU * t / 11.5 + 1.4 * Math.sin(TAU * t / 53));
  const b = 0.5 + 0.5 * Math.sin(TAU * t / 18.7 + 1.1);
  return 0.72 * a * a + 0.28 * b * b;
};
const BEDS = {
  // Most of the energy sits at 200 Hz to 2 kHz. Noise cancelling already removes
  // the low rumble; voices and snoring are what gets through and needs covering.
  hush(r) {
    const p = [new Pink(r), new Pink(r)], f = [0, 1].map(() => new LP().set(900)), g = [0, 1].map(() => new LP().set(1800));
    let a = 1;
    return { block(t) { a = 0.92 + 0.08 * Math.sin(TAU * t / 31); },
      run(o) { for (let c = 0; c < 2; c++) o[c] = a * 1.35 * g[c].run(f[c].run(p[c].run())); } };
  },
  brown(r) {
    const y = [0, 0], h = [0, 1].map(() => new LP().set(45));
    return { block() {}, run(o) {
      for (let c = 0; c < 2; c++) {
        y[c] = y[c] * 0.985 + (r() * 2 - 1) * 0.06;
        o[c] = (y[c] - h[c].run(y[c])) * 1.55;
      } } };
  },
  ocean(r) {
    const p = [new Pink(r), new Pink(r)], lo = [0, 1].map(() => new LP().set(320)),
      f = [new LP(), new LP()], g = [new LP(), new LP()], v = [0, 0];
    return { block(t) { for (let c = 0; c < 2; c++) { const w = swell(t - c * 0.7); v[c] = 0.16 + 0.95 * w; const q = 420 + 2300 * w; f[c].set(q); g[c].set(q * 1.8); } },
      run(o) { for (let c = 0; c < 2; c++) { const n = p[c].run(); o[c] = lo[c].run(n) * 0.75 + v[c] * g[c].run(f[c].run(n)); } } };
  },
  rain(r) {
    const p = [new Pink(r), new Pink(r)], hp = [0, 1].map(() => new LP().set(260)), f = [0, 1].map(() => new LP().set(2600)), g = [0, 1].map(() => new LP().set(4200));
    const N = 24, s = new Float64Array(N), k = new Float64Array(N), cs = new Float64Array(N), sn = new Float64Array(N), dl = new Float64Array(N), pl = new Float64Array(N), pr = new Float64Array(N), at = new Float64Array(N), e = new Float64Array(N);
    let j = 0, a = 1;
    return {
      block(t) {
        a = 0.86 + 0.14 * Math.sin(TAU * t / 41 + 2);
        if (r() < 22 * BLOCK / SR) { // a drop on the glass
          const f = 500 * Math.pow(4.2, r()), w = TAU * f / SR, v = 0.012 + 0.05 * r() * r() * r(), q = r() * 1.3 + 0.13;
          s[j] = 0; k[j] = 1; cs[j] = Math.cos(w); sn[j] = Math.sin(w); at[j] = 0; e[j] = 1;
          dl[j] = Math.exp(-1 / (SR * (0.012 + 0.03 * r()))); pl[j] = v * Math.cos(q); pr[j] = v * Math.sin(q); j = (j + 1) % N;
        }
      },
      run(o) {
        for (let c = 0; c < 2; c++) { const n = p[c].run(); o[c] = a * 1.15 * g[c].run(f[c].run(n - hp[c].run(n))); }
        for (let i = 0; i < N; i++) if (e[i] > 1e-3) {
          const x = s[i] * cs[i] + k[i] * sn[i]; k[i] = k[i] * cs[i] - s[i] * sn[i]; s[i] = x;
          at[i] += (1 - at[i]) * 0.012; e[i] *= dl[i];
          const y = x * at[i] * e[i]; o[0] += y * pl[i]; o[1] += y * pr[i];
        }
      } };
  },
  space(r) {
    const p = [new Pink(r), new Pink(r)], f = [new LP(), new LP()], g = [new LP(), new LP()];
    return { block(t) { for (let c = 0; c < 2; c++) { const q = 520 + 260 * Math.sin(TAU * t / 37 + c * 1.9) + 90 * Math.sin(TAU * t / 13.3 + c); f[c].set(q); g[c].set(q * 1.6); } },
      run(o) { for (let c = 0; c < 2; c++) o[c] = 1.7 * g[c].run(f[c].run(p[c].run())); } };
  },
  train(r) {
    const p = [new Pink(r), new Pink(r)], f = [0, 1].map(() => new LP().set(700)), g = [0, 1].map(() => new LP().set(1500)), th = [0, 1].map(() => new LP().set(210)), th2 = [0, 1].map(() => new LP().set(420));
    let a = 1, e = 0;
    const hit = x => x < 0 ? 0 : (1 - Math.exp(-x / 0.018)) * Math.exp(-x / 0.085); // softened, so it never startles
    return { block(t) {
        const x = ((t % 1.9) + 1.9) % 1.9;
        e = hit(x) + 0.75 * hit(x - 0.26); a = 0.88 + 0.12 * Math.sin(TAU * t / 23);
      },
      run(o) { for (let c = 0; c < 2; c++) { const n = p[c].run(); o[c] = a * 1.25 * g[c].run(f[c].run(n)) + e * 1.5 * th2[c].run(th[c].run(n)); } } };
  }
};

// ---------- styles ----------
const CHORDS = [ // semitones from the key note; wide voicings, no leading-note tension
  [0, 7, 14, 16], [-3, 4, 12, 19], [-7, 9, 12, 16], [-5, 7, 12, 14], [-10, 5, 9, 12], [0, 7, 12, 21]
];
const PENTA = [0, 2, 4, 7, 9];
const STYLES = {
  ocean: { bed: 'ocean', bedG: 0.175, chord: 22, pad: 0.021, bright: 1 },
  rain:  { bed: 'rain',  bedG: 0.27, chord: 20, pad: 0.0166, bright: 0.8, mel: { kind: 'piano', step: 3.4, p: 0.62, oct: 12, amp: 0.138 } },
  space: { bed: 'space', bedG: 0.103, chord: 38, pad: 0.019, bright: 1.1, drone: 0.04 },
  piano: { bed: 'hush',  bedG: 0.09, chord: 18, pad: 0.0155, bright: 0.7, mel: { kind: 'piano', step: 2.7, p: 0.74, oct: 12, amp: 0.143, low: 1 } },
  bowls: { bed: 'hush',  bedG: 0.08, chord: 40, pad: 0.0158, bright: 0.6, mel: { kind: 'bowl', step: 9.5, p: 0.85, oct: 0, amp: 0.158 } },
  box:   { bed: 'hush',  bedG: 0.08, chord: 16, pad: 0.024, bright: 0.7, mel: { kind: 'box', step: 1.45, p: 0.55, oct: 24, amp: 0.083 } },
  brown: { bed: 'brown', bedG: 0.25 },
  train: { bed: 'train', bedG: 0.17, chord: 26, pad: 0.020, bright: 0.7 }
};

const hz = (key, semi) => 110 * Math.pow(2, (key + semi) / 12);
const depthAt = (spec, t) => spec.soften ? 1 - Math.exp(-Math.max(0, t) / 1800) : 0;

function chordAt(seed, k) { return CHORDS[k % 4 === 0 ? 0 : Math.floor(at(seed, 1, k)() * CHORDS.length)]; }

// Every note that can be heard between t0 and t1, including ones begun earlier.
function score(spec, st, t0, t1) {
  const out = [], seed = spec.seed | 0, key = Math.floor(at(seed, 9, 0)() * 8) - 4;
  const part = (f, a, pan, dec) => { const q = (pan + 1) * Math.PI / 4; return { f, gl: a * Math.cos(q), gr: a * Math.sin(q), dec }; };
  if (st.pad) for (let k = Math.max(0, Math.floor((t0 - 14) / st.chord)); k * st.chord < t1; k++) {
    const r = at(seed, 2, k);
    chordAt(seed, k).forEach((semi, n) => {
      const f = hz(key, semi), parts = [], spread = 0.25 + 0.2 * n;
      for (let h = 1; h <= 4; h++) {
        const a = st.pad * Math.pow(h, -2.1 / st.bright) * (n ? 1 : 1.25);
        parts.push(part(f * h * (1 - 0.0011), a, -spread, 0), part(f * h * (1 + 0.0013), a, spread, 0));
      }
      const start = k * st.chord + (k ? r() * 2.5 : 0);
      out.push({ start, end: start + st.chord + 11, att: k ? 7 : 4, rel: 11, parts });
    });
  }
  if (st.drone) { // the ears get notes 2.5 Hz apart: a slow beat only headphones give
    const f = hz(key, -12), parts = [];
    [[1, 1], [2, 0.5], [3, 0.22], [4, 0.09]].forEach(([h, a]) => { parts.push(part(f * h, st.drone * a, -1, 0), part(f * h + 2.5, st.drone * a, 1, 0)); });
    out.push({ start: 0, end: 1e9, att: 6, rel: 1, parts });
  }
  const m = st.mel;
  if (m) for (let k = Math.max(0, Math.floor((t0 - 30) / m.step)); k * m.step < t1; k++) {
    const r = at(seed, 3, k), t = 2 + k * m.step + (r() - 0.5) * m.step * 0.22, d = depthAt(spec, t);
    // Phrases breathe: a few notes, then a rest. Notes thin out as the night goes on.
    const phrase = 0.55 + 0.45 * Math.sin(k * 0.61 + seed % 7);
    if (r() > m.p * (0.55 + 0.6 * phrase) * (1 - 0.5 * d)) continue;
    const ch = chordAt(seed, Math.floor(t / st.chord || 0));
    const walk = 3.5 + 2.6 * Math.sin(k * 0.37 + seed % 11) + (r() - 0.5) * 3;
    let semi;
    if (m.kind !== 'bowl' && r() < 0.65) semi = ((ch[Math.floor(r() * 4)] % 12) + 12) % 12 + (walk > 5 ? 12 : 0);
    else { const i = Math.max(0, Math.round(walk)); semi = PENTA[i % 5] + 12 * Math.floor(i / 5); }
    const f = hz(key, semi + m.oct), v = m.amp * (0.6 + 0.4 * r()), pan = (r() - 0.5) * 1.1, parts = [];
    if (m.kind === 'piano') {
      const D = 3.6 * Math.pow(220 / f, 0.35);
      for (let h = 1; h <= 5; h++) { const a = v * Math.pow(h, -1.9) * 0.55; parts.push(part(f * h * (1 + 0.0002 * h * h), a, pan - 0.15, D / Math.pow(h, 0.8)), part(f * h * (1.0009 + 0.0002 * h * h), a, pan + 0.15, 1.2 * D / Math.pow(h, 0.8))); }
      out.push({ start: t, end: t + 24, att: 0.045, rel: 2, parts });
      if (m.low && r() < 0.28) { const g = hz(key, ch[0]); out.push({ start: t + 0.05, end: t + 24, att: 0.08, rel: 2, parts: [part(g, v * 0.7, -0.1, 5), part(g * 2.001, v * 0.22, 0.1, 3.5), part(g * 3.002, v * 0.07, 0, 2.2)] }); }
    } else if (m.kind === 'bowl') {
      [[1, 1, 11], [2.71, 0.34, 6.5], [5.15, 0.09, 3.2]].forEach(([h, a, D]) => { parts.push(part(f * h, v * a * 0.6, pan - 0.3, D), part(f * h + 0.35 + 0.25 * h, v * a * 0.6, pan + 0.3, D)); });
      out.push({ start: t, end: t + 30, att: 0.16, rel: 3, parts });
    } else {
      [[1, 1, 1.5], [2, 0.22, 0.9], [4.1, 0.10, 0.35]].forEach(([h, a, D]) => parts.push(part(f * h, v * a, pan, D)));
      out.push({ start: t, end: t + 9, att: 0.012, rel: 1, parts });
    }
  }
  return out.filter(v => v.end > t0 && v.start < t1).sort((a, b) => a.start - b.start);
}

const ramp = x => x <= 0 ? 0 : x >= 1 ? 1 : 0.5 - 0.5 * Math.cos(Math.PI * x);

// spec: {style, seed, t0, len, fadeIn, fadeOut, final, mix 0..1, tone 0..1, soften}
// Returns interleaved 16-bit stereo.
function render(spec) {
  const st = STYLES[spec.style], N = Math.round(spec.len * SR), PRE = 4 * SR; // pre-roll fills the reverb
  const pcm = new Int16Array(N * 2), start = spec.t0 - 4;
  const musG = st.pad ? Math.min(1, 2 * spec.mix) : 0;
  const bedG = st.bedG * (st.pad ? Math.min(1, 2 * (1 - spec.mix)) : 1);
  const bed = BEDS[st.bed](rng(spec.seed * 31 + Math.floor(spec.t0 * 10) + 7));
  const notes = musG ? score(spec, st, start, spec.t0 + spec.len) : [];
  const rev = new Reverb(5.5, 2600), wet = 0.55, o = [0, 0];
  const tl = [new LP(), new LP()], tr = [new LP(), new LP()], dc = [new LP().set(28), new LP().set(28)];
  const L = new Float64Array(BLOCK), R = new Float64Array(BLOCK), active = []; let next = 0;

  for (let i = -PRE; i < N; i += BLOCK) {
    const t = spec.t0 + i / SR, d = depthAt(spec, t);
    L.fill(0); R.fill(0);
    while (next < notes.length && notes[next].start <= t) {
      const v = notes[next++], age = t - v.start;
      for (const p of v.parts) {
        const w = TAU * p.f / SR, ph = (TAU * p.f * age) % TAU;
        p.c = Math.cos(w); p.s = Math.sin(w); p.x = Math.sin(ph); p.y = Math.cos(ph); p.e = 0;
        p.k = p.dec ? Math.exp(-BLOCK / SR / p.dec) : 1; p.a = p.dec ? Math.exp(-age / p.dec) : 1;
      }
      v.fresh = age > 0.1; active.push(v);
    }
    for (let a = active.length - 1; a >= 0; a--) {
      const v = active[a], age = t - v.start + BLOCK / SR;
      if (t > v.end) { active.splice(a, 1); continue; }
      const env = ramp(age / v.att) * ramp((v.end - t - BLOCK / SR) / v.rel);
      for (const p of v.parts) {
        p.a *= p.k; const e1 = env * p.a;
        if (v.fresh) p.e = e1;
        if (e1 < 1e-5 && p.e < 1e-5) { if (p.dec && age > 1) p.e = e1; continue; }
        const de = (e1 - p.e) / BLOCK, { c, s, gl, gr } = p; let x = p.x, y = p.y, e = p.e;
        for (let n = 0; n < BLOCK; n++) {
          const q = x * c + y * s; y = y * c - x * s; x = q; e += de;
          const g = x * e; L[n] += g * gl; R[n] += g * gr;
        }
        p.x = x; p.y = y; p.e = e1;
      }
      v.fresh = false;
    }
    bed.block(t);
    const cut = 900 * Math.pow(2, 3 * spec.tone) * (1 - 0.45 * d), gain = 1 - 0.42 * d;
    tl[0].set(cut); tr[0].set(cut); tl[1].set(cut * 1.7); tr[1].set(cut * 1.7);
    for (let n = 0; n < BLOCK; n++) {
      const j = i + n;
      const ml = L[n] * musG, mr = R[n] * musG;
      rev.run(ml * 0.35, mr * 0.35); bed.run(o);
      let l = tl[1].run(tl[0].run(ml + rev.L * wet + o[0] * bedG)), r = tr[1].run(tr[0].run(mr + rev.R * wet + o[1] * bedG));
      l -= dc[0].run(l); r -= dc[1].run(r);
      if (j < 0 || j >= N) continue;
      const s = j / SR; let g = gain;
      if (s < spec.fadeIn) g *= Math.sin(Math.PI / 2 * s / spec.fadeIn); // equal power
      const left = spec.len - s;
      if (left < spec.fadeOut) { const x = left / spec.fadeOut; g *= spec.final ? x * x : Math.sin(Math.PI / 2 * x); }
      l *= g; r *= g;
      if (l > 0.5 || l < -0.5) l = Math.sign(l) * (0.5 + 0.4 * Math.tanh((Math.abs(l) - 0.5) / 0.4));
      if (r > 0.5 || r < -0.5) r = Math.sign(r) * (0.5 + 0.4 * Math.tanh((Math.abs(r) - 0.5) / 0.4));
      const dith = (Math.random() - Math.random()); // keeps the long fade-out smooth
      pcm[j * 2] = Math.round(l * 32767 + dith); pcm[j * 2 + 1] = Math.round(r * 32767 + dith);
    }
  }
  return pcm;
}

function wav(pcm) {
  const h = new DataView(new ArrayBuffer(44)), s = (o, t) => { for (let i = 0; i < t.length; i++) h.setUint8(o + i, t.charCodeAt(i)); };
  s(0, 'RIFF'); h.setUint32(4, 36 + pcm.byteLength, true); s(8, 'WAVEfmt '); h.setUint32(16, 16, true);
  h.setUint16(20, 1, true); h.setUint16(22, 2, true); h.setUint32(24, SR, true); h.setUint32(28, SR * 4, true);
  h.setUint16(32, 4, true); h.setUint16(34, 16, true); s(36, 'data'); h.setUint32(40, pcm.byteLength, true);
  return h.buffer;
}

const api = { SR, STYLES, render, wav };
if (typeof module !== 'undefined' && module.exports) module.exports = api;
else if (typeof WorkerGlobalScope !== 'undefined' && root instanceof WorkerGlobalScope) {
  root.onmessage = e => { const pcm = render(e.data.spec), head = wav(pcm); root.postMessage({ id: e.data.id, spec: e.data.spec, head, pcm: pcm.buffer }, [head, pcm.buffer]); };
} else root.SleepSynth = api;
})(typeof self !== 'undefined' ? self : globalThis);
