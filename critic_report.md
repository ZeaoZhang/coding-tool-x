# Stage 7 — Critic Review

**Target:** `docs/designs/skill-usage-tracking.md`, `FeatureRange` lines 1–486
**Reviewers:** `egm-design`, `egm-structural`, `egm-style` (independent contexts)
**Standards:** `feature-spec-standard` (design, structural)

Deduplicated across the three reviews. Where the same defect was found by more
than one lens, all lenses are named.

## Blockers

### 1. "Invocation count" names two different metrics

`egm-design`, `egm-structural`, `egm-style` — lines 12, 53, 122–124, 208, 246,
401–408.

The goal and the card say "invocation count" / `调用 N 次`; the read path defines
`count` as distinct user turns, and a skill read three times in one turn reads
`调用 1 次`. Alternative K quotes "how many turns used this skill" as the product
question. Fix: one word for the unit. State
`usage.count = number of distinct user turns in which the normalized skill was
read`, and change the card label to `涉及 N 轮使用` (or restore per-call counting
and delete the turn rules).

### 2. The stated architecture has no engine that actually parses

`egm-design` — lines 186–198; `session-history-maintenance.js:147–166`;
`session-history-maintenance-worker.js:224–260`.

The maintenance worker only migrates and vacuums; it never inventories or parses
transcripts. Parsing is driven by session-list and search reads
(`session-history-index.js:1260–1330`), which the Skills page never triggers.
`scheduleSessionHistoryMaintenance` schedules one attempt 60 s after boot and
deletes its state on success; it is not periodic. Consequence: on a machine where
the user never opens session history, the `parser_version` bump never re-parses,
no `toolCalls` appear, and the state stays `pending` forever — or, if coverage is
inferred from `session_file` rows, the design claims `stale` with no evidence.

Fix: name the work item that performs the inventory and parse (owner, cadence,
per-source budget), or write ledger events inside `_writeSessionRows`'
transaction. State how the first backfill starts without a session-history read.

### 3. The rowid watermark can silently skip usage

`egm-design`, `egm-zoom-out`, `egm-inventive-catalyst`, `egm-style` — lines
188–189, 263, `usage_scan_state` 159–161; `session-history-index.js:1782–1810`,
`:2287–2298`.

`_writeSessionRows` deletes a session's rows and re-inserts them; pruning deletes
the newest rows. SQLite assigns new rowids as `max(remaining)+1`, so new rows can
land at or below a stored cursor and never be folded. `usage_scan_state` has no
cursor column at all, yet the failure path says "keep the previous cursor".

Fix: per-session watermark `(source, session_id, size, mtime_ms,
parser_version)`, or emit events in the same `BEGIN IMMEDIATE` as the index
write. Persist the watermark columns explicitly.

### 4. `unsupported` has three mutually exclusive definitions

`egm-design`, `egm-structural`, `egm-comprehension`, `egm-inventive-catalyst`,
`egm-style` — lines 212, 264–267, 314–318.

- Line 212: "tool records exist but none parse."
- Lines 264–267: "`parsed_tool_events` stays high while skill events drop to
  zero."
- Brief D5/M8: a clean parse with zero skill hits is a real zero.

A grammar miss parses cleanly and matches nothing, so it is indistinguishable
from genuine zero use. Gemini and opencode have zero live positives, so their
rows become `stale` on an unproven grammar. Fix: gate `unsupported` on a proven
record-shape match and a per-platform calibration positive, with an explicit
predicate, or add an `unverified` state and an honest UI string.

### 5. Coverage and eligibility are two different formulas

`egm-comprehension`, `egm-style`, `egm-inventive-catalyst`, `egm-design` — lines
213–225, 280–282.

`pending`/`stale` use `max(coverage_start, first_seen_at)`; the paragraph then
says eligibility uses `min(first_seen_at, birthtime(artifact_root))`. The
`birthtime` term never appears in either state formula, `artifact_root` is
undefined, and `coverage_start` as "earliest surviving session" is ancient after
a complete backfill, so the `pending` gate is always satisfied.

Also, coverage is closed-world over *surviving* transcripts: a session deleted
before the first backfill is invisible, and its skill is flagged `未使用`.

Fix: define `eligibilityStart = min(first_seen_at, birthtime(artifact_root))`
(validated: finite, > 0), use `max(coverage_start, eligibilityStart)` in both
formulas, and require that on-disk history reaches `coverage_start` before a
`stale` claim. Add the closed-world assumption to Risks.

