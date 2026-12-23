import {
  COURSE_NATURE_LABELS,
  WEEKDAY_LABELS,
  findSectionConflicts,
  getExclusivePeerCodes,
  type ExclusiveGroup,
  type TeachingSection,
} from '@core/index';
import { AlertTriangle, BookOpen, Check, Clock, MapPin, Users } from 'lucide-react';

interface DetailPanelProps {
  section: TeachingSection | null;
  allSections: TeachingSection[];
  selectedIds: Set<string>;
  selectedSections: TeachingSection[];
  allExclusiveGroups: ExclusiveGroup[];
  onToggleSection: (sectionId: string) => void;
  onSelectSectionDetail: (sectionId: string) => void;
}

export function DetailPanel({
  section,
  allSections,
  selectedIds,
  selectedSections,
  allExclusiveGroups,
  onToggleSection,
  onSelectSectionDetail,
}: DetailPanelProps) {
  if (!section) {
    return (
      <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50/70 p-6 text-center text-xs text-slate-500 space-y-1.5">
        <BookOpen className="w-5 h-5 mx-auto text-slate-400" />
        <div className="font-medium text-slate-700">点击左侧课表卡片或任意课程</div>
        <div>在这里查看完整排课时间、全部平行教学班以及冲突排查明细。</div>
      </div>
    );
  }

  const isSelected = selectedIds.has(section.id);
  const peerCodes = getExclusivePeerCodes(section.courseCode, allExclusiveGroups);
  const conflicts = findSectionConflicts(section, selectedSections, peerCodes);
  const siblingSections = allSections
    .filter((s) => s.courseCode === section.courseCode)
    .sort((a, b) => a.sectionNo.localeCompare(b.sectionNo, undefined, { numeric: true }));

  return (
    <div className="space-y-4">
      {/* Main header card */}
      <div className="rounded-xl border border-slate-200 bg-white p-3.5 space-y-2.5">
        <div className="flex items-start justify-between gap-2">
          <div>
            <div className="flex items-center gap-1.5 flex-wrap">
              <span className="text-[10px] font-medium px-1.5 py-0.5 rounded bg-blue-100 text-blue-700">
                {COURSE_NATURE_LABELS[section.nature]}
              </span>
              <span className="font-mono text-xs text-slate-500">
                {section.courseCode} [{section.sectionNo}]
              </span>
              <span className="text-xs font-medium text-slate-700">{section.credits} 学分</span>
            </div>
            <h3 className="text-sm font-bold text-slate-900 mt-1">
              {section.courseName}
              {section.sportName ? ` · ${section.sportName}` : ''}
            </h3>
            <div className="text-xs text-slate-500 mt-0.5">
              {section.department}
              {section.campus ? ` · ${section.campus}` : ''}
            </div>
          </div>

          <button
            type="button"
            onClick={() => onToggleSection(section.id)}
            className={`shrink-0 px-3 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer ${
              isSelected
                ? 'bg-rose-50 text-rose-700 border border-rose-200 hover:bg-rose-100'
                : 'bg-blue-600 text-white hover:bg-blue-700'
            }`}
          >
            {isSelected ? '移出课表' : '加入课表'}
          </button>
        </div>

        <div className="grid grid-cols-2 gap-2 pt-2 border-t border-slate-100 text-xs">
          <div className="flex items-center gap-1.5 text-slate-700">
            <Users className="w-3.5 h-3.5 text-slate-400" />
            <span>{section.teachers.join('、') || '未安排教师'}</span>
          </div>
          <div className="text-slate-600 tabular-nums">
            容量 {section.capacity} · 已选 {section.enrolled} · 剩{' '}
            <strong className="text-slate-900">{section.remaining}</strong>
            {section.fetchedAt && (
              <span className="block text-[10px] text-slate-400 mt-0.5">
                获取于 {new Date(section.fetchedAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}
              </span>
            )}
          </div>
        </div>

        {/* Sessions */}
        <div className="space-y-1.5 pt-2 border-t border-slate-100">
          <div className="text-[11px] font-semibold text-slate-700 flex items-center gap-1">
            <Clock className="w-3.5 h-3.5 text-slate-400" />
            上课时间与地点（{section.sessions.length} 段）
          </div>
          {section.sessions.map((s, idx) => (
            <div
              key={idx}
              className="rounded-lg bg-slate-50 border border-slate-200/70 px-2.5 py-1.5 text-xs flex items-center justify-between gap-2"
            >
              <span className="font-medium text-slate-800">
                {s.weekLabel} · {WEEKDAY_LABELS[s.day]} {s.startPeriod}-{s.endPeriod}节
              </span>
              <span className="text-slate-500 inline-flex items-center gap-1 truncate">
                <MapPin className="w-3 h-3 shrink-0" />
                {s.room || '地点未定'}
              </span>
            </div>
          ))}
        </div>

        {/* Conflict audit */}
        {conflicts.length > 0 && (
          <div className="rounded-lg border border-red-200 bg-red-50 p-2.5 space-y-1 text-xs text-red-700">
            <div className="font-semibold flex items-center gap-1">
              <AlertTriangle className="w-3.5 h-3.5" />
              与当前方案存在 {conflicts.length} 处冲突
            </div>
            {conflicts.map((c, idx) => (
              <div key={idx} className="text-[11px]">
                • 与《{c.withSection.courseName}》[{c.withSection.sectionNo}] 在{' '}
                {c.overlaps
                  .map(
                    (o) =>
                      `${WEEKDAY_LABELS[o.day]} 第${o.periods.join(',')}节（第${o.weeks.join(',')}周）`,
                  )
                  .join('；')}{' '}
                重叠
              </div>
            ))}
          </div>
        )}

        {/* Remarks */}
        {(section.genderLimit !== 'none' || section.remarks.length > 0) && (
          <div className="flex flex-wrap gap-1.5 pt-1 text-[11px]">
            {section.genderLimit === 'male' && (
              <span className="px-2 py-0.5 rounded bg-amber-100 text-amber-800">仅限男生</span>
            )}
            {section.genderLimit === 'female' && (
              <span className="px-2 py-0.5 rounded bg-pink-100 text-pink-800">仅限女生</span>
            )}
            {section.remarks.map((r, i) => (
              <span key={i} className="px-2 py-0.5 rounded bg-slate-100 text-slate-700">
                {r}
              </span>
            ))}
          </div>
        )}
      </div>

      {/* Sibling parallel classes */}
      {siblingSections.length > 1 && (
        <div className="space-y-1.5">
          <div className="text-xs font-semibold text-slate-800">
            同课程其他平行教学班（共 {siblingSections.length} 个）
          </div>
          <div className="space-y-1 max-h-64 overflow-y-auto pr-1">
            {siblingSections.map((sib) => {
              const sibPicked = selectedIds.has(sib.id);
              const sibConflicts = findSectionConflicts(sib, selectedSections, peerCodes);
              return (
                <div
                  key={sib.id}
                  onClick={() => onSelectSectionDetail(sib.id)}
                  className={`rounded-lg border px-2.5 py-2 text-[11px] flex items-center justify-between gap-2 cursor-pointer transition ${
                    sib.id === section.id
                      ? 'border-blue-400 bg-blue-50/60'
                      : 'border-slate-200 bg-white hover:border-slate-300'
                  }`}
                >
                  <div className="min-w-0">
                    <div className="font-medium text-slate-800 truncate">
                      [{sib.sectionNo}] {sib.sportName ? `${sib.sportName} · ` : ''}
                      {sib.teachers.join('、') || '未定教师'}
                    </div>
                    <div className="text-[10px] text-slate-500 truncate">{sib.rawTimePlace}</div>
                  </div>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onToggleSection(sib.id);
                    }}
                    className={`shrink-0 px-2 py-1 rounded text-[10px] font-medium cursor-pointer ${
                      sibPicked
                        ? 'bg-emerald-600 text-white'
                        : sibConflicts.length > 0
                          ? 'bg-red-50 text-red-600 border border-red-200'
                          : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                    }`}
                  >
                    {sibPicked ? (
                      <span className="inline-flex items-center gap-0.5">
                        <Check className="w-3 h-3" /> 已选
                      </span>
                    ) : (
                      '切换'
                    )}
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
