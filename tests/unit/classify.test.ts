// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from "vitest";
import { classifyTable } from "../../src/infer/classify.ts";
import type { DetectedTable } from "../../src/infer/types.ts";

const table = (headers: string[]): DetectedTable => ({ pageIndex: 0, headers, rows: [], tableTitle: "" });

describe("table classification", () => {
    it("tells kinds whose columns match alike apart by the caption naming one", () => {
        const headers = ["Name", "Aptitude 1", "Aptitude 2", "Descriptors"];
        const titled = (tableTitle: string): DetectedTable => ({ ...table(headers), tableTitle });
        expect(classifyTable(titled("Table 9–9: Lamp Skill List")).contentType).toBe("skill");
        expect(classifyTable(titled("Table 9–8: Wick Talents")).contentType).toBe("talent");
        expect(classifyTable(titled("")).contentType).toBe("talent");
    });

    it("recognises a weapon table by its weapon-only columns", () => {
        expect(
            classifyTable(table(["Name", "Class", "Range", "RoF", "Dam", "Pen", "Clip"])).contentType,
        ).toBe("weapon");
    });

    it("recognises a melee weapon table by damage beside penetration", () => {
        expect(
            classifyTable(table(["Name", "Range", "Dam", "Pen", "Special", "Wt.", "Availability"]))
                .contentType,
        ).toBe("weapon");
        // Damage alone (a table of damage modifiers, say) is not a weapon profile.
        expect(classifyTable(table(["Name", "Damage", "Wt.", "Availability"])).contentType).not.toBe(
            "weapon",
        );
    });

    it("reads one price among columns no item field holds as a rules table, unless its caption names the price", () => {
        expect(
            classifyTable(table(["Lantern Guild", "Oil Point Cost", "Wick Status", "Lamps Arrive"]))
                .contentType,
        ).not.toBe("gear");
        expect(
            classifyTable({
                ...table(["Wick", "Cost", "in", "Thrones", "Examples"]),
                tableTitle: "Wick Costs",
            }).contentType,
        ).toBe("gear");
        expect(classifyTable(table(["Name", "Cost", "Notes"])).contentType).toBe("gear");
    });

    it("recognises catalogues of protection and of acquirable goods", () => {
        expect(classifyTable(table(["Name", "Protection Rating", "Weight"])).contentType).toBe("force-field");
        // A bare rating beside an overload roll, among price columns, is a force field's profile.
        expect(
            classifyTable(table(["Name", "Rating", "Overload Roll", "Wt", "Req", "Renown"])).contentType,
        ).toBe("force-field");
        expect(classifyTable(table(["Name", "AP", "Weight"])).contentType).toBe("armour");
        expect(classifyTable(table(["Name", "Weight", "Availability"])).contentType).toBe("gear");
    });

    it("recognises ship components by their space and ship points", () => {
        expect(
            classifyTable(table(["Lamp Components", "Appropriate Hull Types", "Power", "Space", "SP"]))
                .contentType,
        ).toBe("ship-component");
        expect(classifyTable(table(["Name", "Space"])).contentType).not.toBe("ship-component");
    });

    it("recognises ship weapons by their damage, and no modifier table as ship items", () => {
        const weapons = ["Lamp Weapons", "Appropriate Hull Types", "Power", "Space", "SP", "Strength Damage"];
        expect(classifyTable(table(weapons)).contentType).toBe("ship-weapon");
        const modifiers = ["Craftsmanship", "Strength", "Damage", "Space", "SP"];
        expect(classifyTable(table(modifiers)).contentType).not.toBe("ship-weapon");
        expect(classifyTable(table(modifiers)).contentType).not.toBe("ship-component");
    });

    it("matches acquisition signals as whole header words, not inside other words", () => {
        expect(classifyTable(table(["Time Required", "Bonus", "Penalty"])).contentType).toBe("unknown");
        expect(classifyTable(table(["Item", "Req"])).contentType).toBe("gear");
    });

    it("recognises a roll table by its dice column", () => {
        expect(classifyTable(table(["d100", "Result"])).contentType).toBe("rolltable");
    });
});
