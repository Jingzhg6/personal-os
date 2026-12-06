# 0030 — V4: matrix subtasks and project filter, Gantt overdue marks, 钞汇

Status: accepted (2026-12, branch `v4-view-tweaks`, migration `0019_fx_cash_spot`, additive).
Supersedes the matrix project view of [0029](./0029-v3-projects-and-investments.md).

## Eisenhower matrix: subtasks fold into their parent

- The matrix still loads open tasks **and** subtasks (one query, the same rows as every view).
  `foldSubtasks` (domain, pure) splits them: a task whose parent is also loaded becomes a row
  inside the parent's card, at any depth; every other task is a card. So a subtask whose parent
  is closed or filtered out keeps its own card with the 「属于「父任务」」 hint, as before.
- The card's subtask counter (完成/总数) becomes a toggle; the list is collapsed by default and
  the expanded state is per page visit (not stored).
- A card's quadrant is its own flags. Subtasks keep their own flags: dragging the parent never
  changes them, and a subtask that has its own quadrant, different from the parent's, shows 「自身：<象限>」
  (an unsorted subtask simply follows its parent). Subtask rows
  can be completed and opened (detail panel) from the card; they are not dragged on their own.

## Project filter instead of the project matrix view

- The V3 `?view=projects` switch and its component are removed; an old link simply shows the
  task matrix. No data was involved (it was a grouping of the same tasks).
- The existing 项目 filter (URL `project=` with several ids, plus `none`) is now a dedicated
  menu in the shared `FilterBar`, used by 全部任务 and the matrix (and every other view that
  shows the bar): the chip names the chosen projects, open projects are listed first and
  finished ones under 已结束的项目, a search box appears for long lists, and one action clears
  it. The server query is unchanged (a subtask matches through its parent's project).

## Gantt: overdue marks

- A task row whose task (or, for a recurring series, any shown instance) is past its due date
  and not closed shows a red 「逾期」 badge before its name (`isTaskOverdue`). A project group
  past its target date and still planned / active / paused shows the same badge
  (`isProjectOverdue`). The badge carries the date in its accessible name / tooltip. The bar's
  existing overdue colouring is unchanged.

## 钞汇 (foreign currency at a bank)

The owner buys and sells foreign currency at their bank to profit from rate moves. Chosen with
the owner: record each trade and compute the figures (not only the current holding).

- `finance_fx_positions`: one row per user × bank (a `finance_providers` row) × currency ×
  钞/汇 (`cash` = 现钞, `spot` = 现汇) × quote currency (what it is paid with, e.g. CNY); holds
  the current rate entered by hand and its date. Created by the first trade for that key.
- `finance_fx_trades`: buy / sell, date, foreign amount, rate (quote units per 1 foreign unit),
  fee in the quote currency, notes. Composite FKs (id, user_id) keep rows within one user; a
  bank with positions cannot be deleted (archive it); deleting a position deletes its trades.
- Figures reuse the investments replay (average cost, exact decimals): holding, average cost
  rate, cost basis, realised P/L (sell proceeds − fee − average cost of the units sold), market
  value and unrealised P/L only when a current rate is entered. A write that would sell more than
  was held at that date is rolled back, as for investments.
- Shown inside each bank's card on 账户 (`/finance/accounts`). Totals are per quote currency,
  never mixed. 钞汇 is **not** added to net worth: balances there come from snapshots, and the
  same money is often also a bank account balance, so adding it would double-count.
- Included in the JSON export (`finance.fxPositions`, `finance.fxTrades`).
- No rates are fetched. Bank boards quote per 100 units; the form says to divide by 100.