### 6. Overview's premise contradicts the plan it hands off to

`egm-structural`, `egm-style` — lines 16–18 vs 88–89, 194–199.

Overview: "The data does not exist in the session index: it persists only user
text." Plan: adapters "emit a compact `toolCalls` array into the `extra_json`
column that already exists." The accurate statement is: `content` is user-only,
`extra_json` exists but is currently `null`, and the adapters discard the payload
they already parse. Delete the "no re-parse cost" framing and the claim that
Alternative A is refuted by the schema.

### 7. Name normalization collapses the plugin/managed distinction and misattributes use

`egm-comprehension`, `egm-design`, `egm-zoom-out`, `egm-structural` — lines
167–169, 175, 182–185, 206–208, 364–367.

Stripping `<namespace>:` makes plugin skill `ns:foo` join managed `foo`. The join
has no scope or project column, so two project skills named `review` share one
count, and 264 of 458 observed omp events (skills installed under
`~/.claude/skills`) attach to nothing on the omp list while remaining invisible
on the claude list. The brief's ambiguity rule is absent.

Fix: keep the namespace as part of identity (or mark namespaced events
unattributed), store the resolved root/scope per event, apply the brief's
resolution order, and make ambiguity unattributed.

### 8. Turns are keyed into `event_key`, so "re-fold, not re-parse" is false

`egm-inventive-catalyst`, `egm-design`, `egm-style` — lines 150–151, 201–202.

A new anchor derivation yields new `turn_key`s, hence new event keys, hence a
second row for every historical use. `extractor_version` is stored but no read or
invalidation rule uses it. The same defect hits forks: `session_id` is in the
key, so a forked session replaying a shared prefix double counts.

Fix: `event_key` over `(platform, session_id, call_id, normalized_target)`,
`turn_key` as a nullable attribute, `count = COUNT(DISTINCT turn_key)` at read
time, plus an explicit fork rule.

### 9. The dsh/opencode write path is stated two incompatible ways

`egm-zoom-out`, `egm-comprehension`, `egm-style` — lines 91–98 vs 188–192.

Shape says those readers "call the ledger writer directly"; Ingest says the pass
is the only writer and never runs on the HTTP path, yet those readers are invoked
from list requests.

Fix: one writer. The maintenance pass calls those readers headlessly and writes
the events; readers return records only.

## Majors

### 10. Subagent exclusion contradicts the headline invariant

`egm-design`, `egm-style` — lines 175, 438–447 vs 46–49 and brief M7.

A skill used only inside `agent-*.jsonl` reads 0 and later renders `stale`, which
is the false "unused" the Overview says it avoids. The reversal of brief M7 is
not stated in Overview or Non-Goals.

Fix: count subagent transcripts with the evidence base disclosed, or state the
limitation in Non-Goals and in the drawer copy.

### 11. The codex anchor does not exist for 40% of local history

`egm-design` — line 132; measured 930 of 1,547 rollouts contain `turn_id`
(earliest 2026-02-13), 617 do not.

No fallback is defined beyond "tool call before a user message → `#0`", which
collapses whole sessions into one turn.

Fix: define the fallback anchor (user-message id / `userMessageNumber`) and a
versioned recomputation.

### 12. Fork behavior is unverified, yet the text asserts it

`egm-style`, `egm-design` — lines 201–202.

"Re-parsing a session after a fork or a truncation produces the same `event_key`"
is not proven; a fork can carry a new session id, which changes the key.

Fix: state truncation is a no-op and fork behavior is unverified, or implement
origin-based dedupe.

### 13. `birthtime` fallback can immediately mark a fresh install stale

`egm-design` — lines 222–225.

On filesystems that do not expose birthtime (Linux, overlays, rsync restores),
the min becomes 0 and a fresh install is stale at once.

Fix: validate the value (finite, > 0, not epoch 0), fall back to install or
first-registration time, and test symlink and rsync artifacts.

### 14. Claude's turn anchor is ambiguous at the record level

`egm-design` — line 130; `claude/session-history-adapter.js:300–340`.

Tool results arrive as `type:'user'` records; if extraction walks raw records,
every tool result becomes a turn boundary and overcounts. If it walks normalized
rows, only text-bearing user messages anchor.

Fix: anchor on the adapter's user row / `userMessageNumber` and say so.

