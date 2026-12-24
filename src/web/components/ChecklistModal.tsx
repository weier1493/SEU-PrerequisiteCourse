import { useEffect, useRef, useState, type DragEvent } from 'react';
import {
  COURSE_NATURE_LABELS,
  generateCheatSheetText,
  generateSelectionCsv,
  orderSectionsForChecklist,
  reorderChecklistIds,
  sortSectionsForChecklist,
  type BatchMeta,
  type TeachingSection,
} from '@core/index';
import {
  Check,
  ChevronDown,
  ChevronUp,
  ClipboardCopy,
  Download,
  GripVertical,
  RotateCcw,
  X,
} from 'lucide-react';

interface ChecklistModalProps {
  open: boolean;
  planName: string;
  meta: BatchMeta;
  sections: TeachingSection[];
  checklistOrder?: string[];
  onChangeOrder: (nextOrder: string[] | undefined) => void;
  onClose: () => void;
}

export function ChecklistModal({
  open,
  planName,
  meta,
  sections,
  checklistOrder,
  onChangeOrder,
  onClose,
}: ChecklistModalProps) {
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [draggingIndex, setDraggingIndex] = useState<number | null>(null);
  const [dropSlotIndex, setDropSlotIndex] = useState<number | null>(null);
  const draggingIndexRef = useRef<number | null>(null);

  const resetDragState = () => {
    draggingIndexRef.current = null;
    setDraggingIndex(null);
    setDropSlotIndex(null);
  };

  useEffect(() => {
    if (!open) {
      resetDragState();
    }
  }, [open]);

  if (!open) return null;

  const defaultOrdered = sortSectionsForChecklist(sections);
  const ordered = orderSectionsForChecklist(sections, checklistOrder);
  const isCustomOrder =
    Boolean(checklistOrder && checklistOrder.length > 0) &&
    ordered.some((sec, i) => sec.id !== defaultOrdered[i]?.id);

  const totalCredits =
    Math.round(ordered.reduce((sum, s) => sum + s.credits, 0) * 100) / 100;

  const commitOrder = (nextIds: string[]) => {
    const matchesDefault =
      nextIds.length === defaultOrdered.length &&
      nextIds.every((id, i) => id === defaultOrdered[i]?.id);
    onChangeOrder(matchesDefault ? undefined : nextIds);
  };

  const handleMoveByDelta = (idx: number, delta: -1 | 1) => {
    const target = idx + delta;
    if (target < 0 || target >= ordered.length) return;
    const currentIds = ordered.map((s) => s.id);
    const insertSlot = delta < 0 ? target : target + 1;
    commitOrder(reorderChecklistIds(currentIds, idx, insertSlot));
  };

  const handleDragStart = (
    e: DragEvent<HTMLTableRowElement>,
    idx: number,
    sectionId: string,
  ) => {
    if (ordered.length <= 1) {
      e.preventDefault();
      return;
    }
    const targetNode = e.target as Node | null;
    const targetEl =
      targetNode && targetNode.nodeType === 1
        ? (targetNode as HTMLElement)
        : (targetNode?.parentElement ?? null);
    if (targetEl?.closest('button')) {
      e.preventDefault();
      return;
    }
    draggingIndexRef.current = idx;
    setDraggingIndex(idx);
    setDropSlotIndex(null);
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', sectionId);
  };

  const computeInsertSlot = (e: DragEvent<HTMLTableRowElement>, idx: number): number => {
    const rect = e.currentTarget.getBoundingClientRect();
    return e.clientY < rect.top + rect.height / 2 ? idx : idx + 1;
  };

  const handleDragOver = (e: DragEvent<HTMLTableRowElement>, idx: number) => {
    const fromIndex = draggingIndexRef.current;
    if (fromIndex === null) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    const slot = computeInsertSlot(e, idx);
    if (slot === fromIndex || slot === fromIndex + 1) {
      if (dropSlotIndex !== null) setDropSlotIndex(null);
      return;
    }
    if (dropSlotIndex !== slot) {
      setDropSlotIndex(slot);
    }
  };

  const handleDrop = (e: DragEvent<HTMLTableRowElement>, idx: number) => {
    e.preventDefault();
    const fromIndex = draggingIndexRef.current;
    if (fromIndex !== null) {
      const slot = computeInsertSlot(e, idx);
      const currentIds = ordered.map((s) => s.id);
      const nextIds = reorderChecklistIds(currentIds, fromIndex, slot);
      if (nextIds.some((id, i) => id !== currentIds[i])) {
        commitOrder(nextIds);
      }
    }
    resetDragState();
  };

  const copyText = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 1800);
    } catch {
      // Fallback textarea copy
      const ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 1800);
    }
  };

  const handleDownloadCsv = () => {
    const csv = generateSelectionCsv(ordered, planName, meta, { preserveOrder: true });
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${planName.replace(/[^\w\u4e00-\u9fa5-]+/g, '_')}_选课清单.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-[1px] flex items-center justify-center p-4 no-print">
      <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl w-full max-w-4xl max-h-[88vh] flex flex-col overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h2 className="text-base font-bold text-slate-900">
                选课操作备忘清单 · {planName}
              </h2>
              {isCustomOrder && (
                <span className="text-[11px] font-medium px-2 py-0.5 rounded-full bg-blue-50 text-blue-700 border border-blue-200">
                  已自定义顺序
                </span>
              )}
            </div>
            <p className="text-xs text-slate-500 mt-0.5">
              共 {ordered.length} 门课程 · 合计 {totalCredits} 学分 · 支持上下拖动条目（或点击 ↑/↓）调整抢课顺序，复制备忘与导出 CSV 将按当前顺序输出
            </p>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            {isCustomOrder && (
              <button
                type="button"
                onClick={() => onChangeOrder(undefined)}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium border border-slate-200 bg-white text-slate-600 hover:text-slate-900 hover:bg-slate-50 cursor-pointer"
                title="恢复按「必修 → 体育 → 限选 → 任选 → 通选」默认排序"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                恢复默认排序
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        <div className="p-5 overflow-y-auto flex-1">
          {ordered.length === 0 ? (
            <div className="text-center py-10 text-sm text-slate-500">当前方案尚未选择任何课程。</div>
          ) : (
            <div className="overflow-x-auto border border-slate-200 rounded-xl">
              <table className="w-full text-left text-xs border-collapse min-w-[740px]">
                <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                  <tr>
                    <th className="px-2.5 py-2.5 font-semibold w-[88px]">顺序</th>
                    <th className="px-3 py-2.5 font-semibold">性质</th>
                    <th className="px-3 py-2.5 font-semibold">课程号 / 班号</th>
                    <th className="px-3 py-2.5 font-semibold">课程名称</th>
                    <th className="px-3 py-2.5 font-semibold">教师</th>
                    <th className="px-3 py-2.5 font-semibold">学分</th>
                    <th className="px-3 py-2.5 font-semibold">时间与地点</th>
                    <th className="px-3 py-2.5 font-semibold text-right">快捷复制</th>
                  </tr>
                </thead>
                <tbody
                  className={`divide-y divide-slate-100 ${draggingIndex !== null ? 'select-none' : ''}`}
                  onDragLeave={(e) => {
                    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                      setDropSlotIndex(null);
                    }
                  }}
                >
                  {ordered.map((sec, idx) => {
                    const quickCode = `${sec.courseCode}`;
                    const isCopied = copiedKey === sec.id;
                    const isDragging = draggingIndex === idx;
                    const showTopIndicator = dropSlotIndex !== null && dropSlotIndex === idx;
                    const showBottomIndicator =
                      dropSlotIndex !== null &&
                      dropSlotIndex === ordered.length &&
                      idx === ordered.length - 1;
                    const canReorder = ordered.length > 1;

                    return (
                      <tr
                        key={sec.id}
                        draggable={canReorder}
                        onDragStart={(e) => handleDragStart(e, idx, sec.id)}
                        onDragOver={(e) => handleDragOver(e, idx)}
                        onDrop={(e) => handleDrop(e, idx)}
                        onDragEnd={resetDragState}
                        className={`group transition-colors ${
                          isDragging
                            ? 'opacity-45 bg-blue-50/50'
                            : 'hover:bg-slate-50/70'
                        } ${
                          showTopIndicator
                            ? '[&>td]:shadow-[inset_0_2px_0_0_#2563eb]'
                            : showBottomIndicator
                              ? '[&>td]:shadow-[inset_0_-2px_0_0_#2563eb]'
                              : ''
                        }`}
                      >
                        <td className="px-2.5 py-2.5 whitespace-nowrap">
                          <div className="flex items-center gap-1">
                            <span
                              className={`text-slate-300 ${
                                canReorder
                                  ? 'group-hover:text-slate-600 cursor-grab active:cursor-grabbing'
                                  : 'opacity-40'
                              }`}
                              title={canReorder ? '按住上下拖动调整顺序' : undefined}
                            >
                              <GripVertical className="w-3.5 h-3.5" />
                            </span>
                            <span className="w-4 text-center font-mono text-[11px] font-semibold text-slate-500 tabular-nums">
                              {idx + 1}
                            </span>
                            <div className="inline-flex items-center">
                              <button
                                type="button"
                                disabled={idx === 0}
                                onClick={() => handleMoveByDelta(idx, -1)}
                                className="p-0.5 rounded text-slate-400 hover:text-blue-600 hover:bg-blue-50 disabled:opacity-25 disabled:pointer-events-none cursor-pointer"
                                title="上移一位"
                                aria-label={`将 ${sec.courseName} 上移一位`}
                              >
                                <ChevronUp className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                disabled={idx === ordered.length - 1}
                                onClick={() => handleMoveByDelta(idx, 1)}
                                className="p-0.5 rounded text-slate-400 hover:text-blue-600 hover:bg-blue-50 disabled:opacity-25 disabled:pointer-events-none cursor-pointer"
                                title="下移一位"
                                aria-label={`将 ${sec.courseName} 下移一位`}
                              >
                                <ChevronDown className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </div>
                        </td>
                        <td className="px-3 py-2.5 whitespace-nowrap">
                          <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 font-medium text-[11px]">
                            {COURSE_NATURE_LABELS[sec.nature]}
                          </span>
                        </td>
                        <td className="px-3 py-2.5 font-mono whitespace-nowrap">
                          <span className="font-semibold text-slate-900">{sec.courseCode}</span>{' '}
                          <span className="text-blue-700 font-semibold">[{sec.sectionNo}]</span>
                        </td>
                        <td className="px-3 py-2.5 font-medium text-slate-900">
                          {sec.courseName}
                          {sec.sportName ? (
                            <span className="ml-1 text-emerald-700">({sec.sportName})</span>
                          ) : null}
                        </td>
                        <td className="px-3 py-2.5 whitespace-nowrap text-slate-700">
                          {sec.teachers.join('、') || '未安排教师'}
                        </td>
                        <td className="px-3 py-2.5 tabular-nums">{sec.credits}</td>
                        <td className="px-3 py-2.5 text-slate-600 max-w-[260px]">
                          {sec.rawTimePlace}
                        </td>
                        <td className="px-3 py-2.5 text-right whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() => copyText(sec.id, quickCode)}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-slate-200 bg-white hover:bg-slate-100 text-[11px] font-medium text-slate-700 cursor-pointer"
                          >
                            {isCopied ? (
                              <>
                                <Check className="w-3 h-3 text-emerald-600" />
                                已复制
                              </>
                            ) : (
                              <>
                                <ClipboardCopy className="w-3 h-3" />
                                复制课号
                              </>
                            )}
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="px-5 py-3.5 border-t border-slate-200 bg-slate-50 flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs text-slate-500">
            CSV 已使用 UTF-8 BOM 编码，Windows Excel 双击打开不乱码；导出顺序与上方清单一致。
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() =>
                copyText(
                  '__all__',
                  generateCheatSheetText(ordered, planName, meta, { preserveOrder: true }),
                )
              }
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold border border-slate-300 bg-white text-slate-800 hover:bg-slate-100 cursor-pointer"
            >
              {copiedKey === '__all__' ? (
                <>
                  <Check className="w-3.5 h-3.5 text-emerald-600" />
                  已复制全部备忘
                </>
              ) : (
                <>
                  <ClipboardCopy className="w-3.5 h-3.5" />
                  一键复制全部备忘
                </>
              )}
            </button>
            <button
              type="button"
              onClick={handleDownloadCsv}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold bg-blue-600 text-white hover:bg-blue-700 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              导出 UTF-8 CSV
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
