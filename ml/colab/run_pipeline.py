#!/usr/bin/env python3
"""Offline CLI runner for the OpenMemory Colab ML pipeline.

Examples:
    python3 ml/colab/run_pipeline.py --demo --out patch.json
    python3 ml/colab/run_pipeline.py --export openmemory-export.json --auto-eval --out openmemory-colab-patch.json --report report.md
"""

from __future__ import annotations

import argparse
from datetime import datetime, timezone
import json
from pathlib import Path
import sys
from typing import Any

from openmemory_active_learning import (
    extract_entity_tag_cooccurrence_graph,
    format_active_learning_markdown,
    sample_active_learning_pairs,
    simulate_active_learning_curve,
)
from openmemory_anomalies import (
    detect_memory_anomalies,
    format_anomalies_markdown,
    verify_patch_roundtrip_contract,
)
from openmemory_benchmark import (
    format_benchmark_markdown,
    optimize_context_packing,
    sweep_cluster_thresholds,
)
from openmemory_health import (
    analyze_graph_health,
    diff_colab_patches,
    format_health_and_ablation_markdown,
    run_retrieval_ablation,
)
from openmemory_link_prediction import (
    analyze_graph_resilience,
    evaluate_link_prediction,
    format_link_prediction_and_resilience_markdown,
    plan_memory_distillation,
)
from openmemory_ml import (
    EvalCase,
    encode_memories,
    export_colab_patch,
    format_patch_markdown_report,
    generate_eval_cases_from_graph,
)
from openmemory_rerank import (
    benchmark_rerankers,
    format_rerank_and_hard_negatives_markdown,
    mine_hard_negatives,
)
from openmemory_temporal import (
    analyze_temporal_drift,
    audit_patch_quality,
    build_stratified_eval_suite,
    cross_validate_memory_lab_config,
    format_temporal_and_cv_markdown,
    reconstruct_evolution_chains,
)
from openmemory_viz import write_interactive_html_report


def build_demo_export() -> dict[str, Any]:
    """Return a realistic multi-topic engineering memory graph for local demos."""
    return {
        "version": 1,
        "memories": [
            {
                "id": "mem_bun_pref_1",
                "content": "Prefer Bun over Node for all TypeScript monorepo scripts and tests",
                "tags": ["tooling", "bun", "typescript"],
                "type": "preference",
                "status": "active",
                "isLatest": True,
                "createdAt": "2026-11-10T10:00:00Z",
                "updatedAt": "2026-11-10T10:00:00Z",
            },
            {
                "id": "mem_bun_pref_2",
                "content": "Prefer Bun over Node for TypeScript monorepo scripts and test runs",
                "tags": ["tooling", "bun", "typescript"],
                "type": "preference",
                "status": "active",
                "isLatest": True,
                "createdAt": "2026-12-12T10:00:00Z",
                "updatedAt": "2026-12-12T10:00:00Z",
            },
            {
                "id": "mem_bun_conflict",
                "content": "Do not use Bun for legacy Python worker scripts; keep Node disabled there too",
                "tags": ["tooling", "bun", "python"],
                "type": "decision",
                "status": "active",
                "isLatest": True,
                "createdAt": "2026-12-15T10:00:00Z",
                "updatedAt": "2026-12-15T10:00:00Z",
            },
            {
                "id": "mem_cf_do",
                "content": "OpenMemory stores each tenant memory graph inside a Cloudflare Durable Object SQLite database",
                "tags": ["cloudflare", "durable-objects", "architecture"],
                "type": "fact",
                "status": "active",
                "isLatest": True,
                "createdAt": "2026-11-01T10:00:00Z",
                "updatedAt": "2026-11-01T10:00:00Z",
            },
            {
                "id": "mem_cf_d1",
                "content": "Cloudflare D1 holds authentication grants and workspace memberships queried strictly through Drizzle ORM",
                "tags": ["cloudflare", "d1", "drizzle", "architecture"],
                "type": "fact",
                "status": "active",
                "isLatest": True,
                "createdAt": "2026-11-20T10:00:00Z",
                "updatedAt": "2026-11-20T10:00:00Z",
            },
            {
                "id": "mem_cf_vectorize",
                "content": "Semantic recall combines Cloudflare Vectorize dense vectors with Durable Object Personalized PageRank",
                "tags": ["cloudflare", "vectorize", "retrieval"],
                "type": "insight",
                "status": "active",
                "isLatest": True,
                "createdAt": "2026-12-18T10:00:00Z",
                "updatedAt": "2026-12-18T10:00:00Z",
            },
            {
                "id": "mem_db_old",
                "content": "Use PostgreSQL for local API authentication integration tests",
                "tags": ["database", "testing", "auth"],
                "type": "decision",
                "status": "active",
                "isLatest": True,
                "createdAt": "2026-08-05T10:00:00Z",
                "updatedAt": "2026-08-05T10:00:00Z",
            },
            {
                "id": "mem_db_new",
                "content": "Migrated local API authentication integration tests from PostgreSQL to SQLite inside Miniflare",
                "tags": ["database", "testing", "auth"],
                "type": "decision",
                "status": "active",
                "isLatest": True,
                "createdAt": "2026-12-20T10:00:00Z",
                "updatedAt": "2026-12-20T10:00:00Z",
            },
            {
                "id": "mem_decay_episode_old",
                "content": "Investigated temporary staging latency spike on vectorize index rebuild",
                "tags": ["incident", "vectorize"],
                "type": "episode",
                "status": "active",
                "isLatest": True,
                "createdAt": "2026-07-01T10:00:00Z",
                "updatedAt": "2026-07-01T10:00:00Z",
            },
            {
                "id": "mem_decay_episode_new",
                "content": "Verified vectorize index rebuild completed cleanly with zero dropped recall queries",
                "tags": ["incident", "vectorize"],
                "type": "episode",
                "status": "active",
                "isLatest": True,
                "createdAt": "2026-12-27T10:00:00Z",
                "updatedAt": "2026-12-27T10:00:00Z",
            },
        ],
        "edges": [
            {
                "sourceId": "mem_cf_do",
                "targetId": "mem_cf_d1",
                "relationship": "relates_to",
                "weight": 0.82,
            },
            {
                "sourceId": "mem_cf_do",
                "targetId": "mem_cf_vectorize",
                "relationship": "supports",
                "weight": 0.88,
            },
        ],
    }


