"""Zero-dependency standalone interactive HTML5/SVG report exporter for OpenMemory Colab ML.

Transforms an OpenMemory `GraphExportPayload` plus Colab ML analysis outputs
(`ColabPatchPayload`, graph health scorecard, Tarjan resilience audit, anomaly
audit, and temporal decay curves) into a single self-contained offline HTML5
report with:

- Executive Health & Resilience KPI scorecard and recommendations
- Interactive 2D semantic cluster map (SVG + live search, cluster filter pills,
  edge layer toggles, and click-to-inspect node details)
- Multi-type temporal decay curves inline SVG chart
- Retrieval & auto-tune leaderboard table
- Actionable review tables (suggested edges, merge/contradiction candidates,
  top PageRank hubs, and anomalies) plus 1-click Colab Patch JSON download

All user-controlled fields are strictly escaped for both HTML and embedded
`<script type="application/json">` contexts.
"""

from __future__ import annotations

from collections import Counter
from datetime import datetime, timezone
import html
import json
from pathlib import Path
from typing import Any, Mapping

from openmemory_anomalies import detect_memory_anomalies
from openmemory_health import analyze_graph_health, compute_pagerank_centrality
from openmemory_link_prediction import analyze_graph_resilience
from openmemory_ml import (
    compute_embedding_projection,
    encode_memories,
    export_colab_patch,
    simulate_decay_curves,
)

CLUSTER_PALETTE: tuple[str, ...] = (
    "#38bdf8",  # sky
    "#a78bfa",  # violet
    "#34d399",  # emerald
    "#fbbf24",  # amber
    "#f472b6",  # pink
    "#fb7185",  # rose
    "#60a5fa",  # blue
    "#2dd4bf",  # teal
    "#f97316",  # orange
    "#c084fc",  # purple
)

DECAY_TYPE_COLORS: Mapping[str, str] = {
    "fact": "#38bdf8",
    "preference": "#a78bfa",
    "procedure": "#34d399",
    "insight": "#fbbf24",
    "episode": "#f472b6",
    "goal": "#fb7185",
    "decision": "#2dd4bf",
    "event": "#f97316",
}


def _esc(value: Any) -> str:
    """HTML-escape any value with quotes escaped."""
    return html.escape("" if value is None else str(value), quote=True)


def _safe_json_for_script(data: Any) -> str:
    """Serialize JSON safely for embedding inside an HTML <script> element."""
    raw = json.dumps(data, ensure_ascii=False, separators=(",", ":"))
    return (
        raw.replace("&", "\\u0026")
        .replace("<", "\\u003c")
        .replace(">", "\\u003e")
        .replace("\u2028", "\\u2028")
        .replace("\u2029", "\\u2029")
    )


def _active_memories(export_payload: Mapping[str, Any]) -> list[dict[str, Any]]:
    memories = export_payload.get("memories") or []
    return [
        m
        for m in memories
        if not m.get("deletedAt") and m.get("isLatest", True) is not False
    ]


def _health_grade(score: float) -> str:
    if score >= 90:
        return "A"
    if score >= 80:
        return "B"
    if score >= 70:
        return "C"
    if score >= 60:
        return "D"
    return "F"


