import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  analyzeModContent,
  buildModpack,
  composeModpack,
  encodeLuaToB64,
  UnitSearchIndex,
} from "./index";

const repoRoot = resolve(import.meta.dir, "../../../");

describe("modpack builder", () => {
  test("wraps selected mods and injects test mode logic", () => {
    const dir = mkdtempSync(join(repoRoot, ".tmp-modpack-"));
    const modsDir = join(dir, "mods");
    const outputDir = join(dir, "output");
    try {
      Bun.spawnSync(["mkdir", "-p", modsDir]);
      writeFileSync(
        join(modsDir, "fast_pawn.lua"),
        'for name, ud in pairs(UnitDefs) do\n  if name == "armpw" then ud.speed = ud.speed * 2 end\nend\n',
      );
      const { lua } = composeModpack(modsDir, {
        "fast_pawn.lua": "Test",
        "missing.lua": "Normal",
      });
      expect(lua).toContain("Source Mod: fast_pawn.lua (Mode: Test)");
      expect(lua).toContain("Test Mode Injection");
      expect(lua).not.toContain("missing.lua");
      const result = buildModpack(modsDir, outputDir, { "fast_pawn.lua": "Normal" });
      expect(result.bsetCommand).toBe(`!bset tweakdefs ${result.b64}`);
      expect(result.b64).toBe(encodeLuaToB64(result.lua));
      expect(result.b64).not.toContain("=");
      expect(result.b64).not.toContain("+");
      expect(result.b64).not.toContain("/");
      expect(Object.keys(result.selected)).toEqual(["fast_pawn.lua"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("mod validation", () => {
  test("does not flag returns inside a deepcopy helper", () => {
    const source = `
local function deepcopy(orig)
  if type(orig) ~= "table" then return orig end
  local copy = {}
  for k, v in pairs(orig) do copy[k] = deepcopy(v) end
  return copy
end
for name, ud in pairs(UnitDefs) do end
`;
    expect(analyzeModContent(source).warnings).toEqual([]);
  });

  test("flags an unindented top-level return", () => {
    expect(analyzeModContent("return {}\n").warnings.length).toBeGreaterThan(0);
  });
});

describe("unit search", () => {
  test("finds units and compares stats", () => {
    const index = new UnitSearchIndex(join(repoRoot, "data/units"));
    const results = index.search("pawn", { includeContent: false });
    expect(results.some((unit) => unit.unit_id === "armpw")).toBe(true);
    const table = index.compare(["armpw", "corak"]);
    expect(table).toContain("Pawn");
    expect(table).toContain("Grunt");
    expect(table).toContain("370");
  });
});
