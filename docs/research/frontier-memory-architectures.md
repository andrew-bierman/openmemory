# Frontier Memory Architectures (2025–2026) for OpenMemory

- **Date**: 2026-12-20
- **Status**: Architecture Blueprint (extends [`dreaming-and-memory-consolidation.md`](dreaming-and-memory-consolidation.md))
- **Scope**: Mapping 2025–2026 agent-memory research onto OpenMemory's Cloudflare-native stack, Config-Driven Memory Lab, and 2D/3D Brain UI while preserving **zero hot-path LLM token cost** on the default recall and write paths.

---

## Executive Summary

OpenMemory's core architectural advantage is **per-tenant SQLite-backed Durable Objects (`MemoryGraph`) + Vectorize + Workers AI embeddings** running inside a single Cloudflare Worker with zero external graph database and zero generative LLM calls on the default hot path.

Evaluating the 2025–2026 agent-memory literature yields a clear four-bucket roadmap:

1. **Build Now (0 hot-path LLM tokens)**:
   - **Bi-Temporal Knowledge Graph** (Zep / Graphiti, `arXiv:2501.13956`)
   - **DO-local SQLite FTS5 BM25 + 2-hop HippoRAG Personalized PageRank** (`arXiv:2502.14802`)
   - **ACT-R Activation + FadeMem Differential Decay (`arXiv:2601.18642`) + MemRL Runtime Q-Utility (`arXiv:2601.03192`)**
   - **Tri-Memory `procedure` Type + `openmemory://procedures`** (LangMem / Mem^p `arXiv:2508.06433` / AWM)
   - **5-Slice Deterministic Local Benchmark Harness vs. Naïve Vector-Only RAG** (LongMemEval / MemoryAgentBench inspired)
2. **Build Next (Pro opt-in)**:
   - **Per-tenant DO `alarm()` debounced `MemoryConsolidationWorkflow` ("Dreaming")** (Letta `MemFS` reversible diffs + Hindsight `reflect` `arXiv:2512.12818`)
   - **Cloudflare Access Operator Admin Panel** (manual Pro promotion, tenant telemetry, Dream Journal cost controls)
3. **Experiment**:
   - **Zero-LLM Vectorize top-$k$ auto-linking** (A-MEM `arXiv:2502.12110` hybrid)
4. **Skip (Explicit Non-Goals)**:
   - Write-time per-turn LLM amplification, external Neo4j/graph DBs, RL weight training (Memory-R1 / Mem-$\alpha$), Context Folding, and full recursive RAPTOR trees.

---

## Architecture Mapping Overview

