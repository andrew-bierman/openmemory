"""Synthetic ground-truth ML benchmark generator, NMI/ARI cluster scorer, and retrieval fairness/exposure auditor.

Pure Python 3.10+ offline ML module for exported OpenMemory graphs.
Nothing in ml/colab/ is bundled into the Cloudflare Workers runtime.

Capabilities:
1. `compute_clustering_nmi_and_ari(true_labels, pred_labels)` — exact pure-Python
   Normalized Mutual Information (NMI) and Adjusted Rand Index (ARI).
2. `generate_synthetic_memory_graph(...)` — deterministic seeded generator producing
   a valid v1 `GraphExportPayload` alongside known ground-truth topic clusters,
   injected near-duplicate pairs, injected negation/antonym contradiction pairs,
   and categorized retrieval `EvalCase` queries.
3. `evaluate_pipeline_against_ground_truth(...)` — scores OpenMemory's clustering
   (NMI/ARI), duplicate detection (P/R/F1), contradiction detection (P/R/F1), and
   retrieval MRR/NDCG@10 against ground truth.
4. `audit_retrieval_fairness_and_coverage(...)` — computes top-K catalog coverage,
   Gini exposure inequality, top-hub concentration share, per-type recall parity,
   and evergreen-vs-recent age bias alerts.
5. `format_eval_studio_markdown(...)` — structured Markdown audit report.
"""

from __future__ import annotations

from collections import Counter, defaultdict
from datetime import datetime, timedelta, timezone
import math
import random
from typing import Any, Mapping, Sequence

from openmemory_ml import (
    EvalCase,
    _active_memories,
    _parse_timestamp,
    _score_corpus,
    build_tfidf_embeddings,
    discover_clusters_and_contradictions,
    encode_memories,
    evaluate_retrieval,
)

TOPIC_TEMPLATES: tuple[dict[str, Any], ...] = (
    {
        "topic": "cloudflare_edge",
        "tags": ("cloudflare", "workers", "sqlite"),
        "vocab": (
            "Cloudflare Durable Objects",
            "SQLite WAL storage",
            "Workers edge routing",
            "Vectorize index shard",
            "D1 migration pipeline",
            "R2 snapshot backup",
            "Wrangler local dev",
            "edge latency budget",
        ),
        "directive_pair": (
            "Always enable SQLite WAL checkpointing on Cloudflare Durable Objects.",
            "Never disable SQLite WAL checkpointing on Cloudflare Durable Objects.",
        ),
    },
    {
        "topic": "oauth_security",
        "tags": ("oauth", "security", "auth"),
        "vocab": (
            "OAuth PKCE verifier",
            "JWT audience validation",
            "refresh token rotation",
            "scoped bearer credentials",
            "callback state nonce",
            "session revocation hook",
            "CORS origin allowlist",
            "HMAC signature verification",
        ),
        "directive_pair": (
            "Always enforce PKCE S256 verifier checks for OAuth public clients.",
            "Never skip PKCE S256 verifier checks for OAuth public clients.",
        ),
    },
    {
        "topic": "colab_ml_eval",
        "tags": ("colab", "ml", "retrieval"),
        "vocab": (
            "cosine silhouette clustering",
            "FadeMem temporal half-life",
            "reciprocal rank fusion",
            "MMR diversity packing",
            "Tarjan articulation bridge",
            "active learning uncertainty",
            "hard negative mining",
            "PageRank hub centrality",
        ),
        "directive_pair": (
            "Always prefer MMR diversity packing over greedy ranking for RAG context.",
            "Avoid using greedy ranking instead of MMR diversity packing for RAG context.",
        ),
    },
    {
        "topic": "frontend_brain_ux",
        "tags": ("react", "web", "brain"),
        "vocab": (
            "Three.js cortex atlas",
            "force graph physics cooldown",
            "React Doctor zero warnings",
            "TanStack Router search params",
            "accessible ARIA toolbar",
            "escaped hover tooltip HTML",
            "memoized cluster inspector",
            "streaming pagination cap",
        ),
        "directive_pair": (
            "Always keep React Doctor score at 100 with zero warnings in apps/web.",
            "Never ship apps/web changes with React Doctor warnings enabled.",
        ),
    },
    {
        "topic": "cli_ingestion",
        "tags": ("cli", "ingest", "bun"),
        "vocab": (
            "Bun workspace typecheck",
            "sandbox ingest ledger",
            "incremental chat backfill",
            "secret scanner preflight",
            "deterministic JSON export",
            "conflict merge policy",
            "dry-run patch verification",
            "rate-limited batch upload",
        ),
        "directive_pair": (
            "Always run Bun scripts for local OpenMemory CLI workflows.",
            "Never use npm scripts instead of Bun for local OpenMemory CLI workflows.",
        ),
    },
)


