import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { SUPPLY, formatUnits } from "@waffles/shared/solana";
import { AddressLink, dateTime } from "../components";
import { readRaise, type Raise } from "../raise/chain";
import { lockSummary, progressPct, stageLabels } from "../raise/display";
import { RaiseActions } from "../raise/actions";
import { PriceChart, TradeTable, useTrades } from "../raise/activity";
import { TradePanel } from "../trade";
import { supplyPercentage } from "../ux";

export const Route = createFileRoute("/token/$mint")({ component: Token });

function Token() {
  const { mint } = Route.useParams();
  const query = useQuery({
    queryKey: ["raise", mint],
    queryFn: () => readRaise(mint),
    // A new launch takes a few seconds to appear, so look again sooner.
    refetchInterval: ({ state }) => (state.data ? 20_000 : 5_000),
  });
  if (query.isPending)
    return (
      <div className="market-empty" aria-busy="true">
        Loading raise…
      </div>
    );
  if (!query.data)
    return (
      <div className="market-empty" role="alert">
        <h1>{query.isError ? "Raise unavailable" : "Raise not found"}</h1>
        <p>
          {query.isError
            ? "Solana devnet may be busy. Please try again."
            : "A new raise can take a few seconds to appear."}
        </p>
        <button className="market-button" onClick={() => void query.refetch()}>
          Check again
        </button>
      </div>
    );
  return <RaiseView key={query.data.mint} raise={query.data} />;
}

function RaiseView({ raise }: { raise: Raise }) {
  const { symbol: unit, decimals } = raise.payment;
  const progress = progressPct(raise);
  const trades = useTrades(raise);
  const money = (value: bigint) => `${formatUnits(value, decimals)} ${unit}`;
  return (
    <div className="token-detail-page">
      <section className="token-detail-header">
        <div className="token-detail-identity">
          {raise.image ? (
            <img className="token-detail-image" src={raise.image} alt="" />
          ) : (
            <div className="token-detail-image token-detail-image-fallback">
              {raise.symbol.slice(0, 3)}
            </div>
          )}
          <div className="token-detail-name">
            <h1>{raise.name}</h1>
            <p>
              ${raise.symbol} · {stageLabels[raise.stage]} ·{" "}
              <AddressLink address={raise.mint} />
            </p>
          </div>
        </div>
        <dl className="token-detail-stats">
          <div>
            <dt>Goal</dt>
            <dd>{money(raise.goal)}</dd>
          </div>
          <div>
            <dt>Creator can claim</dt>
            <dd>{raise.sharePct}%</dd>
          </div>
          <div>
            <dt>Market cap</dt>
            <dd>
              {raise.marketCap.toLocaleString("en", {
                maximumFractionDigits: 2,
              })}{" "}
              {unit}
            </dd>
          </div>
        </dl>
      </section>
      <div className="token-layout">
        <div>
          <section className="analytics-panel">
            <h2>{raise.stage === "raising" ? "Raised so far" : "Goal met"}</h2>
            <div className="discover-curve">
              <div>
                <span>
                  {money(raise.raised)} of {money(raise.goal)}
                </span>
                <strong>{progress.toFixed(1)}%</strong>
              </div>
              <progress
                max="100"
                value={progress}
                aria-label="Progress to goal"
              />
            </div>
            <p>
              {raise.description || "The creator didn’t add a description."}
            </p>
            <p>
              Creator: <AddressLink address={raise.creator} />
            </p>
          </section>
          <PriceChart raise={raise} trades={trades} />
          <section className="analytics-panel">
            <h2>Terms fixed at launch</h2>
            <dl className="analytics-fees">
              <div>
                <dt>Creator can claim if it succeeds</dt>
                <dd>
                  {money(raise.shareAmount)} ({raise.sharePct}%)
                </dd>
              </div>
              <div>
                <dt>Goes to the DAMM v2 pool</dt>
                <dd>about {money(raise.goal - raise.shareAmount)}</dd>
              </div>
              <div>
                <dt>Initial liquidity</dt>
                <dd>Locked permanently</dd>
              </div>
              <div>
                <dt>Creator’s token lock</dt>
                <dd>
                  {raise.lockedTokens > 0n
                    ? `${formatUnits(raise.lockedTokens, 6, 0)} ${raise.symbol} (${supplyPercentage(raise.lockedTokens, SUPPLY)})`
                    : "None set aside"}
                </dd>
              </div>
              <div>
                <dt>Token lock ends</dt>
                <dd>
                  {raise.lockedTokens <= 0n
                    ? "Not applicable"
                    : raise.unlockAt
                      ? `About ${dateTime(raise.unlockAt)}`
                      : lockSummary(raise)}
                </dd>
              </div>
              <div>
                <dt>Creator has claimed</dt>
                <dd>{raise.sharePaid ? "Yes" : "Not yet"}</dd>
              </div>
            </dl>
            <p className="market-footnote">
              Read from Solana, so you can check these terms before buying.
              Backers can buy and sell on Meteora’s Dynamic Bonding Curve until
              the goal is met. Then the coin can move into a DAMM v2 trading
              pool. Prices can fall, and the creator can buy coins like anyone
              else.
            </p>
            <p>
              Launch account: <AddressLink address={raise.pool} />
              {raise.stage === "trading" && (
                <>
                  {" "}
                  · Trading pool: <AddressLink address={raise.tradingPool} />
                </>
              )}
            </p>
          </section>
          <TradeTable raise={raise} trades={trades} />
        </div>
        <aside className="trade-stack">
          <TradePanel raise={raise} />
          <RaiseActions raise={raise} />
        </aside>
      </div>
    </div>
  );
}
