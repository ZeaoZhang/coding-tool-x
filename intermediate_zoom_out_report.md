# Stage 8 — Intermediate Zoom Out Review

**Target:** `docs/designs/skill-usage-tracking.md` (729 lines, full file)
**Reviewer:** `egm-zoom-out` (independent context)
**Inputs audited:** `zoom_out_report.md` (Stage 5), `comprehension_report.md`
(Stage 6), `critic_report.md` (Stage 7)

## Verdict

The detail added since Stage 5 is prescription, not new design. It adds no
speculative feature, but it locks four unresolved claims into a lower altitude
and introduces two contradictions with existing code. None of Stage 5's four
blockers is closed, and the document does not acknowledge any of them.

## Stage 5 blockers: none closed

### 🔴 Counting unit is still unresolved and now contradicts the plan

Lines 150–152 still hash `turn_key` into `event_key`; items 2–3 (509–530) build
the store and service around it; `extractor_version` still has no consumer.

Worse: items 11, 13, 14 (588, 603, 610) tell the adapters to use "the containing
message id" / "the message id" as the turn anchor — the assistant message, which
is Alternative L (410–418), rejected two pages later. The Technical Plan
(124–136) says "most recent `role='user'` message". The plan therefore implements
the rejected alternative in three of six extractors: a tool loop with several
assistant messages counts several uses on claude, omp, and gemini, and one on
codex and dsh. Item 5's promised test ("same skill twice in one turn counts
once") cannot pass for those three.

### 🔴 Six platforms still has no `unverified` state

Goals (55), extractor table (175–183), Alternative N (429–437), item 6 (549–557).

Alternative N says a zero is not displayed "before a zero is displayed as fact"
unless fixtures prove the grammar, but no state or verification step consumes
that proof. The acceptance list (710–729) only feeds a deliberately unparsable
record set. `unsupported` still has no predicate (line 212 vs 261–263).

### 🔴 The watermark hole is now in the store API

Line 188 folds "rows newer than the last processed message rowid";
`usage_scan_state` (159–161) has no cursor; item 1 exposes
`getScanState/upsertScanState` (500–507) with no cursor; item 3's "asks the dsh
and opencode readers for new records" (523) leaves "new" undefined for readers
that keep no watermark.

### 🔴 Identity and join are ossified in the schema

Item 1's `queryUsage(names)` (502) takes no platform or scope; `usage_event`
(148–155) has `skill_path` but no resolved root, scope, or cwd;
`getUsageForSkills(skills, policy)` (525) takes no platform, so
`getCoverage(platform)` cannot be applied. The brief's project-first resolution
order is absent.

Net: a Claude row can inherit omp counts, two project skills named `review`
merge into one number, and 264 of 458 observed omp events name skills installed
outside `~/.omp/agent/skills` and attach to nothing.

## New contradictions introduced by the added material

### 🔴 Read-time state sits behind a process-lifetime HTTP cache

Items 4 and 19 (204–226, 643–650) join usage per request and leave caches
"unchanged"; item 22 touches only the payload. But web `getSkills` memoizes the
whole response in a module-level `sessionCache` keyed by platform/scope/cwd,
cleared only by `refreshSkills` (`src/web/src/api/skills.js:6–46`;
`RightPanel.vue:234`, `SkillsPanel.vue:375`).

A panel opened once shows `统计中` until a manual refresh, counts never rise
after ingest, and CUJ 3's "recomputes on the next list load" (301–305) is false.
Nothing invalidates on settings save or ingest completion.

### 🟡 Items 17 and 18 claim a host that does not exist, then un-decide it

Item 17 calls `runIngestPass` "after the index maintenance pass completes"; that
pass only migrates and vacuums and is scheduled once, 60 s after boot
(`session-history-maintenance.js:73–104,154–166`;
`session-history-maintenance-worker.js:220–260`). Nothing parses, so nothing new
is foldable. Item 18 then offers "or schedule the ingest service beside it",
reversing item 17's single-scheduler rationale in the same plan.

Item 15 (614–621) leaves the dsh extraction seam open the same way ("either
extend `normalizeMessage` or add a parallel `extractToolCalls`").

### 🟡 Item 23 rests on a false premise

It claims the wrapper "currently returns only the array". `getSkills` returns
`response.data`, the whole object (`src/web/src/api/skills.js:31–46`).
`usagePolicy` added server-side already reaches the user panel; rewriting the
wrapper to `{skills, usagePolicy}` would break both callers and contradict the
additive NFR (455–461). Only `project-config.js:37` genuinely unwraps, so item
23 is justified and item 22 is not.

### 🟡 The dsh/opencode write path is still stated three ways

Shape lines 90–93 ("readers call the ledger writer directly") vs 188–192
(ingest is the only writer and never runs on the HTTP path) vs items 15–16
(readers merely expose records). Stages 5 and 7 both flagged this; the plan now
supports ingest reading, but Shape was never corrected.

## YAGNI and reuse

### 🟡 `skill_observation` is dead weight, now with an API

Lines 156–158, 222–226, item 1's `getObservation/insertObservation` (500–507).
The text concedes `first_seen_at` cannot predate install, so
`min(first_seen_at, birthtime)` equals `birthtime` in release 1, and neither
state formula uses the minimum anyway (213–220). Delete the table and both
methods.

### 🟡 Skill roots are reinvented

Item 2 adds `isUnderSkillRoot(path, roots)` with no provider of `roots`. dsh
already resolves project `.dsh/skills`, custom dirs, and user roots in
`resolveSkillRoots` (`dsh/resources.js:69–105`) and exposes them
(`dsh/native-config.js:60–90`); per-platform skill directories are constants in
`paths.js`. Reuse those and store the resolved root on the event, which is also
the identity fix. `normalizeSkillName` already exists at `dsh/resources.js:253`
with different semantics; reusing the name invites confusion.

## Nits

- Item 12 (592–599): "Replace the `[调用工具: X]` reduction … keep the existing
  content string" is self-contradictory, and replacing display text is not
  additive (NFR 455–461). It also omits emitting the codex turn anchor.
- Line 241 "rejects other shapes" vs item 9 "fallback 30" vs item 10 "existing
  validation style": two policies for one setting. Item 27's clamp duplicates the
  existing `n-input-number :min/:max` pattern (`SettingsDrawer.vue:512–653`).
- Verification (710–729) never triggers a parse or backfill; "open the Skills
  panel" cannot prove ingestion.
- The implementation plan is 33% of the document (487–729) in per-file change
  lists; Stage 5 asked for a seam table.

What survives: ledger outside the cache, no new components, no aggregate table,
no per-platform UI, and Alternatives E, M, F, G, H, I remain sound. The reuse
instinct is intact; the counting unit, identity, coverage, and calibration
claims are not.
