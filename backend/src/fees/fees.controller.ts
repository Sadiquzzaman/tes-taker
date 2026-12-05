import { Body, Controller, Delete, ForbiddenException, Get, Param, ParseUUIDPipe, Post, Put, Query, UseGuards } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { ApiBearerAuth, ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtPayloadInterface } from 'src/auth/interfaces/jwt-payload.interface';
import { UserPayload } from 'src/common/decorators/user-payload.decorator';
import { Tenant, TenantContext } from 'src/common/tenancy/tenant-context';
import { OrganizationContextGuard } from 'src/organizations/guards/organization-context.guard';
import { FeatureKey } from 'src/subscriptions/constants/feature-catalog';
import { RequiresFeature } from 'src/subscriptions/decorators/requires-feature.decorator';
import { FeatureGuard } from 'src/subscriptions/guards/feature.guard';
import { FeesMonthQueryDto, RecordFeePaymentDto, SaveFeeAdjustmentDto, SaveFeePlanDto, VoidFeePaymentDto } from './dto/fees.dto';
import { FeesService } from './fees.service';

const workspace = (): Tenant => {
  const tenant = TenantContext.current();
  if (!tenant) throw new ForbiddenException('Choose a workspace first');
  return tenant;
};

/** Monthly fee collection per section (owner brief, 5 Dec 2026): owners, admins and staff, or a solo teacher. */
@ApiTags('Fees')
@ApiBearerAuth('jwt')
@ApiHeader({ name: 'X-Organization-Id', required: false, description: 'Organisation workspace; empty = your own workspace' })
@UseGuards(AuthGuard('jwt'), OrganizationContextGuard, FeatureGuard)
@RequiresFeature(FeatureKey.FEES)
@Controller({ path: 'fees', version: '1' })
export class FeesController {
  constructor(private readonly fees: FeesService) {}

  @Get()
  @ApiOperation({ summary: "Every section with its monthly fee and the month's totals, plus the totals of all sections" })
  async overview(@Query() query: FeesMonthQueryDto) {
    return { message: 'Fees retrieved successfully', payload: await this.fees.overview(workspace(), query) };
  }

  @Get('sections/:sectionId')
  @ApiOperation({ summary: "A section's fee sheet for a month: every student's due, discount, payments and status, and the totals" })
  async sheet(@Param('sectionId', ParseUUIDPipe) sectionId: string, @Query() query: FeesMonthQueryDto) {
    return { message: 'Fee sheet retrieved successfully', payload: await this.fees.sheet(workspace(), sectionId, query) };
  }

  @Put('sections/:sectionId/plan')
  @ApiOperation({ summary: "Set the section's monthly fee (amount, due day, first month); a new amount re-prices this month on where nothing is paid yet" })
  async savePlan(@Param('sectionId', ParseUUIDPipe) sectionId: string, @Body() dto: SaveFeePlanDto, @UserPayload() user: JwtPayloadInterface) {
    return { message: 'Monthly fee saved', payload: await this.fees.savePlan(workspace(), user.id, sectionId, dto) };
  }

  @Put('sections/:sectionId/students/:studentId/adjustment')
  @ApiOperation({ summary: "Give a student a discount (amount or percent) or a waiver in the section" })
  async saveAdjustment(
    @Param('sectionId', ParseUUIDPipe) sectionId: string,
    @Param('studentId', ParseUUIDPipe) studentId: string,
    @Body() dto: SaveFeeAdjustmentDto,
    @UserPayload() user: JwtPayloadInterface,
  ) {
    return { message: 'Discount saved', payload: await this.fees.saveAdjustment(workspace(), user.id, sectionId, studentId, dto) };
  }

  @Delete('sections/:sectionId/students/:studentId/adjustment')
  @ApiOperation({ summary: "End a student's discount or waiver" })
  async removeAdjustment(@Param('sectionId', ParseUUIDPipe) sectionId: string, @Param('studentId', ParseUUIDPipe) studentId: string, @UserPayload() user: JwtPayloadInterface) {
    return { message: 'Discount removed', payload: await this.fees.removeAdjustment(workspace(), user.id, sectionId, studentId) };
  }

  @Post('dues/:dueId/payments')
  @ApiOperation({ summary: 'Record a payment (part or whole) against a month; 409 FEES_OVERPAYMENT when more than is owed' })
  async recordPayment(@Param('dueId', ParseUUIDPipe) dueId: string, @Body() dto: RecordFeePaymentDto, @UserPayload() user: JwtPayloadInterface) {
    return { message: 'Payment recorded', payload: await this.fees.recordPayment(workspace(), user.id, dueId, dto) };
  }

  @Post('payments/:paymentId/void')
  @ApiOperation({ summary: 'Void a payment recorded by mistake, with a reason (it is kept)' })
  async voidPayment(@Param('paymentId', ParseUUIDPipe) paymentId: string, @Body() dto: VoidFeePaymentDto, @UserPayload() user: JwtPayloadInterface) {
    return { message: 'Payment voided', payload: await this.fees.voidPayment(workspace(), user.id, paymentId, dto) };
  }

  @Post('sections/:sectionId/reminders')
  @ApiOperation({ summary: "SMS the guardians of every student who still owes for the month (organisation's SMS credits; once a day each)" })
  async remind(@Param('sectionId', ParseUUIDPipe) sectionId: string, @Query() query: FeesMonthQueryDto, @UserPayload() user: JwtPayloadInterface) {
    return { message: 'Reminders sent', payload: await this.fees.remind(workspace(), user.id, sectionId, query) };
  }
}
