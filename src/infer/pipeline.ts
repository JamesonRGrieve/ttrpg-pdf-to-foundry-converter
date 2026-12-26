// SPDX-License-Identifier: AGPL-3.0-or-later
import type { Logger } from "../logger.ts";
import type { Entity, EntityGraph, FoundryDocumentType, JsonObject, JsonValue } from "../types/entity.ts";
import type { IR, IRTextRun } from "../types/ir.ts";
import { id16 } from "../util/hash.ts";
import { byteCompare } from "../util/ordered.ts";
import { escapeHtml, NOTE_MARKERS } from "../util/text.ts";
import { readAlternativeCareers, withoutBecoming } from "./alternative-careers.ts";
import { applyAmmunitionEffects, applyAmmunitionWeaponTypes, usedWithArmourTypes } from "./ammunition.ts";
import { inferBookSlug, inferBookTitle } from "./book.ts";
import {
    type AdvancementTable,
    attachCareerAdvancement,
    headingAbove,
    isCharacteristicCostTable,
    headingBeside,
    innerHeaderLines,
    isRankTable,
    type KindOf,
    rankAdvances,
    rankCharts,
    topLine,
} from "./career-advancement.ts";
import { classifyTable } from "./classify.ts";
import {
    headerRole,
    isAdvanceList,
    isAttributeScale,
    mergedHeaderRoles,
    normalizeHeader,
    type Role,
    shipTableRoles,
} from "./columns.ts";
import { applyCuePresets } from "./cue-presets.ts";
import { applyCyberneticTypes } from "./cybernetic-types.ts";
import { detectEntries, type Entry, fieldPages, runningHeads } from "./detect-entries.ts";
import { detectNumericGrids } from "./detect-grids.ts";
import { captionNames, detectStatRows } from "./detect-stat-rows.ts";
import { detectTables } from "./detect-tables.ts";
import { detectTitledTables } from "./detect-titled-tables.ts";
import {
    applyFocusSkillCharacteristics,
    armourModificationCategory,
    armourModificationSection,
    CHARACTERISTICS,
    entryItem,
    entryType,
    isSectionShell,
    joinPactGroups,
    joinFieldHeadings,
    joinSkillCharacteristics,
    namesGearCategory,
    splitModificationLists,
    splitSubSystemBullets,
    splitTalentLists,
    typeNamedBy,
    withDisciplines,
} from "./entry-types.ts";
import { applyDefaultIcons } from "./icons.ts";
import { applyIdentifiers } from "./identifiers.ts";
import { inlineWeapons } from "./inline-weapons.ts";
import { withLigaturesJoined, withLostLettersRestored } from "./ligatures.ts";
import { applyModificationEffects } from "./mod-effects.ts";
import {
    cleanName,
    endsMidSentence,
    FUNCTION_WORDS,
    headingLabels,
    readsAsProse,
    rejoinSplitWords,
    splitTier,
    startsLikeName,
    stripHeadingLabel,
    titleCase,
    wordsOf,
} from "./names.ts";
import {
    captionWeaponClass,
    isEmptyCell,
    parseArmourType,
    parseGearCategory,
    parseShipComponentType,
    parseWeaponClass,
    parseShipWeaponType,
    parseWeaponType,
    splitTrailingClass,
} from "./notation.ts";
import { skillKey } from "./npc-skills.ts";
import {
    listedBase,
    type NpcItem,
    type ParsedNpc,
    parseNpc,
    reinforcementTerms,
    rejoinSmallCaps,
} from "./npc.ts";
import { applyOrderTests } from "./order-tests.ts";
import {
    type KeyedTable,
    namesOriginStep,
    asOrigins,
    type OriginPathReading,
    type OriginRule,
    originStepNamedBy,
    pairsSteps,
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
    repeatedGrantLabels,
    sameOrigin,
    statblockReading,
    withCitedOrigins,
    withFollowedRules,
    withKeyedTables,
    withoutLabelReadings,
    withOwnRules,
    withSkillLevelBase,
} from "./origin-paths.ts";
import { applyOriginPrerequisites } from "./origin-prerequisites.ts";
import { withoutOverlaidCopies } from "./overlaid.ts";
import { inferPageNumbering, printedPage, type PageNumbering } from "./page-numbers.ts";
import { isWeaponNameLine, panelWeapons } from "./panel-weapons.ts";
import { variantGrid } from "./profile-variants.ts";
import { buildRollTable, rollResults } from "./roll-tables.ts";
import { isLoadRow, mapRow, NO_DAMAGE, type RowCells, type RowMapping, rowType } from "./rows.ts";
import {
    ACTOR_SEGMENT,
    buildActor,
    buildItem,
    buildOriginPath,
    buildVehicle,
    CRAFT_SEGMENT,
    ITEM_TYPES,
    isPhysicalType,
    itemSegment,
    packName,
    sourceBookLabel,
    toHtml,
    placeEffect,
    variantizeRulesFields,
    type ItemType,
    type Line,
} from "./schema.ts";
import { isLabelRow } from "./stat-labels.ts";
import { baseSkillLevel, type OriginStepDef, type TargetSchema } from "./targets.ts";
import {
    applyTwoHandedClasses,
    applyTwoHandedNames,
    twoHandedClasses,
    twoHandedNames,
} from "./two-handed.ts";
import type { ContentType, DetectedNumericGrid, DetectedTable, TableRow } from "./types.ts";
import { isVehicleProfile, panelPairs, parseVehicle } from "./vehicle.ts";
import {
    hasShipHeader,
    headingHullType,
    isShipLabel,
    isShipProfile,
    parseShip,
    shipPairs,
} from "./voidcraft.ts";

/**
 * Structural inference: IR → Foundry compendium entities. Everything is found
 * from layout and typography — tables by column alignment or caption, stat
 * blocks by their characteristic grid, catalogue entries by bold-name blocks —
 * and mapped onto the Foundry system's schema. Nothing is looked up by what a
 * document is or says.
 */

export interface InferResult {
    graph: EntityGraph;
    line: Line;
    book: string;
    pageNumbering: PageNumbering;
    diagnostics: {
        tables: number;
        unclassifiedTables: number;
        grids: number;
        entries: number;
        entities: number;
    };
}

/** Table content type → the Foundry item type its rows become. */
const TABLE_ITEM_TYPE: Partial<Record<ContentType, ItemType>> = {
    weapon: "weapon",
    armour: "armour",
    ammo: "ammunition",
    gear: "gear",
    tool: "gear",
    consumable: "gear",
    cybernetic: "cybernetic",
    "force-field": "forceField",
    "weapon-mod": "weaponModification",
    "armour-mod": "armourModification",
    talent: "talent",
    trait: "trait",
    skill: "skill",
    "psychic-power": "psychicPower",
    "ship-component": "shipComponent",
    "ship-weapon": "shipWeapon",
    "critical-injury": "criticalInjury",
    condition: "condition",
    mutation: "mutation",
    malignancy: "malignancy",
    "mental-disorder": "mentalDisorder",
};

/** Item types a table's column set can name (its content type's), read from its other headers. */
const TABLED_TYPES: ReadonlySet<ItemType> = new Set(Object.values(TABLE_ITEM_TYPE));

/**
 * A table's first (name) column headed with a schema type word says what its
 * rows are ("TALENT", "SKILL", "OATH"…) more reliably than the other headers:
 * a prerequisite and a benefit beside an oath do not make it a talent. Of the
 * types a column set can name, only these few are read from the name column;
 * a "Condition" column heads a table of modifiers as often as of conditions.
 */
const NAME_HEADER_TYPES: readonly [RegExp, ItemType][] = [
    [/^talents?$/u, "talent"],
    [/^skills?$/u, "skill"],
    [/^traits?$/u, "trait"],
    [/^weapons?$/u, "weapon"],
    [/^armou?rs?$/u, "armour"],
    [/^(psychic )?powers?$/u, "psychicPower"],
    ...ITEM_TYPES.filter((type) => !TABLED_TYPES.has(type)).map((type): [RegExp, ItemType] => [
        new RegExp(`^${type.replace(/[A-Z]/gu, (c) => ` ${c.toLowerCase()}`)}s?$`, "u"),
        type,
    ]),
];

export function nameHeaderType(table: DetectedTable): ItemType | undefined {
    const first = normalizeHeader(table.headers[0] ?? "");
    return NAME_HEADER_TYPES.find(([re]) => re.test(first))?.[1];
}

/** Longest plausible entity name; longer "names" are prose that leaked into a name column. */
const MAX_NAME_LENGTH = 60;

/** A variable-level placeholder after a name — `(X)` — that a summary listing may omit. */
const LEVEL_PLACEHOLDER = /\s*\(\p{Lu}\)\s*$/u;

/** Identity of a name for merging readings: case, punctuation and a level placeholder ignored. */
/** A name's key with a closing plural "s" dropped, so singular and plural forms share it. */
export function singularKey(name: string): string {
    return nameKey(name).replace(/(?<=[^s])s$/u, "");
}

export function nameKey(name: string): string {
    return name
        .replace(LEVEL_PLACEHOLDER, "")
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, "");
}

class EntityCollector {
    readonly entities: Entity[] = [];
    readonly warnings: string[] = [];
    /** Each ammunition's printed `Used With` line, by its name key (see `applyAmmunitionWeaponTypes`). */
    readonly usedWith = new Map<string, string>();
    /** Ammunition read from its own entry with no `Used With` line (one shell of a section of shells), by name key. */
    readonly ownEntryAmmunition = new Set<string>();
    readonly line: Line;

    constructor(
        readonly target: TargetSchema,
        /** The book's slug: names the packs. */
        readonly book: string,
        readonly numbering: PageNumbering,
        /** The book as its documents' source records cite it ("DH2: <title>"). */
        readonly sourceBook: string,
    ) {
        this.line = target.line;
    }

    page(pageIndex: number): string {
        return printedPage(this.numbering, pageIndex);
    }

    add(
        documentType: FoundryDocumentType,
        segment: string,
        body: JsonObject,
        pageIndex: number,
        blockId: string,
        unparsed: readonly string[] = [],
    ): void {
        for (const u of unparsed) {
            this.warnings.push(`p${this.page(pageIndex)} ${String(body["name"])}: unparsed ${u}`);
        }
        this.entities.push({
            blockId,
            documentType,
            group: this.line,
            pack: packName(this.line, this.book, segment),
            ordinal: this.entities.length,
            fields: body,
            images: {},
            provenance: { pageIndex, y: 0 },
            ...(unparsed.length > 0 ? { unparsed: [...unparsed] } : {}),
        });
    }
}

/** Resolve a table's headers to roles; merged headers ("Clip Rld") yield several. */
function columnRoles(table: DetectedTable): (Role[] | null)[] {
    // A bare "Rating" beside an overload roll is a force field's protection rating.
    const overload = table.headers.some((h) => headerRole(h) === "overload");
    return shipTableRoles(
        table.headers.map((h) => {
            const role = headerRole(h) ?? (overload && /^\s*rating\s*$/iu.test(h) ? "protection" : null);
            return role === null ? mergedHeaderRoles(h) : [role];
        }),
        table.headers,
    );
}

/** One data row → cells keyed by role, splitting merged columns on whitespace. */
function rowCells(row: TableRow, roles: readonly (Role[] | null)[]): RowCells {
    const cells: RowCells = {};
    for (const cell of row.cells) {
        const cellRoles = roles[cell.colIndex];
        const text = cell.text.trim();
        if (cellRoles === undefined || cellRoles === null || text.length === 0) {
            continue;
        }
        const [only] = cellRoles;
        if (cellRoles.length === 1 && only !== undefined) {
            // Two columns of one role (e.g. two aptitude columns) form a list.
            cells[only] = cells[only] === undefined ? text : `${cells[only]}, ${text}`;
            continue;
        }
        const parts = text.split(/\s+/u);
        if (parts.length === cellRoles.length) {
            parts.forEach((part, i) => {
                const r = cellRoles[i];
                if (r !== undefined) {
                    cells[r] = part;
                }
            });
            continue;
        }
        const split = splitNumberFromText(text, cellRoles);
        if (split !== null) {
            cells[split.numberRole] = split.number;
            cells[split.textRole] = split.text;
        }
    }
    return cells;
}

/** Roles whose values are a bare count or rating. */
const NUMBER_ROLES: ReadonlySet<Role> = new Set([
    "armourPoints",
    "maxAgility",
    "penetration",
    "clip",
    "protection",
]);

/**
 * A merged cell of one counted role and one worded role ("Location(s) AP"),
 * whose wrapped text set the number among the words ("Head, Arms, 8 Body,
 * Legs"): its one bare number is the count, the rest the words. Null when the
 * roles are not one of each or the text holds no single bare number.
 */
export function splitNumberFromText(
    text: string,
    roles: readonly Role[],
): { numberRole: Role; number: string; textRole: Role; text: string } | null {
    const [first, second] = roles;
    if (roles.length !== 2 || first === undefined || second === undefined) {
        return null;
    }
    const numberRole = NUMBER_ROLES.has(first) ? first : NUMBER_ROLES.has(second) ? second : null;
    const textRole = numberRole === first ? second : first;
    if (numberRole === null || NUMBER_ROLES.has(textRole)) {
        return null;
    }
    const words = text.split(/\s+/u);
    const numbers = words.filter((w) => /^\d+$/u.test(w));
    if (numbers.length !== 1 || numbers[0] === undefined) {
        return null;
    }
    return {
        numberRole,
        number: numbers[0],
        textRole,
        text: words.filter((w) => w !== numbers[0]).join(" "),
    };
}

/** The name column: the explicitly named one, else the first column most rows fill. */
function nameColumn(table: DetectedTable, roles: readonly (Role[] | null)[]): number {
    const named = roles.findIndex((r) => r !== null && r.length === 1 && r[0] === "name");
    if (named >= 0) {
        return named;
    }
    let best = 0;
    let bestFill = -1;
    table.headers.forEach((_, col) => {
        const fill = table.rows.filter((r) =>
            r.cells.some((c) => c.colIndex === col && c.text.trim().length > 0),
        ).length;
        if (fill > bestFill && (roles[col] === null || roles[col] === undefined)) {
            best = col;
            bestFill = fill;
        }
    });
    return best;
}

/** A table rendered as HTML: header row, then one row per data row. */
function tableHtml(table: DetectedTable): string {
    const head = `<tr>${table.headers.map((h) => `<th>${escapeHtml(h)}</th>`).join("")}</tr>`;
    const cell = (row: TableRow, col: number): string =>
        escapeHtml(row.cells.find((c) => c.colIndex === col)?.text ?? "");
    const body = table.rows
        .filter((r) => !r.isHeaderRow && !r.isSectionHeader)
        .map((r) => `<tr>${table.headers.map((_, i) => `<td>${cell(r, i)}</td>`).join("")}</tr>`)
        .join("");
    return `<table>${head}${body}</table>`;
}

/**
 * A table that is itself one item — a severity table whose rows are the
 * item's graded effects — named by its caption.
 */
function extractTableItem(table: DetectedTable, type: ItemType, out: EntityCollector): void {
    const name = cleanName(table.tableTitle ?? "");
    if (name.length === 0) {
        return;
    }
    const effect = tableHtml(table);
    const graded = type === "criticalInjury" ? criticalEffects(table) : null;
    out.add(
        "Item",
        itemSegment(type),
        buildItem({
            type,
            name,
            line: out.line,
            book: out.sourceBook,
            page: out.page(table.pageIndex),
            // A critical injury keeps its graded effects in the schema's own
            // fields; the printed table is its description.
            description: graded === null ? "" : effect,
            system: graded ?? {},
            variantized: graded === null ? { effect } : {},
        }),
        table.pageIndex,
        `table-item:${type}`,
    );
}

/** The system's critical injury damage types and body parts (its `damageType` / `bodyPart` choices). */
const CRITICAL_DAMAGE_TYPES = ["impact", "rending", "explosive", "energy"] as const;
const CRITICAL_BODY_PARTS = ["head", "arm", "body", "leg"] as const;
/** Fewest graded rows a severity table keeps for its effects to be read. */
const MIN_GRADES = 3;

/**
 * A severity table read into the schema's critical injury: the damage type
 * and body part its caption names, and each row's effect under its damage
 * figure (`effects.<n>.text`), permanent where the effect says so. Null when
 * its rows are not keyed by single damage figures.
 */
/** The highest severity a critical table grades: a larger number is a roll's range (1-60), not a grade. */
const MAX_SEVERITY = 20;

