"""Multi-signal retrieval reranking (BM25 + RRF + Rocchio PRF) and hard-negative mining.

Pure Python 3.10+ offline ML evaluation module for exported OpenMemory graphs.
Nothing in ml/colab/ is bundled into the Cloudflare Workers runtime.
"""

from __future__ import annotations

from collections import Counter, defaultdict
from datetime import datetime, timezone
import math
from typing import Any, Mapping, Sequence

from openmemory_ml import (
    EvalCase,
    NEGATION_CUES,
    SUPERSESSION_CUES,
    _active_memories,
    _memory_text,
    _ndcg_at_k,
    _parse_timestamp,
    _prepare_eval_embeddings,
    _score_corpus,
    compute_decay_freshness,
    cosine_similarity,
    encode_memories,
    tokenize,
)


def compute_bm25_scores(
    memories: Sequence[Mapping[str, Any]],
    query: str,
    *,
    k1: float = 1.5,
    b: float = 0.75,
) -> dict[str, float]:
    """Compute Okapi BM25 lexical relevance scores over active memory text + tags."""
    if not memories:
        return {}

    query_terms = tokenize(query)
    if not query_terms:
        return {str(mem["id"]): 0.0 for mem in memories}

    doc_tokens: dict[str, Counter[str]] = {}
    doc_lens: dict[str, int] = {}
    df: Counter[str] = Counter()

    for mem in memories:
        mid = str(mem["id"])
        toks = tokenize(_memory_text(mem))
        counts = Counter(toks)
        doc_tokens[mid] = counts
        doc_lens[mid] = len(toks)
        for term in counts:
            df[term] += 1

    n_docs = len(memories)
    avgdl = sum(doc_lens.values()) / max(1, n_docs)
    unique_q_terms = list(dict.fromkeys(query_terms))

    scores: dict[str, float] = {}
    for mem in memories:
        mid = str(mem["id"])
        counts = doc_tokens[mid]
        dl = doc_lens[mid]
        score = 0.0
        for term in unique_q_terms:
            tf = counts.get(term, 0)
            if tf <= 0:
                continue
            doc_freq = df.get(term, 0)
            idf = math.log(1.0 + (n_docs - doc_freq + 0.5) / (doc_freq + 0.5))
            denom = tf + k1 * (1.0 - b + b * (dl / max(1e-6, avgdl)))
            score += idf * (tf * (k1 + 1.0)) / max(1e-9, denom)
        scores[mid] = score

    return scores


def reciprocal_rank_fusion(
    rankings: Mapping[str, Sequence[str]],
    *,
    k: int = 60,
    weights: Mapping[str, float] | None = None,
) -> list[tuple[str, float]]:
    """Fuse multiple ranked ID lists via weighted Reciprocal Rank Fusion: sum(w / (k + rank))."""
    k_val = max(1, int(k))
    fused: dict[str, float] = defaultdict(float)
    for signal_name, ordered_ids in rankings.items():
        w = 1.0 if weights is None else float(weights.get(signal_name, 1.0))
        if w <= 0.0:
            continue
        for rank, mid in enumerate(ordered_ids, start=1):
            fused[str(mid)] += w / (k_val + rank)
    return sorted(fused.items(), key=lambda item: (-item[1], item[0]))


