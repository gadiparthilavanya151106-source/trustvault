import { prisma } from "@/lib/prisma";
import { writeAuditLog } from "@/lib/audit";
import { getCurrentUser } from "@/lib/session";
import { deleteObject, generateStorageKey, putObject } from "@/lib/storage";
import { jsonNoStore } from "@/lib/http";
import {
  MAX_UPLOAD_BYTES,
  resolveAllowedMimeType,
  sanitizeFilename,
} from "@/lib/validation";

export async function GET() {
  const user = await getCurrentUser();
  if (!user) {
    return jsonNoStore({ error: "Unauthorized" }, 401);
  }

  const [owned, sharedRows] = await Promise.all([
    prisma.document.findMany({
      where: { ownerId: user.id },
      include: {
        shares: {
          include: {
            user: {
              select: { id: true, email: true },
            },
          },
          orderBy: { createdAt: "desc" },
        },
      },
      orderBy: { createdAt: "desc" },
    }),
    prisma.share.findMany({
      where: { userId: user.id },
      include: {
        document: {
          include: {
            owner: {
              select: { id: true, email: true },
            },
          },
        },
      },
      orderBy: { createdAt: "desc" },
    }),
  ]);

  const sharedWithMe = sharedRows.map((share) => ({
    id: share.document.id,
    title: share.document.title,
    mimeType: share.document.mimeType,
    sizeBytes: share.document.sizeBytes,
    storageKey: share.document.storageKey,
    ownerId: share.document.ownerId,
    ownerEmail: share.document.owner.email,
    createdAt: share.document.createdAt,
    permission: share.permission,
  }));

  return jsonNoStore({ owned, sharedWithMe }, 200);
}

export async function POST(request: Request) {
  const user = await getCurrentUser();
  if (!user) {
    return jsonNoStore({ error: "Unauthorized" }, 401);
  }

  let formData: FormData;
  try {
    formData = await request.formData();
  } catch {
    return jsonNoStore({ error: "Invalid multipart form data" }, 400);
  }

  const file = formData.get("file");
  if (!(file instanceof File)) {
    return jsonNoStore({ error: "File is required" }, 400);
  }

  if (file.size === 0) {
    return jsonNoStore({ error: "Empty files cannot be uploaded" }, 400);
  }

  if (file.size > MAX_UPLOAD_BYTES) {
    return jsonNoStore(
      { error: "File exceeds maximum allowed size of 25 MB" },
      400
    );
  }

  const resolvedMime = resolveAllowedMimeType(file.type, file.name);
  if (!resolvedMime) {
    return jsonNoStore(
      {
        error:
          "Unsupported file type. Allowed types: PDF, PNG, JPG, TXT, DOCX.",
      },
      400
    );
  }

  const rawTitle = formData.get("title");
  const title =
    typeof rawTitle === "string" && rawTitle.trim().length > 0
      ? sanitizeFilename(rawTitle)
      : sanitizeFilename(file.name);

  const bytes = Buffer.from(await file.arrayBuffer());
  const storageKey = generateStorageKey();

  await putObject(storageKey, bytes, resolvedMime);

  try {
    const document = await prisma.$transaction(async (tx) => {
      const created = await tx.document.create({
        data: {
          title,
          mimeType: resolvedMime,
          sizeBytes: bytes.length,
          storageKey,
          ownerId: user.id,
        },
      });

      await writeAuditLog(tx, {
        actorId: user.id,
        action: "UPLOAD",
        documentId: created.id,
        metadata: {
          title: created.title,
          mimeType: created.mimeType,
          sizeBytes: created.sizeBytes,
        },
      });

      return created;
    });

    return jsonNoStore({ document }, 201);
  } catch (error) {
    await deleteObject(storageKey).catch(() => {});
    console.error("Upload error:", error);
    return jsonNoStore({ error: "Failed to upload document" }, 500);
  }
}
