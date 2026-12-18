# demo video storyboard — boat-merge (v1 — LWW-red vs diff3-green narrative, terminal frames)

Target: 75–90 seconds. Every frame from real local run output. No staging: the
entire video is capturable today, no Boat subscription needed (the fixture
merge is fully local). Live-sandbox frames can be inserted later when the
subscription is back; they are marked [LIVE] and the video ships without them.

Source material: the committed fixture (test/fixtures/app, 20+ file TypeScript
project) and the two scripts:
- `node dist/scripts/lww-proof.js` — the red/green table
- `node dist/src/cli.js merge … --verify "npm test"` — the merged run

Viewport: 1440×900, terminal at 15pt mono, dark background, one command per
frame. No motion graphics. The truth is on screen.

## Act 1 — the question (0–7s)
Screen: the fork diagram, plain text on dark. Two arrows leaving one box,
arriving at two boxes — and nothing coming back.
Text: "boat has fork. snapshots. per-sandbox AI usage. what it doesn't have: a way back."
Voiceover: "every parallel-agent workflow ends the same way — two branches
diverged from one machine, and a human reading diffs to get the changes back."

## Act 2 — the setup (7–18s)
Screen: `git log --oneline` style card of the fixture layout (or `find` output
over the 20+ files), then two branch cards: "branch A — shout path", "branch B — echo path",
each with its changed-file list (3 shared files edited on both sides, an
add/add, a delete-vs-edit, a binary, plus new files).
Text: "two agents. one base. real divergence — including cases that cannot auto-merge."
Voiceover: "twenty-plus files. both branches touch the same shared code. and
two cases the engine is not allowed to guess: two different printers for one
new file, and a deletion on one side against an edit on the other."

## Act 3 — the merge (18–30s)
Screen: the CLI run, live typing:
`node dist/src/cli.js merge --base … --a branch-a --b branch-b --verify "npm test"`
beats: the fail-closed message on the two conflicts (they are NOT auto-merged),
then the resolution file (two lines, JSON), then the applied run.
Text: "conflicts surface. a decision gets recorded. nothing merges silently."
Voiceover: "the engine refuses to guess. every conflict carries both sides —
a decision is recorded, and the record ships with the merge report."

## Act 4 — the table (30–48s) ← THE CORE / MONEY SHOT
Screen: `node dist/scripts/lww-proof.js` output, full screen, hold 4–5s, then
slow zoom on the middle two rows:
```
policy                                      report-conflicts  verifier   failed-tests
diff3 (boat-merge)                          2 (resolved)      pass       0
naive take-a (LWW: A wins shared files)     0                 fail       1
naive take-b (LWW: B wins shared files)     0                 fail       2
```
Text beats:
1. "the three-way merge surfaces two conflicts — a decision gets recorded — and passes."
2. "naive last-writer-wins reports zero conflicts. and fails the suite."
3. "zero conflicts and broken are compatible states. that's the whole argument."
Voiceover: "the naive baseline looks clean — zero conflicts, nothing flagged —
and its tests fail. every 'it merged cleanly' you've seen without a verifier
was a guess."

## Act 5 — the merged green run (48–68s)
Screen: the verifier output of the resolved merge, live:
`verifier: pass (tests-passed, exit=0 …)` scrolling into the summary —
`ℹ pass 22 · ℹ fail 0` — then `MERGE ACCEPTED: clean report + verification passed.`
Then a 2s beat on `merge-report.json` scrolled to the conflict section: kind,
hunks, both sides' content preserved.
Text: "accepted only because the tests passed. the report is the audit trail."
Voiceover: "the merge is accepted because the merged tree's own test suite
passes — 22 of 22 — verified by execution in a clean copy, never by the
merge's own opinion."

## Act 6 — the live claim [LIVE — optional, drop if the spike hasn't run] (68–82s)
Screen: the same run on a real sandbox: exact base snapshot → two forks →
merged fork id → `boat exec` verifier line.
Text: "same instrument, real machines. receipts in the repo."
Voiceover: "on boat: the base is an exact snapshot, the branches are real
forks, the merged result is a new sandbox that was never touched in place.
the spike plan and its cost line are public — before the runs happened."

## Act 7 — the end card (82–90s)
Screen: scripts/endcard render — ocean-blue dither, pixel boats, one line.
Text: "please give this guy an internship"
Voiceover: none.

## Capture notes
- Local-only capture is complete without Act 6. If time is short, capture
  Acts 3+4+5 only — the table and the green run carry the post.
- Retake any take with scroll flicker; the table (Act 4) must be readable
  at 480p, verify on a phone before export.
- The 2026-12-17 decision holds: research body first; the internship ask
  appears ONLY on the end card, never in the voiceover or post copy.
