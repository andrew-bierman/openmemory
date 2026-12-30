"""Memory anomaly detection, cross-cluster bridge discovery, tag hygiene, and round-trip contract verification.

Pure Python 3.10+ offline ML companion module for exported OpenMemory graphs.
Nothing in ml/colab/ is bundled into the Cloudflare Workers runtime.
"""

from __future__ import annotations

from collections import Counter, defaultdict
from datetime import datetime, timezone
import json
import re
from typing import Any, Mapping, Sequence

from openmemory_health import compute_pagerank_centrality
from openmemory_ml import (
    _active_memories,
    _parse_timestamp,
    cosine_similarity,
    discover_latent_edges_and_communities,
    encode_memories,
    export_colab_patch,
    tokenize,
)
from openmemory_temporal import audit_patch_quality, build_stratified_eval_suite


def _levenshtein(a: str, b: str) -> int:
    if a == b:
        return 0
    if not a:
        return len(b)
    if not b:
        return len(a)
    if len(a) < len(b):
        a, b = b, a
    prev = list(range(len(b) + 1))
    for i, ch_a in enumerate(a, start=1):
        cur = [i]
        for j, ch_b in enumerate(b, start=1):
            cost = 0 if ch_a == ch_b else 1
            cur.append(min(cur[j - 1] + 1, prev[j] + 1, prev[j - 1] + cost))
        prev = cur
    return prev[-1]


def _canonical_tag_key(tag: str) -> str:
    return re.sub(r"[\s_-]+", "", tag.strip().lower())


def detect_tag_taxonomy_drift(
    export_payload: dict[str, Any],
    *,
    max_edit_distance: int = 1,
) -> list[dict[str, Any]]:
    """Surface near-duplicate tags (case, separator, plural, typo drift) with canonical suggestions."""
    counts: Counter[str] = Counter()
    for mem in _active_memories(export_payload):
        for raw in mem.get("tags") or []:
            tag = str(raw).strip()
            if tag:
                counts[tag] += 1

    tags = sorted(counts.keys(), key=lambda t: (-counts[t], t.lower(), t))
    if len(tags) < 2:
        return []

    seen_pairs: set[tuple[str, str]] = set()
    suggestions: list[dict[str, Any]] = []

    for i, left in enumerate(tags):
        l_key = _canonical_tag_key(left)
        l_low = left.lower()
        for right in tags[i + 1 :]:
            pair = (min(left, right), max(left, right))
            if pair in seen_pairs:
                continue
            r_key = _canonical_tag_key(right)
            r_low = right.lower()

            reason: str | None = None
            if l_low == r_low:
                reason = "case variant"
            elif l_key == r_key and l_key:
                reason = "separator variant"
            elif l_low + "s" == r_low or r_low + "s" == l_low:
                reason = "singular/plural variant"
            elif (
                len(l_key) >= 4
                and len(r_key) >= 4
                and abs(len(l_key) - len(r_key)) <= max_edit_distance
                and _levenshtein(l_key, r_key) <= max_edit_distance
            ):
                reason = "near-duplicate spelling"

            if not reason:
                continue

            seen_pairs.add(pair)
            # Prefer higher-frequency tag (tie-break lowercase / shorter)
            canonical, alias = (
                (left, right)
                if (counts[left], left == l_low, -len(left))
                >= (counts[right], right == r_low, -len(right))
                else (right, left)
            )
            suggestions.append(
                {
                    "canonical": canonical,
                    "alias": alias,
                    "canonicalCount": counts[canonical],
                    "aliasCount": counts[alias],
                    "reason": reason,
                }
            )

    suggestions.sort(
        key=lambda row: (-(row["canonicalCount"] + row["aliasCount"]), row["canonical"], row["alias"])
    )
    return suggestions


