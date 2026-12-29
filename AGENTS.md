# Agent brief — Noodles (a mobile Ableton-style DAW)

This file is the current source of truth for whoever (or whatever) works on the code.
Read it fully before touching anything; then read `ROADMAP.md`. The other root docs
are history — see "Stale docs" below so they don't mislead you.

## What this is, in one paragraph

A mobile-first, browser-based DAW built in Ableton Live's idiom: a Session clip grid, an
Arrangement timeline, per-clip editors (chord blocks, a drum-rack step sequencer, a
scale-snapped piano roll), a mixer, and simple devices. It is deliberately **scale-aware**
— pick a key + scale and you can't play a wrong note — which is both the "learn by playing,
no lessons" goal and Ableton Live 12's own direction. The mandate from the builder: take
Ableton's real UI and functionality and translate it to a thumb, keeping it **simple,
educational, fun, and powerful** — steal Ableton's interaction model (grid, launch-and-loop,
direct drag, scale-awareness, one-tap transforms), never its density. Big touch targets,
progressive disclosure, magic on one tap, always in key.

The whole thing lives at the repo root (Vite + Tone.js + vanilla DOM/CSS). It runs on the
builder's phone over the LAN. **Target device: Galaxy A16 5G** (MediaTek Dimensity 6300,
entry-level) — performance is a first-class constraint, not an afterthought.

## Run it

```bash
npm install
npm run dev -- --host          # iteration; open the printed Network URL on a phone
```

For a real read on performance, use the production build, not the dev server:

```bash
npm run build && npm run preview -- --host
```

The dev server ships unbundled ES modules + unminified Tone.js; on the A16's little cores
that parse/waterfall cost is large and misleading. Judge speed on the prod build.

The prod build is also a **PWA** (`vite-plugin-pwa`, config in `vite.config.js`): installed,
it runs standalone with no browser chrome and works with no network at all — the service
worker precaches everything including the 24 drum WAVs (36 entries, ~1.2 MB). The app has
zero external requests, so offline is total, not partial. `npm run icons` regenerates the
clip-grid home-screen icons into `public/icons/` (only if the mark or track colors change).
Service workers do not exist on the dev server — test install/offline on `preview`.

**Updates** (registration is hand-rolled in `src/main.js`, not `injectRegister` — it needs
`updateViaCache:"none"` because Pages serves `sw.js` with `max-age=600`): a new build
installs in the background, and the app swaps the running page **only when nothing is at
stake** — `userTouched` (set by the first sound via `ensureStarted` and the first edit via
`pushUndo`) gates the `controllerchange` reload, so an untouched cold launch silently
becomes the new version while a jam is never interrupted. A skipped swap surfaces as a
pull-only "new version ready · restart" row in the ? page and lands on the next launch
regardless. Both promises are receipted by `.tmp/dbg-pwa-update.mjs`, which builds two
versions and swaps them under a live browser.

## Verify — read this, it's the load-bearing workflow

There is **no test suite** and the UI only makes sense on a phone-sized touch screen. Every
change in this project was verified by driving the running dev server with **headless Chrome
(puppeteer-core)**: interact via DOM selectors and synthetic pointer events, screenshot to
"see" the result, assert DOM state, and catch runtime throws with `page.on('pageerror')`.

A green `npm run build` only proves it compiles — it does **not** prove Tone.js/DOM run
without throwing. Always build **and** headless-smoke before you claim something works.

Minimal template (google-chrome is at `/usr/bin/google-chrome`; run the dev server first):

```js
import puppeteer from "puppeteer-core";
const b = await puppeteer.launch({
  executablePath: "/usr/bin/google-chrome",
  headless: true,
  args: ["--no-sandbox", "--use-gl=angle", "--use-angle=swiftshader",
         "--enable-unsafe-swiftshader", "--mute-audio"],
});
const p = await b.newPage();
await p.setViewport({ width: 390, height: 800, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
const errs = []; p.on("pageerror", e => errs.push(e.message));
await p.goto("http://localhost:5177/", { waitUntil: "networkidle2" });
await new Promise(r => setTimeout(r, 500));
// interact: p.$$(".clip.filled"), (await p.$$(...))[i].click(), p.mouse.*, p.evaluate(...)
// assert:   const n = (await p.$$(".arr-lane[data-track=bass] .arr-clip")).length;
await p.screenshot({ path: "shot.png" });
console.log("errors:", errs.length ? errs.join("|") : "none");
await b.close();
```

