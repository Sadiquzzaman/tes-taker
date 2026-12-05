import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AcademicsModule } from 'src/academics/academics.module';
import { NotificationsModule } from 'src/notifications/notifications.module';
import { OrganizationsModule } from 'src/organizations/organization.module';
import { SubscriptionModule } from 'src/subscriptions/subscription.module';
import { FeeAdjustmentEntity } from './entities/fee-adjustment.entity';
import { FeeDueEntity } from './entities/fee-due.entity';
import { FeePaymentEntity } from './entities/fee-payment.entity';
import { FeePlanEntity } from './entities/fee-plan.entity';
import { FeesController } from './fees.controller';
import { FeesService } from './fees.service';

/** Fee collection (owner brief, 5 Dec 2026): owns fee_plans, fee_adjustments, fee_dues and fee_payments. */
@Module({
  imports: [TypeOrmModule.forFeature([FeePlanEntity, FeeAdjustmentEntity, FeeDueEntity, FeePaymentEntity]), OrganizationsModule, AcademicsModule, NotificationsModule, SubscriptionModule],
  controllers: [FeesController],
  providers: [FeesService],
})
export class FeesModule {}
