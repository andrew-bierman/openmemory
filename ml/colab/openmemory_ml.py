"""Optional offline ML toolkit for exported OpenMemory graphs.

Works with pure Python 3.10+ for deterministic local runs and automatically
leverages numpy / umap-learn / sentence-transformers when installed in Google
Colab. Nothing in ml/colab/ is imported by or bundled into the Cloudflare
Workers / Durable Object runtime.
"""

from __future__ import annotations

from collections import Counter, defaultdict, deque
from dataclasses import dataclass
from datetime import datetime, timezone
import math
import random
import re
from typing import Any, Mapping, Sequence

NEGATION_CUES = frozenset(
    {
        "not",
        "never",
        "no",
        "avoid",
        "stop",
        "stopped",
        "deprecated",
        "replaced",
        "instead",
        "unlike",
        "disabled",
        "off",
        "false",
        "dont",
        "cannot",
        "cant",
        "forbid",
        "ban",
        "banned",
    }
)

SUPERSESSION_CUES = frozenset(
    {
        "replaced",
        "deprecated",
        "migrated",
        "switched",
        "superseded",
        "formerly",
        "previously",
        "instead",
        "dropped",
        "retired",
        "sunset",
    }
)

ANTONYM_PAIRS: tuple[tuple[str, str], ...] = (
    ("enable", "disable"),
    ("enabled", "disabled"),
    ("allow", "block"),
    ("allow", "deny"),
    ("always", "never"),
    ("prefer", "avoid"),
    ("use", "avoid"),
    ("keep", "remove"),
    ("include", "exclude"),
    ("sync", "async"),
    ("synchronous", "asynchronous"),
    ("local", "remote"),
    ("public", "private"),
    ("strict", "loose"),
    ("true", "false"),
    ("on", "off"),
    ("dark", "light"),
    ("monolith", "microservices"),
    ("postgres", "sqlite"),
    ("postgresql", "sqlite"),
    ("rest", "graphql"),
    ("npm", "bun"),
    ("yarn", "bun"),
    ("pnpm", "bun"),
)

STOPWORDS = frozenset(
    {
        "a",
        "an",
        "and",
        "are",
        "as",
        "at",
        "be",
        "by",
        "for",
        "from",
        "has",
        "have",
        "in",
        "into",
        "is",
        "it",
        "its",
        "of",
        "on",
        "or",
        "our",
        "that",
        "the",
        "their",
        "this",
        "to",
        "we",
        "with",
        "all",
        "over",
        "should",
        "must",
        "will",
        "can",
    }
)

FADEMEM_DECAY_RATES = {
    "profile": 0.15,
    "procedure": 0.18,
    "decision": 0.20,
    "preference": 0.20,
    "fact": 0.38,
    "insight": 0.42,
    "episode": 0.75,
}

VALID_DECAY_MODELS = frozenset({"none", "act_r", "fademem"})

TOKEN_RE = re.compile(r"[a-z0-9]+")


def tokenize(text: str) -> list[str]:
    return TOKEN_RE.findall(text.lower())


def _memory_text(memory: Mapping[str, Any]) -> str:
    tags = memory.get("tags") or []
    tag_text = " ".join(str(tag) for tag in tags)
    return f"{memory.get('content', '')} {tag_text}".strip()


def _parse_timestamp(raw: Any) -> datetime | None:
    if not isinstance(raw, str) or not raw.strip():
        return None
    try:
        dt = datetime.fromisoformat(raw.replace("Z", "+00:00"))
        if dt.tzinfo is None:
            return dt.replace(tzinfo=timezone.utc)
        return dt
    except ValueError:
        return None


def cosine_similarity(a: Sequence[float], b: Sequence[float]) -> float:
    if len(a) != len(b) or not a:
        return 0.0
    dot = sum(x * y for x, y in zip(a, b))
    na = math.sqrt(sum(x * x for x in a))
    nb = math.sqrt(sum(y * y for y in b))
    if na <= 0.0 or nb <= 0.0:
        return 0.0
    return max(-1.0, min(1.0, dot / (na * nb)))


def token_jaccard(a_text: str, b_text: str) -> float:
    a_set = set(tokenize(a_text)) - STOPWORDS
    b_set = set(tokenize(b_text)) - STOPWORDS
    if not a_set or not b_set:
        a_set = set(tokenize(a_text))
        b_set = set(tokenize(b_text))
    if not a_set or not b_set:
        return 0.0
    return len(a_set & b_set) / len(a_set | b_set)


def build_bag_of_words_embeddings(
    memories: Sequence[dict[str, Any]],
) -> dict[str, list[float]]:
    """Deterministic bag-of-words fallback embeddings."""
    vocab: dict[str, int] = {}
    tokenized: list[tuple[str, list[str]]] = []
    for mem in memories:
        tokens = tokenize(_memory_text(mem))
        tokenized.append((str(mem["id"]), tokens))
        for tok in tokens:
            if tok not in vocab:
                vocab[tok] = len(vocab)

    dim = max(1, len(vocab))
    vectors: dict[str, list[float]] = {}
    for mem_id, tokens in tokenized:
        vec = [0.0] * dim
        for tok in tokens:
            vec[vocab[tok]] += 1.0
        norm = math.sqrt(sum(v * v for v in vec))
        if norm > 0.0:
            vec = [v / norm for v in vec]
        vectors[mem_id] = vec
    return vectors


class TfidfVectorizer:
    """Pure-Python L2-normalized sublinear TF-IDF vectorizer with shared space."""

    def __init__(self, *, ignore_stopwords: bool = True) -> None:
        self.ignore_stopwords = ignore_stopwords
        self.vocab: dict[str, int] = {}
        self.idf: list[float] = []
        self.index_to_term: list[str] = []

    def _tokens(self, text: str) -> list[str]:
        raw = tokenize(text)
        if not self.ignore_stopwords:
            return raw
        filtered = [tok for tok in raw if tok not in STOPWORDS and len(tok) > 1]
        return filtered or raw

    def fit(self, documents: Sequence[str]) -> "TfidfVectorizer":
        doc_freq: Counter[str] = Counter()
        ordered_terms: list[str] = []
        seen: set[str] = set()
        for doc in documents:
            terms = set(self._tokens(doc))
            for term in sorted(terms):
                doc_freq[term] += 1
                if term not in seen:
                    seen.add(term)
                    ordered_terms.append(term)

        n_docs = max(1, len(documents))
        self.vocab = {term: idx for idx, term in enumerate(ordered_terms)}
        self.index_to_term = ordered_terms
        self.idf = [
            math.log((n_docs + 1.0) / (doc_freq[term] + 1.0)) + 1.0
            for term in ordered_terms
        ]
        return self

    def transform_text(self, text: str) -> list[float]:
        dim = max(1, len(self.vocab))
        vec = [0.0] * dim
        counts = Counter(self._tokens(text))
        for term, tf in counts.items():
            idx = self.vocab.get(term)
            if idx is not None:
                vec[idx] = (1.0 + math.log(tf)) * self.idf[idx]
        norm = math.sqrt(sum(v * v for v in vec))
        if norm > 0.0:
            vec = [v / norm for v in vec]
        return vec

    def transform_memories(
        self, memories: Sequence[Mapping[str, Any]]
    ) -> dict[str, list[float]]:
        return {
            str(mem["id"]): self.transform_text(_memory_text(mem))
            for mem in memories
        }

    def top_terms_for_texts(
        self, texts: Sequence[str], *, top_n: int = 4
    ) -> list[str]:
        if not self.vocab or not texts:
            return []
        accum = [0.0] * len(self.vocab)
        for text in texts:
            vec = self.transform_text(text)
            for idx, val in enumerate(vec):
                accum[idx] += val
        ranked = [
            (self.index_to_term[idx], score)
            for idx, score in enumerate(accum)
            if score > 0.0
        ]
        ranked.sort(key=lambda item: (-item[1], item[0]))
        return [term for term, _ in ranked[: max(1, top_n)]]


