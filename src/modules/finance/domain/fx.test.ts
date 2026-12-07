import { describe, expect, it } from "vitest";

import { computeFxBook, fxPositionView, sumFx, type FxPositionRecord, type FxTradeRecord } from ".";

let n = 0;
const trade = (t: Pick<FxTradeRecord, "kind" | "amount" | "rate"> & Partial<FxTradeRecord>) =>
  ({
    id: `t${++n}`,
    positionId: "p",
    tradeDate: "2026-01-01",
    fee: "0",
    notes: null,
    createdAt: new Date(n * 1000),
    ...t,
  }) as FxTradeRecord;

const position: FxPositionRecord = {
  id: "p",
  providerId: "bank",
  currency: "USD",
  cashType: "spot",
  quoteCurrency: "CNY",
  currentRate: null,
  rateDate: null,
  notes: null,
};

describe("钞汇 positions", () => {
  it("computes holding, average cost and realised profit with the average-cost method", () => {
    const trades = [
      trade({ kind: "buy", amount: "1000", rate: "7.1", tradeDate: "2026-01-01" }),
      trade({ kind: "buy", amount: "1000", rate: "7.3", fee: "10", tradeDate: "2026-02-01" }),
      trade({ kind: "sell", amount: "500", rate: "7.4", fee: "5", tradeDate: "2026-03-01" }),
    ];
    const view = fxPositionView(position, trades);
    // cost 7100 + 7310 = 14410 for 2000 → 7.205 average; 500 sold cost 3602.5
    expect(view.units).toBe("1500.00000000");
    expect(view.averageRate).toBe("7.2050000000");
    expect(view.costBasis).toBe("10807.500000");
    // proceeds 3700 − fee 5 − cost 3602.5
    expect(view.realized).toBe("92.500000");
    expect(view.marketValue).toBeNull();
    expect(view.unrealized).toBeNull();
    expect(view.tradeCount).toBe(3);
  });

  it("values the holding at the rate entered by hand", () => {
    const view = fxPositionView({ ...position, currentRate: "7.25" }, [
      trade({ kind: "buy", amount: "100", rate: "7" }),
    ]);
    expect(view.marketValue).toBe("725.000000");
    expect(view.unrealized).toBe("25.000000");
  });

  it("returns to zero cost once everything is sold, keeping the realised profit", () => {
    const view = fxPositionView(position, [
      trade({ kind: "buy", amount: "100", rate: "7" }),
      trade({ kind: "sell", amount: "100", rate: "6.9" }),
    ]);
    expect(view.units).toBe("0.00000000");
    expect(view.averageRate).toBeNull();
    expect(view.costBasis).toBe("0.000000");
    expect(view.realized).toBe("-10.000000");
  });

  it("groups trades by position, newest first, and sums per currency", () => {
    const book = computeFxBook(
      [position, { ...position, id: "q", cashType: "cash" }],
      [
        trade({ kind: "buy", amount: "10", rate: "7", tradeDate: "2026-01-01" }),
        trade({ kind: "buy", positionId: "q", amount: "20", rate: "7", tradeDate: "2026-02-01" }),
      ],
    );
    expect(book.positions.map((p) => p.units)).toEqual(["10.00000000", "20.00000000"]);
    expect(book.trades[0]!.positionId).toBe("q");
    expect(sumFx(book.positions.map((p) => p.costBasis))).toBe("210.000000");
    expect(sumFx([null, "1.5"])).toBe("1.500000");
  });
});
