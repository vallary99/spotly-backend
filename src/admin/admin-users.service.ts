import { Injectable, NotFoundException, BadRequestException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { User, UserRole } from '../auth/entities/user.entity';

// Unverified signups: accounts that never confirmed their email. Most
// clear themselves (an expired one is replaced when the same email signs
// up again, see AuthService.signup); this is the manual backstop (Val,
// Oct 2026). Only ever lists or deletes unverified, non-admin accounts.
@Injectable()
export class AdminUsersService {
  constructor(@InjectRepository(User) private users: Repository<User>) {}

  async listUnverified() {
    const rows = await this.users
      .createQueryBuilder('u')
      .where('u.emailVerified = false')
      .andWhere('u.role <> :admin', { admin: UserRole.ADMIN })
      .orderBy('u.createdAt', 'DESC')
      .limit(200)
      .getMany();
    const now = Date.now();
    return rows.map((u) => ({
      id: u.id,
      email: u.email,
      name: u.name,
      createdAt: u.createdAt,
      verificationExpiresAt: u.emailVerificationExpiresAt,
      expired: !u.emailVerificationExpiresAt || u.emailVerificationExpiresAt.getTime() < now,
    }));
  }

  async deleteUnverified(id: string) {
    const user = await this.users.findOne({ where: { id } });
    if (!user) throw new NotFoundException('User not found.');
    const res = await this.users.manager.query(
      `DELETE FROM users u
       WHERE u.id = $1 AND u."emailVerified" = false AND u.role <> 'ADMIN'
         AND NOT EXISTS (SELECT 1 FROM businesses b WHERE b."ownerId" = u.id)
         AND NOT EXISTS (SELECT 1 FROM reviews r WHERE r."userId" = u.id)
         AND NOT EXISTS (SELECT 1 FROM bookmarks k WHERE k."userId" = u.id)
       RETURNING u.id`,
      [id],
    );
    const deleted = Array.isArray(res) ? (Array.isArray(res[0]) ? res[0].length > 0 : res.length > 0) : false;
    if (!deleted) {
      throw new BadRequestException('Only unverified accounts with no business, reviews or saved items can be deleted here.');
    }
    return { deleted: true };
  }
}
