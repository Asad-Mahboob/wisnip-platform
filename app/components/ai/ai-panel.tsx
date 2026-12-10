// The persistent AI sidebar. Lazy-loaded by the admin layout only for super administrators and
// only once opened, so it adds nothing to public bundles or to admin pages until used.
import { currentStudioContext } from "../../ai/studio-context";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Clapperboard, ImagePlus, Maximize2, Minimize2, Plus, Send, X } from "lucide-react";
import type { AiMode, AiPageContext } from "../../ai/types";
import { adminButton, adminInput, adminPrimary } from "../admin/management-ui";
import { JobCard, type JobSummary } from "./job-card";
import { MessageText } from "./message-text";

type Conversation = { id: string; title: string; mode: AiMode; modelPreference: string | null; updatedAt: string };
type Message = { id: number; role: string; content: string; jobId: string | null; parts: { type: string; name?: string }[]; createdAt: string };
type ModelOption = { id: string; model: string; label: string; enabled: boolean; available: boolean; capabilities: Record<string, boolean> };
type Bootstrap = { conversations: Conversation[]; models: ModelOption[]; jobs: JobSummary[]; providers: { id: string; label: string; configured: boolean }[] };
type Attachment = { name: string; type: "image/png" | "image/jpeg" | "image/webp"; dataUrl: string };

const MODES: { value: AiMode; label: string; hint: string }[] = [
  { value: "ask", label: "Ask", hint: "Read-only answers grounded in your data" },
  { value: "plan", label: "Plan", hint: "Researches and proposes steps; changes nothing" },
  { value: "agent", label: "Agent", hint: "Makes draft changes; publishing and destructive actions need approval" },
  { value: "create", label: "Create", hint: "Creative partner: discusses first, builds only when asked, and every change waits for your review" },
];

const store = {
  get: (key: string) => { try { return localStorage.getItem("wisnip-ai:" + key); } catch { return null; } },
  set: (key: string, value: string | null) => { try { value === null ? localStorage.removeItem("wisnip-ai:" + key) : localStorage.setItem("wisnip-ai:" + key, value); } catch { /* storage unavailable */ } },
};

async function getJson<T>(url: string): Promise<T> {
  const response = await fetch(url, { headers: { Accept: "application/json" } });
  if (!response.ok) throw new Error((await response.text()).slice(0, 300) || `Request failed (${response.status}).`);
  return response.json() as Promise<T>;
}

async function readImage(file: File): Promise<Attachment | null> {
  if (!["image/png", "image/jpeg", "image/webp"].includes(file.type)) return null;
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, 1568 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return { name: file.name.slice(0, 120), type: "image/jpeg", dataUrl: canvas.toDataURL("image/jpeg", 0.85) };
}

