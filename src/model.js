// Music + song model. No rendering, no audio — just the data and the theory.

// Seven diatonic triads of C major, colored by FUNCTION family (tonic greens /
// subdominant blues / dominant ambers), lightness varied so each stays distinct.
// pcs[0] is always the root pitch class.
// Seven-note scales. The seven diatonic triads are derived from the current
// key + scale, so the whole app is "scale aware" (Ableton Live 12 style).
export const SCALES = {
  major: [0, 2, 4, 5, 7, 9, 11],
  minor: [0, 2, 3, 5, 7, 8, 10],
  dorian: [0, 2, 3, 5, 7, 9, 10],
  phrygian: [0, 1, 3, 5, 7, 8, 10],
  lydian: [0, 2, 4, 6, 7, 9, 11],
  mixolydian: [0, 2, 4, 5, 7, 9, 10],
};
export const SCALE_NAMES = Object.keys(SCALES);
const ROMAN = ["I", "II", "III", "IV", "V", "VI", "VII"];
const DEGREE_HUE = [150, 224, 138, 204, 36, 166, 8];
const PC_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
export const pcName = (pc) => PC_NAMES[((pc % 12) + 12) % 12];

// --- The circle of fifths: station geometry and key signatures ---
// Stations are fixed forever: station 0 is C at twelve o'clock, +1 is a fifth
// clockwise. Multiplying by 7 maps pc -> station, and because 7·7 ≡ 1 (mod
// 12), the SAME multiplication maps station -> pc. One function, two names.
export const stationOfPc = (pc) => ((((pc % 12) + 12) % 12) * 7) % 12;
export const pcOfStation = stationOfPc;

// Fixed station names, poster convention: the sharp side spells sharp, the
// flat side flat, the seam at station 6 answers to both. Lowercase minors —
// case is quality, the same convention the roman numerals already teach.
export const STATION_MAJOR = ["C", "G", "D", "A", "E", "B", "F♯", "D♭", "A♭", "E♭", "B♭", "F"];
export const STATION_MINOR = ["a", "e", "b", "f♯", "c♯", "g♯", "d♯", "b♭", "f", "c", "g", "d"];
// The order accidentals arrive as you walk the circle — not a mnemonic, the
// circle itself read from F (sharps) and from B (flats).
export const SHARP_ORDER = ["F♯", "C♯", "G♯", "D♯", "A♯", "E♯"];
export const FLAT_ORDER = ["B♭", "E♭", "A♭", "D♭", "G♭", "C♭"];

// Every 7-note mode is a rotation of major, so its pitch content IS some
// major key's content. The offset from a mode's tonic up to that relative
// major is derived from SCALES itself rather than tabled — one source.
const REL_MAJOR_OFFSET = Object.fromEntries(
  Object.entries(SCALES).map(([name, iv]) => [
    name,
    iv.find((x) => {
      const rot = iv.map((v) => (v - x + 12) % 12).sort((a, b) => a - b);
      return rot.every((v, i) => v === SCALES.major[i]);
    }) ?? 0,
  ])
);
export const relMajorOffset = (scaleName) => REL_MAJOR_OFFSET[scaleName] ?? 0;
export const relMajorPc = (pc, scaleName) => ((((pc % 12) + 12) % 12) + relMajorOffset(scaleName)) % 12;

// Signature as a signed count: positive sharps, negative flats, +6 for the
// F♯/G♭ seam by convention. A key's signature is just its station.
export function keySignature(pc, scaleName) {
  const s = stationOfPc(relMajorPc(pc, scaleName));
  return s <= 6 ? s : s - 12;
}

// The key's honest name: spell by which side of the circle its signature
// lives on (E♭ dorian, not D♯ dorian). pcName stays the chromatic namer for
// debug; every UI name flows through the spelled paths below.
const SHARP_PC = ["C", "C♯", "D", "D♯", "E", "F", "F♯", "G", "G♯", "A", "A♯", "B"];
const FLAT_PC = ["C", "D♭", "D", "E♭", "E", "F", "G♭", "G", "A♭", "A", "B♭", "B"];
export function keyDisplayName(pc, scaleName) {
  const i = ((pc % 12) + 12) % 12;
  return keySignature(pc, scaleName) < 0 ? FLAT_PC[i] : SHARP_PC[i];
}

// What is this chord to me, from where I stand? Interval up from home tonic
// to the chord root, as a roman numeral — lowercase when the chord is minor.
const INTERVAL_ROMAN = ["I", "♭II", "II", "♭III", "III", "IV", "♭V", "V", "♭VI", "VI", "♭VII", "VII"];
export function romanFromHome(homePc, pc, minor = false) {
  const r = INTERVAL_ROMAN[(((pc - homePc) % 12) + 12) % 12];
  return minor ? r.toLowerCase() : r;
}

// Semitones from degree d's root up to the scale tone `steps` scale-steps
// above it — the diatonic extension interval (7th = 6 steps, 9th = 8), which
// is what makes one "7" pad come out maj7 on I and dominant on V.
export function degreeStepSemis(d, steps) {
  const sc = SCALES[curScale];
  const t = d + steps;
  return sc[t % 7] + 12 * Math.floor(t / 7) - sc[d % 7];
}

// How many pitch classes two chords share — the trail's line weight.
export function sharedPcCount(a, b) {
  const s = new Set(a.map((p) => ((p % 12) + 12) % 12));
  return b.reduce((n, p) => n + (s.has(((p % 12) + 12) % 12) ? 1 : 0), 0);
}

// --- Spelling: every scale degree gets its own letter ---
// A key signature is a promise about letters: seven degrees, seven letters,
// in order from the tonic's. F♯ major runs F♯ G♯ A♯ B C♯ D♯ E♯ — the seventh
// degree is E♯, not F, because F is already taken. Degree spelling is letter
// arithmetic: the d-th degree's letter is d letters past the tonic's, and the
// accidental is whatever closes the gap to the actual pitch class. SPELLED is
// rebuilt with CHORDS on every key/scale change.
const LETTERS = ["C", "D", "E", "F", "G", "A", "B"];
const NATURAL_PC = [0, 2, 4, 5, 7, 9, 11];
const accGlyphs = (n) => (n > 0 ? "♯".repeat(n) : "♭".repeat(-n));
let SPELLED = []; // per degree: { letter, acc, pc, name }

function rebuildSpelling() {
  const tonicLetter = LETTERS.indexOf(keyDisplayName(curKey, curScale)[0]);
  SPELLED = SCALES[curScale].map((off, d) => {
    const li = (tonicLetter + d) % 7;
    const pc = (curKey + off) % 12;
    const acc = ((pc - NATURAL_PC[li]) % 12 + 18) % 12 - 6;
    return { letter: li, acc, pc, name: LETTERS[li] + accGlyphs(acc) };
  });
}

// The honest name of a pitch class here: its degree spelling when it is in
// the scale, the signature side's spelling when it is a visitor.
export function spellScalePc(pc) {
  const p = ((pc % 12) + 12) % 12;
  const deg = SPELLED.find((s) => s.pc === p);
  if (deg) return deg.name;
  return keySignature(curKey, curScale) < 0 ? FLAT_PC[p] : SHARP_PC[p];
}
// The staff needs the letter and accidental, not just the string.
export function spelledDegree(d) {
  return SPELLED[((d % 7) + 7) % 7];
}
export const scaleDegreeOfPc = (pc) => SPELLED.findIndex((s) => s.pc === (((pc % 12) + 12) % 12));

// A single pitch spelled for a staff: in-scale notes wear their degree
// letter, visitors the signature side's. `step` is the diatonic staff index
// (letter plus its octave run), the unit the staves draw in — E♯4 shares
// E4's step because the letter owns the line.
export function spellPitch(midi) {
  const p = ((midi % 12) + 12) % 12;
  const deg = SPELLED.find((s) => s.pc === p);
  let letter;
  let acc;
  if (deg) {
    letter = deg.letter;
    acc = deg.acc;
  } else {
    const name = keySignature(curKey, curScale) < 0 ? FLAT_PC[p] : SHARP_PC[p];
    letter = LETTERS.indexOf(name[0]);
    acc = name.length > 1 ? (name[1] === "♯" ? 1 : -1) : 0;
  }
  return { letter, acc, step: Math.floor((midi - acc) / 12) * 7 + letter };
}

// A triad's tones spelled for engraving: thirds stack in letters, so the
// third is two letters up from the root and the fifth four, with whatever
// accidental closes each gap. The root's letter comes from harmonyChord's
// own name, which already spells diatonic roots by degree and borrowed
// roots by function — so C♯dim engraves C♯ E G and the ♭VI of C engraves
// A♭ C E♭, never G♯ B♯ D♯.
export function spellChordTones(entry) {
  const ch = harmonyChord(entry);
  const li0 = LETTERS.indexOf(ch.name[0]);
  // The interval decides the letter distance — a 7th is six letters up, a
  // 9th one, a 4th three — so sus tones and extensions engrave on their own
  // lines. The triad's tritone fifth stays a diminished fifth (four letters).
  const LETTER_OF_SEMIS = [0, 1, 1, 2, 2, 3, 3, 4, 5, 5, 6, 6];
  return ch.pcs.map((pc, i) => {
    const semis = (((pc - ch.pcs[0]) % 12) + 12) % 12;
    let off = i === 0 ? 0 : LETTER_OF_SEMIS[semis];
    if (i === 2 && semis === 6) off = 4;
    const letter = (li0 + off) % 7;
    const acc = ((pc - NATURAL_PC[letter]) % 12 + 18) % 12 - 6;
    return { letter, acc, pc };
  });
}
// What the key signature already promises for a letter: +1 inside the first
// n sharps, −1 inside the first n flats, 0 otherwise. An accidental prints
// only when a tone breaks the promise — including the natural that cancels.
const SIG_SHARP_LETTERS = [3, 0, 4, 1, 5, 2, 6]; // F C G D A E B as letter indices
const SIG_FLAT_LETTERS = [6, 2, 5, 1, 4, 0, 3]; // B E A D G C F
export function signatureAccFor(letterIdx, sig) {
  if (sig > 0) return SIG_SHARP_LETTERS.slice(0, sig).includes(letterIdx) ? 1 : 0;
  if (sig < 0) return SIG_FLAT_LETTERS.slice(0, -sig).includes(letterIdx) ? -1 : 0;
  return 0;
}

let curKey = 0;
let curScale = "major";
export let CHORDS = []; // live binding; importers see rebuilds

function rebuildChords() {
  rebuildSpelling(); // chord names ride the degree letters
  const sc = SCALES[curScale];
  CHORDS = [];
  for (let d = 0; d < 7; d++) {
    const semis = [d, d + 2, d + 4].map((i) => sc[i % 7] + 12 * Math.floor(i / 7));
    const pcs = semis.map((s) => (((curKey + s) % 12) + 12) % 12);
    const third = semis[1] - semis[0];
    const fifth = semis[2] - semis[0];
    const rn = ROMAN[d];
    let roman;
    let suffix;
    if (third === 4 && fifth === 7) { roman = rn; suffix = ""; }
    else if (third === 3 && fifth === 7) { roman = rn.toLowerCase(); suffix = "m"; }
    else if (third === 3 && fifth === 6) { roman = rn.toLowerCase() + "°"; suffix = "dim"; }
    else if (third === 4 && fifth === 8) { roman = rn + "+"; suffix = "aug"; }
    else { roman = rn.toLowerCase(); suffix = ""; }
    CHORDS.push({ roman, name: SPELLED[d].name + suffix, pcs, degree: d, hue: DEGREE_HUE[d], sat: 56, light: 56 });
  }
}
export function setScaleContext(key, scaleName) {
  curKey = ((key % 12) + 12) % 12;
  if (SCALES[scaleName]) curScale = scaleName;
  rebuildChords();
}
setScaleContext(0, "major");

// hsl -> 0xRRGGBB for CSS hex conversion.
export function hslInt(h, s, l) {
  s /= 100;
  l /= 100;
  const k = (n) => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  const to = (x) => Math.round(255 * x);
  return (to(f(0)) << 16) | (to(f(8)) << 8) | to(f(4));
}

export const chordColor = (ci, dl = 0) =>
  hslInt(CHORDS[ci].hue, CHORDS[ci].sat, Math.max(0, Math.min(100, CHORDS[ci].light + dl)));

// --- Harmony entries: a slot holds a scale degree OR a borrowed chord ---
// scene.harmony spoke only degree indices for its whole life, which is what
// made the palette can't-make-it-wrong — and what made a borrowed chord
// unstorable. An entry is now `0..6` (diatonic, follows the key for free) or
// `{ pcs: [root, third, fifth] }` (chromatic — the circle writes those). The
// key-change path transposes borrowed pcs alongside bass and melody, so a
// ♭VI stays a ♭VI when the song travels. harmonyChord() resolves either
// shape into the same CHORDS-shaped object, so playback, minis, and editors
// never care which kind they hold. Borrowed chords wear one off-palette
// violet: not from here, visibly.
const BORROWED = { hue: 285, sat: 24, light: 60 };
export function normalizeHarmonyEntry(e) {
  if (typeof e === "number" && Number.isFinite(e)) return Math.max(0, Math.min(6, Math.round(e)));
  // Three pcs are a triad; stacked thirds beyond run 7-9-11-13, seven tones
  // at the full 13th. `inv` picks the bass tone (a slash chord) from the
  // first four — third inversion is as far as the notation goes.
  const pcs = Array.isArray(e?.pcs) ? e.pcs.slice(0, 7).map((p) => ((Math.round(Number(p) || 0) % 12) + 12) % 12) : null;
  if (!pcs || pcs.length < 3) return 0;
  const out = { pcs };
  const inv = Math.round(Number(e.inv) || 0);
  if (inv > 0) out.inv = Math.min(inv, Math.min(3, pcs.length - 1));
  return out;
}
export const normalizeHarmony = (arr) => (Array.isArray(arr) && arr.length ? arr.map(normalizeHarmonyEntry) : [0, 0, 0, 0]);
export const harmonyEntryEquals = (a, b) =>
  typeof a === "number" || typeof b === "number"
    ? a === b
    : !!a?.pcs && !!b?.pcs && a.pcs.join() === b.pcs.join() && (a.inv || 0) === (b.inv || 0);

