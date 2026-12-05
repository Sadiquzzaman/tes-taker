export enum FeatureGroup {
  QUESTION = 'Question',
  BRANDING = 'Branding',
  ANALYTICS = 'Analytics',
  NOTIFICATIONS = 'Notifications',
  PROCTORING = 'Proctoring',
  ATTENDANCE = 'Attendance',
  HOMEWORK = 'Homework',
  CALENDAR = 'Calendar',
  PERFORMANCE = 'Performance',
  COMMUNICATION = 'Communication',
  RESOURCES = 'Resources',
  IELTS = 'IELTS',
  INTEGRITY = 'Integrity',
  FEES = 'Fees',
}

export enum LimitKey {
  MAX_EXAMS_PER_MONTH = 'max_exams_per_month',
  MAX_TOTAL_EXAMS = 'max_total_exams',
  MAX_STUDENTS_PER_EXAM = 'max_students_per_exam',
  /** Students in the organisation's open sessions (FND-04 import; 0 or unset = unlimited). */
  MAX_STUDENTS = 'max_students',
  MAX_QUESTION_BANK_SIZE = 'max_question_bank_size',
  /** Total storage held by the organisation's files (FND-16; 0 or unset = unlimited). */
  MAX_STORAGE_MB = 'max_storage_mb',
  /** The plan's monthly SMS allowance (FND-13). Unlike the other limits, 0 means none, not unlimited. */
  SMS_CREDITS_PER_MONTH = 'sms_credits_per_month',
  /** Branches besides the main one (P12-06, FND-06; 0 or unset = unlimited). */
  MAX_BRANCHES = 'max_branches',
  /** Live-class hours a month (P12-06, IEL-16; used once live classes ship; 0 = unlimited). */
  LIVE_HOURS_PER_MONTH = 'live_hours_per_month',
  /** The most people in one live class (P12-06; 0 = unlimited). */
  LIVE_MAX_PARTICIPANTS = 'live_max_participants',
  /** The longest an organisation may keep recordings, in days (P12-06; 0 = unlimited). */
  RECORDING_RETENTION_DAYS = 'recording_retention_days',
  /** The longest students may still see an ended IELTS course, in days (P12-06; 0 = unlimited). */
  ENDED_COURSE_VISIBLE_DAYS = 'ended_course_visible_days',
}

