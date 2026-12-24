import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, normalize, relative, resolve, sep } from "node:path";
import type { UnitReadResult, UnitSummary } from "./types";

interface UnitEntry extends UnitSummary {
  filePath: string;
  searchText: string;
}

const MAX_CONTENT = 4000;

function assertInside(baseDir: string, target: string): string {
  const base = resolve(baseDir);
  const resolved = resolve(target);
  if (resolved !== base && !resolved.startsWith(base + sep)) {
    throw new Error("Path traversal is not allowed.");
  }
  return resolved;
}

function humanSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export class UnitSearchIndex {
  private entries: UnitEntry[] = [];
  private loaded = false;

  constructor(private readonly dataDir: string) {}

  load(): void {
    if (this.loaded) return;
    this.loaded = true;
    if (!existsSync(this.dataDir)) return;

    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(full);
        } else if (entry.isFile() && entry.name.endsWith(".md")) {
          const rel = relative(this.dataDir, full).split(sep);
          if (rel.length < 3) continue;
          const faction = rel[0]!;
          const category = rel[1]!;
          const unit_id = entry.name.replace(/\.md$/, "");
          let content = "";
          try {
            content = readFileSync(full, "utf8");
          } catch {
            continue;
          }
          let human_name = unit_id;
          let subtitle = "";
          let tier = "";
          let nameSet = false;
          for (const rawLine of content.split(/\r?\n/)) {
            const line = rawLine.trim();
            if (line.startsWith("# ") && !nameSet) {
              human_name = line.slice(2).trim();
              nameSet = true;
            } else if (line.startsWith("> ")) {
              subtitle = line.slice(2).trim();
            } else if (line.includes("Tier:")) {
              const m = line.match(/\*?\*?Tier:\*?\*?\s*(\S+)/i);
              if (m) tier = m[1]!;
            }
          }
          this.entries.push({
            unit_id,
            faction,
            category,
            human_name,
            subtitle,
            tier,
            filePath: full,
            searchText: `${unit_id} ${human_name} ${subtitle} ${faction} ${category} ${tier} ${content}`.toLowerCase(),
          });
        }
      }
    };
    walk(this.dataDir);
  }

  get unitCount(): number {
    this.load();
    return this.entries.length;
  }

  search(
    query: string,
    options: { maxResults?: number; includeContent?: boolean } = {},
  ): UnitReadResult[] {
    this.load();
    const q = query.trim().toLowerCase();
    if (!q) return [];
    const maxResults = options.maxResults ?? 50;
    const tokens = q.split(/\s+/);
    const scored: Array<{ score: number; entry: UnitEntry }> = [];

    for (const entry of this.entries) {
      let score = 0;
      if (entry.unit_id === q) score += 100;
      else if (entry.unit_id.includes(q)) score += 50;

      const name = entry.human_name.toLowerCase();
      if (name === q) score += 90;
      else if (name.includes(q)) score += 45;

      if (entry.faction === q) score += 30;
      if (entry.category === q) score += 30;

      for (const token of tokens) {
        if (token && entry.searchText.includes(token)) score += 10;
      }

      if (score > 0) scored.push({ score, entry });
    }

    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, maxResults).map(({ entry }) => ({
      unit_id: entry.unit_id,
      faction: entry.faction,
      category: entry.category,
      human_name: entry.human_name,
      subtitle: entry.subtitle,
      tier: entry.tier,
      content: options.includeContent === false ? "" : this.readContent(entry.filePath),
    }));
  }

  private readContent(filePath: string): string {
    try {
      let content = readFileSync(filePath, "utf8");
      if (content.length > MAX_CONTENT) {
        content = `${content.slice(0, MAX_CONTENT)}\n\n... (truncated at ${MAX_CONTENT} chars)`;
      }
      return content;
    } catch {
      return "(file not readable)";
    }
  }

  listTree(relPath = ""): {
    path: string;
    directories: string[];
    units: string[];
  } {
    const clean = relPath.replace(/^\/+|\/+$/g, "");
    const target = assertInside(this.dataDir, join(this.dataDir, normalize(clean || ".")));
    if (!existsSync(target) || !statSync(target).isDirectory()) {
      throw new Error(`Directory not found: ${relPath || "(root)"}`);
    }
    const directories: string[] = [];
    const units: string[] = [];
    for (const entry of readdirSync(target, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.isDirectory()) directories.push(`${entry.name}/`);
      else if (entry.isFile() && entry.name.endsWith(".md")) units.push(entry.name.replace(/\.md$/, ""));
    }
    return { path: clean || "data/units", directories, units };
  }

  readUnits(unitIds: string[]): UnitReadResult[] {
    this.load();
    const results: UnitReadResult[] = [];
    for (const rawId of unitIds) {
      const id = rawId.trim();
      if (!id) continue;
      const found = this.resolveUnit(id);
      if (!found) {
        results.push({
          unit_id: id,
          faction: "?",
          category: "?",
          human_name: id,
          subtitle: "",
          tier: "",
          content: `Unit '${id}' not found in the unit data directory.`,
        });
        continue;
      }
      results.push({
        unit_id: found.unit_id,
        faction: found.faction,
        category: found.category,
        human_name: found.human_name,
        subtitle: found.subtitle,
        tier: found.tier,
        content: this.readContent(found.filePath),
      });
    }
    return results;
  }

  readRawUnits(unitIds: string[]): Array<{ label: string; content: string }> {
    this.load();
    const out: Array<{ label: string; content: string }> = [];
    for (const rawId of unitIds) {
      const id = rawId.trim();
      if (!id) continue;
      const path = this.resolvePath(id);
      if (!path) {
        out.push({ label: id, content: `Unit '${id}' not found in the unit data directory.` });
        continue;
      }
      let content = "";
      try {
        content = readFileSync(path, "utf8");
      } catch (error) {
        content = `Error reading unit file: ${String(error)}`;
      }
      if (content.length > MAX_CONTENT) {
        content = `${content.slice(0, MAX_CONTENT)}\n\n... (truncated at ${MAX_CONTENT} chars)`;
      }
      out.push({ label: id, content });
    }
    return out;
  }

  compare(unitIds: string[]): string {
    this.load();
    const ids = unitIds.slice(0, 6);
    const statKeys = ["Metal", "Energy", "Build time", "Health", "Speed", "Sight", "DPS", "Range"];
    const rows: Array<Record<string, string>> = [];
    const missing: string[] = [];

    for (const id of ids) {
      const entry = this.resolveUnit(id);
      if (!entry) {
        missing.push(id);
        continue;
      }
      let content = "";
      try {
        content = readFileSync(entry.filePath, "utf8");
      } catch {
        missing.push(id);
        continue;
      }
      const stats: Record<string, string> = {};
      for (const rawLine of content.split(/\r?\n/)) {
        if (!rawLine.includes("|")) continue;
        const cells = rawLine.split("|").map((cell) => cell.trim());
        if (cells.length < 3) continue;
        const label = cells[1] ?? "";
        const valueCell = cells[2] ?? "";
        const key = statKeys.find((stat) => stat.toLowerCase() === label.toLowerCase());
        if (!key) continue;
        const m = valueCell.match(/^([\d,.]+)/);
        stats[key] = m ? m[1]! : valueCell.slice(0, 20);
      }
      rows.push({
        id: entry.unit_id,
        name: entry.human_name,
        faction: entry.faction,
        category: entry.category,
        ...stats,
      });
    }

    if (rows.length === 0) return `None of the specified units were found: ${missing.join(", ")}`;
    const lines: string[] = [];
    if (missing.length) lines.push(`Units not found: ${missing.join(", ")}\n`);
    lines.push(`| Stat | ${rows.map((row) => row.name).join(" | ")} |`);
    lines.push(`|------|${rows.map(() => "------").join("|")}|`);
    lines.push(`| **ID** | ${rows.map((row) => row.id).join(" | ")} |`);
    lines.push(`| **Faction** | ${rows.map((row) => row.faction).join(" | ")} |`);
    lines.push(`| **Category** | ${rows.map((row) => row.category).join(" | ")} |`);
    for (const stat of statKeys) {
      lines.push(`| **${stat}** | ${rows.map((row) => row[stat] ?? "—").join(" | ")} |`);
    }
    return lines.join("\n");
  }

  private resolvePath(unitId: string): string | null {
    const base = resolve(this.dataDir);
    const withSlash = unitId.replace(/^\/+|\/+$/g, "");
    if (withSlash.includes("/")) {
      const candidate = assertInside(base, join(base, `${withSlash}.md`));
      if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
    }
    const found = this.entries.find((entry) => entry.unit_id === withSlash);
    if (found) return found.filePath;
    // Fall back to filesystem scan in case the index was not populated yet.
    for (const entry of this.walkFiles(base)) {
      if (entry.endsWith(`/${withSlash}.md`) || entry.endsWith(`\\${withSlash}.md`)) return entry;
    }
    return null;
  }

  private walkFiles(dir: string): string[] {
    if (!existsSync(dir)) return [];
    const files: string[] = [];
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) files.push(...this.walkFiles(full));
      else if (entry.isFile() && entry.name.endsWith(".md")) files.push(full);
    }
    return files;
  }

  private resolveUnit(unitId: string): UnitEntry | null {
    this.load();
    const clean = unitId.replace(/^\/+|\/+$/g, "");
    const exact = this.entries.find((entry) => entry.unit_id === clean);
    if (exact) return exact;
    if (clean.includes("/")) {
      const path = this.resolvePath(clean);
      if (path) {
        return this.entries.find((entry) => entry.filePath === path) ?? null;
      }
    }
    return null;
  }
}

export function formatUnitTree(tree: { path: string; directories: string[]; units: string[] }): string {
  const lines = [`Contents of ${tree.path}:`, ""];
  if (tree.directories.length) {
    lines.push("Directories:");
    lines.push(...tree.directories.map((d) => `  [dir] ${d}`));
  }
  if (tree.units.length) {
    if (tree.directories.length) lines.push("");
    lines.push("Units:");
    lines.push(...tree.units.map((u) => `  - ${u}`));
  }
  if (!tree.directories.length && !tree.units.length) lines.push("(empty)");
  return lines.join("\n");
}

export { humanSize };