export function harmonyChord(entry) {
  if (typeof entry === "number") return CHORDS[Math.max(0, Math.min(6, entry | 0))];
  const pcs = entry?.pcs;
  if (!pcs?.length) return CHORDS[0];
  const rel = (v) => (((v - pcs[0]) % 12) + 12) % 12;
  const t = rel(pcs[1]);
  const f = rel(pcs[2]);
  const sus = t === 5 ? "sus4" : t <= 2 ? "sus2" : "";
  const dim = !sus && t === 3 && f === 6;
  const minor = !sus && t === 3 && !dim;
  // Stacked thirds name by their ceiling — a 9 chord CONTAINS the 7th, so
  // five tones say 9, six say 11, seven say 13; the 7th's quality picks the
  // family (maj9 vs 9 vs m9), and a lone stacked 2nd stays add9.
  let ext = "";
  if (pcs.length > 3) {
    const seventh = rel(pcs[3]);
    if (pcs.length === 4 && seventh <= 2) ext = "add9";
    else {
      const N = ["7", "9", "11", "13"][Math.min(3, pcs.length - 4)];
      if (dim) ext = (seventh === 9 ? "°" : "ø") + N;
      else if (seventh === 11) ext = "maj" + N;
      else ext = N;
      // Alterations, named off the actual intervals: the diatonic iii11 in
      // major carries a ♭9 and should say so; lydian's IV names its ♯11.
      if (pcs.length > 4) {
        const nine = rel(pcs[4]);
        if (nine === 1) ext += "♭9";
        else if (nine === 3) ext += "♯9";
      }
      if (pcs.length > 5 && rel(pcs[5]) === 6) ext += "♯11";
      if (pcs.length > 6 && rel(pcs[6]) === 8) ext += "♭13";
    }
  }
  const halfDim = ext.startsWith("ø") || ext.startsWith("°"); // ° moves into the suffix
  const inv = Math.min(entry.inv || 0, pcs.length - 1);
  const bass = pcs[inv];
  // The slash spells in the chord's own letters: C/E, A♭/C, G7/B.
  const slash = inv > 0 ? "/" + (() => {
    const li0 = LETTERS.indexOf((roman0(pcs, minor, dim) || "").includes("♭") ? FLAT_PC[pcs[0]][0] : spellScalePc(pcs[0])[0]);
    const off = [0, 2, 4, 6][inv];
    const letter = (li0 + off) % 7;
    const acc = ((bass - NATURAL_PC[letter]) % 12 + 18) % 12 - 6;
    return LETTERS[letter] + accGlyphs(acc);
  })() : "";
  // A diatonic triad under the stack keeps its degree's roman and function
  // color; only true visitors wear the violet.
  const d = sus ? -1 : CHORDS.findIndex((c) => c.pcs.join() === pcs.slice(0, 3).join());
  if (d >= 0) {
    const base = CHORDS[d];
    return {
      ...base,
      pcs,
      bass,
      roman: (halfDim ? base.roman.replace("°", "") : base.roman) + ext,
      name: (halfDim ? base.name.replace(/dim$/, "") : base.name) + ext + slash,
    };
  }
  const roman = romanFromHome(curKey, pcs[0], minor || dim) + (dim && !halfDim ? "°" : "") + (sus || ext);
  // A borrowed chord spells by its FUNCTION: the ♭VI of C is A♭, never G♯,
  // whatever side the home signature sits on.
  const root = roman.includes("♭") ? FLAT_PC[pcs[0]] : spellScalePc(pcs[0]);
  const suffix = (dim && !halfDim ? "dim" : minor ? "m" : "") + (sus || ext);
  return { roman, name: root + suffix + slash, pcs, bass, degree: -1, ...BORROWED };
}
// The roman's flatness decides the root letter before the full name exists.
function roman0(pcs, minor, dim) {
  return romanFromHome(curKey, pcs[0], minor || dim);
}

// --- The extension ladder as model arithmetic ---
// A rung names the whole stack up to its number (a 9 CONTAINS the 7th, an 11
// the 9th), stepped diatonically when the entry's triad sits on a scale
// degree and common-practice on visitors; sus4/sus2 swap the third instead
// of stacking. The wheel's bloom pads and the editor's voicing chips both
// speak this — one ladder, two surfaces.
export const LADDER_RUNGS = ["triad", "7", "9", "11", "13", "sus4", "sus2"];
const LADDER_STEPS = { 7: [6], 9: [6, 8], 11: [6, 8, 10], 13: [6, 8, 10, 12], sus4: [3], sus2: [1] };
const LADDER_CHROME = { 6: 10, 8: 14, 10: 17, 12: 21, 3: 5, 1: 2 };
export function ladderPcs(entry, rung) {
  const n12 = (v) => ((v % 12) + 12) % 12;
  const e = normalizeHarmonyEntry(entry);
  const base = typeof e === "number" ? CHORDS[e].pcs : e.pcs;
  const root = base[0];
  const susNow = base.length === 3 && [2, 5].includes(n12(base[1] - root));
  // Diatonic stepping needs the whole triad to be the degree's own — a
  // borrowed chord sharing a degree's root pc must not borrow its 7th too.
  const degAt = CHORDS.findIndex((c) => c.pcs[0] === root);
  const deg =
    degAt >= 0 && (susNow ? CHORDS[degAt].pcs[2] === base[2] : CHORDS[degAt].pcs.join() === base.slice(0, 3).join())
      ? degAt
      : -1;
  const semisOf = (st) => (deg >= 0 ? degreeStepSemis(deg, st) : LADDER_CHROME[st]);
  const third = susNow ? n12(root + (deg >= 0 ? degreeStepSemis(deg, 2) : 4)) : base[1];
  const fifth = base[2];
  const triad = [root, third, fifth];
  if (rung === "sus4" || rung === "sus2") return [root, n12(root + semisOf(LADDER_STEPS[rung][0])), fifth];
  const steps = LADDER_STEPS[rung];
  if (!steps) return triad; // "triad" and anything unknown
  return [...triad, ...steps.map((st) => n12(root + semisOf(st)))];
}
// The rung an entry currently sits on, for chip highlighting.
export function ladderRungOf(entry) {
  const e = normalizeHarmonyEntry(entry);
  if (typeof e === "number") return "triad";
  const n12 = (v) => ((v % 12) + 12) % 12;
  const t = n12(e.pcs[1] - e.pcs[0]);
  if (e.pcs.length === 3) return t === 5 ? "sus4" : t <= 2 ? "sus2" : "triad";
  return ["7", "9", "11", "13"][Math.min(3, e.pcs.length - 4)];
}

// --- Voice leading: keep common tones, move the rest by the smallest step. ---
const PERMS = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]];
const nearestOctave = (pc, ref) => pc + 12 * Math.round((ref - pc) / 12);

// Minimal motion INSIDE a tessitura. Pure nearest-octave minimal motion has
// no register anchor: a looping progression with any net drift per cycle
// walks the voicing up or down the octaves forever (heard, reported, real —
// and a penalty can't fix it, because every nearest-octave candidate drifts
// along with the voicing it follows). So the candidates themselves are
// pinned: each tone may sit only at octave placements within ±9 semitones
// of the chord's home center, and the smoothest assignment from the
// previous voicing is chosen among those. Common tones still hold, steps
// still step, and the register cannot leave home by construction.
const VOICE_WINDOW = 9;
export function voiceLead(pcs, prev) {
  if (!prev) return pcs.map((pc) => 60 + pc);
  const center = pcs.reduce((a, pc) => a + 60 + pc, 0) / pcs.length;
  const options = pcs.map((pc) => {
    const opts = [];
    for (let m = pc + 48; m <= pc + 84; m += 12) {
      if (Math.abs(m - center) <= VOICE_WINDOW) opts.push(m);
    }
    return opts.length ? opts : [pc + 60];
  });
  let best = null;
  let bestCost = Infinity;
  for (const perm of PERMS) {
    // Try every in-window octave placement for this voice order.
    const o0 = options[perm[0]];
    const o1 = options[perm[1]];
    const o2 = options[perm[2]];
    for (const a of o0) {
      for (const b of o1) {
        for (const c of o2) {
          const cost = Math.abs(a - prev[0]) + Math.abs(b - prev[1]) + Math.abs(c - prev[2]);
          if (cost < bestCost) {
            bestCost = cost;
            best = [a, b, c];
          }
        }
      }
    }
  }
  return best;
}

// The tones of a stack the pad actually sounds. The ladder stores the whole
// stack (a 13 holds seven tones), and the pad used to play every one of them
// climbing tone over tone above the triad: a 13 spanned 23 semitones up to
// A5, and alternating a triad with a 7th jumped the top voice (and the halo
// an octave over it) by a fourth or more on 18% of chord changes (npm run
// probe:music). A pianist voices it the way the ear hears it instead: the
// triad, the seventh, and the one color tone the rung is named for (the 9,
// 11 or 13). The natural 11 over a major third is the textbook avoid note —
// a minor ninth against the third — so a major-third 11 sounds its 9, and a
// ♭9 color (a semitone over the root) is left out. Four-tone stacks (a 7th,
// an add9) sound whole.
function heardExtensions(pcs) {
  const ext = pcs.slice(3);
  if (ext.length <= 1) return ext;
  const r = (x) => (((x - pcs[0]) % 12) + 12) % 12;
  let color = ext[ext.length - 1];
  if (r(color) === 5 && r(pcs[1]) === 4) color = ext[1];
  return r(color) === 1 ? [ext[0]] : [ext[0], color];
}

// Where an extension may sit: inside the pad's register, never on a voice
// already there. Top of the window is E5 — above it the halo (an octave over
// the top voice) starts to whistle on a phone speaker.
const PAD_EXT_LO = 52;
const PAD_EXT_HI = 76;

// The heard shape of any chord entry: the triad voice-leads for continuity
// (its three voices keep their identity from chord to chord — the staff draws
// those threads), the color tones are placed around it, and the bass is the
// inversion's tone — which is what an inversion IS to the ear. vstate.prev
// carries the triad's voice-leading memory, vstate.prevAll the whole last
// voicing, so a seventh or a ninth moves by step like any other voice.
//
// Placement is a small search, every octave option of each color tone inside
// the window — or leaving it out — scored: a minor second or minor ninth
// against any voice is a rub, priced past anything else so a color tone that
// can only rub is dropped instead; a second down in the mud below middle C, a
// span past fourteen semitones, and a color tone under the triad's floor cost
// a little; so does distance from what just sounded, and the top voice (the
// line the ear follows, doubled by the halo) moving far. Leaving out the
// seventh costs more than leaving out a color tone.
export function chordVoicing(entry, vstate) {
  const ch = harmonyChord(entry);
  const led = voiceLead(ch.pcs.slice(0, 3), vstate.prev);
  const ext = heardExtensions(ch.pcs);
  let voiced = led;
  let colors = [];
  if (ext.length) {
    const prevAll = vstate.prevAll;
    const prevTop = prevAll?.length ? Math.max(...prevAll) : null;
    const inWindow = (m) => m >= PAD_EXT_LO && m <= PAD_EXT_HI;
    // A triad voice may drop or rise an octave to make room (the root under
    // a major seventh instead of a semitone over it), at a cost that keeps
    // the voice-led triad unless the color can't sit otherwise.
    const triadOpts = led.map((m) => [m, m - 12, m + 12].filter((x, i) => i === 0 || inWindow(x)));
    const extOpts = ext.map((pc) => {
      const opts = [null];
      for (let m = pc + 12 * Math.ceil((PAD_EXT_LO - pc) / 12); m <= PAD_EXT_HI; m += 12) opts.push(m);
      return opts;
    });
    let bestCost = Infinity;
    const score = (tri, picked) => {
      const cand = picked.filter((m) => m != null);
      const all = tri.concat(cand);
      if (new Set(all).size < all.length) return Infinity;
      // moving a led voice, and omitting: the seventh is the chord's
      // identity, a color tone is color
      let cost = tri.reduce((c, m, i) => c + (m === led[i] ? 0 : 3), 0);
      cost += picked.reduce((c, m, i) => c + (m == null ? (i === 0 ? 12 : 6) : 0), 0);
      for (let a = 0; a < all.length; a++) {
        for (let b = a + 1; b < all.length; b++) {
          const lo = Math.min(all[a], all[b]);
          const d = Math.abs(all[a] - all[b]);
          if (d % 12 === 1) cost += 100;
          else if (d === 2 && lo < 60) cost += 1.5;
        }
      }
      const top = Math.max(...all);
      const floor = Math.min(...tri);
      const span = top - Math.min(...all);
      if (span > 14) cost += (span - 14) * 1.5;
      for (const m of cand) {
        if (m < floor) cost += 2;
        if (prevAll?.length) cost += 0.3 * Math.min(...prevAll.map((p) => Math.abs(p - m)));
      }
      if (prevTop != null) cost += 0.6 * Math.abs(top - prevTop);
      return cost;
    };
    for (const a of triadOpts[0]) {
      for (const b of triadOpts[1]) {
        for (const c of triadOpts[2]) {
          const tri = [a, b, c];
          const walk = (i, picked) => {
            if (i === extOpts.length) {
              const cost = score(tri, picked);
              if (cost < bestCost) {
                bestCost = cost;
                voiced = tri;
                colors = picked.filter((m) => m != null);
              }
              return;
            }
            for (const m of extOpts[i]) {
              picked.push(m);
              walk(i + 1, picked);
              picked.pop();
            }
          };
          walk(0, []);
        }
      }
    }
  }
  vstate.prev = voiced;
  const notes = voiced.concat(colors);
  vstate.prevAll = notes;
  return { notes, top: Math.max(...notes), bass: ch.bass ?? ch.pcs[0] };
}

// Pitch classes two chords share — the common tones that light up.
export function sharedTones(a, b) {
  const sa = new Set(CHORDS[a].pcs);
  return CHORDS[b].pcs.filter((pc) => sa.has(pc));
}

// --- Euclidean rhythm (Bjorklund): k pulses spread over n steps, evenly. ---
export function euclid(steps, pulses, rotation = 0) {
  steps = Math.max(1, steps | 0);
  pulses = Math.max(0, Math.min(steps, pulses | 0));
  if (pulses === 0) return new Array(steps).fill(false);
  // Bresenham-style even distribution — equivalent to Bjorklund for our purposes.
  const pat = new Array(steps).fill(false);
  let bucket = 0;
  for (let i = 0; i < steps; i++) {
    bucket += pulses;
    if (bucket >= steps) {
      bucket -= steps;
      pat[i] = true;
    }
  }
  // Rotate so an onset can be pulled onto beat 1.
  if (rotation) {
    const r = ((rotation % steps) + steps) % steps;
    return pat.slice(steps - r).concat(pat.slice(0, steps - r));
  }
  return pat;
}

// --- Song / Scene ---
// A Scene is a loop AND a song section. Harmony is one chord per bar; drums are
// a step-sequencer grid: one 16-step row per voice, a small drum rack.
// Six voices. hat/open are one instrument in two states — open rings until a
// closed hit chokes it (the choke lives in audio's hitDrumOn, the single
// trigger path). perc is the shaker/tambourine family: reference grooves run
// a shaker as its own continuous 16th line, and folding it into the hats
// destroyed both (measured on a house reference: 1461 of 2644 hits lost).
// Old projects load clean — normalizeScene zero-fills lanes that aren't there.
export const DRUM_VOICES = ["kick", "snare", "hat", "open", "clap", "perc"];
export const DRUM_META = {
  kick: { label: "kick", hue: 32, sat: 68, light: 62 },
  snare: { label: "snare", hue: 336, sat: 52, light: 68 },
  hat: { label: "hat", hue: 190, sat: 40, light: 76 },
  open: { label: "open", hue: 190, sat: 46, light: 60 },
  clap: { label: "clap", hue: 276, sat: 52, light: 72 },
  perc: { label: "perc", hue: 226, sat: 46, light: 72 },
};

