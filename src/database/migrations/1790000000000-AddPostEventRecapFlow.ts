import { MigrationInterface, QueryRunner } from 'typeorm';
import { RECAP_TEMPLATES } from '../../email/recap-templates';

// Val, Nov 2026: post-event host flow. Hosts are nudged to add highlights
// after an event; hosts who repeatedly add none get a warning and then a
// pause on PUBLISHING NEW events only (never their profile or bookings).
export class AddPostEventRecapFlow1790000000000 implements MigrationInterface {
  name = 'AddPostEventRecapFlow1790000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "experiences" ADD "recapDismissedAt" TIMESTAMP WITH TIME ZONE`);
    await queryRunner.query(`ALTER TABLE "experiences" ADD "recapNudgeStage" smallint NOT NULL DEFAULT 0`);
    await queryRunner.query(`ALTER TABLE "businesses" ADD "recapWarningSentAt" TIMESTAMP WITH TIME ZONE`);
    await queryRunner.query(`ALTER TABLE "businesses" ADD "recapFinalWarningSentAt" TIMESTAMP WITH TIME ZONE`);
    await queryRunner.query(`ALTER TABLE "businesses" ADD "recapDeadlineAt" TIMESTAMP WITH TIME ZONE`);
    await queryRunner.query(`ALTER TABLE "businesses" ADD "publishPausedAt" TIMESTAMP WITH TIME ZONE`);
    for (const t of RECAP_TEMPLATES) {
      await queryRunner.query(
        `INSERT INTO "email_templates" ("key", "name", "subject", "body") VALUES ($1, $2, $3, $4) ON CONFLICT ("key") DO NOTHING`,
        [t.key, t.name, t.subject, t.body],
      );
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DELETE FROM "email_templates" WHERE "key" LIKE 'RECAP\\_%'`);
    await queryRunner.query(`ALTER TABLE "businesses" DROP COLUMN "publishPausedAt"`);
    await queryRunner.query(`ALTER TABLE "businesses" DROP COLUMN "recapDeadlineAt"`);
    await queryRunner.query(`ALTER TABLE "businesses" DROP COLUMN "recapFinalWarningSentAt"`);
    await queryRunner.query(`ALTER TABLE "businesses" DROP COLUMN "recapWarningSentAt"`);
    await queryRunner.query(`ALTER TABLE "experiences" DROP COLUMN "recapNudgeStage"`);
    await queryRunner.query(`ALTER TABLE "experiences" DROP COLUMN "recapDismissedAt"`);
  }
}
