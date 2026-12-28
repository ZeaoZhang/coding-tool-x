# Consolidated Review Report

**Target:** `docs/designs/skill-usage-tracking.md` (729 lines)
**Mode:** consolidated, all rubrics (uninterrupted)
**Range split:** `FeatureRange` 1–486, `DetailedRange` 487–729
**Context:** `concepts_brief.md`, `AGENTS.md`, `session-history-index.js`, `session-history-adapters.js`

## Stage status

| Stage | Reviewer(s) | Status |
| --- | --- | --- |
| 5 Initial Zoom Out | `egm-zoom-out`, `egm-inventive-catalyst` | completed |
| 6 Comprehension | `egm-comprehension` | completed |
| 7 Critic | `egm-design`, `egm-structural`, `egm-style` | completed |
| 8 Intermediate Zoom Out | `egm-zoom-out` | completed |
| 9 Implementation Readiness | `egm-implementation-readiness`, `egm-codebase-details`, `egm-style` | completed |

## Verdict

The design is not ready to implement. The feature's shape (ledger outside the
cache, no aggregate table, no new UI component, reuse of the adapter and worker
seams) survives every rubric. Four load-bearing claims do not: the counting unit
and its anchors, the ingest engine and watermark, skill identity and attribution,
and the coverage/`unsupported` rules. Each is contradicted in at least two
sections, and the implementation plan asserts four things the code does not do.

## Blockers — fix before any implementation

### C1. Counting unit and turn anchors conflict across four sections

The goal and card say "invocation count" / `调用 N 次`; the read path defines
`count` as distinct turns; the Technical Plan anchors on the most recent user
message; items 11/13/14/16 anchor on the containing assistant message, which is
rejected Alternative L; `event_key` embeds `turn_key`, so a new anchor derivation
double counts history.

**Required decision:** one unit, one anchor derivation, one key.
If per-turn stays: `event_key = hash(platform | session_id | call_id |
normalized_target)`, `turn_key` is an attribute, `count = COUNT(DISTINCT
turn_key)`, and every adapter emits raw calls only; a single walk-back helper
owns the anchor. Rewrite the card copy to name turns.
Sources: Z5-1, I5-2, X7-1, X7-8, S8-1, S9-6, R9-B6.

### C2. The ingest has no engine, no watermark, and no reader

The maintenance worker migrates and vacuums; it never parses. Parsing is driven
by session-list and search reads, which the Skills page never triggers.
`usage_scan_state` has no cursor, "new rows" is undefined, the rowid watermark is
reused after delete/re-insert, and the index exports no bulk message reader.

**Required decision:** name the trigger for the first parse and the periodic
pass; the watermark per session (`source, session_id, size, mtime_ms,
parser_version`); the new index export; the budget unit.
Sources: D9-1, Z5-2, I5-1, X7-2, X7-3, S8-2, R9-B3.

### C3. The schema cannot answer the read query

`usage_event` has no `normalized_name`, no resolved root/scope, no index; the
query takes no platform; `getUsageForSkills` cannot apply per-platform coverage;
event shape and units are unspecified.

**Required decision:** add `normalized_name`, `platform`, `skill_root`, `scope`;
add `CREATE INDEX usage_event_skill ON usage_event(platform, normalized_name,
occurred_at)`; define `occurred_at` as epoch ms; one event shape with one name
per field.
Sources: I9-2, R9-B1, Z5-3, S9-9.

### C4. The codex extractor is unreachable as scoped

`parsed_cmd` and `turn_id` live on `event_msg`/`exec_command_end`; the parser
early-returns for other record types, so the adapter never sees them. The
`[调用工具: X]` branch is dead.

**Required decision:** extend `codex/parser.js` to surface those records (new
allowlist entry), define the anchor, and define the fallback when `parsed_cmd`
is absent.
Sources: R9-B4, I9-3, S9-10.

### C5. The parser-version bump points at files with no version field

Versions live in `drivers/<platform>/sessions.js:11` and
`manifests/<platform>.json:13`; neither is in the Modify list.

