import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type {
  ChatMessage,
  ModelSummary,
  PendingForm,
  PendingPermission,
  SessionSummary,
} from "@bar-mods/shared";
import type { CoreEvent } from "../App";
import { api } from "../api";
import { Icon } from "../icons";

interface Props {
  event: CoreEvent | null;
  defaultModel: string;
  onDefaultModelChange: (model: string) => void;
  onToast: (message: string) => void;
}

const SUGGESTIONS = [
  "Make Pawns move twice as fast and cost half as much metal",
  "Create a heavy artillery mech with a long-range plasma cannon",
  "Give Commanders a shield and an extra factory build option",
  "Make all radar towers have double sight range",
];

function formatTime(timestamp?: number): string {
  if (!timestamp) return "";
  const date = new Date(timestamp);
  const diff = Date.now() - date.getTime();
  if (diff < 60_000) return "just now";
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m ago`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}h ago`;
  return date.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

export function AgentPage({ event, defaultModel, onDefaultModelChange, onToast }: Props) {
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [models, setModels] = useState<ModelSummary[]>([]);
  const [selectedId, setSelectedId] = useState<string>(() => localStorage.getItem("bar-mods:session") ?? "");
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [permissions, setPermissions] = useState<PendingPermission[]>([]);
  const [forms, setForms] = useState<PendingForm[]>([]);
  const [formAnswers, setFormAnswers] = useState<Record<string, Record<string, any>>>({});
  const [streamingText, setStreamingText] = useState("");
  const [busy, setBusy] = useState(false);
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [model, setModel] = useState(defaultModel);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const selectedRef = useRef(selectedId);
  const lastEventIdRef = useRef<string | null>(null);
  selectedRef.current = selectedId;

  useEffect(() => {
    setModel(defaultModel);
  }, [defaultModel]);

  const selectedSession = useMemo(
    () => sessions.find((session) => session.id === selectedId),
    [sessions, selectedId],
  );

  const loadSessions = async (selectAfter?: string) => {
    try {
      const { sessions: list } = await api.sessions();
      setSessions(list);
      const wanted = selectAfter ?? selectedRef.current;
      if (wanted && list.some((s) => s.id === wanted)) {
        if (wanted !== selectedRef.current) setSelectedId(wanted);
      } else if (list.length && !selectedRef.current) {
        setSelectedId(list[0]!.id);
      } else if (selectAfter === "" && list.length) {
        setSelectedId(list[0]!.id);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const refreshMessages = async (id: string) => {
    if (!id) return;
    try {
      const [{ messages: list }, { permissions: perms }, { forms: pendingForms }] = await Promise.all([
        api.messages(id),
        api.permissions(id),
        api.forms(id),
      ]);
      setMessages(list);
      setPermissions(perms);
      setForms(pendingForms);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  useEffect(() => {
    loadSessions();
    api
      .models()
      .then(({ models: list }) => setModels(list))
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!selectedId) {
      setMessages([]);
      setPermissions([]);
      setForms([]);
      return;
    }
    localStorage.setItem("bar-mods:session", selectedId);
    setStreamingText("");
    setBusy(false);
    void refreshMessages(selectedId);
  }, [selectedId]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages, streamingText]);

  useEffect(() => {
    if (!event) return;
    const eventId = typeof event.id === "string" ? event.id : null;
    if (eventId && eventId === lastEventIdRef.current) return;
    if (eventId) lastEventIdRef.current = eventId;
    const sid: string | undefined = event.data?.sessionID ?? event.data?.form?.sessionID;
    const activeId = selectedRef.current;

    if (event.type === "session.text.delta" && sid === activeId) {
      setStreamingText((prev) => prev + String(event.data?.delta ?? ""));
      setBusy(true);
      return;
    }
    if (event.type === "session.execution.started" && sid === activeId) {
      setBusy(true);
      return;
    }
    if (event.type === "session.text.started" || event.type === "session.step.started") {
      if (sid === activeId) {
        // A new assistant text part/step begins; drop any streamed draft from
        // the previous tool-call turn so it doesn't stack into the next bubble.
        setStreamingText("");
        setBusy(true);
      }
      return;
    }
    if (event.type === "session.text.ended" && sid === activeId) {
      setBusy(true);
      setStreamingText("");
      void refreshMessages(activeId);
      return;
    }
    if (
      event.type === "session.tool.called" ||
      event.type === "session.tool.success" ||
      event.type === "session.tool.failed" ||
      event.type === "session.tool.progress"
    ) {
      if (sid === activeId) {
        setStreamingText("");
        void refreshMessages(activeId);
      }
      return;
    }
    if (event.type === "session.message.content.updated" && sid === activeId) {
      void refreshMessages(activeId);
      return;
    }
    if (
      event.type === "session.idle" ||
      event.type === "session.execution.succeeded" ||
      event.type === "session.execution.failed" ||
      event.type === "session.execution.interrupted"
    ) {
      if (sid === activeId) {
        setBusy(false);
        setStreamingText("");
        void refreshMessages(activeId);
        if (event.type === "session.execution.failed") {
          onToast("Session execution failed");
        }
      }
      if (event.type === "session.execution.succeeded") {
        onToast("Session finished");
      }
      void loadSessions();
      return;
    }
    if (
      event.type === "session.created" ||
      event.type === "session.deleted" ||
      event.type === "session.renamed" ||
      event.type === "session.archived"
    ) {
      void loadSessions();
      return;
    }
    if (
      event.type === "permission.asked" ||
      event.type === "permission.replied" ||
      event.type === "form.created" ||
      event.type === "form.replied" ||
      event.type === "form.cancelled"
    ) {
      if (activeId) {
        void api.permissions(activeId).then(({ permissions: p }) => setPermissions(p)).catch(() => {});
        void api.forms(activeId).then(({ forms: f }) => setForms(f)).catch(() => {});
      }
      return;
    }
    if (event.type === "bar.mod.saved" && sid === activeId) {
      void refreshMessages(activeId);
    }
  }, [event]);

  const createSession = async (title?: string): Promise<SessionSummary | null> => {
    try {
      const created = await api.createSession({ title: title ?? "New mod session", model });
      setSessions((prev) => [created.session, ...prev.filter((s) => s.id !== created.session.id)]);
      setSelectedId(created.session.id);
      return created.session;
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      return null;
    }
  };

  const send = async (override?: string) => {
    const text = (override ?? input).trim();
    if (!text || busy) return;
    setError(null);
    setInput("");
    let sessionId = selectedId;
    setBusy(true);
    setStreamingText("");
    try {
      if (!sessionId) {
        const session = await createSession(text.slice(0, 80));
        if (!session) {
          setBusy(false);
          return;
        }
        sessionId = session.id;
      } else {
        await api.switchModel(sessionId, model).catch(() => {});
      }
      setMessages((prev) => [
        ...prev,
        { id: `optimistic-${Date.now()}`, type: "user", text, timestamp: Date.now() },
      ]);
      await api.prompt(sessionId, { text, model });
      void loadSessions();
    } catch (err) {
      setBusy(false);
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const stop = async () => {
    if (!selectedId) return;
    try {
      await api.interrupt(selectedId);
    } catch (err) {
      onToast(err instanceof Error ? err.message : "Could not stop session");
    }
  };

  const changeModel = async (value: string) => {
    setModel(value);
    onDefaultModelChange(value);
    if (selectedId) {
      try {
        await api.switchModel(selectedId, value);
      } catch (err) {
        onToast(err instanceof Error ? err.message : "Model switch failed");
      }
    }
  };

  const removeSession = async (id: string) => {
    if (!window.confirm("Delete this session?")) return;
    try {
      await api.deleteSession(id);
      setSessions((prev) => prev.filter((s) => s.id !== id));
      if (selectedId === id) {
        const next = sessions.find((s) => s.id !== id);
        setSelectedId(next?.id ?? "");
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : "Delete failed");
    }
  };

  const fork = async () => {
    if (!selectedId) return;
    try {
      const { session } = await api.forkSession(selectedId);
      setSessions((prev) => [session, ...prev]);
      setSelectedId(session.id);
      onToast("Session forked");
    } catch (err) {
      onToast(err instanceof Error ? err.message : "Fork failed");
    }
  };

  const answerPermission = async (permission: PendingPermission, decision: "once" | "always" | "reject") => {
    try {
      await api.replyPermission(permission.sessionID, permission.id, decision);
      setPermissions((prev) => prev.filter((p) => p.id !== permission.id));
    } catch (err) {
      onToast(err instanceof Error ? err.message : "Permission reply failed");
    }
  };

  const submitForm = async (form: PendingForm) => {
    try {
      const answer = formAnswers[form.id] ?? {};
      const cleaned: Record<string, string | number | boolean | string[]> = {};
      for (const [key, value] of Object.entries(answer)) {
        if (typeof value === "number" && Number.isFinite(value)) cleaned[key] = value;
        else if (typeof value === "boolean" || typeof value === "string") cleaned[key] = value;
        else if (Array.isArray(value)) cleaned[key] = value.map(String);
      }
      await api.replyForm(form.sessionID, form.id, cleaned);
      setForms((prev) => prev.filter((f) => f.id !== form.id));
      setFormAnswers((prev) => {
        const next = { ...prev };
        delete next[form.id];
        return next;
      });
    } catch (err) {
      onToast(err instanceof Error ? err.message : "Form reply failed");
    }
  };

  const modelOptions = models.length
    ? models.map((m) => ({ value: `${m.providerID}/${m.id}`, label: m.name }))
    : [{ value: model, label: model }];

  return (
    <div className="page agent-page">
      <div className="session-rail">
        <div className="rail-header">
          <div>
            <h2>Sessions</h2>
            <p>Agent conversations</p>
          </div>
          <button className="icon-btn primary" title="New session" onClick={() => void createSession()}>
            <Icon name="plus" size={18} />
          </button>
        </div>
        <div className="session-list">
          {sessions.length === 0 ? (
            <div className="empty-small">No sessions yet.<br />Start a mod request to begin.</div>
          ) : (
            sessions.map((session) => (
              <button
                key={session.id}
                className={`session-item ${selectedId === session.id ? "active" : ""}`}
                onClick={() => setSelectedId(session.id)}
              >
                <span className="session-title">{session.title}</span>
                <span className="session-meta">
                  {formatTime(session.updatedAt ?? session.createdAt)}
                </span>
                <span
                  className="session-delete"
                  role="button"
                  tabIndex={0}
                  title="Delete session"
                  onClick={(e) => {
                    e.stopPropagation();
                    void removeSession(session.id);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.stopPropagation();
                      void removeSession(session.id);
                    }
                  }}
                >
                  <Icon name="trash" size={14} />
                </span>
              </button>
            ))
          )}
        </div>
      </div>

      <section className="chat-panel">
        <header className="chat-header">
          <div className="chat-title">
            <span className="eyebrow">Agent workspace</span>
            <h1>{selectedSession?.title ?? "New mod session"}</h1>
          </div>
          <div className="chat-actions">
            <label className="model-picker">
              <span>Model</span>
              <select value={model} onChange={(e) => void changeModel(e.target.value)}>
                {modelOptions.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </label>
            {selectedId ? (
              <button className="btn ghost small" onClick={() => void fork()} title="Fork session">
                Fork
              </button>
            ) : null}
            {busy ? (
              <button className="btn danger small" onClick={() => void stop()}>
                <Icon name="stop" size={14} /> Stop
              </button>
            ) : null}
          </div>
        </header>

        {error ? (
          <div className="banner error">
            <Icon name="alert" size={16} /> {error}
            <button className="banner-close" onClick={() => setError(null)}>×</button>
          </div>
        ) : null}

        <div className="chat-scroll">
          {!selectedId && messages.length === 0 ? (
            <div className="hero">
              <div className="hero-mark"><Icon name="spark" size={32} /></div>
              <h2>Build a Beyond All Reason mod</h2>
              <p>
                Describe a unit tweak or a brand-new concept. The agent can inspect the BAR source,
                search unit stats, validate Lua, and save mods directly into your library.
              </p>
              <div className="suggestion-grid">
                {SUGGESTIONS.map((suggestion) => (
                  <button key={suggestion} className="suggestion" onClick={() => void send(suggestion)}>
                    {suggestion}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div className="messages">
              {messages.map((message) => (
                <MessageCard key={message.id} message={message} />
              ))}
              {streamingText ? (
                <div className="message assistant streaming">
                  <div className="avatar"><Icon name="spark" size={16} /></div>
                  <div className="bubble">
                    <MarkdownContent>{streamingText}</MarkdownContent>
                    <span className="cursor" />
                  </div>
                </div>
              ) : busy ? (
                <div className="thinking-row">
                  <span className="thinking-dot" /><span className="thinking-dot" /><span className="thinking-dot" />
                  <span>Working on it…</span>
                </div>
              ) : null}
              {permissions.map((permission) => (
                <div className="interaction-card" key={permission.id}>
                  <div className="interaction-head">
                    <Icon name="alert" size={16} />
                    <strong>Permission requested: {permission.action}</strong>
                  </div>
                  <div className="interaction-body">
                    {permission.message ? <p>{permission.message}</p> : null}
                    <code>{permission.resources.join(", ")}</code>
                  </div>
                  <div className="interaction-actions">
                    <button className="btn primary small" onClick={() => void answerPermission(permission, "once")}>Allow once</button>
                    <button className="btn ghost small" onClick={() => void answerPermission(permission, "always")}>Always</button>
                    <button className="btn danger small" onClick={() => void answerPermission(permission, "reject")}>Reject</button>
                  </div>
                </div>
              ))}
              {forms.map((form) => (
                <FormCard
                  key={form.id}
                  form={form}
                  values={formAnswers[form.id] ?? {}}
                  onChange={(key, value) =>
                    setFormAnswers((prev) => ({
                      ...prev,
                      [form.id]: { ...(prev[form.id] ?? {}), [key]: value },
                    }))
                  }
                  onSubmit={() => void submitForm(form)}
                />
              ))}
              <div ref={messagesEndRef} />
            </div>
          )}
        </div>

        <div className="composer-wrap">
          <div className="composer">
            <textarea
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  void send();
                }
              }}
              placeholder="Describe the mod you want, or refine the current one…"
              rows={2}
              disabled={busy}
            />
            <button className="send-btn" disabled={!input.trim() || busy} onClick={() => void send()} title="Send">
              <Icon name="send" size={18} />
            </button>
          </div>
          <div className="composer-hint">Enter to send · Shift+Enter for a new line</div>
        </div>
      </section>
    </div>
  );
}

function MessageCard({ message }: { message: ChatMessage }) {
  if (message.type === "user") {
    return (
      <div className="message user">
        <div className="bubble user-bubble">
          <MarkdownContent>{message.text}</MarkdownContent>
        </div>
      </div>
    );
  }
  if (message.type === "system") {
    return (
      <div className={`system-pill ${message.subtype === "error" ? "error" : ""}`}>
        {message.text}
      </div>
    );
  }
  if (message.type === "shell") {
    return (
      <div className="message assistant">
        <div className="avatar"><Icon name="chat" size={16} /></div>
        <div className="bubble shell-card">
          <div className="shell-command">$ {message.command ?? "shell"}</div>
          {message.output ? <pre>{message.output}</pre> : null}
        </div>
      </div>
    );
  }
  return (
    <div className="message assistant">
      <div className="avatar"><Icon name="spark" size={16} /></div>
      <div className="bubble">
        {message.reasoning ? (
          <details className="reasoning">
            <summary>Reasoning</summary>
            <MarkdownContent className="reasoning-body">{message.reasoning}</MarkdownContent>
          </details>
        ) : null}
        {message.text ? <MarkdownContent>{message.text}</MarkdownContent> : null}
        {message.tools?.map((tool, index) => (
          <details className="tool-card" key={`${tool.id ?? tool.name}-${index}`}>
            <summary>
              <span className={`tool-status ${tool.state ?? ""}`} />
              <span className="tool-name">{tool.name}</span>
              <span className="tool-state">{tool.state ?? "called"}</span>
            </summary>
            {tool.input !== undefined ? (
              <pre className="tool-payload">{JSON.stringify(tool.input, null, 2)}</pre>
            ) : null}
            {tool.output !== undefined ? (
              <pre className="tool-payload output">
                {typeof tool.output === "string" ? tool.output : JSON.stringify(tool.output, null, 2)}
              </pre>
            ) : null}
          </details>
        ))}
        {!message.text && !message.tools?.length ? (
          <div className="message-text muted">(No text content)</div>
        ) : null}
      </div>
    </div>
  );
}

function extractText(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(extractText).join("");
  if (node && typeof node === "object" && "props" in node) {
    return extractText((node as { props?: { children?: ReactNode } }).props?.children);
  }
  return "";
}

function MarkdownPre({ children }: { children?: ReactNode }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(extractText(children));
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      // Clipboard unavailable.
    }
  };
  return (
    <div className="md-code-wrap">
      <div className="md-code-head">
        <span>code</span>
        <button type="button" onClick={() => void copy()}>
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
      <pre>{children}</pre>
    </div>
  );
}

function MarkdownContent({ children, className = "" }: { children: string; className?: string }) {
  return (
    <div className={`markdown-body ${className}`}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          a: ({ node: _node, ...props }) => <a {...props} target="_blank" rel="noreferrer noopener" />,
          pre: ({ children }) => <MarkdownPre>{children}</MarkdownPre>,
        }}
      >
        {children}
      </ReactMarkdown>
    </div>
  );
}

function FormCard({
  form,
  values,
  onChange,
  onSubmit,
}: {
  form: PendingForm;
  values: Record<string, any>;
  onChange: (key: string, value: any) => void;
  onSubmit: () => void;
}) {
  return (
    <div className="interaction-card form-card">
      <div className="interaction-head">
        <Icon name="chat" size={16} />
        <strong>{form.title}</strong>
      </div>
      <div className="form-fields">
        {form.fields.map((field, index) => {
          const key = String(field.key ?? field.name ?? `field-${index}`);
          const label = String(field.title ?? field.label ?? key);
          const type = String(field.type ?? "string");
          if (type === "boolean") {
            return (
              <label className="form-field checkbox" key={key}>
                <input
                  type="checkbox"
                  checked={Boolean(values[key])}
                  onChange={(e) => onChange(key, e.target.checked)}
                />
                <span>{label}</span>
              </label>
            );
          }
          if (type === "multiselect") {
            const options = normalizeOptions(field.options);
            return (
              <label className="form-field" key={key}>
                <span>{label}</span>
                <select
                  multiple
                  value={Array.isArray(values[key]) ? values[key] : []}
                  onChange={(e) => onChange(key, Array.from(e.target.selectedOptions).map((o) => o.value))}
                >
                  {options.map((option) => (
                    <option key={String(option.value)} value={String(option.value)}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </label>
            );
          }
          return (
            <label className="form-field" key={key}>
              <span>{label}</span>
              <input
                type={type === "number" || type === "integer" ? "number" : "text"}
                value={values[key] ?? ""}
                onChange={(e) =>
                  onChange(key, type === "number" || type === "integer" ? Number(e.target.value) : e.target.value)
                }
                placeholder={field.description ? String(field.description) : ""}
              />
            </label>
          );
        })}
      </div>
      <div className="interaction-actions">
        <button className="btn primary small" onClick={onSubmit}>Submit</button>
      </div>
    </div>
  );
}

function normalizeOptions(options: unknown): Array<{ label: string; value: string | boolean | number }> {
  if (!Array.isArray(options)) return [];
  return options.map((option) => {
    if (option && typeof option === "object") {
      const obj = option as { label?: unknown; value?: unknown };
      return {
        label: String(obj.label ?? obj.value ?? ""),
        value: (obj.value ?? obj.label ?? "") as string | boolean | number,
      };
    }
    return { label: String(option), value: String(option) };
  });
}
