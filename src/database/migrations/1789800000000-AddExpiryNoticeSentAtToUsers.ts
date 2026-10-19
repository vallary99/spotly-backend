import { MigrationInterface, QueryRunner } from 'typeorm';

// Val, Oct 2026: a one-time "your signup expired, try again" email for
// unverified accounts. This column is the "already sent" marker so the
// sweep can never email the same person twice.
export class AddExpiryNoticeSentAtToUsers1789800000000 implements MigrationInterface {
  name = 'AddExpiryNoticeSentAtToUsers1789800000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "users" ADD "expiryNoticeSentAt" TIMESTAMP WITH TIME ZONE`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "users" DROP COLUMN "expiryNoticeSentAt"`);
  }
}
