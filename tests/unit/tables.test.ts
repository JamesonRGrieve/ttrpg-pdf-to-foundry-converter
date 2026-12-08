// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from "vitest";
import { detectTables, pageLean } from "../../src/infer/detect-tables.ts";
import type { IR, IRTextRun } from "../../src/types/ir.ts";

function run(text: string, x: number, y: number, width: number, opts: Partial<IRTextRun> = {}): IRTextRun {
    return {
        pageIndex: 0,
        band: 0,
        x,
        y,
        width,
        height: 9,
        text,
        font: "body",
        weight: "normal",
        italic: false,
        size: 9,
        sizeBucket: 0,
        column: 0,
        indent: 0,
        renderOrder: 0,
        ...opts,
    };
}

function irOf(runs: IRTextRun[]): IR {
    return {
        irVersion: 0,
        pages: [
            {
                pageIndex: 0,
                width: 600,
                height: 800,
                rotation: 0,
                columns: 1,
                edgeText: [],
                hasTextLayer: true,
            },
        ],
        runs,
        sizeBuckets: [],
        fonts: [],
        meta: { title: null, author: null, producer: null, creator: null, creationDate: null },
        fingerprint: {
            pageSizes: [],
            orientation: "portrait",
            columns: 1,
            fonts: [],
            sizeBuckets: [],
            marginBox: { left: 0, right: 0, top: 0, bottom: 0 },
        },
    };
}

