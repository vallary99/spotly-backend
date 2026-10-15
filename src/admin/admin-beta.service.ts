import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Business } from '../business/entities/business.entity';
import { SystemConfigService } from '../config/system-config.service';
import { EmailService } from '../email/email.service';

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

// Beta program controls (Val, Oct 2026): set the partner cap and trial
// length, and end beta with a grace period counted from the moment the
// admin triggers it. Partners are notified by email and in the dashboard.
// Free trials stay owner-activated, and everything after the grace end is
// enforced lazily (see SubscriptionService.applyBetaWindDown), so no
// scheduler is involved.
@Injectable()
export class AdminBetaService {
  constructor(
    @InjectRepository(Business) private businesses: Repository<Business>,
    private config: SystemConfigService,
    private email: EmailService,
  ) {}

  async overview() {
    const settings = await this.config.getBetaSettings();
    const partners = await this.businesses.count({ where: { firstCohortPremiumTrial: true } });
    const trialing = await this.businesses.count({ where: { firstCohortPremiumTrial: true, isTrialing: true } });
    const awaitingActivation = await this.businesses
      .createQueryBuilder('b')
      .where('b."firstCohortPremiumTrial" = true AND b."isTrialing" = false AND b."trialOfferTier" IS NOT NULL')
      .getCount();
    const now = Date.now();
    const status = !settings.endedAt ? 'ACTIVE' : settings.graceEndsAt && settings.graceEndsAt.getTime() > now ? 'GRACE_PERIOD' : 'ENDED';
    return { ...settings, status, partners, trialing, awaitingActivation };
  }

  // Changing the trial length also updates partners who haven't started
  // their trial yet, so everyone not yet in a trial sees the new length.
  async updateLimits(partnerLimit: number, trialDays: number) {
    await this.config.setBetaLimits(partnerLimit, trialDays);
    const s = await this.config.getBetaSettings();
    if (!s.endedAt) {
      await this.businesses
        .createQueryBuilder()
        .update(Business)
        .set({ trialOfferDays: s.trialDays })
        .where('"firstCohortPremiumTrial" = true AND "isTrialing" = false AND "trialOfferTier" IS NOT NULL')
        .execute();
    }
    return this.overview();
  }

  async endBeta(graceDays: number) {
    const current = await this.config.getBetaSettings();
    if (current.endedAt) throw new BadRequestException('Beta has already been ended.');
    const { graceEndsAt } = await this.config.markBetaEnded(graceDays);

    // Running beta trials can't outlast the grace period.
    await this.businesses
      .createQueryBuilder()
      .update(Business)
      .set({ trialEndsAt: () => `LEAST("trialEndsAt", :g)` })
      .where('"firstCohortPremiumTrial" = true AND "isTrialing" = true AND "trialEndsAt" IS NOT NULL')
      .setParameter('g', graceEndsAt)
      .execute();

    const partners = await this.businesses.find({ where: { firstCohortPremiumTrial: true }, relations: ['owner'] });
    const date = graceEndsAt.toLocaleDateString('en-KE', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Africa/Nairobi' });
    let notified = 0;
    for (const b of partners) {
      if (!b.owner?.email) continue;
      notified++;
      const subject = 'The Spotly beta is ending';
      const html = `<p>Hi ${esc(b.owner.name || 'there')},</p>
<p>Thank you for being one of our beta partners. The Spotly beta program has now ended${graceDays > 0 ? `, and you have until <strong>${date}</strong> to wrap up` : ''}.</p>
<p>${graceDays > 0 ? `Until then, ${esc(b.name)} keeps working as it does today. If you haven't activated your free trial yet, you can still do it from your dashboard before ${date}.` : `If you haven't activated your free trial yet, it is no longer available.`} After that, ${esc(b.name)} moves to the Starter plan, and you can upgrade any time from your dashboard.</p>
<p>The Spotly team</p>`;
      this.email.queueGeneralEmail(b.owner.email, subject, html);
    }
    return { ...(await this.overview()), notified };
  }

  // Undo for a mistaken "End beta". Reopens enrolment and clears the
  // grace dates. Trials already shortened keep their shortened end date.
  async reopenBeta() {
    await this.config.clearBetaEnded();
    return this.overview();
  }
}
