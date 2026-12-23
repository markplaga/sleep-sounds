{
// How playback works
// ------------------
// iOS suspends Web Audio when the phone locks, but keeps <audio> elements
// going. So a Worker synthesizes the night in pieces, each a finished sound
// file with its fades baked in (iOS also ignores audio.volume), and two
// <audio> elements hand over from one piece to the next.
const $ = id => document.getElementById(id);
const FADE = 10, FIRST = 45, SECOND = 120, PIECE = 240, LAST_FADE = 180;

const STYLES = [
  ['ocean', 'Ocean tide', 'Slow waves, warm chords'],
  ['rain', 'Window rain', 'Rain and distant piano'],
  ['space', 'Deep space', 'Drifting low drone'],
  ['piano', 'Felt piano', 'Soft, sparse notes'],
  ['bowls', 'Singing bowls', 'Long ringing tones'],
  ['box', 'Music box', 'Quiet lullaby'],
  ['brown', 'Brown noise', 'Steady, no music'],
  ['train', 'Night train', 'Muffled wheels, chords']
];
const TIMERS = [[15, '15 min'], [30, '30 min'], [45, '45 min'], [60, '1 hour'], [90, '1½ hours'], [0, 'All night']];
const nameOf = id => STYLES.find(s => s[0] === id)[1];
const newSeed = () => 1 + Math.floor(Math.random() * 1e9);

// ---------- settings ----------
const set = { style: 'ocean', timer: 45, mix: 50, tone: 50, soften: true, seed: newSeed() };
try {
  const old = JSON.parse(localStorage.getItem('sleep-sounds') || '{}');
  if (STYLES.some(s => s[0] === old.style)) set.style = old.style;
  if (TIMERS.some(t => t[0] === old.timer)) set.timer = old.timer;
  for (const k of ['mix', 'tone']) if (old[k] >= 0 && old[k] <= 100) set[k] = +old[k];
  if (typeof old.soften === 'boolean') set.soften = old.soften;
  if (Number.isInteger(old.seed)) set.seed = old.seed;
} catch {}
const save = () => { try { localStorage.setItem('sleep-sounds', JSON.stringify(set)); } catch {} };

// ---------- player ----------
const els = [new Audio(), new Audio()];
els.forEach(e => { e.preload = 'auto'; e.setAttribute('playsinline', ''); });
let state = 'stopped';          // stopped | loading | playing | paused
let cur = null, next = null;    // {el, t0, len, final, url}
let pos = 0, endAt = Infinity;  // seconds into the session
let stale = false, handing = false, unlocked = false;
let worker = null, job = 0, waiting = null, debounce = 0;

const silence = (() => { // half a second of nothing, to unlock both elements inside the tap
  const n = 8000, b = new Uint8Array(44 + n), v = new DataView(b.buffer), s = (o, t) => [...t].forEach((c, i) => b[o + i] = c.charCodeAt(0));
  s(0, 'RIFF'); v.setUint32(4, 36 + n, true); s(8, 'WAVEfmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, 8000, true); v.setUint32(28, 16000, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); s(36, 'data'); v.setUint32(40, n, true);
  return URL.createObjectURL(new Blob([b], { type: 'audio/wav' }));
})();

function synth(spec, done) {
  if (waiting) { worker.terminate(); worker = null; } // a render can't be interrupted, so replace it
  if (!worker) {
    worker = new Worker('synth.js');
    worker.onmessage = e => { const w = waiting; waiting = null; if (w && w.id === e.data.id) w.done(URL.createObjectURL(new Blob([e.data.head, e.data.pcm], { type: 'audio/wav' }))); };
    worker.onerror = () => { waiting = null; worker = null; if (state === 'loading') { stop(); say('The sound could not be made. Reload the page and try again.'); } };
  }
  waiting = { id: ++job, done };
  worker.postMessage({ id: job, spec });
}
function cancel() { if (waiting) { worker.terminate(); worker = null; waiting = null; } }

function plan(t0, want, fadeIn) {
  let len = want, final = false, fadeOut = FADE;
  const left = endAt - t0;
  if (left <= want * 1.5 + FADE) { len = Math.max(20, left); final = true; fadeOut = Math.min(LAST_FADE, len * 0.8); }
  return { style: set.style, seed: set.seed, t0, len, fadeIn, fadeOut, final, mix: set.mix / 100, tone: set.tone / 100, soften: set.soften };
}
function load(el, url, spec) {
  if (el._url) URL.revokeObjectURL(el._url);
  el._url = url; el.loop = false; el.src = url; el.volume = 1;
  return { el, t0: spec.t0, len: spec.len, final: spec.final };
}
const idle = () => cur && cur.el === els[0] ? els[1] : els[0];

// Begin (or begin again, at the same point in the night) with current settings.
function restart() {
  stale = false; handing = false; next = null;
  if (!cur) state = 'loading';
  const spec = plan(pos, FIRST, cur ? 1.5 : 4);
  synth(spec, url => {
    const old = cur, el = idle();
    if (old) spec.t0 = pos; // time moved on slightly while rendering
    cur = load(el, url, spec); state = 'playing';
    el.play().then(() => { if (old) fadeAway(old.el); media(); show(); }, blocked);
  });
  show();
}
function blocked(err) { if (err && err.name === 'AbortError') return; state = 'paused'; say('Tap play to continue'); show(); }
function fadeAway(el) { // where volume can't be set (iOS) this simply stops after the new sound is up
  const t = Date.now(), id = setInterval(() => {
    const x = (Date.now() - t) / 1500;
    if (x >= 1 || (cur && cur.el === el) || state !== 'playing') { clearInterval(id); if (!(cur && cur.el === el)) el.pause(); el.volume = 1; }
    else el.volume = 1 - x;
  }, 40);
}

function ask() { // render the piece after this one
  const mine = cur, spec = plan(cur.t0 + cur.len - FADE, cur.len < SECOND ? SECOND : PIECE, FADE);
  synth(spec, url => { if (cur === mine) next = load(idle(), url, spec); else URL.revokeObjectURL(url); });
}
function handOver(late) {
  if (handing || !next) return;
  handing = true;
  const n = next, at = late ? 0 : Math.max(0, pos - n.t0);
  try { n.el.currentTime = at; } catch {}
  n.el.play().then(() => { if (next === n) { cur = n; next = null; } handing = false; }, () => {
    handing = false;
    if (late) blocked();
  });
}

function tick() {
  if (state !== 'playing' || !cur) return;
  const el = cur.el; pos = cur.t0 + el.currentTime;
  if (!cur.final) {
    if (!next && !waiting && !stale && !handing) ask();
    if (next && cur.len - el.currentTime <= FADE) handOver(false);
  }
  show();
}
els.forEach(el => {
  el.addEventListener('timeupdate', tick); // keeps firing with the screen locked
  el.addEventListener('ended', () => {
    if (!cur || cur.el !== el || state !== 'playing') return;
    if (cur.final) return stop(true);
    if (next) return handOver(true);
    cur.t0 += cur.len; el.currentTime = 0; el.play().catch(blocked); // next piece is late: go round again
  });
  // Pausing from outside: an AirPod taken out, a phone call, another app.
  el.addEventListener('pause', () => { if (state === 'playing' && cur && cur.el === el && !el.ended) { state = 'paused'; els.forEach(e => e.pause()); media(); show(); } });
  el.addEventListener('play', () => { if (state === 'paused' && cur && cur.el === el) { state = 'playing'; media(); show(); } });
});
setInterval(tick, 1000);

function play() {
  if (state === 'playing' || state === 'loading') return;
  note = '';
  if (!unlocked) {
    unlocked = true;
    try { navigator.audioSession.type = 'playback'; } catch {}
    els.forEach(e => { e.src = silence; e.loop = true; e.play().catch(() => {}); });
  }
  if (cur && !stale) { state = 'playing'; cur.el.play().then(show, blocked); media(); show(); return; }
  if (cur) { cur = null; els.forEach(e => e.pause()); }
  if (pos === 0) endAt = set.timer ? set.timer * 60 : Infinity;
  restart();
}
function pause() {
  if (state === 'loading') return stop();
  if (state !== 'playing') return;
  state = 'paused'; handing = false; els.forEach(e => e.pause()); media(); show();
}
function stop(done) {
  cancel(); clearTimeout(debounce); state = 'stopped'; els.forEach(e => e.pause());
  cur = next = null; pos = 0; endAt = Infinity; stale = false; handing = false;
  if (done) note = 'Finished. Sleep well.';
  media(); show();
}
function changed(wait) { // a setting that alters the sound
  save();
  stale = true; next = null; cancel(); clearTimeout(debounce);
  if (state === 'loading') { restart(); }
  else if (state === 'playing') debounce = setTimeout(() => { if (state === 'playing') restart(); }, wait);
  media(); show();
}
function pick(id) {
  if (id !== set.style) { set.style = id; changed(0); }
  play();
}
function step(n) { const i = STYLES.findIndex(s => s[0] === set.style); pick(STYLES[(i + n + STYLES.length) % STYLES.length][0]); }
function setTimer(m) {
  set.timer = m; save();
  if (pos > 0 || cur) {
    endAt = m ? pos + m * 60 : Infinity;
    // If the closing fade is already playing or queued, redo it.
    if (cur && cur.final) return changed(0);
    next = null; handing = false; cancel();
  }
  show();
}

// ---------- lock screen ----------
function media() {
  const ms = navigator.mediaSession; if (!ms) return;
  try {
    ms.metadata = new MediaMetadata({ title: nameOf(set.style), artist: 'Sleep sounds', artwork: [{ src: new URL('icons/icon-512.png', location.href).href, sizes: '512x512', type: 'image/png' }] });
    ms.playbackState = state === 'playing' ? 'playing' : state === 'paused' ? 'paused' : 'none';
  } catch {}
}
if (navigator.mediaSession) for (const [k, f] of [['play', play], ['pause', pause], ['stop', () => stop()], ['nexttrack', () => step(1)], ['previoustrack', () => step(-1)]]) try { navigator.mediaSession.setActionHandler(k, f); } catch {}

// ---------- screen ----------
let note = '';
const say = t => { note = t; };
const PLAY = $('playIcon').getAttribute('d'), PAUSE = 'M14 11h7a1 1 0 0 1 1 1v24a1 1 0 0 1-1 1h-7a1 1 0 0 1-1-1V12a1 1 0 0 1 1-1zM27 11h7a1 1 0 0 1 1 1v24a1 1 0 0 1-1 1h-7a1 1 0 0 1-1-1V12a1 1 0 0 1 1-1z';
const put = (el, k, v) => { if (el[k] !== v) el[k] = v; };
function left() {
  if (endAt === Infinity) return 'Playing all night';
  const s = Math.max(0, endAt - pos), m = Math.ceil(s / 60);
  return s <= LAST_FADE ? 'Fading out' : m >= 60 ? `Fades out in ${Math.floor(m / 60)} h ${m % 60} min` : `Fades out in ${m} min`;
}
function show() {
  const on = state === 'playing' || state === 'loading';
  put($('name'), 'textContent', nameOf(set.style));
  put($('status'), 'textContent', note || (state === 'loading' ? 'Composing…' : state === 'playing' ? left() : state === 'paused' ? 'Paused' : 'Tap play, then lock your phone'));
  put($('darkText'), 'textContent', state === 'playing' ? left() : note || 'Paused');
  $('playIcon').setAttribute('d', on ? PAUSE : PLAY);
  $('play').setAttribute('aria-label', on ? 'Pause' : 'Play'); $('play').setAttribute('aria-busy', state === 'loading');
  for (const b of $('styles').children) b.setAttribute('aria-pressed', b.dataset.id === set.style);
  for (const b of $('timers').children) b.setAttribute('aria-pressed', +b.dataset.m === set.timer);
  $('mix').disabled = set.style === 'brown';
  draw(); moon();
}

$('styles').innerHTML = STYLES.map(([id, n, d]) => `<button type="button" data-id="${id}"><b>${n}</b><small>${d}</small></button>`).join('');
$('timers').innerHTML = TIMERS.map(([m, n]) => `<button type="button" data-m="${m}">${n}</button>`).join('');
$('styles').onclick = e => { const b = e.target.closest('button'); if (b) pick(b.dataset.id); };
$('timers').onclick = e => { const b = e.target.closest('button'); if (b) setTimer(+b.dataset.m); };
$('play').onclick = () => state === 'playing' || state === 'loading' ? pause() : play();
$('fresh').onclick = () => { set.seed = newSeed(); changed(0); play(); };
for (const k of ['mix', 'tone']) { $(k).value = set[k]; $(k).oninput = e => { set[k] = +e.target.value; changed(350); }; }
$('soften').checked = set.soften; $('soften').onchange = e => { set.soften = e.target.checked; changed(0); };

// Dim: by button, or by itself after 45 s of playing with nobody touching it.
let touched = Date.now();
const dim = on => { touched = Date.now(); $('dark').hidden = !on; if (on) $('dark').focus(); else $('dim').focus({ preventScroll: true }); };
$('dim').onclick = () => dim(true); $('dark').onclick = () => dim(false);
for (const x of ['pointerdown', 'keydown', 'scroll', 'input']) addEventListener(x, () => { touched = Date.now(); }, true);
setInterval(() => { if (state === 'playing' && $('dark').hidden && Date.now() - touched > 45000) dim(true); }, 5000);
addEventListener('keydown', e => { if (e.code === 'Space' && e.target === document.body) { e.preventDefault(); $('play').click(); } });

// ---------- the picture: one night landscape per style; the moon sets with the timer ----------
let drawn = '';
const wave = (y, amp, len, ph, fill, sharp) => {
  let d = `M0 700V${y}`;
  for (let x = 0; x <= 800; x += 10) { let s = Math.sin(x / len + ph) * 0.7 + Math.sin(x / len * 0.43 + ph * 2.1) * 0.5; if (sharp) s = 1 - 2 * Math.abs(Math.sin(x / len / 2 + ph)); d += `L${x} ${(y - amp * s).toFixed(1)}`; }
  return `<path fill="${fill}" d="${d}V700z"/>`;
};
const C = ['#723330', '#562426', '#3c171b', '#260d11'];
const land = (a, l) => wave(410, a, l, 1, C[0]) + wave(465, a * 1.1, l * 1.2, 2.6, C[1]) + wave(525, a, l * 1.5, 4.4, C[2]);
const front = '<path fill="#260d11" d="M0 700V596Q210 562 420 590T800 580V700z"/>';
const dots = (n, f) => { let s = 7, o = ''; const r = () => (s = s * 16807 % 2147483647) / 2147483647; r(); for (let i = 0; i < n; i++) o += f(r(), r(), r()); return o; };
const stars = n => dots(n, (a, b, c) => a > 0.52 && a < 0.76 && b > 0.45 ? '' : `<circle cx="${(a * 800).toFixed()}" cy="${(b * 380).toFixed()}" r="${(0.8 + c * 1.6).toFixed(1)}" fill="#f6cfc1" opacity="${(0.25 + c * 0.5).toFixed(2)}"/>`);
const bowl = (x, y, w) => { const h = w * 0.55; return `<ellipse cx="${x}" cy="${y + h}" rx="${w * 0.75}" ry="${w * 0.1}" fill="#1b090c"/><path fill="#a5533f" d="M${x - w} ${y}C${x - w} ${y + h * 0.9} ${x - w * 0.5} ${y + h} ${x} ${y + h}S${x + w} ${y + h * 0.9} ${x + w} ${y}z"/><path fill="#7d3a32" d="M${x + w * 0.1} ${y + h}C${x + w * 0.6} ${y + h} ${x + w} ${y + h * 0.8} ${x + w} ${y}H${x + w * 0.5}C${x + w * 0.5} ${y + h * 0.6} ${x + w * 0.4} ${y + h * 0.9} ${x + w * 0.1} ${y + h}z"/><ellipse cx="${x}" cy="${y}" rx="${w}" ry="${w * 0.16}" fill="#d98a68"/><ellipse cx="${x}" cy="${y + 2}" rx="${w * 0.92}" ry="${w * 0.125}" fill="#4a1d1f"/>`; };
const house = (x, y, w, h, lit) => `<path fill="#2f1115" d="M${x} ${y}V${y - h}l${w / 2} ${-w * 0.42}l${w / 2} ${w * 0.42}V${y}z"/>` + (lit ? `<rect x="${x + w * 0.38}" y="${y - h * 0.72}" width="${w * 0.24}" height="${w * 0.28}" rx="2" fill="#ffbf9f"/>` : '');
const SCENES = {
  ocean: () => `<path fill="${C[0]}" d="M0 400H800V700H0z"/>` + dots(26, (a, b, c) => `<rect x="${(500 + (a - 0.5) * (90 + b * 190)).toFixed()}" y="${(406 + b * 110).toFixed()}" width="${(18 + c * 50).toFixed()}" height="3" rx="1.500" fill="#d98a68" opacity=".55"/>`) + wave(470, 9, 55, 0, C[1], 1) + wave(525, 13, 80, 1, C[2], 1) + wave(590, 15, 115, 2, C[3], 1),
  rain: () => land(26, 90) + front + dots(90, (a, b, c) => `<path stroke="#f0b9a8" stroke-width="1.600" stroke-linecap="round" opacity="${(0.12 + c * 0.3).toFixed(2)}" d="M${(a * 840).toFixed()} ${(b * 640).toFixed()}l${(-5 - c * 5).toFixed()} ${(24 + c * 26).toFixed()}"/>`),
  space: () => stars(110) + `<circle cx="250" cy="860" r="440" fill="${C[1]}"/><path fill="${C[2]}" d="M250 1300A440 440 0 0 1-190 860A440 440 0 0 1 90 450A520 520 0 0 0 250 1300z"/><g fill="none" stroke="#b8664f"><path stroke-width="10" opacity=".75" d="M-80 640Q380 520 860 330"/><path stroke-width="3" opacity=".6" d="M-80 664Q390 544 860 352"/></g>`,
  piano: () => stars(24) + land(40, 130) + front,
  bowls: () => stars(16) + wave(440, 10, 160, 1, C[0]) + `<path fill="${C[2]}" d="M0 520H800V700H0z"/>` + bowl(600, 470, 130) + bowl(395, 510, 76) + bowl(268, 532, 46),
  box: () => stars(46) + land(30, 120) + [[40, 60, 52, 1], [120, 76, 70, 0], [330, 64, 50, 0], [420, 84, 78, 1], [530, 58, 46, 1], [640, 80, 64, 0], [735, 60, 50, 1]].map(([x, w, h, l]) => house(x, 600, w, h, l)).join('') + front,
  brown: () => wave(430, 20, 170, 0.4, C[0]) + wave(480, 24, 210, 2, C[1]) + wave(535, 22, 260, 3.6, C[2]) + wave(600, 14, 300, 5, C[3]),
  train: () => stars(26) + land(34, 110) + `<path fill="#1b090c" d="M0 566H800V574H0z"/>` + [60, 250, 440, 630].map(x => `<rect x="${x}" y="508" width="182" height="50" rx="8" fill="#8a4138"/><rect x="${x}" y="540" width="182" height="18" rx="6" fill="#5b2727"/>` + [14, 56, 98, 140].map(w => `<rect x="${x + w}" y="518" width="28" height="16" rx="3" fill="#ffbf9f"/>`).join('') + [30, 152].map(w => `<circle cx="${x + w}" cy="560" r="8" fill="#1b090c"/>`).join('')).join('') + `<path fill="${C[3]}" d="M0 574H800V700H0z"/>`
};
function draw() {
  if (drawn === set.style) return; drawn = set.style;
  $('scene').innerHTML = `<defs><linearGradient id="sky" x2="0" y2="1"><stop offset="0" stop-color="#2a0f14"/><stop offset=".62" stop-color="#8c4138"/></linearGradient></defs><rect width="800" height="700" fill="url(#sky)"/><g id="moon"><circle r="118" fill="#ffbf9f" opacity=".07"/><circle r="84" fill="#ffbf9f" opacity=".1"/><circle r="56" fill="#ffbf9f"/><g fill="#eda283"><circle cx="-18" cy="-14" r="12"/><circle cx="14" cy="16" r="16"/><circle cx="24" cy="-22" r="6"/><circle cx="-22" cy="22" r="6"/></g></g>` + SCENES[set.style]();
}
function moon() {
  const x = Math.min(1, pos / (endAt === Infinity ? 8 * 3600 : endAt));
  $('moon').setAttribute('transform', `translate(${(500 + 40 * x).toFixed(1)} ${(265 + 235 * x * x).toFixed(1)})`);
}
show();

window.__sleep = { get info() { return { state, pos, endAt, cur: cur && { t0: cur.t0, len: cur.len, final: cur.final, at: cur.el.currentTime }, next: next && { t0: next.t0, len: next.len, final: next.final }, audible: els.filter(e => !e.paused).length }; }, seek(s) { if (cur) cur.el.currentTime = s; } };
// ---------- install ----------
// Android and desktop Chrome hand us a real install prompt. Everywhere else the
// person has to use the browser's own menu, so show the steps for their phone.
const installed = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const embedded = (() => { try { return window.top !== window; } catch { return true; } })();
if (!installed && !embedded) {
  const ua = navigator.userAgent, ios = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
  let offer = null;
  $('installIos').hidden = !ios; $('installAndroid').hidden = !/Android/.test(ua);
  addEventListener('beforeinstallprompt', e => { e.preventDefault(); offer = e; $('installNow').hidden = false; $('installAndroid').hidden = true; });
  addEventListener('appinstalled', () => { $('installNow').hidden = $('installAndroid').hidden = true; });
  $('installNow').onclick = async () => {
    if (!offer) return;
    const o = offer; offer = null; $('installNow').hidden = true; // a prompt can only be used once
    await o.prompt();
    if ((await o.userChoice).outcome !== 'accepted') $('installAndroid').hidden = !/Android/.test(ua);
  };
}
if ('serviceWorker' in navigator && !embedded && (location.protocol === 'https:' || location.hostname === 'localhost')) try { navigator.serviceWorker.register('sw.js').catch(() => {}); } catch {}
}
