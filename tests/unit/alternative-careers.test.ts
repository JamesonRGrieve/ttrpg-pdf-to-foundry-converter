// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from "vitest";
import { readAlternativeCareers } from "../../src/infer/alternative-careers.ts";
import type { AdvancementTable } from "../../src/infer/career-advancement.ts";
import type { Entry } from "../../src/infer/detect-entries.ts";
import { TARGETS } from "../../src/infer/targets.ts";

const career = TARGETS.dh1.originSteps.find((s) => s.key === "career");
if (career === undefined) {
    throw new Error("no career step");
}

const entry = (
    text: string,
    pageIndex: number,
    y: number,
    size: number,
    fields: [string, string][] = [],
    body = "",
): Entry => ({
    heading: { text, size, style: `s${size}`, pageIndex, column: 0, y },
    sections: [],
    fields,
    body,
});

const advances = (pageIndex: number, top: number, names: string[]): AdvancementTable => ({
    kind: "advances",
    pageIndex,
    column: 0,
    top,
    heading: "",
    headers: ["Advance", "Cost", "Type", "Prerequisites"],
    rows: names.map((n) => [n, "100", "S", "—"]),
});

describe("alternative careers", () => {
    it("reads a rank printed before the first (from the advance scheme's start) as the first rank", () => {
        const entries = [
            entry("OIL SELLER", 10, 700, 18, [], "Sellers carry the oil."),
            entry("Becoming an Oil seller", 10, 500, 12, [
                ["Required Career", "Lamplighter."],
                ["Alternate Rank", "Rank 0 or higher (0 xp)."],
            ]),
        ];
        const [seller] = readAlternativeCareers(
            entries,
            [advances(11, 600, ["Oil Lore"])],
            career,
            () => "skill",
        );
        const alt = (seller?.careerAdvancement["alternativeTo"] ?? {}) as Record<string, unknown>;
        expect(alt["fromRank"]).toBe(1);
        const ranks = seller?.careerAdvancement["ranks"] as { rank: number }[];
        expect(ranks.map((r) => r.rank)).toEqual([1]);
    });

    it("reads the costs a field gives as a sentence naming each tier", () => {
        const entries = [
            entry("OIL SELLER", 10, 700, 18, [], "Sellers carry the oil."),
            entry("Becoming an Oil seller", 10, 500, 12, [
                ["Required Career", "Lamplighter"],
                ["Alternate Rank", "Rank 1 or Higher (0 xp)"],
                [
                    "Characteristic Advancements",
                    "The seller's agent may purchase Fellowship Advances at 100 (Simple), 250 (Intermediate), 500 (Trained), and 1,750 (Expert), replacing that entry in Table 2–9: Lamplighter Characteristic Advancements.",
                ],
            ]),
        ];
        const [seller] = readAlternativeCareers(
            entries,
            [advances(11, 600, ["Oil Lore"])],
            career,
            () => "skill",
        );
        expect(seller?.careerAdvancement["characteristicCosts"]).toEqual({
            fellowship: { simple: 100, intermediate: 250, trained: 500, expert: 1750 },
        });
    });

    it("reads each path from its section: hosts, opening rank, requirements, ranks and advances", () => {
        const entries = [
            entry("LAMP WARDEN", 10, 700, 18, [], "Wardens keep the lamps."),
            entry("Becoming a Lamp warden", 10, 500, 12, [], "Apply to the wardens."),
            entry(
                "Rank Name XP",
                10,
                400,
                10,
                [
                    ["Required Career", "Lamplighter or Wick-Tender."],
                    ["Alternate Rank", "4 or higher (2,000 xp)."],
                    ["Other Requirements", "Willpower 35; no more than 10 Corruption Points."],
                ],
                "4 Warden Tertius 2,000–2,999 5 Warden Secundus 3,000–5,999",
            ),
            // A cost table whose header line read as a heading and its rows as prose.
            entry(
                "Characteristic Simple Intermediate Trained Expert",
                10,
                300,
                10,
                [],
                "Willpower 100 250 500 750",
            ),
            entry("ASH WALKER", 12, 700, 18, [], "Walkers cross the ash."),
            entry("Becoming an Ash walker", 12, 500, 12, [
                ["Required Career", "Any except for Lamplighter."],
                ["Required Experience", "500 xp"],
            ]),
        ];
        const tables = [advances(11, 600, ["Glow Lore", "Wick Sense"]), advances(13, 600, ["Ash Sight"])];
        const read = readAlternativeCareers(entries, tables, career, () => "skill");
        expect(read.map((a) => a.name)).toEqual(["Lamp Warden", "Ash Walker"]);
        const [warden, walker] = read;
        const alt = (warden?.careerAdvancement["alternativeTo"] ?? {}) as Record<string, unknown>;
        expect(alt["hostNames"]).toEqual(["Lamplighter", "Wick-Tender"]);
        expect(alt["fromRank"]).toBe(4);
        expect(alt["requirements"]).toEqual([
            { type: "corruption", key: "corruption", max: 10 },
            { type: "characteristic", key: "willpower", value: 35 },
        ]);
        const ranks = warden?.careerAdvancement["ranks"] as {
            rank: number;
            title: string;
            advances: unknown[];
        }[];
        expect(ranks.map((r) => [r.rank, r.title, r.advances.length])).toEqual([
            [4, "Warden Tertius", 2],
            [5, "Warden Secundus", 0],
        ]);
        expect(warden?.careerAdvancement["characteristicCosts"]).toEqual({
            willpower: { simple: 100, intermediate: 250, trained: 500, expert: 750 },
        });
        // "Any except for …": every career but those; its advances are its own section's.
        const other = (walker?.careerAdvancement["alternativeTo"] ?? {}) as Record<string, unknown>;
        expect(other["hostNames"]).toEqual(["*"]);
        expect(other["excludedHostNames"]).toEqual(["Lamplighter"]);
        const walkerRanks = walker?.careerAdvancement["ranks"] as { advances: unknown[] }[];
        expect(walkerRanks[0]?.advances).toHaveLength(1);
    });
});
