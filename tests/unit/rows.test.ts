// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from "vitest";
import { headerRole } from "../../src/infer/columns.ts";
import { isLoadRow, mapRow, rowType, withQualitiesReturned } from "../../src/infer/rows.ts";

describe("weapon-table load rows", () => {
    const shell = {
        name: "Ember Shell",
        class: "—",
        range: "—",
        rof: "—",
        damage: "2d10+3 E",
        penetration: "4",
        clip: "—",
        special: "Blast (2), Flame",
        weight: "1kg",
        availability: "Scarce",
    };

    it("reads a row with damage but no class, range, rate of fire or clip as a load", () => {
        expect(isLoadRow(shell)).toBe(true);
        expect(rowType("weapon", shell)).toBe("ammunition");
    });

    it("reads every row of a table with no class, rate of fire or clip column as a weapon", () => {
        const melee = { name: "Iron Hook", range: "—", damage: "1d10+2 R", penetration: "1", weight: "3kg" };
        expect(isLoadRow(melee)).toBe(false);
        expect(rowType("weapon", melee)).toBe("weapon");
        // Armour points past the bound for worn armour are cover or a hull's: no armour item.
        expect(rowType("armour", { name: "Lantern Glass", armourPoints: "8" })).toBe("armour");
        expect(rowType("armour", { name: "Lighthouse Wall", armourPoints: "32" })).toBeNull();
        // A force field table's row with no protection rating is other wargear.
        expect(rowType("forceField", { name: "Glow Ward", protection: "40" })).toBe("forceField");
        expect(rowType("forceField", { name: "Wick Satchel", protection: "—" })).toBe("gear");
        expect(rowType("forceField", { name: "Glow Ward" })).toBe("forceField");
        expect(rowType("forceField", { name: "Wick Veil", protection: "Wick Rating x9" })).toBe("forceField");
        expect(rowType("forceField", { name: "Wick Plate", armourPoints: "6", protection: "—" })).toBe(
            "armour",
        );
    });

    it("keeps wielded weapons and self-contained charges as weapons", () => {
        expect(rowType("weapon", { ...shell, class: "Pistol", range: "30m", rof: "S/-/-" })).toBe("weapon");
        expect(rowType("weapon", { ...shell, clip: "1" })).toBe("weapon");
        expect(rowType("weapon", { ...shell, damage: "—" })).toBe("weapon");
        expect(rowType("gear", shell)).toBe("gear");
    });

    it("reads a weapon-table row of dashes with its weight and availability as gear", () => {
        const engine = {
            name: "Wick Engine",
            class: "-",
            damage: "-",
            penetration: "-",
            weight: "4kg",
            availability: "Rare",
        };
        expect(rowType("weapon", engine)).toBe("gear");
        // A repeated header row is no item.
        expect(rowType("weapon", { ...engine, weight: "Wt.", availability: "Availability" })).toBeNull();
        // A line that prints a price or a renown in place of an availability.
        const { availability: _, ...unpriced } = engine;
        expect(rowType("weapon", { ...unpriced, cost: "20" })).toBe("gear");
        expect(rowType("weapon", { ...unpriced, cost: "—", renown: "Famed" })).toBe("gear");
        expect(rowType("weapon", unpriced)).toBeNull();
        expect(rowType("weapon", { ...unpriced, weight: "Wt", cost: "Req", renown: "Renown" })).toBeNull();
    });

    it("drops weapon-table rows that print no weapon profile", () => {
        expect(rowType("weapon", { name: "Kettle whistle", availability: "—" })).toBeNull();
        expect(rowType("weapon", { name: "Sling", damage: "—", class: "—" })).toBeNull();
        expect(rowType("weapon", { name: "Hand-Cranked", class: "Weapons" })).toBeNull();
        expect(rowType("weapon", { name: "BANNER", clip: "LANTERN" })).toBeNull();
        expect(rowType("gear", { name: "Padded Coat" })).toBe("gear");
    });

    it("maps a power table row's prerequisites, Psy Rating and Sustained to the schema's shapes", () => {
        const mapped = mapRow("psychicPower", {
            name: "Spark",
            prerequisites: "Psy Rating 2, Corruption 10+",
            sustained: "No",
        });
        expect(mapped.system["prerequisites"]).toMatchObject({
            text: "Psy Rating 2, Corruption 10+",
            thresholds: { corruption: 10 },
        });
        expect(mapped.system["prCost"]).toBe(2);
        expect(mapped.system["sustained"]).toBe(false);
        const talent = mapRow("talent", { name: "Wick Sense", prerequisites: "Perception 30" });
        expect(talent.system["prerequisites"]).toMatchObject({ characteristics: { perception: 30 } });
    });

    it("reads a power summary row's threshold, focus time and sustain columns", () => {
        expect(["Name", "Threshold", "Focus", "Sustain"].map(headerRole)).toEqual([
            "name",
            "threshold",
            "action",
            "sustained",
        ]);
        const mapped = mapRow("psychicPower", {
            name: "Spark",
            threshold: "9",
            action: "Half Action",
            sustained: "Yes",
        });
        expect(Object(mapped.system["focusPower"]).threshold).toBe(9);
        expect(mapped.system["sustained"]).toBe(true);
        expect(mapped.unparsed).toEqual([]);
    });

    it("reads a skill row's characteristic column as the schema's key", () => {
        expect(mapRow("skill", { name: "Wading", characteristic: "Strength" }).system["characteristic"]).toBe(
            "strength",
        );
        expect(mapRow("skill", { name: "Hush", characteristic: "Ag" }).system["characteristic"]).toBe(
            "agility",
        );
        // A cell naming no characteristic ("Various") gives none.
        expect(
            mapRow("skill", { name: "Lantern Lore", characteristic: "Various" }).system,
        ).not.toHaveProperty("characteristic");
    });

    it("writes a talent or trait row's benefit as the HTML field it is, and a dash as none", () => {
        expect(mapRow("talent", { name: "Wick Sense", benefit: "Sense wicks." }).system["benefit"]).toBe(
            "<p>Sense wicks.</p>",
        );
        expect(mapRow("trait", { name: "Glow", benefit: "Glows & hums." }).system["benefit"]).toBe(
            "<p>Glows &amp; hums.</p>",
        );
        expect(mapRow("trait", { name: "Glow", benefit: "—" }).system["benefit"]).toBeUndefined();
    });

    it("reads dashed armour points as no protection anywhere", () => {
        const mapped = mapRow("armour", { name: "Ward Plate", armourPoints: "—", protection: "40" });
        expect(mapped.variantized["armourPoints"]).toEqual({
            head: 0,
            body: 0,
            leftArm: 0,
            rightArm: 0,
            leftLeg: 0,
            rightLeg: 0,
        });
        expect(mapped.variantized).not.toHaveProperty("coverage");
    });

    it("keeps a printed All as the schema's all coverage, and names listed locations", () => {
        const all = mapRow("armour", { name: "Ward Plate", locations: "All", armourPoints: "4" });
        expect(all.variantized["coverage"]).toEqual(["all"]);
        expect(all.variantized["armourPoints"]).toMatchObject({ head: 4, leftLeg: 4 });
        const some = mapRow("armour", { name: "Ward Coat", locations: "Body, Arms", armourPoints: "3" });
        expect(some.variantized["coverage"]).toEqual(["body", "leftArm", "rightArm"]);
    });

    it("writes an armour's maximum agility as one number, the shape the system's armour model holds", () => {
        const capped = mapRow("armour", { name: "Ward Plate", armourPoints: "4", maxAgility: "40" });
        expect(capped.system["maxAgility"]).toBe(40);
        expect(capped.variantized["maxAgility"]).toBeUndefined();
        expect(mapRow("armour", { name: "Ward Coat", armourPoints: "2" }).system["maxAgility"]).toBeNull();
    });

    it("drops armour-table rows that print no protective profile", () => {
        expect(rowType("armour", { name: "Padded Coat", armourPoints: "2", weight: "3kg" })).toBe("armour");
        expect(rowType("armour", { name: "Ward Plate", protection: "40" })).toBe("armour");
        expect(
            rowType("armour", { name: "SIDEBAR", maxAgility: "WARD-PATTERN", weight: "LANTERN" }),
        ).toBeNull();
    });

    it("maps a load's printed profile to its effect and added qualities", () => {
        const mapped = mapRow("ammunition", shell);
        expect(mapped.variantized).toEqual({
            effect: "2d10+3 E, Pen 4, Blast (2), Flame",
            addedQualities: ["blast-2", "flame"],
        });
        expect(mapped.system).toMatchObject({ weight: 1, availability: "scarce" });
        expect(mapped.unparsed).toEqual([]);
    });

    it("reads a dashed weight as negligible and leaves a dashed availability unset", () => {
        const mapped = mapRow("gear", { name: "Tin Whistle", weight: "—", availability: "—" });
        expect(mapped.system["weight"]).toBe(0);
        expect(mapped.system).not.toHaveProperty("availability");
    });

    it("maps an ammunition-table row by its effect column", () => {
        const mapped = mapRow("ammunition", {
            name: "Ember Rounds",
            effect: "Adds Flame.",
            availability: "Rare",
        });
        expect(mapped.variantized).toEqual({ effect: "Adds Flame." });
        expect(mapped.system).toMatchObject({ availability: "rare" });
    });

    it("reads an armour modification's weight as what it adds to the armour", () => {
        const mapped = mapRow("armourModification", {
            name: "Glow Chains",
            weight: "+4 kg",
            availability: "Rare",
        });
        expect(mapped.system).toMatchObject({ modifiers: { weight: 4 }, availability: "rare" });
        expect(mapped.system).not.toHaveProperty("weight");
        const light = mapRow("armourModification", { name: "Lamp Seal", weight: "—" });
        expect(light.system).not.toHaveProperty("weight");
        expect(light.system).not.toHaveProperty("modifiers");
    });

    it("reads the armour types an armour modification's column says it fits", () => {
        const fits = (usedWith: string): unknown =>
            mapRow("armourModification", { name: "Glow Chains", usedWith }).system["restrictions"];
        expect(fits("Flak, Carapace, and Power armour")).toEqual({
            armourTypes: ["flak", "carapace", "power"],
        });
        expect(fits("Any")).toEqual({ armourTypes: ["any"] });
        // A piece naming no armour type gives none at all.
        expect(fits("Lanterns of the marsh")).toBeUndefined();
        expect(headerRole("Can Upgrade")).toBe("usedWith");
    });
});

