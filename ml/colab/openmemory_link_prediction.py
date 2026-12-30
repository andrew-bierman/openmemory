"""Link prediction benchmarking, Tarjan graph resilience analysis, and memory distillation planning.

Pure Python 3.10+ offline ML/graph module for exported OpenMemory graphs.
Nothing in ml/colab/ is bundled into the Cloudflare Workers runtime.
"""

from __future__ import annotations

from collections import defaultdict, deque
import math
import random
from typing import Any, Mapping, Sequence

from openmemory_benchmark import estimate_token_count
from openmemory_ml import (
    _active_memories,
    _memory_text,
    _parse_timestamp,
    cosine_similarity,
    encode_memories,
)


def _build_simple_adjacency(
    node_ids: Sequence[str],
    edges: Sequence[Mapping[str, Any]],
) -> tuple[dict[str, set[str]], list[tuple[str, str]]]:
    id_set = set(node_ids)
    adj: dict[str, set[str]] = {nid: set() for nid in node_ids}
    unique_edges: set[tuple[str, str]] = set()
    for edge in edges:
        s = str(edge.get("sourceId", ""))
        t = str(edge.get("targetId", ""))
        if s == t or s not in id_set or t not in id_set:
            continue
        pair = (s, t) if s < t else (t, s)
        if pair not in unique_edges:
            unique_edges.add(pair)
            adj[s].add(t)
            adj[t].add(s)
    return adj, sorted(unique_edges)


def _count_components(
    node_ids: Sequence[str],
    adj: Mapping[str, set[str]],
    *,
    excluded: str | None = None,
) -> int:
    visited: set[str] = set()
    components = 0
    for nid in node_ids:
        if nid == excluded or nid in visited:
            continue
        components += 1
        queue: deque[str] = deque([nid])
        visited.add(nid)
        while queue:
            cur = queue.popleft()
            for nxt in adj.get(cur, ()):
                if nxt == excluded or nxt in visited:
                    continue
                visited.add(nxt)
                queue.append(nxt)
    return components


