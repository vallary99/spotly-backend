import { Injectable, NotFoundException, BadRequestException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Business, BusinessType, ApprovalStatus } from '../business/entities/business.entity';
import { Review } from '../review/entities/review.entity';
import { EmailService } from '../email/email.service';

export interface AdminBusinessFilters {
  // Matches against business name, case-insensitively — the single
  // most useful way to jump straight to one specific business (Val,
  // Sep 2026: "a search field is also definitely needed").
  search?: string;
  city?: string;
  neighborhood?: string;
  category?: string;
  tier?: string;
  listingStatus?: 'PENDING' | 'ACTIVE' | 'INACTIVE' | 'DORMANT';
  type?: 'VENUE' | 'EXPERIENCE_HOST' | 'MADE_IN_KENYA';
  approvalStatus?: 'APPROVED' | 'PENDING' | 'REJECTED';
  isSuspended?: boolean;
  isHiddenGem?: boolean;
  // The first 100 businesses, permanently marked at creation (see
  // BusinessService.create) — reused here as the "beta partner" flag
  // (Val, Sep 2026: "mark the first 100 businesses... in a way that we
  // could give offers to this group") rather than a new field, since
  // this already means exactly that and was already being correctly
  // set — it just had no way to be filtered on before now.
  firstCohortPremiumTrial?: boolean;
  registeredAfter?: string; // ISO date
  registeredBefore?: string;
  minProfileViews?: number;
  minSavesCount?: number;
  sortBy?: 'createdAt' | 'profileViews' | 'savesCount' | 'name';
  sortOrder?: 'ASC' | 'DESC';
  limit?: number;
  offset?: number;
}

@Injectable()
export class AdminBusinessService {
  constructor(
    @InjectRepository(Business) private businesses: Repository<Business>,
    @InjectRepository(Review) private reviews: Repository<Review>,
    private email: EmailService,
  ) {}

  // GET /admin/businesses — the filterable table. Every filter below is
  // an independent andWhere, so any combination applies concurrently
  // (e.g. city=Nairobi + tier=STARTER + registeredAfter=... all at
  // once) rather than one replacing another — same "concurrent filters"
  // principle as the consumer-facing quick filters.
  async findAll(filters: AdminBusinessFilters) {
    const qb = this.businesses.createQueryBuilder('b').leftJoinAndSelect('b.owner', 'owner');

    if (filters.search) qb.andWhere('b.name ILIKE :search', { search: `%${filters.search}%` });
    if (filters.city) qb.andWhere('b.city = :city', { city: filters.city });
    if (filters.neighborhood) qb.andWhere('b.neighborhood = :neighborhood', { neighborhood: filters.neighborhood });
    // `categories` is a text[] column (a business can hold up to 5), so
    // this checks array membership rather than equality — see the same
    // fix in BusinessService.applyListingFilters.
    if (filters.category) qb.andWhere(':category = ANY(b.categories)', { category: filters.category });
    if (filters.tier) qb.andWhere('b.tier = :tier', { tier: filters.tier });
    if (filters.listingStatus) qb.andWhere('b."listingStatus" = :ls', { ls: filters.listingStatus });
    if (filters.type) qb.andWhere('b.type = :type', { type: filters.type });
    if (filters.approvalStatus) qb.andWhere('b."approvalStatus" = :as', { as: filters.approvalStatus });
    if (filters.isSuspended !== undefined) qb.andWhere('b."isSuspended" = :sus', { sus: filters.isSuspended });
    if (filters.isHiddenGem !== undefined) qb.andWhere('b."isHiddenGem" = :hg', { hg: filters.isHiddenGem });
    if (filters.firstCohortPremiumTrial !== undefined) {
      qb.andWhere('b."firstCohortPremiumTrial" = :fc', { fc: filters.firstCohortPremiumTrial });
    }
    if (filters.registeredAfter) qb.andWhere('b."createdAt" >= :after', { after: filters.registeredAfter });
    if (filters.registeredBefore) qb.andWhere('b."createdAt" <= :before', { before: filters.registeredBefore });
    if (filters.minProfileViews != null) qb.andWhere('b."profileViews" >= :mpv', { mpv: filters.minProfileViews });
    if (filters.minSavesCount != null) qb.andWhere('b."savesCount" >= :msc', { msc: filters.minSavesCount });

    const sortBy = filters.sortBy ?? 'createdAt';
    const sortOrder = filters.sortOrder ?? 'DESC';
    // "Top 100 registered in a city" = sortBy createdAt (or profileViews
    // for "best-performing" instead of "earliest") + city filter above +
    // limit 100 — no separate "topN" concept needed, this combination
    // covers it and anything else built the same way.
    qb.orderBy(`b.${sortBy}`, sortOrder).take(filters.limit ?? 50).skip(filters.offset ?? 0);

    const [results, total] = await qb.getManyAndCount();
    return {
      total,
      results: results.map((b) => ({
        id: b.id,
        name: b.name,
        // Kept as a single display string for the admin table (which
        // still has one "Category" column) even though a business can
        // now hold up to 5 — joined rather than picking just the first
        // so nothing is silently hidden from the admin's view.
        category: (b.categories && b.categories.length > 0)
          ? b.categories.slice(0, 2).join(', ') + (b.categories.length > 2 ? ` +${b.categories.length - 2}` : '')
          : '',
        type: b.type,
        approvalStatus: b.approvalStatus,
        madeInKenyaCategory: b.madeInKenyaCategory,
        city: b.city,
        neighborhood: b.neighborhood,
        tier: b.tier,
        listingStatus: b.listingStatus,
        subscriptionStatus: b.subscriptionStatus,
        profileViews: b.profileViews,
        savesCount: b.savesCount,
        isSuspended: b.isSuspended,
        publishPaused: !!b.publishPausedAt,
        suspendedUntil: b.suspendedUntil,
        isHiddenGem: b.isHiddenGem,
        isBetaPartner: b.firstCohortPremiumTrial,
        isGrandfathered: b.isGrandfathered,
        discountPercent: b.discountPercent,
        isTrialing: b.isTrialing,
        trialOfferTier: b.trialOfferTier,
        ownerEmail: b.owner?.email,
        ownerName: b.owner?.name,
        createdAt: b.createdAt,
      })),
    };
  }

