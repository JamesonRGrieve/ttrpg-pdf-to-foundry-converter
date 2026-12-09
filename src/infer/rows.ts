// SPDX-License-Identifier: AGPL-3.0-or-later
import type { JsonObject, JsonValue } from "../types/entity.ts";
import { usedWithArmourTypes } from "./ammunition.ts";
import type { Role } from "./columns.ts";
import {
    CHARACTERISTICS,
    focusPowerTest,
    isSustained,
    powerActivation,
    powerSubtypes,
    structuredPrerequisites,
} from "./entry-types.ts";
import {
    isEmptyCell,
    parseArmourPoints,
    parseAvailability,
    parseAvailabilityByPlace,
    parseCost,
    parseCoverage,
    parseDamage,
    parseHullTypes,
    parseInteger,
    parseQualities,
    parseRange,
    parseRateOfFire,
    parseReload,
    parseRenown,
    parseSecondaryClass,
    parseShipPower,
    parseShipWeaponType,
    parseWeaponClass,
    parseWeight,
    BODY_LOCATIONS,
} from "./notation.ts";
import { type ItemType, toHtml } from "./schema.ts";

/**
 * One table row, keyed by field role, → the type-specific `system` fields and
 * per-line rules content of an item. A cell that does not parse as its role's
 * notation is reported, never guessed.
 */

export type RowCells = Partial<Record<Role, string>>;

export interface RowMapping {
    system: JsonObject;
    variantized: Record<string, JsonValue>;
    /** Cells that could not be read as their role's notation: `role: text`. */
    unparsed: string[];
}

const RANGED_CHARACTERISTIC = "ballisticSkill";
const MELEE_CHARACTERISTIC = "weaponSkill";
/** The damage formula for a weapon whose damage cell prints a dash. */
export const NO_DAMAGE = "-";
/** The schema's initial damage type, for a profile that prints none. */
const INITIAL_DAMAGE_TYPE = "impact";

function mapping(): RowMapping {
    return { system: {}, variantized: {}, unparsed: [] };
}

/** A cell that prints a value (not absent, empty or a dash). */
const filled = (cell: string | undefined): cell is string => cell !== undefined && !isEmptyCell(cell);

/**
 * A damage cell that holds no figure to roll — a word ("Special") or a note
 * mark alone (the damage is the ammunition's) — prints no damage profile,
 * as a dash does. A characteristic bonus ("SB") is a figure.
 */
const rollsNoDamage = (cell: string): boolean => !/\d|\bSB\b/iu.test(cell);

/** Parse `cells[role]` with `parse`; record it as unparsed when present but unreadable. */
function read<T>(out: RowMapping, cells: RowCells, role: Role, parse: (s: string) => T | null): T | null {
    const text = cells[role];
    // A dash or empty cell means the value does not apply: absent, not unreadable.
    if (text === undefined || isEmptyCell(text)) {
        return null;
    }
    const value = parse(text);
    if (value === null) {
        out.unparsed.push(`${role}: ${text}`);
    }
    return value;
}

function commonPhysical(out: RowMapping, cells: RowCells): void {
    // A dash in a printed weight column is a negligible weight.
    const weight =
        cells.weight !== undefined && !filled(cells.weight) ? 0 : read(out, cells, "weight", parseWeight);
    if (weight !== null) {
        out.system["weight"] = weight;
    }
    const placed = cells.availability === undefined ? null : parseAvailabilityByPlace(cells.availability);
    const availability =
        placed === null ? read(out, cells, "availability", parseAvailability) : placed.general;
    if (availability !== null) {
        out.system["availability"] = availability;
    }
    if (placed !== null) {
        out.system["availabilityByPlace"] = placed.byPlace;
    }
    const renown = read(out, cells, "renown", parseRenown);
    if (renown !== null) {
        out.system["renown"] = renown;
    }
    // The printed price, a bare figure: `buildItem` sets it as the target line's cost.
    const cost = read(out, cells, "cost", parseCost);
    if (cost !== null) {
        out.system["cost"] = cost;
    }
    out.system["craftsmanship"] = "common";
    out.system["quantity"] = 1;
}

/**
 * A penetration cell printing a figure and then words ("2 Tearing,") holds
 * the opening of the qualities column beside it: the words go back to the
 * qualities, ahead of what that cell kept.
 */
