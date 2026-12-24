import { describe, expect, it } from 'vitest';
import {
  buildOccupiedMap,
  computeAvailableSlots,
  computePlanStats,
  conflictsWithOccupiedMap,
  detectAutoExclusiveGroups,
  filterStage2Candidates,
  findPlanInternalConflicts,
  findSectionConflicts,
  formatWeeksCompact,
  generateCheatSheetText,
  generateSelectionCsv,
  mergeTeachingSection,
  orderSectionsForChecklist,
  parseTimePlaceString,
  parseWeekExpression,
  reorderChecklistIds,
  validateCourseSnapshot,
  type TeachingSection,
} from '../index';

function makeSection(overrides: Partial<TeachingSection> & { rawTimePlace: string }): TeachingSection {
  const courseCode = overrides.courseCode ?? 'TEST001';
  const sectionNo = overrides.sectionNo ?? '01';
  return {
    id: overrides.id ?? `${courseCode}#${sectionNo}`,
    courseCode,
    courseName: overrides.courseName ?? '测试课程',
    sectionNo,
    nature: overrides.nature ?? 'compulsory',
    sourceTab: overrides.sourceTab ?? 'recommended',
    credits: overrides.credits ?? 2,
    department: overrides.department ?? '计算机学院',
    teachers: overrides.teachers ?? ['张老师'],
    sessions: overrides.sessions ?? parseTimePlaceString(overrides.rawTimePlace),
    rawTimePlace: overrides.rawTimePlace,
    capacity: overrides.capacity ?? 50,
    enrolled: overrides.enrolled ?? 0,
    remaining: overrides.remaining ?? 50,
    genderLimit: overrides.genderLimit ?? 'none',
    remarks: overrides.remarks ?? [],
    sportName: overrides.sportName,
    generalCategory: overrides.generalCategory,
    isPreEnrolled: overrides.isPreEnrolled,
    isEnglish: overrides.isEnglish,
  };
}

describe('time-parser', () => {
  it('parses contiguous, discrete, and odd/even week expressions', () => {
    expect(parseWeekExpression('1-16周')).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16,
    ]);
    expect(parseWeekExpression('1-2周,9周,13周')).toEqual([1, 2, 9, 13]);
    expect(parseWeekExpression('1-8周(单)')).toEqual([1, 3, 5, 7]);
    expect(parseWeekExpression('2-8双周')).toEqual([2, 4, 6, 8]);
    expect(parseWeekExpression('11周')).toEqual([11]);
  });

  it('formats week numbers compactly', () => {
    expect(formatWeeksCompact([1, 2, 3, 4])).toBe('1-4周');
    expect(formatWeeksCompact([1, 2, 9, 13])).toBe('1-2,9,13周');
    expect(formatWeeksCompact([1, 3, 5, 7])).toBe('1-7单周');
    expect(formatWeeksCompact([2, 4, 6, 8])).toBe('2-8双周');
    expect(formatWeeksCompact([11])).toBe('11周');
  });

  it('parses SEU multi-segment split-week algorithm schedule', () => {
    const raw =
      '1-8周 星期二 3-4节 教四-10, 1-8周 星期四 3-4节 教四-10, 9-16周 星期二 2-5节 教四-102';
    const sessions = parseTimePlaceString(raw);
    expect(sessions).toHaveLength(3);
    expect(sessions[0]).toMatchObject({
      day: 2,
      startPeriod: 3,
      endPeriod: 4,
      weekLabel: '1-8周',
      room: '教四-10',
    });
    expect(sessions[1]).toMatchObject({
      day: 4,
      startPeriod: 3,
      endPeriod: 4,
      weekLabel: '1-8周',
      room: '教四-10',
    });
    expect(sessions[2]).toMatchObject({
      day: 2,
      startPeriod: 2,
      endPeriod: 5,
      weekLabel: '9-16周',
      room: '教四-102',
    });
  });

  it('parses discrete Saturday weeks without splitting internal commas', () => {
    const raw =
      '1-14周 星期一 6-7节 教四-20;1-14周 星期五 6-7节 教四-20;1-2周,9周,13周 星期六 6-9节 教四-203';
    const sessions = parseTimePlaceString(raw);
    expect(sessions).toHaveLength(3);
    expect(sessions[2]).toMatchObject({
      day: 6,
      startPeriod: 6,
      endPeriod: 9,
      weeks: [1, 2, 9, 13],
      weekLabel: '1-2,9,13周',
      room: '教四-203',
    });
  });

  it('preserves multi-word PE venues with parentheses', () => {
    const sessions = parseTimePlaceString(
      '1-16周 星期一 3-4节 九龙湖其它 体育馆二楼东门厅（一）',
    );
    expect(sessions).toHaveLength(1);
    expect(sessions[0]).toMatchObject({
      day: 1,
      startPeriod: 3,
      endPeriod: 4,
      room: '九龙湖其它 体育馆二楼东门厅（一）',
    });
  });

  it('inherits week prefix for shorthand separated by 、', () => {
    const sessions = parseTimePlaceString('1-8周 周二3-4节、周四3-4节');
    expect(sessions).toHaveLength(2);
    expect(sessions[0].weeks).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(sessions[1].weeks).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(sessions[1].day).toBe(4);
  });

  it('parses omitted-inner-周 shorthand without swallowing preceding room numbers', () => {
    const raw =
      '1-10周 星期二 11-13节 教一-204,1-4,6-8,10-16周 星期三 3-4节 教二-101';
    const sessions = parseTimePlaceString(raw);
    expect(sessions).toHaveLength(2);
    expect(sessions[0]).toMatchObject({
      day: 2,
      startPeriod: 11,
      endPeriod: 13,
      room: '教一-204',
    });
    expect(sessions[1]).toMatchObject({
      day: 3,
      startPeriod: 3,
      endPeriod: 4,
      weeks: [1, 2, 3, 4, 6, 7, 8, 10, 11, 12, 13, 14, 15, 16],
      room: '教二-101',
    });
  });

  it('parses repeated 节/第 period ranges like 第3节-第4节 and 3节-4节', () => {
    const s1 = parseTimePlaceString('1-16周 星期一 第3节-第4节 教一-101');
    expect(s1).toHaveLength(1);
    expect(s1[0]).toMatchObject({
      day: 1,
      startPeriod: 3,
      endPeriod: 4,
      room: '教一-101',
    });

    const s2 = parseTimePlaceString('1-8周 星期五 11节-13节 教三-205');
    expect(s2).toHaveLength(1);
    expect(s2[0]).toMatchObject({
      day: 5,
      startPeriod: 11,
      endPeriod: 13,
      room: '教三-205',
    });
  });
});

