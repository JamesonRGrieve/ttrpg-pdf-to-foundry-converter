// SPDX-License-Identifier: AGPL-3.0-or-later
import { OCR_FONT_NAME } from "../ocr/scan-lines.ts";
import type { JsonObject, JsonValue } from "../types/entity.ts";
import {
    type AdvancementTable,
    characteristicCosts,
    type KindOf,
    rankAdvances,
    TIERS,
} from "./career-advancement.ts";
import type { Entry } from "./detect-entries.ts";
import { CHARACTERISTICS } from "./entry-types.ts";
import { FUNCTION_WORDS, titleCase } from "./names.ts";
import { inlineGrantFields, startingGrants } from "./origin-paths.ts";
import type { OriginStepDef } from "./targets.ts";

/**
 * An alternative career: a path a character of a printed host career may
 * take from one of its ranks on, replacing that career's advances. The book
 * prints it as an entry whose fields name the career it requires ("Required
 * Career: Lamplighter") and the rank it opens at ("Alternate Rank: 4 or
 * higher"), with its own tables of rank titles, advances and changed
 * characteristic costs after it.
 */
export interface AlternativeCareer {
    name: string;
    pageIndex: number;
    description: string;
    /** What a path taking a career's first rank in its place starts with, in an origin's grants shape. */
    grants?: JsonObject;
    /** The schema's `careerAdvancement`, `alternativeTo` among it. */
    careerAdvancement: JsonObject;
    /** The tables read into it: no other career's. */
    tables: Set<AdvancementTable>;
}

/**
 * A path's name as its heading prints it, without "Becoming a", each word
 * capitalised but inner function words: small capitals whose case the text
 * layer lost ("Sister oblatia", "MeChaniCuS SeCuTor") read in title case.
 */
function nameOf(heading: string): string {
    const words = heading
        .replace(/\s+/gu, " ")
        .replace(BECOMING, "")
        .trim()
        // A word in capitals whose last letter is the initial of the word
        // after it, set in small capitals the text layer lost ("WICKL ane").
        .replace(/(?<=\b\p{Lu}{2,})(\p{Lu}) (?=\p{Ll}{2,}\b)/gu, " $1")
        .split(" ");
    // A display initial set apart from the rest of its word ("S ky Terror")
    // is that word's, with every lower-case fragment the rest broke into
    // ("B at tlesuit Pilot"), up to the next capitalised word.
    const initial =
        words.length > 1 &&
        /^\p{Lu}$/u.test(words[0] ?? "") &&
        !FUNCTION_WORDS.has((words[0] ?? "").toLowerCase());
    const fragments = words.slice(1).findIndex((w) => !/^\p{Ll}/u.test(w));
    const parts = 1 + Math.max(1, fragments < 0 ? words.length - 1 : fragments);
    const joined = initial
        ? [
              words
                  .slice(0, parts)
                  .map((w, i) => (i === 0 ? w : w.toLowerCase()))
                  .join(""),
              ...words.slice(parts),
          ]
        : words;
    return titleCase(joined.join(" ").toUpperCase());
}

/** Whether a title line breaks off before its end: on a function word, or as one short word. */
const brokenTitle = (text: string): boolean => {
    const words = text.trim().split(/\s+/u);
    return (
        FUNCTION_WORDS.has((words.at(-1) ?? "").toLowerCase()) ||
        (words.length === 1 && text.trim().length <= 3)
    );
};

/** Articles: they may open a heading of its own. */
const ARTICLES: ReadonlySet<string> = new Set(["a", "an", "the"]);

/** How far apart two sizes the page image alone measured may be and still be one size, as a share of the larger. */
const SCANNED_SIZE_SLACK = 0.1;

/**
 * Whether two headings are set in one face and size. A size the page image
 * alone supplied is measured from the glyphs, and two lines of one size come
 * out a little apart: those match within a slack.
 */
const sameType = (a: Entry["heading"], b: Entry["heading"]): boolean => {
    const [fontA, , weightA] = a.style.split("|");
    const [fontB, , weightB] = b.style.split("|");
    if (a.style === b.style || fontA !== fontB || weightA !== weightB || fontA !== OCR_FONT_NAME) {
        return a.style === b.style && a.size === b.size;
    }
    return Math.abs(a.size - b.size) <= SCANNED_SIZE_SLACK * Math.max(a.size, b.size);
};

