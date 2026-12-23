import type {
  CourseCategoryTab,
  ExclusiveGroup,
  MeetingSession,
  OccupiedSlotMap,
  Stage2FilterQuery,
  TeachingSection,
  Weekday,
} from './schema';
import { WEEKDAY_SHORT_LABELS } from './schema';

/**
 * Merges two observations of the same TeachingSection across tabs/refreshes
 * without losing cross-tab sources, pre-enrolled flag, or specialized metadata.
 */
export function mergeTeachingSection(
  existing: TeachingSection | undefined,
  incoming: TeachingSection,
): TeachingSection {
  const incomingSources: CourseCategoryTab[] =
    incoming.sources && incoming.sources.length > 0 ? incoming.sources : [incoming.sourceTab];

  if (!existing) {
    return {
      ...incoming,
      sources: Array.from(new Set(incomingSources)),
    };
  }

  const existingSources: CourseCategoryTab[] =
    existing.sources && existing.sources.length > 0 ? existing.sources : [existing.sourceTab];
  const mergedSources = Array.from(new Set<CourseCategoryTab>([...existingSources, ...incomingSources]));

  // Keep specialized nature (pe/general) if another tab (e.g. enrolled/all) returned generic nature
  const keepExistingNature =
    ((existing.nature === 'pe' || existing.nature === 'general') &&
      incoming.nature !== 'pe' &&
      incoming.nature !== 'general') ||
    ((existing.nature === 'compulsory' || existing.nature === 'limited') &&
      incoming.nature === 'other');

  const useExistingSessions =
    incoming.sessions.length === 0 && !incoming.rawTimePlace && existing.sessions.length > 0;

  return {
    ...incoming,
    nature: keepExistingNature ? existing.nature : incoming.nature,
    sourceTab: incoming.sourceTab || existing.sourceTab,
    sources: mergedSources,
    isPreEnrolled: Boolean(existing.isPreEnrolled || incoming.isPreEnrolled),
    sportName: incoming.sportName || existing.sportName,
    generalCategory: incoming.generalCategory || existing.generalCategory,
    campus: incoming.campus || existing.campus,
    department: incoming.department || existing.department,
    teachers: incoming.teachers.length > 0 ? incoming.teachers : existing.teachers,
    sessions: useExistingSessions ? existing.sessions : incoming.sessions,
    rawTimePlace: incoming.rawTimePlace || existing.rawTimePlace,
    fetchedAt: incoming.fetchedAt || existing.fetchedAt,
    remarks: incoming.remarks.length > 0 ? incoming.remarks : existing.remarks,
  };
}

export function makeSlotKey(day: Weekday, period: number): string {
  return `${day}-${period}`;
}

export function buildOccupiedMap(sections: TeachingSection[]): OccupiedSlotMap {
  const temp = new Map<string, Set<number>>();
  for (const sec of sections) {
    for (const s of sec.sessions) {
      for (let p = s.startPeriod; p <= s.endPeriod; p++) {
        const key = makeSlotKey(s.day, p);
        let set = temp.get(key);
        if (!set) {
          set = new Set<number>();
          temp.set(key, set);
        }
        for (const w of s.weeks) {
          set.add(w);
        }
      }
    }
  }

  const map: OccupiedSlotMap = {};
  for (const [key, set] of temp.entries()) {
    map[key] = Array.from(set).sort((a, b) => a - b);
  }
  return map;
}

function intersectWeeks(a: number[], b: number[]): number[] {
  if (a.length === 0 || b.length === 0) return [];
  const other = new Set(b);
  const common = new Set<number>();
  for (const w of a) {
    if (other.has(w)) common.add(w);
  }
  return Array.from(common).sort((x, y) => x - y);
}

export interface SessionOverlap {
  day: Weekday;
  periods: number[];
  weeks: number[];
}

