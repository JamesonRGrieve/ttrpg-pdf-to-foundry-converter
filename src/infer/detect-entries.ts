// SPDX-License-Identifier: AGPL-3.0-or-later
import { OCR_FONT_NAME } from "../ocr/scan-lines.ts";
import type { IR, IRTextRun } from "../types/ir.ts";
import { groupByBaseline } from "../util/baselines.ts";
import { bodyStyle } from "../util/body-style.ts";
import { numAsc } from "../util/ordered.ts";
import { inMarginBand, inSideMargin, marginBandsOf } from "../util/page-bands.ts";
import { percentile } from "../util/stats.ts";
import { wordBreakBetween, wordSpace } from "../util/text.ts";
import { isTableCaption } from "./detect-titled-tables.ts";
import { FUNCTION_WORDS, NUMBERED_LABEL, readsAsProse, scrambledCase } from "./names.ts";
import type { ItemType } from "./schema.ts";
import { isLabelRow } from "./stat-labels.ts";

/**
 * Catalogue entries (talents, traits, powers, conditions, …) found by
 * typography alone:
 *
 *  - The BODY style is the (font, size) carrying the most characters.
 *  - A HEADING is a short line set entirely in one non-body style at least as
 *    large as body text. Its size ranks it in the heading hierarchy, so every
 *    entry knows the chain of section headings enclosing it.
 *  - A FIELD line opens with a bold `Label:`; its value runs to the end of the
 *    line and continues onto following lines only while the text wraps (the
 *    line reaches the column's right edge).
 *  - Everything else under a heading, up to the next heading of the same or a
 *    higher level, is the entry's body prose.
 */

/** Runs within this many points of a line's baseline belong to that line. */
const BASELINE_TOLERANCE = 2.5;
/** A heading line is at most this many characters. */
const MAX_HEADING_LENGTH = 60;
/** A rank closing a name of at least two words: "Wick Mastery 2". */
const RANK_SUFFIX = /(?<=\p{L}+\s+\p{L}+)\s+\d{1,2}$/u;
/** A line ending within this many points of its column's right edge wrapped. */
const WRAP_SLACK = 12;
// A stray run (an unstripped page number, a marginal mark) can end past the
// text measure, so the edge is where most full lines end, not the furthest.
/** A column's right edge: the right end reached by this fraction of its lines. */
const EDGE_PERCENTILE = 0.9;
/** Lines either side of a line whose right ends give its block's measure. */
const WRAP_WINDOW = 3;
/** Right ends within this many points of each other are one justified measure. */
const JUSTIFIED_TOLERANCE = 1;
/** Neighbours ending with a line that make it a full line of a justified block. */
const MIN_JUSTIFIED_NEIGHBOURS = 2;
/** Least share of its column's width a panel's measure spans. */
const PANEL_MEASURE_SHARE = 0.85;
/** Size step (points) that separates two heading levels. */
const LEVEL_STEP = 0.4;
/** Fewest headings in a row, each but the last with nothing under it, that read as a contents list. */
const MIN_CONTENTS_LIST = 4;
/** A gap inside a line wider than this many font-sizes separates table columns, not words. */
// A display face's word space can run past one font-size (≈1.25×); table
// header labels sit further apart (≈1.4× and up).
const HEADING_MAX_GAP_FACTOR = 1.3;
/**
 * A gap inside a non-bold heading wider than this many font-sizes parts two
 * pieces of text; a letter-spaced display heading spaces far tighter.
 */
const DISPLAY_MAX_GAP_FACTOR = 2.5;
/** A line at this many times the body size is a display title, even when it breaks off mid-phrase. */
const BROKEN_TITLE_FACTOR = 2;
/**
 * A line set at most this share of a heading's size, wholly to one side of
 * the heading line, is set beside it (a table's labels by its caption), not
 * under it: it does not part the heading from the line that wraps it.
 */
const ASIDE_SHARE = 0.6;
/** A heading line within this many heading-sizes below another continues it. */
const HEADING_WRAP_FACTOR = 1.6;
/** A heading broken off inside an open bracket continues on a heading line within this many sizes below. */
const OPEN_HEADING_WRAP_FACTOR = 2;
/** A gap above a body line wider than this many font-sizes opens a paragraph. */
const PARAGRAPH_GAP_FACTOR = 1.5;
/** A paragraph's first line is indented at most this many font sizes. */
const MAX_PARAGRAPH_INDENT = 3;
/** Paragraph separator inside an entry body (what `toHtml` splits on). */
export const PARAGRAPH_BREAK = "\n\n";

export interface TextLine {
    pageIndex: number;
    column: number;
    y: number;
    runs: IRTextRun[];
    text: string;
    right: number;
}

export interface Heading {
    text: string;
    size: number;
    style: string;
    pageIndex: number;
    /** Where the heading's (first) line is set: its text column and baseline. */
    column?: number;
    y?: number;
}

export interface Entry {
    heading: Heading;
    /** Enclosing section headings, outermost first. */
    sections: string[];
    /** `Label: value` fields in printed order (label without the colon). */
    fields: [string, string][];
    body: string;
    /**
     * The kind a list heading names its run-in entries as ("… Talents" over
     * `Name: rules` lines): an entry read out of such a list is one of them.
     */
    listedAs?: ItemType;
    /** A heading over a list read out into entries of their own: it heads them and is none of them. */
    listHead?: boolean;
    /**
     * The discipline a heading printed earlier in the power catalogue names
     * as such ("The Lampcraft Discipline"), when one is in force here.
     */
    discipline?: string;
    /** A box set in its column, read between the parts of the entry it interrupts: an aside, no catalogue entry. */
    box?: boolean;
}

/**
 * The page each entry field is printed on (keyed by the field itself, which
 * an entry's copies share): a field may sit pages past its entry's heading.
 */
export const fieldPages = new WeakMap<readonly [string, string], number>();

/** A capital set this much larger than the small letters before it opens a word of its own. */
const SMALL_CAPS_INITIAL = 1.2;

export function joinRuns(runs: readonly IRTextRun[]): string {
    let text = "";
    let prevEnd = Number.NEGATIVE_INFINITY;
    let prevSize = 0;
    for (const r of runs) {
        if (r.text.length === 0) {
            continue;
        }
        // Adjacent runs without a gap continue one word — unless the next opens
        // on a capital set larger than the letters before it: the initial of
        // the next word in small capitals, whose space the text layer left out.
        const gap = r.x - prevEnd;
        const initial =
            r.size > SMALL_CAPS_INITIAL * prevSize && /^\p{Lu}/u.test(r.text) && /\p{Ll}$/u.test(text);
        text +=
            text.length > 0 && (initial || wordBreakBetween(text, r.text, gap, wordSpace(prevSize, r.size)))
                ? ` ${r.text}`
                : r.text;
        prevEnd = r.x + r.width;
        prevSize = r.size;
    }
    return text.replace(/\s+/gu, " ").trim();
}

/** Share of the narrower run two runs of one text must overlap by to be one printed text. */
const SHADOW_OVERLAP = 0.5;

/**
 * A line's runs without the copies a page sets of its own text over it — a
 * display heading printed twice for an outline or shadow ("TITLE" over
 * "TITLE"): a run of the same text overlapping a kept run by half its width.
 */
export function withoutShadows(runs: readonly IRTextRun[]): IRTextRun[] {
    const kept: IRTextRun[] = [];
    for (const r of runs) {
        const text = r.text.trim();
        const shadow = kept.some((k) => {
            const overlap = Math.min(k.x + k.width, r.x + r.width) - Math.max(k.x, r.x);
            return (
                text.length > 0 &&
                k.text.trim() === text &&
                overlap >= SHADOW_OVERLAP * Math.min(k.width, r.width)
            );
        });
        if (!shadow) {
            kept.push(r);
        }
    }
    return kept;
}

/** Advance per capital, in ems, below which a word is too narrow for its stated size. */
const NARROW_CAPITAL_EM = 0.6;
/** Widest advance per capital, in ems, a word set at a size can plausibly take. */
const WIDE_CAPITAL_EM = 0.95;
/** Least ratio of a lead word's stated size to its line's for the lead to be checked. */
const LEAD_SIZE_RATIO = 1.2;

/** A bold line's lead word sized larger than the rest though its advance fits the rest's size: the rest's size, else null. */
function narrowLeadSize(runs: readonly IRTextRun[]): number | null {
    const visible = runs.filter((r) => r.text.trim().length > 0);
    const [lead, next] = visible;
    if (lead === undefined || next === undefined || !visible.every((r) => r.weight === "bold")) {
        return null;
    }
    const word = lead.text.trim();
    const size = next.size;
    if (
        !/^\p{Lu}{2,}$/u.test(word) ||
        visible.slice(1).some((r) => r.size !== size) ||
        lead.size < LEAD_SIZE_RATIO * size
    ) {
        return null;
    }
    const perCapital = (next.x - lead.x) / word.length;
    const fits = perCapital / size >= NARROW_CAPITAL_EM && perCapital / size <= WIDE_CAPITAL_EM;
    return perCapital / lead.size < NARROW_CAPITAL_EM && fits ? size : null;
}

/**
 * A bold line other than `except` that opens at `size` and sets a later word
 * larger ("SOFT" at 11.25 pt before "LAMP" at 16 pt): the page's headings
 * mix the two sizes word by word, so the larger size is their level.
 */
function laterWordLarger(runs: readonly IRTextRun[], size: number, except: readonly IRTextRun[]): boolean {
    const visible = runs.filter((r) => r.text.trim().length > 0);
    return (
        runs !== except &&
        visible[0]?.size === size &&
        visible.every((r) => r.weight === "bold") &&
        visible.slice(1).some((r) => r.size >= LEAD_SIZE_RATIO * size)
    );
}

/**
 * Lines whose lead word the text layer sizes larger than the rest ("BLEAK" at
 * 11 pt before "FEVER" at 7.75 pt), set at the rest's size where the page's
 * other headings say that is their level: bold lines wholly at that size
 * outnumber such lines on the page. Where the page's headings share the larger
 * lead (a face whose initials are set large), or set it on later words too,
 * the larger size is their level.
 */
