import type {
  BuildModpackResult,
  ChatMessage,
  CollectionsPayload,
  ModInfo,
  PendingForm,
  PendingPermission,
  SessionSummary,
} from "@bar-mods/shared";

export interface CoreEvent {
  type: string;
  data?: any;
  [key: string]: unknown;
}

export class CoreClient {
  constructor(private readonly baseUrl: string) {}

  async request<T>(path: string, init?: RequestInit): Promise<T> {
    const response = await fetch(`${this.baseUrl}${path}`, {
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
          : `Core HTTP ${response.status}`;
      throw new Error(message);
    }
    return data as T;
  }

  health() {
    return this.request<{ ok: boolean }>("/api/health");
  }

  createSession(input: { title?: string; model?: string }) {
    return this.request<{ session: SessionSummary }>("/api/sessions", {
      method: "POST",
      body: JSON.stringify(input),
    });
  }

  listSessions() {
    return this.request<{ sessions: SessionSummary[] }>("/api/sessions");
  }

  prompt(sessionID: string, text: string, model?: string) {
    return this.request<{ ok: true }>(`/api/sessions/${encodeURIComponent(sessionID)}/prompt`, {
      method: "POST",
      body: JSON.stringify({ text, model }),
    });
  }

  interrupt(sessionID: string) {
    return this.request<{ ok: true }>(`/api/sessions/${encodeURIComponent(sessionID)}/interrupt`, {
      method: "POST",
    });
  }

  messages(sessionID: string) {
    return this.request<{ messages: ChatMessage[] }>(
      `/api/sessions/${encodeURIComponent(sessionID)}/messages`,
    );
  }

  mods() {
    return this.request<{ mods: ModInfo[] }>("/api/mods");
  }

  mod(filename: string) {
    return this.request<{ mod: ModInfo & { content: string } }>(
      `/api/mods/${encodeURIComponent(filename)}`,
    );
  }

  collections() {
    return this.request<CollectionsPayload>("/api/collections");
  }

  output(filename: string) {
    return this.request<{ filename: string; content: string }>(
      `/api/output/${encodeURIComponent(filename)}`,
    );
  }

  async sessionFile(sessionID: string, filename: string): Promise<{ buffer: Buffer; contentType: string }> {
    const response = await fetch(
      `${this.baseUrl}/api/sessions/${encodeURIComponent(sessionID)}/files/${encodeURIComponent(filename)}`,
    );
    if (!response.ok) {
      const text = await response.text().catch(() => "");
      throw new Error(`Session file HTTP ${response.status}${text ? `: ${text.slice(0, 200)}` : ""}`);
    }
    return {
      buffer: Buffer.from(await response.arrayBuffer()),
      contentType: response.headers.get("content-type") ?? "application/octet-stream",
    };
  }

  buildModpack(selections: Record<string, "Normal" | "Test">) {
    return this.request<BuildModpackResult>("/api/modpacks/build", {
      method: "POST",
      body: JSON.stringify({ selections }),
    });
  }

  permissions(sessionID: string) {
    return this.request<{ permissions: PendingPermission[] }>(
      `/api/permissions?sessionID=${encodeURIComponent(sessionID)}`,
    );
  }

  replyPermission(sessionID: string, requestID: string, decision: "once" | "always" | "reject") {
    return this.request<{ ok: true }>(
      `/api/sessions/${encodeURIComponent(sessionID)}/permissions/${encodeURIComponent(requestID)}/reply`,
      { method: "POST", body: JSON.stringify({ decision }) },
    );
  }

  forms(sessionID: string) {
    return this.request<{ forms: PendingForm[] }>(
      `/api/sessions/${encodeURIComponent(sessionID)}/forms`,
    );
  }

  replyForm(sessionID: string, formID: string, answer: Record<string, string | number | boolean | string[]>) {
    return this.request<{ ok: true }>(
      `/api/sessions/${encodeURIComponent(sessionID)}/forms/${encodeURIComponent(formID)}/reply`,
      { method: "POST", body: JSON.stringify({ answer }) },
    );
  }

  async *events(signal: AbortSignal): AsyncGenerator<CoreEvent> {
    while (!signal.aborted) {
      try {
        const response = await fetch(`${this.baseUrl}/api/events`, {
          headers: { Accept: "text/event-stream" },
          signal,
        });
        if (!response.ok || !response.body) throw new Error(`SSE HTTP ${response.status}`);
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        while (!signal.aborted) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          let boundary = buffer.indexOf("\n\n");
          while (boundary !== -1) {
            const frame = buffer.slice(0, boundary);
            buffer = buffer.slice(boundary + 2);
            boundary = buffer.indexOf("\n\n");
            const dataLines = frame
              .split(/\r?\n/)
              .filter((line) => line.startsWith("data:"))
              .map((line) => line.slice(5).trim());
            if (!dataLines.length) continue;
            try {
              yield JSON.parse(dataLines.join("\n")) as CoreEvent;
            } catch {
              // ignore bad frame
            }
          }
        }
      } catch (error) {
        if (signal.aborted) return;
        console.error("[bot] core event stream error", error);
        await new Promise((resolve) => setTimeout(resolve, 2000));
      }
    }
  }
}
