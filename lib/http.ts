import { NextResponse } from "next/server";
import type { Document, Share } from "@prisma/client";
import { prisma } from "./prisma";
import { writeAuditLog } from "./audit";
import { getCurrentUser, type SessionUser } from "./session";
import { getObjectBytes, StorageNotFoundError } from "./storage";
import { isValidUuid, sanitizeFilename } from "./validation";

export const NO_CACHE_HEADERS = {
  "Cache-Control": "no-store, no-cache, must-revalidate, private",
  Pragma: "no-cache",
} as const;

export function jsonNoStore(data: unknown, status = 200): NextResponse {
  return NextResponse.json(data, {
    status,
    headers: NO_CACHE_HEADERS,
  });
}

export type AuthDocResult =
  | { ok: true; user: SessionUser; document: Document; share: Share | null }
  | { ok: false; response: NextResponse };

/**
 * Authenticates the current user and queries Document + Share live from PostgreSQL.
 * Never caches permissions.
 */
export async function requireDocumentAccess(
  documentId: string,
  options: { ownerOrAdminOnly?: boolean; requireDownload?: boolean } = {}
): Promise<AuthDocResult> {
  const user = await getCurrentUser();
  if (!user) {
    return {
      ok: false,
      response: jsonNoStore({ error: "Unauthorized" }, 401),
    };
  }

  if (!isValidUuid(documentId)) {
    return {
      ok: false,
      response: jsonNoStore({ error: "Document not found" }, 404),
    };
  }

  const document = await prisma.document.findUnique({
    where: { id: documentId },
  });

  if (!document) {
    return {
      ok: false,
      response: jsonNoStore({ error: "Document not found" }, 404),
    };
  }

  const isOwnerOrAdmin =
    document.ownerId === user.id || user.role === "ADMIN";

  if (options.ownerOrAdminOnly) {
    if (!isOwnerOrAdmin) {
      return {
        ok: false,
        response: jsonNoStore({ error: "Forbidden" }, 403),
      };
    }
    return { ok: true, user, document, share: null };
  }

  if (isOwnerOrAdmin) {
    return { ok: true, user, document, share: null };
  }

  const share = await prisma.share.findUnique({
    where: {
      documentId_userId: {
        documentId: document.id,
        userId: user.id,
      },
    },
  });

  if (!share) {
    return {
      ok: false,
      response: jsonNoStore({ error: "Forbidden" }, 403),
    };
  }

  if (options.requireDownload && share.permission !== "DOWNLOAD") {
    return {
      ok: false,
      response: jsonNoStore(
        { error: "Forbidden: DOWNLOAD permission required" },
        403
      ),
    };
  }

  return { ok: true, user, document, share };
}

/**
 * Streams private document bytes through Next.js API route after live authorization
 * and writes the corresponding VIEW or DOWNLOAD audit record.
 */
export async function streamAuthorizedDocument(
  documentId: string,
  mode: "view" | "download"
): Promise<NextResponse> {
  const isDownload = mode === "download";
  const authz = await requireDocumentAccess(documentId, {
    requireDownload: isDownload,
  });
  if (!authz.ok) {
    return authz.response;
  }

  const { user, document } = authz;

  let bytes: Buffer;
  try {
    bytes = await getObjectBytes(document.storageKey);
  } catch (error) {
    if (error instanceof StorageNotFoundError) {
      return jsonNoStore({ error: "Document file not found in storage" }, 404);
    }
    throw error;
  }

  await prisma.$transaction(async (tx) => {
    await writeAuditLog(tx, {
      actorId: user.id,
      action: isDownload ? "DOWNLOAD" : "VIEW",
      documentId: document.id,
      metadata: {
        title: document.title,
        mimeType: document.mimeType,
      },
    });
  });

  const disposition = isDownload ? "attachment" : "inline";
  const filename = sanitizeFilename(document.title);

  return new NextResponse(new Uint8Array(bytes), {
    status: 200,
    headers: {
      ...NO_CACHE_HEADERS,
      "Content-Type": document.mimeType,
      "Content-Length": String(bytes.length),
      "Content-Disposition": `${disposition}; filename="${filename}"`,
      "X-Content-Type-Options": "nosniff",
    },
  });
}