| Priority | Frontier Capability | Primary Research | Cloudflare-Native Implementation | Config-Driven Memory Lab Knob | 2D/3D Brain UI Affordance | Hot-Path LLM Tokens |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **Build Now** | Bi-Temporal Knowledge Graph | Zep / Graphiti (`arXiv:2501.13956`) | `valid_from`, `valid_until`, `created_at`, `superseded_at` columns & temporal edges in `MemoryGraph` DO SQLite | `asOf` timestamp filter, historical decay weight | **Time-Travel Scrubber** (replay graph state at any date; inspect superseded lineage) | **0** |
| **Build Now** | FTS5 BM25 + 2-Hop PPR Retrieval | HippoRAG 2 (`arXiv:2502.14802`) | DO-local SQLite `FTS5` virtual table + power-iteration Personalized PageRank over typed adjacency lists | `bm25Weight`, `vectorWeight`, `pprDamping`, `pprHops` (1–2), edge-type weights | **Live Spreading Activation** (query seed nodes pulse and propagate heat across 2-hop edges) | **0** |
| **Build Now** | ACT-R + FadeMem + MemRL Q-Utility | ACT-R, FadeMem (`arXiv:2601.18642`), MemRL (`arXiv:2601.03192`) | Per-memory `access_timestamps`, type-specific decay constants $\tau_{\text{type}}$, and EMA `q_utility` in DO SQLite | `actrDecayByType`, `qUtilityAlpha`, `qUtilityWeight`, `recencyHalfLife` | **Node Glow / Size / Halo** (size = ACT-R activation, halo = MemRL Q-utility, opacity = FadeMem freshness) | **0** |
| **Build Now** | Tri-Memory + Procedures | LangMem, Mem^p (`arXiv:2508.06433`), AWM | Add `procedure` memory type + `openmemory://procedures` MCP resource & prompt injection | `regionBoosts` (semantic / episodic / procedural) | **3 Brain Regions** (spatial clustering: Semantic Core, Episodic Timeline, Procedural Cortex) | **0** |
| **Build Now** | 5-Slice Local Benchmark Harness | LongMemEval, MemoryAgentBench | Deterministic local suite comparing OpenMemory hybrid pipeline vs. naïve vector-only RAG baseline | Live A/B preset comparison & metric diff table in Memory Lab | Benchmark replay overlay showing hit/miss activation paths | **0** |
| **Build Next** | Debounced Pro "Dreaming" | Letta `MemFS`, Hindsight `reflect` (`arXiv:2512.12818`), LangMem | Per-tenant DO `alarm()` dirty-threshold trigger -> bounded `MemoryConsolidationWorkflow` + reversible diff ledger | `consolidationEnabled`, `dirtyWriteThreshold`, `cooldownHours` (Pro only) | **Dream Journal with Undo** (inspect synthesized insights & invalidations, revert any run) | **0** (offline Pro opt-in only) |
| **Build Next** | Operator Admin Panel | Operational zero-trust pattern | Cloudflare Access-gated admin routes + Worker Analytics Engine queries + D1 plan mutations | Global kill switches & default lab presets | Operator fleet view (tenant quotas, Vectorize drift, Dream spend) | **0** |
| **Experiment** | Zero-LLM Top-$k$ Auto-Linking | A-MEM (`arXiv:2502.12110`) hybrid | Post-write Vectorize cosine neighbor query ($\ge \theta$) adding `similar_to` edges without LLM generation | `autoLinkEnabled`, `autoLinkThreshold`, `autoLinkTopK` | Dashed semantic-bridge edges toggled in Brain UI | **0** |

---

## 1. Build Now (Zero Hot-Path LLM Tokens)

Every item in this tier runs strictly inside the tenant's `MemoryGraph` Durable Object SQLite + existing Vectorize embedding index. No generative LLM calls are added to write or recall paths, preserving sub-100ms local DO performance and free-tier unit economics.

### 1.1 Bi-Temporal Knowledge Graph (Zep / Graphiti — `arXiv:2501.13956`)

- **Problem**: Standard vector stores and flat memory tables conflate *when the system learned something* (transaction time) with *when the fact was true in the world* (valid time). Updating a preference either overwrites history or returns contradictory facts together.
- **Cloudflare-Native Design**:
  - Track two orthogonal time axes in `MemoryGraph` DO SQLite:
    - **Transaction time**: `created_at`, `updated_at`, `superseded_at`
    - **Valid time**: `valid_from`, `valid_until` (nullable open-ended intervals on both memories and temporal edges such as `updates` / `replaces`)
  - Contradictions and updates **invalidate** prior facts (`valid_until = now`, `status = 'superseded'`, `is_latest = 0`) and link via an `updates` edge rather than hard-deleting history.
  - Extend `/v1/search`, `/v1/context`, and MCP `recall` with an optional `asOf` ISO timestamp parameter so callers can query point-in-time belief states (`valid_from <= asOf AND (valid_until IS NULL OR valid_until > asOf)`).
- **Brain UI & Memory Lab Integration**:
  - Powers the **Time-Travel Scrubber** in the 2D/3D Brain UI: dragging the scrubber filters nodes and edges by `asOf`, highlighting newly superseded nodes and temporal evolution chains in real time.

