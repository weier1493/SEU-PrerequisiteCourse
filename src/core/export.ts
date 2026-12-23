import {
  COURSE_NATURE_LABELS,
  COURSE_NATURE_ORDER,
  SCHEMA_VERSION,
  type BatchMeta,
  type CourseSnapshot,
  type SavedPlanSnapshot,
  type TeachingSection,
} from './schema';

function escapeCsvCell(value: string | number): string {
  const str = String(value ?? '');
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function sortSectionsForChecklist(sections: TeachingSection[]): TeachingSection[] {
  return [...sections].sort((a, b) => {
    const orderDiff = COURSE_NATURE_ORDER[a.nature] - COURSE_NATURE_ORDER[b.nature];
    if (orderDiff !== 0) return orderDiff;
    const codeDiff = a.courseCode.localeCompare(b.courseCode);
    if (codeDiff !== 0) return codeDiff;
    return a.sectionNo.localeCompare(b.sectionNo);
  });
}

/**
 * Generates an Excel-friendly UTF-8 BOM CSV cheat sheet for rapid enrollment.
 */
export function generateSelectionCsv(
  sections: TeachingSection[],
  planName: string,
  meta?: BatchMeta,
): string {
  const ordered = sortSectionsForChecklist(sections);
  const header = [
    '方案名称',
    '课程性质',
    '课程号',
    '教学班号',
    '课程名称',
    '专项/类别',
    '学分',
    '任课教师',
    '上课时间与地点',
    '容量/已选/剩余',
    '开课单位',
    '备注',
    '余量获取时间',
  ];

  const rows: string[][] = [header];
  for (const s of ordered) {
    const subTag = s.sportName ?? s.generalCategory ?? '';
    const capInfo = `${s.capacity}/${s.enrolled}/${s.remaining}`;
    const remarks = [
      ...s.remarks,
      s.genderLimit === 'male' ? '限男' : s.genderLimit === 'female' ? '限女' : '',
    ]
      .filter(Boolean)
      .join('；');

    rows.push([
      planName,
      COURSE_NATURE_LABELS[s.nature],
      s.courseCode,
      s.sectionNo,
      s.courseName,
      subTag,
      String(s.credits),
      s.teachers.join('、') || '未安排教师',
      s.rawTimePlace ||
        s.sessions
          .map((m) => `${m.weekLabel} 周${m.day} ${m.startPeriod}-${m.endPeriod}节 ${m.room}`)
          .join('；'),
      capInfo,
      s.department,
      remarks,
      s.fetchedAt ?? '',
    ]);
  }

  if (meta?.batchName) {
    rows.push([
      '批次信息',
      meta.semester,
      meta.batchName,
      meta.campus ?? '',
      meta.program ?? '',
      '',
      '',
      '',
      meta.selectionWindow ?? '',
      '',
      meta.schoolName,
      `导出时间 ${new Date().toLocaleString('zh-CN')}`,
      '',
    ]);
  }

  const body = rows.map((r) => r.map(escapeCsvCell).join(',')).join('\r\n');
  return `\uFEFF${body}\r\n`;
}

/**
 * Generates a compact plain-text cheat sheet suitable for clipboard copy before selection opens.
 */
export function generateCheatSheetText(
  sections: TeachingSection[],
  planName: string,
  meta?: BatchMeta,
): string {
  const ordered = sortSectionsForChecklist(sections);
  const totalCredits =
    Math.round(ordered.reduce((acc, s) => acc + s.credits, 0) * 100) / 100;

  const lines: string[] = [
    `【${planName}】选课备忘清单（共 ${ordered.length} 门 / ${totalCredits} 学分）`,
  ];

  if (meta) {
    lines.push(
      `批次：${meta.batchName}${meta.selectionWindow ? ` | 窗口：${meta.selectionWindow}` : ''}`,
    );
  }
  lines.push('----------------------------------------');

  ordered.forEach((s, idx) => {
    const natureLabel = COURSE_NATURE_LABELS[s.nature];
    const extraTitle = s.sportName ? ` · ${s.sportName}` : '';
    const teachers = s.teachers.join('、') || '未安排教师';
    const note =
      s.genderLimit === 'male'
        ? ' [限男]'
        : s.genderLimit === 'female'
          ? ' [限女]'
          : '';
    lines.push(
      `${idx + 1}. [${natureLabel}] ${s.courseCode} [${s.sectionNo}] ${s.courseName}${extraTitle} (${s.credits}分) | ${teachers}${note}`,
    );
    if (s.rawTimePlace) {
      lines.push(`   时间地点：${s.rawTimePlace}`);
    }
  });

  return lines.join('\n');
}

export function validateCourseSnapshot(
  raw: unknown,
): { ok: true; snapshot: CourseSnapshot } | { ok: false; error: string } {
  if (!raw || typeof raw !== 'object') {
    return { ok: false, error: 'JSON 根节点必须是对象' };
  }
  const obj = raw as Record<string, unknown>;
  if (!obj.meta || typeof obj.meta !== 'object') {
    return { ok: false, error: '缺少 meta 批次元数据字段' };
  }
  if (!Array.isArray(obj.sections)) {
    return { ok: false, error: '缺少 sections 课程教学班数组' };
  }

  if (
    obj.exclusiveGroups !== undefined &&
    (!Array.isArray(obj.exclusiveGroups) ||
      !obj.exclusiveGroups.every(
        (g) =>
          g &&
          typeof g === 'object' &&
          Array.isArray((g as Record<string, unknown>).courseCodes),
      ))
  ) {
    return { ok: false, error: 'exclusiveGroups 互斥组格式错误' };
  }

  const seenIds = new Map<string, string>();
  for (let i = 0; i < obj.sections.length; i++) {
    const item = obj.sections[i] as Record<string, unknown> | null;
    if (
      !item ||
      typeof item !== 'object' ||
      typeof item.id !== 'string' ||
      !item.id.trim() ||
      item.id === '__proto__' ||
      item.id === 'constructor' ||
      item.id === 'prototype' ||
      typeof item.courseCode !== 'string' ||
      typeof item.courseName !== 'string' ||
      typeof item.sectionNo !== 'string' ||
      typeof item.credits !== 'number' ||
      !Number.isFinite(item.credits) ||
      !Array.isArray(item.teachers) ||
      !Array.isArray(item.remarks) ||
      (item.sources !== undefined && !Array.isArray(item.sources)) ||
      !Array.isArray(item.sessions) ||
      !item.sessions.every((m) => {
        if (!m || typeof m !== 'object') return false;
        const ses = m as Record<string, unknown>;
        return (
          Number.isInteger(ses.day) &&
          (ses.day as number) >= 1 &&
          (ses.day as number) <= 7 &&
          Number.isInteger(ses.startPeriod) &&
          Number.isInteger(ses.endPeriod) &&
          (ses.startPeriod as number) >= 1 &&
          (ses.endPeriod as number) >= (ses.startPeriod as number) &&
          (ses.endPeriod as number) <= 30 &&
          Array.isArray(ses.weeks) &&
          ses.weeks.every((w) => Number.isInteger(w) && (w as number) >= 1 && (w as number) <= 30)
        );
      })
    ) {
      return {
        ok: false,
        error: `第 ${i + 1} 条教学班记录格式无效或缺少必要字段 (id/courseCode/courseName/sectionNo/credits/sessions)`,
      };
    }

    const identity = `${item.courseCode}\0${item.sectionNo}`;
    const prevIdentity = seenIds.get(item.id);
    if (prevIdentity && prevIdentity !== identity) {
      return {
        ok: false,
        error: `教学班 ID "${item.id}" 重复且对应的课程号或班号不一致`,
      };
    }
    seenIds.set(item.id, identity);
  }

  let validatedPlans: SavedPlanSnapshot[] | undefined;
  let validatedActivePlanId: string | undefined;
  if (obj.plans !== undefined) {
    if (!Array.isArray(obj.plans) || obj.plans.length === 0) {
      return { ok: false, error: 'plans 方案列表格式错误' };
    }
    const parsedPlans: SavedPlanSnapshot[] = [];
    for (let i = 0; i < obj.plans.length; i++) {
      const p = obj.plans[i] as Record<string, unknown> | null;
      if (
        !p ||
        typeof p !== 'object' ||
        typeof p.id !== 'string' ||
        !p.id.trim() ||
        typeof p.name !== 'string' ||
        !Array.isArray(p.selectedIds) ||
        !p.selectedIds.every((id) => typeof id === 'string' && seenIds.has(id))
      ) {
        return {
          ok: false,
          error: `第 ${i + 1} 套备份方案格式无效或引用了不存在的教学班 ID`,
        };
      }
      parsedPlans.push({
        id: p.id,
        name: p.name,
        selectedIds: [...new Set(p.selectedIds as string[])],
        updatedAt: typeof p.updatedAt === 'string' ? p.updatedAt : new Date().toISOString(),
      });
    }
    validatedPlans = parsedPlans;
    if (
      typeof obj.activePlanId === 'string' &&
      parsedPlans.some((p) => p.id === obj.activePlanId)
    ) {
      validatedActivePlanId = obj.activePlanId;
    } else {
      validatedActivePlanId = parsedPlans[0].id;
    }
  }

  const snapshot: CourseSnapshot = {
    schemaVersion: typeof obj.schemaVersion === 'string' ? obj.schemaVersion : SCHEMA_VERSION,
    meta: obj.meta as BatchMeta,
    sections: obj.sections as TeachingSection[],
    exclusiveGroups: Array.isArray(obj.exclusiveGroups)
      ? (obj.exclusiveGroups as CourseSnapshot['exclusiveGroups'])
      : undefined,
    plans: validatedPlans,
    activePlanId: validatedActivePlanId,
  };

  return { ok: true, snapshot };
}
