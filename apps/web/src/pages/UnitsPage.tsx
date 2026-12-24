import { useEffect, useState } from "react";
import { api } from "../api";
import { Icon } from "../icons";

interface Props {
  onToast: (message: string) => void;
}

interface UnitResult {
  unit_id: string;
  human_name: string;
  faction: string;
  category: string;
  subtitle: string;
  tier: string;
  content: string;
}

export function UnitsPage({ onToast }: Props) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<UnitResult[]>([]);
  const [selected, setSelected] = useState<UnitResult | null>(null);
  const [treePath, setTreePath] = useState("");
  const [tree, setTree] = useState<{ path: string; directories: string[]; units: string[] } | null>(null);
  const [loading, setLoading] = useState(false);

  const loadTree = async (path: string) => {
    try {
      const data = await api.unitTree(path);
      setTree(data);
      setTreePath(path);
    } catch (err) {
      onToast(err instanceof Error ? err.message : "Could not load unit tree");
    }
  };

  useEffect(() => {
    void loadTree("");
  }, []);

  useEffect(() => {
    const q = query.trim();
    if (!q) {
      setResults([]);
      return;
    }
    const timer = window.setTimeout(() => {
      setLoading(true);
      api
        .searchUnits(q)
        .then(({ units }) => setResults(units.slice(0, 30)))
        .catch((err) => onToast(err instanceof Error ? err.message : "Search failed"))
        .finally(() => setLoading(false));
    }, 220);
    return () => window.clearTimeout(timer);
  }, [query]);

  const openUnit = async (unitId: string) => {
    try {
      const { units } = await api.readUnits([unitId]);
      if (units[0]) setSelected(units[0]);
    } catch (err) {
      onToast(err instanceof Error ? err.message : "Could not load unit");
    }
  };

  const openUnitFromSearch = (unit: UnitResult) => {
    setSelected(unit);
  };

  const parentPath = treePath ? treePath.split("/").slice(0, -1).join("/") : null;

  return (
    <div className="page units-page">
      <div className="page-heading">
        <div>
          <span className="eyebrow">Reference</span>
          <h1>Unit database</h1>
          <p>Search scraped BAR unit stats and wiki notes without burning agent context.</p>
        </div>
      </div>

      <div className="units-layout">
        <section className="panel unit-browser-panel">
          <div className="panel-toolbar">
            <div className="search-input">
              <Icon name="book" size={16} />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search units, factions, categories…"
              />
            </div>
          </div>
          {query.trim() ? (
            <div className="unit-results">
              {loading ? <div className="empty-small">Searching…</div> : null}
              {!loading && results.length === 0 ? <div className="empty-small">No matching units.</div> : null}
              {results.map((unit) => (
                <button
                  key={`${unit.faction}/${unit.category}/${unit.unit_id}`}
                  className={`unit-row ${selected?.unit_id === unit.unit_id ? "active" : ""}`}
                  onClick={() => openUnitFromSearch(unit)}
                >
                  <div>
                    <div className="unit-name">{unit.human_name}</div>
                    <div className="unit-id">{unit.unit_id}</div>
                  </div>
                  <div className="unit-tags">
                    {unit.tier ? <span className="tier-badge">{unit.tier}</span> : null}
                    <span className="tag">{unit.faction}</span>
                    <span className="tag">{unit.category}</span>
                  </div>
                </button>
              ))}
            </div>
          ) : (
            <div className="unit-tree">
              <div className="tree-path">
                <button className="link-btn" onClick={() => void loadTree("")}>
                  data/units
                </button>
                {treePath
                  ? treePath.split("/").map((segment, index, arr) => (
                      <span key={`${segment}-${index}`}>
                        {" / "}
                        <button
                          className="link-btn"
                          onClick={() => void loadTree(arr.slice(0, index + 1).join("/"))}
                        >
                          {segment}
                        </button>
                      </span>
                    ))
                  : null}
              </div>
              {parentPath !== null ? (
                <button className="tree-row" onClick={() => void loadTree(parentPath)}>
                  <span className="tree-icon"><Icon name="layers" size={15} /></span>
                  <span>..</span>
                </button>
              ) : null}
              {tree?.directories.map((dir) => (
                <button
                  key={dir}
                  className="tree-row"
                  onClick={() => void loadTree(`${treePath ? treePath + "/" : ""}${dir.replace(/\/$/, "")}`)}
                >
                  <span className="tree-icon"><Icon name="layers" size={15} /></span>
                  <span>{dir}</span>
                </button>
              ))}
              {tree?.units.map((unit) => (
                <button key={unit} className="tree-row" onClick={() => void openUnit(unit)}>
                  <span className="tree-icon"><Icon name="file" size={15} /></span>
                  <span>{unit}</span>
                </button>
              ))}
              {tree && !tree.directories.length && !tree.units.length ? (
                <div className="empty-small">(empty)</div>
              ) : null}
            </div>
          )}
        </section>

        <section className="panel unit-detail-panel">
          {selected ? (
            <>
              <div className="panel-header">
                <div className="detail-title">
                  <span className="eyebrow">
                    {selected.faction} / {selected.category}
                    {selected.tier ? ` · ${selected.tier}` : ""}
                  </span>
                  <h2>{selected.human_name}</h2>
                  <div className="detail-sub">
                    <code>{selected.unit_id}</code>
                    {selected.subtitle ? <span>{selected.subtitle}</span> : null}
                  </div>
                </div>
                <div className="detail-actions">
                  <button
                    className="icon-btn"
                    title="Copy unit data"
                    onClick={() => {
                      void navigator.clipboard.writeText(selected.content).then(() => onToast("Copied unit data"));
                    }}
                  >
                    <Icon name="copy" size={16} />
                  </button>
                </div>
              </div>
              <div className="unit-content">
                {selected.content.split("\n").map((line, index) => {
                  if (line.startsWith("# ")) return <h2 key={index}>{line.slice(2)}</h2>;
                  if (line.startsWith("## ")) return <h3 key={index}>{line.slice(3)}</h3>;
                  if (line.startsWith("> ")) return <blockquote key={index}>{line.slice(2)}</blockquote>;
                  if (line.startsWith("|")) {
                    return (
                      <pre className="markdown-table" key={index}>
                        {line}
                      </pre>
                    );
                  }
                  if (line.startsWith("- ")) return <div className="md-bullet" key={index}>• {line.slice(2)}</div>;
                  if (!line.trim()) return <div className="md-space" key={index} />;
                  return <p key={index}>{line}</p>;
                })}
              </div>
            </>
          ) : (
            <div className="empty-state">
              <div className="empty-icon"><Icon name="book" size={28} /></div>
              <h3>Look up a unit</h3>
              <p>Search by name or ID, or browse the factions and categories on the left.</p>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
