import path from "path";

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export const EXTENSION_TO_MIME: Record<string, string> = {
  ".pdf": "application/pdf",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".txt": "text/plain",
  ".docx":
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
};

export const ALLOWED_MIME_TYPES = new Set<string>(
  Object.values(EXTENSION_TO_MIME)
);

export const MAX_UPLOAD_BYTES = 25 * 1024 * 1024; // 25 MB

export function isValidUuid(value: string): boolean {
  return UUID_REGEX.test(value);
}

export function normalizeEmail(email: unknown): string | null {
  if (typeof email !== "string") return null;
  const trimmed = email.trim().toLowerCase();
  if (!trimmed || !EMAIL_REGEX.test(trimmed)) return null;
  return trimmed;
}

export function sanitizeFilename(name: string): string {
  const base = name.replace(/[\r\n"\\/]+/g, "_").trim();
  return base || "document";
}

export function resolveAllowedMimeType(
  declaredType: string,
  filename: string
): string | null {
  const normalizedType = declaredType.split(";")[0].trim().toLowerCase();
  if (ALLOWED_MIME_TYPES.has(normalizedType)) {
    return normalizedType;
  }
  if (!normalizedType || normalizedType === "application/octet-stream") {
    const ext = path.extname(filename).toLowerCase();
    return EXTENSION_TO_MIME[ext] ?? null;
  }
  return null;
}
