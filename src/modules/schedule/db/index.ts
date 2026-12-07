import { sql } from "drizzle-orm";
import { boolean, check, index, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";

import { tasks } from "@/modules/tasks/db";
import { users } from "@/shared/auth/schema";
import { primaryId, timestamps } from "@/shared/db/columns";

/**
 * When a task is planned to be worked on (architecture §5.4, V2 Schedule Planner). A task can have
 * any number of blocks; a block never copies the task, it points at it. Deleting a block leaves
 * the task alone; purging a task removes its blocks (cascade); a task in the Trash keeps its
 * blocks hidden until it is restored.
 */
export const scheduleBlocks = pgTable(
  "schedule_blocks",
  {
    id: primaryId(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    taskId: uuid("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    startAt: timestamp("start_at", { withTimezone: true }).notNull(),
    endAt: timestamp("end_at", { withTimezone: true }).notNull(),
    /** Whole days (week/month planning) rather than a time of day. */
    allDay: boolean("all_day").notNull().default(false),
    /** P2: planned · done · skipped. Never changes the task itself. */
    status: text("status").notNull().default("planned"),
    ...timestamps(),
  },
  (t) => [
    index("schedule_blocks_user_start_idx").on(t.userId, t.startAt),
    index("schedule_blocks_task_idx").on(t.taskId),
    check("schedule_blocks_end_after_start", sql`${t.endAt} > ${t.startAt}`),
    check("schedule_blocks_status_valid", sql`${t.status} in ('planned', 'done', 'skipped')`),
  ],
);

/**
 * Calendar events (P2, architecture §5.4): time that is taken without being a task — an
 * appointment, a meeting. Only `internal` events exist yet; imported ones (Google, …) will use
 * the same table with another source. Events are never tasks and give no XP.
 */
export const calendarEvents = pgTable(
  "calendar_events",
  {
    id: primaryId(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** internal (made in the app); external sources come later. */
    source: text("source").notNull().default("internal"),
    title: text("title").notNull(),
    startAt: timestamp("start_at", { withTimezone: true }).notNull(),
    endAt: timestamp("end_at", { withTimezone: true }).notNull(),
    allDay: boolean("all_day").notNull().default(false),
    notes: text("notes"),
    ...timestamps(),
  },
  (t) => [
    index("calendar_events_user_start_idx").on(t.userId, t.startAt),
    check("calendar_events_end_after_start", sql`${t.endAt} > ${t.startAt}`),
    check("calendar_events_title_not_blank", sql`length(btrim(${t.title})) > 0`),
    check("calendar_events_source_valid", sql`${t.source} in ('internal')`),
  ],
);
