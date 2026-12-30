"""Multi-hop Graph RAG path explainability, counterfactual edge ablation, and per-type decay calibration.

Pure Python 3.10+ offline ML module for exported OpenMemory graphs.
Nothing in ml/colab/ is bundled into the Cloudflare Workers runtime.

Capabilities:
1. `explain_multihop_retrieval_paths(...)` — decomposes hybrid retrieval scores into
   direct semantic, direct keyword, multi-hop graph spreading activation, and temporal
   freshness, and traces exact top-weighted cycle-free reasoning chains from seed
   memories to recalled memories.
2. `evaluate_counterfactual_edge_impact(...)` — runs leave-one-edge-out and
   leave-one-relationship-type-out causal ablations over an eval suite to identify
   load-bearing bridges, redundant edges, and harmful/distractor edges whose removal
   improves MRR/NDCG@10.
3. `calibrate_decay_half_lives_per_type(...)` — coordinate-optimizes per-memory-type
   half-lives (e.g. shorter for `episode`, longer for `fact`/`procedure`) against
   a global half-life baseline.
4. `format_graph_rag_explain_markdown(...)` — produces a concise Markdown audit
   ready for notebooks or PR reviews.
"""

from __future__ import annotations

from collections import defaultdict
from datetime import datetime, timezone
import math
from typing import Any, Mapping, Sequence

from openmemory_ml import (
    FADEMEM_DECAY_RATES,
    EvalCase,
    _active_memories,
    _memory_text,
    _parse_timestamp,
    build_tfidf_embeddings,
    compute_decay_freshness,
    cosine_similarity,
    tokenize,
)


def _prepare_embeddings(
    memories: Sequence[dict[str, Any]],
    queries: Sequence[str],
    embeddings: Mapping[str, Sequence[float]] | None = None,
    query_embeddings: Mapping[str, Sequence[float]] | None = None,
) -> tuple[dict[str, list[float]], dict[str, list[float]]]:
    if embeddings is not None and query_embeddings is not None:
        return (
            {str(k): list(v) for k, v in embeddings.items()},
            {str(k): list(v) for k, v in query_embeddings.items()},
        )
    mem_embs, q_embs = build_tfidf_embeddings(memories, list(queries))
    if embeddings is not None:
        mem_embs = {str(k): list(v) for k, v in embeddings.items()}
    if query_embeddings is not None:
        q_embs = {str(k): list(v) for k, v in query_embeddings.items()}
    return mem_embs, q_embs


def _build_weighted_adjacency(
    active_ids: set[str],
    edges: Sequence[Mapping[str, Any]],
) -> dict[str, list[tuple[str, float, str]]]:
    adj: dict[str, list[tuple[str, float, str]]] = defaultdict(list)
    for edge in edges:
        src = str(edge.get("sourceId", ""))
        dst = str(edge.get("targetId", ""))
        if not src or not dst or src == dst:
            continue
        if src not in active_ids or dst not in active_ids:
            continue
        w = max(0.05, min(1.0, float(edge.get("weight", 0.7))))
        rel = str(edge.get("relationship") or "relates_to")
        adj[src].append((dst, w, rel))
        adj[dst].append((src, w * 0.85, rel))
    for nid in adj:
        adj[nid].sort(key=lambda item: (-item[1], item[0], item[2]))
    return adj


