import { prisma } from "@/lib/prisma";
import { verifyAuditChain } from "@/lib/audit";
import { jsonNoStore, requireDocumentAccess } from "@/lib/http";

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const authz = await requireDocumentAccess(id, { ownerOrAdminOnly: true });
  if (!authz.ok) {
    return authz.response;
  }

  const { document } = authz;

  const [logs, chainValid] = await Promise.all([
    prisma.auditLog.findMany({
      where: { documentId: document.id },
      include: {
        actor: {
          select: { id: true, email: true, role: true },
        },
      },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    }),
    verifyAuditChain(),
  ]);

  return jsonNoStore({ logs, chainValid }, 200);
}
