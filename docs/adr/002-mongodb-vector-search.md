# ADR-002 — MongoDB Atlas Vector Search over Pinecone

**Date:** 2026-05-30
**Status:** Accepted

---

## Context

The RAG pipeline requires a vector store to persist document embeddings and perform similarity search (k-nearest neighbours) filtered by tenant namespace. The original prototype used Pinecone as a dedicated vector database.

Two options were evaluated:
1. **Pinecone** — managed vector database, purpose-built for similarity search
2. **MongoDB Atlas Vector Search** — vector index built into the existing MongoDB Atlas cluster

---

## Decision

Use **MongoDB Atlas Vector Search** as the primary vector store.

---

## Rationale

**Stack consolidation**
Pinecone would introduce a second managed service with its own SDK, API key, billing account, and failure mode. MongoDB Atlas Vector Search provides equivalent functionality within the same cluster that already stores tenant configs and conversation history. One fewer external dependency reduces operational complexity and demo setup friction.

**Free tier availability**
MongoDB Atlas M0 (free tier) supports Vector Search indexes. Pinecone's free tier has significant limitations on index size and query throughput. For a demo environment, Atlas M0 is sufficient without cost.

**Query flexibility**
Atlas Vector Search runs as an aggregation pipeline stage (`$vectorSearch`), which allows combining vector similarity with standard MongoDB filters (e.g., `{ tenantSlug: "ecommerce" }`) in a single query. Pinecone requires pre-filtering via metadata, which is less expressive.

**Escape hatch**
The `rag.ts` module abstracts the vector store behind a function interface. If a production use case requires Pinecone's performance characteristics (millions of vectors, sub-10ms latency), the implementation can be swapped without changing the service or route layers.

---

## Configuration

```json
{
  "mappings": {
    "fields": {
      "embedding": [{
        "type": "knnVector",
        "dimensions": 1536,
        "similarity": "cosine"
      }]
    }
  }
}
```

Index must be created manually in the Atlas UI or via Atlas CLI before the RAG pipeline is functional.

---

## Consequences

- **Positive:** Single managed service, single billing account, single connection string.
- **Positive:** Free tier covers the demo without time limits.
- **Positive:** Filter by `tenantSlug` in the same aggregation as the vector search.
- **Negative:** Atlas Vector Search requires an M10+ cluster (paid) for production SLA guarantees — M0 is suitable for demos only.
- **Negative:** Slightly higher query latency than a dedicated vector database at large scale.