def build_report_bundle(
    export_payload: Mapping[str, Any],
    *,
    patch: Mapping[str, Any] | None = None,
    health: Mapping[str, Any] | None = None,
    resilience: Mapping[str, Any] | None = None,
    anomalies: Mapping[str, Any] | None = None,
    title: str = "OpenMemory ML Diagnostic Report",
    now: datetime | None = None,
) -> dict[str, Any]:
    """Assemble a normalized, serializable data bundle for interactive HTML export."""
    payload_dict = dict(export_payload)
    ref_now = now or datetime.now(timezone.utc)
    active = _active_memories(payload_dict)
    by_id = {str(m["id"]): m for m in active}
    active_ids = sorted(by_id.keys())

    embeddings = encode_memories(payload_dict) if active else {}
    resolved_patch = (
        dict(patch)
        if patch is not None
        else export_colab_patch(
            payload_dict,
            embeddings=embeddings,
            auto_eval=len(active) >= 4,
            now=ref_now,
        )
    )
    resolved_health = (
        dict(health)
        if health is not None
        else analyze_graph_health(payload_dict, now=ref_now)
    )
    resolved_resilience = (
        dict(resilience)
        if resilience is not None
        else analyze_graph_resilience(payload_dict, embeddings=embeddings)
    )
    resolved_anomalies = (
        dict(anomalies)
        if anomalies is not None
        else detect_memory_anomalies(
            payload_dict, embeddings=embeddings, now=ref_now
        )
    )

    # Projection coordinates (reuse patch projections when complete, else compute)
    raw_proj = resolved_patch.get("projections") or {}
    if active and not all(mid in raw_proj for mid in active_ids):
        computed_proj = compute_embedding_projection(embeddings)
        proj_map: dict[str, list[float]] = {
            mid: [
                float(raw_proj[mid][0]),
                float(raw_proj[mid][1]),
            ]
            if mid in raw_proj and len(raw_proj[mid]) >= 2
            else [
                float(computed_proj.get(mid, (0.0, 0.0))[0]),
                float(computed_proj.get(mid, (0.0, 0.0))[1]),
            ]
            for mid in active_ids
        }
    else:
        proj_map = {
            mid: [float(raw_proj[mid][0]), float(raw_proj[mid][1])]
            if mid in raw_proj and len(raw_proj[mid]) >= 2
            else [0.0, 0.0]
            for mid in active_ids
        }

    # Cluster assignment & deterministic colors
    cluster_summaries = list(resolved_patch.get("clusterSummaries") or [])
    node_cluster: dict[str, tuple[str, str, str]] = {}
    clusters_meta: list[dict[str, Any]] = []
    for idx, summary in enumerate(cluster_summaries):
        cid = str(summary.get("clusterId") or f"cluster_{idx + 1:02d}")
        label = str(summary.get("label") or cid)
        color = CLUSTER_PALETTE[idx % len(CLUSTER_PALETTE)]
        members = [str(m) for m in (summary.get("memberIds") or [])]
        clusters_meta.append(
            {
                "clusterId": cid,
                "label": label,
                "color": color,
                "size": int(summary.get("size") or len(members)),
                "cohesion": float(summary.get("cohesion") or 0.0),
                "dominantType": str(summary.get("dominantType") or "fact"),
            }
        )
        for mid in members:
            node_cluster[mid] = (cid, label, color)

    # Active edges, degrees, PageRank, articulation points, bridges
    raw_edges = payload_dict.get("edges") or []
    existing_edges: list[dict[str, Any]] = []
    degree: Counter[str] = Counter()
    for edge in raw_edges:
        src = str(edge.get("sourceId", ""))
        dst = str(edge.get("targetId", ""))
        if src != dst and src in by_id and dst in by_id:
            existing_edges.append(
                {
                    "sourceId": src,
                    "targetId": dst,
                    "relationship": str(edge.get("relationship") or "relates_to"),
                    "weight": round(float(edge.get("weight", 0.7)), 3),
                }
            )
            degree[src] += 1
            degree[dst] += 1

    pr_rows = compute_pagerank_centrality(active_ids, existing_edges)
    pr_by_id = {row["memoryId"]: row["pagerank"] for row in pr_rows}
    articulation_ids = {
        str(row["memoryId"])
        for row in (resolved_resilience.get("articulationPoints") or [])
    }

    bridge_edges = [
        {
            "sourceId": str(row["sourceId"]),
            "targetId": str(row["targetId"]),
            "similarity": round(float(row.get("semanticSimilarity", 0.0)), 4),
        }
        for row in (resolved_resilience.get("bridgeEdges") or [])
        if str(row.get("sourceId", "")) in by_id
        and str(row.get("targetId", "")) in by_id
    ]

    suggested_edges = [
        {
            "sourceId": str(edge["sourceId"]),
            "targetId": str(edge["targetId"]),
            "relationship": str(edge.get("relationship") or "relates_to"),
            "weight": round(float(edge.get("weight", 0.75)), 3),
        }
        for edge in (
            (resolved_patch.get("bulkEdgesPayload") or {}).get("edges") or []
        )
        if str(edge.get("sourceId", "")) in by_id
        and str(edge.get("targetId", "")) in by_id
    ]

    points: list[dict[str, Any]] = []
    for mid in active_ids:
        mem = by_id[mid]
        cid, clabel, ccolor = node_cluster.get(
            mid, ("unclustered", "Unclustered", "#94a3b8")
        )
        content = str(mem.get("content", "")).strip()
        preview = content if len(content) <= 140 else f"{content[:137]}..."
        tags = [str(t) for t in (mem.get("tags") or []) if str(t).strip()]
        coords = proj_map.get(mid, [0.0, 0.0])
        points.append(
            {
                "id": mid,
                "x": round(coords[0], 5),
                "y": round(coords[1], 5),
                "type": str(mem.get("type") or "fact"),
                "clusterId": cid,
                "clusterLabel": clabel,
                "color": ccolor,
                "degree": int(degree[mid]),
                "pagerank": round(float(pr_by_id.get(mid, 0.0)), 6),
                "isArticulation": mid in articulation_ids,
                "isOrphan": degree[mid] == 0,
                "tags": tags[:8],
                "preview": preview,
            }
        )

    tuned_cfg = resolved_patch.get("tunedConfig") or {}
    decay_model = str(tuned_cfg.get("decayModel") or "fademem")
    half_life = int(tuned_cfg.get("decayHalfLifeDays") or 45)
    decay_curves = simulate_decay_curves(
        decay_model=decay_model, half_life_days=half_life
    )

    review_queue = resolved_patch.get("reviewQueue") or {}
    merge_candidates = list(review_queue.get("mergeCandidates") or [])
    contradiction_candidates = list(
        review_queue.get("contradictionCandidates") or []
    )
    eval_report = resolved_patch.get("evalReport")
    health_score = float(resolved_health.get("healthScore", 0))

    return {
        "title": title,
        "generatedAt": ref_now.isoformat(),
        "grade": _health_grade(health_score),
        "health": resolved_health,
        "resilience": resolved_resilience,
        "anomalies": resolved_anomalies,
        "clusters": clusters_meta,
        "points": points,
        "existingEdges": existing_edges,
        "suggestedEdges": suggested_edges,
        "bridgeEdges": bridge_edges,
        "mergeCandidates": merge_candidates,
        "contradictionCandidates": contradiction_candidates,
        "decayModel": decay_model,
        "decayHalfLifeDays": half_life,
        "decayCurves": decay_curves,
        "evalReport": eval_report,
        "patch": resolved_patch,
    }


