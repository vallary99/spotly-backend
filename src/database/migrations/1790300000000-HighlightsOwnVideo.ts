import { MigrationInterface, QueryRunner } from 'typeorm';

// Val, Dec 2026: Highlights are uploaded straight from the device and are
// no longer tied to a gallery video or an event. Each highlight now holds
// its own video fields. Any highlight created earlier is carried over from
// its gallery video first.
export class HighlightsOwnVideo1790300000000 implements MigrationInterface {
  name = 'HighlightsOwnVideo1790300000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "highlights" ADD "videoUrl" text`);
    await queryRunner.query(`ALTER TABLE "highlights" ADD "storageKey" character varying`);
    await queryRunner.query(`ALTER TABLE "highlights" ADD "durationSeconds" integer`);
    await queryRunner.query(
      `UPDATE "highlights" h SET "videoUrl" = m."url", "storageKey" = m."storageKey", "durationSeconds" = m."durationSeconds"
       FROM "media" m WHERE m."id" = h."mediaId"`,
    );
    await queryRunner.query(`DELETE FROM "highlights" WHERE "videoUrl" IS NULL`);
    await queryRunner.query(`ALTER TABLE "highlights" ALTER COLUMN "videoUrl" SET NOT NULL`);
    await queryRunner.query(`ALTER TABLE "highlights" ALTER COLUMN "storageKey" SET NOT NULL`);
    await queryRunner.query(`ALTER TABLE "highlights" DROP CONSTRAINT "FK_highlights_media"`);
    await queryRunner.query(`ALTER TABLE "highlights" DROP CONSTRAINT "UQ_highlights_media"`);
    await queryRunner.query(`ALTER TABLE "highlights" DROP COLUMN "mediaId"`);
    await queryRunner.query(`ALTER TABLE "highlights" DROP COLUMN "experienceId"`);
  }

  public async down(): Promise<void> {
    throw new Error('Not reversible: highlights no longer reference gallery media.');
  }
}
