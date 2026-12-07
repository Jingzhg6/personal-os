import { devices, expect, test, type BrowserContext, type Page } from "@playwright/test";

import { register, uniqueEmail } from "./helpers";
import { day, mutate, query } from "./screenshots/support";

/*
 * P2 calendar (ADR 0031), one story for one fresh user in UTC: the 待处理 tray for blocks that
 * already ended, block status in the editor, internal events (with conflicts), deadlines and
 * milestones as read-only markers, layer toggles saved per user, and the dashboard's
 * 「今天的日程」 card.
 */

test.describe.configure({ mode: "serial" });

let account: Awaited<ReturnType<BrowserContext["storageState"]>>;
const ids: Record<string, string> = {};
const TODAY = day(0);
const TOMORROW = day(1);
const YESTERDAY = day(-1);

type Block = { id: string; startAt: string; endAt: string; allDay: boolean; status: string };
type Event = { id: string; title: string; startAt: string; endAt: string };

const at = (date: string, time: string) => `${date}T${time}:00.000Z`;

test.beforeAll(async ({ browser }, testInfo) => {
  const context = await browser.newContext({
    baseURL: testInfo.project.use.baseURL,
    locale: "zh-CN",
  });
  const page = await context.newPage();
  await register(page, { name: "日历测试", email: uniqueEmail() });
  await mutate(page, "settings.update", { timeZone: "UTC", weekStartsOn: 1 });
  const task = (input: Record<string, unknown>) =>
    mutate<{ id: string }>(page, "tasks.create", { isUrgent: true, isImportant: true, ...input });
  const a = await task({ title: "写季度总结" });
  const b = await task({ title: "健身" });
  const block = (taskId: string, startAt: string, endAt: string, allDay = false) =>
    mutate<{ id: string }>(page, "schedule.create", { taskId, startAt, endAt, allDay });
  // Two blocks that already ended (pending), one all-day today, one tomorrow afternoon.
  const pastA = await block(a.id, at(YESTERDAY, "09:00"), at(YESTERDAY, "10:00"));
  const pastB = await block(b.id, at(YESTERDAY, "18:00"), at(YESTERDAY, "19:00"));
  await block(a.id, at(TODAY, "00:00"), at(TOMORROW, "00:00"), true);
  const later = await block(b.id, at(TOMORROW, "14:30"), at(TOMORROW, "15:30"));
  const due = await task({ title: "交房租", dueDate: TODAY, dueTime: "18:00" });
  const project = await mutate<{ id: string }>(page, "projects.create", {
    name: "官网改版",
    status: "active",
  });
  await mutate(page, "projects.milestones.create", {
    projectId: project.id,
    name: "上线",
    dueDate: TODAY,
  });
  Object.assign(ids, {
    a: a.id,
    pastA: pastA.id,
    pastB: pastB.id,
    later: later.id,
    due: due.id,
    project: project.id,
  });
  account = await context.storageState();
  await context.close();
});

test.use({ storageState: async ({}, provide) => provide(account) });

const blocks = (page: Page) =>
  query<Block[]>(page, "schedule.list", {
    from: at(day(-3), "00:00"),
    to: at(day(4), "00:00"),
  });
const byId = async (page: Page, id: string) => (await blocks(page)).find((b) => b.id === id)!;

test("1 — the tray lists ended blocks; done and 改到明天 clear them", async ({ page }) => {
  await page.goto("/schedule");
  const tray = page.getByTestId("schedule-pending");
  const items = tray.getByTestId("schedule-pending-item");
  await expect(items).toHaveCount(2);
  await items.filter({ hasText: "写季度总结" }).getByTestId("schedule-pending-done").click();
  await expect(items).toHaveCount(1);
  await expect.poll(async () => (await byId(page, ids.pastA!)).status).toBe("done");

  await items.filter({ hasText: "健身" }).getByTestId("schedule-pending-tomorrow").click();
  await expect(tray).toBeHidden();
  // Moved to tomorrow at the same time of day, same length, still planned.
  await expect
    .poll(async () => {
      const b = await byId(page, ids.pastB!);
      return [b.startAt, b.endAt, b.status];
    })
    .toEqual([at(TOMORROW, "18:00"), at(TOMORROW, "19:00"), "planned"]);
  // Marking a block never completes its task.
  expect(
    (await query<{ completedAt: string | null }>(page, "tasks.byId", { id: ids.a })).completedAt,
  ).toBeNull();
});

