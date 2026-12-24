import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { RuntimeHandle } from "@bar-mods/opencode-runtime";
import {
  analyzeModContent,
  buildModpack,
  deleteModFile,
  getModInfo,
  listMods,
  loadCollections,
  saveCollections,
  writeModFile,
  UnitSearchIndex,
  type BuildModpackResult,
  type CollectionsPayload,
  type ModInfo,
  type ModSelection,
  type ModelSummary,
  type PendingForm,
  type PendingPermission,
  type SessionSummary,
  type UnitReadResult,
} from "@bar-mods/shared";
import { loadState, saveState, type CoreState, type ModMeta } from "./state";
import { toChatMessages, toModelSummary, toSessionSummary } from "./convert";

export interface CoreEvent {
  type: string;
  data?: unknown;
  [key: string]: unknown;
}

type EventListener = (event: CoreEvent) => void;

export class BarCore {
  readonly paths;
  private state: CoreState;
  private readonly statePath: string;
  private readonly listeners = new Set<EventListener>();
  private readonly unitIndex: UnitSearchIndex;
  private readonly collectionsPath: string;
  private readonly collectionsSeed?: string;
  private eventLoop?: Promise<void>;
  private closed = false;

  constructor(readonly runtime: RuntimeHandle) {
    this.paths = runtime.paths;
    this.statePath = join(this.paths.dataDir, "core-state.json");
    mkdirSync(this.paths.dataDir, { recursive: true });
    mkdirSync(this.paths.modsDir, { recursive: true });
    mkdirSync(this.paths.outputDir, { recursive: true });
    this.state = loadState(this.statePath);
    this.unitIndex = new UnitSearchIndex(this.paths.unitsDir);
    this.collectionsPath = process.env.BAR_COLLECTIONS_FILE ?? join(this.paths.workspaceDir, "collections.json");
    this.collectionsSeed = process.env.BAR_COLLECTIONS_SEED;
  }

  startEventForwarding(): void {
    if (this.eventLoop) return;
    this.eventLoop = (async () => {
      while (!this.closed) {
        try {
          for await (const event of this.runtime.opencode.events.subscribe()) {
            if (this.closed) break;
            this.broadcast(event as CoreEvent);
          }
        } catch (error) {
          if (!this.closed) {
            console.error("[opencode] event stream error", error);
            await new Promise((resolve) => setTimeout(resolve, 2000));
          }
        }
      }
    })();
  }

  subscribe(listener: EventListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  broadcast(event: CoreEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch (error) {
        console.error("[core] event listener failed", error);
      }
    }
  }

  recordModSaved(event: { filename: string; description?: string; sessionID?: string }): void {
    const existing = this.state.mods[event.filename] ?? {};
    this.state.mods[event.filename] = {
      ...existing,
      sourceSessionId: event.sessionID ?? existing.sourceSessionId,
      description: event.description ?? existing.description,
      createdAt: existing.createdAt ?? Date.now(),
    };
    saveState(this.statePath, this.state);
    try {
      this.broadcast({
        type: "bar.mod.saved",
        data: this.getMod(event.filename),
      });
    } catch {
      // File may have been removed concurrently.
    }
  }

  async close(): Promise<void> {
    this.closed = true;
    await this.runtime.close();
    await this.eventLoop?.catch(() => {});
  }

  // ------------------------------------------------------------------
  // Mods
  // ------------------------------------------------------------------

  listMods(): ModInfo[] {
    const meta: Record<string, ModMeta> = {};
    for (const [filename, entry] of Object.entries(this.state.mods)) {
      meta[filename] = entry;
    }
    return listMods(this.paths.modsDir, meta);
  }

  getMod(filename: string): ModInfo & { content: string } {
    const safeMeta = this.state.mods[filename];
    const info = getModInfo(this.paths.modsDir, filename, safeMeta);
    return { ...info, content: readFileSync(join(this.paths.modsDir, filename), "utf8") };
  }

  saveMod(filename: string, content: string, options: { description?: string; sourceSessionId?: string } = {}): ModInfo & { content: string } {
    const finalName = filename.endsWith(".lua") ? filename : `${filename}.lua`;
    writeModFile(this.paths.modsDir, finalName, content);
    const existing = this.state.mods[finalName] ?? {};
    this.state.mods[finalName] = {
      ...existing,
      description: options.description ?? existing.description,
      sourceSessionId: options.sourceSessionId ?? existing.sourceSessionId,
      createdAt: existing.createdAt ?? Date.now(),
    };
    saveState(this.statePath, this.state);
    const mod = this.getMod(finalName);
    this.broadcast({ type: "bar.mod.saved", data: mod });
    return mod;
  }