export enum FeatureKey {
  ALLOW_GRADED_QUESTIONS = 'allow_graded_questions',
  ALLOW_UNGRADED_QUESTIONS = 'allow_ungraded_questions',
  ALLOW_PASSAGE_QUESTIONS = 'allow_passage_questions',
  ALLOW_MODEL_TESTS = 'allow_model_tests',
  ALLOW_QUESTION_IMAGES = 'allow_question_images',
  ALLOW_QUESTION_IMPORT_EXPORT = 'allow_question_import_export',
  ENABLE_REPORT_WATERMARK = 'enable_report_watermark',
  ADVANCED_ANALYTICS = 'advanced_analytics',
  STUDENT_RISK_SCORE = 'student_risk_score',
  GRAPHICAL_ANALYTICS = 'graphical_analytics',
  PERFORMANCE_GRAPHS = 'performance_graphs',
  PUSH_NOTIFICATIONS = 'push_notifications',
  SUSPICIOUS_ACTIVITY_NOTIFICATIONS = 'suspicious_activity_notifications',
  PROCTORING_TAB_SWITCH = 'proctoring_tab_switch',
  PROCTORING_FULLSCREEN_EXIT = 'proctoring_fullscreen_exit',
  PROCTORING_PAGE_REFRESH = 'proctoring_page_refresh',
  PROCTORING_COPY_PASTE = 'proctoring_copy_paste',
  PROCTORING_IDLE = 'proctoring_idle',
  PROCTORING_BROWSER_CHANGE = 'proctoring_browser_change',
  PROCTORING_NO_FACE = 'proctoring_no_face',
  PROCTORING_MULTIPLE_FACE = 'proctoring_multiple_face',
  PROCTORING_LOOKING_AWAY = 'proctoring_looking_away',
  PROCTORING_DEVTOOLS = 'proctoring_devtools',
  PROCTORING_DOUBLE_DISPLAY = 'proctoring_double_display',
  PROCTORING_PHONE = 'proctoring_phone',
  PROCTORING_VOICE = 'proctoring_voice',
  PROCTORING_VIDEO_MONITORING = 'proctoring_video_monitoring',
  PROCTORING_REAL_TIME_ALERTS = 'proctoring_real_time_alerts',
  PROCTORING_AUTO_DISQUALIFICATION = 'proctoring_auto_disqualification',
  /** Epic 1 (design §8.3). The method keys (attendance.zkteco, attendance.app_checkin, …) come with those methods. */
  ATTENDANCE = 'attendance',
  /** Homework: assign, submit, review and score (Epic 2). */
  HOMEWORK = 'homework',
  /** Calendar: weekly class routine, events and reminders (Epic 9). */
  CALENDAR = 'calendar',
  /** Epic 3 (P7): paper exam marks, behaviour ratings, weighted scores, dashboards and report cards. */
  PERFORMANCE = 'performance',
  /** Epic 7 (P9): group chat per subject class and private teacher–student chat. */
  CHAT = 'chat',
  /** Epic 8 (P9): the resource library — files and links shared with subject classes. */
  RESOURCES = 'resources',
  /** Epic 11 (P10): the IELTS workspace — profiles, IELTS tests in the computer-delivered format, bands. IELTS centres only. */
  IELTS = 'ielts',
  /** Epic 10 (P10-09): plagiarism checks between classmates' homework and IELTS Writing, with teacher review. */
  INTEGRITY = 'integrity',
  /** Monthly fee collection per batch (owner brief, 5 Dec 2026): who paid, who owes, totals and reminders. */
  FEES = 'fees',
  /** IEL-14 (P12): live classes inside the app with recording (switched on per plan once the video server runs). */
  LIVE_CLASSES = 'live_classes',
  /** IEL-14 (P12): online classes by a Zoom or Google Meet link (the cheaper option). */
  LIVE_CLASS_LINKS = 'live_class_links',
}

/**
 * Optional features (owner brief, 5 Dec 2026): an organisation created since then has these off
 * until a platform admin switches them on, whatever its plan includes. Everything else (classes,
 * tests, results, question types, proctoring) follows the plan as before.
 */
export const OPTIONAL_FEATURE_KEYS: FeatureKey[] = [
  FeatureKey.ATTENDANCE,
  FeatureKey.HOMEWORK,
  FeatureKey.CALENDAR,
  FeatureKey.PERFORMANCE,
  FeatureKey.CHAT,
  FeatureKey.RESOURCES,
  FeatureKey.INTEGRITY,
  FeatureKey.FEES,
];

export type PlanFeatures = Partial<Record<FeatureKey, boolean>>;
export type PlanLimits = Partial<Record<LimitKey, number>>;

export interface CatalogFeatureDefinition {
  key: FeatureKey;
  group: FeatureGroup;
  label: string;
  description?: string;
  /** Maps to frontend proctoring hook when applicable */
  proctoringHook?: string;
}

export interface CatalogLimitDefinition {
  key: LimitKey;
  label: string;
  description?: string;
  min?: number;
}

