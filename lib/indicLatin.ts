/**
 * Names in Indian scripts written in Latin letters, for the PDFs: jsPDF's
 * fonts only draw Latin-1, and it can't shape Indian scripts even with a font
 * embedded (conjuncts and vowel signs would come out wrong). राहुल शर्मा →
 * Rahul Sharma, પટેલ → Patel.
 *
 * Devanagari, Bengali, Gurmukhi, Gujarati, Odia, Tamil, Telugu, Kannada and
 * Malayalam share one layout (each 128-code-point block lines up with
 * Devanagari), so one table reads them all. It is plain ASCII, without long
 * vowels (आ and अ are both "a"), and drops the silent inherent "a" the way
 * Hindi, Gujarati, Punjabi and Bengali names are usually spelt (कमला → Kamla,
 * not Kamala). Other text passes through unchanged.
 */

const SCRIPTS = [0x0900, 0x0980, 0x0a00, 0x0a80, 0x0b00, 0x0b80, 0x0c00, 0x0c80, 0x0d00];
/** Scripts whose names drop an unwritten "a" (राम is Ram, not Rama). */
const DROPS_SCHWA = new Set([0x0900, 0x0980, 0x0a00, 0x0a80]);

// By offset within the block (Devanagari's code points minus 0x0900).
const CONSONANTS: Record<number, string> = {
  0x15: "k", 0x16: "kh", 0x17: "g", 0x18: "gh", 0x19: "n",
  0x1a: "ch", 0x1b: "chh", 0x1c: "j", 0x1d: "jh", 0x1e: "n",
  0x1f: "t", 0x20: "th", 0x21: "d", 0x22: "dh", 0x23: "n",
  0x24: "t", 0x25: "th", 0x26: "d", 0x27: "dh", 0x28: "n", 0x29: "n",
  0x2a: "p", 0x2b: "ph", 0x2c: "b", 0x2d: "bh", 0x2e: "m",
  0x2f: "y", 0x30: "r", 0x31: "r", 0x32: "l", 0x33: "l", 0x34: "zh", 0x35: "v",
  0x36: "sh", 0x37: "sh", 0x38: "s", 0x39: "h",
  // Precomposed nukta letters (क़ ख़ ग़ ज़ ड़ ढ़ फ़ य़).
  0x58: "q", 0x59: "kh", 0x5a: "g", 0x5b: "z", 0x5c: "r", 0x5d: "rh", 0x5e: "f", 0x5f: "y",
};
/** A consonant followed by a nukta (़). */
const WITH_NUKTA: Record<number, string> = {
  0x15: "q", 0x16: "kh", 0x17: "g", 0x1c: "z", 0x21: "r", 0x22: "rh", 0x2b: "f", 0x2f: "y", 0x32: "l", 0x38: "sh",
};
const VOWELS: Record<number, string> = {
  0x04: "a", 0x05: "a", 0x06: "a", 0x07: "i", 0x08: "i", 0x09: "u", 0x0a: "u", 0x0b: "ri", 0x0c: "li",
  0x0d: "e", 0x0e: "e", 0x0f: "e", 0x10: "ai", 0x11: "o", 0x12: "o", 0x13: "o", 0x14: "au",
  0x60: "ri", 0x61: "li", 0x72: "a",
};
const VOWEL_SIGNS: Record<number, string> = {
  0x3e: "a", 0x3f: "i", 0x40: "i", 0x41: "u", 0x42: "u", 0x43: "ri", 0x44: "ri",
  0x45: "e", 0x46: "e", 0x47: "e", 0x48: "ai", 0x49: "o", 0x4a: "o", 0x4b: "o", 0x4c: "au", 0x62: "li", 0x63: "li",
};
const NUKTA = 0x3c;
const VIRAMA = 0x4d;
/** Consonants written without a vowel: Bengali khanda ta, Malayalam chillus. */
const DEAD_CONSONANTS: Record<number, string> = {
  0x09ce: "t", 0x0d7a: "n", 0x0d7b: "n", 0x0d7c: "r", 0x0d7d: "l", 0x0d7e: "l", 0x0d7f: "k",
};

type Syllable = {
  /** The consonant offsets of the onset; more than one is a cluster (श्र). */
  onset: number[];
  letters: string[];
  /** Written vowel; null = the unwritten "a", "" = none. */
  vowel: string | null;
  /** Anusvara / candrabindu ("n"), or visarga ("h"). */
  coda?: "N" | "h";
};

const scriptOf = (code: number) => SCRIPTS.find((base) => code >= base && code < base + 0x80);

