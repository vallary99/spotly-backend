import { ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Experience } from '../experience/entities/experience.entity';
import { Business } from '../business/entities/business.entity';
import { Media } from '../media/entities/media.entity';
import { EmailSendLog } from '../email/entities/email-send-log.entity';
import { EmailService } from '../email/email.service';
import { SystemConfigService } from '../config/system-config.service';

const DAY = 24 * 60 * 60 * 1000;
// A reminder flow ends this many days after the event.
const FLOW_DAYS = 14;
// After this many events in a row with no highlights, a warning starts.
const MISSED_BEFORE_WARNING = 3;
const WARNING_DEADLINE_DAYS = 7;
const FINAL_WARNING_DAYS_BEFORE = 2;
// No more than one automatic email per host in this window (the flow
// shares the budget with the welcome, gallery-nudge and trial emails).
const FREQUENCY_CAP_DAYS = 3;
// Reminders only go out in a sensible local-time window.
const SEND_HOUR_FROM = 9;
const SEND_HOUR_TO = 18;
// Don't nudge a host who has an event about to start.
const UPCOMING_EVENT_SKIP_DAYS = 3;
// "We didn't take photos" can be used this many times in a rolling window
// before the host has to add something instead.
const DISMISSALS_ALLOWED = 2;
const DISMISSAL_WINDOW_DAYS = 90;

const END_EXPR = 'COALESCE(e."endsAt", e."startsAt")';

// Post-event host flow (Val, Nov 2026). A "highlight" is any gallery
// upload made after the event ended (an upload counts as soon as it's
// submitted, even if moderation later rejects it, since the host did
// their part). One upload after several events covers all of them.
//
// Everything is derived from timestamps and re-checked each run, and the
// pause is also re-checked lazily at publish time, so none of it depends
// on a scheduler hitting an exact moment. Only events that ended after
// the flow first ran count, so deploying this never penalises or emails
// anyone about the past.
@Injectable()
export class RecapService {
  private readonly logger = new Logger(RecapService.name);

  constructor(
    @InjectRepository(Experience) private experiences: Repository<Experience>,
    @InjectRepository(Business) private businesses: Repository<Business>,
    @InjectRepository(Media) private media: Repository<Media>,
    @InjectRepository(EmailSendLog) private sendLogs: Repository<EmailSendLog>,
    private email: EmailService,
    private systemConfig: SystemConfigService,
    private config: ConfigService,
  ) {}

  private async flowStart(): Promise<Date> {
    const raw = await this.systemConfig.get('recapFlowStartedAt');
    const existing = raw ? new Date(raw) : null;
    if (existing && !isNaN(existing.getTime())) return existing;
    const now = new Date();
    await this.systemConfig.set('recapFlowStartedAt', now.toISOString());
    return now;
  }

  private frontendUrl(): string {
    return (this.config.get<string>('FRONTEND_URL') || 'https://spotly.co.ke').replace(/\/$/, '');
  }

  private async lastMediaAt(businessId: string): Promise<Date | null> {
    // A gallery upload or a posted highlight both count as "added
    // something", so a host who posts a Highlights video is covered.
    const rows = await this.media.query(
      `SELECT GREATEST(
         (SELECT max(m."createdAt") FROM media m WHERE m."businessId" = $1),
         (SELECT max(h."createdAt") FROM highlights h WHERE h."businessId" = $1 AND h.status <> 'REMOVED')
       ) AS max`,
      [businessId],
    );
    return rows?.[0]?.max ? new Date(rows[0].max) : null;
  }

  // Completed, non-draft events that finished more than FLOW_DAYS ago, after
  // the flow began, not dismissed, with no gallery upload since they ended.
  private async missedCount(businessId: string, since: Date): Promise<number> {
    const rows = await this.experiences.query(
      `SELECT count(*)::int AS n FROM experiences e
       WHERE e."businessId" = $1 AND e."isDraft" = false AND e."recapDismissedAt" IS NULL
         AND ${END_EXPR} < now() - ($2::int * interval '1 day')
         AND ${END_EXPR} > $3
         AND ${END_EXPR} >= COALESCE(GREATEST(
           (SELECT max(m."createdAt") FROM media m WHERE m."businessId" = e."businessId"),
           (SELECT max(h."createdAt") FROM highlights h WHERE h."businessId" = e."businessId" AND h.status <> 'REMOVED')
         ), '-infinity'::timestamptz)`,
      [businessId, FLOW_DAYS, since],
    );
    return rows?.[0]?.n ?? 0;
  }

  private nairobiHour(now: Date): number {
    return Number(new Intl.DateTimeFormat('en-GB', { hour: 'numeric', hourCycle: 'h23', timeZone: 'Africa/Nairobi' }).format(now));
  }

