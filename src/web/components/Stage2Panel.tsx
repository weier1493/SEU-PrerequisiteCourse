import { useEffect, useMemo, useState } from 'react';
import {
  COURSE_NATURE_LABELS,
  WEEKDAY_SHORT_LABELS,
  findSectionConflicts,
  getExclusivePeerCodes,
  type AvailableSlotSummary,
  type CourseCategoryTab,
  type CourseNature,
  type ExclusiveGroup,
  type Stage2FetchStats,
  type Stage2FilterQuery,
  type TeachingSection,
} from '@core/index';
import {
  AlertTriangle,
  CheckCircle2,
  Filter,
  Loader2,
  Sparkles,
} from 'lucide-react';

export type StudentGenderFilter = 'all' | 'male' | 'female';

interface Stage2PanelProps {
  allSections: TeachingSection[];
  selectedIds: Set<string>;
  selectedSections: TeachingSection[];
  allExclusiveGroups: ExclusiveGroup[];
  availableSlots: AvailableSlotSummary[];
  activeSlotFilter: string;
  onChangeSlotFilter: (slotKey: string) => void;
  avoidEarly8am: boolean;
  onChangeAvoidEarly8am: (v: boolean) => void;
  avoidEvening: boolean;
  onChangeAvoidEvening: (v: boolean) => void;
  studentGender: StudentGenderFilter;
  onChangeStudentGender: (v: StudentGenderFilter) => void;
  hideFull: boolean;
  onChangeHideFull: (v: boolean) => void;
  portalOnline: boolean;
  isPullingStage2: boolean;
  lastStage2Stats: Stage2FetchStats | null;
  onPullStage2: (query: Stage2FilterQuery) => void;
  onToggleSection: (sectionId: string) => void;
  onSelectSectionDetail: (sectionId: string) => void;
}

const TARGET_TAB_OPTIONS: Array<{ tab: CourseCategoryTab; label: string; hint: string }> = [
  { tab: 'pe', label: '体育项目', hint: 'TYKC' },
  { tab: 'special', label: '微专业 / 重修', hint: '已打开的专项栏目' },
  { tab: 'recommended', label: '系统推荐任选', hint: 'TJKC' },
  { tab: 'general', label: '通选课', hint: 'XGXK' },
  { tab: 'inPlan', label: '方案内', hint: 'FANKC' },
  { tab: 'outPlan', label: '方案外', hint: 'FAWKC' },
];

