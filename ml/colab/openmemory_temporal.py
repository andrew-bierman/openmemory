"""Temporal topic drift, evolution chain reconstruction, stratified CV tuning, and patch quality auditing.

Pure Python 3.10+ companion module to ml/colab/openmemory_ml.py.
Nothing in ml/colab/ is bundled into the Cloudflare Workers runtime.
"""

from __future__ import annotations

from collections import Counter, defaultdict
from datetime import datetime, timezone
import math
from typing import Any, Mapping, Sequence

from openmemory_ml import (
    DEFAULT_TUNING_GRID,
    EvalCase,
    TfidfVectorizer,
    _active_memories,
    _analyze_conflict,
    _memory_text,
    _order_by_recency,
    _parse_timestamp,
    _prepare_eval_embeddings,
    cosine_similarity,
    encode_memories,
    evaluate_retrieval,
    validate_colab_patch,
)

EVOLUTION_RELATIONSHIPS = frozenset(
    {"replaces", "supersedes", "updates", "refines", "derived_from"}
)


def _bucket_label(dt: datetime, bucket: str) -> str:
    if bucket == "week":
        iso = dt.isocalendar()
        return f"{iso.year}-W{iso.week:02d}"
    return f"{dt.year:04d}-{dt.month:02d}"


def _mean_vector(vectors: Sequence[Sequence[float]]) -> list[float]:
    if not vectors:
        return []
    dim = len(vectors[0])
    acc = [0.0] * dim
    for vec in vectors:
        if len(vec) != dim:
            continue
        for idx, val in enumerate(vec):
            acc[idx] += float(val)
    n = max(1, len(vectors))
    acc = [v / n for v in acc]
    norm = math.sqrt(sum(v * v for v in acc))
    if norm > 1e-12:
        acc = [v / norm for v in acc]
    return acc


