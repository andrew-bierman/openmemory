"""Cluster silhouette calibration, embedding-space comparison, and RAG token-budget context packing.

Pure Python 3.10+ offline ML evaluation module for exported OpenMemory graphs.
Nothing in ml/colab/ is bundled into the Cloudflare Workers runtime.
"""

from __future__ import annotations

from collections import defaultdict
from datetime import datetime, timezone
import math
from typing import Any, Mapping, Sequence

from openmemory_ml import (
    EvalCase,
    _active_memories,
    _memory_text,
    _prepare_eval_embeddings,
    _score_corpus,
    cosine_similarity,
    discover_clusters_and_contradictions,
    encode_memories,
    evaluate_retrieval,
    tokenize,
)


def estimate_token_count(text: str) -> int:
    """Fast heuristic token estimator (~4 chars / word-aware) matching LLM prompt budgets."""
    clean = " ".join(str(text).split()).strip()
    if not clean:
        return 0
    word_est = int(math.ceil(len(clean.split()) * 1.32))
    char_est = int(math.ceil(len(clean) / 4.0))
    return max(1, word_est, char_est)


def compute_cluster_silhouette(
    clusters: Sequence[Sequence[str]],
    embeddings: Mapping[str, Sequence[float]],
) -> dict[str, Any]:
    """Compute exact cosine Silhouette Coefficient s(i) = (b(i)-a(i))/max(a(i),b(i)) in pure Python."""
    valid_clusters = [
        [str(mid) for mid in cluster if str(mid) in embeddings]
        for cluster in clusters
    ]
    valid_clusters = [c for c in valid_clusters if len(c) >= 1]
    if len(valid_clusters) < 2:
        return {
            "meanSilhouette": 0.0,
            "perCluster": [],
            "evaluatedNodes": sum(len(c) for c in valid_clusters),
        }

    def cosine_distance(u: str, v: str) -> float:
        return max(0.0, 1.0 - cosine_similarity(embeddings[u], embeddings[v]))

    per_cluster_scores: list[dict[str, Any]] = []
    all_scores: list[float] = []

    for c_idx, members in enumerate(valid_clusters):
        node_scores: list[float] = []
        for mid in members:
            if len(members) <= 1:
                node_scores.append(0.0)
                continue
            a_i = sum(cosine_distance(mid, other) for other in members if other != mid) / (
                len(members) - 1
            )
            b_i = min(
                sum(cosine_distance(mid, other) for other in other_cluster)
                / len(other_cluster)
                for o_idx, other_cluster in enumerate(valid_clusters)
                if o_idx != c_idx
            )
            denom = max(a_i, b_i)
            s_i = ((b_i - a_i) / denom) if denom > 1e-12 else 0.0
            node_scores.append(s_i)
            all_scores.append(s_i)

        per_cluster_scores.append(
            {
                "clusterIndex": c_idx,
                "size": len(members),
                "meanSilhouette": round(
                    sum(node_scores) / max(1, len(node_scores)), 4
                ),
            }
        )

    return {
        "meanSilhouette": round(
            sum(all_scores) / max(1, len(all_scores)), 4
        )
        if all_scores
        else 0.0,
        "perCluster": per_cluster_scores,
        "evaluatedNodes": len(all_scores),
    }


