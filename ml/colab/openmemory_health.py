"""Graph topology health diagnostics, retrieval signal ablation, and patch diffing.

Pure Python 3.10+ companion module to ml/colab/openmemory_ml.py.
Nothing in ml/colab/ is bundled into the Cloudflare Workers runtime.
"""

from __future__ import annotations

from collections import Counter, defaultdict
from datetime import datetime, timezone
from typing import Any, Mapping, Sequence

from openmemory_ml import (
    EvalCase,
    _active_memories,
    _parse_timestamp,
    _prepare_eval_embeddings,
    discover_latent_edges_and_communities,
    encode_memories,
    evaluate_retrieval,
)


def compute_pagerank_centrality(
    node_ids: Sequence[str],
    edges: Sequence[Mapping[str, Any]],
    *,
    damping: float = 0.85,
    max_iter: int = 40,
    tol: float = 1e-7,
) -> list[dict[str, Any]]:
    """Compute weighted undirected PageRank centrality for active memories."""
    ids = sorted(set(str(nid) for nid in node_ids))
    n = len(ids)
    if n == 0:
        return []
    id_set = set(ids)
    adj: dict[str, dict[str, float]] = defaultdict(dict)
    for edge in edges:
        s = str(edge.get("sourceId", ""))
        t = str(edge.get("targetId", ""))
        if s == t or s not in id_set or t not in id_set:
            continue
        w = max(0.05, float(edge.get("weight", 0.75)))
        adj[s][t] = max(adj[s].get(t, 0.0), w)
        adj[t][s] = max(adj[t].get(s, 0.0), w)

    out_weight = {nid: sum(adj[nid].values()) for nid in ids}
    rank = {nid: 1.0 / n for nid in ids}
    base = (1.0 - damping) / n

    for _ in range(max_iter):
        dangling_mass = sum(
            rank[nid] for nid in ids if out_weight[nid] <= 0.0
        )
        dangling_share = damping * dangling_mass / n
        nxt = {nid: base + dangling_share for nid in ids}
        for u in ids:
            total_w = out_weight[u]
            if total_w <= 0.0:
                continue
            share = damping * rank[u] / total_w
            for v, w in adj[u].items():
                nxt[v] += share * w
        delta = sum(abs(nxt[nid] - rank[nid]) for nid in ids)
        rank = nxt
        if delta < tol:
            break

    results = [
        {
            "memoryId": nid,
            "pagerank": round(rank[nid], 6),
            "degree": len(adj[nid]),
        }
        for nid in ids
    ]
    results.sort(
        key=lambda row: (-row["pagerank"], -row["degree"], row["memoryId"])
    )
    return results


