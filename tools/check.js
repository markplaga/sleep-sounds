// node tools/check.js [folder for WAVs] : renders every style and checks level, peaks,
// stereo width, sudden jumps, and that consecutive pieces join smoothly.
const { SR, STYLES, render, wav } = require('../synth.js'), fs = require('fs');
const out = process.argv[2]; let bad = 0;
const db = x => 20 * Math.log10(x || 1e-9);
const rms = (p, a, b) => { let s = 0; for (let i = a * SR * 2 | 0; i < (b * SR * 2 | 0); i++) s += (p[i] / 32768) ** 2; return Math.sqrt(s / ((b - a) * SR * 2)); };
const base = { seed: 4242, fadeIn: 0, fadeOut: 0, mix: 0.5, tone: 0.5, soften: false };
const fail = m => { bad++; console.log('  FAIL ' + m); };
for (const style of Object.keys(STYLES)) {
  const T = Date.now(), p = render({ ...base, style, t0: 60, len: 90 }), ms = Date.now() - T;
  let peak = 0, d = 0, nan = 0, ll = 0, rr = 0, lr = 0;
  for (let i = 2; i < p.length; i += 2) { const l = p[i] / 32768, r = p[i + 1] / 32768; peak = Math.max(peak, Math.abs(l), Math.abs(r)); d = Math.max(d, Math.abs(l - p[i - 2] / 32768)); ll += l * l; rr += r * r; lr += l * r; }
  // Loudest quarter second against the average: how likely it is to startle.
  let loud = 0; for (let s = 0; s < 89; s += 0.25) loud = Math.max(loud, rms(p, s, s + 0.25));
  const R = rms(p, 0, 90), crest = db(loud) - db(R);
  const m = render({ ...base, style, t0: 60, len: 90, mix: 1 }), b = render({ ...base, style, t0: 60, len: 90, mix: 0 });
  console.log(style.padEnd(6), `rms ${db(R).toFixed(1)}  music ${db(rms(m, 0, 90)).toFixed(1)}  bed ${db(rms(b, 0, 90)).toFixed(1)}  peak ${db(peak).toFixed(1)}  swell +${crest.toFixed(1)}dB  step ${d.toFixed(3)}  corr ${(lr / Math.sqrt(ll * rr)).toFixed(2)}  ${(90000 / ms).toFixed(0)}x realtime`);
  if (Math.abs(db(R) + 25) > 2.5) fail('level away from -25 dB');
  if (peak > 0.7) fail('peak'); if (crest > 7) fail('too dynamic');
  // Join: piece A fading out under piece B fading in must hold its level.
  const X = 10, a = render({ ...base, style, t0: 0, len: 60, fadeOut: X }), c = render({ ...base, style, t0: 50, len: 60, fadeIn: X }), n = 10 * SR * 2, j = new Int16Array(n);
  for (let i = 0; i < n; i++) j[i] = a[50 * SR * 2 + i] + c[i];
  const whole = render({ ...base, style, t0: 0, len: 110 });
  for (let s = 0; s < 10; s += 2.5) { const g = db(rms(j, s, s + 2.5)) - db(rms(whole, 50 + s, 52.5 + s)); if (Math.abs(g) > 3.3) fail(`join at ${s}s differs by ${g.toFixed(1)} dB`); }
  const e = render({ ...base, style, t0: 0, len: 60, fadeOut: 40, final: true });
  if (rms(e, 59.5, 60) > 0.0005) fail('ending is not silent');
  if (out) fs.writeFileSync(`${out}/${style}.wav`, Buffer.concat([Buffer.from(wav(p)), Buffer.from(p.buffer)]));
}
console.log(bad ? bad + ' problem(s)' : 'all good'); process.exit(bad ? 1 : 0);
