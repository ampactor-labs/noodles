// Tone.js engine. Per-track mixer channels (vol/pan/sends + meter), a morphable
// device per track (vector synthesis over four preset corners + a color/motion
// slot), note length + velocity, and a transport that loops a Scene or plays
// the Arrangement.
//
// One rule keeps the WAV export honest: buildGraph() is the ONLY place the
// signal chain exists. The live context and the offline renderer both call it,
// so "export sounds like the app" holds by construction. If you touch the
// chain, touch it there.
//
// The sound space, in one breath: each melodic track hosts FOUR synth layers,
// one per preset corner, each keeping its own oscillator and envelope. A patch
// is a point {x, y} between the corners — bilinear weights set layer levels
// (equal-power) and blend the shared tone controls (filter, drive, chorus).
// On top sits one color insert (crush/phase/trem/wob; drums allow crush
// only) with amount + motion, motion rates quantized to tempo divisions.
// Tape saturation is the master bus's job (the SAT stage below) — a per-track
// copy paid a full-time Vibrato per track for character the bus already
// supplies, so it was retired and the headroom spent on the bus itself.
// Corners are loudness-
// matched by measurement (npm run calibrate), the space between inherits it,
// and the per-track lane filters stay outside the explorable space — so any
// point a finger or a dice can reach is already mixed.

import * as Tone from "tone";
import { CHORDS, DRUM_VOICES, chordVoicing, harmonyChord, harmonyIndexAt, clipAt, clipBar, arrangeLength, clipLaunch, clipLengthBars, noteSlot, stepsFor, compHitAt, arpNoteAt, sceneAfter, queueAfter } from "./model.js";
import { store } from "./store.js";

// Per-track swing: offbeat lane steps get delayed by up to a third of a 16th
// (1.0 = full triplet feel). Each track reads its own amount, falling back to
// the global groove — the transport's built-in swing is retired so drums can
// sit in a different pocket than the bass. The 16th comes straight from
// song.tempo: a cached transport lookup only refreshed when a melodic note
// played, so drums-only grooves swung on the wrong tempo.
const swingOffsetFor = (song, track, laneStep) =>
  (laneStep % 2 === 1 ? ((((song.trackSwing?.[track] ?? song.swing) || 0) * (15 / song.tempo)) / 3) : 0) +
  // The humanizer: up to ±8 ms of per-hit drift at full depth — a player's
  // hands, not a machine's. Living here means both the live clock and the
  // offline render breathe the same way.
  (song.humanize ? (Math.random() * 2 - 1) * song.humanize * 0.008 : 0);

// Debug handles for the headless harnesses; lets calibrate/smoke/audit build
// Tone graphs without reaching into the bundle. __noodlesGraph is buildGraph
// itself: the audit measures the REAL chain rather than a reconstruction of it,
// which is the only way its numbers stay true when the chain changes.
if (typeof window !== "undefined") window.__noodlesTone = Tone;

// Tone prices an oscillator's STOPPED value with a 32-term scan of a 2048-partial
// inverse FFT — roughly 131k trig calls — and runs it on every LFO construction
// and every phase write. Chorus builds two, and a dice roll that swaps a color
// effect builds four to six more: measured 104-144 ms per roll and 252 ms of the
// cold open on a 4x-throttled phone proxy (.tmp/pa-3d-rollcost.mjs,
// .tmp/pa-1e-graphcost.mjs). The answer is a pure function of type, phase and
// partials, and this app cycles through a handful of configurations, so it is
// cacheable.
//
// The scan is not a pure function, though: `_getRealImaginary` rewrites
// `_partialCount` and refills `_partials` with 2047 computed amplitudes on its
// way through, and both are observable on the instance afterwards. So the entry
// carries the whole side effect and a hit restores it — same value, same
// `_partialCount`, same `_partials` — which makes the cache a drop-in for the
// computation rather than a bet that nobody reads what it left behind. Copying
// 2048 numbers still beats 131k trig calls by roughly fifty to one.
{
  const proto = Tone.Oscillator.prototype;
  const compute = proto.getInitialValue;
  const cache = new Map();
  proto.getInitialValue = function getInitialValue() {
    const key = this._type === "custom" ? `custom|${this._phase}|${this._partials}` : `${this._type}|${this._phase}`;
    const hit = cache.get(key);
    if (hit) {
      this._partialCount = hit.partialCount;
      this._partials = hit.partials.slice();
      return hit.value;
    }
    const value = compute.call(this);
    if (cache.size < 256) cache.set(key, { value, partialCount: this._partialCount, partials: this._partials.slice() });
    return value;
  };
}

// Plain arithmetic, not Tone.Frequency / Tone.Time: those minted a full Tone
// object per triggered note and per note stack — the same per-hit allocation
// class playSampleHit hunted (see its comment), steady GC food on the
// scheduling path. The double reciprocal reproduces Tone's own path
// (toFrequency() is 1/toSeconds(), toSeconds() is 1/mtof) bit-for-bit —
// verified identical across midi -12..140 (.tmp/perf-formula-oracle.mjs);
// without it 13 of 153 midis shift by one ulp. 15/bpm is bitwise equal to
// Time("16n").toSeconds() across 40..220 BPM, and reads the ACTIVE context's
// transport exactly as Tone.Time did, so offline renders keep their tempo.
const midiToFreq = (m) => 1 / (1 / (440 * Math.pow(2, (m - 69) / 12)));
// An export's step walk runs in slices between the live transport's own ticks,
// with the live context ambient, so it carries its song's 16th here for the
// length of each step: nudging the tempo mid-render can't bend the file.
let walkSixteenth = null;
const sixteenth = () => walkSixteenth ?? 15 / Tone.getTransport().bpm.value;

export const TRACK_KEYS = ["harmony", "drums", "bass", "melody"];
export const MELODIC_TRACKS = ["harmony", "bass", "melody"];

const DEFAULT_TRACK_VOLUME_DB = -6;
// The fader's range, exported because the mixer UI draws it. It used to keep
// its own copy of these three and of the defaults below, which is how the
// engine's idea of "send off" (-60) and the UI's (-30, the knob floor) drifted
// apart without either being wrong enough to notice: sendGain() calls anything
// at or under -29 silence, so both read as off and nothing ever disagreed
// audibly. One definition now, and it is the knob's floor, so a default
// round-trips through the strip unchanged.
export const TRACK_VOLUME_MIN_DB = -36;
export const TRACK_VOLUME_MAX_DB = 0;
export const clampTrackDb = (db) => Math.max(TRACK_VOLUME_MIN_DB, Math.min(TRACK_VOLUME_MAX_DB, Math.round(db)));
const SEND_FLOOR_DB = -30;
const clampSendDb = (db) => Math.max(SEND_FLOOR_DB, Math.min(0, Math.round(Number(db) || SEND_FLOOR_DB)));
// Dry by default: every send parks at the knob floor. The dry mix is the meaty
// one — the master chain does the gluing, and reverb/echo are there to be
// dialed in per track, not baked into the cold open. Reset Sends returns here.
export const MIX_DEFAULTS = Object.freeze({
  vol: DEFAULT_TRACK_VOLUME_DB,
  pan: 0,
  verb: SEND_FLOOR_DB,
  echo: SEND_FLOOR_DB,
  mute: false,
  solo: false,
});
// Relative to Tone.now(), which already includes the 0.25 s lookAhead — the
// press-to-first-sound total is lookAhead + this. 0.1 keeps the first tick
// ≥300 ms of scheduling room under the 50 ms ticker (was 0.18 when the ticker
// ran at 125 ms and needed the extra margin).
const PLAY_START_LEAD_TIME = "+0.1";

// --- Dynamics, with the gain nobody wrote taken back out ------------------
//
// Web Audio mandates an automatic makeup gain on every DynamicsCompressorNode.
// It is a pure function of (threshold, ratio, knee), it is applied whether or
// not the compressor is doing anything, and no API reports it — so a
// "compressor" here was also a gain stage, and the graph paid it three times
// over. `makeup` is that gain, measured through a real node at -60 dBFS
// (`npm run audit`, comps table) and subtracted right back out by makeComp().
// A compressor should compress. Re-measure after touching any of these.
const COMP_SPECS = {
  glue: { threshold: -20, ratio: 3, attack: 0.03, release: 0.25, knee: 12, makeup: 5.6 },
  input: { threshold: -20, ratio: 4, attack: 0.005, release: 0.15, knee: 12, makeup: 6.41 },
  drumParallel: { threshold: -24, ratio: 4.5, attack: 0.004, release: 0.13, knee: 12, makeup: 8.55 },
};
// Every DynamicsCompressorNode carries a fixed lookahead delay, identical
// across all four configs — it is the node, not the settings. It is
// inaudible on its own and ruinous in parallel: any bus that skips a
// compressor arrives EARLY and combs against the buses that don't. Every
// path into the master is delayed to this, and the kick duck is scheduled
// against it, so the graph sums in phase.
//
// It is a whole number of samples: the engine truncates 6 ms to frames
// (264 at 44.1 kHz, 288 at 48 kHz; npm run audit measures it). The dry drum
// bus used to wait a flat 6.02 ms, which is 265.5 frames at 44.1 kHz, and a
// DelayNode reads a half-frame delay by averaging two samples: the main drum
// sound went out through a two-tap lowpass (-2.4 dB at 10 kHz, -6 dB at 15)
// and still landed a sample and a half behind the parallel half it sums with
// (the audit's one failing row since the drums were aligned, D35).
const compLatency = (sampleRate) => Math.floor(sampleRate * 0.006) / sampleRate;

// --- Native voices ------------------------------------------------------------
//
// A melodic note is two native nodes built for that note and gone when it
// ends: an OscillatorNode and a GainNode carrying its envelope. That is the
// whole voice. It replaced Tone.PolySynth pools (D31), and the reason is
// the render thread, measured on Chrome (npm run probe:render; offline
// component bench in DECISIONS D31):
//
//   - A Tone.Synth voice is nine nodes, four of them ConstantSourceNodes that
//     never stop (frequency and detune for the omni and the inner oscillator,
//     the envelope signal). Chrome pulls those every render quantum whether
//     or not the voice is sounding, so an IDLE pooled voice cost as much as a
//     sounding one: 3.2 vs 3.5 ms of render time per second, against 0.6 for
//     a sounding native voice and nothing at all for one that does not exist.
//   - Tone drives the native oscillator's frequency through a connected
//     Signal, which forces Chrome's sample-accurate oscillator path (a wave
//     table lookup and an exp2 per sample). A plain value never does.
//
// The pools were "warm" on purpose (the stock GC churned them) and trimmed at
// boundaries to stop them growing across rolls; every one of those voices was
// on the render bill. Nothing here needs warming, trimming, or a GC: a voice
// exists exactly while it can make sound.
//
// The sound is Tone's, event for event. The envelope below writes the same
// automation Tone.Envelope writes — a linear attack, an exponential approach
// for decay and release with Tone's time constant (ln(t + 1) / ln 200), held
// at 90% and finished with a linear ramp — straight onto the gain param, with
// the voice's level folded in (Tone multiplied it one node later). A steal
// re-attacks the stolen oscillator from its current level at the new pitch,
// and a mono voice retriggered while it rings continues legato, both exactly
// as Tone's Monophonic did. The event list is mirrored here so any voice's
// level at any time is arithmetic, not a question for the browser.

// The wrapper node a natively built node connects to: a Tone node's input,
// followed down however many Tone layers sit in front of the real node.
const inputOf = (node) => {
  let n = node;
  while (n && n.input && n.input !== n) n = n.input;
  return n;
};

const LN200 = Math.log(200);
// Tone's exponentialApproachValueAtTime time constant.
const approachTc = (rampTime) => Math.log(rampTime + 1) / LN200;

// Level of a mirrored event list at time t, by Web Audio's rules: "set" jumps,
// "lin" ramps from the previous event's time and value, "tgt" approaches its
// target from wherever the curve stood when it began.
function envValueAt(ev, t) {
  let v = 0;
  let t0 = 0;
  let tgt = null;
  for (const e of ev) {
    if (e.t > t) {
      if (e.k === "lin" && !tgt) return e.t > t0 ? v + (e.v - v) * ((t - t0) / (e.t - t0)) : e.v;
      break;
    }
    if (e.k === "tgt") {
      if (tgt) v = tgt.v + (v - tgt.v) * Math.exp(-(e.t - t0) / tgt.tc);
      tgt = { v: e.v, tc: e.tc };
    } else {
      v = e.v;
      tgt = null;
    }
    t0 = e.t;
  }
  return tgt ? tgt.v + (v - tgt.v) * Math.exp(-(t - t0) / tgt.tc) : v;
}

// Tone.Envelope.triggerAttack as events: from `from` (0 for a fresh voice; the
// current level for a steal or a legato retrigger, which shortens the attack
// by the distance already covered, Tone's own arithmetic) up to vel, then the
// decay's approach to vel * sustain.
function pushAttack(ev, shape, t0, vel, from, sampleTime) {
  const attack = from > 0 ? (1 - from) * shape.a : shape.a;
  if (attack < sampleTime) {
    ev.push({ k: "set", t: t0, v: vel });
  } else {
    ev.push({ k: "set", t: t0, v: from });
    ev.push({ k: "lin", t: t0 + attack, v: vel });
  }
  if (shape.d && shape.s < 1) {
    const target = vel * shape.s;
    const ds = t0 + attack;
    const tc = approachTc(shape.d);
    ev.push({ k: "tgt", t: ds, v: target, tc });
    ev.push({ k: "set", t: ds + 0.9 * shape.d, v: target + (vel - target) * Math.exp((-0.9 * shape.d) / tc) });
    ev.push({ k: "lin", t: ds + shape.d, v: target });
  }
}

// Drop everything at or after t, keeping the curve's shape up to t: a linear
// ramp that spanned t is re-ended at t (what cancelAndHoldAtTime does). Writes
// the same cut to the native param when one is given. Returns the level at t.
function truncateAt(ev, t, param, level) {
  const v = envValueAt(ev, t);
  const i = ev.findIndex((e) => e.t >= t);
  if (i < 0) return v;
  const spanning = ev[i].k === "lin";
  ev.length = i;
  if (param) param.cancelScheduledValues(t);
  if (spanning) {
    ev.push({ k: "lin", t, v });
    param?.linearRampToValueAtTime(v * level, t);
  }
  return v;
}

// Tone.Envelope.triggerRelease at tr, on an event list that may still hold
// the attack and decay. Returns the time the voice is silent for good.
function pushRelease(ev, shape, tr, sampleTime) {
  const v = truncateAt(ev, tr);
  if (!(v > 0)) {
    // Already silent (a sustain-0 voice whose decay finished): Tone schedules
    // nothing, and the voice's last event is where it reached zero.
    const last = ev[ev.length - 1];
    return last ? Math.min(tr, last.t) : tr;
  }
  if (shape.r < sampleTime) {
    ev.push({ k: "set", t: tr, v: 0 });
    return tr;
  }
  const tc = approachTc(shape.r);
  ev.push({ k: "set", t: tr, v });
  ev.push({ k: "tgt", t: tr, v: 0, tc });
  ev.push({ k: "set", t: tr + 0.9 * shape.r, v: v * Math.exp((-0.9 * shape.r) / tc) });
  ev.push({ k: "lin", t: tr + shape.r, v: 0 });
  return tr + shape.r;
}

function writeEvents(param, ev, level, from = 0) {
  for (let i = from; i < ev.length; i++) {
    const e = ev[i];
    if (e.k === "set") param.setValueAtTime(e.v * level, e.t);
    else if (e.k === "lin") param.linearRampToValueAtTime(e.v * level, e.t);
    else param.setTargetAtTime(e.v * level, e.t, e.tc);
  }
}

// Tone time strings the callers use, against the graph's own transport tempo
// (live and offline both set it from song.tempo).
const noteSeconds = (dur) =>
  typeof dur === "number" ? dur : dur === "1n" ? 16 * sixteenth() : dur === "2n" ? 8 * sixteenth() : Tone.Time(dur).toSeconds();

// A voice ending this close to a new note is left to finish rather than
// re-used: its stop may already be past the point a new stop() can move.
const REUSE_MARGIN = 0.05;

// One oscillator wiring per corner wave. "fmsquare" is Tone's FMOscillator as
// this app configures it: a square carrier whose frequency a sawtooth at half
// the pitch swings by twice the pitch (harmonicity 0.5, modulation index 2).
function spawnVoice(raw, wave, dest, freq, t0) {
  const env = raw.createGain();
  env.gain.value = 0;
  env.connect(dest);
  const osc = raw.createOscillator();
  // t0: when the voice started; at: its latest strike (a steal or a legato
  // retrigger re-strikes it); tr: its release; end: silent for good.
  const v = { osc, env, mod: null, modGain: null, ev: [], t0, at: t0, tr: t0, end: t0 };
  if (wave === "fmsquare") {
    osc.type = "square";
    v.mod = raw.createOscillator();
    v.mod.type = "sawtooth";
    v.modGain = raw.createGain();
    v.mod.connect(v.modGain);
    v.modGain.connect(osc.frequency);
  } else {
    osc.type = wave;
  }
  setVoiceFreq(v, freq);
  osc.connect(env);
  osc.start(t0);
  v.mod?.start(t0);
  osc.onended = () => {
    osc.disconnect();
    env.disconnect();
    v.mod?.disconnect();
    v.modGain?.disconnect();
  };
  return v;
}
function setVoiceFreq(v, freq, at) {
  const write = (param, value) => (at == null ? (param.value = value) : param.setValueAtTime(value, at));
  write(v.osc.frequency, freq);
  if (v.mod) {
    write(v.mod.frequency, freq * 0.5);
    write(v.modGain.gain, freq * 2);
  }
}
// stop() may be called again to move a voice's end (a steal, a legato
// retrigger, a release-all): the last call wins in every current engine.
function stopVoice(v, end) {
  v.end = end;
  try {
    v.osc.stop(end);
    v.mod?.stop(end);
  } catch {
    // an engine that refuses a second stop keeps the first; the envelope
    // has already closed the voice either way
  }
}
// Release a sounding voice at `time` from wherever its envelope stands.
function releaseVoice(v, shape, time, level, sampleTime) {
  // A re-strike queued past `time` (a steal the lookahead already wrote)
  // takes its pitch change with it: the release rings the note sounding now.
  v.osc.frequency.cancelScheduledValues(time);
  v.mod?.frequency.cancelScheduledValues(time);
  v.modGain?.gain.cancelScheduledValues(time);
  truncateAt(v.ev, time, v.env.gain, level);
  const mark = v.ev.length;
  v.tr = time;
  const end = pushRelease(v.ev, shape, time, sampleTime);
  writeEvents(v.env.gain, v.ev, level, mark);
  stopVoice(v, Math.max(end, time));
}

// A layer: one preset corner's oscillator and envelope, a polyphony cap, and
// the morph weight as its output volume (the node PolySynth called volume).
// `pre` is a stage of the corner's own that sits between the voices and the
// weight (the bass corners' drives), so the weight scales the corner's
// finished sound instead of changing how hard the stage is driven.
class VoiceLayer {
  constructor(raw, preset, cap, srcDb, dest, name = "", pre = null) {
    this.raw = raw;
    this.name = name;
    this.wave = preset.osc || preset.wave;
    this.shape = { a: preset.attack, d: preset.decay, s: preset.sustain, r: preset.release };
    this.cap = cap;
    this.level = Tone.dbToGain(srcDb);
    this.out = new Tone.Volume(0).connect(dest);
    this.volume = this.out.volume;
    if (pre) pre.connect(this.out);
    this.input = inputOf(pre || this.out);
    this.voices = [];
  }
  // Voices that can still sound at or after t. Offline renders schedule the
  // whole song before the clock moves, so the horizon rides the note times.
  _live(t) {
    const horizon = Math.max(this.raw.currentTime, t - 0.3);
    if (this.voices.length && this.voices[0].end <= horizon) this.voices = this.voices.filter((v) => v.end > horizon);
    return this.voices;
  }
  triggerAttackRelease(freqs, dur, time, vel = 1) {
    const d = noteSeconds(dur);
    if (Array.isArray(freqs)) for (const f of freqs) this._note(f, d, time, vel);
    else this._note(freqs, d, time, vel);
  }
  _note(freq, dur, t0, vel) {
    const st = 1 / this.raw.sampleRate;
    const voices = this._live(t0);
    let sounding = 0;
    for (const v of voices) if (v.t0 <= t0 && v.end > t0 + REUSE_MARGIN) sounding++;
    if (sounding >= this.cap) {
      // At the cap: re-strike the oldest released voice (else the oldest) at
      // the new pitch from wherever its envelope stands, as the pool always
      // did. Nothing stealable (a burst denser than the cap, all at once)
      // drops the note, as Tone's pool does.
      let pick = null;
      for (const v of voices) {
        // never a voice struck at this instant: that is another note of the
        // chord being dealt right now
        if (!(v.at < t0 - 0.001 && v.end > t0 + REUSE_MARGIN)) continue;
        if (!pick) pick = v;
        if (v.tr <= t0) {
          pick = v;
          break;
        }
      }
      if (!pick) return;
      const from = truncateAt(pick.ev, t0, pick.env.gain, this.level);
      const mark = pick.ev.length;
      pushAttack(pick.ev, this.shape, t0, vel, from, st);
      pick.at = t0;
      pick.tr = t0 + dur;
      const end = pushRelease(pick.ev, this.shape, pick.tr, st);
      writeEvents(pick.env.gain, pick.ev, this.level, mark);
      setVoiceFreq(pick, freq, t0);
      stopVoice(pick, end);
      // Re-struck voices move to the back: they are the newest sound now.
      voices.splice(voices.indexOf(pick), 1);
      voices.push(pick);
      return;
    }
    const v = spawnVoice(this.raw, this.wave, this.input, freq, t0);
    pushAttack(v.ev, this.shape, t0, vel, 0, st);
    v.tr = t0 + dur;
    const end = pushRelease(v.ev, this.shape, v.tr, st);
    writeEvents(v.env.gain, v.ev, this.level);
    stopVoice(v, end);
    voices.push(v);
  }
  // Tone.PolySynth.releaseAll: every sounding voice releases from where it
  // stands; a note scheduled past `time` never starts.
  releaseAll(time) {
    const st = 1 / this.raw.sampleRate;
    for (const v of this._live(time)) {
      if (v.t0 > time) stopVoice(v, v.t0);
      else if (v.end > time && v.tr > time) releaseVoice(v, this.shape, time, this.level, st);
    }
  }
  // Every voice ends at `time`, mid-tail or not yet struck. The envelopes stay
  // where they are, so this clicks: it belongs under a shut door (leave).
  cut(time) {
    for (const v of this._live(time)) stopVoice(v, Math.max(v.t0, time));
    this.voices = [];
  }
}

// A monophonic voice (the pad's halo and root hint): Tone's Monophonic. A
// retrigger while the last note still rings keeps the same oscillator, jumps
// its pitch and re-attacks from the current level — legato, no gap.
class MonoVoice {
  constructor(raw, preset, srcDb, dest) {
    this.raw = raw;
    this.wave = preset.wave;
    this.shape = { a: preset.attack, d: preset.decay, s: preset.sustain, r: preset.release };
    this.level = Tone.dbToGain(srcDb);
    this.dest = dest;
    this.cur = null;
  }
  triggerAttackRelease(freq, dur, t0, vel = 1) {
    const st = 1 / this.raw.sampleRate;
    const d = noteSeconds(dur);
    const cur = this.cur;
    if (cur && cur.at < t0 && cur.end > t0 + REUSE_MARGIN) {
      const from = truncateAt(cur.ev, t0, cur.env.gain, this.level);
      const mark = cur.ev.length;
      pushAttack(cur.ev, this.shape, t0, vel, from, st);
      cur.at = t0;
      cur.tr = t0 + d;
      const end = pushRelease(cur.ev, this.shape, cur.tr, st);
      writeEvents(cur.env.gain, cur.ev, this.level, mark);
      setVoiceFreq(cur, freq, t0);
      stopVoice(cur, end);
      return;
    }
    if (cur && cur.end > t0) {
      // Rings on too briefly to carry the new note: let it close under it.
      stopVoice(cur, Math.min(cur.end, t0 + 0.005));
    }
    const v = spawnVoice(this.raw, this.wave, this.dest, freq, t0);
    pushAttack(v.ev, this.shape, t0, vel, 0, st);
    v.tr = t0 + d;
    const end = pushRelease(v.ev, this.shape, v.tr, st);
    writeEvents(v.env.gain, v.ev, this.level);
    stopVoice(v, end);
    this.cur = v;
  }
  triggerRelease(time) {
    const v = this.cur;
    if (!v || v.end <= time) return;
    if (v.t0 > time) stopVoice(v, v.t0);
    else if (v.tr > time) releaseVoice(v, this.shape, time, this.level, 1 / this.raw.sampleRate);
  }
  cut(time) {
    const v = this.cur;
    if (v && v.end > time) stopVoice(v, Math.max(v.t0, time));
    this.cur = null;
  }
}

