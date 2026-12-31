import json
from datetime import datetime, timezone
from pathlib import Path
import unittest

from openmemory_eval_temporal import (
    calibrate_temporal_decay,
    contradiction_metrics,
    detect_contradiction_candidates,
    evaluate_contradiction_detection,
    format_eval_temporal_markdown,
)
from openmemory_ml import EvalCase, generate_eval_cases_from_graph
import run_pipeline

COLAB_DIR = Path(__file__).resolve().parent
NOW = datetime(2026, 12, 29, tzinfo=timezone.utc)


def _mem(mid: str, content: str, *, updated: str, mem_type: str = "decision") -> dict:
    return {
        "id": mid,
        "content": content,
        "tags": [],
        "type": mem_type,
        "status": "active",
        "isLatest": True,
        "createdAt": updated,
        "updatedAt": updated,
    }


def _payload() -> dict:
    return {
        "version": 1,
        "memories": [
            _mem(
                "db_old",
                "Use PostgreSQL for local API authentication integration tests",
                updated="2026-08-05T10:00:00Z",
            ),
            _mem(
                "db_new",
                "Migrated local API authentication integration tests from PostgreSQL to SQLite",
                updated="2026-12-20T10:00:00Z",
            ),
            _mem(
                "bun_pref",
                "Prefer Bun over Node for TypeScript monorepo scripts",
                updated="2026-11-10T10:00:00Z",
                mem_type="preference",
            ),
            _mem(
                "bun_conflict",
                "Do not run Bun on legacy Python worker scripts",
                updated="2026-12-15T10:00:00Z",
            ),
        ],
        "edges": [],
    }