### 1.2 DO-Local SQLite FTS5 BM25 + 2-Hop HippoRAG Personalized PageRank (`arXiv:2502.14802`)

- **Problem**: OpenMemory's baseline lexical search (`LIKE` substring scanning) cannot rank multi-term queries with TF-IDF/BM25 specificity, and 1-hop neighbor expansion misses 2-hop associative bridges (e.g., *Person -> Project -> Architecture Decision*).
- **Cloudflare-Native Design**:
  - **SQLite FTS5 BM25**: Maintain a DO-local `memory_fts` virtual table (`tokenize = 'porter unicode61'`) synced inside the same SQLite transaction as `memories` writes. This replaces linear `LIKE` scans with exact sub-millisecond BM25 scoring for identifiers, filenames, acronyms, and exact phrases.
  - **2-Hop Personalized PageRank (PPR)**: Fuse normalized BM25 scores and Vectorize cosine similarity scores into a seed personalization vector $\mathbf{p}$ over top-$k$ candidate memories, then run 5–8 power iterations of sparse Personalized PageRank directly in the DO isolate over typed graph edges (weighted by the canonical relationship taxonomy in `packages/core`):
    $$\mathbf{r}^{(t+1)} = (1 - \alpha)\,\mathbf{p} + \alpha\,\mathbf{W}^\top \mathbf{r}^{(t)}$$
    Because a tenant graph is local to the DO's SQLite memory (`<= 25,000` nodes, bounded active subgraph loaded per query), 2-hop PPR completes in single-digit milliseconds with **zero LLM tokens**.
- **Brain UI & Memory Lab Integration**:
  - **Memory Lab** exposes `bm25Weight`, `vectorWeight`, `pprDamping` ($\alpha$), `pprHops`, and per-relationship edge weights so users can inspect rank breakdowns per result.
  - **2D/3D Brain UI** animates **Live Spreading Activation**: seed matches illuminate immediately and propagate intensity waves along traversed edges, making multi-hop recall visually inspectable.

### 1.3 ACT-R Activation + FadeMem Differential Decay (`arXiv:2601.18642`) + MemRL Runtime Q-Utility (`arXiv:2601.03192`)

- **Problem**: Pure semantic similarity treats a one-off stale episode from six months ago identically to a core preference reinforced twenty times this week—and treats noisy memories that are frequently retrieved but never useful the same as high-signal anchors.
- **Cloudflare-Native Design**:
  - **ACT-R Base-Level Activation**: Store compact access telemetry (`access_count`, `last_accessed_at`, and a bounded ring buffer of recent access timestamps) in DO SQLite to approximate power-law base-level activation $B_i = \ln \sum_j t_j^{-d_i}$ without unbounded log growth.
  - **FadeMem Differential Decay (`arXiv:2601.18642`)**: Assign type-aware decay rates $d_{\text{type}}$:
    - Slow decay: `profile`, `decision`, `preference`, `procedure`
    - Medium decay: `fact`, `insight`
    - Fast decay: `episode`
    Frequently accessed memories resist decay; unaccessed transient episodes gracefully recede from top-$k$ without destructive deletion.
    As built, only positive feedback counts as an access; appearing in search results does not, because it made results reinforce themselves.
  - **MemRL Runtime Q-Utility (`arXiv:2601.03192`)**: Track a lightweight per-memory scalar utility estimate $Q_i \in [0, 1]$ (initialized from `importance`/`confidence`) updated via an exponential moving average whenever a recalled memory is reinforced, referenced in follow-up writes, or explicitly marked unhelpful/forgotten—capturing online utility learning with **zero gradient updates or model fine-tuning**.
- **Brain UI & Memory Lab Integration**:
  - **2D/3D Brain UI** maps these signals directly to visual channels:
    - **Node Size** = ACT-R activation strength
    - **Node Glow / Opacity** = FadeMem freshness vs. decay
    - **Outer Halo** = MemRL runtime Q-utility
  - **Memory Lab** provides sliders for decay rates, ACT-R weight, and Q-utility weight with immediate live re-ranking against the active tenant graph.