def render_cluster_scatter_svg(
    bundle: Mapping[str, Any],
    *,
    width: int = 760,
    height: int = 440,
) -> str:
    """Render an interactive-ready 2D semantic cluster scatter plot as standalone SVG."""
    points = list(bundle.get("points") or [])
    existing_edges = list(bundle.get("existingEdges") or [])
    suggested_edges = list(bundle.get("suggestedEdges") or [])
    bridge_edges = list(bundle.get("bridgeEdges") or [])

    pad = 38.0
    if not points:
        return (
            f'<svg id="cluster-map-svg" viewBox="0 0 {width} {height}" '
            f'role="img" aria-label="2D semantic cluster map (empty)" '
            f'class="viz-svg">'
            f'<rect x="0" y="0" width="{width}" height="{height}" rx="12" fill="var(--canvas)"/>'
            f'<text x="{width / 2:.1f}" y="{height / 2:.1f}" text-anchor="middle" '
            f'fill="var(--muted)" font-size="14">No active memories to plot.</text>'
            f"</svg>"
        )

    xs = [float(p["x"]) for p in points]
    ys = [float(p["y"]) for p in points]
    min_x, max_x = min(xs), max(xs)
    min_y, max_y = min(ys), max(ys)
    span_x = max(max_x - min_x, 1e-6)
    span_y = max(max_y - min_y, 1e-6)

    plot_w = max(10.0, width - 2 * pad)
    plot_h = max(10.0, height - 2 * pad)

    screen: dict[str, tuple[float, float]] = {}
    for idx, p in enumerate(points):
        if max_x == min_x and max_y == min_y:
            sx = pad + plot_w * ((idx + 1) / (len(points) + 1))
            sy = pad + plot_h * 0.5
        else:
            sx = pad + ((float(p["x"]) - min_x) / span_x) * plot_w
            sy = height - pad - ((float(p["y"]) - min_y) / span_y) * plot_h
        screen[str(p["id"])] = (round(sx, 2), round(sy, 2))

    parts: list[str] = [
        f'<svg id="cluster-map-svg" viewBox="0 0 {width} {height}" '
        f'role="img" aria-label="2D semantic cluster map" class="viz-svg">',
        f'<rect x="0" y="0" width="{width}" height="{height}" rx="12" fill="var(--canvas)"/>',
        # Subtle axis crosshair
        f'<line x1="{pad:.1f}" y1="{height / 2:.1f}" x2="{width - pad:.1f}" y2="{height / 2:.1f}" '
        f'stroke="var(--grid)" stroke-dasharray="3 4" stroke-width="1"/>',
        f'<line x1="{width / 2:.1f}" y1="{pad:.1f}" x2="{width / 2:.1f}" y2="{height - pad:.1f}" '
        f'stroke="var(--grid)" stroke-dasharray="3 4" stroke-width="1"/>',
    ]

    # Existing edges layer
    parts.append('<g class="layer-existing-edges">')
    for edge in existing_edges:
        s_pt = screen.get(str(edge["sourceId"]))
        t_pt = screen.get(str(edge["targetId"]))
        if s_pt and t_pt:
            parts.append(
                f'<line x1="{s_pt[0]}" y1="{s_pt[1]}" x2="{t_pt[0]}" y2="{t_pt[1]}" '
                f'stroke="var(--edge)" stroke-width="1.2" stroke-opacity="0.55" '
                f'data-src="{_esc(edge["sourceId"])}" data-dst="{_esc(edge["targetId"])}"/>'
            )
    parts.append("</g>")

    # Proposed Colab latent edges layer
    parts.append('<g class="layer-suggested-edges">')
    for edge in suggested_edges:
        s_pt = screen.get(str(edge["sourceId"]))
        t_pt = screen.get(str(edge["targetId"]))
        if s_pt and t_pt:
            parts.append(
                f'<line x1="{s_pt[0]}" y1="{s_pt[1]}" x2="{t_pt[0]}" y2="{t_pt[1]}" '
                f'stroke="#38bdf8" stroke-width="1.7" stroke-dasharray="5 3" stroke-opacity="0.85" '
                f'data-src="{_esc(edge["sourceId"])}" data-dst="{_esc(edge["targetId"])}"/>'
            )
    parts.append("</g>")

    # Tarjan bridge edges layer
    parts.append('<g class="layer-bridge-edges">')
    for edge in bridge_edges:
        s_pt = screen.get(str(edge["sourceId"]))
        t_pt = screen.get(str(edge["targetId"]))
        if s_pt and t_pt:
            parts.append(
                f'<line x1="{s_pt[0]}" y1="{s_pt[1]}" x2="{t_pt[0]}" y2="{t_pt[1]}" '
                f'stroke="#fbbf24" stroke-width="2.4" stroke-opacity="0.9" '
                f'data-src="{_esc(edge["sourceId"])}" data-dst="{_esc(edge["targetId"])}"/>'
            )
    parts.append("</g>")

    # Nodes layer
    parts.append('<g class="layer-nodes">')
    for p in points:
        pid = str(p["id"])
        sx, sy = screen[pid]
        deg = int(p.get("degree", 0))
        radius = round(min(13.0, 5.2 + deg * 1.15), 2)
        color = _esc(p.get("color", "#38bdf8"))
        cid = _esc(p.get("clusterId", "unclustered"))
        mtype = _esc(p.get("type", "fact"))
        search_blob = _esc(
            f"{pid} {p.get('type', '')} {p.get('clusterLabel', '')} "
            f"{' '.join(p.get('tags') or [])} {p.get('preview', '')}".lower()
        )
        tooltip = _esc(
            f"[{p.get('type', 'fact').upper()}] {pid} (deg={deg}, cluster={p.get('clusterLabel', '')}) — {p.get('preview', '')}"
        )
        parts.append(
            f'<g class="map-node" tabindex="0" role="button" '
            f'data-id="{_esc(pid)}" data-cluster="{cid}" data-type="{mtype}" '
            f'data-search="{search_blob}">'
        )
        if p.get("isArticulation"):
            parts.append(
                f'<circle cx="{sx}" cy="{sy}" r="{radius + 4.0:.2f}" '
                f'fill="none" stroke="#fbbf24" stroke-width="1.8" stroke-dasharray="2 2"/>'
            )
        parts.append(
            f'<circle cx="{sx}" cy="{sy}" r="{radius}" fill="{color}" '
            f'fill-opacity="0.9" stroke="var(--card)" stroke-width="1.5">'
            f"<title>{tooltip}</title></circle>"
        )
        parts.append("</g>")
    parts.append("</g></svg>")
    return "".join(parts)


