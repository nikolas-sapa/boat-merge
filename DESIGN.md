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

**File-fidelity (MEASURED 2026-12-22, B-1 spike).** The docs' warning is real: a fork of a RUNNING sandbox carried a write made ~90s before the fork but MISSED one made <5s before — the ~1 min background-snapshot gap exists. Worse, the spike found a data-loss window: forking after `boat stop` while the stop operation is still PENDING yields the PREVIOUS snapshot (~12s of writes lost in the first stopped-fork attempt; after the stop's snapshot completed, the re-fork carried the sentinel). The enforced invariant, in code (`ensureStoppedWithCompletedSnapshot`): stop → poll `boat info <id> --json` until `sandbox.state==="stopped"` AND `lastSnapshotStatus==="completed"` → only then fork. boat-merge refuses to fork from a running sandbox without an explicit `--allow-stop`.

**Transfer choice (MEASURED, FS-1..FS-3).** `boat files get` writes to a LOCAL FILE and prints JSON metadata (`{bytes, endToEnd, id, local, path}`) — the parser reads the staged file and fail-closes on any size mismatch. `boat files put <id> <local> <remote> --json` confirms `{bytes,...}`, roundtrip byte-exact. `boat snapshot pull --json` reports `{homeDir, ...}` and reassembles at `DIR/home_user/<relpath>` — the base tree is served from a full pull via LocalFsStore, no fork needed for reading. `boat files ls --json` returns `{files:[{isDir,isSymlink,mode,modifiedAt,name,path,size}], path, success, truncated}`; the parser keeps regular files only and REFUSES on `truncated:true` (never merge on a partial tree).

**Known platform bug (measured 2026-12-22, reproducible 3×):** `boat snapshot tree` returns 500 Internal Server Error on BOTH sandbox id and snapshot id. It is removed from the happy path; base listing uses the full snapshot pull instead (or `files ls` on a fork). `boat snapshot latest <id> --json` works and is used to resolve the snapshot id.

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

