# BAR Mods Workbench

A TypeScript/Bun overhaul of the BAR mod generator: an embedded
[OpenCode](https://opencode.ai) agent, a shared web UI, and a Discord bot built
on the same core service.

## Architecture

```text
packages/
  shared/           Mod/collection/modpack logic, unit index, shared types
  opencode-runtime/ Shared @opencode/sdk host + LiteLLM provider config
  bar-plugin/       OpenCode server plugin: BAR tools, validation, save/build
  sandbox/          Kubernetes Python sandbox pod runner
apps/
  core/             Hono API + SSE event hub using the embedded OpenCode host
  web/              React/Vite workbench (Agent, Mod Library, Modpack, Units)
  discord-bot/      discord.js client of the core API/events
docker/             Container images (core, bot, python sandbox)
legacy?             Old Python bot/Streamlit/OpenCode files are still in git
                    history; `bot/`, `src/`, `docker/streamlit/`, and
                    `docker/opencode/` are kept for reference during cutover.
```

The core service embeds OpenCode via `@opencode/sdk`, so there is no separate
`bar-mods-opencode` deployment. Its BAR plugin registers tools such as
`search_units`, `read_unit_file`, `compare_units`, `list_mods`, `read_mod`,
`validate_mod`, `save_mod`, `build_modpack`, `encode_mod`, and `run_python`.

### Model access

The runtime points at the shared LiteLLM gateway (`LITELLM_BASE_URL` /
`LITELLM_API_KEY`). `local/qwen` is the default model; `cloud/deepseek` is
available as an explicit per-session choice.

### Persistent data

At runtime the core expects a workspace directory (defaults to the repo/working
directory, configurable via `BAR_MODS_WORKSPACE`) containing:

- `mods/` — generated `.lua` mods
- `output/` — built `modpack.lua` / `modpack.b64`
- `collections.json` — saved selections
- `data/units/` — scraped unit wiki markdown
- `Beyond-All-Reason/` — read-only game source checkout
- `advanced_modding_report.md` — modding guide

Core-owned state and the OpenCode SQLite database live under
`BAR_MODS_DATA_DIR` (default `<workspace>/data-core`):
`opencode.db`, `core-state.json`, and `pty/`.

## Local development

Requires [Bun](https://bun.sh) 1.5+.

```sh
bun install
bun run typecheck
bun test
bun run build
```

Start the core service (make LiteLLM reachable, e.g. with a port-forward):

```sh
export LITELLM_BASE_URL=http://127.0.0.1:14000/v1
export LITELLM_API_KEY=...
bun apps/core/src/index.ts
```

For the web dev server with API/SSE proxying:

```sh
bun run dev:web   # http://localhost:5173 -> core on :8787
```

For the Discord bot:

```sh
DISCORD_TOKEN=... CORE_URL=http://127.0.0.1:8787 bun apps/discord-bot/src/index.ts
```

For local Python sandbox testing only (disabled by default; never enable for
untrusted users):

```sh
BAR_SANDBOX_MODE=local bun apps/core/src/index.ts
```

## Environment variables

| Variable | Purpose |
| --- | --- |
| `BAR_MODS_WORKSPACE` | Workspace root containing mods/output/unit data/BAR source |
| `BAR_MODS_DATA_DIR` | Core state + OpenCode database directory |
| `BAR_COLLECTIONS_FILE` / `BAR_COLLECTIONS_SEED` | Writable collections path and optional read-only seed file |
| `BAR_MODS_DIR` / `BAR_OUTPUT_DIR` / `UNIT_DATA_DIR` / `BAR_SOURCE_DIR` | Path overrides |
| `BAR_AGENTS_FILE` | Optional AGENTS.md override |
| `LITELLM_BASE_URL` / `LITELLM_API_KEY` | LiteLLM gateway endpoint + key |
| `BAR_DEFAULT_MODEL` | Default model ID (default `local/qwen`) |
| `PORT` / `HOST` | Core listen address (default `0.0.0.0:8787`) |
| `BAR_SANDBOX_MODE` | `disabled` (default), `local` for dev, or `kubernetes` |
| `SANDBOX_IMAGE` / `SANDBOX_NAMESPACE` | Sandbox pod image/namespace (defaults `bar-python-sandbox:latest` / `bar-mods`) |
| `SANDBOX_VOLUMES_PVC` / `SANDBOX_VOLUMES_ROOT` | Shared sandbox workspace PVC and its mount path in core (default `/sandbox-volumes`) |
| `SANDBOX_MODS_PVC` / `SANDBOX_UNITS_PVC` | Read-only mods and unit-data PVCs mounted into sandboxes |
| `CORE_URL` | Core URL used by the Discord bot |
| `DISCORD_TOKEN` / `DISCORD_GUILD_ID` | Discord bot credentials/registration |
| `BAR_MODS_WEB_URL` | Optional web UI link for bot messages |

## Status / next steps

This branch contains the TS/Bun foundation and verified SDK host + BAR plugin
tool calls. Still to do before cutover:

- Ephemeral OpenCode runner pods / worktree orchestration
- Separate `opencode-personal` V2 deployment for `code.furrysalamander.com`
- Cluster manifests + secrets/image updates
- Retire legacy Streamlit/Python bot/V1 OpenCode files
