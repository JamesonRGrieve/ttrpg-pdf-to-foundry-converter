// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from "vitest";
import type { Entry } from "../../src/infer/detect-entries.ts";
import type { OriginPathReading } from "../../src/infer/origin-paths.ts";
import {
    asOrigins,
    characteristicChanges,
    characteristicModifiers,
    citedOriginPages,
    equipmentItem,
    namesOriginStep,
    originCellName,
    originStepNamedBy,
    pairsSteps,
    readCitedOrigins,
    readEffectOrigins,
    readFieldedOrigins,
    readFollowingOrigins,
    readHeadedOrigins,
    readInlineOrigins,
    readLabelGrantedOrigins,
    readLabelledOrigins,
    readOriginAbilities,
    readOriginPaths,
    readOriginTable,
    readRankedCareers,
    readVariantOrigins,
    resourceChanges,
    sameOrigin,
    signedCharacteristicChanges,
    splitTopLevel,
    statblockReading,
    traitGrant,
    withCitedOrigins,
    withFollowedRules,
    withKeyedTables,
    withoutLabelReadings,
    withOwnRules,
    withoutStepLabel,
    withSkillLevelBase,
    wordPrefix,
} from "../../src/infer/origin-paths.ts";
import { buildOriginPath } from "../../src/infer/schema.ts";
import { baseSkillLevel, DEFAULT_TARGET, TARGETS } from "../../src/infer/targets.ts";

const STEPS = DEFAULT_TARGET.originSteps;
/** No page carries running text. */
const NO_HEADS: ReadonlyMap<number, readonly string[]> = new Map();

const entry = (text: string, pageIndex: number, sections: string[], body = ""): Entry => ({
    heading: { text, size: 10, style: "h", pageIndex },
    sections,
    fields: [],
    body,
});

describe("origin list parsing", () => {
    it("splits a list on commas outside parentheses", () => {
        expect(splitTopLevel("Lantern Lore (Reeds, Tides), Hush or Glow, Wading", /^,\s*/u)).toEqual([
            "Lantern Lore (Reeds, Tides)",
            "Hush or Glow",
            "Wading",
        ]);
    });

    it("reads equipment quantities", () => {
        expect(equipmentItem("3 flasks of lamp oil")).toEqual({ name: "Lamp Oil", quantity: 3 });
        expect(equipmentItem("12 reed candles")).toEqual({ name: "Reed Candles", quantity: 12 });
        expect(equipmentItem("wading staff")).toEqual({ name: "Wading Staff", quantity: 1 });
    });

    it("reads characteristic modifiers and changes", () => {
        expect(characteristicModifiers("+ Agility, + Perception, – Willpower")).toEqual({
            agility: 5,
            perception: 5,
            willpower: -5,
        });
        expect(characteristicModifiers("+5 Strength, +5 Toughness, −5 Willpower, –10 Fellowship")).toEqual({
            strength: 5,
            toughness: 5,
            willpower: -5,
            fellowship: -10,
        });
        expect(
            characteristicChanges(
                "Increase this character's Fellowship by 5. Reduce his Toughness characteristic by 3.",
            ),
        ).toEqual({
            fellowship: 5,
            toughness: -3,
        });
        expect(characteristicChanges("Increase his Agility or Intelligence by 3.")).toEqual({});
        // A signed amount, and one amount shared by several characteristics.
        expect(characteristicChanges("Increase Agility by +2 and gain 1 Fate Point.")).toEqual({
            agility: 2,
        });
        expect(characteristicChanges("Increase Weapon Skill and Ballistic Skill each by +2.")).toEqual({
            weaponSkill: 2,
            ballisticSkill: 2,
        });
        expect(characteristicChanges("Increase Agility and the lamp's glow by 2.")).toEqual({});
        // The starting value named, and a signed amount set before the change.
        expect(
            characteristicChanges(
                "Increase your starting Perception Characteristic by +5. Reduce your starting Willpower and Fellowship Characteristics by –3 each.",
            ),
        ).toEqual({ perception: 5, willpower: -3, fellowship: -3 });
        expect(
            characteristicChanges(
                "They also benefit from a +3 increase to both their Agility and Willpower Characteristics.",
            ),
        ).toEqual({ agility: 3, willpower: 3 });
        // Changes to the character's resources.
        expect(resourceChanges("Begin play with 1 Insanity Point and 1 Corruption Point.")).toEqual({
            insanity: 1,
            corruption: 1,
        });
        expect(resourceChanges("Increase Toughness by +2 and gain 1 Wound. Gain 2 Fate Points.")).toEqual({
            wounds: 1,
            fate: 2,
        });
        expect(resourceChanges("+5 Strength, +2 Wounds, and a lamp.")).toEqual({ wounds: 2 });
        // A sign after a die is a rolled amount.
        expect(resourceChanges("You suffer 1d5+1 Corruption Points.")).toEqual({});
        expect(
            signedCharacteristicChanges("+5 Fellowship, –5 Toughness, +2 Wounds, -3 Ballistic Skill."),
        ).toEqual({
            fellowship: 5,
            toughness: -5,
            ballisticSkill: -3,
        });
        // An abbreviation after a number is no characteristic name ("+2 S" is not read).
        expect(signedCharacteristicChanges("+2 S, +10 to the test")).toEqual({});
    });

    it("recognises a caption naming a creation step", () => {
        expect(originStepNamedBy("Random Home World", STEPS)?.key).toBe("homeWorld");
        // A table pairing the caption's step with another lists neither's origins.
        const rt = TARGETS.rt.originSteps;
        const homeWorld = originStepNamedBy("Suggested Home Worlds", rt);
        expect(pairsSteps(homeWorld, ["Career", "Home Worlds"], rt)).toBe(true);
        expect(pairsSteps(homeWorld, ["Home World", "Effect"], rt)).toBe(false);
        expect(pairsSteps(homeWorld, ["Roll", "Result"], rt)).toBe(false);
        // A name column headed by a step lists that step's origins, not items.
        expect(namesOriginStep("Home World or Origin", TARGETS.ow.originSteps)).toBe(true);
        expect(namesOriginStep("Chapter", TARGETS.dw.originSteps)).toBe(true);
        // A numbered label is a division of the book.
        expect(namesOriginStep("CHAPTER IV: LAMPS & WICKS", TARGETS.dw.originSteps)).toBe(false);
        expect(namesOriginStep("Chapter 3: Glow", TARGETS.dw.originSteps)).toBe(false);
        expect(namesOriginStep("Name", TARGETS.ow.originSteps)).toBe(false);
        expect(originStepNamedBy("Omens", STEPS)).toBeNull();
        // The step must be the caption's head noun, not a modifier of another.
        expect(originStepNamedBy("Home World Hazards", STEPS)).toBeNull();
    });

    it("writes each line's own actor types", () => {
        expect(TARGETS.rt.actorTypes).toEqual({
            npc: "rt-npc",
            terracraft: "rt-terracraft",
            aircraft: "rt-aircraft",
            voidcraft: "rt-voidcraft",
        });
        expect(TARGETS.dh1.actorTypes.aircraft).toBe("aircraft");
        expect(TARGETS.dh1.actorTypes.voidcraft).toBe("voidcraft");
        expect(DEFAULT_TARGET.actorTypes.npc).toBe("dh2-npc");
    });

    it("recognises only the chosen target's creation steps", () => {
        const voidSteps = TARGETS.rt.originSteps;
        expect(originStepNamedBy("Random Lure of the Void", voidSteps)?.key).toBe("lureOfTheVoid");
        expect(originStepNamedBy("Random Lure of the Void", STEPS)).toBeNull();
        expect(originStepNamedBy("Trials and Travails", voidSteps)?.index).toBe(4);
        expect(originStepNamedBy("Divinations", voidSteps)).toBeNull();
    });
});

