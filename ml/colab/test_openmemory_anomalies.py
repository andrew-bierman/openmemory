from datetime import datetime, timezone
import json
from pathlib import Path
import unittest

from openmemory_anomalies import (
    detect_memory_anomalies,
    detect_tag_taxonomy_drift,
    discover_cross_cluster_bridges,
    format_anomalies_markdown,
    verify_patch_roundtrip_contract,
)
import run_pipeline

COLAB_DIR = Path(__file__).resolve().parent


class OpenMemoryAnomaliesTest(unittest.TestCase):
    def setUp(self) -> None:
        self.now = datetime(2026, 12, 29, tzinfo=timezone.utc)
        self.demo = run_pipeline.build_demo_export()

    def test_detect_tag_taxonomy_drift_catches_case_separator_plural_and_typos(self) -> None:
        payload = {
            "version": 1,
            "memories": [
                {"id": "m1", "content": "Durable Objects guide", "tags": ["durable-objects", "typescript", "worker"], "status": "active", "isLatest": True},
                {"id": "m2", "content": "Durable Objects notes", "tags": ["durable_objects", "TypeScript", "workers"], "status": "active", "isLatest": True},
                {"id": "m3", "content": "Durable Objects ref", "tags": ["durable-objects", "typescritp"], "status": "active", "isLatest": True},
            ],
            "edges": [],
        }
        drifts = detect_tag_taxonomy_drift(payload)
        reasons = {row["reason"] for row in drifts}
        self.assertIn("separator variant", reasons)
        self.assertIn("case variant", reasons)
        self.assertIn("singular/plural variant", reasons)
        sep = next(row for row in drifts if row["reason"] == "separator variant")
        self.assertEqual(sep["canonical"], "durable-objects")
        self.assertEqual(sep["alias"], "durable_objects")

    def test_detect_memory_anomalies_flags_outliers_stubs_bloat_and_stale_hubs(self) -> None:
        payload = {
            "version": 1,
            "memories": [
                {
                    "id": "hub_old",
                    "content": "Cloudflare Durable Objects store per tenant graphs with SQLite tables",
                    "tags": ["cloudflare", "durable-objects"],
                    "type": "fact",
                    "status": "active",
                    "isLatest": True,
                    "createdAt": "2026-01-10T00:00:00Z",
                    "updatedAt": "2026-01-10T00:00:00Z",
                },
                {
                    "id": "peer_1",
                    "content": "Cloudflare Durable Objects run close to users with strong consistency",
                    "tags": ["cloudflare", "durable-objects"],
                    "type": "fact",
                    "status": "active",
                    "isLatest": True,
                    "createdAt": "2026-12-20T00:00:00Z",
                    "updatedAt": "2026-12-20T00:00:00Z",
                },
                {
                    "id": "peer_2",
                    "content": "Cloudflare D1 pairs with Durable Objects for tenant authentication",
                    "tags": ["cloudflare", "durable_objects"],
                    "type": "fact",
                    "status": "active",
                    "isLatest": True,
                    "createdAt": "2026-12-22T00:00:00Z",
                    "updatedAt": "2026-12-22T00:00:00Z",
                },
                {
                    "id": "stub_1",
                    "content": "ok done",
                    "tags": [],
                    "type": "episode",
                    "status": "active",
                    "isLatest": True,
                    "createdAt": "2026-12-25T00:00:00Z",
                    "updatedAt": "2026-12-25T00:00:00Z",
                },
                {
                    "id": "outlier_1",
                    "content": "Sourdough fermentation temperature schedule for rye loaves in winter",
                    "tags": ["baking"],
                    "type": "procedure",
                    "status": "active",
                    "isLatest": True,
                    "createdAt": "2026-12-25T00:00:00Z",
                    "updatedAt": "2026-12-25T00:00:00Z",
                },
                {
                    "id": "bloat_1",
                    "content": " ".join(["verbose"] * 260),
                    "tags": ["notes"],
                    "type": "fact",
                    "status": "active",
                    "isLatest": True,
                    "createdAt": "2026-12-25T00:00:00Z",
                    "updatedAt": "2026-12-25T00:00:00Z",
                },
            ],
            "edges": [
                {"sourceId": "hub_old", "targetId": "peer_1", "relationship": "supports", "weight": 0.9},
                {"sourceId": "hub_old", "targetId": "peer_2", "relationship": "supports", "weight": 0.9},
            ],
        }
        report = detect_memory_anomalies(payload, now=self.now)
        self.assertEqual([s["memoryId"] for s in report["stubMemories"]], ["stub_1"])
        self.assertEqual([b["memoryId"] for b in report["bloatedMemories"]], ["bloat_1"])
        self.assertEqual([h["memoryId"] for h in report["staleHubs"]], ["hub_old"])
        outlier_ids = {o["memoryId"] for o in report["semanticOutliers"]}
        self.assertIn("outlier_1", outlier_ids)
        self.assertGreaterEqual(len(report["tagNormalizations"]), 1)

        md = format_anomalies_markdown(report)
        self.assertIn("# OpenMemory Anomaly & Tag Hygiene Report", md)
        self.assertIn("## Tag Taxonomy Normalizations", md)

    def test_discover_cross_cluster_bridges_links_disconnected_components(self) -> None:
        bridges = discover_cross_cluster_bridges(self.demo, min_similarity=0.10)
        self.assertGreaterEqual(len(bridges), 1)
        for bridge in bridges:
            self.assertEqual(bridge["relationship"], "relates_to")
            self.assertNotEqual(bridge["componentAIndex"], bridge["componentBIndex"])
            self.assertGreaterEqual(bridge["weight"], 0.5)

    def test_verify_patch_roundtrip_contract_passes_end_to_end(self) -> None:
        result = verify_patch_roundtrip_contract(self.demo, now=self.now)
        self.assertTrue(result["ok"], f"Failed checks: {result['failedChecks']}")
        self.assertEqual(result["failedChecks"], [])
        self.assertGreater(result["serializedBytes"], 500)
        self.assertEqual(result["projectionCount"], len(self.demo["memories"]))

    def test_anomalies_notebook_is_valid_nbformat_and_syntax_clean(self) -> None:
        nb_path = COLAB_DIR / "06_anomaly_detection_and_tag_hygiene.ipynb"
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
            compile(filtered, f"06_anomaly_detection_and_tag_hygiene.ipynb:cell_{idx}", "exec")


if __name__ == "__main__":
    unittest.main()
