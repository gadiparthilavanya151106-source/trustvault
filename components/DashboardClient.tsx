"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import type { SessionUser } from "@/lib/session";

interface ShareItem {
  id: string;
  userId: string;
  permission: "VIEW" | "DOWNLOAD";
  createdAt: string;
  user: {
    id: string;
    email: string;
  };
}

interface OwnedDocument {
  id: string;
  title: string;
  mimeType: string;
  sizeBytes: number;
  storageKey: string;
  ownerId: string;
  createdAt: string;
  shares: ShareItem[];
}

interface SharedDocument {
  id: string;
  title: string;
  mimeType: string;
  sizeBytes: number;
  storageKey: string;
  ownerId: string;
  ownerEmail: string;
  createdAt: string;
  permission: "VIEW" | "DOWNLOAD";
}

interface AuditEntry {
  id: string;
  actorId: string;
  action: string;
  documentId: string | null;
  metadata: Record<string, unknown>;
  prevHash: string;
  entryHash: string;
  createdAt: string;
  actor: {
    id: string;
    email: string;
    role: string;
  };
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export default function DashboardClient({ user }: { user: SessionUser }) {
  const router = useRouter();
  const [owned, setOwned] = useState<OwnedDocument[]>([]);
  const [sharedWithMe, setSharedWithMe] = useState<SharedDocument[]>([]);
  const [loadingDocs, setLoadingDocs] = useState(true);
  const [banner, setBanner] = useState<{
    type: "error" | "success";
    text: string;
  } | null>(null);

  // Upload state
  const [uploadTitle, setUploadTitle] = useState("");
  const [uploadFile, setUploadFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);

  // Preview modal state
  const [previewDoc, setPreviewDoc] = useState<{
    id: string;
    title: string;
    mimeType: string;
  } | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [previewText, setPreviewText] = useState<string | null>(null);

  // Share modal state
  const [shareDoc, setShareDoc] = useState<OwnedDocument | null>(null);
  const [shareEmail, setShareEmail] = useState("");
  const [sharePermission, setSharePermission] = useState<"VIEW" | "DOWNLOAD">(
    "VIEW"
  );
  const [sharing, setSharing] = useState(false);

  // Audit modal state
  const [auditDoc, setAuditDoc] = useState<OwnedDocument | null>(null);
  const [auditLogs, setAuditLogs] = useState<AuditEntry[]>([]);
  const [chainValid, setChainValid] = useState<boolean>(true);
  const [auditLoading, setAuditLoading] = useState(false);
  const [auditError, setAuditError] = useState<string | null>(null);

  const loadDocuments = useCallback(async () => {
    setLoadingDocs(true);
    try {
      const res = await fetch("/api/documents", { cache: "no-store" });
      if (res.status === 401) {
        router.push("/login");
        return;
      }
      const data = await res.json();
      if (!res.ok) {
        setBanner({
          type: "error",
          text: data.error || "Failed to load documents",
        });
        return;
      }
      setOwned(data.owned || []);
      setSharedWithMe(data.sharedWithMe || []);
    } catch {
      setBanner({ type: "error", text: "Network error loading documents" });
    } finally {
      setLoadingDocs(false);
    }
  }, [router]);

  useEffect(() => {
    loadDocuments();
  }, [loadDocuments]);

  useEffect(() => {
    return () => {
      if (previewUrl) URL.revokeObjectURL(previewUrl);
    };
  }, [previewUrl]);

  async function handleLogout() {
    await fetch("/api/auth/logout", { method: "POST" });
    router.push("/login");
    router.refresh();
  }

  async function handleUpload(e: React.FormEvent) {
    e.preventDefault();
    if (!uploadFile) return;

    setBanner(null);
    setUploading(true);
    try {
      const formData = new FormData();
      formData.append("file", uploadFile);
      if (uploadTitle.trim()) {
        formData.append("title", uploadTitle.trim());
      }

      const res = await fetch("/api/documents", {
        method: "POST",
        body: formData,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setBanner({ type: "error", text: data.error || "Upload failed" });
        return;
      }

      setUploadTitle("");
      setUploadFile(null);
      const fileInput = document.getElementById(
        "vault-file-input"
      ) as HTMLInputElement | null;
      if (fileInput) fileInput.value = "";

      setBanner({
        type: "success",
        text: `Uploaded "${data.document?.title || "document"}" privately.`,
      });
      await loadDocuments();
    } catch {
      setBanner({ type: "error", text: "Network error during upload" });
    } finally {
      setUploading(false);
    }
  }

  async function openPreview(doc: {
    id: string;
    title: string;
    mimeType: string;
  }) {
    if (previewUrl) {
      URL.revokeObjectURL(previewUrl);
      setPreviewUrl(null);
    }
    setPreviewText(null);
    setPreviewError(null);
    setPreviewDoc(doc);
    setPreviewLoading(true);

    try {
      const res = await fetch(`/api/documents/${doc.id}/view`, {
        cache: "no-store",
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        setPreviewError(err.error || `Access denied (${res.status})`);
        return;
      }

      const blob = await res.blob();
      if (doc.mimeType === "text/plain") {
        const text = await blob.text();
        setPreviewText(text);
      } else if (
        doc.mimeType === "application/pdf" ||
        doc.mimeType.startsWith("image/")
      ) {
        const url = URL.createObjectURL(blob);
        setPreviewUrl(url);
      }
    } catch {
      setPreviewError("Failed to stream preview from server.");
    } finally {
      setPreviewLoading(false);
    }
  }

  function closePreview() {
    if (previewUrl) {
      URL.revokeObjectURL(previewUrl);
    }
    setPreviewUrl(null);
    setPreviewText(null);
    setPreviewError(null);
    setPreviewDoc(null);
  }

  async function handleShareSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!shareDoc) return;

    setSharing(true);
    setBanner(null);
    try {
      const res = await fetch(`/api/documents/${shareDoc.id}/share`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: shareEmail,
          permission: sharePermission,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setBanner({ type: "error", text: data.error || "Failed to share" });
        return;
      }

      setBanner({
        type: "success",
        text: `Shared "${shareDoc.title}" with ${shareEmail} (${sharePermission}).`,
      });
      setShareDoc(null);
      setShareEmail("");
      setSharePermission("VIEW");
      await loadDocuments();
    } catch {
      setBanner({ type: "error", text: "Network error sharing document" });
    } finally {
      setSharing(false);
    }
  }

  async function handleRevoke(documentId: string, userId: string, email: string) {
    setBanner(null);
    try {
      const res = await fetch(
        `/api/documents/${documentId}/share/${userId}`,
        { method: "DELETE" }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setBanner({
          type: "error",
          text: data.error || "Failed to revoke access",
        });
        return;
      }
      setBanner({
        type: "success",
        text: `Immediately revoked access for ${email}.`,
      });
      await loadDocuments();
    } catch {
      setBanner({ type: "error", text: "Network error revoking share" });
    }
  }

  async function handleDelete(doc: OwnedDocument) {
    if (!window.confirm(`Permanently delete "${doc.title}"?`)) return;
    setBanner(null);
    try {
      const res = await fetch(`/api/documents/${doc.id}`, {
        method: "DELETE",
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setBanner({ type: "error", text: data.error || "Delete failed" });
        return;
      }
      setBanner({ type: "success", text: `Deleted "${doc.title}".` });
      await loadDocuments();
    } catch {
      setBanner({ type: "error", text: "Network error deleting document" });
    }
  }

  async function openAudit(doc: OwnedDocument) {
    setAuditDoc(doc);
    setAuditLogs([]);
    setAuditError(null);
    setAuditLoading(true);
    try {
      const res = await fetch(`/api/documents/${doc.id}/audit`, {
        cache: "no-store",
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setAuditError(data.error || "Failed to load audit trail");
        return;
      }
      setAuditLogs(data.logs || []);
      setChainValid(Boolean(data.chainValid));
    } catch {
      setAuditError("Network error loading audit trail");
    } finally {
      setAuditLoading(false);
    }
  }

  return (
    <div className="min-h-screen bg-slate-50">
      <header className="bg-white border-b border-slate-200 sticky top-0 z-10">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <span className="inline-flex items-center px-2.5 py-1 rounded-md bg-slate-900 text-white text-xs font-bold tracking-wider">
              TRUSTVAULT
            </span>
            <span className="text-sm text-slate-500 hidden sm:inline">
              Private Document Sharing
            </span>
          </div>

          <div className="flex items-center gap-3">
            <span className="text-sm text-slate-700 font-medium">
              {user.email}
            </span>
            <span className="inline-flex items-center px-2 py-0.5 rounded text-xs font-semibold bg-slate-100 text-slate-700">
              {user.role}
            </span>
            <button
              onClick={handleLogout}
              className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 transition-colors"
            >
              Sign out
            </button>
          </div>
        </div>
      </header>

      <main className="max-w-6xl mx-auto px-4 sm:px-6 py-8 space-y-8">
        {banner && (
          <div
            role="status"
            className={`rounded-xl border px-4 py-3 text-sm flex items-center justify-between ${
              banner.type === "error"
                ? "bg-red-50 border-red-200 text-red-700"
                : "bg-emerald-50 border-emerald-200 text-emerald-700"
            }`}
          >
            <span>{banner.text}</span>
            <button
              onClick={() => setBanner(null)}
              className="text-xs font-semibold opacity-70 hover:opacity-100"
            >
              Dismiss
            </button>
          </div>
        )}

        {/* Upload Document Card */}
        <section className="bg-white rounded-2xl border border-slate-200 shadow-sm p-6">
          <h2 className="text-lg font-semibold text-slate-900">
            Upload Document
          </h2>
          <p className="text-sm text-slate-500 mt-0.5 mb-4">
            Files are stored privately outside public paths and streamed only
            after live authorization. Supported: PDF, PNG, JPG, TXT, DOCX.
          </p>

          <form
            onSubmit={handleUpload}
            className="grid grid-cols-1 md:grid-cols-12 gap-4 items-end"
          >
            <div className="md:col-span-4">
              <label
                htmlFor="doc-title"
                className="block text-xs font-medium text-slate-700 mb-1"
              >
                Document Title (optional)
              </label>
              <input
                id="doc-title"
                type="text"
                value={uploadTitle}
                onChange={(e) => setUploadTitle(e.target.value)}
                placeholder="Defaults to file name"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-slate-900"
              />
            </div>

            <div className="md:col-span-5">
              <label
                htmlFor="vault-file-input"
                className="block text-xs font-medium text-slate-700 mb-1"
              >
                Select File
              </label>
              <input
                id="vault-file-input"
                type="file"
                required
                accept=".pdf,.png,.jpg,.jpeg,.txt,.docx"
                onChange={(e) => setUploadFile(e.target.files?.[0] ?? null)}
                className="w-full text-sm text-slate-700 file:mr-3 file:py-2 file:px-3 file:rounded-lg file:border-0 file:text-xs file:font-semibold file:bg-slate-100 file:text-slate-800 hover:file:bg-slate-200"
              />
            </div>

            <div className="md:col-span-3">
              <button
                type="submit"
                disabled={uploading || !uploadFile}
                className="w-full rounded-lg bg-slate-900 hover:bg-slate-800 disabled:opacity-50 text-white font-medium py-2.5 px-4 text-sm transition-colors"
              >
                {uploading ? "Uploading..." : "Upload Privately"}
              </button>
            </div>
          </form>
        </section>

        {/* My Documents */}
        <section className="bg-white rounded-2xl border border-slate-200 shadow-sm p-6">
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-lg font-semibold text-slate-900">
              My Documents
            </h2>
            <span className="text-xs font-medium text-slate-500">
              {owned.length} {owned.length === 1 ? "document" : "documents"}
            </span>
          </div>

          {loadingDocs ? (
            <p className="text-sm text-slate-500 py-4">Loading documents...</p>
          ) : owned.length === 0 ? (
            <p className="text-sm text-slate-500 py-4">
              You have not uploaded any documents yet.
            </p>
          ) : (
            <div className="space-y-4">
              {owned.map((doc) => (
                <div
                  key={doc.id}
                  className="rounded-xl border border-slate-200 p-4 hover:border-slate-300 transition-colors"
                >
                  <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
                    <div>
                      <h3 className="font-semibold text-slate-900">
                        {doc.title}
                      </h3>
                      <p className="text-xs text-slate-500 mt-1">
                        {doc.mimeType} &middot; {formatBytes(doc.sizeBytes)}{" "}
                        &middot; Uploaded{" "}
                        {new Date(doc.createdAt).toLocaleString()}
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        onClick={() => openPreview(doc)}
                        className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100"
                      >
                        View
                      </button>
                      <a
                        href={`/api/documents/${doc.id}/download`}
                        className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100"
                      >
                        Download
                      </a>
                      <button
                        onClick={() => {
                          setShareDoc(doc);
                          setShareEmail("");
                          setSharePermission("VIEW");
                        }}
                        className="rounded-lg bg-slate-900 text-white px-3 py-1.5 text-xs font-medium hover:bg-slate-800"
                      >
                        Share
                      </button>
                      <button
                        onClick={() => openAudit(doc)}
                        className="rounded-lg border border-indigo-200 bg-indigo-50 text-indigo-700 px-3 py-1.5 text-xs font-medium hover:bg-indigo-100"
                      >
                        Audit Trail
                      </button>
                      <button
                        onClick={() => handleDelete(doc)}
                        className="rounded-lg border border-red-200 bg-red-50 text-red-700 px-3 py-1.5 text-xs font-medium hover:bg-red-100"
                      >
                        Delete
                      </button>
                    </div>
                  </div>

                  {/* Active Shares List */}
                  <div className="mt-4 pt-3 border-t border-slate-100">
                    <p className="text-xs font-semibold uppercase tracking-wider text-slate-400 mb-2">
                      Active Shares ({doc.shares.length})
                    </p>
                    {doc.shares.length === 0 ? (
                      <p className="text-xs text-slate-400">
                        Private — not shared with anyone.
                      </p>
                    ) : (
                      <div className="flex flex-wrap gap-2">
                        {doc.shares.map((share) => (
                          <div
                            key={share.id}
                            className="inline-flex items-center gap-2 rounded-lg bg-slate-100 px-3 py-1.5 text-xs"
                          >
                            <span className="font-medium text-slate-800">
                              {share.user.email}
                            </span>
                            <span
                              className={`px-1.5 py-0.5 rounded font-semibold text-[10px] ${
                                share.permission === "DOWNLOAD"
                                  ? "bg-emerald-100 text-emerald-800"
                                  : "bg-amber-100 text-amber-800"
                              }`}
                            >
                              {share.permission}
                            </span>
                            <button
                              onClick={() =>
                                handleRevoke(
                                  doc.id,
                                  share.userId,
                                  share.user.email
                                )
                              }
                              className="text-red-600 hover:text-red-800 font-semibold ml-1"
                            >
                              Revoke
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        {/* Shared With Me */}
        <section className="bg-white rounded-2xl border border-slate-200 shadow-sm p-6">
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-lg font-semibold text-slate-900">
              Shared With Me
            </h2>
            <span className="text-xs font-medium text-slate-500">
              {sharedWithMe.length}{" "}
              {sharedWithMe.length === 1 ? "document" : "documents"}
            </span>
          </div>

          {loadingDocs ? (
            <p className="text-sm text-slate-500 py-4">Loading shares...</p>
          ) : sharedWithMe.length === 0 ? (
            <p className="text-sm text-slate-500 py-4">
              No documents have been shared with you.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead>
                  <tr className="border-b border-slate-200 text-xs uppercase text-slate-500">
                    <th className="py-2.5 pr-4">Document</th>
                    <th className="py-2.5 pr-4">Owner</th>
                    <th className="py-2.5 pr-4">Size</th>
                    <th className="py-2.5 pr-4">Permission</th>
                    <th className="py-2.5 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {sharedWithMe.map((doc) => (
                    <tr key={doc.id}>
                      <td className="py-3 pr-4 font-medium text-slate-900">
                        {doc.title}
                      </td>
                      <td className="py-3 pr-4 text-slate-600">
                        {doc.ownerEmail}
                      </td>
                      <td className="py-3 pr-4 text-slate-500">
                        {formatBytes(doc.sizeBytes)}
                      </td>
                      <td className="py-3 pr-4">
                        <span
                          className={`inline-flex items-center px-2 py-0.5 rounded text-xs font-semibold ${
                            doc.permission === "DOWNLOAD"
                              ? "bg-emerald-100 text-emerald-800"
                              : "bg-amber-100 text-amber-800"
                          }`}
                        >
                          {doc.permission}
                        </span>
                      </td>
                      <td className="py-3 text-right space-x-2">
                        <button
                          onClick={() => openPreview(doc)}
                          className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100"
                        >
                          View
                        </button>
                        {doc.permission === "DOWNLOAD" && (
                          <a
                            href={`/api/documents/${doc.id}/download`}
                            className="inline-block rounded-lg bg-slate-900 text-white px-3 py-1.5 text-xs font-medium hover:bg-slate-800"
                          >
                            Download
                          </a>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </main>

      {/* Inline Preview Modal */}
      {previewDoc && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl shadow-xl max-w-4xl w-full max-h-[90vh] flex flex-col overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
              <div>
                <h3 className="font-semibold text-slate-900">
                  {previewDoc.title}
                </h3>
                <p className="text-xs text-slate-500">{previewDoc.mimeType}</p>
              </div>
              <button
                onClick={closePreview}
                className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100"
              >
                Close
              </button>
            </div>

            <div className="p-6 flex-1 overflow-auto bg-slate-50 min-h-[400px] flex items-center justify-center">
              {previewLoading ? (
                <p className="text-sm text-slate-500">
                  Streaming authorized preview...
                </p>
              ) : previewError ? (
                <div className="rounded-xl bg-red-50 border border-red-200 p-4 text-sm text-red-700">
                  {previewError}
                </div>
              ) : previewText !== null ? (
                <pre className="w-full h-full bg-white border border-slate-200 rounded-xl p-4 text-xs font-mono text-slate-800 whitespace-pre-wrap overflow-auto">
                  {previewText}
                </pre>
              ) : previewUrl && previewDoc.mimeType === "application/pdf" ? (
                <iframe
                  src={previewUrl}
                  title={previewDoc.title}
                  className="w-full h-[65vh] rounded-xl border border-slate-200 bg-white"
                />
              ) : previewUrl && previewDoc.mimeType.startsWith("image/") ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={previewUrl}
                  alt={previewDoc.title}
                  className="max-h-[65vh] rounded-xl border border-slate-200 object-contain"
                />
              ) : (
                <div className="text-center text-sm text-slate-600 max-w-md">
                  <p className="font-medium text-slate-800 mb-1">
                    Document verified &amp; streamed via /view
                  </p>
                  <p className="text-xs text-slate-500">
                    Browsers cannot render{" "}
                    <code className="bg-slate-200 px-1 rounded">
                      {previewDoc.mimeType}
                    </code>{" "}
                    inline. Use Download if you have DOWNLOAD permission.
                  </p>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Share Modal */}
      {shareDoc && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl shadow-xl max-w-md w-full p-6">
            <h3 className="text-lg font-semibold text-slate-900">
              Share &ldquo;{shareDoc.title}&rdquo;
            </h3>
            <p className="text-xs text-slate-500 mt-1 mb-4">
              Grant a colleague live VIEW or DOWNLOAD access. You can revoke
              this instantly at any time.
            </p>

            <form onSubmit={handleShareSubmit} className="space-y-4">
              <div>
                <label
                  htmlFor="share-email"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  Colleague Email
                </label>
                <input
                  id="share-email"
                  type="email"
                  required
                  value={shareEmail}
                  onChange={(e) => setShareEmail(e.target.value)}
                  placeholder="bob@trustvault.local"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-slate-900"
                />
              </div>

              <div>
                <label
                  htmlFor="share-permission"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  Permission
                </label>
                <select
                  id="share-permission"
                  value={sharePermission}
                  onChange={(e) =>
                    setSharePermission(e.target.value as "VIEW" | "DOWNLOAD")
                  }
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-slate-900"
                >
                  <option value="VIEW">VIEW (Inline Preview Only)</option>
                  <option value="DOWNLOAD">
                    DOWNLOAD (Preview + File Download)
                  </option>
                </select>
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShareDoc(null)}
                  className="rounded-lg border border-slate-300 px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={sharing}
                  className="rounded-lg bg-slate-900 text-white px-4 py-2 text-xs font-medium hover:bg-slate-800 disabled:opacity-50"
                >
                  {sharing ? "Sharing..." : "Grant Access"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Audit Trail Modal */}
      {auditDoc && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl shadow-xl max-w-4xl w-full max-h-[85vh] flex flex-col overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="font-semibold text-slate-900">
                  Audit Trail — {auditDoc.title}
                </h3>
                <p className="text-xs text-slate-500">
                  Tamper-evident SHA-256 hash-chained log
                </p>
              </div>

              <div className="flex items-center gap-3">
                {!auditLoading && !auditError && (
                  <span
                    className={`inline-flex items-center px-3 py-1 rounded-full text-xs font-semibold ${
                      chainValid
                        ? "bg-emerald-100 text-emerald-800"
                        : "bg-red-100 text-red-800"
                    }`}
                  >
                    {chainValid
                      ? "Chain Integrity Verified"
                      : "Chain Integrity Compromised"}
                  </span>
                )}
                <button
                  onClick={() => setAuditDoc(null)}
                  className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100"
                >
                  Close
                </button>
              </div>
            </div>

            <div className="p-6 overflow-auto flex-1">
              {auditLoading ? (
                <p className="text-sm text-slate-500">
                  Verifying audit hash chain...
                </p>
              ) : auditError ? (
                <div className="rounded-xl bg-red-50 border border-red-200 p-4 text-sm text-red-700">
                  {auditError}
                </div>
              ) : auditLogs.length === 0 ? (
                <p className="text-sm text-slate-500">
                  No audit events recorded for this document.
                </p>
              ) : (
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 text-slate-500 uppercase">
                      <th className="py-2 pr-3">Actor</th>
                      <th className="py-2 pr-3">Action</th>
                      <th className="py-2 pr-3">Timestamp</th>
                      <th className="py-2">Entry Hash</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {auditLogs.map((log) => (
                      <tr key={log.id}>
                        <td className="py-2.5 pr-3 font-medium text-slate-800">
                          {log.actor?.email || log.actorId}
                        </td>
                        <td className="py-2.5 pr-3">
                          <span className="inline-flex items-center px-2 py-0.5 rounded bg-slate-100 text-slate-800 font-semibold">
                            {log.action}
                          </span>
                        </td>
                        <td className="py-2.5 pr-3 text-slate-500 whitespace-nowrap">
                          {new Date(log.createdAt).toLocaleString()}
                        </td>
                        <td className="py-2.5 font-mono text-[11px] text-slate-600 break-all">
                          {log.entryHash}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