describe("origin rules blocks", () => {
    it("reads a rules block's grants and names it by the heading it extends", () => {
        const entries = [
            entry("REED WORLD", 10, ["CHOOSE HOME WORLD"], "The damp and patient folk of the reeds."),
            entry("REED WORLD RULES", 10, ["CHOOSE HOME WORLD"]),
            entry(
                "CHARACTERISTIC MODIFIERS",
                10,
                ["CHOOSE HOME WORLD", "REED WORLD RULES"],
                "+ Agility, – Strength",
            ),
            entry(
                "FATE THRESHOLD",
                10,
                ["CHOOSE HOME WORLD", "REED WORLD RULES"],
                "3 (Patron’s Blessing 7+)",
            ),
            entry(
                "HOME WORLD BONUS",
                10,
                ["CHOOSE HOME WORLD", "REED WORLD RULES"],
                "Wader: Ignores marsh terrain.\n\nNarrative.",
            ),
            entry("HOME WORLD APTITUDE", 10, ["CHOOSE HOME WORLD", "REED WORLD RULES"], "Agility"),
            entry(
                "WOUNDS",
                10,
                ["CHOOSE HOME WORLD", "REED WORLD RULES"],
                "A reed worlder starts with 7+1d5 wounds.",
            ),
        ];
        const [origin] = readOriginPaths(entries, STEPS, NO_HEADS);
        expect(origin?.name).toBe("REED WORLD");
        expect(origin?.step.key).toBe("homeWorld");
        expect(origin?.modifiers).toEqual({ agility: 5, strength: -5 });
        expect(origin?.grants).toMatchObject({
            woundsFormula: "7+1d5",
            fateThreshold: 3,
            aptitudes: ["Agility"],
            specialAbilities: [{ name: "Wader", description: "Ignores marsh terrain." }],
        });
    });

    it("reads a bonus whose one line was read as a field of its own", () => {
        const s = ["CHOOSE HOME WORLD", "REED WORLD RULES"];
        const entries: Entry[] = [
            entry("REED WORLD", 10, ["CHOOSE HOME WORLD"], "The damp and patient folk of the reeds."),
            entry("REED WORLD RULES", 10, ["CHOOSE HOME WORLD"]),
            entry("FATE THRESHOLD", 10, s, "3 (Patron’s Blessing 7+)"),
            { ...entry("HOME WORLD BONUS", 10, s), fields: [["Wader", "Ignores marsh terrain."]] },
            entry("HOME WORLD APTITUDE", 10, s, "Agility"),
            entry("WOUNDS", 10, s, "A reed worlder starts with 7+1d5 wounds."),
        ];
        const [origin] = readOriginPaths(entries, STEPS, NO_HEADS);
        expect(origin?.grants["specialAbilities"]).toEqual([
            { name: "Wader", description: "Ignores marsh terrain." },
        ]);
    });

    it("reads a bonus whose line broke into a heading beneath its label", () => {
        const s = ["CHOOSE BACKGROUND", "LAMPLIGHTERS RULES"];
        const entries = [
            entry("LAMPLIGHTERS RULES", 20, ["CHOOSE BACKGROUND"]),
            entry("STARTING SKILLS", 20, s, "Lantern Lore (Reeds)"),
            entry("BACKGROUND BONUS", 20, s),
            entry(
                "Steady Hands: A lamplighter",
                20,
                [...s, "BACKGROUND BONUS"],
                "never spills oil.\n\nNarrative.",
            ),
            entry("BACKGROUND APTITUDE", 20, s, "Finesse"),
        ];
        const [origin] = readOriginPaths(entries, STEPS, NO_HEADS);
        expect(origin?.grants["specialAbilities"]).toEqual([
            { name: "Steady Hands", description: "A lamplighter never spills oil." },
        ]);
    });

    it("reads bonuses set beside their empty label as headings of their own", () => {
        const s = ["CHOOSE BACKGROUND", "LAMPLIGHTERS RULES"];
        const entries = [
            entry("LAMPLIGHTERS RULES", 20, ["CHOOSE BACKGROUND"]),
            entry("STARTING SKILLS", 20, s, "Lantern Lore (Reeds)"),
            entry("BACKGROUND BONUSES", 20, s),
            entry("Steady Hands: A lamplighter", 20, s, "never spills oil."),
            entry("Night Eyes: The lamplighter", 20, s, "sees in the dark."),
            entry("BACKGROUND APTITUDE", 20, s, "Finesse"),
        ];
        const [origin] = readOriginPaths(entries, STEPS, NO_HEADS);
        expect(origin?.grants["specialAbilities"]).toEqual([
            { name: "Steady Hands", description: "A lamplighter never spills oil." },
            { name: "Night Eyes", description: "The lamplighter sees in the dark." },
        ]);
        expect(origin?.grants["aptitudes"]).toEqual(["Finesse"]);
    });

    it("reads an ability whose line ran on into the label's prose", () => {
        const s = ["CHOOSE ROLE", "LAMPLIGHTER RULES"];
        const entries: Entry[] = [
            entry("LAMPLIGHTER RULES", 30, ["CHOOSE ROLE"]),
            entry("ROLE APTITUDES", 30, s, "Finesse"),
            {
                ...entry("ROLE BONUS", 30, s, "(see the lamp rules), he relights it.\n\nNarrative."),
                fields: [["Steady Hands", "When a lamp gutters"]],
            },
        ];
        const [origin] = readOriginPaths(entries, STEPS, NO_HEADS);
        expect(origin?.grants["specialAbilities"]).toEqual([
            {
                name: "Steady Hands",
                description: "When a lamp gutters (see the lamp rules), he relights it.",
            },
        ]);
    });

    it("reads a label's own value, not a field set beside it", () => {
        const s = ["CHOOSE HOME WORLD", "REED WORLD RULES"];
        const entries: Entry[] = [
            entry("REED WORLD", 10, ["CHOOSE HOME WORLD"], "The damp and patient folk of the reeds."),
            entry("REED WORLD RULES", 10, ["CHOOSE HOME WORLD"]),
            {
                ...entry("FATE THRESHOLD", 10, s, "2 (Patron’s Blessing 9+)"),
                fields: [["Wader", "Ignores marsh terrain."]],
            },
            entry("HOME WORLD APTITUDE", 10, s, "Agility"),
            entry("WOUNDS", 10, s, "A reed worlder starts with 7+1d5 wounds."),
        ];
        const [origin] = readOriginPaths(entries, STEPS, NO_HEADS);
        expect(origin?.grants["fateThreshold"]).toBe(2);
        expect(origin?.grants["specialAbilities"]).toEqual([]);
    });

    it("reads a bonus whose label was read as a paragraph of another label's prose", () => {
        const s = ["CHOOSE HOME WORLD", "REED WORLD RULES"];
        const entries: Entry[] = [
            entry("REED WORLD", 10, ["CHOOSE HOME WORLD"], "The damp and patient folk of the reeds."),
            entry("REED WORLD RULES", 10, ["CHOOSE HOME WORLD"]),
            entry(
                "FATE THRESHOLD",
                10,
                s,
                "2 (Patron’s Blessing 9+)\n\nhome world bonus Wader: A reed worlder ignores marsh terrain.",
            ),
            entry("HOME WORLD APTITUDE", 10, s, "Agility"),
            entry("WOUNDS", 10, s, "A reed worlder starts with 7+1d5 wounds."),
        ];
        const [origin] = readOriginPaths(entries, STEPS, NO_HEADS);
        expect(origin?.grants["fateThreshold"]).toBe(2);
        expect(origin?.grants["specialAbilities"]).toEqual([
            { name: "Wader", description: "A reed worlder ignores marsh terrain." },
        ]);
    });

    it("turns 'or' into choices and parenthesised specialisations into grants", () => {
        const s = ["CHOOSE BACKGROUND", "LAMPLIGHTERS RULES"];
        const entries = [
            entry("LAMPLIGHTERS RULES", 20, ["CHOOSE BACKGROUND"]),
            entry("STARTING SKILLS", 20, s, "Lantern Lore (Reeds, Tides), Hush or Glow"),
            entry("STARTING TALENTS", 20, s, "Wick Training (Oil or Tallow)"),
            entry("BACKGROUND APTITUDE", 20, s, "Finesse or Offence"),
        ];
        const [origin] = readOriginPaths(entries, STEPS, NO_HEADS);
        expect(origin?.step.key).toBe("background");
        expect(origin?.grants["skills"]).toEqual([
            { name: "Lantern Lore", specialization: "Reeds", level: "known" },
            { name: "Lantern Lore", specialization: "Tides", level: "known" },
        ]);
        const choices = origin?.grants["choices"] as { type: string; options: unknown[] }[];
        expect(choices.map((c) => c.type)).toEqual(["skill", "talent", "aptitude"]);
    });

    it("names a rules block by a 'Kind: Name' heading it extends", () => {
        const s = ["NEW PATHS", "LAMPLIGHTER RULES"];
        const entries = [
            entry("NEW ROLE: LAMPLIGHTER", 40, ["NEW PATHS"], "Keepers of the wick."),
            entry("LAMPLIGHTER RULES", 40, ["NEW PATHS"]),
            entry("ROLE APTITUDES", 40, s, "Finesse, Perception"),
            entry("ROLE TALENT", 40, s, "Wick Training"),
        ];
        const [origin] = readOriginPaths(entries, STEPS, NO_HEADS);
        expect(origin?.name).toBe("LAMPLIGHTER");
        expect(origin?.description).toBe("Keepers of the wick.");
    });

    it("takes a block bought with experience as an elite advance when nothing names its step", () => {
        const s = ["NEW PATHS", "WARDEN SPECIAL RULES"];
        const entries = [
            entry("WARDEN", 50, ["NEW PATHS"], "Keepers of the gate."),
            entry("WARDEN SPECIAL RULES", 50, ["NEW PATHS"]),
            entry("EXPERIENCE COST", 50, s, "300 xp"),
            entry("PREREQUISITES", 50, s, "Willpower 35"),
            entry("EQUIPMENT", 50, s, "Lantern"),
        ];
        const [origin] = readOriginPaths(entries, STEPS, NO_HEADS);
        expect(origin?.name).toBe("WARDEN");
        expect(origin?.step.key).toBe("elite");
        // Its price and requirement are its content even when it grants nothing listed.
        const [priced] = readOriginPaths(entries.slice(0, -1), STEPS, NO_HEADS);
        expect([priced?.name, priced?.xpCost, priced?.requirements]).toEqual(["WARDEN", 300, "Willpower 35"]);
    });

    it("takes the step from the page's running head, and offers listed special abilities", () => {
        const steps = TARGETS.dw.originSteps;
        const s = ["LANTERN KEEPERS", "WICK WARDEN"];
        const entries = [
            entry("WICK WARDEN", 70, ["LANTERN KEEPERS"], "Wardens tend the wicks."),
            entry(
                "STARTING SKILLS",
                71,
                s,
                "The Warden begins with Lantern Lore (Reeds) and Wick-Use as Trained Advanced Skills.",
            ),
            // Set in the other column, before its sibling label.
            entry("STEADY FLAME", 71, [...s, "STARTING SKILLS"], "The flame never gutters."),
            entry("SPECIAL ABILITY", 71, s, "Choose one of the following:"),
            entry("BRIGHT WICK", 71, [...s, "SPECIAL ABILITY"], "Light carries twice as far."),
        ];
        expect(readOriginPaths(entries, steps, NO_HEADS)).toEqual([]);
        const [origin] = readOriginPaths(entries, steps, new Map([[70, ["II: Specialities"]]]));
        expect(origin?.name).toBe("WICK WARDEN");
        expect(origin?.step.key).toBe("speciality");
        expect(origin?.grants["skills"]).toEqual([
            { name: "Lantern Lore", specialization: "Reeds", level: "trained" },
            { name: "Wick-Use", specialization: "", level: "trained" },
        ]);
        // A single skill the origin "gains" at a rank is granted at that rank.
        const gains = entries.map((e) =>
            e.heading.text === "STARTING SKILLS"
                ? { ...e, body: "The Warden gains Lantern Lore (Reeds) as a Trained Advanced Skill." }
                : e,
        );
        const [gained] = readOriginPaths(gains, steps, new Map([[70, ["II: Specialities"]]]));
        expect(gained?.grants["skills"]).toEqual([
            { name: "Lantern Lore", specialization: "Reeds", level: "trained" },
        ]);
        expect(origin?.grants["choices"]).toEqual([
            {
                type: "specialAbility",
                label: "Special Ability",
                count: 1,
                options: [{ name: "Bright Wick", description: "Light carries twice as far." }],
            },
        ]);
    });

    it("ignores a section that only describes a step in prose", () => {
        const s = ["ELITE ADV ANCES", "GENERAL RULES"];
        const entries = [
            entry("GENERAL RULES", 30, ["ELITE ADV ANCES"]),
            entry("INSTANT CHANGES", 30, s, "Explains what changes."),
            entry("UNLOCKED ADVANCES", 30, s, "Explains what unlocks."),
        ];
        expect(readOriginPaths(entries, STEPS, NO_HEADS)).toEqual([]);
    });
});

