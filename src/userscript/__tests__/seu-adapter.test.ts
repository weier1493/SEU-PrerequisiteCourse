import { describe, expect, it, vi } from 'vitest';
import { buildOccupiedMap } from '@core/index';
import {
  SeuNewxkAdapter,
  extractTotalFromPayload,
  inferTabFromRequest,
  isTemplateBodyFiltered,
  normalizeSectionRows,
  sanitizeValueForProbe,
} from '../adapters/seu-newxk';

describe('SEU newxk adapter calibrated against real probe payloads', () => {
  it('normalizes flat general-education (通选课) rows with untruncated teachingPlace', () => {
    const rawGeneralRow = {
      SFXZXB: '0',
      NSKRL: 0,
      NVSKRL: 0,
      NSXKRS: 0,
      NVSXKRS: 0,
      JXBID: '202620273B00XL00101',
      XQ: '九龙湖',
      KCH: 'B00XL001',
      KCM: '大学生情感心理学',
      KXH: '01',
      SKJS: '邓旭阳',
      KKDW: '教务处',
      teachingPlace: '1-10周 星期二 11-13节 教一-204,11周 星期二 11-12节 教一-204',
      XF: '2',
      KRL: 80,
      YXRS: 12,
      SFYX: '0',
      SFYM: '0',
      KCXZ: '通选',
      KCLB: '人文社科类',
      XGXKLB: '心理健康',
    };

    const inferredTab = inferTabFromRequest('/xsxk/elective/clazz/list', { teachingClassType: 'PUBLIC' }, [
      rawGeneralRow,
    ]);
    expect(inferredTab).toBe('general');

    const [sec] = normalizeSectionRows([rawGeneralRow], 'general');
    expect(sec).toMatchObject({
      id: 'B00XL001#01',
      courseCode: 'B00XL001',
      courseName: '大学生情感心理学',
      sectionNo: '01',
      nature: 'general',
      credits: 2,
      generalCategory: '心理健康',
      teachers: ['邓旭阳'],
      capacity: 80,
      enrolled: 12,
      remaining: 68,
      genderLimit: 'none',
    });
    expect(sec.sessions).toHaveLength(2);
    expect(sec.sessions[0]).toMatchObject({
      day: 2,
      startPeriod: 11,
      endPeriod: 13,
      room: '教一-204',
    });
    expect(sec.sessions[1]).toMatchObject({
      day: 2,
      startPeriod: 11,
      endPeriod: 12,
      weeks: [11],
      room: '教一-204',
    });
  });

  it('normalizes nested tcList PE rows with SFXZXB / NSKRL male-only quota', () => {
    const rawPeCourse = {
      KCH: 'B18M0040',
      KCM: '体育IV',
      BJS: 103,
      KCLB: '军体类',
      XF: '0.5',
      KKDW: '体育系',
      KCXZ: '必修',
      tcList: [
        {
          JXBID: '202620273B18M004080',
          KXH: '80',
          TYXMMC: '游泳课',
          SKJS: '王牧',
          teachingPlace: '1-16周 星期二 6-7节 游泳馆',
          KRL: 30,
          YXRS: 0,
          SFXZXB: '1',
          NSKRL: 30,
          NVSKRL: 0,
          NSXKRS: 0,
          NVSXKRS: 0,
          SFYM: '0',
        },
      ],
    };

    const [sec] = normalizeSectionRows([rawPeCourse], 'pe');
    expect(sec).toMatchObject({
      id: 'B18M0040#80',
      courseCode: 'B18M0040',
      courseName: '体育IV',
      sectionNo: '80',
      nature: 'pe',
      sportName: '游泳课',
      credits: 0.5,
      genderLimit: 'male',
      remaining: 30,
    });
    expect(sec.remarks).toContain('限男 0/30');
  });

  it('redacts sensitive student/token fields (including numeric IDs) without hiding KXH (课序号)', () => {
    expect(sanitizeValueForProbe('KXH', '01')).toBe('01');
    expect(sanitizeValueForProbe('KRL', 80)).toBe(80);
    expect(sanitizeValueForProbe('XH', '213999999')).toBe('[REDACTED]');
    expect(sanitizeValueForProbe('XH', 213999999)).toBe('[REDACTED]');
    expect(sanitizeValueForProbe('studentId', 10023456)).toBe('[REDACTED]');
    expect(sanitizeValueForProbe('secretVal', 'abc123')).toBe('[REDACTED]');
    expect(sanitizeValueForProbe('SKJSLB', '邓旭阳(教授)|101001234|')).toBe(
      '邓旭阳(教授)|[ID_REDACTED]|',
    );
  });

  it('ignores null and empty string in extractTotalFromPayload instead of returning 0', () => {
    expect(extractTotalFromPayload({ data: { total: null, totalCount: 120 } })).toBe(120);
    expect(extractTotalFromPayload({ data: { total: '', count: '45' } })).toBe(45);
    expect(extractTotalFromPayload({ data: { total: null } })).toBeUndefined();
    expect(extractTotalFromPayload({ data: { total: 0 } })).toBe(0);
  });

  it('disambiguates IDs when both KXH and JXBID are missing', () => {
    const rows = normalizeSectionRows(
      [
        { KCH: 'B09X0001', KCM: '研讨课', SKJS: '张老师', teachingPlace: '1-8周 星期一 3-4节 教一-101' },
        { KCH: 'B09X0001', KCM: '研讨课', SKJS: '李老师', teachingPlace: '1-8周 星期三 3-4节 教一-102' },
      ],
      'recommended',
    );
    expect(rows).toHaveLength(2);
    expect(rows[0].sectionNo).toBe('未知');
    expect(rows[1].sectionNo).toBe('未知');
    expect(rows[0].id).not.toBe(rows[1].id);
  });

  it('returns full Stage-2 sections without dropping Plan-A conflicts and preserves successful tabs on partial failure', async () => {
    const adapter = new SeuNewxkAdapter();
    const [peA, peB] = normalizeSectionRows(
      [
        {
          KCH: 'B18M0040',
          KCM: '体育IV',
          KXH: '01',
          TYXMMC: '羽毛球课',
          teachingPlace: '1-16周 星期二 6-7节 体育馆',
          KRL: 30,
          YXRS: 10,
        },
        {
          KCH: 'B18M0040',
          KCM: '体育IV',
          KXH: '02',
          TYXMMC: '乒乓球课',
          teachingPlace: '1-16周 星期四 6-7节 体育馆',
          KRL: 30,
          YXRS: 30,
        },
      ],
      'pe',
    );
    const pullMock = vi
      .fn()
      .mockResolvedValueOnce({ sections: [peA, peB], pagesFetched: 1 })
      .mockResolvedValueOnce({ sections: [], pagesFetched: 1, sessionExpired: true });
    Object.assign(adapter, { pullTabPages: pullMock });

    const res = await adapter.fetchStage2({
      targetTabs: ['pe', 'general'],
      occupiedMap: buildOccupiedMap([peA]),
      excludeConflicts: true,
      hideFull: true,
    });

    // Both conflicting peA and full peB are preserved for local plan-switching & filter toggles
    expect(res.sections).toHaveLength(2);
    expect(res.stats.completeTabs).toEqual(['pe']);
    expect(res.stats.warnings.join(' ')).toContain('会话已过期');
  });

  it('preserves isPreEnrolled when merging enrolled and recommended tabs in Stage 1', async () => {
    const adapter = new SeuNewxkAdapter();
    const [enrolledRow] = normalizeSectionRows(
      [
        {
          KCH: 'B09T0011',
          KCM: '算法设计与分析',
          KXH: '03',
          KCXZ: '必修',
          SFYX: '1',
          teachingPlace: '1-8周 星期二 3-4节 教四-102',
        },
      ],
      'enrolled',
    );
    const [recommendedRow] = normalizeSectionRows(
      [
        {
          KCH: 'B09T0011',
          KCM: '算法设计与分析',
          KXH: '03',
          KCXZ: '必修',
          SFYX: '0',
          KRL: 50,
          YXRS: 40,
          teachingPlace: '1-8周 星期二 3-4节 教四-102',
        },
      ],
      'recommended',
    );
    Object.assign(adapter, {
      pullTabPages: vi
        .fn()
        .mockResolvedValueOnce({ sections: [enrolledRow], pagesFetched: 1 })
        .mockResolvedValueOnce({ sections: [recommendedRow], pagesFetched: 1 }),
    });

    const snap = await adapter.fetchStage1();
    expect(snap.sections).toHaveLength(1);
    expect(snap.sections[0].isPreEnrolled).toBe(true);
    expect(snap.sections[0].sources).toEqual(['enrolled', 'recommended']);
    expect(snap.sections[0].remaining).toBe(10);
    expect(snap.completeTabs).toEqual(['enrolled', 'recommended']);
  });

  it('detects search-filtered templates, protects clean templates from overwrite, and warns on dirty-only pull', async () => {
    expect(
      isTemplateBodyFiltered({
        teachingClassType: 'XGXK',
        pageNumber: 1,
        pageSize: 10,
        orderBy: '',
        campus: '1',
        keyWord: '',
        SFCT: null,
        hideFull: false,
      }),
    ).toBe(false);
    expect(
      isTemplateBodyFiltered({
        teachingClassType: 'XGXK',
        pageNumber: 1,
        pageSize: 10,
        campus: '1',
        keyWord: '心理',
      }),
    ).toBe(true);

    vi.stubGlobal('location', { origin: 'https://newxk.urp.seu.edu.cn', href: 'https://newxk.urp.seu.edu.cn/xsxk' });
    try {
      const adapter = new SeuNewxkAdapter();
      const record = (
        adapter as unknown as {
          recordObservedExchange: (
            url: string,
            method: string,
            headers: Record<string, string>,
            body: unknown,
            json: unknown,
          ) => void;
          templates: Map<string, { bodyTemplate?: Record<string, unknown>; isFiltered?: boolean }>;
        }
      );

      // 1. Clean template observed first
      record.recordObservedExchange(
        '/xsxk/elective/clazz/list',
        'POST',
        { token: 't1' },
        JSON.stringify({ teachingClassType: 'XGXK', pageNumber: 1, pageSize: 10, orderBy: '', campus: '1' }),
        { code: 200, data: { rows: [{ KCH: 'B00XL001', KCM: '心理学', KXH: '01', XGXKLB: '人文' }], total: 1 } },
      );
      expect(record.templates.get('general')?.isFiltered).toBe(false);

      // 2. Subsequent search-filtered request must NOT overwrite the clean template
      record.recordObservedExchange(
        '/xsxk/elective/clazz/list',
        'POST',
        { Token: 't2' },
        JSON.stringify({ teachingClassType: 'XGXK', pageNumber: 1, pageSize: 10, campus: '1', keyWord: '心理' }),
        { code: 200, data: { rows: [{ KCH: 'B00XL002', KCM: '社会心理学', KXH: '01', XGXKLB: '人文' }], total: 1 } },
      );
      expect(record.templates.get('general')?.isFiltered).toBe(false);
      expect(record.templates.get('general')?.bodyTemplate?.keyWord).toBeUndefined();

      // 3. For a tab only seen with a filter, pull warns and a later clean click upgrades it
      record.recordObservedExchange(
        '/xsxk/elective/clazz/list',
        'POST',
        { Token: 't2' },
        JSON.stringify({ teachingClassType: 'TYKC', pageNumber: 1, pageSize: 10, campus: '1', keyWord: '羽毛球' }),
        { code: 200, data: { rows: [{ KCH: 'B18M0040', KCM: '体育IV', KXH: '01' }], total: 1 } },
      );
      expect(record.templates.get('pe')?.isFiltered).toBe(true);

      const fetchSpy = vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            code: 200,
            data: { rows: [{ KCH: 'B18M0040', KCM: '体育IV', KXH: '01' }], total: 1 },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
      );
      vi.stubGlobal('window', { fetch: fetchSpy, setTimeout, clearTimeout });

      const pulledDirty = await adapter.fetchStage2({
        targetTabs: ['pe'],
        occupiedMap: {},
        excludeConflicts: false,
      });
      expect(pulledDirty.stats.warnings.join(' ')).toContain('顶部搜索/筛选条件');

      // Latest runtimeHeaders ('t2') must override stale tpl.headers ('t1') on 'general'
      await adapter.fetchStage2({
        targetTabs: ['general'],
        occupiedMap: {},
        excludeConflicts: false,
      });
      const lastCallInit = fetchSpy.mock.calls[fetchSpy.mock.calls.length - 1][1] as {
        headers: Record<string, string>;
      };
      const tokenHeader = Object.entries(lastCallInit.headers).find(
        ([k]) => k.toLowerCase() === 'token',
      )?.[1];
      expect(tokenHeader).toBe('t2');

      // Clearing search box upgrades 'pe' template to clean
      record.recordObservedExchange(
        '/xsxk/elective/clazz/list',
        'POST',
        { Token: 't3' },
        JSON.stringify({ teachingClassType: 'TYKC', pageNumber: 1, pageSize: 10, orderBy: '', campus: '1' }),
        { code: 200, data: { rows: [{ KCH: 'B18M0040', KCM: '体育IV', KXH: '01' }], total: 1 } },
      );
      expect(record.templates.get('pe')?.isFiltered).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('honors server-enforced small page sizes (< 10) instead of skipping trailing pages', async () => {
    vi.stubGlobal('location', { origin: 'https://newxk.urp.seu.edu.cn', href: 'https://newxk.urp.seu.edu.cn/xsxk' });
    try {
      const adapter = new SeuNewxkAdapter();
      const makeRows = (page: number) =>
        Array.from({ length: 6 }, (_, i) => ({
          KCH: `B00X${page}${i}`,
          KCM: `通选课${page}-${i}`,
          KXH: '01',
          XGXKLB: '人文',
        }));

      const record = adapter as unknown as {
        recordObservedExchange: (
          url: string,
          method: string,
          headers: Record<string, string>,
          body: unknown,
          json: unknown,
        ) => void;
      };
      record.recordObservedExchange(
        '/xsxk/elective/clazz/list',
        'POST',
        {},
        JSON.stringify({ teachingClassType: 'XGXK', pageNumber: 1, pageSize: 6, campus: '1' }),
        { code: 200, data: { rows: makeRows(1), total: 18 } },
      );

      const fetchedPages: number[] = [];
      const fetchSpy = vi.fn().mockImplementation((_url: string, init?: { body?: string }) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as { pageNumber: number };
        fetchedPages.push(body.pageNumber);
        return Promise.resolve(
          new Response(
            JSON.stringify({ code: 200, data: { rows: makeRows(body.pageNumber), total: 18 } }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          ),
        );
      });
      vi.stubGlobal('window', { fetch: fetchSpy, setTimeout, clearTimeout });

      const res = await adapter.fetchStage2({
        targetTabs: ['general'],
        occupiedMap: {},
        excludeConflicts: false,
      });
      expect(fetchedPages.sort()).toEqual([1, 2, 3]);
      expect(res.stats.pagesFetched).toBe(3);
      expect(res.sections).toHaveLength(18);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

it('keeps a retake list separate from the previous micro-program and campus catalog', async () => {
  const origin = 'https://newxk.urp.seu.edu.cn';
  vi.stubGlobal('location', { origin, href: origin + '/xsxk?batchId=old' });
  try {
    const adapter = new SeuNewxkAdapter();
    const record = adapter as unknown as {
      recordObservedExchange(url: string, method: string, headers: Record<string,string>,
        body: string, response: unknown): void;
    };
    vi.stubGlobal('document', {
      querySelectorAll: (selector: string) =>
        selector.includes('[role="menuitem"]') ? [{ textContent: '重修课程' }] : [],
    });
    const rows = [{ KCH: 'R01', KCM: '重修测试课', KXH: '01', KCXZ: '任选' }];
    const data = {code: 200, data: {rows, total: 1}};
    for (const [batchId, teachingClassType] of [['old','TEST_MINOR'], ['new','ALLKC'], ['new','TEST_RETAKE']]) {
      record.recordObservedExchange('/xsxk/elective/clazz/list', 'POST', {batchId},
        JSON.stringify({teachingClassType, pageNumber:1, pageSize:10}),
        teachingClassType === 'TEST_RETAKE' ? data :
          {code:200, data:{rows:[{KCH:teachingClassType,KCM:'其他栏目',KXH:'01'}],total:1}});
    }
    const fetch = vi.fn(async (_url: string, _init: RequestInit) => {
      return new Response(JSON.stringify(data), {status:200});
    });
    vi.stubGlobal('window', {fetch, setTimeout, clearTimeout});
    const snap = await adapter.fetchStage1();
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(fetch.mock.calls[0][1].body)).teachingClassType).toBe('TEST_RETAKE');
    expect(snap.meta.batchId).toBe('new');
    expect(snap.sections.map(s => s.courseCode)).toEqual(['R01']);
    expect(adapter.getStatus().capturedCount).toBe(2);
  } finally {
    vi.unstubAllGlobals();
  }
});

it('preserves initial concurrent responses when batchId is first discovered, and clears stale ones on real round switch', async () => {
  const origin = 'https://newxk.urp.seu.edu.cn';
  vi.stubGlobal('location', { origin, href: origin + '/xsxk/elective/grablessons' });
  vi.stubGlobal('document', { querySelectorAll: () => [] });

  type Deferred<T> = { promise: Promise<T>; resolve: (value: T) => void };
  const defer = <T,>(): Deferred<T> => {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((r) => {
      resolve = r;
    });
    return { promise, resolve };
  };

  const enrolledDef = defer<Response>();
  const recDef = defer<Response>();
  const lateRound1Def = defer<Response>();
  const round2Def = defer<Response>();

  const queue = [enrolledDef.promise, recDef.promise, lateRound1Def.promise, round2Def.promise];
  const baseFetch = vi.fn(async () => {
    const next = queue.shift();
    if (!next) throw new Error('Unexpected fetch call');
    return next;
  });

  const pageWin = { fetch: baseFetch, XMLHttpRequest: undefined } as unknown as Window &
    typeof globalThis;
  vi.stubGlobal('unsafeWindow', pageWin);
  vi.stubGlobal('window', { fetch: baseFetch, setTimeout, clearTimeout });

  try {
    const adapter = new SeuNewxkAdapter();
    adapter.installNetworkTap(() => {});

    // 1) Initial load without ?batchId= in URL:
    // Request 1 (enrolled) has no batchId; Request 2 (recommended) discovers batch-1 while Request 1 is in flight.
    const pEnrolled = pageWin.fetch('/xsxk/elective/select', { method: 'POST', body: '{}' });
    const pRec = pageWin.fetch('/xsxk/elective/clazz/list', {
      method: 'POST',
      headers: { batchId: 'batch-1' },
      body: JSON.stringify({ teachingClassType: 'TJKC', pageNumber: 1, pageSize: 10 }),
    });

    enrolledDef.resolve(
      new Response(
        JSON.stringify({
          code: 200,
          data: [{ KCH: 'INIT_ENR', KCM: '初始已选课', KXH: '01', KCXZ: '必修' }],
        }),
        { status: 200 },
      ),
    );
    recDef.resolve(
      new Response(
        JSON.stringify({
          code: 200,
          data: {
            rows: [{ KCH: 'INIT_REC', KCM: '初始推荐课', KXH: '01', KCXZ: '必修' }],
            total: 1,
          },
        }),
        { status: 200 },
      ),
    );

    await Promise.all([pEnrolled, pRec]);
    await new Promise((r) => setTimeout(r, 10));

    expect(adapter.getStatus().batchId).toBe('batch-1');
    expect(adapter.getStatus().capturedCount).toBe(2);
    expect(adapter.getStatus().learnedTabs.sort()).toEqual(['enrolled', 'recommended']);

    // 2) Real round switch batch-1 -> batch-2 must clear batch-1 cache and drop late batch-1 responses.
    const pLateR1 = pageWin.fetch('/xsxk/elective/clazz/list', {
      method: 'POST',
      headers: { batchId: 'batch-1' },
      body: JSON.stringify({ teachingClassType: 'TYKC', pageNumber: 1, pageSize: 10 }),
    });
    const pR2 = pageWin.fetch('/xsxk/elective/clazz/list', {
      method: 'POST',
      headers: { batchId: 'batch-2' },
      body: JSON.stringify({ teachingClassType: 'TJKC', pageNumber: 1, pageSize: 10 }),
    });

    lateRound1Def.resolve(
      new Response(
        JSON.stringify({
          code: 200,
          data: {
            rows: [{ KCH: 'STALE_R1', KCM: '迟到旧轮体育', KXH: '01', KCXZ: '体育' }],
            total: 1,
          },
        }),
        { status: 200 },
      ),
    );
    round2Def.resolve(
      new Response(
        JSON.stringify({
          code: 200,
          data: {
            rows: [{ KCH: 'NEW_R2', KCM: '新轮次课程', KXH: '01', KCXZ: '必修' }],
            total: 1,
          },
        }),
        { status: 200 },
      ),
    );

    await Promise.all([pLateR1, pR2]);
    await new Promise((r) => setTimeout(r, 10));

    expect(adapter.getStatus().batchId).toBe('batch-2');
    expect(adapter.getStatus().capturedCount).toBe(1);
    expect(adapter.exportCapturedSnapshot().sections.map((s) => s.courseCode)).toEqual(['NEW_R2']);
  } finally {
    vi.unstubAllGlobals();
  }
});
