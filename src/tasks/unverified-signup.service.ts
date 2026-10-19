import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { User } from '../auth/entities/user.entity';
import { EmailService } from '../email/email.service';

// One-time "your signup expired, try again" email (Val, Oct 2026).
// Only for email/password signups that never verified, whose window
// closed in the last 7 days (so the first run after deploy doesn't
// email months of old abandoned signups). expiryNoticeSentAt is claimed
// in the same statement that selects the row, so overlapping runs or
// restarts can never send twice. Verified users never match.
@Injectable()
export class UnverifiedSignupService {
  private readonly logger = new Logger(UnverifiedSignupService.name);

  constructor(
    @InjectRepository(User) private users: Repository<User>,
    private email: EmailService,
    private config: ConfigService,
  ) {}

  async sweepExpiredSignups(): Promise<void> {
    const claimed: Array<{ email: string; name: string }> = await this.users.manager
      .query(
        `UPDATE users SET "expiryNoticeSentAt" = now()
         WHERE id IN (
           SELECT id FROM users
           WHERE "emailVerified" = false AND role <> 'ADMIN' AND "authProvider" = 'email'
             AND "expiryNoticeSentAt" IS NULL
             AND "emailVerificationExpiresAt" < now()
             AND "emailVerificationExpiresAt" > now() - interval '7 days'
           LIMIT 100
         )
         RETURNING email, name`,
      )
      .then((res) => (Array.isArray(res?.[0]) ? res[0] : res));
    if (!claimed.length) return;
    const base = (this.config.get<string>('FRONTEND_URL') || 'https://spotly.co.ke').replace(/\/$/, '');
    for (const u of claimed) {
      this.email.queueSignupExpiredEmail(u.email, u.name, base);
    }
    this.logger.log(`Sent signup-expired notice to ${claimed.length} account(s).`);
  }
}