class OpenMemoryEvalTemporalTest(unittest.TestCase):
    def test_contradiction_metrics_counts_fp_fn_and_f1(self) -> None:
        metrics = contradiction_metrics(
            [("a", "b"), ("a", "c"), ("d", "e")],
            [("b", "a"), ("x", "y")],  # unordered: ("a","b") is a TP
        )
        self.assertEqual(metrics["truePositives"], 1)
        self.assertEqual(metrics["falsePositives"], 2)
        self.assertEqual(metrics["falseNegatives"], 1)
        self.assertAlmostEqual(metrics["precision"], 1 / 3, places=3)
        self.assertAlmostEqual(metrics["recall"], 0.5)
        self.assertAlmostEqual(metrics["f1"], 0.4)
        self.assertEqual(metrics["predictedCount"], 3)
        self.assertEqual(metrics["groundTruthCount"], 2)

    def test_contradiction_metrics_empty_inputs_are_zero_not_division_errors(self) -> None:
        metrics = contradiction_metrics([], [])
        self.assertEqual(metrics["precision"], 0.0)
        self.assertEqual(metrics["recall"], 0.0)
        self.assertEqual(metrics["f1"], 0.0)

    def test_detect_contradiction_candidates_finds_conflicts_newer_first(self) -> None:
        candidates = detect_contradiction_candidates(_payload())
        pairs = {
            tuple(sorted((c["sourceId"], c["targetId"]))) for c in candidates
        }
        self.assertEqual(
            pairs, {("db_new", "db_old"), ("bun_conflict", "bun_pref")}
        )
        # Newer memory is the source for each detected pair.
        by_pair = {
            tuple(sorted((c["sourceId"], c["targetId"]))): c for c in candidates
        }
        self.assertEqual(by_pair[("db_new", "db_old")]["sourceId"], "db_new")
        self.assertEqual(by_pair[("bun_conflict", "bun_pref")]["sourceId"], "bun_conflict")
        self.assertTrue(all(c["reason"] for c in candidates))
        self.assertTrue(all(c["signals"] for c in candidates))

    def test_detect_contradiction_candidates_rejects_bad_threshold(self) -> None:
        with self.assertRaises(ValueError):
            detect_contradiction_candidates(_payload(), similarity_threshold=1.5)

    def test_evaluate_contradiction_detection_scores_against_ground_truth(self) -> None:
        report = evaluate_contradiction_detection(
            _payload(),
            [("db_old", "db_new"), ("bun_pref", "bun_conflict"), ("db_old", "bun_pref")],
        )
        self.assertEqual(report["truePositives"], 2)
        self.assertEqual(report["falsePositives"], 0)
        self.assertEqual(report["falseNegatives"], 1)
        self.assertEqual(report["precision"], 1.0)
        self.assertAlmostEqual(report["recall"], 2 / 3, places=3)
        self.assertEqual(report["missed"], [("bun_pref", "db_old")])
        self.assertTrue(all(c["isTruePositive"] for c in report["candidates"]))

    def test_calibrate_temporal_decay_sweeps_and_picks_best(self) -> None:
        demo = run_pipeline.build_demo_export()
        cases = generate_eval_cases_from_graph(demo, max_cases=6)
        self.assertTrue(cases)
        result = calibrate_temporal_decay(
            demo, cases, half_lives=(14, 45, 180), now=NOW
        )
        # "none" collapses to one config; act_r + fademem get all three half-lives.
        self.assertEqual(result["evaluatedConfigs"], 7)
        self.assertEqual(len(result["sweep"]), 7)
        self.assertIn(result["best"], result["sweep"])
        self.assertEqual(result["best"]["compositeScore"], max(r["compositeScore"] for r in result["sweep"]))
        # Shorter half-life ages the corpus more than a longer one (fademem).
        by_hl = {
            r["halfLifeDays"]: r["meanFreshness"]
            for r in result["sweep"]
            if r["decayModel"] == "fademem"
        }
        self.assertLess(by_hl[14], by_hl[45])
        self.assertLess(by_hl[45], by_hl[180])
        # "none" never decays: freshness stays at 1.0.
        none_row = next(r for r in result["sweep"] if r["decayModel"] == "none")
        self.assertEqual(none_row["meanFreshness"], 1.0)

    def test_calibrate_temporal_decay_validates_inputs(self) -> None:
        demo = run_pipeline.build_demo_export()
        cases = generate_eval_cases_from_graph(demo, max_cases=3)
        with self.assertRaises(ValueError):
            calibrate_temporal_decay(demo, [])
        with self.assertRaises(ValueError):
            calibrate_temporal_decay(demo, cases, decay_models=("bogus",))
        with self.assertRaises(ValueError):
            calibrate_temporal_decay(demo, cases, half_lives=(3,))

    def test_format_eval_temporal_markdown_renders_both_sections(self) -> None:
        demo = run_pipeline.build_demo_export()
        cases = generate_eval_cases_from_graph(demo, max_cases=4)
        calibration = calibrate_temporal_decay(
            demo, cases, half_lives=(30, 90), now=NOW
        )
        contradiction = evaluate_contradiction_detection(
            _payload(), [("db_old", "db_new")]
        )
        md = format_eval_temporal_markdown(calibration, contradiction)
        self.assertIn("## Temporal Decay Calibration", md)
        self.assertIn("## Contradiction Detection Precision", md)
        self.assertIn(calibration["best"]["decayModel"], md)
        self.assertIn("db_new", md)

    def test_notebook_is_valid_nbformat_and_syntax_clean(self) -> None:
        nb = json.loads(
            (COLAB_DIR / "04_temporal_drift_and_contradictions.ipynb").read_text(
                encoding="utf-8"
            )
        )
        self.assertEqual(nb.get("nbformat"), 4)
        self.assertGreaterEqual(len(nb.get("cells", [])), 3)
        for idx, cell in enumerate(nb["cells"]):
            if cell.get("cell_type") != "code":
                continue
            src = "".join(cell.get("source", []))
            filtered = "\n".join(
                line
                for line in src.splitlines()
                if not line.lstrip().startswith(("!", "%"))
            )
            compile(filtered, f"04_temporal_drift_and_contradictions.ipynb:cell_{idx}", "exec")


if __name__ == "__main__":
    unittest.main()