  // PUT /admin/businesses/:id/suspend
  // PUT /admin/businesses/:id/suspend — also used by the admin UI's
  // lighter-weight "Deactivate" action (no reason required there, see
  // SuspendBusinessDto), which is why reason defaults rather than being
  // required at this layer too.
  // One notification path now, not two — timelined and indefinite
  // suspensions are both just suspensions (Val, Sep 2026), and
  // sendSuspensionEmail's reason/until are each optional, rendering as
  // blank blocks when not given, rather than needing a whole separate
  // "deactivation" template and an isRealSuspension branch to pick
  // between them.
  async suspend(id: string, reason: string | undefined, until: string | null) {
    const business = await this.businesses.findOne({ where: { id }, relations: ['owner'] });
    if (!business) throw new NotFoundException('Business not found.');
    business.isSuspended = true;
    business.suspensionReason = reason ?? 'Deactivated by admin.';
    business.suspendedUntil = until ? new Date(until) : null;
    const saved = await this.businesses.save(business);

    if (business.owner?.email) {
      this.email.queueSuspensionEmail(
        business.owner.email,
        business.owner.name,
        business.name,
        business.id,
        reason,
        business.suspendedUntil,
      );
    }

    return saved;
  }

  // PUT /admin/businesses/:id/unsuspend
  // PUT /admin/businesses/:id/unsuspend — previously sent no
  // notification at all, so the owner would only learn they'd been
  // reinstated by happening to check their dashboard (Val, Sep 2026).
  async unsuspend(id: string) {
    const business = await this.businesses.findOne({ where: { id }, relations: ['owner'] });
    if (!business) throw new NotFoundException('Business not found.');
    business.isSuspended = false;
    business.suspensionReason = null;
    business.suspendedUntil = null;
    const saved = await this.businesses.save(business);
    if (business.owner?.email) {
      this.email.queueReactivationEmail(business.owner.email, business.owner.name, business.name, business.id);
    }
    return saved;
  }

  // PUT /admin/businesses/:id/hidden-gem — fulfills "the system will
  // automatically pick that, or give the admin the power to choose that
  // in the admin dashboard later." No automatic detection exists yet,
  // so this is currently the only way isHiddenGem ever becomes true.
  async setHiddenGem(id: string, value: boolean) {
    const business = await this.businesses.findOne({ where: { id } });
    if (!business) throw new NotFoundException('Business not found.');
    business.isHiddenGem = value;
    return this.businesses.save(business);
  }

