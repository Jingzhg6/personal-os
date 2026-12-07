"use client";

import { useQuery } from "@tanstack/react-query";
import {
  AlertTriangle,
  CalendarClock,
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  Lock,
  Repeat,
} from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useFormatter, useTranslations } from "next-intl";
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";

import { useAreas } from "@/modules/areas/ui";
import { useWeekStartsOn } from "@/modules/settings/ui";
import { isProjectOverdue, type MilestoneMarker, type Project } from "@/modules/projects/domain";
import { cn } from "@/shared/lib/cn";
import { useTRPC } from "@/shared/trpc/react";
import { colorClasses } from "@/shared/ui/color";
import { PageHeader } from "@/shared/ui/page-header";

import {
  addDays,
  daysBetween,
  hasScheduleConflict,
  isClosedCategory,
  isTaskOverdue,
  scheduleSpan,
  timelineWindow,
  type StatusCategory,
  type Task,
  type TaskListQuery,
} from "../domain";
import { FilterBar } from "./filter-bar";
import { useToday } from "./labels";
import { GanttBar } from "./gantt-bar";
import { useProjectOptions } from "./project-chip";
import { StatusIcon } from "./status-icon";
import { TaskDetailPanel } from "./task-detail-panel";
import { useListUrlState } from "./use-list-state";
import { useRecurrenceRefresh } from "./use-recurrence-refresh";
import { useTaskPanel } from "./use-task-panel";
import { useStatuses, useTags, useTaskActions, useTimeline } from "./use-task-data";

const zooms = { day: 36, week: 16, month: 5 } as const;
type Zoom = keyof typeof zooms;
const minDays: Record<Zoom, number> = { day: 28, week: 56, month: 180 };

const ROW = 36;
const MONTH_LABEL = { timeZone: "UTC", year: "numeric", month: "short" } as const;
const WEEK_LABEL = { timeZone: "UTC", month: "numeric", day: "numeric" } as const;
/** Cancelled tasks are left out unless the status filter asks for them. */
// Completed tasks are hidden by default (they stay in the database with their history; the status
// filter shows them again).
const DEFAULT_CATEGORIES: StatusCategory[] = ["backlog", "unstarted", "started"];

type Span = { start: string; end: string };

/**
 * Rows: a project (its bar spans its tasks and subtasks), then its tasks, each followed by its
 * subtasks (V3). A task row holds one task, or every visible instance of one recurring series.
 */
type Row =
  | { kind: "group"; key: string; project: Project | null; span: Span | null; open: boolean }
  | {
      kind: "task";
      task: Task;
      tasks: Task[];
      depth: 0 | 1;
      /** Subtasks shown under this task (0 = no toggle). */
      childCount: number;
      open: boolean;
    };

const spanUnion = (spans: (Span | null)[]): Span | null => {
  const list = spans.filter((x): x is Span => x !== null);
  if (list.length === 0) return null;
  return {
    start: list.map((x) => x.start).sort()[0]!,
    end: list
      .map((x) => x.end)
      .sort()
      .at(-1)!,
  };
};

/**
 * Gantt chart by start / due date: project → task → subtask (V3), each level collapsible, with
 * milestones and finish-to-start dependency arrows. Moving a bar edits the task's dates — the same task record
 * as every other view.
 */
