# ADR-003 — Multi-Tenant Configuration Strategy

**Date:** 2026-05-30
**Status:** Accepted

---

## Context

The engine must support multiple tenants, each with distinct behaviour (persona, LLM settings, RAG settings, UI theme, optional tools). The configuration loading strategy must be:
- **Safe** — invalid configs must be rejected before they reach the engine
- **Flexible** — both file-based (for development) and database-backed (for production) configs
- **Auditable** — config schema must be explicit and versioned

Three strategies were considered:
1. **Database only** — all configs stored in MongoDB, managed via admin API
2. **Filesystem only** — `configs/<slug>/config.json` files, deployed with the application
3. **Filesystem + Database mirror** — filesystem as source of truth for development, database for runtime with admin API support

---

## Decision

Use a **filesystem + database mirror** strategy with Zod schema validation on both paths.

---

## Rationale

**Development ergonomics**
During development, adding a new tenant is as simple as creating a directory and a `config.json`. No API calls, no database seeding scripts required. This accelerates iteration and makes the demo setup straightforward.

**Production flexibility**
In production, the admin API writes configs to MongoDB. The loader checks the database first, so runtime changes (e.g., updating a persona prompt) take effect immediately without a file deployment.

**Config validation at load time**
Both paths pass through the same Zod schema validation. An invalid config is rejected before any request is processed — it never silently serves a broken tenant. The Zod schema is the single source of truth for the `TenantConfig` type.

**Tenant isolation**
Each tenant has its own directory (`configs/<slug>/`), its own document namespace in MongoDB (`documents` filtered by `tenantSlug`), and its own conversation history. There is no shared mutable state between tenants.

---

## Config Loading Order

```
1. Query MongoDB tenants collection for { slug }
2. If found → validate with Zod → return frozen config
3. If not found → read configs/<slug>/config.json from disk
4. Validate with Zod → return frozen config
5. If neither exists → return Result.err(AppError TENANT_NOT_FOUND)
```

---

## Security Considerations

- Tenant slug is validated against `/^[a-z0-9-]{3,50}$/` before any file path is constructed.
- The resolved file path is checked to ensure it starts with the `CONFIGS_DIR` prefix, preventing path traversal attacks.
- The config object is frozen with `Object.freeze()` after loading — no route handler or service can mutate it.

---

## Consequences

- **Positive:** Zero-friction local development — create a directory, add `config.json`, done.
- **Positive:** Production supports dynamic config updates via admin API without redeployment.
- **Positive:** Invalid configs fail loudly at load time, not silently at runtime.
- **Negative:** Two sources of truth require a sync strategy — if a filesystem config and a DB config both exist for the same slug, the DB wins (by load order). This must be documented clearly for operators.