def analyze_graph_resilience(
    export_payload: dict[str, Any],
    *,
    embeddings: Mapping[str, Sequence[float]] | None = None,
    max_backup_suggestions: int = 10,
    min_backup_similarity: float = 0.08,
) -> dict[str, Any]:
    """Run O(V+E) Tarjan's algorithm to find articulation points, bridge edges, and backup semantic links."""
    active = _active_memories(export_payload)
    by_id = {str(m["id"]): m for m in active}
    node_ids = sorted(by_id.keys())
    if not node_ids:
        return {
            "activeMemories": 0,
            "uniqueEdges": 0,
            "componentCount": 0,
            "articulationPoints": [],
            "bridgeEdges": [],
            "resilienceScore": 100.0,
            "backupEdgeSuggestions": [],
        }

    adj, unique_edges = _build_simple_adjacency(
        node_ids, export_payload.get("edges", [])
    )
    resolved_embs = (
        embeddings if embeddings is not None else encode_memories(export_payload)
    )

    disc: dict[str, int] = {}
    low: dict[str, int] = {}
    parent: dict[str, str | None] = {}
    articulation_set: set[str] = set()
    bridge_pairs: list[tuple[str, str]] = []
    timer = 0

    # Iterative Tarjan DFS to remain recursion-safe on deep linear memory chains.
    for root in node_ids:
        if root in disc:
            continue
        parent[root] = None
        stack: list[tuple[str, list[str], int, int]] = [
            (root, sorted(adj[root]), 0, 0)
        ]
        disc[root] = low[root] = timer
        timer += 1

        while stack:
            u, neighbors, idx, child_count = stack[-1]
            if idx < len(neighbors):
                v = neighbors[idx]
                stack[-1] = (u, neighbors, idx + 1, child_count)
                if v not in disc:
                    parent[v] = u
                    stack[-1] = (u, neighbors, idx + 1, child_count + 1)
                    disc[v] = low[v] = timer
                    timer += 1
                    stack.append((v, sorted(adj[v]), 0, 0))
                elif v != parent.get(u):
                    if disc[v] < low[u]:
                        low[u] = disc[v]
            else:
                stack.pop()
                p = parent.get(u)
                if p is None:
                    if child_count > 1:
                        articulation_set.add(u)
                else:
                    if low[u] < low[p]:
                        low[p] = low[u]
                    if parent.get(p) is not None and low[u] >= disc[p]:
                        articulation_set.add(p)
                    if low[u] > disc[p]:
                        bridge_pairs.append((p, u) if p < u else (u, p))

    base_components = _count_components(node_ids, adj)
    articulation_points: list[dict[str, Any]] = []
    for ap_id in sorted(articulation_set):
        after_components = _count_components(node_ids, adj, excluded=ap_id)
        extra_islands = max(0, after_components - base_components)
        mem = by_id[ap_id]
        articulation_points.append(
            {
                "memoryId": ap_id,
                "degree": len(adj[ap_id]),
                "extraIslandsOnRemoval": extra_islands,
                "memoryType": str(mem.get("type", "fact")),
                "preview": str(mem.get("content", ""))[:96],
            }
        )
    articulation_points.sort(
        key=lambda row: (
            -row["extraIslandsOnRemoval"],
            -row["degree"],
            row["memoryId"],
        )
    )

    bridge_pairs = sorted(set(bridge_pairs))
    bridges = [
        {
            "sourceId": u,
            "targetId": v,
            "semanticSimilarity": round(
                max(
                    0.0,
                    cosine_similarity(
                        resolved_embs.get(u, ()), resolved_embs.get(v, ())
                    ),
                ),
                4,
            ),
        }
        for u, v in bridge_pairs
    ]

    # Suggest semantic backup edges across bridge cuts to eliminate single points of failure.
    existing_pairs = set(unique_edges)
    backup_suggestions: list[dict[str, Any]] = []
    seen_backups: set[tuple[str, str]] = set()
    for u, v in bridge_pairs:
        # Temporarily find reachable sides if edge (u, v) is removed
        left_side: set[str] = {u}
        q: deque[str] = deque([u])
        while q:
            cur = q.popleft()
            for nxt in adj[cur]:
                if (cur == u and nxt == v) or (cur == v and nxt == u):
                    continue
                if nxt not in left_side:
                    left_side.add(nxt)
                    q.append(nxt)
        right_side: set[str] = {v}
        q2: deque[str] = deque([v])
        while q2:
            cur = q2.popleft()
            for nxt in adj[cur]:
                if (cur == u and nxt == v) or (cur == v and nxt == u):
                    continue
                if nxt not in right_side:
                    right_side.add(nxt)
                    q2.append(nxt)

        best_candidate: tuple[float, str, str] | None = None
        for a in sorted(left_side):
            vec_a = resolved_embs.get(a, ())
            if not vec_a:
                continue
            for b in sorted(right_side):
                pair = (a, b) if a < b else (b, a)
                if pair in existing_pairs or pair in seen_backups:
                    continue
                vec_b = resolved_embs.get(b, ())
                if not vec_b:
                    continue
                sim = max(0.0, cosine_similarity(vec_a, vec_b))
                if best_candidate is None or sim > best_candidate[0]:
                    best_candidate = (sim, pair[0], pair[1])
        if best_candidate is not None and best_candidate[0] >= min_backup_similarity:
            sim, cand_a, cand_b = best_candidate
            seen_backups.add((cand_a, cand_b))
            backup_suggestions.append(
                {
                    "sourceId": cand_a,
                    "targetId": cand_b,
                    "relationship": "relates_to",
                    "weight": round(min(0.95, max(0.5, sim)), 3),
                    "semanticSimilarity": round(sim, 4),
                    "protectsBridge": [u, v],
                }
            )

    backup_suggestions.sort(
        key=lambda row: (-row["semanticSimilarity"], row["sourceId"], row["targetId"])
    )

    # Resilience score (0-100): penalizes high fraction of bridge edges & articulation points.
    edge_count = max(1, len(unique_edges))
    bridge_ratio = len(bridge_pairs) / edge_count if unique_edges else 0.0
    ap_ratio = len(articulation_points) / max(1, len(node_ids))
    resilience_score = max(
        0.0, min(100.0, 100.0 * (1.0 - 0.55 * bridge_ratio - 0.45 * ap_ratio))
    )

    return {
        "activeMemories": len(node_ids),
        "uniqueEdges": len(unique_edges),
        "componentCount": base_components,
        "articulationPoints": articulation_points,
        "bridgeEdges": bridges,
        "resilienceScore": round(resilience_score, 1),
        "backupEdgeSuggestions": backup_suggestions[:max_backup_suggestions],
    }