def build_tfidf_embeddings(
    memories: Sequence[dict[str, Any]],
    queries: Sequence[str] | None = None,
) -> dict[str, list[float]] | tuple[dict[str, list[float]], dict[str, list[float]]]:
    """Fit shared TF-IDF embeddings on memories (and optional queries)."""
    vectorizer = TfidfVectorizer().fit([_memory_text(mem) for mem in memories])
    mem_vectors = vectorizer.transform_memories(memories)
    if queries is None:
        return mem_vectors
    query_vectors = {q: vectorizer.transform_text(q) for q in queries}
    return mem_vectors, query_vectors


def encode_memories(
    export_payload: dict[str, Any],
    *,
    encoder: str = "auto",
    model_name: str = "BAAI/bge-small-en-v1.5",
) -> dict[str, list[float]]:
    """Produce embeddings using exported vectors, SentenceTransformers, TF-IDF, or BoW."""
    memories = _active_memories(export_payload)
    if not memories:
        return {}

    if encoder == "auto":
        exported: dict[str, list[float]] = {}
        for mem in memories:
            raw_vec = mem.get("embedding")
            if (
                isinstance(raw_vec, Sequence)
                and not isinstance(raw_vec, (str, bytes))
                and len(raw_vec) > 0
                and all(isinstance(v, (int, float)) for v in raw_vec)
            ):
                exported[str(mem["id"])] = [float(v) for v in raw_vec]
        if len(exported) == len(memories):
            return exported
        return build_tfidf_embeddings(memories)  # type: ignore[return-value]

    if encoder == "tfidf":
        return build_tfidf_embeddings(memories)  # type: ignore[return-value]

    if encoder == "bow":
        return build_bag_of_words_embeddings(memories)

    if encoder == "sentence-transformer":
        try:
            from sentence_transformers import SentenceTransformer  # type: ignore[import-not-found]
        except ImportError as exc:
            raise RuntimeError(
                "sentence-transformers is not installed. Run `pip install -r ml/colab/requirements.txt` or use encoder='tfidf'."
            ) from exc
        model = SentenceTransformer(model_name)
        texts = [_memory_text(mem) for mem in memories]
        encoded = model.encode(texts, normalize_embeddings=True)
        return {
            str(mem["id"]): [float(x) for x in vec]
            for mem, vec in zip(memories, encoded)
        }

    raise ValueError(
        f"Unsupported encoder {encoder!r}. Expected 'auto', 'tfidf', 'bow', or 'sentence-transformer'."
    )


def _power_iteration_pca(
    matrix: list[list[float]], *, n_components: int = 2, max_iter: int = 60
) -> list[list[float]]:
    """Deterministic pure-Python PCA projection via deflated power iteration."""
    n_samples = len(matrix)
    if n_samples == 0:
        return []
    dim = len(matrix[0])
    if n_samples == 1 or dim == 0:
        return [[0.0] * n_components for _ in range(n_samples)]

    # Center columns
    means = [sum(row[j] for row in matrix) / n_samples for j in range(dim)]
    centered = [[row[j] - means[j] for j in range(dim)] for row in matrix]

    # Work in sample-Gram space (n x n) when dim > n_samples for speed
    gram = [
        [
            sum(centered[i][k] * centered[j][k] for k in range(dim))
            for j in range(n_samples)
        ]
        for i in range(n_samples)
    ]

    coords_by_comp: list[list[float]] = []
    residual = [row[:] for row in gram]

    for comp_idx in range(n_components):
        # Deterministic non-uniform seed vector
        vec = [
            math.sin((i + 1) * (comp_idx + 1) * 1.6180339) + 0.1 * (i + 1)
            for i in range(n_samples)
        ]
        norm = math.sqrt(sum(v * v for v in vec)) or 1.0
        vec = [v / norm for v in vec]

        eigenval = 0.0
        for _ in range(max_iter):
            nxt = [
                sum(residual[i][j] * vec[j] for j in range(n_samples))
                for i in range(n_samples)
            ]
            nxt_norm = math.sqrt(sum(v * v for v in nxt))
            if nxt_norm <= 1e-12:
                vec = [0.0] * n_samples
                eigenval = 0.0
                break
            nxt = [v / nxt_norm for v in nxt]
            eigenval = sum(
                nxt[i] * sum(residual[i][j] * nxt[j] for j in range(n_samples))
                for i in range(n_samples)
            )
            diff = sum(abs(a - b) for a, b in zip(vec, nxt))
            vec = nxt
            if diff < 1e-7:
                break

        scale = math.sqrt(max(0.0, eigenval))
        comp_coords = [v * scale for v in vec]
        coords_by_comp.append(comp_coords)

        if eigenval > 1e-12:
            for i in range(n_samples):
                for j in range(n_samples):
                    residual[i][j] -= eigenval * vec[i] * vec[j]

    # Normalize each axis to [-1, 1] for stable plotting
    normalized_cols: list[list[float]] = []
    for col in coords_by_comp:
        max_abs = max((abs(v) for v in col), default=0.0)
        if max_abs > 1e-12:
            normalized_cols.append([round(v / max_abs, 4) for v in col])
        else:
            normalized_cols.append([0.0] * n_samples)

    return [
        [normalized_cols[c][i] for c in range(n_components)]
        for i in range(n_samples)
    ]


def compute_embedding_projection(
    embeddings: Mapping[str, Sequence[float]],
    *,
    n_components: int = 2,
    method: str = "auto",
    seed: int = 42,
) -> dict[str, list[float]]:
    """Project memory embeddings to 2D/3D using UMAP when installed, else PCA."""
    ids = sorted(embeddings.keys())
    if not ids:
        return {}
    matrix = [[float(v) for v in embeddings[mid]] for mid in ids]

    if method in ("auto", "umap") and len(ids) >= 6:
        try:
            import numpy as np  # type: ignore[import-not-found]
            import umap  # type: ignore[import-not-found]

            n_neighbors = max(2, min(15, len(ids) - 1))
            reducer = umap.UMAP(
                n_components=n_components,
                n_neighbors=n_neighbors,
                metric="cosine",
                random_state=seed,
            )
            projected = reducer.fit_transform(np.asarray(matrix, dtype=float))
            result: dict[str, list[float]] = {}
            max_abs = [
                max((abs(float(row[c])) for row in projected), default=1.0) or 1.0
                for c in range(n_components)
            ]
            for mid, row in zip(ids, projected):
                result[mid] = [
                    round(float(row[c]) / max_abs[c], 4)
                    for c in range(n_components)
                ]
            return result
        except ImportError:
            if method == "umap":
                raise RuntimeError(
                    "umap-learn and numpy are required for method='umap'."
                )

    coords = _power_iteration_pca(matrix, n_components=n_components)
    return {mid: coord for mid, coord in zip(ids, coords)}


def _active_memories(export_payload: dict[str, Any]) -> list[dict[str, Any]]:
    return [
        m
        for m in export_payload.get("memories", [])
        if m.get("status", "active") == "active" and m.get("isLatest", True)
    ]