def _comb2(n: int) -> int:
    return (n * (n - 1)) // 2 if n >= 2 else 0


def compute_clustering_nmi_and_ari(
    true_labels: Mapping[str, str],
    pred_labels: Mapping[str, str],
) -> dict[str, float]:
    """Compute exact Normalized Mutual Information (NMI) and Adjusted Rand Index (ARI)."""
    common = sorted(set(true_labels.keys()) & set(pred_labels.keys()))
    n = len(common)
    if n <= 1:
        return {"nmi": 1.0 if n == 1 else 0.0, "ari": 1.0 if n == 1 else 0.0, "evaluatedNodes": n}

    true_counts: Counter[str] = Counter()
    pred_counts: Counter[str] = Counter()
    joint_counts: Counter[tuple[str, str]] = Counter()
    for nid in common:
        t = str(true_labels[nid])
        p = str(pred_labels[nid])
        true_counts[t] += 1
        pred_counts[p] += 1
        joint_counts[(t, p)] += 1

    # Mutual information & entropies
    h_true = -sum((c / n) * math.log(c / n) for c in true_counts.values() if c > 0)
    h_pred = -sum((c / n) * math.log(c / n) for c in pred_counts.values() if c > 0)
    mi = 0.0
    for (t, p), cij in joint_counts.items():
        if cij > 0:
            mi += (cij / n) * math.log((cij * n) / (true_counts[t] * pred_counts[p]))

    if h_true <= 1e-12 and h_pred <= 1e-12:
        nmi = 1.0
    elif h_true + h_pred <= 1e-12:
        nmi = 0.0
    else:
        nmi = max(0.0, min(1.0, (2.0 * mi) / (h_true + h_pred)))

    # Hubert-Arabie Adjusted Rand Index
    sum_comb_ij = sum(_comb2(c) for c in joint_counts.values())
    sum_comb_a = sum(_comb2(c) for c in true_counts.values())
    sum_comb_b = sum(_comb2(c) for c in pred_counts.values())
    total_pairs = _comb2(n)
    expected = (sum_comb_a * sum_comb_b) / total_pairs if total_pairs > 0 else 0.0
    max_index = 0.5 * (sum_comb_a + sum_comb_b)
    denom = max_index - expected
    if abs(denom) <= 1e-12:
        ari = 1.0 if abs(sum_comb_ij - expected) <= 1e-12 else 0.0
    else:
        ari = max(-1.0, min(1.0, (sum_comb_ij - expected) / denom))

    return {
        "nmi": round(nmi, 4),
        "ari": round(ari, 4),
        "evaluatedNodes": n,
    }


def _canonical_pair(a: str, b: str) -> tuple[str, str]:
    return (a, b) if a <= b else (b, a)


def _pair_prf(
    true_pairs: set[tuple[str, str]],
    pred_pairs: set[tuple[str, str]],
) -> dict[str, Any]:
    tp = len(true_pairs & pred_pairs)
    fp = len(pred_pairs - true_pairs)
    fn = len(true_pairs - pred_pairs)
    precision = (tp / (tp + fp)) if (tp + fp) > 0 else (1.0 if not true_pairs else 0.0)
    recall = (tp / (tp + fn)) if (tp + fn) > 0 else 1.0
    f1 = (
        (2.0 * precision * recall) / (precision + recall)
        if (precision + recall) > 0
        else 0.0
    )
    return {
        "tp": tp,
        "fp": fp,
        "fn": fn,
        "precision": round(precision, 4),
        "recall": round(recall, 4),
        "f1": round(f1, 4),
    }


