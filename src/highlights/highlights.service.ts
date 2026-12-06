import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Highlight, HighlightLike, HighlightReport, HighlightStatus, HighlightView } from './entities/highlight.entity';
import { MediaType } from '../media/entities/media.entity';
import { Business } from '../business/entities/business.entity';
import { StorageService } from '../media/storage.service';

// Highlights are short on purpose: it keeps files small and the feed fast.
export const HIGHLIGHT_MAX_SECONDS = 30;
// A highlight stays on the feed this long, then drops off it. A shared
// link to it keeps working while it is approved.
export const HIGHLIGHT_FEED_DAYS = 30;
// New highlights per business per rolling 24 hours, so one host cannot flood the feed.
const MAX_PER_DAY = 3;
const MAX_CAPTION = 140;
// This many reports from different people hide a highlight until an
// admin looks at it.
const REPORTS_TO_HIDE = 3;
// A host may have this many highlights waiting for review at once.
const MAX_PENDING_PER_BUSINESS = 5;
const FEED_PAGE_DEFAULT = 10;
const FEED_PAGE_MAX = 20;

// Only highlights from listings that are currently visible to the public.
// Same rule as the public listings (BusinessService.applyListingFilters):
// an approved photo (5 for Made in Kenya), or a published experience for an
// Experience Host, plus approval and no active suspension. Spotly's own
// official account is always visible. A business that is not public yet
// cannot post highlights at all (Val, Dec 2026).
const VISIBLE_BUSINESS_SQL = `(b."isOfficial" = true OR CASE
    WHEN b.type = 'MADE_IN_KENYA' THEN (SELECT COUNT(*) FROM media m WHERE m."businessId" = b.id AND m.status = 'APPROVED' AND m.type = 'PHOTO') >= 5
    WHEN b.type = 'EXPERIENCE_HOST' THEN EXISTS (SELECT 1 FROM experiences e WHERE e."businessId" = b.id AND e."isDraft" = false)
    ELSE (SELECT COUNT(*) FROM media m WHERE m."businessId" = b.id AND m.status = 'APPROVED' AND m.type = 'PHOTO') >= 1
  END) AND b."approvalStatus" = 'APPROVED' AND (b."isSuspended" = false OR (b."suspendedUntil" IS NOT NULL AND b."suspendedUntil" < now()))`;

@Injectable()
export class HighlightsService {
  constructor(
    @InjectRepository(Highlight) private highlights: Repository<Highlight>,
    @InjectRepository(HighlightLike) private likes: Repository<HighlightLike>,
    @InjectRepository(HighlightView) private views: Repository<HighlightView>,
    @InjectRepository(HighlightReport) private reports: Repository<HighlightReport>,
    @InjectRepository(Business) private businesses: Repository<Business>,
    private storage: StorageService,
  ) {}

  // ---- Public feed --------------------------------------------------

  // Like counts are private to the business owner (Val, Dec 2026); everyone
  // else gets null and the app shows no number.
  private shape(r: any, likedIds: Set<string>, userId?: string) {
    return {
      id: r.id,
      videoUrl: r.videoUrl,
      posterUrl: this.posterFor(r.videoUrl),
      durationSeconds: r.durationSeconds,
      caption: r.caption,
      likeCount: userId && r.ownerId === userId ? r.likeCount : null,
      liked: likedIds.has(r.id),
      approvedAt: r.approvedAt,
      business: {
        id: r.businessId,
        name: r.businessName,
        slug: r.businessSlug,
        city: r.businessCity,
        neighborhood: r.businessNeighborhood,
        ownerId: r.ownerId,
        profilePhotoUrl: r.businessProfilePhoto,
        isOfficial: !!r.businessIsOfficial,
      },
    };
  }

