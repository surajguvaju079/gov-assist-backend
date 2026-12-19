import 'dotenv/config';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from './generated/prisma/client';
import * as argon2 from 'argon2';
async function main() {
  const email = process.argv[2]?.trim().toLowerCase();
  if (!email || !/^\S+@\S+\.\S+$/.test(email))
    throw new Error(
      'Usage: pnpm admin email@example.com (ADMIN_PASSWORD is required for new accounts)',
    );
  const db = new PrismaClient({
    adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL! }),
  });
  try {
    const user = await db.user.findUnique({ where: { email } });
    if (user)
      await db.user.update({ where: { id: user.id }, data: { role: 'ADMIN' } });
    else {
      const password = process.env.ADMIN_PASSWORD;
      if (!password || password.length < 12 || password.length > 128)
        throw new Error(
          'Set ADMIN_PASSWORD to 12–128 characters for a new administrator.',
        );
      await db.user.create({
        data: {
          email,
          name: 'Administrator',
          role: 'ADMIN',
          passwordHash: await argon2.hash(password),
        },
      });
    }
    console.log(
      'Administrator account is ready. Existing passwords were preserved.',
    );
  } finally {
    await db.$disconnect();
  }
}
main().catch(() => {
  console.error(
    'Admin setup failed. Check email, ADMIN_PASSWORD for new accounts, and database configuration.',
  );
  process.exitCode = 1;
});