def sweep_cluster_thresholds(
    export_payload: dict[str, Any],
    *,
    embeddings: dict[str, Sequence[float]] | None = None,
    thresholds: Sequence[float] = (0.30, 0.40, 0.50, 0.60, 0.70, 0.80),
) -> dict[str, Any]:
    """Sweep cluster_threshold values to find optimal silhouette separation & coverage."""
    active = _active_memories(export_payload)
    resolved = (
        embeddings if embeddings is not None else encode_memories(export_payload)
    )
    n_active = max(1, len(active))
    rows: list[dict[str, Any]] = []

    for threshold in thresholds:
        report = discover_clusters_and_contradictions(
            export_payload,
            resolved,
            cluster_threshold=float(threshold),
            include_projection=False,
        )
        clusters = report["clusters"]
        clustered_count = sum(len(c) for c in clusters)
        coverage = clustered_count / n_active
        sil = compute_cluster_silhouette(clusters, resolved)
        # Combined calibration score rewards both separation (silhouette) and non-trivial coverage
        calibration_score = (
            max(0.0, (sil["meanSilhouette"] + 1.0) / 2.0) * (0.4 + 0.6 * coverage)
            if len(clusters) >= 2
            else 0.25 * coverage
        )
        rows.append(
            {
                "threshold": round(float(threshold), 3),
                "clusterCount": len(clusters),
                "clusteredMemories": clustered_count,
                "coverage": round(coverage, 4),
                "meanSilhouette": sil["meanSilhouette"],
                "calibrationScore": round(calibration_score, 4),
            }
        )

    ranked = sorted(
        rows,
        key=lambda r: (
            -r["calibrationScore"],
            -r["meanSilhouette"],
            -r["clusterCount"],
        ),
    )
    return {
        "recommendedThreshold": ranked[0]["threshold"] if ranked else 0.55,
        "best": ranked[0] if ranked else None,
        "sweep": rows,
    }


def _pack_greedy(
    ranked_ids: Sequence[str],
    by_id: Mapping[str, Mapping[str, Any]],
    token_budget: int,
) -> list[str]:
    selected: list[str] = []
    used = 0
    for mid in ranked_ids:
        mem = by_id.get(mid)
        if not mem:
            continue
        cost = estimate_token_count(_memory_text(mem))
        if used + cost > token_budget:
            if not selected and cost > 0:
                selected.append(mid)
                used += cost
            continue
        selected.append(mid)
        used += cost
    return selected


def _pack_mmr(
    ranked_ids: Sequence[str],
    by_id: Mapping[str, Mapping[str, Any]],
    embeddings: Mapping[str, Sequence[float]],
    token_budget: int,
    *,
    lambda_mult: float = 0.70,
    pool_size: int = 25,
) -> list[str]:
    """Maximal Marginal Relevance packing under a strict token budget."""
    pool = [mid for mid in ranked_ids[:pool_size] if mid in by_id]
    if not pool:
        return []
    # Relevance normalized monotonically by rank position in (0, 1]
    rel_score = {mid: 1.0 / (1.0 + 0.35 * idx) for idx, mid in enumerate(pool)}

    selected: list[str] = []
    remaining = list(pool)
    used = 0

    while remaining:
        best_mid: str | None = None
        best_mmr = -1e9
        for mid in remaining:
            cost = estimate_token_count(_memory_text(by_id[mid]))
            if selected and used + cost > token_budget:
                continue
            max_sim = 0.0
            vec = embeddings.get(mid)
            if selected and vec:
                for chosen in selected:
                    cvec = embeddings.get(chosen)
                    if cvec:
                        max_sim = max(max_sim, cosine_similarity(vec, cvec))
            mmr = lambda_mult * rel_score[mid] - (1.0 - lambda_mult) * max_sim
            if mmr > best_mmr:
                best_mmr = mmr
                best_mid = mid

        if best_mid is None:
            break
        selected.append(best_mid)
        used += estimate_token_count(_memory_text(by_id[best_mid]))
        remaining.remove(best_mid)

    return selected


