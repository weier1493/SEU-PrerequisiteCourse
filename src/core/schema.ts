export const SCHEMA_VERSION = '1.0.0' as const;
export const BRIDGE_PROTOCOL = 'seu-xuanke-v1' as const;

export type CourseNature =
  | 'compulsory'
  | 'limited'
  | 'elective'
  | 'general'
  | 'pe'
  | 'other';

export const COURSE_NATURE_LABELS: Record<CourseNature, string> = {
  compulsory: '必修',
  limited: '限选',
  elective: '任选',
  general: '通选',
  pe: '体育',
  other: '其他',
};

export const COURSE_NATURE_ORDER: Record<CourseNature, number> = {
  compulsory: 1,
  pe: 2,
  limited: 3,
  elective: 4,
  general: 5,
  other: 6,
};

export type CourseCategoryTab =
  | 'special'
  | 'recommended'
  | 'pe'
  | 'general'
  | 'inPlan'
  | 'outPlan'
  | 'all'
  | 'enrolled';

export const CATEGORY_TAB_LABELS: Record<CourseCategoryTab, string> = {
  enrolled: '已选课程',
  special: '微专业 / 重修等专项课程',
  recommended: '系统推荐课程',
  pe: '体育项目',
  general: '通选课',
  inPlan: '方案内课程',
  outPlan: '方案外课程',
  all: '全校课程查询',
};

export type Weekday = 1 | 2 | 3 | 4 | 5 | 6 | 7;

export const WEEKDAY_LABELS: Record<Weekday, string> = {
  1: '星期一',
  2: '星期二',
  3: '星期三',
  4: '星期四',
  5: '星期五',
  6: '星期六',
  7: '星期日',
};

export const WEEKDAY_SHORT_LABELS: Record<Weekday, string> = {
  1: '周一',
  2: '周二',
  3: '周三',
  4: '周四',
  5: '周五',
  6: '周六',
  7: '周日',
};

export interface MeetingSession {
  day: Weekday;
  startPeriod: number;
  endPeriod: number;
  weeks: number[];
  weekLabel: string;
  room: string;
  campus?: string;
  raw?: string;
}

export type GenderRestriction = 'none' | 'male' | 'female';

export interface TeachingSection {
  /** Stable unique ID across snapshots, typically `${courseCode}#${sectionNo}` */
  id: string;
  courseCode: string;
  courseName: string;
  sectionNo: string;
  nature: CourseNature;
  sourceTab: CourseCategoryTab;
  enrolledRoundIds?: string[];
  credits: number;
  department: string;
  campus?: string;
  teachers: string[];
  /** Specific sport item for PE classes, e.g. 羽毛球课 / 游泳课 */
  sportName?: string;
  /** General education category, e.g. 人文类 / 社科类 / 自然科学 */
  generalCategory?: string;
  sessions: MeetingSession[];
  rawTimePlace: string;
  /** ISO timestamp when this section's quota/details were last fetched */
  fetchedAt?: string;
  /** All portal category tabs where this section was observed */
  sources?: CourseCategoryTab[];
  capacity: number;
  enrolled: number;
  remaining: number;
  genderLimit: GenderRestriction;
  remarks: string[];
  isPreEnrolled?: boolean;
  isEnglish?: boolean;
}

export interface BatchMeta {
  schoolId: string;
  schoolName: string;
  semester: string;
  batchId?: string;
  batchName: string;
  roundIds?: string[];
  campus?: string;
  program?: string;
  allowCrossCampus: boolean;
  allowConflict: boolean;
  selectionWindow?: string;
  capturedAt: string;
  stage: 'empty' | 'stage1' | 'stage2' | 'full';
}

export interface ExclusiveGroup {
  id: string;
  name: string;
  courseCodes: string[];
  autoDetected?: boolean;
  reason?: string;
}

export interface SavedPlanSnapshot {
  id: string;
  name: string;
  selectedIds: string[];
  /** Optional custom display/export order for the selection checklist (section IDs) */
  checklistOrder?: string[];
  updatedAt: string;
}

export interface CourseSnapshot {
  schemaVersion: string;
  meta: BatchMeta;
  sections: TeachingSection[];
  exclusiveGroups?: ExclusiveGroup[];
  plans?: SavedPlanSnapshot[];
  activePlanId?: string;
  warnings?: string[];
  completeTabs?: CourseCategoryTab[];
}

/**
 * Compact occupancy map keyed by `${day}-${period}` (e.g. "2-8"),
 * mapping to sorted unique week numbers (e.g. [1, 2, ..., 16]).
 */
export type OccupiedSlotMap = Record<string, number[]>;

export interface Stage2FilterQuery {
  targetTabs: CourseCategoryTab[];
  occupiedMap: OccupiedSlotMap;
  excludeConflicts: boolean;
  avoidEarly8am?: boolean;
  avoidEvening?: boolean;
  sportNames?: string[];
  generalCategories?: string[];
  hideMaleOnly?: boolean;
  hideFemaleOnly?: boolean;
  hideFull?: boolean;
  maxPagesPerTab?: number;
}

export interface Stage2FetchStats {
  scannedRaw: number;
  keptAfterFilter: number;
  droppedByConflict: number;
  droppedByPreference: number;
  tabsFetched: CourseCategoryTab[];
  completeTabs?: CourseCategoryTab[];
  pagesFetched: number;
  warnings: string[];
}

export interface Stage2FetchResult {
  batchId?: string;
  sections: TeachingSection[];
  stats: Stage2FetchStats;
}

export interface SchemaProbeEntry {
  urlPath: string;
  method: string;
  inferredTab?: CourseCategoryTab;
  teachingClassType?: string;
  requestParamKeys: string[];
  requestBodyKeys: string[];
  responseTopKeys: string[];
  sampleRowKeys: string[];
  sampleRowPreview: Record<string, string | number | boolean | null>;
  sampleTcKeys?: string[];
  sampleTcPreview?: Record<string, string | number | boolean | null>;
  capturedAt: string;
}

export interface SchemaProbeReport {
  schoolId: string;
  protocol: typeof BRIDGE_PROTOCOL;
  exportedAt: string;
  note: string;
  learnedTabs: CourseCategoryTab[];
  entries: SchemaProbeEntry[];
}

export interface BridgeHeartbeat {
  protocol: typeof BRIDGE_PROTOCOL;
  version: string;
  schoolId: string;
  portalUrl: string;
  portalOnline: boolean;
  batchId?: string;
  learnedTabs: CourseCategoryTab[];
  capturedCount: number;
  updatedAt: number;
}

export type BridgeAction = 'PING' | 'FETCH_STAGE1' | 'FETCH_STAGE2' | 'EXPORT_PROBE';

export interface BridgeRequest {
  protocol: typeof BRIDGE_PROTOCOL;
  requestId: string;
  action: BridgeAction;
  payload?: Stage2FilterQuery;
  timestamp: number;
}

export interface BridgeResponse {
  protocol: typeof BRIDGE_PROTOCOL;
  requestId: string;
  action: BridgeAction;
  ok: boolean;
  errorCode?:
    | 'SESSION_EXPIRED'
    | 'PORTAL_OFFLINE'
    | 'NO_TEMPLATE'
    | 'ADAPTER_ERROR'
    | 'TIMEOUT';
  errorMessage?: string;
  snapshot?: CourseSnapshot;
  stage2?: Stage2FetchResult;
  probe?: SchemaProbeReport;
  heartbeat?: BridgeHeartbeat;
  timestamp: number;
}
