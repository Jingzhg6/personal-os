import { sql } from "drizzle-orm";
import {
  boolean,
  char,
  check,
  date,
  foreignKey,
  index,
  integer,
  numeric,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";

import { users } from "@/shared/auth/schema";
import { primaryId, sortKey, timestamps } from "@/shared/db/columns";

/*
 * Personal finance (M9.5, ADR 0019). Self-contained: depends only on users. Money and rates are
 * `numeric` (exact). Ownership is enforced by composite keys (id, user_id) — a row can only point
 * at rows of the same user — and a snapshot's key also carries the account's currency, so history
 * and its account can never disagree on the currency.
 */

const userId = () =>
  uuid("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" });

const currency = (column: string) => char(column, { length: 3 }).notNull();
const MONEY = { precision: 24, scale: 6 } as const;

/** The user's reporting currency (defaults to EUR; not hard-coded anywhere else). */
export const financeSettings = pgTable(
  "finance_settings",
  {
    userId: userId().primaryKey(),
    baseCurrency: currency("base_currency").default("EUR"),
    ...timestamps(),
  },
  (t) => [check("finance_settings_base_format", sql`${t.baseCurrency} ~ '^[A-Z]{3}$'`)],
);

/** Where money is held: a bank, an e-wallet, cash, a broker, … */
export const financeProviders = pgTable(
  "finance_providers",
  {
    id: primaryId(),
    userId: userId(),
    name: text("name").notNull(),
    providerType: text("provider_type").notNull(),
    country: text("country"),
    notes: text("notes"),
    sortKey: sortKey(),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    ...timestamps(),
  },
  (t) => [
    unique("finance_providers_id_user_uq").on(t.id, t.userId),
    index("finance_providers_user_idx").on(t.userId, t.sortKey),
    check("finance_providers_name_not_blank", sql`length(btrim(${t.name})) > 0`),
    check(
      "finance_providers_type_valid",
      sql`${t.providerType} in ('bank', 'ewallet', 'cash', 'broker', 'other')`,
    ),
  ],
);

/** One balance holder in one currency: an asset (has a category) or a liability (owed). */
export const financeAccounts = pgTable(
  "finance_accounts",
  {
    id: primaryId(),
    userId: userId(),
    providerId: uuid("provider_id").notNull(),
    name: text("name").notNull(),
    kind: text("kind").notNull(),
    accountType: text("account_type").notNull(),
    assetCategory: text("asset_category"),
    currencyCode: currency("currency_code"),
    includeInNetWorth: boolean("include_in_net_worth").notNull().default(true),
    notes: text("notes"),
    sortKey: sortKey(),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    /** Date-only: balances count up to and including this day once the account is archived. */
    closedOn: date("closed_on"),
    ...timestamps(),
  },
  (t) => [
    unique("finance_accounts_id_user_uq").on(t.id, t.userId),
    unique("finance_accounts_id_user_currency_uq").on(t.id, t.userId, t.currencyCode),
    // NO ACTION: an institution with accounts cannot be deleted (archive it instead).
    foreignKey({
      columns: [t.providerId, t.userId],
      foreignColumns: [financeProviders.id, financeProviders.userId],
      name: "finance_accounts_provider_fk",
    }),
    index("finance_accounts_provider_idx").on(t.providerId, t.sortKey),
    check("finance_accounts_name_not_blank", sql`length(btrim(${t.name})) > 0`),
    check("finance_accounts_kind_valid", sql`${t.kind} in ('asset', 'liability')`),
    check(
      "finance_accounts_type_valid",
      sql`${t.accountType} in ('current', 'savings', 'investment', 'ewallet', 'cash', 'credit_card', 'loan', 'other')`,
    ),
    check(
      "finance_accounts_category_shape",
      sql`(${t.kind} = 'asset' and ${t.assetCategory} in ('cash', 'bank_deposit', 'ewallet', 'savings', 'investment', 'other'))
       or (${t.kind} = 'liability' and ${t.assetCategory} is null)`,
    ),
    check("finance_accounts_currency_format", sql`${t.currencyCode} ~ '^[A-Z]{3}$'`),
    check(
      "finance_accounts_closed_only_archived",
      sql`${t.closedOn} is null or ${t.archivedAt} is not null`,
    ),
  ],
);

