"""Active-learning uncertainty sampling, precision/recall threshold calibration, and PMI co-occurrence mining.

Pure Python 3.10+ offline ML module for exported OpenMemory graphs.
Nothing in ml/colab/ is bundled into the Cloudflare Workers runtime.
"""

from __future__ import annotations

from collections import Counter, defaultdict
from itertools import combinations
import math
import random
import re
from typing import Any, Mapping, Sequence

from openmemory_ml import (
    ANTONYM_PAIRS,
    NEGATION_CUES,
    SUPERSESSION_CUES,
    _active_memories,
    _memory_text,
    cosine_similarity,
    encode_memories,
    tokenize,
)

ENTITY_TOKEN_RE = re.compile(r"\b[A-Z][A-Za-z0-9_+.-]{2,}\b")
GENERIC_CAPITALIZED = frozenset(
    {
        "The",
        "This",
        "That",
        "When",
        "Where",
        "Prefer",
        "Avoid",
        "Never",
        "Always",
        "Use",
        "Keep",
        "Migrated",
        "Verified",
        "Investigated",
        "Switched",
        "Replaced",
        "Updated",
        "Added",
        "Fixed",
    }
)


def _has_antonym_clash(tokens_a: set[str], tokens_b: set[str]) -> bool:
    for left, right in ANTONYM_PAIRS:
        if (left in tokens_a and right in tokens_b) or (
            right in tokens_a and left in tokens_b
        ):
            return True
    return False


def _pair_features(
    export_payload: dict[str, Any],
    embeddings: Mapping[str, Sequence[float]],
) -> list[dict[str, Any]]:
    active = _active_memories(export_payload)
    tokens_by_id = {
        str(m["id"]): set(tokenize(_memory_text(m))) for m in active
    }
    by_id = {str(m["id"]): m for m in active}
    ids = sorted(by_id.keys())

    pairs: list[dict[str, Any]] = []
    for idx, u in enumerate(ids):
        vec_u = embeddings.get(u, ())
        tok_u = tokens_by_id[u]
        for v in ids[idx + 1 :]:
            vec_v = embeddings.get(v, ())
            tok_v = tokens_by_id[v]
            cos = max(0.0, cosine_similarity(vec_u, vec_v)) if (vec_u and vec_v) else 0.0
            union = tok_u | tok_v
            jaccard = (len(tok_u & tok_v) / len(union)) if union else 0.0
            neg_u = bool(tok_u & NEGATION_CUES)
            neg_v = bool(tok_v & NEGATION_CUES)
            sup_any = bool((tok_u | tok_v) & SUPERSESSION_CUES)
            conflict_cue = (
                (neg_u != neg_v)
                or sup_any
                or _has_antonym_clash(tok_u, tok_v)
            )
            pairs.append(
                {
                    "sourceId": u,
                    "targetId": v,
                    "cosineSimilarity": round(cos, 4),
                    "tokenJaccard": round(jaccard, 4),
                    "hasConflictCue": conflict_cue,
                    "sourcePreview": str(by_id[u].get("content", ""))[:96],
                    "targetPreview": str(by_id[v].get("content", ""))[:96],
                }
            )
    return pairs


