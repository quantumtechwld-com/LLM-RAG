# ADR-001 — MERN Stack

**Date:** 2026-05-30
**Status:** Accepted

---

## Context

Demo Engine requires a full-stack web application with:
- A real-time streaming API (SSE) for AI chat responses
- A document storage and vector search layer for RAG
- A dynamic single-page frontend that adapts theme per tenant
- A developer experience that allows a small team to move quickly without context switching between languages

Several stacks were considered: MERN, Python (FastAPI + React), and a serverless approach (Next.js + Vercel AI SDK).

---

## Decision

Use the **MERN stack** (MongoDB, Express, React, Node.js) with TypeScript throughout.

---

## Rationale

**Single language (TypeScript) across the entire stack**
Types defined in `shared/types.ts` are consumed by both the Express server and the React client with no duplication and no schema drift. A Python backend would require maintaining separate type definitions in two languages.

**Express for SSE streaming**
Express handles Server-Sent Events natively with `res.write()` and `res.flush()`. No additional abstraction needed. Next.js App Router streaming was considered but adds framework constraints that complicate tenant-specific routing and auth middleware.

**MongoDB for unified storage**
MongoDB stores tenant configs, conversation history, and document chunks in one system. Atlas Vector Search eliminates a separate vector database dependency (see ADR-002). A PostgreSQL + pgvector approach was also viable but would require additional ORM configuration for a document-oriented data model.

**Ecosystem maturity**
Express and React are widely understood by engineering teams globally, making the codebase approachable to any senior reviewer without requiring knowledge of a niche framework.

---

## Consequences

- **Positive:** One language, shared types, mature ecosystem, straightforward SSE.
- **Positive:** MongoDB Atlas free tier (M0) is sufficient for the demo, with a clear upgrade path.
- **Negative:** Node.js single-threaded model requires careful handling of CPU-intensive embedding operations (offloaded to OpenAI API, so not a practical concern here).
- **Negative:** No built-in request/response schema enforcement at the framework level — mitigated by Zod validation in every route handler.
