# TrustVault

> **Live Deployment:** [https://onrender.com](https://trustvault-znfy.onrender.com/)
>
> **Demo Accounts (Password: `Password123!`):**
> - `alice@trustvault.local` (`USER`)
> - `bob@trustvault.local` (`USER`)
> - `admin@trustvault.local` (`ADMIN`)

A secure private document-sharing web application built with **Next.js (App Router, TypeScript)**, **PostgreSQL**, **Prisma ORM**, and **Tailwind CSS**.

## Security Architecture

- **Server-Side Sessions (`lib/session.ts`)**: Passwords are hashed with `bcryptjs` (cost 12). Authenticated sessions use encrypted `HttpOnly`, `SameSite=Lax` (`Secure` in production) cookies via `iron-session` — no tokens in `localStorage`.
- **UUIDv4 Primary Keys (`prisma/schema.prisma`)**: Every model (`User`, `Document`, `Share`, `AuditLog`) uses `@default(uuid())` to prevent ID enumeration.
- **Private Storage & Server-Side Byte Streaming (`lib/storage.ts`, `lib/http.ts`)**:
  - Supports S3-compatible private buckets (`@aws-sdk/client-s3`) when `S3_BUCKET` is configured (AWS S3, Cloudflare R2, Supabase Storage).
  - Automatically falls back to `./storage/uploads/<uuid>.bin` (strictly outside `public/`) when `S3_BUCKET` is unset.
  - Never generates public or presigned URLs. Every `/view` and `/download` request checks `Document` and `Share` live in PostgreSQL and streams bytes through Next.js API routes with `Cache-Control: no-store, no-cache, must-revalidate, private` and `Pragma: no-cache`.
- **Owner-Only Controls & Instant Revocation**: Only `document.ownerId` or `ADMIN` can share, revoke, delete, or inspect audit logs. Revocation deletes the `Share` row inside a database transaction so subsequent `/view` and `/download` requests fail immediately with `403`.
- **Tamper-Evident Append-Only Audit Trail (`lib/audit.ts`)**: Every `LOGIN`, `UPLOAD`, `SHARE`, `REVOKE`, `VIEW`, `DOWNLOAD`, and `DELETE` event appends a SHA-256 hash-chained `AuditLog` entry inside `prisma.$transaction()` serialized via PostgreSQL advisory lock (`pg_advisory_xact_lock`). `GET /api/documents/[id]/audit` verifies the entire chain via `verifyAuditChain()` and returns `{ logs, chainValid }`.

See [THREATS.md](./THREATS.md) for the Zero-Trust threat matrix and [PROMPTS.md](./PROMPTS.md) for the engineering log.

## Prerequisites

- **Node.js** >= 20
- **PostgreSQL** >= 14

## 3-Step Local Setup

1. **Install dependencies and configure environment:**

   ```bash
   npm install
   cp .env.example .env
   ```

   Update `DATABASE_URL` and `SESSION_SECRET` (at least 32 characters) in `.env`.

2. **Run database migrations and seed demo accounts:**

   ```bash
   npx prisma migrate dev --name init
   npm run db:seed
   ```

3. **Start the application:**

   ```bash
   npm run dev
   ```

   Open [http://localhost:3000](http://localhost:3000) in your browser and sign in with any of the seeded demo accounts listed at the top (`alice@trustvault.local`, `bob@trustvault.local`, or `admin@trustvault.local` with password `Password123!`).

## Running the Security Test Suite

The automated Vitest suite in `tests/security.test.ts` starts the Next.js server and validates all hard security gates (`G1`–`G5`) against PostgreSQL:

```bash
npm test
```

- **G1**: Unshared user receives `403`/`404` on `/view`, `/download`, `/audit`, and static paths.
- **G2**: Revoked user receives `200` before revocation and `403` immediately after revocation.
- **G3**: User with `VIEW` permission receives `200` on `/view` and `403` on `/download`.
- **G4**: Non-owner with `DOWNLOAD` permission receives `403` on `/share`, `/revoke`, `/audit`, and `DELETE /api/documents/[id]`.
- **G5**: Every action records an `AuditLog` entry, `DELETE` preserves chain integrity, and manual tampering causes `verifyAuditChain()` to return `false`.