def sample_active_learning_pairs(
    export_payload: dict[str, Any],
    *,
    embeddings: Mapping[str, Sequence[float]] | None = None,
    duplicate_threshold: float = 0.84,
    contradiction_threshold: float = 0.45,
    budget: int = 15,
) -> dict[str, Any]:
    """Select the highest-uncertainty memory pairs near decision boundaries for human labeling."""
    resolved = (
        embeddings if embeddings is not None else encode_memories(export_payload)
    )
    raw_pairs = _pair_features(export_payload, resolved)
    if not raw_pairs:
        return {
            "evaluatedPairs": 0,
            "selectedCount": 0,
            "stratumCounts": {},
            "meanUncertainty": 0.0,
            "queue": [],
        }

    scored_by_stratum: dict[str, list[dict[str, Any]]] = defaultdict(list)

    for pair in raw_pairs:
        cos = pair["cosineSimilarity"]
        jac = pair["tokenJaccard"]
        disagreement = abs(cos - jac)

        dup_boundary = math.exp(-(((cos - duplicate_threshold) / 0.12) ** 2))
        contra_boundary = (
            math.exp(-(((cos - contradiction_threshold) / 0.15) ** 2))
            if pair["hasConflictCue"]
            else 0.0
        )
        disagreement_signal = (
            min(1.0, disagreement * 1.6) if max(cos, jac) >= 0.22 else 0.0
        )

        scores = {
            "duplicate_boundary": dup_boundary,
            "contradiction_boundary": contra_boundary,
            "lexical_semantic_disagreement": disagreement_signal,
        }
        best_stratum, best_score = max(
            scores.items(), key=lambda item: (item[1], item[0])
        )

        if best_stratum == "duplicate_boundary":
            prompt = (
                f"Near duplicate threshold ({duplicate_threshold:.2f}): "
                f"cos={cos:.2f}, jaccard={jac:.2f}. Merge or keep distinct?"
            )
        elif best_stratum == "contradiction_boundary":
            prompt = (
                f"Conflict/supersession cue near boundary ({contradiction_threshold:.2f}): "
                f"cos={cos:.2f}. Does newer memory replace older?"
            )
        else:
            prompt = (
                f"Lexical vs semantic disagreement (cos={cos:.2f} vs jaccard={jac:.2f}): "
                f"paraphrase or false lexical overlap?"
            )

        enriched = {
            **pair,
            "uncertaintyScore": round(best_score, 4),
            "disagreementScore": round(disagreement, 4),
            "samplingStratum": best_stratum,
            "labelPrompt": prompt,
        }
        scored_by_stratum[best_stratum].append(enriched)

    for bucket in scored_by_stratum.values():
        bucket.sort(
            key=lambda row: (
                -row["uncertaintyScore"],
                -row["disagreementScore"],
                row["sourceId"],
                row["targetId"],
            )
        )

    # Stratum-balanced round-robin selection up to budget
    selected: list[dict[str, Any]] = []
    seen: set[tuple[str, str]] = set()
    strata_order = [
        "duplicate_boundary",
        "contradiction_boundary",
        "lexical_semantic_disagreement",
    ]
    cursors = {s: 0 for s in strata_order}
    max_items = max(1, int(budget))

    while len(selected) < max_items:
        progressed = False
        for stratum in strata_order:
            if len(selected) >= max_items:
                break
            bucket = scored_by_stratum.get(stratum, [])
            while cursors[stratum] < len(bucket):
                cand = bucket[cursors[stratum]]
                cursors[stratum] += 1
                key = (cand["sourceId"], cand["targetId"])
                if key in seen:
                    continue
                seen.add(key)
                selected.append(cand)
                progressed = True
                break
        if not progressed:
            break

    selected.sort(
        key=lambda row: (-row["uncertaintyScore"], row["sourceId"], row["targetId"])
    )
    stratum_counts = dict(
        sorted(Counter(item["samplingStratum"] for item in selected).items())
    )
    mean_uncertainty = (
        sum(item["uncertaintyScore"] for item in selected) / len(selected)
        if selected
        else 0.0
    )

    return {
        "evaluatedPairs": len(raw_pairs),
        "selectedCount": len(selected),
        "stratumCounts": stratum_counts,
        "meanUncertainty": round(mean_uncertainty, 4),
        "queue": selected,
    }


