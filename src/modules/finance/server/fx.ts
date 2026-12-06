import { and, asc, eq } from "drizzle-orm";
import type { z } from "zod";

import type { DbExecutor } from "@/shared/db/types";
import { DomainError } from "@/shared/lib/errors";

import { financeFxPositions, financeFxTrades, financeProviders } from "../db";
import {
  amountProblem,
  computeFxBook,
  dec,
  isCurrencyCode,
  rateProblem,
  replayFx,
  toFixed,
  currencyPrecision,
  type createFxTradeInput,
  type FxBook,
  type FxCashType,
  type FxPositionRecord,
  type FxTradeKind,
  type FxTradeRecord,
  type setFxRateInput,
  type updateFxTradeInput,
} from "../domain";

/*
 * 钞汇 (V4, ADR 0030): foreign-currency positions at a bank and their buy / sell trades, every
 * query scoped to the user. A position is created by its first trade; a write that would sell
 * more than was held at the time is rolled back.
 */

type PositionRow = typeof financeFxPositions.$inferSelect;
type TradeRow = typeof financeFxTrades.$inferSelect;

/** "12.50000000" → "12.5" */
const trimZeros = (value: string) =>
  value.includes(".") ? value.replace(/0+$/, "").replace(/\.$/, "") : value;
const optional = (value: string | null | undefined) =>
  value === undefined ? undefined : value === null || value.trim() === "" ? null : value.trim();

const positionRecord = (r: PositionRow): FxPositionRecord => ({
  id: r.id,
  providerId: r.providerId,
  currency: r.currencyCode,
  cashType: r.cashType as FxCashType,
  quoteCurrency: r.quoteCurrency,
  currentRate: r.currentRate === null ? null : trimZeros(r.currentRate),
  rateDate: r.rateDate,
  notes: r.notes,
});

function tradeRecord(r: TradeRow, quoteCurrency: string): FxTradeRecord {
  return {
    id: r.id,
    positionId: r.positionId,
    kind: r.kind as FxTradeKind,
    tradeDate: r.tradeDate,
    amount: trimZeros(r.amount),
    rate: trimZeros(r.rate),
    fee: toFixed(dec(r.fee), currencyPrecision(quoteCurrency)),
    notes: r.notes,
    createdAt: r.createdAt,
  };
}

export async function getFxBook(db: DbExecutor, userId: string): Promise<FxBook> {
  const [positions, trades] = await Promise.all([
    db
      .select()
      .from(financeFxPositions)
      .where(eq(financeFxPositions.userId, userId))
      .orderBy(
        asc(financeFxPositions.currencyCode),
        asc(financeFxPositions.cashType),
        asc(financeFxPositions.id),
      ),
    db.select().from(financeFxTrades).where(eq(financeFxTrades.userId, userId)),
  ]);
  const quoteOf = new Map(positions.map((p) => [p.id, p.quoteCurrency]));
  return computeFxBook(
    positions.map(positionRecord),
    trades.map((t) => tradeRecord(t, quoteOf.get(t.positionId)!)),
  );
}

async function ownedPosition(db: DbExecutor, userId: string, id: string) {
  const [row] = await db
    .select()
    .from(financeFxPositions)
    .where(and(eq(financeFxPositions.id, id), eq(financeFxPositions.userId, userId)));
  if (!row) throw new DomainError("not_found", "finance.fx_position_not_found");
  return row;
}

function checkValues(values: { amount: string; rate: string; fee: string }, quote: string) {
  const [whole = "", fraction = ""] = values.amount.split(".");
  if (!(Number(values.amount) > 0) || whole.replace(/^0+/, "").length > 15 || fraction.length > 8)
    throw new DomainError("invalid", "finance.invalid_quantity");
  if (rateProblem(values.rate)) throw new DomainError("invalid", "finance.invalid_rate");
  if (amountProblem(values.fee, quote)) throw new DomainError("invalid", "finance.invalid_amount");
}

/** Re-checks a position after a write; selling more than was held rolls the write back. */
async function assertConsistent(db: DbExecutor, userId: string, position: PositionRow) {
  const rows = await db
    .select()
    .from(financeFxTrades)
    .where(and(eq(financeFxTrades.userId, userId), eq(financeFxTrades.positionId, position.id)));
  const { problem } = replayFx(rows.map((r) => tradeRecord(r, position.quoteCurrency)));
  if (problem) throw new DomainError("invalid", `finance.${problem}`);
}

