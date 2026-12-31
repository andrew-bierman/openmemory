# OpenMemory Optional Colab ML Track

Zero-bloat, offline ML toolkit for analyzing exported OpenMemory graphs (`GraphExportPayload` v1) in Google Colab or any Python 3.10+ environment. **Nothing in `ml/colab/` is imported by or bundled into the Cloudflare Workers / Durable Object runtime.**

## End-to-End Patch Pipeline

```text
openmemory export > openmemory-export.json
        │
        ▼
ml/colab/ (Colab notebooks or run_pipeline.py)
  ├─ Shared TF-IDF or SentenceTransformers dense embeddings
  ├─ UMAP / PCA 2D semantic map + medoid cluster topic extraction
  ├─ Near-duplicate merge & negation/antonym/supersession contradiction audit
  ├─ Mutual-kNN latent edge discovery + label propagation & modularity Q
  └─ Temporal-decay sweep (FadeMem vs ACT-R vs None) + MemoryLabConfig auto-tuning
        │
        ▼
openmemory-colab-patch.json (validated v1 schema)
        │
        ├─► CLI: openmemory colab import-patch openmemory-colab-patch.json --dry-run
        └─► Web: /lab → "Colab ML Patch" card (apply edges, review queue, load tuned config)
```

## Notebooks

| Notebook | Focus |
| --- | --- |
| [`openmemory_colab.ipynb`](./openmemory_colab.ipynb) | End-to-end pipeline: upload export (or built-in demo), compute embeddings, cluster & audit contradictions, discover latent edges, auto-tune `MemoryLabConfig`, and export `openmemory-colab-patch.json`. |
| [`01_clustering_and_dedup.ipynb`](./01_clustering_and_dedup.ipynb) | Deep dive into semantic clustering, 2D UMAP/PCA scatter maps, medoid topic labels, near-duplicate deduplication, and negation/antonym/supersession contradiction triage. |
| [`02_temporal_decay_and_retrieval_eval.ipynb`](./02_temporal_decay_and_retrieval_eval.ipynb) | Deep dive into FadeMem vs ACT-R vs None retention curves by memory type, MRR / NDCG@10 / Recall@5 retrieval evaluation, per-query failure analysis, and `MemoryLabConfig` grid search. |
| [`03_graph_health_and_ablation.ipynb`](./03_graph_health_and_ablation.ipynb) | Graph Health Scorecard (0–100), PageRank hub centrality, stale memory triage, 6-way retrieval signal ablation (`semantic`, `keyword`, `graph PPR`, `temporal decay`), and pre-import latent-edge MRR/NDCG lift verification. |
| [`04_temporal_drift_and_supersession.ipynb`](./04_temporal_drift_and_supersession.ipynb) | Chronological topic drift velocity & emerging/fading terms, explicit + unlinked evolution chain reconstruction (`replaces`), stratified 3-tier eval suite + $k$-fold cross-validated `MemoryLabConfig` tuning, and pre-import patch orphan-reduction audit. |
| [`04_temporal_drift_and_contradictions.ipynb`](./04_temporal_drift_and_contradictions.ipynb) | Offline temporal decay calibration sweep across decay models and half-lives, plus contradiction candidate detection scored for precision, recall and F1. |
| [`05_rag_context_packing_eval.ipynb`](./05_rag_context_packing_eval.ipynb) | Exact cosine Silhouette cluster threshold calibration, Greedy vs MMR vs Graph-Expanded token-budget RAG context packing benchmark, and embedding-space comparator. |
| [`06_anomaly_detection_and_tag_hygiene.ipynb`](./06_anomaly_detection_and_tag_hygiene.ipynb) | Memory anomaly detection (semantic outliers, stubs, bloat, stale PageRank hubs), tag taxonomy drift normalization, cross-cluster bridge discovery, and CLI/Web v1 contract verification. |
| [`07_reranking_and_hard_negatives.ipynb`](./07_reranking_and_hard_negatives.ipynb) | Multi-signal reranking (Okapi BM25, 4-signal Reciprocal Rank Fusion, Rocchio pseudo-relevance feedback, learned RRF weights) and automated hard-negative distractor mining. |
| [`08_active_learning_and_dedup_calibration.ipynb`](./08_active_learning_and_dedup_calibration.ipynb) | Uncertainty boundary sampling (`duplicate_boundary`, `contradiction_boundary`, `lexical_semantic_disagreement`), change-point ROC-AUC/PR-AUC/F1/precision-safe F0.5 threshold calibration, active-learning curve simulation, and NPMI tag/entity co-occurrence mining. |
| [`09_link_prediction_and_graph_compression.ipynb`](./09_link_prediction_and_graph_compression.ipynb) | 5-way holdout link prediction benchmark (`common_neighbors`, `jaccard_topology`, `adamic_adar`, `semantic_cosine`, `hybrid_adamic_semantic`), $O(V+E)$ Tarjan articulation points & bridge-edge resilience auditor, and memory distillation token compression planner. |
| [`10_interactive_html_report_export.ipynb`](./10_interactive_html_report_export.ipynb) | Zero-dependency standalone interactive HTML5/SVG diagnostic report exporter (`openmemory-ml-report.html`) with live 2D cluster map search/filters, decay curves, eval leaderboard, review queues, and 1-click Patch JSON download. |
| [`11_graph_rag_paths_and_counterfactual_eval.ipynb`](./11_graph_rag_paths_and_counterfactual_eval.ipynb) | Multi-hop Graph RAG spreading-activation path explainer (`seed --[rel]--> mid --[rel]--> target`), leave-one-edge-out & leave-one-relationship-out counterfactual ablation catching harmful distractor edges, and coordinate-optimized per-type temporal half-life calibration. |
| [`12_synthetic_benchmark_and_bias_audit.ipynb`](./12_synthetic_benchmark_and_bias_audit.ipynb) | Deterministic synthetic ground-truth benchmark generator, exact NMI & Adjusted Rand Index (ARI) clustering evaluation, duplicate/contradiction P/R/F1 scoring, and Gini exposure inequality / hub-monopoly / recency-bias fairness auditor. |
| [`13_embedding_geometry_and_quantization_eval.ipynb`](./13_embedding_geometry_and_quantization_eval.ipynb) | Embedding-space isotropy & Radovanović k-NN hubness skewness auditor, All-but-the-Top mean-centering & top-PC whitening repair, and 5-tier vector quantization benchmark (`float32`, `float16`, `int8_sq`, `binary_1bit`, `binary_rerank`). |
| [`14_query_diagnostics_and_failure_taxonomy.ipynb`](./14_query_diagnostics_and_failure_taxonomy.ipynb) | Retrieval query difficulty stratification (`easy`/`medium`/`hard`/`zero_hit`), 6-cause counterfactual failure taxonomy (`vocabulary_mismatch`, `recency_decay_suppression`, `graph_isolation`, `hub_crowding`, `near_duplicate_crowding`, `type_or_tag_shadowing`), IDF missing-tag & bridge-edge enrichments, and 4-strategy Oracle ensemble headroom. |

