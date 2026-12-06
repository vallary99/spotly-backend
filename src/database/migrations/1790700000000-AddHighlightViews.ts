import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddHighlightViews1790700000000 implements MigrationInterface {
  name = 'AddHighlightViews1790700000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE IF NOT EXISTS "highlight_views" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "highlightId" uuid NOT NULL,
        "userId" uuid NOT NULL,
        "createdAt" TIMESTAMP NOT NULL DEFAULT now(),
        CONSTRAINT "PK_highlight_views_id" PRIMARY KEY ("id"),
        CONSTRAINT "UQ_highlight_views" UNIQUE ("highlightId", "userId"),
        CONSTRAINT "FK_highlight_views_highlight" FOREIGN KEY ("highlightId") REFERENCES "highlights"("id") ON DELETE CASCADE
      )`,
    );
    await queryRunner.query(`CREATE INDEX IF NOT EXISTS "IDX_highlight_views_user" ON "highlight_views" ("userId")`);
    await queryRunner.query(`CREATE INDEX IF NOT EXISTS "IDX_highlight_views_highlight" ON "highlight_views" ("highlightId")`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "highlight_views"`);
  }
}
