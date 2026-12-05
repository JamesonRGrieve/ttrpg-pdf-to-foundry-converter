// SPDX-License-Identifier: AGPL-3.0-or-later
import type { Entity, JsonObject } from "../types/entity.ts";
import type { IRTextRun } from "../types/ir.ts";
import { WEAPON_CLASSES } from "./notation.ts";

/**
 * `system.twoHanded` from the document's own rules: a book sets out how each
 * weapon class is wielded ("Basic weapons normally require two hands …",
 * "Heavy: Such weapons always require two hands …"). A class it says requires
 * two hands gives each weapon of that class the flag, unless a reading set it.
 */

/** "<Class> weapons …", "<Class>: Weapons of this class …", "<Class>: Such weapons …", then "(normally|always) require two hands". */
const CLASS_RULE = new RegExp(
    String.raw`\b(${WEAPON_CLASSES.join("|")})(?:\s+weapons)?\s*:?\s*(?:(?:weapons\s+of\s+this\s+class|such\s+weapons|these\s+weapons)\s+)?(?:(?:normally|always|usually|typically)\s+)?require\s+two\s+hands\b`,
    "giu",
);

/** The weapon classes the document's text says require two hands. */
export function twoHandedClasses(text: string): Set<string> {
    const out = new Set<string>();
    for (const m of text.replace(/\s+/gu, " ").matchAll(CLASS_RULE)) {
        const cls = m[1]?.toLowerCase();
        if (cls !== undefined) {
            out.add(cls);
        }
    }
    return out;
}

const isObject = (v: unknown): v is JsonObject => typeof v === "object" && v !== null && !Array.isArray(v);

/** Flag every weapon (a pack's own, or one embedded in an actor) of a class in `classes` two-handed, unless set. */
export function applyTwoHandedClasses(entities: readonly Entity[], classes: ReadonlySet<string>): void {
    if (classes.size === 0) {
        return;
    }
    const apply = (type: unknown, system: unknown): void => {
        if (
            type === "weapon" &&
            isObject(system) &&
            typeof system["class"] === "string" &&
            classes.has(system["class"]) &&
            system["twoHanded"] === undefined
        ) {
            system["twoHanded"] = true;
        }
    };
    for (const e of entities) {
        apply(e.fields["type"], e.fields["system"]);
        const items = e.fields["items"];
        if (Array.isArray(items)) {
            for (const item of items) {
                if (isObject(item)) {
                    apply(item["type"], item["system"]);
                }
            }
        }
    }
}

/** A footnote's text that says the weapons it marks need two hands. */
const TWO_HANDED_NOTE = /\btwo[-\s]handed\b|\brequires?\s+(?:both|two)\s+hands\b/iu;
/** A run of note marks alone. */
const MARKS_ONLY = /^[†‡*§¶]+$/u;
/** A mark set below this share of the text beside it is a superscript on that text. */
const SUPERSCRIPT_RATIO = 0.8;
/** Widest gap, in the mark's own size, between a name and the superscript after it. */
const MARK_GAP = 2;
/** Widest gap, in type sizes, between the runs of one name. */
const NAME_GAP = 1;

const letters = (s: string): string => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
const sameLine = (a: IRTextRun, b: IRTextRun): boolean => Math.abs(a.y - b.y) < Math.min(a.size, b.size) / 2;

/** The run a superscript mark follows: ending just left of it, its baseline below the mark's. */
function markedRun(pageRuns: readonly IRTextRun[], m: IRTextRun): IRTextRun | undefined {
    return pageRuns
        .filter(
            (r) =>
                r !== m &&
                r.text.trim() !== "" &&
                m.size < SUPERSCRIPT_RATIO * r.size &&
                r.x + r.width <= m.x + 1 &&
                m.x - (r.x + r.width) < MARK_GAP * m.size &&
                r.y <= m.y &&
                m.y - r.y < r.size,
        )
        .sort((a, b) => b.x + b.width - (a.x + a.width))[0];
}

/** The text ending at a run: the runs on its line back from it while they abut. */
function textEndingAt(pageRuns: readonly IRTextRun[], anchor: IRTextRun): string {
    const line = pageRuns.filter((r) => sameLine(r, anchor) && r.x < anchor.x).sort((a, b) => b.x - a.x);
    const parts = [anchor.text];
    let left = anchor.x;
    for (const r of line) {
        if (left - (r.x + r.width) > NAME_GAP * r.size) {
            break;
        }
        parts.unshift(r.text);
        left = r.x;
    }
    return parts.join(" ");
}

/**
 * The names each page marks two-handed: a footnote led by a mark says what
 * the mark means ("† Weapon is Two-Handed"), and that mark set as a
 * superscript after a name marks that name.
 */
export function twoHandedNames(runs: readonly IRTextRun[]): Map<number, Set<string>> {
    const byPage = new Map<number, IRTextRun[]>();
    for (const r of runs) {
        const page = byPage.get(r.pageIndex) ?? [];
        page.push(r);
        byPage.set(r.pageIndex, page);
    }
    const out = new Map<number, Set<string>>();
    for (const [page, pageRuns] of byPage) {
        const marks = pageRuns.filter((r) => MARKS_ONLY.test(r.text.trim()));
        // A footnote: a mark first on its line, the note's text after it.
        const meaning = new Set<string>();
        for (const m of marks) {
            const line = pageRuns.filter((r) => r !== m && sameLine(r, m));
            const first = !line.some((r) => r.x < m.x);
            const note = line
                .filter((r) => r.x >= m.x)
                .sort((a, b) => a.x - b.x)
                .map((r) => r.text)
                .join(" ");
            if (first && TWO_HANDED_NOTE.test(note)) {
                meaning.add(m.text.trim());
            }
        }
        if (meaning.size === 0) {
            continue;
        }
        const names = new Set<string>();
        for (const m of marks.filter((r) => meaning.has(r.text.trim()))) {
            const anchor = markedRun(pageRuns, m);
            if (anchor !== undefined) {
                names.add(letters(textEndingAt(pageRuns, anchor)));
            }
        }
        out.set(page, names);
    }
    return out;
}

/** Flag two-handed each weapon its page's footnote mark says needs two hands, unless set. */
export function applyTwoHandedNames(
    entities: readonly Entity[],
    names: ReadonlyMap<number, ReadonlySet<string>>,
): void {
    for (const e of entities) {
        const system = e.fields["system"];
        if (
            e.fields["type"] === "weapon" &&
            isObject(system) &&
            system["twoHanded"] === undefined &&
            names.get(e.provenance.pageIndex)?.has(letters(String(e.fields["name"] ?? ""))) === true
        ) {
            system["twoHanded"] = true;
        }
    }
}