## Core Capabilities (`openmemory_ml.py`)

1. **Embeddings & 2D Projection** (`encode_memories`, `build_tfidf_embeddings`, `compute_embedding_projection`):
   - Automatically reuses exported numeric vectors when present, supports `sentence-transformers` in Colab (`encoder="sentence-transformer"`), and falls back to a shared L2-normalized sublinear TF-IDF vector space in pure Python.
   - Projects memories to 2D via `umap-learn` when installed, or deterministic centered power-iteration PCA offline.
2. **Semantic Clustering, Deduplication & Contradiction Detection** (`discover_clusters_and_contradictions`, `summarize_clusters`):
   - Groups active latest memories into semantic clusters with TF-IDF topic labels, medoid representatives, cohesion scores, and 2D centroids.
   - Surfaces `merge_duplicate` pairs (cosine + token Jaccard + recency recommendation `merge_keep_newer`) and `contradiction_flag` pairs across negation polarity flips, temporal supersession/migration cues (`migrated`, `replaced`, `deprecated`), and opposing directive antonyms (`postgres`/`sqlite`, `enable`/`disable`, `prefer`/`avoid`).
3. **Latent Graph Edge & Community Discovery** (`discover_latent_edges_and_communities`, `detect_communities_label_propagation`, `compute_graph_modularity`):
   - Discovers missing mutual-$k$NN semantic bridges (`suggestedEdges`) for 2-hop Personalized PageRank.
   - Partitions the combined graph via connected components and weighted label propagation, reporting Newman-Girvan modularity $Q$.
