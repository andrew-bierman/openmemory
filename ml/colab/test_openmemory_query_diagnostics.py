"""Deterministic unit tests for openmemory_query_diagnostics.py."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
import json
from pathlib import Path
import sys
import unittest

COLAB_DIR = Path(__file__).resolve().parent
if str(COLAB_DIR) not in sys.path:
    sys.path.insert(0, str(COLAB_DIR))

from openmemory_ml import EvalCase  # noqa: E402
from openmemory_query_diagnostics import (  # noqa: E402
    build_query_diagnostics_report,
    compute_strategy_complementarity,
    diagnose_query_failures,
    format_query_diagnostics_markdown,
    recommend_memory_enrichments,
    stratify_query_difficulty,
)


def _iso(now: datetime, days_ago: float) -> str:
    return (now - timedelta(days=days_ago)).isoformat().replace("+00:00", "Z")


class QueryDiagnosticsTest(unittest.TestCase):
    def setUp(self) -> None:
        self.now = datetime(2026, 6, 1, 12, 0, tzinfo=timezone.utc)

    def test_stratify_and_detect_vocabulary_mismatch_and_enrichments(self) -> None:
        payload = {
            "memories": [
                {
                    "id": "mem_easy",
                    "type": "procedure",
                    "content": "Run bun test before opening pull requests in CI.",
                    "tags": ["bun", "ci"],
                    "updatedAt": _iso(self.now, 1),
                },
                {
                    "id": "mem_jargon",
                    "type": "fact",
                    "content": "Zero-downtime blue-green failover uses weighted DNS records.",
                    "tags": ["dns", "failover"],
                    "updatedAt": _iso(self.now, 5),
                },
                {
                    "id": "mem_noise_1",
                    "type": "episode",
                    "content": "Quarterly deployment checklist review meeting notes.",
                    "tags": ["deployment", "checklist"],
                    "updatedAt": _iso(self.now, 1),
                },
                {
                    "id": "mem_noise_2",
                    "type": "episode",
                    "content": "Production cutover checklist and rollback timer.",
                    "tags": ["cutover", "rollback"],
                    "updatedAt": _iso(self.now, 1),
                },
            ],
            "edges": [
                {
                    "sourceId": "mem_noise_1",
                    "targetId": "mem_noise_2",
                    "relationship": "relates_to",
                    "weight": 0.85,
                }
            ],
        }
        eval_cases = [
            EvalCase("bun test pull requests ci", ("mem_easy",), "direct"),
            EvalCase(
                "production cutover deployment rollback checklist",
                ("mem_jargon",),
                "vocab_gap",
            ),
        ]

        strat = stratify_query_difficulty(
            payload, eval_cases, top_k=2, now=self.now
        )
        self.assertEqual(strat["totalQueries"], 2)
        self.assertEqual(strat["strata"]["easy"]["count"], 1)
        self.assertGreaterEqual(
            strat["strata"]["hard"]["count"]
            + strat["strata"]["zero_hit"]["count"],
            1,
        )

        failures = diagnose_query_failures(
            payload, eval_cases, top_k=2, now=self.now
        )
        self.assertEqual(failures["failingQueryCount"], 1)
        failure = failures["failures"][0]
        self.assertIn("vocabulary_mismatch", failure["causes"])
        self.assertIn("graph_isolation", failure["causes"])

        enrich = recommend_memory_enrichments(payload, failures)
        self.assertEqual(len(enrich["tagEnrichments"]), 1)
        self.assertEqual(enrich["tagEnrichments"][0]["memoryId"], "mem_jargon")
        self.assertTrue(
            set(enrich["tagEnrichments"][0]["suggestedTags"])
            & {"cutover", "rollback", "deployment", "checklist"}
        )
        self.assertGreaterEqual(len(enrich["bridgeRecommendations"]), 1)
        self.assertEqual(
            len(enrich["patchPreviewEdges"]),
            len(enrich["bridgeRecommendations"]),
        )

    def test_recency_decay_suppression_detection(self) -> None:
        # Identical query match; old episode loses strictly due to FadeMem decay
        payload = {
            "memories": [
                {
                    "id": "mem_old_target",
                    "type": "episode",
                    "content": "Auth token rotation webhook signing secret configuration.",
                    "tags": ["auth", "webhook"],
                    "updatedAt": _iso(self.now, 240),
                },
                {
                    "id": "mem_fresh_distractor",
                    "type": "fact",
                    "content": "Auth token rotation webhook signing secret summary.",
                    "tags": ["auth", "webhook"],
                    "updatedAt": _iso(self.now, 0.5),
                },
            ],
            "edges": [],
        }
        # Give target a slight embedding edge so without decay it ranks #1,
        # while with aggressive decay the fresh distractor overtakes it.
        embeddings = {
            "mem_old_target": [1.0, 0.0],
            "mem_fresh_distractor": [0.92, 0.39],
        }
        query_embeddings = {"auth token rotation webhook": [1.0, 0.0]}
        cases = [EvalCase("auth token rotation webhook", ("mem_old_target",))]

        failures = diagnose_query_failures(
            payload,
            cases,
            top_k=1,
            semantic_weight=0.8,
            keyword_weight=0.2,
            graph_weight=0.0,
            decay_model="fademem",
            half_life_days=14,
            embeddings=embeddings,
            query_embeddings=query_embeddings,
            now=self.now,
        )
        self.assertEqual(failures["failingQueryCount"], 1)
        f0 = failures["failures"][0]
        self.assertIn("recency_decay_suppression", f0["causes"])
        self.assertEqual(f0["primaryCause"], "recency_decay_suppression")
        self.assertEqual(f0["evidence"]["decayCounterfactual"]["rankWithoutDecay"], 1)
        self.assertEqual(f0["evidence"]["decayCounterfactual"]["rankWithDecay"], 2)

    def test_hub_crowding_and_near_duplicate_crowding_detection(self) -> None:
        # Super-hub and near-duplicate spokes absorb spreading activation and crowd out target.
        spokes = [
            {
                "id": f"mem_spoke_{i}",
                "type": "episode",
                "content": f"SQLite WAL checkpoint tuning details variant {i}.",
                "tags": ["sqlite"],
                "updatedAt": _iso(self.now, 2),
            }
            for i in range(1, 7)
        ]
        payload = {
            "memories": [
                {
                    "id": "mem_target",
                    "type": "fact",
                    "content": "SQLite WAL checkpoint interval tuning guide.",
                    "tags": ["sqlite"],
                    "updatedAt": _iso(self.now, 2),
                },
                {
                    "id": "mem_hub",
                    "type": "episode",
                    "content": "SQLite WAL overview hub.",
                    "tags": ["hub"],
                    "updatedAt": _iso(self.now, 2),
                },
                *spokes,
            ],
            "edges": [
                {
                    "sourceId": "mem_hub",
                    "targetId": f"mem_spoke_{i}",
                    "relationship": "relates_to",
                    "weight": 0.95,
                }
                for i in range(1, 7)
            ]
            + [
                {
                    "sourceId": "mem_spoke_1",
                    "targetId": "mem_spoke_2",
                    "relationship": "relates_to",
                    "weight": 0.95,
                },
                {
                    "sourceId": "mem_spoke_3",
                    "targetId": "mem_spoke_4",
                    "relationship": "relates_to",
                    "weight": 0.95,
                },
            ],
        }
        embeddings = {
            "mem_target": [1.0, 0.0, 0.0],
            "mem_hub": [0.80, 0.60, 0.0],
            **{f"mem_spoke_{i}": [0.95, 0.31, 0.0] for i in range(1, 7)},
        }
        query_embeddings = {"sqlite wal checkpoint tuning": [1.0, 0.0, 0.0]}
        cases = [EvalCase("sqlite wal checkpoint tuning", ("mem_target",))]

        failures = diagnose_query_failures(
            payload,
            cases,
            top_k=3,
            semantic_weight=0.50,
            keyword_weight=0.20,
            graph_weight=0.90,
            hop_depth=1,
            decay_model="none",
            embeddings=embeddings,
            query_embeddings=query_embeddings,
            now=self.now,
        )
        self.assertEqual(failures["failingQueryCount"], 1)
        causes = failures["failures"][0]["causes"]
        self.assertIn("hub_crowding", causes)
        self.assertIn("type_or_tag_shadowing", causes)

    def test_near_duplicate_crowding_detection(self) -> None:
        payload = {
            "memories": [
                {
                    "id": "mem_dup_1",
                    "type": "fact",
                    "content": "Cloudflare Workers Durable Object alarm retry backoff.",
                    "tags": ["workers", "do"],
                    "updatedAt": _iso(self.now, 1),
                },
                {
                    "id": "mem_dup_2",
                    "type": "fact",
                    "content": "Cloudflare Workers Durable Object alarm retry backoff copy.",
                    "tags": ["workers", "do"],
                    "updatedAt": _iso(self.now, 1),
                },
                {
                    "id": "mem_target",
                    "type": "procedure",
                    "content": "Durable Object alarm backoff jitter configuration guide.",
                    "tags": ["workers", "do"],
                    "updatedAt": _iso(self.now, 2),
                },
            ],
            "edges": [],
        }
        embeddings = {
            "mem_dup_1": [0.99, 0.14, 0.0],
            "mem_dup_2": [0.99, 0.14, 0.0],
            "mem_target": [0.90, 0.44, 0.0],
        }
        q_embs = {"cloudflare workers durable object alarm retry backoff": [1.0, 0.0, 0.0]}
        cases = [
            EvalCase(
                "cloudflare workers durable object alarm retry backoff",
                ("mem_target",),
            )
        ]

        failures = diagnose_query_failures(
            payload,
            cases,
            top_k=2,
            graph_weight=0.0,
            decay_model="none",
            embeddings=embeddings,
            query_embeddings=q_embs,
            now=self.now,
        )
        self.assertEqual(failures["failingQueryCount"], 1)
        causes = failures["failures"][0]["causes"]
        self.assertIn("near_duplicate_crowding", causes)
        self.assertEqual(
            len(failures["failures"][0]["evidence"]["duplicatePairsInTopK"]), 1
        )

    def test_strategy_complementarity_and_markdown_report(self) -> None:
        payload = {
            "memories": [
                {
                    "id": "mem_sem",
                    "type": "fact",
                    "content": "Vector similarity index tuning.",
                    "tags": ["vectors"],
                    "updatedAt": _iso(self.now, 20),
                },
                {
                    "id": "mem_kw",
                    "type": "fact",
                    "content": "Exact error code ERR_QUOTA_EXCEEDED_429 remediation.",
                    "tags": ["errors"],
                    "updatedAt": _iso(self.now, 20),
                },
                {
                    "id": "mem_seed",
                    "type": "fact",
                    "content": "Cloudflare Workers memory budget.",
                    "tags": ["workers"],
                    "updatedAt": _iso(self.now, 10),
                },
                {
                    "id": "mem_bridge",
                    "type": "procedure",
                    "content": "Run ml/colab notebooks offline outside runtime bundle.",
                    "tags": ["colab"],
                    "updatedAt": _iso(self.now, 10),
                },
            ],
            "edges": [
                {
                    "sourceId": "mem_seed",
                    "targetId": "mem_bridge",
                    "relationship": "supports",
                    "weight": 0.95,
                }
            ],
        }
        embeddings = {
            "mem_sem": [1.0, 0.0, 0.0],
            "mem_kw": [0.0, 0.1, 0.99],
            "mem_seed": [0.0, 1.0, 0.0],
            "mem_bridge": [0.0, 0.2, 0.98],
        }
        q_embs = {
            "semantic conceptual lookup": [1.0, 0.0, 0.0],
            "ERR_QUOTA_EXCEEDED_429": [0.5, 0.5, 0.0],
            "Cloudflare Workers memory budget": [0.0, 1.0, 0.0],
        }
        cases = [
            EvalCase("semantic conceptual lookup", ("mem_sem",)),
            EvalCase("ERR_QUOTA_EXCEEDED_429", ("mem_kw",)),
            EvalCase("Cloudflare Workers memory budget", ("mem_bridge",)),
        ]

        comp = compute_strategy_complementarity(
            payload,
            cases,
            top_k=2,
            embeddings=embeddings,
            query_embeddings=q_embs,
            now=self.now,
        )
        self.assertEqual(comp["queryCount"], 3)
        self.assertGreaterEqual(comp["oracleMrr"], comp["bestSingleMrr"])
        self.assertGreater(comp["oracleHeadroom"], 0.0)
        self.assertIn("semantic_only", comp["failureOverlapJaccard"])

        report = build_query_diagnostics_report(
            payload,
            cases,
            top_k=2,
            embeddings=embeddings,
            query_embeddings=q_embs,
            now=self.now,
        )
        md = format_query_diagnostics_markdown(report)
        self.assertIn("Retrieval Query Difficulty & Failure Taxonomy", md)
        self.assertIn("Difficulty Strata", md)
        self.assertIn("Strategy Complementarity", md)

    def test_notebook_14_compiles_cleanly(self) -> None:
        nb_path = COLAB_DIR / "14_query_diagnostics_and_failure_taxonomy.ipynb"
        self.assertTrue(nb_path.exists())
        nb = json.loads(nb_path.read_text(encoding="utf-8"))
        self.assertEqual(nb.get("nbformat"), 4)
        code_cells = [c for c in nb.get("cells", []) if c.get("cell_type") == "code"]
        self.assertGreaterEqual(len(code_cells), 4)
        for idx, cell in enumerate(code_cells):
            compile("".join(cell.get("source", [])), f"nb14#cell{idx}", "exec")


if __name__ == "__main__":
    unittest.main()
