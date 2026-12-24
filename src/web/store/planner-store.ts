import {
  SCHEMA_VERSION,
  detectAutoExclusiveGroups,
  findPlanInternalConflicts,
  getExclusivePeerCodes,
  mergeTeachingSection,
  validateCourseSnapshot,
  type BatchMeta,
  type CourseCategoryTab,
  type CourseSnapshot,
  type ExclusiveGroup,
  type SavedPlanSnapshot,
  type Stage2FetchStats,
  type TeachingSection,
} from '@core/index';

export type SavedPlan = SavedPlanSnapshot;

export interface PlannerPersistedState {
  version: string;
  meta: BatchMeta;
  sectionsById: Record<string, TeachingSection>;
  customExclusiveGroups: ExclusiveGroup[];
  plans: SavedPlan[];
  activePlanId: string;
  lastStage2Stats: Stage2FetchStats | null;
  refreshNotes?: string[];
}

export interface RefreshMergeOptions {
  stage: 'stage1' | 'stage2';
  meta?: BatchMeta;
  requestedTabs: CourseCategoryTab[];
  completeTabs?: CourseCategoryTab[];
  warnings?: string[];
  lastStage2Stats?: Stage2FetchStats | null;
}

const LEGACY_STORAGE_KEY = 'seu_xuanke_planner_state_v1';
const STORAGE_KEY = 'seu_xuanke_planner_state_v2';

let cacheDamagedProtected = false;

export function isCacheDamagedProtected(): boolean {
  return cacheDamagedProtected;
}

export function createEmptyPlannerState(): PlannerPersistedState {
  const defaultPlan: SavedPlan = {
    id: 'plan-a',
    name: '方案 A',
    selectedIds: [],
    updatedAt: new Date().toISOString(),
  };

  return {
    version: SCHEMA_VERSION,
    meta: {
      schoolId: 'seu',
      schoolName: '东南大学',
      semester: '',
      batchName: '尚未导入课程数据',
      allowCrossCampus: false,
      allowConflict: false,
      capturedAt: '',
      stage: 'empty',
    },
    sectionsById: {},
    customExclusiveGroups: [],
    plans: [defaultPlan],
    activePlanId: defaultPlan.id,
    lastStage2Stats: null,
    refreshNotes: [],
  };
}

export function pickDefaultCompulsoryIds(
  sections: TeachingSection[],
  exclusiveGroups: ExclusiveGroup[],
): string[] {
  const chosen: TeachingSection[] = [];
  const chosenCodes = new Set<string>();
  const compulsory = sections.filter((s) => s.nature === 'compulsory' || s.isPreEnrolled);

  // Prefer already-enrolled, non-English, and non-8am sections as clean initial skeleton
  const sorted = [...compulsory].sort((a, b) => {
    const score = (s: TeachingSection): number => {
      let val = 0;
      if (s.isPreEnrolled) val -= 100;
      if (s.isEnglish) val += 10;
      if (s.sessions.some((m) => m.startPeriod <= 2)) val += 5;
      return val;
    };
    return score(a) - score(b);
  });

  for (const sec of sorted) {
    if (chosenCodes.has(sec.courseCode)) continue;
    const peers = getExclusivePeerCodes(sec.courseCode, exclusiveGroups);
    let hasPeer = false;
    for (const p of peers) {
      if (chosenCodes.has(p)) {
        hasPeer = true;
        break;
      }
    }
    if (hasPeer) continue;

    chosen.push(sec);
    chosenCodes.add(sec.courseCode);
  }

  return chosen.map((s) => s.id);
}