4. **Temporal-Decay & Retrieval Evaluation + Auto-Tuning** (`evaluate_retrieval`, `evaluate_temporal_decay`, `simulate_decay_curves`, `generate_eval_cases_from_graph`, `auto_tune_memory_lab_config`):
   - Evaluates MRR, NDCG@10, Recall@5, Recall@10, Precision@5, HitRate@10, and per-query rankings.
   - Sweeps `fademem`, `act_r`, and `none` across half-lives (`14..365` days) and searches a multi-dimensional retrieval/decay grid for the highest composite score (or MRR / NDCG@10), reporting the delta over the Balanced default.
5. **Validated Patch Export & Markdown Audit** (`export_colab_patch`, `validate_colab_patch`, `format_patch_markdown_report`):
   - Emits a schema-validated `version: 1` `ColabPatchPayload` JSON compatible with both `packages/cli` (`openmemory colab import-patch`) and `apps/web` (`/lab`).
6. **Graph Health, Retrieval Ablation & Patch Diff (`openmemory_health.py`)**:
   - `analyze_graph_health` & `compute_pagerank_centrality`: 0–100 health scorecard across connectivity, tagging, and freshness, plus top PageRank hubs and stale memory candidates.
   - `run_retrieval_ablation`: 6-way signal ablation (`full_hybrid`, `semantic_only`, `keyword_only`, `no_graph_ppr`, `no_temporal_decay`, `with_latent_edges`) proving the exact MRR/NDCG lift before importing latent edges.
   - `diff_colab_patches` & `--diff-against`: track added/removed latent edges, resolved merges/conflicts, and modularity/MRR deltas across snapshots.
7. **Temporal Drift, Evolution Chains, k-Fold CV & Patch Audit (`openmemory_temporal.py`)**:
   - `analyze_temporal_drift`: monthly/weekly topic centroids, cosine drift velocity, peak inflection window, and emerging vs fading TF-IDF terms.
   - `reconstruct_evolution_chains`: reconstructs explicit `replaces`/`supersedes` histories and flags unlinked active temporal replacements.
   - `build_stratified_eval_suite` & `cross_validate_memory_lab_config` (`--cv-folds`): 3-tier stratified benchmark (`temporal_recency`, `graph_bridge`, `direct`) and $k$-fold cross-validation reporting out-of-sample stability and generalization gap.
   - `audit_patch_quality`: verifies edge hygiene (self-loops, duplicates, missing IDs) and simulates exact orphan reduction before import.
8. **Silhouette Cluster Calibration & RAG Context Packing (`openmemory_benchmark.py`)**:
   - `compute_cluster_silhouette` & `sweep_cluster_thresholds` (`--auto-calibrate-clusters`): finds the cluster similarity threshold maximizing cosine separation and coverage.
   - `optimize_context_packing` (`--pack-eval`) & `compare_embedding_spaces`: benchmarks `greedy`, `mmr`, and `graph_expanded` packing across LLM token budgets and compares two embedding spaces via kNN overlap + retrieval MRR/NDCG.
9. **Multi-Signal Reranking & Hard-Negative Mining (`openmemory_rerank.py`)**:
   - `compute_bm25_scores`, `reciprocal_rank_fusion`, `expand_query_rocchio`, and `benchmark_rerankers` (`--rerank-eval`): evaluates 6 retrieval pipelines (`dense_only`, `bm25_only`, `linear_hybrid`, `rrf_4signal`, `rrf_plus_rocchio`, `rrf_calibrated`) and optimizes RRF signal weights.
   - `mine_hard_negatives` (`--hard-negatives-out`): mines top-$k$ distractors and classifies `stale_supersession_distractor`, `lexical_overlap_trap`, and `semantic_lookalike` failure modes into a reusable eval pack.
10. **Memory Anomalies, Tag Hygiene & Contract Verifier (`openmemory_anomalies.py`)**:
    - `detect_memory_anomalies`, `detect_tag_taxonomy_drift`, `discover_cross_cluster_bridges` (`--anomalies`): flags semantic outliers, stubs, bloated memories, stale PageRank hubs, tag alias drift, and disconnected component bridges.
    - `verify_patch_roundtrip_contract` (`--verify-contract`): serializes and validates the full v1 patch round-trip against CLI & Web Lab Studio invariants.
11. **Active Learning & Concept Co-occurrence (`openmemory_active_learning.py`)**:
    - `sample_active_learning_pairs` (`--active-learning`, `--active-learning-out`), `calibrate_decision_thresholds`, `simulate_active_learning_curve`, and `extract_entity_tag_cooccurrence_graph`: uncertainty boundary sampling, ROC-AUC/PR-AUC/F1/F0.5 calibration, and NPMI tag/entity unlinked concept gap detection.