def _roc_and_ap(scored_labels: Sequence[tuple[float, bool]]) -> tuple[float, float]:
    pos_total = sum(1 for _, is_pos in scored_labels if is_pos)
    neg_total = len(scored_labels) - pos_total
    if pos_total == 0 or neg_total == 0:
        return 0.0, 0.0
    ordered = sorted(scored_labels, key=lambda item: (-item[0], not item[1]))
    tp = fp = 0
    prev_tpr = prev_fpr = prev_rec = 0.0
    roc = ap = 0.0
    for _, is_pos in ordered:
        if is_pos:
            tp += 1
        else:
            fp += 1
        tpr = tp / pos_total
        fpr = fp / neg_total
        prec = tp / (tp + fp)
        roc += (fpr - prev_fpr) * (tpr + prev_tpr) * 0.5
        if is_pos:
            ap += (tpr - prev_rec) * prec
            prev_rec = tpr
        prev_tpr, prev_fpr = tpr, fpr
    return round(roc, 4), round(ap, 4)


def evaluate_link_prediction(
    export_payload: dict[str, Any],
    *,
    embeddings: Mapping[str, Sequence[float]] | None = None,
    holdout_fraction: float = 0.25,
    seed: int = 42,
) -> dict[str, Any]:
    """Hold out existing edges and benchmark 5 topological + semantic link predictors."""
    active = _active_memories(export_payload)
    by_id = {str(m["id"]): m for m in active}
    node_ids = sorted(by_id.keys())
    _, unique_edges = _build_simple_adjacency(
        node_ids, export_payload.get("edges", [])
    )
    if len(unique_edges) < 2 or len(node_ids) < 3:
        return {
            "evaluated": False,
            "reason": "Need at least 3 active memories and 2 unique edges for holdout link prediction.",
            "holdoutEdges": 0,
            "negativeSamples": 0,
            "bestPredictor": "semantic_cosine",
            "predictors": {},
        }

    resolved_embs = (
        embeddings if embeddings is not None else encode_memories(export_payload)
    )
    tags_by_id = {
        nid: {str(t).strip().lower() for t in (by_id[nid].get("tags") or []) if str(t).strip()}
        for nid in node_ids
    }

    rng = random.Random(seed)
    shuffled_edges = list(unique_edges)
    rng.shuffle(shuffled_edges)
    n_holdout = max(1, min(len(unique_edges) - 1, int(round(len(unique_edges) * holdout_fraction))))
    holdout_pos = sorted(shuffled_edges[:n_holdout])
    train_edges = shuffled_edges[n_holdout:]

    train_adj: dict[str, set[str]] = {nid: set() for nid in node_ids}
    for u, v in train_edges:
        train_adj[u].add(v)
        train_adj[v].add(u)

    all_edge_set = set(unique_edges)
    non_edges: list[tuple[str, str]] = []
    for i, u in enumerate(node_ids):
        for v in node_ids[i + 1 :]:
            if (u, v) not in all_edge_set:
                non_edges.append((u, v))

    max_neg = min(len(non_edges), max(n_holdout * 4, 20))
    rng.shuffle(non_edges)
    neg_samples = sorted(non_edges[:max_neg])
    eval_pairs = [(u, v, True) for u, v in holdout_pos] + [
        (u, v, False) for u, v in neg_samples
    ]

    predictor_names = (
        "common_neighbors",
        "jaccard_topology",
        "adamic_adar",
        "semantic_cosine",
        "hybrid_adamic_semantic",
    )
    raw_scores: dict[str, list[tuple[float, bool]]] = {
        name: [] for name in predictor_names
    }

    for u, v, is_pos in eval_pairs:
        nu = train_adj[u]
        nv = train_adj[v]
        common = nu & nv
        union = nu | nv

        cn = float(len(common))
        jac = (len(common) / len(union)) if union else 0.0
        aa = sum(1.0 / math.log(1.0 + max(1, len(train_adj[w]))) for w in common)
        sem = max(
            0.0,
            cosine_similarity(
                resolved_embs.get(u, ()), resolved_embs.get(v, ())
            ),
        )
        tu = tags_by_id[u]
        tv = tags_by_id[v]
        tag_union = tu | tv
        tag_jac = (len(tu & tv) / len(tag_union)) if tag_union else 0.0
        # Bounded hybrid score blending normalized Adamic-Adar, cosine similarity, and tag affinity
        aa_norm = aa / (1.0 + aa)
        hybrid = 0.40 * aa_norm + 0.45 * sem + 0.15 * tag_jac

        raw_scores["common_neighbors"].append((cn, is_pos))
        raw_scores["jaccard_topology"].append((jac, is_pos))
        raw_scores["adamic_adar"].append((aa, is_pos))
        raw_scores["semantic_cosine"].append((sem, is_pos))
        raw_scores["hybrid_adamic_semantic"].append((hybrid, is_pos))

    predictors: dict[str, dict[str, float]] = {}
    for name in predictor_names:
        scored = raw_scores[name]
        roc, ap = _roc_and_ap(scored)
        top_k = sorted(scored, key=lambda item: (-item[0], not item[1]))[: min(10, len(scored))]
        hits_at_10 = sum(1 for _, is_pos in top_k if is_pos) / max(1, n_holdout)
        predictors[name] = {
            "rocAuc": roc,
            "averagePrecision": ap,
            "hitsAt10": round(hits_at_10, 4),
        }

    best_predictor = max(
        predictor_names,
        key=lambda n: (
            predictors[n]["averagePrecision"],
            predictors[n]["rocAuc"],
            predictors[n]["hitsAt10"],
        ),
    )

    return {
        "evaluated": True,
        "trainEdges": len(train_edges),
        "holdoutEdges": n_holdout,
        "negativeSamples": len(neg_samples),
        "bestPredictor": best_predictor,
        "predictors": predictors,
    }


