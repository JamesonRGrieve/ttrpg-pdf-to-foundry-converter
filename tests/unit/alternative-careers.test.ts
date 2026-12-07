// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from "vitest";
import {
    continuesTitle,
    readAlternativeCareers,
    splitByCareer,
    withoutBecoming,
} from "../../src/infer/alternative-careers.ts";
import type { AdvancementTable } from "../../src/infer/career-advancement.ts";
import type { Entry } from "../../src/infer/detect-entries.ts";
import { TARGETS } from "../../src/infer/targets.ts";
import { OCR_FONT_NAME } from "../../src/ocr/scan-lines.ts";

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

    it("reads a path whose requirements open on a rank, naming no career, as open to every career", () => {
        const entries = [
            entry("LAMP CHAPTER", 9, 700, 30, [], "Lamps of every kind."),
            entry("WICKL ane Lampwright", 10, 700, 30, [], "Wrights tend the wicks."),
            entry("PREREQUISITES", 11, 500, 18, [
                ["Requirements", "Rank 4 or more, Willpower 45+"],
                ["Cost", "3000 xp"],
            ]),
        ];
        const [wright] = readAlternativeCareers(
            entries,
            [advances(11, 600, ["Wick Lore"])],
            career,
            () => "skill",
        );
        expect(wright?.name).toBe("Wick Lane Lampwright");
        const alt = (wright?.careerAdvancement["alternativeTo"] ?? {}) as Record<string, unknown>;
        expect(alt["hostNames"]).toEqual(["*"]);
        expect(alt["fromRank"]).toBe(4);
        expect(alt["requirements"]).toEqual([{ type: "characteristic", key: "willpower", value: 45 }]);
        const replaced = readAlternativeCareers(
            [
                entry("Sister Lamp", 10, 700, 30),
                entry("x", 11, 500, 18, [["Starting Rank", "Rank 1 (Replaces Rank 1 Lamplighter)"]]),
            ],
            [advances(11, 600, ["Wick Lore"])],
            career,
            () => "skill",
        );
        expect(replaced).toEqual([]);
    });

    it("reads a host career closing the prose, its label run together", () => {
        const [keeper] = readAlternativeCareers(
            [
                entry("Wick Keeper", 9, 700, 30, [], "Keepers trim the wicks."),
                entry(
                    "BECOMING A WICK KEEPER",
                    10,
                    600,
                    11,
                    [["Alternate Rank", "Rank 3 or higher (1,000 xp)"]],
                    "Few refuse the post, RequiredCareers: Lamplighter, or Oil Seller",
                ),
            ],
            [advances(10, 300, ["Wick Lore"])],
            career,
            () => "skill",
        );
        const alt = (keeper?.careerAdvancement["alternativeTo"] ?? {}) as Record<string, unknown>;
        expect(alt["hostNames"]).toEqual(["Lamplighter", "Oil Seller"]);
        expect(alt["fromRank"]).toBe(3);
    });

    it("splits a path whose rank line opens at a rank per career into one path per group", () => {
        const record = {
            name: "Wick Circle",
            pageIndex: 0,
            description: "",
            tables: new Set<AdvancementTable>(),
            careerAdvancement: {
                ranks: [],
                alternativeTo: {
                    hosts: [],
                    hostNames: ["Lamplighter", "Oil Seller", "Sweep"],
                    excludedHostNames: [],
                    fromRank: 2,
                    span: "rank",
                    requirements: [],
                    requirementsText: "",
                },
            },
        };
        const split = splitByCareer(
            record,
            "Lamplighter\u2014Rank 2 or higher (500 xp); All others\u2014Rank 4 or higher",
        );
        expect(
            split.map((r) => {
                const alt = r.careerAdvancement["alternativeTo"] as Record<string, unknown>;
                return [r.name, alt["hostNames"], alt["fromRank"]];
            }),
        ).toEqual([
            ["Wick Circle (Lamplighter)", ["Lamplighter"], 2],
            ["Wick Circle", ["Oil Seller", "Sweep"], 4],
        ]);
        expect(
            splitByCareer(record, "Lamplighter-Rank 2 or higher(500 xp): All others-Rank 4 or higher"),
        ).toHaveLength(2);
        expect(splitByCareer(record, "Rank 3 or higher")).toEqual([record]);
    });

    it("names a path from a heading whose article ran on into its name", () => {
        expect(withoutBecoming("BECOMINGANEMBER WARDEN")).toBe("EMBER WARDEN");
        expect(withoutBecoming("BECOMINGA LAMPWRIGHT")).toBe("LAMPWRIGHT");
        expect(withoutBecoming("Becoming the Wick")).toBe("Wick");
        expect(withoutBecoming("Becoming an oil seller")).toBe("Oil seller");
        expect(withoutBecoming("Lamp Warden")).toBe("Lamp Warden");
        expect(withoutBecoming("Becoming")).toBe("Becoming");
    });

    it("reads a title on into a line of its face that opens on a function word", () => {
        const title = entry("BECOMING A LAMPWRIGHT", 3, 400, 12);
        expect(continuesTitle(title, entry("OF THE WICK", 3, 386, 12))).toBe(true);
        expect(continuesTitle(title, entry("THE WICK", 3, 386, 12))).toBe(false);
        expect(continuesTitle(title, entry("WICK RITES", 3, 386, 12))).toBe(false);
        expect(continuesTitle(title, entry("OF THE WICK", 3, 386, 10))).toBe(false);
        expect(continuesTitle(title, entry("OF THE WICK", 4, 700, 12))).toBe(false);
    });

    it("reads a title on into a line the page image measured a little larger, in its face", () => {
        const set = (e: Entry, font: string, weight: string): Entry => ({
            ...e,
            heading: { ...e.heading, style: `${font}|${e.heading.size}|${weight}` },
        });
        const title = set(entry("BECOMING A LAMPWRIGHT", 3, 400, 16), OCR_FONT_NAME, "normal");
        expect(continuesTitle(title, set(entry("OF THE WICK", 3, 386, 17.25), OCR_FONT_NAME, "normal"))).toBe(
            true,
        );
        expect(continuesTitle(title, set(entry("OF THE WICK", 3, 386, 20), OCR_FONT_NAME, "normal"))).toBe(
            false,
        );
        expect(continuesTitle(title, set(entry("OF THE WICK", 3, 386, 17.25), OCR_FONT_NAME, "bold"))).toBe(
            false,
        );
        const printed = set(entry("BECOMING A LAMPWRIGHT", 3, 400, 16), "Serif", "normal");
        expect(continuesTitle(printed, set(entry("OF THE WICK", 3, 386, 17.25), "Serif", "normal"))).toBe(
            false,
        );
    });
});
