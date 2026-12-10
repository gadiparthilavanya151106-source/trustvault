import { spawn, type ChildProcess } from "child_process";
import fs from "fs/promises";
import net from "net";
import path from "path";
import bcrypt from "bcryptjs";
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { verifyAuditChain } from "@/lib/audit";

const prisma = new PrismaClient();

class CookieClient {
  private cookies = new Map<string, string>();

  constructor(private readonly baseUrl: string) {}

  private updateCookies(res: Response) {
    const getSetCookie = (
      res.headers as Headers & { getSetCookie?: () => string[] }
    ).getSetCookie;
    const rawCookies = getSetCookie ? getSetCookie.call(res.headers) : [];
    for (const raw of rawCookies) {
      const [pair] = raw.split(";");
      const eqIdx = pair.indexOf("=");
      if (eqIdx === -1) continue;
      const name = pair.slice(0, eqIdx).trim();
      const value = pair.slice(eqIdx + 1).trim();
      if (!value) {
        this.cookies.delete(name);
      } else {
        this.cookies.set(name, value);
      }
    }
  }

  private cookieHeader(): string {
    return Array.from(this.cookies.entries())
      .map(([k, v]) => `${k}=${v}`)
      .join("; ");
  }

  async request(urlPath: string, init: RequestInit = {}): Promise<Response> {
    const headers = new Headers(init.headers);
    const cookieStr = this.cookieHeader();
    if (cookieStr) {
      headers.set("cookie", cookieStr);
    }
    const res = await fetch(`${this.baseUrl}${urlPath}`, {
      ...init,
      headers,
      redirect: "manual",
    });
    this.updateCookies(res);
    return res;
  }

  async login(email: string, password: string): Promise<Response> {
    return this.request("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password }),
    });
  }
}

async function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      if (!addr || typeof addr === "string") {
        srv.close();
        reject(new Error("Could not acquire free port"));
        return;
      }
      const port = addr.port;
      srv.close(() => resolve(port));
    });
    srv.on("error", reject);
  });
}

async function waitForServer(baseUrl: string, timeoutMs = 45000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`${baseUrl}/api/auth/me`);
      if (res.status === 401 || res.status === 200) {
        return;
      }
    } catch {
      // Server still starting
    }
    await new Promise((r) => setTimeout(r, 350));
  }
  throw new Error(`Next.js test server failed to start at ${baseUrl}`);
}