def render_decay_curves_svg(
    decay_curves: Mapping[str, list[dict[str, float]]],
    *,
    width: int = 760,
    height: int = 250,
) -> str:
    """Render multi-type FadeMem / ACT-R retention curves as a standalone SVG chart."""
    pad_l, pad_r, pad_t, pad_b = 52.0, 24.0, 24.0, 44.0
    plot_w = width - pad_l - pad_r
    plot_h = height - pad_t - pad_b

    all_days = [
        float(pt["day"])
        for series in decay_curves.values()
        for pt in series
    ]
    max_day = max(all_days) if all_days else 365.0
    if max_day <= 0:
        max_day = 365.0

    parts: list[str] = [
        f'<svg id="decay-curves-svg" viewBox="0 0 {width} {height}" '
        f'role="img" aria-label="Temporal freshness decay curves by memory type" class="viz-svg">',
        f'<rect x="0" y="0" width="{width}" height="{height}" rx="12" fill="var(--canvas)"/>',
    ]

    # Horizontal percentage grid lines (0%, 25%, 50%, 75%, 100%)
    for pct in (0, 25, 50, 75, 100):
        y = pad_t + plot_h * (1.0 - pct / 100.0)
        parts.append(
            f'<line x1="{pad_l:.1f}" y1="{y:.1f}" x2="{width - pad_r:.1f}" y2="{y:.1f}" '
            f'stroke="var(--grid)" stroke-width="1"/>'
        )
        parts.append(
            f'<text x="{pad_l - 8:.1f}" y="{y + 4:.1f}" text-anchor="end" '
            f'fill="var(--muted)" font-size="11">{pct}%</text>'
        )

    # X-axis tick labels
    for day_tick in (0, 30, 90, 180, int(max_day)):
        if day_tick > max_day:
            continue
        x = pad_l + (day_tick / max_day) * plot_w
        parts.append(
            f'<text x="{x:.1f}" y="{height - pad_b + 18:.1f}" text-anchor="middle" '
            f'fill="var(--muted)" font-size="11">{day_tick}d</text>'
        )

    # Polyline per memory type
    for idx, mem_type in enumerate(sorted(decay_curves.keys())):
        series = decay_curves[mem_type]
        if not series:
            continue
        color = DECAY_TYPE_COLORS.get(
            mem_type, CLUSTER_PALETTE[idx % len(CLUSTER_PALETTE)]
        )
        coords = []
        for pt in series:
            x = pad_l + (float(pt["day"]) / max_day) * plot_w
            fresh = max(0.0, min(1.0, float(pt["freshness"])))
            y = pad_t + plot_h * (1.0 - fresh)
            coords.append(f"{x:.1f},{y:.1f}")
        parts.append(
            f'<polyline fill="none" stroke="{_esc(color)}" stroke-width="2.2" '
            f'stroke-linecap="round" stroke-linejoin="round" points="{" ".join(coords)}">'
            f"<title>{_esc(mem_type)}</title></polyline>"
        )

    parts.append("</svg>")
    return "".join(parts)


def _render_kpi_cards(bundle: Mapping[str, Any]) -> str:
    health = bundle["health"]
    metrics = health.get("metrics") or {}
    resilience = bundle["resilience"]
    anomalies = bundle["anomalies"]
    anomaly_total = int(
        (anomalies.get("summary") or {}).get("totalAnomalies", 0)
    )
    cards = [
        (
            "Graph Health",
            f'{health.get("healthScore", 0)}/100 ({bundle["grade"]})',
            f'Conn {health.get("subScores", {}).get("connectivity", 0)} · Tag {health.get("subScores", {}).get("tagging", 0)} · Fresh {health.get("subScores", {}).get("freshness", 0)}',
        ),
        (
            "Tarjan Resilience",
            f'{resilience.get("resilienceScore", 0)}/100',
            f'{len(resilience.get("articulationPoints") or [])} cut vertices · {len(resilience.get("bridgeEdges") or [])} bridges',
        ),
        (
            "Active Memories",
            str(metrics.get("activeMemories", 0)),
            f'{metrics.get("orphanCount", 0)} orphans · avg deg {metrics.get("averageDegree", 0)}',
        ),
        (
            "Graph Edges",
            f'{metrics.get("edgeCount", 0)} (+{len(bundle["suggestedEdges"])})',
            f'{len(bundle["clusters"])} semantic clusters',
        ),
        (
            "Review Queue",
            str(
                len(bundle["mergeCandidates"])
                + len(bundle["contradictionCandidates"])
            ),
            f'{len(bundle["mergeCandidates"])} dupes · {len(bundle["contradictionCandidates"])} conflicts',
        ),
        (
            "Anomalies",
            str(anomaly_total),
            f'{len(anomalies.get("semanticOutliers") or [])} outliers · {len(anomalies.get("tagNormalizations") or [])} tag drifts',
        ),
    ]
    return "".join(
        f'<article class="kpi-card">'
        f'<span class="kpi-label">{_esc(label)}</span>'
        f'<strong class="kpi-value">{_esc(value)}</strong>'
        f'<span class="kpi-sub">{_esc(sub)}</span>'
        f"</article>"
        for label, value, sub in cards
    )