  // Cloudinary can serve a still frame of any video by swapping the
  // extension; local-disk videos have no poster and the player shows the
  // first frame instead.
  private posterFor(videoUrl: string): string | null {
    if (!videoUrl || !videoUrl.includes('res.cloudinary.com')) return null;
    return videoUrl
      .replace('/video/upload/', '/video/upload/so_0,f_jpg,q_auto/')
      .replace(/\.(mp4|mov|webm)$/i, '.jpg');
  }

  private baseSelect(): string {
    return `SELECT h.id, h."businessId", h.caption, h."likeCount", h."approvedAt",
        h."videoUrl", h."durationSeconds",
        b.name AS "businessName", b.slug AS "businessSlug", b.city AS "businessCity",
        b.neighborhood AS "businessNeighborhood", b."ownerId", b."profilePhotoUrl" AS "businessProfilePhoto", b."isOfficial" AS "businessIsOfficial"
      FROM highlights h
      JOIN businesses b ON b.id = h."businessId"`;
  }

  private async likedSet(userId: string | undefined, ids: string[]): Promise<Set<string>> {
    if (!userId || ids.length === 0) return new Set();
    const rows = await this.likes
      .createQueryBuilder('l')
      .select('l."highlightId"', 'id')
      .where('l."userId" = :userId AND l."highlightId" IN (:...ids)', { userId, ids })
      .getRawMany();
    return new Set(rows.map((r) => r.id));
  }

  // GET /highlights, newest approved first. Cursor is "<approvedAt ISO>|<id>".
  // A host's own highlights are limited to two in a row so one very active
  // host cannot fill the whole feed.
  async feed(userId: string | undefined, limitRaw?: number, cursor?: string, businessId?: string, excludeRaw?: string) {
    const limit = Math.min(Math.max(Number(limitRaw) || FEED_PAGE_DEFAULT, 1), FEED_PAGE_MAX);
    const params: any[] = [];
    const where: string[] = [
      `h.status = 'APPROVED'`,
      `h."approvedAt" > now() - interval '${HIGHLIGHT_FEED_DAYS} days'`,
      VISIBLE_BUSINESS_SQL,
    ];
    if (businessId) {
      params.push(businessId);
      where.push(`h."businessId" = $${params.length}`);
    }
    // Highlights this viewer already watched in an earlier session (the app
    // sends them), so reopening the tab shows a fresh feed (Val, Dec 2026).
    const exclude = (excludeRaw || '')
      .split(',')
      .map((x) => x.trim())
      .filter((x) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(x))
      .slice(0, 300);
    if (exclude.length) {
      params.push(exclude);
      where.push(`h.id <> ALL($${params.length}::uuid[])`);
    }
    // Signed-in viewers: what they watched on any device is skipped.
    let returning = exclude.length > 0;
    if (userId) {
      params.push(userId);
      where.push(`NOT EXISTS (SELECT 1 FROM highlight_views v WHERE v."highlightId" = h.id AND v."userId" = $${params.length}::uuid)`);
      returning = returning || (await this.views.count({ where: { userId } })) > 0;
    }
    // A brand new viewer starts with Spotly's first two highlights (Val,
    // Dec 2026). They are exempt from the 30 day window so the welcome pair
    // stays available, and they are taken out of the normal list below.
    let welcome: any[] = [];
    if (!cursor && !businessId && !returning) {
      welcome = await this.highlights.query(
        `${this.baseSelect()} WHERE h.status = 'APPROVED' AND b."isOfficial" = true AND ${VISIBLE_BUSINESS_SQL}
         ORDER BY h."createdAt" ASC, h.id ASC LIMIT 2`,
      );
      if (welcome.length) {
        params.push(welcome.map((w) => w.id));
        where.push(`h.id <> ALL($${params.length}::uuid[])`);
      }
    }
    if (cursor) {
      const [at, id] = cursor.split('|');
      const d = new Date(at);
      if (!id || isNaN(d.getTime())) throw new BadRequestException('Invalid cursor.');
      params.push(d.toISOString(), id);
      where.push(`(h."approvedAt", h.id) < ($${params.length - 1}::timestamptz, $${params.length}::uuid)`);
    }
    params.push(limit + 1);
    const rows: any[] = await this.highlights.query(
      `${this.baseSelect()} WHERE ${where.join(' AND ')}
       ORDER BY h."approvedAt" DESC, h.id DESC LIMIT $${params.length}`,
      params,
    );
    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    const all = [...welcome, ...page];
    const liked = await this.likedSet(userId, all.map((r) => r.id));
    const last = page[page.length - 1];
    return {
      items: all.map((r) => this.shape(r, liked, userId)),
      nextCursor: hasMore && last ? `${new Date(last.approvedAt).toISOString()}|${last.id}` : null,
      returning,
    };
  }