def _has_polarity_conflict(a_text: str, b_text: str) -> bool:
    a_cues = set(tokenize(a_text)) & NEGATION_CUES
    b_cues = set(tokenize(b_text)) & NEGATION_CUES
    return bool(a_cues) != bool(b_cues)


def _analyze_conflict(
    left: Mapping[str, Any], right: Mapping[str, Any]
) -> tuple[bool, str, list[str]]:
    """Detect negation, supersession, and opposing-directive contradictions."""
    l_text = str(left.get("content", ""))
    r_text = str(right.get("content", ""))
    l_tokens = set(tokenize(l_text))
    r_tokens = set(tokenize(r_text))
    shared_content = (l_tokens & r_tokens) - STOPWORDS - NEGATION_CUES

    signals: list[str] = []
    reasons: list[str] = []

    l_neg = l_tokens & NEGATION_CUES
    r_neg = r_tokens & NEGATION_CUES
    if bool(l_neg) != bool(r_neg):
        cues = sorted(l_neg | r_neg)
        signals.extend(f"negation:{cue}" for cue in cues[:3])
        reasons.append(f"opposing polarity ({', '.join(cues[:2])})")

    l_sup = l_tokens & SUPERSESSION_CUES
    r_sup = r_tokens & SUPERSESSION_CUES
    if (l_sup or r_sup) and bool(l_sup) != bool(r_sup) and len(shared_content) >= 1:
        cues = sorted(l_sup | r_sup)
        signals.extend(f"supersession:{cue}" for cue in cues[:3])
        reasons.append(f"temporal replacement ({', '.join(cues[:2])})")

    if len(shared_content) >= 2:
        for pos, neg in ANTONYM_PAIRS:
            if (pos in l_tokens and neg in r_tokens and neg not in l_tokens and pos not in r_tokens) or (
                neg in l_tokens and pos in r_tokens and pos not in l_tokens and neg not in r_tokens
            ):
                signals.append(f"antonym:{pos}/{neg}")
                reasons.append(f"conflicting directive ({pos} vs {neg})")
                break

    if not reasons:
        return False, "", []
    return True, "; ".join(reasons), signals


def _order_by_recency(
    left: Mapping[str, Any], right: Mapping[str, Any]
) -> tuple[str | None, str | None]:
    l_dt = _parse_timestamp(left.get("updatedAt") or left.get("createdAt"))
    r_dt = _parse_timestamp(right.get("updatedAt") or right.get("createdAt"))
    if l_dt is None or r_dt is None or l_dt == r_dt:
        return None, None
    lid = str(left["id"])
    rid = str(right["id"])
    return (lid, rid) if l_dt > r_dt else (rid, lid)


def summarize_clusters(
    memories: Sequence[dict[str, Any]],
    clusters: Sequence[Sequence[str]],
    embeddings: Mapping[str, Sequence[float]],
    *,
    projection: Mapping[str, Sequence[float]] | None = None,
    top_terms: int = 4,
) -> list[dict[str, Any]]:
    """Build topic labels, medoids, cohesion scores, and 2D centroids per cluster."""
    by_id = {str(m["id"]): m for m in memories}
    vectorizer = TfidfVectorizer().fit([_memory_text(m) for m in memories])
    summaries: list[dict[str, Any]] = []

    ordered_clusters = sorted(
        (sorted(cluster) for cluster in clusters if cluster),
        key=lambda c: (-len(c), c[0]),
    )
    for idx, member_ids in enumerate(ordered_clusters, start=1):
        members = [by_id[mid] for mid in member_ids if mid in by_id]
        if not members:
            continue

        # Medoid = highest average cosine similarity to peers in cluster
        medoid_id = member_ids[0]
        best_avg_sim = -1.0
        pair_sims: list[float] = []
        for i, mid in enumerate(member_ids):
            vec = embeddings.get(mid)
            if not vec:
                continue
            sims_for_node: list[float] = []
            for j, oid in enumerate(member_ids):
                if i == j:
                    continue
                ovec = embeddings.get(oid)
                if not ovec:
                    continue
                sim = cosine_similarity(vec, ovec)
                sims_for_node.append(sim)
                if j > i:
                    pair_sims.append(sim)
            avg_sim = (
                sum(sims_for_node) / len(sims_for_node)
                if sims_for_node
                else 1.0
            )
            if avg_sim > best_avg_sim:
                best_avg_sim = avg_sim
                medoid_id = mid

        texts = [_memory_text(m) for m in members]
        terms = vectorizer.top_terms_for_texts(texts, top_n=top_terms)
        type_counts = Counter(str(m.get("type", "fact")) for m in members)
        dominant_type = type_counts.most_common(1)[0][0]
        cohesion = (
            round(sum(pair_sims) / len(pair_sims), 4) if pair_sims else 1.0
        )
        medoid_content = str(by_id[medoid_id].get("content", "")).strip()
        preview = (
            medoid_content
            if len(medoid_content) <= 120
            else f"{medoid_content[:117]}..."
        )
        label = " · ".join(terms[:3]) if terms else f"Cluster {idx}"

        summary: dict[str, Any] = {
            "clusterId": f"cluster_{idx:02d}",
            "label": label,
            "size": len(member_ids),
            "memberIds": list(member_ids),
            "medoidId": medoid_id,
            "medoidPreview": preview,
            "dominantType": dominant_type,
            "topTerms": terms,
            "cohesion": cohesion,
        }
        if projection:
            pts = [projection[mid] for mid in member_ids if mid in projection]
            if pts:
                dims = len(pts[0])
                summary["centroid2d"] = [
                    round(sum(pt[d] for pt in pts) / len(pts), 4)
                    for d in range(min(2, dims))
                ]
        summaries.append(summary)

    return summaries


