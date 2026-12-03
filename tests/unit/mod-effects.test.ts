// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from "vitest";
import { modificationEffect } from "../../src/infer/mod-effects.ts";

describe("weapon modification effects", () => {
    it("reads factors, deltas and qualities clause by clause", () => {
        const e = modificationEffect(
            "This halves the weight of the lantern, but also halves its clip size and range as well as reducing its Damage by 1. If the glass is broken off, its damage is reduced by 2.",
        );
        expect(e.multipliers).toEqual({ weight: 0.5, clip: 0.5, range: 0.5 });
        expect(e.damage).toBe(-1);
    });

    it("grows a statistic by half, by a percentage, by a quarter or to a multiple", () => {
        expect(
            modificationEffect("The clip size of the lamp increases by half its current clip size.")
                .multipliers,
        ).toEqual({
            clip: 1.5,
        });
        expect(
            modificationEffect(
                "A lamp with a long wick increases its Clip Size by half and increases its weight by one quarter.",
            ).multipliers,
        ).toEqual({ clip: 1.5, weight: 1.25 });
        expect(modificationEffect("This increases the lamp's clip size by 25 percent.").multipliers).toEqual({
            clip: 1.25,
        });
        expect(
            modificationEffect("This increases the clip size to five times its current clip size.")
                .multipliers,
        ).toEqual({
            clip: 5,
        });
        // A halving is a halving, whatever else the sentence says grows.
        expect(
            modificationEffect("The increased glow drains the oil and so the clip size is halved.")
                .multipliers,
        ).toEqual({
            clip: 0.5,
        });
    });

    it("reads to-hit bonuses for single shots, bursts and aims", () => {
        expect(
            modificationEffect("It grants a +10 bonus to Ballistic Skill tests when firing a single shot.")
                .toHitWhen,
        ).toEqual([{ trigger: "singleShot", value: 10 }]);
        expect(
            modificationEffect(
                "It adds a +10 bonus to any Ballistic Skill test made as part of a Semi-Auto Burst or Full Auto Burst action.",
            ).toHitWhen,
        ).toEqual([{ trigger: "burst", value: 10 }]);
        expect(
            modificationEffect(
                "When a character takes an Aim action with it, he receives an additional +2 bonus on a Half Action or an additional +4 bonus for a Full Action.",
            ).toHitWhen,
        ).toEqual([
            { trigger: "halfAim", value: 2 },
            { trigger: "fullAim", value: 4 },
        ]);
    });

    it("reads qualities lost and gained, and penetration, weight and range added", () => {
        const lost = modificationEffect(
            "A lamp with this loses the Primitive quality (if it had it) and has its penetration increased by 2.",
        );
        expect(lost.removed).toEqual(["primitive"]);
        expect(lost.penetration).toBe(2);
        expect(
            modificationEffect(
                "Glass lamps no longer count as Primitive and add a +2 bonus to their Penetration.",
            ).removed,
        ).toEqual(["primitive"]);
        const gained = modificationEffect(
            "The lamp gains the Tearing Quality and increases its damage and Penetration by 2.",
        );
        expect(gained.added).toEqual(["tearing"]);
        expect([gained.damage, gained.penetration]).toEqual([2, 2]);
        expect(modificationEffect("A wick holder adds 2.5 kg to the weight of its fitted lamp.").weight).toBe(
            2.5,
        );
        expect(modificationEffect("The lamp gains +10 metres range, but halves its clip size.").range).toBe(
            10,
        );
    });

    it("leaves a change that holds only on a condition", () => {
        const e = modificationEffect(
            "If it already has the Tearing Quality, increase the damage by 3 instead.",
        );
        expect(e.damage).toBe(0);
        expect(
            modificationEffect("However, when wielding it one-handed, the lamp's range is halved.")
                .multipliers,
        ).toEqual({});
    });
});
