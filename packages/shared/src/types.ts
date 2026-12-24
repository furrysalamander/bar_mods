export type ModSelectionMode = "Normal" | "Test";

export type ModSelection = Record<string, ModSelectionMode>;

export interface CollectionsPayload {
  collections: Record<string, ModSelection>;
  last: string | null;
}

export interface ModInfo {
  filename: string;
  name: string;
  size: number;
  createdAt: number;
  updatedAt: number;
  sourceSessionId?: string;
  description?: string;
  valid: boolean;
  warnings: string[];
}

export interface BuildModpackResult {
  lua: string;
  b64: string;
  bsetCommand: string;
  selected: ModSelection;
  outputPath?: string;
  b64Path?: string;
}

export interface ModelSummary {
  providerID: string;
  id: string;
  name: string;
  contextLimit?: number;
  outputLimit?: number;
}

export interface SessionSummary {
  id: string;
  title: string;
  createdAt?: number;
  updatedAt?: number;
  metadata?: Record<string, unknown>;
}

export interface UnitSummary {
  unit_id: string;
  faction: string;
  category: string;
  human_name: string;
  subtitle: string;
  tier: string;
}

export interface UnitReadResult extends UnitSummary {
  content: string;
}

export type ChatMessage =
  | {
      id: string;
      type: "user";
      timestamp?: number;
      text: string;
    }
  | {
      id: string;
      type: "assistant";
      timestamp?: number;
      text: string;
      reasoning: string;
      tools: Array<{
        id?: string;
        name: string;
        state?: string;
        input?: unknown;
        output?: unknown;
      }>;
      finish?: string;
      model?: { providerID: string; id: string };
    }
  | {
      id: string;
      type: "shell";
      timestamp?: number;
      command?: string;
      output?: string;
    }
  | {
      id: string;
      type: "system";
      timestamp?: number;
      text: string;
      subtype?: string;
    };

export interface PendingPermission {
  id: string;
  sessionID: string;
  action: string;
  resources: string[];
  save?: string[];
  message?: string;
  metadata?: Record<string, unknown>;
}

export interface PendingForm {
  id: string;
  sessionID: string;
  title: string;
  fields: Array<{
    key?: string;
    name?: string;
    type?: string;
    title?: string;
    label?: string;
    description?: string;
    required?: boolean;
    options?: Array<{ label?: string; value?: string | boolean | number } | string>;
    [key: string]: unknown;
  }>;
  metadata?: Record<string, unknown>;
}