// --- Native effects -----------------------------------------------------------
//
// Tone's effects are the same few native nodes wrapped in a great many more:
// every LFO is an oscillator, a waveshaper, a scale stage and three always-
// running ConstantSourceNodes; every wet knob is a StereoPanner-driven
// crossfade with its own ConstantSource; Tone.Filter drives its biquad's four
// params through four more. Chrome pulls every one of those every render
// quantum, and a connected biquad param is sample-accurate: the filter
// recomputed its coefficients (two trig calls and a pow) on every sample of
// every channel, for filters that never moved. Measured, render ms per second
// (Chrome, OfflineAudioContext, D31): 20 static Tone.Filters 45.9 vs 13.0
// native; Tone.Chorus 12.5; Tone.Phaser (10 stages) 51; Tone.Tremolo 11.6;
// Tone.AutoFilter 10.2; Tone.FeedbackDelay 4.0; Tone.Distortion 3.5.
//
// These are the same effects built from the parts that do the work, with
// Tone's parameter math kept exactly: an LFO's min..max is a center the param
// holds plus a swing an oscillator adds; Tone's phase-shifted LFOs are the
// same PeriodicWave Tone builds (sin(wt - phase)); a wet knob is Tone.CrossFade's
// equal-power law, cos and sin of wet * pi / 2. Each is a ToneAudioNode, so
// connect/disconnect and the color splice treat it like any Tone effect.

// A param write that answers a gesture or a transport step: a short ramp
// from `at` (the step's time, or the immediate clock for a finger). Tone's
// `.value =` lands at now(), which is currentTime PLUS the 0.25 s
// lookAhead, so every knob, fader, pad and mute written that way sounded a
// quarter second after the hand moved (D33). No `at` means construction or
// an offline render's setup, where now() is the right time.
function glide(param, value, at) {
  if (at == null) param.value = value;
  else param.rampTo(value, 0.02, at);
}

class NativeFx extends Tone.ToneAudioNode {
  constructor(name, stereo = false) {
    super();
    this.name = name;
    this.input = new Tone.Gain(1);
    this.output = new Tone.Gain(1);
    if (stereo) {
      // Tone's StereoEffect: mono sources are made stereo at the door.
      this.input.channelCount = 2;
      this.input.channelCountMode = "explicit";
    }
  }
}

// The underlying native node of a Tone/wrapper node, for the one knob the
// wrapper does not expose (automationRate).
const nativeNodeOf = (node) => {
  let n = node;
  while (n && !n._nativeAudioNode && n.input && n.input !== n) n = n.input;
  return n?._nativeAudioNode || null;
};
// Coefficients once per render quantum instead of once per sample, for a
// filter swept by a slow LFO: at 0.05-2 Hz the cutoff moves a fraction of a
// percent per 2.7 ms quantum, and the per-sample path paid two trig calls
// per sample per channel to draw the same curve.
function kRateFrequency(filter) {
  try {
    const nat = nativeNodeOf(filter);
    if (nat?.frequency && "automationRate" in nat.frequency) nat.frequency.automationRate = "k-rate";
  } catch {
    // an engine without automationRate keeps the a-rate curve
  }
}

// Tone.Filter's -24 dB/oct: two identical biquads in series. Returns the
// entry; the exit feeds `dest` and rides along as .exit.
function biquad24(opts, dest) {
  const a = new Tone.BiquadFilter(opts);
  const b = new Tone.BiquadFilter(opts);
  a.connect(b);
  b.connect(dest);
  a.exit = b;
  return a;
}

// Tone's LFO phase: sin(wt - phase), as the PeriodicWave Tone builds for it.
function phasedSine(raw, deg) {
  const osc = raw.createOscillator();
  if (deg) {
    const ph = (deg * Math.PI) / 180;
    osc.setPeriodicWave(raw.createPeriodicWave(new Float32Array([0, -Math.sin(ph)]), new Float32Array([0, Math.cos(ph)])));
  }
  return osc;
}

const crossfadeGains = (wet) => [Math.cos((wet * Math.PI) / 2), Math.sin((wet * Math.PI) / 2)];

// Tone.Chorus as configured here: sine, spread 180 (the right LFO half a cycle
// behind the left), no feedback. One oscillator drives both delay lines, the
// right through a negated swing: -sin(wt) is sin(wt - 180).
class NativeChorus extends NativeFx {
  constructor(raw, { frequency, delayTime, depth, wet }) {
    super("Chorus", true);
    this._center = delayTime / 1000;
    this._dry = new Tone.Gain(0).connect(this.output);
    this._wet = new Tone.Gain(0).connect(this.output);
    this.input.connect(this._dry);
    const split = raw.createChannelSplitter(2);
    const merge = raw.createChannelMerger(2);
    this.input.connect(split);
    this._l = new Tone.Delay({ delayTime: this._center, maxDelay: 1 });
    this._r = new Tone.Delay({ delayTime: this._center, maxDelay: 1 });
    split.connect(inputOf(this._l), 0);
    split.connect(inputOf(this._r), 1);
    this._l.connect(merge, 0, 0);
    this._r.connect(merge, 0, 1);
    merge.connect(inputOf(this._wet));
    this._lfo = raw.createOscillator();
    this._lfo.frequency.value = frequency;
    this._swingL = new Tone.Gain(0).connect(this._l.delayTime);
    this._swingR = new Tone.Gain(0).connect(this._r.delayTime);
    this._lfo.connect(inputOf(this._swingL));
    this._lfo.connect(inputOf(this._swingR));
    this._lfo.start();
    this.set({ depth, wet });
  }
  set({ depth, wet } = {}, at) {
    if (depth != null && depth !== this._depth) {
      this._depth = depth;
      const dev = this._center * depth;
      glide(this._swingL.gain, dev, at);
      glide(this._swingR.gain, -dev, at);
    }
    if (wet != null && wet !== this._wetValue) {
      this._wetValue = wet;
      const [a, b] = crossfadeGains(wet);
      glide(this._dry.gain, a, at);
      glide(this._wet.gain, b, at);
    }
    return this;
  }
}

// Tone.Phaser: `stages` allpass filters per channel (Q 10) swept linearly in
// Hz between base and base * 2^octaves by an LFO, the right channel half a
// cycle behind. The sweep is 0.1-2 Hz, so the allpasses take their cutoff
// once per quantum (kRateFrequency) — twenty filters of per-sample trig was
// the priciest single thing a dice roll could deal.
class NativePhaser extends NativeFx {
  constructor(raw, { frequency, octaves, baseFrequency, stages = 10, Q = 10 }) {
    super("Phaser", true);
    this._base = baseFrequency;
    this._octaves = octaves;
    this._dry = new Tone.Gain(0).connect(this.output);
    this._wet = new Tone.Gain(0).connect(this.output);
    this.input.connect(this._dry);
    const split = raw.createChannelSplitter(2);
    const merge = raw.createChannelMerger(2);
    this.input.connect(split);
    this._lfo = raw.createOscillator();
    this._lfo.frequency.value = frequency;
    this._swingL = new Tone.Gain(0);
    this._swingR = new Tone.Gain(0);
    this._lfo.connect(inputOf(this._swingL));
    this._lfo.connect(inputOf(this._swingR));
    this._filters = [];
    for (const [ch, swing] of [[0, this._swingL], [1, this._swingR]]) {
      let prev = null;
      for (let i = 0; i < stages; i++) {
        const f = new Tone.BiquadFilter({ type: "allpass", frequency: baseFrequency, Q });
        kRateFrequency(f);
        swing.connect(f.frequency);
        if (prev) prev.connect(f);
        else split.connect(inputOf(f), ch);
        prev = f;
        this._filters.push(f);
      }
      prev.connect(merge, 0, ch);
    }
    merge.connect(inputOf(this._wet));
    this._lfo.start();
    this._range();
  }
  // Writes skip unchanged values: updateColor runs on every patch write,
  // and a moved range is twenty param writes.
  _range(at) {
    const min = this._base;
    const max = this._base * Math.pow(2, this._octaves);
    const center = (min + max) / 2;
    if (center === this._center) return;
    this._center = center;
    const dev = (max - min) / 2;
    for (const f of this._filters) glide(f.frequency, center, at);
    glide(this._swingL.gain, dev, at);
    glide(this._swingR.gain, -dev, at);
  }
  update({ frequency, octaves, wet }, at) {
    if (frequency != null && frequency !== this._hz) {
      this._hz = frequency;
      this._lfo.frequency.value = frequency;
    }
    if (octaves != null) {
      this._octaves = octaves;
      this._range(at);
    }
    if (wet != null && wet !== this._wetValue) {
      this._wetValue = wet;
      const [a, b] = crossfadeGains(wet);
      glide(this._dry.gain, a, at);
      glide(this._wet.gain, b, at);
    }
  }
}

// Tone.Tremolo (sine, wet 1): each channel's gain swings 0.5 -/+ depth/2
// (min 1, max 0, amplitude depth), the two LFOs at phases 90 -/+ spread/2.
class NativeTremolo extends NativeFx {
  constructor(raw, { frequency, depth, spread }) {
    super("Tremolo", true);
    const split = raw.createChannelSplitter(2);
    const merge = raw.createChannelMerger(2);
    this.input.connect(split);
    this._lfos = [phasedSine(raw, 90 - spread / 2), phasedSine(raw, 90 + spread / 2)];
    this._swings = [];
    for (let ch = 0; ch < 2; ch++) {
      const amp = new Tone.Gain(0.5);
      split.connect(inputOf(amp), ch);
      amp.connect(merge, 0, ch);
      const swing = new Tone.Gain(0).connect(amp.gain);
      this._lfos[ch].connect(inputOf(swing));
      this._lfos[ch].frequency.value = frequency;
      this._swings.push(swing);
    }
    merge.connect(inputOf(this.output));
    for (const l of this._lfos) l.start();
    this.update({ depth });
  }
  update({ frequency, depth }, at) {
    if (frequency != null && frequency !== this._hz) {
      this._hz = frequency;
      for (const l of this._lfos) l.frequency.value = frequency;
    }
    if (depth != null && depth !== this._depth) {
      this._depth = depth;
      for (const sw of this._swings) glide(sw.gain, -0.5 * depth, at);
    }
  }
}

// Tone.AutoFilter (sine, depth 1, wet 1): a 12 dB lowpass at Q 1 swept
// linearly in Hz between base and base * 2^octaves. This one sweeps at the
// tempo (up to a 16th), fast enough that the cutoff keeps its per-sample
// path: the saving is the eleven wrapper nodes, not the filter math.
class NativeAutoFilter extends NativeFx {
  constructor(raw, { frequency, baseFrequency, octaves }) {
    super("AutoFilter");
    this._filter = new Tone.BiquadFilter({ type: "lowpass", frequency: baseFrequency, Q: 1 });
    this.input.connect(this._filter);
    this._filter.connect(this.output);
    this._lfo = raw.createOscillator();
    this._lfo.frequency.value = frequency;
    this._swing = new Tone.Gain(0).connect(this._filter.frequency);
    this._lfo.connect(inputOf(this._swing));
    this._lfo.start();
    this._base = baseFrequency;
    this._octaves = octaves;
    this._range();
  }
  _range(at) {
    const min = this._base;
    const max = this._base * Math.pow(2, this._octaves);
    if (min === this._min && max === this._max) return;
    this._min = min;
    this._max = max;
    glide(this._filter.frequency, (min + max) / 2, at);
    glide(this._swing.gain, (max - min) / 2, at);
  }
  update({ frequency, baseFrequency, octaves }, at) {
    if (frequency != null && frequency !== this._hz) {
      this._hz = frequency;
      this._lfo.frequency.value = frequency;
    }
    if (baseFrequency != null) this._base = baseFrequency;
    if (octaves != null) this._octaves = octaves;
    this._range(at);
  }
}

// The echo: y = delay(x + feedback * lowpass(y)). The first repeat is the
// note as played; every pass after it goes round through a Butterworth
// lowpass at 3.2 kHz (Q -3.01, which is Butterworth in Web Audio's decibel
// units, so the loop can never ring: D29), so each repeat comes back darker
// than the one before and the throw sits behind the lead instead of
// stacking bright copies of it on top. That is what every tape, bucket-
// brigade and plugin delay does in its loop; Tone's FeedbackDelay, which
// this replaced, didn't, and neither did this class until D35. The
// return's 160 Hz highpass already keeps the lows out of the loop.
//
// Drop what a delay loop is still holding: from t its output and its feedback
// stay shut for one trip round the line. What went in before t comes out into
// nothing, and the first thing put in after t comes out as the gates open.
function emptyLoop(gates, trip, t) {
  for (const [param, open] of gates) {
    param.cancelScheduledValues(t);
    param.setValueAtTime(0, t);
    param.setValueAtTime(open, t + trip);
  }
}

class NativeEcho extends NativeFx {
  constructor({ delayTime, feedback }) {
    super("FeedbackDelay");
    this._delay = new Tone.Delay({ delayTime, maxDelay: 1 });
    this.delayTime = this._delay.delayTime;
    this._damp = new Tone.BiquadFilter({ type: "lowpass", frequency: 3200, Q: -3.01 });
    this._fb = new Tone.Gain(feedback);
    this.input.connect(this._delay);
    this._delay.connect(this.output);
    this._delay.connect(this._damp);
    this._damp.connect(this._fb);
    this._fb.connect(this._delay);
    this._feedback = feedback;
  }
  empty(t) {
    emptyLoop([[this.output.gain, 1], [this._fb.gain, this._feedback]], this.delayTime.value, t);
  }
}

// --- The room (D35) -------------------------------------------------------------
//
// One AudioWorklet: four input diffusers into an eight-line feedback delay
// network, mono in and mono out. D29 left the room as four bare damped combs
// and named the fork: a Schroeder allpass taps a delay from inside its loop
// and from outside it, the native graph does not promise those are the same
// sample, and so diffusion had to wait for a room whose DSP is ours. Here
// every sample is this code's arithmetic, so the room renders identically
// every time on every browser (npm run audit renders it twice and compares).
//
// What the combs sounded like: four echoes per ~37 ms, circulating. That is
// a flutter, not a room - a buzzy ring on every snare and a metallic sheen
// on a held pad, and since D17 every roll plays through it. The diffusers
// smear each input into a burst before it reaches the network, and a
// Hadamard matrix feeds every line into every other on each pass, so the
// echo density multiplies instead of repeating.
//
// Voiced to the room it replaces: RT60 2.0 s in the lows, shortening
// through the mids (1.75 s at 1 kHz) and gone far sooner in the top (1 s at
// 2.6 kHz), through a one-pole lowpass per line scaled to its length (Jot's
// absorption), so every line decays at the same rate at every frequency.
// The tone and return level are matched in makeReverb. A silent input with
// the tail rung out skips the arithmetic, so a parked-but-built room costs a
// zero check per block.
const ROOM_WORKLET = `
class NoodlesRoom extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const o = (options && options.processorOptions) || {};
    const sr = sampleRate;
    const rt60 = o.rt60 || 2;
    const rt60Hi = o.rt60Hi || 0.5;
    const c = Math.cos((2 * Math.PI * (o.dampHz || 2600)) / sr);
    this.aps = [[0.00477, 0.75], [0.0036, 0.75], [0.01273, 0.625], [0.0093, 0.625]].map(([t, g]) => ({
      buf: new Float64Array(Math.max(129, Math.round(t * sr))), i: 0, g,
    }));
    this.lines = [0.0297, 0.0331, 0.0371, 0.0411, 0.0437, 0.0473, 0.0517, 0.0561].map((t) => {
      const n = Math.max(129, Math.round(t * sr));
      const d = n / sr;
      // the one-pole that takes this line to rt60Hi at dampHz: |H| = T there
      const T = Math.pow(10, (-3 * d) * (1 / rt60Hi - 1 / rt60));
      const A = 1 - T * T;
      const B = 1 - T * T * c;
      const a = A < 1e-9 ? 0 : (B - Math.sqrt(Math.max(0, B * B - A * A))) / A;
      return { buf: new Float64Array(n), i: 0, g: Math.pow(10, (-3 * d) / rt60), a, z: 0, o: new Float64Array(128), m: new Float64Array(128) };
    });
    this.x = new Float64Array(128);
    this.quiet = true;
    // blocks left before the room may sleep: the first echo takes 30 ms to come
    // out, so a very short sound is still inside while the output reads zero
    this.hold = 0;
    // The time to drop the tail at, when the app is left mid-song (leave).
    this.emptyAt = null;
    this.port.onmessage = (e) => (this.emptyAt = e.data.emptyAt);
  }
  empty() {
    for (const ap of this.aps) ap.buf.fill(0);
    for (const ln of this.lines) { ln.buf.fill(0); ln.z = 0; }
    this.quiet = true;
    this.hold = 0;
  }
  // Every delay here is longer than a render quantum, so nothing written in
  // this block is read in it: each stage runs as one tight loop over the
  // block instead of the whole network per sample.
  process(inputs, outputs) {
    const inp = inputs[0] && inputs[0][0];
    const out = outputs[0][0];
    const N = out.length;
    if (this.emptyAt !== null && currentTime >= this.emptyAt) {
      this.emptyAt = null;
      this.empty();
    }
    let live = false;
    if (inp) for (let n = 0; n < N; n++) if (inp[n] !== 0) { live = true; break; }
    this.hold = live ? Math.ceil((0.1 * sampleRate) / 128) : Math.max(0, this.hold - 1);
    if (!live && this.quiet) {
      out.fill(0);
      return true;
    }
    const x = this.x;
    if (live) for (let n = 0; n < N; n++) x[n] = inp[n];
    else x.fill(0);
    for (let k = 0; k < 4; k++) {
      const ap = this.aps[k];
      const buf = ap.buf;
      const len = buf.length;
      const g = ap.g;
      let i = ap.i;
      for (let n = 0; n < N; n++) {
        const d = buf[i];
        const v = x[n] + g * d;
        x[n] = d - g * v;
        buf[i] = v;
        if (++i === len) i = 0;
      }
      ap.i = i;
    }
    const L = this.lines;
    for (let k = 0; k < 8; k++) {
      const ln = L[k];
      const buf = ln.buf;
      const len = buf.length;
      const o = ln.o;
      let i = ln.i;
      for (let n = 0; n < N; n++) {
        o[n] = buf[i];
        if (++i === len) i = 0;
      }
    }
    const s8 = 0.35355339059327373;
    const o0 = L[0].o, o1 = L[1].o, o2 = L[2].o, o3 = L[3].o, o4 = L[4].o, o5 = L[5].o, o6 = L[6].o, o7 = L[7].o;
    const m0 = L[0].m, m1 = L[1].m, m2 = L[2].m, m3 = L[3].m, m4 = L[4].m, m5 = L[5].m, m6 = L[6].m, m7 = L[7].m;
    let peak = 0;
    for (let n = 0; n < N; n++) {
      const a0 = o0[n] + o1[n], a1 = o0[n] - o1[n], a2 = o2[n] + o3[n], a3 = o2[n] - o3[n];
      const a4 = o4[n] + o5[n], a5 = o4[n] - o5[n], a6 = o6[n] + o7[n], a7 = o6[n] - o7[n];
      const y = (a1 + a3 + a5 + a7) * s8;
      out[n] = y;
      if (y > peak) peak = y;
      else if (-y > peak) peak = -y;
      const b0 = a0 + a2, b1 = a1 + a3, b2 = a0 - a2, b3 = a1 - a3;
      const b4 = a4 + a6, b5 = a5 + a7, b6 = a4 - a6, b7 = a5 - a7;
      m0[n] = (b0 + b4) * s8; m1[n] = (b1 + b5) * s8; m2[n] = (b2 + b6) * s8; m3[n] = (b3 + b7) * s8;
      m4[n] = (b0 - b4) * s8; m5[n] = (b1 - b5) * s8; m6[n] = (b2 - b6) * s8; m7[n] = (b3 - b7) * s8;
    }
    for (let k = 0; k < 8; k++) {
      const ln = L[k];
      const buf = ln.buf;
      const len = buf.length;
      const m = ln.m;
      const g = ln.g;
      const a = ln.a;
      const b = 1 - a;
      const inj = k & 1 ? -s8 : s8;
      let i = ln.i;
      let z = ln.z;
      for (let n = 0; n < N; n++) {
        z = b * m[n] + a * z;
        buf[i] = g * z + inj * x[n];
        if (++i === len) i = 0;
      }
      ln.i = i;
      ln.z = z;
    }
    if (!this.hold && peak < 1e-6) {
      // rung out: clear the last -120 dB of state and sleep until input
      this.empty();
    } else {
      this.quiet = false;
    }
    return true;
  }
}
registerProcessor("noodles-room", NoodlesRoom);
`;
// The worklet room's return, matched by measurement to the combs' (see
// makeReverb): pink noise into the send path, steady state, return RMS over
// input RMS equal for both rooms.
const ROOM_RETURN = 2.22;
const ROOM_URL = typeof Blob !== "undefined" && typeof URL !== "undefined" && URL.createObjectURL
  ? URL.createObjectURL(new Blob([ROOM_WORKLET], { type: "text/javascript" }))
  : null;
// One module load per context, remembered. Resolves false where there is no
// AudioWorklet to load into; the room then builds its comb fallback.
const roomModules = new WeakMap();
export function roomModule(raw) {
  if (!roomModules.has(raw)) {
    const p = raw?.audioWorklet && ROOM_URL ? raw.audioWorklet.addModule(ROOM_URL).then(() => true, () => false) : Promise.resolve(false);
    p.then((ok) => (p.ok = ok));
    roomModules.set(raw, p);
  }
  return roomModules.get(raw);
}
// Tone.Offline with the room's module loaded into the offline context first.
// The load is async, and Tone.Offline switches the ambient context BEFORE it
// awaits its callback, so a load awaited inside that callback would leave
// every Tone.now() the live transport asks in the meantime answered by the
// offline clock. Here the context is created, loaded and only then made
// current, for a build that stays synchronous. Same signature as Tone.Offline,
// plus onProgress(0..1).
export async function offlineRender(callback, duration, channels = 2, sampleRate = Tone.getContext().sampleRate, onProgress = null) {
  const original = Tone.getContext();
  const context = new Tone.OfflineContext(channels, duration, sampleRate);
  await roomModule(context.rawContext);
  Tone.setContext(context);
  let rendering;
  try {
    callback(context);
    rendering = context.render();
  } finally {
    Tone.setContext(original);
  }
  const unwatch = onProgress ? watchRender(context, duration, onProgress) : null;
  try {
    return new Tone.ToneAudioBuffer(await rendering);
  } finally {
    unwatch?.();
  }
}
// How far a render has got, read off the two clocks that do the work: first
// Tone walks the steps and schedules every note (its own clock), then the
// browser renders the audio on its own thread (the native context's
// currentTime, which advances as it goes). Nothing here is a guess about how
// long a phone takes. The walk is the small part, so it gets the small share.
const WALK_SHARE = 0.12;
function watchRender(context, duration, onProgress) {
  const raw = context.rawContext;
  const done = (t) => Math.max(0, Math.min(1, (t || 0) / duration));
  const timer = setInterval(() => onProgress(WALK_SHARE * done(context.currentTime) + (1 - WALK_SHARE) * done(raw.currentTime)), 100);
  return () => clearInterval(timer);
}
if (typeof window !== "undefined") window.__noodlesOffline = offlineRender;

// Tone.Distortion at wet 1: Tone's curve, (3 + k) x 20deg / (pi + k|x|) with
// k = 100 * amount and a dead zone under 0.001, on a 1024-point table. At
// amount 0 it is a -9.5 dB linear stage (x / 3), which the bass corner trims
// were measured through. One fixed curve per bass corner, built once.
class NativeDrive extends NativeFx {
  constructor(amount) {
    super("Distortion");
    this._shaper = new Tone.WaveShaper();
    this.input.connect(this._shaper);
    this._shaper.connect(this.output);
    const k = amount * 100;
    const deg = Math.PI / 180;
    this._shaper.setMap((x) => (Math.abs(x) < 0.001 ? 0 : ((3 + k) * x * 20 * deg) / (Math.PI + k * Math.abs(x))));
  }
}

// A compressor that only compresses.
function makeComp(spec) {
  const comp = new Tone.Compressor({
    threshold: spec.threshold,
    ratio: spec.ratio,
    attack: spec.attack,
    release: spec.release,
    knee: spec.knee,
  });
  const trim = new Tone.Gain(Tone.dbToGain(-spec.makeup));
  comp.connect(trim);
  return { input: comp, output: trim };
}

// A WaveShaper over a wider input domain than ±1. WaveShaperNode clamps its
// input to ±1 and reads the curve across exactly that window, so a shaper
// meant to catch overshoots has to scale the signal in and write the curve to
// match — otherwise every overshoot lands on the curve's clamped endpoint
// instead of on the curve. `curve` is written in real amplitude; `domain` is
// how far out it stays honest. Returns [input, output]: connect through both.
function makeShaper(curve, domain, length, oversample = "none") {
  const node = new Tone.WaveShaper((x) => curve(x * domain), length);
  node.oversample = oversample;
  const scale = new Tone.Gain(1 / domain).connect(node);
  return [scale, node];
}
const SOURCE_LEVEL_DB = {
  harmonyPad: -9,
  harmonyHalo: -23,
  harmonyRoot: -29,
  bass: -7,
  melody: -7,
  kick: 0,
  snare: 5,
  hat: -5,
  open: -8,
  clap: 3,
  perc: -10,
};
const KICK_DUCK_GAIN = Tone.dbToGain(-12);
// Both drum bus levels mean what they say now. They used not to: the return's
// -8 dB rode on top of the drum parallel's +8.55 dB of spec makeup, so the
// parallel path was really +0.55 dB — louder than the dry bus it was meant to
// sit under — while the 6 ms comb quietly subtracted it back out. Two large
// errors that partly cancelled, which is why neither showed up by ear. With
// the makeup gone and the comb aligned, the parallel path adds weight for the
// first time, so it is set where a parallel drum bus belongs: under the dry,
// filling in rather than leading. The dry trim carries the melodic tracks'
// input-comp makeup (-6.41 dB) that drums never paid, which is what kept the
// drums balanced against them by accident.
const DRUM_DRY_GAIN = Tone.dbToGain(-7.4);
const DRUM_PARALLEL_GAIN = Tone.dbToGain(-13.4);
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// The send knobs sweep -30..0 dB; the bottom of the range is "off".
const sendGain = (db) => (db <= -29 ? 0 : Tone.dbToGain(db));

