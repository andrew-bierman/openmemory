"""Optional offline ML toolkit for exported OpenMemory graphs.

Works with pure Python 3.10+ for deterministic local tests and leverages
numpy / umap-learn / sentence-transformers when available in Google Colab.
"""

from __future__ import annotations

from collections import defaultdict, deque
from dataclasses import dataclass
from datetime import datetime, timezone
import math
import re
from typing import Any, Iterable, Sequence

NEGATION_CUES = frozenset(
    {
        "not",
        "never",
        "no",
        "avoid",
        "stop",
        "stopped",
        "deprecated",
        "replaced",
        "instead",
        "unlike",
        "disabled",
        "off",
        "false",
    }
)

FADEMEM_DECAY_RATES = {
    "profile": 0.15,
    "procedure": 0.18,
    "decision": 0.20,
    "preference": 0.20,
    "fact": 0.38,
    "insight": 0.42,
    "episode": 0.75,
}

TOKEN_RE = re.compile(r"[a-z0-9]+")


def tokenize(text: str) -> list[str]:
    return TOKEN_RE.findall(text.lower())


def cosine_similarity(a: Sequence[float], b: Sequence[float]) -> float:
    if len(a) != len(b) or not a:
        return 0.0
    dot = sum(x * y for x, y in zip(a, b))
    na = math.sqrt(sum(x * x for x in a))
    nb = math.sqrt(sum(y * y for y in b))
    if na <= 0.0 or nb <= 0.0:
        return 0.0
    return max(-1.0, min(1.0, dot / (na * nb)))


def build_bag_of_words_embeddings(
    memories: Sequence[dict[str, Any]],
) -> dict[str, list[float]]:
    """Deterministic fallback embeddings when exported vectors are absent."""
    vocab: dict[str, int] = {}
    tokenized: list[tuple[str, list[str]]] = []
    for mem in memories:
        tokens = tokenize(f"{mem.get('content', '')} {' '.join(mem.get('tags', []))}")
        tokenized.append((str(mem["id"]), tokens))
        for tok in tokens:
            if tok not in vocab:
                vocab[tok] = len(vocab)

    dim = max(1, len(vocab))
    vectors: dict[str, list[float]] = {}
    for mem_id, tokens in tokenized:
        vec = [0.0] * dim
        for tok in tokens:
            vec[vocab[tok]] += 1.0
        norm = math.sqrt(sum(v * v for v in vec))
        if norm > 0.0:
            vec = [v / norm for v in vec]
        vectors[mem_id] = vec
    return vectors


def _active_memories(export_payload: dict[str, Any]) -> list[dict[str, Any]]:
    return [
        m
        for m in export_payload.get("memories", [])
        if m.get("status", "active") == "active" and m.get("isLatest", True)
    ]


def _has_polarity_conflict(a_text: str, b_text: str) -> bool:
    a_cues = set(tokenize(a_text)) & NEGATION_CUES
    b_cues = set(tokenize(b_text)) & NEGATION_CUES
    return bool(a_cues) != bool(b_cues)


