// SPDX-License-Identifier: AGPL-3.0-or-later
/// <reference lib="webworker" />
import {
    ENGINE_VERSION,
    IR_VERSION,
    type ImageAssets,
    type IR,
    type IrCache,
    type OcrPageStore,
    type OcrWord,
    type ReadDocument,
} from "../src/index.ts";

/**
 * The browser's own file storage (the origin private file system) as the
 * engine's caches. A read document (its IR and image assets) is kept under
 * the engine's cache key, a hash of the PDF's bytes with the engine, IR and
 * OCR versions; so is each page's OCR read. Converting a PDF already read
 * skips extraction and OCR, and a run stopped partway resumes from the pages
 * it had read.
 *
 * A pure optimization, like the CLI's cache directory: output is the same
 * with or without it. Nothing here leaves the machine. Where the browser has
 * no such storage, or it is full, a read misses and a write is dropped.
 */

const ROOT = "pdf-converter-cache";

interface CachedAssetMeta {
    assetId: string;
    ext: string;
    tier: "A" | "B";
    width: number | null;
    height: number | null;
    sourceObjectIds: string[];
}

interface CacheManifest {
    engineVersion: string;
    irVersion: number;
    assets: CachedAssetMeta[];
    placements: ImageAssets["placements"];
}

/** The cache's root directory, or null where the browser has no private file system. */
async function root(): Promise<FileSystemDirectoryHandle | null> {
    try {
        const storage = await navigator.storage.getDirectory();
        return await storage.getDirectoryHandle(ROOT, { create: true });
    } catch {
        return null;
    }
}

async function directory(
    parent: FileSystemDirectoryHandle,
    path: readonly string[],
    create: boolean,
): Promise<FileSystemDirectoryHandle | null> {
    let dir = parent;
    for (const name of path) {
        try {
            dir = await dir.getDirectoryHandle(name, { create });
        } catch {
            return null;
        }
    }
    return dir;
}

async function readBytes(dir: FileSystemDirectoryHandle, name: string): Promise<Uint8Array | null> {
    try {
        const file = await (await dir.getFileHandle(name)).getFile();
        return new Uint8Array(await file.arrayBuffer());
    } catch {
        return null;
    }
}

