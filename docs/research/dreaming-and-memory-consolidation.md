# Dreaming, Sleep-Time Compute, and Memory Consolidation in OpenMemory

- **Issue**: [#122](https://github.com/andrew-bierman/openmemory/issues/122)
- **Date**: 2026-12-19
- **Status**: Research & Architecture Proposal (No runtime changes in this PR)

## Executive Summary

**Does someone already solve this well?** Yes—different parts of the problem are already solved cleanly in open source:
- **Letta (Sleep-Time Compute / Dreaming)** solves *offline core-block synthesis* for long-lived, multi-turn stateful assistants where the same learned context is amortized across many future queries.
- **LangMem (`ReflectionExecutor`)** solves *cost-bounded background consolidation* via debouncing—canceling pending jobs while a conversation is active and running a single batched consolidation once traffic settles.
- **Zep / Graphiti** solves *bi-temporal contradiction invalidation* (`valid_at` / `invalid_at` + edge invalidation without deleting history).
- **Mem0** solves *atomic fact extraction and deduplication* on write (though its managed "Dream" / profile features sit outside the core OSS SDK).
- **HippoRAG 2** and **A-MEM** solve *multi-hop associative graph diffusion* (Personalized PageRank) and *self-organizing Zettelkasten note linking*.

**Does dreaming belong in OpenMemory?**
- **No, not as a default and never on the `free` tier.** OpenMemory's core differentiator is **zero-LLM-token, deterministic edge memory**: `MemoryGraph` (per-tenant Durable Object SQLite) + Vectorize (`@cf/baai/bge-small-en-v1.5`) + deterministic regex/dictionary signal extraction (`extractMemorySignals` in `apps/api/src/memory-signals.ts`) + 1-hop graph expansion. At `free` tier scale (`<= 250` active memories, `50` writes/day), `getProfile()` + Vectorize + 1-hop graph expansion already deliver low-latency recall without burning generative LLM tokens.
- **Yes, narrowly, as an optional `pro`-only background mode** (`consolidationEnabled: true`, default `false`). For Pro tenants ingesting high-volume `episode`s and conversation transcripts (`up to 25,000` memories, `5,000` writes/day), deterministic regex cannot detect implicit semantic contradictions (`updates` / `supersedes_id`), distill repeated episodes into durable `insight`/`profile` memories, or clean up near-duplicate chunks.

---

## 1. Letta Research Labs: Dreaming / Sleep-Time Compute

- **Primary Sources**:
  - Paper: [*Sleep-time Compute: Beyond Inference Scaling at Test-time*](https://arxiv.org/abs/2504.13171) (Apr 2025, Letta + UC Berkeley)
  - Blog: [Sleep-time Compute](https://www.letta.com/blog/sleep-time-compute)
  - OSS Repos: [`letta-ai/sleep-time-compute`](https://github.com/letta-ai/sleep-time-compute) (evals/benchmarks), [`letta-ai/letta`](https://github.com/letta-ai/letta) (`enable_sleeptime=True`, `sleeptime_agent_frequency=N`, and git-backed `MemFS` dreaming in Letta Code via [docs.letta.com](https://docs.letta.com)).

### Architecture & Mechanics
- **Dual-agent split**: A primary low-latency agent handles user turns and fast tactical edits (`memory_insert`, `memory_replace`), while an asynchronous **Sleep-Time Agent** runs out-of-band (every `N` steps/messages, on context compaction, or during idle gaps).
- **Consolidation**: The sleep-time agent reads recent transcripts/logs and rewrites shared core memory blocks (`memory_rethink`) or `MemFS` files—deduplicating, pruning stale facts, resolving contradictions, and pre-computing "learned context."
- **Optional review gate**: "Agent reviews before applying" adds a second background critique pass before committing diffs (doubling background token spend).
- **Asymmetric models**: Decouples the live chat model from the offline consolidation model.

### Cost, Latency, and Failure Modes
- **Latency**: Moves heavy synthesis off the critical path, reducing live TTFT and active prompt size.
- **Cost & Amortization**: Reported ~5× less test-time compute for equal accuracy on Stateful GSM-Symbolic / AIME, and ~2.5× lower average cost/query on *Multi-Query* GSM-Symbolic **only when** consolidated context is amortized across multiple future queries. It *relocates* tokens rather than eliminating them—idle or low-reuse workloads see **net higher cost**.
- **Hallucination amplification**: Offline misinterpretations baked into persistent core blocks silently poison future turns unless guarded by provenance or an expensive review pass.
- **Write-write concurrency**: Requires strict versioning/locking (e.g., `MemFS` git commits) so live writes and background `memory_rethink` do not clobber each other.

---

## 2. Comparison of Newer OSS Memory Consolidation Approaches

| System | Core Mechanism | What It Solves Well | Compute / LLM Cost Profile | Key Gaps / Caveats |
| :--- | :--- | :--- | :--- | :--- |
| **Letta / MemGPT** (`letta-ai/letta`) | Dual-agent `memory_rethink` + `MemFS` git-backed dreaming | Prompt-bloat reduction & offline synthesis for high-reuse stateful assistants | Amortizes only across repeated queries; idle runs burn tokens | Hallucination amplification; lag on fast-changing state; concurrency locking |
| **Zep / Graphiti** (`getzep/graphiti`, [arXiv:2501.13956](https://arxiv.org/abs/2501.13956)) | Bi-temporal KG (`valid_at`/`invalid_at`) + `add_episode` + `build_communities` | Temporal state tracking & contradiction invalidation; sub-300ms P95 hybrid reads | Heavy write-time LLM amplification; naive `build_communities` is $O(\text{total\_nodes})$ | Requires external graph DB (Neo4j/FalkorDB/Neptune) |
| **Mem0** (`mem0ai/mem0`, [arXiv:2504.19413](https://arxiv.org/abs/2504.19413)) | Atomic fact extraction + LLM add/update/delete conflict resolution ($\text{Mem0}_g$ adds triplets) | Drop-in cross-session fact extraction & dedup (~91% lower P95 latency vs full-context on LOCOMO) | Per-write LLM + embedding calls | Advanced Graph Memory, User Profiles, and "Dream" features live in managed/commercial tiers, not core OSS SDK |
| **HippoRAG 2** (`OSU-NLP-Group/HippoRAG`, [arXiv:2502.14802](https://arxiv.org/abs/2502.14802)) | Offline OpenIE `(s, r, o)` triples + synonymy edges + Personalized PageRank (PPR) | Single-step multi-hop associative recall over large corpora (+7% over NV-Embed-v2) | 1 OpenIE LLM call/passage + query triple filter; PPR walk is LLM-free | Built for static corpus multi-hop QA, not conversational preference mutation |
| **A-MEM** (`agiresearch/A-mem`, [arXiv:2502.12110](https://arxiv.org/abs/2502.12110)) | Zettelkasten notes + top-$k$ neighbor linking + historical note evolution | Self-organizing associative note networks (85%–93% fewer tokens than MemGPT baselines) | ~1,173 tokens/op (<$0.0003/op on GPT-4o-mini); ~5.4s write latency (1.1s local 1B) | Mutates historical notes on write; higher write latency |
| **LangMem** (`langchain-ai/langmem`) | Semantic/Episodic/Procedural split + debounced `ReflectionExecutor` | Eliminating per-turn extraction waste via **debounced** background batching | 1 batched LLM call per settled window (vs $N$ per-turn calls) | Coupled to LangGraph `BaseStore`; no native bi-temporal graph or PPR |

### Key Synthesis from OSS
1. **Write-time LLM amplification is the #1 cost trap**: Firing LLM extraction/evolution on every turn scales poorly and kills margins on multi-tenant hosted tiers.
2. **LangMem's debouncing + Graphiti's non-destructive invalidation** are the two highest-leverage patterns for a system like OpenMemory: batch consolidation only after activity settles, and represent contradictions with `superseded` / `valid_until` + `updates` edges rather than destructive overwrites.

---

## 3. Honest Evaluation: Does Dreaming Belong in OpenMemory?

### Why it does NOT belong on `free` (or as a default)
1. **OpenMemory already works without generative LLM calls**: `MemoryGraph` (`apps/api/src/memory-graph.ts`), `extractMemorySignals` (`apps/api/src/memory-signals.ts`), `Vectorize`, and `getProfile()` run with **zero generative LLM token spend**.
2. **Free-tier economics**: `PLAN_LIMITS.free` caps tenants at `250` active memories, `50` writes/day, `100` recalls/day, and disables Workers AI reranking (`allowAiRerank: false`) and async ingestion (`allowAsyncIngestion: false`). Adding background LLM dreaming to free tenants would create unbounded idle/background AI cost for zero-revenue users.
3. **Small-graph diminishing returns**: Below ~250 memories, deterministic profile queries + semantic search + 1-hop graph expansion already surface relevant context cleanly.

### Where it DOES fit: Optional `pro`-Only Mode
For **Pro** tenants (`PLAN_LIMITS.pro`: `25,000` memories, `5,000` writes/day, `allowAsyncIngestion: true`) using OpenMemory for high-volume `episode`s and conversation transcripts, an **opt-in** consolidation mode (`consolidationEnabled: true`, default `false`) fills three concrete gaps that deterministic regex cannot:
1. **Implicit contradiction resolution**: Detecting when a newer `fact` or `preference` implicitly contradicts an older one and creating an `updates` edge + marking the older memory `status = 'superseded', is_latest = 0`.
2. **Episodic-to-Insight distillation**: Synthesizing clusters of related `episode`s into concise `insight` / `profile` memories linked via `derives` edges—without deleting the underlying episodes.
3. **Deterministic hygiene (0 LLM tokens)**: Expiring `valid_until < now` memories to `archived` and repairing Vectorize partition drift.

---

## 4. Proposed Cost-Bounded Architecture (Gated Off Free Tier)

If implemented in a future Pro feature, it should be strictly bounded across plan gating, trigger debouncing, batch size, and token budget:

### 4.1 Plan & Opt-In Gate (`packages/core/src/index.ts`, `apps/api/src/plans.ts`)
- Extend `PLAN_LIMITS`:
  - `free`: `allowBackgroundConsolidation: false`, `dailyConsolidations: 0`
  - `pro`: `allowBackgroundConsolidation: true`, `dailyConsolidations: 4` (max 4 consolidation runs per UTC day per tenant)
- Enforce via `PlanQuotaError` (`403 pro_plan_required` / `429 daily_consolidation_limit_exceeded` with `limitRequestUrl` CTA).
- Require explicit workspace opt-in (`consolidationEnabled: boolean`, default `false`) so Pro users never incur unexpected background AI spend.

### 4.2 Dirty-Threshold + Debounced DO `alarm()` (Zero Idle Cost)
Never scan all tenants on the global `*/15 * * * *` cron (`wrangler.jsonc`). Instead, use event-driven per-tenant state inside `MemoryGraph` DO SQLite:
- Track `consolidation_state (unconsolidated_writes INTEGER, last_consolidated_at TEXT)` in `MemoryGraph`.
- On memory/source writes, increment `unconsolidated_writes`.
- Only when **all** conditions hold:
  1. Tenant plan is `pro` and `consolidationEnabled === true`
  2. `unconsolidated_writes >= 25` (dirty threshold)
  3. Cooldown elapsed since `last_consolidated_at` (e.g., `>= 6 hours`)
  4. `dailyConsolidations` quota has remaining budget
- Schedule a **debounced Durable Object `alarm()`** (e.g., `now + 10 minutes`). Subsequent writes within the window reset or reuse the pending alarm (LangMem `ReflectionExecutor` pattern), eliminating per-turn thrash and guaranteeing **zero compute/AI spend on idle tenants**.

### 4.3 Two-Stage Bounded `MemoryConsolidationWorkflow`
When the DO `alarm()` fires, it enqueues a `MemoryConsolidationWorkflow` keyed by `(tenantId, generation, windowId)`:
1. **Stage A — Deterministic Hygiene (0 LLM tokens)**:
   - Archive memories where `valid_until < now`.
   - Select at most `25` unconsolidated active memories (prioritizing `episode`s and recent `fact`s) with total prompt input capped at `<= 16,000` chars.
2. **Stage B — Single Bounded Workers AI Call**:
   - One structured-JSON call (`max_tokens <= 1,024`) emitting at most:
     - `3–5` synthesized `insight` / `profile` memories (written with `derives` edges pointing to source memory IDs).
     - Explicit contradiction pairs `(newerId, olderId)` (creating an `updates` edge and marking `olderId` as `status = 'superseded', is_latest = 0` + `deleteTenantVectors`).
   - **Never hard-delete** source memories so provenance and rollback remain intact.

### 4.4 Safety & Accounting
- Guard all workflow writes with `assertIngestionGeneration(generation)` so tenant purges/resets cannot be resurrected by in-flight jobs.
- Increment `consumeDailyQuota("consolidations", 1, limits.dailyConsolidations)` before invoking Workers AI.
- Emit structured events (`openmemory.consolidation`) to `OPENMEMORY_ANALYTICS` with `inputChars`, `outputTokens`, `insightsCreated`, and `memoriesSuperseded` for cost observability.
