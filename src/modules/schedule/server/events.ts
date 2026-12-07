import { and, asc, eq, gt, lt } from "drizzle-orm";
import type { z } from "zod";

import type { DbExecutor } from "@/shared/db/types";
import { DomainError } from "@/shared/lib/errors";

import { calendarEvents } from "../db";
import type { CalendarEvent, createEventInput, updateEventInput } from "../domain";

/*
 * Internal calendar events (P2): appointments and other time that is not a task. Every query is
 * scoped to the user.
 */

const toEvent = (row: typeof calendarEvents.$inferSelect): CalendarEvent => ({
  id: row.id,
  title: row.title,
  startAt: row.startAt,
  endAt: row.endAt,
  allDay: row.allDay,
  notes: row.notes,
});

const notesOf = (notes: string | null | undefined) => (notes ? notes : null);

/** Events overlapping [from, to), earliest first. */
export async function listEvents(
  db: DbExecutor,
  userId: string,
  range: { from: Date; to: Date },
): Promise<CalendarEvent[]> {
  const rows = await db
    .select()
    .from(calendarEvents)
    .where(
      and(
        eq(calendarEvents.userId, userId),
        lt(calendarEvents.startAt, range.to),
        gt(calendarEvents.endAt, range.from),
      ),
    )
    .orderBy(asc(calendarEvents.startAt), asc(calendarEvents.id));
  return rows.map(toEvent);
}

export async function createEvent(
  db: DbExecutor,
  userId: string,
  input: z.infer<typeof createEventInput>,
): Promise<CalendarEvent> {
  const [row] = await db
    .insert(calendarEvents)
    .values({
      userId,
      title: input.title,
      notes: notesOf(input.notes),
      startAt: input.startAt,
      endAt: input.endAt,
      allDay: input.allDay,
    })
    .returning();
  return toEvent(row!);
}

export async function updateEvent(
  db: DbExecutor,
  userId: string,
  input: z.infer<typeof updateEventInput>,
): Promise<CalendarEvent> {
  const [row] = await db
    .update(calendarEvents)
    .set({
      title: input.title,
      ...(input.notes !== undefined && { notes: notesOf(input.notes) }),
      startAt: input.startAt,
      endAt: input.endAt,
      allDay: input.allDay,
      updatedAt: new Date(),
    })
    .where(and(eq(calendarEvents.id, input.id), eq(calendarEvents.userId, userId)))
    .returning();
  if (!row) throw new DomainError("not_found", "schedule.event_not_found");
  return toEvent(row);
}

export async function deleteEvent(db: DbExecutor, userId: string, id: string): Promise<void> {
  const deleted = await db
    .delete(calendarEvents)
    .where(and(eq(calendarEvents.id, id), eq(calendarEvents.userId, userId)))
    .returning({ id: calendarEvents.id });
  if (deleted.length === 0) throw new DomainError("not_found", "schedule.event_not_found");
}
