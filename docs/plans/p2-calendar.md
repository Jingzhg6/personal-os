# Phase 2, step 1 — Schedule blocks + internal calendar (plan, approved 2026-12-06)

Approved by the owner. Branch `p2-calendar`, stacked on `v4-view-tweaks` (so its migration is
`0020_…`). The roadmap step is architecture §5.4 step 1, "internal calendar view of schedule
blocks (no provider)". The V2 Schedule Planner (`/schedule`, ADR 0028) already has day / week /
month views and drag scheduling, so this step extends that page. It adds no new page.

## Scope

1. **Block status.** `schedule_blocks.status`: `planned | done | skipped` (additive column,
   default `planned`; existing rows stay planned). Mark a block done or skipped from the
   calendar. A 「待处理的安排」 tray lists past blocks that are still planned, with
   reschedule (to today / tomorrow) or skip. Marking a block done never completes its task.
2. **Internal events.** A new table, `calendar_events`, from the §5.4 sketch with
   `source = 'internal'` only: title, start / end, all-day, notes, optional area. Events are
   created, moved, resized, edited and deleted in the same calendar and drag engine as blocks.
   Conflicts between blocks and events are flagged. Events are never tasks and give no XP.
3. **Deadlines and milestones.** Open tasks' due dates (with a time when set) and milestones
   are read-only markers in the all-day row. They open the task panel or the project. They are
   read at query time, never copied.
4. **Layers.** Toggles for 安排 / 日程 / 截止 / 里程碑, saved per user in `user_settings`
   (jsonb, null = all on).
5. **Dashboard.** A 「今天的日程」 panel: today's blocks, events and deadlines in time order.
   It is a read model like the other panels.

## Out of scope

Google / Outlook / CalDAV, `calendar_links`, sync, recurring events, reminders and
notifications.

## Rules

- Additive migration only, safe on real data. Every query is scoped by `ctx.userId`. Every UI
  string goes in `messages/zh-CN`. A new ADR (0031) is written when the step is built.
- Done means: `pnpm check`, `pnpm test:e2e`, `pnpm build`, `e2e/screenshots/p2-calendar.shots.ts`
  with phone shots, and a report to the owner.