def _score_with_components(
    memories: Sequence[dict[str, Any]],
    edges: Sequence[Mapping[str, Any]],
    mem_embs: Mapping[str, Sequence[float]],
    query: str,
    query_emb: Sequence[float],
    *,
    semantic_weight: float,
    keyword_weight: float,
    graph_weight: float,
    hop_depth: int,
    decay_model: str,
    half_life_days: int,
    half_life_by_type: Mapping[str, int] | None,
    now: datetime,
) -> tuple[list[dict[str, Any]], dict[str, list[tuple[str, float, str]]], dict[str, float]]:
    active_ids = {str(m["id"]) for m in memories}
    adj = _build_weighted_adjacency(active_ids, edges)
    q_terms = set(tokenize(query))
    total_direct_w = max(1e-6, semantic_weight + keyword_weight)

    direct_sem: dict[str, float] = {}
    direct_kw: dict[str, float] = {}
    direct_scores: dict[str, float] = {}
    for mem in memories:
        mid = str(mem["id"])
        vec = mem_embs.get(mid, ())
        sem = max(0.0, cosine_similarity(query_emb, vec)) if (vec and query_emb) else 0.0
        m_terms = set(tokenize(_memory_text(mem)))
        kw = (len(q_terms & m_terms) / len(q_terms)) if q_terms else 0.0
        direct_sem[mid] = sem
        direct_kw[mid] = kw
        direct_scores[mid] = (semantic_weight * sem + keyword_weight * kw) / total_direct_w

    ppr = dict(direct_scores)
    bounded_hops = max(1, min(3, int(hop_depth)))
    for _ in range(bounded_hops):
        nxt = {k: 0.15 * v for k, v in direct_scores.items()}
        for node, mass in ppr.items():
            neighbors = adj.get(node)
            if not neighbors:
                nxt[node] = nxt.get(node, 0.0) + 0.85 * mass
                continue
            total_w = sum(w for _, w, _ in neighbors) + 0.35
            nxt[node] = nxt.get(node, 0.0) + 0.85 * mass * (0.35 / total_w)
            for nb, w, _ in neighbors:
                nxt[nb] = nxt.get(nb, 0.0) + 0.85 * mass * (w / total_w)
        ppr = nxt

    rows: list[dict[str, Any]] = []
    for mem in memories:
        mid = str(mem["id"])
        mtype = str(mem.get("type") or "fact")
        dt = _parse_timestamp(mem.get("updatedAt") or mem.get("createdAt"))
        age_days = max(0.0, (now - dt).total_seconds() / 86400.0) if dt else 14.0
        eff_hl = int((half_life_by_type or {}).get(mtype, half_life_days))
        freshness = compute_decay_freshness(
            age_days, mtype, decay_model, eff_hl
        )
        direct_part = (1.0 - graph_weight) * direct_scores[mid]
        graph_part = graph_weight * ppr.get(mid, 0.0)
        base_score = direct_part + graph_part
        final_score = base_score * (0.7 + 0.3 * freshness)
        rows.append(
            {
                "memoryId": mid,
                "type": mtype,
                "directSemantic": round(direct_sem[mid], 4),
                "directKeyword": round(direct_kw[mid], 4),
                "directCombined": round(direct_scores[mid], 4),
                "graphSpreading": round(ppr.get(mid, 0.0), 4),
                "freshnessMultiplier": round(0.7 + 0.3 * freshness, 4),
                "finalScore": round(final_score, 6),
                "preview": str(mem.get("content", "")).strip()[:100],
            }
        )

    rows.sort(key=lambda r: (-r["finalScore"], r["memoryId"]))
    return rows, adj, direct_scores


def _trace_evidence_paths(
    target_id: str,
    seed_scores: Mapping[str, float],
    adj: Mapping[str, list[tuple[str, float, str]]],
    *,
    max_hops: int,
    max_paths: int,
) -> list[dict[str, Any]]:
    """Trace top weighted cycle-free paths from high-direct-score seeds to `target_id`."""
    seeds = sorted(
        ((nid, sc) for nid, sc in seed_scores.items() if sc > 0.02 and nid != target_id),
        key=lambda item: (-item[1], item[0]),
    )[:8]

    found: list[dict[str, Any]] = []

    def dfs(
        cur: str,
        seed_score: float,
        path_ids: list[str],
        rels: list[str],
        path_weight: float,
        depth: int,
    ) -> None:
        if cur == target_id and depth >= 1:
            score = round(seed_score * path_weight * (0.85**depth), 5)
            steps = [path_ids[0]]
            for idx, rel in enumerate(rels):
                steps.append(f"--[{rel}]--> {path_ids[idx + 1]}")
            found.append(
                {
                    "seedId": path_ids[0],
                    "pathIds": list(path_ids),
                    "relationships": list(rels),
                    "hops": depth,
                    "pathScore": score,
                    "humanTrace": " ".join(steps),
                }
            )
            return
        if depth >= max_hops:
            return
        for nb, w, rel in adj.get(cur, ()):
            if nb in path_ids:
                continue
            dfs(nb, seed_score, [*path_ids, nb], [*rels, rel], path_weight * w, depth + 1)

    for seed_id, sc in seeds:
        dfs(seed_id, sc, [seed_id], [], 1.0, 0)

    found.sort(key=lambda row: (-row["pathScore"], row["hops"], row["pathIds"]))
    return found[:max_paths]