export function Stage2Panel({
  allSections,
  selectedIds,
  selectedSections,
  allExclusiveGroups,
  availableSlots,
  activeSlotFilter,
  onChangeSlotFilter,
  avoidEarly8am,
  onChangeAvoidEarly8am,
  avoidEvening,
  onChangeAvoidEvening,
  studentGender,
  onChangeStudentGender,
  hideFull,
  onChangeHideFull,
  portalOnline,
  isPullingStage2,
  lastStage2Stats,
  onPullStage2,
  onToggleSection,
  onSelectSectionDetail,
}: Stage2PanelProps) {
  // Stage-2 fetch query builder state (default to single category for clean progressive picking)
  const [targetTabs, setTargetTabs] = useState<CourseCategoryTab[]>(['pe']);

  // Local instant browse filters for cached Stage-2 candidates
  const [natureFilter, setNatureFilter] = useState<'all' | CourseNature>('all');
  const [subCategoryFilter, setSubCategoryFilter] = useState('all');
  const [onlyConflictFreeLocal, setOnlyConflictFreeLocal] = useState(true);
  const [displayLimit, setDisplayLimit] = useState(80);

  useEffect(() => {
    setDisplayLimit(80);
  }, [
    natureFilter,
    subCategoryFilter,
    activeSlotFilter,
    onlyConflictFreeLocal,
    avoidEarly8am,
    avoidEvening,
    studentGender,
    hideFull,
  ]);

  const stage2Candidates = useMemo(() => {
    return allSections.filter(
      (s) =>
        s.nature === 'pe' ||
        s.nature === 'elective' ||
        s.nature === 'general' ||
        s.nature === 'other',
    );
  }, [allSections]);

  const hasOtherNature = useMemo(
    () => stage2Candidates.some((s) => s.nature === 'other'),
    [stage2Candidates],
  );

  const subCategories = useMemo(() => {
    const set = new Set<string>();
    for (const sec of stage2Candidates) {
      if (natureFilter !== 'all' && sec.nature !== natureFilter) continue;
      if (sec.sportName) set.add(sec.sportName);
      if (sec.generalCategory) set.add(sec.generalCategory);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'zh-CN'));
  }, [stage2Candidates, natureFilter]);

  // Proactively reset stale sub-category / nature filters when options disappear
  useEffect(() => {
    if (subCategoryFilter !== 'all' && !subCategories.includes(subCategoryFilter)) {
      setSubCategoryFilter('all');
    }
  }, [subCategoryFilter, subCategories]);

  useEffect(() => {
    if (natureFilter === 'other' && !hasOtherNature) {
      setNatureFilter('all');
    }
  }, [natureFilter, hasOtherNature]);

  const filteredCandidates = useMemo(() => {
    return stage2Candidates
      .map((sec) => {
        const peerCodes = getExclusivePeerCodes(sec.courseCode, allExclusiveGroups);
        const conflicts = findSectionConflicts(sec, selectedSections, peerCodes);
        return { sec, conflicts };
      })
      .filter(({ sec, conflicts }) => {
        if (natureFilter !== 'all' && sec.nature !== natureFilter) return false;
        if (onlyConflictFreeLocal && conflicts.length > 0 && !selectedIds.has(sec.id)) return false;
        if (avoidEarly8am && !selectedIds.has(sec.id) && sec.sessions.some((s) => s.startPeriod <= 2)) {
          return false;
        }
        if (avoidEvening && !selectedIds.has(sec.id) && sec.sessions.some((s) => s.endPeriod >= 11)) {
          return false;
        }
        if (hideFull && !selectedIds.has(sec.id) && sec.remaining <= 0 && sec.capacity > 0) {
          return false;
        }
        if (studentGender === 'female' && sec.genderLimit === 'male') return false;
        if (studentGender === 'male' && sec.genderLimit === 'female') return false;
        if (subCategoryFilter !== 'all') {
          if (sec.sportName !== subCategoryFilter && sec.generalCategory !== subCategoryFilter) {
            return false;
          }
        }
        if (activeSlotFilter !== 'all') {
          const matchesSlot = sec.sessions.some(
            (s) => `${s.day}-${s.startPeriod}-${s.endPeriod}` === activeSlotFilter,
          );
          if (!matchesSlot) return false;
        }
        return true;
      })
      .sort((a, b) => {
        const aSel = selectedIds.has(a.sec.id) ? 0 : 1;
        const bSel = selectedIds.has(b.sec.id) ? 0 : 1;
        if (aSel !== bSel) return aSel - bSel;
        if (a.conflicts.length !== b.conflicts.length) {
          return a.conflicts.length - b.conflicts.length;
        }
        return a.sec.id.localeCompare(b.sec.id, undefined, { numeric: true });
      });
  }, [
    stage2Candidates,
    allExclusiveGroups,
    selectedSections,
    selectedIds,
    natureFilter,
    onlyConflictFreeLocal,
    avoidEarly8am,
    avoidEvening,
    hideFull,
    studentGender,
    subCategoryFilter,
    activeSlotFilter,
  ]);

  const toggleTab = (tab: CourseCategoryTab) => {
    setTargetTabs((prev) =>
      prev.includes(tab) ? prev.filter((t) => t !== tab) : [...prev, tab],
    );
  };

  const handleTriggerPull = () => {
    if (targetTabs.length === 0) return;
    // Pull full tab sections (compatible even with older v1.0.6 userscript) and filter locally
    // in real time so switching plans or toggling preferences never loses candidates.
    const query: Stage2FilterQuery = {
      targetTabs,
      occupiedMap: {},
      excludeConflicts: false,
      avoidEarly8am: false,
      avoidEvening: false,
      hideMaleOnly: false,
      hideFemaleOnly: false,
      hideFull: false,
      maxPagesPerTab: 10,
    };
    onPullStage2(query);
  };

  return (
    <div className="space-y-4">
      {/* Stage-2 Targeted Fetch Card */}
      <div className="rounded-xl border border-emerald-200 bg-emerald-50/40 p-3 space-y-2.5">
        <div className="flex items-start justify-between gap-2">
          <div>
            <div className="text-xs font-semibold text-emerald-950 flex items-center gap-1.5">
              <Sparkles className="w-3.5 h-3.5 text-emerald-600" />
              第 2 阶段：按栏目拉取与本地实时筛选
            </div>
            <p className="text-[11px] text-emerald-900/75 mt-0.5">
              完整缓存目标栏目的全部教学班到本地；切换方案或调整下方筛选条件会即时重算，无需重复拉取。
            </p>
          </div>
        </div>

        {/* Progressive selection tip */}
        <div className="rounded-lg bg-white/85 border border-emerald-200/90 px-2.5 py-1.5 text-[11px] text-emerald-950 leading-relaxed">
          <span className="font-semibold text-emerald-700">使用建议：</span>
          每次只勾选<strong>一类</strong>课程拉取，先在下方选定该类课程上表后，再拉取下一类课程；切换「方案 A / B」时会自动按当前方案重算无冲突空槽。
        </div>

        {/* Target tabs */}
        <div className="flex flex-wrap gap-1.5">
          {TARGET_TAB_OPTIONS.map((opt) => {
            const active = targetTabs.includes(opt.tab);
            return (
              <button
                key={opt.tab}
                type="button"
                onClick={() => toggleTab(opt.tab)}
                className={`px-2 py-1 rounded-md text-[11px] font-medium border transition cursor-pointer ${
                  active
                    ? 'bg-emerald-600 text-white border-emerald-600'
                    : 'bg-white text-slate-700 border-slate-200 hover:border-emerald-300'
                }`}
              >
                {opt.label}
              </button>
            );
          })}
        </div>

        {/* Local real-time filter toggles */}
        <div className="grid grid-cols-2 gap-1.5 text-[11px] text-slate-700">
          <label className="inline-flex items-center gap-1.5 cursor-pointer">
            <input
              type="checkbox"
              checked={onlyConflictFreeLocal}
              onChange={(e) => setOnlyConflictFreeLocal(e.target.checked)}
              className="accent-emerald-600"
            />
            仅看无冲突课程
          </label>
          <label className="inline-flex items-center gap-1.5 cursor-pointer">
            <input
              type="checkbox"
              checked={avoidEarly8am}
              onChange={(e) => onChangeAvoidEarly8am(e.target.checked)}
              className="accent-emerald-600"
            />
            避开早八 (1–2节)
          </label>
          <label className="inline-flex items-center gap-1.5 cursor-pointer">
            <input
              type="checkbox"
              checked={avoidEvening}
              onChange={(e) => onChangeAvoidEvening(e.target.checked)}
              className="accent-emerald-600"
            />
            避开晚课 (11–13节)
          </label>
          <label className="inline-flex items-center gap-1.5 cursor-pointer">
            <input
              type="checkbox"
              checked={hideFull}
              onChange={(e) => onChangeHideFull(e.target.checked)}
              className="accent-emerald-600"
            />
            隐藏已满班（余量为 0）
          </label>
        </div>

        {/* Gender selector */}
        <div className="flex items-center justify-between gap-2 text-[11px] text-slate-700">
          <span className="font-medium shrink-0">性别筛选：</span>
          <div className="inline-flex flex-1 rounded-lg border border-slate-200 bg-white p-0.5 gap-0.5">
            {(
              [
                ['all', '不限'],
                ['male', '男（过滤限女）'],
                ['female', '女（过滤限男）'],
              ] as const
            ).map(([val, label]) => (
              <button
                key={val}
                type="button"
                onClick={() => onChangeStudentGender(val)}
                className={`flex-1 px-2 py-1 rounded-md text-[11px] font-medium transition cursor-pointer ${
                  studentGender === val
                    ? 'bg-emerald-600 text-white'
                    : 'text-slate-600 hover:bg-slate-100'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <button
          type="button"
          disabled={isPullingStage2 || targetTabs.length === 0}
          onClick={handleTriggerPull}
          className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold bg-emerald-600 text-white hover:bg-emerald-700 disabled:opacity-50 transition cursor-pointer"
        >
          {isPullingStage2 ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
          ) : (
            <Filter className="w-3.5 h-3.5" />
          )}
          {portalOnline ? '从选课页拉取 / 刷新所选栏目' : '连接选课页并拉取所选栏目'}
        </button>

        {selectedSections.length === 0 && (
          <div className="text-[10px] text-amber-800 bg-amber-50 border border-amber-200 rounded-md px-2 py-1">
            提示：你当前课表为空，建议先在「1. 必选骨架」拉取并确定必选课后再挑第 2 阶段课程。
          </div>
        )}

        {lastStage2Stats && (
          <div className="text-[11px] rounded-lg bg-white/90 border border-emerald-200/80 px-2.5 py-1.5 text-slate-700 space-y-0.5">
            <div>
              本次拉取扫描 <strong className="tabular-nums">{lastStage2Stats.scannedRaw}</strong> 条 →
              缓存{' '}
              <strong className="text-emerald-700 tabular-nums">
                {lastStage2Stats.keptAfterFilter}
              </strong>{' '}
              班 · 本地匹配{' '}
              <strong className="text-blue-700 tabular-nums">{filteredCandidates.length}</strong> /{' '}
              {stage2Candidates.length} 班
            </div>
            {lastStage2Stats.warnings.map((w, idx) => (
              <div key={idx} className="text-[10px] text-slate-500">
                {w}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Local Browse & Instant Pinning */}
      <div className="space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-semibold text-slate-800">
            已缓存候选课（显示 {filteredCandidates.length} / {stage2Candidates.length}）
          </span>
          <span className="text-[10px] text-slate-500">切方案即时重算</span>
        </div>

        {/* Nature filter tabs */}
        <div className="flex flex-wrap gap-1">
          {(
            [
              ['all', '全部'],
              ['pe', '体育'],
              ['elective', '任选'],
              ['general', '通选'],
              ...(hasOtherNature ? ([['other', '其他']] as const) : []),
            ] as ReadonlyArray<readonly ['all' | CourseNature, string]>
          ).map(([val, label]) => (
            <button
              key={val}
              type="button"
              onClick={() => {
                setNatureFilter(val);
                setSubCategoryFilter('all');
              }}
              className={`px-2 py-1 rounded-md text-[11px] font-medium transition cursor-pointer ${
                natureFilter === val
                  ? 'bg-slate-900 text-white'
                  : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {/* Slot filter chips synced with Timetable */}
        {availableSlots.length > 0 && (
          <div className="flex flex-wrap gap-1">
            <button
              type="button"
              onClick={() => onChangeSlotFilter('all')}
              className={`px-2 py-0.5 rounded text-[10px] font-medium border cursor-pointer ${
                activeSlotFilter === 'all'
                  ? 'bg-emerald-600 text-white border-emerald-600'
                  : 'bg-white text-slate-600 border-slate-200 hover:border-emerald-300'
              }`}
            >
              全部时段
            </button>
            {availableSlots.map((slot) => (
              <button
                key={slot.slotKey}
                type="button"
                onClick={() =>
                  onChangeSlotFilter(activeSlotFilter === slot.slotKey ? 'all' : slot.slotKey)
                }
                className={`px-2 py-0.5 rounded text-[10px] font-medium border cursor-pointer tabular-nums ${
                  activeSlotFilter === slot.slotKey
                    ? 'bg-emerald-600 text-white border-emerald-600'
                    : 'bg-emerald-50/60 text-emerald-800 border-emerald-200 hover:bg-emerald-100'
                }`}
              >
                {slot.label} ({slot.count})
              </button>
            ))}
          </div>
        )}

        {/* Sub-category structured dropdown */}
        {subCategories.length > 0 && (
          <div className="flex items-center gap-2">
            <span className="text-[11px] text-slate-500 shrink-0">专项 / 类别：</span>
            <select
              value={subCategoryFilter}
              onChange={(e) => setSubCategoryFilter(e.target.value)}
              className="flex-1 text-[11px] rounded-lg border border-slate-200 bg-white px-2.5 py-1.5"
            >
              <option value="all">全部专项 / 类别</option>
              {subCategories.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </div>
        )}

        {/* Candidate rows */}
        {stage2Candidates.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50/70 p-5 text-center text-xs text-slate-500 space-y-1">
            <div className="font-medium text-slate-700">尚未拉取第 2 阶段候选课</div>
            <div>点击上方绿色按钮「拉取 / 刷新所选栏目」，即可缓存体育/任选/通选课并在本地实时筛选。</div>
          </div>
        ) : filteredCandidates.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50/70 p-4 text-center text-xs text-slate-500">
            当前筛选条件下没有匹配的候选课程，可放宽时段、性别或早八/晚课条件重试。
          </div>
        ) : (
          <div className="space-y-1.5 max-h-[460px] overflow-y-auto pr-1">
            {filteredCandidates.slice(0, displayLimit).map(({ sec, conflicts }) => {
              const isSelected = selectedIds.has(sec.id);
              const hasConflict = conflicts.length > 0;
              const title = sec.sportName
                ? `${sec.sportName} · ${sec.courseName}`
                : sec.courseName;
              const timeSummary = sec.sessions
                .map(
                  (m) =>
                    `${m.weekLabel} ${WEEKDAY_SHORT_LABELS[m.day]}${m.startPeriod}-${m.endPeriod}节 ${m.room}`,
                )
                .join('；');

              return (
                <div
                  key={sec.id}
                  className={`rounded-lg border p-2.5 transition ${
                    isSelected
                      ? 'border-emerald-400 bg-emerald-50/60'
                      : hasConflict
                        ? 'border-red-200/80 bg-red-50/30 opacity-80'
                        : 'border-slate-200 bg-white hover:border-slate-300'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span
                          className={`text-[10px] font-medium px-1.5 py-0.2 rounded ${
                            sec.nature === 'pe'
                              ? 'bg-emerald-100 text-emerald-700'
                              : sec.nature === 'elective'
                                ? 'bg-amber-100 text-amber-800'
                                : sec.nature === 'general'
                                  ? 'bg-teal-100 text-teal-800'
                                  : 'bg-slate-200 text-slate-700'
                          }`}
                        >
                          {COURSE_NATURE_LABELS[sec.nature]}
                        </span>
                        {sec.generalCategory && (
                          <span className="text-[10px] px-1.5 py-0.2 rounded bg-slate-100 text-slate-600">
                            {sec.generalCategory}
                          </span>
                        )}
                        <button
                          type="button"
                          onClick={() => onSelectSectionDetail(sec.id)}
                          className="text-xs font-semibold text-slate-900 hover:text-blue-600 text-left cursor-pointer"
                        >
                          {title}
                        </button>
                      </div>
                      <div className="mt-0.5 text-[11px] text-slate-600 flex flex-wrap items-center gap-x-2 gap-y-0.5">
                        <span className="font-mono text-slate-500">
                          {sec.courseCode} [{sec.sectionNo}]
                        </span>
                        <span>{sec.teachers.join('、') || '未定教师'}</span>
                        <span>{sec.credits} 分</span>
                        <span className="tabular-nums text-slate-500">
                          余 {sec.remaining}/{sec.capacity}
                        </span>
                      </div>
                      <div className="mt-0.5 text-[10px] text-slate-500 leading-snug">
                        {timeSummary || sec.rawTimePlace}
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => onToggleSection(sec.id)}
                      className={`shrink-0 px-2.5 py-1 rounded-md text-[11px] font-medium transition cursor-pointer ${
                        isSelected
                          ? 'bg-emerald-600 text-white hover:bg-emerald-700'
                          : hasConflict
                            ? 'bg-red-100 text-red-700 hover:bg-red-200'
                            : 'bg-slate-900 text-white hover:bg-slate-700'
                      }`}
                    >
                      {isSelected ? '已上表' : hasConflict ? '强制加入' : '上表'}
                    </button>
                  </div>

                  {/* Badges / conflicts */}
                  {(sec.genderLimit !== 'none' ||
                    sec.remarks.length > 0 ||
                    hasConflict ||
                    isSelected) && (
                    <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[10px]">
                      {isSelected && (
                        <span className="inline-flex items-center gap-0.5 text-emerald-700 font-medium">
                          <CheckCircle2 className="w-3 h-3" /> 已在当前方案中
                        </span>
                      )}
                      {hasConflict && (
                        <span className="inline-flex items-center gap-0.5 text-red-600 font-medium">
                          <AlertTriangle className="w-3 h-3" /> 撞《
                          {conflicts[0].withSection.courseName}》
                        </span>
                      )}
                      {sec.genderLimit === 'male' && (
                        <span className="px-1.5 py-0.2 rounded bg-amber-100 text-amber-800">
                          仅限男生
                        </span>
                      )}
                      {sec.genderLimit === 'female' && (
                        <span className="px-1.5 py-0.2 rounded bg-pink-100 text-pink-800">
                          仅限女生
                        </span>
                      )}
                      {sec.remarks.map((r, i) => (
                        <span
                          key={i}
                          className="px-1.5 py-0.2 rounded bg-slate-100 text-slate-600"
                        >
                          {r}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
            {displayLimit < filteredCandidates.length && (
              <button
                type="button"
                onClick={() => setDisplayLimit((n) => n + 80)}
                className="w-full py-2 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 text-xs font-medium text-blue-700 cursor-pointer"
              >
                继续显示更多（剩余 {filteredCandidates.length - displayLimit} 班）
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
