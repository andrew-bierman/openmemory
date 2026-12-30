"""Unit tests for Graph RAG path explainability, counterfactual edge ablation, and per-type decay."""

from __future__ import annotations

from datetime import datetime, timezone
import json
from pathlib import Path
import unittest

from openmemory_graph_rag import (
    calibrate_decay_half_lives_per_type,
    evaluate_counterfactual_edge_impact,
    explain_multihop_retrieval_paths,
    format_graph_rag_explain_markdown,
)
from openmemory_ml import EvalCase

NOW = datetime(2026, 12, 30, 12, 0, 0, tzinfo=timezone.utc)


class OpenMemoryGraphRagTests(unittest.TestCase):
    def test_explain_multihop_retrieval_traces_two_hop_bridge(self) -> None:
        export_payload = {
            "version": 1,
            "memories": [
                {
                    "id": "seed",
                    "type": "fact",
                    "content": "Quantum cache invalidation protocol for edge workers",
                    "updatedAt": "2026-12-29T12:00:00Z",
                },
                {
                    "id": "bridge",
                    "type": "fact",
                    "content": "Regional routing tables synchronize cluster epochs",
                    "updatedAt": "2026-12-29T12:00:00Z",
                },
                {
                    "id": "target",
                    "type": "procedure",
                    "content": "Reset replica checksum ledger after failover",
                    "updatedAt": "2026-12-29T12:00:00Z",
                },
                {
                    "id": "island",
                    "type": "fact",
                    "content": "Unrelated botany notes about alpine moss",
                    "updatedAt": "2026-12-29T12:00:00Z",
                },
            ],
            "edges": [
                {"sourceId": "seed", "targetId": "bridge", "relationship": "depends_on", "weight": 0.95},
                {"sourceId": "bridge", "targetId": "target", "relationship": "triggers", "weight": 0.95},
            ],
        }

        report = explain_multihop_retrieval_paths(
            export_payload,
            "quantum cache invalidation",
            hop_depth=2,
            graph_weight=0.4,
            top_k=4,
            now=NOW,
        )
        by_id = {r["memoryId"]: r for r in report["results"]}
        self.assertIn("target", by_id)
        target_row = by_id["target"]
        self.assertEqual(target_row["directKeyword"], 0.0)
        self.assertGreater(target_row["graphSpreading"], 0.0)
        self.assertTrue(target_row["surfacedPrimarilyByGraph"])
        self.assertGreaterEqual(len(target_row["topEvidencePaths"]), 1)
        top_path = target_row["topEvidencePaths"][0]
        self.assertEqual(top_path["pathIds"], ["seed", "bridge", "target"])
        self.assertEqual(top_path["relationships"], ["depends_on", "triggers"])
        self.assertEqual(top_path["hops"], 2)

    def test_counterfactual_ablation_detects_load_bearing_and_harmful_edges(self) -> None:
        export_payload = {
            "version": 1,
            "memories": [
                {
                    "id": "seed",
                    "type": "fact",
                    "content": "OAuth PKCE verifier setup for CLI login",
                    "updatedAt": "2026-12-29T12:00:00Z",
                },
                {
                    "id": "good_target",
                    "type": "procedure",
                    "content": "Rotate callback state nonce before token exchange",
                    "updatedAt": "2026-12-29T12:00:00Z",
                },
                {
                    "id": "a_other_fact",
                    "type": "fact",
                    "content": "Quarterly budget spreadsheet archive",
                    "updatedAt": "2026-12-29T12:00:00Z",
                },
                {
                    "id": "distractor",
                    "type": "episode",
                    "content": "Lunch menu choices near downtown office",
                    "updatedAt": "2026-12-30T11:00:00Z",
                },
            ],
            "edges": [
                # Load-bearing bridge to the true answer (lifts good_target above a_other_fact)
                {"sourceId": "seed", "targetId": "good_target", "relationship": "supports", "weight": 0.45},
                # Harmful noisy edge pulling a fresher distractor above good_target
                {"sourceId": "seed", "targetId": "distractor", "relationship": "noisy_link", "weight": 1.0},
            ],
        }
        eval_cases = [
            EvalCase(
                query="OAuth PKCE verifier CLI login",
                expected_ids=("good_target",),
            )
        ]

        cf = evaluate_counterfactual_edge_impact(
            export_payload,
            eval_cases,
            semantic_weight=0.55,
            keyword_weight=0.25,
            graph_weight=0.45,
            hop_depth=1,
            now=NOW,
        )
        load_pairs = {(e["sourceId"], e["targetId"]) for e in cf["loadBearingEdges"]}
        harmful_pairs = {(e["sourceId"], e["targetId"]) for e in cf["harmfulEdges"]}
        self.assertIn(("seed", "good_target"), load_pairs)
        self.assertIn(("seed", "distractor"), harmful_pairs)
        self.assertEqual(cf["pruningSummary"]["loadBearingCount"], 1)
        self.assertEqual(cf["pruningSummary"]["harmfulCount"], 1)

    def test_calibrate_decay_half_lives_per_type_improves_or_matches_baseline(self) -> None:
        export_payload = {
            "version": 1,
            "memories": [
                {
                    "id": "stale_ep",
                    "type": "episode",
                    "content": "Cloudflare Workers deploy checklist note",
                    "updatedAt": "2026-11-20T12:00:00Z",  # 40 days old
                },
                {
                    "id": "fresh_ep",
                    "type": "episode",
                    "content": "Cloudflare Workers deploy note",
                    "updatedAt": "2026-12-29T12:00:00Z",  # 1 day old
                },
                {
                    "id": "old_fact",
                    "type": "fact",
                    "content": "SQLite WAL mode durability invariants for Durable Objects",
                    "updatedAt": "2026-08-01T12:00:00Z",  # ~150 days old evergreen fact
                },
                {
                    "id": "recent_noise",
                    "type": "episode",
                    "content": "SQLite Durable Objects standup chat",
                    "updatedAt": "2026-12-30T10:00:00Z",
                },
            ],
            "edges": [],
        }
        eval_cases = [
            EvalCase(query="Cloudflare Workers deploy checklist", expected_ids=("fresh_ep",)),
            EvalCase(query="SQLite Durable Objects WAL invariants", expected_ids=("old_fact",)),
        ]

        cal = calibrate_decay_half_lives_per_type(
            export_payload,
            eval_cases,
            global_half_life_days=90,
            candidate_half_lives=(7, 30, 90, 180),
            now=NOW,
        )
        self.assertGreaterEqual(cal["calibratedMrr"], cal["baselineMrr"])
        self.assertIn("episode", cal["calibratedHalfLifeByType"])
        self.assertIn("fact", cal["calibratedHalfLifeByType"])

        path_exp = explain_multihop_retrieval_paths(
            export_payload, "Cloudflare Workers deploy", now=NOW
        )
        cf = evaluate_counterfactual_edge_impact(
            export_payload, eval_cases, now=NOW
        )
        md = format_graph_rag_explain_markdown(path_exp, cf, cal)
        self.assertIn("Multi-Hop Retrieval Trace", md)
        self.assertIn("Counterfactual Leave-One-Edge-Out Impact", md)
        self.assertIn("Per-Type Half-Life Calibration", md)

    def test_notebook_11_parses_and_compiles_cleanly(self) -> None:
        nb_path = (
            Path(__file__).resolve().parent
            / "11_graph_rag_paths_and_counterfactual_eval.ipynb"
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
            compile("\n".join(py_lines), f"notebook_11_cell_{idx}", "exec")


if __name__ == "__main__":
    unittest.main()