export function withQualitiesReturned(cells: RowCells): RowCells {
    const bled = /^\s*(\d+)\s+(\p{L}.*)$/u.exec(cells.penetration ?? "");
    if (bled === null || bled[1] === undefined || bled[2] === undefined) {
        return cells;
    }
    const special = [bled[2].trim(), cells.special?.trim() ?? ""]
        .filter((s) => s.length > 0 && !isEmptyCell(s))
        .join(" ");
    return { ...cells, penetration: bled[1], special };
}

function weapon(printed: RowCells): RowMapping {
    const cells = withQualitiesReturned(printed);
    const out = mapping();
    const cls = read(out, cells, "class", parseWeaponClass);
    const range = read(out, cells, "range", parseRange);
    const rof = read(out, cells, "rof", parseRateOfFire);
    const damage = read(out, cells, "damage", parseDamage);
    const pen = read(out, cells, "penetration", parseInteger);
    const clip = read(out, cells, "clip", parseInteger);
    const reload = read(out, cells, "reload", parseReload);
    const melee = cls === "melee";
    const thrown = cls === "thrown" || (range !== null && range.special !== "");
    if (cls !== null) {
        out.system["class"] = cls;
        const secondary = cells.class === undefined ? null : parseSecondaryClass(cells.class);
        if (secondary !== null) {
            out.system["secondaryClass"] = secondary;
        }
    }
    out.system["melee"] = melee;
    out.system["attack"] = {
        type: melee ? "melee" : thrown ? "thrown" : "ranged",
        characteristic: melee ? MELEE_CHARACTERISTIC : RANGED_CHARACTERISTIC,
        modifier: 0,
        range: range === null ? { value: 0, units: "m", special: "" } : { ...range },
        rateOfFire: rof === null ? { single: false, semi: 0, full: 0 } : { ...rof },
    };
    if (cells.damage !== undefined || cells.penetration !== undefined) {
        out.system["damage"] = {
            // A printed dash stays the notation's "no damage"; an unprinted
            // type takes the schema's initial value.
            formula:
                damage?.formula ?? (filled(cells.damage) && !rollsNoDamage(cells.damage) ? "" : NO_DAMAGE),
            type: damage === null || damage.type === "" ? INITIAL_DAMAGE_TYPE : damage.type,
            bonus: damage?.bonus ?? 0,
            penetration: pen ?? 0,
        };
    }
    out.system["special"] = cells.special === undefined ? [] : parseQualities(cells.special);
    out.system["clip"] = { max: clip ?? 0, value: clip ?? 0, type: "" };
    out.system["reload"] = reload ?? "-";
    out.system["modifications"] = [];
    commonPhysical(out, cells);
    return out;
}

function armour(cells: RowCells): RowMapping {
    const out = mapping();
    const ap = read(out, cells, "armourPoints", parseArmourPoints);
    const covered =
        read(out, cells, "locations", parseCoverage) ?? (ap === null ? null : [...BODY_LOCATIONS]);
    if (ap !== null && covered !== null) {
        const points: JsonObject = {};
        for (const loc of BODY_LOCATIONS) {
            points[loc] = covered.includes(loc) ? (ap.exceptions[loc] ?? ap.base) : 0;
        }
        out.variantized["armourPoints"] = points;
        // A printed "All" is the schema's own `all` coverage choice.
        out.variantized["coverage"] = /^\s*all\s*$/iu.test(cells.locations ?? "") ? ["all"] : covered;
    } else if (cells.armourPoints !== undefined && !filled(cells.armourPoints)) {
        // A dash for armour points: the item protects no location.
        out.variantized["armourPoints"] = Object.fromEntries(BODY_LOCATIONS.map((loc) => [loc, 0]));
    }
    // The system's armour model holds one number here (null for no limit), not a value per line.
    out.system["maxAgility"] = read(out, cells, "maxAgility", parseInteger);
    out.system["modifications"] = [];
    commonPhysical(out, cells);
    return out;
}

/** `01-10` / `1–5` → the inclusive d100 band. */
function parseBand(raw: string): { min: number; max: number } | null {
    const m = /^(\d+)\s*[-–]\s*(\d+)$/u.exec(raw.trim());
    if (m !== null) {
        return { min: Number(m[1]), max: Number(m[2]) };
    }
    // A single result ("01") is a band of one.
    const one = /^(\d+)$/u.exec(raw.trim());
    return one === null ? null : { min: Number(one[1]), max: Number(one[1]) };
}

function forceField(cells: RowCells): RowMapping {
    const out = mapping();
    const protection = read(out, cells, "protection", parseInteger);
    if (protection !== null) {
        out.variantized["protectionRating"] = protection;
    }
    const band = read(out, cells, "overload", parseBand);
    if (band !== null) {
        out.variantized["overloadMin"] = band.min;
        out.variantized["overloadMax"] = band.max;
    }
    commonPhysical(out, cells);
    return out;
}

