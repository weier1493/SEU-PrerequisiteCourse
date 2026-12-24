import {
  BRIDGE_PROTOCOL,
  CATEGORY_TAB_LABELS,
  SCHEMA_VERSION,
  detectAutoExclusiveGroups,
  mergeTeachingSection,
  parseTimePlaceString,
  type BatchMeta,
  type CourseCategoryTab,
  type CourseNature,
  type CourseSnapshot,
  type GenderRestriction,
  type SchemaProbeEntry,
  type SchemaProbeReport,
  type Stage2FetchResult,
  type Stage2FilterQuery,
  type TeachingSection,
} from '@core/index';
import type { AdapterRuntimeStatus, PortalAdapter } from './types';

/**
 * Safety guard: this adapter is STRICTLY READ-ONLY.
 * Any URL matching mutating/enrollment paths is never actively invoked or tapped.
 */
const FORBIDDEN_MUTATION_RE =
  /(volunteer|clazz\/add|clazz\/del|addclazz|delclazz|delete|drop|submit|grab|enroll|tuike|\/save$|\/add$|\/del$)/i;

const READONLY_LIST_HINT_RE =
  /(clazz\/list|clazz\/query|elective\/select|elective\/clazz|selected|yxkc|kclb|course|lesson)/i;

const DEFAULT_TAB_TO_CLASS_TYPE: Partial<Record<CourseCategoryTab, string>> = {
  recommended: 'TJKC',
  inPlan: 'FANKC',
  outPlan: 'FAWKC',
  pe: 'TYKC',
  general: 'XGXK',
  all: 'ALLKC',
};

const CLASS_TYPE_TO_TAB: Record<string, CourseCategoryTab> = {
  TJKC: 'recommended',
  FANKC: 'inPlan',
  FANK: 'inPlan',
  FAWKC: 'outPlan',
  FAWK: 'outPlan',
  TYKC: 'pe',
  TYXM: 'pe',
  XGXK: 'general',
  GXKC: 'general',
  TSKC: 'general',
  TXKC: 'general',
  GGXK: 'general',
  GGXXK: 'general',
  PUBLIC: 'general',
  QXGXK: 'general',
  ALLKC: 'all',
  QXC: 'all',
  QXKC: 'all',
  ALL: 'all',
  YXKC: 'enrolled',
};

const ACTIVE_NAV_TEXT_TO_TAB: Array<[RegExp, CourseCategoryTab]> = [
  [/微专业|重修|补修/, 'special'],
  [/系统推荐/, 'recommended'],
  [/方案内/, 'inPlan'],
  [/方案外/, 'outPlan'],
  [/体育项目|体育/, 'pe'],
  [/通选课|通识/, 'general'],
  [/全校课程/, 'all'],
  [/已选课程/, 'enrolled'],
];

const BASE_TEMPLATE_KEYS = new Set([
  'teachingclasstype',
  'kclx',
  'tabtype',
  'coursetype',
  'pagenumber',
  'pagenum',
  'pageindex',
  'pagesize',
  'orderby',
  'sort',
  'sortorder',
  'campus',
  'campuscode',
  'electivebatchcode',
  'batchid',
  'batchcode',
  'schoolterm',
  'term',
]);

/**
 * Detects whether a captured portal request carries active user search/filter inputs
 * (e.g., keyword, conflict filter, course nature/category dropdown) beyond base tab pagination keys.
 */
export function isTemplateBodyFiltered(bodyObj?: Record<string, unknown>): boolean {
  if (!bodyObj) return false;
  for (const [k, v] of Object.entries(bodyObj)) {
    if (BASE_TEMPLATE_KEYS.has(k.toLowerCase())) continue;
    if (v === null || v === undefined || v === false) continue;
    if (typeof v === 'string' && v.trim() === '') continue;
    if (Array.isArray(v) && v.length === 0) continue;
    return true;
  }
  return false;
}

interface LearnedTemplate {
  url: string;
  method: 'GET' | 'POST';
  headers: Record<string, string>;
  contentType: 'json' | 'form' | 'none';
  bodyTemplate?: Record<string, unknown>;
  queryTemplate?: Record<string, string>;
  tab: CourseCategoryTab;
  teachingClassType?: string;
  isFiltered?: boolean;
}