def generate_synthetic_memory_graph(
    *,
    seed: int = 42,
    num_topics: int = 4,
    memories_per_topic: int = 5,
    include_duplicates: bool = True,
    include_contradictions: bool = True,
    stale_fraction: float = 0.3,
    now: datetime | None = None,
) -> dict[str, Any]:
    """Generate a reproducible synthetic GraphExportPayload with exact ML ground truth."""
    rng = random.Random(seed)
    ref_now = now or datetime(2026, 12, 30, 12, 0, 0, tzinfo=timezone.utc)
    selected_topics = TOPIC_TEMPLATES[: max(2, min(len(TOPIC_TEMPLATES), int(num_topics)))]
    per_topic = max(3, int(memories_per_topic))

    memories: list[dict[str, Any]] = []
    edges: list[dict[str, Any]] = []
    true_clusters: dict[str, str] = {}
    true_duplicates: list[tuple[str, str]] = []
    true_contradictions: list[tuple[str, str]] = []
    eval_cases: list[EvalCase] = []

    mem_types = ("fact", "procedure", "preference", "episode", "insight")

    for t_idx, tmpl in enumerate(selected_topics):
        topic_name = str(tmpl["topic"])
        tags = list(tmpl["tags"])
        vocab = list(tmpl["vocab"])
        topic_ids: list[str] = []

        for i in range(per_topic):
            mid = f"{topic_name}_m{i + 1}"
            p1 = vocab[i % len(vocab)]
            p2 = vocab[(i + 1) % len(vocab)]
            p3 = vocab[(i + 2) % len(vocab)]
            mtype = mem_types[(t_idx + i) % len(mem_types)]
            is_stale = (i / per_topic) < stale_fraction
            age_days = rng.randint(60, 150) if is_stale else rng.randint(0, 10)
            ts = (ref_now - timedelta(days=age_days)).isoformat().replace("+00:00", "Z")
            content = (
                f"{p1} coordinates with {p2} and validates {p3} "
                f"inside the {topic_name.replace('_', ' ')} subsystem."
            )
            memories.append(
                {
                    "id": mid,
                    "type": mtype,
                    "content": content,
                    "tags": tags,
                    "updatedAt": ts,
                }
            )
            true_clusters[mid] = topic_name
            topic_ids.append(mid)

        # Connect topic memories in a chain to simulate organic graph structure
        for i in range(len(topic_ids) - 1):
            edges.append(
                {
                    "sourceId": topic_ids[i],
                    "targetId": topic_ids[i + 1],
                    "relationship": "relates_to",
                    "weight": round(0.72 + 0.04 * (i % 4), 2),
                }
            )

        # Direct retrieval eval case for this topic
        direct_expected = [topic_ids[0], topic_ids[1]]

        # Inject 1 known near-duplicate pair per topic
        if include_duplicates:
            base_mem = next(m for m in memories if m["id"] == topic_ids[0])
            dup_id = f"{topic_name}_dup"
            memories.append(
                {
                    "id": dup_id,
                    "type": base_mem["type"],
                    "content": f"{base_mem['content']} Verified copy.",
                    "tags": list(tags),
                    "updatedAt": (ref_now - timedelta(hours=2)).isoformat().replace("+00:00", "Z"),
                }
            )
            true_clusters[dup_id] = topic_name
            true_duplicates.append(_canonical_pair(topic_ids[0], dup_id))
            direct_expected.append(dup_id)

        eval_cases.append(
            EvalCase(
                query=f"{vocab[0]} {vocab[1]}",
                expected_ids=tuple(direct_expected),
                category="direct",
            )
        )

        # Inject 1 known contradiction pair per topic
        if include_contradictions:
            pos_text, neg_text = tmpl["directive_pair"]
            c_pos = f"{topic_name}_rule_a"
            c_neg = f"{topic_name}_rule_b"
            memories.append(
                {
                    "id": c_pos,
                    "type": "preference",
                    "content": pos_text,
                    "tags": list(tags),
                    "updatedAt": (ref_now - timedelta(days=90)).isoformat().replace("+00:00", "Z"),
                }
            )
            memories.append(
                {
                    "id": c_neg,
                    "type": "preference",
                    "content": neg_text,
                    "tags": list(tags),
                    "updatedAt": (ref_now - timedelta(days=1)).isoformat().replace("+00:00", "Z"),
                }
            )
            true_clusters[c_pos] = topic_name
            true_clusters[c_neg] = topic_name
            true_contradictions.append(_canonical_pair(c_pos, c_neg))
            # Neutral topic query (strip leading directive word) tests whether fresher rule wins
            neutral_query = " ".join(pos_text.split()[2:])
            eval_cases.append(
                EvalCase(
                    query=neutral_query,
                    expected_ids=(c_neg,),
                    category="temporal_freshness",
                )
            )

    return {
        "exportPayload": {
            "version": 1,
            "exportedAt": ref_now.isoformat().replace("+00:00", "Z"),
            "memories": memories,
            "edges": edges,
        },
        "groundTruth": {
            "clusters": true_clusters,
            "duplicatePairs": sorted(set(true_duplicates)),
            "contradictionPairs": sorted(set(true_contradictions)),
        },
        "evalCases": eval_cases,
    }