/**
 * Whether the heading after a title line goes on with it: set in the same
 * face and size on the same page, and opening on a connecting word
 * ("Becoming a Lampwright" / "of the Wick"), which no heading of its own
 * opens on. An article may open one ("The Wick"), so it does not count.
 */
export const continuesTitle = (title: Entry, next: Entry | undefined): boolean => {
    const first = (next?.heading.text.trim().split(/\s+/u)[0] ?? "").toLowerCase();
    return (
        next !== undefined &&
        next.heading.pageIndex === title.heading.pageIndex &&
        sameType(next.heading, title.heading) &&
        FUNCTION_WORDS.has(first) &&
        !ARTICLES.has(first)
    );
};

/** Entries past its fields the last path's section may run on. */
const SECTION_REACH = 8;

/** Whether a text names every characteristic cost tier: the header of a table of costs. */
const namesTiers = (text: string): boolean => TIERS.every((t) => new RegExp(`\\b${t}\\b`, "iu").test(text));

/** A characteristic and a cost at each tier, as a row of a cost table read into prose ("Lamplight 100 250 500 750"). */
const COST_ROW = /(?<name>\p{L}[\p{L} ]*?)\s+(?<costs>\d[\d,]*(?:\s+\d[\d,]*){3})\b/gu;

/** A cost labelled by its tier ("250 (Intermediate)"), four in a row: a cost table's row set as a sentence. */
const TIERED_COSTS = /(?:\d[\d,]*\s*\(\s*\p{L}+\s*\)[\s,;]*(?:and\s+)?){4}/gu;

/** Letters a characteristic's name runs to when a sentence spells it out, not abbreviates it ("Fel", "T"). */
const SPELLED_NAME = 6;

/** Characteristic names a sentence spells out, longest first. */
const CHARACTERISTIC_NAMES = Object.keys(CHARACTERISTICS)
    .filter((n) => n.length >= SPELLED_NAME)
    .sort((a, b) => b.length - a.length);

/**
 * Each characteristic's cost at each tier, from rows of a cost table read
 * into prose, or from a sentence giving each tier's cost by name ("…
 * Lamplight Advances at 100 (Simple), 250 (Intermediate), 500 (Trained), and
 * 750 (Expert)"): the characteristic it names last before them.
 */
function proseCosts(text: string): JsonObject {
    const out: JsonObject = {};
    for (const m of text.matchAll(TIERED_COSTS)) {
        const byTier = new Map(
            [...m[0].matchAll(/(\d[\d,]*)\s*\(\s*(\p{L}+)\s*\)/gu)].map((p) => [
                (p[2] ?? "").toLowerCase(),
                Number((p[1] ?? "").replace(/,/gu, "")),
            ]),
        );
        const sentence = (
            text
                .slice(0, m.index)
                .split(/[.!?]\s/u)
                .at(-1) ?? ""
        ).toLowerCase();
        const named = CHARACTERISTIC_NAMES.map((n) => ({
            n,
            at: sentence.search(new RegExp(`(?<!\\p{L})${n}(?!\\p{L})`, "u")),
        }))
            .filter(({ at }) => at >= 0)
            .sort((a, b) => b.at - a.at || b.n.length - a.n.length)[0];
        const key = named === undefined ? undefined : CHARACTERISTICS[named.n];
        if (key !== undefined && TIERS.every((t) => byTier.has(t))) {
            out[key] = Object.fromEntries(TIERS.map((t) => [t, byTier.get(t) ?? 0]));
        }
    }
    for (const m of text.matchAll(COST_ROW)) {
        const words = (m.groups?.["name"] ?? "").trim().toLowerCase().split(/\s+/u);
        const key = [words.slice(-2).join(" "), words.at(-1) ?? ""]
            .map((n) => CHARACTERISTICS[n])
            .find((k) => k !== undefined);
        const figures = (m.groups?.["costs"] ?? "").split(/\s+/u).map((f) => Number(f.replace(/,/gu, "")));
        if (key !== undefined && figures.length === TIERS.length) {
            out[key] = Object.fromEntries(TIERS.map((t, i) => [t, figures[i] ?? 0]));
        }
    }
    return out;
}

/** Pages past its entry an alternative career's tables may run on. */
const TABLE_PAGE_REACH = 2;

/**
 * A heading that says how to take the path ("Becoming a <Name>"): the name
 * follows it. Its article may run on into the name, the spaces lost
 * ("BECOMINGANLAMPWRIGHT"): "an" before a vowel, "a" before any other letter.
 */