describe("origin tables", () => {
    it("reads one origin per row, skipping the roll band", () => {
        const rows = [
            ["01-05", "The reeds remember.", "Increase this character's Perception by 5."],
            ["06-10", "Silence is a lantern.", "This character gains the Hush talent."],
        ];
        const divination = STEPS.find((s) => s.key === "divination");
        if (divination === undefined) {
            throw new Error("the default target has a divination step");
        }
        const origins = readOriginTable(divination, rows, 7);
        expect(origins.map((o) => [o.name, o.modifiers])).toEqual([
            ["The reeds remember.", { perception: 5 }],
            ["Silence is a lantern.", {}],
        ]);
        expect(origins.every((o) => o.fromTable === true && o.pageIndex === 7)).toBe(true);
    });

    it("reads signed characteristic changes in a row's effect", () => {
        const pride = TARGETS.bc.originSteps.find((s) => s.key === "pride");
        if (pride === undefined) {
            throw new Error("the target has a pride step");
        }
        const [origin] = readOriginTable(
            pride,
            [
                [
                    "3",
                    "Lanterncraft",
                    "Fine work. Characteristic modifier: +1 Renown, +3 Agility, –3 Weapon Skill.",
                ],
            ],
            70,
        );
        expect(origin?.modifiers).toEqual({ agility: 3, weaponSkill: -3 });
    });

    it("names an origin by the quotation or the lead before a colon that opens its cell", () => {
        expect(originCellName("“The reeds remember.” Increase Perception by 5.")).toEqual({
            name: "“The reeds remember.”",
            rest: "Increase Perception by 5.",
        });
        expect(originCellName("Marsh World: Marsh folk are patient and hard to startle.")).toEqual({
            name: "Marsh World",
            rest: "Marsh folk are patient and hard to startle.",
        });
        expect(originCellName("Silence is a lantern.")).toEqual({ name: "Silence is a lantern.", rest: "" });
        expect(originCellName("and so it goes.")).toBeNull();
    });
});

describe("origins with inline fields", () => {
    const dh1 = TARGETS.dh1.originSteps;
    const fielded = (heading: string, fields: [string, string][], sections: string[]): Entry => ({
        heading: { text: heading, size: 10, style: "h", pageIndex: 36 },
        sections,
        fields,
        body: "Lamplighters of the reed worlds.",
    });

    it("reads a priced package requiring earlier steps as the step its section names", () => {
        const [origin] = readFieldedOrigins(
            [
                fielded(
                    "WICK GUILD RUNNER",
                    [
                        ["Home World", "Reed Born."],
                        ["Career", "Lamplighter"],
                        ["Cost", "100 xp"],
                        ["Skills", "Lantern Lore (Reeds)"],
                        ["Talents", "Wick Training (Oil)"],
                    ],
                    ["IV: Lamps", "Background Packages"],
                ),
            ],
            dh1,
        );
        expect(origin?.name).toBe("WICK GUILD RUNNER");
        expect(origin?.step.key).toBe("background");
        expect(origin?.xpCost).toBe(100);
        expect(origin?.requirements).toBe("Home World: Reed Born. Career: Lamplighter");
        expect(origin?.grants["skills"]).toEqual([
            { name: "Lantern Lore", specialization: "Reeds", level: "known" },
        ]);
    });

    it("takes grants from the sub-headings under a priced package", () => {
        const sections = ["IV: Lamps", "Background Packages"];
        const [origin] = readFieldedOrigins(
            [
                fielded("THE EMBER VAULTS", [["Package Cost", "200 xp"]], sections),
                {
                    // "Effects" set larger than the package headings: not nested, still its grants.
                    ...fielded("Effects", [["Talents", "You gain Wick Training (Oil)"]], sections),
                    heading: { text: "Effects", size: 12, style: "effects", pageIndex: 36 },
                    body: "Apply all of the following changes to your character.",
                },
                fielded("THE NEXT PACKAGE", [["Package Cost", "100 xp"]], sections),
            ],
            dh1,
        );
        expect(origin?.xpCost).toBe(200);
        expect(origin?.requirements).toBeUndefined();
        expect((origin?.grants["talents"] as unknown[]).length).toBeGreaterThan(0);
    });

    it("reads no origin from a priced heading that grants nothing (a price list)", () => {
        const sections = ["IV: Lamps", "Background Packages"];
        const priceList = [fielded("WICK ADVANCES", [["Cost", "100 xp"]], sections)];
        expect(readFieldedOrigins(priceList, dh1)).toEqual([]);
    });

    it("reads nothing from an entry without a price or a section naming its step", () => {
        const fields: [string, string][] = [
            ["Home World", "Reed Born."],
            ["Cost", "100 xp"],
        ];
        expect(
            readFieldedOrigins(
                [fielded("LAMP", [["Home World", "Reed Born."]], ["Background Packages"])],
                dh1,
            ),
        ).toEqual([]);
        expect(readFieldedOrigins([fielded("LAMP", fields, ["IV: Lamps"])], dh1)).toEqual([]);
    });
});