Then Read the PNG to inspect the UI. Audio can't be heard headlessly — verify sound
logic by reading state, and lean on the builder for on-device audio/feel checks.

## Architecture

Six files under `src/` + `index.html`. Keep the boundaries: model is pure data + theory, audio is the
Tone.js graph, main is all UI/interaction, circle is the one carved-out view (a canvas
projection of the model, wired by main), store is localStorage that never throws (use it, never the
bare global: a browser that blocks storage used to get a blank page), index.html is the shell + CSS.

**`src/model.js`** — pure data and music theory, no DOM, no Tone. The `song`:

```
song = {
  tempo: 92, key: 0 /*0..11, 0=C*/, scale: "major", swing: 0.16 /*0..1*/,
  scenes: [ Scene ],
  arrangement: { harmony:[Clip], drums:[Clip], bass:[Clip], melody:[Clip] },
  loop: { on:false, start:0, len:4 },
}
Scene = {
  tag: "A",                                 // unique past H: A2, B2, …
  harmony: [degreeIdx | {pcs,inv} × N],     // one chord per SLOT; a slot is a bar,
  harmonyRate: 1,                           //   or half a bar when harmonyRate is 2
  drums:   { kick:[vel×16], snare, hat, open, clap, perc },  // open = ringing hat,
                                            //   choked by a closed hit; perc = shaker family
  melody:  [ [{midi,len,vel}...] | null × 16 ],  // scale-snapped note stacks
  bass:    [ [{midi,len,vel}...] | null × 16 ],
}
Clip = { scene: sceneIndex, start: bar, len: bars, off?: bars }   // references a scene's clip for
                                            //   that track; `off` = where in the scene it starts
                                            //   reading. Overlaps: the later one in the list sounds
```

Scale-awareness lives here: `CHORDS` is an exported **live binding** (a `let`, not a `const`)
rebuilt by `setScaleContext(key, scaleName)` — the seven diatonic triads are derived from the
key + scale, with correct roman-numeral case and names spelled by degree-letter arithmetic
(seven letters per key, so F♯ major's seventh chord is E♯dim; `spellScalePc`/`noteName`/
`spellChordTones` carry the same law to chord tones, roll labels, and the staff). Harmony is
stored as **scale-degree indices or borrowed `{pcs}` entries** (DECISIONS D13) resolved
everywhere through `harmonyChord`, so it follows a key/scale change for free — borrowed pcs
transpose alongside bass/melody — (plus a per-scene `harmonyOct`, ±1,
applied at playback after voice leading so chord continuity stays register-independent).
Circle-of-fifths theory (station math, signatures, mode offsets, `keyDisplayName`) lives
here too. `scaleNotes(base, rows)` and
`snapToScale(midi)` drive the piano roll. `SCALES` has major/minor/dorian/phrygian/lydian/
mixolydian (all 7-note, so 7 chords each). Also here: `voiceLead` and `chordVoicing` (the
pad's heard voicing — triad voice-led, seventh and one color tone placed rub-free; playback,
the staff painter and `npm run probe:music` all call it, D32), `sharedTones`, `euclid`,
the drum-voice metadata, the per-mode progression decks the dice deals from, and `makeSong` /
`makeScene` / `cloneScene` / `arrangeLength` / `clipAt` / `clipBar`.

