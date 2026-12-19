import {
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import {
  createHash,
  randomBytes,
  scrypt as nodeScrypt,
  timingSafeEqual,
} from 'node:crypto';
import { promisify } from 'node:util';
import * as argon2 from 'argon2';
import { LoginDto } from './dto/login.dto';
export const SESSION_COOKIE = 'govassist_backend_session';
export const tokenHash = (token: string) =>
  createHash('sha256').update(token).digest('hex');
const scrypt = promisify(nodeScrypt);
export async function verifyPassword(password: string, stored: string) {
  try {
    if (stored.startsWith('scrypt$')) {
      const [salt, hex] = stored.slice(7).split(':');
      if (!/^[a-f0-9]{32}$/.test(salt) || !/^[a-f0-9]{128}$/.test(hex))
        return false;
      const actual = (await scrypt(password, salt, 64)) as Buffer;
      return timingSafeEqual(actual, Buffer.from(hex, 'hex'));
    }
    return await argon2.verify(stored, password);
  } catch {
    return false;
  }
}
export const publicUser = (user: {
  id: string;
  email: string;
  name: string | null;
  role: string;
}) => ({ id: user.id, email: user.email, name: user.name, role: user.role });
@Injectable()
export class AuthService {
  constructor(private readonly prisma: PrismaService) {}
  async login(dto: LoginDto) {
    const user = await this.prisma.user.findUnique({
      where: { email: dto.email.trim().toLowerCase() },
    });
    const stored =
      user?.passwordHash ?? 'scrypt$' + '0'.repeat(32) + ':' + '0'.repeat(128);
    if (!(await verifyPassword(dto.password, stored)) || !user)
      throw new UnauthorizedException('Invalid email or password.');
    if (user.role !== 'ADMIN')
      throw new ForbiddenException('Administrator access required.');
    // Upgrade migrated hashes after a successful login without changing the password.
    if (user.passwordHash.startsWith('scrypt$'))
      await this.prisma.user.update({
        where: { id: user.id },
        data: { passwordHash: await argon2.hash(dto.password) },
      });
    const token = randomBytes(48).toString('base64url');
    await this.prisma.refreshSession.create({
      data: {
        userId: user.id,
        tokenHash: tokenHash(token),
        expiresAt: new Date(Date.now() + 86400000),
      },
    });
    return { user: publicUser(user), token };
  }
  async user(token?: string) {
    if (!token || token.length > 128) return null;
    const session = await this.prisma.refreshSession.findFirst({
      where: {
        tokenHash: tokenHash(token),
        revokedAt: null,
        expiresAt: { gt: new Date() },
      },
      include: { user: true },
    });
    return session ? publicUser(session.user) : null;
  }
  async logout(token?: string) {
    if (token)
      await this.prisma.refreshSession.deleteMany({
        where: { tokenHash: tokenHash(token) },
      });
  }
}