12. **Link Prediction, Tarjan Resilience & Memory Distillation (`openmemory_link_prediction.py`)**:
    - `evaluate_link_prediction`, `analyze_graph_resilience`, and `plan_memory_distillation` (`--resilience`): 5-way holdout edge prediction, iterative $O(V+E)$ Tarjan cut vertices/bridges + semantic backup links, and redundant neighborhood token compression.
13. **Interactive HTML5/SVG Diagnostic Report Exporter (`openmemory_viz.py`)**:
    - `build_report_bundle`, `render_cluster_scatter_svg`, `render_decay_curves_svg`, `export_interactive_html_report`, and `write_interactive_html_report` (`--html-report`): generates a single offline HTML5 file with interactive 2D cluster search/filtering, decay curves, review tables, strict XSS/script escaping, and 1-click Patch JSON export.
14. **Graph RAG Path Explainability & Counterfactual Edge Ablation (`openmemory_graph_rag.py`)**:
    - `explain_multihop_retrieval_paths`: decomposes hybrid scores into semantic, keyword, multi-hop graph spreading, and freshness while tracing top-weighted cycle-free evidence paths.
    - `evaluate_counterfactual_edge_impact` & `calibrate_decay_half_lives_per_type`: classifies edges into `load_bearing`, `harmful`, and `neutral` via leave-one-edge-out MRR/NDCG ablation and optimizes per-type FadeMem half-lives.
15. **Ground-Truth Benchmark & Retrieval Fairness Studio (`openmemory_eval_studio.py`)**:
    - `generate_synthetic_memory_graph`, `compute_clustering_nmi_and_ari`, and `evaluate_pipeline_against_ground_truth`: seeded multi-topic benchmark with exact NMI/ARI clustering scores and duplicate/contradiction P/R/F1.
    - `audit_retrieval_fairness_and_coverage`: computes top-K catalog coverage, Gini exposure inequality, top-3 hub dominance, per-type recall parity, and recency-bias alerts.
16. **Embedding Geometry & Vector Quantization Auditor (`openmemory_embeddings_audit.py`)**:
    - `audit_embedding_geometry` & `apply_all_but_the_top`: diagnoses cosine anisotropy and Radovanović $k$-NN hubness skewness, then repairs collapsed embedding cones via mean-centering + top-$D$ principal-component removal.
    - `benchmark_vector_quantization`: benchmarks `float32`, `float16`, `int8_sq` (4×), `binary_1bit` (32× Hamming), and `binary_rerank` (oversampled rescore) across memory footprint, compression ratio, and k-NN Recall@K.
17. **Query Difficulty Stratification & Failure Taxonomy (`openmemory_query_diagnostics.py`)**:
    - `stratify_query_difficulty` & `diagnose_query_failures`: buckets queries into `easy`/`medium`/`hard`/`zero_hit` and attributes failures across 6 concrete causes (`vocabulary_mismatch`, `recency_decay_suppression`, `graph_isolation`, `hub_crowding`, `near_duplicate_crowding`, `type_or_tag_shadowing`).
    - `recommend_memory_enrichments` & `compute_strategy_complementarity`: suggests IDF-weighted missing tags + bridge edges and quantifies 4-strategy Oracle ensemble MRR headroom and pairwise failure overlap.

## Quick Start

Run locally with pure Python 3.10+ (no external packages required):

```bash
# Run unit tests (including CLI and notebook validation)
python3 -m unittest discover -s ml/colab -p "test_*.py" -v

# Run the complete offline ML audit suite in one command (--all-audits)
python3 ml/colab/run_pipeline.py \
  --demo \
  --all-audits \
  --hard-negatives-out openmemory-hard-negatives.json \
  --active-learning-out openmemory-active-learning-queue.json \
  --out openmemory-colab-patch.json \
  --report colab-report.md

# Run on your own exported graph with self-supervised eval auto-tuning
openmemory export > openmemory-export.json
python3 ml/colab/run_pipeline.py \
  --export openmemory-export.json \
  --auto-eval \
  --out openmemory-colab-patch.json \
  --report colab-report.md

# Preview and import the patch back into OpenMemory
openmemory colab import-patch openmemory-colab-patch.json --dry-run
openmemory colab import-patch openmemory-colab-patch.json --out-config tuned-lab-config.json
```

In Google Colab, install optional accelerators (`pip install -r ml/colab/requirements.txt`) to unlock `sentence-transformers`, `umap-learn`, and `matplotlib` plots, then open any of the notebooks above.
