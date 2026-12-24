import type {
  BuildModpackResult,
  ChatMessage,
  CollectionsPayload,
  ModInfo,
  ModSelection,
  ModelSummary,
  PendingForm,
  PendingPermission,
  SessionSummary,
} from "@bar-mods/shared";

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    ...init,
    headers: {
      ...(init?.body ? { "Content-Type": "application/json" } : {}),
      ...(init?.headers ?? {}),
    },
  });
  const text = await response.text();
  let data: unknown = undefined;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
  }
  if (!response.ok) {
    const message =
      typeof data === "object" && data && "error" in data
        ? String((data as { error: unknown }).error)
        : `HTTP ${response.status}`;
    throw new Error(message);
  }
  return data as T;
}

export const api = {
  health: () => request<{ ok: boolean; workspace: string; defaultModel: string; providerID: string; sandboxMode: string }>("/api/health"),
  config: () =>
    request<{
      defaultModel: string;
      providerID: string;
      configuredModels: ModelSummary[];
    }>("/api/config"),
  models: () => request<{ models: ModelSummary[] }>("/api/models"),
  sessions: () => request<{ sessions: SessionSummary[] }>("/api/sessions"),
  createSession: (input: { title?: string; model?: string }) =>
    request<{ session: SessionSummary }>("/api/sessions", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  deleteSession: (id: string) => request<{ ok: true }>(`/api/sessions/${encodeURIComponent(id)}`, { method: "DELETE" }),
  forkSession: (id: string) =>
    request<{ session: SessionSummary }>(`/api/sessions/${encodeURIComponent(id)}/fork`, { method: "POST" }),
  messages: (id: string) =>
    request<{ messages: ChatMessage[] }>(`/api/sessions/${encodeURIComponent(id)}/messages`),
  prompt: (id: string, body: { text: string; model?: string; delivery?: "steer" | "queue" }) =>
    request<{ ok: true }>(`/api/sessions/${encodeURIComponent(id)}/prompt`, {
      method: "POST",
      body: JSON.stringify(body),
    }),
  interrupt: (id: string) =>
    request<{ ok: true }>(`/api/sessions/${encodeURIComponent(id)}/interrupt`, { method: "POST" }),
  switchModel: (id: string, model: string) =>
    request<{ ok: true }>(`/api/sessions/${encodeURIComponent(id)}/model`, {
      method: "POST",
      body: JSON.stringify({ model }),
    }),
  permissions: (sessionID?: string) =>
    request<{ permissions: PendingPermission[] }>(
      sessionID ? `/api/permissions?sessionID=${encodeURIComponent(sessionID)}` : "/api/permissions",
    ),
  replyPermission: (sessionID: string, requestID: string, decision: "once" | "always" | "reject") =>
    request<{ ok: true }>(
      `/api/sessions/${encodeURIComponent(sessionID)}/permissions/${encodeURIComponent(requestID)}/reply`,
      { method: "POST", body: JSON.stringify({ decision }) },
    ),
  forms: (sessionID: string) =>
    request<{ forms: PendingForm[] }>(`/api/sessions/${encodeURIComponent(sessionID)}/forms`),
  replyForm: (sessionID: string, formID: string, answer: Record<string, string | number | boolean | string[]>) =>
    request<{ ok: true }>(
      `/api/sessions/${encodeURIComponent(sessionID)}/forms/${encodeURIComponent(formID)}/reply`,
      { method: "POST", body: JSON.stringify({ answer }) },
    ),
  mods: () => request<{ mods: ModInfo[] }>("/api/mods"),
  mod: (filename: string) =>
    request<{ mod: ModInfo & { content: string } }>(`/api/mods/${encodeURIComponent(filename)}`),
  saveMod: (filename: string, content: string, description?: string) =>
    request<{ mod: ModInfo & { content: string } }>(`/api/mods/${encodeURIComponent(filename)}`, {
      method: "PUT",
      body: JSON.stringify({ content, description }),
    }),
  deleteMod: (filename: string) =>
    request<{ ok: true }>(`/api/mods/${encodeURIComponent(filename)}`, { method: "DELETE" }),
  encodedMod: (filename: string) =>
    request<{ filename: string; b64: string; bsetCommand: string }>(
      `/api/mods/${encodeURIComponent(filename)}/encoded`,
    ),
  collections: () => request<CollectionsPayload>("/api/collections"),
  saveCollections: (payload: CollectionsPayload) =>
    request<CollectionsPayload>("/api/collections", {
      method: "PUT",
      body: JSON.stringify(payload),
    }),
  buildModpack: (selections: ModSelection) =>
    request<BuildModpackResult>("/api/modpacks/build", {
      method: "POST",
      body: JSON.stringify({ selections }),
    }),
  searchUnits: (q: string) =>
    request<{ units: Array<{ unit_id: string; human_name: string; faction: string; category: string; subtitle: string; tier: string; content: string }> }>(
      `/api/units/search?q=${encodeURIComponent(q)}&content=1`,
    ),
  unitTree: (path = "") =>
    request<{ path: string; directories: string[]; units: string[] }>(
      `/api/units/tree?path=${encodeURIComponent(path)}`,
    ),
  readUnits: (unitIds: string[]) =>
    request<{
      units: Array<{
        unit_id: string;
        human_name: string;
        faction: string;
        category: string;
        subtitle: string;
        tier: string;
        content: string;
      }>;
    }>("/api/units/read", {
      method: "POST",
      body: JSON.stringify({ unit_ids: unitIds }),
    }),
};