export function GanttChart({
  title,
  projectId,
  embedded = false,
}: {
  title?: string;
  /** Limit the chart to one project (inside the project page). */
  projectId?: string;
  embedded?: boolean;
}) {
  const t = useTranslations("tasks.gantt");
  const format = useFormatter();
  const trpc = useTRPC();
  const today = useToday();
  const weekStartsOn = useWeekStartsOn();
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [state, setState] = useListUrlState();
  useRecurrenceRefresh();
  const { openTaskId, openTask, closeTask } = useTaskPanel();
  const scroller = useRef<HTMLDivElement>(null);
  const corner = useRef<HTMLDivElement>(null);
  const markerId = useId().replace(/:/g, "");
  const [announcement, setAnnouncement] = useState("");
  const [showUnscheduled, setShowUnscheduled] = useState(false);

  const zoomParam = searchParams.get("zoom");
  const zoom: Zoom = zoomParam === "day" || zoomParam === "month" ? zoomParam : "week";
  const dayWidth = zooms[zoom];
  const setZoom = (next: Zoom) => {
    const params = new URLSearchParams(searchParams.toString());
    if (next === "week") params.delete("zoom");
    else params.set("zoom", next);
    const query = params.toString();
    router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false });
  };

  const query: TaskListQuery = useMemo(
    () => ({
      today,
      search: state.search.trim() || undefined,
      sort: "manual",
      includeSubtasks: true,
      filter: {
        ...state.filter,
        categories: state.filter.categories ?? DEFAULT_CATEGORIES,
        ...(projectId ? { projectIds: [projectId], noProject: undefined } : {}),
      },
    }),
    [today, state.search, state.filter, projectId],
  );
  const { data, isPending } = useTimeline(query);
  const { data: statuses = [] } = useStatuses();
  const { data: tags = [] } = useTags();
  const { data: areas = [] } = useAreas();
  const { data: projects = [] } = useProjectOptions();
  const { data: milestones = [] } = useQuery(trpc.projects.milestones.list.queryOptions());
  const actions = useTaskActions();

  const tasks = useMemo(() => data?.tasks ?? [], [data]);
  const scheduled = tasks.filter((task) => scheduleSpan(task));
  const unscheduled = tasks.filter((task) => !scheduleSpan(task));

  // Collapsed projects and tasks (everything starts open).
  const [closed, setClosed] = useState<Set<string>>(() => new Set());
  const toggleRow = (key: string) =>
    setClosed((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const rows: Row[] = useMemo(() => {
    const byId = new Map(tasks.map((task) => [task.id, task]));
    // Subtasks whose parent is not shown (e.g. a completed parent) stand on their own.
    const isChild = (task: Task) => task.parentTaskId !== null && byId.has(task.parentTaskId);
    const children = new Map<string, Task[]>();
    for (const task of tasks)
      if (isChild(task) && scheduleSpan(task))
        children.set(task.parentTaskId!, [...(children.get(task.parentTaskId!) ?? []), task]);
    const ownSpan = (task: Task): Span | null => scheduleSpan(task) ?? null;
    const fullSpan = (task: Task) =>
      spanUnion([ownSpan(task), ...(children.get(task.id) ?? []).map(ownSpan)]);
    const byStart = (a: Task, b: Task) => {
      const x = fullSpan(a)!;
      const y = fullSpan(b)!;
      return (
        x.start.localeCompare(y.start) ||
        x.end.localeCompare(y.end) ||
        a.sortKey.localeCompare(b.sortKey)
      );
    };
    for (const list of children.values()) list.sort(byStart);
    const projectOf = (task: Task) =>
      task.projectId ??
      (task.parentTaskId ? (byId.get(task.parentTaskId)?.projectId ?? null) : null);
    // Top-level rows: tasks with dates of their own or of their subtasks.
    const top = tasks.filter((task) => !isChild(task) && fullSpan(task)).sort(byStart);
    const groups = projectId
      ? projects.filter((p) => p.id === projectId)
      : projects.filter((p) => top.some((task) => projectOf(task) === p.id));
    const result: Row[] = [];
    const pushTasks = (list: Task[]) => {
      const series = new Map<string, Task[]>();
      for (const task of list) {
        if (task.recurrenceId) {
          const existing = series.get(task.recurrenceId);
          if (existing) {
            existing.push(task);
            continue;
          }
          const instances = [task];
          series.set(task.recurrenceId, instances);
          result.push({
            kind: "task",
            task,
            tasks: instances,
            depth: 0,
            childCount: 0,
            open: false,
          });
          continue;
        }
        const subtasks = children.get(task.id) ?? [];
        const open = !closed.has(task.id);
        result.push({
          kind: "task",
          task,
          tasks: [task],
          depth: 0,
          childCount: subtasks.length,
          open,
        });
        if (open)
          for (const sub of subtasks)
            result.push({
              kind: "task",
              task: sub,
              tasks: [sub],
              depth: 1,
              childCount: 0,
              open: false,
            });
      }
    };
    const pushGroup = (key: string, project: Project | null, list: Task[]) => {
      const open = !closed.has(`p:${key}`);
      // The project's bar comes from its tasks and subtasks; its own dates only without them.
      const span =
        spanUnion(list.map(fullSpan)) ??
        (project?.startDate && project.targetDate
          ? { start: project.startDate, end: project.targetDate }
          : null);
      result.push({ kind: "group", key, project, span, open });
      if (open) pushTasks(list);
    };
    for (const project of groups)
      pushGroup(
        project.id,
        project,
        top.filter((x) => projectOf(x) === project.id),
      );
    const loose = projectId ? [] : top.filter((task) => !projectOf(task));
    if (loose.length > 0) pushGroup("none", null, loose);
    return result;
  }, [tasks, projects, projectId, closed]);

  const groupKeys = rows.flatMap((row) => (row.kind === "group" ? [`p:${row.key}`] : []));
  const allClosed = groupKeys.length > 0 && groupKeys.every((key) => closed.has(key));

  const visibleMilestones = milestones.filter(
    (m): m is MilestoneMarker & { dueDate: string } =>
      m.dueDate !== null &&
      rows.some((row) => row.kind === "group" && row.project?.id === m.projectId),
  );

  const spans = scheduled.map((task) => scheduleSpan(task)!);
  for (const row of rows) if (row.kind === "group" && row.span) spans.push(row.span);
  for (const m of visibleMilestones) spans.push({ start: m.dueDate, end: m.dueDate });
  const range = timelineWindow(spans, today, minDays[zoom], weekStartsOn);

  const width = range.days * dayWidth;
  const x = (date: string) => daysBetween(range.start, date) * dayWidth;
  const statusColor = new Map(statuses.map((s) => [s.id, s.color]));
  const rowOf = new Map(
    rows.flatMap((row, index) =>
      row.kind === "task" ? row.tasks.map((task) => [task.id, index] as const) : [],
    ),
  );
  const taskById = new Map(tasks.map((task) => [task.id, task]));

  // Scroll so that today sits a quarter of the way into the visible timeline (beside the
  // pinned task-name column, whose width depends on the screen).
  const todayX = x(today);
  const scrollToToday = useCallback(() => {
    const element = scroller.current;
    if (!element) return;
    const visible = element.clientWidth - (corner.current?.offsetWidth ?? 0);
    element.scrollLeft = Math.max(todayX - visible / 4, 0);
  }, [todayX]);
  useEffect(scrollToToday, [scrollToToday, zoom, isPending]);

  const shortDate = (date: string) =>
    format.dateTime(new Date(`${date}T00:00:00Z`), {
      timeZone: "UTC",
      month: "short",
      day: "numeric",
    });

  const commit = (task: Task, patch: { startDate: string | null; dueDate: string | null }) => {
    actions.update.mutate({ id: task.id, patch });
    const span = scheduleSpan(patch)!;
    setAnnouncement(
      t("moved", { title: task.title, start: shortDate(span.start), end: shortDate(span.end) }),
    );
  };

  const arrows = (data?.dependencies ?? []).flatMap((dep) => {
    const from = rowOf.get(dep.blockingTaskId);
    const to = rowOf.get(dep.blockedTaskId);
    if (from === undefined || to === undefined) return [];
    const blocking = taskById.get(dep.blockingTaskId)!;
    const blocked = taskById.get(dep.blockedTaskId)!;
    const a = scheduleSpan(blocking);
    const b = scheduleSpan(blocked);
    if (!a || !b) return [];
    return [
      {
        key: `${dep.blockingTaskId}-${dep.blockedTaskId}`,
        d: arrowPath(x(a.end) + dayWidth, from * ROW + ROW / 2, x(b.start), to * ROW + ROW / 2),
        conflict:
          !isClosedCategory(blocked.statusCategory) && hasScheduleConflict(blocking, blocked),
      },
    ];
  });

  const gridStyle = {
    gridTemplateColumns: `var(--gantt-label) ${width}px`,
  } as CSSProperties;

  return (
    <div className={cn("transition-[padding]", openTaskId && !embedded && "lg:pr-[480px]")}>
      <div className="flex flex-col gap-4">
        {embedded || !title ? null : <PageHeader title={title} description={t("description")} />}

        <FilterBar
          state={state}
          onChange={setState}
          areas={areas}
          tags={tags}
          hide={{ sort: true, project: Boolean(projectId) }}
        />

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div
            role="group"
            aria-label={t("zoom.label")}
            className="inline-flex rounded-md border border-border p-0.5"
          >
            {(Object.keys(zooms) as Zoom[]).map((key) => (
              <button
                key={key}
                type="button"
                aria-pressed={zoom === key}
                onClick={() => setZoom(key)}
                className={cn(
                  "rounded px-3 py-1 text-sm",
                  zoom === key
                    ? "bg-accent font-medium text-accent-foreground"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {t(`zoom.${key}`)}
              </button>
            ))}
          </div>
          <div className="flex items-center gap-1">
            {groupKeys.length > 0 ? (
              <button
                type="button"
                onClick={() =>
                  setClosed((current) => {
                    const next = new Set(current);
                    for (const key of groupKeys) {
                      if (allClosed) next.delete(key);
                      else next.add(key);
                    }
                    return next;
                  })
                }
                data-testid="gantt-toggle-all"
                className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-sm text-muted-foreground hover:bg-surface-muted hover:text-foreground"
              >
                {allClosed ? (
                  <ChevronsUpDown className="size-4" aria-hidden />
                ) : (
                  <ChevronsDownUp className="size-4" aria-hidden />
                )}
                {allClosed ? t("expandAll") : t("collapseAll")}
              </button>
            ) : null}
            <button
              type="button"
              onClick={scrollToToday}
              className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-sm text-muted-foreground hover:bg-surface-muted hover:text-foreground"
            >
              <CalendarClock className="size-4" aria-hidden />
              {t("today")}
            </button>
          </div>
        </div>

        {!isPending && scheduled.length === 0 ? (
          <div className="flex flex-col items-center gap-2 rounded-lg border border-dashed border-border px-6 py-14 text-center">
            <CalendarClock className="size-8 text-muted-foreground/60" aria-hidden />
            <p className="font-medium">{t("empty.title")}</p>
            <p className="text-sm text-muted-foreground">{t("empty.description")}</p>
          </div>
        ) : (
          <div
            ref={scroller}
            role="region"
            aria-label={t("chart")}
            tabIndex={0}
            className="overflow-x-auto rounded-lg border border-border bg-surface [--gantt-label:8.5rem] sm:[--gantt-label:15rem]"
          >
            <div className="relative grid w-max min-w-full" style={gridStyle}>
              {/* Header */}
              <div
                ref={corner}
                className="sticky left-0 z-30 col-start-1 row-start-1 border-r border-b border-border bg-surface"
              />
              <TimelineHeader
                start={range.start}
                days={range.days}
                dayWidth={dayWidth}
                zoom={zoom}
                today={today}
              />

              {/* Background: weekends, month lines, today */}
              <div
                aria-hidden
                className="pointer-events-none relative col-start-2 row-start-2"
                style={{ gridRowEnd: `span ${Math.max(rows.length, 1)}` }}
              >
                <Background start={range.start} days={range.days} dayWidth={dayWidth} zoom={zoom} />
                <div
                  className="absolute inset-y-0 w-0.5 -translate-x-1/2 bg-primary/60"
                  style={{ left: todayX + dayWidth / 2 }}
                />
              </div>

              {rows.map((row, index) => {
                const gridRow = { gridRowStart: index + 2 };
                if (row.kind === "group") {
                  const project = row.project;
                  return (
                    <GroupRow
                      key={`g-${row.key}`}
                      style={gridRow}
                      project={project}
                      label={project ? project.name : t("noProject")}
                      linkable={!projectId}
                      overdueLabel={
                        project && isProjectOverdue(project, today)
                          ? t("overdueProject", { date: shortDate(project.targetDate!) })
                          : undefined
                      }
                      open={row.open}
                      onToggle={() => toggleRow(`p:${row.key}`)}
                      span={
                        row.span
                          ? {
                              left: x(row.span.start),
                              width: (daysBetween(row.span.start, row.span.end) + 1) * dayWidth,
                            }
                          : null
                      }
                      milestones={visibleMilestones
                        .filter((m) => m.projectId === project?.id)
                        .map((m) => ({
                          id: m.id,
                          left: x(m.dueDate) + dayWidth / 2,
                          label: t("milestone", { name: m.name, date: shortDate(m.dueDate) }),
                          done: m.completedAt !== null,
                        }))}
                    />
                  );
                }
                const task = row.task;
                const recurring = row.tasks.length > 1 || task.recurrenceId !== null;
                const blocked = task.openBlockerCount > 0 && !isClosedCategory(task.statusCategory);
                // V4: an open item past its due date is flagged before its name.
                const overdueInstance = row.tasks.find((instance) =>
                  isTaskOverdue(instance, today),
                );
                return (
                  <div key={task.id} className="contents">
                    <div
                      style={gridRow}
                      data-testid="gantt-row"
                      data-depth={row.depth}
                      className={cn(
                        "sticky left-0 z-20 col-start-1 flex h-9 min-w-0 items-center gap-2 border-r border-b border-border bg-surface px-3",
                        row.depth === 1 && "pl-9",
                        task.id === openTaskId && "bg-accent",
                      )}
                    >
                      {row.childCount > 0 ? (
                        <button
                          type="button"
                          onClick={() => toggleRow(task.id)}
                          aria-expanded={row.open}
                          aria-label={t(row.open ? "collapseSubtasks" : "expandSubtasks", {
                            title: task.title,
                            count: row.childCount,
                          })}
                          data-testid="gantt-task-toggle"
                          className="-ml-1.5 flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-surface-muted hover:text-foreground"
                        >
                          {row.open ? (
                            <ChevronDown className="size-3.5" aria-hidden />
                          ) : (
                            <ChevronRight className="size-3.5" aria-hidden />
                          )}
                        </button>
                      ) : null}
                      {recurring ? (
                        <Repeat
                          className="size-3.5 shrink-0 text-muted-foreground"
                          aria-label={t("series", { count: row.tasks.length })}
                        />
                      ) : (
                        <StatusIcon
                          category={task.statusCategory}
                          color={statusColor.get(task.statusId)}
                          className="size-3.5 shrink-0"
                        />
                      )}
                      {overdueInstance ? (
                        <OverdueMark
                          label={t("overdueTask", {
                            date: shortDate(overdueInstance.dueDate!),
                          })}
                        />
                      ) : null}
                      <button
                        type="button"
                        onClick={() => openTask(task.id)}
                        className={cn(
                          "min-w-0 flex-1 truncate text-left text-sm",
                          isClosedCategory(task.statusCategory) &&
                            "text-muted-foreground line-through",
                        )}
                      >
                        {task.title}
                      </button>
                      {blocked ? (
                        <Lock
                          className="size-3 shrink-0 text-amber-600 dark:text-amber-400"
                          aria-label={t("blocked")}
                        />
                      ) : null}
                    </div>
                    <div
                      style={gridRow}
                      className="relative col-start-2 h-9 border-b border-border/60"
                    >
                      {row.tasks.map((instance) => {
                        const span = scheduleSpan(instance);
                        // A parent shown only for its subtasks' dates has no bar of its own.
                        if (!span) return null;
                        const dates =
                          span.start === span.end
                            ? shortDate(span.start)
                            : t("range", {
                                start: shortDate(span.start),
                                end: shortDate(span.end),
                              });
                        return (
                          <GanttBar
                            key={instance.id}
                            task={instance}
                            left={x(span.start)}
                            width={(daysBetween(span.start, span.end) + 1) * dayWidth}
                            dayWidth={dayWidth}
                            color={statusColor.get(instance.statusId) ?? "gray"}
                            overdue={isTaskOverdue(instance, today)}
                            label={t("bar", { title: instance.title, dates })}
                            hideTitle={row.tasks.length > 1}
                            onOpen={() => openTask(instance.id)}
                            onCommit={(patch) => commit(instance, patch)}
                          />
                        );
                      })}
                    </div>
                  </div>
                );
              })}

              {/* Dependency arrows over the bars */}
              {arrows.length > 0 ? (
                <svg
                  aria-hidden
                  data-testid="gantt-arrows"
                  className="pointer-events-none relative z-10 col-start-2 row-start-2 overflow-visible"
                  style={{ gridRowEnd: `span ${rows.length}`, width, height: rows.length * ROW }}
                >
                  <defs>
                    <marker
                      id={`${markerId}-ok`}
                      viewBox="0 0 8 8"
                      refX="7"
                      refY="4"
                      markerWidth="6"
                      markerHeight="6"
                      orient="auto"
                    >
                      <path d="M0,0 L8,4 L0,8 z" className="fill-muted-foreground" />
                    </marker>
                    <marker
                      id={`${markerId}-conflict`}
                      viewBox="0 0 8 8"
                      refX="7"
                      refY="4"
                      markerWidth="6"
                      markerHeight="6"
                      orient="auto"
                    >
                      <path d="M0,0 L8,4 L0,8 z" className="fill-danger" />
                    </marker>
                  </defs>
                  {arrows.map((arrow) => (
                    <path
                      key={arrow.key}
                      d={arrow.d}
                      data-conflict={arrow.conflict || undefined}
                      fill="none"
                      strokeWidth={1.5}
                      markerEnd={`url(#${markerId}-${arrow.conflict ? "conflict" : "ok"})`}
                      className={arrow.conflict ? "stroke-danger" : "stroke-muted-foreground/70"}
                    />
                  ))}
                </svg>
              ) : null}
            </div>
          </div>
        )}

        <p className="text-xs text-muted-foreground">{t("hint")}</p>
        <p aria-live="polite" className="sr-only">
          {announcement}
        </p>

        {unscheduled.length > 0 ? (
          <section aria-labelledby="gantt-unscheduled" className="flex flex-col gap-2">
            <h2 id="gantt-unscheduled">
              <button
                type="button"
                aria-expanded={showUnscheduled}
                onClick={() => setShowUnscheduled((v) => !v)}
                className="flex items-center gap-1 rounded-md px-2 py-1 text-sm text-muted-foreground hover:bg-surface-muted hover:text-foreground"
              >
                {showUnscheduled ? (
                  <ChevronDown className="size-4" aria-hidden />
                ) : (
                  <ChevronRight className="size-4" aria-hidden />
                )}
                {t("unscheduled", { count: unscheduled.length })}
              </button>
            </h2>
            {showUnscheduled ? (
              <>
                <p className="px-2 text-xs text-muted-foreground">{t("unscheduledHint")}</p>
                <ul className="flex flex-col gap-0.5">
                  {unscheduled.map((task) => (
                    <li
                      key={task.id}
                      className="flex items-center gap-2 rounded-md px-2 py-1.5 hover:bg-surface-muted"
                    >
                      <StatusIcon
                        category={task.statusCategory}
                        color={statusColor.get(task.statusId)}
                        className="size-3.5"
                      />
                      <button
                        type="button"
                        onClick={() => openTask(task.id)}
                        className="min-w-0 flex-1 truncate text-left text-sm"
                      >
                        {task.title}
                      </button>
                    </li>
                  ))}
                </ul>
              </>
            ) : null}
          </section>
        ) : null}

        {openTaskId ? (
          <TaskDetailPanel taskId={openTaskId} onClose={closeTask} onOpenTask={openTask} />
        ) : null}
      </div>
    </div>
  );
}

/**
 * Elbow path from the end of one bar to the start of another. When the next bar starts too close
 * (or before), the path drops between the rows and comes back from the left.
 */
function arrowPath(x1: number, y1: number, x2: number, y2: number) {
  const gap = 8;
  if (x2 - x1 >= gap * 2) {
    const mid = x1 + gap;
    return `M${x1},${y1} H${mid} V${y2} H${x2}`;
  }
  const between = y2 > y1 ? y2 - ROW / 2 : y2 + ROW / 2;
  return `M${x1},${y1} H${x1 + gap} V${between} H${x2 - gap} V${y2} H${x2}`;
}

/** Red "逾期" badge before the name of an open item past its due / target date. */
function OverdueMark({ label }: { label: string }) {
  const t = useTranslations("tasks.gantt");
  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      data-testid="gantt-overdue"
      className="inline-flex shrink-0 items-center gap-0.5 rounded bg-danger/12 px-1 py-px text-[11px] leading-4 font-medium text-danger"
    >
      <AlertTriangle className="size-3" aria-hidden />
      {t("overdue")}
    </span>
  );
}

function GroupRow({
  style,
  project,
  label,
  linkable,
  span,
  milestones,
  open,
  onToggle,
  overdueLabel,
}: {
  style: CSSProperties;
  project: Project | null;
  label: string;
  linkable: boolean;
  /** Set when the project is past its target date and still open. */
  overdueLabel?: string;
  open: boolean;
  onToggle: () => void;
  span: { left: number; width: number } | null;
  milestones: { id: string; left: number; label: string; done: boolean }[];
}) {
  const t = useTranslations("tasks.gantt");
  const dot = project ? colorClasses[project.color].dot : "bg-zinc-400";
  return (
    <>
      <div
        style={style}
        data-testid="gantt-group"
        className="sticky left-0 z-20 col-start-1 flex h-9 min-w-0 items-center gap-2 border-r border-b border-border bg-surface-muted px-3 text-sm font-medium"
      >
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={open}
          aria-label={t(open ? "collapseProject" : "expandProject", { name: label })}
          data-testid="gantt-group-toggle"
          className="-ml-1.5 flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-surface hover:text-foreground"
        >
          {open ? (
            <ChevronDown className="size-3.5" aria-hidden />
          ) : (
            <ChevronRight className="size-3.5" aria-hidden />
          )}
        </button>
        <span aria-hidden className={cn("size-2.5 shrink-0 rounded-full", dot)} />
        {overdueLabel ? <OverdueMark label={overdueLabel} /> : null}
        {project && linkable ? (
          <Link
            href={`/projects/${project.id}?view=gantt`}
            className="min-w-0 truncate hover:underline"
          >
            {label}
          </Link>
        ) : (
          <span className="min-w-0 truncate">{label}</span>
        )}
      </div>
      <div
        style={style}
        className="relative col-start-2 h-9 border-b border-border bg-surface-muted/40"
      >
        {span ? (
          <div
            title={t("projectSpan")}
            data-testid="gantt-project-span"
            className={cn("absolute top-1/2 h-2 -translate-y-1/2 rounded-full opacity-50", dot)}
            style={{ left: span.left, width: span.width }}
          />
        ) : null}
        {milestones.map((m) => (
          <span
            key={m.id}
            role="img"
            aria-label={m.label}
            title={m.label}
            data-testid="gantt-milestone"
            className={cn(
              "absolute top-1/2 z-10 size-3 -translate-x-1/2 -translate-y-1/2 rotate-45 rounded-[2px] border-2 border-surface",
              m.done ? "bg-muted-foreground" : dot,
            )}
            style={{ left: m.left }}
          />
        ))}
      </div>
    </>
  );
}

function TimelineHeader({
  start,
  days,
  dayWidth,
  zoom,
  today,
}: {
  start: string;
  days: number;
  dayWidth: number;
  zoom: Zoom;
  today: string;
}) {
  const format = useFormatter();
  const weekStartsOn = useWeekStartsOn();
  const dates = Array.from({ length: days }, (_, i) => addDays(start, i));
  const months = dates.flatMap((date, i) =>
    i === 0 || date.endsWith("-01") ? [{ date, left: i * dayWidth }] : [],
  );
  const asDate = (date: string) => new Date(`${date}T00:00:00Z`);
  return (
    <div className="relative col-start-2 row-start-1 h-12 border-b border-border text-xs text-muted-foreground">
      {months.map((m, i) => (
        <div
          key={m.date}
          className="absolute top-0 flex h-6 items-center border-l border-border"
          style={{
            left: m.left,
            width: (months[i + 1]?.left ?? days * dayWidth) - m.left,
          }}
        >
          {/* Sticks beside the task-name column while its month is in view. */}
          <span className="sticky left-[var(--gantt-label)] truncate px-1.5 font-medium text-foreground">
            {format.dateTime(asDate(m.date), MONTH_LABEL)}
          </span>
        </div>
      ))}
      {zoom === "month"
        ? null
        : dates.map((date, i) => {
            const weekday = asDate(date).getUTCDay();
            if (zoom === "week" && weekday !== weekStartsOn) return null;
            return (
              <span
                key={date}
                className={cn(
                  "absolute bottom-0 flex h-6 items-center justify-center tabular-nums",
                  date === today && "font-semibold text-primary",
                )}
                style={{ left: i * dayWidth, width: zoom === "day" ? dayWidth : dayWidth * 7 }}
              >
                {zoom === "day"
                  ? asDate(date).getUTCDate()
                  : format.dateTime(asDate(date), WEEK_LABEL)}
              </span>
            );
          })}
    </div>
  );
}

function Background({
  start,
  days,
  dayWidth,
  zoom,
}: {
  start: string;
  days: number;
  dayWidth: number;
  zoom: Zoom;
}) {
  const marks = [];
  for (let i = 0; i < days; i++) {
    const date = addDays(start, i);
    const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
    if (zoom !== "month" && (weekday === 0 || weekday === 6)) {
      marks.push(
        <div
          key={`w${i}`}
          className="absolute inset-y-0 bg-surface-muted/70"
          style={{ left: i * dayWidth, width: dayWidth }}
        />,
      );
    }
    if (date.endsWith("-01")) {
      marks.push(
        <div
          key={`m${i}`}
          className="absolute inset-y-0 w-px bg-border"
          style={{ left: i * dayWidth }}
        />,
      );
    }
  }
  return <>{marks}</>;
}
