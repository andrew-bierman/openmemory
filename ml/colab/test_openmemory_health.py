from datetime import datetime, timezone
import json
from pathlib import Path
import tempfile
import unittest

from openmemory_health import (
    analyze_graph_health,
    compute_pagerank_centrality,
    diff_colab_patches,
    format_health_and_ablation_markdown,
    run_retrieval_ablation,
)
from openmemory_ml import EvalCase, export_colab_patch, generate_eval_cases_from_graph
import run_pipeline

COLAB_DIR = Path(__file__).resolve().parent


class OpenMemoryHealthAndAblationTest(unittest.TestCase):
    def setUp(self) -> None:
        self.demo = run_pipeline.build_demo_export()
        self.now = datetime(2026, 12, 29, tzinfo=timezone.utc)

    def test_pagerank_centrality_ranks_hub_highest(self) -> None:
        nodes = ["hub", "a", "b", "c", "orphan"]
        edges = [
            {"sourceId": "hub", "targetId": "a", "weight": 0.9},
            {"sourceId": "hub", "targetId": "b", "weight": 0.9},
            {"sourceId": "hub", "targetId": "c", "weight": 0.9},
        ]
        ranked = compute_pagerank_centrality(nodes, edges)
        self.assertEqual(ranked[0]["memoryId"], "hub")
        self.assertEqual(ranked[0]["degree"], 3)
        self.assertAlmostEqual(sum(r["pagerank"] for r in ranked), 1.0, places=4)
        self.assertEqual(ranked[-1]["memoryId"], "orphan")

    def test_analyze_graph_health_scores_and_stale_triage(self) -> None:
        health = analyze_graph_health(self.demo, now=self.now)
        self.assertGreaterEqual(health["healthScore"], 0)
        self.assertLessEqual(health["healthScore"], 100)
        self.assertEqual(health["metrics"]["activeMemories"], len(self.demo["memories"]))
        self.assertEqual(health["metrics"]["edgeCount"], len(self.demo["edges"]))
        self.assertEqual(health["topHubs"][0]["memoryId"], "mem_cf_do")
        # mem_decay_episode_old (July 2026) exceeds 30d stale episode threshold
        stale_ids = {row["memoryId"] for row in health["staleCandidates"]}
        self.assertIn("mem_decay_episode_old", stale_ids)
        self.assertTrue(health["recommendations"])

    def test_run_retrieval_ablation_and_latent_edge_lift(self) -> None:
        cases = [
            EvalCase(
                query="cloudflare durable objects sqlite",
                expected_ids=("mem_cf_do", "mem_cf_d1"),
            ),
            EvalCase(
                query="bun typescript monorepo scripts",
                expected_ids=("mem_bun_pref_1", "mem_bun_pref_2"),
            ),
            EvalCase(
                query="vectorize index rebuild recall",
                expected_ids=("mem_decay_episode_new",),
            ),
        ]
        ablation = run_retrieval_ablation(self.demo, cases, now=self.now)
        names = [row["name"] for row in ablation["variants"]]
        self.assertEqual(
            names,
            [
                "full_hybrid",
                "semantic_only",
                "keyword_only",
                "no_graph_ppr",
                "no_temporal_decay",
                "with_latent_edges",
            ],
        )
        self.assertIn(
            ablation["strongestSignal"],
            {"semantic", "keyword", "graph_ppr", "temporal_decay"},
        )
        self.assertGreaterEqual(ablation["latentEdgeLift"]["addedEdgeCount"], 1)

    def test_diff_colab_patches_tracks_added_and_resolved_items(self) -> None:
        before = {
            "version": 1,
            "bulkEdgesPayload": {
                "edges": [
                    {"sourceId": "a", "targetId": "b", "relationship": "relates_to", "weight": 0.8},
                    {"sourceId": "c", "targetId": "d", "relationship": "relates_to", "weight": 0.7},
                ]
            },
            "reviewQueue": {
                "mergeCandidates": [{"sourceId": "a", "targetId": "b", "similarity": 0.9}],
                "contradictionCandidates": [{"sourceId": "x", "targetId": "y", "similarity": 0.7}],
            },
            "clusterSummaries": [{"clusterId": "cluster_01"}],
            "summary": {"modularity": 0.4},
            "bestMrr": 0.8,
        }
        after = {
            "version": 1,
            "bulkEdgesPayload": {
                "edges": [
                    {"sourceId": "a", "targetId": "b", "relationship": "relates_to", "weight": 0.82},
                    {"sourceId": "e", "targetId": "f", "relationship": "relates_to", "weight": 0.88},
                ]
            },
            "reviewQueue": {
                "mergeCandidates": [],
                "contradictionCandidates": [
                    {"sourceId": "x", "targetId": "y", "similarity": 0.7},
                    {"sourceId": "m", "targetId": "n", "similarity": 0.75},
                ],
            },
            "clusterSummaries": [{"clusterId": "cluster_01"}, {"clusterId": "cluster_02"}],
            "summary": {"modularity": 0.55},
            "bestMrr": 0.91,
        }
        diff = diff_colab_patches(before, after)
        self.assertEqual(len(diff["addedEdges"]), 1)
        self.assertEqual(len(diff["removedEdges"]), 1)
        self.assertEqual(diff["retainedEdgeCount"], 1)
        self.assertEqual(diff["resolvedMergeCandidates"], [("a", "b")])
        self.assertEqual(diff["newContradictions"], [("m", "n")])
        self.assertEqual(diff["modularityDelta"], 0.15)
        self.assertEqual(diff["clusterCountDelta"], 1)
        self.assertEqual(diff["mrrDelta"], 0.11)

    def test_markdown_and_cli_diff_against_end_to_end(self) -> None:
        health = analyze_graph_health(self.demo, now=self.now)
        cases = generate_eval_cases_from_graph(self.demo, max_cases=6)
        ablation = run_retrieval_ablation(self.demo, cases, now=self.now)
        md = format_health_and_ablation_markdown(health, ablation)
        self.assertIn("## Graph Health Scorecard", md)
        self.assertIn("## Retrieval Signal Ablation", md)

        cache_tmp = Path.home() / ".cache" / "openmemory-neon" / "tmp"
        cache_tmp.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=cache_tmp) as tmp_dir:
            prev_path = Path(tmp_dir) / "prev.json"
            out_path = Path(tmp_dir) / "next.json"
            report_path = Path(tmp_dir) / "report.md"
            prev_patch = export_colab_patch(self.demo, min_edge_similarity=0.95)
            prev_path.write_text(json.dumps(prev_patch), encoding="utf-8")

            code = run_pipeline.main(
                [
                    "--demo",
                    "--out",
                    str(out_path),
                    "--report",
                    str(report_path),
                    "--diff-against",
                    str(prev_path),
                ]
            )
            self.assertEqual(code, 0)
            report_text = report_path.read_text(encoding="utf-8")
            self.assertIn("## Graph Health Scorecard", report_text)
            self.assertIn("## Retrieval Signal Ablation", report_text)
            self.assertIn("## Patch Diff vs Previous Run", report_text)

    def test_health_ablation_notebook_is_valid_nbformat_and_syntax_clean(self) -> None:
        nb_path = COLAB_DIR / "03_graph_health_and_ablation.ipynb"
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
            compile(filtered, f"03_graph_health_and_ablation.ipynb:cell_{idx}", "exec")


if __name__ == "__main__":
    unittest.main()
