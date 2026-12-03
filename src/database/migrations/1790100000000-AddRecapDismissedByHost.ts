import { MigrationInterface, QueryRunner } from 'typeorm';

// Val, Dec 2026: "We didn't take photos" is capped (2 per rolling 90
// days) so it can't be used to dodge the post-event flow. Only skips the
// host chose themselves count, not events an admin excused during an
// appeal, so this flag separates the two. Existing dismissals are not
// backfilled: the cap starts fresh.
export class AddRecapDismissedByHost1790100000000 implements MigrationInterface {
  name = 'AddRecapDismissedByHost1790100000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "experiences" ADD "recapDismissedByHost" boolean NOT NULL DEFAULT false`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "experiences" DROP COLUMN "recapDismissedByHost"`);
  }
}
