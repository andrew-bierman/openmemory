"""Embedding geometry isotropy, Radovanovic k-NN hubness, All-but-the-Top repair, and vector quantization benchmark.

Pure Python 3.10+ offline ML module for exported OpenMemory graphs.
Nothing in ml/colab/ is bundled into the Cloudflare Workers runtime.

Capabilities:
1. `audit_embedding_isotropy_and_hubness(...)` — measures embedding-space cone
   collapse (mean pairwise cosine, top-PC energy concentration) and Radovanovic
   k-occurrence hubness skewness (anti-hubs vs super-hubs).
2. `apply_isotropy_whitening(...)` — mean-centering + All-but-the-Top principal
   component removal (Mu & Viswanath, ICLR 2018) with L2 re-normalization.
3. `benchmark_vector_quantization(...)` — compares `float32` (1x), `float16` (2x),
   `int8_sq` scalar quantization (4x), `binary_1bit` Hamming (32x), and
   `binary_rerank` (2-stage coarse binary + float32 rerank) on kNN recall, MRR,
   and NDCG@10 to pick the best storage/quality tier for Vectorize / SQLite.
4. `format_embedding_geometry_markdown(...)` — structured Markdown audit report.
"""

from __future__ import annotations

from collections import Counter
import math
from typing import Any, Mapping, Sequence

from openmemory_ml import (
    EvalCase,
    _active_memories,
    build_tfidf_embeddings,
    cosine_similarity,
    encode_memories,
)


def _l2_normalize(vec: Sequence[float]) -> list[float]:
    norm = math.sqrt(sum(v * v for v in vec))
    if norm <= 1e-12:
        return [0.0 for _ in vec]
    inv = 1.0 / norm
    return [float(v) * inv for v in vec]


def _top_pc(
    centered: Sequence[Sequence[float]],
    *,
    power_iters: int = 25,
) -> tuple[list[float], float]:
    """Deterministic power iteration returning (unit_pc, variance_sum) for centered matrix."""
    if not centered or not centered[0]:
        return [], 0.0
    dim = len(centered[0])
    # Deterministic initial vector (no RNG variance)
    w = [math.sin((i + 1) * 1.61803398875) + 0.5 for i in range(dim)]
    w = _l2_normalize(w)
    if all(abs(x) <= 1e-12 for x in w):
        w = [1.0 if i == 0 else 0.0 for i in range(dim)]

    for _ in range(max(1, int(power_iters))):
        nxt = [0.0] * dim
        for row in centered:
            dot = sum(a * b for a, b in zip(row, w))
            if abs(dot) <= 1e-15:
                continue
            for j, val in enumerate(row):
                nxt[j] += dot * val
        norm = math.sqrt(sum(v * v for v in nxt))
        if norm <= 1e-12:
            return [0.0] * dim, 0.0
        w = [v / norm for v in nxt]

    energy = sum(
        (sum(a * b for a, b in zip(row, w))) ** 2 for row in centered
    )
    return w, energy


