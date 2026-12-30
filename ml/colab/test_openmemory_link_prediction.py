"""Unit tests for openmemory_link_prediction.py and notebook 09."""

from __future__ import annotations

import json
from pathlib import Path
import sys
import unittest

COLAB_DIR = Path(__file__).resolve().parent
if str(COLAB_DIR) not in sys.path:
    sys.path.insert(0, str(COLAB_DIR))

from openmemory_link_prediction import (  # noqa: E402
    analyze_graph_resilience,
    evaluate_link_prediction,
    format_link_prediction_and_resilience_markdown,
    plan_memory_distillation,
)
from openmemory_ml import encode_memories  # noqa: E402
from run_pipeline import build_demo_export  # noqa: E402


def _build_two_triangle_bridge_graph() -> dict:
    """Two triangles (a-b-c and d-e-f) connected by a single bridge edge c-d."""
    return {
        "version": 1,
        "memories": [
            {
                "id": "a",
                "content": "Cloudflare Workers Durable Object memory storage shard",
                "tags": ["cloudflare", "durable-objects"],
                "type": "fact",
                "status": "active",
                "isLatest": True,
                "updatedAt": "2026-12-01T00:00:00Z",
            },
            {
                "id": "b",
                "content": "Cloudflare Workers Durable Object SQLite replication layer for semantic retrieval",
                "tags": ["cloudflare", "durable-objects", "retrieval"],
                "type": "fact",
                "status": "active",
                "isLatest": True,
                "updatedAt": "2026-12-02T00:00:00Z",
            },
            {
                "id": "c",
                "content": "Cloudflare Workers Durable Object Vectorize hybrid recall bridge",
                "tags": ["cloudflare", "vectorize"],
                "type": "fact",
                "status": "active",
                "isLatest": True,
                "updatedAt": "2026-12-03T00:00:00Z",
            },
            {
                "id": "d",
                "content": "Vectorize dense embeddings hybrid semantic retrieval pipeline",
                "tags": ["vectorize", "retrieval"],
                "type": "fact",
                "status": "active",
                "isLatest": True,
                "updatedAt": "2026-12-04T00:00:00Z",
            },
            {
                "id": "e",
                "content": "Semantic retrieval ranking with Personalized PageRank hops",
                "tags": ["retrieval", "graph"],
                "type": "fact",
                "status": "active",
                "isLatest": True,
                "updatedAt": "2026-12-05T00:00:00Z",
            },
            {
                "id": "f",
                "content": "Hybrid retrieval ranking using dense embeddings and PageRank",
                "tags": ["retrieval", "graph"],
                "type": "fact",
                "status": "active",
                "isLatest": True,
                "updatedAt": "2026-12-06T00:00:00Z",
            },
        ],
        "edges": [
            {"sourceId": "a", "targetId": "b", "relationship": "relates_to", "weight": 0.9},
            {"sourceId": "b", "targetId": "c", "relationship": "relates_to", "weight": 0.85},
            {"sourceId": "a", "targetId": "c", "relationship": "supports", "weight": 0.8},
            {"sourceId": "c", "targetId": "d", "relationship": "relates_to", "weight": 0.75},
            {"sourceId": "d", "targetId": "e", "relationship": "relates_to", "weight": 0.88},
            {"sourceId": "e", "targetId": "f", "relationship": "supports", "weight": 0.91},
            {"sourceId": "d", "targetId": "f", "relationship": "relates_to", "weight": 0.82},
        ],
    }


class OpenMemoryLinkPredictionTest(unittest.TestCase):
    def test_tarjan_resilience_identifies_exact_articulation_points_and_bridge_edge(
        self,
    ) -> None:
        graph = _build_two_triangle_bridge_graph()
        embs = encode_memories(graph, encoder="tfidf")
        res = analyze_graph_resilience(graph, embeddings=embs)

        self.assertEqual(res["componentCount"], 1)
        ap_ids = {ap["memoryId"] for ap in res["articulationPoints"]}
        self.assertEqual(ap_ids, {"c", "d"})
        for ap in res["articulationPoints"]:
            self.assertEqual(ap["extraIslandsOnRemoval"], 1)

        bridge_pairs = {(b["sourceId"], b["targetId"]) for b in res["bridgeEdges"]}
        self.assertEqual(bridge_pairs, {("c", "d")})
        self.assertGreater(len(res["backupEdgeSuggestions"]), 0)
        # Backup edge should connect {a,b,c} to {d,e,f} without duplicating (c,d)
        backup = res["backupEdgeSuggestions"][0]
        self.assertNotEqual((backup["sourceId"], backup["targetId"]), ("c", "d"))

    def test_evaluate_link_prediction_benchmarks_all_five_predictors(self) -> None:
        graph = _build_two_triangle_bridge_graph()
        embs = encode_memories(graph, encoder="tfidf")
        lp = evaluate_link_prediction(
            graph, embeddings=embs, holdout_fraction=0.3, seed=11
        )
        self.assertTrue(lp["evaluated"])
        self.assertEqual(
            set(lp["predictors"].keys()),
            {
                "common_neighbors",
                "jaccard_topology",
                "adamic_adar",
                "semantic_cosine",
                "hybrid_adamic_semantic",
            },
        )
        self.assertIn(lp["bestPredictor"], lp["predictors"])
        # Hybrid predictor should achieve strong ROC-AUC on structured two-community graph
        self.assertGreaterEqual(lp["predictors"]["hybrid_adamic_semantic"]["rocAuc"], 0.6)

    def test_plan_memory_distillation_consolidates_near_duplicate_preferences(
        self,
    ) -> None:
        export = build_demo_export()
        embs = encode_memories(export, encoder="tfidf")
        plan = plan_memory_distillation(
            export, embeddings=embs, similarity_threshold=0.70
        )
        self.assertGreater(plan["tokensSaved"], 0)
        self.assertGreater(plan["compressionRatio"], 1.0)
        self.assertGreaterEqual(len(plan["consolidationGroups"]), 1)
        # mem_bun_pref_2 (newer) should be canonical over mem_bun_pref_1
        bun_group = next(
            g for g in plan["consolidationGroups"] if g["canonicalId"] == "mem_bun_pref_2"
        )
        self.assertIn("mem_bun_pref_1", bun_group["redundantIds"])

    def test_markdown_report_and_notebook_09_validity(self) -> None:
        graph = _build_two_triangle_bridge_graph()
        embs = encode_memories(graph, encoder="tfidf")
        lp = evaluate_link_prediction(graph, embeddings=embs)
        res = analyze_graph_resilience(graph, embeddings=embs)
        dist = plan_memory_distillation(build_demo_export())
        md = format_link_prediction_and_resilience_markdown(lp, res, dist)
        self.assertIn("Holdout Link Prediction Benchmark", md)
        self.assertIn("Tarjan Articulation Points", md)
        self.assertIn("Memory Distillation", md)

        nb_path = COLAB_DIR / "09_link_prediction_and_graph_compression.ipynb"
        nb = json.loads(nb_path.read_text(encoding="utf-8"))
        self.assertEqual(nb["nbformat"], 4)
        code_cells = [c for c in nb["cells"] if c["cell_type"] == "code"]
        self.assertGreaterEqual(len(code_cells), 4)
        for idx, cell in enumerate(code_cells):
            compile("".join(cell["source"]), f"{nb_path.name}#cell{idx}", "exec")


if __name__ == "__main__":
    unittest.main()
