import { expect, test, type BrowserContext } from "@playwright/test";

import { register, uniqueEmail } from "./helpers";
import { day, mutate } from "./screenshots/support";

/*
 * V4 view tweaks (ADR 0030), for one fresh user: subtasks folded into their parent in the
 * matrix, the multi-select project filter in the task list and the matrix (the project matrix
 * view is gone), overdue markers in the Gantt chart, and 钞汇 under a bank.
 */

test.describe.configure({ mode: "serial" });

let account: Awaited<ReturnType<BrowserContext["storageState"]>>;

test.beforeAll(async ({ browser }, testInfo) => {
  const context = await browser.newContext({
    baseURL: testInfo.project.use.baseURL,
    locale: "zh-CN",
  });
  const page = await context.newPage();
  await register(page, { name: "四号", email: uniqueEmail() });
  await mutate(page, "settings.update", { timeZone: "UTC" });
  await mutate(page, "finance.setBaseCurrency", { baseCurrency: "CNY" });
  const project = (name: string, extra: Record<string, unknown> = {}) =>
    mutate<{ id: string }>(page, "projects.create", { name, status: "active", ...extra });
  const site = await project("网站改版", { startDate: day(-20), targetDate: day(-2) });
  const french = await project("法语学习");
  await project("搬家");
  const task = (input: Record<string, unknown>) =>
    mutate<{ id: string }>(page, "tasks.create", input);
  const design = await task({
    title: "设计稿",
    projectId: site.id,
    startDate: day(-10),
    dueDate: day(-3),
    isUrgent: true,
    isImportant: true,
  });
  await task({ title: "首页", parentTaskId: design.id, dueDate: day(-4) });
  await task({ title: "详情页", parentTaskId: design.id, isUrgent: false, isImportant: true });
  await task({ title: "背单词", projectId: french.id, isUrgent: false, isImportant: true });
  await task({ title: "买菜", isUrgent: true, isImportant: false });
  await task({ title: "上线", projectId: site.id, startDate: day(1), dueDate: day(5) });
  await mutate(page, "finance.providers.create", { name: "中国银行", providerType: "bank" });
  account = await context.storageState();
  await context.close();
});

test.use({ storageState: async ({}, provide) => provide(account) });

test("1 — the matrix folds subtasks into their parent, expandable", async ({ page }) => {
  await page.goto("/tasks/matrix");
  const cards = page.getByTestId("matrix-card");
  await expect(cards.filter({ hasText: "设计稿" })).toBeVisible();
  await expect(cards.filter({ hasText: "首页" })).toHaveCount(0);
  await expect(cards.filter({ hasText: "详情页" })).toHaveCount(0);
  const design = cards.filter({ hasText: "设计稿" });
  await design.getByTestId("card-subtasks-toggle").click();
  await expect(design.getByTestId("matrix-subtask")).toHaveCount(2);
  // A subtask with its own flags says where it would sit on its own.
  await expect(design.getByTestId("matrix-subtask").filter({ hasText: "详情页" })).toContainText(
    "自身：重要不紧急",
  );
  // The V3 project view switch is gone.
  await expect(page.getByTestId("matrix-view-projects")).toHaveCount(0);
});

test("2 — several projects can be chosen in the task list and the matrix", async ({ page }) => {
  await page.goto("/tasks");
  const filter = page.getByTestId("filter-project");
  await filter.click();
  await page.getByRole("menuitemcheckbox", { name: "网站改版" }).click();
  await page.getByRole("menuitemcheckbox", { name: "法语学习" }).click();
  await expect(filter).toContainText("项目：网站改版、法语学习");
  const rows = page.getByTestId("task-row");
  await expect(rows.filter({ hasText: "背单词" })).toBeVisible();
  await expect(rows.filter({ hasText: "设计稿" })).toBeVisible();
  await expect(rows.filter({ hasText: "买菜" })).toHaveCount(0);
  await expect(page).toHaveURL(/project=/);

  // The same filter, kept in the URL, works in the matrix.
  const search = new URL(page.url()).search;
  await page.goto(`/tasks/matrix${search}`);
  const cards = page.getByTestId("matrix-card");
  await expect(cards.filter({ hasText: "背单词" })).toBeVisible();
  await expect(cards.filter({ hasText: "设计稿" })).toBeVisible();
  await expect(cards.filter({ hasText: "买菜" })).toHaveCount(0);
  await page.getByTestId("filter-project").click();
  await page.getByRole("button", { name: "清除项目筛选" }).click();
  await expect(cards.filter({ hasText: "买菜" })).toBeVisible();
});