def _pack_graph_expanded(
    ranked_ids: Sequence[str],
    by_id: Mapping[str, Mapping[str, Any]],
    edges: Sequence[Mapping[str, Any]],
    token_budget: int,
) -> list[str]:
    """Interleave top ranked anchors with highest-weight 1-hop graph neighbors."""
    adj: dict[str, list[tuple[str, float]]] = defaultdict(list)
    for edge in edges:
        s, t = str(edge.get("sourceId", "")), str(edge.get("targetId", ""))
        w = float(edge.get("weight", 0.7))
        if s != t and s in by_id and t in by_id:
            adj[s].append((t, w))
            adj[t].append((s, w))
    for mid in adj:
        adj[mid].sort(key=lambda item: (-item[1], item[0]))

    ordered: list[str] = []
    seen: set[str] = set()
    for mid in ranked_ids:
        if mid not in seen and mid in by_id:
            ordered.append(mid)
            seen.add(mid)
            for nb, _ in adj.get(mid, [])[:1]:
                if nb not in seen:
                    ordered.append(nb)
                    seen.add(nb)

    return _pack_greedy(ordered, by_id, token_budget)


def _packing_redundancy(
    selected_ids: Sequence[str],
    embeddings: Mapping[str, Sequence[float]],
) -> float:
    if len(selected_ids) < 2:
        return 0.0
    sims: list[float] = []
    for i, lid in enumerate(selected_ids):
        lvec = embeddings.get(lid)
        if not lvec:
            continue
        for rid in selected_ids[i + 1 :]:
            rvec = embeddings.get(rid)
            if rvec:
                sims.append(max(0.0, cosine_similarity(lvec, rvec)))
    return (sum(sims) / len(sims)) if sims else 0.0


def optimize_context_packing(
    export_payload: dict[str, Any],
    eval_cases: Sequence[EvalCase],
    *,
    token_budgets: Sequence[int] = (64, 128, 256, 512),
    mmr_lambda: float = 0.70,
    embeddings: Mapping[str, Sequence[float]] | None = None,
    query_embeddings: Mapping[str, Sequence[float]] | None = None,
    now: datetime | None = None,
) -> dict[str, Any]:
    """Compare Greedy, MMR-Diverse, and Graph-Expanded context packing under strict token budgets."""
    memories = _active_memories(export_payload)
    by_id = {str(m["id"]): m for m in memories}
    edges = export_payload.get("edges", [])
    ref_now = now or datetime.now(timezone.utc)
    mem_embs, q_embs = _prepare_eval_embeddings(
        memories, eval_cases, embeddings, query_embeddings
    )

    if not eval_cases or not memories:
        return {"budgets": [], "bestStrategy": "greedy"}

    rankings = {
        case.query: _score_corpus(
            memories,
            edges,
            mem_embs,
            case.query,
            q_embs.get(case.query, ()),
            semantic_weight=0.45,
            keyword_weight=0.25,
            graph_weight=0.30,
            hop_depth=2,
            decay_model="fademem",
            half_life_days=45,
            now=ref_now,
        )
        for case in eval_cases
    }

    strategy_scores: dict[str, list[float]] = defaultdict(list)
    budget_reports: list[dict[str, Any]] = []

    for budget in token_budgets:
        strategies: dict[str, dict[str, float]] = {}
        for name in ("greedy", "mmr", "graph_expanded"):
            recall_sum = 0.0
            redundancy_sum = 0.0
            tokens_sum = 0.0
            unique_tags_sum = 0.0
            count_sum = 0.0

            for case in eval_cases:
                ranked = rankings[case.query]
                if name == "greedy":
                    packed = _pack_greedy(ranked, by_id, int(budget))
                elif name == "mmr":
                    packed = _pack_mmr(
                        ranked, by_id, mem_embs, int(budget), lambda_mult=mmr_lambda
                    )
                else:
                    packed = _pack_graph_expanded(ranked, by_id, edges, int(budget))

                expected = set(case.expected_ids)
                recall = len(expected & set(packed)) / max(1, len(expected))
                redundancy = _packing_redundancy(packed, mem_embs)
                used_tokens = sum(
                    estimate_token_count(_memory_text(by_id[mid])) for mid in packed
                )
                tags = {
                    str(tag)
                    for mid in packed
                    for tag in (by_id[mid].get("tags") or [])
                }
                recall_sum += recall
                redundancy_sum += redundancy
                tokens_sum += used_tokens
                unique_tags_sum += len(tags)
                count_sum += len(packed)

            n = len(eval_cases)
            avg_recall = recall_sum / n
            avg_redundancy = redundancy_sum / n
            efficiency = avg_recall * (1.0 - 0.25 * avg_redundancy)
            strategy_scores[name].append(efficiency)
            strategies[name] = {
                "recallAtBudget": round(avg_recall, 4),
                "meanRedundancy": round(avg_redundancy, 4),
                "avgTokensUsed": round(tokens_sum / n, 1),
                "avgMemoriesPacked": round(count_sum / n, 2),
                "avgUniqueTags": round(unique_tags_sum / n, 2),
                "packingEfficiency": round(efficiency, 4),
            }

        budget_reports.append(
            {
                "tokenBudget": int(budget),
                "strategies": strategies,
            }
        )

    best_strategy = max(
        strategy_scores.items(),
        key=lambda item: (sum(item[1]) / max(1, len(item[1])), item[0]),
    )[0]

    return {
        "evalCaseCount": len(eval_cases),
        "mmrLambda": mmr_lambda,
        "bestStrategy": best_strategy,
        "budgets": budget_reports,
    }