const BECOMING = /^\s*becoming(?:\s+(?:(?:an?|the)(?:\s+|$))?|(?:an(?=[aeiou])|the|a(?![aeiou]))?)/iu;

/** A path's name without the "Becoming a" that opens a heading saying how to take it. */
export function withoutBecoming(name: string): string {
    const rest = name.replace(BECOMING, "").trim();
    return rest.length === 0 || rest === name.trim()
        ? name
        : `${rest.charAt(0).toUpperCase()}${rest.slice(1)}`;
}

/** Headings past a display title its continuation may stand, past overlaid copies. */
const TITLE_COPY_REACH = 3;

/** Prose closing on the opening line of a "Becoming a <Name>" heading the page read as text. */
const BECOMING_CLOSE = /(?:^|[.!?\n]\s*)becoming\s+(?:an?\s+|the\s+)?(?<head>[^.!?\n]{1,60})$/iu;

/** The schema's first rank: ranks are numbered from it. */
const FIRST_RANK = 1;

/** A label naming a rank ("Alternate Rank", "Rank"). */
const RANK_LABEL = /\brank\b/iu;

/** A label naming the experience a character must have spent ("Required Experience"). */
const EXPERIENCE_LABEL = /\bexperience\b|\bxp\b/iu;

/** A rank printed as a line of text: its number, title and the XP band it starts at ("4 Lamp Warden 2,000–2,999"). */
const RANK_LINE =
    /(?:^|\s)(?<rank>\d{1,2})\s+(?<title>\p{Lu}[\p{L}'’-]*(?:\s+[\p{L}'’-]+){0,5}?)\s+(?<xp>\d[\d,]*)\s*[-–—]\s*\d[\d,]*/gu;

/** The ranks a run of prose prints as lines of a rank table whose cells the page lost. */
function rankLines(text: string): { rank: number; title: string; minXp: number | null }[] {
    return [...text.matchAll(RANK_LINE)].map((m) => ({
        rank: Number(m.groups?.["rank"]),
        title: titleCase((m.groups?.["title"] ?? "").trim()),
        minXp: Number((m.groups?.["xp"] ?? "0").replace(/,/gu, "")),
    }));
}

/** A label naming a requirement ("Other Requirements", "Requires"). */
const REQUIREMENT_LABEL = /\brequire/iu;

/** A requirement opening on a rank ("Rank 1", "Rank 4 or more, Willpower 45+"). */
const REQUIRED_RANK = /^\s*rank\s+\d{1,2}\b/iu;

/** A rank that replaces another career's ("Replaces Rank 1 Lamplighter"): that career is its host. */
const REPLACES = /\breplac/iu;

/**
 * A path taking a career's first rank in its place, the career named after
 * that rank ("… replace the Rank 1 Lamplighter listing", "Replaces Rank 1
 * Lamplighter") or before it ("Replaces Lamplighter Rank 1"). A text layer
 * may run the verb into the word before it ("totallyreplace").
 */
const FIRST_RANK_THEN_HOST =
    /[Rr]eplac\p{L}*\s+(?:the\s+)?[Rr]ank\s+1\s+(?<host>\p{Lu}[\p{L}'’-]*(?:\s+\p{Lu}[\p{L}'’-]*)*)/gu;
const HOST_THEN_FIRST_RANK =
    /[Rr]eplac\p{L}*\s+(?![Rr]ank\b)(?<host>\p{Lu}[\p{L}'’-]*(?:\s+\p{Lu}[\p{L}'’-]*)*?)\s+[Rr]ank\s+1\b/gu;

/** The careers a text says a path's first rank replaces, each once, in the order printed. */
function firstRankReplaced(text: string): string[] {
    const found = [...text.matchAll(FIRST_RANK_THEN_HOST), ...text.matchAll(HOST_THEN_FIRST_RANK)]
        .sort((a, b) => (a.index ?? 0) - (b.index ?? 0))
        .map((m) => (m.groups?.["host"] ?? "").trim());
    return found.filter((h, i) => h.length > 0 && found.indexOf(h) === i);
}

/** A label naming a restriction on who may take a path ("Restrictions"). */
const RESTRICTION_LABEL = /\brestrict/iu;

/** The host text of a path that names no career: open to any. */
const ANY_CAREER = "Any";

/**
 * "Any except for A or B", "Any <kind of character> except A": every career
 * but those. A qualifier on the kind of character ("Any Unlit …") stays
 * in the printed requirements.
 */