def expand_query_rocchio(
    query_embedding: Sequence[float],
    memory_embeddings: Mapping[str, Sequence[float]],
    positive_ids: Sequence[str],
    *,
    negative_ids: Sequence[str] = (),
    alpha: float = 1.0,
    beta: float = 0.45,
    gamma: float = 0.15,
) -> tuple[float, ...]:
    """Apply Rocchio pseudo-relevance feedback to refine a query embedding vector."""
    if not query_embedding:
        return ()
    dim = len(query_embedding)

    def _mean_vec(ids: Sequence[str]) -> list[float] | None:
        valid = [
            memory_embeddings[mid]
            for mid in ids
            if mid in memory_embeddings and len(memory_embeddings[mid]) == dim
        ]
        if not valid:
            return None
        acc = [0.0] * dim
        for vec in valid:
            for idx, val in enumerate(vec):
                acc[idx] += float(val)
        inv = 1.0 / len(valid)
        return [v * inv for v in acc]

    pos_centroid = _mean_vec(positive_ids)
    neg_centroid = _mean_vec(negative_ids)

    updated = [alpha * float(v) for v in query_embedding]
    if pos_centroid is not None:
        for idx in range(dim):
            updated[idx] += beta * pos_centroid[idx]
    if neg_centroid is not None:
        for idx in range(dim):
            updated[idx] -= gamma * neg_centroid[idx]

    norm = math.sqrt(sum(v * v for v in updated))
    if norm <= 1e-12:
        return tuple(float(v) for v in query_embedding)
    return tuple(v / norm for v in updated)


def _compute_ppr_scores(
    memories: Sequence[Mapping[str, Any]],
    edges: Sequence[Mapping[str, Any]],
    seed_scores: Mapping[str, float],
    *,
    hop_depth: int = 2,
) -> dict[str, float]:
    adj: dict[str, list[tuple[str, float]]] = defaultdict(list)
    active_ids = {str(m["id"]) for m in memories}
    for edge in edges:
        s = str(edge.get("sourceId", ""))
        t = str(edge.get("targetId", ""))
        if s == t or s not in active_ids or t not in active_ids:
            continue
        w = max(0.05, float(edge.get("weight", 0.7)))
        adj[s].append((t, w))
        adj[t].append((s, w * 0.85))

    ppr = {str(m["id"]): float(seed_scores.get(str(m["id"]), 0.0)) for m in memories}
    for _ in range(max(1, min(3, hop_depth))):
        nxt = {
            mid: 0.15 * float(seed_scores.get(mid, 0.0))
            for mid in active_ids
        }
        for node, mass in ppr.items():
            neighbors = adj.get(node)
            if not neighbors:
                nxt[node] = nxt.get(node, 0.0) + 0.85 * mass
                continue
            total = sum(w for _, w in neighbors) + 0.35
            nxt[node] = nxt.get(node, 0.0) + 0.85 * mass * (0.35 / total)
            for nb, w in neighbors:
                nxt[nb] = nxt.get(nb, 0.0) + 0.85 * mass * (w / total)
        ppr = nxt
    return ppr


def _rank_from_scores(scores: Mapping[str, float]) -> list[str]:
    return [
        mid
        for mid, _ in sorted(scores.items(), key=lambda item: (-item[1], item[0]))
    ]


def _compute_signal_rankings(
    memories: Sequence[Mapping[str, Any]],
    edges: Sequence[Mapping[str, Any]],
    mem_embs: Mapping[str, Sequence[float]],
    query: str,
    query_vec: Sequence[float],
    *,
    decay_model: str,
    half_life_days: int,
    hop_depth: int,
    now: datetime,
) -> tuple[dict[str, list[str]], dict[str, dict[str, float]]]:
    dense_scores: dict[str, float] = {}
    recency_scores: dict[str, float] = {}
    for mem in memories:
        mid = str(mem["id"])
        vec = mem_embs.get(mid, ())
        dense_scores[mid] = (
            max(0.0, cosine_similarity(query_vec, vec))
            if (vec and query_vec)
            else 0.0
        )
        dt = _parse_timestamp(mem.get("updatedAt") or mem.get("createdAt"))
        age_days = max(0.0, (now - dt).total_seconds() / 86400.0) if dt else 0.0
        recency_scores[mid] = compute_decay_freshness(
            age_days, str(mem.get("type", "fact")), decay_model, half_life_days
        )

    bm25_scores = compute_bm25_scores(memories, query)
    max_bm25 = max(bm25_scores.values(), default=0.0)
    seed_scores = {
        mid: 0.6 * dense_scores[mid]
        + 0.4 * ((bm25_scores[mid] / max_bm25) if max_bm25 > 0 else 0.0)
        for mid in dense_scores
    }
    ppr_scores = _compute_ppr_scores(memories, edges, seed_scores, hop_depth=hop_depth)

    rankings = {
        "dense": _rank_from_scores(dense_scores),
        "bm25": _rank_from_scores(bm25_scores),
        "graph": _rank_from_scores(ppr_scores),
        "recency": _rank_from_scores(recency_scores),
    }
    raw_scores = {
        "dense": dense_scores,
        "bm25": bm25_scores,
        "graph": ppr_scores,
        "recency": recency_scores,
    }
    return rankings, raw_scores


