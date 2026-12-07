"use client";

import { ChevronDown, ChevronRight, Pencil, Plus, Trash2 } from "lucide-react";
import { useFormatter, useNow, useTimeZone, useTranslations } from "next-intl";
import { useId, useState, type FormEvent } from "react";

import { cn } from "@/shared/lib/cn";
import { Badge } from "@/shared/ui/badge";
import { Button } from "@/shared/ui/button";
import { ConfirmDialog } from "@/shared/ui/confirm-dialog";
import { Dialog } from "@/shared/ui/dialog";
import { Input } from "@/shared/ui/input";
import { Label } from "@/shared/ui/label";
import { Select } from "@/shared/ui/select";

import {
  commonCurrencies,
  dec,
  fxCashTypes,
  fxTradeKinds,
  isCurrencyCode,
  isZero,
  mul,
  rateProblem,
  sumFx,
  todayIn,
  toFixed,
  type FinanceProvider,
  type FxCashType,
  type FxPositionView,
  type FxTradeKind,
  type FxTradeRecord,
} from "../domain";
import { useDay, useMoney } from "./format";
import { useFinanceActions, useFxBook } from "./use-finance";

const DECIMAL = /^\d+(\.\d+)?$/;

function useToday() {
  const timeZone = useTimeZone() ?? "UTC";
  const now = useNow({ updateInterval: 60_000 });
  return todayIn(timeZone, now);
}

/** Rates and foreign units: plain numbers, all significant decimals. */
function useNumber() {
  const format = useFormatter();
  return (value: string, maxDigits = 6) =>
    format.number(value as unknown as number, { maximumFractionDigits: maxDigits });
}

type TradeForm =
  | { mode: "new"; position?: FxPositionView }
  | { mode: "edit"; position: FxPositionView; trade: FxTradeRecord };

type Confirm =
  { kind: "position"; position: FxPositionView } | { kind: "trade"; trade: FxTradeRecord };

/**
 * 钞汇 inside a bank's card (V4): foreign currency held as 现钞 or 现汇, with holding, average
 * cost and profit computed from the recorded buys and sells. The current rate is entered by hand.
 */
export function FxSection({
  provider,
  baseCurrency,
}: {
  provider: FinanceProvider;
  baseCurrency: string;
}) {
  const t = useTranslations("finance.fx");
  const { data } = useFxBook();
  const actions = useFinanceActions();
  const [form, setForm] = useState<TradeForm | null>(null);
  const [rateFor, setRateFor] = useState<FxPositionView | null>(null);
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const archived = provider.archivedAt !== null;
  const positions = data?.positions.filter((p) => p.providerId === provider.id) ?? [];
  const positionOf = (id: string) => positions.find((p) => p.id === id);

  if (!data || (positions.length === 0 && (archived || provider.providerType !== "bank")))
    return null;

  function runConfirm() {
    if (!confirm) return;
    const done = { onSuccess: () => setConfirm(null) };
    if (confirm.kind === "position")
      actions.deleteFxPosition.mutate({ id: confirm.position.id }, done);
    else actions.deleteFxTrade.mutate({ id: confirm.trade.id }, done);
  }

  return (
    <section className="flex flex-col gap-2" data-testid="fx-section" aria-label={t("title")}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-sm font-semibold">{t("title")}</h3>
        <span className="text-xs text-muted-foreground">{t("subtitle")}</span>
      </div>
      {positions.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("empty")}</p>
      ) : (
        <ul className="flex flex-col divide-y divide-border rounded-md border border-border">
          {positions.map((position) => (
            <PositionRow
              key={position.id}
              position={position}
              trades={data.trades.filter((trade) => trade.positionId === position.id)}
              archived={archived}
              onTrade={() => setForm({ mode: "new", position })}
              onEditTrade={(trade) => setForm({ mode: "edit", position, trade })}
              onDeleteTrade={(trade) => setConfirm({ kind: "trade", trade })}
              onRate={() => setRateFor(position)}
              onDelete={() => setConfirm({ kind: "position", position })}
            />
          ))}
        </ul>
      )}
      {positions.length > 1 ? <FxTotals positions={positions} /> : null}
      {!archived ? (
        <Button
          variant="secondary"
          size="sm"
          className="w-fit"
          onClick={() => setForm({ mode: "new" })}
          data-testid="fx-trade-new"
        >
          <Plus aria-hidden />
          {t("newTrade")}
        </Button>
      ) : null}

      {form ? (
        <FxTradeDialog
          provider={provider}
          baseCurrency={baseCurrency}
          form={form}
          pending={actions.createFxTrade.isPending || actions.updateFxTrade.isPending}
          onClose={() => setForm(null)}
          onSubmit={(values) => {
            const done = { onSuccess: () => setForm(null) };
            if (form.mode === "edit")
              actions.updateFxTrade.mutate(
                {
                  id: form.trade.id,
                  patch: {
                    kind: values.kind,
                    tradeDate: values.tradeDate,
                    amount: values.amount,
                    rate: values.rate,
                    fee: values.fee,
                    notes: values.notes,
                  },
                },
                done,
              );
            else actions.createFxTrade.mutate({ providerId: provider.id, ...values }, done);
          }}
        />
      ) : null}
      {rateFor ? (
        <FxRateDialog
          position={rateFor}
          pending={actions.setFxRate.isPending}
          onClose={() => setRateFor(null)}
          onSubmit={(rate, rateDate) =>
            actions.setFxRate.mutate(
              { id: rateFor.id, rate, rateDate },
              { onSuccess: () => setRateFor(null) },
            )
          }
        />
      ) : null}
      <ConfirmDialog
        open={confirm !== null}
        title={confirm?.kind === "position" ? t("deletePositionTitle") : t("deleteTradeTitle")}
        description={
          confirm?.kind === "position"
            ? t("deletePositionDescription", {
                name: positionLabel(t, confirm.position),
                count: confirm.position.tradeCount,
              })
            : confirm
              ? t("deleteTradeDescription", {
                  name: positionLabel(t, positionOf(confirm.trade.positionId)),
                })
              : ""
        }
        confirmLabel={t("delete")}
        pending={actions.deleteFxPosition.isPending || actions.deleteFxTrade.isPending}
        onConfirm={runConfirm}
        onCancel={() => setConfirm(null)}
      />
    </section>
  );
}