/**
 * The balance of one account on one date — immutable valuation data: the original amount and
 * currency, the base currency, the rate used and the converted value. No rate → no value
 * (unconverted), never an implicit 1. One snapshot per account and date; corrections bump
 * `revision`.
 */
export const financeSnapshots = pgTable(
  "finance_snapshots",
  {
    id: primaryId(),
    userId: userId(),
    accountId: uuid("account_id").notNull(),
    valuationDate: date("valuation_date").notNull(),
    /** Original currency; liabilities as the positive amount owed. */
    amount: numeric("amount", MONEY).notNull(),
    currencyCode: currency("currency_code"),
    baseCurrency: currency("base_currency"),
    fxRate: numeric("fx_rate", { precision: 20, scale: 10 }),
    fxSource: text("fx_source"),
    /** amount × fx_rate, rounded to the base currency's precision when recorded. */
    baseAmount: numeric("base_amount", MONEY),
    notes: text("notes"),
    revision: integer("revision").notNull().default(1),
    ...timestamps(),
  },
  (t) => [
    unique("finance_snapshots_account_date_uq").on(t.accountId, t.valuationDate),
    // Same user and same currency as the account; NO ACTION keeps history from being orphaned
    // and an account's currency from changing under it.
    foreignKey({
      columns: [t.accountId, t.userId, t.currencyCode],
      foreignColumns: [financeAccounts.id, financeAccounts.userId, financeAccounts.currencyCode],
      name: "finance_snapshots_account_fk",
    }),
    index("finance_snapshots_user_date_idx").on(t.userId, t.valuationDate),
    check("finance_snapshots_amount_nonnegative", sql`${t.amount} >= 0`),
    check("finance_snapshots_rate_positive", sql`${t.fxRate} is null or ${t.fxRate} > 0`),
    check(
      "finance_snapshots_valuation_shape",
      sql`(${t.fxRate} is null and ${t.fxSource} is null and ${t.baseAmount} is null)
       or (${t.fxRate} is not null and ${t.fxSource} in ('identity', 'manual') and ${t.baseAmount} is not null)`,
    ),
    check(
      "finance_snapshots_identity_rate",
      sql`${t.currencyCode} <> ${t.baseCurrency} or (${t.fxRate} = 1 and ${t.fxSource} = 'identity')`,
    ),
    check("finance_snapshots_base_format", sql`${t.baseCurrency} ~ '^[A-Z]{3}$'`),
    check("finance_snapshots_revision_positive", sql`${t.revision} >= 1`),
  ],
);

/**
 * The last rate the user entered per currency — only to pre-fill the next snapshot. Snapshots copy
 * their rate; changing a default never revalues history.
 */
export const financeFxDefaults = pgTable(
  "finance_fx_defaults",
  {
    userId: userId(),
    currencyCode: currency("currency_code"),
    baseCurrency: currency("base_currency"),
    rate: numeric("rate", { precision: 20, scale: 10 }).notNull(),
    ...timestamps(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.currencyCode, t.baseCurrency] }),
    check("finance_fx_defaults_rate_positive", sql`${t.rate} > 0`),
  ],
);

/**
 * Investment accounts (V3): a brokerage, a platform, a savings plan… Holdings and transactions
 * belong to one account, in the account's currency. `legacy` marks the account the V3 migration
 * made for each user's V2 records (one per currency); it is an ordinary account otherwise.
 */
export const financeInvestmentAccounts = pgTable(
  "finance_investment_accounts",
  {
    id: primaryId(),
    userId: userId(),
    name: text("name").notNull(),
    institution: text("institution"),
    /** brokerage · retirement · platform · crypto · other */
    accountType: text("account_type").notNull(),
    currencyCode: currency("currency_code"),
    notes: text("notes"),
    legacy: boolean("legacy").notNull().default(false),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    ...timestamps(),
  },
  (t) => [
    index("finance_investment_accounts_user_idx").on(t.userId),
    check(
      "finance_investment_accounts_type_valid",
      sql`${t.accountType} in ('brokerage', 'retirement', 'platform', 'crypto', 'other')`,
    ),
    check("finance_investment_accounts_currency_format", sql`${t.currencyCode} ~ '^[A-Z]{3}$'`),
  ],
);

