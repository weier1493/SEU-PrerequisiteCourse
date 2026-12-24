import { useEffect, useMemo, useRef, useState } from 'react';
import {
  buildOccupiedMap,
  computeAvailableSlots,
  computePlanStats,
  detectAutoExclusiveGroups,
  validateCourseSnapshot,
  type ExclusiveGroup,
  type Stage2FilterQuery,
  type TeachingSection,
} from '@core/index';
import { bridgeClient, type BridgeClientState } from '@web/bridge/client';
import {
  buildInitialStateFromSnapshot,
  buildSnapshotFromState,
  clearPersistedState,
  createEmptyPlannerState,
  loadPersistedState,
  mergeRefreshedSections,
  pickDefaultCompulsoryIds,
  reconcileChecklistOrder,
  savePersistedState,
  sameTerm,
  hasRound,
  toggleSectionInIds,
  type PlannerPersistedState,
  type SavedPlan,
} from '@web/store/planner-store';
import { BridgeGuideModal } from '@web/components/BridgeGuideModal';
import { ChecklistModal } from '@web/components/ChecklistModal';
import { DetailPanel } from '@web/components/DetailPanel';
import { SkeletonPanel } from '@web/components/SkeletonPanel';
import { Stage2Panel, type StudentGenderFilter } from '@web/components/Stage2Panel';
import { TimetableGrid } from '@web/components/TimetableGrid';
import {
  AlertTriangle,
  BookOpen,
  Calendar,
  ChevronLeft,
  ChevronRight,
  ClipboardList,
  Copy,
  Download,
  DownloadCloud,
  FileUp,
  Layers,
  Plus,
  Printer,
  Radio,
  RotateCcw,
  Sparkles,
  Trash2,
} from 'lucide-react';

type SideTab = 'skeleton' | 'stage2' | 'detail';