export function buildInitialStateFromSnapshot(snapshot: CourseSnapshot): PlannerPersistedState {
  const sectionsById: Record<string, TeachingSection> = {};
  for (const sec of snapshot.sections) {
    sectionsById[sec.id] = mergeTeachingSection(sectionsById[sec.id], sec);
  }

  const allSections = Object.values(sectionsById);
  const autoGroups = detectAutoExclusiveGroups(allSections);
  const customExclusiveGroups = (snapshot.exclusiveGroups ?? []).filter((g) => !g.autoDetected);
  const allGroups = [...autoGroups, ...customExclusiveGroups];

  if (snapshot.plans && snapshot.plans.length > 0) {
    const validPlans: SavedPlan[] = snapshot.plans.map((p) => {
      const selectedIds = p.selectedIds.filter((id) =>
        Object.prototype.hasOwnProperty.call(sectionsById, id),
      );
      const selectedSet = new Set(selectedIds);
      const checklistOrder = p.checklistOrder
        ? [...new Set(p.checklistOrder)].filter((id) => selectedSet.has(id))
        : undefined;
      return {
        id: p.id,
        name: p.name,
        selectedIds,
        checklistOrder: checklistOrder && checklistOrder.length > 0 ? checklistOrder : undefined,
        updatedAt: p.updatedAt || new Date().toISOString(),
      };
    });
    const activePlanId = validPlans.some((p) => p.id === snapshot.activePlanId)
      ? (snapshot.activePlanId as string)
      : validPlans[0].id;

    return {
      version: SCHEMA_VERSION,
      meta: snapshot.meta,
      sectionsById,
      customExclusiveGroups,
      plans: validPlans,
      activePlanId,
      lastStage2Stats: null,
      refreshNotes: [],
    };
  }

  const defaultSelectedIds = pickDefaultCompulsoryIds(allSections, allGroups);

  const defaultPlan: SavedPlan = {
    id: 'plan-a',
    name: '方案 A',
    selectedIds: defaultSelectedIds,
    updatedAt: new Date().toISOString(),
  };

  return {
    version: SCHEMA_VERSION,
    meta: snapshot.meta,
    sectionsById,
    customExclusiveGroups,
    plans: [defaultPlan],
    activePlanId: defaultPlan.id,
    lastStage2Stats: null,
    refreshNotes: [],
  };
}

function sessionsSignature(sec: TeachingSection): string {
  return JSON.stringify(
    sec.sessions.map((m) => [m.day, m.startPeriod, m.endPeriod, m.weeks, m.room]),
  );
}

/**
 * Incrementally merges newly fetched sections into existing workspace state without
 * wiping saved plans, custom exclusive groups, or courses from other categories.
 */
