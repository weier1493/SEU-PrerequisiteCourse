import type {
  AvailableSlotSummary,
  MeetingSession,
  PlanConflictPair,
  TeachingSection,
  Weekday,
} from '@core/index';
import {
  COURSE_NATURE_LABELS,
  WEEKDAY_LABELS,
  isSessionActiveInWeek,
} from '@core/index';
import { AlertTriangle, Sparkles } from 'lucide-react';

interface TimetableGridProps {
  selectedSections: TeachingSection[];
  weekFilter: number;
  maxPeriod: number;
  showSaturday: boolean;
  showSunday: boolean;
  availableSlots: AvailableSlotSummary[];
  showAvailableSlots: boolean;
  activeSlotFilter: string;
  highlightedSectionId: string | null;
  conflictPairs: PlanConflictPair[];
  onSelectSection: (sectionId: string) => void;
  onClickAvailableSlot: (slotKey: string) => void;
}

const COMPULSORY_PALETTE = [
  'border-l-blue-500 bg-blue-50/90 text-blue-950 hover:bg-blue-100/80',
  'border-l-indigo-500 bg-indigo-50/90 text-indigo-950 hover:bg-indigo-100/80',
  'border-l-violet-500 bg-violet-50/90 text-violet-950 hover:bg-violet-100/80',
  'border-l-cyan-600 bg-cyan-50/90 text-cyan-950 hover:bg-cyan-100/80',
  'border-l-rose-500 bg-rose-50/90 text-rose-950 hover:bg-rose-100/80',
  'border-l-fuchsia-500 bg-fuchsia-50/90 text-fuchsia-950 hover:bg-fuchsia-100/80',
  'border-l-sky-600 bg-sky-50/90 text-sky-950 hover:bg-sky-100/80',
];

function getCourseCardColor(sec: TeachingSection): string {
  if (sec.nature === 'pe') {
    return 'border-l-emerald-600 bg-emerald-50/95 text-emerald-950 hover:bg-emerald-100/80';
  }
  if (sec.nature === 'elective') {
    return 'border-l-amber-500 bg-amber-50/95 text-amber-950 hover:bg-amber-100/80';
  }
  if (sec.nature === 'general') {
    return 'border-l-teal-500 bg-teal-50/95 text-teal-950 hover:bg-teal-100/80';
  }
  if (sec.nature === 'limited') {
    return 'border-l-orange-500 bg-orange-50/95 text-orange-950 hover:bg-orange-100/80';
  }
  let hash = 0;
  for (let i = 0; i < sec.courseCode.length; i++) {
    hash = (hash * 31 + sec.courseCode.charCodeAt(i)) >>> 0;
  }
  return COMPULSORY_PALETTE[hash % COMPULSORY_PALETTE.length];
}

interface PlacedItem {
  section: TeachingSection;
  session: MeetingSession;
}

interface DayCluster {
  startPeriod: number;
  endPeriod: number;
  items: PlacedItem[];
}

function clusterDaySessions(items: PlacedItem[]): DayCluster[] {
  const sorted = [...items].sort((a, b) => {
    if (a.session.startPeriod !== b.session.startPeriod) {
      return a.session.startPeriod - b.session.startPeriod;
    }
    return a.session.endPeriod - b.session.endPeriod;
  });

  const clusters: DayCluster[] = [];
  for (const item of sorted) {
    const last = clusters[clusters.length - 1];
    if (last && item.session.startPeriod <= last.endPeriod) {
      last.items.push(item);
      if (item.session.endPeriod > last.endPeriod) {
        last.endPeriod = item.session.endPeriod;
      }
    } else {
      clusters.push({
        startPeriod: item.session.startPeriod,
        endPeriod: item.session.endPeriod,
        items: [item],
      });
    }
  }
  return clusters;
}

interface SlotCluster {
  day: Weekday;
  startPeriod: number;
  endPeriod: number;
  slots: AvailableSlotSummary[];
}

function clusterDayAvailableSlots(slots: AvailableSlotSummary[]): SlotCluster[] {
  const sorted = [...slots].sort((a, b) => {
    if (a.startPeriod !== b.startPeriod) return a.startPeriod - b.startPeriod;
    return a.endPeriod - b.endPeriod;
  });

  const clusters: SlotCluster[] = [];
  for (const slot of sorted) {
    const last = clusters[clusters.length - 1];
    if (last && slot.startPeriod <= last.endPeriod) {
      last.slots.push(slot);
      if (slot.endPeriod > last.endPeriod) {
        last.endPeriod = slot.endPeriod;
      }
    } else {
      clusters.push({
        day: slot.day,
        startPeriod: slot.startPeriod,
        endPeriod: slot.endPeriod,
        slots: [slot],
      });
    }
  }
  return clusters;
}