/** A ship component: the hulls it fits, the power it draws or makes, its space and ship points. */
function shipComponent(cells: RowCells): RowMapping {
    const out = shipFit(cells);
    const power = read(out, cells, "power", parseShipPower);
    if (power !== null) {
        out.system["power"] = power;
    }
    return out;
}

/** What any ship component takes to fit: the hulls it fits, its space and ship points. */
function shipFit(cells: RowCells): RowMapping {
    const out = mapping();
    const hulls = read(out, cells, "hullTypes", parseHullTypes);
    if (hulls !== null) {
        out.system["hullType"] = hulls;
    }
    const space = read(out, cells, "space", parseInteger);
    if (space !== null) {
        out.system["space"] = space;
    }
    const points = read(out, cells, "shipPoints", parseInteger);
    if (points !== null) {
        out.system["shipPoints"] = points;
    }
    const availability = read(out, cells, "availability", parseAvailability);
    if (availability !== null) {
        out.system["availability"] = availability;
    }
    return out;
}

/**
 * A ship weapon: a ship component that also strikes — its strength, damage
 * (one dice expression), critical rating and range; its weapon type is the
 * table's group row naming it ("Lances").
 */
function shipWeapon(cells: RowCells): RowMapping {
    const out = shipFit(cells);
    // A weapon draws power; its schema field is the amount drawn.
    const power = read(out, cells, "power", parseShipPower);
    if (power !== null) {
        out.system["power"] = power.used;
    }
    const weaponType = read(out, cells, "type", parseShipWeaponType);
    if (weaponType !== null) {
        out.system["weaponType"] = weaponType;
    }
    for (const [role, key] of [
        ["strength", "strength"],
        ["crit", "crit"],
        ["range", "range"],
    ] as const) {
        // A critical rating may print its threshold as "9+".
        const value = read(out, cells, role, (raw) => parseInteger(raw.replace(/(?<=\d)\+\s*$/u, "")));
        if (value !== null) {
            out.system[key] = value;
        }
    }
    const damage = read(out, cells, "damage", parseDamage);
    if (damage !== null) {
        const bonus = damage.bonus === 0 ? "" : `${damage.bonus > 0 ? "+" : ""}${damage.bonus}`;
        out.system["damage"] = `${damage.formula}${bonus}`;
    }
    return out;
}

/** Items whose rules text is a single prose column, stored in the per-line `field`. */
function effectItem(cells: RowCells, field: "effect" | "uses", physical: boolean): RowMapping {
    const out = mapping();
    const effect = cells.effect ?? cells.benefit;
    if (effect !== undefined && !isEmptyCell(effect)) {
        out.variantized[field] = effect.trim();
    }
    if (physical) {
        commonPhysical(out, cells);
    }
    return out;
}

/**
 * An oath's or order's row: its effect, and the prerequisites its column
 * prints, in the field the type's entry reads them into.
 */
function required(cells: RowCells, field: "requirement" | "requirements"): RowMapping {
    const out = effectItem(cells, "effect", false);
    if (filled(cells.prerequisites)) {
        out.system[field] = toHtml(cells.prerequisites.trim());
    }
    return out;
}

/** A skill's row: its uses, and the characteristic a column of the table names for it. */
function skill(cells: RowCells): RowMapping {
    const out = effectItem(cells, "uses", false);
    const characteristic = CHARACTERISTICS[(cells.characteristic ?? "").trim().toLowerCase()];
    if (characteristic !== undefined) {
        out.system["characteristic"] = characteristic;
    }
    return out;
}