function positionLabel(
  t: ReturnType<typeof useTranslations<"finance.fx">>,
  position: Pick<FxPositionView, "currency" | "cashType"> | undefined,
) {
  return position
    ? t("positionName", { currency: position.currency, type: t(`cashTypes.${position.cashType}`) })
    : "";
}

function PositionRow({
  position,
  trades,
  archived,
  onTrade,
  onEditTrade,
  onDeleteTrade,
  onRate,
  onDelete,
}: {
  position: FxPositionView;
  trades: FxTradeRecord[];
  archived: boolean;
  onTrade: () => void;
  onEditTrade: (trade: FxTradeRecord) => void;
  onDeleteTrade: (trade: FxTradeRecord) => void;
  onRate: () => void;
  onDelete: () => void;
}) {
  const t = useTranslations("finance.fx");
  const money = useMoney();
  const number = useNumber();
  const day = useDay();
  const [open, setOpen] = useState(false);
  const quote = position.quoteCurrency;
  const name = positionLabel(t, position);
  const tone = (value: string | null) =>
    value === null || isZero(dec(value))
      ? ""
      : value.startsWith("-")
        ? "text-danger"
        : "text-success";

  return (
    <li className="flex flex-col gap-2 px-3 py-2.5" data-testid="fx-position" data-fx={name}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          aria-label={t(open ? "hideTrades" : "showTrades", { name, count: trades.length })}
          className="-ml-1 flex size-6 items-center justify-center rounded text-muted-foreground hover:bg-surface-muted hover:text-foreground"
          data-testid="fx-position-toggle"
        >
          {open ? (
            <ChevronDown className="size-4" aria-hidden />
          ) : (
            <ChevronRight className="size-4" aria-hidden />
          )}
        </button>
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
          <span className="font-medium">{position.currency}</span>
          <Badge variant="outline">{t(`cashTypes.${position.cashType}`)}</Badge>
          <span className="text-xs text-muted-foreground">
            {t("quotedIn", { currency: quote })}
          </span>
        </div>
        <span className="font-semibold tabular-nums" data-testid="fx-units">
          {money(position.units, position.currency)}
        </span>
      </div>

      <dl className="grid grid-cols-2 gap-x-4 gap-y-1 pl-7 text-xs sm:grid-cols-3">
        <Figure label={t("averageRate")}>
          {position.averageRate ? number(position.averageRate) : "—"}
        </Figure>
        <Figure label={t("costBasis")}>{money(position.costBasis, quote)}</Figure>
        <Figure label={t("currentRate")}>
          <button
            type="button"
            onClick={onRate}
            disabled={archived}
            className="inline-flex items-center gap-1 rounded hover:underline disabled:no-underline"
            data-testid="fx-rate-edit"
            aria-label={t("editRate", { name })}
          >
            {position.currentRate ? number(position.currentRate) : t("noRate")}
            {position.rateDate ? (
              <span className="text-muted-foreground">· {day(position.rateDate, true)}</span>
            ) : null}
            {!archived ? <Pencil className="size-3 text-muted-foreground" aria-hidden /> : null}
          </button>
        </Figure>
        <Figure label={t("marketValue")}>
          {position.marketValue ? money(position.marketValue, quote) : "—"}
        </Figure>
        <Figure label={t("unrealized")}>
          <span className={tone(position.unrealized)} data-testid="fx-unrealized">
            {position.unrealized ? money(position.unrealized, quote, { signed: true }) : "—"}
          </span>
        </Figure>
        <Figure label={t("realized")}>
          <span className={tone(position.realized)} data-testid="fx-realized">
            {money(position.realized, quote, { signed: true })}
          </span>
        </Figure>
      </dl>

      {open ? (
        <div className="flex flex-col gap-2 pl-7">
          {trades.length === 0 ? (
            <p className="text-xs text-muted-foreground">{t("noTrades")}</p>
          ) : (
            <ul className="flex flex-col gap-1" aria-label={t("tradesOf", { name })}>
              {trades.map((trade) => (
                <li
                  key={trade.id}
                  className="flex flex-wrap items-center gap-x-2 gap-y-0.5 rounded-md bg-surface-muted/60 px-2 py-1 text-xs"
                  data-testid="fx-trade"
                >
                  <Badge variant={trade.kind === "buy" ? "accent" : "neutral"}>
                    {t(`kinds.${trade.kind}`)}
                  </Badge>
                  <span className="tabular-nums">{day(trade.tradeDate)}</span>
                  <span className="font-medium tabular-nums">
                    {money(trade.amount, position.currency)}
                  </span>
                  <span className="text-muted-foreground tabular-nums">
                    {t("atRate", { rate: number(trade.rate) })}
                  </span>
                  <span className="tabular-nums">
                    {money(toFixed(mul(dec(trade.amount), dec(trade.rate))), quote)}
                  </span>
                  {!isZero(dec(trade.fee)) ? (
                    <span className="text-muted-foreground">
                      {t("feeShort", { fee: money(trade.fee, quote) })}
                    </span>
                  ) : null}
                  {trade.notes ? (
                    <span className="min-w-0 truncate text-muted-foreground">{trade.notes}</span>
                  ) : null}
                  {!archived ? (
                    <span className="ml-auto flex items-center">
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label={t("editTrade")}
                        title={t("editTrade")}
                        onClick={() => onEditTrade(trade)}
                      >
                        <Pencil />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label={t("deleteTradeTitle")}
                        title={t("deleteTradeTitle")}
                        onClick={() => onDeleteTrade(trade)}
                      >
                        <Trash2 />
                      </Button>
                    </span>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
          {!archived ? (
            <div className="flex flex-wrap gap-2">
              <Button variant="secondary" size="sm" onClick={onTrade} data-testid="fx-trade-add">
                <Plus aria-hidden />
                {t("addTrade", { name })}
              </Button>
              <Button variant="ghost" size="sm" onClick={onDelete}>
                <Trash2 aria-hidden />
                {t("deletePosition")}
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}

function Figure({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="truncate tabular-nums">{children}</dd>
    </div>
  );
}

/** Per quote currency: cost, value (positions with a rate) and profit, never mixed. */
function FxTotals({ positions }: { positions: FxPositionView[] }) {
  const t = useTranslations("finance.fx");
  const money = useMoney();
  const quotes = [...new Set(positions.map((p) => p.quoteCurrency))].sort();
  return (
    <div className="flex flex-col gap-0.5 text-xs text-muted-foreground" data-testid="fx-totals">
      {quotes.map((quote) => {
        const list = positions.filter((p) => p.quoteCurrency === quote);
        return (
          <span key={quote} className="tabular-nums">
            {t("totals", {
              currency: quote,
              cost: money(sumFx(list.map((p) => p.costBasis)), quote),
              unrealized: money(sumFx(list.map((p) => p.unrealized)), quote, { signed: true }),
              realized: money(sumFx(list.map((p) => p.realized)), quote, { signed: true }),
            })}
          </span>
        );
      })}
    </div>
  );
}

interface TradeValues {
  kind: FxTradeKind;
  currency: string;
  cashType: FxCashType;
  quoteCurrency: string;
  tradeDate: string;
  amount: string;
  rate: string;
  fee: string | null;
  notes: string | null;
}

function FxTradeDialog({
  provider,
  baseCurrency,
  form,
  pending,
  onClose,
  onSubmit,
}: {
  provider: FinanceProvider;
  baseCurrency: string;
  form: TradeForm;
  pending: boolean;
  onClose: () => void;
  onSubmit: (values: TradeValues) => void;
}) {
  const t = useTranslations("finance.fx");
  const money = useMoney();
  const today = useToday();
  const ids = {
    kind: useId(),
    currency: useId(),
    cashType: useId(),
    quote: useId(),
    date: useId(),
    amount: useId(),
    rate: useId(),
    fee: useId(),
    notes: useId(),
  };
  const trade = form.mode === "edit" ? form.trade : undefined;
  const position = form.position;
  const locked = position !== undefined;
  const [kind, setKind] = useState<FxTradeKind>(trade?.kind ?? "buy");
  const [currency, setCurrency] = useState(position?.currency ?? "USD");
  const [cashType, setCashType] = useState<FxCashType>(position?.cashType ?? "spot");
  const [quote, setQuote] = useState(
    position?.quoteCurrency ?? (baseCurrency === "USD" ? "CNY" : baseCurrency),
  );
  const [tradeDate, setTradeDate] = useState(trade?.tradeDate ?? today);
  const [amount, setAmount] = useState(trade?.amount ?? "");
  const [rate, setRate] = useState(trade?.rate ?? "");
  const [fee, setFee] = useState(trade && trade.fee !== "0" ? trade.fee : "");
  const [notes, setNotes] = useState(trade?.notes ?? "");

  const code = currency.trim().toUpperCase();
  const quoteCode = quote.trim().toUpperCase();
  const amountOk = DECIMAL.test(amount.trim()) && Number(amount) > 0;
  const rateOk = rateProblem(rate) === null;
  const feeOk = fee.trim() === "" || DECIMAL.test(fee.trim());
  const valid =
    isCurrencyCode(code) &&
    isCurrencyCode(quoteCode) &&
    code !== quoteCode &&
    amountOk &&
    rateOk &&
    feeOk &&
    tradeDate !== "";

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!valid) return;
    onSubmit({
      kind,
      currency: code,
      cashType,
      quoteCurrency: quoteCode,
      tradeDate,
      amount: amount.trim(),
      rate: rate.trim(),
      fee: fee.trim() || null,
      notes: notes.trim() || null,
    });
  }

  const currencyList = `${ids.currency}-list`;
  return (
    <Dialog
      open
      onClose={onClose}
      title={trade ? t("editTrade") : t("newTradeAt", { name: provider.name })}
    >
      <form onSubmit={submit} className="flex flex-col gap-4" data-testid="fx-trade-form">
        <datalist id={currencyList}>
          {commonCurrencies.map((c) => (
            <option key={c} value={c} />
          ))}
        </datalist>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={ids.kind}>{t("kind")}</Label>
            <Select
              id={ids.kind}
              value={kind}
              onChange={(event) => setKind(event.target.value as FxTradeKind)}
            >
              {fxTradeKinds.map((k) => (
                <option key={k} value={k}>
                  {t(`kinds.${k}`)}
                </option>
              ))}
            </Select>
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={ids.date}>{t("tradeDate")}</Label>
            <Input
              id={ids.date}
              type="date"
              value={tradeDate}
              onChange={(event) => setTradeDate(event.target.value)}
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={ids.currency}>{t("currency")}</Label>
            <Input
              id={ids.currency}
              value={currency}
              maxLength={3}
              list={currencyList}
              disabled={locked}
              aria-invalid={!isCurrencyCode(code)}
              className="uppercase"
              onChange={(event) => setCurrency(event.target.value)}
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={ids.cashType}>{t("cashType")}</Label>
            <Select
              id={ids.cashType}
              value={cashType}
              disabled={locked}
              onChange={(event) => setCashType(event.target.value as FxCashType)}
            >
              {fxCashTypes.map((c) => (
                <option key={c} value={c}>
                  {t(`cashTypes.${c}`)}
                </option>
              ))}
            </Select>
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={ids.amount}>{t("amount", { currency: code })}</Label>
            <Input
              id={ids.amount}
              inputMode="decimal"
              value={amount}
              aria-invalid={amount !== "" && !amountOk}
              onChange={(event) => setAmount(event.target.value)}
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={ids.quote}>{t("quoteCurrency")}</Label>
            <Input
              id={ids.quote}
              value={quote}
              maxLength={3}
              list={currencyList}
              disabled={locked}
              aria-invalid={!isCurrencyCode(quoteCode) || quoteCode === code}
              className="uppercase"
              onChange={(event) => setQuote(event.target.value)}
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={ids.rate}>{t("rate", { currency: code, quote: quoteCode })}</Label>
            <Input
              id={ids.rate}
              inputMode="decimal"
              value={rate}
              aria-invalid={rate !== "" && !rateOk}
              onChange={(event) => setRate(event.target.value)}
            />
            <span className="text-xs text-muted-foreground">{t("rateHint")}</span>
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={ids.fee}>{t("fee", { currency: quoteCode })}</Label>
            <Input
              id={ids.fee}
              inputMode="decimal"
              value={fee}
              aria-invalid={!feeOk}
              onChange={(event) => setFee(event.target.value)}
            />
          </div>
        </div>
        {amountOk && rateOk && isCurrencyCode(quoteCode) ? (
          <p className="text-sm text-muted-foreground" data-testid="fx-trade-total">
            {t(kind === "buy" ? "totalBuy" : "totalSell", {
              total: money(toFixed(mul(dec(amount.trim()), dec(rate.trim()))), quoteCode),
            })}
          </p>
        ) : null}
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={ids.notes}>{t("notes")}</Label>
          <Input
            id={ids.notes}
            value={notes}
            maxLength={500}
            onChange={(event) => setNotes(event.target.value)}
          />
        </div>
        <div className="flex justify-end">
          <Button type="submit" disabled={pending || !valid}>
            {trade ? t("save") : t("record")}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function FxRateDialog({
  position,
  pending,
  onClose,
  onSubmit,
}: {
  position: FxPositionView;
  pending: boolean;
  onClose: () => void;
  onSubmit: (rate: string | null, rateDate: string | null) => void;
}) {
  const t = useTranslations("finance.fx");
  const today = useToday();
  const ids = { rate: useId(), date: useId() };
  const [rate, setRate] = useState(position.currentRate ?? "");
  const [rateDate, setRateDate] = useState(position.rateDate ?? today);
  const empty = rate.trim() === "";
  const valid = empty || rateProblem(rate) === null;

  return (
    <Dialog open onClose={onClose} title={t("editRate", { name: positionLabel(t, position) })}>
      <form
        className={cn("flex flex-col gap-4")}
        data-testid="fx-rate-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (valid) onSubmit(empty ? null : rate.trim(), empty ? null : rateDate || null);
        }}
      >
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={ids.rate}>
            {t("rate", { currency: position.currency, quote: position.quoteCurrency })}
          </Label>
          <Input
            id={ids.rate}
            autoFocus
            inputMode="decimal"
            value={rate}
            aria-invalid={!valid}
            onChange={(event) => setRate(event.target.value)}
          />
          <span className="text-xs text-muted-foreground">{t("currentRateHint")}</span>
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={ids.date}>{t("rateDate")}</Label>
          <Input
            id={ids.date}
            type="date"
            value={rateDate}
            onChange={(event) => setRateDate(event.target.value)}
          />
        </div>
        <div className="flex justify-end">
          <Button type="submit" disabled={pending || !valid}>
            {t("save")}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
