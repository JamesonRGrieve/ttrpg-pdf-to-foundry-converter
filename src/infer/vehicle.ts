// SPDX-License-Identifier: AGPL-3.0-or-later
import type { JsonObject } from "../types/entity.ts";
import { labelPairs, labelPanel } from "./label-panel.ts";
import { parseAvailability } from "./notation.ts";

/**
 * A vehicle profile — a panel of capitalised `LABEL: value` cells naming the
 * schema's conventional-craft fields (armour facings, speeds, integrity, …) —
 * → a land craft's `system` fields in the system's authoring shape. Labels and
 * enums are the schema's own vocabulary; unreadable values are reported,
 * never defaulted.
 */

/**
 * The conventional-craft profile labels — the schema's field names as printed
 * — each with its colon; a value runs to the next label. Capitalised values
 * ("ENORMOUS") must not read as part of the label after them.
 */
const PANEL_LABELS = [
    "type",
    "front",
    "side",
    "rear",
    "cruising speed",
    "tactical speed",
    "manoeuvrability",
    "size",
    "avl",
    "availability",
    "carrying capacity",
    "integrity",
    "threat",
    "crew",
    "vehicle traits",
] as const;
// A label may drop its colon when a number follows it directly ("REAR 16").
const PANEL = labelPanel(PANEL_LABELS, true);

/** The size scale of the system's vehicle-size configuration, smallest first (1–10). */
const SIZE_SCALE = [
    "miniscule",
    "puny",
    "scrawny",
    "average",
    "hulking",
    "enormous",
    "massive",
    "immense",
    "monumental",
    "titanic",
] as const;

/**
 * A printed vehicle type as the schema's `type`, `vehicleClass` and
 * locomotion: the type words the schema itself names ("Walker", "Skimmer",
 * "Flyer", "Tank", "Bike"), a ground vehicle, and a spacecraft (an aircraft
 * of the space class, its printed type also carried as a vehicle trait).
 */
const PRINTED_TYPES: readonly {
    pattern: RegExp;
    type: string;
    vehicleClass: string;
    locomotion?: string;
    flies?: true;
    /** A craft the schema's aircraft model holds though it does not fly. */
    aircraft?: true;
    /** A printed type the schema also holds as a vehicle trait. */
    trait?: string;
}[] = [
    { pattern: /^\s*walker\b/iu, type: "walker", vehicleClass: "walker", locomotion: "walker" },
    // The schema's aircraft model holds flyers and skimmers alike.
    {
        pattern: /^\s*skimmer\b/iu,
        type: "skimmer",
        vehicleClass: "air",
        locomotion: "skimmer",
        aircraft: true,
    },
    { pattern: /^\s*flyer\b/iu, type: "flyer", vehicleClass: "air", locomotion: "flyer", flies: true },
    {
        pattern: /^\s*space\s*craft\b/iu,
        type: "flyer",
        vehicleClass: "space",
        locomotion: "flyer",
        flies: true,
        trait: "Spacecraft",
    },
    { pattern: /^\s*tank\b/iu, type: "tank", vehicleClass: "ground" },
    { pattern: /^\s*bike\b/iu, type: "bike", vehicleClass: "ground" },
    { pattern: /^\s*ground\s+vehicle\b/iu, type: "vehicle", vehicleClass: "ground" },
];

/** The schema's type words, to mend a printed one whose letters a typo swapped. */
const TYPE_WORDS: readonly string[] = ["walker", "skimmer", "flyer", "spacecraft", "tank", "bike"];
/** Shortest type word a swapped pair of letters is mended in: a short word swapped is another word. */
const MIN_MENDED_LENGTH = 6;

/**
 * A printed type whose first word is a type word with two neighbouring
 * letters swapped ("Sapcecraft"), with that word mended; otherwise as printed.
 */
