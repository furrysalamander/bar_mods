import type { ChatMessage, ModelSummary, SessionSummary } from "@bar-mods/shared";

export function toSessionSummary(raw: any): SessionSummary {
  const metadata =
    raw?.metadata && typeof raw.metadata === "object" && !Array.isArray(raw.metadata)
      ? (raw.metadata as Record<string, unknown>)
      : undefined;
  return {
    id: String(raw.id),
    title: typeof raw.title === "string" && raw.title.trim() ? raw.title : "Untitled session",
    createdAt: raw.time?.created,
    updatedAt: raw.time?.updated,
    metadata,
  };
}

export function toModelSummary(raw: any): ModelSummary {
  return {
    providerID: String(raw.providerID ?? "litellm"),
    id: String(raw.id ?? raw.modelID ?? ""),
    name: String(raw.name ?? raw.id ?? raw.modelID ?? "Model"),
    contextLimit: raw.limit?.context,
    outputLimit: raw.limit?.output,
  };
}

export function toChatMessages(rawMessages: unknown): ChatMessage[] {
  if (!Array.isArray(rawMessages)) return [];
  const out: ChatMessage[] = [];
  for (const item of rawMessages as any[]) {
    if (!item || typeof item !== "object") continue;
    const id = String(item.id ?? crypto.randomUUID());
    const timestamp = item.time?.created;
    switch (item.type) {
      case "user": {
        out.push({ id, type: "user", timestamp, text: String(item.text ?? "") });
        break;
      }
      case "assistant": {
        const textParts: string[] = [];
        const reasoningParts: string[] = [];
        const tools: Array<{
          id?: string;
          name: string;
          state?: string;
          input?: unknown;
          output?: unknown;
        }> = [];
        for (const part of Array.isArray(item.content) ? item.content : []) {
          if (!part || typeof part !== "object") continue;
          if (part.type === "text" && typeof part.text === "string") {
            textParts.push(part.text);
          } else if (part.type === "reasoning" && typeof part.text === "string") {
            reasoningParts.push(part.text);
          } else if (part.type === "tool") {
            const state = part.state ?? {};
            const content = state.content ?? state.output;
            let output: unknown = content;
            if (Array.isArray(content)) {
              output = content
                .map((c: any) => (typeof c?.text === "string" ? c.text : JSON.stringify(c)))
                .join("\n");
            }
            tools.push({
              id: part.id,
              name: String(part.name ?? "tool"),
              state: typeof state.status === "string" ? state.status : part.executed ? "completed" : undefined,
              input: state.input,
              output: output ?? state.error,
            });
          }
        }
        out.push({
          id,
          type: "assistant",
          timestamp,
          text: textParts.join("\n"),
          reasoning: reasoningParts.join("\n"),
          tools,
          finish: item.finish,
          model: item.model
            ? { providerID: String(item.model.providerID ?? ""), id: String(item.model.id ?? "") }
            : undefined,
        });
        break;
      }
      case "shell": {
        out.push({
          id,
          type: "shell",
          timestamp,
          command: typeof item.command === "string" ? item.command : undefined,
          output:
            typeof item.output?.output === "string"
              ? item.output.output
              : typeof item.output === "string"
                ? item.output
                : undefined,
        });
        break;
      }
      case "system":
      case "synthetic": {
        if (typeof item.text === "string" && item.text.trim()) {
          out.push({
            id,
            type: "system",
            timestamp,
            text: item.text,
            subtype: item.type === "synthetic" ? "synthetic" : item.description,
          });
        }
        break;
      }
      case "compaction": {
        out.push({
          id,
          type: "system",
          timestamp,
          text: `Context compaction (${item.status ?? "unknown"})${item.summary ? `: ${item.summary}` : ""}`,
          subtype: "compaction",
        });
        break;
      }
      case "idle": {
        if (item.outcome === "failed" && item.error) {
          out.push({
            id,
            type: "system",
            timestamp,
            text: `Session failed: ${JSON.stringify(item.error)}`,
            subtype: "error",
          });
        }
        break;
      }
      default:
        break;
    }
  }
  return out;
}
