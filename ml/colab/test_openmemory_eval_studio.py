"""Unit tests for synthetic ground-truth benchmark generator, NMI/ARI scorer, and retrieval fairness auditor."""

from __future__ import annotations

from datetime import datetime, timezone
import json
from pathlib import Path
import unittest

from openmemory_eval_studio import (
    audit_retrieval_fairness_and_coverage,
    compute_clustering_nmi_and_ari,
    evaluate_pipeline_against_ground_truth,
    format_eval_studio_markdown,
    generate_synthetic_memory_graph,
)
from openmemory_ml import EvalCase

NOW = datetime(2026, 12, 30, 12, 0, 0, tzinfo=timezone.utc)


class OpenMemoryEvalStudioTests(unittest.TestCase):
    def test_nmi_and_ari_exact_identities(self) -> None:
        truth = {"a": "t1", "b": "t1", "c": "t2", "d": "t2"}
        # Exact permutation of cluster IDs must yield NMI=1.0 and ARI=1.0
        perfect = {"a": "c9", "b": "c9", "c": "c1", "d": "c1"}
        scores = compute_clustering_nmi_and_ari(truth, perfect)
        self.assertEqual(scores["nmi"], 1.0)
        self.assertEqual(scores["ari"], 1.0)

        # All-in-one-cluster collapse must yield NMI=0.0 and ARI=0.0
        collapsed = {k: "only" for k in truth}
        c_scores = compute_clustering_nmi_and_ari(truth, collapsed)
        self.assertEqual(c_scores["nmi"], 0.0)
        self.assertEqual(c_scores["ari"], 0.0)

    def test_synthetic_benchmark_scores_ground_truth_pipeline(self) -> None:
        bundle = generate_synthetic_memory_graph(
            seed=7,
            num_topics=4,
            memories_per_topic=4,
            include_duplicates=True,
            include_contradictions=True,
            now=NOW,
        )
        gt = bundle["groundTruth"]
        self.assertEqual(len(gt["duplicatePairs"]), 4)
        self.assertEqual(len(gt["contradictionPairs"]), 4)
        self.assertGreaterEqual(len(bundle["evalCases"]), 8)

        report = evaluate_pipeline_against_ground_truth(bundle, now=NOW)
        self.assertGreater(report["clustering"]["nmi"], 0.5)
        self.assertGreater(report["duplicates"]["recall"], 0.5)
        self.assertGreater(report["contradictions"]["recall"], 0.5)
        self.assertGreater(report["retrieval"]["mrr"], 0.5)

    def test_fairness_audit_detects_hub_monopoly_and_formats_markdown(self) -> None:
        # 10 memories, 1 super-hub linked to everything and matching every query
        memories = [
            {
                "id": "super_hub",
                "type": "fact",
                "content": "Cloudflare Workers SQLite OAuth PKCE Bun React memory architecture hub",
                "tags": ["hub"],
                "updatedAt": "2026-12-30T11:00:00Z",
            }
        ]
        edges = []
        for i in range(1, 10):
            memories.append(
                {
                    "id": f"leaf_{i}",
                    "type": "episode",
                    "content": f"Isolated log note number {i} without shared terms",
                    "tags": ["log"],
                    "updatedAt": "2026-06-01T10:00:00Z",
                }
            )
            edges.append(
                {
                    "sourceId": "super_hub",
                    "targetId": f"leaf_{i}",
                    "relationship": "relates_to",
                    "weight": 0.9,
                }
            )

        export_payload = {"version": 1, "memories": memories, "edges": edges}
        cases = [
            EvalCase(query="Cloudflare Workers", expected_ids=("super_hub",)),
            EvalCase(query="SQLite OAuth", expected_ids=("super_hub",)),
            EvalCase(query="PKCE Bun React", expected_ids=("super_hub",)),
        ]

        fairness = audit_retrieval_fairness_and_coverage(
            export_payload, cases, top_k=1, now=NOW
        )
        self.assertGreater(fairness["giniExposure"], 0.5)
        self.assertGreaterEqual(fairness["top3ExposureShare"], 0.55)
        self.assertEqual(fairness["topExposedMemories"][0]["memoryId"], "super_hub")
        self.assertGreaterEqual(len(fairness["alerts"]), 1)

        bundle = generate_synthetic_memory_graph(seed=11, num_topics=3, memories_per_topic=3, now=NOW)
        gt_eval = evaluate_pipeline_against_ground_truth(bundle, now=NOW)
        md = format_eval_studio_markdown(gt_eval, fairness)
        self.assertIn("Ground-Truth ML Benchmark", md)
        self.assertIn("Retrieval Coverage & Exposure Fairness", md)
        self.assertIn("Fairness & Concentration Alerts", md)

    def test_notebook_12_parses_and_compiles_cleanly(self) -> None:
        nb_path = (
            Path(__file__).resolve().parent
            / "12_synthetic_benchmark_and_bias_audit.ipynb"
        )
        self.assertTrue(nb_path.exists(), f"Missing notebook: {nb_path}")
        nb = json.loads(nb_path.read_text(encoding="utf-8"))
        self.assertEqual(nb.get("nbformat"), 4)
        code_cells = [c for c in nb.get("cells", []) if c.get("cell_type") == "code"]
        self.assertGreaterEqual(len(code_cells), 4)
        for idx, cell in enumerate(code_cells):
            source = "".join(cell.get("source", []))
            py_lines = [
                line for line in source.splitlines()
                if not line.lstrip().startswith(("!", "%"))
            ]
            compile("\n".join(py_lines), f"notebook_12_cell_{idx}", "exec")


if __name__ == "__main__":
    unittest.main()