export function untransposed(text: string): string {
    const word = /^\s*(\p{L}+)/u.exec(text)?.[1];
    if (word === undefined || word.length < MIN_MENDED_LENGTH) {
        return text;
    }
    const lower = word.toLowerCase();
    const mended = TYPE_WORDS.find(
        (t) =>
            t.length === lower.length &&
            [...t].some(
                (_, i) =>
                    i + 1 < t.length &&
                    t[i] !== t[i + 1] &&
                    t === `${lower.slice(0, i)}${lower[i + 1]}${lower[i]}${lower.slice(i + 2)}`,
            ),
    );
    return mended === undefined ? text : text.replace(word, mended);
}

/** Alternative spellings of size-scale names. */
const SIZE_SPELLINGS: Readonly<Record<string, string>> = { minuscule: "miniscule" };

/** The schema's locomotion choices a vehicle trait can name. */
const LOCOMOTION_TRAITS = [
    "immobile",
    "wheeled",
    "tracked",
    "walker",
    "hover",
    "flyer",
    "skimmer",
    "vtol",
    "hull",
    "submersible",
    "hydrofoil",
] as const;

/** Whether a label is one of the vehicle profile's fields, however it is cased or spaced ("CruisingSPEED"). */
export function isVehicleLabel(label: string): boolean {
    const squashed = label.toLowerCase().replace(/[^a-z]/gu, "");
    return PANEL_LABELS.some((l) => l.replace(/ /gu, "") === squashed);
}

/** Labels whose presence together marks a vehicle profile. */
const PROFILE_LABELS = ["integrity", "front", "side", "rear"] as const;

/**
 * `LABEL: value` pairs of a vehicle panel, keyed by lower-cased label (first
 * occurrence wins). A value runs to the next label on its line.
 */
export function panelPairs(text: string): Map<string, string> {
    const spaced = text.replace(STRAY_VALUE, "$1 $2\n").replace(FACING_RUN_ON, "$1 ");
    const pairs = labelPairs(spaced, PANEL);
    // One armour value for every facing ("Armour: All 30") is each facing's.
    const all = ALL_FACINGS.exec(spaced)?.[1];
    if (all !== undefined) {
        for (const facing of ["front", "side", "rear"]) {
            if (!pairs.has(facing)) {
                pairs.set(facing, all);
            }
        }
    }
    return pairs;
}

/** A facing run straight into its value by the text layer ("Rear30"). */
const FACING_RUN_ON = /(?<!\p{L})(front|side|rear|all)(?=\d)/giu;
/** An armour line giving one value to all facings. */
const ALL_FACINGS = /\barmou?r\s*:\s*all\s+(\d+)/iu;

/**
 * A line ending on a word whose number opens the next line, before that
 * line's label ("Rear" / "30 Capacity: …"): the text layer set the value in
 * the label's run. It closes the line above.
 */
const STRAY_VALUE = /(\p{L})\n(\d+)\s+(?=\p{L}[\p{L} ]*:)/gu;

/** Whether labelled text is a vehicle profile: armour facings and structural integrity. */
export function isVehicleProfile(pairs: ReadonlyMap<string, string>): boolean {
    return PROFILE_LABELS.every((l) => pairs.has(l));
}

/** Split a list at commas outside parentheses. */
function splitList(text: string): string[] {
    return text
        .split(/,(?![^(]*\))/u)
        .map((s) => s.trim())
        .filter((s) => s.length > 0);
}

const capitalize = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

/** The schema's craft classes this parser emits: land craft, and aircraft (the Flyer vehicle trait). */
export type CraftKind = "terracraft" | "aircraft";

export interface ParsedVehicle {
    kind: CraftKind;
    system: JsonObject;
    unparsed: string[];
}