  // POST /admin/businesses/discount-campaign — the reward program.
  // Applies a discount to every business matching the given filters in
  // one shot, reusing the exact same filter shape as findAll() above so
  // "top 100 registered in Nairobi" (or any other combination) means
  // the same thing whether you're just looking at the list or about to
  // reward everyone in it.
  // POST /admin/businesses/discount-campaign — the reward program.
  // Applies a discount to every business matching the given filters in
  // one shot, reusing the exact same filter shape as findAll() above so
  // "top 100 registered in Nairobi" (or any other combination) means
  // the same set of businesses whether you're looking at the list or
  // about to reward everyone in it.
  //
  // Starter businesses are excluded, not just skipped silently — a %
  // off a free tier is meaningless, and Starter's actual upsell lever
  // is a trial (see grantTrialOffer below), not a discount.
  async applyDiscountCampaign(filters: AdminBusinessFilters, discountPercent: number) {
    if (discountPercent < 0 || discountPercent > 100) {
      throw new BadRequestException('discountPercent must be between 0 and 100.');
    }
    const { results } = await this.findAll({ ...filters, limit: filters.limit ?? 1000 });
    const eligible = results.filter((r) => r.tier !== 'STARTER');
    const excludedStarterCount = results.length - eligible.length;
    const ids = eligible.map((r) => r.id);
    if (ids.length === 0) {
      return { affected: 0, excludedStarterCount, message: 'No eligible (non-Starter) businesses matched these filters.' };
    }
    await this.businesses
      .createQueryBuilder()
      .update(Business)
      .set({ discountPercent })
      .whereInIds(ids)
      .execute();
    // Fires for every affected business, not just once for the
    // campaign as a whole — each owner gets their own email addressed
    // to them, same as any other automatic send (Val, Sep 2026).
    for (const b of eligible) {
      if (b.ownerEmail) {
        this.email.queueDiscountOfferEmail(b.ownerEmail, b.ownerName ?? '', b.name, b.id, discountPercent, b.tier);
      }
    }
    return { affected: ids.length, excludedStarterCount, businessIds: ids };
  }

  // POST /admin/businesses/trial-campaign — the Starter-tier equivalent
  // of a discount. Grants ELIGIBILITY only (see the entity comment on
  // trialOfferTier for why this is two-step) — the business owner still
  // has to click "Start Trial" themselves for the clock to actually
  // start.
  async grantTrialOffer(filters: AdminBusinessFilters, tier: 'GROWTH' | 'PREMIUM', days: number) {
    if (days < 1 || days > 90) {
      throw new BadRequestException('days must be between 1 and 90.');
    }
    const { results } = await this.findAll({ ...filters, tier: 'STARTER', limit: filters.limit ?? 1000 });
    const ids = results.map((r) => r.id);
    if (ids.length === 0) {
      return { affected: 0, message: 'No Starter-tier businesses matched these filters.' };
    }
    await this.businesses
      .createQueryBuilder()
      .update(Business)
      .set({ trialOfferTier: tier as any, trialOfferDays: days })
      .whereInIds(ids)
      .execute();
    // Same reasoning as applyDiscountCampaign above — one email per
    // affected business, not one for the campaign as a whole.
    for (const b of results) {
      if (b.ownerEmail) {
        this.email.queueFreeTrialOfferEmail(b.ownerEmail, b.ownerName ?? '', b.name, b.id, tier, days);
      }
    }
    return { affected: ids.length, businessIds: ids };
  }

  // PUT /admin/businesses/:id/discount — the single-business
  // equivalent of applyDiscountCampaign above, for rewarding one
  // specific business directly (a partnership negotiated one-on-one,
  // say) rather than a whole filtered segment (Val, Sep 2026).
  async grantDiscountToBusiness(id: string, discountPercent: number) {
    if (discountPercent < 0 || discountPercent > 100) {
      throw new BadRequestException('discountPercent must be between 0 and 100.');
    }
    const business = await this.businesses.findOne({ where: { id }, relations: ['owner'] });
    if (!business) throw new NotFoundException('Business not found.');
    if (business.tier === 'STARTER') {
      throw new BadRequestException('A discount on a free tier is meaningless, grant a trial offer instead.');
    }
    business.discountPercent = discountPercent;
    const saved = await this.businesses.save(business);
    if (business.owner?.email) {
      this.email.queueDiscountOfferEmail(
        business.owner.email,
        business.owner.name,
        business.name,
        business.id,
        discountPercent,
        business.tier,
      );
    }
    return saved;
  }

