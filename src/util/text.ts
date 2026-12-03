// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Text canonicalization (spec §5.2). The order of operations is mandatory: it
 * erases extractor-dependent spellings (ligatures, soft hyphens, dash variants,
 * exotic whitespace) so that two runs — or two platforms — reduce identical
 * glyphs to identical code points before any matching or hashing happens.
 */

/** U+FB00–U+FB06 ligature expansions to their component ASCII letters. */
const LIGATURES: Readonly<Record<string, string>> = {
    ﬀ: "ff",
    ﬁ: "fi",
    ﬂ: "fl",
    ﬃ: "ffi",
    ﬄ: "ffl",
    ﬅ: "st",
    ﬆ: "st",
};

const SOFT_HYPHEN = "­";

/** U+2010–U+2015 dashes and U+2212 minus all fold to ASCII hyphen-minus. */
const DASH_RE = /[‐‑‒–—―−]/g;

/** Whitespace runs, including NBSP / figure space / narrow NBSP, collapse to one space. */
const WS_RUN_RE = /[\s   ]+/g;

function expandLigatures(input: string): string {
    let out = "";
    for (const ch of input) {
        out += LIGATURES[ch] ?? ch;
    }
    return out;
}

/**
 * Canonicalize a text run through the fixed §5.2 pipeline:
 * 1. expand ligatures  2. strip soft hyphen  3. fold dashes to `-`
 * 4. collapse whitespace  5. Unicode NFC  6. trim.
 */
export function canonicalizeText(input: string): string {
    let s = expandLigatures(input);
    s = s.split(SOFT_HYPHEN).join("");
    s = s.replace(DASH_RE, "-");
    s = s.replace(WS_RUN_RE, " ");
    s = s.normalize("NFC");
    return s.trim();
}

/** Escape text for inclusion in HTML element content. */
/**
 * Whether two adjacent text fragments are separate words: they sit further
 * apart than `wordGap`, or the first ends on sentence punctuation and the next
 * begins with a letter (a word space an extractor dropped).
 */
export function wordBreakBetween(prev: string, next: string, gap: number, wordGap: number): boolean {
    return gap > wordGap || (/[,.:;!?]$/u.test(prev) && /^\p{L}/u.test(next));
}

/**
 * How many letters a run set back over the text before it reprints (a
 * text layer may print "Ob" and then "Obli" over it): the longest start of
 * the run's text the earlier text ends on, when the run reaches back at
 * least half their width. Zero when it reprints none.
 */
export function reprintedLetters(before: string, text: string, width: number, gap: number): number {
    if (gap >= 0 || text.length === 0 || width <= 0) {
        return 0;
    }
    const letter = width / text.length;
    for (let k = Math.min(before.length, text.length); k > 0; k--) {
        const start = text.slice(0, k);
        if (/\p{L}/u.test(start) && before.endsWith(start) && -gap >= (k * letter) / 2) {
            return k;
        }
    }
    return 0;
}

/** A word space, in the larger of two neighbours' sizes. */
const WORD_SPACE_EM = 0.15;

/**
 * The narrowest gap between two runs of these sizes that is a word space. It
 * scales with the larger size, so a small-capitals initial and its letters
 * (or letter-spaced display text) never read as separate words, while a word
 * space next to a larger numeral still does.
 */
export function wordSpace(leftSize: number, rightSize: number): number {
    return WORD_SPACE_EM * Math.max(leftSize, rightSize);
}

/** Control characters other than tab and newline, as a character-class range. */
export const CONTROL_RANGES = String.raw`\u0000-\u0008\u000B-\u001F\u007F`;

/** Printed note markers (footnote daggers etc.) that annotate a value, never part of it. */
export const NOTE_MARKERS = /[†‡*§¶]+/gu;

/**
 * The point an unreadable glyph set just before a digit stands for in a
 * number: a thousands comma when it follows a digit and three digits follow
 * it within the number ("1�500"), a decimal point otherwise ("�5kg",
 * "2�5kg"). Null when no digit follows it.
 */
export function numberPoint(before: string, after: string): "," | "." | null {
    if (!/^\d/u.test(after)) {
        return null;
    }
    return /\d$/u.test(before) && /^\d{3}(?!\d)/u.test(after) ? "," : ".";
}

export function escapeHtml(text: string): string {
    return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** Strip a PDF font subset prefix such as `ABCDEF+Helvetica` → `Helvetica`. */
export function stripSubsetPrefix(fontName: string): string {
    return /^[A-Z]{6}\+(.+)$/.exec(fontName)?.[1] ?? fontName;
}