def _compute_roc_and_pr_auc(
    scored_labels: Sequence[tuple[float, bool]],
) -> tuple[float, float]:
    """Compute exact ROC-AUC and Average Precision (PR-AUC) in pure Python."""
    total_pos = sum(1 for _, is_pos in scored_labels if is_pos)
    total_neg = len(scored_labels) - total_pos
    if total_pos == 0 or total_neg == 0:
        return 0.0, 0.0

    ordered = sorted(scored_labels, key=lambda item: (-item[0], not item[1]))

    tp = 0
    fp = 0
    prev_tpr = 0.0
    prev_fpr = 0.0
    roc_auc = 0.0
    pr_auc = 0.0
    prev_rec = 0.0

    for _, is_pos in ordered:
        if is_pos:
            tp += 1
        else:
            fp += 1
        tpr = tp / total_pos
        fpr = fp / total_neg
        prec = tp / (tp + fp)
        roc_auc += (fpr - prev_fpr) * (tpr + prev_tpr) * 0.5
        if is_pos:
            pr_auc += (tpr - prev_rec) * prec
            prev_rec = tpr
        prev_tpr = tpr
        prev_fpr = fpr

    return round(roc_auc, 4), round(pr_auc, 4)


def calibrate_decision_thresholds(
    labeled_pairs: Sequence[Mapping[str, Any]],
    *,
    positive_label: str = "duplicate",
    candidate_thresholds: Sequence[float] | None = None,
) -> dict[str, Any]:
    """Sweep similarity thresholds against human labels to optimize F1 and precision-biased F0.5."""
    cleaned: list[tuple[float, bool]] = []
    for item in labeled_pairs:
        sim = float(
            item.get("similarity", item.get("cosineSimilarity", 0.0))
        )
        is_pos = str(item.get("label", "")).strip().lower() == positive_label.lower()
        cleaned.append((sim, is_pos))

    if candidate_thresholds is not None:
        thresholds = tuple(float(t) for t in candidate_thresholds)
    else:
        grid = {round(0.30 + 0.05 * i, 3) for i in range(14)}
        observed = sorted({round(sim, 4) for sim, _ in cleaned})
        for idx in range(len(observed) - 1):
            grid.add(round((observed[idx] + observed[idx + 1]) * 0.5, 4))
        for val in observed:
            grid.add(val)
        thresholds = tuple(sorted(grid))

    if not cleaned:
        return {
            "positiveLabel": positive_label,
            "labeledCount": 0,
            "positiveCount": 0,
            "rocAuc": 0.0,
            "prAuc": 0.0,
            "recommendedThresholdF1": 0.84,
            "recommendedThresholdSafe": 0.88,
            "bestF1Row": None,
            "bestSafeRow": None,
            "sweep": [],
        }

    roc_auc, pr_auc = _compute_roc_and_pr_auc(cleaned)
    rows: list[dict[str, Any]] = []

    for thr in thresholds:
        tp = fp = tn = fn = 0
        for sim, is_pos in cleaned:
            pred = sim >= thr
            if pred and is_pos:
                tp += 1
            elif pred and not is_pos:
                fp += 1
            elif not pred and not is_pos:
                tn += 1
            else:
                fn += 1

        precision = tp / (tp + fp) if (tp + fp) > 0 else 0.0
        recall = tp / (tp + fn) if (tp + fn) > 0 else 0.0
        f1 = (
            (2.0 * precision * recall) / (precision + recall)
            if (precision + recall) > 0
            else 0.0
        )
        # F0.5 weights precision 2x over recall (safer for automated memory merges)
        beta_sq = 0.25
        f0_5 = (
            ((1.0 + beta_sq) * precision * recall)
            / (beta_sq * precision + recall)
            if (precision + recall) > 0
            else 0.0
        )
        accuracy = (tp + tn) / len(cleaned)
        rows.append(
            {
                "threshold": round(thr, 3),
                "tp": tp,
                "fp": fp,
                "tn": tn,
                "fn": fn,
                "precision": round(precision, 4),
                "recall": round(recall, 4),
                "f1": round(f1, 4),
                "f0_5": round(f0_5, 4),
                "accuracy": round(accuracy, 4),
            }
        )

    best_f1 = max(
        rows,
        key=lambda r: (r["f1"], r["precision"], -abs(r["threshold"] - 0.75)),
    )
    best_safe = max(
        rows,
        key=lambda r: (r["f0_5"], r["precision"], r["threshold"]),
    )

    return {
        "positiveLabel": positive_label,
        "labeledCount": len(cleaned),
        "positiveCount": sum(1 for _, is_pos in cleaned if is_pos),
        "rocAuc": roc_auc,
        "prAuc": pr_auc,
        "recommendedThresholdF1": best_f1["threshold"],
        "recommendedThresholdSafe": best_safe["threshold"],
        "bestF1Row": best_f1,
        "bestSafeRow": best_safe,
        "sweep": rows,
    }


