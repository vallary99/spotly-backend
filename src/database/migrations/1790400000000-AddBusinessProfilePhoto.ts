import { MigrationInterface, QueryRunner } from 'typeorm';

// Val, Dec 2026: round business profile photo (shown on Highlights and the
// profile), kept separate from the gallery so it never uses a photo slot.
export class AddBusinessProfilePhoto1790400000000 implements MigrationInterface {
  name = 'AddBusinessProfilePhoto1790400000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "businesses" ADD "profilePhotoUrl" text`);
    await queryRunner.query(`ALTER TABLE "businesses" ADD "profilePhotoKey" character varying`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "businesses" DROP COLUMN "profilePhotoKey"`);
    await queryRunner.query(`ALTER TABLE "businesses" DROP COLUMN "profilePhotoUrl"`);
  }
}
