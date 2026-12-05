// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from "vitest";
import {
    applyTwoHandedClasses,
    applyTwoHandedNames,
    twoHandedClasses,
    twoHandedNames,
} from "../../src/infer/two-handed.ts";
import type { Entity, JsonObject } from "../../src/types/entity.ts";
import type { IRTextRun } from "../../src/types/ir.ts";

const weapon = (cls: string, extra: JsonObject = {}): Entity => ({
    blockId: cls,
    documentType: "Item",
    group: "g",
    pack: "p",
    ordinal: 0,
    fields: { name: "Lamp", type: "weapon", system: { class: cls, ...extra } },
    images: {},
    provenance: { pageIndex: 0, y: 0 },
});

describe("two-handed weapon classes", () => {
    it("reads the classes the document's rules say require two hands", () => {
        expect(
            [
                ...twoHandedClasses(
                    "• Basic weapons normally require two hands, but can be used one-handed. " +
                        "• Heavy: Such weapons always require two\nhands and must be braced.",
                ),
            ].sort(),
        ).toEqual(["basic", "heavy"]);
        expect([...twoHandedClasses("Basic: Weapons of this class normally require two hands.")]).toEqual([
            "basic",
        ]);
        // A sentence about some weapons of a class, or a word that is no class, names none.
        expect([
            ...twoHandedClasses(
                "A glove lets pistol weapons that normally require two hands be used in one.",
            ),
        ]).toEqual([]);
        expect([...twoHandedClasses("Lantern weapons require two hands.")]).toEqual([]);
    });

    it("flags each weapon of such a class, a pack's own or one an actor carries, unless set", () => {
        const basic = weapon("basic");
        const pistol = weapon("pistol");
        const printed = weapon("basic", { twoHanded: false });
        const actor: Entity = {
            ...weapon("npc"),
            documentType: "Actor",
            fields: {
                name: "Warden",
                type: "npc",
                items: [{ name: "Lamp", type: "weapon", system: { class: "basic" } }],
            },
        };
        applyTwoHandedClasses([basic, pistol, printed, actor], new Set(["basic"]));
        const flag = (e: Entity): unknown => (e.fields["system"] as JsonObject)["twoHanded"];
        expect([flag(basic), flag(pistol), flag(printed)]).toEqual([true, undefined, false]);
        expect(((actor.fields["items"] as JsonObject[])[0]?.["system"] as JsonObject)["twoHanded"]).toBe(
            true,
        );
    });

    it("flags the names a footnote's mark says need two hands", () => {
        const run = (text: string, x: number, y: number, width: number, size = 9): IRTextRun => ({
            pageIndex: 3,
            band: 0,
            x,
            y,
            width,
            height: size,
            text,
            font: "f",
            weight: "normal",
            italic: false,
            size,
            sizeBucket: 0,
            column: 0,
            indent: 0,
            renderOrder: 0,
        });
        const runs = [
            run("Long", 60, 500, 22),
            run("Lamp", 85, 500, 22),
            run("\u2020", 108, 503, 3, 5),
            run("Wick", 60, 485, 22),
            run("\u2020\u2020", 83, 488, 6, 5),
            run("Taper", 60, 470, 25),
            run("\u2020", 60, 440, 5),
            run("Lamp is Two-Handed", 68, 440, 90),
            run("\u2020\u2020", 60, 425, 8),
            run("Gives light to the Body.", 70, 425, 120),
        ];
        const names = twoHandedNames(runs);
        expect([...(names.get(3) ?? [])]).toEqual(["longlamp"]);
        const lamp = weapon("melee");
        lamp.fields["name"] = "Long Lamp";
        lamp.provenance.pageIndex = 3;
        const wick = weapon("melee");
        wick.fields["name"] = "Wick";
        wick.provenance.pageIndex = 3;
        applyTwoHandedNames([lamp, wick], names);
        expect((lamp.fields["system"] as JsonObject)["twoHanded"]).toBe(true);
        expect((wick.fields["system"] as JsonObject)["twoHanded"]).toBeUndefined();
    });
});