def analyze_temporal_drift(
    export_payload: dict[str, Any],
    *,
    embeddings: Mapping[str, Sequence[float]] | None = None,
    bucket: str = "month",
    top_terms: int = 4,
) -> dict[str, Any]:
    """Measure chronological topic drift, window velocity, and emerging vs fading terms."""
    if bucket not in ("month", "week"):
        raise ValueError(f"Unsupported bucket {bucket!r}. Expected 'month' or 'week'.")

    memories = _active_memories(export_payload)
    if not memories:
        return {
            "bucket": bucket,
            "windows": [],
            "averageDrift": 0.0,
            "peakDriftWindow": None,
            "emergingTerms": [],
            "fadingTerms": [],
        }

    resolved_embeddings = (
        embeddings if embeddings is not None else encode_memories(export_payload)
    )
    vectorizer = TfidfVectorizer().fit([_memory_text(m) for m in memories])

    grouped: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for mem in memories:
        dt = _parse_timestamp(mem.get("updatedAt") or mem.get("createdAt"))
        key = _bucket_label(dt, bucket) if dt else "undated"
        grouped[key].append(mem)

    ordered_keys = sorted(k for k in grouped if k != "undated")
    if "undated" in grouped:
        ordered_keys.append("undated")

    windows: list[dict[str, Any]] = []
    centroids: list[tuple[str, list[float]]] = []
    prev_centroid: list[float] | None = None
    drift_values: list[float] = []
    peak_window: dict[str, Any] | None = None

    for key in ordered_keys:
        mems = grouped[key]
        vecs = [
            resolved_embeddings[str(m["id"])]
            for m in mems
            if str(m["id"]) in resolved_embeddings
        ]
        centroid = _mean_vector(vecs)
        drift: float | None = None
        if prev_centroid and centroid and len(prev_centroid) == len(centroid):
            drift = round(max(0.0, 1.0 - cosine_similarity(prev_centroid, centroid)), 4)
            drift_values.append(drift)
        if centroid:
            prev_centroid = centroid
            centroids.append((key, centroid))

        type_counts = Counter(str(m.get("type", "fact")) for m in mems)
        terms = vectorizer.top_terms_for_texts(
            [_memory_text(m) for m in mems], top_n=top_terms
        )
        entry = {
            "window": key,
            "memoryCount": len(mems),
            "topTerms": terms,
            "typeDistribution": dict(sorted(type_counts.items())),
            "driftFromPrevious": drift,
        }
        windows.append(entry)
        if drift is not None and (
            peak_window is None or drift > float(peak_window["driftFromPrevious"])
        ):
            peak_window = {
                "window": key,
                "driftFromPrevious": drift,
                "topTerms": terms,
            }

    # Emerging vs fading terms comparing first half vs second half of dated windows
    dated_keys = [k for k in ordered_keys if k != "undated"]
    emerging_terms: list[str] = []
    fading_terms: list[str] = []
    if len(dated_keys) >= 2 and vectorizer.vocab:
        mid = len(dated_keys) // 2
        early_mems = [m for k in dated_keys[:mid] for m in grouped[k]]
        late_mems = [m for k in dated_keys[mid:] for m in grouped[k]]
        early_vec = _mean_vector(
            [vectorizer.transform_text(_memory_text(m)) for m in early_mems]
        )
        late_vec = _mean_vector(
            [vectorizer.transform_text(_memory_text(m)) for m in late_mems]
        )
        if early_vec and late_vec and len(early_vec) == len(late_vec):
            deltas = [
                (vectorizer.index_to_term[idx], late_vec[idx] - early_vec[idx])
                for idx in range(len(early_vec))
            ]
            emerging_terms = [
                term
                for term, delta in sorted(deltas, key=lambda item: (-item[1], item[0]))
                if delta > 0.02
            ][:top_terms]
            fading_terms = [
                term
                for term, delta in sorted(deltas, key=lambda item: (item[1], item[0]))
                if delta < -0.02
            ][:top_terms]

    return {
        "bucket": bucket,
        "windows": windows,
        "averageDrift": round(sum(drift_values) / len(drift_values), 4)
        if drift_values
        else 0.0,
        "peakDriftWindow": peak_window,
        "emergingTerms": emerging_terms,
        "fadingTerms": fading_terms,
    }