def _evaluate_rankings(
    eval_cases: Sequence[EvalCase],
    per_case_ranked: Sequence[Sequence[str]],
) -> dict[str, Any]:
    if not eval_cases:
        return {
            "mrr": 0.0,
            "ndcgAt10": 0.0,
            "recallAt5": 0.0,
            "hardNegativeIntrusionAt3": 0.0,
            "compositeScore": 0.0,
        }

    mrr_sum = 0.0
    ndcg_sum = 0.0
    recall5_sum = 0.0
    intrusion_sum = 0.0

    for case, ordered in zip(eval_cases, per_case_ranked):
        expected = set(case.expected_ids)
        rr = 0.0
        first_rank: int | None = None
        for idx, mid in enumerate(ordered[:10], start=1):
            if mid in expected:
                rr = 1.0 / idx
                first_rank = idx
                break
        hits_5 = len(expected & set(ordered[:5]))
        rec5 = hits_5 / max(1, len(expected))
        ndcg10 = _ndcg_at_k(ordered, expected, k=10)
        # Hard-negative intrusion@3: non-expected items ranked strictly above the first expected hit within top 3
        cutoff = min(3, (first_rank - 1) if first_rank is not None else 3)
        intrusions = sum(1 for mid in ordered[:cutoff] if mid not in expected)
        intrusion_sum += intrusions / 3.0

        mrr_sum += rr
        ndcg_sum += ndcg10
        recall5_sum += rec5

    n = len(eval_cases)
    mrr = mrr_sum / n
    ndcg10 = ndcg_sum / n
    recall5 = recall5_sum / n
    intrusion_rate = intrusion_sum / n
    composite = 0.50 * mrr + 0.35 * ndcg10 + 0.15 * recall5
    return {
        "mrr": round(mrr, 4),
        "ndcgAt10": round(ndcg10, 4),
        "recallAt5": round(recall5, 4),
        "hardNegativeIntrusionAt3": round(intrusion_rate, 4),
        "compositeScore": round(composite, 4),
    }


