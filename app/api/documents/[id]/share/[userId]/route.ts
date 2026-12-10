import { prisma } from "@/lib/prisma";
import { writeAuditLog } from "@/lib/audit";
import { jsonNoStore, requireDocumentAccess } from "@/lib/http";
import { isValidUuid } from "@/lib/validation";

export async function DELETE(
  _request: Request,
  context: { params: Promise<{ id: string; userId: string }> }
) {
  const { id, userId } = await context.params;
  const authz = await requireDocumentAccess(id, { ownerOrAdminOnly: true });
  if (!authz.ok) {
    return authz.response;
  }

  if (!isValidUuid(userId)) {
    return jsonNoStore({ error: "Share not found" }, 404);
  }

  const { user, document } = authz;

  const revoked = await prisma.$transaction(async (tx) => {
    const existing = await tx.share.findUnique({
      where: {
        documentId_userId: {
          documentId: document.id,
          userId,
        },
      },
      include: {
        user: {
          select: { email: true },
        },
      },
    });

    if (!existing) {
      return null;
    }

    await tx.share.delete({
      where: { id: existing.id },
    });

    await writeAuditLog(tx, {
      actorId: user.id,
      action: "REVOKE",
      documentId: document.id,
      metadata: {
        revokedUserId: userId,
        revokedEmail: existing.user.email,
      },
    });

    return existing;
  });

  if (!revoked) {
    return jsonNoStore({ error: "Share not found" }, 404);
  }

  return jsonNoStore({ revoked: true, userId }, 200);
}
