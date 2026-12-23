import type { MeetingSession, Weekday } from './schema';

const WEEKDAY_MAP: Record<string, Weekday> = {
  一: 1,
  二: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  日: 7,
  天: 7,
  '1': 1,
  '2': 2,
  '3': 3,
  '4': 4,
  '5': 5,
  '6': 6,
  '7': 7,
};

const DEFAULT_WEEKS = Array.from({ length: 16 }, (_, i) => i + 1);

/**
 * Parses a Chinese week expression like:
 * - "1-16周"
 * - "1-2周,9周,13周"
 * - "1-16周(单)" / "1-16单周" / "2-16双周"
 * - "11周"
 */
export function parseWeekExpression(expr: string): number[] {
  const cleaned = expr
    .replace(/[（]/g, '(')
    .replace(/[）]/g, ')')
    .replace(/[，、]/g, ',')
    .replace(/[～~至]/g, '-')
    .trim();

  if (!cleaned) return [];

  const weeks = new Set<number>();
  const globalParity: 'odd' | 'even' | null =
    /\(单\)|单周/.test(cleaned) && !/\(双\)|双周/.test(cleaned)
      ? 'odd'
      : /\(双\)|双周/.test(cleaned) && !/\(单\)|单周/.test(cleaned)
        ? 'even'
        : null;

  const parts = cleaned.split(',').map((p) => p.trim()).filter(Boolean);

  for (const part of parts) {
    const localParity: 'odd' | 'even' | null = /\(单\)|单/.test(part)
      ? 'odd'
      : /\(双\)|双/.test(part)
        ? 'even'
        : globalParity;

    const rangeMatch = part.match(/(\d+)\s*-\s*(\d+)/);
    if (rangeMatch) {
      const start = Number(rangeMatch[1]);
      const end = Number(rangeMatch[2]);
      const lo = Math.max(1, Math.min(start, end));
      const hi = Math.min(30, Math.max(start, end));
      for (let w = lo; w <= hi; w++) {
        if (localParity === 'odd' && w % 2 === 0) continue;
        if (localParity === 'even' && w % 2 !== 0) continue;
        weeks.add(w);
      }
      continue;
    }

    const singleMatch = part.match(/(\d+)/);
    if (singleMatch) {
      const w = Number(singleMatch[1]);
      if (w >= 1 && w <= 30) {
        if (localParity === 'odd' && w % 2 === 0) continue;
        if (localParity === 'even' && w % 2 !== 0) continue;
        weeks.add(w);
      }
    }
  }

  return Array.from(weeks).sort((a, b) => a - b);
}

/**
 * Formats a sorted list of week numbers compactly, e.g.:
 * - [1..16] -> "1-16周"
 * - [1, 2, 9, 13] -> "1-2,9,13周"
 * - [1, 3, 5, 7] -> "1-7单周"
 */
export function formatWeeksCompact(weeks: number[]): string {
  const unique = Array.from(new Set(weeks)).sort((a, b) => a - b);
  if (unique.length === 0) return '未定周';
  if (unique.length === 1) return `${unique[0]}周`;

  // Detect pure odd or even contiguous progression (length >= 3)
  if (unique.length >= 3) {
    const allOdd = unique.every((w) => w % 2 === 1);
    const allEven = unique.every((w) => w % 2 === 0);
    const isStep2 = unique.every((w, i) => i === 0 || w - unique[i - 1] === 2);
    if (isStep2 && (allOdd || allEven)) {
      return `${unique[0]}-${unique[unique.length - 1]}${allOdd ? '单周' : '双周'}`;
    }
  }

  const ranges: string[] = [];
  let start = unique[0];
  let prev = unique[0];

  for (let i = 1; i < unique.length; i++) {
    const cur = unique[i];
    if (cur === prev + 1) {
      prev = cur;
    } else {
      ranges.push(start === prev ? `${start}` : `${start}-${prev}`);
      start = cur;
      prev = cur;
    }
  }
  ranges.push(start === prev ? `${start}` : `${start}-${prev}`);
  return `${ranges.join(',')}周`;
}

/**
 * Cleans trailing punctuation/separators from a classroom string.
 */
