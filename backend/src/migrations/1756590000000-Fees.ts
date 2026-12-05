import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Monthly fee collection (owner brief, 5 Dec 2026): a fee plan per section (monthly amount, due day,
 * first month), a discount or waiver per student, one due per student, section and month, and the
 * payments against it. Nothing is ever deleted: plans and adjustments are removed softly and
 * payments are voided with a reason.
 *
 * New tables only. Safe to run twice; logs a count check; `down` drops them.
 */
export class Fees1756590000000 implements MigrationInterface {
  name = 'Fees1756590000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "fee_plans" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "organization_id" uuid NOT NULL,
        "section_id" uuid NOT NULL,
        "monthly_amount" numeric(12,2) NOT NULL,
        "due_day" smallint NOT NULL DEFAULT 10,
        "start_month" character(7) NOT NULL,
        "created_by" uuid,
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_by" uuid,
        "updated_at" TIMESTAMP WITH TIME ZONE,
        CONSTRAINT "PK_fee_plans" PRIMARY KEY ("id"),
        CONSTRAINT "UQ_fee_plans_section" UNIQUE ("section_id"),
        CONSTRAINT "CHK_fee_plans_amount" CHECK ("monthly_amount" >= 0),
        CONSTRAINT "CHK_fee_plans_due_day" CHECK ("due_day" BETWEEN 1 AND 28),
        CONSTRAINT "CHK_fee_plans_start_month" CHECK ("start_month" ~ '^[0-9]{4}-[0-9]{2}$'),
        CONSTRAINT "FK_fee_plans_organization" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id"),
        CONSTRAINT "FK_fee_plans_section" FOREIGN KEY ("section_id") REFERENCES "sections"("id")
      )`);
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "fee_adjustments" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "organization_id" uuid NOT NULL,
        "section_id" uuid NOT NULL,
        "student_id" uuid NOT NULL,
        "kind" character varying(20) NOT NULL,
        "value" numeric(12,2),
        "reason" character varying(300),
        "created_by" uuid,
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "removed_at" TIMESTAMP WITH TIME ZONE,
        "removed_by" uuid,
        CONSTRAINT "PK_fee_adjustments" PRIMARY KEY ("id"),
        CONSTRAINT "CHK_fee_adjustments_kind" CHECK ("kind" IN ('DISCOUNT_AMOUNT', 'DISCOUNT_PERCENT', 'WAIVER')),
        CONSTRAINT "CHK_fee_adjustments_value" CHECK (("kind" = 'WAIVER' AND "value" IS NULL) OR ("kind" = 'DISCOUNT_AMOUNT' AND "value" > 0) OR ("kind" = 'DISCOUNT_PERCENT' AND "value" > 0 AND "value" <= 100)),
        CONSTRAINT "FK_fee_adjustments_organization" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id"),
        CONSTRAINT "FK_fee_adjustments_section" FOREIGN KEY ("section_id") REFERENCES "sections"("id"),
        CONSTRAINT "FK_fee_adjustments_student" FOREIGN KEY ("student_id") REFERENCES "users"("id")
      )`);
    await queryRunner.query(`CREATE UNIQUE INDEX IF NOT EXISTS "UQ_fee_adjustments_active" ON "fee_adjustments" ("section_id", "student_id") WHERE "removed_at" IS NULL`);
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "fee_dues" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "organization_id" uuid NOT NULL,
        "section_id" uuid NOT NULL,
        "student_id" uuid NOT NULL,
        "month" character(7) NOT NULL,
        "amount" numeric(12,2) NOT NULL,
        "discount" numeric(12,2) NOT NULL DEFAULT 0,
        "waived" boolean NOT NULL DEFAULT false,
        "paid" numeric(12,2) NOT NULL DEFAULT 0,
        "due_date" date NOT NULL,
        "last_paid_on" date,
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE,
        CONSTRAINT "PK_fee_dues" PRIMARY KEY ("id"),
        CONSTRAINT "UQ_fee_dues_student_month" UNIQUE ("section_id", "student_id", "month"),
        CONSTRAINT "CHK_fee_dues_money" CHECK ("amount" >= 0 AND "discount" >= 0 AND "discount" <= "amount" AND "paid" >= 0),
        CONSTRAINT "FK_fee_dues_organization" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id"),
        CONSTRAINT "FK_fee_dues_section" FOREIGN KEY ("section_id") REFERENCES "sections"("id"),
        CONSTRAINT "FK_fee_dues_student" FOREIGN KEY ("student_id") REFERENCES "users"("id")
      )`);
    await queryRunner.query(`CREATE INDEX IF NOT EXISTS "IDX_fee_dues_org_month" ON "fee_dues" ("organization_id", "month")`);
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "fee_payments" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "organization_id" uuid NOT NULL,
        "due_id" uuid NOT NULL,
        "amount" numeric(12,2) NOT NULL,
        "method" character varying(10) NOT NULL,
        "paid_on" date NOT NULL,
        "reference" character varying(100),
        "note" character varying(300),
        "recorded_by" uuid NOT NULL,
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "voided_at" TIMESTAMP WITH TIME ZONE,
        "voided_by" uuid,
        "void_reason" character varying(300),
        CONSTRAINT "PK_fee_payments" PRIMARY KEY ("id"),
        CONSTRAINT "CHK_fee_payments_amount" CHECK ("amount" > 0),
        CONSTRAINT "CHK_fee_payments_method" CHECK ("method" IN ('CASH', 'BKASH', 'NAGAD', 'ROCKET', 'BANK', 'OTHER')),
        CONSTRAINT "FK_fee_payments_organization" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id"),
        CONSTRAINT "FK_fee_payments_due" FOREIGN KEY ("due_id") REFERENCES "fee_dues"("id")
      )`);
    await queryRunner.query(`CREATE INDEX IF NOT EXISTS "IDX_fee_payments_due" ON "fee_payments" ("due_id")`);
    const [counts] = await queryRunner.query(`SELECT (SELECT count(*) FROM fee_plans)::int AS plans, (SELECT count(*) FROM fee_dues)::int AS dues`);
    console.log(`[Fees] fee plans: ${counts.plans}, dues: ${counts.dues}`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "fee_payments"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "fee_dues"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "fee_adjustments"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "fee_plans"`);
  }
}