export function cloneNoteSlot(slot) {
  if (!slot) return null;
  const notes = (Array.isArray(slot) ? slot : [slot])
    .filter((n) => n && Number.isFinite(Number(n.midi)))
    .map((n) => ({
      midi: Number(n.midi),
      len: Math.max(1, Math.min(16, Number(n.len) || 1)),
      vel: Math.max(0.05, Math.min(1, Number(n.vel) || 0.9)),
    }));
  return notes.length ? notes : null;
}

export function noteSlot(slot) {
  return Array.isArray(slot) ? slot : slot ? [slot] : [];
}

export function normalizeNoteLane(lane = null) {
  const len = lane?.length > 16 ? Math.min(64, Math.ceil(lane.length / 16) * 16) : 16;
  return Array.from({ length: len }, (_, i) => cloneNoteSlot(lane?.[i]));
}

// Drum steps are velocities (0 = off). Old projects stored booleans; coerce.
export function normalizeDrumLane(lane = null) {
  const len = lane?.length > 16 ? Math.min(64, Math.ceil(lane.length / 16) * 16) : 16;
  return Array.from({ length: len }, (_, i) => {
    const v = lane?.[i];
    if (v === true) return 0.9;
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? Math.max(0.05, Math.min(1, n)) : 0;
  });
}

// Motion lanes: per-track clip envelopes — a param name mapped to 16 values
// in 0..1, captured by performing on the sound pad while recording.
export function normalizeMotion(motion = null) {
  const out = {};
  for (const track of ARRANGE_TRACKS) {
    const lanes = motion?.[track];
    if (!lanes || typeof lanes !== "object") continue;
    const t = {};
    for (const [param, lane] of Object.entries(lanes)) {
      if (!Array.isArray(lane)) continue;
      // 1 to 4 bars of ride, in whole bars.
      const len = Math.max(16, Math.min(64, Math.floor(lane.length / 16) * 16));
      t[param] = Array.from({ length: len }, (_, i) => Math.max(0, Math.min(1, Number(lane[i]) || 0)));
    }
    if (Object.keys(t).length) out[track] = t;
  }
  return out;
}

// Per-clip step lengths: drums/bass/melody lanes can loop EARLY (2..16
// steps - polymeter, phasing against the other tracks' cycles) or LONG
// (32/48/64 = whole bars, so a lane can walk the progression instead of
// looping one bar against it). Sub-bar stays free-form; above a bar the
// length snaps to whole bars - a 23-step lane is neither idiom.
export const STEPPED_TRACKS = ["drums", "bass", "melody"];
export const MULTIBAR_STEPS = [32, 48, 64];
export function normalizeSteps(steps = null) {
  const out = {};
  for (const t of STEPPED_TRACKS) {
    const n = Math.round(Number(steps?.[t]));
    if (!Number.isFinite(n)) out[t] = 16;
    else if (n > 16) out[t] = MULTIBAR_STEPS.reduce((a, b) => (Math.abs(b - n) < Math.abs(a - n) ? b : a));
    else out[t] = Math.max(2, n);
  }
  return out;
}
export const stepsFor = (scene, track) => scene?.steps?.[track] || 16;

// Chords per bar. 1 is the instrument's default; 2 lets a bar split in half —
// the ii-V that shares a bar, the gospel turnaround, the anticipated change.
// Entries are half-bar slots when rate is 2, so the lane must be even-length.
export const HARMONY_RATES = [1, 2];
export function harmonyIndexAt(scene, barOffset, stepInBar = 0) {
  const len = scene?.harmony?.length;
  if (!len) return 0;
  const rate = scene.harmonyRate === 2 ? 2 : 1;
  const idx = (barOffset * rate + (rate === 2 && stepInBar >= 8 ? 1 : 0)) % len;
  return idx < 0 ? idx + len : idx;
}

export function normalizeScene(scene) {
  scene.harmony = Array.isArray(scene.harmony) ? scene.harmony.map(normalizeHarmonyEntry) : [];
  scene.harmonyRate = scene.harmonyRate === 2 ? 2 : 1;
  // An odd lane at rate 2 would drift the grid half a bar per cycle: the last
  // half-bar chord doubles instead, which keeps what the player wrote audible.
  if (scene.harmonyRate === 2 && scene.harmony.length % 2) scene.harmony.push(scene.harmony[scene.harmony.length - 1]);
  scene.melody = normalizeNoteLane(scene.melody);
  scene.bass = normalizeNoteLane(scene.bass);
  const drums = scene.drums || {};
  scene.drums = Object.fromEntries(DRUM_VOICES.map((v) => [v, normalizeDrumLane(drums[v])]));
  scene.motion = normalizeMotion(scene.motion);
  scene.steps = normalizeSteps(scene.steps);
  // ±1 only: at -2 the pad highpass (170 Hz) eats the voicings near-silent,
  // and a control whose extreme sounds broken is a hard wall in disguise.
  scene.harmonyOct = Math.max(-1, Math.min(1, Math.round(Number(scene.harmonyOct) || 0)));
  return scene;
}

let sceneSeq = 0;
const SCENE_TAGS = ["A", "B", "C", "D", "E", "F", "G", "H"];
// A loaded song brings its own names; the next new scene is named after them.
export function continueSceneTags(scenes) {
  sceneSeq = Math.max(sceneSeq, scenes.length);
}

// A name no other scene has: every Magic scene used to be called ✨, and three
// rows of ✨ is a guessing game. The next ones are ✨2, ✨3…
export function freeTag(scenes, tag) {
  const taken = new Set(scenes.map((sc) => sc.tag));
  const base = tag.replace(/\d+$/, "");
  let name = tag;
  for (let n = 2; taken.has(name); n++) name = base + n;
  return name;
}

export function makeScene(harmony, drums, melody = null, bass = null, motion = null, steps = null) {
  // Unique past H: A..H, then A2..H2, A3… A 19-scene import used to hand out
  // three scenes named "A", which made the session grid a guessing game.
  const cycle = Math.floor(sceneSeq / SCENE_TAGS.length);
  const tag = SCENE_TAGS[sceneSeq % SCENE_TAGS.length] + (cycle ? cycle + 1 : "");
  sceneSeq += 1;
  const scene = {
    tag,
    harmony: harmony.map(normalizeHarmonyEntry),
    harmonyRate: 1,
    drums: Object.fromEntries(DRUM_VOICES.map((v) => [v, normalizeDrumLane(drums[v])])),
    // Bass and melody: per-step note stacks (or null) for scale-snapped chords.
    // Each note is { midi, len, vel }; old single-note slots normalize to stacks.
    melody: normalizeNoteLane(melody),
    bass: normalizeNoteLane(bass),
    motion: normalizeMotion(motion),
    steps: normalizeSteps(steps),
    harmonyOct: 0, // whole-clip octave for the chord track (piano lanes shift per note instead)
  };
  scene.launch = cloneLaunch();
  return scene;
}

export function defaultScene() {
  return makeMagicScene();
}

// --- The vibe: one coherent roll of groove, tempo, pocket, space, and spice.
// The dice used to roll uniform noise over one pattern archetype — the same
// band playing every song. Now it hires from archetypes (selection beats
// processing) and the noise lives INSIDE the archetype, so a roll grooves
// like a thing without playing the same thing twice.
const rnd = Math.random;
const rint = (lo, hi) => lo + Math.floor(rnd() * (hi - lo + 1));
const pickFrom = (arr) => arr[(rnd() * arr.length) | 0];
const dlane = (fill) => Array.from({ length: 16 }, (_, s) => fill(s) || 0);
function pickW(pairs) {
  let total = 0;
  for (const [, w] of pairs) total += w;
  let r = rnd() * total;
  for (const [v, w] of pairs) {
    r -= w;
    if (r <= 0) return v;
  }
  return pairs[pairs.length - 1][0];
}

