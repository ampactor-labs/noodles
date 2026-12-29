# Decisions

Running log of the forks the handoff (§8.2) says to surface rather than bury. Each entry is a *provisional* call — the reasoning is here so the builder can overturn it, not just read a verdict. Ratified means "we talked it through and agreed"; provisional means "my recommendation, not yet argued against."

## Ratified 2026-07-08

### D1 — Ableton Link forces native (or a native bridge) eventually

Link is UDP multicast on the LAN. A sandboxed browser cannot join a Link session — no PWA, no exception. So use case 2 (backing track through the room speakers, synced to a real instrument) is structurally unavailable on the web path.

This does not block v0: the harmony cold-open needs no Link. But it settles part of the long-game platform question in advance — the build that serves use case 2 has to be native, or ship a small native Link helper the web app talks to. Recorded now so it is a chosen constraint, not a surprise found at port time.

### D2 — v0 stack is JS + Canvas + Web Audio; Sonido stays out of v0

The riskiest assumption is feel (handoff §7), and the feel risk lives almost entirely in the touch/gesture/animation layer, not the synth. So prototype in the stack that iterates fastest on gesture: Canvas (Pixi or raw) plus Web Audio, the `celezdial-selekta` lineage already in the repo neighborhood (Vite + Tone.js).

Reusing Sonido in v0 would couple the one variable we are trying to isolate (does the gesture feel good) to two unproven-for-this-purpose decisions: the Rust/WASM toolchain for the UI, and a GPU-tactile Rust UI framework (egui is wrong for a tactile instrument — it is immediate-mode and utilitarian; Makepad is plausible but unproven in our hands). Stack those later. Sonido is the port target once the interaction is validated, not the v0 substrate.

Note: Sonido already compiles to WASM and runs in a browser today (the live node-graph demo uses egui + `cpal` with the wasm-bindgen feature), so the reuse path is real — just not the fastest path to prove feel.

### D3 — Tonnetz is a deep zoom layer, never the cold-open interface