export function checkSessionOverlap(
  a: MeetingSession,
  b: MeetingSession,
): SessionOverlap | null {
  if (a.day !== b.day) return null;
  const pStart = Math.max(a.startPeriod, b.startPeriod);
  const pEnd = Math.min(a.endPeriod, b.endPeriod);
  if (pStart > pEnd) return null;

  const weeks = intersectWeeks(a.weeks, b.weeks);
  if (weeks.length === 0) return null;

  const periods: number[] = [];
  for (let p = pStart; p <= pEnd; p++) periods.push(p);

  return { day: a.day, periods, weeks };
}

export interface SectionConflictDetail {
  withSection: TeachingSection;
  overlaps: SessionOverlap[];
}

/**
 * Checks whether a candidate section conflicts with any section in `selectedSections`.
 * Pass `ignoreCourseCodes` to skip comparing against courses in the same courseCode or exclusive group.
 */
export function findSectionConflicts(
  candidate: TeachingSection,
  selectedSections: TeachingSection[],
  ignoreCourseCodes?: Set<string>,
): SectionConflictDetail[] {
  const conflicts: SectionConflictDetail[] = [];

  for (const existing of selectedSections) {
    if (existing.id === candidate.id) continue;
    if (existing.courseCode === candidate.courseCode) continue;
    if (ignoreCourseCodes?.has(existing.courseCode)) continue;

    const overlaps: SessionOverlap[] = [];
    for (const s1 of candidate.sessions) {
      for (const s2 of existing.sessions) {
        const hit = checkSessionOverlap(s1, s2);
        if (hit) overlaps.push(hit);
      }
    }

    if (overlaps.length > 0) {
      conflicts.push({ withSection: existing, overlaps });
    }
  }

  return conflicts;
}

export interface OccupiedSlotHit {
  day: Weekday;
  period: number;
  weeks: number[];
}

/**
 * Fast conflict check against a serialized OccupiedSlotMap (used in Stage-2 streaming filter).
 */
export function conflictsWithOccupiedMap(
  candidate: TeachingSection,
  occupiedMap: OccupiedSlotMap,
): OccupiedSlotHit[] {
  const hits: OccupiedSlotHit[] = [];

  for (const s of candidate.sessions) {
    for (let p = s.startPeriod; p <= s.endPeriod; p++) {
      const occWeeks = occupiedMap[makeSlotKey(s.day, p)];
      if (!occWeeks || occWeeks.length === 0) continue;
      const common = intersectWeeks(s.weeks, occWeeks);
      if (common.length > 0) {
        hits.push({ day: s.day, period: p, weeks: common });
      }
    }
  }

  return hits;
}

export interface PlanConflictPair {
  sectionA: TeachingSection;
  sectionB: TeachingSection;
  overlaps: SessionOverlap[];
}

export function findPlanInternalConflicts(
  selectedSections: TeachingSection[],
): PlanConflictPair[] {
  const pairs: PlanConflictPair[] = [];
  for (let i = 0; i < selectedSections.length; i++) {
    for (let j = i + 1; j < selectedSections.length; j++) {
      const a = selectedSections[i];
      const b = selectedSections[j];
      const overlaps: SessionOverlap[] = [];
      for (const s1 of a.sessions) {
        for (const s2 of b.sessions) {
          const hit = checkSessionOverlap(s1, s2);
          if (hit) overlaps.push(hit);
        }
      }
      if (overlaps.length > 0) {
        pairs.push({ sectionA: a, sectionB: b, overlaps });
      }
    }
  }
  return pairs;
}

export function normalizeBaseCourseName(name: string): string {
  return name
    .replace(/[（(][^）)]*(?:全英文|英文|双语|实验班|荣誉|研讨|中文)[^）)]*[)）]/g, '')
    .replace(/\s+/g, '')
    .trim();
}

const FOUR_HISTORIES_KEYWORDS = [
  '新中国史',
  '社会主义发展史',
  '改革开放史',
  '中国共产党简史',
  '党史',
];

/**
 * Automatically detects cross-courseCode mutually exclusive groups:
 * 1. Bilingual/parallel track variants sharing the same normalized course name
 *    (e.g., BJSL0082 操作系统 vs BJSL0083 操作系统(全英文))
 * 2. "四史" limited-elective groups (choose 1 of 3/4)
 */