**Required decision:** add all eight files to the allowlist and state that the
index reads `driver.parserVersion`.
Sources: R9-B5, S9-7, X7-5.

### C6. Coverage and eligibility use two different formulas

`max(coverage_start, first_seen_at)` vs `min(first_seen_at, birthtime)`.
`birthtime` is absent from both formulas and can be 0. Coverage is closed-world
over surviving transcripts, so pre-backfill deletions produce false `未使用`.

**Required decision:** one `eligibilityStart`, validated birthtime with fallback,
and a documented closed-world limitation in Risks.
Sources: V6-2, X7-5, X7-9, S8-3.

### C7. `unsupported` has three definitions and no predicate

"None parse", "parsed high but skill events zero", and "clean parse with zero
hits is a real zero" cannot all hold. Gemini and opencode have zero live
positives.

**Required decision:** one predicate with named counters (`parse_failures`,
`non_skill_calls`, `unresolved_skill_reads`), plus a per-platform calibration
rule; state plainly what a silent grammar change looks like.
Sources: Z5-4, I5-4, X7-4, V6-4, S9-B8.

### C8. Identity and attribution are wrong at the schema level

Namespace stripping collapses `ns:foo` into `foo`; no scope/project/root on the
event; 264 of 458 omp events attach to nothing; two project skills named `review`
share one count.

**Required decision:** namespace-preserving identity, resolved root and scope per
event, project-first resolution, ambiguity → unattributed.
Sources: V6-1, X7-7, Z5-5, R9-B9.

### C9. The dsh/opencode write path is stated three ways

Readers write directly vs ingest is the only writer vs readers only expose
records.

**Required decision:** one writer (the ingest pass), readers return records.
Sources: Z5-6, V6-5, X7-9, R9-B10.

### C10. Web cache invalidation is missing and item 22 rests on a false premise

`getSkills` returns the whole response; the module-level `sessionCache` is only
cleared by `refreshSkills`, so counts and policy never reach an open panel.
CUJ 3 is false.

**Required decision:** delete item 22; add invalidation on settings save and
ingest completion, with the file named.
Sources: S8-4, R9-B11, S9-2.

### C11. Acceptance cannot be executed as written

The store opens a fixed path; no injection seam; no step triggers a parse;
`test:basic` duplicates `test:unit`; no tests for adapters, readers, API, or
components; the `staleDays = 1` assertion fails on a correct build.

**Required decision:** injection for the DB and readers, an explicit parse
trigger, corrected assertions, and the missing test files.
Sources: R9-B12, I9-8, S9-16, S9-19.

### C12. One setting, three policies

"Reject other shapes", "fallback 30", "clamp 1–365". Item 9's rationale is also
false: the loader does not drop unknown keys.

**Required decision:** HTTP 400 on invalid input, stored value always an integer
1–365, input clamps before submit; correct the loader rationale.
Sources: S9-3, R9-B4, I9-14, S9-17.

## Majors

- **CM1.** Missing `## Risks & Mitigations`: attribution errors, ledger
  corruption, worker contention, uncalibrated extractors, coverage holes,
  unmeasured re-index cost.
- **CM2.** Subagent exclusion contradicts the headline invariant and is not in
  Non-Goals; the reversal of brief M7 is unstated.
- **CM3.** Fork behavior is asserted, not verified; `session_id` in the key would
  double count a fork.
- **CM4.** Claude's raw `type:'user'` tool-result records make the anchor
  ambiguous; pin it to the adapter's user row.
- **CM5.** The drawer has no data source: `GET /skills/detail/*` never gains
  `usage`.
- **CM6.** Project response shape is misdescribed; `usagePolicy` nesting is
  unstated.
- **CM7.** Opencode's own SQLite connection and watermark are unnamed.
- **CM8.** Settings and config edit sites are undercounted.
- **CM9.** Item 19's seam (`_preparedSkillsCache`) is dead; use `scanSkills` and
  `_scanDshSkills`.