def audit_embedding_isotropy_and_hubness(
    export_payload: Mapping[str, Any],
    *,
    embeddings: Mapping[str, Sequence[float]] | None = None,
    k: int = 5,
    max_nodes: int = 300,
) -> dict[str, Any]:
    """Audit embedding space isotropy, PC concentration, and k-NN hubness skewness."""
    payload = dict(export_payload)
    active = _active_memories(payload)
    by_id = {str(m["id"]): m for m in active}
    resolved = (
        {str(mid): list(vec) for mid, vec in embeddings.items()}
        if embeddings is not None
        else encode_memories(payload)
    )
    ids = sorted(mid for mid in by_id if mid in resolved and len(resolved[mid]) > 0)[
        : max(0, int(max_nodes))
    ]
    n = len(ids)
    if n < 2:
        return {
            "evaluatedNodes": n,
            "dimension": len(resolved[ids[0]]) if ids else 0,
            "k": int(k),
            "meanPairwiseCosine": 0.0,
            "stdPairwiseCosine": 0.0,
            "isotropyScore": 1.0,
            "topPcVarianceShare": 0.0,
            "hubnessSkewness": 0.0,
            "antiHubCount": 0,
            "antiHubRate": 0.0,
            "superHubs": [],
            "diagnosis": "insufficient_nodes",
        }

    unit_vecs = {mid: _l2_normalize(resolved[mid]) for mid in ids}
    dim = len(unit_vecs[ids[0]])
    eff_k = max(1, min(n - 1, int(k)))

    pair_cosines: list[float] = []
    knn_counts: Counter[str] = Counter({mid: 0 for mid in ids})
    sim_matrix: dict[str, list[tuple[float, str]]] = {mid: [] for mid in ids}

    for i in range(n):
        u = ids[i]
        vu = unit_vecs[u]
        for j in range(i + 1, n):
            v = ids[j]
            sim = cosine_similarity(vu, unit_vecs[v])
            pair_cosines.append(sim)
            sim_matrix[u].append((sim, v))
            sim_matrix[v].append((sim, u))

    for u in ids:
        neighbors = sorted(sim_matrix[u], key=lambda item: (-item[0], item[1]))[
            :eff_k
        ]
        for _, nb in neighbors:
            knn_counts[nb] += 1

    mean_cos = sum(pair_cosines) / len(pair_cosines)
    var_cos = sum((c - mean_cos) ** 2 for c in pair_cosines) / len(pair_cosines)
    std_cos = math.sqrt(max(0.0, var_cos))
    isotropy = max(0.0, min(1.0, 1.0 - max(0.0, mean_cos)))

    # Centered covariance top-1 principal component variance share
    mean_vec = [
        sum(unit_vecs[mid][j] for mid in ids) / n for j in range(dim)
    ]
    centered = [
        [unit_vecs[mid][j] - mean_vec[j] for j in range(dim)] for mid in ids
    ]
    total_var = sum(v * v for row in centered for v in row)
    _, pc1_energy = _top_pc(centered)
    top_pc_share = (pc1_energy / total_var) if total_var > 1e-12 else 0.0

    # Radovanovic k-occurrence hubness skewness
    counts = [float(knn_counts[mid]) for mid in ids]
    mu_k = sum(counts) / n
    var_k = sum((c - mu_k) ** 2 for c in counts) / n
    std_k = math.sqrt(max(0.0, var_k))
    if std_k > 1e-9:
        skewness = sum(((c - mu_k) / std_k) ** 3 for c in counts) / n
    else:
        skewness = 0.0

    anti_hubs = sum(1 for mid in ids if knn_counts[mid] == 0)
    super_threshold = max(eff_k * 2, int(math.ceil(0.35 * (n - 1))))
    super_hubs = [
        {
            "memoryId": mid,
            "kOccurrences": int(knn_counts[mid]),
            "shareOfQueries": round(knn_counts[mid] / (n - 1), 4),
            "preview": str(by_id[mid].get("content", "")).strip()[:88],
        }
        for mid in sorted(ids, key=lambda x: (-knn_counts[x], x))
        if knn_counts[mid] >= super_threshold
    ][:10]

    if mean_cos >= 0.45 or top_pc_share >= 0.55:
        diagnosis = "anisotropic_cone_collapse"
    elif skewness >= 1.25 and super_hubs:
        diagnosis = "hubness_skewed"
    else:
        diagnosis = "healthy_isotropic"

    return {
        "evaluatedNodes": n,
        "dimension": dim,
        "k": eff_k,
        "meanPairwiseCosine": round(mean_cos, 4),
        "stdPairwiseCosine": round(std_cos, 4),
        "isotropyScore": round(isotropy, 4),
        "topPcVarianceShare": round(top_pc_share, 4),
        "hubnessSkewness": round(skewness, 4),
        "antiHubCount": anti_hubs,
        "antiHubRate": round(anti_hubs / n, 4),
        "superHubs": super_hubs,
        "diagnosis": diagnosis,
    }


def apply_isotropy_whitening(
    embeddings: Mapping[str, Sequence[float]],
    *,
    remove_top_pcs: int = 1,
    power_iters: int = 25,
) -> dict[str, list[float]]:
    """Apply mean-centering and All-but-the-Top PC removal to repair embedding anisotropy."""
    ids = sorted(k for k, v in embeddings.items() if len(v) > 0)
    if not ids:
        return {}
    dim = len(embeddings[ids[0]])
    n = len(ids)

    unit_rows = [_l2_normalize(embeddings[mid]) for mid in ids]
    mean_vec = [sum(row[j] for row in unit_rows) / n for j in range(dim)]
    working = [
        [row[j] - mean_vec[j] for j in range(dim)] for row in unit_rows
    ]

    pcs_to_drop = max(0, min(int(remove_top_pcs), max(0, dim - 1), max(0, n - 1)))
    for _ in range(pcs_to_drop):
        pc, energy = _top_pc(working, power_iters=power_iters)
        if energy <= 1e-12:
            break
        for row in working:
            proj = sum(a * b for a, b in zip(row, pc))
            for j in range(dim):
                row[j] -= proj * pc[j]

    return {
        mid: _l2_normalize(working[idx]) for idx, mid in enumerate(ids)
    }