function cleanRoomString(rawRoom: string): string {
  return rawRoom
    .replace(/^[\s,，;；/、]+/, '')
    .replace(/[\s,，;；/、]+$/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Parses a raw Chinese time & location string into structured MeetingSession[].
 *
 * Supported patterns:
 * - "1-16周 星期二 8-9节 教一-206"
 * - "1-8周 星期二 3-4节 教四-10, 1-8周 星期四 3-4节 教四-10, 9-16周 星期二 2-5节 教四-102"
 * - "1-2周,9周,13周 星期六 6-9节 教四-203"
 * - "1-10周 星期二 11-13节 教二-305;11周 星期二 11-12节 教二-305"
 * - "1-16周(单) 星期三 3-4节 教二-101"
 * - "1-8周 周二3-4、周四3-4"
 * - "1-16周 星期一 3-4节 九龙湖其它 体育馆二楼东门厅（一）"
 */
export function parseTimePlaceString(raw: string): MeetingSession[] {
  if (!raw || !raw.trim()) return [];

  const normalized = raw
    .replace(/\r\n?/g, '\n')
    .replace(/[～~]/g, '-')
    .replace(/\t/g, ' ')
    .trim();

  // Regex finds each meeting anchor: optional week prefix + weekday + period range.
  // Supports both "1-2周,9周,13周" and omitted-inner-周 shorthand "1-4,6-8,10-16周",
  // while guarding against capturing trailing digits of room numbers like "教一-204,11周".
  const weekNum = '(?:[12]\\d|30|[1-9])';
  const weekRange = `第?${weekNum}(?:\\s*-\\s*${weekNum})?`;
  const weekParity = '(?:\\s*[（(](?:单|双)[)）])?';
  const weekAtomOpt = `${weekRange}(?:\\s*(?:单|双)?周)?${weekParity}`;
  const weekAtomReq = `${weekRange}\\s*(?:单|双)?周${weekParity}`;
  const weekPrefix = `((?<![-\\d\\u4e00-\\u9fa5])(?:${weekAtomOpt}\\s*[,，、]\\s*)*${weekAtomReq})`;
  const weekdayToken = '(?:星期|周)([一二三四五六日天1-7])';
  const periodToken = '第?\\s*(\\d+)(?:\\s*节?\\s*-\\s*第?\\s*(\\d+))?\\s*节?';

  const anchorRegex = new RegExp(
    `(?:${weekPrefix}\\s*)?${weekdayToken}\\s*${periodToken}`,
    'g',
  );

  interface AnchorMatch {
    index: number;
    endIndex: number;
    weekRaw?: string;
    dayChar: string;
    startPeriod: number;
    endPeriod: number;
    fullMatch: string;
  }

  const anchors: AnchorMatch[] = [];
  let match: RegExpExecArray | null;
  while ((match = anchorRegex.exec(normalized)) !== null) {
    const startPeriod = Number(match[3]);
    const endPeriod = match[4] ? Number(match[4]) : startPeriod;
    if (
      !Number.isFinite(startPeriod) ||
      !Number.isFinite(endPeriod) ||
      startPeriod < 1 ||
      endPeriod > 15 ||
      endPeriod < startPeriod
    ) {
      continue;
    }

    anchors.push({
      index: match.index,
      endIndex: match.index + match[0].length,
      weekRaw: match[1]?.trim(),
      dayChar: match[2],
      startPeriod,
      endPeriod,
      fullMatch: match[0],
    });
  }

  if (anchors.length === 0) return [];

  const sessions: MeetingSession[] = [];
  let lastWeeks: number[] = DEFAULT_WEEKS;

  for (let i = 0; i < anchors.length; i++) {
    const cur = anchors[i];
    const nextStart = i + 1 < anchors.length ? anchors[i + 1].index : normalized.length;
    const trailingText = normalized.slice(cur.endIndex, nextStart);

    // Strip any leading/trailing delimiters; if trailingText splits across newline/semicolon,
    // keep only the first non-empty room token belonging to this session.
    const roomPart = trailingText.split(/[;\n；]/)[0] ?? '';
    const room = cleanRoomString(roomPart);

    const day = WEEKDAY_MAP[cur.dayChar];
    if (!day) continue;

    let weeks: number[];
    if (cur.weekRaw) {
      weeks = parseWeekExpression(cur.weekRaw);
      if (weeks.length === 0) weeks = DEFAULT_WEEKS;
      lastWeeks = weeks;
    } else {
      // Shorthand like "1-8周 周二3-4、周四3-4": inherit previous week prefix
      weeks = [...lastWeeks];
    }

    const weekLabel = formatWeeksCompact(weeks);
    sessions.push({
      day,
      startPeriod: cur.startPeriod,
      endPeriod: cur.endPeriod,
      weeks,
      weekLabel,
      room,
      raw: `${cur.fullMatch}${room ? ` ${room}` : ''}`.trim(),
    });
  }

  // Deduplicate exact identical sessions (some portals repeat lines)
  const seen = new Set<string>();
  return sessions.filter((s) => {
    const key = `${s.day}|${s.startPeriod}|${s.endPeriod}|${s.weeks.join(',')}|${s.room}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function isSessionActiveInWeek(session: MeetingSession, week: number): boolean {
  if (week <= 0) return true;
  return session.weeks.includes(week);
}