def mine_hard_negatives(
    export_payload: dict[str, Any],
    eval_cases: Sequence[EvalCase],
    *,
    embeddings: Mapping[str, Sequence[float]] | None = None,
    query_embeddings: Mapping[str, Sequence[float]] | None = None,
    top_k: int = 5,
    min_similarity: float = 0.10,
    now: datetime | None = None,
) -> dict[str, Any]:
    """Mine high-ranking non-expected distractor memories and classify failure modes."""
    memories = _active_memories(export_payload)
    by_id = {str(m["id"]): m for m in memories}
    edges = export_payload.get("edges", [])
    ref_now = now or datetime.now(timezone.utc)
    mem_embs, q_embs = _prepare_eval_embeddings(
        memories, eval_cases, embeddings, query_embeddings
    )

    mined_items: list[dict[str, Any]] = []
    category_counts: Counter[str] = Counter()
    confusable_pairs: list[dict[str, Any]] = []
    seen_pairs: set[tuple[str, str]] = set()
    queries_with_hard_negatives = 0

    for case in eval_cases:
        q_vec = q_embs.get(case.query, ())
        ordered = _score_corpus(
            memories,
            edges,
            mem_embs,
            case.query,
            q_vec,
            semantic_weight=0.45,
            keyword_weight=0.25,
            graph_weight=0.30,
            hop_depth=2,
            decay_model="fademem",
            half_life_days=45,
            now=ref_now,
        )
        bm25_scores = compute_bm25_scores(memories, case.query)
        max_bm25 = max(bm25_scores.values(), default=0.0)
        expected = set(case.expected_ids)

        expected_timestamps = [
            _parse_timestamp(by_id[eid].get("updatedAt") or by_id[eid].get("createdAt"))
            for eid in expected
            if eid in by_id
        ]
        newest_expected_ts = max(
            (ts for ts in expected_timestamps if ts is not None),
            default=None,
        )

        case_negatives: list[dict[str, Any]] = []
        for rank, mid in enumerate(ordered[: max(1, top_k)], start=1):
            if mid in expected or mid not in by_id:
                continue
            mem = by_id[mid]
            sem_sim = (
                max(0.0, cosine_similarity(q_vec, mem_embs.get(mid, ())))
                if q_vec and mid in mem_embs
                else 0.0
            )
            bm25_norm = (bm25_scores.get(mid, 0.0) / max_bm25) if max_bm25 > 0 else 0.0
            if max(sem_sim, bm25_norm) < min_similarity and rank > 3:
                continue

            mem_tokens = set(tokenize(_memory_text(mem)))
            mem_ts = _parse_timestamp(mem.get("updatedAt") or mem.get("createdAt"))
            is_older = (
                mem_ts is not None
                and newest_expected_ts is not None
                and (newest_expected_ts - mem_ts).total_seconds() > 86400 * 7
            )
            has_conflict_cue = bool(
                mem_tokens & (NEGATION_CUES | SUPERSESSION_CUES)
            )

            # Classify why this distractor intruded into top-k
            if is_older or has_conflict_cue:
                reason = "stale_supersession_distractor"
            elif bm25_norm >= sem_sim + 0.12:
                reason = "lexical_overlap_trap"
            else:
                reason = "semantic_lookalike"

            category_counts[reason] += 1
            entry = {
                "memoryId": mid,
                "rank": rank,
                "reason": reason,
                "semanticSimilarity": round(sem_sim, 4),
                "bm25Normalized": round(bm25_norm, 4),
                "memoryType": str(mem.get("type", "fact")),
                "preview": str(mem.get("content", ""))[:110],
            }
            case_negatives.append(entry)

            # Track confusable (expected, distractor) pairs
            for eid in sorted(expected):
                if eid not in by_id:
                    continue
                pair_key = (eid, mid)
                if pair_key in seen_pairs:
                    continue
                seen_pairs.add(pair_key)
                pair_sim = (
                    cosine_similarity(mem_embs[eid], mem_embs[mid])
                    if (eid in mem_embs and mid in mem_embs)
                    else 0.0
                )
                confusable_pairs.append(
                    {
                        "expectedId": eid,
                        "distractorId": mid,
                        "query": case.query,
                        "pairSimilarity": round(pair_sim, 4),
                        "reason": reason,
                    }
                )

        if case_negatives:
            queries_with_hard_negatives += 1
            mined_items.append(
                {
                    "query": case.query,
                    "category": case.category,
                    "expectedIds": list(case.expected_ids),
                    "hardNegativeIds": [d["memoryId"] for d in case_negatives],
                    "distractors": case_negatives,
                }
            )

    confusable_pairs.sort(
        key=lambda row: (-row["pairSimilarity"], row["expectedId"], row["distractorId"])
    )
    all_ranks = [
        d["rank"] for item in mined_items for d in item["distractors"]
    ]
    total_cases = max(1, len(eval_cases))
    return {
        "evaluatedQueries": len(eval_cases),
        "queriesWithHardNegatives": queries_with_hard_negatives,
        "hardNegativeRate": round(queries_with_hard_negatives / total_cases, 4),
        "totalDistractors": len(all_ranks),
        "meanDistractorRank": round(sum(all_ranks) / len(all_ranks), 2)
        if all_ranks
        else 0.0,
        "reasonBreakdown": dict(sorted(category_counts.items())),
        "confusablePairs": confusable_pairs[:25],
        "hardNegativeEvalPack": mined_items,
    }