def _render_leaderboard_section(bundle: Mapping[str, Any]) -> str:
    eval_report = bundle.get("evalReport")
    if not eval_report:
        return ""
    rows = eval_report.get("leaderboard") or []
    if not rows:
        return ""
    body_rows = []
    for idx, row in enumerate(rows[:10], start=1):
        mrr = float(row.get("mrr", 0.0))
        ndcg = float(row.get("ndcgAt10", 0.0))
        rec5 = float(row.get("recallAt5", 0.0))
        cfg = row.get("config") or {}
        label = (
            f'sem={cfg.get("semanticWeight", "-")} · '
            f'kw={cfg.get("keywordWeight", "-")} · '
            f'graph={cfg.get("graphWeight", "-")} · '
            f'hops={cfg.get("hopDepth", "-")} · '
            f'{cfg.get("decayModel", "-")}'
        )
        body_rows.append(
            f"<tr>"
            f"<td>#{idx}</td>"
            f'<td class="mono">{_esc(label)}</td>'
            f'<td class="num">{mrr:.4f}</td>'
            f'<td class="num">{ndcg:.4f}</td>'
            f'<td class="num">{rec5:.4f}</td>'
            f"</tr>"
        )
    return (
        '<section class="panel" aria-label="Retrieval auto-tune leaderboard">'
        '<div class="panel-head"><h2>Retrieval Auto-Tune Leaderboard</h2>'
        f'<span class="pill">Best MRR {float(eval_report.get("bestMrr", 0.0)):.4f} '
        f'(delta {float(eval_report.get("mrrDelta", 0.0)):+.4f})</span></div>'
        '<div class="table-wrap"><table><thead><tr>'
        "<th>Rank</th><th>Config</th><th class=\"num\">MRR</th>"
        '<th class="num">NDCG@10</th><th class="num">Recall@5</th>'
        f"</tr></thead><tbody>{''.join(body_rows)}</tbody></table></div>"
        "</section>"
    )


def _render_review_tables(bundle: Mapping[str, Any]) -> str:
    suggested = bundle["suggestedEdges"]
    merges = bundle["mergeCandidates"]
    conflicts = bundle["contradictionCandidates"]
    hubs = (bundle["health"].get("topHubs") or [])[:10]

    def _edge_rows() -> str:
        if not suggested:
            return '<tr><td colspan="4" class="empty">No proposed latent edges.</td></tr>'
        return "".join(
            f"<tr><td class=\"mono\">{_esc(e['sourceId'])}</td>"
            f"<td class=\"mono\">{_esc(e['targetId'])}</td>"
            f"<td><span class=\"pill\">{_esc(e['relationship'])}</span></td>"
            f"<td class=\"num\">{float(e['weight']):.3f}</td></tr>"
            for e in suggested[:50]
        )

    def _merge_rows() -> str:
        if not merges:
            return '<tr><td colspan="4" class="empty">No duplicate merge candidates detected.</td></tr>'
        return "".join(
            f"<tr><td class=\"mono\">{_esc(m.get('sourceId') or m.get('memoryA'))}</td>"
            f"<td class=\"mono\">{_esc(m.get('targetId') or m.get('memoryB'))}</td>"
            f"<td class=\"num\">{float(m.get('similarity', 0.0)):.4f}</td>"
            f"<td>{_esc(m.get('reason', 'high semantic overlap'))}</td></tr>"
            for m in merges[:50]
        )

    def _conflict_rows() -> str:
        if not conflicts:
            return '<tr><td colspan="4" class="empty">No contradiction flags detected.</td></tr>'
        return "".join(
            f"<tr><td class=\"mono\">{_esc(c.get('sourceId') or c.get('memoryA'))}</td>"
            f"<td class=\"mono\">{_esc(c.get('targetId') or c.get('memoryB'))}</td>"
            f"<td class=\"num\">{float(c.get('similarity', 0.0)):.4f}</td>"
            f"<td>{_esc(c.get('reason', 'contradiction signal'))}</td></tr>"
            for c in conflicts[:50]
        )

    def _hub_rows() -> str:
        if not hubs:
            return '<tr><td colspan="5" class="empty">No hubs available.</td></tr>'
        return "".join(
            f"<tr><td class=\"mono\">{_esc(h['memoryId'])}</td>"
            f"<td>{_esc(h['type'])}</td>"
            f"<td class=\"num\">{int(h['degree'])}</td>"
            f"<td class=\"num\">{float(h['pagerank']):.4f}</td>"
            f"<td>{_esc(h['preview'])}</td></tr>"
            for h in hubs
        )

    return (
        '<section class="panel" aria-label="Actionable ML review tables">'
        '<div class="panel-head"><h2>Actionable ML Review Queue</h2>'
        '<div class="tab-bar" role="tablist">'
        f'<button type="button" class="tab active" data-tab="edges">Proposed Edges ({len(suggested)})</button>'
        f'<button type="button" class="tab" data-tab="merges">Duplicates ({len(merges)})</button>'
        f'<button type="button" class="tab" data-tab="conflicts">Contradictions ({len(conflicts)})</button>'
        f'<button type="button" class="tab" data-tab="hubs">Top Hubs ({len(hubs)})</button>'
        "</div></div>"
        '<div class="tab-pane active" data-pane="edges"><div class="table-wrap"><table>'
        '<thead><tr><th>Source</th><th>Target</th><th>Relationship</th><th class="num">Weight</th></tr></thead>'
        f"<tbody>{_edge_rows()}</tbody></table></div></div>"
        '<div class="tab-pane" data-pane="merges"><div class="table-wrap"><table>'
        '<thead><tr><th>Memory A</th><th>Memory B</th><th class="num">Cosine</th><th>Reason</th></tr></thead>'
        f"<tbody>{_merge_rows()}</tbody></table></div></div>"
        '<div class="tab-pane" data-pane="conflicts"><div class="table-wrap"><table>'
        '<thead><tr><th>Memory A</th><th>Memory B</th><th class="num">Cosine</th><th>Signal</th></tr></thead>'
        f"<tbody>{_conflict_rows()}</tbody></table></div></div>"
        '<div class="tab-pane" data-pane="hubs"><div class="table-wrap"><table>'
        '<thead><tr><th>Memory</th><th>Type</th><th class="num">Degree</th><th class="num">PageRank</th><th>Preview</th></tr></thead>'
        f"<tbody>{_hub_rows()}</tbody></table></div></div>"
        "</section>"
    )