/** `Agility, Offence` / `Agility` + second column → aptitude names. */
function parseAptitudes(raw: string): string[] {
    return raw
        .split(/,|\//u)
        .map((a) => a.trim())
        .filter((a) => a.length > 0 && !isEmptyCell(a));
}

function talent(cells: RowCells): RowMapping {
    const out = mapping();
    const tier = read(out, cells, "tier", (s) => {
        const n = /(\d)/u.exec(s);
        return n === null ? null : Number(n[1]);
    });
    if (tier !== null) {
        out.system["tier"] = tier;
    }
    out.system["aptitudes"] = cells.aptitudes === undefined ? [] : parseAptitudes(cells.aptitudes);
    const prereq = cells.prerequisites;
    // The cell as printed, a dash for none included.
    out.system["prerequisites"] = structuredPrerequisites(prereq ?? "").prerequisites;
    // `benefit` is an HTML field, as the entry reading writes it.
    if (cells.benefit !== undefined && !isEmptyCell(cells.benefit)) {
        out.system["benefit"] = toHtml(cells.benefit);
    }
    return out;
}

function psychicPower(cells: RowCells): RowMapping {
    const out = mapping();
    const text = (role: Role, field: string): void => {
        const value = cells[role];
        if (value !== undefined && !isEmptyCell(value)) {
            out.system[field] = value.trim();
        }
    };
    if (cells.focusPower !== undefined && !isEmptyCell(cells.focusPower)) {
        out.system["focusPower"] = focusPowerTest(cells.focusPower, undefined);
    }
    // A printed threshold is the focus power test's: the total the power needs.
    const threshold = read(out, cells, "threshold", parseInteger);
    if (threshold !== null) {
        const focus = out.system["focusPower"];
        const test: JsonObject =
            typeof focus === "object" && focus !== null && !Array.isArray(focus) ? focus : {};
        out.system["focusPower"] = { ...test, threshold };
    }
    text("range", "range");
    if (cells.subtype !== undefined && !isEmptyCell(cells.subtype)) {
        out.system["subtype"] = powerSubtypes(cells.subtype);
    }
    const filledCell = (v: string | undefined): string | undefined =>
        v === undefined || isEmptyCell(v) ? undefined : v;
    Object.assign(out.system, powerActivation(filledCell(cells.action), filledCell(cells.range)));
    if (cells.sustained !== undefined && !isEmptyCell(cells.sustained)) {
        out.system["sustained"] = isSustained(cells.sustained);
    }
    if (cells.prerequisites !== undefined && !isEmptyCell(cells.prerequisites)) {
        const { prerequisites, psyRating } = structuredPrerequisites(cells.prerequisites);
        out.system["prerequisites"] = prerequisites;
        if (psyRating !== null) {
            out.system["prCost"] = psyRating;
        }
    }
    if (cells.effect !== undefined) {
        out.variantized["effect"] = cells.effect.trim();
    }
    return out;
}

function trait(cells: RowCells): RowMapping {
    const out = mapping();
    if (cells.benefit !== undefined && !isEmptyCell(cells.benefit)) {
        out.system["benefit"] = toHtml(cells.benefit);
    }
    return out;
}

/**
 * A weapon-table row that prints damage but leaves its table's class, range,
 * rate of fire and clip blank is not wielded: it is a load fired from another
 * weapon (a shell or warhead). A row with a clip holds its own charge. A table
 * with no class, rate of fire or clip column at all (a melee table) holds no
 * loads: its rows are weapons whatever their range.
 */
export function isLoadRow(cells: RowCells): boolean {
    const firingColumns = cells.class !== undefined || cells.rof !== undefined || cells.clip !== undefined;
    return (
        filled(cells.damage) &&
        firingColumns &&
        ![cells.class, cells.range, cells.rof, cells.clip].some(filled)
    );
}

/** A weapon's profile columns, each with the notation its values are printed in. */
const WEAPON_PROFILE: readonly [Role, (s: string) => unknown][] = [
    ["class", parseWeaponClass],
    ["range", parseRange],
    ["rof", parseRateOfFire],
    ["damage", parseDamage],
    ["penetration", parseInteger],
    ["clip", parseInteger],
];

/** A protective item's profile columns, each with the notation its values are printed in. */
const ARMOUR_PROFILE: readonly [Role, (s: string) => unknown][] = [
    ["armourPoints", parseArmourPoints],
    ["locations", parseCoverage],
    ["maxAgility", parseInteger],
    ["protection", parseInteger],
    ["weight", parseWeight],
];

/** Item types whose table rows must print a readable profile to be items. */
const PROFILES: Partial<Record<ItemType, readonly [Role, (s: string) => unknown][]>> = {
    weapon: WEAPON_PROFILE,
    armour: ARMOUR_PROFILE,
};

/**
 * The item type a row of a `type` table is: a weapon table's load rows are
 * ammunition, and a row with no readable profile is no item (a wrapped section
 * label, page decoration, or a table that only mentions such items).
 */
export function rowType(type: ItemType, cells: RowCells): ItemType | null {
    // A force field table may list other wargear beside its fields: a row
    // whose protection rating is a dash is no field (a rating set as a rule,
    // "Psy Rating x9", still is one), but armour where it prints armour
    // points, else a piece of gear.
    // A row that prints words where the rating goes is a note set under the
    // table ("Protects against | psychic powers only."), not a field.
    if (type === "forceField" && filled(cells.protection) && !/\d/u.test(cells.protection ?? "")) {
        return null;
    }
    if (type === "forceField" && cells.protection !== undefined && !filled(cells.protection)) {
        return filled(cells.armourPoints) && parseArmourPoints(cells.armourPoints) !== null
            ? "armour"
            : "gear";
    }
    const profile = PROFILES[type];
    if (profile === undefined) {
        return type;
    }
    const readable = profile.some(([role, parse]) => {
        const cell = cells[role];
        return filled(cell) && parse(cell) !== null;
    });
    if (!readable) {
        // A weapon table may list an item that is no weapon — every weapon
        // column a dash — with its weight and how it is acquired (an
        // availability, a price or a renown): a piece of gear.
        const acquired =
            (filled(cells.availability) && parseAvailability(cells.availability) !== null) ||
            (filled(cells.cost) && parseCost(cells.cost) !== null) ||
            filled(cells.renown);
        return type === "weapon" && filled(cells.weight) && parseWeight(cells.weight) !== null && acquired
            ? "gear"
            : null;
    }
    if (type === "armour" && filled(cells.armourPoints)) {
        // Points past the schema's bound for worn armour belong to cover or a
        // vehicle, not to armour a character wears: no armour item.
        const ap = parseArmourPoints(cells.armourPoints);
        if (ap !== null && [ap.base, ...Object.values(ap.exceptions)].some((v) => v > ARMOUR_POINT_MAX)) {
            return null;
        }
    }
    if (type !== "weapon") {
        return type;
    }
    return isLoadRow(cells) ? "ammunition" : "weapon";
}

/** The most armour points the system's armour model holds at one location. */
const ARMOUR_POINT_MAX = 20;

/** A load's profile, as printed: its damage, penetration and qualities become its effect. */
function load(cells: RowCells): RowMapping {
    const out = mapping();
    const { damage, penetration, special } = cells;
    out.variantized["effect"] = [
        damage,
        filled(penetration) ? `Pen ${penetration.trim()}` : undefined,
        special,
    ]
        .filter(filled)
        .map((c) => c.trim())
        .join(", ");
    out.variantized["addedQualities"] = filled(special) ? parseQualities(special) : [];
    commonPhysical(out, cells);
    return out;
}

const PHYSICAL_EFFECT: ReadonlySet<ItemType> = new Set([
    "gear",
    "cybernetic",
    "weaponModification",
    "armourModification",
]);

/**
 * An armour modification's printed weight is what it adds to the armour it is
 * fitted to: the schema's `modifiers.weight`, not a weight of its own.
 */
function armourModification(cells: RowCells): RowMapping {
    const out = effectItem(cells, "effect", true);
    // A column naming what the modification fits ("Used With") gives its armour types.
    const fits = cells.usedWith === undefined ? [] : usedWithArmourTypes(cells.usedWith);
    if (fits.length > 0) {
        out.system["restrictions"] = { armourTypes: fits };
    }
    const { weight, ...system } = out.system;
    if (typeof weight !== "number") {
        return out;
    }
    return { ...out, system: weight === 0 ? system : { ...system, modifiers: { weight } } };
}

export function mapRow(type: ItemType, cells: RowCells): RowMapping {
    switch (type) {
        case "armourModification":
            return armourModification(cells);
        case "weapon":
            return weapon(cells);
        case "armour":
            return armour(cells);
        case "forceField":
            return forceField(cells);
        case "talent":
            return talent(cells);
        case "trait":
            return trait(cells);
        case "psychicPower":
            return psychicPower(cells);
        case "skill":
            return skill(cells);
        case "ammunition":
            return isLoadRow(cells) ? load(cells) : effectItem(cells, "effect", true);
        case "gear":
        case "cybernetic":
        case "weaponModification":
        case "criticalInjury":
        case "condition":
        case "mutation":
        case "malignancy":
        case "mentalDisorder":
        case "weaponQuality":
        case "navigatorPower":
        case "vehicleTrait":
        case "medal":
        case "darkPact":
        case "ritual":
        case "specialAbility":
            return effectItem(cells, "effect", PHYSICAL_EFFECT.has(type));
        case "oath":
            return required(cells, "requirement");
        case "order":
            return required(cells, "requirements");
        case "shipComponent":
            return shipComponent(cells);
        case "shipWeapon":
            return shipWeapon(cells);
    }
}