test("2 — the editor marks a block done or skipped, and back", async ({ page }) => {
  await page.goto(`/schedule?view=day&date=${TOMORROW}`);
  const block = page.locator(`[data-block-id="${ids.later}"]`);
  await block.click();
  const editor = page.getByTestId("schedule-editor");
  await expect(editor.getByTestId("schedule-editor-status")).toContainText("计划中");
  await editor.getByTestId("schedule-editor-skip").click();
  await expect(block).toHaveAttribute("data-status", "skipped");
  await expect(editor.getByTestId("schedule-editor-status")).toContainText("已跳过");
  await expect.poll(async () => (await byId(page, ids.later!)).status).toBe("skipped");
  await editor.getByTestId("schedule-editor-planned").click();
  await expect(block).toHaveAttribute("data-status", "planned");
});

test("3 — an internal event is added, conflicts with a block, edited and deleted", async ({
  page,
}) => {
  await page.goto(`/schedule?view=day&date=${TOMORROW}`);
  await page.getByTestId("schedule-event-new").click();
  const editor = page.getByTestId("schedule-event-editor");
  await editor.getByTestId("schedule-event-title").fill("看牙医");
  await editor.getByTestId("schedule-event-start").fill(`${TOMORROW}T14:00`);
  await editor.getByTestId("schedule-event-end").fill(`${TOMORROW}T15:00`);
  await editor.getByTestId("schedule-event-save").click();

  const event = page.getByTestId("schedule-event").filter({ hasText: "看牙医" });
  await expect(event).toBeVisible();
  await expect(page.getByText("已添加日程「看牙医」")).toBeVisible();
  // It overlaps 健身 (14:30–15:30): both are flagged.
  await expect(page.getByTestId("schedule-conflicts")).toHaveText("2 个日程时间重叠");
  const events = () =>
    query<Event[]>(page, "schedule.events.list", {
      from: at(TOMORROW, "00:00"),
      to: at(day(2), "00:00"),
    });
  await expect
    .poll(async () => (await events()).map((e) => [e.title, e.startAt, e.endAt]))
    .toEqual([["看牙医", at(TOMORROW, "14:00"), at(TOMORROW, "15:00")]]);

  // Edit: rename and move it to the evening; the conflict goes away.
  await expect(editor.getByText("日程", { exact: true })).toBeVisible();
  await editor.getByTestId("schedule-event-title").fill("复诊");
  await editor.getByTestId("schedule-event-start").fill(`${TOMORROW}T20:00`);
  await editor.getByTestId("schedule-event-end").fill(`${TOMORROW}T21:00`);
  await editor.getByTestId("schedule-event-save").click();
  await expect(page.getByTestId("schedule-event").filter({ hasText: "复诊" })).toBeVisible();
  await expect(page.getByTestId("schedule-conflicts")).toHaveText("");
  await expect
    .poll(async () => (await events()).map((e) => [e.title, e.startAt]))
    .toEqual([["复诊", at(TOMORROW, "20:00")]]);

  await editor.getByTestId("schedule-event-delete").click();
  await expect(page.getByTestId("schedule-event")).toHaveCount(0);
  await expect.poll(async () => (await events()).length).toBe(0);
});

test("4 — deadlines and milestones are read-only markers that open their task or project", async ({
  page,
}) => {
  await page.goto(`/schedule?view=day&date=${TODAY}`);
  const deadline = page.getByTestId("schedule-deadline").filter({ hasText: "交房租" });
  await expect(deadline).toContainText("截止：交房租");
  await expect(deadline).toContainText("18:00");
  const milestone = page.getByTestId("schedule-milestone");
  await expect(milestone).toContainText("官网改版 · 上线");
  // Markers have no resize handles.
  await expect(deadline.getByLabel("调整结束日期")).toHaveCount(0);

  await deadline.click();
  await expect(page).toHaveURL(new RegExp(`task=${ids.due}`));
  await expect(page.getByRole("complementary", { name: "任务详情" })).toBeVisible();
  await page.goto(`/schedule?view=day&date=${TODAY}`);
  await page.getByTestId("schedule-milestone").click();
  await expect(page).toHaveURL(new RegExp(`/projects/${ids.project}`));
});