describe("origins granted by inline fields", () => {
    const bc = TARGETS.bc.originSteps;
    const at = (
        text: string,
        style: string,
        sections: string[],
        fields: [string, string][] = [],
        body = "",
    ): Entry => ({ heading: { text, size: 10, style, pageIndex: 48 }, sections, fields, body });

    it("names an origin by its heading's words before its field labels, under a section naming the step", () => {
        const origins = readInlineOrigins(
            [
                at("STAGE 1: CHOOSE A RACE", "chapter", ["Lamps"], [], "Pick one."),
                at("LAMPWRIGHTS", "section", ["Lamps", "Stage 1: Choose a Race"], [], "Makers of lamps."),
                at(
                    "LAMPWRIGHT STARTING ABILITIES",
                    "sub",
                    ["Stage 1: Choose a Race", "LAMPWRIGHTS"],
                    [
                        ["Starting Skills", "Glow Lore (Wicks), Hush, Wading."],
                        ["Starting Traits", "Dim Sight, Lantern Bearer (+2)."],
                    ],
                ),
            ],
            bc,
        );
        expect(origins.map((o) => [o.name, o.step.key, o.description])).toEqual([
            ["Lampwright", "race", "Makers of lamps."],
        ]);
        expect(origins[0]?.grants["skills"]).toEqual([
            { name: "Glow Lore", specialization: "Wicks", level: "known" },
            { name: "Hush", specialization: "", level: "known" },
            { name: "Wading", specialization: "", level: "known" },
        ]);
        expect(origins[0]?.grants["traits"]).toEqual([
            { name: "Dim Sight" },
            { name: "Lantern Bearer (+2)" },
        ]);
    });

    it("names an origin by its section, less the step's own words, when the heading's words before its labels only connect", () => {
        const rt = TARGETS.rt.originSteps;
        const origins = readInlineOrigins(
            [
                at("LAMPWRIGHT CAREER PATH", "display", ["Careers"], [], "Keepers of the lamps."),
                // The heading "Starting Skills, Talents, and Gear" read as two: its second line keeps the fields.
                at("STARTING SKILLS, TALENTS,", "sub", ["Careers", "LAMPWRIGHT CAREER PATH"]),
                at(
                    "AND GEAR",
                    "sub2",
                    ["Careers", "LAMPWRIGHT CAREER PATH"],
                    [
                        ["Starting Skills", "Wading, Hush."],
                        ["Starting Talents", "Steady Hand."],
                        ["Starting Gear", "A lamp."],
                    ],
                ),
            ],
            rt,
        );
        expect(origins.map((o) => [o.name, o.step.key])).toEqual([["Lampwright", "career"]]);
        expect(withoutStepLabel("Lampwright Career Path", ["career"])).toBe("Lampwright");
        expect(withoutStepLabel("Career Path", ["career"])).toBe("Career Path");
        // A display heading's letters split by the text layer.
        expect(withoutStepLabel("Lampwright C areer P ath", ["career"])).toBe("Lampwright");
        expect(withoutStepLabel("Lore of the Lamp", ["lure of the void"])).toBe("Lore of the Lamp");
    });

    it("names an origin by the earlier heading it extends, its step by a section naming it anywhere", () => {
        const rt = TARGETS.rt.originSteps;
        const sections = ["Creation", "Home World Options"];
        const origins = readInlineOrigins(
            [
                at("Home World Options", "display", ["Creation"], [], "Pick one."),
                at("reed World", "name", sections, [], "Born among the reeds."),
                at("Reed World Characters", "sub", sections, [
                    ["Starting Skills", "Wading, Hush."],
                    ["Starting Wounds", "Twice the Toughness bonus."],
                ]),
            ],
            rt,
        );
        expect(origins.map((o) => [o.name, o.step.key, o.description])).toEqual([
            ["Reed World", "homeWorld", "Born among the reeds."],
        ]);
    });

    it("reads an inline origin's fields naming no grant as rules of its own", () => {
        const rt = TARGETS.rt.originSteps;
        const sections = ["Creation", "Home World Options"];
        const origins = readInlineOrigins(
            [
                at("reed World", "name", sections, [], "Born among the reeds."),
                at("Reed World Characters", "sub", sections, [
                    ["Starting Skills", "Wading, Hush."],
                    ["Mud Footed", "Bogs are not Difficult Terrain for you."],
                    ["1-2", "A roll band, not a rule."],
                    ["Starting Wounds", "Twice the Toughness bonus."],
                    ["StartingAptitudes", "Wading"],
                ]),
            ],
            rt,
        );
        expect(origins[0]?.rules).toEqual([
            { name: "Mud Footed", description: "Bogs are not Difficult Terrain for you." },
        ]);
        // A label whose words a text layer joined still reads as its grant.
        expect(origins[0]?.grants["aptitudes"]).toEqual(["Wading"]);
    });

    it("reads an origin's abilities printed apart under a heading naming whose they are", () => {
        const rt = TARGETS.rt.originSteps;
        const abilities = readOriginAbilities(
            [
                at(
                    "LAMPLIGHTER SPECIAL ABILITY",
                    "sub",
                    ["Career Paths", "Special Abilities"],
                    [["Steady Flame", "Once per round, relight a lamp."]],
                ),
                at("SPECIAL ABILITIES", "sub", ["Career Paths"], [["Unnamed", "No origin named."]]),
                at("Wick Special Ability", "sub", ["Lamps"], [["Trim", "Not under a step."]]),
            ],
            rt,
        );
        expect(abilities.map((a) => [a.origin, a.step.key, a.rules])).toEqual([
            [
                "Lamplighter",
                "career",
                [{ name: "Steady Flame", description: "Once per round, relight a lamp." }],
            ],
        ]);
        expect(sameOrigin("Arch-militant", "ARCH-MILITANT")).toBe(true);
    });

    it("reads origins printed as headings with effect fields under a section naming a step", () => {
        const rt = TARGETS.rt.originSteps;
        const sections = ["Creation", "BIRTHRIGHT"];
        const origins = readEffectOrigins(
            [
                at("BIRTHRIGHT", "display", ["Creation"], [], "Where you were raised."),
                at(
                    "lamp-born",
                    "name",
                    sections,
                    [["Effect", "You gain +5 Perception but -5 Agility."]],
                    "Raised by lamps.",
                ),
                at("WICKED", "name", sections, [
                    ["Bright Eyes", "You gain the Keen Eye talent."],
                    ["Dim Wits", "Reduce your Intelligence by 3."],
                ]),
                at("Prose Only", "name", sections, [], "No rules."),
            ],
            rt,
        );
        expect(origins.map((o) => [o.name, o.step.key, o.modifiers])).toEqual([
            ["Lamp-born", "birthright", { perception: 5, agility: -5 }],
            ["WICKED", "birthright", { intelligence: -3 }],
        ]);
        expect(origins[1]?.effect).toBe(
            "Bright Eyes: You gain the Keen Eye talent.\n\nDim Wits: Reduce your Intelligence by 3.",
        );
    });

    it("reads an effect's bulleted options, set among the prose, as rules offered as a choice", () => {
        const rt = TARGETS.rt.originSteps;
        const sections = ["Creation", "BIRTHRIGHT"];
        const [origin] = readEffectOrigins(
            [
                at(
                    "Wick-born",
                    "name",
                    sections,
                    [["Effect", "Choose one of the following results."]],
                    "Raised by wicks.\n\n• Smoky: You gain +3 Perception. • Waxen Hands: You suffer -3 Agility.",
                ),
            ],
            rt,
        );
        expect(origin?.description).toBe("Raised by wicks.");
        expect(origin?.rules).toEqual([
            { name: "Smoky", description: "You gain +3 Perception.", choice: "Effect" },
            { name: "Waxen Hands", description: "You suffer -3 Agility.", choice: "Effect" },
        ]);
        expect(origin?.effect).toContain("• Waxen Hands: You suffer -3 Agility.");
    });

    it("names an origin by its section when the heading is all labels, its step by a sibling heading", () => {
        const origins = readInlineOrigins(
            [
                at("STAGE 3: SELECT AN ARCHETYPE", "display", ["Lamps"], [], "Pick one."),
                at(
                    "W ickkeeper",
                    "display",
                    ["Lamps"],
                    [],
                    "Keepers of the wick. A Wickkeeper never sleeps.",
                ),
                at(
                    "SKILLS, TALENTS & GEAR",
                    "sub",
                    ["Lamps", "W ickkeeper"],
                    [
                        ["Characteristic Bonus", "Wickkeepers gain +5 Perception."],
                        ["Starting Talents", "Steady Hand or Keen Eye"],
                        ["Starting Gear", "Lantern, wick shears"],
                        ["Wounds", "12+1d5"],
                    ],
                ),
            ],
            bc,
        );
        expect(origins.map((o) => [o.name, o.step.key, o.modifiers])).toEqual([
            ["Wickkeeper", "archetype", { perception: 5 }],
        ]);
        expect(origins[0]?.grants["woundsFormula"]).toBe("12+1d5");
        expect(origins[0]?.grants["equipment"]).toEqual([
            { name: "Lantern", quantity: 1 },
            { name: "Wick Shears", quantity: 1 },
        ]);
    });

    it("keeps a signed wound or Fate change out of the formula, as a resource modifier", () => {
        const origins = readInlineOrigins(
            [
                at("STAGE 4: SELECT A PRIDE", "display", ["Lamps"], [], "Pick one."),
                at("Ember Heart", "display", ["Lamps"], [], "The flame never dies."),
                at(
                    "SKILLS, TALENTS & GEAR",
                    "sub",
                    ["Lamps", "Ember Heart"],
                    [
                        ["Characteristic Bonus", "Gain +5 Toughness."],
                        ["Starting Talents", "Steady Hand"],
                        ["Wounds", "+2"],
                        ["Fate", "−1"],
                    ],
                ),
            ],
            bc,
        );
        expect(origins.map((o) => [o.name, o.step.key, o.resources])).toEqual([
            ["Ember Heart", "pride", { wounds: 2, fate: -1 }],
        ]);
        expect(origins[0]?.grants["woundsFormula"]).toBe("");
        expect(origins[0]?.grants["fateThreshold"]).toBe(0);
        const body = buildOriginPath({
            name: "Ember Heart",
            step: { key: "pride", index: 3 },
            line: "bc",
            book: "lamps",
            page: "1",
            description: "",
            grants: origins[0]?.grants ?? {},
            characteristics: origins[0]?.modifiers ?? {},
            ...(origins[0]?.resources === undefined ? {} : { resources: origins[0].resources }),
        });
        const system = body["system"] as { modifiers: unknown; grants: Record<string, unknown> };
        expect(system.modifiers).toEqual({
            characteristics: { toughness: 5 },
            resources: { wounds: 2, fate: -1 },
        });
        // The system declares no grants.wounds (#688): the bonus has one home.
        expect(system.grants).not.toHaveProperty("wounds");
    });

    it("flags an origin granting a Psy Rating as making a psyker, never one asking for it (#681)", () => {
        const read = (fields: [string, string][]): ReturnType<typeof readInlineOrigins> =>
            readInlineOrigins(
                [
                    at("STAGE 2: SELECT AN ARCHETYPE", "display", ["Lamps"], [], "Pick one."),
                    at("Flamewright", "display", ["Lamps"], [], "Fire answers the call."),
                    at("SKILLS, TALENTS & GEAR", "sub", ["Lamps", "Flamewright"], fields),
                ],
                bc,
            );
        const granted = read([
            ["Starting Talents", "Steady Hand"],
            ["Starting Traits", "Psy Rating 2"],
            ["Starting Gear", "Lantern"],
        ]);
        expect(granted[0]?.grantsPsychicPowers).toBe(true);
        const body = buildOriginPath({
            name: "Flamewright",
            step: { key: "archetype", index: 2 },
            line: "bc",
            book: "BC: Lamps",
            page: "1",
            description: "",
            grants: granted[0]?.grants ?? {},
            characteristics: {},
            grantsPsychicPowers: true,
        });
        expect((body["system"] as Record<string, unknown>)["grantsPsychicPowers"]).toBe(true);
        const asked = read([
            ["Prerequisites", "Psy Rating 3"],
            ["Starting Talents", "Steady Hand"],
            ["Starting Gear", "Lantern"],
        ]);
        expect(asked.map((o) => o.name)).toEqual(["Flamewright"]);
        expect(asked[0]?.grantsPsychicPowers).toBeUndefined();
        // A psy rating others have, named in a rule, grants none.
        const mentioned = read([
            ["Starting Talents", "Steady Hand"],
            ["Benefits", "• Gains the Hush talent. • Anyone who has a psy rating finds the character cold."],
            ["Starting Gear", "Lantern"],
        ]);
        expect(mentioned[0]?.grantsPsychicPowers).toBeUndefined();
        const stated = read([
            ["Starting Talents", "Steady Hand"],
            ["Benefits", "• Gains the Hush trait and a psy rating of 1."],
            ["Starting Gear", "Lantern"],
        ]);
        expect(stated[0]?.grantsPsychicPowers).toBe(true);
    });

    it("flags an origin granting the psyker trait as making a psyker", () => {
        const origins = readInlineOrigins(
            [
                at("STAGE 2: SELECT AN ARCHETYPE", "display", ["Lamps"], [], "Pick one."),
                at("Flamewright", "display", ["Lamps"], [], "Fire answers the call."),
                at(
                    "SKILLS, TALENTS & GEAR",
                    "sub",
                    ["Lamps", "Flamewright"],
                    [
                        ["Starting Talents", "Steady Hand"],
                        ["Starting Traits", "Psyker"],
                        ["Starting Gear", "Lantern"],
                    ],
                ),
            ],
            bc,
        );
        expect(origins[0]?.grantsPsychicPowers).toBe(true);
    });

    it("grants a skill at the first level of the line's skill ladder", () => {
        expect(baseSkillLevel("dh2")).toBe("known");
        expect(baseSkillLevel("rt")).toBe("trained");
        const grants = {
            skills: [
                { name: "Lamp Lore", specialization: "", level: "known" },
                { name: "Glowcraft", specialization: "", level: "experienced" },
            ],
        };
        expect(withSkillLevelBase(grants, "trained")["skills"]).toEqual([
            { name: "Lamp Lore", specialization: "", level: "trained" },
            { name: "Glowcraft", specialization: "", level: "experienced" },
        ]);
        expect(withSkillLevelBase(grants, "known")).toEqual(grants);
    });

    it("names no origin by a word leading the grant headings of many origins alike", () => {
        const archetype = (name: string): Entry[] => [
            at(name, "display", ["Lamps"], [], "Fire answers the call."),
            at(
                "STARTING skills, TALENTS & gear",
                "sub",
                ["Lamps", name],
                [
                    ["Talents", "Steady Hand"],
                    ["Gear", "Lantern"],
                ],
            ),
        ];
        const origins = readInlineOrigins(
            [
                at("STAGE 2: SELECT AN ARCHETYPE", "display", ["Lamps"], [], "Pick one."),
                ...archetype("Flamewright"),
                ...archetype("Wickwarden"),
                ...archetype("Glowmonger"),
            ],
            bc,
        );
        expect(origins.map((o) => o.name)).not.toContain("Starting");
    });

    it("reads a skill without the characteristic tag printed after it", () => {
        const origins = readInlineOrigins(
            [
                at("STAGE 2: SELECT AN ARCHETYPE", "display", ["Lamps"], [], "Pick one."),
                at("Flamewright", "display", ["Lamps"], [], "Fire answers the call."),
                at(
                    "SKILLS, TALENTS & GEAR",
                    "sub",
                    ["Lamps", "Flamewright"],
                    [
                        [
                            "Starting Skills",
                            "Glowcraft (Fel), Lamp Lore (Wicks) (Int), Tongue (High Wick, Low Wick) (Int)",
                        ],
                        ["Starting Talents", "Steady Hand"],
                        ["Starting Gear", "Lantern"],
                    ],
                ),
            ],
            bc,
        );
        expect(
            (origins[0]?.grants["skills"] as { name: string; specialization: string }[]).map((s) => [
                s.name,
                s.specialization,
            ]),
        ).toEqual([
            ["Glowcraft", ""],
            ["Lamp Lore", "Wicks"],
            ["Tongue", "High Wick"],
            ["Tongue", "Low Wick"],
        ]);
    });

    it("reads a grant list set in a sentence opening on what it grants, without its kind or the words after it", () => {
        const origins = readInlineOrigins(
            [
                at("STAGE 2: SELECT AN ARCHETYPE", "display", ["Lamps"], [], "Pick one."),
                at("Flamewright", "display", ["Lamps"], [], "Fire answers the call."),
                at(
                    "SKILLS, TALENTS & GEAR",
                    "sub",
                    ["Lamps", "Flamewright"],
                    [
                        [
                            "Starting Skills",
                            "Flamewrights are well read. You begin play with Glowcraft (Int), Tongue (High Wick) (Int), and Tongue (Low Wick) (Int) as Advanced Skills. 18",
                        ],
                        [
                            "Starting Talents",
                            "The character gains the benefit of the Steady Hand Talent, as you were taught.",
                        ],
                        ["Starting Gear", "Lantern"],
                    ],
                ),
            ],
            bc,
        );
        expect(origins[0]?.grants["talents"]).toEqual([{ name: "Steady Hand", specialization: "" }]);
        expect(
            (origins[0]?.grants["skills"] as { name: string; specialization: string }[]).map((s) => [
                s.name,
                s.specialization,
            ]),
        ).toEqual([
            ["Glowcraft", ""],
            ["Tongue", "High Wick"],
            ["Tongue", "Low Wick"],
        ]);
    });

    it("reads a bare list's last two items joined by 'and' after a bracket, without its kind or a page reference", () => {
        const origins = readInlineOrigins(
            [
                at("STAGE 2: SELECT AN ARCHETYPE", "display", ["Lamps"], [], "Pick one."),
                at("Flamewright", "display", ["Lamps"], [], "Fire answers the call."),
                at(
                    "SKILLS, TALENTS & GEAR",
                    "sub",
                    ["Lamps", "Flamewright"],
                    [
                        ["Starting Skills", "Lamp Lore (Wicks) (Int) and Glowcraft (Str) as Basic Skills."],
                        ["Starting Talents", "Lantern Training (Brass) and Steady Hand (see page 50)."],
                        ["Starting Gear", "Lantern"],
                    ],
                ),
            ],
            bc,
        );
        expect(
            (origins[0]?.grants["skills"] as { name: string; specialization: string }[]).map((s) => [
                s.name,
                s.specialization,
            ]),
        ).toEqual([
            ["Lamp Lore", "Wicks"],
            ["Glowcraft", ""],
        ]);
        expect(origins[0]?.grants["talents"]).toEqual([
            { name: "Lantern Training", specialization: "Brass" },
            { name: "Steady Hand", specialization: "" },
        ]);
    });

    it("grants a talent's listed specialisations and offers the alternatives among them", () => {
        const origins = readInlineOrigins(
            [
                at("STAGE 2: SELECT AN ARCHETYPE", "display", ["Lamps"], [], "Pick one."),
                at("Flamewright", "display", ["Lamps"], [], "Fire answers the call."),
                at(
                    "SKILLS, TALENTS & GEAR",
                    "sub",
                    ["Lamps", "Flamewright"],
                    [
                        ["Starting Skills", "Lamp Lore"],
                        ["Starting Talents", "Wick Training (Tallow, and Beeswax or Oil)"],
                        ["Starting Gear", "Lantern"],
                    ],
                ),
            ],
            bc,
        );
        expect(origins[0]?.grants["talents"]).toEqual([{ name: "Wick Training", specialization: "Tallow" }]);
        expect(origins[0]?.grants["choices"]).toEqual([
            {
                type: "talent",
                label: "Starting Talents",
                count: 1,
                options: [
                    {
                        name: "Wick Training",
                        label: "Wick Training",
                        value: "Wick Training",
                        specializations: ["Beeswax", "Oil"],
                    },
                ],
            },
        ]);
    });

    it("reads nothing from a single grant, a priced block, or a section naming no step", () => {
        const sections = ["Lamps", "Stage 1: Choose a Race"];
        const single = at("GLOW", "sub", sections, [["Starting Skills", "Hush"]]);
        const priced = at("GLOW", "sub", sections, [
            ["Cost", "100 xp"],
            ["Starting Skills", "Hush"],
            ["Starting Talents", "Keen Eye"],
        ]);
        const elsewhere = at(
            "GLOW",
            "sub",
            ["Lamps", "Lantern Upkeep"],
            [
                ["Starting Skills", "Hush"],
                ["Starting Talents", "Keen Eye"],
            ],
        );
        expect(readInlineOrigins([single, priced, elsewhere], bc)).toEqual([]);
    });
});