def _top_k_neighbors(
    embeddings: Mapping[str, Sequence[float]], k: int = 3
) -> dict[str, set[str]]:
    ids = sorted(embeddings.keys())
    out: dict[str, set[str]] = {}
    for mid in ids:
        vec = embeddings[mid]
        scored = [
            (oid, cosine_similarity(vec, embeddings[oid]))
            for oid in ids
            if oid != mid
        ]
        scored.sort(key=lambda item: (-item[1], item[0]))
        out[mid] = {oid for oid, _ in scored[:k]}
    return out


def compare_embedding_spaces(
    export_payload: dict[str, Any],
    eval_cases: Sequence[EvalCase],
    *,
    space_a_name: str,
    space_a_embeddings: dict[str, Sequence[float]],
    space_b_name: str,
    space_b_embeddings: dict[str, Sequence[float]],
    space_a_queries: Mapping[str, Sequence[float]] | None = None,
    space_b_queries: Mapping[str, Sequence[float]] | None = None,
    cluster_threshold: float = 0.50,
    top_k: int = 3,
    now: datetime | None = None,
) -> dict[str, Any]:
    """Benchmark two embedding spaces on retrieval MRR/NDCG, cluster silhouette, and kNN overlap."""
    ref_now = now or datetime.now(timezone.utc)

    eval_a = evaluate_retrieval(
        export_payload,
        eval_cases,
        embeddings=space_a_embeddings,
        query_embeddings=space_a_queries,
        now=ref_now,
    )
    eval_b = evaluate_retrieval(
        export_payload,
        eval_cases,
        embeddings=space_b_embeddings,
        query_embeddings=space_b_queries,
        now=ref_now,
    )

    clusters_a = discover_clusters_and_contradictions(
        export_payload,
        space_a_embeddings,
        cluster_threshold=cluster_threshold,
        include_projection=False,
    )["clusters"]
    clusters_b = discover_clusters_and_contradictions(
        export_payload,
        space_b_embeddings,
        cluster_threshold=cluster_threshold,
        include_projection=False,
    )["clusters"]

    sil_a = compute_cluster_silhouette(clusters_a, space_a_embeddings)["meanSilhouette"]
    sil_b = compute_cluster_silhouette(clusters_b, space_b_embeddings)["meanSilhouette"]

    knn_a = _top_k_neighbors(space_a_embeddings, k=top_k)
    knn_b = _top_k_neighbors(space_b_embeddings, k=top_k)
    shared_ids = sorted(set(knn_a.keys()) & set(knn_b.keys()))
    overlaps: list[float] = []
    for mid in shared_ids:
        union = knn_a[mid] | knn_b[mid]
        overlaps.append((len(knn_a[mid] & knn_b[mid]) / len(union)) if union else 1.0)
    mean_knn_overlap = (sum(overlaps) / len(overlaps)) if overlaps else 0.0

    winner = (
        space_b_name
        if (eval_b["compositeScore"], sil_b) > (eval_a["compositeScore"], sil_a)
        else space_a_name
    )

    return {
        "winner": winner,
        "knnOverlapAtK": round(mean_knn_overlap, 4),
        "k": top_k,
        "spaces": {
            space_a_name: {
                "dimension": len(next(iter(space_a_embeddings.values()), ())),
                "mrr": eval_a["mrr"],
                "ndcgAt10": eval_a["ndcgAt10"],
                "recallAt5": eval_a["recallAt5"],
                "compositeScore": eval_a["compositeScore"],
                "clusterCount": len(clusters_a),
                "meanSilhouette": sil_a,
            },
            space_b_name: {
                "dimension": len(next(iter(space_b_embeddings.values()), ())),
                "mrr": eval_b["mrr"],
                "ndcgAt10": eval_b["ndcgAt10"],
                "recallAt5": eval_b["recallAt5"],
                "compositeScore": eval_b["compositeScore"],
                "clusterCount": len(clusters_b),
                "meanSilhouette": sil_b,
            },
        },
        "deltasBMinusA": {
            "mrr": round(eval_b["mrr"] - eval_a["mrr"], 4),
            "ndcgAt10": round(eval_b["ndcgAt10"] - eval_a["ndcgAt10"], 4),
            "compositeScore": round(
                eval_b["compositeScore"] - eval_a["compositeScore"], 4
            ),
            "meanSilhouette": round(sil_b - sil_a, 4),
        },
    }


