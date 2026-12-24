import { basename } from "node:path";

export function sessionWorkspaceKey(sessionID?: string, fallback = "default"): string {
  return (sessionID ?? fallback).replace(/[^a-zA-Z0-9_.-]/g, "_").slice(0, 60) || fallback;
}

export function assertSafeAttachmentName(filename: string): string {
  const clean = basename(filename.trim());
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(clean) || clean.includes("..")) {
    throw new Error(`Invalid filename: ${filename}`);
  }
  return clean;
}
