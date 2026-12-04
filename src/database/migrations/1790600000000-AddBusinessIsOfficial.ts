import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddBusinessIsOfficial1790600000000 implements MigrationInterface {
  name = 'AddBusinessIsOfficial1790600000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "businesses" ADD COLUMN IF NOT EXISTS "isOfficial" boolean NOT NULL DEFAULT false`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "businesses" DROP COLUMN IF EXISTS "isOfficial"`);
  }
}
