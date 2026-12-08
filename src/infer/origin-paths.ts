// SPDX-License-Identifier: AGPL-3.0-or-later
import type { JsonObject, JsonValue } from "../types/entity.ts";
import { type Entry, PARAGRAPH_BREAK } from "./detect-entries.ts";
import { BULLETED_RULE, CHARACTERISTICS } from "./entry-types.ts";
import { caseLost, FUNCTION_WORDS, readsAsProse, rejoinSplitWords, wordsOf } from "./names.ts";
import type { OriginStepDef } from "./targets.ts";

/**
 * Origin-path rules blocks, found by structure: a heading followed directly
 * by sub-headings that are the origin schema's grant labels ("Characteristic
 * Modifiers", "Fate Threshold", "Wounds", "… Aptitude", "… Bonus", "Starting
 * Skills", …), each carrying its value as body text. The labels also name the
 * creation step ("Home World Bonus", "Background Aptitude", "Role Talent").
 * All vocabulary here is the system's origin-path schema.
 */

/**
 * A step label as a pattern: its words, any spacing between them, an optional
 * plural; when `closing`, the label must end the text (its head noun).
 */
function labelPattern(label: string, plural: boolean, closing: boolean): RegExp {
    const words = label.split(/\s+/u).map((w) => w.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&"));
    // A label numbered ("Chapter XIV:", "Section 3") names a division of the
    // book, not the step.
    const unnumbered = "(?!\\s*(?:[IVXLC]+|\\d+)\\b)";
    return new RegExp(
        `\\b${words.join("\\s*")}${plural ? "s?" : ""}${closing ? "\\W*$" : `\\b${unnumbered}`}`,
        "iu",
    );
}

/** The first of the target's steps one of whose labels `text` names. */
function stepNamedIn(
    text: string,
    steps: readonly OriginStepDef[],
    plural: boolean,
    closing: boolean,
): OriginStepDef | undefined {
    return steps.find((s) => s.labels.some((label) => labelPattern(label, plural, closing).test(text)));
}

type GrantField =
    | "modifiers"
    | "fate"
    | "wounds"
    | "aptitudes"
    | "bonus"
    | "skills"
    | "talents"
    | "equipment"
    | "traits"
    | "xpCost"
    | "prerequisites"
    | "changes"
    | "specialAbilities";

/** Grant labels → the grant they carry. */
const LABEL_FIELDS: readonly [RegExp, GrantField][] = [
    [/\bexperience cost\b|^\s*(?:package\s+)?cost\s*$/iu, "xpCost"],
    [/\bprerequisites?\b/iu, "prerequisites"],
    [/\b(?:instant changes|unlocked advances)\b/iu, "changes"],
    [/\bspecial abilit(?:y|ies)\b/iu, "specialAbilities"],
    [/\bcharacteristic modifiers?\b/iu, "modifiers"],
    [/\bfate\b/iu, "fate"],
    [/\bwounds?\b/iu, "wounds"],
    [/\baptitudes?\b/iu, "aptitudes"],
    [/\bbonus(?:es)?\b/iu, "bonus"],
    [/\bskills?\b/iu, "skills"],
    [/\btalents?\b/iu, "talents"],
    [/\b(?:equipment|gear)\b/iu, "equipment"],
    [/\btraits?\b/iu, "traits"],
];

/** A label's text offering its listed items as a choice of one. */
const CHOOSE_ONE = /\bchoose (?:one|1)\b/iu;

/** Labels pricing or gating what they head: one of each per origin. */
const PRICE_FIELDS: ReadonlySet<GrantField> = new Set(["xpCost", "prerequisites"]);

/** Labels carrying prose or conditions rather than a grant. */
const PROSE_FIELDS: ReadonlySet<GrantField> = new Set(["changes", "prerequisites"]);

/** Fewest grant labels that make a heading's sub-headings a rules block. */
const MIN_GRANT_LABELS = 2;
/** Pages before its rules block that the heading naming an origin may sit. */
const NAMING_HEADING_REACH = 1;

/**
 * Characteristic points per sign in a "+ Agility, – Willpower" modifier list
 * (the system's origin-path convention for a single step).
 */
const CHARACTERISTIC_STEP = 5;

/** A skill granted without a stated rank is granted at the scale's first rank. */
const GRANTED_SKILL_LEVEL = "known";
/**
 * A sentence granting skills at a rank of the schema's scale: "… with A and B
 * as Trained … Skills", "… gains A as a Trained … Skill".
 */
const RANKED_SKILLS =
    /\b(?:with|gains?)\s+(?<list>.+?)\s+as\s+(?:an?\s+)?(?<rank>known|trained|experienced|veteran)\b/iu;
/** Items of a prose list: "A, B and C". */
const LIST_AND = /^(?:,\s*(?:and\s+)?|\s+and\s+)/iu;

export interface OriginPathReading {
    name: string;
    step: OriginStepDef;
    pageIndex: number;
    /** The origin's introductory prose (plain text). */
    description: string;
    grants: JsonObject;
    modifiers: Record<string, number>;
    /** Signed changes to the character's resources (`wounds`, `fate`), when printed. */
    resources?: Record<string, number>;
    /** The origin grants a Psy Rating, so it makes the character a psyker. */
    grantsPsychicPowers?: true;
    /** Rules text of a single-effect origin (a table row's effect), plain text. */
    effect?: string;
    /** Experience cost of taking the step, when it has one. */
    xpCost?: number;
    /** Prerequisites to take the step, as printed. */
    requirements?: string;
    /** Read from a summary table row rather than a rules block. */
    fromTable?: boolean;
    /**
     * The origin's own named rules, each printed as a `Name: rules` field
     * beside its grant fields ("Accustomed to Crowds: …"): talents the origin
     * gives, named and described where it prints them.
     */
    rules?: OriginRule[];
}

/** A named rule an origin gives: a `Name: rules` field of its own. */
export interface OriginRule {
    name: string;
    description: string;
    /** The label of the field offering it as one of a choice ("Effect"), when it is an option. */
    choice?: string;
}

/** Most words a field label naming a rule of its own may have. */
const MAX_RULE_NAME_WORDS = 8;

/**
 * Whether a field label that names no grant names a rule of its own: words
 * opening on a capital or a digit-free letter run, short as a name is — not a
 * roll band ("1-2") or a sentence a layout read as a label.
 */
function namesRule(label: string): boolean {
    const words = label.trim().split(/\s+/u);
    return words.length <= MAX_RULE_NAME_WORDS && /^\p{L}/u.test(label.trim()) && !/\d/u.test(label);
}

/**
 * The target's creation step a table caption names ("Random Home World",
 * "Divinations"): the step's label is the caption's head noun, its last word.
 * A caption naming something else of that step ("… Powers") lists no origins.
 */
export function originStepNamedBy(caption: string, steps: readonly OriginStepDef[]): OriginStepDef | null {
    return stepNamedIn(caption, steps, true, true) ?? null;
}

/** Whether `text` names one of the target's creation steps anywhere in it ("Home World or Origin"). */
export function namesOriginStep(text: string, steps: readonly OriginStepDef[]): boolean {
    return stepNamedIn(text, steps, true, false) !== undefined;
}

/**
 * Whether a table whose caption names `captionStep` has its name column
 * headed by another step ("Career" under "Suggested Home Worlds"): its rows
 * pair origins of the two steps, each described where it is printed, rather
 * than being origins of the caption's step.
 */
export function pairsSteps(
    captionStep: OriginStepDef | null,
    headers: readonly string[],
    steps: readonly OriginStepDef[],
): boolean {
    const nameStep = originStepNamedBy(headers[0] ?? "", steps);
    return captionStep !== null && nameStep !== null && nameStep.key !== captionStep.key;
}

/** A roll-band cell: "01", "02-05", "100". */
const ROLL_BAND = /^\d+(?:\s*[-–]\s*\d+)?$/u;

/**
 * "Increase this character's Perception by 5" / "Reduce … Agility
 * characteristic by 3" → characteristic key → points; the amount may carry
 * its sign ("by +2"), and several characteristics may share it ("Weapon Skill
 * and Ballistic Skill each by +2"). A change offered between characteristics
 * ("Agility or Intelligence") is the player's choice, not a fixed modifier.
 */
export function characteristicChanges(effect: string): Record<string, number> {
    const out: Record<string, number> = {};
    const keysOf = (named: string): string[] | null => {
        const keys = named.split(/\s+and\s+/iu).map((n) => CHARACTERISTICS[n.trim().toLowerCase()]);
        return keys.every((k) => k !== undefined) ? (keys as string[]) : null;
    };
    const re =
        /\b(?<verb>increase|reduce|decrease)\s+(?:(?:this character['’]s|his|her|their|your)\s+)?(?:starting\s+)?(?<name>[\p{L} ]+?)\s+(?:characteristics?\s+)?(?:each\s+)?by\s+[+\-–−]?(?<points>\d+)/giu;
    for (const m of effect.matchAll(re)) {
        const keys = keysOf(m.groups?.["name"] ?? "");
        const sign = /^increase$/iu.test(m.groups?.["verb"] ?? "") ? 1 : -1;
        for (const key of keys ?? []) {
            out[key] = sign * Number(m.groups?.["points"] ?? "0");
        }
    }
    // "a +3 increase to both their Perception and Willpower Characteristics":
    // the signed amount before the verb's noun.
    const noun =
        /(?<sign>[+\-–−])\s*(?<points>\d+)\s+(?:increase|decrease|reduction)\s+to\s+(?:both\s+)?(?:(?:his|her|their|your)\s+)?(?:starting\s+)?(?<name>[\p{L} ]+?)(?:\s+characteristics?)?(?=\s*(?:[.,;]|$))/giu;
    for (const m of effect.matchAll(noun)) {
        const keys = keysOf(m.groups?.["name"] ?? "");
        const sign = m.groups?.["sign"] === "+" ? 1 : -1;
        for (const key of keys ?? []) {
            out[key] = sign * Number(m.groups?.["points"] ?? "0");
        }
    }
    return out;
}

/** Shortest characteristic name read after a signed value: full names, never abbreviations. */
const MIN_SIGNED_NAME = 4;

/**
 * "+5 Fellowship, –3 Weapon Skill" → characteristic key → points. Signed
 * values naming anything else ("+2 Wounds") are left out.
 */
export function signedCharacteristicChanges(text: string): Record<string, number> {
    const out: Record<string, number> = {};
    for (const m of text.matchAll(
        /(?<sign>[+\-–−])\s*(?<points>\d+)\s+(?<first>\p{L}+)(?:\s+(?<second>\p{L}+))?/gu,
    )) {
        const first = m.groups?.["first"]?.toLowerCase() ?? "";
        const both = `${first} ${m.groups?.["second"]?.toLowerCase() ?? ""}`;
        const name = [both, first].find(
            (n) => n.length >= MIN_SIGNED_NAME && CHARACTERISTICS[n] !== undefined,
        );
        const key = name === undefined ? undefined : CHARACTERISTICS[name];
        if (key !== undefined) {
            const sign = m.groups?.["sign"] === "+" ? 1 : -1;
            out[key] = (out[key] ?? 0) + sign * Number(m.groups?.["points"] ?? "0");
        }
    }
    return out;
}

/** The schema's origin resources, as an effect names them. */
const RESOURCE_NAMES: readonly [RegExp, string][] = [
    [/^wounds?$/iu, "wounds"],
    [/^fate\s+points?$/iu, "fate"],
    [/^corruption\s+points?$/iu, "corruption"],
    [/^insanity\s+points?$/iu, "insanity"],
];

/** One resource amount: "3 Corruption Points", "2 additional Wounds". */
const RESOURCE_AMOUNT = String.raw`(?<points>\d+)\s+(?:additional\s+)?(?<what>wounds?|(?:fate|corruption|insanity)\s+points?)\b`;

/**
 * "Gain 1 Fate Point", "Begin play with 1 Insanity Point and 1 Corruption
 * Point", "+2 Wounds" → resource key → points: what an effect adds to the
 * character's wounds, Fate, Corruption or Insanity. A sign after a die
 * ("1d5+1 Corruption Points") is a rolled amount, not a fixed one.
 */
export function resourceChanges(effect: string): Record<string, number> {
    const out: Record<string, number> = {};
    const amount = RESOURCE_AMOUNT.replace(/\?<\w+>/gu, "?:");
    const lead = new RegExp(
        String.raw`(?:\b(?:gains?|begins?\s+play\s+with)\s+|(?<![\p{L}\d]\s*)\+\s*)(?<list>${amount}(?:\s*(?:,|and)\s+${amount})*)`,
        "giu",
    );
    for (const m of effect.matchAll(lead)) {
        for (const item of (m.groups?.["list"] ?? "").matchAll(new RegExp(RESOURCE_AMOUNT, "giu"))) {
            const what = item.groups?.["what"] ?? "";
            const key = RESOURCE_NAMES.find(([name]) => name.test(what))?.[1];
            if (key !== undefined) {
                out[key] = (out[key] ?? 0) + Number(item.groups?.["points"] ?? "0");
            }
        }
    }
    return out;
}

/** An origin reading's `resources`, when its effect changes any. */
function withResources(effect: string): { resources?: Record<string, number> } {
    const resources = resourceChanges(effect);
    return Object.keys(resources).length === 0 ? {} : { resources };
}

/** Longest name set before a colon in an origin table's cell ("Feral World: …"). */
const MAX_LEAD_NAME_LENGTH = 40;

/**
 * An origin table cell's name and the text after it: a quotation that opens
 * the cell is its name (the quote is what the origin is called), as is a short
 * capitalised lead before a colon; otherwise the whole cell, when it starts
 * like a name.
 */
export function originCellName(cell: string): { name: string; rest: string } | null {
    const text = cell.trim();
    const quoted = /^(?<quote>[“"](?<inner>[^”"]+)[”"])\s*(?<rest>.*)$/su.exec(text)?.groups;
    if (quoted?.["quote"] !== undefined && /^\p{Lu}/u.test(quoted["inner"] ?? "")) {
        return { name: quoted["quote"], rest: quoted["rest"] ?? "" };
    }
    const led = new RegExp(
        `^(?<name>\\p{Lu}[^:]{0,${MAX_LEAD_NAME_LENGTH - 1}}):\\s*(?<rest>.+)$`,
        "su",
    ).exec(text)?.groups;
    if (led?.["name"] !== undefined) {
        return { name: led["name"].trim(), rest: led["rest"] ?? "" };
    }
    return /^\p{Lu}/u.test(text) ? { name: text, rest: "" } : null;
}

/** Origins listed by a table whose caption names their step: one per row. */
export function readOriginTable(
    step: OriginStepDef,
    rows: readonly (readonly string[])[],
    pageIndex: number,
): OriginPathReading[] {
    const out: OriginPathReading[] = [];
    for (const cells of rows) {
        const nameAt = cells.findIndex((c) => c.trim().length > 0 && !ROLL_BAND.test(c.trim()));
        const named = nameAt < 0 ? null : originCellName(cells[nameAt] ?? "");
        if (named === null) {
            continue;
        }
        const name = named.name;
        const effect = [named.rest, ...cells.slice(nameAt + 1)]
            .map((c) => c.trim())
            .filter((c) => c.length > 0)
            .join(" ");
        out.push({
            name,
            step,
            pageIndex,
            description: effect,
            grants: {},
            modifiers: { ...signedCharacteristicChanges(effect), ...characteristicChanges(effect) },
            ...withResources(effect),
            effect,
            fromTable: true,
        });
    }
    return out;
}

/** Most words a field label runs to; a longer heading (an index's run of terms) is no label. */
const MAX_LABEL_WORDS = 12;

const labelField = (label: string): GrantField | undefined => {
    // A text layer may join a label's words ("StartingAptitudes").
    const spaced = label.replace(/(\p{Ll})(\p{Lu})/gu, "$1 $2");
    if (spaced.trim().split(/\s+/u).length > MAX_LABEL_WORDS) {
        return undefined;
    }
    return LABEL_FIELDS.find(([re]) => re.test(spaced))?.[1];
};

/** Split `text` on `separator` wherever it is not inside parentheses. */
export function splitTopLevel(text: string, separator: RegExp): string[] {
    const out: string[] = [];
    let depth = 0;
    let start = 0;
    for (let i = 0; i < text.length; i += 1) {
        const ch = text.charAt(i);
        depth += ch === "(" ? 1 : ch === ")" ? -1 : 0;
        if (depth === 0) {
            const m = separator.exec(text.slice(i));
            if (m?.index === 0) {
                out.push(text.slice(start, i));
                start = i + m[0].length;
                i = start - 1;
            }
        }
    }
    out.push(text.slice(start));
    return out.map((s) => s.trim()).filter((s) => s.length > 0);
}

const LIST_SEPARATOR = /^,\s*/u;
const ALTERNATIVE = /^\s+or\s+/iu;

/** Capitalise each word but inner function words ("lho sticks" → "Lho Sticks"). */
function capitalizeWords(text: string): string {
    return text
        .split(/\s+/u)
        .map((w, i) =>
            i > 0 && FUNCTION_WORDS.has(w.toLowerCase())
                ? w.toLowerCase()
                : w.charAt(0).toUpperCase() + w.slice(1),
        )
        .join(" ");
}

/**
 * `Name (A, B)` → the name and its parenthesised specialisations, each held
 * (`A, B`) or to be chosen between (`A or B`).
 */
function withSpecialisations(item: string): { name: string; specialisations: string[]; chooseOne: boolean } {
    const m = /^(?<name>[^(]+?)\s*\((?<inner>[^)]*)\)\s*$/u.exec(item);
    const name = m?.groups?.["name"];
    const inner = m?.groups?.["inner"];
    if (name === undefined || inner === undefined) {
        return { name: item.trim(), specialisations: [], chooseOne: false };
    }
    return {
        name: name.trim(),
        specialisations: inner
            .split(/,|\s+or\s+/iu)
            .map((s) => s.trim())
            .filter((s) => s.length > 0),
        chooseOne: /\s+or\s+/iu.test(inner),
    };
}

/**
 * A granted trait as the schema holds it: a bracketed figure is its level
 * ("Unnatural Toughness (2)"), a bracketed word its specialisation
 * ("Unnatural Characteristic (Strength)").
 */
export function traitGrant(text: string): JsonObject {
    const m = /^(?<name>[^(]+?)\s*\((?<inner>[^()]+)\)\s*$/u.exec(text.trim());
    const name = m?.groups?.["name"];
    const inner = m?.groups?.["inner"]?.trim();
    if (name === undefined || inner === undefined) {
        return { name: text.trim() };
    }
    const level = /^(\d+)$/u.exec(inner)?.[1];
    if (level !== undefined) {
        return { name, level: Number(level) };
    }
    return /^\p{L}[\p{L}\s'-]*$/u.test(inner) ? { name, specialization: inner } : { name: text.trim() };
}

/** "3 doses of stimm" → 3 × Stimm; "manacles" → 1 × Manacles. */
export function equipmentItem(text: string): { name: string; quantity: number } {
    const m = /^(?<count>\d+)\s+(?:\p{L}+\s+of\s+)?(?<rest>.+)$/iu.exec(text.trim());
    const count = m?.groups?.["count"];
    const rest = m?.groups?.["rest"];
    return count === undefined || rest === undefined
        ? { name: capitalizeWords(text.trim()), quantity: 1 }
        : { name: capitalizeWords(rest), quantity: Number(count) };
}

type ChoiceType = "skill" | "talent" | "aptitude" | "equipment" | "trait" | "specialAbility";

/**
 * A list grant: plain items are granted; an "A or B" item is a choice between
 * them; "Name (A or B)" is a choice of specialisation.
 */
function listGrants(
    text: string,
    type: ChoiceType,
    label: string,
    grant: (item: string) => JsonObject[],
    option: (item: string) => JsonObject,
): { granted: JsonObject[]; choices: JsonObject[] } {
    const granted: JsonObject[] = [];
    const choices: JsonObject[] = [];
    // A list names things; a sentence under the label is prose, not an item,
    // and neither is a stray mark or (for skills and talents, which are
    // capitalised names) a fragment of running text.
    const named = (i: string): boolean =>
        type === "skill" || type === "talent" ? /^\s*[\p{Lu}\p{N}]/u.test(i) : /\p{L}/u.test(i);
    // The list may close its sentence: the full stop is not part of the last item.
    const items = splitTopLevel(text.replace(/\.\s*$/u, ""), LIST_SEPARATOR);
    for (const item of items
        .filter((i) => !readsAsProse(i) && named(i))
        .map((i) => (type === "skill" ? withoutCharacteristicTag(i) : i))
        .flatMap((i) => mixedSpecialisations(i) ?? [i])) {
        const alternatives = splitTopLevel(item, ALTERNATIVE);
        const specialisation = specialisationChoice(item, type, label);
        if (alternatives.length > 1) {
            choices.push({ type, label, count: 1, options: alternatives.map(option) });
        } else if (specialisation !== null) {
            choices.push(specialisation);
        } else {
            granted.push(...grant(item));
        }
    }
    return { granted, choices };
}

/**
 * Grants with each skill granted at the reading's base level (`known`, the
 * first rank of a ladder starting there) at `base` instead: the first level of
 * the target line's ladder. A stated higher level stays.
 */
export function withSkillLevelBase(grants: JsonObject, base: string): JsonObject {
    const skills = grants["skills"];
    if (base === GRANTED_SKILL_LEVEL || !Array.isArray(skills)) {
        return grants;
    }
    return {
        ...grants,
        skills: skills.map((s) =>
            s !== null && typeof s === "object" && !Array.isArray(s) && s["level"] === GRANTED_SKILL_LEVEL
                ? { ...s, level: base }
                : s,
        ),
    };
}

/**
 * A skill without the characteristic it tests printed after it in brackets
 * ("Command (Fel)", "Common Lore (Imperium) (Int)"): the tag is no
 * specialisation.
 */
function withoutCharacteristicTag(item: string): string {
    const m = /^(?<rest>.*?\S)\s*\((?<tag>[^()]+)\)\s*$/u.exec(item);
    const tag = m?.groups?.["tag"]?.trim().toLowerCase();
    const rest = m?.groups?.["rest"];
    return tag !== undefined && rest !== undefined && CHARACTERISTICS[tag] !== undefined ? rest : item;
}

/**
 * "Name (A, and B or C)": specialisations listed apart, some held and some to
 * be chosen between, read as one item each ("Name (A)", "Name (B or C)").
 * Null for any other item.
 */
function mixedSpecialisations(item: string): string[] | null {
    const m = /^(?<name>[^(]+?)\s*\((?<inner>[^()]*)\)\s*$/u.exec(item);
    const name = m?.groups?.["name"]?.trim();
    const inner = m?.groups?.["inner"];
    if (name === undefined || inner === undefined || !/,/u.test(inner) || !/\s+or\s+/iu.test(inner)) {
        return null;
    }
    const parts = inner
        .split(",")
        .map((p) => p.replace(/^\s*and\s+/iu, "").trim())
        .filter((p) => p.length > 0);
    return parts.length > 1 ? parts.map((p) => `${name} (${p})`) : null;
}

/** A named option: `{ name, label, value }` plus any extra fields. */
const namedOption = (name: string, extra: JsonObject = {}): JsonObject => ({
    name,
    label: name,
    value: name,
    ...extra,
});

/** A skill with each listed specialisation (or none) granted outright. */
function skillGrants(item: string): JsonObject[] {
    const { name, specialisations } = withSpecialisations(item);
    const specs = specialisations.length > 0 ? specialisations : [""];
    return specs.map((specialization) => ({ name, specialization, level: GRANTED_SKILL_LEVEL }));
}

/** A talent with each listed specialisation (or none) granted outright. */
function talentGrants(item: string): JsonObject[] {
    const { name, specialisations } = withSpecialisations(item);
    const specs = specialisations.length > 0 ? specialisations : [""];
    return specs.map((specialization) => ({ name, specialization }));
}

/** "Talent (A or B)": one talent whose specialisation the player picks. */
function specialisationChoice(item: string, type: ChoiceType, label: string): JsonObject | null {
    const { name, specialisations, chooseOne } = withSpecialisations(item);
    return chooseOne
        ? { type, label, count: 1, options: [namedOption(name, { specializations: specialisations })] }
        : null;
}

/**
 * "+ Agility, + Perception, – Willpower" → characteristic key → points: a
 * bare sign is one step, and a sign printed with its points ("+5 Strength,
 * −5 Willpower") is those points.
 */
export function characteristicModifiers(text: string): Record<string, number> {
    const out: Record<string, number> = {};
    for (const m of text.matchAll(/(?<sign>[+\-–−])\s*(?<points>\d+)?\s*(?<name>[\p{L} ]+?)\s*(?=,|$)/gu)) {
        const key = CHARACTERISTICS[m.groups?.["name"]?.trim().toLowerCase() ?? ""];
        if (key !== undefined) {
            const sign = m.groups?.["sign"] === "+" ? 1 : -1;
            const points = m.groups?.["points"];
            out[key] = (out[key] ?? 0) + sign * (points === undefined ? CHARACTERISTIC_STEP : Number(points));
        }
    }
    return out;
}

/** "Name: effect" → a named special ability. */
function specialAbility(text: string): JsonObject | null {
    const m = /^(?<name>[^:]{2,60}):\s*(?<description>.+)$/su.exec(text.trim());
    const name = m?.groups?.["name"];
    const description = m?.groups?.["description"];
    return name === undefined || description === undefined
        ? null
        : { name: name.trim(), description: description.trim() };
}

/** An ability whose "Name: effect" line broke into a heading and its prose, or null. */
function brokenAbility(o: Entry): JsonObject | null {
    return /^[^:]{2,60}:\s*\S/u.test(o.heading.text)
        ? specialAbility(`${o.heading.text} ${(o.body.split(PARAGRAPH_BREAK)[0] ?? "").trim()}`)
        : null;
}

/** Whether a reading grants anything: a modifier, a wound or fate value, or a listed grant. */
function grantsAnything(read: {
    grants: JsonObject;
    modifiers: Record<string, number>;
    resources?: Record<string, number>;
}): boolean {
    return (
        Object.keys(read.modifiers).length > 0 ||
        Object.keys(read.resources ?? {}).length > 0 ||
        read.grants["woundsFormula"] !== "" ||
        read.grants["fateThreshold"] !== 0 ||
        Object.values(read.grants).some((v) => Array.isArray(v) && v.length > 0)
    );
}

/** Grants of one rules block; `optionsOf` gives the headings a label lists beneath it. */
function grantsOf(
    labels: readonly Entry[],
    optionsOf: (label: Entry) => readonly Entry[],
    namedRules = false,
): {
    grants: JsonObject;
    modifiers: Record<string, number>;
    resources?: Record<string, number>;
    grantsPsychicPowers?: true;
    xpCost?: number;
    requirements?: string;
    rules?: OriginRule[];
} {
    const rules: OriginRule[] = [];
    let xpCost: number | undefined;
    let requirements: string | undefined;
    const skills: JsonObject[] = [];
    const talents: JsonObject[] = [];
    const traits: JsonObject[] = [];
    const aptitudes: JsonValue[] = [];
    const equipment: JsonObject[] = [];
    const specialAbilities: JsonObject[] = [];
    /** Bonuses whose label was read as a paragraph of another label's prose. */
    const embedded: JsonObject[] = [];
    const choices: JsonObject[] = [];
    let modifiers: Record<string, number> = {};
    let woundsFormula = "";
    let fateThreshold = 0;
    let fateFormula: string | undefined;
    const resources: Record<string, number> = {};
    let psyker = false;
    for (const entry of labels) {
        const label = capitalizeWords(entry.heading.text.toLowerCase());
        // A grant's value is the label's first paragraph; later ones are narrative.
        const field = labelField(entry.heading.text);
        const prose = (entry.body.split(PARAGRAPH_BREAK)[0] ?? "").trim();
        // A label's first line may read as a field of its own ("Name: effect").
        // An ability label's value is that line, its sentence running on into
        // the prose when the line broke mid-sentence; any other label's value
        // is its prose.
        const field0 = entry.fields[0];
        const own = field0 === undefined ? undefined : `${field0[0]}: ${field0[1]}`.trim();
        // A later paragraph opening on a bonus label ("… bonus Name: effect")
        // is that label's text, its heading read as prose.
        if (field !== "bonus" && field !== "specialAbilities") {
            for (const para of entry.body.split(PARAGRAPH_BREAK).slice(1)) {
                const m = /^(?<label>(?:\S+\s+){0,3}bonus(?:es)?)\s+(?<text>\S.*)$/isu.exec(para.trim());
                const head = m?.groups?.["label"];
                const text = m?.groups?.["text"]?.trim();
                if (
                    head === undefined ||
                    text === undefined ||
                    labelField(head) !== "bonus" ||
                    text.length < 20
                ) {
                    continue;
                }
                embedded.push(
                    specialAbility(text) ?? { name: capitalizeWords(head.toLowerCase()), description: text },
                );
            }
        }
        const value =
            own !== undefined && (field === "bonus" || field === "specialAbilities")
                ? /[.!?]["”’)]?$/u.test(own) || prose === ""
                    ? own
                    : `${own} ${prose}`
                : prose;
        // A granted Psy Rating makes the character a psyker (#681); one asked
        // for by a prerequisite or price does not.
        if (field === undefined || !PRICE_FIELDS.has(field)) {
            psyker ||= PSY_RATING.test(entry.heading.text) || GRANTED_PSY_RATING.test(value);
        }
        switch (field) {
            case "xpCost": {
                const digits = /\d[\d,]*/u.exec(value)?.[0].replace(/,/gu, "");
                xpCost = digits === undefined ? undefined : Number(digits);
                break;
            }
            case "prerequisites":
                requirements = value;
                break;
            case "changes":
                // Prose rules of their own, kept whole under their label.
                specialAbilities.push({ name: label, description: entry.body.trim() });
                break;
            case "modifiers":
                modifiers = characteristicModifiers(value);
                break;
            case "fate": {
                // A roll's bands ("on a 1–5 … 1 Fate Point; on a 6–9 … 2") are the
                // formula the system rolls, "(lo-hi|=n)" each.
                const bands = fateBands(value);
                if (bands !== null) {
                    fateFormula = bands;
                    break;
                }
                // A signed value ("+1") changes the character's Fate; a bare one is the threshold.
                const bonus = signedBonus(value);
                if (bonus === null) {
                    fateThreshold = Number(/\d+/u.exec(value)?.[0] ?? "0");
                } else {
                    resources["fate"] = bonus;
                }
                break;
            }
            case "wounds": {
                // A signed value ("+2", "−1") is a bonus to the total, which the system
                // reads only from modifiers.resources.wounds; anything else is the
                // starting-wounds formula.
                const bonus = signedBonus(value);
                if (bonus === null) {
                    woundsFormula =
                        /\d+\s*\+\s*\d*d\d+|\d*d\d+\s*\+\s*\d+|\d+/iu.exec(value)?.[0].replace(/\s+/gu, "") ??
                        "";
                } else {
                    resources["wounds"] = bonus;
                }
                break;
            }
            case "aptitudes": {
                const r = listGrants(
                    value,
                    "aptitude",
                    label,
                    (a) => [{ name: a }],
                    (a) => namedOption(a),
                );
                aptitudes.push(...r.granted.map((g) => String(g["name"])));
                choices.push(...r.choices);
                break;
            }
            case "specialAbilities": {
                // Each ability a heading of its own beneath the label; "choose
                // one" makes them options rather than grants.
                const abilities = optionsOf(entry).map(
                    (o) =>
                        brokenAbility(o) ?? {
                            name: capitalizeWords(headingName(o.heading.text).toLowerCase()),
                            description: o.body.trim(),
                        },
                );
                if (abilities.length === 0) {
                    const ability = specialAbility(value);
                    if (ability !== null) {
                        specialAbilities.push(ability);
                    }
                } else if (CHOOSE_ONE.test(value)) {
                    choices.push({ type: "specialAbility", label, count: 1, options: abilities });
                } else {
                    specialAbilities.push(...abilities);
                }
                break;
            }
            case "bonus": {
                // A label with no text of its own whose abilities each read as a
                // heading beneath it ("Name: effect…" broken into a heading line
                // and its prose).
                if (value === "") {
                    for (const o of optionsOf(entry)) {
                        const ability = brokenAbility(o);
                        if (ability !== null) {
                            specialAbilities.push(ability);
                        }
                    }
                    break;
                }
                // A named ability ("Name: effect"), or a characteristic bonus ("… gain +5 Fellowship").
                const ability = specialAbility(value);
                if (ability !== null) {
                    specialAbilities.push(ability);
                } else {
                    modifiers = { ...modifiers, ...signedCharacteristicChanges(value) };
                }
                break;
            }
            case "skills": {
                // "… begins with A and B as Trained Advanced Skills": the
                // named skills at the stated rank.
                const ranked = RANKED_SKILLS.exec(value)?.groups;
                if (ranked !== undefined) {
                    const level = (ranked["rank"] ?? GRANTED_SKILL_LEVEL).toLowerCase();
                    for (const item of splitTopLevel(ranked["list"] ?? "", LIST_AND)) {
                        skills.push(...skillGrants(item).map((s) => ({ ...s, level })));
                    }
                    break;
                }
                const r = listGrants(grantList(value), "skill", label, skillGrants, (s) => {
                    const { name, specialisations } = withSpecialisations(s);
                    return namedOption(name, { specialization: specialisations.join(", ") });
                });
                skills.push(...r.granted);
                choices.push(...r.choices);
                break;
            }
            case "talents": {
                const r = listGrants(grantList(value), "talent", label, talentGrants, (t) => {
                    const { name, specialisations } = withSpecialisations(t);
                    return namedOption(name, { specialization: specialisations.join(", ") });
                });
                talents.push(...r.granted);
                choices.push(...r.choices);
                break;
            }
            case "traits": {
                const r = listGrants(
                    grantList(value),
                    "trait",
                    label,
                    (t) => [traitGrant(t)],
                    (t) => namedOption(t),
                );
                traits.push(...r.granted);
                choices.push(...r.choices);
                break;
            }
            case "equipment": {
                const r = listGrants(
                    value,
                    "equipment",
                    label,
                    (e) => [equipmentItem(e)],
                    (e) => namedOption(equipmentItem(e).name),
                );
                equipment.push(...r.granted);
                choices.push(...r.choices);
                break;
            }
            default: {
                // A field naming no grant, beside fields that do, is a rule
                // of the origin's own, named by its label (granted as a talent
                // once the origin's name is known).
                const description = entry.body.trim();
                if (namedRules && description.length > 0 && namesRule(entry.heading.text)) {
                    rules.push({ name: entry.heading.text.trim(), description });
                }
                break;
            }
        }
    }
    if (specialAbilities.length === 0) {
        specialAbilities.push(...embedded);
    }
    // The psyker trait granted makes the character a psyker as a psy rating does.
    psyker ||= traits.some((t) => PSYKER.test(String(t["name"] ?? "")));
    return {
        ...(rules.length === 0 ? {} : { rules }),
        ...(xpCost === undefined ? {} : { xpCost }),
        ...(requirements === undefined ? {} : { requirements }),
        grants: {
            woundsFormula,
            fateFormula: fateFormula ?? (fateThreshold > 0 ? String(fateThreshold) : ""),
            fateThreshold,
            blessedByEmperor: false,
            skills,
            talents,
            traits,
            aptitudes,
            equipment,
            specialAbilities,
            choices,
        },
        modifiers,
        ...(Object.keys(resources).length === 0 ? {} : { resources }),
        ...(psyker ? { grantsPsychicPowers: true } : {}),
    };
}

/** A Psy Rating named in a grant: the schema's psy rating, which only a psyker has. */
const PSY_RATING = /\bpsy(?:chic)?\s+rating\b/iu;

/** The schema's psyker trait (and aptitude) by name. */
const PSYKER = /^\s*psyker\s*$/iu;

/**
 * A psy rating a field's text grants: stated with its value ("Psy Rating 2",
 * "a psy rating of 1", "Psy Rating (x2)"), or in a sentence saying the
 * character gains it. One that others have, named in a rule ("anyone who
 * has a psy rating"), grants none.
 */
const GRANTED_PSY_RATING =
    /\bgains?\b[^.•]*\bpsy(?:chic)?\s+rating\b|\bpsy(?:chic)?\s+rating\s*(?:of\s+)?\(?\s*(?:\d|[x×]\s*\d)/iu;

/** A value printed as a signed change ("+2", "−1", "-3"): its number, or null when unsigned. */
function signedBonus(value: string): number | null {
    const m = /^\s*([+−–-])\s*(\d+)\b(?!\s*\+\s*\d*d\d)/iu.exec(value);
    if (m === null) {
        return null;
    }
    const magnitude = Number(m[2]);
    return m[1] === "+" ? magnitude : -magnitude;
}

/**
 * A step label matched in a section heading with spaces removed (display
 * headings are often letter-spaced: "ELITE ADV ANCES") must be at least this
 * long, so it cannot occur inside another word.
 */
const MIN_SPACELESS_LABEL = 8;

/** The step named by the nearest enclosing section that names one. */
function stepOfSections(
    sections: readonly string[],
    steps: readonly OriginStepDef[],
): OriginStepDef | undefined {
    const squash = (s: string): string => s.replace(/\s+/gu, "").toLowerCase();
    // A section names a step's kind in the plural as often as not ("Lanterns").
    const forms = (label: string): string[] => {
        const one = squash(label);
        return [one, one.endsWith("y") ? `${one.slice(0, -1)}ies` : `${one}s`];
    };
    for (const section of [...sections].reverse()) {
        const hit = steps.find((s) =>
            s.labels.some(
                (label) =>
                    squash(label).length >= MIN_SPACELESS_LABEL &&
                    forms(label).some((form) => squash(section).includes(form)),
            ),
        );
        if (hit !== undefined) {
            return hit;
        }
    }
    return undefined;
}

/** Does `prefix` begin `text` as whole words (case-insensitive)? */
/** A heading's name: the text after a leading "Kind:" label ("New Role: Lamplighter"), else the whole. */
export function headingName(heading: string): string {
    return heading.replace(/^[^:]*:\s*(?=\S)/u, "");
}

const letters = (s: string): string => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

/**
 * The leading words of `text` that spell `prefix` (letters only, so a text
 * layer's split letters — "h ere T ek" — still match), when more words follow;
 * else null.
 */
export function wordPrefix(prefix: string, text: string): string | null {
    const want = letters(prefix);
    const words = text.trim().split(/\s+/u);
    for (let k = 1; k < words.length; k++) {
        const head = words.slice(0, k).join(" ");
        if (letters(head) === want && want.length > 0) {
            return head;
        }
    }
    // A display face's initial the text layer misreads as marks ("[TIARINE"
    // for a word that ends "ARINE") matches the word spelt cleanly in the
    // same place, by its ending.
    const own = prefix.trim().split(/\s+/u);
    if (own.length >= words.length) {
        return null;
    }
    const same = own.every((w, i) => {
        const clean = letters(w);
        const other = letters(words[i] ?? "");
        if (clean === other) {
            return true;
        }
        return (
            MISREAD_MARK.test(w) &&
            clean.length >= MIN_MISREAD_TAIL &&
            other.endsWith(clean.slice(-MIN_MISREAD_TAIL)) &&
            Math.abs(other.length - clean.length) <= MAX_MISREAD_SHIFT
        );
    });
    return same && own.some((w) => MISREAD_MARK.test(w)) ? words.slice(0, own.length).join(" ") : null;
}

/**
 * A heading name a display initial was misread in, spelt as a heading
 * beneath it spells it ("<Name> Characteristic Advances"); the name as it is
 * otherwise.
 */
function cleanlySpelt(name: string, heading: string, entries: readonly Entry[]): string {
    if (!MISREAD_MARK.test(name)) {
        return name;
    }
    for (const e of entries) {
        const words = e.sections.includes(heading) ? wordPrefix(name, e.heading.text) : null;
        if (words !== null) {
            return words;
        }
    }
    return name;
}

/**
 * A die roll's bands of a resource ("On a 1–5, you begin with 1 Fate Point;
 * on a 6–9, … 2; on a 10, … 3") as the system's banded formula,
 * "(1-5|=1),(6-9|=2),(10-10|=3)"; null unless at least two bands are printed.
 */
export function fateBands(text: string): string | null {
    const bands: string[] = [];
    for (const clause of text.split(/[;.]/u)) {
        const m = /\bon an?\s+(\d+)(?:\s*[-–—]\s*(\d+))?\b\D*?(\d+)/iu.exec(clause);
        if (m?.[1] !== undefined && m[3] !== undefined) {
            bands.push(`(${m[1]}-${m[2] ?? m[1]}|=${m[3]})`);
        }
    }
    return bands.length >= 2 ? bands.join(",") : null;
}

/** A roll table's row naming one option: its range, then the option's name and a colon. */
const LISTED_ROW = /\b\d{1,3}\s*[-–]\s*\d{1,3}\s+(\p{Lu}[\p{L}'’ -]{1,40}?)\s*:/gu;

/** Pages past its first named heading a listed origin's rules may run on. */
const LISTED_PAGE_REACH = 3;

/** Fewest named rows that make a roll table a list of a step's origins. */
const MIN_LISTED = 3;

/**
 * The origins a roll table lists by name ("01–15 <Name>: <what it is>"),
 * keyed by the name's letters: a table whose text names a creation step
 * lists that step's origins.
 */
function listedOrigins(
    entries: readonly Entry[],
    steps: readonly OriginStepDef[],
): Map<string, { name: string; step: OriginStepDef }> {
    const out = new Map<string, { name: string; step: OriginStepDef }>();
    for (const entry of entries) {
        const names = [...entry.body.matchAll(LISTED_ROW)].map((m) => (m[1] ?? "").trim());
        const step = stepNamedIn(`${entry.heading.text} ${entry.body}`, steps, true, false);
        if (step === undefined || names.length < MIN_LISTED) {
            continue;
        }
        for (const name of names) {
            out.set(letters(name), { name, step });
        }
    }
    return out;
}

/** Whether every word of `name` is a grant label's, a connecting word or "advance(s)". */
function labelWordsOnly(name: string): boolean {
    const words = name.split(/\s+/u).filter((w) => letters(w).length > 0);
    return (
        words.length > 0 &&
        words.every(
            (w) =>
                FUNCTION_WORDS.has(letters(w)) ||
                labelField(w) !== undefined ||
                /^advances?$/iu.test(letters(w)),
        )
    );
}

/** A character no word's letters hold (a bracket, a bar), standing where a display initial was misread. */
const MISREAD_MARK = /[[\]|{}\\]/u;

/** Letters a misread word's ending must share with the clean word. */
const MIN_MISREAD_TAIL = 4;

/** Letters a misread initial may add or drop. */
const MAX_MISREAD_SHIFT = 2;

/** An experience price: "100 xp", "200 XP". */
const XP_PRICE = /\d[\d,]*\s*xp\b/iu;

/** An entry's inline `Label: value` fields as label entries, the shape `grantsOf` reads. */
function fieldEntries(entry: Entry): Entry[] {
    return entry.fields.map(([label, value]) => ({
        heading: { ...entry.heading, text: label },
        sections: [],
        fields: [],
        body: value,
    }));
}

/** The labels of what a character starts with: the schema's grant kinds. */
const STARTING_FIELDS: ReadonlySet<GrantField> = new Set(["skills", "talents", "traits", "equipment"]);

/** Whether a label names something a character starts with. */
const isStartingLabel = (label: string): boolean => {
    const kind = labelField(label);
    return kind !== undefined && STARTING_FIELDS.has(kind);
};

/** A label set inline in prose, up to three capitalised words closed by a colon: "Starting Skills:". */
const RUN_IN_GRANT_LABEL = /(?<![\p{L}(])(?<label>\p{Lu}\p{L}*(?:\s+\p{Lu}\p{L}*){0,2})\s*:\s*/gu;

/**
 * An entry's grant fields: its own, and those its prose sets inline, the
 * page having read their labels in body type ("… Starting Skills: A, B.
 * Starting Talents: C."). An inline field runs to the next label of any
 * kind, or its paragraph's end.
 */
export function inlineGrantFields(entry: Entry): [string, string][] {
    const out = entry.fields.filter(([label]) => isStartingLabel(label));
    for (const para of entry.body.split(PARAGRAPH_BREAK)) {
        const labels = [...para.matchAll(RUN_IN_GRANT_LABEL)];
        labels.forEach((m, i) => {
            const label = m.groups?.["label"] ?? "";
            if (!isStartingLabel(label)) {
                return;
            }
            const end = labels[i + 1]?.index ?? para.length;
            const value = para.slice((m.index ?? 0) + m[0].length, end).trim();
            if (value.length > 0) {
                out.push([label, value]);
            }
        });
    }
    return out;
}

/**
 * What a path taking a career's first rank in its place starts with, in an
 * origin's grants shape: the first field of each grant kind its entries set,
 * in order.
 */
export function startingGrants(entries: readonly Entry[], heading: Entry["heading"]): JsonObject {
    const seen = new Set<GrantField | undefined>();
    const fields = entries.flatMap(inlineGrantFields).filter(([label]) => {
        const kind = labelField(label);
        if (seen.has(kind)) {
            return false;
        }
        seen.add(kind);
        return true;
    });
    return grantsOf(fieldEntries({ heading, sections: [], fields, body: "" }), () => []).grants;
}

/** Pages past its own heading that an origin's grant headings may run on. */
const GRANT_PAGE_REACH = 1;

/**
 * Origins printed as one heading with inline fields: a price in experience
 * under a section naming a creation step ("… Background Packages") makes the
 * heading an origin of that step. Fields naming earlier steps ("Home World:
 * …", "Career: …") are its prerequisites; its other fields, and those of the
 * headings after it up to its next sibling (one set like it) — its "Effects",
 * however they are set — are its grants. An origin grants something; a priced
 * heading granting nothing is a price list.
 */
export function readFieldedOrigins(
    entries: readonly Entry[],
    steps: readonly OriginStepDef[],
): OriginPathReading[] {
    const out: OriginPathReading[] = [];
    entries.forEach((entry, i) => {
        const priced = entry.fields.some(
            ([label, value]) => labelField(label) === "xpCost" && XP_PRICE.test(value),
        );
        const step = stepOfSections(entry.sections, steps);
        if (!priced || step === undefined) {
            return;
        }
        const required = entry.fields.filter(
            ([label]) => stepNamedIn(label, steps, false, true) !== undefined,
        );
        const requiredLabels = new Set(required.map(([label]) => label));
        const under: Entry[] = [];
        for (const e of entries.slice(i + 1)) {
            if (
                e.heading.style === entry.heading.style ||
                e.heading.pageIndex > entry.heading.pageIndex + GRANT_PAGE_REACH
            ) {
                break;
            }
            under.push(e);
        }
        const granting = [entry, ...under]
            .flatMap(fieldEntries)
            .filter((e) => !requiredLabels.has(e.heading.text));
        const read = grantsOf(granting, () => []);
        if (!grantsAnything(read)) {
            return;
        }
        out.push({
            name: headingName(entry.heading.text),
            step,
            pageIndex: entry.heading.pageIndex,
            description: entry.body,
            ...read,
            ...(required.length === 0
                ? {}
                : { requirements: required.map(([label, value]) => `${label}: ${value}`).join(" ") }),
        });
    });
    return out;
}

/** Fewest kinds of grant an origin's inline fields carry. */
const MIN_INLINE_GRANTS = 2;

/**
 * The step a heading's section names: the section itself ("Choose a …"), or
 * the nearest earlier heading set like the section under the same parent —
 * a step's own heading may stand beside the origins it introduces rather
 * than above them.
 */
function stepOfSection(
    entries: readonly Entry[],
    index: number,
    steps: readonly OriginStepDef[],
): OriginStepDef | undefined {
    const sections = entries[index]?.sections ?? [];
    for (const section of [...sections].reverse()) {
        const named = stepNamedIn(section, steps, true, true);
        if (named !== undefined) {
            return named;
        }
    }
    const parentText = sections.at(-1);
    const parent = entries
        .slice(0, index)
        .findLast((e) => e.heading.text === parentText && e.sections.length === sections.length - 1);
    // Else the nearest section naming a step anywhere in it ("Home World
    // Options", "Career Paths").
    const anywhere = (): OriginStepDef | undefined =>
        [...sections]
            .reverse()
            .map((section) => stepNamedIn(section, steps, true, false))
            .find((s) => s !== undefined);
    if (parent === undefined) {
        return anywhere();
    }
    const siblingOf = (e: Entry): boolean =>
        e.heading.style === parent.heading.style &&
        e.sections.length === parent.sections.length &&
        e.sections.every((s, k) => s === parent.sections[k]);
    for (const e of entries.slice(0, entries.indexOf(parent)).reverse()) {
        if (e.sections.length < parent.sections.length) {
            return anywhere();
        }
        if (siblingOf(e)) {
            const named = stepNamedIn(e.heading.text, steps, true, true);
            if (named !== undefined) {
                return named;
            }
        }
    }
    return anywhere();
}

/**
 * Origins printed as a heading whose inline fields grant several kinds of
 * thing ("…: <skills>", "…: <talents>", "…: <gear>") under a section naming a
 * creation step, unpriced (a priced one is `readFieldedOrigins`'). The origin
 * is named by the heading's words before those its field labels use ("<Name>
 * Starting Abilities") or, when the heading is all label words ("Skills,
 * Talents & Gear"), by the section it sits in; the section's prose describes
 * it.
 */
export function readInlineOrigins(
    entries: readonly Entry[],
    steps: readonly OriginStepDef[],
): OriginPathReading[] {
    const out: OriginPathReading[] = [];
    const found: { reading: OriginPathReading; own: string }[] = [];
    entries.forEach((entry, i) => {
        const kinds = new Set(
            entry.fields
                .map(([label, value]) => (value.trim().length > 0 ? labelField(label) : undefined))
                .filter((f) => f !== undefined && !PROSE_FIELDS.has(f)),
        );
        if (kinds.has("xpCost") || kinds.size < MIN_INLINE_GRANTS) {
            return;
        }
        const step = stepOfSection(entries, i, steps);
        if (step === undefined) {
            return;
        }
        const read = grantsOf(fieldEntries(entry), () => [], true);
        if (!grantsAnything(read)) {
            return;
        }
        const labelWords = new Set(entry.fields.flatMap(([label]) => label.split(/\s+/u).map(letters)));
        const words = entry.heading.text.trim().split(/\s+/u);
        const cut = words.findIndex(
            (w) => letters(w).length > 0 && (labelWords.has(letters(w)) || labelField(w) !== undefined),
        );
        // Connecting words alone ("And" before "Gear", a heading's second line) name nothing.
        const before = words.slice(0, cut < 0 ? words.length : cut);
        const own = before.every((w) => letters(w).length === 0 || FUNCTION_WORDS.has(letters(w)))
            ? ""
            : before.join(" ");
        const sectionText = entry.sections.at(-1);
        const section = entries.slice(0, i).findLast((e) => e.heading.text === sectionText);
        // A display heading the text layer split ("O perator") is rejoined by
        // how the section's own text spells its words.
        const under = entries.filter((e) => e.sections.at(-1) === sectionText);
        const vocabulary = wordsOf(
            [section?.body ?? "", ...under.map((e) => `${e.heading.text} ${e.body}`)].join(" "),
        );
        // A heading that extends an earlier one ("Hive World" then "Hive World
        // Characters") is named by the heading it extends.
        const extended = entries
            .slice(0, i)
            .filter((e) => e.heading.pageIndex >= entry.heading.pageIndex - NAMING_HEADING_REACH)
            .reverse()
            .map((e) => ({ e, words: wordPrefix(headingName(e.heading.text), entry.heading.text) }))
            .find(({ words }) => words !== null);
        // A section named for its origin and the step ("<Name> Career Path")
        // names the origin without the step's own words.
        const sectionName = withoutStepLabel(headingName(sectionText ?? ""), step.labels);
        const name = rejoinSplitWords(extended?.words ?? (own.length > 0 ? own : sectionName), vocabulary);
        if (letters(name).length === 0) {
            return;
        }
        found.push({
            reading: {
                name: capitalizeWords(name.toLowerCase()),
                step,
                pageIndex: entry.heading.pageIndex,
                description:
                    extended !== undefined && extended.e.body.length > 0
                        ? extended.e.body
                        : (section?.body ?? entry.body),
                ...read,
            },
            own: extended === undefined ? letters(own) : "",
        });
    });
    // Words leading the grant headings of many origins alike ("Starting" of
    // each one's "Starting Skills, Talents and Gear") qualify the labels and
    // name none of them.
    const leads = new Map<string, number>();
    for (const { own } of found) {
        if (own.length > 0) {
            leads.set(own, (leads.get(own) ?? 0) + 1);
        }
    }
    out.push(
        ...found.filter(({ own }) => (leads.get(own) ?? 0) < MIN_SHARED_LEADS).map(({ reading }) => reading),
    );
    return out;
}

/** Grant headings that must lead with the same words for those words to name none of them. */
const MIN_SHARED_LEADS = 3;

/**
 * A heading with a closing label of the step dropped ("<Name> Career Path" →
 * "<Name>" for the step labelled "career"); the heading as it is when that
 * would leave no name.
 */
export function withoutStepLabel(heading: string, labels: readonly string[]): string {
    // Display type may split a word's letters ("C areer P ath"): any letter may be followed by a space.
    const spaced = (word: string): string =>
        [...word]
            .filter((c) => /\p{L}/u.test(c))
            .map((c) => c.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&"))
            .join("\\s*");
    for (const label of labels) {
        const words = label.split(/\s+/u).map(spaced).join("\\s+");
        const cut = heading
            .replace(new RegExp(`\\s+${words}(?:\\s+${spaced("path")})?\\s*$`, "iu"), "")
            .trim();
        if (cut !== heading.trim() && letters(cut).length > 0) {
            return cut;
        }
    }
    return heading;
}

/** A heading naming an origin's abilities: "<Origin> Special Ability" / "… Abilities". */
const ABILITIES_OF = /^(?<origin>.+?)\s+special\s+abilit(?:y|ies)\s*$/iu;

/** An origin's named rules printed apart from it, under a heading naming whose they are. */
export interface OriginAbilities {
    /** The origin the heading names, as printed. */
    origin: string;
    step: OriginStepDef;
    pageIndex: number;
    rules: OriginRule[];
}

/**
 * An origin's abilities printed apart from its grants: a heading naming the
 * origin and closing on the schema's special-ability label ("<Origin> Special
 * Ability") under a section naming a creation step, each ability a `Name:
 * rules` field beneath it.
 */
export function readOriginAbilities(
    entries: readonly Entry[],
    steps: readonly OriginStepDef[],
): OriginAbilities[] {
    return entries.flatMap((entry): OriginAbilities[] => {
        const origin = ABILITIES_OF.exec(entry.heading.text.trim())?.groups?.["origin"]?.trim();
        if (origin === undefined || letters(origin).length === 0) {
            return [];
        }
        const step = [...entry.sections]
            .reverse()
            .map((section) => stepNamedIn(section, steps, true, false))
            .find((s) => s !== undefined);
        const rules = entry.fields
            .filter(([label, value]) => value.trim().length > 0 && namesRule(label))
            .map(([label, value]) => ({ name: label.trim(), description: value.trim() }));
        if (step === undefined || rules.length === 0) {
            return [];
        }
        return [
            {
                // Set in capitals (or with its case lost), the name takes title case.
                origin:
                    caseLost(origin) || !/\p{Ll}/u.test(origin)
                        ? capitalizeWords(origin.toLowerCase())
                        : origin,
                step,
                pageIndex: entry.heading.pageIndex,
                rules,
            },
        ];
    });
}

/** Whether two printed names spell the same origin (letters only, any case). */
export function sameOrigin(a: string, b: string): boolean {
    return letters(a) === letters(b);
}

/**
 * An origin whose prose says it follows another origin's rules ("… follow the
 * Y rules"), with an ability of its own in place of Y's: the named origin, when the document holds it under the same step, lends its grants
 * and modifiers, and the origin's own printed abilities replace the named
 * one's. An origin already carrying rules of its own is left as read.
 */
export const FOLLOWS_RULES = /\bfollows?\s+the\s+(?:standard\s+)?([\p{L}'’ -]{3,40}?)\s+rules\b/iu;

/** Grant fields that carry an origin's base rules. */
const BASE_GRANTS = ["woundsFormula", "fateFormula", "fateThreshold", "aptitudes"] as const;

function carriesBaseRules(o: OriginPathReading): boolean {
    const g = o.grants;
    return (
        Object.keys(o.modifiers).length > 0 ||
        BASE_GRANTS.some((k) => {
            const v = g[k];
            return Array.isArray(v) ? v.length > 0 : v !== undefined && v !== "" && v !== 0;
        })
    );
}

export function withFollowedRules(origins: OriginPathReading[]): void {
    for (const o of origins) {
        if (carriesBaseRules(o)) {
            continue;
        }
        const named = FOLLOWS_RULES.exec(o.description)?.[1];
        if (named === undefined) {
            continue;
        }
        const base = origins.find(
            (b) => b !== o && b.step.key === o.step.key && sameOrigin(b.name, named) && carriesBaseRules(b),
        );
        if (base === undefined) {
            continue;
        }
        const own = o.grants;
        const merged: JsonObject = { ...base.grants };
        for (const [k, v] of Object.entries(own)) {
            // An unread value (none, "", 0) leaves the base's.
            if (Array.isArray(v) ? v.length > 0 : v !== undefined && v !== "" && v !== 0) {
                merged[k] = v;
            }
        }
        // The origin's own abilities replace the named one's, never join them.
        merged["specialAbilities"] = Array.isArray(own["specialAbilities"]) ? own["specialAbilities"] : [];
        o.grants = merged;
        o.modifiers = { ...base.modifiers };
        if (o.resources === undefined && base.resources !== undefined) {
            o.resources = { ...base.resources };
        }
    }
}

/**
 * Entries whose heading lost its step label but whose prose says they follow
 * the rules of an origin the document holds ("… follow the X rules"): each is
 * an origin of that origin's step, named
 * by its heading. Its own ability is the "<Step> Bonus Name: effect" its
 * prose carries.
 */
export function readFollowingOrigins(
    entries: readonly Entry[],
    origins: readonly OriginPathReading[],
    steps: readonly OriginStepDef[] = [],
): OriginPathReading[] {
    const out: OriginPathReading[] = [];
    for (const [index, entry] of entries.entries()) {
        const named = FOLLOWS_RULES.exec(entry.body)?.[1];
        const heading = entry.heading.text.trim();
        if (named === undefined || letters(heading).length === 0) {
            continue;
        }
        const base = origins.find((o) => sameOrigin(o.name, named));
        // A base printed in another document: the prose names the step itself
        // (its label, before the sentence naming the rules).
        const step =
            base?.step ??
            stepNamedIn(entry.body.slice(0, FOLLOWS_RULES.exec(entry.body)?.index ?? 0), steps, false, false);
        if (
            step === undefined ||
            origins.some((o) => sameOrigin(o.name, heading)) ||
            out.some((o) => sameOrigin(o.name, heading)) ||
            !letters(entry.body).includes(letters(heading))
        ) {
            continue;
        }
        const labels = step.labels.map((l) => l.split(/\s+/u).join("\\s+")).join("|");
        // The last such span: the sentence introducing it names the bonus too.
        const bonus =
            [
                ...entry.body.matchAll(
                    new RegExp(`(?:${labels})\\s+bonus\\s+([^:\\n]{3,60}?)[ \\t]*:[ \\t]*([^\\n]+)`, "giu"),
                ),
            ].at(-1) ?? null;
        // The bare label as a paragraph of its own (closing the prose, or with
        // the next section's prose after it): the ability is set apart from
        // it, as a field of the entry or as the heading after it ("Name: effect…").
        const trailing = new RegExp(`(?:^|\\n\\n)\\s*(?:${labels})\\s+bonus\\s*(?=\\n\\n|$)`, "iu").exec(
            entry.body,
        );
        const field0 = entry.fields[0];
        const apart =
            bonus !== null || trailing === null
                ? null
                : field0 !== undefined
                  ? specialAbility(`${field0[0]}: ${field0[1]}`)
                  : (() => {
                        const next = entries[index + 1];
                        return next === undefined || next.heading.pageIndex !== entry.heading.pageIndex
                            ? null
                            : brokenAbility(next);
                    })();
        const description =
            bonus !== null
                ? entry.body.slice(0, bonus.index).trim()
                : trailing !== null
                  ? entry.body.slice(0, trailing.index).trim()
                  : entry.body;
        out.push({
            name:
                caseLost(heading) || !/\p{Ll}/u.test(heading) || !/\p{Lu}/u.test(heading)
                    ? capitalizeWords(heading.toLowerCase())
                    : heading,
            step,
            pageIndex: entry.heading.pageIndex,
            description,
            grants:
                bonus?.[1] !== undefined && bonus[2] !== undefined
                    ? { specialAbilities: [{ name: bonus[1].trim(), description: bonus[2].trim() }] }
                    : apart !== null
                      ? { specialAbilities: [apart] }
                      : {},
            modifiers: {},
        });
    }
    return out;
}

/** A statblock's own fields: an origin never prints its rules under these labels. */
const STATBLOCK_FIELD = /^(?:movement|wounds|(?:total\s+)?armou?r|weapons?)$/iu;
/** Statblock fields among a reading's rules that make it a statblock read as an origin. */
const MIN_STATBLOCK_FIELDS = 2;
/** A field label set inside another field's value: a word or two closed by a colon. */
const INLINE_LABEL = /(?:^|\s)(\p{L}+(?:\s+\p{L}+)?)\s*:/gu;

/**
 * Whether an origin reading is a creature's statblock (its Skills and Talents
 * read as grants): its rules include the fields only a statblock prints
 * (Movement, Armour, Weapons, Wounds). The actor reader reads it as what it is.
 */
export function statblockReading(o: OriginPathReading): boolean {
    // A statblock sets two of these fields on one line ("Movement: 1/2/3/6
    // Wounds: 9"), read as one field whose value holds the second label.
    const labels = new Set<string>();
    for (const r of o.rules ?? []) {
        for (const text of [
            r.name.trim(),
            ...[...r.description.matchAll(INLINE_LABEL)].map((m) => m[1] ?? ""),
        ]) {
            if (STATBLOCK_FIELD.test(text)) {
                labels.add(text.toLowerCase().replace(/\s+/gu, " "));
            }
        }
    }
    return labels.size >= MIN_STATBLOCK_FIELDS;
}

/** Pages back the origin a label-named reading continues may start. */
const LABEL_READING_REACH = 1;

/** Whether a reading's name is only its step's label and a grant label ("Home World Bonus"). */
function namedByLabel(o: OriginPathReading): boolean {
    let rest = o.name;
    for (const label of o.step.labels) {
        rest = rest.replace(labelPattern(label, true, false), " ");
    }
    rest = rest.trim();
    return (
        rest.length > 0 &&
        rest.split(/\s+/u).length <= 2 &&
        LABEL_FIELDS.some(([re]) => re.test(rest)) &&
        rest
            .replace(/\W+/gu, " ")
            .trim()
            .split(" ")
            .every((w) => LABEL_FIELDS.some(([re]) => re.test(w)))
    );
}

/**
 * A reading named only by a grant label continues the origin printed just
 * before it (its rules block split at that label): its grants fill the
 * fields that origin lacks, and it is no origin of its own.
 */
export function withoutLabelReadings(origins: OriginPathReading[]): OriginPathReading[] {
    const kept: OriginPathReading[] = [];
    for (const o of origins) {
        if (!namedByLabel(o)) {
            kept.push(o);
            continue;
        }
        const owner = origins
            .filter(
                (b) =>
                    b !== o &&
                    !namedByLabel(b) &&
                    b.step.key === o.step.key &&
                    b.pageIndex <= o.pageIndex &&
                    o.pageIndex - b.pageIndex <= LABEL_READING_REACH,
            )
            .sort((a, b) => b.pageIndex - a.pageIndex)[0];
        if (owner === undefined) {
            kept.push(o);
            continue;
        }
        for (const [k, v] of Object.entries(o.grants)) {
            const own = owner.grants[k];
            const empty =
                own === undefined || own === "" || own === 0 || (Array.isArray(own) && own.length === 0);
            const has = Array.isArray(v) ? v.length > 0 : v !== undefined && v !== "" && v !== 0;
            if (empty && has) {
                owner.grants[k] = v;
            }
        }
    }
    return kept;
}

/**
 * A heading that is only a word laying out how entries are printed or
 * illustrated ("Example", "Name", "Description"): no origin's name.
 */
const LAYOUT_HEADING = /^\s*(?:examples?|names?|descriptions?)\s*$/iu;

/**
 * A heading telling how one comes to be an origin ("Becoming a <Name>"):
 * an -ing word and an article before the origin's name.
 */
const PROCESS_HEADING = /^\s*\p{L}{3,}ing\s+(?:an?|the)\s+(?=\S)/iu;

/**
 * A career's rank table captioned by the career's name ("<Name> Ranks"),
 * set where the career's own fields follow it.
 */
const RANK_CAPTION = /\s+ranks\s*$/iu;

/**
 * Origin readings as origins: none named by a layout word, one headed by
 * how it is taken ("Becoming a <Name>") named for what it becomes, and one
 * headed by its rank table's caption named for its career, so each joins
 * that origin's other readings.
 */
export function asOrigins<T extends OriginPathReading>(readings: readonly T[]): T[] {
    return readings
        .filter((o) => !LAYOUT_HEADING.test(o.name))
        .map((o) =>
            PROCESS_HEADING.test(o.name) ? { ...o, name: o.name.replace(PROCESS_HEADING, "").trim() } : o,
        )
        .map((o) => {
            const career = o.name.replace(RANK_CAPTION, "").trim();
            return career !== o.name && /\p{L}{3}/u.test(career) ? { ...o, name: career } : o;
        });
}

/** A field label only an item's profile prints. */
const ITEM_PROFILE_LABEL = /\bavailability\b/iu;

/** How far up an entry's sections the step naming it may be (its own section, or its parent's). */
const STEP_SECTION_DEPTH = 2;

/**
 * Origins printed as headings directly under a section naming a creation
 * step, each with its prose and its rules as `Label: value` fields ("Effect:
 * …", or named options), and no grant labels a rules block or an inline
 * reading would take (`readOriginPaths`, `readInlineOrigins`). The fields are
 * the origin's effect; characteristic changes printed in it are its modifiers.
 */
export function readEffectOrigins(
    entries: readonly Entry[],
    steps: readonly OriginStepDef[],
): OriginPathReading[] {
    return entries.flatMap((entry): OriginPathReading[] => {
        if (
            entry.fields.length === 0 ||
            stepNamedIn(entry.heading.text, steps, true, false) !== undefined ||
            // An item's profile (its availability printed) is no origin's rules.
            entry.fields.some(([label]) => ITEM_PROFILE_LABEL.test(label))
        ) {
            return [];
        }
        const step = entry.sections
            .slice(-STEP_SECTION_DEPTH)
            .reverse()
            .map((section) => stepNamedIn(section, steps, true, false))
            .find((s) => s !== undefined);
        if (step === undefined) {
            return [];
        }
        // A field offering a choice ("Effect: Choose one of the following …")
        // lists its options as bulleted `Name: rules` items, which a layout
        // may set apart from the field, among the entry's prose.
        const offering = entry.fields.find(([, value]) => CHOOSE_ONE.test(value));
        const options =
            offering === undefined
                ? []
                : [...entry.body.matchAll(BULLETED_RULE)].flatMap((m) => {
                      const ruleName = m.groups?.["name"]?.trim() ?? "";
                      const rules = m.groups?.["rules"]?.replace(/\s+/gu, " ").trim() ?? "";
                      return namesRule(ruleName) && rules.length > 0
                          ? [{ name: ruleName, description: rules, choice: offering[0].trim(), whole: m[0] }]
                          : [];
                  });
        const body = options.reduce((text, o) => text.replace(o.whole, ""), entry.body).trim();
        const effect = [
            ...entry.fields.map(([label, value]) => `${label}: ${value}`),
            ...options.map((o) => `• ${o.name}: ${o.description}`),
        ].join(PARAGRAPH_BREAK);
        const name = headingName(entry.heading.text).trim();
        return [
            {
                name: caseLost(name) ? capitalizeWords(name.toLowerCase()) : name,
                step,
                pageIndex: entry.heading.pageIndex,
                description: body,
                grants: {},
                modifiers: { ...signedCharacteristicChanges(effect), ...characteristicChanges(effect) },
                // An option offered among others is no fixed change to a resource.
                ...withResources(entry.fields.map(([, value]) => value).join(PARAGRAPH_BREAK)),
                effect,
                ...(options.length === 0 ? {} : { rules: options.map(({ whole: _whole, ...rule }) => rule) }),
            },
        ];
    });
}

/** A printed page range a section cites: "… on pages 38–54". */
const CITED_PAGES = /\bpages\s+(?<lo>\d+)\s*[-–]\s*(?<hi>\d+)\b/giu;
/** A leading article a heading may set before the name its sections repeat ("The …"). */
const LEADING_ARTICLE = /^the\s+/iu;

/** A printed page range, inclusive. */
export interface PageRange {
    lo: number;
    hi: number;
}

/**
 * The printed page ranges a step's own section cites for its origins ("You
 * will find a selection of <step>s on pages 38–54"), by step key.
 */
export function citedOriginPages(
    entries: readonly Entry[],
    steps: readonly OriginStepDef[],
): Map<string, PageRange[]> {
    const out = new Map<string, PageRange[]>();
    for (const entry of entries) {
        const step = stepNamedIn(entry.heading.text, steps, true, true);
        if (step === undefined) {
            continue;
        }
        for (const m of entry.body.matchAll(CITED_PAGES)) {
            const range = { lo: Number(m.groups?.["lo"]), hi: Number(m.groups?.["hi"]) };
            if (range.lo < range.hi) {
                out.set(step.key, [...(out.get(step.key) ?? []), range]);
            }
        }
    }
    return out;
}

/**
 * Origins found by the pages a step's own section cites for them
 * (`citedOriginPages`): within those pages, a heading with a heading of its
 * own beneath it that repeats its name and says more ("<Name>" over "<Name>
 * Characters") is an origin of that step, named as the inner heading spells
 * it; the inner heading's prose states what the origin gives, its
 * characteristic changes its modifiers. `printedPage` gives a page's printed
 * number.
 */
export function readCitedOrigins(
    entries: readonly Entry[],
    steps: readonly OriginStepDef[],
    printedPage: (pageIndex: number) => string,
): OriginPathReading[] {
    const out: OriginPathReading[] = [];
    const taken = new Set<Entry>();
    for (const [key, ranges] of citedOriginPages(entries, steps)) {
        const step = steps.find((s) => s.key === key);
        for (const { lo, hi } of ranges) {
            const within = (e: Entry): boolean => {
                const page = Number(printedPage(e.heading.pageIndex));
                return page >= lo && page <= hi;
            };
            entries.forEach((origin, i) => {
                if (step === undefined || taken.has(origin) || !within(origin)) {
                    return;
                }
                const own = origin.heading.text.trim().replace(LEADING_ARTICLE, "");
                const rules = entries
                    .slice(i + 1)
                    .find(
                        (e) =>
                            within(e) &&
                            e.sections.includes(origin.heading.text) &&
                            wordPrefix(own, e.heading.text) !== null,
                    );
                const words = rules === undefined ? null : wordPrefix(own, rules.heading.text);
                if (rules === undefined || words === null) {
                    return;
                }
                taken.add(origin);
                out.push({
                    name:
                        caseLost(words) || !/\p{Ll}/u.test(words)
                            ? capitalizeWords(words.toLowerCase())
                            : words,
                    step,
                    pageIndex: rules.heading.pageIndex,
                    description: origin.body,
                    grants: {},
                    modifiers: {
                        ...signedCharacteristicChanges(rules.body),
                        ...characteristicChanges(rules.body),
                    },
                    ...withResources(rules.body),
                });
            });
        }
    }
    return out;
}

/**
 * A document's origin readings with the cited pages applied: a step whose
 * own section cites the pages its origins are printed on has them there, so
 * a reading of it from other pages is not one of them; read no other way
 * within those pages (nor from a table, `tabled`), its origins are
 * `readCitedOrigins`'.
 */
export function withCitedOrigins(
    readings: readonly OriginPathReading[],
    entries: readonly Entry[],
    steps: readonly OriginStepDef[],
    printedPage: (pageIndex: number) => string,
    tabled: ReadonlySet<string | undefined>,
): OriginPathReading[] {
    const ranges = citedOriginPages(entries, steps);
    const onCitedPages = (o: OriginPathReading): boolean => {
        const cited = ranges.get(o.step.key);
        const page = Number(printedPage(o.pageIndex));
        return cited === undefined || cited.some((r) => page >= r.lo && page <= r.hi);
    };
    const kept = readings.filter(onCitedPages);
    const keptSteps = new Set(kept.map((o) => o.step.key));
    const cited = readCitedOrigins(entries, steps, printedPage).filter(
        (o) => !keptSteps.has(o.step.key) && !tabled.has(o.step.key),
    );
    return [...kept, ...cited];
}

/** Fewest letters a name needs to be found inside another heading (a stray pair of letters is in many). */
const MIN_HELD_NAME = 4;

/** Fewest headings beneath an origin's own that repeat its name for it to be read by them. */
const MIN_NAMED_RULES = 2;

/**
 * Origins each printed under a heading of their own, with at least two
 * headings beneath it that repeat its name and say more ("<Name> Pasts",
 * "<Name> Solo Mode Ability"), where the heading's own section closes on a
 * creation step's name ("… the <Step>"). The heading's prose
 * describes the origin.
 */
export function readHeadedOrigins(
    entries: readonly Entry[],
    steps: readonly OriginStepDef[],
): OriginPathReading[] {
    const out: OriginPathReading[] = [];
    const seen = new Set<string>();
    // A heading that closes on a step's label after a name ("<Name> Successors")
    // makes that name one of the step's origins wherever it heads its own section.
    const namedBy = new Map<string, OriginStepDef>();
    for (const e of entries) {
        const step = stepNamedIn(e.heading.text, steps, true, true);
        const name =
            step === undefined
                ? ""
                : letters(withoutStepLabel(headingName(e.heading.text).replace(/s$/iu, ""), step.labels));
        if (step !== undefined && name.length >= MIN_HELD_NAME && name !== letters(e.heading.text)) {
            namedBy.set(name, step);
        }
    }
    entries.forEach((origin, i) => {
        const section = origin.sections.at(-1);
        const own = origin.heading.text.trim();
        // The step closes the section's heading: a heading that names it and
        // goes on ("<Step> Wargear") is about something else.
        // A section that tells how to make one ("Creating Your Own <Step>") lists its parts, not origins.
        const instructs = section !== undefined && /^\s*\p{L}+ing\b/iu.test(section);
        const sectionStep =
            section === undefined || instructs ? undefined : stepNamedIn(section, steps, true, true);
        const step = sectionStep ?? namedBy.get(letters(own.replace(LEADING_ARTICLE, "")));
        if (step === undefined || letters(own).length === 0 || seen.has(`${step.key}:${letters(own)}`)) {
            return;
        }
        const named = new Set<string>();
        // Its rules run on until the next heading set as it is, beside it.
        for (const e of entries.slice(i + 1)) {
            if (
                e.heading.style === origin.heading.style &&
                e.sections.length === origin.sections.length &&
                e.sections.every((s, k) => s === origin.sections[k])
            ) {
                break;
            }
            // A heading beneath it that starts with its name, or holds it, singular
            // or plural ("Creating a <Name> Character").
            const stem = letters(own.replace(LEADING_ARTICLE, "")).replace(/s$/u, "");
            if (
                e.sections.includes(origin.heading.text) &&
                (wordPrefix(own, e.heading.text) !== null ||
                    (stem.length >= MIN_HELD_NAME && letters(e.heading.text).includes(stem)))
            ) {
                named.add(letters(e.heading.text));
            }
        }
        if (named.size < MIN_NAMED_RULES) {
            return;
        }
        seen.add(`${step.key}:${letters(own)}`);
        // Named from elsewhere, the origin is its name alone, spelt as its own
        // section's text spells it ("THE IMPE RIAL" → "Imperial").
        const bare =
            sectionStep === undefined
                ? rejoinSplitWords(own.replace(LEADING_ARTICLE, ""), wordsOf(origin.body))
                : own;
        out.push({
            name: caseLost(bare) || !/\p{Ll}/u.test(bare) ? capitalizeWords(bare.toLowerCase()) : bare,
            step,
            pageIndex: origin.heading.pageIndex,
            description: origin.body,
            grants: {},
            modifiers: {},
        });
    });
    return out;
}

/** A heading labelled as an origin ("Origin: <Name>"). */
const ORIGIN_LABEL = /^\s*origin\s*:\s*(\S.*)$/iu;

/**
 * Origins each printed under a heading labelled as one ("Origin: <Name>"),
 * their rules in the prose beneath. An origin so labelled is one of the
 * creation path's first step, where a character's origin is chosen.
 */
export function readLabelledOrigins(
    entries: readonly Entry[],
    steps: readonly OriginStepDef[],
): OriginPathReading[] {
    const first = [...steps].sort((a, b) => a.index - b.index)[0];
    if (first === undefined) {
        return [];
    }
    const reading = (name: string, pageIndex: number, description: string): OriginPathReading => ({
        name: properName(name),
        step: first,
        pageIndex,
        description,
        grants: {},
        modifiers: {},
    });
    // Rules every origin of a list shares, printed once before them under a
    // heading closing on "rules" with wound or Fate fields: each origin after
    // it, within a few pages, takes them, with what its own prose grants.
    let shared: { grants: JsonObject; pageIndex: number } | null = null;
    const withShared = (r: OriginPathReading, pageIndex: number): OriginPathReading => {
        if (shared === null || pageIndex - shared.pageIndex > SHARED_RULES_REACH) {
            return r;
        }
        const own = abilityGrants(r.description);
        const grants: JsonObject = { ...shared.grants };
        // A shared rule the origin's prose withholds ("do not benefit from the <Rule>").
        const withheld = [...r.description.matchAll(WITHHELD)].map((m) => letters(m[1] ?? "").toLowerCase());
        const abilities = (shared.grants["specialAbilities"] ?? []) as { name: string }[];
        if (withheld.length > 0 && abilities.length > 0) {
            grants["specialAbilities"] = abilities.filter(
                (a) => !withheld.includes(letters(a.name).toLowerCase()),
            );
        }
        if (own.talents.length > 0) {
            grants["talents"] = own.talents;
        }
        if (own.skills.length > 0) {
            grants["skills"] = own.skills;
        }
        const wounds = WOUNDS_REDUCED.exec(r.description);
        const formula = grants["woundsFormula"];
        if (wounds !== null && typeof formula === "string") {
            grants["woundsFormula"] = formula.replace(/^(\d+)/u, (n) =>
                String(Number(n) - Number(wounds[1])),
            );
        }
        const fate = FATE_ADDED.exec(r.description);
        const added = fate === null ? 0 : (COUNT_WORDS[(fate[1] ?? "").toLowerCase()] ?? Number(fate[1]));
        return {
            ...r,
            grants,
            modifiers: own.modifiers,
            ...(added > 0 ? { resources: { ...r.resources, fate: added } } : {}),
        };
    };
    return entries.flatMap((entry): OriginPathReading[] => {
        if (
            SHARED_RULES.test(entry.heading.text) &&
            entry.fields.some(([label]) => ["wounds", "fate"].includes(labelField(label) ?? ""))
        ) {
            shared = { grants: sharedRules(entry.fields), pageIndex: entry.heading.pageIndex };
            return [];
        }
        const own = ORIGIN_LABEL.exec(entry.heading.text)?.[1]?.trim();
        // A labelled heading the text layer ran into the entry before reads as its field.
        const names = entry.fields
            .filter(([label, value]) => /^\s*origin\s*$/iu.test(label) && letters(value).length > 0)
            .map(([, value]) => value.trim());
        // A sentence naming a labelled origin the entry ran into is that origin's.
        const sentences = entry.body.split(/(?<=[.!?])\s+/u);
        const naming =
            (name: string): ((s: string) => boolean) =>
            (s) =>
                letters(s).includes(letters(name));
        const fielded = names.map((name) =>
            reading(name, entry.heading.pageIndex, sentences.filter(naming(name)).join(" ")),
        );
        const body = sentences.filter((s) => !names.some((name) => naming(name)(s))).join(" ");
        return [
            ...(own === undefined || letters(own).length === 0
                ? []
                : [reading(own, entry.heading.pageIndex, names.length > 0 ? body : entry.body)]),
            ...fielded,
        ].map((r) => withShared(r, entry.heading.pageIndex));
    });
}

/** A heading over rules a list of origins shares ("<Kind> Origin Rules"). */
const SHARED_RULES = /\brules\s*$/iu;

/** A sentence withholding a shared rule from one origin: "do not benefit from the <Rule> (Trait)". */
const WITHHELD =
    /\b(?:do|does)\s+not\s+(?:benefit\s+from|gain|receive)\s+the\s+([^.,;(]+?)\s*(?:\((?:trait|talent|ability)\)|trait\b|talent\b|ability\b)/giu;

/** "Reduce their starting Wounds by 1": a cut to the shared starting wounds. */
const WOUNDS_REDUCED = /\breduces?\s+(?:their|its|his|her)\s+starting\s+wounds\s+by\s+(\d+)/iu;

/** "One additional Fate Point". */
const FATE_ADDED = /\b(\d+|one|two|three)\s+additional\s+fate\s+points?\b/iu;

/** Small counts printed as words. */
const COUNT_WORDS: Readonly<Record<string, number>> = { one: 1, two: 2, three: 3 };

/** Pages past its shared rules an origin of the list may stand. */
const SHARED_RULES_REACH = 3;

/** A label's own kind tag ("Steady Hand (Trait)"): no part of the rule's name. */
const KIND_TAG = /\s*\((?:trait|talent|ability)\)\s*$/iu;

/** A Fate band printed as a sentence: "1–5 means 1 Fate Point", "10 grants 3". */
const FATE_BAND = /(\d+)(?:\s*[-–—]\s*(\d+))?\s+(?:means|gives|grants|is|=)\s+(\d+)/giu;

/**
 * Shared origin rules as grants: the starting wounds a die and a number
 * give, the Fate bands a sentence prints, and every other field as a named
 * rule of its own.
 */
function sharedRules(fields: readonly [string, string][]): JsonObject {
    const grants: JsonObject = {};
    const abilities: JsonObject[] = [];
    for (const [label, value] of fields) {
        const kind = labelField(label);
        if (kind === "wounds") {
            const m = /(\d*)\s*d\s*(\d+)\s*\+\s*(\d+)/iu.exec(value);
            if (m !== null) {
                grants["woundsFormula"] = `${m[3]}+${m[1] || "1"}d${m[2]}`;
            }
        } else if (kind === "fate") {
            const bands = [...value.matchAll(FATE_BAND)].map((b) => `(${b[1]}-${b[2] ?? b[1]}|=${b[3]})`);
            if (bands.length >= 2) {
                grants["fateFormula"] = bands.join(",");
            }
        } else {
            abilities.push({ name: label.replace(KIND_TAG, "").trim(), description: value.trim() });
        }
    }
    if (abilities.length > 0) {
        grants["specialAbilities"] = abilities;
    }
    return grants;
}

/**
 * Origins each printed as a variant of one a step's roll table lists,
 * "<Name> (<Listed Origin>)": an origin of that step, named without the
 * parenthesis, described by the prose beneath.
 */
export function readVariantOrigins(
    entries: readonly Entry[],
    steps: readonly OriginStepDef[],
): OriginPathReading[] {
    const listed = listedOrigins(entries, steps);
    const listedIn = (text: string): { name: string; step: OriginStepDef } | undefined => {
        const key = letters(text);
        return listed.get(key) ?? listed.get(key.replace(/s$/u, ""));
    };
    // A heading's clean copy: a heading just before it on its page whose
    // letters it holds, or that holds its letters.
    const copyOf = (i: number, heading: string, bodiless: boolean): Entry | undefined =>
        entries
            .slice(Math.max(0, i - VARIANT_COPY_REACH), i)
            .reverse()
            .find(
                (e) =>
                    e.heading.pageIndex === entries[i]?.heading.pageIndex &&
                    !e.heading.text.trim().startsWith("(") &&
                    (!bodiless || (e.body.trim().length === 0 && e.fields.length === 0)) &&
                    (inOrder(letters(e.heading.text), letters(heading)) ||
                        inOrder(letters(heading), letters(e.heading.text))),
            );
    const read = entries.flatMap((entry, i): OriginPathReading[] => {
        const heading = entry.heading.text.trim();
        const m = /^(.*?\S)\s*\(([^()]+)\)\s*$/u.exec(heading);
        let name = m?.[1];
        let of = m?.[2] === undefined ? undefined : listedIn(m[2]);
        if (of !== undefined && name !== undefined) {
            // A name the text layer set twice over is spelt by its bodiless clean copy.
            const copy = copyOf(i, name, true);
            if (copy !== undefined && letters(copy.heading.text).length < letters(name).length) {
                name = undoubled(copy.heading.text.trim());
            }
        }
        if (of === undefined) {
            // A heading set twice over may lose its parenthesis to the prose:
            // the body then opens with it ("(Imperial World)").
            const opening = /^\s*\(([^\n]*)/u.exec(entry.body)?.[1] ?? "";
            const found = [...listed.values()].find((l) => letters(opening).includes(letters(l.name)));
            if (found === undefined || letters(heading).length === 0 || heading.startsWith("(")) {
                return [];
            }
            of = found;
            name = undoubled(copyOf(i, heading, false)?.heading.text.trim() ?? heading);
        }
        if (
            of === undefined ||
            name === undefined ||
            letters(name).length === 0 ||
            listed.has(letters(name))
        ) {
            return [];
        }
        return [
            {
                name:
                    caseLost(name) || !/\p{Ll}/u.test(name)
                        ? capitalizeWords(name.toLowerCase())
                        : properName(name),
                step: of.step,
                pageIndex: entry.heading.pageIndex,
                description: entry.body.replace(/^\s*\([^\n]*\n*/u, ""),
                grants: {},
                modifiers: {},
            },
        ];
    });
    // A variant set twice over is read once, from the copy that carries its prose.
    const kept = new Map<string, OriginPathReading>();
    for (const r of read) {
        const key = `${r.step.key}:${letters(r.name)}`;
        const held = kept.get(key);
        if (held === undefined || r.description.length > held.description.length) {
            kept.set(key, held === undefined ? r : { ...r, pageIndex: held.pageIndex });
        }
    }
    return [...kept.values()];
}

/** A heading naming the skills an origin grants ("<Name>er Skills"). */
const SKILLS_HEADING = /\bskills?\s*$/iu;

/** A one-word label opening an ability's rules ("Benefit:", "Penalty:", "Effect:"). */
const ABILITY_LABEL = /^\p{L}+$/u;

/** A label that only marks the rules as the ability's effect: the rules alone describe it. */
const EFFECT_LABEL = /^effects?$/iu;

/** The verb phrase a granting sentence opens on, with its subject. */
const GRANTING =
    /\b(?:gains?|begins?\s+(?:the\s+game|play)\s+with|starts?\s+(?:(?:the\s+game|play)\s+)?with)\s+/iu;

/**
 * "… treat A, B and C as Basic Skills": skills the character may use
 * untrained. The schema's skill grants are levels of training, none of them
 * untrained, so such a sentence grants no skill; the ability's text keeps it.
 */
const AS_BASIC = /\btreats?\s+.+?\s+as\s+(?:an?\s+)?(?:untrained\s+)?basic\s+skills?\b/iu;

/** The same, as a clause closing a sentence that grants something first ("…, and treat X as untrained Basic Skills"). */
const AS_BASIC_CLAUSE =
    /,?\s*(?:and\s+)?treats?\s+.+?\s+as\s+(?:an?\s+)?(?:untrained\s+)?basic\s+skills?\b/iu;

/** A grant the character picks from ("one of the following Skills"; "for that specific Skill"): no fixed grant. */
const CHOSEN_GRANT =
    /\bone\s+of\s+the\s+following\b|\bthat\s+specific\b|\bof\s+(?:their|your|his|her)\s+choice\b/iu;

/** One run of a mixed grant list closed by its kind ("A and B Skills, the C Talent"). */
const KIND_RUN = /(.+?)\s+(skills?|talents?|traits?)\b(?:\s*,\s*(?:and\s+)?|\s+and\s+|\s*$)/giu;

/**
 * The items a sentence grants after its granting verb ("… gain the A and B
 * talents"), up to a clause of another kind ("… and reduce …"), with the
 * kind word that closes them ("skill", "talents") read off. Null when the
 * sentence grants nothing.
 */
function grantedItems(sentence: string): { items: string[]; kind: "skill" | "talent" | null } | null {
    const at = GRANTING.exec(sentence);
    if (at === null) {
        return null;
    }
    const clause = (
        sentence
            .slice(at.index + at[0].length)
            // The grant ends at a clause of another kind ("… talent, but reduce …").
            .split(/\s+and\s+(?=(?:reduce|increase|gain)\b)|,\s*(?:but|as\s+well\s+as)\b|;/iu)[0] ?? ""
    )
        .replace(/^training\s+in\s+/iu, "")
        .replace(/^the\s+/iu, "")
        .replace(/\.\s*$/u, "")
        .trim();
    const kind = /\btalents?$/iu.test(clause) ? "talent" : /\bskills?$/iu.test(clause) ? "skill" : null;
    const list = grantSentence(clause).replace(GRANT_KIND, "");
    return {
        items: splitTopLevel(list, LIST_SEPARATOR)
            .map((i) => i.trim())
            .filter((i) => /^\p{Lu}/u.test(i) && !readsAsProse(i)),
        kind,
    };
}

/**
 * A grant listing more than one kind, each run closed by its kind word
 * ("gain training in the A Skill, the B Talent"): the items of each run, by
 * kind. Null for a list of a single kind, which `grantedItems` reads.
 */
function mixedGrants(sentence: string): { items: string[]; kind: string }[] | null {
    const at = GRANTING.exec(sentence);
    if (at === null) {
        return null;
    }
    const clause = sentence
        .slice(at.index + at[0].length)
        .split(/,\s*(?:but|as\s+well\s+as)\b|;|\s+and\s+(?=(?:reduce|increase|gain)\b)/iu)[0]
        ?.replace(/^training\s+in\s+/iu, "")
        .replace(/\.\s*$/u, "")
        .trim();
    const runs = [...(clause ?? "").matchAll(KIND_RUN)].map((m) => ({
        items: splitTopLevel(grantSentence((m[1] ?? "").replace(/^the\s+/iu, "")), LIST_SEPARATOR)
            .map((i) => i.trim().replace(/^the\s+/iu, ""))
            .filter((i) => /^\p{Lu}/u.test(i) && !readsAsProse(i)),
        kind: (m[2] ?? "").toLowerCase().replace(/s$/u, ""),
    }));
    return new Set(runs.map((r) => r.kind)).size > 1 ? runs : null;
}

/**
 * What one ability's rules grant: the talents and skills a sentence gives
 * ("You begin play with the A and B talents", "You start the game with
 * Common Lore (X) (Int)": a skill by its characteristic tag), and the
 * characteristics it changes.
 */
function abilityGrants(rules: string): {
    skills: JsonObject[];
    talents: JsonObject[];
    modifiers: Record<string, number>;
} {
    const skills: JsonObject[] = [];
    const talents: JsonObject[] = [];
    for (const whole of rules.replace(PAGE_REFERENCE, "").split(/(?<=[.!?])\s+/u)) {
        if (CHOSEN_GRANT.test(whole)) {
            continue;
        }
        const sentence = whole.replace(AS_BASIC_CLAUSE, "");
        if (AS_BASIC.test(sentence) || !GRANTING.test(sentence)) {
            continue;
        }
        const runs = mixedGrants(sentence);
        if (runs !== null) {
            for (const run of runs) {
                if (run.kind === "talent") {
                    talents.push(...run.items.flatMap(talentGrants));
                } else if (run.kind === "skill") {
                    skills.push(...run.items.flatMap((i) => skillGrants(withoutCharacteristicTag(i))));
                }
            }
            continue;
        }
        const granted = grantedItems(sentence);
        for (const raw of granted?.items ?? []) {
            const kind = granted?.kind;
            const tagged = withoutCharacteristicTag(raw) !== raw;
            if (kind === "talent") {
                talents.push(...talentGrants(raw));
            } else if (kind === "skill" || tagged) {
                skills.push(...skillGrants(withoutCharacteristicTag(raw)));
            }
        }
    }
    return {
        skills,
        talents,
        modifiers: { ...signedCharacteristicChanges(rules), ...characteristicChanges(rules) },
    };
}

/**
 * An origin's own rules among `entries`: the skills its skills heading's
 * sentence grants ("Lamp worlders gain the Speak Language (Glow Cant)
 * (Int) skill"), and each ability set as a heading whose rules open on a
 * one-word label ("Benefit: …", "Effect: …"), with what those rules grant.
 */
export function originRules(entries: readonly Entry[]): {
    grants: JsonObject;
    modifiers: Record<string, number>;
} {
    const skills: JsonObject[] = [];
    const talents: JsonObject[] = [];
    const specialAbilities: JsonObject[] = [];
    let modifiers: Record<string, number> = {};
    // The one-word labels its abilities open on: a text layer may break one
    // ("Benef it"), read as the label its letters spell.
    const known = new Map(
        entries.flatMap((e) => {
            const l = e.fields[0]?.[0].trim() ?? "";
            return ABILITY_LABEL.test(l) ? [[l.toLowerCase(), l] as const] : [];
        }),
    );
    const labelOf = (label: string): string =>
        known.get(label.replace(/\s+/gu, "").toLowerCase()) ?? label.trim();
    for (const e of entries) {
        const heading = e.heading.text.trim();
        if (SKILLS_HEADING.test(heading)) {
            const sentence = (e.body.split(PARAGRAPH_BREAK)[0] ?? "")
                .split(/(?<=[.!?])\s+/u)
                .find((s) => GRANTING.test(s));
            for (const item of sentence === undefined ? [] : (grantedItems(sentence)?.items ?? [])) {
                skills.push(...skillGrants(withoutCharacteristicTag(item)));
            }
            continue;
        }
        const [first, ...rest] = e.fields.map(([l, v]): [string, string] => [labelOf(l), v]);
        // A grant label ("Skills:", "Talents:") heads another kind of rules block.
        if (
            first === undefined ||
            !ABILITY_LABEL.test(first[0]) ||
            labelField(first[0]) !== undefined ||
            letters(heading).length === 0
        ) {
            continue;
        }
        const text = [first, ...rest].map(([, v]) => v.trim()).join(" ");
        const description = [first, ...rest]
            .map(([l, v]) => (EFFECT_LABEL.test(l.trim()) ? v.trim() : `${l.trim()}: ${v.trim()}`))
            .join(" ");
        specialAbilities.push({
            name: caseLost(heading) || !/\p{Ll}/u.test(heading) ? properName(heading.toLowerCase()) : heading,
            description,
        });
        const granted = abilityGrants(text);
        skills.push(...granted.skills);
        talents.push(...granted.talents);
        modifiers = { ...modifiers, ...granted.modifiers };
    }
    const grants: JsonObject = {};
    if (skills.length > 0) {
        grants["skills"] = skills;
    }
    if (talents.length > 0) {
        grants["talents"] = talents;
    }
    if (specialAbilities.length > 0) {
        grants["specialAbilities"] = specialAbilities;
    }
    return { grants, modifiers };
}

/** Whether a reading holds anything of its own: a grant, a modifier or a resource. */
const ruled = (o: OriginPathReading): boolean =>
    Object.keys(o.modifiers).length > 0 ||
    Object.keys(o.resources ?? {}).length > 0 ||
    Object.values(o.grants).some((v) =>
        Array.isArray(v) ? v.length > 0 : v !== undefined && v !== null && v !== "" && v !== 0 && v !== false,
    );

/**
 * The heading an origin's own section opens at: the last heading spelling
 * its name (a heading set twice over is read at its second copy, a
 * parenthesis after the name aside), else the first heading opening on it.
 */
function anchorOf(entries: readonly Entry[], name: string): number {
    const key = letters(name);
    const spelt = entries
        .map((e, i) => ({
            i,
            page: e.heading.pageIndex,
            own: letters(e.heading.text.replace(/\([^()]*\)?\s*$/u, "")),
        }))
        .filter(({ own }) => own === key);
    const first = spelt[0];
    // Copies set together (a title and its twin) are one heading; the name
    // printed again chapters later heads something else.
    return first === undefined
        ? entries.findIndex((e) => letters(e.heading.text).startsWith(key))
        : (spelt.filter((c) => c.page <= first.page + ANCHOR_COPY_PAGES).at(-1)?.i ?? first.i);
}

/** Pages past its first copy a heading's twin may be set. */
const ANCHOR_COPY_PAGES = 1;

/**
 * Origins that hold no rules of their own read them from their own section:
 * the entries from the heading naming the origin up to the next origin's of
 * its step, within a few pages (see `originRules`).
 */
export function withOwnRules(origins: readonly OriginPathReading[], entries: readonly Entry[]): void {
    const anchors = origins
        .map((o) => ({ o, at: anchorOf(entries, o.name) }))
        .filter(({ at }) => at >= 0)
        .sort((a, b) => a.at - b.at);
    for (const [k, { o, at }] of anchors.entries()) {
        if (ruled(o)) {
            continue;
        }
        const next =
            anchors.slice(k + 1).find((n) => n.o.step.key === o.step.key && n.at > at)?.at ?? entries.length;
        const head = entries[at];
        if (head === undefined) {
            continue;
        }
        // A section titled by the name closes at a heading set as its title is
        // (the next origin's or the next chapter's, read or not); any section
        // closes a few pages on.
        const titled = letters(head.heading.text.replace(/\([^()]*\)?\s*$/u, "")) === letters(o.name);
        const closing = titled
            ? entries.findIndex(
                  (e, i) =>
                      i > at && e.heading.style === head.heading.style && e.heading.size >= head.heading.size,
              )
            : -1;
        const span = entries
            .slice(at, Math.min(next, closing < 0 ? entries.length : closing))
            .filter((e) => e.heading.pageIndex <= head.heading.pageIndex + LISTED_PAGE_REACH);
        // An origin prints its skills once: a second skills heading opens
        // another origin's rules, its title unread.
        const skillHeadings = span
            .map((e, i) => (SKILLS_HEADING.test(e.heading.text.trim()) ? i : -1))
            .filter((i) => i >= 0);
        const own = skillHeadings[1] === undefined ? span : span.slice(0, skillHeadings[1]);
        const read = originRules(own);
        for (const [field, value] of Object.entries(read.grants)) {
            if (!holds(o, field)) {
                o.grants[field] = value;
            }
        }
        if (Object.keys(o.modifiers).length === 0) {
            o.modifiers = read.modifiers;
        }
    }
}

/** A table's text: its caption, header cells and rows of cell texts. */
export interface KeyedTable {
    title: string;
    headers: readonly string[];
    rows: readonly (readonly string[])[];
}

/** Fewest of a step's origins a table must key for its values to be theirs. */
const MIN_KEYED_ORIGINS = 3;

/** The words of a text, letters and digits only, lower-cased. */
const wordKeys = (text: string): string[] =>
    text
        .toLowerCase()
        .split(/[^\p{L}\p{N}]+/u)
        .filter((w) => w.length > 0);

/**
 * The origin a column header names: one whose name opens with the header's
 * closing words ("Lamp" of "Homeworld Modifiers Lamp", "Ash Kin"), the
 * longest such match, and only one origin.
 */
function headerOrigin(header: string, origins: readonly OriginPathReading[]): OriginPathReading | undefined {
    const words = wordKeys(header);
    for (let k = words.length; k >= 1; k--) {
        const tail = words.slice(-k).join(" ");
        const hits = origins.filter((o) => `${wordKeys(o.name).join(" ")} `.startsWith(`${tail} `));
        if (hits.length === 1) {
            return hits[0];
        }
        if (hits.length > 1) {
            return undefined;
        }
    }
    return undefined;
}

/** A row's origin: one whose name opens its first cell; the rest of the cell follows it. */
function rowOrigin(
    first: string,
    origins: readonly OriginPathReading[],
): { origin: OriginPathReading; rest: string } | undefined {
    const words = wordKeys(first);
    const origin = [...origins]
        .sort((a, b) => wordKeys(b.name).length - wordKeys(a.name).length)
        .find((o) => {
            const name = wordKeys(o.name);
            return name.length <= words.length && name.every((w, i) => words[i] === w);
        });
    if (origin === undefined) {
        return undefined;
    }
    const rest = first.trim().split(/\s+/u).slice(wordKeys(origin.name).length).join(" ");
    return { origin, rest };
}

/** A characteristic a row label names ("Weapon Skill (WS)"), by its full name or its abbreviation. */
function labelCharacteristic(label: string): string | undefined {
    const bare = label
        .replace(/\([^()]*\)/gu, "")
        .trim()
        .toLowerCase();
    const tag = /\(([^()]+)\)/u.exec(label)?.[1]?.trim().toLowerCase();
    return CHARACTERISTICS[bare] ?? (tag === undefined ? undefined : CHARACTERISTICS[tag]);
}

/** Whether a reading holds a value for a grant field. */
const holds = (o: OriginPathReading, field: string): boolean => {
    const v = o.grants[field];
    return v !== undefined && v !== "" && v !== 0 && !(Array.isArray(v) && v.length === 0);
};

/**
 * Values a step's origins take from tables printed apart from them, keyed by
 * their names: a table whose columns name them and whose rows name
 * characteristics gives each its characteristic modifiers (its values less
 * the base the table most often prints); one whose rows open on their names
 * gives each its starting wounds (a die and a number) or its Fate bands (one
 * value under each band header), as the caption or headers name wounds or
 * Fate. A value an origin already holds stays.
 */
export function withKeyedTables(origins: readonly OriginPathReading[], tables: readonly KeyedTable[]): void {
    const steps = new Map<string, OriginPathReading[]>();
    for (const o of origins) {
        steps.set(o.step.key, [...(steps.get(o.step.key) ?? []), o]);
    }
    for (const table of tables) {
        const about = `${table.title} ${table.headers.join(" ")}`;
        for (const own of steps.values()) {
            // Columns naming the origins, rows naming characteristics.
            const columns = table.headers
                .map((h, i) => ({ i, o: headerOrigin(h, own) }))
                .filter((c): c is { i: number; o: OriginPathReading } => c.o !== undefined);
            const named = table.rows.filter((r) => labelCharacteristic(r[0] ?? "") !== undefined);
            if (
                new Set(columns.map((c) => c.o)).size === columns.length &&
                columns.length >= MIN_KEYED_ORIGINS &&
                named.length * 2 >= table.rows.length &&
                named.length > 0
            ) {
                const values = named.flatMap((r) => columns.map((c) => Number.parseInt(r[c.i] ?? "", 10)));
                const counts = new Map<number, number>();
                for (const v of values.filter((v) => Number.isFinite(v))) {
                    counts.set(v, (counts.get(v) ?? 0) + 1);
                }
                const ranked = [...counts].sort((a, b) => b[1] - a[1]);
                const base = ranked[0];
                if (base !== undefined && (ranked[1] === undefined || ranked[1][1] < base[1])) {
                    for (const { i, o } of columns) {
                        if (Object.keys(o.modifiers).length > 0) {
                            continue;
                        }
                        for (const r of named) {
                            const v = Number.parseInt(r[i] ?? "", 10);
                            const key = labelCharacteristic(r[0] ?? "");
                            if (key !== undefined && Number.isFinite(v) && v !== base[0]) {
                                o.modifiers[key] = v - base[0];
                            }
                        }
                    }
                }
                continue;
            }
            // Rows opening on the origins' names.
            const rows = table.rows
                .map((r) => ({ r, at: rowOrigin(r[0] ?? "", own) }))
                .filter(
                    (x): x is { r: readonly string[]; at: { origin: OriginPathReading; rest: string } } =>
                        x.at !== undefined,
                );
            if (new Set(rows.map((x) => x.at.origin)).size < MIN_KEYED_ORIGINS) {
                continue;
            }
            if (/\bwounds?\b/iu.test(about)) {
                for (const { r, at } of rows) {
                    const m = /(\d*)\s*d\s*(\d+)\s*\+\s*(\d+)/iu.exec([at.rest, ...r.slice(1)].join(" "));
                    if (m !== null && !holds(at.origin, "woundsFormula")) {
                        at.origin.grants["woundsFormula"] = `${m[3]}+${m[1] || "1"}d${m[2]}`;
                    }
                }
            } else if (/\bfate\b/iu.test(about)) {
                const bands = table.headers.map((h) => [...h.matchAll(/(\d+)\s*[-–—]\s*(\d+)/gu)].at(-1));
                for (const { r, at } of rows) {
                    const values = [at.rest, ...r.slice(1)].join(" ").match(/\d+/gu) ?? [];
                    if (
                        values.length !== bands.length ||
                        bands.some((b) => b === undefined) ||
                        holds(at.origin, "fateFormula")
                    ) {
                        continue;
                    }
                    at.origin.grants["fateFormula"] = bands
                        .map((b, k) => `(${b?.[1]}-${b?.[2]}|=${values[k]})`)
                        .join(",");
                }
            }
        }
    }
}

/** Headings back a set-twice heading's clean copy may stand. */
const VARIANT_COPY_REACH = 3;

/** Whether every letter of `short` appears in `long`, in order. */
function inOrder(short: string, long: string): boolean {
    let at = 0;
    for (const c of long) {
        if (c === short[at]) {
            at += 1;
        }
    }
    return short.length > 0 && at === short.length;
}

/** A word whose ending the text layer set twice ("QuintusTus") once. */
function undoubled(name: string): string {
    return name
        .split(/\s+/u)
        .map((w) => {
            for (let k = Math.floor(w.length / 2); k >= 2; k--) {
                const head = w.slice(0, w.length - k);
                if (head.toLowerCase().endsWith(w.slice(-k).toLowerCase())) {
                    return head;
                }
            }
            return w;
        })
        .join(" ");
}

/** A heading's name with each word capitalised where the type set it lower-case, a roman numeral in capitals. */
function properName(name: string): string {
    return name
        .split(/\s+/u)
        .map((w, i) =>
            i > 0 && /^[ivx]+$/iu.test(w)
                ? w.toUpperCase()
                : i > 0 && FUNCTION_WORDS.has(w.toLowerCase())
                  ? w
                  : w.charAt(0).toUpperCase() + w.slice(1),
        )
        .join(" ");
}

/**
 * The headings directly beneath `entries[index]`, read on until its section
 * closes; headings nested deeper are passed over (two columns can set a
 * sub-heading's own heading before its sibling's).
 */
function childrenOf(entries: readonly Entry[], index: number): Entry[] {
    const parent = entries[index]?.heading.text;
    const children: Entry[] = [];
    for (const e of entries.slice(index + 1)) {
        if (parent === undefined || !e.sections.includes(parent)) {
            break;
        }
        if (e.sections.at(-1) === parent) {
            children.push(e);
        }
    }
    return children;
}

/**
 * The headings a grant label lists beneath it. A label with no text of its
 * own and no headings nested under it may be followed, on its page, by its
 * items set as headings of their own ("Name: effect…", broken into a heading
 * line and its prose) at a size that nests them beside it: those up to the
 * next grant label.
 */
function optionsBeneath(entries: readonly Entry[], label: Entry): Entry[] {
    const index = entries.indexOf(label);
    const children = childrenOf(entries, index);
    if (children.length > 0 || label.body.trim() !== "" || label.fields.length > 0) {
        return children;
    }
    const following: Entry[] = [];
    for (const e of entries.slice(index + 1)) {
        if (
            e.heading.pageIndex !== label.heading.pageIndex ||
            labelField(e.heading.text) !== undefined ||
            !/^[^:]{2,60}:\s*\S/u.test(e.heading.text)
        ) {
            break;
        }
        following.push(e);
    }
    return following;
}

/**
 * Read every origin-path rules block among the document's entries (in order).
 * `runningHeads` gives each page's running text, which names the step when no
 * heading does.
 */
export function readOriginPaths(
    entries: readonly Entry[],
    steps: readonly OriginStepDef[],
    runningHeads: ReadonlyMap<number, readonly string[]>,
): OriginPathReading[] {
    const out: OriginPathReading[] = [];
    const listed = listedOrigins(entries, steps);
    const listedAs = (owner: Entry): { name: string; step: OriginStepDef } | undefined =>
        listed.get(letters(headingName(owner.heading.text))) ??
        listed.get(letters(headingName(owner.heading.text)).replace(/s$/u, ""));
    const readAt = (
        owner: Entry,
        i: number,
        minLabels: number,
        fits: (step: OriginStepDef, owner: Entry, fielded: readonly Entry[]) => boolean,
    ): OriginPathReading | undefined => {
        const labels = childrenOf(entries, i);
        const fielded = labels.filter((l) => labelField(l.heading.text) !== undefined);
        const step =
            fielded
                .map((l) => stepNamedIn(l.heading.text, steps, false, false))
                .find((s) => s !== undefined) ??
            stepOfSections(owner.sections, steps) ??
            stepOfSections(runningHeads.get(owner.heading.pageIndex) ?? [], steps) ??
            // A heading a table of the step's origins lists by name.
            listedAs(owner)?.step ??
            // A rules block with an experience cost is the step bought with experience.
            (fielded.some((l) => labelField(l.heading.text) === "xpCost")
                ? steps.find((s) => s.boughtWithXp === true)
                : undefined);
        // Prose rules and prerequisites alone describe a step in general; a
        // rules block grants something, and its labels must read as grants.
        const grantLabels = fielded.some((l) => !PROSE_FIELDS.has(labelField(l.heading.text) ?? "changes"));
        // A price or prerequisite met twice ("Cost", "Prerequisites", "Cost",
        // …) lists many things — a table of advances — not one origin's grants.
        const priced = fielded
            .map((l) => labelField(l.heading.text))
            .filter((k) => k !== undefined && PRICE_FIELDS.has(k));
        const listing = new Set(priced).size < priced.length;
        if (
            step === undefined ||
            fielded.length < minLabels ||
            !grantLabels ||
            listing ||
            !fits(step, owner, fielded)
        ) {
            return undefined;
        }
        // A step bought with experience may hold only its price and requirement.
        const read = grantsOf(fielded, (label) => optionsBeneath(entries, label));
        if (!grantsAnything(read) && read.xpCost === undefined && read.requirements === undefined) {
            return undefined;
        }
        // The origin is named by the heading this rules block extends ("Hive
        // World" for "Hive World Rules"), whose prose introduces it — or, when
        // the rules heading broke across lines, by the bodiless heading line
        // directly above it.
        const before = entries
            .slice(0, i)
            .filter((e) => e.heading.pageIndex >= owner.heading.pageIndex - NAMING_HEADING_REACH);
        const prior = before.at(-1);
        const firstLine =
            prior !== undefined && prior.body.length === 0 && prior.fields.length === 0 ? prior : undefined;
        const extended = [...before]
            .reverse()
            .map((e) => ({ e, words: wordPrefix(headingName(e.heading.text), owner.heading.text) }))
            .find(({ words }) => words !== null);
        const head = extended?.e ?? firstLine ?? owner;
        const intro = [...before, head]
            .reverse()
            .find((e) => e.heading.text === head.heading.text && e.body.length > 0);
        const name =
            extended?.words ??
            listedAs(head)?.name ??
            cleanlySpelt(headingName(head.heading.text), head.heading.text, entries);
        // A heading of grant labels alone ("Skill and Talent Advances") explains them; it names no origin.
        if (labelWordsOnly(name)) {
            return undefined;
        }
        return {
            // The rules heading's own words spell the name most cleanly.
            name,
            step,
            pageIndex: (intro ?? head).heading.pageIndex,
            description: intro?.body ?? "",
            ...read,
        };
    };
    const read = new Map<number, OriginPathReading>();
    // What each step's origins look like: their heading's setting and their labels.
    const shapes = new Map<string, Set<string>>();
    const shapeKey = (step: OriginStepDef, owner: Entry): string => `${step.key}|${owner.heading.style}`;
    entries.forEach((owner, i) => {
        const reading = readAt(owner, i, MIN_GRANT_LABELS, () => true);
        if (reading === undefined) {
            return;
        }
        read.set(i, reading);
        const key = shapeKey(reading.step, owner);
        const labels = shapes.get(key) ?? new Set<string>();
        for (const l of childrenOf(entries, i)) {
            labels.add(letters(l.heading.text));
        }
        shapes.set(key, labels);
    });
    // An origin may print fewer of its step's labels than the rest (one with no
    // skills to give): set as they are, with labels they all use, it is one too.
    entries.forEach((owner, i) => {
        if (read.has(i)) {
            return;
        }
        const reading = readAt(owner, i, 1, (step, o, fielded) => {
            const labels = shapes.get(shapeKey(step, o));
            return labels !== undefined && fielded.every((l) => labels.has(letters(l.heading.text)));
        });
        if (reading !== undefined) {
            read.set(i, reading);
        }
    });
    // A listed origin whose own heading went unread (a display face) is read
    // from the headings that carry its name ("<Name> Skills", "<Name> Traits")
    // and the bare labels among them ("Starting Wounds"), up to the next
    // listed origin's.
    const readNames = new Set([...read.values()].map((r) => letters(r.name)));
    const startsWith = (name: string, heading: string): boolean =>
        letters(heading).startsWith(letters(name)) && letters(heading) !== letters(name);
    // A listed origin read twice (its heading set twice over) is one origin.
    const firstOf = new Map<string, number>();
    for (const [i, r] of [...read.entries()].sort(([a], [b]) => a - b)) {
        const key = `${r.step.key}:${letters(r.name)}`;
        if (listed.has(letters(r.name)) && firstOf.has(key)) {
            read.delete(i);
        } else {
            firstOf.set(key, i);
        }
    }
    for (const { name, step } of listed.values()) {
        const already = firstOf.get(`${step.key}:${letters(name)}`);
        const first = entries.findIndex((e) => startsWith(name, e.heading.text));
        if (first < 0) {
            continue;
        }
        // Its labels are set alike: those that carry its name, and bare ones
        // ("Starting Wounds") in the same style (not a rule that happens to hold a label word).
        const named = entries
            .slice(first)
            .find((e) => startsWith(name, e.heading.text) && labelField(e.heading.text) !== undefined);
        const labels: Entry[] = [];
        for (const e of entries.slice(first)) {
            const other = [...listed.values()].some(
                (l) =>
                    letters(l.name) !== letters(name) && letters(e.heading.text).startsWith(letters(l.name)),
            );
            if (other || e.heading.pageIndex > (entries[first]?.heading.pageIndex ?? 0) + LISTED_PAGE_REACH) {
                break;
            }
            if (
                labelField(e.heading.text) !== undefined &&
                (startsWith(name, e.heading.text) || e.heading.style === named?.heading.style)
            ) {
                labels.push(e);
            }
        }
        if (
            labels.filter((l) => !PROSE_FIELDS.has(labelField(l.heading.text) ?? "changes")).length <
            MIN_GRANT_LABELS
        ) {
            continue;
        }
        const reading = grantsOf(labels, (label) => optionsBeneath(entries, label));
        if (!grantsAnything(reading)) {
            continue;
        }
        const held = already === undefined ? undefined : read.get(already);
        if (held !== undefined && already !== undefined) {
            // Read already from its heading: its labels fill what that reading left empty.
            const grants: JsonObject = { ...held.grants };
            for (const [field, value] of Object.entries(reading.grants)) {
                const own = grants[field];
                if (own === undefined || own === "" || (Array.isArray(own) && own.length === 0)) {
                    grants[field] = value;
                }
            }
            read.set(already, { ...held, grants });
            continue;
        }
        read.set(first, {
            name,
            step,
            pageIndex: entries[first]?.heading.pageIndex ?? 0,
            description: entries[first]?.body ?? "",
            ...reading,
        });
        readNames.add(letters(name));
    }
    out.push(...[...read.entries()].sort(([a], [b]) => a - b).map(([, r]) => r));
    return out;
}

/** Fewest rank tables a name must head for it to be a career of its own. */
const MIN_RANK_TABLES = 2;

/** A rank table's heading: "Rank <n> <Career> Advances". */
const RANK_TABLE_HEADING = /^\s*rank\s*\d+\s+(.+?)\s+advances?\s*$/iu;

/**
 * Careers no rules block introduces, which their rank tables name ("Rank 9
 * <Career> Advances", "Rank 10 <Career> Advances", …): each is read from the
 * nearest heading of its name before the first of them, whose prose is its
 * introduction. Their tables are attached as any career's are.
 */
export function readRankedCareers(
    entries: readonly Entry[],
    tables: readonly { heading: string; pageIndex: number }[],
    step: OriginStepDef,
): OriginPathReading[] {
    const named = new Map<string, { pageIndex: number; count: number }>();
    for (const table of tables) {
        const name = RANK_TABLE_HEADING.exec(table.heading)?.[1]?.replace(/\s+/gu, " ").trim();
        if (name === undefined || !/\p{L}/u.test(name)) {
            continue;
        }
        const key = letters(name);
        const held = named.get(key);
        if (held === undefined) {
            named.set(key, { pageIndex: table.pageIndex, count: 1 });
        } else {
            held.count += 1;
            held.pageIndex = Math.min(held.pageIndex, table.pageIndex);
        }
    }
    const out: OriginPathReading[] = [];
    for (const [key, { pageIndex, count }] of named) {
        if (count < MIN_RANK_TABLES) {
            continue;
        }
        const heading = entries
            .filter((e) => letters(e.heading.text) === key && e.heading.pageIndex <= pageIndex)
            .at(-1);
        if (heading === undefined) {
            continue;
        }
        const printed = heading.heading.text.replace(/\s+/gu, " ").trim();
        // Its starting skills, talents and gear: label fields under it before its tables.
        const under: Entry[] = [];
        for (const e of entries.slice(entries.indexOf(heading) + 1)) {
            if (e.heading.style === heading.heading.style || e.heading.pageIndex > pageIndex) {
                break;
            }
            under.push(e);
        }
        const read = grantsOf(under.flatMap(fieldEntries), () => []);
        withHeadedTraits(read.grants, under);
        out.push({
            name: properName(
                caseLost(printed) || printed === printed.toUpperCase() ? printed.toLowerCase() : printed,
            ),
            step,
            pageIndex: heading.heading.pageIndex,
            description: heading.body,
            ...read,
        });
    }
    return out;
}

/** A heading over an origin's traits ("… Traits"): the schema's own word. */
const TRAITS_HEADING = /\btraits?\s*$/iu;

/**
 * Traits an origin sets as headings under a heading naming them: each one
 * before a "choose one" heading is granted, as a rule of its own; those
 * after it are the options of one choice, labelled by the heading naming
 * them, singular ("… Trait").
 */
function withHeadedTraits(grants: JsonObject, under: readonly Entry[]): void {
    const at = under.findIndex((e) => TRAITS_HEADING.test(e.heading.text.trim()));
    const head = under[at];
    if (head === undefined) {
        return;
    }
    // They run to the next heading of the section's level (the largest before
    // them, or the naming heading's own) or to a table of advances.
    const level = Math.max(head.heading.size, ...under.slice(0, at).map((e) => e.heading.size));
    const items: Entry[] = [];
    for (const e of under.slice(at + 1)) {
        if (e.heading.size >= level || /\badvances\s*$/iu.test(e.heading.text)) {
            break;
        }
        // A table's header line read as a heading ("Advance Cost") is none of them.
        if (!/\b(?:advance|cost|prerequisites?|characteristic)\b/iu.test(e.heading.text)) {
            items.push(e);
        }
    }
    const choose = items.findIndex((e) => CHOOSE_ONE.test(e.heading.text));
    const name = (e: Entry): string => capitalizeWords(headingName(e.heading.text).toLowerCase());
    const granted = (choose < 0 ? items : items.slice(0, choose)).filter((e) => e.body.trim().length > 0);
    const options = choose < 0 ? [] : items.slice(choose + 1).filter((e) => e.body.trim().length > 0);
    if (granted.length > 0) {
        grants["specialAbilities"] = [
            ...(Array.isArray(grants["specialAbilities"]) ? grants["specialAbilities"] : []),
            ...granted.map((e) => ({ name: name(e), description: e.body.trim() })),
        ];
    }
    if (options.length > 0) {
        const label = capitalizeWords(head.heading.text.trim().toLowerCase().replace(/s\s*$/u, ""));
        grants["choices"] = [
            ...(Array.isArray(grants["choices"]) ? grants["choices"] : []),
            {
                type: "talent",
                label,
                count: 1,
                options: options.map((e) => ({ name: name(e), label: name(e), value: name(e) })),
            },
        ];
    }
}

/** Times a heading over grant fields must recur to be a label (every origin's "Effects"), not a name. */
const MIN_LABEL_REPEATS = 3;

/** Entries back from an origin a section's prose naming its step may stand. */
const STEP_PROSE_REACH = 12;

/** A sentence's opening words before what it grants: "You gain", "You begin play with the", "The character gains the benefit of the". */
const GRANT_OPENING =
    /^(?:(?:you|the\s+character)\s+)?(?:gain|begin|start)s?(?:\s+(?:the\s+game|play))?(?:\s+with)?(?:\s+the)?(?:\s+benefit\s+of(?:\s+the)?)?\s+/iu;
/** A sentence's closing words after what it grants: "at the start of the game", "talents". */
const GRANT_CLOSING =
    /(?:\s+(?:as\s+starting\s+)?(?:skills?|talents?|traits?))?(?:\s+at\s+the\s+start\s+of\s+(?:the\s+game|play))?\s*\.?\s*$/iu;

/** What a grant sentence grants, without the words around it. */
function grantSentence(text: string): string {
    const grants = text
        .trim()
        .replace(GRANT_OPENING, "")
        .replace(GRANT_CLOSING, "")
        // A skill's characteristic in brackets ("Scrutiny (Per)") names no part of it.
        .replace(CHARACTERISTIC_TAG, "")
        .trim();
    // Its last two grants joined by "and" are two grants.
    let depth = 0;
    let out = "";
    for (let i = 0; i < grants.length; i++) {
        const ch = grants.charAt(i);
        depth += ch === "(" ? 1 : ch === ")" ? -1 : 0;
        if (depth === 0 && /^\s+and\s+/iu.test(grants.slice(i))) {
            const m = /^\s+and\s+/iu.exec(grants.slice(i));
            // After a comma ("A, B, and C") the "and" only closes the list.
            out += /,\s*$/u.test(out) ? " " : ", ";
            i += (m?.[0].length ?? 1) - 1;
            continue;
        }
        out += ch;
    }
    return out;
}

/**
 * A grant list set in prose: the sentence that opens on what it grants ("You
 * begin play with A, B, and C."), as its list alone. Prose with no such
 * sentence is read as it stands.
 */
function grantList(value: string): string {
    // A reference to another page ("(see page 50)") is no part of a grant.
    const text = value.replace(PAGE_REFERENCE, "");
    const sentence = text.split(/(?<=[.!?])\s+/u).find((s) => GRANT_OPENING.test(s.trim()));
    // Each item may close on its kind ("the A Talent", "B as an Advanced Skill").
    return (
        sentence === undefined
            ? // A bare list's last two items joined by "and" after a bracket ("A (Int) and B (Int)").
              text.replace(/(?<=\))\s+and\s+(?=\p{Lu})/gu, ", ")
            : grantSentence(sentence)
    ).replace(GRANT_KIND, "");
}

/** A bracketed reference to another page: "(see page 50)", "(see pages 12–13)". */
const PAGE_REFERENCE = /\s*\(see\s+pages?\s+[\d\s,–-]+\)/giu;

/**
 * An item's closing words naming its kind: " Talent", " as an Advanced Skill"
 * (" as an Advanced" once the sentence's closing kind is gone).
 */
const GRANT_KIND =
    /\s+(?:as\s+(?:an?\s+)?\p{L}+(?:\s+(?:skill|talent|trait)s?)?|(?:skill|talent|trait)s?)(?=\s*(?:,|\.?\s*$))/giu;

/** A characteristic's abbreviation in brackets after a skill. */
const CHARACTERISTIC_TAG = /\s*\((?:WS|BS|S|Str|T|Ag|Int|Per|WP|Fel)\)/gu;

/** Headings over grant fields that recur through the document: labels each origin repeats. */
export function repeatedGrantLabels(entries: readonly Entry[]): Set<string> {
    const counts = new Map<string, number>();
    for (const e of entries) {
        if (e.fields.length > 0) {
            const key = letters(e.heading.text);
            counts.set(key, (counts.get(key) ?? 0) + 1);
        }
    }
    return new Set([...counts].filter(([, n]) => n >= MIN_LABEL_REPEATS).map(([k]) => k));
}

/**
 * Origins each set as a heading with prose, whose grants follow under a
 * label every origin repeats ("Effects"): the label's fields are the grants
 * of the nearest heading before it that is not the label, which names the
 * origin, with its price and the steps it requires ("Home World: …"). The
 * step is the one the nearest section prose before it names ("All of the
 * following <step> packages …").
 */
export function readLabelGrantedOrigins(
    entries: readonly Entry[],
    steps: readonly OriginStepDef[],
): OriginPathReading[] {
    const labels = repeatedGrantLabels(entries);
    const out: (Omit<OriginPathReading, "step"> & {
        step: OriginStepDef | undefined;
        open: OriginStepDef[];
    })[] = [];
    entries.forEach((entry, i) => {
        if (entry.fields.length === 0 || !labels.has(letters(entry.heading.text))) {
            return;
        }
        const ownerAt = entries
            .slice(0, i)
            .map((e, j) => ({ e, j }))
            .reverse()
            .find(({ e }) => !labels.has(letters(e.heading.text)))?.j;
        const owner = ownerAt === undefined ? undefined : entries[ownerAt];
        if (
            owner === undefined ||
            ownerAt === undefined ||
            entry.heading.pageIndex - owner.heading.pageIndex > GRANT_PAGE_REACH ||
            stepNamedIn(owner.heading.text, steps, true, false) !== undefined
        ) {
            return;
        }
        // An origin is of no step it requires ("Career: Guardsman only").
        const requires = new Set(
            owner.fields
                .map(([label]) => stepNamedIn(label, steps, false, true)?.key)
                .filter((k) => k !== undefined),
        );
        const open = steps.filter((s) => !requires.has(s.key));
        // Only a section's own heading or prose, not the origin's or a sibling's.
        const step = entries
            .slice(Math.max(0, ownerAt - STEP_PROSE_REACH), ownerAt)
            .filter((e) => e.heading.style !== owner.heading.style && !labels.has(letters(e.heading.text)))
            .reverse()
            .map(
                (e) =>
                    stepNamedIn(e.body, open, true, false) ?? stepNamedIn(e.heading.text, open, true, false),
            )
            .find((s) => s !== undefined);
        // An origin of such a list prints its price.
        if (!owner.fields.some(([label]) => labelField(label) === "xpCost")) {
            return;
        }
        const required = owner.fields.filter(
            ([label]) => stepNamedIn(label, steps, false, true) !== undefined,
        );
        const requiredLabels = new Set(required.map(([label]) => label));
        // Each grant set in a sentence ("You gain A and B at the start of the game.").
        const granting = [owner, entry]
            .flatMap(fieldEntries)
            .filter((e) => !requiredLabels.has(e.heading.text))
            .map((e) => ({ ...e, body: grantSentence(e.body) }));
        const read = grantsOf(granting, () => []);
        const changes = entry.fields.map(([, value]) => value).join(PARAGRAPH_BREAK);
        read.modifiers = {
            ...read.modifiers,
            ...signedCharacteristicChanges(changes),
            ...characteristicChanges(changes),
        };
        if (!grantsAnything(read)) {
            return;
        }
        const printed = headingName(owner.heading.text).replace(/\s+/gu, " ").trim();
        out.push({
            name:
                caseLost(printed) || printed === printed.toUpperCase()
                    ? properName(printed.toLowerCase())
                    : printed,
            step,
            open,
            pageIndex: owner.heading.pageIndex,
            description: owner.body,
            ...read,
            ...(required.length === 0
                ? {}
                : { requirements: required.map(([label, value]) => `${label}: ${value}`).join(" ") }),
        });
    });
    // One whose section's prose is not among the entries is of its nearest
    // sibling's step (among those it does not require).
    return out.flatMap(({ step, open, ...o }, i): OriginPathReading[] => {
        const sibling = [...out.slice(0, i).reverse(), ...out.slice(i + 1)]
            .map((s) => s.step)
            .find((s): s is OriginStepDef => s !== undefined && open.includes(s));
        const chosen = step ?? sibling;
        return chosen === undefined ? [] : [{ ...o, step: chosen }];
    });
}
