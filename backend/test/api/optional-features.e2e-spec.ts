import { RolesEnum } from '../../src/common/enums/roles.enum';
import { OptionalFeatures1756570000000 } from '../../src/migrations/1756570000000-OptionalFeatures';
import { NotificationOutboxEntity } from '../../src/notifications/entities/notification-outbox.entity';
import { OrganizationEntity } from '../../src/organizations/entities/organization.entity';
import { OrganizationMemberRoleEnum } from '../../src/organizations/enums/organization-member-role.enum';
import { OrganizationStatusEnum } from '../../src/organizations/enums/organization-status.enum';
import { OrganizationsService } from '../../src/organizations/organization.service';
import { SoloOrganizationService } from '../../src/organizations/solo-organization.service';
import { FeatureRequestEntity } from '../../src/subscriptions/entities/feature-request.entity';
import { SubscriptionPlanEntity } from '../../src/subscriptions/entities/subscription-plan.entity';
import { UserEntity } from '../../src/user/entities/user.entity';
import { factories } from '../support/factories';
import { createTestApp, TestApp } from '../support/test-app';

type Payload<T> = { payload: T };
type Entitlements = { features: Record<string, boolean> };
type AdminView = {
  entitlements: Entitlements;
  optional_features: string[];
  optional_features_off: boolean;
  pending_requests: { id: string; feature_key: string; note: string | null; user: { full_name: string } | null }[];
};
const OPTIONAL = ['attendance', 'homework', 'calendar', 'performance', 'chat', 'resources', 'integrity', 'fees'];