function getPageWindow(): Window & typeof globalThis {
  try {
    if (typeof unsafeWindow !== 'undefined' && unsafeWindow) {
      return unsafeWindow;
    }
  } catch {
    // Fallback to sandboxed window
  }
  return window;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function strVal(obj: Record<string, unknown>, ...keys: string[]): string {
  for (const k of keys) {
    const v = obj[k];
    if (typeof v === 'string' && v.trim()) return v.trim();
    if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  }
  return '';
}

function numVal(obj: Record<string, unknown>, fallback: number, ...keys: string[]): number {
  for (const k of keys) {
    const v = obj[k];
    if (typeof v === 'number' && Number.isFinite(v)) return v;
    if (typeof v === 'string' && v.trim() !== '') {
      const n = Number(v.trim());
      if (Number.isFinite(n)) return n;
    }
  }
  return fallback;
}

function inferNature(
  rawNature: string,
  tab: CourseCategoryTab,
  courseName: string,
  hasGeneralCategory: boolean,
): CourseNature {
  if (tab === 'pe' || /体育/.test(courseName)) return 'pe';
  if (tab === 'general' || hasGeneralCategory) return 'general';
  if (/必修|必选/.test(rawNature)) return 'compulsory';
  if (/限选/.test(rawNature)) return 'limited';
  if (/任选/.test(rawNature)) return 'elective';
  if (/通选|通识|公选/.test(rawNature)) return 'general';
  if (/体育/.test(rawNature)) return 'pe';
  return tab === 'recommended' ? 'elective' : 'other';
}

function inferGenderFromRow(
  row: Record<string, unknown>,
  remarkText: string,
): { genderLimit: GenderRestriction; quotaRemark?: string } {
  const sfxzxb = strVal(row, 'SFXZXB', 'sfxzxb');
  const maleCap = numVal(row, 0, 'NSKRL', 'nskrl');
  const femaleCap = numVal(row, 0, 'NVSKRL', 'nvskrl');
  const maleEnrolled = numVal(row, 0, 'NSXKRS', 'nsxkrs');
  const femaleEnrolled = numVal(row, 0, 'NVSXKRS', 'nvsxkrs');

  if (sfxzxb === '1' || maleCap > 0 || femaleCap > 0) {
    if (maleCap > 0 && femaleCap === 0) {
      return {
        genderLimit: 'male',
        quotaRemark: `限男 ${maleEnrolled}/${maleCap}`,
      };
    }
    if (femaleCap > 0 && maleCap === 0) {
      return {
        genderLimit: 'female',
        quotaRemark: `限女 ${femaleEnrolled}/${femaleCap}`,
      };
    }
    if (maleCap > 0 && femaleCap > 0) {
      return {
        genderLimit: 'none',
        quotaRemark: `男${maleEnrolled}/${maleCap} · 女${femaleEnrolled}/${femaleCap}`,
      };
    }
  }

  const combined = `${remarkText} ${strVal(row, 'XBXZ', 'genderLimit', 'sex')}`;
  if (/\(男\)|（男）|限男|仅男|男生/.test(combined)) return { genderLimit: 'male' };
  if (/\(女\)|（女）|限女|仅女|女生/.test(combined)) return { genderLimit: 'female' };
  return { genderLimit: 'none' };
}

export function sanitizeValueForProbe(
  key: string,
  val: unknown,
): string | number | boolean | null {
  if (val === null || val === undefined) return null;
  if (typeof val === 'boolean') return val;

  // Check sensitive keys BEFORE returning numbers so numeric student/user IDs are redacted too
  if (
    /^(xh|xm|token|authorization|cookie|secretval|secret|password|studentcode|studentid|studentname|usercode|userid|username|idcard|phone|mobile|sfzh)$/i.test(
      key,
    ) ||
    /(token|secret|password|cookie|student|idcard)/i.test(key)
  ) {
    return '[REDACTED]';
  }
  if (typeof val === 'number') return val;
  if (typeof val === 'string') {
    const masked = val
      .replace(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, '[JWT_REDACTED]')
      .replace(/\b\d{8,18}\b/g, '[ID_REDACTED]');
    return masked.length > 100 ? `${masked.slice(0, 97)}...` : masked;
  }
  if (Array.isArray(val)) return `[Array(${val.length})]`;
  return '[Object]';
}

function extractRowsFromPayload(payload: unknown): Record<string, unknown>[] {
  if (!payload || typeof payload !== 'object') return [];
  if (Array.isArray(payload)) {
    return payload.filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'));
  }

  const obj = payload as Record<string, unknown>;
  const candidates = [
    obj.data,
    (obj.data as Record<string, unknown> | undefined)?.rows,
    (obj.data as Record<string, unknown> | undefined)?.list,
    (obj.data as Record<string, unknown> | undefined)?.records,
    (obj.data as Record<string, unknown> | undefined)?.dataList,
    obj.rows,
    obj.list,
    obj.records,
    obj.dataList,
  ];

  for (const c of candidates) {
    if (Array.isArray(c)) {
      return c.filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'));
    }
  }
  return [];
}

export function extractTotalFromPayload(payload: unknown): number | undefined {
  if (!payload || typeof payload !== 'object') return undefined;
  const obj = payload as Record<string, unknown>;
  const data =
    obj.data && typeof obj.data === 'object' ? (obj.data as Record<string, unknown>) : null;
  const candidates = [data?.total, data?.totalCount, data?.count, obj.total, obj.totalCount];
  for (const c of candidates) {
    // Guard against Number(null) === 0 and Number('') === 0 truncating pagination
    if (c === null || c === undefined || c === '') continue;
    const n = Number(c);
    if (Number.isFinite(n) && n >= 0) return n;
  }
  return undefined;
}

function extractSectionNo(row: Record<string, unknown>, courseCode: string): string {
  const kxh = strVal(row, 'KXH', 'kxh', 'JXH', 'jxh', 'teachingClassNum', 'sectionNo');
  if (kxh) return kxh;

  const jxbid = strVal(row, 'JXBID', 'jxbid', 'teachingClassID');
  if (jxbid && courseCode) {
    const idx = jxbid.indexOf(courseCode);
    if (idx >= 0) {
      const tail = jxbid.slice(idx + courseCode.length).replace(/^[-_]/, '');
      if (tail && tail.length <= 6) return tail;
    }
  }

  if (jxbid) {
    const suffixMatch = jxbid.match(/(\d{1,3})$/);
    if (suffixMatch) return suffixMatch[1];
    return jxbid.slice(-4);
  }
  return '未知';
}

export function normalizeSectionRows(
  rows: Record<string, unknown>[],
  tab: CourseCategoryTab,
): TeachingSection[] {
  const out: TeachingSection[] = [];

  for (const row of rows) {
    const nested = row.tcList ?? row.teachingClassList ?? row.jxbList ?? row.children;
    if (Array.isArray(nested) && nested.length > 0) {
      const parentCourseName = strVal(row, 'KCM', 'kcm', 'courseName');
      for (const child of nested) {
        if (!child || typeof child !== 'object') continue;
        const childObj = child as Record<string, unknown>;
        const merged = { ...row, ...childObj };
        const sec = normalizeSingleRow(merged, tab, parentCourseName, childObj);
        if (sec) out.push(sec);
      }
    } else {
      const sec = normalizeSingleRow(row, tab);
      if (sec) out.push(sec);
    }
  }

  return out;
}

function normalizeSingleRow(
  row: Record<string, unknown>,
  tab: CourseCategoryTab,
  parentCourseName?: string,
  childRow?: Record<string, unknown>,
): TeachingSection | null {
  const courseCode = strVal(row, 'KCH', 'kch', 'courseNumber', 'courseCode');
  const rawCourseName = strVal(row, 'KCM', 'kcm', 'courseName');
  const courseName = parentCourseName || rawCourseName;
  if (!courseCode && !courseName) return null;

  const sectionNo = extractSectionNo(row, courseCode);

  const generalCategoryRaw = strVal(row, 'XGXKLB', 'xgxklb', 'XGXKLB_DISPLAY', 'generalCategory');
  const kclb = strVal(row, 'KCLB', 'kclb', 'KCLB_DISPLAY');
  const rawNature = strVal(row, 'KCXZ', 'kcxz', 'courseNature', 'courseNatureName');
  const nature = inferNature(rawNature, tab, courseName, Boolean(generalCategoryRaw));

  const credits = numVal(row, 0, 'XF', 'xf', 'credit', 'credits');
  const department = strVal(
    row,
    'KKDW',
    'kkdw',
    'KKDWDM_DISPLAY',
    'departmentName',
    'teachingDepartment',
    'collegeName',
  );
  const campus = strVal(row, 'XQ', 'xq', 'campusName', 'XQM_DISPLAY');

  const teacherRaw = strVal(row, 'SKJS', 'skjs', 'teacherName', 'teachers');
  const teachers = teacherRaw
    ? teacherRaw
        .split(/[,，、;\s]+/)
        .map((t) => t.replace(/^★/, '').trim())
        .filter(Boolean)
    : [];

  // PE specific sport item name (e.g. 羽毛球课 / 游泳课 / 篮球课)
  let sportName = strVal(
    row,
    'TYXMMC',
    'tyxmmc',
    'TYXM',
    'tyxm',
    'sportName',
    'projectName',
    'sportItem',
    'XMMC',
    'xmmc',
  );
  if (!sportName && nature === 'pe') {
    const childKcm = childRow ? strVal(childRow, 'KCM', 'kcm', 'courseName') : '';
    const jxbmc = strVal(row, 'JXBMC', 'jxbmc', 'teachingClassName', 'sportClassName');
    if (childKcm && childKcm !== courseName) {
      sportName = childKcm;
    } else if (jxbmc && jxbmc !== courseName) {
      sportName = jxbmc;
    }
  }

  const generalCategory =
    generalCategoryRaw || (nature === 'general' && kclb ? kclb : '') || undefined;

  // SEU returns complete untruncated string in `teachingPlace` (and `YPSJDD` as fallback)
  const rawTimePlace = strVal(
    row,
    'teachingPlace',
    'YPSJDD',
    'ypsjdd',
    'SKSJDD',
    'sksjdd',
    'classTimePlace',
    'timePlace',
    'SKSJ',
  );

  const sessions = parseTimePlaceString(rawTimePlace);

  const capacity = numVal(row, 0, 'KRL', 'krl', 'classCapacity', 'capacity');
  const enrolled = numVal(row, 0, 'YXRS', 'yxrs', 'numberOfSelected', 'selectedCount', 'enrolled');
  const isFullFlag = strVal(row, 'SFYM', 'sfym') === '1';
  const remaining = isFullFlag
    ? 0
    : Math.max(0, capacity > 0 ? capacity - enrolled : numVal(row, 0, 'SYRS', 'remaining'));

  const remarkParts = [
    strVal(row, 'BZ', 'bz', 'remark', 'remarks', 'teachingClassRemarks', 'SM', 'sm'),
    strVal(row, 'XKXZ', 'xkxz', 'limitDesc', 'sexLimit'),
    strVal(row, 'conflictDesc'),
    strVal(row, 'YXRS_DISPLAY', 'capacityDisplay'),
  ].filter(Boolean);

  const { genderLimit, quotaRemark } = inferGenderFromRow(row, remarkParts.join(' '));
  if (quotaRemark && !remarkParts.includes(quotaRemark)) {
    remarkParts.push(quotaRemark);
  }

  const isPreEnrolled = tab === 'enrolled' || strVal(row, 'SFYX', 'sfyx') === '1';
  const isEnglish = /全英文|英文|English/i.test(`${courseName} ${remarkParts.join(' ')}`);

  const disambiguator =
    strVal(row, 'JXBID', 'jxbid', 'teachingClassID') ||
    [teacherRaw, rawTimePlace, sportName].filter(Boolean).join('|') ||
    '01';
  const idSuffix = sectionNo === '未知' ? `未知-${disambiguator}` : sectionNo;

  return {
    id: `${courseCode || courseName}#${idSuffix}`,
    courseCode: courseCode || 'UNKNOWN',
    courseName: courseName || courseCode,
    sectionNo,
    nature,
    sourceTab: tab,
    sources: [tab],
    fetchedAt: new Date().toISOString(),
    credits,
    department,
    campus: campus || undefined,
    teachers,
    sportName: sportName || undefined,
    generalCategory,
    sessions,
    rawTimePlace,
    capacity,
    enrolled,
    remaining,
    genderLimit,
    remarks: remarkParts,
    isPreEnrolled,
    isEnglish,
  };
}

function specialMenu(): string {
  if (typeof document === 'undefined' || !document.querySelectorAll) return '';
  const labels = Array.from(document.querySelectorAll('.el-menu-item, [role="menuitem"], nav li'))
    .map(n => n.textContent?.trim() ?? '');
  return labels.find(t => /微专业|重修|补修/.test(t)) ?? '';
}

function detectActiveTabFromDom(): CourseCategoryTab | undefined {
  if (typeof document === 'undefined') return undefined;
  try {
    const activeNodes = document.querySelectorAll(
      '.el-menu-item.is-active, .el-tabs__item.is-active, header .active, nav .active, .nav-item.active',
    );
    for (const node of Array.from(activeNodes)) {
      const text = node.textContent?.trim() ?? '';
      for (const [re, tab] of ACTIVE_NAV_TEXT_TO_TAB) {
        if (re.test(text)) return tab;
      }
    }
  } catch {
    // ignore DOM query failures
  }
  return undefined;
}

export function inferTabFromRequest(
  url: string,
  bodyObj?: Record<string, unknown>,
  rows?: Record<string, unknown>[],
): CourseCategoryTab | undefined {
  const ct =
    (bodyObj &&
      (strVal(bodyObj, 'teachingClassType', 'kclx', 'tabType', 'courseType').toUpperCase() || '')) ||
    '';
  if (ct && CLASS_TYPE_TO_TAB[ct]) return CLASS_TYPE_TO_TAB[ct];

  try {
    const parsed = new URL(url, 'https://newxk.urp.seu.edu.cn');
    const qType = (
      parsed.searchParams.get('teachingClassType') ??
      parsed.searchParams.get('kclx') ??
      ''
    ).toUpperCase();
    if (qType && CLASS_TYPE_TO_TAB[qType]) return CLASS_TYPE_TO_TAB[qType];
  } catch {
    // ignore malformed url
  }

  if (/\/elective\/select\b|selected|yxkc|mycourse|student\/clazz/i.test(url)) return 'enrolled';
  if (/tykc|sport/i.test(url)) return 'pe';
  if (/xgxk|general|public/i.test(url)) return 'general';
  if (/tjkc|recommend/i.test(url)) return 'recommended';

  // The portal may use a custom class type for a special round. Keep its real
  // request template instead of synthesizing a recommended-course request.
  if (/\/clazz\/(list|query)\b/i.test(url) &&
      (detectActiveTabFromDom() === 'special' ||
       ((ct || /[?&](teachingClassType|kclx)=./i.test(url)) && specialMenu()))) {
    return 'special';
  }

  // Fallback 1: infer from row schema (e.g. SEU 通选课 flat row contains XGXKLB)
  const firstRow = rows?.[0];
  if (firstRow) {
    if ('XGXKLB' in firstRow || 'xgxklb' in firstRow) {
      const xgxklb = strVal(firstRow, 'XGXKLB', 'xgxklb');
      if (xgxklb || !('tcList' in firstRow)) {
        const domTab = detectActiveTabFromDom();
        return domTab ?? 'general';
      }
    }
    const kcm = strVal(firstRow, 'KCM', 'kcm', 'courseName');
    if (/体育/.test(kcm)) return 'pe';
  }

  // Fallback 2: currently active navbar tab text in DOM
  return detectActiveTabFromDom();
}

function parseBodySafe(
  body: unknown,
): { obj?: Record<string, unknown>; contentType: 'json' | 'form' | 'none' } {
  if (!body) return { contentType: 'none' };
  if (typeof body === 'string') {
    const trimmed = body.trim();
    if (trimmed.startsWith('{')) {
      try {
        const parsed = JSON.parse(trimmed) as unknown;
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          return { obj: parsed as Record<string, unknown>, contentType: 'json' };
        }
      } catch {
        // ignore
      }
    }
    if (trimmed.includes('=')) {
      const params = new URLSearchParams(trimmed);
      const obj: Record<string, unknown> = {};
      params.forEach((v, k) => {
        obj[k] = v;
      });
      if (Object.keys(obj).length > 0) return { obj, contentType: 'form' };
    }
  } else if (body instanceof URLSearchParams) {
    const obj: Record<string, unknown> = {};
    body.forEach((v, k) => {
      obj[k] = v;
    });
    return { obj, contentType: 'form' };
  }
  return { contentType: 'none' };
}

