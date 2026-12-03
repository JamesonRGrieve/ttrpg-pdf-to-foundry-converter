// SPDX-License-Identifier: AGPL-3.0-or-later
import type { Entity, JsonObject } from "../types/entity.ts";
import { parseQualities } from "./notation.ts";

/**
 * What a weapon modification's printed effect does to the weapon it is
 * fitted to, in the schema's `modifiers` and quality sets: flat amounts
 * added to its damage, penetration, range and weight; factors its weight,
 * clip and range are multiplied by ("halves its clip size and range");
 * to-hit bonuses that apply only to some attacks (a single shot, a burst,
 * a Half or Full Aim); and the qualities it gains and loses.
 */
export interface ModificationEffect {
    damage: number;
    penetration: number;
    range: number;
    weight: number;
    multipliers: Partial<Record<"weight" | "clip" | "range", number>>;
    toHitWhen: { trigger: "singleShot" | "burst" | "halfAim" | "fullAim"; value: number }[];
    added: string[];
    removed: string[];
}

/** A clause that holds only on a condition the weapon's profile cannot carry. */
const CONDITIONAL = /\b(?:if|unless|instead|when|whenever|while|against|forcibly)\b/iu;
/** A condition that changes nothing: losing a quality the weapon may not have. */
const NO_OP_CONDITION = /\s*\(?\bif\s+it\s+(?:had|has|possesses)\s+(?:it|that\s+quality|one)\)?/giu;

/** The weapon statistics a factor may name, by the word the page uses. */
const FACTOR_FIELDS: readonly [RegExp, "weight" | "clip" | "range"][] = [
    [/\bweight\b/iu, "weight"],
    [/\bclip(?:\s+size)?\b|\bmagazine\b/iu, "clip"],
    [/\brange\b/iu, "range"],
];

const COUNT_WORDS: Readonly<Record<string, number>> = { two: 2, three: 3, four: 4, five: 5, ten: 10 };

/** The factor a clause multiplies the statistics it names by, or null. */
function factorOf(clause: string): number | null {
    const grows = /\bincreas/iu.test(clause);
    const percent = /\bby\s+(\d+)\s*(?:percent|%)/iu.exec(clause);
    if (percent !== null) {
        const p = Number(percent[1]) / 100;
        return grows ? 1 + p : /\b(?:reduc|decreas|lower)/iu.test(clause) ? 1 - p : null;
    }
    if (/\bby\s+one[\s-]quarter\b/iu.test(clause)) {
        return grows ? 1.25 : 0.75;
    }
    if (/\bto\s+one[\s-]quarter\b/iu.test(clause)) {
        return 0.25;
    }
    const times = /\b(\d+|two|three|four|five|ten)\s+times\b/iu.exec(clause);
    if (times !== null) {
        return COUNT_WORDS[(times[1] ?? "").toLowerCase()] ?? Number(times[1]);
    }
    // "Halves", "is halved": half. "By half", "half its": half again where it grows.
    if (/\bhalve[sd]?\b/iu.test(clause)) {
        return 0.5;
    }
    if (/\bby\s+half\b|\bhalf\s+its\b/iu.test(clause)) {
        return grows ? 1.5 : 0.5;
    }
    return null;
}

/** Clause breaks inside a sentence: each part names one change. */
const CLAUSE_BREAK =
    /\s*[,;]\s*|\s+(?:but\s+(?:also\s+)?|as\s+well\s+as\s+|and\s+(?=(?:also\s+)?(?:increases?|reduces?|decreases?|halves?|adds?|gains?|loses?|has)\b))/iu;

const DELTA_UP =
    /\b(?:increas\w*|adds?|gains?)\b[^.]*?\b(damage|penetration)(?:\s+and\s+(penetration|damage))?\b[^.]*?\bby\s+\+?(\d+)\b/iu;