def export_interactive_html_report(
    export_payload: Mapping[str, Any],
    *,
    patch: Mapping[str, Any] | None = None,
    health: Mapping[str, Any] | None = None,
    resilience: Mapping[str, Any] | None = None,
    anomalies: Mapping[str, Any] | None = None,
    title: str = "OpenMemory ML Diagnostic Report",
    now: datetime | None = None,
) -> str:
    """Build a self-contained zero-dependency interactive HTML5 diagnostic report."""
    bundle = build_report_bundle(
        export_payload,
        patch=patch,
        health=health,
        resilience=resilience,
        anomalies=anomalies,
        title=title,
        now=now,
    )
    scatter_svg = render_cluster_scatter_svg(bundle)
    decay_svg = render_decay_curves_svg(bundle["decayCurves"])

    cluster_pills = [
        '<button type="button" class="pill-btn active" data-cluster-filter="all">All clusters</button>'
    ]
    for cluster in bundle["clusters"]:
        cluster_pills.append(
            f'<button type="button" class="pill-btn" data-cluster-filter="{_esc(cluster["clusterId"])}">'
            f'<i class="dot" style="background:{_esc(cluster["color"])}"></i>'
            f'{_esc(cluster["label"])} ({int(cluster["size"])})</button>'
        )

    decay_legend = "".join(
        f'<span class="legend-item"><i class="dot" style="background:'
        f'{_esc(DECAY_TYPE_COLORS.get(mtype, CLUSTER_PALETTE[idx % len(CLUSTER_PALETTE)]))}"></i>'
        f"{_esc(mtype)}</span>"
        for idx, mtype in enumerate(sorted(bundle["decayCurves"].keys()))
    )

    recommendations = "".join(
        f"<li>{_esc(rec)}</li>"
        for rec in (bundle["health"].get("recommendations") or [])
    )

    age_buckets = (bundle["health"].get("metrics") or {}).get("ageBuckets") or {}
    age_chips = (
        f'<span class="pill">0-7d: {int(age_buckets.get("recent_0_7d", 0))}</span>'
        f'<span class="pill">8-30d: {int(age_buckets.get("mid_8_30d", 0))}</span>'
        f'<span class="pill">31d+: {int(age_buckets.get("aged_31d_plus", 0))}</span>'
    )

    embedded_points_json = _safe_json_for_script(
        {p["id"]: p for p in bundle["points"]}
    )
    embedded_patch_json = _safe_json_for_script(bundle["patch"])

    return f"""<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{_esc(bundle["title"])}</title>
<style>
:root {{
  color-scheme: dark light;
  --bg: #09090b;
  --card: #121216;
  --canvas: #0d0d11;
  --border: #27272a;
  --grid: #1f2430;
  --edge: #64748b;
  --text: #f4f4f5;
  --muted: #a1a1aa;
  --accent: #38bdf8;
}}
@media (prefers-color-scheme: light) {{
  :root {{
    --bg: #f8fafc;
    --card: #ffffff;
    --canvas: #f1f5f9;
    --border: #e2e8f0;
    --grid: #cbd5e1;
    --edge: #94a3b8;
    --text: #0f172a;
    --muted: #475569;
    --accent: #0284c7;
  }}
}}
* {{ box-sizing: border-box; }}
body {{
  margin: 0;
  padding: 24px;
  background: var(--bg);
  color: var(--text);
  font: 14px/1.5 ui-sans-serif, system-ui, -apple-system, sans-serif;
}}
.shell {{ max-width: 1180px; margin: 0 auto; display: grid; gap: 18px; }}
.hero {{
  display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between;
  gap: 12px; padding: 18px 20px; border: 1px solid var(--border);
  border-radius: 14px; background: var(--card);
}}
.hero h1 {{ margin: 0; font-size: 20px; letter-spacing: -0.01em; }}
.hero-meta {{ color: var(--muted); font-size: 12px; }}
.btn {{
  cursor: pointer; border: 1px solid var(--border); background: var(--accent);
  color: #031524; font-weight: 600; font-size: 12px; padding: 8px 13px;
  border-radius: 8px;
}}
.kpi-grid {{
  display: grid; grid-template-columns: repeat(auto-fit, minmax(175px, 1fr)); gap: 12px;
}}
.kpi-card {{
  display: grid; gap: 4px; padding: 14px 16px; border: 1px solid var(--border);
  border-radius: 12px; background: var(--card);
}}
.kpi-label {{ font-size: 11px; text-transform: uppercase; letter-spacing: 0.05em; color: var(--muted); font-weight: 600; }}
.kpi-value {{ font-size: 22px; font-variant-numeric: tabular-nums; }}
.kpi-sub {{ font-size: 12px; color: var(--muted); }}
.panel {{
  display: grid; gap: 12px; padding: 16px 18px; border: 1px solid var(--border);
  border-radius: 14px; background: var(--card);
}}
.panel-head {{ display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 10px; }}
.panel h2 {{ margin: 0; font-size: 15px; }}
.controls {{ display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }}
.search-input {{
  min-width: 220px; padding: 6px 10px; border-radius: 8px;
  border: 1px solid var(--border); background: var(--canvas); color: var(--text);
}}
.pill, .pill-btn, .tab {{
  display: inline-flex; align-items: center; gap: 6px; padding: 4px 10px;
  border-radius: 999px; border: 1px solid var(--border); background: var(--canvas);
  color: var(--muted); font-size: 12px;
}}
.pill-btn, .tab {{ cursor: pointer; }}
.pill-btn.active, .tab.active {{ border-color: var(--accent); color: var(--text); font-weight: 600; }}
.toggle-label {{ display: inline-flex; align-items: center; gap: 5px; font-size: 12px; color: var(--muted); cursor: pointer; }}
.dot {{ display: inline-block; width: 8px; height: 8px; border-radius: 999px; }}
.viz-grid {{ display: grid; gap: 14px; grid-template-columns: minmax(0, 1fr) 290px; }}
@media (max-width: 900px) {{ .viz-grid {{ grid-template-columns: 1fr; }} }}
.viz-svg {{ width: 100%; height: auto; display: block; border: 1px solid var(--border); border-radius: 12px; }}
.map-node {{ cursor: pointer; transition: opacity 140ms ease; }}
.map-node.dimmed {{ opacity: 0.14; }}
.inspector {{
  display: grid; align-content: start; gap: 8px; padding: 14px;
  border: 1px solid var(--border); border-radius: 12px; background: var(--canvas);
  font-size: 12px;
}}
.inspector h3 {{ margin: 0; font-size: 13px; }}
.legend {{ display: flex; flex-wrap: wrap; gap: 10px; font-size: 12px; color: var(--muted); }}
.legend-item {{ display: inline-flex; align-items: center; gap: 5px; }}
.recs {{ margin: 0; padding-left: 18px; color: var(--muted); display: grid; gap: 4px; }}
.table-wrap {{ overflow-x: auto; }}
table {{ width: 100%; border-collapse: collapse; font-size: 12px; }}
th, td {{ text-align: left; padding: 8px 10px; border-bottom: 1px solid var(--border); }}
th {{ font-size: 11px; text-transform: uppercase; letter-spacing: 0.04em; color: var(--muted); }}
.num {{ text-align: right; font-variant-numeric: tabular-nums; }}
.mono {{ font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11px; }}
.empty {{ text-align: center; color: var(--muted); padding: 18px; }}
.tab-pane {{ display: none; }}
.tab-pane.active {{ display: block; }}
</style>
</head>
<body>
<main class="shell">
  <header class="hero">
    <div>
      <h1>{_esc(bundle["title"])}</h1>
      <div class="hero-meta">Generated {_esc(bundle["generatedAt"])} · Offline interactive OpenMemory Colab ML report</div>
    </div>
    <button type="button" class="btn" id="download-patch-btn">Download Colab Patch JSON</button>
  </header>

  <section class="kpi-grid" aria-label="Key diagnostic metrics">
    {_render_kpi_cards(bundle)}
  </section>

  <section class="panel" aria-label="Interactive 2D semantic cluster map">
    <div class="panel-head">
      <h2>2D Semantic Cluster Map</h2>
      <div class="controls">
        <input id="map-search" class="search-input" type="search" placeholder="Filter memories by id, tag, text...">
        <label class="toggle-label"><input type="checkbox" id="toggle-existing" checked> Existing</label>
        <label class="toggle-label"><input type="checkbox" id="toggle-suggested" checked> Proposed</label>
        <label class="toggle-label"><input type="checkbox" id="toggle-bridges" checked> Bridges</label>
      </div>
    </div>
    <div class="controls" role="group" aria-label="Cluster filters">
      {"".join(cluster_pills)}
    </div>
    <div class="viz-grid">
      <div>{scatter_svg}</div>
      <aside class="inspector" id="node-inspector" aria-live="polite">
        <h3>Memory Inspector</h3>
        <p style="margin:0;color:var(--muted)">Click any node in the 2D semantic map to inspect its cluster, centrality, tags, and preview.</p>
      </aside>
    </div>
  </section>

  <section class="panel" aria-label="Temporal decay and corpus freshness">
    <div class="panel-head">
      <h2>Temporal Freshness &amp; Decay ({_esc(bundle["decayModel"])}, half-life {int(bundle["decayHalfLifeDays"])}d)</h2>
      <div class="controls">{age_chips}</div>
    </div>
    {decay_svg}
    <div class="legend">{decay_legend}</div>
    <ul class="recs">{recommendations}</ul>
  </section>

  {_render_leaderboard_section(bundle)}
  {_render_review_tables(bundle)}
</main>

<script type="application/json" id="openmemory-points-data">{embedded_points_json}</script>
<script type="application/json" id="openmemory-patch-data">{embedded_patch_json}</script>
<script>
(function() {{
  const pointsById = JSON.parse(document.getElementById("openmemory-points-data").textContent || "{{}}");
  const patchText = document.getElementById("openmemory-patch-data").textContent || "{{}}";
  let activeCluster = "all";
  let query = "";

  const nodes = Array.from(document.querySelectorAll(".map-node"));
  const inspector = document.getElementById("node-inspector");

  function applyFilters() {{
    const q = query.trim().toLowerCase();
    for (const el of nodes) {{
      const clusterMatch = activeCluster === "all" || el.dataset.cluster === activeCluster;
      const queryMatch = !q || (el.dataset.search || "").includes(q);
      el.classList.toggle("dimmed", !(clusterMatch && queryMatch));
    }}
  }}

  function renderInspector(id) {{
    const p = pointsById[id];
    if (!p || !inspector) return;
    inspector.replaceChildren();
    const h = document.createElement("h3");
    h.textContent = p.id;
    const meta = document.createElement("div");
    meta.className = "hero-meta";
    meta.textContent = [p.type.toUpperCase(), p.clusterLabel, "deg " + p.degree, "PR " + p.pagerank].join(" · ");
    const prev = document.createElement("p");
    prev.style.margin = "0";
    prev.textContent = p.preview || "";
    inspector.append(h, meta, prev);
    if (p.isArticulation) {{
      const warn = document.createElement("span");
      warn.className = "pill";
      warn.textContent = "Tarjan articulation point (cut vertex)";
      inspector.append(warn);
    }}
    if (Array.isArray(p.tags) && p.tags.length > 0) {{
      const tagWrap = document.createElement("div");
      tagWrap.className = "controls";
      for (const tag of p.tags) {{
        const chip = document.createElement("span");
        chip.className = "pill";
        chip.textContent = "#" + tag;
        tagWrap.append(chip);
      }}
      inspector.append(tagWrap);
    }}
  }}

  for (const el of nodes) {{
    el.addEventListener("click", () => renderInspector(el.dataset.id));
    el.addEventListener("keydown", (ev) => {{
      if (ev.key === "Enter" || ev.key === " ") {{
        ev.preventDefault();
        renderInspector(el.dataset.id);
      }}
    }});
  }}

  const searchInput = document.getElementById("map-search");
  if (searchInput) {{
    searchInput.addEventListener("input", (ev) => {{
      query = ev.target.value || "";
      applyFilters();
    }});
  }}

  for (const btn of document.querySelectorAll("[data-cluster-filter]")) {{
    btn.addEventListener("click", () => {{
      activeCluster = btn.dataset.clusterFilter || "all";
      for (const other of document.querySelectorAll("[data-cluster-filter]")) {{
        other.classList.toggle("active", other === btn);
      }}
      applyFilters();
    }});
  }}

  function bindLayer(checkboxId, selector) {{
    const box = document.getElementById(checkboxId);
    const layer = document.querySelector(selector);
    if (!box || !layer) return;
    box.addEventListener("change", () => {{
      layer.style.display = box.checked ? "" : "none";
    }});
  }}
  bindLayer("toggle-existing", ".layer-existing-edges");
  bindLayer("toggle-suggested", ".layer-suggested-edges");
  bindLayer("toggle-bridges", ".layer-bridge-edges");

  for (const tab of document.querySelectorAll(".tab")) {{
    tab.addEventListener("click", () => {{
      const name = tab.dataset.tab;
      for (const t of document.querySelectorAll(".tab")) {{
        t.classList.toggle("active", t === tab);
      }}
      for (const pane of document.querySelectorAll(".tab-pane")) {{
        pane.classList.toggle("active", pane.dataset.pane === name);
      }}
    }});
  }}

  const dlBtn = document.getElementById("download-patch-btn");
  if (dlBtn) {{
    dlBtn.addEventListener("click", () => {{
      const blob = new Blob([JSON.stringify(JSON.parse(patchText), null, 2)], {{ type: "application/json" }});
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "openmemory-colab-patch.json";
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    }});
  }}
}})();
</script>
</body>
</html>
"""


def write_interactive_html_report(
    output_path: str | Path,
    export_payload: Mapping[str, Any],
    *,
    patch: Mapping[str, Any] | None = None,
    health: Mapping[str, Any] | None = None,
    resilience: Mapping[str, Any] | None = None,
    anomalies: Mapping[str, Any] | None = None,
    title: str = "OpenMemory ML Diagnostic Report",
    now: datetime | None = None,
) -> Path:
    """Generate and write a standalone interactive HTML5 report to `output_path`."""
    dest = Path(output_path)
    dest.parent.mkdir(parents=True, exist_ok=True)
    html_text = export_interactive_html_report(
        export_payload,
        patch=patch,
        health=health,
        resilience=resilience,
        anomalies=anomalies,
        title=title,
        now=now,
    )
    dest.write_text(html_text, encoding="utf-8")
    return dest