def _optimize_rrf_weights(
    eval_cases: Sequence[EvalCase],
    per_case_rankings: Sequence[Mapping[str, Sequence[str]]],
    *,
    rrf_k: int = 60,
) -> tuple[dict[str, float], dict[str, Any], list[list[str]]]:
    """Deterministic coordinate-ascent over RRF signal weights (dense, bm25, graph, recency)."""
    signals = ("dense", "bm25", "graph", "recency")
    best_weights = {"dense": 1.0, "bm25": 1.0, "graph": 0.75, "recency": 0.4}

    def _eval_weights(weights: Mapping[str, float]) -> tuple[dict[str, Any], list[list[str]]]:
        ranked_lists = [
            [mid for mid, _ in reciprocal_rank_fusion(ranks, k=rrf_k, weights=weights)]
            for ranks in per_case_rankings
        ]
        return _evaluate_rankings(eval_cases, ranked_lists), ranked_lists

    best_metrics, best_ranked = _eval_weights(best_weights)
    candidates = (0.0, 0.25, 0.5, 0.75, 1.0, 1.35, 1.75)

    for _ in range(2):
        improved = False
        for sig in signals:
            for val in candidates:
                if abs(val - best_weights[sig]) < 1e-9:
                    continue
                trial = dict(best_weights)
                trial[sig] = val
                if sum(trial.values()) <= 0.0:
                    continue
                metrics, ranked = _eval_weights(trial)
                if (
                    metrics["compositeScore"],
                    metrics["mrr"],
                    -metrics["hardNegativeIntrusionAt3"],
                ) > (
                    best_metrics["compositeScore"],
                    best_metrics["mrr"],
                    -best_metrics["hardNegativeIntrusionAt3"],
                ):
                    best_weights = trial
                    best_metrics = metrics
                    best_ranked = ranked
                    improved = True
        if not improved:
            break

    total_w = max(1e-9, sum(best_weights.values()))
    normalized = {k: round(v / total_w, 4) for k, v in best_weights.items()}
    return normalized, best_metrics, best_ranked