function withLeadsSized(lines: TextLine[]): TextLine[] {
    const byPage = new Map<number, TextLine[]>();
    for (const line of lines) {
        byPage.set(line.pageIndex, [...(byPage.get(line.pageIndex) ?? []), line]);
    }
    return lines.map((line) => {
        const size = narrowLeadSize(line.runs);
        if (size === null) {
            return line;
        }
        const page = byPage.get(line.pageIndex) ?? [];
        const led = page.filter((l) => narrowLeadSize(l.runs) === size).length;
        const plain = page.filter((l) => {
            const visible = l.runs.filter((r) => r.text.trim().length > 0);
            return visible.length > 0 && visible.every((r) => r.weight === "bold" && r.size === size);
        }).length;
        if (plain <= led || page.some((l) => laterWordLarger(l.runs, size, line.runs))) {
            return line;
        }
        const lead = line.runs.find((r) => r.text.trim().length > 0);
        return { ...line, runs: line.runs.map((r) => (r === lead ? { ...r, size } : r)) };
    });
}

/**
 * A baseline's runs split into its large type and the small type (at most
 * `ASIDE_SHARE` of the line's largest) set wholly clear of it, a large size
 * away to one side; one set when there is no such small type.
 */
function setApart(runs: readonly IRTextRun[]): IRTextRun[][] {
    const seen = runs.filter((r) => r.text.trim().length > 0);
    const largest = Math.max(0, ...seen.map((r) => r.size));
    const small = seen.filter((r) => r.size <= ASIDE_SHARE * largest);
    const large = seen.filter((r) => r.size > ASIDE_SHARE * largest);
    if (small.length === 0 || large.length === 0) {
        return [[...runs]];
    }
    const largeLeft = Math.min(...large.map((r) => r.x));
    const largeRight = Math.max(...large.map((r) => r.x + r.width));
    const smallLeft = Math.min(...small.map((r) => r.x));
    const smallRight = Math.max(...small.map((r) => r.x + r.width));
    const clear = smallLeft >= largeRight + largest || smallRight + largest <= largeLeft;
    if (!clear) {
        return [[...runs]];
    }
    const centre = (r: IRTextRun): number => r.x + r.width / 2;
    const smallSide = (r: IRTextRun): boolean =>
        smallLeft >= largeRight ? centre(r) >= largeRight : centre(r) <= largeLeft;
    return [runs.filter((r) => !smallSide(r)), runs.filter(smallSide)];
}

/** A line of `runs` (in reading order), or null when they print nothing. */
function lineOf(runs: IRTextRun[]): TextLine | null {
    const text = joinRuns(runs);
    const [first] = runs;
    if (text.length === 0 || first === undefined) {
        return null;
    }
    return {
        pageIndex: first.pageIndex,
        column: first.column,
        y: first.y,
        runs,
        text,
        right: Math.max(...runs.map((r) => r.x + r.width)),
    };
}

export function buildLines(ir: IR): TextLine[] {
    const byColumn = new Map<string, IRTextRun[]>();
    for (const r of ir.runs) {
        const key = `${r.pageIndex}:${r.column}`;
        byColumn.set(key, [...(byColumn.get(key) ?? []), r]);
    }
    const out: TextLine[] = [];
    for (const columnRuns of byColumn.values()) {
        for (const group of groupByBaseline(columnRuns, BASELINE_TOLERANCE, true)) {
            const line = lineOf(withoutShadows([...group.runs].sort((a, b) => numAsc(a.x, b.x))));
            if (line !== null) {
                out.push(line);
            }
        }
    }
    return withLeadsSized(out).sort(
        (a, b) => numAsc(a.pageIndex, b.pageIndex) || numAsc(a.column, b.column) || numAsc(b.y, a.y),
    );
}

function visibleRuns(line: TextLine): IRTextRun[] {
    return line.runs.filter((r) => r.text.trim().length > 0);
}

/** Font + weight: a heading may set single glyphs larger (initials, markers) and stay one style. */
const faceOf = (r: IRTextRun): string => `${r.font}|${r.weight}`;

/** Weight words a font's name may carry ("…-SemiBold", "…Bold"): the family is the name without them. */
const WEIGHT_WORD = /[-_ ]?(?:extra|ultra|semi|demi)?(?:bold|black|heavy|medium|regular|light|thin|book)/giu;

/**
 * A face's family key: its font name without weight words, with its weight
 * class. Two weights of one family setting the same capitals (a heading set
 * bold beside its siblings set semibold) share it.
 */
const familyOf = (face: string): string => {
    const [font = "", weight = ""] = face.split("|");
    return `family:${font.toLowerCase().replace(WEIGHT_WORD, "")}|${weight}`;
};

/** A small-size capitals heading is at most this many characters. */
const MAX_CAPS_HEADING_LENGTH = 40;
/** A word followed by a colon: a field label. */
const LABEL_COLON = /\p{L}\s*:/u;

/**
 * A short line of capitals in a face (or another weight of a family) that
 * sets headings elsewhere in the document is a heading at any point size: a small-caps face prints its
 * capitals at a smaller nominal size than body text. A labelled value set in
 * the same capitals ("CREW: DRIVER") is a field, not a heading.
 */
function capsHeading(line: TextLine, face: string, headingFaces: ReadonlySet<string>): boolean {
    return (
        (headingFaces.has(face) || headingFaces.has(familyOf(face))) &&
        line.text.length <= MAX_CAPS_HEADING_LENGTH &&
        !LABEL_COLON.test(line.text) &&
        (!TITLE_CASED_WORD.test(line.text) || capitalsCaseLost(line.text))
    );
}

/** A word set wholly in capitals. */
const CAPITALS_WORD = /(?<!\p{L})\p{Lu}{2,}(?!\p{L})/u;

/**
 * Small capitals whose case the text layer lost only partly: case scrambled
 * inside a word ("sOul Ward"), a word in title case beside one wholly in
 * capitals ("Warp AWARENESS"), or a lower-case start before a capitalised
 * word ("sacred incense Burner").
 */
function capitalsCaseLost(text: string): boolean {
    return (
        scrambledCase(text) ||
        (TITLE_CASED_WORD.test(text) && CAPITALS_WORD.test(text)) ||
        (/^\P{L}*\p{Ll}/u.test(text) && /\p{Lu}/u.test(text))
    );
}

/** Most characters of a display-size line read as a heading whatever its case. */
const MAX_SHORT_DISPLAY_LENGTH = 25;

/**
 * A short line set larger than body text is a heading even when its case was
 * lost ("new role: ace"): running prose is set at body size.
 */
function shortDisplay(text: string, size: number, bodySize: number): boolean {
    return size > bodySize + LEVEL_STEP && text.length <= MAX_SHORT_DISPLAY_LENGTH;
}

/**
 * A word in ordinary title case ("Starting") marks mixed-case text. A
 * small-caps line whose case the text layer lost ("STARTING skills",
 * "background bonus") has none, and is still a capitals heading.
 */
const TITLE_CASED_WORD = /(?<!\p{L})\p{Lu}\p{Ll}+(?!\p{L})/u;

/**
 * A special ability's lead-in set as a line of its own ("<Speciality>
 * Special Ability:"), in the face of the heading line just below it, joins that line
 * ("… Ability: <Name>"): alone, a line ending in a colon reads as a field
 * label, and a lead-in set in mixed type sizes reads as no heading at all.
 * `lines` is in reading order and is joined in place.
 */
function joinLeadIns(lines: TextLine[], body: { style: string; size: number }): void {
    for (let i = 0; i < lines.length - 1; i++) {
        const lead = lines[i];
        const next = lines[i + 1];
        if (lead === undefined || next === undefined || !SPECIAL_ABILITY_LEAD_IN.test(lead.text)) {
            continue;
        }
        const leadRuns = visibleRuns(lead);
        const nextRuns = visibleRuns(next);
        const nextFace = nextRuns[0] === undefined ? undefined : faceOf(nextRuns[0]);
        const size = Math.max(...nextRuns.map((r) => r.size));
        if (
            next.pageIndex !== lead.pageIndex ||
            next.column !== lead.column ||
            nextFace === undefined ||
            !leadRuns.every((r) => r.font === nextRuns[0]?.font && r.weight === nextRuns[0]?.weight) ||
            lead.y - next.y > LEAD_IN_LINES * size ||
            headingOf(next, body, false) === null
        ) {
            continue;
        }
        lines.splice(i, 2, {
            ...next,
            runs: [...lead.runs, ...next.runs],
            text: `${lead.text.trim()} ${next.text.trim()}`,
        });
    }
}

/** A lead-in naming the schema's special ability ("<Speciality> Special Ability:"). */
const SPECIAL_ABILITY_LEAD_IN = /\bspecial\s+abilit(?:y|ies)\s*:\s*$/iu;

/** Line heights below its lead-in a heading's own line may stand. */
const LEAD_IN_LINES = 2;

