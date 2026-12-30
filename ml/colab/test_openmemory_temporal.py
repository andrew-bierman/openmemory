from datetime import datetime, timezone
import json
from pathlib import Path
import tempfile
import unittest

from openmemory_ml import export_colab_patch
from openmemory_temporal import (
    analyze_temporal_drift,
    audit_patch_quality,
    build_stratified_eval_suite,
    cross_validate_memory_lab_config,
    format_temporal_and_cv_markdown,
    reconstruct_evolution_chains,
)
import run_pipeline

COLAB_DIR = Path(__file__).resolve().parent


class OpenMemoryTemporalTest(unittest.TestCase):
    def setUp(self) -> None:
        self.demo = run_pipeline.build_demo_export()
        self.now = datetime(2026, 12, 29, tzinfo=timezone.utc)

    def test_analyze_temporal_drift_windows_and_momentum(self) -> None:
        drift = analyze_temporal_drift(self.demo, bucket="month")
        self.assertGreaterEqual(len(drift["windows"]), 3)
        self.assertGreater(drift["averageDrift"], 0.0)
        self.assertIsNotNone(drift["peakDriftWindow"])
        self.assertTrue(drift["emergingTerms"])
        self.assertTrue(drift["fadingTerms"])

        weekly = analyze_temporal_drift(self.demo, bucket="week")
        self.assertEqual(weekly["bucket"], "week")
        self.assertGreaterEqual(len(weekly["windows"]), 3)

    def test_reconstruct_evolution_chains_explicit_and_unlinked(self) -> None:
        payload = {
            "version": 1,
            "memories": [
                *self.demo["memories"],
                {
                    "id": "mem_v1",
                    "content": "Auth uses session cookies v1",
                    "tags": ["auth"],
                    "type": "decision",
                    "status": "superseded",
                    "isLatest": False,
                    "createdAt": "2026-06-01T00:00:00Z",
                    "updatedAt": "2026-06-01T00:00:00Z",
                },
                {
                    "id": "mem_v2",
                    "content": "Auth uses OAuth PKCE tokens v2",
                    "tags": ["auth"],
                    "type": "decision",
                    "status": "superseded",
                    "isLatest": False,
                    "createdAt": "2026-09-01T00:00:00Z",
                    "updatedAt": "2026-09-01T00:00:00Z",
                },
                {
                    "id": "mem_v3",
                    "content": "Auth uses Better Auth OAuth + Device Flow v3",
                    "tags": ["auth"],
                    "type": "decision",
                    "status": "active",
                    "isLatest": True,
                    "createdAt": "2026-12-01T00:00:00Z",
                    "updatedAt": "2026-12-01T00:00:00Z",
                },
            ],
            "edges": [
                *self.demo["edges"],
                {"sourceId": "mem_v2", "targetId": "mem_v1", "relationship": "replaces", "weight": 0.9},
                {"sourceId": "mem_v3", "targetId": "mem_v2", "relationship": "replaces", "weight": 0.9},
            ],
        }
        report = reconstruct_evolution_chains(payload, similarity_threshold=0.35)
        self.assertEqual(report["maxDepth"], 3)
        self.assertEqual(report["chains"][0]["memoryIds"], ["mem_v1", "mem_v2", "mem_v3"])
        self.assertGreater(report["chains"][0]["spanDays"], 150.0)
        # Unlinked active supersession pair from demo (mem_db_new replaces mem_db_old)
        replaces_pairs = {
            (e["sourceId"], e["targetId"]) for e in report["suggestedReplacesEdges"]
        }
        self.assertIn(("mem_db_new", "mem_db_old"), replaces_pairs)

    def test_stratified_eval_suite_and_kfold_cross_validation(self) -> None:
        suite = build_stratified_eval_suite(self.demo, max_cases=10, now=self.now)
        self.assertGreaterEqual(len(suite), 6)
        categories = {case.category for case in suite}
        self.assertIn("temporal_recency", categories)
        self.assertIn("graph_bridge", categories)

        cv = cross_validate_memory_lab_config(
            self.demo, suite, k_folds=3, metric="composite", now=self.now
        )
        self.assertEqual(cv["kFolds"], 3)
        self.assertGreater(cv["bestValMrr"], 0.7)
        self.assertEqual(len(cv["leaderboard"]), 5)
        self.assertEqual(cv["config"]["version"], 1)
        self.assertIn("generalizationGap", cv)

    def test_audit_patch_quality_simulates_orphan_reduction(self) -> None:
        patch = export_colab_patch(
            self.demo,
            min_edge_similarity=0.45,
            auto_eval=True,
            now=self.now,
        )
        audit = audit_patch_quality(self.demo, patch)
        self.assertTrue(audit["valid"])
        self.assertEqual(audit["schemaErrors"], [])
        self.assertGreater(audit["orphanImpact"]["orphansResolved"], 0)
        self.assertGreater(
            audit["orphanImpact"]["avgDegreeAfter"],
            audit["orphanImpact"]["avgDegreeBefore"],
        )

        # Bad patch with self-loop & unknown endpoint fails audit
        bad_patch = {
            "version": 1,
            "bulkEdgesPayload": {
                "edges": [
                    {"sourceId": "mem_cf_do", "targetId": "mem_cf_do", "relationship": "relates_to", "weight": 0.8},
                    {"sourceId": "mem_cf_do", "targetId": "mem_missing", "relationship": "relates_to", "weight": 0.8},
                ]
            },
        }
        bad_audit = audit_patch_quality(self.demo, bad_patch)
        self.assertFalse(bad_audit["valid"])
        self.assertEqual(bad_audit["edgeHygiene"]["selfLoops"], 1)
        self.assertEqual(bad_audit["edgeHygiene"]["missingEndpointEdges"], 1)

    def test_cli_cv_folds_and_temporal_markdown_report(self) -> None:
        drift = analyze_temporal_drift(self.demo)
        chains = reconstruct_evolution_chains(self.demo, similarity_threshold=0.35)
        suite = build_stratified_eval_suite(self.demo, max_cases=9, now=self.now)
        cv = cross_validate_memory_lab_config(self.demo, suite, k_folds=3, now=self.now)
        patch = export_colab_patch(self.demo, min_edge_similarity=0.45, now=self.now)
        audit = audit_patch_quality(self.demo, patch)

        md = format_temporal_and_cv_markdown(drift, chains, cv, audit)
        self.assertIn("## Temporal Topic Drift & Evolution Chains", md)
        self.assertIn("## 3-Fold Cross-Validated Tuning", md)
        self.assertIn("## Pre-Import Patch Quality Audit", md)

        cache_tmp = Path.home() / ".cache" / "openmemory-neon" / "tmp"
        cache_tmp.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=cache_tmp) as tmp_dir:
            out_patch = Path(tmp_dir) / "patch.json"
            out_report = Path(tmp_dir) / "report.md"
            code = run_pipeline.main(
                [
                    "--demo",
                    "--cv-folds",
                    "3",
                    "--out",
                    str(out_patch),
                    "--report",
                    str(out_report),
                ]
            )
            self.assertEqual(code, 0)
            report_text = out_report.read_text(encoding="utf-8")
            self.assertIn("## Temporal Topic Drift & Evolution Chains", report_text)
            self.assertIn("## 3-Fold Cross-Validated Tuning", report_text)
            self.assertIn("## Pre-Import Patch Quality Audit", report_text)

    def test_temporal_notebook_is_valid_nbformat_and_syntax_clean(self) -> None:
        nb_path = COLAB_DIR / "04_temporal_drift_and_supersession.ipynb"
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
            compile(filtered, f"04_temporal_drift_and_supersession.ipynb:cell_{idx}", "exec")


if __name__ == "__main__":
    unittest.main()
