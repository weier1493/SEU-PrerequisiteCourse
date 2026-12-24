import { describe, expect, it, vi } from 'vitest';
import {
  SCHEMA_VERSION,
  buildOccupiedMap,
  computeAvailableSlots,
  computePlanStats,
  detectAutoExclusiveGroups,
  filterStage2Candidates,
  parseTimePlaceString,
  validateCourseSnapshot,
  type CourseSnapshot,
  type TeachingSection,
} from '@core/index';
import {
  buildInitialStateFromSnapshot,
  buildSnapshotFromState,
  clearPersistedState,
  createEmptyPlannerState,
  isCacheDamagedProtected,
  loadPersistedState,
  mergeRefreshedSections,
  reconcileChecklistOrder,
  savePersistedState,
  sameTerm,
  hasRound,
  toggleSectionInIds,
} from '@web/store/planner-store';
import { XuankeBridgeClient } from '@web/bridge/client';

function sec(
  courseCode: string,
  courseName: string,
  sectionNo: string,
  nature: TeachingSection['nature'],
  credits: number,
  rawTimePlace: string,
  extra?: Partial<TeachingSection>,
): TeachingSection {
  return {
    id: `${courseCode}#${sectionNo}`,
    courseCode,
    courseName,
    sectionNo,
    nature,
    sourceTab: nature === 'pe' ? 'pe' : 'recommended',
    credits,
    department: '测试院系',
    teachers: ['测试教师'],
    sessions: parseTimePlaceString(rawTimePlace),
    rawTimePlace,
    capacity: 50,
    enrolled: 0,
    remaining: 50,
    genderLimit: 'none',
    remarks: [],
    ...extra,
  };
}