test("3 — the Gantt chart flags overdue unfinished projects and tasks", async ({ page }) => {
  await page.goto("/projects/gantt");
  const group = page.getByTestId("gantt-group").filter({ hasText: "网站改版" });
  await expect(group.getByTestId("gantt-overdue")).toBeVisible();
  await expect(group.getByTestId("gantt-overdue")).toHaveText("逾期");
  const row = (title: string) => page.getByTestId("gantt-row").filter({ hasText: title });
  await expect(row("设计稿").getByTestId("gantt-overdue")).toBeVisible();
  await expect(row("上线").getByTestId("gantt-overdue")).toHaveCount(0);
});

test("4 — 钞汇: record buys and sells under a bank and see holding and profit", async ({
  page,
}) => {
  await page.goto("/finance/accounts");
  const bank = page.getByTestId("provider-card").filter({ hasText: "中国银行" });
  const section = bank.getByTestId("fx-section");
  await expect(section).toContainText("还没有钞汇记录");

  const record = async (values: { kind?: string; amount: string; rate: string; fee?: string }) => {
    const form = page.getByTestId("fx-trade-form");
    await expect(form).toBeVisible();
    if (values.kind) await form.getByLabel("类型").selectOption({ label: values.kind });
    await form.getByLabel(/外币金额/).fill(values.amount);
    await form.getByLabel(/汇率（1/).fill(values.rate);
    if (values.fee) await form.getByLabel(/手续费/).fill(values.fee);
    await form.getByRole("button", { name: "记录" }).click();
    await expect(form).toBeHidden();
  };

  await section.getByTestId("fx-trade-new").click();
  const form = page.getByTestId("fx-trade-form");
  await form.getByLabel("外币币种").fill("USD");
  await form.getByLabel("钞 / 汇").selectOption({ label: "现汇" });
  await expect(form.getByLabel("付款 / 收款币种")).toHaveValue("CNY");
  await record({ amount: "1000", rate: "7.1" });

  const position = section.getByTestId("fx-position").filter({ hasText: "USD" });
  await expect(position).toContainText("现汇");
  await position.getByTestId("fx-position-toggle").click();
  await position.getByTestId("fx-trade-add").click();
  await record({ kind: "卖出", amount: "400", rate: "7.2", fee: "4" });
  await expect(position.getByTestId("fx-units")).toContainText("600.00");
  // 400 × 7.2 − 4 − 400 × 7.1
  await expect(position.getByTestId("fx-realized")).toContainText("36.00");

  await position.getByTestId("fx-rate-edit").click();
  const rateForm = page.getByTestId("fx-rate-form");
  await rateForm.getByLabel(/汇率（1/).fill("7.3");
  await rateForm.getByRole("button", { name: "保存" }).click();
  await expect(rateForm).toBeHidden();
  // 600 × 7.3 − 600 × 7.1
  await expect(position.getByTestId("fx-unrealized")).toContainText("120.00");

  // Selling more than is held is refused and changes nothing.
  await position.getByTestId("fx-trade-add").click();
  const sellForm = page.getByTestId("fx-trade-form");
  await sellForm.getByLabel("类型").selectOption({ label: "卖出" });
  await sellForm.getByLabel(/外币金额/).fill("5000");
  await sellForm.getByLabel(/汇率（1/).fill("7.3");
  await sellForm.getByRole("button", { name: "记录" }).click();
  await expect(page.getByText("卖出数量超过了当时持有的数量。")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(position.getByTestId("fx-units")).toContainText("600.00");
});