def explain_multihop_retrieval_paths(
    export_payload: Mapping[str, Any],
    query: str,
    *,
    embeddings: Mapping[str, Sequence[float]] | None = None,
    query_embedding: Sequence[float] | None = None,
    semantic_weight: float = 0.55,
    keyword_weight: float = 0.25,
    graph_weight: float = 0.25,
    hop_depth: int = 2,
    decay_model: str = "fademem",
    half_life_days: int = 45,
    top_k: int = 5,
    max_paths_per_memory: int = 3,
    now: datetime | None = None,
) -> dict[str, Any]:
    """Explain top-K recalled memories with per-signal decomposition and multi-hop evidence chains."""
    payload = dict(export_payload)
    memories = _active_memories(payload)
    ref_now = now or datetime.now(timezone.utc)
    if not memories:
        return {"query": query, "topK": top_k, "results": []}

    q_embs_in = {query: query_embedding} if query_embedding is not None else None
    mem_embs, q_embs = _prepare_embeddings(
        memories, [query], embeddings, q_embs_in
    )
    rows, adj, direct_scores = _score_with_components(
        memories,
        payload.get("edges") or [],
        mem_embs,
        query,
        q_embs.get(query, ()),
        semantic_weight=semantic_weight,
        keyword_weight=keyword_weight,
        graph_weight=graph_weight,
        hop_depth=hop_depth,
        decay_model=decay_model,
        half_life_days=half_life_days,
        half_life_by_type=None,
        now=ref_now,
    )

    bounded_hops = max(1, min(3, int(hop_depth)))
    explained: list[dict[str, Any]] = []
    for rank, row in enumerate(rows[: max(1, int(top_k))], start=1):
        paths = _trace_evidence_paths(
            row["memoryId"],
            direct_scores,
            adj,
            max_hops=bounded_hops,
            max_paths=max_paths_per_memory,
        )
        explained.append(
            {
                "rank": rank,
                **row,
                "surfacedPrimarilyByGraph": (
                    row["directCombined"] < 0.05 and row["graphSpreading"] > 0.01
                ),
                "topEvidencePaths": paths,
            }
        )

    return {
        "query": query,
        "hopDepth": bounded_hops,
        "topK": len(explained),
        "results": explained,
    }


def _evaluate_suite_metrics(
    memories: Sequence[dict[str, Any]],
    edges: Sequence[Mapping[str, Any]],
    eval_cases: Sequence[EvalCase],
    mem_embs: Mapping[str, Sequence[float]],
    q_embs: Mapping[str, Sequence[float]],
    *,
    semantic_weight: float,
    keyword_weight: float,
    graph_weight: float,
    hop_depth: int,
    decay_model: str,
    half_life_days: int,
    half_life_by_type: Mapping[str, int] | None,
    now: datetime,
) -> dict[str, float]:
    if not eval_cases or not memories:
        return {"mrr": 0.0, "ndcgAt10": 0.0, "recallAt5": 0.0}

    mrr_sum = 0.0
    ndcg_sum = 0.0
    rec5_sum = 0.0
    for case in eval_cases:
        rows, _, _ = _score_with_components(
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
            half_life_by_type=half_life_by_type,
            now=now,
        )
        ranked_ids = [r["memoryId"] for r in rows]
        rel = set(case.expected_ids)
        if not rel:
            continue

        rr = 0.0
        for idx, mid in enumerate(ranked_ids, start=1):
            if mid in rel:
                rr = 1.0 / idx
                break
        mrr_sum += rr

        dcg = 0.0
        for idx, mid in enumerate(ranked_ids[:10], start=1):
            if mid in rel:
                dcg += 1.0 / math.log2(idx + 1)
        ideal_k = min(10, len(rel))
        idcg = sum(1.0 / math.log2(i + 1) for i in range(1, ideal_k + 1))
        ndcg_sum += (dcg / idcg) if idcg > 0 else 0.0

        hits5 = sum(1 for mid in ranked_ids[:5] if mid in rel)
        rec5_sum += hits5 / len(rel)

    count = len(eval_cases)
    return {
        "mrr": round(mrr_sum / count, 4),
        "ndcgAt10": round(ndcg_sum / count, 4),
        "recallAt5": round(rec5_sum / count, 4),
    }