// Groove archetypes: the drummer the dice hires. Each carries its roll
// weight, kick placement, hat grid, velocity personality, tempo band, pocket
// range, bass behavior weights, a melody-density hint, and the kits it likes
// to play. A voice an archetype sits out returns null — makeScene zero-fills
// missing lanes.
const GROOVES = {
  fourfloor: {
    weight: 22,
    tempo: [116, 130],
    swing: [0, 0.12],
    bass: [["offbeat8", 3], ["bounce", 2], ["roots", 1]],
    comp: [["sustain", 2], ["skank", 2], ["pulse", 1], ["tresillo", 1]],
    sounds: { harmony: [["keys", 2], ["stab", 2], ["pad", 1]], bass: [["bright", 2], ["pluck", 2], ["deep", 1]], melody: [["synth", 2], ["pluck", 2], ["lead", 1]] },
    melodyGap: 0.55,
    melodyChars: [["hook", 2], ["runner", 2], ["arc", 1]],
    human: [0, 0.1],
    kits: ["clean", "street", "funk"],
    drums() {
      const kick = dlane((s) => (s % 4 === 0 ? 0.92 + rnd() * 0.08 : 0));
      const snare = dlane((s) => (s === 4 || s === 12 ? 0.85 + rnd() * 0.1 : 0));
      const sixteens = rnd() < 0.35;
      const hat = dlane((s) => {
        if (s % 2 === 0) return (s % 4 === 2 ? 0.8 : 0.5) + rnd() * 0.15;
        return sixteens ? 0.35 + rnd() * 0.15 : 0;
      });
      const clap = rnd() < 0.5 ? dlane((s) => (s === 4 || s === 12 ? 0.7 + rnd() * 0.15 : 0)) : null;
      // The house "and": an open hat on the offbeat, choked by the next
      // closed hit. When it plays, the closed lane steps off that slot so the
      // open one actually rings.
      let open = null;
      if (rnd() < 0.6) {
        open = dlane((s) => (s % 4 === 2 ? 0.6 + rnd() * 0.2 : 0));
        for (let s = 2; s < 16; s += 4) hat[s] = 0;
      }
      return { kick, snare, hat, open, clap };
    },
  },
  backbeat: {
    weight: 26,
    tempo: [84, 110],
    swing: [0.06, 0.22],
    bass: [["roots", 2], ["lock", 2], ["bounce", 1], ["offbeat8", 1]],
    comp: [["sustain", 3], ["tresillo", 2], ["arp", 1]],
    sounds: { harmony: [["keys", 2], ["pad", 2], ["stab", 1]], bass: [["pluck", 2], ["bright", 1], ["sub", 1]], melody: [["lead", 2], ["pluck", 2], ["bell", 1]] },
    melodyGap: 0.5,
    melodyChars: [["hook", 3], ["arc", 2], ["sparse", 1]],
    human: [0.05, 0.3],
    kits: ["funk", "warm", "street"],
    drums() {
      const kick = dlane((s) => {
        if (s === 0 || s === 8) return 0.9 + rnd() * 0.1;
        if ((s === 6 || s === 10 || s === 14) && rnd() < 0.3) return 0.6 + rnd() * 0.15;
        return 0;
      });
      const snare = dlane((s) => (s === 4 || s === 12 ? 0.85 + rnd() * 0.1 : 0));
      const hat = dlane((s) => {
        if (s % 2 === 0) return (s % 4 === 2 ? 0.8 : 0.55) + rnd() * 0.15;
        return rnd() < 0.15 ? 0.35 : 0;
      });
      const clap = dlane((s) => ((s === 6 || s === 14) && rnd() < 0.35 ? 0.6 + rnd() * 0.15 : 0));
      return { kick, snare, hat, clap };
    },
  },
  halftime: {
    weight: 18,
    tempo: [70, 92],
    swing: [0, 0.15],
    bass: [["drone", 3], ["lock", 3], ["roots", 2]],
    comp: [["sustain", 4], ["arp", 1], ["tresillo", 1]],
    sounds: { harmony: [["pad", 2], ["ambient", 2], ["keys", 1]], bass: [["sub", 2], ["deep", 2], ["bright", 1]], melody: [["bell", 2], ["lead", 2], ["synth", 1]] },
    melodyGap: 0.65,
    melodyChars: [["sparse", 2], ["hook", 2], ["arc", 1]],
    human: [0.05, 0.35],
    kits: ["808", "heavy", "dusty"],
    drums() {
      // One pickup, chosen once — a per-step coin here fires 7 AND 10.
      const pickup = rnd() < 0.7 ? (rnd() < 0.5 ? 7 : 10) : -1;
      const kick = dlane((s) => (s === 0 ? 1 : s === pickup ? 0.75 + rnd() * 0.15 : 0));
      const snare = dlane((s) => (s === 8 ? 0.95 : 0));
      const rolls = rnd() < 0.5;
      const hat = dlane((s) => {
        if (rolls) return s % 2 === 1 ? 0.3 + rnd() * 0.2 : 0.55 + rnd() * 0.25;
        return s % 2 === 0 ? 0.5 + rnd() * 0.2 : 0;
      });
      const clap = rnd() < 0.6 ? dlane((s) => (s === 8 ? 0.7 : 0)) : null;
      return { kick, snare, hat, clap };
    },
  },
  twostep: {
    weight: 16,
    tempo: [118, 134],
    swing: [0.25, 0.45],
    bass: [["roots", 2], ["offbeat8", 2], ["lock", 2], ["bounce", 1]],
    comp: [["skank", 2], ["tresillo", 2], ["sustain", 2]],
    sounds: { harmony: [["stab", 2], ["keys", 2], ["pad", 1]], bass: [["pluck", 2], ["sub", 2], ["bright", 1]], melody: [["pluck", 2], ["synth", 2], ["bell", 1]] },
    melodyGap: 0.45,
    melodyChars: [["hook", 2], ["runner", 2], ["arc", 1]],
    human: [0, 0.15],
    kits: ["garage", "street", "dusty"],
    drums() {
      const second = pickW([[6, 2], [7, 2], [10, 3]]);
      const kick = dlane((s) => {
        if (s === 0) return 0.95;
        if (s === second) return 0.8 + rnd() * 0.1;
        if (s === 14 && rnd() < 0.3) return 0.65;
        return 0;
      });
      const snare = dlane((s) => (s === 4 || s === 12 ? 0.85 + rnd() * 0.1 : 0));
      const ghosts = euclid(16, rint(3, 5), rint(0, 3));
      const hat = dlane((s) => {
        if (s % 4 === 2) return 0.8 + rnd() * 0.15;
        return ghosts[s] && rnd() < 0.7 ? 0.3 + rnd() * 0.15 : 0;
      });
      const clap = dlane((s) => (s === 12 && rnd() < 0.4 ? 0.65 : 0));
      return { kick, snare, hat, clap };
    },
  },
  minimal: {
    weight: 18,
    tempo: [96, 124],
    swing: [0.1, 0.3],
    bass: [["drone", 2], ["roots", 2], ["offbeat8", 1], ["lock", 1]],
    comp: [["sustain", 2], ["pulse", 2], ["arp", 2]],
    sounds: { harmony: [["ambient", 2], ["pad", 1], ["keys", 1]], bass: [["sub", 2], ["deep", 1], ["pluck", 1]], melody: [["bell", 2], ["pluck", 2], ["lead", 1]] },
    melodyGap: 0.7,
    melodyChars: [["sparse", 3], ["hook", 1], ["arc", 1]],
    human: [0, 0.25],
    kits: ["dusty", "warm", "clean"],
    drums() {
      const kicks = euclid(16, rint(2, 3), 0);
      const kick = dlane((s) => (kicks[s] ? 0.85 + rnd() * 0.15 : 0));
      const snare = dlane((s) => (s === 12 && rnd() < 0.6 ? 0.8 : 0));
      const hats = euclid(16, rint(5, 7), rint(0, 2));
      const hat = dlane((s) => (hats[s] ? 0.4 + rnd() * 0.2 : 0));
      const clap = dlane((s) => (s === 8 && rnd() < 0.3 ? 0.55 : 0));
      // A quiet shaker under a sparse kit — running 16ths at low velocity,
      // breathing on the offbeats. The texture voice, not a rhythm voice.
      const perc = rnd() < 0.4 ? dlane((s) => 0.18 + (s % 2 ? 0.1 : 0) + rnd() * 0.08) : null;
      return { kick, snare, hat, clap, perc };
    },
  },
  breaks: {
    weight: 12,
    tempo: [126, 142],
    swing: [0.05, 0.2],
    bass: [["roots", 2], ["offbeat8", 2], ["lock", 2], ["drone", 1]],
    comp: [["skank", 2], ["sustain", 2], ["tresillo", 1], ["arp", 1]],
    sounds: { harmony: [["pad", 2], ["keys", 2], ["stab", 1]], bass: [["sub", 2], ["bright", 2], ["pluck", 1]], melody: [["pluck", 2], ["bell", 2], ["lead", 1]] },
    melodyChars: [["hook", 2], ["sparse", 2], ["runner", 1]],
    human: [0, 0.15],
    melodyGap: 0.6,
    kits: ["street", "funk", "dusty"],
    drums() {
      // The broken backbeat: the second kick slides between 10 and 11, ghost
      // snares breathe around the 2 and 4 — funky-drummer grammar, not rock.
      const late = rnd() < 0.4;
      const kick = dlane((s) => {
        if (s === 0) return 0.95;
        if (s === (late ? 11 : 10)) return 0.85 + rnd() * 0.1;
        if (s === 6 && rnd() < 0.3) return 0.6 + rnd() * 0.15;
        return 0;
      });
      const snare = dlane((s) => {
        if (s === 4 || s === 12) return 0.85 + rnd() * 0.1;
        if ((s === 7 || s === 15) && rnd() < 0.5) return 0.3 + rnd() * 0.15;
        return 0;
      });
      const hat = dlane((s) => {
        if (s % 2 === 0) return (s % 8 === 2 ? 0.75 : 0.5) + rnd() * 0.15;
        return rnd() < 0.3 ? 0.3 + rnd() * 0.1 : 0;
      });
      const clap = rnd() < 0.35 ? dlane((s) => (s === 12 ? 0.6 + rnd() * 0.1 : 0)) : null;
      return { kick, snare, hat, clap };
    },
  },
  dembow: {
    weight: 10,
    tempo: [90, 104],
    swing: [0, 0.1],
    bass: [["drone", 2], ["roots", 2], ["bounce", 1]],
    comp: [["tresillo", 3], ["sustain", 2], ["skank", 1]],
    sounds: { harmony: [["keys", 2], ["pad", 2], ["stab", 1]], bass: [["sub", 2], ["deep", 2], ["pluck", 1]], melody: [["synth", 2], ["bell", 2], ["pluck", 1]] },
    melodyChars: [["hook", 3], ["arc", 1], ["sparse", 1]],
    human: [0, 0.1],
    melodyGap: 0.5,
    kits: ["808", "street", "garage"],
    drums() {
      // The dembow: four steady kicks under the 3-6-11-14 snare figure — the
      // boom-ch-boom-chick that IS the genre; everything else stays light.
      const kick = dlane((s) => (s % 4 === 0 ? (s === 0 ? 0.95 : 0.85) + rnd() * 0.08 : 0));
      const snare = dlane((s) => (s === 3 || s === 6 || s === 11 || s === 14 ? 0.8 + rnd() * 0.12 : 0));
      const hat = dlane((s) => {
        if (s % 2 === 0) return 0.45 + rnd() * 0.15;
        return rnd() < 0.2 ? 0.3 : 0;
      });
      const clap = rnd() < 0.4 ? dlane((s) => (s === 6 || s === 14 ? 0.55 + rnd() * 0.1 : 0)) : null;
      return { kick, snare, hat, clap };
    },
  },
  vamp: {
    // The pocket band. Re-measured from the reference audio itself
    // (DESIGN-VILLAIN.md, correcting the woodshed pass): home is the
    // i9↔ii7 planing orbit with i↔bIII second, visitors walk on for one
    // slot, and the one borrowed cadence is a true V7. The offbeat sits
    // at 52% of the beat — straight sixteenths; the looseness lives in
    // ghost velocity and per-bar redeal, not shuffle. Optional fields,
    // consumed only when present: scales (mode re-roll toward home),
    // harmonyFam (family weights), voicing (rung weights), borrow
    // (minor-side violet incl. V7), vamps (the archetype's own pair
    // deck), visit (diatonic walk-on chance), improv (drums re-deal
    // every bar of the phrase).
    weight: 16,
    tempo: [108, 122],
    swing: [0, 0.08],
    scales: { dorian: 3, minor: 1, mixolydian: 1 },
    harmonyFam: [["vamp", 55], ["static", 20], ["cadence", 15], ["wander", 10]],
    voicing: [["9", 2], ["7", 2], ["triad", 1]],
    borrow: 0.15,
    vamps: [[[0, 1], 3], [[0, 2], 2], [[0, 3], 1], [[1, 4], 1]],
    visit: 0.35,
    improv: true,
    dragKick: [15, 40],
    bass: [["bounce", 3], ["lock", 2], ["roots", 2], ["offbeat8", 1]],
    comp: [["sustain", 2], ["pulse", 2], ["tresillo", 1]],
    sounds: { harmony: [["keys", 3], ["pad", 2]], bass: [["deep", 3], ["pluck", 2], ["sub", 1]], melody: [["bell", 2], ["pluck", 2], ["lead", 1]] },
    melodyGap: 0.6,
    melodyChars: [["sparse", 2], ["hook", 2], ["runner", 1]],
    human: [0.15, 0.35],
    kits: ["dusty", "warm"],
    drums() {
      // Breathing straight-16 lattice; the ghosts ARE the genre, rolled
      // per-slot instead of per-pattern so no two bars whisper alike. The
      // reference's hats are sparse commentary (~3 events/bar), so off-spine
      // slots sit out a third of the time — with improv, differently per bar.
      const hat = dlane((s) => (s % 4 && rnd() < 0.35 ? 0
        : [0.6, 0.28, 0.42, 0.28][s % 4] + rnd() * 0.1));
      const kick = dlane((s) => (s === 0 ? 1
        : s === 7 ? 0.65 + rnd() * 0.15
        : s === 10 ? 0.75 + rnd() * 0.1
        : s === 13 && rnd() < 0.25 ? 0.6 : 0));
      const snare = dlane((s) => {
        if (s === 4 || s === 12) return 0.88 + rnd() * 0.1;
        return (s === 6 || s === 9 || s === 15) && rnd() < 0.5 ? 0.15 + rnd() * 0.1 : 0;
      });
      let open = null;
      if (rnd() < 0.6) {
        open = dlane((s) => (s === 14 ? 0.4 + rnd() * 0.1 : 0));
        hat[14] = 0; // step aside so the open one actually rings
      }
      const perc = rnd() < 0.5 ? dlane((s) => (s % 2 ? 0.14 : 0.2) + rnd() * 0.06) : null;
      return { kick, snare, hat, open, perc };
    },
  },
};

// Comp gestures: how the pad plays the chord it was dealt. For the whole
// life of the dice the answer was one whole-note block per bar — the same
// right hand on every roll. Now the gesture is rolled per vibe, weighted by
// the groove, and playback asks compHitAt per 16th instead of assuming the
// downbeat. hits are [step, len, vel]; "sustain" is the old gesture exactly
// (vel null keeps the trigger identical to the pre-comp call). The arp is
// procedural — it cycles the bar's voiced tones up and back down.
const COMP_PATTERNS = {
  sustain: [[0, 16, null]],
  tresillo: [[0, 5, 0.95], [6, 5, 0.8], [12, 4, 0.85]],
  skank: [[2, 2, 0.85], [6, 2, 0.7], [10, 2, 0.85], [14, 2, 0.7]],
  pulse: [[0, 2, 0.95], [2, 2, 0.55], [4, 2, 0.8], [6, 2, 0.55], [8, 2, 0.9], [10, 2, 0.55], [12, 2, 0.8], [14, 2, 0.6]],
  arp: "arp",
};
export function compHitAt(name, stepInBar) {
  const pat = COMP_PATTERNS[name] || COMP_PATTERNS.sustain;
  // len 3 keeps arp tones speaking under slow-attack corners (ambient's 1 s
  // attack turns a 2-step hit into a near-silent blip); overlaps are legato.
  if (pat === "arp") return stepInBar % 2 === 0 ? { arp: stepInBar / 2, len: 3, vel: stepInBar === 0 ? 0.85 : 0.7 } : null;
  const hit = pat.find(([s]) => s === stepInBar);
  return hit ? { len: hit[1], vel: hit[2] } : null;
}
// The arp's walk over the bar's voiced tones: up the stack and back down the
// middle (3 notes -> 0 1 2 1, 4 -> 0 1 2 3 2 1), so an 8-count bar lands a
// different accent each cycle without ever leaving the voicing.
export function arpNoteAt(notes, k) {
  if (notes.length < 2) return notes[0];
  const cycle = notes.length * 2 - 2;
  const i = k % cycle;
  return notes[i < notes.length ? i : cycle - i];
}
// The corners that can play each part. A rhythmic comp needs an attack fast
// enough to speak its hits: ambient's 1 s swell turns skank hits into
// near-silent blips. A held chord needs a sound that holds: stab decays to
// nothing in 0.2 s, so "sustain" on a stab was one blip per bar and three
// beats of the halo alone (D34). The sparse singer's long notes need the
// same: pluck is gone in 0.1 s, and a line of three or four long notes over
// four bars became three or four ticks. The arp, hook and runner take any
// corner (the arp's len-3 hits survive a slow attack).
const COMP_CORNERS = {
  sustain: ["pad", "keys", "ambient"],
  skank: ["keys", "stab"],
  pulse: ["keys", "stab"],
  tresillo: ["keys", "stab", "pad"],
};
const SINGER_CORNERS = { sparse: ["lead", "bell", "synth"] };
// A hire that has to fit takes the groove's own taste among the corners that
// fit, and any corner that fits when the groove's list holds none.
function hireFor(taste, fits) {
  const ok = taste.filter(([c]) => fits.includes(c));
  return ok.length ? pickW(ok) : pickFrom(fits);
}

// The vibe holds ONLY rolled values (plus the groove name) — archetype
// constants stay in GROOVES and are derived where needed, so the vibe can
// persist on the song and any later scene generated from it (the session
// Magic button, the ✨b variation) speaks the same roll.
// Session memory for the dice: pure randomness repeats itself in ways that
// read as samey (the same drummer twice in a row registers immediately; the
// same cadence does too). One re-pick when the roll matches the last one
// keeps every roll a CHANGE without biasing the long-run distribution much.
// A rare wildcard roll leans into the odd corners on purpose.
const lastRoll = { groove: null, kit: null, cadence: -1, vamp: -1 };
// The bass register's floor: roots land in [BASS_FLOOR, BASS_FLOOR + 12),
// A1-G#2. Older saved vibes carry their own bassBase; generation never goes
// under the floor whatever they say.
const BASS_FLOOR = 33;
function rollVibe() {
  let groove = pickW(Object.entries(GROOVES).map(([name, g]) => [name, g.weight]));
  if (groove === lastRoll.groove) groove = pickW(Object.entries(GROOVES).map(([name, g]) => [name, g.weight]));
  lastRoll.groove = groove;
  const g = GROOVES[groove];
  const wildcard = rnd() < 0.06;
  // The right hand: how the pad plays its chords, weighted by the groove.
  const comp = pickW(g.comp);
  // The session players: each melodic track hires a corner from the groove's
  // taste 60% of the time (the same idiom as the kit hire — a garage 2-step
  // with stab keys and a plucked bass reads as a THING); a null hire keeps
  // the surprise. One hard rule: a rhythmic comp always hires a right hand
  // whose attack can speak it — ambient's 1 s swell turns skank hits into
  // near-silent blips, which is a dud roll, not a soft wall.
  const hires = Object.fromEntries(
    ["harmony", "bass", "melody"].map((t) => [t, rnd() < 0.6 ? pickW(g.sounds[t]) : null])
  );
  // The singer: which melodic character the roll writes in (magicMelody
  // branches on it; ✨b's fresh melody keeps it, so the B side re-sings
  // the same voice rather than becoming a different person).
  const melodyChar = pickW(g.melodyChars);
  // A part that needs a kind of sound always hires one (a null hire would
  // leave the corner to a coin); everyone else keeps the 40% surprise.
  const plays = COMP_CORNERS[comp];
  if (plays && !plays.includes(hires.harmony)) hires.harmony = hireFor(g.sounds.harmony, plays);
  const sings = SINGER_CORNERS[melodyChar];
  if (sings && !sings.includes(hires.melody)) hires.melody = hireFor(g.sounds.melody, sings);
  return {
    groove,
    wildcard,
    comp,
    hires,
    melodyChar,
    // The bass player, hired once per song like the singer (D34): every scene
    // the song deals speaks the same style, and the B side moves it up or
    // down with the drums instead of hiring a stranger.
    bassStyle: pickW(g.bass),
    tempo: wildcard ? (rnd() < 0.5 ? g.tempo[0] : g.tempo[1]) : rint(g.tempo[0], g.tempo[1]),
    swing: Math.round((g.swing[0] + rnd() * (g.swing[1] - g.swing[0])) * 100) / 100,
    // The groove hires its kit more often than not; the rest keep the
    // surprise — but never the same hire twice running.
    kit: (() => {
      let k = rnd() < 0.6 ? pickFrom(g.kits) : null;
      if (k && k === lastRoll.kit) k = pickFrom(g.kits);
      lastRoll.kit = k;
      return k;
    })(),
    // Registers roll once per vibe so every scene in the song lives in the
    // same octave. Melody sits over the pad, not inside or under it (D32): the pad's
    // voicings live in E3-E5, and a base of C3 or C4 put the tune under the
    // chords' top voice on 46% of its notes (19% under the lowest). G4 and C5
    // windows keep the line on top, in the band a phone speaker is loudest.
    melodyBase: pickFrom([67, 72]),
    // Bass roots land in A1-G#2 (55-104 Hz) on every roll. Half of all rolls
    // used to put them in octave 1 (32-62 Hz), which a phone speaker cannot
    // make at all and a laptop barely hints at: 39% of dealt bass notes were
    // under C2. The deep sine still folds up where it would vanish.
    bassBase: BASS_FLOOR,
    // Space: every roll gets a depth FLOOR — a shared small room on the pad
    // and lead and a breath of it on the drums — because a bone-dry default
    // reads flat, not meaty (the builder's verdict overruled D9's dry
    // floor; D17). About a third of rolls arrive noticeably wet on top.
    // Bass never (low-end discipline; the returns are highpassed and ride
    // the kick duck, so wet stays clean).
    wet: (() => {
      const deep = rnd() < 0.35;
      return {
        harmony: { verb: deep ? rint(-16, -9) : rint(-20, -16) },
        drums: { verb: deep ? rint(-24, -20) : rint(-27, -23) },
        melody: {
          verb: deep ? rint(-18, -10) : rint(-22, -17),
          ...(rnd() < (deep ? 0.6 : 0.3) ? { echo: rint(-19, -12) } : {}),
        },
      };
    })(),
    // The pad's octave stays put now that the registers are planned: +1 put
    // the chords on top of the melody, -1 into the bass's mud under the pad
    // highpass. The clip's octave control is still one tap away.
    harmonyOct: 0,
    // A 12-step lane phasing against the bar is the wildcard's texture only
    // (D34). It was 15% of all rolls: a melody that never lines up with the
    // bar, or a bass pedaling under every chord, dealt as a cold open.
    polymeter: wildcard ? (rnd() < 0.5 ? "bass" : "melody") : null,
    // The hand: half of rolls take a little of the groove's timing drift
    // (the FEEL slider's own scale — dusty grooves drift more, machine
    // grooves stay near the grid), the rest sit tight.
    humanize: rnd() < 0.5 ? Math.round((g.human[0] + rnd() * (g.human[1] - g.human[0])) * 100) / 100 : 0,
    // The performance: some rolls bake a send ride into the scene's motion
    // lanes — a dub throw, a pad bloom, a fill-bar drum lift — phrased
    // against the four-bar loop (makeMagicScene materializes it).
    ride: rnd() < 0.3 ? pickFrom(["throw", "bloom", "drumlift"]) : null,
  };
}

