# Stage 6 — Comprehension Test

**Target:** `docs/designs/skill-usage-tracking.md`, `FeatureRange` lines 1–486
**Reviewer:** `egm-comprehension` (independent context, no baseline files, no document standard)

## What this proposes

The Skills page already lists every installed skill per platform but never shows whether any of them get used. This design adds, per skill row, an invocation count, a first/last-used time, and a "not used in N days" tag, derived from the local CLI session transcripts this tool already reads. Because the message index deliberately keeps only user text (assistant/tool rows have empty bodies), the design adds a new append-only SQLite ledger (`skill-usage.sqlite`) whose rows are individual skill-use events, deduplicated per (session, turn, skill). Events are produced by per-platform extraction rules — four session-history adapters (claude, codex, omp, gemini) write a compact `toolCalls` array into the existing `extra_json` column; the dsh and opencode readers write to the ledger directly — ingested by a bounded maintenance pass, then joined by normalized skill name into `GET /api/skills`. The count is per user turn, not per tool call. One global setting (`staleDays`, default 30) drives both the tag and the state, and the Skills list, cards, detail drawer and settings drawer each gain a small additive piece. Counts are monotonic: nothing deletes ledger rows, so transcript pruning or cache clearing cannot lower a number. When a platform's records cannot be parsed, or coverage is too short, the UI says so instead of showing zero.

## How the existing system works, per this document

The tool indexes per-platform CLI session transcripts (claude, codex, omp, gemini) through four "session-history adapters" into a `session-history.sqlite` index living under a cache directory, with a `parser_version` that can force re-parsing, a maintenance worker guarded by a pid lock, and pruning that removes index rows whose files vanished. The design asserts this index stores messages but strips assistant/tool bodies, so it can prove a tool ran but not which skill it touched. dsh and opencode are outside that adapter registry (it lists four platforms), each with its own reader for its own on-disk format (zstd JSONL; a "part" table). A skills service reads an installed-skill catalog, dedupes rows, and returns them through `/api/skills` (plus a project-scoped variant consumed by a web wrapper); settings go through `POST /api/config/advanced`.

## Findings

1. **[Major] Normalization destroys the plugin/managed distinction** — lines 167–169, 175, and non-goal 73–74. Stripping a `<namespace>:` prefix and case-folding makes a plugin skill `ns:foo` normalize to `foo`, so it joins (and inflates) a managed skill named `foo`. That directly contradicts the stated preference for "no claim" over a wrong claim (line 46) and the non-goal that plugin-cache skills "appear only in a diagnostic count." A naive reader concludes plugin use is attributed to managed rows; the document never acknowledges the collision.

2. **[Major] The state formula contradicts the eligibility prose** — lines 216–217 vs 222–224. `stale`/`pending` use `max(coverage_start, first_seen_at)`, but the paragraph then says pre-existing skills use `min(first_seen_at, birthtime(artifact_root))`. The `birthtime` term never appears in the formula, so the stated mitigation (line 224, "the minimum can only delay a stale claim") does not apply to the rule actually written. Also `artifact_root` is undefined, and `first_seen_at` is "recorded at first observation" (222) — for pre-existing skills that is the rollout date, which the paragraph admits would delay every claim.

3. **[Major] State precedence makes a used skill render as "統計中"** — lines 212–215 vs 246–247. `pending` is listed before `used`, and its age test ignores usage. A skill installed 5 days ago with `staleDays=30` that was used today therefore satisfies `pending`, yet `SkillCard` only shows the "调用 N 次" line for `used`. The document does not say which state wins, and a naive reader concludes recent installs hide their counts.

4. **[Major] "Unsupported" has no operational definition** — lines 211, 259–263. The state requires knowing a platform "has tool records but none parse," and failure handling claims `parsed_tool_events` stays high "while skill events drop to zero" triggers it. No threshold or per-platform expectation is given, so a genuine zero-use platform and a broken extractor are indistinguishable. A reader cannot implement this rule from the text.

5. **[Major] The write path for dsh/opencode is stated two incompatible ways** — lines 91–98 vs 188–190 (and diagram 107–117). Shape says those readers "call the ledger writer directly"; Ingest says the pass folds "the dsh and opencode readers' own streams," with a cursor in `usage_scan_state`. One implies writes during a session read (possibly an HTTP request, which line 191 forbids), the other writes in maintenance. Which is authoritative?

6. **[Major] Coverage semantics are not pinned down** — lines 160–161, 219–220, 279–281. `coverage_start` is "the earliest session timestamp covered by a completed backfill," while `usage_scan_state` also stores `coverage_end` and `status` that the state computation never uses. Whether coverage is the corpus minimum or a scan window is unclear, and the open question ("no sessions in the last N days has no usable coverage") introduces a second definition. A reader cannot compute `pending` reliably.

7. **[Major] Turn anchors mix two incompatible kinds of identifier** — lines 126–135. Claude/omp/gemini/opencode anchor on "the most recent user message id"; codex anchors on `payload.turn_id` and dsh on `data.turn` (an integer). Neither `turn_id` nor `data.turn` is defined, nor is it stated that the former is stable across re-parse (which the idempotency claim at 199–201 depends on). The comparability argument in Alternative L (lines 385–390) presumes properties of these fields the reader is never given.

8. **[Major] Undefined gating terms** — "artifact ready" (line 58, 217) and "closed skill" (line 248) appear only once and gate visible behavior. A reader cannot tell what makes install status "ready" or what "closed" means (uninstalled? disabled? deleted?).

9. **[Nit] "The index already parses these sessions" vs "empty bodies"** — lines 12–14, 91–92, 194–196. A reader cannot tell whether adapters today parse tool-call blocks (and merely discard them) or not; this determines whether the `parser_version` re-parse (196) is genuinely needed.

10. **[Nit] Unreconciled event volume** — lines 24–27 (11+458+180+266 ≈ 915 observed) vs "about 2.5k rows" (163–165, 429). No explanation of the gap.

11. **[Nit] Unspecified payload enums** — lines 218, 231–234: `reason` is "machine-readable detail" with no value list; `scan.state`/`scan.progress` shapes are unspecified while the UI and API expose them.

12. **[Nit] Alternative F is unverifiable** — lines 364–368 uses `controlKey` and "shadowed installations" with no definition anywhere in scope; a reader cannot judge the rejection.

13. **[Nit] Root discovery is assumed** — lines 65–66, 181–184: "transcript roots this tool can read" and "the platform's discovery paths" determine all attribution, but neither is described.

14. **[Nit] CUJ 2 hedges its own acceptance test** — line 300: "`統計中` (or no usage block)" makes the journey non-falsifiable.
