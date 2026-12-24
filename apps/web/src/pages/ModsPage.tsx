import { useEffect, useMemo, useState } from "react";
import type { ModInfo } from "@bar-mods/shared";
import type { CoreEvent } from "../App";
import { api } from "../api";
import { Icon } from "../icons";

interface Props {
  event: CoreEvent | null;
  onToast: (message: string) => void;
}

function formatDate(timestamp?: number): string {
  if (!timestamp) return "—";
  return new Date(timestamp).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function ModsPage({ event, onToast }: Props) {
  const [mods, setMods] = useState<ModInfo[]>([]);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const [content, setContent] = useState("");
  const [description, setDescription] = useState("");
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<{ filename: string; content: string } | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [encoding, setEncoding] = useState(false);

  const loadMods = async () => {
    try {
      const { mods: list } = await api.mods();
      setMods(list);
      if (selected && !list.some((m) => m.filename === selected)) {
        setSelected(list[0]?.filename ?? null);
      }
      if (!selected && list.length) setSelected(list[0]!.filename);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  useEffect(() => {
    void loadMods();
  }, []);

  useEffect(() => {
    if (!event) return;
    if (event.type === "bar.mod.saved" || event.type === "bar.mod.deleted") {
      void loadMods();
    }
  }, [event]);

  useEffect(() => {
    if (!selected) {
      setContent("");
      setDescription("");
      return;
    }
    setLoading(true);
    api
      .mod(selected)
      .then(({ mod }) => {
        setContent(mod.content);
        setDescription(mod.description ?? "");
        setError(null);
      })
      .catch((err) => setError(err instanceof Error ? err.message : String(err)))
      .finally(() => setLoading(false));
  }, [selected, mods]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return mods;
    return mods.filter(
      (mod) =>
        mod.filename.toLowerCase().includes(q) ||
        mod.name.toLowerCase().includes(q) ||
        (mod.description ?? "").toLowerCase().includes(q),
    );
  }, [mods, query]);

  const selectedInfo = mods.find((m) => m.filename === selected);

  const startEdit = () => {
    if (!selected) return;
    setDraft({ filename: selected, content });
  };

  const startNew = () => {
    setDraft({
      filename: "my_new_mod.lua",
      content:
        "-- Describe your mod here\nfor name, ud in pairs(UnitDefs) do\n    if name == \"armpw\" then\n        ud.speed = ud.speed * 2\n    end\nend\n",
    });
  };

  const saveDraft = async () => {
    if (!draft) return;
    let filename = draft.filename.trim();
    if (!filename.endsWith(".lua")) filename += ".lua";
    try {
      const { mod } = await api.saveMod(filename, draft.content, description || undefined);
      setDraft(null);
      setEditing(false);
      setSelected(mod.filename);
      await loadMods();
      onToast(`Saved ${mod.filename}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const removeSelected = async () => {
    if (!selected || !window.confirm(`Delete ${selected}?`)) return;
    try {
      await api.deleteMod(selected);
      await loadMods();
      setSelected(null);
      onToast("Mod deleted");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const copyCode = async () => {
    try {
      await navigator.clipboard.writeText(draft?.content ?? content);
      onToast("Copied to clipboard");
    } catch {
      onToast("Clipboard unavailable");
    }
  };

  const copyBsetCommand = async (filename: string) => {
    setEncoding(true);
    try {
      const { bsetCommand } = await api.encodedMod(filename);
      await navigator.clipboard.writeText(bsetCommand);
      onToast("Copied !bset tweakdefs command");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setEncoding(false);
    }
  };

  const downloadCode = (filename: string, code: string) => {
    const blob = new Blob([code], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="page mods-page">
      <div className="page-heading">
        <div>
          <span className="eyebrow">Library</span>
          <h1>Generated mods</h1>
          <p>Every saved tweakdefs file lives here and is shared with the agent and Discord bot.</p>
        </div>
        <button className="btn primary" onClick={startNew}>
          <Icon name="plus" size={16} /> New mod
        </button>
      </div>

      <div className="mods-layout">
        <section className="panel mods-list-panel">
          <div className="panel-toolbar">
            <div className="search-input">
              <Icon name="box" size={16} />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search mods…"
              />
            </div>
            <span className="count-pill">{filtered.length}</span>
          </div>
          <div className="mod-list">
            {filtered.length === 0 ? (
              <div className="empty-small">No mods match this filter.</div>
            ) : (
              filtered.map((mod) => (
                <button
                  key={mod.filename}
                  className={`mod-row ${selected === mod.filename ? "active" : ""}`}
                  onClick={() => {
                    setSelected(mod.filename);
                    setEditing(false);
                    setDraft(null);
                  }}
                >
                  <div className="mod-icon"><Icon name="file" size={17} /></div>
                  <div className="mod-row-main">
                    <div className="mod-row-title">{mod.name}</div>
                    <div className="mod-row-file">{mod.filename}</div>
                  </div>
                  <div className="mod-row-side">
                    {mod.valid ? (
                      <span className="status-badge ok"><Icon name="check" size={11} /> OK</span>
                    ) : (
                      <span className="status-badge warn"><Icon name="alert" size={11} /> Check</span>
                    )}
                    <span className="mod-row-size">{formatBytes(mod.size)}</span>
                  </div>
                </button>
              ))
            )}
          </div>
        </section>

        <section className="panel mod-detail-panel">
          {draft ? (
            <>
              <div className="panel-header">
                <div className="detail-title">
                  <span className="eyebrow">{mods.some((m) => m.filename === draft.filename) ? "Editing" : "New mod"}</span>
                  <input
                    className="filename-input"
                    value={draft.filename}
                    onChange={(e) => setDraft({ ...draft, filename: e.target.value })}
                    placeholder="my_mod.lua"
                  />
                </div>
                <div className="detail-actions">
                  <button className="btn ghost small" onClick={() => setDraft(null)}>Cancel</button>
                  <button className="btn primary small" onClick={() => void saveDraft()}>Save mod</button>
                </div>
              </div>
              <div className="editor-toolbar">
                <label className="description-input">
                  <span>Description</span>
                  <input
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                    placeholder="Short description of the mod"
                  />
                </label>
              </div>
              <textarea
                className="code-editor"
                value={draft.content}
                onChange={(e) => setDraft({ ...draft, content: e.target.value })}
                spellCheck={false}
              />
            </>
          ) : selectedInfo ? (
            <>
              <div className="panel-header">
                <div className="detail-title">
                  <span className="eyebrow">Mod file</span>
                  <h2>{selectedInfo.name}</h2>
                  <div className="detail-sub">
                    <code>{selectedInfo.filename}</code>
                    <span>{formatBytes(selectedInfo.size)}</span>
                    <span>Updated {formatDate(selectedInfo.updatedAt)}</span>
                    {selectedInfo.sourceSessionId ? (
                      <span title={selectedInfo.sourceSessionId}>Session-linked</span>
                    ) : null}
                  </div>
                </div>
                <div className="detail-actions">
                  <button className="icon-btn" title="Copy Lua" onClick={() => void copyCode()}>
                    <Icon name="copy" size={16} />
                  </button>
                  <button
                    className="icon-btn"
                    title="Download Lua"
                    onClick={() => downloadCode(selectedInfo.filename, content)}
                  >
                    <Icon name="download" size={16} />
                  </button>
                  <button
                    className="btn ghost small"
                    disabled={encoding}
                    title="Copy !bset tweakdefs command"
                    onClick={() => void copyBsetCommand(selectedInfo.filename)}
                  >
                    {encoding ? "Encoding…" : "Copy !bset"}
                  </button>
                  <button
                    className="btn ghost small"
                    onClick={() => {
                      setEditing(true);
                      startEdit();
                    }}
                  >
                    Edit
                  </button>
                  <button className="icon-btn danger" title="Delete mod" onClick={() => void removeSelected()}>
                    <Icon name="trash" size={16} />
                  </button>
                </div>
              </div>
              {selectedInfo.description ? (
                <div className="description-strip">{selectedInfo.description}</div>
              ) : null}
              {selectedInfo.warnings.length ? (
                <div className="banner warning">
                  <Icon name="alert" size={16} />
                  <div>
                    {selectedInfo.warnings.map((warning) => (
                      <div key={warning}>{warning}</div>
                    ))}
                  </div>
                </div>
              ) : null}
              <div className="code-view">
                {loading ? (
                  <div className="empty-small">Loading…</div>
                ) : (
                  <pre>
                    {content.split("\n").map((line, index) => (
                      <div className="code-line" key={index}>
                        <span className="line-no">{index + 1}</span>
                        <span className="line-text">{line || " "}</span>
                      </div>
                    ))}
                  </pre>
                )}
              </div>
            </>
          ) : (
            <div className="empty-state">
              <div className="empty-icon"><Icon name="box" size={28} /></div>
              <h3>Select a mod</h3>
              <p>Pick a file from the library to inspect its Lua source and validation status.</p>
            </div>
          )}
          {error ? (
            <div className="banner error">
              <Icon name="alert" size={16} /> {error}
            </div>
          ) : null}
        </section>
      </div>
    </div>
  );
}
