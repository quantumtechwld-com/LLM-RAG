# ADR-003 — Multi-Tenant Configuration Strategy

**Date:** 2026-05-30
**Status:** Accepted — filesystem configuration is the current implementation (verified 2026-12-14)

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

Use **filesystem-only tenant configuration** with Zod schema validation. MongoDB remains the source
for tenant-scoped operational data such as the operational catalog; it is not a second source for
`TenantConfig`.

---

## Rationale

**Development ergonomics**
During development, adding a new tenant is as simple as creating a directory and a `config.json`. No API calls, no database seeding scripts required. This accelerates iteration and makes the demo setup straightforward.

**Production consistency**
The same `configs/<slug>/config.json` source is used in development and production. This avoids
different configuration semantics between environments and keeps tenant configuration changes
explicitly managed as filesystem changes.

**Config validation at load time**
The filesystem config passes through Zod validation. An invalid config is rejected before any
request is processed — it never silently serves a broken tenant. The Zod schema is the single
source of truth for the `TenantConfig` type.

**Tenant isolation**
Each tenant has its own directory (`configs/<slug>/`), its own document namespace in MongoDB
(`documents` filtered by `tenantSlug`), and its own conversation history. Operational catalog
records are separately isolated by `tenantSlug`.

---

## Config Loading Order

```
1. Validate the requested slug against the tenant slug pattern.
2. Read `configs/<slug>/config.json` from the configured filesystem directory.
3. Parse JSON and validate it with Zod.
4. Require `config.slug` to match the requested slug; cache and return the validated config.
5. If the file is absent or invalid, return a tenant/config error.
```

---

## Security Considerations

- Tenant slug is validated against `/^[a-z0-9]+(?:-[a-z0-9]+)*$/` before any file path is constructed.
- The requested slug and `config.slug` are checked; matching `rag.namespace` to the tenant slug is still an operational validation gap.

---

## Consequences

- **Positive:** Zero-friction local development — create a directory, add `config.json`, done.
- **Positive:** Development and production use the same configuration source.
- **Positive:** Invalid configs fail loudly at load time, not silently at runtime.
- **Negative:** Configuration changes require filesystem access and the configured cache must be evicted or the process reloaded before the new config is observed.
- **Implementation note:** The originally considered database mirror/admin-write path was not implemented and is not the current contract. The local `tenant:provision` command creates a filesystem config plus an empty MongoDB operational catalog; it does not provision credentials, RAG content, or catalog entities and is not deployed.
