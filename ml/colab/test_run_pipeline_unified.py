"""End-to-end integration tests for unified run_pipeline.py --all-audits and notebook catalog integrity."""

from __future__ import annotations

import json
from pathlib import Path
import re
import sys
import tempfile
import unittest

COLAB_DIR = Path(__file__).resolve().parent
if str(COLAB_DIR) not in sys.path:
    sys.path.insert(0, str(COLAB_DIR))

from run_pipeline import main as run_pipeline_main  # noqa: E402


class UnifiedPipelineAndCatalogTest(unittest.TestCase):
    def test_cli_all_audits_flag_runs_every_module_and_exports_artifacts(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            td_path = Path(td)
            patch_out = td_path / "patch.json"
            report_out = td_path / "full-audit.md"
            hn_out = td_path / "hard-negatives.json"
            al_out = td_path / "active-learning.json"

            rc = run_pipeline_main(
                [
                    "--demo",
                    "--all-audits",
                    "--hard-negatives-out",
                    str(hn_out),
                    "--active-learning-out",
                    str(al_out),
                    "--out",
                    str(patch_out),
                    "--report",
                    str(report_out),
                ]
            )
            self.assertEqual(rc, 0)
            self.assertTrue(patch_out.exists())
            self.assertTrue(report_out.exists())
            self.assertTrue(hn_out.exists())
            self.assertTrue(al_out.exists())

            patch = json.loads(patch_out.read_text(encoding="utf-8"))
            self.assertEqual(patch["version"], 1)

            al_queue = json.loads(al_out.read_text(encoding="utf-8"))
            self.assertGreater(al_queue["selectedCount"], 0)

            report = report_out.read_text(encoding="utf-8")
            for heading in (
                "Cluster Threshold Calibration",
                "RAG Token-Budget Context Packing",
                "Multi-Signal Reranker Benchmark",
                "OpenMemory Anomaly & Tag Hygiene Report",
                "Uncertainty-Sampled Labeling Queue",
                "Tag & Entity Co-occurrence",
                "Holdout Link Prediction Benchmark",
                "Graph Resilience (Tarjan Articulation Points & Bridges)",
                "Memory Distillation & Token Compression Plan",
            ):
                self.assertIn(heading, report)

    def test_readme_indexes_every_notebook_and_all_notebooks_compile(self) -> None:
        readme_text = (COLAB_DIR / "README.md").read_text(encoding="utf-8")
        notebooks = sorted(p.name for p in COLAB_DIR.glob("*.ipynb"))
        self.assertGreaterEqual(len(notebooks), 10)

        referenced = set(re.findall(r"\(\./([^)]+\.ipynb)\)", readme_text))
        self.assertEqual(set(notebooks), referenced)

        for nb_name in notebooks:
            nb = json.loads((COLAB_DIR / nb_name).read_text(encoding="utf-8"))
            self.assertEqual(nb.get("nbformat"), 4, nb_name)
            code_cells = [c for c in nb.get("cells", []) if c.get("cell_type") == "code"]
            self.assertGreater(len(code_cells), 0, nb_name)
            for idx, cell in enumerate(code_cells):
                compile("".join(cell.get("source", [])), f"{nb_name}#cell{idx}", "exec")


if __name__ == "__main__":
    unittest.main()