describe("origins each under a heading of their own", () => {
    const display = (text: string, pageIndex: number, sections: string[], body = ""): Entry => ({
        ...entry(text, pageIndex, sections, body),
        heading: { text, size: 30, style: "d", pageIndex },
    });
    const part = ["Choose the Background"];

    it("reads a heading whose rules repeat its name under a section closing on a step", () => {
        const entries: Entry[] = [
            display("Lamp Wardens", 7, part, "Keepers of the long wicks."),
            // A heading set apart between them does not end the origin's rules.
            entry("TRIMMING AT DUSK", 8, ["Wick Lore", "Dusk"]),
            entry("LAMP WARDENS PASTS", 9, [...part, "Lamp Wardens"]),
            entry("LAMP WARDENS SOLO ABILITY", 10, [...part, "Lamp Wardens"]),
            display("Reed Cutters", 12, part, "Who work the marsh."),
            // One heading repeating the name is not enough.
            entry("REED CUTTERS PASTS", 13, [...part, "Reed Cutters"]),
        ];
        expect(
            readHeadedOrigins(entries, STEPS).map((o) => [o.name, o.step.key, o.pageIndex, o.description]),
        ).toEqual([["Lamp Wardens", "background", 7, "Keepers of the long wicks."]]);
    });

    it("counts a heading that holds the origin's name, singular or plural, but not a stray pair of letters", () => {
        const entries: Entry[] = [
            display("Lamp Wardens", 7, part),
            entry("CREATING A LAMP WARDEN CHARACTER", 8, [...part, "Lamp Wardens"]),
            entry("LAMP WARDENS ADVENTURE SEED", 8, [...part, "Lamp Wardens"]),
            display("E a", 9, part),
            entry("READING A LAMP", 9, [...part, "E a"]),
            entry("REACHING AN EAVE", 9, [...part, "E a"]),
        ];
        expect(readHeadedOrigins(entries, STEPS).map((o) => o.name)).toEqual(["Lamp Wardens"]);
    });

    it("reads none where the step's name does not close the section", () => {
        const wargear = ["Background Wargear"];
        const entries: Entry[] = [
            display("Followers", 20, wargear),
            entry("FOLLOWERS IN THE FIELD", 21, [...wargear, "Followers"]),
            entry("FOLLOWERS WITHOUT SHEETS", 22, [...wargear, "Followers"]),
        ];
        expect(readHeadedOrigins(entries, STEPS)).toEqual([]);
    });

    it('reads a heading another heading names with the step\'s label ("<Name> Backgrounds")', () => {
        const book = ["Lamp Book"];
        const entries: Entry[] = [
            display("THE LA MP WARDENS", 7, book, "The Lamp Wardens keep the wicks."),
            entry("LAMP WARDENS PASTS", 8, [...book, "THE LA MP WARDENS"]),
            entry("LAMP WARDENS NAMES", 8, [...book, "THE LA MP WARDENS"]),
            display("Reed Cutters", 9, book),
            entry("REED CUTTERS PASTS", 9, [...book, "Reed Cutters"]),
            entry("REED CUTTERS NAMES", 9, [...book, "Reed Cutters"]),
            display("Lamp Wardens Backgrounds", 12, book),
        ];
        expect(readHeadedOrigins(entries, STEPS).map((o) => [o.name, o.step.key])).toEqual([
            ["Lamp Wardens", "background"],
        ]);
    });

    it('reads none in a section telling how to make one ("Creating Your Own Background")', () => {
        const how = ["Creating Your Own Background"];
        const entries: Entry[] = [
            display("Oaths", 4, how),
            entry("OATHS SWORN", 4, [...how, "Oaths"]),
            entry("OATHS BROKEN", 5, [...how, "Oaths"]),
        ];
        expect(readHeadedOrigins(entries, STEPS)).toEqual([]);
    });
});

describe("rules blocks named by labels alone", () => {
    it('reads no origin from a heading of grant labels ("Skill and Talent Advances")', () => {
        const book = ["Choose the Background"];
        const entries: Entry[] = [
            entry("SKILL AND TALENT ADVANCES", 4, book, "How advances are bought."),
            entry("Skills", 4, [...book, "SKILL AND TALENT ADVANCES"], "Trimming"),
            entry("Talents", 4, [...book, "SKILL AND TALENT ADVANCES"], "Wick Ward"),
        ];
        expect(readOriginPaths(entries, STEPS, NO_HEADS)).toEqual([]);
    });
});