**`src/audio.js`** — `createAudio(song)` builds the Tone.js graph and returns the transport
API. The one rule that matters: **`buildGraph()` is the only place the signal chain exists.**
The live context and `renderOffline` (WAV export) both call it — never fork the chain.
Since D20 there is no grade split at all: live and export build the identical full chain
(D15's lightened live grade is repealed at the builder's order — "same sound live as
exported"). The only construction flags left are `meters` and the `withVerb`/`withEcho`
return-skipping, which change cost, never sound. Topology: per track a preset **trim** Gain and
`Tone.Channel` (drums skip the per-track input compressor; they already get parallel
compression), reverb + echo sends whose returns ride the kick-sidechain duck along with
everything melodic (a wet tail must pump with the dry mix, not fill the pocket), a drum bus
with a parallel compressor (the dry half delayed by the compressors' exact whole-sample
lookahead), and a master section (trim → 18 Hz rumble HP → +2 dB low shelf at 100 →
asymmetric saturation, its dry/wet folded into one 2x-oversampled curve → DC block → soft
clip → glue drive → glue compressor → ceiling drive → soft-knee ceiling at 4x; every stage
unity at the origin — `npm run audit` is the gate and the constants in audio.js carry their
measurements). The room is one AudioWorklet (`NoodlesRoom`, D35): four input diffusers into
an eight-line Hadamard feedback delay network, mono, RT60 2 s, voiced and level-matched to
the comb bank it replaced, which stays as the fallback where AudioWorklet is missing. Its
module has to be in a context before the room builds, so offline renders go through
`offlineRender` (Tone.Offline with the module loaded first), and harnesses that build graphs
use `window.__noodlesOffline`. The echo's repeats darken through a lowpass in its loop. The bus is editable like a
track device: tapping the Master strip in the mixer opens a four-knob editor
(level/juice/weight/glue over `audio.setMaster`), defaults equal the compiled constants,
edits render in exports and ride project save/load. The graph is native nodes (D31): Tone
keeps the transport, the clock and Params, and every node that is more than a thin wrapper
has been rebuilt from the native parts, because Tone's Signals are ConstantSourceNodes the
render thread pulls every quantum and a connected biquad param goes sample-accurate. A
melodic note is an OscillatorNode + envelope GainNode made for that note and gone when it
ends (`VoiceLayer` per corner with a polyphony cap and steal-by-restrike, `MonoVoice` for
the halo and root hint), writing Tone.Envelope's exact automation; there are no pools. Every
filter is a `Tone.BiquadFilter`; chorus/phaser/tremolo/auto-filter/echo/drive are
`NativeFx` classes with Tone's parameter math. Harmony = saw pad (a 0.05 Hz breath on its
cutoff: the param holds the center, an oscillator swings it, `setPadSweep`) + mono halo + a
highpassed root hint; bass and lead are voice layers behind shared filters (each bass
corner drives its own voices before its morph weight, D33); the kit is
MembraneSynth kick + filtered-noise snare/hat/clap, out of the graph while the sample bank
plays. Each track's device is a
**morph**: four synth layers (one per preset corner, oscillator + envelope fixed) crossfaded
by a patch `{x, y}`: bilinear weights with a 0.18 floor taken off and renormalized
(`morphGains`, D33), so every point is one continuous sound; shared tone controls blended,
the post-comp trim blended by the loudness each corner brings (`blendTrim`). Notes strike
only the corners carrying weight, except while that track's Sound sheet is open
(`audio.setMorphLive`) or a recorded x/y ride plays, when they strike all four so a drag
fades a held note in rather than out. Drums morph by blending kit scalars directly. Plus one **color** insert per track
(crush/phase/trem/wob; drums allow crush only, and crush runs at half depth on the melodic
tracks) with amount + motion, motion rates tempo-synced. Preset *names*
are the corners, and the old preset API snaps to them and reads back the dominant one. The
corner tables carry **measured** gain trims and the morph space inherits them. Run
`npm run calibrate` before and after changing corners, colors, or the chain; per-track
spreads (corners AND space table) must stay ≲2.5 dB or randomizing sounds starts randomizing
the mix. One `Tone.Loop("16n")` clock drives both Scene looping and Arrangement
playback, emitting UI events through the rAF visual pump (`scheduleVisual`, latency-
compensated against the audio clock) → `onVisual`. Public API:
`init/play/playAgain/stop/leave/playing`, `launchScene`/`launchClip` (next bar line, D41),
`playArrangement`/`setArrangePos`/
`enterArrangement`, `setTempo`/`setSwing`, `preview`/`previewHit`/`previewNote`, mixer
`mix`/`setMix`/`resetMix`/`setVol`/`setPan`/`setSend`/`setEcho`/`setMute`/`setSolo`/
`trackMuted`/`anySolo`/`meter`, preset getters/setters
per track, `onVisual`, and `renderOffline(soloTrack)`. **Engine state is audio.js's to own
and main.js's to read** (D30): the mixer strip paints from `audio.mix(track)` and the sound
sheet from `audio.patch(track)`, neither keeps a private copy, and `MIX_DEFAULTS` plus the
fader range live here with the channels they drive. What "muted" means once solo is in play
is stated once, as `trackMuted` — the channel gates, the grid's dimming, the session-record
mute lane and the export's `audible()` all ask it rather than re-deriving it. Context is created with
`latencyHint:"playback"`, `lookAhead: 0.25`, and `updateInterval: 0.05` (pinned — Tone
otherwise derives it as lookAhead/2 and the scheduler tick quietly coarsens to 125 ms) —
scheduling runs on the main thread, and on little cores a janky frame under 0.1 s of
headroom becomes an audible gap. The lookAhead is for the transport only: interactive
triggers (previews, pad rides, stop) schedule at the immediate clock via `tapTime()`,
because `Tone.now()` adds the lookAhead and a quarter-second-late tap reads as a broken
instrument. Don't wrap a
custom-sampleRate native AudioContext in Tone.Context: it throws stackless
InvalidStateErrors somewhere inside Tone (tried for the 48k→44.1k saving, reverted).