def benchmark_rerankers(
    export_payload: dict[str, Any],
    eval_cases: Sequence[EvalCase],
    *,
    embeddings: Mapping[str, Sequence[float]] | None = None,
    query_embeddings: Mapping[str, Sequence[float]] | None = None,
    rrf_k: int = 60,
    decay_model: str = "fademem",
    half_life_days: int = 45,
    hop_depth: int = 2,
    now: datetime | None = None,
) -> dict[str, Any]:
    """Compare 5 retrieval/reranking pipelines and learn optimal 4-signal RRF weights."""
    memories = _active_memories(export_payload)
    edges = export_payload.get("edges", [])
    ref_now = now or datetime.now(timezone.utc)
    mem_embs, q_embs = _prepare_eval_embeddings(
        memories, eval_cases, embeddings, query_embeddings
    )

    if not eval_cases or not memories:
        return {
            "bestStrategy": "linear_hybrid",
            "strategies": {},
            "recommendedRrfWeights": {
                "dense": 0.35,
                "bm25": 0.30,
                "graph": 0.25,
                "recency": 0.10,
            },
            "liftOverLinearHybrid": {
                "mrrDelta": 0.0,
                "ndcgDelta": 0.0,
                "compositeDelta": 0.0,
                "intrusionDelta": 0.0,
            },
            "queryRankShifts": [],
        }

    per_case_signals: list[dict[str, list[str]]] = []
    dense_runs: list[list[str]] = []
    bm25_runs: list[list[str]] = []
    linear_runs: list[list[str]] = []
    rrf_runs: list[list[str]] = []
    rocchio_runs: list[list[str]] = []

    default_rrf_weights = {
        "dense": 1.0,
        "bm25": 1.0,
        "graph": 0.75,
        "recency": 0.40,
    }

    for case in eval_cases:
        q_vec = q_embs.get(case.query, ())
        signal_ranks, _ = _compute_signal_rankings(
            memories,
            edges,
            mem_embs,
            case.query,
            q_vec,
            decay_model=decay_model,
            half_life_days=half_life_days,
            hop_depth=hop_depth,
            now=ref_now,
        )
        per_case_signals.append(signal_ranks)
        dense_runs.append(signal_ranks["dense"])
        bm25_runs.append(signal_ranks["bm25"])

        linear_order = _score_corpus(
            memories,
            edges,
            mem_embs,
            case.query,
            q_vec,
            semantic_weight=0.45,
            keyword_weight=0.25,
            graph_weight=0.30,
            hop_depth=hop_depth,
            decay_model=decay_model,
            half_life_days=half_life_days,
            now=ref_now,
        )
        linear_runs.append(linear_order)

        rrf_order = [
            mid
            for mid, _ in reciprocal_rank_fusion(
                signal_ranks, k=rrf_k, weights=default_rrf_weights
            )
        ]
        rrf_runs.append(rrf_order)

        # Stage-2: Rocchio pseudo-relevance feedback expanding query vector toward top-2 RRF hits
        expanded_q = expand_query_rocchio(
            q_vec,
            mem_embs,
            positive_ids=rrf_order[:2],
            negative_ids=rrf_order[-2:] if len(rrf_order) >= 5 else (),
            alpha=1.0,
            beta=0.40,
            gamma=0.10,
        )
        expanded_dense = {
            str(m["id"]): (
                max(0.0, cosine_similarity(expanded_q, mem_embs.get(str(m["id"]), ())))
                if (expanded_q and str(m["id"]) in mem_embs)
                else 0.0
            )
            for m in memories
        }
        stage2_ranks = {
            **signal_ranks,
            "dense_prf": _rank_from_scores(expanded_dense),
        }
        stage2_weights = {
            **default_rrf_weights,
            "dense_prf": 0.90,
        }
        rocchio_order = [
            mid
            for mid, _ in reciprocal_rank_fusion(
                stage2_ranks, k=rrf_k, weights=stage2_weights
            )
        ]
        rocchio_runs.append(rocchio_order)

    learned_weights, learned_metrics, learned_runs = _optimize_rrf_weights(
        eval_cases, per_case_signals, rrf_k=rrf_k
    )

    strategies = {
        "dense_only": _evaluate_rankings(eval_cases, dense_runs),
        "bm25_only": _evaluate_rankings(eval_cases, bm25_runs),
        "linear_hybrid": _evaluate_rankings(eval_cases, linear_runs),
        "rrf_4signal": _evaluate_rankings(eval_cases, rrf_runs),
        "rrf_plus_rocchio": _evaluate_rankings(eval_cases, rocchio_runs),
        "rrf_calibrated": learned_metrics,
    }
    runs_by_strategy = {
        "dense_only": dense_runs,
        "bm25_only": bm25_runs,
        "linear_hybrid": linear_runs,
        "rrf_4signal": rrf_runs,
        "rrf_plus_rocchio": rocchio_runs,
        "rrf_calibrated": learned_runs,
    }

    best_strategy = max(
        strategies.keys(),
        key=lambda name: (
            strategies[name]["compositeScore"],
            strategies[name]["mrr"],
            -strategies[name]["hardNegativeIntrusionAt3"],
        ),
    )

    base = strategies["linear_hybrid"]
    best = strategies[best_strategy]

    query_shifts: list[dict[str, Any]] = []
    best_runs = runs_by_strategy[best_strategy]
    for case, base_ord, best_ord in zip(eval_cases, linear_runs, best_runs):
        expected = set(case.expected_ids)
        base_rank = next(
            (i for i, mid in enumerate(base_ord, start=1) if mid in expected),
            None,
        )
        best_rank = next(
            (i for i, mid in enumerate(best_ord, start=1) if mid in expected),
            None,
        )
        rank_gain = (
            (base_rank - best_rank)
            if (base_rank is not None and best_rank is not None)
            else 0
        )
        query_shifts.append(
            {
                "query": case.query,
                "category": case.category,
                "linearHybridFirstRank": base_rank,
                "bestStrategyFirstRank": best_rank,
                "rankGain": rank_gain,
            }
        )

    return {
        "bestStrategy": best_strategy,
        "rrfK": rrf_k,
        "strategies": strategies,
        "recommendedRrfWeights": learned_weights,
        "liftOverLinearHybrid": {
            "mrrDelta": round(best["mrr"] - base["mrr"], 4),
            "ndcgDelta": round(best["ndcgAt10"] - base["ndcgAt10"], 4),
            "compositeDelta": round(
                best["compositeScore"] - base["compositeScore"], 4
            ),
            "intrusionDelta": round(
                best["hardNegativeIntrusionAt3"] - base["hardNegativeIntrusionAt3"],
                4,
            ),
        },
        "queryRankShifts": query_shifts,
    }


