import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { sessionWorkspaceKey } from "@bar-mods/shared";

export interface PythonSandboxResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  timedOut?: boolean;
}

export interface KubernetesSandboxOptions {
  namespace: string;
  image: string;
  /** PVC mounted into the core pod at volumesRoot; per-session subdirectories are mounted as /workspace. */
  volumesClaim: string;
  volumesRoot: string;
  modsClaim?: string;
  unitsClaim?: string;
  timeoutMs?: number;
  memoryLimit?: string;
  cpuLimit?: string;
  nodeSelector?: Record<string, string>;
}

interface KubeTarget {
  server: string;
  ca?: Buffer;
  cert?: Buffer;
  key?: Buffer;
  token?: string;
  namespace: string;
}

function decodeMaybeBase64(value: unknown): Buffer | undefined {
  if (typeof value !== "string" || !value) return undefined;
  try {
    return Buffer.from(value, "base64");
  } catch {
    return undefined;
  }
}

function loadKubeTarget(defaultNamespace: string): KubeTarget {
  const host = process.env.KUBERNETES_SERVICE_HOST;
  const port = process.env.KUBERNETES_SERVICE_PORT ?? "443";
  if (host) {
    const saDir = process.env.KUBERNETES_SERVICE_ACCOUNT_DIR ?? "/var/run/secrets/kubernetes.io/serviceaccount";
    const token = readFileSync(join(saDir, "token"), "utf8").trim();
    const ca = readFileSync(join(saDir, "ca.crt"));
    const namespace = existsSync(join(saDir, "namespace"))
      ? readFileSync(join(saDir, "namespace"), "utf8").trim()
      : defaultNamespace;
    return { server: `https://${host}:${port}`, ca, token, namespace };
  }

  // Development fallback: read the current kubectl config.
  const proc = Bun.spawnSync(["kubectl", "config", "view", "--raw", "-o", "json"], {
    stdout: "pipe",
    stderr: "pipe",
  });
  if (proc.exitCode !== 0) {
    throw new Error("Kubernetes sandbox: not in-cluster and could not read kubectl config");
  }
  const config = JSON.parse(proc.stdout.toString()) as any;
  const current = config["current-context"];
  const context = (config.contexts ?? []).find((item: any) => item.name === current)?.context;
  const cluster = (config.clusters ?? []).find((item: any) => item.name === context?.cluster)?.cluster;
  const user = (config.users ?? []).find((item: any) => item.name === context?.user)?.user;
  if (!cluster?.server) throw new Error("Kubernetes sandbox: no cluster in kubeconfig");
  return {
    server: cluster.server,
    ca: decodeMaybeBase64(cluster["certificate-authority-data"]) ?? undefined,
    cert: decodeMaybeBase64(user?.["client-certificate-data"]) ?? undefined,
    key: decodeMaybeBase64(user?.["client-key-data"]) ?? undefined,
    token: typeof user?.token === "string" ? user.token : undefined,
    namespace: context?.namespace ?? defaultNamespace,
  };
}

export class KubernetesSandbox {
  private readonly target: KubeTarget;
  private readonly namespace: string;

  constructor(private readonly options: KubernetesSandboxOptions) {
    this.target = loadKubeTarget(options.namespace);
    this.namespace = options.namespace || this.target.namespace;
  }

  private async request<T = any>(
    method: string,
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ): Promise<T> {
    const tls: Record<string, unknown> = {};
    if (this.target.ca) tls.ca = this.target.ca;
    if (this.target.cert) tls.cert = this.target.cert;
    if (this.target.key) tls.key = this.target.key;
    const finalHeaders: Record<string, string> = {
      Accept: "application/json",
      ...headers,
    };
    if (this.target.token) finalHeaders.Authorization = `Bearer ${this.target.token}`;
    if (body !== undefined) finalHeaders["Content-Type"] = "application/json";
    const response = await fetch(`${this.target.server}${path}`, {
      method,
      headers: finalHeaders,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      tls,
    } as any);
    const text = await response.text();
    if (!response.ok) {
      throw new Error(`Kubernetes ${method} ${path} failed (${response.status}): ${text.slice(0, 400)}`);
    }
    if (!text) return undefined as T;
    const contentType = response.headers.get("content-type") ?? "";
    if (!contentType.includes("json")) return text as unknown as T;
    try {
      return JSON.parse(text) as T;
    } catch {
      return text as unknown as T;
    }
  }