def discover_cross_cluster_bridges(
    export_payload: dict[str, Any],
    *,
    embeddings: Mapping[str, Sequence[float]] | None = None,
    min_similarity: float = 0.15,
    max_bridges: int = 10,
) -> list[dict[str, Any]]:
    """Find the strongest semantic boundary bridges linking disconnected graph components."""
    active = _active_memories(export_payload)
    if len(active) < 2:
        return []
    resolved = (
        dict(embeddings) if embeddings is not None else encode_memories(export_payload)
    )
    latent = discover_latent_edges_and_communities(
        export_payload, resolved, top_k=2, min_similarity=0.99
    )
    components = [c for c in latent["communities"] if len(c) >= 1]
    if len(components) < 2:
        return []

    existing_pairs: set[tuple[str, str]] = set()
    for edge in export_payload.get("edges", []):
        s, t = str(edge.get("sourceId", "")), str(edge.get("targetId", ""))
        existing_pairs.add((min(s, t), max(s, t)))

    bridges: list[dict[str, Any]] = []
    for i, comp_a in enumerate(components):
        for j, comp_b in enumerate(components[i + 1 :], start=i + 1):
            best_sim = -1.0
            best_pair: tuple[str, str] | None = None
            for u in comp_a:
                uvec = resolved.get(u)
                if not uvec:
                    continue
                for v in comp_b:
                    if (min(u, v), max(u, v)) in existing_pairs:
                        continue
                    vvec = resolved.get(v)
                    if not vvec:
                        continue
                    sim = cosine_similarity(uvec, vvec)
                    if sim > best_sim:
                        best_sim = sim
                        best_pair = (min(u, v), max(u, v))
            if best_pair and best_sim >= min_similarity:
                bridges.append(
                    {
                        "sourceId": best_pair[0],
                        "targetId": best_pair[1],
                        "relationship": "relates_to",
                        "similarity": round(best_sim, 4),
                        "weight": round(min(0.85, max(0.5, best_sim)), 4),
                        "componentAIndex": i,
                        "componentBIndex": j,
                        "componentASize": len(comp_a),
                        "componentBSize": len(comp_b),
                    }
                )

    bridges.sort(
        key=lambda row: (-row["similarity"], row["sourceId"], row["targetId"])
    )
    return bridges[: max(1, max_bridges)]


def detect_memory_anomalies(
    export_payload: dict[str, Any],
    *,
    embeddings: Mapping[str, Sequence[float]] | None = None,
    now: datetime | None = None,
    outlier_threshold: float = 0.12,
    stub_min_tokens: int = 4,
    bloat_max_tokens: int = 250,
    stale_hub_days: int = 120,
) -> dict[str, Any]:
    """Detect semantic outliers, stub/bloat length anomalies, stale PageRank hubs, and tag drift."""
    active = _active_memories(export_payload)
    ref_now = now or datetime.now(timezone.utc)
    if not active:
        return {
            "semanticOutliers": [],
            "stubMemories": [],
            "bloatedMemories": [],
            "staleHubs": [],
            "tagNormalizations": [],
            "suggestedBridges": [],
            "anomalyCount": 0,
        }

    resolved = (
        dict(embeddings) if embeddings is not None else encode_memories(export_payload)
    )
    by_id = {str(m["id"]): m for m in active}
    active_ids = list(by_id.keys())

    semantic_outliers: list[dict[str, Any]] = []
    stub_memories: list[dict[str, Any]] = []
    bloated_memories: list[dict[str, Any]] = []

    for mem in active:
        mid = str(mem["id"])
        content = str(mem.get("content", "")).strip()
        tok_count = len(tokenize(content))
        preview = content if len(content) <= 96 else f"{content[:93]}..."

        if tok_count < stub_min_tokens:
            stub_memories.append(
                {
                    "memoryId": mid,
                    "tokenCount": tok_count,
                    "type": str(mem.get("type", "fact")),
                    "preview": preview,
                }
            )
        elif tok_count > bloat_max_tokens:
            bloated_memories.append(
                {
                    "memoryId": mid,
                    "tokenCount": tok_count,
                    "type": str(mem.get("type", "fact")),
                    "preview": preview,
                }
            )

        vec = resolved.get(mid)
        if vec and len(active) > 1:
            max_sim = max(
                (
                    cosine_similarity(vec, resolved[oid])
                    for oid in active_ids
                    if oid != mid and oid in resolved
                ),
                default=0.0,
            )
            if max_sim < outlier_threshold:
                semantic_outliers.append(
                    {
                        "memoryId": mid,
                        "maxNeighborSimilarity": round(max_sim, 4),
                        "type": str(mem.get("type", "fact")),
                        "preview": preview,
                    }
                )

    semantic_outliers.sort(
        key=lambda row: (row["maxNeighborSimilarity"], row["memoryId"])
    )
    stub_memories.sort(key=lambda row: (row["tokenCount"], row["memoryId"]))
    bloated_memories.sort(key=lambda row: (-row["tokenCount"], row["memoryId"]))

    # Stale high-centrality hubs (degree >= 2 and older than stale_hub_days)
    pr_rows = compute_pagerank_centrality(
        active_ids, export_payload.get("edges", [])
    )
    stale_hubs: list[dict[str, Any]] = []
    for row in pr_rows:
        if row["degree"] < 2:
            continue
        mem = by_id[row["memoryId"]]
        dt = _parse_timestamp(mem.get("updatedAt") or mem.get("createdAt"))
        if dt is None:
            continue
        age_days = max(0.0, (ref_now - dt).total_seconds() / 86400.0)
        if age_days >= stale_hub_days:
            content = str(mem.get("content", "")).strip()
            stale_hubs.append(
                {
                    "memoryId": row["memoryId"],
                    "pagerank": row["pagerank"],
                    "degree": row["degree"],
                    "ageDays": round(age_days, 1),
                    "type": str(mem.get("type", "fact")),
                    "preview": content if len(content) <= 96 else f"{content[:93]}...",
                }
            )

    tag_normalizations = detect_tag_taxonomy_drift(export_payload)
    suggested_bridges = discover_cross_cluster_bridges(
        export_payload, embeddings=resolved
    )

    total = (
        len(semantic_outliers)
        + len(stub_memories)
        + len(bloated_memories)
        + len(stale_hubs)
        + len(tag_normalizations)
    )
    return {
        "semanticOutliers": semantic_outliers,
        "stubMemories": stub_memories,
        "bloatedMemories": bloated_memories,
        "staleHubs": stale_hubs,
        "tagNormalizations": tag_normalizations,
        "suggestedBridges": suggested_bridges,
        "anomalyCount": total,
    }


