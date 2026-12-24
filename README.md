# boat-merge

[![CI](https://github.com/nikolas-sapa/boat-merge/actions/workflows/ci.yml/badge.svg)](https://github.com/nikolas-sapa/boat-merge/actions/workflows/ci.yml)

**Boat ships fork for sandboxes. Nobody ships merge. This is the missing half.**

`boat fork` copies a sandbox so two agents can diverge from one machine ([fork docs](https://docs.boat.dev/snapshots/resume-and-fork)). But when both branches did real work, there is no way back to ONE machine. boat-merge takes the base snapshot and the two fork trees, computes a real three-way merge (content-level diff3 for text, structured conflicts for the rest), writes the result into a **fresh fork of the base**, injects a digest of both branches' conversations into a new conversation, and — the part that makes it trustworthy — **runs the merged tree's own test suite and REJECTS the merge if the tests fail**. No self-reported success anywhere.

> **Status: prototype — merge/verifier logic local-green, wire formats MEASURED live (2026-12-22), end-to-end drills pending an agent provider.** All merge/verifier logic is committed and testable against directory trees (55/55 tests). The FS/V/B-1 spikes ran live (gifted box_20): every CLI wire format boat-merge depends on is measured and pinned by unit tests; `boat snapshot tree` turned out to 500 (platform bug) and is routed around. What remains: the E-1..E-4 drills on real sandboxes with real agent conversations (`scripts/e-drills.ts`, ready to run, double-gated) once the agent provider is configured. DESIGN.md has the full spike ledger.

## The one-table argument

Same fixture, three policies. The naive baselines report **zero conflicts** — they look clean — and their tests fail. Only the three-way merge is green.

```
policy                                      report-conflicts  verifier   failed-tests
diff3 (boat-merge)                          2 (resolved*)     pass       0
naive take-a (LWW: A wins shared files)     0                 fail       1
naive take-b (LWW: B wins shared files)     0                 fail       2
```

\* the two structural conflicts the engine surfaces (add/add on one new file,
delete-vs-edit on a deprecated module) — closed by a recorded operator
decision (`resolveConflicts`), never auto-guessed. The LWW baselines never
report them at all.

Reproduce: `node dist/scripts/lww-proof.js` (after `npm install && npm run build`).

Zero-conflicts and broken are compatible states. That is the whole argument for shipping merge with a verifier, not merge alone.

## 20-second demo (sketch — live run needs the subscription; gate in code)

```
# today, locally, zero Boat spend (directory trees stand in for sandboxes):
node dist/src/cli.js merge --base test/fixtures/app/base \
  --a test/fixtures/app/branch-a --b test/fixtures/app/branch-b \
  --out /tmp/merged --resolutions resolutions.json --verify "npm test"
# -> conflicts surface (add/add, delete-vs-edit), a decision is recorded,
#    applied, verified: MERGE ACCEPTED, 22/22 fixture tests green.

# on Boat, once the subscription is active (live-spike plan: DESIGN.md):
node dist/src/cli.js boat-merge --base-sandbox bx_base --a-sandbox bx_A --b-sandbox bx_B --verify-cmd "npm test"
# gate first: boat limits --json must say canStart, or it exits without spending.
```

## The fixture (20+ file TypeScript project)

`test/fixtures/app/` — a real project shape, not a sketch:

| drill | where | what the merge does |
| --- | --- | --- |
| shared-file edits on both branches, different hunks | `src/pipeline.ts`, `src/config.ts`, `src/version.ts` | content-level diff3, clean |
| add/add: same new file, two different implementations | `src/format/pretty.ts` | structured conflict → operator resolution recorded |
| delete-vs-edit | `src/legacy/legacy-format.ts` (B deletes, A edits) | structured conflict `delete-modify` → resolution: deletion wins |
| binary changed identically | `assets/banner.bin` | clean, no conflict |
| non-overlapping new files (5+) | `shout.ts`, `memoize.ts`, `echo.ts`, `rate-limit.ts`, branch tests | added-a / added-b |

The merged tree passes all 22 test cases (17 base + 3 from A + 2 from B). The suite runs on Node's native TypeScript stripping — no build step inside the sandbox.

## Honest limitations

- **Conversation reconciliation is summary injection, not memory merge.** Boat conversations keep their memory in the harness's native session files under `/home/user` ([docs](https://docs.boat.dev/integrated-agents/conversations)); after the merge both histories exist on the merged machine and either can be resumed — but a NEW conversation starts with neither. The injected prompt is a mechanical digest of both branches' event streams, lossy by construction, and says so to the agent in its first line.
- **Conflicts are surfaced, not auto-resolved.** add/add, delete/modify, and overlapping edits produce structured conflicts; resolution is an explicit recorded decision (`resolveConflicts` / `--resolutions`), never a guess.
- **No rename detection, no directory merges.** A file moved by both branches is an add/add + delete pair.
- **Diff is O(n·m) LCS** — exact and deterministic, fine for source files; pathological for huge generated files. Swap point for Myers/patience is isolated to one function.
- **The verifier is only as good as the test suite.** A merge of two branches that both break a file no test touches will be "verified". The report JSON is the audit trail either way.
- **Fork fidelity**: a fork of a RUNNING sandbox uses its last background snapshot and can miss the last ~60s of writes ([docs](https://docs.boat.dev/snapshots/resume-and-fork)). boat-merge therefore reads the base from an exact named snapshot (`boat snapshot <id> <name> --exact`). Protocol requirement, enforced in the live plan, not yet executed.
- **`.boatignore`d and `~/.cache` content is not in snapshots** ([docs](https://docs.boat.dev/snapshots/whats-saved)): merged sandboxes rebuild caches like any fork; the live plan reinstalls dependencies before verifying.
- **Live numbers pending.** Every Boat-side claim in DESIGN.md is marked UNVERIFIED with a spike-item id until the subscription exists. No cost or latency figure in this repo is a measurement; estimates are labeled as estimates.

## What is proven locally vs what needs Boat

| Proven locally (55 tests) / measured live (2026-12-22) | Still needs Boat (E-drills) |
| --- | --- |
| diff3 line merge, every conflict class | real conversations + merge in E-1 |
| tree statuses: add/add, delete/modify, binary, modify/modify | E-2 conflict drill on live branches |
| 20+ file fixture e2e: merge green (22/22), LWW baselines red | E-3 injection drill on a merged sandbox |
| verifier rejection (sabotaged hunk → REJECTED) | E-4 rejection drill on a merged sandbox |
| conversation digest on documented events NDJSON shape | real `boat events` NDJSON from live conversations |
| wire formats measured: exec/ls/get/put/pull/latest (V-1, FS-1..FS-5) | agent provider configured on the dashboard (pending) |
| B-1 fork fidelity + pending-stop data-loss window: measured, wait enforced in code | — |
| `snapshot tree` 500 bug: measured, routed around (full pull instead) | — |

## Layout

```
src/diff3.ts          line-level three-way merge, self-implemented (justified inline)
src/engine.ts         tree-level merge: statuses, policies, resolutions, fail-closed applier
src/store.ts          SnapshotStore + LocalFsStore (what all local tests use)
src/boat-store.ts     BoatStore over the boat CLI — measured wire formats (2026-12-22), gated
src/wire-args.ts      argv builders for every measured CLI call
src/verifier.ts       local + boat verifiers; reject on test failure, no self-report
src/conversations.ts  events NDJSON parse -> per-branch digest -> injection prompt
src/cli.ts            `merge` (local) and `boat-merge` (live, gated)
test/                 55 tests: engine units, diff3, fixture e2e, verifier rejection, wire formats, events, gate
test/fixtures/app/    the fixture: base + branch A + branch B, 20+ file TS project
scripts/lww-proof.ts  prints the green/red table
scripts/e-drills.ts   E-1..E-4 live drills, ready to run (double-gated, deletes its own boxes)
scripts/endcard.ts    renders docs/endcard-blue-boats-text.png (1920x1080, stdlib only)
docs/                 x-launch-copy.md (draft, unposted), demo-storyboard.md, endcard PNG
DESIGN.md             architecture, live-spike plan, cost estimate, doc citations
```

## Run it

```sh
npm install        # typescript + @types/node only; zero runtime dependencies
npm test           # builds and runs the suite (55 tests)
node dist/scripts/lww-proof.js
node scripts/endcard.ts docs/endcard-blue-boats-text.png   # regenerate the end card
```

Node >= 20 (developed on Node 26, macOS arm64; the fixture needs Node >= 22.6 for native TS stripping). MIT license (see LICENSE).