### 1.4 Tri-Memory Architecture: `procedure` Type + `openmemory://procedures` (LangMem / Mem^p `arXiv:2508.06433` / AWM)

- **Problem**: Semantic facts ("uses Cloudflare D1") and episodic logs ("debugged migration 0006 on Tuesday") are distinct from *procedural memory* ("when running D1 migrations in CI, verify ordering and capture a Time Travel recovery point first"). Mixing procedures into flat facts buries reusable playbooks under high-volume episodes.
- **Cloudflare-Native Design**:
  - Extend `MemoryType` in `@openmemory/core` with `"procedure"` alongside existing types (`fact`, `preference`, `decision`, `episode`, `insight`, `profile`), partitioning the graph cleanly into three cognitive classes:
    1. **Semantic** (`fact`, `preference`, `decision`, `profile`)
    2. **Episodic** (`episode`, `insight`)
    3. **Procedural** (`procedure`)
  - Expose a dedicated MCP resource `openmemory://procedures` (in addition to `openmemory://profile` and `openmemory://recent`) so MCP clients can load active workflows/checklists deterministically at session start without burning search turns.
- **Brain UI & Memory Lab Integration**:
  - **2D/3D Brain UI** organizes nodes into **3 Brain Regions** (Semantic Core, Episodic Timeline, Procedural Cortex) with cross-region provenance edges (`derives`, `supports`, `uses`) clearly visible.

### 1.5 5-Slice Deterministic Local Benchmark Harness vs. Naïve Vector-Only RAG

- **Problem**: Ranking changes and new memory signals are guesswork without a reproducible, zero-credential local benchmark that measures both accuracy and false-positive discipline against a clean baseline.
- **Cloudflare-Native Design**:
  - Build a deterministic local benchmark suite (inspired by **LongMemEval** and **MemoryAgentBench**) running against local `MemoryGraph` + deterministic/mocked vector scores, comparing **OpenMemory Hybrid (FTS5 + Vector + 2-hop PPR + Bi-Temporal + ACT-R/FadeMem/MemRL)** directly against a **Naïve Vector-Only RAG baseline** across 5 slices:
    1. **Single-Hop Factual & Lexical Precision**: exact identifiers, preferences, and facts.
    2. **Multi-Hop Associative Recall**: 2-hop entity/relationship chains where the target does not share surface keywords with the query.
    3. **Temporal Supersession & Contradiction**: outdated facts superseded by newer updates (`asOf` and latest-only accuracy).
    4. **Abstention & Distractor Resistance**: queries with no valid answer in the graph plus adversarial distractors (measuring false-positive recall rate).
    5. **Procedural & Preference Consistency**: surfacing active `procedure` and `preference` memories under competing episodic noise.
  - Emit structured JSONL metrics (`MRR`, `Hit@3`, `Recall@5`, `Abstention Precision`, `Temporal Accuracy`, `P95 latency`) consumable by `scripts/benchmark-trend-report.ts` and inspectable inside the **Config-Driven Memory Lab**.

---

## 2. Build Next (Pro Opt-In & Operations)

### 2.1 Debounced Pro "Dreaming" (`MemoryConsolidationWorkflow`)

Building directly on [`dreaming-and-memory-consolidation.md`](dreaming-and-memory-consolidation.md), extend the Pro opt-in consolidation pipeline with two concrete patterns from 2025–2026 research:

- **Reversible Diff Ledger (Letta `MemFS` pattern)**: Every `MemoryConsolidationWorkflow` run writes an immutable `consolidation_runs` entry inside the tenant DO recording exact `insights_created`, `edges_added`, and `memories_superseded` with pre-run state snapshots.
- **Structured Reflective Synthesis (Hindsight `reflect` — `arXiv:2512.12818`)**: Separate **evidence extraction** (citing exact source memory IDs via `derives` edges) from **belief revision** (emitting explicit `updates` edges with confidence scores), rejecting any synthesized claim that lacks grounded source IDs.
- **Zero-Idle Economics**: Strictly gated to `pro` tier + explicit workspace `consolidationEnabled: true` (default `false`), triggered only by a per-tenant DO `alarm()` debounced behind a dirty-write threshold (`>= 25` unconsolidated writes), cooldown (`>= 6h`), and daily cap (`<= 4` runs/day).
- **Brain UI Affordance**: **Dream Journal** panel showing each consolidation diff, grounded provenance links, token spend, and a **one-click Undo** button that restores superseded flags and archives synthesized outputs cleanly.

### 2.2 Cloudflare Access Operator Admin Panel

- **Problem**: Today, promoting a user to `pro` requires editing `OPENMEMORY_PRO_EMAILS` secrets or running manual `wrangler d1 execute` SQL, and inspecting cross-tenant health requires ad-hoc Analytics Engine queries.
- **Design**:
  - Protect `/admin/ops/*` (API + dashboard view) behind **Cloudflare Access** JWT verification (`CF-Access-Jwt-Assertion` validated against team JWKS) — strictly for operators, never gating customer auth.
  - Capabilities: manual `free <-> pro` workspace tier toggling with audit log, per-tenant quota & Vectorize drift inspection, Dream Journal cost/run telemetry, and safe maintenance triggers.

---

## 3. Experiment

### 3.1 Zero-LLM Vectorize Top-$k$ Auto-Linking (A-MEM `arXiv:2502.12110` Hybrid)

- **Hypothesis**: Full A-MEM mutates historical notes via an LLM on every write (~1.1k tokens/op, 1–5s latency), which violates OpenMemory's write-path budget. However, A-MEM's *neighbor linking* step can be approximated at **zero LLM cost**: after upserting a memory's embedding to Vectorize, query the same tenant's Vectorize namespace for top-$k$ (e.g., $k = 3$) active neighbors with cosine similarity above a strict threshold (e.g., $\ge 0.86$) and insert bounded `similar_to` / `extends` candidate edges in DO SQLite.
- **Evaluation Gate**: Gate behind a Memory Lab feature flag (`autoLinkEnabled: false` by default) and test on the 5-slice benchmark harness. Ship as default only if multi-hop Hit@3 improves measurably without degrading graph density or introducing false-positive PPR drift on the abstention slice.

---

## 4. Explicitly Skip (Non-Goals)

| Approach | Reference Examples | Why OpenMemory Skips It |
| :--- | :--- | :--- |
| **Write-time per-turn LLM amplification** | Mem0 default write pipeline, Graphiti `add_episode` LLM calls, full A-MEM note evolution | Adds 1–5s write latency and linear LLM token cost per turn; breaks free-tier economics and stalls transcript ingestion. Debounced Pro consolidation captures the value at a fraction of the cost. |
| **External graph databases** | Neo4j, FalkorDB, Amazon Neptune | Breaks single-stack Cloudflare deployment, introduces cross-tenant blast radius, adds VPC/managed-DB cost, and adds network round-trips that per-tenant DO SQLite avoids. |
| **RL weight training / model fine-tuning** | Memory-R1, Mem-$\alpha$ | Requires GPU training pipelines, locks memory quality to a single model family, and cannot adapt per-tenant at edge runtime. MemRL's zero-training runtime Q-utility delivers online adaptation inside DO SQLite. |
| **Context Folding / active working-memory compression** | Client harness compaction loops | Working-memory window management belongs in the client harness (Claude Code, Cursor, Codex, Gemini CLI), not the remote MCP memory server. OpenMemory provides bounded, ranked recall and `openmemory://` resources to feed those harnesses. |
| **Full recursive RAPTOR tree summarization** | RAPTOR hierarchical summary trees | Expensive cascading generative summarization trees are brittle under mutable user memories (updates, contradictions, soft-forgets). Flat grounded `insight` synthesis during Pro dreaming is simpler, cheaper, and reversible. |
