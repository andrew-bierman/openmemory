"""Unit tests for OpenMemory standalone interactive HTML5/SVG report exporter."""

from __future__ import annotations

from datetime import datetime, timezone
import json
from pathlib import Path
import tempfile
import unittest

from openmemory_viz import (
    build_report_bundle,
    export_interactive_html_report,
    render_cluster_scatter_svg,
    render_decay_curves_svg,
    write_interactive_html_report,
)

NOW = datetime(2026, 12, 30, 12, 0, 0, tzinfo=timezone.utc)


def _sample_export() -> dict:
    return {
        "version": 1,
        "exportedAt": "2026-12-30T11:00:00Z",
        "memories": [
            {
                "id": "m1",
                "type": "fact",
                "content": "Cloudflare Durable Objects persist SQLite memory graphs at the edge.",
                "tags": ["cloudflare", "sqlite"],
                "updatedAt": "2026-12-29T10:00:00Z",
            },
            {
                "id": "m2",
                "type": "fact",
                "content": "Cloudflare Workers route OpenMemory semantic search to Vectorize and SQLite.",
                "tags": ["cloudflare", "vectorize"],
                "updatedAt": "2026-12-28T10:00:00Z",
            },
            {
                "id": "m3",
                "type": "procedure",
                "content": "Run bun run check-types and bun run lint before merging OpenMemory PRs.",
                "tags": ["ci", "workflow"],
                "updatedAt": "2026-12-20T10:00:00Z",
            },
            {
                "id": "m4",
                "type": "episode",
                "content": "Reviewed Colab clustering thresholds and FadeMem half-life retention curves.",
                "tags": ["colab", "ml"],
                "updatedAt": "2026-11-15T10:00:00Z",
            },
            {
                "id": "m5",
                "type": "preference",
                "content": "Always use Bun instead of npm for local OpenMemory scripts.",
                "tags": ["workflow", "bun"],
                "updatedAt": "2026-12-25T10:00:00Z",
            },
            {
                "id": "m6",
                "type": "preference",
                "content": "Never use npm instead of Bun for local OpenMemory scripts.",
                "tags": ["workflow", "bun"],
                "updatedAt": "2026-12-26T10:00:00Z",
            },
        ],
        "edges": [
            {"sourceId": "m1", "targetId": "m2", "relationship": "relates_to", "weight": 0.9},
            {"sourceId": "m2", "targetId": "m3", "relationship": "supports", "weight": 0.75},
            {"sourceId": "m3", "targetId": "m5", "relationship": "relates_to", "weight": 0.8},
        ],
    }