def load_eval_cases(path: Path) -> list[EvalCase]:
    raw = json.loads(path.read_text(encoding="utf-8"))
    items = raw.get("cases", raw) if isinstance(raw, dict) else raw
    if not isinstance(items, list):
        raise ValueError("Eval file must be a JSON array or an object with a 'cases' array.")
    cases: list[EvalCase] = []
    for idx, entry in enumerate(items):
        if not isinstance(entry, dict):
            raise ValueError(f"Eval case #{idx} must be a JSON object.")
        query = str(entry.get("query", "")).strip()
        expected = entry.get("expectedIds") or entry.get("expected_ids") or []
        if not query or not isinstance(expected, list) or not expected:
            raise ValueError(
                f"Eval case #{idx} requires non-empty 'query' and 'expectedIds'."
            )
        cases.append(
            EvalCase(
                query=query,
                expected_ids=tuple(str(x) for x in expected),
                category=str(entry.get("category", "general")),
            )
        )
    return cases


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Run the OpenMemory offline Colab ML pipeline and export a validated v1 patch."
    )
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument(
        "--export",
        type=Path,
        help="Path to an OpenMemory GraphExportPayload JSON file (`openmemory export`).",
    )
    source.add_argument(
        "--demo",
        action="store_true",
        help="Run against a built-in synthetic OpenMemory graph.",
    )
    parser.add_argument(
        "--eval",
        type=Path,
        default=None,
        help="Optional JSON file of eval cases: [{query, expectedIds, category?}].",
    )
    parser.add_argument(
        "--auto-eval",
        action="store_true",
        help="Generate self-supervised eval cases from the graph when --eval is not provided.",
    )
    parser.add_argument(
        "--encoder",
        choices=("auto", "tfidf", "bow", "sentence-transformer"),
        default="auto",
        help="Embedding strategy (default: auto).",
    )
    parser.add_argument(
        "--model-name",
        default="BAAI/bge-small-en-v1.5",
        help="SentenceTransformer model name when --encoder=sentence-transformer.",
    )
    parser.add_argument(
        "--metric",
        choices=("composite", "mrr", "ndcg"),
        default="composite",
        help="Retrieval metric to optimize during MemoryLabConfig auto-tuning.",
    )
    parser.add_argument(
        "--cluster-threshold",
        type=float,
        default=0.55,
        help="Cosine similarity threshold for semantic clustering (default: 0.55).",
    )
    parser.add_argument(
        "--duplicate-threshold",
        type=float,
        default=0.84,
        help="Cosine similarity threshold for near-duplicate merge candidates (default: 0.84).",
    )
    parser.add_argument(
        "--contradiction-threshold",
        type=float,
        default=0.45,
        help="Cosine similarity threshold for contradiction candidates (default: 0.45).",
    )
    parser.add_argument(
        "--min-edge-similarity",
        type=float,
        default=0.45,
        help="Minimum cosine similarity for mutual-kNN latent edges (default: 0.45).",
    )
    parser.add_argument(
        "--max-edges",
        type=int,
        default=100,
        help="Maximum latent edges to include in bulkEdgesPayload (1..100).",
    )
    parser.add_argument(
        "--out",
        type=Path,
        default=Path("openmemory-colab-patch.json"),
        help="Destination path for the validated v1 Colab patch JSON.",
    )
    parser.add_argument(
        "--report",
        type=Path,
        default=None,
        help="Optional path to write a Markdown summary report.",
    )
    parser.add_argument(
        "--html-report",
        type=Path,
        default=None,
        help="Optional path to write a standalone interactive HTML5/SVG diagnostic report.",
    )
    parser.add_argument(
        "--diff-against",
        type=Path,
        default=None,
        help="Optional previous Colab patch JSON to diff against.",
    )
    parser.add_argument(
        "--cv-folds",
        type=int,
        default=0,
        help="Optional k-fold cross-validation folds (e.g. 3) to validate MemoryLabConfig generalization.",
    )
    parser.add_argument(
        "--auto-calibrate-clusters",
        action="store_true",
        help="Sweep Silhouette cluster thresholds first and apply the recommended threshold to patch export.",
    )
    parser.add_argument(
        "--pack-eval",
        action="store_true",
        help="Run RAG token-budget context packing benchmark (Greedy vs MMR vs Graph-Expanded).",
    )
    parser.add_argument(
        "--rerank-eval",
        action="store_true",
        help="Run 6-way BM25/RRF/Rocchio reranker benchmark and mine hard-negative distractors.",
    )
    parser.add_argument(
        "--hard-negatives-out",
        type=Path,
        default=None,
        help="Optional path to export the mined hard-negative eval pack JSON.",
    )
    parser.add_argument(
        "--anomalies",
        action="store_true",
        help="Run memory anomaly detection, tag taxonomy hygiene, and cross-cluster bridge discovery.",
    )
    parser.add_argument(
        "--verify-contract",
        action="store_true",
        help="Verify full v1 JSON round-trip contract for CLI & Web Lab Studio compatibility.",
    )
    parser.add_argument(
        "--active-learning",
        action="store_true",
        help="Sample uncertainty boundary pairs, simulate active-learning F1 curve, and mine NPMI concept gaps.",
    )
    parser.add_argument(
        "--active-learning-out",
        type=Path,
        default=None,
        help="Optional path to export the uncertainty-sampled active-learning labeling queue JSON.",
    )
    parser.add_argument(
        "--resilience",
        action="store_true",
        help="Run 5-way holdout link prediction, Tarjan articulation/bridge resilience audit, and distillation plan.",
    )
    parser.add_argument(
        "--all-audits",
        action="store_true",
        help="Enable the complete offline ML suite (auto-eval, silhouette calibration, packing, rerank, anomalies, active learning, resilience, and contract check).",
    )
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    if args.all_audits:
        args.auto_eval = True
        args.auto_calibrate_clusters = True
        args.pack_eval = True
        args.rerank_eval = True
        args.anomalies = True
        args.active_learning = True
        args.resilience = True
        args.verify_contract = True

    if args.demo:
        export_payload = build_demo_export()
    else:
        export_payload = json.loads(args.export.read_text(encoding="utf-8"))

    now = datetime.now(timezone.utc)
    eval_cases = load_eval_cases(args.eval) if args.eval else []
    embeddings = encode_memories(
        export_payload, encoder=args.encoder, model_name=args.model_name
    )
    silhouette_sweep = (
        sweep_cluster_thresholds(export_payload, embeddings=embeddings)
        if (args.auto_calibrate_clusters or args.pack_eval)
        else None
    )
    effective_cluster_threshold = (
        float(silhouette_sweep["recommendedThreshold"])
        if args.auto_calibrate_clusters and silhouette_sweep is not None
        else args.cluster_threshold
    )
    patch = export_colab_patch(
        export_payload,
        embeddings=embeddings,
        eval_cases=eval_cases,
        max_edges=args.max_edges,
        cluster_threshold=effective_cluster_threshold,
        duplicate_threshold=args.duplicate_threshold,
        contradiction_threshold=args.contradiction_threshold,
        min_edge_similarity=args.min_edge_similarity,
        auto_eval=args.auto_eval or args.demo,
        metric=args.metric,
        now=now,
    )

    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(patch, indent=2) + "\n", encoding="utf-8")

    health = analyze_graph_health(export_payload, now=now)
    drift = analyze_temporal_drift(export_payload, embeddings=embeddings)
    chains = reconstruct_evolution_chains(
        export_payload,
        embeddings=embeddings,
        similarity_threshold=args.contradiction_threshold,
    )
    patch_audit = audit_patch_quality(export_payload, patch)
    effective_cases = (
        eval_cases
        if eval_cases
        else (
            build_stratified_eval_suite(export_payload, now=now)
            if args.cv_folds >= 2
            else (
                generate_eval_cases_from_graph(export_payload)
                if (args.auto_eval or args.demo)
                else []
            )
        )
    )
    ablation = (
        run_retrieval_ablation(
            export_payload,
            effective_cases,
            embeddings=embeddings,
            suggested_edges=patch["bulkEdgesPayload"]["edges"],
            now=now,
        )
        if effective_cases
        else None
    )
    cv_result = (
        cross_validate_memory_lab_config(
            export_payload,
            effective_cases,
            k_folds=args.cv_folds,
            metric=args.metric,
            embeddings=embeddings,
            now=now,
        )
        if args.cv_folds >= 2 and effective_cases
        else None
    )
    patch_diff = (
        diff_colab_patches(
            json.loads(args.diff_against.read_text(encoding="utf-8")), patch
        )
        if args.diff_against
        else None
    )
    packing_report = (
        optimize_context_packing(
            export_payload,
            effective_cases,
            embeddings=embeddings,
            now=now,
        )
        if args.pack_eval and effective_cases
        else None
    )
    rerank_report = (
        benchmark_rerankers(
            export_payload,
            effective_cases,
            embeddings=embeddings,
            now=now,
        )
        if args.rerank_eval and effective_cases
        else None
    )
    hard_negatives = (
        mine_hard_negatives(
            export_payload,
            effective_cases,
            embeddings=embeddings,
            now=now,
        )
        if (args.rerank_eval or args.hard_negatives_out) and effective_cases
        else None
    )
    if args.hard_negatives_out and hard_negatives is not None:
        args.hard_negatives_out.parent.mkdir(parents=True, exist_ok=True)
        args.hard_negatives_out.write_text(
            json.dumps(hard_negatives, indent=2) + "\n", encoding="utf-8"
        )

    anomalies_report = (
        detect_memory_anomalies(export_payload, embeddings=embeddings, now=now)
        if args.anomalies
        else None
    )
    contract_result = (
        verify_patch_roundtrip_contract(export_payload, now=now)
        if args.verify_contract
        else None
    )
    al_queue = (
        sample_active_learning_pairs(
            export_payload,
            embeddings=embeddings,
            duplicate_threshold=args.duplicate_threshold,
            contradiction_threshold=args.contradiction_threshold,
        )
        if (args.active_learning or args.active_learning_out)
        else None
    )
    al_curve = (
        simulate_active_learning_curve(export_payload, embeddings=embeddings)
        if args.active_learning
        else None
    )
    cooccurrence = (
        extract_entity_tag_cooccurrence_graph(export_payload)
        if args.active_learning
        else None
    )
    if args.active_learning_out and al_queue is not None:
        args.active_learning_out.parent.mkdir(parents=True, exist_ok=True)
        args.active_learning_out.write_text(
            json.dumps(al_queue, indent=2) + "\n", encoding="utf-8"
        )

    link_pred = (
        evaluate_link_prediction(export_payload, embeddings=embeddings)
        if args.resilience
        else None
    )
    resilience = (
        analyze_graph_resilience(export_payload, embeddings=embeddings)
        if args.resilience
        else None
    )
    distillation = (
        plan_memory_distillation(export_payload, embeddings=embeddings)
        if args.resilience
        else None
    )

    if args.report:
        args.report.parent.mkdir(parents=True, exist_ok=True)
        sections = [
            format_patch_markdown_report(patch, export_payload),
            format_health_and_ablation_markdown(health, ablation, patch_diff),
            format_temporal_and_cv_markdown(drift, chains, cv_result, patch_audit),
        ]
        if silhouette_sweep is not None and packing_report is not None:
            sections.append(
                format_benchmark_markdown(silhouette_sweep, packing_report)
            )
        if rerank_report is not None and hard_negatives is not None:
            sections.append(
                format_rerank_and_hard_negatives_markdown(
                    rerank_report, hard_negatives
                )
            )
        if anomalies_report is not None:
            sections.append(format_anomalies_markdown(anomalies_report))
        if al_queue is not None and cooccurrence is not None:
            sections.append(
                format_active_learning_markdown(
                    al_queue, None, al_curve, cooccurrence
                )
            )
        if (
            link_pred is not None
            and resilience is not None
            and distillation is not None
        ):
            sections.append(
                format_link_prediction_and_resilience_markdown(
                    link_pred, resilience, distillation
                )
            )
        args.report.write_text("\n".join(sections), encoding="utf-8")

    if args.html_report:
        write_interactive_html_report(
            args.html_report,
            export_payload,
            patch=patch,
            health=health,
            resilience=resilience,
            anomalies=anomalies_report,
            now=now,
        )

    summary = patch["summary"]
    print(
        f"Wrote validated Colab patch v1 to {args.out} "
        f"({summary['suggestedEdges']} latent edges, {summary['clusterCount']} clusters, "
        f"{summary['mergeCandidateCount']} merges, {summary['contradictionCandidateCount']} contradictions, "
        f"health={health['healthScore']}/100)."
    )
    if ablation:
        lift = ablation["latentEdgeLift"]
        print(
            f"Ablation strongest signal={ablation['strongestSignal']}; "
            f"latent-edge lift (+{lift['addedEdgeCount']} edges): "
            f"MRR {lift['mrrDelta']:+.4f}, NDCG@10 {lift['ndcgDelta']:+.4f}."
        )
    if patch_diff:
        print(
            f"Diff vs {args.diff_against}: +{len(patch_diff['addedEdges'])}/-{len(patch_diff['removedEdges'])} edges, "
            f"modularity {patch_diff['modularityDelta']:+.4f}."
        )
    if rerank_report is not None:
        lift = rerank_report["liftOverLinearHybrid"]
        print(
            f"Reranker best={rerank_report['bestStrategy']} "
            f"(MRR {lift['mrrDelta']:+.4f}, NDCG@10 {lift['ndcgDelta']:+.4f} vs linear_hybrid)."
        )
    if packing_report is not None:
        print(
            f"RAG context packing best strategy={packing_report['bestStrategy']}."
        )
    if anomalies_report is not None:
        print(
            f"Anomalies flagged={anomalies_report['anomalyCount']} "
            f"(tag normalizations={len(anomalies_report['tagNormalizations'])}, "
            f"cross-cluster bridges={len(anomalies_report['suggestedBridges'])})."
        )
    if al_queue is not None and cooccurrence is not None:
        print(
            f"Active learning queue={al_queue['selectedCount']} pairs "
            f"(mean uncertainty={al_queue['meanUncertainty']:.3f}); "
            f"unlinked NPMI concept gaps={len(cooccurrence['unlinkedConceptGaps'])}."
        )
    if resilience is not None and distillation is not None:
        print(
            f"Graph resilience={resilience['resilienceScore']}/100 "
            f"(articulation points={len(resilience['articulationPoints'])}, "
            f"bridges={len(resilience['bridgeEdges'])}); "
            f"distillation saves {distillation['tokensSaved']} tokens ({distillation['compressionRatio']:.2f}x)."
        )
    if contract_result is not None:
        status_word = "PASSED" if contract_result["ok"] else "FAILED"
        print(
            f"Round-trip v1 contract check: {status_word} "
            f"({contract_result['serializedBytes']} bytes, {contract_result['edgeCount']} edges)."
        )
        if not contract_result["ok"]:
            print(
                f"Contract failures: {', '.join(contract_result['failedChecks'])}",
                file=sys.stderr,
            )
            return 1
    if "evalReport" in patch:
        er = patch["evalReport"]
        print(
            f"Tuned MemoryLabConfig: MRR={er['bestMrr']:.4f} (delta {er['mrrDelta']:+.4f}), "
            f"NDCG@10={er['bestNdcgAt10']:.4f}, Recall@5={er['bestRecallAt5']:.4f}."
        )
    print(f"Next: openmemory colab import-patch {args.out} --dry-run")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