  deleteMod(filename: string): void {
    deleteModFile(this.paths.modsDir, filename);
    if (this.state.mods[filename]) {
      delete this.state.mods[filename];
      saveState(this.statePath, this.state);
    }
    this.broadcast({ type: "bar.mod.deleted", data: { filename } });
  }

  getModContent(filename: string): string {
    return readFileSync(join(this.paths.modsDir, filename), "utf8");
  }

  validateMod(content: string): { valid: boolean; warnings: string[] } {
    return analyzeModContent(content);
  }

  // ------------------------------------------------------------------
  // Collections & modpacks
  // ------------------------------------------------------------------

  getCollections(): CollectionsPayload {
    if (!existsSync(this.collectionsPath) && this.collectionsSeed && existsSync(this.collectionsSeed)) {
      return loadCollections(this.collectionsSeed);
    }
    return loadCollections(this.collectionsPath);
  }

  putCollections(payload: CollectionsPayload): CollectionsPayload {
    mkdirSync(dirname(this.collectionsPath), { recursive: true });
    saveCollections(this.collectionsPath, payload);
    return this.getCollections();
  }

  buildModpack(selections: ModSelection): BuildModpackResult {
    return buildModpack(this.paths.modsDir, this.paths.outputDir, selections);
  }

  // ------------------------------------------------------------------
  // Units
  // ------------------------------------------------------------------

  searchUnits(query: string, includeContent = false): UnitReadResult[] {
    return this.unitIndex.search(query, { maxResults: 50, includeContent });
  }

  unitsTree(path = ""): { path: string; directories: string[]; units: string[] } {
    return this.unitIndex.listTree(path);
  }

  readUnits(ids: string[]): UnitReadResult[] {
    return this.unitIndex.readUnits(ids);
  }

  compareUnits(ids: string[]): string {
    return this.unitIndex.compare(ids);
  }

  // ------------------------------------------------------------------
  // Sessions & models
  // ------------------------------------------------------------------

  private location() {
    return { directory: this.paths.workspaceDir };
  }

  async listModels(): Promise<ModelSummary[]> {
    const configured = this.runtime.configuredModels;
    const merged = new Map<string, ModelSummary>();
    for (const model of configured) merged.set(`${model.providerID}/${model.id}`, model);
    try {
      const result = await this.runtime.opencode.model.list({
        location: this.location(),
      } as any);
      const data = Array.isArray((result as any)?.data) ? ((result as any).data as any[]) : [];
      for (const raw of data) {
        const model = toModelSummary(raw);
        if (!model.id) continue;
        // Only expose the configured gateway's models in the workbench; ignore
        // OpenCode's built-in/free catalog unless explicitly configured.
        if (model.providerID !== this.runtime.providerID) continue;
        merged.set(`${model.providerID}/${model.id}`, model);
      }
    } catch (error) {
      console.warn("[core] model discovery failed; using configured models", error);
    }
    return [...merged.values()];
  }

  async listSessions(): Promise<SessionSummary[]> {
    const result = await this.runtime.opencode.sessions.list({
      directory: this.paths.workspaceDir,
      limit: 100,
      order: "desc",
    } as any);
    const data = Array.isArray((result as any)?.data) ? ((result as any).data as any[]) : [];
    return data.map(toSessionSummary);
  }

  async createSession(input: {
    title?: string;
    model?: string;
    metadata?: Record<string, unknown>;
  }): Promise<SessionSummary> {
    const raw = await this.runtime.opencode.sessions.create({
      location: this.location(),
      title: input.title?.trim() || undefined,
      metadata: input.metadata as any,
    });
    if (input.model) await this.switchModel(raw.id, input.model);
    return toSessionSummary(raw);
  }

  async getSession(sessionID: string): Promise<SessionSummary> {
    const raw = await this.runtime.opencode.sessions.get({ sessionID });
    return toSessionSummary(raw);
  }

  async deleteSession(sessionID: string): Promise<void> {
    await this.runtime.opencode.sessions.remove({ sessionID });
  }