class OpenMemoryVizTests(unittest.TestCase):
    def test_build_report_bundle_assembles_all_sections(self) -> None:
        bundle = build_report_bundle(_sample_export(), now=NOW)
        self.assertEqual(bundle["title"], "OpenMemory ML Diagnostic Report")
        self.assertIn(bundle["grade"], {"A", "B", "C", "D", "F"})
        self.assertEqual(len(bundle["points"]), 6)
        self.assertEqual(len(bundle["existingEdges"]), 3)
        self.assertGreaterEqual(len(bundle["bridgeEdges"]), 1)
        self.assertIn("fact", bundle["decayCurves"])
        self.assertEqual(bundle["patch"]["version"], 1)
        # m2 and m3 form bridge cut vertices in m1-m2-m3-m5 chain
        ap_ids = {p["id"] for p in bundle["points"] if p["isArticulation"]}
        self.assertTrue({"m2", "m3"}.issubset(ap_ids))

    def test_render_cluster_scatter_and_decay_svgs(self) -> None:
        bundle = build_report_bundle(_sample_export(), now=NOW)
        scatter = render_cluster_scatter_svg(bundle)
        self.assertIn('<svg id="cluster-map-svg"', scatter)
        self.assertIn('class="layer-existing-edges"', scatter)
        self.assertIn('class="layer-suggested-edges"', scatter)
        self.assertIn('class="layer-bridge-edges"', scatter)
        self.assertEqual(scatter.count('class="map-node"'), 6)

        decay = render_decay_curves_svg(bundle["decayCurves"])
        self.assertIn('<svg id="decay-curves-svg"', decay)
        self.assertIn("<polyline", decay)
        self.assertIn("100%", decay)
        self.assertIn("365d", decay)

    def test_handles_empty_graph_gracefully(self) -> None:
        empty = {"version": 1, "memories": [], "edges": []}
        html_doc = export_interactive_html_report(empty, now=NOW)
        self.assertIn("<!DOCTYPE html>", html_doc)
        self.assertIn("No active memories to plot.", html_doc)
        self.assertIn("Download Colab Patch JSON", html_doc)

    def test_escapes_xss_and_script_breakout_payloads(self) -> None:
        xss_payload = '</script><img src=x onerror="alert(1)">'
        payload = {
            "version": 1,
            "memories": [
                {
                    "id": "xss-1",
                    "type": "fact",
                    "content": f"Adversarial memory {xss_payload}",
                    "tags": [xss_payload, "safe-tag"],
                    "updatedAt": "2026-12-29T10:00:00Z",
                },
                {
                    "id": "xss-2",
                    "type": "fact",
                    "content": f"Adversarial memory duplicate {xss_payload}",
                    "tags": ["safe-tag"],
                    "updatedAt": "2026-12-29T11:00:00Z",
                },
            ],
            "edges": [],
        }
        html_doc = export_interactive_html_report(
            payload, title=f"Report {xss_payload}", now=NOW
        )
        # Raw unescaped breakout tag must NEVER appear anywhere in HTML or JSON scripts
        self.assertNotIn(xss_payload, html_doc)
        self.assertNotIn("<img src=x", html_doc)
        self.assertIn("\\u003c/script\\u003e", html_doc)
        self.assertIn("&lt;/script&gt;&lt;img", html_doc)

    def test_write_interactive_html_report_creates_valid_file(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            out = Path(tmpdir) / "nested" / "openmemory-ml-report.html"
            written = write_interactive_html_report(
                out, _sample_export(), title="Custom Colab Audit", now=NOW
            )
            self.assertEqual(written, out)
            content = out.read_text(encoding="utf-8")
            self.assertIn("<title>Custom Colab Audit</title>", content)
            self.assertIn('id="openmemory-points-data"', content)
            self.assertIn('id="openmemory-patch-data"', content)
            self.assertIn('id="download-patch-btn"', content)

    def test_notebook_10_parses_and_compiles_cleanly(self) -> None:
        nb_path = Path(__file__).resolve().parent / "10_interactive_html_report_export.ipynb"
        self.assertTrue(nb_path.exists(), f"Missing notebook: {nb_path}")
        nb = json.loads(nb_path.read_text(encoding="utf-8"))
        self.assertEqual(nb.get("nbformat"), 4)
        code_cells = [c for c in nb.get("cells", []) if c.get("cell_type") == "code"]
        self.assertGreaterEqual(len(code_cells), 4)
        for idx, cell in enumerate(code_cells):
            source = "".join(cell.get("source", []))
            # Skip Colab shell/magic lines when compiling Python syntax
            py_lines = [
                line for line in source.splitlines()
                if not line.lstrip().startswith(("!", "%"))
            ]
            compile("\n".join(py_lines), f"notebook_10_cell_{idx}", "exec")

    def test_cli_html_report_flag_exports_standalone_html(self) -> None:
        from run_pipeline import main as run_pipeline_main

        with tempfile.TemporaryDirectory() as tmpdir:
            td = Path(tmpdir)
            patch_out = td / "patch.json"
            html_out = td / "report.html"
            rc = run_pipeline_main(
                [
                    "--demo",
                    "--out",
                    str(patch_out),
                    "--html-report",
                    str(html_out),
                ]
            )
            self.assertEqual(rc, 0)
            self.assertTrue(html_out.exists())
            html_doc = html_out.read_text(encoding="utf-8")
            self.assertIn("<!DOCTYPE html>", html_doc)
            self.assertIn('id="cluster-map-svg"', html_doc)
            self.assertIn('id="decay-curves-svg"', html_doc)


if __name__ == "__main__":
    unittest.main()