def evaluate_counterfactual_edge_impact(
    export_payload: Mapping[str, Any],
    eval_cases: Sequence[EvalCase],
    *,
    embeddings: Mapping[str, Sequence[float]] | None = None,
    query_embeddings: Mapping[str, Sequence[float]] | None = None,
    semantic_weight: float = 0.55,
    keyword_weight: float = 0.25,
    graph_weight: float = 0.30,
    hop_depth: int = 2,
    decay_model: str = "fademem",
    half_life_days: int = 45,
    max_edges_to_test: int = 60,
    now: datetime | None = None,
) -> dict[str, Any]:
    """Leave-one-edge-out and leave-one-relationship-out causal retrieval ablation."""
    payload = dict(export_payload)
    memories = _active_memories(payload)
    active_ids = {str(m["id"]) for m in memories}
    ref_now = now or datetime.now(timezone.utc)

    valid_edges = [
        dict(e)
        for e in (payload.get("edges") or [])
        if str(e.get("sourceId", "")) in active_ids
        and str(e.get("targetId", "")) in active_ids
        and str(e.get("sourceId", "")) != str(e.get("targetId", ""))
    ]
    mem_embs, q_embs = _prepare_embeddings(
        memories, [c.query for c in eval_cases], embeddings, query_embeddings
    )

    baseline = _evaluate_suite_metrics(
        memories,
        valid_edges,
        eval_cases,
        mem_embs,
        q_embs,
        semantic_weight=semantic_weight,
        keyword_weight=keyword_weight,
        graph_weight=graph_weight,
        hop_depth=hop_depth,
        decay_model=decay_model,
        half_life_days=half_life_days,
        half_life_by_type=None,
        now=ref_now,
    )

    # Sort deterministically by weight desc then endpoints so capped runs test strongest edges first
    ordered_edges = sorted(
        valid_edges,
        key=lambda e: (
            -float(e.get("weight", 0.7)),
            str(e.get("sourceId", "")),
            str(e.get("targetId", "")),
            str(e.get("relationship", "")),
        ),
    )
    tested_edges = ordered_edges[: max(0, int(max_edges_to_test))]

    edge_impacts: list[dict[str, Any]] = []
    for idx, edge in enumerate(tested_edges):
        without = ordered_edges[:idx] + ordered_edges[idx + 1 :]
        metrics = _evaluate_suite_metrics(
            memories,
            without,
            eval_cases,
            mem_embs,
            q_embs,
            semantic_weight=semantic_weight,
            keyword_weight=keyword_weight,
            graph_weight=graph_weight,
            hop_depth=hop_depth,
            decay_model=decay_model,
            half_life_days=half_life_days,
            half_life_by_type=None,
            now=ref_now,
        )
        mrr_delta = round(metrics["mrr"] - baseline["mrr"], 4)
        ndcg_delta = round(metrics["ndcgAt10"] - baseline["ndcgAt10"], 4)
        if mrr_delta < -1e-6 or (abs(mrr_delta) <= 1e-6 and ndcg_delta < -1e-6):
            verdict = "load_bearing"
        elif mrr_delta > 1e-6 or (abs(mrr_delta) <= 1e-6 and ndcg_delta > 1e-6):
            verdict = "harmful"
        else:
            verdict = "neutral"

        edge_impacts.append(
            {
                "sourceId": str(edge["sourceId"]),
                "targetId": str(edge["targetId"]),
                "relationship": str(edge.get("relationship") or "relates_to"),
                "weight": round(float(edge.get("weight", 0.7)), 3),
                "mrrWithoutEdge": metrics["mrr"],
                "mrrDeltaOnRemoval": mrr_delta,
                "ndcgDeltaOnRemoval": ndcg_delta,
                "verdict": verdict,
            }
        )

    load_bearing = sorted(
        (r for r in edge_impacts if r["verdict"] == "load_bearing"),
        key=lambda r: (r["mrrDeltaOnRemoval"], r["ndcgDeltaOnRemoval"], r["sourceId"]),
    )
    harmful = sorted(
        (r for r in edge_impacts if r["verdict"] == "harmful"),
        key=lambda r: (-r["mrrDeltaOnRemoval"], -r["ndcgDeltaOnRemoval"], r["sourceId"]),
    )

    rel_types = sorted(
        {str(e.get("relationship") or "relates_to") for e in ordered_edges}
    )
    relationship_impacts: list[dict[str, Any]] = []
    for rel in rel_types:
        kept = [
            e
            for e in ordered_edges
            if str(e.get("relationship") or "relates_to") != rel
        ]
        metrics = _evaluate_suite_metrics(
            memories,
            kept,
            eval_cases,
            mem_embs,
            q_embs,
            semantic_weight=semantic_weight,
            keyword_weight=keyword_weight,
            graph_weight=graph_weight,
            hop_depth=hop_depth,
            decay_model=decay_model,
            half_life_days=half_life_days,
            half_life_by_type=None,
            now=ref_now,
        )
        relationship_impacts.append(
            {
                "relationship": rel,
                "edgeCount": len(ordered_edges) - len(kept),
                "mrrWithoutRelationship": metrics["mrr"],
                "mrrDeltaOnRemoval": round(metrics["mrr"] - baseline["mrr"], 4),
                "ndcgDeltaOnRemoval": round(
                    metrics["ndcgAt10"] - baseline["ndcgAt10"], 4
                ),
            }
        )

    relationship_impacts.sort(
        key=lambda r: (r["mrrDeltaOnRemoval"], r["relationship"])
    )

    return {
        "evalCaseCount": len(eval_cases),
        "testedEdgeCount": len(tested_edges),
        "baselineMrr": baseline["mrr"],
        "baselineNdcgAt10": baseline["ndcgAt10"],
        "baselineRecallAt5": baseline["recallAt5"],
        "edgeImpacts": edge_impacts,
        "loadBearingEdges": load_bearing,
        "harmfulEdges": harmful,
        "relationshipImpacts": relationship_impacts,
        "pruningSummary": {
            "loadBearingCount": len(load_bearing),
            "harmfulCount": len(harmful),
            "neutralCount": len(edge_impacts) - len(load_bearing) - len(harmful),
        },
    }


