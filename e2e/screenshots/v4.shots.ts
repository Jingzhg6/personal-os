import { devices, expect, test, type Page } from "@playwright/test";

import { day, mutate, query, registerDemoUser, shot } from "./support";

const OUT = "docs/screenshots/v4";

test.use({ storageState: { cookies: [], origins: [] }, locale: "zh-CN", colorScheme: "light" });

/* V4 (ADR 0030): demo data made through the app's own API, then the real pages captured. */

type Created = { id: string };

async function seed(page: Page) {
  await mutate(page, "settings.update", { timeZone: "UTC" });
  await mutate(page, "finance.setBaseCurrency", { baseCurrency: "CNY" });
  const areas = await query<{ id: string; systemKey: string | null }[]>(page, "areas.list");
  const work = areas.find((a) => a.systemKey === "work")!.id;
  const project = (name: string, extra: Record<string, unknown> = {}) =>
    mutate<Created>(page, "projects.create", { name, areaId: work, status: "active", ...extra });
  const task = (input: Record<string, unknown>) => mutate<Created>(page, "tasks.create", input);

  const site = await project("官网改版", { startDate: day(-25), targetDate: day(-3) });
  const job = await project("求职准备", { targetDate: day(30) });
  const french = await project("法语 B2", { color: "violet" });
  await project("搬家", { status: "completed" });

  const design = await task({
    title: "交互设计",
    projectId: site.id,
    startDate: day(-12),
    dueDate: day(-4),
    isUrgent: true,
    isImportant: true,
  });
  await task({ title: "首页", parentTaskId: design.id, startDate: day(-12), dueDate: day(-8) });
  await task({
    title: "产品详情页",
    parentTaskId: design.id,
    startDate: day(-7),
    dueDate: day(-2),
    isUrgent: false,
    isImportant: true,
  });
  await task({ title: "移动端适配", parentTaskId: design.id, dueDate: day(2) });
  await task({
    title: "前端开发",
    projectId: site.id,
    startDate: day(-3),
    dueDate: day(8),
    isUrgent: false,
    isImportant: true,
  });
  const copy = await task({
    title: "文案定稿",
    projectId: site.id,
    startDate: day(-10),
    dueDate: day(-6),
    isUrgent: true,
    isImportant: false,
  });
  await mutate(page, "tasks.complete", { id: copy.id });
  const resume = await task({
    title: "更新简历",
    projectId: job.id,
    startDate: day(-1),
    dueDate: day(4),
    isUrgent: true,
    isImportant: true,
  });
  await task({ title: "补充项目经历", parentTaskId: resume.id, dueDate: day(2) });
  await task({
    title: "整理作品集",
    projectId: job.id,
    startDate: day(3),
    dueDate: day(12),
    isUrgent: false,
    isImportant: true,
  });
  await task({
    title: "背单词 30 个",
    projectId: french.id,
    dueDate: day(-1),
    isUrgent: true,
    isImportant: true,
  });
  await task({ title: "听力练习", projectId: french.id, isUrgent: false, isImportant: true });
  await task({ title: "交水电费", isUrgent: true, isImportant: false, dueDate: day(1) });
  await task({ title: "整理照片", isUrgent: false, isImportant: false });

  // 钞汇 at a bank: dollars as 现汇 (bought twice, partly sold), euros as 现钞.
  const bank = await mutate<Created>(page, "finance.providers.create", {
    name: "中国银行",
    providerType: "bank",
    country: "CN",
  });
  await mutate(page, "finance.accounts.create", {
    providerId: bank.id,
    name: "活期",
    kind: "asset",
    accountType: "current",
    assetCategory: "bank_deposit",
    currency: "CNY",
  });
  const fx = (input: Record<string, unknown>) =>
    mutate(page, "finance.fx.trades.create", {
      providerId: bank.id,
      quoteCurrency: "CNY",
      ...input,
    });
  await fx({
    currency: "USD",
    cashType: "spot",
    kind: "buy",
    tradeDate: day(-60),
    amount: "5000",
    rate: "7.12",
  });
  await fx({
    currency: "USD",
    cashType: "spot",
    kind: "buy",
    tradeDate: day(-30),
    amount: "3000",
    rate: "7.18",
    fee: "15",
  });
  await fx({
    currency: "USD",
    cashType: "spot",
    kind: "sell",
    tradeDate: day(-5),
    amount: "2000",
    rate: "7.26",
    fee: "10",
  });
  await fx({
    currency: "EUR",
    cashType: "cash",
    kind: "buy",
    tradeDate: day(-20),
    amount: "800",
    rate: "7.65",
  });
  const book = await query<{ positions: { id: string; currency: string }[] }>(
    page,
    "finance.fx.book",
  );
  for (const position of book.positions)
    await mutate(page, "finance.fx.positions.setRate", {
      id: position.id,
      rate: position.currency === "USD" ? "7.24" : "7.58",
      rateDate: day(0),
    });
  return { site: site.id, job: job.id, french: french.id };
}