export function mergeRefreshedSections(
  prevState: PlannerPersistedState,
  incomingSections: TeachingSection[],
  options: RefreshMergeOptions,
): PlannerPersistedState {
  const nextSectionsById: Record<string, TeachingSection> = { ...prevState.sectionsById };
  const completeTabs = options.completeTabs ?? [];

  // An enrolled-list refresh is authoritative only for the round that returned it.
  const incomingRound = options.meta?.batchId ?? prevState.meta.batchId;
  const rounds = [...(prevState.meta.roundIds ?? []), prevState.meta.batchId, incomingRound];
  const roundIds = [...new Set(rounds.filter((id): id is string => !!id))];
  const origin = (sec: TeachingSection) => sec.enrolledRoundIds ??
    (sec.isPreEnrolled ? [prevState.meta.batchId ?? 'legacy'] : []);
  if (completeTabs.includes('enrolled')) {
    for (const [id, old] of Object.entries(nextSectionsById)) {
      if (!old.isPreEnrolled) continue;
      const kept = origin(old).filter(r => r !== (incomingRound ?? 'legacy'));
      nextSectionsById[id] = { ...old, enrolledRoundIds: kept, isPreEnrolled: kept.length > 0 };
    }
  }
  for (const row of incomingSections) {
    const old = nextSectionsById[row.id];
    const owners = new Set(old ? origin(old) : []);
    if (row.isPreEnrolled || (row.sources ?? [row.sourceTab]).includes('enrolled')) {
      owners.add(incomingRound ?? 'legacy');
    }
    nextSectionsById[row.id] = {
      ...mergeTeachingSection(old, row), enrolledRoundIds: Array.from(owners),
      isPreEnrolled: owners.size > 0,
    };
  }

  const nextMeta: BatchMeta = options.meta
    ? {
        ...prevState.meta,
        ...options.meta,
        roundIds,
        program: options.meta.program ?? prevState.meta.program,
        campus: options.meta.campus ?? prevState.meta.campus,
      }
    : prevState.meta.stage === 'empty' && incomingSections.length > 0
      ? { ...prevState.meta, stage: options.stage, capturedAt: new Date().toISOString() }
      : prevState.meta;

  const isInitialBlankStage1 =
    options.stage === 'stage1' &&
    Object.keys(prevState.sectionsById).length === 0 &&
    prevState.plans.length === 1 &&
    prevState.plans[0].selectedIds.length === 0 &&
    incomingSections.length > 0;

  if (isInitialBlankStage1) {
    const allSections = Object.values(nextSectionsById);
    const allGroups = [
      ...detectAutoExclusiveGroups(allSections),
      ...prevState.customExclusiveGroups,
    ];
    const defaultIds = pickDefaultCompulsoryIds(allSections, allGroups);
    return {
      ...prevState,
      meta: nextMeta,
      sectionsById: nextSectionsById,
      plans: [
        {
          ...prevState.plans[0],
          selectedIds: defaultIds,
          updatedAt: new Date().toISOString(),
        },
      ],
      lastStage2Stats:
        options.lastStage2Stats !== undefined ? options.lastStage2Stats : prevState.lastStage2Stats,
      refreshNotes: options.warnings ? [...options.warnings] : [],
    };
  }

  const notes: string[] = [...(options.warnings ?? [])];

  for (const plan of prevState.plans) {
    for (const id of plan.selectedIds) {
      const prevSec = prevState.sectionsById[id];
      const nextSec = nextSectionsById[id];
      if (!prevSec || !nextSec) continue;

      const changes: string[] = [];
      if (Boolean(prevSec.isPreEnrolled) !== Boolean(nextSec.isPreEnrolled)) {
        changes.push(nextSec.isPreEnrolled ? '已变为正式已选' : '不再显示为正式已选');
      }
      if (prevSec.teachers.join(',') !== nextSec.teachers.join(',')) {
        changes.push('任课教师变动');
      }
      if (sessionsSignature(prevSec) !== sessionsSignature(nextSec)) {
        changes.push('上课时间/地点变动');
      }
      if (prevSec.capacity !== nextSec.capacity || prevSec.remaining !== nextSec.remaining) {
        changes.push(`余量 ${prevSec.remaining}/${prevSec.capacity} → ${nextSec.remaining}/${nextSec.capacity}`);
      }
      if (changes.length > 0) {
        notes.push(
          `${plan.name} ·《${nextSec.courseName}》[${nextSec.sectionNo}]：${changes.join('、')}`,
        );
      }
    }

    const prevPlanSections = plan.selectedIds
      .map((id) => prevState.sectionsById[id])
      .filter((s): s is TeachingSection => Boolean(s));
    const nextPlanSections = plan.selectedIds
      .map((id) => nextSectionsById[id])
      .filter((s): s is TeachingSection => Boolean(s));
    const prevConflictKeys = new Set(
      findPlanInternalConflicts(prevPlanSections).map((p) =>
        [p.sectionA.id, p.sectionB.id].sort().join('|'),
      ),
    );
    for (const pair of findPlanInternalConflicts(nextPlanSections)) {
      const key = [pair.sectionA.id, pair.sectionB.id].sort().join('|');
      if (!prevConflictKeys.has(key)) {
        notes.push(
          `${plan.name} 新增时间冲突：《${pair.sectionA.courseName}》[${pair.sectionA.sectionNo}] 与 《${pair.sectionB.courseName}》[${pair.sectionB.sectionNo}]`,
        );
      }
    }
  }

  return {
    ...prevState,
    meta: nextMeta,
    sectionsById: nextSectionsById,
    lastStage2Stats:
      options.lastStage2Stats !== undefined ? options.lastStage2Stats : prevState.lastStage2Stats,
    refreshNotes: notes,
  };
}

// Portal labels can include campus, week range and round-specific suffixes.
export function sameTerm(a: BatchMeta, b: BatchMeta): boolean {
  const term = (label: string) =>
    typeof label === 'string' && label.match(/\d{4}-\d{4}学年[春夏秋冬]季学期/)?.[0];
  const previous = term(a.semester);
  return a.schoolId === b.schoolId && !!previous && previous === term(b.semester);
}

export function hasRound(meta: BatchMeta, id: string): boolean {
  return meta.batchId === id || !!meta.roundIds?.includes(id);
}