describe("origins a step's roll table lists", () => {
    const home = TARGETS.dh1.originSteps;
    const book = ["Making a Lamplighter"];
    const table = entry(
        "Roll Result (D100)",
        2,
        book,
        "Roll on Table 1-1: Random Home World. 01-30 Wick World: Born to wicks. 31-60 Glass Hive: Born to glass. 61-90 Reed Fen: Born to reeds. 91-00 Oil Born: Born to oil.",
    );

    it("reads a heading the table names, plural, as an origin of that step, with its banded fate", () => {
        const entries: Entry[] = [
            table,
            entry("Wick Worlds", 3, book, "Worlds of wicks."),
            entry("WICK WORLD SKILLS", 3, [...book, "Wick Worlds"], "Trimming (Int)."),
            entry("WICK WORLD TRAITS", 3, [...book, "Wick Worlds"], "Steady hands."),
            entry(
                "FATE POINTS",
                3,
                [...book, "Wick Worlds"],
                "Roll 1d10. On a 1–5, you begin with 1 Fate Point; on a 6–9, you begin with 2 Fate Points; on a 10 you begin with 3 Fate Points.",
            ),
        ];
        const read = readOriginPaths(entries, home, NO_HEADS);
        expect(read.map((o) => [o.name, o.step.key])).toEqual([["Wick World", "homeWorld"]]);
        expect(read[0]?.grants["fateFormula"]).toBe("(1-5|=1),(6-9|=2),(10-10|=3)");
    });

    it("reads a listed origin whose own heading went unread from the headings that carry its name", () => {
        const entries: Entry[] = [
            table,
            entry("Reed Fen PCs", 5, book, "Fen folk."),
            entry("REED FEN SKILLS", 5, book, "Wading (Ag)."),
            entry("REED FEN TRAITS", 5, book, "Webbed toes."),
        ];
        expect(readOriginPaths(entries, home, NO_HEADS).map((o) => o.name)).toEqual(["Reed Fen"]);
    });

    it('reads a variant of a listed origin, "<Name> (<Origin>)", and a heading labelled Origin', () => {
        const entries: Entry[] = [table, entry("DUSKMIRE (REED FEN)", 7, book, "A darker fen.")];
        expect(readVariantOrigins(entries, home).map((o) => [o.name, o.step.key])).toEqual([
            ["Duskmire", "homeWorld"],
        ]);
        const labelled: Entry[] = [
            {
                ...entry("Origin: lamp station ii", 8, book, "A station of lamps."),
                fields: [["Origin", "Wick-71"]],
            },
        ];
        expect(readLabelledOrigins(labelled, home).map((o) => o.name)).toEqual([
            "Lamp Station II",
            "Wick-71",
        ]);
    });

    it("reads a variant whose heading is set twice, its parenthesis lost to the prose", () => {
        const entries: Entry[] = [
            table,
            entry("Duskmire FenFen", 7, book, ""),
            entry("DUSKmire FEN", 7, book, "(Reed(REED Fen)Fen)\n\nA darker fen."),
        ];
        expect(readVariantOrigins(entries, home).map((o) => [o.name, o.description])).toEqual([
            ["Duskmire Fen", "A darker fen."],
        ]);
    });
});

describe("misread display initials", () => {
    it("matches a heading word the text layer misread by the ending it shares with the clean spelling", () => {
        expect(wordPrefix("Lamp Warden [TIASTER", "Lamp Warden Master Characteristic Advances")).toBe(
            "Lamp Warden Master",
        );
        expect(wordPrefix("Lamp Warden Glow", "Lamp Warden Master Characteristic Advances")).toBeNull();
    });
});

describe("rules blocks", () => {
    it("takes no index's run of terms for a field label", () => {
        const index = ["Index"];
        const terms = "Skills Talents Gear Aptitudes Wounds Fate Lamps Wicks Reeds Marshes Tides Eaves Dusk";
        const entries: Entry[] = [
            entry("Index", 40, ["Choose the Background"], "A"),
            entry(`${terms} Oil`, 40, [...index], "B"),
            entry(`Wounds ${terms}`, 40, [...index], "12 14 20"),
        ];
        expect(readOriginPaths(entries, STEPS, NO_HEADS)).toEqual([]);
    });
});

describe("origins on the pages a step's section cites", () => {
    // Printed page = page index + 1.
    const printed = (pageIndex: number): string => String(pageIndex + 1);
    const lines = ["Creation"];
    const entries: Entry[] = [
        entry(
            "STAGE 2: CHOOSE A BACKGROUND",
            3,
            lines,
            "Pick where you served. You will find the backgrounds on pages 11-14.",
        ),
        entry("The Lamp Wardens", 10, lines, "Keepers of the long wicks."),
        entry("TRIMMING", 10, [...lines, "The Lamp Wardens"], "Wicks are cut at dusk."),
        entry(
            "LAMP WARDENS CHARACTERS",
            11,
            [...lines, "The Lamp Wardens", "TRIMMING"],
            "Lamp Wardens gain the following benefits: +5 Perception, +5 Willpower, and the Steady Hand ability.",
        ),
        entry("Reed Cutters", 12, lines, "Who work the marsh."),
        entry("REED CUTTERS CHARACTERS", 13, [...lines, "Reed Cutters"], "They gain +5 Strength."),
        // Past the cited pages: not an origin of the step.
        entry("Bell Ringers", 20, lines, "Who ring the hours."),
        entry("BELL RINGERS CHARACTERS", 20, [...lines, "Bell Ringers"], "They gain +5 Fellowship."),
    ];

    it("finds the pages a step's own section cites", () => {
        expect(citedOriginPages(entries, STEPS)).toEqual(new Map([["background", [{ lo: 11, hi: 14 }]]]));
    });

    it("reads a heading repeated by a heading of its own beneath it there as an origin", () => {
        const origins = readCitedOrigins(entries, STEPS, printed);
        expect(origins.map((o) => [o.name, o.step.key, o.pageIndex, o.modifiers, o.description])).toEqual([
            ["Lamp Wardens", "background", 11, { perception: 5, willpower: 5 }, "Keepers of the long wicks."],
            ["Reed Cutters", "background", 13, { strength: 5 }, "Who work the marsh."],
        ]);
    });

    it("drops a step's readings from other pages and reads its cited origins in their place", () => {
        const stray = readCitedOrigins(entries, STEPS, () => "12")
            .slice(0, 1)
            .map((o) => ({ ...o, name: "Stray", pageIndex: 30 }));
        const none: ReadonlySet<string> = new Set();
        expect(withCitedOrigins(stray, entries, STEPS, printed, none).map((o) => o.name)).toEqual([
            "Lamp Wardens",
            "Reed Cutters",
        ]);
        // A reading on the cited pages stands, and the step is read from it alone.
        const onPage = stray.map((o) => ({ ...o, pageIndex: 12 }));
        expect(withCitedOrigins(onPage, entries, STEPS, printed, none).map((o) => o.name)).toEqual(["Stray"]);
        // A step a table read is not read again.
        expect(withCitedOrigins([], entries, STEPS, printed, new Set(["background"]))).toEqual([]);
    });
});

describe("traitGrant", () => {
    it("reads a bracketed figure as the trait's level and a bracketed word as its specialisation", () => {
        expect(traitGrant("Unnatural Toughness (2)")).toEqual({ name: "Unnatural Toughness", level: 2 });
        expect(traitGrant("Unnatural Characteristic (Strength)")).toEqual({
            name: "Unnatural Characteristic",
            specialization: "Strength",
        });
        expect(traitGrant("Dark-sight")).toEqual({ name: "Dark-sight" });
        expect(traitGrant("Unnatural Strength (x2)")).toEqual({ name: "Unnatural Strength (x2)" });
    });
});

describe("careers their rank tables name", () => {
    it("reads a career from the heading its rank tables name, at the last such heading before them", () => {
        const step = TARGETS.dh1.originSteps.find((s) => s.key === "career");
        if (step === undefined) {
            throw new Error("dh1 has a career step");
        }
        const careers = readRankedCareers(
            [
                entry("LAMPWARDEN", 3, [], "An earlier mention."),
                entry("LAMPWARDEN", 10, [], "Lampwardens keep the night at bay."),
                entry("GLAZIER", 20, [], "One table only."),
            ],
            [
                { heading: "RANK 9 LAMPWARDEN ADVANCES", pageIndex: 11 },
                { heading: "RANK 10 LAMPWARDEN ADVANCES", pageIndex: 12 },
                { heading: "RANK 9 GLAZIER ADVANCES", pageIndex: 21 },
            ],
            step,
        );
        expect(careers.map((c) => [c.name, c.pageIndex, c.description])).toEqual([
            ["Lampwarden", 10, "Lampwardens keep the night at bay."],
        ]);
    });
});

describe("traits a career sets as headings", () => {
    it("grants those before a choose-one heading and offers those after it", () => {
        const step = TARGETS.dh1.originSteps.find((s) => s.key === "career");
        if (step === undefined) {
            throw new Error("dh1 has a career step");
        }
        const sized = (text: string, size: number, body = ""): Entry => ({
            heading: { text, size, style: `s${size}`, pageIndex: 10 },
            sections: [],
            fields: [],
            body,
        });
        const [career] = readRankedCareers(
            [
                {
                    ...sized("LAMPWARDEN", 30, "Lampwardens keep the night at bay."),
                    heading: { text: "LAMPWARDEN", size: 30, style: "s30", pageIndex: 10 },
                },
                sized("Starting Gear", 18),
                sized("warden TRAITS", 11),
                sized("keeper of the flame", 12, "The warden's lamp never goes out."),
                sized("Choose One…", 12),
                sized("Advance Cost", 10, "Trimming 100"),
                sized("glass eye", 12, "Sees in the dark."),
                sized("oil hands", 12, "Never burnt."),
                sized("WARDEN CHARACTERISTIC ADVANCES", 11),
            ],
            [
                { heading: "RANK 9 LAMPWARDEN ADVANCES", pageIndex: 11 },
                { heading: "RANK 10 LAMPWARDEN ADVANCES", pageIndex: 12 },
            ],
            step,
        );
        expect(career?.grants["specialAbilities"]).toEqual([
            { name: "Keeper of the Flame", description: "The warden's lamp never goes out." },
        ]);
        expect(career?.grants["choices"]).toEqual([
            {
                type: "talent",
                label: "Warden Trait",
                count: 1,
                options: [
                    { name: "Glass Eye", label: "Glass Eye", value: "Glass Eye" },
                    { name: "Oil Hands", label: "Oil Hands", value: "Oil Hands" },
                ],
            },
        ]);
    });
});