def discover_clusters_and_contradictions(
    export_payload: dict[str, Any],
    embeddings: dict[str, Sequence[float]] | None = None,
    *,
    cluster_threshold: float = 0.72,
    duplicate_threshold: float = 0.88,
    contradiction_threshold: float = 0.65,
) -> dict[str, Any]:
    """Cluster active memories and surface duplicate + contradiction candidates."""
    memories = _active_memories(export_payload)
    if embeddings is None:
        embeddings = build_bag_of_words_embeddings(memories)

    adj: dict[str, list[str]] = defaultdict(list)
    merge_candidates: list[dict[str, Any]] = []
    contradiction_candidates: list[dict[str, Any]] = []

    for i, left in enumerate(memories):
        lid = str(left["id"])
        lvec = embeddings.get(lid)
        if not lvec:
            continue
        for right in memories[i + 1 :]:
            rid = str(right["id"])
            rvec = embeddings.get(rid)
            if not rvec:
                continue
            sim = cosine_similarity(lvec, rvec)
            if sim >= cluster_threshold:
                adj[lid].append(rid)
                adj[rid].append(lid)
            if sim >= duplicate_threshold and not _has_polarity_conflict(
                left.get("content", ""), right.get("content", "")
            ):
                merge_candidates.append(
                    {
                        "sourceId": lid,
                        "targetId": rid,
                        "similarity": round(sim, 4),
                        "kind": "merge_duplicate",
                    }
                )
            elif sim >= contradiction_threshold and _has_polarity_conflict(
                left.get("content", ""), right.get("content", "")
            ):
                contradiction_candidates.append(
                    {
                        "sourceId": lid,
                        "targetId": rid,
                        "similarity": round(sim, 4),
                        "kind": "contradiction_flag",
                    }
                )

    visited: set[str] = set()
    clusters: list[list[str]] = []
    for mem in memories:
        mid = str(mem["id"])
        if mid in visited:
            continue
        comp: list[str] = []
        queue = deque([mid])
        visited.add(mid)
        while queue:
            cur = queue.popleft()
            comp.append(cur)
            for nxt in adj[cur]:
                if nxt not in visited:
                    visited.add(nxt)
                    queue.append(nxt)
        if len(comp) > 1:
            clusters.append(sorted(comp))

    return {
        "clusters": clusters,
        "mergeCandidates": sorted(
            merge_candidates, key=lambda x: x["similarity"], reverse=True
        ),
        "contradictionCandidates": sorted(
            contradiction_candidates, key=lambda x: x["similarity"], reverse=True
        ),
    }


def discover_latent_edges_and_communities(
    export_payload: dict[str, Any],
    embeddings: dict[str, Sequence[float]] | None = None,
    *,
    top_k: int = 3,
    min_similarity: float = 0.72,
) -> dict[str, Any]:
    """Predict missing mutual-kNN edges and summarize graph communities."""
    memories = _active_memories(export_payload)
    if embeddings is None:
        embeddings = build_bag_of_words_embeddings(memories)

    existing_pairs: set[tuple[str, str]] = set()
    graph_adj: dict[str, set[str]] = defaultdict(set)
    for edge in export_payload.get("edges", []):
        s = str(edge["sourceId"])
        t = str(edge["targetId"])
        existing_pairs.add((s, t))
        existing_pairs.add((t, s))
        graph_adj[s].add(t)
        graph_adj[t].add(s)

    top_neighbors: dict[str, list[tuple[str, float]]] = {}
    for mem in memories:
        mid = str(mem["id"])
        vec = embeddings.get(mid)
        if not vec:
            continue
        scored: list[tuple[str, float]] = []
        for other in memories:
            oid = str(other["id"])
            if oid == mid:
                continue
            ovec = embeddings.get(oid)
            if not ovec:
                continue
            sim = cosine_similarity(vec, ovec)
            if sim >= min_similarity:
                scored.append((oid, sim))
        scored.sort(key=lambda item: item[1], reverse=True)
        top_neighbors[mid] = scored[:top_k]

    suggested_edges: list[dict[str, Any]] = []
    seen_suggestions: set[tuple[str, str]] = set()
    for mid, neighbors in top_neighbors.items():
        for oid, sim in neighbors:
            pair = (min(mid, oid), max(mid, oid))
            if pair in seen_suggestions or (mid, oid) in existing_pairs:
                continue
            reciprocal = any(n_id == mid for n_id, _ in top_neighbors.get(oid, []))
            if reciprocal:
                seen_suggestions.add(pair)
                suggested_edges.append(
                    {
                        "sourceId": pair[0],
                        "targetId": pair[1],
                        "relationship": "relates_to",
                        "weight": round(min(0.95, max(0.5, sim)), 4),
                    }
                )
                graph_adj[pair[0]].add(pair[1])
                graph_adj[pair[1]].add(pair[0])

    visited: set[str] = set()
    communities: list[list[str]] = []
    for mem in memories:
        mid = str(mem["id"])
        if mid in visited:
            continue
        comp: list[str] = []
        queue = deque([mid])
        visited.add(mid)
        while queue:
            cur = queue.popleft()
            comp.append(cur)
            for nxt in graph_adj[cur]:
                if nxt not in visited:
                    visited.add(nxt)
                    queue.append(nxt)
        communities.append(sorted(comp))

    communities.sort(key=len, reverse=True)
    return {
        "suggestedEdges": sorted(
            suggested_edges, key=lambda e: e["weight"], reverse=True
        ),
        "communities": communities,
    }


