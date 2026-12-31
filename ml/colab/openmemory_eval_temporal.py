"""Offline temporal-decay calibration and contradiction precision evaluation.

Zero-dependency (stdlib + ``openmemory_ml``) companion module for
``ml/colab/``. Nothing here is bundled into the Cloudflare Workers runtime.

Two jobs:

* :func:`calibrate_temporal_decay` sweeps decay models / half-lives through
  :func:`openmemory_ml.evaluate_retrieval` and reports the best config plus
  the mean corpus freshness each config implies, so a half-life is chosen
  from measured retrieval quality rather than guessed.
* :func:`detect_contradiction_candidates` /
  :func:`evaluate_contradiction_detection` flag active memory pairs whose
  text conflicts (negation, supersession, antonym directives) and score the
  detector against ground-truth pairs with precision / recall / F1.
"""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Any, Iterable, Mapping, Sequence

from openmemory_ml import (
    VALID_DECAY_MODELS,
    EvalCase,
    _active_memories,
    _analyze_conflict,
    _order_by_recency,
    _parse_timestamp,
    compute_decay_freshness,
    cosine_similarity,
    encode_memories,
    evaluate_retrieval,
)

__all__ = [
    "calibrate_temporal_decay",
    "contradiction_metrics",
    "detect_contradiction_candidates",
    "evaluate_contradiction_detection",
    "format_eval_temporal_markdown",
]


def _pair_key(pair: Any) -> tuple[str, str]:
    """Normalize a pair given as a 2-sequence or a dict with source/target ids."""
    if isinstance(pair, Mapping):
        return tuple(sorted((str(pair["sourceId"]), str(pair["targetId"]))))
    first, second = pair  # type: ignore[misc]
    return tuple(sorted((str(first), str(second))))  # type: ignore[return-value]


def contradiction_metrics(
    predicted: Iterable[Any], ground_truth: Iterable[Any]
) -> dict[str, Any]:
    """Precision / recall / F1 for unordered predicted vs ground-truth pairs."""
    pred = {_pair_key(p) for p in predicted}
    truth = {_pair_key(p) for p in ground_truth}
    tp = len(pred & truth)
    fp = len(pred - truth)
    fn = len(truth - pred)
    precision = tp / (tp + fp) if tp + fp else 0.0
    recall = tp / (tp + fn) if tp + fn else 0.0
    f1 = 2 * precision * recall / (precision + recall) if precision + recall else 0.0
    return {
        "truePositives": tp,
        "falsePositives": fp,
        "falseNegatives": fn,
        "precision": round(precision, 4),
        "recall": round(recall, 4),
        "f1": round(f1, 4),
        "predictedCount": len(pred),
        "groundTruthCount": len(truth),
    }


def detect_contradiction_candidates(
    export_payload: dict[str, Any],
    *,
    embeddings: Mapping[str, Sequence[float]] | None = None,
    similarity_threshold: float = 0.1,
) -> list[dict[str, Any]]:
    """Return active-memory pairs flagged as contradictions, best similarity first."""
    if not 0.0 <= similarity_threshold <= 1.0:
        raise ValueError("similarity_threshold must be in [0.0, 1.0].")
    memories = _active_memories(export_payload)
    resolved = embeddings if embeddings is not None else encode_memories(export_payload)
    candidates: list[dict[str, Any]] = []
    for i, left in enumerate(memories):
        lvec = resolved.get(str(left["id"]))
        if not lvec:
            continue
        for right in memories[i + 1 :]:
            rvec = resolved.get(str(right["id"]))
            if not rvec:
                continue
            similarity = cosine_similarity(lvec, rvec)
            if similarity < similarity_threshold:
                continue
            has_conflict, reason, signals = _analyze_conflict(left, right)
            if not has_conflict:
                continue
            newer_id, older_id = _order_by_recency(left, right)
            source_id, target_id = (
                (newer_id, older_id)
                if newer_id and older_id
                else (str(left["id"]), str(right["id"]))
            )
            candidates.append(
                {
                    "sourceId": source_id,
                    "targetId": target_id,
                    "similarity": round(similarity, 4),
                    "reason": reason,
                    "signals": signals,
                }
            )
    candidates.sort(key=lambda c: (-c["similarity"], c["sourceId"], c["targetId"]))
    return candidates


def evaluate_contradiction_detection(
    export_payload: dict[str, Any],
    ground_truth: Iterable[Any],
    *,
    embeddings: Mapping[str, Sequence[float]] | None = None,
    similarity_threshold: float = 0.1,
) -> dict[str, Any]:
    """Detect contradictions and score them against ground-truth pairs."""
    candidates = detect_contradiction_candidates(
        export_payload,
        embeddings=embeddings,
        similarity_threshold=similarity_threshold,
    )
    truth = {_pair_key(p) for p in ground_truth}
    predicted_keys = {
        _pair_key({"sourceId": c["sourceId"], "targetId": c["targetId"]})
        for c in candidates
    }
    details = [
        {**c, "isTruePositive": _pair_key(c) in truth} for c in candidates
    ]
    return {
        **contradiction_metrics(candidates, truth),
        "similarityThreshold": similarity_threshold,
        "candidates": details,
        "missed": sorted(truth - predicted_keys),
    }