export const FEATURE_CATALOG: CatalogFeatureDefinition[] = [
  { key: FeatureKey.ALLOW_GRADED_QUESTIONS, group: FeatureGroup.QUESTION, label: 'Graded questions' },
  { key: FeatureKey.ALLOW_UNGRADED_QUESTIONS, group: FeatureGroup.QUESTION, label: 'Ungraded questions' },
  { key: FeatureKey.ALLOW_PASSAGE_QUESTIONS, group: FeatureGroup.QUESTION, label: 'Passage questions' },
  { key: FeatureKey.ALLOW_MODEL_TESTS, group: FeatureGroup.QUESTION, label: 'Model tests' },
  { key: FeatureKey.ALLOW_QUESTION_IMAGES, group: FeatureGroup.QUESTION, label: 'Question images' },
  { key: FeatureKey.ALLOW_QUESTION_IMPORT_EXPORT, group: FeatureGroup.QUESTION, label: 'Import / export questions' },
  { key: FeatureKey.ENABLE_REPORT_WATERMARK, group: FeatureGroup.BRANDING, label: 'Report watermark' },
  { key: FeatureKey.GRAPHICAL_ANALYTICS, group: FeatureGroup.ANALYTICS, label: 'Graphical analytics' },
  { key: FeatureKey.PERFORMANCE_GRAPHS, group: FeatureGroup.ANALYTICS, label: 'Performance graphs' },
  { key: FeatureKey.ADVANCED_ANALYTICS, group: FeatureGroup.ANALYTICS, label: 'Advanced analytics' },
  { key: FeatureKey.STUDENT_RISK_SCORE, group: FeatureGroup.ANALYTICS, label: 'Student risk score' },
  { key: FeatureKey.PUSH_NOTIFICATIONS, group: FeatureGroup.NOTIFICATIONS, label: 'Push notifications' },
  {
    key: FeatureKey.SUSPICIOUS_ACTIVITY_NOTIFICATIONS,
    group: FeatureGroup.NOTIFICATIONS,
    label: 'Suspicious activity notifications',
  },
  {
    key: FeatureKey.PROCTORING_TAB_SWITCH,
    group: FeatureGroup.PROCTORING,
    label: 'Tab switch detection',
    proctoringHook: 'useTabSwitchDetection',
  },
  {
    key: FeatureKey.PROCTORING_FULLSCREEN_EXIT,
    group: FeatureGroup.PROCTORING,
    label: 'Fullscreen exit detection',
    proctoringHook: 'useFullscreenExitDetection',
  },
  {
    key: FeatureKey.PROCTORING_PAGE_REFRESH,
    group: FeatureGroup.PROCTORING,
    label: 'Page refresh detection',
    proctoringHook: 'usePageRefreshDetection',
  },
  {
    key: FeatureKey.PROCTORING_COPY_PASTE,
    group: FeatureGroup.PROCTORING,
    label: 'Copy/paste detection',
    proctoringHook: 'useCopyPasteDetection',
  },
  {
    key: FeatureKey.PROCTORING_IDLE,
    group: FeatureGroup.PROCTORING,
    label: 'Idle detection',
    proctoringHook: 'useIdleDetection',
  },
  {
    key: FeatureKey.PROCTORING_BROWSER_CHANGE,
    group: FeatureGroup.PROCTORING,
    label: 'Browser change detection',
    proctoringHook: 'useBrowserChangeDetection',
  },
  {
    key: FeatureKey.PROCTORING_NO_FACE,
    group: FeatureGroup.PROCTORING,
    label: 'No face detection',
    proctoringHook: 'useNoFaceDetection',
  },
  {
    key: FeatureKey.PROCTORING_MULTIPLE_FACE,
    group: FeatureGroup.PROCTORING,
    label: 'Multiple face detection',
    proctoringHook: 'useMultipleFaceDetection',
  },
  {
    key: FeatureKey.PROCTORING_LOOKING_AWAY,
    group: FeatureGroup.PROCTORING,
    label: 'Looking away detection',
    proctoringHook: 'useLookingAwayDetection',
  },
  {
    key: FeatureKey.PROCTORING_DEVTOOLS,
    group: FeatureGroup.PROCTORING,
    label: 'DevTools detection',
    proctoringHook: 'useDevToolsDetection',
  },
  {
    key: FeatureKey.PROCTORING_DOUBLE_DISPLAY,
    group: FeatureGroup.PROCTORING,
    label: 'Double display detection',
    proctoringHook: 'useDoubleDisplayDetection',
  },
  {
    key: FeatureKey.PROCTORING_PHONE,
    group: FeatureGroup.PROCTORING,
    label: 'Phone detection',
    proctoringHook: 'usePhoneDetection',
  },
  {
    key: FeatureKey.PROCTORING_VOICE,
    group: FeatureGroup.PROCTORING,
    label: 'Voice detection',
    proctoringHook: 'useVoiceDetection',
  },
  {
    key: FeatureKey.PROCTORING_VIDEO_MONITORING,
    group: FeatureGroup.PROCTORING,
    label: 'Video monitoring',
    proctoringHook: 'useVideoMonitoring',
  },
  {
    key: FeatureKey.PROCTORING_REAL_TIME_ALERTS,
    group: FeatureGroup.PROCTORING,
    label: 'Real-time alerts',
    proctoringHook: 'useRealTimeAlerts',
  },
  {
    key: FeatureKey.PROCTORING_AUTO_DISQUALIFICATION,
    group: FeatureGroup.PROCTORING,
    label: 'Auto-disqualification',
    proctoringHook: 'autoDisqualify',
  },
  {
    key: FeatureKey.ATTENDANCE,
    group: FeatureGroup.ATTENDANCE,
    label: 'Attendance',
    description: 'Attendance settings, holidays, check-in and roll call',
  },
  {
    key: FeatureKey.HOMEWORK,
    group: FeatureGroup.HOMEWORK,
    label: 'Homework',
    description: 'Assign homework to subject classes, collect submissions and score them',
  },
  {
    key: FeatureKey.CALENDAR,
    group: FeatureGroup.CALENDAR,
    label: 'Calendar',
    description: 'Weekly class routine with clash warnings, events and reminders',
  },
  {
    key: FeatureKey.PERFORMANCE,
    group: FeatureGroup.PERFORMANCE,
    label: 'Performance & report cards',
    description: 'Paper exam marks, behaviour ratings, weighted scores, class dashboards and report cards',
  },
  {
    key: FeatureKey.CHAT,
    group: FeatureGroup.COMMUNICATION,
    label: 'Chat',
    description: 'Group chat for each subject class with comment threads, and private teacher–student chat',
  },
  {
    key: FeatureKey.RESOURCES,
    group: FeatureGroup.RESOURCES,
    label: 'Resource library',
    description: 'Notes, slides, PDFs, audio and links shared with subject classes, with download control and who opened them',
  },
  {
    key: FeatureKey.IELTS,
    group: FeatureGroup.IELTS,
    label: 'IELTS workspace',
    description: 'IELTS centres: student profiles, IELTS tests in the computer-delivered format, Writing and Speaking marking, bands',
  },
  {
    key: FeatureKey.INTEGRITY,
    group: FeatureGroup.INTEGRITY,
    label: 'Plagiarism checker',
    description: 'Compares classmates’ typed homework and IELTS Writing (Bangla and English), with matching passages side by side and teacher review',
  },
  {
    key: FeatureKey.FEES,
    group: FeatureGroup.FEES,
    label: 'Fee collection',
    description: 'Monthly fee sheet per batch: who paid, who owes, totals, discounts and reminder SMS to guardians',
  },
  {
    key: FeatureKey.LIVE_CLASSES,
    group: FeatureGroup.IELTS,
    label: 'Live classes',
    description: 'Online classes inside the app with video, screen sharing and recordings for the course’s students',
  },
  {
    key: FeatureKey.LIVE_CLASS_LINKS,
    group: FeatureGroup.IELTS,
    label: 'Online class links',
    description: 'Online classes by a Zoom or Google Meet link in the course timetable',
  },
];

