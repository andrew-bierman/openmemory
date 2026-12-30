"""Retrieval query difficulty stratification, failure taxonomy, vocabulary-gap recommender, and Oracle complementarity.

Pure Python 3.10+ offline ML diagnostic module for exported OpenMemory graphs.
Nothing in ml/colab/ is imported by or bundled into the Cloudflare Workers runtime.

Capabilities:
1. `stratify_query_difficulty(...)` — classifies evaluation queries into
   `easy`, `medium`, `hard`, and `zero_hit` strata with per-stratum MRR,
   Recall@K, query length, and lexical overlap breakdowns.
2. `diagnose_query_failures(...)` — performs counterfactual & structural
   attribution on every imperfect query across 6 root causes:
   - `vocabulary_mismatch`
   - `recency_decay_suppression`
   - `graph_isolation`
   - `hub_crowding`
   - `near_duplicate_crowding`
   - `type_or_tag_shadowing`
3. `recommend_memory_enrichments(...)` — converts failing queries into concrete
   IDF-ranked missing tag recommendations and semantic bridge edge suggestions
   compatible with OpenMemory v1 `bulkEdgesPayload`.
4. `compute_strategy_complementarity(...)` — compares 4 retrieval strategies
   (`semantic_only`, `keyword_only`, `graph_boosted`, `recency_hybrid`) to
   quantify Oracle Ensemble Upper-Bound MRR, unique wins, and pairwise
   failure-overlap Jaccard.
5. `build_query_diagnostics_report(...)` & `format_query_diagnostics_markdown(...)`
   — combines all diagnostics into JSON + executive Markdown scorecards.
"""

from __future__ import annotations

from collections import Counter, defaultdict, deque
from datetime import datetime, timezone
import math
from typing import Any, Mapping, Sequence

from openmemory_ml import (
    STOPWORDS,
    EvalCase,
    _active_memories,
    _memory_text,
    _parse_timestamp,
    _prepare_eval_embeddings,
    _score_corpus,
    cosine_similarity,
    tokenize,
)

FAILURE_CAUSE_PRIORITY: tuple[str, ...] = (
    "recency_decay_suppression",
    "hub_crowding",
    "near_duplicate_crowding",
    "graph_isolation",
    "vocabulary_mismatch",
    "type_or_tag_shadowing",
)

STRATA_ORDER: tuple[str, ...] = ("easy", "medium", "hard", "zero_hit")


def _content_tokens(text: str) -> set[str]:
    tokens = set(tokenize(text))
    filtered = tokens - STOPWORDS
    return filtered if filtered else tokens


def _build_undirected_adj(
    active_ids: set[str],
    edges: Sequence[Mapping[str, Any]],
) -> dict[str, set[str]]:
    adj: dict[str, set[str]] = {nid: set() for nid in active_ids}
    for edge in edges:
        src = str(edge.get("sourceId", ""))
        dst = str(edge.get("targetId", ""))
        if not src or not dst or src == dst:
            continue
        if src in active_ids and dst in active_ids:
            adj[src].add(dst)
            adj[dst].add(src)
    return adj


def _shortest_path_distance(
    adj: Mapping[str, set[str]],
    start: str,
    target: str,
    *,
    max_depth: int = 4,
) -> int | None:
    if start == target:
        return 0
    if start not in adj or target not in adj:
        return None
    visited = {start}
    queue: deque[tuple[str, int]] = deque([(start, 0)])
    while queue:
        node, dist = queue.popleft()
        if dist >= max_depth:
            continue
        for nb in adj.get(node, ()):
            if nb == target:
                return dist + 1
            if nb not in visited:
                visited.add(nb)
                queue.append((nb, dist + 1))
    return None


def _rank_of_expected(
    ranked_ids: Sequence[str],
    expected: set[str],
) -> tuple[int | None, str | None]:
    for idx, mid in enumerate(ranked_ids, start=1):
        if mid in expected:
            return idx, mid
    return None, None


def _classify_difficulty(
    first_hit_rank: int | None,
    recall_at_k: float,
    hits_in_top_k: int,
    top_k: int,
) -> str:
    if first_hit_rank is not None and first_hit_rank <= 2 and recall_at_k >= 1.0:
        return "easy"
    if hits_in_top_k > 0:
        return "medium"
    near_miss_cutoff = max(top_k * 2, 10)
    if first_hit_rank is not None and first_hit_rank <= near_miss_cutoff:
        return "hard"
    return "zero_hit"