def _evaluate_threshold_f1(
    pairs: Sequence[tuple[float, bool]], threshold: float
) -> float:
    tp = fp = fn = 0
    for sim, is_pos in pairs:
        pred = sim >= threshold
        if pred and is_pos:
            tp += 1
        elif pred and not is_pos:
            fp += 1
        elif not pred and is_pos:
            fn += 1
    prec = tp / (tp + fp) if (tp + fp) > 0 else 0.0
    rec = tp / (tp + fn) if (tp + fn) > 0 else 0.0
    return (2.0 * prec * rec) / (prec + rec) if (prec + rec) > 0 else 0.0


def simulate_active_learning_curve(
    export_payload: dict[str, Any],
    *,
    embeddings: Mapping[str, Sequence[float]] | None = None,
    budgets: Sequence[int] = (4, 8, 12),
    seed: int = 42,
) -> dict[str, Any]:
    """Compare uncertainty sampling vs random sampling across human labeling budgets."""
    resolved = (
        embeddings if embeddings is not None else encode_memories(export_payload)
    )
    pairs = _pair_features(export_payload, resolved)
    if len(pairs) < 4:
        return {
            "oracleThreshold": 0.6,
            "totalPairs": len(pairs),
            "positivePairs": 0,
            "meanF1Lift": 0.0,
            "curve": [],
        }

    blended_scores = sorted(
        0.65 * p["cosineSimilarity"] + 0.35 * p["tokenJaccard"] for p in pairs
    )
    # Pick an informative oracle boundary around the top ~25% of pairs
    q_idx = max(0, min(len(blended_scores) - 2, int(len(blended_scores) * 0.75)))
    oracle_thr = round(max(0.15, min(0.85, blended_scores[q_idx])), 3)

    oracle_pairs: list[dict[str, Any]] = []
    full_eval_tuples: list[tuple[float, bool]] = []
    for p in pairs:
        blended = 0.65 * p["cosineSimilarity"] + 0.35 * p["tokenJaccard"]
        is_pos = blended >= oracle_thr
        oracle_pairs.append(
            {
                **p,
                "similarity": p["cosineSimilarity"],
                "label": "duplicate" if is_pos else "distinct",
            }
        )
        full_eval_tuples.append((p["cosineSimilarity"], is_pos))

    oracle_by_key = {
        (p["sourceId"], p["targetId"]): p for p in oracle_pairs
    }
    rng = random.Random(seed)
    sweep_grid = tuple(round(0.05 * i, 2) for i in range(1, 20))
    curve: list[dict[str, Any]] = []

    for b in budgets:
        eff_b = min(len(oracle_pairs), max(2, int(b)))
        al_sample = sample_active_learning_pairs(
            export_payload,
            embeddings=resolved,
            duplicate_threshold=oracle_thr,
            budget=eff_b,
        )["queue"]
        al_labeled = [
            oracle_by_key[(item["sourceId"], item["targetId"])]
            for item in al_sample
            if (item["sourceId"], item["targetId"]) in oracle_by_key
        ]
        al_cal = calibrate_decision_thresholds(
            al_labeled, candidate_thresholds=sweep_grid
        )
        al_thr = al_cal["recommendedThresholdF1"]
        al_f1 = _evaluate_threshold_f1(full_eval_tuples, al_thr)

        rand_labeled = rng.sample(oracle_pairs, eff_b)
        rand_cal = calibrate_decision_thresholds(
            rand_labeled, candidate_thresholds=sweep_grid
        )
        rand_thr = rand_cal["recommendedThresholdF1"]
        rand_f1 = _evaluate_threshold_f1(full_eval_tuples, rand_thr)

        curve.append(
            {
                "budget": eff_b,
                "uncertaintyThreshold": al_thr,
                "randomThreshold": rand_thr,
                "uncertaintyF1": round(al_f1, 4),
                "randomF1": round(rand_f1, 4),
                "f1Lift": round(al_f1 - rand_f1, 4),
                "uncertaintyThresholdError": round(abs(al_thr - oracle_thr), 4),
                "randomThresholdError": round(abs(rand_thr - oracle_thr), 4),
            }
        )

    mean_lift = (
        sum(row["f1Lift"] for row in curve) / len(curve) if curve else 0.0
    )
    return {
        "oracleThreshold": oracle_thr,
        "totalPairs": len(pairs),
        "positivePairs": sum(1 for _, is_pos in full_eval_tuples if is_pos),
        "meanF1Lift": round(mean_lift, 4),
        "curve": curve,
    }


