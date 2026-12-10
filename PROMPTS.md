# Engineering & Prompting Log (`PROMPTS.md`)

This log documents how AI assistance was directed while building **TrustVault**, where initial implementations fell short under real PostgreSQL and security constraints, and the exact engineering fixes applied.

---

## 1. Initial Architecture Prompting & Strict Gate Specification

- **Prompt Goal**: Scaffold a Next.js (App Router, TypeScript) + PostgreSQL + Prisma application enforcing five hard security gates (`G1`–`G5`): server-side `iron-session` authentication, private byte-streamed storage, instant share revocation, owner-only controls, and a tamper-evident SHA-256 hash-chained audit trail.
- **Adjustment**: Rather than trusting session cookies alone or putting file helpers in client components, all authorization and storage calls were consolidated into server-only modules (`lib/session.ts`, `lib/http.ts`, `lib/storage.ts`, `lib/audit.ts`) so every API route shares one verified `requireDocumentAccess()` and `streamAuthorizedDocument()` path.

---

## 2. Hash-Chain Concurrency Race Condition (`lib/audit.ts`)

- **Initial Shortfall**: A naive `writeAuditLog(tx, ...)` pattern performs `tx.auditLog.findFirst(...)` to read the latest `entryHash` and then `tx.auditLog.create(...)`. Under concurrent requests (e.g., two parallel `VIEW` or `LOGIN` calls), two transactions can read the same `entryHash` before either commits, producing two rows with identical `prevHash` and forking the chain—causing `verifyAuditChain()` to return `false`. Additionally, two events occurring within the same millisecond would produce ambiguous ordering on `createdAt`.
- **Fix Applied**:
  - Acquired a PostgreSQL transaction-scoped advisory lock inside `writeAuditLog()` via `await tx.$executeRaw\`SELECT pg_advisory_xact_lock(948271)\`` so concurrent transactions serialize on audit-chain tail updates and automatically release on commit/rollback.
  - Enforced strictly monotonic `createdAt` timestamps (`if (latest && createdAt.getTime() <= latest.createdAt.getTime()) createdAt = new Date(latest.createdAt.getTime() + 1)`) and deterministic `orderBy: [{ createdAt: "asc" }, { id: "asc" }]` in `verifyAuditChain()`.
  - Added `canonicalizeJson()` sorting object keys using PostgreSQL `jsonb` ordering (`length` first, then codepoint order) so `JSON.stringify(metadata)` yields identical strings before insert and after `jsonb` round-trip.

---

## 3. `ON DELETE SET NULL` Breaking Hash Verification (`lib/audit.ts` & `app/api/documents/[id]/route.ts`)

- **Initial Shortfall**: The Prisma schema specifies `AuditLog.documentId` as nullable with `onDelete: SetNull`, while `entryHash` hashes `(documentId || "")`. When an owner calls `DELETE /api/documents/[id]`, deleting the `Document` row triggers PostgreSQL `ON DELETE SET NULL`, rewriting historical `UPLOAD`, `SHARE`, `VIEW`, `DOWNLOAD`, and `REVOKE` rows for that document from `documentId = <uuid>` to `documentId = NULL`. Recomputing `SHA256(... + (entry.documentId || "") + ...)` during `verifyAuditChain()` then failed on those historical rows even though no tampering occurred.
- **Fix Applied**:
  - In `app/api/documents/[id]/route.ts`, `tx.document.delete({ where: { id: document.id } })` executes first inside the transaction, followed by `writeAuditLog(tx, { actorId: user.id, action: "DELETE", documentId: null, metadata: { deletedDocumentId: document.id, title: document.title } })` so the `DELETE` entry's own hash matches `documentId: null` in PostgreSQL.
  - In `verifyAuditChain()` (`lib/audit.ts`), if an entry with `documentId === null` fails direct hash matching, the verifier checks whether a chronologically later `DELETE` entry carries a matching `metadata.deletedDocumentId` **and** that `DELETE` entry itself passes full `prevHash` + `entryHash` verification (`confirmedDeletes`). Any unauthorized mutation of `AuditLog` rows (or clearing `documentId` without a verified `DELETE` entry) still causes `verifyAuditChain()` to return `false`.

---

## 4. Preventing Static Storage & Browser Caching Leaks (`lib/storage.ts` & `lib/http.ts`)

- **Initial Shortfall**: S3 presigned URLs remain valid until expiry even after a share is revoked in PostgreSQL, and storing files under `public/` exposes them to unauthenticated static HTTP requests. Similarly, browsers and intermediate caches can serve stale previews after revocation without explicit cache-control directives.
- **Fix Applied**:
  - Built `lib/storage.ts` to store objects either in `./storage/uploads/<uuid>.bin` (outside `public/`) or in a private S3-compatible bucket via `@aws-sdk/client-s3` without public ACLs or `getSignedUrl`.
  - Routed all reads through `streamAuthorizedDocument()` in `lib/http.ts`, enforcing live PostgreSQL `Document`/`Share` checks on every request and attaching `Cache-Control: no-store, no-cache, must-revalidate, private` and `Pragma: no-cache` headers alongside `Content-Disposition: inline` (`/view`) or `attachment` (`/download`).
  - Added automated HTTP probes to `GET /storage/uploads/<storageKey>` and `GET /uploads/<storageKey>` in `tests/security.test.ts` to prove `404` responses.

---

## 5. Windows Environment / Rollup Native Addon Issue (`package.json`)

- **Issue Encountered**: When running `npm test` (`vitest run`) on Windows, Windows Application Control blocked loading the unsigned native binary `node_modules/@rollup/rollup-win32-x64-msvc/rollup.win32-x64-msvc.node` (`ERR_DLOPEN_FAILED`).
- **Fix Applied**: Added `"overrides": { "rollup": "npm:@rollup/wasm-node@^4.70.2" }` in `package.json` so Vite/Vitest uses Rollup's WebAssembly package instead of the native `.node` addon, allowing `npm test` to run cleanly and deterministically.

---

## 6. Render Production Deployment `devDependencies` Omission

- **Issue Encountered**: Deploying to Render with `NODE_ENV=production` set in the environment caused `npm install` to omit `devDependencies` (`tailwindcss`, `typescript`, `tsx`), causing `next build` and seed/CLI steps to fail during build.
- **Fix Applied**: Updated the Render build command to explicitly include dev dependencies during build and migration:
  ```bash
  npm install --include=dev && npx prisma generate && npx prisma migrate deploy && npm run build
  ```