describe('clean-slate planner workflow', () => {
  it('starts from an empty blank state with zero preloaded courses', () => {
    const empty = createEmptyPlannerState();
    expect(empty.meta.stage).toBe('empty');
    expect(Object.keys(empty.sectionsById)).toHaveLength(0);
    expect(empty.plans).toHaveLength(1);
    expect(empty.plans[0].selectedIds).toHaveLength(0);
  });

  it('handles Stage 1 skeleton import, exclusive group swap, and Stage 2 dynamic slot unlock', () => {
    const stage1Sections: TeachingSection[] = [
      sec('B09T0011', '算法设计与分析', '03', 'compulsory', 3, '1-8周 星期二 3-4节 教四-102;9-16周 星期二 2-5节 教四-102'),
      sec('BJSL0082', '操作系统', '03', 'compulsory', 4, '1-14周 星期一 6-7节 教四-201;1-14周 星期五 6-7节 教四-201'),
      sec(
        'BJSL0083',
        '操作系统(全英文)',
        '01',
        'compulsory',
        4,
        '1-14周 星期一 6-7节 教四-203;1-14周 星期五 6-7节 教四-203;1-2周,9周,13周 星期六 6-9节 教四-203',
        { isEnglish: true },
      ),
      sec('B17M0300', '高阶外语', '08', 'compulsory', 1, '1-12周 星期四 6-7节 教七-406'),
      sec('B17M0300', '高阶外语', '04', 'compulsory', 1, '1-12周 星期一 1-2节 教七-409'),
    ];

    const snap: CourseSnapshot = {
      schemaVersion: SCHEMA_VERSION,
      meta: {
        schoolId: 'seu',
        schoolName: '东南大学',
        semester: '2026-2027春',
        batchName: '测试批次',
        allowCrossCampus: false,
        allowConflict: false,
        capturedAt: new Date().toISOString(),
        stage: 'stage1',
      },
      sections: stage1Sections,
      exclusiveGroups: detectAutoExclusiveGroups(stage1Sections),
    };

    const state = buildInitialStateFromSnapshot(snap);
    const groups = detectAutoExclusiveGroups(stage1Sections);
    const initialSelected = state.plans[0].selectedIds.map((id) => state.sectionsById[id]);

    expect(computePlanStats(initialSelected, 1).conflictPairs).toHaveLength(0);
    expect(initialSelected.some((s) => s.courseCode === 'BJSL0082')).toBe(true);
    expect(initialSelected.some((s) => s.id === 'B17M0300#08')).toBe(true);

    // Stage 2 PE candidates (one on Thu 6-7 conflicts with Eng Thu 6-7; one on Mon 8-9 is free)
    const peCandidates = [
      sec('B18M0040', '体育IV', '62', 'pe', 0.5, '1-16周 星期一 8-9节 三号馆羽毛球', { sportName: '羽毛球课' }),
      sec('B18M0040', '体育IV', '124', 'pe', 0.5, '1-16周 星期四 6-7节 三号馆羽毛球', { sportName: '羽毛球课' }),
      sec('B18M0040', '体育IV', '80', 'pe', 0.5, '1-16周 星期二 6-7节 游泳馆', {
        sportName: '游泳课',
        genderLimit: 'male',
      }),
    ];

    const occThu = buildOccupiedMap(initialSelected);
    const resThuFemale = filterStage2Candidates(peCandidates, {
      targetTabs: ['pe'],
      occupiedMap: occThu,
      excludeConflicts: true,
      hideMaleOnly: true,
    });
    expect(resThuFemale.kept.map((s) => s.sectionNo)).toEqual(['62']);
    expect(resThuFemale.droppedByConflict).toBe(1);
    expect(resThuFemale.droppedByPreference).toBe(1);

    // Switch Foreign Language to Mon 1-2 -> unlocks Thu 6-7 PE
    const idsMon = toggleSectionInIds(state.plans[0].selectedIds, 'B17M0300#04', state.sectionsById, groups);
    const occMon = buildOccupiedMap(idsMon.map((id) => state.sectionsById[id]));
    const resMon = filterStage2Candidates(peCandidates, {
      targetTabs: ['pe'],
      occupiedMap: occMon,
      excludeConflicts: true,
      hideMaleOnly: false,
    });
    expect(resMon.kept).toHaveLength(3);
    expect(computeAvailableSlots(occMon, resMon.kept)).toHaveLength(3);

    // Swap OS CN -> OS EN via exclusive group
    const idsEnOs = toggleSectionInIds(idsMon, 'BJSL0083#01', state.sectionsById, groups);
    const selEnOs = idsEnOs.map((id) => state.sectionsById[id]);
    expect(selEnOs.some((s) => s.courseCode === 'BJSL0082')).toBe(false);
    expect(selEnOs.some((s) => s.courseCode === 'BJSL0083')).toBe(true);
    expect(computePlanStats(selEnOs, 1).hasSaturday).toBe(true);
  });

  it('preserves multi-plan selections, custom exclusive groups, and Stage-2 cache on Stage-1 refresh with diff alerts', () => {
    const algo = sec('B09T0011', '算法设计与分析', '03', 'compulsory', 3, '1-8周 星期二 3-4节 教四-102');
    const os = sec('BJSL0082', '操作系统', '03', 'compulsory', 4, '1-14周 星期一 6-7节 教四-201');
    const pe = sec('B18M0040', '体育IV', '62', 'pe', 0.5, '1-16周 星期一 8-9节 三号馆', {
      sportName: '羽毛球课',
      sourceTab: 'pe',
    });

    const baseMeta = {
      schoolId: 'seu',
      schoolName: '东南大学',
      semester: '2026-2027春',
      batchId: 'batch-1',
      batchName: '预选课',
      allowCrossCampus: false,
      allowConflict: false,
      capturedAt: '2026-12-23T00:00:00Z',
      stage: 'stage1' as const,
    };

    // Initial blank Stage-1 pull populates default skeleton
    let state = mergeRefreshedSections(createEmptyPlannerState(), [algo, os], {
      stage: 'stage1',
      meta: baseMeta,
      requestedTabs: ['enrolled', 'recommended'],
      completeTabs: ['recommended'],
    });
    expect(state.plans[0].selectedIds).toHaveLength(2);

    // Add Stage-2 PE, a custom exclusive group, and a second plan B
    state = mergeRefreshedSections(state, [pe], {
      stage: 'stage2',
      requestedTabs: ['pe'],
      completeTabs: ['pe'],
    });
    state = {
      ...state,
      customExclusiveGroups: [
        { id: 'custom-1', name: '自定义组', courseCodes: ['B09T0011', 'BJSL0082'] },
      ],
      plans: [
        { ...state.plans[0], selectedIds: [algo.id, os.id, pe.id] },
        { id: 'plan-b', name: '方案 B', selectedIds: [algo.id, pe.id], updatedAt: '2026-12-23T01:00:00Z' },
      ],
      activePlanId: 'plan-b',
    };

    // Re-pull Stage 1 where algo changed teacher & moved onto OS's time slot (creating a new conflict in Plan A!)
    const updatedAlgo: TeachingSection = {
      ...algo,
      teachers: ['新老师'],
      rawTimePlace: '1-14周 星期一 6-7节 教四-205',
      sessions: parseTimePlaceString('1-14周 星期一 6-7节 教四-205'),
      remaining: 12,
      isPreEnrolled: true,
      sourceTab: 'enrolled',
      sources: ['enrolled', 'recommended'],
    };
    const refreshed = mergeRefreshedSections(state, [updatedAlgo, os], {
      stage: 'stage1',
      meta: baseMeta,
      requestedTabs: ['enrolled', 'recommended'],
      completeTabs: ['enrolled', 'recommended'],
    });

    // Multi-plan, activePlanId, customExclusiveGroups, and Stage-2 PE all survive refresh!
    expect(refreshed.plans).toHaveLength(2);
    expect(refreshed.activePlanId).toBe('plan-b');
    expect(refreshed.customExclusiveGroups).toHaveLength(1);
    expect(refreshed.sectionsById[pe.id]).toBeDefined();
    expect(refreshed.sectionsById[algo.id].isPreEnrolled).toBe(true);
    expect(refreshed.sectionsById[algo.id].teachers).toEqual(['新老师']);

    // Diff & new conflict notes reported cleanly
    const notesText = (refreshed.refreshNotes ?? []).join('\n');
    expect(notesText).toContain('任课教师变动');
    expect(notesText).toContain('上课时间/地点变动');
    expect(notesText).toContain('方案 A 新增时间冲突');
  });

  it('round-trips multi-plan backups via JSON snapshot export and import', () => {
    const algo = sec('B09T0011', '算法设计与分析', '03', 'compulsory', 3, '1-8周 星期二 3-4节 教四-102');
    const pe = sec('B18M0040', '体育IV', '62', 'pe', 0.5, '1-16周 星期一 8-9节 三号馆', {
      sportName: '羽毛球课',
      sourceTab: 'pe',
    });

    const state = {
      ...createEmptyPlannerState(),
      sectionsById: { [algo.id]: algo, [pe.id]: pe },
      customExclusiveGroups: [{ id: 'g1', name: '自选互斥', courseCodes: [algo.courseCode, pe.courseCode] }],
      plans: [
        { id: 'plan-a', name: '方案 A', selectedIds: [algo.id], updatedAt: '2026-12-23T00:00:00Z' },
        {
          id: 'plan-b',
          name: '方案 B',
          selectedIds: [algo.id, pe.id],
          checklistOrder: [pe.id, algo.id],
          updatedAt: '2026-12-23T01:00:00Z',
        },
      ],
      activePlanId: 'plan-b',
    };

    const exported = buildSnapshotFromState(state);
    const validated = validateCourseSnapshot(JSON.parse(JSON.stringify(exported)));
    expect(validated.ok).toBe(true);
    if (!validated.ok) return;

    const restored = buildInitialStateFromSnapshot(validated.snapshot);
    expect(restored.plans).toHaveLength(2);
    expect(restored.activePlanId).toBe('plan-b');
    expect(restored.plans[1].selectedIds).toEqual([algo.id, pe.id]);
    expect(restored.plans[1].checklistOrder).toEqual([pe.id, algo.id]);
    expect(restored.customExclusiveGroups).toHaveLength(1);
  });

  it('reconciles custom checklistOrder on parallel-class swaps, removals, and additions', () => {
    const initialIds = ['A#01', 'B#01', 'C#01'];
    const customOrder = ['C#01', 'A#01', 'B#01'];

    // 1-for-1 parallel class swap keeps exact checklist position
    expect(
      reconcileChecklistOrder(customOrder, initialIds, ['B#01', 'C#01', 'A#02']),
    ).toEqual(['C#01', 'A#02', 'B#01']);

    // Removing a section drops it cleanly without disturbing remaining order
    expect(
      reconcileChecklistOrder(customOrder, initialIds, ['A#01', 'C#01']),
    ).toEqual(['C#01', 'A#01']);

    // Adding a new section keeps existing custom order intact (new item appends via orderSectionsForChecklist)
    expect(
      reconcileChecklistOrder(customOrder, initialIds, ['A#01', 'B#01', 'C#01', 'D#01']),
    ).toEqual(['C#01', 'A#01', 'B#01']);

    // Clearing all sections resets checklistOrder back to undefined
    expect(reconcileChecklistOrder(customOrder, initialIds, [])).toBeUndefined();
    expect(reconcileChecklistOrder(undefined, initialIds, ['A#02'])).toBeUndefined();
  });

  it('protects damaged localStorage cache from overwrite and surfaces quota errors', () => {
    const setItem = vi.fn(() => {
      throw new Error('QuotaExceededError');
    });
    const removeItem = vi.fn();
    vi.stubGlobal('window', {
      localStorage: {
        getItem: (key: string) => (key === 'seu_xuanke_planner_state_v2' ? '{broken-json' : null),
        setItem,
        removeItem,
      },
    });

    try {
      const loaded = loadPersistedState();
      expect(Object.keys(loaded.sectionsById)).toHaveLength(0);
      expect(isCacheDamagedProtected()).toBe(true);

      const errWhileProtected = savePersistedState(loaded);
      expect(errWhileProtected).toContain('损坏');
      expect(setItem).not.toHaveBeenCalled();

      clearPersistedState();
      expect(isCacheDamagedProtected()).toBe(false);

      const quotaErr = savePersistedState(loaded);
      expect(setItem).toHaveBeenCalledTimes(1);
      expect(quotaErr).toContain('存储空间不足');
    } finally {
      clearPersistedState();
      vi.unstubAllGlobals();
    }
  });

  it('serializes concurrent bridge RPC calls so single GM request slot never collides', async () => {
    const dispatchedActions: string[] = [];
    const docListeners = new Map<string, Array<(ev: Event) => void>>();

    class MockCustomEvent {
      type: string;
      detail: string;
      constructor(type: string, init: { detail: string }) {
        this.type = type;
        this.detail = init.detail;
      }
    }

    const fakeDoc = {
      addEventListener: (type: string, cb: (ev: Event) => void) => {
        const list = docListeners.get(type) ?? [];
        list.push(cb);
        docListeners.set(type, list);
      },
      removeEventListener: vi.fn(),
      dispatchEvent: (ev: MockCustomEvent) => {
        if (ev.type === 'xuanke-bridge:web->tm') {
          const parsed = JSON.parse(ev.detail) as {
            type: string;
            request?: { requestId: string; action: string };
          };
          if (parsed.type === 'BRIDGE_REQUEST' && parsed.request) {
            const req = parsed.request;
            dispatchedActions.push(req.action);
            // Reply asynchronously after 15ms to ensure the second call must wait for the first
            setTimeout(() => {
              const reply = {
                __xuankeChannel: 'seu-xuanke-v1',
                direction: 'tm->web',
                type: 'BRIDGE_RESPONSE',
                response: {
                  protocol: 'seu-xuanke-v1',
                  requestId: req.requestId,
                  action: req.action,
                  ok: true,
                  heartbeat:
                    req.action === 'PING'
                      ? {
                          protocol: 'seu-xuanke-v1',
                          version: '1.0.8',
                          schoolId: 'seu',
                          portalUrl: 'https://newxk.urp.seu.edu.cn/',
                          portalOnline: true,
                          learnedTabs: ['recommended'],
                          capturedCount: 10,
                          updatedAt: Date.now(),
                        }
                      : undefined,
                  probe:
                    req.action === 'EXPORT_PROBE'
                      ? {
                          schoolId: 'seu',
                          protocol: 'seu-xuanke-v1',
                          exportedAt: '2026-12-23T00:00:00Z',
                          note: '',
                          learnedTabs: [],
                          entries: [],
                        }
                      : undefined,
                  timestamp: Date.now(),
                },
              };
              for (const cb of docListeners.get('xuanke-bridge:tm->web') ?? []) {
                cb(new MockCustomEvent('xuanke-bridge:tm->web', { detail: JSON.stringify(reply) }) as unknown as Event);
              }
            }, 15);
          }
        }
        return true;
      },
    };

    vi.stubGlobal('CustomEvent', MockCustomEvent);
    vi.stubGlobal('document', fakeDoc);
    vi.stubGlobal('window', {
      location: { protocol: 'https:' },
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      postMessage: vi.fn(),
      setTimeout,
      clearTimeout,
      setInterval: vi.fn(() => 1),
      clearInterval: vi.fn(),
    });

    try {
      const client = new XuankeBridgeClient();
      client.mount();
      // Mark userscript installed via BRIDGE_READY
      for (const cb of docListeners.get('xuanke-bridge:tm->web') ?? []) {
        cb(
          new MockCustomEvent('xuanke-bridge:tm->web', {
            detail: JSON.stringify({
              __xuankeChannel: 'seu-xuanke-v1',
              direction: 'tm->web',
              type: 'BRIDGE_READY',
              userscriptVersion: '1.0.8',
            }),
          }) as unknown as Event,
        );
      }

      const p1 = client.ping();
      const p2 = client.exportProbe();

      // Immediately after launching both concurrently, ONLY the first request should be dispatched!
      await Promise.resolve();
      expect(dispatchedActions).toEqual(['PING']);

      const [hb, probe] = await Promise.all([p1, p2]);
      expect(dispatchedActions).toEqual(['PING', 'EXPORT_PROBE']);
      expect(hb.portalOnline).toBe(true);
      expect(probe.schoolId).toBe('seu');
      client.unmount();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('same-term rounds', () => {
  const empty = createEmptyPlannerState();
  const main = { ...empty.meta, semester: '2090-2091学年秋季学期', batchId: 'test-main', stage: 'stage1' as const };
  const minor = { ...main, semester: main.semester + ' 微专业', batchId: 'test-minor' };

  it('requires a known matching school and term', () => {
    expect(sameTerm(main, minor)).toBe(true);
    expect(sameTerm(main, { ...minor, semester: '2090-2091学年春季学期' })).toBe(false);
    expect(sameTerm(main, { ...minor, schoolId: 'other' })).toBe(false);
    expect(sameTerm(empty.meta, empty.meta)).toBe(false);
  });

  it('keeps the original plan and reconciles enrollment only for the refreshed round', () => {
    const a = sec('TEST-A', '示例甲', '01', 'compulsory', 1, '1-4周 星期一 1-2节', {
      isPreEnrolled: true,
    });
    const b = sec('TEST-B', '示例乙', '01', 'limited', 1, '1-4周 星期二 1-2节', {
      sourceTab: 'special', isPreEnrolled: true,
    });
    const refresh = (meta: typeof main) => ({
      stage: 'stage1' as const, meta, requestedTabs: ['enrolled' as const],
      completeTabs: ['enrolled' as const],
    });
    const first = mergeRefreshedSections(empty, [a], refresh(main));
    const both = mergeRefreshedSections(first, [b], refresh(minor));
    expect(both.plans[0].selectedIds).toEqual([a.id]);
    expect(both.sectionsById[a.id].isPreEnrolled).toBe(true);
    expect(hasRound(both.meta, main.batchId)).toBe(true);
    expect(hasRound(both.meta, minor.batchId)).toBe(true);
    expect(hasRound(both.meta, 'unseen')).toBe(false);
    const snapshot = buildSnapshotFromState(both);
    expect(validateCourseSnapshot(snapshot).ok).toBe(true);
    const restored = buildInitialStateFromSnapshot(snapshot);
    const updated = mergeRefreshedSections(restored, [], refresh(main));
    expect(updated.sectionsById[a.id].isPreEnrolled).toBe(false);
    expect(updated.sectionsById[b.id].isPreEnrolled).toBe(true);
    expect(updated.meta.roundIds).toEqual([main.batchId, minor.batchId]);
  });
});