  async forkSession(sessionID: string): Promise<SessionSummary> {
    const raw = await this.runtime.opencode.sessions.fork({ sessionID } as any);
    return toSessionSummary(raw);
  }

  async switchModel(sessionID: string, model: string): Promise<void> {
    const { providerID, id } = await this.resolveModelRef(model);
    await this.runtime.opencode.sessions.switchModel({
      sessionID,
      model: { providerID, id } as any,
    });
  }

  private async resolveModelRef(model: string): Promise<{ providerID: string; id: string }> {
    const providerID = this.runtime.providerID;
    if (model.startsWith(`${providerID}/`)) {
      let id = model.slice(providerID.length + 1);
      // Defensive: tolerate accidentally duplicated provider prefixes such as
      // `litellm/litellm/local/qwen` from stale clients.
      while (id.startsWith(`${providerID}/`)) id = id.slice(providerID.length + 1);
      return { providerID, id };
    }
    const models = await this.listModels();
    const exact = models.find((candidate) => `${candidate.providerID}/${candidate.id}` === model);
    if (exact) return { providerID: exact.providerID, id: exact.id };
    // Bare gateway model IDs such as `local/qwen` contain a slash themselves;
    // treat the whole string as the model ID under the configured provider.
    return { providerID, id: model };
  }

  async getMessages(sessionID: string) {
    const raw = await this.runtime.opencode.sessions.context({ sessionID });
    return toChatMessages(raw);
  }

  async prompt(sessionID: string, text: string, options: { model?: string; delivery?: "steer" | "queue" } = {}) {
    if (options.model) await this.switchModel(sessionID, options.model);
    return this.runtime.opencode.sessions.prompt({
      sessionID,
      text,
      ...(options.delivery ? { delivery: options.delivery } : {}),
    } as any);
  }

  async interrupt(sessionID: string): Promise<void> {
    await this.runtime.opencode.sessions.interrupt({ sessionID, resume: false } as any);
  }

  // ------------------------------------------------------------------
  // Permissions & forms
  // ------------------------------------------------------------------

  async listPermissions(sessionID?: string): Promise<PendingPermission[]> {
    try {
      if (sessionID) {
        const list = await this.runtime.opencode.permission.list({ sessionID } as any);
        return (Array.isArray(list) ? list : []).map(toPermission);
      }
      const result = await this.runtime.opencode.permission.request.list({ location: this.location() } as any);
      const data = Array.isArray((result as any)?.data) ? (result as any).data : [];
      return data.map(toPermission);
    } catch {
      return [];
    }
  }

  async replyPermission(sessionID: string, requestID: string, decision: "once" | "always" | "reject", message?: string) {
    await this.runtime.opencode.permission.reply({
      sessionID,
      requestID,
      decision,
      ...(message ? { message } : {}),
    } as any);
  }

  async listForms(sessionID: string): Promise<PendingForm[]> {
    try {
      const list = await this.runtime.opencode.sessions.form.list({ sessionID } as any);
      return (Array.isArray(list) ? list : []).map((form: any) => ({
        id: String(form.id),
        sessionID: String(form.sessionID ?? sessionID),
        title: String(form.title ?? "Input requested"),
        fields: Array.isArray(form.fields) ? form.fields : [],
        metadata: form.metadata,
      }));
    } catch {
      return [];
    }
  }

  async replyForm(sessionID: string, formID: string, answer: Record<string, string | number | boolean | string[]>) {
    await this.runtime.opencode.sessions.form.reply({ sessionID, formID, answer } as any);
  }

  async cancelForm(sessionID: string, formID: string, message?: string) {
    await this.runtime.opencode.sessions.form.cancel({ sessionID, formID, ...(message ? { message } : {}) } as any);
  }
}

function toPermission(raw: any): PendingPermission {
  return {
    id: String(raw.id ?? ""),
    sessionID: String(raw.sessionID ?? ""),
    action: String(raw.action ?? "permission"),
    resources: Array.isArray(raw.resources) ? raw.resources.map(String) : [],
    save: Array.isArray(raw.save) ? raw.save.map(String) : undefined,
    message: typeof raw.message === "string" ? raw.message : undefined,
    metadata: raw.metadata && typeof raw.metadata === "object" ? raw.metadata : undefined,
  };
}

export function ensureParentDir(path: string): void {
  mkdirSync(dirname(path), { recursive: true });
}

export function fileExists(path: string): boolean {
  return existsSync(path);
}