describe("origins whose grants follow under a label each repeats", () => {
    it("names each by the heading before its label, with its price, requirements and grants", () => {
        const withFields = (e: Entry, fields: [string, string][]): Entry => ({ ...e, fields });
        const pkg = (name: string, page: number, talent: string): Entry[] => [
            withFields(entry(name, page, [], "Prose of the package."), [
                ["Home World", "Hive World."],
                ["Cost", "100 xp"],
            ]),
            withFields(entry("Effects", page, []), [
                ["Talents", `You gain ${talent} and Light Sleeper at the start of the game.`],
                ["Characteristics", "Increase Perception by +5, but reduce Toughness by –5."],
            ]),
        ];
        const read = readLabelGrantedOrigins(
            [
                // The section's own heading, set in a style of its own.
                {
                    ...entry(
                        "LAMPLIGHTERS: KEEPERS OF THE FLAME",
                        1,
                        [],
                        "All of the following Background Packages are for lamplighters.",
                    ),
                    heading: {
                        text: "LAMPLIGHTERS: KEEPERS OF THE FLAME",
                        size: 14,
                        style: "section",
                        pageIndex: 1,
                    },
                },
                ...pkg("THE WICK GUILD", 1, "Hatred (Moths)"),
                ...pkg("Glassblowers of Murano", 2, "Peer (Glaziers)"),
                ...pkg("The Oil Reeve", 2, "Jaded"),
            ],
            TARGETS.dh1.originSteps,
        );
        expect(read.map((o) => [o.name, o.step.key, o.xpCost, o.requirements])).toEqual([
            ["The Wick Guild", "background", 100, "Home World: Hive World."],
            ["Glassblowers of Murano", "background", 100, "Home World: Hive World."],
            ["The Oil Reeve", "background", 100, "Home World: Hive World."],
        ]);
        expect((read[0]?.grants["talents"] as { name: string }[]).map((t) => t.name)).toEqual([
            "Hatred",
            "Light Sleeper",
        ]);
        expect(read[0]?.modifiers).toEqual({ perception: 5, toughness: -5 });
    });
});

describe("origins that follow another origin's rules", () => {
    const found = TARGETS.dh2.originSteps.find((st) => st.key === "homeWorld");
    if (found === undefined) {
        throw new Error("no home world step");
    }
    const step = found;
    const base = (): OriginPathReading => ({
        name: "Marsh World",
        step,
        pageIndex: 3,
        description: "Life in the marshes.",
        grants: {
            woundsFormula: "8+1d5",
            fateFormula: "3",
            fateThreshold: 3,
            aptitudes: ["Toughness"],
            specialAbilities: [{ name: "Old Bonus", description: "x" }],
        },
        modifiers: { toughness: 5, agility: -5 },
    });
    it("takes the named origin's rules and keeps its own bonus", () => {
        const follower: OriginPathReading = {
            name: "Ashreach",
            step,
            pageIndex: 9,
            description: "Ashreach natives follow the marsh world rules, with an ability of their own.",
            // Read from a rules block of its own: its unread threshold is 0.
            grants: {
                fateThreshold: 0,
                woundsFormula: "",
                specialAbilities: [{ name: "New Bonus", description: "y" }],
            },
            modifiers: {},
        };
        const all = [base(), follower];
        withFollowedRules(all);
        expect(follower.grants["fateThreshold"]).toBe(3);
        expect(follower.grants["woundsFormula"]).toBe("8+1d5");
        expect(follower.grants["aptitudes"]).toEqual(["Toughness"]);
        expect(follower.modifiers).toEqual({ toughness: 5, agility: -5 });
        expect(follower.grants["specialAbilities"]).toEqual([{ name: "New Bonus", description: "y" }]);
    });
    it("never lends the named origin's abilities to one whose own went unread", () => {
        const follower: OriginPathReading = {
            name: "Ashreach",
            step,
            pageIndex: 9,
            description: "Ashreach natives follow the marsh world rules.",
            grants: {},
            modifiers: {},
        };
        withFollowedRules([base(), follower]);
        expect(follower.grants["woundsFormula"]).toBe("8+1d5");
        expect(follower.grants["specialAbilities"]).toEqual([]);
    });
    it("leaves an origin with rules of its own as read", () => {
        const own: OriginPathReading = {
            ...base(),
            name: "Ashreach",
            description: "Ashreach natives follow the marsh world rules.",
            modifiers: { strength: 5 },
        };
        withFollowedRules([base(), own]);
        expect(own.modifiers).toEqual({ strength: 5 });
    });
    it("folds a reading named by a grant label into the origin before it", () => {
        const owner: OriginPathReading = {
            ...base(),
            grants: { fateFormula: "2" },
            modifiers: { strength: 5 },
        };
        const split: OriginPathReading = {
            name: "Home World Bonus",
            step,
            pageIndex: 3,
            description: "",
            grants: { woundsFormula: "8+1d5", aptitudes: ["Strength"], fateFormula: "9" },
            modifiers: {},
        };
        const kept = withoutLabelReadings([owner, split]);
        expect(kept).toEqual([owner]);
        expect(owner.grants).toEqual({ fateFormula: "2", woundsFormula: "8+1d5", aptitudes: ["Strength"] });
    });
});

describe("entries that follow an origin's rules", () => {
    const found = TARGETS.dh2.originSteps.find((st) => st.key === "homeWorld");
    if (found === undefined) {
        throw new Error("no home world step");
    }
    const step = found;
    const base: OriginPathReading = {
        name: "Marsh World",
        step,
        pageIndex: 3,
        description: "",
        grants: { woundsFormula: "8+1d5" },
        modifiers: { toughness: 5 },
    };
    it("reads the entry as an origin of the step, with its printed bonus", () => {
        const body =
            "Ashreach may be taken as a home world. Its natives follow the marsh world rules, with a home world bonus " +
            "of their own:\n\nhome world bonus Quiet Waters: A character from Ashreach rests easily.";
        const read = readFollowingOrigins([entry("ashreach", 40, [], body)], [base]);
        expect(read).toHaveLength(1);
        expect(read[0]?.name).toBe("Ashreach");
        expect(read[0]?.step.key).toBe("homeWorld");
        expect(read[0]?.grants["specialAbilities"]).toEqual([
            { name: "Quiet Waters", description: "A character from Ashreach rests easily." },
        ]);
    });
    it("takes a follower's ability set apart from its bare label, closing the prose or not", () => {
        const intro = entry(
            "ASHREACH",
            9,
            [],
            "Ashreach natives follow the marsh world rules, with a home world bonus of their own:\n\nhome world bonus",
        );
        const asField: Entry = { ...intro, fields: [["Quiet Waters", "An Ashreach native rests easily."]] };
        const next = entry("Quiet Waters: An Ashreach native", 9, [], "rests easily.\n\nNarrative.");
        // The label as its own paragraph, the next section's prose after it.
        const midway: Entry = { ...asField, body: `${intro.body}\n\nThe docks lie east of the marsh.` };
        for (const read of [
            readFollowingOrigins([asField], [base], TARGETS.dh2.originSteps),
            readFollowingOrigins([midway], [base], TARGETS.dh2.originSteps),
            readFollowingOrigins([intro, next], [base], TARGETS.dh2.originSteps),
        ]) {
            expect(read[0]?.grants["specialAbilities"]).toEqual([
                { name: "Quiet Waters", description: "An Ashreach native rests easily." },
            ]);
            expect(read[0]?.description).toBe(
                "Ashreach natives follow the marsh world rules, with a home world bonus of their own:",
            );
        }
    });

    it("skips an entry that names no origin the document holds", () => {
        const body = "Ashreach natives follow the desert world rules.";
        expect(readFollowingOrigins([entry("ashreach", 40, [], body)], [base])).toEqual([]);
    });
});

describe("statblockReading", () => {
    const found = TARGETS.dh2.originSteps.find((st) => st.key === "homeWorld");
    if (found === undefined) {
        throw new Error("no home world step");
    }
    const step = found;
    const reading = (rules: string[]): OriginPathReading => ({
        name: "Lamp Warden Profile",
        step,
        pageIndex: 3,
        description: "",
        grants: {},
        modifiers: {},
        rules: rules.map((name) => ({ name, description: "As printed." })),
    });

    it("knows a creature's statblock read as an origin by the fields only a statblock prints", () => {
        expect(statblockReading(reading(["Movement", "Armour", "Weapons"]))).toBe(true);
        expect(statblockReading(reading(["Total Armour", "Wounds"]))).toBe(true);
    });

    it("counts a statblock field set on the same line as another, inside its value", () => {
        const shared = { ...reading([]), rules: [{ name: "Movement", description: "1/2/3/6 Wounds: 9" }] };
        expect(statblockReading(shared)).toBe(true);
        const once = { ...reading([]), rules: [{ name: "Movement", description: "1/2/3/6 Glow: 9" }] };
        expect(statblockReading(once)).toBe(false);
    });

    it("keeps an origin whose own rules are named otherwise, or name one such field alone", () => {
        expect(statblockReading(reading(["Steady Hand", "Quiet Waters"]))).toBe(false);
        expect(statblockReading(reading(["Armour"]))).toBe(false);
    });
});