def discover_clusters_and_contradictions(
    export_payload: dict[str, Any],
    embeddings: dict[str, Sequence[float]] | None = None,
    *,
    cluster_threshold: float = 0.72,
    duplicate_threshold: float = 0.88,
    contradiction_threshold: float = 0.65,
    include_projection: bool = True,
) -> dict[str, Any]:
    """Cluster active memories and surface duplicate + contradiction candidates."""
    memories = _active_memories(export_payload)
    if embeddings is None:
        embeddings = build_tfidf_embeddings(memories)  # type: ignore[assignment]

    adj: dict[str, list[str]] = defaultdict(list)
    merge_candidates: list[dict[str, Any]] = []
    contradiction_candidates: list[dict[str, Any]] = []

    for i, left in enumerate(memories):
        lid = str(left["id"])
        lvec = embeddings.get(lid)
        if not lvec:
            continue
        for right in memories[i + 1 :]:
            rid = str(right["id"])
            rvec = embeddings.get(rid)
            if not rvec:
                continue
            sim = cosine_similarity(lvec, rvec)
            jaccard = token_jaccard(
                str(left.get("content", "")), str(right.get("content", ""))
            )
            has_conflict, reason, signals = _analyze_conflict(left, right)
            newer_id, older_id = _order_by_recency(left, right)

            if sim >= cluster_threshold:
                adj[lid].append(rid)
                adj[rid].append(lid)

            if sim >= duplicate_threshold and not has_conflict:
                candidate: dict[str, Any] = {
                    "sourceId": lid,
                    "targetId": rid,
                    "similarity": round(sim, 4),
                    "tokenJaccard": round(jaccard, 4),
                    "kind": "merge_duplicate",
                    "reason": "high semantic overlap with consistent polarity",
                    "suggestedAction": "merge_keep_newer"
                    if newer_id
                    else "merge_review",
                }
                if newer_id and older_id:
                    candidate["newerId"] = newer_id
                    candidate["olderId"] = older_id
                merge_candidates.append(candidate)
            elif sim >= contradiction_threshold and has_conflict:
                is_supersession = any(
                    sig.startswith("supersession:") for sig in signals
                )
                candidate = {
                    "sourceId": lid,
                    "targetId": rid,
                    "similarity": round(sim, 4),
                    "tokenJaccard": round(jaccard, 4),
                    "kind": "contradiction_flag",
                    "reason": reason,
                    "signals": signals,
                    "suggestedAction": "supersede_older"
                    if (is_supersession and newer_id)
                    else "review_conflict",
                }
                if newer_id and older_id:
                    candidate["newerId"] = newer_id
                    candidate["olderId"] = older_id
                contradiction_candidates.append(candidate)

    visited: set[str] = set()
    clusters: list[list[str]] = []
    for mem in memories:
        mid = str(mem["id"])
        if mid in visited:
            continue
        comp: list[str] = []
        queue = deque([mid])
        visited.add(mid)
        while queue:
            cur = queue.popleft()
            comp.append(cur)
            for nxt in adj[cur]:
                if nxt not in visited:
                    visited.add(nxt)
                    queue.append(nxt)
        if len(comp) > 1:
            clusters.append(sorted(comp))

    projections = (
        compute_embedding_projection(embeddings, n_components=2)
        if include_projection and embeddings
        else {}
    )
    cluster_summaries = summarize_clusters(
        memories, clusters, embeddings, projection=projections
    )

    return {
        "clusters": clusters,
        "clusterSummaries": cluster_summaries,
        "projections": projections,
        "mergeCandidates": sorted(
            merge_candidates, key=lambda x: x["similarity"], reverse=True
        ),
        "contradictionCandidates": sorted(
            contradiction_candidates, key=lambda x: x["similarity"], reverse=True
        ),
    }


def detect_communities_label_propagation(
    node_ids: Sequence[str],
    weighted_adj: Mapping[str, Mapping[str, float]],
    *,
    max_iter: int = 30,
    seed: int = 42,
) -> list[list[str]]:
    """Weighted deterministic label propagation community detection."""
    ordered = sorted(set(node_ids))
    if not ordered:
        return []
    labels = {nid: nid for nid in ordered}
    rng = random.Random(seed)

    for _ in range(max_iter):
        changed = False
        visit_order = list(ordered)
        rng.shuffle(visit_order)
        for nid in visit_order:
            neighbors = weighted_adj.get(nid)
            if not neighbors:
                continue
            weight_by_label: dict[str, float] = defaultdict(float)
            for nb, weight in neighbors.items():
                if nb in labels:
                    weight_by_label[labels[nb]] += weight
            if not weight_by_label:
                continue
            best_label = min(
                weight_by_label.items(),
                key=lambda item: (-round(item[1], 9), item[0]),
            )[0]
            if best_label != labels[nid]:
                labels[nid] = best_label
                changed = True
        if not changed:
            break

    groups: dict[str, list[str]] = defaultdict(list)
    for nid, label in labels.items():
        groups[label].append(nid)
    communities = [sorted(members) for members in groups.values()]
    communities.sort(key=lambda c: (-len(c), c[0]))
    return communities


def compute_graph_modularity(
    communities: Sequence[Sequence[str]],
    weighted_adj: Mapping[str, Mapping[str, float]],
) -> float:
    """Compute Newman-Girvan weighted modularity Q for a community partition."""
    degrees: dict[str, float] = {}
    two_m = 0.0
    for node, neighbors in weighted_adj.items():
        deg = sum(neighbors.values())
        degrees[node] = deg
        two_m += deg
    if two_m <= 1e-12:
        return 0.0

    node_comm: dict[str, int] = {}
    for cid, members in enumerate(communities):
        for nid in members:
            node_comm[nid] = cid

    q = 0.0
    for u, neighbors in weighted_adj.items():
        cu = node_comm.get(u)
        if cu is None:
            continue
        du = degrees.get(u, 0.0)
        for v, comm_v in node_comm.items():
            if comm_v != cu:
                continue
            a_uv = neighbors.get(v, 0.0)
            dv = degrees.get(v, 0.0)
            q += a_uv - (du * dv) / two_m
    return round(q / two_m, 4)


def discover_latent_edges_and_communities(
    export_payload: dict[str, Any],
    embeddings: dict[str, Sequence[float]] | None = None,
    *,
    top_k: int = 3,
    min_similarity: float = 0.72,
) -> dict[str, Any]:
    """Predict missing mutual-kNN edges and detect graph communities."""
    memories = _active_memories(export_payload)
    if embeddings is None:
        embeddings = build_tfidf_embeddings(memories)  # type: ignore[assignment]

    active_ids = {str(m["id"]) for m in memories}
    existing_pairs: set[tuple[str, str]] = set()
    graph_adj: dict[str, set[str]] = defaultdict(set)
    weighted_adj: dict[str, dict[str, float]] = defaultdict(dict)

    for edge in export_payload.get("edges", []):
        s = str(edge["sourceId"])
        t = str(edge["targetId"])
        w = max(0.05, float(edge.get("weight", 0.75)))
        existing_pairs.add((s, t))
        existing_pairs.add((t, s))
        if s in active_ids and t in active_ids:
            graph_adj[s].add(t)
            graph_adj[t].add(s)
            weighted_adj[s][t] = max(weighted_adj[s].get(t, 0.0), w)
            weighted_adj[t][s] = max(weighted_adj[t].get(s, 0.0), w)

    top_neighbors: dict[str, list[tuple[str, float]]] = {}
    for mem in memories:
        mid = str(mem["id"])
        vec = embeddings.get(mid)
        if not vec:
            continue
        scored: list[tuple[str, float]] = []
        for other in memories:
            oid = str(other["id"])
            if oid == mid:
                continue
            ovec = embeddings.get(oid)
            if not ovec:
                continue
            sim = cosine_similarity(vec, ovec)
            if sim >= min_similarity:
                scored.append((oid, sim))
        scored.sort(key=lambda item: item[1], reverse=True)
        top_neighbors[mid] = scored[:top_k]

    suggested_edges: list[dict[str, Any]] = []
    seen_suggestions: set[tuple[str, str]] = set()
    for mid, neighbors in top_neighbors.items():
        for oid, sim in neighbors:
            pair = (min(mid, oid), max(mid, oid))
            if pair in seen_suggestions or (mid, oid) in existing_pairs:
                continue
            reciprocal = any(
                n_id == mid for n_id, _ in top_neighbors.get(oid, [])
            )
            if reciprocal:
                seen_suggestions.add(pair)
                weight = round(min(0.95, max(0.5, sim)), 4)
                suggested_edges.append(
                    {
                        "sourceId": pair[0],
                        "targetId": pair[1],
                        "relationship": "relates_to",
                        "weight": weight,
                    }
                )
                graph_adj[pair[0]].add(pair[1])
                graph_adj[pair[1]].add(pair[0])
                weighted_adj[pair[0]][pair[1]] = weight
                weighted_adj[pair[1]][pair[0]] = weight

    visited: set[str] = set()
    communities: list[list[str]] = []
    for mem in memories:
        mid = str(mem["id"])
        if mid in visited:
            continue
        comp: list[str] = []
        queue = deque([mid])
        visited.add(mid)
        while queue:
            cur = queue.popleft()
            comp.append(cur)
            for nxt in graph_adj[cur]:
                if nxt not in visited:
                    visited.add(nxt)
                    queue.append(nxt)
        communities.append(sorted(comp))

    communities.sort(key=len, reverse=True)
    lpa_communities = detect_communities_label_propagation(
        list(active_ids), weighted_adj
    )
    modularity = compute_graph_modularity(lpa_communities, weighted_adj)

    return {
        "suggestedEdges": sorted(
            suggested_edges, key=lambda e: e["weight"], reverse=True
        ),
        "communities": communities,
        "labelPropagationCommunities": lpa_communities,
        "modularity": modularity,
        "stats": {
            "activeMemories": len(memories),
            "existingEdges": len(existing_pairs) // 2,
            "suggestedEdges": len(suggested_edges),
            "connectedComponents": len(communities),
            "lpaCommunities": len(lpa_communities),
            "modularity": modularity,
        },
    }