export const LIMIT_CATALOG: CatalogLimitDefinition[] = [
  { key: LimitKey.MAX_EXAMS_PER_MONTH, label: 'Max exams per month', min: 0 },
  { key: LimitKey.MAX_TOTAL_EXAMS, label: 'Max total exams (lifetime)', min: 0 },
  { key: LimitKey.MAX_STUDENTS_PER_EXAM, label: 'Max students per exam', min: 1 },
  { key: LimitKey.MAX_STUDENTS, label: 'Max students', description: 'Students in open sessions; 0 = unlimited', min: 0 },
  { key: LimitKey.MAX_QUESTION_BANK_SIZE, label: 'Max question bank size', min: 0 },
  { key: LimitKey.MAX_STORAGE_MB, label: 'Max storage (MB)', description: 'Total storage held by files; 0 = unlimited', min: 0 },
  { key: LimitKey.SMS_CREDITS_PER_MONTH, label: 'SMS per month', description: 'Monthly SMS allowance; 0 = none', min: 0 },
  { key: LimitKey.MAX_BRANCHES, label: 'Branches', description: 'Branches besides the main one; 0 = unlimited', min: 0 },
  { key: LimitKey.LIVE_HOURS_PER_MONTH, label: 'Live-class hours per month', description: '0 = unlimited', min: 0 },
  { key: LimitKey.LIVE_MAX_PARTICIPANTS, label: 'People in one live class', description: '0 = unlimited', min: 0 },
  { key: LimitKey.RECORDING_RETENTION_DAYS, label: 'Recording retention (days)', description: 'The longest recordings may be kept; 0 = unlimited', min: 0 },
  { key: LimitKey.ENDED_COURSE_VISIBLE_DAYS, label: 'Ended courses visible (days)', description: 'The longest students may still see an ended course; 0 = unlimited', min: 0 },
];

