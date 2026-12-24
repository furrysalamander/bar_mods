import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";

export interface ModMeta {
  sourceSessionId?: string;
  description?: string;
  createdAt?: number;
}

export interface CoreState {
  mods: Record<string, ModMeta>;
}

export function loadState(path: string): CoreState {
  if (!existsSync(path)) return { mods: {} };
  try {
    const raw = JSON.parse(readFileSync(path, "utf8")) as Partial<CoreState>;
    return { mods: raw.mods && typeof raw.mods === "object" ? raw.mods : {} };
  } catch {
    return { mods: {} };
  }
}

export function saveState(path: string, state: CoreState): void {
  const tmp = `${path}.tmp-${process.pid}`;
  writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`, "utf8");
  renameSync(tmp, path);
}
