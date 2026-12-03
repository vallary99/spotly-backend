import { MigrationInterface, QueryRunner } from 'typeorm';

// Val, Dec 2026: Highlights, a short-video feed. The videos are ordinary
// gallery Media rows; these tables hold the feed entries, likes and reports.
export class AddHighlights1790200000000 implements MigrationInterface {
  name = 'AddHighlights1790200000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`CREATE TYPE "public"."highlights_status_enum" AS ENUM('PENDING', 'APPROVED', 'REJECTED', 'REPORTED', 'REMOVED')`);
    await queryRunner.query(
      `CREATE TABLE "highlights" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "businessId" uuid NOT NULL,
        "mediaId" uuid NOT NULL,
        "experienceId" uuid,
        "caption" character varying(140),
        "status" "public"."highlights_status_enum" NOT NULL DEFAULT 'PENDING',
        "rejectReason" character varying,
        "likeCount" integer NOT NULL DEFAULT 0,
        "reportCount" integer NOT NULL DEFAULT 0,
        "approvedAt" TIMESTAMP WITH TIME ZONE,
        "createdAt" TIMESTAMP NOT NULL DEFAULT now(),
        CONSTRAINT "PK_highlights_id" PRIMARY KEY ("id"),
        CONSTRAINT "UQ_highlights_media" UNIQUE ("mediaId"),
        CONSTRAINT "FK_highlights_business" FOREIGN KEY ("businessId") REFERENCES "businesses"("id") ON DELETE CASCADE,
        CONSTRAINT "FK_highlights_media" FOREIGN KEY ("mediaId") REFERENCES "media"("id") ON DELETE CASCADE
      )`,
    );
    await queryRunner.query(`CREATE INDEX "IDX_highlights_business" ON "highlights" ("businessId")`);
    await queryRunner.query(`CREATE INDEX "IDX_highlights_status" ON "highlights" ("status")`);
    await queryRunner.query(`CREATE INDEX "IDX_highlights_feed" ON "highlights" ("approvedAt" DESC, "id" DESC) WHERE "status" = 'APPROVED'`);
    await queryRunner.query(
      `CREATE TABLE "highlight_likes" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "highlightId" uuid NOT NULL,
        "userId" uuid NOT NULL,
        "createdAt" TIMESTAMP NOT NULL DEFAULT now(),
        CONSTRAINT "PK_highlight_likes_id" PRIMARY KEY ("id"),
        CONSTRAINT "UQ_highlight_likes" UNIQUE ("highlightId", "userId"),
        CONSTRAINT "FK_highlight_likes_highlight" FOREIGN KEY ("highlightId") REFERENCES "highlights"("id") ON DELETE CASCADE
      )`,
    );
    await queryRunner.query(`CREATE INDEX "IDX_highlight_likes_user" ON "highlight_likes" ("userId")`);
    await queryRunner.query(
      `CREATE TABLE "highlight_reports" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "highlightId" uuid NOT NULL,
        "userId" uuid NOT NULL,
        "reason" character varying(300),
        "createdAt" TIMESTAMP NOT NULL DEFAULT now(),
        CONSTRAINT "PK_highlight_reports_id" PRIMARY KEY ("id"),
        CONSTRAINT "UQ_highlight_reports" UNIQUE ("highlightId", "userId"),
        CONSTRAINT "FK_highlight_reports_highlight" FOREIGN KEY ("highlightId") REFERENCES "highlights"("id") ON DELETE CASCADE
      )`,
    );
    await queryRunner.query(`CREATE INDEX "IDX_highlight_reports_highlight" ON "highlight_reports" ("highlightId")`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE "highlight_reports"`);
    await queryRunner.query(`DROP TABLE "highlight_likes"`);
    await queryRunner.query(`DROP TABLE "highlights"`);
    await queryRunner.query(`DROP TYPE "public"."highlights_status_enum"`);
  }
}