export function parseVehicle(pairs: ReadonlyMap<string, string>): ParsedVehicle {
    const system: JsonObject = {};
    const unparsed: string[] = [];
    const int = (label: string): number | null => {
        const text = pairs.get(label);
        if (text === undefined) {
            return null;
        }
        // "None" counts nothing: zero.
        if (/^\s*none\.?\s*$/iu.test(text)) {
            return 0;
        }
        const m = /^([+-]?\d+)/u.exec(text.replace(/\s+/gu, ""));
        if (m === null) {
            unparsed.push(`${label}: ${text}`);
            return null;
        }
        return Number(m[1]);
    };

    const facing = (label: string): JsonObject | null => {
        const value = int(label);
        return value === null ? null : { value, descriptor: "" };
    };
    const [front, side, rear] = [facing("front"), facing("side"), facing("rear")];
    if (front !== null && side !== null && rear !== null) {
        system["armour"] = { front, side, rear };
    }
    const cruising = int("cruising speed");
    const tactical = int("tactical speed");
    if (cruising !== null && tactical !== null) {
        system["speed"] = { cruising, tactical, notes: "" };
    }
    const manoeuvrability = int("manoeuvrability");
    if (manoeuvrability !== null) {
        system["manoeuverability"] = manoeuvrability;
    }
    const integrity = int("integrity");
    if (integrity !== null) {
        system["integrity"] = { max: integrity, value: integrity, critical: 0 };
    }
    const threat = int("threat");
    if (threat !== null) {
        system["threatLevel"] = threat;
    }
    // The printed carrying capacity counts personnel carried beyond the crew.
    const carried = int("carrying capacity");
    if (carried !== null) {
        system["passengers"] = carried;
    }

    const sizeText = pairs.get("size");
    if (sizeText !== undefined) {
        const word = sizeText.toLowerCase().replace(/[^a-z]/gu, "");
        const index = SIZE_SCALE.indexOf((SIZE_SPELLINGS[word] ?? word) as (typeof SIZE_SCALE)[number]);
        if (index < 0) {
            unparsed.push(`size: ${sizeText}`);
        } else {
            system["size"] = index + 1;
            system["sizeDescriptor"] = capitalize(sizeText.toLowerCase());
        }
    }
    const avl = pairs.get("avl") ?? pairs.get("availability");
    if (avl !== undefined) {
        const availability = parseAvailability(avl);
        if (availability === null) {
            unparsed.push(`availability: ${avl}`);
        } else {
            system["availability"] = availability;
        }
    }
    const crew = pairs.get("crew");
    if (crew !== undefined) {
        const roles = splitList(crew);
        system["crew"] = { required: roles.length, notes: capitalize(crew.toLowerCase()) };
    }
    const traits = pairs.get("vehicle traits");
    if (traits !== undefined) {
        const names = splitList(traits).map((t) => t.toLowerCase());
        system["traitsText"] = names.map(capitalize).join(", ");
        const locomotion = LOCOMOTION_TRAITS.find((l) => names.includes(l));
        if (locomotion !== undefined) {
            system["locomotion"] = locomotion;
        }
    }
    // The printed type, in the schema's own words: its type, class and drive.
    // A text layer may run the value into the next label ("SpacecraftTactical Speed").
    const typeText = (pairs.get("type") ?? "").replace(/(\p{Ll})(\p{Lu})/gu, "$1 $2");
    const printed =
        PRINTED_TYPES.find((t) => t.pattern.test(typeText)) ??
        PRINTED_TYPES.find((t) => t.pattern.test(untransposed(typeText)));
    if (printed !== undefined) {
        system["type"] = printed.type;
        system["vehicleClass"] = printed.vehicleClass;
        if (printed.locomotion !== undefined && system["locomotion"] === undefined) {
            system["locomotion"] = printed.locomotion;
        }
        const trait = printed.trait;
        if (trait !== undefined) {
            const listed = typeof system["traitsText"] === "string" ? system["traitsText"] : "";
            if (!splitList(listed).some((t) => t.toLowerCase() === trait.toLowerCase())) {
                system["traitsText"] = listed.length > 0 ? `${listed}, ${trait}` : trait;
            }
        }
    }
    const flies =
        (traits !== undefined && splitList(traits).some((t) => t.toLowerCase() === "flyer")) ||
        printed?.flies === true;
    if (flies && printed === undefined) {
        system["vehicleClass"] = "air";
    }
    // A craft its traits name a skimmer, with no type printed, is the skimmer type.
    const skims = printed === undefined && system["locomotion"] === "skimmer";
    if (skims) {
        system["type"] = "skimmer";
        system["vehicleClass"] = "air";
    }
    return {
        kind: flies || skims || printed?.aircraft === true ? "aircraft" : "terracraft",
        system,
        unparsed,
    };
}
