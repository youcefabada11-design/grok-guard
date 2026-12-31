export interface QuoteLocation {
  /** Offsets into the source text, so `text.slice(start, end)` is the passage as written there. */
  start: number;
  end: number;
  /** 1-based line the passage starts on. */
  line: number;
}

/** Shorter quotes turn up by chance, so they prove nothing. */
const MIN_QUOTE_LENGTH = 8;

const SAME_CHARACTER: Readonly<Record<string, string>> = {
  "‘": "'", "’": "'", "“": '"', "”": '"',
  "‐": "-", "‑": "-", "‒": "-", "–": "-", "—": "-", "−": "-",
  "ﬀ": "ff", "ﬁ": "fi", "ﬂ": "fl", "ﬃ": "ffi", "ﬄ": "ffl",
  "…": "...", "ς": "σ",
  "\u00ad": "", "\u200b": "", "\ufeff": "",
};

/** Letters, marks and digits, except in scripts written without spaces, where a word's edges cannot be seen. */
const WORD = String.raw`(?:(?![\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}])[\p{L}\p{M}\p{N}])+`;
const DIGIT = String.raw`\p{Nd}`;

/**
 * One word or number, with everything that belongs to it: "non-refundable", "can't", "1/2", "22:30", "1 000", "-5",
 * ".5", "<5", "5%". Quoting only part of one of these can change what the source says.
 */
const TOKEN = new RegExp(
  [
    `(?:[<>≤≥±~≈]?-?[.,]?(?=${DIGIT}))?${WORD}`,
    `(?:(?:[-'/_]|(?<=${DIGIT})[.,:](?=${DIGIT})|(?<=(?<!${DIGIT})${DIGIT}{1,3}) (?=${DIGIT}{3}(?!${DIGIT})))${WORD})*%?`,
  ].join(""),
  "gu",
);

/** A character with its accents, so that the accents can be put in one standard order. */
const CHARACTER = /\P{M}\p{M}*|\p{M}+/gu;

interface Folded {
  chars: string[];
  /** Where each folded character starts and ends in the original text. */
  starts: number[];
  ends: number[];
}

/** Evens out what typesetting changes (case, spacing, curly quotes, dashes, ligatures) and nothing that changes meaning. */
function fold(text: string): Folded {
  const chars: string[] = [];
  const starts: number[] = [];
  const ends: number[] = [];
  let offset = 0;
  for (const [original] of text.matchAll(CHARACTER)) {
    const end = offset + original.length;
    const same = SAME_CHARACTER[original] ?? original;
    // Split to single UTF-16 units so that positions line up with indexOf on the joined string.
    for (const char of (/\s/.test(same) ? " " : same.toLowerCase().normalize("NFD")).split("")) {
      if (char === " " && (chars.length === 0 || chars.at(-1) === " ")) continue;
      chars.push(char);
      starts.push(offset);
      ends.push(end);
    }
    offset = end;
  }
  if (chars.at(-1) === " ") {
    chars.pop();
    starts.pop();
    ends.pop();
  }
  return { chars, starts, ends };
}

/** Marks the positions where a cut would split a word or a number. */
function positionsInsideTokens(text: string, { chars, starts }: Folded): Uint8Array {
  const inside = new Uint8Array(chars.length + 1);
  // An em dash separates words, unlike the hyphen it is folded into.
  const shape = chars.map((char, i) => (char === "-" && text[starts[i] ?? 0] === "—" ? "\n" : char)).join("");
  for (const token of shape.matchAll(TOKEN)) inside.fill(1, token.index + 1, token.index + token[0].length);
  return inside;
}

/**
 * Finds a quote in a source text, word for word. Only case, spacing and typographic variants may differ; a changed,
 * missing or added word is not a match. Returns null when the quote is not there.
 */
export function locateQuote(quote: string, text: string): QuoteLocation | null {
  const needle = fold(quote).chars;
  if (needle.length < MIN_QUOTE_LENGTH) return null;
  const folded = fold(text);
  const { chars, starts, ends } = folded;
  const haystack = chars.join("");
  const wanted = needle.join("");
  let inside: Uint8Array | undefined;
  for (let at = haystack.indexOf(wanted); at >= 0; at = haystack.indexOf(wanted, at + 1)) {
    const to = at + needle.length;
    inside ??= positionsInsideTokens(text, folded);
    if (inside[at] || inside[to]) continue;
    const start = starts[at] ?? 0;
    return { start, end: ends[to - 1] ?? text.length, line: text.slice(0, start).split(/\r\n|\r|\n/).length };
  }
  return null;
}