export function TimetableGrid({
  selectedSections,
  weekFilter,
  maxPeriod,
  showSaturday,
  showSunday,
  availableSlots,
  showAvailableSlots,
  activeSlotFilter,
  highlightedSectionId,
  conflictPairs,
  onSelectSection,
  onClickAvailableSlot,
}: TimetableGridProps) {
  const days: Weekday[] = [1, 2, 3, 4, 5];
  if (showSaturday) days.push(6);
  if (showSunday) days.push(7);

  const periods = Array.from({ length: maxPeriod }, (_, i) => i + 1);

  const conflictIds = new Set<string>();
  for (const pair of conflictPairs) {
    conflictIds.add(pair.sectionA.id);
    conflictIds.add(pair.sectionB.id);
  }

  // Gather sessions active in current week view per day, plus unscheduled/online courses
  const byDay = new Map<Weekday, PlacedItem[]>();
  for (const d of days) byDay.set(d, []);
  const unscheduledSections: TeachingSection[] = [];

  for (const section of selectedSections) {
    if (section.sessions.length === 0) {
      unscheduledSections.push(section);
      continue;
    }
    for (const session of section.sessions) {
      if (!byDay.has(session.day)) continue;
      if (!isSessionActiveInWeek(session, weekFilter)) continue;
      byDay.get(session.day)!.push({ section, session });
    }
  }

  // Track which day-period cells have rendered courses so dashed open-slot overlays never collide visually
  const visuallyOccupied = new Set<string>();
  for (const [day, list] of byDay.entries()) {
    for (const { session } of list) {
      for (let p = session.startPeriod; p <= session.endPeriod; p++) {
        visuallyOccupied.add(`${day}-${p}`);
      }
    }
  }

  const gridTemplateColumns = `48px repeat(${days.length}, minmax(0, 1fr))`;
  const gridTemplateRows = `auto repeat(${maxPeriod}, minmax(44px, auto))`;

  return (
    <div className="overflow-x-auto">
      <div
        className="min-w-[680px] grid relative"
        style={{ gridTemplateColumns, gridTemplateRows }}
      >
        {/* Top-left corner */}
        <div
          style={{ gridColumn: 1, gridRow: 1 }}
          className="bg-slate-100/90 border-b border-r border-slate-200 px-1 py-2 text-center text-[11px] font-medium text-slate-500"
        >
          节次
        </div>

        {/* Day headers */}
        {days.map((day, idx) => (
          <div
            key={day}
            style={{ gridColumn: idx + 2, gridRow: 1 }}
            className="bg-slate-100/90 border-b border-r border-slate-200 px-2 py-2 text-center text-xs font-semibold text-slate-700"
          >
            {WEEKDAY_LABELS[day]}
          </div>
        ))}

        {/* Period rail + empty grid lines */}
        {periods.map((p) => {
          const isSectionBreak = p === 5 || p === 10;
          const borderBottom = isSectionBreak
            ? 'border-b-2 border-b-slate-300/90'
            : 'border-b border-b-slate-200/80';
          const bandLabel = p === 1 ? '上' : p === 6 ? '下' : p === 11 ? '晚' : '';

          return (
            <div key={`row-${p}`} className="contents">
              <div
                style={{ gridColumn: 1, gridRow: p + 1 }}
                className={`bg-slate-50/80 border-r border-slate-200 ${borderBottom} flex flex-col items-center justify-center py-1 text-[11px] text-slate-500 tabular-nums select-none`}
              >
                <span className="font-semibold text-slate-700">{p}</span>
                {bandLabel && (
                  <span className="text-[9px] text-slate-400 leading-none mt-0.5">{bandLabel}</span>
                )}
              </div>
              {days.map((day, dIdx) => (
                <div
                  key={`cell-${day}-${p}`}
                  style={{ gridColumn: dIdx + 2, gridRow: p + 1 }}
                  className={`border-r border-slate-200/70 ${borderBottom} ${
                    p >= 11 ? 'bg-slate-50/40' : 'bg-white'
                  }`}
                />
              ))}
            </div>
          );
        })}

        {/* Clickable green dashed overlays for conflict-free candidate slots (clustered to prevent overlap) */}
        {showAvailableSlots &&
          days.flatMap((day, dIdx) => {
            const visibleForDay = availableSlots.filter((slot) => {
              if (slot.day !== day || slot.endPeriod > maxPeriod) return false;
              for (let p = slot.startPeriod; p <= slot.endPeriod; p++) {
                if (visuallyOccupied.has(`${slot.day}-${p}`)) return false;
              }
              return true;
            });

            return clusterDayAvailableSlots(visibleForDay).map((cluster, cIdx) => {
              const multi = cluster.slots.length > 1;
              return (
                <div
                  key={`slot-cluster-${day}-${cIdx}`}
                  style={{
                    gridColumn: dIdx + 2,
                    gridRow: `${cluster.startPeriod + 1} / ${cluster.endPeriod + 2}`,
                  }}
                  className="p-1 z-10 flex flex-col gap-1 no-print"
                >
                  {cluster.slots.map((slot) => {
                    const isActive = activeSlotFilter === slot.slotKey;
                    return (
                      <button
                        key={slot.slotKey}
                        type="button"
                        onClick={() => onClickAvailableSlot(slot.slotKey)}
                        className={`w-full flex-1 rounded-lg border border-dashed px-1.5 py-1 flex flex-col items-center justify-center text-center transition cursor-pointer ${
                          isActive
                            ? 'border-emerald-600 bg-emerald-100/85 text-emerald-950 ring-2 ring-emerald-400/60'
                            : 'border-emerald-400/90 bg-emerald-50/70 text-emerald-800 hover:bg-emerald-100/80'
                        }`}
                        title={`点击筛选 ${slot.label} 的 ${slot.count} 个无冲突候选班`}
                      >
                        <span className="inline-flex items-center gap-1 text-[11px] font-semibold leading-tight">
                          <Sparkles className="w-3 h-3 shrink-0" />
                          {multi
                            ? `${slot.startPeriod}-${slot.endPeriod}节 · ${slot.count}班`
                            : `可选 ${slot.count} 班`}
                        </span>
                        {!multi && (
                          <span className="text-[10px] text-emerald-700/80 leading-tight mt-0.5">
                            {slot.startPeriod}-{slot.endPeriod}节 · 点此筛选
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              );
            });
          })}

        {/* Course cards clustered per day */}
        {days.map((day, dIdx) => {
          const clusters = clusterDaySessions(byDay.get(day) ?? []);
          return clusters.map((cluster, cIdx) => {
            const multi = cluster.items.length > 1;
            return (
              <div
                key={`cluster-${day}-${cIdx}`}
                style={{
                  gridColumn: dIdx + 2,
                  gridRow: `${cluster.startPeriod + 1} / ${cluster.endPeriod + 2}`,
                }}
                className={`p-1 z-20 flex flex-col gap-1 ${multi ? 'justify-between' : ''}`}
              >
                {cluster.items.map(({ section, session }) => {
                  const isHighlighted = highlightedSectionId === section.id;
                  const hasConflict = conflictIds.has(section.id);
                  const title = section.sportName
                    ? `${section.courseName} · ${section.sportName}`
                    : section.courseName;
                  const teacherStr = section.teachers.join('、') || '未安排教师';

                  return (
                    <button
                      key={`${section.id}-${session.day}-${session.startPeriod}-${session.weekLabel}`}
                      type="button"
                      onClick={() => onSelectSection(section.id)}
                      className={`w-full flex-1 text-left rounded-lg border border-slate-200/70 border-l-4 px-2 py-1.5 transition cursor-pointer shadow-[0_1px_2px_rgba(15,23,42,0.04)] ${getCourseCardColor(
                        section,
                      )} ${isHighlighted ? 'ring-2 ring-blue-500 ring-offset-1' : ''} ${
                        hasConflict ? 'ring-2 ring-red-500 bg-red-50/90! border-l-red-600!' : ''
                      }`}
                    >
                      <div className="flex items-start justify-between gap-1">
                        <span className="text-[11px] font-semibold leading-snug line-clamp-2">
                          {title}
                        </span>
                        {hasConflict && (
                          <AlertTriangle className="w-3.5 h-3.5 text-red-600 shrink-0 mt-0.5" />
                        )}
                      </div>
                      <div className="mt-0.5 text-[10px] opacity-80 leading-tight truncate">
                        [{section.sectionNo}] {teacherStr}
                      </div>
                      <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[10px] opacity-75">
                        <span className="font-mono">
                          {session.weekLabel} · {session.startPeriod}-{session.endPeriod}节
                        </span>
                        {session.room && <span className="truncate">{session.room}</span>}
                      </div>
                      {multi && (
                        <div className="mt-0.5 inline-block text-[9px] px-1 py-0.2 rounded bg-white/70 border border-slate-300/60 text-slate-600">
                          {COURSE_NATURE_LABELS[section.nature]}
                        </div>
                      )}
                    </button>
                  );
                })}
              </div>
            );
          });
        })}
      </div>

      {/* Unscheduled / asynchronous online courses (sessions.length === 0) */}
      {unscheduledSections.length > 0 && (
        <div className="border-t border-slate-200 bg-slate-50/80 px-3.5 py-2.5 space-y-1.5">
          <div className="text-[11px] font-semibold text-slate-700">
            无固定上课时间 / 网课（{unscheduledSections.length} 门 · 已计入总学分与选课清单）
          </div>
          <div className="flex flex-wrap gap-1.5">
            {unscheduledSections.map((sec) => {
              const isHighlighted = highlightedSectionId === sec.id;
              return (
                <button
                  key={sec.id}
                  type="button"
                  onClick={() => onSelectSection(sec.id)}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-xs transition cursor-pointer ${getCourseCardColor(
                    sec,
                  )} ${isHighlighted ? 'ring-2 ring-blue-500 ring-offset-1' : 'border-slate-200/90'}`}
                  title={sec.rawTimePlace || '无固定上课时间，点击查看详情或移出'}
                >
                  <span className="text-[10px] px-1 py-0.2 rounded bg-white/80 text-slate-600">
                    {COURSE_NATURE_LABELS[sec.nature]}
                  </span>
                  <span className="font-semibold">
                    {sec.sportName ? `${sec.courseName} · ${sec.sportName}` : sec.courseName}
                  </span>
                  <span className="font-mono text-[10px] opacity-75">[{sec.sectionNo}]</span>
                  <span className="text-[10px] opacity-80">{sec.credits}分</span>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