A Tonnetz orders adjacency by interval geometry, which is exactly what makes it easy to land somewhere dissonant. That violates Principle 4 (can't-make-it-wrong) for the non-musician on the couch — it rewards people who already think in intervals. So the cold-open surface is function-colored diatonic blocks where "next to" means "sounds good next," and the Tonnetz lives inside the harmony playground as something you pinch down into for voice-leading exploration. This is the handoff's own "deep structure to evaluate" placed at the right depth.

### D4 — The spark card is deferred out of v0

It is the one feature that fights the north star: a word-with-definition card is content arriving from outside the instrument, which is a push, and Principle 3 is "learning is pull, never push." The handoff already flags it as highest cheese-risk. It is also nowhere near the cold-open milestone. Cut from v0; revisit only if the instrument itself proves it needs a muse.

## Ratified 2026-07-10

### D5 — Automation is clip envelopes: 16-step motion lanes, gesture-recorded

The builder asked for automation (and Ableton warp) without overwhelming the casual user. The call: automation lives per scene per track as `scene.motion[track]` — a param name mapped to 16 values, the same step resolution as every other lane in the app. Capture is a performance, not an editor: arm ● in the Sound sheet, play, ride the XY pad or the amount/motion knobs, and only the params you touched get lanes. Playback schedules the morph ramps at transport time (sample-accurate against the heard beat); a scene with no lanes restores the base patch exactly once. Living in the scene means undo, project files, cloning, and offline render all carry automation for free. Deferred deliberately: send automation (needs a base-restore story against mixer state), lane *editing* UI (a param picker on the existing velocity-lane surface is the natural next step), and breakpoint curves (step lanes match the app's grid idiom; curves are DAW-density).

### D7 — The master gets a maximizer-style soft-knee ceiling

Kick transients were overshooting the limiter by up to +10 dB and hard-clipping at the DAC — an accident that read as "slam" but was really converter crunch. Per the builder's own mastering practice (iZotope maximizer with ~20% soft clip on professional mixes), the chain gains a ceiling stage between the makeup and the limiter: transparent below a -4.4 dBFS knee, tanh-saturating into a 0.98 ceiling above it, with a 0.25 pre-scale so ±4 of true amplitude lands on the shaper's curve instead of its clamped endpoints. Measured after: every master combo peaks at -0.2 dBFS with RMS within half a dB of before. The transient crack is now saturation, not clipping — decided, written down, and revertable by deleting one node.

### D6 — Warp is reframed as the chop deck; true time-stretch waits

Ableton-style warp is phase-vocoder stretching — heavy for the target phone, and worklets render silent inside Tone.Offline, which would break export-matches-app (the BitCrusher lesson). What made warp-era sample work joyful was mostly chopping against the grid, reordering, and repitching — and that maps to a noodles-native **chop deck**: load a WAV, auto-slice at transients or grid divisions, slices land on pads and sequence on the same 16 steps, per-slice repitch via playbackRate (native, cheap, offline-safe). If loops-that-follow-tempo is ever needed, stretch once at import into a pre-rendered buffer rather than in realtime. Agreed order: automation first, chop deck second.

## Ratified 2026-07-16

### D8 — The send returns ride the kick duck

The reverb and echo returns used to land on the master directly, so with a send up the wet
tail filled the exact pocket the kick-sidechain had just carved from the dry mix — measured
at a 2.8 dB median dip where the duck itself is -12 dB. Routing both returns through the
duck bus restores the pump: 10.5 dB median dip on the same probe (pad solo, verb at -8,
four-on-floor kick). This is the bass-music discipline (highpass the returns AND sidechain
them), and it costs nothing when sends are dry, which is the default. Revertable by
repointing two connects at `g.master`.

### D9 — The dice rolls archetypes, and it owns the sends

The global 🎲 used to roll wide timbre over one pattern archetype — same drummer, same
bass player, dry room, every roll. Now a **vibe** is rolled once per song: a groove
archetype (four-floor / backbeat / halftime / 2-step / minimal, each with its own kick
placement, hat grid, velocity personality, tempo band, and pocket range), weighted bass
behaviors, a melody built as a repeated-and-varied motif instead of uniform scatter,
weighted harmony families with rolled length (1/2/4 bars), and spice at low rates
(harmonyOct ±1 at 15%, a 12-step polymeter lane at 10%, a ✨b variation scene at 60% so a
good roll has somewhere to go). The groove hires the kit 60% of the time (808 → halftime,
garage → 2-step). About a third of rolls arrive **wet** — verb on pad and lead, echo on
lead, never bass/drums — which crosses into mix state: the builder called this fork, and
the contract is that the dice owns the *sends* (a dry roll resets them) while faders, pan,
and mutes stay the player's. Wet rolls are safe because the returns are highpassed and
ride the kick duck (D8). The design lesson applied: selection beats processing — roll
from curated archetypes with noise inside, not uniform noise over everything.

### D10 — Two grades, one chain: live plays lighter, exports render full — uniformly

The A16's perf overlay measured the audio thread starving on dense rolls (aud×0.92-0.99
while the main thread held 65-83 fps): the DSP floor, not the UI. Rather than a device
tier (breaks export-matches-app only on weak phones, needs measurement machinery and
mid-play switching), the builder chose a UNIFORM split: buildGraph gains an exportGrade
flag — the live graph runs half a Freeverb (four of its eight combs, same tunings and
dampening, level-matched makeup) and a 4-stage phaser instead of 10, while offline
renders keep the full chain. Everything feel-bearing — master stack, comps, duck,
morphing, levels — is identical in both grades. Measured: dry renders identical to
0.0 dB (a parked return is in neither graph), wet level-matched to 0.3 dB, phase level-
identical, with the live grade ~14% cheaper wet and ~20% cheaper under the phase color.
The invariant softens from "export sounds like the app" to "export sounds like the app,
plus mastering polish" — the same honest sentence on every device, which is the point.

## Ratified 2026-07-17

### D11 — The master gain structure is made honest; D7's ceiling is rebuilt as a real ceiling

A forensic audit (`npm run audit`, the harness added with this work) measured the master applying +19.9 dB of small-signal gain while the constants wrote down +5.5. The missing +14.4 dB came from three stages that hid it: Web Audio mandates an automatic makeup on every DynamicsCompressorNode (measured +5.60 on the glue, +6.41 per melodic input comp, +8.55 on the drum parallel) that no API reports; `tanh(x*1.2)/tanh(1.2)` self-normalized to +3.16 dB; and Tone's Distortion `wet` is an equal-power crossfade of two *coherent* paths, so wet=0.42 summed to +5.59 dB, not a 42% blend. That phantom gain is what justified a -20 dB threshold and parked the program on the ceiling at -4.8 LUFS with a crest of 6.3 — past the loudness-war line, no dynamic variety left. D7's ceiling wasn't a safety net; with +14 dB shoved through it, it was the main gain stage, taking -4.9 dB of crest in one pass.

The fix is structural, not cosmetic: every stage is unity at the origin by construction, and the only things that move the level are three constants that say a number out loud (bus trim, glue drive, ceiling drive). The spec makeup is measured and subtracted (`makeComp`); the saturation is our own curve with a real dry/wet mix and unity origin slope; the crossfade sums to unity. D7's `Tone.Limiter(-2)` is deleted — it was a Compressor with Tone's default 30 dB knee, a "limiter" whose knee spanned -17..+13 dBFS, contributing 0.02 dB for a 6 ms lookahead. The ceiling is now un-oversampled on purpose: a memoryless curve's own bound IS the sample-peak guarantee only when it isn't oversampled (a 4x clamp's reconstruction filter rings past the clamp — measured +0.27 dBFS out of a 0.78 curve), so the guarantee is arithmetic and CEIL carries true-peak headroom for the Bluetooth codecs of use case 2.

Four more findings in the same audit, all fixed and measured: (1) the app was mono — `Tone.Channel` defaults channelCount to 1 and its Panner forces channelCountMode "explicit", downmixing every track at the fader while the chorus/phaser/tremolo paid full CPU upstream for width that was summed away; set to 2. (2) The drum dry and parallel buses summed 6 ms apart (a compressor lookahead), a comb with its first null at 83 Hz straight through the kick — every bus is now delay-aligned to the 6.02 ms lookahead and the kick duck is scheduled against it. (3) The morph crossfade used equal-power weights on same-pitch, phase-locked layers that sum coherently, so the pad midpoint ran +3 dB hot; linear weights (which renormalize to unity amplitude) fix it, and the sample drum bank keeps equal power because its layers share only an onset, not a waveform. (4) The low-shelf-into-saturation trick for phone bass needed asymmetry to make the octave-up 2nd harmonic (tanh is odd, makes odd harmonics only); an asymmetric curve now does, with the DC it rectifies blocked *after* the saturation so the intended harmonic doesn't cancel against the symmetric stages downstream.

Measured end state (npm run audit): true peak from +5.1 to under 0 dBTP across the dice space, LUFS-I centered -10.3 (Ian Shepherd's measurements of the app's own references: Radiohead -9.9, Drake -10.2), crest recovered from 6.3 to ~9, per-stage gain model closing to 0.01 dB. The calibrate gate is re-baselined: stems now read wider because they pass mostly linear instead of through a 0.1 dB/dB squash — the ceiling was hiding the spreads, not holding them — while the full-mix master spread stays ~1 dB, which is the property the randomizer actually needs. Reverting is deleting the drive constants and restoring the old nodes; the audit harness stays regardless, because the whole lesson is that a chain you can't measure lies to you.

Left as an open fork, deliberately not chosen: the context sample rate. The `createAudio` comment claimed for a long time that it pinned 44100 to play the drum one-shots bit-exact and save ~8% DSP on 48 k phones, and it never did — `Tone.Context` takes no sampleRate option, so the option was accepted and dropped, and the app runs at the hardware's 48 k. Pinning it for real means constructing a native `AudioContext({sampleRate})` and handing it to Tone, which steps outside the standardized-audio-context wrapper Tone leans on for cross-browser param behaviour. That's a live tradeoff for the builder, not an oversight to paper over; the comment now says what the code does.

## Ratified 2026-07-28

### D12 — The circle of fifths is the key selector, and it is playable

The KEY control opens a full-width circle-of-fifths sheet (`src/circle.js`)
replacing the two footer dropdowns. Majors ride the outer ring, relative
minors the inner, and the seven diatonic chords of any key form a contiguous
patch on that layout — IV/I/V outer, ii/vi/iii under them, vii° on the edge —
so the key's palette is a bright sector and a borrowed chord is literally a
longer reach. Verified for all 72 mode/key pairs (.tmp/dbg-circle-theory.mjs);
full reasoning and the v2 bank in DESIGN-CIRCLE.md.

The calls inside it, each revertable on its own: the wheel never rotates
(stations are muscle memory; the sector slides instead, so modulation reads
as travel); the rim is the key-drag handle (wedge taps sound, wedge drags
strum, and the rim IS the signature layer you're changing); taps sound at the
immediate clock while writes bar-quantize (the tapTime lesson outranks the
"quantize like scene launch" brief); writing into the playing clip requires
the sheet's ● arm and lands only on a clean tap; borrowed chords play but
don't store, because scene.harmony speaks scale degrees — extending storage
to chromatic pcs is a named fork, not an accident. Mode rendering falls out
of the geometry: the sector sits at the relative major's station and the
home outline sits on the tonic's wedge, so dorian is C major's house entered
at d. One naming split accepted knowingly: station labels and key names
spell by circle side (B♭, E♭) while pcName stays sharp-only inside clips
(A♯) — per-key spelling is banked, first in line. (Landed the same day: see
the model spelling commit — the split is closed, and the staff work stands
on it.)

### D13 — Harmony slots learn to hold borrowed chords

`scene.harmony` spoke only scale-degree indices, which made the palette
can't-make-it-wrong and made a borrowed chord unstorable — the circle could
visit ♭VI but never keep it. An entry is now `0..6` OR `{ pcs: [root, third,
fifth] }`, written by the circle's armed capture when the tapped wedge sits
outside the sector. One resolver (`harmonyChord` in model.js) turns either
shape into the same CHORDS-shaped record, so playback, previews, session and
arrangement minis, and the editor never branch on which kind they hold.

Three calls inside it: borrowed chords TRANSPOSE with key changes alongside
bass and melody (a ♭VI stays a ♭VI — the app's "whole song travels" promise
outranks pitch-class stillness); they spell by their function, not the home
signature's side (the ♭VI of C reads A♭ even though C is a sharp-side key);
and they wear one off-palette violet instead of a function hue, because
function is exactly what the scale can't assign a visitor. The diatonic
picker stays seven-wide — the circle is the only chromatic writer, so the
soft wall holds: reaching outside the neighborhood is still the deliberate
gesture. Old projects load untouched (numbers normalize as before; unknown
shapes coerce to I). Receipts: the D13 block in .tmp/dbg-circle-theory.mjs
and the borrowed-punch assertion in npm run smoke.

### D14 — The phone remembers its own sounds: IndexedDB, not project embedding

User one-shots (loaded WAVs, mouth-drums) and the chop kit were session-scoped
because JSON project files can't reasonably carry minutes of Float32 audio.
The fork is settled toward IndexedDB: raw channels stored per voice plus one
chop entry (name + slice mode; slices re-derive deterministically on restore),
written on every load/record and restored at boot. Project files stay small,
portable JSON — a project you send someone still references sounds by name,
which is honest: the dare you hand a friend describes the game, not your
kitchen. Every IDB path is try/caught; private browsing degrades to exactly
yesterday's session-scoped behavior. Revertable by deleting the restore call.

The dare itself shipped alongside (the vision's partner channel, v1): a line
of text on the song, written in the File sheet, saved into the project, shown
once as a dismissible banner on load. Never parsed, never enforced — the
constraint is social, the app just remembers the words. And the melody/bass
rolls gained their staffs: per-track clef (treble for melody, a drawn F clef
for bass) IS the grand-staff decision, since the tracks are separate editors
(DESIGN-STAFF.md carries the reasoning).

### D15 — The builder suspends the live-sound law; the live grade goes minimal

"We need to do all possible perf gains exhaustively regardless of prior
rules" — the builder's words, overriding his own never-thin-the-sound
standing rule after audible breakup on the A16. The live grade now cuts
everything cuttable while exports keep the entire chain: the three melodic
input compressors bypass (level-neutral by D11's subtracted makeup — only
the squeeze is gone), the drum parallel compressor and its alignment delay
bypass (+1.2 dB dry approximation), the chorus is never constructed, the
halo never sounds, the live Freeverb runs two combs (+7.5 dB makeup), and
the phaser color runs two stages. A top-1 morph cut rode the first wave and
was pulled back within the hour — the XY blend is a flagship feel, and the
builder's "hmm" outranked its share of the saving.

Measured on the dense-wet probe (.tmp/dbg-dsp-cost.mjs): 14.76 s → 10.66 s
render wall with the morph cut in, ~28% off the live DSP bill; restoring
the blend gives a few points back and the rest stands. The honest cost: live is now
audibly drier and plainer than the export — "export sounds like the app,
plus mastering polish" stretches to "plus the width, the shimmer, and the
squeeze." Every cut is an independent exportGrade branch in buildGraph;
reverting any one is deleting its else-arm. If the A16 breathes again and
the builder misses the width, the halo and chorus are the first two to
bring back.

### P4 — The chop deck lives on the melody track, as a source toggle

*Ratified 2026-07-28 by the builder's "build out the remaining" and shipped
as recommended the same day: source chips in the melody Sound sheet, load +
hits/grid slicing, rows as slices with the upper run at double speed, and
the key-travel guard that leaves slice rows untransposed.*

D6 settled WHAT the chop deck is (load a WAV, slice at transients or grid,
slices on pads, sequence on the 16 steps, repitch via playbackRate) but not
WHERE it lives, and that fork shapes everything downstream. My
recommendation: the melody track gains a source toggle — synth | chops —
exactly the idiom the drums already use for their sample/synth banks. Rows
in the piano roll become slices; the existing lane data (16 slots of
{midi, len, vel}) needs no model change because midi maps to slice index
with the offset doubling as repitch; velocity lanes, transforms, polymeter
steps, arrangement, undo, and offline export all come along for free. The
chop buffer stays session-scoped, the same standing limitation as
user-recorded drum one-shots (that persistence fork is still open and the
answer should cover both).

Argued against the alternatives: a third drum bank caps chops at four
voices, which cripples the idea; a fifth track ripples through the audio
graph, the mixer, session record, stems, and every TRACK_KEYS loop for one
feature. The melody-source shape touches audio.js (a slice-playback branch
beside playNoteStackOn) and the piano roll's row labels, and nothing else.
Provisional because it decides what the melody track IS when a sample is
loaded — ratify or overturn before the build.

### D16 — Send rides close D5's deferral: the base is the mixer

The deferred fork was the base-restore story: when a verb or echo lane
ends, what level does the track come back to? The answer: the mixer's
static channelState is the base, exactly as patch lanes treat the sound
patch. A lane overrides per step; the first laneless scene ramps the base
back once (the same motionOn restore-once contract). Lanes store the
knob's -30..0 dB normalized to 0..1, so a send ride reads like every other
lane in the picker and the painter; playback inverts it and ramps the
per-track send gain directly. Capture is the same performance: arm ● ride,
sweep verb or echo (knobs now on the Sound sheet beside amount and
motion), and only what you touched grows a lane. The live path wakes a
parked return before a lane opens its send (the setSend discipline,
threaded through as mstate.wakeSend). Offline, renderOffline scans the
scenes' ride lanes so a return a ride needs gets built even when every
static send is off; without that scan a recorded ride rendered dry.
Revert is deleting the SEND_PARAMS branch in applyMotionOn; ride lanes in
project files would then just be ignored keys.

### D17 — Every roll gets a room: the depth floor revises D9's dry default

The builder's on-device verdict: "the overall mix is ass." D9 made dry
the default on the theory that the dry mix is the meaty one; in practice
a bone-dry roll reads flat, not meaty, because nothing shares a space
(65% of rolls carried zero send). The revision: the dice still owns the
sends, but what it rolls now has a floor. A shared small room on the
pad and lead (-20..-16 dB), a breath of it on the drums (-27..-23), the
deep-wet third unchanged on top, bass never (low-end discipline holds).
The verb return gains 20 ms of pre-delay, so the ear locks onto the dry
signal before the tail arrives and the room reads as depth behind the
mix rather than wash on it.

Alongside it, the phone-speaker translation layer: three static carve
filters, both grades, priced at three biquads. Bass +2 dB peaking at
900 Hz (a phone driver can't make the fundamental; the note must live
in its harmonics), lead +1.8 dB high shelf at 2.6 kHz (presence under
its lowpass), pad -2 dB peaking at 320 Hz (the boxy band where stacked
chords go dull). A full-mix saturator was considered and skipped: the
D7 ceiling already gives every path the shared nonlinearity, and D11's
measured gain structure outranks a research checkbox. Receipts:
calibrate spreads and the audit program loop, run with the change.

### D18 — The dice learns color, memory, and a wildcard

The roll audit found the generators musically conservative in three
specific ways: harmony rolled bare triads forever (the ladder existed,
the dice never used it), melody placed strong beats with no knowledge of
the chord under them, and pure randomness repeated itself: the same
drummer twice in a row reads as a rut even when the odds say fair.

Now: some rolls voice their line in sevenths and the odd ninth via
ladderPcs (the same stacks the wheel and rung chips write; the staff
and namer take them for free). Major-side rolls occasionally borrow a
bVII or bVI mid-line, so the violet visitor is part of the cold open,
not only something you dig for. The melody's downbeat and final note
snap to the first chord's tones: the lane loops one bar against the
whole progression, so full tracking is impossible, but those two notes
are the ones the ear checks. A hat lift into the loop seam breathes on
some rolls. And the dice keeps session memory, one re-pick when the
groove, kit, or progression matches the previous roll, plus a 6%
wildcard that forces polymeter, tempo-band edges, and stacked voicings.
Receipts: the 400-song probe rolls zero invalid entries, ~35% of scenes
carry stacks, borrowed stays rare (~3%), groove repeats fall 21% → 4.8%,
and 71 of 72 key/scale pairs appear; the audit dice loop holds
-9.3..-11.5 LUFS with true peaks under -1.33 dBTP.

Named for later, not rolled: chord-following bass (the one-bar lane
can't track a progression without a playback-side transpose-follow
feature; the tonic pedal against the harmony's own moving sub voice is
an idiom, not a bug, but a follow flag would be the next depth), and
drum fills every fourth bar (needs bar-position awareness in playback).

### D19 — Lanes can be whole bars long, and the bass walks the changes

D18 named the wall: melodic lanes were one bar looping against 1/2/4
bars of harmony, so nothing could follow the progression in data. The
builder floated "all clips the same length"; the ratified middle path
keeps one bar as the default (the cold open's 16-cell grid is a feature)
and lets any drums/bass/melody lane stretch to whole bars. The steps
system that already went short for polymeter (2..16) now goes long
(32/48/64). Growing unrolls the loop (bar 1 tiles into the new space, so
nothing changes until you edit bar 2); shrinking keeps the data. The
editors page with BAR chips, the same idiom the motion-lane picker
proved, and playback needed zero changes: the step modulo generalized
all along. The dice cashes it in immediately. About a third of
multi-chord rolls now walk the changes, a progression-length bass whose
per-bar root is the bar's chord root, with pickups toward the next
bar's root. That closes D18's chord-following deferral without a
playback transpose flag, so what the roll shows is exactly what sounds.
Polymeter survives as the sub-bar idiom; equal-length-everywhere was
rejected for killing it and for growing the beginner surface fourfold.

### D20 — Full juice: one chain, no grades, D15 repealed

"Nah, I want the same sound live as exported. Full juice." The builder's
call, repealing his own D15 emergency override, and the ledger says the
app can afford it now: since D15 the voice pools stopped growing
(boundary trims), boot parks the context, the gesture and paint layers
lost their long tasks, and the per-roll accrual died. The parity trims
from earlier today treated the symptom; this removes the disease. Live
and export now build the identical graph: input compressors on, drum
parallel compression and its alignment delay back, full Freeverb (the
native two-comb half-verb is deleted with its +7.5 dB makeup), chorus
and halo constructed, phaser at ten stages. The exportGrade flag is gone
from buildGraph; the only remaining construction options are meters and
the withVerb/withEcho return skipping, which change cost, never sound.
Known cost, accepted knowingly: the Freeverb comb worklets run whenever
the context runs (the idle park still suspends them at rest, and since
D17's depth floor the verb is in use whenever anything plays), and the
dense-wet render wall goes back up by roughly the third D15 bought. If
the A16 chokes, the tap-response toggle and perf overlay are the
diagnosis kit, and D15's branches live in git history.

### D21 — Every roll is a four-bar phrase

The builder's read of the dice: it should always come back with all
clips at four bars. D19 built the room and this moves everything in.
Harmony always rolls four entries (a static is one chord held four
bars, a vamp is its pair twice over, cadences were four already), the
drums tile their archetype bar with a fresh velocity breath per bar and
a real fill at the end of bar four (snare pickups, hats opening, half
the time the kick stepping aside), the bass walks the changes on every
roll (magicBassFollow grew the drone so it could carry all behaviors),
and the melody's strong notes snap per bar to the chord under them: the
full harmonic tracking D18 called impossible in one-bar data. Polymeter
survives as the exception; its track keeps the old one-bar behaviors at
twelve steps, phasing on purpose. The clip badge stops labeling the new
norm: bar counts show only when a lane disagrees with the harmony's
length, and sub-bar step counts always. Both of D18's deferrals are now
closed.

### D22 — The master defaults go to full character, and the ceiling buys back its margin

The builder's proposal, verified before adoption: juice, weight, and
glue default to 100% with level at -6. The arithmetic that makes it
coherent: glue's drive is uncompensated, so glue at full (+6 dB over
compiled) refills the -6 level cut at the bus compressor. The comp and
ceiling see the same signal as the old defaults while the soft-clip
stage upstream runs 6 dB cleaner and the saturator and low shelf run
full. Measured on the wet reference: rms -11.0 against -11.7 at the old
defaults, crest 7.4 against 8.1. Pulling glue back to 0.5 on the master
panel is the open-master escape (crest 10.7, same knobs).

The full weight shelf cost the chain its true-peak margin - worst roll
measured -0.16 dBTP where the ceiling's design promises room under full
scale for codec reconstruction. CEIL moves 0.66 to 0.64: worst tp back
to -0.59, about 0.3 dB of loudness the streaming normalizers were going
to take anyway. The program sits at -9.0..-11.1 LUFS across the audit
dice, which is the reference register the chain was tuned to. And per
the builder's "no backward-compatibility needed," the master stopped
traveling in project files at all: every song, fresh or loaded, plays
through the compiled character, and the panel moves it live only.

### D23 — The dice audit: floor rules for the roll, one drummer for every 🎲

A full parameter audit of the three dice surfaces, landed at the
builder's "fix 1-6." The floor rules: the harmony families that dwell
on a chord route around the scale's diminished triad — statics never
hold it, vamp pairs containing it sit out ([0,6] is I-vii° in major,
[1,4] is ii°-v in minor) — while cadences and wander keep it as a
passing bar. The scale draw stops being uniform: major and minor carry
24% each, dorian and mixolydian 16%, lydian 12%, phrygian 8% — the
builder's call that the exotic modes should land less often, not
never. The follow bass got back the 25% fifth its offbeat-8ths lost in
the D21 rewrite (and, found by the verifier: borrowed bars no longer
pedal the scale tonic — the diatonic window can't contain a violet
root, so the true pc now lands above the window floor). Melody rolls
at base 72 cap their window at 11 rows (~F6 ceiling instead of B6
screech on a phone speaker). Polymeter lanes generate on the 12-step
grid they loop instead of writing 16 and truncating. The bass
sound-dice honors "never deal dead air" without moving notes: over a
bassline living below octave 2 the roll rejects the deep-dominant
quadrant (the driveless sine), since fitBassRegister's fold is only
for fresh dice notes, never hand-placed ones. And the drum editor's 🎲
stopped spraying fixed densities over a flat rock template: the roll
is rollDrumPhrase now, the same archetype-bar/breath/fill treatment
the transport dice uses, hiring the song's own groove and skipping the
fill on one-bar loops. Verified statistically (20k-roll distributions,
zero dim-drones beyond wander's residue, offbeat notes all
root-or-fifth) and end-to-end headless.

### D24 — The roll learns gesture: comp patterns, sound hires, melody characters, rides, a hand

The range audit found the ceiling wasn't in the random numbers but in
five fixed skeletons every roll shared: the pad always played one
whole-note block chord per bar, one motif engine sang every melody,
timbre rolled uniform with no link to the groove (only drums had the
kit hire), five drummers all in the same corner of 4/4, and the
space/timing axes (motion lanes, humanize) sat unrolled. The fix is
selection again, one layer up.

Now a vibe also rolls: a **comp gesture** (sustain / tresillo / skank
/ pulse / arp, weighted per groove) that playback asks about per 16th
via compHitAt — the bar still voices once at step 0 for voice-leading
continuity and the halo/sub floor, and "sustain" reproduces the old
downbeat call exactly, which is also what any pre-comp save plays.
**Sound hires** extend the kit-hire idiom to the melodic tracks: 60%
of rolls pull each track's morph point into a groove-weighted corner's
quadrant (within 0.35 per axis the corner stays dominant), with one
hard rule — a rhythmic comp always hires a fast-attack right hand,
because ambient's 1 s swell turns skank hits into near-silent blips
and that is a dud, not a soft wall. A **melody character** (hook —
the old engine — plus runner, sparse, and arc) rolls per vibe, so
✨b re-sings the same voice. 30% of rolls bake a **send ride** into
the scene's motion lanes (dub throw on the melody echo, pad-verb
bloom, a drum-room lift through the fill bar) — the same lanes the
sound sheet records, still under the dice-owns-sends contract. Half
of rolls set a small **humanize** from the groove's own drift band,
and the HUMAN slider starts where the roll put it. Two drummers
joined: breaks (the broken backbeat, second kick sliding 10/11,
ghost snares) and dembow (four steady kicks under the 3-6-11-14
snare figure). The tap-a-wedge path keeps the plain sustained chord —
the comp is the band's arrangement, not the instrument's.

Receipts: 400 model-level rolls clean (.tmp/dbg-dice-range.mjs — no
degenerate lanes, every rhythmic comp carries a fast hire, every ride
lane 64 steps in range), smoke green, and the full audit's dice
section for LUFS/true-peak.

### D25 — The pools get their caps back, and the cap steals instead of dropping

D24 shipped on pools that were never capped. Tone's positional form —
`new Tone.PolySynth(voice, options)` — treats the whole second
argument as per-voice options, so the `maxPolyphony` in it was
silently swallowed and every layer pool ran at the class default of
32. One block chord per bar never had the density to expose it; a
pulse comp did. Measured on the hire patch (.tmp/dbg-comp-drops.mjs):
36 simultaneous voices, 24 of them on the pad-release layer, and the
full-band offline render at 826 ms per rendered second against 499
for the same song on sustain — +65%, which on the A16 is the
difference between playing and crackling. That was the un-listenable
demo of 2026-07-31.

The object form (`{ voice, maxPolyphony, options }`) makes the cap
real, and the moment it is real Tone's behavior at the cap is wrong
for this instrument: it drops the incoming note and console.warns,
per note, forever. A comp re-striking the same chord per 16th reaches
the cap by design, and the musical answer there is a restrike, not a
hole. So the layers steal: oldest released voice first — its tail is
the oldest sound in the pool — and the envelope re-attack ramps from
the current level, click-free.

Two laws bound the theft, both bought with a chaos harness
(.tmp/dbg-steal-chaos.mjs, random dice/preview/toggle/launch actions
for 8 minutes). Never steal a voice whose re-attack would write
behind its own oscillator state timeline: transport callbacks run
lookAhead-early, so the pool holds voices claimed at future times,
and Source.start's monotone timeline throws — the mid-bar transport
death behind the smoke flake. And never honor a silence hand-back
for a voice with anything still scheduled ahead of now: a stolen
voice's previous life reports silence mid-new-life, and the stock
hand-back double-frees it into the available pool. Before the
guards the harness threw 65 times in 8 minutes; after, 2331 actions
and zero.

Receipts: post-fix renders (.tmp/dbg-comp-drops.mjs) band+pulse 472
against the 396 sustain baseline (+19%, was +65%) and
band+pulse+ride 604 (was 1069); calibrate spreads unchanged; full
audit green, dice section LUFS -9.2..-11.0, max tp -0.69 dBTP.

## Ratified 2026-08-09

### D26 — The ceiling clips at 4x: intersample overshoot dies at its source

The builder heard the limiter working too hard and asked for a chain
audit; the audit split the complaint in two and this decision takes the
half that is an engineering defect, not taste. A 24-roll distribution
(.tmp/audit-dist-*.txt — six rolls per audit pass is sample luck on the
tail, which is how D22's "-0.59 dBTP worst" got recorded; the real worst
was -0.13) showed every hot roll's sample peak sitting exactly at the
0.64 ceiling while reconstruction rang 2.2-3.75 dB past the clipped
tops: the ceiling's own flat edges were manufacturing the true-peak
problem, concentrated in the bright funk/garage kits.

The call, delegated by the builder ("do what must be done"): the ceiling
waveshaper runs at 4x oversampling — one argument into makeShaper, native
browser resampling, the curve untouched. Receipts: 24-roll worst true
peak -0.13 -> -1.76 dBTP with zero rolls above -1.5 (was 4); CAL fixture
tp -0.75 -> -2.45; render cost none/2x/4x = 291/313/302 ms per rendered
second on the pinned-vibe harness (.tmp/pa-os-cost.mjs), differences
inside trial noise (an unpinned first measurement said +24% and was
measuring the cold open's random vibe, not the change); audit harmonics
table byte-identical at every drive level; calibrate deterministic rows
within the documented ±0.1 dB noise floor; smoke green. Sample peaks now
read -2 to -3 instead of pinning at -3.88 — the samples showing the
reconstruction honestly rather than hiding it between them.

Left deliberately open, the taste half: 15 of 24 rolls ride the clip
continuously at PSR under 6 (street/warm/808/dusty) while funk/garage
breathe at 8.5-10. Trimming those kits into the bus or moving level are
the builder's knobs; PSR 5 on dense kits is what D22's full character
measures as, and nothing clips.

### P1 — Use case 1 leads v0; the cold-open harmony playground is the whole first milestone

Reading §7 straight: the couch-songwriting cold open is the milestone, the backing-track/Link scenario is phase two. Confirm this is the priority order before the research pass sets its emphasis.

### P2 — The v0 default voice is one deliberately chosen, instantly-lovable patch

§7 criterion 1 ("makes something they like in 30s") depends as much on timbre as on harmony. Perfect voice leading through an ugly patch fails the test. So v0 needs one gorgeous default voice — a soft, warm, slightly-detuned pad/keys in the Teenage Engineering register — chosen with the same care as the interaction, not filed under "audio: both, TBD." A curated sample or a hand-rolled Tone.js poly-synth can nail it; this is also the one place a small Sonido WASM voice could earn its way into v0.

### P3 — The fractal zoom is deferred behind a flat v0

Pinch-into-a-chord is a novel gesture and the product's signature bet, but §7 correctly scopes v0 to flat blocks plus common-tone lighting. Prove the flat playground is delightful before committing the whole product to the zoom metaphor. If flat blocks already clear the 30-second test, the zoom is upside, not load-bearing.

## Still open (from handoff §9)

- **Naming.** The repo is now named `noodles`. Keep the codebase and docs aligned with that name.
- **Platform priority for the eventual native build:** iOS-first vs Android-first (web-first is settled for v0 per D2).
- **Synth vs sample balance** for the full sound palette beyond the v0 default voice (P2).
- **How much of Sonido** to pull in for the native port (D2 keeps it out of v0; the port depth is undecided).

### D27 — The deal carries changes: two-chord rolls become the rare color

The builder's live verdict (2026-08-12, first session on the deployed
Villain program): six straight rolls of two chords seesawing "is super
lame — we need four chords mainly, and the B scene shouldn't be the
same harmony." The house family deck went cadence 45 / vamp 25 /
static 10 / wander 20 — a third of every archetype's rolls landed on
one or two chords. Now: cadence 62 / wander 22 / vamp 10 / static 6,
house vamp-family lines take a diatonic visit half the time (the
archetype `visit` field, already in the schema, gains a house
default), and `makeVariationScene` deals a fresh progression with the
bass rebuilt to walk the new changes — the old rotate-or-copy B scene
put the same four chords in a different order over a bass walking the
old ones. The vamp archetype keeps its own family weights: its
identity IS the vamp, and its four-scene arc carries the variety the
house rolls get from the deck. Receipts in probe:vamp (3+ chords on
>=70% of A scenes, B scenes move, vamp returns come back changed).

### D28 — The lean room: mono Schroeder replaces Freeverb

D17 decided every roll gets a room, which means the reverb runs
whenever anything plays; the A16 chokes on wet rolls (aud x0.92, and
the builder's live session chopped). The pro pattern (FL "Smart
Disable", REAPER's silent-track skip, Ableton's shared returns) is
already half-built here — shared post-fader sends, dry park, idle
park, -30 = off — but D17's floor keeps the sends open, so the park
can't fire while playing. The other half is making the room cheap
enough to always afford: Freeverb (stereo, eight IIRFilterNode combs —
869 ms construction on a phone proxy, two channels of twelve feedback
loops) is replaced by a mono four-comb Schroeder plate with biquad
damping and two allpasses, spread center — half the loops, one
channel, ~zero construction cost, voiced to the old room (fb 0.86 ~
RT60 1.6 s, damping 2600 Hz). Mobile-web practice agrees convolution
is the wrong tool on this device class and delay-line rooms are the
cheap ones. Sound is gated by the audit's dice-roll LUFS table and
the builder's ears; if the tail reads thin, the comb count and fb are
the knobs, in git history either way.

### D29 — The room only gets the loops a browser will honor

D28's room shipped as an oscillator. A friend's iPhone found it: press
play, and about ten seconds later the whole mix runs away. It was never
an iPhone bug. It reproduces in desktop Chrome on the first try, and it
had been in every roll since D28, misread in the audit's own dice table
as loudness spread (3.47 dB, one roll pinned at PSR -0.31).

Two causes, both of the same kind: the code asked for something the Web
Audio API does not mean by it.

The damper. For a lowpass or highpass, Web Audio prices Q in DECIBELS of
resonance, not as a linear Q; the spec's alpha is sin(w0)/(2*10^(Q/20)).
The comb damper's `Q: 0.5` asked for half a dB of boost and got a peak
of +1.59 dB at 1.9 kHz, which inside a comb at fb 0.86 is a loop gain of
1.033. The room grew 6.4 dB/s and pinned the master flat against the
ceiling. The damper is now Butterworth, -3.01 dB in those units, so it
can never boost and the loop gain is the 0.86 the RT60 arithmetic
already assumed. Tone.Filter clamps Q to positive, so the node is a
Tone.BiquadFilter, which takes it as the plain number it is.

The allpasses. A Schroeder allpass taps one delay from inside its
feedback loop and from outside it, and Web Audio does not promise those
two taps are the same sample: a browser may add latency to break a
cycle, and Chrome decides that per graph rather than per structure. Five
identical renders of the room came back -6.60, -4.58, -4.58, -4.53,
-4.58 dB of impulse energy. Only -6.60 is an allpass; an allpass
preserves energy, and that is the combs' own figure. The four combs
alone render bit-identically every time, so the allpasses are gone. Tone
ran Freeverb's combs and allpasses inside AudioWorklets for exactly this
reason; D28 traded the worklets for construction cost and inherited the
native graph's soft cycle semantics with them.

The room is therefore four damped combs, mono, RT60 2.02 s: less lush
than D28 promised, and the same on every device, which is the trade this
product wants. Its return is 0.52, matched by measurement to the room it
replaced (+1.12 dB against a dry strip at a wide-open send, where
Freeverb read +1.08), so the send fader keeps the wet/dry ratio it had.
D28's other claim is withdrawn while we're here: the old Freeverb decayed
in RT60 ~0.64 s, so "voiced to the old room" was only ever true of level.

`npm run audit` grew a `room` section that would have caught this on the
day: impulse into the return, decay slope and RT60, and two renders that
must agree to -120 dB. It fails loudly on the old constants (+5.8 dB/s,
"GROWING"). The open fork is diffusion: getting it back means moving the
room into one AudioWorklet, where the DSP is ours and sample-exact
rather than the browser's to schedule. That also retires the last reason
D28 feared construction cost.

### D30 — Undo covers the session, and the mixer has one owner

Two halves of the same complaint: after a few dice rolls the app got
slower, and the builder's first guess was undo. Undo was innocent of
the slowdown — a song snapshot is 5-10 KB and the stack caps at 40, so
the whole history is under half a megabyte, and the real cost was voice
pools nothing reclaimed mid-jam. But looking at it turned up the thing
undo *was* getting wrong, and the reason it was easy to get wrong.

The dice writes three trees: the song, four device patches
(`randomizePresets`), and the sends (`applyVibeMix`, per D9). A snapshot
was `structuredClone(song)` alone, so one ↶ handed back the old song
playing through the new instruments in the new space. That is the
headline gesture with a half-working undo, and it fails
can't-make-it-wrong on the exact stroke the whole cold open is built
around: the reason it's safe to hit 🎲 is that ↶ is right there. A
snapshot is now `{ song, mix, devices, master }`. Ordinary edits pay
nothing extra: `restoreSnap` diffs each engine tree and only re-pushes a
track that actually moved, so undoing a note is the same work it always
was.

The master bus is in it, which narrows D22 rather than contradicting it.
D22 keeps the master out of project FILES — it is app character, so every
song, fresh or loaded, plays through the same compiled chain — and that is
a statement about persistence, not about taking back a move you just made.
Its four knobs sit in the same mixer sheet as strips that are undoable, so
leaving it out would be the one exception nobody could predict.

Undo has to be able to RECORD what it can revert, or widening it is a
regression. Before this, no mixer or device edit pushed an undo point at
all, which was consistent while snapshots were song-only and became a trap
the moment they weren't: move a fader, undo an older note edit, and the
fader goes back with it. So every knob in the app is now an undo point,
coalesced to one per drag — snapshot on pointerdown, commit on pointerup
only if the value moved, the shape the groove/human sliders and the drum
drag already used. Mute, solo, the resets, the morph pad, the colour chips,
the bank and source switches, the per-track sound dice and the one-shot
pins push one each; the two resets that touch four strips push one for the
sweep, because four strips reset by one tap is one thing that happened.

The same pass moved `markTouched` from `pushUndo` down into `commitUndo`.
Nine gesture-coalesced commits — the drum drag, the piano-roll drags, and
the new knob/fader/pad ones — were recording real edits that the
service-worker swap still read as an untouched session, safe to reload out
from under the player. The groove and human sliders had each patched around
it by calling `markTouched` by hand; now every undo point marks the session,
which is what an undo point means.

Why it was easy to get wrong is the second half. The mixer's state
existed twice — `mixState` in main.js, `channelState` in audio.js — with
a one-way `applyTrackMix` push between them and nothing reading back.
Devices already ran the other way round (`audio.patch(track)` is the
read, `setPatch` the write), so the two halves of the same engine used
opposite conventions, and a snapshot written against one of them had no
obvious reason to think about the other. The drift was already there and
already harmless: "send off" was -60 in the engine and -30 in the UI, and
neither was wrong enough to hear, because `sendGain` calls anything at or
under -29 silence.

So the mixer moves to the devices' convention: `channelState` is the one
copy, `audio.mix(track)` is the read, and the strip paints from it rather
than from a handle it holds. `MIX_DEFAULTS` and the fader range live in
audio.js with the channels they drive; `setMix`/`resetMix` are the bulk
writes that a vibe roll, a project load and an undo all go through; and
"muted" — own mute, or un-soloed while something else is soloed — is
stated once as `trackMuted`, where the channel gates, the grid's dimming,
the session-record mute lane and the export's `audible()` had each been
spelling it out for themselves.

The rule this leaves: engine state is audio.js's to own and main.js's to
read. Anything the UI keeps a private copy of is a thing undo, save and
the export can each disagree about.

### D31 — The engine is native nodes; Tone keeps the clock

The builder's report was plain: on the A16, one dice roll in, the jam
crackles, stalls and glitches. The earlier perf passes had all been aimed
at the main thread (long tasks, lookahead, paint churn) and at voice-pool
growth, and none of them had measured the thread that crackles. So this
one did: `npm run probe:render` plays the built app in headless Chrome,
traces `RealtimeAudioDestinationHandler::Render`, and reports render time
per wall second on seeded songs. On a desktop Xeon core the cold open
cost 278 ms/s and the next four rolls 254, 253, 376 and 381: a third of a
fast core, climbing roll by roll, with p99 quanta at 1.2-1.8 ms and a
handful past the 2.67 ms deadline even there. A phone's audio core is
three to four times slower. That is the crackle, arithmetically.

An offline component bench (render ms/s, Chrome) found where it went, and
almost none of it was the sound:

- **Tone voices.** A Tone.Synth voice is nine nodes, four of them
  ConstantSourceNodes that never stop (frequency and detune for the omni
  and inner oscillators, the envelope signal). Chrome pulls those every
  quantum whether or not the voice is sounding: an idle pooled voice cost
  3.2 ms/s, a sounding one 3.5, against 0.6 for a sounding native voice.
  Tone also drives the oscillator's frequency through a connected Signal,
  which forces Chrome's sample-accurate oscillator path. The warm pools
  (D25) and the boundary trims existed to manage exactly this bill.
- **Tone.Filter.** Four ConstantSources per filter wired into the biquad's
  params. A connected biquad param is sample-accurate in Chrome, so every
  filter in the graph — 23 of them, most never moving — recomputed its
  coefficients (two trig calls and a pow) on every sample of every
  channel: 20 static Tone.Filters 45.9 ms/s vs 13.0 native.
- **Tone effects.** Each LFO is an oscillator, a waveshaper, a scale stage
  and three ConstantSources; each wet knob a StereoPanner-driven crossfade.
  Tone.Phaser at ten stages cost 51 ms/s on its own; Chorus 12.5, Tremolo
  11.6, AutoFilter 10.2, FeedbackDelay 4.0, Distortion 3.5.

So audio.js builds the graph from native nodes and keeps Tone for the
transport, the clock, Params and the handful of nodes that are thin
wrappers already (Gain, Delay, BiquadFilter, WaveShaper, Compressor,
Channel). A melodic note is an OscillatorNode and a GainNode made for that
note and gone when it ends (`VoiceLayer`, `MonoVoice`): no pools, no GC to
disable, no trim, no idle voices, because a voice exists only while it can
sound. The envelope writes Tone.Envelope's exact automation (linear attack,
exponential approach for decay and release with Tone's time constant,
held at 90% and finished linear) with the voice level folded in; a steal
re-strikes the oldest released voice from its current level at the new
pitch and a mono retrigger continues legato, both as Tone did. Every
Tone.Filter is a Tone.BiquadFilter (native params); chorus, phaser,
tremolo, auto-filter, echo and the bass drive are rebuilt from the parts
that do the work with Tone's parameter math kept (an LFO's min..max is a
held center plus a swing; phases are the same PeriodicWave; wet is the
same equal-power law). The pad's 0.05 Hz breath and the phaser's allpasses
take their cutoff once per quantum (k-rate); the wob keeps per-sample
cutoff because it sweeps at the tempo. The synth drum kit leaves the graph
while the sample bank plays and reconnects on the first hit that falls
through to it.

Receipts. Parity first, because this was a sound-neutral rule: single
notes null against Tone to -105..-130 dB (float noise); chords, one-shots
and legato match envelope-for-envelope within 0.3 dB (mean 0.02-0.07);
`npm run calibrate` lands every preset, morph point and color within
0.1 dB RMS of the old engine; `npm run audit` reproduces the chain sweep,
slopes, makeups, alignment, kick response and room to the digit. Two
differences are on purpose and both are fixes: Tone's pooled voices
opened every note on the previous pitch until the next 128-sample quantum
(a chirp on every fast attack, up to 2.7 ms), and a stop let notes already
queued in the lookahead start and then chopped them. Then the bill, same
seeded songs: cold 278 -> 76-87 ms/s, rolls 254/253/376/381 ->
70-78/66-68/95-99/103-106, p99 quantum 1.2-1.8 -> 0.39-0.50 ms, and no
growth across rolls. The main thread got lighter too: 25/18/11% busy at
4x throttle while playing -> 14/10/9%, and the worst long task after a
roll 59 ms median -> none over 50.

The rule this leaves: nothing in the live graph may drive a native param
through a Tone Signal, and nothing may sit connected and idle. A Tone node
that is more than a wrapper is a render-thread bill whether or not it
makes a sound; measure it with `npm run probe:render` before adding one.

### D32 — The dice deals music: modes, voicings, registers, rubs

The builder's second complaint, same session: look at what notes it
plays and how it voices them, as a user would hear them. `npm run
probe:music` rolls thousands of songs through model.js and measures the
notes, and the answer was specific:

- **Degrees are not functions.** The progression decks were major-key
  degree patterns dealt into every mode, so I–V–vi–IV came out
  I–V–vi–♯iv° in lydian and i–v°–VI–iv in phrygian. 26% of all songs held
  a diminished triad (66% of lydian, 71% of phrygian, 34% of dorian), 6.6%
  opened on one, and with one chord per bar D23's "passing bar" was a full
  bar of it. Each mode now deals the moves it is known for, from its major
  and minor triads only (major's I–V–vi–IV family, minor's i–VI–III–VII,
  dorian's i–IV and i–III–v–IV, mixolydian's I–♭VII–IV, lydian's I–II,
  phrygian's i–♭II and iv–♭III–♭II–i); statics sit on the tonic 70% of the
  time; the wander family keeps its surprise but never deals the dim
  triad, never repeats a neighbor, and always visits home. A dealt 9 caps
  at 7 wherever the scale's ninth is the ♭9. This narrows D23: the dice
  no longer deals a diminished chord at all; the wheel still plays every
  one. Now 0% of songs, and 70% open on the tonic (was 50%), with chord
  variety unchanged (3.3 distinct per phrase).
- **Voicings stacked up and out.** The pad voiced the triad and then
  climbed every stored extension above it: a 13 spanned 23 semitones to
  A5, and alternating triads with sevenths jumped the top voice — doubled
  an octave up by the halo — by a fourth or more on 18% of changes.
  `chordVoicing` (now model theory, shared by playback, the staff and the
  probe) sounds the triad, the seventh and the one color tone a rung is
  named for, drops the avoid notes (the natural 11 over a major third, a
  ♭9 color), and places them by a small search: rubs priced out, a triad
  voice may move an octave to make room, span, mud and top-voice motion
  scored. Span p90 19 -> 11 semitones, top voice p90 A5 -> C#5, top-line
  leaps of a fourth or more 18% -> 5%, sevenths kept 100%.
- **Registers.** Half of all rolls put bass roots in octave 1 (39% of bass
  notes under C2, 32-62 Hz), which a phone speaker cannot make; roots now
  land in A1-G#2 (55-104 Hz). The melody base rolled C3, C4 or C5, so the
  tune sat under the pad's top voice on 47% of its notes and under its
  lowest on 20%; it now rolls G4 or C5 (1.6% and 0%). The ±1 random pad
  octave is gone: +1 put the chords on the melody, -1 into the mud.
- **Rubs.** The melody snapped strong notes to the chord's pitch classes,
  which knows nothing of the actual voicing (the root sung over a major
  seventh rubs it) or of the notes between: 7.9% of melody note-time was a
  minor second or ninth against something the pad or halo was holding.
  Every drafted note is now checked against the pad it sounds over, voiced
  exactly as playback voices it, and moves to the nearest clean window
  tone unless it is a passing tone (short, off the beat, stepped into and
  out of). 7.9% -> 1.7%, leap sizes and phrase range unchanged.
- **Wrong roots.** The one-bar (polymeter) bass took "the lowest scale
  note at or above C" as its root, which is the tonic only in C: in D
  major it pedaled C#, the leading tone, under every chord, and its roots
  line picked random low scale degrees. It now pedals the real tonic and
  fifth. The vamp's arc outro dissolved on degree 3, which in mixolydian
  is diminished; mixolydian dissolves on the IV.
- **Colors.** Every melodic track drew its own color at 2 in 3 (the pool
  weighted "none" double, which was meant to stop stacking and didn't), so
  an average roll stacked two or three inserts. A whole-song roll now
  features at most one colored melodic track (45% of rolls) and crushes
  the drums 15% of the time; the per-track sound dice keeps the full pool.
- **The arp** walked the voicing in voice order and hopped around the
  chord; it now climbs and falls in pitch order.

What the dice still does on purpose: borrowed visitors (1.6% of slots),
stacked voicings on 28% of slots, every groove's rhythms and characters.

### D33 — The morph pad is one continuous sound, and every write lands when the hand moves

The builder, same session: "something wonky about the tracks' X/Y sound
pads." Several separate faults, each measured on the live app or an
offline render:

- **Dropouts.** A note sounded only on the two heaviest corners, and a
  corner that left that pair was muted at once, voices and all: dragging
  across the pad mid-chord cut a held pad from -29 to -38 dB (the halo
  and root hint alone) until the next attack, and where the second and
  third corners swapped rank the next note jumped timbre. The mix is now
  the bilinear weights with a floor of 0.18 taken off and renormalized,
  so a corner's gain reaches zero smoothly (the pad still averages 2.05
  sounding corners over its area; all four only in its central 4%).
  While a track's Sound sheet is open, or a recorded x/y ride is
  playing, every note strikes all four corners, because a voice exists
  only on the layers it was struck on and a corner nobody struck has
  nothing to fade up. A held chord dragged from pad to ambient now morphs
  at a steady level instead of fading from -30 to -41 dB. It costs that
  track's voices at up to 2x for as long as the sheet is open: +17% render
  time on desktop Chrome (113 -> 132 ms/s, alternating windows on one
  song).
- **Rides went silent.** Note triggers picked their corners from the
  base patch while a ride carried the mix somewhere else, so a ride away
  from the base corner struck only corners it had just muted: -41 dB,
  against -27 to -36 for the same corner held still. Triggers now read
  the ridden point, and the drum sample crossfade follows it too.
- **A quarter second late.** Tone's `.value =` writes land at `now()`,
  which is the context time PLUS the 0.25 s lookAhead, so every knob,
  fader, pan, pad, chorus, color and mute write sounded a quarter second
  after the hand moved. They ramp from the immediate clock now. Mute was
  Tone.Channel's hard step to -Infinity written the same way, so it
  landed late and could click, and a fader write on a muted strip
  overwrote the -Infinity and un-muted it with the button still lit. One
  writer (fader, or -120 dB while muted or soloed out), ramped over 12 ms.
- **Level holes.** A 5x5 offline map of each pad against calibrate's
  reference scene: the bass interior ran up to 3.5 dB over its corners,
  because one shared drive ran at the blended amount and deep's amount-0
  stage is x/3 while pluck's is +15 dB of small-signal gain. The
  midpoint drove deep's sine through +10 dB (and every pointermove rebuilt
  the 1024-point curve). Each bass corner now drives its own voices
  through a fixed curve with the morph weight after it. The harmony
  interior ran 2 dB hot between ambient (trim -6) and stab (+3): a
  straight average hands the mix a trim for a sound it isn't made of, so
  each trim is weighted by the amplitude its corner brings. Spreads: bass
  4.4 -> 1.9 dB (its corners span 1.4), harmony 2.5 -> 1.5, melody
  2.2 -> 1.8. Calibrate's corner tables are unchanged, as they must be:
  at a corner every change reduces to what was there.
- **The octave-1 boost** (up to 2.5x on A1-B1 bass notes) was keyed on
  the dominant corner, so it jumped by 8 dB where the diagonal crossed
  into sub. Each corner applies its own now.

### D34 — The dice deals A and B, both loops, with parts that can play what they're handed

The builder's verdict (2026-09-28): "sometimes... a bunch of the clips
have the next option selected... it's like a specific thing that's
happening", and deeply audit the whole roll for the widest space of
music that still hangs together. `npm run probe:music` gained a "deal"
section that reads the roll as a user meets it (4000 rolls, seed 7,
before -> after):

- **The arc is off the dice.** The vamp (one roll in eight) dealt a
  four-scene record, chained by follow actions (DESIGN-VILLAIN V-C, which
  the builder had shipped always-on to judge by ear): A, a drumless
  interlude, a variation and a one-shot pedal outro. That meant NEXT
  badges on twelve clips, 1X on four, scene tags from a global counter
  (C, E, A2...), and a song that walked off on its own and stopped after
  32 bars, which breaks use case 2, where the loop is a backing track.
  Every roll now deals A and B, both loops, no follow actions (11.3% ->
  0% of rolls). Form stays one long-press away on every clip. The B side
  used to arrive on 60% of rolls; it is every roll now, so the grid always
  has the same shape. A hand-set follow badge now sits in its own strip
  under the chord names instead of covering the fourth one.
- **B goes somewhere.** A line that opens on A's opening root (i9 and i
  are the same arrival) is rotated to open on its first other chord: the
  same loop from another bar, so its old opener now closes it and leads
  home into A. B opened where A did on 47.2% of rolls; now 1.7%. Identical
  B lines 17.4% -> 0% (all of those were the arc's interlude).
- **The energy moves together.** B coin-flipped thin or busy drums while
  its bass re-hired a player at random, so a breakdown could carry a busier
  bass than A. The bass player is now hired once per song, like the
  singer, and B moves it with the drums: toward the drone on a breakdown,
  toward the bounce on a lift.
- **The bass hears the kick.** The dice wrote the bass without looking
  at the drums. A new locked player (backbeat, halftime, twostep,
  breaks, minimal, vamp) plays on every kick of the bar with the chord's
  root on the downbeat. Bass notes on a kick went from 38.9% to 47.8%
  across all rolls (halftime 45.9 -> 63.3%, backbeat 51.8 -> 61.9%).
  Fourfloor's offbeat bass keeps out of the kick's way on purpose.
- **Parts get sounds that can play them.** A held comp on the stab
  corner was one 0.2 s blip per bar (3.7% of rolls hired it, and 16.9%
  left the corner to a coin); a sparse singer on pluck was three or four
  0.1 s ticks over four bars (4.7% + 10.5%). The sustain comp now always
  hires pad, keys or ambient, and the sparse singer lead, bell or synth,
  from the groove's own taste where it has one (0% of either now).
- **Polymeter is the wildcard's alone** (15% -> 6% of rolls). A 12-step
  melody never lines up with the bar, and a 12-step bass pedals under
  every chord: fine as the odd corner, strange as a cold open.

Unchanged on purpose: 1708 distinct A progressions in 4000 rolls (1718
before), 3586 distinct groove/mode/comp/singer/progression combinations
(3580). The possibility space kept its size; what left it were the duds.
Named, not built: a two-chord turnaround in bar 4 (the engine plays
`harmonyRate: 2`, but the bass and melody generators assume one chord a
bar and would need to learn it first).

The probe's "seeded" runs never were: model.js takes `const rnd =
Math.random` when it loads, and a static import runs before the probe
seeds, so every run differed by about a percent. It imports after seeding
now, and two runs match exactly.

### D35 — The effects audit: a real room, an honest saturator, drums on the sample

The builder's third ask this session: audit the effects and DSP across the
app and make what's worth making better. Every stage was measured, not
judged by eye:

- **The room is one AudioWorklet.** D29 left four bare damped combs and
  named the fork: diffusion needs a room whose loops are sample-exact,
  which the native graph does not promise. `NoodlesRoom` runs four input
  diffusers (Schroeder allpasses) into an eight-line feedback delay
  network with a Hadamard matrix, mono in and out, and per-line one-pole
  absorption scaled to each line's length (Jot) so every line decays
  alike at every frequency. It renders bit-identically every time (the
  audit compares two renders: -240 dB apart). The combs' tail was four
  circulating echoes, 12% of its samples above the local RMS, against
  about 32% for noise; this tail is 31%: dense, not a flutter. It is
  voiced and levelled to the combs it replaces, band by band with pink
  noise through the send path: RT60 2.0 s at 125-500 Hz, 1.7 s at 1 kHz,
  1.2 s at 2.6 kHz; tone within about a dB of the combs from 125 Hz to
  8 kHz (a 2.6 kHz Butterworth at its input, because the combs answered
  dark and the network taps its lines before damping); return +1.26 dB
  over the send's input where the combs read +1.28. Cost: every delay is
  longer than a render quantum, so each stage runs as one loop over the
  block, and a rung-out room sleeps on a zero check. Live, 113 ms/s
  against the combs' 105 and 112 on two runs of the same seeded songs,
  inside run-to-run noise; offline, where timing is exact, the room and
  the echo's filter cost 3.5 ms more per rendered second. The
  worklet module has to be in a context before the room builds, so exports
  and the harnesses render through `offlineRender`, which loads it before
  making the offline context current (Tone.Offline switches first and
  awaits after, which would hand the live transport the offline clock).
  An engine without AudioWorklet gets the combs.
- **The saturator folds its blend into its curve and runs 2x.** It drives
  a bent tanh 14-20 dB deep, un-oversampled: a 7 kHz tone at -14 dBFS came
  back with inharmonic aliases 42 dB under it, where hats and the top of
  every saw live. Oversampling the shaper as it stood (in parallel with a
  dry gain) combed the two paths: the resampler delays the wet one, and
  the tone lost up to 8 dB at 44.1 kHz. The dry/wet sum now lives inside
  one curve, (1 - wet) x + wet f(x), exact under the shaper's linear
  interpolation, on a +-24 domain that holds the loudest juice over a
  full-scale bus. At "none" it measures identical to the old pair; at 2x
  the harmonic table is unchanged to the hundredth and aliasing sits at
  -71 dB (the audit's new aliasing row fails above -60). 4x bought
  nothing more, and oversampling the soft clip too bought 1-4 dB for
  the same cost again. Cost: +1.7 ms per rendered second offline.
- **The dry drums land on the sample.** Compressor lookahead is a whole
  number of frames (264 at 44.1 kHz, 288 at 48); the dry drum bus waited
  a flat 6.02 ms, which is 265.5 frames at 44.1 kHz. A DelayNode reads a
  half frame by averaging two samples, so the main drum sound went out
  through a two-tap lowpass (-2.4 dB at 10 kHz, -6 at 15) a sample and a
  half behind its parallel half: the audit's one failing row since the
  alignment work, now spread 0. The synth kits got up to 0.9 dB of top
  end back (calibrate's `hi` column), and the worst true peak over the
  audit's dice is -1.55 dBTP.
- **The echo darkens.** Repeats circulated at full bandwidth, stacking
  bright copies of the lead. A Butterworth lowpass at 3.2 kHz now sits in
  the feedback path: the first repeat is the note as played, each one
  after comes back darker, as tape and bucket-brigade delays do.

Measured and left for next: the synth drum kit is still Tone's
MembraneSynth and five NoiseSynths, whose envelope and frequency Signals
run every quantum while the kit is connected. It costs about 10-15 ms/s
of desktop render time over the sample bank on the third of rolls that
play it. Porting it to per-hit native nodes on the voice engine's
envelope mirror is the next render item, and it needs the same
event-for-event parity pass D31 did.

### D36 — The song outlives the page, and the screen stays on for it

From the December audit, with the builder's go-ahead (2026-12-28). A song
used to live only in the open page: a reload, a crash or Android clearing a
background tab replaced it with a fresh roll, undo history and all, with no
warning. And a phone left alone locks itself, which hides the page, which
stops the song, so a backing track (use case 2) lasted about as long as the
screen timeout.

- **The song on the screen is autosaved, and the next visit opens on it.**
  Written 800 ms after a finger lifts and again as the page hides, only when
  something changed, and only once something has been played or edited: a
  visit that just looked still gets a fresh roll. The cold open is unchanged
  for anyone new, and 🎲 is one tap away for anyone who isn't. "Keep on
  device" stays a separate slot that only moves when you press it, because a
  save you made on purpose must not be overwritten by a dice roll.
- **A song that can't be opened can't lock you out.** A flag goes up while
  the saved song loads. Finding it still up at the next start means the last
  try never finished, so the song is set aside (`noodles:autosave-stuck`)
  and a fresh one is dealt.
- **The screen is held awake while the song plays or a render runs**
  (Screen Wake Lock). The browser drops it when the page hides and refuses
  it in battery saver; then the phone sleeps as before.
- **Leaving the app stops the song.** Another app, the power button, a
  closed tab. The builder's call (2026-12-28): "it should stop playing when
  leaving the app, cleanly." What cleanly means is D40.
- **The engine follows the scene list** (`scenesChanged`). Undo, a delete or
  a move used to change the scenes under a transport that kept its old
  index, so undoing the scene you were hearing left the stop button lit over
  silence. A track now lands on a scene that exists, and a whole new song (a
  roll, a load) starts at its first scene, bar one.

### D37 — A key or scale change moves everything, by degree, and undo works where you are

From the December audit. Changing the key or scale rewrote only the first
bar of the bass and melody, so since every roll went to four bars (D21) three
bars in four kept playing in the old key. Slash chords lost their chosen
bass, and stored 7ths and 9ths stayed in the old scale.

- **Notes keep their degree** (`moveKey`). Every bar of every lane moves. In
  a new scale the third of C major becomes the third of C minor and stays on
  its chord; the old rule, "nearest scale note, looking up first", turned
  that E into an F over a C minor chord. Trying a scale and going back gives
  you the same song, which snapping never did. Notes from outside the scale
  have no degree and still snap, because the grid has no row to show them on.
- **A stored stack made of scale tones follows the scale; a borrowed chord
  rides the transposition.** I7 becomes the I7 of the new scale, and a flat
  VI stays a flat VI. Inversions survive both.
- **The piano roll's 🎲 and Arp read the chords.** The dice asks the player
  the song hired for a fresh line over this clip's progression, at this
  clip's length, where it used to scatter random scale notes. The arp climbs
  each bar's own chord from C4 (C2 for the bass) and grows a one-bar clip to
  the length of the progression; it used to squeeze all four chords into bar
  one, down where nothing can be heard.
- **Undo and redo work with an editor open.** The first press used to be
  spent on closing it. The editor, sound sheet or mixer now stays up and
  redraws over the restored song, on the same bar, chord and scroll position
  (`sheetAgain`, set by each opener that can be redrawn).
- **Delete Clip deletes the clip**: all its bars, its ride, its length and its
  launch settings, not only bar one.

### D38 — An export is what you're looking at, and nothing from a file is trusted

From the December audit. Master and Stems always rendered the arrangement,
so after a roll, with the whole session grid playing, the file held four bars
of scene one.

- **The File sheet says what it will render and how long it runs.** This
  scene, all scenes in order, or the arrangement, with a repeat count for the
  first two. It opens on the view you're in. "This scene" means the clips
  you're hearing, a mix of scenes included. The default is four times
  through, because a four-bar file is a loop and Export loop already makes a
  better one. A one-shot plays once; follow actions are left out, because
  they're a performance and ● record writes those down.
- **One gate for songs from outside** (`normalizeSong`): files, MIDI imports
  and the autosave. Numbers land in range, the scale has to be one of ours,
  clips have to point at scenes that exist. A project file's scale name used
  to go straight into the page as HTML, so a file from a stranger could run
  code in the app.
- **MIDI chords are stored root first.** The root is the note the others
  stack on best in thirds, with the bass part breaking ties, and a bass note
  from inside the chord makes it a slash chord. A plain triad of the key goes
  in as its degree. Chords used to be stored lowest pitch class first, so Am
  came in as a chord on C and only 10 of the 24 plain triads kept their root.
- **A damaged MIDI file can't freeze the page.** Lengths stop at the end of
  the file and songs at bar 512; the ledger says what was dropped.
- **Loading says how it went.** The message used to be written into a sheet
  that had just closed. The File sheet comes back open with it.

### D39 — In the arrangement, the clip on top is the clip you hear

From the December audit's smaller list.

- **Where clips overlap, the later one in the list sounds**, because that's
  the one drawn on top. It used to be the other way round: the clip you could
  see was silent. A clip you move or resize goes to the top. An old song with
  overlapping clips will now play the other one of the two in the overlap.
- **A clip can start partway into its scene** (`off`, in bars). Split's right
  half carries on where the left half stopped instead of starting the scene
  over, and so does what's left of a clip after ● record writes over its
  start. Songs without the field play from the top, as they did.
- **The iPhone's audio session is play-and-record while the mic is open**,
  then playback again. Playback is what gets the app past the silent switch
  (see `createAudio`), and by the W3C draft it also ends a mic track.
  Not tried on a device.

### D40 — Leaving the app ends the sound, not just the song

The builder's call on D36's open question (2026-12-28): stop on leaving, and
cleanly. It already stopped the transport, but not what was in the pipe. The
pad's release, the echo and two seconds of room were still inside, and a
phone that freezes the page freezes the audio clock with them, so they could
come out on the first tap back. A tapped pad with the song stopped wasn't
covered at all.

- **The output fades shut in 50 ms, and everything behind it is thrown
  away** (`audio.leave`): every voice ends, the room and the echo are
  emptied, the context goes to sleep. One gain between the live master and
  the speaker does the fade; it sits at unity otherwise, and exports never
  pass through it.
- **It is all written on the audio clock at once**, because the page may not
  get to run another line after it hides. If the clock froze halfway, the
  first tap back waits for the rest, at most 90 ms.
- **Nothing can start while the app is out of sight.** A tap whose samples
  were still loading when you left used to start the song behind your back.
- **An open mic take is dropped**, and the mic closes with it.
- **The Stop button takes back the drum hits already queued.** The clock runs
  a quarter second ahead, and only the synth voices were being called off, so
  the beat could land one or two more hits after Stop. Ringing notes still
  ring out there, as before.

Coming back never resumes by itself: the play button starts the scene you
were on, or the arrangement from its playhead. Checked in Node against the
automation the engine writes, not by ear and not on a phone.

### D41 — A launch lands on the next bar, and one clock says where the bar is

The last of the December audit's main findings, and the grid's smaller ones.
The help page always said a scene launches on the next bar. It waited for the
longest clip to finish, and since every roll went to four bars (D21) that was
up to four bars: 24 seconds at 40 BPM, which reads as a tap that did nothing.

- **A row starts from its top on the next bar line.** Tapping the row that's
  playing starts it over, and it blinks while it waits like any other. A tap
  in the last quarter second before the line is already too late for it (the
  clock runs that far ahead) and lands a bar later.
- **A clip launched on its own joins the phrase where it is**, bar three
  against bar three. Rolled lines walk four chords; starting one from its top
  over the third chord would play the first chord's notes there. Waiting for
  the longest clip used to hide this. A one-shot plays whole, so one longer
  than a bar still waits for the top of the phrase.
- **Notes held across the line end there** when their clip has been replaced.
- **Launching over the arrangement hands over on its next bar.** It used to
  play whatever the grid had last been doing until that ran out.
- **Every track shares one bar clock** (`barStep`). The step events used to
  read the bar off the chord clip, so with no chords playing the editor's
  cursor stood still and ● record wrote sixteen bars for every one. A clip
  shortened behind its own playhead wrapped mid-bar and stayed out of time.
- **A take is what you heard.** Launching with ● armed no longer adds a bar at
  the front, and a clip that joined mid-phrase goes into the arrangement at
  that bar (`off`, D39).
- **Play after stop brings back the clips you had**, a mix of scenes included.
  It used to start scene one whenever they weren't all from the same row.
- **Dragging a clip to another scene takes all of it**: length, ride, launch
  settings, and the chords' rate and octave (`swapClips`). A finger's drag no
  longer turns into a page scroll halfway; that part is not tried on a phone.
- **Scene names are unique** (`freeTag`): ✨, ✨2, ✨3. Old songs get theirs when
  they load.