@dataclass(frozen=True)
class EvalCase:
    query: str
    expected_ids: tuple[str, ...]
    category: str = "general"


def compute_decay_freshness(
    age_days: float,
    memory_type: str,
    decay_model: str,
    half_life_days: int,
) -> float:
    """Compute OpenMemory freshness factor in (0, 1] for FadeMem / ACT-R / None."""
    if decay_model == "none":
        return 1.0
    safe_age = max(0.0, float(age_days))
    scaled_age = safe_age * (45.0 / max(7, int(half_life_days)))
    rate = (
        0.5
        if decay_model == "act_r"
        else FADEMEM_DECAY_RATES.get(str(memory_type), 0.38)
    )
    return (1.0 + scaled_age) ** (-rate)


def simulate_decay_curves(
    *,
    days: Sequence[int] = (0, 1, 7, 14, 30, 60, 90, 180, 365),
    decay_model: str = "fademem",
    half_life_days: int = 45,
) -> dict[str, list[dict[str, float]]]:
    """Return freshness retention curves by memory type for plotting & analysis."""
    curves: dict[str, list[dict[str, float]]] = {}
    for mem_type in FADEMEM_DECAY_RATES:
        curves[mem_type] = [
            {
                "day": int(d),
                "freshness": round(
                    compute_decay_freshness(
                        d, mem_type, decay_model, half_life_days
                    ),
                    4,
                ),
            }
            for d in days
        ]
    return curves


def _score_corpus(
    memories: Sequence[dict[str, Any]],
    edges: Sequence[dict[str, Any]],
    embeddings: Mapping[str, Sequence[float]],
    query: str,
    query_embedding: Sequence[float],
    *,
    semantic_weight: float,
    keyword_weight: float,
    graph_weight: float,
    hop_depth: int,
    decay_model: str,
    half_life_days: int,
    now: datetime,
) -> list[str]:
    q_terms = set(tokenize(query))
    direct_scores: dict[str, float] = {}
    for mem in memories:
        mid = str(mem["id"])
        vec = embeddings.get(mid, ())
        sem = max(0.0, cosine_similarity(query_embedding, vec)) if vec else 0.0
        m_terms = set(tokenize(_memory_text(mem)))
        kw = (len(q_terms & m_terms) / len(q_terms)) if q_terms else 0.0
        total_w = max(1e-6, semantic_weight + keyword_weight)
        direct_scores[mid] = (semantic_weight * sem + keyword_weight * kw) / total_w

    # Propagate bounded PPR-like mass across hop_depth iterations
    adj: dict[str, list[tuple[str, float]]] = defaultdict(list)
    for edge in edges:
        w = float(edge.get("weight", 0.7))
        s, t = str(edge["sourceId"]), str(edge["targetId"])
        adj[s].append((t, w))
        adj[t].append((s, w * 0.85))

    ppr = dict(direct_scores)
    for _ in range(max(1, min(3, hop_depth))):
        nxt = {k: 0.15 * v for k, v in direct_scores.items()}
        for node, mass in ppr.items():
            neighbors = adj.get(node)
            if not neighbors:
                nxt[node] = nxt.get(node, 0.0) + 0.85 * mass
                continue
            total = sum(w for _, w in neighbors) + 0.35
            nxt[node] = nxt.get(node, 0.0) + 0.85 * mass * (0.35 / total)
            for nb, w in neighbors:
                nxt[nb] = nxt.get(nb, 0.0) + 0.85 * mass * (w / total)
        ppr = nxt

    ranked: list[tuple[str, float]] = []
    for mem in memories:
        mid = str(mem["id"])
        base = direct_scores.get(mid, 0.0) + graph_weight * ppr.get(mid, 0.0)
        dt = _parse_timestamp(mem.get("updatedAt") or mem.get("createdAt"))
        age_days = max(0.0, (now - dt).total_seconds() / 86400.0) if dt else 0.0
        freshness = compute_decay_freshness(
            age_days, str(mem.get("type", "fact")), decay_model, half_life_days
        )
        prior = 0.78 + 0.22 * freshness
        ranked.append((mid, base * prior))

    ranked.sort(key=lambda item: (-item[1], item[0]))
    return [mid for mid, _ in ranked]


def _ndcg_at_k(ranked_ids: Sequence[str], expected: set[str], k: int = 10) -> float:
    if not expected:
        return 0.0
    dcg = 0.0
    for idx, mid in enumerate(ranked_ids[:k], start=1):
        if mid in expected:
            dcg += 1.0 / math.log2(idx + 1.0)
    ideal_hits = min(len(expected), k)
    idcg = sum(1.0 / math.log2(idx + 1.0) for idx in range(1, ideal_hits + 1))
    return dcg / idcg if idcg > 0.0 else 0.0


def _prepare_eval_embeddings(
    memories: Sequence[dict[str, Any]],
    eval_cases: Sequence[EvalCase],
    embeddings: Mapping[str, Sequence[float]] | None,
    query_embeddings: Mapping[str, Sequence[float]] | None,
) -> tuple[Mapping[str, Sequence[float]], Mapping[str, Sequence[float]]]:
    if embeddings is None or query_embeddings is None:
        mem_vecs, q_vecs = build_tfidf_embeddings(
            memories, [c.query for c in eval_cases]
        )  # type: ignore[misc]
        if embeddings is None:
            embeddings = mem_vecs
        if query_embeddings is None:
            # Only reuse fitted TF-IDF query vectors when dimensions align
            sample_mem = next(iter(embeddings.values()), ())
            sample_q = next(iter(q_vecs.values()), ())
            if len(sample_mem) == len(sample_q):
                query_embeddings = q_vecs
            else:
                query_embeddings = {c.query: () for c in eval_cases}
    return embeddings, query_embeddings