  // PUT /admin/businesses/:id/trial-offer — single-business equivalent
  // of grantTrialOffer above. Same two-step design as the campaign
  // version: this only grants ELIGIBILITY, the owner still has to
  // click "Start Trial" themselves.
  async grantTrialOfferToBusiness(id: string, tier: 'GROWTH' | 'PREMIUM', days: number) {
    if (days < 1 || days > 90) {
      throw new BadRequestException('days must be between 1 and 90.');
    }
    const business = await this.businesses.findOne({ where: { id }, relations: ['owner'] });
    if (!business) throw new NotFoundException('Business not found.');
    if (business.tier !== 'STARTER') {
      throw new BadRequestException('This business is already on a paid tier, a trial offer is only for Starter businesses.');
    }
    business.trialOfferTier = tier as any;
    business.trialOfferDays = days;
    const saved = await this.businesses.save(business);
    if (business.owner?.email) {
      this.email.queueFreeTrialOfferEmail(business.owner.email, business.owner.name, business.name, business.id, tier, days);
    }
    return saved;
  }

  // GET /admin/businesses/:id — everything the system knows about one
  // business, for the detail modal that replaced trying to cram every
  // field into the table itself (Val, Sep 2026). Returns the full
  // entity plus owner contact/activity info and a reviews summary
  // (average/count only — the full list is its own paginated endpoint,
  // AdminReviewService.findForBusiness, opened from a "Manage Reviews"
  // action rather than crammed in here too).
  async getDetail(id: string) {
    const business = await this.businesses.findOne({ where: { id }, relations: ['owner'] });
    if (!business) throw new NotFoundException('Business not found.');

    const reviewStats = await this.reviews
      .createQueryBuilder('r')
      .select('COUNT(*)', 'count')
      .addSelect('AVG(r.rating)', 'average')
      .where('r.businessId = :id', { id })
      .getRawOne<{ count: string; average: string | null }>();

    return {
      ...business,
      owner: business.owner
        ? {
            id: business.owner.id,
            name: business.owner.name,
            email: business.owner.email,
            lastLoginAt: business.owner.lastLoginAt,
            reviewsSuspended: business.owner.reviewsSuspended,
          }
        : null,
      reviewsSummary: {
        count: Number(reviewStats?.count ?? 0),
        average: reviewStats?.average ? Number(Number(reviewStats.average).toFixed(2)) : 0,
      },
    };
  }

  // PUT /admin/businesses/:id/approve-made-in-kenya — the "Business
  // Approvals" action (Val, Sep 2026). Only meaningful for a
  // MADE_IN_KENYA business currently PENDING; anything else is a
  // no-op-shaped error, not a silent success, since approving a Venue
  // makes no sense.
  async approveMadeInKenya(id: string) {
    const business = await this.businesses.findOne({ where: { id }, relations: ['owner'] });
    if (!business) throw new NotFoundException('Business not found.');
    if (business.type !== BusinessType.MADE_IN_KENYA) {
      throw new BadRequestException('Only Made in Kenya businesses go through this approval flow.');
    }
    business.approvalStatus = ApprovalStatus.APPROVED;
    const saved = await this.businesses.save(business);
    if (business.owner?.email) {
      this.email.queueMadeInKenyaApprovedEmail(business.owner.email, business.owner.name, business.name, business.id);
    }
    return saved;
  }

  async rejectMadeInKenya(id: string, reason?: string) {
    const business = await this.businesses.findOne({ where: { id }, relations: ['owner'] });
    if (!business) throw new NotFoundException('Business not found.');
    if (business.type !== BusinessType.MADE_IN_KENYA) {
      throw new BadRequestException('Only Made in Kenya businesses go through this approval flow.');
    }
    business.approvalStatus = ApprovalStatus.REJECTED;
    const saved = await this.businesses.save(business);
    if (business.owner?.email) {
      this.email.queueMadeInKenyaRejectedEmail(business.owner.email, business.owner.name, business.name, business.id, reason);
    }
    return saved;
  }
}