def plan_memory_distillation(
    export_payload: dict[str, Any],
    *,
    embeddings: Mapping[str, Sequence[float]] | None = None,
    similarity_threshold: float = 0.72,
) -> dict[str, Any]:
    """Identify redundant semantic neighborhoods and estimate token-budget distillation savings."""
    active = _active_memories(export_payload)
    by_id = {str(m["id"]): m for m in active}
    node_ids = sorted(by_id.keys())
    if not node_ids:
        return {
            "activeMemories": 0,
            "totalTokens": 0,
            "projectedTokensAfterDistillation": 0,
            "tokensSaved": 0,
            "compressionRatio": 1.0,
            "estimatedCoverageRetained": 1.0,
            "consolidationGroups": [],
        }

    resolved_embs = (
        embeddings if embeddings is not None else encode_memories(export_payload)
    )
    tokens_by_id = {
        nid: estimate_token_count(_memory_text(by_id[nid])) for nid in node_ids
    }
    total_tokens = sum(tokens_by_id.values())

    # Build high-similarity redundancy graph among active memories of the same type
    sim_adj: dict[str, set[str]] = {nid: set() for nid in node_ids}
    pair_sims: dict[tuple[str, str], float] = {}
    for i, u in enumerate(node_ids):
        vec_u = resolved_embs.get(u, ())
        type_u = str(by_id[u].get("type", "fact"))
        for v in node_ids[i + 1 :]:
            if str(by_id[v].get("type", "fact")) != type_u:
                continue
            vec_v = resolved_embs.get(v, ())
            sim = max(0.0, cosine_similarity(vec_u, vec_v)) if (vec_u and vec_v) else 0.0
            if sim >= similarity_threshold:
                sim_adj[u].add(v)
                sim_adj[v].add(u)
                pair_sims[(u, v)] = sim

    visited: set[str] = set()
    groups: list[dict[str, Any]] = []
    tokens_saved = 0
    coverage_scores: list[float] = []

    for nid in node_ids:
        if nid in visited:
            continue
        comp: list[str] = []
        q: deque[str] = deque([nid])
        visited.add(nid)
        while q:
            cur = q.popleft()
            comp.append(cur)
            for nxt in sorted(sim_adj[cur]):
                if nxt not in visited:
                    visited.add(nxt)
                    q.append(nxt)
        if len(comp) < 2:
            coverage_scores.append(1.0)
            continue

        # Pick canonical representative: newest timestamp, breaking ties by highest token richness
        def _rep_key(mid: str) -> tuple[float, int, str]:
            dt = _parse_timestamp(
                by_id[mid].get("updatedAt") or by_id[mid].get("createdAt")
            )
            ts = dt.timestamp() if dt else 0.0
            return (ts, tokens_by_id[mid], mid)

        canonical_id = max(comp, key=_rep_key)
        redundant_ids = sorted(mid for mid in comp if mid != canonical_id)
        group_tokens = sum(tokens_by_id[mid] for mid in comp)
        # Synthesized canonical memory keeps canonical tokens + ~20% delta from merged details
        distilled_tokens = min(
            group_tokens,
            int(
                math.ceil(
                    tokens_by_id[canonical_id]
                    + 0.20 * sum(tokens_by_id[mid] for mid in redundant_ids)
                )
            ),
        )
        saved = max(0, group_tokens - distilled_tokens)
        tokens_saved += saved

        member_coverages = [
            max(
                0.0,
                cosine_similarity(
                    resolved_embs.get(canonical_id, ()),
                    resolved_embs.get(mid, ()),
                ),
            )
            for mid in comp
        ]
        mean_cov = sum(member_coverages) / max(1, len(member_coverages))
        coverage_scores.extend(member_coverages)

        groups.append(
            {
                "canonicalId": canonical_id,
                "redundantIds": redundant_ids,
                "memberCount": len(comp),
                "memoryType": str(by_id[canonical_id].get("type", "fact")),
                "originalTokens": group_tokens,
                "distilledTokens": distilled_tokens,
                "tokensSaved": saved,
                "meanSemanticCoverage": round(mean_cov, 4),
            }
        )

    groups.sort(key=lambda g: (-g["tokensSaved"], -g["memberCount"], g["canonicalId"]))
    projected_tokens = max(1, total_tokens - tokens_saved) if total_tokens > 0 else 0
    compression_ratio = (
        (total_tokens / projected_tokens) if projected_tokens > 0 else 1.0
    )
    est_coverage = (
        sum(coverage_scores) / len(coverage_scores) if coverage_scores else 1.0
    )

    return {
        "activeMemories": len(node_ids),
        "totalTokens": total_tokens,
        "projectedTokensAfterDistillation": projected_tokens,
        "tokensSaved": tokens_saved,
        "compressionRatio": round(compression_ratio, 3),
        "estimatedCoverageRetained": round(est_coverage, 4),
        "consolidationGroups": groups,
    }


