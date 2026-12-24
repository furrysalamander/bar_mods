import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { PythonSandboxResult } from "@bar-mods/bar-plugin";

/**
 * Development-only Python runner for local testing.
 * Never enable this for untrusted Discord users; the production path uses
 * isolated Kubernetes sandbox pods.
 */
export async function runLocalPython(options: {
  code: string;
  description: string;
  sessionID?: string;
  rootDir: string;
  timeoutMs?: number;
}): Promise<PythonSandboxResult> {
  const sessionKey = (options.sessionID ?? "default").replace(/[^a-zA-Z0-9_.-]/g, "_");
  const workspace = join(options.rootDir, "sandbox", sessionKey);
  mkdirSync(workspace, { recursive: true });
  const scriptPath = join(workspace, ".sandbox_script.py");
  writeFileSync(scriptPath, options.code, "utf8");

  const timeoutMs = options.timeoutMs ?? 30_000;
  const proc = Bun.spawn(["python3", scriptPath], {
    cwd: workspace,
    stdout: "pipe",
    stderr: "pipe",
    stdin: "ignore",
    env: {
      ...process.env,
      MODS_DIR: process.env.BAR_MODS_DIR ?? join(options.rootDir, "mods"),
      UNITS_DIR: process.env.UNIT_DATA_DIR ?? join(options.rootDir, "data", "units"),
    },
  });

  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    try {
      proc.kill();
    } catch {
      // ignore
    }
  }, timeoutMs);

  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  clearTimeout(timer);
  return { exitCode, stdout, stderr, timedOut };
}
