import { useEffect, useRef, useState } from "react";
import { Icon } from "./icons";
import { api } from "./api";
import { AgentPage } from "./pages/AgentPage";
import { ModsPage } from "./pages/ModsPage";
import { ModpackPage } from "./pages/ModpackPage";
import { UnitsPage } from "./pages/UnitsPage";

export type Page = "agent" | "mods" | "modpack" | "units";

export interface CoreEvent {
  type: string;
  data?: any;
  [key: string]: unknown;
}

const navItems: Array<{ id: Page; label: string; hint: string; icon: "chat" | "box" | "layers" | "book" }> = [
  { id: "agent", label: "Agent", hint: "Sessions & live tooling", icon: "chat" },
  { id: "mods", label: "Mod Library", hint: "Browse generated Lua", icon: "box" },
  { id: "modpack", label: "Modpack", hint: "Collections & builds", icon: "layers" },
  { id: "units", label: "Units", hint: "Search unit reference", icon: "book" },
];

export function App() {
  const [page, setPage] = useState<Page>("agent");
  const [connected, setConnected] = useState(false);
  const [lastEvent, setLastEvent] = useState<CoreEvent | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [defaultModel, setDefaultModel] = useState("litellm/local/qwen");
  const [workspace, setWorkspace] = useState<string>("");
  const toastTimer = useRef<number | null>(null);

  useEffect(() => {
    api
      .health()
      .then((h) => {
        const model = h.defaultModel.startsWith(`${h.providerID}/`)
          ? h.defaultModel
          : `${h.providerID}/${h.defaultModel}`;
        setDefaultModel(model);
        setWorkspace(h.workspace);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    const source = new EventSource("/api/events");
    source.onopen = () => setConnected(true);
    source.onerror = () => setConnected(false);
    source.onmessage = (message) => {
      try {
        const event = JSON.parse(message.data) as CoreEvent;
        if (event.type === "server.connected") {
          setConnected(true);
          return;
        }
        setLastEvent(event);
        if (event.type === "bar.mod.saved" && event.data?.filename) {
          showToast(`Saved ${event.data.filename}`);
        }
      } catch {
        // ignore malformed frame
      }
    };
    return () => source.close();
  }, []);

  const showToast = (message: string) => {
    setToast(message);
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 3200);
  };

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand">
          <div className="brand-mark">
            <Icon name="spark" size={20} />
          </div>
          <div>
            <div className="brand-name">BAR Mods</div>
            <div className="brand-sub">Beyond All Reason workbench</div>
          </div>
        </div>
        <nav className="nav">
          {navItems.map((item) => (
            <button
              key={item.id}
              className={`nav-item ${page === item.id ? "active" : ""}`}
              onClick={() => setPage(item.id)}
            >
              <Icon name={item.icon} size={18} />
              <span className="nav-copy">
                <span className="nav-label">{item.label}</span>
                <span className="nav-hint">{item.hint}</span>
              </span>
            </button>
          ))}
        </nav>
        <div className="sidebar-footer">
          <div className={`conn ${connected ? "online" : "offline"}`}>
            <span className="conn-dot" />
            {connected ? "Core connected" : "Reconnecting…"}
          </div>
          {workspace ? <div className="workspace-path" title={workspace}>{workspace}</div> : null}
        </div>
      </aside>
      <main className="main">
        {page === "agent" && (
          <AgentPage
            event={lastEvent}
            defaultModel={defaultModel}
            onDefaultModelChange={setDefaultModel}
            onToast={showToast}
          />
        )}
        {page === "mods" && <ModsPage event={lastEvent} onToast={showToast} />}
        {page === "modpack" && <ModpackPage event={lastEvent} onToast={showToast} />}
        {page === "units" && <UnitsPage onToast={showToast} />}
      </main>
      {toast ? (
        <div className="toast" role="status">
          <Icon name="check" size={16} />
          {toast}
        </div>
      ) : null}
    </div>
  );
}