const ANY =
    /^\s*any\b(?:(?!\b(?:except|but)\b).)*?(?:\b(?:except|but)\b\s*\p{Ll}{0,2}for\s+(?<forRest>.+)|\b(?:except|but)\b\s+(?<rest>.+))?$/iu;

/** Words a host career's printed name runs on into that qualify it ("… who are no longer …"). */
const QUALIFIER = /\s+(?:who|that|which|if|when|with|only)\b.*$/iu;

/** The career names a printed list holds: "A, B, or C" (each name its capitalised words). */
function careerNames(text: string): string[] {
    return text
        .replace(/\.\s*$/u, "")
        .split(/\s*,\s*|\s+or\s+|\s+and\s+/iu)
        .map((item) =>
            item
                .replace(/^(?:and|or)\s+/iu, "")
                .replace(QUALIFIER, "")
                // A word the line broke at its hyphen ("Tech- Priest") is one word.
                .replace(/(\p{L})-\s+(\p{L})/gu, "$1-$2")
                .trim(),
        )
        .map((item) => {
            const words: string[] = [];
            for (const w of item.split(/\s+/u)) {
                if (!/^\p{Lu}/u.test(w)) {
                    break;
                }
                words.push(w);
            }
            return words.join(" ");
        })
        .filter((n) => n.length > 0);
}

/** "no more than 10 Insanity Points", "fewer than 5 Corruption Points": a ceiling on a track. */
const TRACK_CEILING =
    /\b(?<bound>no\s+more\s+than|at\s+most|fewer\s+than|less\s+than|under)\s+(?<points>\d+)\s+(?<track>insanity|corruption)\b/giu;

/** "Willpower 40", "WP 35": a characteristic's minimum. */
const CHARACTERISTIC_MINIMUM = /\b(?<name>[A-Za-z][A-Za-z ]{0,16}?)\s+(?<value>\d{2})\b/gu;

/** The requirements a printed sentence states in the schema's terms. */
function requirementsOf(text: string): JsonObject[] {
    const out: JsonObject[] = [];
    for (const m of text.matchAll(TRACK_CEILING)) {
        const points = Number(m.groups?.["points"] ?? "0");
        const strict = /fewer|less|under/iu.test(m.groups?.["bound"] ?? "");
        const track = (m.groups?.["track"] ?? "").toLowerCase();
        out.push({ type: track, key: track, max: strict ? points - 1 : points });
    }
    for (const m of text.matchAll(CHARACTERISTIC_MINIMUM)) {
        const words = (m.groups?.["name"] ?? "").trim().toLowerCase().split(/\s+/u);
        // The characteristic is the name's last one or two words ("a Willpower 40" → "willpower").
        const key = [words.slice(-2).join(" "), words.at(-1) ?? ""]
            .map((n) => CHARACTERISTICS[n])
            .find((k) => k !== undefined);
        if (key !== undefined) {
            out.push({ type: "characteristic", key, value: Number(m.groups?.["value"]) });
        }
    }
    return out;
}

/** A table of an alternative career's ranks: a rank number, its title and the XP it starts at. */
function titledRanks(table: AdvancementTable): { rank: number; title: string; minXp: number | null }[] {
    const xpCol = table.headers.findIndex((h) => /\bxp\b/iu.test(h));
    return table.rows.flatMap((row) => {
        const rank = row.map((c) => /^\s*(\d{1,2})\s*$/u.exec(c)?.[1]).find((r) => r !== undefined);
        const title = row.find((c, i) => i !== xpCol && /\p{L}/u.test(c));
        const xp = /\d[\d,]*/u.exec(row[xpCol] ?? "")?.[0];
        return rank === undefined || title === undefined
            ? []
            : [
                  {
                      rank: Number(rank),
                      title: titleCase(title.replace(/\s+/gu, " ").trim()),
                      minXp: xp === undefined ? null : Number(xp.replace(/,/gu, "")),
                  },
              ];
    });
}

/** A labelled line ("Required Careers: Scum") read as a heading of its own, or left in the prose. */
const LABELLED_LINE = /^\s*(?<label>\p{L}[\p{L} ]{2,30}):\s*(?<value>\S.*)$/u;

/** The labelled lines an entry's heading or prose carries, as fields. */
function lineFields(entry: Entry): [string, string][] {
    return [entry.heading.text, ...entry.body.split(/\n+/u)].flatMap((line) => {
        const m = LABELLED_LINE.exec(line);
        return m?.groups === undefined
            ? []
            : [[m.groups["label"] ?? "", (m.groups["value"] ?? "").trim()] as [string, string]];
    });
}

