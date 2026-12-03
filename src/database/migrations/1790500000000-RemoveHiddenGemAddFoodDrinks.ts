import { MigrationInterface, QueryRunner } from 'typeorm';

// Val, Dec 2026: Hidden Gems are removed entirely, and Made in Kenya gets a
// Food & Drinks category. Dropping the column is not reversible (the flags
// are gone), and Postgres cannot remove an enum value, so down() only
// restores an empty column.
export class RemoveHiddenGemAddFoodDrinks1790500000000 implements MigrationInterface {
  name = 'RemoveHiddenGemAddFoodDrinks1790500000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "businesses" DROP COLUMN IF EXISTS "isHiddenGem"`);
    await queryRunner.query(`ALTER TYPE "public"."businesses_madeinkenyacategory_enum" ADD VALUE IF NOT EXISTS 'FOOD_DRINKS'`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "businesses" ADD COLUMN IF NOT EXISTS "isHiddenGem" boolean NOT NULL DEFAULT false`);
  }
}