def analyze_graph_health(
    export_payload: dict[str, Any],
    *,
    now: datetime | None = None,
    stale_episode_days: int = 30,
    stale_fact_days: int = 180,
) -> dict[str, Any]:
    """Audit connectivity, tagging, freshness, and PageRank hub centrality."""
    all_memories = export_payload.get("memories", [])
    active = _active_memories(export_payload)
    by_id = {str(m["id"]): m for m in active}
    active_ids = list(by_id.keys())
    raw_edges = export_payload.get("edges", [])
    ref_now = now or datetime.now(timezone.utc)

    active_edges: list[dict[str, Any]] = []
    degree: Counter[str] = Counter()
    for edge in raw_edges:
        s = str(edge.get("sourceId", ""))
        t = str(edge.get("targetId", ""))
        if s != t and s in by_id and t in by_id:
            active_edges.append(edge)
            degree[s] += 1
            degree[t] += 1

    n = len(active)
    m = len(active_edges)
    orphan_count = sum(1 for mid in active_ids if degree[mid] == 0)
    orphan_rate = (orphan_count / n) if n else 0.0
    avg_degree = (2.0 * m / n) if n else 0.0
    max_possible_edges = n * (n - 1) / 2.0
    density = (m / max_possible_edges) if max_possible_edges > 0 else 0.0

    untagged_count = sum(
        1
        for mem in active
        if not [tag for tag in (mem.get("tags") or []) if str(tag).strip()]
    )
    tag_coverage = 1.0 - (untagged_count / n) if n else 1.0

    type_dist = Counter(str(mem.get("type", "fact")) for mem in active)
    age_buckets = {"recent_0_7d": 0, "mid_8_30d": 0, "aged_31d_plus": 0, "unknown": 0}
    stale_candidates: list[dict[str, Any]] = []

    for mem in active:
        mid = str(mem["id"])
        mtype = str(mem.get("type", "fact"))
        dt = _parse_timestamp(mem.get("updatedAt") or mem.get("createdAt"))
        if dt is None:
            age_buckets["unknown"] += 1
            continue
        age_days = max(0.0, (ref_now - dt).total_seconds() / 86400.0)
        if age_days <= 7.0:
            age_buckets["recent_0_7d"] += 1
        elif age_days <= 30.0:
            age_buckets["mid_8_30d"] += 1
        else:
            age_buckets["aged_31d_plus"] += 1

        threshold = (
            stale_episode_days
            if mtype == "episode"
            else (stale_fact_days if mtype in ("fact", "insight") else 365)
        )
        if age_days > threshold:
            content = str(mem.get("content", "")).strip()
            stale_candidates.append(
                {
                    "memoryId": mid,
                    "type": mtype,
                    "ageDays": round(age_days, 1),
                    "thresholdDays": threshold,
                    "preview": content if len(content) <= 96 else f"{content[:93]}...",
                }
            )

    stale_candidates.sort(key=lambda row: (-row["ageDays"], row["memoryId"]))
    stale_rate = (len(stale_candidates) / n) if n else 0.0

    pr_rows = compute_pagerank_centrality(active_ids, active_edges)
    top_hubs: list[dict[str, Any]] = []
    for row in pr_rows[:10]:
        mem = by_id[row["memoryId"]]
        content = str(mem.get("content", "")).strip()
        top_hubs.append(
            {
                "memoryId": row["memoryId"],
                "pagerank": row["pagerank"],
                "degree": row["degree"],
                "type": str(mem.get("type", "fact")),
                "preview": content if len(content) <= 96 else f"{content[:93]}...",
            }
        )

    # Sub-scores (0..100) weighted into overall healthScore
    connectivity_score = round(
        max(0.0, min(100.0, (1.0 - orphan_rate) * 70.0 + min(1.0, avg_degree / 2.5) * 30.0))
    )
    tagging_score = round(max(0.0, min(100.0, tag_coverage * 100.0)))
    freshness_score = round(max(0.0, min(100.0, (1.0 - stale_rate) * 100.0)))
    health_score = round(
        0.45 * connectivity_score + 0.30 * tagging_score + 0.25 * freshness_score
    )

    recommendations: list[str] = []
    if n > 1 and orphan_rate >= 0.25:
        recommendations.append(
            f"{orphan_count} of {n} active memories ({round(orphan_rate * 100)}%) are unlinked orphans — run export_colab_patch() and import mutual-kNN latent edges."
        )
    if untagged_count > 0 and tag_coverage < 0.8:
        recommendations.append(
            f"{untagged_count} active memories have no tags ({round(tag_coverage * 100)}% coverage) — add tags to sharpen keyword recall and cluster labels."
        )
    if stale_candidates:
        recommendations.append(
            f"{len(stale_candidates)} aged memories exceed type staleness thresholds — review for archival or enable FadeMem decay."
        )
    if not recommendations:
        recommendations.append(
            "Graph connectivity, tagging, and freshness are all healthy."
        )

    return {
        "healthScore": health_score,
        "subScores": {
            "connectivity": connectivity_score,
            "tagging": tagging_score,
            "freshness": freshness_score,
        },
        "metrics": {
            "totalMemories": len(all_memories),
            "activeMemories": n,
            "inactiveMemories": max(0, len(all_memories) - n),
            "edgeCount": m,
            "orphanCount": orphan_count,
            "orphanRate": round(orphan_rate, 4),
            "averageDegree": round(avg_degree, 3),
            "density": round(density, 4),
            "untaggedCount": untagged_count,
            "tagCoverage": round(tag_coverage, 4),
            "staleCount": len(stale_candidates),
            "staleRate": round(stale_rate, 4),
            "typeDistribution": dict(sorted(type_dist.items())),
            "ageBuckets": age_buckets,
        },
        "topHubs": top_hubs,
        "staleCandidates": stale_candidates[:15],
        "recommendations": recommendations,
    }