def evaluate_retrieval(
    export_payload: dict[str, Any],
    eval_cases: Sequence[EvalCase],
    *,
    semantic_weight: float = 0.45,
    keyword_weight: float = 0.25,
    graph_weight: float = 0.30,
    hop_depth: int = 2,
    decay_model: str = "fademem",
    half_life_days: int = 45,
    embeddings: Mapping[str, Sequence[float]] | None = None,
    query_embeddings: Mapping[str, Sequence[float]] | None = None,
    now: datetime | None = None,
) -> dict[str, Any]:
    """Compute MRR, NDCG@10, Recall@5, Recall@10, Precision@5, HitRate@10, and per-query trace."""
    memories = _active_memories(export_payload)
    edges = export_payload.get("edges", [])
    ref_now = now or datetime.now(timezone.utc)
    mem_embs, q_embs = _prepare_eval_embeddings(
        memories, eval_cases, embeddings, query_embeddings
    )

    if not eval_cases:
        return {
            "mrr": 0.0,
            "ndcgAt10": 0.0,
            "recallAt5": 0.0,
            "recallAt10": 0.0,
            "precisionAt5": 0.0,
            "hitRateAt10": 0.0,
            "compositeScore": 0.0,
            "perQuery": [],
        }

    mrr_sum = 0.0
    ndcg_sum = 0.0
    recall5_sum = 0.0
    recall10_sum = 0.0
    prec5_sum = 0.0
    hit10_sum = 0.0
    per_query: list[dict[str, Any]] = []

    for case in eval_cases:
        ordered = _score_corpus(
            memories,
            edges,
            mem_embs,
            case.query,
            q_embs.get(case.query, ()),
            semantic_weight=semantic_weight,
            keyword_weight=keyword_weight,
            graph_weight=graph_weight,
            hop_depth=hop_depth,
            decay_model=decay_model,
            half_life_days=half_life_days,
            now=ref_now,
        )
        expected = set(case.expected_ids)
        first_rank: int | None = None
        rr = 0.0
        for idx, mid in enumerate(ordered[:10], start=1):
            if mid in expected:
                first_rank = idx
                rr = 1.0 / idx
                break
        hits_5 = len(expected & set(ordered[:5]))
        hits_10 = len(expected & set(ordered[:10]))
        denom = max(1, len(expected))
        rec5 = hits_5 / denom
        rec10 = hits_10 / denom
        prec5 = hits_5 / max(1, min(5, len(ordered)))
        ndcg10 = _ndcg_at_k(ordered, expected, k=10)
        hit10 = 1.0 if hits_10 > 0 else 0.0

        mrr_sum += rr
        ndcg_sum += ndcg10
        recall5_sum += rec5
        recall10_sum += rec10
        prec5_sum += prec5
        hit10_sum += hit10

        per_query.append(
            {
                "query": case.query,
                "category": case.category,
                "expectedIds": list(case.expected_ids),
                "topHits": ordered[:5],
                "firstRank": first_rank,
                "reciprocalRank": round(rr, 4),
                "ndcgAt10": round(ndcg10, 4),
                "recallAt5": round(rec5, 4),
            }
        )

    n = len(eval_cases)
    mrr = mrr_sum / n
    ndcg10 = ndcg_sum / n
    recall5 = recall5_sum / n
    recall10 = recall10_sum / n
    precision5 = prec5_sum / n
    hit_rate10 = hit10_sum / n
    composite = 0.50 * mrr + 0.35 * ndcg10 + 0.15 * recall5

    return {
        "mrr": round(mrr, 4),
        "ndcgAt10": round(ndcg10, 4),
        "recallAt5": round(recall5, 4),
        "recallAt10": round(recall10, 4),
        "precisionAt5": round(precision5, 4),
        "hitRateAt10": round(hit_rate10, 4),
        "compositeScore": round(composite, 4),
        "perQuery": per_query,
    }


def evaluate_temporal_decay(
    export_payload: dict[str, Any],
    eval_cases: Sequence[EvalCase],
    *,
    decay_models: Sequence[str] = ("none", "act_r", "fademem"),
    half_lives: Sequence[int] = (14, 30, 45, 90, 180, 365),
    semantic_weight: float = 0.45,
    keyword_weight: float = 0.25,
    graph_weight: float = 0.30,
    hop_depth: int = 2,
    embeddings: Mapping[str, Sequence[float]] | None = None,
    query_embeddings: Mapping[str, Sequence[float]] | None = None,
    now: datetime | None = None,
) -> dict[str, Any]:
    """Sweep decay models and half-lives to measure temporal retrieval sensitivity."""
    memories = _active_memories(export_payload)
    ref_now = now or datetime.now(timezone.utc)
    mem_embs, q_embs = _prepare_eval_embeddings(
        memories, eval_cases, embeddings, query_embeddings
    )

    sweep: list[dict[str, Any]] = []
    seen: set[tuple[str, int]] = set()
    for model in decay_models:
        lives = (365,) if model == "none" else half_lives
        for hl in lives:
            key = (model, int(hl))
            if key in seen:
                continue
            seen.add(key)
            metrics = evaluate_retrieval(
                export_payload,
                eval_cases,
                semantic_weight=semantic_weight,
                keyword_weight=keyword_weight,
                graph_weight=graph_weight,
                hop_depth=hop_depth,
                decay_model=model,
                half_life_days=int(hl),
                embeddings=mem_embs,
                query_embeddings=q_embs,
                now=ref_now,
            )
            sweep.append(
                {
                    "decayModel": model,
                    "halfLifeDays": int(hl),
                    "mrr": metrics["mrr"],
                    "ndcgAt10": metrics["ndcgAt10"],
                    "recallAt5": metrics["recallAt5"],
                    "compositeScore": metrics["compositeScore"],
                }
            )

    sweep.sort(
        key=lambda row: (
            -row["compositeScore"],
            -row["mrr"],
            row["decayModel"],
            row["halfLifeDays"],
        )
    )

    # Summarize corpus age buckets
    age_buckets = {"recent_0_7d": 0, "mid_8_30d": 0, "aged_31d_plus": 0, "unknown": 0}
    for mem in memories:
        dt = _parse_timestamp(mem.get("updatedAt") or mem.get("createdAt"))
        if dt is None:
            age_buckets["unknown"] += 1
        else:
            age = max(0.0, (ref_now - dt).total_seconds() / 86400.0)
            if age <= 7.0:
                age_buckets["recent_0_7d"] += 1
            elif age <= 30.0:
                age_buckets["mid_8_30d"] += 1
            else:
                age_buckets["aged_31d_plus"] += 1

    return {
        "best": sweep[0] if sweep else None,
        "sweep": sweep,
        "ageBuckets": age_buckets,
    }


def generate_eval_cases_from_graph(
    export_payload: dict[str, Any],
    *,
    max_cases: int = 12,
) -> list[EvalCase]:
    """Generate deterministic self-supervised eval queries from corpus & graph structure."""
    memories = _active_memories(export_payload)
    if not memories:
        return []
    by_id = {str(m["id"]): m for m in memories}
    neighbors: dict[str, set[str]] = defaultdict(set)
    for edge in export_payload.get("edges", []):
        s, t = str(edge["sourceId"]), str(edge["targetId"])
        if s in by_id and t in by_id:
            neighbors[s].add(t)
            neighbors[t].add(s)

    vectorizer = TfidfVectorizer().fit([_memory_text(m) for m in memories])
    cases: list[EvalCase] = []
    seen_queries: set[str] = set()

    # Prefer memories with richer content / connections first
    ranked_memories = sorted(
        memories,
        key=lambda m: (-len(neighbors[str(m["id"])]), -len(tokenize(_memory_text(m))), str(m["id"])),
    )

    for mem in ranked_memories:
        if len(cases) >= max_cases:
            break
        mid = str(mem["id"])
        terms = vectorizer.top_terms_for_texts([_memory_text(mem)], top_n=4)
        if len(terms) < 2:
            continue
        query = " ".join(terms[:3])
        if query in seen_queries:
            continue
        seen_queries.add(query)
        expected = tuple(sorted({mid, *list(neighbors[mid])[:2]}))
        cases.append(
            EvalCase(
                query=query,
                expected_ids=expected,
                category=str(mem.get("type", "fact")),
            )
        )

    return cases


