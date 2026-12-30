import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { PublicKey } from "@solana/web3.js";
import { formatUnits } from "@waffles/shared/solana";
import { WalletWelcome } from "../brand";
import { AddressLink, TransactionNotice, dateTime } from "../components";
import { CreatorPayouts, payoutsWaiting } from "../raise/actions";
import {
  listRaises,
  quoteTrade,
  readHoldings,
  type Raise,
} from "../raise/chain";
import { lockSummary, stageLabels } from "../raise/display";
import { TOKEN_DECIMALS } from "../raise/terms";
import { useTransaction } from "../transaction";
import { useWallet } from "../wallet";

export const Route = createFileRoute("/portfolio")({ component: Portfolio });

function Portfolio() {
  const address = useWallet().account?.address;
  return (
    <div className="market-page portfolio-page">
      {address ? <Stack key={address} address={address} /> : <WalletWelcome />}
    </div>
  );
}

interface Holding {
  raise: Raise;
  balance: bigint;
}
function Stack({ address }: { address: string }) {
  const raises = useQuery({
    queryKey: ["raises"],
    queryFn: listRaises,
    refetchInterval: 60_000,
  });
  const balances = useQuery({
    queryKey: ["holdings", address],
    queryFn: () => readHoldings(new PublicKey(address)),
    refetchInterval: 60_000,
  });
  const refresh = () =>
    void Promise.all([raises.refetch(), balances.refetch()]);
  const failed = raises.isError || balances.isError;
  const loaded = raises.data && balances.data;
  const holdings: Holding[] = (raises.data ?? []).flatMap((raise) => {
    const balance = balances.data?.get(raise.mint) ?? 0n;
    return balance > 0n ? [{ raise, balance }] : [];
  });
  const created = (raises.data ?? []).filter(
    ({ creator }) => creator === address,
  );
  return (
    <>
      <div className="market-heading dashboard-heading">
        <div>
          <h1>Your Waffle stack.</h1>
          <p>The coins you’ve backed and the raises you launched.</p>
          <div className="portfolio-address">
            <AddressLink address={address} />
            <span>Solana devnet</span>
          </div>
        </div>
        <div className="button-row">
          <button
            className="market-button"
            disabled={raises.isFetching || balances.isFetching}
            onClick={refresh}
          >
            {raises.isFetching || balances.isFetching
              ? "Refreshing…"
              : "Refresh"}
          </button>
        </div>
      </div>
      {failed && (
        <div className="dashboard-message" role="alert">
          <strong>
            {loaded
              ? "The latest refresh didn’t arrive. Showing the last loaded amounts."
              : "Your portfolio couldn’t be loaded."}
          </strong>
          <p>Solana devnet may be busy.</p>
          <button className="market-button" onClick={refresh}>
            Try again
          </button>
        </div>
      )}
      {loaded ? (
        <>
          <div className="portfolio-holdings-layout">
            <Holdings holdings={holdings} />
            <Waiting created={created} />
          </div>
          <Created raises={created} />
        </>
      ) : (
        !failed && (
          <section className="analytics-panel dashboard-loading" role="status">
            <h2>Gathering your stack…</h2>
            <div className="loading-lines" aria-hidden="true">
              <span />
              <span />
              <span />
            </div>
          </section>
        )
      )}
    </>
  );
}

function Holdings({ holdings }: { holdings: Holding[] }) {
  return (
    <section className="analytics-panel portfolio-holdings" id="holdings">
      <div className="ux-panel-heading">
        <h2>Your coins</h2>
      </div>
      {holdings.length ? (
        <>
          <ul className="holdings-list">
            {holdings.map(({ raise, balance }) => (
              <li key={raise.mint}>
                <div className="holding-identity">
                  <span className="coin-initial" aria-hidden="true">
                    {raise.symbol.slice(0, 2)}
                  </span>
                  <div>
                    <strong>{raise.name}</strong>
                    <span>{stageLabels[raise.stage]}</span>
                  </div>
                </div>
                <div className="holding-balance">
                  <strong>
                    {formatUnits(balance, TOKEN_DECIMALS, 0)} {raise.symbol}
                  </strong>
                  <SaleValue raise={raise} balance={balance} />
                </div>
                <Link
                  className="holding-market"
                  to="/token/$mint"
                  params={{ mint: raise.mint }}
                >
                  View raise<span aria-hidden="true"> →</span>
                </Link>
              </li>
            ))}
          </ul>
          <p className="ux-muted-note">
            Values are what selling all of that coin would pay now, after the
            trading fee. Locked coins aren’t included.
          </p>
        </>
      ) : (
        <div className="dashboard-empty">
          <h3>Your stack starts here.</h3>
          <p>This wallet doesn’t hold coins from any raise yet.</p>
          <Link className="market-button" to="/">
            Explore raises
          </Link>
        </div>
      )}
    </section>
  );
}

