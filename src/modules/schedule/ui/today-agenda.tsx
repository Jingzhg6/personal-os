"use client";

import { useQuery } from "@tanstack/react-query";
import { CalendarClock, Check, Flag, ListChecks, SkipForward } from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useMemo } from "react";

import { useToday } from "@/modules/tasks/ui";
import { cn } from "@/shared/lib/cn";
import { useTRPC } from "@/shared/trpc/react";
import { Card, CardContent, CardHeader, CardTitle } from "@/shared/ui/card";

import { shiftDate, type BlockStatus } from "../domain";
import { useZonedClock } from "./use-schedule";

interface Row {
  key: string;
  kind: "block" | "event" | "deadline" | "milestone";
  title: string;
  /** "HH:MM" or null for all-day rows. */
  time: string | null;
  sortAt: number;
  href: string;
  status?: BlockStatus;
  closed?: boolean;
}

const DAY_VIEW = "/schedule?view=day";

/**
 * 「今天的日程」 (P2): today's schedule blocks, events, deadlines and milestones in one list,
 * read-only; each row opens where it is edited. Not filtered by the planner's layer choice.
 */
export function TodayAgenda() {
  const t = useTranslations("schedule.agenda");
  const trpc = useTRPC();
  const today = useToday();
  const clock = useZonedClock();
  const range = useMemo(
    () => ({
      from: new Date(clock.instant(today, 0)),
      to: new Date(clock.instant(shiftDate(today, 1), 0)),
    }),
    [clock, today],
  );
  const blocks = useQuery(trpc.schedule.list.queryOptions(range));
  const events = useQuery(trpc.schedule.events.list.queryOptions(range));
  const markers = useQuery(trpc.schedule.markers.queryOptions({ from: today, to: today }));
  const loading = blocks.isPending || events.isPending || markers.isPending;

  const rows: Row[] = [];
  const timed = (at: Date, allDay: boolean) =>
    allDay || clock.date(at) !== today ? null : clock.time(at);
  for (const block of blocks.data ?? [])
    rows.push({
      key: block.id,
      kind: "block",
      title: block.task.title,
      time: timed(block.startAt, block.allDay),
      sortAt: block.startAt.getTime(),
      href: DAY_VIEW,
      status: block.status,
      closed: block.status !== "planned",
    });
  for (const event of events.data ?? [])
    rows.push({
      key: event.id,
      kind: "event",
      title: event.title,
      time: timed(event.startAt, event.allDay),
      sortAt: event.startAt.getTime(),
      href: DAY_VIEW,
    });
  for (const deadline of markers.data?.deadlines ?? [])
    rows.push({
      key: `d:${deadline.taskId}`,
      kind: "deadline",
      title: deadline.title,
      time: deadline.dueTime,
      sortAt: deadline.dueTime ? clock.instant(today, minutesOf(deadline.dueTime)) : 0,
      href: `${DAY_VIEW}&task=${deadline.taskId}`,
    });
  for (const milestone of markers.data?.milestones ?? [])
    rows.push({
      key: `m:${milestone.id}`,
      kind: "milestone",
      title: `${milestone.projectName} · ${milestone.name}`,
      time: null,
      sortAt: 0,
      href: `/projects/${milestone.projectId}`,
      closed: milestone.done,
    });
  // All-day rows first, then by time.
  rows.sort((a, b) => (a.time === null ? 0 : 1) - (b.time === null ? 0 : 1) || a.sortAt - b.sortAt);

  return (
    <Card className="flex flex-col" data-testid="today-agenda">
      <CardHeader className="flex-row items-center justify-between gap-2">
        <CardTitle className="flex items-center gap-2">
          <span className="text-primary">
            <CalendarClock className="size-4" aria-hidden />
          </span>
          {t("title")}
        </CardTitle>
        <Link href={DAY_VIEW} className="text-xs text-primary hover:underline">
          {t("open")}
        </Link>
      </CardHeader>
      <CardContent className="flex flex-1 flex-col gap-2">
        {loading ? (
          <div className="h-16 animate-pulse rounded-md bg-surface-muted" aria-hidden />
        ) : rows.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("empty")}</p>
        ) : (
          <ul className="flex flex-col gap-1">
            {rows.map((row) => (
              <li key={row.key}>
                <Link
                  href={row.href}
                  data-testid="today-agenda-item"
                  data-kind={row.kind}
                  className="flex min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-surface-muted"
                >
                  <span className="w-11 shrink-0 text-xs text-muted-foreground tabular-nums">
                    {row.time ?? t("allDay")}
                  </span>
                  <span
                    aria-hidden
                    className={cn("h-4 w-1 shrink-0 rounded-full", BAR[row.kind])}
                  />
                  <RowIcon row={row} />
                  <span
                    className={cn(
                      "min-w-0 flex-1 truncate",
                      row.closed && "text-muted-foreground line-through",
                    )}
                  >
                    {row.title}
                  </span>
                  {row.kind !== "block" ? (
                    <span className="shrink-0 text-[11px] text-muted-foreground">
                      {t(row.kind as Exclude<Row["kind"], "block">)}
                    </span>
                  ) : null}
                </Link>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

const BAR = {
  block: "bg-primary",
  event: "bg-success",
  deadline: "bg-danger",
  milestone: "bg-xp",
} as const;

function RowIcon({ row }: { row: Row }) {
  const ts = useTranslations("schedule.status");
  if (row.status === "done")
    return <Check className="size-3.5 shrink-0 text-success" aria-label={ts("done")} />;
  if (row.status === "skipped")
    return (
      <SkipForward className="size-3.5 shrink-0 text-muted-foreground" aria-label={ts("skipped")} />
    );
  if (row.kind === "milestone") return <Flag className="size-3.5 shrink-0" aria-hidden />;
  if (row.kind === "deadline") return <ListChecks className="size-3.5 shrink-0" aria-hidden />;
  return null;
}

function minutesOf(time: string): number {
  const [h, m] = time.split(":").map(Number) as [number, number];
  return h * 60 + m;
}
