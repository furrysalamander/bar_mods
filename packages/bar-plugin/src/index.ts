import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { join } from "node:path";
import { Plugin } from "@opencode/plugin";
import {
  assertSafeAttachmentName,
  buildModpack,
  encodeModToOutput,
  sessionWorkspaceKey,
  encodeSingleMod,
  analyzeModContent,
  formatUnitTree,
  listModFilenames,
  listMods,
  readModFile,
  UnitSearchIndex,
  writeModFile,
  type ModSelection,
} from "@bar-mods/shared";

export interface PythonSandboxResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  timedOut?: boolean;
}

export interface BarPluginOptions {
  modsDir: string;
  outputDir: string;
  unitsDir: string;
  barSourceDir: string;
  onModSaved?: (event: { filename: string; description?: string; sessionID?: string }) => void;
  onEncoded?: (event: {
    filename: string;
    b64Filename: string;
    base64: string;
    bsetCommand: string;
    b64Path: string;
    test: boolean;
    sessionID?: string;
  }) => void;
  onModpackBuilt?: (event: {
    result: ReturnType<typeof buildModpack>;
    sessionID?: string;
  }) => void;
  onFileReady?: (event: { sessionID: string; filename: string }) => void;
  volumesRoot?: string;
  runPython?: (input: {
    code: string;
    description: string;
    sessionID?: string;
  }) => Promise<PythonSandboxResult>;
}

function text(value: string) {
  return { content: value };
}

function inputAs<T>(input: unknown): T {
  return input as T;
}

const EMPTY_OBJECT_SCHEMA = {
  type: "object",
  properties: {},
  additionalProperties: false,
} as const;