def run_retrieval_ablation(
    export_payload: dict[str, Any],
    eval_cases: Sequence[EvalCase],
    *,
    embeddings: Mapping[str, Sequence[float]] | None = None,
    query_embeddings: Mapping[str, Sequence[float]] | None = None,
    suggested_edges: Sequence[Mapping[str, Any]] | None = None,
    now: datetime | None = None,
) -> dict[str, Any]:
    """Measure marginal contribution of each retrieval signal and latent-edge lift."""
    memories = _active_memories(export_payload)
    ref_now = now or datetime.now(timezone.utc)
    mem_embs, q_embs = _prepare_eval_embeddings(
        memories, eval_cases, embeddings, query_embeddings
    )

    if suggested_edges is None:
        latent = discover_latent_edges_and_communities(
            export_payload,
            dict(mem_embs) if mem_embs else encode_memories(export_payload),
            top_k=3,
            min_similarity=0.45,
        )
        resolved_suggested = latent["suggestedEdges"]
    else:
        resolved_suggested = list(suggested_edges)

    specs: list[tuple[str, str, dict[str, Any], dict[str, Any]]] = [
        (
            "full_hybrid",
            "Full hybrid (semantic + keyword + 2-hop PPR + FadeMem)",
            {
                "semantic_weight": 0.45,
                "keyword_weight": 0.25,
                "graph_weight": 0.30,
                "hop_depth": 2,
                "decay_model": "fademem",
                "half_life_days": 45,
            },
            export_payload,
        ),
        (
            "semantic_only",
            "Semantic vectors only (no keyword, no graph)",
            {
                "semantic_weight": 1.0,
                "keyword_weight": 0.0,
                "graph_weight": 0.0,
                "hop_depth": 1,
                "decay_model": "fademem",
                "half_life_days": 45,
            },
            export_payload,
        ),
        (
            "keyword_only",
            "Keyword overlap only (no semantic, no graph)",
            {
                "semantic_weight": 0.0,
                "keyword_weight": 1.0,
                "graph_weight": 0.0,
                "hop_depth": 1,
                "decay_model": "fademem",
                "half_life_days": 45,
            },
            export_payload,
        ),
        (
            "no_graph_ppr",
            "Without graph PPR propagation",
            {
                "semantic_weight": 0.64,
                "keyword_weight": 0.36,
                "graph_weight": 0.0,
                "hop_depth": 1,
                "decay_model": "fademem",
                "half_life_days": 45,
            },
            export_payload,
        ),
        (
            "no_temporal_decay",
            "Without temporal decay (timeless prior)",
            {
                "semantic_weight": 0.45,
                "keyword_weight": 0.25,
                "graph_weight": 0.30,
                "hop_depth": 2,
                "decay_model": "none",
                "half_life_days": 365,
            },
            export_payload,
        ),
        (
            "with_latent_edges",
            "Full hybrid + Colab suggested latent edges",
            {
                "semantic_weight": 0.45,
                "keyword_weight": 0.25,
                "graph_weight": 0.30,
                "hop_depth": 2,
                "decay_model": "fademem",
                "half_life_days": 45,
            },
            {
                **export_payload,
                "edges": [
                    *export_payload.get("edges", []),
                    *resolved_suggested,
                ],
            },
        ),
    ]

    variants: list[dict[str, Any]] = []
    by_name: dict[str, dict[str, Any]] = {}
    for name, description, params, payload in specs:
        res = evaluate_retrieval(
            payload,
            eval_cases,
            embeddings=mem_embs,
            query_embeddings=q_embs,
            now=ref_now,
            **params,
        )
        entry = {
            "name": name,
            "description": description,
            "mrr": res["mrr"],
            "ndcgAt10": res["ndcgAt10"],
            "recallAt5": res["recallAt5"],
            "compositeScore": res["compositeScore"],
        }
        variants.append(entry)
        by_name[name] = entry

    hybrid = by_name["full_hybrid"]
    for entry in variants:
        entry["mrrDeltaVsHybrid"] = round(entry["mrr"] - hybrid["mrr"], 4)
        entry["compositeDeltaVsHybrid"] = round(
            entry["compositeScore"] - hybrid["compositeScore"], 4
        )

    with_latent = by_name["with_latent_edges"]
    latent_lift = {
        "addedEdgeCount": len(resolved_suggested),
        "mrrDelta": round(with_latent["mrr"] - hybrid["mrr"], 4),
        "ndcgDelta": round(with_latent["ndcgAt10"] - hybrid["ndcgAt10"], 4),
        "recallAt5Delta": round(
            with_latent["recallAt5"] - hybrid["recallAt5"], 4
        ),
        "compositeDelta": round(
            with_latent["compositeScore"] - hybrid["compositeScore"], 4
        ),
    }

    # Component whose removal drops composite score the most
    ablated = [
        ("semantic", hybrid["compositeScore"] - by_name["keyword_only"]["compositeScore"]),
        ("keyword", hybrid["compositeScore"] - by_name["semantic_only"]["compositeScore"]),
        ("graph_ppr", hybrid["compositeScore"] - by_name["no_graph_ppr"]["compositeScore"]),
        ("temporal_decay", hybrid["compositeScore"] - by_name["no_temporal_decay"]["compositeScore"]),
    ]
    ablated.sort(key=lambda item: (-item[1], item[0]))

    return {
        "evalCaseCount": len(eval_cases),
        "variants": variants,
        "latentEdgeLift": latent_lift,
        "strongestSignal": ablated[0][0],
        "signalContributions": {name: round(drop, 4) for name, drop in ablated},
    }