  // The app reports highlights the signed-in viewer has watched.
  async markViewed(userId: string, idsRaw: string[]) {
    const ids = (Array.isArray(idsRaw) ? idsRaw : [])
      .filter((x) => typeof x === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(x))
      .slice(0, 300);
    if (!ids.length) return { saved: 0 };
    await this.highlights.query(
      `INSERT INTO highlight_views ("highlightId", "userId")
       SELECT h.id, $2::uuid FROM highlights h WHERE h.id = ANY($1::uuid[])
       ON CONFLICT DO NOTHING`,
      [ids, userId],
    );
    return { saved: ids.length };
  }

  // "Watch again": forget what this viewer has seen.
  async clearViews(userId: string) {
    await this.views.delete({ userId });
    return { cleared: true };
  }

  // GET /highlights/:id, used to open a specific highlight (rail tap,
  // shared link). Hidden or unapproved highlights are a plain 404.
  async getOne(id: string, userId?: string) {
    const rows: any[] = await this.highlights.query(
      `${this.baseSelect()} WHERE h.id = $1 AND h.status = 'APPROVED' AND ${VISIBLE_BUSINESS_SQL}`,
      [id],
    );
    if (!rows[0]) throw new NotFoundException('Highlight not found.');
    const liked = await this.likedSet(userId, [id]);
    return this.shape(rows[0], liked, userId);
  }

  // ---- Likes and reports -------------------------------------------

  private async requireApproved(id: string): Promise<Highlight> {
    const h = await this.highlights.findOne({ where: { id } });
    if (!h || h.status !== HighlightStatus.APPROVED) throw new NotFoundException('Highlight not found.');
    return h;
  }

  // Idempotent: liking twice leaves it liked. The unique index plus
  // ON CONFLICT keeps the counter exact even with double taps.
  async like(id: string, userId: string) {
    await this.requireApproved(id);
    const inserted: any[] = await this.likes.query(
      `INSERT INTO highlight_likes ("highlightId", "userId") VALUES ($1, $2) ON CONFLICT ("highlightId", "userId") DO NOTHING RETURNING id`,
      [id, userId],
    );
    if (inserted.length > 0) {
      await this.highlights.increment({ id }, 'likeCount', 1);
    }
    return { liked: true };
  }

  async unlike(id: string, userId: string) {
    const deleted: any[] = await this.likes.query(
      `DELETE FROM highlight_likes WHERE "highlightId" = $1 AND "userId" = $2 RETURNING id`,
      [id, userId],
    );
    if (deleted.length > 0) {
      await this.highlights.query(`UPDATE highlights SET "likeCount" = GREATEST("likeCount" - 1, 0) WHERE id = $1`, [id]);
    }
    return { liked: false };
  }

