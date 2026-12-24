import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
  renameSync,
  rmSync,
} from "node:fs";
import { basename, join } from "node:path";
import type { ModInfo } from "./types";

export const SAFE_MOD_FILENAME = /^[a-zA-Z0-9][a-zA-Z0-9_.-]*\.lua$/;

export function assertSafeModFilename(filename: string): string {
  const clean = basename(filename.trim());
  if (!SAFE_MOD_FILENAME.test(clean) || clean.includes("..")) {
    throw new Error(`Invalid mod filename: ${filename}`);
  }
  return clean;
}

export function isVisibleMod(filename: string): boolean {
  return (
    filename.endsWith(".lua") &&
    !filename.endsWith("_test.lua") &&
    !filename.startsWith("modpack") &&
    !filename.startsWith(".")
  );
}

export function listModFilenames(modsDir: string): string[] {
  if (!existsSync(modsDir)) return [];
  return readdirSync(modsDir)
    .filter(isVisibleMod)
    .sort((a, b) => a.localeCompare(b));
}

export function readModFile(modsDir: string, filename: string): string {
  const safe = assertSafeModFilename(filename);
  return readFileSync(join(modsDir, safe), "utf8");
}

export function writeModFile(modsDir: string, filename: string, content: string): string {
  const safe = assertSafeModFilename(filename);
  mkdirSync(modsDir, { recursive: true });
  const target = join(modsDir, safe);
  const tmp = `${target}.tmp-${process.pid}`;
  writeFileSync(tmp, content, "utf8");
  renameSync(tmp, target);
  return target;
}

export function deleteModFile(modsDir: string, filename: string): void {
  const safe = assertSafeModFilename(filename);
  const target = join(modsDir, safe);
  if (existsSync(target)) rmSync(target, { force: true });
}

export function analyzeModContent(content: string): { valid: boolean; warnings: string[] } {
  const warnings: string[] = [];
  if (!content.trim()) {
    return { valid: false, warnings: ["Mod file is empty."] };
  }

  if (/^return\b/m.test(content)) {
    warnings.push("Tweakdefs scripts must not use a top-level return statement.");
  }

  const usesDeepcopy = /\bdeepcopy\s*\(/.test(content);
  const definesDeepcopy = /(?:local\s+)?function\s+deepcopy\s*\(|deepcopy\s*=\s*function/.test(content);
  if (usesDeepcopy && !definesDeepcopy) {
    warnings.push("deepcopy is used but not defined in the file; new-unit mods must include the helper.");
  }

  if (/\bMOD_ADDED_UNITS\b/.test(content) && !usesDeepcopy) {
    warnings.push("MOD_ADDED_UNITS is used without deepcopy; new-unit mods should clone an existing UnitDef.");
  }

  const trimmed = content.replace(/--[^\n]*/g, "").replace(/--\[\[[\s\S]*?\]\]/g, "");
  let parens = 0;
  for (const ch of trimmed) {
    if (ch === "(") parens += 1;
    if (ch === ")") parens -= 1;
    if (parens < 0) break;
  }
  if (parens !== 0) {
    warnings.push("Unbalanced parentheses detected in Lua source.");
  }

  return { valid: warnings.length === 0, warnings };
}

export function getModInfo(
  modsDir: string,
  filename: string,
  meta?: { sourceSessionId?: string; description?: string; createdAt?: number },
): ModInfo {
  const safe = assertSafeModFilename(filename);
  const path = join(modsDir, safe);
  const stat = statSync(path);
  const content = readFileSync(path, "utf8");
  const analysis = analyzeModContent(content);
  return {
    filename: safe,
    name: safe.replace(/\.lua$/, "").replace(/[_-]+/g, " "),
    size: stat.size,
    createdAt: meta?.createdAt ?? stat.birthtimeMs ?? stat.mtimeMs,
    updatedAt: stat.mtimeMs,
    sourceSessionId: meta?.sourceSessionId,
    description: meta?.description,
    valid: analysis.valid,
    warnings: analysis.warnings,
  };
}

export function listMods(
  modsDir: string,
  metaById?: Record<string, { sourceSessionId?: string; description?: string; createdAt?: number }>,
): ModInfo[] {
  const infos: ModInfo[] = [];
  for (const filename of listModFilenames(modsDir)) {
    try {
      infos.push(getModInfo(modsDir, filename, metaById?.[filename]));
    } catch {
      // Ignore transient/unreadable files.
    }
  }
  return infos;
}