export class SeuNewxkAdapter implements PortalAdapter {
  readonly schoolId = 'seu';
  readonly schoolName = '东南大学';

  private tapped = false;
  private onUpdateCb: (() => void) | null = null;
  private batchId: string | undefined;
  private runtimeHeaders: Record<string, string> = {};
  private templates = new Map<CourseCategoryTab, LearnedTemplate>();
  private capturedById = new Map<string, TeachingSection>();
  private probes = new Map<string, SchemaProbeEntry>();

  matchesLocation(loc: Location): boolean {
    return loc.hostname === 'newxk.urp.seu.edu.cn';
  }

  // Invalidate in-flight requests as soon as the new round starts, before responses arrive.
  private generation = 0;

  private observeBatch(url: string, headers: Record<string, string>, body: unknown): number {
    let query: URLSearchParams;
    try {
      query = new URL(url, 'https://newxk.urp.seu.edu.cn').searchParams;
    } catch {
      return this.generation;
    }
    const sources = [parseBodySafe(body).obj ?? {}, Object.fromEntries(query), headers];
    for (const src of sources) {
      const key = Object.keys(src).find(
        (k) => /^(electivebatchcode|batchid|batchcode)$/i.test(k) && strVal(src, k),
      );
      if (!key) continue;
      const next = strVal(src, key);
      if (this.batchId && this.batchId !== next) {
        this.generation++;
        this.templates.clear();
        this.capturedById.clear();
        this.probes.clear();
        this.runtimeHeaders = {};
      }
      this.batchId = next;
      break;
    }
    return this.generation;
  }