def _quantize_float16(vec: Sequence[float]) -> list[float]:
    """Simulate IEEE-754 binary16 mantissa/range precision in pure Python."""
    out: list[float] = []
    for x in vec:
        val = float(x)
        if val == 0.0:
            out.append(0.0)
            continue
        sign = -1.0 if val < 0 else 1.0
        ax = min(65504.0, abs(val))
        if ax < 6.1035e-5:
            out.append(0.0)
            continue
        exp = math.floor(math.log2(ax))
        mant = ax / (2.0**exp)
        # 10 mantissa bits -> 1024 steps on [1, 2)
        q_mant = round((mant - 1.0) * 1024.0) / 1024.0 + 1.0
        out.append(sign * q_mant * (2.0**exp))
    return out


def _fit_sq8_bounds(
    vectors: Sequence[Sequence[float]],
) -> tuple[list[float], list[float]]:
    if not vectors or not vectors[0]:
        return [], []
    dim = len(vectors[0])
    mins = [min(row[j] for row in vectors) for j in range(dim)]
    maxs = [max(row[j] for row in vectors) for j in range(dim)]
    return mins, maxs


def _quantize_sq8(
    vec: Sequence[float],
    mins: Sequence[float],
    maxs: Sequence[float],
) -> list[float]:
    out: list[float] = []
    for val, lo, hi in zip(vec, mins, maxs):
        span = hi - lo
        if span <= 1e-12:
            out.append(lo)
            continue
        clamped = max(lo, min(hi, float(val)))
        code = round(((clamped - lo) / span) * 255.0)
        out.append(lo + (code / 255.0) * span)
    return out


def _binarize_vec(vec: Sequence[float], mean_vec: Sequence[float]) -> list[int]:
    return [1 if float(v) >= m else 0 for v, m in zip(vec, mean_vec)]


def _hamming_similarity(a: Sequence[int], b: Sequence[int]) -> float:
    if not a:
        return 0.0
    matches = sum(1 for x, y in zip(a, b) if x == y)
    return matches / len(a)


def _rank_metrics(
    ranked_ids: Sequence[str],
    expected_ids: Sequence[str],
) -> tuple[float, float]:
    rel = set(expected_ids)
    if not rel:
        return 0.0, 0.0
    rr = 0.0
    for idx, mid in enumerate(ranked_ids, start=1):
        if mid in rel:
            rr = 1.0 / idx
            break
    dcg = 0.0
    for idx, mid in enumerate(ranked_ids[:10], start=1):
        if mid in rel:
            dcg += 1.0 / math.log2(idx + 1)
    idcg = sum(1.0 / math.log2(i + 1) for i in range(1, min(10, len(rel)) + 1))
    ndcg = (dcg / idcg) if idcg > 0 else 0.0
    return rr, ndcg