describe("detectTables", () => {
    it("keeps the word spaces of a cell the text layer split into pieces", () => {
        const bold = { weight: "bold" as const };
        const rows = [
            [run("Name", 50, 700, 24, bold), run("Class", 150, 700, 24, bold), run("Wt", 250, 700, 12, bold)],
            // Words a space apart; an empty space run between them, as a text layer leaves it.
            [
                run("Glow", 50, 688, 20),
                run("", 70, 688, 0.3),
                run("Lamp", 72.4, 688, 22),
                run("Basic", 150, 688, 22),
                run("2kg", 250, 688, 14),
            ],
            // A small-capitals piece with no gap belongs to its word.
            [
                run("W", 50, 676, 8),
                run("ick", 58.1, 676, 14),
                run("Pistol", 150, 676, 24),
                run("1kg", 250, 676, 14),
            ],
            [run("Ember", 50, 664, 26), run("Basic", 150, 664, 22), run("3kg", 250, 664, 14)],
        ].flat();
        const [table] = detectTables(irOf(rows));
        expect(table?.rows.map((r) => r.cells[0]?.text)).toEqual(["Glow Lamp", "Wick", "Ember"]);
    });

    it("reads once the letters a piece set back over the text before it reprints", () => {
        const bold = { weight: "bold" as const };
        const rows = [
            [run("Name", 50, 700, 24, bold), run("Class", 150, 700, 24, bold), run("Wt", 250, 700, 12, bold)],
            // "Gl" printed, then "Glow" set back over it.
            [
                run("Gl", 50, 688, 10),
                run("Glow", 51, 688, 20),
                run("Basic", 150, 688, 22),
                run("2kg", 250, 688, 14),
            ],
            [run("Ember", 50, 676, 26), run("Basic", 150, 676, 22), run("3kg", 250, 676, 14)],
            [run("Wick", 50, 664, 20), run("Basic", 150, 664, 22), run("1kg", 250, 664, 14)],
        ].flat();
        const [table] = detectTables(irOf(rows));
        expect(table?.rows.map((r) => r.cells[0]?.text)).toEqual(["Glow", "Ember", "Wick"]);
    });

    it("keeps a word of the text beside a table, ending short of a column, out of that column", () => {
        const bold = { weight: "bold" as const };
        const prose = { size: 10 };
        const rows = [
            [
                run("Advance", 150, 700, 40, bold),
                run("Cost", 250, 700, 20, bold),
                run("Type", 300, 700, 20, bold),
            ],
            [
                run("lamps", 40, 688, 40, prose),
                run("Wick Lore", 150, 688, 44),
                run("100", 250, 688, 14),
                run("S", 300, 688, 6),
            ],
            // A prose word set between rows, its end short of the Advance column.
            [
                run("trim the", 40, 676, 40, prose),
                run("lantern", 105, 676, 35, prose),
                run("Glow Sense", 150, 676, 48),
                run("100", 250, 676, 14),
                run("T", 300, 676, 6),
            ],
            [
                run("wicks.", 40, 664, 30, prose),
                run("Ember", 150, 664, 30),
                run("200", 250, 664, 14),
                run("S", 300, 664, 6),
            ],
        ].flat();
        const [table] = detectTables(irOf(rows));
        const texts = table?.rows.map((r) => r.cells.map((c) => c.text)) ?? [];
        expect(texts[1]).toContain("Glow Sense");
        expect(texts[1]).toContain("trim the lantern");
    });

    it("reads on past a title stacked beside the first record under the header", () => {
        const bold = { weight: "bold" as const };
        const title = { font: "TitleFace" };
        const record = (name: string, y: number): IRTextRun[] => [
            run(name, 150, y, 60),
            run("100", 250, y, 14),
            run("S", 300, y, 6),
        ];
        const rows = [
            [
                run("Advance", 150, 700, 40, bold),
                run("Cost", 250, 700, 20, bold),
                run("Type", 300, 700, 20, bold),
            ],
            record("Trimming", 690),
            [run("WARDEN", 50, 686, 40, title)],
            record("Wick Lore", 680),
            record("Glazing", 670),
            record("Oil Mixing", 660),
        ].flat();
        const [table] = detectTables(irOf(rows));
        expect(table?.rows.map((r) => r.cells.find((c) => /\p{L}{3}/u.test(c.text))?.text)).toEqual([
            "Trimming",
            "Wick Lore",
            "Glazing",
            "Oil Mixing",
        ]);
    });

    it("keeps two records apart when prose beside them sits between their lines", () => {
        const bold = { weight: "bold" as const };
        const record = (name: string, y: number): IRTextRun[] => [
            run(name, 150, y, 60),
            run("100", 250, y, 14),
            run("S", 300, y, 6),
        ];
        const rows = [
            [
                run("Advance", 150, 700, 40, bold),
                run("Cost", 250, 700, 20, bold),
                run("Type", 300, 700, 20, bold),
            ],
            [run("Lamp", 50, 688, 20), ...record("Trimming", 688)],
            [run("lore", 50, 676, 20), ...record("Wick Lore", 676)],
            // Prose in the margin, on baselines between the records, running into the name column.
            [run("Lamplighters", 50, 670, 60), run("keep", 150, 670, 20)],
            record("Glazing", 664),
            [run("the night", 50, 658, 60), run("at bay.", 150, 658, 30)],
            record("Oil Mixing", 652),
        ].flat();
        const [table] = detectTables(irOf(rows));
        expect(table?.rows.filter((r) => r.cells.some((c) => c.text.trim() === "100"))).toHaveLength(4);
        expect(table?.rows.some((r) => r.cells.some((c) => c.text.includes("100 100")))).toBe(false);
    });

    it("reads on past a quote set line by line down the table's margin", () => {
        const bold = { weight: "bold" as const };
        const italic = { italic: true };
        const record = (side: string, name: string, y: number): IRTextRun[] => [
            ...(side === "" ? [] : [run(side, 50, y, 60)]),
            run(name, 150, y, 60),
            run("100", 250, y, 14),
            run("S", 300, y, 6),
        ];
        const rows = [
            [
                run("Advance", 150, 700, 40, bold),
                run("Cost", 250, 700, 20, bold),
                run("Type", 300, 700, 20, bold),
            ],
            record("", "Trimming", 688),
            record("", "Wick Lore", 676),
            [run("“Light the way", 50, 669, 60, italic)],
            record("", "Glazing", 664),
            [run("for others.”", 50, 657, 50, italic)],
            record("", "Oil Mixing", 652),
        ].flat();
        const [table] = detectTables(irOf(rows));
        expect(table?.rows.map((r) => r.cells.find((c) => /\p{L}{3}/u.test(c.text))?.text)).toEqual([
            "Trimming",
            "Wick Lore",
            "Glazing",
            "Oil Mixing",
        ]);
    });

    it("finds a table's columns beside a column of prose, and joins a cell's wrapped lines to their row", () => {
        const bold = { weight: "bold" as const };
        const lines: IRTextRun[] = [];
        // Prose set one line at a time above the table outnumbers its rows.
        for (let k = 0; k < 30; k++) {
            lines.push(run(`Lamp lore line ${k} runs on and on`, 50, 760 - k * 4, 200));
        }
        lines.push(
            run("Wick", 50, 600, 30, bold),
            run("Cost", 150, 600, 30, bold),
            run("Type", 250, 600, 30, bold),
            run("Needs", 350, 600, 40, bold),
        );
        const rows: [string, string, string, string][] = [
            ["Trimming", "100", "Skill", "-"],
            ["Snuffing", "200", "Talent", "Ag 30"],
            ["Glowing", "300", "Talent", "-"],
            ["Shading", "400", "Talent", "-"],
            ["Dimming", "500", "Talent", "-"],
            ["Kindling", "600", "Talent", "-"],
        ];
        rows.forEach(([a, b, c, d], k) => {
            const y = 585 - k * 15;
            lines.push(run(a, 50, y, 40), run(b, 150, y, 20), run(c, 250, y, 30), run(d, 350, y, 30));
        });
        // A row set beside both lines of its wrapped cell, and one whose cell wraps below it.
        lines.push(
            run("Ag 40, Lamp", 350, 499, 50),
            run("Warding", 50, 494, 40),
            run("700", 150, 494, 20),
            run("Talent", 250, 494, 30),
            run("(Oil)", 350, 489, 30),
        );
        lines.push(
            run("Last Light", 50, 479, 40),
            run("800", 150, 479, 20),
            run("Talent", 250, 479, 30),
            run("Ag 50, Lamp", 350, 479, 50),
        );
        lines.push(run("(Wick)", 350, 470, 30));
        const tables = detectTables(irOf(lines));
        const found = tables.find((t) => t.headers.join("|") === "Wick|Cost|Type|Needs");
        const texts = found?.rows.map((r) => r.cells.map((c) => c.text));
        expect(texts?.find((r) => r[0] === "Warding")).toEqual([
            "Warding",
            "700",
            "Talent",
            "Ag 40, Lamp (Oil)",
        ]);
        expect(texts?.find((r) => r[0] === "Last Light")).toEqual([
            "Last Light",
            "800",
            "Talent",
            "Ag 50, Lamp (Wick)",
        ]);
    });

    it("reads on past rows set centred beside cells of two lines, each line to the row it stands nearer", () => {
        const bold = { weight: "bold" as const };
        const lines: IRTextRun[] = [
            run("Wick", 50, 600, 30, bold),
            run("Cost", 150, 600, 30, bold),
            run("Type", 250, 600, 30, bold),
            run("Needs", 350, 600, 40, bold),
        ];
        (["Trimming", "Snuffing", "Kindling", "Shading"] as const).forEach((name, k) => {
            const y = 585 - k * 15;
            lines.push(
                run(name, 50, y, 40),
                run("100", 150, y, 20),
                run("Skill", 250, y, 30),
                run("-", 350, y, 5),
            );
        });
        // Each row's needs wrap over two lines set about it, the first above it;
        // the reader split the second line of one into two runs.
        lines.push(
            run("Ag 40, Lamp", 350, 525, 50),
            run("Glowing", 50, 520, 40),
            run("200", 150, 520, 20),
            run("Talent", 250, 520, 30),
            run("and/or Lamp", 350, 514, 40),
            run("(Oil)", 395, 514, 20),
            run("Ag 50, Lamp", 350, 497, 50),
            run("Warding", 50, 492, 40),
            run("200", 150, 492, 20),
            run("Talent", 250, 492, 30),
            run("(Wick)", 350, 486, 30),
            run("Last Light", 50, 466, 40),
            run("300", 150, 466, 20),
            run("Talent", 250, 466, 30),
            run("Ag 60", 350, 466, 30),
        );
        const found = detectTables(irOf(lines)).find((t) => t.headers.join("|") === "Wick|Cost|Type|Needs");
        const texts = found?.rows.map((r) => r.cells.map((c) => c.text));
        expect(texts?.find((r) => r[0] === "Glowing")).toEqual([
            "Glowing",
            "200",
            "Talent",
            "Ag 40, Lamp and/or Lamp (Oil)",
        ]);
        expect(texts?.find((r) => r[0] === "Warding")).toEqual([
            "Warding",
            "200",
            "Talent",
            "Ag 50, Lamp (Wick)",
        ]);
        expect(texts?.find((r) => r[0] === "Last Light")).toEqual(["Last Light", "300", "Talent", "Ag 60"]);
    });

    it("reads a table off a page image scanned askew row by row: a row's last cell set lower than its first", () => {
        // The page leans 1 point in 60: across the table a row falls 6 points, a third of its pitch.
        const lean = -1 / 60;
        const at = (x: number, y: number): number => y + lean * x;
        const lines: IRTextRun[] = [
            run("Wick", 50, at(50, 600), 30),
            run("Cost", 150, at(150, 600), 30),
            run("Type", 250, at(250, 600), 30),
            run("Needs", 350, at(350, 600), 40),
        ];
        (["Trimming", "Snuffing", "Kindling", "Shading", "Glowing"] as const).forEach((name, k) => {
            const y = 583 - k * 17;
            lines.push(
                run(name, 50, at(50, y), 40),
                run("100", 150, at(150, y), 20),
                run("Skill", 250, at(250, y), 30),
                run("Lamp", 350, at(350, y), 30),
            );
        });
        const ir = irOf(lines);
        const page = ir.pages[0];
        if (page !== undefined) {
            page.hasTextLayer = false;
        }
        expect(pageLean(ir.runs)).toBeCloseTo(lean, 3);
        const tables = detectTables(ir);
        expect(tables).toHaveLength(1);
        // Each record whole, on its own row.
        expect(
            tables[0]?.rows.map((r) => r.cells.map((c) => c.text)).filter((cells) => cells[0] !== "Wick"),
        ).toEqual(
            ["Trimming", "Snuffing", "Kindling", "Shading", "Glowing"].map((n) => [
                n,
                "100",
                "Skill",
                "Lamp",
            ]),
        );
        // Set type does not lean.
        expect(pageLean([run("Lamp", 50, 500, 30), run("Wick", 150, 500, 30)])).toBe(0);
    });

    it("reads a table off a page image whole: a header set in body type, scraps of noise beside its rows", () => {
        const lines: IRTextRun[] = [
            run("Wick", 50, 600, 30),
            run("Cost", 150, 600, 30),
            run("Type", 250, 600, 30),
            run("Needs", 350, 600, 40),
        ];
        (["Trimming", "Snuffing", "Kindling", "Shading"] as const).forEach((name, k) => {
            const y = 585 - k * 15;
            lines.push(run(name, 50, y, 40), run("100", 150, y, 20), run("Skill", 250, y, 30));
        });
        lines.push(run("[i", 540, 548, 8, { size: 7 }));
        lines.push(
            run("Glowing", 50, 520, 40),
            run("200", 150, 520, 20),
            run("Talent", 250, 520, 30),
            run("Ag 40, Lamp", 350, 520, 50),
            run("and/or Lamp", 350, 511, 40),
            run("(Oil)", 395, 511, 20),
            run("L", 560, 511, 5),
            run("Warding", 50, 496, 40),
            run("200", 150, 496, 20),
            run("Talent", 250, 496, 30),
            // Past the last record, scraps and prose beside the table are no part of it.
            run("Re", 540, 480, 10),
            run("a lamp burns low", 80, 465, 80),
        );
        const ir = irOf(lines);
        const page = ir.pages[0];
        if (page !== undefined) {
            page.hasTextLayer = false;
        }
        const records = detectTables(ir)
            .flatMap((t) => t.rows)
            .map((r) => r.cells.map((c) => c.text));
        expect(records.find((r) => r[0] === "Glowing")).toEqual([
            "Glowing",
            "200",
            "Talent",
            "Ag 40, Lamp and/or Lamp (Oil)",
        ]);
        expect(records.find((r) => r[0] === "Warding")).toEqual(["Warding", "200", "Talent"]);
        expect(records.some((r) => r.some((c) => /Re|lamp burns/u.test(c)))).toBe(false);
        expect(
            detectTables(ir).some(
                (t) =>
                    t.rows.some((r) => r.cells[0]?.text === "Trimming") &&
                    t.rows.some((r) => r.cells[0]?.text === "Warding"),
            ),
        ).toBe(true);
    });

    it("joins a row the layout splits over lines set closer than its rows", () => {
        const bold = { weight: "bold" as const };
        const lines: IRTextRun[] = [
            run("Wick", 50, 700, 30, bold),
            run("Cost", 150, 700, 30, bold),
            run("Type", 250, 700, 30, bold),
            run("Needs", 350, 700, 40, bold),
        ];
        const entries: [string, string, string, string, string, string][] = [
            ["Lamp Lore (Old", "Ways) +10", "400", "Skill", "Lamp Lore (Old", "Ways)"],
            ["Lamp Lore (Tides)", "+20", "800", "Skill", "Lamp Lore (Tides)", "+10"],
            ["Lamp Lore (Reeds)", "+20", "400", "Skill", "Lamp Lore (Reeds)", "+10"],
        ];
        entries.forEach(([name1, name2, cost, type, need1, need2], k) => {
            const y = 685 - k * 23;
            lines.push(run(name1, 50, y, 60), run(need1, 350, y, 60));
            lines.push(run(cost, 150, y - 5.4, 20), run(type, 250, y - 5.4, 30));
            lines.push(run(name2, 50, y - 10.8, 30), run(need2, 350, y - 10.8, 30));
        });
        const found = detectTables(irOf(lines)).find((t) => t.headers.join("|") === "Wick|Cost|Type|Needs");
        expect(found?.rows.map((r) => r.cells.map((c) => c.text))).toEqual([
            ["Lamp Lore (Old Ways) +10", "400", "Skill", "Lamp Lore (Old Ways)"],
            ["Lamp Lore (Tides) +20", "800", "Skill", "Lamp Lore (Tides) +10"],
            ["Lamp Lore (Reeds) +20", "400", "Skill", "Lamp Lore (Reeds) +10"],
        ]);
    });

    it("keeps a scrap of margin noise left of the table out of its first column", () => {
        const bold = { weight: "bold" as const };
        const rows = [
            [
                run("Name", 100, 700, 24, bold),
                run("Cost", 200, 700, 20, bold),
                run("Type", 300, 700, 20, bold),
            ],
            [
                run("I", 60, 688, 3),
                run("Glow", 100, 688, 20),
                run("100", 200, 688, 14),
                run("S", 300, 688, 6),
            ],
            [run("Wick", 100, 676, 20), run("200", 200, 676, 14), run("S", 300, 676, 6)],
            [run("Ember", 100, 664, 26), run("300", 200, 664, 14), run("T", 300, 664, 6)],
        ].flat();
        const [table] = detectTables(irOf(rows));
        expect(table?.rows.map((r) => r.cells[0]?.text)).toEqual(["Glow", "Wick", "Ember"]);
    });

    it("keeps a scrap in the gutter before a column out of that column's cell", () => {
        const bold = { weight: "bold" as const };
        const rows = [
            [run("Key", 20, 700, 18, bold), run("Name", 100, 700, 24, bold), run("Cost", 200, 700, 20, bold)],
            [run("A", 20, 688, 6), run("I", 70, 688, 3), run("Glow", 100, 688, 20), run("100", 200, 688, 14)],
            [run("B", 20, 676, 6), run("Wick", 100, 676, 20), run("200", 200, 676, 14)],
            [run("C", 20, 664, 6), run("Ember", 100, 664, 26), run("300", 200, 664, 14)],
        ].flat();
        const [table] = detectTables(irOf(rows));
        expect(table?.rows.map((r) => r.cells.find((c) => c.colIndex === 1)?.text)).toEqual([
            "Glow",
            "Wick",
            "Ember",
        ]);
    });
});