/** One word in one Indian script, as Latin letters. */
function readWord(word: string, dropsSchwa: boolean): string {
  const syllables: Syllable[] = [];
  let joinNext = false; // after a virama: the next consonant joins this cluster
  let double = false; // Gurmukhi addak (ੱ): the next consonant is doubled
  const last = () => syllables[syllables.length - 1];

  const addConsonant = (offset: number, letter: string) => {
    const prev = last();
    if (joinNext && prev && prev.vowel === null) {
      prev.onset.push(offset);
      prev.letters.push(letter);
    } else {
      syllables.push({ onset: double ? [offset, offset] : [offset], letters: double ? [letter, letter] : [letter], vowel: null });
    }
    joinNext = false;
    double = false;
  };

  for (const ch of word) {
    const code = ch.codePointAt(0)!;
    if (code === 0x200c || code === 0x200d) continue; // zero-width (non-)joiners
    if (DEAD_CONSONANTS[code]) {
      addConsonant(-1, DEAD_CONSONANTS[code]);
      last().vowel = "";
      continue;
    }
    if (code === 0x0a70) { // Gurmukhi tippi: a nasal, like the anusvara
      if (last()) last().coda = "N";
      continue;
    }
    if (code === 0x0a71) {
      double = true;
      continue;
    }
    if (code === 0x0a72 || code === 0x0a73) { // Gurmukhi vowel bearers: the vowel sign that follows says the vowel
      syllables.push({ onset: [], letters: [], vowel: null });
      joinNext = false;
      continue;
    }
    const offset = code - scriptOf(code)!;
    const prev = last();
    if (CONSONANTS[offset] !== undefined) addConsonant(offset, CONSONANTS[offset]);
    else if (offset === NUKTA) {
      if (prev?.onset.length) {
        const i = prev.onset.length - 1;
        prev.letters[i] = WITH_NUKTA[prev.onset[i]] ?? prev.letters[i];
      }
    } else if (VOWEL_SIGNS[offset] !== undefined) {
      if (prev && prev.vowel === null) prev.vowel = VOWEL_SIGNS[offset];
      else syllables.push({ onset: [], letters: [], vowel: VOWEL_SIGNS[offset] });
      joinNext = false;
    } else if (offset === VIRAMA) joinNext = true;
    else if (VOWELS[offset] !== undefined) {
      syllables.push({ onset: [], letters: [], vowel: VOWELS[offset] });
      joinNext = false;
    } else if (offset <= 0x02) {
      if (prev) prev.coda = "N";
    } else if (offset === 0x03) {
      if (prev) prev.coda = "h";
    } else if (offset === 0x50) syllables.push({ onset: [], letters: [], vowel: "om" });
    // Anything else (accent marks, length marks, avagraha) is not spelt out.
  }
  // A word ending in a virama ends without a vowel.
  if (joinNext && last()?.vowel === null) last().vowel = "";

  // The unwritten "a" that isn't said, right to left: at the end of a word of
  // more than one syllable, unless it ends in a cluster (Krishna, Mishra);
  // and in the middle between two spoken vowels (Kamla, Rajkumar, Jaspreet).
  const n = syllables.length;
  if (dropsSchwa) {
    for (let i = n - 1; i > 0; i--) {
      const s = syllables[i];
      if (s.vowel !== null || s.onset.length !== 1 || s.coda) continue;
      if (i === n - 1) {
        s.vowel = "";
        continue;
      }
      const before = syllables[i - 1];
      const after = syllables[i + 1];
      const spoken = (x: Syllable) => x.vowel !== "";
      if (spoken(before) && !before.coda && after.onset.length > 0 && spoken(after)) s.vowel = "";
    }
  }

  let out = "";
  syllables.forEach((s, i) => {
    out += s.letters.join("") + (s.vowel ?? (s.onset.length > 0 ? "a" : ""));
    if (s.coda === "h") out += "h";
    if (s.coda === "N") out += /^[pbm]/.test(syllables[i + 1]?.letters[0] ?? "") ? "m" : "n";
  });
  return out.charAt(0).toUpperCase() + out.slice(1);
}

/** `text` with every word in an Indian script written in Latin letters. */
export function indicToLatin(text: string): string {
  let out = "";
  let word = "";
  let wordScript: number | undefined;
  const flush = () => {
    if (word) out += readWord(word, DROPS_SCHWA.has(wordScript!));
    word = "";
    wordScript = undefined;
  };
  for (const ch of text.normalize("NFC")) {
    const code = ch.codePointAt(0)!;
    const script = scriptOf(code);
    const joiner = code === 0x200c || code === 0x200d;
    if (script !== undefined && (code - script >= 0x66 && code - script <= 0x6f)) {
      flush();
      out += String(code - script - 0x66); // digits
    } else if (script !== undefined && (code - script === 0x64 || code - script === 0x65)) {
      flush();
      out += "."; // danda
    } else if (script !== undefined || (joiner && word)) {
      if (script !== undefined && wordScript !== undefined && script !== wordScript) flush();
      word += ch;
      wordScript ??= script;
    } else {
      flush();
      out += ch;
    }
  }
  flush();
  return out;
}