  async report(id: string, userId: string, reason?: string) {
    const h = await this.requireApproved(id);
    const business = await this.businesses.findOne({ where: { id: h.businessId } });
    if (business?.ownerId === userId) throw new ForbiddenException('You cannot report your own highlight.');
    const inserted: any[] = await this.reports.query(
      `INSERT INTO highlight_reports ("highlightId", "userId", reason) VALUES ($1, $2, $3) ON CONFLICT ("highlightId", "userId") DO NOTHING RETURNING id`,
      [id, userId, (reason ?? '').trim().slice(0, 300) || null],
    );
    if (inserted.length > 0) {
      await this.highlights.increment({ id }, 'reportCount', 1);
      const fresh = await this.highlights.findOne({ where: { id } });
      if (fresh && fresh.reportCount >= REPORTS_TO_HIDE && fresh.status === HighlightStatus.APPROVED) {
        await this.highlights.update(id, { status: HighlightStatus.REPORTED });
      }
    }
    return { reported: true };
  }

  // ---- Host side ----------------------------------------------------

  private async ownedBusiness(businessId: string, userId: string): Promise<Business> {
    const business = await this.businesses.findOne({ where: { id: businessId } });
    if (!business) throw new NotFoundException('Business not found.');
    if (business.ownerId !== userId) throw new ForbiddenException('You do not own this business.');
    return business;
  }

  // Step 1 of posting: the browser asks where to upload the video to.
  // Same Cloudinary signing as gallery videos, but no gallery slot is used.
  // True once the business is visible to the public.
  async canPost(businessId: string, userId: string): Promise<{ canPost: boolean }> {
    await this.ownedBusiness(businessId, userId);
    const rows: any[] = await this.highlights.query(
      `SELECT 1 FROM businesses b WHERE b.id = $1 AND ${VISIBLE_BUSINESS_SQL}`,
      [businessId],
    );
    return { canPost: rows.length > 0 };
  }

  private async assertCanPost(businessId: string, userId: string) {
    if (!(await this.canPost(businessId, userId)).canPost) {
      throw new ForbiddenException('Highlights unlock once your business is visible to the public.');
    }
  }

