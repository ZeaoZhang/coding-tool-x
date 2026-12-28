# Stage 5 — Initial Zoom Out Review

**Target:** `docs/designs/skill-usage-tracking.md` (729 lines)
**Reviewers:** `egm-zoom-out`, `egm-inventive-catalyst` (independent contexts)
**Context:** `concepts_brief.md`, `AGENTS.md`, `session-history-index.js`, `session-history-adapters.js`

## Verdict

The core shape survives: the index drops non-user bodies, the only SQLite lives
under the cache with a cascade on prune, the adapters discard the payloads they
already hold, and the worker/lock seams are worth reusing. Ledger-outside-cache
and the rejections of content, FTS, atime, and proxy snapshots stand. No new UI
component is proposed, which respects the repo rule.

Four claims do not survive: the counting unit, the six-platform commitment, the
ingest watermark, and the per-platform join.

## Findings

### 🔴 Blocker — The counting unit contradicts the brief and duplicates existing data

`egm-zoom-out` — Turn semantics (120–150), event key (152), card copy (246).

The brief defers turn episodes: "the user's question is invocation count;
episodes can be added later without changing the ledger." This design promotes
turns to the counting unit and adds an anchor table, a walk-back rule, two
platform special cases, a `<session_id>#0` fallback, and `turn_key` inside the
event key. The anchor machinery already exists as data: every adapter numbers
user messages and the index persists `session_message.user_message_number`.

The same finding appears from the inventive lens: `event_key` embeds a derived
turn, so the claim "changing the anchor rule requires a re-fold, not a re-parse"
is false — a new derivation produces new keys and double counts the same
history. `extractor_version` is stored but never used to supersede old rows.

Recommendation: key one event per call
(`sha256(platform | session_id | call_id | normalized_name)`), keep `turn_key` as
a nullable attribute, and compute `count = COUNT(DISTINCT turn_key)` at read
time. Anchor-rule changes and re-folds then cannot duplicate a row. If turns stay
the unit, the doc must delete the comparability claim and say "platform-native
turn" instead.

### 🔴 Blocker — The six-platform commitment defeats the document's own safety rule

`egm-zoom-out` — Goal (55), extraction rows (175–183), Open Questions (283–291),
CUJ 5.

Gemini has zero skill reads in 653 tool calls; opencode has zero tool parts in
six local sessions. For both, `parsed_tool_events == 0`, which the design defines
as "a real zero", not `unsupported`. After N days every gemini and opencode skill
is tagged `近 N 天未使用` on the strength of a grammar never seen working. All 915
observed records come from claude, codex, omp, dsh.

Recommendation: either ship four extractors and report the other two through
`unsupported`, or keep six and add a distinct `unverified` state with its own UI
string. The current text claims both.

`egm-inventive-catalyst` adds: a grammar miss parses cleanly and matches nothing,
so it is indistinguishable from a real zero. Provenance, not the zero-hit rule,
must decide `unsupported`.

### 🟡 Major — The ingest watermark has no schema home and can skip rows

`egm-zoom-out`, `egm-inventive-catalyst` — Ingest (188–192), `usage_scan_state`
(159–161).

The pass folds "index rows newer than the last processed message rowid", but
`usage_scan_state` has no cursor column. `session_message` has a composite
primary key and no `AUTOINCREMENT`; `_insertSession` deletes and re-inserts a
session's rows, so rowids are reused and a stored watermark can silently skip
messages. A `parser_version` bump rewrites every session at once.

Recommendation: iterate sessions whose `parser_version` is behind, read each
session's rows in one query, and record the completed session rather than a
rowid. That also removes the need for a row-level cursor and makes re-ingest a
per-session no-op.

### 🟡 Major — `skill_observation` is dead weight in release 1

`egm-zoom-out` — (156–158), eligibility (222–226), store API (500–520).

First observation cannot predate install, so `min(first_seen_at, birthtime)`
equals `birthtime` for every skill on first release. A write-once table and two
store methods exist for a case the document itself says can only delay a claim.
Recommendation: drop the table; use artifact `birthtime` for eligibility and keep
`firstUsedAt = MIN(occurred_at)` on the read side.

