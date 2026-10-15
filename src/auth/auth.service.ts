import { ConflictException, ForbiddenException, GoneException, Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcrypt';
import { randomBytes } from 'crypto';
import { User, UserRole } from './entities/user.entity';
import { SignupDto, LoginDto } from './dto/auth.dto';
import { EmailService } from '../email/email.service';

// Live Google OAuth is wired up (see google.strategy.ts). If
// GOOGLE_CLIENT_ID/SECRET aren't set in .env, that route returns a clear
// "not configured" error instead of crashing — see auth.controller.ts /
// oauth-config.guard.ts.
@Injectable()
export class AuthService {
  constructor(
    @InjectRepository(User) private users: Repository<User>,
    private jwt: JwtService,
    private email: EmailService,
    private config: ConfigService,
  ) {}

  async signup(dto: SignupDto) {
    const existing = await this.users.findOne({ where: { email: dto.email } });
    if (existing) {
      // An unverified signup whose verification window has closed counts
      // as cancelled (Val, Oct 2026: a business owner who misses the
      // window can't reach support, so they must be able to start over
      // on their own). Replacing it here, at the moment it matters,
      // needs no scheduler, which is unreliable on serverless.
      const removed = this.isExpiredUnverified(existing) && (await this.deleteIfUnverified(existing.id));
      if (!removed) {
        if (!existing.emailVerified && !this.isExpiredUnverified(existing)) {
          throw new ConflictException(
            'This email already has a signup waiting for verification. Check your inbox for the link, or try again once it expires.',
          );
        }
        throw new ConflictException('An account with this email already exists.');
      }
    }
    const passwordHash = await bcrypt.hash(dto.password, 10);
    const user = await this.users.save(
      this.users.create({
        email: dto.email,
        passwordHash,
        name: dto.name,
        role: UserRole.REGISTERED,
      }),
    );
    this.email.queueWelcomeEmail(user.email, user.name);
    // Fire-and-forget, same as the welcome email above — signup
    // shouldn't wait on (or fail because of) an email provider hiccup.
    // Not awaited, but the token/expiry assignment inside it happens
    // synchronously before its own first await, so user.emailVerification
    // ExpiresAt is already set on this same in-memory object by the time
    // we read it just below.
    this.sendVerificationEmail(user, dto.verifyUrlBase);
    // No token issued here anymore (Val, Sep 2026: "signup, signup
    // success, notify user of verification sent to email" — not signed
    // in yet). They're only ever issued a session once they actually
    // verify (see verifyEmail below) or log in after doing so.
    return {
      message: 'Account created — check your email to verify it.',
      email: user.email,
      verificationExpiresAt: user.emailVerificationExpiresAt,
    };
  }

  async login(dto: LoginDto) {
    const user = await this.users.findOne({ where: { email: dto.email } });
    if (!user || !user.passwordHash) {
      throw new UnauthorizedException('Invalid email or password.');
    }
    const valid = await bcrypt.compare(dto.password, user.passwordHash);
    if (!valid) {
      throw new UnauthorizedException('Invalid email or password.');
    }
    // Checked only AFTER the password is confirmed correct — revealing
    // "this account isn't verified yet" is safe once we already know
    // they own the credentials, but doing this check first would leak
    // account existence to anyone just guessing emails (Val, Sep 2026:
    // "do not allow login until email is verified"). A distinct
    // ForbiddenException (403), not UnauthorizedException (401), is
    // deliberate — the frontend needs to tell these two failure modes
    // apart to offer a "resend verification" action specifically for
    // this one. Google-authenticated users are unaffected: they're
    // stamped emailVerified true at signup (see the OAuth path above)
    // and never hit this.
    if (!user.emailVerified && this.isExpiredUnverified(user)) {
      // 410 (not 403) so the client can tell "still waiting, resend" from
      // "window closed, start over". The password was already confirmed
      // above, so saying so leaks nothing.
      throw new GoneException('Your verification window has closed, so this signup was cancelled. Please sign up again with this email.');
    }
    if (!user.emailVerified) {
      throw new ForbiddenException('Please verify your email before logging in — check your inbox, or request a new link.');
    }
    return this.issueToken(user);
  }

  // Unverified and past the verification window (or never had one).
  // Never true for verified users, Google users, or admins.
  private isExpiredUnverified(user: User): boolean {
    if (user.emailVerified || user.role === UserRole.ADMIN) return false;
    return !user.emailVerificationExpiresAt || user.emailVerificationExpiresAt.getTime() < Date.now();
  }

  // The single guarded delete used by both signup-replacement and the
  // admin action: only removes a row that is unverified, not an admin,
  // and owns nothing (no business, reviews or bookmarks). Done in one
  // statement so nothing can slip in between check and delete. Returns
  // whether a row was actually deleted.
  async deleteIfUnverified(userId: string): Promise<boolean> {
    const res = await this.users.manager.query(
      `DELETE FROM users u
       WHERE u.id = $1 AND u."emailVerified" = false AND u.role <> 'ADMIN'
         AND NOT EXISTS (SELECT 1 FROM businesses b WHERE b."ownerId" = u.id)
         AND NOT EXISTS (SELECT 1 FROM reviews r WHERE r."userId" = u.id)
         AND NOT EXISTS (SELECT 1 FROM bookmarks k WHERE k."userId" = u.id)
       RETURNING u.id`,
      [userId],
    );
    return Array.isArray(res) ? (Array.isArray(res[0]) ? res[0].length > 0 : res.length > 0) : false;
  }

  // Shared by signup() and resendVerificationEmail() — generates a
  // fresh token (overwriting any previous one, same reasoning as
  // password reset: one active verification link at a time is correct,
  // a new request should invalidate an older unused one) and emails it.
  // Falls back to FRONTEND_URL when the caller didn't send an origin —
  // see SignupDto.verifyUrlBase for why that's optional rather than
  // required.
  private async sendVerificationEmail(user: User, verifyUrlBase?: string) {
    const token = randomBytes(32).toString('hex');
    user.emailVerificationToken = token;
    user.emailVerificationExpiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000); // 24 hours
    await this.users.save(user);
    const base = verifyUrlBase || this.config.get<string>('FRONTEND_URL') || 'http://localhost:3001';
    const verifyUrl = `${base.replace(/\/$/, '')}/verify-email?token=${token}`;
    this.email.queueVerificationEmail(user.email, user.name, verifyUrl);
  }

  // POST /auth/resend-verification — same "always return the same
  // generic response" reasoning as requestPasswordReset: never confirms
  // or denies whether an email has an account, or whether it's already
  // verified, so this can't be used to enumerate registered/verified
  // emails either.
  async resendVerificationEmail(email: string, verifyUrlBase?: string) {
    const user = await this.users.findOne({ where: { email } });
    if (user && !user.emailVerified && !this.isExpiredUnverified(user)) {
      await this.sendVerificationEmail(user, verifyUrlBase);
    }
    return { message: "If that email has an unverified account, we've sent a new verification link." };
  }

  // POST /auth/verify-email
  // Returns a full login response (accessToken + user), not just a
  // message — clicking a verification link proves the same thing a
  // password does (control of the account's email), so there's no
  // reason to make someone ALSO re-enter their password right after
  // (Val, Sep 2026: "once they click that verify email they should be
  // ... logged in"). Whatever tab/window the link actually opens in is
  // up to the OS/email client, not something this can control — but
  // wherever it lands, it now lands signed in.
  async verifyEmail(token: string) {
    const user = await this.users.findOne({ where: { emailVerificationToken: token } });
    if (!user || !user.emailVerificationExpiresAt || user.emailVerificationExpiresAt < new Date()) {
      throw new UnauthorizedException('This verification link is invalid or has expired — request a new one.');
    }
    user.emailVerified = true;
    user.emailVerificationToken = null;
    user.emailVerificationExpiresAt = null;
    await this.users.save(user);
    const auth = await this.issueToken(user);
    return { message: 'Email verified — thanks for confirming!', ...auth };
  }

  // POST /auth/forgot-password — deliberately always returns the same
  // generic response whether or not the email actually has an account,
  // so this endpoint can never be used to enumerate registered emails.
  // The real work only happens internally when a match is found.
  async requestPasswordReset(email: string, resetUrlBase: string) {
    const user = await this.users.findOne({ where: { email } });
    if (user) {
      const token = randomBytes(32).toString('hex');
      user.passwordResetToken = token;
      user.passwordResetExpiresAt = new Date(Date.now() + 60 * 60 * 1000); // 1 hour
      await this.users.save(user);
      const resetUrl = `${resetUrlBase.replace(/\/$/, '')}/reset-password?token=${token}`;
      this.email.queuePasswordResetEmail(user.email, user.name, resetUrl);
    }
    return { message: "If that email has an account, we've sent a reset link." };
  }

  // POST /auth/reset-password
  async resetPassword(token: string, newPassword: string) {
    const user = await this.users.findOne({ where: { passwordResetToken: token } });
    if (!user || !user.passwordResetExpiresAt || user.passwordResetExpiresAt < new Date()) {
      throw new UnauthorizedException('This reset link is invalid or has expired — request a new one.');
    }
    user.passwordHash = await bcrypt.hash(newPassword, 10);
    user.passwordResetToken = null;
    user.passwordResetExpiresAt = null;
    await this.users.save(user);
    return { message: 'Password updated — you can now log in with your new password.' };
  }

  // Used by the Google callback route. Finds an existing user by email
  // (so someone who signed up with email/password and later uses
  // "Continue with Google" on the same address lands on the same account,
  // rather than silently creating a duplicate), or creates one.
  async oauthLogin(params: { email: string; name: string; provider: 'google' }) {
    let user = await this.users.findOne({ where: { email: params.email } });
    if (!user) {
      user = await this.users.save(
        this.users.create({
          email: params.email,
          name: params.name || params.email.split('@')[0],
          authProvider: params.provider,
          role: UserRole.REGISTERED,
          // Google itself already confirmed this person controls this
          // email address before ever redirecting back here — sending
          // our own "click to verify" link on top of that would just be
          // a redundant extra step for zero added trust.
          emailVerified: true,
          // no passwordHash — this account signs in via OAuth. If they
          // later use "forgot password," resetPassword() doesn't check
          // whether one was already set, so that flow doubles as "add a
          // password login to an OAuth-only account" — intentional, not
          // a gap; the reset token still requires access to this same
          // email inbox either way, so it's the same trust boundary as
          // any other password reset.
        }),
      );
      this.email.queueWelcomeEmail(user.email, user.name);
    }
    return this.issueToken(user);
  }

  // POST /auth/refresh — re-issues a token with the user's *current*
  // role/businessId from the DB. Needed because registering a business
  // updates the User's role server-side, but the token already in the
  // client's hands still says REGISTERED until it's refreshed — without
  // this, the only way to pick up the new role would be logging out and
  // back in, which is a bad flow to put someone through right after they
  // just finished onboarding.
  async refreshToken(userId: string) {
    const user = await this.users.findOne({ where: { id: userId } });
    if (!user) {
      throw new NotFoundException('User not found.');
    }
    return this.issueToken(user);
  }

  private async issueToken(user: User) {
    // Stamped here rather than duplicated in login()/oauthLogin()/
    // verifyEmail() separately — every path that reaches a token being
    // issued counts as "the user was active," which is exactly what
    // the admin panel's business detail view wants to show (Val, Sep
    // 2026: "last logged in or active usage").
    user.lastLoginAt = new Date();
    await this.users.save(user);

    const business = await this.users.manager.query(
      `SELECT id FROM businesses WHERE "ownerId" = $1 LIMIT 1`,
      [user.id],
    );
    const businessId = business?.[0]?.id;
    const payload = {
      sub: user.id,
      email: user.email,
      role: user.role,
      ...(businessId ? { businessId } : {}),
    };
    return {
      accessToken: this.jwt.sign(payload),
      user: { id: user.id, email: user.email, name: user.name, role: user.role, emailVerified: user.emailVerified },
    };
  }
}