export function headingOf(
    line: TextLine,
    body: { style: string; size: number },
    inMargin: boolean,
    headingFaces: ReadonlySet<string> = new Set(),
): Heading | null {
    const runs = visibleRuns(line);
    if (runs.length === 0 || line.text.length < 2 || line.text.length > MAX_HEADING_LENGTH) {
        return null;
    }
    // Margin bands hold running heads, feet and folios — never a heading; a
    // table caption heads its table, not a section of the text; and a row
    // of characteristic labels, however boldly set, heads only its values.
    if (inMargin || isTableCaption(line.text) || isLabelRow(line.text)) {
        return null;
    }
    const [first] = runs;
    // One face throughout, though a name within may be set in italics
    // ("Captain Vane's Lantern").
    const roman = runs.filter((r) => !r.italic);
    if (first === undefined || new Set((roman.length > 0 ? roman : runs).map(faceOf)).size !== 1) {
        return null;
    }
    const face = faceOf(first);
    // The heading's level is set by the size carrying most of its characters.
    const chars = new Map<number, number>();
    for (const r of runs) {
        chars.set(r.size, (chars.get(r.size) ?? 0) + r.text.trim().length);
    }
    const [[size] = [first.size]] = [...chars.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0]);
    const style = `${first.font}|${size}|${first.weight}`;
    if (style === body.style || (size < body.size - LEVEL_STEP && !capsHeading(line, face, headingFaces))) {
        return null;
    }
    // A line set wholly in italics at body size is a quotation or emphasis, not a heading.
    if (runs.every((r) => r.italic) && size <= body.size + LEVEL_STEP) {
        return null;
    }
    // A line the page image alone supplied keeps the case printed there: no
    // text layer lost it. Starting in lower case, it is running text the
    // reader took for heavier or larger type than it is, whatever capitals
    // its run-together words show inside.
    if (runs.every((r) => r.font === OCR_FONT_NAME) && /^\P{L}*\p{Ll}/u.test(line.text)) {
        return null;
    }
    // A field label or a sentence is not a heading, and a line carrying a value
    // outside parentheses — a word starting with a digit or sign ("12", "+10",
    // "2kg", "01-15") — is a table row, not a name. A name may end in its rank
    // ("Wick Mastery 2") or follow a numbered label ("Rank 2: Glow").
    const outsideParens = line.text
        .replace(/\([^)]*\)/gu, " ")
        .trim()
        .replace(RANK_SUFFIX, "")
        .replace(NUMBERED_LABEL, "");
    // A heading is title-like and contiguous (labels spread across columns are
    // a table row). A mixed-case line breaking off on a comma or connecting
    // word is running text; a display heading in capitals may wrap there.
    // A display-size line with no capitals at all, in a face that sets headings
    // elsewhere, is small capitals whose case the text layer lost
    // ("ember-class strike lantern"), not running prose.
    const caseLostDisplay =
        !/\p{Lu}/u.test(line.text) && headingFaces.has(face) && size > body.size + LEVEL_STEP;
    const lastWord = line.text.trim().split(/\s+/u).at(-1)?.toLowerCase() ?? "";
    // A title set at display size may wrap on a connecting word ("Rules of
    // the" / "Road"); running text is never set that large.
    const brokenOff =
        (/,$/u.test(line.text.trim()) || FUNCTION_WORDS.has(lastWord)) &&
        size < BROKEN_TITLE_FACTOR * body.size;
    // Table header labels (bold) sit spread across columns; a display heading
    // may be letter-spaced wide, so only a bold line is read as spread labels.
    // A gap holding a space glyph is a word space however wide it measures (a
    // text layer can under-report a word's width); cells carry no space between.
    const spaceIn = (from: number, to: number): boolean =>
        line.runs.some((s) => s.text.trim().length === 0 && s.x >= from && s.x < to);
    // Any line gapped wider than letter-spacing ever sets is two pieces of
    // text sharing a baseline (a title block beside another column's heading).
    const gapFactor = first.weight === "bold" ? HEADING_MAX_GAP_FACTOR : DISPLAY_MAX_GAP_FACTOR;
    const spread = runs.some((r, i) => {
        const next = runs[i + 1];
        return (
            next !== undefined &&
            next.x - (r.x + r.width) > gapFactor * size &&
            !spaceIn(r.x + r.width, next.x)
        );
    });
    if (
        /[:.]$/u.test(line.text) ||
        !/\p{L}/u.test(line.text) ||
        /(^|[\s:])[+-]?\d/u.test(outsideParens) ||
        (readsAsProse(line.text) &&
            !scrambledCase(line.text) &&
            !shortDisplay(line.text, size, body.size) &&
            !caseLostDisplay) ||
        // (A line with no capitals at all is display type whose case was lost;
        // so is one in scrambled case, or with words in capitals and none in
        // title case: small capitals wrapping their bracketed tags.)
        (brokenOff &&
            /\p{Ll}/u.test(line.text) &&
            /\p{Lu}/u.test(line.text) &&
            !scrambledCase(line.text) &&
            !(CAPITALS_WORD.test(line.text) && !TITLE_CASED_WORD.test(line.text))) ||
        spread
    ) {
        return null;
    }
    return { text: line.text, size, style, pageIndex: line.pageIndex, column: line.column, y: line.y };
}

/** A line printed at the same place on at least this many pages is running page furniture. */
const FURNITURE_PAGES = 3;
/** Vertical bucket (points) within which repeated lines count as the same place. */
const FURNITURE_Y_BUCKET = 6;

/**
 * Drop running heads and feet — the same text at the same height in a margin
 * band on many pages. They belong to no entry and would otherwise read as
 * headings. (Body lines can repeat by coincidence; the margin band tells them
 * apart.) `textKey` sets what counts as the same text (e.g. a foot with the
 * folio in it, its digits ignored).
 */
export function withoutRunningFurniture<T extends TextLine>(
    lines: readonly T[],
    marginal: (line: TextLine) => boolean,
    textKey: (text: string) => string = (text) => text,
): T[] {
    const place = (l: TextLine): string => `${textKey(l.text)}\u0000${Math.round(l.y / FURNITURE_Y_BUCKET)}`;
    const pages = new Map<string, Set<number>>();
    for (const l of lines.filter(marginal)) {
        const key = place(l);
        pages.set(key, (pages.get(key) ?? new Set()).add(l.pageIndex));
    }
    return lines.filter((l) => !marginal(l) || (pages.get(place(l))?.size ?? 0) < FURNITURE_PAGES);
}

/** Points within which a line starts "at" an x position (a column edge, a shared inset). */
const EDGE_TOLERANCE = 4;
/** Fewest lines on a column edge for the edge to be trusted. */
const MIN_EDGE_LINES = 3;
/** Times the text's size a chapter title is set at or above. */
const DISPLAY_HEADING_SIZE = 3.5;
/** Fewest letters a chapter title runs to (a drop cap's fragment is shorter). */
const MIN_DISPLAY_LETTERS = 4;
/** Fewest consecutive off-edge lines that make a figure. */
const FIGURE_MIN_LINES = 4;
/**
 * Points a figure's labels typically jump sideways from line to line; text
 * wrapped around an illustration drifts by less.
 */
const FIGURE_MIN_JUMP = 12;
/** Fewest type styles a figure mixes (title, labels, captions, values); prose keeps to one or two. */
const FIGURE_MIN_STYLES = 4;
/** Most share of a figure's line steps at one spacing; set text steps evenly. */
const FIGURE_MAX_REGULAR_SHARE = 0.55;
/** Points two line steps may differ by and still be the same spacing. */
const STEP_TOLERANCE = 1;

const lineStart = (l: TextLine): number => l.runs[0]?.x ?? 0;
const lineCentre = (l: TextLine): number => (lineStart(l) + l.right) / 2;

/** The position most lines of a group share (within `EDGE_TOLERANCE`), with how many do. */
function modalPosition(
    lines: readonly TextLine[],
    at: (l: TextLine) => number,
): { x: number; count: number } {
    const bins = new Map<number, number>();
    for (const l of lines) {
        const bin = Math.round(at(l));
        bins.set(bin, (bins.get(bin) ?? 0) + 1);
    }
    let best = { x: 0, count: 0 };
    for (const bin of [...bins.keys()].sort((a, b) => a - b)) {
        let count = 0;
        for (let d = -EDGE_TOLERANCE; d <= EDGE_TOLERANCE; d++) {
            count += bins.get(bin + d) ?? 0;
        }
        if (count > best.count) {
            best = { x: bin, count };
        }
    }
    return best;
}

/** Most a box is set in from its column's edge, in times the body size (more is a centred line). */
const MAX_BOX_INSET = 1.5;
/** Fewest lines a box inset in its column runs to, its title among them. */
const MIN_BOX_LINES = 3;
/** Most a box's lines stray from its title's start: a box has a straight edge, wrapped text a curved one. */
const BOX_ALIGN = 1.5;

/**
 * Lines that open a box inset within their column: each opens its column on
 * the page, starts clear of the column's text edge by no more than a box's
 * inset, and every line after it keeps that start, on one straight edge, for
 * a box's length until the column comes back to its edge. A box's lines,
 * and the line the text comes back at, may also start one paragraph indent
 * further in: the indent the column's own paragraphs open with. Each maps to
 * its column's edge and the line the text the box interrupts carries on at.
 */
export function insetBoxOpenings(
    lines: readonly TextLine[],
    bodySize: number,
    skip: (line: TextLine) => boolean = () => false,
): Map<TextLine, { edge: number; back: TextLine }> {
    const facing = (l: TextLine): string => `${l.pageIndex % 2}:${l.column}`;
    const byFacing = new Map<string, TextLine[]>();
    const byColumn = new Map<string, TextLine[]>();
    for (const l of lines.filter((o) => !skip(o))) {
        byFacing.set(facing(l), [...(byFacing.get(facing(l)) ?? []), l]);
        const key = `${l.pageIndex}:${l.column}`;
        byColumn.set(key, [...(byColumn.get(key) ?? []), l]);
    }
    const edges = new Map(
        [...byFacing].map(([key, group]) => [key, modalPosition(group, lineStart)] as const),
    );
    // Facing pages share an edge only roughly; each page's column has its own,
    // where the lines at the shared edge start.
    const ownEdge = (column: readonly TextLine[]): number | undefined => {
        const edge = column[0] === undefined ? undefined : edges.get(facing(column[0]));
        if (edge === undefined) {
            return undefined;
        }
        const at = column
            .map(lineStart)
            .filter((x) => Math.abs(x - edge.x) <= EDGE_TOLERANCE)
            .sort((a, b) => a - b);
        return at[Math.floor(at.length / 2)] ?? edge.x;
    };
    // A paragraph's first line, set in from the edge, is followed by a line at
    // the edge: the most common such offset is the text's paragraph indent.
    const offsets = new Map<string, number[]>();
    for (const column of byColumn.values()) {
        const edgeX = ownEdge(column);
        if (edgeX === undefined) {
            continue;
        }
        column.forEach((l, i) => {
            const next = column[i + 1];
            const offset = lineStart(l) - edgeX;
            if (
                next !== undefined &&
                Math.abs(lineStart(next) - edgeX) <= EDGE_TOLERANCE &&
                offset > EDGE_TOLERANCE &&
                offset <= MAX_BOX_INSET * bodySize
            ) {
                offsets.set(facing(l), [...(offsets.get(facing(l)) ?? []), offset]);
            }
        });
    }
    const indents = new Map(
        [...offsets].map(([key, found]) => {
            const counts = new Map<number, number>();
            for (const o of found) {
                counts.set(Math.round(o), (counts.get(Math.round(o)) ?? 0) + 1);
            }
            const [x, count] = [...counts].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0] ?? [0, 0];
            return [key, { x, count }] as const;
        }),
    );
    const out = new Map<TextLine, { edge: number; back: TextLine }>();
    for (const column of byColumn.values()) {
        const [first] = column;
        const edge = first === undefined ? undefined : edges.get(facing(first));
        if (edge === undefined || edge.count < MIN_EDGE_LINES) {
            continue;
        }
        const edgeX = ownEdge(column) ?? edge.x;
        const atEdge = (l: TextLine): boolean => Math.abs(lineStart(l) - edgeX) <= EDGE_TOLERANCE;
        const [top] = column;
        if (top === undefined) {
            continue;
        }
        // The column's paragraph indent, when it shows one: a box's own paragraphs indent as far.
        const indent = indents.get(facing(top));
        const inset = lineStart(top) - edgeX;
        // A box set in as far as a paragraph indents cannot be told from one by its lines alone.
        const indentBy =
            indent === undefined || indent.count < 2 || Math.abs(indent.x - inset) <= BOX_ALIGN
                ? null
                : indent.x;
        // The text comes back at the edge, or a paragraph indent from it.
        const back = column.findIndex((l, i) => {
            const next = column[i + 1];
            return (
                atEdge(l) ||
                (indentBy !== null &&
                    next !== undefined &&
                    atEdge(next) &&
                    Math.abs(lineStart(l) - edgeX - indentBy) <= BOX_ALIGN)
            );
        });
        const box = column.slice(0, back);
        const backLine = column[back];
        const onEdge = (l: TextLine): boolean => {
            const off = lineStart(l) - lineStart(top);
            return Math.abs(off) <= BOX_ALIGN || (indentBy !== null && Math.abs(off - indentBy) <= BOX_ALIGN);
        };
        if (
            inset > EDGE_TOLERANCE &&
            inset <= MAX_BOX_INSET * bodySize &&
            back >= MIN_BOX_LINES &&
            backLine !== undefined &&
            box.every(onEdge)
        ) {
            out.set(top, { edge: edgeX, back: backLine });
        }
    }
    return out;
}

