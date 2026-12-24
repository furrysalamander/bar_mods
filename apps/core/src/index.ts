import { existsSync, readFileSync, statSync } from "node:fs";
import { resolve, sep } from "node:path";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { createBarPlugin } from "@bar-mods/bar-plugin";
import { createRuntime, resolvePaths } from "@bar-mods/opencode-runtime";
import { kubernetesSandboxFromEnv } from "@bar-mods/sandbox";
import {
  assertSafeAttachmentName,
  encodeLuaToB64,
  sessionWorkspaceKey,
  type CollectionsPayload,
  type ModSelection,
} from "@bar-mods/shared";
import { BarCore } from "./core";
import { runLocalPython } from "./local-sandbox";

export interface CoreServer {
  app: Hono;
  core: BarCore;
  close: () => Promise<void>;
}

export async function createCoreServer(): Promise<CoreServer> {
  const paths = resolvePaths();
  const webDist = resolve(process.env.BAR_WEB_DIST ?? resolve(import.meta.dir, "../../web/dist"));
  const sandboxMode = process.env.BAR_SANDBOX_MODE ?? "disabled";
  const kubernetesSandbox = kubernetesSandboxFromEnv(process.env);
  const sandboxVolumesRoot = process.env.SANDBOX_VOLUMES_ROOT ?? "/sandbox-volumes";

  let coreRef: BarCore | undefined;
  const plugin = createBarPlugin({
    modsDir: paths.modsDir,
    outputDir: paths.outputDir,
    unitsDir: paths.unitsDir,
    barSourceDir: paths.barSourceDir,
    onModSaved: (event) => coreRef?.recordModSaved(event),
    volumesRoot: sandboxVolumesRoot,
    onEncoded: (event) =>
      coreRef?.broadcast({
        type: "bar.mod.encoded",
        data: {
          filename: event.filename,
          b64Filename: event.b64Filename,
          test: event.test,
          sourceSessionId: event.sessionID,
        },
      }),
    onModpackBuilt: (event) =>
      coreRef?.broadcast({
        type: "bar.modpack.built",
        data: {
          sourceSessionId: event.sessionID,
          luaFilename: "modpack.lua",
          b64Filename: "modpack.b64",
          selected: event.result.selected,
        },
      }),
    onFileReady: (event) =>
      coreRef?.broadcast({
        type: "bar.file.attached",
        data: {
          sessionID: event.sessionID,
          sourceSessionId: event.sessionID,
          filename: event.filename,
        },
      }),
    runPython:
      sandboxMode === "local"
        ? (input) =>
            runLocalPython({
              ...input,
              rootDir: paths.workspaceDir,
              timeoutMs: Number(process.env.BAR_SANDBOX_TIMEOUT_MS ?? 30_000),
            })
        : kubernetesSandbox
          ? (input) => kubernetesSandbox.runPython(input)
          : undefined,
  });

  const agentsFile =
    process.env.BAR_AGENTS_FILE ??
    [
      resolve(paths.workspaceDir, "AGENTS.md"),
      resolve(import.meta.dir, "../../../AGENTS.md"),
    ].find((candidate) => existsSync(candidate));

  const runtime = await createRuntime({
    workspaceDir: paths.workspaceDir,
    modsDir: paths.modsDir,
    outputDir: paths.outputDir,
    unitsDir: paths.unitsDir,
    barSourceDir: paths.barSourceDir,
    dataDir: paths.dataDir,
    databasePath: paths.databasePath,
    plugins: [plugin],
    agentsFile,
  });

  const core = new BarCore(runtime);
  coreRef = core;
  core.startEventForwarding();

  const app = new Hono();
  app.use("/api/*", cors({ origin: "*" }));

  app.get("/api/health", (c) =>
    c.json({
      ok: true,
      service: "bar-mods-core",
      workspace: paths.workspaceDir,
      defaultModel: `${runtime.providerID}/${runtime.defaultModel}`,
      provider: runtime.providerID,
      sandboxMode,
    }),
  );

  app.get("/api/config", (c) =>
    c.json({
      workspace: paths.workspaceDir,
      modsDir: paths.modsDir,
      outputDir: paths.outputDir,
      defaultModel: `${runtime.providerID}/${runtime.defaultModel}`,
      providerID: runtime.providerID,
      configuredModels: runtime.configuredModels,
    }),
  );

  // Models
  app.get("/api/models", async (c) => c.json({ models: await core.listModels() }));

  // Sessions
  app.get("/api/sessions", async (c) => c.json({ sessions: await core.listSessions() }));

  app.post("/api/sessions", async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const session = await core.createSession({
      title: typeof body.title === "string" ? body.title : undefined,
      model: typeof body.model === "string" ? body.model : undefined,
      metadata:
        body.metadata && typeof body.metadata === "object" && !Array.isArray(body.metadata)
          ? body.metadata
          : undefined,
    });
    return c.json({ session }, 201);
  });

  app.get("/api/sessions/:id", async (c) => {
    try {
      return c.json({ session: await core.getSession(c.req.param("id")) });
    } catch (error) {
      return c.json({ error: errorMessage(error) }, 404);
    }
  });

  app.delete("/api/sessions/:id", async (c) => {
    try {
      await core.deleteSession(c.req.param("id"));
      return c.json({ ok: true });
    } catch (error) {
      return c.json({ error: errorMessage(error) }, 404);
    }
  });

  app.post("/api/sessions/:id/fork", async (c) => {
    try {
      return c.json({ session: await core.forkSession(c.req.param("id")) }, 201);
    } catch (error) {
      return c.json({ error: errorMessage(error) }, 400);
    }
  });

  app.get("/api/sessions/:id/messages", async (c) => {
    try {
      return c.json({ messages: await core.getMessages(c.req.param("id")) });
    } catch (error) {
      return c.json({ error: errorMessage(error) }, 404);
    }
  });

  app.post("/api/sessions/:id/prompt", async (c) => {
    try {
      const body = await c.req.json();
      const text = typeof body.text === "string" ? body.text : "";
      if (!text.trim()) return c.json({ error: "Prompt text is required" }, 400);
      const result = await core.prompt(c.req.param("id"), text, {
        model: typeof body.model === "string" ? body.model : undefined,
        delivery: body.delivery === "queue" ? "queue" : body.delivery === "steer" ? "steer" : undefined,
      });
      return c.json({ ok: true, inbox: result });
    } catch (error) {
      return c.json({ error: errorMessage(error) }, 400);
    }
  });

  app.post("/api/sessions/:id/interrupt", async (c) => {
    try {
      await core.interrupt(c.req.param("id"));
      return c.json({ ok: true });
    } catch (error) {
      return c.json({ error: errorMessage(error) }, 400);
    }
  });

  app.post("/api/sessions/:id/model", async (c) => {
    try {
      const body = await c.req.json();
      if (typeof body.model !== "string" || !body.model) {
        return c.json({ error: "model is required" }, 400);
      }
      await core.switchModel(c.req.param("id"), body.model);
      return c.json({ ok: true });
    } catch (error) {
      return c.json({ error: errorMessage(error) }, 400);
    }
  });

  // Permissions & forms
  app.get("/api/permissions", async (c) => {
    const sessionID = c.req.query("sessionID") || undefined;
    return c.json({ permissions: await core.listPermissions(sessionID) });
  });

  app.get("/api/sessions/:id/permissions", async (c) =>
    c.json({ permissions: await core.listPermissions(c.req.param("id")) }),
  );

  app.post("/api/sessions/:id/permissions/:requestID/reply", async (c) => {
    try {
      const body = await c.req.json();
      const decision = body.decision === "always" ? "always" : body.decision === "reject" ? "reject" : "once";
      await core.replyPermission(c.req.param("id"), c.req.param("requestID"), decision, body.message);
      return c.json({ ok: true });
    } catch (error) {
      return c.json({ error: errorMessage(error) }, 400);
    }
  });

  app.get("/api/sessions/:id/forms", async (c) =>
    c.json({ forms: await core.listForms(c.req.param("id")) }),
  );

  app.post("/api/sessions/:id/forms/:formID/reply", async (c) => {
    try {
      const body = await c.req.json();
      await core.replyForm(c.req.param("id"), c.req.param("formID"), body.answer ?? {});
      return c.json({ ok: true });
    } catch (error) {
      return c.json({ error: errorMessage(error) }, 400);
    }
  });

  app.post("/api/sessions/:id/forms/:formID/cancel", async (c) => {
    try {
      const body = await c.req.json().catch(() => ({}));
      await core.cancelForm(c.req.param("id"), c.req.param("formID"), body.message);
      return c.json({ ok: true });
    } catch (error) {
      return c.json({ error: errorMessage(error) }, 400);
    }
  });

  // Events
  app.get("/api/events", (c) => {
    const encoder = new TextEncoder();
    let cleanup = () => {};
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        let closed = false;
        const enqueue = (chunk: string) => {
          if (closed) return;
          try {
            controller.enqueue(encoder.encode(chunk));
          } catch {
            closed = true;
          }
        };
        const send = (event: unknown) => {
          const data = JSON.stringify(event);
          enqueue(`event: message\ndata: ${data}\n\n`);
        };
        enqueue(`event: message\ndata: ${JSON.stringify({ type: "server.connected" })}\n\n`);
        const unsubscribe = core.subscribe(send);
        const ping = setInterval(() => enqueue(`: ping\n\n`), 15_000);
        const abort = () => cleanup();
        cleanup = () => {
          if (closed) return;
          closed = true;
          clearInterval(ping);
          unsubscribe();
          c.req.raw.signal.removeEventListener("abort", abort);
          try {
            controller.close();
          } catch {
            // already closed
          }
        };
        if (c.req.raw.signal.aborted) cleanup();
        else c.req.raw.signal.addEventListener("abort", abort);
      },
      cancel() {
        cleanup();
      },
    });
    return new Response(stream, {
      headers: {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no",
      },
    });
  });

  // Mods
  app.get("/api/mods", (c) => c.json({ mods: core.listMods() }));

  app.get("/api/mods/:filename/encoded", (c) => {
    try {
      const filename = assertSafeAttachmentName(c.req.param("filename"));
      const content = core.getModContent(filename);
      const b64 = encodeLuaToB64(content);
      return c.json({ filename, b64, bsetCommand: `!bset tweakdefs ${b64}` });
    } catch (error) {
      return c.json({ error: errorMessage(error) }, 404);
    }
  });

  app.get("/api/mods/:filename", (c) => {
    try {
      return c.json({ mod: core.getMod(c.req.param("filename")) });
    } catch (error) {
      return c.json({ error: errorMessage(error) }, 404);
    }
  });

  app.put("/api/mods/:filename", async (c) => {
    try {
      const body = await c.req.json();
      if (typeof body.content !== "string") return c.json({ error: "content is required" }, 400);
      const mod = core.saveMod(c.req.param("filename"), body.content, {
        description: typeof body.description === "string" ? body.description : undefined,
        sourceSessionId: typeof body.sourceSessionId === "string" ? body.sourceSessionId : undefined,
      });
      return c.json({ mod });
    } catch (error) {
      return c.json({ error: errorMessage(error) }, 400);
    }
  });

  app.delete("/api/mods/:filename", (c) => {
    try {
      core.deleteMod(c.req.param("filename"));
      return c.json({ ok: true });
    } catch (error) {
      return c.json({ error: errorMessage(error) }, 400);
    }
  });

  app.post("/api/mods/validate", async (c) => {
    const body = await c.req.json().catch(() => ({}));
    return c.json(core.validateMod(typeof body.content === "string" ? body.content : ""));
  });

  // Collections & modpacks
  app.get("/api/collections", (c) => c.json(core.getCollections()));

  app.put("/api/collections", async (c) => {
    try {
      const body = (await c.req.json()) as CollectionsPayload;
      if (!body || typeof body !== "object" || !body.collections || typeof body.collections !== "object") {
        return c.json({ error: "collections object is required" }, 400);
      }
      return c.json(core.putCollections(body));
    } catch (error) {
      return c.json({ error: errorMessage(error) }, 400);
    }
  });

  app.post("/api/modpacks/build", async (c) => {
    try {
      const body = await c.req.json();
      const selections = (body?.selections ?? {}) as ModSelection;
      return c.json(core.buildModpack(selections));
    } catch (error) {
      return c.json({ error: errorMessage(error) }, 400);
    }
  });

  // Output artifacts (encoded mods, built modpacks)
  app.get("/api/output/:filename", (c) => {
    try {
      const filename = assertSafeAttachmentName(c.req.param("filename"));
      const filePath = resolve(paths.outputDir, filename);
      if (!existsSync(filePath) || !statSync(filePath).isFile()) {
        return c.json({ error: `Output file not found: ${filename}` }, 404);
      }
      return c.json({ filename, content: readFileSync(filePath, "utf8") });
    } catch (error) {
      return c.json({ error: errorMessage(error) }, 400);
    }
  });

  // Session sandbox workspace files
  app.get("/api/sessions/:id/files/:filename", (c) => {
    try {
      const filename = assertSafeAttachmentName(c.req.param("filename"));
      const key = sessionWorkspaceKey(c.req.param("id"));
      const filePath = resolve(sandboxVolumesRoot, key, filename);
      if (!existsSync(filePath) || !statSync(filePath).isFile()) {
        return c.json({ error: `Session file not found: ${filename}` }, 404);
      }
      return new Response(Bun.file(filePath), {
        headers: { "Cache-Control": "no-store" },
      });
    } catch (error) {
      return c.json({ error: errorMessage(error) }, 400);
    }
  });

  // Units
  app.get("/api/units/search", (c) => {
    const q = c.req.query("q") ?? "";
    const include = c.req.query("content") === "1";
    return c.json({ units: q.trim() ? core.searchUnits(q, include) : [] });
  });

  app.get("/api/units/tree", (c) => {
    try {
      return c.json(core.unitsTree(c.req.query("path") ?? ""));
    } catch (error) {
      return c.json({ error: errorMessage(error) }, 404);
    }
  });

  app.post("/api/units/read", async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const ids = Array.isArray(body.unit_ids) ? body.unit_ids.map(String) : [];
    return c.json({ units: core.readUnits(ids) });
  });

  app.post("/api/units/compare", async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const ids = Array.isArray(body.unit_ids) ? body.unit_ids.map(String) : [];
    if (ids.length < 2) return c.json({ error: "Need at least 2 unit IDs" }, 400);
    return c.json({ table: core.compareUnits(ids) });
  });

  // Static web UI (production build)
  if (existsSync(webDist)) {
    const root = resolve(webDist);
    app.get("*", (c) => {
      const url = new URL(c.req.url);
      let relativePath: string;
      try {
        relativePath = decodeURIComponent(url.pathname).replace(/^\/+/, "");
      } catch {
        relativePath = "";
      }
      const candidate = resolve(root, relativePath || "index.html");
      const safe = candidate === root || candidate.startsWith(root + sep);
      if (safe && existsSync(candidate) && statSync(candidate).isFile()) {
        const isAsset = relativePath.startsWith("assets/");
        return new Response(Bun.file(candidate), {
          headers: {
            "Cache-Control": isAsset ? "public, max-age=31536000, immutable" : "no-store",
          },
        });
      }
      // Missing build assets must not fall back to index.html (that returns HTML
      // with a JS content-type mismatch for stale clients).
      if (relativePath.startsWith("assets/")) return c.text("Not found", 404);
      const index = resolve(root, "index.html");
      if (existsSync(index)) {
        return new Response(Bun.file(index), { headers: { "Cache-Control": "no-store" } });
      }
      return c.text("Web UI not built. Run `bun run build` in apps/web.", 404);
    });
  } else {
    app.get("/", (c) => c.text("BAR Mods core is running. Web UI is not built yet."));
  }

  return {
    app,
    core,
    close: async () => {
      await core.close();
    },
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

if (import.meta.main) {
  const port = Number(process.env.PORT ?? 8787);
  const hostname = process.env.HOST ?? "0.0.0.0";
  const server = await createCoreServer();
  const instance = Bun.serve({ port, hostname, fetch: server.app.fetch, idleTimeout: 120 });
  console.log(`[core] listening on http://${hostname}:${port}`);
  const shutdown = async () => {
    console.log("[core] shutting down");
    instance.stop(true);
    await server.close();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}
