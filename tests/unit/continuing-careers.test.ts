// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from "vitest";
import { moveContinuingCareers } from "../../src/infer/pipeline.ts";
import { TARGETS } from "../../src/infer/targets.ts";
import type { Entity, JsonObject } from "../../src/types/entity.ts";

const career = (ranks: number[], alternativeTo: JsonObject | null = null): Entity =>
    ({
        fields: {
            type: "originPath",
            system: {
                step: "career",
                stepIndex: 2,
                careerAdvancement: {
                    ranks: ranks.map((rank) => ({ rank, title: "", minXp: null, advances: [] })),
                    ...(alternativeTo === null ? {} : { alternativeTo }),
                },
            },
        },
    }) as unknown as Entity;

const stepOf = (e: Entity): [unknown, unknown] => {
    const system = e.fields["system"] as JsonObject;
    return [system["step"], system["stepIndex"]];
};

describe("moveContinuingCareers", () => {
    it("moves a career whose ranks start past the first to the line's continuing step", () => {
        const entities = [career([9, 10, 11]), career([1, 2, 3]), career([])];
        moveContinuingCareers(entities, TARGETS.dh1);
        expect(entities.map(stepOf)).toEqual([
            ["careerPath", 9],
            ["career", 2],
            ["career", 2],
        ]);
    });

    it("leaves an alternative career, which opens at a host career's rank", () => {
        const entities = [career([5], { careers: [], rank: 5 })];
        moveContinuingCareers(entities, TARGETS.dh1);
        expect(entities.map(stepOf)).toEqual([["career", 2]]);
    });

    it("moves nothing for a line without a continuing step", () => {
        const entities = [career([9, 10])];
        moveContinuingCareers(entities, TARGETS.rt);
        expect(entities.map(stepOf)).toEqual([["career", 2]]);
    });
});