// Weighted progression families in scale degrees. Since D21 every family
// lands as a four-bar phrase: vamps play their pair twice over, statics hold
// one chord across all four bars.
// The decks are per mode (D32). They used to be one set of major-key degree
// patterns dealt into every mode, and a degree is not a function: I–V–vi–IV
// in lydian is I–V–vi–♯iv°, in phrygian i–v°–VI–iv, in dorian i–v–vi°–IV.
// Measured over 4000 rolls (npm run probe:music): 26% of songs held a
// diminished triad, 66% of lydian and 71% of phrygian ones, and 6.6% of all
// songs OPENED on one — a tense, unresolved chord as the first thing a cold
// open plays. Each mode now deals the moves that mode is known for, built only
// from its major and minor triads: major's I–V–vi–IV family, minor's
// i–VI–III–VII and the descending i–VII–VI–v, dorian's bright IV (i–IV, the
// i–III–v–IV turn), mixolydian's ♭VII (I–♭VII–IV), lydian's major II (I–II),
// phrygian's ♭II (i–♭II, and iv–♭III–♭II–i). A diminished chord is still one
// tap away on the wheel; the dice just no longer deals one.
const MODE_CADENCES = {
  major: [[0, 4, 5, 3], [0, 5, 3, 4], [5, 3, 0, 4], [0, 3, 4, 3], [1, 4, 0, 0], [0, 3, 0, 4], [0, 0, 3, 4], [5, 4, 3, 4], [0, 3, 5, 4], [3, 0, 4, 5]],
  minor: [[0, 5, 2, 6], [0, 6, 5, 6], [0, 3, 6, 2], [5, 6, 0, 0], [0, 3, 4, 0], [3, 6, 2, 5], [0, 5, 3, 4], [0, 6, 5, 4]],
  dorian: [[0, 3, 0, 3], [0, 2, 4, 3], [0, 6, 3, 0], [0, 3, 6, 0], [0, 1, 2, 1], [6, 3, 0, 0], [0, 2, 3, 0], [0, 4, 3, 0]],
  mixolydian: [[0, 6, 3, 0], [0, 6, 0, 3], [3, 6, 0, 0], [0, 3, 6, 3], [0, 5, 6, 0], [0, 4, 3, 0], [0, 4, 6, 3]],
  lydian: [[0, 1, 0, 1], [0, 1, 2, 1], [0, 1, 4, 0], [0, 1, 5, 4], [0, 4, 1, 0], [0, 1, 6, 0], [5, 1, 0, 0]],
  phrygian: [[0, 1, 0, 1], [0, 1, 2, 1], [3, 2, 1, 0], [0, 6, 5, 1], [0, 5, 1, 0], [0, 1, 6, 0], [5, 1, 0, 0]],
};
const MODE_VAMPS = {
  major: [[0, 5], [0, 3], [5, 3], [1, 4], [0, 4], [5, 4], [3, 4]],
  minor: [[0, 5], [0, 3], [0, 6], [5, 6], [0, 2], [0, 4]],
  dorian: [[0, 3], [0, 1], [0, 6], [0, 4], [0, 2]],
  mixolydian: [[0, 6], [0, 3], [0, 4], [6, 3]],
  lydian: [[0, 1], [0, 4], [0, 6], [0, 5]],
  phrygian: [[0, 1], [0, 6], [0, 5], [0, 3]],
};
const modeDeck = (decks) => decks[curScale] || decks.major;
const n12h = (v) => ((v % 12) + 12) % 12;
// The scale's one diminished triad, found by interval. Fine as a passing bar
// in a cadence or a wander; a floor-breaker held static or vamped every
// other bar, so those two families route around it. Which degree it is moves
// with the mode: index 6 in major, 1 in minor, 4 in phrygian.
const dimDegree = () =>
  CHORDS.findIndex((c) => (c.pcs[1] - c.pcs[0] + 12) % 12 === 3 && (c.pcs[2] - c.pcs[0] + 12) % 12 === 6);
// Some degrees' diatonic 9th is the ♭9 rub — a semitone over the root (iii
// in major, ii in dorian, ii and v in minor, i in phrygian). The vamp's
// reference plays those chords plain, and so does every roll now: a dealt 9
// caps at 7 wherever the scale doesn't give the ninth clean.
function cleanRung(d, rung) {
  if (rung !== "9") return rung;
  const p = ladderPcs(d, "9");
  return p.length >= 5 && (p[4] - p[0] + 12) % 12 === 1 ? "7" : rung;
}

export function magicHarmony(vibe) {
  // An archetype may carry its own family weights (the vamp lives on
  // vamps); everyone else keeps the house deck.
  const g = GROOVES[vibe?.groove];
  // House deck rebalanced (D27, builder's live verdict): a third of rolls
  // landing on one or two chords read as the dice being lazy, not moody.
  // Cadences and wanders carry the deal; vamps and statics are the rare
  // color, and even a house vamp usually takes a visit now (below).
  const fam = pickW(g?.harmonyFam || [["cadence", 62], ["wander", 22], ["vamp", 10], ["static", 6]]);
  let line;
  if (fam === "cadence") {
    const deck = modeDeck(MODE_CADENCES);
    let i = rint(0, deck.length - 1);
    if (i === lastRoll.cadence) i = rint(0, deck.length - 1);
    lastRoll.cadence = i;
    line = deck[i].slice();
  } else if (fam === "vamp") {
    // Every roll is a four-bar phrase (D21): a vamp is its pair twice over.
    // Pairs holding the diminished degree sit out — [0, 6] is I–vii° in
    // major, [1, 4] is ii°–v in minor — half a phrase on a dim chord.
    // An archetype may bring its own pair deck (the vamp's i↔ii planing
    // lives nowhere in the house deck); the dim filter applies either way.
    const dim = dimDegree();
    const deck = g?.vamps?.filter(([p]) => !p.includes(dim));
    if (deck?.length) {
      let p = pickW(deck);
      if (String(p) === lastRoll.vampPair) p = pickW(deck);
      lastRoll.vampPair = String(p);
      line = [p[0], p[1], p[0], p[1]];
    } else {
      const vamps = modeDeck(MODE_VAMPS);
      const ok = vamps.flatMap((v, i) => (v.includes(dim) ? [] : [i]));
      let i = ok[rint(0, ok.length - 1)];
      if (i === lastRoll.vamp) i = ok[rint(0, ok.length - 1)];
      lastRoll.vamp = i;
      const [a, b] = vamps[i];
      line = [a, b, a, b];
    }
    if (rnd() < (g?.visit ?? 0.5)) {
      // One slot steps out to a diatonic visitor — the reference's
      // bIII/IV/v/bVII walk-ons (DESIGN-VILLAIN §2) — then the phrase
      // comes home. Never the dim, never the pair itself. House rolls
      // visit half the time (D27: a bare two-chord seesaw is the rare
      // deal, not the common one); archetypes set their own rate.
      const pool = [0, 1, 2, 3, 4, 5, 6].filter((d) => d !== dim && d !== line[0] && d !== line[1]);
      line[2 + (rnd() < 0.5 ? 0 : 1)] = pickFrom(pool);
    }
  } else if (fam === "static") {
    // One chord held four bars. Usually home (a static tonic is the modal
    // groove — So What, a one-chord vamp); otherwise any major or minor
    // degree. Never the diminished one: a four-bar dim drone breaks the
    // floor. The seventh pass below can still shade it.
    const dim = dimDegree();
    const d = rnd() < 0.7 ? 0 : pickFrom([1, 2, 3, 4, 5, 6].filter((x) => x !== dim));
    line = [d, d, d, d];
  } else {
    // The surprise generator: four chords the dice has never heard of, but
    // only the mode's major and minor triads, never the same chord twice in a
    // row (the loop's wrap included), and home somewhere in the phrase — a
    // random walk with no tonic in it doesn't land, it drifts.
    const dim = dimDegree();
    const pool = [0, 1, 2, 3, 4, 5, 6].filter((x) => x !== dim);
    line = [];
    for (let i = 0; i < 4; i++) {
      const avoid = new Set([line[i - 1], i === 3 ? line[0] : -1]);
      line.push(pickFrom(pool.filter((x) => !avoid.has(x))));
    }
    // no tonic dealt means no neighbor is one either, so home drops in clean
    if (!line.includes(0)) line[rnd() < 0.6 ? 0 : rint(1, 3)] = 0;
  }
  // Color, taught by the dice: some rolls voice their line in sevenths (the
  // ladder the wheel and the rung chips already speak — the staff and the
  // names take stacks for free), and major-side rolls occasionally borrow a
  // bVII or bVI the way the wheel's dim ring does — a violet visitor in the
  // cold open, so the borrowed sound isn't only something you dig for.
  if (g?.voicing && fam !== "wander") {
    // The archetype's voicing age: every slot rolls its rung from the
    // archetype's own weights — a vamp arrives already wearing its 9ths.
    line = line.map((d) => {
      if (typeof d !== "number") return d;
      let rung = pickW(g.voicing);
      // Some degrees' diatonic 9th is the b9 rub — a semitone over the
      // root (the ii in dorian, the ii and v in minor). The reference
      // plays those chords plain, so the rung caps at 7 and the 9s live
      // where the scale gives them clean.
      rung = cleanRung(d, rung);
      return rung === "triad" ? d : { pcs: ladderPcs(d, rung) };
    });
  } else {
    const sevens = vibe?.wildcard || rnd() < 0.3;
    if (sevens && fam !== "wander") {
      line = line.map((d, i) => (i === 0 && rnd() < 0.5 ? d : { pcs: ladderPcs(d, cleanRung(d, rnd() < 0.2 ? "9" : "7")) }));
    }
  }
  const majorSide = ["major", "lydian", "mixolydian"].includes(curScale);
  if (majorSide && line.length >= 3 && rnd() < 0.12) {
    const slot = 1 + rint(0, line.length - 2); // never the tonic slot
    const root = n12h(curKey + (rnd() < 0.6 ? 10 : 8)); // bVII or bVI, major
    line[slot] = { pcs: [root, n12h(root + 4), n12h(root + 7)] };
  } else if (!majorSide && g?.borrow && line.length >= 3 && rnd() < g.borrow) {
    // The minor-side violet: dorian and minor already own bIII and bVII,
    // so their true visitors are the bVI major (from aeolian), the minor
    // iv (dorian's IV, saddened), and — rarest, strongest — the V7, the
    // reference track's single classical cadence (DESIGN-VILLAIN §2):
    // a major dominant whose raised third is the one note outside the
    // mode, resolving home.
    const slot = 1 + rint(0, line.length - 2);
    const card = rnd();
    if (card < 0.4) {
      const root = n12h(curKey + 8); // bVI major triad
      line[slot] = { pcs: [root, n12h(root + 4), n12h(root + 7)] };
    } else if (card < 0.7) {
      const root = n12h(curKey + 5); // iv minor
      line[slot] = { pcs: [root, n12h(root + 3), n12h(root + 7)] };
    } else {
      const root = n12h(curKey + 7); // V7, leading tone and all
      line[slot] = { pcs: [root, n12h(root + 4), n12h(root + 7), n12h(root + 10)] };
    }
  }
  return line;
}

// A melody is a motif, repeated: generate a short cell, tile it with scale-
// step transposition and drop-note variation, and let the groove's gap hint
// leave breathing room. Uniform scatter can't hook; repetition can.
const MOTIF_SHIFTS = [[0, 5], [1, 2], [-1, 2], [2, 1], [-2, 1]];
// steps: the loop the lane will actually play when it isn't bars*16 (the
// melody polymeter runs a 12-step cycle) — generating past it wrote notes
// no one could ever hear, and the anti-dud counter believed in them.
// The melody sings over a pad, and the ear hears every note against it. A
// note a minor second or ninth from a voice the pad (or its halo) is holding
// is the sound people call a wrong note; the generator only snapped its
// strong notes to the chord's pitch classes, which says nothing about the
// pad's actual voicing (the root sung over a major seventh rubs it) and
// nothing about the notes between. Measured (npm run probe:music): 7.9% of
// all melody note-time rubbed. So after drafting, every note is checked
// against the pad it sounds over, voiced exactly as playback voices it, and a
// rubbing note moves to the nearest window tone that sits clean — preferring
// a chord tone on the beat — unless it is a passing tone: short, off the
// beat, stepped into and out of. Those are the rubs a singer makes on
// purpose. A lane shorter than the phrase (the 12-step polymeter) sounds each
// step under every bar's chord in turn, so it has to sit clean over all of
// them.
function unrubMelody(melody, harmony, win) {
  if (!harmony?.length) return melody;
  const vs = { prev: null, prevAll: null };
  for (const e of harmony) chordVoicing(e, vs); // steady state: the loop's second pass
  const pads = harmony.map((e) => {
    const v = chordVoicing(e, vs);
    return { notes: v.notes.concat(v.top + 12), pcs: harmonyChord(e).pcs.map((p) => ((p % 12) + 12) % 12) };
  });
  const whole = melody.length % 16 === 0;
  const padsAt = (s) => (whole ? [pads[Math.floor(s / 16) % pads.length]] : pads);
  const rubs = (m, list) => list.some((pad) => pad.notes.some((p) => Math.abs(p - m) % 12 === 1));
  const events = [];
  melody.forEach((slot, s) => {
    for (const n of noteSlot(slot)) events.push({ s, n });
  });
  events.forEach(({ s, n }, i) => {
    const list = padsAt(s);
    if (!rubs(n.midi, list)) return;
    const prev = events[i - 1]?.n.midi;
    const next = events[i + 1]?.n.midi;
    const passing =
      (n.len || 1) <= 2 && s % 4 !== 0 && prev != null && next != null && Math.abs(prev - n.midi) <= 2 && Math.abs(next - n.midi) <= 2;
    if (passing) return;
    const onBeat = s % 4 === 0;
    let best = null;
    let bestCost = Infinity;
    for (const m of win) {
      const d = Math.abs(m - n.midi);
      if (d > 5 || rubs(m, list)) continue;
      const tone = list.every((pad) => pad.pcs.includes(((m % 12) + 12) % 12));
      const cost = d + (onBeat && !tone ? 2 : 0) + (next != null ? 0.1 * Math.abs(next - m) : 0);
      if (cost < bestCost) {
        bestCost = cost;
        best = m;
      }
    }
    if (best != null) n.midi = best;
  });
  return melody;
}

