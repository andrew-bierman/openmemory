# OpenMemory Optional Colab ML Track

Zero-bloat, offline ML toolkit for analyzing exported OpenMemory graphs (`GraphExportPayload` v1) in Google Colab or any Python 3.10+ environment. **Nothing in `ml/colab/` is imported by or bundled into the Cloudflare Workers / Durable Object runtime.**

## Capabilities

1. **Semantic Clustering & Contradiction Detection** (`discover_clusters_and_contradictions`):
   - Groups active memories by cosine similarity (and optional UMAP 2D projection when `umap-learn` is installed).
   - Flags high-similarity pairs (`>= 0.86`) as `merge_duplicate` candidates and opposing-polarity high-similarity pairs (negation/replacement cues) as `contradiction_flag` candidates.
2. **Latent Graph Edge & Community Discovery** (`discover_latent_edges_and_communities`):
   - Discovers mutual-$k$NN semantic bridges missing from the explicit edge table (`suggested_edges` for 2-hop Personalized PageRank).
   - Partitions the combined graph into connected/modular communities.
3. **`MemoryLabConfig` Auto-Tuner** (`auto_tune_memory_lab_config`):
   - Searches over `semanticWeight`, `keywordWeight`, `graphWeight`, `hopDepth`, `decayModel`, and `decayHalfLifeDays` against an exported corpus + eval slice `(query, expected_ids)`.
   - Outputs a valid `MemoryLabConfig` v1 JSON ready to import into the Memory Lab UI (`/lab`) or pass as `tuning` to `POST /v1/search`.

## Quick Start

```bash
pip install -r ml/colab/requirements.txt
python3 -m unittest ml/colab/test_openmemory_ml.py
```

Or open `ml/colab/openmemory_colab.ipynb` in Google Colab, upload your `openmemory-export.json`, and run all cells.
