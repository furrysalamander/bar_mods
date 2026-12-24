import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { OpenCode } from "@opencode/sdk";
import type { Plugin } from "@opencode/plugin";
import type { ModelSummary } from "@bar-mods/shared";

export interface RuntimePaths {
  /** Root directory exposed as the OpenCode location/workspace. */
  workspaceDir: string;
  modsDir: string;
  outputDir: string;
  unitsDir: string;
  barSourceDir: string;
  dataDir: string;
  databasePath: string;
  agentsFile?: string;
}

export interface RuntimeOptions {
  workspaceDir?: string;
  modsDir?: string;
  outputDir?: string;
  unitsDir?: string;
  barSourceDir?: string;
  dataDir?: string;
  databasePath?: string;
  agentsFile?: string;
  providerID?: string;
  defaultModelId?: string;
  defaultModelName?: string;
  litellmBaseURL?: string;
  litellmApiKey?: string;
  plugins?: ReadonlyArray<Plugin.Plugin>;
  extraConfig?: Record<string, unknown>;
  logLevel?: "trace" | "debug" | "info" | "warn" | "error" | "fatal";
}

export interface RuntimeHandle {
  opencode: Awaited<ReturnType<typeof OpenCode.create>>;
  paths: RuntimePaths;
  providerID: string;
  defaultModel: string;
  configuredModels: ModelSummary[];
  close: () => Promise<void>;
}

export const DEFAULT_PROVIDER_ID = "litellm";
export const DEFAULT_MODEL_ID = "local/qwen";

export function resolvePaths(overrides: Partial<RuntimePaths> & { dataDir?: string } = {}): RuntimePaths {
  const root = resolve(overrides.workspaceDir ?? process.env.BAR_MODS_WORKSPACE ?? process.cwd());
  const dataDir = resolve(overrides.dataDir ?? process.env.BAR_MODS_DATA_DIR ?? join(root, "data-core"));
  const modsDir = resolve(overrides.modsDir ?? process.env.BAR_MODS_DIR ?? join(root, "mods"));
  const outputDir = resolve(overrides.outputDir ?? process.env.BAR_OUTPUT_DIR ?? join(root, "output"));
  const unitsDir = resolve(overrides.unitsDir ?? process.env.UNIT_DATA_DIR ?? join(root, "data", "units"));
  const barSourceDir = resolve(
    overrides.barSourceDir ?? process.env.BAR_SOURCE_DIR ?? join(root, "Beyond-All-Reason"),
  );
  const databasePath = resolve(
    overrides.databasePath ?? process.env.OPENCODE_DATABASE ?? join(dataDir, "opencode.db"),
  );
  return {
    workspaceDir: root,
    modsDir,
    outputDir,
    unitsDir,
    barSourceDir,
    dataDir,
    databasePath,
    agentsFile: overrides.agentsFile,
  };
}

export function configuredModels(providerID: string, defaultModelId: string): ModelSummary[] {
  return [
    {
      providerID,
      id: defaultModelId,
      name: defaultModelId === DEFAULT_MODEL_ID ? "Qwen4 (local)" : defaultModelId,
      contextLimit: 262144,
      outputLimit: 65536,
    },
    {
      providerID,
      id: "cloud/deepseek",
      name: "DeepSeek (cloud · OpenRouter)",
    },
  ];
}

function readTrimmed(path: string): string | undefined {
  try {
    if (!existsSync(path)) return undefined;
    const value = readFileSync(path, "utf8").trim();
    return value || undefined;
  } catch {
    return undefined;
  }
}

export function buildConfigContent(options: {
  providerID?: string;
  defaultModelId?: string;
  defaultModelName?: string;
  litellmBaseURL?: string;
  litellmApiKey?: string;
  agentsFile?: string;
  extraConfig?: Record<string, unknown>;
}): string {
  const providerID = options.providerID ?? DEFAULT_PROVIDER_ID;
  const defaultModelId = options.defaultModelId ?? DEFAULT_MODEL_ID;
  const baseURL =
    options.litellmBaseURL ??
    process.env.LITELLM_BASE_URL ??
    process.env.LITELLM_PROXY_URL ??
    "http://llm-gateway.llm.svc.cluster.local:4000/v1";
  const apiKey =
    options.litellmApiKey ??
    process.env.LITELLM_API_KEY ??
    process.env.LITELLM_PROXY_API_KEY ??
    "";

  const config: Record<string, unknown> = {
    $schema: "https://opencode.ai/config.json",
    model: `${providerID}/${defaultModelId}`,
    default_agent: "build",
    share: "disabled",
    snapshots: false,
    providers: {
      [providerID]: {
        name: "LiteLLM",
        settings: {
          baseURL,
          ...(apiKey ? { apiKey } : {}),
        },
        models: {
          [defaultModelId]: {
            name: options.defaultModelName ?? "Qwen4 (local)",
            limit: { context: 262144, output: 65536 },
          },
          "cloud/deepseek": {
            name: "DeepSeek (cloud)",
          },
        },
      },
    },
    permissions: [{ action: "*", resource: "*", effect: "allow" }],
    watcher: {
      ignore: ["Beyond-All-Reason/**", "data/**"],
    },
    ...(options.agentsFile && existsSync(options.agentsFile) ? { instructions: [options.agentsFile] } : {}),
    ...(options.extraConfig ?? {}),
  };

  return JSON.stringify(config, null, 2);
}

export async function createRuntime(options: RuntimeOptions = {}): Promise<RuntimeHandle> {
  const paths = resolvePaths({
    workspaceDir: options.workspaceDir,
    modsDir: options.modsDir,
    outputDir: options.outputDir,
    unitsDir: options.unitsDir,
    barSourceDir: options.barSourceDir,
    dataDir: options.dataDir,
    databasePath: options.databasePath,
    agentsFile: options.agentsFile,
  });
  mkdirSync(paths.dataDir, { recursive: true });
  mkdirSync(paths.workspaceDir, { recursive: true });
  mkdirSync(paths.modsDir, { recursive: true });
  mkdirSync(paths.outputDir, { recursive: true });

  const providerID = options.providerID ?? DEFAULT_PROVIDER_ID;
  const defaultModelId = options.defaultModelId ?? process.env.BAR_DEFAULT_MODEL ?? DEFAULT_MODEL_ID;
  const content = buildConfigContent({
    providerID,
    defaultModelId,
    defaultModelName: options.defaultModelName,
    litellmBaseURL: options.litellmBaseURL,
    litellmApiKey: options.litellmApiKey,
    agentsFile: paths.agentsFile,
    extraConfig: options.extraConfig,
  });

  const opencode = await OpenCode.create({
    database: { path: paths.databasePath },
    config: {
      content,
      directory: paths.workspaceDir,
      project: true,
    },
    pty: { root: join(paths.dataDir, "pty") },
    events: { persist: true },
    plugins: options.plugins ?? [],
    log: {
      level: options.logLevel ?? (process.env.OPENCODE_LOG_LEVEL as RuntimeOptions["logLevel"]) ?? "warn",
      emit: (entry) => {
        if (entry.level === "error" || entry.level === "fatal" || process.env.BAR_SDK_LOG === "1") {
          console.error(`[opencode] ${entry.level} ${entry.message}`);
        }
      },
    },
  });

  return {
    opencode,
    paths,
    providerID,
    defaultModel: defaultModelId,
    configuredModels: configuredModels(providerID, defaultModelId),
    close: async () => {
      await opencode.close();
    },
  };
}

export function readTextIfExists(path: string): string | undefined {
  return readTrimmed(path);
}