def stratify_query_difficulty(
    export_payload: dict[str, Any],
    eval_cases: Sequence[EvalCase],
    *,
    top_k: int = 5,
    semantic_weight: float = 0.45,
    keyword_weight: float = 0.25,
    graph_weight: float = 0.30,
    hop_depth: int = 2,
    decay_model: str = "fademem",
    half_life_days: int = 45,
    embeddings: Mapping[str, Sequence[float]] | None = None,
    query_embeddings: Mapping[str, Sequence[float]] | None = None,
    now: datetime | None = None,
) -> dict[str, Any]:
    """Stratify evaluation queries into easy, medium, hard, and zero_hit buckets."""
    memories = _active_memories(export_payload)
    edges = export_payload.get("edges", [])
    ref_now = now or datetime.now(timezone.utc)
    mem_by_id = {str(m["id"]): m for m in memories}
    mem_embs, q_embs = _prepare_eval_embeddings(
        memories, eval_cases, embeddings, query_embeddings
    )

    k = max(1, int(top_k))
    per_query: list[dict[str, Any]] = []
    buckets: dict[str, list[dict[str, Any]]] = {s: [] for s in STRATA_ORDER}

    for case in eval_cases:
        expected = {str(eid) for eid in case.expected_ids}
        ordered = _score_corpus(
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
        first_rank, matched_id = _rank_of_expected(ordered, expected)
        rr = (1.0 / first_rank) if first_rank is not None else 0.0
        top_ids = ordered[:k]
        hits_in_k = sum(1 for mid in top_ids if mid in expected)
        recall_k = (hits_in_k / len(expected)) if expected else 0.0

        q_toks = _content_tokens(case.query)
        best_overlap = 0.0
        for eid in expected:
            mem = mem_by_id.get(eid)
            if mem is None:
                continue
            m_toks = _content_tokens(_memory_text(mem))
            overlap = (len(q_toks & m_toks) / len(q_toks)) if q_toks else 0.0
            best_overlap = max(best_overlap, overlap)

        stratum = _classify_difficulty(first_rank, recall_k, hits_in_k, k)
        entry = {
            "query": case.query,
            "category": case.category,
            "stratum": stratum,
            "firstHitRank": first_rank,
            "matchedId": matched_id,
            "reciprocalRank": round(rr, 4),
            "recallAtK": round(recall_k, 4),
            "hitsInTopK": hits_in_k,
            "queryTokenCount": len(q_toks),
            "bestLexicalOverlap": round(best_overlap, 4),
            "topRetrievedIds": top_ids,
            "expectedIds": list(case.expected_ids),
        }
        per_query.append(entry)
        buckets[stratum].append(entry)

    total = len(per_query)
    strata_summary: dict[str, dict[str, Any]] = {}
    for stratum in STRATA_ORDER:
        items = buckets[stratum]
        count = len(items)
        strata_summary[stratum] = {
            "count": count,
            "share": round(count / total, 4) if total else 0.0,
            "meanMrr": round(sum(i["reciprocalRank"] for i in items) / count, 4)
            if count
            else 0.0,
            "meanRecallAtK": round(sum(i["recallAtK"] for i in items) / count, 4)
            if count
            else 0.0,
            "avgQueryTokens": round(
                sum(i["queryTokenCount"] for i in items) / count, 2
            )
            if count
            else 0.0,
            "avgLexicalOverlap": round(
                sum(i["bestLexicalOverlap"] for i in items) / count, 4
            )
            if count
            else 0.0,
        }

    return {
        "topK": k,
        "totalQueries": total,
        "overallMrr": round(
            sum(i["reciprocalRank"] for i in per_query) / total, 4
        )
        if total
        else 0.0,
        "overallRecallAtK": round(
            sum(i["recallAtK"] for i in per_query) / total, 4
        )
        if total
        else 0.0,
        "strata": strata_summary,
        "perQuery": per_query,
    }


def diagnose_query_failures(
    export_payload: dict[str, Any],
    eval_cases: Sequence[EvalCase],
    *,
    top_k: int = 5,
    semantic_weight: float = 0.45,
    keyword_weight: float = 0.25,
    graph_weight: float = 0.30,
    hop_depth: int = 2,
    decay_model: str = "fademem",
    half_life_days: int = 45,
    duplicate_sim_threshold: float = 0.82,
    hub_degree_multiplier: float = 1.6,
    embeddings: Mapping[str, Sequence[float]] | None = None,
    query_embeddings: Mapping[str, Sequence[float]] | None = None,
    now: datetime | None = None,
) -> dict[str, Any]:
    """Attribute imperfect/failing queries to concrete structural & scoring root causes."""
    memories = _active_memories(export_payload)
    edges = export_payload.get("edges", [])
    ref_now = now or datetime.now(timezone.utc)
    mem_by_id = {str(m["id"]): m for m in memories}
    active_ids = set(mem_by_id.keys())
    adj = _build_undirected_adj(active_ids, edges)
    degrees = {nid: len(nbs) for nid, nbs in adj.items()}
    mean_degree = (sum(degrees.values()) / len(degrees)) if degrees else 0.0
    hub_threshold = max(3.0, mean_degree * hub_degree_multiplier)

    mem_embs, q_embs = _prepare_eval_embeddings(
        memories, eval_cases, embeddings, query_embeddings
    )
    k = max(1, int(top_k))

    cause_counts: Counter[str] = Counter()
    primary_cause_counts: Counter[str] = Counter()
    failures: list[dict[str, Any]] = []

    for case in eval_cases:
        expected = {str(eid) for eid in case.expected_ids}
        q_vec = q_embs.get(case.query, ())

        ordered_full = _score_corpus(
            memories,
            edges,
            mem_embs,
            case.query,
            q_vec,
            semantic_weight=semantic_weight,
            keyword_weight=keyword_weight,
            graph_weight=graph_weight,
            hop_depth=hop_depth,
            decay_model=decay_model,
            half_life_days=half_life_days,
            now=ref_now,
        )
        first_rank, best_expected_id = _rank_of_expected(ordered_full, expected)
        top_ids = ordered_full[:k]
        hits_in_k = sum(1 for mid in top_ids if mid in expected)
        recall_k = (hits_in_k / len(expected)) if expected else 0.0

        # Perfect query: rank 1 AND full recall inside top-K
        if first_rank == 1 and recall_k >= 1.0:
            continue

        # Choose the primary missed or demoted expected memory to inspect
        missed_expected = [eid for eid in case.expected_ids if str(eid) not in set(top_ids)]
        target_id = (
            str(missed_expected[0])
            if missed_expected
            else (best_expected_id or (str(case.expected_ids[0]) if case.expected_ids else ""))
        )
        target_mem = mem_by_id.get(target_id)
        distractor_ids = [mid for mid in top_ids if mid not in expected]
        if first_rank is not None and first_rank > 1:
            outranking_distractors = [
                mid for mid in ordered_full[: first_rank - 1] if mid not in expected
            ]
        else:
            outranking_distractors = list(distractor_ids)

        causes: list[str] = []
        evidence: dict[str, Any] = {
            "inspectedTargetId": target_id,
            "targetExists": target_mem is not None,
        }

        if target_mem is not None:
            # 1. Vocabulary mismatch check
            q_toks = _content_tokens(case.query)
            m_toks = _content_tokens(_memory_text(target_mem))
            overlap = (len(q_toks & m_toks) / len(q_toks)) if q_toks else 0.0
            evidence["lexicalOverlap"] = round(overlap, 4)
            if q_toks and overlap < 0.25:
                causes.append("vocabulary_mismatch")

            # 2. Recency decay suppression counterfactual
            if decay_model != "none":
                ordered_no_decay = _score_corpus(
                    memories,
                    edges,
                    mem_embs,
                    case.query,
                    q_vec,
                    semantic_weight=semantic_weight,
                    keyword_weight=keyword_weight,
                    graph_weight=graph_weight,
                    hop_depth=hop_depth,
                    decay_model="none",
                    half_life_days=half_life_days,
                    now=ref_now,
                )
                target_rank_full = (
                    ordered_full.index(target_id) + 1
                    if target_id in ordered_full
                    else None
                )
                target_rank_no_decay = (
                    ordered_no_decay.index(target_id) + 1
                    if target_id in ordered_no_decay
                    else None
                )
                target_dt = _parse_timestamp(
                    target_mem.get("updatedAt") or target_mem.get("createdAt")
                )
                target_age = (
                    max(0.0, (ref_now - target_dt).total_seconds() / 86400.0)
                    if target_dt
                    else 0.0
                )
                distractor_ages: list[float] = []
                for did in outranking_distractors:
                    dmem = mem_by_id.get(did)
                    if not dmem:
                        continue
                    ddt = _parse_timestamp(
                        dmem.get("updatedAt") or dmem.get("createdAt")
                    )
                    if ddt:
                        distractor_ages.append(
                            max(0.0, (ref_now - ddt).total_seconds() / 86400.0)
                        )
                median_dist_age = (
                    sorted(distractor_ages)[len(distractor_ages) // 2]
                    if distractor_ages
                    else 0.0
                )
                if (
                    target_rank_full is not None
                    and target_rank_no_decay is not None
                    and target_rank_no_decay < target_rank_full
                    and target_age > median_dist_age
                ):
                    causes.append("recency_decay_suppression")
                    evidence["decayCounterfactual"] = {
                        "rankWithDecay": target_rank_full,
                        "rankWithoutDecay": target_rank_no_decay,
                        "targetAgeDays": round(target_age, 1),
                        "medianDistractorAgeDays": round(median_dist_age, 1),
                    }

            # 3. Hub crowding counterfactual
            if graph_weight > 0.0:
                ordered_no_graph = _score_corpus(
                    memories,
                    edges,
                    mem_embs,
                    case.query,
                    q_vec,
                    semantic_weight=semantic_weight,
                    keyword_weight=keyword_weight,
                    graph_weight=0.0,
                    hop_depth=hop_depth,
                    decay_model=decay_model,
                    half_life_days=half_life_days,
                    now=ref_now,
                )
                target_rank_full = (
                    ordered_full.index(target_id) + 1
                    if target_id in ordered_full
                    else None
                )
                target_rank_no_graph = (
                    ordered_no_graph.index(target_id) + 1
                    if target_id in ordered_no_graph
                    else None
                )
                crowding_hubs = [
                    did
                    for did in outranking_distractors
                    if degrees.get(did, 0) >= hub_threshold
                ]
                if (
                    target_rank_full is not None
                    and target_rank_no_graph is not None
                    and target_rank_no_graph < target_rank_full
                    and crowding_hubs
                ):
                    causes.append("hub_crowding")
                    evidence["hubCrowding"] = {
                        "rankWithGraph": target_rank_full,
                        "rankWithoutGraph": target_rank_no_graph,
                        "hubIds": crowding_hubs,
                        "hubDegrees": {hid: degrees[hid] for hid in crowding_hubs},
                    }

            # 4. Graph isolation check
            target_deg = degrees.get(target_id, 0)
            anchor_id = top_ids[0] if top_ids else ""
            dist_from_anchor = (
                _shortest_path_distance(adj, anchor_id, target_id, max_depth=3)
                if anchor_id and anchor_id != target_id
                else None
            )
            distractor_max_deg = max(
                (degrees.get(did, 0) for did in outranking_distractors),
                default=0,
            )
            if target_deg == 0 or (
                graph_weight > 0.0
                and anchor_id
                and anchor_id != target_id
                and (dist_from_anchor is None or dist_from_anchor > 2)
                and distractor_max_deg > target_deg
            ):
                causes.append("graph_isolation")
                evidence["graphIsolation"] = {
                    "targetDegree": target_deg,
                    "anchorId": anchor_id,
                    "shortestPathFromAnchor": dist_from_anchor,
                }

            # 5. Near-duplicate crowding inside top-K distractors
            dup_pairs: list[dict[str, Any]] = []
            for i in range(len(distractor_ids)):
                left = distractor_ids[i]
                lvec = mem_embs.get(left, ())
                if not lvec:
                    continue
                for j in range(i + 1, len(distractor_ids)):
                    right = distractor_ids[j]
                    rvec = mem_embs.get(right, ())
                    if not rvec:
                        continue
                    sim = cosine_similarity(lvec, rvec)
                    if sim >= duplicate_sim_threshold:
                        dup_pairs.append(
                            {
                                "sourceId": left,
                                "targetId": right,
                                "similarity": round(sim, 4),
                            }
                        )
            if dup_pairs and hits_in_k < len(expected):
                causes.append("near_duplicate_crowding")
                evidence["duplicatePairsInTopK"] = dup_pairs

            # 6. Type or tag shadowing
            if outranking_distractors:
                target_tags = {
                    str(t).lower() for t in (target_mem.get("tags") or [])
                }
                dist_tags: set[str] = set()
                dist_types: Counter[str] = Counter()
                for did in outranking_distractors:
                    dmem = mem_by_id.get(did)
                    if not dmem:
                        continue
                    dist_types[str(dmem.get("type") or "fact")] += 1
                    for tag in dmem.get("tags") or []:
                        dist_tags.add(str(tag).lower())
                dominant_dist_type = (
                    dist_types.most_common(1)[0][0] if dist_types else ""
                )
                target_type = str(target_mem.get("type") or "fact")
                if (
                    dominant_dist_type
                    and target_type != dominant_dist_type
                    and not (target_tags & dist_tags)
                ):
                    causes.append("type_or_tag_shadowing")
                    evidence["typeTagShadowing"] = {
                        "targetType": target_type,
                        "dominantDistractorType": dominant_dist_type,
                    }

        if not causes:
            causes.append("vocabulary_mismatch")

        primary_cause = next(
            (c for c in FAILURE_CAUSE_PRIORITY if c in causes),
            causes[0],
        )
        for c in causes:
            cause_counts[c] += 1
        primary_cause_counts[primary_cause] += 1

        failures.append(
            {
                "query": case.query,
                "category": case.category,
                "firstHitRank": first_rank,
                "recallAtK": round(recall_k, 4),
                "expectedIds": list(case.expected_ids),
                "topDistractorIds": distractor_ids[:k],
                "causes": causes,
                "primaryCause": primary_cause,
                "evidence": evidence,
            }
        )

    total = len(eval_cases)
    return {
        "topK": k,
        "totalQueries": total,
        "failingQueryCount": len(failures),
        "perfectQueryCount": total - len(failures),
        "causeCounts": dict(cause_counts.most_common()),
        "primaryCauseCounts": dict(primary_cause_counts.most_common()),
        "failures": failures,
    }


def recommend_memory_enrichments(
    export_payload: dict[str, Any],
    failure_report: Mapping[str, Any],
    *,
    embeddings: Mapping[str, Sequence[float]] | None = None,
    max_tags_per_memory: int = 4,
    max_bridges: int = 10,
) -> dict[str, Any]:
    """Recommend missing IDF-weighted tags and bridge edges for failing memories."""
    memories = _active_memories(export_payload)
    edges = export_payload.get("edges", [])
    mem_by_id = {str(m["id"]): m for m in memories}
    active_ids = set(mem_by_id.keys())
    adj = _build_undirected_adj(active_ids, edges)
    mem_embs, _ = _prepare_eval_embeddings(memories, [], embeddings, None)

    # Corpus IDF for weighting missing query terms
    doc_freq: Counter[str] = Counter()
    for mem in memories:
        for tok in _content_tokens(_memory_text(mem)):
            doc_freq[tok] += 1
    n_docs = max(1, len(memories))

    missing_terms_by_mem: dict[str, Counter[str]] = defaultdict(Counter)
    queries_by_mem: dict[str, list[str]] = defaultdict(list)
    isolated_anchors: dict[str, list[str]] = defaultdict(list)

    for entry in failure_report.get("failures", []):
        query = str(entry.get("query", ""))
        causes = set(entry.get("causes", []))
        evidence = entry.get("evidence") or {}
        target_id = str(evidence.get("inspectedTargetId", ""))
        if not target_id or target_id not in mem_by_id:
            continue
        queries_by_mem[target_id].append(query)

        target_mem = mem_by_id[target_id]
        existing_toks = _content_tokens(_memory_text(target_mem))
        for tok in _content_tokens(query):
            if len(tok) >= 3 and tok not in existing_toks:
                missing_terms_by_mem[target_id][tok] += 1

        if "graph_isolation" in causes:
            anchor = str((evidence.get("graphIsolation") or {}).get("anchorId", ""))
            if anchor and anchor != target_id and anchor in mem_by_id:
                isolated_anchors[target_id].append(anchor)

    tag_enrichments: list[dict[str, Any]] = []
    for mid, term_counts in sorted(missing_terms_by_mem.items()):
        scored_terms: list[tuple[float, str]] = []
        for tok, freq in term_counts.items():
            idf = math.log((n_docs + 1.0) / (doc_freq.get(tok, 0) + 1.0)) + 1.0
            scored_terms.append((round(freq * idf, 4), tok))
        scored_terms.sort(key=lambda item: (-item[0], item[1]))
        suggested_tags = [tok for _, tok in scored_terms[:max_tags_per_memory]]
        if not suggested_tags:
            continue
        existing_tags = [str(t) for t in (mem_by_id[mid].get("tags") or [])]
        tag_enrichments.append(
            {
                "memoryId": mid,
                "existingTags": existing_tags,
                "suggestedTags": suggested_tags,
                "failingQueries": sorted(set(queries_by_mem[mid])),
                "score": scored_terms[0][0],
            }
        )
    tag_enrichments.sort(key=lambda item: (-item["score"], item["memoryId"]))

    bridge_recs: list[dict[str, Any]] = []
    seen_pairs: set[tuple[str, str]] = set()
    for mid, anchors in sorted(isolated_anchors.items()):
        mvec = mem_embs.get(mid, ())
        candidates: list[tuple[float, str, str]] = []
        for anchor in set(anchors):
            if anchor in adj.get(mid, ()):
                continue
            avec = mem_embs.get(anchor, ())
            sim = cosine_similarity(mvec, avec) if (mvec and avec) else 0.0
            candidates.append((max(0.55, sim), anchor, "co_retrieved_anchor"))

        # Also check best non-adjacent semantic neighbor
        if mvec:
            best_sim = -1.0
            best_nb = ""
            for oid in active_ids:
                if oid == mid or oid in adj.get(mid, ()):
                    continue
                ovec = mem_embs.get(oid, ())
                if not ovec:
                    continue
                sim = cosine_similarity(mvec, ovec)
                if sim > best_sim:
                    best_sim = sim
                    best_nb = oid
            if best_nb and best_sim >= 0.25:
                candidates.append((best_sim, best_nb, "semantic_neighbor"))

        candidates.sort(key=lambda item: (-item[0], item[1]))
        for weight_raw, target_nb, reason in candidates[:1]:
            pair = (min(mid, target_nb), max(mid, target_nb))
            if pair in seen_pairs:
                continue
            seen_pairs.add(pair)
            weight = round(max(0.55, min(0.92, weight_raw)), 4)
            bridge_recs.append(
                {
                    "sourceId": pair[0],
                    "targetId": pair[1],
                    "relationship": "relates_to",
                    "weight": weight,
                    "reason": reason,
                    "isolatedMemoryId": mid,
                }
            )

    bridge_recs.sort(key=lambda b: (-b["weight"], b["sourceId"], b["targetId"]))
    bridge_recs = bridge_recs[:max_bridges]

    patch_preview_edges = [
        {
            "sourceId": b["sourceId"],
            "targetId": b["targetId"],
            "relationship": b["relationship"],
            "weight": b["weight"],
        }
        for b in bridge_recs
    ]

    return {
        "tagEnrichments": tag_enrichments,
        "bridgeRecommendations": bridge_recs,
        "patchPreviewEdges": patch_preview_edges,
    }


def compute_strategy_complementarity(
    export_payload: dict[str, Any],
    eval_cases: Sequence[EvalCase],
    *,
    top_k: int = 5,
    embeddings: Mapping[str, Sequence[float]] | None = None,
    query_embeddings: Mapping[str, Sequence[float]] | None = None,
    now: datetime | None = None,
) -> dict[str, Any]:
    """Compare retrieval strategies for Oracle upper bound, unique wins, and failure overlap."""
    memories = _active_memories(export_payload)
    edges = export_payload.get("edges", [])
    ref_now = now or datetime.now(timezone.utc)
    mem_embs, q_embs = _prepare_eval_embeddings(
        memories, eval_cases, embeddings, query_embeddings
    )
    k = max(1, int(top_k))

    strategy_specs: tuple[tuple[str, dict[str, Any]], ...] = (
        (
            "semantic_only",
            {
                "semantic_weight": 1.0,
                "keyword_weight": 0.0,
                "graph_weight": 0.0,
                "hop_depth": 1,
                "decay_model": "none",
                "half_life_days": 45,
            },
        ),
        (
            "keyword_only",
            {
                "semantic_weight": 0.0,
                "keyword_weight": 1.0,
                "graph_weight": 0.0,
                "hop_depth": 1,
                "decay_model": "none",
                "half_life_days": 45,
            },
        ),
        (
            "graph_boosted",
            {
                "semantic_weight": 0.35,
                "keyword_weight": 0.15,
                "graph_weight": 0.50,
                "hop_depth": 2,
                "decay_model": "none",
                "half_life_days": 45,
            },
        ),
        (
            "recency_hybrid",
            {
                "semantic_weight": 0.45,
                "keyword_weight": 0.25,
                "graph_weight": 0.30,
                "hop_depth": 2,
                "decay_model": "fademem",
                "half_life_days": 30,
            },
        ),
    )

    if not eval_cases:
        return {
            "topK": k,
            "queryCount": 0,
            "strategies": {},
            "oracleMrr": 0.0,
            "oracleRecallAtK": 0.0,
            "bestSingleStrategy": None,
            "bestSingleMrr": 0.0,
            "oracleHeadroom": 0.0,
            "failureOverlapJaccard": {},
        }

    rr_by_strategy: dict[str, list[float]] = {name: [] for name, _ in strategy_specs}
    recall_by_strategy: dict[str, list[float]] = {name: [] for name, _ in strategy_specs}
    failed_indices: dict[str, set[int]] = {name: set() for name, _ in strategy_specs}

    for q_idx, case in enumerate(eval_cases):
        expected = {str(eid) for eid in case.expected_ids}
        q_vec = q_embs.get(case.query, ())
        for name, cfg in strategy_specs:
            ordered = _score_corpus(
                memories,
                edges,
                mem_embs,
                case.query,
                q_vec,
                now=ref_now,
                **cfg,
            )
            first_rank, _ = _rank_of_expected(ordered, expected)
            rr = (1.0 / first_rank) if first_rank is not None else 0.0
            hits_k = sum(1 for mid in ordered[:k] if mid in expected)
            rec = (hits_k / len(expected)) if expected else 0.0
            rr_by_strategy[name].append(rr)
            recall_by_strategy[name].append(rec)
            if hits_k == 0:
                failed_indices[name].add(q_idx)

    n_q = len(eval_cases)
    unique_wins: dict[str, int] = {name: 0 for name, _ in strategy_specs}
    oracle_rrs: list[float] = []
    oracle_recalls: list[float] = []

    for q_idx in range(n_q):
        q_scores = {name: rr_by_strategy[name][q_idx] for name, _ in strategy_specs}
        best_rr = max(q_scores.values())
        oracle_rrs.append(best_rr)
        oracle_recalls.append(
            max(recall_by_strategy[name][q_idx] for name, _ in strategy_specs)
        )
        winners = [
            name for name, score in q_scores.items() if score == best_rr and score > 0.0
        ]
        if len(winners) == 1:
            unique_wins[winners[0]] += 1

    strategies_out: dict[str, dict[str, Any]] = {}
    for name, _ in strategy_specs:
        mrr = sum(rr_by_strategy[name]) / n_q
        rec = sum(recall_by_strategy[name]) / n_q
        strategies_out[name] = {
            "mrr": round(mrr, 4),
            "recallAtK": round(rec, 4),
            "zeroHitCount": len(failed_indices[name]),
            "uniqueWins": unique_wins[name],
        }

    best_single = max(
        strategies_out.items(),
        key=lambda item: (item[1]["mrr"], item[1]["recallAtK"], item[0]),
    )
    oracle_mrr = round(sum(oracle_rrs) / n_q, 4)
    oracle_recall = round(sum(oracle_recalls) / n_q, 4)
    headroom = round(max(0.0, oracle_mrr - best_single[1]["mrr"]), 4)

    overlap_matrix: dict[str, dict[str, float]] = {}
    names = [name for name, _ in strategy_specs]
    for a in names:
        overlap_matrix[a] = {}
        for b in names:
            fa, fb = failed_indices[a], failed_indices[b]
            union = fa | fb
            jacc = (len(fa & fb) / len(union)) if union else 0.0
            overlap_matrix[a][b] = round(jacc, 4)

    return {
        "topK": k,
        "queryCount": n_q,
        "strategies": strategies_out,
        "oracleMrr": oracle_mrr,
        "oracleRecallAtK": oracle_recall,
        "bestSingleStrategy": best_single[0],
        "bestSingleMrr": best_single[1]["mrr"],
        "oracleHeadroom": headroom,
        "failureOverlapJaccard": overlap_matrix,
    }


def build_query_diagnostics_report(
    export_payload: dict[str, Any],
    eval_cases: Sequence[EvalCase],
    *,
    top_k: int = 5,
    semantic_weight: float = 0.45,
    keyword_weight: float = 0.25,
    graph_weight: float = 0.30,
    hop_depth: int = 2,
    decay_model: str = "fademem",
    half_life_days: int = 45,
    embeddings: Mapping[str, Sequence[float]] | None = None,
    query_embeddings: Mapping[str, Sequence[float]] | None = None,
    now: datetime | None = None,
) -> dict[str, Any]:
    """Run difficulty stratification, failure taxonomy, enrichments, and complementarity."""
    strat = stratify_query_difficulty(
        export_payload,
        eval_cases,
        top_k=top_k,
        semantic_weight=semantic_weight,
        keyword_weight=keyword_weight,
        graph_weight=graph_weight,
        hop_depth=hop_depth,
        decay_model=decay_model,
        half_life_days=half_life_days,
        embeddings=embeddings,
        query_embeddings=query_embeddings,
        now=now,
    )
    failures = diagnose_query_failures(
        export_payload,
        eval_cases,
        top_k=top_k,
        semantic_weight=semantic_weight,
        keyword_weight=keyword_weight,
        graph_weight=graph_weight,
        hop_depth=hop_depth,
        decay_model=decay_model,
        half_life_days=half_life_days,
        embeddings=embeddings,
        query_embeddings=query_embeddings,
        now=now,
    )
    enrichments = recommend_memory_enrichments(
        export_payload,
        failures,
        embeddings=embeddings,
    )
    complementarity = compute_strategy_complementarity(
        export_payload,
        eval_cases,
        top_k=top_k,
        embeddings=embeddings,
        query_embeddings=query_embeddings,
        now=now,
    )
    return {
        "stratification": strat,
        "failureTaxonomy": failures,
        "enrichments": enrichments,
        "complementarity": complementarity,
    }


def format_query_diagnostics_markdown(report: Mapping[str, Any]) -> str:
    """Format a query diagnostics report into concise Markdown for notebooks or PR audits."""
    strat = report.get("stratification", {})
    taxonomy = report.get("failureTaxonomy", {})
    enrich = report.get("enrichments", {})
    comp = report.get("complementarity", {})
    top_k = strat.get("topK", 5)

    lines: list[str] = [
        "## Retrieval Query Difficulty & Failure Taxonomy",
        "",
        f"- **Evaluated queries**: {strat.get('totalQueries', 0)} (Overall MRR `{strat.get('overallMrr', 0.0):.3f}`, Recall@{top_k} `{strat.get('overallRecallAtK', 0.0):.3f}`)",
        f"- **Imperfect / failing queries**: {taxonomy.get('failingQueryCount', 0)} / {taxonomy.get('totalQueries', 0)}",
        f"- **Oracle ensemble upper bound**: MRR `{comp.get('oracleMrr', 0.0):.3f}` (best single `{comp.get('bestSingleStrategy')}` `{comp.get('bestSingleMrr', 0.0):.3f}`, headroom `+{comp.get('oracleHeadroom', 0.0):.3f}`)",
        "",
        "### Difficulty Strata",
        "",
        f"| Stratum | Count | Share | Mean MRR | Mean Recall@{top_k} | Avg Lexical Overlap |",
        "| --- | ---: | ---: | ---: | ---: | ---: |",
    ]

    strata_map = strat.get("strata", {})
    for stratum in STRATA_ORDER:
        row = strata_map.get(stratum, {})
        lines.append(
            f"| `{stratum}` | {row.get('count', 0)} | {row.get('share', 0.0) * 100:.1f}% | "
            f"{row.get('meanMrr', 0.0):.3f} | {row.get('meanRecallAtK', 0.0):.3f} | "
            f"{row.get('avgLexicalOverlap', 0.0):.3f} |"
        )

    cause_counts = taxonomy.get("causeCounts", {})
    if cause_counts:
        lines.extend(["", "### Root-Cause Failure Breakdown", ""])
        for cause, count in cause_counts.items():
            lines.append(f"- `{cause}`: {count} query(s)")

    tag_recs = enrich.get("tagEnrichments", [])
    if tag_recs:
        lines.extend(["", "### Top Vocabulary & Tag Enrichment Suggestions", ""])
        for rec in tag_recs[:5]:
            tags_str = ", ".join(f"`{t}`" for t in rec.get("suggestedTags", []))
            lines.append(f"- **{rec['memoryId']}**: add tags {tags_str}")

    bridge_recs = enrich.get("bridgeRecommendations", [])
    if bridge_recs:
        lines.extend(["", "### Suggested Bridge Edges for Isolated Memories", ""])
        for bridge in bridge_recs[:5]:
            lines.append(
                f"- `{bridge['sourceId']}` —`{bridge['relationship']}`→ `{bridge['targetId']}` "
                f"(weight `{bridge['weight']:.2f}`, {bridge['reason']})"
            )

    strategies = comp.get("strategies", {})
    if strategies:
        lines.extend(
            [
                "",
                "### Strategy Complementarity",
                "",
                f"| Strategy | MRR | Recall@{top_k} | Zero-Hit | Unique Wins |",
                "| --- | ---: | ---: | ---: | ---: |",
            ]
        )
        for name, stats in strategies.items():
            lines.append(
                f"| `{name}` | {stats.get('mrr', 0.0):.3f} | {stats.get('recallAtK', 0.0):.3f} | "
                f"{stats.get('zeroHitCount', 0)} | {stats.get('uniqueWins', 0)} |"
            )

    return "\n".join(lines) + "\n"
