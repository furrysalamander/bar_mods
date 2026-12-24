import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import type { CollectionsPayload, ModSelection } from "./types";

export function loadCollections(path: string): CollectionsPayload {
  if (!existsSync(path)) return { collections: {}, last: null };
  try {
    const raw = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
    const last = typeof raw.__last__ === "string" ? raw.__last__ : null;
    const collections: Record<string, ModSelection> = {};
    for (const [name, value] of Object.entries(raw)) {
      if (name === "__last__" || !value || typeof value !== "object" || Array.isArray(value)) continue;
      const selection: ModSelection = {};
      for (const [mod, mode] of Object.entries(value as Record<string, unknown>)) {
        if (mode === "Normal" || mode === "Test") selection[mod] = mode;
      }
      collections[name] = selection;
    }
    return { collections, last };
  } catch {
    return { collections: {}, last: null };
  }
}

export function saveCollections(path: string, payload: CollectionsPayload): void {
  const out: Record<string, unknown> = {};
  for (const [name, selection] of Object.entries(payload.collections)) {
    if (!name || name === "__last__") continue;
    const clean: ModSelection = {};
    for (const [mod, mode] of Object.entries(selection)) {
      if (mode === "Normal" || mode === "Test") clean[mod] = mode;
    }
    out[name] = clean;
  }
  if (payload.last) out.__last__ = payload.last;
  const tmp = `${path}.tmp-${process.pid}`;
  writeFileSync(tmp, `${JSON.stringify(out, null, 4)}\n`, "utf8");
  renameSync(tmp, path);
}