export function loadPersistedState(): PlannerPersistedState {
  cacheDamagedProtected = false;
  try {
    // Clean up legacy v1 cache that previously held demo data
    window.localStorage.removeItem(LEGACY_STORAGE_KEY);
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      return createEmptyPlannerState();
    }

    const parsed = JSON.parse(raw) as PlannerPersistedState;
    if (
      parsed &&
      typeof parsed === 'object' &&
      parsed.meta &&
      typeof parsed.meta === 'object' &&
      parsed.sectionsById &&
      typeof parsed.sectionsById === 'object' &&
      !Array.isArray(parsed.sectionsById) &&
      Array.isArray(parsed.plans) &&
      parsed.plans.length > 0 &&
      Array.isArray(parsed.customExclusiveGroups) &&
      parsed.plans.every(
        (p) =>
          p &&
          typeof p.id === 'string' &&
          typeof p.name === 'string' &&
          Array.isArray(p.selectedIds) &&
          p.selectedIds.every(
            (id) =>
              typeof id === 'string' &&
              Object.prototype.hasOwnProperty.call(parsed.sectionsById, id),
          ) &&
          (p.checklistOrder === undefined ||
            (Array.isArray(p.checklistOrder) &&
              p.checklistOrder.every(
                (id) =>
                  typeof id === 'string' &&
                  Object.prototype.hasOwnProperty.call(parsed.sectionsById, id),
              ))),
      ) &&
      validateCourseSnapshot({
        schemaVersion: parsed.version,
        meta: parsed.meta,
        sections: Object.values(parsed.sectionsById),
        exclusiveGroups: parsed.customExclusiveGroups,
      }).ok
    ) {
      return {
        ...parsed,
        refreshNotes: Array.isArray(parsed.refreshNotes) ? parsed.refreshNotes : [],
      };
    }

    // Cache exists but failed integrity checks: protect it from being overwritten with empty state
    cacheDamagedProtected = true;
  } catch {
    // JSON parse failed or storage access threw: enable write protection if cache might be damaged
    cacheDamagedProtected = true;
  }
  return createEmptyPlannerState();
}

export function savePersistedState(state: PlannerPersistedState): string | null {
  if (cacheDamagedProtected) {
    return '检测到本地缓存损坏或不可访问，已开启写保护（避免覆盖原缓存）。请先备份当前内容，再点击右上角「清空重置」恢复自动保存。';
  }
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    return null;
  } catch {
    return '浏览器本地存储空间不足或写入被拒绝，本次修改未自动保存，请立即点击「备份快照」导出 JSON。';
  }
}

export function clearPersistedState(): void {
  cacheDamagedProtected = false;
  try {
    window.localStorage.removeItem(STORAGE_KEY);
    window.localStorage.removeItem(LEGACY_STORAGE_KEY);
  } catch {
    // ignore
  }
}

/**
 * Toggles a section in a plan. Selecting a section automatically swaps out any sibling section
 * with the same courseCode OR within any shared ExclusiveGroup (1-click parallel/track switch).
 */
export function toggleSectionInIds(
  currentIds: string[],
  targetId: string,
  sectionsById: Record<string, TeachingSection>,
  allExclusiveGroups: ExclusiveGroup[],
): string[] {
  if (currentIds.includes(targetId)) {
    return currentIds.filter((id) => id !== targetId);
  }
  const target = sectionsById[targetId];
  if (!target) return currentIds;

  const peerCodes = getExclusivePeerCodes(target.courseCode, allExclusiveGroups);
  const filtered = currentIds.filter((id) => {
    const sec = sectionsById[id];
    if (!sec) return false;
    return !peerCodes.has(sec.courseCode);
  });

  return [...filtered, targetId];
}

/**
 * Keeps a plan's custom checklistOrder synchronized when sections are added, removed, or swapped.
 * When a 1-for-1 swap happens (e.g. switching parallel class or exclusive track), the new section
 * inherits the previous section's exact slot.
 */
export function reconcileChecklistOrder(
  prevOrder: readonly string[] | undefined,
  prevSelectedIds: readonly string[],
  nextSelectedIds: readonly string[],
): string[] | undefined {
  if (!prevOrder || prevOrder.length === 0) return undefined;

  const prevSet = new Set(prevSelectedIds);
  const nextSet = new Set(nextSelectedIds);
  const removedIds = prevSelectedIds.filter((id) => !nextSet.has(id));
  const addedIds = nextSelectedIds.filter((id) => !prevSet.has(id));

  let mapped: string[];
  if (removedIds.length === 1 && addedIds.length === 1) {
    const [removedId] = removedIds;
    const [addedId] = addedIds;
    mapped = prevOrder.map((id) => (id === removedId ? addedId : id));
  } else {
    mapped = [...prevOrder];
  }

  const deduped: string[] = [];
  const seen = new Set<string>();
  for (const id of mapped) {
    if (nextSet.has(id) && !seen.has(id)) {
      seen.add(id);
      deduped.push(id);
    }
  }

  return deduped.length > 0 ? deduped : undefined;
}

export function buildSnapshotFromState(state: PlannerPersistedState): CourseSnapshot {
  const sections = Object.values(state.sectionsById);
  return {
    schemaVersion: SCHEMA_VERSION,
    meta: state.meta,
    sections,
    exclusiveGroups: [
      ...detectAutoExclusiveGroups(sections),
      ...state.customExclusiveGroups,
    ],
    plans: state.plans,
    activePlanId: state.activePlanId,
  };
}