def reconstruct_evolution_chains(
    export_payload: dict[str, Any],
    *,
    embeddings: Mapping[str, Sequence[float]] | None = None,
    similarity_threshold: float = 0.52,
) -> dict[str, Any]:
    """Reconstruct explicit supersession chains and detect unlinked replacements."""
    all_memories = export_payload.get("memories", [])
    by_id = {str(m["id"]): m for m in all_memories}
    edges = export_payload.get("edges", [])

    # Directed graph: older -> newer (for `source replaces target`, target is older, source is newer)
    next_version: dict[str, list[str]] = defaultdict(list)
    prev_version: dict[str, list[str]] = defaultdict(list)
    explicit_pairs: set[tuple[str, str]] = set()

    for edge in edges:
        rel = str(edge.get("relationship", "")).lower()
        if rel not in EVOLUTION_RELATIONSHIPS:
            continue
        src = str(edge.get("sourceId", ""))
        tgt = str(edge.get("targetId", ""))
        if src == tgt or src not in by_id or tgt not in by_id:
            continue
        explicit_pairs.add((min(src, tgt), max(src, tgt)))
        # src replaces/supersedes/updates tgt => tgt -> src
        next_version[tgt].append(src)
        prev_version[src].append(tgt)

    involved = set(next_version.keys()) | set(prev_version.keys())
    roots = sorted(nid for nid in involved if not prev_version.get(nid))
    chains: list[dict[str, Any]] = []
    cycles: list[list[str]] = []
    visited_in_chains: set[str] = set()

    def trace_from(start_id: str) -> None:
        stack: list[tuple[str, list[str]]] = [(start_id, [start_id])]
        while stack:
            cur, path = stack.pop()
            visited_in_chains.add(cur)
            children = sorted(set(next_version.get(cur, [])))
            if not children:
                if len(path) >= 2:
                    first_dt = _parse_timestamp(
                        by_id[path[0]].get("createdAt") or by_id[path[0]].get("updatedAt")
                    )
                    last_dt = _parse_timestamp(
                        by_id[path[-1]].get("updatedAt") or by_id[path[-1]].get("createdAt")
                    )
                    span_days = (
                        round(max(0.0, (last_dt - first_dt).total_seconds() / 86400.0), 1)
                        if first_dt and last_dt
                        else None
                    )
                    chains.append(
                        {
                            "chainId": f"chain_{len(chains) + 1:02d}",
                            "originId": path[0],
                            "currentId": path[-1],
                            "depth": len(path),
                            "memoryIds": path,
                            "spanDays": span_days,
                            "currentPreview": str(by_id[path[-1]].get("content", ""))[:100],
                        }
                    )
                continue
            for child in children:
                if child in path:
                    cycles.append(path + [child])
                else:
                    stack.append((child, path + [child]))

    for root in roots:
        trace_from(root)
    # Catch pure cycles with no in-degree-0 root
    for nid in sorted(involved - visited_in_chains):
        if nid not in visited_in_chains:
            trace_from(nid)

    chains.sort(key=lambda c: (-c["depth"], c["originId"]))

    # Detect unlinked active supersession candidates
    active = _active_memories(export_payload)
    resolved_embeddings = (
        embeddings if embeddings is not None else encode_memories(export_payload)
    )
    suggested_replaces: list[dict[str, Any]] = []
    for i, left in enumerate(active):
        lid = str(left["id"])
        lvec = resolved_embeddings.get(lid)
        if not lvec:
            continue
        for right in active[i + 1 :]:
            rid = str(right["id"])
            if (min(lid, rid), max(lid, rid)) in explicit_pairs:
                continue
            rvec = resolved_embeddings.get(rid)
            if not rvec:
                continue
            sim = cosine_similarity(lvec, rvec)
            if sim < similarity_threshold:
                continue
            has_conflict, reason, signals = _analyze_conflict(left, right)
            if not has_conflict:
                continue
            newer_id, older_id = _order_by_recency(left, right)
            if not newer_id or not older_id:
                continue
            suggested_replaces.append(
                {
                    "sourceId": newer_id,
                    "targetId": older_id,
                    "relationship": "replaces",
                    "weight": round(min(0.95, max(0.6, sim)), 4),
                    "similarity": round(sim, 4),
                    "reason": reason,
                    "signals": signals,
                }
            )

    suggested_replaces.sort(key=lambda e: (-e["similarity"], e["sourceId"]))

    return {
        "chains": chains,
        "cycles": cycles,
        "maxDepth": max((c["depth"] for c in chains), default=0),
        "suggestedReplacesEdges": suggested_replaces,
    }


