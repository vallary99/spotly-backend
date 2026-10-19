import { MigrationInterface, QueryRunner } from 'typeorm';

// Val, Oct 2026: no em-dashes anywhere in the application. Seeded email
// templates live in the database (and are editable in admin), so the
// source-code cleanup alone doesn't reach them.
export class RemoveEmDashesFromEmailTemplates1789900000000 implements MigrationInterface {
  name = 'RemoveEmDashesFromEmailTemplates1789900000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `UPDATE "email_templates" SET
         "name" = REPLACE(REPLACE("name", ' — ', ' - '), '—', '-'),
         "subject" = REPLACE(REPLACE("subject", ' — ', ', '), '—', ','),
         "body" = REPLACE(REPLACE("body", ' — ', ', '), '—', ',')
       WHERE "name" LIKE '%—%' OR "subject" LIKE '%—%' OR "body" LIKE '%—%'`,
    );
    await queryRunner.query(
      `UPDATE "email_send_logs" SET "templateName" = REPLACE(REPLACE("templateName", ' — ', ' - '), '—', '-')
       WHERE "templateName" LIKE '%—%'`,
    );
  }

  public async down(): Promise<void> {
    // Not reversible: the original dashes can't be reconstructed.
  }
}