/**
 * Investment holdings (V2 records, V3 holdings). What a holding is worth comes from its
 * transactions (units and average cost) and the price the user enters — or, for V2 records
 * without units, the value entered by hand. Nothing is estimated except "at cost", which is
 * always labelled. `cost_amount`, `purchase_date` and `quantity` are the V2 figures, kept as they
 * were; the V3 migration turned each into an opening transaction.
 */
export const financeInvestments = pgTable(
  "finance_investments",
  {
    id: primaryId(),
    userId: userId(),
    /** V3: the account it belongs to (set for every record by the migration). */
    accountId: uuid("account_id").references(() => financeInvestmentAccounts.id, {
      onDelete: "restrict",
    }),
    name: text("name").notNull(),
    /** stock · fund · etf · bond · crypto · other */
    kind: text("kind").notNull(),
    ticker: text("ticker"),
    /** V2: what was paid. Optional from V3 (cost comes from transactions). */
    costAmount: numeric("cost_amount", MONEY),
    currencyCode: currency("currency_code"),
    /** V2: when it was bought. Optional from V3. */
    purchaseDate: date("purchase_date"),
    /** V2: units bought (optional). */
    quantity: numeric("quantity", { precision: 24, scale: 8 }),
    /** A value entered by hand (V2 "current value"), used when there is no unit price. */
    currentValue: numeric("current_value", MONEY),
    /** V3: the latest price per unit, entered by the user, and the day it is from. */
    currentPrice: numeric("current_price", { precision: 24, scale: 8 }),
    priceDate: date("price_date"),
    notes: text("notes"),
    ...timestamps(),
  },
  (t) => [
    index("finance_investments_user_date_idx").on(t.userId, t.purchaseDate),
    index("finance_investments_account_idx").on(t.accountId),
    check(
      "finance_investments_kind_valid",
      sql`${t.kind} in ('stock', 'fund', 'etf', 'bond', 'crypto', 'other')`,
    ),
    check(
      "finance_investments_cost_nonnegative",
      sql`${t.costAmount} is null or ${t.costAmount} >= 0`,
    ),
    check(
      "finance_investments_value_nonnegative",
      sql`${t.currentValue} is null or ${t.currentValue} >= 0`,
    ),
    check("finance_investments_quantity_positive", sql`${t.quantity} is null or ${t.quantity} > 0`),
    check(
      "finance_investments_price_nonnegative",
      sql`${t.currentPrice} is null or ${t.currentPrice} >= 0`,
    ),
    check("finance_investments_currency_format", sql`${t.currencyCode} ~ '^[A-Z]{3}$'`),
  ],
);

/**
 * Investment transactions (V3), one row each. Holdings and account cash are computed from these.
 * `amount` is the gross amount (units × price for trades), `fee` is extra. `opening` rows were
 * made by the migration from V2 records: they set up a holding but do not move account cash.
 */
export const financeInvestmentTransactions = pgTable(
  "finance_investment_transactions",
  {
    id: primaryId(),
    userId: userId(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => financeInvestmentAccounts.id, { onDelete: "restrict" }),
    holdingId: uuid("holding_id").references(() => financeInvestments.id, { onDelete: "cascade" }),
    /** buy · sell · dividend · deposit · withdrawal · fee */
    kind: text("kind").notNull(),
    tradeDate: date("trade_date").notNull(),
    quantity: numeric("quantity", { precision: 24, scale: 8 }),
    unitPrice: numeric("unit_price", { precision: 24, scale: 8 }),
    amount: numeric("amount", MONEY).notNull(),
    fee: numeric("fee", MONEY).notNull().default("0"),
    currencyCode: currency("currency_code"),
    notes: text("notes"),
    opening: boolean("opening").notNull().default(false),
    ...timestamps(),
  },
  (t) => [
    index("finance_investment_transactions_account_idx").on(t.accountId, t.tradeDate),
    index("finance_investment_transactions_holding_idx").on(t.holdingId),
    check(
      "finance_investment_transactions_kind_valid",
      sql`${t.kind} in ('buy', 'sell', 'dividend', 'deposit', 'withdrawal', 'fee')`,
    ),
    check(
      "finance_investment_transactions_holding_fits_kind",
      sql`(${t.kind} not in ('buy', 'sell') or ${t.holdingId} is not null) and (${t.kind} not in ('deposit', 'withdrawal') or ${t.holdingId} is null)`,
    ),
    check(
      "finance_investment_transactions_sell_quantity",
      sql`${t.kind} <> 'sell' or ${t.quantity} > 0`,
    ),
    check("finance_investment_transactions_amount_nonnegative", sql`${t.amount} >= 0`),
    check("finance_investment_transactions_fee_nonnegative", sql`${t.fee} >= 0`),
    check(
      "finance_investment_transactions_quantity_positive",
      sql`${t.quantity} is null or ${t.quantity} > 0`,
    ),
    check("finance_investment_transactions_currency_format", sql`${t.currencyCode} ~ '^[A-Z]{3}$'`),
  ],
);