const melodyWindow = (vibe) => scaleNotes(vibe.melodyBase, vibe.melodyBase >= 72 ? 11 : 14);
function magicMelody(vibe, harmony = null, bars = 4, steps = 0) {
  return unrubMelody(draftMelody(vibe, harmony, bars, steps), harmony, melodyWindow(vibe));
}

function draftMelody(vibe, harmony = null, bars = 4, steps = 0) {
  // Octave-5 rolls keep the brightness, lose the screech: 14 rows over base
  // 72 let motif shifts reach B6 (~2 kHz of saw fundamental on a phone
  // speaker); 11 rows cap the ceiling near F6. Lower bases keep the span.
  const win = melodyWindow(vibe);
  const gap = GROOVES[vibe.groove].melodyGap;
  const total = steps || bars * 16;
  // Chord-tone gravity, per bar: with four-bar lanes (D21) the motif can
  // track the progression for real. Each repetition's strong notes snap to
  // the tones of the chord UNDER that bar; the middle keeps its freedom.
  const barPcs = (bar) => {
    if (!harmony?.length) return null;
    return new Set(harmonyChord(harmony[bar % harmony.length]).pcs.map((p) => ((p % 12) + 12) % 12));
  };
  const snapToChord = (idx, bar) => {
    const chordPcs = barPcs(bar);
    if (!chordPcs) return idx;
    for (let d = 0; d < 4; d++) {
      for (const cand of [idx - d, idx + d]) {
        if (cand >= 0 && cand < win.length && chordPcs.has(((win[cand] % 12) + 12) % 12)) return cand;
      }
    }
    return idx;
  };
  const clampIdx = (i) => Math.max(0, Math.min(win.length - 1, i));
  const anchor = rint(4, 9);
  const melody = new Array(total).fill(null);
  // The singer's character, rolled per vibe: hook (the motif engine), runner
  // (driving straight-8th lines), sparse (a few long chord tones), arc (the
  // motif engine with a contour instead of coin-flip shifts). Old saves have
  // no melodyChar and sing hook, which is the pre-character engine exactly.
  const char = vibe.melodyChar || "hook";
  if (char === "runner") {
    // A persistent direction that turns at the window edge or on a coin;
    // strong beats snap to the chord, and the breathing scales down from the
    // groove's gap hint because the runner IS the busy character.
    let idx = anchor;
    let dir = rnd() < 0.5 ? 1 : -1;
    for (let s = 0; s < total; s += 2) {
      if (rnd() < gap * 0.4) continue;
      if (idx <= 0) dir = 1;
      else if (idx >= win.length - 1) dir = -1;
      else if (rnd() < 0.25) dir = -dir;
      idx = clampIdx(idx + dir * (rnd() < 0.15 ? 2 : 1));
      const bar = Math.floor(s / 16);
      const at = s % 4 === 0 ? snapToChord(idx, bar) : idx;
      melody[s] = [{ midi: win[at], len: 2, vel: (s % 4 === 0 ? 0.8 : 0.6) + rnd() * 0.15 }];
    }
    if (melody.filter(Boolean).length < 3) {
      for (const s of [0, 4, 8]) melody[s] = [{ midi: win[snapToChord(anchor, 0)], len: 2, vel: 0.75 }];
    }
    return melody;
  }
  if (char === "sparse") {
    // One long chord tone per half-bar at most, leaning on the front halves;
    // the space between notes is the character, so the dud floor is two
    // tones, not three.
    for (let h = 0; h * 8 < total; h++) {
      if (rnd() > (h % 2 === 0 ? 0.6 : 0.3)) continue;
      const s = h * 8 + (rnd() < 0.25 && h * 8 + 4 < total ? 4 : 0);
      const bar = Math.floor(s / 16);
      const idx = snapToChord(clampIdx(anchor + rint(-2, 3)), bar);
      melody[s] = [{ midi: win[idx], len: rnd() < 0.4 ? 8 : 6, vel: 0.55 + rnd() * 0.25 }];
    }
    if (melody.filter(Boolean).length < 2) {
      // Halfway lands on the 8th grid even for the 12-step polymeter lane
      // (total/2/2*2: 12 -> 6, 64 -> 32); a plain /2/8*8 rounded 12 to 0 and
      // stacked both floor tones on the downbeat.
      for (const s of [0, Math.floor(total / 4) * 2]) {
        melody[s] = [{ midi: win[snapToChord(anchor, Math.floor(s / 16))], len: Math.min(8, total - s), vel: 0.65 }];
      }
    }
    return melody;
  }
  const motifLen = rnd() < 0.5 ? 4 : 8;
  const count = motifLen === 4 ? rint(2, 3) : rint(3, 5);
  const offs = new Set([0]);
  while (offs.size < count) {
    offs.add(rnd() < 0.8 ? 2 * rint(0, motifLen / 2 - 1) : rint(0, motifLen - 1));
  }
  const events = [...offs].sort((a, b) => a - b).map((off, i, arr) => ({
    off,
    strong: off === 0 || i === arr.length - 1,
    idx: clampIdx(anchor + rint(-3, 3)),
    len: rnd() < 0.35 ? 2 : 1,
    vel: 0.65 + rnd() * 0.3,
  }));
  const writeRep = (rep, shift, always) => {
    for (const ev of events) {
      if (!always && rnd() < 0.15) continue;
      const s = rep * motifLen + ev.off;
      if (s >= total) return;
      const bar = Math.floor(s / 16);
      const raw = clampIdx(ev.idx + shift);
      const idx = ev.strong ? snapToChord(raw, bar) : raw;
      melody[s] = [{ midi: win[idx], len: ev.len, vel: Math.max(0.4, Math.min(1, ev.vel + rnd() * 0.1 - 0.05)) }];
    }
  };
  // arc: the shifts walk a phrase-length contour (rise, answer, fall, dip)
  // instead of flipping coins, so the four bars read as one gesture; a rep's
  // shift comes from the bar it lands in. hook keeps the coin flips.
  const contour = char === "arc" ? pickFrom([[0, 1, 2, 3], [0, 2, 1, 0], [3, 2, 1, 0], [0, -1, 1, 0]]) : null;
  const cscale = contour && rnd() < 0.4 ? 2 : 1;
  const shiftFor = (rep) => (contour ? contour[Math.floor((rep * motifLen) / 16) % 4] * cscale : pickW(MOTIF_SHIFTS));
  const gapEff = contour ? gap * 0.8 : gap;
  writeRep(0, contour ? shiftFor(0) : 0, true);
  for (let rep = 1; rep * motifLen < total; rep++) {
    if (rnd() < gapEff) continue;
    writeRep(rep, shiftFor(rep), false);
  }
  // Never a dud: if the gaps ate too much, the motif answers itself.
  if (melody.filter(Boolean).length < 3) writeRep(Math.floor(total / 2 / motifLen), contour ? shiftFor(0) : 0, true);
  return melody;
}

// Bass behaviors, weighted per groove: root-quarters with pickups (the old
// default), offbeat 8ths (house), a drone (halftime weight), octave bounce.
// steps: the loop this lane will actually play (12 for the bass polymeter).
// Generating on the true grid — not writing 16 and truncating — keeps every
// note audible and lands the drone halves inside the cycle.
function magicBass(vibe, steps = 16) {
  // The key's own tonic, in the bass window. This used to be "the lowest
  // scale note at or above the base", which is the tonic only in keys whose
  // scale holds that C: in D major it was C#, and the drone pedaled the
  // leading tone under every chord.
  const tonic = curKey + 12 * Math.ceil((Math.max(BASS_FLOOR, vibe.bassBase || 0) - curKey) / 12);
  const notes = scaleNotes(tonic, 12);
  const root = notes[0];
  const fifth = notes[Math.min(4, notes.length - 1)];
  // A one-bar lane phases against the progression and can't follow it, so
  // it pedals: the tonic and its fifth sit under every chord a mode deals
  // (the root or fifth of I, the third or seventh of vi and iii, the fifth
  // or ninth of IV). Its "roots" line used to pick any of the lowest five
  // scale tones at random, which put the second and fourth degrees under
  // chords they clash with.
  const low = [root, root, fifth, root + 12];
  const bass = new Array(16).fill(null);
  // A 12-step lane can't follow a 16-step kick; the locked player plays roots.
  const style = vibe.bassStyle || pickW(GROOVES[vibe.groove].bass);
  const behavior = style === "lock" ? "roots" : style;
  if (behavior === "drone") {
    const half = Math.floor(steps / 2);
    bass[0] = [{ midi: root, len: half, vel: 0.9 }];
    bass[half] = [{ midi: rnd() < 0.3 ? root + 12 : root, len: steps - half, vel: 0.85 }];
  } else if (behavior === "offbeat8") {
    for (let s = 2; s < steps; s += 4) {
      bass[s] = [{ midi: rnd() < 0.25 ? fifth : root, len: 2, vel: 0.85 + rnd() * 0.1 }];
    }
  } else if (behavior === "bounce") {
    for (let s = 0; s < steps; s += 2) {
      if (rnd() < 0.2) continue;
      bass[s] = [{ midi: s % 4 === 2 ? root + 12 : root, len: 2, vel: (s % 4 === 0 ? 0.9 : 0.75) + rnd() * 0.1 }];
    }
    if (!bass[0]) bass[0] = [{ midi: root, len: 2, vel: 0.9 }];
  } else {
    const pickLow = () => pickFrom(low);
    for (let s = 0; s < steps; s += 4) {
      if (rnd() < 0.8) bass[s] = [{ midi: pickLow(), len: 4, vel: 0.9 }];
    }
    if (!bass.some(Boolean)) bass[0] = [{ midi: pickLow(), len: 4, vel: 0.9 }];
    // Syncopation: a short pickup on the "and" — the held note underneath
    // gets cut short so the low end never doubles up.
    for (const s of [6, steps - 2]) {
      if (rnd() < 0.45 && !bass[s]) {
        const held = bass[s - 2]?.[0];
        if (held) held.len = 2;
        bass[s] = [{ midi: pickLow(), len: 2, vel: 0.7 + rnd() * 0.15 }];
      }
    }
  }
  return bass;
}

// The follow bass: a progression-length lane (steps = bars x 16) whose
// per-bar root IS the bar's chord root, with a walking pickup toward the
// NEXT bar's root some of the time - the changes played, not pedaled.
// Multi-bar lanes made this rollable in data; before them the one-bar
// loop structurally couldn't track the progression (D18's deferral).
// `kick` is the scene's kick lane, for the locked player; `style` overrides
// the song's hired bass player (the B side's energy move).
function magicBassFollow(vibe, harmony, kick = null, style = null) {
  const bars = harmony.length;
  const lane = new Array(bars * 16).fill(null);
  const win = scaleNotes(Math.max(BASS_FLOOR, vibe.bassBase || 0), 12);
  const n12b = (v) => ((v % 12) + 12) % 12;
  const noteFor = (b, i) => {
    const pcs = harmonyChord(normalizeHarmonyEntry(harmony[b])).pcs;
    const pc = n12b(pcs[Math.min(i, pcs.length - 1)]);
    const cands = win.filter((m) => n12b(m) === pc);
    // A borrowed bar's tones aren't in the diatonic window — place the true
    // pc just above the window floor instead of pedaling the scale tonic
    // under a violet chord (pre-D13 this fallback could never fire).
    return cands.length ? cands[0] : win[0] + ((pc - n12b(win[0]) + 12) % 12);
  };
  const rootFor = (b) => noteFor(b, 0);
  // The bar chord's fifth (pcs[2] in every stored shape), voiced above the
  // root where the window allows — the same 25% color magicBass gives its
  // offbeat 8ths, which the D21 rewrite dropped from the branch most rolls
  // actually play.
  const fifthFor = (b) => {
    const root = rootFor(b);
    const fifth = noteFor(b, 2);
    return win.find((m) => m > root && n12b(m) === n12b(fifth)) ?? fifth;
  };
  let behavior = style || vibe.bassStyle || pickW(GROOVES[vibe.groove].bass);
  if (behavior === "lock" && !kick?.some((v) => v > 0)) behavior = "roots";
  for (let b = 0; b < bars; b++) {
    const root = rootFor(b);
    const at = b * 16;
    if (behavior === "lock") {
      // The bass plays WITH the kick (D34): a note on every kick of the bar,
      // held until the next one (a beat at most), the bar's root on the
      // downbeat and a fifth or the octave up now and then after it — the
      // funk, trap-808 and garage habit of one low-end rhythm instead of two.
      // The dice used to write the bass without looking at the drums: under
      // a syncopated kick, 70% of bass notes landed off it.
      const hits = [];
      for (let s = 0; s < 16; s++) if (kick[(at + s) % kick.length] > 0) hits.push(s);
      if (hits[0] !== 0) hits.unshift(0);
      hits.forEach((s, k) => {
        const next = k + 1 < hits.length ? hits[k + 1] : 16;
        const kv = kick[(at + s) % kick.length] || 0.9;
        const color = s === 0 ? 1 : rnd();
        const midi = color < 0.15 ? fifthFor(b) : color < 0.27 ? root + 12 : root;
        lane[at + s] = [{ midi, len: Math.max(1, Math.min(4, next - s)), vel: 0.75 + 0.2 * kv }];
      });
    } else if (behavior === "drone") {
      lane[at] = [{ midi: root, len: 8, vel: 0.9 }];
      lane[at + 8] = [{ midi: rnd() < 0.3 ? root + 12 : root, len: 8, vel: 0.85 }];
    } else if (behavior === "offbeat8") {
      for (let s = 2; s < 16; s += 4) lane[at + s] = [{ midi: rnd() < 0.25 ? fifthFor(b) : root, len: 2, vel: 0.85 + rnd() * 0.1 }];
    } else if (behavior === "bounce") {
      for (let s = 0; s < 16; s += 2) {
        if (rnd() < 0.2) continue;
        lane[at + s] = [{ midi: s % 4 === 2 ? root + 12 : root, len: 2, vel: (s % 4 === 0 ? 0.9 : 0.75) + rnd() * 0.1 }];
      }
      if (!lane[at]) lane[at] = [{ midi: root, len: 2, vel: 0.9 }];
    } else {
      lane[at] = [{ midi: root, len: 4, vel: 0.9 }];
      if (rnd() < 0.6) lane[at + 8] = [{ midi: root, len: 4, vel: 0.85 }];
      if (rnd() < 0.45) lane[at + 14] = [{ midi: rnd() < 0.5 ? rootFor((b + 1) % bars) : root, len: 2, vel: 0.7 + rnd() * 0.15 }];
    }
  }
  return lane;
}

