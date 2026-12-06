import { z } from "zod";

import { add, dec, div, isZero, mul, round, sub, toFixed, ZERO, type Dec } from "./decimal";
import { replayHolding, type ReplayProblem, type TransactionRecord } from "./investments";

/*
 * 钞汇 (V4, ADR 0030): foreign currency bought and sold at a bank, as 现钞 (cash) or 现汇 (spot
 * exchange). A position is one bank × currency × 钞/汇 × quote currency (what it is paid with).
 * Everything is computed from its trades with exact decimals, average-cost method — the same
 * replay as investments, with the foreign units as "units" and the rate as the unit price:
 *
 *  - a buy adds units and cost (units × rate + fee);
 *  - a sell removes units at the average cost and realises (units × rate − fee − their cost);
 *  - market value = units × the current rate the user entered (nothing is fetched);
 *  - unrealised = market value − cost basis, only with a current rate.
 *
 * Rates are quote-currency units per 1 foreign unit (bank boards usually quote per 100).
 */

export const fxCashTypes = ["spot", "cash"] as const;
export type FxCashType = (typeof fxCashTypes)[number];

export const fxTradeKinds = ["buy", "sell"] as const;
export type FxTradeKind = (typeof fxTradeKinds)[number];

const decimal = z
  .string()
  .trim()
  .regex(/^\d+(\.\d+)?$/, { message: "Not a decimal" })
  .max(40);
const isoDate = z.iso.date();
const currencyCode = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z]{3}$/);
const notes = z.string().trim().max(500).nullable().optional();

const tradeFields = z.object({
  kind: z.enum(fxTradeKinds),
  tradeDate: isoDate,
  /** Foreign-currency units. */
  amount: decimal,
  /** Quote units per 1 foreign unit. */
  rate: decimal,
  /** In the quote currency. */
  fee: decimal.nullable().optional(),
  notes,
});

/** A trade names its position by bank, currency, 钞/汇 and quote currency (created on first use). */
export const createFxTradeInput = tradeFields
  .extend({
    providerId: z.uuid(),
    currency: currencyCode,
    cashType: z.enum(fxCashTypes),
    quoteCurrency: currencyCode,
  })
  .refine((v) => v.currency !== v.quoteCurrency, {
    message: "Currencies must differ",
    path: ["quoteCurrency"],
  });
export const updateFxTradeInput = z.object({ id: z.uuid(), patch: tradeFields.partial() });

export const setFxRateInput = z.object({
  id: z.uuid(),
  /** null clears the rate. */
  rate: decimal.nullable(),
  rateDate: isoDate.nullable().optional(),
});

/* ------------------------------------------------------------------------- computation */

export interface FxPositionRecord {
  id: string;
  providerId: string;
  currency: string;
  cashType: FxCashType;
  quoteCurrency: string;
  currentRate: string | null;
  rateDate: string | null;
  notes: string | null;
}

export interface FxTradeRecord {
  id: string;
  positionId: string;
  kind: FxTradeKind;
  tradeDate: string;
  amount: string;
  rate: string;
  fee: string;
  notes: string | null;
  createdAt: Date;
}

export interface FxPositionView extends FxPositionRecord {
  /** Foreign units held. */
  units: string;
  /** Average cost per foreign unit, in the quote currency; null with nothing held. */
  averageRate: string | null;
  /** Quote currency. */
  costBasis: string;
  marketValue: string | null;
  unrealized: string | null;
  realized: string;
  tradeCount: number;
}

export interface FxBook {
  positions: FxPositionView[];
  /** Newest first. */
  trades: FxTradeRecord[];
}

const UNIT_SCALE = 8;
const MONEY_SCALE = 6;
const RATE_SCALE = 10;
const fixed = (value: Dec, scale = MONEY_SCALE) => toFixed(round(value, scale), scale);

/** A trade as an investment transaction (units = foreign amount, price = rate). */
function asTransaction(trade: FxTradeRecord): TransactionRecord {
  return {
    id: trade.id,
    accountId: trade.positionId,
    holdingId: trade.positionId,
    kind: trade.kind,
    tradeDate: trade.tradeDate,
    quantity: trade.amount,
    unitPrice: trade.rate,
    amount: toFixed(mul(dec(trade.amount), dec(trade.rate))),
    fee: trade.fee,
    currency: "",
    notes: trade.notes,
    opening: false,
    createdAt: trade.createdAt,
  };
}

/** Replays one position's trades; `problem` is set when a sell exceeds what was held. */
export function replayFx(trades: readonly FxTradeRecord[]): {
  units: Dec;
  cost: Dec;
  realized: Dec;
  problem: ReplayProblem | null;
} {
  const r = replayHolding(trades.map(asTransaction));
  return { units: r.units ?? ZERO, cost: r.cost, realized: r.realized, problem: r.problem };
}

export function fxPositionView(
  position: FxPositionRecord,
  trades: readonly FxTradeRecord[],
): FxPositionView {
  const r = replayFx(trades);
  const value = position.currentRate === null ? null : mul(r.units, dec(position.currentRate));
  return {
    ...position,
    units: fixed(r.units, UNIT_SCALE),
    averageRate: isZero(r.units) ? null : fixed(div(r.cost, r.units, 14), RATE_SCALE),
    costBasis: fixed(r.cost),
    marketValue: value === null ? null : fixed(value),
    unrealized: value === null ? null : fixed(sub(value, r.cost)),
    realized: fixed(r.realized),
    tradeCount: trades.length,
  };
}

const chronological = (a: FxTradeRecord, b: FxTradeRecord) =>
  a.tradeDate.localeCompare(b.tradeDate) ||
  a.createdAt.getTime() - b.createdAt.getTime() ||
  a.id.localeCompare(b.id);

export function computeFxBook(
  positions: readonly FxPositionRecord[],
  trades: readonly FxTradeRecord[],
): FxBook {
  const byPosition = new Map<string, FxTradeRecord[]>();
  for (const trade of trades)
    byPosition.set(trade.positionId, [...(byPosition.get(trade.positionId) ?? []), trade]);
  return {
    positions: positions.map((p) => fxPositionView(p, byPosition.get(p.id) ?? [])),
    trades: [...trades].sort(chronological).reverse(),
  };
}

/** Sum of a figure over positions in one quote currency (null figures are skipped). */
export function sumFx(values: readonly (string | null)[]): string {
  return fixed(values.reduce<Dec>((total, v) => (v === null ? total : add(total, dec(v))), ZERO));
}
