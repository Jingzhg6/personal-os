"use client";

import {
  CalendarPlus,
  Check,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  GripVertical,
  Plus,
  Repeat,
  RotateCcw,
  SkipForward,
  Trash2,
} from "lucide-react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useFormatter, useNow, useTranslations } from "next-intl";
import { useEffect, useId, useMemo, useRef, useState } from "react";

import { useWeekStartsOn } from "@/modules/settings/ui";
import {
  quadrants,
  type Quadrant,
  matrixPlacement,
  type TaskListQuery,
} from "@/modules/tasks/domain";
import {
  StatusIcon,
  TaskDetailPanel,
  useRecurrenceRefresh,
  useTaskList,
  useTaskPanel,
  useToday,
} from "@/modules/tasks/ui";
import { cn } from "@/shared/lib/cn";
import { Button } from "@/shared/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/shared/ui/card";
import { Input } from "@/shared/ui/input";
import { Label } from "@/shared/ui/label";
import { PageHeader } from "@/shared/ui/page-header";
import { Select } from "@/shared/ui/select";
import { useToast } from "@/shared/ui/toast";

import {
  calendarLayers,
  calendarViews,
  conflictingBlockIds,
  DEFAULT_BLOCK_MINUTES,
  shiftDate,
  stepAnchor,
  viewDates,
  type BlockStatus,
  type CalendarEvent,
  type CalendarMarkers,
  type CalendarView,
  type ScheduleBlock,
} from "../domain";
import { MonthGrid, TimeGrid, type CalendarItem } from "./calendar";
import { useDragEngine, type DragOp, type DragTask } from "./drag";
import {
  useCalendarEvents,
  useCalendarLayers,
  useCalendarMarkers,
  usePendingBlocks,
  useScheduleBlocks,
  useZonedClock,
  type BlockTimes,
  type Clock,
} from "./use-schedule";

const OPEN = ["backlog", "unstarted", "started"] as const;
const CLOSED = new Set(["completed", "cancelled", "failed"]);
const SHORT_DATE = { timeZone: "UTC", month: "numeric", day: "numeric" } as const;
const isDate = (v: string | null): v is string => !!v && /^\d{4}-\d\d-\d\d$/.test(v);

/**
 * Schedule Planner: one quadrant's open tasks on the left, a day / week / month calendar on the
 * right. Dragging a task onto the calendar creates a schedule block (the task itself does not
 * change); blocks can be moved and resized, and every change is saved at once.
 */