def _extract_memory_concepts(memory: Mapping[str, Any]) -> set[str]:
    concepts: set[str] = set()
    for tag in memory.get("tags") or []:
        norm = str(tag).strip().lower()
        if norm:
            concepts.add(f"tag:{norm}")
    content = str(memory.get("content", ""))
    for match in ENTITY_TOKEN_RE.findall(content):
        if match in GENERIC_CAPITALIZED:
            continue
        concepts.add(f"entity:{match.lower()}")
    return concepts


def extract_entity_tag_cooccurrence_graph(
    export_payload: dict[str, Any],
    *,
    min_cooccurrence: int = 2,
) -> dict[str, Any]:
    """Compute PMI / Normalized PMI across tags & entities and find unlinked concept gaps."""
    active = _active_memories(export_payload)
    n_docs = len(active)
    if n_docs == 0:
        return {
            "activeMemories": 0,
            "uniqueConcepts": 0,
            "topHubs": [],
            "cooccurrencePairs": [],
            "synonymCandidates": [],
            "unlinkedConceptGaps": [],
        }

    concept_docs: dict[str, set[str]] = defaultdict(set)
    pair_counts: Counter[tuple[str, str]] = Counter()

    for mem in active:
        mid = str(mem["id"])
        concepts = sorted(_extract_memory_concepts(mem))
        for c in concepts:
            concept_docs[c].add(mid)
        for a, b in combinations(concepts, 2):
            pair_counts[(a, b)] += 1

    # Build undirected edge set across active memories to spot unlinked concept gaps
    active_ids = {str(m["id"]) for m in active}
    edge_pairs: set[tuple[str, str]] = set()
    for edge in export_payload.get("edges", []):
        s = str(edge.get("sourceId", ""))
        t = str(edge.get("targetId", ""))
        if s != t and s in active_ids and t in active_ids:
            edge_pairs.add((min(s, t), max(s, t)))

    cooc_rows: list[dict[str, Any]] = []
    cooc_neighbors: dict[str, dict[str, float]] = defaultdict(dict)
    unlinked_gaps: list[dict[str, Any]] = []

    for (a, b), count in pair_counts.items():
        if count < min_cooccurrence:
            continue
        p_a = len(concept_docs[a]) / n_docs
        p_b = len(concept_docs[b]) / n_docs
        p_ab = count / n_docs
        pmi = math.log2(max(1e-12, p_ab / max(1e-12, p_a * p_b)))
        denom = -math.log2(max(1e-12, p_ab))
        npmi = (pmi / denom) if denom > 1e-12 else 1.0
        npmi_clamped = max(-1.0, min(1.0, npmi))

        cooc_neighbors[a][b] = max(0.0, npmi_clamped)
        cooc_neighbors[b][a] = max(0.0, npmi_clamped)

        shared_mems = sorted(concept_docs[a] & concept_docs[b])
        internal_edges = sum(
            1
            for u, v in combinations(shared_mems, 2)
            if (min(u, v), max(u, v)) in edge_pairs
        )

        row = {
            "conceptA": a,
            "conceptB": b,
            "cooccurrenceCount": count,
            "pmi": round(pmi, 4),
            "npmi": round(npmi_clamped, 4),
            "sharedMemories": shared_mems,
            "internalEdgeCount": internal_edges,
        }
        cooc_rows.append(row)

        if npmi_clamped >= 0.35 and len(shared_mems) >= 2 and internal_edges == 0:
            unlinked_gaps.append(
                {
                    "conceptA": a,
                    "conceptB": b,
                    "npmi": round(npmi_clamped, 4),
                    "unlinkedMemoryIds": shared_mems,
                    "reason": (
                        f"{len(shared_mems)} memories share {a} + {b} (NPMI={npmi_clamped:.2f}) "
                        f"with zero explicit graph edges"
                    ),
                }
            )

    cooc_rows.sort(
        key=lambda r: (-r["npmi"], -r["cooccurrenceCount"], r["conceptA"], r["conceptB"])
    )
    unlinked_gaps.sort(
        key=lambda r: (-r["npmi"], -len(r["unlinkedMemoryIds"]), r["conceptA"])
    )

    # Second-order co-occurrence similarity to surface implicit synonym/alias concepts
    synonyms: list[dict[str, Any]] = []
    concepts_with_nbrs = sorted(cooc_neighbors.keys())
    for idx, a in enumerate(concepts_with_nbrs):
        nbr_a = cooc_neighbors[a]
        norm_a = math.sqrt(sum(v * v for v in nbr_a.values()))
        if norm_a <= 1e-9:
            continue
        for b in concepts_with_nbrs[idx + 1 :]:
            # Skip pairs that are simply tag:x and entity:x for the exact same word
            if a.split(":", 1)[-1] == b.split(":", 1)[-1]:
                continue
            nbr_b = cooc_neighbors[b]
            norm_b = math.sqrt(sum(v * v for v in nbr_b.values()))
            if norm_b <= 1e-9:
                continue
            shared_ctx = set(nbr_a.keys()) & set(nbr_b.keys())
            if not shared_ctx:
                continue
            dot = sum(nbr_a[c] * nbr_b[c] for c in shared_ctx)
            ctx_sim = dot / (norm_a * norm_b)
            if ctx_sim >= 0.45:
                synonyms.append(
                    {
                        "conceptA": a,
                        "conceptB": b,
                        "contextSimilarity": round(ctx_sim, 4),
                        "sharedContextConcepts": sorted(shared_ctx)[:6],
                    }
                )
    synonyms.sort(
        key=lambda r: (-r["contextSimilarity"], r["conceptA"], r["conceptB"])
    )

    top_hubs = sorted(
        (
            {
                "concept": c,
                "memoryCount": len(mids),
                "cooccurrenceDegree": len(cooc_neighbors.get(c, {})),
            }
            for c, mids in concept_docs.items()
        ),
        key=lambda r: (-r["memoryCount"], -r["cooccurrenceDegree"], r["concept"]),
    )[:12]

    return {
        "activeMemories": n_docs,
        "uniqueConcepts": len(concept_docs),
        "topHubs": top_hubs,
        "cooccurrencePairs": cooc_rows[:25],
        "synonymCandidates": synonyms[:15],
        "unlinkedConceptGaps": unlinked_gaps[:15],
    }