def calibrate_decay_half_lives_per_type(
    export_payload: Mapping[str, Any],
    eval_cases: Sequence[EvalCase],
    *,
    embeddings: Mapping[str, Sequence[float]] | None = None,
    query_embeddings: Mapping[str, Sequence[float]] | None = None,
    semantic_weight: float = 0.55,
    keyword_weight: float = 0.25,
    graph_weight: float = 0.20,
    hop_depth: int = 2,
    decay_model: str = "fademem",
    global_half_life_days: int = 45,
    candidate_half_lives: Sequence[int] = (7, 14, 30, 45, 90, 180),
    now: datetime | None = None,
) -> dict[str, Any]:
    """Coordinate-optimize per-memory-type half-lives against a global half-life baseline."""
    payload = dict(export_payload)
    memories = _active_memories(payload)
    edges = payload.get("edges") or []
    ref_now = now or datetime.now(timezone.utc)
    mem_embs, q_embs = _prepare_embeddings(
        memories, [c.query for c in eval_cases], embeddings, query_embeddings
    )

    present_types = sorted(
        {str(m.get("type") or "fact") for m in memories}
    )
    baseline = _evaluate_suite_metrics(
        memories,
        edges,
        eval_cases,
        mem_embs,
        q_embs,
        semantic_weight=semantic_weight,
        keyword_weight=keyword_weight,
        graph_weight=graph_weight,
        hop_depth=hop_depth,
        decay_model=decay_model,
        half_life_days=global_half_life_days,
        half_life_by_type=None,
        now=ref_now,
    )

    best_by_type: dict[str, int] = {
        mtype: int(global_half_life_days) for mtype in present_types
    }
    best_metrics = dict(baseline)
    sweep_candidates = sorted({max(1, int(hl)) for hl in candidate_half_lives})

    # Two coordinate-ascent passes over present memory types
    for _ in range(2):
        improved = False
        for mtype in present_types:
            best_hl = best_by_type[mtype]
            for cand_hl in sweep_candidates:
                trial_map = {**best_by_type, mtype: cand_hl}
                metrics = _evaluate_suite_metrics(
                    memories,
                    edges,
                    eval_cases,
                    mem_embs,
                    q_embs,
                    semantic_weight=semantic_weight,
                    keyword_weight=keyword_weight,
                    graph_weight=graph_weight,
                    hop_depth=hop_depth,
                    decay_model=decay_model,
                    half_life_days=global_half_life_days,
                    half_life_by_type=trial_map,
                    now=ref_now,
                )
                if (
                    metrics["mrr"] > best_metrics["mrr"] + 1e-6
                    or (
                        abs(metrics["mrr"] - best_metrics["mrr"]) <= 1e-6
                        and metrics["ndcgAt10"] > best_metrics["ndcgAt10"] + 1e-6
                    )
                ):
                    best_metrics = metrics
                    best_hl = cand_hl
                    improved = True
            best_by_type[mtype] = best_hl
        if not improved:
            break

    return {
        "decayModel": decay_model,
        "globalHalfLifeDays": int(global_half_life_days),
        "baselineMrr": baseline["mrr"],
        "baselineNdcgAt10": baseline["ndcgAt10"],
        "calibratedHalfLifeByType": best_by_type,
        "calibratedMrr": best_metrics["mrr"],
        "calibratedNdcgAt10": best_metrics["ndcgAt10"],
        "mrrDelta": round(best_metrics["mrr"] - baseline["mrr"], 4),
        "ndcgDelta": round(best_metrics["ndcgAt10"] - baseline["ndcgAt10"], 4),
        "supportedTypes": sorted(FADEMEM_DECAY_RATES.keys()),
    }