test("V4", async ({ page, browser }, testInfo) => {
  await registerDemoUser(page);
  const ids = await seed(page);

  // 1. Matrix: subtasks folded into their parent; one card expanded.
  await page.goto("/tasks/matrix");
  const design = page.getByTestId("matrix-card").filter({ hasText: "交互设计" });
  await design.getByTestId("card-subtasks-toggle").click();
  await expect(design.getByTestId("matrix-subtask")).toHaveCount(3);
  await shot(page, `${OUT}/01-matrix-subtasks.png`);

  // 2. Task list with two projects chosen, menu open.
  await page.goto(`/tasks?project=${ids.site},${ids.french}`);
  await page.getByTestId("filter-project").click();
  await expect(page.getByRole("menuitemcheckbox", { name: "求职准备" })).toBeVisible();
  await shot(page, `${OUT}/02-tasks-project-filter.png`);

  // 3. The matrix with the same project filter.
  await page.goto(`/tasks/matrix?project=${ids.site},${ids.job}`);
  await expect(page.getByTestId("matrix-card").first()).toBeVisible();
  await shot(page, `${OUT}/03-matrix-project-filter.png`);

  // 4. Gantt with overdue marks.
  await page.goto("/projects/gantt");
  await expect(page.getByTestId("gantt-overdue").first()).toBeVisible();
  await shot(page, `${OUT}/04-gantt-overdue.png`);

  // 5. 钞汇 in the bank card, one position expanded.
  await page.goto("/finance/accounts");
  const usd = page.getByTestId("fx-position").filter({ hasText: "USD" });
  await usd.getByTestId("fx-position-toggle").click();
  await expect(usd.getByTestId("fx-trade")).toHaveCount(3);
  await shot(page, `${OUT}/05-fx-positions.png`, { fullPage: true });

  // 6. The trade form.
  await usd.getByTestId("fx-trade-add").click();
  const form = page.getByTestId("fx-trade-form");
  await form.getByLabel("类型").selectOption({ label: "卖出" });
  await form.getByLabel(/外币金额/).fill("1000");
  await form.getByLabel(/汇率（1/).fill("7.25");
  await expect(form.getByTestId("fx-trade-total")).toBeVisible();
  await shot(page, `${OUT}/06-fx-trade-form.png`);
  await page.keyboard.press("Escape");

  // 7–8. Phone: matrix with folded subtasks, and 钞汇.
  const phone = await browser.newContext({
    ...devices["Pixel 7"],
    baseURL: testInfo.project.use.baseURL,
    storageState: await page.context().storageState(),
    locale: "zh-CN",
    colorScheme: "light",
  });
  const mobile = await phone.newPage();
  await mobile.goto("/tasks/matrix");
  const card = mobile.getByTestId("matrix-card").filter({ hasText: "交互设计" });
  await card.getByTestId("card-subtasks-toggle").click();
  await expect(card.getByTestId("matrix-subtask").first()).toBeVisible();
  expect(
    await mobile.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
  ).toBe(true);
  await shot(mobile, `${OUT}/07-mobile-matrix.png`);
  await mobile.goto("/finance/accounts");
  await expect(mobile.getByTestId("fx-position").first()).toBeVisible();
  expect(
    await mobile.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
  ).toBe(true);
  await shot(mobile, `${OUT}/08-mobile-fx.png`, { fullPage: true });
  await phone.close();
});