def benchmark_vector_quantization(
    export_payload: Mapping[str, Any],
    eval_cases: Sequence[EvalCase],
    *,
    embeddings: Mapping[str, Sequence[float]] | None = None,
    query_embeddings: Mapping[str, Sequence[float]] | None = None,
    top_k: int = 5,
    rerank_oversample: int = 4,
    max_acceptable_mrr_drop: float = 0.02,
) -> dict[str, Any]:
    """Benchmark Float32 vs Float16 vs Int8 SQ vs 1-bit Binary vs Binary+Float32 Rerank."""
    payload = dict(export_payload)
    memories = _active_memories(payload)
    ids = sorted(str(m["id"]) for m in memories)
    if not ids or not eval_cases:
        return {
            "dimension": 0,
            "memoryCount": len(ids),
            "evalCaseCount": len(eval_cases),
            "recommendedTier": "float32",
            "tiers": {},
        }

    if embeddings is not None and query_embeddings is not None:
        raw_mem = {str(k): _l2_normalize(v) for k, v in embeddings.items() if str(k) in set(ids)}
        raw_q = {str(k): _l2_normalize(v) for k, v in query_embeddings.items()}
    else:
        tfidf_mem, tfidf_q = build_tfidf_embeddings(
            memories, [c.query for c in eval_cases]
        )
        raw_mem = (
            {str(k): _l2_normalize(v) for k, v in embeddings.items()}
            if embeddings is not None
            else {k: _l2_normalize(v) for k, v in tfidf_mem.items()}
        )
        raw_q = (
            {str(k): _l2_normalize(v) for k, v in query_embeddings.items()}
            if query_embeddings is not None
            else {k: _l2_normalize(v) for k, v in tfidf_q.items()}
        )

    valid_ids = [mid for mid in ids if mid in raw_mem and len(raw_mem[mid]) > 0]
    if not valid_ids:
        return {
            "dimension": 0,
            "memoryCount": 0,
            "evalCaseCount": len(eval_cases),
            "recommendedTier": "float32",
            "tiers": {},
        }

    dim = len(raw_mem[valid_ids[0]])
    eff_k = max(1, min(len(valid_ids), int(top_k)))
    oversample_k = max(eff_k, min(len(valid_ids), eff_k * max(2, int(rerank_oversample))))

    # Precompute quantized corpus representations
    fp16_mem = {mid: _quantize_float16(raw_mem[mid]) for mid in valid_ids}
    mins, maxs = _fit_sq8_bounds([raw_mem[mid] for mid in valid_ids])
    sq8_mem = {mid: _quantize_sq8(raw_mem[mid], mins, maxs) for mid in valid_ids}
    mean_vec = [
        sum(raw_mem[mid][j] for mid in valid_ids) / len(valid_ids)
        for j in range(dim)
    ]
    bin_mem = {mid: _binarize_vec(raw_mem[mid], mean_vec) for mid in valid_ids}

    tier_specs = (
        ("float32", 32, 1.0),
        ("float16", 16, 2.0),
        ("int8_sq", 8, 4.0),
        ("binary_1bit", 1, 32.0),
        ("binary_rerank", 1, 32.0),
    )
    accum: dict[str, dict[str, float]] = {
        name: {"mrr": 0.0, "ndcg": 0.0, "overlap": 0.0} for name, _, _ in tier_specs
    }

    for case in eval_cases:
        qv = raw_q.get(case.query)
        if not qv:
            continue
        qv_fp16 = _quantize_float16(qv)
        qv_sq8 = _quantize_sq8(qv, mins, maxs)
        qv_bin = _binarize_vec(qv, mean_vec)

        rank_f32 = [
            mid
            for _, mid in sorted(
                ((cosine_similarity(qv, raw_mem[mid]), mid) for mid in valid_ids),
                key=lambda item: (-item[0], item[1]),
            )
        ]
        f32_top_set = set(rank_f32[:eff_k])

        rank_fp16 = [
            mid
            for _, mid in sorted(
                ((cosine_similarity(qv_fp16, fp16_mem[mid]), mid) for mid in valid_ids),
                key=lambda item: (-item[0], item[1]),
            )
        ]
        rank_sq8 = [
            mid
            for _, mid in sorted(
                ((cosine_similarity(qv_sq8, sq8_mem[mid]), mid) for mid in valid_ids),
                key=lambda item: (-item[0], item[1]),
            )
        ]
        rank_bin = [
            mid
            for _, mid in sorted(
                ((_hamming_similarity(qv_bin, bin_mem[mid]), mid) for mid in valid_ids),
                key=lambda item: (-item[0], item[1]),
            )
        ]
        coarse_pool = rank_bin[:oversample_k]
        coarse_set = set(coarse_pool)
        reranked_head = [
            mid
            for _, mid in sorted(
                ((cosine_similarity(qv, raw_mem[mid]), mid) for mid in coarse_pool),
                key=lambda item: (-item[0], item[1]),
            )
        ]
        rank_bin_rerank = reranked_head + [
            mid for mid in rank_bin if mid not in coarse_set
        ]

        rankings = {
            "float32": rank_f32,
            "float16": rank_fp16,
            "int8_sq": rank_sq8,
            "binary_1bit": rank_bin,
            "binary_rerank": rank_bin_rerank,
        }
        for name, ranked in rankings.items():
            rr, ndcg = _rank_metrics(ranked, case.expected_ids)
            overlap = len(set(ranked[:eff_k]) & f32_top_set) / eff_k
            accum[name]["mrr"] += rr
            accum[name]["ndcg"] += ndcg
            accum[name]["overlap"] += overlap

    q_count = max(1, len(eval_cases))
    base_mrr = accum["float32"]["mrr"] / q_count
    tiers_out: dict[str, dict[str, Any]] = {}
    for name, bits, ratio in tier_specs:
        mrr = accum[name]["mrr"] / q_count
        ndcg = accum[name]["ndcg"] / q_count
        overlap = accum[name]["overlap"] / q_count
        bytes_per_vec = round((dim * bits) / 8.0, 2)
        tiers_out[name] = {
            "bitsPerDim": bits,
            "compressionRatio": ratio,
            "bytesPerVector": bytes_per_vec,
            "knnOverlapAtK": round(overlap, 4),
            "mrr": round(mrr, 4),
            "ndcgAt10": round(ndcg, 4),
            "mrrDeltaVsFloat32": round(mrr - base_mrr, 4),
        }

    # Recommend highest-compression tier staying within max_acceptable_mrr_drop
    recommended = "float32"
    for candidate in ("binary_1bit", "binary_rerank", "int8_sq", "float16", "float32"):
        if tiers_out[candidate]["mrrDeltaVsFloat32"] >= -abs(max_acceptable_mrr_drop):
            recommended = candidate
            break

    return {
        "dimension": dim,
        "memoryCount": len(valid_ids),
        "evalCaseCount": len(eval_cases),
        "topK": eff_k,
        "recommendedTier": recommended,
        "tiers": tiers_out,
    }


