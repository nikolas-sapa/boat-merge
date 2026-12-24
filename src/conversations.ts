// Conversation reconciler.
//
// Parses the NDJSON event stream of each branch's agent conversation (the
// documented shape from https://docs.boat.dev/integrated-agents/conversations),
// digests what each branch attempted, and generates the context-injection
// prompt for the merged sandbox's NEW conversation.
//
// HONEST LIMIT (also in README): this is summary injection, not memory merge.
// Boat conversations keep their memory in the harness's native session files
// under /home/user, which survive stop/fork — so after the merge, BOTH
// branches' full histories physically exist on the merged machine and either
// can be resumed with `boat prompt --resume <id>`. But a brand-new
// conversation on the merged machine starts with neither history: its harness
// session is empty. There is no documented way to merge two harness sessions
// into one. So the merged conversation gets a written digest of both branches
// injected as its first prompt. That is a summarization, lossy by
// construction; we say so in the prompt itself.

export type BoatEvent = {
  id?: string;
  cursor?: string;
  timestamp?: string;
  type?: string; // event kind: "prompt" | "response" | "steer" | ...
  conversationId?: string;
  promptId?: string;
  data?: {
    content?: string;
    status?: string;
    is_streaming?: boolean;
    tools?: Array<{ name?: string } | string> | unknown;
    [key: string]: unknown;
  };
  [key: string]: unknown;
};

/** One NDJSON line from `boat events` / GET /events/stream. */
export type StreamLine =
  | { type: "text_delta"; text?: string; messageId?: string; conversationId?: string; promptId?: string; offset?: number }
  | { type: "event"; event: BoatEvent }
  | { type: "heartbeat" | "done" | "reconnect" | "error"; [key: string]: unknown };

export type ConversationDigest = {
  conversationId: string;
  prompts: string[]; // prompt texts (user asks)
  responses: string[]; // agent text (final content, streaming fragments collapsed)
  toolCalls: Array<{ name: string; count: number }>;
  /** File paths that appear in tool calls or agent text — heuristic, labeled as such. */
  filesMentioned: string[];
  /** Best-effort test status read off agent text: "pass" | "fail" | "unknown". */
  testStatus: "pass" | "fail" | "unknown";
  lastEventTimestamp?: string;
  /** One-paragraph attempt summary assembled mechanically from the events. */
  attempted: string;
};

const FILE_RE = /(?:[\w.-]+\/)*[\w-]+\.(?:ts|tsx|js|jsx|mjs|cjs|json|md|css|html|py|go|rs|sh|yaml|yml|toml)\b/g;

function toolName(t: unknown): string | null {
  if (typeof t === "string") return t;
  if (t && typeof t === "object") {
    const o = t as { name?: unknown; use?: { name?: unknown } };
    if (typeof o.name === "string") return o.name;
    // MEASURED live shape (2026-12-24): tool entries are {use: {name, input, ...}, result: {...}}
    if (o.use && typeof o.use === "object" && typeof o.use.name === "string") return o.use.name;
  }
  return null;
}

