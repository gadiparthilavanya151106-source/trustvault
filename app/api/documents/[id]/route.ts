import { prisma } from "@/lib/prisma";
import { writeAuditLog } from "@/lib/audit";
import { jsonNoStore, requireDocumentAccess } from "@/lib/http";
import { deleteObject } from "@/lib/storage";

export async function DELETE(
  _request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const authz = await requireDocumentAccess(id, { ownerOrAdminOnly: true });
  if (!authz.ok) {
    return authz.response;
  }

  const { user, document } = authz;

  await prisma.$transaction(async (tx) => {
    await tx.document.delete({
      where: { id: document.id },
    });

    await writeAuditLog(tx, {
      actorId: user.id,
      action: "DELETE",
      documentId: null,
      metadata: {
        deletedDocumentId: document.id,
        title: document.title,
      },
    });
  });

  await deleteObject(document.storageKey).catch((err) => {
    console.error("Storage delete warning:", err);
  });

  return jsonNoStore({ deleted: true, id: document.id }, 200);
}
