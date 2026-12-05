import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Teacher roll call (owner brief, 5 Dec 2026): a third attendance method per section beside self
 * check-in and the paper register, and a record source for the marks it writes.
 *
 * Adds enum values only; no row changes. Safe to run twice. An enum value cannot be removed from
 * PostgreSQL, so `down` leaves them (unused once the code is reverted).
 */
export class RollCall1756580000000 implements MigrationInterface {
  name = 'RollCall1756580000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TYPE "section_attendance_mode" ADD VALUE IF NOT EXISTS 'ROLL_CALL'`);
    await queryRunner.query(`ALTER TYPE "attendance_record_source" ADD VALUE IF NOT EXISTS 'ROLL_CALL'`);
    console.log('[RollCall] attendance mode and record source ROLL_CALL added');
  }

  public async down(): Promise<void> {
    // Enum values stay (see above).
  }
}
