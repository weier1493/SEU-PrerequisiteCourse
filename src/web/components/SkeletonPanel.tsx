import { useMemo, useState } from 'react';
import {
  COURSE_NATURE_LABELS,
  findSectionConflicts,
  getExclusivePeerCodes,
  type ExclusiveGroup,
  type TeachingSection,
} from '@core/index';
import {
  AlertCircle,
  Check,
  DownloadCloud,
  Layers,
  Plus,
  RefreshCw,
  Trash2,
} from 'lucide-react';

interface SkeletonPanelProps {
  allSections: TeachingSection[];
  selectedIds: Set<string>;
  selectedSections: TeachingSection[];
  allExclusiveGroups: ExclusiveGroup[];
  portalOnline: boolean;
  isPullingStage1: boolean;
  onPullStage1: () => void;
  onToggleSection: (sectionId: string) => void;
  onSelectSectionDetail: (sectionId: string) => void;
  onAddExclusiveGroup: (group: ExclusiveGroup) => void;
  onDeleteCustomGroup: (groupId: string) => void;
}

interface CourseBundle {
  courseCode: string;
  courseName: string;
  nature: TeachingSection['nature'];
  credits: number;
  department: string;
  sections: TeachingSection[];
}

export function SkeletonPanel({
  allSections,
  selectedIds,
  selectedSections,
  allExclusiveGroups,
  portalOnline,
  isPullingStage1,
  onPullStage1,
  onToggleSection,
  onSelectSectionDetail,
  onAddExclusiveGroup,
  onDeleteCustomGroup,
}: SkeletonPanelProps) {
  const [showGroupCreator, setShowGroupCreator] = useState(false);
  const [newGroupName, setNewGroupName] = useState('');
  const [newGroupCodes, setNewGroupCodes] = useState<string[]>([]);

  // Stage-1 skeleton focuses on compulsory + limited electives (and any pre-enrolled courses)
  const skeletonBundles = useMemo(() => {
    const map = new Map<string, CourseBundle>();
    for (const sec of allSections) {
      const special = (sec.sources ?? [sec.sourceTab]).includes('special');
      if (sec.nature !== 'compulsory' && sec.nature !== 'limited' && !sec.isPreEnrolled && !special) {
        continue;
      }
      let bundle = map.get(sec.courseCode);
      if (!bundle) {
        bundle = {
          courseCode: sec.courseCode,
          courseName: sec.courseName,
          nature: sec.nature,
          credits: sec.credits,
          department: sec.department,
          sections: [],
        };
        map.set(sec.courseCode, bundle);
      }
      bundle.sections.push(sec);
    }
    for (const b of map.values()) {
      b.sections.sort((a, bSec) => a.sectionNo.localeCompare(bSec.sectionNo, undefined, { numeric: true }));
    }
    return Array.from(map.values()).sort((a, b) => {
      if (a.nature !== b.nature) return a.nature === 'compulsory' ? -1 : 1;
      return a.courseCode.localeCompare(b.courseCode);
    });
  }, [allSections]);

  const bundleByCode = useMemo(() => {
    const m = new Map<string, CourseBundle>();
    for (const b of skeletonBundles) m.set(b.courseCode, b);
    return m;
  }, [skeletonBundles]);

  const compulsoryBundles = skeletonBundles.filter((b) => b.nature === 'compulsory');
  const limitedBundles = skeletonBundles.filter((b) => b.nature === 'limited');
  const preEnrolledOtherBundles = skeletonBundles.filter(
    (b) => b.nature !== 'compulsory' && b.nature !== 'limited',
  );

  const handleCreateGroup = () => {
    if (newGroupCodes.length < 2) return;
    const label = newGroupName.trim() || `自定义互斥组 (${newGroupCodes.length}门)`;
    onAddExclusiveGroup({
      id: `custom-${Date.now()}`,
      name: label,
      courseCodes: [...newGroupCodes].sort(),
      autoDetected: false,
      reason: '用户手动创建的跨课程号互斥组',
    });
    setNewGroupName('');
    setNewGroupCodes([]);
    setShowGroupCreator(false);
  };

  const renderBundleCard = (bundle: CourseBundle) => {
    const picked = bundle.sections.find((s) => selectedIds.has(s.id)) ?? null;
    const peerCodes = getExclusivePeerCodes(bundle.courseCode, allExclusiveGroups);
    const activeConflict = picked
      ? findSectionConflicts(picked, selectedSections, peerCodes)
      : [];

    return (
      <div
        key={bundle.courseCode}
        className={`rounded-lg border p-2.5 transition ${
          picked
            ? 'border-blue-200 bg-blue-50/40'
            : 'border-slate-200 bg-white hover:border-slate-300'
        }`}
      >
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 flex-wrap">
              <span
                className={`text-[10px] font-medium px-1.5 py-0.5 rounded ${
                  bundle.nature === 'compulsory'
                    ? 'bg-blue-100 text-blue-700'
                    : bundle.nature === 'limited'
                      ? 'bg-orange-100 text-orange-700'
                      : 'bg-emerald-100 text-emerald-700'
                }`}
              >
                {COURSE_NATURE_LABELS[bundle.nature]}
              </span>
              <button
                type="button"
                onClick={() => onSelectSectionDetail((picked ?? bundle.sections[0]).id)}
                className="text-xs font-semibold text-slate-900 hover:text-blue-600 text-left cursor-pointer truncate"
                title="点击查看详情"
              >
                {bundle.courseName}
              </button>
            </div>
            <div className="mt-0.5 text-[11px] text-slate-500 flex items-center gap-2 flex-wrap">
              <span className="font-mono">{bundle.courseCode}</span>
              <span>{bundle.credits} 学分</span>
              <span>{bundle.sections.length} 个班</span>
            </div>
          </div>

          <button
            type="button"
            onClick={() => onToggleSection((picked ?? bundle.sections[0]).id)}
            className={`shrink-0 px-2 py-1 rounded-md text-[11px] font-medium transition cursor-pointer ${
              picked
                ? 'bg-blue-600 text-white hover:bg-blue-700'
                : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
            }`}
          >
            {picked ? '已上表' : '加入'}
          </button>
        </div>

        {/* Section selector */}
        {bundle.sections.length > 1 ? (
          <div className="mt-2">
            <select
              value={picked?.id ?? ''}
              onChange={(e) => {
                const nextId = e.target.value;
                if (!nextId) {
                  if (picked) onToggleSection(picked.id);
                } else {
                  onToggleSection(nextId);
                }
              }}
              className="w-full text-[11px] rounded-md border border-slate-200 bg-white px-2 py-1.5 text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-500/30"
            >
              <option value="">（暂不选此课）</option>
              {bundle.sections.map((sec) => {
                const secConflicts = findSectionConflicts(sec, selectedSections, peerCodes);
                const conflictMark =
                  secConflicts.length > 0
                    ? ` [撞:${secConflicts[0].withSection.courseName}]`
                    : '';
                const tStr = sec.teachers.join('、') || '未定教师';
                const firstTime = sec.sessions[0]
                  ? `周${sec.sessions[0].day} ${sec.sessions[0].startPeriod}-${sec.sessions[0].endPeriod}节`
                  : sec.rawTimePlace;
                return (
                  <option key={sec.id} value={sec.id}>
                    [{sec.sectionNo}] {tStr} · {firstTime} ({sec.remaining}/{sec.capacity})
                    {conflictMark}
                  </option>
                );
              })}
            </select>
          </div>
        ) : (
          <div className="mt-1.5 text-[11px] text-slate-600 leading-snug">
            [{bundle.sections[0].sectionNo}] {bundle.sections[0].teachers.join('、') || '未定教师'} ·{' '}
            {bundle.sections[0].rawTimePlace}
          </div>
        )}

        {activeConflict.length > 0 && (
          <div className="mt-1.5 flex items-center gap-1 text-[11px] text-red-600 bg-red-50 border border-red-200 rounded px-2 py-1">
            <AlertCircle className="w-3.5 h-3.5 shrink-0" />
            <span>
              与《{activeConflict[0].withSection.courseName}》时间冲突
            </span>
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="space-y-4">
      {/* Stage 1 Fetch Banner */}
      <div className="rounded-xl bg-slate-50 border border-slate-200 p-3 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <div>
            <div className="text-xs font-semibold text-slate-900">
              第 1 阶段：定必选与限选骨架
            </div>
            <p className="text-[11px] text-slate-500 mt-0.5">
              先确定必选平行班（如操作系统中/全英、高阶外语时段），系统会自动算出空槽给第 2 阶段拉取使用。
            </p>
          </div>
        </div>
        <button
          type="button"
          disabled={isPullingStage1}
          onClick={onPullStage1}
          className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-60 transition cursor-pointer"
        >
          {isPullingStage1 ? (
            <RefreshCw className="w-3.5 h-3.5 animate-spin" />
          ) : (
            <DownloadCloud className="w-3.5 h-3.5" />
          )}
          {allSections.length > 0
            ? portalOnline
              ? '无损刷新第 1 阶段（保留现有方案）'
              : '连接选课页并刷新第 1 阶段'
            : portalOnline
              ? '从已登录选课页拉取第 1 阶段（含微专业、重修）'
              : '连接选课页并拉取第 1 阶段（含微专业、重修）'}
        </button>
      </div>

      {/* Exclusive Groups Section */}
      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-800">
            <Layers className="w-3.5 h-3.5 text-indigo-600" />
            跨课程号互斥组（{allExclusiveGroups.length}）
          </div>
          <button
            type="button"
            onClick={() => setShowGroupCreator((v) => !v)}
            className="inline-flex items-center gap-1 text-[11px] font-medium text-blue-600 hover:text-blue-700 cursor-pointer"
          >
            <Plus className="w-3 h-3" />
            自定义互斥组
          </button>
        </div>

        {showGroupCreator && (
          <div className="rounded-lg border border-indigo-200 bg-indigo-50/50 p-2.5 space-y-2">
            <input
              type="text"
              value={newGroupName}
              onChange={(e) => setNewGroupName(e.target.value)}
              placeholder="互斥组名称，例如：专业方向二选一"
              className="w-full text-xs rounded-md border border-slate-200 bg-white px-2.5 py-1.5"
            />
            <div className="max-h-32 overflow-y-auto space-y-1 pr-1">
              {skeletonBundles.map((b) => {
                const checked = newGroupCodes.includes(b.courseCode);
                return (
                  <label
                    key={b.courseCode}
                    className="flex items-center gap-1.5 text-[11px] text-slate-700 cursor-pointer"
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={(e) => {
                        if (e.target.checked) {
                          setNewGroupCodes((prev) => [...prev, b.courseCode]);
                        } else {
                          setNewGroupCodes((prev) => prev.filter((c) => c !== b.courseCode));
                        }
                      }}
                    />
                    <span className="font-mono text-slate-500">{b.courseCode}</span>
                    <span className="truncate">{b.courseName}</span>
                  </label>
                );
              })}
            </div>
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowGroupCreator(false)}
                className="px-2 py-1 text-[11px] text-slate-600 hover:text-slate-900 cursor-pointer"
              >
                取消
              </button>
              <button
                type="button"
                disabled={newGroupCodes.length < 2}
                onClick={handleCreateGroup}
                className="px-2.5 py-1 rounded-md text-[11px] font-medium bg-indigo-600 text-white disabled:opacity-40 cursor-pointer"
              >
                保存（需 ≥2 门）
              </button>
            </div>
          </div>
        )}

        {allExclusiveGroups.map((group) => {
          const groupBundles = group.courseCodes
            .map((c) => bundleByCode.get(c))
            .filter((b): b is CourseBundle => Boolean(b));
          if (groupBundles.length === 0) return null;

          const activeCode = groupBundles.find((b) =>
            b.sections.some((s) => selectedIds.has(s.id)),
          )?.courseCode;

          return (
            <div
              key={group.id}
              className="rounded-lg border border-indigo-200/80 bg-indigo-50/30 p-2.5 space-y-1.5"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="text-[11px] font-semibold text-indigo-950">
                  {group.name}
                  {group.autoDetected && (
                    <span className="ml-1.5 font-normal text-[10px] px-1.5 py-0.2 rounded bg-indigo-100 text-indigo-700">
                      自动识别
                    </span>
                  )}
                </div>
                {!group.autoDetected && (
                  <button
                    type="button"
                    onClick={() => onDeleteCustomGroup(group.id)}
                    className="text-slate-400 hover:text-red-600 cursor-pointer"
                    title="删除自定义互斥组"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
              <div className="flex flex-wrap gap-1">
                {groupBundles.map((b) => {
                  const isSelected = activeCode === b.courseCode;
                  const targetSec =
                    b.sections.find((s) => selectedIds.has(s.id)) ?? b.sections[0];
                  return (
                    <button
                      key={b.courseCode}
                      type="button"
                      onClick={() => onToggleSection(targetSec.id)}
                      className={`inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium border transition cursor-pointer ${
                        isSelected
                          ? 'bg-indigo-600 text-white border-indigo-600'
                          : 'bg-white text-slate-700 border-slate-200 hover:border-indigo-300'
                      }`}
                    >
                      {isSelected && <Check className="w-3 h-3" />}
                      {b.courseName}
                    </button>
                  );
                })}
              </div>
              {group.reason && (
                <div className="text-[10px] text-slate-500">{group.reason}</div>
              )}
            </div>
          );
        })}
      </div>

      {/* Empty state */}
      {skeletonBundles.length === 0 && (
        <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50/70 p-5 text-center text-xs text-slate-500 space-y-1.5">
          <div className="font-semibold text-slate-700">当前尚无课程数据</div>
          <div>
            请先登录东南大学选课页并点开一次当前轮次的课程列表，再点击上方蓝色按钮拉取当前轮次的课程。
          </div>
        </div>
      )}

      {/* Compulsory list */}
      {compulsoryBundles.length > 0 && (
        <div className="space-y-2">
          <div className="text-xs font-semibold text-slate-800">
            必修课（{compulsoryBundles.length} 门）
          </div>
          <div className="space-y-2">{compulsoryBundles.map(renderBundleCard)}</div>
        </div>
      )}

      {/* Limited elective list */}
      {limitedBundles.length > 0 && (
        <div className="space-y-2">
          <div className="text-xs font-semibold text-slate-800">
            限选课（{limitedBundles.length} 门）
          </div>
          <div className="space-y-2">{limitedBundles.map(renderBundleCard)}</div>
        </div>
      )}

      {/* Pre-enrolled non-compulsory/limited courses fallback */}
      {preEnrolledOtherBundles.length > 0 && (
        <div className="space-y-2">
          <div className="text-xs font-semibold text-slate-800">
            专项及其他已选课程（{preEnrolledOtherBundles.length} 门）
          </div>
          <div className="space-y-2">{preEnrolledOtherBundles.map(renderBundleCard)}</div>
        </div>
      )}
    </div>
  );
}