/** Flatten an events NDJSON document (one JSON object per line) into event objects. */
export function parseEventsNdjson(text: string): { events: BoatEvent[]; streamLines: StreamLine[]; parseErrors: string[] } {
  const events: BoatEvent[] = [];
  const streamLines: StreamLine[] = [];
  const parseErrors: string[] = [];
  for (const [index, line] of text.split("\n").entries()) {
    const t = line.trim();
    if (!t) continue;
    let obj: unknown;
    try {
      obj = JSON.parse(t);
    } catch (err) {
      parseErrors.push(`line ${index + 1}: ${(err as Error).message}`);
      continue;
    }
    streamLines.push(obj as StreamLine);
    // The stream wraps events in {type:"event", event:{...}}; the poll API
    // (GET /events) returns bare event objects. Accept both.
    const o = obj as Record<string, unknown>;
    // MEASURED live (2026-12-24, `boat events <id> --json`): lines are
    // {event: "chat"|"queued"|"text_delta"|..., data: {type, data: {...}, conversationId, timestamp}}
    // — the event kind lives at data.type, the payload at data.data. Normalize
    // this shape into BoatEvent before classification.
    const outer = o.event;
    const d0 = o.data;
    if (typeof outer === "string" && d0 && typeof d0 === "object" && typeof (d0 as { type?: unknown }).type === "string") {
      const dd = d0 as { type: string; data?: Record<string, unknown>; conversationId?: string; promptId?: string; timestamp?: number; text?: string };
      if (dd.type === "text_delta") {
        // transport line, not an event
      } else if (STREAM_LINE_TYPES.has(dd.type)) {
        // done/error/etc: not events
      } else {
        const inner = (dd.data ?? {}) as { content?: string; prompt?: string; status?: string; tools?: unknown };
        events.push({
          id: typeof dd.timestamp === "number" ? String(dd.timestamp) : undefined,
          timestamp: typeof dd.timestamp === "number" ? new Date(dd.timestamp).toISOString() : undefined,
          type: dd.type,
          conversationId: dd.conversationId,
          data: {
            content: inner.content ?? inner.prompt,
            status: inner.status,
            tools: inner.tools,
          },
        });
      }
      continue;
    }
    if (o.type === "event" && o.event && typeof o.event === "object") {
      events.push(o.event as BoatEvent);
    } else if (typeof o.type === "string" && STREAM_LINE_TYPES.has(o.type)) {
      // text_delta / heartbeat / done / reconnect / error: transport lines,
      // not agent events. (text_delta carries conversationId too, so the
      // discriminator is the line type, not the field set.)
    } else {
      events.push(obj as BoatEvent);
    }
  }
  return { events, streamLines, parseErrors };
}

/** Transport line types of the events stream (docs /integrated-agents/conversations). */
const STREAM_LINE_TYPES = new Set(["text_delta", "heartbeat", "done", "reconnect", "error"]);