/** Median shift of the left edge between consecutive lines of a run. */
function medianStartJump(run: readonly TextLine[]): number {
    const jumps = run
        .slice(1)
        .map((l, i) => Math.abs(lineStart(l) - lineStart(run[i] ?? l)))
        .sort((a, b) => a - b);
    return jumps[Math.floor(jumps.length / 2)] ?? 0;
}

/** Share of a run's line steps at its most common spacing. */
function regularStepShare(run: readonly TextLine[]): number {
    const steps = run.slice(1).map((l, i) => (run[i]?.y ?? l.y) - l.y);
    if (steps.length === 0) {
        return 1;
    }
    const most = Math.max(...steps.map((s) => steps.filter((o) => Math.abs(o - s) <= STEP_TOLERANCE).length));
    return most / steps.length;
}

/** How many type styles a run's lines are set in (each line by its longest run). */
function styleCount(run: readonly TextLine[]): number {
    const styleOf = (l: TextLine): string => {
        const longest = [...l.runs].sort((a, b) => b.text.length - a.text.length)[0];
        return longest === undefined ? "" : `${longest.font}|${longest.size}`;
    };
    return new Set(run.map(styleOf)).size;
}

/**
 * Drop figures set in the text column — diagrams whose labels are placed
 * freely: a run of consecutive lines none of which starts at the column's
 * text edge, mixing several type styles at uneven spacing, whose left edges
 * jump about from line to line (text wrapped round an illustration drifts),
 * and most of which share neither a left edge (an inset sidebar does) nor a
 * centre (centred text does). They belong to no entry, and their labels would
 * read as headings that split the entry around them.
 */
export function withoutFigures(lines: readonly TextLine[]): TextLine[] {
    // A column's text edge is measured across the document for facing pages
    // alike (left and right pages mirror their margins): one page's column
    // can be mostly figure, or mis-split.
    const facing = (l: TextLine): string => `${l.pageIndex % 2}:${l.column}`;
    const byFacing = new Map<string, TextLine[]>();
    const byColumn = new Map<string, TextLine[]>();
    for (const l of lines) {
        byFacing.set(facing(l), [...(byFacing.get(facing(l)) ?? []), l]);
        const key = `${l.pageIndex}:${l.column}`;
        byColumn.set(key, [...(byColumn.get(key) ?? []), l]);
    }
    const edges = new Map(
        [...byFacing].map(([key, group]) => [key, modalPosition(group, lineStart)] as const),
    );
    const dropped = new Set<TextLine>();
    for (const column of byColumn.values()) {
        const [first] = column;
        const edge = first === undefined ? undefined : edges.get(facing(first));
        if (edge === undefined || edge.count < MIN_EDGE_LINES) {
            continue;
        }
        const offEdge = (l: TextLine): boolean => Math.abs(lineStart(l) - edge.x) > EDGE_TOLERANCE;
        const aligned = (group: readonly TextLine[], at: (l: TextLine) => number): boolean =>
            modalPosition(group, at).count * 2 >= group.length;
        let run: TextLine[] = [];
        const flush = (): void => {
            if (
                run.length >= FIGURE_MIN_LINES &&
                styleCount(run) >= FIGURE_MIN_STYLES &&
                medianStartJump(run) >= FIGURE_MIN_JUMP &&
                regularStepShare(run) < FIGURE_MAX_REGULAR_SHARE &&
                !aligned(run, lineStart) &&
                !aligned(run, lineCentre)
            ) {
                for (const l of run) {
                    dropped.add(l);
                }
            }
            run = [];
        };
        const fields = fieldBlocks(column);
        for (const l of column) {
            if (offEdge(l) && !fields.has(l)) {
                run.push(l);
            } else {
                flush();
            }
        }
        flush();
    }
    return lines.filter((l) => !dropped.has(l));
}

/** A band set across the columns runs at least this share of the page's text measure. */
const SPAN_SHARE = 0.7;
/** A text column runs between these shares of the page's text measure. */
const COLUMN_SHARES: readonly [number, number] = [0.3, 0.55];
/** Fewest lines a column holds to count as a band or a text column. */
const MIN_SPAN_LINES = 3;
/** Fewest text columns a page sets beside a band for the band to be set across them. */
const MIN_SPANNED_COLUMNS = 2;

const columnKey = (l: { pageIndex: number; column: number }): string => `${l.pageIndex}:${l.column}`;

/**
 * Bands set across a page's text columns (a box spanning both) and the text
 * columns beside them, by their lines' median width against the page's
 * text measure: a band runs nearly the measure, a text column half of it.
 */
export function spanningColumns(lines: readonly TextLine[]): { bands: Set<string>; columns: Set<string> } {
    const widths = new Map<string, number[]>();
    const extent = new Map<number, [number, number]>();
    for (const l of lines) {
        const start = visibleRuns(l)[0]?.x;
        if (start === undefined) {
            continue;
        }
        widths.set(columnKey(l), [...(widths.get(columnKey(l)) ?? []), l.right - start]);
        const [lo, hi] = extent.get(l.pageIndex) ?? [start, l.right];
        extent.set(l.pageIndex, [Math.min(lo, start), Math.max(hi, l.right)]);
    }
    const median = (ws: readonly number[]): number => [...ws].sort(numAsc)[Math.floor(ws.length / 2)] ?? 0;
    const bands = new Set<string>();
    const columns = new Set<string>();
    const byPage = new Map<number, { key: string; share: number }[]>();
    for (const [key, ws] of widths) {
        const page = Number(key.split(":")[0]);
        const [lo, hi] = extent.get(page) ?? [0, 0];
        if (ws.length >= MIN_SPAN_LINES && hi > lo) {
            byPage.set(page, [...(byPage.get(page) ?? []), { key, share: median(ws) / (hi - lo) }]);
        }
    }
    for (const cols of byPage.values()) {
        const narrow = cols.filter((c) => c.share >= COLUMN_SHARES[0] && c.share <= COLUMN_SHARES[1]);
        if (narrow.length < MIN_SPANNED_COLUMNS) {
            continue;
        }
        for (const c of cols.filter((c) => c.share >= SPAN_SHARE)) {
            bands.add(c.key);
            for (const n of narrow) {
                columns.add(n.key);
            }
        }
    }
    return { bands, columns };
}

/** A line opening on a bold label closed by a colon: "Label: value". */
const opensOnLabel = (l: TextLine): boolean => {
    const [lead] = visibleRuns(l);
    return lead !== undefined && lead.weight === "bold" && /\p{L}.*:\s*$/u.test(lead.text);
};

/**
 * Lines of a block of fields: consecutive lines sharing a left edge, each
 * opening on a bold label. A figure's labels are placed freely; a block of
 * `Label: value` lines set in from the column's edge is text, not a figure.
 */
function fieldBlocks(column: readonly TextLine[]): Set<TextLine> {
    const out = new Set<TextLine>();
    let block: TextLine[] = [];
    const close = (): void => {
        if (block.length >= MIN_SET_APART_FIELDS) {
            for (const l of block) {
                out.add(l);
            }
        }
        block = [];
    };
    for (const l of column) {
        const first = block[0];
        if (!opensOnLabel(l)) {
            close();
            continue;
        }
        if (first !== undefined && Math.abs(lineStart(l) - lineStart(first)) > EDGE_TOLERANCE) {
            close();
        }
        block.push(l);
    }
    close();
    return out;
}

/**
 * Chapter titles: lines set at `DISPLAY_HEADING_SIZE` times the text's size
 * or more, of a word or more, each the topmost line of its page column.
 */
export function chapterTitles(lines: readonly TextLine[], textSize: number): TextLine[] {
    const topOf = new Map<string, number>();
    for (const l of lines) {
        const key = `${l.pageIndex}:${l.column}`;
        topOf.set(key, Math.max(topOf.get(key) ?? Number.NEGATIVE_INFINITY, l.y));
    }
    return lines.filter(
        (l) =>
            textSize > 0 &&
            Math.max(...l.runs.map((r) => r.size)) >= DISPLAY_HEADING_SIZE * textSize &&
            (l.text.match(/\p{L}/gu)?.length ?? 0) >= MIN_DISPLAY_LETTERS &&
            l.y === topOf.get(`${l.pageIndex}:${l.column}`),
    );
}

/**
 * Every line of a table caption: the line opening "Table N-N:", the lines in
 * its face that carry on along its baseline (a caption set across the page's
 * columns), and the lines it wraps onto directly beneath.
 */