export async function createFxTrade(
  db: DbExecutor,
  userId: string,
  input: z.infer<typeof createFxTradeInput>,
) {
  if (!isCurrencyCode(input.currency) || !isCurrencyCode(input.quoteCurrency))
    throw new DomainError("invalid", "finance.invalid_currency");
  return db.transaction(async (tx) => {
    const [provider] = await tx
      .select()
      .from(financeProviders)
      .where(and(eq(financeProviders.id, input.providerId), eq(financeProviders.userId, userId)));
    if (!provider) throw new DomainError("not_found", "finance.provider_not_found");
    if (provider.archivedAt) throw new DomainError("invalid", "finance.provider_archived");

    const values = {
      kind: input.kind,
      tradeDate: input.tradeDate,
      amount: input.amount,
      rate: input.rate,
      fee: optional(input.fee) ?? "0",
      notes: optional(input.notes) ?? null,
    };
    checkValues(values, input.quoteCurrency);

    const key = and(
      eq(financeFxPositions.userId, userId),
      eq(financeFxPositions.providerId, provider.id),
      eq(financeFxPositions.currencyCode, input.currency),
      eq(financeFxPositions.cashType, input.cashType),
      eq(financeFxPositions.quoteCurrency, input.quoteCurrency),
    );
    await tx
      .insert(financeFxPositions)
      .values({
        userId,
        providerId: provider.id,
        currencyCode: input.currency,
        cashType: input.cashType,
        quoteCurrency: input.quoteCurrency,
      })
      .onConflictDoNothing();
    const [position] = await tx.select().from(financeFxPositions).where(key);

    const [row] = await tx
      .insert(financeFxTrades)
      .values({ userId, positionId: position!.id, ...values })
      .returning();
    await assertConsistent(tx, userId, position!);
    return tradeRecord(row!, position!.quoteCurrency);
  });
}

async function ownedTrade(db: DbExecutor, userId: string, id: string) {
  const [row] = await db
    .select()
    .from(financeFxTrades)
    .where(and(eq(financeFxTrades.id, id), eq(financeFxTrades.userId, userId)));
  if (!row) throw new DomainError("not_found", "finance.transaction_not_found");
  return row;
}

export async function updateFxTrade(
  db: DbExecutor,
  userId: string,
  { id, patch }: z.infer<typeof updateFxTradeInput>,
) {
  return db.transaction(async (tx) => {
    const row = await ownedTrade(tx, userId, id);
    const position = await ownedPosition(tx, userId, row.positionId);
    const current = tradeRecord(row, position.quoteCurrency);
    const values = {
      kind: patch.kind ?? current.kind,
      tradeDate: patch.tradeDate ?? current.tradeDate,
      amount: patch.amount ?? current.amount,
      rate: patch.rate ?? current.rate,
      fee: patch.fee === undefined ? current.fee : (optional(patch.fee) ?? "0"),
      notes: patch.notes === undefined ? current.notes : (optional(patch.notes) ?? null),
    };
    checkValues(values, position.quoteCurrency);
    const [updated] = await tx
      .update(financeFxTrades)
      .set({ ...values, updatedAt: new Date() })
      .where(and(eq(financeFxTrades.id, id), eq(financeFxTrades.userId, userId)))
      .returning();
    await assertConsistent(tx, userId, position);
    return tradeRecord(updated!, position.quoteCurrency);
  });
}

export async function deleteFxTrade(db: DbExecutor, userId: string, id: string) {
  return db.transaction(async (tx) => {
    const row = await ownedTrade(tx, userId, id);
    const position = await ownedPosition(tx, userId, row.positionId);
    await tx
      .delete(financeFxTrades)
      .where(and(eq(financeFxTrades.id, id), eq(financeFxTrades.userId, userId)));
    // Removing a buy can leave a later sell without enough units.
    await assertConsistent(tx, userId, position);
  });
}

export async function setFxRate(
  db: DbExecutor,
  userId: string,
  input: z.infer<typeof setFxRateInput>,
) {
  await ownedPosition(db, userId, input.id);
  const rate = optional(input.rate) ?? null;
  if (rate !== null && rateProblem(rate)) throw new DomainError("invalid", "finance.invalid_rate");
  const [updated] = await db
    .update(financeFxPositions)
    .set({
      currentRate: rate,
      rateDate: rate === null ? null : (input.rateDate ?? null),
      updatedAt: new Date(),
    })
    .where(and(eq(financeFxPositions.id, input.id), eq(financeFxPositions.userId, userId)))
    .returning();
  return positionRecord(updated!);
}

/** Deletes a position with all its trades (the UI asks first). */
export async function deleteFxPosition(db: DbExecutor, userId: string, id: string) {
  await ownedPosition(db, userId, id);
  await db
    .delete(financeFxPositions)
    .where(and(eq(financeFxPositions.id, id), eq(financeFxPositions.userId, userId)));
}
