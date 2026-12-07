import { and, asc, between, eq, inArray, isNotNull, isNull } from "drizzle-orm";

import { milestones, projects } from "@/modules/projects/db";
import { taskStatuses, tasks } from "@/modules/tasks/db";
import type { DbExecutor } from "@/shared/db/types";

import type { CalendarMarkers } from "../domain";

/**
 * Read-only calendar markers (P2): the due dates of open tasks and subtasks (not in the Trash)
 * and the milestones of the user's projects, in [from, to]. Read from their own tables at query
 * time; the calendar never stores a copy.
 */
export async function listMarkers(
  db: DbExecutor,
  userId: string,
  range: { from: string; to: string },
): Promise<CalendarMarkers> {
  const [deadlines, milestoneRows] = await Promise.all([
    db
      .select({
        taskId: tasks.id,
        title: tasks.title,
        dueDate: tasks.dueDate,
        dueTime: tasks.dueTime,
        projectId: tasks.projectId,
      })
      .from(tasks)
      .innerJoin(taskStatuses, eq(taskStatuses.id, tasks.statusId))
      .where(
        and(
          eq(tasks.userId, userId),
          isNull(tasks.deletedAt),
          isNotNull(tasks.dueDate),
          between(tasks.dueDate, range.from, range.to),
          inArray(taskStatuses.category, ["backlog", "unstarted", "started"]),
        ),
      )
      .orderBy(asc(tasks.dueDate), asc(tasks.dueTime), asc(tasks.id))
      .limit(500),
    db
      .select({
        id: milestones.id,
        name: milestones.name,
        projectId: milestones.projectId,
        projectName: projects.name,
        dueDate: milestones.dueDate,
        completedAt: milestones.completedAt,
      })
      .from(milestones)
      .innerJoin(projects, eq(projects.id, milestones.projectId))
      .where(
        and(
          eq(milestones.userId, userId),
          eq(projects.userId, userId),
          isNotNull(milestones.dueDate),
          between(milestones.dueDate, range.from, range.to),
        ),
      )
      .orderBy(asc(milestones.dueDate), asc(milestones.id)),
  ]);
  return {
    deadlines: deadlines.map((d) => ({
      taskId: d.taskId,
      title: d.title,
      dueDate: d.dueDate!,
      dueTime: d.dueTime ? d.dueTime.slice(0, 5) : null,
      projectId: d.projectId,
    })),
    milestones: milestoneRows.map((m) => ({
      id: m.id,
      name: m.name,
      projectId: m.projectId,
      projectName: m.projectName,
      dueDate: m.dueDate!,
      done: m.completedAt !== null,
    })),
  };
}