describe("ship weapon rows", () => {
    it("maps a ship weapon's fit, power drawn and strike profile", () => {
        const mapped = mapRow("shipWeapon", {
            name: "Wick Lance",
            hullTypes: "Light Cruisers, Cruisers",
            power: "9",
            space: "4",
            shipPoints: "2",
            strength: "1",
            damage: "1d10+4",
            crit: "3",
            range: "6",
            type: "Lances",
        });
        expect(mapped.unparsed).toEqual([]);
        expect(mapped.system).toEqual({
            hullType: ["light-cruiser", "cruiser"],
            space: 4,
            shipPoints: 2,
            power: 9,
            weaponType: "lance",
            strength: 1,
            crit: 3,
            range: 6,
            damage: "1d10+4",
        });
    });

    it("leaves dashed or note-marked strike values unset and reports unreadable ones", () => {
        const mapped = mapRow("shipWeapon", { name: "Wick Tubes", damage: "—", crit: "†", range: "6–40" });
        expect(mapped.system).not.toHaveProperty("damage");
        expect(mapped.system).not.toHaveProperty("crit");
        expect(mapped.unparsed).toEqual(["range: 6–40"]);
    });
});

describe("weapon classes and renown", () => {
    it("reads a second class printed after a slash, and a renown column", () => {
        const mapped = mapRow("weapon", {
            name: "Lamp Lance",
            class: "Melee/ Thrown",
            range: "—/10m",
            damage: "1d10+2 R",
            renown: "Famed",
        });
        expect(mapped.system["class"]).toBe("melee");
        expect(mapped.system["secondaryClass"]).toBe("thrown");
        expect(mapped.system["renown"]).toBe("famed");
    });

    it("returns words in a penetration cell to the qualities beside it", () => {
        const mapped = mapRow("weapon", {
            name: "Wick Pike",
            class: "Melee",
            damage: "1d10 R",
            penetration: "0 Primitive,",
            special: "Unbalanced",
        });
        expect(Object(mapped.system["damage"]).penetration).toBe(0);
        expect(mapped.unparsed).toEqual([]);
        expect(withQualitiesReturned({ penetration: "2 Tearing", special: "—" })).toEqual({
            penetration: "2",
            special: "Tearing",
        });
        expect(withQualitiesReturned({ penetration: "4" })).toEqual({ penetration: "4" });
    });

    it("sets no second class for a weapon of one class", () => {
        const mapped = mapRow("weapon", { name: "Wick Gun", class: "Basic", damage: "1d10 I" });
        expect(mapped.system).not.toHaveProperty("secondaryClass");
        expect(mapped.system).not.toHaveProperty("renown");
    });

    it("reads a placed explosive's class", () => {
        const mapped = mapRow("weapon", { name: "Lamp Charge", class: "Placed Explosive", damage: "2d10 X" });
        expect(mapped.system["class"]).toBe("placed");
    });
});

describe("oath and order rows", () => {
    it("reads an oath's prerequisite column as its requirement and its benefit as its effect", () => {
        const mapped = mapRow("oath", {
            name: "Oath of the Wick",
            prerequisites: "Lamplighter",
            benefit: "+1 Glow",
        });
        expect(mapped.system["requirement"]).toBe("<p>Lamplighter</p>");
        expect(mapped.variantized["effect"]).toBe("+1 Glow");
    });

    it("reads an order's prerequisite column as its requirements", () => {
        const mapped = mapRow("order", {
            name: "Trimming Sweep",
            prerequisites: "Lamp Comrade",
            benefit: "Trims",
        });
        expect(mapped.system["requirements"]).toBe("<p>Lamp Comrade</p>");
        const blank = mapRow("order", { name: "Steady Glow", prerequisites: "—" });
        expect(blank.system["requirements"]).toBeUndefined();
    });
});
