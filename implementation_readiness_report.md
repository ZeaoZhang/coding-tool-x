# Stage 9 — Implementation Readiness Report

**Target:** `docs/designs/skill-usage-tracking.md`, `DetailedRange` lines 487–729
**Reviewers:** `egm-implementation-readiness`, `egm-codebase-details`, `egm-style`
**Standard:** `implementation-readiness-standard`

## Verdict

Not implementation-ready. The file list is concrete and most named files exist,
but at least twelve decisions are left to the implementer, and four instructions
are factually wrong about the current code. Line 490 ("exact signatures are
theirs to choose") is itself a zero-decision violation.

## Blockers

### B1. Contract shapes are unspecified

`egm-implementation-readiness` — lines 490, 500–505, 522–527.

`insertEvents(events)` has no event shape; `queryUsage(names)` has no platform,
units, `state`, or `coverageStart`; `getUsageForSkills(skills, policy)` is
singular/plural ambiguous; `runIngestPass({budget})` has no unit or default;
`event_key` says "hash" with no algorithm, encoding, or separator escaping;
`getPolicy()` has no config source, and item 20 also says to pass the policy in.

### B2. The schema cannot answer the read query

`egm-implementation-readiness` — lines 150–165, 455, 502.

`usage_event` has no `normalized_name` column, yet the read path groups by it.
No index is defined, so "one indexed query" is unachievable. `queryUsage` cannot
be written against the stated schema.

### B3. The ingest has no engine and no watermark

`egm-design`, `egm-zoom-out`, `egm-inventive-catalyst`, `egm-implementation-readiness` — lines 159–161, 188–192, 522–523, 631–640.

`scheduleSessionHistoryMaintenance` runs once, 60 s after boot, and only
migrates/vacuums (`session-history-maintenance.js:73–181`;
`session-history-maintenance-worker.js:62–275`). Parsing is driven by
`ensureSourceIndexed` from session-list and search reads
(`session-history-index.js:1143,1270–1330`), which the Skills page never
triggers. `usage_scan_state` has no cursor columns, "new rows" and "new records"
are undefined, and `session-history-index.js` exports no bulk message reader, so
reaching index rows requires a new export from an unlisted file.

### B4. The codex extractor is unreachable as scoped

`egm-codebase-details`, `egm-implementation-readiness` — lines 594–598;
`codex/parser.js:96–97,126–137`.

`parsed_cmd` and `turn_id` exist only on `event_msg`/`exec_command_end` records;
`parseSession` returns early for anything that is not `response_item`, so the
adapter receives `{role:'message'|'tool_call', …}` and never the field item 12
depends on. The `[调用工具: X]` branch is effectively dead. The plan must also
change `codex/parser.js`, which is not in the allowlist, and must state how a
turn anchor is emitted.

### B5. "Bump the adapter's parser version" names files that have no version

`egm-implementation-readiness`, `egm-codebase-details` — lines 585, 593, 601, 608.

`parserVersion` lives in `src/platforms/drivers/<platform>/sessions.js:11` and
`src/platforms/manifests/<platform>.json:13`; the index reads
`driver.parserVersion` (`session-history-index.js:66–67`). None of those eight
files is in the Modify list, so the migration trigger for the entire backfill is
left to discovery.

### B6. Turn anchors contradict the Technical Plan in five of six extractors

`egm-style`, `egm-implementation-readiness`, `egm-codebase-details`, `egm-zoom-out` — lines 128–136 vs 586–588, 602–604, 609–610, 624–625.

The plan anchors on the most recent `role='user'` message; items 11, 13, 14, 16
use the containing assistant message, which is rejected Alternative L.
`resolveTurnAnchor(platform, record)` receives one record and cannot walk back to
a user message. The promised test ("same skill twice in one turn counts once")
cannot pass on claude, omp, gemini, or opencode.

### B7. Coverage, eligibility, and closed-world assumptions are inconsistent

`egm-comprehension`, `egm-design`, `egm-inventive-catalyst`, `egm-style` — lines 213–225, 280–282.

`pending`/`stale` use `max(coverage_start, first_seen_at)`; the paragraph says
eligibility uses `min(first_seen_at, birthtime)`. `birthtime` never appears in
either formula, and when unavailable it is 0, which makes a fresh install stale
at once. Coverage is closed-world over surviving transcripts; a session deleted
before the first backfill is invisible and its skill is flagged `未使用`.

### B8. `unsupported` has three definitions and no predicate

`egm-design`, `egm-structural`, `egm-comprehension`, `egm-inventive-catalyst` — lines 212, 264–267, 314–318.

"None parse" vs "parsed high, skill events zero" vs "clean parse with zero hits
is a real zero" cannot all hold. Gemini and opencode have zero live positives, so
their rows become `stale` on an unproven grammar.

### B9. Identity and attribution are wrong at the schema level

`egm-comprehension`, `egm-design`, `egm-zoom-out`, `egm-implementation-readiness` — lines 167–169, 182–185, 502, 525, 645–649.

Stripping `<namespace>:` makes plugin `ns:foo` join managed `foo`. The ledger has
no scope, project, cwd, or resolved-root column, so two project skills named
`review` share one count and 264 of 458 omp events attach to no row. Platform-
scoped coverage cannot be applied to a name-only aggregate.

### B10. The dsh/opencode write path is stated three ways

`egm-zoom-out`, `egm-comprehension`, `egm-style`, `egm-implementation-readiness` — lines 90–93, 188–192, 614–628.

Shape: readers call the writer directly. Ingest: the pass is the only writer and
never runs on the HTTP path. Items 15–16: readers only expose records. These
cannot all be true.

### B11. The web seam and cache invalidation are wrong

`egm-codebase-details`, `egm-implementation-readiness`, `egm-zoom-out` — lines 664–669;
`src/web/src/api/skills.js:31–46`.

`getSkills` returns `response.data`, the whole object, and callers consume
`result.skills`/`result.refresh`. Rewriting it to `{skills, usagePolicy}` breaks
`SkillsPanel`, `RightPanel`, and the scope test. The module-level `sessionCache`
is only cleared by `refreshSkills`, so a policy or count change never reaches an
open panel and CUJ 3 is false.

### B12. Tests and acceptance are not executable as specified

`egm-implementation-readiness`, `egm-codebase-details`, `egm-style` — lines 497, 540–548, 710–729.

The store opens a fixed path, so the "temporary SQLite file" test and a
fixture-driven double ingest cannot run; item 18's "pass the ledger path"
contradicts item 1. No step triggers a parse or backfill. `test:basic` already
runs `test:unit`, so the suite list is redundant, and no test files are created
for four adapters, two readers, the API contract, or four Vue components. The
acceptance step "set `staleDays = 1` … assert `stale`" fails on a correct build
unless coverage is also set complete.

## Majors

- **M1.** The config policy is triple-stated (reject / fallback / clamp), and
  item 9's rationale is false: `normalizeConfigForSave` spreads the config and
  does not drop unknown keys (`loader.js:125–141`).
- **M2.** `usage.reason`, `scan.state`, `scan.progress`, `<time>`, and `N` have
  no value lists, units, or interpolation rule; "artifact ready" and "closed
  skill" have no code predicate despite `installed`, `enabled`, `projection`, and
  `lastError` existing.
- **M3.** Units are unspecified: `now - lastUsedAt < staleDays` mixes milliseconds
  with days; `occurred_at`/`coverage_start` have no type.
- **M4.** `GET /skills/detail/*` (`api/skills.js:314–350`) is what the drawer
  renders, and no item wires `usage` into it.
- **M5.** The project response shape is wrong: `listProjectSkills` returns
  `{supported, project, inherited, path, platform, refresh}`, not an array;
  where `usagePolicy` nests must be stated.
- **M6.** Opencode `part` rows come from opencode's own SQLite
  (`_openCodeDb`/`_query`, `sessions-implementation.js:217–239,476–490`); the
  plan never names that connection, its lifecycle, or the "new records"
  watermark.
- **M7.** `SettingsDrawer.vue` needs five edit sites, not "clone/compare/save";
  `config.js` needs the GET shape as well as the POST destructure.
- **M8.** Item 19's seam does not exist: `_preparedSkillsCache` is written but
  never read; the real join points are `scanSkills` and `_scanDshSkills`, before
  `_sanitizeSkillListItem`.
- **M9.** No buildable phases or checkpoints; 28 files are flat. No correction
  path for a bad grammar: `event_key` excludes `extractor_version`, so wrong rows
  persist forever.
- **M10.** Item 6 introduces `tests/fixtures/` as a new convention with
  unspecified filenames, while existing adapter tests build fixtures inline in
  `mkdtemp` (`tests/unit/services/session-history-adapters/claude.test.js:10–22`).
- **M11.** Read-path failure is unhandled: a locked or corrupt ledger either
  500s the Skills page or is silently ignored; the plan picks neither.
- **M12.** Item 12's "replace … keep the content string" is self-contradictory
  and is a display change, not additive.
- **M13.** dsh uses `data.callId` (not `id`), `data.arguments` is a JSON string,
  and `normalizeMessage` sets `extra`, not `extraJson`; `resolveSkillRoots` and
  a safe-name helper already exist (`dsh/resources.js:69,253`).
- **M14.** No `## Risks & Mitigations` section, which the feature standard
  requires; failure handling covers ingest errors only.

## Nits

- "Next to the existing storage keys" — `PATHS` has no storage group; name the
  key and filename.
- `budget` has no unit or upper bound.
- The store needs `closeDatabase`/shutdown wiring, which item 18 never mentions.
- Adapter test list calls all four tool names negative; add one positive per
  platform.
- `test:basic` duplicates `test:unit`.
- `INSERT OR IGNORE` "changed rows" should read `changes()` = inserted rows.
- "The anchor per platform, in descending preference" — the table is ordered by
  platform.

## Recommended revision order

1. Decide the counting unit and the anchor rule once; remove the five
   contradictory extractor instructions. If per-turn stays, `event_key` must key
   on the call, and `turn_key` becomes a read-time attribute.
2. Define the ingest engine: who triggers the first parse, the per-session
   watermark, and the index reader export.
3. Fix the schema: `normalized_name`, platform in the query, resolved
   root/scope, the index, and one event shape with units.
4. Replace the codex extraction seam (`parser.js`) and the parser-version
   location (manifest + `drivers/<platform>/sessions.js`).
5. Resolve coverage and `unsupported` into one formula with one predicate, and
   add the closed-world assumption to Risks.
6. Fix attribution: namespace-preserving identity, project/scope resolution,
   ambiguity → unattributed.
7. Correct the web contract (no wrapper rewrite; add cache invalidation) and the
   settings validation policy.
8. Rewrite acceptance so each step fails on a correct build only when the
   behavior is wrong, and add the missing test files and phases.