def format_rerank_and_hard_negatives_markdown(
    rerank_report: Mapping[str, Any],
    hard_negatives: Mapping[str, Any],
) -> str:
    """Render reranker benchmark & hard-negative mining findings as Markdown."""
    lift = rerank_report.get("liftOverLinearHybrid", {})
    weights = rerank_report.get("recommendedRrfWeights", {})
    lines = [
        "# OpenMemory Reranking & Hard-Negative Audit",
        "",
        "## Multi-Signal Reranker Benchmark",
        "",
        f"- Best strategy: **`{rerank_report.get('bestStrategy', 'linear_hybrid')}`** "
        f"(vs `linear_hybrid`: MRR `{lift.get('mrrDelta', 0.0):+.4f}`, "
        f"NDCG@10 `{lift.get('ndcgDelta', 0.0):+.4f}`, "
        f"Composite `{lift.get('compositeDelta', 0.0):+.4f}`)",
        f"- Calibrated RRF weights: `dense={weights.get('dense', 0):.2f}`, "
        f"`bm25={weights.get('bm25', 0):.2f}`, "
        f"`graph={weights.get('graph', 0):.2f}`, "
        f"`recency={weights.get('recency', 0):.2f}`",
        "",
        "| Strategy | MRR | NDCG@10 | Recall@5 | Intrusion@3 | Composite |",
        "| --- | ---: | ---: | ---: | ---: | ---: |",
    ]
    for name, metrics in rerank_report.get("strategies", {}).items():
        lines.append(
            f"| `{name}` | {metrics['mrr']:.4f} | {metrics['ndcgAt10']:.4f} | "
            f"{metrics['recallAt5']:.4f} | {metrics['hardNegativeIntrusionAt3']:.4f} | "
            f"{metrics['compositeScore']:.4f} |"
        )

    lines.extend(
        [
            "",
            "## Hard-Negative Mining",
            "",
            f"- Queries with top-k distractors: **{hard_negatives.get('queriesWithHardNegatives', 0)}"
            f" / {hard_negatives.get('evaluatedQueries', 0)}** "
            f"({hard_negatives.get('hardNegativeRate', 0.0) * 100:.1f}%)",
            f"- Total distractors mined: **{hard_negatives.get('totalDistractors', 0)}** "
            f"(mean rank **{hard_negatives.get('meanDistractorRank', 0.0):.2f}**)",
        ]
    )
    breakdown = hard_negatives.get("reasonBreakdown", {})
    if breakdown:
        summary_bits = ", ".join(f"`{k}`={v}" for k, v in breakdown.items())
        lines.append(f"- Failure modes: {summary_bits}")

    pairs = hard_negatives.get("confusablePairs", [])[:8]
    if pairs:
        lines.extend(
            [
                "",
                "| Expected | Distractor | Pair Sim | Reason |",
                "| --- | --- | ---: | --- |",
            ]
        )
        for pair in pairs:
            lines.append(
                f"| `{pair['expectedId']}` | `{pair['distractorId']}` | "
                f"{pair['pairSimilarity']:.3f} | `{pair['reason']}` |"
            )

    return "\n".join(lines) + "\n"