### 🟡 Major — `unsupported` cannot fire as written; three counters share one meaning

`egm-zoom-out` — Definition (212), failure handling (266), counters (159–161,
184, 259).

"Tool records exist but none parse" and "skill events drop to zero while parsed
events stay high" are different conditions; the second is identical to genuine
zero use, so the format-change net in CUJ 5 does not exist. Separately,
`unparsed_tool_events` is incremented for skipped lines, for ordinary non-skill
reads (91k codex calls, 43k dsh calls), and for unmatched skill names.

Recommendation: three counters, one meaning each — `parse_failures`,
`non_skill_calls`, `unattributed_skill_names` — and `unsupported` defined as
`parse_failures > 0 && skill_events == 0`. Otherwise state plainly that a silent
grammar change looks like a zero.

### 🟡 Major — The per-platform join discards 58% of measured omp evidence

`egm-zoom-out` — Read path (99–101, 205–211), normalization (166–168).

264 of 458 omp skill reads name skills installed outside `~/.omp/agent/skills`.
Joining a platform-scoped ledger by bare name attaches those events to no omp
card and hides them from the claude list too. The brief's resolution order
(project scope by session cwd → unique user scope → unique across roots;
ambiguity unattributed) is absent.

The inventive lens adds a second defect: rows are per platform, but the aggregate
is grouped by name, so a Claude row can inherit omp counts while its own
coverage says otherwise.

Recommendation: state the resolution order explicitly, make ambiguity
unattributed, and add `countInPlatform` as the field that drives the state. A
second, clearly labelled cross-platform number is optional.

### 🟡 Major — Two write paths for dsh and opencode

`egm-zoom-out` — Shape item 1 (90–93) vs. Ingest (188–192).

Shape says the dsh and opencode readers call the ledger writer directly; Ingest
says nothing runs on the HTTP path. Those readers are invoked from list
requests, so the first sentence describes a write on the UI path — for the two
platforms with the least evidence.

Recommendation: one write path. Call those readers from the maintenance pass and
delete the direct-write sentence.

### 🟡 Major — Coverage has two incompatible definitions

`egm-inventive-catalyst` — Goals (57–59), state formula (213–225), Open Question
(280–282).

`coverage_start` as "the earliest session timestamp covered" is ancient after a
complete backfill, so the `pending` gate is always satisfied and the Open
Question's "no recent sessions → pending" cannot occur. Conversely,
`min(first_seen_at, birthtime)` makes every pre-existing skill immediately
eligible by assuming the artifact existed for the whole backfilled window.

Recommendation: define coverage as the observed window
`[max(earliest covered session, now − N), now]` and render the observed day count
in the drawer. A proportional claim is more honest than a binary tag.

### 🟢 Nits

- `egm-zoom-out`: the 28-entry implementation plan belongs in the PR description,
  not a design record; keep a seam table here.
- `egm-zoom-out`: `staleDays` is validated in three places; the loader already
  normalizes.
- `egm-zoom-out`: `extractor_version` has no consumer; document the invalidation
  or drop it.
- `egm-zoom-out`: the drawer promises "first seen" while the API exposes
  `firstUsedAt`; `usagePolicy.scan.progress` is undefined.
- `egm-inventive-catalyst`: `usage_scan_state` has no cursor column; the failure
  path depends on one.
- `egm-inventive-catalyst`: two extraction seams mean two contracts for
  `extractor_version` and diagnostics.

## Ideal Final Result

Each row answers "how often, when last, over what observed window" from one
durable record per skill-targeting call, written by the seam that already parses
that call. Identity is the provider call id, not a derived turn or a cache rowid.
Turn grouping, anchor changes, forks, and re-parses are read-time derivations
that cannot duplicate a row. Every zero carries its measured coverage, so "no use
observed" and "could not observe" are never the same string.

No false compromise was left unexamined; the four contradictions above are
declared closed by the document and are not.
