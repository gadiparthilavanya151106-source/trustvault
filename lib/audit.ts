import crypto from "crypto";
import type { AuditAction, Prisma, PrismaClient } from "@prisma/client";
import { prisma } from "./prisma";

export type AuditTx = Prisma.TransactionClient;

export interface WriteAuditLogInput {
  actorId: string;
  action: AuditAction;
  documentId?: string | null;
  metadata?: Record<string, unknown>;
}

/**
 * Sorts object keys recursively using PostgreSQL jsonb key ordering
 * (length first, then codepoint order) so JSON.stringify produces identical
 * output before insertion and after reading back from PostgreSQL jsonb.
 */
function canonicalizeJson(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalizeJson);
  }
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => {
        if (a.length !== b.length) return a.length - b.length;
        return a < b ? -1 : a > b ? 1 : 0;
      });
    const out: Record<string, unknown> = {};
    for (const [k, v] of entries) {
      out[k] = canonicalizeJson(v);
    }
    return out;
  }
  return value;
}

export function computeAuditHash(params: {
  prevHash: string;
  actorId: string;
  action: AuditAction;
  documentId: string | null;
  createdAt: Date;
  metadata: unknown;
}): string {
  const timestampISO = params.createdAt.toISOString();
  const normalizedMeta = canonicalizeJson(params.metadata || {});
  const payload =
    params.prevHash +
    params.actorId +
    params.action +
    (params.documentId || "") +
    timestampISO +
    JSON.stringify(normalizedMeta);

  return crypto.createHash("sha256").update(payload).digest("hex");
}

/**
 * Appends a tamper-evident hash-chained AuditLog entry inside an active
 * Prisma transaction. Uses a PostgreSQL transaction-scoped advisory lock so
 * concurrent transactions cannot fork the hash chain.
 */
export async function writeAuditLog(
  tx: AuditTx,
  input: WriteAuditLogInput
) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(948271)`;

  const latest = await tx.auditLog.findFirst({
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: { entryHash: true, createdAt: true },
  });

  const prevHash = latest ? latest.entryHash : "GENESIS";

  let createdAt = new Date();
  if (latest && createdAt.getTime() <= latest.createdAt.getTime()) {
    createdAt = new Date(latest.createdAt.getTime() + 1);
  }

  const normalizedMeta = canonicalizeJson(input.metadata || {}) as Prisma.InputJsonValue;
  const documentId = input.documentId ?? null;

  const entryHash = computeAuditHash({
    prevHash,
    actorId: input.actorId,
    action: input.action,
    documentId,
    createdAt,
    metadata: normalizedMeta,
  });

  return tx.auditLog.create({
    data: {
      actorId: input.actorId,
      action: input.action,
      documentId,
      metadata: normalizedMeta,
      prevHash,
      entryHash,
      createdAt,
    },
  });
}

/**
 * Verifies the integrity of the entire append-only AuditLog hash chain.
 * Returns false if any record's prevHash or entryHash fails verification.
 * Handles historical documentId values cleared to NULL by ON DELETE SET NULL
 * only when a subsequently verified DELETE audit entry attests that documentId.
 */
export async function verifyAuditChain(
  client: PrismaClient | Prisma.TransactionClient = prisma
): Promise<boolean> {
  const logs = await client.auditLog.findMany({
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });

  // Collect candidate deleted document IDs from DELETE events for ON DELETE SET NULL reconciliation
  const deleteCandidates = new Map<string, { deleteLogId: string; deletedAt: Date }>();
  for (const entry of logs) {
    if (
      entry.action === "DELETE" &&
      entry.metadata &&
      typeof entry.metadata === "object" &&
      !Array.isArray(entry.metadata)
    ) {
      const deletedId = (entry.metadata as Record<string, unknown>).deletedDocumentId;
      if (typeof deletedId === "string" && deletedId.length > 0) {
        deleteCandidates.set(deletedId, {
          deleteLogId: entry.id,
          deletedAt: entry.createdAt,
        });
      }
    }
  }

  const pendingDeleteConfirmations = new Set<string>();
  const confirmedDeletes = new Set<string>();

  let expectedPrevHash = "GENESIS";
  for (const entry of logs) {
    if (entry.prevHash !== expectedPrevHash) {
      return false;
    }

    const directHash = computeAuditHash({
      prevHash: entry.prevHash,
      actorId: entry.actorId,
      action: entry.action,
      documentId: entry.documentId,
      createdAt: entry.createdAt,
      metadata: entry.metadata,
    });

    if (entry.entryHash !== directHash) {
      // If ON DELETE SET NULL cleared documentId, allow matching only against a
      // later DELETE event's deletedDocumentId that itself verifies cleanly.
      let matchedDeletedId: string | null = null;
      if (entry.documentId === null) {
        for (const [deletedId, info] of deleteCandidates.entries()) {
          if (entry.createdAt.getTime() < info.deletedAt.getTime()) {
            const candidateHash = computeAuditHash({
              prevHash: entry.prevHash,
              actorId: entry.actorId,
              action: entry.action,
              documentId: deletedId,
              createdAt: entry.createdAt,
              metadata: entry.metadata,
            });
            if (candidateHash === entry.entryHash) {
              matchedDeletedId = deletedId;
              pendingDeleteConfirmations.add(info.deleteLogId);
              break;
            }
          }
        }
      }

      if (!matchedDeletedId) {
        return false;
      }
    } else if (entry.action === "DELETE") {
      confirmedDeletes.add(entry.id);
    }

    expectedPrevHash = entry.entryHash;
  }

  for (const neededDeleteId of pendingDeleteConfirmations) {
    if (!confirmedDeletes.has(neededDeleteId)) {
      return false;
    }
  }

  return true;
}
