"""Unit and CLI integration tests for openmemory_rerank.py and unified run_pipeline.py flags."""

from __future__ import annotations

from datetime import datetime, timezone
import json
from pathlib import Path
import sys
import tempfile
import unittest

COLAB_DIR = Path(__file__).resolve().parent
if str(COLAB_DIR) not in sys.path:
    sys.path.insert(0, str(COLAB_DIR))

from openmemory_ml import EvalCase, encode_memories  # noqa: E402
from openmemory_rerank import (  # noqa: E402
    benchmark_rerankers,
    compute_bm25_scores,
    expand_query_rocchio,
    format_rerank_and_hard_negatives_markdown,
    mine_hard_negatives,
    reciprocal_rank_fusion,
)
from run_pipeline import build_demo_export, main as run_pipeline_main  # noqa: E402

FIXED_NOW = datetime(2026, 12, 29, 12, 0, 0, tzinfo=timezone.utc)


def _sample_eval_cases() -> list[EvalCase]:
    return [
        EvalCase(
            query="Bun TypeScript monorepo scripts preference",
            expected_ids=("mem_bun_pref_2", "mem_bun_pref_1"),
            category="direct",
        ),
        EvalCase(
            query="Cloudflare Durable Object SQLite Vectorize retrieval",
            expected_ids=("mem_cf_vectorize", "mem_cf_do"),
            category="graph_bridge",
        ),
        EvalCase(
            query="local API authentication integration tests database SQLite",
            expected_ids=("mem_db_new",),
            category="temporal_recency",
        ),
        EvalCase(
            query="vectorize index rebuild latency incident status",
            expected_ids=("mem_decay_episode_new",),
            category="temporal_recency",
        ),
    ]


