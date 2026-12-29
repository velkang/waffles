import { useEffect, useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  CandlestickSeries,
  ColorType,
  createChart,
  type IChartApi,
  type ISeriesApi,
  type UTCTimestamp,
} from "lightweight-charts";
import { PublicKey } from "@solana/web3.js";
import { formatUnits } from "@waffles/shared/solana";
import { AddressLink, dateTime } from "../components";
import { chartPalette, useTheme } from "../theme";
import { connection } from "../wallet";
import type { Raise } from "./chain";
import { TOKEN_DECIMALS } from "./terms";
import { readTrades, toCandles, type Candle } from "./trades";

export function useTrades(raise: Raise) {
  const { mint, pool, stage, tradingPool, payment } = raise;
  return useQuery({
    queryKey: ["trades", mint, stage],
    queryFn: () =>
      readTrades(connection, {
        mint,
        payMint: payment.mint,
        pools: (stage === "trading" ? [pool, tradingPool] : [pool]).map(
          (address) => new PublicKey(address),
        ),
      }),
    placeholderData: (previous) => previous,
    refetchInterval: ({ state }) => (state.data?.loading ? 12_000 : 20_000),
  });
}
type Trades = ReturnType<typeof useTrades>;

const chartColors = () => {
  const colors = chartPalette();
  return {
    chart: {
      layout: {
        background: { type: ColorType.Solid, color: colors.surface },
        textColor: colors.text,
      },
      grid: {
        vertLines: { color: colors.line },
        horzLines: { color: colors.line },
      },
    },
    series: {
      upColor: colors.up,
      downColor: colors.down,
      wickUpColor: colors.up,
      wickDownColor: colors.down,
    },
  } as const;
};
function Candles({ candles, label }: { candles: Candle[]; label: string }) {
  const { theme } = useTheme();
  const ref = useRef<HTMLDivElement>(null),
    chart = useRef<IChartApi | null>(null),
    series = useRef<ISeriesApi<"Candlestick"> | null>(null);
  useEffect(() => {
    if (!ref.current) return;
    const created = createChart(ref.current, {
      height: 300,
      autoSize: true,
      timeScale: { timeVisible: true, maxBarSpacing: 24 },
    });
    chart.current = created;
    series.current = created.addSeries(CandlestickSeries, {
      borderVisible: false,
      priceFormat: { type: "price", precision: 4, minMove: 0.0001 },
    });
    return () => {
      created.remove();
      chart.current = null;
      series.current = null;
    };
  }, []);
  useEffect(() => {
    const colors = chartColors();
    chart.current?.applyOptions(colors.chart);
    series.current?.applyOptions(colors.series);
  }, [theme]);
  // Refreshes return the same trades, so only redraw when they change.
  const data = JSON.stringify(candles);
  useEffect(() => {
    // The chart only draws UTC, so shift times to match the rest of the page.
    // One offset for every candle keeps them in order when clocks change.
    const offset = new Date().getTimezoneOffset() * 60;
    series.current?.setData(
      (JSON.parse(data) as Candle[]).map((candle) => ({
        ...candle,
        time: (candle.time - offset) as UTCTimestamp,
      })),
    );
    chart.current?.timeScale().fitContent();
  }, [data]);
  return (
    <div ref={ref} style={{ height: 300 }} role="img" aria-label={label} />
  );
}

export function PriceChart({
  raise,
  trades,
}: {
  raise: Raise;
  trades: Trades;
}) {
  const { symbol, decimals } = raise.payment;
  const candles = toCandles(
    trades.data?.trades ?? [],
    TOKEN_DECIMALS,
    decimals,
  );
  return (
    <section className="analytics-panel">
      <h2>Price</h2>
      {candles.length ? (
        <>
          <Candles
            candles={candles}
            label={`Candlestick chart of ${raise.name} market cap in ${symbol}`}
          />
          <p className="market-footnote">
            Shown as market cap in {symbol}, using the average price of each
            trade.
          </p>
        </>
      ) : (
        <div className="chart-empty">
          {trades.isPending || trades.data?.loading
            ? "Loading prices…"
            : trades.isError
              ? "Prices couldn’t be loaded. Trying again shortly."
              : "The first trade will appear here."}
        </div>
      )}
    </section>
  );
}

export function TradeTable({
  raise,
  trades,
}: {
  raise: Raise;
  trades: Trades;
}) {
  const { symbol, decimals } = raise.payment;
  const rows = trades.data?.trades ?? [];
  return (
    <section className="analytics-panel">
      <h2>Trades</h2>
      {rows.length ? (
        <div
          className="market-table-wrap"
          tabIndex={0}
          role="region"
          aria-label="Trades, scroll horizontally if needed"
        >
          <table className="market-table">
            <thead>
              <tr>
                <th scope="col">Trade</th>
                <th scope="col">{symbol}</th>
                <th scope="col">{raise.symbol}</th>
                <th scope="col">Wallet</th>
                <th scope="col">Time</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((trade) => (
                <tr key={trade.signature}>
                  <td>{trade.buy ? "Buy" : "Sell"}</td>
                  <td>{formatUnits(trade.paid, decimals)}</td>
                  <td>{formatUnits(trade.coins, TOKEN_DECIMALS, 0)}</td>
                  <td>
                    <AddressLink address={trade.wallet} />
                  </td>
                  <td>
                    <a
                      href={`https://explorer.solana.com/tx/${trade.signature}?cluster=devnet`}
                      target="_blank"
                      rel="noreferrer"
                    >
                      {dateTime(trade.at)}
                    </a>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p role="status">
          {trades.isPending || trades.data?.loading
            ? "Loading trades…"
            : trades.isError
              ? "Trades couldn’t be loaded. Trying again shortly."
              : "No trades yet."}
        </p>
      )}
      {rows.length > 0 && trades.data?.loading && (
        <p className="market-footnote" role="status">
          Loading older trades…
        </p>
      )}
      {trades.data?.capped && !trades.data.loading && (
        <p className="market-footnote">Showing recent trades only.</p>
      )}
    </section>
  );
}