  private detectBatchIdFromUrl(): string | undefined {
    if (this.batchId) return this.batchId;
    try {
      const url = new URL(location.href);
      const b = url.searchParams.get('batchId') ?? url.searchParams.get('electiveBatchCode');
      if (b) return b;
    } catch {
      // ignore
    }
    return this.batchId;
  }

  installNetworkTap(onUpdate: () => void): void {
    this.onUpdateCb = onUpdate;
    if (this.tapped) return;
    this.tapped = true;

    this.batchId = this.detectBatchIdFromUrl();
    const pageWin = getPageWindow();

    // 1. Passive fetch tap
    try {
      const origFetch = pageWin.fetch.bind(pageWin);
      pageWin.fetch = async (...args: Parameters<typeof fetch>): Promise<Response> => {
        const [input, init] = args;
        const url =
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        const method = (
          init?.method ?? (input instanceof Request ? input.method : 'GET')
        ).toUpperCase();
        const headers: Record<string, string> = {};

        try {
          const rawHeaders = init?.headers ?? (input instanceof Request ? input.headers : undefined);
          if (rawHeaders instanceof Headers) {
            rawHeaders.forEach((v, k) => {
              headers[k] = v;
            });
          } else if (Array.isArray(rawHeaders)) {
            rawHeaders.forEach(([k, v]) => {
              headers[k] = v;
            });
          } else if (rawHeaders && typeof rawHeaders === 'object') {
            Object.entries(rawHeaders).forEach(([k, v]) => {
              if (typeof v === 'string') headers[k] = v;
            });
          }
        } catch {
          // ignore header inspection failure
        }

        const tracked = READONLY_LIST_HINT_RE.test(url) && !FORBIDDEN_MUTATION_RE.test(url);
        const generation = tracked ? this.observeBatch(url, headers, init?.body) : -1;
        const resp = await origFetch(...args);
        try {
          if (tracked) {
            const cloned = resp.clone();
            cloned
              .json()
              .then((json) => {
                if (generation !== this.generation) return;
                this.recordObservedExchange(url, method, headers, init?.body, json);
              })
              .catch(() => {
                // Non-JSON response ignored
              });
          }
        } catch {
          // Never interfere with portal
        }
        return resp;
      };
    } catch {
      // Safe fallback
    }

    // 2. Passive XHR tap (ElementUI / axios in Vue SPAs usually uses XHR)
    try {
      const XHR = pageWin.XMLHttpRequest;
      const origOpen = XHR.prototype.open;
      const origSetHeader = XHR.prototype.setRequestHeader;
      const origSend = XHR.prototype.send;
      const adapter = this;

      interface TrackedXhr extends XMLHttpRequest {
        __xuankeMeta?: {
          method: string;
          url: string;
          headers: Record<string, string>;
          body?: unknown;
        };
      }

      XHR.prototype.open = function (
        this: TrackedXhr,
        method: string,
        url: string | URL,
        ...rest: unknown[]
      ) {
        this.__xuankeMeta = {
          method: String(method || 'GET').toUpperCase(),
          url: String(url),
          headers: {},
        };
        return origOpen.apply(this, [method, url, ...rest] as Parameters<typeof origOpen>);
      };

      XHR.prototype.setRequestHeader = function (this: TrackedXhr, name: string, value: string) {
        if (this.__xuankeMeta) {
          this.__xuankeMeta.headers[name] = value;
        }
        return origSetHeader.call(this, name, value);
      };

      XHR.prototype.send = function (
        this: TrackedXhr,
        body?: Document | XMLHttpRequestBodyInit | null,
      ) {
        const meta = this.__xuankeMeta;
        if (meta && READONLY_LIST_HINT_RE.test(meta.url) && !FORBIDDEN_MUTATION_RE.test(meta.url)) {
          meta.body = body;
          const generation = adapter.observeBatch(meta.url, meta.headers, body);
          this.addEventListener('load', () => {
            try {
              if (generation !== adapter.generation || this.__xuankeMeta !== meta) return;
              if (
                this.responseType === 'json' &&
                this.status >= 200 &&
                this.status < 300 &&
                this.response !== null &&
                this.response !== undefined
              ) {
                adapter.recordObservedExchange(meta.url, meta.method, meta.headers, meta.body, this.response);
                return;
              }
              if (
                this.status >= 200 &&
                this.status < 300 &&
                typeof this.responseText === 'string'
              ) {
                const text = this.responseText.trim();
                if (text.startsWith('{') || text.startsWith('[')) {
                  const json = JSON.parse(text) as unknown;
                  adapter.recordObservedExchange(
                    meta.url,
                    meta.method,
                    meta.headers,
                    meta.body,
                    json,
                  );
                }
              }
            } catch {
              // Ignore non-JSON or parse error
            }
          });
        }
        return origSend.call(this, body);
      };
    } catch {
      // Safe fallback
    }
  }