export function PlannerView({ title }: { title: string }) {
  const t = useTranslations("schedule");
  const tm = useTranslations("tasks.matrix.placements");
  const format = useFormatter();
  const toast = useToast();
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const today = useToday();
  const weekStartsOn = useWeekStartsOn();
  const clock = useZonedClock();
  const { openTaskId, openTask, closeTask } = useTaskPanel();
  useRecurrenceRefresh();

  const view: CalendarView = (calendarViews as readonly string[]).includes(
    searchParams.get("view") ?? "",
  )
    ? (searchParams.get("view") as CalendarView)
    : "week";
  const anchor = isDate(searchParams.get("date")) ? searchParams.get("date")! : today;
  const quadrant: Quadrant = (quadrants as readonly string[]).includes(searchParams.get("q") ?? "")
    ? (searchParams.get("q") as Quadrant)
    : "do";
  const setParams = (patch: Record<string, string | null>) => {
    const params = new URLSearchParams(searchParams.toString());
    for (const [key, value] of Object.entries(patch)) {
      if (value === null) params.delete(key);
      else params.set(key, value);
    }
    router.replace(`${pathname}?${params}`, { scroll: false });
  };

  const days = useMemo(() => viewDates(view, anchor, weekStartsOn), [view, anchor, weekStartsOn]);
  const range = useMemo(
    () => ({
      from: new Date(clock.instant(days[0]!, 0)),
      to: new Date(clock.instant(shiftDate(days.at(-1)!, 1), 0)),
    }),
    [clock, days],
  );
  const schedule = useScheduleBlocks(range);
  const calendar = useCalendarEvents(range);
  const layers = useCalendarLayers();
  const markers = useCalendarMarkers(
    { from: days[0]!, to: days.at(-1)! },
    layers.shown.has("deadlines") || layers.shown.has("milestones"),
  );

  // Tasks of the chosen quadrant (open ones, subtasks included), from the shared task list.
  const query: TaskListQuery = useMemo(
    () => ({ today, sort: "due", includeSubtasks: true, filter: { categories: [...OPEN] } }),
    [today],
  );
  const taskList = useTaskList(query);
  // Recurring instances are generated weeks ahead: list only those up to the end of the visible
  // range, so one series does not fill the list.
  const lastDay = days.at(-1)!;
  const tasks = (taskList.data ?? []).filter(
    (task) =>
      matrixPlacement(task) === quadrant &&
      !(task.recurrenceId && task.dueDate && task.dueDate > lastDay),
  );
  // Titles and statuses on blocks come from the task: refresh blocks when tasks change.
  const { refresh } = schedule;
  useEffect(() => {
    if (taskList.dataUpdatedAt) void refresh();
  }, [taskList.dataUpdatedAt, refresh]);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [creating, setCreating] = useState<CalendarItem | null>(null);
  /** A new event being written (its times), or null. */
  const [draft, setDraft] = useState<BlockTimes | null>(null);
  const scroller = useRef<HTMLDivElement>(null);

  function commit(op: DragOp, times: BlockTimes) {
    if (op.kind === "create") {
      setCreating(phantom(op.task, times));
      schedule.create.mutate(
        { taskId: op.task.id, ...times },
        {
          onSuccess: (block) => {
            setSelectedId(block.id);
            toast.show(t("placed", { title: op.task.title }));
          },
          onSettled: () => setCreating(null),
        },
      );
      return;
    }
    const { block } = op;
    if (
      block.startAt.getTime() === times.startAt.getTime() &&
      block.endAt.getTime() === times.endAt.getTime() &&
      block.allDay === times.allDay
    )
      return;
    const event = calendar.events.find((e) => e.id === block.id);
    if (event)
      calendar.update.mutate({ id: event.id, title: event.title, notes: event.notes, ...times });
    else schedule.update.mutate({ id: block.id, ...times });
  }

  /** Markers open what they point at; blocks and events are selected for editing. */
  function select(id: string) {
    if (id.startsWith("d:")) {
      openTask(id.slice(2));
      return;
    }
    if (id.startsWith("m:")) {
      const milestone = markers.data?.milestones.find((m) => m.id === id.slice(2));
      if (milestone) router.push(`/projects/${milestone.projectId}`);
      return;
    }
    setDraft(null);
    setSelectedId(id);
  }

  const { drag, begin } = useDragEngine({
    clock,
    scroller,
    onCommit: commit,
    onClick: (op) => {
      if (op.kind !== "create") select(op.block.id);
    },
  });

  // What the calendar draws: the shown layers, with the dragged item at its preview position.
  const items: CalendarItem[] = useMemo(() => {
    const list: CalendarItem[] = [];
    if (layers.shown.has("blocks")) list.push(...schedule.blocks.map(blockItem));
    if (layers.shown.has("events")) list.push(...calendar.events.map(eventItem));
    if (markers.data) list.push(...markerItems(markers.data, layers.shown, clock, t));
    const moved = list.map((item) =>
      drag && drag.op.kind !== "create" && drag.op.block.id === item.id && drag.preview
        ? { ...item, ...drag.preview }
        : item,
    );
    if (drag?.op.kind === "create" && drag.preview) moved.push(phantom(drag.op.task, drag.preview));
    if (creating) moved.push(creating);
    return moved;
  }, [schedule.blocks, calendar.events, markers.data, layers.shown, clock, t, drag, creating]);
  const conflicts = useMemo(
    () => conflictingBlockIds(items.filter((item) => !item.readOnly)),
    [items],
  );
  const realConflicts = [...conflicts].filter((id) => !id.startsWith("new:")).length;
  const selectedBlock = schedule.blocks.find((b) => b.id === selectedId) ?? null;
  const selectedEvent = calendar.events.find((e) => e.id === selectedId) ?? null;
  const blockCount = (taskId: string) => schedule.blocks.filter((b) => b.taskId === taskId).length;

  /** The default slot on the visible days: the next whole hour today, else 09:00 on the first. */
  function defaultSlot(minutes: number): BlockTimes {
    if (view === "month") {
      return {
        startAt: new Date(clock.instant(anchor, 0)),
        endAt: new Date(clock.instant(shiftDate(anchor, 1), 0)),
        allDay: true,
      };
    }
    const date = view === "day" ? anchor : days.includes(today) ? today : days[0]!;
    const nextHour = date === today ? Math.ceil(clock.minutes(Date.now()) / 60) * 60 : 0;
    const start = Math.min(Math.max(9 * 60, nextHour), 23 * 60);
    const startAt = clock.instant(date, start);
    return {
      startAt: new Date(startAt),
      endAt: new Date(startAt + minutes * 60_000),
      allDay: false,
    };
  }

  /** Keyboard alternative to dragging: plan the task on the anchor day. */
  function place(task: DragTask) {
    commit({ kind: "create", task }, defaultSlot(task.estimatedMinutes ?? DEFAULT_BLOCK_MINUTES));
  }

  const heading =
    view === "day"
      ? format.dateTime(new Date(`${anchor}T00:00:00Z`), {
          timeZone: "UTC",
          year: "numeric",
          month: "long",
          day: "numeric",
          weekday: "short",
        })
      : view === "week"
        ? `${format.dateTime(new Date(`${days[0]}T00:00:00Z`), { timeZone: "UTC", month: "long", day: "numeric" })} – ${format.dateTime(new Date(`${days[6]}T00:00:00Z`), { timeZone: "UTC", month: "long", day: "numeric" })}`
        : format.dateTime(new Date(`${anchor}T00:00:00Z`), {
            timeZone: "UTC",
            year: "numeric",
            month: "long",
          });

  const calendarProps = {
    blocks: items,
    conflicts,
    selectedId,
    draggingId: drag && drag.op.kind !== "create" ? drag.op.block.id : null,
    clock,
    today,
    begin,
    onSelect: select,
  };

  const setStatus = (block: ScheduleBlock, status: BlockStatus) =>
    schedule.setStatus.mutate(
      { id: block.id, status },
      { onSuccess: () => toast.show(t("block.statusSaved")) },
    );

  return (
    <div className={cn("transition-[padding]", openTaskId && "lg:pr-[480px]")}>
      <div className="flex flex-col gap-4" data-testid="schedule-planner">
        <PageHeader
          title={title}
          description={t("description")}
          actions={
            <Button
              size="sm"
              variant="secondary"
              onClick={() => {
                setSelectedId(null);
                setDraft(defaultSlot(60));
              }}
              data-testid="schedule-event-new"
            >
              <Plus aria-hidden />
              {t("event.new")}
            </Button>
          }
        />
        <div className="grid gap-4 lg:grid-cols-[18rem_minmax(0,1fr)]">
          {/* Left: what needs marking, one quadrant's tasks, then the selected block or event */}
          <div className="flex min-w-0 flex-col gap-4">
            <PendingTray
              clock={clock}
              today={today}
              onStatus={setStatus}
              onMove={(block, times, date) =>
                schedule.update.mutate(
                  { id: block.id, ...times },
                  {
                    onSuccess: () =>
                      toast.show(
                        t("pending.moved", {
                          title: block.task.title,
                          date: format.dateTime(new Date(`${date}T00:00:00Z`), SHORT_DATE),
                        }),
                      ),
                  },
                )
              }
            />
            <QuadrantTasks
              quadrant={quadrant}
              onQuadrant={(q) => setParams({ q })}
              tasks={tasks}
              loading={taskList.isPending}
              placeLabel={(task) =>
                t("placeLabel", { title: task.title, date: view === "month" ? anchor : heading })
              }
              blockCount={blockCount}
              begin={begin}
              onPlace={place}
              onOpen={openTask}
              labelOf={(q) => tm(`${q}.title`)}
            />
            {draft || selectedEvent ? (
              <EventEditor
                key={selectedEvent?.id ?? "new"}
                event={selectedEvent}
                initial={draft}
                clock={clock}
                onCancel={() => {
                  setDraft(null);
                  setSelectedId(null);
                }}
                onSave={(values) => {
                  if (selectedEvent) {
                    calendar.update.mutate(
                      { id: selectedEvent.id, ...values },
                      { onSuccess: () => toast.show(t("event.saved")) },
                    );
                  } else {
                    calendar.create.mutate(values, {
                      onSuccess: (created) => {
                        setDraft(null);
                        setSelectedId(created.id);
                        toast.show(t("event.created", { title: created.title }));
                      },
                    });
                  }
                }}
                onDelete={() =>
                  selectedEvent &&
                  calendar.remove.mutate(
                    { id: selectedEvent.id },
                    {
                      onSuccess: () => {
                        setSelectedId(null);
                        toast.show(t("event.deleted"));
                      },
                    },
                  )
                }
              />
            ) : (
              <BlockEditor
                key={selectedBlock?.id ?? "none"}
                block={selectedBlock}
                clock={clock}
                onSave={(times) =>
                  selectedBlock &&
                  schedule.update.mutate(
                    { id: selectedBlock.id, ...times },
                    { onSuccess: () => toast.show(t("block.saved")) },
                  )
                }
                onStatus={(status) => selectedBlock && setStatus(selectedBlock, status)}
                onDelete={() =>
                  selectedBlock &&
                  schedule.remove.mutate(
                    { id: selectedBlock.id },
                    {
                      onSuccess: () => {
                        setSelectedId(null);
                        toast.show(t("block.deleted"));
                      },
                    },
                  )
                }
                onOpenTask={() => selectedBlock && openTask(selectedBlock.taskId)}
              />
            )}
          </div>

          {/* Right: the calendar */}
          <div className="flex min-w-0 flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1">
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={t("previous")}
                  onClick={() => setParams({ date: stepAnchor(view, anchor, -1) })}
                  data-testid="schedule-prev"
                >
                  <ChevronLeft aria-hidden />
                </Button>
                <Button variant="secondary" size="sm" onClick={() => setParams({ date: null })}>
                  {t("today")}
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={t("next")}
                  onClick={() => setParams({ date: stepAnchor(view, anchor, 1) })}
                  data-testid="schedule-next"
                >
                  <ChevronRight aria-hidden />
                </Button>
                <h2
                  className="ml-1 text-sm font-semibold sm:text-base"
                  data-testid="schedule-heading"
                >
                  {heading}
                </h2>
              </div>
              <div
                role="group"
                aria-label={t("views.label")}
                className="inline-flex rounded-md border border-border p-0.5"
              >
                {calendarViews.map((key) => (
                  <button
                    key={key}
                    type="button"
                    aria-pressed={view === key}
                    data-testid={`schedule-view-${key}`}
                    onClick={() => setParams({ view: key === "week" ? null : key })}
                    className={cn(
                      "rounded px-3 py-1 text-sm",
                      view === key
                        ? "bg-accent font-medium text-accent-foreground"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {t(`views.${key}`)}
                  </button>
                ))}
              </div>
            </div>
            <div
              role="group"
              aria-label={t("layers.label")}
              className="flex flex-wrap items-center gap-1.5 text-xs"
              data-testid="schedule-layers"
            >
              <span className="text-muted-foreground">{t("layers.label")}</span>
              {calendarLayers.map((layer) => {
                const on = layers.shown.has(layer);
                return (
                  <button
                    key={layer}
                    type="button"
                    aria-pressed={on}
                    data-testid={`schedule-layer-${layer}`}
                    onClick={() => layers.toggle(layer)}
                    className={cn(
                      "inline-flex items-center gap-1 rounded-full border px-2 py-0.5",
                      on
                        ? "border-primary/50 bg-primary/10 text-foreground"
                        : "border-border text-muted-foreground line-through hover:text-foreground",
                    )}
                  >
                    <span aria-hidden className={cn("size-2 rounded-full", LAYER_DOT[layer])} />
                    {t(`layers.${layer}`)}
                  </button>
                );
              })}
            </div>
            {/* Always takes its line, so the calendar does not jump while a drag changes conflicts. */}
            <p className="min-h-4 text-xs text-danger" data-testid="schedule-conflicts">
              {realConflicts > 0 ? t("conflicts", { count: realConflicts }) : null}
            </p>
            {view === "month" ? (
              <MonthGrid
                days={days}
                month={anchor.slice(0, 7)}
                onOpenDay={(date) => setParams({ view: "day", date })}
                {...calendarProps}
              />
            ) : (
              <TimeGrid days={days} scroller={scroller} {...calendarProps} />
            )}
          </div>
        </div>
      </div>

      {drag?.op.kind === "create" ? (
        <div
          aria-hidden
          className="pointer-events-none fixed z-50 max-w-56 truncate rounded-md border border-primary/50 bg-surface px-2 py-1 text-xs font-medium shadow-lg"
          style={{ left: drag.x + 12, top: drag.y + 8 }}
        >
          {drag.op.task.title}
        </div>
      ) : null}

      {openTaskId ? (
        <TaskDetailPanel taskId={openTaskId} onClose={closeTask} onOpenTask={openTask} />
      ) : null}
    </div>
  );
}

/* ------------------------------------------------------------- data → calendar items */

const LAYER_DOT = {
  blocks: "bg-primary",
  events: "bg-success",
  deadlines: "bg-danger",
  milestones: "bg-xp",
} as const;

/** Block colours follow the task's quadrant, as in the matrix. */
function blockTone(task: ScheduleBlock["task"]): string {
  if (task.isImportant && task.isUrgent) return "border-danger/50 bg-danger/12 text-foreground";
  if (task.isImportant) return "border-primary/50 bg-primary/12 text-foreground";
  if (task.isUrgent) return "border-warning/60 bg-warning/15 text-foreground";
  return "border-border bg-surface-muted text-foreground";
}

function blockItem(block: ScheduleBlock): CalendarItem {
  return {
    id: block.id,
    kind: "block",
    startAt: block.startAt,
    endAt: block.endAt,
    allDay: block.allDay,
    title: block.task.title,
    tone: blockTone(block.task),
    closed: CLOSED.has(block.task.statusCategory) || block.status !== "planned",
    status: block.status,
    recurring: !!block.task.recurrenceId,
  };
}

function eventItem(event: CalendarEvent): CalendarItem {
  return {
    id: event.id,
    kind: "event",
    startAt: event.startAt,
    endAt: event.endAt,
    allDay: event.allDay,
    title: event.title,
    tone: "border-success/50 bg-success/12 text-foreground",
    closed: false,
  };
}

/** Deadlines and milestones as read-only all-day items on their date. */
function markerItems(
  markers: CalendarMarkers,
  shown: ReadonlySet<string>,
  clock: Clock,
  t: ReturnType<typeof useTranslations<"schedule">>,
): CalendarItem[] {
  const onDate = (date: string) => ({
    startAt: new Date(clock.instant(date, 0)),
    endAt: new Date(clock.instant(shiftDate(date, 1), 0)),
    allDay: true,
  });
  const list: CalendarItem[] = [];
  if (shown.has("deadlines"))
    for (const d of markers.deadlines)
      list.push({
        id: `d:${d.taskId}`,
        kind: "deadline",
        ...onDate(d.dueDate),
        title: t("deadlineTitle", { title: d.title }),
        tone: "border-dashed border-danger/60 bg-surface text-danger",
        closed: false,
        readOnly: true,
        timeHint: d.dueTime ?? undefined,
      });
  if (shown.has("milestones"))
    for (const m of markers.milestones)
      list.push({
        id: `m:${m.id}`,
        kind: "milestone",
        ...onDate(m.dueDate),
        title: t("milestoneTitle", { project: m.projectName, name: m.name }),
        tone: "border-xp/50 bg-xp/12 text-foreground",
        closed: m.done,
        readOnly: true,
      });
  return list;
}

function phantom(task: DragTask, times: BlockTimes): CalendarItem {
  return {
    id: `new:${task.id}`,
    kind: "block",
    ...times,
    title: task.title,
    tone: blockTone({ isImportant: null, isUrgent: null } as ScheduleBlock["task"]),
    closed: false,
    phantom: true,
  };
}

/* ----------------------------------------------------------------- the 待处理 tray */

/** Planned blocks that already ended: mark them done or skipped, or move them to today/tomorrow. */
function PendingTray({
  clock,
  today,
  onStatus,
  onMove,
}: {
  clock: Clock;
  today: string;
  onStatus: (block: ScheduleBlock, status: BlockStatus) => void;
  onMove: (block: ScheduleBlock, times: BlockTimes, date: string) => void;
}) {
  const t = useTranslations("schedule.pending");
  const format = useFormatter();
  const now = useNow({ updateInterval: 60_000 });
  const { data: pending } = usePendingBlocks();
  if (!pending?.length) return null;

  /** The same time of day (and length) on another date; all-day blocks stay all-day. */
  const moveTo = (block: ScheduleBlock, date: string): BlockTimes => {
    const span = clock.span(block);
    const startAt = block.allDay
      ? clock.instant(date, 0)
      : clock.instant(date, clock.minutes(block.startAt));
    if (block.allDay) {
      const length = Math.round(
        (Date.parse(`${span.last}T00:00:00Z`) - Date.parse(`${span.first}T00:00:00Z`)) / 86_400_000,
      );
      return {
        startAt: new Date(startAt),
        endAt: new Date(clock.instant(shiftDate(date, length + 1), 0)),
        allDay: true,
      };
    }
    return {
      startAt: new Date(startAt),
      endAt: new Date(startAt + (block.endAt.getTime() - block.startAt.getTime())),
      allDay: false,
    };
  };
  const tomorrow = shiftDate(today, 1);

  return (
    <Card data-testid="schedule-pending">
      <CardHeader>
        <CardTitle className="flex items-center justify-between gap-2 text-sm">
          <span>{t("title")}</span>
          <span className="rounded-full bg-warning/15 px-2 py-0.5 text-xs font-medium text-foreground">
            {t("count", { count: pending.length })}
          </span>
        </CardTitle>
        <p className="text-xs text-muted-foreground">{t("hint")}</p>
      </CardHeader>
      <CardContent>
        <ul className="flex max-h-[40vh] flex-col gap-2 overflow-y-auto">
          {pending.map((block) => {
            const title = block.task.title;
            const toToday = moveTo(block, today);
            return (
              <li
                key={block.id}
                data-testid="schedule-pending-item"
                className="flex flex-col gap-1 rounded-md border border-border px-2 py-1.5"
              >
                <span className="truncate text-sm font-medium">{title}</span>
                <span className="text-[11px] text-muted-foreground">
                  {t("when", {
                    date: format.dateTime(
                      new Date(`${clock.date(block.startAt)}T00:00:00Z`),
                      SHORT_DATE,
                    ),
                    time: block.allDay ? "" : clock.time(block.startAt),
                  })}
                </span>
                <div className="grid grid-cols-2 gap-1 [&>button]:justify-start">
                  <Button
                    size="sm"
                    variant="secondary"
                    aria-label={t("doneLabel", { title })}
                    onClick={() => onStatus(block, "done")}
                    data-testid="schedule-pending-done"
                  >
                    <Check aria-hidden />
                    {t("done")}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-label={t("skipLabel", { title })}
                    onClick={() => onStatus(block, "skipped")}
                    data-testid="schedule-pending-skip"
                  >
                    <SkipForward aria-hidden />
                    {t("skip")}
                  </Button>
                  {/* Only while that time today is still ahead (else it would be pending again). */}
                  {toToday.endAt.getTime() > now.getTime() ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      aria-label={t("toTodayLabel", { title })}
                      onClick={() => onMove(block, toToday, today)}
                      data-testid="schedule-pending-today"
                    >
                      {t("toToday")}
                    </Button>
                  ) : null}
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-label={t("toTomorrowLabel", { title })}
                    onClick={() => onMove(block, moveTo(block, tomorrow), tomorrow)}
                    data-testid="schedule-pending-tomorrow"
                  >
                    {t("toTomorrow")}
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
      </CardContent>
    </Card>
  );
}

/* ------------------------------------------------------------------- shared time fields */

/** Start/end fields for timed or all-day items; `times` is null while they are invalid. */
function useTimeFields(initial: BlockTimes | null, clock: Clock) {
  const local = (at: Date) => `${clock.date(at)}T${clock.time(at)}`;
  const span = initial ? clock.span(initial) : null;
  const [allDay, setAllDay] = useState(initial?.allDay ?? false);
  const [start, setStart] = useState(initial ? local(initial.startAt) : "");
  const [end, setEnd] = useState(initial ? local(initial.endAt) : "");
  const [first, setFirst] = useState(span?.first ?? "");
  const [last, setLast] = useState(span?.last ?? "");
  const toInstant = (value: string) => {
    const [date, time] = value.split("T") as [string, string];
    const [h, m] = time.split(":").map(Number) as [number, number];
    return clock.instant(date, h * 60 + m);
  };
  let times: BlockTimes | null = null;
  if (allDay && first && last && last >= first) {
    times = {
      startAt: new Date(clock.instant(first, 0)),
      endAt: new Date(clock.instant(shiftDate(last, 1), 0)),
      allDay: true,
    };
  } else if (!allDay && start && end && toInstant(end) > toInstant(start)) {
    times = { startAt: new Date(toInstant(start)), endAt: new Date(toInstant(end)), allDay: false };
  }
  const toggleAllDay = (next: boolean) => {
    setAllDay(next);
    if (next) {
      setFirst(start.slice(0, 10));
      setLast(end.slice(0, 10) < start.slice(0, 10) ? start.slice(0, 10) : end.slice(0, 10));
    } else {
      setStart(`${first}T09:00`);
      setEnd(`${first}T10:00`);
    }
  };
  return {
    allDay,
    toggleAllDay,
    start,
    setStart,
    end,
    setEnd,
    first,
    setFirst,
    last,
    setLast,
    times,
  };
}

function TimeFields({
  fields,
  prefix,
}: {
  fields: ReturnType<typeof useTimeFields>;
  prefix: string;
}) {
  const t = useTranslations("schedule.block");
  const id = useId();
  return (
    <>
      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={fields.allDay}
          onChange={(e) => fields.toggleAllDay(e.target.checked)}
          data-testid={`${prefix}-allday`}
        />
        {t("allDay")}
      </label>
      {fields.allDay ? (
        <div className="grid grid-cols-2 gap-2">
          <div className="flex flex-col gap-1">
            <Label htmlFor={`${id}-first`}>{t("startDate")}</Label>
            <Input
              id={`${id}-first`}
              type="date"
              value={fields.first}
              onChange={(e) => fields.setFirst(e.target.value)}
            />
          </div>
          <div className="flex flex-col gap-1">
            <Label htmlFor={`${id}-last`}>{t("endDate")}</Label>
            <Input
              id={`${id}-last`}
              type="date"
              value={fields.last}
              min={fields.first}
              onChange={(e) => fields.setLast(e.target.value)}
            />
          </div>
        </div>
      ) : (
        <div className="flex flex-col gap-2">
          <div className="flex flex-col gap-1">
            <Label htmlFor={`${id}-start`}>{t("start")}</Label>
            <Input
              id={`${id}-start`}
              type="datetime-local"
              step={900}
              value={fields.start}
              onChange={(e) => fields.setStart(e.target.value)}
              data-testid={`${prefix}-start`}
            />
          </div>
          <div className="flex flex-col gap-1">
            <Label htmlFor={`${id}-end`}>{t("end")}</Label>
            <Input
              id={`${id}-end`}
              type="datetime-local"
              step={900}
              value={fields.end}
              onChange={(e) => fields.setEnd(e.target.value)}
              data-testid={`${prefix}-end`}
            />
          </div>
        </div>
      )}
      {!fields.times ? <p className="text-xs text-danger">{t("invalid")}</p> : null}
    </>
  );
}

/* --------------------------------------------------------------------- event editor */

function EventEditor({
  event,
  initial,
  clock,
  onSave,
  onDelete,
  onCancel,
}: {
  event: CalendarEvent | null;
  initial: BlockTimes | null;
  clock: Clock;
  onSave: (values: BlockTimes & { title: string; notes: string | null }) => void;
  onDelete: () => void;
  onCancel: () => void;
}) {
  const t = useTranslations("schedule.event");
  const id = useId();
  const fields = useTimeFields(event ?? initial, clock);
  const [name, setName] = useState(event?.title ?? "");
  const [notes, setNotes] = useState(event?.notes ?? "");
  const valid = !!fields.times && name.trim().length > 0;
  return (
    <Card data-testid="schedule-event-editor">
      <CardHeader>
        <CardTitle className="text-sm">{event ? t("editTitle") : t("newTitle")}</CardTitle>
        {!event ? <p className="text-xs text-muted-foreground">{t("hint")}</p> : null}
      </CardHeader>
      <CardContent>
        <form
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (valid && fields.times)
              onSave({ ...fields.times, title: name.trim(), notes: notes.trim() || null });
          }}
        >
          <div className="flex flex-col gap-1">
            <Label htmlFor={`${id}-title`}>{t("title")}</Label>
            <Input
              id={`${id}-title`}
              value={name}
              maxLength={200}
              placeholder={t("titlePlaceholder")}
              onChange={(e) => setName(e.target.value)}
              autoFocus={!event}
              data-testid="schedule-event-title"
            />
          </div>
          <TimeFields fields={fields} prefix="schedule-event" />
          <div className="flex flex-col gap-1">
            <Label htmlFor={`${id}-notes`}>{t("notes")}</Label>
            <textarea
              id={`${id}-notes`}
              value={notes}
              maxLength={2000}
              rows={2}
              onChange={(e) => setNotes(e.target.value)}
              className="rounded-md border border-input bg-surface px-3 py-2 text-sm"
            />
          </div>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" type="submit" disabled={!valid} data-testid="schedule-event-save">
              {event ? t("save") : t("create")}
            </Button>
            <Button size="sm" type="button" variant="secondary" onClick={onCancel}>
              {t("cancel")}
            </Button>
            {event ? (
              <Button
                size="sm"
                type="button"
                variant="ghost"
                onClick={onDelete}
                data-testid="schedule-event-delete"
                className="text-danger"
              >
                <Trash2 aria-hidden />
                {t("delete")}
              </Button>
            ) : null}
          </div>
        </form>
      </CardContent>
    </Card>
  );
}

interface ListTask extends DragTask {
  statusCategory: string;
  statusId: string;
  dueDate: string | null;
  recurrenceId: string | null;
}

function QuadrantTasks({
  quadrant,
  onQuadrant,
  tasks,
  loading,
  placeLabel,
  blockCount,
  begin,
  onPlace,
  onOpen,
  labelOf,
}: {
  quadrant: Quadrant;
  onQuadrant: (q: Quadrant) => void;
  tasks: ListTask[];
  loading: boolean;
  placeLabel: (task: ListTask) => string;
  blockCount: (taskId: string) => number;
  begin: ReturnType<typeof useDragEngine>["begin"];
  onPlace: (task: ListTask) => void;
  onOpen: (id: string) => void;
  labelOf: (q: Quadrant) => string;
}) {
  const t = useTranslations("schedule");
  const format = useFormatter();
  const id = useId();
  return (
    <Card>
      <CardContent className="flex flex-col gap-3">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={id}>{t("quadrantLabel")}</Label>
          <Select
            id={id}
            value={quadrant}
            onChange={(e) => onQuadrant(e.target.value as Quadrant)}
            data-testid="schedule-quadrant"
          >
            {quadrants.map((q) => (
              <option key={q} value={q}>
                {labelOf(q)}
              </option>
            ))}
          </Select>
          <span className="text-xs text-muted-foreground">
            {t("tasksIn", { count: tasks.length })}
          </span>
        </div>
        {!loading && tasks.length === 0 ? (
          <p className="py-4 text-center text-sm text-muted-foreground">{t("noTasks")}</p>
        ) : (
          <ul
            className="flex max-h-[45vh] flex-col gap-1 overflow-y-auto lg:max-h-[50vh]"
            data-testid="schedule-task-list"
          >
            {tasks.map((task) => {
              const count = blockCount(task.id);
              return (
                <li
                  key={task.id}
                  data-testid="schedule-task"
                  className="group flex items-center gap-1.5 rounded-md border border-border bg-surface px-1.5 py-1.5 hover:bg-surface-muted"
                >
                  <button
                    type="button"
                    aria-label={t("dragHandle", { title: task.title })}
                    data-testid="schedule-task-handle"
                    onPointerDown={(event) =>
                      begin(
                        {
                          kind: "create",
                          task: {
                            id: task.id,
                            title: task.title,
                            estimatedMinutes: task.estimatedMinutes,
                          },
                        },
                        event,
                      )
                    }
                    className="flex size-6 shrink-0 cursor-grab touch-none items-center justify-center rounded text-muted-foreground hover:text-foreground active:cursor-grabbing"
                  >
                    <GripVertical className="size-4" aria-hidden />
                  </button>
                  <div className="flex min-w-0 flex-1 flex-col">
                    <button
                      type="button"
                      onClick={() => onOpen(task.id)}
                      className="flex min-w-0 items-center gap-1 text-left text-sm"
                    >
                      <StatusIcon
                        category={task.statusCategory as never}
                        className="size-3.5 shrink-0"
                      />
                      {task.recurrenceId ? (
                        <Repeat className="size-3 shrink-0 text-muted-foreground" aria-hidden />
                      ) : null}
                      <span className="truncate">{task.title}</span>
                    </button>
                    <span className="flex flex-wrap gap-x-2 text-[11px] text-muted-foreground">
                      {task.dueDate ? (
                        <span>
                          {format.dateTime(new Date(`${task.dueDate}T00:00:00Z`), SHORT_DATE)}
                        </span>
                      ) : null}
                      {task.estimatedMinutes ? (
                        <span>{t("estimate", { minutes: task.estimatedMinutes })}</span>
                      ) : null}
                      {count > 0 ? (
                        <span className="text-primary">{t("scheduledCount", { count })}</span>
                      ) : null}
                    </span>
                  </div>
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label={placeLabel(task)}
                    title={t("place")}
                    data-testid="schedule-task-place"
                    onClick={() => onPlace(task)}
                  >
                    <CalendarPlus aria-hidden />
                  </Button>
                </li>
              );
            })}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

function BlockEditor({
  block,
  clock,
  onSave,
  onStatus,
  onDelete,
  onOpenTask,
}: {
  block: ScheduleBlock | null;
  clock: Clock;
  onSave: (times: BlockTimes) => void;
  onStatus: (status: BlockStatus) => void;
  onDelete: () => void;
  onOpenTask: () => void;
}) {
  const t = useTranslations("schedule");
  const tc = useTranslations("tasks.statusCategory");
  const fields = useTimeFields(block, clock);

  if (!block) {
    return (
      <Card className="hidden lg:block">
        <CardContent className="text-xs text-muted-foreground">{t("block.none")}</CardContent>
      </Card>
    );
  }

  return (
    <Card data-testid="schedule-editor">
      <CardHeader>
        <CardTitle className="flex min-w-0 items-center gap-2 text-sm">
          {block.task.recurrenceId ? (
            <Repeat
              className="size-3.5 shrink-0 text-muted-foreground"
              aria-label={t("block.recurring")}
            />
          ) : null}
          <span className="truncate" data-testid="schedule-editor-title">
            {block.task.title}
          </span>
        </CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <span className="text-xs text-muted-foreground">
          {t("block.status", { status: tc(block.task.statusCategory as never) })}
        </span>
        <div className="flex flex-col gap-1.5" data-testid="schedule-editor-status">
          <span className="text-xs">
            {t("block.statusLabel", { status: t(`status.${block.status}`) })}
          </span>
          <div className="flex flex-wrap gap-1">
            {block.status === "planned" ? (
              <>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => onStatus("done")}
                  data-testid="schedule-editor-done"
                >
                  <Check aria-hidden />
                  {t("block.markDone")}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => onStatus("skipped")}
                  data-testid="schedule-editor-skip"
                >
                  <SkipForward aria-hidden />
                  {t("block.markSkipped")}
                </Button>
              </>
            ) : (
              <Button
                size="sm"
                variant="ghost"
                onClick={() => onStatus("planned")}
                data-testid="schedule-editor-planned"
              >
                <RotateCcw aria-hidden />
                {t("block.markPlanned")}
              </Button>
            )}
          </div>
          <span className="text-[11px] text-muted-foreground">{t("block.statusHint")}</span>
        </div>
        <TimeFields fields={fields} prefix="schedule-editor" />
        <div className="flex flex-wrap gap-2">
          <Button
            size="sm"
            disabled={!fields.times}
            onClick={() => fields.times && onSave(fields.times)}
            data-testid="schedule-editor-save"
          >
            {t("block.save")}
          </Button>
          <Button size="sm" variant="secondary" onClick={onOpenTask}>
            <ExternalLink aria-hidden />
            {t("block.openTask")}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={onDelete}
            data-testid="schedule-editor-delete"
            className="text-danger"
          >
            <Trash2 aria-hidden />
            {t("block.delete")}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