export const ALL_FEATURE_KEYS = FEATURE_CATALOG.map((f) => f.key);
export const ALL_LIMIT_KEYS = LIMIT_CATALOG.map((l) => l.key);

export function defaultFeatures(): PlanFeatures {
  return ALL_FEATURE_KEYS.reduce((acc, key) => {
    acc[key] = false;
    return acc;
  }, {} as PlanFeatures);
}

export function defaultLimits(): PlanLimits {
  return ALL_LIMIT_KEYS.reduce((acc, key) => {
    acc[key] = 0;
    return acc;
  }, {} as PlanLimits);
}

export function mergeFeatures(base: PlanFeatures, overrides?: PlanFeatures | null): PlanFeatures {
  const merged = { ...defaultFeatures(), ...base };
  if (overrides) {
    Object.entries(overrides).forEach(([key, value]) => {
      if (value !== undefined && value !== null) {
        merged[key as FeatureKey] = Boolean(value);
      }
    });
  }
  return merged;
}

export function mergeLimits(base: PlanLimits, overrides?: PlanLimits | null): PlanLimits {
  const merged = { ...defaultLimits(), ...base };
  if (overrides) {
    Object.entries(overrides).forEach(([key, value]) => {
      if (value !== undefined && value !== null) {
        merged[key as LimitKey] = Number(value);
      }
    });
  }
  return merged;
}

export function validateFeaturesInput(features: Record<string, unknown>): PlanFeatures {
  const result: PlanFeatures = {};
  for (const key of ALL_FEATURE_KEYS) {
    if (features[key] !== undefined) {
      result[key] = Boolean(features[key]);
    }
  }
  return result;
}

export function validateLimitsInput(limits: Record<string, unknown>): PlanLimits {
  const result: PlanLimits = {};
  for (const key of ALL_LIMIT_KEYS) {
    if (limits[key] !== undefined) {
      const num = Number(limits[key]);
      if (!Number.isNaN(num) && num >= 0) {
        result[key] = num;
      }
    }
  }
  return result;
}