DEFAULT_TUNING_GRID: tuple[tuple[float, float, float, int, str, int], ...] = (
    # Balanced & semantic-heavy FadeMem configs
    (0.45, 0.25, 0.30, 2, "fademem", 45),
    (0.55, 0.20, 0.25, 2, "fademem", 45),
    (0.60, 0.20, 0.20, 1, "fademem", 45),
    (0.50, 0.30, 0.20, 1, "fademem", 30),
    (0.40, 0.20, 0.40, 2, "fademem", 90),
    (0.35, 0.20, 0.45, 3, "fademem", 120),
    (0.45, 0.25, 0.30, 2, "fademem", 14),
    (0.45, 0.25, 0.30, 2, "fademem", 180),
    # Keyword-leaning & ACT-R decay configs
    (0.25, 0.55, 0.20, 1, "act_r", 90),
    (0.35, 0.45, 0.20, 1, "act_r", 45),
    (0.45, 0.25, 0.30, 2, "act_r", 45),
    (0.40, 0.25, 0.35, 2, "act_r", 120),
    # Timeless (no decay) configs for evergreen knowledge bases
    (0.45, 0.25, 0.30, 2, "none", 365),
    (0.60, 0.20, 0.20, 1, "none", 365),
    (0.35, 0.20, 0.45, 3, "none", 365),
    (0.30, 0.50, 0.20, 1, "none", 365),
)


def auto_tune_memory_lab_config(
    export_payload: dict[str, Any],
    eval_cases: Sequence[EvalCase],
    *,
    embeddings: Mapping[str, Sequence[float]] | None = None,
    query_embeddings: Mapping[str, Sequence[float]] | None = None,
    now: datetime | None = None,
    metric: str = "composite",
    candidates: Sequence[tuple[float, float, float, int, str, int]] | None = None,
) -> dict[str, Any]:
    """Grid-search MemoryLabConfig retrieval + temporal decay knobs."""
    if metric not in ("composite", "mrr", "ndcg"):
        raise ValueError(
            f"Unsupported metric {metric!r}. Expected 'composite', 'mrr', or 'ndcg'."
        )
    memories = _active_memories(export_payload)
    ref_now = now or datetime.now(timezone.utc)
    mem_embs, q_embs = _prepare_eval_embeddings(
        memories, eval_cases, embeddings, query_embeddings
    )
    grid = tuple(candidates) if candidates else DEFAULT_TUNING_GRID

    baseline = evaluate_retrieval(
        export_payload,
        eval_cases,
        semantic_weight=0.45,
        keyword_weight=0.25,
        graph_weight=0.30,
        hop_depth=2,
        decay_model="fademem",
        half_life_days=45,
        embeddings=mem_embs,
        query_embeddings=q_embs,
        now=ref_now,
    )

    metric_key = {
        "composite": "compositeScore",
        "mrr": "mrr",
        "ndcg": "ndcgAt10",
    }[metric]

    scored_runs: list[tuple[float, tuple[float, float, float, int, str, int], dict[str, Any]]] = []
    for params in grid:
        sem_w, kw_w, g_w, hops, decay, half_life = params
        metrics = evaluate_retrieval(
            export_payload,
            eval_cases,
            semantic_weight=sem_w,
            keyword_weight=kw_w,
            graph_weight=g_w,
            hop_depth=hops,
            decay_model=decay,
            half_life_days=half_life,
            embeddings=mem_embs,
            query_embeddings=q_embs,
            now=ref_now,
        )
        scored_runs.append((float(metrics[metric_key]), params, metrics))

    scored_runs.sort(
        key=lambda item: (
            -item[0],
            -item[2]["mrr"],
            -item[2]["ndcgAt10"],
        )
    )

    best_score, best_params, best_metrics = scored_runs[0]
    sem_w, kw_w, g_w, hops, decay, half_life = best_params

    leaderboard = [
        {
            "semanticWeight": p[0],
            "keywordWeight": p[1],
            "graphWeight": p[2],
            "hopDepth": p[3],
            "decayModel": p[4],
            "decayHalfLifeDays": p[5],
            "mrr": m["mrr"],
            "ndcgAt10": m["ndcgAt10"],
            "recallAt5": m["recallAt5"],
            "compositeScore": m["compositeScore"],
        }
        for _, p, m in scored_runs[:5]
    ]

    decay_comparison = evaluate_temporal_decay(
        export_payload,
        eval_cases,
        semantic_weight=sem_w,
        keyword_weight=kw_w,
        graph_weight=g_w,
        hop_depth=hops,
        embeddings=mem_embs,
        query_embeddings=q_embs,
        now=ref_now,
    )

    return {
        "metric": metric,
        "bestScore": round(best_score, 4),
        "bestMrr": best_metrics["mrr"],
        "bestNdcgAt10": best_metrics["ndcgAt10"],
        "bestRecallAt5": best_metrics["recallAt5"],
        "bestComposite": best_metrics["compositeScore"],
        "baselineMrr": baseline["mrr"],
        "mrrDelta": round(best_metrics["mrr"] - baseline["mrr"], 4),
        "leaderboard": leaderboard,
        "perQuery": best_metrics["perQuery"],
        "decayComparison": decay_comparison,
        "config": {
            "version": 1,
            "preset": "custom",
            "evolution": {
                "timeTravelEnabled": True,
                "showSuperseded": True,
                "decayModel": decay,
                "decayHalfLifeDays": half_life,
            },
            "retrieval": {
                "semanticWeight": sem_w,
                "keywordWeight": kw_w,
                "graphWeight": g_w,
                "hopDepth": hops,
                "resultLimit": 8,
                "aiRerank": True,
            },
        },
    }


def validate_colab_patch(patch: Mapping[str, Any]) -> list[str]:
    """Validate a ColabPatchPayload v1 dict; returns a list of error strings."""
    errors: list[str] = []
    if patch.get("version") != 1:
        errors.append("Patch version must be 1.")

    bulk = patch.get("bulkEdgesPayload")
    if not isinstance(bulk, Mapping) or not isinstance(bulk.get("edges"), list):
        errors.append("Missing bulkEdgesPayload.edges array.")
    else:
        for idx, edge in enumerate(bulk["edges"]):
            if not isinstance(edge, Mapping):
                errors.append(f"Edge #{idx} must be an object.")
                continue
            for field in ("sourceId", "targetId", "relationship"):
                val = edge.get(field)
                if not isinstance(val, str) or not val.strip():
                    errors.append(f"Edge #{idx} missing non-empty {field}.")
            weight = edge.get("weight")
            if weight is not None and (
                not isinstance(weight, (int, float))
                or not math.isfinite(weight)
                or weight < 0.0
                or weight > 1.0
            ):
                errors.append(f"Edge #{idx} weight must be finite in [0, 1].")

    tuned = patch.get("tunedConfig")
    if tuned is not None:
        if not isinstance(tuned, Mapping) or tuned.get("version") != 1:
            errors.append("tunedConfig must be a version 1 MemoryLabConfig object.")
        else:
            evo = tuned.get("evolution")
            if isinstance(evo, Mapping):
                if evo.get("decayModel") not in VALID_DECAY_MODELS:
                    errors.append(
                        f"tunedConfig.evolution.decayModel must be one of {sorted(VALID_DECAY_MODELS)}."
                    )
                hl = evo.get("decayHalfLifeDays")
                if not isinstance(hl, (int, float)) or hl < 7 or hl > 365:
                    errors.append(
                        "tunedConfig.evolution.decayHalfLifeDays must be in [7, 365]."
                    )

    return errors