export default function AiPanel({ context, expanded, onToggleExpand, onClose }: {
  context: AiPageContext; expanded: boolean; onToggleExpand: () => void; onClose: () => void;
}) {
  const [boot, setBoot] = useState<Bootstrap | null>(null);
  const [bootError, setBootError] = useState<string | null>(null);
  const [conversationId, setConversationId] = useState<string | null>(() => store.get("conversation"));
  const [messages, setMessages] = useState<Message[]>([]);
  const [jobs, setJobs] = useState<JobSummary[]>([]);
  const [mode, setMode] = useState<AiMode>(() => (store.get("mode") as AiMode) || "ask");
  const [model, setModel] = useState<string>(() => store.get("model") ?? "");
  const [text, setText] = useState("");
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [includeContext, setIncludeContext] = useState(true);
  const [selection, setSelection] = useState<AiPageContext["selection"]>();
  const [studio, setStudio] = useState<AiPageContext["studio"]>(currentStudioContext);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);

  const loadBoot = useCallback(() => getJson<Bootstrap>("/admin/ai-api?view=bootstrap").then(setBoot, (e) => setBootError(String(e.message ?? e))), []);
  useEffect(() => { void loadBoot(); }, [loadBoot]);

  const loadConversation = useCallback(async (id: string | null) => {
    if (!id) { setMessages([]); setJobs([]); return; }
    try {
      const data = await getJson<{ messages: Message[]; jobs: JobSummary[] }>(`/admin/ai-api?view=conversation&id=${id}`);
      setMessages(data.messages);
      setJobs([...data.jobs].reverse());
    } catch {
      setConversationId(null);
      store.set("conversation", null);
    }
  }, []);
  useEffect(() => { void loadConversation(conversationId); }, [conversationId, loadConversation]);
  useEffect(() => { store.set("mode", mode); }, [mode]);
  useEffect(() => { store.set("model", model || null); }, [model]);
  useEffect(() => { scroller.current?.scrollTo({ top: scroller.current.scrollHeight }); }, [messages.length, jobs.length]);
  useEffect(() => { input.current?.focus(); }, []);

  // Pages (e.g. Studio) can publish their current selection without coupling to the panel.
  useEffect(() => {
    const listener = (event: Event) => setSelection((event as CustomEvent<AiPageContext["selection"]>).detail);
    const studioListener = (event: Event) => setStudio((event as CustomEvent<AiPageContext["studio"]>).detail);
    window.addEventListener("wisnip:ai-selection", listener);
    window.addEventListener("wisnip:ai-studio", studioListener);
    return () => { window.removeEventListener("wisnip:ai-selection", listener); window.removeEventListener("wisnip:ai-studio", studioListener); };
  }, []);
  useEffect(() => { setSelection(undefined); if (!context.path.startsWith("/admin/studio")) setStudio(undefined); }, [context.path]);

  const effectiveContext = useMemo(() => includeContext ? { ...context, selection, studio } : null, [includeContext, context, selection, studio]);
  const availableModels = boot?.models.filter((m) => m.enabled && m.available) ?? [];
  const configured = boot?.providers.some((p) => p.configured) ?? true;

  const select = (id: string | null) => { setConversationId(id); store.set("conversation", id); setError(null); };
  const refresh = useCallback(() => { void loadConversation(conversationId); void loadBoot(); }, [conversationId, loadConversation, loadBoot]);

  const submit = async (intent: "send" | "produce") => {
    const value = text.trim();
    if (!value || sending) return;
    setSending(true); setError(null);
    try {
      const body = intent === "send"
        ? { intent, conversationId: conversationId ?? undefined, mode, text: value, context: effectiveContext ?? undefined, model: model || null, attachments }
        : { intent, conversationId: conversationId ?? undefined, request: value };
      const response = await fetch("/admin/ai-api", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.error ?? `Request failed (${response.status}).`);
      setText(""); setAttachments([]);
      if (payload.conversationId !== conversationId) select(payload.conversationId);
      else await loadConversation(payload.conversationId);
      void loadBoot();
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); } finally { setSending(false); }
  };

  // Assistant jobs that finished are represented by their reply; everything else shows a live card,
  // placed in time order among the messages.
  const answered = new Set(messages.filter((m) => m.role === "assistant" && m.jobId).map((m) => m.jobId));
  const timeline = [
    ...messages.map((message) => ({ at: message.createdAt, key: "m" + message.id, message, job: undefined })),
    ...jobs.filter((job) => job.kind !== "assistant" || !answered.has(job.id) || job.status !== "succeeded")
      .map((job) => ({ at: job.createdAt ?? "", key: "j" + job.id, message: undefined, job })),
  ].sort((a, b) => a.at.localeCompare(b.at));

  return <section aria-label="AI assistant" className="flex h-full min-h-0 flex-col bg-surface">
    <header className="flex h-12 shrink-0 items-center gap-1 border-b border-border px-2">
      <select aria-label="Conversation" className="min-w-0 flex-1 truncate rounded-md bg-transparent px-2 py-1 text-sm font-medium hover:bg-soft"
        value={conversationId ?? ""} onChange={(e) => select(e.target.value || null)}>
        <option value="">New conversation</option>
        {boot?.conversations.map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}
      </select>
      <button type="button" className="rounded-md p-2 hover:bg-soft" onClick={() => select(null)} aria-label="New conversation" title="New conversation"><Plus size={16} /></button>
      <button type="button" className="hidden rounded-md p-2 hover:bg-soft md:block" onClick={onToggleExpand} aria-label={expanded ? "Restore panel width" : "Expand panel"}
        title={expanded ? "Restore" : "Expand"}>{expanded ? <Minimize2 size={16} /> : <Maximize2 size={16} />}</button>
      <button type="button" className="rounded-md p-2 hover:bg-soft" onClick={onClose} aria-label="Close AI panel" title="Close (Ctrl+I)"><X size={16} /></button>
    </header>

    <div ref={scroller} className="min-h-0 flex-1 space-y-3 overflow-y-auto px-3 py-3">
      {bootError && <p role="alert" className="text-sm text-red-500">{bootError}</p>}
      {boot && !configured && <p className="rounded-md border border-amber-500/50 p-2 text-xs">No AI provider credential is configured on this server. Set NVIDIA_API_KEY (and optionally NVIDIA_BASE_URL) in the server environment.</p>}
      {boot && configured && !availableModels.length && <p className="rounded-md border border-amber-500/50 p-2 text-xs">No probed models are available yet. Discover and probe models in <a className="text-accent underline" href="/admin/ai">AI administration</a>.</p>}
      {!timeline.length && <div className="space-y-2 pt-6 text-sm text-muted">
        <p className="font-medium text-text">Ask about, plan or change anything you administer.</p>
        <p>Examples: “Which Flows are unpublished?”, “Plan a Journey on thermodynamics”, “Create a cinematic chemistry Flow about ionic bonding”.</p>
        <p className="text-xs">Agent changes are drafts. Publishing, permissions, cleanup and destructive actions always wait for your approval.</p>
      </div>}
      {timeline.map(({ key, message, job }) => message
        ? <div key={key} className={message.role === "user" ? "ml-6 rounded-lg bg-accent/10 px-3 py-2" : ""}>
          {message.role === "user" ? <p className="whitespace-pre-wrap break-words text-sm">{message.content}</p> : <MessageText text={message.content} />}
          {message.parts?.filter((p) => p.type === "attachment").map((p, i) => <p key={i} className="mt-1 text-xs text-muted">Attached {p.name}</p>)}
        </div>
        : <JobCard key={key} job={job!} showText={job!.kind === "assistant"} onChanged={() => refresh()} />)}
    </div>

    <form className="shrink-0 space-y-2 border-t border-border p-2" onSubmit={(e) => { e.preventDefault(); void submit("send"); }}>
      {includeContext && (context.entity || selection?.length) && <p className="truncate text-xs text-muted" title={JSON.stringify(effectiveContext)}>
        Context: {context.title ?? context.path}{context.entity ? ` · ${context.entity.type} ${context.entity.label ?? context.entity.id}` : ""}{selection?.length ? ` · ${selection.length} selected` : ""}</p>}
      {attachments.length > 0 && <ul className="flex flex-wrap gap-1">{attachments.map((a, i) => <li key={i} className="flex items-center gap-1 rounded bg-soft px-2 py-0.5 text-xs">
        {a.name}<button type="button" aria-label={"Remove " + a.name} onClick={() => setAttachments((list) => list.filter((_, n) => n !== i))}><X size={12} /></button></li>)}</ul>}
      <textarea ref={input} className={adminInput + " min-h-20 resize-none"} placeholder={mode === "create" ? "Discuss an idea, or ask me to create or change a scene…" : mode === "agent" ? "Describe what to change or create…" : mode === "plan" ? "What should be planned?" : "Ask a question…"}
        aria-label="Message" value={text} onChange={(e) => setText(e.target.value)} maxLength={20_000}
        onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void submit("send"); } }}
        onPaste={async (e) => {
          const files = [...e.clipboardData.files].slice(0, 3 - attachments.length);
          if (!files.length) return;
          e.preventDefault();
          const images = (await Promise.all(files.map(readImage))).filter((x): x is Attachment => !!x);
          setAttachments((list) => [...list, ...images].slice(0, 3));
        }} />
      {error && <p role="alert" className="text-xs text-red-500">{error}</p>}
      <div className="flex flex-wrap items-center gap-1.5">
        <div role="radiogroup" aria-label="Mode" className="flex rounded-md border border-border p-0.5">
          {MODES.map((option) => <button key={option.value} type="button" role="radio" aria-checked={mode === option.value} title={option.hint}
            onClick={() => setMode(option.value)} className={`rounded px-2 py-1 text-xs font-medium ${mode === option.value ? "bg-accent/15 text-text" : "text-muted hover:text-text"}`}>{option.label}</button>)}
        </div>
        <select aria-label="Model" className="max-w-36 truncate rounded-md border border-border bg-page px-1.5 py-1 text-xs" value={model} onChange={(e) => setModel(e.target.value)}>
          <option value="">Auto</option>
          {availableModels.map((m) => <option key={m.id} value={m.id}>{m.label.split("/").pop()}</option>)}
        </select>
        <label className="flex cursor-pointer items-center rounded-md p-1.5 hover:bg-soft" title="Attach images">
          <ImagePlus size={15} aria-hidden /><span className="sr-only">Attach images</span>
          <input type="file" accept="image/png,image/jpeg,image/webp" multiple className="sr-only" onChange={async (e) => {
            const files = [...(e.target.files ?? [])].slice(0, 3 - attachments.length);
            const images = (await Promise.all(files.map(readImage))).filter((x): x is Attachment => !!x);
            setAttachments((list) => [...list, ...images].slice(0, 3));
            e.target.value = "";
          }} />
        </label>
        <label className="flex items-center gap-1 text-xs text-muted" title="Send the current page and selection (identifiers only)">
          <input type="checkbox" checked={includeContext} onChange={(e) => setIncludeContext(e.target.checked)} /> Page
        </label>
        <span className="flex-1" />
        {mode === "agent" && <button type="button" className={adminButton + " min-h-8 px-2 text-xs"} disabled={sending || text.trim().length < 10}
          onClick={() => void submit("produce")} title="Run the full production pipeline on this brief"><Clapperboard size={14} /> Produce</button>}
        <button type="submit" className={adminPrimary + " min-h-8 px-2"} disabled={sending || !text.trim()} aria-label="Send"><Send size={14} /></button>
      </div>
    </form>
  </section>;
}