export function detectAutoExclusiveGroups(sections: TeachingSection[]): ExclusiveGroup[] {
  const byBaseName = new Map<string, Set<string>>();
  const fourHistoriesCodes = new Set<string>();

  for (const sec of sections) {
    const base = normalizeBaseCourseName(sec.courseName);
    if (base) {
      let set = byBaseName.get(base);
      if (!set) {
        set = new Set<string>();
        byBaseName.set(base, set);
      }
      set.add(sec.courseCode);
    }

    if (
      sec.nature === 'limited' &&
      FOUR_HISTORIES_KEYWORDS.some((kw) => sec.courseName.includes(kw))
    ) {
      fourHistoriesCodes.add(sec.courseCode);
    }
  }

  const groups: ExclusiveGroup[] = [];

  for (const [baseName, codeSet] of byBaseName.entries()) {
    if (codeSet.size >= 2) {
      const codes = Array.from(codeSet).sort();
      groups.push({
        id: `auto-name-${codes.join('_')}`,
        name: `${baseName}（平行/语言互斥）`,
        courseCodes: codes,
        autoDetected: true,
        reason: '同名不同课程号（如中文/全英文平行课），通常只需修读其一',
      });
    }
  }

  if (fourHistoriesCodes.size >= 2) {
    const codes = Array.from(fourHistoriesCodes).sort();
    groups.push({
      id: `auto-four-histories-${codes.join('_')}`,
      name: '“四史”类限选课组',
      courseCodes: codes,
      autoDetected: true,
      reason: '四史类限选课程，一般按培养方案选修其中一门即可',
    });
  }

  return groups;
}

export function getExclusivePeerCodes(
  courseCode: string,
  groups: ExclusiveGroup[],
): Set<string> {
  const peers = new Set<string>([courseCode]);
  for (const g of groups) {
    if (g.courseCodes.includes(courseCode)) {
      for (const c of g.courseCodes) peers.add(c);
    }
  }
  return peers;
}

export interface Stage2FilterOutput {
  kept: TeachingSection[];
  droppedByConflict: number;
  droppedByPreference: number;
}

/**
 * Deterministic Stage-2 filter shared by BOTH the Userscript (streaming drop before transmit)
 * and the Web App (local re-filtering).
 */
export function filterStage2Candidates(
  candidates: TeachingSection[],
  query: Stage2FilterQuery,
): Stage2FilterOutput {
  const kept: TeachingSection[] = [];
  let droppedByConflict = 0;
  let droppedByPreference = 0;

  const sportSet =
    query.sportNames && query.sportNames.length > 0 ? new Set(query.sportNames) : null;
  const genCatSet =
    query.generalCategories && query.generalCategories.length > 0
      ? new Set(query.generalCategories)
      : null;

  for (const sec of candidates) {
    if (query.excludeConflicts) {
      const hits = conflictsWithOccupiedMap(sec, query.occupiedMap);
      if (hits.length > 0) {
        droppedByConflict++;
        continue;
      }
    }

    if (query.avoidEarly8am && sec.sessions.some((s) => s.startPeriod <= 2)) {
      droppedByPreference++;
      continue;
    }

    if (query.avoidEvening && sec.sessions.some((s) => s.endPeriod >= 11)) {
      droppedByPreference++;
      continue;
    }

    if (query.hideMaleOnly && sec.genderLimit === 'male') {
      droppedByPreference++;
      continue;
    }

    if (query.hideFemaleOnly && sec.genderLimit === 'female') {
      droppedByPreference++;
      continue;
    }

    if (query.hideFull && sec.remaining <= 0 && sec.capacity > 0) {
      droppedByPreference++;
      continue;
    }

    if (sportSet && sec.nature === 'pe') {
      if (!sec.sportName || !sportSet.has(sec.sportName)) {
        droppedByPreference++;
        continue;
      }
    }

    if (genCatSet && sec.nature === 'general') {
      if (!sec.generalCategory || !genCatSet.has(sec.generalCategory)) {
        droppedByPreference++;
        continue;
      }
    }

    kept.push(sec);
  }

  return { kept, droppedByConflict, droppedByPreference };
}