def export_colab_patch(
    export_payload: dict[str, Any],
    *,
    embeddings: dict[str, Sequence[float]] | None = None,
    eval_cases: Sequence[EvalCase] = (),
    max_edges: int = 100,
    cluster_threshold: float = 0.72,
    duplicate_threshold: float = 0.88,
    contradiction_threshold: float = 0.65,
    top_k_neighbors: int = 3,
    min_edge_similarity: float = 0.72,
    auto_eval: bool = False,
    metric: str = "composite",
    now: datetime | None = None,
) -> dict[str, Any]:
    """Build a validated v1 ColabPatchPayload for CLI (`openmemory colab import-patch`) & `/lab`."""
    memories = _active_memories(export_payload)
    resolved_embeddings = (
        embeddings if embeddings is not None else encode_memories(export_payload)
    )
    clusters = discover_clusters_and_contradictions(
        export_payload,
        resolved_embeddings,
        cluster_threshold=cluster_threshold,
        duplicate_threshold=duplicate_threshold,
        contradiction_threshold=contradiction_threshold,
    )
    latent = discover_latent_edges_and_communities(
        export_payload,
        resolved_embeddings,
        top_k=top_k_neighbors,
        min_similarity=min_edge_similarity,
    )
    edges = [
        {
            "sourceId": edge["sourceId"],
            "targetId": edge["targetId"],
            "relationship": edge["relationship"],
            "weight": edge["weight"],
            "metadata": {"origin": "colab_ml_latent"},
        }
        for edge in latent["suggestedEdges"][: max(0, min(100, max_edges))]
    ]

    effective_eval_cases = (
        list(eval_cases)
        if eval_cases
        else (generate_eval_cases_from_graph(export_payload) if auto_eval else [])
    )
    tuned = (
        auto_tune_memory_lab_config(
            export_payload,
            effective_eval_cases,
            embeddings=resolved_embeddings,
            metric=metric,
            now=now,
        )
        if effective_eval_cases
        else None
    )

    patch: dict[str, Any] = {
        "version": 1,
        "generatedAt": (now or datetime.now(timezone.utc)).isoformat(),
        "bulkEdgesPayload": {"edges": edges},
        "reviewQueue": {
            "mergeCandidates": clusters["mergeCandidates"],
            "contradictionCandidates": clusters["contradictionCandidates"],
        },
        "communities": latent["communities"],
        "clusterSummaries": clusters["clusterSummaries"],
        "projections": clusters["projections"],
        "summary": {
            "activeMemories": len(memories),
            "existingEdges": latent["stats"]["existingEdges"],
            "suggestedEdges": len(edges),
            "clusterCount": len(clusters["clusterSummaries"]),
            "communityCount": len(latent["communities"]),
            "lpaCommunityCount": len(latent["labelPropagationCommunities"]),
            "modularity": latent["modularity"],
            "mergeCandidateCount": len(clusters["mergeCandidates"]),
            "contradictionCandidateCount": len(clusters["contradictionCandidates"]),
        },
    }
    if tuned:
        patch["tunedConfig"] = tuned["config"]
        patch["bestMrr"] = tuned["bestMrr"]
        patch["evalReport"] = {
            "evalCaseCount": len(effective_eval_cases),
            "selfSupervised": not bool(eval_cases),
            "metric": tuned["metric"],
            "bestMrr": tuned["bestMrr"],
            "bestNdcgAt10": tuned["bestNdcgAt10"],
            "bestRecallAt5": tuned["bestRecallAt5"],
            "bestComposite": tuned["bestComposite"],
            "baselineMrr": tuned["baselineMrr"],
            "mrrDelta": tuned["mrrDelta"],
            "leaderboard": tuned["leaderboard"],
            "decayComparison": tuned["decayComparison"],
        }

    errors = validate_colab_patch(patch)
    if errors:
        raise ValueError(f"Generated invalid Colab patch: {'; '.join(errors)}")
    return patch


def format_patch_markdown_report(
    patch: Mapping[str, Any],
    export_payload: Mapping[str, Any] | None = None,
) -> str:
    """Render a human-readable Markdown report from an exported Colab patch."""
    by_id: dict[str, str] = {}
    if export_payload:
        for mem in export_payload.get("memories", []):
            content = str(mem.get("content", "")).strip()
            by_id[str(mem["id"])] = (
                content if len(content) <= 72 else f"{content[:69]}..."
            )

    summary = patch.get("summary") or {}
    edges = (patch.get("bulkEdgesPayload") or {}).get("edges") or []
    review = patch.get("reviewQueue") or {}
    merges = review.get("mergeCandidates") or []
    contradictions = review.get("contradictionCandidates") or []
    clusters = patch.get("clusterSummaries") or []
    eval_report = patch.get("evalReport")

    lines = [
        "# OpenMemory Colab ML Report",
        "",
        "## Overview",
        "",
        f"- Active memories: **{summary.get('activeMemories', 'n/a')}**",
        f"- Latent edges ready to import: **{len(edges)}**",
        f"- Semantic clusters: **{len(clusters)}** (graph modularity Q = **{summary.get('modularity', 0.0)}**)",
        f"- Merge candidates: **{len(merges)}**",
        f"- Contradiction candidates: **{len(contradictions)}**",
    ]

    if clusters:
        lines.extend(
            [
                "",
                "## Semantic Clusters",
                "",
                "| Cluster | Topic | Size | Cohesion | Medoid |",
                "| --- | --- | ---: | ---: | --- |",
            ]
        )
        for c in clusters[:10]:
            lines.append(
                f"| `{c['clusterId']}` | {c['label']} | {c['size']} | {c['cohesion']:.2f} | `{c['medoidId']}` |"
            )

    if merges:
        lines.extend(
            [
                "",
                "## Merge Candidates",
                "",
                "| Source | Target | Similarity | Action |",
                "| --- | --- | ---: | --- |",
            ]
        )
        for m in merges[:10]:
            lines.append(
                f"| `{m['sourceId']}` | `{m['targetId']}` | {m['similarity']:.2f} | {m.get('suggestedAction', 'merge_review')} |"
            )

    if contradictions:
        lines.extend(
            [
                "",
                "## Contradiction Candidates",
                "",
                "| Source | Target | Similarity | Reason |",
                "| --- | --- | ---: | --- |",
            ]
        )
        for c in contradictions[:10]:
            lines.append(
                f"| `{c['sourceId']}` | `{c['targetId']}` | {c['similarity']:.2f} | {c.get('reason', 'polarity conflict')} |"
            )

    if eval_report:
        lines.extend(
            [
                "",
                "## Retrieval & Temporal-Decay Eval",
                "",
                f"- Eval cases: **{eval_report['evalCaseCount']}** ({'self-supervised' if eval_report.get('selfSupervised') else 'custom'})",
                f"- Best MRR: **{eval_report['bestMrr']:.4f}** (delta vs baseline: `{eval_report['mrrDelta']:+.4f}`)",
                f"- Best NDCG@10: **{eval_report['bestNdcgAt10']:.4f}** · Recall@5: **{eval_report['bestRecallAt5']:.4f}**",
            ]
        )

    if by_id and edges:
        lines.extend(["", "## Top Suggested Latent Edges", ""])
        for edge in edges[:5]:
            s = edge["sourceId"]
            t = edge["targetId"]
            lines.append(
                f"- `{s}` ↔ `{t}` (weight **{edge.get('weight', 0.0):.2f}**): {by_id.get(s, s)} ↔ {by_id.get(t, t)}"
            )

    return "\n".join(lines) + "\n"