def evaluate_pipeline_against_ground_truth(
    synthetic_bundle: Mapping[str, Any],
    *,
    cluster_threshold: float = 0.28,
    duplicate_threshold: float = 0.78,
    contradiction_threshold: float = 0.35,
    now: datetime | None = None,
) -> dict[str, Any]:
    """Evaluate OpenMemory clustering, dedup, contradiction detection, and retrieval against ground truth."""
    export_payload = dict(synthetic_bundle["exportPayload"])
    gt = synthetic_bundle["groundTruth"]
    eval_cases: list[EvalCase] = list(synthetic_bundle.get("evalCases") or [])
    ref_now = now or datetime(2026, 12, 30, 12, 0, 0, tzinfo=timezone.utc)

    embeddings = encode_memories(export_payload)
    discovered = discover_clusters_and_contradictions(
        export_payload,
        embeddings,
        cluster_threshold=cluster_threshold,
        duplicate_threshold=duplicate_threshold,
        contradiction_threshold=contradiction_threshold,
    )

    pred_cluster_labels: dict[str, str] = {}
    for summary in discovered.get("clusterSummaries") or []:
        cid = str(summary["clusterId"])
        for mid in summary.get("memberIds") or []:
            pred_cluster_labels[str(mid)] = cid
    # Assign singleton cluster labels for any active node not in a multi-node cluster
    for mem in _active_memories(export_payload):
        mid = str(mem["id"])
        pred_cluster_labels.setdefault(mid, f"singleton_{mid}")

    cluster_scores = compute_clustering_nmi_and_ari(
        gt.get("clusters") or {}, pred_cluster_labels
    )

    true_dups = {_canonical_pair(a, b) for a, b in (gt.get("duplicatePairs") or [])}
    pred_dups = {
        _canonical_pair(str(c["sourceId"]), str(c["targetId"]))
        for c in (discovered.get("mergeCandidates") or [])
    }
    dup_metrics = _pair_prf(true_dups, pred_dups)

    true_contra = {
        _canonical_pair(a, b) for a, b in (gt.get("contradictionPairs") or [])
    }
    pred_contra = {
        _canonical_pair(str(c["sourceId"]), str(c["targetId"]))
        for c in (discovered.get("contradictionCandidates") or [])
    }
    contra_metrics = _pair_prf(true_contra, pred_contra)

    retrieval = (
        evaluate_retrieval(
            export_payload, eval_cases, embeddings=embeddings, now=ref_now
        )
        if eval_cases
        else {"mrr": 0.0, "ndcgAt10": 0.0, "recallAt5": 0.0, "perQuery": []}
    )

    by_category: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for case, per_q in zip(eval_cases, retrieval.get("perQuery") or []):
        by_category[case.category].append(per_q)

    category_mrr = {
        cat: round(
            sum(float(row.get("reciprocalRank", 0.0)) for row in rows) / len(rows),
            4,
        )
        for cat, rows in sorted(by_category.items())
        if rows
    }

    return {
        "clustering": cluster_scores,
        "duplicates": dup_metrics,
        "contradictions": contra_metrics,
        "retrieval": {
            "mrr": retrieval.get("mrr", 0.0),
            "ndcgAt10": retrieval.get("ndcgAt10", 0.0),
            "recallAt5": retrieval.get("recallAt5", 0.0),
            "mrrByCategory": category_mrr,
        },
    }


def _compute_gini(values: Sequence[float]) -> float:
    """Compute Gini coefficient in [0, 1] for non-negative exposure counts."""
    n = len(values)
    if n == 0:
        return 0.0
    ordered = sorted(max(0.0, float(v)) for v in values)
    total = sum(ordered)
    if total <= 1e-12:
        return 0.0
    weighted = sum((idx + 1) * val for idx, val in enumerate(ordered))
    gini = (2.0 * weighted) / (n * total) - (n + 1.0) / n
    return round(max(0.0, min(1.0, gini)), 4)