test("5 — layers are toggled and saved per user", async ({ page }) => {
  await page.goto(`/schedule?view=day&date=${TODAY}`);
  await expect(page.getByTestId("schedule-deadline")).toHaveCount(1);
  const toggle = page.getByTestId("schedule-layer-deadlines");
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await expect(page.getByTestId("schedule-deadline")).toHaveCount(0);
  await expect(page.getByTestId("schedule-milestone")).toHaveCount(1);
  await expect
    .poll(
      async () =>
        (await query<{ calendarLayers: string[] | null }>(page, "settings.get")).calendarLayers,
    )
    .toEqual(["blocks", "events", "milestones"]);
  await page.reload();
  await expect(page.getByTestId("schedule-milestone")).toHaveCount(1);
  await expect(page.getByTestId("schedule-deadline")).toHaveCount(0);
  await page.getByTestId("schedule-layer-deadlines").click();
  await expect(page.getByTestId("schedule-deadline")).toHaveCount(1);
  await expect
    .poll(
      async () =>
        (await query<{ calendarLayers: string[] | null }>(page, "settings.get")).calendarLayers,
    )
    .toBeNull();
});

test("6 — the dashboard lists today's plan, deadlines and milestones", async ({ page }) => {
  await page.goto("/");
  const agenda = page.getByTestId("today-agenda");
  await expect(agenda).toContainText("今天的日程");
  const rows = agenda.getByTestId("today-agenda-item");
  await expect(rows).toHaveCount(3);
  // All-day rows first, then by time.
  await expect(rows.nth(2)).toContainText("18:00");
  await expect(rows.nth(2)).toContainText("交房租");
  await expect(rows.filter({ hasText: "写季度总结" })).toContainText("全天");
  await expect(rows.filter({ hasText: "上线" })).toContainText("里程碑");
  await rows.filter({ hasText: "交房租" }).click();
  await expect(page).toHaveURL(/\/schedule\?view=day&task=/);
});

test("6b — the sidebar has no separate 「日历」 entry; /calendar opens the planner", async ({
  page,
}) => {
  await page.goto("/");
  const nav = page.getByRole("navigation", { name: "主导航" });
  await expect(nav.getByRole("link", { name: "日程规划" })).toBeVisible();
  await expect(nav.getByRole("link", { name: "日历", exact: true })).toHaveCount(0);
  await page.goto("/calendar");
  await expect(page).toHaveURL(/\/schedule$/);
  await expect(page.getByTestId("schedule-planner")).toBeVisible();
});

test("7 — another user sees none of it; the planner fits a phone", async ({
  browser,
}, testInfo) => {
  const other = await browser.newContext({
    baseURL: testInfo.project.use.baseURL,
    storageState: { cookies: [], origins: [] },
    locale: "zh-CN",
  });
  const page = await other.newPage();
  await register(page, { name: "旁人", email: uniqueEmail() });
  expect(await blocks(page)).toEqual([]);
  expect(await query(page, "schedule.pending")).toEqual([]);
  expect(await query(page, "schedule.markers", { from: TODAY, to: TODAY })).toEqual({
    deadlines: [],
    milestones: [],
  });
  const steal = await page.request.post("/api/trpc/schedule.setStatus", {
    data: { json: { id: ids.later, status: "done" } },
  });
  expect(steal.ok()).toBe(false);
  await other.close();

  const phone = await browser.newContext({
    ...devices["Pixel 7"],
    baseURL: testInfo.project.use.baseURL,
    storageState: account,
    locale: "zh-CN",
  });
  const mobile = await phone.newPage();
  await mobile.goto(`/schedule?view=day&date=${TODAY}`);
  await expect(mobile.getByTestId("schedule-layers")).toBeVisible();
  await expect(mobile.getByTestId("schedule-milestone")).toBeVisible();
  expect(
    await mobile.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
  ).toBe(true);
  await phone.close();
});