`runLocalVerification`: spawn `bash -lc "<cmd>"` in the merged dir, judge by exit code. `runBoatVerification` [UNVERIFIED]: `boat exec <mergedId> --cwd <dir> --timeout 600 bash -lc "<cmd>"` ([/cli-reference#boat-exec-id-command-](https://docs.boat.dev/cli-reference)) — same rule, same judgment. `gateMerge` accepts only clean-report AND pass-verdict; anything else is REJECTED with a machine-readable reason. `runBoatVerification` parses the measured `boat exec --json` object (V-1 RESOLVED 2026-12-22: exitCode is authoritative — `{commandId, cwd, exitCode, finishedAt, launcherFailed, oomKilled, signal, startedAt, stderr, stderrTruncated, stdout, stdoutTruncated, success, timedOut}`): pass = exitCode 0 && success; timedOut/oomKilled/launcherFailed → rejected; else fail. A CLI-level failure (no JSON, transport) is a rejection, never a pass.

One live-caught bug worth flagging to reviewers: when the verifier runs nested under `node --test`, the child inherits `NODE_TEST_CONTEXT` and the nested run skips all files and exits 0 — fake green. The verifier strips that variable (verifier.ts, the comment "CRITICAL"). On Boat this specific hazard does not exist, but the class of hazard (environment-dependent verifier) is why the verdict comes from a separate process's exit code, not from the merge engine's own opinion.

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

## 4. Spike results (FS/V/B-1: MEASURED 2026-12-22 by Nikolas, gifted box_20) and the remaining E-drills

### Measured (2026-12-22) — wired into code and pinned by tests

| item | result | where in code |
| --- | --- | --- |
| V-1 exec wire | `boat exec <id> --json` → one JSON object; **exitCode authoritative**; also `success`, `timedOut`, `oomKilled`, `launcherFailed`, stdout/stderr + truncated flags | `parseBoatExec`, `runBoatVerification` |
| FS-1 files get | writes to a LOCAL FILE; stdout is metadata `{bytes, endToEnd, id, local, path}`; NOT stdout bytes | `BoatSandboxStore.readFile` (staged cwd, reads `local`, fail-closed size check) |
| FS-2 files put | `<id> <local> <remote> --json` → `{bytes, ...}`; roundtrip byte-exact | `BoatSandboxStore.writeFile` (confirms `bytes`) |
| FS-3 snapshot pull | `--json` → `{dockerDir, homeDir, layers, outputDir, pruned, skippedSymlinks, snapshotId}`; file at `DIR/home_user/<relpath>` | `parseBoatSnapshotPull`, `pullBaseStore` |
| FS-5 files ls | `{files:[{isDir, isSymlink, mode, modifiedAt, name, path, size}], path, success, truncated}` | `parseBoatFilesLs` (regular files only; refuses `truncated:true`) |
| FS-4 snapshot tree | **500 Internal Server Error on BOTH sandbox id and snapshot id — platform bug, reproducible 3×.** Removed from the happy path. `boat snapshot latest --json` works (full snapshot object) | `pullBaseStore` uses latest+full pull |
| B-1 fork fidelity | running-fork gap real (write ~90s before fork present; <5s before → MISSING). **Data-loss window:** fork while stop is still pending yields the PREVIOUS snapshot (~12s lost, first stopped-fork attempt) | `ensureStoppedWithCompletedSnapshot`: stop → poll `info --json` until `state==="stopped"` AND `lastSnapshotStatus==="completed"` → then fork; refuses running sandboxes without `--allow-stop` |
| cost observation | stop response shows `billingMultiplier 0.5` — stopped sandboxes still bill at half rate until archiveAfter (TTL end) | teardown discipline + cost model below |

### E-drills — EXECUTED LIVE 2026-12-24 (all pass; receipts in drill-receipts/)

| drill | verdict | measured |
| --- | --- | --- |
| B-2 history survival | PASS | prompt 79s; stop→safe ≤2s (that run); fork 12s; file survived; `--resume` on the fork recalled the codeword (9s turn); **`conversations` list on the fork is empty — the registry does not follow the fork, the disk memory does** |
| E-1 full mirror | **ACCEPTED** | push 29 files 5.8s; stop→snapshot-completed 13.5s (17×1s polls); forks 13.7/11.9s; prompts (mistral) 28.9s/46.5s; base pull 2.2s; merge 33 files (1 content-merged, 4 added, 0 conflicts); merged fork 12.0s + apply 7.8s; **verify: `npm test` in the merged sandbox, 21/21 pass, exit 0, 1.3s**; merge→verified total 73s |
| E-2 same-line conflict | PASSED | both conversations edited `precision` (3 vs 4): one structured modify-modify conflict, base/A/B lines exactly `precision: 2/3/4`, fail-closed, branches untouched |
| E-3 injection | PASSED (with findings) | injection prompt → new conversation on the merged sandbox; agent cross-checked the disk and confirmed 21/21 green. Findings: (1) the live `boat events --json` shape differs from the docs page — digests were empty at drill time, parser now pinned to the measured shape (`event`/`data.type`/`data.data`, tools at `use.name`); (2) `--resume <branch-id>` on the merged sandbox does NOT return branch memory — branch memory lives on the branch sandboxes; the injection digest is the only bridge, as designed |
| E-4 sabotage gate | PASSED | sabotaged `exclamatory` in the merged sandbox via files put → 19 pass / 2 fail (exactly branch-A's tests) → verifier REJECTED, exit 1. The honesty gate holds on a live sandbox |

Live corrections folded into code on 2024-12-24: `new` has no `--wait` (waits by default); `new`/`fork --json` emit NDJSON event lines (parse the last line); `files ls` is single-level (listFiles walks); `files get` `local` metadata is relative to the CLI cwd; `boat exec` exits non-zero when the sandbox command fails (verifier parses the exec JSON from the error path).

### Cost model (updated 2026-12-24 with drill actuals)

Documented rates (/machines): small $0.018/h, default $0.036/h. box_20 plan (gifted): 12/60/200 starts per min/hour/day, 100 concurrent, 2,000,000 included seconds ≈ 555 h. **The 0.5× stopped-sandbox multiplier makes teardown discipline a cost item, not a courtesy:** every drill DELETES its boxes when done; a forgotten stopped box burns 0.5 × $0.018/h ≈ $0.009/h until its TTL ends.

E-1..E-4 estimate: ~6 small sandboxes × 10 min ≈ 60 machine-min ≈ **$0.018** (or free against the included bucket), ≤ 6 of 200 daily starts, plus per-prompt provider AI usage for the 4 drill conversations (small, fixed prompts). All estimates; measured actuals for the 2026-12-24 run: 8 small sandboxes created across B-2 + E1 + E2 + E3-prompt + E4 (~45 min total sandbox time, ≈ $0.013 at list rate, well inside the box_20 included bucket), 24 starts consumed on the day (200/day limit), all boxes deleted after each drill. Stopped-billing exposure was minutes, not hours.

## 5. Local evidence (exact commands, run 2026-12-18, macOS arm64, Node v26.11.1)

```
npm install                     # 3 packages (typescript, @types/node) — zero runtime deps
npm run build                   # tsc, clean
node --test dist/test/          # ℹ tests 55  ℹ pass 55  ℹ fail 0
node dist/scripts/lww-proof.js  # diff3: 0 conflicts, pass, 0 failed
                                # take-a: 0 conflicts (looks clean), fail, 1 failed
                                # take-b: 0 conflicts (looks clean), fail, 1 failed
node dist/src/cli.js merge --base test/fixtures/app/base \
  --a test/fixtures/app/branch-a --b test/fixtures/app/branch-b \
  --out /tmp/merged --verify "npm test"
                                # → applied 6 file(s), 0 conflict file(s)
                                # → MERGE ACCEPTED: clean report + verification passed.
```

Test coverage map: `test/diff3.test.ts` (13 line-level cases: every clean and conflict class), `test/engine.test.ts` (9 tree-level: every status, fail-closed apply, conflict side-files, LWW baselines), `test/e2e.test.ts` (6: fixture conflict structure, resolution mechanics, merged 22/22 green, both LWW reds, CLI spawn e2e with resolutions), `test/verifier.test.ts` (3: sabotage rejected, bad command fails, unclean report rejected pre-command), `test/conversations.test.ts` (6: documented NDJSON shapes, malformed-line surfacing, digest, injection prompt), `test/boat-wire.test.ts` (17: argv builders match the CLI reference, ALL MEASURED wire shapes pinned (exec/files-ls/get/put/snapshot-latest/pull/info), the B-1 wait-until-completed logic on a mocked poller including the timeout guard, GATE refuses on the real captured blocked output / passes on canStart, forkSandbox .id parsing). Fixture drill classes: 3 shared files with two-sided different-hunk edits, add/add, delete-vs-edit, identical binary change, 5+ non-overlapping adds.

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

1. ~~Wire formats unverified~~ RESOLVED 2026-12-22: measured and pinned by unit tests (`test/boat-wire.test.ts`); `snapshot tree` 500 bug found and routed around.
2. ~~Fork-of-running gap~~ MEASURED 2026-12-22: gap real (~90s write present, <5s missing); the sharper finding is the pending-stop data-loss window (~12s), now enforced as a wait in code (`ensureStoppedWithCompletedSnapshot`). Residual risk: the `info` polling shape is tolerant-parsed (top-level or nested fields) — one live `boat info --json` capture would pin it fully.
3. **Verifier authority**: `npm test` inside the merged sandbox only proves what the tests cover. The report JSON (every file, every decision) is the audit trail; it is designed to be diffable/reviewable.
4. **Harness-session divergence**: two conversations resumed on the same merged machine can both write files — the same race any two-agent workflow has. Out of scope for the merge primitive; the reconciler's prompt tells the new conversation to run the tests first for exactly this reason.
5. **node:test nested-run hazard**: documented in §2.4; the verifier strips NODE_TEST_CONTEXT. Any other env-dependent verifier hazard would produce fake green — the defense is the separate-process exit code plus the rejection drills (E-4).
6. **Trial account constraints**: 2 active sandboxes cap the spike's parallelism; the plan above never needs more than 4 alive at once (fits the $20 tier's 100 once subscribed).
