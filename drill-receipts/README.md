# Live drill receipts — 2026-12-24

All measured on a gifted box_20 account, small machines, single session.
Every number below is measured wall-clock from the drill runs, not estimated.

## B-2 — conversation + file survival across stop → fork
- probe box bx_gh43k9x5 (small, created in 4s), prompt (mistral) finished in 79s,
  wrote /home/user/pelican.txt = "PELICAN", conversation 0eeb97ee-…
- stop cmd 1s (operation pending); state=stopped + lastSnapshotStatus=completed
  by first poll (≤2s later) — the stop snapshot completed fast this time
- fork --wait: 12s → bx_94bgn7w2 ready
- file check in fork: cat pelican.txt → PELICAN (exit 0)
- MEMORY: `boat conversations` on the fork lists NOTHING (registry quirk) but
  `boat prompt --resume <id>` on the fork recalled the codeword (9s turn).
  Verdict: PASS — memory rides the disk, the listing does not; you must know
  the id.
- Both boxes deleted after the drill.

## E-1 — full mirror (see e1-receipt.json, e1-report.json)
- base bx_d6su5779: new 3.7s, push 29 files 5.8s, stop→snapshot-completed
  13.5s (17 polls × 1s — the stop snapshot is NOT instant)
- forks: A 13.7s, B 11.9s (bx_duvkqv6d, bx_xa3caa4f)
- prompts (mistral, fixed small tasks): A 28.9s, B 46.5s
- base pull from snapshot: 2.2s; recursive branch listings: 6.7s (31 files each)
- merge: 33 files, 28 unchanged, 1 content-merged (src/pipeline.ts — both
  branches edited it), 4 added (shout×2 from A, echo×2 from B), 0 conflicts
- merged fork bx_xhe2ntuw: fork 12.0s, apply 5 files 7.8s
- VERIFY (boat exec npm test in the merged sandbox): **pass, exit 0,
  21/21 tests, 1.3s** — total merge→verified 73s
- NOTE: the drill script process was killed by the local session between the
  prompts and the merge (nohup vs tool-session cleanup); prompts had completed
  server-side and the merge was executed by a salvage driver against the same
  boxes — all steps ran through the same src/ code paths.
- All boxes deleted after E-4.

## E-2 — same-line conflict (see e2.json, e2-report.json)
- both conversations told to change `precision` in src/config.ts (3 vs 4)
- merge: 1 conflict, kind modify-modify, exactly one hunk:
  base `precision: 2,` / A `precision: 3,` / B `precision: 4,`
- fail-closed: nothing written, branches untouched (deleted after capture)
- Verdict: PASSED (exit 0; a clean report would have FAILED this drill).

## E-3 — injection on the merged sandbox (see e3.json, e3-merged-conversation-reply.md)
- injection prompt (digests of both branch event streams) sent to a NEW
  conversation on the merged sandbox
- the agent engaged both digests, then cross-checked the DISK (as the prompt
  instructs), confirmed the merged tree green (21/21)
- honest finding 1: at drill time the digests came out EMPTY — the live
  `boat events --json` shape (outer `event` field, kind at `data.type`,
  payload at `data.data`, tools at `use.name`) differs from the docs page.
  The parser now handles the measured shape (unit-pinned); the agent's
  fallback-to-disk behavior is exactly what the prompt tells it to do.
- honest finding 2: `--resume <branch-conversation-id>` on the MERGED sandbox
  did NOT return branch memory — it landed on the merged box's own
  conversation ("I only ran the test suite"). Branch memory lives on the
  branch sandboxes (B-2 proved it survives there). The injection digest is
  the only bridge — as designed and as documented.
- drill used placeholder merge numbers in the prompt (1/0) — fixed in docs;
  the agent caught the inconsistency anyway.

## E-4 — the honesty gate (see e4.json)
- sabotaged `exclamatory` in the MERGED sandbox via files put
  (returns "" instead of "!") — the exact failure a sloppy applier could hide
- `npm test` in the sandbox: 19 pass, 2 fail (exactly the two branch-A tests)
- verifier: REJECTED (exit 1). The merge is never accepted on self-report.
- the one-line summary: "a broken merge looks clean; only running the tests
  in the merged sandbox tells the truth — and rejecting is the default."

## Live corrections folded into code (2026-12-24)
- `boat new` has no --wait flag (waits by default); new/fork --json emit NDJSON
  event lines — parse the LAST line.
- `boat files ls` is SINGLE-LEVEL (no recursive flag) — listFiles walks dirs.
- `files get` metadata `local` is RELATIVE to the CLI process cwd.
- `boat stop --json` shows operation.status=pending + billingMultiplier 0.5;
  the stop snapshot is NOT instant (measured 13.5s / 17 polls).
- `boat exec` exits non-zero when the sandbox command fails — the verifier
  parses the exec JSON from the error path too (reason: tests-failed, not
  exec-failed).
