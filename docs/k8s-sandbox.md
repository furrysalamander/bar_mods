# Kubernetes Python sandbox

`BAR_SANDBOX_MODE=kubernetes` makes the `run_python` plugin tool spawn a
short-lived Pod per call and delete it afterwards.

## Required core pod mounts and env

The core Deployment must run under a ServiceAccount allowed to
`create/get/list/watch/delete` pods and `get` pod logs in the `bar-mods`
namespace (the existing `bar-mods-spawner` Role covers this).

Mount the existing sandbox workspace PVC so the core can stage
`.sandbox_script.py`:

```yaml
env:
  - name: BAR_SANDBOX_MODE
    value: kubernetes
  - name: SANDBOX_IMAGE
    value: ghcr.io/furrysalamander/bar-python-sandbox:latest
  - name: SANDBOX_NAMESPACE
    valueFrom:
      fieldRef:
        fieldPath: metadata.namespace
  - name: SANDBOX_VOLUMES_PVC
    value: bar-mods-volumes
  - name: SANDBOX_VOLUMES_ROOT
    value: /sandbox-volumes
  - name: SANDBOX_MODS_PVC
    value: bar-mods-mods
  - name: SANDBOX_UNITS_PVC
    value: bar-mods-units
  - name: SANDBOX_NODE
    value: oddish
volumeMounts:
  - name: sandbox-volumes
    mountPath: /sandbox-volumes
volumes:
  - name: sandbox-volumes
    persistentVolumeClaim:
      claimName: bar-mods-volumes
```

Each sandbox Pod gets:

- the workspace PVC's `<sessionID>/` subdirectory mounted at `/workspace`
- `mods` PVC read-only at `/mods`
- `units` PVC read-only at `/data/units`
- no service account token, no network requirement, non-root UID 1000,
  dropped capabilities, 30s deadline, 256Mi/500m limits

The pod is deleted in a `finally` block after logs are read. The core uses the
in-cluster ServiceAccount token/CA when `KUBERNETES_SERVICE_HOST` is set, or
falls back to the current `kubectl config` for local development.