/** Optional features per organisation (owner brief, 5 Dec 2026): off for new organisations until an admin switches them on. */
describe('optional features', () => {
  let t: TestApp;
  let make: ReturnType<typeof factories>;
  let admin: UserEntity;
  let proPlanId: string;

  const orgSession = (user: UserEntity, organization: { id: string }, role = OrganizationMemberRoleEnum.OWNER) =>
    t.tokenFor(user, { session_mode: 'organization', context_type: 'organization', organization_id: organization.id, member_role: role });
  const features = async (token: string) => (await t.api.get<Payload<Entitlements>>('/me/entitlements', token)).body.payload.features;
  const adminView = async (organizationId: string) =>
    (await t.api.get<Payload<AdminView>>(`/subscriptions/admin/organizations/${organizationId}/entitlements`, t.tokenFor(admin))).body.payload;
  const putOverride = (organizationId: string, key: string, value: boolean) =>
    t.api.request('PUT', `/subscriptions/admin/organizations/${organizationId}/overrides/${key}`, { body: { value }, token: t.tokenFor(admin) });
  const onPro = (organizationId: string) => t.api.post('/subscriptions/admin/assign', { organization_id: organizationId, plan_id: proPlanId }, t.tokenFor(admin));

  /** A school registered the way the sign-up does it, then approved. */
  const newSchool = async () => {
    const owner = await make.teacher({ personal_teacher_enabled: false });
    const school = await t.app.get(OrganizationsService).createPendingFromRegistration({ organizationName: 'New Coaching', ownerUserId: owner.id, ownerFullName: owner.full_name });
    await t.dataSource.getRepository(OrganizationEntity).update({ id: school.id }, { status: OrganizationStatusEnum.APPROVED });
    return { owner, school };
  };

  beforeAll(async () => {
    t = await createTestApp();
    make = factories(t.dataSource);
    admin = await make.user(RolesEnum.SUPER_ADMIN);
    proPlanId = (await t.dataSource.getRepository(SubscriptionPlanEntity).findOneByOrFail({ slug: 'pro' })).id;
    jest.spyOn(console, 'log').mockImplementation(() => undefined);
  });

  afterAll(async () => {
    await t.close();
  });

  it("starts a newly registered school with every optional feature off, even on Pro; the core follows the plan", async () => {
    const { owner, school } = await newSchool();
    expect((await onPro(school.id)).status).toBe(201);
    const on = await features(orgSession(owner, school));
    expect(OPTIONAL.filter((key) => on[key])).toEqual([]);
    // Not optional: question types and proctoring still come from Pro.
    expect(on.allow_model_tests).toBe(true);
    expect(on.proctoring_tab_switch).toBe(true);
  });

  it('switches an optional feature on or off at once when a platform admin says so', async () => {
    const { owner, school } = await newSchool();
    await onPro(school.id);
    expect((await putOverride(school.id, 'attendance', true)).status).toBe(200);
    expect((await features(orgSession(owner, school))).attendance).toBe(true);
    expect((await putOverride(school.id, 'attendance', false)).status).toBe(200);
    expect((await features(orgSession(owner, school))).attendance).toBe(false);
    // Removing the switch goes back to off, not to the plan.
    await putOverride(school.id, 'homework', true);
    await t.api.request('DELETE', `/subscriptions/admin/organizations/${school.id}/overrides/homework`, { token: t.tokenFor(admin) });
    expect((await features(orgSession(owner, school))).homework).toBe(false);
  });

  it("starts a new solo teacher's workspace with optional features off too", async () => {
    const teacher = await make.teacher();
    const soloId = await t.app.get(SoloOrganizationService).ensureForTeacher(teacher);
    expect((await adminView(soloId)).optional_features_off).toBe(true);
  });

  it('leaves organisations from before the change on their plan', async () => {
    const owner = await make.teacher({ personal_teacher_enabled: false });
    const school = await make.organization(owner);
    await onPro(school.id);
    const on = await features(orgSession(owner, school));
    // Everything Pro includes stays on; fees is in no plan, so it waits for an admin there too.
    expect(OPTIONAL.filter((key) => !on[key])).toEqual(['fees']);
    expect((await adminView(school.id)).optional_features_off).toBe(false);
  });

  it("shows the admin an organisation's optional features, what is on and what is requested", async () => {
    const { owner, school } = await newSchool();
    await putOverride(school.id, 'chat', true);
    expect((await t.api.post('/me/feature-requests', { feature_key: 'attendance', note: 'Roll call for my batches' }, orgSession(owner, school))).status).toBe(201);
    const view = await adminView(school.id);
    expect(view.optional_features).toEqual(OPTIONAL);
    expect(view.optional_features_off).toBe(true);
    expect(view.entitlements.features.chat).toBe(true);
    expect(view.entitlements.features.attendance).toBe(false);
    expect(view.pending_requests).toEqual([
      expect.objectContaining({ feature_key: 'attendance', note: 'Roll call for my batches', user: expect.objectContaining({ full_name: owner.full_name }) }),
    ]);
  });

  it('tells the requester in-app when a request is approved or turned down, with the reason', async () => {
    const { owner, school } = await newSchool();
    const ask = async (feature_key: string) =>
      (await t.api.post<Payload<{ id: string }>>('/me/feature-requests', { feature_key }, orgSession(owner, school))).body.payload.id;
    const outbox = (eventType: string) =>
      t.dataSource.getRepository(NotificationOutboxEntity).find({ where: { recipient_id: owner.id, event_type: eventType } });

    const homework = await ask('homework');
    expect((await t.api.request('PATCH', `/subscriptions/admin/feature-requests/${homework}/grant`, { body: {}, token: t.tokenFor(admin) })).status).toBe(200);
    expect((await features(orgSession(owner, school))).homework).toBe(true);
    expect((await outbox('feature_request.granted')).map((row) => row.channel)).toEqual(['IN_APP']);

    const chat = await ask('chat');
    const reject = (id: string, token = t.tokenFor(admin)) =>
      t.api.request<Payload<{ status: string; decision_note: string }>>('PATCH', `/subscriptions/admin/feature-requests/${id}/reject`, {
        body: { reason: 'Chat comes with the Premium plan.' },
        token,
      });
    // Only platform admins decide.
    expect((await reject(chat, orgSession(owner, school))).status).toBe(403);
    const rejected = await reject(chat);
    expect(rejected.status).toBe(200);
    expect(rejected.body.payload).toMatchObject({ status: 'REJECTED', decision_note: 'Chat comes with the Premium plan.' });
    expect(await t.dataSource.getRepository(FeatureRequestEntity).findOneByOrFail({ id: chat })).toMatchObject({ handled_by: admin.id });
    expect((await features(orgSession(owner, school))).chat).toBe(false);
    const notice = await outbox('feature_request.rejected');
    expect(notice.map((row) => row.channel)).toEqual(['IN_APP']);
    // A closed request can't be decided again; the owner may ask once more.
    expect((await reject(chat)).status).toBe(400);
    expect((await t.api.post('/me/feature-requests', { feature_key: 'chat' }, orgSession(owner, school))).status).toBe(201);

    const listed = await t.api.get<Payload<{ id: string }[]>>('/subscriptions/admin/feature-requests?status=REJECTED', t.tokenFor(admin));
    expect(listed.body.payload.map((request) => request.id)).toContain(chat);
  });

  it('migration: adds the columns and the REJECTED status, safely twice, and reverts', async () => {
    const migration = new OptionalFeatures1756570000000();
    const runner = t.dataSource.createQueryRunner();
    const columns = async () =>
      (
        await runner.query(
          `SELECT table_name || '.' || column_name AS c FROM information_schema.columns
            WHERE (table_name = 'organizations' AND column_name = 'optional_features_off')
               OR (table_name = 'feature_requests' AND column_name IN ('decision_note', 'handled_by')) ORDER BY 1`,
        )
      ).map((r: { c: string }) => r.c);
    try {
      await migration.down(runner);
      expect(await columns()).toEqual([]);
      await migration.up(runner);
      await migration.up(runner);
      expect(await columns()).toEqual(['feature_requests.decision_note', 'feature_requests.handled_by', 'organizations.optional_features_off']);
      const [status] = await runner.query(`SELECT 'REJECTED'::feature_requests_status_enum::text AS s`);
      expect(status.s).toBe('REJECTED');
    } finally {
      await runner.release();
    }
  });
});