/** Seed presets — business logic uses keys, not plan slugs */
export const SEED_PLAN_PRESETS = {
  free: {
    slug: 'free',
    name: 'Free',
    description: 'Basic access with limited features',
    price_monthly: 0,
    price_half_yearly: 0,
    price_yearly: 0,
    sort_order: 1,
    features: {
      [FeatureKey.ALLOW_GRADED_QUESTIONS]: true,
      [FeatureKey.ENABLE_REPORT_WATERMARK]: true,
      [FeatureKey.PROCTORING_TAB_SWITCH]: true,
      [FeatureKey.PROCTORING_FULLSCREEN_EXIT]: true,
      [FeatureKey.PROCTORING_PAGE_REFRESH]: true,
    },
    limits: {
      [LimitKey.MAX_TOTAL_EXAMS]: 2,
      [LimitKey.MAX_STUDENTS_PER_EXAM]: 15,
      [LimitKey.SMS_CREDITS_PER_MONTH]: 50,
      [LimitKey.MAX_STORAGE_MB]: 500,
    },
  },
  basic: {
    slug: 'basic',
    name: 'Basic',
    description: 'For individual teachers getting started',
    price_monthly: 100,
    price_half_yearly: 500,
    price_yearly: 1000,
    sort_order: 2,
    features: {
      [FeatureKey.HOMEWORK]: true,
      [FeatureKey.CALENDAR]: true,
      [FeatureKey.PERFORMANCE]: true,
      [FeatureKey.CHAT]: true,
      [FeatureKey.RESOURCES]: true,
      [FeatureKey.IELTS]: true,
      [FeatureKey.ALLOW_GRADED_QUESTIONS]: true,
      [FeatureKey.ALLOW_UNGRADED_QUESTIONS]: true,
      [FeatureKey.ALLOW_QUESTION_IMPORT_EXPORT]: true,
      [FeatureKey.ENABLE_REPORT_WATERMARK]: true,
      [FeatureKey.PROCTORING_TAB_SWITCH]: true,
      [FeatureKey.PROCTORING_FULLSCREEN_EXIT]: true,
      [FeatureKey.PROCTORING_PAGE_REFRESH]: true,
      [FeatureKey.PROCTORING_COPY_PASTE]: true,
      [FeatureKey.PROCTORING_IDLE]: true,
      [FeatureKey.PROCTORING_BROWSER_CHANGE]: true,
    },
    limits: {
      [LimitKey.MAX_EXAMS_PER_MONTH]: 5,
      [LimitKey.MAX_STUDENTS_PER_EXAM]: 30,
      [LimitKey.SMS_CREDITS_PER_MONTH]: 300,
      [LimitKey.MAX_STORAGE_MB]: 2_048,
    },
  },
  premium: {
    slug: 'premium',
    name: 'Premium',
    description: 'Most popular — full features for serious educators',
    price_monthly: 300,
    price_half_yearly: 1650,
    price_yearly: 3000,
    sort_order: 3,
    features: {
      [FeatureKey.HOMEWORK]: true,
      [FeatureKey.CALENDAR]: true,
      [FeatureKey.PERFORMANCE]: true,
      [FeatureKey.CHAT]: true,
      [FeatureKey.RESOURCES]: true,
      [FeatureKey.IELTS]: true,
      [FeatureKey.INTEGRITY]: true,
      [FeatureKey.ALLOW_GRADED_QUESTIONS]: true,
      [FeatureKey.ALLOW_UNGRADED_QUESTIONS]: true,
      [FeatureKey.ALLOW_QUESTION_IMPORT_EXPORT]: true,
      [FeatureKey.ALLOW_QUESTION_IMAGES]: true,
      [FeatureKey.PROCTORING_TAB_SWITCH]: true,
      [FeatureKey.PROCTORING_FULLSCREEN_EXIT]: true,
      [FeatureKey.PROCTORING_PAGE_REFRESH]: true,
      [FeatureKey.PROCTORING_COPY_PASTE]: true,
      [FeatureKey.PROCTORING_IDLE]: true,
      [FeatureKey.PROCTORING_BROWSER_CHANGE]: true,
      [FeatureKey.PROCTORING_NO_FACE]: true,
      [FeatureKey.PROCTORING_MULTIPLE_FACE]: true,
      [FeatureKey.PROCTORING_LOOKING_AWAY]: true,
      [FeatureKey.PROCTORING_DEVTOOLS]: true,
      [FeatureKey.PROCTORING_DOUBLE_DISPLAY]: true,
      [FeatureKey.GRAPHICAL_ANALYTICS]: true,
      [FeatureKey.PERFORMANCE_GRAPHS]: true,
      [FeatureKey.ATTENDANCE]: true,
    },
    limits: {
      [LimitKey.MAX_EXAMS_PER_MONTH]: 5,
      [LimitKey.MAX_STUDENTS_PER_EXAM]: 80,
      [LimitKey.SMS_CREDITS_PER_MONTH]: 1_000,
      [LimitKey.MAX_STORAGE_MB]: 10_240,
    },
  },
  pro: {
    slug: 'pro',
    name: 'Pro',
    description: 'Enterprise-grade features for institutions',
    price_monthly: 500,
    price_half_yearly: 2800,
    price_yearly: 5000,
    sort_order: 4,
    features: {
      [FeatureKey.HOMEWORK]: true,
      [FeatureKey.CALENDAR]: true,
      [FeatureKey.PERFORMANCE]: true,
      [FeatureKey.CHAT]: true,
      [FeatureKey.RESOURCES]: true,
      [FeatureKey.IELTS]: true,
      [FeatureKey.INTEGRITY]: true,
      [FeatureKey.ALLOW_GRADED_QUESTIONS]: true,
      [FeatureKey.ALLOW_UNGRADED_QUESTIONS]: true,
      [FeatureKey.ALLOW_PASSAGE_QUESTIONS]: true,
      [FeatureKey.ALLOW_MODEL_TESTS]: true,
      [FeatureKey.ALLOW_QUESTION_IMAGES]: true,
      [FeatureKey.ALLOW_QUESTION_IMPORT_EXPORT]: true,
      [FeatureKey.PROCTORING_TAB_SWITCH]: true,
      [FeatureKey.PROCTORING_FULLSCREEN_EXIT]: true,
      [FeatureKey.PROCTORING_PAGE_REFRESH]: true,
      [FeatureKey.PROCTORING_COPY_PASTE]: true,
      [FeatureKey.PROCTORING_IDLE]: true,
      [FeatureKey.PROCTORING_BROWSER_CHANGE]: true,
      [FeatureKey.PROCTORING_NO_FACE]: true,
      [FeatureKey.PROCTORING_MULTIPLE_FACE]: true,
      [FeatureKey.PROCTORING_LOOKING_AWAY]: true,
      [FeatureKey.PROCTORING_DEVTOOLS]: true,
      [FeatureKey.PROCTORING_DOUBLE_DISPLAY]: true,
      [FeatureKey.PROCTORING_PHONE]: true,
      [FeatureKey.PROCTORING_VOICE]: true,
      [FeatureKey.PROCTORING_VIDEO_MONITORING]: true,
      [FeatureKey.PROCTORING_REAL_TIME_ALERTS]: true,
      [FeatureKey.PROCTORING_AUTO_DISQUALIFICATION]: true,
      [FeatureKey.ADVANCED_ANALYTICS]: true,
      [FeatureKey.STUDENT_RISK_SCORE]: true,
      [FeatureKey.GRAPHICAL_ANALYTICS]: true,
      [FeatureKey.PERFORMANCE_GRAPHS]: true,
      [FeatureKey.PUSH_NOTIFICATIONS]: true,
      [FeatureKey.SUSPICIOUS_ACTIVITY_NOTIFICATIONS]: true,
      [FeatureKey.ATTENDANCE]: true,
    },
    limits: {
      [LimitKey.MAX_EXAMS_PER_MONTH]: 50,
      [LimitKey.MAX_STUDENTS_PER_EXAM]: 200,
      [LimitKey.SMS_CREDITS_PER_MONTH]: 3_000,
      [LimitKey.MAX_STORAGE_MB]: 51_200,
    },
  },
} as const;
