# 0031 — P2 calendar: block status, internal events, markers, layers, today's agenda

Status: accepted (2026-12, branch `p2-calendar`, stacked on `v4-view-tweaks`; migration
`0020_p2_calendar`, additive). Implements step 1 of the Phase 2 calendar plan in
[architecture §5.4](../architecture.md); plan in [`docs/plans/p2-calendar.md`](../plans/p2-calendar.md).
No external calendar sync.

## One calendar, four sources

- The planner at `/schedule` stays the only calendar page (no new page). It draws a unified
  `CalendarItem` built from four sources: schedule blocks (views of a task, ADR 0028), internal
  events, task deadlines and project milestones. The calendar component never reads tasks or
  events itself; the planner maps them.
- Deadlines (`d:<taskId>`) and milestones (`m:<milestoneId>`) are **read-only all-day markers**
  computed from existing rows (no copies stored): clicking one opens the task's detail panel or
  the project page. They cannot be dragged or resized. Only open, non-deleted tasks (subtasks
  included) are shown; a deadline's due time is shown before its title.
- Conflicts consider timed blocks and events together; skipped blocks and markers never conflict.

## Block status

- `schedule_blocks.status` (`planned` | `done` | `skipped`, default `planned`, check constraint).
  Existing rows become `planned`. The status describes _this time slot_, never the task: marking
  a block done does not complete the task, and completing a task does not mark its blocks.
- 「待处理的安排」 (the tray) lists planned blocks of open tasks that ended within the last 30 days
  (at most 50, newest first): 已完成 / 跳过 / 改到今天 / 改到明天. Moving keeps the time of day
  and length (all-day blocks stay all-day); 改到今天 only appears while that slot is still ahead,
  so a moved block never falls straight back into the tray. The editor can also mark a block and
  restore it to 计划中. Done blocks are dimmed with a check; skipped ones are dashed.

## Internal events

- `calendar_events` (id, user_id, source = `internal` only for now, title, start/end, all_day,
  notes). The `source` column and its check leave room for imported events (§5.4 step 2) without
  a migration of existing rows. Events are created with 新建日程 or edited in the side editor,
  and moved / resized on the grid with the same drag engine as blocks. They earn no XP and have
  no task.
- Events are part of the data export (`schedule.events`); every query is scoped by `user_id`.

## Layers and the dashboard

- Layer toggles (任务安排 / 日程 / 截止日期 / 里程碑) are saved per user in
  `user_settings.calendar_layers` (`text[]`, null = all; stable ids, unknown ids ignored).
- A new dashboard panel 「今天的日程」 (`today`, after 经验值 in the default order; appended for
  users with a saved order) lists today's blocks, events, deadlines and milestones, all-day rows
  first then by time; each row links to where it is edited. It ignores the layer choice.

## Not done (next steps of §5.4)

Read-only import from Google, two-way sync, recurring events and reminders.

## Follow-up: one calendar entry

The sidebar's old 「日历」 item (`/calendar`, a 即将推出 placeholder) is removed: the calendar is
「日程规划」. `/calendar` redirects to `/schedule` so old links keep working; saved navigation
layouts drop the unknown id on their own.
