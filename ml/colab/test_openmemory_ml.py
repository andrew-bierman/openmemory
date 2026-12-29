from datetime import datetime, timezone
import json
from pathlib import Path
import tempfile
import unittest

from openmemory_ml import (
    EvalCase,
    TfidfVectorizer,
    auto_tune_memory_lab_config,
    build_tfidf_embeddings,
    compute_decay_freshness,
    compute_embedding_projection,
    compute_graph_modularity,
    cosine_similarity,
    detect_communities_label_propagation,
    discover_clusters_and_contradictions,
    discover_latent_edges_and_communities,
    encode_memories,
    evaluate_retrieval,
    evaluate_temporal_decay,
    export_colab_patch,
    format_patch_markdown_report,
    generate_eval_cases_from_graph,
    simulate_decay_curves,
    validate_colab_patch,
)
import run_pipeline

COLAB_DIR = Path(__file__).resolve().parent


class OpenMemoryMlTest(unittest.TestCase):
    def setUp(self) -> None:
        self.export = {
            "version": 1,
            "memories": [
                {
                    "id": "mem_1",
                    "content": "Prefer Bun over Node for all TypeScript monorepo scripts",
                    "tags": ["tooling", "bun"],
                    "type": "preference",
                    "status": "active",
                    "isLatest": True,
                    "createdAt": "2026-12-01T00:00:00Z",
                    "updatedAt": "2026-12-01T00:00:00Z",
                },
                {
                    "id": "mem_2",
                    "content": "Prefer Bun over Node for TypeScript monorepo scripts",
                    "tags": ["tooling", "bun"],
                    "type": "preference",
                    "status": "active",
                    "isLatest": True,
                    "createdAt": "2026-12-02T00:00:00Z",
                    "updatedAt": "2026-12-02T00:00:00Z",
                },
                {
                    "id": "mem_3",
                    "content": "Do not use Bun for legacy Python worker scripts",
                    "tags": ["tooling", "bun"],
                    "type": "decision",
                    "status": "active",
                    "isLatest": True,
                    "createdAt": "2026-12-03T00:00:00Z",
                    "updatedAt": "2026-12-03T00:00:00Z",
                },
                {
                    "id": "mem_4",
                    "content": "OpenMemory stores per-tenant graphs in Cloudflare Durable Objects",
                    "tags": ["cloudflare", "architecture"],
                    "type": "fact",
                    "status": "active",
                    "isLatest": True,
                    "createdAt": "2026-12-04T00:00:00Z",
                    "updatedAt": "2026-12-04T00:00:00Z",
                },
            ],
            "edges": [
                {
                    "sourceId": "mem_1",
                    "targetId": "mem_4",
                    "relationship": "supports",
                    "weight": 0.8,
                }
            ],
        }

    def test_shared_tfidf_vector_space_aligns_memories_and_queries(self) -> None:
        mem_vecs, q_vecs = build_tfidf_embeddings(
            self.export["memories"],
            ["bun typescript monorepo", "cloudflare durable objects"],
        )
        self.assertEqual(len(mem_vecs["mem_1"]), len(q_vecs["bun typescript monorepo"]))
        self.assertGreater(
            cosine_similarity(mem_vecs["mem_1"], q_vecs["bun typescript monorepo"]),
            0.5,
        )
        self.assertGreater(
            cosine_similarity(mem_vecs["mem_4"], q_vecs["cloudflare durable objects"]),
            0.5,
        )
        self.assertLess(
            cosine_similarity(mem_vecs["mem_1"], q_vecs["cloudflare durable objects"]),
            0.1,
        )

    def test_encode_memories_uses_exported_vectors_in_auto_mode(self) -> None:
        payload = {
            "version": 1,
            "memories": [
                {
                    "id": "a",
                    "content": "alpha",
                    "status": "active",
                    "isLatest": True,
                    "embedding": [1.0, 0.0],
                },
                {
                    "id": "b",
                    "content": "beta",
                    "status": "active",
                    "isLatest": True,
                    "embedding": [0.0, 1.0],
                },
            ],
        }
        vectors = encode_memories(payload, encoder="auto")
        self.assertEqual(vectors["a"], [1.0, 0.0])
        self.assertEqual(vectors["b"], [0.0, 1.0])

    def test_clusters_and_contradictions_with_summaries_and_projection(self) -> None:
        embeddings = {
            "mem_1": [0.99, 0.1, 0.0],
            "mem_2": [0.99, 0.11, 0.0],
            "mem_3": [0.92, 0.35, 0.0],
            "mem_4": [0.0, 0.0, 1.0],
        }
        report = discover_clusters_and_contradictions(self.export, embeddings)
        self.assertEqual(len(report["mergeCandidates"]), 1)
        merge = report["mergeCandidates"][0]
        self.assertEqual(merge["sourceId"], "mem_1")
        self.assertEqual(merge["targetId"], "mem_2")
        self.assertEqual(merge["newerId"], "mem_2")
        self.assertEqual(merge["suggestedAction"], "merge_keep_newer")
        self.assertGreaterEqual(len(report["contradictionCandidates"]), 1)
        self.assertIn("reason", report["contradictionCandidates"][0])
        self.assertIn(["mem_1", "mem_2", "mem_3"], report["clusters"])
        self.assertEqual(len(report["clusterSummaries"]), 1)
        summary = report["clusterSummaries"][0]
        self.assertEqual(summary["size"], 3)
        self.assertIn(summary["medoidId"], {"mem_1", "mem_2", "mem_3"})
        self.assertEqual(len(summary["centroid2d"]), 2)
        self.assertEqual(set(report["projections"].keys()), {"mem_1", "mem_2", "mem_3", "mem_4"})

    def test_supersession_and_antonym_contradictions(self) -> None:
        demo = run_pipeline.build_demo_export()
        report = discover_clusters_and_contradictions(
            demo,
            cluster_threshold=0.4,
            duplicate_threshold=0.82,
            contradiction_threshold=0.35,
        )
        pairs = {
            frozenset((c["sourceId"], c["targetId"])): c
            for c in report["contradictionCandidates"]
        }
        db_key = frozenset(("mem_db_old", "mem_db_new"))
        self.assertIn(db_key, pairs)
        self.assertEqual(pairs[db_key]["suggestedAction"], "supersede_older")
        self.assertEqual(pairs[db_key]["newerId"], "mem_db_new")
        self.assertEqual(pairs[db_key]["olderId"], "mem_db_old")

    def test_projection_pca_fallback_is_deterministic_and_bounded(self) -> None:
        embeddings = {
            "a": [1.0, 0.0, 0.0],
            "b": [0.9, 0.2, 0.0],
            "c": [0.0, 1.0, 0.1],
            "d": [0.0, 0.1, 1.0],
        }
        p1 = compute_embedding_projection(embeddings, method="pca", n_components=2)
        p2 = compute_embedding_projection(embeddings, method="pca", n_components=2)
        self.assertEqual(p1, p2)
        for coords in p1.values():
            self.assertEqual(len(coords), 2)
            for value in coords:
                self.assertGreaterEqual(value, -1.0)
                self.assertLessEqual(value, 1.0)

    def test_latent_edges_communities_and_modularity(self) -> None:
        embeddings = {
            "mem_1": [1.0, 0.0],
            "mem_2": [0.98, 0.05],
            "mem_3": [0.0, 1.0],
            "mem_4": [0.1, 0.99],
        }
        report = discover_latent_edges_and_communities(
            self.export, embeddings, top_k=1, min_similarity=0.8
        )
        pairs = {(e["sourceId"], e["targetId"]) for e in report["suggestedEdges"]}
        self.assertIn(("mem_1", "mem_2"), pairs)
        self.assertGreaterEqual(len(report["communities"]), 1)
        self.assertGreaterEqual(len(report["labelPropagationCommunities"]), 1)
        self.assertIsInstance(report["modularity"], float)

        # Two disconnected cliques should yield positive modularity
        adj = {
            "a": {"b": 1.0},
            "b": {"a": 1.0},
            "c": {"d": 1.0},
            "d": {"c": 1.0},
        }
        lpa = detect_communities_label_propagation(["a", "b", "c", "d"], adj)
        self.assertEqual(len(lpa), 2)
        self.assertGreater(compute_graph_modularity(lpa, adj), 0.4)

    def test_decay_curves_and_temporal_eval(self) -> None:
        profile_90 = compute_decay_freshness(90, "profile", "fademem", 45)
        episode_90 = compute_decay_freshness(90, "episode", "fademem", 45)
        none_90 = compute_decay_freshness(90, "episode", "none", 45)
        self.assertGreater(profile_90, episode_90)
        self.assertEqual(none_90, 1.0)

        curves = simulate_decay_curves(decay_model="fademem", half_life_days=45)
        self.assertIn("profile", curves)
        self.assertIn("episode", curves)
        self.assertEqual(curves["profile"][0]["freshness"], 1.0)

        demo = run_pipeline.build_demo_export()
        cases = [
            EvalCase(
                query="vectorize index rebuild recall",
                expected_ids=("mem_decay_episode_new",),
                category="temporal",
            ),
            EvalCase(
                query="cloudflare durable objects sqlite",
                expected_ids=("mem_cf_do",),
                category="architecture",
            ),
        ]
        sweep = evaluate_temporal_decay(
            demo, cases, now=datetime(2026, 12, 29, tzinfo=timezone.utc)
        )
        self.assertIsNotNone(sweep["best"])
        self.assertGreaterEqual(len(sweep["sweep"]), 5)
        self.assertEqual(
            sum(sweep["ageBuckets"].values()), len(demo["memories"])
        )

    def test_auto_tune_memory_lab_config_and_ir_metrics(self) -> None:
        now = datetime(2026, 12, 20, tzinfo=timezone.utc)
        cases = [
            EvalCase(query="bun typescript monorepo", expected_ids=("mem_1", "mem_2")),
            EvalCase(query="cloudflare durable objects", expected_ids=("mem_4",)),
        ]
        metrics = evaluate_retrieval(self.export, cases, now=now)
        self.assertGreater(metrics["mrr"], 0.8)
        self.assertGreater(metrics["ndcgAt10"], 0.8)
        self.assertGreater(metrics["recallAt5"], 0.8)
        self.assertEqual(len(metrics["perQuery"]), 2)

        result = auto_tune_memory_lab_config(
            self.export, cases, now=now, metric="composite"
        )
        self.assertGreater(result["bestMrr"], 0.8)
        self.assertGreaterEqual(len(result["leaderboard"]), 5)
        self.assertEqual(result["config"]["version"], 1)
        self.assertIn("retrieval", result["config"])
        self.assertIn("evolution", result["config"])
        self.assertIn("decayComparison", result)

    def test_generate_eval_cases_from_graph(self) -> None:
        demo = run_pipeline.build_demo_export()
        cases = generate_eval_cases_from_graph(demo, max_cases=6)
        self.assertEqual(len(cases), 6)
        for case in cases:
            self.assertTrue(case.query)
            self.assertTrue(case.expected_ids)

    def test_export_colab_patch_validation_and_markdown_report(self) -> None:
        patch = export_colab_patch(
            self.export,
            embeddings={
                "mem_1": [1.0, 0.0],
                "mem_2": [0.98, 0.05],
                "mem_3": [0.0, 1.0],
                "mem_4": [0.1, 0.99],
            },
            eval_cases=[
                EvalCase(query="bun typescript monorepo", expected_ids=("mem_1",)),
            ],
        )
        self.assertEqual(validate_colab_patch(patch), [])
        self.assertEqual(patch["version"], 1)
        self.assertIn("edges", patch["bulkEdgesPayload"])
        self.assertIn("mergeCandidates", patch["reviewQueue"])
        self.assertIn("tunedConfig", patch)
        self.assertIn("evalReport", patch)
        self.assertIn("summary", patch)

        report = format_patch_markdown_report(patch, self.export)
        self.assertIn("# OpenMemory Colab ML Report", report)
        self.assertIn("Retrieval & Temporal-Decay Eval", report)

        # Invalid patch triggers validation errors
        bad_errors = validate_colab_patch({"version": 2, "bulkEdgesPayload": {}})
        self.assertGreaterEqual(len(bad_errors), 2)

    def test_cli_pipeline_demo_end_to_end(self) -> None:
        cache_tmp = Path.home() / ".cache" / "openmemory-neon" / "tmp"
        cache_tmp.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=cache_tmp) as tmp_dir:
            out_patch = Path(tmp_dir) / "patch.json"
            out_report = Path(tmp_dir) / "report.md"
            code = run_pipeline.main(
                [
                    "--demo",
                    "--out",
                    str(out_patch),
                    "--report",
                    str(out_report),
                ]
            )
            self.assertEqual(code, 0)
            patch = json.loads(out_patch.read_text(encoding="utf-8"))
            self.assertEqual(validate_colab_patch(patch), [])
            self.assertGreater(patch["summary"]["suggestedEdges"], 0)
            self.assertGreater(patch["summary"]["contradictionCandidateCount"], 0)
            self.assertIn("tunedConfig", patch)
            self.assertIn("# OpenMemory Colab ML Report", out_report.read_text(encoding="utf-8"))

    def test_notebooks_are_valid_nbformat_and_syntax_clean(self) -> None:
        notebooks = [
            "openmemory_colab.ipynb",
            "01_clustering_and_dedup.ipynb",
            "02_temporal_decay_and_retrieval_eval.ipynb",
        ]
        for name in notebooks:
            nb_path = COLAB_DIR / name
            self.assertTrue(nb_path.exists(), f"Missing notebook {name}")
            nb = json.loads(nb_path.read_text(encoding="utf-8"))
            self.assertEqual(nb.get("nbformat"), 4)
            self.assertGreaterEqual(len(nb.get("cells", [])), 4)
            for idx, cell in enumerate(nb["cells"]):
                if cell.get("cell_type") != "code":
                    continue
                src = "".join(cell.get("source", []))
                # Skip magic/shell lines starting with ! or %
                filtered = "\n".join(
                    line for line in src.splitlines() if not line.lstrip().startswith(("!", "%"))
                )
                compile(filtered, f"{name}:cell_{idx}", "exec")

    def test_tfidf_top_terms(self) -> None:
        vec = TfidfVectorizer().fit(
            [
                "cloudflare durable objects sqlite graph",
                "bun typescript monorepo scripts",
            ]
        )
        terms = vec.top_terms_for_texts(["cloudflare durable objects"], top_n=2)
        self.assertEqual(len(terms), 2)
        self.assertIn("cloudflare", terms)


if __name__ == "__main__":
    unittest.main()