function captionLines(lines: readonly TextLine[]): Set<TextLine> {
    const out = new Set<TextLine>();
    for (const start of lines.filter((l) => isTableCaption(l.text))) {
        const [lead] = visibleRuns(start);
        if (lead === undefined) {
            continue;
        }
        out.add(start);
        let lowest = start.y;
        for (const l of lines) {
            const [r] = visibleRuns(l);
            if (r === undefined || l.pageIndex !== start.pageIndex || faceOf(r) !== faceOf(lead)) {
                continue;
            }
            const alongside = Math.abs(l.y - start.y) <= BASELINE_TOLERANCE;
            const beneath =
                l.column === start.column &&
                lowest - l.y > 0 &&
                lowest - l.y <= HEADING_WRAP_FACTOR * lead.size;
            if (alongside || beneath) {
                out.add(l);
                lowest = Math.min(lowest, l.y);
            }
        }
    }
    return out;
}

/** A gap after a field's label wider than this many font sizes sets its value apart, in a column of its own. */
const SET_APART_GAP_FACTOR = 2.5;
/** A line starting this many points left of a set-apart value does not continue it. */
const SET_APART_SLACK = 4;
/** No labels: a line read without any. */
const NO_LABELS: ReadonlySet<string> = new Set();
/** Fewest words a label printed without its colon runs to. */
const MIN_UNPUNCTUATED_LABEL_WORDS = 2;
/** Fewest times a document prints a label with its colon for the label to be read without one. */
const MIN_LABEL_USES = 3;
/** Fewest set-apart fields in an entry for them to be read as a block of aligned values. */
const MIN_SET_APART_FIELDS = 2;

/**
 * Where a field line's value starts when a wide gap sets it apart from its
 * bold label (the value aligned in a column of its own, as in a block of
 * `Label:    value` lines); null when the value follows the label as running text.
 */
export function setApartValueX(line: TextLine): number | null {
    const runs = visibleRuns(line);
    const valueAt = runs.findIndex((r) => r.weight !== "bold");
    const label = runs[valueAt - 1];
    const value = runs[valueAt];
    if (valueAt < 1 || label === undefined || value === undefined) {
        return null;
    }
    return value.x - (label.x + label.width) > SET_APART_GAP_FACTOR * value.size ? value.x : null;
}

/**
 * A field value ending mid-list — on a separator or conjunction — or
 * mid-phrase, on an article or preposition ("the Navigator makes an"),
 * continues on the next line.
 */
export function valueUnfinished(value: string): boolean {
    const lastWord = /(?<!\p{L})\p{L}+\s*$/u.exec(value)?.[0].trim() ?? "";
    return /(?:[,;&–-]|\b(?:and|or))\s*$/iu.test(value) || FUNCTION_WORDS.has(lastWord);
}