  private formatDate(d: Date): string {
    return d.toLocaleDateString('en-KE', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Africa/Nairobi' });
  }

  private async recentlyEmailed(email: string): Promise<boolean> {
    const n = await this.sendLogs
      .createQueryBuilder('l')
      .where('l."recipientEmail" = :email', { email })
      .andWhere('l."sentByAdminId" IS NULL')
      .andWhere('l."createdAt" > :since', { since: new Date(Date.now() - FREQUENCY_CAP_DAYS * DAY) })
      .getCount();
    return n > 0;
  }

  private async hasUpcomingEvent(businessId: string): Promise<boolean> {
    const n = await this.experiences
      .createQueryBuilder('e')
      .where('e."businessId" = :businessId', { businessId })
      .andWhere('e."isDraft" = false AND e."isExpired" = false')
      .andWhere('e."startsAt" > now() AND e."startsAt" < :until', { until: new Date(Date.now() + UPCOMING_EVENT_SKIP_DAYS * DAY) })
      .getCount();
    return n > 0;
  }

  private vars(business: Business, eventName: string, extra: Record<string, string> = {}) {
    const base = this.frontendUrl();
    return {
      hostName: business.owner?.name || 'there',
      eventName,
      businessName: business.name,
      dashboardLink: `${base}/dashboard`,
      uploadLink: `${base}/dashboard?recap=1`,
      deadlineDate: business.recapDeadlineAt ? this.formatDate(business.recapDeadlineAt) : '',
      ...extra,
    };
  }

  // ---- Hourly sweep -------------------------------------------------

  async sweep(): Promise<void> {
    const since = await this.flowStart();
    await this.sweepNudges(since);
    await this.sweepEscalation(since);
  }

  private async sweepNudges(since: Date) {
    const now = new Date();
    const events = await this.experiences
      .createQueryBuilder('e')
      .innerJoinAndSelect('e.business', 'b')
      .innerJoinAndSelect('b.owner', 'u')
      .where('e."isDraft" = false AND e."recapDismissedAt" IS NULL AND e."recapNudgeStage" < 4')
      .andWhere(`${END_EXPR} < :now AND ${END_EXPR} > :since`, { now, since })
      .getMany();

    const byBusiness = new Map<string, Experience[]>();
    for (const e of events) byBusiness.set(e.businessId, [...(byBusiness.get(e.businessId) ?? []), e]);

    for (const [businessId, list] of byBusiness) {
      try {
        await this.nudgeBusiness(businessId, list, now);
      } catch (err) {
        this.logger.error(`Recap nudge failed for business ${businessId}: ${(err as Error).message}`);
      }
    }
  }

  private endOf(e: Experience): Date {
    return (e.endsAt ?? e.startsAt) as Date;
  }

  private async nudgeBusiness(businessId: string, list: Experience[], now: Date) {
    list.sort((a, b) => this.endOf(b).getTime() - this.endOf(a).getTime());
    const business = list[0].business;
    const lastMedia = await this.lastMediaAt(businessId);

    const done = list.filter((e) => lastMedia && lastMedia.getTime() > this.endOf(e).getTime());
    const open = list.filter((e) => !done.includes(e));

    if (done.length) {
      const nudged = done.some((e) => e.recapNudgeStage >= 1);
      await this.experiences.update(done.map((e) => e.id), { recapNudgeStage: 5 });
      if (nudged && business.owner?.email) {
        await this.email.sendRecapEmail('RECAP_THANKS', business.owner.email, this.vars(business, done[0].title), business.id, business.name);
      }
    }
    if (!open.length) return;

    const latest = open[0];
    // Older unfinished events are folded into the latest one: one message
    // per host, about the most recent event.
    if (open.length > 1) {
      await this.experiences.update(open.slice(1).map((e) => e.id), { recapNudgeStage: 4 });
    }

    const ageDays = (now.getTime() - this.endOf(latest).getTime()) / DAY;
    if (ageDays >= FLOW_DAYS) {
      await this.experiences.update(latest.id, { recapNudgeStage: 4 });
      return;
    }

    const completed = await this.experiences
      .createQueryBuilder('e')
      .where('e."businessId" = :businessId AND e."isDraft" = false', { businessId })
      .andWhere(`${END_EXPR} < :now`, { now })
      .getCount();
    const isFirstEvent = completed === 1;

    let key: string | null = null;
    let nextStage = latest.recapNudgeStage;
    if (latest.recapNudgeStage === 0 && ageDays >= 1) {
      key = 'RECAP_REMINDER_1';
      nextStage = isFirstEvent ? 1 : 4; // later events get one reminder only
    } else if (latest.recapNudgeStage === 1 && ageDays >= 5 && isFirstEvent) {
      key = 'RECAP_REMINDER_2';
      nextStage = 2;
    } else if (latest.recapNudgeStage === 2 && ageDays >= 9 && isFirstEvent) {
      key = 'RECAP_HELP_OFFER';
      nextStage = 3;
    }
    if (!key || !business.owner?.email) return;

    const hour = this.nairobiHour(now);
    if (hour < SEND_HOUR_FROM || hour >= SEND_HOUR_TO) return;
    if (await this.recentlyEmailed(business.owner.email)) return;
    if (await this.hasUpcomingEvent(businessId)) return;

    await this.email.sendRecapEmail(key, business.owner.email, this.vars(business, latest.title), business.id, business.name);
    await this.experiences.update(latest.id, { recapNudgeStage: nextStage });
  }

  private async sweepEscalation(since: Date) {
    const rows: Array<{ id: string }> = await this.businesses.query(
      `SELECT b.id FROM businesses b WHERE b."publishPausedAt" IS NOT NULL OR b."recapWarningSentAt" IS NOT NULL
       UNION
       SELECT e."businessId" AS id FROM experiences e
       WHERE e."isDraft" = false AND e."recapDismissedAt" IS NULL
         AND ${END_EXPR} < now() - ($1::int * interval '1 day') AND ${END_EXPR} > $2
       GROUP BY e."businessId" HAVING count(*) >= $3`,
      [FLOW_DAYS, since, MISSED_BEFORE_WARNING],
    );
    for (const { id } of rows) {
      try {
        await this.escalate(id, since);
      } catch (err) {
        this.logger.error(`Recap escalation failed for business ${id}: ${(err as Error).message}`);
      }
    }
  }

  private async escalate(businessId: string, since: Date) {
    const business = await this.businesses.findOne({ where: { id: businessId }, relations: ['owner'] });
    if (!business) return;
    const to = business.owner?.email;
    const missed = await this.missedCount(businessId, since);
    const now = new Date();
    const lastTitle = await this.latestMissedTitle(businessId, since);

    if (missed < MISSED_BEFORE_WARNING) {
      await this.clearState(business, true);
      return;
    }
    if (business.publishPausedAt) return;

    if (!business.recapWarningSentAt) {
      business.recapWarningSentAt = now;
      business.recapDeadlineAt = new Date(now.getTime() + WARNING_DEADLINE_DAYS * DAY);
      await this.businesses.save(business);
      if (to) await this.email.sendRecapEmail('RECAP_WARNING', to, this.vars(business, lastTitle), business.id, business.name);
      return;
    }
    const deadline = business.recapDeadlineAt as Date;
    if (now >= deadline) {
      business.publishPausedAt = now;
      await this.businesses.save(business);
      if (to) await this.email.sendRecapEmail('RECAP_PUBLISH_PAUSED', to, this.vars(business, lastTitle), business.id, business.name);
    } else if (!business.recapFinalWarningSentAt && deadline.getTime() - now.getTime() <= FINAL_WARNING_DAYS_BEFORE * DAY) {
      business.recapFinalWarningSentAt = now;
      await this.businesses.save(business);
      if (to) await this.email.sendRecapEmail('RECAP_WARNING_FINAL', to, this.vars(business, lastTitle), business.id, business.name);
    }
  }

  private async latestMissedTitle(businessId: string, since: Date): Promise<string> {
    const rows = await this.experiences.query(
      `SELECT e.title FROM experiences e
       WHERE e."businessId" = $1 AND e."isDraft" = false AND ${END_EXPR} > $2 AND ${END_EXPR} < now()
       ORDER BY ${END_EXPR} DESC LIMIT 1`,
      [businessId, since],
    );
    return rows?.[0]?.title ?? 'your recent event';
  }

  // Clears the warning/pause. notify=true sends the "publishing is back on"
  // email, but only if publishing had actually been paused.
  private async clearState(business: Business, notify: boolean) {
    if (!business.recapWarningSentAt && !business.publishPausedAt && !business.recapDeadlineAt) return;
    const wasPaused = !!business.publishPausedAt;
    business.recapWarningSentAt = null;
    business.recapFinalWarningSentAt = null;
    business.recapDeadlineAt = null;
    business.publishPausedAt = null;
    await this.businesses.save(business);
    if (notify && wasPaused) {
      const owner = business.owner ?? (await this.businesses.findOne({ where: { id: business.id }, relations: ['owner'] }))?.owner;
      if (owner?.email) {
        await this.email.sendRecapEmail('RECAP_PUBLISH_RESTORED', owner.email, this.vars(business, ''), business.id, business.name);
      }
    }
  }

  // ---- Publish guard (called from ExperienceService) -----------------

  // Checked at the moment a host tries to publish, so a paused host who
  // adds a highlight is unblocked immediately instead of waiting up to an
  // hour for the sweep.
  async assertPublishAllowed(business: Business): Promise<void> {
    if (!business.publishPausedAt) return;
    const since = await this.flowStart();
    const missed = await this.missedCount(business.id, since);
    if (missed < MISSED_BEFORE_WARNING) {
      const full = await this.businesses.findOne({ where: { id: business.id }, relations: ['owner'] });
      if (full) await this.clearState(full, true);
      return;
    }
    throw new ForbiddenException(
      'Publishing new events is paused because we have not seen highlights from your recent events. Add one photo, video or written recap to your gallery and publishing opens again right away.',
    );
  }

  // ---- Host-facing API ----------------------------------------------

  private async getOwnedBusiness(businessId: string, userId: string): Promise<Business> {
    const business = await this.businesses.findOne({ where: { id: businessId } });
    if (!business) throw new NotFoundException('Business not found.');
    if (business.ownerId !== userId) throw new ForbiddenException('You do not own this business.');
    return business;
  }

  private async hostDismissalsInWindow(businessId: string): Promise<number> {
    const rows = await this.experiences.query(
      `SELECT count(*)::int AS n FROM experiences e
       WHERE e."businessId" = $1 AND e."recapDismissedByHost" = true
         AND e."recapDismissedAt" > now() - ($2::int * interval '1 day')`,
      [businessId, DISMISSAL_WINDOW_DAYS],
    );
    return rows?.[0]?.n ?? 0;
  }

  // Powers the dashboard card and banners.
  async status(businessId: string, userId: string) {
    const business = await this.getOwnedBusiness(businessId, userId);
    const since = await this.flowStart();
    const lastMedia = await this.lastMediaAt(businessId);

    const rows: Array<{ id: string; title: string; endedAt: Date }> = await this.experiences.query(
      `SELECT e.id, e.title, ${END_EXPR} AS "endedAt" FROM experiences e
       WHERE e."businessId" = $1 AND e."isDraft" = false AND e."recapDismissedAt" IS NULL
         AND ${END_EXPR} < now() AND ${END_EXPR} > $2 AND ${END_EXPR} > now() - interval '30 days'
       ORDER BY ${END_EXPR} DESC`,
      [businessId, since],
    );
    const pending = rows.filter((r) => !lastMedia || lastMedia.getTime() < new Date(r.endedAt).getTime());
    const missed = await this.missedCount(businessId, since);
    const used = await this.hostDismissalsInWindow(businessId);

    return {
      dismissalsLeft: Math.max(0, DISMISSALS_ALLOWED - used),
      event: pending[0] ? { id: pending[0].id, title: pending[0].title, endedAt: pending[0].endedAt } : null,
      warning:
        business.recapWarningSentAt && !business.publishPausedAt && business.recapDeadlineAt
          ? { deadlineAt: business.recapDeadlineAt, missed }
          : null,
      paused: !!business.publishPausedAt,
    };
  }

  // "We didn't take photos": takes the event out of the flow.
  async dismiss(experienceId: string, userId: string) {
    const experience = await this.experiences.findOne({ where: { id: experienceId }, relations: ['business'] });
    if (!experience) throw new NotFoundException('Experience not found.');
    if (experience.business.ownerId !== userId) throw new ForbiddenException('You do not own this experience.');
    if (experience.recapDismissedAt) return { dismissed: true, dismissalsLeft: 0 };
    const used = await this.hostDismissalsInWindow(experience.businessId);
    if (used >= DISMISSALS_ALLOWED) {
      throw new ForbiddenException(
        'You have used your skips for now. Please add a photo, a short video or a written recap to your gallery for this event.',
      );
    }
    await this.experiences.update(experienceId, { recapDismissedAt: new Date(), recapDismissedByHost: true });
    return { dismissed: true, dismissalsLeft: Math.max(0, DISMISSALS_ALLOWED - used - 1) };
  }

  // Admin override for an appeal ("reply to this email and we'll help").
  // Excuses the events that were counted against the host so the sweep
  // doesn't just re-warn them, and lifts any pause straight away.
  async adminReset(businessId: string) {
    const business = await this.businesses.findOne({ where: { id: businessId }, relations: ['owner'] });
    if (!business) throw new NotFoundException('Business not found.');
    await this.experiences.query(
      `UPDATE experiences e SET "recapDismissedAt" = now()
       WHERE e."businessId" = $1 AND e."isDraft" = false AND e."recapDismissedAt" IS NULL
         AND ${END_EXPR} < now()`,
      [businessId],
    );
    await this.clearState(business, true);
    return { reset: true };
  }
}