def format_active_learning_markdown(
    al_queue: Mapping[str, Any],
    calibration: Mapping[str, Any] | None,
    al_curve: Mapping[str, Any] | None,
    cooccurrence: Mapping[str, Any],
) -> str:
    """Render Active Learning, Threshold Calibration, and PMI Co-occurrence results as Markdown."""
    lines = [
        "# OpenMemory Active Learning & Concept Co-occurrence Audit",
        "",
        "## Uncertainty-Sampled Labeling Queue",
        "",
        f"- Evaluated pairs: **{al_queue.get('evaluatedPairs', 0)}** · "
        f"Selected for labeling: **{al_queue.get('selectedCount', 0)}** "
        f"(mean uncertainty **{al_queue.get('meanUncertainty', 0.0):.3f}**)",
    ]
    strata = al_queue.get("stratumCounts", {})
    if strata:
        lines.append(
            "- Strata: " + ", ".join(f"`{k}`={v}" for k, v in strata.items())
        )

    queue_items = al_queue.get("queue", [])[:8]
    if queue_items:
        lines.extend(
            [
                "",
                "| Pair | Cosine | Jaccard | Uncertainty | Stratum |",
                "| --- | ---: | ---: | ---: | --- |",
            ]
        )
        for item in queue_items:
            lines.append(
                f"| `{item['sourceId']}` ↔ `{item['targetId']}` | "
                f"{item['cosineSimilarity']:.3f} | {item['tokenJaccard']:.3f} | "
                f"{item['uncertaintyScore']:.3f} | `{item['samplingStratum']}` |"
            )

    if calibration:
        lines.extend(
            [
                "",
                "## Threshold Calibration (ROC-AUC / PR-AUC / F1 / F0.5)",
                "",
                f"- Labeled pairs: **{calibration.get('labeledCount', 0)}** "
                f"(positives: **{calibration.get('positiveCount', 0)}**) · "
                f"ROC-AUC **{calibration.get('rocAuc', 0.0):.3f}** · "
                f"PR-AUC **{calibration.get('prAuc', 0.0):.3f}**",
                f"- Recommended thresholds: F1-optimal **`{calibration.get('recommendedThresholdF1', 0.84):.2f}`**, "
                f"Precision-safe F0.5 **`{calibration.get('recommendedThresholdSafe', 0.88):.2f}`**",
            ]
        )

    if al_curve and al_curve.get("curve"):
        lines.extend(
            [
                "",
                "## Active Learning vs Random Sampling Simulation",
                "",
                f"- Mean F1 lift over random sampling: **`{al_curve.get('meanF1Lift', 0.0):+.4f}`** "
                f"(oracle boundary `{al_curve.get('oracleThreshold', 0.6):.3f}`)",
                "",
                "| Budget | Uncertainty F1 | Random F1 | F1 Lift |",
                "| ---: | ---: | ---: | ---: |",
            ]
        )
        for row in al_curve["curve"]:
            lines.append(
                f"| {row['budget']} | {row['uncertaintyF1']:.4f} | "
                f"{row['randomF1']:.4f} | {row['f1Lift']:+.4f} |"
            )

    lines.extend(
        [
            "",
            "## Tag & Entity Co-occurrence (NPMI) & Unlinked Gaps",
            "",
            f"- Unique concepts: **{cooccurrence.get('uniqueConcepts', 0)}** · "
            f"Strong co-occurring pairs: **{len(cooccurrence.get('cooccurrencePairs', []))}** · "
            f"Unlinked concept gaps: **{len(cooccurrence.get('unlinkedConceptGaps', []))}**",
        ]
    )
    top_pairs = cooccurrence.get("cooccurrencePairs", [])[:8]
    if top_pairs:
        lines.extend(
            [
                "",
                "| Concept A | Concept B | Count | NPMI | Internal Edges |",
                "| --- | --- | ---: | ---: | ---: |",
            ]
        )
        for pair in top_pairs:
            lines.append(
                f"| `{pair['conceptA']}` | `{pair['conceptB']}` | "
                f"{pair['cooccurrenceCount']} | {pair['npmi']:+.3f} | {pair['internalEdgeCount']} |"
            )

    return "\n".join(lines) + "\n"
