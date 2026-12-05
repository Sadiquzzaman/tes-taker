import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsEnum, IsIn, IsInt, IsNotEmpty, IsNumber, IsOptional, IsString, Matches, Max, MaxLength, Min, MinLength } from 'class-validator';
import { FeeAdjustmentKindEnum } from '../entities/fee-adjustment.entity';
import { FeePaymentMethodEnum } from '../entities/fee-payment.entity';

const trimmed = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** `?month=YYYY-MM` (default: this month in the organisation's time zone). */
export class FeesMonthQueryDto {
  @ApiPropertyOptional({ example: '2026-12' })
  @IsOptional()
  @Matches(MONTH, { message: 'month must be YYYY-MM' })
  month?: string;
}

/** A section's monthly fee. */
export class SaveFeePlanDto {
  @ApiProperty({ example: 1500, description: 'Taka per student per month (0 = free)' })
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(1_000_000)
  monthly_amount: number;

  @ApiPropertyOptional({ example: 10, description: 'Day of the month it is due (1–28; default 10)' })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(28)
  due_day?: number;

  @ApiPropertyOptional({ example: '2026-12', description: 'The first month charged (default: this month)' })
  @IsOptional()
  @Matches(MONTH, { message: 'start_month must be YYYY-MM' })
  start_month?: string;
}

/** A student's discount or waiver in a section. */
export class SaveFeeAdjustmentDto {
  @ApiProperty({ enum: FeeAdjustmentKindEnum })
  @IsEnum(FeeAdjustmentKindEnum)
  kind: FeeAdjustmentKindEnum;

  @ApiPropertyOptional({ example: 300, description: 'Taka (DISCOUNT_AMOUNT) or percent 1–100 (DISCOUNT_PERCENT); none for WAIVER' })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  @Max(1_000_000)
  value?: number;

  @ApiPropertyOptional({ example: 'Sibling discount' })
  @IsOptional()
  @Transform(trimmed)
  @IsString()
  @MaxLength(300)
  reason?: string;
}

/** A payment against a month's due. */
export class RecordFeePaymentDto {
  @ApiProperty({ example: 1500 })
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  @Max(1_000_000)
  amount: number;

  @ApiProperty({ enum: FeePaymentMethodEnum })
  @IsIn(Object.values(FeePaymentMethodEnum))
  method: FeePaymentMethodEnum;

  @ApiPropertyOptional({ example: '2026-12-05', description: 'Default: today' })
  @IsOptional()
  @Matches(DATE, { message: 'paid_on must be YYYY-MM-DD' })
  paid_on?: string;

  @ApiPropertyOptional({ example: 'bKash TrxID 8N7A6B5C' })
  @IsOptional()
  @Transform(trimmed)
  @IsString()
  @MaxLength(100)
  reference?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Transform(trimmed)
  @IsString()
  @MaxLength(300)
  note?: string;
}

/** Voiding a payment recorded by mistake: why. */
export class VoidFeePaymentDto {
  @ApiProperty({ example: 'Recorded for the wrong student' })
  @Transform(trimmed)
  @IsString()
  @IsNotEmpty()
  @MinLength(3)
  @MaxLength(300)
  reason: string;
}
