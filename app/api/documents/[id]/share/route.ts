import { prisma } from "@/lib/prisma";
import { writeAuditLog } from "@/lib/audit";
import { jsonNoStore, requireDocumentAccess } from "@/lib/http";
import { normalizeEmail } from "@/lib/validation";

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const authz = await requireDocumentAccess(id, { ownerOrAdminOnly: true });
  if (!authz.ok) {
    return authz.response;
  }

  const { user, document } = authz;

  const body = await request.json().catch(() => null);
  const email = normalizeEmail(body?.email);
  const permission = body?.permission;

  if (!email) {
    return jsonNoStore({ error: "Valid recipient email is required" }, 400);
  }

  if (permission !== "VIEW" && permission !== "DOWNLOAD") {
    return jsonNoStore(
      { error: "Permission must be either VIEW or DOWNLOAD" },
      400
    );
  }

  const targetUser = await prisma.user.findUnique({
    where: { email },
    select: { id: true, email: true },
  });

  if (!targetUser) {
    return jsonNoStore({ error: "Recipient user not found" }, 404);
  }

  if (targetUser.id === document.ownerId) {
    return jsonNoStore(
      { error: "Cannot share a document with its owner" },
      400
    );
  }

  const share = await prisma.$transaction(async (tx) => {
    const upserted = await tx.share.upsert({
      where: {
        documentId_userId: {
          documentId: document.id,
          userId: targetUser.id,
        },
      },
      create: {
        documentId: document.id,
        userId: targetUser.id,
        permission,
      },
      update: {
        permission,
      },
      include: {
        user: {
          select: { id: true, email: true },
        },
      },
    });

    await writeAuditLog(tx, {
      actorId: user.id,
      action: "SHARE",
      documentId: document.id,
      metadata: {
        targetUserId: targetUser.id,
        targetEmail: targetUser.email,
        permission,
      },
    });

    return upserted;
  });

  return jsonNoStore({ share }, 201);
}