**`src/circle.js`** — the circle of fifths, opened from the footer's KEY button:
a canvas wheel where majors ride the outer ring, relative minors the inner, and the
current key's seven diatonic chords light up as a contiguous function-colored sector
(vii° is the thin sliver on the sector's clockwise edge). It is a pure view over
`song.key`/`song.scale` and `CHORDS` — tap a wedge to sound its chord (voice-led,
immediate clock), hold for the diatonic extension bloom (7/9/sus4/sus2) with names
in the center hole, drag across wedges to strum, drag the rim to change key (the
sector slides around a fixed wheel; accidentals light up in arrival order during
the drag). The sheet's ● arms writing: a clean tap then replaces the chord being
heard in the playing clip, bar-quantized because harmony is one chord per bar.
Playback chords draw a fading trail whose segment weight is the shared-tone count.
Out-of-sector taps audition borrowed chords, and armed they store `{pcs}` entries
(D13). The white knob on the home wedge is the front door: drag it to another
in-sector wedge and the mode renames without moving a note (degrees re-index; a
stationary grab is a plain tap). Rendering is a cached static layer plus rAF only
while open and animating; theory helpers (station math `pc·7 mod 12`, signatures,
`keyDisplayName`, diatonic extension intervals) live in model.js.
`window.__noodlesCircle` exposes geometry for the harnesses (the key sheet's
instance only); design reasoning and the bank are in `DESIGN-CIRCLE.md`. The
component mounts twice: the key sheet (full size, ● arm gates clip writes) and
the chord editor (small, always armed, `strumWrites` on — a drag across wedges
paints bars in a row while the selection walks forward). The editor stacks the
wheel under the engraved grand staff (all in main.js, one module painter,
`paintChordStaff`): treble + bass with notes routed by ledger economy, real
clef outlines, note letters inside the heads, the chord slots aligned under
the engraving's bar columns, and the voice-leading threads drawn between
the noteheads themselves (held tones gold and level, moving voices sloped;
the old separate strip is deleted — `DESIGN-STAFF.md`). The old seven-block
picker is gone; the wheel is the palette. The
footer's KEY button draws a live mini-wheel compass (sector arc + front-door
dot, `drawKeyGlyph`).