describe('conflict engine & Stage-2 filtering', () => {
  const algo = makeSection({
    courseCode: 'B09T0011',
    courseName: '算法设计与分析',
    credits: 3,
    rawTimePlace:
      '1-8周 星期二 3-4节 教四-102;1-8周 星期四 3-4节 教四-102;9-16周 星期二 2-5节 教四-102',
  });
  const mao = makeSection({
    courseCode: 'B15M0160',
    courseName: '毛概',
    credits: 3,
    rawTimePlace: '1-16周 星期二 8-10节 教四-102',
  });
  const pol = makeSection({
    courseCode: 'B15M0100',
    courseName: '形势与政策(4)',
    credits: 0.25,
    rawTimePlace: '13-16周 星期四 1-2节 教六-102',
  });
  const engThu = makeSection({
    courseCode: 'B17M0300',
    courseName: '高阶外语',
    sectionNo: '08',
    credits: 1,
    rawTimePlace: '1-12周 星期四 6-7节 教七-406',
  });
  const engMon = makeSection({
    courseCode: 'B17M0300',
    courseName: '高阶外语',
    sectionNo: '04',
    credits: 1,
    rawTimePlace: '1-12周 星期一 1-2节 教七-409',
  });

  it('detects exact partial-week conflict (13-16周 Thu period 2)', () => {
    const archPractice = makeSection({
      courseCode: 'B09H1030',
      courseName: '计算机组成原理专题实践',
      nature: 'elective',
      credits: 1,
      rawTimePlace: '9-16周 星期四 2-5节 教四-203',
    });
    const conflicts = findSectionConflicts(archPractice, [algo, mao, pol, engThu]);
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0].withSection.courseCode).toBe('B15M0100');
    expect(conflicts[0].overlaps[0]).toEqual({
      day: 4,
      periods: [2],
      weeks: [13, 14, 15, 16],
    });
  });

  it('allows non-overlapping weeks in the exact same day/period', () => {
    const firstHalf = makeSection({
      courseCode: 'B13M0020',
      courseName: '新中国史',
      sectionNo: '06',
      nature: 'limited',
      rawTimePlace: '1-8周 星期一 11-12节 教四-303',
    });
    const secondHalf = makeSection({
      courseCode: 'B15M1002',
      courseName: '改革开放史',
      sectionNo: '02',
      nature: 'limited',
      rawTimePlace: '9-16周 星期一 11-12节 教四-101',
    });
    expect(findPlanInternalConflicts([firstHalf, secondHalf])).toHaveLength(0);
  });

  it('dynamically unlocks Thu 6-7 PE classes when switching Foreign Language to Mon 1-2', () => {
    const peThu67 = makeSection({
      courseCode: 'B18M0040',
      courseName: '体育IV',
      sectionNo: '124',
      nature: 'pe',
      sourceTab: 'pe',
      sportName: '羽毛球课',
      credits: 0.5,
      rawTimePlace: '1-16周 星期四 6-7节 三号馆羽毛球',
    });
    const peSwimMale = makeSection({
      courseCode: 'B18M0040',
      courseName: '体育IV',
      sectionNo: '80',
      nature: 'pe',
      sourceTab: 'pe',
      sportName: '游泳课',
      credits: 0.5,
      genderLimit: 'male',
      rawTimePlace: '1-16周 星期二 6-7节 游泳馆',
    });

    const occWithEngThu = buildOccupiedMap([algo, mao, pol, engThu]);
    expect(conflictsWithOccupiedMap(peThu67, occWithEngThu).length).toBeGreaterThan(0);
    expect(conflictsWithOccupiedMap(peSwimMale, occWithEngThu)).toHaveLength(0);

    const stage2WithThu = filterStage2Candidates([peThu67, peSwimMale], {
      targetTabs: ['pe'],
      occupiedMap: occWithEngThu,
      excludeConflicts: true,
      hideMaleOnly: true,
    });
    expect(stage2WithThu.kept).toHaveLength(0);
    expect(stage2WithThu.droppedByConflict).toBe(1);
    expect(stage2WithThu.droppedByPreference).toBe(1);

    const occWithEngMon = buildOccupiedMap([algo, mao, pol, engMon]);
    const stage2WithMon = filterStage2Candidates([peThu67, peSwimMale], {
      targetTabs: ['pe'],
      occupiedMap: occWithEngMon,
      excludeConflicts: true,
      hideMaleOnly: true,
    });
    expect(stage2WithMon.kept.map((s) => s.sectionNo)).toEqual(['124']);

    const slots = computeAvailableSlots(occWithEngMon, [peThu67, peSwimMale]);
    expect(slots.map((s) => s.slotKey)).toEqual(['2-6-7', '4-6-7']);
  });

  it('auto-detects bilingual OS and Four Histories exclusive groups', () => {
    const osCn = makeSection({
      courseCode: 'BJSL0082',
      courseName: '操作系统',
      rawTimePlace: '1-14周 星期一 6-7节 教四-201',
    });
    const osEn = makeSection({
      courseCode: 'BJSL0083',
      courseName: '操作系统(全英文)',
      rawTimePlace: '1-14周 星期一 6-7节 教四-203',
    });
    const h1 = makeSection({
      courseCode: 'B13M0020',
      courseName: '新中国史',
      nature: 'limited',
      rawTimePlace: '1-8周 星期一 11-12节 教四-303',
    });
    const h2 = makeSection({
      courseCode: 'B15M1002',
      courseName: '改革开放史',
      nature: 'limited',
      rawTimePlace: '1-8周 星期一 11-12节 教四-101',
    });

    const groups = detectAutoExclusiveGroups([osCn, osEn, h1, h2]);
    expect(groups).toHaveLength(2);
    expect(groups.some((g) => g.courseCodes.includes('BJSL0082') && g.courseCodes.includes('BJSL0083'))).toBe(true);
    expect(groups.some((g) => g.courseCodes.includes('B13M0020') && g.courseCodes.includes('B15M1002'))).toBe(true);
  });

  it('computes accurate plan stats and exports valid CSV/text/snapshot', () => {
    const stats = computePlanStats([algo, mao, pol, engThu], 13);
    expect(stats.courseCount).toBe(4);
    expect(stats.totalCredits).toBe(7.25);
    // Week 13: algo (Tue 2-5 = 4) + mao (Tue 8-10 = 3) + pol (Thu 1-2 = 2) + engThu (1-12w = 0) = 9
    expect(stats.weeklyPeriods).toBe(9);
    expect(stats.maxPeriod).toBe(13);
    expect(stats.conflictPairs).toHaveLength(0);

    const csv = generateSelectionCsv([algo, pol], '方案A');
    expect(csv.startsWith('\uFEFF')).toBe(true);
    expect(csv).toContain('B09T0011');
    expect(csv).toContain('算法设计与分析');

    const text = generateCheatSheetText([algo, pol], '方案A');
    expect(text).toContain('B09T0011 [01]');
    expect(text).toContain('3.25 学分');

    const validation = validateCourseSnapshot({
      schemaVersion: '1.0.0',
      meta: {
        schoolId: 'seu',
        schoolName: '东南大学',
        semester: '2026-2027春',
        batchName: '预选课',
        allowCrossCampus: false,
        allowConflict: false,
        capturedAt: new Date().toISOString(),
        stage: 'stage1',
      },
      sections: [algo],
    });
    expect(validation.ok).toBe(true);
  });

  it('detects conflicts even when discrete week arrays are unsorted', () => {
    const a = makeSection({
      courseCode: 'UNSORT1',
      rawTimePlace: '1,3周 星期二 3-4节',
      sessions: [
        {
          day: 2,
          startPeriod: 3,
          endPeriod: 4,
          weeks: [3, 1],
          weekLabel: '1,3周',
          room: '教一-101',
        },
      ],
    });
    const b = makeSection({
      courseCode: 'UNSORT2',
      rawTimePlace: '2,4,3周 星期二 3-4节',
      sessions: [
        {
          day: 2,
          startPeriod: 3,
          endPeriod: 4,
          weeks: [2, 4, 3],
          weekLabel: '2-4周',
          room: '教一-102',
        },
      ],
    });

    const conflicts = findSectionConflicts(b, [a]);
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0].overlaps[0].weeks).toEqual([3]);

    const occ = buildOccupiedMap([a]);
    const hits = conflictsWithOccupiedMap(b, occ);
    expect(hits).toHaveLength(2);
    expect(hits[0].weeks).toEqual([3]);
  });

  it('merges cross-tab section observations without losing isPreEnrolled or sources', () => {
    const fromEnrolled = makeSection({
      courseCode: 'B18M0040',
      sectionNo: '62',
      nature: 'other',
      sourceTab: 'enrolled',
      isPreEnrolled: true,
      rawTimePlace: '1-16周 星期一 8-9节 三号馆',
    });
    const fromPe = makeSection({
      courseCode: 'B18M0040',
      sectionNo: '62',
      nature: 'pe',
      sourceTab: 'pe',
      sportName: '羽毛球课',
      isPreEnrolled: false,
      remaining: 5,
      rawTimePlace: '1-16周 星期一 8-9节 三号馆',
    });

    const merged = mergeTeachingSection(fromEnrolled, fromPe);
    expect(merged.isPreEnrolled).toBe(true);
    expect(merged.nature).toBe('pe');
    expect(merged.sportName).toBe('羽毛球课');
    expect(merged.remaining).toBe(5);
    expect(merged.sources).toEqual(['enrolled', 'pe']);
  });

  it('validates snapshot integrity strictly including plans and rejects prototype pollution', () => {
    const baseMeta = {
      schoolId: 'seu',
      schoolName: '东南大学',
      semester: '2026-2027春',
      batchName: '预选课',
      allowCrossCampus: false,
      allowConflict: false,
      capturedAt: new Date().toISOString(),
      stage: 'stage1' as const,
    };

    expect(
      validateCourseSnapshot({
        schemaVersion: '1.0.0',
        meta: baseMeta,
        sections: [{ ...algo, id: '__proto__' }],
      }).ok,
    ).toBe(false);

    expect(
      validateCourseSnapshot({
        schemaVersion: '1.0.0',
        meta: baseMeta,
        sections: [
          algo,
          { ...mao, id: algo.id }, // Duplicate id with different courseCode
        ],
      }).ok,
    ).toBe(false);

    expect(
      validateCourseSnapshot({
        schemaVersion: '1.0.0',
        meta: baseMeta,
        sections: [algo],
        plans: [
          {
            id: 'plan-a',
            name: '方案 A',
            selectedIds: ['NON_EXISTENT#01'],
            updatedAt: new Date().toISOString(),
          },
        ],
      }).ok,
    ).toBe(false);

    const validWithPlans = validateCourseSnapshot({
      schemaVersion: '1.0.0',
      meta: baseMeta,
      sections: [algo, mao],
      plans: [
        { id: 'plan-a', name: '方案 A', selectedIds: [algo.id], updatedAt: '2026-12-23T00:00:00Z' },
        { id: 'plan-b', name: '方案 B', selectedIds: [algo.id, mao.id], updatedAt: '2026-12-23T00:00:00Z' },
      ],
      activePlanId: 'plan-b',
    });
    expect(validWithPlans.ok).toBe(true);
    if (validWithPlans.ok) {
      expect(validWithPlans.snapshot.plans).toHaveLength(2);
      expect(validWithPlans.snapshot.activePlanId).toBe('plan-b');
    }
  });

  it('supports custom checklist ordering, drag reorder math, preserveOrder exports, and snapshot validation', () => {
    const gen = makeSection({
      courseCode: 'G001',
      courseName: '通选课A',
      nature: 'general',
      sourceTab: 'general',
      credits: 2,
      rawTimePlace: '1-16周 星期三 11-12节 教一-101',
    });
    const pe = makeSection({
      courseCode: 'P001',
      courseName: '体育IV',
      nature: 'pe',
      sourceTab: 'pe',
      sportName: '羽毛球课',
      credits: 0.5,
      rawTimePlace: '1-16周 星期四 6-7节 体育馆',
    });

    // Default order: compulsory (algo, mao) -> pe -> general
    expect(orderSectionsForChecklist([gen, pe, mao, algo]).map((s) => s.id)).toEqual([
      algo.id,
      mao.id,
      pe.id,
      gen.id,
    ]);

    // Custom order puts general & pe first, ignores unknown IDs, appends unranked in default order
    const customOrdered = orderSectionsForChecklist([gen, pe, mao, algo], [
      gen.id,
      'UNKNOWN#99',
      pe.id,
      gen.id,
    ]);
    expect(customOrdered.map((s) => s.id)).toEqual([gen.id, pe.id, algo.id, mao.id]);

    // Drag reorder slot math (both down, up, and no-op)
    const ids = ['A', 'B', 'C', 'D'];
    expect(reorderChecklistIds(ids, 0, 2)).toEqual(['B', 'A', 'C', 'D']);
    expect(reorderChecklistIds(ids, 0, 4)).toEqual(['B', 'C', 'D', 'A']);
    expect(reorderChecklistIds(ids, 3, 0)).toEqual(['D', 'A', 'B', 'C']);
    expect(reorderChecklistIds(ids, 2, 1)).toEqual(['A', 'C', 'B', 'D']);
    expect(reorderChecklistIds(ids, 1, 1)).toEqual(ids);
    expect(reorderChecklistIds(ids, 1, 2)).toEqual(ids);

    // CSV & cheat sheet respect preserveOrder while keeping default sort backwards-compatible
    const customCsv = generateSelectionCsv(customOrdered, '方案A', undefined, {
      preserveOrder: true,
    });
    expect(customCsv.indexOf('G001')).toBeLessThan(customCsv.indexOf('B09T0011'));
    const defaultCsv = generateSelectionCsv(customOrdered, '方案A');
    expect(defaultCsv.indexOf('B09T0011')).toBeLessThan(defaultCsv.indexOf('G001'));

    const customText = generateCheatSheetText(customOrdered, '方案A', undefined, {
      preserveOrder: true,
    });
    expect(customText).toContain('1. [通选] G001');
    expect(customText).toContain('2. [体育] P001');

    // Snapshot validation for checklistOrder
    const baseMeta = {
      schoolId: 'seu',
      schoolName: '东南大学',
      semester: '2026-2027春',
      batchName: '预选课',
      allowCrossCampus: false,
      allowConflict: false,
      capturedAt: new Date().toISOString(),
      stage: 'stage2' as const,
    };
    const validSnap = validateCourseSnapshot({
      schemaVersion: '1.0.0',
      meta: baseMeta,
      sections: [algo, pe, gen],
      plans: [
        {
          id: 'plan-a',
          name: '方案 A',
          selectedIds: [algo.id, gen.id],
          checklistOrder: [gen.id, pe.id, algo.id, gen.id],
          updatedAt: '2026-12-24T00:00:00Z',
        },
      ],
    });
    expect(validSnap.ok).toBe(true);
    if (validSnap.ok) {
      // Filtered to selectedIds and deduplicated
      expect(validSnap.snapshot.plans?.[0].checklistOrder).toEqual([gen.id, algo.id]);
    }

    expect(
      validateCourseSnapshot({
        schemaVersion: '1.0.0',
        meta: baseMeta,
        sections: [algo, gen],
        plans: [
          {
            id: 'plan-a',
            name: '方案 A',
            selectedIds: [algo.id, gen.id],
            checklistOrder: ['MISSING#01'],
            updatedAt: '2026-12-24T00:00:00Z',
          },
        ],
      }).ok,
    ).toBe(false);
  });
});
