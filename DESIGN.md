# DESIGN — boat-merge

Fork exists on Boat (`boat fork`, [docs: /snapshots/resume-and-fork](https://docs.boat.dev/snapshots/resume-and-fork)). Merge does not. This document is the design for the missing primitive and the exact plan to prove it live, with every claim traceable to a public doc page or a local test.

Audience: Boat's engineers. Standard: nothing here is claimed to work on Boat until the live spike ran it. Everything below that has NOT run on Boat is marked **[UNVERIFIED]** with the spike item id that will verify it.

## 1. The thesis

Boat's model is "cloud computers for agents": full root Linux VM sandboxes with integrated coding agents, snapshots, and fork ([/concepts], [/snapshots]). Fork creates branches; the product gap is that branches never come back together. Concretely, the recipe for parallel agents ([/recipes/parallel-agents](https://docs.boat.dev/recipes/parallel-agents)) tells you to fork N sandboxes, run N conversations, and then… nothing. Each branch is a dead end. The workflow it implies — many agents, one repo — is exactly the workflow that needs merge, and merge is the one primitive the docs do not mention anywhere (checked: /snapshots, /snapshots/resume-and-fork, /cli-reference have no merge, no un-fork, no recombine).

The counterintuitive part (borrowed from the [cpu-vs-gpu-rendering](https://boat.dev/blog/cpu-vs-gpu-rendering) school of artifact): the hard half of merge is not the text algorithm — diff3 is 50-year-old, well-understood machinery. The hard half is the *trust boundary*: a merge that says "done" is worthless. boat-merge's invariant is that a merge is accepted only if (a) the report is conflict-free and (b) the merged tree's own test suite passes **in a fresh fork** — verified by execution, never self-reported. The verifier is the product.

## 2. Architecture

```
            ┌──────────────────────────────────────────────────┐
            │                     CLI (src/cli.ts)             │
            │   merge (local)      boat-merge (live, GATED)    │
            └───────┬──────────────────────────┬───────────────┘
                    │                          │
        ┌───────────▼───────────┐   ┌──────────▼─────────────────────┐
        │   SnapshotStore       │   │ gate: boat limits --json       │
        │  LocalFsStore (tests) │   │ canStart must be true          │
        │  BoatStore     [UV]   │   └──────────┬─────────────────────┘
        └───────────┬───────────┘              │
                    │                          ▼
        ┌───────────▼──────────────────────────────────────────────┐
        │ engine (src/engine.ts)                                   │
        │  computeMerge: base × A × B → MergeReport (per-file      │
        │  status + action; conflicts carry base/a/b content)      │
        │  applyMerge: report → fresh fork of base (fail-closed)   │
        └───────┬──────────────────────────────────┬───────────────┘
                │                                  │
   ┌────────────▼───────────┐         ┌────────────▼─────────────────┐
   │ diff3 (src/diff3.ts)   │         │ verifier (src/verifier.ts)   │
   │ line-level 3-way merge │         │ run tests in merged result   │
   │ self-implemented       │         │ pass | fail | rejected       │
   └────────────────────────┘         └──────────────────────────────┘
                                       │
                          ┌────────────▼─────────────────┐
                          │ conversations.ts             │
                          │ events NDJSON → per-branch   │
                          │ digest → injection prompt    │
                          └──────────────────────────────┘
```

### 2.1 SnapshotStore

One interface, two implementations:

- **LocalFsStore** — a directory tree. What every local test uses. This is the honest stand-in: the merge engine is pure over `listFiles/readFile/writeFile`, so everything except the Boat wire format is testable with zero spend.
- **BoatStore** — [UNVERIFIED] over the boat CLI. Two flavors:
  - `BoatSandboxStore` (a live sandbox disk): `boat files ls|get|put|rm` ([/cli-reference](https://docs.boat.dev/cli-reference), section "files"). 
  - `BoatSnapshotStore` (an exact snapshot): `boat snapshot tree <id>` for listings and `boat snapshot pull <id> -o DIR --path <path>` per file ([/cli-reference#boat-snapshot-latest|tree|pull](https://docs.boat.dev/cli-reference); the page notes pull "works while the sandbox is stopped" and reassembles under `home_user/`).

**File-fidelity decision (the fork-fidelity trap).** The fork docs state: "A fork of a **running** sandbox uses its last background snapshot. Writes from the last minute or so can be missing from the fork. For an exact copy, save a saved snapshot first" ([/snapshots/resume-and-fork](https://docs.boat.dev/snapshots/resume-and-fork)). boat-merge therefore reads the BASE from an exact named snapshot (`boat snapshot <id> <name> --exact`), never from a running sandbox's live disk, and forks branches from that snapshot moment. Branch trees are read from the fork sandboxes' live disks (they are the work). Skipping this rule would make the base→branch diffs silently wrong by up to ~60s of writes.

**Transfer choice.** Per-file `boat files put` for the applier (the docs promise "replaces the file on the sandbox at once, keeps its permissions", any size) instead of `boat push` (which filters by git-tracked files — wrong semantics for a merged tree) or `boat scp` (works, but no permission guarantee documented). Bulk alternative: stage locally, `boat scp -r`. Spike item FS-6.

### 2.2 Merge engine

Tree level (per path, over the union of base/A/B paths):

| status | condition | action |
| --- | --- | --- |
| unchanged | all three equal | keep-base |
| added-a / added-b | only one branch has it | take-a / take-b |
| added-both (equal) | A and B added identical bytes | take-a (either) |
| added-both (differ) | conflict `add-add` (text hunks or binary) | conflict |
| modified-a / modified-b | one branch changed, other == base | take-a / take-b |
| modified-both (equal) | same change on both sides | take-a (either) |
| modified-both (text) | diff3 merges clean | take-merged |
| modified-both (text) | diff3 conflicts | conflict `modify-modify` |
| modified-both (binary) | bytes differ | conflict `binary` |
| deleted-a / deleted-b, other side == base | clean delete | delete |
| deleted-a / deleted-b, other side modified | conflict `delete-modify` | conflict |
| deleted-both | both removed | keep-base (absent from fork) |

Content level: `src/diff3.ts`, self-implemented (justification in the file header: the semantics ARE the artifact; the npm `diff3` package would outsource exactly the part a reviewer must be able to read, and adds a dependency for ~150 lines of standard algorithm from Khanna, Kunal & Pierce 2007). Algorithm: LCS diff base→A and base→B, group hunks whose base ranges overlap (two zero-length insertions at the same offset also group), then per group: one side only → take it; both → equal replacements collapse, unequal → conflict with baseLines/aLines/bLines attached. Conservative on ambiguous adjacency (an insertion at the left edge of the other side's replacement starts its own region — deterministic, documented, over-conflicts rather than under-merges).

**Never silently lose work:** every conflict carries the full base/a/b region content in `MergeReport.conflicts[].hunks`, the merged file gets git-style `<<<<<<< a` markers, and the applier writes `.merge-A` / `.merge-B` side files. A conflicted merge fails closed: `applyMerge` refuses without `allowConflicts`, and the CLI exits non-zero.

**Policies:** `diff3` (the product), `take-a`/`take-b` (naive LWW baselines, union tree, named side wins shared files). The baselines exist to be proven red — see §4.

### 2.3 Applier

`applyMerge(report, base, {a, b}, target)`. Contract: the target starts as a **fresh fork of base** — on Boat, `boat fork <baseSnapshotSandbox>`; locally, a copy of the base tree. The applier writes only the deltas (take-*, merged content, conflict markers), deletes clean deletions, and never touches the source sandboxes. The merged result is a new sandbox id, which is also the honest audit story: nothing is mutated in place.

### 2.4 Verifier

`runLocalVerification`: spawn `bash -lc "<cmd>"` in the merged dir, judge by exit code. `runBoatVerification` [UNVERIFIED]: `boat exec <mergedId> --cwd <dir> --timeout 600 bash -lc "<cmd>"` ([/cli-reference#boat-exec-id-command-](https://docs.boat.dev/cli-reference)) — same rule, same judgment. `gateMerge` accepts only clean-report AND pass-verdict; anything else is REJECTED with a machine-readable reason. One live-caught bug worth flagging to reviewers: when the verifier runs nested under `node --test`, the child inherits `NODE_TEST_CONTEXT` and the nested run skips all files and exits 0 — fake green. The verifier strips that variable (verifier.ts, the comment "CRITICAL"). On Boat this specific hazard does not exist, but the class of hazard (environment-dependent verifier) is why the verdict comes from a separate process's exit code, not from the merge engine's own opinion.

### 2.5 Conversation reconciler

Boat conversations keep memory in the harness's native session files under `/home/user`; snapshots include them, so resume/fork restore them ([/integrated-agents/conversations](https://docs.boat.dev/integrated-agents/conversations), "Conversations survive a stop"). Consequence, read straight off the docs: after the merge, BOTH branches' full histories exist on the merged machine and `boat prompt --resume <id>` continues either with full memory. What does NOT exist is a merged history: there is no documented way to fuse two harness sessions into one, and a new conversation starts empty.

So the reconciler does what is honest: it parses each branch's event stream (`boat events <id> --convo <cid> --json`, NDJSON — documented line types `text_delta | event | heartbeat | done | reconnect | error`, event fields `data.content`, `data.tools`, `data.status`, cursor = base64url of `<timestamp>:<id>`), builds a mechanical per-branch digest (prompts, responses, tool-call counts, files mentioned, keyword-based test status labeled "not a verdict"), and generates the first prompt for the merged sandbox's new conversation — which tells the agent, in its first lines, that it is NOT either original conversation, that the digests are lossy, and that the disk is the source of truth. Both original conversation ids are printed so the operator can resume them directly.

**This is summary injection, not memory merge.** Stated in the prompt itself, in README, and here. A true memory merge would require the harnesses to expose session files in a documented, mergeable format — worth a feature request to Boat (the merged sandbox already carries both `~/.claude`-style session dirs; a harness-level "resume both, interleave" is plausible future work).

## 3. The fixture

`test/fixtures/app/` — a 20+ file TypeScript project ("textstats": stats/text/util packages, transform registry, config, version, legacy module), run by Node's native type stripping (no build step inside the sandbox):

- **Shared-file edits on both branches, different hunks** (3 files, clean three-way merge): `src/pipeline.ts` (A adds `exclamatory` top region, B adds `summarize` bottom region), `src/config.ts` (A extends defaults, B extends limits), `src/version.ts` (A changelog entry, B build-channel const).
- **add/add, legit conflict case**: `src/format/pretty.ts` — two honest, different printers. The engine cannot decide; the fixture records a resolution (A's aligned variant wins; the CLI consumes its stable width).
- **delete-vs-edit**: `src/legacy/legacy-format.ts` — B deletes the deprecated module, A edits it. Resolution recorded: deletion wins.
- **binary changed identically**: `assets/banner.bin` — both branches write the same v2 bytes; merges clean.
- **Non-overlapping adds (5+)**: `src/text/shout.ts` + test (A), `src/util/memoize.ts` (A), `src/text/echo.ts` + test (B), `src/util/rate-limit.ts` (B), plus branch tests.

Resolution mechanics: `resolveConflicts(report, {path: "take-a"|"take-b"|"delete"})` returns a NEW report with the decision recorded (`report.resolutions`), refuses unknown/non-conflicted paths, and only reports clean when EVERY conflict carries a recorded decision. The CLI takes `--resolutions <file>`. This is the API boundary between "the engine cannot decide" and "the operator decided, here is the record" — not an automatic resolver.

Proven (§5 for exact commands): resolved diff3 merge → 22/22 green; naive take-a → fail; naive take-b → fail. Both naive baselines report ZERO conflicts — they look fine. That is the artifact's one-line argument: without a real merge and a real verifier, broken state ships looking clean.

## 4. Live-spike plan (the ONLY phase that touches Boat)

Gate, in code and in procedure: **nothing runs until the subscription is active.** The gate is `boat limits --json` → `canStart: true` (`assertLiveUnlocked`, unit-tested against the live-captured blocked output). Live on 2026-12-17 the account returned `"blockedReason":"subscription_required","canStart":false`; `boat fork/exec/files/prompt` were not executed at all during this build.

### Pre-flight (read-only, allowed even now)

- P-1 [DONE] `boat --help`, subcommand `--help` for fork/files/exec/events/snapshot — surface confirmed.
- P-2 [DONE] `boat limits --json` — captured; blocked; trial limits (2 sandboxes, 5/25/75 starts per min/hour/day).

### Spike items (in order; each blocks the next)

- **B-1 fork fidelity**: create one small sandbox, write a sentinel file, wait 90s, `boat fork`, check the sentinel is MISSING (proving the background-snapshot gap from the docs), then `boat snapshot --exact` + fork from stopped state, check sentinel PRESENT. Decides: does the exact-snapshot base rule bind in practice.
- **B-2 stopped-fork completeness**: `boat stop`, then `boat fork` — docs say "a fork of a stopped sandbox has everything". Verify the conversation history of a prompted conversation survives into the fork (`boat conversations` in the fork).
- **FS-1 `boat files get`**: is stdout raw bytes? ([/cli-reference] describes "Any size; a cut connection resumes" without the wire form).
- **FS-2 `boat files put`**: argument form (local source → sandbox dest vs stdin); permission preservation.
- **FS-3 `boat snapshot pull --path`**: where does `--path /home/user/app/...` land under `-o DIR` (docs say reassembly under `home_user/`)?
- **FS-4 `boat snapshot tree` output shape**: JSON or lines; fields. Pin the parser.
- **FS-5 `boat files ls --json` output shape**: entry field names (path? name?).
- **FS-6 bulk write**: time `boat files put` per file vs one `boat scp -r` for the fixture tree; pick one, keep the other as fallback.
- **V-1 `boat exec --json` exit-code field**: confirm the sandbox command's exit status surfaces in --json (or that the CLI process exit code carries it) — the verifier's judgment depends on it.
- **E-1 full local mirror**: push the fixture base into a small sandbox (`boat push` or `boat files put`), snapshot `--exact`, fork twice, prompt two conversations with the A/B tasks (`boat prompt <id> --new ...`), let them finish, then run the merge. Success bar: the merged sandbox passes the fixture suite via `boat exec`, exit 0, and the report is conflict-free.
- **E-2 conflict drill**: same, but make both conversations edit the same line; confirm the structured conflict (kind, hunks, side files) round-trips, the CLI exits non-zero, and nothing on the branch sandboxes changed.
- **E-3 injection drill**: on the merged sandbox, send the generated injection prompt to a NEW conversation (`boat prompt <mergedId> --new`); verify the agent references both digests and does not redo work. Also verify `boat prompt --resume <A-id>` works on the merged machine (both histories present).
- **E-4 rejection drill**: sabotage one file in the merged sandbox (`boat files put` a broken hunk), rerun verification, confirm REJECTED and that the CLI exit code is non-zero.

### Cost estimate (documented rates, ESTIMATES not measurements)

Machine sizes and rates from [/machines](https://docs.boat.dev/machines): small = $0.018/h (2 vCPU, 4 GB), default = $0.036/h. Fork counts as one start; trial limits 5/min, 25/h, 75/day, 2 active sandboxes (live `boat limits`).

Plan (all `small`, `--ttl 600` = 10 min, auto-stopped):

| step | sandboxes | machine-minutes | est. cost |
| --- | --- | --- | --- |
| B-1/B-2 fidelity | 3 (base + 2 forks) | 30 | ~$0.009 |
| E-1/E-2 merge drills | 4 (base + 2 branch forks + merged fork) | 40 | ~$0.012 |
| E-3/E-4 injection + rejection (reuse E-1 merged fork) | 0 new | 20 | ~$0.006 |
| headroom / retries ×2 | — | ~60 | ~$0.018 |
| **total machine time** | | **~150 min** | **~$0.045** |

Starts used: ≤ 12 of the daily 75. AI usage: the two branch conversations and one merged conversation each consume per-prompt model tokens (billed per provider, outside Boat machine cost) — keep prompts small and fixed; E-1..E-4 need ~4 prompts total. If the subscription plan includes VM hours, machine time comes out of the included bucket first (plan tiers in live `boat limits`: box_20 = 2,000,000 included seconds ≈ 555 h). Nothing here approaches it.

## 5. Local evidence (exact commands, run 2026-12-18, macOS arm64, Node v26.11.1)

```
npm install                     # 3 packages (typescript, @types/node) — zero runtime deps
npm run build                   # tsc, clean
node --test dist/test/          # ℹ tests 46  ℹ pass 46  ℹ fail 0
node dist/scripts/lww-proof.js  # diff3: 0 conflicts, pass, 0 failed
                                # take-a: 0 conflicts (looks clean), fail, 1 failed
                                # take-b: 0 conflicts (looks clean), fail, 1 failed
node dist/src/cli.js merge --base test/fixtures/app/base \
  --a test/fixtures/app/branch-a --b test/fixtures/app/branch-b \
  --out /tmp/merged --verify "npm test"
                                # → applied 6 file(s), 0 conflict file(s)
                                # → MERGE ACCEPTED: clean report + verification passed.
```

Test coverage map: `test/diff3.test.ts` (13 line-level cases: every clean and conflict class), `test/engine.test.ts` (9 tree-level: every status, fail-closed apply, conflict side-files, LWW baselines), `test/e2e.test.ts` (6: fixture conflict structure, resolution mechanics, merged 22/22 green, both LWW reds, CLI spawn e2e with resolutions), `test/verifier.test.ts` (3: sabotage rejected, bad command fails, unclean report rejected pre-command), `test/conversations.test.ts` (6: documented NDJSON shapes, malformed-line surfacing, digest, injection prompt), `test/boat-store.test.ts` (8: arg builders match the CLI reference, tree/ls parsers, GATE refuses on the real captured blocked output, GATE passes on canStart). Fixture drill classes: 3 shared files with two-sided different-hunk edits, add/add, delete-vs-edit, identical binary change, 5+ non-overlapping adds.

## 6. Doc pages used (all read 2026-12-17/18 via https://r.jina.ai/)

- /snapshots — how snapshots work
- /snapshots/resume-and-fork — fork semantics, background-snapshot gap, exact-copy rule
- /snapshots/whats-saved — snapshot exclusions (~/.cache, docker layer cache, .boatignore)
- /snapshots/download-and-delete — pull/download semantics
- /snapshots/stop — stop = snapshot, 14-day retention
- /integrated-agents/conversations — events NDJSON shape, conversation persistence, parallel turns
- /recipes/parallel-agents — fork-per-agent pattern, start limits, pacing
- /cli-reference — files ls|get|put|rm, exec, snapshot latest|tree|pull, fork, prompt, events, limits
- /machines — sizes, vCPU/RAM/disk, hourly rates
- /limits + live `boat limits --json` — trial limits, blocked state, overage rates
- https://boat.dev/blog/cpu-vs-gpu-rendering — reference artifact style

## 7. Open risks

1. **Wire formats unverified** (FS-1..FS-5): the BoatStore parsers accept both plausible shapes and are unit-tested, but the live spike must pin them. Contained: all parsing is isolated in boat-store.ts pure helpers.
2. **Fork-of-running gap** (B-1): if the 60s background-snapshot gap is wider than documented under load, base fidelity breaks in ways diff3 cannot see. Mitigated by the exact-snapshot rule; must be proven by B-1.
3. **Verifier authority**: `npm test` inside the merged sandbox only proves what the tests cover. The report JSON (every file, every decision) is the audit trail; it is designed to be diffable/reviewable.
4. **Harness-session divergence**: two conversations resumed on the same merged machine can both write files — the same race any two-agent workflow has. Out of scope for the merge primitive; the reconciler's prompt tells the new conversation to run the tests first for exactly this reason.
5. **node:test nested-run hazard**: documented in §2.4; the verifier strips NODE_TEST_CONTEXT. Any other env-dependent verifier hazard would produce fake green — the defense is the separate-process exit code plus the rejection drills (E-4).
6. **Trial account constraints**: 2 active sandboxes cap the spike's parallelism; the plan above never needs more than 4 alive at once (fits the $20 tier's 100 once subscribed).