export function digestConversation(events: BoatEvent[], fallbackId = "unknown"): ConversationDigest {
  const prompts: string[] = [];
  const responses: string[] = [];
  const toolCounts = new Map<string, number>();
  let conversationId = fallbackId;
  let lastEventTimestamp: string | undefined;
  const fileSet = new Set<string>();

  for (const ev of events) {
    if (typeof ev.conversationId === "string" && ev.conversationId) conversationId = ev.conversationId;
    if (typeof ev.timestamp === "string") lastEventTimestamp = ev.timestamp;
    const type = typeof ev.type === "string" ? ev.type : "";
    const data = (ev.data ?? {}) as { content?: unknown; status?: unknown; tools?: unknown };

    if (type === "prompt" || (type === "" && data.status !== undefined && data.content === undefined)) {
      // prompt events carry data.status per the docs; prompt text, when the
      // API exposes it, rides on data.content. Accept both.
      if (typeof data.content === "string") prompts.push(data.content);
    } else if (type === "response") {
      if (typeof data.content === "string" && data.content) responses.push(data.content);
      const tools = Array.isArray(data.tools) ? data.tools : [];
      for (const t of tools) {
        const name = toolName(t);
        if (name) {
          toolCounts.set(name, (toolCounts.get(name) ?? 0) + 1);
          // Heuristic file extraction from tool names is deliberately shallow.
        }
      }
    } else if (type === "steer") {
      if (typeof data.content === "string") prompts.push(`[steer] ${data.content}`);
    }
  }

  // Files mentioned anywhere in prompts + responses (heuristic; a tool-call
  // input that the API strips would need ?tools=names polling to recover).
  const haystack = [...prompts, ...responses].join("\n");
  for (const m of haystack.matchAll(FILE_RE)) fileSet.add(m[0]);

  const toolCalls = [...toolCounts.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((x, y) => y.count - x.count);

  // Test status: honest keyword heuristic over agent text. Not a verdict.
  const tail = responses.slice(-3).join("\n").toLowerCase();
  const testStatus: ConversationDigest["testStatus"] =
    /\b\d+\s+(passed|passing)\b|\ball tests pass|\b\d+\s+tests?\s+pass\b|\btests? (?:are )?green\b/.test(tail)
      ? "pass"
      : /\b\d+\s+failing\b|\btests? fail|\btest.*failed\b/.test(tail)
        ? "fail"
        : "unknown";

  const attempted =
    prompts.length > 0
      ? prompts[0]!.length > 160
        ? `${prompts[0]!.slice(0, 157)}...`
        : prompts[0]!
      : "(no prompt captured in events)";

  return {
    conversationId,
    prompts,
    responses,
    toolCalls,
    filesMentioned: [...fileSet].sort(),
    testStatus,
    lastEventTimestamp,
    attempted,
  };
}

/** Digest a branch from its raw NDJSON text. */
export function digestBranchNdjson(ndjson: string, label: string): ConversationDigest {
  const { events, parseErrors } = parseEventsNdjson(ndjson);
  if (parseErrors.length > 0) {
    // Malformed lines are surfaced, never swallowed: the digest notes them.
    events.push({ type: "response", data: { content: `[digest] ${parseErrors.length} unparseable line(s) in ${label} events` } });
  }
  return digestConversation(events, label);
}

export type Reconciliation = {
  a: ConversationDigest;
  b: ConversationDigest;
  /** The first prompt to send to the NEW conversation on the merged sandbox. */
  injectionPrompt: string;
};

export function buildInjectionPrompt(
  digests: { a: ConversationDigest; b: ConversationDigest },
  mergeReportSummary: { files: number; merged: number; conflicts: number; clean: boolean },
): string {
  const { a, b } = digests;
  const render = (label: string, d: ConversationDigest): string =>
    [
      `### Branch ${label} (conversation ${d.conversationId})`,
      `- Attempted: ${d.attempted}`,
      `- Turns: ${d.prompts.length} prompt(s), ${d.responses.length} response(s)`,
      `- Tool calls: ${d.toolCalls.length === 0 ? "none recorded" : d.toolCalls.map((t) => `${t.name}×${t.count}`).join(", ")}`,
      `- Files mentioned: ${d.filesMentioned.length === 0 ? "none detected" : d.filesMentioned.join(", ")}`,
      `- Last self-reported test status: ${d.testStatus} (keyword heuristic, not a verdict)`,
      `- Last event: ${d.lastEventTimestamp ?? "unknown"}`,
      `- Last agent words: ${d.responses.length > 0 ? d.responses[d.responses.length - 1]!.slice(0, 300) : "(none)"}`,
    ].join("\n");

  return [
    "You are a NEW conversation on a sandbox that was just created by merging two diverged forks of a common base sandbox.",
    "",
    "IMPORTANT — what you are and are not:",
    "- You are NOT either original conversation. Their harness session state could not be merged into you.",
    "- The digests below are mechanical summaries of their event streams. They are lossy.",
    "- The DISK is the source of truth for what exists now. Read it before trusting these summaries.",
    "",
    "## Merge result",
    `Files in report: ${mergeReportSummary.files}. Content-level merged: ${mergeReportSummary.merged}. Conflicts: ${mergeReportSummary.conflicts}. Report clean: ${mergeReportSummary.clean}.`,
    "",
    "## Branch A digest",
    render("A", a),
    "",
    "## Branch B digest",
    render("B", b),
    "",
    "## Your job",
    "1. Run the test suite. If it fails, reconcile: the conflict is between what branch A and branch B assumed, and the digests above tell you what each side intended.",
    "2. Do not redo either branch's work from scratch; verify it.",
    "3. Report what you found, including anything the digests got wrong.",
  ].join("\n");
}