// The drum roll itself, shared by the transport dice and the drum editor's
// own 🎲 (which used to spray fixed densities over one flat rock template no
// archetype plays): one archetype bar, tiled with a fresh velocity breath
// per bar, a hat lift into the turnaround some rolls, and a real fill at the
// end of the LAST bar when the phrase has one to fill toward — on a one-bar
// loop a repeating fill isn't a fill. Voices the archetype sits out come
// back zero-filled, so every lane is playable data at bars*16 steps.
export function rollDrumPhrase(bars = 4, groove = null) {
  const g = GROOVES[groove] ? groove : pickW(Object.entries(GROOVES).map(([name, gr]) => [name, gr.weight]));
  const oneBar = GROOVES[g].drums();
  oneBar.kick[0] = Math.max(oneBar.kick[0], 0.95); // the downbeat anchor, always
  // An improv archetype re-deals the whole kit each bar — the reference
  // drummer played 53 distinct bars out of 56 (DESIGN-VILLAIN §2); a tiled
  // bar cannot say that. Everyone else keeps the tile + velocity breath.
  const barKits = Array.from({ length: bars }, (_, b) =>
    (b && GROOVES[g].improv ? GROOVES[g].drums() : oneBar));
  const total = bars * 16;
  const drums = {};
  for (const v of DRUM_VOICES) {
    drums[v] = new Array(total).fill(0);
    for (let b = 0; b < bars; b++) {
      const src = barKits[b][v];
      if (!src) continue;
      for (let st = 0; st < 16; st++) {
        const vel = src[st];
        drums[v][b * 16 + st] = vel > 0 ? Math.max(0.05, Math.min(1, vel + (b && src === oneBar[v] ? rnd() * 0.08 - 0.04 : 0))) : 0;
      }
    }
  }
  if (rnd() < 0.4) {
    drums.hat[total - 2] = Math.max(drums.hat[total - 2], 0.45 + rnd() * 0.1);
    drums.hat[total - 1] = Math.max(drums.hat[total - 1], 0.6 + rnd() * 0.15);
  }
  if (bars >= 2 && rnd() < 0.6) {
    // The last-bar fill: snare pickups walking in, hats opening under them,
    // and half the time the kick steps aside for the last beat.
    const at = total - 4;
    drums.snare[at] = Math.max(drums.snare[at], 0.45 + rnd() * 0.1);
    drums.snare[at + 2] = Math.max(drums.snare[at + 2], 0.6 + rnd() * 0.15);
    if (rnd() < 0.5) drums.snare[at + 3] = 0.75 + rnd() * 0.15;
    for (let st = at; st < total; st++) drums.hat[st] = Math.max(drums.hat[st], 0.35 + (st - at) * 0.12);
    if (rnd() < 0.5) for (let st = at + 1; st < total; st++) drums.kick[st] = 0;
  }
  return drums;
}

// A rolled ride, spoken in the same motion lanes the sound sheet records
// (values are the lane's 0..1 normalization of the -30..0 dB send range).
// Every shape is phrased against the four-bar loop: flat until bar 4 for the
// throw and the lift, one long opening for the bloom. Peaks are capped where
// the send starts to wash (the returns are highpassed and ride the kick
// duck, so even the caps stay clean).
const laneOf = (db) => Math.max(0, Math.min(1, (db + 30) / 30));
function rideLanes(vibe) {
  const lane = new Array(64).fill(0);
  const barFour = (base, peak) => {
    for (let i = 0; i < 64; i++) lane[i] = i < 48 ? base : base + (peak - base) * ((i - 48) / 15);
  };
  if (vibe.ride === "throw") {
    // the melody's echo swells through bar 4 into the turnaround
    const base = laneOf(vibe.wet?.melody?.echo ?? -30);
    barFour(base, Math.min(0.85, Math.max(base + 0.3, 0.55)));
    return { melody: { echo: lane } };
  }
  if (vibe.ride === "drumlift") {
    // the room opens under the drums through the fill bar
    const base = laneOf(vibe.wet?.drums?.verb ?? -30);
    barFour(base, Math.min(0.6, Math.max(base + 0.25, 0.45)));
    return { drums: { verb: lane } };
  }
  // bloom: the pad's room opens across the whole phrase, resets at the top
  const base = laneOf(vibe.wet?.harmony?.verb ?? -30);
  const peak = Math.min(0.8, base + 0.22);
  for (let i = 0; i < 64; i++) lane[i] = base + (peak - base) * (i / 63);
  return { harmony: { verb: lane } };
}

export function makeMagicScene(vibe) {
  // Tolerate no vibe (fresh roll) and pre-vibe or trimmed song.vibe shapes
  // from older saves — anything that can't drive the generators re-rolls.
  if (!GROOVES[vibe?.groove] || vibe.melodyBase == null) vibe = rollVibe();
  // Every roll is a four-bar phrase (D21): the drum roll carries the tiling,
  // the breath, and the bar-4 fill. The treadmill dies here.
  const drums = rollDrumPhrase(4, vibe.groove);
  const harmony = magicHarmony(vibe);
  // The bass walks the changes on every roll now; polymeter keeps the old
  // one-bar behaviors (a 12-step phase and a 4-bar walk can't share a lane),
  // generated on the 12-step grid they'll actually loop.
  const bass = vibe.polymeter === "bass" ? magicBass(vibe, 12) : magicBassFollow(vibe, harmony, drums.kick);
  const melody = vibe.polymeter === "melody" ? magicMelody(vibe, harmony, 1, 12) : magicMelody(vibe, harmony);
  const scene = makeScene(harmony, drums, melody, bass, vibe.ride ? rideLanes(vibe) : null);
  scene.steps.drums = 64;
  scene.steps.bass = vibe.polymeter === "bass" ? 12 : harmony.length * 16;
  scene.steps.melody = vibe.polymeter === "melody" ? 12 : 64;
  scene.tag = "✨";
  scene.harmonyOct = vibe.harmonyOct;
  return scene;
}

// The B side: the same song idea with the furniture moved — a fresh motif in
// the same register (the vibe carries it), new changes from the same band,
// and the energy moved one way on purpose. Same key, same groove: somewhere
// to GO once the A loop lands, dealt with every roll (D34).
//
// The energy moves together. A breakdown thins the drums and the bass player
// settles (toward the drone); a lift busies the drums and the bass drives
// (toward the bounce). They used to move independently: the drums coin-
// flipped thin or busy while the bass re-hired a different player at random,
// so a B could thin its drums under a busier bass than A's.
const BASS_ENERGY = { drone: 0, roots: 1, lock: 2, offbeat8: 2, bounce: 3 };
function movedStyle(vibe, dir) {
  const style = vibe.bassStyle;
  if (!(style in BASS_ENERGY)) return null;
  const moves = GROOVES[vibe.groove].bass.filter(([st]) => (BASS_ENERGY[st] - BASS_ENERGY[style]) * dir > 0);
  return moves.length ? pickW(moves) : style;
}
const entryKey = (e) => JSON.stringify(normalizeHarmonyEntry(e));
function makeVariationScene(a, vibe) {
  const b = cloneScene(a);
  b.tag = "✨b";
  // A dealt B scene MOVES (D27, builder's live verdict): fresh changes
  // from the same band, never the same four chords wearing a new hat.
  // One redraw if the deck hands back the identical line.
  const same = (x, y) => x.length === y.length && x.every((e, i) => entryKey(e) === entryKey(y[i]));
  let line = magicHarmony(vibe);
  if (same(line, a.harmony)) line = magicHarmony(vibe);
  // And it departs: a line that opens on A's opening root (whatever its
  // color — i9 and i are the same arrival) starts on its first other chord
  // instead: the same loop heard from another bar, so it keeps its own voice
  // leading, and its old opener now closes it, leading back home into A.
  // 70% of lines open on the tonic, so this is the common case: before it,
  // 47% of B sides opened exactly where A did.
  const rootOf = (e) => harmonyChord(normalizeHarmonyEntry(e)).pcs[0] % 12;
  const home = rootOf(a.harmony[0]);
  if (rootOf(line[0]) === home) {
    const k = line.findIndex((e) => rootOf(e) !== home);
    if (k > 0) line = [...line.slice(k), ...line.slice(0, k)];
  }
  b.harmony = line.map(normalizeHarmonyEntry);
  const lift = rnd() < 0.5;
  if (!lift) {
    // breakdown: drop the clap, pull the hats back
    b.drums.clap.fill(0);
    b.drums.hat = b.drums.hat.map((v, s) => (s % 2 === 1 ? 0 : v * 0.85));
  } else {
    // lift: ghost hats fill the gaps, one extra kick late in the bar
    const ghosts = euclid(16, rint(9, 11), rint(0, 2));
    b.drums.hat = b.drums.hat.map((v, s) => v || (ghosts[s % 16] ? 0.3 + rnd() * 0.1 : 0));
    const extra = rnd() < 0.5 ? 10 : 14;
    for (let bar = 0; bar * 16 < b.drums.kick.length; bar++) {
      if (!b.drums.kick[bar * 16 + extra]) b.drums.kick[bar * 16 + extra] = 0.7;
    }
  }
  // The bass walks the NEW changes over the NEW drums — the old lane under a
  // new progression played wrong roots. Polymeter basses keep their cycle.
  if (vibe.polymeter !== "bass") {
    b.bass = normalizeNoteLane(magicBassFollow(vibe, b.harmony, b.drums.kick, movedStyle(vibe, lift ? 1 : -1)));
    b.steps.bass = b.harmony.length * 16;
  }
  b.melody = normalizeNoteLane(vibe.polymeter === "melody"
    ? magicMelody(vibe, b.harmony, 1, 12) : magicMelody(vibe, b.harmony));
  return b;
}

export function cloneScene(scene) {
  const cloned = makeScene(scene.harmony, scene.drums, scene.melody, scene.bass, scene.motion, scene.steps);
  cloned.harmonyRate = scene.harmonyRate === 2 ? 2 : 1;
  cloned.launch = cloneLaunch(scene.launch);
  cloned.harmonyOct = scene.harmonyOct || 0;
  return cloned;
}

// One clip back to nothing, at the shape a new blank clip has: every bar of
// it, its ride, its length and its launch settings.
export function emptyClip(scene, track) {
  if (track === "harmony") {
    scene.harmony = [];
    scene.harmonyRate = 1;
    scene.harmonyOct = 0;
  } else {
    if (track === "drums") for (const v of DRUM_VOICES) scene.drums[v] = normalizeDrumLane();
    else scene[track] = normalizeNoteLane();
    scene.steps = { ...normalizeSteps(scene.steps), [track]: 16 };
  }
  if (scene.motion) delete scene.motion[track];
  ensureLaunchSettings(scene)[track] = defaultLaunch(track);
}

// Trade one track's clips between two scenes, with everything that makes them
// sound as they did: the notes and their length, the ride, the launch settings,
// and for chords the two-to-a-bar rate and the octave.
export function swapClips(a, b, track) {
  for (const sc of [a, b]) {
    ensureLaunchSettings(sc);
    sc.steps = normalizeSteps(sc.steps);
    sc.motion ||= {};
  }
  const swap = (x, y, key) => {
    const kept = x[key];
    x[key] = y[key];
    y[key] = kept;
  };
  swap(a, b, track);
  swap(a.launch, b.launch, track);
  swap(a.motion, b.motion, track);
  if (track === "harmony") {
    swap(a, b, "harmonyRate");
    swap(a, b, "harmonyOct");
  } else swap(a.steps, b.steps, track);
  for (const sc of [a, b]) if (!sc.motion[track]) delete sc.motion[track];
}

// The piano roll's own 🎲: a fresh line from the player this song hired, over
// the chords this clip will sound under, at the clip's own length. It used to
// scatter random scale notes that never looked at the chords.
export function rollLine(scene, track, vibe = null) {
  const v = GROOVES[vibe?.groove] && vibe.melodyBase != null ? vibe : rollVibe();
  const steps = stepsFor(scene, track);
  const bars = Math.max(1, Math.ceil(steps / 16));
  const perBar = Array.from({ length: bars }, (_, b) => (scene.harmony?.length ? scene.harmony[harmonyIndexAt(scene, b)] : 0));
  if (track === "melody") return normalizeNoteLane(magicMelody(v, perBar, bars, steps));
  // A lane shorter than the progression can't walk it, so it pedals.
  const walks = steps >= 16 && bars >= clipLengthBars(scene, "harmony");
  const line = walks
    ? magicBassFollow(v, perBar, scene.drums?.kick, pickW(GROOVES[v.groove].bass))
    : magicBass({ ...v, bassStyle: null }, Math.min(16, steps));
  const out = Array.from({ length: steps }, (_, s) => line[s % line.length]);
  // Never dead air: a two-step loop has no offbeat for an offbeat player.
  if (!out.some(Boolean)) out[0] = magicBass({ ...v, bassStyle: "drone" }, 16)[0];
  return normalizeNoteLane(out);
}

// Chord tones climbing in 8ths, each half bar starting over on the chord that
// sounds there: root, third, fifth, then the seventh or the root on top.
export function arpLine(scene, track, steps) {
  const lane = new Array(steps).fill(null);
  for (let s = 0; s < steps; s += 2) {
    const entry = scene.harmony?.length ? scene.harmony[harmonyIndexAt(scene, Math.floor(s / 16), s % 16)] : 0;
    const tones = [];
    let floor = track === "bass" ? 36 : 60; // C2, C4
    for (const pc of harmonyChord(entry).pcs.slice(0, 4)) {
      const midi = floor + ((((pc - floor) % 12) + 12) % 12);
      tones.push(midi);
      floor = midi + 1;
    }
    if (tones.length < 4) tones.push(tones[0] + 12);
    lane[s] = [{ midi: tones[(s / 2) % 4], len: 2, vel: s % 8 === 0 ? 0.9 : 0.8 }];
  }
  return normalizeNoteLane(lane);
}