def audit_retrieval_fairness_and_coverage(
    export_payload: Mapping[str, Any],
    eval_cases: Sequence[EvalCase],
    *,
    embeddings: Mapping[str, Sequence[float]] | None = None,
    query_embeddings: Mapping[str, Sequence[float]] | None = None,
    top_k: int = 5,
    semantic_weight: float = 0.55,
    keyword_weight: float = 0.25,
    graph_weight: float = 0.20,
    hop_depth: int = 2,
    decay_model: str = "fademem",
    half_life_days: int = 45,
    now: datetime | None = None,
) -> dict[str, Any]:
    """Audit retrieval exposure inequality (Gini), catalog coverage, type parity, and recency bias."""
    payload = dict(export_payload)
    memories = _active_memories(payload)
    edges = payload.get("edges") or []
    ref_now = now or datetime.now(timezone.utc)
    if not memories or not eval_cases:
        return {
            "activeMemories": len(memories),
            "queryCount": len(eval_cases),
            "topK": int(top_k),
            "catalogCoverage": 0.0,
            "giniExposure": 0.0,
            "top3ExposureShare": 0.0,
            "exposureByType": {},
            "recencyBiasRatio": 1.0,
            "topExposedMemories": [],
            "alerts": [],
        }

    if embeddings is not None and query_embeddings is not None:
        mem_embs = {str(k): list(v) for k, v in embeddings.items()}
        q_embs = {str(k): list(v) for k, v in query_embeddings.items()}
    else:
        mem_embs, q_embs = build_tfidf_embeddings(
            memories, [c.query for c in eval_cases]
        )
        if embeddings is not None:
            mem_embs = {str(k): list(v) for k, v in embeddings.items()}
        if query_embeddings is not None:
            q_embs = {str(k): list(v) for k, v in query_embeddings.items()}

    by_id = {str(m["id"]): m for m in memories}
    k = max(1, min(len(memories), int(top_k)))
    exposure: Counter[str] = Counter({mid: 0 for mid in by_id})

    for case in eval_cases:
        ranked = _score_corpus(
            memories,
            edges,
            mem_embs,
            case.query,
            q_embs.get(case.query, ()),
            semantic_weight=semantic_weight,
            keyword_weight=keyword_weight,
            graph_weight=graph_weight,
            hop_depth=hop_depth,
            decay_model=decay_model,
            half_life_days=half_life_days,
            now=ref_now,
        )
        for mid in ranked[:k]:
            exposure[mid] += 1

    ever_recalled = sum(1 for mid in by_id if exposure[mid] > 0)
    coverage = round(ever_recalled / len(by_id), 4)
    total_slots = sum(exposure.values())
    gini = _compute_gini([exposure[mid] for mid in sorted(by_id)])

    ordered_exposed = sorted(
        ((mid, count) for mid, count in exposure.items()),
        key=lambda item: (-item[1], item[0]),
    )
    top3_slots = sum(count for _, count in ordered_exposed[:3])
    top3_share = round((top3_slots / total_slots) if total_slots > 0 else 0.0, 4)

    # Exposure vs corpus share per memory type
    corpus_by_type = Counter(str(m.get("type") or "fact") for m in memories)
    slots_by_type: Counter[str] = Counter()
    for mid, count in exposure.items():
        slots_by_type[str(by_id[mid].get("type") or "fact")] += count

    exposure_by_type: dict[str, dict[str, float]] = {}
    for mtype, corpus_cnt in sorted(corpus_by_type.items()):
        corpus_share = corpus_cnt / len(memories)
        exp_share = (slots_by_type[mtype] / total_slots) if total_slots > 0 else 0.0
        parity = (exp_share / corpus_share) if corpus_share > 0 else 0.0
        exposure_by_type[mtype] = {
            "corpusCount": corpus_cnt,
            "corpusShare": round(corpus_share, 4),
            "exposureShare": round(exp_share, 4),
            "parityRatio": round(parity, 3),
        }

    # Recent (<=30d) vs older (>30d) per-memory average exposure ratio
    recent_exps: list[int] = []
    older_exps: list[int] = []
    for mid, mem in by_id.items():
        dt = _parse_timestamp(mem.get("updatedAt") or mem.get("createdAt"))
        if dt is None:
            continue
        age_days = max(0.0, (ref_now - dt).total_seconds() / 86400.0)
        if age_days <= 30.0:
            recent_exps.append(exposure[mid])
        else:
            older_exps.append(exposure[mid])

    avg_recent = (sum(recent_exps) / len(recent_exps)) if recent_exps else 0.0
    avg_older = (sum(older_exps) / len(older_exps)) if older_exps else 0.0
    if older_exps and avg_older > 1e-6:
        recency_bias_ratio = round(avg_recent / avg_older, 3)
    elif recent_exps and older_exps and avg_recent > 0:
        recency_bias_ratio = 99.0
    else:
        recency_bias_ratio = 1.0

    alerts: list[str] = []
    if gini >= 0.65:
        alerts.append(
            f"High exposure concentration (Gini={gini:.2f}): a small subset of memories dominates top-{k} results."
        )
    if len(memories) >= 8 and top3_share >= 0.55:
        alerts.append(
            f"Top-3 memories absorb {top3_share * 100:.0f}% of all top-{k} retrieval slots — inspect graph hub weight or apply MMR packing."
        )
    if older_exps and recent_exps and recency_bias_ratio >= 3.0:
        alerts.append(
            f"Strong recency bias ({recency_bias_ratio:.1f}x higher exposure for <=30d memories) — consider raising fact/procedure half-life."
        )
    if coverage < 0.35:
        alerts.append(
            f"Low catalog coverage ({coverage * 100:.0f}% of memories surfaced across {len(eval_cases)} queries)."
        )

    return {
        "activeMemories": len(memories),
        "queryCount": len(eval_cases),
        "topK": k,
        "catalogCoverage": coverage,
        "giniExposure": gini,
        "top3ExposureShare": top3_share,
        "exposureByType": exposure_by_type,
        "recencyBiasRatio": recency_bias_ratio,
        "topExposedMemories": [
            {
                "memoryId": mid,
                "exposureCount": count,
                "exposureShare": round(count / total_slots, 4) if total_slots else 0.0,
                "type": str(by_id[mid].get("type") or "fact"),
                "preview": str(by_id[mid].get("content", "")).strip()[:88],
            }
            for mid, count in ordered_exposed[:8]
            if count > 0
        ],
        "alerts": alerts,
    }


