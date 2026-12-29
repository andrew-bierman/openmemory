import unittest
from datetime import datetime, timezone

from openmemory_ml import (
    EvalCase,
    auto_tune_memory_lab_config,
    discover_clusters_and_contradictions,
    discover_latent_edges_and_communities,
    export_colab_patch,
)


class OpenMemoryMlTest(unittest.TestCase):
    def setUp(self) -> None:
        self.export = {
            "version": 1,
            "memories": [
                {
                    "id": "mem_1",
                    "content": "Prefer Bun over Node for all TypeScript monorepo scripts",
                    "tags": ["tooling", "bun"],
                    "type": "preference",
                    "status": "active",
                    "isLatest": True,
                    "createdAt": "2026-12-01T00:00:00Z",
                    "updatedAt": "2026-12-01T00:00:00Z",
                },
                {
                    "id": "mem_2",
                    "content": "Prefer Bun over Node for TypeScript monorepo scripts",
                    "tags": ["tooling", "bun"],
                    "type": "preference",
                    "status": "active",
                    "isLatest": True,
                    "createdAt": "2026-12-02T00:00:00Z",
                    "updatedAt": "2026-12-02T00:00:00Z",
                },
                {
                    "id": "mem_3",
                    "content": "Do not use Bun for legacy Python worker scripts",
                    "tags": ["tooling", "bun"],
                    "type": "decision",
                    "status": "active",
                    "isLatest": True,
                    "createdAt": "2026-12-03T00:00:00Z",
                    "updatedAt": "2026-12-03T00:00:00Z",
                },
                {
                    "id": "mem_4",
                    "content": "OpenMemory stores per-tenant graphs in Cloudflare Durable Objects",
                    "tags": ["cloudflare", "architecture"],
                    "type": "fact",
                    "status": "active",
                    "isLatest": True,
                    "createdAt": "2026-12-04T00:00:00Z",
                    "updatedAt": "2026-12-04T00:00:00Z",
                },
            ],
            "edges": [
                {
                    "sourceId": "mem_1",
                    "targetId": "mem_4",
                    "relationship": "supports",
                    "weight": 0.8,
                }
            ],
        }

    def test_clusters_and_contradictions(self) -> None:
        embeddings = {
            "mem_1": [0.99, 0.1, 0.0],
            "mem_2": [0.99, 0.11, 0.0],
            "mem_3": [0.92, 0.35, 0.0],
            "mem_4": [0.0, 0.0, 1.0],
        }
        report = discover_clusters_and_contradictions(self.export, embeddings)
        self.assertEqual(len(report["mergeCandidates"]), 1)
        self.assertEqual(report["mergeCandidates"][0]["sourceId"], "mem_1")
        self.assertEqual(report["mergeCandidates"][0]["targetId"], "mem_2")
        self.assertGreaterEqual(len(report["contradictionCandidates"]), 1)
        self.assertIn(["mem_1", "mem_2", "mem_3"], report["clusters"])

    def test_latent_edges_and_communities(self) -> None:
        embeddings = {
            "mem_1": [1.0, 0.0],
            "mem_2": [0.98, 0.05],
            "mem_3": [0.0, 1.0],
            "mem_4": [0.1, 0.99],
        }
        report = discover_latent_edges_and_communities(
            self.export, embeddings, top_k=1, min_similarity=0.8
        )
        pairs = {(e["sourceId"], e["targetId"]) for e in report["suggestedEdges"]}
        self.assertIn(("mem_1", "mem_2"), pairs)
        self.assertGreaterEqual(len(report["communities"]), 1)

    def test_auto_tune_memory_lab_config(self) -> None:
        result = auto_tune_memory_lab_config(
            self.export,
            [
                EvalCase(query="bun typescript monorepo", expected_ids=("mem_1", "mem_2")),
                EvalCase(query="cloudflare durable objects", expected_ids=("mem_4",)),
            ],
            now=datetime(2026, 12, 20, tzinfo=timezone.utc),
        )
        self.assertGreater(result["bestMrr"], 0.8)
        self.assertEqual(result["config"]["version"], 1)
        self.assertIn("retrieval", result["config"])
        self.assertIn("evolution", result["config"])

    def test_export_colab_patch(self) -> None:
        patch = export_colab_patch(
            self.export,
            embeddings={
                "mem_1": [1.0, 0.0],
                "mem_2": [0.98, 0.05],
                "mem_3": [0.0, 1.0],
                "mem_4": [0.1, 0.99],
            },
            eval_cases=[
                EvalCase(query="bun typescript monorepo", expected_ids=("mem_1",)),
            ],
        )
        self.assertEqual(patch["version"], 1)
        self.assertIn("edges", patch["bulkEdgesPayload"])
        self.assertIn("mergeCandidates", patch["reviewQueue"])
        self.assertIn("tunedConfig", patch)


if __name__ == "__main__":
    unittest.main()