// Cut [startSec, endSec) out of a rendered buffer into a fresh AudioBuffer —
// used to keep the second cycle of a seamless loop render.
function sliceBuffer(buf, startSec, endSec) {
  const sr = buf.sampleRate;
  const ch = buf.numberOfChannels;
  const start = Math.max(0, Math.floor(startSec * sr));
  const end = Math.min(buf.length, Math.floor(endSec * sr));
  const out = new AudioBuffer({ length: Math.max(1, end - start), numberOfChannels: ch, sampleRate: sr });
  for (let c = 0; c < ch; c++) out.copyToChannel(buf.getChannelData(c).subarray(start, end), c);
  return out;
}

function scheduleKickDuck(param, time, latency) {
  // The duck fires where the kick is HEARD, not where it was scheduled. Gain
  // automation lands in absolute context time, but the signal it acts on has
  // been through a compressor's lookahead to get here — so a duck scheduled at
  // the kick's note time ducked a pocket the kick hadn't arrived in yet.
  const at = time + latency;
  // Hold whatever the gain is at the kick instant: resetting to 1 first put a
  // +12 dB step on the music bus at the head of every kick — a tick on
  // sustained pads, worst on dense patterns where the bus never fully recovers.
  param.cancelAndHoldAtTime(at);
  param.linearRampToValueAtTime(KICK_DUCK_GAIN, at + 0.008);
  param.exponentialRampToValueAtTime(1, at + 0.25);
}

// --- Preset corners (like drum kits, one set per track) ---
// gain values are trims measured so every corner of a track lands at the same
// loudness — morphing or randomizing must never change the mix balance.
const HARMONY_PRESETS = {
  pad:     { osc: "sawtooth", filter: 1200, attack: 0.35, decay: 1.5, sustain: 0.8, release: 1.2, chorusWet: 0.4, chorusDepth: 0.7, gain: -4.5 },
  keys:    { osc: "sine",     filter: 3000, attack: 0.01, decay: 0.4, sustain: 0.2, release: 0.4, chorusWet: 0.15, chorusDepth: 0.3, gain: -3 },
  ambient: { osc: "triangle", filter: 800,  attack: 1.0,  decay: 2.0, sustain: 0.9, release: 2.5, chorusWet: 0.8,  chorusDepth: 0.9, gain: -6 },
  stab:    { osc: "square",   filter: 2500, attack: 0.01, decay: 0.2, sustain: 0.0, release: 0.2, chorusWet: 0.1,  chorusDepth: 0.2, gain: 3 },
};
export const HARMONY_PRESET_NAMES = Object.keys(HARMONY_PRESETS);

const BASS_PRESETS = {
  deep:   { wave: "sine",     cutoff: 500,  attack: 0.01,  decay: 0.3,  sustain: 0.7,  release: 0.3, gain: -4, drive: 0, detune: 0 },
  bright: { wave: "sawtooth", cutoff: 2500, attack: 0.02,  decay: 0.15, sustain: 0.4,  release: 0.2, gain: -3, drive: 0.1, detune: 0 },
  pluck:  { wave: "fmsquare", cutoff: 1800, attack: 0.001, decay: 0.2,  sustain: 0.1,  release: 0.1, gain: -4.5, drive: 0.5, detune: 0 },
  sub:    { wave: "triangle", cutoff: 350,  attack: 0.05,  decay: 0.4,  sustain: 1.0,  release: 0.4, gain: -9.5, drive: 0.35, detune: 0 },
};
export const BASS_PRESET_NAMES = Object.keys(BASS_PRESETS);

const MELODY_PRESETS = {
  lead:  { wave: "sawtooth", cutoff: 3500, attack: 0.02,  decay: 0.2,  sustain: 0.4, release: 0.3, gain: -5.5 },
  bell:  { wave: "sine",     cutoff: 4000, attack: 0.001, decay: 0.8,  sustain: 0.0, release: 0.6, gain: -7 },
  synth: { wave: "square",   cutoff: 2000, attack: 0.01,  decay: 0.15, sustain: 0.2, release: 0.15, gain: -6 },
  pluck: { wave: "triangle", cutoff: 2800, attack: 0.005, decay: 0.1,  sustain: 0.0, release: 0.1, gain: 1.5 },
};
export const MELODY_PRESET_NAMES = Object.keys(MELODY_PRESETS);

const PRESET_TABLES = { harmony: HARMONY_PRESETS, bass: BASS_PRESETS, melody: MELODY_PRESETS };
// Per-track color sets. Drums keep crush only: pitch/filter modulation (wob,
// trem, phase) smears transients that ARE the drum, and "tape" is gone
// everywhere (see the header note — the master saturator owns that job).
// normalizePatch coerces anything outside a track's set to "none", which is
// also how old saved projects with retired colors load clean.
export const COLOR_NAMES = ["none", "crush", "phase", "trem", "wob"];
export const TRACK_COLORS = {
  harmony: COLOR_NAMES,
  drums: ["none", "crush"],
  bass: COLOR_NAMES,
  melody: COLOR_NAMES,
};
export const colorNamesFor = (track) => TRACK_COLORS[track] || COLOR_NAMES;

// Tight, dead kits — funk / UK garage register (short decays, damped).
const KITS = {
  garage: {
    kick: { pitchDecay: 0.018, octaves: 4, envelope: { attack: 0.001, decay: 0.16, sustain: 0 } },
    snare: 0.09,
    hat: { decay: 0.018, resonance: 6000 },
    open: { decay: 0.22, resonance: 6400 },
    clap: 0.09,
    perc: { decay: 0.055, center: 5600 },
    gain: 4,
  },
  funk: {
    kick: { pitchDecay: 0.03, octaves: 5, envelope: { attack: 0.001, decay: 0.2, sustain: 0 } },
    snare: 0.12,
    hat: { decay: 0.026, resonance: 5000 },
    open: { decay: 0.32, resonance: 5200 },
    clap: 0.11,
    perc: { decay: 0.07, center: 4800 },
    gain: 2.5,
  },
  clean: {
    kick: { pitchDecay: 0.04, octaves: 6, envelope: { attack: 0.001, decay: 0.4, sustain: 0 } },
    snare: 0.17,
    hat: { decay: 0.05, resonance: 4000 },
    open: { decay: 0.45, resonance: 4300 },
    clap: 0.14,
    perc: { decay: 0.09, center: 4200 },
    gain: -1.5,
  },
  // The fourth corner: trap/808 register — long boomy kick, crisp tight hats,
  // fat snare/clap tails. Gives the kit pad its BR corner and the dice a
  // heavier place to land.
  heavy: {
    kick: { pitchDecay: 0.08, octaves: 7, envelope: { attack: 0.001, decay: 0.7, sustain: 0 } },
    snare: 0.22,
    hat: { decay: 0.012, resonance: 9000 },
    open: { decay: 0.16, resonance: 8600 },
    clap: 0.18,
    perc: { decay: 0.045, center: 6400 },
    gain: -5,
  },
};
export const KIT_NAMES = Object.keys(KITS);

// The sample bank: real one-shots, generated by scripts/make-samples.mjs and
// bundled under samples/. Four kits as morph corners, same pad as everything
// else — morphing crossfades the top-2 kits' one-shots per hit. gain values
// are measured trims (npm run calibrate) like every other corner table.
const SAMPLE_KITS = {
  street: { gain: -2.5 },
  warm: { gain: -4.5 },
  dusty: { gain: -6.5 },
  "808": { gain: -7.5 },
};
// NOT Object.keys(SAMPLE_KITS): "808" is an integer-like key and JS
// enumerates those first, which silently rotated the corner map once.
export const SAMPLE_KIT_NAMES = ["street", "warm", "dusty", "808"];
// Voice balance inside the sample bank (one-shots are peak-normalized, so
// musical balance is set here, then verified by the calibrate drum stems).
const SAMPLE_VOICE_DB = { kick: 0, snare: -2, hat: -8, open: -9, clap: -5, perc: -12 };
// Conditioning targets for user-recorded one-shots: the median per-voice RMS
// of the bundled library INCLUDING each kit's trim (measured, .tmp receipt).
// A mouth-boom lands at library loudness by construction, not by luck.
const USER_TARGET_RMS_DB = { kick: -14, snare: -17, hat: -27, open: -25, clap: -23, perc: -26 };
export const DRUM_BANKS = ["sample", "synth"];

const sampleBuffers = {};
let samplesReady = false;
let samplesLoading = null;
function loadSamples() {
  if (samplesLoading) return samplesLoading;
  const base = import.meta.env?.BASE_URL || "/";
  samplesLoading = Promise.allSettled(
    SAMPLE_KIT_NAMES.flatMap((kit) =>
      DRUM_VOICES.map(
        (voice) =>
          new Promise((resolve, reject) => {
            const buffer = new Tone.ToneAudioBuffer(
              `${base}samples/${kit}-${voice}.wav`,
              () => {
                (sampleBuffers[kit] ||= {})[voice] = buffer;
                resolve();
              },
              reject
            );
          })
      )
    )
  ).then((results) => {
    samplesReady = results.some((r) => r.status === "fulfilled");
    const failed = results.filter((r) => r.status === "rejected").length;
    if (failed) console.warn(`noodles: ${failed} drum samples failed to load; synth kit covers the gaps`);
  });
  return samplesLoading;
}

// User-loaded one-shots, one per voice.
const userSamples = {};