export function App() {
  const [state, setState] = useState<PlannerPersistedState>(() => loadPersistedState());
  const [bridgeState, setBridgeState] = useState<BridgeClientState>(() =>
    bridgeClient.getState(),
  );

  const [sideTab, setSideTab] = useState<SideTab>('skeleton');
  const [weekFilter, setWeekFilter] = useState<number>(0);
  const [showSaturday, setShowSaturday] = useState<boolean>(true);
  const [showSunday, setShowSunday] = useState<boolean>(false);
  const [showAvailableSlots, setShowAvailableSlots] = useState<boolean>(true);
  const [activeSlotFilter, setActiveSlotFilter] = useState<string>('all');
  const [highlightedSectionId, setHighlightedSectionId] = useState<string | null>(null);

  const [isPullingStage1, setIsPullingStage1] = useState(false);
  const [isPullingStage2, setIsPullingStage2] = useState(false);
  const [storageError, setStorageError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ type: 'ok' | 'err' | 'info'; text: string } | null>(null);

  // Lifted real-time Stage-2 preferences so both timetable green slots and candidate list stay synced
  const [avoidEarly8am, setAvoidEarly8am] = useState(false);
  const [avoidEvening, setAvoidEvening] = useState(false);
  const [studentGender, setStudentGender] = useState<StudentGenderFilter>('all');
  const [hideFull, setHideFull] = useState(false);

  const [checklistOpen, setChecklistOpen] = useState(false);
  const [bridgeGuideOpen, setBridgeGuideOpen] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    bridgeClient.mount();
    const unsub = bridgeClient.subscribe(setBridgeState);
    return () => {
      unsub();
      bridgeClient.unmount();
    };
  }, []);

  useEffect(() => {
    setStorageError(savePersistedState(state));
  }, [state]);

  const showNotice = (type: 'ok' | 'err' | 'info', text: string) => {
    setNotice({ type, text });
  };

  const activePlan: SavedPlan = useMemo(() => {
    return state.plans.find((p) => p.id === state.activePlanId) ?? state.plans[0];
  }, [state.plans, state.activePlanId]);

  const allSections = useMemo(() => Object.values(state.sectionsById), [state.sectionsById]);

  const allExclusiveGroups = useMemo<ExclusiveGroup[]>(() => {
    const auto = detectAutoExclusiveGroups(allSections);
    return [...auto, ...state.customExclusiveGroups];
  }, [allSections, state.customExclusiveGroups]);

  const selectedIdsSet = useMemo(() => new Set(activePlan.selectedIds), [activePlan.selectedIds]);

  const selectedSections = useMemo(() => {
    return activePlan.selectedIds
      .map((id) => state.sectionsById[id])
      .filter((s): s is TeachingSection => Boolean(s));
  }, [activePlan.selectedIds, state.sectionsById]);

  const occupiedMap = useMemo(() => buildOccupiedMap(selectedSections), [selectedSections]);

  const planStats = useMemo(
    () => computePlanStats(selectedSections, weekFilter),
    [selectedSections, weekFilter],
  );

  // Compute conflict-free open slots from cached Stage-2 candidates (including 'other' fallback) synced with local preferences
  const stage2Pool = useMemo(
    () =>
      allSections.filter(
        (s) =>
          s.nature === 'pe' ||
          s.nature === 'elective' ||
          s.nature === 'general' ||
          s.nature === 'other',
      ),
    [allSections],
  );

  const stage2PoolForSlots = useMemo(
    () =>
      stage2Pool.filter((sec) => {
        if (avoidEarly8am && sec.sessions.some((s) => s.startPeriod <= 2)) return false;
        if (avoidEvening && sec.sessions.some((s) => s.endPeriod >= 11)) return false;
        if (hideFull && sec.remaining <= 0 && sec.capacity > 0) return false;
        if (studentGender === 'female' && sec.genderLimit === 'male') return false;
        if (studentGender === 'male' && sec.genderLimit === 'female') return false;
        return true;
      }),
    [stage2Pool, avoidEarly8am, avoidEvening, hideFull, studentGender],
  );

  const availableSlots = useMemo(
    () => computeAvailableSlots(occupiedMap, stage2PoolForSlots),
    [occupiedMap, stage2PoolForSlots],
  );

  // Auto-reset activeSlotFilter back to 'all' if the filtered slot disappears (e.g. after plan switch or preference toggle)
  useEffect(() => {
    if (
      activeSlotFilter !== 'all' &&
      !availableSlots.some((slot) => slot.slotKey === activeSlotFilter)
    ) {
      setActiveSlotFilter('all');
    }
  }, [activeSlotFilter, availableSlots]);

  const detailSection = highlightedSectionId ? state.sectionsById[highlightedSectionId] ?? null : null;

  const updateActivePlanIds = (updater: (prevIds: string[]) => string[]) => {
    setState((prev) => ({
      ...prev,
      plans: prev.plans.map((p) => {
        if (p.id !== activePlan.id) return p;
        const nextIds = updater(p.selectedIds);
        return {
          ...p,
          selectedIds: nextIds,
          checklistOrder: reconcileChecklistOrder(p.checklistOrder, p.selectedIds, nextIds),
          updatedAt: new Date().toISOString(),
        };
      }),
    }));
  };

  const handleChangeChecklistOrder = (nextOrder: string[] | undefined) => {
    setState((prev) => ({
      ...prev,
      plans: prev.plans.map((p) =>
        p.id === activePlan.id
          ? { ...p, checklistOrder: nextOrder, updatedAt: new Date().toISOString() }
          : p,
      ),
    }));
  };

  const handleToggleSection = (sectionId: string) => {
    updateActivePlanIds((prevIds) =>
      toggleSectionInIds(prevIds, sectionId, state.sectionsById, allExclusiveGroups),
    );
    setHighlightedSectionId(sectionId);
  };

  const handleSelectSectionDetail = (sectionId: string) => {
    setHighlightedSectionId(sectionId);
    setSideTab('detail');
  };

  const handleClickAvailableSlot = (slotKey: string) => {
    setActiveSlotFilter((prev) => (prev === slotKey ? 'all' : slotKey));
    setSideTab('stage2');
  };

  const ensureLivePortalReady = async (): Promise<boolean> => {
    if (bridgeState.portalOnline) return true;
    if (!bridgeState.userscriptInstalled) return false;
    try {
      const hb = await bridgeClient.ping();
      return Boolean(hb.portalOnline);
    } catch {
      return false;
    }
  };

  // Stage 1: pull/refresh compulsory + limited skeleton strictly from live portal (preserves plans & Stage-2 cache)
  const handlePullStage1 = async () => {
    if (isPullingStage1 || isPullingStage2) return;
    setIsPullingStage1(true);
    try {
      const isLive = await ensureLivePortalReady();
      if (!isLive) {
        showNotice(
          'err',
          '未检测到在线的东大选课页：请先登录 https://newxk.urp.seu.edu.cn/ 并点击一次当前轮次的课程栏目（系统推荐、微专业或重修），再回来点击拉取（也可点右上角「导入 JSON」载入已有快照）。',
        );
        return;
      }
      const snapshot = await bridgeClient.fetchStage1();
      if (snapshot.sections.length === 0) {
        showNotice(
          'err',
          '当前轮次未返回课程：请先在东大选课页点一下当前轮次的课程栏目（系统推荐、微专业或重修）让油猴学习接口模板，再重试。',
        );
        return;
      }
      const nextId = snapshot.meta.batchId;
      const changed = allSections.length > 0 && nextId && !hasRound(state.meta, nextId);
      if (changed && !sameTerm(state.meta, snapshot.meta)) {
        throw new Error('无法确认两个轮次属于同一学期。请核对学期并备份当前方案后再切换。');
      }
      const hadExisting = allSections.length > 0;
      setState((prev) =>
        mergeRefreshedSections(prev, snapshot.sections, {
          stage: 'stage1',
          meta: snapshot.meta,
          requestedTabs: ['enrolled', 'recommended'],
          completeTabs: snapshot.completeTabs,
          warnings: snapshot.warnings,
        }),
      );
      showNotice(
        snapshot.warnings?.length ? 'info' : 'ok',
        changed
          ? `已合并本轮 ${snapshot.sections.length} 个教学班，可与原课表一起排课。`
          : hadExisting
            ? `已无损刷新第 1 阶段课程（${snapshot.sections.length} 条），现有多方案、互斥组与第 2 阶段缓存均已保留。`
            : `已从选课页拉取第 1 阶段快照（${snapshot.sections.length} 条教学班）。`,
      );
      setActiveSlotFilter('all');
    } catch (err) {
      showNotice('err', (err as Error).message);
    } finally {
      setIsPullingStage1(false);
    }
  };

  // Stage 2: pull/refresh full target tabs strictly from live portal (cached locally for instant plan switching)
  const handlePullStage2 = async (query: Stage2FilterQuery) => {
    if (isPullingStage1 || isPullingStage2) return;
    setIsPullingStage2(true);
    try {
      const isLive = await ensureLivePortalReady();
      if (!isLive) {
        showNotice(
          'err',
          '未检测到在线的东大选课页：请确认选课页面仍处于登录状态，且已点开过目标栏目（如「体育项目」「通选课」），再重试。',
        );
        return;
      }
      if (
        allSections.length > 0 &&
        bridgeState.heartbeat?.batchId &&
        !hasRound(state.meta, bridgeState.heartbeat.batchId)
      ) {
        showNotice(
          'err',
          '轮次已切换，请先刷新第 1 阶段。同学期课程会合并到当前课表。',
        );
        return;
      }
      const result = await bridgeClient.fetchStage2(query);
      if (allSections.length && result.batchId && !hasRound(state.meta, result.batchId)) {
        throw new Error('轮次已切换，请先刷新第 1 阶段。');
      }

      setState((prev) =>
        mergeRefreshedSections(prev, result.sections, {
          stage: 'stage2',
          meta: result.batchId
            ? { ...prev.meta, stage: 'stage2', batchId: result.batchId }
            : undefined,
          requestedTabs: query.targetTabs,
          completeTabs: result.stats.completeTabs,
          warnings: result.stats.warnings,
          lastStage2Stats: result.stats,
        }),
      );

      setActiveSlotFilter('all');
      showNotice(
        result.stats.warnings.length > 0 ? 'info' : 'ok',
        `已缓存所选栏目共 ${result.stats.keptAfterFilter} 个教学班到本地（扫描 ${result.stats.scannedRaw} 条）；切换方案或筛选条件将即时生效。`,
      );
    } catch (err) {
      showNotice('err', (err as Error).message);
    } finally {
      setIsPullingStage2(false);
    }
  };

  const handleResetAll = () => {
    if (
      allSections.length > 0 &&
      !window.confirm('确认清空当前所有已拉取的课程与排课方案，恢复到空白初始状态？')
    ) {
      return;
    }
    clearPersistedState();
    setState(createEmptyPlannerState());
    setHighlightedSectionId(null);
    setActiveSlotFilter('all');
    setSideTab('skeleton');
    showNotice('info', '已清空本地缓存与方案，回到全新空白状态。');
  };

  // Multi-plan management
  const handleCreatePlan = (duplicateCurrent: boolean) => {
    const idx = state.plans.length + 1;
    const letter = String.fromCharCode(64 + ((idx - 1) % 26) + 1);
    const id = `plan-${Date.now()}`;
    const newPlan: SavedPlan = {
      id,
      name: duplicateCurrent ? `${activePlan.name} 副本` : `方案 ${letter}`,
      selectedIds: duplicateCurrent
        ? [...activePlan.selectedIds]
        : pickDefaultCompulsoryIds(allSections, allExclusiveGroups),
      checklistOrder:
        duplicateCurrent && activePlan.checklistOrder
          ? [...activePlan.checklistOrder]
          : undefined,
      updatedAt: new Date().toISOString(),
    };
    setState((prev) => ({
      ...prev,
      plans: [...prev.plans, newPlan],
      activePlanId: id,
    }));
  };

  const handleRenameActivePlan = () => {
    const nextName = window.prompt('输入新方案名称：', activePlan.name);
    if (!nextName || !nextName.trim()) return;
    setState((prev) => ({
      ...prev,
      plans: prev.plans.map((p) =>
        p.id === activePlan.id ? { ...p, name: nextName.trim() } : p,
      ),
    }));
  };

  const handleDeletePlan = (planId: string) => {
    if (state.plans.length <= 1) return;
    setState((prev) => {
      const remaining = prev.plans.filter((p) => p.id !== planId);
      return {
        ...prev,
        plans: remaining,
        activePlanId: prev.activePlanId === planId ? remaining[0].id : prev.activePlanId,
      };
    });
  };

  // JSON Snapshot Export / Import (includes saved multi-plan backups)
  const handleExportSnapshot = () => {
    const snapshot = buildSnapshotFromState(state);
    const blob = new Blob([JSON.stringify(snapshot, null, 2)], {
      type: 'application/json;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `xuanke-snapshot-${Date.now()}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    showNotice(
      'ok',
      `已导出标准快照 JSON（共 ${snapshot.sections.length} 条教学班、${state.plans.length} 套方案）。`,
    );
  };

  const handleImportJsonFile = async (file: File) => {
    try {
      const text = await file.text();
      const raw = JSON.parse(text) as unknown;
      const validated = validateCourseSnapshot(raw);
      if (!validated.ok) {
        showNotice('err', `JSON 导入失败：${validated.error}`);
        return;
      }
      if (
        allSections.length > 0 &&
        !window.confirm('导入 JSON 快照将替换当前工作台的课程与排课方案，确认继续？')
      ) {
        return;
      }
      const restored = buildInitialStateFromSnapshot(validated.snapshot);
      setState(restored);
      setHighlightedSectionId(null);
      setActiveSlotFilter('all');
      const planHint = validated.snapshot.plans?.length
        ? `，已恢复 ${restored.plans.length} 套备份方案`
        : '';
      showNotice(
        'ok',
        `已成功导入快照「${validated.snapshot.meta.batchName}」（${validated.snapshot.sections.length} 条教学班${planHint}）。`,
      );
    } catch (err) {
      showNotice('err', `无法解析 JSON 文件：${(err as Error).message}`);
    }
  };

  const handleExportProbe = async () => {
    const probe = await bridgeClient.exportProbe();
    const jsonText = JSON.stringify(probe, null, 2);
    try {
      await navigator.clipboard.writeText(jsonText);
    } catch {
      const blob = new Blob([jsonText], { type: 'application/json;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `seu-probe-anonymized-${Date.now()}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
  };

  const effectiveShowSat = showSaturday || planStats.hasSaturday;
  const effectiveShowSun = showSunday || planStats.hasSunday;

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 pb-10">
      {/* Hidden JSON file input */}
      <input
        ref={fileInputRef}
        type="file"
        accept="application/json,.json"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void handleImportJsonFile(f);
          e.target.value = '';
        }}
      />

      {/* Top Header */}
      <header className="bg-white border-b border-slate-200 sticky top-0 z-30 no-print">
        <div className="max-w-[1440px] mx-auto px-4 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-blue-600 text-white flex items-center justify-center shrink-0 shadow-xs">
              <Calendar className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h1 className="text-sm sm:text-base font-bold tracking-tight text-slate-900 truncate">
                  SEU 选课辅助排课器
                </h1>
                <span className="text-[11px] font-medium px-2 py-0.5 rounded-full bg-slate-100 text-slate-600">
                  {state.meta.roundIds && state.meta.roundIds.length > 1
                    ? `${state.meta.semester} · ${state.meta.roundIds.length} 轮合排`
                    : state.meta.batchName}
                </span>
              </div>
              <div className="text-[11px] text-slate-500 flex items-center gap-2 flex-wrap">
                {state.meta.program && <span>{state.meta.program}</span>}
                {state.meta.campus && <span>· {state.meta.campus}</span>}
                {state.meta.selectionWindow && (
                  <span className="font-mono">· 窗口 {state.meta.selectionWindow}</span>
                )}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Bridge status pill */}
            <button
              type="button"
              onClick={() => setBridgeGuideOpen(true)}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium border transition cursor-pointer ${
                bridgeState.portalOnline
                  ? 'bg-emerald-50 text-emerald-800 border-emerald-200 hover:bg-emerald-100'
                  : bridgeState.userscriptInstalled
                    ? 'bg-amber-50 text-amber-800 border-amber-200 hover:bg-amber-100'
                    : 'bg-slate-100 text-slate-700 border-slate-200 hover:bg-slate-200'
              }`}
            >
              <span
                className={`w-2 h-2 rounded-full ${
                  bridgeState.portalOnline
                    ? 'bg-emerald-500'
                    : bridgeState.userscriptInstalled
                      ? 'bg-amber-500'
                      : 'bg-slate-400'
                }`}
              />
              {bridgeState.portalOnline
                ? `油猴已联动 (${bridgeState.heartbeat?.capturedCount ?? 0}条)`
                : bridgeState.userscriptInstalled
                  ? '油猴就绪 · 等待选课页'
                  : '未检测到油猴 · 查看配置'}
            </button>

            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              <FileUp className="w-3.5 h-3.5" />
              导入 JSON
            </button>

            <button
              type="button"
              onClick={handleExportSnapshot}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              备份快照
            </button>

            <button
              type="button"
              onClick={() => setChecklistOpen(true)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-blue-600 text-white hover:bg-blue-700 cursor-pointer"
            >
              <ClipboardList className="w-3.5 h-3.5" />
              选课清单 / CSV
            </button>

            <button
              type="button"
              onClick={handleResetAll}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium border border-slate-200 bg-white text-slate-600 hover:text-rose-600 hover:border-rose-200 hover:bg-rose-50/50 cursor-pointer"
              title="清空本地课程缓存与方案，从头开始"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              清空重置
            </button>

            <button
              type="button"
              onClick={() => window.print()}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 cursor-pointer"
              title="打印或另存为 PDF"
            >
              <Printer className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </header>

      <main className="max-w-[1440px] mx-auto px-4 pt-4 space-y-4">
        {/* Storage Protection / Quota Alert */}
        {storageError && (
          <div className="rounded-xl px-4 py-2.5 text-xs flex items-center justify-between gap-3 border bg-red-50 border-red-200 text-red-900 no-print">
            <span className="flex items-center gap-1.5">
              <AlertTriangle className="w-4 h-4 text-red-600 shrink-0" />
              {storageError}
            </span>
          </div>
        )}

        {/* Refresh Diff / Partial Warning Notes */}
        {state.refreshNotes && state.refreshNotes.length > 0 && (
          <div className="rounded-xl px-4 py-2.5 text-xs border bg-amber-50 border-amber-200 text-amber-950 space-y-1 no-print">
            <div className="flex items-center justify-between gap-2 font-semibold">
              <span className="inline-flex items-center gap-1.5">
                <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                刷新变更与提醒（{state.refreshNotes.length}）
              </span>
              <button
                type="button"
                onClick={() => setState((prev) => ({ ...prev, refreshNotes: [] }))}
                className="text-[11px] font-medium text-amber-800 hover:text-amber-950 cursor-pointer"
              >
                我知道了
              </button>
            </div>
            <div className="max-h-28 overflow-y-auto space-y-0.5 text-[11px] text-amber-900">
              {state.refreshNotes.map((item, idx) => (
                <div key={idx}>• {item}</div>
              ))}
            </div>
          </div>
        )}

        {/* Toast Notice */}
        {notice && (
          <div
            className={`rounded-xl px-4 py-2.5 text-xs flex items-center justify-between gap-3 border no-print ${
              notice.type === 'ok'
                ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                : notice.type === 'err'
                  ? 'bg-red-50 border-red-200 text-red-900'
                  : 'bg-blue-50 border-blue-200 text-blue-900'
            }`}
          >
            <span>{notice.text}</span>
            <button
              type="button"
              onClick={() => setNotice(null)}
              className="text-current opacity-60 hover:opacity-100 cursor-pointer shrink-0"
            >
              关闭
            </button>
          </div>
        )}

        {/* Multi-Plan Switcher + KPI Strip */}
        <section className="bg-white border border-slate-200/90 rounded-2xl p-3.5 sm:p-4 shadow-2xs print-flat space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 no-print">
            <div className="flex flex-wrap items-center gap-1.5">
              {state.plans.map((plan) => {
                const isActive = plan.id === activePlan.id;
                return (
                  <div
                    key={plan.id}
                    className={`inline-flex items-center rounded-lg border text-xs font-medium transition ${
                      isActive
                        ? 'bg-slate-900 text-white border-slate-900'
                        : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => setState((prev) => ({ ...prev, activePlanId: plan.id }))}
                      onDoubleClick={isActive ? handleRenameActivePlan : undefined}
                      className="px-3 py-1.5 cursor-pointer"
                      title={isActive ? '双击重命名方案' : '切换到此方案'}
                    >
                      {plan.name}
                    </button>
                    {state.plans.length > 1 && (
                      <button
                        type="button"
                        onClick={() => handleDeletePlan(plan.id)}
                        className={`pr-2 pl-0.5 py-1.5 opacity-60 hover:opacity-100 cursor-pointer ${
                          isActive ? 'text-white' : 'text-slate-500'
                        }`}
                        title="删除此方案"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    )}
                  </div>
                );
              })}

              <button
                type="button"
                onClick={() => handleCreatePlan(true)}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium border border-slate-200 bg-white text-slate-600 hover:bg-slate-50 cursor-pointer"
                title="复制当前方案进行对比"
              >
                <Copy className="w-3.5 h-3.5" />
                复制方案
              </button>

              <button
                type="button"
                onClick={() => handleCreatePlan(false)}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium border border-slate-200 bg-white text-slate-600 hover:bg-slate-50 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                新建方案
              </button>
            </div>

            <button
              type="button"
              onClick={handleRenameActivePlan}
              className="text-xs text-slate-500 hover:text-slate-800 cursor-pointer"
            >
              重命名当前方案
            </button>
          </div>

          {/* KPI stats */}
          <div className="grid grid-cols-2 lg:grid-cols-5 gap-2.5 pt-2 border-t border-slate-100">
            <div className="rounded-xl bg-slate-50 border border-slate-200/70 px-3 py-2">
              <div className="text-[11px] text-slate-500">已选门数 / 学分</div>
              <div className="mt-0.5 flex items-baseline gap-1.5">
                <span className="text-lg font-bold tabular-nums text-slate-900">
                  {planStats.courseCount} 门
                </span>
                <span className="text-xs font-semibold text-blue-700 tabular-nums">
                  {planStats.totalCredits} 分
                </span>
              </div>
            </div>

            <div className="rounded-xl bg-slate-50 border border-slate-200/70 px-3 py-2">
              <div className="text-[11px] text-slate-500">
                {weekFilter === 0 ? '第 1 周常态节数' : `第 ${weekFilter} 周节数`}
              </div>
              <div className="mt-0.5 flex items-baseline gap-1.5">
                <span className="text-lg font-bold tabular-nums text-slate-900">
                  {planStats.weeklyPeriods} 节
                </span>
                <span className="text-[11px] text-slate-500">
                  早八 {planStats.early8amCount} · 晚课 {planStats.eveningCount}
                </span>
              </div>
            </div>

            <div
              className={`rounded-xl border px-3 py-2 ${
                planStats.conflictPairs.length === 0
                  ? 'bg-emerald-50/70 border-emerald-200'
                  : 'bg-red-50 border-red-200'
              }`}
            >
              <div className="text-[11px] text-slate-500">时间冲突校验</div>
              <div className="mt-0.5 flex items-baseline gap-1.5">
                <span
                  className={`text-lg font-bold tabular-nums ${
                    planStats.conflictPairs.length === 0 ? 'text-emerald-700' : 'text-red-600'
                  }`}
                >
                  {planStats.conflictPairs.length === 0
                    ? '0 冲突'
                    : `${planStats.conflictPairs.length} 处冲突`}
                </span>
              </div>
            </div>

            <div className="rounded-xl bg-slate-50 border border-slate-200/70 px-3 py-2">
              <div className="text-[11px] text-slate-500">无冲突候选空槽</div>
              <div className="mt-0.5 flex items-baseline gap-1.5">
                <span className="text-lg font-bold tabular-nums text-emerald-700">
                  {availableSlots.length} 个时段
                </span>
                <span className="text-[11px] text-slate-500">
                  {stage2Pool.length > 0 ? `已缓存 ${stage2Pool.length} 班` : '待第2阶段拉取'}
                </span>
              </div>
            </div>

            <div className="rounded-xl bg-slate-50 border border-slate-200/70 px-3 py-2 col-span-2 lg:col-span-1">
              <div className="text-[11px] text-slate-500">轮次规则</div>
              <div className="mt-1 text-xs font-medium text-slate-700">
                跨校区：{state.meta.allowCrossCampus ? '允许' : '不可'} · 冲突：
                {state.meta.allowConflict ? '允许' : '不可'}
              </div>
            </div>
          </div>

          {/* Conflict Alert Banner */}
          {planStats.conflictPairs.length > 0 && (
            <div className="rounded-xl bg-red-50 border border-red-200 px-3.5 py-2.5 text-xs text-red-800 space-y-1">
              <div className="font-semibold flex items-center gap-1.5">
                <AlertTriangle className="w-4 h-4 text-red-600 shrink-0" />
                当前方案检测到时间冲突（请调整教学班或移出冲突课程）：
              </div>
              {planStats.conflictPairs.map((pair, idx) => (
                <div key={idx} className="text-[11px]">
                  • 《{pair.sectionA.courseName}》[{pair.sectionA.sectionNo}] 与 《
                  {pair.sectionB.courseName}》[{pair.sectionB.sectionNo}] 重叠
                </div>
              ))}
            </div>
          )}
        </section>

        {/* Main 12-Col Workspace */}
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-start">
          {/* Left: Timetable Card (8 cols) */}
          <section className="xl:col-span-8 bg-white border border-slate-200/90 rounded-2xl overflow-hidden shadow-2xs print-flat">
            {/* Week Switcher & Grid Controls */}
            <div className="px-4 py-3 border-b border-slate-200 space-y-2.5 no-print">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <h2 className="text-sm font-bold text-slate-900">
                    周课表视图（{activePlan.name}）
                  </h2>
                  <span className="text-[11px] text-slate-500">
                    第 1–{planStats.maxPeriod} 节 · 点击课程查看详情或换班
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-3 text-xs text-slate-600">
                  <label className="inline-flex items-center gap-1.5 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={showAvailableSlots}
                      onChange={(e) => setShowAvailableSlots(e.target.checked)}
                      className="accent-emerald-600"
                    />
                    高亮可选空槽
                  </label>
                  <label className="inline-flex items-center gap-1.5 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={effectiveShowSat}
                      onChange={(e) => setShowSaturday(e.target.checked)}
                      className="accent-blue-600"
                    />
                    周六
                  </label>
                  <label className="inline-flex items-center gap-1.5 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={effectiveShowSun}
                      onChange={(e) => setShowSunday(e.target.checked)}
                      className="accent-blue-600"
                    />
                    周日
                  </label>
                </div>
              </div>

              {/* Week pills */}
              <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
                <button
                  type="button"
                  onClick={() => setWeekFilter((w) => (w <= 0 ? 16 : w - 1))}
                  className="p-1 rounded-md border border-slate-200 bg-slate-50 hover:bg-slate-100 shrink-0 cursor-pointer"
                  title="上一周"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => setWeekFilter(0)}
                  className={`px-2.5 py-1 rounded-md text-xs font-medium shrink-0 transition cursor-pointer ${
                    weekFilter === 0
                      ? 'bg-blue-600 text-white'
                      : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                  }`}
                >
                  全部周
                </button>
                {Array.from({ length: 16 }, (_, i) => i + 1).map((w) => (
                  <button
                    key={w}
                    type="button"
                    onClick={() => setWeekFilter(w)}
                    className={`w-7 py-1 rounded-md text-xs font-medium shrink-0 tabular-nums transition cursor-pointer ${
                      weekFilter === w
                        ? 'bg-blue-600 text-white'
                        : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                    }`}
                  >
                    {w}
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => setWeekFilter((w) => (w >= 16 ? 0 : w + 1))}
                  className="p-1 rounded-md border border-slate-200 bg-slate-50 hover:bg-slate-100 shrink-0 cursor-pointer"
                  title="下一周"
                >
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            {allSections.length === 0 ? (
              <div className="p-8 sm:p-12 text-center space-y-5">
                <div className="w-12 h-12 rounded-2xl bg-blue-50 border border-blue-100 text-blue-600 flex items-center justify-center mx-auto">
                  <DownloadCloud className="w-6 h-6" />
                </div>
                <div className="space-y-1.5 max-w-md mx-auto">
                  <h3 className="text-base font-bold text-slate-900">开始你的两阶段选课排课</h3>
                  <p className="text-xs text-slate-500 leading-relaxed">
                    请在另一个标签页登录东南大学选课系统，点开「系统推荐课程」「微专业课程」或「重修课程」，再回到这里拉取。切换到同学期的其他轮次后，重复上述操作即可合排。
                  </p>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 max-w-2xl mx-auto text-left text-xs">
                  <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3">
                    <div className="font-semibold text-slate-800">1. 拉取当前轮次课程</div>
                    <div className="text-[11px] text-slate-500 mt-1">
                      读取必修、限选或专项课程，保留已排入课表的课程。
                    </div>
                  </div>
                  <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3">
                    <div className="font-semibold text-slate-800">2. 逐类按空槽拉取</div>
                    <div className="text-[11px] text-slate-500 mt-1">
                      建议每次先拉一类（如体育），选定上表后再拉下一类（任选/通选），自动避开已选时段。
                    </div>
                  </div>
                  <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3">
                    <div className="font-semibold text-slate-800">3. 导出选课清单</div>
                    <div className="text-[11px] text-slate-500 mt-1">
                      保存多套对比方案，一键复制课程号与班号或导出 CSV。
                    </div>
                  </div>
                </div>
                <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
                  <button
                    type="button"
                    disabled={isPullingStage1}
                    onClick={() => void handlePullStage1()}
                    className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl text-xs font-semibold bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-60 cursor-pointer shadow-xs"
                  >
                    <DownloadCloud className="w-4 h-4" />
                    {isPullingStage1
                      ? '正在从选课页拉取…'
                      : '第 1 阶段：从已登录选课页拉取当前轮次课程'}
                  </button>
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl text-xs font-medium border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 cursor-pointer"
                  >
                    <FileUp className="w-4 h-4" />
                    导入已有 JSON 快照
                  </button>
                </div>
              </div>
            ) : (
              <TimetableGrid
                selectedSections={selectedSections}
                weekFilter={weekFilter}
                maxPeriod={planStats.maxPeriod}
                showSaturday={effectiveShowSat}
                showSunday={effectiveShowSun}
                availableSlots={availableSlots}
                showAvailableSlots={showAvailableSlots}
                activeSlotFilter={activeSlotFilter}
                highlightedSectionId={highlightedSectionId}
                conflictPairs={planStats.conflictPairs}
                onSelectSection={handleSelectSectionDetail}
                onClickAvailableSlot={handleClickAvailableSlot}
              />
            )}
          </section>

          {/* Right: 3-Tab Action & Filtering Workbench (4 cols) */}
          <aside className="xl:col-span-4 bg-white border border-slate-200/90 rounded-2xl overflow-hidden shadow-2xs no-print">
            <div className="grid grid-cols-3 border-b border-slate-200 bg-slate-50/70">
              <button
                type="button"
                onClick={() => setSideTab('skeleton')}
                className={`py-2.5 px-2 text-xs font-semibold inline-flex items-center justify-center gap-1 border-b-2 transition cursor-pointer ${
                  sideTab === 'skeleton'
                    ? 'border-blue-600 text-blue-700 bg-white'
                    : 'border-transparent text-slate-500 hover:text-slate-800'
                }`}
              >
                <Layers className="w-3.5 h-3.5" />
                1.必选骨架
              </button>
              <button
                type="button"
                onClick={() => setSideTab('stage2')}
                className={`py-2.5 px-2 text-xs font-semibold inline-flex items-center justify-center gap-1 border-b-2 transition cursor-pointer ${
                  sideTab === 'stage2'
                    ? 'border-emerald-600 text-emerald-700 bg-white'
                    : 'border-transparent text-slate-500 hover:text-slate-800'
                }`}
              >
                <Sparkles className="w-3.5 h-3.5" />
                2.按需拉取
              </button>
              <button
                type="button"
                onClick={() => setSideTab('detail')}
                className={`py-2.5 px-2 text-xs font-semibold inline-flex items-center justify-center gap-1 border-b-2 transition cursor-pointer ${
                  sideTab === 'detail'
                    ? 'border-slate-900 text-slate-900 bg-white'
                    : 'border-transparent text-slate-500 hover:text-slate-800'
                }`}
              >
                <BookOpen className="w-3.5 h-3.5" />
                详情
              </button>
            </div>

            <div className="p-3.5 max-h-[780px] overflow-y-auto">
              {sideTab === 'skeleton' && (
                <SkeletonPanel
                  allSections={allSections}
                  selectedIds={selectedIdsSet}
                  selectedSections={selectedSections}
                  allExclusiveGroups={allExclusiveGroups}
                  portalOnline={bridgeState.portalOnline}
                  isPullingStage1={isPullingStage1 || isPullingStage2}
                  onPullStage1={() => void handlePullStage1()}
                  onToggleSection={handleToggleSection}
                  onSelectSectionDetail={handleSelectSectionDetail}
                  onAddExclusiveGroup={(g) =>
                    setState((prev) => ({
                      ...prev,
                      customExclusiveGroups: [...prev.customExclusiveGroups, g],
                    }))
                  }
                  onDeleteCustomGroup={(id) =>
                    setState((prev) => ({
                      ...prev,
                      customExclusiveGroups: prev.customExclusiveGroups.filter((g) => g.id !== id),
                    }))
                  }
                />
              )}

              <div className={sideTab === 'stage2' ? '' : 'hidden'}>
                <Stage2Panel
                  allSections={allSections}
                  selectedIds={selectedIdsSet}
                  selectedSections={selectedSections}
                  allExclusiveGroups={allExclusiveGroups}
                  availableSlots={availableSlots}
                  activeSlotFilter={activeSlotFilter}
                  onChangeSlotFilter={setActiveSlotFilter}
                  avoidEarly8am={avoidEarly8am}
                  onChangeAvoidEarly8am={setAvoidEarly8am}
                  avoidEvening={avoidEvening}
                  onChangeAvoidEvening={setAvoidEvening}
                  studentGender={studentGender}
                  onChangeStudentGender={setStudentGender}
                  hideFull={hideFull}
                  onChangeHideFull={setHideFull}
                  portalOnline={bridgeState.portalOnline}
                  isPullingStage2={isPullingStage2 || isPullingStage1}
                  lastStage2Stats={state.lastStage2Stats}
                  onPullStage2={(q) => void handlePullStage2(q)}
                  onToggleSection={handleToggleSection}
                  onSelectSectionDetail={handleSelectSectionDetail}
                />
              </div>

              {sideTab === 'detail' && (
                <DetailPanel
                  section={detailSection}
                  allSections={allSections}
                  selectedIds={selectedIdsSet}
                  selectedSections={selectedSections}
                  allExclusiveGroups={allExclusiveGroups}
                  onToggleSection={handleToggleSection}
                  onSelectSectionDetail={handleSelectSectionDetail}
                />
              )}
            </div>
          </aside>
        </div>

        {/* Footer note */}
        <footer className="text-[11px] text-slate-400 flex flex-wrap items-center justify-between gap-2 px-1 no-print">
          <span>
            纯本地运行 · 只读采集绝不触发选课/退选 · 支持 GitHub Release 离线单文件 HTML 与 GitHub Pages 在线运行
          </span>
          <button
            type="button"
            onClick={() => setBridgeGuideOpen(true)}
            className="inline-flex items-center gap-1 text-slate-500 hover:text-blue-600 cursor-pointer"
          >
            <Radio className="w-3 h-3" />
            桥接诊断与脱敏样本导出
          </button>
        </footer>
      </main>

      {/* Modals */}
      <ChecklistModal
        open={checklistOpen}
        planName={activePlan.name}
        meta={state.meta}
        sections={selectedSections}
        checklistOrder={activePlan.checklistOrder}
        onChangeOrder={handleChangeChecklistOrder}
        onClose={() => setChecklistOpen(false)}
      />

      <BridgeGuideModal
        open={bridgeGuideOpen}
        bridgeState={bridgeState}
        onRefreshHandshake={() => bridgeClient.sendHandshake()}
        onPingPortal={async () => {
          const t0 = performance.now();
          const hb = await bridgeClient.ping();
          const ms = Math.round(performance.now() - t0);
          return `双向连通成功！往返耗时 ${ms}ms · 选课页油猴 v${hb.version} · 已学习栏目：${hb.learnedTabs.join(', ') || '无'} · 已捕获 ${hb.capturedCount} 条。`;
        }}
        onExportProbe={handleExportProbe}
        onClose={() => setBridgeGuideOpen(false)}
      />
    </div>
  );
}
