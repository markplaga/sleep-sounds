# Sleep sounds

Generated music to fall asleep to, made for noise-cancelling headphones. Eight
styles, a sleep timer with a three-minute fade, and playback that carries on
with the phone locked. No build step, no dependencies, no recordings.

Run it: `python3 -m http.server 8000`, then open http://localhost:8000.
Install it: https://markplaga.github.io/sleep-sounds/ then, on iPhone, Safari, Share,
Add to Home Screen; on Android, the Install app button. Works offline after the
first visit.

| File | Purpose |
| --- | --- |
| `synth.js` | The synthesizer: styles, notes, noise beds, reverb. Runs in a Worker |
| `app.js` | Playback, timer, lock-screen controls, screen |
| `tools/check.js` | `node tools/check.js [folder]` checks every style's level, peaks and joins, and optionally writes WAVs |

To add a style: an entry in `STYLES` in `synth.js`, and one each in `STYLES`
and `SCENES` in `app.js`.
