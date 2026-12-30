"""Unit tests for openmemory_active_learning.py and notebook 08."""

from __future__ import annotations

import json
from pathlib import Path
import sys
import unittest

COLAB_DIR = Path(__file__).resolve().parent
if str(COLAB_DIR) not in sys.path:
    sys.path.insert(0, str(COLAB_DIR))

from openmemory_active_learning import (  # noqa: E402
    calibrate_decision_thresholds,
    extract_entity_tag_cooccurrence_graph,
    format_active_learning_markdown,
    sample_active_learning_pairs,
    simulate_active_learning_curve,
)
from openmemory_ml import encode_memories  # noqa: E402
from run_pipeline import build_demo_export  # noqa: E402


class OpenMemoryActiveLearningTest(unittest.TestCase):
    def test_sample_active_learning_pairs_balances_strata_and_ranks_uncertainty(
        self,
    ) -> None:
        export = build_demo_export()
        embs = encode_memories(export, encoder="tfidf")
        result = sample_active_learning_pairs(
            export, embeddings=embs, budget=9
        )
        self.assertEqual(result["evaluatedPairs"], 45)
        self.assertEqual(result["selectedCount"], 9)
        self.assertGreater(result["meanUncertainty"], 0.0)
        # Should cover multiple sampling strata when budget allows
        self.assertGreaterEqual(len(result["stratumCounts"]), 2)
        scores = [item["uncertaintyScore"] for item in result["queue"]]
        self.assertEqual(scores, sorted(scores, reverse=True))

    def test_calibrate_decision_thresholds_computes_auc_f1_and_precision_safe_f05(
        self,
    ) -> None:
        labeled = [
            {"sourceId": "a", "targetId": "b", "similarity": 0.94, "label": "duplicate"},
            {"sourceId": "c", "targetId": "d", "similarity": 0.86, "label": "duplicate"},
            {"sourceId": "e", "targetId": "f", "similarity": 0.78, "label": "duplicate"},
            {"sourceId": "g", "targetId": "h", "similarity": 0.76, "label": "distinct"},
            {"sourceId": "i", "targetId": "j", "similarity": 0.62, "label": "distinct"},
            {"sourceId": "k", "targetId": "l", "similarity": 0.41, "label": "distinct"},
        ]
        cal = calibrate_decision_thresholds(labeled)
        self.assertEqual(cal["labeledCount"], 6)
        self.assertEqual(cal["positiveCount"], 3)
        self.assertGreaterEqual(cal["rocAuc"], 0.95)
        self.assertGreaterEqual(cal["prAuc"], 0.95)
        self.assertGreaterEqual(
            cal["recommendedThresholdSafe"],
            cal["recommendedThresholdF1"],
        )
        self.assertGreaterEqual(cal["bestF1Row"]["f1"], 0.9)

    def test_simulate_active_learning_curve_produces_monotonic_budgets(self) -> None:
        export = build_demo_export()
        embs = encode_memories(export, encoder="tfidf")
        sim = simulate_active_learning_curve(
            export, embeddings=embs, budgets=(4, 8, 12), seed=7
        )
        self.assertEqual(sim["totalPairs"], 45)
        self.assertGreater(sim["positivePairs"], 0)
        self.assertEqual([r["budget"] for r in sim["curve"]], [4, 8, 12])
        for row in sim["curve"]:
            self.assertGreaterEqual(row["uncertaintyF1"], 0.0)
            self.assertLessEqual(row["uncertaintyF1"], 1.0)

    def test_extract_entity_tag_cooccurrence_finds_npmi_pairs_and_unlinked_gaps(
        self,
    ) -> None:
        export = build_demo_export()
        cooc = extract_entity_tag_cooccurrence_graph(export, min_cooccurrence=2)
        self.assertGreater(cooc["uniqueConcepts"], 5)
        self.assertGreater(len(cooc["cooccurrencePairs"]), 0)
        # tooling + bun appear on 3 memories with zero explicit graph edges between them
        gap_pairs = {(g["conceptA"], g["conceptB"]) for g in cooc["unlinkedConceptGaps"]}
        self.assertIn(("tag:bun", "tag:tooling"), gap_pairs)

        for pair in cooc["cooccurrencePairs"]:
            self.assertGreaterEqual(pair["npmi"], -1.0)
            self.assertLessEqual(pair["npmi"], 1.0)

    def test_markdown_report_and_notebook_08_validity(self) -> None:
        export = build_demo_export()
        embs = encode_memories(export, encoder="tfidf")
        al_queue = sample_active_learning_pairs(export, embeddings=embs, budget=6)
        cal = calibrate_decision_thresholds(
            [
                {
                    "sourceId": row["sourceId"],
                    "targetId": row["targetId"],
                    "similarity": row["cosineSimilarity"],
                    "label": "duplicate" if row["cosineSimilarity"] >= 0.6 else "distinct",
                }
                for row in al_queue["queue"]
            ]
        )
        curve = simulate_active_learning_curve(export, embeddings=embs, budgets=(4, 8))
        cooc = extract_entity_tag_cooccurrence_graph(export, min_cooccurrence=2)
        md = format_active_learning_markdown(al_queue, cal, curve, cooc)
        self.assertIn("Uncertainty-Sampled Labeling Queue", md)
        self.assertIn("Threshold Calibration", md)
        self.assertIn("Tag & Entity Co-occurrence", md)

        nb_path = COLAB_DIR / "08_active_learning_and_dedup_calibration.ipynb"
        nb = json.loads(nb_path.read_text(encoding="utf-8"))
        self.assertEqual(nb["nbformat"], 4)
        code_cells = [c for c in nb["cells"] if c["cell_type"] == "code"]
        self.assertGreaterEqual(len(code_cells), 4)
        for idx, cell in enumerate(code_cells):
            compile("".join(cell["source"]), f"{nb_path.name}#cell{idx}", "exec")


if __name__ == "__main__":
    unittest.main()