- **CM10.** No buildable phases, no grammar-correction path (`event_key` excludes
  `extractor_version`).
- **CM11.** `tests/fixtures/` is a new convention; existing adapter tests build
  fixtures inline.
- **CM12.** Read-path failure is unhandled.
- **CM13.** Item 12's "replace … keep" is self-contradictory and is a display
  change, not additive.
- **CM14.** dsh field names and JSON-string arguments differ from the plan;
  existing root/safe-name helpers are missed.
- **CM15.** Goal 7 promises per-row coverage the UI does not provide.
- **CM16.** Payload enums (`reason`, `scan.state`, `scan.progress`, `<time>`, `N`)
  are unspecified; CUJ 2 hedges its own assertion.

## Nits

- `budget` unit and bound; store shutdown wiring; `PATHS` naming.
- Adapter test list calls every tool name negative; add one positive per platform.
- `test:basic` duplicates `test:unit`.
- `INSERT OR IGNORE` should report `changes()` as inserted rows.
- "Anchor per platform, in descending preference" — ordered by platform.
- 15 `Rejected by author:` prefixes restate the Con; keep one statement.
- `**The idea**:` repeated three times.
- Undefined terms: `controlKey`, `shadowed installations`, `managed catalog`,
  `episodes`, `skill_path`, `seven-lens review`.
- Counter provenance: "about 2.5k rows" vs 915 measured; 91,304 `tool_output`
  rows attributed to Codex alone.
- `sed -i` mutates; restrict the dsh rule to read-shaped forms.
- "No code path writes skill state" is false (enable/disable exists).
- Section order: Open Questions sits between Architecture and CUJs; two items are
  de facto decisions.

## Traceability Matrix

| Action | Raw findings |
| --- | --- |
| C1 | Z5-1, I5-2, X7-1, X7-8, S8-1, S9-6, R9-B6 |
| C2 | D9-1, Z5-2, I5-1, X7-2, X7-3, S8-2, R9-B3 |
| C3 | I9-2, R9-B1, Z5-3, S9-9 |
| C4 | R9-B4, I9-3, S9-10 |
| C5 | R9-B5, S9-7, X7-5 |
| C6 | V6-2, X7-5, X7-9, S8-3 |
| C7 | Z5-4, I5-4, X7-4, V6-4, S9-B8 |
| C8 | V6-1, X7-7, Z5-5, R9-B9 |
| C9 | Z5-6, V6-5, X7-9, R9-B10 |
| C10 | S8-4, R9-B11, S9-2 |
| C11 | R9-B12, I9-8, S9-16, S9-19 |
| C12 | S9-3, R9-B4, I9-14, S9-17 |
| CM1 | X7-17, D9-12 |
| CM2 | X7-10, D9-4, S8-14 |
| CM3 | X7-12, D9-7 |
| CM4 | X7-14, S9-5 |
| CM5 | R9-11 |
| CM6 | R9-12 |
| CM7 | R9-13 |
| CM8 | I9-15 |
| CM9 | I9-16, R9-10 |
| CM10 | I9-18 |
| CM11 | R9-14, I9-22 |
| CM12 | I9-13 |
| CM13 | S9-8, R9-N1 |
| CM14 | R9-15, I9-19 |
| CM15 | X7-8, S9-6 |
| CM16 | V6-8, X7-20, S9-12 |

## What survives

- Ledger outside the cache, append-only, no foreign keys to index tables.
- No aggregate table; grouped reads over a small event set.
- No new UI component or page.
- Reuse of the adapter, worker, lock, and config seams.
- Rejection of content/FTS/atime/proxy/hook-only sources (Alternatives A–D, H, I)
  and of the standalone scanner (E).
- Per-platform extraction is the right seam; the grammar table is the right
  shape once its anchors and identity are fixed.

## Recommended next step

Revise the document against C1–C12 before re-running. The revision is
structural, not cosmetic: four pairs of sections state incompatible rules, and
the implementation plan asserts four code facts that are false. Fixing the
sentences without changing the rules would leave the contradictions in place.