// --- Device memory (DECISIONS D14): user one-shots and the chop kit
// survive reloads via IndexedDB — raw Float32 channels, so project files
// stay small, portable JSON while the phone remembers its own sounds.
// Every path is try/caught: private mode degrades to session-scoped, which
// is exactly what the app was yesterday.
const IDB_NAME = "noodles-samples";
function idbOpen() {
  return new Promise((resolve, reject) => {
    const rq = indexedDB.open(IDB_NAME, 1);
    rq.onupgradeneeded = () => rq.result.createObjectStore("samples");
    rq.onsuccess = () => resolve(rq.result);
    rq.onerror = () => reject(rq.error);
  });
}
async function idbPut(key, value) {
  try {
    const db = await idbOpen();
    await new Promise((resolve, reject) => {
      const tx = db.transaction("samples", "readwrite");
      tx.objectStore("samples").put(value, key);
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch {
    // private mode or quota: this sound stays session-scoped
  }
}
async function idbEntries() {
  try {
    const db = await idbOpen();
    const out = await new Promise((resolve, reject) => {
      const tx = db.transaction("samples", "readonly");
      const store = tx.objectStore("samples");
      const keys = store.getAllKeys();
      const vals = store.getAll();
      tx.oncomplete = () => resolve(keys.result.map((k, i) => [k, vals.result[i]]));
      tx.onerror = () => reject(tx.error);
    });
    db.close();
    return out;
  } catch {
    return [];
  }
}
const packBuffer = (buffer) => ({
  sampleRate: buffer.sampleRate,
  channels: Array.from({ length: buffer.numberOfChannels }, (_, c) => buffer.getChannelData(c).slice()),
});
function unpackBuffer(packed) {
  const b = new AudioBuffer({ length: packed.channels[0].length, numberOfChannels: packed.channels.length, sampleRate: packed.sampleRate });
  packed.channels.forEach((ch, c) => b.copyToChannel(ch, c));
  return b;
}
async function restoreSavedSamples() {
  const rows = await idbEntries();
  const meta = rows.find(([k]) => k === "chopmeta")?.[1];
  const breathe = () => new Promise((resolve) => setTimeout(resolve, 0));
  for (const [key, v] of rows) {
    if (!v?.channels?.length) continue;
    try {
      if (key === "chop" && !chopKit) {
        // Cap old oversized rows, and give the unpack copy and the slice
        // scan their own tasks — the restore must never be one long freeze.
        const cap = Math.round(CHOP_MAX_SEC * (v.sampleRate || 44100));
        const packed = { ...v, channels: v.channels.map((ch) => (ch.length > cap ? ch.subarray(0, cap) : ch)) };
        const buffer = unpackBuffer(packed);
        await breathe();
        const mode = (meta?.mode || v.mode) === "grid" ? "grid" : "auto";
        chopKit = { buffer, slices: sliceChops(buffer, mode), name: v.name || "sample", mode };
      } else if (key.startsWith("drum:")) {
        const voice = key.slice(5);
        if (!userSamples[voice]) userSamples[voice] = { buffer: new Tone.ToneAudioBuffer(unpackBuffer(v)), name: v.name || "saved" };
      }
      await breathe();
    } catch {
      // one bad row never blocks the rest
    }
  }
}

// --- The chop deck (DECISIONS D6, shape per P4): one sample, sliced onto
// the melody rows. Session-scoped like the user drum one-shots — the same
// open persistence fork covers both. The buffer is normalized ONCE at load
// (RMS to -16 dBFS under a -1 dB peak cap, baked into a copy) so any chop
// sits in the mix like a preset instead of at the mercy of the file.
let chopKit = null; // { buffer, slices: [{start, dur}], name, mode }
const CHOP_TARGET_RMS = Math.pow(10, -16 / 20);

function sliceChops(buffer, mode) {
  const dur = buffer.length / buffer.sampleRate;
  if (mode === "grid") return Array.from({ length: 16 }, (_, i) => ({ start: (dur * i) / 16, dur: dur / 16 }));
  // Transients: frame RMS jumping past its running floor, 60 ms refractory.
  const data = buffer.getChannelData(0);
  const frame = 512;
  const sr = buffer.sampleRate;
  const onsets = [];
  let floor = 0.003;
  for (let i = 0; i + frame <= data.length; i += frame) {
    let sum = 0;
    for (let j = i; j < i + frame; j++) sum += data[j] * data[j];
    const rms = Math.sqrt(sum / frame);
    const t = i / sr;
    const last = onsets.length ? onsets[onsets.length - 1] : -1;
    if (rms > 0.02 && rms > floor * 2.4 && t - last > 0.06 && onsets.length < 16) onsets.push(t);
    floor = floor * 0.92 + rms * 0.08;
  }
  // Too few hits to be a groove: fall back to the grid, never to nothing.
  if (onsets.length < 4) return sliceChops(buffer, "grid");
  if (onsets[0] > 0.02) onsets.unshift(0);
  return onsets.slice(0, 16).map((start, i, a) => ({ start, dur: (i + 1 < a.length ? a[i + 1] : dur) - start }));
}

// Thirty seconds is the ceiling: chops are grooves and breaks, not songs,
// and every cost downstream — normalize, slice scan, the IDB pack, the boot
// restore — is a copy of this length on the MAIN thread. Unbounded, a
// full-song upload froze boot for hundreds of milliseconds (measured 388 ms
// on a desktop; multiply for the A16).
const CHOP_MAX_SEC = 30;
async function decodeChop(arrayBuffer, name, mode) {
  const raw = await Tone.getContext().rawContext.decodeAudioData(arrayBuffer);
  const length = Math.min(raw.length, Math.round(CHOP_MAX_SEC * raw.sampleRate));
  const ch0 = raw.getChannelData(0);
  let peak = 0;
  let sumSq = 0;
  for (let i = 0; i < length; i++) {
    const a = Math.abs(ch0[i]);
    if (a > peak) peak = a;
    sumSq += ch0[i] * ch0[i];
  }
  const rms = Math.sqrt(sumSq / length) || 1e-6;
  const gain = Math.min(CHOP_TARGET_RMS / rms, 0.891 / (peak || 1));
  const buffer = new AudioBuffer({ length, numberOfChannels: raw.numberOfChannels, sampleRate: raw.sampleRate });
  for (let c = 0; c < raw.numberOfChannels; c++) {
    const src = raw.getChannelData(c);
    const dst = buffer.getChannelData(c);
    for (let i = 0; i < length; i++) dst[i] = src[i] * gain;
  }
  chopKit = { buffer, slices: sliceChops(buffer, mode), name, mode };
  idbPut("chop", { name, mode, ...packBuffer(buffer) });
  return { name, count: chopKit.slices.length };
}

// Rows are slices, and rows past the last slice replay the set at double
// rate — D6's per-slice repitch paid for by row height instead of a knob.
// Raw context nodes per hit, the playSampleHit discipline; a 4 ms tail ramp
// declicks the slice edge.
function playSliceOn(g, n, time) {
  const count = chopKit.slices.length;
  const row = n.midi - 60;
  const idx = ((row % count) + count) % count;
  const rate = Math.pow(2, Math.max(0, Math.floor(row / count)));
  const s = chopKit.slices[idx];
  const ctx = g.chopGain.context.rawContext;
  const src = ctx.createBufferSource();
  src.buffer = chopKit.buffer;
  src.playbackRate.value = rate;
  const level = ctx.createGain();
  const vel = n.vel ?? 0.9;
  const bufDur = Math.min(s.dur, sixteenth() * (n.len || 1) * rate + 0.01);
  const endT = time + bufDur / rate;
  level.gain.setValueAtTime(vel, time);
  level.gain.setValueAtTime(vel, Math.max(time, endT - 0.004));
  level.gain.linearRampToValueAtTime(0, endT);
  src.connect(level);
  level.connect(g.chopGain.input);
  src.onended = () => {
    src.disconnect();
    level.disconnect();
  };
  src.start(time, s.start, bufDur);
}

// Condition a raw take into a one-shot that sits beside the bundled library:
// find the onset, trim the room before it and the noise after it, fade the
// edges, cap at 1.5 s, and normalize to the voice's library RMS target under
// a -1 dBFS peak ceiling (peak-normalizing alone left the level hostage to
// the take's crest factor). This is the difference between "cute demo" and a
// mouth-boom that actually knocks.
function conditionOneShot(voice, audioBuf) {
  const sr = audioBuf.sampleRate;
  const src = audioBuf.getChannelData(0);
  let peak = 0;
  for (let i = 0; i < src.length; i++) peak = Math.max(peak, Math.abs(src[i]));
  if (peak < 0.003) throw new Error("too quiet");
  const startThresh = peak * 0.12;
  let start = 0;
  while (start < src.length && Math.abs(src[start]) < startThresh) start++;
  start = Math.max(0, start - Math.floor(0.003 * sr));
  const tailThresh = peak * 0.02;
  let end = src.length - 1;
  while (end > start && Math.abs(src[end]) < tailThresh) end--;
  end = Math.min(src.length, end + Math.floor(0.02 * sr));
  const len = Math.min(end - start, Math.floor(1.5 * sr));
  if (len < Math.floor(0.01 * sr)) throw new Error("too short");
  const out = Tone.getContext().rawContext.createBuffer(1, len, sr);
  const dst = out.getChannelData(0);
  let localPeak = 0;
  let sumSq = 0;
  for (let i = 0; i < len; i++) {
    dst[i] = src[start + i];
    localPeak = Math.max(localPeak, Math.abs(dst[i]));
    sumSq += dst[i] * dst[i];
  }
  const rms = Math.sqrt(sumSq / len) || 1e-6;
  const target = Math.pow(10, (USER_TARGET_RMS_DB[voice] ?? -17) / 20);
  const gain = Math.min(target / rms, 0.891 / (localPeak || 1));
  const fadeIn = Math.floor(0.002 * sr);
  const fadeOut = Math.min(Math.floor(0.02 * sr), Math.floor(len / 4));
  for (let i = 0; i < len; i++) {
    let v = dst[i] * gain;
    if (i < fadeIn) v *= i / fadeIn;
    if (i >= len - fadeOut) v *= (len - i) / fadeOut;
    dst[i] = v;
  }
  return out;
}

// Corner order = table order, laid out TL, TR, BL, BR on the XY pad. Drums
// morph too: the synth bank blends kit scalars, the sample bank crossfades
// one-shots.
export const CORNERS = {
  harmony: HARMONY_PRESET_NAMES,
  bass: BASS_PRESET_NAMES,
  melody: MELODY_PRESET_NAMES,
  drums: KIT_NAMES,
};
export const drumCornerNames = (patch) => (patch.bank === "synth" ? KIT_NAMES : SAMPLE_KIT_NAMES);

// --- Patch specs: { x, y, color, amount, motion } for every track; drums add
// bank ("sample" | "synth") and pins ({ voice: sampleName | "user" }). ---
export function defaultPatch(track) {
  const p = { x: 0, y: 0, color: "none", amount: 0.5, motion: 0.5 };
  if (track === "drums") {
    p.bank = "sample";
    p.pins = {};
  }
  if (track === "melody") p.source = "synth";
  return p;
}

const clamp01 = (v) => Math.max(0, Math.min(1, Number(v) || 0));

function normalizePatch(track, raw = {}) {
  const p = { ...defaultPatch(track), ...raw };
  p.color = colorNamesFor(track).includes(p.color) ? p.color : "none";
  p.amount = clamp01(p.amount);
  p.motion = clamp01(p.motion);
  p.x = clamp01(p.x);
  p.y = clamp01(p.y);
  if (track === "drums") {
    p.bank = DRUM_BANKS.includes(p.bank) ? p.bank : "sample";
    const pins = {};
    for (const v of DRUM_VOICES) {
      const pin = p.pins?.[v];
      if (typeof pin === "string" && pin) pins[v] = pin;
    }
    p.pins = pins;
  }
  if (track === "melody") p.source = p.source === "chops" ? "chops" : "synth";
  return p;
}

// Bilinear corner weights for a point in the pad.
function cornerWeights(patch) {
  const { x, y } = patch;
  return [(1 - x) * (1 - y), x * (1 - y), (1 - x) * y, x * y];
}

// The melodic morph's mix (D33): bilinear corner weights with a floor taken
// off and renormalized. Every layer's output gain, the voices a note
// triggers, the blended trim and the blended tone controls all follow these
// gains, so the whole sound is one continuous function of the point.
//
// It replaced "the two heaviest corners, renormalized", which was
// discontinuous twice over. Where the second and third corners swap rank the
// pair flipped, so the next note jumped timbre. Worse, a corner that left the
// pair was muted at once: its layer held every voice already sounding, so
// dragging across the pad mid-chord cut the chord out until the next attack
// (measured: a held pad fell -29 -> -38 dB, the halo and root hint alone,
// for the rest of the bar). With a floor, a corner's gain reaches zero
// smoothly as its weight falls to the floor, so a sounding voice fades with
// the drag instead of vanishing, and a new corner fades in at the next note.
// At 0.18 the pad averages 2.05 sounding corners over its area (the pair
// rule: 2.00); all four sound only in the central 4% of the pad.
const MORPH_FLOOR = 0.18;
function morphGains(patch) {
  const e = cornerWeights(patch).map((w) => Math.max(0, w - MORPH_FLOOR));
  const sum = e[0] + e[1] + e[2] + e[3];
  return e.map((v) => v / sum);
}

// The drum sample bank's crossfade per hit: the two heaviest kits,
// renormalized. One-shots sustain nothing, so a pair switching between hits
// can't cut a sound off, and four kick recordings summed would smear the
// transient the kits exist for.
function activeLayerWeights(patch, top = 2) {
  const w = cornerWeights(patch);
  const kept = [0, 1, 2, 3]
    .filter((i) => w[i] > 0.02)
    .sort((a, b) => w[b] - w[a])
    .slice(0, top);
  const sum = kept.reduce((s, i) => s + w[i], 0) || 1;
  return kept.map((i) => ({ i, w: w[i] / sum }));
}

export function cornerXY(track, name) {
  const i = Math.max(0, CORNERS[track].indexOf(name));
  return { x: i % 2, y: Math.floor(i / 2) };
}

export function dominantCorner(track, patch) {
  const w = cornerWeights(patch);
  return CORNERS[track][w.indexOf(Math.max(...w))];
}

// Blend helpers: frequencies morph in log space, times and levels linearly.
const blendLin = (vals, w) => vals.reduce((acc, v, i) => acc + v * w[i], 0);
const blendLog = (vals, w) => Math.exp(vals.reduce((acc, v, i) => acc + Math.log(Math.max(v, 1e-3)) * w[i], 0));

// Key-tracked velocity boosts: octave 1 loses audible energy to the 34 Hz
// highpass and to small speakers, so quieter registers get pushed back up.
// Factors close the measured octave-1 vs octave-2 RMS gaps (npm run
// calibrate, bassOct table). Keyed by the layer's own corner.
function bassVelocityBoost(preset, midi) {
  if (midi >= 36) return 1;
  if (preset === "sub") return 2.5;
  if (preset === "pluck") return 1.35;
  if (preset === "bright") return 1.1;
  return 1; // deep: pure sine — a boost only booms woofers, phones stay deaf
}

// --- The signal chain, built once for live playback and once per offline
// render. Nodes bind to whichever Tone context is active at call time.
// Two grades, uniform across devices (DECISIONS D10): the LIVE graph trades
// polish the ear can't hold onto mid-jam for audio-thread headroom the A16
// measurably lacks (aud×0.92 on wet rolls); the EXPORT graph renders the
// full chain. Everything that carries the feel — master stack, comps, duck,
// morphing, levels — is identical in both. ---
// withVerb/withEcho: offline renders pass false to SKIP CONSTRUCTING a return
// no audible track sends to — a worklet runs from the moment it exists,
// connected or not (Tone's Freeverb, measured ~21x on a minimal graph), so a
// dry export never builds one. Live always constructs; the dry park and the
// room's own silence check make an idle return nearly free.
function buildGraph({ meters = false, withVerb = true, withEcho = true, lazyVerb = false } = {}) {
  const g = {};
  // The context this graph lives in. Per-note nodes bind here, never to the
  // ambient context: Tone.Offline restores the live one before its clock runs.
  g.raw = Tone.getContext().rawContext;

  // Master chain: bus trim → rumble HP → low shelf → saturation → DC block →
  // soft clip → glue drive → glue → ceiling drive → ceiling → out.
  //
  // Read the gain structure off the constants, because for a long time you
  // couldn't. The chain applied +19.9 dB of small-signal gain and wrote down
  // +5.5 of it; the missing +14.4 came from the three stages above (spec
  // makeup, an un-normalized tanh, an equal-power crossfade of two coherent
  // paths). That hidden gain is what justified a -20 dB threshold and parked
  // the program on the ceiling at -4.8 LUFS with a crest of 6.3 — past the
  // loudness-war line, with no dynamic variety left to lose. Every stage here
  // is unity at the origin by construction. The only things that move the
  // level are the three constants that say a number out loud.
  //
  // The goal is translation: shine on a phone AND on big Bluetooth speakers
  // without tuning for either at the other's expense. Two things carry the low
  // end so it reads on both. The shelf adds a moderate +2 dB around 100 Hz —
  // real weight for speakers that move air, but short of the boom that
  // overwhelms a sub or muddies a laptop. And it sits BEFORE the saturation on
  // purpose: the drive turns that low end into harmonics a small speaker CAN
  // reproduce, so a phone hears the bass implied where it can't move the
  // fundamental. Same low end, heard two ways — not a big-rig boost the phone
  // pays for.
  const MASTER_TRIM_DB = -2.5;
  const GLUE_DRIVE_DB = 9;
  const CEIL_DRIVE_DB = 9;

  // The ceiling is the maximizer and the brickwall, and it is the whole of
  // both. A Tone.Limiter(-2) used to sit after it: that class builds a
  // Compressor and never passes `knee`, so it inherits Tone's 30 dB default —
  // a "limiter" whose knee spans -17..+13 dBFS. Measured contribution: 0.02 dB,
  // for a 6 ms lookahead and its own spec makeup. Deleted rather than tuned.
  //
  // Nothing here is oversampled, and that is the whole trick. A memoryless
  // curve cannot be a true-peak limiter, so the job is to never need one:
  //
  //   - Un-oversampled, the curve's own bound IS the sample-peak guarantee.
  //     The output cannot exceed CEIL, by arithmetic, on any material.
  //   - Oversampled, it isn't. The clamp happens at 176.4 kHz and the filter
  //     that brings it back down rings straight past it — measured at 4x, by
  //     0 dB on sample-kit material and up to 2.4 dB on the synth kit's sharp
  //     transients: a sample peak of +0.27 dBFS out of a stage whose curve
  //     maxes at 0.78.
  //   - Clamping that ringing with a hard limiter afterwards trades one
  //     disease for the other: measured, it pinned the sample peak at exactly
  //     -2.05 dBFS and shipped +0.91 dBTP, because a corner IS inter-sample
  //     overs. That is the bug this chain started with.
  //
  // Oversampling was worth its ringing when the ceiling was being hammered by
  // +14 dB of gain nobody wrote — that much clipping aliases badly. It isn't
  // once the gain structure is honest and the stage does a few dB: tanh has no
  // corner, so there is little to alias and little to land between samples.
  // The old chain pinned every sample at -0.18 dBFS and still hit +5.1 dBTP;
  // what fixed that was deleting the gain, not filtering the symptom. CEIL
  // carries the remaining true-peak headroom — Bluetooth codecs, which is to
  // say the big-speaker path of use case 2, decode to a reconstructed waveform
  // and clip whatever is over.
  // CEIL is the true-peak headroom, and it is set for the WORST material, not
  // the typical. The sample kits (the default bank) are real recordings and
  // reconstruct with ~0 dB of inter-sample overshoot, so they sit right at
  // CEIL. The synth kits' noise-based snare and hat are another matter: even
  // band-limited they carry ~3.5 dB of overs when a hit slams the ceiling
  // (measured, per-voice), because a memoryless ceiling can bound samples but
  // not what a codec reconstructs between them. Rather than penalize the sound
  // with a lookahead limiter or lower everything to chase one voice, CEIL
  // leaves enough room that even that 3.5 dB lands under full scale: 0.66 =
  // -3.6 dBFS sample, and the loudness that costs (~0.5 dB) puts the program
  // dead on the -10 LUFS of the references rather than above them. Streaming
  // normalizes loudness anyway, so the headroom is free and the codec never
  // clips.
  // 0.66 held the margin at the old master defaults; D22's full weight
  // shelf moved the worst reconstruction overshoot to -0.16 dBTP (audit,
  // funk/pad roll), one hair from a codec clip. 0.64 buys the margin back
  // for ~0.3 dB of loudness the streaming normalizers were going to take
  // anyway. Re-measure worst-case tp across the audit dice on any change.
  const CEIL = 0.64;
  const KNEE = 0.28;
  // "4x": the ceiling clips at four times the sample rate. At 1x its flat
  // tops MANUFACTURED intersample peaks - the samples sat obediently at CEIL
  // while the reconstruction filter rang 2.2-3.75 dB past them, which is how
  // a chain whose sample peak never exceeds -3.88 dBFS still grazed
  // -0.13 dBTP on bright funk/garage rolls (24-roll distribution, 2026-08-09
  // audit). Oversampling clips the peaks the DAC will actually reconstruct,
  // so true peak lands near the sample ceiling instead of miles above it.
  // Native browser resampling on one node, and it measures FREE: none/2x/4x
  // read 291/313/302 ms per rendered second on the pinned-vibe harness
  // (.tmp/pa-os-cost.mjs), differences inside trial noise. An earlier
  // unpinned run said +24% - that was the cold open rolling a different
  // vibe per page load, a lesson the harness now pins away. The audit's
  // harmonics table is the character receipt: the curve is unchanged, only
  // the rate it runs at.
  const [ceilIn, ceilOut] = makeShaper((a) => {
    const mag = Math.abs(a);
    const out = mag < KNEE ? mag : KNEE + (CEIL - KNEE) * Math.tanh((mag - KNEE) / (CEIL - KNEE));
    return Math.sign(a) * Math.min(out, CEIL);
  }, 4, 8192, "4x");
  g.ceiling = ceilIn;
  g.ceilDrive = new Tone.Gain(Tone.dbToGain(CEIL_DRIVE_DB)).connect(g.ceiling);
  g.masterOut = ceilOut.toDestination();

  // The glue at 3:1 is a bus glue, not a squash — it moves the mix as one and
  // leaves crest for the kick to punch through. GLUE_DRIVE_DB is how hard the
  // mix hits it, which is the only thing that sets how much it does; the -20 dB
  // threshold means what it says now that nothing upstream is secretly adding
  // 9 dB before it.
  const glue = makeComp(COMP_SPECS.glue);
  glue.output.connect(g.ceilDrive);
  g.glueDrive = new Tone.Gain(Tone.dbToGain(GLUE_DRIVE_DB)).connect(glue.input);
  g.glue = glue.input;

  // Not oversampled: the saturator is the stage that folds (D35). With it at
  // 2x, oversampling this gentler tanh as well bought 1-4 dB more alias
  // rejection for the same render cost again.
  const [clipIn, clipOut] = makeShaper((a) => Math.tanh(1.2 * a) / 1.2, 2, 2048);
  clipOut.connect(g.glueDrive);
  g.softClip = clipIn;

  // Saturation. Two things were wrong with the old one and both were level.
  //
  // Tone's Distortion is an Effect, so `wet` is a CrossFade — an equal-power
  // law, correct for two independent signals and wrong for these, which are
  // the same signal down two paths and sum coherently. At wet = 0.42 it passed
  // dry x 0.790 + wet x 0.613, which add to 1.40, not 1.0. On top of that
  // Tone's distortion curve has its own slope at the origin (1.89 at drive
  // 0.14, +5.5 dB) and a dead zone that returns 0 for |x| < 0.001 — a gate
  // across the whole wet path below about -60 dBFS. "42% wet" was +5.8 dB.
  //
  // So: our own curve, our own blend. SAT_WET is a real dry/wet mix now (the
  // paths are coherent, so they sum linearly and 0.42 means 0.42), and the
  // curve has unity slope at the origin by construction. The saturation adds
  // harmonics. That is all it adds.
  //
  // And it is ASYMMETRIC, which is what the low-shelf-into-drive trick needed
  // all along. tanh is an odd function and odd functions make odd harmonics
  // only: 60 Hz came out as 180 and 300 Hz with the 2nd harmonic 54 dB down
  // (measured) — the chain's own comment claimed 120/180/240 and could not
  // produce 120 even in principle. A small speaker reconstructs a missing
  // fundamental from a CONSECUTIVE series, so the octave-up 2nd harmonic is
  // the one doing the work, and it wasn't there. SAT_ASYM bends the curve so
  // it is. The bend rides tanh(x)^2 rather than x^2 to stay bounded: x^2 turns
  // the curve non-monotonic on loud negative peaks (it folds back), tanh(x)^2
  // holds the derivative positive across the whole domain.
  // SAT_DRIVE_DB is the character knob and ONLY the character knob: the same
  // gain comes straight back off after the blend, so driving the curve harder
  // buys harmonics and not one dB of level. That separation is the point. The
  // old chain's "meat" was never this stage — measured, the ceiling waveshaper
  // took -4.9 dB of crest in one pass, more than the saturation (-2.1), glue
  // (-1.0) and soft clip (-0.6) together. The character was a slammed limiter,
  // which is the loudness-war artifact, not the sound of a saturator. Now the
  // saturator is driven on purpose and the ceiling is left alone to be a
  // ceiling.
  // Wet 0.42 → 0.50, drive 12 → 14, asym 0.35 → 0.40 (2026-07): the headroom
  // reclaimed by retiring the per-track tape color, spent here as character.
  // All three are level-neutral by construction — the drive comes back off
  // after the blend and the curve's origin slope stays unity for any asym —
  // so this buys harmonics, not loudness. The split matters: at program level
  // the tanh is already deep in saturation, so more DRIVE only enriches quiet
  // passages; the WET ratio is what scales the shaped path at every level.
  // Measured against the 0.42/12/0.35 chain (npm run audit): 2H +4.2 dB at
  // -24 dBFS and +3.0 at -18, 4H/5H +2..3 dB at -12; LUFS -10.72 -> -10.80,
  // small-signal gain 15.51 both sides, worst dice true peak -0.27 dBTP.
  // Re-measure after touching any of these.
  const SAT_WET = 0.5;
  const SAT_DRIVE_DB = 14;
  const SAT_ASYM = 0.4;
  g.satTrim = new Tone.Gain(Tone.dbToGain(-SAT_DRIVE_DB)).connect(g.softClip);
  // The DC block sits AFTER the saturation, and that placement is the whole
  // point of it. The asymmetric curve rectifies: it puts a signal-dependent DC
  // offset on the bus. Left there, that DC does two kinds of damage. It costs
  // headroom — but worse, it rides into the symmetric soft clip downstream, and
  // a symmetric nonlinearity fed an offset makes its OWN even harmonics, out of
  // phase with the ones the saturation just made on purpose. The two cancel,
  // and because the DC scales with level while the intended harmonic doesn't
  // quite, the cancellation is total at one specific level: measured, 120 Hz
  // fell into a -55 dB null at exactly -12 dBFS and climbed back out on either
  // side of it. That was the bug — the DC block used to sit UPSTREAM of the
  // curve, removing a DC that wasn't there yet and missing the one that was.
  // Blocking it the moment it's made, before any symmetric stage sees it, is
  // what leaves a clean, monotonic 2nd harmonic — the octave-up a phone speaker
  // can actually reproduce. 18 Hz is flat to -0.5 dB at 60 and untouched at 120.
  g.satDC = new Tone.BiquadFilter({ type: "highpass", frequency: 18, Q: 0.7 }).connect(g.satTrim);
  // The dry/wet blend lives INSIDE the curve (D35): (1 - SAT_WET) x plus
  // SAT_WET times the bent tanh, one shaper, oversampled 2x. It used to be
  // the shaper in parallel with a dry gain, un-oversampled, and a tanh driven
  // 14-20 dB deep folds its harmonics back down as inharmonic grit: a 7 kHz
  // tone at -14 dBFS came back with aliases 42 dB under it, where hats and
  // the top of every saw live (npm run audit, aliasing row). Oversampling
  // the parallel pair wasn't an option: the resampler delays the wet path
  // and the two halves combed, taking up to 8 dB off the tone at 44.1 kHz.
  // One series stage has no twin to comb against. A linear term is exact
  // under the shaper's linear interpolation, and the domain (+-24) holds the
  // loudest juice (+20 dB) over a full-scale bus, so the dry half never
  // meets the table's end. Same sum, same level: the drive and the trim
  // still cancel around it.
  const [satIn, satOut] = makeShaper((a) => {
    const t = Math.tanh(a);
    return (1 - SAT_WET) * a + SAT_WET * Math.tanh(a + SAT_ASYM * t * t);
  }, 24, 16384, "2x");
  satOut.connect(g.satDC);
  g.saturation = new Tone.Gain(Tone.dbToGain(SAT_DRIVE_DB));
  g.saturation.connect(satIn);
  g.lowShelf = new Tone.BiquadFilter({ type: "lowshelf", frequency: 100, gain: 2 }).connect(g.saturation);
  // Subsonic guard: the piano roll reaches C0 (16 Hz) and the bass lane HP at
  // 34 Hz only takes ~14 dB off it — what's left rides into the ceiling as
  // headroom loss no speaker gives back. 18 Hz leaves a 30 Hz 808 fundamental
  // essentially untouched (≈ -0.5 dB).
  g.rumbleHP = new Tone.BiquadFilter({ type: "highpass", frequency: 18, Q: 0.7 }).connect(g.lowShelf);
  g.master = new Tone.Gain(Tone.dbToGain(MASTER_TRIM_DB)).connect(g.rumbleHP);
  // applyMasterTo edits the bus around these constants; the trim rides along
  // so the master level knob offsets it instead of replacing it.
  g.masterTrimDb = MASTER_TRIM_DB;

  // Everything melodic passes through the kick-side duck; drums get a dry bus
  // plus a parallel-compressed return for weight.
  //
  // The dry bus is DELAYED to match. Its parallel twin runs through a
  // compressor, which means a 6.02 ms lookahead, which means the two halves of
  // the drum bus used to sum 6 ms apart: a comb whose first null landed at
  // 83 Hz, straight through the kick — measured -8.9 dB at 83 Hz, costing
  // 5.9 dB of drum-bus RMS. Parallel compression was subtracting the weight it
  // exists to add. The same delay puts drums level with the melodic tracks,
  // which pay the lookahead through their own input comps; before it, kick and
  // bass were 130 degrees apart at 60 Hz on the same downbeat.
  g.musicDuck = new Tone.Gain(1).connect(g.master);
  g.drumBus = new Tone.Gain(1).connect(g.master);
  g.compLatency = compLatency(g.raw.sampleRate);
  g.drumAlign = new Tone.Delay({ delayTime: g.compLatency, maxDelay: 0.05 });
  g.drumDry = new Tone.Gain(DRUM_DRY_GAIN).connect(g.drumAlign);
  g.drumAlign.connect(g.drumBus);
  const drumParallel = makeComp(COMP_SPECS.drumParallel);
  g.drumParallel = drumParallel.input;
  g.drumParallelReturn = new Tone.Gain(DRUM_PARALLEL_GAIN).connect(g.drumBus);
  drumParallel.output.connect(g.drumParallelReturn);

  // Sends. The highpass on the reverb input keeps kicks and 808 subs out of
  // the tail: reverberant low end reads as mud, not space. The echo carries
  // the same highpass, a touch lower, so its repeats don't pile low-end into
  // the feedback loop. Both returns land on the duck bus, not the master: a
  // wet tail that skips the sidechain fills the exact pocket the kick just
  // carved. reverbOut is whatever node feeds the duck bus — the edge the dry
  // park cuts. The HPs and send taps always exist (playback code sets their
  // gains); a skipped return just leaves them feeding a dangling — unrendered
  // — edge. 20 ms of pre-delay before the verb: the ear locks onto the dry
  // signal before the tail arrives, so the room reads as depth behind the mix
  // instead of wash on top of it — the front/back panner, not a wet knob.
  g.reverbHP = new Tone.BiquadFilter({ type: "highpass", frequency: 200, Q: 0.7 });
  g.reverbPre = new Tone.Delay({ delayTime: 0.02, maxDelay: 0.05 });
  g.reverbHP.connect(g.reverbPre);
  // The room's history, because each step is a rule the next one kept.
  // Freeverb (stereo, eight IIRFilterNode combs, 869 ms to construct on a
  // phone proxy) was the priciest thing on the render thread, and D17 keeps
  // a room in use on every roll, so D28 made it a mono four-comb bank:
  // biquad-damped, ~zero construction tax, RT60 ~2 s. D29 found that bank
  // ran away, because Web Audio prices a lowpass Q in DECIBELS (the spec's
  // alpha = sin(w0)/(2 * 10^(Q/20))): Q 0.5 peaked +1.59 dB at 1.9 kHz, a
  // loop gain of 1.033 inside a comb at fb 0.86, and the master pinned
  // against the ceiling ten seconds into any roll. -3.01 dB is Butterworth,
  // |H| <= 1 everywhere, so a damper can only damp. D29 also removed the
  // Schroeder allpasses, which the native graph rendered differently render
  // to render. D35 moves the room into one worklet, where those allpasses
  // are sample-exact and the tail is dense instead of four circulating
  // echoes (see NoodlesRoom). The combs remain as the fallback below.
  // lazyVerb stays: there is no reason to build before paint.
  const DAMP_Q_DB = -3.01;
  // The room is the worklet (D35) wherever the context has its module
  // loaded (roomModule; offlineRender loads it before an export builds).
  // An engine without AudioWorklet gets the four damped combs D29 left:
  // RT60 2.0 s, return 0.52, flutter and all.
  const makeReverb = () => {
    const mono = new Tone.Gain(1);
    mono.input.channelCount = 1;
    mono.input.channelCountMode = "explicit";
    let room = null;
    if (roomModules.get(g.raw)?.ok && Tone.getContext().rawContext === g.raw) {
      try {
        room = Tone.getContext().createAudioWorkletNode("noodles-room", {
          numberOfInputs: 1,
          numberOfOutputs: 1,
          outputChannelCount: [1],
          channelCount: 1,
          channelCountMode: "explicit",
          processorOptions: { rt60: 2, rt60Hi: 1, dampHz: 2600 },
        });
      } catch {
        room = null;
      }
    }
    // Return level, matched to the room this one replaced: with a strip's
    // send wide open the return reads the same against that strip's dry
    // output as the combs did (+1.12 dB, where Freeverb before them read
    // +1.08), measured with pink noise through the real send path and
    // mono-summed because a phone speaker sums it. That is the whole meaning
    // of the number — the send fader keeps the wet/dry ratio it had.
    //
    // Not measured against the program's LUFS: the master glue and ceiling
    // redistribute a room's energy rather than add it, so that reading is
    // not even monotone in this gain (0.1 -> +0.04 dB, 0.36 -> -0.10 dB,
    // 0.58 -> +0.93 dB, on the combs).
    const out = new Tone.Gain(room ? ROOM_RETURN : 0.52);
    if (room) {
      // The combs' voice: their tail left through the dampers' Butterworth
      // lowpass at 2.6 kHz, so the room answered dark, as depth behind the
      // mix rather than wash on top of it. The network taps its lines before
      // any damping, and without this it answered 9 dB brighter at 5 kHz and
      // 16 dB at 8.
      const tone = new Tone.BiquadFilter({ type: "lowpass", frequency: 2600, Q: DAMP_Q_DB });
      mono.connect(tone);
      tone.connect(room);
      room.connect(inputOf(out));
      g.emptyRoom = (t) => room.port.postMessage({ emptyAt: t });
    } else {
      const gates = [[out.gain, 0.52]];
      g.emptyRoom = (t) => emptyLoop(gates, 0.0437, t);
      for (const t of [0.0297, 0.0371, 0.0411, 0.0437]) {
        const dl = new Tone.Delay({ delayTime: t, maxDelay: 0.06 });
        // Tone.Filter clamps Q to units "positive" and would throw on a
        // Butterworth one; Tone.BiquadFilter takes it as a plain number and
        // wraps a single native biquad, skipping Filter's Signal cascade.
        const damp = new Tone.BiquadFilter({ type: "lowpass", frequency: 2600, Q: DAMP_Q_DB });
        const fb = new Tone.Gain(0.86);
        mono.connect(dl);
        dl.connect(damp);
        damp.connect(fb);
        fb.connect(dl);
        damp.connect(out);
        gates.push([fb.gain, 0.86]);
      }
    }
    g.reverb = mono;
    g.reverbOut = out;
    g.roomKind = room ? "worklet" : "combs";
    g.reverbPre.connect(mono);
    return out;
  };
  if (withVerb && lazyVerb) g.ensureReverb = () => g.reverb || makeReverb();
  else if (withVerb) makeReverb().connect(g.musicDuck);
  if (withEcho) {
    g.echo = new NativeEcho({ delayTime: Tone.Time("8n").toSeconds(), feedback: 0.26 }).connect(g.musicDuck);
  }
  g.echoHP = new Tone.BiquadFilter({ type: "highpass", frequency: 160, Q: 0.7 });
  if (g.echo) g.echoHP.connect(g.echo);
  g.echoReturn = new Tone.Gain(Tone.dbToGain(-4)).connect(g.echoHP);

  // Mixer strips. Melodic tracks run through a per-track compressor into the
  // channel; drums hit their channel directly (the drum bus already carries
  // parallel compression — a third stage on top was mud, not glue).
  g.channels = {};
  g.inputs = {};
  g.trims = {};
  g.verbSends = {};
  g.echoSends = {};
  g.meters = {};
  for (const k of TRACK_KEYS) {
    // channelCount 2, because Tone.Channel defaults it to 1 and hands it to a
    // Panner that sets channelCountMode "explicit" — so every track DOWNMIXED
    // TO MONO at the fader. The chorus, the phaser, the tremolo's spread: 60
    // all ran upstream of that, paying full CPU for stereo width that was
    // summed away one node later, and paying anti-phase cancellation for the
    // privilege. The app was mono and the effects were buying comb filtering.
    g.channels[k] = new Tone.Channel({ volume: DEFAULT_TRACK_VOLUME_DB, pan: 0, channelCount: 2 });
    if (k === "drums") {
      g.channels[k].connect(g.drumDry);
      g.channels[k].connect(g.drumParallel);
    } else {
      // Preset level trims land AFTER the input compressor: pre-comp (and
      // pre-drive) gain shapes tone and gets eaten by the nonlinearities,
      // so leveling there never converges. Drive for tone, trim for level.
      g.trims[k] = new Tone.Gain(1);
      const input = makeComp(COMP_SPECS.input);
      g.inputs[k] = input.input;
      input.output.connect(g.trims[k]);
      g.trims[k].connect(g.channels[k]);
      g.channels[k].connect(g.musicDuck);
    }
    g.verbSends[k] = new Tone.Gain(0).connect(g.reverbHP);
    g.channels[k].connect(g.verbSends[k]);
    g.echoSends[k] = new Tone.Gain(0).connect(g.echoReturn);
    g.channels[k].connect(g.echoSends[k]);
    if (meters) {
      // Waveform analysers instead of Tone.Meter: one buffer read yields BOTH
      // RMS (the perceived-level body) and instantaneous peak, Ableton-style.
      g.meters[k] = new Tone.Analyser({ type: "waveform", size: 256 });
      (k === "drums" ? g.drumBus : g.channels[k]).connect(g.meters[k]);
    }
  }
  if (meters) {
    g.masterMeter = new Tone.Analyser({ type: "waveform", size: 256 });
    g.masterOut.connect(g.masterMeter);
  }

  // Color insert points: everything a track makes flows through colorIn, and
  // applyColorTo splices the selected effect between colorIn and colorDest.
  // trackOut is whichever node currently feeds colorDest (colorIn, or the
  // color chain's last node) — the one edge the track park cuts to take the
  // whole source side out of the rendered graph.
  g.colorIn = {};
  g.colorDest = {};
  g.colorNodes = {};
  g.colorTypes = {};
  g.colorCache = {};
  g.trackOut = {};
  for (const k of TRACK_KEYS) {
    g.colorIn[k] = new Tone.Gain(1);
    g.colorDest[k] = k === "drums" ? g.channels.drums : g.inputs[k];
    g.colorIn[k].connect(g.colorDest[k]);
    g.trackOut[k] = g.colorIn[k];
    g.colorNodes[k] = null;
    g.colorCache[k] = {};
    g.colorTypes[k] = "none";
  }

  // Layer factory: one voice layer per preset corner, oscillator and envelope
  // FIXED to that corner. Morphing crossfades whole voices — each corner keeps
  // its identity, the blend does the work. Layers with no morph gain are muted
  // and never triggered, so parked-at-a-corner costs what a single synth did.
  // The source level folds into each voice's envelope (the level that hits
  // the drive stage); the layer's output volume carries only the morph weight
  // (applyMorphTo). Caps are per layer: a full 13th is seven tones, and the
  // pad must hold one chord plus the tail of the last.
  const makeLayers = (table, poly, dest, srcDb, pre = null) =>
    Object.entries(table).map(([name, p]) => new VoiceLayer(g.raw, p, poly, srcDb, dest, name, pre?.(p)));

  // Harmony: morphing pad + mono shimmer an octave up + a quiet low-mid root
  // hint. Bass owns the low end, so the pad and the hint are highpassed.
  g.chorus = new NativeChorus(g.raw, { frequency: 0.4, delayTime: 4, depth: 0.6, wet: 0.35 });
  // −2 dB at 320 Hz takes the box out of the pad: the 250–500 band is where
  // stacked chords go dull on a phone driver, and the pad is the widest
  // stack in the mix.
  g.padUnbox = new Tone.BiquadFilter({ type: "peaking", frequency: 320, Q: 1.1, gain: -2 });
  g.padHighpass = new Tone.BiquadFilter({ type: "highpass", frequency: 170, Q: 0.6 });
  g.padFilter = new Tone.BiquadFilter({ type: "lowpass", frequency: 1500, Q: 0.7 });
  kRateFrequency(g.padFilter);
  // A 0.05 Hz breath on the pad cutoff: the param holds the center and an
  // oscillator swings it, Tone.LFO's min..max as two numbers. Patches steer
  // the cutoff by moving both (setPadSweep).
  const padLfo = g.raw.createOscillator();
  padLfo.frequency.value = 0.05;
  g.padSwing = new Tone.Gain(0).connect(g.padFilter.frequency);
  padLfo.connect(inputOf(g.padSwing));
  padLfo.start();
  g.setPadSweep = (min, max, at) => {
    glide(g.padFilter.frequency, (min + max) / 2, at);
    glide(g.padSwing.gain, (max - min) / 2, at);
  };
  g.setPadSweep(850, 2600);
  g.padHighpass.connect(g.padUnbox);
  g.padUnbox.connect(g.padFilter);
  if (g.chorus) {
    g.padFilter.connect(g.chorus);
    g.chorus.connect(g.colorIn.harmony);
  } else {
    g.padFilter.connect(g.colorIn.harmony);
  }
  // Eight voices per layer: a full 13th is seven tones, and the pool must
  // hold one chord plus the tail of the last. Idle voices are silent
  // subtrees; the cost is pay-per-chord-size.
  g.padLayers = makeLayers(HARMONY_PRESETS, 8, g.padHighpass, SOURCE_LEVEL_DB.harmonyPad);
  g.halo = new MonoVoice(g.raw, { wave: "sine", attack: 0.9, decay: 1, sustain: 0.5, release: 1.6 }, SOURCE_LEVEL_DB.harmonyHalo, inputOf(g.colorIn.harmony));
  g.rootHintFilter = new Tone.BiquadFilter({ type: "highpass", frequency: 120, Q: 0.7 }).connect(g.colorIn.harmony);
  g.sub = new MonoVoice(g.raw, { wave: "sine", attack: 0.08, decay: 0.4, sustain: 0.85, release: 1.6 }, SOURCE_LEVEL_DB.harmonyRoot, inputOf(g.rootHintFilter));

  // Bass and lead: layers feed the shared filter lane. The static
  // carve filters are the phone-speaker translation layer (a 250 Hz–4 kHz
  // driver hears midrange or nothing): the bass gets +2 dB of upper-harmonic
  // presence at 900 Hz so its NOTE survives a speaker that can't make its
  // fundamental, and the lead gets a +1.8 dB presence shelf at 2.6 kHz —
  // under its lowpass — so the hook stays forward at low volume.
  g.bassHighpass = new Tone.BiquadFilter({ type: "highpass", frequency: 34, Q: 0.7 }).connect(g.colorIn.bass);
  g.bassPresence = new Tone.BiquadFilter({ type: "peaking", frequency: 900, Q: 1, gain: 2 }).connect(g.bassHighpass);
  g.bassFilter = new Tone.BiquadFilter({ type: "lowpass", frequency: 750, Q: 0.9 }).connect(g.bassPresence);
  // Each bass corner drives its own voices, and the morph weight comes after
  // the drive (D33). One shared drive at the blended amount ran every point
  // between corners through a stage no corner uses, with a gain no trim
  // accounts for: deep's amount-0 stage is x/3 and pluck's is +15 dB of
  // small-signal gain, so the midpoint between them drove deep's sine through
  // +10 dB and the pad's interior came out 3.5 dB over its corners (5x5
  // offline map). It also rebuilt the 1024-point curve on every pointermove.
  // Four fixed curves are built once.
  g.bassLayers = makeLayers(BASS_PRESETS, 4, g.bassFilter, SOURCE_LEVEL_DB.bass, (p) => new NativeDrive(p.drive || 0));
  g.leadHighpass = new Tone.BiquadFilter({ type: "highpass", frequency: 180, Q: 0.7 }).connect(g.colorIn.melody);
  g.leadPresence = new Tone.BiquadFilter({ type: "highshelf", frequency: 2600, gain: 1.8 }).connect(g.leadHighpass);
  g.leadFilter = new Tone.BiquadFilter({ type: "lowpass", frequency: 3200, Q: 0.6 }).connect(g.leadPresence);
  g.leadLayers = makeLayers(MELODY_PRESETS, 5, g.leadFilter, SOURCE_LEVEL_DB.melody);
  // Chops land at the color junction like the drum one-shots at theirs:
  // pre-shaped audio skips the synth lane's filters, keeps color and sends.
  g.chopGain = new Tone.Gain(Tone.dbToGain(-2)).connect(g.colorIn.melody);
  g.layers = { harmony: g.padLayers, bass: g.bassLayers, melody: g.leadLayers };

  // Sample playback lands here: one static gain per voice, straight into the
  // drum color junction. The one-shots are pre-shaped, so they skip the
  // synth-shaping filters below. The open voice detours through its choke
  // gain (built first, used by both banks) so a closed hat can end a ringing
  // open one-shot exactly like it ends the synth tail.
  g.openTone = biquad24({ type: "lowpass", frequency: 16000, Q: 0.7 }, g.colorIn.drums);
  g.openChoke = new Tone.Gain(1).connect(g.openTone);
  g.sampleGains = {};
  for (const v of DRUM_VOICES) {
    g.sampleGains[v] = new Tone.Gain(Tone.dbToGain(SAMPLE_VOICE_DB[v])).connect(v === "open" ? g.openChoke : g.colorIn.drums);
  }

  // Kit. Hat is a filtered noise burst on purpose — MetalSynth's 6 FM
  // oscillators made the most-triggered voice the priciest drum in the kit.
  g.kickFilter = new Tone.BiquadFilter({ type: "lowpass", frequency: 1800, Q: 0.5 }).connect(g.colorIn.drums);
  g.kick = new Tone.MembraneSynth({ volume: SOURCE_LEVEL_DB.kick }).connect(g.kickFilter);
  // The synth snare is white noise with a highpass and nothing else, so it ran
  // flat all the way to Nyquist — and near-Nyquist energy is precisely where
  // inter-sample overs are made. Measured per voice through the master, this
  // one carried 4.3 dB of ISP against the sample kits' 0.7, and on its own it
  // took a mix whose every sample sat at -2.9 dBFS up to +0.8 dBTP. A real
  // snare has nothing up at 20 kHz, no phone or Bluetooth speaker reproduces
  // it, and the codecs in between clip on it: it was pure liability. -24 dB/oct
  // from 12 kHz leaves the crack alone and takes 24 kHz down by 24 dB.
  g.snareTone = biquad24({ type: "lowpass", frequency: 12000, Q: 0.7 }, g.colorIn.drums);
  g.snareFilter = new Tone.BiquadFilter({ type: "highpass", frequency: 950 }).connect(g.snareTone);
  g.snare = new Tone.NoiseSynth({ noise: { type: "white" }, volume: SOURCE_LEVEL_DB.snare }).connect(g.snareFilter);
  // Same story as the snare, milder only because the hat is quieter: white
  // noise with a highpass runs to Nyquist. 16 kHz is above every kit's morphed
  // resonance (4-9 kHz), so this takes the ultrasonics and leaves the sizzle.
  g.hatTone = biquad24({ type: "lowpass", frequency: 16000, Q: 0.7 }, g.colorIn.drums);
  g.hatFilter = new Tone.BiquadFilter({ type: "highpass", frequency: 7500 }).connect(g.hatTone);
  g.hat = new Tone.NoiseSynth({ noise: { type: "white" }, envelope: { attack: 0.001, decay: 0.02, sustain: 0 }, volume: SOURCE_LEVEL_DB.hat }).connect(g.hatFilter);
  // The open hat is the same instrument in its ringing state: same noise
  // recipe, longer envelope, slightly lower highpass so the ring has body.
  // Routed through g.openChoke (built above, shared with the sample bank).
  g.openFilter = new Tone.BiquadFilter({ type: "highpass", frequency: 6800 }).connect(g.openChoke);
  g.open = new Tone.NoiseSynth({ noise: { type: "white" }, envelope: { attack: 0.001, decay: 0.3, sustain: 0, release: 0.02 }, volume: SOURCE_LEVEL_DB.open }).connect(g.openFilter);
  g.clapFilter = new Tone.BiquadFilter({ type: "bandpass", frequency: 1400, Q: 1.2 }).connect(g.colorIn.drums);
  g.clap = new Tone.NoiseSynth({ noise: { type: "pink" }, volume: SOURCE_LEVEL_DB.clap }).connect(g.clapFilter);
  // Shaker: a short band of noise in the 4-6 kHz pocket, under everything and
  // over nothing. The bandpass center morphs with the kit like the hat's
  // resonance does.
  g.percFilter = new Tone.BiquadFilter({ type: "bandpass", frequency: 5200, Q: 1.6 }).connect(g.colorIn.drums);
  g.perc = new Tone.NoiseSynth({ noise: { type: "white" }, envelope: { attack: 0.004, decay: 0.06, sustain: 0 }, volume: SOURCE_LEVEL_DB.perc }).connect(g.percFilter);
  // The synth kit's six exits. With the sample bank playing (the default)
  // nothing reaches these voices, but a connected Tone synth still renders:
  // its envelope and frequency ConstantSources run every quantum. Cut at
  // these edges the whole kit leaves the rendered graph; the first hit that
  // falls through to it reconnects before it schedules (setSynthKit).
  g.synthKitEdges = [
    [g.kickFilter, g.colorIn.drums],
    [g.snareTone.exit, g.colorIn.drums],
    [g.hatTone.exit, g.colorIn.drums],
    [g.openFilter, g.openChoke],
    [g.clapFilter, g.colorIn.drums],
    [g.percFilter, g.colorIn.drums],
  ];
  g.synthKitOn = true;

  return g;
}

if (typeof window !== "undefined") window.__noodlesGraph = buildGraph;

// --- The master bus as a patch: the mix bus's four levers, editable like a
// track's device and applied by the same live/offline discipline (buildGraph
// stays the one chain; this only moves the constants it already has). The
// defaults ARE the compiled character — a fresh song sounds exactly like the
// chain's constants say, and npm run audit still measures the default state.
// level drives the whole mix into the chain (the compression character moves
// with it); juice is the saturator's drive, level-compensated so it stays a
// character knob; weight is the low shelf; glue is how hard the mix leans on
// the bus compressor.
// The builder's defaults (D22): character stages at full, program backed
// off 6 dB. The arithmetic that makes it work: glue's drive is
// uncompensated, so glue at 1.0 (+6 dB over compiled) refills the -6 level
// cut at the bus comp - the comp and ceiling see the same signal as the
// old defaults while the soft-clip stage upstream runs 6 dB cleaner and
// the saturator and shelf run full. Measured on the wet reference:
// rms -11.0 vs -11.7 at the old defaults, crest 7.4 vs 8.1. Pulling glue
// back to 0.5 on the panel is the open-master escape (crest 10.7).
export const MASTER_DEFAULTS = { level: -6, juice: 1, weight: 1, glue: 1 };
const MASTER_LEVEL_MIN_DB = -12;
const MASTER_LEVEL_MAX_DB = 6;
const masterJuiceDb = (v) => 8 + v * 12; // 0.5 = the compiled SAT_DRIVE_DB 14
const masterWeightDb = (v) => v * 4; // 0.5 = the compiled +2 dB shelf
const masterGlueDb = (v) => 3 + v * 12; // 0.5 = the compiled GLUE_DRIVE_DB 9

function normalizeMaster(raw = {}) {
  const m = { ...MASTER_DEFAULTS, ...raw };
  m.level = Math.max(MASTER_LEVEL_MIN_DB, Math.min(MASTER_LEVEL_MAX_DB, Number(m.level) || 0));
  m.juice = clamp01(m.juice);
  m.weight = clamp01(m.weight);
  m.glue = clamp01(m.glue);
  return m;
}

function applyMasterTo(g, m, { ramp = false, at } = {}) {
  const set = (param, value) => {
    if (ramp) param.rampTo(value, 0.03, at);
    else param.value = value;
  };
  set(g.master.gain, Tone.dbToGain(g.masterTrimDb + m.level));
  const juice = masterJuiceDb(m.juice);
  set(g.saturation.gain, Tone.dbToGain(juice));
  set(g.satTrim.gain, Tone.dbToGain(-juice));
  set(g.lowShelf.gain, masterWeightDb(m.weight));
  set(g.glueDrive.gain, Tone.dbToGain(masterGlueDb(m.glue)));
}

// --- Patch appliers, parameterized by graph so live and offline share them.
function setTrim(g, track, db, ramp, at) {
  if (ramp) g.trims[track].gain.rampTo(Tone.dbToGain(db), 0.05, at);
  else g.trims[track].gain.value = Tone.dbToGain(db);
}

// The output node carries ONLY the morph weight: the track source level is
// baked into the voices at construction (PolySynth constructor volume →
// voices; .volume writes → output node; they stack).
//
// The weight is the AMPLITUDE, not the square root of it. Equal-power weights
// (sqrt(w)) are the right law for two independent signals, and these are not
// independent: every layer is an oscillator at the same pitch, and Tone starts
// a voice's oscillator at phase 0 on the note's attack, so the layers are
// phase-locked and their fundamentals sum coherently. Amplitude adds, power
// doesn't — sqrt(0.5) + sqrt(0.5) = 1.41, so the pad's midpoint came out
// +3 dB hot (measured: bass +3.29 dB at the edge midpoint). Since
// activeLayerWeights renormalizes the kept weights to sum to 1, linear weights
// sum to exactly unity amplitude anywhere on the pad. The sample bank keeps
// equal power for the opposite reason — see hitDrumOn.
const layerDb = (w) => 20 * Math.log10(Math.max(w, 1e-4));

// The level trim between corners (D33). The trims sit after the input
// compressor and each one answers its own corner's loudness: ambient, loud
// and sustained, takes -6; stab, a blip that decays to nothing, takes +3.
// Between them the mix's loudness is ambient's, so a straight average of the
// two trims (-1.5) left the mix 2 dB over both corners. Weighting each trim
// by the amplitude its corner brings (a trim of T answers a level of about
// -T) hands the mix the trim of whichever layer it is actually made of.
function blendTrim(gains, w) {
  let num = 0;
  let den = 0;
  gains.forEach((t, i) => {
    const v = w[i] * Tone.dbToGain(-t);
    num += v * t;
    den += v;
  });
  return den ? num / den : 0;
}

function applyMorphTo(g, track, patch, { ramp = false, at } = {}) {
  const table = Object.values(PRESET_TABLES[track]);
  const w = morphGains(patch);
  g.layers[track].forEach((layer, i) => {
    const db = w[i] > 0 ? layerDb(w[i]) : -96;
    if (ramp) layer.volume.rampTo(db, 0.03, at);
    else layer.volume.value = db;
  });
  setTrim(g, track, blendTrim(table.map((p) => p.gain), w), ramp, at);
  const when = ramp ? at : undefined;
  if (track === "harmony") {
    const filter = blendLog(table.map((p) => p.filter), w);
    g.setPadSweep(filter * 0.5, filter * 1.5, when);
    g.chorus?.set({ wet: blendLin(table.map((p) => p.chorusWet), w), depth: blendLin(table.map((p) => p.chorusDepth), w) }, when);
  } else {
    const cutoff = blendLog(table.map((p) => p.cutoff), w);
    const node = track === "bass" ? g.bassFilter : g.leadFilter;
    if (ramp) node.frequency.rampTo(cutoff, 0.05, at);
    else node.frequency.value = cutoff;
  }
}

// Motion picks a tempo division; colors that pulse stay on the grid.
const MOTION_DIVISIONS = ["2n", "4n", "8n", "8t", "16n"];
const motionHz = (motion) => {
  const div = MOTION_DIVISIONS[Math.min(MOTION_DIVISIONS.length - 1, Math.floor(motion * MOTION_DIVISIONS.length))];
  return 1 / Tone.Time(div).toSeconds();
};

// Color registry. Everything here is plain-DSP on purpose: worklet-based
// effects (Tone's real BitCrusher) go silent inside Tone.Offline, and the
// export must stay identical to the live app. Each maker returns
// { nodes: [...serial chain...], updateColor(amount, motion) }.
const COLOR_MAKERS = {
  crush(raw, amount) {
    // Waveshaper quantizer: bit depth from amount (8 -> 3 bits). No sample-
    // rate reduction, but cheap, deterministic, and offline-safe. The table
    // is rebuilt only when the depth moves: updateColor runs on every patch
    // write, per 16th while a motion lane rides the pad.
    const curve = (bits) => {
      const steps = Math.pow(2, bits - 1);
      return (x) => Math.round(x * steps) / steps;
    };
    let bits = 8 - amount * 5;
    const shaper = new Tone.WaveShaper(curve(bits), 1024);
    return {
      nodes: [shaper],
      updateColor: (a) => {
        if (8 - a * 5 === bits) return;
        bits = 8 - a * 5;
        shaper.setMap(curve(bits), 1024);
      },
    };
  },
  phase(raw, amount, motion) {
    // Ten allpass stages per channel (the full grade, D20), swept at 0.1-2 Hz.
    const phaser = new NativePhaser(raw, { frequency: 0.1 + motion * 1.9, octaves: 2 + amount * 3, baseFrequency: 300, stages: 10 });
    phaser.update({ wet: Math.min(1, 0.3 + amount * 0.7) });
    return {
      nodes: [phaser],
      updateColor: (a, m, at) => phaser.update({ frequency: 0.1 + m * 1.9, octaves: 2 + a * 3, wet: Math.min(1, 0.3 + a * 0.7) }, at),
    };
  },
  trem(raw, amount, motion) {
    // Chopping the signal costs duty-cycle energy; the makeup gain gives it
    // back so trem reads as movement, not a volume drop (measured ~4-5 dB).
    const tremolo = new NativeTremolo(raw, { frequency: motionHz(motion), depth: 0.3 + amount * 0.7, spread: 60 });
    const makeup = new Tone.Gain(Tone.dbToGain(1 + amount * 5));
    return {
      nodes: [tremolo, makeup],
      updateColor: (a, m, at) => {
        tremolo.update({ frequency: motionHz(m), depth: 0.3 + a * 0.7 }, at);
        glide(makeup.gain, Tone.dbToGain(1 + a * 5), at);
      },
    };
  },
  wob(raw, amount, motion) {
    const auto = new NativeAutoFilter(raw, {
      frequency: motionHz(motion),
      baseFrequency: 120 + amount * 180,
      octaves: 2.5 + amount * 2,
    });
    return {
      nodes: [auto],
      updateColor: (a, m, at) => auto.update({ frequency: motionHz(m), baseFrequency: 120 + a * 180, octaves: 2.5 + a * 2 }, at),
    };
  },
};

// Crush bites half as deep outside the drum track: a full sweep (8 → 3 bits)
// erases pitched material long before it erases a drum hit, so drums keep the
// whole range and the melodic tracks stop at 5.5 bits — the knob still sweeps
// 0..1, the range underneath it is halved.
const colorAmount = (track, type, amount) => (type === "crush" && track !== "drums" ? amount * 0.5 : amount);

// The one path to a live color node's knobs — both appliers and the tempo
// re-sync go through here so the per-track crush depth can't be skipped.
function updateColorNode(g, track, patch, at) {
  g.colorNodes[track]?.updateColor(colorAmount(track, g.colorTypes[track], patch.amount), patch.motion, at);
}

// Swapping a color used to dispose the old chain and construct the new one.
// That is the other half of what a dice roll costs: every maker here builds an
// LFO-bearing effect, and Tone's LFO constructor runs the inverse-FFT scan the
// memo above exists to cache. Keep one chain per (track, type) instead and swap
// by rewiring. A deactivated chain is islanded — colorIn is disconnected from
// its head and its tail from colorDest — so Web Audio renders none of it, which
// is the same reason the dry park works. Every maker's constructor-only
// arguments are either constants (Phaser's stages/baseFrequency, Tremolo's
// spread) or re-applied by updateColor on the way back in, so a reused chain is
// bit-identical to a freshly built one. One honest difference: trem and wob
// free-run their LFOs, so a reused chain re-enters at whatever phase it drifted
// to instead of at its construction phase. That was never a fixed quantity — it
// already depended on when in the bar the swap landed — and offline renders
// build each chain exactly once, so exports are unaffected either way.
function applyColorTo(g, track, patch, at) {
  const type = patch.color;
  if (g.colorTypes[track] === type) {
    updateColorNode(g, track, patch, at);
    return;
  }
  g.colorIn[track].disconnect();
  if (g.colorNodes[track]) {
    g.colorNodes[track].nodes.at(-1).disconnect();
    g.colorNodes[track] = null;
  }
  if (type === "none" || !COLOR_MAKERS[type]) {
    g.colorIn[track].connect(g.colorDest[track]);
    g.trackOut[track] = g.colorIn[track];
    g.colorTypes[track] = "none";
    return;
  }
  const amount = colorAmount(track, type, patch.amount);
  const cached = g.colorCache[track][type];
  const made = cached || (g.colorCache[track][type] = COLOR_MAKERS[type](g.raw, amount, patch.motion));
  if (cached) {
    made.updateColor(amount, patch.motion, at);
    // A reused chain keeps its internal wiring; only the two ends were cut.
    made.nodes.at(-1).connect(g.colorDest[track]);
    g.colorIn[track].connect(made.nodes[0]);
  } else {
    let prev = g.colorIn[track];
    for (const n of made.nodes) {
      prev.connect(n);
      prev = n;
    }
    prev.connect(g.colorDest[track]);
  }
  g.trackOut[track] = made.nodes.at(-1);
  g.colorNodes[track] = made;
  g.colorTypes[track] = type;
}

function applyPatchTo(g, track, patch, opts = {}) {
  if (track === "drums") applyKitMorphTo(g, patch, opts);
  else applyMorphTo(g, track, patch, opts);
  applyColorTo(g, track, patch, opts.ramp ? opts.at : undefined);
}

// Kit morph: every kit parameter is a scalar, so drums morph by direct
// blending — same one kick/snare/hat/clap, zero extra nodes or voices.
function applyKitMorphTo(g, patch, { ramp = false, at } = {}) {
  const when = ramp ? at : undefined;
  const kits = Object.values(KITS);
  const w = cornerWeights(patch);
  const lin = (get) => blendLin(kits.map(get), w);
  const log = (get) => blendLog(kits.map(get), w);
  g.kick.set({
    pitchDecay: log((k) => k.kick.pitchDecay),
    octaves: lin((k) => k.kick.octaves),
    envelope: { attack: 0.001, decay: log((k) => k.kick.envelope.decay), sustain: 0 },
  });
  g.snare.set({ envelope: { attack: 0.001, decay: log((k) => k.snare), sustain: 0 } });
  g.hat.set({ envelope: { attack: 0.001, decay: log((k) => k.hat.decay), sustain: 0 } });
  glide(g.hatFilter.frequency, log((k) => k.hat.resonance), when);
  g.open.set({ envelope: { attack: 0.001, decay: log((k) => k.open.decay), sustain: 0, release: 0.02 } });
  glide(g.openFilter.frequency, log((k) => k.open.resonance) - 1200, when);
  g.perc.set({ envelope: { attack: 0.004, decay: log((k) => k.perc.decay), sustain: 0 } });
  glide(g.percFilter.frequency, log((k) => k.perc.center), when);
  g.clap.set({ envelope: { attack: 0.001, decay: log((k) => k.clap), sustain: 0 } });
  const gainDb = lin((k) => k.gain);
  glide(g.kick.volume, SOURCE_LEVEL_DB.kick + gainDb, when);
  glide(g.snare.volume, SOURCE_LEVEL_DB.snare + gainDb, when);
  glide(g.hat.volume, SOURCE_LEVEL_DB.hat + gainDb, when);
  glide(g.open.volume, SOURCE_LEVEL_DB.open + gainDb, when);
  glide(g.perc.volume, SOURCE_LEVEL_DB.perc + gainDb, when);
  glide(g.clap.volume, SOURCE_LEVEL_DB.clap + gainDb, when);
}

// --- Note triggers, parameterized by graph + patch state. vstate carries the
// voice-leading memory ({ prev }) so each render gets its own. Only layers
// carrying weight get triggered — silent corners cost nothing — except while
// the point can move under a sounding note: the track's Sound sheet is open
// (a finger may land on the pad) or a recorded x/y ride is playing. Then
// every corner gets the note, so a drag toward a corner fades its voice IN
// instead of fading the chord out: a voice exists only on the layers it was
// struck on, and a corner nobody struck has nothing to fade up (D33). The
// cost is that track's voices at up to 2x, only for as long as that lasts.
function eachActiveLayer(g, track, patch, fn) {
  const layers = g.layers[track];
  if (g.morphLive === track || g.ridden?.[track]) {
    for (const layer of layers) fn(layer);
    return;
  }
  const w = morphGains(patch);
  for (let i = 0; i < 4; i++) if (w[i] > 0) fn(layers[i]);
}

// oct is the clip's whole-octave shift. It lands AFTER voice leading (prev
// stays register-independent) and moves the pad and its halo together; the
// low root hint stays anchored — it is the harmonic glue under the chord,
// and bass owns the register it would otherwise wander into. The voicing
// itself is model theory (chordVoicing), shared with npm run probe:music.

// The comp path: one call per 16th for the harmony clip, so the rolled
// gesture (vibe.comp) can place hits anywhere in the bar instead of only on
// the downbeat. The bar voices ONCE at step 0 — voice-leading continuity and
// the halo/sub floor are per-bar facts regardless of gesture — and the cached
// voicing carries the rest of the bar's hits. A clip launched mid-bar skips
// hits until its first bar boundary, exactly like the old downbeat-only call.
// Returns true when it made a sound (the live transport's park waker needs
// to know). "sustain" reproduces the pre-comp trigger bit for bit: same
// step-0 time, "1n" length, default velocity.
function playCompStepOn(g, patches, vstate, song, entry, stepInBar, time, oct = 0, attack = stepInBar === 0, ringHalf = false) {
  const comp = song.vibe?.comp;
  if (attack) {
    vstate.compVoicing = chordVoicing(entry, vstate);
    // The arp walks the voicing low to high and back. chordVoicing lists the
    // triad in voice order (the staff's threads need that identity), which
    // made the "up the stack" walk hop around the chord instead.
    vstate.compVoicing.rising = vstate.compVoicing.notes.slice().sort((a, b) => a - b);
    const { top, bass } = vstate.compVoicing;
    const shift = 12 * oct;
    // Half-bar chords ring half a bar; whole-bar chords keep their whole note.
    const ringDur = ringHalf ? "2n" : "1n";
    g.halo?.triggerAttackRelease(midiToFreq(top + 12 + shift), ringDur, time);
    g.sub.triggerAttackRelease(midiToFreq(48 + bass), ringDur, time);
  }
  const hit = compHitAt(comp, stepInBar);
  if (!hit || !vstate.compVoicing) return attack;
  const { notes } = vstate.compVoicing;
  const shift = 12 * oct;
  const at = Math.max(0, time + swingOffsetFor(song, "harmony", stepInBar));
  const dur = hit.len >= 16 ? "1n" : sixteenth() * hit.len;
  if (hit.arp != null) {
    const n = arpNoteAt(vstate.compVoicing.rising, hit.arp);
    eachActiveLayer(g, "harmony", patches.harmony, (layer) => layer.triggerAttackRelease(midiToFreq(n + shift), dur, at, hit.vel));
  } else if (hit.vel == null) {
    eachActiveLayer(g, "harmony", patches.harmony, (layer) => layer.triggerAttackRelease(notes.map((m) => midiToFreq(m + shift)), dur, at));
  } else {
    eachActiveLayer(g, "harmony", patches.harmony, (layer) => layer.triggerAttackRelease(notes.map((m) => midiToFreq(m + shift)), dur, at, hit.vel));
  }
  return true;
}

function playNoteStackOn(g, patches, track, slot, time) {
  // The melody lane's chops source: rows trigger slices instead of the synth.
  // No kit loaded falls through to the synth, so the toggle can't go silent.
  if (track === "melody" && patches.melody.source === "chops" && chopKit) {
    for (const n of noteSlot(slot)) playSliceOn(g, n, time);
    return;
  }
  const stretch = track === "bass" ? 1.1 : 1;
  for (const n of noteSlot(slot)) {
    const vel = n.vel ?? 0.9;
    const dur = sixteenth() * (n.len || 1) * stretch;
    // Each bass corner takes its own octave-1 boost (it used to be the
    // dominant corner's, which jumped +8 dB on those notes where the pad's
    // diagonal crossed into sub).
    eachActiveLayer(g, track, patches[track], (layer) =>
      layer.triggerAttackRelease(midiToFreq(n.midi), dur, time, track === "bass" ? vel * bassVelocityBoost(layer.name, n.midi) : vel)
    );
  }
}

// A pin is "<kit>-<voice>" (a bundled one-shot) or "user" (a loaded WAV).
function resolveSampleBuffer(voice, pin) {
  if (!pin) return null;
  if (pin === "user") return userSamples[voice]?.buffer || null;
  const kit = pin.slice(0, pin.lastIndexOf("-"));
  return sampleBuffers[kit]?.[voice] || null;
}

function playSampleHit(g, buffer, voice, time, gain) {
  // Per-hit nodes must bind to the GRAPH's context, not the ambient one:
  // Tone.Offline restores the live context before rendering runs, so nodes
  // created inside render callbacks would otherwise land cross-context.
  //
  // Raw context nodes, not Tone wrappers: a ToneBufferSource + Tone.Gain per
  // hit is two full Tone objects constructed and disposed per drum hit —
  // 10-30 a second on a dense groove, steady allocation the phone's GC
  // eventually collects mid-jam. These carry no Tone params or timelines;
  // the graph edges and the sound are identical.
  const ctx = g.sampleGains[voice].context.rawContext;
  const src = ctx.createBufferSource();
  src.buffer = buffer.get();
  const level = ctx.createGain();
  level.gain.value = gain;
  src.connect(level);
  level.connect(g.sampleGains[voice].input);
  const hit = { src, time };
  g.hits?.add(hit); // the live graph's, so stop can take back the queued ones
  src.onended = () => {
    g.hits?.delete(hit);
    src.disconnect();
    level.disconnect();
  };
  src.start(time);
}

// Take back every drum hit queued after `time`: the clock runs a quarter second
// ahead, so at any moment the next one or two are already on their way. With
// `ringing` the hits still sounding end there too, which clicks (see cut).
const SYNTH_DRUMS = ["kick", "snare", "hat", "open", "clap", "perc"];
function dropHits(g, time, ringing = false) {
  for (const hit of g.hits) {
    if (!ringing && hit.time <= time) continue;
    try { hit.src.stop(Math.max(hit.time, time)); } catch {}
  }
  if (g.synthKitOn) {
    for (const name of SYNTH_DRUMS) {
      const env = g[name].envelope;
      env.cancel(time);
      if (!ringing) continue;
      const release = env.release;
      env.release = 0;
      env.triggerRelease(time);
      env.release = release;
    }
    // A queued kick's pitch sweep would bend the one still ringing.
    g.kick.frequency.cancelAndHoldAtTime(time);
  }
  // The kicks that were taken back no longer duck anything.
  g.musicDuck.gain.cancelAndHoldAtTime(time);
  g.musicDuck.gain.linearRampToValueAtTime(1, time + 0.1);
}

// The hat choke: a closed hit ends whatever the open hat is still ringing,
// which is the "tss-t" every house and funk pattern is built on. One gain
// node (g.openChoke) carries both banks — the synth voice and the sample
// voice's per-hit path are wired through it — so the rule is: closed hat
// ramps it to zero in ~4 ms, the next open hit snaps it back to one.
// Scheduling runs in step order on every path (live and offline), so the
// cancel only ever removes automation this same step-walk will re-add.
function chokeOpenAt(g, time) {
  const p = g.openChoke.gain;
  p.cancelScheduledValues(time);
  p.setTargetAtTime(0, time, 0.004);
}
function wakeOpenAt(g, time) {
  const p = g.openChoke.gain;
  p.cancelScheduledValues(time);
  p.setValueAtTime(1, time);
}

function setSynthKit(g, on) {
  if (g.synthKitOn === !!on) return;
  g.synthKitOn = !!on;
  for (const [from, to] of g.synthKitEdges) on ? from.connect(to) : from.disconnect(to);
}

function hitDrumOn(g, patches, v, time, vel = 0.9) {
  if (v === "kick") scheduleKickDuck(g.musicDuck.gain, time, g.compLatency);
  if (v === "hat") chokeOpenAt(g, time);
  else if (v === "open") wakeOpenAt(g, time);
  const patch = patches.drums;
  if (patch.bank === "sample" && samplesReady) {
    const pin = patch.pins?.[v];
    const pinned = resolveSampleBuffer(v, pin);
    if (pinned) {
      // A pinned one-shot keeps its kit's measured trim (user takes are
      // conditioned to the same loudness) — pinning must never move the mix.
      const trim = pin === "user" ? 1 : Tone.dbToGain(SAMPLE_KITS[pin.slice(0, pin.lastIndexOf("-"))]?.gain ?? 0);
      playSampleHit(g, pinned, v, time, vel * trim);
      return;
    }
    let played = false;
    for (const { i, w } of activeLayerWeights(g.ridden?.drums || patch)) {
      const kit = SAMPLE_KIT_NAMES[i];
      const buffer = sampleBuffers[kit]?.[v];
      if (!buffer) continue;
      // sqrt(w) — equal power — and here it is the right law, unlike the synth
      // layers' (see layerDb). These are four different recordings of a drum;
      // they share an onset but not a waveform, so they sum in power, not in
      // amplitude. Measured: the sample bank's midpoint lands 0.06 dB off its
      // corner mean under this law, which is as flat as the pad gets.
      playSampleHit(g, buffer, v, time, vel * Math.sqrt(w) * Tone.dbToGain(SAMPLE_KITS[kit].gain));
      played = true;
    }
    if (played) return;
    // fall through to the synth voice if the buffers never arrived
  }
  setSynthKit(g, true);
  g.synthKitLastHit = time;
  if (v === "kick") g.kick.triggerAttackRelease("C1", "8n", time, vel);
  else if (v === "snare") g.snare.triggerAttackRelease("16n", time, vel);
  else if (v === "clap") g.clap.triggerAttackRelease("16n", time, vel);
  else if (v === "open") g.open.triggerAttackRelease("2n", time, vel);
  else if (v === "perc") g.perc.triggerAttackRelease("16n", time, vel);
  else g.hat.triggerAttackRelease("32n", time, vel);
}

// Clip envelopes: a scene's motion lanes override the base patch for this
// step. The morph path schedules its ramps at the tick's transport time so
// automation lands on the heard beat; color params apply at callback time
// (their plain-property knobs can't be scheduled). mstate.motionOn remembers
// which tracks are riding lanes so the base gets restored exactly once when
// the lanes end.
//
// Send lanes (verb/echo) ride the mixer, not the patch: values are stored
// normalized 0..1 (the knob's -30..0 dB mapped linearly, -30 = off) so a
// lane reads like every other lane, and playback ramps the per-track send
// gain directly. The base to restore is the mixer's static channelState,
// which arrives via mstate.sends(track) — live passes a channelState
// reader, renderOffline its captured copy. mstate.wakeSend lets the live
// transport reconnect a parked return BEFORE a lane opens its send
// (offline passes none; returns there are built or skipped up front).
const SEND_PARAMS = ["verb", "echo"];
const laneToDb = (v) => -30 + Math.max(0, Math.min(1, v)) * 30;
function applySendLevel(g, mstate, kind, track, db, time) {
  if (sendGain(db) > 0) mstate.wakeSend?.(kind);
  const node = kind === "verb" ? g.verbSends[track] : g.echoSends[track];
  node.gain.rampTo(sendGain(db), 0.02, time);
}
function applyMotionOn(g, patchesRef, mstate, track, scene, step, time) {
  const lanes = scene?.motion?.[track];
  mstate.motionOn ||= {};
  if (!lanes || !Object.keys(lanes).length) {
    if (mstate.motionOn[track]) {
      applyPatchTo(g, track, patchesRef[track], { ramp: true, at: time });
      if (mstate.sends) {
        const base = mstate.sends(track);
        for (const kind of SEND_PARAMS) applySendLevel(g, mstate, kind, track, base[kind], time);
      }
      mstate.motionOn[track] = false;
    }
    if (g.ridden) g.ridden[track] = null;
    return;
  }
  const eff = { ...patchesRef[track] };
  let patchLane = false;
  for (const [param, lane] of Object.entries(lanes)) {
    if (!Array.isArray(lane) || !lane.length) continue;
    const v = lane[step % lane.length];
    if (SEND_PARAMS.includes(param)) {
      applySendLevel(g, mstate, param, track, laneToDb(v), time);
    } else {
      eff[param] = v ?? eff[param];
      patchLane = true;
    }
  }
  // Send-only lanes skip the patch ramp bundle — per-16th applyPatchTo is
  // real work on a phone and nothing patch-side moved. motionOn still keeps
  // the restore-once contract for whichever side rode.
  if (patchLane || mstate.motionOn[track]) applyPatchTo(g, track, eff, { ramp: true, at: time });
  mstate.motionOn[track] = true;
  // The ridden point, for the note triggers: they are handed the base patch,
  // and a ride that carried the mix to a corner the base never weighted used
  // to strike only the base's corners - which the ride had just muted, so the
  // track went silent for as long as the ride stayed away.
  const rides = ["x", "y"].some((p) => Array.isArray(lanes[p]) && lanes[p].length);
  (g.ridden ||= {})[track] = rides ? eff : null;
}

// One arrangement step — shared by the live transport and the offline render.
// Returns the chord index when a new bar triggered one (for the UI), else null.
// Recorded performance mutes gate note scheduling per bar (tails from earlier
// bars still ring out — a bar-quantized stop, not a hard channel gate), and
// because this function is the single playback path, live arrangement, master,
// stems, and loop exports all replay the same mute performance.
function playArrangementStepOn(g, patches, vstate, song, bar, stepInBar, time) {
  const gated = (trk) => song.mutes?.[trk]?.[bar];
  for (const trk of TRACK_KEYS) {
    if (gated(trk)) continue;
    const c = clipAt(song, trk, bar);
    if (!c) continue;
    const sc = song.scenes[c.scene];
    const absStep = clipBar(c, bar) * 16 + stepInBar;
    // A live recorder (armed track) wins over lane playback; offline renders
    // have no recorder and always play the lanes.
    if (vstate.recordMotion?.(trk, sc, absStep)) continue;
    applyMotionOn(g, patches, vstate, trk, sc, absStep, time);
  }
  // vstate.wake is the live transport's track-park waker (absent offline);
  // it must fire on every path that makes a sound, and only those.
  let chord = null;
  if (!gated("harmony")) {
    const h = clipAt(song, "harmony", bar);
    if (h) {
      const sc = song.scenes[h.scene];
      if (sc?.harmony?.length) {
        // Rate-aware: at 2 chords per bar the entry can change at step 8, and
        // that change is a real attack (new voicing, halo, sub). A repeated
        // entry across the halves is one chord held — no retrigger.
        const idx = harmonyIndexAt(sc, clipBar(h, bar), stepInBar);
        const entry = sc.harmony[idx];
        const half = sc.harmonyRate === 2;
        const attack = stepInBar === 0 || (half && stepInBar === 8 && idx !== harmonyIndexAt(sc, clipBar(h, bar), 0));
        if (playCompStepOn(g, patches, vstate, song, entry, stepInBar, time, sc.harmonyOct || 0, attack, half)) vstate.wake?.("harmony");
        if (stepInBar === 0) chord = entry;
      }
    }
  }
  const d = gated("drums") ? null : clipAt(song, "drums", bar);
  if (d) {
    const sc = song.scenes[d.scene];
    const idx = (clipBar(d, bar) * 16 + stepInBar) % stepsFor(sc, "drums");
    const at = Math.max(0, time + swingOffsetFor(song, "drums", idx));
    for (const v of DRUM_VOICES) {
      if (sc.drums[v][idx] > 0) {
        vstate.wake?.("drums");
        // Per-lane pocket lag (song.laneNudge, ms): the vamp's drag kick
        // sits a hair behind the band on purpose (DESIGN-VILLAIN V-D).
        hitDrumOn(g, patches, v, at + (song.laneNudge?.[v] || 0) / 1000, sc.drums[v][idx]);
      }
    }
  }
  for (const trk of ["bass", "melody"]) {
    if (gated(trk)) continue;
    const c = clipAt(song, trk, bar);
    if (!c) continue;
    const sc = song.scenes[c.scene];
    const idx = (clipBar(c, bar) * 16 + stepInBar) % stepsFor(sc, trk);
    const slot = sc[trk][idx];
    if (noteSlot(slot).length) {
      vstate.wake?.(trk);
      playNoteStackOn(g, patches, trk, slot, Math.max(0, time + swingOffsetFor(song, trk, idx)));
    }
  }
  return chord;
}

export function createAudio(song) {
  // Favor throughput over latency on weak mobile CPUs — a bigger buffer absorbs
  // CPU jitter and prevents xruns. Must be set before any node is created.
  // lookAhead 0.25: scheduling runs on the main thread, and on little cores a
  // janky frame at 0.1 s of headroom becomes an audible gap — more headroom
  // costs nothing audible NOW that interactive triggers bypass it (tapTime
  // below): for a long time "previews fire at now" was believed and false —
  // Tone.now() adds the lookAhead, so every tap sounded a quarter second late.
  //
  // The rate is the hardware's, which is 48 k almost everywhere (measured, npm
  // run audit — the `rate` field). This comment used to claim it pinned 44100
  // to play the 44.1 k drum one-shots bit-exact and save ~8% of the DSP, and it
  // never did: Tone.Context takes no sampleRate option — it forwards only
  // latencyHint to createAudioContext — so the option was accepted and dropped.
  // Pinning it for real means building a native AudioContext({sampleRate}) and
  // handing it in, which steps outside the standardized-audio-context wrapper
  // Tone leans on for cross-browser param behaviour. That's a live fork, not an
  // oversight; until it's decided, this says what the code does.
  // updateInterval is pinned: Tone's lookAhead setter otherwise derives it as
  // lookAhead/2, silently coarsening the scheduler's worker tick from 20 Hz
  // (Tone's default 0.05) to 8 Hz. The tick is what refills the scheduling
  // window after a main-thread stall — at 125 ms a recovering scheduler could
  // burn half the 0.25 s armor just waiting for its next tick.
  // Tap feel is a chosen trade, not a constant (the ? page's "tap response"
  // row): "playback" buys the biggest output buffer Android offers — xrun
  // armor for weak phones — while "interactive" asks for AAudio's
  // low-latency path and can halve the press-to-ear time where the device
  // delivers it. The transport's 0.25 s lookAhead is scheduler headroom
  // either way; it never adds to a tap (tapTime bypasses it).
  const tapFeel = store.get("noodles:tap-feel") === "tight" ? "interactive" : "playback";
  // iPhone: Safari routes Web Audio through the RINGER channel, so the side
  // switch on silent mutes the app while the transport runs fine — "playing,
  // no sound". Declaring the session as media playback (Audio Session API,
  // iOS 16.4+) routes it like music instead. Undefined elsewhere; a DAW is
  // exactly the "interrupt background music" case the category means.
  try {
    if (navigator.audioSession) navigator.audioSession.type = "playback";
  } catch {}
  const context = new Tone.Context({ latencyHint: tapFeel, lookAhead: 0.25, updateInterval: 0.05 });
  Tone.setContext(context);
  // setContext swaps the active context, so the clock loop below binds to the
  // NEW context's transport. The deprecated Tone.Transport / Tone.Draw globals
  // still point at the original context — driving playback through them starts a
  // transport the loop isn't on (silent, no playhead). Bind to the live context.
  const transport = Tone.getTransport();
  // --- The visual clock. Audio scheduled at transport time T is HEARD at
  // T + baseLatency + outputLatency: baseLatency is the context's own
  // buffering (large under latencyHint:"playback"), outputLatency the OS and
  // hardware path (larger again on Bluetooth), and they must be SUMMED —
  // either alone under-compensates by the other. outputLatency is also a
  // LIVE value the browser keeps updating, so instead of shifting each event
  // by a guess frozen at schedule time (what Tone.Draw forces), a rAF pump
  // computes "the audio time reaching the ear right now" every frame and
  // fires everything due against that.
  // Manual trim on top of the estimate: Android's outputLatency can be flat
  // wrong (0 on some builds, stale over Bluetooth), and every audio-clock
  // visual — pies, playhead, cursors — flows through visualLatency, so one
  // nudge corrects them all together. Positive = visuals later.
  let syncNudge = 0;
  const visualLatency = () => {
    const raw = Tone.getContext().rawContext;
    const reported = (raw.baseLatency || 0) + (raw.outputLatency || 0);
    // A zero report is a lie, not a measurement — Brave farbles the latency
    // APIs against fingerprinting and older Android Chrome never fills
    // outputLatency — and trusting it makes every visual lead the sound by
    // the whole real latency. Treat zero as unknown and assume a modest
    // floor; the sync nudge stacks on top for landing it exactly.
    return (reported > 0.001 ? reported : 0.08) + syncNudge;
  };
  const visualQueue = [];
  let visualRAF = 0;
  function pumpVisuals() {
    visualRAF = 0;
    // Half a frame of anticipation so a callback lands on the paint closest
    // to its moment instead of always one frame after it.
    const heard = Tone.getContext().rawContext.currentTime - visualLatency() + 0.008;
    let writeIdx = 0;
    for (let i = 0; i < visualQueue.length; i++) {
      const ev = visualQueue[i];
      if (ev.time <= heard) {
        // Stale events (tab was hidden, rAF paused) get dropped, not replayed.
        // Time 0 is exempt: it means "immediate UI feedback, next frame" —
        // the launch/queue/stop paints.
        if (ev.time === 0 || heard - ev.time < 1) ev.cb();
      } else {
        visualQueue[writeIdx++] = ev;
      }
    }
    visualQueue.length = writeIdx;
    if (visualQueue.length) visualRAF = requestAnimationFrame(pumpVisuals);
  }
  // Beat-synced events pass their transport time; immediate UI feedback
  // (launch/queue state) passes none and fires on the next frame.
  const scheduleVisual = (cb, time = 0) => {
    visualQueue.push({ time, cb });
    if (!visualRAF) visualRAF = requestAnimationFrame(pumpVisuals);
  };

  // Tone.now() is currentTime + lookAhead: right for transport scheduling,
  // wrong for a finger. Every interactive trigger — previews, pad rides,
  // stop — used to fire at now() and land a quarter second after the tap on
  // every device. Interactive events fire against the real clock instead; a
  // 5 ms nudge gives ramps a clean start point. (Web Audio clamps a
  // just-past start to "as soon as possible", so this can never drop a note.)
  //
  // The floor is the door below: the first tap after coming back never lands
  // while the last song is still being cleared out.
  let doorReady = 0;
  const tapTime = () => Math.max(Tone.immediate(), doorReady) + 0.005;

  const live = buildGraph({ meters: true, lazyVerb: true });
  live.hits = new Set();
  // The door: one gain between the live master and the speaker, at unity
  // except while the app is left (D40). Exports build their own graph and
  // never pass through it.
  const door = new Tone.Gain(1).toDestination();
  live.masterOut.disconnect(Tone.getDestination());
  live.masterOut.connect(door);

  // Meter park: five waveform analysers tap the strips full-time, but their
  // buffers are only ever read while the mixer sheet is open. An analyser is
  // a pure tap — never in the signal path — so disconnecting it takes its
  // per-quantum copy off the audio thread and changes nothing else. The
  // mixer open/close drives this.
  let metersActive = true;
  const meterTaps = [
    ...TRACK_KEYS.map((k) => [k === "drums" ? live.drumBus : live.channels[k], live.meters[k]]),
    [live.masterOut, live.masterMeter],
  ];
  function setMetersActive(on) {
    if (!!on === metersActive) return;
    metersActive = !!on;
    for (const [src, tap] of meterTaps) metersActive ? src.connect(tap) : src.disconnect(tap);
  }
  setMetersActive(false); // boot state: the mixer sheet is closed

  loadSamples();
  // Device memory (D14) restores well after boot: the cold open's first
  // paint and first tap must never queue behind a buffer copy.
  setTimeout(restoreSavedSamples, 900);
  const patches = Object.fromEntries(TRACK_KEYS.map((t) => [t, defaultPatch(t)]));
  for (const t of TRACK_KEYS) applyPatchTo(live, t, patches[t]);
  // The master bus's own patch, applied from the first note. The compiled chain
  // is not these defaults (level -6 into full juice, weight and glue), so a
  // graph left as built played up to 0.9 dB under its own export until
  // something first touched the master.
  let masterState = normalizeMaster();
  applyMasterTo(live, masterState);

  // The mixer's one copy. The UI reads it back through `mix(track)` the way it
  // already reads devices back through `patch(track)`; it does not keep a
  // second tree and push it down, which is what it used to do.
  const channelState = Object.fromEntries(TRACK_KEYS.map((track) => [track, { ...MIX_DEFAULTS }]));

  // Dry park: with every send off — the default, and most dice rolls —
  // the room and the feedback delay would process silence full-time, the
  // priciest always-on cost on a weak phone. A parked return is
  // disconnected from the duck bus, which takes its whole subtree out of
  // the rendered graph; it wakes BEFORE a send opens and parks again once
  // the tail has rung out. Sound-neutral by construction: a parked return
  // only ever carried silence.
  const RETURN_TAIL_MS = 6000;
  // Both returns read their node through a getter, because the verb's may not
  // exist yet: see buildVerbNow below.
  const returns = {
    verb: { key: "verb", parked: false, timer: 0, get node() { return live.reverbOut; } },
    echo: { key: "echo", parked: false, timer: 0, get node() { return live.echo; } },
  };
  const anySendOn = (kind) => TRACK_KEYS.some((t) => sendGain(channelState[t][kind]) > 0);
  function wakeReturn(kind) {
    const r = returns[kind];
    clearTimeout(r.timer);
    r.timer = 0;
    if (!r.parked) return;
    r.parked = false;
    // A verb that hasn't been built yet joins the duck bus when it is.
    r.node?.connect(live.musicDuck);
  }
  function parkReturnSoon(kind) {
    const r = returns[kind];
    clearTimeout(r.timer);
    r.timer = setTimeout(() => {
      if (!anySendOn(kind) && !r.parked) {
        r.node?.disconnect(live.musicDuck);
        r.parked = true;
      }
    }, RETURN_TAIL_MS);
  }
  // Boot state is all-dry and nothing has played: park immediately, no tail.
  for (const kind of ["verb", "echo"]) {
    returns[kind].node?.disconnect(live.musicDuck);
    returns[kind].parked = true;
  }

  // Building the room "when a send opens" defers it by nothing: the cold open
  // IS a dice roll, D17 gives every roll a depth floor, and so the boot's own
  // setSend runs inside the module evaluation that has to finish before the app
  // can paint. That is where the 869 ms went (measured .tmp/pa-7-when.mjs: the
  // eight IIR filters landed at t=1191 ms inside a 2137 ms task, 1161 ms ahead
  // of first paint). So the trigger is the clock, not the send: build it in the
  // first idle window the browser offers, and let the first play force it if a
  // tap somehow beats that. Until it exists the send taps feed a dangling edge,
  // which is exactly what a parked return already was — the reverb cannot be
  // heard before init() starts the transport, and init() forces it.
  // The room's worklet module loads from the start; the build waits for it
  // (it resolves either way — without AudioWorklet the combs build).
  let verbPending = !!live.ensureReverb;
  const roomLoaded = roomModule(live.raw);
  function buildVerbNow() {
    if (!verbPending) return;
    verbPending = false;
    live.ensureReverb();
    if (!returns.verb.parked) live.reverbOut.connect(live.musicDuck);
  }
  if (verbPending) {
    const build = () => roomLoaded.then(buildVerbNow);
    if (typeof requestIdleCallback === "function") requestIdleCallback(build, { timeout: 4000 });
    else setTimeout(build, 1200);
  }

  // Track park, same principle one level up: a track that hasn't been asked
  // to sound for a while takes its whole source side — synth layers, lane
  // filters, the chorus, the color insert — out of the rendered graph with
  // one cut at the color junction. Triggers wake it synchronously before
  // they schedule, so the first note back is already connected; empty lanes
  // never trigger, so a scene without a melody parks the melody chain. The
  // strip below the cut (comp/trim/channel) stays wired — cheap, and the
  // meters keep reading truthful silence.
  const TRACK_PARK_SEC = 6;
  const lastTrigger = Object.fromEntries(TRACK_KEYS.map((t) => [t, 0]));
  const trackParked = Object.fromEntries(TRACK_KEYS.map((t) => [t, false]));
  function wakeTrack(t) {
    lastTrigger[t] = Tone.now();
    if (trackParked[t]) {
      live.trackOut[t].connect(live.colorDest[t]);
      trackParked[t] = false;
    }
  }
  function sweepTrackPark() {
    const cutoff = Tone.now() - TRACK_PARK_SEC;
    for (const t of TRACK_KEYS) {
      if (!trackParked[t] && lastTrigger[t] < cutoff) {
        live.trackOut[t].disconnect(live.colorDest[t]);
        trackParked[t] = true;
      }
    }
    // The synth kit parks the same way one level down: the sample bank is
    // the default, and a kit nobody has hit for a while renders silence.
    if (live.synthKitOn && !(live.synthKitLastHit > cutoff)) setSynthKit(live, false);
  }
  // What "muted" means once solo is in play, in one place: the grid's dimming,
  // the session-record mute lane, the channel gates and the export's audible()
  // all used to spell it out for themselves.
  const anySoloOn = () => TRACK_KEYS.some((track) => channelState[track].solo);
  const mutedOnDesk = (desk, track) => {
    const st = desk[track];
    return !!st && (st.mute || (TRACK_KEYS.some((t) => desk[t].solo) && !st.solo));
  };
  const trackMutedNow = (track) => mutedOnDesk(channelState, track);
  // A strip's level is its fader, or silence while it is muted or soloed out.
  // Mute used to be Tone.Channel's own switch: a hard step to -Infinity
  // written with `.value`, so it landed 0.25 s after the tap and could click,
  // and a fader write on a muted strip overwrote the -Infinity and un-muted
  // it with the button still lit. One writer now, ramped from the immediate
  // clock, reading both the fader and the gate every time.
  const MUTED_DB = -120;
  const writeStripLevel = (track) => {
    const db = trackMutedNow(track) ? MUTED_DB : channelState[track].vol;
    live.channels[track].volume.rampTo(db, 0.012, tapTime());
  };
  function applyTrackGates() {
    for (const track of TRACK_KEYS) writeStripLevel(track);
  }

  // The six writes the mixer owns. Split out of the public setters so setMix()
  // — the merge that vibe rolls, project loads and undo all go through — can
  // reach them without going back through the API object.
  // Clamping lives here, not in the callers: setMix validated its input while
  // the direct setters trusted theirs, so the fader was the only thing keeping
  // an out-of-range volume out of the state a project file gets written from.
  const applyVol = (track, raw) => {
    const db = clampTrackDb(raw);
    channelState[track].vol = db;
    writeStripLevel(track);
  };
  const applyPan = (track, raw) => {
    const p = Math.max(-1, Math.min(1, Number(raw) || 0));
    channelState[track].pan = p;
    live.channels[track].pan.rampTo(p, 0.012, tapTime());
  };
  const applySendOf = (track, kind, raw) => {
    const db = clampSendDb(raw);
    channelState[track][kind] = db;
    if (motionArmed[track]) motionDirty[track].add(kind);
    if (sendGain(db) > 0) wakeReturn(kind); // reconnect BEFORE the gain opens
    const sends = kind === "verb" ? live.verbSends : live.echoSends;
    sends[track].gain.rampTo(sendGain(db), 0.02, tapTime());
    if (!anySendOn(kind)) parkReturnSoon(kind);
  };
  // Absent keys are left alone, so a sends-only write is sends-only.
  function mergeMix(track, partial = {}) {
    const st = channelState[track];
    if (!st) return null;
    if ("vol" in partial) applyVol(track, partial.vol);
    if ("pan" in partial) applyPan(track, partial.pan);
    if ("verb" in partial) applySendOf(track, "verb", partial.verb);
    if ("echo" in partial) applySendOf(track, "echo", partial.echo);
    if ("mute" in partial) st.mute = !!partial.mute;
    if ("solo" in partial) st.solo = !!partial.solo;
    if ("mute" in partial || "solo" in partial) applyTrackGates();
    return { ...st };
  }

  const liveVoice = { prev: null };
  liveVoice.wake = wakeTrack;
  liveVoice.sends = (t) => channelState[t];
  liveVoice.wakeSend = wakeReturn;
  liveVoice.recordMotion = (track, scene, step) => {
    if (!motionArmed[track]) return false;
    // The finger wins over the ride it is replacing: without this a second take
    // on the drum pad kept playing the first take's kit while it recorded.
    if (live.ridden) live.ridden[track] = null;
    recordMotionTick(track, scene, step);
    return true;
  };
  // Motion capture: arm a track and every 16th samples the live values
  // (your finger on the pad or a send knob) into the playing scene's lanes —
  // but only the params you actually touched while armed, so untouched knobs
  // stay free. Send rides sample the mixer's dB normalized to the 0..1 lane
  // range (laneToDb inverts it at playback).
  const MOTION_PARAMS = ["x", "y", "amount", "motion", "verb", "echo"];
  const motionArmed = Object.fromEntries(TRACK_KEYS.map((t) => [t, false]));
  const motionDirty = Object.fromEntries(TRACK_KEYS.map((t) => [t, new Set()]));
  function recordMotionTick(track, scene, step) {
    liveVoice.motionOn ||= {};
    liveVoice.motionOn[track] = true;
    const dirty = motionDirty[track];
    if (!dirty.size) return;
    const lanes = ((scene.motion ||= {})[track] ||= {});
    const valueOf = (param) =>
      SEND_PARAMS.includes(param)
        ? Math.max(0, Math.min(1, (channelState[track][param] + 30) / 30))
        : patches[track][param];
    for (const param of dirty) {
      // New rides get a 4-bar window; slow sweeps need the room (short loops
      // simply repeat inside it).
      if (!lanes[param]) lanes[param] = new Array(64).fill(valueOf(param));
      lanes[param][step % lanes[param].length] = valueOf(param);
    }
  }
  const playNoteStack = (track, slot, time) => {
    if (!noteSlot(slot).length) return; // empty step: no sound, no wake
    wakeTrack(track);
    playNoteStackOn(live, patches, track, slot, time);
  };
  const hitDrum = (v, time, vel) => {
    wakeTrack("drums");
    hitDrumOn(live, patches, v, time, vel);
  };
  function preview(entry, oct = 0) {
    wakeTrack("harmony");
    const { notes, bass } = chordVoicing(entry, { prev: liveVoice.prev });
    const shift = 12 * oct;
    const at = tapTime();
    eachActiveLayer(live, "harmony", patches.harmony, (layer) => layer.triggerAttackRelease(notes.map((m) => midiToFreq(m + shift)), "2n", at));
    live.sub.triggerAttackRelease(midiToFreq(48 + bass), "2n", at);
  }
  // The circle's audition path: any pitch classes, not just the seven diatonic
  // degrees — a borrowed chord is a place you can visit even when the clip
  // can't store it. The first three pcs are the triad and go through voiceLead;
  // a fourth (an extension) rides above the voicing, color on top of
  // continuity. Unlike preview this DOES advance the voice-leading memory:
  // the circle is an instrument, and consecutive taps — and the loop's next
  // bar — should each move by the smallest step from wherever you just were.
  function previewPcs(pcs, oct = 0) {
    if (!pcs?.length) return;
    wakeTrack("harmony");
    const { notes, bass } = chordVoicing({ pcs }, liveVoice);
    const shift = 12 * oct;
    const at = tapTime();
    eachActiveLayer(live, "harmony", patches.harmony, (layer) => layer.triggerAttackRelease(notes.map((m) => midiToFreq(m + shift)), "2n", at));
    live.sub.triggerAttackRelease(midiToFreq(48 + bass), "2n", at);
  }

  // Transport.
  let mode = "scene";
  let focusIndex = 0;
  let curScene = 0;
  const trackState = Object.fromEntries(TRACK_KEYS.map((track) => [track, { scene: 0, step: 0, total: 0, active: true }]));
  let arrStep = 0;
  // The session's bar clock: which 16th of the bar this is. Every playing track
  // starts, wraps and hands over on step 0 of it, so they all share it.
  let barStep = 0;
  let handoff = false; // a scene was launched while the arrangement plays
  const queuedTracks = Object.fromEntries(TRACK_KEYS.map((track) => [track, -1]));
  // Queue-state generation. Visual events carry the epoch their queuedTracks
  // snapshot was taken at, and the UI drops older-epoch snapshots: an
  // immediate queue paint fires next frame, while step events scheduled
  // BEFORE the tap are still in flight behind the 0.25 s lookahead — without
  // the epoch they land after it and flicker the fresh state back off.
  let queueEpoch = 0;
  let visualCb = () => {};
  let playingCb = () => {}; // hears play and stop, whoever asked for them

  transport.bpm.value = song.tempo;
  // Swing is applied per trigger (swingOffsetFor), never on the transport —
  // that's what lets each track sit in its own pocket.
  transport.swing = 0;
  // buildGraph ran before the tempo reached this transport, so the live echo's
  // "8n" froze at Tone's 120 default (offline renders set bpm before building
  // and never had the bug). Pin it to the real grid here and on tempo changes.
  const syncEcho = (bpm) => {
    try {
      live.echo.delayTime.cancelScheduledValues(Tone.immediate());
      live.echo.delayTime.value = 30 / bpm;
    } catch {
      live.echo.delayTime.value = 30 / bpm;
    }
  };
  syncEcho(song.tempo);

  function tickArrangement(time) {
    const len = arrangeLength(song);
    const bar = Math.floor(arrStep / 16);
    const stepInBar = arrStep % 16;
    const chord = playArrangementStepOn(live, patches, liveVoice, song, bar, stepInBar, time);
    if (chord !== null) scheduleVisual(() => visualCb({ type: "arrchord", bar, chord }), time);
    // Anchor for the playhead pump: the AudioContext time bar 0 would have
    // sounded, plus the live loop region so the visual wraps exactly when the
    // audio does. Same no-second-clock construction as the pie anchors.
    const stepDur = 15 / song.tempo;
    const anchor = {
      start: time - arrStep * stepDur,
      barSec: stepDur * 16,
      len,
      loop: song.loop && song.loop.on ? { start: song.loop.start, end: song.loop.start + song.loop.len } : null,
    };
    scheduleVisual(() => visualCb({ type: "arr", bar, stepInBar, len, anchor }), time);
    arrStep += 1;
    const loop = song.loop;
    if (loop && loop.on) {
      const s0 = loop.start * 16;
      const s1 = (loop.start + loop.len) * 16;
      if (arrStep >= s1 || arrStep < s0) arrStep = s0;
    } else if (arrStep >= len * 16) {
      arrStep = 0;
    }
  }

  function activeScenes() {
    return Object.fromEntries(TRACK_KEYS.map((track) => [track, trackState[track].active ? trackState[track].scene : -1]));
  }

  function getQueuedTracks() {
    return Object.fromEntries(TRACK_KEYS.map((track) => [track, queuedTracks[track]]));
  }

  // Per-track loop anchor for the pie timers: the AudioContext time at which
  // the current cycle's step 0 sounds, and the cycle's duration in seconds. The
  // visual side reads these against the live audio clock every frame, so the
  // pie is a direct function of playback position — no second clock to drift
  // against, no dependence on each frame's event landing on time.
  function trackLoopAnchors(time) {
    const stepDur = 15 / song.tempo; // seconds per 16th note
    const res = {};
    for (const track of TRACK_KEYS) {
      const st = trackState[track];
      if (st.active && song.scenes[st.scene]) {
        const scene = song.scenes[st.scene];
        const loopSteps = trackLimitBars(scene, track) * 16;
        const posInLoop = ((st.step % loopSteps) + loopSteps) % loopSteps;
        res[track] = { start: time - posInLoop * stepDur, dur: loopSteps * stepDur };
      }
    }
    return res;
  }

  function resetTrack(track, sceneIndex) {
    trackState[track] = { scene: sceneIndex, step: 0, total: 0, active: !!song.scenes[sceneIndex] };
  }
  const trackOn = (track) => trackState[track].active && !!song.scenes[trackState[track].scene];
  const trackLimitBars = (scene, track) => {
    const launch = clipLaunch(scene, track);
    return launch.follow !== "none" ? launch.followBars : clipLengthBars(scene, track);
  };
  // Start from stopped: these clips (-1 for none), all from their top.
  function startClips(scenes) {
    mode = "scene";
    handoff = false;
    barStep = 0;
    for (const track of TRACK_KEYS) {
      resetTrack(track, scenes[track]);
      queuedTracks[track] = -1;
    }
    queueEpoch += 1;
    scheduleVisual(() => visualCb({ type: "step", scene: curScene, localStep: 0, stepInBar: 0, bar: 0, activeScenes: activeScenes(), queuedTracks: getQueuedTracks(), queueEpoch }));
  }
  // A note held across the bar line belongs to the clip that just left.
  function endTrackAt(track, time) {
    for (const layer of live.layers[track] || []) layer.releaseAll(time);
    if (track !== "harmony") return;
    live.halo?.triggerRelease(time);
    live.sub.triggerRelease(time);
  }
  // Launches land on the bar line (D41), not at the end of the longest clip. A
  // whole row starts from its top. A clip launched on its own joins the phrase
  // where it is, bar three against bar three, because its line was written to
  // walk four chords and would play the first chord's notes over the third.
  function takeLaunches(time) {
    const waiting = TRACK_KEYS.filter((track) => queuedTracks[track] >= 0);
    if (!waiting.length) return;
    const staying = TRACK_KEYS.filter((track) => queuedTracks[track] < 0 && trackOn(track));
    const barsOf = (track) => clipLengthBars(song.scenes[trackState[track].scene], track);
    const lead = staying.includes("harmony") && song.scenes[trackState.harmony.scene].harmony?.length
      ? "harmony"
      : staying.sort((a, b) => barsOf(b) - barsOf(a))[0];
    const at = lead ? trackState[lead].total : 0;
    for (const track of waiting) {
      const index = queuedTracks[track];
      const scene = song.scenes[index];
      const oneshot = !!scene && clipLaunch(scene, track).mode === "oneshot";
      // A one-shot plays whole, so one that walks the chords waits for the top.
      if (oneshot && clipLengthBars(scene, track) > 1 && lead && at % (barsOf(lead) * 16)) continue;
      endTrackAt(track, time);
      resetTrack(track, index);
      queuedTracks[track] = -1;
      if (!scene || oneshot || !at) continue;
      const st = trackState[track];
      st.total = at;
      if (clipLaunch(scene, track).follow === "none") st.step = at % (clipLengthBars(scene, track) * 16);
    }
    queueEpoch += 1;
  }

  function targetScene(sceneIndex, follow) {
    const count = song.scenes.length;
    if (count <= 0) return -1;
    if (follow === "next") return (sceneIndex + 1) % count;
    if (follow === "prev") return (sceneIndex - 1 + count) % count;
    if (follow === "random") {
      if (count === 1) return sceneIndex;
      let next = sceneIndex;
      while (next === sceneIndex) next = Math.floor(Math.random() * count);
      return next;
    }
    return -1;
  }

  function advanceSceneTrack(track) {
    const st = trackState[track];
    if (!st.active) return;
    const scene = song.scenes[st.scene];
    if (!scene) {
      st.active = false;
      return;
    }
    const launch = clipLaunch(scene, track);
    const limitBars = trackLimitBars(scene, track);
    st.total += 1;
    st.step += 1;
    // Only ever on a bar line: a clip shortened behind its own playhead used to
    // wrap mid-bar and stay a few beats out from then on.
    if (st.step % 16 || st.step < limitBars * 16) return;
    const nextScene = targetScene(st.scene, launch.follow);
    if (nextScene >= 0) {
      resetTrack(track, nextScene);
      return;
    }
    st.step %= limitBars * 16;
    if (launch.mode === "oneshot") {
      st.active = false;
      st.done = true; // play brings it back with the rest (playAgain)
    }
  }

  const clock = new Tone.Loop((time) => {
    sweepTrackPark();
    const anyWaiting = TRACK_KEYS.some((track) => queuedTracks[track] >= 0);
    if (mode === "arrangement") {
      if (!handoff || !anyWaiting || arrStep % 16) return tickArrangement(time);
      // A launched scene takes over from the arrangement on this bar.
      mode = "scene";
      for (const track of TRACK_KEYS) {
        endTrackAt(track, time);
        trackState[track].active = false;
      }
    }
    handoff = false;

    if (anyWaiting && !TRACK_KEYS.some(trackOn)) barStep = 0; // nothing to wait for
    if (barStep === 0) takeLaunches(time);

    const activeBefore = activeScenes();
    for (const track of TRACK_KEYS) {
      const st = trackState[track];
      if (!st.active || !song.scenes[st.scene]) continue;
      const sc = song.scenes[st.scene];
      if (!liveVoice.recordMotion(track, sc, st.total)) {
        applyMotionOn(live, patches, liveVoice, track, sc, st.total, time);
      }
    }
    const harmonyState = trackState.harmony;
    const harmonyScene = harmonyState.active ? song.scenes[harmonyState.scene] : null;
    let visualBar = 0;
    if (harmonyScene?.harmony?.length) {
      const stepInBar = harmonyState.step % 16;
      const rate = harmonyScene.harmonyRate === 2 ? 2 : 1;
      const barCount = Math.max(1, Math.ceil(harmonyScene.harmony.length / rate));
      const barOffset = Math.floor(harmonyState.step / 16) % barCount;
      const idx = harmonyIndexAt(harmonyScene, barOffset, stepInBar);
      visualBar = barOffset; // the playhead's bar; the chord event carries the slot
      const ci = harmonyScene.harmony[idx];
      const attack = stepInBar === 0 || (rate === 2 && stepInBar === 8 && idx !== harmonyIndexAt(harmonyScene, barOffset, 0));
      if (playCompStepOn(live, patches, liveVoice, song, ci, stepInBar, time, harmonyScene.harmonyOct || 0, attack, rate === 2)) wakeTrack("harmony");
      if (attack) {
        scheduleVisual(() => visualCb({ type: "chord", scene: harmonyState.scene, bar: idx, chord: ci, activeScenes: activeBefore }), time);
      }
    }

    const drumState = trackState.drums;
    const drumScene = drumState.active ? song.scenes[drumState.scene] : null;
    if (drumScene) {
      // Lane position runs on st.total, the free-running counter motion
      // lanes already use: st.step wraps at the clip's lifecycle length
      // (follow-actions, oneshot), which for a polymeter lane is one bar -
      // indexing on it reset a 12-step cycle every bar instead of letting
      // it phase, and before clipLengthBars learned real lane lengths it
      // pinned every multi-bar lane to bar one.
      const idx = drumState.total % stepsFor(drumScene, "drums");
      const at = Math.max(0, time + swingOffsetFor(song, "drums", idx));
      for (const v of DRUM_VOICES) {
        if (drumScene.drums[v][idx] > 0) {
          // Same per-lane pocket lag as the arrangement path — both clocks
          // drag the same kick (DESIGN-VILLAIN V-D).
          const vAt = at + (song.laneNudge?.[v] || 0) / 1000;
          hitDrum(v, vAt, drumScene.drums[v][idx]);
          scheduleVisual(() => visualCb({ type: "hit", scene: drumState.scene, voice: v, step: idx, activeScenes: activeBefore }), vAt);
        }
      }
    }

    for (const track of ["bass", "melody"]) {
      const st = trackState[track];
      const scene = st.active ? song.scenes[st.scene] : null;
      if (!scene) continue;
      const idx = st.total % stepsFor(scene, track); // free-running, like drums above
      playNoteStack(track, scene[track][idx], Math.max(0, time + swingOffsetFor(song, track, idx)));
    }

    const anchorsCurrent = trackLoopAnchors(time);
    const queuedCurrent = getQueuedTracks();
    const epochCurrent = queueEpoch;
    // The bar clock, not the chord clip's: with no chords playing this said step
    // 0 on every 16th, so the editor's cursor stood still and session record
    // wrote sixteen bars for each one.
    const stepNow = barStep;
    // How many bars into its clip each track is, for session record.
    const barsIn = stepNow ? null : Object.fromEntries(TRACK_KEYS.map((track) => [track, Math.floor(trackState[track].total / 16)]));
    scheduleVisual(() => visualCb({ type: "step", scene: curScene, localStep: visualBar * 16 + stepNow, stepInBar: stepNow, bar: visualBar, barsIn, activeScenes: activeBefore, queuedTracks: queuedCurrent, queueEpoch: epochCurrent, anchors: anchorsCurrent }), time);
    for (const track of TRACK_KEYS) advanceSceneTrack(track);
    barStep = (barStep + 1) % 16;
  }, "16n");

  let playing = false;
  let inited = false;
  let dropTake = null; // ends the open mic take, while there is one

  // Idle park: stopped, the chain still costs near-playback CPU (feedback
  // loops and LFOs defeat the browser's silence-skipping), so the context
  // suspends once the longest tails have rung out and resumes on any
  // trigger. Suspended = bit-identical silence; nothing about the sound can
  // change. Resume-before-init is guarded — pre-gesture the browser owns
  // the suspended state.
  const IDLE_PARK_MS = 6000;
  let idleTimer = 0;
  let parked = false; // our own suspend, with every tail already rung out
  let left = false; // the door is shut
  // False while the app is out of sight: a tap whose sound was still loading
  // when the player left must not start playing to nobody.
  function wakeContext() {
    if (document.hidden) return false;
    parked = false;
    if (left) {
      left = false;
      const at = Math.max(Tone.immediate(), doorReady);
      door.gain.setValueAtTime(0, at);
      door.gain.linearRampToValueAtTime(1, at + 0.005);
    }
    clearTimeout(idleTimer);
    idleTimer = 0;
    const raw = Tone.getContext().rawContext;
    // "anything not running", not === "suspended": iOS parks the context in
    // WebKit's non-standard "interrupted" after a call/Siri/screen lock, and
    // matching only "suspended" left every tap after an interruption playing
    // a lit transport over a stopped clock.
    if (inited && raw.state !== "running" && raw.state !== "closed") raw.resume();
    // Re-arm the park when this wake wasn't the start of playback: without
    // it, one pad audition while stopped left the whole graph burning CPU
    // until the next play/stop cycle. The timer's own !playing check makes
    // this a no-op when play() follows immediately.
    if (!playing) parkContextSoon();
    return true;
  }
  function parkContextSoon(ms = IDLE_PARK_MS) {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      const raw = Tone.getContext().rawContext;
      if (playing || raw.state !== "running") return;
      raw.suspend();
      parked = true;
    }, ms);
  }
  // Arm the park at boot, not just after gestures. The wake/stop paths assume
  // a fresh context sits suspended until the first tap — but on an installed
  // PWA with high media engagement Chrome auto-starts it at page load, and an
  // unarmed park left the whole graph burning audio CPU while the app just
  // sat there (caught by the builder reading aud× ~1.0x, idle after boot).
  parkContextSoon();
  // Coming back from an iOS interruption nothing re-runs by itself: the
  // context sits "interrupted", the transport still thinks it's playing.
  // Kick it awake the moment the app is visible again; when stopped, the
  // park owns the state and the next tap resumes through wakeContext.
  const resumeOnReturn = () => {
    if (document.visibilityState !== "visible") return;
    const raw = Tone.getContext().rawContext;
    if (inited && playing && raw.state !== "running" && raw.state !== "closed") raw.resume();
  };
  document.addEventListener("visibilitychange", resumeOnReturn);
  window.addEventListener("pageshow", resumeOnReturn);

  return {
    async init() {
      if (inited) return;
      inited = true;
      try {
        await Tone.start();
        if (Tone.getContext().state !== "running") await Tone.getContext().resume();
        // Prime the hardware audio pipeline with a near-silent impulse so the
        // first real notes aren't swallowed by the OS/browser ramp-up.
        const ctx = Tone.getContext().rawContext;
        const primer = ctx.createOscillator();
        const primerGain = ctx.createGain();
        primerGain.gain.value = 0.001;
        primer.connect(primerGain);
        primerGain.connect(ctx.destination);
        primer.start();
        await wait(150);
        primer.stop();
        primer.disconnect();
        primerGain.disconnect();
        // Samples preload at page build (loadSamples runs there); by first play
        // they're almost always in, so this awaits a settled promise, not a fetch.
        // The idle window has almost always built the verb by now; this is the
        // guarantee for the tap that beat it. Nothing has sounded yet either way.
        // A module load that never settles must not hold the first sound: past
        // 1.5 s the combs build instead.
        await Promise.race([roomLoaded, wait(1500)]);
        buildVerbNow();
        await loadSamples();
        clock.start(0);
      } catch (err) {
        // A failed unlock or a fetch dying mid-init must not brick the
        // session: clear the latch so the next tap retries from the top.
        inited = false;
        throw err;
      }
    },
    play() {
      if (!wakeContext()) return;
      transport.start(PLAY_START_LEAD_TIME);
      playing = true;
      playingCb(true);
    },
    stop() {
      // Pause and release at the immediate clock: transport.pause() and
      // Tone.now() both add the 0.25 s lookAhead, which made every pause land
      // a quarter second after the press — the opposite of "feels instant".
      const at = tapTime();
      transport.pause(at);
      playing = false;
      playingCb(false);
      live.ridden = null; // stopped taps play the pad's own point, not the last ride's
      // Immediately silence all voices so pause feels instant
      for (const t of MELODIC_TRACKS) {
        for (const layer of live.layers[t]) {
          try { layer.releaseAll(at); } catch {}
        }
      }
      try { live.halo?.triggerRelease(at); } catch {}
      try { live.sub.triggerRelease(at); } catch {}
      dropHits(live, at);
      liveVoice.prev = null;
      liveVoice.prevAll = null;
      parkContextSoon();
      visualQueue.length = 0;
      for (const track of TRACK_KEYS) queuedTracks[track] = -1; // clear queues on stop
      handoff = false;
      queueEpoch += 1;
      scheduleVisual(() => visualCb({ type: "queue", activeScenes: activeScenes(), queuedTracks: getQueuedTracks(), queueEpoch }));
    },
    // The app was left: another app, a locked phone, a closed tab (D40). Stop
    // alone is not enough here. The phone may freeze the page and its audio
    // clock a moment later, with the pad's release and two seconds of room
    // still inside, and they would come out on the next tap, hours on. So the
    // output fades shut, everything behind it is thrown away, and the context
    // goes to sleep. All of it is written on the audio clock, so it is right
    // even when the page never gets to run another line.
    leave() {
      dropTake?.();
      if (playing) this.stop();
      if (!inited || parked || left) return;
      left = true;
      const at = tapTime();
      const shut = at + 0.05;
      door.gain.rampTo(0, 0.05, at);
      for (const t of MELODIC_TRACKS) for (const layer of live.layers[t]) layer.cut(shut);
      live.halo?.cut(shut);
      live.sub.cut(shut);
      dropHits(live, shut, true);
      // 30 ms more for what is inside the short lines (the compressors' 6 ms,
      // the room's 20 ms of pre-delay), then the two long ones are emptied.
      doorReady = shut + 0.03;
      live.echo.empty(doorReady);
      live.emptyRoom?.(doorReady);
      parkContextSoon(250);
    },
    // The voice scoreboard across all twelve layers: voices that exist right
    // now (sounding or scheduled), how many of those are sounding, and the
    // caps. There is no idle column to speak of any more — a native voice
    // exists only while it can make sound (D31) — so `idle` stays for the
    // harnesses that read it and is zero by construction.
    voiceStats() {
      const now = Tone.getContext().rawContext.currentTime;
      const stats = { pools: 0, voices: 0, active: 0, idle: 0, caps: 0 };
      for (const t of MELODIC_TRACKS) {
        for (const layer of live.layers[t]) {
          stats.pools += 1;
          stats.caps += layer.cap;
          for (const v of layer.voices) {
            if (v.end <= now) continue;
            stats.voices += 1;
            if (v.t0 <= now) stats.active += 1;
          }
        }
      }
      return stats;
    },
    get playing() {
      return playing;
    },
    launchScene(index) {
      this.launch(Object.fromEntries(TRACK_KEYS.map((track) => [track, index])), index);
    },
    launchClip(index, track) {
      this.launch({ [track]: index }, index);
    },
    // Clips by track. Stopped, they start at once and alone; playing, they wait
    // for the bar line (takeLaunches) and the other tracks carry on.
    launch(scenes, index) {
      focusIndex = index;
      if (!playing) {
        curScene = index;
        startClips(Object.fromEntries(TRACK_KEYS.map((track) => [track, scenes[track] ?? -1])));
        this.play();
        return;
      }
      if (mode === "arrangement") handoff = true;
      if (TRACK_KEYS.every((track) => track in scenes)) curScene = index;
      Object.assign(queuedTracks, scenes);
      queueEpoch += 1;
      scheduleVisual(() => visualCb({ type: "queue", activeScenes: activeScenes(), queuedTracks: getQueuedTracks(), queueEpoch }));
    },
    // Play after a stop: the clips you had, from their top, a mix of scenes
    // included, and a one-shot that had already finished along with them.
    playAgain() {
      const had = Object.fromEntries(TRACK_KEYS.map((track) => [track, trackOn(track) || trackState[track].done ? trackState[track].scene : -1]));
      const any = TRACK_KEYS.some((track) => song.scenes[had[track]]);
      if (any) this.launch(had, curScene);
      else this.launchScene(song.scenes[curScene] ? curScene : 0);
    },
    // The song's scenes changed under the transport: a scene moved, was deleted
    // or undone (`to`: old index -> new, -1 for gone), or a whole new song took
    // over (`restart`: its first scene, from bar one). Every track ends up on a
    // scene that exists, so the clock never runs over nothing.
    scenesChanged({ to = (i) => i, restart = false } = {}) {
      for (const track of TRACK_KEYS) {
        if (restart) {
          resetTrack(track, 0);
          queuedTracks[track] = -1;
          continue;
        }
        trackState[track].scene = sceneAfter(song, trackState[track].scene, to);
        queuedTracks[track] = queueAfter(song, queuedTracks[track], to);
      }
      curScene = restart ? 0 : sceneAfter(song, curScene, to);
      focusIndex = curScene;
      if (restart) {
        arrStep = 0;
        barStep = 0;
        handoff = false;
      }
      queueEpoch += 1;
      if (playing && mode === "scene") {
        scheduleVisual(() => visualCb({ type: "queue", activeScenes: activeScenes(), queuedTracks: getQueuedTracks(), queueEpoch }));
      }
    },
    playArrangement(fromBar = 0) {
      mode = "arrangement";
      handoff = false;
      arrStep = Math.max(0, fromBar) * 16;
      if (!playing) this.play();
    },
    setArrangePos(bar) {
      arrStep = Math.max(0, bar) * 16;
    },
    enterArrangement() {
      mode = "arrangement";
    },
    get mode() {
      return mode;
    },
    setTempo(bpm) {
      // refreshAll re-pushes the tempo on every undo/key-change/roll; a
      // same-value set would still append a permanent tick event.
      if (Math.abs(transport.bpm.value - bpm) < 0.001) return;
      // A direct set, not rampTo(0.1): rampTo goes through setTargetAtTime,
      // which TickParam approximates as ~60 linear-ramp events per call —
      // Tone-side AND native — and the transport's tick timeline keeps its
      // events FOREVER (Timeline(Infinity), by design: tick math integrates
      // history). Measured: one BPM drag deposited ~48 permanent events and
      // every dice roll 4 more, growth that never gets collected. A drag
      // moves 1-2 BPM per pointermove, so stepping is inaudible; the direct
      // set writes one event per change.
      transport.bpm.value = bpm;
      syncEcho(bpm);
      // Tempo-synced colors (trem/wob) chase the new grid.
      for (const t of TRACK_KEYS) updateColorNode(live, t, patches[t], tapTime());
    },
    setSwing() {
      // Global groove lives on song.swing and is read live per trigger.
    },
    preview(ci, oct = 0) {
      if (wakeContext()) preview(ci, oct);
    },
    previewPcs(pcs, oct = 0) {
      if (wakeContext()) previewPcs(pcs, oct);
    },
    previewHit(v) {
      if (wakeContext()) hitDrum(v, tapTime());
    },
    previewNote(track, midi) {
      if (wakeContext()) playNoteStack(track, [{ midi, len: 1, vel: 0.9 }], tapTime());
    },
    // --- mixer. channelState is the only copy; `mix` is how the UI reads it
    // back, the same shape `patch` already has for devices. ---
    mix(track) {
      return channelState[track] ? { ...channelState[track] } : null;
    },
    // Effective audibility, solo included — the question the grid, the strip
    // and the session-record mute lane all actually want to ask.
    trackMuted: (track) => trackMutedNow(track),
    anySolo: () => anySoloOn(),
    // The merge behind every bulk write: a vibe's wet roll, a project load,
    // an undo. Absent keys are left alone, so a sends-only roll is a
    // sends-only write and the player's faders survive it.
    setMix: (track, partial) => mergeMix(track, partial),
    resetMix: (track, { sendsOnly = false } = {}) =>
      mergeMix(track, sendsOnly ? { verb: MIX_DEFAULTS.verb, echo: MIX_DEFAULTS.echo } : { ...MIX_DEFAULTS }),
    setVol(track, db) {
      applyVol(track, db);
    },
    setPan(track, p) {
      applyPan(track, p);
    },
    setSend(track, db) {
      applySendOf(track, "verb", db);
    },
    setEcho(track, db) {
      applySendOf(track, "echo", db);
    },
    setMute(track, on) {
      if (!channelState[track]) return;
      channelState[track].mute = !!on;
      applyTrackGates();
    },
    setSolo(track, on) {
      if (!channelState[track]) return;
      channelState[track].solo = !!on;
      applyTrackGates();
    },
    // RMS + instantaneous peak in dB from one waveform read.
    meterLevels(track) {
      const m = track === "master" ? live.masterMeter : live.meters[track];
      const buf = m.getValue();
      let peak = 0;
      let sum = 0;
      for (let i = 0; i < buf.length; i++) {
        const a = Math.abs(buf[i]);
        if (a > peak) peak = a;
        sum += buf[i] * buf[i];
      }
      return { peak: Tone.gainToDb(peak), rms: Tone.gainToDb(Math.sqrt(sum / buf.length)) };
    },
    // --- the master bus, editable like a track device ---
    master() {
      return { ...masterState };
    },
    setMaster(partial) {
      masterState = normalizeMaster({ ...masterState, ...partial });
      applyMasterTo(live, masterState, { ramp: true, at: tapTime() });
      return { ...masterState };
    },
    // --- devices: patches ---
    patch(track) {
      return { ...patches[track] };
    },
    setPatch(track, partial) {
      const prevColor = patches[track].color;
      patches[track] = normalizePatch(track, { ...patches[track], ...partial });
      if (motionArmed[track] && partial) {
        for (const p of MOTION_PARAMS) if (p in partial) motionDirty[track].add(p);
      }
      if (patches[track].color !== prevColor) {
        // Splicing a different insert mid-stream clicks; duck the junction for
        // the swap. ~45 ms of dip on a deliberate sound-design tap is free.
        const junction = live.colorIn[track].gain;
        junction.rampTo(0, 0.012, tapTime());
        setTimeout(() => {
          applyPatchTo(live, track, patches[track], { ramp: true, at: tapTime() });
          // The rewire reconnected the junction — keep the park flag honest
          // or the sweep would never re-park (and wake would double-connect).
          trackParked[track] = false;
          junction.rampTo(1, 0.03, tapTime());
        }, 18);
      } else {
        // at tapTime, not the ramp default of now(): a finger on the XY pad
        // must not trail the gesture by the lookAhead.
        applyPatchTo(live, track, patches[track], { ramp: true, at: tapTime() });
      }
      return { ...patches[track] };
    },
    // Corner-name compatibility: the dropdowns, project files from v1, and the
    // register rules all speak preset names. A name is just a corner of the pad.
    // For drums the name also picks the bank (kit names are unique across both).
    kit() {
      const names = drumCornerNames(patches.drums);
      const w = cornerWeights(patches.drums);
      return names[w.indexOf(Math.max(...w))];
    },
    setKit(name) {
      const bank = SAMPLE_KIT_NAMES.includes(name) ? "sample" : "synth";
      const list = bank === "sample" ? SAMPLE_KIT_NAMES : KIT_NAMES;
      const i = Math.max(0, list.indexOf(name));
      this.setPatch("drums", { bank, x: i % 2, y: Math.floor(i / 2) });
    },
    samplesReady: () => samplesReady,
    setMetersActive,
    setSyncNudge(ms) {
      syncNudge = Math.max(-0.25, Math.min(0.25, (Number(ms) || 0) / 1000));
    },
    visualLatency,
    // The audio-clock position being HEARD right now (context time minus the
    // output/acoustic latency, plus a half-frame of anticipation). The pie pump
    // samples this every frame so the pie sits where the sound is.
    heardNow: () => Tone.getContext().rawContext.currentTime - visualLatency() + 0.008,
    // --- motion capture ---
    armMotion(track, on) {
      motionArmed[track] = !!on;
      if (on) motionDirty[track] = new Set();
    },
    motionArmed: (track) => motionArmed[track],
    disarmMotion() {
      for (const t of TRACK_KEYS) motionArmed[t] = false;
    },
    // Which room the live graph built: "worklet" (D35), "combs" (an engine
    // without AudioWorklet), or null before the first idle window or play.
    roomKind: () => live.roomKind || null,
    // The track whose Sound sheet is open (null when none): its notes strike
    // every corner, so the pad morphs a chord that is already sounding.
    setMorphLive(track) {
      live.morphLive = MELODIC_TRACKS.includes(track) ? track : null;
    },
    // --- the chop deck ---
    async loadChopSample(arrayBuffer, name, mode = "auto") {
      wakeContext();
      return decodeChop(arrayBuffer, name, mode);
    },
    chopInfo: () => (chopKit ? { name: chopKit.name, count: chopKit.slices.length, mode: chopKit.mode } : null),
    setChopMode(mode) {
      if (!chopKit) return;
      chopKit.mode = mode === "grid" ? "grid" : "auto";
      chopKit.slices = sliceChops(chopKit.buffer, chopKit.mode);
      // A mode flip stores one tiny row — repacking megabytes of audio to
      // record a string was a main-thread hitch for nothing.
      idbPut("chopmeta", { mode: chopKit.mode });
    },
    userSampleName: (voice) => userSamples[voice]?.name || null,
    async loadUserSample(voice, arrayBuffer, name) {
      const audioBuf = await Tone.getContext().rawContext.decodeAudioData(arrayBuffer);
      userSamples[voice] = { buffer: new Tone.ToneAudioBuffer(conditionOneShot(voice, audioBuf)), name };
      idbPut("drum:" + voice, { name, ...packBuffer(userSamples[voice].buffer.get()) });
      return name;
    },
    // Beatbox capture: record the mic straight into a voice slot. Raw-ish
    // constraints — AGC and noise suppression would eat the transient that
    // IS the drum. Returns { done, stop() }; both resolve the sample name.
    async beginMicCapture(voice, { maxMs = 2500 } = {}) {
      // The playback session that lets the app sound past the iPhone's silent
      // switch also refuses it a microphone, so ask for both while recording
      // and hand it back after.
      const session = (type) => {
        try {
          if (navigator.audioSession) navigator.audioSession.type = type;
        } catch {}
      };
      session("play-and-record");
      let stream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
        });
      } catch (err) {
        session("playback");
        throw err;
      }
      const rec = new MediaRecorder(stream);
      const chunks = [];
      rec.ondataavailable = (e) => chunks.push(e.data);
      let dropped = false;
      const done = new Promise((resolve, reject) => {
        rec.onerror = (e) => reject(e.error || new Error("recorder failed"));
        rec.onstop = async () => {
          try {
            stream.getTracks().forEach((t) => t.stop());
            session("playback");
            dropTake = null;
            if (dropped) throw new Error("dropped");
            const raw = await new Blob(chunks).arrayBuffer();
            const audioBuf = await Tone.getContext().rawContext.decodeAudioData(raw);
            const name = `mic ${voice}`;
            userSamples[voice] = { buffer: new Tone.ToneAudioBuffer(conditionOneShot(voice, audioBuf)), name };
            idbPut("drum:" + voice, { name, ...packBuffer(userSamples[voice].buffer.get()) });
            resolve(name);
          } catch (err) {
            reject(err);
          }
        };
      });
      rec.start();
      const timer = setTimeout(() => rec.state !== "inactive" && rec.stop(), maxMs);
      // Leaving the app closes the mic and keeps nothing.
      dropTake = () => {
        dropped = true;
        clearTimeout(timer);
        if (rec.state !== "inactive") rec.stop();
      };
      return {
        done,
        stop() {
          clearTimeout(timer);
          if (rec.state !== "inactive") rec.stop();
          return done;
        },
      };
    },
    harmonyPreset: () => dominantCorner("harmony", patches.harmony),
    setHarmonyPreset(name) {
      this.setPatch("harmony", cornerXY("harmony", name));
    },
    bassPreset: () => dominantCorner("bass", patches.bass),
    setBassPreset(name) {
      this.setPatch("bass", cornerXY("bass", name));
    },
    melodyPreset: () => dominantCorner("melody", patches.melody),
    setMelodyPreset(name) {
      this.setPatch("melody", cornerXY("melody", name));
    },
    onVisual(cb) {
      visualCb = cb;
    },
    onPlaying(cb) {
      playingCb = cb;
    },
    // Everything a render reads, copied at the tap. A render takes seconds and
    // the app stays playable while it runs, so without this an edit, a fader or
    // a dice roll in the middle landed in the file, and four stems could come
    // from four different songs. Pass one copy to every pass of an export.
    renderSource() {
      return {
        song: structuredClone(song),
        patches: structuredClone(patches),
        master: { ...masterState },
        desk: structuredClone(channelState),
      };
    },
    // --- offline WAV render: the same buildGraph as live, driven linearly ---
    // Render through the real graph. Default: the whole arrangement, one pass,
    // with a tail. opts.loop = {start, len} instead renders a SEAMLESS loop of
    // the region — two cycles back to back, keeping the second, so the first
    // pass's reverb/echo/release tail bleeds into the second's downbeat and the
    // file wraps into itself with no click when a looper repeats it.
    // opts.from is a renderSource() copy; opts.bars overrides the length the
    // arrangement implies; opts.onProgress hears 0..1.
    async renderOffline(soloTrack, opts = {}) {
      const { song, patches, master, desk } = opts.from || this.renderSource();
      const barSec = 240 / song.tempo;
      const runPass = (dur, stopStep, barOf) => {
        const patchesCopy = structuredClone(patches);
        return offlineRender(({ transport: offTr }) => {
          offTr.bpm.value = song.tempo;
          // Which returns does this pass need? Only sends on AUDIBLE tracks
          // count — a muted stem's send carries silence, and an export-grade
          // return that isn't built costs nothing (see buildGraph).
          // Same mute rule the live gates use (trackMutedNow), plus the one
          // thing only an export has: a stems pass mutes everything but its
          // own track, whatever the desk says.
          const stemMuted = (k) => (soloTrack ? k !== soloTrack : mutedOnDesk(desk, k));
          const audible = (k) => !stemMuted(k);
          // A return is needed when a static send is open OR a recorded ride
          // opens one mid-song — without the scan a ride would render dry.
          const rides = (kind) =>
            song.scenes.some((sc) =>
              TRACK_KEYS.some((k) => audible(k) && sc.motion?.[k]?.[kind]?.some((v) => sendGain(laneToDb(v)) > 0))
            );
          // One chain, both worlds (D20): live and export build the same
          // graph, so opts.graph survives only as an ignored probe flag.
          const g = buildGraph({
            meters: false,
            withVerb: TRACK_KEYS.some((k) => audible(k) && sendGain(desk[k].verb) > 0) || rides("verb"),
            withEcho: TRACK_KEYS.some((k) => audible(k) && sendGain(desk[k].echo) > 0) || rides("echo"),
          });
          for (const t of TRACK_KEYS) applyPatchTo(g, t, patchesCopy[t]);
          // A sample-bank render leaves the synth kit out of the graph; a hit
          // that falls through to it (a missing buffer) reconnects it.
          if (patchesCopy.drums.bank === "sample" && samplesReady) setSynthKit(g, false);
          applyMasterTo(g, master); // the export hears the same bus moves
          for (const k of TRACK_KEYS) {
            const st = desk[k];
            const muted = stemMuted(k);
            g.channels[k].set({ volume: muted ? -Infinity : st.vol, pan: st.pan, mute: muted });
            g.verbSends[k].gain.value = sendGain(st.verb);
            g.echoSends[k].gain.value = sendGain(st.echo);
            // A muted track still gets scheduled (the kick keeps the duck
            // pumping on stems) but its source side never joins the graph —
            // a stems pass renders one track's DSP, not four.
            if (muted) g.trackOut[k].disconnect(g.colorDest[k]);
          }
          // (Return parking is decided at construction now — see withVerb/
          // withEcho above: a return this pass doesn't need was never built.)
          // Send rides restore to the mixer state this render captured; no
          // wakeSend — offline returns are built or skipped, never parked.
          const sendsCopy = Object.fromEntries(
            TRACK_KEYS.map((k) => [k, { verb: desk[k].verb, echo: desk[k].echo }])
          );
          const vstate = { prev: null, sends: (t) => sendsCopy[t] };
          let step = 0;
          new Tone.Loop((time) => {
            if (step >= stopStep) return;
            walkSixteenth = 15 / song.tempo;
            try {
              playArrangementStepOn(g, patchesCopy, vstate, song, barOf(step), step % 16, time);
            } finally {
              walkSixteenth = null;
            }
            step += 1;
          }, "16n").start(0);
          offTr.start(0);
        }, dur, 2, undefined, opts.onProgress);
      };

      const loop = opts.loop && opts.loop.len >= 1 ? opts.loop : null;
      if (loop) {
        const ls = Math.max(0, Math.floor(loop.start));
        const ll = Math.max(1, Math.floor(loop.len));
        const cycleSec = ll * barSec;
        // Two cycles plus a tail to discard; keep the second cycle only.
        const buf = await runPass(2 * cycleSec + Math.min(2, cycleSec), 2 * ll * 16, (s) => ls + (Math.floor(s / 16) % ll));
        return sliceBuffer(buf, cycleSec, 2 * cycleSec);
      }

      const totalBars = opts.bars || arrangeLength(song);
      return runPass(totalBars * barSec + 2, totalBars * 16, (s) => Math.floor(s / 16));
    },
  };
}