def build_stratified_eval_suite(
    export_payload: dict[str, Any],
    *,
    max_cases: int = 18,
    now: datetime | None = None,
) -> list[EvalCase]:
    """Build a stratified multi-tier eval suite (direct, graph_bridge, temporal_recency)."""
    memories = _active_memories(export_payload)
    if not memories:
        return []
    by_id = {str(m["id"]): m for m in memories}
    neighbors: dict[str, set[str]] = defaultdict(set)
    for edge in export_payload.get("edges", []):
        s, t = str(edge.get("sourceId", "")), str(edge.get("targetId", ""))
        if s != t and s in by_id and t in by_id:
            neighbors[s].add(t)
            neighbors[t].add(s)

    vectorizer = TfidfVectorizer().fit([_memory_text(m) for m in memories])
    embeddings = vectorizer.transform_memories(memories)

    cases: list[EvalCase] = []
    seen_queries: set[str] = set()

    def add_case(query: str, expected_ids: Sequence[str], category: str) -> None:
        clean = " ".join(query.split()).strip()
        if not clean or clean in seen_queries or not expected_ids or len(cases) >= max_cases:
            return
        seen_queries.add(clean)
        cases.append(
            EvalCase(
                query=clean,
                expected_ids=tuple(sorted(set(expected_ids))),
                category=category,
            )
        )

    # Tier 1: Temporal recency disambiguation (similar memories separated by >= 14 days)
    dated_pairs: list[tuple[float, str, str, list[str]]] = []
    for i, left in enumerate(memories):
        lid = str(left["id"])
        l_dt = _parse_timestamp(left.get("updatedAt") or left.get("createdAt"))
        if not l_dt:
            continue
        for right in memories[i + 1 :]:
            rid = str(right["id"])
            r_dt = _parse_timestamp(right.get("updatedAt") or right.get("createdAt"))
            if not r_dt:
                continue
            gap_days = abs((l_dt - r_dt).total_seconds()) / 86400.0
            if gap_days < 14.0:
                continue
            sim = cosine_similarity(embeddings[lid], embeddings[rid])
            if sim < 0.35:
                continue
            newer = lid if l_dt > r_dt else rid
            older = rid if l_dt > r_dt else lid
            shared_terms = vectorizer.top_terms_for_texts(
                [_memory_text(by_id[newer]), _memory_text(by_id[older])], top_n=3
            )
            if len(shared_terms) >= 2:
                dated_pairs.append((sim, newer, older, shared_terms))

    dated_pairs.sort(key=lambda item: (-item[0], item[1]))
    for _, newer, _, terms in dated_pairs[: max(1, max_cases // 3)]:
        add_case(" ".join(terms[:3]), [newer], "temporal_recency")

    # Tier 2: Graph bridge (pairs linked by explicit edges)
    linked_nodes = sorted(
        (mid for mid in by_id if neighbors[mid]),
        key=lambda mid: (-len(neighbors[mid]), mid),
    )
    for mid in linked_nodes[: max(1, max_cases // 3)]:
        nb = sorted(neighbors[mid])[0]
        m_terms = vectorizer.top_terms_for_texts([_memory_text(by_id[mid])], top_n=2)
        nb_terms = vectorizer.top_terms_for_texts([_memory_text(by_id[nb])], top_n=2)
        combined = list(dict.fromkeys([*m_terms, *nb_terms]))[:3]
        if len(combined) >= 2:
            add_case(" ".join(combined), [mid, nb], "graph_bridge")

    # Tier 3: Stratified direct_fact round-robin across memory types
    by_type: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for mem in sorted(memories, key=lambda m: str(m["id"])):
        by_type[str(mem.get("type", "fact"))].append(mem)

    type_keys = sorted(by_type.keys())
    idx_by_type = {t: 0 for t in type_keys}
    while len(cases) < max_cases:
        progressed = False
        for mtype in type_keys:
            if len(cases) >= max_cases:
                break
            pos = idx_by_type[mtype]
            if pos >= len(by_type[mtype]):
                continue
            mem = by_type[mtype][pos]
            idx_by_type[mtype] += 1
            progressed = True
            terms = vectorizer.top_terms_for_texts([_memory_text(mem)], top_n=3)
            if len(terms) >= 2:
                add_case(" ".join(terms[:3]), [str(mem["id"])], f"direct:{mtype}")
        if not progressed:
            break

    _ = now  # reserved for future time-scoped stratification
    return cases


def cross_validate_memory_lab_config(
    export_payload: dict[str, Any],
    eval_cases: Sequence[EvalCase],
    *,
    k_folds: int = 3,
    metric: str = "composite",
    embeddings: Mapping[str, Sequence[float]] | None = None,
    query_embeddings: Mapping[str, Sequence[float]] | None = None,
    candidates: Sequence[tuple[float, float, float, int, str, int]] | None = None,
    now: datetime | None = None,
) -> dict[str, Any]:
    """Stratified k-fold CV over MemoryLabConfig candidates to guard against overfitting."""
    if metric not in ("composite", "mrr", "ndcg"):
        raise ValueError(
            f"Unsupported metric {metric!r}. Expected 'composite', 'mrr', or 'ndcg'."
        )
    if not eval_cases:
        raise ValueError("eval_cases must not be empty for cross-validation.")

    memories = _active_memories(export_payload)
    ref_now = now or datetime.now(timezone.utc)
    mem_embs, q_embs = _prepare_eval_embeddings(
        memories, eval_cases, embeddings, query_embeddings
    )
    grid = tuple(candidates) if candidates else DEFAULT_TUNING_GRID

    effective_folds = max(2, min(int(k_folds), len(eval_cases))) if len(eval_cases) >= 2 else 1
    # Deterministic stratified round-robin assignment by category
    ordered_cases = sorted(eval_cases, key=lambda c: (c.category, c.query))
    folds: list[list[EvalCase]] = [[] for _ in range(effective_folds)]
    for idx, case in enumerate(ordered_cases):
        folds[idx % effective_folds].append(case)

    metric_key = {
        "composite": "compositeScore",
        "mrr": "mrr",
        "ndcg": "ndcgAt10",
    }[metric]

    leaderboard: list[dict[str, Any]] = []
    for params in grid:
        sem_w, kw_w, g_w, hops, decay, half_life = params
        val_scores: list[float] = []
        val_mrrs: list[float] = []
        val_ndcgs: list[float] = []
        train_scores: list[float] = []

        for fold_idx in range(effective_folds):
            val_slice = folds[fold_idx]
            train_slice = (
                [c for i, f in enumerate(folds) if i != fold_idx for c in f]
                if effective_folds > 1
                else val_slice
            )
            val_res = evaluate_retrieval(
                export_payload,
                val_slice,
                semantic_weight=sem_w,
                keyword_weight=kw_w,
                graph_weight=g_w,
                hop_depth=hops,
                decay_model=decay,
                half_life_days=half_life,
                embeddings=mem_embs,
                query_embeddings=q_embs,
                now=ref_now,
            )
            train_res = evaluate_retrieval(
                export_payload,
                train_slice,
                semantic_weight=sem_w,
                keyword_weight=kw_w,
                graph_weight=g_w,
                hop_depth=hops,
                decay_model=decay,
                half_life_days=half_life,
                embeddings=mem_embs,
                query_embeddings=q_embs,
                now=ref_now,
            )
            val_scores.append(float(val_res[metric_key]))
            val_mrrs.append(float(val_res["mrr"]))
            val_ndcgs.append(float(val_res["ndcgAt10"]))
            train_scores.append(float(train_res[metric_key]))

        mean_val = sum(val_scores) / len(val_scores)
        variance = sum((s - mean_val) ** 2 for s in val_scores) / len(val_scores)
        std_val = math.sqrt(variance)
        mean_train = sum(train_scores) / len(train_scores)
        mean_mrr = sum(val_mrrs) / len(val_mrrs)
        mean_ndcg = sum(val_ndcgs) / len(val_ndcgs)

        leaderboard.append(
            {
                "semanticWeight": sem_w,
                "keywordWeight": kw_w,
                "graphWeight": g_w,
                "hopDepth": hops,
                "decayModel": decay,
                "decayHalfLifeDays": half_life,
                "meanValScore": round(mean_val, 4),
                "stdValScore": round(std_val, 4),
                "meanValMrr": round(mean_mrr, 4),
                "meanValNdcgAt10": round(mean_ndcg, 4),
                "meanTrainScore": round(mean_train, 4),
                "generalizationGap": round(mean_train - mean_val, 4),
            }
        )

    # Prefer highest validation score, then lowest variance (more stable across folds)
    leaderboard.sort(
        key=lambda row: (
            -row["meanValScore"],
            row["stdValScore"],
            -row["meanValMrr"],
        )
    )
    best = leaderboard[0]
    return {
        "kFolds": effective_folds,
        "evalCaseCount": len(eval_cases),
        "metric": metric,
        "bestValScore": best["meanValScore"],
        "bestValStd": best["stdValScore"],
        "bestValMrr": best["meanValMrr"],
        "generalizationGap": best["generalizationGap"],
        "leaderboard": leaderboard[:5],
        "config": {
            "version": 1,
            "preset": "custom",
            "evolution": {
                "timeTravelEnabled": True,
                "showSuperseded": True,
                "decayModel": best["decayModel"],
                "decayHalfLifeDays": best["decayHalfLifeDays"],
            },
            "retrieval": {
                "semanticWeight": best["semanticWeight"],
                "keywordWeight": best["keywordWeight"],
                "graphWeight": best["graphWeight"],
                "hopDepth": best["hopDepth"],
                "resultLimit": 8,
                "aiRerank": True,
            },
        },
    }


def audit_patch_quality(
    export_payload: dict[str, Any],
    patch: Mapping[str, Any],
) -> dict[str, Any]:
    """Audit a v1 Colab patch for schema invariants, edge hygiene, and simulated orphan reduction."""
    schema_errors = validate_colab_patch(patch)
    active = _active_memories(export_payload)
    active_ids = {str(m["id"]) for m in active}
    n = len(active_ids)

    degree_before: Counter[str] = Counter()
    existing_pairs: set[tuple[str, str]] = set()
    for edge in export_payload.get("edges", []):
        s, t = str(edge.get("sourceId", "")), str(edge.get("targetId", ""))
        if s != t and s in active_ids and t in active_ids:
            degree_before[s] += 1
            degree_before[t] += 1
            existing_pairs.add((min(s, t), max(s, t)))

    degree_after = Counter(degree_before)
    patch_edges = (patch.get("bulkEdgesPayload") or {}).get("edges") or []
    self_loops = 0
    duplicate_edges = 0
    already_present_edges = 0
    missing_endpoint_edges = 0
    weights: list[float] = []
    seen_patch_pairs: set[tuple[str, str]] = set()

    for edge in patch_edges:
        s = str(edge.get("sourceId", ""))
        t = str(edge.get("targetId", ""))
        w = edge.get("weight")
        if isinstance(w, (int, float)) and math.isfinite(w):
            weights.append(float(w))
        if s == t:
            self_loops += 1
            continue
        if s not in active_ids or t not in active_ids:
            missing_endpoint_edges += 1
            continue
        pair = (min(s, t), max(s, t))
        if pair in seen_patch_pairs:
            duplicate_edges += 1
            continue
        seen_patch_pairs.add(pair)
        if pair in existing_pairs:
            already_present_edges += 1
            continue
        degree_after[s] += 1
        degree_after[t] += 1

    orphans_before = sum(1 for mid in active_ids if degree_before[mid] == 0)
    orphans_after = sum(1 for mid in active_ids if degree_after[mid] == 0)
    avg_degree_before = round(sum(degree_before.values()) / n, 3) if n else 0.0
    avg_degree_after = round(sum(degree_after.values()) / n, 3) if n else 0.0

    warnings: list[str] = []
    if self_loops:
        warnings.append(f"Found {self_loops} self-loop edge(s) in patch.")
    if duplicate_edges:
        warnings.append(f"Found {duplicate_edges} duplicate undirected edge(s) in patch.")
    if already_present_edges:
        warnings.append(
            f"Found {already_present_edges} edge(s) that already exist in the exported graph."
        )
    if missing_endpoint_edges:
        warnings.append(
            f"Found {missing_endpoint_edges} edge(s) referencing inactive or unknown memory IDs."
        )

    return {
        "valid": len(schema_errors) == 0 and self_loops == 0 and missing_endpoint_edges == 0,
        "schemaErrors": schema_errors,
        "warnings": warnings,
        "edgeHygiene": {
            "totalPatchEdges": len(patch_edges),
            "selfLoops": self_loops,
            "duplicateEdges": duplicate_edges,
            "alreadyPresentEdges": already_present_edges,
            "missingEndpointEdges": missing_endpoint_edges,
            "minWeight": round(min(weights), 4) if weights else None,
            "meanWeight": round(sum(weights) / len(weights), 4) if weights else None,
            "maxWeight": round(max(weights), 4) if weights else None,
        },
        "orphanImpact": {
            "orphansBefore": orphans_before,
            "orphansAfter": orphans_after,
            "orphansResolved": max(0, orphans_before - orphans_after),
            "avgDegreeBefore": avg_degree_before,
            "avgDegreeAfter": avg_degree_after,
        },
    }


def format_temporal_and_cv_markdown(
    drift: Mapping[str, Any],
    chains: Mapping[str, Any],
    cv_result: Mapping[str, Any] | None = None,
    patch_audit: Mapping[str, Any] | None = None,
) -> str:
    """Render Temporal Drift, Evolution Chains, k-Fold CV, and Patch Audit as Markdown."""
    lines = [
        "## Temporal Topic Drift & Evolution Chains",
        "",
        f"- Windows analyzed ({drift.get('bucket', 'month')}): **{len(drift.get('windows', []))}** · "
        f"Average drift: **{drift.get('averageDrift', 0.0):.4f}**",
    ]
    if drift.get("emergingTerms"):
        lines.append(f"- Emerging topics: `{', '.join(drift['emergingTerms'])}`")
    if drift.get("fadingTerms"):
        lines.append(f"- Fading topics: `{', '.join(drift['fadingTerms'])}`")

    lines.append(
        f"- Explicit evolution chains: **{len(chains.get('chains', []))}** (max depth **{chains.get('maxDepth', 0)}**) · "
        f"Unlinked supersession candidates: **{len(chains.get('suggestedReplacesEdges', []))}**"
    )

    if drift.get("windows"):
        lines.extend(
            [
                "",
                "| Window | Memories | Drift vs Prev | Top Terms |",
                "| --- | ---: | ---: | --- |",
            ]
        )
        for win in drift["windows"][:12]:
            drift_txt = (
                f"{win['driftFromPrevious']:.3f}"
                if isinstance(win.get("driftFromPrevious"), (int, float))
                else "—"
            )
            lines.append(
                f"| `{win['window']}` | {win['memoryCount']} | {drift_txt} | {', '.join(win.get('topTerms', []))} |"
            )

    if cv_result:
        lines.extend(
            [
                "",
                f"## {cv_result['kFolds']}-Fold Cross-Validated Tuning",
                "",
                f"- Best CV {cv_result['metric']}: **{cv_result['bestValScore']:.4f} ± {cv_result['bestValStd']:.4f}** "
                f"(MRR **{cv_result['bestValMrr']:.4f}**, generalization gap `{cv_result['generalizationGap']:+.4f}`)",
            ]
        )

    if patch_audit:
        impact = patch_audit["orphanImpact"]
        lines.extend(
            [
                "",
                "## Pre-Import Patch Quality Audit",
                "",
                f"- Status: **{'PASS' if patch_audit['valid'] else 'NEEDS REVIEW'}**",
                f"- Orphan impact: **{impact['orphansBefore']} → {impact['orphansAfter']}** "
                f"(-{impact['orphansResolved']} orphans; avg degree **{impact['avgDegreeBefore']:.2f} → {impact['avgDegreeAfter']:.2f}**)",
            ]
        )
        for warn in patch_audit.get("warnings", []):
            lines.append(f"- Warning: {warn}")

    return "\n".join(lines) + "\n"