  private recordObservedExchange(
    rawUrl: string,
    method: string,
    headers: Record<string, string>,
    rawBody: unknown,
    json: unknown,
  ): void {
    this.observeBatch(rawUrl, headers, rawBody);
    for (const [k, v] of Object.entries(headers)) {
      if (/^(authorization|token|batchid|content-type|x-requested-with)$/i.test(k) && v) {
        const lower = k.toLowerCase();
        // Deduplicate case-insensitively so the freshest token always overrides earlier casing
        for (const existingKey of Object.keys(this.runtimeHeaders)) {
          if (existingKey.toLowerCase() === lower && existingKey !== k) {
            delete this.runtimeHeaders[existingKey];
          }
        }
        this.runtimeHeaders[k] = v;
      }
    }

    const parsedBody = parseBodySafe(rawBody);
    const bodyObj = parsedBody.obj;

    const rows = extractRowsFromPayload(json);
    const inferredTab = inferTabFromRequest(rawUrl, bodyObj, rows);
    const rawClassType = bodyObj
      ? strVal(bodyObj, 'teachingClassType', 'kclx', 'tabType', 'courseType')
      : '';

    // Record anonymized schema probe entry (including nested tcList[0] keys for inspection!)
    try {
      const parsedUrl = new URL(rawUrl, location.origin);
      const probeKey = `${method}:${parsedUrl.pathname}:${rawClassType || inferredTab || 'unknown'}`;
      const sampleRow = rows[0];
      const sampleRowPreview: Record<string, string | number | boolean | null> = {};
      if (sampleRow) {
        for (const [k, v] of Object.entries(sampleRow).slice(0, 32)) {
          sampleRowPreview[k] = sanitizeValueForProbe(k, v);
        }
      }

      let sampleTcKeys: string[] | undefined;
      let sampleTcPreview: Record<string, string | number | boolean | null> | undefined;
      const nestedList = sampleRow?.tcList ?? sampleRow?.teachingClassList;
      if (Array.isArray(nestedList) && nestedList[0] && typeof nestedList[0] === 'object') {
        const tc0 = nestedList[0] as Record<string, unknown>;
        sampleTcKeys = Object.keys(tc0);
        sampleTcPreview = {};
        for (const [k, v] of Object.entries(tc0).slice(0, 36)) {
          sampleTcPreview[k] = sanitizeValueForProbe(k, v);
        }
      }

      const responseTopKeys =
        json && typeof json === 'object' && !Array.isArray(json)
          ? Object.keys(json as Record<string, unknown>)
          : ['[Array]'];

      this.probes.set(probeKey, {
        urlPath: parsedUrl.pathname,
        method,
        inferredTab,
        teachingClassType: rawClassType || undefined,
        requestParamKeys: Array.from(parsedUrl.searchParams.keys()),
        requestBodyKeys: bodyObj ? Object.keys(bodyObj) : [],
        responseTopKeys,
        sampleRowKeys: sampleRow ? Object.keys(sampleRow) : [],
        sampleRowPreview,
        sampleTcKeys,
        sampleTcPreview,
        capturedAt: new Date().toISOString(),
      });
    } catch {
      // ignore probe recording failure
    }

    if (inferredTab && (rows.length > 0 || /clazz\/list|elective\/select/i.test(rawUrl))) {
      const queryTemplate: Record<string, string> = {};
      try {
        const u = new URL(rawUrl, location.origin);
        u.searchParams.forEach((v, k) => {
          queryTemplate[k] = v;
        });
      } catch {
        // ignore
      }

      const isFiltered = isTemplateBodyFiltered(bodyObj);
      const prevTpl = this.templates.get(inferredTab);
      // Clean-priority rule: never let a search-filtered request overwrite an already-learned clean full-tab template
      if (!prevTpl || prevTpl.isFiltered || !isFiltered) {
        this.templates.set(inferredTab, {
          url: rawUrl,
          method: method === 'POST' ? 'POST' : 'GET',
          headers: { ...headers },
          contentType: parsedBody.contentType,
          bodyTemplate: bodyObj ? { ...bodyObj } : undefined,
          queryTemplate,
          tab: inferredTab,
          teachingClassType: rawClassType || undefined,
          isFiltered,
        });
      }
    }

    if (rows.length > 0) {
      const normalized = normalizeSectionRows(rows, inferredTab ?? 'recommended');
      for (const sec of normalized) {
        this.capturedById.set(sec.id, mergeTeachingSection(this.capturedById.get(sec.id), sec));
      }
    }

    this.onUpdateCb?.();
  }