/** A value ending on a full stop (or other sentence end) is complete, whatever the line's length. */
export function endsSentence(value: string): boolean {
    return /[.!?]["”’)]*\s*$/u.test(value);
}

/** Words this long or longer are content words: in a list of names they are capitalised. */
const MIN_CONTENT_WORD = 4;

/**
 * A value that reads as a finished list of names: no sentence, no trailing
 * separator, and every content word outside brackets capitalised ("Psy
 * Rating, Strong Minded, Willpower 40"). Prose ("may re-roll Willpower") and
 * a value broken mid-phrase ("Rank 2 in") are not.
 */
export function nameListValue(value: string): boolean {
    if (value === "" || endsSentence(value) || valueUnfinished(value) || /[.!?]\s/u.test(value)) {
        return false;
    }
    // A bracket left open ("Lore (Glow") breaks the value mid-name.
    if ((value.match(/[([]/gu) ?? []).length > (value.match(/[)\]]/gu) ?? []).length) {
        return false;
    }
    const outside = value.replace(/\([^)]*\)|\[[^\]]*\]/gu, " ");
    const words = outside.match(/\p{L}[\p{L}'’-]*/gu) ?? [];
    return words.every((w) => w.length < MIN_CONTENT_WORD || /^\p{Lu}/u.test(w));
}

/** Text holding a sentence end: a full stop (or other) at its end or before a space. */
function holdsSentence(text: string): boolean {
    return /[.!?]["”’)]*(?:\s|$)/u.test(text);
}

/** Most words an italic lead label carries; longer italic leads are emphasis in running text. */
const MAX_ITALIC_LABEL_WORDS = 2;

/** Indent (in font-sizes) setting a line in from the one above: it opens a paragraph. */
const PARAGRAPH_INDENT = 0.5;

/** Whether a line starts set in from the line above, as a new paragraph does. */
function indentedFrom(line: TextLine, above: TextLine): boolean {
    const start = visibleRuns(line)[0];
    const aboveStart = visibleRuns(above)[0];
    return (
        start !== undefined &&
        aboveStart !== undefined &&
        start.x - aboveStart.x > PARAGRAPH_INDENT * start.size
    );
}

/**
 * A field whose label was printed without its colon: a bold lead the document
 * sets elsewhere as a recurring bold `Label:`, the line's text after it its value.
 */
function unpunctuatedField(
    line: TextLine,
    runs: readonly IRTextRun[],
    recurring: ReadonlySet<string>,
): [string, string] | null {
    const roman = runs.findIndex((r) => r.weight !== "bold");
    if (roman < 1) {
        return null;
    }
    const lead = joinRuns(runs.slice(0, roman)).trim();
    // A one-word bold lead ("RNG 30M") labels a profile's cell, read with its profile.
    if (lead.split(/\s+/u).length < MIN_UNPUNCTUATED_LABEL_WORDS) {
        return null;
    }
    if (!recurring.has(lead) || !line.text.startsWith(lead)) {
        return null;
    }
    const value = line.text.slice(lead.length).trim();
    return value.length > 0 ? [lead, value] : null;
}

/**
 * A `Label: value` line: its label is the lead set apart from the text — in
 * bold, or in italics as a short capitalised label ("Mass: 6 megatonnes").
 */
function fieldOf(
    line: TextLine,
    boldLabels: ReadonlySet<string>,
    recurring: ReadonlySet<string> = new Set(),
): [string, string] | null {
    const runs = visibleRuns(line);
    const first = runs[0];
    if (first === undefined) {
        return null;
    }
    const m = /^(?<label>[^:]{1,40}):\s*(?<value>.*)$/u.exec(line.text);
    const label = m?.groups?.["label"]?.trim();
    const value = m?.groups?.["value"]?.trim();
    if (label === undefined || value === undefined) {
        return unpunctuatedField(line, runs, recurring);
    }
    // A line whose weights were lost (read from the page image) still opens
    // with a label the document sets in bold elsewhere.
    if (first.weight !== "bold" && boldLabels.has(label) && value.length > 0) {
        return [label, value];
    }
    if (first.weight !== "bold") {
        const roman = runs.findIndex((r) => !r.italic);
        const italicLead = joinRuns(roman < 0 ? runs : runs.slice(0, roman));
        const italicLabel =
            first.italic &&
            /^\p{Lu}/u.test(label) &&
            label.split(/\s+/u).length <= MAX_ITALIC_LABEL_WORDS &&
            italicLead.startsWith(label);
        return italicLabel && value.length > 0 ? [label, value] : null;
    }
    // The label must be the bold lead, not a colon somewhere in prose.
    const boldText = joinRuns(runs.filter((r) => r.weight === "bold"));
    return boldText.startsWith(label) ? [label, value] : null;
}

/**
 * Entries in the document. `tableRuns` are the runs already read as a table's
 * header and records: a line made only of them is a table line, never a
 * heading, field or body text.
 */
/**
 * Whether a line lies in a page margin: top and bottom bands hold running
 * heads, feet and folios; a side margin holds thumb-index tabs and marginal
 * notes.
 */
export function marginalIn(ir: IR): (line: TextLine) => boolean {
    const heights = new Map(ir.pages.map((p) => [p.pageIndex, p.height] as const));
    const widths = new Map(ir.pages.map((p) => [p.pageIndex, p.width] as const));
    const bands = marginBandsOf(ir);
    return (l) =>
        inMarginBand(l.y, heights.get(l.pageIndex) ?? 0, bands) ||
        inSideMargin(l.runs[0]?.x ?? 0, l.right, widths.get(l.pageIndex) ?? 0);
}

/** Whether a line lies in a side margin (a thumb-index tab, a marginal note): never a heading. */
export function sideMarginalIn(ir: IR): (line: TextLine) => boolean {
    const widths = new Map(ir.pages.map((p) => [p.pageIndex, p.width] as const));
    return (l) => inSideMargin(l.runs[0]?.x ?? 0, l.right, widths.get(l.pageIndex) ?? 0);
}

/** Lines of its own size within which a heading's next line (wrapped, or its text) follows it. */
const OPENING_REACH = 2.5;

/** Where a line is set: its page, column and baseline. */
export const lineKey = (l: TextLine): string => `${l.pageIndex}:${l.column}:${Math.round(l.y)}`;

/**
 * Lines of a page's top margin band that open its column's text rather than
 * run over it (`lineKey`s). A measured band can reach a column's first line
 * where most pages start their text at one height; repeated running heads
 * and folios are dropped before this, and a heading opening the column
 * there is still a heading: set larger than the body, its wrapped lines (if
 * any) in its own style straight below, then a line at body size (its
 * text, an epigraph, a field) within reach. A title over a statblock's
 * labels, or a scrap at the foot of a page, opens no text.
 */
export function openingBandLines(
    lines: readonly TextLine[],
    marginal: (line: TextLine) => boolean,
    heights: ReadonlyMap<number, number>,
    bodySize: number,
): Set<string> {
    const columns = new Map<string, TextLine[]>();
    for (const l of lines) {
        const key = `${l.pageIndex}:${l.column}`;
        columns.set(key, [...(columns.get(key) ?? []), l]);
    }
    const styleOf = (l: TextLine): string => {
        const first = visibleRuns(l)[0];
        return first === undefined ? "" : `${first.font}|${first.size}|${first.weight}`;
    };
    const sizeOf = (l: TextLine): number => Math.max(0, ...visibleRuns(l).map((r) => r.size));
    const out = new Set<string>();
    for (const column of columns.values()) {
        const down = [...column].sort((a, b) => b.y - a.y);
        down.forEach((l, i) => {
            const top = l.y > (heights.get(l.pageIndex) ?? 0) / 2;
            if (!marginal(l) || !top || out.has(lineKey(l))) {
                return;
            }
            const chain = [l];
            for (const next of down.slice(i + 1)) {
                const prev = chain.at(-1) as TextLine;
                if (prev.y - next.y > OPENING_REACH * sizeOf(prev)) {
                    return;
                }
                if (styleOf(next) === styleOf(l)) {
                    chain.push(next);
                    continue;
                }
                if (sizeOf(next) <= bodySize + LEVEL_STEP && sizeOf(l) > sizeOf(next)) {
                    for (const c of chain) {
                        out.add(lineKey(c));
                    }
                }
                return;
            }
        });
    }
    return out;
}

/**
 * Each page's running text: the margin lines, and the labels set sideways on
 * its edge, that repeat on many pages, other than folios. A running head names
 * the part of the book its page belongs to ("II: Lanterns"), a section no
 * heading on the page may repeat.
 */
export function runningHeads(ir: IR): Map<number, string[]> {
    const marginal = marginalIn(ir);
    const lines = buildLines(ir);
    const kept = new Set(withoutRunningFurniture(lines, marginal));
    const heads = new Map<number, string[]>();
    const add = (pageIndex: number, text: string): void => {
        if (/\p{L}/u.test(text)) {
            heads.set(pageIndex, [...(heads.get(pageIndex) ?? []), text]);
        }
    };
    for (const line of lines) {
        if (!kept.has(line)) {
            add(line.pageIndex, line.text);
        }
    }
    const edgePages = new Map<string, number>();
    for (const page of ir.pages) {
        for (const label of new Set(page.edgeText)) {
            edgePages.set(label, (edgePages.get(label) ?? 0) + 1);
        }
    }
    for (const page of ir.pages) {
        for (const label of page.edgeText) {
            if ((edgePages.get(label) ?? 0) >= FURNITURE_PAGES) {
                add(page.pageIndex, label);
            }
        }
    }
    return heads;
}

/** Fewest lines of text on each side of a table for it to be an inset between columns. */
const MIN_BESIDE_LINES = 3;
/** Lines of leading above and below a table within which text sits beside it. */
const BESIDE_REACH_LINES = 2;
/** Ordinary leading, in type sizes. */
const LINE_LEADING = 1.2;
/** Points within which a column of the page above starts where the text beside a table does. */
const BESIDE_EDGE_TOLERANCE = 4;

/**
 * A table set between two columns of running text: the text on each side of
 * it is no single column, though the page's column detection may give the
 * whole band one (the table bridges the gutter). Each side is read as the
 * column it carries on — the page's column above it starting at its edge —
 * or, with none, the text right of the table as a column of its own after
 * the left's.
 */
export function besideInsetTables(ir: IR, tableRuns: ReadonlySet<IRTextRun>): IR {
    const visible = ir.runs.filter((r) => r.text.trim().length > 0);
    const byColumn = new Map<string, IRTextRun[]>();
    for (const r of visible) {
        const key = `${r.pageIndex}:${r.column}`;
        byColumn.set(key, [...(byColumn.get(key) ?? []), r]);
    }
    const moved = new Map<IRTextRun, IRTextRun>();
    for (const group of byColumn.values()) {
        const table = group.filter((r) => tableRuns.has(r));
        const [first] = group;
        if (table.length === 0 || first === undefined) {
            continue;
        }
        const left = Math.min(...table.map((r) => r.x));
        const right = Math.max(...table.map((r) => r.x + r.width));
        const sizes = group.map((r) => r.size).sort(numAsc);
        const reach = BESIDE_REACH_LINES * LINE_LEADING * percentile(sizes, 0.5);
        const top = Math.max(...table.map((r) => r.y)) + reach;
        const bottom = Math.min(...table.map((r) => r.y)) - reach;
        const near = group.filter((r) => !tableRuns.has(r) && r.y <= top && r.y >= bottom);
        const before = near.filter((r) => r.x + r.width <= left);
        const after = near.filter((r) => r.x >= right);
        const lineCount = (runs: readonly IRTextRun[]): number =>
            new Set(runs.map((r) => Math.round(r.y))).size;
        if (lineCount(before) < MIN_BESIDE_LINES || lineCount(after) < MIN_BESIDE_LINES) {
            continue;
        }
        const continued = (side: readonly IRTextRun[], fallback: number): number => {
            const edge = Math.min(...side.map((r) => r.x));
            const counts = new Map<number, number>();
            for (const r of visible) {
                if (
                    r.pageIndex === first.pageIndex &&
                    r.column !== first.column &&
                    r.y > top &&
                    Math.abs(r.x - edge) <= BESIDE_EDGE_TOLERANCE
                ) {
                    counts.set(r.column, (counts.get(r.column) ?? 0) + 1);
                }
            }
            const [best] = [...counts].sort((a, b) => b[1] - a[1] || a[0] - b[0]);
            return best?.[0] ?? fallback;
        };
        for (const [side, column] of [
            [before, continued(before, first.column)],
            [after, continued(after, first.column + 0.5)],
        ] as const) {
            for (const r of side) {
                moved.set(r, { ...r, column });
            }
        }
    }
    return moved.size === 0 ? ir : { ...ir, runs: ir.runs.map((r) => moved.get(r) ?? r) };
}

/**
 * Entries headed in the text. `folio` gives a page's printed number: a margin
 * line reading as it (its digits spaced apart or not) is the page's folio and
 * belongs to no entry.
 */
export function detectEntries(
    read: IR,
    tableRuns: ReadonlySet<IRTextRun>,
    folio: (pageIndex: number) => string = () => "",
): Entry[] {
    const ir = besideInsetTables(read, tableRuns);
    const body = bodyStyle(ir);
    const marginal = marginalIn(ir);
    const sideMarginal = sideMarginalIn(ir);
    const isFolio = (l: TextLine): boolean => {
        const printed = folio(l.pageIndex);
        return printed !== "" && marginal(l) && l.text.replace(/\s+/gu, "") === printed;
    };
    // A table's runs are no text: a line sharing a baseline with a table's
    // (a heading beside a header's second line, a field beside a caption) is
    // read without them, its other runs grouped by baseline again (a table's
    // run may have bridged two baselines into one line).
    const unfigured = withoutRunningFurniture(buildLines(ir), marginal).filter((l) => !isFolio(l));
    const prose = withoutFigures(unfigured);
    // A margin line heads nothing, unless it opens its column's text from the top band.
    const opening = openingBandLines(
        unfigured,
        marginal,
        new Map(ir.pages.map((p) => [p.pageIndex, p.height] as const)),
        body.size,
    );
    const barred = (l: TextLine): boolean => sideMarginal(l) || (marginal(l) && !opening.has(lineKey(l)));
    // A chapter's title, set far larger than the text at the head of its
    // column, ends every section before it even where it is read as part of
    // a figure (set off the column's edge beside an epigraph): it opens no
    // entry, but nothing before it carries on past it.
    const kept = new Set(prose);
    const boundaries = new Set(chapterTitles(unfigured, body.size).filter((l) => !kept.has(l)));
    const ordered = [...prose, ...boundaries].sort(
        (a, b) => a.pageIndex - b.pageIndex || a.column - b.column || b.y - a.y,
    );
    const lines = ordered.flatMap((l) => {
        if (boundaries.has(l)) {
            return [l];
        }
        const runs = l.runs.filter((r) => !tableRuns.has(r));
        if (runs.length === l.runs.length) {
            return [l];
        }
        return buildLines({ ...ir, runs }).filter((own) => own.runs.some((r) => r.text.trim().length > 0));
    });
    // Small type set beside a heading's line on its baseline, where the
    // heading wraps on to a line below (a caption's lines, a table's labels
    // set by each), is a line of its own: the heading reads without it and
    // joins its next line. Beside a heading that ends there, it is the
    // heading's own (a profile's class by its name).
    const headingAt = (l: TextLine): Heading | null => headingOf(l, body, barred(l));
    lines.splice(
        0,
        lines.length,
        ...lines.flatMap((l, i) => {
            const sets = setApart(l.runs);
            if (sets.length < 2) {
                return [l];
            }
            const parts = sets.map((set) => lineOf([...set])).filter((p): p is TextLine => p !== null);
            const large = parts.find((p) => p.runs.some((r) => sets[0]?.includes(r)));
            const alone = large === undefined ? null : headingAt(large);
            const whole = headingAt(l);
            if (alone === null || (whole !== null && whole.text === alone.text)) {
                return [l];
            }
            const wraps = lines.slice(i + 1).find((n) => {
                if (n.pageIndex !== l.pageIndex || n.column !== l.column) {
                    return false;
                }
                const own = setApart(n.runs)[0] ?? n.runs;
                const next = lineOf([...own]);
                const h = next === null ? null : headingAt(next);
                return h !== null && h.style === alone.style && l.y - n.y <= HEADING_WRAP_FACTOR * alone.size;
            });
            return wraps === undefined ? [l] : parts;
        }),
    );
    joinLeadIns(lines, body);
    const headingFaces = new Set<string>();
    for (const line of lines) {
        const first = visibleRuns(line)[0];
        if (first !== undefined && headingOf(line, body, barred(line)) !== null) {
            headingFaces.add(faceOf(first));
            headingFaces.add(familyOf(faceOf(first)));
        }
    }
    const columnRights = new Map<string, number[]>();
    for (const l of lines) {
        const key = `${l.pageIndex}:${l.column}`;
        columnRights.set(key, [...(columnRights.get(key) ?? []), l.right]);
    }
    const columnRight = new Map(
        [...columnRights].map(
            ([key, rights]) => [key, percentile(rights.sort(numAsc), EDGE_PERCENTILE)] as const,
        ),
    );
    const columnLefts = new Map<string, number[]>();
    for (const l of lines) {
        const key = `${l.pageIndex}:${l.column}`;
        columnLefts.set(key, [...(columnLefts.get(key) ?? []), visibleRuns(l)[0]?.x ?? l.right]);
    }
    const columnLeft = new Map(
        [...columnLefts].map(
            ([key, lefts]) => [key, percentile(lefts.sort(numAsc), 1 - EDGE_PERCENTILE)] as const,
        ),
    );
    // A panel inset within a column sets its lines to a narrower measure:
    // there a line is full when neighbours of its own end where it does
    // (justified lines end together) at nearly the column's width — not a
    // few short lines that happen to end alike.
    const justified = new Set<TextLine>();
    lines.forEach((l, i) => {
        const key = `${l.pageIndex}:${l.column}`;
        const left = columnLeft.get(key) ?? 0;
        if (l.right - left < PANEL_MEASURE_SHARE * ((columnRight.get(key) ?? 0) - left)) {
            return;
        }
        const together = lines
            .slice(Math.max(0, i - WRAP_WINDOW), i + WRAP_WINDOW + 1)
            .filter(
                (n) =>
                    n !== l &&
                    n.pageIndex === l.pageIndex &&
                    n.column === l.column &&
                    Math.abs(n.right - l.right) <= JUSTIFIED_TOLERANCE,
            );
        if (together.length >= MIN_JUSTIFIED_NEIGHBOURS) {
            justified.add(l);
        }
    });
    // Text set to a narrower measure than its column (an inset block of
    // fields): a line is full when it ends near where the widest of its
    // neighbours starting at its own left edge ends.
    const insetFull = new Set<TextLine>();
    lines.forEach((l, i) => {
        const left = visibleRuns(l)[0]?.x;
        if (left === undefined) {
            return;
        }
        const aligned = lines
            .slice(Math.max(0, i - WRAP_WINDOW), i + WRAP_WINDOW + 1)
            .filter(
                (n) =>
                    n !== l &&
                    n.pageIndex === l.pageIndex &&
                    n.column === l.column &&
                    Math.abs((visibleRuns(n)[0]?.x ?? Number.NaN) - left) <= JUSTIFIED_TOLERANCE,
            );
        const widest = Math.max(...aligned.map((n) => n.right));
        if (aligned.length >= MIN_JUSTIFIED_NEIGHBOURS && l.right >= widest - WRAP_SLACK) {
            insetFull.add(l);
        }
    });
    const wrapped = (l: TextLine): boolean =>
        justified.has(l) ||
        insetFull.has(l) ||
        l.right >= (columnRight.get(`${l.pageIndex}:${l.column}`) ?? 0) - WRAP_SLACK;
    /** A field value runs on when its line wraps before the value ends a sentence, or it ends mid-list. */
    const continues = (l: TextLine, value: string): boolean =>
        (wrapped(l) && !endsSentence(value)) || valueUnfinished(value);

    const entries: Entry[] = [];
    const spanning = spanningColumns(lines);
    /** The entry open before a box's heading: it resumes in the columns after the box. */
    let resume: { entry: Entry; line: TextLine | null; stack?: Heading[] } | null = null;
    /** Where the entry a box inset in its column interrupted carries on: that column's edge. */
    const insetOpenings = insetBoxOpenings(lines, body.size, marginal);
    let insetBox: { pageIndex: number; column: number; edge: number; back: TextLine | null } | null = null;
    const stack: Heading[] = [];
    /**
     * The closing heading of a contents list (a run of headings at one size
     * with nothing under them, as a chapter's opening page lists its parts):
     * it heads its own text but no headings after it.
     */
    const listed = new Set<Heading>();
    const tablesByPage = new Map<number, IRTextRun[]>();
    for (const r of tableRuns) {
        tablesByPage.set(r.pageIndex, [...(tablesByPage.get(r.pageIndex) ?? []), r]);
    }
    /** Whether `a` comes after `b` in reading order (page, column, top to bottom). */
    const follows = (
        a: { pageIndex: number; column: number; y: number },
        b: { pageIndex: number; column: number; y: number },
    ): boolean =>
        a.pageIndex !== b.pageIndex
            ? a.pageIndex > b.pageIndex
            : a.column !== b.column
              ? a.column > b.column
              : a.y < b.y;
    /**
     * Whether a table is set between two lines: a heading over one has
     * something under it, though no line of the table joins its entry.
     */
    const tableBetween = (from: TextLine, to: TextLine): boolean => {
        for (let page = from.pageIndex; page <= to.pageIndex; page++) {
            if ((tablesByPage.get(page) ?? []).some((r) => follows(r, from) && follows(to, r))) {
                return true;
            }
        }
        return false;
    };
    /** Headings in a row at one size, each with nothing under it. */
    let emptySiblings = 0;
    let current: Entry | null = null;
    /** The open entry's (last) heading line. */
    let headingLine: TextLine | null = null;
    /** The last line read that is no table caption. */
    let lastText: TextLine | null = null;
    let lastFieldWrapped = false;
    /** The line a field value last ended on, while nothing else has followed it. */
    let lastFieldLine: TextLine | null = null;
    let lastValueX: number | null = null;
    let setApartFields = 0;
    let bodyLines: string[] = [];
    /** Whether every body line the open entry has is set beside its heading (see `ASIDE_SHARE`). */
    let onlyAsides = false;
    let lastBody: TextLine | null = null;
    /**
     * A finished list of names whose line wrapped, then ran on into a line
     * opening on a capital: held until the run-on ends, when, if what ran on
     * holds a sentence, it was the entry's text set at the field's own left
     * edge, not more of the list.
     */
    let held: { field: [string, string]; before: string; lines: TextLine[] } | null = null;
    /** `next` is the line after the run-on, when one follows in the entry. */
    const settle = (next?: TextLine): void => {
        if (held === null) {
            return;
        }
        const { field, before, lines: ranOn } = held;
        held = null;
        const text = ranOn.map((l) => l.text).join(" ");
        // More names closed by a full stop ("Strong Minded, Willpower 40.") stay the field's.
        if (!holdsSentence(text) || nameListValue(text.replace(/[.!?]["”’)]*\s*$/u, ""))) {
            return;
        }
        // The entry's text opens with a paragraph indent where it has one: a
        // run-on at the margin followed, at line spacing, by a line indented
        // from it was the value's own end ("Basic" / "Weapon Training in at
        // least two groups of weapons."), the indented line the text.
        const [firstRan] = ranOn;
        const lastRan = ranOn.at(-1);
        const ranLeft = firstRan === undefined ? undefined : visibleRuns(firstRan)[0]?.x;
        const nextLeft = next === undefined ? undefined : visibleRuns(next)[0]?.x;
        if (
            next !== undefined &&
            lastRan !== undefined &&
            ranLeft !== undefined &&
            nextLeft !== undefined &&
            followsInColumn(lastRan, next) &&
            nextLeft - ranLeft > JUSTIFIED_TOLERANCE &&
            nextLeft - ranLeft <= MAX_PARAGRAPH_INDENT * Math.max(...next.runs.map((r) => r.size))
        ) {
            return;
        }
        field[1] = before;
        bodyLines.push(...ranOn.map((l) => l.text));
        lastBody = ranOn.at(-1) ?? lastBody;
    };

    const close = (): void => {
        settle();
        if (current !== null) {
            current.body = bodyLines
                .join(" ")
                .replace(/[^\S\n]+/gu, " ")
                .replace(/ ?\n\n ?/gu, PARAGRAPH_BREAK)
                .trim();
            // An entry taken up again after a box set in its column is already among them.
            if (!entries.includes(current)) {
                entries.push(current);
            }
        }
        current = null;
        bodyLines = [];
        lastBody = null;
    };
    /** Whether `line` is set beside the open entry's heading line (see `ASIDE_SHARE`). */
    const besideHeading = (line: TextLine): boolean => {
        const at = headingLine;
        const size = current?.heading.size;
        if (at === null || size === undefined || line.pageIndex !== at.pageIndex) {
            return false;
        }
        const left = Math.min(...visibleRuns(line).map((r) => r.x));
        const headingLeft = Math.min(...visibleRuns(at).map((r) => r.x));
        return (
            Math.max(...line.runs.map((r) => r.size)) <= ASIDE_SHARE * size &&
            (left >= at.right || line.right <= headingLeft)
        );
    };
    /** `line` follows `above` at line spacing, in its column and at its left edge. */
    /** The line follows the one above in its column at line spacing. */
    const followsInColumn = (above: TextLine, line: TextLine): boolean => {
        if (above.pageIndex !== line.pageIndex || above.column !== line.column) {
            return false;
        }
        const size = Math.max(...line.runs.map((r) => r.size));
        const gap = above.y - line.y;
        return gap > 0 && gap <= PARAGRAPH_GAP_FACTOR * size;
    };
    /** …and starts where it starts. */
    const closesUp = (above: TextLine, line: TextLine): boolean =>
        followsInColumn(above, line) &&
        Math.abs((visibleRuns(line)[0]?.x ?? Number.NaN) - (visibleRuns(above)[0]?.x ?? Number.NaN)) <=
            JUSTIFIED_TOLERANCE;
    /** A wider gap than line spacing above a body line opens a new paragraph. */
    const opensParagraph = (line: TextLine): boolean => {
        if (lastBody === null || lastBody.pageIndex !== line.pageIndex || lastBody.column !== line.column) {
            return false;
        }
        const size = Math.max(...line.runs.map((r) => r.size));
        return lastBody.y - line.y > PARAGRAPH_GAP_FACTOR * size;
    };

    const noLabels = new Set<string>();
    const boldLabels = new Set(
        lines
            .filter((l) => visibleRuns(l)[0]?.weight === "bold")
            .map((l) => fieldOf(l, noLabels)?.[0])
            .filter((label) => label !== undefined),
    );
    const labelUses = new Map<string, number>();
    for (const line of lines) {
        const label = visibleRuns(line)[0]?.weight === "bold" ? fieldOf(line, noLabels)?.[0] : undefined;
        if (label !== undefined) {
            labelUses.set(label, (labelUses.get(label) ?? 0) + 1);
        }
    }
    // A label printed without its colon is read only where the document sets it, colon and all, as a recurring field.
    const recurringLabels = new Set(
        [...labelUses].filter(([, n]) => n >= MIN_LABEL_USES).map(([label]) => label),
    );
    const captions = captionLines(lines);
    let previous: TextLine | null = null;
    for (const line of lines) {
        // A table caption, however its text is laid out, labels a table.
        if (captions.has(line)) {
            previous = line;
            continue;
        }
        if (boundaries.has(line)) {
            close();
            current = null;
            stack.length = 0;
            continue;
        }
        const heading = headingOf(line, body, barred(line), headingFaces);
        const prevLine = previous;
        const prevText = lastText;
        previous = line;
        if (!marginal(line)) {
            lastText = line;
        }
        if (heading !== null && current !== null && prevLine !== null) {
            const open: Entry = current;
            // A heading line straight under a heading line of the same style,
            // before any fields or body, is the same heading wrapped. One broken
            // off inside an open bracket ("Name (Advanced,") is set a little
            // further from its closing line.
            // So is one broken off on a connecting word ("Name, Keeper of" /
            // "the Place"): the line cannot end the heading.
            const openText = open.heading.text.trim();
            const unfinished =
                /\([^)]*$/u.test(openText) ||
                FUNCTION_WORDS.has(openText.split(/\s+/u).at(-1)?.toLowerCase() ?? "");
            // Lines set beside the heading between its lines leave it unbroken.
            const above = bodyLines.length === 0 ? prevLine : onlyAsides ? headingLine : null;
            const wrappedHeading =
                open.fields.length === 0 &&
                above !== null &&
                open.heading.style === heading.style &&
                above.pageIndex === line.pageIndex &&
                above.column === line.column &&
                above.y - line.y <=
                    (unfinished ? OPEN_HEADING_WRAP_FACTOR : HEADING_WRAP_FACTOR) * heading.size;
            // A heading line opening the next column on the page, set like a
            // heading line that closed the column before with nothing after it
            // but a table (its runs no text), a caption or the page's margin
            // (a folio), is that heading wrapped across the columns under its
            // table.
            const wrappedAcross =
                open.fields.length === 0 &&
                open.heading.style === heading.style &&
                prevText !== null &&
                headingLine === prevText &&
                prevText.pageIndex === line.pageIndex &&
                prevText.column + 1 === line.column;
            if (wrappedHeading || wrappedAcross) {
                open.heading.text = `${open.heading.text} ${heading.text}`;
                headingLine = line;
                continue;
            }
        }
        // A box set across the page's columns interrupts the entry open
        // before it: its heading heads the box alone, and the columns after
        // it carry on the entry it interrupted.
        // So does a box inset in its column: the entry carries on at the
        // column's edge below it.
        const pastInsetBox =
            insetBox !== null &&
            line.pageIndex === insetBox.pageIndex &&
            line.column === insetBox.column &&
            (line === insetBox.back || Math.abs(lineStart(line) - insetBox.edge) <= EDGE_TOLERANCE);
        if (
            heading === null &&
            resume !== null &&
            headingLine !== null &&
            ((spanning.bands.has(columnKey(headingLine)) &&
                line.pageIndex === headingLine.pageIndex &&
                spanning.columns.has(columnKey(line))) ||
                pastInsetBox)
        ) {
            insetBox = null;
            const back: Entry = resume.entry;
            const backLine: TextLine | null = resume.line;
            const backStack = resume.stack;
            resume = null;
            close();
            // It reads on after the box: what follows it is its own. An entry
            // a box set in its column interrupted keeps its place, ahead of the
            // box; one a box across the columns interrupted reads on after it.
            const at = entries.indexOf(back);
            if (backStack === undefined && at >= 0) {
                entries.splice(at, 1);
            }
            current = back;
            bodyLines = back.body.length > 0 ? [back.body] : [];
            headingLine = backLine;
            onlyAsides = false;
            if (backStack === undefined) {
                while (stack.length > 0 && stack.at(-1) !== back.heading) {
                    stack.pop();
                }
            } else {
                // The box's title may have closed the entry's own sections: they come back as they were.
                stack.splice(0, stack.length, ...backStack);
            }
            lastFieldWrapped = false;
            lastFieldLine = null;
            lastValueX = null;
        }
        if (heading !== null) {
            const before: Entry | null = current;
            const beforeLine: TextLine | null = headingLine;
            if (spanning.bands.has(columnKey(line))) {
                insetBox = null;
                // A heading smaller than the open entry's, in a band across the
                // columns, opens a box within it; further headings in the box keep it.
                const inBox =
                    beforeLine !== null &&
                    spanning.bands.has(columnKey(beforeLine)) &&
                    beforeLine.pageIndex === line.pageIndex;
                if (!inBox) {
                    resume =
                        before !== null &&
                        heading.size < before.heading.size - LEVEL_STEP &&
                        line.pageIndex - before.heading.pageIndex <= 1
                            ? { entry: before, line: beforeLine }
                            : null;
                }
            } else if (insetOpenings.has(line)) {
                // A heading opening its column in a box set in from the column's
                // edge, titled no larger than the entry open before it, heads the
                // box alone: the entry carries on at the edge below the box.
                resume =
                    before !== null &&
                    line.pageIndex - before.heading.pageIndex <= 1 &&
                    heading.size <= before.heading.size + LEVEL_STEP
                        ? { entry: before, line: beforeLine, stack: [...stack] }
                        : null;
                insetBox =
                    resume === null
                        ? null
                        : {
                              pageIndex: line.pageIndex,
                              column: line.column,
                              edge: insetOpenings.get(line)?.edge ?? 0,
                              back: insetOpenings.get(line)?.back ?? null,
                          };
            } else {
                resume = null;
                insetBox = null;
            }
            close();
            const sibling = before !== null && Math.abs(before.heading.size - heading.size) < LEVEL_STEP;
            const empty =
                before !== null &&
                before.fields.length === 0 &&
                before.body.trim().length <= 2 &&
                (headingLine === null || !tableBetween(headingLine, line));
            emptySiblings = sibling && empty ? emptySiblings + 1 : 0;
            while (
                (stack.at(-1)?.size ?? Number.POSITIVE_INFINITY) <= heading.size + LEVEL_STEP ||
                listed.has(stack.at(-1) ?? heading)
            ) {
                stack.pop();
            }
            if (emptySiblings >= MIN_CONTENTS_LIST - 1) {
                listed.add(heading);
            }
            current = {
                heading,
                sections: stack.map((h) => h.text),
                fields: [],
                body: "",
                ...(insetOpenings.has(line) && insetBox !== null ? { box: true } : {}),
            };
            headingLine = line;
            onlyAsides = true;
            stack.push(heading);
            lastFieldWrapped = false;
            lastFieldLine = null;
            lastValueX = null;
            setApartFields = 0;
            continue;
        }
        if (current === null) {
            continue;
        }
        const entry: Entry = current;
        // A line set beside the heading, before anything under it, is no
        // field of the entry's ("Level: 0-499" by a table's caption).
        if (onlyAsides && entry.fields.length === 0 && besideHeading(line)) {
            bodyLines.push(line.text);
            lastBody = line;
            continue;
        }
        // A colon-less label opens a line of its own: one continuing a sentence
        // ("… a Difficult (-10)" / "Focus Power Test …") is that sentence's words.
        const opensLine =
            prevText === null ||
            prevText === headingLine ||
            prevText === lastFieldLine ||
            endsSentence(prevText.text) ||
            indentedFrom(line, prevText);
        const field = fieldOf(line, boldLabels, opensLine ? recurringLabels : NO_LABELS);
        if (field !== null) {
            settle();
            entry.fields.push(field);
            fieldPages.set(field, line.pageIndex);
            lastFieldWrapped = continues(line, field[1]);
            lastFieldLine = line;
            lastValueX = setApartValueX(line);
            setApartFields += lastValueX === null ? 0 : 1;
            continue;
        }
        const last = entry.fields[entry.fields.length - 1];
        // A line starting past the right end of an open field's line, on its
        // page, is the column beside it (prose set next to a boxed block of
        // fields): the entry's text, and the field may still run on below.
        const besideField =
            lastFieldLine !== null &&
            last !== undefined &&
            !endsSentence(last[1]) &&
            line.pageIndex === lastFieldLine.pageIndex &&
            (visibleRuns(line)[0]?.x ?? 0) > lastFieldLine.right + (visibleRuns(line)[0]?.size ?? 0);
        if (besideField) {
            bodyLines.push(line.text);
            lastBody = line;
            continue;
        }
        // In a block of fields whose values are set apart in a column of their
        // own, a value runs on only in that column: a line back at the margin
        // is the entry's text.
        const atMargin =
            lastValueX !== null &&
            setApartFields >= MIN_SET_APART_FIELDS &&
            (visibleRuns(line)[0]?.x ?? 0) < lastValueX - SET_APART_SLACK;
        // A value whose sentence ends just at the line's end may still run on:
        // the next line follows at line spacing in the same column and within
        // the value's own measure (text set wider is the entry's own).
        const runsOn =
            lastFieldLine !== null &&
            last !== undefined &&
            wrapped(lastFieldLine) &&
            endsSentence(last[1]) &&
            closesUp(lastFieldLine, line) &&
            line.right <= lastFieldLine.right + WRAP_SLACK;
        // A value left mid-sentence runs on into the line beneath it that opens
        // in lower case — no paragraph does — wherever that line starts (a
        // text layer may under-report the value line's width). A finished
        // list of names ("Toughness 40") is no sentence left open, and small
        // capitals whose case was lost ("lA S c A n n o n") open no sentence.
        const lowerRunsOn =
            lastFieldLine !== null &&
            last !== undefined &&
            !endsSentence(last[1]) &&
            !nameListValue(last[1]) &&
            /^\p{Ll}/u.test(line.text) &&
            !scrambledCase(line.text) &&
            followsInColumn(lastFieldLine, line);
        if ((lastFieldWrapped || runsOn || lowerRunsOn) && last !== undefined && !atMargin) {
            if (held !== null && held.field === last) {
                held.lines.push(line);
            } else if (lastFieldWrapped && nameListValue(last[1]) && /^\p{Lu}/u.test(line.text)) {
                held = { field: last, before: last[1], lines: [line] };
            }
            last[1] = `${last[1]} ${line.text}`.trim();
            lastFieldWrapped = continues(line, last[1]);
            lastFieldLine = line;
            continue;
        }
        settle(line);
        lastFieldWrapped = false;
        lastFieldLine = null;
        if (opensParagraph(line)) {
            bodyLines.push(PARAGRAPH_BREAK);
        }
        if (!besideHeading(line)) {
            onlyAsides = false;
        }
        bodyLines.push(line.text);
        lastBody = line;
    }
    close();
    return entries;
}