/**
 * Foreign currency held at a bank (V4, 钞汇): one position per bank, currency, 现钞 / 现汇 and the
 * currency it is bought with (the quote currency). Holdings, average cost and profit are computed
 * from its trades; the current rate is entered by hand (nothing is fetched).
 */
export const financeFxPositions = pgTable(
  "finance_fx_positions",
  {
    id: primaryId(),
    userId: userId(),
    providerId: uuid("provider_id").notNull(),
    currencyCode: currency("currency_code"),
    /** cash = 现钞 · spot = 现汇 */
    cashType: text("cash_type").notNull(),
    /** The currency paid and received (e.g. CNY); rates are quote units per 1 foreign unit. */
    quoteCurrency: currency("quote_currency"),
    currentRate: numeric("current_rate", { precision: 20, scale: 10 }),
    rateDate: date("rate_date"),
    notes: text("notes"),
    ...timestamps(),
  },
  (t) => [
    unique("finance_fx_positions_id_user_uq").on(t.id, t.userId),
    unique("finance_fx_positions_key_uq").on(
      t.userId,
      t.providerId,
      t.currencyCode,
      t.cashType,
      t.quoteCurrency,
    ),
    // NO ACTION: a bank with 钞汇 cannot be deleted (archive it instead).
    foreignKey({
      columns: [t.providerId, t.userId],
      foreignColumns: [financeProviders.id, financeProviders.userId],
      name: "finance_fx_positions_provider_fk",
    }),
    index("finance_fx_positions_provider_idx").on(t.providerId),
    check("finance_fx_positions_cash_type_valid", sql`${t.cashType} in ('cash', 'spot')`),
    check("finance_fx_positions_currency_format", sql`${t.currencyCode} ~ '^[A-Z]{3}$'`),
    check("finance_fx_positions_quote_format", sql`${t.quoteCurrency} ~ '^[A-Z]{3}$'`),
    check("finance_fx_positions_currencies_differ", sql`${t.currencyCode} <> ${t.quoteCurrency}`),
    check(
      "finance_fx_positions_rate_positive",
      sql`${t.currentRate} is null or ${t.currentRate} > 0`,
    ),
  ],
);

/** One foreign-currency buy or sell (V4): units of the foreign currency at a rate, plus a fee. */
export const financeFxTrades = pgTable(
  "finance_fx_trades",
  {
    id: primaryId(),
    userId: userId(),
    positionId: uuid("position_id").notNull(),
    /** buy · sell */
    kind: text("kind").notNull(),
    tradeDate: date("trade_date").notNull(),
    /** Foreign-currency units bought or sold. */
    amount: numeric("amount", { precision: 24, scale: 8 }).notNull(),
    /** Quote-currency units per 1 foreign unit. */
    rate: numeric("rate", { precision: 20, scale: 10 }).notNull(),
    /** In the quote currency. */
    fee: numeric("fee", MONEY).notNull().default("0"),
    notes: text("notes"),
    ...timestamps(),
  },
  (t) => [
    foreignKey({
      columns: [t.positionId, t.userId],
      foreignColumns: [financeFxPositions.id, financeFxPositions.userId],
      name: "finance_fx_trades_position_fk",
    }).onDelete("cascade"),
    index("finance_fx_trades_position_idx").on(t.positionId, t.tradeDate),
    check("finance_fx_trades_kind_valid", sql`${t.kind} in ('buy', 'sell')`),
    check("finance_fx_trades_amount_positive", sql`${t.amount} > 0`),
    check("finance_fx_trades_rate_positive", sql`${t.rate} > 0`),
    check("finance_fx_trades_fee_nonnegative", sql`${t.fee} >= 0`),
  ],
);