**`src/main.js`** — all UI and interaction, vanilla DOM (no framework). It builds: the
transport (pinned **play + undo + redo** that never scroll and sit above any open editor,
then BPM ±, KEY + scale picker, GROOVE, Session|Arrange toggle, Mix, +); the Session clip
grid; the Arrangement timeline (bar ruler, track lanes, clips, playhead, loop brace); the
bottom-sheet editors (chords / drum rack / piano roll — the piano roll has note length,
a velocity lane, and one-tap Transforms: Arp/Oct/Humanize/Random/Clear); and the mixer sheet
(faders/pan/send/meters + kit picker + synth cutoff/decay). Undo/redo is **whole-session
snapshots** — `{ song, mix, devices, master }`, not the song alone, so one ↶ puts a whole dice
roll back, sounds and sends included (D30). **Every knob is an undo point**, coalesced to one
per drag by `knob()` itself (snapshot on pointerdown, commit on pointerup only if the value
moved); mute/solo, the resets, the morph pad, colour chips, bank/source switches, the
per-track sound dice and the one-shot pins push one each. `restoreSnap` diffs the engine
trees and only re-pushes a track that actually moved, so undoing a note costs what it always
did, and `commitUndo` — not `pushUndo` — is what marks the session touched, so a
gesture-only session is never mistaken for an untouched one. `refreshAll()` re-renders everything after
a key/scale change or an undo (and re-applies `setScaleContext`). Anything that adds, moves or
removes scenes ends in `followScenes(to)`, and anything that swaps the whole song in
`startFromTheTop()`: the engine keeps its own scene index per track, and one pointing at a scene
that's gone plays silence. The song **autosaves** (`noodles:autosave`) once touched and reopens on
the next visit; clear that key to get a cold open while testing (D36). An undo redraws the open
sheet instead of closing it when its opener set `sheetAgain`; `editor.keep` carries the selected
chord, the picked lane and the scroll position across that redraw (D37). Key and scale changes go
through `moveKey` in the model, never a loop over steps: lanes run to 64. Every song from outside
(file, MIDI, autosave) goes through `normalizeSong` in `applyProject`; a new song field needs a line
there. Exports of the grid are an arrangement written by `gridArrangement` and rendered like any
other (D38).

**`index.html`** — the dark Ableton-style CSS and the shell: `#transport`, `#session`,
`#arrangement`, `#scrim`, `#sheet`. Colors are per-track. `vite.config.js` targets `esnext`.

## What works today