describe("origins a table lists by name", () => {
    const homeWorld = STEPS.find((s) => s.key === "homeWorld");
    if (homeWorld === undefined) {
        throw new Error("no home world step");
    }
    const listed = (name: string): OriginPathReading => ({
        name,
        step: homeWorld,
        pageIndex: 1,
        description: "",
        grants: {},
        modifiers: {},
        fromTable: true,
    });
    const field = (text: string, pageIndex: number, label: string, value: string): Entry => ({
        ...entry(text, pageIndex, []),
        fields: [[label, value] as [string, string]],
    });

    it("read their rules from their own sections", () => {
        const origins = [listed("Lamp World"), listed("Wick World"), listed("Ash Kin")];
        // A section's title is set larger than the headings within it.
        const title = (text: string, pageIndex: number, body: string): Entry => ({
            ...entry(text, pageIndex, [], body),
            heading: { text, size: 14, style: "title", pageIndex },
        });
        const entries = [
            title("Lamp World", 2, "Lamp worlds glow."),
            title("LAMP WORLD", 2, "A world of lamps."),
            entry(
                "Lamp Worlder Skills",
                3,
                [],
                "Lamp worlders gain the Speak Language (Glow Cant) (Int) skill.",
            ),
            entry("Lamp Worlder Traits", 3, [], "Lamp worlders gain the following Traits."),
            field("Bright Eyes", 3, "Benefit", "You gain a +10 bonus to Awareness Tests in the dark."),
            field("Dim Wits", 3, "Penalty", "You take a -10 penalty on Tech-Use Tests."),
            // A label the text layer broke reads as the label its letters spell.
            field("Night Walker", 3, "Benef it", "You count Navigation (Int) as a Basic Skill."),
            title("Wick World", 4, "Wick worlds burn."),
            // A rules block of grant labels belongs to no ability.
            field("Effects", 4, "Skills", "You gain Scrutiny (Per)."),
            entry("Ash Kin careers", 5, [], "Ash kin may take any career."),
            entry("Ash Kin PCs", 5, [], "Ash kin are grey."),
            entry("Ash Kin Skills", 5, [], "You begin play with the Scrutiny (Per) skill."),
            field(
                "Grey Blood",
                5,
                "Effect",
                "Increase your starting Perception Characteristic by +5 and gain the Paranoia talent. You also treat Common Lore (Ash) (Int) and Scrutiny (Per) as Basic Skills.",
            ),
        ];
        withOwnRules(origins, entries);
        const [lamp, wick, ash] = origins;
        expect(lamp?.grants["skills"]).toEqual([
            { name: "Speak Language", specialization: "Glow Cant", level: "known" },
        ]);
        expect(lamp?.grants["specialAbilities"]).toEqual([
            {
                name: "Bright Eyes",
                description: "Benefit: You gain a +10 bonus to Awareness Tests in the dark.",
            },
            { name: "Dim Wits", description: "Penalty: You take a -10 penalty on Tech-Use Tests." },
            { name: "Night Walker", description: "Benefit: You count Navigation (Int) as a Basic Skill." },
        ]);
        // A section holding no rules gives none, and the next origin's rules stay its own.
        expect(wick?.grants).toEqual({});
        // A title the name heads twice over chapters later is not its section.
        const later = [listed("Lamp World")];
        withOwnRules(later, [
            ...entries,
            title("Lamp World", 40, "Lamps again."),
            field("Odd Rule", 40, "Benefit", "Nothing."),
        ]);
        expect((later[0]?.grants["specialAbilities"] as unknown[]).length).toBe(3);
        expect(ash?.modifiers).toEqual({ perception: 5 });
        expect(ash?.grants["talents"]).toEqual([{ name: "Paranoia", specialization: "" }]);
        // Skills it lets the character use as basic ones are no training: no level of the schema's grants them.
        expect(ash?.grants["skills"]).toEqual([{ name: "Scrutiny", specialization: "", level: "known" }]);
        // A second skills heading opens another origin's rules, its title unread.
        const unread = [listed("Ash Kin")];
        withOwnRules(unread, [
            ...entries.slice(-3),
            entry("Soot Kin Skills", 6, [], "You begin play with the Dodge (Ag) skill."),
            field("Soot Lungs", 6, "Effect", "Increase your Toughness by +5."),
        ]);
        expect(unread[0]?.modifiers).toEqual({ perception: 5 });
        // An "Effect" label only marks the rules.
        expect((ash?.grants["specialAbilities"] as { description: string }[])[0]?.description).toMatch(
            /^Increase/u,
        );
    });

    it("take values from tables keyed by their names", () => {
        const origins = [listed("Lamp World"), listed("Wick World"), listed("Ash Kin")];
        withKeyedTables(origins, [
            {
                title: "Rolled Characteristics",
                headers: ["Characteristic", "Base", "Modifiers Lamp", "Wick", "Ash Kin"],
                rows: [
                    ["Weapon Skill (WS)", "2d10+", "20", "20", "20"],
                    ["Strength (S)", "2d10+", "25", "20", "15"],
                    ["Fellowship (Fel)", "2d10+", "15", "25", "20"],
                ],
            },
            {
                title: "Starting Wounds",
                headers: ["Home World", "Base", "Modifier"],
                rows: [
                    ["Lamp World", "d5+", "9"],
                    ["Wick World", "d5+", "8 and some stray words"],
                    ["Ash Kin", "d5+", "6"],
                ],
            },
            {
                title: "Fate Points",
                headers: ["1-4", "Dice Roll 5-8", "9-10"],
                rows: [
                    ["Lamp World 1", "2", "2"],
                    ["Wick World 1", "2", "3"],
                    ["Ash Kin 2", "3", "3"],
                ],
            },
            // A table its rows key by other names gives nothing.
            {
                title: "Lamp Oils",
                headers: ["Oil", "Wick World", "Lamp World", "Ash Kin"],
                rows: [["Tallow", "1", "2", "3"]],
            },
        ]);
        const [lamp, wick, ash] = origins;
        expect(lamp?.modifiers).toEqual({ strength: 5, fellowship: -5 });
        expect(wick?.modifiers).toEqual({ fellowship: 5 });
        expect(ash?.modifiers).toEqual({ strength: -5 });
        expect(lamp?.grants["woundsFormula"]).toBe("9+1d5");
        expect(wick?.grants["woundsFormula"]).toBe("8+1d5");
        expect(lamp?.grants["fateFormula"]).toBe("(1-4|=1),(5-8|=2),(9-10|=2)");
        expect(ash?.grants["fateFormula"]).toBe("(1-4|=2),(5-8|=3),(9-10|=3)");
    });
});

describe("origins sharing rules printed once before them", () => {
    it("give each labelled origin the shared wounds, Fate and rules, with its own prose's grants", () => {
        const fielded = (text: string, pageIndex: number, fields: [string, string][], body = ""): Entry => ({
            ...entry(text, pageIndex, [], body),
            fields,
        });
        const read = readLabelledOrigins(
            [
                fielded("Lamp World Origin Rules", 4, [
                    ["Lamp Skills", "Lamp world characters treat Glow Lore as an untrained Basic Skill."],
                    ["Steady Hand (Trait)", "Lamp world characters gain a +5 bonus to Tech-Use Tests."],
                    ["Starting Wounds", "These characters start with 1d5+7 Wounds."],
                    [
                        "Fate Points",
                        "Roll 1d10: 1–5 means 1 Fate Point; 6–9 gives 2 Fate Points; 10 grants 3 Fate Points.",
                    ],
                ]),
                entry(
                    "Origin: Wick Hold",
                    4,
                    [],
                    "Characters originating from Wick Hold start with the Lamp Sense Talent.",
                ),
                entry(
                    "Origin: Ash Reach",
                    5,
                    [],
                    "Characters from Ash Reach reduce their starting Strength by 3 and reduce their starting Wounds by 1, but gain the Hardy and Ember Sight Talents, as well as one additional Fate Point.",
                ),
            ],
            STEPS,
        );
        const [wick, ash] = read;
        expect(read.map((r) => r.name)).toEqual(["Wick Hold", "Ash Reach"]);
        expect(wick?.grants["woundsFormula"]).toBe("7+1d5");
        expect(wick?.grants["fateFormula"]).toBe("(1-5|=1),(6-9|=2),(10-10|=3)");
        expect((wick?.grants["specialAbilities"] as { name: string }[]).map((a) => a.name)).toEqual([
            "Lamp Skills",
            "Steady Hand",
        ]);
        expect(wick?.grants["talents"]).toEqual([{ name: "Lamp Sense", specialization: "" }]);
        expect(ash?.modifiers).toEqual({ strength: -3 });
        expect(ash?.grants["woundsFormula"]).toBe("6+1d5");
        expect(ash?.resources).toEqual({ fate: 1 });
        const [mixed, choosing, ranOn] = readLabelledOrigins(
            [
                fielded("Lamp World Origin Rules", 4, [
                    ["Starting Wounds", "These characters start with 1d5+7 Wounds."],
                ]),
                entry(
                    "Origin: Coil Spire",
                    4,
                    [],
                    "Characters from Coil Spire gain training in the Glow Lore (Wicks) Skill, the Lamp Sense Talent, and treat Trade (Chandler) as untrained Basic Skills.",
                ),
                fielded(
                    "Origin: Gauge Station",
                    5,
                    [["Origin", "Dial Reach"]],
                    "Characters originating from a Gauge Station begin play with training in one of the following Skills: Glow Lore or Trade. They also gain the Talented Talent for that specific Skill. Characters originating from Dial Reach start with training in the Pilot (Lamp Barge) Skill.",
                ),
            ],
            STEPS,
        );
        expect(mixed?.grants["skills"]).toEqual([
            { name: "Glow Lore", specialization: "Wicks", level: "known" },
        ]);
        expect(mixed?.grants["talents"]).toEqual([{ name: "Lamp Sense", specialization: "" }]);
        expect(choosing?.name).toBe("Gauge Station");
        expect(choosing?.grants["skills"]).toBeUndefined();
        expect(choosing?.grants["talents"]).toBeUndefined();
        expect(ranOn?.name).toBe("Dial Reach");
        expect(ranOn?.grants["skills"]).toEqual([
            { name: "Pilot", specialization: "Lamp Barge", level: "known" },
        ]);
        const [withholding] = readLabelledOrigins(
            [
                fielded("Lamp World Origin Rules", 4, [
                    ["Steady Hand (Trait)", "Lamp world characters gain a +5 bonus to Tech-Use Tests."],
                    ["Starting Wounds", "These characters start with 1d5+7 Wounds."],
                ]),
                entry("Origin: Dim Vault", 4, [], "They do not benefit from the Steady Hand Trait."),
            ],
            STEPS,
        );
        expect(withholding?.grants["specialAbilities"]).toEqual([]);
        expect(ash?.grants["talents"]).toEqual([
            { name: "Hardy", specialization: "" },
            { name: "Ember Sight", specialization: "" },
        ]);
    });
});

describe("asOrigins", () => {
    const step = TARGETS.dh1.originSteps.find((s) => s.key === "career") ?? TARGETS.dh1.originSteps[0];
    if (step === undefined) {
        throw new Error("the line has no career step");
    }
    const reading = (name: string): OriginPathReading => ({
        name,
        step,
        pageIndex: 0,
        description: "",
        grants: {},
        modifiers: {},
    });

    it("drops a heading that only lays out or illustrates entries", () => {
        expect(asOrigins(["Example", "EXAMPLES", "Name", "Description"].map(reading))).toEqual([]);
    });

    it("names a heading telling how one becomes an origin for what it becomes", () => {
        expect(
            asOrigins([reading("Becoming a Lamp Warden"), reading("Becoming an Oil Seller")]).map(
                (o) => o.name,
            ),
        ).toEqual(["Lamp Warden", "Oil Seller"]);
    });

    it("names a career headed by its rank table's caption for the career", () => {
        expect(asOrigins([reading("LAMP WARDEN RANKS"), reading("Ranks")]).map((o) => o.name)).toEqual([
            "LAMP WARDEN",
            "Ranks",
        ]);
    });

    it("keeps an origin's own name, even one opening on an -ing word", () => {
        expect(
            asOrigins([
                reading("Wick Trimmer"),
                reading("Ring Bearer"),
                reading("Wandering Lamplighter"),
            ]).map((o) => o.name),
        ).toEqual(["Wick Trimmer", "Ring Bearer", "Wandering Lamplighter"]);
    });
});
