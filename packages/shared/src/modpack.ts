import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import type { BuildModpackResult, ModSelection, ModSelectionMode } from "./types";
import { assertSafeModFilename, listModFilenames, readModFile } from "./mods";

export const TEST_INJECTION_LOGIC = `
    -- Test Mode Injection
    if MOD_ADDED_UNITS then
        for _, unit_name in ipairs(MOD_ADDED_UNITS) do
            local u = UnitDefs[unit_name]
            if u then
                u.metalcost = 1
                u.energycost = 1
                u.buildtime = 1
            end
        end
        for name, ud in pairs(UnitDefs) do
            if name:find("^armcom") or name:find("^corcom") or name:find("^legcom") then
                if ud.buildoptions then
                    for _, unit_name in ipairs(MOD_ADDED_UNITS) do
                        local already_added = false
                        for i, opt in ipairs(ud.buildoptions) do
                            if opt == unit_name then
                                already_added = true
                                break
                            end
                        end
                        if not already_added then
                            table.insert(ud.buildoptions, unit_name)
                        end
                    end
                end
            end
        end
    end
`;

export function encodeLuaToB64(lua: string): string {
  return Buffer.from(lua, "utf8").toString("base64url");
}

export function composeModpack(
  modsDir: string,
  modSelections: ModSelection,
): { lua: string; selected: ModSelection } {
  const available = new Set(listModFilenames(modsDir));
  const selected: ModSelection = {};
  let combined = "";

  for (const [rawFilename, rawMode] of Object.entries(modSelections)) {
    const filename = assertSafeModFilename(rawFilename);
    const mode: ModSelectionMode = rawMode === "Test" ? "Test" : "Normal";
    if (!available.has(filename)) continue;

    const content = readModFile(modsDir, filename);
    selected[filename] = mode;
    combined += `${"--" + "=".repeat(40)}\n`;
    combined += `-- Source Mod: ${filename} (Mode: ${mode})\n`;
    combined += `${"--" + "=".repeat(40)}\n`;
    combined += "do\n";
    combined += "    local MOD_ADDED_UNITS = {}\n";
    combined += content;
    if (mode === "Test") combined += TEST_INJECTION_LOGIC;
    combined += "\nend\n\n";
  }

  return { lua: combined, selected };
}

export function buildModpack(
  modsDir: string,
  outputDir: string,
  modSelections: ModSelection,
  options: { writeFiles?: boolean } = {},
): BuildModpackResult {
  const { lua, selected } = composeModpack(modsDir, modSelections);
  const b64 = encodeLuaToB64(lua);
  const result: BuildModpackResult = {
    lua,
    b64,
    bsetCommand: `!bset tweakdefs ${b64}`,
    selected,
  };

  if (options.writeFiles !== false) {
    mkdirSync(outputDir, { recursive: true });
    const luaPath = join(outputDir, "modpack.lua");
    const b64Path = join(outputDir, "modpack.b64");
    writeFileSync(luaPath, lua, "utf8");
    writeFileSync(b64Path, b64, "utf8");
    result.outputPath = luaPath;
    result.b64Path = b64Path;
  }

  return result;
}

export function encodeSingleMod(
  modsDir: string,
  filename: string,
  mode: ModSelectionMode = "Normal",
): string {
  const content = readModFile(modsDir, assertSafeModFilename(filename));
  return encodeLuaToB64(content + (mode === "Test" ? TEST_INJECTION_LOGIC : ""));
}


export interface EncodedModResult {
  filename: string;
  b64Filename: string;
  b64Path: string;
  base64: string;
  bsetCommand: string;
  test: boolean;
}

export function encodeModToOutput(
  modsDir: string,
  outputDir: string,
  filename: string,
  test = false,
): EncodedModResult {
  const safe = assertSafeModFilename(filename);
  const content = readModFile(modsDir, safe);
  const lua = content + (test ? TEST_INJECTION_LOGIC : "");
  const base64 = encodeLuaToB64(lua);
  const b64Filename = safe.replace(/\.lua$/, ".b64");
  mkdirSync(outputDir, { recursive: true });
  const b64Path = join(outputDir, b64Filename);
  writeFileSync(b64Path, base64, "utf8");
  return {
    filename: safe,
    b64Filename,
    b64Path,
    base64,
    bsetCommand: `!bset tweakdefs ${base64}`,
    test,
  };
}

export function readExistingCollections(path: string): {
  collections: Record<string, ModSelection>;
  last: string | null;
} {
  try {
    const raw = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
    const last = typeof raw.__last__ === "string" ? raw.__last__ : null;
    const collections: Record<string, ModSelection> = {};
    for (const [key, value] of Object.entries(raw)) {
      if (key === "__last__" || !value || typeof value !== "object" || Array.isArray(value)) continue;
      const selection: ModSelection = {};
      for (const [mod, mode] of Object.entries(value as Record<string, unknown>)) {
        if (mode === "Normal" || mode === "Test") selection[mod] = mode;
      }
      collections[key] = selection;
    }
    return { collections, last };
  } catch {
    return { collections: {}, last: null };
  }
}
