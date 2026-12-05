// SPDX-License-Identifier: AGPL-3.0-or-later
import { parseDamage, parseRange, parseRateOfFire, parseReload, parseWeaponClass } from "./notation.ts";
import type { RowCells } from "./rows.ts";

/**
 * Weapon profiles printed inline in running text or a statblock's weapon
 * list: a name and its profile in brackets, its parts separated by
 * semicolons and the first of them a weapon class of the schema — "big
 * shoota (Heavy; 120m; −/−/10; 2d10+5 I; Pen 2; Clip 120; Reload Full;
 * Inaccurate, Unreliable)". Each part is placed by its own notation, not by
 * its position, since a profile leaves out the parts that do not apply.
 */

export interface InlineWeapon {
    name: string;
    cells: RowCells;
    /** How many a craft's weapon list says it carries ("Two … Cannons"), when more than one. */
    quantity?: number;
    /** The schema mounting a craft's weapon list names before it ("Turret-mounted"). */
    mounting?: string;
    /** The one schema facing a craft's weapon profile prints ("Facing Front"). */
    facing?: string;
}

/**
 * A name starting a list item (the text's start, a list separator, or "or" /
 * "and"), then a bracketed profile whose qualities may nest one level of
 * brackets.
 */
const PROFILE =
    /(?<=^|[,;:\n•†]\s*|\b(?:or|and)\s+)(?<name>\p{L}[\p{L}\p{N}'’ -]{0,40}?)\s*\((?<profile>[^()]*(?:\([^()]*\)[^()]*)*)\)/gu;
/** Words that join a name to what comes before it rather than belonging to it. */
const LEADING_JOIN = /^(?:(?:or|and|a|an|the|with|plus)\s+)+/iu;
/** A range part that prints its label ("Range 150m"). */
const RANGE_LABEL = /^range\s*:?\s*(?=\d)/iu;
const LABELLED = /^(?<label>pen(?:etration)?|clip|reload|rld)\s*:?\s*(?<value>.+)$/iu;
/** Fewest profile parts a weapon profile carries (a class and a damage at least). */
const MIN_PARTS = 2;
/** Most words a weapon's name runs to; more is a sentence leading up to the bracket. */
const MAX_NAME_WORDS = 4;

/**
 * A name of more words than a weapon's is a sentence leading up to the
 * bracket ("Its arm is fitted with a wick maul"): the words after its last
 * joining word name the weapon, when there are few enough.
 */
function afterLead(text: string): string {
    const words = text.split(/\s+/u).filter((w) => w.length > 0);
    if (words.length <= MAX_NAME_WORDS) {
        return text;
    }
    const join = words.findLastIndex((w) => /^(?:with|or|and)$/iu.test(w));
    const tail = words.slice(join + 1);
    return join >= 0 && tail.length > 0 && tail.length <= MAX_NAME_WORDS ? tail.join(" ") : text;
}

/** A part without a closing bracketed aside ("220m (2 units)" → "220m"). */
function withoutAside(part: string): string {
    return part.replace(/\s*\([^()]*\)$/u, "");
}

/** Capitalise each word of a name the text set in lower case ("wick lamp" → "Wick Lamp"). */
function asName(text: string): string {
    return text.replace(/(^|\s)(\p{Ll})/gu, (_, sep: string, ch: string) => `${sep}${ch.toUpperCase()}`);
}

/**
 * A craft's weapon list: its weapons are mounted ("Turret-mounted X (…)",
 * "with co-axial mounted Y (…)", "2 Co-pilot operated Z (…)"), their profiles open on a facing or the range
 * rather than a class, and they are of the schema's vehicle class. One
 * weapon's profile may run straight on into the next weapon's name.
 */
const MOUNTED_PROFILE =
    /(?<=^|[,;:\n•†]\s*|\)\s+|\b(?:or|and|with)\s+)(?<name>(?:\d{1,2}\s+)?\p{L}[\p{L}\p{N}'’ -]{0,60}?)\s*\((?<profile>[^()]*(?:\([^()]*\)[^()]*)*)\)/gu;
/** The mounting a craft's weapon list names before a weapon: "Turret-mounted", "Co-Axial mounted", "Fixed". */
const MOUNTING = /^(?:(?<how>[\p{L}]+(?:[- ][\p{L}]+)?)[- ])?mounted\s+|^(?<fixed>fixed)\s+/iu;
/** The crew member a craft's weapon list says fires a weapon: "Pilot-operated", "Gunner operated", wherever it stands. */
const OPERATED = /(?<=^|\s)\p{L}+(?:-\p{L}+)*[- ]operated(?:\s+|-(?=\p{L}))/iu;
/** A count a craft's weapon list sets before weapons it carries several of. */
const COUNT = /^(?<count>\d+|two|three|four|five|six|seven|eight|nine|ten)\s+/iu;
const COUNT_WORDS: Readonly<Record<string, number>> = {
    two: 2,
    three: 3,
    four: 4,
    five: 5,
    six: 6,
    seven: 7,
    eight: 8,
    nine: 9,
    ten: 10,
};
/** A facing word set before a weapon's name, with more of the name after it. */
const LEADING_FACING = /^(?:forward|fore|aft|rearward|dorsal|ventral)\s+(?=\S+\s+\S)/iu;
/** The schema's weapon mountings (fixed, hull, turret, sponson, coaxial, pintle). */
const MOUNTINGS: ReadonlySet<string> = new Set(["fixed", "hull", "turret", "sponson", "coaxial", "pintle"]);

/**
 * A craft's weapon as its list names it, without the count, crew member and
 * mounting set before it ("Two Pilot-operated Turret-mounted Lamp Guns" →
 * "Lamp Gun", 2, turret). A count of several names the weapon in the plural.
 */
export function mountedName(printed: string): { name: string; quantity: number; mounting: string } {
    let name = printed;
    let quantity = 1;
    let mounting = "";
    for (;;) {
        const count = COUNT.exec(name);
        if (count !== null) {
            const word = (count.groups?.["count"] ?? "").toLowerCase();
            quantity = COUNT_WORDS[word] ?? Number(word);
            name = name.slice(count[0].length);
            continue;
        }
        // A facing set before the name ("Forward Lamp Gun") is where it points.
        const facing = LEADING_FACING.exec(name);
        if (facing !== null) {
            name = name.slice(facing[0].length);
            continue;
        }
        if (OPERATED.test(name)) {
            name = name.replace(OPERATED, "");
            continue;
        }
        const mounted = MOUNTING.exec(name);
        if (mounted !== null) {
            const how = (mounted.groups?.["how"] ?? mounted.groups?.["fixed"] ?? "")
                .toLowerCase()
                .replace(/[- ]/gu, "");
            if (MOUNTINGS.has(how)) {
                mounting = how;
            }
            name = name.slice(mounted[0].length);
            continue;
        }
        break;
    }
    if (quantity > 1) {
        name = name.replace(/(?<=[^s])s$/u, "");
    }
    return { name, quantity, mounting };
}
/** A profile part naming the weapon's facing ("Front Facing", "Front-Facing"). */
const FACING =
    /\bfacing\b|^(?:front|fore|aft|sides?|rear|left|right|hull|turret)(?:\s*\/\s*(?:front|fore|aft|sides?|rear|left|right))*$/iu;
/** A profile part printing one facing; a choice of several fits no single schema value. */
const ONE_FACING = /^facing\s+(?<facing>\p{L}+)$/iu;
/** Printed facings as the schema's facing values. */
const FACINGS: Readonly<Record<string, string>> = {
    front: "front",
    fore: "front",
    rear: "rear",
    aft: "rear",
    left: "left",
    right: "right",
    all: "all",
    any: "all",
};
/** The schema's weapon class for weapons mounted on a craft. */
const MOUNTED_CLASS = "vehicle";
/** A word joining a name to another, or to a choice: "or", "with", "either". */
const JOINING_WORD = /(?:^|\s)(?:or|and|with|either|plus)(?=\s|$)/iu;
/** The schema's weapon class of a profile with no range or rate of fire. */
const MELEE_CLASS = "melee";

/**
 * The weapon profiles printed inline in `text`; `mounted`: the text lists a
 * craft's weapons, whose profiles need print no class.
 */
export function inlineWeapons(text: string, mounted = false): InlineWeapon[] {
    const out: InlineWeapon[] = [];
    for (const m of text.matchAll(mounted ? MOUNTED_PROFILE : PROFILE)) {
        const listed = afterLead(m.groups?.["name"]?.trim() ?? "").replace(LEADING_JOIN, "");
        // A count, crew member or mounting before the name is no part of it,
        // in a craft's list or in prose describing one.
        const { name: rawName, quantity, mounting } = mountedName(listed);
        const profile = m.groups?.["profile"] ?? "";
        // A profile is set off by semicolons; one with none, set off by commas
        // instead, separates its parts at commas outside brackets.
        const separator = profile.includes(";") ? /;/u : /,(?![^(]*\))/u;
        const parts = profile.split(separator).map((p) => p.trim());
        const facing = mounted
            ? parts
                  .map((p) => FACINGS[ONE_FACING.exec(p)?.groups?.["facing"]?.toLowerCase() ?? ""])
                  .find((f) => f !== undefined)
            : undefined;
        const printed = parts
            .map((p) => p.replace(RANGE_LABEL, ""))
            .filter((p) => !(mounted && FACING.test(p)));
        // A profile opens on its class (a craft's may set its facings first); a
        // craft's weapon printing none is of the vehicle class; any other
        // profile printing no class must print a damage and a labelled
        // penetration to read as one.
        const classAt = (mounted ? printed : printed.slice(0, 1)).findIndex(
            (p) => parseWeaponClass(p) !== null,
        );
        const printedClass = classAt >= 0 ? printed[classAt] : mounted ? MOUNTED_CLASS : undefined;
        const rest = classAt >= 0 ? printed.filter((_, i) => i !== classAt) : printed;
        const words = rawName.split(/\s+/u).filter((w) => w.length > 0).length;
        if (
            rest.length + (printedClass === undefined ? 0 : 1) < MIN_PARTS ||
            words === 0 ||
            words > MAX_NAME_WORDS
        ) {
            continue;
        }
        const cells: RowCells = {
            name: rawName,
            ...(printedClass === undefined ? {} : { class: printedClass }),
        };
        const loose: string[] = [];
        for (const part of rest) {
            const labelled = LABELLED.exec(part)?.groups;
            if (labelled !== undefined) {
                const label = (labelled["label"] ?? "").toLowerCase();
                const role = label.startsWith("pen") ? "penetration" : label === "clip" ? "clip" : "reload";
                // As with damage, a second one is another mode's ("… or Melee; …; Pen 2").
                cells[role] ??= labelled["value"] ?? "";
            } else if (parseDamage(part) !== null) {
                // A second damage is another mode's (or ammunition's); the first is the profile's.
                cells.damage ??= part;
            } else if (cells.rof === undefined && parseRateOfFire(part) !== null) {
                cells.rof = part;
            } else if (cells.range === undefined && parseRange(withoutAside(part)) !== null) {
                // A range may give its scale on another map in brackets ("220m (2 units)").
                cells.range = withoutAside(part);
            } else if (
                cells.reload === undefined &&
                parseReload(part) !== null &&
                /\bfull|half\b/iu.test(part)
            ) {
                cells.reload = part;
            } else {
                loose.push(part);
            }
        }
        // A classless name joining words ("Either a Gun", "Gun or Knife", "Gun
        // with Rounds") is a choice or a loadout, not one weapon.
        const joined = printedClass === undefined && JOINING_WORD.test(rawName);
        if (
            cells.damage === undefined ||
            joined ||
            (printedClass === undefined && cells.penetration === undefined)
        ) {
            continue;
        }
        // Printing neither range nor rate of fire, a classless profile is a melee weapon's.
        if (cells.class === undefined && cells.range === undefined && cells.rof === undefined) {
            cells.class = MELEE_CLASS;
        }
        if (loose.length > 0) {
            cells.special = loose.join(", ");
        }
        out.push({
            name: asName(rawName),
            cells,
            ...(quantity > 1 ? { quantity } : {}),
            ...(mounting === "" ? {} : { mounting }),
            ...(facing === undefined ? {} : { facing }),
        });
    }
    return out;
}