/** Write a file whole, through a worker's synchronous access handle (the widest-supported write). */
async function writeBytes(dir: FileSystemDirectoryHandle, name: string, bytes: Uint8Array): Promise<void> {
    const handle = await (await dir.getFileHandle(name, { create: true })).createSyncAccessHandle();
    try {
        handle.truncate(0);
        handle.write(bytes, { at: 0 });
        handle.flush();
    } finally {
        handle.close();
    }
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

async function readJson<T>(dir: FileSystemDirectoryHandle, name: string): Promise<T | null> {
    const bytes = await readBytes(dir, name);
    return bytes === null ? null : (JSON.parse(decoder.decode(bytes)) as T);
}

/** The read document (IR and image assets) of each PDF, under its cache key. */
export class OpfsIrCache implements IrCache {
    async read(key: string): Promise<ReadDocument | null> {
        const base = await root();
        const dir = base === null ? null : await directory(base, ["ir", key], false);
        if (dir === null) {
            return null;
        }
        // The manifest is written last, so a document cut off mid-write has none.
        const manifest = await readJson<CacheManifest>(dir, "manifest.json");
        if (
            manifest === null ||
            manifest.engineVersion !== ENGINE_VERSION ||
            manifest.irVersion !== IR_VERSION
        ) {
            return null;
        }
        const ir = await readJson<IR>(dir, "ir.json");
        const assetsDir = await directory(dir, ["assets"], false);
        if (ir === null || assetsDir === null) {
            return null;
        }
        const assets = [];
        for (const meta of manifest.assets) {
            const bytes = await readBytes(assetsDir, `${meta.assetId}.${meta.ext}`);
            if (bytes === null) {
                return null;
            }
            assets.push({ ...meta, bytes, placement: null });
        }
        await markUsed(dir);
        return { ir, assets: { assets, placements: manifest.placements } };
    }

    async write(key: string, value: ReadDocument): Promise<void> {
        try {
            const base = await root();
            const dir = base === null ? null : await directory(base, ["ir", key], true);
            const assetsDir = dir === null ? null : await directory(dir, ["assets"], true);
            if (dir === null || assetsDir === null) {
                return;
            }
            for (const asset of value.assets.assets) {
                await writeBytes(assetsDir, `${asset.assetId}.${asset.ext}`, asset.bytes);
            }
            await writeBytes(dir, "ir.json", encoder.encode(JSON.stringify(value.ir)));
            const manifest: CacheManifest = {
                engineVersion: ENGINE_VERSION,
                irVersion: IR_VERSION,
                assets: value.assets.assets.map((a) => ({
                    assetId: a.assetId,
                    ext: a.ext,
                    tier: a.tier,
                    width: a.width,
                    height: a.height,
                    sourceObjectIds: a.sourceObjectIds,
                })),
                placements: value.assets.placements,
            };
            await writeBytes(dir, "manifest.json", encoder.encode(JSON.stringify(manifest)));
            await markUsed(dir);
        } catch {
            // A full or unavailable store only means the next run reads the PDF again.
        }
    }
}

/** Each page's OCR read, under its cache key: a run stopped partway resumes from them. */
export class OpfsOcrPageStore implements OcrPageStore {
    async read(key: string, pageIndex: number): Promise<OcrWord[] | null> {
        const base = await root();
        const dir = base === null ? null : await directory(base, ["ocr", key], false);
        return dir === null ? null : readJson<OcrWord[]>(dir, `p${String(pageIndex).padStart(5, "0")}.json`);
    }

    async write(key: string, pageIndex: number, words: OcrWord[]): Promise<void> {
        try {
            const base = await root();
            const dir = base === null ? null : await directory(base, ["ocr", key], true);
            if (dir !== null) {
                await writeBytes(
                    dir,
                    `p${String(pageIndex).padStart(5, "0")}.json`,
                    encoder.encode(JSON.stringify(words)),
                );
            }
        } catch {
            // As above: a dropped page is only read again next time.
        }
    }
}

/** When a cached book was last read or written (for evicting the least recently used). */
const USED = "used";

async function markUsed(dir: FileSystemDirectoryHandle): Promise<void> {
    try {
        await writeBytes(dir, USED, encoder.encode(String(Date.now())));
    } catch {
        // Only the eviction order is lost.
    }
}

/** A directory's entries (the DOM typings do not yet declare its async iteration). */
function entriesOf(dir: FileSystemDirectoryHandle): AsyncIterable<[string, FileSystemHandle]> {
    return (dir as unknown as { entries(): AsyncIterable<[string, FileSystemHandle]> }).entries();
}

/** Total bytes of every file under a directory. */
async function sizeOf(dir: FileSystemDirectoryHandle): Promise<number> {
    let total = 0;
    for await (const [, handle] of entriesOf(dir)) {
        if (handle.kind === "file") {
            total += (await (handle as FileSystemFileHandle).getFile()).size;
        } else {
            total += await sizeOf(handle as FileSystemDirectoryHandle);
        }
    }
    return total;
}

interface CachedBook {
    key: string;
    bytes: number;
    used: number;
}

async function cachedBooks(): Promise<CachedBook[]> {
    const base = await root();
    const books = base === null ? null : await directory(base, ["ir"], false);
    if (books === null) {
        return [];
    }
    const out: CachedBook[] = [];
    for await (const [key, handle] of entriesOf(books)) {
        if (handle.kind !== "directory") {
            continue;
        }
        const dir = handle as FileSystemDirectoryHandle;
        const used = Number(decoder.decode((await readBytes(dir, USED)) ?? new Uint8Array())) || 0;
        out.push({ key, bytes: await sizeOf(dir), used });
    }
    return out;
}

/** How many books are cached in this browser, and the space they take. */
export async function cacheSummary(): Promise<{ books: number; bytes: number }> {
    const books = await cachedBooks();
    return { books: books.length, bytes: books.reduce((n, b) => n + b.bytes, 0) };
}

/** Remove every cached book and OCR page. */
export async function clearCache(): Promise<void> {
    try {
        await (await navigator.storage.getDirectory()).removeEntry(ROOT, { recursive: true });
    } catch {
        // Nothing was cached.
    }
}

/** Drop the OCR pages kept for resuming a run: once a run finishes, its books are cached whole. */
export async function clearOcrPages(): Promise<void> {
    const base = await root();
    try {
        await base?.removeEntry("ocr", { recursive: true });
    } catch {
        // None were kept.
    }
}

/** Evict the least recently used books until the cache fits within `limitBytes`. */
export async function enforceLimit(limitBytes: number): Promise<number> {
    const base = await root();
    const books = (await cachedBooks()).sort((a, b) => a.used - b.used);
    let total = books.reduce((n, b) => n + b.bytes, 0);
    let evicted = 0;
    const dir = base === null ? null : await directory(base, ["ir"], false);
    for (const book of books) {
        if (total <= limitBytes || dir === null) {
            break;
        }
        try {
            await dir.removeEntry(book.key, { recursive: true });
            total -= book.bytes;
            evicted += 1;
        } catch {
            // In use elsewhere: try the next.
        }
    }
    return evicted;
}

/** Whether this browser offers the private file system the caches need. */
export async function opfsAvailable(): Promise<boolean> {
    return (await root()) !== null;
}