def format_embedding_geometry_markdown(
    isotropy_before: Mapping[str, Any],
    isotropy_after: Mapping[str, Any] | None,
    quant_report: Mapping[str, Any],
) -> str:
    """Format embedding isotropy, hubness repair, and quantization benchmark as Markdown."""
    lines = [
        "# OpenMemory Embedding Geometry & Quantization Audit",
        "",
        "## 1. Embedding Space Isotropy & Hubness",
        "",
        f"- Raw space (`{isotropy_before.get('diagnosis', 'unknown')}`): "
        f"isotropy **{float(isotropy_before.get('isotropyScore', 0.0)):.4f}**, "
        f"mean cosine **{float(isotropy_before.get('meanPairwiseCosine', 0.0)):.4f}**, "
        f"top-PC variance **{float(isotropy_before.get('topPcVarianceShare', 0.0)) * 100:.1f}%**, "
        f"hubness skew **{float(isotropy_before.get('hubnessSkewness', 0.0)):.3f}**, "
        f"anti-hubs **{int(isotropy_before.get('antiHubCount', 0))}**",
    ]
    if isotropy_after is not None:
        iso_delta = float(isotropy_after.get("isotropyScore", 0.0)) - float(
            isotropy_before.get("isotropyScore", 0.0)
        )
        lines.append(
            f"- After All-but-the-Top whitening (`{isotropy_after.get('diagnosis', 'unknown')}`): "
            f"isotropy **{float(isotropy_after.get('isotropyScore', 0.0)):.4f}** (`{iso_delta:+.4f}`), "
            f"mean cosine **{float(isotropy_after.get('meanPairwiseCosine', 0.0)):.4f}**, "
            f"hubness skew **{float(isotropy_after.get('hubnessSkewness', 0.0)):.3f}**"
        )

    lines.extend(
        [
            "",
            "## 2. Vector Quantization Storage vs Retrieval Benchmark",
            "",
            f"- Recommended tier: **`{quant_report.get('recommendedTier', 'float32')}`** "
            f"(dim={int(quant_report.get('dimension', 0))}, "
            f"memories={int(quant_report.get('memoryCount', 0))})",
            "",
            "| Tier | Compression | Bytes/Vec | kNN Overlap | MRR | Delta vs FP32 | NDCG@10 |",
            "|---|---:|---:|---:|---:|---:|---:|",
        ]
    )
    for tier_name, stats in (quant_report.get("tiers") or {}).items():
        lines.append(
            f"| `{tier_name}` | {float(stats['compressionRatio']):.0f}x | "
            f"{float(stats['bytesPerVector']):.1f} | {float(stats['knnOverlapAtK']):.4f} | "
            f"{float(stats['mrr']):.4f} | {float(stats['mrrDeltaVsFloat32']):+.4f} | "
            f"{float(stats['ndcgAt10']):.4f} |"
        )

    return "\n".join(lines) + "\n"