def format_benchmark_markdown(
    silhouette_sweep: Mapping[str, Any],
    packing_report: Mapping[str, Any],
    embedding_comparison: Mapping[str, Any] | None = None,
) -> str:
    """Render cluster threshold calibration, RAG packing, and embedding comparison as Markdown."""
    lines = [
        "# OpenMemory ML Benchmark & Context Packing Report",
        "",
        "## Cluster Threshold Calibration (Cosine Silhouette)",
        "",
        f"- Recommended `cluster_threshold`: **{silhouette_sweep.get('recommendedThreshold', 0.55)}**",
        "",
        "| Threshold | Clusters | Coverage | Mean Silhouette | Calibration Score |",
        "| ---: | ---: | ---: | ---: | ---: |",
    ]
    for row in silhouette_sweep.get("sweep", []):
        lines.append(
            f"| {row['threshold']:.2f} | {row['clusterCount']} | {row['coverage'] * 100:.1f}% | "
            f"{row['meanSilhouette']:+.3f} | {row['calibrationScore']:.3f} |"
        )

    lines.extend(
        [
            "",
            "## RAG Token-Budget Context Packing",
            "",
            f"- Best overall strategy: **`{packing_report.get('bestStrategy', 'greedy')}`**",
            "",
            "| Budget (tok) | Strategy | Recall@Budget | Redundancy | Avg Tokens | Efficiency |",
            "| ---: | --- | ---: | ---: | ---: | ---: |",
        ]
    )
    for b in packing_report.get("budgets", []):
        for s_name, stats in b["strategies"].items():
            lines.append(
                f"| {b['tokenBudget']} | `{s_name}` | {stats['recallAtBudget']:.3f} | "
                f"{stats['meanRedundancy']:.3f} | {stats['avgTokensUsed']:.1f} | {stats['packingEfficiency']:.3f} |"
            )

    if embedding_comparison:
        lines.extend(
            [
                "",
                "## Embedding Space Comparison",
                "",
                f"- Winner: **`{embedding_comparison['winner']}`** · "
                f"kNN@{embedding_comparison['k']} Jaccard overlap: **{embedding_comparison['knnOverlapAtK']:.3f}**",
            ]
        )

    return "\n".join(lines) + "\n"
