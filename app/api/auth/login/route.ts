import bcrypt from "bcryptjs";
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { writeAuditLog } from "@/lib/audit";
import { getSession } from "@/lib/session";
import { normalizeEmail } from "@/lib/validation";
import { NO_CACHE_HEADERS } from "@/lib/http";

export async function POST(request: Request) {
  try {
    const body = await request.json().catch(() => null);
    const email = normalizeEmail(body?.email);
    const password = typeof body?.password === "string" ? body.password : "";

    if (!email || !password) {
      return NextResponse.json(
        { error: "Email and password are required" },
        { status: 400, headers: NO_CACHE_HEADERS }
      );
    }

    const user = await prisma.user.findUnique({
      where: { email },
    });

    if (!user) {
      return NextResponse.json(
        { error: "Invalid email or password" },
        { status: 401, headers: NO_CACHE_HEADERS }
      );
    }

    const valid = await bcrypt.compare(password, user.passwordHash);
    if (!valid) {
      return NextResponse.json(
        { error: "Invalid email or password" },
        { status: 401, headers: NO_CACHE_HEADERS }
      );
    }

    await prisma.$transaction(async (tx) => {
      await writeAuditLog(tx, {
        actorId: user.id,
        action: "LOGIN",
        metadata: { email: user.email },
      });
    });

    const session = await getSession();
    session.user = {
      id: user.id,
      email: user.email,
      role: user.role,
    };
    await session.save();

    return NextResponse.json(
      {
        user: {
          id: user.id,
          email: user.email,
          role: user.role,
        },
      },
      { status: 200, headers: NO_CACHE_HEADERS }
    );
  } catch (error) {
    console.error("Login error:", error);
    return NextResponse.json(
      { error: "Login failed" },
      { status: 500, headers: NO_CACHE_HEADERS }
    );
  }
}
