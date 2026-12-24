import { useEffect, useMemo, useState } from "react";
import type {
  BuildModpackResult,
  CollectionsPayload,
  ModInfo,
  ModSelection,
  ModSelectionMode,
} from "@bar-mods/shared";
import type { CoreEvent } from "../App";
import { api } from "../api";
import { Icon } from "../icons";

interface Props {
  event: CoreEvent | null;
  onToast: (message: string) => void;
}

export function ModpackPage({ event, onToast }: Props) {
  const [mods, setMods] = useState<ModInfo[]>([]);
  const [payload, setPayload] = useState<CollectionsPayload>({ collections: {}, last: null });
  const [activeName, setActiveName] = useState<string>("");
  const [selections, setSelections] = useState<ModSelection>({});
  const [dirty, setDirty] = useState(false);
  const [newName, setNewName] = useState("");
  const [search, setSearch] = useState("");
  const [previewFilename, setPreviewFilename] = useState<string | null>(null);
  const [previewContent, setPreviewContent] = useState("");
  const [result, setResult] = useState<BuildModpackResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadAll = async (preserveActive = true) => {
    try {
      const [{ mods: modList }, collectionData] = await Promise.all([api.mods(), api.collections()]);
      setMods(modList);
      setPayload(collectionData);
      if (!preserveActive) {
        const last = collectionData.last && collectionData.collections[collectionData.last] ? collectionData.last : "";
        setActiveName(last);
        setSelections(last ? { ...collectionData.collections[last] } : {});
        setDirty(false);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  useEffect(() => {
    void loadAll(false);
  }, []);

  useEffect(() => {
    if (!event) return;
    if (event.type === "bar.mod.saved" || event.type === "bar.mod.deleted") {
      void loadAll(true);
    }
  }, [event]);

  const filteredMods = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return mods;
    return mods.filter(
      (mod) => mod.filename.toLowerCase().includes(q) || mod.name.toLowerCase().includes(q),
    );
  }, [mods, search]);

  const selectedCount = Object.keys(selections).filter((filename) =>
    mods.some((mod) => mod.filename === filename),
  ).length;

  const loadCollection = async (name: string) => {
    if (dirty && name !== activeName && !window.confirm("Discard unsaved changes to the current collection?")) return;
    const nextSelections = { ...(payload.collections[name] ?? {}) };
    setActiveName(name);
    setSelections(nextSelections);
    setDirty(false);
    setResult(null);
    const nextPayload = { ...payload, last: name };
    setPayload(nextPayload);
    try {
      await api.saveCollections(nextPayload);
    } catch {
      // Non-critical; last-used persistence can retry on next save.
    }
  };

  const saveCurrent = async () => {
    if (!activeName) {
      setError("Use “Save as new” to name this collection first.");
      return;
    }
    try {
      const nextPayload: CollectionsPayload = {
        collections: { ...payload.collections, [activeName]: { ...selections } },
        last: activeName,
      };
      const saved = await api.saveCollections(nextPayload);
      setPayload(saved);
      setDirty(false);
      onToast(`Saved collection “${activeName}”`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const saveAsNew = async () => {
    const name = newName.trim();
    if (!name) {
      setError("Enter a name for the new collection.");
      return;
    }
    try {
      const nextPayload: CollectionsPayload = {
        collections: { ...payload.collections, [name]: { ...selections } },
        last: name,
      };
      const saved = await api.saveCollections(nextPayload);
      setPayload(saved);
      setActiveName(name);
      setNewName("");
      setDirty(false);
      onToast(`Saved collection “${name}”`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const deleteActive = async () => {
    if (!activeName || !window.confirm(`Delete collection “${activeName}”?`)) return;
    const collections = { ...payload.collections };
    delete collections[activeName];
    const last = payload.last === activeName ? Object.keys(collections)[0] ?? null : payload.last;
    try {
      const saved = await api.saveCollections({ collections, last });
      setPayload(saved);
      setActiveName("");
      setSelections({});
      setDirty(false);
      setResult(null);
      onToast("Collection deleted");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const clearSelection = () => {
    if (dirty && !window.confirm("Discard unsaved changes?")) return;
    setActiveName("");
    setSelections({});
    setDirty(false);
    setResult(null);
  };

  const setModMode = (filename: string, mode: ModSelectionMode | "Off") => {
    setSelections((prev) => {
      const next = { ...prev };
      if (mode === "Off") delete next[filename];
      else next[filename] = mode;
      return next;
    });
    setDirty(true);
  };

  const preview = async (filename: string) => {
    setPreviewFilename(filename);
    try {
      const { mod } = await api.mod(filename);
      setPreviewContent(mod.content);
    } catch {
      setPreviewContent("(Could not load mod source)");
    }
  };

  const build = async () => {
    const chosen: ModSelection = {};
    for (const [filename, mode] of Object.entries(selections)) {
      if (mods.some((mod) => mod.filename === filename)) chosen[filename] = mode;
    }
    if (!Object.keys(chosen).length) {
      setError("Enable at least one mod before building.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const built = await api.buildModpack(chosen);
      setResult(built);
      onToast("Modpack built");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const copyText = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      onToast(label);
    } catch {
      onToast("Clipboard unavailable");
    }
  };

  const downloadText = (filename: string, text: string, mime = "text/plain") => {
    const blob = new Blob([text], { type: `${mime};charset=utf-8` });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  };

  const collectionNames = Object.keys(payload.collections).sort((a, b) => a.localeCompare(b));

  return (
    <div className="page modpack-page">
      <div className="page-heading">
        <div>
          <span className="eyebrow">Builder</span>
          <h1>Modpack workshop</h1>
          <p>Bundle mods into a tweakdefs script, optionally with test-mode costs and commander build options.</p>
        </div>
        <div className="heading-actions">
          {dirty ? <span className="dirty-pill">Unsaved changes</span> : null}
          <button className="btn ghost" onClick={clearSelection}>New collection</button>
          <button className="btn primary" disabled={busy || selectedCount === 0} onClick={() => void build()}>
            <Icon name="layers" size={16} /> {busy ? "Building…" : "Build modpack"}
          </button>
        </div>
      </div>

      {error ? (
        <div className="banner error">
          <Icon name="alert" size={16} /> {error}
          <button className="banner-close" onClick={() => setError(null)}>×</button>
        </div>
      ) : null}

      <div className="modpack-layout">
        <aside className="panel collections-panel">
          <div className="panel-title-row">
            <h3>Collections</h3>
            <span className="count-pill">{collectionNames.length}</span>
          </div>
          <div className="collection-list">
            {collectionNames.length === 0 ? (
              <div className="empty-small">No saved collections yet.</div>
            ) : (
              collectionNames.map((name) => (
                <button
                  key={name}
                  className={`collection-item ${activeName === name ? "active" : ""}`}
                  onClick={() => void loadCollection(name)}
                >
                  <Icon name="layers" size={15} />
                  <span className="collection-name">{name}</span>
                  <span className="collection-count">
                    {Object.keys(payload.collections[name] ?? {}).length}
                  </span>
                </button>
              ))
            )}
          </div>
          <div className="collection-actions">
            <button className="btn ghost small" disabled={!activeName} onClick={() => void saveCurrent()}>
              Save{activeName ? ` “${activeName}”` : ""}
            </button>
            <button className="btn danger small" disabled={!activeName} onClick={() => void deleteActive()}>
              Delete
            </button>
          </div>
          <div className="divider" />
          <div className="save-as">
            <label>Save as new collection</label>
            <div className="inline-input">
              <input
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="collection name"
                onKeyDown={(e) => {
                  if (e.key === "Enter") void saveAsNew();
                }}
              />
              <button className="icon-btn primary" title="Save as new" onClick={() => void saveAsNew()}>
                <Icon name="plus" size={16} />
              </button>
            </div>
          </div>
        </aside>

        <section className="panel mod-select-panel">
          <div className="panel-toolbar">
            <div className="search-input">
              <Icon name="box" size={16} />
              <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search mods…" />
            </div>
            <span className="selection-summary">{selectedCount} enabled</span>
          </div>
          <div className="modpack-mod-list">
            {filteredMods.length === 0 ? (
              <div className="empty-small">No mods available.</div>
            ) : (
              filteredMods.map((mod) => {
                const mode = selections[mod.filename];
                const enabled = Boolean(mode);
                return (
                  <div
                    key={mod.filename}
                    className={`modpack-row ${previewFilename === mod.filename ? "active" : ""} ${enabled ? "enabled" : ""}`}
                    onClick={() => void preview(mod.filename)}
                  >
                    <label className="switch" onClick={(e) => e.stopPropagation()}>
                      <input
                        type="checkbox"
                        checked={enabled}
                        onChange={(e) => setModMode(mod.filename, e.target.checked ? "Normal" : "Off")}
                      />
                      <span className="switch-track" />
                    </label>
                    <div className="modpack-row-copy">
                      <div className="modpack-row-title">{mod.name}</div>
                      <div className="modpack-row-file">{mod.filename}</div>
                    </div>
                    {enabled ? (
                      <label className="test-toggle" onClick={(e) => e.stopPropagation()}>
                        <input
                          type="checkbox"
                          checked={mode === "Test"}
                          onChange={(e) => setModMode(mod.filename, e.target.checked ? "Test" : "Normal")}
                        />
                        Test
                      </label>
                    ) : (
                      <span className="modpack-row-off">off</span>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </section>

        <section className="panel preview-panel">
          {result ? (
            <div className="build-result">
              <div className="panel-title-row">
                <h3>Build ready</h3>
                <span className="status-badge ok"><Icon name="check" size={11} /> {Object.keys(result.selected).length} mods</span>
              </div>
              <div className="result-meta">
                <span>{result.b64.length.toLocaleString()} base64 chars</span>
                <span>{result.lua.length.toLocaleString()} Lua chars</span>
              </div>
              <label className="result-command-label">In-game command</label>
              <div className="command-box">
                <code>!bset tweakdefs {result.b64.slice(0, 120)}{result.b64.length > 120 ? "…" : ""}</code>
                <button
                  className="btn primary small"
                  onClick={() => void copyText(result.bsetCommand, "Copied !bset command")}
                >
                  <Icon name="copy" size={14} /> Copy
                </button>
              </div>
              <div className="result-actions">
                <button
                  className="btn ghost small"
                  onClick={() => downloadText("modpack.lua", result.lua)}
                >
                  <Icon name="download" size={14} /> modpack.lua
                </button>
                <button
                  className="btn ghost small"
                  onClick={() => downloadText("modpack.b64", result.b64)}
                >
                  <Icon name="download" size={14} /> modpack.b64
                </button>
              </div>
              <div className="result-mods">
                {Object.entries(result.selected).map(([filename, mode]) => (
                  <div className="result-mod-row" key={filename}>
                    <span>{filename}</span>
                    <span className={`mode-badge ${mode.toLowerCase()}`}>{mode}</span>
                  </div>
                ))}
              </div>
            </div>
          ) : previewFilename ? (
            <>
              <div className="panel-title-row">
                <h3>{previewFilename}</h3>
                <button className="icon-btn" title="Close preview" onClick={() => setPreviewFilename(null)}>×</button>
              </div>
              <pre className="preview-code">{previewContent}</pre>
            </>
          ) : (
            <div className="empty-state compact">
              <div className="empty-icon"><Icon name="layers" size={26} /></div>
              <h3>Select a mod to preview</h3>
              <p>Click any row to inspect its source. Enable mods to include them in the next build.</p>
            </div>
          )}
          {result ? (
            <button className="btn ghost small back-to-preview" onClick={() => setResult(null)}>
              Back to preview
            </button>
          ) : null}
        </section>
      </div>
    </div>
  );
}