class OpenMemoryRerankTests(unittest.TestCase):
    def test_bm25_scores_prioritize_rare_exact_terms_and_length_norm(self) -> None:
        memories = [
            {
                "id": "m_exact",
                "content": "Miniflare SQLite authentication integration harness",
                "tags": ["miniflare"],
            },
            {
                "id": "m_noisy",
                "content": "authentication " + " ".join(["filler"] * 25) + " harness",
                "tags": [],
            },
            {
                "id": "m_unrelated",
                "content": "Prefer Bun over Node for monorepo scripts",
                "tags": ["bun"],
            },
        ]
        scores = compute_bm25_scores(memories, "Miniflare authentication")
        self.assertGreater(scores["m_exact"], scores["m_noisy"])
        self.assertGreater(scores["m_noisy"], scores["m_unrelated"])
        self.assertEqual(scores["m_unrelated"], 0.0)

    def test_reciprocal_rank_fusion_respects_consensus_and_weights(self) -> None:
        rankings = {
            "dense": ["a", "b", "c"],
            "bm25": ["b", "a", "c"],
            "graph": ["b", "c", "a"],
        }
        fused = reciprocal_rank_fusion(rankings, k=10)
        self.assertEqual(fused[0][0], "b")
        weighted = reciprocal_rank_fusion(
            rankings, k=10, weights={"dense": 5.0, "bm25": 0.2, "graph": 0.1}
        )
        self.assertEqual(weighted[0][0], "a")

    def test_rocchio_query_expansion_moves_toward_positives_and_away_from_negatives(
        self,
    ) -> None:
        q = (1.0, 0.0, 0.0)
        embs = {
            "pos": (0.0, 1.0, 0.0),
            "neg": (0.0, 0.0, 1.0),
        }
        expanded = expand_query_rocchio(
            q, embs, positive_ids=("pos",), negative_ids=("neg",), alpha=1.0, beta=0.5, gamma=0.25
        )
        self.assertEqual(len(expanded), 3)
        self.assertGreater(expanded[1], 0.0)
        self.assertLess(expanded[2], 0.0)
        norm = sum(v * v for v in expanded) ** 0.5
        self.assertAlmostEqual(norm, 1.0, places=6)

    def test_mine_hard_negatives_detects_stale_supersession_distractors(self) -> None:
        export = build_demo_export()
        embs = encode_memories(export, encoder="tfidf")
        mined = mine_hard_negatives(
            export, _sample_eval_cases(), embeddings=embs, top_k=5, now=FIXED_NOW
        )
        self.assertEqual(mined["evaluatedQueries"], 4)
        self.assertGreater(mined["totalDistractors"], 0)
        self.assertIn("stale_supersession_distractor", mined["reasonBreakdown"])
        # mem_db_old should be flagged as a hard negative for the SQLite auth query
        db_entry = next(
            item
            for item in mined["hardNegativeEvalPack"]
            if "authentication" in item["query"]
        )
        self.assertIn("mem_db_old", db_entry["hardNegativeIds"])

    def test_benchmark_rerankers_evaluates_all_six_strategies_and_formats_markdown(
        self,
    ) -> None:
        export = build_demo_export()
        embs = encode_memories(export, encoder="tfidf")
        cases = _sample_eval_cases()
        report = benchmark_rerankers(
            export, cases, embeddings=embs, now=FIXED_NOW
        )
        expected_strategies = {
            "dense_only",
            "bm25_only",
            "linear_hybrid",
            "rrf_4signal",
            "rrf_plus_rocchio",
            "rrf_calibrated",
        }
        self.assertEqual(set(report["strategies"].keys()), expected_strategies)
        self.assertIn(report["bestStrategy"], expected_strategies)
        self.assertAlmostEqual(
            sum(report["recommendedRrfWeights"].values()), 1.0, places=3
        )
        self.assertEqual(len(report["queryRankShifts"]), len(cases))

        mined = mine_hard_negatives(
            export, cases, embeddings=embs, now=FIXED_NOW
        )
        md = format_rerank_and_hard_negatives_markdown(report, mined)
        self.assertIn("Multi-Signal Reranker Benchmark", md)
        self.assertIn("Hard-Negative Mining", md)
        self.assertIn("rrf_calibrated", md)

    def test_notebook_07_is_valid_nbformat_and_cli_unified_flags_succeed(self) -> None:
        nb_path = COLAB_DIR / "07_reranking_and_hard_negatives.ipynb"
        nb = json.loads(nb_path.read_text(encoding="utf-8"))
        self.assertEqual(nb["nbformat"], 4)
        self.assertGreaterEqual(len(nb["cells"]), 6)
        code_cells = [c for c in nb["cells"] if c["cell_type"] == "code"]
        self.assertTrue(
            any("benchmark_rerankers" in "".join(c["source"]) for c in code_cells)
        )
        for idx, cell in enumerate(code_cells):
            compile("".join(cell["source"]), f"{nb_path.name}#cell{idx}", "exec")

        with tempfile.TemporaryDirectory() as td:
            td_path = Path(td)
            patch_out = td_path / "patch.json"
            report_out = td_path / "report.md"
            hn_out = td_path / "hard-negatives.json"
            rc = run_pipeline_main(
                [
                    "--demo",
                    "--auto-calibrate-clusters",
                    "--pack-eval",
                    "--rerank-eval",
                    "--hard-negatives-out",
                    str(hn_out),
                    "--out",
                    str(patch_out),
                    "--report",
                    str(report_out),
                ]
            )
            self.assertEqual(rc, 0)
            self.assertTrue(patch_out.exists())
            self.assertTrue(hn_out.exists())
            report_text = report_out.read_text(encoding="utf-8")
            self.assertIn("Cluster Threshold Calibration", report_text)
            self.assertIn("RAG Token-Budget Context Packing", report_text)
            self.assertIn("Multi-Signal Reranker Benchmark", report_text)
            hn_data = json.loads(hn_out.read_text(encoding="utf-8"))
            self.assertGreater(hn_data["evaluatedQueries"], 0)


if __name__ == "__main__":
    unittest.main()