  getStatus(): AdapterRuntimeStatus {
    return {
      schoolId: this.schoolId,
      schoolName: this.schoolName,
      batchId: this.detectBatchIdFromUrl(),
      learnedTabs: Array.from(this.templates.keys()),
      capturedCount: this.capturedById.size,
    };
  }

  private buildBatchMeta(stage: BatchMeta['stage']): BatchMeta {
    const titleText =
      typeof document !== 'undefined' ? (document.body?.innerText?.slice(0, 1200) ?? '') : '';
    const windowMatch = titleText.match(
      /(\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}(?::\d{2})?)\s*[至~～-]\s*(\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}(?::\d{2})?)/,
    );
    const semMatch = titleText.match(/(\d{4}-\d{4}学年[春秋夏]季学期[^\n\r]{0,16})/);
    const campusMatch = titleText.match(/(九龙湖|四牌楼|丁家桥|苏州|无锡)/);

    return {
      schoolId: this.schoolId,
      schoolName: this.schoolName,
      semester: semMatch?.[1]?.trim() || '当前选课学期',
      batchId: this.detectBatchIdFromUrl(),
      batchName: [semMatch?.[1]?.trim() || '东南大学选课批次', specialMenu()].filter(Boolean).join(' · '),
      campus: campusMatch ? `${campusMatch[1]}校区` : undefined,
      allowCrossCampus: /是否可跨校区[:：]\s*是/.test(titleText),
      allowConflict: /是否可冲突[:：]\s*是/.test(titleText),
      selectionWindow: windowMatch ? `${windowMatch[1]} ～ ${windowMatch[2]}` : undefined,
      capturedAt: new Date().toISOString(),
      stage,
    };
  }

  private resolveTemplateForTab(tab: CourseCategoryTab): LearnedTemplate | null {
    const direct = this.templates.get(tab);
    if (direct) return direct;

    // Sibling derivation: 金智 xsxk shares `/xsxk/elective/clazz/list` across tabs (prefer unfiltered sibling)
    const targetCode = DEFAULT_TAB_TO_CLASS_TYPE[tab];
    if (targetCode) {
      const siblings = Array.from(this.templates.values()).sort(
        (a, b) => Number(Boolean(a.isFiltered)) - Number(Boolean(b.isFiltered)),
      );
      for (const sibling of siblings) {
        if (sibling.tab === 'special' || sibling.tab === 'enrolled') continue;
        if (
          sibling.bodyTemplate &&
          ('teachingClassType' in sibling.bodyTemplate || 'kclx' in sibling.bodyTemplate)
        ) {
          const clonedBody = { ...sibling.bodyTemplate };
          if ('teachingClassType' in clonedBody) clonedBody.teachingClassType = targetCode;
          if ('kclx' in clonedBody) clonedBody.kclx = targetCode;
          return {
            ...sibling,
            bodyTemplate: clonedBody,
            tab,
            teachingClassType: targetCode,
            isFiltered: isTemplateBodyFiltered(clonedBody),
          };
        }
      }
    }

    return null;
  }

  private async executeTemplatePage(
    tpl: LearnedTemplate,
    pageNumber: number,
    pageSize: number,
  ): Promise<{ rows: Record<string, unknown>[]; total?: number; sessionExpired?: boolean }> {
    if (FORBIDDEN_MUTATION_RE.test(tpl.url)) {
      throw new Error('Blocked non-readonly URL by safety guard');
    }

    // Case-insensitive header merge, stripping forbidden Fetch headers to prevent server 400/stalls
    const headersMap = new Map<string, [string, string]>();
    const addHeaders = (src: Record<string, string>) => {
      for (const [k, v] of Object.entries(src)) {
        const lower = k.toLowerCase();
        if (
          !v ||
          /^(content-length|host|origin|referer|cookie|user-agent|sec-.*)$/.test(lower)
        ) {
          continue;
        }
        headersMap.set(lower, [k, v]);
      }
    };
    // Apply cached template headers first, then latest runtimeHeaders so refreshed auth/token always wins
    addHeaders(tpl.headers);
    addHeaders(this.runtimeHeaders);

    const urlObj = new URL(tpl.url, location.origin);
    let bodyStr: string | undefined;

    if (tpl.method === 'POST' && tpl.bodyTemplate) {
      const payload: Record<string, unknown> = { ...tpl.bodyTemplate };
      if ('pageNumber' in payload) payload.pageNumber = pageNumber;
      else if ('pageNum' in payload) payload.pageNum = pageNumber;
      else if ('pageIndex' in payload) payload.pageIndex = pageNumber;
      else payload.pageNumber = pageNumber;

      payload.pageSize = pageSize;

      if (tpl.contentType === 'form') {
        const params = new URLSearchParams();
        for (const [k, v] of Object.entries(payload)) {
          if (v !== undefined && v !== null) params.set(k, String(v));
        }
        bodyStr = params.toString();
        headersMap.set('content-type', [
          'Content-Type',
          'application/x-www-form-urlencoded;charset=UTF-8',
        ]);
      } else {
        bodyStr = JSON.stringify(payload);
        headersMap.set('content-type', ['Content-Type', 'application/json;charset=UTF-8']);
      }
    } else {
      if (tpl.queryTemplate) {
        for (const [k, v] of Object.entries(tpl.queryTemplate)) {
          urlObj.searchParams.set(k, v);
        }
      }
      urlObj.searchParams.set('pageNumber', String(pageNumber));
      urlObj.searchParams.set('pageSize', String(pageSize));
    }

    const headers: Record<string, string> = {};
    for (const [, [origKey, val]] of headersMap.entries()) {
      headers[origKey] = val;
    }

    // Use native content-script `window.fetch` (same-origin, avoids re-entering our unsafeWindow hook)
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 12_000);
    let res: Response;
    try {
      res = await window.fetch(urlObj.href, {
        method: tpl.method,
        headers,
        body: bodyStr,
        credentials: 'include',
        signal: controller.signal,
      });
    } finally {
      window.clearTimeout(timer);
    }

    if (res.status === 401 || res.status === 403 || res.url.includes('/profile/index')) {
      return { rows: [], sessionExpired: true };
    }

    if (!res.ok) {
      throw new Error(`选课接口返回异常 HTTP ${res.status}`);
    }

    const contentType = res.headers.get('content-type') ?? '';
    if (!contentType.includes('json')) {
      const text = await res.text();
      if (/登录|LOGIN|一卡通号/.test(text)) {
        return { rows: [], sessionExpired: true };
      }
      try {
        const parsed = JSON.parse(text) as unknown;
        return { rows: extractRowsFromPayload(parsed), total: extractTotalFromPayload(parsed) };
      } catch {
        throw new Error('选课接口响应格式异常，请确认登录状态后重试');
      }
    }

    const json = (await res.json()) as Record<string, unknown>;
    const code = Number(json.code);
    if (code === 401 || code === 403 || /登录|过期|失效/.test(String(json.msg ?? ''))) {
      return { rows: [], sessionExpired: true };
    }

    return {
      rows: extractRowsFromPayload(json),
      total: extractTotalFromPayload(json),
    };
  }

  private async pullTabPages(
    tab: CourseCategoryTab,
    maxPages: number,
  ): Promise<{
    sections: TeachingSection[];
    pagesFetched: number;
    sessionExpired?: boolean;
    warning?: string;
  }> {
    const tpl = this.resolveTemplateForTab(tab);
    if (!tpl) {
      const cached = Array.from(this.capturedById.values()).filter((s) => s.sourceTab === tab);
      return {
        sections: cached,
        pagesFetched: 0,
        warning:
          cached.length > 0
            ? `未学习到 ${tab} 请求模板，已复用被动捕获的 ${cached.length} 条记录`
            : `尚未捕获 ${tab} 栏目接口模板：请先在选课页面点击一次对应栏目后再拉取`,
      };
    }

    const generation = this.generation;
    const checkRound = () => {
      if (generation !== this.generation) throw new Error('轮次已变更，请重新拉取。');
    };
    const preferredPageSize = 50;
    const first = await this.executeTemplatePage(tpl, 1, preferredPageSize);
    checkRound();
    if (first.sessionExpired) {
      return { sections: [], pagesFetched: 1, sessionExpired: true };
    }

    const allSections = normalizeSectionRows(first.rows, tab);
    for (const sec of allSections) {
      this.capturedById.set(sec.id, mergeTeachingSection(this.capturedById.get(sec.id), sec));
    }

    let pagesFetched = 1;
    const total = first.total ?? first.rows.length;
    // If server returned fewer rows than total, honor the server's actual page size instead of clamping up to 10
    const actualPageSize =
      first.rows.length > 0
        ? first.rows.length < total
          ? first.rows.length
          : Math.min(preferredPageSize, Math.max(first.rows.length, 10))
        : preferredPageSize;
    const totalPages = Math.min(maxPages, Math.ceil(total / Math.max(1, actualPageSize)));

    const pendingPages: number[] = [];
    for (let p = 2; p <= totalPages; p++) pendingPages.push(p);

    let partialWarning: string | undefined;
    for (let i = 0; i < pendingPages.length; i += 2) {
      const batch = pendingPages.slice(i, i + 2);
      await sleep(180);
      checkRound();
      const settled = await Promise.allSettled(
        batch.map((p) => this.executeTemplatePage(tpl, p, actualPageSize)),
      );
      checkRound();
      let hadFailure = false;
      for (const item of settled) {
        if (item.status === 'rejected') {
          hadFailure = true;
          continue;
        }
        const r = item.value;
        pagesFetched++;
        if (r.sessionExpired) {
          return { sections: allSections, pagesFetched, sessionExpired: true };
        }
        const normalized = normalizeSectionRows(r.rows, tab);
        for (const sec of normalized) {
          this.capturedById.set(sec.id, mergeTeachingSection(this.capturedById.get(sec.id), sec));
          allSections.push(sec);
        }
      }
      if (hadFailure) {
        partialWarning = `${tab} 部分分页拉取失败，已保留成功获取的 ${allSections.length} 条记录`;
        break;
      }
    }

    const warningParts: string[] = [];
    if (tpl.isFiltered) {
      warningParts.push(
        `检测到选课页「${CATEGORY_TAB_LABELS[tab]}」带有顶部搜索/筛选条件，本次仅拉取匹配结果；如需全量请在选课页清空筛选后重点该栏目`,
      );
    }
    if (partialWarning) {
      warningParts.push(partialWarning);
    } else if (total > totalPages * actualPageSize) {
      warningParts.push(`${tab} 共 ${total} 条，出于限流保护仅扫描前 ${totalPages} 页`);
    }
    const warning = warningParts.length > 0 ? warningParts.join('；') : undefined;

    return { sections: allSections, pagesFetched, warning };
  }

  async fetchStage1(): Promise<CourseSnapshot> {
    const collected = new Map<string, TeachingSection>();
    const warnings: string[] = [];
    const completeTabs: CourseCategoryTab[] = [];
    const freshEnrolledIds = new Set<string>();

    const generation = this.generation;
    const tabs: CourseCategoryTab[] = ['enrolled'];
    const menu = specialMenu();
    if (this.templates.has('special')) {
      tabs.push('special');
      if (this.templates.has('recommended')) tabs.push('recommended');
    } else if (menu && !this.templates.has('recommended')) {
      throw new Error(`请先在选课页顶部点开「${menu}」，等课程列表加载后再拉取。`);
    } else {
      tabs.push('recommended');
    }
    for (const tab of tabs) {
      if (generation !== this.generation) break;
      try {
        const res = await this.pullTabPages(tab, 8);
        if (res.sessionExpired) {
          throw Object.assign(new Error('选课系统会话已过期，请在选课页重新登录后重试'), {
            code: 'SESSION_EXPIRED',
          });
        }
        if (res.warning) {
          warnings.push(res.warning);
        } else if (res.pagesFetched > 0) {
          completeTabs.push(tab);
        }
        for (const sec of res.sections) {
          if (tab === 'enrolled' || sec.isPreEnrolled) {
            freshEnrolledIds.add(sec.id);
          }
          collected.set(sec.id, mergeTeachingSection(collected.get(sec.id), sec));
        }
      } catch (err) {
        const errObj = err as { code?: string; message?: string };
        if (errObj?.code === 'SESSION_EXPIRED') throw err;
        warnings.push(`${tab} 拉取失败：${errObj?.message || '网络异常'}`);
      }
    }

    if (generation !== this.generation) throw new Error('选课轮次已切换，请重新拉取当前轮次');
    // If `enrolled` was freshly and completely fetched, reconcile stale `isPreEnrolled` flags
    if (completeTabs.includes('enrolled')) {
      for (const [id, sec] of this.capturedById.entries()) {
        if (sec.isPreEnrolled && !freshEnrolledIds.has(id)) {
          this.capturedById.set(id, { ...sec, isPreEnrolled: false });
        }
      }
    }

    for (const sec of this.capturedById.values()) {
      if (collected.has(sec.id) || completeTabs.includes(sec.sourceTab)) continue;
      const secSources = sec.sources ?? [sec.sourceTab];
      if (
        secSources.some((source) => tabs.includes(source)) ||
        sec.isPreEnrolled ||
        (!tabs.includes('special') && (sec.nature === 'compulsory' || sec.nature === 'limited'))
      ) {
        collected.set(sec.id, sec);
      }
    }

    const allStage1Raw = Array.from(collected.values());
    // Keep special-round sections even when the portal labels them as electives.
    // (recommended electives stay cached in `this.capturedById` for Stage 2!)
    const skeletonOnly = allStage1Raw.filter(
      (s) =>
        (s.sources ?? [s.sourceTab]).includes('special') ||
        s.isPreEnrolled ||
        s.nature === 'compulsory' ||
        s.nature === 'limited',
    );
    const sections = skeletonOnly.length > 0 ? skeletonOnly : allStage1Raw;

    return {
      schemaVersion: SCHEMA_VERSION,
      meta: this.buildBatchMeta('stage1'),
      sections,
      exclusiveGroups: detectAutoExclusiveGroups(sections),
      warnings: warnings.length > 0 ? warnings : undefined,
      completeTabs,
    };
  }

  async fetchStage2(query: Stage2FilterQuery): Promise<Stage2FetchResult> {
    const generation = this.generation;
    const maxPages = Math.min(20, Math.max(1, query.maxPagesPerTab ?? 10));
    const mergedMap = new Map<string, TeachingSection>();
    const warnings: string[] = [];
    const tabsFetched: CourseCategoryTab[] = [];
    const completeTabs: CourseCategoryTab[] = [];
    let scannedRaw = 0;
    let pagesFetched = 0;

    for (const tab of query.targetTabs) {
      if (generation !== this.generation) break;
      try {
        const pulled = await this.pullTabPages(tab, maxPages);
        if (pulled.sessionExpired) {
          if (mergedMap.size === 0) {
            throw Object.assign(
              new Error('选课系统会话已过期，请在选课页重新登录后再拉取第 2 阶段'),
              { code: 'SESSION_EXPIRED' },
            );
          }
          warnings.push(`${tab} 会话已过期，已保留前面成功获取的栏目数据`);
          continue;
        }
        if (pulled.warning) {
          warnings.push(pulled.warning);
        } else if (pulled.pagesFetched > 0) {
          completeTabs.push(tab);
        }
        pagesFetched += pulled.pagesFetched;
        tabsFetched.push(tab);

        const rawTabSections =
          tab === 'recommended'
            ? pulled.sections.filter((s) => s.nature === 'elective' || s.nature === 'limited')
            : pulled.sections;

        scannedRaw += rawTabSections.length;

        // Return full tab sections without dropping A-conflicting rows so switching plans
        // or adjusting local filters never loses candidates.
        for (const sec of rawTabSections) {
          const prev = mergedMap.get(sec.id) ?? this.capturedById.get(sec.id);
          mergedMap.set(sec.id, mergeTeachingSection(prev, sec));
        }
      } catch (err) {
        const errObj = err as { code?: string; message?: string };
        if (errObj?.code === 'SESSION_EXPIRED') throw err;
        warnings.push(`${tab} 拉取失败：${errObj?.message || '网络异常'}`);
      }
    }

    if (generation !== this.generation) throw new Error('轮次已变更，请先重新拉取第 1 阶段');
    const sections = Array.from(mergedMap.values());
    return {
      batchId: this.batchId,
      sections,
      stats: {
        scannedRaw,
        keptAfterFilter: sections.length,
        droppedByConflict: 0,
        droppedByPreference: 0,
        tabsFetched,
        completeTabs,
        pagesFetched,
        warnings,
      },
    };
  }

  exportCapturedSnapshot(): CourseSnapshot {
    const sections = Array.from(this.capturedById.values());
    return {
      schemaVersion: SCHEMA_VERSION,
      meta: this.buildBatchMeta('full'),
      sections,
      exclusiveGroups: detectAutoExclusiveGroups(sections),
    };
  }

  exportAnonymizedProbe(): SchemaProbeReport {
    return {
      schoolId: this.schoolId,
      protocol: BRIDGE_PROTOCOL,
      exportedAt: new Date().toISOString(),
      note: '已自动脱敏学号、Token 与个人身份信息，仅保留接口路径、参数键名与字段样本用于校准适配器。',
      learnedTabs: Array.from(this.templates.keys()),
      entries: Array.from(this.probes.values()),
    };
  }
}