### 15. Goal 7 promises per-row coverage that the UI does not provide

`egm-structural`, `egm-style` — lines 66–67 vs 244–252.

Fix: scope the goal to the drawer, or render coverage on the card.

### 16. One counter conflates three failure classes

`egm-structural`, `egm-style` — lines 183–184, 259–262.

`unparsed_tool_events` absorbs malformed lines, ordinary non-skill reads (91k
codex calls, 43k dsh calls), and unmatched skill names.

Fix: `unparsed_lines`, `non_skill_calls`, `unresolved_skill_reads`; store
unresolved reads with `skill_path = null`.

### 17. No Risks & Mitigations section, which the standard requires

`egm-design`, `egm-structural` — Failure handling 253–267, NFRs 449–461.

Missing: wrong attribution from non-injective name normalization, ledger
corruption, worker contention with the UI on a 1.23 GB index, lock hold during
backfill, uncalibrated extractors, coverage holes, unmeasured full re-index cost.

Fix: add `## Risks & Mitigations` with severity and mitigation per risk.

### 18. The config handler does not validate or return the setting as described

`egm-style` — lines 240–242; `src/server/api/config.js:456–466`.

The handler destructures known keys and silently drops the rest; GET `/advanced`
does not return `skillUsage`.

Fix: state that both GET and POST will be changed, with a 400 on invalid shapes.

### 19. No index on `normalized_name`

`egm-style` — lines 149–161, 455.

Only the `event_key` primary key exists; "one indexed query" is unachievable.

Fix: add `CREATE INDEX usage_event_skill ON usage_event(platform,
normalized_name, occurred_at)` or delete the claim.

### 20. Payload enums and copy are unresolved references

`egm-structural`, `egm-style`, `egm-comprehension` — lines 160, 218, 232–233,
248, 253, 298.

`usage.reason`, `scan.state`, `scan.progress` have no value lists; the settings
helper text lives only in the brief; "closed skill" and "artifact ready" are
undefined; CUJ 2 hedges with "(or no usage block)".

Fix: enumerate values and their UI mapping, inline the helper text, define the
two gating terms, and pick one rendering per condition.

### 21. Counter provenance inconsistencies

`egm-structural`, `egm-style` — lines 24–27 vs 163–165 and 429; lines 351–353.

"About 2.5k rows" is not derived from the 915 measured events; 91,304
`tool_output` rows are attributed to Codex alone when the brief measured them
across the index.

Fix: label the estimate and its method; correct the attribution.

## Nits

- `egm-style`: `The anchor per platform, in descending preference` — the table is
  ordered by platform, not preference.
- `egm-style`: `slightly understated` is unquantified; state that pre-first-user
  calls share one synthetic turn and count once.
- `egm-style`: `re-fold` collides with `fold` (extraction); rename one.
- `egm-style`: store `call_id` for audit and say a second read in the same turn
  is ignored.
- `egm-style`: "is cheaper than maintaining a second write path" is comparative
  without a basis.
- `egm-style`: "the helper text from the brief" — inline it.
- `egm-style`: `sed -i` mutates; restrict the dsh rule to read-shaped forms.
- `egm-style`: "no code path writes skill state" is false — enable/disable does
  write state; scope the sentence to this feature.
- `egm-structural`: Alternative J is "Deferred", not rejected; it also appears in
  Future Improvements.
- `egm-structural`: Alternative N's fixture gate appears in no Goal or
  Verification step.
- `egm-structural`: Non-Goals, Open Questions, and Future Improvements give three
  different treatments of plugin-cache skills.
- `egm-structural`: section order puts Open Questions between Architecture and
  CUJs; two of them are de facto decisions.
- `egm-comprehension`: undefined `controlKey`, `shadowed installations`,
  `managed catalog`, `episodes`, `skill_path`.
- `egm-style`: `seven-lens review`, `papers over`, "invites deletion", "merely
  inflates a number" — replace with factual phrasing.
- `egm-style`: `**The idea**:` repeated three times in Future Improvements.
- `egm-style`: 15 uses of `Rejected by author:` restate the Con; keep one
  statement per alternative.

## Cross-lens agreement

Five defects were found independently by three or more lenses: the counting-unit
label (1), the watermark (3), `unsupported` (4), coverage/eligibility (5), and
name-based attribution (7). Those are the ones a revision must fix first; the
remaining items are local and mechanical.