def format_link_prediction_and_resilience_markdown(
    link_pred: Mapping[str, Any],
    resilience: Mapping[str, Any],
    distillation: Mapping[str, Any],
) -> str:
    """Render link prediction benchmark, Tarjan resilience audit, and distillation plan as Markdown."""
    lines = [
        "# OpenMemory Link Prediction, Resilience & Distillation Report",
        "",
        "## Holdout Link Prediction Benchmark",
        "",
    ]
    if link_pred.get("evaluated"):
        lines.extend(
            [
                f"- Best predictor: **`{link_pred['bestPredictor']}`** "
                f"(train={link_pred['trainEdges']} edges, holdout={link_pred['holdoutEdges']}, "
                f"negatives={link_pred['negativeSamples']})",
                "",
                "| Predictor | ROC-AUC | Avg Precision | Hits@10 |",
                "| --- | ---: | ---: | ---: |",
            ]
        )
        for name, stats in link_pred.get("predictors", {}).items():
            lines.append(
                f"| `{name}` | {stats['rocAuc']:.4f} | {stats['averagePrecision']:.4f} | {stats['hitsAt10']:.4f} |"
            )
    else:
        lines.append(f"- Skipped: {link_pred.get('reason', 'insufficient edges')}")

    lines.extend(
        [
            "",
            "## Graph Resilience (Tarjan Articulation Points & Bridges)",
            "",
            f"- Resilience score: **{resilience.get('resilienceScore', 100.0)} / 100** · "
            f"Components: **{resilience.get('componentCount', 0)}** · "
            f"Articulation points: **{len(resilience.get('articulationPoints', []))}** · "
            f"Bridge edges: **{len(resilience.get('bridgeEdges', []))}**",
        ]
    )
    aps = resilience.get("articulationPoints", [])[:6]
    if aps:
        lines.extend(
            [
                "",
                "| Cut Vertex (`memoryId`) | Degree | Extra Islands on Removal | Type |",
                "| --- | ---: | ---: | --- |",
            ]
        )
        for ap in aps:
            lines.append(
                f"| `{ap['memoryId']}` | {ap['degree']} | +{ap['extraIslandsOnRemoval']} | `{ap['memoryType']}` |"
            )

    lines.extend(
        [
            "",
            "## Memory Distillation & Token Compression Plan",
            "",
            f"- Active tokens: **{distillation.get('totalTokens', 0)}** -> "
            f"**{distillation.get('projectedTokensAfterDistillation', 0)}** "
            f"(saves **{distillation.get('tokensSaved', 0)}** tokens, "
            f"ratio **{distillation.get('compressionRatio', 1.0):.2f}x**, "
            f"est. semantic coverage **{distillation.get('estimatedCoverageRetained', 1.0) * 100:.1f}%**)",
        ]
    )
    return "\n".join(lines) + "\n"
