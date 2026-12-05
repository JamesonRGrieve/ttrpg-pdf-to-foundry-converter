// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from "vitest";
import { inlineWeapons, mountedName } from "../../src/infer/inline-weapons.ts";

describe("inlineWeapons", () => {
    it("reads each profile of a weapon list, placing parts by their notation", () => {
        const text =
            "Lamp Warden: Wick gun (Basic; 60m; −/3/10; 1d10+4 I; Pen 0; Clip 30; Reload Full; Inaccurate, Unreliable) or big wick gun (Heavy; 120m; −/−/10; 2d10+5 I; Pen 2; Clip 120; Reload 2 Full; Felling (2)).";
        expect(inlineWeapons(text)).toEqual([
            {
                name: "Wick Gun",
                cells: {
                    name: "Wick gun",
                    class: "Basic",
                    range: "60m",
                    rof: "−/3/10",
                    damage: "1d10+4 I",
                    penetration: "0",
                    clip: "30",
                    reload: "Full",
                    special: "Inaccurate, Unreliable",
                },
            },
            {
                name: "Big Wick Gun",
                cells: {
                    name: "big wick gun",
                    class: "Heavy",
                    range: "120m",
                    rof: "−/−/10",
                    damage: "2d10+5 I",
                    penetration: "2",
                    clip: "120",
                    reload: "2 Full",
                    special: "Felling (2)",
                },
            },
        ]);
    });

    it("reads a craft's counted, crew-operated weapon whose range gives a second scale", () => {
        const [gun] = inlineWeapons(
            "2 Co-pilot operated Twin-linked Lamp Gun (Facing Front, Range 220m (2 units), S/—/—, 3d10+10 E, Pen 15, Clip 10, Reload —, Twin-linked)",
            true,
        );
        expect(gun).toMatchObject({
            name: "Twin-linked Lamp Gun",
            quantity: 2,
            facing: "front",
            cells: { range: "220m", damage: "3d10+10 E", penetration: "15", special: "Twin-linked" },
        });
    });

    it("leaves a facing printed before a craft's weapon out of its name", () => {
        expect(mountedName("Forward Focused Lamp Gun").name).toBe("Focused Lamp Gun");
        expect(mountedName("Dorsal Lamp").name).toBe("Dorsal Lamp");
        expect(mountedName("Forward Gunner-operated-Twin-linked Lamp Gun").name).toBe("Twin-linked Lamp Gun");
    });

    it("reads a melee profile that leaves out range, rate of fire and clip", () => {
        expect(inlineWeapons("Weapons: Lamp-hook (Melee; 1d10+2 R; Pen 1; Balanced).")).toEqual([
            {
                name: "Lamp-hook",
                cells: {
                    name: "Lamp-hook",
                    class: "Melee",
                    damage: "1d10+2 R",
                    penetration: "1",
                    special: "Balanced",
                },
            },
        ]);
    });

    it("keeps the first damage of a profile printing two, leaving the qualities alone", () => {
        const [weapon] = inlineWeapons("Lamp rifle (Basic; 1d10+4 I; 1d10+6 R; Pen 0; Balanced)");
        expect([weapon?.cells.damage, weapon?.cells.special]).toEqual(["1d10+4 I", "Balanced"]);
    });

    it("keeps the first mode's labelled parts when a profile prints another mode after 'or'", () => {
        const [weapon] = inlineWeapons(
            "Wick rifle (Basic; 110m; S/–/–; 1d10+5 E; Pen 1; Clip 6; Reload 2 Full or Melee; 1d10+6 R; Pen 2; Balanced)",
        );
        expect([weapon?.cells.damage, weapon?.cells.penetration, weapon?.cells.clip]).toEqual([
            "1d10+5 E",
            "1",
            "6",
        ]);
    });

    it("reads no weapon from a bracket that is no profile, or from a name inside a sentence", () => {
        expect(inlineWeapons("Awareness (Per), Dodge (Ag)")).toEqual([]);
        expect(inlineWeapons("He carries a wick gun (Basic; 1d10 I) at all times")).toEqual([]);
        expect(inlineWeapons("Wick gun (Basic; 60m; Pen 2)")).toEqual([]);
    });

    it("reads a craft's mounted weapons, whose profiles open on a facing or range, as the vehicle class", () => {
        const text =
            "Turret-mounted Ember Cannon (300m; S/-/-; 3d10+8 X; Pen 6; Clip 12; 2 Full; Blast [4]) " +
            "with Co-Axial mounted Spark Gun (Front Facing; 100m; -/-/6; 1d10+4 I; Pen 2; Clip 60; Full)";
        const weapons = inlineWeapons(text, true);
        expect(weapons.map((w) => [w.name, w.cells.class, w.cells.range, w.cells.damage])).toEqual([
            ["Ember Cannon", "vehicle", "300m", "3d10+8 X"],
            ["Spark Gun", "vehicle", "100m", "1d10+4 I"],
        ]);
    });

    it("reads a statblock's classless profile that prints a damage and a penetration", () => {
        const weapons = inlineWeapons(
            "Weapons: Wick blasta (30m; S/-/-; 1d10+2 I; Pen 0; Clip 5), Spark choppa (1d10+8 R; Pen 2; Tearing), glow rod (1d5 I; Primitive)",
        );
        expect(weapons.map((w) => [w.name, w.cells.class, w.cells.range])).toEqual([
            ["Wick Blasta", undefined, "30m"],
            ["Spark Choppa", "melee", undefined],
        ]);
    });

    it("reads a craft's profile set off by commas, its facings first and its class after them", () => {
        const [gun] = inlineWeapons(
            "Turret-mounted twin-linked Lamp Guns (Front/Side, Range 150m, Heavy, –/–/10, 2d10+10 X, Pen 6, Clip 400, Tearing)",
            true,
        );
        expect(gun).toEqual({
            name: "Twin-linked Lamp Guns",
            mounting: "turret",
            cells: {
                name: "twin-linked Lamp Guns",
                class: "Heavy",
                range: "150m",
                rof: "–/–/10",
                damage: "2d10+10 X",
                penetration: "6",
                clip: "400",
                special: "Tearing",
            },
        });
    });

    it("reads a craft weapon's count, crew member and mounting apart from its name", () => {
        expect(mountedName("Two Pilot-operated Turret-mounted Lamp Guns")).toEqual({
            name: "Lamp Gun",
            quantity: 2,
            mounting: "turret",
        });
        expect(mountedName("Twin-linked Driver-operated Wick Gun")).toEqual({
            name: "Twin-linked Wick Gun",
            quantity: 1,
            mounting: "",
        });
        expect(mountedName("Co-Axial mounted Spark Gun").mounting).toBe("coaxial");
        expect(mountedName("Dorsal-mounted Ember Cannon")).toEqual({
            name: "Ember Cannon",
            quantity: 1,
            mounting: "",
        });
        // No count leaves a plural name as printed.
        expect(mountedName("Glass Lances").name).toBe("Glass Lances");
        const [trio] = inlineWeapons(
            "Three Gunner-operated Ember Guns (Heavy; 100m; S/3/-; 2d10 I; Pen 2)",
            true,
        );
        expect([trio?.name, trio?.quantity]).toEqual(["Ember Gun", 3]);
    });

    it("names a weapon by the words after a sentence's last joining word, not the sentence", () => {
        const [maul] = inlineWeapons(
            "Its arm is fitted with a wick maul (Melee, 2d10+5 I, Pen 2, Unwieldy).",
            true,
        );
        expect(maul?.name).toBe("Wick Maul");
        // A sentence whose last join leaves too many words names nothing.
        expect(
            inlineWeapons("It comes with one very long heavy old lamp maul (Melee, 1d10 I, Pen 0)", true),
        ).toEqual([]);
    });

    it("reads a craft's weapons whose profiles run straight on into the next name", () => {
        const text =
            "Lamp Maul (Melee, 2d10+5 I, Pen 2, Unwieldy) Twin-linked Wick Guns (Range 150m, Heavy, -/-/10, 2d10+10 X, Pen 6, Clip 400) Glow Cannon (Range 60m, Heavy, S/-/-, 4d10+6 E, Pen 13)";
        expect(inlineWeapons(text, true).map((w) => w.name)).toEqual([
            "Lamp Maul",
            "Twin-linked Wick Guns",
            "Glow Cannon",
        ]);
    });

    it("reads the one facing a craft's weapon profile prints, and no choice of several", () => {
        const [front, choice] = inlineWeapons(
            "Lamp Gun (Facing Front, 100m, S/2/4, 2d10+5 X, Pen 5), Wick Gun (Facing Front/Left/Right, 60m, S/-/-, 1d10 E, Pen 2)",
            true,
        );
        expect(front?.facing).toBe("front");
        expect(choice?.facing).toBeUndefined();
        expect(inlineWeapons("Glow Gun (Facing All, 100m, S/2/4, 2d10 X, Pen 5)", true)[0]?.facing).toBe(
            "all",
        );
    });
});