def _edge_key(edge: Mapping[str, Any]) -> tuple[str, str, str]:
    s = str(edge.get("sourceId", ""))
    t = str(edge.get("targetId", ""))
    rel = str(edge.get("relationship", "relates_to"))
    return (min(s, t), max(s, t), rel)


def _pair_key(item: Mapping[str, Any]) -> tuple[str, str]:
    s = str(item.get("sourceId", ""))
    t = str(item.get("targetId", ""))
    return (min(s, t), max(s, t))


def diff_colab_patches(
    before_patch: Mapping[str, Any],
    after_patch: Mapping[str, Any],
) -> dict[str, Any]:
    """Compare two ColabPatchPayload v1 runs to track graph evolution & drift."""
    before_edges = {
        _edge_key(e): e
        for e in (before_patch.get("bulkEdgesPayload") or {}).get("edges") or []
    }
    after_edges = {
        _edge_key(e): e
        for e in (after_patch.get("bulkEdgesPayload") or {}).get("edges") or []
    }

    before_review = before_patch.get("reviewQueue") or {}
    after_review = after_patch.get("reviewQueue") or {}

    before_merges = {_pair_key(c) for c in before_review.get("mergeCandidates") or []}
    after_merges = {_pair_key(c) for c in after_review.get("mergeCandidates") or []}

    before_contra = {
        _pair_key(c) for c in before_review.get("contradictionCandidates") or []
    }
    after_contra = {
        _pair_key(c) for c in after_review.get("contradictionCandidates") or []
    }

    before_mod = float((before_patch.get("summary") or {}).get("modularity") or 0.0)
    after_mod = float((after_patch.get("summary") or {}).get("modularity") or 0.0)

    before_mrr = before_patch.get("bestMrr")
    after_mrr = after_patch.get("bestMrr")
    mrr_delta = (
        round(float(after_mrr) - float(before_mrr), 4)
        if isinstance(before_mrr, (int, float)) and isinstance(after_mrr, (int, float))
        else None
    )

    before_clusters = len(before_patch.get("clusterSummaries") or [])
    after_clusters = len(after_patch.get("clusterSummaries") or [])

    return {
        "addedEdges": [after_edges[k] for k in sorted(after_edges.keys() - before_edges.keys())],
        "removedEdges": [before_edges[k] for k in sorted(before_edges.keys() - after_edges.keys())],
        "retainedEdgeCount": len(before_edges.keys() & after_edges.keys()),
        "newMergeCandidates": sorted(after_merges - before_merges),
        "resolvedMergeCandidates": sorted(before_merges - after_merges),
        "newContradictions": sorted(after_contra - before_contra),
        "resolvedContradictions": sorted(before_contra - after_contra),
        "modularityDelta": round(after_mod - before_mod, 4),
        "clusterCountDelta": after_clusters - before_clusters,
        "mrrDelta": mrr_delta,
    }