def format_eval_studio_markdown(
    gt_eval: Mapping[str, Any],
    fairness_audit: Mapping[str, Any],
) -> str:
    """Format ground-truth ML benchmark scores and retrieval fairness audit as Markdown."""
    cl = gt_eval.get("clustering") or {}
    dups = gt_eval.get("duplicates") or {}
    contra = gt_eval.get("contradictions") or {}
    ret = gt_eval.get("retrieval") or {}

    lines = [
        "# OpenMemory Ground-Truth Benchmark & Retrieval Fairness Audit",
        "",
        "## 1. Ground-Truth ML Benchmark",
        "",
        "| Task | Primary Metrics |",
        "|---|---|",
        f"| Semantic Clustering | NMI **{cl.get('nmi', 0.0):.4f}**, ARI **{cl.get('ari', 0.0):.4f}** ({cl.get('evaluatedNodes', 0)} nodes) |",
        f"| Duplicate Detection | F1 **{dups.get('f1', 0.0):.4f}** (P={dups.get('precision', 0.0):.3f}, R={dups.get('recall', 0.0):.3f}, TP={dups.get('tp', 0)}/FP={dups.get('fp', 0)}/FN={dups.get('fn', 0)}) |",
        f"| Contradiction Detection | F1 **{contra.get('f1', 0.0):.4f}** (P={contra.get('precision', 0.0):.3f}, R={contra.get('recall', 0.0):.3f}, TP={contra.get('tp', 0)}/FP={contra.get('fp', 0)}/FN={contra.get('fn', 0)}) |",
        f"| Hybrid Retrieval | MRR **{ret.get('mrr', 0.0):.4f}**, NDCG@10 **{ret.get('ndcgAt10', 0.0):.4f}**, Recall@5 **{ret.get('recallAt5', 0.0):.4f}** |",
        "",
        "## 2. Retrieval Coverage & Exposure Fairness",
        "",
        f"- Catalog coverage (top-{fairness_audit.get('topK', 5)}): **{float(fairness_audit.get('catalogCoverage', 0.0)) * 100:.1f}%**",
        f"- Gini exposure inequality: **{float(fairness_audit.get('giniExposure', 0.0)):.4f}** (0 = uniform, 1 = monopoly)",
        f"- Top-3 hub share: **{float(fairness_audit.get('top3ExposureShare', 0.0)) * 100:.1f}%**",
        f"- Recency exposure ratio (<=30d vs >30d): **{float(fairness_audit.get('recencyBiasRatio', 1.0)):.2f}x**",
    ]
    alerts = fairness_audit.get("alerts") or []
    if alerts:
        lines.append("")
        lines.append("### Fairness & Concentration Alerts")
        for alert in alerts:
            lines.append(f"- {alert}")

    return "\n".join(lines) + "\n"