/**
 * The document's alternative careers and the advancement tables printed with
 * each: those nearer its fields than any other path's. Their ranks are
 * numbered on the host career's scale; the advances serve every rank of the
 * path, so they open at its first.
 */
export function readAlternativeCareers(
    entries: readonly Entry[],
    tables: readonly AdvancementTable[],
    careerStep: OriginStepDef,
    kindOf: KindOf,
): AlternativeCareer[] {
    const names = careerStep.labels.map((l) => new RegExp(`\\b${l}s?\\b`, "iu"));
    // A host label closing the prose before it, its words run together by the
    // text layer ("… lawlessness, RequiredCareers: Lamplighter").
    const closing = new RegExp(
        `(?:^|[\\s,.;])(?<label>\\p{Lu}\\p{Ll}+\\s*(?:${careerStep.labels.join("|")})s?)\\s*:\\s*(?<value>[^:\\n]+)$`,
        "iu",
    );
    const closingField = (entry: Entry): [string, string][] => {
        const m = closing.exec(entry.body.trim());
        const label = m?.groups?.["label"]?.replace(/(?<=\p{Ll})(?=\p{Lu})/gu, " ");
        return label === undefined ? [] : [[label, (m?.groups?.["value"] ?? "").trim()]];
    };
    const found = entries.flatMap((entry, i) => {
        const named = [...entry.fields, ...lineFields(entry), ...closingField(entry)].find(
            ([label]) => names.some((n) => n.test(label)) && label.trim().split(/\s+/u).length > 1,
        );
        // The rank it opens at, or the experience a character must have spent to take it.
        const rank = entry.fields.find(([label]) => RANK_LABEL.test(label) || EXPERIENCE_LABEL.test(label));
        if (named !== undefined && rank !== undefined) {
            return [{ entry, host: named, rank, starting: false }];
        }
        // A path taking a career's first rank in its place ("All Starting
        // Skills … replace the Rank 1 Lamplighter listing", "Starting Rank:
        // Rank 1 (Replaces Lamplighter Rank 1 …)") opens at the first rank of
        // the careers it says it replaces: those are its hosts, before any it
        // names as required. It prints its career, its rank or its starting grants.
        const replaced = firstRankReplaced(
            [...entry.fields.map(([l, v]) => `${l}: ${v}`), entry.body].join("\n"),
        );
        const replacing = rank !== undefined && REPLACES.test(rank[1]) ? rank : undefined;
        if (
            replaced.length > 0 &&
            (named !== undefined || replacing !== undefined || inlineGrantFields(entry).length > 0)
        ) {
            const host: [string, string] = [named?.[0] ?? "", replaced.join(", ")];
            return [{ entry, host, rank: replacing ?? (["", ""] as [string, string]), starting: true }];
        }
        // A path whose requirements open on a rank ("Requirements: Rank 4 or
        // more, …"), naming no career it branches from, with its advance
        // table printed beside it, is open to every career; its other
        // requirements stay requirements.
        const rankRequired = entry.fields.find(
            ([label, value]) =>
                REQUIRED_RANK.test(value) &&
                !REPLACES.test(value) &&
                (RANK_LABEL.test(label) || REQUIREMENT_LABEL.test(label)),
        );
        const tabled = tables.some(
            (t) =>
                t.kind === "advances" && Math.abs(t.pageIndex - entry.heading.pageIndex) <= TABLE_PAGE_REACH,
        );
        if (named !== undefined || rankRequired === undefined || !tabled) {
            return [];
        }
        // Its host printed just above its fields, set off as an entry of its
        // own; a list broken off on a comma reads on into its heading.
        const before = entries[i - 1];
        const above =
            before?.heading.pageIndex === entry.heading.pageIndex
                ? before.fields.find(
                      ([label]) => names.some((n) => n.test(label)) && label.trim().split(/\s+/u).length > 1,
                  )
                : undefined;
        const host: [string, string] =
            above === undefined
                ? ["", ANY_CAREER]
                : [
                      above[0],
                      /,\s*$/u.test(above[1]) ? `${above[1].trim()} ${entry.heading.text.trim()}` : above[1],
                  ];
        return [{ entry, host, rank: rankRequired, starting: false }];
    });
    const index = new Map(entries.map((e, i) => [e, i] as const));
    // Each one's section opens at its title: the largest heading between the
    // previous one's fields and its own, within a few pages of them.
    const anchors = found.map(({ entry }, k) => {
        const i = index.get(entry) ?? 0;
        const from = k === 0 ? 0 : (index.get(found[k - 1]?.entry ?? entry) ?? 0) + 1;
        const span = entries
            .slice(from, i + 1)
            .filter((e) => e.heading.pageIndex >= entry.heading.pageIndex - TABLE_PAGE_REACH);
        const size = Math.max(...span.map((e) => e.heading.size));
        // The nearest such heading before its fields: a chapter title set as
        // large on an earlier page heads the chapter, not the path.
        let at = span.findLastIndex((e) => e.heading.size === size);
        // A title wrapped over lines opens at its first: a bodiless line as
        // large above it on its page, past bodiless copies of it in another face.
        const bodiless = (e: Entry | undefined): boolean =>
            e !== undefined && e.body.trim().length === 0 && e.fields.length === 0;
        for (
            let k = at - 1;
            k >= 0 && bodiless(span[k]) && span[k]?.heading.pageIndex === span[at]?.heading.pageIndex;
            k--
        ) {
            if (span[k]?.heading.size === size) {
                at = k;
            }
        }
        return span[at] ?? entry;
    });
    // Its name is the heading that says how to take it ("Becoming a <Name>")
    // within its section; else its section's title.
    const namingOf = (k: number): Entry => {
        const entry = found[k]?.entry;
        const anchor = anchors[k];
        if (entry === undefined || anchor === undefined) {
            return anchor ?? entries[0] ?? ({} as Entry);
        }
        const becoming = entries
            .slice(index.get(anchor) ?? 0, (index.get(entry) ?? 0) + 1)
            .reverse()
            .find((e) => BECOMING.test(e.heading.text));
        // "Becoming a" set as a line of its own: the name is the heading after it.
        if (becoming !== undefined) {
            // Or broken off before its end ("Becoming an Order of" / "the Lamp"): it reads on.
            const after = entries[(index.get(becoming) ?? 0) + 1];
            const rest = becoming.heading.text.replace(BECOMING, "").trim();
            return (rest.length === 0 || brokenTitle(rest) || continuesTitle(becoming, after)) &&
                after !== undefined
                ? {
                      ...becoming,
                      heading: { ...becoming.heading, text: `${rest} ${after.heading.text}`.trim() },
                      body: after.body,
                  }
                : becoming;
        }
        // "Becoming a <first line>" read as the close of the prose before a
        // heading that wraps it ("… of the" / "Lamp Wardens"): the two lines are the name.
        const section = entries.slice(index.get(anchor) ?? 0, (index.get(entry) ?? 0) + 1);
        for (const e of [...section].reverse()) {
            const before = entries[(index.get(e) ?? 0) - 1];
            const opening = BECOMING_CLOSE.exec(before?.body.trim() ?? "")?.groups?.["head"];
            if (opening !== undefined) {
                return { ...e, heading: { ...e.heading, text: `${opening} ${e.heading.text}` } };
            }
        }
        // A title broken over lines ("Order of" / "the Lamp") reads on into
        // the line after it; a bodiless display title, into the next heading
        // set in its face, past bodiless copies of it in another.
        const at = index.get(anchor) ?? 0;
        const sameFace = entries
            .slice(at + 1, at + 1 + TITLE_COPY_REACH)
            .find(
                (e, i, all) =>
                    e.heading.style === anchor.heading.style &&
                    e.heading.size === anchor.heading.size &&
                    all.slice(0, i).every((c) => c.body.trim().length === 0 && c.fields.length === 0),
            );
        const after = brokenTitle(anchor.heading.text)
            ? entries[at + 1]
            : anchor.body.trim().length === 0 && anchor.fields.length === 0
              ? sameFace
              : undefined;
        const wraps = after !== undefined && after.heading.pageIndex === anchor.heading.pageIndex;
        return wraps
            ? {
                  ...anchor,
                  heading: { ...anchor.heading, text: `${anchor.heading.text} ${after.heading.text}` },
              }
            : anchor;
    };
    // Each table goes to the path whose fields are nearest it by page. A
    // table as near two paths goes to the one printed before it, unless that
    // one already holds a table no other path is as near and the other holds none.
    const owner = new Map<AdvancementTable, number>();
    const nearest = new Map<AdvancementTable, number[]>();
    for (const t of tables) {
        const distances = found.map(({ entry }) => Math.abs(t.pageIndex - entry.heading.pageIndex));
        const least = Math.min(...distances);
        if (least <= TABLE_PAGE_REACH) {
            nearest.set(
                t,
                distances.flatMap((d, k) => (d === least ? [k] : [])),
            );
        }
    }
    for (const [t, ks] of nearest) {
        if (ks.length === 1 && ks[0] !== undefined) {
            owner.set(t, ks[0]);
        }
    }
    // Whether a path holds an advance table no other path is as near.
    const sure = new Set([...owner].filter(([t]) => t.kind === "advances").map(([, k]) => k));
    for (const [t, ks] of nearest) {
        if (ks.length > 1) {
            const before = ks.filter((k) => (found[k]?.entry.heading.pageIndex ?? 0) <= t.pageIndex).at(-1);
            const bare = ks.find((k) => !sure.has(k));
            owner.set(
                t,
                before !== undefined && sure.has(before) && bare !== undefined
                    ? bare
                    : (before ?? ks[0] ?? 0),
            );
        }
    }
    return found.flatMap(({ entry, host, rank, starting }, k): AlternativeCareer[] => {
        const anchor = anchors[k] ?? entry;
        // Its tables are those nearer its fields than any other path's, by
        // page (a tie goes to the path printed before the table), within a few pages.
        const own = tables.filter((t) => owner.get(t) === k);
        const naming = namingOf(k);
        // The prose from its naming heading to its fields: where a rank table's cells read as text.
        const between = entries.slice(index.get(anchor) ?? 0, (index.get(entry) ?? 0) + 1);
        const printedRanks = [
            ...own.filter((t) => t.kind === "ranks").flatMap(titledRanks),
            ...between.flatMap((e) => rankLines(`${e.heading.text} ${e.body}`)),
        ].filter((r, i, all) => all.findIndex((o) => o.rank === r.rank) === i);
        // The rank it opens at: printed, else the first of its titled ranks.
        const printedRank =
            RANK_LABEL.test(rank[0]) || REQUIRED_RANK.test(rank[1]) ? /\d+/u.exec(rank[1])?.[0] : undefined;
        // A rank printed below the first ("Rank 0 or higher": from the start of
        // the advance scheme) is the schema's first rank, its numbering's floor.
        const fromRank = starting
            ? FIRST_RANK
            : Math.max(FIRST_RANK, Number(printedRank ?? printedRanks[0]?.rank ?? FIRST_RANK));
        const advances = own
            .filter((t) => t.kind === "advances")
            .flatMap((t) => rankAdvances(t.headers, t.rows, kindOf));
        // Changed characteristic costs: a table of them, or one whose cells the
        // page lost into prose under its header line, in the path's section.
        const nextAnchor = anchors[k + 1];
        const section = entries.slice(
            index.get(anchor) ?? 0,
            nextAnchor === undefined ? (index.get(entry) ?? 0) + SECTION_REACH : index.get(nextAnchor),
        );
        const costs = Object.assign(
            {},
            ...section
                .filter((e) => namesTiers(`${e.heading.text} ${e.body}`))
                .map((e) => proseCosts(e.body)),
            // A field may give them as a sentence ("Characteristic Advancements: …").
            ...section.flatMap((e) =>
                e.fields.filter(([, v]) => namesTiers(v)).map(([l, v]) => proseCosts(`${l}: ${v}`)),
            ),
            ...own.filter((t) => t.kind === "characteristics").map((t) => characteristicCosts(t.rows)),
        ) as JsonObject;
        // A path taking a career's first rank prints its rank titles, or its
        // starting grants, in its section after its fields.
        const after = section.slice(section.indexOf(entry));
        if (starting) {
            printedRanks.push(
                ...after
                    .flatMap((e) => rankLines(`${e.heading.text} ${e.body}`))
                    .filter((r, i, all) => all.findIndex((o) => o.rank === r.rank) === i)
                    .filter((r) => !printedRanks.some((o) => o.rank === r.rank)),
            );
        }
        // Its own ranks, else the one it opens at: a path taking only a
        // career's first rank in its place is that rank, by its name.
        const career = printedRanks.length > 1;
        const ranks = (
            printedRanks.length > 0 && (career || !starting)
                ? printedRanks
                : [
                      {
                          rank: fromRank,
                          title: starting ? nameOf(naming.heading.text) : "",
                          minXp: starting ? 0 : null,
                      },
                  ]
        ).map((r, i) => ({
            ...r,
            rank: Math.max(FIRST_RANK, r.rank),
            advances: (i === 0 ? advances : []) as JsonValue[],
        }));
        const hostText = host[1].trim();
        const any = ANY.exec(hostText);
        const except = any?.groups?.["forRest"] ?? any?.groups?.["rest"];
        const requirementFields = [
            ...entry.fields.filter(
                ([label]) => label === host[0] || label === rank[0] || REQUIREMENT_LABEL.test(label),
            ),
            // Who may not take a path taking a career's first rank: printed anywhere in its section.
            ...(starting
                ? section
                      .flatMap((e) => e.fields.filter(([label]) => RESTRICTION_LABEL.test(label)))
                      .slice(0, 1)
                : []),
        ];
        const requirementsText = requirementFields.map(([l, v]) => `${l.trim()}: ${v.trim()}`).join(" ");
        const others = entry.fields
            .filter(([label]) => REQUIREMENT_LABEL.test(label) && label !== host[0])
            .map(([, v]) => v)
            .join(" ");
        const record: AlternativeCareer = {
            name: nameOf(naming.heading.text),
            pageIndex: naming.heading.pageIndex,
            description: [naming.body, entry.body]
                .filter((b, i, all) => b.trim().length > 0 && all.indexOf(b) === i)
                .join("\n\n"),
            tables: new Set(own),
            ...(starting ? { grants: startingGrants(after, entry.heading) } : {}),
            careerAdvancement: {
                characteristicCosts: costs,
                rank1Advances: [],
                ranks,
                alternativeTo: {
                    hosts: [],
                    hostNames: any === null ? careerNames(hostText) : ["*"],
                    excludedHostNames: except === undefined ? [] : careerNames(except),
                    fromRank,
                    // A path printing ranks of its own replaces the career from
                    // the rank it is taken at; else it stands for that one rank.
                    span: career ? "career" : "rank",
                    // One taking a career's first rank in its place is taken
                    // at creation, never later.
                    ...(starting ? { startingOnly: true } : {}),
                    requirements: requirementsOf(others),
                    requirementsText,
                },
            },
        };
        return starting ? [record] : splitByCareer(record, rank[1]);
    });
}