def verify_patch_roundtrip_contract(
    export_payload: dict[str, Any],
    *,
    now: datetime | None = None,
) -> dict[str, Any]:
    """Run full pipeline -> JSON serialize -> deserialize -> assert CLI & Web Lab Studio contract."""
    ref_now = now or datetime.now(timezone.utc)
    eval_suite = build_stratified_eval_suite(export_payload, max_cases=10, now=ref_now)
    patch = export_colab_patch(
        export_payload,
        eval_cases=eval_suite,
        cluster_threshold=0.50,
        duplicate_threshold=0.82,
        contradiction_threshold=0.40,
        min_edge_similarity=0.40,
        now=ref_now,
    )
    raw_json = json.dumps(patch)
    decoded = json.loads(raw_json)
    audit = audit_patch_quality(export_payload, decoded)

    contract_checks: list[tuple[str, bool]] = [
        ("version_is_1", decoded.get("version") == 1),
        ("bulk_edges_array", isinstance((decoded.get("bulkEdgesPayload") or {}).get("edges"), list)),
        ("review_queue_present", isinstance(decoded.get("reviewQueue"), dict)),
        ("cluster_summaries_list", isinstance(decoded.get("clusterSummaries"), list)),
        ("projections_dict", isinstance(decoded.get("projections"), dict)),
        (
            "projections_2d_coords",
            all(
                isinstance(coords, list) and len(coords) == 2
                for coords in (decoded.get("projections") or {}).values()
            ),
        ),
        ("eval_report_leaderboard", isinstance((decoded.get("evalReport") or {}).get("leaderboard"), list)),
        (
            "eval_report_age_buckets",
            isinstance(
                ((decoded.get("evalReport") or {}).get("decayComparison") or {}).get("ageBuckets"),
                dict,
            ),
        ),
        ("audit_valid", bool(audit["valid"])),
    ]
    failed = [name for name, passed in contract_checks if not passed]
    return {
        "ok": len(failed) == 0,
        "failedChecks": failed,
        "serializedBytes": len(raw_json.encode("utf-8")),
        "edgeCount": len(decoded["bulkEdgesPayload"]["edges"]),
        "projectionCount": len(decoded["projections"]),
        "clusterCount": len(decoded["clusterSummaries"]),
        "orphanImpact": audit["orphanImpact"],
    }


def format_anomalies_markdown(report: Mapping[str, Any]) -> str:
    """Render anomaly detection, tag hygiene, and bridge suggestions as Markdown."""
    lines = [
        "# OpenMemory Anomaly & Tag Hygiene Report",
        "",
        f"- Total anomalies flagged: **{report.get('anomalyCount', 0)}**",
        f"- Semantic outliers: **{len(report.get('semanticOutliers', []))}** · "
        f"Stubs: **{len(report.get('stubMemories', []))}** · "
        f"Bloated: **{len(report.get('bloatedMemories', []))}** · "
        f"Stale hubs: **{len(report.get('staleHubs', []))}**",
        f"- Tag normalization suggestions: **{len(report.get('tagNormalizations', []))}** · "
        f"Cross-cluster bridges: **{len(report.get('suggestedBridges', []))}**",
    ]
    if report.get("tagNormalizations"):
        lines.extend(
            [
                "",
                "## Tag Taxonomy Normalizations",
                "",
                "| Alias | Canonical | Reason |",
                "| --- | --- | --- |",
            ]
        )
        for item in report["tagNormalizations"][:10]:
            lines.append(
                f"| `{item['alias']}` ({item['aliasCount']}) | `{item['canonical']}` ({item['canonicalCount']}) | {item['reason']} |"
            )

    if report.get("suggestedBridges"):
        lines.extend(
            [
                "",
                "## Suggested Cross-Cluster Bridges",
                "",
                "| Source | Target | Similarity | Components |",
                "| --- | --- | ---: | --- |",
            ]
        )
        for b in report["suggestedBridges"][:10]:
            lines.append(
                f"| `{b['sourceId']}` | `{b['targetId']}` | {b['similarity']:.2f} | "
                f"C{b['componentAIndex']}({b['componentASize']}) ↔ C{b['componentBIndex']}({b['componentBSize']}) |"
            )

    return "\n".join(lines) + "\n"
