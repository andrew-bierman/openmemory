"""Unit tests for embedding isotropy, hubness audit, All-but-the-Top whitening, and vector quantization."""

from __future__ import annotations

import json
import math
from pathlib import Path
import unittest

from openmemory_embeddings_audit import (
    apply_isotropy_whitening,
    audit_embedding_isotropy_and_hubness,
    benchmark_vector_quantization,
    format_embedding_geometry_markdown,
)
from openmemory_ml import EvalCase


class OpenMemoryEmbeddingsAuditTests(unittest.TestCase):
    def test_isotropy_audit_detects_cone_collapse_and_whitening_repairs_it(self) -> None:
        # Construct an anisotropic narrow-cone embedding space dominated by dim 0
        memories = []
        collapsed_embeddings: dict[str, list[float]] = {}
        for i in range(12):
            mid = f"m{i:02d}"
            memories.append(
                {
                    "id": mid,
                    "type": "fact",
                    "content": f"Memory sample {i}",
                }
            )
            angle = (2.0 * math.pi * i) / 12.0
            # Strong shared bias along axis 0 + orthogonal semantic signal on axes 1..3
            collapsed_embeddings[mid] = [
                5.0,
                0.6 * math.cos(angle),
                0.6 * math.sin(angle),
                0.4 * math.cos(2.0 * angle),
                0.4 * math.sin(2.0 * angle),
            ]

        payload = {"version": 1, "memories": memories, "edges": []}
        before = audit_embedding_isotropy_and_hubness(
            payload, embeddings=collapsed_embeddings, k=3
        )
        self.assertEqual(before["diagnosis"], "anisotropic_cone_collapse")
        self.assertGreater(before["meanPairwiseCosine"], 0.9)
        self.assertLess(before["isotropyScore"], 0.1)

        repaired = apply_isotropy_whitening(collapsed_embeddings, remove_top_pcs=1)
        after = audit_embedding_isotropy_and_hubness(
            payload, embeddings=repaired, k=3
        )
        self.assertGreater(after["isotropyScore"], 0.85)
        self.assertLess(after["meanPairwiseCosine"], 0.15)
        self.assertEqual(after["diagnosis"], "healthy_isotropic")

    def test_quantization_benchmark_evaluates_all_five_tiers_and_formats_markdown(self) -> None:
        export_payload = {
            "version": 1,
            "memories": [
                {
                    "id": "m1",
                    "type": "fact",
                    "content": "Cloudflare Durable Objects persist SQLite WAL state at the edge.",
                },
                {
                    "id": "m2",
                    "type": "procedure",
                    "content": "OAuth PKCE S256 verifier protects CLI authorization code exchange.",
                },
                {
                    "id": "m3",
                    "type": "fact",
                    "content": "FadeMem temporal decay reduces stale episode ranking scores.",
                },
                {
                    "id": "m4",
                    "type": "procedure",
                    "content": "Run bun run check-types and react-doctor before merging web PRs.",
                },
                {
                    "id": "m5",
                    "type": "fact",
                    "content": "Tarjan bridge analysis identifies single-point-of-failure graph edges.",
                },
                {
                    "id": "m6",
                    "type": "episode",
                    "content": "Benchmarked scalar int8 quantization recall retention for Vectorize.",
                },
            ],
            "edges": [],
        }
        eval_cases = [
            EvalCase(query="Cloudflare Durable Objects SQLite WAL", expected_ids=("m1",)),
            EvalCase(query="OAuth PKCE verifier CLI", expected_ids=("m2",)),
            EvalCase(query="FadeMem temporal decay stale", expected_ids=("m3",)),
            EvalCase(query="Tarjan bridge single point failure", expected_ids=("m5",)),
        ]

        quant = benchmark_vector_quantization(export_payload, eval_cases, top_k=3)
        self.assertEqual(
            set(quant["tiers"].keys()),
            {"float32", "float16", "int8_sq", "binary_1bit", "binary_rerank"},
        )
        self.assertEqual(quant["tiers"]["float32"]["compressionRatio"], 1.0)
        self.assertEqual(quant["tiers"]["int8_sq"]["compressionRatio"], 4.0)
        self.assertEqual(quant["tiers"]["binary_1bit"]["compressionRatio"], 32.0)
        self.assertGreaterEqual(quant["tiers"]["float16"]["mrr"], 0.99)
        self.assertGreaterEqual(quant["tiers"]["int8_sq"]["mrr"], 0.95)
        self.assertIn(
            quant["recommendedTier"],
            {"float32", "float16", "int8_sq", "binary_1bit", "binary_rerank"},
        )

        before = audit_embedding_isotropy_and_hubness(export_payload, k=3)
        md = format_embedding_geometry_markdown(before, None, quant)
        self.assertIn("Embedding Space Isotropy & Hubness", md)
        self.assertIn("Vector Quantization Storage vs Retrieval Benchmark", md)
        self.assertIn("`int8_sq`", md)

    def test_notebook_13_parses_and_compiles_cleanly(self) -> None:
        nb_path = (
            Path(__file__).resolve().parent
            / "13_embedding_geometry_and_quantization_eval.ipynb"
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
            compile("\n".join(py_lines), f"notebook_13_cell_{idx}", "exec")


if __name__ == "__main__":
    unittest.main()