def format_graph_rag_explain_markdown(
    path_explanation: Mapping[str, Any],
    counterfactual: Mapping[str, Any],
    per_type_decay: Mapping[str, Any],
) -> str:
    """Format multi-hop path traces, counterfactual edge impacts, and decay calibration as Markdown."""
    lines: list[str] = [
        "# OpenMemory Graph RAG Explainability & Counterfactual Audit",
        "",
        f"## 1. Multi-Hop Retrieval Trace (`{path_explanation.get('query', '')}`)",
        "",
        "| Rank | Memory | Final | Sem | Kw | Graph | Top Evidence Chain |",
        "|---:|---|---:|---:|---:|---:|---|",
    ]
    for row in path_explanation.get("results") or []:
        paths = row.get("topEvidencePaths") or []
        chain = paths[0]["humanTrace"] if paths else "(direct match)"
        lines.append(
            f"| {row['rank']} | `{row['memoryId']}` | {row['finalScore']:.4f} | "
            f"{row['directSemantic']:.3f} | {row['directKeyword']:.3f} | "
            f"{row['graphSpreading']:.3f} | `{chain}` |"
        )

    summary = counterfactual.get("pruningSummary") or {}
    lines.extend(
        [
            "",
            "## 2. Counterfactual Leave-One-Edge-Out Impact",
            "",
            f"- Baseline MRR: **{counterfactual.get('baselineMrr', 0.0):.4f}**, "
            f"NDCG@10: **{counterfactual.get('baselineNdcgAt10', 0.0):.4f}**",
            f"- Load-bearing edges: **{summary.get('loadBearingCount', 0)}**, "
            f"Harmful/distractor edges: **{summary.get('harmfulCount', 0)}**, "
            f"Neutral edges: **{summary.get('neutralCount', 0)}**",
        ]
    )
    harmful = counterfactual.get("harmfulEdges") or []
    if harmful:
        lines.append("")
        lines.append("### Recommended Edge Pruning Candidates (Removal Improves MRR)")
        for edge in harmful[:10]:
            lines.append(
                f"- `{edge['sourceId']}` --[{edge['relationship']}]--> `{edge['targetId']}`: "
                f"MRR `{edge['mrrDeltaOnRemoval']:+.4f}`, NDCG@10 `{edge['ndcgDeltaOnRemoval']:+.4f}`"
            )

    lines.extend(
        [
            "",
            "## 3. Per-Type Half-Life Calibration",
            "",
            f"- Global `{per_type_decay.get('decayModel', 'fademem')}` "
            f"({per_type_decay.get('globalHalfLifeDays', 45)}d): "
            f"MRR **{per_type_decay.get('baselineMrr', 0.0):.4f}** -> "
            f"Calibrated MRR **{per_type_decay.get('calibratedMrr', 0.0):.4f}** "
            f"(`{per_type_decay.get('mrrDelta', 0.0):+.4f}`)",
            "",
            "| Memory Type | Optimal Half-Life (days) |",
            "|---|---:|",
        ]
    )
    for mtype, hl in sorted(
        (per_type_decay.get("calibratedHalfLifeByType") or {}).items()
    ):
        lines.append(f"| `{mtype}` | {hl} |")

    return "\n".join(lines) + "\n"
