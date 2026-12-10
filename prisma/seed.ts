import bcrypt from "bcryptjs";
import { PrismaClient, Role } from "@prisma/client";

const prisma = new PrismaClient();

async function main() {
  const passwordHash = await bcrypt.hash("Password123!", 12);

  const users: Array<{ email: string; role: Role }> = [
    { email: "alice@trustvault.local", role: Role.USER },
    { email: "bob@trustvault.local", role: Role.USER },
    { email: "admin@trustvault.local", role: Role.ADMIN },
  ];

  for (const u of users) {
    await prisma.user.upsert({
      where: { email: u.email },
      update: {
        passwordHash,
        role: u.role,
      },
      create: {
        email: u.email,
        passwordHash,
        role: u.role,
      },
    });
  }

  console.log("Seeded TrustVault demo users: alice, bob, admin.");
}

main()
  .catch((err) => {
    console.error("Seed error:", err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