/** A named result opening after a sentence's end ("… normally. Damaged: …"). */
const NAMED_RESULT_START = /(?<=[.!])\s+(?=\p{Lu}[\p{L}' -]{1,30}:\s)/u;

/**
 * The severities a critical table's grade cell gives: one ("4", "6+") or a
 * range ("1-3") each, several where rows ran together ("1-3 4-5"). Null
 * when the cell is no grade.
 */
export function gradesOf(cell: string): [number, number][] | null {
    const parts = cell.trim().split(/\s+/u);
    const grades = parts.map((part): [number, number] | null => {
        const m = /^(\d{1,2})(?:\s*[-\u2010-\u2015]\s*(\d{1,2})|\+)?$/u.exec(part);
        if (m === null) {
            return null;
        }
        const low = Number(m[1]);
        const high = m[2] === undefined ? low : Number(m[2]);
        return high >= low && high <= MAX_SEVERITY ? [low, high] : null;
    });
    return parts.length > 0 && grades.every((g) => g !== null) ? (grades as [number, number][]) : null;
}

export function criticalEffects(table: DetectedTable): JsonObject | null {
    const words = (table.tableTitle ?? "").toLowerCase().split(/[^a-z]+/u);
    const pick = <T extends string>(choices: readonly T[]): T | undefined =>
        choices.find((c) => words.includes(c) || words.includes(`${c}s`));
    const effects: JsonObject = {};
    for (const row of table.rows.filter((r) => !r.isHeaderRow && !r.isSectionHeader)) {
        const cells = [...row.cells].sort((a, b) => a.colIndex - b.colIndex).map((c) => c.text.trim());
        const grades = gradesOf(cells[0] ?? "");
        const text = cells.slice(1).join(" ").trim();
        if (grades === null || text.length === 0) {
            continue;
        }
        // Rows run together ("1-3 4-5") hold as many named results, in order.
        const named = text.split(NAMED_RESULT_START);
        const results = grades.length > 1 && named.length === grades.length ? named : [text];
        if (results.length !== grades.length && grades.length > 1) {
            continue;
        }
        grades.forEach(([low, high], i) => {
            const result = (results[i] ?? text).trim();
            for (let grade = low; grade <= high; grade++) {
                effects[String(grade)] = { text: toHtml(result), permanent: /\bpermanent/iu.test(result) };
            }
        });
    }
    if (Object.keys(effects).length < MIN_GRADES) {
        return null;
    }
    const damageType = pick(CRITICAL_DAMAGE_TYPES);
    const bodyPart = pick(CRITICAL_BODY_PARTS);
    return {
        ...(damageType === undefined ? {} : { damageType }),
        ...(bodyPart === undefined ? {} : { bodyPart }),
        severity: 1,
        effects,
    };
}

/** A result cell that names an outcome and states its effect: `Name: effect`. */
const NAMED_RESULT = /^(?<name>[^:]{2,50}?):\s+(?<effect>.{10,})$/su;

/**
 * A roll table whose result cells read `Name: effect` lists one `type` item per
 * named result. Returns false when the table is not such a list.
 */
function extractResultTable(table: DetectedTable, type: ItemType, out: EntityCollector): boolean {
    const dataRows = table.rows.filter((r) => !r.isHeaderRow && !r.isSectionHeader);
    const named = dataRows.filter((r) => r.cells.some((c) => NAMED_RESULT.test(c.text.trim())));
    if (named.length * 2 < dataRows.length) {
        return false;
    }
    let found = 0;
    for (const row of table.rows) {
        for (const cell of row.cells) {
            const groups = NAMED_RESULT.exec(cell.text.trim())?.groups;
            const resultName = groups?.["name"];
            const resultEffect = groups?.["effect"];
            if (resultName === undefined || resultEffect === undefined) {
                continue;
            }
            const name = cleanName(resultName);
            const effect = toHtml(resultEffect);
            out.add(
                "Item",
                itemSegment(type),
                buildItem({
                    type,
                    name,
                    line: out.line,
                    book: out.sourceBook,
                    page: out.page(table.pageIndex),
                    description: effect,
                    system: {},
                    variantized: { effect },
                }),
                table.pageIndex,
                `result:${type}`,
            );
            found += 1;
        }
    }
    return found > 0;
}

/** A name that is only one of the schema's craftsmanship choices. */
const CRAFTSMANSHIP_NAME = /^\s*(?:poor|common|good|best)(?:\s+craftsmanship)?\s*$/iu;

/** Pages after a table of ship components that a bare list of upgrades still belongs to the ship. */
const SHIP_UPGRADE_PAGES = 3;

/** Share of a table's text another reader took, under which the table is read on its own. */
const PLAIN_UNCOVERED_SHARE = 0.5;

/** Letters a captioned table's cell needs to mark a plain table's row as one it already holds. */
const MIN_HELD_LETTERS = 4;

/** A column header citing pages ("Page", "Pg."): its rows point to where each entry is printed. */
const PAGE_HEADER = /^(?:pages?|pgs?\.?)$/iu;

/** Fewest advances a headerless table with prose rows in it must hold to be an advance list. */
const MIN_UNHEADED_ADVANCES = 10;
/** The share of its rows (one in this many) a headerless table's advances must at least reach. */
const UNHEADED_ADVANCE_SHARE = 3;

function extractTables(
    ir: IR,
    out: EntityCollector,
    log: Logger,
): {
    tables: number;
    unclassified: number;
    tableRuns: Set<IRTextRun>;
    advancement: AdvancementTable[];
    /** Origins a table of a creation step lists, added once their own rules are read. */
    tableOrigins: OriginPathReading[];
    /** Every table's text, for values tables key by origin. */
    keyed: KeyedTable[];
} {
    const advancement: AdvancementTable[] = [];
    const tableOrigins: OriginPathReading[] = [];
    const found = detectTitledTables(ir);
    const titledPages = new Set(found.map((t) => t.pageIndex));
    // On a page with captioned tables, a table of career advances the plain
    // detector reads that is mostly text no captioned table took (one set
    // after a captioned table whose reader stopped short) is read too. Where
    // it holds most of a captioned table, the captioned table keeps its
    // header and rows and takes only the plain table's rows it lacks.
    const runKey = (r: IRTextRun): string =>
        `${r.pageIndex}:${Math.round(r.x)}:${Math.round(r.y)}:${r.text.trim()}`;
    const plain = detectTables(ir);
    const titledKeys = new Set(found.flatMap((t) => (t.runs ?? []).map(runKey)));
    const share = (runs: readonly IRTextRun[], keys: ReadonlySet<string>): number =>
        runs.length === 0 ? 0 : runs.filter((r) => keys.has(runKey(r))).length / runs.length;
    // Only a table of career advances (most rows a cost, then Skill or Talent).
    const advanceRows = (t: DetectedTable): boolean =>
        rankAdvances(
            [],
            t.rows.map((r) => [...r.cells].sort((a, b) => a.colIndex - b.colIndex).map((c) => c.text)),
            () => null,
        ).length *
            2 >
        t.rows.length;
    const beside = plain.filter(
        (t) =>
            titledPages.has(t.pageIndex) &&
            advanceRows(t) &&
            share(t.runs ?? [], titledKeys) < PLAIN_UNCOVERED_SHARE,
    );
    const taken = new Set<DetectedTable>();
    const titled = found.map((t) => {
        const ownKeys = new Set((t.runs ?? []).map(runKey));
        const over = beside.find(
            (p) =>
                !taken.has(p) &&
                p.pageIndex === t.pageIndex &&
                share(t.runs ?? [], new Set((p.runs ?? []).map(runKey))) >= PLAIN_UNCOVERED_SHARE,
        );
        if (over === undefined) {
            return t;
        }
        taken.add(over);
        // A row is held when one of its cells is, or ends with, a cell of the captioned table.
        const cells = new Set(
            t.rows
                .flatMap((r) => r.cells.map((c) => c.text.trim()))
                .filter((c) => (c.match(/\p{L}/gu) ?? []).length >= MIN_HELD_LETTERS),
        );
        const held = (r: TableRow): boolean =>
            r.cells.some((c) => {
                const text = c.text.trim();
                return cells.has(text) || [...cells].some((k) => text.endsWith(` ${k}`));
            });
        return {
            ...t,
            runs: [...(t.runs ?? []), ...(over.runs ?? []).filter((r) => !ownKeys.has(runKey(r)))],
            rows: [...t.rows, ...over.rows.filter((r) => !r.isHeaderRow && !held(r))],
        };
    });
    const tables = continuedTables([
        ...titled,
        ...plain.filter((t) => !titledPages.has(t.pageIndex)),
        ...beside.filter((t) => !taken.has(t)),
    ]);
    for (const t of tables) {
        log.debug(
            `table p${out.page(t.pageIndex)} ${JSON.stringify(t.tableTitle ?? "")}: ${t.rows.length} rows under [${t.headers.join(" | ")}]`,
        );
    }
    let unclassified = 0;
    const carried = carriedSections(tables);
    // The document's running text, lower-cased, read once when a row needs it.
    let text: string | undefined;
    const documentText = (): string => {
        text ??= ir.runs
            .map((r) => r.text)
            .join(" ")
            .replace(/\s+/gu, " ")
            .toLowerCase();
        return text;
    };
    let rollTables = 0;
    /** Advance tables: those read into a career's advancement, and those no schema field holds for the target. */
    let careerTables = 0;
    let advanceTables = 0;
    /** The page of the last table of ship components read (Space and SP columns). */
    let shipTablePage: number | null = null;
    for (const table of tables) {
        const flatRoles = columnRoles(table).flatMap((r) => r ?? []);
        const shipTable = flatRoles.includes("space") && flatRoles.includes("shipPoints");
        // A captioned roll table is a RollTable, whatever items its rows also define.
        const madeRollTable = addRollTable(table, out);
        if (madeRollTable) {
            rollTables += 1;
        }
        /** A table no item comes from: unclassified unless it made a RollTable, with why. */
        let toCareer = false;
        const skip = (reason: string): void => {
            if (!madeRollTable) {
                unclassified += 1;
            }
            log.debug(
                `table p${out.page(table.pageIndex)} ${JSON.stringify(table.tableTitle ?? "")} ${madeRollTable ? "kept as a roll table only" : "unclassified"}: ${reason}; headers [${table.headers.join(" | ")}], roles [${columnRoles(
                    table,
                )
                    .map((r) => (r === null ? "?" : r.join("+")))
                    .join(" | ")}]`,
            );
        };
        // A career's advancement tables (its characteristic costs, its ranks'
        // advances) feed the career's own document, where the target holds them.
        const runs = table.runs ?? [];
        if (out.target.careerStep !== undefined && runs.length > 0) {
            const costs = isCharacteristicCostTable(
                table.headers,
                table.rows
                    .filter((r) => !r.isHeaderRow && !r.isSectionHeader)
                    .map(
                        (r) =>
                            [...r.cells]
                                .sort((a, b) => a.colIndex - b.colIndex)
                                .find((c) => c.text.trim() !== "")?.text ?? "",
                    ),
            );
            const ranks = isRankTable(table.headers);
            // A table whose header row went unread (set in the body's face) is
            // an advance list when its rows read as advances: a cost, then a type.
            // So is one whose rows are many advances beside prose the
            // detector took into it (a column of text set alongside).
            const unheadedAdvances =
                table.headers.length === 0 && table.rows.length > 0
                    ? rankAdvances(
                          [],
                          table.rows.map((r) =>
                              [...r.cells].sort((a, b) => a.colIndex - b.colIndex).map((c) => c.text),
                          ),
                          () => null,
                      ).length
                    : 0;
            const unheaded =
                unheadedAdvances * 2 > table.rows.length ||
                (unheadedAdvances >= MIN_UNHEADED_ADVANCES &&
                    unheadedAdvances * UNHEADED_ADVANCE_SHARE > table.rows.length);
            if (costs || ranks || unheaded || isAdvanceList(columnRoles(table).flatMap((r) => r ?? []))) {
                toCareer = true;
                advancement.push({
                    kind: costs ? "characteristics" : ranks ? "ranks" : "advances",
                    pageIndex: table.pageIndex,
                    column: Math.min(...runs.map((r) => r.column)),
                    top: Math.max(...runs.map((r) => r.y)),
                    heading: headingAbove(ir, runs),
                    sideHeading: headingBeside(ir, runs, topLine(runs)),
                    innerHeadings: innerHeaderLines(runs).map((line) => [
                        headingBeside(ir, runs, line),
                        headingAbove(ir, line),
                    ]),
                    headers: table.headers,
                    // Each row as wide as its cells reach: a merged header may stand over two of them.
                    // A header row after the table's first record opens the next
                    // rank's table set under it: it is kept to mark where that starts.
                    rows: table.rows
                        .filter(
                            (r, i) =>
                                !r.isSectionHeader &&
                                (!r.isHeaderRow ||
                                    table.rows.slice(0, i).some((p) => !p.isHeaderRow && !p.isSectionHeader)),
                        )
                        .map((r) =>
                            rowTexts(
                                r,
                                Math.max(table.headers.length, ...r.cells.map((c) => c.colIndex + 1)),
                            ),
                        ),
                });
            }
            if (costs || ranks) {
                careerTables += 1;
                log.debug(
                    `table p${out.page(table.pageIndex)} ${JSON.stringify(table.tableTitle ?? "")} read into a career's advancement: its ${costs ? "characteristic costs" : "ranks"}`,
                );
                continue;
            }
        }
        // A caption naming a creation step ("Random Home World", "Divinations")
        // lists origins of that step — unless a page column makes it an index
        // of origins described elsewhere, each read where it is printed.
        const originStep = originStepNamedBy(table.tableTitle ?? "", out.target.originSteps);
        // So does a table pairing the caption's step with another.
        const index =
            table.headers.some((h) => PAGE_HEADER.test(h.trim())) ||
            pairsSteps(originStep, table.headers, out.target.originSteps);
        if (originStep !== null && index) {
            skip("an index of origins described elsewhere");
            continue;
        }
        if (originStep !== null) {
            const rows = table.rows
                .filter((r) => !r.isHeaderRow && !r.isSectionHeader)
                .map((r) => rowTexts(r, table.headers.length));
            const origins = readOriginTable(originStep, rows, table.pageIndex);
            if (origins.length > 0) {
                tableOrigins.push(...origins);
                continue;
            }
        }
        // A name column headed by a creation step ("Home World or Origin")
        // lists that step's origins (their costs, say), not catalogue items.
        if (namesOriginStep(table.headers[0] ?? "", out.target.originSteps)) {
            skip("its name column lists a creation step's origins");
            continue;
        }
        // A caption naming a catalogue type ("… Force Fields") outranks what
        // the headers alone suggest; a captioned roll table of `Name: effect`
        // results is a list of such items.
        const captionType = typeNamedBy(table.tableTitle ?? "");
        if (captionType === "criticalInjury") {
            extractTableItem(table, captionType, out);
            continue;
        }
        if (captionType !== null && extractResultTable(table, captionType, out)) {
            continue;
        }
        // A bare list of upgrades (a name and its rarity) read just after a
        // table of ship components upgrades the ship: supplemental components.
        // A name column headed by a kind ("Armour") under a caption of gear,
        // with none of that kind's own columns (armour points, damage), lists gear.
        const headerType = nameHeaderType(table);
        const profileRole =
            headerType === "armour" ? "armourPoints" : headerType === "weapon" ? "damage" : null;
        const gearAfterAll =
            captionType === null &&
            profileRole !== null &&
            /\bgear\b/iu.test(table.tableTitle ?? "") &&
            !flatRoles.includes(profileRole);
        const readType =
            captionType ??
            (gearAfterAll ? "gear" : headerType) ??
            TABLE_ITEM_TYPE[classifyTable(table).contentType];
        const shipUpgrades =
            readType === "weaponModification" &&
            table.headers.length <= 2 &&
            shipTablePage !== null &&
            table.pageIndex >= shipTablePage &&
            table.pageIndex - shipTablePage <= SHIP_UPGRADE_PAGES;
        if (shipTable) {
            shipTablePage = table.pageIndex;
        }
        const type = shipUpgrades ? "shipComponent" : readType;
        if (type === undefined) {
            skip("no caption, name header or column set names a document type");
            continue;
        }
        const roles = columnRoles(table);
        // A table with an Advance column anywhere (a banner word can take the
        // first header slot) lists purchases, not a catalogue.
        if (isAttributeScale(roles[0]) || isAdvanceList(roles.flatMap((r) => r ?? []))) {
            if (isAdvanceList(roles.flatMap((r) => r ?? []))) {
                // A list of advances is no catalogue: a career's, where the
                // target's careers hold their advancement, else nothing holds it.
                if (toCareer) {
                    careerTables += 1;
                } else {
                    advanceTables += 1;
                }
                log.debug(
                    `table p${out.page(table.pageIndex)} ${JSON.stringify(table.tableTitle ?? "")} ${toCareer ? "read into a career's advancement" : "an advance list: no schema field holds it for this target"}; headers [${table.headers.join(" | ")}]`,
                );
                continue;
            }
            skip("a characteristic scale, not a catalogue");
            continue;
        }
        const nameCol = nameColumn(table, roles);
        const sectionQualified = qualifiedBySection(table, nameCol);
        if (keyedByBands(table, nameCol)) {
            skip("its rows are keyed by bands of values, not names");
            continue;
        }
        // A caption naming a tier ("… Tier 2 …") gives every row that tier.
        const captionTier = /\btier\s*(\d)\b/iu.exec(table.tableTitle ?? "")?.[1];
        // A weapon table with no class column takes the one class its caption names ("Melee Weapons").
        const captionClass = type === "weapon" ? captionWeaponClass(table.tableTitle ?? "") : null;
        // A section row groups the records under it; in a ship weapon table it
        // names their weapon type ("Lances").
        let section: string | null = carried.get(table) ?? null;
        const records: TableRecord[] = [];
        // A weapon table that lists rounds for its launchers (rows of damage
        // with every firing column a dash).
        const listsLoads = type === "weapon" && table.rows.some((r) => isLoadRow(rowCells(r, roles)));
        for (const row of table.rows) {
            if (row.isSectionHeader) {
                section = row.sectionName;
                continue;
            }
            if (row.isHeaderRow) {
                continue;
            }
            if (type === "weapon" && isUnmarkedSectionRow(row, table.headers.length)) {
                section = row.cells
                    .map((c) => c.text.trim())
                    .filter((t) => t !== "")
                    .join(" ");
                continue;
            }
            const rawName = row.cells.find((c) => c.colIndex === nameCol)?.text ?? "";
            const cleaned = cleanName(rawName);
            // A weapon table set without a class column's header leaves each
            // class in the name cell ("Wick Blade Melee").
            const hasClassColumn = roles.some((r) => r?.includes("class") === true);
            const classInName = type === "weapon" && !hasClassColumn ? splitTrailingClass(cleaned) : null;
            const name = sectionQualified.get(row) ?? classInName?.name ?? cleaned;
            // A name starts like a name (capital or digit, perhaps after an
            // opening quote) and reads like one; a lowercase start or a sentence
            // is prose that strayed into the column.
            if (
                !startsLikeName(name) ||
                name.length > MAX_NAME_LENGTH ||
                readsAsProse(name) ||
                endsMidSentence(name) ||
                row.cells.filter((c) => c.text.trim()).length < 2
            ) {
                continue;
            }
            const cells = rowCells(row, roles);
            let fullName = name;
            if (captionTier !== undefined && cells.tier === undefined) {
                cells.tier = captionTier;
            }
            if (classInName !== null) {
                cells.class = classInName.cls;
            }
            if (captionClass !== null && cells.class === undefined) {
                cells.class = captionClass;
            }
            // Beside them, a row of dashes that prints only its rounds' qualities
            // ("Blast (12)") is one of those rounds too.
            const quietLoad =
                listsLoads &&
                ![cells.class, cells.range, cells.rof, cells.clip].some(
                    (c) => c !== undefined && !isEmptyCell(c),
                ) &&
                (cells.damage === undefined || isEmptyCell(cells.damage)) &&
                cells.special !== undefined &&
                !isEmptyCell(cells.special);
            // A catalogue whose name column is headed by a ship weapon type
            // ("Torpedoes | Availability") lists varieties of that weapon; rows
            // under a section of their own list parts fitted to it ("Guidance
            // Systems"), and a row printing nothing past its name is no item.
            const weaponKind = parseShipWeaponType(table.headers[0] ?? "");
            const ownType = rowType(type, cells);
            const kindListed = ownType === "gear" && weaponKind !== null;
            if (
                kindListed &&
                row.cells.filter((c) => c.colIndex !== nameCol && !isEmptyCell(c.text)).length === 0
            ) {
                continue;
            }
            const rowItemType = quietLoad
                ? "ammunition"
                : kindListed
                  ? section === null
                      ? "shipWeapon"
                      : "shipComponent"
                  : ownType;
            // A table of upgrades may list armour's and weapons' together: each
            // row's Used With / Upgrade Type cell says which it fits.
            const fits = cells.usedWith ?? "";
            const itemType =
                rowItemType === "weaponModification" && /\barmou?r\b/iu.test(fits)
                    ? "armourModification"
                    : rowItemType === "armourModification" &&
                        /\bweapons?\b/iu.test(fits) &&
                        !/\barmou?r\b/iu.test(fits)
                      ? "weaponModification"
                      : rowItemType;
            if (itemType === null) {
                continue;
            }
            // A row named only by a craftsmanship (the schema's choices) is a
            // rule looked up by quality, not an item ("Good": overload 01–05).
            if (CRAFTSMANSHIP_NAME.test(name)) {
                continue;
            }
            if (itemType === "shipWeapon" && cells.type === undefined && section !== null) {
                cells.type = section;
            }
            // A ship weapon table whose name column is headed by a weapon type
            // ("Torpedoes") lists varieties of it: each row is one of that type,
            // named with it ("Lamp" → "Lamp Torpedo").
            const kindHeader =
                (itemType === "shipWeapon" && section === null) ||
                (kindListed && itemType === "shipComponent")
                    ? (table.headers[0] ?? "")
                    : "";
            const headedKind = kindHeader === "" ? null : parseShipWeaponType(kindHeader);
            if (headedKind !== null) {
                if (itemType === "shipWeapon") {
                    cells.type ??= kindHeader;
                }
                const kind = singularWord(kindHeader.trim());
                if (!nameKey(name).includes(nameKey(kind))) {
                    fullName = `${name} ${titleCase(kind)}`;
                }
            }
            const mapped = mapRow(itemType, cells);
            // A weapon's technology type is named by the section row it sits
            // under ("Las Weapons"), else by the table's caption.
            if (itemType === "weapon" && mapped.system["type"] === undefined) {
                const above =
                    table.tableTitle === null || table.tableTitle === undefined || table.tableTitle === ""
                        ? parseWeaponType(headingAbove(ir, table.runs ?? []))
                        : null;
                const weaponType =
                    (section === null ? null : parseWeaponType(section)) ??
                    parseWeaponType(table.tableTitle ?? "") ??
                    // An uncaptioned table's heading naming a kind of object
                    // ("Grenades and Missiles") types the rows thrown as one; a
                    // technology in a heading may stand over a table of many.
                    (above !== null && KIND_WEAPON_TYPES.has(above) && mapped.system["class"] === "thrown"
                        ? above
                        : null);
                if (weaponType !== null) {
                    mapped.system["type"] = weaponType;
                }
            }
            // A row naming only its kind's variety ("Frag" under "Grenades")
            // takes the full name the document prints for it.
            if (itemType === "weapon") {
                fullName = kindNamed(name, mapped.system["type"], documentText());
            }
            // An armour's type is named by its section row ("Carapace Armour"),
            // else the caption, else its own name ("Flak Cloak").
            if (itemType === "armour" && mapped.system["type"] === undefined) {
                const armourType =
                    (section === null ? null : parseArmourType(section)) ??
                    parseArmourType(table.tableTitle ?? "") ??
                    parseArmourType(name);
                if (armourType !== null) {
                    mapped.system["type"] = armourType;
                }
            }
            // A ship component's type is named by its section row ("Plasma
            // Drives"), else by the caption ("Supplemental Components").
            if (itemType === "shipComponent" && mapped.system["componentType"] === undefined) {
                const componentType =
                    (section === null ? null : parseShipComponentType(section)) ??
                    parseShipComponentType(table.tableTitle ?? "");
                if (componentType !== null) {
                    mapped.system["componentType"] = componentType;
                } else if (shipUpgrades) {
                    mapped.system["componentType"] = "supplemental";
                }
            }
            // A caption naming its components essential ("Essential
            // Components") says each is one a ship must carry: the schema's flag.
            if (
                itemType === "shipComponent" &&
                parseShipComponentType(table.tableTitle ?? "") === "essential"
            ) {
                mapped.system["essential"] = true;
            }
            // A gear table's caption names its items' category ("Tools").
            if (itemType === "gear" && mapped.system["category"] === undefined) {
                const category = parseGearCategory(table.tableTitle ?? "");
                if (category !== null) {
                    mapped.system["category"] = category;
                }
            }
            records.push({ name: fullName, itemType, cells, mapped });
            // An ammunition's Used With cell is read as its printed `Used With` line.
            const usedWith = cells.usedWith?.trim();
            if (itemType === "ammunition" && usedWith !== undefined && /\p{L}/u.test(usedWith)) {
                out.usedWith.set(nameKey(fullName), usedWith);
            }
        }
        // A row keyed by a roll is a result the table points to, not where the item is catalogued.
        const rolled = roles.some((r) => r?.includes("roll") === true);
        for (const { name, itemType, mapped } of withSubProfiles(distinguishRepeats(records))) {
            out.add(
                "Item",
                itemSegment(itemType),
                buildItem({
                    type: itemType,
                    name,
                    line: out.line,
                    book: out.sourceBook,
                    page: out.page(table.pageIndex),
                    description: "",
                    system: mapped.system,
                    variantized: mapped.variantized,
                }),
                table.pageIndex,
                `${TABLE_READING}${itemType}${rolled ? ROLLED_ROW : ""}`,
                mapped.unparsed,
            );
        }
    }
    log.info(
        `tables: ${tables.length} detected, ${rollTables} roll tables, ${careerTables} career advance tables, ${advanceTables} advance tables (no schema field for this target), ${unclassified} unclassified`,
    );
    return {
        tables: tables.length,
        unclassified,
        tableRuns: new Set(titled.flatMap((t) => t.runs)),
        advancement,
        tableOrigins,
        keyed: tables.map((t) => ({
            title: t.tableTitle ?? "",
            headers: t.headers,
            rows: t.rows
                .filter((r) => !r.isHeaderRow && !r.isSectionHeader)
                .map((r) => rowTexts(r, Math.max(t.headers.length, ...r.cells.map((c) => c.colIndex + 1)))),
        })),
    };
}

/**
 * The schema's weapon types that name a kind of object rather than a
 * technology: a row under them may print only its variety ("Frag" under
 * "Grenades").
 */
const KIND_WEAPON_TYPES: ReadonlySet<string> = new Set(["grenade"]);

/**
 * A weapon row naming only its variety under a section of a kind (`type`
 * "grenade"): its name with the kind's noun, when the document prints that
 * full name ("frag grenade(s)") — a variety whose own name ends on another
 * noun ("Fire Bomb") is never printed so, and keeps its name.
 */
export function kindNamed(name: string, type: JsonValue | undefined, text: string): string {
    if (typeof type !== "string" || !KIND_WEAPON_TYPES.has(type)) {
        return name;
    }
    const words = name.toLowerCase().split(/[^\p{L}]+/u);
    if (words.includes(type) || words.includes(`${type}s`)) {
        return name;
    }
    const escaped = name.toLowerCase().replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
    const printed = new RegExp(`(?:^|[^\\p{L}])${escaped}\\s+${type}s?(?![\\p{L}])`, "u");
    return printed.test(text) ? `${name} ${type.charAt(0).toUpperCase()}${type.slice(1)}` : name;
}

/**
 * A thrown weapon named for the schema's grenade type ("<Name> Grenade(s)")
 * with no type of its own (read from a stat block or a profile, not under a
 * "Grenades" section) is of that type: the system adds the wielder's
 * Strength Bonus to every thrown weapon but a grenade.
 */
export function applyGrenadeTypes(entities: readonly Entity[]): void {
    for (const e of entities) {
        const system = e.fields["system"];
        if (e.fields["type"] !== "weapon" || !isJsonObject(system) || system["class"] !== "thrown") {
            continue;
        }
        const type = system["type"];
        if (typeof type === "string" && type !== "") {
            continue;
        }
        const words = String(e.fields["name"])
            .toLowerCase()
            .split(/[^\p{L}]+/u);
        if (words.some((w) => [...KIND_WEAPON_TYPES].some((kind) => w === kind || w === `${kind}s`))) {
            system["type"] = [...KIND_WEAPON_TYPES][0] ?? "grenade";
        }
    }
}

/** One table row read as an item. */
export interface TableRecord {
    name: string;
    itemType: ItemType;
    cells: RowCells;
    mapped: RowMapping;
}

/**
 * A record a table repeats under the same name with other values (a
 * component's figures for each hull size, a row per size) is another record
 * of that thing: each repeat is named by the first cell that differs from the
 * name's first row ("Wick Lamp (Large)"), so it is not merged into the first.
 * A weapon's repeated rows are its profiles (`withSubProfiles`) and keep their
 * name; an identical repeat stays a duplicate.
 */
export function distinguishRepeats(records: readonly TableRecord[]): TableRecord[] {
    const first = new Map<string, TableRecord>();
    return records.map((record) => {
        const key = nameKey(record.name);
        const base = first.get(key);
        if (base === undefined) {
            first.set(key, record);
            return record;
        }
        if (record.itemType === "weapon") {
            return record;
        }
        const differing = (Object.keys(record.cells) as (keyof RowCells)[]).find(
            (role) =>
                role !== "name" &&
                (record.cells[role] ?? "").trim() !== "" &&
                record.cells[role]?.trim() !== base.cells[role]?.trim(),
        );
        const value = differing === undefined ? undefined : record.cells[differing]?.trim();
        return value === undefined ? record : { ...record, name: `${record.name} (${value})` };
    });
}

/** A sub-row's name: its weapon's name, then the profile's label in brackets. */
const SUB_ROW_NAME = /^(?<base>.+?)\s*\((?<label>[^()]+)\)$/u;

/** Whether a cell prints only a note marker ("†"): its value lies elsewhere. */
function defers(text: string | undefined): boolean {
    return text !== undefined && text.trim().length > 0 && text.replace(NOTE_MARKERS, "").trim() === "";
}

/** A weapon mode (the system's `modes[]` entry) from a sub-row's reading; blank fields inherit the weapon's. */
function modeOf(label: string, system: JsonObject): JsonObject {
    const damage = isJsonObject(system["damage"]) ? system["damage"] : {};
    const clip = isJsonObject(system["clip"]) ? system["clip"] : {};
    const attack = isJsonObject(system["attack"]) ? system["attack"] : {};
    const special = Array.isArray(system["special"]) ? system["special"] : [];
    return {
        label,
        damage:
            typeof damage["formula"] === "string" && damage["formula"] !== NO_DAMAGE ? damage["formula"] : "",
        damageType: typeof damage["type"] === "string" ? damage["type"] : "",
        damageBonus: typeof damage["bonus"] === "number" ? damage["bonus"] : null,
        penetration: typeof damage["penetration"] === "number" ? damage["penetration"] : null,
        range: null,
        addedQualities: special,
        removedQualities: [],
        weaponClass: "",
        attackType: "",
        characteristic: "",
        rateOfFire: isJsonObject(attack["rateOfFire"]) ? attack["rateOfFire"] : null,
        singleUse: false,
        clipMax: typeof clip["max"] === "number" ? clip["max"] : 0,
        reload: typeof system["reload"] === "string" && system["reload"] !== "-" ? system["reload"] : "",
    };
}

/**
 * A table's rows with each weapon's printed sub-profiles folded into it. A
 * weapon whose row defers its profile to the rows under it (its damage
 * cell prints only a note marker) takes those rows, named for it with a
 * label in brackets ("Lamp Rifle (Ember Round)"), as its modes; the first of
 * them is its own profile. Other rows pass through unchanged.
 */
export function withSubProfiles(records: readonly TableRecord[]): TableRecord[] {
    const out: TableRecord[] = [];
    for (const record of records) {
        const sub = SUB_ROW_NAME.exec(record.name)?.groups;
        const base = sub === undefined ? undefined : out.find((r) => r.name === sub["base"]);
        if (
            sub === undefined ||
            base === undefined ||
            base.itemType !== "weapon" ||
            record.itemType !== "weapon" ||
            !defers(base.cells.damage)
        ) {
            out.push(record);
            continue;
        }
        const system = base.mapped.system;
        const modes = Array.isArray(system["modes"]) ? system["modes"] : [];
        const mode = modeOf(sub["label"] ?? "", record.mapped.system);
        if (modes.length === 0) {
            // The first printed profile is the weapon's own.
            for (const field of ["damage", "clip", "reload"] as const) {
                const value = record.mapped.system[field];
                if (value !== undefined) {
                    system[field] = value;
                }
            }
            const attack = system["attack"];
            const rof = isJsonObject(record.mapped.system["attack"])
                ? record.mapped.system["attack"]["rateOfFire"]
                : undefined;
            if (isJsonObject(attack) && rof !== undefined) {
                attack["rateOfFire"] = rof;
            }
        }
        system["modes"] = [...modes, mode];
    }
    return out;
}

/** Heading-size difference (points) that sets a sub-heading apart from its siblings. */
const SUBHEADING_STEP = 0.4;

/**
 * The heading size a type's entries are usually set in. A field-less heading
 * set smaller than that sits inside an entry — a component that entry
 * describes — rather than being one of the catalogue's own entries.
 */
export function modalHeadingSizes(typed: readonly { entry: Entry; type: string }[]): Map<string, number> {
    const counts = new Map<string, Map<number, number>>();
    for (const { entry, type } of typed) {
        const sizes = counts.get(type) ?? new Map<number, number>();
        sizes.set(entry.heading.size, (sizes.get(entry.heading.size) ?? 0) + 1);
        counts.set(type, sizes);
    }
    const modal = new Map<string, number>();
    for (const [type, sizes] of counts) {
        const [size] = [...sizes.entries()].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0] ?? [0];
        modal.set(type, size);
    }
    return modal;
}

/**
 * A one-word sub-heading directly under an item entry of the same type names a
 * kind of that item ("SPIKED" under "LANTERN" → "SPIKED LANTERN"). Longer
 * sub-headings name parts of their parent, not items of their own.
 */
export function kindEntry(entry: Entry, parentType: string | undefined, type: string): Entry | null {
    const parent = entry.sections.at(-1);
    const word = entry.heading.text.trim();
    // A hyphenated compound ("LAMP-MANTLE") is a name of its own, not a qualifier.
    if (parent === undefined || parentType !== type || !/^\p{L}+$/u.test(word)) {
        return null;
    }
    return { ...entry, heading: { ...entry.heading, text: `${word} ${parent.trim()}` } };
}

/**
 * Whether a field-less entry set smaller than its type's usual heading
 * (`modalSize`) is a part of the entry of that type it sits under rather
 * than an item of its own (or, under no entry of its type, furniture, unless
 * it is set like its own section's run of such entries). A
 * list's run-in entry is set as the list sets it, never a part; nor is one
 * set in the style its parent's own siblings are set in — a parent printed
 * larger than its siblings only seems to hold the siblings after it.
 */
export function isComponent(
    entry: Entry,
    entries: readonly Entry[],
    type: string,
    headingTypes: ReadonlyMap<string, string>,
    modalSize: number,
): boolean {
    if (
        entry.listedAs !== undefined ||
        entry.fields.length > 0 ||
        entry.heading.size >= modalSize - SUBHEADING_STEP
    ) {
        return false;
    }
    const parent = enclosingEntry(entries, entry);
    if (parent === null || headingTypes.get(parent.heading.text) !== type) {
        return !inSectionStyle(entry, entries, type, headingTypes);
    }
    const sameSections = (e: Entry): boolean =>
        e.sections.length === parent.sections.length && e.sections.every((s, i) => s === parent.sections[i]);
    return !entries
        .slice(0, entries.indexOf(parent))
        .some((e) => sameSections(e) && e.heading.style === entry.heading.style);
}

/**
 * Whether an entry is set in the heading style its type's entries are usually
 * set in within its own section (the entries under the same sections, nested
 * ones included): a catalogue printed smaller than the type's entries elsewhere
 * in the document ("Conditions" in a chapter whose larger ones are vehicle
 * damage) is still that section's run of entries, not furniture. The style must
 * be shared by a few of them and by more than any other style there, and each
 * must describe itself in running text (an index's lines, set alike, hold page
 * numbers).
 */
function inSectionStyle(
    entry: Entry,
    entries: readonly Entry[],
    type: string,
    headingTypes: ReadonlyMap<string, string>,
): boolean {
    const described = (e: Entry): boolean => {
        const words = e.body.match(/\p{L}{2,}/gu)?.length ?? 0;
        const numbers = e.body.match(/\p{N}+/gu)?.length ?? 0;
        return words >= DESCRIBED_WORDS && numbers * PAGE_NUMBER_SHARE <= words;
    };
    if (!described(entry)) {
        return false;
    }
    const scope = entry.sections;
    const counts = new Map<string, number>();
    for (const e of entries) {
        if (
            e.sections.length >= scope.length &&
            scope.every((s, i) => e.sections[i] === s) &&
            headingTypes.get(e.heading.text) === type &&
            described(e)
        ) {
            counts.set(e.heading.style, (counts.get(e.heading.style) ?? 0) + 1);
        }
    }
    const own = counts.get(entry.heading.style) ?? 0;
    return (
        own >= MIN_TYPED_SIBLINGS &&
        [...counts].every(([style, n]) => style === entry.heading.style || n < own)
    );
}

/** The words of running text from which an entry's body describes it. */
const DESCRIBED_WORDS = 8;
/** Running text holds at most one number to this many words; an index's lines hold a page number to every few. */
const PAGE_NUMBER_SHARE = 4;

/** An entry's printed text — its `Label: value` lines, then its body — one line per field. */
function entryText(entry: Entry): string {
    return [...entry.fields.map(([label, value]) => `${label}: ${value}`), entry.body].join("\n");
}

/** A heading or label naming a craft's weapons. */
const WEAPONS_LABEL = /^weapons?$/iu;
/** Pages after a vehicle's heading its parts may be printed on. */
const PART_PAGE_REACH = 1;
/** The label a craft's weapons are kept under among its rules. */
const WEAPONS_RULE = "Weapons";
/** A weapon profile's qualities line. */
const QUALITIES_LABEL = /^special$/iu;

const headsWeapons = (part: Entry): boolean => WEAPONS_LABEL.test(part.heading.text.trim());

/** An entry's heading and body lines, small capitals rejoined. */
const profileLines = (entry: Entry): string[] =>
    [entry.heading.text, ...entry.body.split(/\n+/u)].map(rejoinSmallCaps);

/** An entry headed by a weapon's name line ("NAME  CLASS HEAVY"), its profile beneath. */
function isWeaponProfile(entry: Entry): boolean {
    return (
        isWeaponNameLine(rejoinSmallCaps(entry.heading.text)) && panelWeapons(profileLines(entry)).length > 0
    );
}

/** A boxed weapon profile printed in a craft's own text, under no weapons heading: its lines from the first name line on. */
export function ownProfileText(entry: Entry): string | null {
    const lines = entry.body.split(/\n+/u);
    const first = lines.findIndex((line) => isWeaponNameLine(rejoinSmallCaps(line)));
    return first < 0 ? null : lines.slice(first).join("\n");
}

/**
 * A boxed weapon profile entry as panel lines: each weapon's name line and
 * profile lines, then its qualities. The entry's qualities fields are dealt
 * out in order, one before each later weapon's name line, the rest at the end.
 */
export function weaponProfileText(entry: Entry): string {
    const specials = entry.fields.filter(([label]) => QUALITIES_LABEL.test(label.trim()));
    const lines: string[] = [];
    let named = 0;
    for (const line of profileLines(entry)) {
        if (isWeaponNameLine(line)) {
            const special = named > 0 ? specials.shift() : undefined;
            if (special !== undefined) {
                lines.push(`${special[0]}: ${special[1]}`);
            }
            named += 1;
        }
        lines.push(line);
    }
    return [...lines, ...specials.map(([label, value]) => `${label}: ${value}`)].join("\n");
}

/**
 * A craft's weapons heading as rules: its text under the heading's label, the
 * `Special` lines of the boxed profiles it prints dealt to them in order (as
 * `weaponProfileText` does), and its other fields as the craft's own rules.
 */
export function weaponsPartRules(part: Entry): [string, string][] {
    const special = ([label]: readonly [string, string]): boolean => QUALITIES_LABEL.test(label.trim());
    const text = part.fields.some(special)
        ? weaponProfileText({ ...part, heading: { ...part.heading, text: "" } }).trim()
        : part.body.trim();
    return [[part.heading.text.trim(), text], ...part.fields.filter((f) => !special(f))];
}

/** An entry whose text holds a statblock's row of characteristic labels. */
function printsLabelRow(entry: Entry): boolean {
    return entry.body.split(/\n+/u).some(isLabelRow);
}

/**
 * The entries printed as parts of the entry at `index`: those after it, all in
 * one heading style other than its own, within a page, past any box set in its
 * column between them — up to the next heading
 * in its style, the next profile, an entry typed as an item by its own fields,
 * or a heading in another style.
 */
export function vehicleParts(entries: readonly Entry[], index: number, claimed: ReadonlySet<Entry>): Entry[] {
    const head = entries[index];
    if (head === undefined) {
        return [];
    }
    const parts: Entry[] = [];
    for (const entry of entries.slice(index + 1)) {
        // A box set in its column is an aside read between the craft's parts, none of them.
        if (entry.box === true) {
            continue;
        }
        // The craft's characteristic panel, under a heading of its own, sets
        // no style for the parts after it (its weapons, its rules).
        const style = parts.find((p) => !printsLabelRow(p))?.heading.style;
        // A weapon's boxed profile under the craft's weapons heading carries
        // its list on, whatever its heading's style.
        if (
            parts.some(headsWeapons) &&
            !claimed.has(entry) &&
            entry.heading.pageIndex - head.heading.pageIndex <= PART_PAGE_REACH &&
            isWeaponProfile(entry)
        ) {
            parts.push(entry);
            continue;
        }
        // Its weapons heading may be set like its own name; no craft is named "Weapons".
        const ownWeapons = parts.length === 0 && headsWeapons(entry);
        if (
            claimed.has(entry) ||
            (entry.heading.style === head.heading.style && !ownWeapons) ||
            (style !== undefined && entry.heading.style !== style) ||
            entry.heading.pageIndex - head.heading.pageIndex > PART_PAGE_REACH ||
            entryType(entry) !== null ||
            isVehicleProfile(panelPairs(entryText(entry)))
        ) {
            break;
        }
        parts.push(entry);
    }
    return parts;
}

/**
 * An entry carrying a vehicle profile is a land craft: its profile panel gives
 * the stat block, its prose the description, its other labelled rules the
 * special rules. `parts` are entries printed under it with headings of their
 * own (its weapons, its special rules): their labelled lines add the profile
 * fields its panel lacks, and their text joins its weapons and rules. Returns
 * false when the entry is no vehicle.
 */
function addVehicle(out: EntityCollector, entry: Entry, parts: readonly Entry[]): boolean {
    const pairs = panelPairs(entryText(entry));
    if (!isVehicleProfile(pairs)) {
        return false;
    }
    // A boxed weapon profile under the weapons heading is part of the craft's weapons.
    const profiles = new Set(parts.filter((p) => !headsWeapons(p) && isWeaponProfile(p)));
    for (const part of parts.filter((p) => !headsWeapons(p) && !profiles.has(p))) {
        for (const [label, value] of panelPairs(entryText(part))) {
            if (!pairs.has(label)) {
                pairs.set(label, value);
            }
        }
    }
    // A threat tier printed beside the name ("(Elite)") is the statblock's, not the craft's name.
    const name = splitTier(cleanName(entry.heading.text)).name;
    // A profile under a prose fragment (an errata line quoting a rule) names no vehicle.
    if (!startsLikeName(name) || readsAsProse(name) || endsMidSentence(name)) {
        return false;
    }
    const { kind, system, unparsed } = parseVehicle(pairs);
    const prose = entry.body
        .split(PARAGRAPH_SPLIT)
        .filter((p) => /\p{Ll}/u.test(p) && panelPairs(p).size === 0)
        .join("\n\n");
    const isProse = (text: string): boolean => /\p{Ll}/u.test(text);
    const rules: [string, string][] = [
        ...entry.fields,
        ...parts.flatMap((part): [string, string][] => {
            if (headsWeapons(part)) {
                return weaponsPartRules(part);
            }
            if (profiles.has(part)) {
                return [
                    [WEAPONS_RULE, weaponProfileText(part)],
                    ...part.fields.filter(([label]) => !QUALITIES_LABEL.test(label.trim())),
                ];
            }
            return [
                ...part.fields,
                // A rule broken across columns runs on in the part's body.
                ...part.body
                    .split(PARAGRAPH_SPLIT)
                    .filter(isProse)
                    .map((p): [string, string] => [part.heading.text.trim(), p.trim()]),
            ];
        }),
    ].filter(([label]) => isProse(label) || WEAPONS_LABEL.test(label));
    const isWeapons = ([label]: [string, string]): boolean => WEAPONS_LABEL.test(label);
    const own = ownProfileText(entry);
    if (own !== null) {
        rules.push([WEAPONS_RULE, own]);
    }
    if (rules.filter(isWeapons).every(([, value]) => value.trim().length === 0)) {
        const listed = listedWeapons([entry, ...parts]);
        if (listed !== null) {
            rules.push([WEAPONS_RULE, listed]);
        }
    }
    const carried = mountedWeapons(
        out,
        name,
        rules
            .filter(isWeapons)
            .map(([, value]) => value)
            .join("\n"),
        entry.heading.pageIndex,
    );
    const vehicle = buildVehicle({
        actorType: out.target.actorTypes[kind],
        name,
        line: out.line,
        book: out.sourceBook,
        page: out.page(entry.heading.pageIndex),
        description: toHtml(prose),
        system,
        weapons: rules
            .filter(isWeapons)
            .map(([, value]) => toHtml(value))
            .join(""),
        specialRules: rules
            .filter((r) => !isWeapons(r))
            .map(([label, value]) => toHtml(`${label}: ${value}`))
            .join(""),
    });
    vehicle["items"] = carried;
    out.add("Actor", CRAFT_SEGMENT[kind], vehicle, entry.heading.pageIndex, VEHICLE_BLOCK, unparsed);
    return true;
}

/**
 * A weapons label with nothing beside it heads the paragraphs set below it:
 * those of its entry's body that print weapon profiles are the craft's
 * weapons. Null when no entry has such a label over such paragraphs.
 */
export function listedWeapons(entries: readonly Entry[]): string | null {
    const listed = entries
        .filter((e) =>
            e.fields.some(([label, value]) => WEAPONS_LABEL.test(label) && value.trim().length === 0),
        )
        .flatMap((e) => e.body.split(PARAGRAPH_SPLIT).filter((p) => inlineWeapons(p, true).length > 0));
    return listed.length > 0 ? listed.join("\n") : null;
}

/** A weapon profile's figures that tell one printing of a weapon from another. */
function profileKey(system: JsonObject): string {
    const damage = system["damage"];
    const attack = system["attack"];
    return JSON.stringify([
        isJsonObject(damage) ? [damage["formula"], damage["bonus"], damage["penetration"]] : null,
        isJsonObject(attack) && isJsonObject(attack["range"]) ? attack["range"]["value"] : null,
    ]);
}

/**
 * The weapons a craft's weapon list prints with their profiles, as bare items
 * for the craft to carry. A weapon no other reading gives becomes an item of
 * its own under its printed name; one the catalogue gives with the same
 * profile is that item; one it gives with another profile (the mounted
 * version) becomes an item qualified by the craft printing it, "Heavy Gun
 * (Crawler)" — once per profile, so crafts sharing a mount share the item.
 */
function mountedWeapons(out: EntityCollector, craft: string, text: string, pageIndex: number): JsonObject[] {
    const items: JsonObject[] = [];
    // Profiles printed inline, or boxed as a name line and `LABEL value` lines.
    const printed = [...inlineWeapons(text, true), ...panelWeapons(text.split(/\n+/u).map(rejoinSmallCaps))];
    for (const found of printed) {
        // A name line may close a sentence introducing it ("One hull-mounted
        // gun with a forward arc: Spark Gun"); small capitals may lose case.
        const weapon = { ...found, name: titleCase(found.name.replace(/^.*:\s*/su, "").trim()) };
        if (!startsLikeName(weapon.name)) {
            continue;
        }
        const mapped = mapRow("weapon", weapon.cells);
        const key = profileKey(mapped.system);
        const same = (e: Entity): boolean =>
            e.fields["type"] === "weapon" &&
            isJsonObject(e.fields["system"]) &&
            profileKey(e.fields["system"]) === key;
        const named = out.entities.filter(
            (e) =>
                e.fields["type"] === "weapon" &&
                nameKey(String(e.fields["name"]).replace(QUALIFIER, "")) === nameKey(weapon.name),
        );
        const existing = named.find(same);
        const name =
            existing !== undefined
                ? String(existing.fields["name"])
                : named.length === 0
                  ? weapon.name
                  : `${weapon.name} (${craft})`;
        if (existing === undefined) {
            out.add(
                "Item",
                itemSegment("weapon"),
                buildItem({
                    type: "weapon",
                    name,
                    line: out.line,
                    book: out.sourceBook,
                    page: out.page(pageIndex),
                    description: "",
                    system: mapped.system,
                    variantized: mapped.variantized,
                }),
                pageIndex,
                `${MOUNTED_READING}weapon`,
            );
        }
        // The craft's own copy carries how many it mounts, and how.
        const installed: JsonObject = {
            ...("quantity" in found && found.quantity !== undefined ? { quantity: found.quantity } : {}),
            ...("mounting" in found && found.mounting !== undefined ? { mounting: found.mounting } : {}),
            ...("facing" in found && found.facing !== undefined ? { facing: found.facing } : {}),
        };
        if (!items.some((i) => i["name"] === name)) {
            items.push({ name, type: "weapon", system: installed });
        }
    }
    return items;
}

/** A plural noun in the singular ("Torpedoes" → "Torpedo", "Batteries" → "Battery"). */
export function singularWord(word: string): string {
    return word
        .replace(/ies$/iu, "y")
        .replace(/(?<=o)es$/iu, "")
        .replace(/(?<=[^s])s$/iu, "");
}

/** The reading that gives a weapon from a craft's weapon list. */
const MOUNTED_READING = "mounted:";

/**
 * An entry carrying a ship profile is a voidcraft: its profile gives the stat
 * block, its prose and its other labelled rules the description. `hullHint`
 * is the hull type a heading above it names. Returns false when the entry is
 * no ship.
 */
function addShip(
    out: EntityCollector,
    entry: Entry,
    pairs: ReadonlyMap<string, string>,
    rules: readonly (readonly [string, string])[],
    hullHint: string | null,
): boolean {
    if (!isShipProfile(pairs)) {
        return false;
    }
    const name = cleanName(entry.heading.text);
    if (!startsLikeName(name) || readsAsProse(name) || endsMidSentence(name)) {
        return false;
    }
    const { system, unparsed } = parseShip(pairs, hullHint);
    out.add(
        "Actor",
        CRAFT_SEGMENT.voidcraft,
        buildActor({
            actorType: out.target.actorTypes.voidcraft,
            name,
            line: out.line,
            book: out.sourceBook,
            page: out.page(entry.heading.pageIndex),
            description: toHtml(
                [entry.body, ...rules.map(([label, value]) => `${label}: ${value}`)].join("\n\n"),
            ),
            system,
        }),
        entry.heading.pageIndex,
        "entry:voidcraft",
        unparsed,
    );
    return true;
}

/**
 * Ship entries, each added as a voidcraft. A section heading naming a hull
 * type ("Cruiser Hulls") gives the hull type of the ships in it; a smaller
 * heading naming one ("Frigates") gives it to the ships after it, until
 * another does or a larger heading that is no ship opens a new section.
 *
 * A ship's header printed with no profile waits for one: the next entry
 * printing a profile but no header, within a page, is its profile — sidebars
 * and boxed text set between the two in reading order head it otherwise.
 */
const PROFILE_PAGE_REACH = 1;
function addShips(out: EntityCollector, entries: readonly Entry[]): Set<Entry> {
    const ships = new Set<Entry>();
    const pairs = entries.map((e) => shipPairs(e.fields, e.body));
    const rules = (e: Entry): [string, string][] => e.fields.filter(([label]) => !isShipLabel(label));
    let hull: { type: string; size: number } | null = null;
    let waiting: { entry: Entry; pairs: Map<string, string>; hint: string | null } | null = null;
    entries.forEach((entry, i) => {
        const named = headingHullType(entry.heading.text);
        if (named !== null) {
            hull = { type: named, size: entry.heading.size };
            return;
        }
        // The nearest enclosing section naming a hull type gives it outright.
        const section = entry.sections.map(headingHullType).findLast((t) => t !== null) ?? null;
        const hint = section ?? hull?.type ?? null;
        const own = pairs[i] ?? new Map<string, string>();
        // The rest of a profile may follow under the next heading (its own,
        // or the right-hand column of the header's table set after it).
        if (
            waiting !== null &&
            own.size > 0 &&
            isShipProfile(new Map([...waiting.pairs, ...own])) &&
            !hasShipHeader(own) &&
            entry.heading.pageIndex - waiting.entry.heading.pageIndex <= PROFILE_PAGE_REACH
        ) {
            const profile = new Map([...own, ...waiting.pairs]);
            const printedRules = [...rules(waiting.entry), ...rules(entry)];
            if (addShip(out, waiting.entry, profile, printedRules, waiting.hint)) {
                ships.add(waiting.entry).add(entry);
                waiting = null;
                return;
            }
        }
        if (hasShipHeader(own) && !isShipProfile(own)) {
            waiting = { entry, pairs: own, hint };
            return;
        }
        if (addShip(out, entry, own, rules(entry), hint)) {
            ships.add(entry);
            waiting = null;
        } else if (hull !== null && entry.heading.size > hull.size) {
            hull = null;
        }
    });
    return ships;
}

/** Blank lines between paragraphs of an entry body. */
const PARAGRAPH_SPLIT = /\n{2,}/u;

/** Fewest siblings typed by their own fields that establish a run of catalogue entries. */
const MIN_TYPED_SIBLINGS = 3;
/** Share of those siblings that must agree on one kind. */
const SIBLING_AGREEMENT = 2 / 3;

/**
 * Entries under one section in one heading style are one run of catalogue
 * entries. When most of them are typed by their own fields, a sibling printed
 * with nothing to identify it (a talent with no prerequisites) is of that
 * kind too — unless it is not a catalogue entry at all: it stands before the
 * first typed entry (the section's preamble), heads entries
 * of its own (a section among the entries), carries fields none of the typed
 * siblings use, is set as a question or boxed in its column (a sidebar), or names a row
 * tables list only as kinds of another order — physical items beside a run
 * of rules, or rules beside a run of items (the prose of a table printed
 * after the run, its section unclosed). A table listing an item by a broader
 * kind (gear beside a run of ammunition) leaves it the run's. `tabled` gives
 * the kinds tables list a name as.
 */
export function siblingKinds(
    entries: readonly Entry[],
    typeOf: (entry: Entry) => ItemType | null,
    tabled: (name: string) => ReadonlySet<string> = () => new Set(),
): Map<Entry, ItemType> {
    const heads = new Set(
        entries.flatMap((entry, i) => {
            const next = entries[i + 1];
            const depth = entry.sections.length;
            return next !== undefined &&
                next.sections[depth] === entry.heading.text &&
                entry.sections.every((s, j) => next.sections[j] === s)
                ? [entry]
                : [];
        }),
    );
    const labelsOf = (entry: Entry): string[] => entry.fields.map(([label]) => label.toLowerCase());
    const groups = new Map<string, Entry[]>();
    for (const entry of entries) {
        const key = `${entry.sections.join("\u0000")}\u0001${entry.heading.style}`;
        groups.set(key, [...(groups.get(key) ?? []), entry]);
    }
    const out = new Map<Entry, ItemType>();
    for (const members of groups.values()) {
        const kinds = members.map(typeOf);
        const typed = kinds.filter((k): k is ItemType => k !== null);
        const counts = new Map<ItemType, number>();
        for (const k of typed) {
            counts.set(k, (counts.get(k) ?? 0) + 1);
        }
        const [kind, count] = [...counts].sort((a, b) => b[1] - a[1])[0] ?? [null, 0];
        const agreed =
            kind !== null && typed.length >= MIN_TYPED_SIBLINGS && count >= SIBLING_AGREEMENT * typed.length;
        const siblingLabels = new Set(members.filter((_, i) => kinds[i] === kind).flatMap(labelsOf));
        const firstTyped = kinds.findIndex((k) => k === kind);
        const listedOtherwise = (entry: Entry): boolean => {
            const listed = tabled(entry.heading.text);
            return (
                kind !== null &&
                listed.size > 0 &&
                [...listed].every((t) => isPhysicalType(t) !== isPhysicalType(kind))
            );
        };
        const alike = (entry: Entry, i: number): boolean =>
            i > firstTyped &&
            !heads.has(entry) &&
            !/\?\s*$/u.test(entry.heading.text) &&
            entry.box !== true &&
            !listedOtherwise(entry) &&
            (entry.fields.length === 0 || labelsOf(entry).some((label) => siblingLabels.has(label)));
        members.forEach((entry, i) => {
            const own = kinds[i];
            if (own !== null && own !== undefined) {
                out.set(entry, own);
            } else if (agreed && alike(entry, i)) {
                out.set(entry, kind);
            }
        });
    }
    return out;
}

/**
 * A section naming a gear category ("Lamp Drugs") catalogues one unbroken
 * run of entries set alike under it. A heading after the run is broken — by
 * an entry of no type, or one set otherwise — is the text that follows the
 * catalogue under a section the page never closed, not more gear. A heading
 * about the category itself ("Too Many Drugs") is rules: no gear, and no
 * break. Returns `kinds` without such headings.
 */
export function gearRuns(
    entries: readonly Entry[],
    kinds: ReadonlyMap<Entry, ItemType>,
): Map<Entry, ItemType> {
    const out = new Map(kinds);
    const runs = new Map<string, { style: string; broken: boolean }>();
    for (const entry of entries) {
        const key = entry.sections.join("\u0000");
        const run = runs.get(key);
        const kind = kinds.get(entry);
        const gear = kind === "gear";
        if (namesGearCategory(entry.heading.text)) {
            if (gear) {
                out.delete(entry);
            }
            continue;
        }
        if (run === undefined) {
            if (gear) {
                runs.set(key, { style: entry.heading.style, broken: false });
            }
            continue;
        }
        if (run.broken || kind === undefined || (gear && entry.heading.style !== run.style)) {
            run.broken = true;
            if (gear) {
                out.delete(entry);
            }
        }
    }
    return out;
}

/** Fewest entries that establish a catalogue by the headings each repeats. */
const MIN_CATALOGUE_ENTRIES = 3;

/** Lower-case words of a heading, its case and spacing as the text layer left them aside. */
const headingWords = (text: string): string[] =>
    text
        .toLowerCase()
        .split(/[^\p{L}]+/u)
        .filter(Boolean);

/**
 * A section whose name closes on a plural noun ("Profane Objects") and whose
 * every direct entry — three or more, set alike, with no fields and no kind
 * of their own — heads the same heading naming that noun in the singular
 * ("Using the Object") catalogues things of that kind, one to an entry: the
 * book refers to each as "the object". A thing a book catalogues in prose
 * with no stats is gear. Returns `kinds` with those entries added.
 */
export function catalogueGear(
    entries: readonly Entry[],
    kinds: ReadonlyMap<Entry, ItemType>,
): Map<Entry, ItemType> {
    const out = new Map(kinds);
    const pathOf = (entry: Entry): string[] => [...entry.sections, entry.heading.text];
    const within = (inner: readonly string[], outer: readonly string[]): boolean =>
        inner.length > outer.length && outer.every((s, i) => inner[i] === s);
    /** Each entry's own headings: those that follow it nested inside it. */
    const ownHeadings = (i: number): Set<string> => {
        const path = pathOf(entries[i] as Entry);
        const own = new Set<string>();
        for (let j = i + 1; j < entries.length; j += 1) {
            const next = entries[j] as Entry;
            if (!within(pathOf(next), path)) {
                break;
            }
            own.add(headingWords(next.heading.text).join(" "));
        }
        return own;
    };
    const sections = new Map<string, number[]>();
    entries.forEach((entry, i) => {
        const key = entry.sections.join("\u0000");
        sections.set(key, [...(sections.get(key) ?? []), i]);
    });
    for (const members of sections.values()) {
        const [first] = members;
        const head = first === undefined ? undefined : entries[first];
        const noun = head === undefined ? undefined : headingWords(head.sections.at(-1) ?? "").at(-1);
        if (head === undefined || noun === undefined || !/^\p{L}{3,}s$/u.test(noun) || noun.endsWith("ss")) {
            continue;
        }
        const singular = noun.slice(0, -1);
        // Set at one size (a title within may be set in italics), and none
        // naming the kind itself ("Chapter Advances" under "Advances"): such
        // a heading is about the kind, not one of it.
        const plain = members.every((i) => {
            const entry = entries[i] as Entry;
            const words = headingWords(entry.heading.text);
            return (
                !kinds.has(entry) &&
                entry.fields.length === 0 &&
                entry.heading.size === head.heading.size &&
                !words.includes(noun) &&
                !words.includes(singular)
            );
        });
        if (!plain || members.length < MIN_CATALOGUE_ENTRIES) {
            continue;
        }
        const owns = members.map(ownHeadings);
        const shared = [...(owns[0] ?? [])].filter(
            (text) => text.split(" ").includes(singular) && owns.every((own) => own.has(text)),
        );
        if (shared.length === 0) {
            continue;
        }
        for (const i of members) {
            out.set(entries[i] as Entry, "gear");
        }
    }
    return out;
}

function extractEntries(
    entries: readonly Entry[],
    out: EntityCollector,
    descriptions: Map<string, string>,
): number {
    const ships = addShips(out, entries);
    const vehicles = new Set<Entry>();
    entries.forEach((entry, i) => {
        if (ships.has(entry) || vehicles.has(entry)) {
            return;
        }
        const parts = vehicleParts(entries, i, ships);
        if (addVehicle(out, entry, parts)) {
            vehicles.add(entry);
            for (const part of parts) {
                vehicles.add(part);
            }
        }
    });
    const unclaimed = entries.filter((entry) => !vehicles.has(entry) && !ships.has(entry));
    const tabled = new Map<string, Set<string>>();
    for (const e of out.entities) {
        if (e.blockId.startsWith(TABLE_READING) && typeof e.fields["name"] === "string") {
            const key = nameKey(e.fields["name"]);
            tabled.set(key, (tabled.get(key) ?? new Set()).add(String(e.fields["type"])));
        }
    }
    const listedAs = (name: string): ReadonlySet<string> => tabled.get(nameKey(name)) ?? new Set();
    const kinds = catalogueGear(unclaimed, gearRuns(unclaimed, siblingKinds(unclaimed, entryType, listedAs)));
    const typed = entries.flatMap((entry) => {
        const type = kinds.get(entry);
        return type === undefined ? [] : [{ entry, type }];
    });
    const modal = modalHeadingSizes(typed);
    const headingTypes = new Map<string, string>(typed.map(({ entry, type }) => [entry.heading.text, type]));
    const labels = headingLabels(typed.map(({ entry }) => entry.heading.text));
    const honourGroups = honourGroupsOf(entries);
    const actionGroups = actionGroupsOf(entries);
    let count = 0;
    for (const typedEntry of typed) {
        const { type } = typedEntry;
        let { entry } = typedEntry;
        entry = {
            ...entry,
            heading: { ...entry.heading, text: stripHeadingLabel(entry.heading.text, labels) },
        };
        if (isComponent(typedEntry.entry, entries, type, headingTypes, modal.get(type) ?? 0)) {
            const kind = kindEntry(entry, headingTypes.get(entry.sections.at(-1) ?? ""), type);
            if (kind === null) {
                continue;
            }
            entry = kind;
        }
        const item = entryItem(entry, type);
        if (item.name.length === 0) {
            continue;
        }
        // A medal's honour type may be named by a group heading set beside, not above, it.
        const grouped = honourGroups.get(typedEntry.entry);
        if (type === "medal" && item.system["honourType"] === undefined && grouped !== undefined) {
            item.system["honourType"] = grouped;
        }
        // So may an order's action type ("Manoeuvre Actions").
        const action = actionGroups.get(typedEntry.entry);
        if (type === "order" && item.system["actionType"] === undefined && action !== undefined) {
            item.system["actionType"] = action;
        }
        if (item.description.length > 0) {
            descriptions.set(nameKey(item.name), item.description);
        }
        const usedWith = entry.fields.find(([label]) =>
            /^(?:used with|available for)$/iu.test(label.trim()),
        )?.[1];
        if (type === "ammunition" && usedWith !== undefined) {
            out.usedWith.set(nameKey(item.name), usedWith);
        } else if (type === "ammunition" && isSectionShell(entry)) {
            out.ownEntryAmmunition.add(nameKey(item.name));
        }
        // An armour modification's `Used With` names the armour types it fits.
        // Else the section listing it may name the type ("Power Armour Customization").
        const listing = usedWith === undefined ? armourModificationSection(entry.sections) : undefined;
        const listed = listing === undefined ? null : parseArmourType(listing);
        const fits = usedWith !== undefined ? usedWithArmourTypes(usedWith) : listed === null ? [] : [listed];
        if (type === "armourModification" && fits.length > 0 && item.system["restrictions"] === undefined) {
            item.system["restrictions"] = { armourTypes: fits };
        }
        // So does its category: a suit's sub-systems, or its customisations.
        const category =
            type === "armourModification" ? armourModificationCategory(entry.sections) : undefined;
        // A category is rules content held per line, as the schema's variant fields are.
        if (
            category !== undefined &&
            item.system["category"] === undefined &&
            item.variantized["category"] === undefined
        ) {
            item.variantized["category"] = category;
        }
        const fields = buildItem({
            type,
            name: item.name,
            line: out.line,
            book: out.sourceBook,
            page: out.page(entry.heading.pageIndex),
            description: item.description,
            system: item.system,
            variantized: item.variantized,
        });
        // A power's sheet lists its attack's specials as entries of their own.
        if (item.nested.length > 0) {
            fields["flags"] = { [out.target.system]: { nested: item.nested } };
        }
        out.add("Item", itemSegment(type), fields, entry.heading.pageIndex, `${ENTRY_READING}${type}`);
        count += 1;
    }
    return count;
}

/** The schema's medal honour types, each named by its own word. */
const HONOUR_TYPES: readonly (readonly [string, string])[] = [
    ["imperial", "imperial"],
    ["campaign", "campaign"],
    ["regimental", "regimental"],
];
/** The schema's order action types, by the word a group heading names each with. */
const ORDER_ACTION_GROUPS: readonly (readonly [string, string])[] = [
    ["manoeuvre", "maneuver-action"],
    ["maneuver", "maneuver-action"],
    ["extended", "extended-action"],
    ["shooting", "shooting-action"],
];
/** Most words a heading naming a group ("Manoeuvre Actions") runs to. */
const MAX_GROUP_WORDS = 3;

/** The medals' honour groups ("Imperial Honours"). */
export function honourGroupsOf(entries: readonly Entry[]): Map<Entry, string> {
    return choiceGroupsOf(entries, HONOUR_TYPES, /^honours?$/u);
}

/** The orders' action groups ("Manoeuvre Actions"). */
export function actionGroupsOf(entries: readonly Entry[]): Map<Entry, string> {
    return choiceGroupsOf(entries, ORDER_ACTION_GROUPS, /^actions?$/u);
}

/**
 * The schema choice each entry is grouped under by the nearest earlier short
 * heading naming the choice's word and the group noun ("Imperial Honours",
 * "Manoeuvre Actions"), while the entries stay in its section: a group
 * heading set smaller than what it groups is not on their section stack.
 */
function choiceGroupsOf(
    entries: readonly Entry[],
    choices: readonly (readonly [string, string])[],
    noun: RegExp,
): Map<Entry, string> {
    const out = new Map<Entry, string>();
    let current: { honour: string; section: string } | null = null;
    for (const entry of entries) {
        const section = entry.sections.join("\u0000");
        const words = entry.heading.text
            .toLowerCase()
            .split(/[^a-z]+/u)
            .filter((w) => w.length > 0);
        const honour = choices.find(([word]) => words.includes(word))?.[1];
        if (honour !== undefined && words.length <= MAX_GROUP_WORDS && words.some((w) => noun.test(w))) {
            current = { honour, section };
            continue;
        }
        // Within the group's section, or the section it sits in when a layout
        // nested the group heading under the entry before it.
        if (
            current !== null &&
            (section.startsWith(current.section) || current.section.startsWith(section))
        ) {
            out.set(entry, current.honour);
        } else {
            current = null;
        }
    }
    return out;
}

/** Pages from an alternative career a career read from its own heading may stand. */
const ALTERNATIVE_PAGE_REACH = 2;

function addOrigin(out: EntityCollector, origin: OriginPathReading): void {
    out.add(
        "Item",
        origin.step.segment,
        buildOriginPath({
            // A heading saying how to take a path ("Becoming a <Name>") names the path.
            name: cleanName(withoutBecoming(origin.name)),
            step: origin.step,
            line: out.line,
            book: out.sourceBook,
            page: out.page(origin.pageIndex),
            description: toHtml(origin.description),
            grants: withSkillLevelBase(origin.grants, baseSkillLevel(out.line)),
            characteristics: origin.modifiers,
            ...(origin.resources === undefined ? {} : { resources: origin.resources }),
            ...(origin.grantsPsychicPowers === true ? { grantsPsychicPowers: true } : {}),
            ...(origin.effect === undefined ? {} : { effectText: toHtml(origin.effect) }),
            ...(origin.xpCost === undefined ? {} : { xpCost: origin.xpCost }),
            ...(origin.requirements === undefined ? {} : { requirements: origin.requirements }),
        }),
        origin.pageIndex,
        origin.fromTable === true ? `table:origin:${origin.step.key}` : `origin:${origin.step.key}`,
    );
}

/** A rule's closing profile: a class word, a colon, then semicolon-set parts with a penetration. */
const CLOSING_PROFILE =
    /(?:^|[.!]\s+)(?<cls>\p{Lu}\p{Ll}+)\s*:\s*(?<profile>[^.:]*;[^.:]*\bPen\b[^.:]*?)\.?\s*$/u;

/** The reading that names an item from a profile printed inline (see `inline-weapons.ts`). */
const INLINE_READING = "inline:";
/** A parenthesized qualifier closing a name ("Hammer (heavy)"). */
const QUALIFIER = /\s*\([^()]*\)\s*$/u;

/** Name keys of items already read: each name, and each without a closing qualifier. */
export function givenNames(names: readonly string[]): Set<string> {
    return new Set(names.flatMap((name) => [nameKey(name), nameKey(name.replace(QUALIFIER, ""))]));
}

/**
 * Weapons whose profile is printed only inline — in a statblock's weapon
 * list or running text — and that no table or entry gives: each is read from
 * its bracketed profile, cited at the entry printing it. A weapon some other
 * reading gives keeps that reading and its citation — and so does one some
 * other reading gives only as qualified variants ("Hammer (light)",
 * "Hammer (heavy)"): a statblock's "hammer" is one of those, not another.
 */
function extractInlineWeapons(entries: readonly Entry[], out: EntityCollector): number {
    // A trait of a weapon's name (a rule about it) gives no weapon.
    const named = givenNames(
        out.entities
            .filter((e) => e.documentType === "Item" && e.fields["type"] !== "trait")
            .map((e) => String(e.fields["name"])),
    );
    let count = 0;
    /** Rules that close on their weapon's profile: the weapon, not a trait of their own. */
    const closingNames = new Set<string>();
    for (const entry of entries) {
        // A rule naming a weapon may close on its profile unbracketed ("…
        // Heavy: 100m; S/2/—; 2d10+5 R; Pen 8; …"): the profile of the weapon
        // the rule is named for, read as a bracketed one.
        const closing = entry.fields.flatMap((field) => {
            const [label, value] = field;
            const m = CLOSING_PROFILE.exec(value);
            const cls = m?.groups?.["cls"];
            if (m === null || cls === undefined || parseWeaponClass(cls) === null) {
                return [];
            }
            closingNames.add(nameKey(label));
            return [
                {
                    text: `${label.trim()} (${cls}; ${m.groups?.["profile"] ?? ""})`,
                    page: fieldPages.get(field) ?? entry.heading.pageIndex,
                },
            ];
        });
        // Each part read at the page it is printed on: a statblock's weapon
        // list may sit pages past the heading its entry opens under.
        const headingPage = entry.heading.pageIndex;
        const pageOf = (field: readonly [string, string]): number => fieldPages.get(field) ?? headingPage;
        const parts: { text: string; page: number }[] = [
            { text: entry.body, page: headingPage },
            ...entry.fields.map((f) => ({ text: `${f[0]}: ${f[1]}`, page: pageOf(f) })),
            ...closing,
        ];
        for (const { weapon, page } of parts.flatMap((p) =>
            inlineWeapons(p.text).map((w) => ({ weapon: w, page: p.page })),
        )) {
            const key = nameKey(weapon.name);
            if (named.has(key)) {
                continue;
            }
            named.add(key);
            const mapped = mapRow("weapon", weapon.cells);
            out.add(
                "Item",
                itemSegment("weapon"),
                buildItem({
                    type: "weapon",
                    name: weapon.name,
                    line: out.line,
                    book: out.sourceBook,
                    page: out.page(page),
                    description: "",
                    system: mapped.system,
                    variantized: mapped.variantized,
                }),
                page,
                `${INLINE_READING}weapon`,
            );
            count += 1;
        }
    }
    // Such a rule describes its weapon; read as a trait of its own name, it goes.
    for (let i = out.entities.length - 1; i >= 0; i--) {
        const e = out.entities[i];
        if (
            e !== undefined &&
            e.fields["type"] === "trait" &&
            closingNames.has(nameKey(String(e.fields["name"])))
        ) {
            out.entities.splice(i, 1);
        }
    }
    return count;
}

function extractOriginPaths(
    entries: readonly Entry[],
    heads: ReadonlyMap<number, readonly string[]>,
    out: EntityCollector,
    advancement: readonly AdvancementTable[] = [],
    tableOrigins: readonly OriginPathReading[] = [],
    keyed: readonly KeyedTable[] = [],
): void {
    // Origins a table lists by name hold their rules where each is described
    // in full, and in tables printed apart that key values by their names.
    const listed = tableOrigins.map((o) => ({
        ...o,
        grants: { ...o.grants },
        modifiers: { ...o.modifiers },
    }));
    withOwnRules(listed, entries);
    withKeyedTables(listed, keyed);
    for (const o of listed) {
        addOrigin(out, o);
    }
    const structured = [
        ...readOriginPaths(entries, out.target.originSteps, heads),
        ...readFieldedOrigins(entries, out.target.originSteps),
    ];
    // A step the document lays out as rules blocks or a table is read from
    // those; inline grant fields elsewhere in it (a sample, a summary of what
    // an origin lists) are not origins of that step.
    const tabled = new Set(out.entities.map((e) => /^(?:table:)?origin:(.+)$/u.exec(e.blockId)?.[1]));
    const read = new Set([...structured.map((o) => o.step.key), ...tabled]);
    const inline = readInlineOrigins(entries, out.target.originSteps).filter((o) => !read.has(o.step.key));
    // Steps read no other way may print each origin as a heading with its
    // rules as fields.
    const readInline = new Set(inline.map((o) => o.step.key));
    // A step whose origins each head their own rules is laid out that way; the
    // fields of its other headings are not origins.
    const headed = readHeadedOrigins(entries, out.target.originSteps);
    const readHeaded = new Set(headed.map((o) => o.step.key));
    const effects = readEffectOrigins(entries, out.target.originSteps).filter(
        (o) => !read.has(o.step.key) && !readInline.has(o.step.key) && !readHeaded.has(o.step.key),
    );
    const cited = withCitedOrigins(
        asOrigins([...structured, ...inline, ...effects]),
        entries,
        out.target.originSteps,
        (p) => out.page(p),
        tabled,
    );
    // An origin may have a heading of its own, its rules under headings that
    // repeat its name; one read no other way joins the rest.
    // A heading every origin repeats over its grants ("Effects") names none of them.
    const labels = repeatedGrantLabels(entries);
    const labelKey = (name: string): string => name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
    const origins = asOrigins([
        ...cited.filter((o) => !labels.has(labelKey(o.name))),
        ...[
            // A heading naming an origin's open careers ("<Origin> Careers")
            // makes no origin of that step where the name is read as one of another.
            ...headed.filter(
                (h) => !cited.some((c) => sameOrigin(c.name, h.name) && c.step.key !== h.step.key),
            ),
            ...readLabelledOrigins(entries, out.target.originSteps),
            ...labelGranted(entries, out.target.originSteps, cited),
            ...readVariantOrigins(entries, out.target.originSteps),
            ...rankedCareers(entries, advancement, out.target).filter(
                // A name within other careers' names ("Lamp" of "Lamp Warden")
                // names tables they share, not a career of its own.
                (ranked) =>
                    ![...cited, ...headed].some(
                        (o) =>
                            o.step.key === ranked.step.key &&
                            !sameOrigin(o.name, ranked.name) &&
                            wordsWithin(ranked.name, o.name),
                    ),
            ),
        ].filter(
            (o) =>
                !tabled.has(o.step.key) &&
                !cited.some((c) => c.step.key === o.step.key && sameOrigin(c.name, o.name)),
        ),
    ]);
    // An origin's own rules are talents of their own, which the origin grants;
    // rules printed apart from it join it when the document reads it.
    const apart = readOriginAbilities(entries, out.target.originSteps);
    const ruled = [
        ...origins
            .filter((o) => !statblockReading(o))
            .map((o) => ({
                origin: cleanName(o.name),
                pageIndex: o.pageIndex,
                rules: o.rules ?? [],
                owner: o,
            })),
        ...apart.map((group) => ({
            origin: cleanName(group.origin),
            pageIndex: group.pageIndex,
            rules: group.rules,
            owner: origins.find((o) => o.step.key === group.step.key && sameOrigin(o.name, group.origin)),
        })),
    ];
    for (const { origin, pageIndex, rules, owner } of ruled) {
        for (const rule of rules) {
            const name = addOriginRule(out, rule, origin, pageIndex);
            if (owner !== undefined && rule.choice !== undefined) {
                // An option of a choice: the origin offers the talent among the others.
                const choices = Array.isArray(owner.grants["choices"]) ? owner.grants["choices"] : [];
                const label = rule.choice;
                const group = choices.find(
                    (c): c is JsonObject => isJsonObject(c) && c["type"] === "talent" && c["label"] === label,
                );
                const option = { name, label: name, value: name };
                if (group === undefined) {
                    owner.grants["choices"] = [
                        ...choices,
                        { type: "talent", label, count: 1, options: [option] },
                    ];
                } else {
                    group["options"] = [...(Array.isArray(group["options"]) ? group["options"] : []), option];
                }
            } else if (owner !== undefined) {
                const talents = owner.grants["talents"];
                owner.grants["talents"] = [
                    ...(Array.isArray(talents) ? talents : []),
                    { name, specialization: "" },
                ];
            }
        }
    }
    const placed = withoutLabelReadings([
        ...origins.filter((o) => !statblockReading(o)),
        ...readFollowingOrigins(entries, origins, out.target.originSteps),
    ]).filter((o) => !ATTRIBUTION.test(o.name));
    withOwnRules(placed, entries);
    withKeyedTables(placed, keyed);
    withFollowedRules(placed);
    for (const origin of placed) {
        addOrigin(out, origin);
    }
}

/** A line opening on a dash (under a quotation, "– the speaker") credits a speaker; it names no origin. */
const ATTRIBUTION = /^\s*[-\u2010-\u2015]/u;

/** Pages apart a sibling origin another reading confirms may set an origin's step. */
const SIBLING_STEP_PAGES = 3;

/**
 * Origins whose grants follow under a repeated label, read only where no
 * other reading names them. Where another reading names a sibling of theirs
 * (an origin of the same list nearby), its step is theirs.
 */
function labelGranted(
    entries: readonly Entry[],
    steps: readonly OriginStepDef[],
    others: readonly OriginPathReading[],
): OriginPathReading[] {
    const read = readLabelGrantedOrigins(entries, steps);
    const confirmed = read.flatMap((o) => {
        const other = others.find((c) => sameOrigin(c.name, o.name));
        return other === undefined ? [] : [{ pageIndex: o.pageIndex, step: other.step }];
    });
    return read
        .filter((o) => !others.some((c) => sameOrigin(c.name, o.name)))
        .map((o) => {
            const sibling = confirmed
                .filter((c) => Math.abs(c.pageIndex - o.pageIndex) <= SIBLING_STEP_PAGES)
                .sort((a, b) => Math.abs(a.pageIndex - o.pageIndex) - Math.abs(b.pageIndex - o.pageIndex))[0];
            return sibling === undefined ? o : { ...o, step: sibling.step };
        });
}

/** Whether every word of one name is a word of another, in order. */
function wordsWithin(part: string, whole: string): boolean {
    const words = (t: string): string[] =>
        t
            .toLowerCase()
            .split(/[^\p{L}]+/u)
            .filter((w) => w.length > 0);
    const outer = words(whole).join(" ");
    const inner = words(part).join(" ");
    return inner.length > 0 && ` ${outer} `.includes(` ${inner} `);
}

/**
 * Careers that continue a former one move to the target's step for them: a
 * career (no alternative) whose rank tables all start past the first rank is
 * numbered on from the ranks of the career it builds on.
 */
export function moveContinuingCareers(entities: readonly Entity[], target: TargetSchema): void {
    const to = target.continuingCareer;
    if (to === undefined) {
        return;
    }
    for (const e of entities) {
        const system = e.fields["system"];
        const advancement = isJsonObject(system) ? system["careerAdvancement"] : undefined;
        if (
            !isJsonObject(system) ||
            system["step"] !== target.careerStep ||
            !isJsonObject(advancement) ||
            isJsonObject(advancement["alternativeTo"])
        ) {
            continue;
        }
        const ranks = Array.isArray(advancement["ranks"])
            ? advancement["ranks"].map((r) => (isJsonObject(r) ? r["rank"] : undefined))
            : [];
        if (ranks.length > 0 && ranks.every((r) => typeof r === "number" && r > 1)) {
            system["step"] = to.step;
            system["stepIndex"] = to.index;
        }
    }
}

/** Careers their rank tables name, for a target whose careers carry rank tables. */
function rankedCareers(
    entries: readonly Entry[],
    advancement: readonly AdvancementTable[],
    target: TargetSchema,
): OriginPathReading[] {
    const step = target.originSteps.find((s) => s.key === target.careerStep);
    return step === undefined
        ? []
        : readRankedCareers(
              entries,
              advancement.filter((t) => t.kind === "advances"),
              step,
          );
}

/** The talent category the system files an origin's own rules under. */
const ORIGIN_TALENT_CATEGORY = "origin";

/**
 * An origin's own named rule as a talent, named by the rule qualified with
 * its origin ("<Rule> (<Origin>)"): the same rule name recurs across
 * origins. Returns the talent's name.
 */
function addOriginRule(out: EntityCollector, rule: OriginRule, origin: string, pageIndex: number): string {
    const html = toHtml(rule.description);
    const name = `${cleanName(rule.name)} (${origin})`;
    out.add(
        "Item",
        itemSegment("talent"),
        buildItem({
            type: "talent",
            name,
            line: out.line,
            book: out.sourceBook,
            page: out.page(pageIndex),
            description: html,
            system: { category: ORIGIN_TALENT_CATEGORY, benefit: html },
            variantized: {},
        }),
        pageIndex,
        `${ORIGIN_RULE_READING}talent`,
    );
    return name;
}

/** The reading that gives an origin's own rule as a talent. */
const ORIGIN_RULE_READING = "origin-rule:";

/** A table row's cell texts in column order ("" for an empty cell). */
/** Share of a table's rows whose name cell opens with a number band for it to list results. */
const BANDED_SHARE = 2 / 3;
/** A cell opening with a number or band ("01–30", "1-2 Degrees …", "5+ …"): a result key. */
const BAND_LEAD = /^\d+(?:\s*[-–]\s*\d+)?\+?(?!\d)(?:\s|$)/u;

/** A cell closing on a signed test modifier ("Hard –20"): a difficulty key. */
const MODIFIER_CLOSE = /\s[+\-–−]\d+$/u;

/**
 * A table whose name column mostly opens with number bands keys results by a
 * roll or a margin ("1-2 Degrees of Success"), and one whose names close on a
 * test modifier keys them by difficulty; its rows are outcomes, not catalogue
 * items.
 */
/** Most filled cells a section row the detector did not mark may spread over. */
const SECTION_ROW_MAX_CELLS = 2;
/** Fewest columns a table must have for a row filling so few to be a section row, not a record. */
const SECTION_ROW_MIN_COLUMNS = 4;

/**
 * A row of a many-column table that fills one or two cells with words and no
 * figures is a section row ("Las Weapons", or "Solid Projectile | Weapons"
 * when its words straddle a column), not a record.
 */
export function isUnmarkedSectionRow(row: TableRow, columns: number): boolean {
    const filled = row.cells.map((c) => c.text.trim()).filter((t) => t !== "");
    return (
        columns >= SECTION_ROW_MIN_COLUMNS &&
        filled.length > 0 &&
        filled.length <= SECTION_ROW_MAX_CELLS &&
        filled.every((t) => /^[\p{L}][\p{L}\s/&,'’-]*$/u.test(t))
    );
}

export function keyedByBands(table: DetectedTable, nameCol: number): boolean {
    const names = table.rows
        .filter((r) => !r.isHeaderRow && !r.isSectionHeader)
        .map((r) => r.cells.find((c) => c.colIndex === nameCol)?.text.trim() ?? "")
        .filter((t) => t.length > 0);
    const keyed = names.filter((t) => BAND_LEAD.test(t) || MODIFIER_CLOSE.test(t));
    return names.length > 0 && keyed.length >= BANDED_SHARE * names.length;
}

/** Pack segment roll tables are emitted into. */
const ROLL_TABLE_SEGMENT = "rolltables";

/** Emit a captioned table whose rows are die results as a RollTable. */
/** Add a captioned roll table as a RollTable; whether one was made. */
function addRollTable(table: DetectedTable, out: EntityCollector): boolean {
    // A table whose caption gives it no name is no document: a RollTable is named.
    const name = cleanName(table.tableTitle ?? "");
    if (name.length === 0) {
        return false;
    }
    const rows = table.rows
        .filter((r) => !r.isHeaderRow && !r.isSectionHeader)
        .map((r) => rowTexts(r, table.headers.length));
    const roll = rollResults(rows);
    if (roll === null) {
        return false;
    }
    out.add(
        "RollTable",
        ROLL_TABLE_SEGMENT,
        buildRollTable({
            name,
            line: out.line,
            book: out.sourceBook,
            page: out.page(table.pageIndex),
            die: roll.die,
            results: roll.results,
        }),
        table.pageIndex,
        "table:roll",
    );
    return true;
}

function rowTexts(row: TableRow, columns: number): string[] {
    return Array.from({ length: columns }, (_, col) => row.cells.find((c) => c.colIndex === col)?.text ?? "");
}

/** How many pages before its statblock a creature's own heading and prose may begin. */
const STATBLOCK_PROSE_REACH = 1;
/**
 * How far back a heading reading the statblock's whole name, letter for
 * letter, may still introduce it: a sidebar page may stand between them.
 */
const STATBLOCK_EXACT_REACH = 2;
/**
 * Share of grid banners ending in one word for it to be their label. Banners
 * carry real names, which may share a last word by chance, so nearly all must.
 */
const GRID_BANNER_WORD_SHARE = 0.8;

/**
 * The prose entry introducing a statblock: the nearest heading of the same
 * name on the statblock's page or just before it (two pages for the very
 * same name). A same-named statblock with
 * no such heading (an illustration elsewhere in the book) gets none.
 */
export function introducingEntry(entries: readonly Entry[], name: string, pageIndex: number): Entry | null {
    const key = nameKey(name);
    const singular = singularWordsKey(name);
    let best: Entry | null = null;
    let near: Entry | null = null;
    for (const e of entries) {
        const p = e.heading.pageIndex;
        if (p > pageIndex || p < pageIndex - STATBLOCK_EXACT_REACH) {
            continue;
        }
        if (nameKey(e.heading.text) === key) {
            best = e;
        } else if (p >= pageIndex - STATBLOCK_PROSE_REACH && singularWordsKey(e.heading.text) === singular) {
            near = e;
        }
    }
    // A heading may set a word of the name in the plural ("Wardens Lamp Keeper").
    return best ?? near;
}

/** The entry an entry sits under: the nearest earlier one headed by its innermost section, within reach. */
export function enclosingEntry(entries: readonly Entry[], entry: Entry): Entry | null {
    const parent = entry.sections.at(-1);
    const at = entries.indexOf(entry);
    if (parent === undefined || at < 0) {
        return null;
    }
    return (
        entries
            .slice(0, at)
            .findLast(
                (e) =>
                    e.heading.text === parent &&
                    e.heading.pageIndex >= entry.heading.pageIndex - STATBLOCK_PROSE_REACH,
            ) ?? null
    );
}

/** A panel's characteristic values opening a paragraph: figures, bracketed figures, dashes. */
const PANEL_VALUES = /^(?:\(?\d+\)?|[-–—]+)(?:\s+(?:\(?\d+\)?|[-–—]+))*\s*/u;

/**
 * A statblock's description: its introduction's prose. An introduction whose
 * text opens on the characteristics' label row is the statblock's own
 * heading, its panel read as its text: the label row and the values after it
 * are no description, and whatever follows them stays, after the prose of
 * the entry it sits under when that entry's heading names the creature
 * ("Wick Hounds (Elite)" over "Wick Hound").
 */
export function introProse(entries: readonly Entry[], intro: Entry | null): string {
    if (intro === null) {
        return "";
    }
    if (intro.body.trim() === "") {
        return toHtml(bannerProse(entries, intro));
    }
    const paragraphs = intro.body.split(/\n\s*\n/u).filter((p) => p.trim() !== "");
    if (!isLabelRow((paragraphs[0] ?? "").trim())) {
        return toHtml(intro.body);
    }
    const rest = withoutFolios([
        (paragraphs[1] ?? "").trim().replace(PANEL_VALUES, ""),
        ...paragraphs.slice(2),
    ]);
    const above = enclosingEntry(entries, intro);
    const names =
        above !== null &&
        singularWordsKey(above.heading.text.replace(TRAILING_QUALIFIER, "")) ===
            singularWordsKey(intro.heading.text.replace(TRAILING_QUALIFIER, ""));
    const leading = names ? null : leadingEntry(entries, intro);
    const prose = withoutFolios([above !== null && names ? above.body : (leading?.body ?? "")]);
    return toHtml([prose, rest].filter((p) => p.trim() !== "").join("\n\n"));
}

/**
 * The prose under a banner: a heading with no text of its own, set larger
 * than any other on its page (a name over its epithet, panel and history).
 * Its prose is that of the headings after it, on its page or the next, up to
 * one set as large; a heading carrying labelled fields is a panel or a power,
 * not prose. A smaller heading with no text (a companion's name beside it)
 * takes none: what follows is its page's banner's.
 */
export function bannerProse(entries: readonly Entry[], banner: Entry): string {
    const page = banner.heading.pageIndex;
    if (entries.some((e) => e.heading.pageIndex === page && e.heading.size > banner.heading.size)) {
        return "";
    }
    const prose: string[] = [];
    for (const e of entries.slice(entries.indexOf(banner) + 1)) {
        if (e.heading.pageIndex > page + STATBLOCK_PROSE_REACH || e.heading.size >= banner.heading.size) {
            break;
        }
        if (e.fields.length === 0) {
            prose.push(proseBeforePanel(e.body));
        }
    }
    return withoutFolios(prose);
}

/**
 * Paragraphs of text: a paragraph of one figure (a page number), one with no
 * word of two letters (a panel's bullet or rule marks, "•", "I") and empty
 * ones dropped.
 */
function withoutFolios(texts: readonly string[]): string {
    return texts
        .flatMap((t) => t.split(/\n\s*\n/u))
        .filter((p) => p.trim() !== "" && !/^\d+$/u.test(p.trim()) && /\p{L}{2}/u.test(p))
        .join("\n\n");
}

/**
 * A statblock's own heading set with its tier ("Wick Hound (Elite)") on its
 * page, its text opening on the panel's label row: the panel, with nothing
 * else introducing it, whose prose is the heading read before it.
 */
export function tieredPanelEntry(entries: readonly Entry[], name: string, pageIndex: number): Entry | null {
    const key = nameKey(name);
    return (
        entries.findLast((e) => {
            const { name: bare, tier } = splitTier(e.heading.text);
            const first = e.body.split(/\n\s*\n/u).find((p) => p.trim() !== "") ?? "";
            return (
                e.heading.pageIndex === pageIndex &&
                tier !== null &&
                nameKey(bare) === key &&
                isLabelRow(first.trim())
            );
        }) ?? null
    );
}

/**
 * The description of a panel nothing else introduces: the prose of the
 * heading read before it, and none of the panel's own text, whose lines after
 * the values are the statblock's notes and rules set beside it.
 */
export function leadingProse(entries: readonly Entry[], panel: Entry | null): string {
    return panel === null ? "" : toHtml(withoutFolios([leadingEntry(entries, panel)?.body ?? ""]));
}

/** Words joining a name's words that name nothing themselves ("Soldiers of the Reed"). */
const JOINING_WORDS = new Set(["the", "of", "a", "an", "and"]);

/**
 * The prose entry read directly before a statblock's own panel heading, on its
 * page or just before it, whose heading names the creature, or, where no
 * heading before it names it, carries its name's last word or whose prose
 * speaks of it by name: every word of one
 * heading is a word of the other ("WICK HOUND" over "Wick Hound", "WICKS OF THE
 * LAMP" over "Lamp Wick", "HOUND" over "Mire Hound"), or every word of the
 * name a heading sets before an epithet is one of the statblock's ("WICK,
 * KEEPER OF THE LAMP" over "Old Wick"). A heading carrying labelled fields is
 * another statblock, never this one's prose.
 */
export function leadingEntry(entries: readonly Entry[], panel: Entry): Entry | null {
    const at = entries.indexOf(panel);
    const before = at > 0 ? entries[at - 1] : undefined;
    if (
        before === undefined ||
        before.fields.length > 0 ||
        before.body.trim() === "" ||
        before.heading.pageIndex < panel.heading.pageIndex - STATBLOCK_PROSE_REACH
    ) {
        return null;
    }
    const name = panel.heading.text;
    if (headingNames(before.heading.text, name) !== null) {
        return before;
    }
    // A kind word or a mention points more weakly than a heading naming the
    // creature anywhere before it, whose prose stays its description.
    const points = headsName(before.heading.text, name) || proseNames(before.body, name);
    return points && farProse(entries, name, panel.heading.pageIndex) === "" ? before : null;
}

/** Fewest words a name holds for its last word, or its words in prose, to point at it. */
const POINTING_NAME_MIN_WORDS = 2;

/**
 * Whether a heading carries a name's last word, the kind it names ("LAMPS
 * OF THE MARSH" over "Reed Lamp"): a name of two words or more.
 */
function headsName(heading: string, name: string): boolean {
    const own = keyWords(name);
    const last = own.at(-1);
    return (
        own.length >= POINTING_NAME_MIN_WORDS &&
        last !== undefined &&
        keyWords(heading).some((w) => sameWord(w, last))
    );
}

/**
 * Whether prose speaks of a creature by its name: every word of a name of
 * two words or more among its own ("the Reed Lamps gather at dusk" before
 * "Reed Lamp").
 */
function proseNames(body: string, name: string): boolean {
    const own = keyWords(name);
    return own.length >= POINTING_NAME_MIN_WORDS && within(own, keyWords(body));
}

/** A name's words, each without a plural ending, its closing note and joining words aside. */
const keyWords = (text: string): string[] =>
    nameWords(text.replace(TRAILING_QUALIFIER, ""))
        .filter((w) => !JOINING_WORDS.has(w))
        .map(singularKey);

/** Fewest letters a word holds for one misprinted letter in it to leave it the same word. */
const MISPRINT_MIN_LETTERS = 5;

/**
 * Whether two words are the same word, one letter perhaps misprinted, added,
 * dropped or swapped with its neighbour in a long one ("LANTERN" for
 * "Lanttern", "LANTREN" for "Lantern"): a heading and the banner over its
 * panel may spell a name apart.
 */
export function sameWord(a: string, b: string): boolean {
    if (a === b) {
        return true;
    }
    if (Math.min(a.length, b.length) < MISPRINT_MIN_LETTERS || Math.abs(a.length - b.length) > 1) {
        return false;
    }
    let i = 0;
    while (i < a.length && a[i] === b[i]) {
        i++;
    }
    return (
        a.slice(i + 1) === b.slice(i + 1) ||
        a.slice(i + 1) === b.slice(i) ||
        a.slice(i) === b.slice(i + 1) ||
        (a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2))
    );
}

/** Whether every word of `a` is a word of `b`, one letter of a long word perhaps misprinted. */
const within = (a: readonly string[], b: readonly string[]): boolean =>
    a.length > 0 && a.every((w) => b.some((x) => sameWord(w, x)));

/**
 * Whether a heading names a creature, and how fully: "whole" when it holds
 * every word of the name, or its name set before an epithet's comma is all
 * of the creature's words ("WICK, KEEPER OF THE LAMP" for "Old Wick"); "part"
 * when its words are some of the name's ("HOUNDS" for "Mire Hound"); null
 * when it names something else.
 */
export function headingNames(heading: string, name: string): "whole" | "part" | null {
    if (spacedSame(heading, name)) {
        return "whole";
    }
    const own = keyWords(name);
    const words = keyWords(heading);
    const epithet = heading.includes(",") && within(keyWords(heading.split(",")[0] ?? ""), own);
    if (within(own, words) || epithet) {
        return "whole";
    }
    return within(words, own) ? "part" : null;
}

/**
 * Whether a heading is a name with its letters set apart in a display face
 * ("WI CK KE EP ER" for "Wick Keeper"), or run together ("the WICKKeeper"):
 * the same letters once its spaces go. A name of two or more words may follow
 * one word set apart before it, as a whole-naming heading may carry one more.
 */
function spacedSame(heading: string, name: string): boolean {
    const bare = nameKey(name.replace(TRAILING_QUALIFIER, ""));
    const text = heading.replace(TRAILING_QUALIFIER, "").trim();
    const key = nameKey(text);
    if (bare === "" || key === bare) {
        return bare !== "";
    }
    const first = nameKey(text.split(/\s+/u)[0] ?? "");
    return keyWords(name).length > 1 && first !== "" && first !== key && key === first + bare;
}

/**
 * Whether a heading naming part of a creature names enough of it: two of its
 * words or its last ("HOUNDS" for "Mire Hound"), not one word it shares with
 * a section's title ("THE MIRE").
 */
function namesPart(heading: string, name: string): boolean {
    const words = keyWords(heading);
    return words.length > 1 || words.includes(keyWords(name).at(-1) ?? "");
}

/**
 * Whether the heading read before a creature's own panel heading names it:
 * whole, by enough of its words, or as the note its name closes on ("THE
 * WICK" for "Old Lamp (The Wick)").
 */
function leadNames(heading: string, name: string): boolean {
    const names = headingNames(heading, name);
    const note = TRAILING_QUALIFIER.exec(name)?.[0].replace(/[()]/gu, "") ?? "";
    const words = keyWords(heading);
    const noted = keyWords(note);
    return (
        names === "whole" ||
        (names === "part" && namesPart(heading, name)) ||
        (noted.length > 0 && within(words, noted) && within(noted, words))
    );
}

/**
 * The prose of a statblock nothing introduces: that of the heading read
 * before its own tiered panel heading, or else of the nearest heading on its
 * page or just before it that names the creature, one naming it whole before
 * one naming a part of it (two of its words, or its last). A heading carrying a tier is a statblock's own,
 * whose text is its panel and notes, not prose.
 */
export function unintroducedProse(entries: readonly Entry[], name: string, pageIndex: number): string {
    const leading = leadingProse(entries, tieredPanelEntry(entries, name, pageIndex));
    if (leading !== "") {
        return leading;
    }
    let best: { entry: Entry; rank: number; prose: string } | null = null;
    for (const e of entries) {
        const p = e.heading.pageIndex;
        if (
            p > pageIndex ||
            p < pageIndex - STATBLOCK_PROSE_REACH ||
            splitTier(e.heading.text).tier !== null
        ) {
            continue;
        }
        const names = headingNames(e.heading.text, name);
        // A heading whose text opens on a panel is a statblock's own: its prose is
        // that of the heading read before it ("THE WICK" over "LAMP (THE WICK) PROFILE").
        const own = proseBeforePanel(e.body);
        const lead = own.trim() === "" && names === "whole" ? leadingEntry(entries, e) : null;
        const prose =
            own.trim() !== ""
                ? own
                : lead !== null && leadNames(lead.heading.text, name)
                  ? proseBeforePanel(lead.body)
                  : "";
        if (prose.trim() === "") {
            continue;
        }
        const part = names === "part" && namesPart(e.heading.text, name);
        // A whole naming outranks a part; a later page, then a later heading, the nearer.
        const rank = names === "whole" ? 2 : part ? 1 : 0;
        if (
            rank > 0 &&
            (best === null || rank > best.rank || (rank === best.rank && p >= best.entry.heading.pageIndex))
        ) {
            best = { entry: e, rank, prose };
        }
    }
    return best === null ? "" : toHtml(withoutFolios([best.prose]));
}

/**
 * Whether text sought far from its statblock is prose: at least a few words,
 * not a stray word or a running head ("An", "Chapter VI:").
 */
function isProse(text: string): boolean {
    return (
        withoutFolios([text])
            .split(/\s+/u)
            .filter((w) => /\p{L}/u.test(w)).length >= PROSE_MIN_WORDS
    );
}

/**
 * Fewest words a name holds to be sought anywhere earlier in the book: a
 * one-word name names too much, and is sought only under a heading that is
 * its very name, on its page or the one before (a beast's name heading the
 * spread its panel closes).
 */
const FAR_NAME_MIN_WORDS = 2;

/**
 * The prose of a statblock that nothing near it describes: that of the
 * nearest heading anywhere before it that names it whole, with at most one
 * word besides its name or an epithet after a comma ("NPC: WICK KEEPER",
 * "Wick Keeper, the Lamplighter"), or the text of a run-in label that is its
 * very name in a list of the cast ("Wick Keeper: …"). An adventure may
 * describe its cast pages before their profiles. A heading whose text is a
 * panel, or that carries a tier, is a statblock's own.
 */
export function farProse(entries: readonly Entry[], name: string, pageIndex: number): string {
    const own = keyWords(name);
    const short = own.length < FAR_NAME_MIN_WORDS;
    const key = nameKey(name.replace(TRAILING_QUALIFIER, ""));
    let found = "";
    for (const e of entries) {
        if (
            e.heading.pageIndex > pageIndex ||
            (short && e.heading.pageIndex < pageIndex - STATBLOCK_PROSE_REACH)
        ) {
            continue;
        }
        const field = e.fields.find(([label]) => nameKey(label) === key);
        if (field !== undefined && isProse(field[1])) {
            found = field[1];
            continue;
        }
        if (splitTier(e.heading.text).tier !== null || headingNames(e.heading.text, name) !== "whole") {
            continue;
        }
        const words = keyWords(e.heading.text);
        const epithet =
            e.heading.text.includes(",") && within(keyWords(e.heading.text.split(",")[0] ?? ""), own);
        const prose = proseBeforePanel(e.body);
        const fits =
            spacedSame(e.heading.text, name) ||
            (short ? words.length === own.length : epithet || words.length <= own.length + 1);
        if (fits && isProse(prose)) {
            found = prose;
        }
    }
    return toHtml(withoutFolios([found]));
}

/** Whether a line opens on a statblock's label row, its values perhaps set on after it. */
function opensOnLabelRow(line: string): boolean {
    const words = line.trim().split(/\s+/u);
    // A row of nine labels, or ten with the influence label.
    return isLabelRow(words.slice(0, 9).join(" ")) || isLabelRow(words.slice(0, 10).join(" "));
}

/** Fewest words a paragraph of prose holds when it ends on no sentence's close. */
const PROSE_MIN_WORDS = 4;

/**
 * Whether a paragraph is a stray fragment of a panel or a running head, not
 * prose: it ends on no sentence's close, is no quotation's attribution
 * ("-Name, Title"), and is either short ("RNG 30M") or set mostly in capitals
 * or letters spaced apart ("CHAPTER XII: NPCS AND H", "HALF 3 Se n T I n e l").
 */
function isFragment(paragraph: string): boolean {
    const text = paragraph.trim();
    if (/[.!?:”"’)]$/u.test(text) || /^[-–—]/u.test(text)) {
        return false;
    }
    const words = text.split(/\s+/u);
    const stray = words.filter((w) => w.length <= 2 || w === w.toUpperCase()).length;
    return words.length < PROSE_MIN_WORDS || stray * 2 > words.length;
}

/**
 * A paragraph opening on a bare page number and running on into words: a
 * page's folio read before the words after it. After a sentence's close it is
 * the page's foot (its running line) read into the column's last lines; after
 * a sentence left open it is the sentence going on over the page.
 */
const FOLIO_LED = /^\d{1,4}\s+(?=\p{L})/u;

/** Whether a paragraph ends on a sentence's close. */
const CLOSES = /[.!?:”"’)]$/u;

/** A run of dot leaders before a page number: an index or contents line. */
const DOT_LEADER = /\.{4,}\s*\d/u;

/**
 * A heading's prose: its body's paragraphs before the first that opens on a
 * statblock panel's label row, or that is a stray fragment once prose has
 * begun (a panel's cells or a running head printed after it in the same
 * column). A paragraph running on into an index's dot-leader lines keeps
 * only its sentences before them.
 */
export function proseBeforePanel(body: string): string {
    const kept: string[] = [];
    for (const paragraph of body.split(/\n\s*\n/u)) {
        const last = kept.at(-1);
        if (last !== undefined && FOLIO_LED.test(paragraph.trim())) {
            if (CLOSES.test(last.trim())) {
                break;
            }
            kept[kept.length - 1] = `${last.trimEnd()} ${paragraph.trim().replace(FOLIO_LED, "")}`;
            continue;
        }
        if (
            opensOnLabelRow(paragraph.trim().split("\n")[0] ?? "") ||
            (kept.length > 0 && isFragment(paragraph))
        ) {
            break;
        }
        const leader = DOT_LEADER.exec(paragraph);
        if (leader === null) {
            // A panel's cell set on after the last sentence ("… treasures. HALF") is no prose.
            kept.push(paragraph.replace(/([.!?][”"’]?)\s+(?:[A-Z\d]+\s*){1,2}$/u, "$1"));
            continue;
        }
        const before = paragraph.slice(0, leader.index);
        const end = Math.max(
            ...[...before.matchAll(/[.!?][”"’]?(?=\s)/gu)].map((m) => m.index + m[0].length),
            -1,
        );
        if (end > 0) {
            kept.push(before.slice(0, end));
        }
        break;
    }
    return kept.join("\n\n");
}

/** A name's words, each without a plural ending, run together: plural-blind matching. */
const singularWordsKey = (name: string): string => nameWords(name).map(singularKey).join("");

/** A name's words, lower-cased, a possessive ending dropped. */
const nameWords = (name: string): string[] =>
    name
        .toLowerCase()
        .replace(/['’]s\b/gu, "")
        .split(/[^\p{L}\p{N}]+/u)
        .filter((w) => w.length > 0);

/**
 * Whether a heading opens on the whole caption and runs straight on into
 * further words ("Mire Hound Hunting Grounds"): it titles prose about the
 * creature. A fuller name sets its epithet off with a comma or brackets,
 * joins it on with a connecting word ("… of the Low Glow"), closes on the
 * statblock's tier, or puts its further words first.
 */
function titlesTopic(heading: string, caption: readonly string[]): boolean {
    const opening = heading.split(",")[0] ?? "";
    const words = nameWords(opening);
    const next = words[caption.length];
    // One further word may complete the name ("Larval" under "Larval Form").
    return (
        next !== undefined &&
        words.length > caption.length + 1 &&
        caption.every((w, i) => words[i] === w) &&
        !opening.includes("(") &&
        !FUNCTION_WORDS.has(next) &&
        splitTier(`(${next})`).tier === null
    );
}

/**
 * A heading closing on one of a statblock's own parts ("<Name> Characteristics",
 * "<Name> Weapons") titles rules about that part, not the creature.
 */
const STATBLOCK_SECTION =
    /\b(?:characteristics|skills|talents|traits|weapons|armou?r|gear|wounds|advances)$/iu;

/**
 * The prose entry whose heading a statblock's caption shortens: the nearest
 * heading within reach holding every word of the caption and more ("Lamp
 * Keeper" under "Greater or Lesser Lamp Keeper"). Its heading is the
 * fuller printed name.
 */
export function namingEntry(
    entries: readonly Entry[],
    caption: string,
    captionLine: string,
    pageIndex: number,
): Entry | null {
    const words = nameWords(caption);
    // A heading printed after the caption on its own page (where the caption
    // line reads as a heading) titles what follows the statblock, not it.
    const captionAt = entries.findIndex(
        (e) => e.heading.pageIndex === pageIndex && nameKey(e.heading.text) === nameKey(captionLine),
    );
    let best: Entry | null = null;
    for (const [index, e] of entries.entries()) {
        if (captionAt >= 0 && index > captionAt && e.heading.pageIndex === pageIndex) {
            continue;
        }
        const p = e.heading.pageIndex;
        const heading = new Set(nameWords(e.heading.text));
        if (
            // The caption line itself may read as a heading; it names nothing more.
            nameKey(e.heading.text) !== nameKey(captionLine) &&
            p <= pageIndex &&
            p >= pageIndex - STATBLOCK_PROSE_REACH &&
            words.length > 0 &&
            heading.size > words.length &&
            words.every((w) => heading.has(w)) &&
            !titlesTopic(e.heading.text, words) &&
            !STATBLOCK_SECTION.test(e.heading.text.trim())
        ) {
            best = e;
        }
    }
    return best;
}

/** Words joining two names a heading lists together. */
const LIST_JOIN = /\s+(?:and|&)\s+/iu;

/**
 * Whether a heading lists several names joined by "and" ("X and Y"), one of
 * them holding every word of the caption (its closing note aside): the heading
 * introduces the caption's creature among others.
 */
export function listsCaption(heading: string, caption: string): boolean {
    const parts = heading.split(LIST_JOIN);
    // A closing note (the statblock's tier) is no part of the name.
    const words = nameWords(caption.replace(/\s*\([^()]*\)\s*$/u, ""));
    return parts.length > 1 && parts.some((part) => words.every((w) => nameWords(part).includes(w)));
}

/** The words, in order, of the entries within a statblock's prose reach. */
function nearbyWords(entries: readonly Entry[], pageIndex: number): string[] {
    const near = entries.filter(
        (e) => e.heading.pageIndex <= pageIndex && e.heading.pageIndex >= pageIndex - STATBLOCK_PROSE_REACH,
    );
    return wordsOf(near.map((e) => `${e.heading.text} ${e.body}`).join(" "));
}

/** Block id of a craft read from its profile entry. */
const VEHICLE_BLOCK = "entry:vehicle";

/** A craft's creature-style profile: the statblock's characteristics, which a craft has no Influence among. */
export function craftCharacteristics(characteristics: JsonValue | undefined): JsonObject {
    return isJsonObject(characteristics)
        ? Object.fromEntries(Object.entries(characteristics).filter(([key]) => key !== "inf"))
        : {};
}

/**
 * The section a statblock's caption closes: the heading read directly before
 * the caption's own entry on the statblock's page (a creature's heading, its
 * prose, then its captioned statblock).
 */
export function captionSection(entries: readonly Entry[], caption: string, pageIndex: number): Entry | null {
    const key = nameKey(caption);
    const own = entries.findLastIndex(
        (e) => e.heading.pageIndex === pageIndex && nameKey(splitTier(e.heading.text).name) === key,
    );
    return own <= 0 ? null : (entries[own - 1] ?? null);
}

/**
 * The heading directly over a caption set as a heading of its own, where it
 * gives the caption's name with an epithet set off by a comma: the fuller
 * printed name.
 */
export function epithetEntry(
    entries: readonly Entry[],
    caption: string,
    captionLine: string,
    pageIndex: number,
): Entry | null {
    const titled = captionSection(entries, caption, pageIndex);
    if (titled === null || !titled.heading.text.includes(",")) {
        return null;
    }
    return namingEntry([titled], caption, captionLine, pageIndex);
}

/**
 * The heading printed directly over a statblock's caption where the caption
 * reads as an entry of its own: of the page's entries headed by the caption,
 * the one at `occurrence` (the statblocks sharing a caption, in reading
 * order), and the entry before it on the same page. None when that entry is
 * another caption.
 */
export function headingOverCaption(
    entries: readonly Entry[],
    captionLine: string,
    pageIndex: number,
    occurrence: number,
): Entry | null {
    const key = nameKey(captionLine);
    const at = entries
        .map((e, i) => (e.heading.pageIndex === pageIndex && nameKey(e.heading.text) === key ? i : -1))
        .filter((i) => i >= 0)[occurrence];
    const over = at === undefined ? undefined : entries[at - 1];
    return over === undefined || over.heading.pageIndex !== pageIndex || nameKey(over.heading.text) === key
        ? null
        : over;
}

/** Fewest captions that are a nearby heading and one same closing word for that word to be a label. */
const MIN_HEADED_LABELS = 3;

/**
 * Names with a closing label dropped: a word that closes several captions,
 * each otherwise the heading of a prose entry within reach ("Mire Hound
 * Profile" under "Mire Hound"), labels the statblock and is no part of a
 * name — on those captions and on any other it closes.
 */
export function headedNames(
    names: readonly string[],
    pages: readonly number[],
    entries: readonly Entry[],
): string[] {
    const split = (name: string): { rest: string; last: string } => {
        const words = name.trim().split(/\s+/u);
        return { rest: words.slice(0, -1).join(" "), last: words.at(-1)?.toLowerCase() ?? "" };
    };
    const headed = new Map<string, Set<string>>();
    names.forEach((name, i) => {
        const { rest, last } = split(name);
        const page = pages[i] ?? 0;
        // A heading may set the name in the plural, or give only the name
        // the caption closes on in brackets ("Mire Hound (The Stalker)"
        // under "The Stalker").
        const key = singularWordsKey(rest);
        const alias = singularWordsKey(/\(([^()]*)\)\s*$/u.exec(rest)?.[1] ?? "");
        // A closing bracketed note (a tier) is no word.
        if (
            rest.length > 0 &&
            /^\p{L}+$/u.test(last) &&
            entries.some((e) => {
                const heading = singularWordsKey(splitTier(e.heading.text).name);
                return (
                    e.heading.pageIndex <= page &&
                    e.heading.pageIndex >= page - STATBLOCK_PROSE_REACH &&
                    (heading === key || (alias.length > 0 && heading === alias))
                );
            })
        ) {
            headed.set(last, (headed.get(last) ?? new Set()).add(key));
        }
    });
    return names.map((name) => {
        const { rest, last } = split(name);
        return rest.length > 0 && (headed.get(last)?.size ?? 0) >= MIN_HEADED_LABELS ? rest : name;
    });
}

function extractActors(
    numeric: readonly DetectedNumericGrid[],
    statRows: readonly DetectedNumericGrid[],
    entries: readonly Entry[],
    out: EntityCollector,
): number {
    // Statblocks print their characteristics as a grid or as a row. A label
    // nearly every grid's banner carries ("… Profile") is no part of a name;
    // row captions already drop theirs.
    const grids = [...numeric, ...statRows];
    const npcs = grids.map(parseNpc);
    const bannerNames = captionNames(
        npcs.slice(0, numeric.length).map((n) => n.name),
        GRID_BANNER_WORD_SHARE,
    );
    // A label only some captions carry shows as one where the rest of the
    // caption is the creature's own heading.
    const labelled = headedNames(
        npcs.map((n, i) => bannerNames[i] ?? n.name),
        grids.map((g) => g.pageIndex),
        entries,
    );
    /** The first statblock read under each name: its characteristics, and whether its section names it. */
    const signatures = new Map<string, { signature: string; underOwn: boolean }>();
    /** The headings statblocks have taken their names from, and how often each page's captions were read. */
    const claimed = new Set<Entry>();
    const captionsSeen = new Map<string, number>();
    const captionKey = (grid: DetectedNumericGrid): string =>
        `${grid.pageIndex}\u0000${nameKey(grid.caption ?? "")}`;
    for (const [i, grid] of grids.entries()) {
        const parsed = npcs[i];
        if (parsed === undefined) {
            continue;
        }
        const npc = { ...parsed, name: labelled[i] ?? parsed.name };
        const caption = rejoinSplitWords(npc.name, nearbyWords(entries, grid.pageIndex));
        const exact = introducingEntry(entries, caption, grid.pageIndex);
        // A grid's banner prints the full name; a row's caption may shorten its heading.
        // So may a caption set as a heading of its own, under a heading
        // giving the name with its epithet set off by a comma ("Wick,
        // Keeper of the Lamp" over "Keeper Wick"); a heading without one
        // titles the prose ("Wick Sightings").
        const found =
            grid.caption === null
                ? null
                : exact === null
                  ? namingEntry(entries, caption, grid.caption, grid.pageIndex)
                  : epithetEntry(entries, caption, grid.caption, grid.pageIndex);
        // A caption printed over several panels on a page ("Beast Profile")
        // names a kind, not a creature: a heading an earlier panel took is
        // not this one's, which is the heading printed over its own caption.
        const occurrence = grid.caption === null ? 0 : (captionsSeen.get(captionKey(grid)) ?? 0);
        if (grid.caption !== null) {
            captionsSeen.set(captionKey(grid), occurrence + 1);
        }
        const own =
            found !== null && claimed.has(found) && grid.caption !== null
                ? headingOverCaption(entries, grid.caption, grid.pageIndex, occurrence)
                : null;
        const naming = own ?? found;
        if (naming !== null) {
            claimed.add(naming);
        }
        // A naming heading may carry the tier the statblock itself does not print.
        // One listing several creatures ("X and Y") introduces this one but
        // names it no more fully than its caption.
        const fromHeading =
            naming === null || listsCaption(naming.heading.text, caption)
                ? null
                : splitTier(naming.heading.text);
        const captioned = fromHeading?.name ?? caption;
        // Where a section heading names each creature and its statblock's
        // caption repeats it, a caption printed again over another
        // creature's characteristics, under another section, is a misprint:
        // that statblock is the creature of the section it sits in.
        const signature = JSON.stringify(npc.system["characteristics"]);
        const under = captionSection(entries, captioned, grid.pageIndex);
        const underOwn = under !== null && nameKey(splitTier(under.heading.text).name) === nameKey(captioned);
        const first = signatures.get(nameKey(captioned));
        const section = first?.underOwn === true && first.signature !== signature && !underOwn ? under : null;
        const name = section === null ? captioned : cleanName(splitTier(section.heading.text).name);
        const intro = section ?? exact ?? naming;
        if (!signatures.has(nameKey(name))) {
            signatures.set(nameKey(name), { signature, underOwn: section !== null || underOwn });
        }
        // A statblock whose panel is a vehicle's profile is that craft's own
        // (an animate craft rolls its attacks off it): its characteristics
        // and the talents and traits it lists ride on the craft, and no NPC
        // is read beside it.
        // So is one named for a craft whose profile is printed beside it
        // (on its page or the next), its profile in the craft's own entry,
        // that prints no wounds: a creature printed with a mount's profile
        // too (wounds and a vehicle profile) is both.
        const woundless = !isJsonObject(npc.system["wounds"]);
        const craft = out.entities.find(
            (e) =>
                woundless &&
                e.blockId === VEHICLE_BLOCK &&
                nameKey(String(e.fields["name"])) === nameKey(name) &&
                Math.abs(e.provenance.pageIndex - grid.pageIndex) <= 1,
        );
        if (craft !== undefined || isVehicleProfile(panelPairs(grid.associatedText.join("\n")))) {
            const craftSystem = craft?.fields["system"];
            if (craft !== undefined && isJsonObject(craftSystem)) {
                craftSystem["characteristics"] = craftCharacteristics(npc.system["characteristics"]);
                const carried = craft.fields["items"];
                craft.fields["items"] = [
                    ...(Array.isArray(carried) ? carried : []),
                    ...npc.items
                        .filter((item) => item.type === "talent" || item.type === "trait")
                        .map(bareItem),
                ];
                continue;
            }
        }
        const tiered =
            fromHeading !== null && fromHeading.tier !== null && npc.system["tier"] === undefined
                ? { ...npc.system, tier: fromHeading.tier }
                : npc.system;
        // Its introduction may print the terms it is called in on as a Reinforcement Character.
        // A statblock captioned under its own heading prints them under that one.
        const reinforcement =
            [intro, intro === null ? null : enclosingEntry(entries, intro)]
                .map((e) => (e === null ? null : reinforcementTerms(entryText(e))))
                .find((terms) => terms !== null) ?? null;
        const system = reinforcement === null ? tiered : { ...tiered, isReinforcement: true, reinforcement };
        const actor = buildActor({
            name,
            actorType: out.target.actorTypes.npc,
            line: out.line,
            book: out.sourceBook,
            // Cited where its statblock is printed; its introduction may
            // begin a page earlier.
            page: out.page(grid.pageIndex),
            description:
                (intro === null
                    ? unintroducedProse(entries, name, grid.pageIndex)
                    : introProse(entries, intro)) || farProse(entries, name, grid.pageIndex),
            system,
        });
        // Bare until `embedNpcItems` finds the document's own copy of each.
        actor["items"] = npc.items.map(bareItem);
        out.add("Actor", ACTOR_SEGMENT, actor, grid.pageIndex, "grid:npc", npc.unparsed);
        // A statblock's named rules are traits of their own.
        for (const ability of npc.abilities) {
            out.add(
                "Item",
                itemSegment("trait"),
                buildItem({
                    type: "trait",
                    name: cleanName(ability.name),
                    line: out.line,
                    book: out.sourceBook,
                    page: out.page(ability.pageIndex),
                    description: toHtml(ability.text),
                    system: { benefit: toHtml(ability.text) },
                }),
                ability.pageIndex,
                "grid:trait",
            );
        }
    }
    return grids.length + extractProfileVariants(grids, npcs, entries, out);
}

const bareItem = ({ name, type, specialization, system }: NpcItem): JsonObject => ({
    name: cleanName(name),
    type,
    system: { ...system, ...(specialization === undefined ? {} : { specialization }) },
    effects: [],
    flags: {},
});

/**
 * Statblocks printed as variants of a profile beside them (see
 * `profile-variants.ts`): each is the profile's NPC with the variant's own
 * values, fields and items written over it. Returns how many were read.
 */
function extractProfileVariants(
    grids: readonly DetectedNumericGrid[],
    npcs: readonly ParsedNpc[],
    entries: readonly Entry[],
    out: EntityCollector,
): number {
    const profiles = [...grids].sort((a, b) => a.pageIndex - b.pageIndex);
    let count = 0;
    for (const entry of entries) {
        const variant = variantGrid(entry, profiles);
        const base = variant === null ? undefined : npcs[grids.indexOf(variant.profile)];
        if (variant === null || base === undefined) {
            continue;
        }
        const own = parseNpc(variant.grid);
        const listed = new Set(own.items.map((i) => nameKey(i.name)));
        const heading = entry.heading.text.trim();
        // A name set in small capitals whose case was lost is capitalised.
        const name = /\p{Lu}/u.test(heading)
            ? heading
            : heading.replace(/(^|\s)(\p{Ll})/gu, (_, s, c: string) => `${s}${c.toUpperCase()}`);
        const actor = buildActor({
            name: cleanName(name),
            actorType: out.target.actorTypes.npc,
            line: out.line,
            book: out.sourceBook,
            page: out.page(entry.heading.pageIndex),
            description: toHtml(entry.body),
            system: { ...structuredClone(base.system), ...own.system },
        });
        actor["items"] = [...own.items, ...base.items.filter((i) => !listed.has(nameKey(i.name)))].map(
            bareItem,
        );
        out.add("Actor", ACTOR_SEGMENT, actor, entry.heading.pageIndex, "variant:npc");
        count += 1;
    }
    return count;
}

/** The Item types a statblock's gear list may name: physical items other than weapons. */
const GEAR_TYPES: ReadonlySet<string> = new Set(["armour", "gear", "ammunition", "forceField", "cybernetic"]);

/** Whether an Item of `type` can be what a statblock lists as `listed`. */
const listedAs = (listed: JsonValue | undefined, type: JsonValue | undefined): boolean =>
    listed === "gear" ? typeof type === "string" && GEAR_TYPES.has(type) : listed === type;

/** The closing word of a name, lower case: the noun a compound name heads on. */
const headNoun = (name: string): string => singularKey(name.trim().split(/\s+/u).at(-1) ?? "");

/**
 * The nouns the document's own armour names close on ("Vest", "Carapace")
 * and none of its gear names do: what a worn piece of armour is called.
 */
export function armourHeads(items: readonly Entity[]): Set<string> {
    const heads = (type: string): Set<string> =>
        new Set(
            items
                .filter((e) => e.fields["type"] === type)
                .map((e) => headNoun(String(e.fields["name"])))
                .filter((h) => h.length > 0),
        );
    const gear = heads("gear");
    return new Set([...heads("armour")].filter((h) => !gear.has(h)));
}

/**
 * A listed piece of gear the document defines nowhere, named on a noun only
 * its armour names close on ("Light Carapace" beside a catalogue "… Carapace"),
 * is armour the creature wears.
 */
export function isWorn(listed: JsonValue | undefined, printed: string, heads: ReadonlySet<string>): boolean {
    return listed === "gear" && heads.has(headNoun(printed));
}

/** Fewest words of a defined item's name a listed name may close on and still be that item. */
const MIN_TAIL_WORDS = 2;

/**
 * The defined item a listed name closes on, words set before it describing
 * the creature's own ("Ornate mesh vest" → "Mesh Vest"), or, where it names
 * its kind after it, the item without that word ("Light carapace armour" →
 * "Light Carapace"). The longest such name wins; one of fewer than
 * `MIN_TAIL_WORDS` words names too little to be the item.
 */
export function tailItem(printed: string, items: readonly Entity[]): Entity | undefined {
    const words = printed.trim().split(/\s+/u);
    const kinds = new Set(items.map((e) => headNoun(String(e.fields["type"]))));
    const readings = [words];
    if (words.length > MIN_TAIL_WORDS && kinds.has(headNoun(words.at(-1) ?? ""))) {
        readings.push(words.slice(0, -1));
    }
    for (const reading of readings) {
        for (let size = reading.length; size >= MIN_TAIL_WORDS; size--) {
            const key = nameKey(reading.slice(-size).join(" "));
            const found = items.find((e) => nameKey(String(e.fields["name"])) === key);
            if (found !== undefined && !(reading === words && size === words.length)) {
                return found;
            }
        }
    }
    return undefined;
}

/** The schema's word for a characteristic in an item named for any one of them ("… Characteristic (X)"). */
const CHARACTERISTIC_CLASS = "characteristic";

/**
 * A listed item naming one characteristic ("Unnatural Strength") that the
 * document defines only for any characteristic ("Unnatural Characteristic
 * (X)"): that item, its name without the placeholder, and the characteristic
 * as printed for its specialisation. Null when the name ends on no
 * characteristic or the document defines no such item.
 */
export function characteristicClassItem(
    printed: string,
    items: readonly Entity[],
): { item: Entity; name: string; specialization: string } | null {
    const words = printed.trim().split(/\s+/u);
    for (const size of [2, 1]) {
        const tail = words.slice(-size).join(" ");
        const prefix = words.slice(0, -size).join(" ");
        if (prefix.length === 0 || tail.length <= 3 || CHARACTERISTICS[tail.toLowerCase()] === undefined) {
            continue;
        }
        const key = nameKey(`${prefix} ${CHARACTERISTIC_CLASS}`);
        const item = items.find((e) => nameKey(listedBase(String(e.fields["name"]))) === key);
        if (item !== undefined) {
            return { item, name: listedBase(String(item.fields["name"])), specialization: tail };
        }
    }
    return null;
}

/**
 * Resolve each NPC's listed Items against the document's own: a listed name
 * whose full name, or name without its parenthetical, is an Item of its kind
 * becomes a copy of that Item (the actor stands alone, whatever pack the Item
 * is homologated into), keeping a talent's printed specialisation. A name the
 * document defines nowhere stays a bare Item of its kind. Every embedded Item
 * gets a content-derived id; an NPC carrying weapons as Items shows them so.
 */
export function embedNpcItems(entities: readonly Entity[]): void {
    const items = entities.filter((e) => e.documentType === "Item");
    const find = (key: string, listed: JsonValue | undefined): Entity | undefined =>
        items.find((e) => listedAs(listed, e.fields["type"]) && nameKey(String(e.fields["name"])) === key);
    const heads = armourHeads(items);
    for (const actor of entities) {
        const embedded = actor.fields["items"];
        if (actor.documentType !== "Actor" || !Array.isArray(embedded) || embedded.length === 0) {
            continue;
        }
        const actorName = String(actor.fields["name"]);
        const resolved = embedded.filter(isJsonObject).map((bare, i) => {
            const printed = String(bare["name"]);
            const exact = find(nameKey(printed), bare["type"]);
            // A statblock may print a plural for what it carries several of ("Frag Grenades").
            const plural = items.find(
                (e) =>
                    listedAs(bare["type"], e.fields["type"]) &&
                    singularKey(String(e.fields["name"])) === singularKey(printed),
            );
            const tail =
                exact === undefined && plural === undefined
                    ? tailItem(
                          printed,
                          items.filter((e) => listedAs(bare["type"], e.fields["type"])),
                      )
                    : undefined;
            const byClass =
                exact === undefined && plural === undefined && tail === undefined
                    ? characteristicClassItem(
                          printed,
                          items.filter((e) => listedAs(bare["type"], e.fields["type"])),
                      )
                    : null;
            const own =
                exact ?? find(nameKey(listedBase(printed)), bare["type"]) ?? plural ?? tail ?? byClass?.item;
            // The Item's own spelling where the whole name is its; a listed
            // specialisation or rating stays as printed.
            const whole = exact ?? plural;
            const name =
                byClass !== null
                    ? byClass.name
                    : whole === undefined
                      ? printed
                      : String(whole.fields["name"]);
            const doc: JsonObject =
                own === undefined
                    ? { ...bare, ...(isWorn(bare["type"], printed, heads) ? { type: "armour" } : {}) }
                    : {
                          ...structuredClone(own.fields),
                          name,
                          system: {
                              ...(isJsonObject(own.fields["system"])
                                  ? structuredClone(own.fields["system"])
                                  : {}),
                              ...(isJsonObject(bare["system"]) ? bare["system"] : {}),
                              ...(byClass === null ? {} : { specialization: byClass.specialization }),
                          },
                      };
            doc["_id"] = id16(`${actorName}\x00${i}\x00${name}`);
            return doc;
        });
        actor.fields["items"] = resolved;
        // A craft's `weapons` is its printed weapon list, kept as it is.
        if (
            resolved.some((d) => d["type"] === "weapon") &&
            isJsonObject(actor.fields["system"]) &&
            typeof actor.fields["system"]["weapons"] !== "string"
        ) {
            actor.fields["system"]["weapons"] = { mode: "embedded", simple: [] };
        }
    }
}

/** A skill's printed name as its schema key and the key of the specialisation in its closing brackets ("" for none). */
function skillOf(name: string): { key: string; specialisation: string } {
    const inner = /\(([^()]*)\)\s*$/u.exec(name)?.[1] ?? "";
    return { key: skillKey(name.replace(/\([^()]*\)/gu, " ")), specialisation: nameKey(inner) };
}

/**
 * A trained skill a statblock lists without its characteristic takes the one
 * the document itself gives the skill: its own entry for the skill, else the
 * characteristic the document's statblocks most often print beside it. A
 * specialisation left without one takes its skill's. A skill the document
 * tags nowhere keeps an empty characteristic, which the system resolves.
 */
export function fillSkillCharacteristics(entities: readonly Entity[]): void {
    const rows = (actor: Entity): [string, JsonObject][] => {
        const system = actor.fields["system"];
        const trained = isJsonObject(system) ? system["trainedSkills"] : undefined;
        if (actor.documentType !== "Actor" || !isJsonObject(trained)) {
            return [];
        }
        return Object.entries(trained).flatMap(([key, row]) => {
            if (!isJsonObject(row)) {
                return [];
            }
            const entries = Array.isArray(row["entries"]) ? row["entries"].filter(isJsonObject) : [];
            return [
                [key, row] as [string, JsonObject],
                ...entries.map((e) => [key, e] as [string, JsonObject]),
            ];
        });
    };
    const all = entities.flatMap(rows);
    // The statblocks' own tags, most printed first.
    const printed = new Map<string, Map<string, number>>();
    for (const [key, row] of all) {
        const characteristic = row["characteristic"];
        if (typeof characteristic === "string" && characteristic.length > 0) {
            const counts = printed.get(key) ?? new Map<string, number>();
            printed.set(key, counts.set(characteristic, (counts.get(characteristic) ?? 0) + 1));
        }
    }
    const characteristicOf = new Map<string, string>();
    for (const [key, counts] of printed) {
        const [most] = [...counts].sort((a, b) => b[1] - a[1] || byteCompare(a[0], b[0]));
        if (most !== undefined) {
            characteristicOf.set(key, most[0]);
        }
    }
    // The document's own skill entries: one per skill, or one per
    // specialisation, which may each roll on a characteristic of their own.
    // A skill's entries that agree give the bare skill's.
    const ofSpecialisation = new Map<string, string>();
    const ofSkill = new Map<string, Set<string>>();
    for (const e of entities) {
        const system = e.fields["system"];
        const characteristic = isJsonObject(system) ? system["characteristic"] : undefined;
        if (e.fields["type"] !== "skill" || typeof characteristic !== "string" || characteristic === "") {
            continue;
        }
        const { key, specialisation } = skillOf(String(e.fields["name"]));
        ofSpecialisation.set(`${key}\u0000${specialisation}`, characteristic);
        ofSkill.set(key, (ofSkill.get(key) ?? new Set<string>()).add(characteristic));
    }
    for (const [key, given] of ofSkill) {
        const [only] = given;
        if (given.size === 1 && only !== undefined) {
            characteristicOf.set(key, only);
        }
    }
    for (const [key, row] of all) {
        if (row["characteristic"] !== "") {
            continue;
        }
        // An entry names its specialisation; a row carries it in its name.
        const specialisation =
            typeof row["specialization"] === "string"
                ? nameKey(row["specialization"])
                : skillOf(String(row["name"])).specialisation;
        row["characteristic"] =
            ofSpecialisation.get(`${key}\u0000${specialisation}`) ?? characteristicOf.get(key) ?? "";
    }
    // A specialisation the document tags nowhere rolls as its skill's own row
    // does; a skill held only through its specialisations takes its first's.
    for (const actor of entities) {
        for (const [, row] of rows(actor)) {
            const entries = Array.isArray(row["entries"]) ? row["entries"].filter(isJsonObject) : [];
            const first = entries
                .map((e) => e["characteristic"])
                .find((c) => typeof c === "string" && c !== "");
            if (row["characteristic"] === "" && first !== undefined) {
                row["characteristic"] = first;
            }
            const base = row["characteristic"];
            for (const entry of entries) {
                if (entry["characteristic"] === "" && typeof base === "string") {
                    entry["characteristic"] = base;
                }
            }
        }
    }
    // A skill the document tags nowhere keeps an empty characteristic: the
    // system rolls it against its own skill's characteristic (#725).
}

function isJsonObject(v: JsonValue | undefined): v is JsonObject {
    return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** A value that carries no authored information: null, "", [], or an object of only such values. */
export function isBlank(v: JsonValue | undefined): boolean {
    if (v === undefined || v === null || v === "") {
        return true;
    }
    if (Array.isArray(v)) {
        return v.length === 0;
    }
    return isJsonObject(v) && Object.values(v).every(isBlank);
}

/**
 * Field-wise union of two readings of the same entity: `base` wins wherever it
 * has authored content; `other` fills what `base` leaves blank, recursively.
 */
export function mergeInto(base: JsonObject, other: JsonObject): void {
    for (const [key, value] of Object.entries(other)) {
        const held = base[key];
        if (isBlank(held)) {
            base[key] = value;
        } else if (isJsonObject(held) && isJsonObject(value)) {
            mergeInto(held, value);
        }
    }
}

/** `system.source.<line>` of an entity, when it carries one. */
function sourceOf(e: Entity, line: Line): JsonObject | null {
    const system = e.fields["system"];
    const sources = isJsonObject(system) ? system["source"] : undefined;
    const own = isJsonObject(sources) ? sources[line] : undefined;
    return isJsonObject(own) ? own : null;
}

const TABLE_READING = "table:";
const ENTRY_READING = "entry:";

/**
 * A heading read as gear under a gear category's section that names a
 * creature whose statblock the document prints ("Lamp Beasts" over the
 * "Lamp Beast" profile) introduces that creature, not an item: it is dropped.
 */
export function dropCreatureGear(entities: Entity[]): void {
    const nameOf = (e: Entity): string => String(e.fields["name"] ?? "");
    const creatures = new Set(
        entities.filter((e) => e.documentType === "Actor").map((e) => singularWordsKey(nameOf(e))),
    );
    for (let i = entities.length - 1; i >= 0; i -= 1) {
        const e = entities[i];
        if (e?.blockId === `${ENTRY_READING}gear` && creatures.has(singularWordsKey(nameOf(e)))) {
            entities.splice(i, 1);
        }
    }
}
/**
 * A table of a ship's components may list its weapons among them, by the
 * power, space and ship points every component takes. A weapon so listed is
 * the ship weapon of that name, which holds those values with its own
 * profile: no component of its own.
 */
export function dropWeaponComponents(entities: Entity[]): void {
    const nameOf = (e: Entity): string => nameKey(String(e.fields["name"] ?? ""));
    const weapons = new Set(entities.filter((e) => e.fields["type"] === "shipWeapon").map(nameOf));
    for (let i = entities.length - 1; i >= 0; i -= 1) {
        const e = entities[i];
        if (e?.fields["type"] === "shipComponent" && weapons.has(nameOf(e))) {
            entities.splice(i, 1);
        }
    }
}

/** Marks a table reading from a row keyed by a roll. */
export const ROLLED_ROW = ":rolled";

/** An entity's modification type, when it is one. */
function modificationType(e: Entity): ItemType | null {
    const type = e.fields["type"];
    return type === "weaponModification" || type === "armourModification" ? type : null;
}

/**
 * One table may list armour and weapon upgrades together. Each upgrade's own
 * entry says what it is used with, so a table row takes the modification type
 * of its same-named entry and joins it in that pack.
 */
export function fitModifications(entities: readonly Entity[], line: Line, book: string): void {
    const nameOf = (e: Entity): string => nameKey(String(e.fields["name"]));
    const entryTypes = new Map<string, ItemType>();
    for (const e of entities) {
        const type = modificationType(e);
        if (e.blockId.startsWith(ENTRY_READING) && type !== null) {
            entryTypes.set(nameOf(e), type);
        }
    }
    // A table row that names the armour it fits (its Upgrade Type cell) is an
    // armour modification whatever section its entry sits under: the entry
    // takes its type instead.
    const fitsArmour = (e: Entity): boolean => {
        const system = e.fields["system"];
        const restrictions = isJsonObject(system) ? system["restrictions"] : undefined;
        const types = isJsonObject(restrictions) ? restrictions["armourTypes"] : undefined;
        return Array.isArray(types) && types.length > 0;
    };
    const armourRows = new Set(
        entities
            .filter(
                (e) =>
                    e.blockId.startsWith(TABLE_READING) &&
                    modificationType(e) === "armourModification" &&
                    fitsArmour(e),
            )
            .map(nameOf),
    );
    for (const e of entities) {
        const own = modificationType(e);
        if (own === null) {
            continue;
        }
        if (armourRows.has(nameOf(e))) {
            if (own !== "armourModification") {
                const reading = e.blockId.startsWith(TABLE_READING) ? TABLE_READING : ENTRY_READING;
                e.fields["type"] = "armourModification";
                e.blockId = `${reading}armourModification`;
                e.pack = packName(line, book, itemSegment("armourModification"));
            }
            continue;
        }
        const type = entryTypes.get(nameOf(e));
        if (e.blockId.startsWith(TABLE_READING) && type !== undefined && type !== own) {
            e.fields["type"] = type;
            e.blockId = `${TABLE_READING}${type}`;
            e.pack = packName(line, book, itemSegment(type));
        }
    }
}

/**
 * A table printed over several pages sets its caption and header row once:
 * a part with neither, on the page after the part before it (or the same
 * page) and with as many columns as that part's headers, is the same table
 * and takes its caption and headers. Another shape of row, or a page
 * between, is another table.
 */
export function continuedTables<T extends DetectedTable>(tables: readonly T[]): T[] {
    const byPage = [...tables].sort((a, b) => a.pageIndex - b.pageIndex);
    const widthOf = (t: DetectedTable): number =>
        Math.max(0, ...t.rows.flatMap((r) => r.cells.map((c) => c.colIndex + 1)));
    const inherited = new Map<T, { headers: string[]; tableTitle: string | null }>();
    let previous: { table: T; headers: string[]; tableTitle: string | null } | null = null;
    for (const table of byPage) {
        const own = { headers: table.headers, tableTitle: table.tableTitle };
        if (
            table.headers.length === 0 &&
            table.tableTitle === null &&
            previous !== null &&
            previous.headers.length > 0 &&
            table.pageIndex - previous.table.pageIndex <= CONTINUED_PAGE_REACH &&
            widthOf(table) === previous.headers.length &&
            widthOf(table) === widthOf(previous.table)
        ) {
            inherited.set(table, { headers: previous.headers, tableTitle: previous.tableTitle });
            previous = { table, headers: previous.headers, tableTitle: previous.tableTitle };
            continue;
        }
        previous = { table, ...own };
    }
    return tables.map((t) => {
        const from = inherited.get(t);
        return from === undefined ? t : { ...t, headers: from.headers, tableTitle: from.tableTitle };
    });
}

/** Pages a table may run on past the part before it. */
const CONTINUED_PAGE_REACH = 1;

/**
 * A section row closing one part of a table the layout split into parts
 * heads the part after it (the next table, under the same caption and
 * headers): the section each such part opens under. A captioned table's
 * sub-tables may each set their own columns ("Grenades" closing the part
 * before, its records under fewer headers): the caption alone keys those.
 */
export function carriedSections(tables: readonly DetectedTable[]): Map<DetectedTable, string> {
    const keyOf = (t: DetectedTable): string =>
        t.tableTitle === null ? `\u0000${t.headers.join("\u0000")}` : t.tableTitle;
    const out = new Map<DetectedTable, string>();
    tables.forEach((table, i) => {
        const next = tables[i + 1];
        const last = table.rows.findLast((r) => !r.isHeaderRow);
        if (
            next !== undefined &&
            keyOf(next) === keyOf(table) &&
            last?.isSectionHeader === true &&
            last.sectionName !== null
        ) {
            out.set(next, last.sectionName);
        }
    });
    return out;
}

/** Share of a table's rows whose name recurs under another section for its rows to be grades of each. */
const REPEATED_SHARE = 0.5;
/** A closing parenthetical of examples ("Low Grade (Grox Pen, Bilge Berth)"). */
const EXAMPLES = /\s*\([^()]*\)\s*$/u;

/**
 * A table whose rows repeat one name under different section rows ("Low
 * Grade" under "Accommodation" and again under "Provisions") names each row
 * by its section: "Accommodation: Low Grade" (closing examples dropped).
 * Returns the qualified name of each such row.
 */
export function qualifiedBySection(table: DetectedTable, nameCol: number): Map<TableRow, string> {
    const placed: { row: TableRow; section: string; base: string }[] = [];
    let section: string | null = null;
    for (const row of table.rows) {
        if (row.isSectionHeader) {
            section = row.sectionName;
            continue;
        }
        const raw = row.cells.find((c) => c.colIndex === nameCol)?.text ?? "";
        const base = cleanName(raw).replace(EXAMPLES, "");
        if (!row.isHeaderRow && section !== null && base.length > 0) {
            placed.push({ row, section, base });
        }
    }
    const sectionsOf = new Map<string, Set<string>>();
    for (const { section: s, base } of placed) {
        sectionsOf.set(base.toLowerCase(), (sectionsOf.get(base.toLowerCase()) ?? new Set()).add(s));
    }
    // Grades repeated down a table, not a name or two a catalogue happens to repeat.
    const repeats = placed.filter(({ base }) => (sectionsOf.get(base.toLowerCase())?.size ?? 0) > 1);
    const graded = placed.length > 0 && repeats.length >= REPEATED_SHARE * placed.length;
    return new Map(graded ? placed.map(({ row, section: s, base }) => [row, `${s}: ${base}`]) : []);
}

/**
 * An entity printed in several places is cited where it is catalogued: the
 * page of its summary-table row when it has one (a table lists the entity as
 * such, wherever its rules prose falls), otherwise the page its span starts on.
 * A roll table's row is a result the table points to, not a catalogue: it is
 * cited only when nothing else reads the entity.
 */
/** Kinds cited by the entry that describes them in full, beside any summary table. */
const DESCRIBED_IN_FULL: ReadonlySet<string> = new Set(["talent", "psychicPower", "order", "oath"]);

export function citeFirstPage(head: Entity, readings: readonly Entity[], line: Line): void {
    const rolled = (e: Entity): boolean => e.blockId.endsWith(ROLLED_ROW);
    const rows = readings.filter((e) => e.blockId.startsWith(TABLE_READING) && !rolled(e));
    const own = readings.filter((e) => !rolled(e));
    // A talent or power printed in a summary table and again in full
    // is cited where it is printed in full (operator decision 2026-11-15).
    const described = DESCRIBED_IN_FULL.has(String(head.fields["type"]))
        ? readings.filter((e) => e.blockId.startsWith(ENTRY_READING))
        : [];
    const pool = described.length > 0 ? described : rows.length > 0 ? rows : own.length > 0 ? own : readings;
    const first = pool.reduce((a, b) => (b.provenance.pageIndex < a.provenance.pageIndex ? b : a));
    const target = sourceOf(head, line);
    const page = sourceOf(first, line)?.["page"];
    if (target !== null && page !== undefined) {
        target["page"] = page;
    }
}

/**
 * A summary table's Benefit column states what a talent does in one line;
 * the entry's prose is its description. When both are printed, the table's
 * line is the `benefit`, however much longer the prose is. A trait's prose
 * is its rule (a trait has no other rules field), so its own reading stays:
 * the table abridges it ("Extra damage on a charge").
 */
export function preferTableBenefit(head: Entity, readings: readonly Entity[]): void {
    if (head.fields["type"] === "trait") {
        return;
    }
    const benefitOf = (e: Entity): JsonValue | undefined => {
        const system = e.fields["system"];
        return isJsonObject(system) ? system["benefit"] : undefined;
    };
    const row = readings.find((e) => e.blockId.startsWith(TABLE_READING) && !isBlank(benefitOf(e)));
    const system = head.fields["system"];
    const benefit = row === undefined ? undefined : benefitOf(row);
    if (benefit !== undefined && isJsonObject(system)) {
        system["benefit"] = benefit;
    }
}

/**
 * One document per (pack, name). A book often prints an entity twice — its
 * stat line in a table, its rules prose in an entry block — so same-named
 * readings are merged field-wise, the richest reading taking precedence.
 * A name printed singular in one reading and plural in another (a table row
 * "Wick Rocket", its entry "Wick Rockets") is the same name. Catalogue-entry
 * prose is also attached to a same-named item in any pack that has no
 * description of its own.
 */
/** Fewest words a heading's prose needs to describe an item read elsewhere (a table row). */
const MIN_PROSE_WORDS = 8;

/**
 * Each heading's prose by the heading's name: an item a table lists with no
 * text of its own is described where a heading of its name prints it
 * ("LAMP/LANTERN" under the gear chapter). The first heading of a name
 * keeps it.
 */
export function headedProse(entries: readonly Entry[]): Map<string, string> {
    const out = new Map<string, string>();
    const prosed = entries.filter((e) => e.body.split(/\s+/u).length >= MIN_PROSE_WORDS);
    // A heading may qualify its name ("Lamp Ward (Wick Order)"): its prose is
    // the item's under the name alone too, where no heading prints that name.
    for (const strip of [false, true]) {
        for (const e of prosed) {
            const name = cleanName(e.heading.text);
            const key = nameKey(strip ? name.replace(TRAILING_QUALIFIER, "") : name);
            if (key !== "" && !out.has(key)) {
                out.set(key, toHtml(e.body));
            }
        }
    }
    return out;
}

/** The page of each heading `headedProse` keys its prose by (the first heading of a name). */
export function headedProsePages(entries: readonly Entry[]): Map<string, number> {
    const out = new Map<string, number>();
    const prosed = entries.filter((e) => e.body.split(/\s+/u).length >= MIN_PROSE_WORDS);
    for (const strip of [false, true]) {
        for (const e of prosed) {
            const name = cleanName(e.heading.text);
            const key = nameKey(strip ? name.replace(TRAILING_QUALIFIER, "") : name);
            if (key !== "" && !out.has(key)) {
                out.set(key, e.heading.pageIndex);
            }
        }
    }
    return out;
}

/** Most pages between a variant's row and the heading printing its prose. */
const LABELLED_PROSE_REACH = 3;

/** Words of three or more letters, lower-cased: a name's words checked against the prose. */
const proseWords = (text: string): string[] =>
    (text.toLowerCase().match(/\p{L}+/gu) ?? []).filter((w) => w.length >= MIN_CHECKED_WORD);

/** Shortest word checked against the book's prose. */
const MIN_CHECKED_WORD = 3;

/** Headings' names by their letters, and the words the book's prose prints. */
export interface HeadingSpellings {
    names: Map<string, string>;
    vocabulary: Set<string>;
}

/**
 * Each heading's name, without a trailing qualifier, by its letters, where
 * every word of it is one the book's prose prints: how the book spaces a
 * name a table row's text layer runs together or breaks apart ("Lampof
 * Wick", "Lam pof Wick").
 */
export function headingSpellings(entries: readonly Entry[]): HeadingSpellings {
    const vocabulary = new Set(entries.flatMap((e) => proseWords(e.body)));
    const names = new Map<string, string>();
    for (const e of entries) {
        const name = cleanName(e.heading.text).replace(TRAILING_QUALIFIER, "").trim();
        const key = nameKey(name);
        if (
            key !== "" &&
            !names.has(key) &&
            /\s/u.test(name) &&
            proseWords(name).every((w) => vocabulary.has(w))
        ) {
            names.set(key, name);
        }
    }
    return { names, vocabulary };
}

/** A name's words, compared without case or punctuation. */
const wordsOfName = (name: string): string =>
    name
        .toLowerCase()
        .split(/\s+/u)
        .map((w) => w.replace(/[^\p{L}\p{N}]+/gu, ""))
        .filter((w) => w.length > 0)
        .join(" ");

/**
 * Each heading's labelled rules by the heading's name: a ship component a
 * table lists with no text of its own is catalogued under a heading of its
 * name, whose `Name: rule` lines ("Hard to Breach: Add +3 to Hull
 * Integrity") are what the component does. The first heading of a name
 * that prints any keeps it.
 */
export function headedRules(entries: readonly Entry[]): Map<string, string> {
    const out = new Map<string, string>();
    for (const e of entries) {
        const key = nameKey(cleanName(e.heading.text));
        if (key !== "" && !out.has(key) && e.fields.length > 0) {
            out.set(
                key,
                e.fields.map(([label, value]) => `<p>${escapeHtml(`${label}: ${value}`)}</p>`).join(""),
            );
        }
    }
    return out;
}

/** A trailing bracketed qualifier: a repeat's other cell ("… (Light Cruisers, Cruisers)"). */
const TRAILING_QUALIFIER = /\s*\([^()]*\)\s*$/u;

/**
 * A ship component with no effect takes the rules its catalogue heading
 * prints (`headedRules`); a repeat named by its other cell
 * (`distinguishRepeats`) is the same component, catalogued under its name.
 */
export function applyHeadedRules(
    entities: readonly Entity[],
    rules: ReadonlyMap<string, string>,
    line: Line,
): void {
    for (const e of entities) {
        const system = e.fields["system"];
        if (e.fields["type"] !== "shipComponent" || !isJsonObject(system) || !isBlank(system["effect"])) {
            continue;
        }
        const name = String(e.fields["name"]);
        const html = rules.get(nameKey(name)) ?? rules.get(nameKey(name.replace(TRAILING_QUALIFIER, "")));
        if (html !== undefined) {
            system["effect"] = { [line]: html };
        }
    }
}

/** Item types a table lists in printed variants ("Power Field (Personal)") under one described entry. */
const VARIANT_ROW_TYPES: ReadonlySet<string> = new Set([
    "weapon",
    "armour",
    "gear",
    "forceField",
    "cybernetic",
]);
/** Pages apart an entry may stand from the table rows it describes. */
const VARIANT_PAGE_SPAN = 1;
/** Fields an entry's prose fills on the rows it describes. */
const VARIANT_PROSE_FIELDS = ["description", "effect"] as const;

/**
 * A table may list an item's printed variants ("Power Field (Personal)",
 * "Power Field (Vehicle/Emplacement)") where the prose describes it once
 * under the bare name. That entry is no document of its own: each variant
 * row of its type nearby takes its description and effect where it has
 * none, and the entry's reading is dropped. Returns the entities kept.
 */
export function describeVariantRows(entities: readonly Entity[]): Entity[] {
    const dropped = new Set<Entity>();
    for (const base of entities) {
        const type = String(base.fields["type"]);
        const system = base.fields["system"];
        if (
            base.documentType !== "Item" ||
            !VARIANT_ROW_TYPES.has(type) ||
            !base.blockId.startsWith(ENTRY_READING) ||
            !isJsonObject(system)
        ) {
            continue;
        }
        const key = nameKey(String(base.fields["name"]));
        const rows = entities.filter(
            (e) =>
                e !== base &&
                e.fields["type"] === type &&
                e.blockId.startsWith(TABLE_READING) &&
                Math.abs(e.provenance.pageIndex - base.provenance.pageIndex) <= VARIANT_PAGE_SPAN &&
                TRAILING_QUALIFIER.test(String(e.fields["name"])) &&
                nameKey(String(e.fields["name"]).replace(TRAILING_QUALIFIER, "")) === key,
        );
        // An entry holding its own row's values (a "Medikit" row beside
        // "Medikit (Advanced)") is an item of its own, not a description.
        if (rows.length === 0 || !isBlank(system["availability"]) || !isBlank(system["weight"])) {
            continue;
        }
        for (const row of rows) {
            const own = row.fields["system"];
            if (!isJsonObject(own)) {
                continue;
            }
            for (const field of VARIANT_PROSE_FIELDS) {
                if (!isBlank(system[field]) && isBlank(own[field])) {
                    own[field] = structuredClone(system[field]) as JsonValue;
                }
            }
        }
        dropped.add(base);
    }
    return entities.filter((e) => !dropped.has(e));
}

/**
 * A critical injury is its effects graded by severity: a headed entry that
 * holds none (prose under a section that names criticals, a worked example)
 * is no critical injury, and is dropped. A critical table is kept whole.
 */
export function withoutUngradedCriticals(entities: readonly Entity[]): Entity[] {
    return entities.filter((e) => {
        const system = e.fields["system"];
        if (
            e.fields["type"] !== "criticalInjury" ||
            !e.blockId.startsWith(ENTRY_READING) ||
            !isJsonObject(system)
        ) {
            return true;
        }
        const effects = system["effects"];
        return isJsonObject(effects) && Object.keys(effects).length > 0;
    });
}

/** What the document defines each name as: its talents, traits and skills, by name. */
function kindsOf(entities: readonly Entity[]): KindOf {
    const kinds = new Map<string, "talent" | "trait" | "skill">();
    for (const e of entities) {
        const type = e.fields["type"];
        if (e.documentType === "Item" && (type === "talent" || type === "trait" || type === "skill")) {
            kinds.set(nameKey(String(e.fields["name"])), type);
        }
    }
    return (name) => kinds.get(nameKey(name)) ?? null;
}

/** Field names that read badly split at their capitals. */
const FIELD_LABELS: Readonly<Record<string, string>> = {
    rof: "Rate of fire",
    psyRating: "Psy rating",
};

/** A field's name as a label: "armourPoints" → "Armour points". */
function fieldLabel(field: string): string {
    const words = FIELD_LABELS[field] ?? field.replace(/(\p{Ll})(\p{Lu})/gu, "$1 $2").toLowerCase();
    return words.charAt(0).toUpperCase() + words.slice(1);
}

/**
 * A value read for a field that no parser could turn into it is kept at the
 * end of the document's description, one labelled paragraph each, so what
 * the page prints is not lost.
 */
export function keepUnparsed(entities: readonly Entity[], line: Line): void {
    for (const e of entities) {
        const system = e.fields["system"];
        if (e.unparsed === undefined || e.unparsed.length === 0 || !isJsonObject(system)) {
            continue;
        }
        const kept = e.unparsed
            .map((u) => {
                const at = u.indexOf(": ");
                const field = at < 0 ? "" : u.slice(0, at);
                const value = (at < 0 ? u : u.slice(at + 2)).trim();
                return `<p><strong>${escapeHtml(fieldLabel(field))}:</strong> ${escapeHtml(value)}</p>`;
            })
            .join("");
        const description = system["description"];
        const own = isJsonObject(description) ? description[line] : undefined;
        if (isJsonObject(own) && typeof own["value"] === "string") {
            own["value"] = `${own["value"]}${kept}`;
        } else {
            system["description"] = {
                ...(isJsonObject(description) ? description : {}),
                [line]: { value: kept, chat: "", summary: "" },
            };
        }
    }
}

/** Fields gear and ammunition both hold: what an item costs, weighs and how it is found. */
const SHARED_PHYSICAL_FIELDS = ["cost", "weight", "availability", "craftsmanship"] as const;

/**
 * A piece of gear named as an ammunition is: one item, read as gear from a
 * table whose caption names several kinds ("Gear, Tools and Ammunition") and
 * as ammunition from its own entry. Its price, weight and availability join
 * the ammunition where that lacks them, and the gear reading goes.
 */
function withoutMixedCaptionGear(entities: readonly Entity[], loads: ReadonlySet<string>): Entity[] {
    const ammunition = new Map<string, Entity>();
    // Only ammunition whose own entry says which weapons load it, or is one shell of a section of shells.
    for (const e of entities) {
        if (e.fields["type"] === "ammunition" && loads.has(nameKey(String(e.fields["name"])))) {
            ammunition.set(singularKey(String(e.fields["name"])), e);
        }
    }
    return entities.filter((e) => {
        if (e.fields["type"] !== "gear") {
            return true;
        }
        const ammo = ammunition.get(singularKey(String(e.fields["name"])));
        const into = ammo?.fields["system"];
        const from = e.fields["system"];
        if (ammo === undefined || !isJsonObject(into) || !isJsonObject(from)) {
            return true;
        }
        for (const key of SHARED_PHYSICAL_FIELDS) {
            const have = into[key];
            const given = from[key];
            const empty =
                have === undefined ||
                have === null ||
                have === "" ||
                (isJsonObject(have) && JSON.stringify(have) === JSON.stringify({}));
            if (empty && given !== undefined) {
                into[key] = given;
            }
        }
        return false;
    });
}

/**
 * An actor's characteristics as printed, or null when it has none: two
 * statblocks of one name that print different characteristics are two
 * creatures (a weaker and a stronger version), not one entity read twice.
 */
function characteristicSignature(e: Entity): string | null {
    if (e.documentType !== "Actor") {
        return null;
    }
    const system = e.fields["system"];
    const characteristics = isJsonObject(system) ? system["characteristics"] : undefined;
    return isJsonObject(characteristics) ? JSON.stringify(characteristics) : null;
}

/**
 * A table row naming an entry without the qualifier its heading sets off by
 * a comma ("Lamp Oil" for the entry "Lamp Oil, Refined") is that entry's
 * row: where nothing else in the pack carries the row's own name and exactly
 * one entry is named "<row>, <qualifier>", the row takes the entry's name and
 * joins it.
 */
export function withShortenedRowsJoined(read: readonly Entity[]): Entity[] {
    const named = new Map<string, Entity[]>();
    for (const e of read) {
        const key = `${e.pack}\u0000${singularKey(String(e.fields["name"]))}`;
        named.set(key, [...(named.get(key) ?? []), e]);
    }
    return read.map((e) => {
        if (!e.blockId.startsWith(TABLE_READING)) {
            return e;
        }
        const name = String(e.fields["name"]);
        if ((named.get(`${e.pack}\u0000${singularKey(name)}`) ?? []).length > 1) {
            return e;
        }
        const prefix = `${name.trim().toLowerCase()}, `;
        const entries = read.filter(
            (o) =>
                o.pack === e.pack &&
                o.blockId.startsWith(ENTRY_READING) &&
                String(o.fields["name"]).trim().toLowerCase().startsWith(prefix),
        );
        // A row may set the qualifier after the name its entry's heading sets
        // it before ("Rosarius (Maccabien)" for "Maccabien Rosarius").
        const reordered = qualifierFirst(name);
        const turned =
            reordered === name
                ? []
                : read.filter(
                      (o) =>
                          o.pack === e.pack &&
                          o.blockId.startsWith(ENTRY_READING) &&
                          nameKey(String(o.fields["name"])) === nameKey(reordered),
                  );
        const entryName =
            entries.length === 1
                ? entries[0]?.fields["name"]
                : turned.length === 1
                  ? turned[0]?.fields["name"]
                  : undefined;
        return typeof entryName === "string" ? { ...e, fields: { ...e.fields, name: entryName } } : e;
    });
}

/** A name with a closing one-word qualifier, read with the qualifier first ("Field (Lathe-pattern)" → "Lathe-pattern Field"). */
export function qualifierFirst(name: string): string {
    const m = /^(?<base>.+?)\s*\((?<qualifier>\p{L}+(?:-\p{L}+)*)\)$/u.exec(name.trim());
    return m?.groups === undefined ? name : `${m.groups["qualifier"]} ${m.groups["base"]}`;
}

export function consolidate(
    read: readonly Entity[],
    descriptions: ReadonlyMap<string, string>,
    prose: ReadonlyMap<string, string>,
    line: Line,
    log: Logger,
    /** Ammunition whose entries say which weapons load them, or that are shells of a section of shells, by name key. */
    loads: ReadonlySet<string> = new Set(),
    /** Headings' names by letters (`headingSpellings`): the spacing a table name's text layer lost. */
    spellings: HeadingSpellings = { names: new Map(), vocabulary: new Set() },
    /** The page of each heading `prose` is keyed by (`headedProsePages`). */
    prosePages: ReadonlyMap<string, number> = new Map(),
): Entity[] {
    const richness = (e: Entity): number => JSON.stringify(e.fields).length;
    const entities = withShortenedRowsJoined(withoutMixedCaptionGear(read, loads));
    // By pack and name, then by printed characteristics: actors of one name
    // whose statblocks differ stay apart. One read without characteristics
    // joins the statblock of its name when there is just one.
    const byName = new Map<string, Map<string | null, Entity[]>>();
    for (const e of entities) {
        const key = `${e.pack}\u0000${singularKey(String(e.fields["name"]))}`;
        const bySignature = byName.get(key) ?? new Map<string | null, Entity[]>();
        const signature = characteristicSignature(e);
        bySignature.set(signature, [...(bySignature.get(signature) ?? []), e]);
        byName.set(key, bySignature);
    }
    const groups: Entity[][] = [];
    for (const bySignature of byName.values()) {
        const loose = bySignature.get(null) ?? [];
        const statblocks = [...bySignature].filter(([signature]) => signature !== null).map(([, g]) => g);
        const [only] = statblocks;
        if (statblocks.length === 1 && only !== undefined) {
            groups.push([...only, ...loose]);
        } else {
            groups.push(...statblocks);
            if (loose.length > 0) {
                groups.push(loose);
            }
        }
    }
    const merged: Entity[] = [];
    for (const group of groups) {
        const [head, ...rest] = [...group].sort((a, b) => richness(b) - richness(a) || a.ordinal - b.ordinal);
        if (head === undefined) {
            continue;
        }
        if (rest.length > 0) {
            log.debug(
                `merged ${group.length} × ${String(head.documentType === "Actor" ? "actor" : (head.fields["type"] ?? head.documentType))} ${JSON.stringify(head.fields["name"])} (pages ${[
                    ...new Set(group.map((e) => e.provenance.pageIndex + 1)),
                ]
                    .sort((a, b) => a - b)
                    .join(", ")}) into ${head.pack}`,
            );
        }
        for (const e of rest) {
            mergeInto(head.fields, e.fields);
        }
        // What any reading could not parse is kept, once.
        const unparsed = [...new Set(group.flatMap((e) => e.unparsed ?? []))];
        if (unparsed.length > 0) {
            head.unparsed = unparsed;
        }
        preferTableBenefit(head, group);
        // A craft's list may count its guns in the plural ("Lamp guns") where
        // another reading prints the weapon's own name ("Lamp gun"): that one.
        if (head.blockId.startsWith(MOUNTED_READING)) {
            const plural = String(head.fields["name"]);
            const single = group
                .map((e) => String(e.fields["name"]))
                .find((n) => n !== plural && nameKey(n) === singularKey(plural));
            if (single !== undefined) {
                head.fields["name"] = single;
            }
        }
        // A statblock is cited by its own entry; a same-named one elsewhere
        // (an illustration) does not move it.
        if (head.documentType === "Item") {
            citeFirstPage(head, group, line);
        }
        merged.push(head);
    }

    // Variants named with their group's label ("Lamp Small", "Lamp Large")
    // are described where headings nearby print the variants' own names
    // ("Small", "Large") — headings no document of the book is named for.
    // A group is two or more items of one pack and page sharing the label,
    // each finding its own heading: a lone name never borrows a heading.
    const named = new Set(merged.map((m) => nameKey(String(m.fields["name"]))));
    const candidates = new Map<string, { entity: Entity; html: string }[]>();
    for (const e of merged) {
        if (e.documentType !== "Item") {
            continue;
        }
        const words = String(e.fields["name"]).trim().split(/\s+/u);
        for (let k = 1; k < words.length; k += 1) {
            const rest = nameKey(words.slice(k).join(" "));
            const page = prosePages.get(rest);
            const html = prose.get(rest);
            if (
                page !== undefined &&
                html !== undefined &&
                !named.has(rest) &&
                Math.abs(page - e.provenance.pageIndex) <= LABELLED_PROSE_REACH
            ) {
                const group = `${e.pack}\u0000${e.provenance.pageIndex}\u0000${nameKey(words.slice(0, k).join(" "))}`;
                candidates.set(group, [...(candidates.get(group) ?? []), { entity: e, html }]);
                break;
            }
        }
    }
    const labelled = new Map<Entity, string>();
    for (const members of candidates.values()) {
        if (members.length >= 2) {
            for (const { entity, html } of members) {
                labelled.set(entity, html);
            }
        }
    }
    const labelledProse = (e: Entity): string | undefined => labelled.get(e);
    for (const e of merged) {
        const system = e.fields["system"];
        const key = nameKey(String(e.fields["name"]));
        // A name whose words a heading of the same letters parts otherwise
        // takes the heading's words.
        // Only a name with a word the prose never prints, and no qualifier of its own.
        const own = String(e.fields["name"]);
        const headed = spellings.names.get(key);
        if (
            headed !== undefined &&
            !/[()]/u.test(own) &&
            wordsOfName(headed) !== wordsOfName(own) &&
            proseWords(own).some((w) => !spellings.vocabulary.has(w))
        ) {
            e.fields["name"] = titleCase(headed);
        }
        const html =
            descriptions.get(key) ??
            (e.documentType === "Item" ? (prose.get(key) ?? labelledProse(e)) : undefined);
        if (html !== undefined && isJsonObject(system) && isBlank(system["description"])) {
            system["description"] = { [line]: { value: html, chat: "", summary: "" } };
        }
    }
    return merged.sort((a, b) => a.ordinal - b.ordinal || byteCompare(a.blockId, b.blockId));
}

/**
 * Infer the document's compendium entities, written in `target`'s structure.
 * The engine never works out which game line a document belongs to: the
 * target is the user's choice of output schema.
 */
export function infer(read: IR, log: Logger, target: TargetSchema): InferResult {
    const ir = withLostLettersRestored(withLigaturesJoined(withoutOverlaidCopies(read)));
    const line = target.line;
    const book = inferBookSlug(ir);
    const numbering = inferPageNumbering(ir);
    log.info(`book "${book}", page offset ${numbering.offset}, target ${line}`);

    const out = new EntityCollector(target, book, numbering, sourceBookLabel(line, inferBookTitle(ir)));
    const descriptions = new Map<string, string>();
    const { tables, unclassified, tableRuns, advancement, tableOrigins, keyed } = extractTables(ir, out, log);
    // A statblock's panel is no running prose: its lines join no entry.
    const numeric = detectNumericGrids(ir);
    // A legal notice is no entry: no rule or item prints a copyright sign in its text.
    const detected = detectEntries(
        ir,
        new Set([...tableRuns, ...numeric.flatMap((g) => g.panelRuns ?? [])]),
        (pageIndex) => out.page(pageIndex),
    ).filter((e) => !e.body.includes("©"));
    log.debug(
        `read: ${ir.pages.length} pages, ${ir.runs.length} text runs, ${ir.pages.filter((p) => !p.hasTextLayer).length} pages without a text layer`,
    );
    const statRows = detectStatRows(ir);
    log.debug(
        `structure: ${detected.length} headed entries (every heading the text holds; only those of a document type become documents), statblocks: ${numeric.length} printed as grids, ${statRows.length} as rows`,
    );
    for (const g of numeric) {
        log.debug(
            `statblock grid p${out.page(g.pageIndex)} ${JSON.stringify(g.name)}: ${g.values.join(" ")}`,
        );
    }
    for (const e of detected) {
        log.debug(
            `entry p${out.page(e.heading.pageIndex)} ${JSON.stringify(e.heading.text)} (${e.heading.size}pt): ${e.fields.length} fields [${e.fields.map(([label]) => label).join(" | ")}], ${e.body.length} characters of prose`,
        );
    }
    const entries = extractEntries(
        withDisciplines(
            splitSubSystemBullets(
                splitModificationLists(
                    splitTalentLists(joinPactGroups(joinFieldHeadings(joinSkillCharacteristics(detected)))),
                ),
            ),
        ),
        out,
        descriptions,
    );
    const grids = extractActors(numeric, statRows, detected, out);
    dropCreatureGear(out.entities);
    extractOriginPaths(detected, runningHeads(ir), out, advancement, tableOrigins, keyed);
    const inline = extractInlineWeapons(detected, out);
    log.info(`inline weapon profiles: ${inline}`);
    fitModifications(out.entities, line, book);
    // Alternative careers take the tables printed with them; the careers they
    // branch from are other documents, named by them.
    const careerStepDef = target.originSteps.find((s) => s.key === target.careerStep);
    const alternatives =
        careerStepDef === undefined
            ? []
            : readAlternativeCareers(detected, advancement, careerStepDef, kindsOf(out.entities));
    const alternativeTables = new Set(alternatives.flatMap((a) => [...a.tables]));
    for (const alt of alternatives) {
        if (careerStepDef === undefined) {
            continue;
        }
        // A career read from the path's own heading is the path itself.
        const same = out.entities.findIndex((e) => {
            const system = e.fields["system"];
            return (
                e.fields["type"] === "originPath" &&
                isJsonObject(system) &&
                system["step"] === target.careerStep &&
                Math.abs(e.provenance.pageIndex - alt.pageIndex) <= ALTERNATIVE_PAGE_REACH &&
                typeof e.fields["name"] === "string" &&
                e.fields["name"].toLowerCase() === cleanName(alt.name).toLowerCase()
            );
        });
        if (same >= 0) {
            out.entities.splice(same, 1);
        }
        addOrigin(out, {
            name: alt.name,
            step: careerStepDef,
            pageIndex: alt.pageIndex,
            description: alt.description,
            grants: alt.grants ?? {},
            modifiers: {},
        });
        const system = out.entities.at(-1)?.fields["system"];
        if (isJsonObject(system)) {
            system["careerAdvancement"] = alt.careerAdvancement;
        }
    }
    // A career's own headings are no documents of their own: the one saying
    // how to take it ("Becoming a <Name>") and its tables' captions.
    for (const alt of alternatives) {
        const name = cleanName(alt.name).toLowerCase();
        const captions = new Set(
            [...alt.tables].map((t) => cleanName(t.heading).toLowerCase()).filter((c) => c.length > 0),
        );
        const own = (e: Entity): boolean => {
            const printed = e.fields["name"];
            const system = e.fields["system"];
            const advancement = isJsonObject(system) ? system["careerAdvancement"] : undefined;
            if (
                typeof printed !== "string" ||
                Math.abs(e.provenance.pageIndex - alt.pageIndex) > ALTERNATIVE_PAGE_REACH ||
                (isJsonObject(advancement) && isJsonObject(advancement["alternativeTo"]))
            ) {
                return false;
            }
            const taking = withoutBecoming(printed);
            return (
                (taking !== printed && cleanName(taking).toLowerCase() === name) ||
                captions.has(cleanName(printed).toLowerCase())
            );
        };
        for (let i = out.entities.length - 1; i >= 0; i--) {
            const e = out.entities[i];
            if (e !== undefined && own(e)) {
                out.entities.splice(i, 1);
            }
        }
    }
    attachCareerAdvancement(
        out.entities.filter((e) => {
            const system = e.fields["system"];
            const advancement = isJsonObject(system) ? system["careerAdvancement"] : undefined;
            return (
                isJsonObject(system) &&
                target.careerStep !== undefined &&
                system["step"] === target.careerStep &&
                !(isJsonObject(advancement) && isJsonObject(advancement["alternativeTo"]))
            );
        }),
        (target.careerStep === undefined ? advancement : [...advancement, ...rankCharts(ir)]).filter(
            (t) => !alternativeTables.has(t),
        ),
        kindsOf(out.entities),
        // Origins of the other steps, whose own advance tables they hold.
        out.entities.filter((e) => {
            const system = e.fields["system"];
            return (
                e.fields["type"] === "originPath" &&
                isJsonObject(system) &&
                target.careerStep !== undefined &&
                system["step"] !== target.careerStep
            );
        }),
    );
    moveContinuingCareers(out.entities, target);
    const consolidated = consolidate(
        out.entities,
        descriptions,
        headedProse(detected),
        line,
        log,
        new Set([...out.usedWith.keys(), ...out.ownEntryAmmunition]),
        headingSpellings(detected),
        headedProsePages(detected),
    );
    const entities = withoutUngradedCriticals(describeVariantRows(consolidated));
    dropWeaponComponents(entities);
    applyHeadedRules(entities, headedRules(detected), line);
    embedNpcItems(entities);
    fillSkillCharacteristics(entities);
    applyDefaultIcons(entities);
    applyIdentifiers(entities);
    applyCuePresets(entities);
    applyCyberneticTypes(entities);
    applyTwoHandedNames(entities, twoHandedNames(ir.runs));
    applyTwoHandedClasses(entities, twoHandedClasses(ir.runs.map((r) => r.text).join(" ")));
    applyAmmunitionWeaponTypes(entities, out.usedWith);
    applyGrenadeTypes(entities);
    applyAmmunitionEffects(entities);
    applyModificationEffects(entities);
    applyFocusSkillCharacteristics(entities);
    applyOriginPrerequisites(entities, target.originSteps);
    applyOrderTests(entities);
    keepUnparsed(entities, line);
    // Last: every pass above reads these fields flat.
    for (const entity of entities) {
        const system = entity.fields["system"];
        if (entity.documentType === "Item" && isJsonObject(system)) {
            variantizeRulesFields(system, line, String(entity.fields["type"]));
            placeEffect(system, String(entity.fields["type"]));
        }
    }
    log.info(
        `entities: ${entities.length} (${out.entities.length - entities.length} duplicates merged; ${entities.filter((e) => e.blockId.startsWith("entry:")).length} read from headed entries), ${out.warnings.length} unparsed cells`,
    );
    const byType = new Map<string, number>();
    for (const entity of entities) {
        const type = String(entity.fields["type"] ?? entity.documentType);
        byType.set(type, (byType.get(type) ?? 0) + 1);
        log.debug(
            `entity p${out.page(entity.provenance.pageIndex)} ${type} ${JSON.stringify(entity.fields["name"] ?? "")} → ${entity.pack} (${entity.blockId})`,
        );
    }
    log.debug(
        `entities by type: ${[...byType]
            .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
            .map(([type, n]) => `${type} ${n}`)
            .join(", ")}`,
    );
    for (const warning of out.warnings) {
        log.debug(`unparsed: ${warning}`);
    }

    return {
        graph: { entities, warnings: out.warnings },
        line,
        book,
        pageNumbering: numbering,
        diagnostics: { tables, unclassifiedTables: unclassified, grids, entries, entities: entities.length },
    };
}
