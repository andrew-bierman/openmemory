from datetime import datetime, timezone
import json
from pathlib import Path
import unittest

from openmemory_benchmark import (
    compare_embedding_spaces,
    compute_cluster_silhouette,
    estimate_token_count,
    format_benchmark_markdown,
    optimize_context_packing,
    sweep_cluster_thresholds,
)
from openmemory_ml import (
    EvalCase,
    build_bag_of_words_embeddings,
    build_tfidf_embeddings,
)
import run_pipeline

COLAB_DIR = Path(__file__).resolve().parent


class OpenMemoryBenchmarkTest(unittest.TestCase):
    def setUp(self) -> None:
        self.demo = run_pipeline.build_demo_export()
        self.now = datetime(2026, 12, 29, tzinfo=timezone.utc)

    def test_estimate_token_count(self) -> None:
        self.assertEqual(estimate_token_count(""), 0)
        self.assertEqual(estimate_token_count("   "), 0)
        self.assertGreater(
            estimate_token_count("Cloudflare Durable Objects store tenant graphs"),
            5,
        )

    def test_compute_cluster_silhouette_separates_orthogonal_clusters(self) -> None:
        embeddings = {
            "a1": [1.0, 0.0],
            "a2": [0.99, 0.05],
            "b1": [0.0, 1.0],
            "b2": [0.05, 0.99],
        }
        sil = compute_cluster_silhouette([["a1", "a2"], ["b1", "b2"]], embeddings)
        self.assertGreater(sil["meanSilhouette"], 0.9)
        self.assertEqual(sil["evaluatedNodes"], 4)
        self.assertEqual(len(sil["perCluster"]), 2)

        # Single cluster returns 0.0 cleanly
        single = compute_cluster_silhouette([["a1", "a2"]], embeddings)
        self.assertEqual(single["meanSilhouette"], 0.0)

    def test_sweep_cluster_thresholds_recommends_separating_threshold(self) -> None:
        sweep = sweep_cluster_thresholds(self.demo)
        self.assertEqual(len(sweep["sweep"]), 6)
        self.assertIsNotNone(sweep["best"])
        self.assertGreaterEqual(sweep["recommendedThreshold"], 0.30)
        self.assertLessEqual(sweep["recommendedThreshold"], 0.80)

    def test_optimize_context_packing_reduces_redundancy_with_mmr(self) -> None:
        cases = [
            EvalCase(
                query="bun typescript monorepo scripts",
                expected_ids=("mem_bun_pref_1", "mem_bun_conflict"),
            ),
            EvalCase(
                query="cloudflare durable objects vectorize",
                expected_ids=("mem_cf_do", "mem_cf_vectorize"),
            ),
        ]
        report = optimize_context_packing(
            self.demo,
            cases,
            token_budgets=(40, 80, 160),
            mmr_lambda=0.65,
            now=self.now,
        )
        self.assertEqual(len(report["budgets"]), 3)
        self.assertIn(report["bestStrategy"], {"greedy", "mmr", "graph_expanded"})
        # At a tight 40-token budget, MMR should achieve <= greedy redundancy
        tight = report["budgets"][0]["strategies"]
        self.assertLessEqual(
            tight["mmr"]["meanRedundancy"],
            tight["greedy"]["meanRedundancy"] + 0.05,
        )

    def test_compare_embedding_spaces_and_markdown_report(self) -> None:
        cases = [
            EvalCase(
                query="cloudflare durable objects sqlite",
                expected_ids=("mem_cf_do",),
            ),
            EvalCase(
                query="bun typescript monorepo",
                expected_ids=("mem_bun_pref_1", "mem_bun_pref_2"),
            ),
        ]
        bow_embs = build_bag_of_words_embeddings(self.demo["memories"])
        tfidf_embs, tfidf_q = build_tfidf_embeddings(
            self.demo["memories"], [c.query for c in cases]
        )
        comp = compare_embedding_spaces(
            self.demo,
            cases,
            space_a_name="bow",
            space_a_embeddings=bow_embs,
            space_b_name="tfidf",
            space_b_embeddings=tfidf_embs,
            space_b_queries=tfidf_q,
            now=self.now,
        )
        self.assertIn(comp["winner"], {"bow", "tfidf"})
        self.assertGreaterEqual(comp["knnOverlapAtK"], 0.0)
        self.assertLessEqual(comp["knnOverlapAtK"], 1.0)
        self.assertIn("bow", comp["spaces"])
        self.assertIn("tfidf", comp["spaces"])

        sil_sweep = sweep_cluster_thresholds(self.demo, embeddings=tfidf_embs)
        packing = optimize_context_packing(
            self.demo,
            cases,
            token_budgets=(64, 128),
            embeddings=tfidf_embs,
            query_embeddings=tfidf_q,
            now=self.now,
        )
        md = format_benchmark_markdown(sil_sweep, packing, comp)
        self.assertIn("## Cluster Threshold Calibration", md)
        self.assertIn("## RAG Token-Budget Context Packing", md)
        self.assertIn("## Embedding Space Comparison", md)

    def test_rag_packing_notebook_is_valid_nbformat_and_syntax_clean(self) -> None:
        nb_path = COLAB_DIR / "05_rag_context_packing_eval.ipynb"
        nb = json.loads(nb_path.read_text(encoding="utf-8"))
        self.assertEqual(nb.get("nbformat"), 4)
        self.assertGreaterEqual(len(nb.get("cells", [])), 4)
        for idx, cell in enumerate(nb["cells"]):
            if cell.get("cell_type") != "code":
                continue
            src = "".join(cell.get("source", []))
            filtered = "\n".join(
                line for line in src.splitlines() if not line.lstrip().startswith(("!", "%"))
            )
            compile(filtered, f"05_rag_context_packing_eval.ipynb:cell_{idx}", "exec")


if __name__ == "__main__":
    unittest.main()