describe("TrustVault Hard Security Gates (G1-G5)", () => {
  let serverProc: ChildProcess | null = null;
  let baseUrl = "";

  let aliceId = "";
  let bobId = "";
  let carolId = "";
  let adminId = "";

  const password = "Password123!";

  beforeAll(async () => {
    const port = await getFreePort();
    baseUrl = `http://127.0.0.1:${port}`;
    const nextBin = require.resolve("next/dist/bin/next");

    serverProc = spawn(
      process.execPath,
      [nextBin, "dev", "-p", String(port), "-H", "127.0.0.1"],
      {
        cwd: process.cwd(),
        env: {
          ...process.env,
          NODE_ENV: "test",
          SESSION_SECRET:
            process.env.SESSION_SECRET ||
            "trustvault-test-session-secret-minimum-32-chars",
        },
        stdio: "ignore",
      }
    );

    await waitForServer(baseUrl);
  });

  afterAll(async () => {
    if (serverProc && !serverProc.killed) {
      serverProc.kill("SIGTERM");
    }
    await prisma.$disconnect();
  });

  beforeEach(async () => {
    // Clean database in FK-safe order before each test
    await prisma.auditLog.deleteMany();
    await prisma.share.deleteMany();
    await prisma.document.deleteMany();
    await prisma.user.deleteMany();

    // Clean local private uploads directory if present
    const uploadsDir = path.resolve(process.cwd(), "storage", "uploads");
    await fs.rm(uploadsDir, { recursive: true, force: true }).catch(() => {});

    const passwordHash = await bcrypt.hash(password, 10);

    const [alice, bob, carol, admin] = await Promise.all([
      prisma.user.create({
        data: { email: "alice@trustvault.local", passwordHash, role: "USER" },
      }),
      prisma.user.create({
        data: { email: "bob@trustvault.local", passwordHash, role: "USER" },
      }),
      prisma.user.create({
        data: { email: "carol@trustvault.local", passwordHash, role: "USER" },
      }),
      prisma.user.create({
        data: { email: "admin@trustvault.local", passwordHash, role: "ADMIN" },
      }),
    ]);

    aliceId = alice.id;
    bobId = bob.id;
    carolId = carol.id;
    adminId = admin.id;
  });

  async function uploadTextDocument(
    client: CookieClient,
    filename: string,
    content: string
  ) {
    const form = new FormData();
    form.append("title", filename);
    form.append(
      "file",
      new Blob([content], { type: "text/plain" }),
      filename
    );

    const res = await client.request("/api/documents", {
      method: "POST",
      body: form,
    });
    expect(res.status).toBe(201);
    const json = await res.json();
    return json.document as {
      id: string;
      title: string;
      storageKey: string;
      ownerId: string;
    };
  }

  it("Authentication uses HttpOnly iron-session cookies and records LOGIN audit", async () => {
    const client = new CookieClient(baseUrl);
    const loginRes = await client.login("alice@trustvault.local", password);
    expect(loginRes.status).toBe(200);

    const setCookieHeader = loginRes.headers.get("set-cookie") || "";
    expect(setCookieHeader.toLowerCase()).toContain("httponly");
    expect(setCookieHeader.toLowerCase()).toContain("samesite=lax");

    const meRes = await client.request("/api/auth/me");
    expect(meRes.status).toBe(200);
    const meJson = await meRes.json();
    expect(meJson.user.id).toBe(aliceId);

    const loginLogs = await prisma.auditLog.findMany({
      where: { actorId: aliceId, action: "LOGIN" },
    });
    expect(loginLogs).toHaveLength(1);
    expect(await verifyAuditChain()).toBe(true);
  });

  it("G1: Unshared user gets 403/404 on /view, /download, /audit, and static paths", async () => {
    const aliceClient = new CookieClient(baseUrl);
    const carolClient = new CookieClient(baseUrl);

    expect((await aliceClient.login("alice@trustvault.local", password)).status).toBe(200);
    expect((await carolClient.login("carol@trustvault.local", password)).status).toBe(200);

    const doc = await uploadTextDocument(
      aliceClient,
      "secret-plan.txt",
      "Top secret roadmap"
    );

    // Carol has no share -> 403 on /view, /download, /audit
    const viewRes = await carolClient.request(`/api/documents/${doc.id}/view`);
    expect([403, 404]).toContain(viewRes.status);
    expect(viewRes.status).toBe(403);

    const downloadRes = await carolClient.request(
      `/api/documents/${doc.id}/download`
    );
    expect([403, 404]).toContain(downloadRes.status);
    expect(downloadRes.status).toBe(403);

    const auditRes = await carolClient.request(`/api/documents/${doc.id}/audit`);
    expect([403, 404]).toContain(auditRes.status);
    expect(auditRes.status).toBe(403);

    // Unauthenticated static path probing must return 404 and file must NOT be in public/
    const staticProbe1 = await fetch(
      `${baseUrl}/storage/uploads/${doc.storageKey}`
    );
    expect(staticProbe1.status).toBe(404);

    const staticProbe2 = await fetch(`${baseUrl}/uploads/${doc.storageKey}`);
    expect(staticProbe2.status).toBe(404);

    const publicExists = await fs
      .stat(path.resolve(process.cwd(), "public", "uploads", doc.storageKey))
      .then(() => true)
      .catch(() => false);
    expect(publicExists).toBe(false);
  });

  it("G2: Revoked user gets 200 before revocation and immediately gets 403 on /view and /download after revocation", async () => {
    const aliceClient = new CookieClient(baseUrl);
    const bobClient = new CookieClient(baseUrl);

    await aliceClient.login("alice@trustvault.local", password);
    await bobClient.login("bob@trustvault.local", password);

    const doc = await uploadTextDocument(
      aliceClient,
      "quarterly-report.txt",
      "Confidential Q4 numbers"
    );

    // Share DOWNLOAD permission with Bob
    const shareRes = await aliceClient.request(`/api/documents/${doc.id}/share`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: "bob@trustvault.local",
        permission: "DOWNLOAD",
      }),
    });
    expect(shareRes.status).toBe(201);

    // Before revocation -> Bob gets 200 on both /view and /download
    const viewBefore = await bobClient.request(`/api/documents/${doc.id}/view`);
    expect(viewBefore.status).toBe(200);
    expect(await viewBefore.text()).toBe("Confidential Q4 numbers");
    expect(viewBefore.headers.get("cache-control")).toContain("no-store");
    expect(viewBefore.headers.get("pragma")).toBe("no-cache");
    expect(viewBefore.headers.get("content-disposition")).toContain("inline");

    const downloadBefore = await bobClient.request(
      `/api/documents/${doc.id}/download`
    );
    expect(downloadBefore.status).toBe(200);
    expect(await downloadBefore.text()).toBe("Confidential Q4 numbers");
    expect(downloadBefore.headers.get("content-disposition")).toContain(
      "attachment"
    );

    // Alice revokes Bob's share immediately
    const revokeRes = await aliceClient.request(
      `/api/documents/${doc.id}/share/${bobId}`,
      { method: "DELETE" }
    );
    expect(revokeRes.status).toBe(200);

    // Immediately after revocation -> Bob gets 403 on both /view and /download
    const viewAfter = await bobClient.request(`/api/documents/${doc.id}/view`);
    expect(viewAfter.status).toBe(403);

    const downloadAfter = await bobClient.request(
      `/api/documents/${doc.id}/download`
    );
    expect(downloadAfter.status).toBe(403);
  });

  it("G3: User with VIEW permission gets 200 on /view and 403 on /download", async () => {
    const aliceClient = new CookieClient(baseUrl);
    const bobClient = new CookieClient(baseUrl);

    await aliceClient.login("alice@trustvault.local", password);
    await bobClient.login("bob@trustvault.local", password);

    const doc = await uploadTextDocument(
      aliceClient,
      "view-only.txt",
      "Read only body"
    );

    const shareRes = await aliceClient.request(`/api/documents/${doc.id}/share`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: "bob@trustvault.local",
        permission: "VIEW",
      }),
    });
    expect(shareRes.status).toBe(201);

    const viewRes = await bobClient.request(`/api/documents/${doc.id}/view`);
    expect(viewRes.status).toBe(200);
    expect(viewRes.headers.get("content-disposition")).toContain("inline");
    expect(await viewRes.text()).toBe("Read only body");

    const downloadRes = await bobClient.request(
      `/api/documents/${doc.id}/download`
    );
    expect(downloadRes.status).toBe(403);
  });

  it("G4: Non-owner with DOWNLOAD permission gets 403 when calling /share, /revoke, or DELETE /documents/[id]", async () => {
    const aliceClient = new CookieClient(baseUrl);
    const bobClient = new CookieClient(baseUrl);

    await aliceClient.login("alice@trustvault.local", password);
    await bobClient.login("bob@trustvault.local", password);

    const doc = await uploadTextDocument(
      aliceClient,
      "owner-controlled.txt",
      "Owner only controls"
    );

    const shareRes = await aliceClient.request(`/api/documents/${doc.id}/share`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: "bob@trustvault.local",
        permission: "DOWNLOAD",
      }),
    });
    expect(shareRes.status).toBe(201);

    // Bob attempts to share with Carol -> 403
    const bobShareRes = await bobClient.request(
      `/api/documents/${doc.id}/share`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: "carol@trustvault.local",
          permission: "VIEW",
        }),
      }
    );
    expect(bobShareRes.status).toBe(403);

    // Bob attempts to revoke a share -> 403
    const bobRevokeRes = await bobClient.request(
      `/api/documents/${doc.id}/share/${bobId}`,
      { method: "DELETE" }
    );
    expect(bobRevokeRes.status).toBe(403);

    // Bob attempts to delete the document -> 403
    const bobDeleteRes = await bobClient.request(`/api/documents/${doc.id}`, {
      method: "DELETE",
    });
    expect(bobDeleteRes.status).toBe(403);

    // Bob attempts to read audit trail -> 403
    const bobAuditRes = await bobClient.request(
      `/api/documents/${doc.id}/audit`
    );
    expect(bobAuditRes.status).toBe(403);
  });

  it("G5: Every action writes exactly one AuditLog entry, DELETE preserves chain integrity, and manual tampering causes verifyAuditChain() to return false", async () => {
    const aliceClient = new CookieClient(baseUrl);
    const bobClient = new CookieClient(baseUrl);
    const adminClient = new CookieClient(baseUrl);

    // 1. LOGIN (alice)
    await aliceClient.login("alice@trustvault.local", password);
    expect(
      await prisma.auditLog.count({ where: { actorId: aliceId, action: "LOGIN" } })
    ).toBe(1);

    // 2. LOGIN (bob)
    await bobClient.login("bob@trustvault.local", password);
    expect(
      await prisma.auditLog.count({ where: { actorId: bobId, action: "LOGIN" } })
    ).toBe(1);

    // 3. UPLOAD
    const doc = await uploadTextDocument(
      aliceClient,
      "audited-doc.txt",
      "Tamper-evident content"
    );
    expect(
      await prisma.auditLog.count({
        where: { actorId: aliceId, action: "UPLOAD", documentId: doc.id },
      })
    ).toBe(1);

    // 4. SHARE
    const shareRes = await aliceClient.request(`/api/documents/${doc.id}/share`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: "bob@trustvault.local",
        permission: "DOWNLOAD",
      }),
    });
    expect(shareRes.status).toBe(201);
    expect(
      await prisma.auditLog.count({
        where: { actorId: aliceId, action: "SHARE", documentId: doc.id },
      })
    ).toBe(1);

    // 5. VIEW
    const viewRes = await bobClient.request(`/api/documents/${doc.id}/view`);
    expect(viewRes.status).toBe(200);
    expect(
      await prisma.auditLog.count({
        where: { actorId: bobId, action: "VIEW", documentId: doc.id },
      })
    ).toBe(1);

    // 6. DOWNLOAD
    const dlRes = await bobClient.request(`/api/documents/${doc.id}/download`);
    expect(dlRes.status).toBe(200);
    expect(
      await prisma.auditLog.count({
        where: { actorId: bobId, action: "DOWNLOAD", documentId: doc.id },
      })
    ).toBe(1);

    // 7. REVOKE
    const revokeRes = await aliceClient.request(
      `/api/documents/${doc.id}/share/${bobId}`,
      { method: "DELETE" }
    );
    expect(revokeRes.status).toBe(200);
    expect(
      await prisma.auditLog.count({
        where: { actorId: aliceId, action: "REVOKE", documentId: doc.id },
      })
    ).toBe(1);

    // Audit endpoint verifies chain integrity before delete
    const auditBeforeDelete = await aliceClient.request(
      `/api/documents/${doc.id}/audit`
    );
    expect(auditBeforeDelete.status).toBe(200);
    const auditJson = await auditBeforeDelete.json();
    expect(auditJson.chainValid).toBe(true);
    expect(auditJson.logs).toHaveLength(5); // UPLOAD, SHARE, VIEW, DOWNLOAD, REVOKE

    // 8. ADMIN login + DELETE
    await adminClient.login("admin@trustvault.local", password);
    const deleteRes = await aliceClient.request(`/api/documents/${doc.id}`, {
      method: "DELETE",
    });
    expect(deleteRes.status).toBe(200);
    expect(
      await prisma.auditLog.count({
        where: { actorId: aliceId, action: "DELETE" },
      })
    ).toBe(1);

    // Total logs: 3 LOGIN + 1 UPLOAD + 1 SHARE + 1 VIEW + 1 DOWNLOAD + 1 REVOKE + 1 DELETE = 9
    expect(await prisma.auditLog.count()).toBe(9);
    expect(await verifyAuditChain()).toBe(true);

    // Upload a second doc so we can also test /api/documents/[id]/audit endpoint after tampering
    const doc2 = await uploadTextDocument(
      aliceClient,
      "second-doc.txt",
      "Admin audit check"
    );
    expect(await prisma.auditLog.count()).toBe(10);

    // Manually tamper with an AuditLog row directly in PostgreSQL
    const targetLog = await prisma.auditLog.findFirstOrThrow({
      where: { actorId: bobId, action: "VIEW" },
    });
    await prisma.auditLog.update({
      where: { id: targetLog.id },
      data: { action: "DOWNLOAD" },
    });

    expect(await verifyAuditChain()).toBe(false);

    // Admin querying /audit on doc2 also observes chainValid: false
    const adminAuditRes = await adminClient.request(
      `/api/documents/${doc2.id}/audit`
    );
    expect(adminAuditRes.status).toBe(200);
    const adminAuditJson = await adminAuditRes.json();
    expect(adminAuditJson.chainValid).toBe(false);

    // Reference adminId and carolId to keep variables used
    expect(adminId).toBeTruthy();
    expect(carolId).toBeTruthy();
  });
});
