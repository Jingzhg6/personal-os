import { devices, expect, test, type Page } from "@playwright/test";

/** Scrolls the time grid to 08:00 (48 px an hour), so shots do not depend on the hour they run. */
const morning = (page: Page) =>
  page.getByTestId("schedule-grid").evaluate((el) => (el.scrollTop = 8 * 48));

import { day, mutate, registerDemoUser, shot } from "./support";

const OUT = "docs/screenshots/p2-calendar";

test.use({ storageState: { cookies: [], origins: [] }, locale: "zh-CN", colorScheme: "light" });

/* P2 calendar (ADR 0031): demo data made through the app's own API, then the real pages captured. */

type Created = { id: string };
const at = (offset: number, time: string) => `${day(offset)}T${time}:00.000Z`;

async function seed(page: Page) {
  await mutate(page, "settings.update", { timeZone: "UTC", weekStartsOn: 1 });
  const task = (input: Record<string, unknown>) => mutate<Created>(page, "tasks.create", input);
  const block = (taskId: string, startAt: string, endAt: string, allDay = false) =>
    mutate<Created>(page, "schedule.create", { taskId, startAt, endAt, allDay });
  const event = (title: string, startAt: string, endAt: string, allDay = false) =>
    mutate<Created>(page, "schedule.events.create", { title, startAt, endAt, allDay });

  const report = await task({ title: "写季度总结", isUrgent: true, isImportant: true });
  const french = await task({ title: "法语听力", isUrgent: false, isImportant: true });
  const gym = await task({ title: "健身", isUrgent: false, isImportant: true });
  const bills = await task({ title: "交水电费", isUrgent: true, isImportant: false });
  await task({ title: "整理作品集", isUrgent: false, isImportant: true, estimatedMinutes: 90 });

  // Yesterday: one done, one skipped, two still to mark (the tray).
  const done = await block(report.id, at(-1, "09:00"), at(-1, "11:00"));
  await mutate(page, "schedule.setStatus", { id: done.id, status: "done" });
  const skipped = await block(gym.id, at(-1, "18:00"), at(-1, "19:00"));
  await mutate(page, "schedule.setStatus", { id: skipped.id, status: "skipped" });
  await block(french.id, at(-1, "20:00"), at(-1, "20:45"));
  await block(bills.id, at(-2, "12:00"), at(-2, "12:30"));
  // Today and the next days.
  await block(report.id, at(0, "14:00"), at(0, "16:00"));
  await block(french.id, at(0, "20:00"), at(0, "20:45"));
  await block(gym.id, at(1, "18:00"), at(1, "19:00"));
  await block(report.id, at(2, "09:00"), at(2, "11:00"));
  await event("组会", at(0, "10:00"), at(0, "11:00"));
  await event("看牙医", at(1, "15:00"), at(1, "16:00"));
  await event("读书会", at(2, "10:30"), at(2, "11:30"));
  await event("团建", at(3, "00:00"), at(4, "00:00"), true);

  await task({ title: "提交报销", dueDate: day(0), dueTime: "18:00" });
  await task({ title: "续签合同", dueDate: day(2) });
  const project = await mutate<Created>(page, "projects.create", {
    name: "官网改版",
    status: "active",
  });
  await mutate(page, "projects.milestones.create", {
    projectId: project.id,
    name: "设计评审",
    dueDate: day(1),
  });
  await mutate(page, "projects.milestones.create", {
    projectId: project.id,
    name: "上线",
    dueDate: day(0),
  });
}

test("P2 calendar", async ({ page, browser }, testInfo) => {
  await registerDemoUser(page);
  await seed(page);

  // 1. Week view: blocks (done / skipped / planned), events, deadlines, milestones, the tray.
  await page.goto("/schedule");
  await expect(page.getByTestId("schedule-pending-item")).toHaveCount(2);
  await expect(page.getByTestId("schedule-event").first()).toBeVisible();
  await morning(page);
  await shot(page, `${OUT}/01-week-all-layers.png`);

  // 2. Yesterday: a done and a skipped block; the done one selected (status in the editor).
  await page.goto(`/schedule?view=day&date=${day(-1)}`);
  await morning(page);
  await page.getByTestId("schedule-block").filter({ hasText: "写季度总结" }).click();
  await expect(page.getByTestId("schedule-editor-planned")).toBeVisible();
  await page.getByTestId("schedule-editor").scrollIntoViewIfNeeded();
  await shot(page, `${OUT}/02-day-block-status.png`);

  await page.goto(`/schedule?view=day&date=${day(0)}`);
  await morning(page);

  // 3. A new event being written; it overlaps 写季度总结.
  await page.getByTestId("schedule-event-new").click();
  const editor = page.getByTestId("schedule-event-editor");
  await editor.getByTestId("schedule-event-title").fill("客户电话");
  await editor.getByTestId("schedule-event-start").fill(`${day(0)}T15:00`);
  await editor.getByTestId("schedule-event-end").fill(`${day(0)}T15:30`);
  await editor.getByTestId("schedule-event-save").click();
  await expect(page.getByTestId("schedule-conflicts")).not.toHaveText("");
  await shot(page, `${OUT}/03-day-event-conflict.png`);

  // 4. Month view with deadlines turned off.
  await page.goto("/schedule?view=month");
  await page.getByTestId("schedule-layer-deadlines").click();
  await expect(page.getByTestId("schedule-layer-deadlines")).toHaveAttribute(
    "aria-pressed",
    "false",
  );
  await shot(page, `${OUT}/04-month-layers.png`);
  await page.getByTestId("schedule-layer-deadlines").click();

  // 5. Dashboard: 今天的日程.
  await page.goto("/");
  await expect(page.getByTestId("today-agenda-item").first()).toBeVisible();
  await page.getByTestId("today-agenda").scrollIntoViewIfNeeded();
  await shot(page, `${OUT}/05-dashboard-today.png`);

  // 6–7. Phone: the planner (tray and day view) and the dashboard card.
  const phone = await browser.newContext({
    ...devices["Pixel 7"],
    baseURL: testInfo.project.use.baseURL,
    storageState: await page.context().storageState(),
    locale: "zh-CN",
    colorScheme: "light",
  });
  const mobile = await phone.newPage();
  await mobile.goto(`/schedule?view=day&date=${day(0)}`);
  await expect(mobile.getByTestId("schedule-pending")).toBeVisible();
  await morning(mobile);
  expect(
    await mobile.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
  ).toBe(true);
  await shot(mobile, `${OUT}/06-mobile-planner.png`, { fullPage: true });
  await mobile.goto("/");
  await mobile.getByTestId("today-agenda").scrollIntoViewIfNeeded();
  expect(
    await mobile.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
  ).toBe(true);
  await shot(mobile, `${OUT}/07-mobile-dashboard-today.png`);
  await phone.close();
});