export function createBarPlugin(options: BarPluginOptions) {
  const unitIndex = new UnitSearchIndex(options.unitsDir);

  return Plugin.define({
    id: "bar-mods",
    async setup(ctx) {
      await ctx.tool.transform((editor) => {
        editor.add({
          name: "search_units",
          description:
            "Search the BAR unit database and return matching unit IDs with faction, category, tier, and subtitle. " +
            "Use this to discover units, then read_unit_file for full stats.",
          input: {
            type: "object",
            properties: {
              query: {
                type: "string",
                description: "Unit name, ID, faction (armada/cortex/legion), category, or keyword.",
              },
              limit: { type: "number", description: "Optional maximum number of results." },
            },
            required: ["query"],
            additionalProperties: false,
          },
          execute: async (raw) => {
            const { query } = inputAs<{ query: string }>(raw);
            const results = unitIndex.search(query, { maxResults: 50, includeContent: false });
            if (!results.length) return text(`No units found matching '${query}'.`);
            const lines = [
              `Found ${results.length} unit(s) matching '${query}'. Use read_unit_file for full details.`,
              "",
            ];
            for (const r of results) {
              const tier = r.tier ? ` [${r.tier}]` : "";
              const subtitle = r.subtitle ? ` — ${r.subtitle}` : "";
              lines.push(
                `${r.unit_id.padEnd(22)} ${r.human_name}${tier}${subtitle} (${r.faction}/${r.category})`,
              );
            }
            return text(lines.join("\n"));
          },
        });

        editor.add({
          name: "read_unit_file",
          description:
            "Read the full markdown wiki data for one or more BAR units. Accepts unit IDs (e.g. armpw) " +
            "or relative paths within the unit data directory.",
          input: {
            type: "object",
            properties: {
              unit_ids: {
                type: "array",
                items: { type: "string" },
                minItems: 1,
                description: "Unit IDs or relative paths to read in one call.",
              },
              unit_id: {
                type: "string",
                description: "Convenience alias for a single unit ID.",
              },
            },
            additionalProperties: false,
          },
          execute: async (raw) => {
            const { unit_ids, unit_id } = inputAs<{ unit_ids?: string[]; unit_id?: string }>(raw);
            const ids = Array.isArray(unit_ids)
              ? unit_ids.filter(Boolean)
              : unit_id
                ? [unit_id]
                : [];
            if (!ids.length) return text("Error: no unit_ids provided.");
            const results = unitIndex.readRawUnits(ids);
            if (results.length === 1) return text(results[0]!.content);
            return text(
              results.map((r) => `=== ${r.label} ===\n${r.content}`).join("\n\n"),
            );
          },
        });

        editor.add({
          name: "list_unit_files",
          description:
            "Browse the unit data directory hierarchy. Empty path lists factions; faction lists categories; " +
            "faction/category lists units.",
          input: {
            type: "object",
            properties: {
              path: {
                type: "string",
                description: "Optional relative path within data/units, e.g. 'armada' or 'armada/bots'.",
              },
            },
            additionalProperties: false,
          },
          execute: async (raw) => {
            const { path = "" } = inputAs<{ path?: string }>(raw);
            try {
              return text(formatUnitTree(unitIndex.listTree(path)));
            } catch (error) {
              return text(`Error: ${error instanceof Error ? error.message : String(error)}`);
            }
          },
        });

        editor.add({
          name: "compare_units",
          description:
            "Compare key stats (Metal, Energy, Build time, Health, Speed, Sight, DPS, Range) of 2–6 BAR units side-by-side.",
          input: {
            type: "object",
            properties: {
              unit_ids: {
                type: "array",
                items: { type: "string" },
                description: "Two to six unit IDs to compare.",
              },
              units: {
                type: "array",
                items: { type: "string" },
                description: "Alias for unit_ids.",
              },
            },
            additionalProperties: false,
          },
          execute: async (raw) => {
            const { unit_ids, units } = inputAs<{ unit_ids?: string[]; units?: string[] }>(raw);
            const ids = Array.isArray(unit_ids) ? unit_ids : Array.isArray(units) ? units : [];
            if (ids.length < 2) {
              return text("Error: need at least 2 unit IDs to compare.");
            }
            return text(unitIndex.compare(ids.slice(0, 6)));
          },
        });

        editor.add({
          name: "list_mods",
          description: "List all available BAR mods in the mods directory.",
          input: EMPTY_OBJECT_SCHEMA,
          execute: async () => {
            const mods = listMods(options.modsDir);
            if (!mods.length) return text("No mods found in the mods directory.");
            return text(
              mods
                .map((m) => `${m.filename}${m.valid ? "" : " (warnings: " + m.warnings.join("; ") + ")"}`)
                .join("\n"),
            );
          },
        });

        editor.add({
          name: "read_mod",
          description: "Read a generated BAR mod .lua file from the mods directory.",
          input: {
            type: "object",
            properties: {
              filename: { type: "string", description: "Filename in mods/, e.g. mega_tank.lua" },
              path: { type: "string", description: "Alias for filename." },
            },
            additionalProperties: false,
          },
          execute: async (raw) => {
            const { filename, path } = inputAs<{ filename?: string; path?: string }>(raw);
            const target = filename ?? path;
            if (!target) return text("Error: filename is required.");
            try {
              return text(readModFile(options.modsDir, target));
            } catch (error) {
              return text(`Error: ${error instanceof Error ? error.message : String(error)}`);
            }
          },
        });

        editor.add({
          name: "validate_mod",
          description:
            "Run lightweight static checks on a Lua mod file in the mods directory or on supplied Lua source.",
          input: {
            type: "object",
            properties: {
              filename: { type: "string", description: "Mod filename in mods/ to validate." },
              content: { type: "string", description: "Raw Lua source to validate instead of a file." },
            },
            additionalProperties: false,
          },
          execute: async (raw) => {
            const { filename, content } = inputAs<{ filename?: string; content?: string }>(raw);
            let source = content;
            let label = "supplied source";
            if (!source && filename) {
              try {
                source = readModFile(options.modsDir, filename);
                label = filename;
              } catch (error) {
                return text(`Error: ${error instanceof Error ? error.message : String(error)}`);
              }
            }
            if (!source) return text("Error: provide filename or content.");
            const result = analyzeModContent(source);
            return text(
              result.valid
                ? `${label}: no warnings detected.`
                : `${label}: ${result.warnings.join("\n")}`,
            );
          },
        });

        editor.add({
          name: "save_mod",
          description:
            "Save or overwrite a generated Lua mod in the shared mods/ directory. Use this when a mod is ready " +
            "so it appears in the web Mod Library and Discord. Do not use return in tweakdefs scripts.",
          input: {
            type: "object",
            properties: {
              filename: {
                type: "string",
                description: "Filename ending in .lua, e.g. mega_tank.lua",
              },
              content: { type: "string", description: "Complete Lua source for the mod." },
              description: {
                type: "string",
                description: "Short human-readable summary of what the mod does.",
              },
            },
            required: ["filename", "content"],
            additionalProperties: false,
          },
          execute: async (raw, context) => {
            const { filename, content, description } = inputAs<{
              filename: string;
              content: string;
              description?: string;
            }>(raw);
            try {
              const finalName = filename.endsWith(".lua") ? filename : `${filename}.lua`;
              const saved = writeModFile(options.modsDir, finalName, content);
              const analysis = analyzeModContent(content);
              options.onModSaved?.({
                filename: finalName,
                description,
                sessionID: context.sessionID,
              });
              const warnings = analysis.warnings.length
                ? `\nWarnings:\n- ${analysis.warnings.join("\n- ")}`
                : "\nValidation: OK";
              return text(`Saved ${finalName} to ${saved}${warnings}`);
            } catch (error) {
              return text(`Error saving mod: ${error instanceof Error ? error.message : String(error)}`);
            }
          },
        });

        editor.add({
          name: "build_modpack",
          description:
            "Combine selected mods into a BAR tweakdefs modpack, write output/modpack.lua and output/modpack.b64, " +
            "and return the !bset tweakdefs command.",
          input: {
            type: "object",
            properties: {
              selections: {
                type: "object",
                description: "Map of mod filename to 'Normal' or 'Test'.",
                additionalProperties: { type: "string", enum: ["Normal", "Test"] },
              },
            },
            required: ["selections"],
            additionalProperties: false,
          },
          execute: async (raw, context) => {
            const { selections } = inputAs<{ selections: ModSelection }>(raw);
            if (!selections || typeof selections !== "object") {
              return text("Error: selections object is required.");
            }
            try {
              const result = buildModpack(options.modsDir, options.outputDir, selections);
              options.onModpackBuilt?.({ result, sessionID: context.sessionID });
              return text(
                [
                  `Built modpack with ${Object.keys(result.selected).length} mod(s).`,
                  `Output: ${result.outputPath} / ${result.b64Path}`,
                  "The modpack files will be attached to the chat. Do not paste the base64 into the response.",
                ].join("\n"),
              );
            } catch (error) {
              return text(`Error building modpack: ${error instanceof Error ? error.message : String(error)}`);
            }
          },
        });

        editor.add({
          name: "encode_mod",
          description: "Encode a single mod as a BAR base64 payload for !bset tweakdefs.",
          input: {
            type: "object",
            properties: {
              filename: { type: "string", description: "Filename in mods/, e.g. mega_tank.lua" },
              path: { type: "string", description: "Alias for filename." },
              test: { type: "boolean", description: "Append test-mode injection when true." },
            },
            additionalProperties: false,
          },
          execute: async (raw, context) => {
            const { filename, path, test } = inputAs<{ filename?: string; path?: string; test?: boolean }>(raw);
            const target = filename ?? path;
            if (!target) return text("Error: filename is required.");
            try {
              const result = encodeModToOutput(options.modsDir, options.outputDir, target, Boolean(test));
              options.onEncoded?.({ ...result, sessionID: context.sessionID });
              return text(
                `Encoded ${result.filename} to ${result.b64Path} (${result.base64.length} base64 chars). ` +
                  "The .b64 file will be attached to the chat by the bot; do not paste the base64 into the message.",
              );
            } catch (error) {
              return text(`Error: ${error instanceof Error ? error.message : String(error)}`);
            }
          },
        });

        editor.add({
          name: "run_python",
          description:
            "Execute Python code in the configured sandbox for calculations, data transforms, or charts. " +
            "Read-only access to /mods and /data/units; writable session workspace. No network.",
          input: {
            type: "object",
            properties: {
              code: { type: "string", description: "Python source code to execute." },
              description: { type: "string", description: "Brief description of what the code does." },
            },
            required: ["code"],
            additionalProperties: false,
          },
          execute: async (raw, context) => {
            const { code, description = "Running Python code" } = inputAs<{ code: string; description?: string }>(raw);
            if (!code?.trim()) return text("Error: no code provided.");
            if (!options.runPython) {
              return text(
                "Python sandbox is not configured in this environment. Use local analysis or the modpack tools instead.",
              );
            }
            try {
              await context.progress({ status: "Running Python sandbox" });
              const result = await options.runPython({
                code,
                description,
                sessionID: context.sessionID,
              });
              const parts = [`Exit code: ${result.exitCode}`];
              if (result.timedOut) parts.push("Execution timed out.");
              if (result.stdout) {
                const stdout =
                  result.stdout.length > 3000
                    ? `${result.stdout.slice(0, 3000)}\n... (truncated)`
                    : result.stdout;
                parts.push(`--- stdout ---\n${stdout}`);
              }
              if (result.stderr) {
                const stderr =
                  result.stderr.length > 1000
                    ? `${result.stderr.slice(0, 1000)}\n... (truncated)`
                    : result.stderr;
                parts.push(`--- stderr ---\n${stderr}`);
              }
              if (!result.stdout && !result.stderr && result.exitCode === 0) parts.push("(no output)");
              return text(parts.join("\n"));
            } catch (error) {
              return text(`Error running Python: ${error instanceof Error ? error.message : String(error)}`);
            }
          },
        });

        editor.add({
          name: "list_session_files",
          description:
            "List files created in this session's Python sandbox workspace (for example charts or analysis output).",
          input: EMPTY_OBJECT_SCHEMA,
          execute: async (_raw, context) => {
            if (!options.volumesRoot) return text("Session workspace is not configured in this environment.");
            const dir = join(options.volumesRoot, sessionWorkspaceKey(String(context.sessionID)));
            if (!existsSync(dir)) return text("No files have been created in this session workspace yet.");
            const entries = readdirSync(dir)
              .filter((name) => !name.startsWith("."))
              .map((name) => {
                try {
                  const stat = statSync(join(dir, name));
                  return stat.isFile() ? `${name} (${stat.size} bytes)` : `${name}/`;
                } catch {
                  return name;
                }
              });
            return text(entries.length ? entries.join("\n") : "(no files)");
          },
        });

        editor.add({
          name: "read_session_file",
          description: "Read a text file from this session's sandbox workspace.",
          input: {
            type: "object",
            properties: {
              filename: { type: "string", description: "Filename in the session workspace, e.g. chart.csv" },
              path: { type: "string", description: "Alias for filename." },
            },
            additionalProperties: false,
          },
          execute: async (raw, context) => {
            if (!options.volumesRoot) return text("Session workspace is not configured in this environment.");
            const { filename, path } = inputAs<{ filename?: string; path?: string }>(raw);
            const target = filename ?? path;
            if (!target) return text("Error: filename is required.");
            try {
              const safe = assertSafeAttachmentName(target);
              const filePath = join(options.volumesRoot, sessionWorkspaceKey(String(context.sessionID)), safe);
              if (!existsSync(filePath)) return text(`File '${safe}' was not found in the session workspace.`);
              const content = readFileSync(filePath, "utf8");
              return text(content.length > 4000 ? `${content.slice(0, 4000)}\n... (truncated)` : content);
            } catch (error) {
              return text(`Error: ${error instanceof Error ? error.message : String(error)}`);
            }
          },
        });

        editor.add({
          name: "send_file",
          description:
            "Attach an existing file from this session's sandbox workspace to the user's chat (Discord attachment / " +
            "web event). Use this for charts, images, data exports, or any generated artifact; never paste base64.",
          input: {
            type: "object",
            properties: {
              filename: { type: "string", description: "Filename in the session workspace, e.g. chart.png" },
              path: { type: "string", description: "Alias for filename." },
              description: { type: "string", description: "Optional caption describing the file." },
            },
            additionalProperties: false,
          },
          execute: async (raw, context) => {
            if (!options.volumesRoot) return text("Session workspace is not configured in this environment.");
            const { filename, path, description } = inputAs<{ filename?: string; path?: string; description?: string }>(raw);
            const target = filename ?? path;
            if (!target) return text("Error: filename is required.");
            try {
              const safe = assertSafeAttachmentName(target);
              const filePath = join(options.volumesRoot, sessionWorkspaceKey(String(context.sessionID)), safe);
              if (!existsSync(filePath)) return text(`File '${safe}' was not found in the session workspace.`);
              options.onFileReady?.({ sessionID: String(context.sessionID), filename: safe });
              return text(`Attached ${safe}${description ? ` (${description})` : ""} to the chat.`);
            } catch (error) {
              return text(`Error: ${error instanceof Error ? error.message : String(error)}`);
            }
          },
        });
      });

      // Touch the first location so obvious configuration errors surface in logs during startup.
      void listModFilenames(options.modsDir);
    },
  });
}