  async runPython(input: {
    code: string;
    description: string;
    sessionID?: string;
  }): Promise<PythonSandboxResult> {
    const sessionKey = sessionWorkspaceKey(input.sessionID);
    const sessionDir = join(this.options.volumesRoot, sessionKey);
    mkdirSync(sessionDir, { recursive: true });
    chmodSync(sessionDir, 0o777);
    const scriptPath = join(sessionDir, ".sandbox_script.py");
    writeFileSync(scriptPath, input.code, "utf8");
    chmodSync(scriptPath, 0o644);

    const timeoutMs = this.options.timeoutMs ?? 30_000;
    const container: any = {
      name: "sandbox",
      image: this.options.image,
      imagePullPolicy: "IfNotPresent",
      command: ["python3", "/workspace/.sandbox_script.py"],
      workingDir: "/workspace",
      resources: {
        requests: { cpu: "50m", memory: "128Mi" },
        limits: {
          cpu: this.options.cpuLimit ?? "500m",
          memory: this.options.memoryLimit ?? "256Mi",
        },
      },
      securityContext: {
        runAsNonRoot: true,
        runAsUser: 1000,
        runAsGroup: 1000,
        allowPrivilegeEscalation: false,
        capabilities: { drop: ["ALL"] },
      },
      volumeMounts: [
        { name: "workspace", mountPath: "/workspace", subPath: sessionKey },
        ...(this.options.modsClaim ? [{ name: "mods", mountPath: "/mods", readOnly: true }] : []),
        ...(this.options.unitsClaim ? [{ name: "units", mountPath: "/data/units", readOnly: true }] : []),
      ],
    };

    const volumes: any[] = [
      { name: "workspace", persistentVolumeClaim: { claimName: this.options.volumesClaim } },
      ...(this.options.modsClaim
        ? [{ name: "mods", persistentVolumeClaim: { claimName: this.options.modsClaim } }]
        : []),
      ...(this.options.unitsClaim
        ? [{ name: "units", persistentVolumeClaim: { claimName: this.options.unitsClaim } }]
        : []),
    ];

    const podBody: any = {
      apiVersion: "v1",
      kind: "Pod",
      metadata: {
        generateName: "bar-sandbox-",
        labels: {
          "app.kubernetes.io/name": "bar-mods-sandbox",
          "app.kubernetes.io/managed-by": "bar-mods-core",
          "bar-mods/session": sessionKey,
        },
      },
      spec: {
        restartPolicy: "Never",
        terminationGracePeriodSeconds: 0,
        automountServiceAccountToken: false,
        activeDeadlineSeconds: Math.ceil(timeoutMs / 1000) + 15,
        ...(this.options.nodeSelector ? { nodeSelector: this.options.nodeSelector } : {}),
        securityContext: { fsGroup: 1000 },
        containers: [container],
        volumes,
      },
    };

    const created = await this.request<any>(
      "POST",
      `/api/v1/namespaces/${encodeURIComponent(this.namespace)}/pods`,
      podBody,
    );
    const podName = created?.metadata?.name;
    if (!podName) throw new Error("Kubernetes did not return a Pod name");

    let timedOut = false;
    let exitCode = 1;
    let phase = "";
    const deadline = Date.now() + timeoutMs;

    try {
      while (Date.now() <= deadline) {
        await new Promise((resolve) => setTimeout(resolve, 500));
        let pod: any;
        try {
          pod = await this.request<any>(
            "GET",
            `/api/v1/namespaces/${encodeURIComponent(this.namespace)}/pods/${encodeURIComponent(podName)}`,
          );
        } catch {
          continue;
        }
        phase = String(pod?.status?.phase ?? "");
        if (phase === "Succeeded") {
          exitCode = 0;
          break;
        }
        if (phase === "Failed") {
          const terminated = pod?.status?.containerStatuses?.[0]?.state?.terminated;
          exitCode = typeof terminated?.exitCode === "number" ? terminated.exitCode : 1;
          break;
        }
      }

      if (phase !== "Succeeded" && phase !== "Failed") {
        timedOut = true;
        exitCode = 137;
      }

      let stdout = "";
      let stderr = "";
      try {
        stdout = await this.request<string>(
          "GET",
          `/api/v1/namespaces/${encodeURIComponent(this.namespace)}/pods/${encodeURIComponent(podName)}/log?container=sandbox`,
          undefined,
          { Accept: "*/*" },
        );
        if (typeof stdout !== "string") stdout = String(stdout ?? "");
      } catch (error) {
        stderr = `Could not read sandbox logs: ${error instanceof Error ? error.message : String(error)}`;
      }

      if (timedOut) {
        return {
          exitCode,
          stdout,
          stderr: stderr || `Sandbox timed out after ${Math.round(timeoutMs / 1000)}s`,
          timedOut: true,
        };
      }

      return { exitCode, stdout, stderr, timedOut: false };
    } finally {
      try {
        await this.request(
          "DELETE",
          `/api/v1/namespaces/${encodeURIComponent(this.namespace)}/pods/${encodeURIComponent(podName)}?gracePeriodSeconds=0`,
        );
      } catch {
        // Best-effort cleanup.
      }
    }
  }
}

export function kubernetesSandboxFromEnv(env: NodeJS.ProcessEnv = process.env): KubernetesSandbox | undefined {
  if ((env.BAR_SANDBOX_MODE ?? "disabled") !== "kubernetes") return undefined;
  const namespace = env.SANDBOX_NAMESPACE ?? env.POD_NAMESPACE ?? "bar-mods";
  const image = env.SANDBOX_IMAGE ?? "ghcr.io/furrysalamander/bar-python-sandbox:latest";
  const volumesClaim = env.SANDBOX_VOLUMES_PVC ?? "bar-mods-volumes";
  const volumesRoot = env.SANDBOX_VOLUMES_ROOT ?? "/sandbox-volumes";
  const nodeSelector = env.SANDBOX_NODE ? { "kubernetes.io/hostname": env.SANDBOX_NODE } : undefined;
  return new KubernetesSandbox({
    namespace,
    image,
    volumesClaim,
    volumesRoot,
    modsClaim: env.SANDBOX_MODS_PVC ?? "bar-mods-mods",
    unitsClaim: env.SANDBOX_UNITS_PVC ?? "bar-mods-units",
    timeoutMs: Number(env.BAR_SANDBOX_TIMEOUT_MS ?? 30_000),
    memoryLimit: env.SANDBOX_MEMORY_LIMIT ?? "256Mi",
    cpuLimit: env.SANDBOX_CPU_LIMIT ?? "500m",
    nodeSelector,
  });
}
