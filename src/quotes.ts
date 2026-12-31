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
  "\u00ad": "", "\u200b": "", "\ufeff": "",
};

/** Letters of scripts that put spaces between words, and digits: a match may not begin or end inside a run of these. */
const WORD_CHARACTER = /[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}\p{Script=Arabic}\p{Script=Hebrew}\p{N}\p{M}]/u;
const DIGIT = /\p{Nd}/u;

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
  for (const original of text) {
    const end = offset + original.length;
    const same = SAME_CHARACTER[original] ?? original;
    // Split to single UTF-16 units so that positions line up with indexOf on the joined string.
    for (const char of (/\s/.test(same) ? " " : same.normalize("NFD").toLowerCase()).split("")) {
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

const isWord = (char: string | undefined): boolean => char !== undefined && WORD_CHARACTER.test(char);
const isDigit = (char: string | undefined): boolean => char !== undefined && DIGIT.test(char);

/** True when the match would cut a word or a number short: "5 mg" inside "15 mg", "2.5 mg" or "-5 mg". */
function cutsShort(chars: readonly string[], from: number, to: number): boolean {
  const [before, first, last, after] = [chars[from - 1], chars[from], chars[to - 1], chars[to]];
  if ((isWord(before) && isWord(first)) || (isWord(last) && isWord(after))) return true;
  if (isDigit(first)) {
    if ((before === "." || before === ",") && isDigit(chars[from - 2])) return true;
    if (before === "-" && !isWord(chars[from - 2])) return true;
  }
  return isDigit(last) && (after === "." || after === ",") && isDigit(chars[to + 1]);
}

/**
 * Finds a quote in a source text, word for word. Only case, spacing and typographic variants may differ; a changed,
 * missing or added word is not a match. Returns null when the quote is not there.
 */
export function locateQuote(quote: string, text: string): QuoteLocation | null {
  const needle = fold(quote).chars;
  if (needle.length < MIN_QUOTE_LENGTH) return null;
  const { chars, starts, ends } = fold(text);
  const haystack = chars.join("");
  const wanted = needle.join("");
  for (let at = haystack.indexOf(wanted); at >= 0; at = haystack.indexOf(wanted, at + 1)) {
    const to = at + needle.length;
    if (cutsShort(chars, at, to)) continue;
    const start = starts[at] ?? 0;
    return { start, end: ends[to - 1] ?? text.length, line: text.slice(0, start).split(/\r\n|\r|\n/).length };
  }
  return null;
}