@dataclass(frozen=True)
class EvalCase:
    query: str
    expected_ids: tuple[str, ...]


def _score_corpus(
    memories: Sequence[dict[str, Any]],
    edges: Sequence[dict[str, Any]],
    embeddings: dict[str, Sequence[float]],
    query: str,
    query_embedding: Sequence[float],
    *,
    semantic_weight: float,
    keyword_weight: float,
    graph_weight: float,
    hop_depth: int,
    decay_model: str,
    half_life_days: int,
    now: datetime,
) -> list[str]:
    q_terms = set(tokenize(query))
    direct_scores: dict[str, float] = {}
    for mem in memories:
        mid = str(mem["id"])
        vec = embeddings.get(mid, ())
        sem = max(0.0, cosine_similarity(query_embedding, vec)) if vec else 0.0
        m_terms = set(tokenize(f"{mem.get('content', '')} {' '.join(mem.get('tags', []))}"))
        kw = (len(q_terms & m_terms) / len(q_terms)) if q_terms else 0.0
        total_w = max(1e-6, semantic_weight + keyword_weight)
        direct_scores[mid] = (semantic_weight * sem + keyword_weight * kw) / total_w

    # Propagate bounded PPR-like mass across hop_depth iterations
    adj: dict[str, list[tuple[str, float]]] = defaultdict(list)
    for edge in edges:
        w = float(edge.get("weight", 0.7))
        s, t = str(edge["sourceId"]), str(edge["targetId"])
        adj[s].append((t, w))
        adj[t].append((s, w * 0.85))

    ppr = dict(direct_scores)
    for _ in range(max(1, min(3, hop_depth))):
        nxt = {k: 0.15 * v for k, v in direct_scores.items()}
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

    ranked: list[tuple[str, float]] = []
    for mem in memories:
        mid = str(mem["id"])
        base = direct_scores.get(mid, 0.0) + graph_weight * ppr.get(mid, 0.0)
        if decay_model == "none":
            freshness = 1.0
        else:
            ts_raw = mem.get("updatedAt") or mem.get("createdAt")
            age_days = 0.0
            if isinstance(ts_raw, str):
                try:
                    dt = datetime.fromisoformat(ts_raw.replace("Z", "+00:00"))
                    age_days = max(0.0, (now - dt).total_seconds() / 86400.0)
                except ValueError:
                    age_days = 0.0
            scaled_age = age_days * (45.0 / max(7, half_life_days))
            rate = 0.5 if decay_model == "act_r" else FADEMEM_DECAY_RATES.get(str(mem.get("type", "fact")), 0.38)
            freshness = (1.0 + scaled_age) ** (-rate)
        prior = 0.78 + 0.22 * freshness
        ranked.append((mid, base * prior))

    ranked.sort(key=lambda item: item[1], reverse=True)
    return [mid for mid, _ in ranked]