def format_health_and_ablation_markdown(
    health: Mapping[str, Any],
    ablation: Mapping[str, Any] | None = None,
    patch_diff: Mapping[str, Any] | None = None,
) -> str:
    """Render Graph Health, Retrieval Ablation, and optional Patch Diff as Markdown."""
    m = health["metrics"]
    sub = health["subScores"]
    lines = [
        "## Graph Health Scorecard",
        "",
        f"- **Health Score: {health['healthScore']}/100** "
        f"(Connectivity {sub['connectivity']} · Tagging {sub['tagging']} · Freshness {sub['freshness']})",
        f"- Active memories: **{m['activeMemories']}** · Edges: **{m['edgeCount']}** · "
        f"Avg degree: **{m['averageDegree']:.2f}** · Orphans: **{m['orphanCount']}** ({m['orphanRate'] * 100:.1f}%)",
        f"- Tag coverage: **{m['tagCoverage'] * 100:.1f}%** · Stale candidates: **{m['staleCount']}**",
        "",
        "### Recommendations",
        "",
    ]
    for rec in health.get("recommendations", []):
        lines.append(f"- {rec}")

    hubs = health.get("topHubs") or []
    if hubs:
        lines.extend(
            [
                "",
                "### Top PageRank Hubs",
                "",
                "| Memory | Type | Degree | PageRank | Preview |",
                "| --- | --- | ---: | ---: | --- |",
            ]
        )
        for hub in hubs[:5]:
            lines.append(
                f"| `{hub['memoryId']}` | {hub['type']} | {hub['degree']} | {hub['pagerank']:.4f} | {hub['preview']} |"
            )

    if ablation:
        lift = ablation["latentEdgeLift"]
        lines.extend(
            [
                "",
                "## Retrieval Signal Ablation",
                "",
                f"- Strongest retrieval signal: **`{ablation['strongestSignal']}`**",
                f"- Latent-edge lift (+{lift['addedEdgeCount']} edges): "
                f"MRR `{lift['mrrDelta']:+.4f}` · NDCG@10 `{lift['ndcgDelta']:+.4f}` · Recall@5 `{lift['recallAt5Delta']:+.4f}`",
                "",
                "| Variant | MRR | NDCG@10 | Recall@5 | Composite | Δ Composite |",
                "| --- | ---: | ---: | ---: | ---: | ---: |",
            ]
        )
        for row in ablation["variants"]:
            lines.append(
                f"| `{row['name']}` | {row['mrr']:.4f} | {row['ndcgAt10']:.4f} | "
                f"{row['recallAt5']:.4f} | {row['compositeScore']:.4f} | {row['compositeDeltaVsHybrid']:+.4f} |"
            )

    if patch_diff:
        lines.extend(
            [
                "",
                "## Patch Diff vs Previous Run",
                "",
                f"- Latent edges: **+{len(patch_diff['addedEdges'])}** added, **-{len(patch_diff['removedEdges'])}** removed, **{patch_diff['retainedEdgeCount']}** retained",
                f"- Review queue: **+{len(patch_diff['newMergeCandidates'])} / -{len(patch_diff['resolvedMergeCandidates'])}** merges, "
                f"**+{len(patch_diff['newContradictions'])} / -{len(patch_diff['resolvedContradictions'])}** contradictions",
                f"- Modularity Δ: `{patch_diff['modularityDelta']:+.4f}` · Cluster count Δ: `{patch_diff['clusterCountDelta']:+d}`",
            ]
        )

    return "\n".join(lines) + "\n"
