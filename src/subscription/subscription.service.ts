import { ForbiddenException, Injectable, NotFoundException, BadRequestException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Business, SubscriptionTier } from '../business/entities/business.entity';
import { UPGRADE_THRESHOLD, TierLimit } from './tier-limits';
import { TierConfigService } from './tier-config.service';
import { SystemConfigService } from '../config/system-config.service';

@Injectable()
export class SubscriptionService {
  constructor(
    @InjectRepository(Business) private businesses: Repository<Business>,
    private tierConfig: TierConfigService,
    private systemConfig: SystemConfigService,
  ) {}

  // GET /subscriptions/tiers — catalogue (PRD Section 14), DB-backed and
  // editable rather than a static constant.
  async getTierCatalogue() {
    return this.tierConfig.getAll();
  }

  // Lazy check, same instinct as suspension's suspendedUntil — no
  // scheduled job, just correct itself the next time this business is
  // actually read. Reverts `tier` back to STARTER and clears the trial
  // flags once trialEndsAt has passed.
  private async revertExpiredTrial(business: Business): Promise<Business> {
    if (business.isTrialing && business.trialEndsAt && business.trialEndsAt < new Date()) {
      business.tier = SubscriptionTier.STARTER;
      business.isTrialing = false;
      business.trialEndsAt = null;
      business.trialOfferTier = null;
      business.trialOfferDays = null;
      return this.businesses.save(business);
    }
    return business;
  }

  // Beta program wind-down (Admin > Beta Program > End beta). Lazy, like
  // the trial expiry above, so it needs no scheduler: once the grace
  // period is over, a beta partner's UNSTARTED free-trial offer is
  // withdrawn. Trials already running were capped to the grace end when
  // beta was ended, and revertExpiredTrial handles those.
  private async applyBetaWindDown(business: Business): Promise<Business> {
    if (!business.firstCohortPremiumTrial || business.isTrialing || !business.trialOfferTier) return business;
    const beta = await this.systemConfig.getBetaSettings();
    if (beta.endedAt && beta.graceEndsAt && beta.graceEndsAt.getTime() < Date.now()) {
      business.trialOfferTier = null;
      business.trialOfferDays = null;
      return this.businesses.save(business);
    }
    return business;
  }

  // GET /businesses/:id/subscription — current tier + whether the usage
  // threshold has been crossed (FR-12.2), for the Business Owner Surface
  // upgrade CTA (FR-10.1).
  async getStatus(businessId: string) {
    let business = await this.businesses.findOne({ where: { id: businessId } });
    if (!business) {
      throw new NotFoundException('Business not found.');
    }
    business = await this.revertExpiredTrial(business);
    business = await this.applyBetaWindDown(business);
    const beta = business.firstCohortPremiumTrial ? await this.systemConfig.getBetaSettings() : null;

    const shouldPromptUpgrade =
      business.tier !== SubscriptionTier.PREMIUM &&
      (business.profileViews >= UPGRADE_THRESHOLD.profileViews ||
        business.savesCount >= UPGRADE_THRESHOLD.saves);
    return {
      tier: business.tier,
      status: business.subscriptionStatus,
      isGrandfathered: business.isGrandfathered,
      discountPercent: business.discountPercent,
      // Same countdown concept as an active trial's endsAt, for the
      // OTHER way a tier can be at risk of reverting to Starter — a
      // missed/failed renewal payment (Val, Sep 2026: "the countdown is
      // for both trial and plan"). Only meaningful when status is
      // GRACE_PERIOD; null otherwise.
      gracePeriodEndsAt: business.gracePeriodEndsAt,
      // Surfaced so the dashboard can hide the manual pay-for-a-tier
      // picker while a first-cohort trial offer is still pending
      // activation (Val, Sep 2026: "disabling the other tiers") — they
      // should activate the free trial, not pay to skip it.
      firstCohortPremiumTrial: business.firstCohortPremiumTrial,
      // Present only for beta partners once the admin has ended beta, so
      // the dashboard can show a "beta is ending" notice with the date.
      betaEnding:
        beta && beta.endedAt && beta.graceEndsAt
          ? { endedAt: beta.endedAt, graceEndsAt: beta.graceEndsAt }
          : null,
      // Trial offer — present only when an admin has granted eligibility
      // but the owner hasn't activated it yet ("Try Premium for free").
      trialOffer:
        business.trialOfferTier && !business.isTrialing
          ? { tier: business.trialOfferTier, days: business.trialOfferDays }
          : null,
      // Active trial — present once the owner has actually clicked
      // Start Trial, so the UI can show a countdown instead of the offer.
      activeTrial: business.isTrialing ? { tier: business.tier, endsAt: business.trialEndsAt } : null,
      limits: await this.tierConfig.getLimits(business.tier),
      usage: { profileViews: business.profileViews, savesCount: business.savesCount },
      shouldPromptUpgrade,
      upgradeMessage: shouldPromptUpgrade
        ? `You've had ${business.profileViews} people view your listing this month — Growth gets you into more searches.`
        : null,
    };
  }

  // POST /businesses/:id/start-trial — activates an admin-granted trial
  // offer. Deliberately owner-initiated (not something admin-granting
  // triggers immediately) — see the entity comment on trialOfferTier.
  async startTrial(businessId: string, ownerId: string) {
    const business = await this.businesses.findOne({ where: { id: businessId } });
    if (!business) {
      throw new NotFoundException('Business not found.');
    }
    if (business.ownerId !== ownerId) {
      throw new ForbiddenException('You do not own this business.');
    }
    const guarded = await this.applyBetaWindDown(business);
    if (!guarded.trialOfferTier || !guarded.trialOfferDays) {
      throw new BadRequestException(
        business.firstCohortPremiumTrial && !guarded.trialOfferTier
          ? 'The beta program has ended, so this free trial is no longer available.'
          : 'No trial offer is available for this business.',
      );
    }
    if (business.isTrialing) {
      throw new BadRequestException('A trial is already active.');
    }
    business.tier = guarded.trialOfferTier;
    business.isTrialing = true;
    let endsAt = Date.now() + guarded.trialOfferDays * 24 * 60 * 60 * 1000;
    // During the beta grace period a trial can't outlast the grace end.
    if (business.firstCohortPremiumTrial) {
      const beta = await this.systemConfig.getBetaSettings();
      if (beta.endedAt && beta.graceEndsAt) endsAt = Math.min(endsAt, beta.graceEndsAt.getTime());
    }
    business.trialEndsAt = new Date(endsAt);
    return this.businesses.save(business);
  }

  // Called after a successful payment (see PaymentService) — FR-12.1/12.5:
  // grandfathered businesses get a permanent discount rather than
  // free-forever when they convert.
  async applyTierUpgrade(businessId: string, tier: SubscriptionTier, ownerId: string) {
    const business = await this.businesses.findOne({ where: { id: businessId } });
    if (!business) {
      throw new NotFoundException('Business not found.');
    }
    if (business.ownerId !== ownerId) {
      throw new ForbiddenException('You do not own this business.');
    }
    business.tier = tier;
    business.subscriptionStatus = 'ACTIVE' as any;
    business.gracePeriodEndsAt = null;
    // A real paid upgrade supersedes any trial in progress.
    business.isTrialing = false;
    business.trialEndsAt = null;
    return this.businesses.save(business);
  }
}
