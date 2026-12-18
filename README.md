# boat-merge

**Boat ships fork for sandboxes. Nobody ships merge. This is the missing half.**

`boat fork` copies a sandbox so two agents can diverge from one machine ([fork docs](https://docs.boat.dev/snapshots/resume-and-fork)). But when both branches did real work, there is no way to get back to ONE machine. Until now: boat-merge takes the base snapshot and the two fork trees, computes a real three-way merge (content-level diff3 for text, structured conflicts for the rest), writes the result into a **fresh fork of the base**, injects a digest of both branches' conversations into a new conversation, and — the part that makes it trustworthy — **runs the merged test suite and REJECTS the merge if the tests fail**. No self-reported success anywhere.

## 20-second demo (sketch — the live run needs an active Boat subscription, see DESIGN.md gate)

```
# on Boat, once the subscription is active (live-spike plan in DESIGN.md):
boat snapshot bx_base boat-merge-base --exact        # exact base, closes the fork-fidelity gap
boat fork bx_base --ttl 600 --json                   # branch A (agent conversation A works here)
boat fork bx_base --ttl 600 --json                   # branch B (conversation B, same time)
# ... two conversations do different work on the same repo ...

node dist/src/cli.js boat-merge --base-sandbox bx_base --a-sandbox bx_A --b-sandbox bx_B --verify-cmd "npm test"
# -> exact snapshot of base, two branch trees pulled, three-way merge computed,
#    report JSON with per-file status, merged result written into a FRESH fork,
#    npm test run in it. Exit 0 only if the report is clean AND tests pass.

# today, locally, with zero Boat spend (directory trees stand in for sandboxes):
node dist/src/cli.js merge --base test/fixtures/app/base \
  --a test/fixtures/app/branch-a --b test/fixtures/app/branch-b \
  --out /tmp/merged --verify "npm test"
# -> MERGE ACCEPTED: clean report + verification passed. (8/8 fixture tests green)
```

The proof that this is not a triviality: run the same fixture under naive last-writer-wins. It **looks** fine — zero reported conflicts — and the merged suite fails. `node dist/scripts/lww-proof.js` prints the table.

## Why not `git merge`? (honest scope)

The sandbox disk is not a git checkout: agents write files, caches, session state; the base is a VM snapshot, not a commit. Git's model (commits, index, worktree) does not attach to a snapshot. boat-merge merges TREES against a SNAPSHOT — the same job git would do if sandboxes were commits. Inside one file, it uses the classic diff3 algorithm (Khanna/Kunal/Pierce), the same family git uses. What git has that this does not: rename detection, hunk-level conflict resolution, and a merge-commit you can back out of. See DESIGN.md limitations.

## What is proven locally vs what needs Boat

| Proven locally (46 tests, zero Boat spend) | Needs the live spike (DESIGN.md) |
| --- | --- |
| diff3 line merge, every conflict class | `boat snapshot tree/pull` real output shapes (FS-4) |
| tree statuses: add/add, delete/modify, binary, modify/modify | `boat files get/put` argument forms (FS-1, FS-2) |
| fixture e2e: merge green (8/8), LWW baselines red | fork of a stopped sandbox has everything (B-2) |
| verifier rejection (sabotaged hunk → REJECTED) | `boat exec` exit-code surface in --json (V-1) |
| conversation digest on documented events NDJSON shape | real `boat events` NDJSON from two live conversations |
| live gate refuses while `boat limits` says `subscription_required` | prompt injection into a real merged sandbox |

The account this was built on is blocked (`subscription_required`, captured live from `boat limits --json` on 2026-12-17). The gate is enforced in code: `boat-merge` (the live subcommand) refuses to run anything that starts or spends until `boat limits` reports `canStart`. All Boat-side code is written and unit-tested at the pure-function level (arg builders, output parsers), and clearly marked `NOT VERIFIED` where the docs do not pin the wire format.

## Honest limitations

- **Conversation reconciliation is summary injection, not memory merge.** Boat conversations keep their memory in the harness's native session files under `/home/user` ([docs](https://docs.boat.dev/integrated-agents/conversations)); after the merge both histories exist on the merged machine and either can be resumed — but a NEW conversation starts with neither. The injected prompt is a mechanical digest of both branches' event streams, lossy by construction, and says so to the agent in its first line. Resuming both original conversations on the merged machine (they survive the fork) is the honest alternative and the CLI prints both ids.
- **Same-point insertions with different content conflict**, deterministically, like git's diff3. Over-conflicting is the chosen trade-off; silent work loss is not acceptable.
- **No rename detection, no directory merges** (directories are implicit in file paths). A file moved by both branches is an add/add + delete pair.
- **Diff is O(n·m) LCS** — exact and deterministic, fine for source files; pathological for huge machine-generated files. A production Boat version should swap in Myers/patience (the grouping/resolve logic is independent of the diff implementation).
- **The verifier is only as good as the test suite.** A merge of two branches that both break a file no test touches will be "verified". The report JSON is the audit trail either way.
- **Fork fidelity**: a fork of a RUNNING sandbox uses its last background snapshot and can miss the last ~60s of writes ([docs](https://docs.boat.dev/snapshots/resume-and-fork)). boat-merge therefore snapshots the base with `--exact` before forking. This is a protocol requirement, enforced in the live plan, not in code (it is a shell step).
- **`.boatignore`d and `~/.cache` content is not in snapshots** ([docs](https://docs.boat.dev/snapshots/whats-saved)): merged sandboxes rebuild caches like any fork. Dependency folders (`node_modules`) must be reinstalled in the verification fork before `npm test` — the live plan includes it.

## Layout

```
src/diff3.ts          line-level three-way merge, self-implemented (justified inline)
src/engine.ts         tree-level merge: statuses, policies, report, fail-closed applier
src/store.ts          SnapshotStore + LocalFsStore (what all local tests use)
src/boat-store.ts     BoatStore over the boat CLI — WRITTEN, NOT EXECUTED (gate)
src/verifier.ts       local + boat verifiers; reject on test failure, no self-report
src/conversations.ts  events NDJSON parse -> per-branch digest -> injection prompt
src/cli.ts            `merge` (local) and `boat-merge` (live, gated)
test/                 46 tests: engine units, e2e, verifier rejection, events, gate
test/fixtures/app/    the fixture: base + branch A (shout) + branch B (repeat)
scripts/lww-proof.ts  prints the green/red table
DESIGN.md             architecture, live-spike plan, cost estimate, doc citations
```

## Run it

```sh
npm install        # typescript + @types/node only; zero runtime dependencies
npm test           # builds and runs the suite
node dist/scripts/lww-proof.js
```

Node >= 20 (developed on Node 26, macOS arm64). MIT license (see LICENSE).
