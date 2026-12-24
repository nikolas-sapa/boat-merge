// Conversation reconciler tests on a synthetic NDJSON sample that follows the
// documented events shape (https://docs.boat.dev/integrated-agents/conversations):
// stream line types text_delta | event | heartbeat | done, event objects with
// data.content / data.tools / data.status, conversationId on every event.

import test from "node:test";
import assert from "node:assert/strict";

import { parseEventsNdjson, digestConversation, digestBranchNdjson, buildInjectionPrompt } from "../src/conversations.js";

const BRANCH_A_NDJSON = [
  // A live-stream line carrying reply text (text_delta), per the docs table.
  JSON.stringify({ type: "text_delta", text: "Fix", messageId: "m1", conversationId: "conv-a", promptId: "p1", offset: 0 }),
  JSON.stringify({ type: "heartbeat" }),
  // Wrapped event line: the stream's {type:"event", event:{...}} form.
  JSON.stringify({
    type: "event",
    event: { id: "e1", timestamp: "2026-12-17T10:00:00Z", type: "prompt", conversationId: "conv-a", promptId: "p1", data: { status: "started" } },
  }),
  JSON.stringify({
    type: "event",
    event: {
      id: "e2",
      timestamp: "2026-12-17T10:00:05Z",
      type: "response",
      conversationId: "conv-a",
      promptId: "p1",
      data: {
        content: "I added the exclaim transform to pipeline.js and created src/shout.js with tests.",
        tools: [{ name: "edit" }, { name: "edit" }, { name: "bash" }],
      },
    },
  }),
  JSON.stringify({
    type: "event",
    event: {
      id: "e3",
      timestamp: "2026-12-17T10:01:00Z",
      type: "response",
      conversationId: "conv-a",
      promptId: "p1",
      data: { content: "All tests pass: 6 passing. Branch A feature X is done.", tools: [] },
    },
  }),
  // Bare event objects (the GET /events poll form) must also parse.
  JSON.stringify({ id: "e4", timestamp: "2026-12-17T10:02:00Z", type: "prompt", conversationId: "conv-a", promptId: "p2", data: { status: "done" } }),
  JSON.stringify({ type: "done", promptRun: { status: "finished" } }),
].join("\n");

const BRANCH_B_NDJSON = [
  JSON.stringify({ id: "f1", timestamp: "2026-12-17T11:00:00Z", type: "response", conversationId: "conv-b", promptId: "q1", data: { content: "Added repeat to pipeline.js and src/repeat.js. Tests: 2 failing initially, then fixed.", tools: [{ name: "write" }] } }),
].join("\n");

test("parseEventsNdjson: stream lines, wrapped events, bare events, heartbeats", () => {
  const { events, streamLines, parseErrors } = parseEventsNdjson(BRANCH_A_NDJSON);
  assert.equal(parseErrors.length, 0);
  assert.equal(streamLines.length, 7);
  // prompt events + response events only; text_delta/heartbeat/done are not events
  assert.equal(events.length, 4);
  assert.equal(events[0]!.type, "prompt");
  assert.equal(events[1]!.type, "response");
});

test("parseEventsNdjson: malformed lines are surfaced, never swallowed", () => {
  const { events, parseErrors } = parseEventsNdjson('{"ok":1}\n{broken json\n{"ok":2}');
  assert.equal(parseErrors.length, 1);
  assert.match(parseErrors[0]!, /line 2/);
  assert.equal(events.length, 2);
  // Through the digest entry point, the malformed lines are recorded in the
  // digest itself (a note event), so nothing is silently dropped.
  const d = digestBranchNdjson('{broken json\n', "x");
  assert.match(d.responses.join(" "), /unparseable line/);
});