def auto_tune_memory_lab_config(
    export_payload: dict[str, Any],
    eval_cases: Sequence[EvalCase],
    *,
    embeddings: dict[str, Sequence[float]] | None = None,
    query_embeddings: dict[str, Sequence[float]] | None = None,
    now: datetime | None = None,
) -> dict[str, Any]:
    """Grid-search MemoryLabConfig retrieval/decay knobs for highest MRR."""
    memories = _active_memories(export_payload)
    edges = export_payload.get("edges", [])
    if embeddings is None:
        embeddings = build_bag_of_words_embeddings(memories)
    if query_embeddings is None:
        q_vecs = build_bag_of_words_embeddings(
            [{"id": c.query, "content": c.query, "tags": []} for c in eval_cases]
        )
        query_embeddings = {c.query: q_vecs[c.query] for c in eval_cases}

    ref_now = now or datetime.now(timezone.utc)
    candidates = [
        (0.45, 0.25, 0.30, 2, "fademem", 45),
        (0.60, 0.20, 0.20, 1, "fademem", 45),
        (0.25, 0.55, 0.20, 1, "act_r", 90),
        (0.35, 0.20, 0.45, 3, "fademem", 120),
        (0.45, 0.25, 0.30, 2, "none", 365),
    ]

    best_mrr = -1.0
    best_params = candidates[0]
    for params in candidates:
        sem_w, kw_w, g_w, hops, decay, half_life = params
        mrr_sum = 0.0
        for case in eval_cases:
            ordered = _score_corpus(
                memories,
                edges,
                embeddings,
                case.query,
                query_embeddings.get(case.query, ()),
                semantic_weight=sem_w,
                keyword_weight=kw_w,
                graph_weight=g_w,
                hop_depth=hops,
                decay_model=decay,
                half_life_days=half_life,
                now=ref_now,
            )
            rr = 0.0
            expected = set(case.expected_ids)
            for idx, mid in enumerate(ordered[:10], start=1):
                if mid in expected:
                    rr = 1.0 / idx
                    break
            mrr_sum += rr
        mrr = mrr_sum / max(1, len(eval_cases))
        if mrr > best_mrr:
            best_mrr = mrr
            best_params = params

    sem_w, kw_w, g_w, hops, decay, half_life = best_params
    return {
        "bestMrr": round(best_mrr, 4),
        "config": {
            "version": 1,
            "preset": "custom",
            "evolution": {
                "timeTravelEnabled": True,
                "showSuperseded": True,
                "decayModel": decay,
                "decayHalfLifeDays": half_life,
            },
            "retrieval": {
                "semanticWeight": sem_w,
                "keywordWeight": kw_w,
                "graphWeight": g_w,
                "hopDepth": hops,
                "resultLimit": 8,
                "aiRerank": True,
            },
        },
    }


def export_colab_patch(
    export_payload: dict[str, Any],
    *,
    embeddings: dict[str, Sequence[float]] | None = None,
    eval_cases: Sequence[EvalCase] = (),
    max_edges: int = 100,
) -> dict[str, Any]:
    """Build a ready-to-apply OpenMemory bulk-edges payload + review queue."""
    clusters = discover_clusters_and_contradictions(export_payload, embeddings)
    latent = discover_latent_edges_and_communities(export_payload, embeddings)
    edges = [
        {
            "sourceId": edge["sourceId"],
            "targetId": edge["targetId"],
            "relationship": edge["relationship"],
            "weight": edge["weight"],
            "metadata": {"origin": "colab_ml_latent"},
        }
        for edge in latent["suggestedEdges"][: max(1, min(100, max_edges))]
    ]
    tuned = (
        auto_tune_memory_lab_config(export_payload, eval_cases, embeddings=embeddings)
        if eval_cases
        else None
    )
    return {
        "version": 1,
        "bulkEdgesPayload": {"edges": edges},
        "reviewQueue": {
            "mergeCandidates": clusters["mergeCandidates"],
            "contradictionCandidates": clusters["contradictionCandidates"],
        },
        "communities": latent["communities"],
        **({"tunedConfig": tuned["config"], "bestMrr": tuned["bestMrr"]} if tuned else {}),
    }
