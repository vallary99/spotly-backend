import { ConflictException, ForbiddenException, BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { ILike, Repository } from 'typeorm';
import { Business, SubscriptionTier, BusinessType, ApprovalStatus } from './entities/business.entity';
import { Category } from './entities/category.entity';
import { Experience } from '../experience/entities/experience.entity';
import { User, UserRole } from '../auth/entities/user.entity';
import { UsageEvent } from '../tasks/entities/usage-event.entity';
import { Media, MediaStatus, MediaType } from '../media/entities/media.entity';
import { CreateBusinessDto, UpdateBusinessDto, SetCoverPhotoDto } from './dto/business.dto';
import { UsageService } from '../tasks/usage.service';
import { EmailService } from '../email/email.service';
import { SystemConfigService } from '../config/system-config.service';
import { withBudgetFallback } from '../experience/experience.util';

// Val, Sep 2026: the first 100 businesses ever registered are
// auto-enrolled in a Premium trial offer (not silently upgraded — they
// still have to click "Start Trial" themselves, same as any
// admin-granted offer, see SubscriptionService.startTrial). This is the
// count checked at registration time in create() below.
// The cap and trial length are admin-configurable now (Admin > Beta
// Program); see SystemConfigService.getBetaSettings.

// Seed categories shown even before any business has picked them —
// keeps the registration dropdown useful on day one. Real categories
// businesses actually register under (including anything typed in via
// "Other") get merged in on top of this in getCategories() below, so
// the list grows organically instead of staying frozen at this seed.
//
// Organized to match the 16 quick-filter groups exactly (see
// QUICK_FILTER_GROUPS in the frontend's app/page.tsx).
const SEED_CATEGORIES = [
  // Creative Boost
  'Pottery Studio',
  'Painting Studio',
  'Cake Decorating',
  'Candle Making',
  'Crafts Studio',
  'Photography Studio',
  // Art & Galleries
  'Art Gallery',
  'Art Studio',
  'Art Installation',
  'Exhibition Space',
  // Culture & Heritage
  'Museum',
  'Cultural Centre',
  'Heritage Site',
  'Cultural Experience',
  // Live Music & Karaoke
  'Live Music Venue',
  'Acoustic Session Venue',
  'Karaoke Bar',
  // Dance
  'Dance Class',
  'Dance Studio',
  'Social Dancing Venue',
  'Dance Performance Venue',
  // Nightlife
  'Nightclub',
  'Lounge',
  'Late-Night Venue',
  // Adrenaline Boost
  'Go-Karting',
  'Paintball',
  'Ziplining',
  'Climbing Gym',
  'Roller Skating Rink',
  'Ice Skating Rink',
  // Gaming
  'Arcade',
  'VR Gaming',
  'Gaming Lounge',
  'Esports Venue',
  'Simulator Experience',
  // Wildlife & Nature
  'Scenic View Point',
  'Picnic Spot',
  'Hiking Trail',
  'Camping Site',
  'Garden',
  'Park',
  // Beauty & Wellness
  'Spa',
  'Massage',
  'Fitness',
  'Yoga Studio',
  'Salon',
  'Wellness Centre',
  // Sports
  'Sports Ground',
  'Training Facility',
  'Sports Court',
  'Swimming Pool',
  // Shopping
  'Antique Store',
  'Farmers Market',
  'Thrift Store',
  'Boutique',
  // Workshops & Classes
  'Cooking Class',
  'Educational Workshop',
  'Demonstration Experience',
  // Restaurants & Cafés
  'Restaurant',
  'Cafe',
  'Bakery',
  'Diner',
  'Specialty Food Spot',
  // Drinks & Cocktails
  'Cocktail Bar',
  'Wine Bar',
  'Brewery',
  'Specialty Drinks Spot',
  // Platters & Buffets
  'Buffet',
  'Sharing Platters Spot',
  'Nyama Choma Spot',
  'Choma Base',
  'Street Food',
  'Group Dining Venue',
  // Other
  'Services',
];

@Injectable()
export class BusinessService {
  constructor(
    @InjectRepository(Business) private businesses: Repository<Business>,
    @InjectRepository(Category) private categories: Repository<Category>,
    @InjectRepository(User) private users: Repository<User>,
    @InjectRepository(Experience) private experiences: Repository<Experience>,
    @InjectRepository(UsageEvent) private usageEvents: Repository<UsageEvent>,
    @InjectRepository(Media) private media: Repository<Media>,
    private usage: UsageService,
    private email: EmailService,
    private systemConfig: SystemConfigService,
  ) {}

  // GET /businesses/max-categories — the registration/edit forms' cap,
  // admin-configurable (Val, Sep 2026: "cap at 5 for now but make it
  // configurable"). Server-side enforcement lives in create()/update()
  // below; this is just what the UI sizes its picker to.
  async getMaxCategories(): Promise<number> {
    return this.systemConfig.getMaxCategoriesPerBusiness();
  }

  // GET /businesses/geocode — proxies to OpenStreetMap's free Nominatim
  // service, run from the SERVER rather than called directly from the
  // browser (Val, Sep 2026: geocoding silently did nothing for some
  // addresses). Browsers can't set a custom User-Agent on fetch() —
  // it's a forbidden header, not something client code can work around
  // — and Nominatim's usage policy asks every request to identify
  // itself that way; an unidentified browser request is liable to get
  // silently blocked. A Node server has no such restriction, so this
  // one call site can comply properly and every business's geocode
  // request benefits, not just whichever browser happens to send a
  // header correctly.
  async geocodeAddress(query: string): Promise<{ latitude: number; longitude: number; displayName: string } | null> {
    const trimmed = query.trim();
    if (!trimmed) return null;
    const params = new URLSearchParams({
      q: `${trimmed}, Nairobi, Kenya`,
      format: 'json',
      limit: '1',
    });
    try {
      const res = await fetch(`https://nominatim.openstreetmap.org/search?${params.toString()}`, {
        headers: {
          // Identifies the app per Nominatim's usage policy — replace
          // the contact address if this ever changes.
          'User-Agent': 'Spotly/1.0 (hello@spotly.co.ke)',
        },
      });
      if (!res.ok) return null;
      const results = (await res.json()) as Array<{ lat: string; lon: string; display_name: string }>;
      if (results.length === 0) return null;
      return {
        latitude: parseFloat(results[0].lat),
        longitude: parseFloat(results[0].lon),
        displayName: results[0].display_name,
      };
    } catch {
      return null;
    }
  }

  // GET /businesses/reverse-geocode — same Nominatim-via-server
  // reasoning as geocodeAddress above, just the reverse direction:
  // coordinates in, a city name out. Powers the Experience Host
  // onboarding form's "default to my current location" city detection
  // (Val, Sep 2026). Returns null on anything it can't confidently
  // resolve — the caller already falls back to Nairobi.
  async reverseGeocodeCity(latitude: number, longitude: number): Promise<string | null> {
    const params = new URLSearchParams({
      lat: String(latitude),
      lon: String(longitude),
      format: 'json',
    });
    try {
      const res = await fetch(`https://nominatim.openstreetmap.org/reverse?${params.toString()}`, {
        headers: { 'User-Agent': 'Spotly/1.0 (hello@spotly.co.ke)' },
      });
      if (!res.ok) return null;
      const result = (await res.json()) as { address?: { city?: string; town?: string; county?: string } };
      return result.address?.city || result.address?.town || result.address?.county || null;
    } catch {
      return null;
    }
  }

  // GET /businesses/categories — powers the registration form's dropdown.
  // Now fetches from the Category table (admin-managed) instead of hardcoded
  // SEED_CATEGORIES.
  async getCategories(): Promise<string[]> {
    const rows = await this.categories.find({
      select: ['name'],
      order: { name: 'ASC' },
    });
    return rows.map((r) => r.name);
  }

  // POST /businesses — FR-7.1/7.2/7.3: begins onboarding with Venue or
  // Experience Host type; a user may own at most one Business Account.
  // Val, Sep 2026 SEO spec, Section 1 — generates the {slug} half of
  // the permanent /{city}/{slug} URL. Collision order: the plain
  // slugified name first, then name+neighborhood ("royal-cafe-
  // westlands", per Val's own confirmed example), then a numbered
  // suffix if even that collides. Only checks within the same city —
  // the URL already disambiguates by city, so a Mombasa business can
  // freely share a slug with a Nairobi one.
  private slugify(text: string): string {
    return text
      .toLowerCase()
      .trim()
      .replace(/[^a-z0-9\s-]/g, '')
      .replace(/\s+/g, '-')
      .replace(/-+/g, '-')
      .replace(/^-|-$/g, '');
  }

  private async generateUniqueSlug(name: string, city: string, neighborhood?: string | null): Promise<string> {
    const base = this.slugify(name) || 'business';
    if (!(await this.businesses.findOne({ where: { city, slug: base } }))) {
      return base;
    }
    if (neighborhood) {
      const withNeighborhood = `${base}-${this.slugify(neighborhood)}`;
      if (!(await this.businesses.findOne({ where: { city, slug: withNeighborhood } }))) {
        return withNeighborhood;
      }
    }
    let counter = 2;
    // eslint-disable-next-line no-constant-condition
    while (true) {
      const candidate = `${base}-${counter}`;
      if (!(await this.businesses.findOne({ where: { city, slug: candidate } }))) {
        return candidate;
      }
      counter++;
    }
  }

  async create(userId: string, dto: CreateBusinessDto) {
    // Checked before anything else — no point checking category limits
    // or the first-cohort count for a request that's about to be
    // rejected anyway. (Val, Sep 2026: "Business should not be able to
    // create a profile without email verification.")
    const requestingUser = await this.users.findOne({ where: { id: userId } });
    if (!requestingUser?.emailVerified) {
      throw new ForbiddenException(
        'Please verify your email address before listing a business, check your inbox for the verification link, or request a new one.',
      );
    }

    const existing = await this.businesses.findOne({ where: { ownerId: userId } });
    if (existing) {
      throw new ConflictException('This account already has a registered business.');
    }
    const maxCategories = await this.getMaxCategories();
    if (dto.categories && dto.categories.length > maxCategories) {
      throw new BadRequestException(`A business can have at most ${maxCategories} categories.`);
    }

    // First-100 cohort: BEFORE inserting this business, so the count
    // reflects businesses that existed prior to it (the 1st business
    // registered sees a count of 0 and qualifies, the 101st sees 100
    // and doesn't). Grants ELIGIBILITY only — trialOfferTier/Days is
    // the same two-step mechanism an admin-granted trial uses, the
    // owner still has to hit "Start Trial" for the clock to start (see
    // SubscriptionService.startTrial).
    // Counts actual beta partners (not all businesses) against the
    // admin-set cap, and stops entirely once the admin has ended beta.
    const beta = await this.systemConfig.getBetaSettings();
    const betaCount = await this.businesses.count({ where: { firstCohortPremiumTrial: true } });
    const isFirstCohort = !beta.endedAt && betaCount < beta.partnerLimit;
    const slug = await this.generateUniqueSlug(dto.name, dto.city || 'Nairobi', dto.neighborhood);

    const business = await this.businesses.save(
      this.businesses.create({
        ...dto,
        ownerId: userId,
        slug,
        // Made in Kenya starts PENDING regardless of cohort status —
        // the whole point of this type is verifying the claim before
        // anything publishes (Val, Sep 2026). Venue/Experience Host
        // both keep the entity default (APPROVED).
        ...(dto.type === BusinessType.MADE_IN_KENYA ? { approvalStatus: ApprovalStatus.PENDING } : {}),
        ...(isFirstCohort
          ? {
              firstCohortPremiumTrial: true,
              trialOfferTier: SubscriptionTier.PREMIUM,
              trialOfferDays: beta.trialDays,
            }
          : {}),
      }),
    );
    // Never downgrades an existing ADMIN to BUSINESS_OWNER — role is a
    // single, mutually-exclusive field throughout this codebase, and an
    // unconditional overwrite here is exactly what silently locked an
    // admin testing account out of the admin panel entirely (Val, Sep
    // 2026: "I got kicked out of admin role"). Business ownership
    // itself is tracked via Business.ownerId regardless of this field —
    // an admin who owns a business still gets full dashboard access
    // (see AuthService.issueToken, which resolves businessId by
    // ownership, not by role) — this only controls the ROLE LABEL, and
    // an admin should stay an admin.
    if (requestingUser.role !== UserRole.ADMIN) {
      await this.users.update(userId, { role: UserRole.BUSINESS_OWNER });
    }
    const owner = await this.users.findOne({ where: { id: userId } });
    if (owner && dto.type !== BusinessType.MADE_IN_KENYA) {
      // A brand new business has zero photos — added in a separate
      // dashboard step, never at creation — so it genuinely isn't
      // visible to public discovery yet. This nudges them to add one;
      // the "you're live!" email now fires later instead, once their
      // first photo is actually approved (see
      // MediaService.submitForQualityCheck), which is the moment
      // that's actually true (Val, Sep 2026). Made in Kenya businesses
      // skip this entirely — they can't upload photos until approved
      // in the first place, so nudging them to would be premature; the
      // approval email (AdminBusinessService.approveMadeInKenya) is
      // their equivalent moment.
      this.email.queueBusinessNeedsPhotoEmail(owner.email, business.name, business.id);
    }
    return business;
  }

  // GET /businesses — powers search/browse; filterable by city,
  // neighborhood, category (or categories — comma-separated, matches
  // ANY of them, used by thematic quick filters like "Nightlife"), and
  // text (name/category) per FR-2.1/FR-2.2.
  //
  // Only businesses with at least one APPROVED photo are returned here —
  // a business with no real photo yet either shows a placeholder image
  // that misrepresents it, or a broken image entirely. Rather than
  // either, it simply doesn't appear in
  // public discovery until the owner adds one; it's still fully visible
  // to the owner themselves via the dashboard. See applyListingFilters()
  // below for the exact check.
  //
  // profileViews/savesCount are intentionally stripped from every result
  // here — those are owner-facing metrics (visible on the Business Owner
  // Surface via findOne() when the requester IS the owner), not public
  // browse data. Ratings are attached instead, since that's what the
  // card actually needs to display.
  async findAll(params: {
    city?: string;
    neighborhood?: string;
    category?: string;
    categories?: string;
    q?: string;
  }) {
    const qb = this.businesses.createQueryBuilder('b');
    this.applyListingFilters(qb, params);
    // Premium's "priority search placement" — Premium businesses sort
    // first, then Featured (GROWTH), then Starter, and createdAt DESC
    // breaks ties within each tier (the previous, and only, ordering).
    // A raw CASE expression rather than a second query/sort pass, since
    // this needs to combine with take(50) at the DB level, not paginate
    // then re-sort in memory.
    qb.orderBy(`CASE b.tier WHEN 'PREMIUM' THEN 0 WHEN 'GROWTH' THEN 1 ELSE 2 END`, 'ASC')
      .addOrderBy('b.createdAt', 'DESC')
      .take(50);
    const results = await qb.getMany();
    return this.attachRatingsAndStripMetrics(results);
  }

  // GET /businesses/:id — records a view event (async, swept into
  // profileViews by the usage sweep) rather than incrementing live.
  // profileViews/savesCount only appear in the response when the
  // requester is the business's own owner; everyone else sees the
  // business without those two fields.
  async findOne(id: string, requestingUserId?: string) {
    const business = await this.businesses.findOne({
      where: { id },
      relations: ['media', 'reviews', 'experiences'],
    });
    if (!business) {
      throw new NotFoundException('Business not found.');
    }
    return this.finishFindOne(business, requestingUserId);
  }

  // GET /:city/:slug — the permanent public URL (Val, Sep 2026 SEO
  // spec, Section 1). Case-insensitive on the city segment since a
  // typed/copied URL shouldn't 404 just over casing, but the slug
  // itself stays exact — slugs are already lowercase by construction
  // (see generateUniqueSlug), so there's no legitimate case variant of
  // a real slug to accept.
  async findBySlug(city: string, slug: string, requestingUserId?: string) {
    const business = await this.businesses.findOne({
      where: { city: ILike(city), slug },
      relations: ['media', 'reviews', 'experiences'],
    });
    if (!business) {
      throw new NotFoundException('Business not found.');
    }
    return this.finishFindOne(business, requestingUserId);
  }

  private async finishFindOne(business: Business, requestingUserId?: string) {
    // A business owner browsing their own listing doesn't count as a
    // real view — only skip if we KNOW this requester is the owner;
    // anonymous visitors and any other signed-in user still always
    // count (Val, Sep 2026).
    if (business.ownerId !== requestingUserId) {
      this.usage.queueEvent(business.id, 'view');
    }

    const [withRating] = await this.attachRatingsAndStripMetrics([business], {
      keepMetricsFor: requestingUserId,
    });
    return withRating;
  }

  // GET /businesses/:id/experiences/history — permanent Hosting History
  // (FR-9.4), regardless of expiry state.
  // GET /businesses/:id/experiences/history — public. Drafts never
  // appear here (Val, Sep 2026's draft feature) — this is what the
  // public business page's Upcoming/Past Experiences tabs read from.
  async getHostingHistory(id: string) {
    const business = await this.businesses.findOne({ where: { id } });
    if (!business) {
      throw new NotFoundException('Business not found.');
    }
    const rows = await this.experiences.find({
      where: { businessId: id, isDraft: false },
      order: { startsAt: 'DESC' },
    });
    return rows.map((e) => withBudgetFallback(e, business));
  }

  // GET /businesses/:id/experiences/history/manage — owner-only,
  // includes drafts. What ExperienceManager (the dashboard) reads from
  // instead, so an owner can see and finish a draft they started
  // earlier.
  async getHostingHistoryForOwner(id: string, ownerId: string) {
    const business = await this.businesses.findOne({ where: { id } });
    if (!business) {
      throw new NotFoundException('Business not found.');
    }
    if (business.ownerId !== ownerId) {
      throw new ForbiddenException('You do not own this business.');
    }
    const rows = await this.experiences.find({
      where: { businessId: id },
      order: { startsAt: 'DESC' },
    });
    return rows.map((e) => withBudgetFallback(e, business));
  }

  // PUT /businesses/:id — only the owning Business Account may edit its
  // own profile.
  async update(id: string, userId: string, dto: UpdateBusinessDto) {
    const business = await this.businesses.findOne({ where: { id } });
    if (!business) {
      throw new NotFoundException('Business not found.');
    }
    if (business.ownerId !== userId) {
      throw new ForbiddenException('You do not own this business.');
    }
    if (dto.categories) {
      const maxCategories = await this.getMaxCategories();
      if (dto.categories.length > maxCategories) {
        throw new BadRequestException(`A business can have at most ${maxCategories} categories.`);
      }
    }
    // Val, Sep 2026: only Venue <-> Experience Host is a real toggle —
    // Made in Kenya has its own approval-gated creation flow and
    // shouldn't be switched into or out of casually via a profile
    // edit. Existing type-specific fields (amenities, hours, etc.) are
    // deliberately left as-is on switch rather than cleared — they
    // just stop being shown/used for the new type, so switching back
    // later doesn't lose anything.
    if (dto.type && dto.type !== business.type) {
      const TOGGLABLE = [BusinessType.VENUE, BusinessType.EXPERIENCE_HOST];
      if (!TOGGLABLE.includes(business.type) || !TOGGLABLE.includes(dto.type)) {
        throw new BadRequestException('Only switching between Venue and Experience Host is supported here.');
      }
    }
    Object.assign(business, dto);
    return this.businesses.save(business);
  }

  // PATCH /businesses/:id/cover-photo — lets an owner pick which of
  // their own approved photos leads their card/homepage thumbnail,
  // instead of always defaulting to whichever photo happened to be
  // uploaded first.
  async setCoverPhoto(id: string, userId: string, dto: SetCoverPhotoDto) {
    const business = await this.businesses.findOne({ where: { id } });
    if (!business) {
      throw new NotFoundException('Business not found.');
    }
    if (business.ownerId !== userId) {
      throw new ForbiddenException('You do not own this business.');
    }

    if (dto.mediaId) {
      const media = await this.media.findOne({ where: { id: dto.mediaId, businessId: id } });
      if (!media) {
        throw new NotFoundException('Photo not found on this business.');
      }
      if (media.type !== MediaType.PHOTO || media.status !== MediaStatus.APPROVED) {
        throw new ForbiddenException('Only an approved photo can be set as the cover.');
      }
      business.coverMediaId = media.id;
    } else {
      // Explicit reset back to the default (oldest approved photo).
      business.coverMediaId = null;
    }

    await this.businesses.save(business);
    return { coverMediaId: business.coverMediaId };
  }

  // DELETE /businesses/:id — lets an owner close their Business Account
  // while keeping their underlying User account intact (role reverts to
  // REGISTERED so they keep full guest/registered-user access — saving,
  // reviewing, browsing — just without a business attached). Cascades
  // remove the business's own media/experiences/reviews-received/
  // bookmarks-of-it/payment history; nothing about the owner's personal
  // account (their own reviews written elsewhere, their bookmarks of
  // OTHER businesses) is touched.
  async remove(id: string, userId: string) {
    const business = await this.businesses.findOne({ where: { id } });
    if (!business) {
      throw new NotFoundException('Business not found.');
    }
    if (business.ownerId !== userId) {
      throw new ForbiddenException('You do not own this business.');
    }
    if (business.isOfficial) {
      throw new ForbiddenException('The official Spotly account cannot be deleted.');
    }
    await this.businesses.remove(business);
    // Same reasoning as create() above — never touches an existing
    // ADMIN's role. Only a genuine BUSINESS_OWNER reverts to REGISTERED
    // here.
    const owner = await this.users.findOne({ where: { id: userId } });
    if (owner && owner.role !== UserRole.ADMIN) {
      await this.users.update(userId, { role: UserRole.REGISTERED });
    }
    return { deleted: true };
  }

  recordSave(businessId: string) {
    this.usage.queueEvent(businessId, 'save');
  }

  // POST /businesses/:id/share — fired by the frontend's share button
  // (Val, Sep 2026: "add shares on that row"). Public, no auth — anyone
  // can trigger the native share sheet without being signed in, so
  // tracking it can't require auth either. Doesn't verify the business
  // exists first; an invalid id just silently records nothing useful,
  // which is fine — this is a lightweight engagement counter, not a
  // security-sensitive write.
  recordShare(businessId: string) {
    this.usage.queueEvent(businessId, 'share');
  }

  // Shared by findAll() and HomeService's rails — keeps the "must have
  // an approved photo" + city/neighborhood/category/categories/q
  // filtering logic in exactly one place instead of drifting apart.
  applyListingFilters(
    qb: ReturnType<Repository<Business>['createQueryBuilder']>,
    params: {
      city?: string;
      neighborhood?: string;
      category?: string;
      categories?: string;
      q?: string;
      },
  ) {
    // Discoverability is judged differently per business type (Val,
    // Sep 2026): a Venue needs one approved business photo; a Made in
    // Kenya catalogue needs five, a higher bar than a venue/experience
    // card; an Experience Host needs neither — it gets discovered
    // through its experience listings instead ("they get discovered
    // through their events listing"), so the bar is at least one
    // experience that itself has at least one photo. Experience images
    // aren't quality-gated/approved the way business media is (see the
    // Experience entity — just a plain images array), so "has one" is
    // the right bar here, not "has one approved one."
    qb.andWhere(`
      CASE
        WHEN b.type = 'MADE_IN_KENYA' THEN
          (SELECT COUNT(*) FROM media m WHERE m."businessId" = b.id AND m.status = 'APPROVED' AND m.type = 'PHOTO') >= 5
        WHEN b.type = 'EXPERIENCE_HOST' THEN
          -- Val, Sep 2026: "they don't have to upload photos" — the
          -- earlier "at least one experience with a photo" bar is
          -- gone; publishing any real (non-draft) experience at all is
          -- enough. They're also excluded from Spot It/Popular (see
          -- home.service.ts's baseQb) precisely because they may have
          -- no photo anywhere to show as a business card — Upcoming
          -- Experiences is their only discovery rail now.
          EXISTS (SELECT 1 FROM experiences e WHERE e."businessId" = b.id AND e."isDraft" = false)
        ELSE
          (SELECT COUNT(*) FROM media m WHERE m."businessId" = b.id AND m.status = 'APPROVED' AND m.type = 'PHOTO') >= 1
      END
    `);
    // Spotly's own account never appears as a listing.
    qb.andWhere('b."isOfficial" = false');
    // A Made in Kenya business awaiting or denied approval never shows
    // publicly — the approved-photo check above wouldn't even catch
    // this on its own, since a PENDING business can't have any photos
    // yet in the first place, but this is the explicit, correct gate
    // rather than relying on that as an accidental side effect (Val,
    // Sep 2026). Venue/Experience Host are unaffected — they default
    // to APPROVED and never touch this status.
    qb.andWhere(`b."approvalStatus" = 'APPROVED'`);
    // A suspension with no end date stays hidden until an admin lifts it
    // manually; one with an end date in the future stays hidden too, but
    // an expired one is treated as no longer suspended without needing a
    // scheduled job to flip the flag back — the WHERE clause itself is
    // always the source of truth for "is this actually still hidden."
    qb.andWhere(
      `(b."isSuspended" = false OR (b."suspendedUntil" IS NOT NULL AND b."suspendedUntil" < now()))`,
    );
    if (params.city) qb.andWhere('b.city = :city', { city: params.city });
    if (params.neighborhood) qb.andWhere('b.neighborhood = :n', { n: params.neighborhood });
    // `categories` is a text[] column now (a business can hold up to 5),
    // so a single-category filter checks array membership rather than
    // equality, and a multi-category filter (comma-separated, matching
    // ANY of them — used by thematic quick filters like "Nightlife")
    // checks for array overlap via the && operator.
    if (params.category) qb.andWhere(':c = ANY(b.categories)', { c: params.category });
    if (params.categories) {
      const list = params.categories
        .split(',')
        .map((c) => c.trim())
        .filter(Boolean);
      if (list.length > 0) qb.andWhere('b.categories && :cats', { cats: list });
    }
    if (params.q) {
      // Every word must match somewhere (name, category, neighborhood or
      // description), so "restaurants westlands" finds Restaurants in
      // Westlands. A trailing "s" is dropped so "restaurants" still matches
      // the category "Restaurant" (Val, Dec 2026).
      const words = params.q
        .toLowerCase()
        .split(/\s+/)
        .map((w) => w.replace(/[^\p{L}\p{N}]/gu, ''))
        .filter((w) => w.length >= 2 && !['in', 'at', 'on', 'near', 'the', 'of', 'and', 'for', 'to'].includes(w))
        .slice(0, 6);
      words.forEach((w, i) => {
        const stem = w.length > 3 && w.endsWith('s') ? w.slice(0, -1) : w;
        const key = `qw${i}`;
        qb.andWhere(
          `(b.name ILIKE :${key} OR b.neighborhood ILIKE :${key} OR b.description ILIKE :${key} OR EXISTS (SELECT 1 FROM unnest(b.categories) cat WHERE cat ILIKE :${key}))`,
          { [key]: `%${stem}%` },
        );
      });
    }
    return qb;
  }

  // Attaches averageRating/reviewCount to each business (single grouped
  // query, not N+1), and strips profileViews/savesCount unless
  // `keepMetricsFor` matches the business's own owner. Public because
  // HomeService's rails need the exact same treatment as findAll() — no
  // reason to duplicate this logic there.
  async attachRatingsAndStripMetrics(
    businesses: Business[],
    opts: { keepMetricsFor?: string } = {},
  ): Promise<Array<Business & { averageRating: number; reviewCount: number }>> {
    if (businesses.length === 0) return [];
    const ids = businesses.map((b) => b.id);
    const rows: Array<{ businessid: string; avg: string; count: string }> = await this.businesses.manager.query(
      `SELECT "businessId" as businessid, AVG(rating)::float as avg, COUNT(*)::int as count
       FROM reviews WHERE "businessId" = ANY($1) GROUP BY "businessId"`,
      [ids],
    );
    const ratingsById = new Map(rows.map((r) => [r.businessid, { avg: Number(r.avg), count: Number(r.count) }]));

    // Cards need a real photo when one exists (falling back to a
    // category placeholder otherwise) — this was previously never
    // loaded on list queries at all, so every card silently showed its
    // placeholder even when the business had a real approved photo.
    // Fetched as a separate query rather than a JOIN on the main query
    // builder, since a JOIN here would multiply result rows for any
    // business with more than one approved photo and corrupt the
    // take()/pagination — same reasoning as the ratings query above.
    //
    // Includes both PHOTO and VIDEO (not just photo, despite the
    // original comment/name above) — this same query result also
    // becomes business.media on the single-business detail page below,
    // and a visitor who isn't the owner still needs to see an approved
    // video there. resolveBusinessPhotoUrl() on the frontend is what's
    // actually responsible for picking a PHOTO specifically when a card
    // needs one thumbnail; this query just needs to not withhold real,
    // approved content from anyone allowed to see it.
    const mediaRows: Array<{ id: string; businessid: string; url: string; status: string; type: string }> =
      await this.businesses.manager.query(
        `SELECT id, "businessId" as businessid, url, status, type FROM media
         WHERE "businessId" = ANY($1) AND status = 'APPROVED'
         ORDER BY "createdAt" ASC`,
        [ids],
      );
    const mediaById = new Map<string, Array<{ id: string; url: string; status: string; type: string }>>();
    for (const row of mediaRows) {
      const list = mediaById.get(row.businessid) ?? [];
      list.push({ id: row.id, url: row.url, status: row.status, type: row.type });
      mediaById.set(row.businessid, list);
    }

    // The public-facing media above only ever includes APPROVED photos
    // — correct for cards/browse, but it means an owner looking at their
    // OWN dashboard would never see a FLAGGED photo (e.g. wrongly
    // caught by the duplicate-hash check) at all, with no way to review
    // or delete it. For the specific business the requester owns, fetch
    // and use ALL of its media regardless of status instead.
    const ownedBusinessId = opts.keepMetricsFor
      ? businesses.find((b) => b.ownerId === opts.keepMetricsFor)?.id
      : undefined;
    if (ownedBusinessId) {
      const allMediaRows: Array<{ id: string; url: string; status: string; type: string }> =
        await this.businesses.manager.query(
          `SELECT id, url, status, type FROM media WHERE "businessId" = $1 ORDER BY "createdAt" ASC`,
          [ownedBusinessId],
        );
      mediaById.set(
        ownedBusinessId,
        allMediaRows.map((r) => ({ id: r.id, url: r.url, status: r.status, type: r.type })),
      );
    }

    return businesses.map((b) => {
      const rating = ratingsById.get(b.id);
      let media = mediaById.get(b.id) ?? [];
      // Owner-chosen cover photo goes first, so every consumer of this
      // media array (BusinessCard's resolveBusinessPhotoUrl, the
      // homepage rails, the business detail page's gallery) picks it up
      // automatically without each needing its own cover-aware logic —
      // they already all take "the first approved PHOTO in the array."
      // Falls back to natural createdAt-ASC order (oldest/first-uploaded
      // first) when no cover is set, or when the chosen cover is no
      // longer in this list (deleted, or unapproved since being chosen).
      if (b.coverMediaId) {
        const idx = media.findIndex((m) => m.id === b.coverMediaId);
        if (idx > 0) {
          media = [media[idx], ...media.slice(0, idx), ...media.slice(idx + 1)];
        }
      }
      const result: any = {
        ...b,
        media,
        averageRating: rating ? Number(rating.avg.toFixed(1)) : 0,
        reviewCount: rating ? rating.count : 0,
      };
      if (opts.keepMetricsFor !== b.ownerId) {
        delete result.profileViews;
        delete result.savesCount;
        delete result.sharesCount;
      }
      return result;
    });
  }
}