test("digestConversation: counts, tools, files, test-status heuristic", () => {
  const { events } = parseEventsNdjson(BRANCH_A_NDJSON);
  const d = digestConversation(events, "conv-a");
  assert.equal(d.conversationId, "conv-a");
  assert.equal(d.responses.length, 2);
  assert.equal(d.toolCalls.find((t) => t.name === "edit")?.count, 2);
  assert.equal(d.toolCalls.find((t) => t.name === "bash")?.count, 1);
  assert.ok(d.filesMentioned.includes("pipeline.js"));
  assert.ok(d.filesMentioned.includes("src/shout.js"));
  assert.equal(d.testStatus, "pass");
  assert.equal(d.lastEventTimestamp, "2026-12-17T10:02:00Z");
});

test("digestConversation: fail heuristic", () => {
  const { events } = parseEventsNdjson(BRANCH_B_NDJSON);
  const d = digestConversation(events, "conv-b");
  assert.equal(d.testStatus, "fail");
  assert.ok(d.filesMentioned.includes("src/repeat.js"));
});

test("digestBranchNdjson: end-to-end digest of a branch", () => {
  const d = digestBranchNdjson(BRANCH_A_NDJSON, "branch-a");
  assert.match(d.attempted, /no prompt captured|exclaim|status/); // prompts carry status in this sample
  assert.equal(d.conversationId, "conv-a");
});

test("buildInjectionPrompt: contains both digests, merge numbers, and the honest disclaimer", () => {
  const a = digestBranchNdjson(BRANCH_A_NDJSON, "branch-a");
  const b = digestBranchNdjson(BRANCH_B_NDJSON, "branch-b");
  const prompt = buildInjectionPrompt({ a, b }, { files: 9, merged: 2, conflicts: 0, clean: true });
  assert.match(prompt, /NEW conversation/);
  assert.match(prompt, /NOT either original conversation/);
  assert.match(prompt, /lossy/);
  assert.match(prompt, /DISK is the source of truth/);
  assert.match(prompt, /conv-a/);
  assert.match(prompt, /conv-b/);
  assert.match(prompt, /edit×2/);
  assert.match(prompt, /Conflicts: 0/);
  assert.match(prompt, /keyword heuristic, not a verdict/);
});

// MEASURED live shape (2026-12-24, `boat events <id> --json`): outer "event"
// field, kind at data.type, payload at data.data — different from the docs
// page's stream shape. Pinned here with the real structure from bx_duvkqv6d.
const MEASURED_LIVE_EVENTS = [
  JSON.stringify({ data: { conversationId: "c1", id: "qp-1", timestamp: 1798125330728, type: "prompt", data: { is_reverted: false, prompt: "add exclamatory", status: "finished" } }, event: "chat" }),
  JSON.stringify({ data: { conversationId: "c1", id: "qp-2", timestamp: 1798125331000, type: "response", data: { content: "I'll look at the project first." } }, event: "chat" }),
  JSON.stringify({ data: { conversationId: "c1", id: "qp-3", timestamp: 1798125331100, type: "response", data: { tools: [{ use: { id: "e1", name: "Bash", input: { command: "ls" }, type: "tool_use" } }, { use: { id: "e2", name: "Edit", input: {}, type: "tool_use" } }] } }, event: "chat" }),
  JSON.stringify({ data: { conversationId: "c1", id: "qp-4", timestamp: 1798125331200, type: "response", data: { content: "All 21 tests pass." } }, event: "chat" }),
  JSON.stringify({ event: "text_delta", data: { text: "delta" } }),
].join("\n");

test("MEASURED live shape (2026-12-24): event/chat wrapper, use.name tools, prompt payload", () => {
  const d = digestBranchNdjson(MEASURED_LIVE_EVENTS, "A");
  assert.equal(d.conversationId, "c1");
  assert.equal(d.responses.length, 2);
  assert.equal(d.prompts.length, 1);
  assert.equal(d.attempted, "add exclamatory"); // prompt text rides data.prompt
  assert.equal(d.toolCalls.find((t) => t.name === "Bash")?.count, 1);
  assert.equal(d.toolCalls.find((t) => t.name === "Edit")?.count, 1);
  assert.equal(d.testStatus, "pass");
});