// The whole song to another key or scale, by degree: the third stays the
// third. In a new key that's a plain transposition; in a new scale the third
// of C major (E) becomes the third of C minor (E flat) and still sits on its
// chord, where snapping to the nearest note above handed it an F. It covers
// every bar of every lane, and undoes itself exactly on the way back.
//
// `keep` names lanes whose numbers aren't pitches (chops), which stay put.
export function moveKey(song, key, scale, { keep = [] } = {}) {
  const from = SCALES[song.scale] || SCALES.major;
  const fromKey = song.key;
  const delta = key - fromKey;
  song.key = ((key % 12) + 12) % 12;
  song.scale = SCALES[scale] ? scale : song.scale;
  const to = SCALES[song.scale];
  setScaleContext(song.key, song.scale);
  const degreeOf = (pc) => from.indexOf((((pc - fromKey) % 12) + 12) % 12);
  // A note from outside the scale has no degree to follow; it moves by the
  // same distance and lands on the nearest note the grid can show.
  const move = (midi) => {
    const d = degreeOf(midi);
    return d < 0 ? snapToScale(midi + delta) : midi + delta + to[d] - from[d];
  };
  for (const sc of song.scenes) {
    for (const track of ["bass", "melody"]) {
      if (keep.includes(track)) continue;
      sc[track] = sc[track].map((slot) => {
        const seen = new Set();
        const notes = noteSlot(slot)
          .map((n) => ({ ...n, midi: move(n.midi) }))
          .filter((n) => !seen.has(n.midi) && seen.add(n.midi));
        return notes.length ? notes : null;
      });
    }
    // Stored degrees follow by themselves. A stored stack (a 7th, a slash
    // chord) made of scale tones follows the same way, tone by tone, so I7
    // stays the I7 of the new scale. A borrowed chord isn't in the scale to
    // begin with: it rides the transposition, so a flat VI stays a flat VI.
    sc.harmony = sc.harmony.map((e) => {
      if (typeof e === "number") return e;
      const degrees = e.pcs.map(degreeOf);
      const diatonic = degrees.every((d) => d >= 0);
      const pcs = e.pcs.map((p, i) => (((diatonic ? song.key + to[degrees[i]] : p + delta) % 12) + 12) % 12);
      return { ...e, pcs };
    });
  }
}

// --- Scale helpers for the piano roll (current key + scale) ---
// Notes spell like the key spells: in-scale pitches wear their degree letter
// (E♯4 in F♯ major sits in E's octave), visitors take the signature side.
export function noteName(m) {
  const p = ((m % 12) + 12) % 12;
  const deg = SPELLED.find((s) => s.pc === p);
  if (deg) return deg.name + (Math.floor((m - deg.acc) / 12) - 1);
  return spellScalePc(p) + (Math.floor(m / 12) - 1);
}

const scaleSet = () => new Set(SCALES[curScale].map((o) => (((curKey + o) % 12) + 12) % 12));

// Ascending in-scale MIDI notes at/above baseMidi (bottom row first).
export function scaleNotes(baseMidi, rows) {
  const set = scaleSet();
  const out = [];
  let m = baseMidi;
  while (out.length < rows && m < 128) {
    if (set.has(((m % 12) + 12) % 12)) out.push(m);
    m++;
  }
  return out;
}

// Nudge a MIDI note to the nearest in-scale pitch.
export function snapToScale(midi) {
  const set = scaleSet();
  for (let off = 0; off < 12; off++) {
    if (set.has((((midi + off) % 12) + 12) % 12)) return midi + off;
    if (set.has((((midi - off) % 12) + 12) % 12)) return midi - off;
  }
  return midi;
}

export const ARRANGE_TRACKS = ["harmony", "drums", "bass", "melody"];
export const LAUNCH_MODES = ["loop", "oneshot"];
export const FOLLOW_ACTIONS = ["none", "next", "prev", "random"];

export function defaultLaunch(track = "drums") {
  return {
    mode: "loop",
    follow: "none",
    followBars: track === "harmony" ? 4 : 1,
  };
}

function cloneLaunch(launch = {}) {
  return Object.fromEntries(ARRANGE_TRACKS.map((track) => [track, { ...defaultLaunch(track), ...(launch[track] || {}) }]));
}

export function ensureLaunchSettings(scene) {
  if (!scene.launch) scene.launch = {};
  for (const track of ARRANGE_TRACKS) {
    scene.launch[track] = { ...defaultLaunch(track), ...(scene.launch[track] || {}) };
    if (!LAUNCH_MODES.includes(scene.launch[track].mode)) scene.launch[track].mode = "loop";
    if (!FOLLOW_ACTIONS.includes(scene.launch[track].follow)) scene.launch[track].follow = "none";
    scene.launch[track].followBars = Math.max(1, Math.min(16, scene.launch[track].followBars | 0 || defaultLaunch(track).followBars));
  }
  return scene.launch;
}

export function clipLaunch(scene, track) {
  return ensureLaunchSettings(scene)[track];
}

// A clip's natural length in whole bars - the phrase arithmetic the session
// transport wraps on. For a long time this said 1 for every non-harmony
// track, which quietly capped session playback of D19's multi-bar lanes at
// their first bar: the editor paged four bars, the arrangement played four
// bars, and the session grid looped bar one forever (measured,
// .tmp/pa-phrase-probe.mjs: 9 s of a 64-step drum lane sounded only step 0).
// Harmony counts bars, not entries - at two chords per bar, eight entries
// are four bars, and saying 8 made rate-2 pies fill at half speed and made
// queued launches wait out a phantom eight-bar phrase.
export function clipLengthBars(scene, track) {
  if (track === "harmony") {
    const rate = scene.harmonyRate === 2 ? 2 : 1;
    return Math.max(1, Math.ceil((scene.harmony?.length || 0) / rate));
  }
  return Math.max(1, Math.ceil(stepsFor(scene, track) / 16));
}

// The cold open leans familiar: majors and minors carry half the rolls, the
// friendly modes keep a real presence, and the exotic ends of the deck —
// lydian's ♯4 and phrygian's ♭2 — stay in rotation but land less often.
const SCALE_WEIGHTS = { major: 24, minor: 24, dorian: 16, mixolydian: 16, lydian: 12, phrygian: 8 };

export function makeSong() {
  // Randomize key and scale on each fresh load — pairs well with Magic scenes
  const key = Math.floor(Math.random() * 12);
  let scale = pickW(SCALE_NAMES.map((n) => [n, SCALE_WEIGHTS[n] ?? 12]));
  setScaleContext(key, scale);
  // One vibe per song: tempo, pocket, and space come from the same roll the
  // patterns do, so the parts agree on what kind of thing they're playing.
  const vibe = rollVibe();
  // A hired band brings its home turf: an archetype with scale weights
  // re-rolls the mode toward them (the vamp leans dorian 3-to-1), before
  // any scene is dealt — coherent hires, per the selection-beats-
  // processing finding. Key stays put; only the mode moves.
  const gs = GROOVES[vibe.groove]?.scales;
  if (gs) {
    scale = pickW(Object.entries(gs));
    setScaleContext(key, scale);
  }
  const s = makeMagicScene(vibe);
  // Every roll deals A and B, and both loop until you move (D34). The vamp
  // used to deal a four-scene record instead — A, a drumless interlude, a
  // variation and a one-shot pedal outro, chained by NEXT follow actions
  // (DESIGN-VILLAIN V-C) — so one roll in eight filled the grid with badges
  // and walked off on its own, and a backing track stopped after 32 bars.
  // Form is the player's to make: every clip still takes follow actions on a
  // long-press.
  const scenes = [s, makeVariationScene(s, vibe)];
  const gs2 = GROOVES[vibe.groove];
  // Place at least 4 bars on the timeline: content loops inside a placed
  // clip, but the timeline itself has a 4-bar floor — a 1-bar vamp placed
  // at its own length would export as one bar of music and three of silence.
  const len = Math.max(4, s.harmony.length);
  // The drag kick (DESIGN-VILLAIN V-D): a third of the reference's kicks
  // sit 65-130 ms behind the beat; the playable half of that pocket is a
  // fixed per-lane lag, rolled per song, absent for everyone else.
  const laneNudge = gs2?.dragKick
    ? { kick: Math.round(gs2.dragKick[0] + rnd() * (gs2.dragKick[1] - gs2.dragKick[0])) }
    : {};
  return {
    tempo: vibe.tempo,
    key,
    scale,
    trackSwing: {},
    laneNudge,
    // The whole vibe rides the song: the app side finishes the roll from it
    // (kit, wet sends), and any later scene generated for this song — the
    // session Magic button included — reuses the same roll.
    vibe,
    scenes,
    // Arrangement: per track, clips placed on the bar timeline. Each references
    // a scene's clip for that track (start + length in bars) — Ableton's model
    // of dragging Session clips into the linear timeline.
    arrangement: {
      harmony: [{ scene: 0, start: 0, len }],
      drums: [{ scene: 0, start: 0, len }],
      bass: [{ scene: 0, start: 0, len }],
      melody: [{ scene: 0, start: 0, len }],
    },
    // Performance mutes: per track, 1 at bar index b silences that track's bar
    // in arrangement playback and every export. Written bar-quantized by
    // session record — M/S moves during a take are part of the performance.
    mutes: {},
    loop: { on: false, start: 0, len: 4 },
    swing: vibe.swing, // global groove, rolled inside the archetype's pocket
    humanize: vibe.humanize || 0, // per-hit timing drift, 0..1 — the FEEL slider starts where the roll put it
  };
}

// Where a playing track (sceneAfter) or a waiting launch (queueAfter) ends up
// when the scene list changes. `to` maps an old index to its new one, -1 for a
// scene that's gone. A playing track stays on something that exists; a launch
// of a scene that's gone is dropped. -1 in means "nothing", and stays so.
export function sceneAfter(song, i, to) {
  if (!(i >= 0)) return -1;
  const j = to(i);
  return Math.max(0, Math.min(song.scenes.length - 1, j < 0 ? i : j));
}
export function queueAfter(song, i, to) {
  const j = i >= 0 ? to(i) : -1;
  return j >= 0 && j < song.scenes.length ? j : -1;
}

// The one gate a song from outside passes: a file, a MIDI import, an autosave.
// Whatever it holds, what comes out is a song the app can draw and play:
// numbers in range, names from our own lists, clips that point at scenes that
// exist. Older songs lack fields; they get the defaults.
export const TEMPO_MIN = 40;
export const TEMPO_MAX = 220;
const MAX_ARRANGE_BARS = 1024;
export function normalizeSong(raw) {
  if (!raw || typeof raw !== "object" || !Array.isArray(raw.scenes) || !raw.scenes.length || !raw.scenes.every((sc) => sc && typeof sc === "object")) {
    throw new Error("Not a valid Noodles project.");
  }
  const s = structuredClone(raw);
  const num = (v, fallback, lo, hi) => {
    const n = v === null || v === "" ? NaN : Number(v);
    return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : fallback;
  };
  const int = (...a) => Math.round(num(...a));
  const obj = (v) => (v && typeof v === "object" && !Array.isArray(v) ? v : {});
  s.tempo = int(s.tempo, 92, TEMPO_MIN, TEMPO_MAX);
  s.key = ((int(s.key, 0, -1200, 1200) % 12) + 12) % 12;
  if (!Object.hasOwn(SCALES, s.scale)) s.scale = "major";
  s.swing = num(s.swing, 0, 0, 1);
  s.humanize = num(s.humanize, 0, 0, 1);
  s.scenes.forEach((sc, i) => {
    normalizeScene(sc);
    ensureLaunchSettings(sc);
    sc.tag = freeTag(s.scenes.slice(0, i), typeof sc.tag === "string" && sc.tag ? sc.tag.slice(0, 12) : SCENE_TAGS[i % SCENE_TAGS.length]);
  });
  const arrangement = obj(s.arrangement);
  s.arrangement = Object.fromEntries(
    ARRANGE_TRACKS.map((t) => [
      t,
      (Array.isArray(arrangement[t]) ? arrangement[t] : [])
        .filter((c) => s.scenes[c?.scene] && Number.isInteger(c.scene) && num(c.start, -1, -1, 1e9) >= 0 && Math.round(c.start) < MAX_ARRANGE_BARS && num(c.len, 0, 0, 1e9) >= 1)
        .map((c) => {
          const start = Math.round(c.start);
          const off = int(c.off, 0, 0, MAX_ARRANGE_BARS);
          return { scene: c.scene, start, len: Math.min(MAX_ARRANGE_BARS - start, Math.round(c.len)), ...(off ? { off } : {}) };
        }),
    ])
  );
  const loop = obj(s.loop);
  const start = int(loop.start, 0, 0, MAX_ARRANGE_BARS - 1);
  s.loop = { on: !!loop.on, start, len: int(loop.len, 4, 1, MAX_ARRANGE_BARS - start) };
  const numbers = (map, lo, hi) => Object.fromEntries(Object.entries(obj(map)).filter(([, v]) => v !== null && Number.isFinite(Number(v))).map(([k, v]) => [k, num(v, 0, lo, hi)]));
  s.trackSwing = numbers(s.trackSwing, 0, 1);
  s.laneNudge = numbers(s.laneNudge, -250, 250);
  const mutes = obj(s.mutes);
  s.mutes = Object.fromEntries(
    ARRANGE_TRACKS.filter((t) => Array.isArray(mutes[t])).map((t) => [t, Array.from(mutes[t].slice(0, MAX_ARRANGE_BARS), (v) => (v ? 1 : 0))])
  );
  return s;
}

export function arrangeLength(song) {
  let max = 4;
  for (const t of ARRANGE_TRACKS)
    for (const c of song.arrangement[t]) max = Math.max(max, c.start + c.len);
  return max;
}

// The session grid written out as an arrangement, for rendering what the grid
// plays. `rows` are scene picks per track (-1 = silent), in order; each row
// runs `times` loops of its longest clip, and shorter ones loop under it just
// as they do live. A one-shot plays once. Follow actions are a performance,
// so they stay out of it.
export function gridArrangement(song, rows, times = 1) {
  const arrangement = Object.fromEntries(ARRANGE_TRACKS.map((t) => [t, []]));
  let at = 0;
  for (const row of rows) {
    const tracks = ARRANGE_TRACKS.filter((t) => song.scenes[row[t]]);
    const once = Math.max(1, ...tracks.map((t) => clipLengthBars(song.scenes[row[t]], t)));
    for (const t of tracks) {
      const sc = song.scenes[row[t]];
      const len = clipLaunch(sc, t).mode === "oneshot" ? clipLengthBars(sc, t) : once * times;
      arrangement[t].push({ scene: row[t], start: at, len });
    }
    at += once * times;
  }
  return { arrangement, bars: Math.max(1, at) };
}

// The clip sounding at a bar. Where clips overlap, the later one in the list
// wins, because that's the one drawn on top: what you see is what you hear.
export function clipAt(song, track, bar) {
  return song.arrangement[track].findLast((c) => bar >= c.start && bar < c.start + c.len) || null;
}
// How far into its scene a placed clip is at this bar. `off` is where the clip
// starts reading, in bars: a split's right half carries on where the left half
// stopped. Absent on older songs and on clips that start from the top.
export const clipBar = (clip, bar) => bar - clip.start + (clip.off || 0);