  async uploadUrl(businessId: string, userId: string, ext: string) {
    await this.assertCanPost(businessId, userId);
    const safeExt = (ext || 'mp4').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 5) || 'mp4';
    const result: any = this.storage.getPresignedUploadUrl(businessId, safeExt, MediaType.VIDEO);
    if (!result.signedUpload) {
      throw new BadRequestException('Video uploads need Cloudinary to be set up on this server.');
    }
    return result;
  }

  // Step 2: the video is already in storage; save the Highlight. There is
  // no review step: it goes live straight away. Reports (3 hide it) and
  // the admin Remove button are the safety net.
  async create(businessId: string, userId: string, dto: { url: string; storageKey: string; durationSeconds: number; caption?: string }) {
    await this.assertCanPost(businessId, userId);
    const discard = async (msg: string): Promise<never> => {
      if (dto.storageKey?.startsWith(`businesses/${businessId}/`)) await this.storage.deleteObject(dto.storageKey).catch(() => {});
      throw new BadRequestException(msg);
    };
    if (!dto.storageKey?.startsWith(`businesses/${businessId}/`) || !dto.url?.includes(dto.storageKey.replace(/\.[a-z0-9]+$/i, ''))) {
      throw new BadRequestException('That upload could not be verified. Please try again.');
    }
    const duration = Math.round(Number(dto.durationSeconds));
    if (!duration || duration < 1) return discard('We could not read that video. Please try another.');
    if (duration > HIGHLIGHT_MAX_SECONDS) {
      return discard(`Highlights can be up to ${HIGHLIGHT_MAX_SECONDS} seconds. This video is ${duration}s.`);
    }
    const recent = await this.highlights
      .createQueryBuilder('h')
      .where('h."businessId" = :businessId AND h."createdAt" > now() - interval \'24 hours\' AND h.status <> :removed', {
        businessId,
        removed: HighlightStatus.REMOVED,
      })
      .getCount();
    if (recent >= MAX_PER_DAY) {
      return discard(`You can add up to ${MAX_PER_DAY} highlights a day. Please try again tomorrow.`);
    }
    const caption = (dto.caption ?? '').trim().slice(0, MAX_CAPTION) || null;
    return this.highlights.save(
      this.highlights.create({
        businessId,
        videoUrl: dto.url,
        storageKey: dto.storageKey,
        durationSeconds: duration,
        caption,
        status: HighlightStatus.APPROVED,
        approvedAt: new Date(),
      }),
    );
  }

  // GET /businesses/:id/highlights, the host's own, with review status.
  async listForBusiness(businessId: string, userId: string) {
    await this.ownedBusiness(businessId, userId);
    const rows: any[] = await this.highlights.query(
      `SELECT h.id, h.caption, h.status, h."rejectReason", h."likeCount", h."createdAt", h."videoUrl",
              (h.status = 'APPROVED' AND h."approvedAt" <= now() - interval '${HIGHLIGHT_FEED_DAYS} days') AS "expired"
       FROM highlights h
       WHERE h."businessId" = $1 AND h.status <> 'REMOVED' ORDER BY h."createdAt" DESC`,
      [businessId],
    );
    return rows.map((r) => ({ ...r, posterUrl: this.posterFor(r.videoUrl) }));
  }

  // DELETE /highlights/:id, takes it off the feed; the video stays in the gallery.
  async removeOwn(id: string, userId: string) {
    const h = await this.highlights.findOne({ where: { id } });
    if (!h) throw new NotFoundException('Highlight not found.');
    await this.ownedBusiness(h.businessId, userId);
    await this.highlights.update(id, { status: HighlightStatus.REMOVED });
    // The owner chose to delete it, so free the storage too.
    await this.storage.deleteObject(h.storageKey).catch(() => {});
    return { removed: true };
  }

  // ---- Admin --------------------------------------------------------

  async adminList(status: HighlightStatus = HighlightStatus.PENDING) {
    const rows: any[] = await this.highlights.query(
      `SELECT h.id, h."businessId", h.caption, h.status, h."rejectReason", h."likeCount", h."reportCount", h."createdAt",
              h."videoUrl", h."durationSeconds", b.name AS "businessName", b.city AS "businessCity",
              (SELECT string_agg(r.reason, ' | ') FROM highlight_reports r WHERE r."highlightId" = h.id AND r.reason IS NOT NULL) AS "reportReasons"
       FROM highlights h JOIN businesses b ON b.id = h."businessId"
       WHERE h.status = $1 ORDER BY h."createdAt" ASC LIMIT 200`,
      [status],
    );
    return rows.map((r) => ({ ...r, posterUrl: this.posterFor(r.videoUrl) }));
  }

  async adminCounts() {
    const rows: Array<{ status: string; n: number }> = await this.highlights.query(
      `SELECT status, count(*)::int AS n FROM highlights GROUP BY status`,
    );
    const out: Record<string, number> = { PENDING: 0, APPROVED: 0, REJECTED: 0, REPORTED: 0, REMOVED: 0 };
    rows.forEach((r) => (out[r.status] = r.n));
    return out;
  }

  private async adminGet(id: string): Promise<Highlight> {
    const h = await this.highlights.findOne({ where: { id } });
    if (!h) throw new NotFoundException('Highlight not found.');
    return h;
  }

  async approve(id: string) {
    const h = await this.adminGet(id);
    h.status = HighlightStatus.APPROVED;
    h.rejectReason = null;
    // Keep the original approval time when a reported highlight is cleared,
    // so it returns to its old place in the feed.
    h.approvedAt = h.approvedAt ?? new Date();
    h.reportCount = 0;
    await this.reports.delete({ highlightId: id });
    return this.highlights.save(h);
  }

  async reject(id: string, reason?: string) {
    const h = await this.adminGet(id);
    h.status = HighlightStatus.REJECTED;
    h.rejectReason = (reason ?? '').trim().slice(0, 200) || 'This video did not meet the Highlights guidelines.';
    return this.highlights.save(h);
  }

  async adminRemove(id: string) {
    const h = await this.adminGet(id);
    h.status = HighlightStatus.REMOVED;
    return this.highlights.save(h);
  }
}