def calibrate_temporal_decay(
    export_payload: dict[str, Any],
    eval_cases: Sequence[EvalCase],
    *,
    decay_models: Sequence[str] = ("none", "act_r", "fademem"),
    half_lives: Sequence[int] = (14, 30, 45, 90, 180, 365),
    embeddings: Mapping[str, Sequence[float]] | None = None,
    query_embeddings: Mapping[str, Sequence[float]] | None = None,
    now: datetime | None = None,
) -> dict[str, Any]:
    """Sweep decay models/half-lives and pick the best by composite score.

    Each sweep row also carries ``meanFreshness``: the average
    :func:`compute_decay_freshness` over active memories at ``now``, so the
    calibration shows how aggressively a config ages the actual corpus.
    """
    if not eval_cases:
        raise ValueError("eval_cases must not be empty for calibration.")
    unknown = [m for m in decay_models if m not in VALID_DECAY_MODELS]
    if unknown:
        raise ValueError(f"Unsupported decay model(s): {sorted(set(unknown))}.")
    if not half_lives or any(int(hl) < 7 for hl in half_lives):
        raise ValueError("half_lives must be non-empty with every value >= 7.")

    ref_now = now or datetime.now(timezone.utc)
    memories = _active_memories(export_payload)
    ages: list[tuple[float, str]] = [
        (
            max(0.0, (ref_now - dt).total_seconds() / 86400.0),
            str(mem.get("type", "fact")),
        )
        for mem in memories
        if (dt := _parse_timestamp(mem.get("updatedAt") or mem.get("createdAt")))
    ]

    sweep: list[dict[str, Any]] = []
    seen: set[tuple[str, int]] = set()
    for model in decay_models:
        lives = (365,) if model == "none" else tuple(int(hl) for hl in half_lives)
        for half_life in lives:
            if (model, half_life) in seen:
                continue
            seen.add((model, half_life))
            metrics = evaluate_retrieval(
                export_payload,
                eval_cases,
                decay_model=model,
                half_life_days=half_life,
                embeddings=embeddings,
                query_embeddings=query_embeddings,
                now=ref_now,
            )
            mean_freshness = (
                round(
                    sum(
                        compute_decay_freshness(age, mem_type, model, half_life)
                        for age, mem_type in ages
                    )
                    / len(ages),
                    4,
                )
                if ages
                else 0.0
            )
            sweep.append(
                {
                    "decayModel": model,
                    "halfLifeDays": half_life,
                    "mrr": metrics["mrr"],
                    "ndcgAt10": metrics["ndcgAt10"],
                    "recallAt5": metrics["recallAt5"],
                    "compositeScore": metrics["compositeScore"],
                    "meanFreshness": mean_freshness,
                }
            )

    sweep.sort(
        key=lambda row: (
            -row["compositeScore"],
            -row["mrr"],
            -row["ndcgAt10"],
            row["decayModel"],
            row["halfLifeDays"],
        )
    )
    best = sweep[0]
    return {
        "best": best,
        "sweep": sweep,
        "evaluatedConfigs": len(sweep),
        "evalCaseCount": len(eval_cases),
        "memoryCount": len(memories),
    }


def format_eval_temporal_markdown(
    calibration: Mapping[str, Any] | None = None,
    contradiction: Mapping[str, Any] | None = None,
) -> str:
    """Render decay calibration and contradiction metrics as Markdown."""
    lines: list[str] = []
    if calibration:
        best = calibration["best"]
        lines.extend(
            [
                "## Temporal Decay Calibration",
                "",
                f"- Best config: **{best['decayModel']}** half-life **{best['halfLifeDays']}d** "
                f"(composite **{best['compositeScore']:.4f}**, MRR **{best['mrr']:.4f}**, "
                f"NDCG@10 **{best['ndcgAt10']:.4f}**, mean freshness **{best['meanFreshness']:.4f}**)",
                f"- Evaluated **{calibration['evaluatedConfigs']}** configs over "
                f"**{calibration['evalCaseCount']}** eval cases / "
                f"**{calibration['memoryCount']}** active memories.",
                "",
                "| Decay | Half-life | Composite | MRR | NDCG@10 | Mean freshness |",
                "| --- | ---: | ---: | ---: | ---: | ---: |",
            ]
        )
        for row in calibration["sweep"][:10]:
            lines.append(
                f"| `{row['decayModel']}` | {row['halfLifeDays']}d | "
                f"{row['compositeScore']:.4f} | {row['mrr']:.4f} | "
                f"{row['ndcgAt10']:.4f} | {row['meanFreshness']:.4f} |"
            )
    if contradiction:
        lines.extend(
            [
                "",
                "## Contradiction Detection Precision",
                "",
                f"- Precision **{contradiction['precision']:.4f}** · Recall "
                f"**{contradiction['recall']:.4f}** · F1 **{contradiction['f1']:.4f}** "
                f"(TP {contradiction['truePositives']}, FP {contradiction['falsePositives']}, "
                f"FN {contradiction['falseNegatives']})",
            ]
        )
        for cand in contradiction.get("candidates", [])[:10]:
            lines.append(
                f"- `{cand['sourceId']}` ↔ `{cand['targetId']}` "
                f"(sim {cand['similarity']:.2f}, {'TP' if cand.get('isTruePositive') else 'FP'}): {cand['reason']}"
            )
        for missed in contradiction.get("missed", []):
            lines.append(f"- Missed ground-truth pair: `{missed[0]}` ↔ `{missed[1]}`")
    return "\n".join(lines) + "\n"