export interface AvailableSlotSummary {
  slotKey: string;
  day: Weekday;
  startPeriod: number;
  endPeriod: number;
  label: string;
  count: number;
}

/**
 * Aggregates conflict-free candidate sections into distinct (day, startPeriod, endPeriod) slots
 * so the timetable grid ONLY highlights slots that actually have >=1 real available class.
 */
export function computeAvailableSlots(
  occupiedMap: OccupiedSlotMap,
  candidates: TeachingSection[],
): AvailableSlotSummary[] {
  const map = new Map<string, AvailableSlotSummary>();

  for (const sec of candidates) {
    if (sec.sessions.length === 0) continue;
    if (conflictsWithOccupiedMap(sec, occupiedMap).length > 0) continue;

    // Group by each session slot (for PE almost always 1 session per class)
    const countedInSection = new Set<string>();
    for (const s of sec.sessions) {
      const key = `${s.day}-${s.startPeriod}-${s.endPeriod}`;
      if (countedInSection.has(key)) continue;
      countedInSection.add(key);

      const existing = map.get(key);
      if (existing) {
        existing.count++;
      } else {
        map.set(key, {
          slotKey: key,
          day: s.day,
          startPeriod: s.startPeriod,
          endPeriod: s.endPeriod,
          label: `${WEEKDAY_SHORT_LABELS[s.day]} ${s.startPeriod}-${s.endPeriod}节`,
          count: 1,
        });
      }
    }
  }

  return Array.from(map.values()).sort((a, b) => {
    if (a.day !== b.day) return a.day - b.day;
    if (a.startPeriod !== b.startPeriod) return a.startPeriod - b.startPeriod;
    return a.endPeriod - b.endPeriod;
  });
}

export interface PlanStats {
  courseCount: number;
  totalCredits: number;
  weeklyPeriods: number;
  early8amCount: number;
  eveningCount: number;
  conflictPairs: PlanConflictPair[];
  maxPeriod: number;
  hasSaturday: boolean;
  hasSunday: boolean;
}

export function computePlanStats(
  selectedSections: TeachingSection[],
  weekFilter: number,
): PlanStats {
  const courseCodes = new Set<string>();
  let totalCredits = 0;
  let weeklyPeriods = 0;
  let early8amCount = 0;
  let eveningCount = 0;
  let maxPeriod = 13;
  let hasSaturday = false;
  let hasSunday = false;

  const evalWeek = weekFilter > 0 ? weekFilter : 1;

  for (const sec of selectedSections) {
    if (!courseCodes.has(sec.courseCode)) {
      courseCodes.add(sec.courseCode);
      totalCredits += sec.credits;
    }

    for (const s of sec.sessions) {
      if (s.endPeriod > maxPeriod) maxPeriod = s.endPeriod;
      if (s.day === 6) hasSaturday = true;
      if (s.day === 7) hasSunday = true;

      const active = weekFilter === 0 ? s.weeks.includes(evalWeek) : s.weeks.includes(weekFilter);
      if (active) {
        weeklyPeriods += s.endPeriod - s.startPeriod + 1;
      }
      if (s.startPeriod <= 2) early8amCount++;
      if (s.endPeriod >= 11) eveningCount++;
    }
  }

  // Round to 2 decimal places to avoid floating-point artifacts (e.g. 17.75 + 0.5)
  totalCredits = Math.round(totalCredits * 100) / 100;

  return {
    courseCount: courseCodes.size,
    totalCredits,
    weeklyPeriods,
    early8amCount,
    eveningCount,
    conflictPairs: findPlanInternalConflicts(selectedSections),
    maxPeriod,
    hasSaturday,
    hasSunday,
  };
}
