import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Optional features per organisation (owner brief, 5 Dec 2026).
 *
 * - `organizations.optional_features_off`: new organisations start with every optional feature
 *   (attendance, homework, calendar, performance, chat, resources, integrity) off until a platform
 *   admin switches it on, whatever their plan includes. Existing organisations stay false, so
 *   nothing changes for them.
 * - Feature requests can be rejected with a reason: `REJECTED` in the status enum,
 *   `decision_note`, and `handled_by` (who granted, closed or rejected).
 *
 * Safe to run twice; logs a count check. `down` drops the columns; an enum value cannot be removed
 * from PostgreSQL, so `REJECTED` stays in the enum (unused once the code is reverted).
 */
export class OptionalFeatures1756570000000 implements MigrationInterface {
  name = 'OptionalFeatures1756570000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "organizations" ADD COLUMN IF NOT EXISTS "optional_features_off" boolean NOT NULL DEFAULT false`);
    await queryRunner.query(`ALTER TYPE "feature_requests_status_enum" ADD VALUE IF NOT EXISTS 'REJECTED'`);
    await queryRunner.query(`ALTER TABLE "feature_requests" ADD COLUMN IF NOT EXISTS "decision_note" character varying(500)`);
    await queryRunner.query(`ALTER TABLE "feature_requests" ADD COLUMN IF NOT EXISTS "handled_by" uuid`);
    const [counts] = await queryRunner.query(`
      SELECT (SELECT count(*) FROM organizations WHERE optional_features_off)::int AS curated,
             (SELECT count(*) FROM feature_requests)::int AS requests
    `);
    console.log(`[OptionalFeatures] organisations with optional features off: ${counts.curated}, feature requests: ${counts.requests}`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "feature_requests" DROP COLUMN IF EXISTS "handled_by"`);
    await queryRunner.query(`ALTER TABLE "feature_requests" DROP COLUMN IF EXISTS "decision_note"`);
    await queryRunner.query(`ALTER TABLE "organizations" DROP COLUMN IF EXISTS "optional_features_off"`);
  }
}