const DELTA_DOWN = /\b(?:reduc\w*|decreas\w*)\b[^.]*?\b(damage|penetration)\b[^.]*?\bby\s+[-–−]?(\d+)\b/iu;
const ADD_TO =
    /\badds?\s+(?:a\s+)?\+?(\d+)\s+(?:bonus\s+)?to\s+(?:the\s+weapon['’]s\s+|their\s+|its\s+)?(damage|penetration)\b/iu;
const STAT_INCREASED = /\b(damage|penetration)\s+(?:is\s+)?increased\s+by\s+(\d+)\b/iu;
const GAINS_BONUS = /\bgains?\s+\+(\d+)\s+(damage|penetration)\b/iu;
const WEIGHT_ADDED =
    /\badd(?:s|ing)?\s+([\d.]+)\s*kg\s+to\s+(?:the\s+|its\s+)?(?:weapon['’]s\s+)?weight|\bweight:\s*\+\s*([\d.]+)\s*kg/iu;
const RANGE_ADDED = /\b(?:gains?|adds?)\s+\+?(\d+)\s*(?:m|metres?|meters?)\s+(?:to\s+its\s+)?range\b/iu;

/** A to-hit bonus to the weapon's tests, and the attacks it applies to. */
const TO_HIT = /\+(\d+)\s+bonus\s+to\s+(?:any\s+)?(?:ballistic\s+skill|weapon\s+skill)\s+tests?\b([^.]*)/iu;
const AIM_BONUS = /\+(\d+)\s+bonus\s+(?:on|for)\s+a\s+(half|full)\s+action/giu;

/** Qualities a clause gives or takes: "gains the X Quality", "loses the X quality", "no longer counts as X". */
const GAINS_QUALITY = /\bgains?\s+the\s+([^.,;]+?)\s+(?:special\s+)?qualit(?:y|ies)\b/iu;
const LOSES_QUALITY =
    /\b(?:loses?|lose)\s+(?:the|its)\s+([^.,;]+?)\s+(?:special\s+)?qualit(?:y|ies)\b|\bno\s+longer\s+counts?\s+as\s+(\p{Lu}[\p{L}-]*)/iu;

/** A quality's identifier at any rating: what a removal names ("primitive" for "Primitive (7)"). */
function baseQuality(id: string): string {
    return id.replace(/-(?:\d+|x)$/iu, "");
}

export function modificationEffect(text: string): ModificationEffect {
    const out: ModificationEffect = {
        damage: 0,
        penetration: 0,
        range: 0,
        weight: 0,
        multipliers: {},
        toHitWhen: [],
        added: [],
        removed: [],
    };
    const flat = text
        .replace(/<[^>]*>/gu, " ")
        .replace(/\s+/gu, " ")
        .trim();
    for (const sentence of flat.split(/(?<=[.!?])\s+/u)) {
        // A to-hit bonus names its own condition ("when firing a single shot").
        const toHit = TO_HIT.exec(sentence);
        if (toHit !== null) {
            const value = Number(toHit[1]);
            const when = toHit[2] ?? "";
            if (/\bsingle\s+shot\b/iu.test(when)) {
                out.toHitWhen.push({ trigger: "singleShot", value });
            } else if (/\bsemi[\s-]?auto\b|\bfull[\s-]?auto\b|\bburst\b/iu.test(when)) {
                out.toHitWhen.push({ trigger: "burst", value });
            }
        }
        if (/\baim\b/iu.test(sentence)) {
            for (const m of sentence.matchAll(AIM_BONUS)) {
                out.toHitWhen.push({
                    trigger: m[2]?.toLowerCase() === "half" ? "halfAim" : "fullAim",
                    value: Number(m[1]),
                });
            }
        }
        const plain = sentence.replace(NO_OP_CONDITION, "");
        if (CONDITIONAL.test(plain)) {
            continue;
        }
        for (const clause of plain.split(CLAUSE_BREAK)) {
            const factor = factorOf(clause);
            if (factor !== null) {
                for (const [word, field] of FACTOR_FIELDS) {
                    if (word.test(clause)) {
                        out.multipliers[field] = factor;
                    }
                }
            }
            const up = DELTA_UP.exec(clause) ?? null;
            const down = up === null ? DELTA_DOWN.exec(clause) : null;
            const addTo = ADD_TO.exec(clause);
            const increased = STAT_INCREASED.exec(clause);
            const gains = GAINS_BONUS.exec(clause);
            if (up !== null) {
                for (const stat of [up[1], up[2]]) {
                    if (stat !== undefined) {
                        out[stat.toLowerCase() as "damage" | "penetration"] += Number(up[3]);
                    }
                }
            } else if (down !== null) {
                out[(down[1] ?? "").toLowerCase() as "damage" | "penetration"] -= Number(down[2]);
            } else if (addTo !== null) {
                out[(addTo[2] ?? "").toLowerCase() as "damage" | "penetration"] += Number(addTo[1]);
            } else if (increased !== null) {
                out[(increased[1] ?? "").toLowerCase() as "damage" | "penetration"] += Number(increased[2]);
            } else if (gains !== null) {
                out[(gains[2] ?? "").toLowerCase() as "damage" | "penetration"] += Number(gains[1]);
            }
            const weight = WEIGHT_ADDED.exec(clause);
            if (weight !== null) {
                out.weight += Number(weight[1] ?? weight[2]);
            }
            const range = RANGE_ADDED.exec(clause);
            if (range !== null) {
                out.range += Number(range[1]);
            }
            const gained = GAINS_QUALITY.exec(clause);
            if (gained !== null) {
                out.added.push(...parseQualities(gained[1] ?? ""));
            }
            const lost = LOSES_QUALITY.exec(clause);
            if (lost !== null) {
                out.removed.push(...parseQualities(lost[1] ?? lost[2] ?? "").map(baseQuality));
            }
        }
    }
    return out;
}

const isObject = (v: unknown): v is JsonObject => typeof v === "object" && v !== null && !Array.isArray(v);

/** The text of a field held per line (`{dh2: "<p>…</p>"}`) or as a description (`{value}`). */
function textOf(v: unknown): string {
    if (typeof v === "string") {
        return v;
    }
    if (isObject(v)) {
        return typeof v["value"] === "string" ? v["value"] : Object.values(v).map(textOf).join(" ");
    }
    return "";
}

/** Whether a modifiers block already holds anything other than its neutral values. */
function holdsAnything(modifiers: unknown): boolean {
    if (!isObject(modifiers)) {
        return false;
    }
    return Object.entries(modifiers).some(([key, v]) =>
        Array.isArray(v)
            ? v.length > 0
            : typeof v === "number"
              ? v !== (key.endsWith("Multiplier") ? 1 : 0)
              : isObject(v) && holdsAnything(v),
    );
}

/**
 * Give each weapon modification what its printed effect (its effect
 * field, else its description) does to the weapon, where no reading set
 * its modifiers or qualities.
 */
export function applyModificationEffects(entities: readonly Entity[]): void {
    for (const e of entities) {
        const system = e.fields["system"];
        if (
            e.fields["type"] !== "weaponModification" ||
            !isObject(system) ||
            holdsAnything(system["modifiers"])
        ) {
            continue;
        }
        const effect = modificationEffect(textOf(system["effect"]) || textOf(system["description"]));
        const modifiers: JsonObject = {};
        for (const key of ["damage", "penetration", "range", "weight"] as const) {
            if (effect[key] !== 0) {
                modifiers[key] = effect[key];
            }
        }
        for (const [field, factor] of Object.entries(effect.multipliers)) {
            modifiers[`${field}Multiplier`] = factor;
        }
        if (effect.toHitWhen.length > 0) {
            modifiers["toHitWhen"] = effect.toHitWhen;
        }
        if (Object.keys(modifiers).length > 0) {
            system["modifiers"] = modifiers;
        }
        const blank = (v: unknown): boolean => v === undefined || (Array.isArray(v) && v.length === 0);
        if (effect.added.length > 0 && blank(system["addedQualities"])) {
            system["addedQualities"] = [...new Set(effect.added)];
        }
        if (effect.removed.length > 0 && blank(system["removedQualities"])) {
            system["removedQualities"] = [...new Set(effect.removed)];
        }
    }
}