Six drum voices — kick, snare, closed and open hat, clap, perc — across both banks
(synth kit params, 24 generated one-shots) with a real hat choke: a closed hit ends a
ringing open one on every path, live, preview, and offline render. Harmony scenes run
one or two chords per bar (the editor's ×2 toggle; `harmonyRate` in the file), so a
ii-V sharing a bar and the anticipated change survive import and playback. The groove
slider reaches 1.0 (a full triplet-feel third of a 16th; the engine always could — the
UI stopped at 0.6). **MIDI import**: the File panel loads a `.mid` directly (header
sniff, not extension) — parts fold onto the four tracks, loose percussion is placed by
measuring which lane loses the fewest hits, and an on-screen ledger reports fidelity
and anything the grid could not hold. `src/midi.js` is the canonical importer;
`woodshed/tools/mid2noodles.mjs` shims it for the CLI.

Session clip grid with launches on the next bar (D41), per-clip launch modes (loop/one-shot) and
follow-actions; Arrangement timeline with drag-move, edge-resize, split, duplicate, delete,
cross-track drag, a loop brace, and a gliding playhead; session-record (arm ● and your
scene launches AND your M/S mute moves get written into the arrangement bar by bar — the
hatched bars replay silent in playback and every export); four clip editors, each with a
velocity lane; vertical mixer strips (fader, pan, reverb + echo sends, live meters with peak
hold, preset pickers); loudness-matched device presets per track; randomized-but-balanced
cold open (key, scale, tempo, presets, magic scene — since D24 the vibe also rolls a comp
gesture for the pad, groove-weighted sound hires per melodic track, a melody character,
baked send rides, and a touch of humanize; since D34 every roll is two looping scenes, A and
a B that departs from A's opening chord and moves its drums and bass player together, with
hires that can play the part and a bass that can lock to the kick) plus a 🎲 button that
rerolls it all;
the chop deck (melody's second source: load any sample, sliced at hits or grid,
piano-roll rows become slices, upper rows replay at double speed); stored chord
extensions (arm ● and release the bloom on a pad — diatonic 7ths keep their function
color, only visitors go violet); a FEEL slider (per-hit timing drift, live = export);
roll staffs over the note editors (treble for melody, drawn F clef for bass,
noteheads on the step grid, rows spelled per key and tinted by degree hue); the
motion-lane picker on every velocity lane (draw captured rides per step, bar chips,
✕ clears); dares (a text line riding project files, banner on load — D14 note);
device memory for user one-shots and the chop kit (IndexedDB, restored at boot);
global Key + Scale via the playable circle of fifths (the whole app transposes and
re-snaps in key; keys and every note name wear their honest per-key spelling — E♭,
not D♯, and F♯ major's E♯; borrowed chords store as violet `{pcs}` entries and the
front-door knob re-modes without moving a note); the chord editor's engraved grand staff with
on-staff voice-leading threads, rung chips (triad · 7 · 9 · 11 · 13 · sus4 ·
sus2 — the model's `ladderPcs`, the same stacks the wheel's bloom writes) and
inversion chips; send rides (verb/echo knobs on the Sound sheet, captured by
● ride into motion lanes, mixer state as the restore base — D16); the export
sheet's Staff PNG (the same painter, engraved to a shareable plate);
one-tap Transforms;
undo/redo, with the editor open or closed; groove/swing; WAV export (master + four stems, of the
scene you're on, every scene in order or the arrangement, plus a seamless loop render when
the arrangement loop is set) with a real progress bar, through the same full chain live playback runs (D20: one
grade, no split) — handed back as
tap-to-save buttons because a long render outlives a phone tap's transient activation;
autosave, and the next visit opens on the last song (D36); project save/load to file and
localStorage; a screen wake lock while playing or rendering; a clean stop when the app is left
(`audio.leave`, D40); GitHub Pages deploy on push.

## What's next (priority order — from `ROADMAP.md`)

The drum-sample loader shipped: four bundled sample kits (street/warm/dusty/808, generated
by `npm run samples` into `public/samples/`, ~410 KB) play by default as morphable corners,
with per-voice pins and user-loaded local WAVs (session-scoped; a persistence story for user
samples is an open fork — IndexedDB vs project-file embedding). Remaining browser ideas:
more bundled kits/characters, and melodic sample sources.

Plus tier-2 performance work listed in `ROADMAP.md` (diff-based cell repaints, precompute
`color-mix()` into CSS custom properties, snapshot undo only on committed change, lazy meters).

## Constraints and gotchas (learned the hard way)

- **Offline / strict CSP.** No external assets, CDNs, fonts, or network fetches — everything
  must be bundled or user-provided. That is *why* the drums are synthesized (samples can't be
  fetched here), and why the sample loader has to take **local files the user picks**, not URLs.
- **Low-end phone is the target.** Node count in the audio graph and CSS/DOM repaint cost are
  the enemies. Avoid: rebuilding the world on a continuous gesture (pinch/drag), `box-shadow`
  blur on frequently-toggled cells, per-move `color-mix()` recompute, layout-property
  animation (`width`) instead of `transform`. An adversarial investigation confirmed the
  **stack is fine — the implementation is the bottleneck**; optimize, don't switch stacks.
- **The transport must always be reachable.** Play/pause (and undo/redo) are pinned top-left in
  `.tleft`, never scroll off, and float above the editor scrim (z-index). Don't regress this.
- **Scale-aware is the core.** It's the "can't-make-it-wrong" promise and the Ableton-12 idea.
  Harmony is degree-based (follows key/scale automatically); bass/melody transpose + re-snap on
  key change. Keep every new note-producing surface scale-snapped by default.
- **The render thread is the budget that crackles (D31).** Every 2.67 ms quantum must render
  in under 2.67 ms on a core several times slower than a desktop's. Don't put a Tone node
  that is more than a wrapper into the live graph: Tone.Synth/PolySynth, Tone.Filter,
  Tone.LFO and the Tone effects all carry ConstantSourceNodes that render every quantum,
  sounding or not, and drive native params through connections that force Chrome's
  per-sample paths (an idle pooled Tone voice cost as much as a sounding one; a static
  Tone.Filter 3.5x a native biquad). Build voices per note (`VoiceLayer`/`MonoVoice`),
  filters as `Tone.BiquadFilter`, effects as `NativeFx`; nothing connected may sit idle.
  Native wrapper nodes (from `g.raw`) connect into Tone nodes via `inputOf()`, never
  directly. `npm run probe:render` is the gate: same seeded songs, render ms per second.
- **Modern-browser features in use:** `structuredClone`, CSS `color-mix()`, `esnext` build
  target. Fine for the target phones; don't add polyfills.
- **Two gates before claiming anything works:** `npm run smoke` (headless Chrome drives the
  core flow of launch, editors, record, export, and dice, and fails on any page error; it
  also holds the D30 undo contract — a roll must be undoable whole, and a mixer move must be
  its own undo point — and the D31 voice invariants: under the caps while playing, and zero
  voices once a stop has rung out, which is the check a leak cannot pass) and,
  if you touched the audio chain or presets, `npm run calibrate` (renders every preset
  through the real graph and prints RMS/peak tables; read the stem spreads against the master
  row, which stays ~1 dB). A green `npm run build` proves nothing about runtime.
- **Touching the master chain gets a third gate: `npm run audit`.** It renders through the
  real `buildGraph` and measures what the chain DOES against what its constants say — spec
  compressor makeup, per-stage gain and slope, 60 Hz harmonics vs level, bus alignment,
  stereo width, BS.1770-4 LUFS, and 4x true peak — with a meter self-test up top that must
  pass before its numbers mean anything. Constants in `audio.js` are commented with the
  measurement they came from; if you change one, re-run this and update the number. Add
  `-- --program` for a fast LUFS/true-peak-only loop, `-- --quick` to skip the dice section.
- **`window.__noodles`** (`{ song, audio, applyProject }`) and **`window.__noodlesGraph`**
  (`buildGraph` itself, so the audit measures the real chain) back the headless harnesses.
  Not a public API, but keep them working; smoke, calibrate, and audit depend on them.
  `audio.voiceStats()` is the voice scoreboard smoke reads (voices alive, sounding, caps;
  `idle` is zero by construction since D31). **`npm run probe:render`** is the render-thread
  receipt: it plays the built app, traces the audio render callbacks, and prints render ms per
  wall second and the slowest quantum for a seeded cold open and dice rolls (`--rolls`,
  `--listen`, `--seed`). **`npm run probe:music`** rolls thousands of songs through model.js
  (no browser) and measures the notes: diminished chords per mode, voicing span and top-line
  motion, bass register, melody register, and minor-second rubs against the sounding pad; its
  "deal" section reads the whole roll (scene structure and follow actions, B against A, bass
  against kick, phrase endings, sound/part pairings, and the size of the possibility space).
  Both print evidence and assert nothing — read them before and after, like calibrate.
- **All three harnesses boot through `scripts/preview.mjs`** — don't re-copy `startPreview`,
  which is how the same teardown bug came to live in three files at once. `npm run preview`
  is a shell that spawns vite as a grandchild, so the child is spawned `detached` and stop()
  signals the whole process group; without that the harnesses hung after their last
  assertion (the grandchild held the inherited stdout pipe open, so Node's event loop never
  drained) and left an orphaned server per run holding its port.

## Stale docs — read for philosophy, not for what to build

`HANDOFF.md`, `CLAUDE.md`, `DECISIONS.md`, `RESEARCH_FINDINGS.md` are from the project's
**original** concept: a playful, glowy "living-light" sketchpad (Pixi + bloom, three
zoomable playgrounds). That aesthetic and paradigm were **dropped** after the builder clarified
they wanted literal mobile Ableton. Keep from those docs: the design philosophy (learning
through play, can't-make-it-wrong, no gamification), and the research (Ableton Note, Hooktheory
scale-degree color, Euclidean rhythm, ZUI). Ignore: the living-light visuals, the Pixi stack,
the fractal-zoom paradigm, the `DECISIONS.md` platform calls. The current truth is the
app at the repo root + `ROADMAP.md` + this file.

## How the builder works

Fast, hands-on, wants to *see* results — send screenshots, not descriptions. Values blunt
honesty about what's actually verified versus assumed. Prefers momentum over check-ins; make
the obvious call and surface only real forks. Ship a change, verify it headlessly, show it.
