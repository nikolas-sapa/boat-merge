# boat-merge X-launch package — copy, script, disclosure framing

DRAFT — nothing posted. Slot when ready after the live-spike runs green (the
copy assumes live numbers exist; every placeholder is marked). Format: native
video main post, links in first reply.
Voice: engineer reporting measurements, not marketing. Caveats stated as a
flex. Same house rules as the forkatlas launch (one idea per post, receipts in
the reply, never oversell the n).

---

## 1. HOOK OPTIONS (pick one — the first line decides everything)

**A — the missing-half hook (recommended):**
> fork exists on boat. merge doesn't. every "parallel agents" demo you've seen quietly stops before the part where the branches have to come back together.

**B — the lie-in-the-baseline hook:**
> i ran the same merge two ways. the one that reported zero conflicts was wrong. the one that ran the tests caught it.

**C — the primitive hook:**
> agent machines need a git merge. boat has fork, snapshots, per-sandbox usage — and no way back from a branch. so i built it.

**D — the evidence hook:**
> "merge is the missing primitive" is a claim. here it is with a verifier: 22-case suite, three-way merge, conflict classes, and the naive baseline failing in the same video.

A is the strongest: it names the gap and makes the reader check it against
their own mental model of boat. Use A as post line 1. B is the best
follow-up post (the LWW red/green table is the visual).

---

## 2. MAIN POST COPY (body — no links, video attached)

### Variant 1 — recommended, tight

```
fork exists on boat. merge doesn't.

every parallel-agent workflow dies at the same spot: two branches diverged from one machine, and the only way back is a human reading diffs.

so: the missing primitive, built.

- exact-snapshot base + two fork trees → three-way merge (content-level diff3)
- structured conflicts that never silently lose work — every conflict carries both sides
- conversation reconciliation: the merged machine gets a digest of what each branch attempted
- and the part that makes it real: the merge is only ACCEPTED if the merged tree's own test suite passes. verified by execution, not self-report.

the baseline check: same fixture, naive last-writer-wins. it LOOKS clean — zero reported conflicts — and its tests fail. three-way merge with a verifier is not a nice-to-have. it's the product.

(video: the merge report, the red table, the green run)
```

### Variant 2 — measurement-forward, for the devtools crowd

```
measured the thing every fork-based workflow assumes away: getting your changes BACK.

fixture: 20+ file typescript project, two diverged branches, 3 shared files edited on both sides, an add/add, a delete-vs-edit, a binary merge.

diff3 merge + test verification: green, 22/22, with the two structural conflicts surfaced and resolved on the record.
naive last-writer-wins: reports zero conflicts. fails the suite.

the interesting number isn't the merge. it's that zero-conflicts and broken are compatible states — which means every "it merged cleanly" you've ever seen without a verifier was a guess.

(video)
```

Variant 1 for the main post. Variant 2 as follow-up or quote-post material.

---

## 3. FIRST REPLY (links + citations + honesty — post within 60s of main)

```
instrument + data, all open:

repo: github.com/nikolas-sapa/boat-merge  (live link — fill before posting)
proof artifacts: merge report JSON per run, verifier output, LWW red/green table in the repo README

honest scope: the fixture is a 20+ file synthetic project, not a giant monorepo. conflict classes covered: add/add, delete/modify, modify/modify, binary. renames are NOT handled. the conversation reconciliation is summary injection, not memory merge — stated in the tool's own output.

live-run receipts: <FILL — link to the live-spike log: fork fidelity check, exact-snapshot base, verifier round-trip on a real sandbox> (estimate-backed: the spike plan and its cost line are in the repo, DESIGN.md)

the verifier standard: a merge is accepted only if the merged tree's own test suite passes in a clean fork. no self-reported success anywhere in the tool.
```

(Placeholder marked: the live-spike link goes in when the subscription exists.
Do NOT post this copy until that receipt exists or the reply drops the live-run
section.)

---

## 4. VIDEO SCRIPT — voiceover timed to instrument beats (~75s target)

See docs/demo-storyboard.md for the full beat sheet. Money shots, in order:
(1) the LWW table turning red, (2) the merged green run.

---

## 5. DISCLOSURE / INDEPENDENCE FRAMING — the honest position, verifiable

Facts (all git-verifiable):
- The merge engine, verifier, and fixture are committed in the repo with the
  full test history (first commit → latest).
- The live-spike items are declared BEFORE the live runs happen (DESIGN.md §4
  is the pre-registration: exact checks, exact pass bars).
- The account state (blocked, trial limits) is public via `boat limits --json`
  at build time; no Boat spend occurs during development.

The honest sentence (use in reply and anywhere challenged):
> "the merge logic and the verifier standard are committed and testable today;
> the live-spike numbers come from sandboxes, not from me — every spike item
> was written down before the first live run."

## 6. Cost ledger (live-spike, ESTIMATES — fill with actuals after the run)

| item | estimate | actual |
| --- | --- | --- |
| machine time (small sandboxes, ~10 min each) | ~150 min ≈ $0.045 | <FILL> |
| AI usage (branch + merged conversations) | per provider, small | <FILL> |
| starts consumed | ≤ 12 of 75/day | <FILL> |

Estimates are arithmetic on documented rates (/machines, trial limits), not
measurements. Replace with actuals from the live-spike log before any post
that cites cost.