function SaleValue({ raise, balance }: Holding) {
  const tradable = raise.stage === "raising" || raise.stage === "trading";
  const quote = useQuery({
    queryKey: ["quote", raise.mint, raise.stage, false, balance.toString()],
    queryFn: () => quoteTrade(raise, false, balance),
    enabled: tradable,
    refetchInterval: 60_000,
  });
  if (!tradable) return <span>Can be sold once the trading pool opens</span>;
  if (!quote.data)
    return (
      <span>{quote.isError ? "Value unavailable" : "Checking value…"}</span>
    );
  const { symbol, decimals } = raise.payment;
  return (
    <span>
      sells for about {formatUnits(quote.data.output, decimals)} {symbol}
    </span>
  );
}

function Waiting({ created }: { created: Raise[] }) {
  const waiting = created.filter(payoutsWaiting).length;
  const now = Date.now() / 1000;
  const next = created
    .filter(
      ({ lockedTokens, unlockAt }) =>
        lockedTokens > 0n && unlockAt !== null && unlockAt > now,
    )
    .toSorted((a, b) => a.unlockAt! - b.unlockAt!)[0];
  return (
    <aside className="portfolio-unlock" aria-labelledby="waiting-title">
      <h2 id="waiting-title">On your plate</h2>
      <div className="unlock-count">
        <strong>{waiting}</strong>
        <span>
          {waiting === 1 ? "raise has" : "raises have"}
          <br />
          payouts to collect
        </span>
      </div>
      <p>Fees earned in a trading pool aren’t included yet.</p>
      <div className="next-unlock">
        <span>Next token unlock</span>
        <strong>
          {next
            ? `${next.name}, about ${dateTime(next.unlockAt!)}`
            : "No upcoming unlocks"}
        </strong>
      </div>
    </aside>
  );
}

function Created({ raises }: { raises: Raise[] }) {
  const tx = useTransaction();
  return (
    <section className="analytics-panel creator-hub" id="creator-hub">
      <div className="ux-panel-heading">
        <h2>Raises you started</h2>
        <Link to="/create">Try a raise</Link>
      </div>
      <TransactionNotice
        error={tx.error}
        signature={tx.signature}
        phase={tx.phase}
      />
      {raises.length ? (
        raises.map((raise) => (
          <CreatedRaise key={raise.mint} {...{ raise, tx }} />
        ))
      ) : (
        <div className="dashboard-empty">
          <h3>Something of your own?</h3>
          <p>Raises you start with this wallet will appear here.</p>
        </div>
      )}
    </section>
  );
}
function CreatedRaise({
  raise,
  tx,
}: {
  raise: Raise;
  tx: ReturnType<typeof useTransaction>;
}) {
  const { symbol, decimals } = raise.payment;
  return (
    <article className="creator-launch">
      <div className="creator-launch-heading">
        <div>
          <Link to="/token/$mint" params={{ mint: raise.mint }}>
            <strong>{raise.name}</strong> <span>${raise.symbol}</span>
          </Link>
        </div>
        <span className="ux-network-chip">{stageLabels[raise.stage]}</span>
      </div>
      <dl className="analytics-fees">
        <div>
          <dt>Raised</dt>
          <dd>
            {formatUnits(raise.raised, decimals)} of{" "}
            {formatUnits(raise.goal, decimals)} {symbol}
          </dd>
        </div>
        <div>
          <dt>You can claim, {raise.sharePct}%</dt>
          <dd>
            {raise.sharePaid
              ? "Paid"
              : `${formatUnits(raise.shareAmount, decimals)} ${symbol}`}
          </dd>
        </div>
        <div>
          <dt>Your token lock</dt>
          <dd>
            {raise.lockedTokens <= 0n || !raise.unlockAt
              ? lockSummary(raise)
              : raise.unlockAt > Date.now() / 1000
                ? `Until about ${dateTime(raise.unlockAt)}`
                : "Unlocked. Claim them from Meteora’s locker"}
          </dd>
        </div>
      </dl>
      <div className="button-row">
        <CreatorPayouts raise={raise} tx={tx} />
      </div>
    </article>
  );
}