function isJsonObject(v: JsonValue | undefined): v is JsonObject {
    return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** One career group's opening rank in a rank line set per career ("Cleric—Rank 2 or higher; All others—Rank 4 …"). */
const CAREER_RANK = /^\s*(?<who>[^—–;:]+?)\s*[—–-]\s*rank\s+(?<rank>\d{1,2})\b/iu;

/** The group a rank line gives to every career it does not name ("All others"). */
const THE_REST = /^\s*(?:all\s+)?others?\b|^\s*any\s+other\b/iu;

/**
 * A path whose rank line opens at a different rank for different careers is
 * one path per group: the named careers' at their rank (named for them), and
 * the rest's at theirs, under the path's own name.
 */
export function splitByCareer(record: AlternativeCareer, rankText: string): AlternativeCareer[] {
    const groups = rankText
        // Groups part at a semicolon, or a colon where the text layer misread one.
        .split(/\s*[;:]\s*/u)
        .map((part) => CAREER_RANK.exec(part)?.groups)
        .filter((g): g is Record<string, string> => g !== undefined);
    const alt = record.careerAdvancement["alternativeTo"];
    if (groups.length < 2 || !isJsonObject(alt)) {
        return [record];
    }
    const hosts = (alt["hostNames"] as string[] | undefined) ?? [];
    const excluded = (alt["excludedHostNames"] as string[] | undefined) ?? [];
    const named = groups
        .filter((g) => !THE_REST.test(g["who"] ?? ""))
        .flatMap((g) => careerNames(g["who"] ?? ""));
    return groups.map((g) => {
        const rest = THE_REST.test(g["who"] ?? "");
        const own = rest ? [] : careerNames(g["who"] ?? "");
        const hostNames = rest
            ? hosts.includes("*")
                ? ["*"]
                : hosts.filter((h) => !named.includes(h))
            : own;
        return {
            ...record,
            name: rest ? record.name : `${record.name} (${own.join(", ")})`,
            careerAdvancement: {
                ...record.careerAdvancement,
                alternativeTo: {
                    ...alt,
                    hostNames,
                    excludedHostNames: rest && hosts.includes("*") ? [...excluded, ...named] : excluded,
                    fromRank: Math.max(FIRST_RANK, Number(g["rank"])),
                },
            },
        };
    });
}
