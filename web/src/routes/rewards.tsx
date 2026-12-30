import { useEffect, useState } from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useMutation, useQuery } from "@tanstack/react-query";
import { formatUnits } from "@waffles/shared/solana";
import { unhex } from "@waffles/shared/rewards";
import { api } from "../api";
import { AddressLink, TransactionNotice, dateTime } from "../components";
import { DiscoveryIcon } from "../discovery";
import { listRaises } from "../raise/chain";
import {
  checkDraw,
  readPot,
  readWeekTrades,
  unclaimedPrizes,
} from "../raise/draws";
import {
  MAX_WINNERS,
  RAFFLE_WEEK,
  TICKET_CAP,
  countTickets,
  currentPrices,
  weekAt,
  weekBounds,
  type Draw,
  type Entry,
  type Snapshot,
} from "../raise/raffle";
import { useTransaction } from "../transaction";
import { weekRemaining } from "../ux";
import { connection, useWallet } from "../wallet";

export const Route = createFileRoute("/rewards")({ component: Raffle });

const WEEK_LABEL = `${RAFFLE_WEEK / 60} minutes`;

function useNow() {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}
function Raffle() {
  const address = useWallet().account?.address;
  const now = useNow();
  const week = weekAt(now / 1000);
  const draws = useQuery({
    queryKey: ["draws"],
    queryFn: api.draws,
    refetchInterval: 20_000,
  });
  const raises = useQuery({
    queryKey: ["raises"],
    queryFn: listRaises,
    refetchInterval: 60_000,
  });
  // Counted slowly to stay within devnet's limits, so it shares the "trades"
  // key that wallet confirmations don't wait for.
  const entries = useQuery({
    queryKey: ["trades", "week", week],
    queryFn: async () =>
      countTickets(
        await readWeekTrades(connection, raises.data ?? [], week),
        currentPrices(),
      ),
    enabled: Boolean(raises.data),
    refetchInterval: 30_000,
  });
  return (
    <div className="market-page rewards-page">
      <div className="market-heading">
        <div>
          <h1>Weekly raffles for backers.</h1>
          <p>
            Funded by a share of Waffles’ trading fees. Back a raise to earn
            tickets. On devnet a week lasts {WEEK_LABEL}, so you can see a whole
            draw.
          </p>
        </div>
        <img
          className="rewards-mascot"
          src="/art/waffle-mascot-cartoon.png"
          alt=""
          width="112"
          height="112"
        />
      </div>
      <div className={`reward-overview${address ? " has-wallet" : ""}`}>
        <Pot week={week} now={now} />
        <Tickets
          address={address}
          entries={entries.data}
          failed={entries.isError || raises.isError}
        />
      </div>
      <Prizes
        address={address}
        draws={draws.data?.draws}
        failed={draws.isError}
      />
      <Rules />
      <PastDraws draws={draws.data?.draws} failed={draws.isError} />
    </div>
  );
}

function Pot({ week, now }: { week: number; now: number }) {
  const pots = useQuery({
    queryKey: ["pot", week],
    queryFn: () =>
      Promise.all([readPot(connection, week), readPot(connection, week - 1)]),
    refetchInterval: 20_000,
  });
  const [pot, waiting] = pots.data ?? [];
  const { end } = weekBounds(week);
  return (
    <section
      className="analytics-panel reward-pool-panel"
      aria-labelledby="weekly-pool-title"
    >
      <div className="ux-panel-heading">
        <h2 id="weekly-pool-title">This week’s pot</h2>
        <span className="ux-network-chip">SOL · Devnet</span>
      </div>
      <div className="reward-pool-amount">
        {pot === undefined ? "—" : formatUnits(pot)}
        <span>SOL in the pot</span>
      </div>
      <div className="reward-clock">
        <div>
          <span>Week closes in</span>
          <strong>{weekRemaining(end, now)}</strong>
        </div>
        <div>
          <span>Closes at</span>
          <strong>{dateTime(end)}</strong>
        </div>
      </div>
      <p className="reward-pool-rule">
        {pots.isError
          ? "The pot couldn’t be read from Solana. Trying again shortly."
          : `Up to ${MAX_WINNERS} winning tickets share the pot equally. It’s filled from half of Waffles’ own SOL trading fees, topped up with test SOL on devnet.`}
      </p>
      {Boolean(waiting) && (
        <p role="status">
          Last week’s pot of {formatUnits(waiting!)} SOL is waiting to be drawn.
        </p>
      )}
    </section>
  );
}

function Tickets({
  address,
  entries,
  failed,
}: {
  address: string | undefined;
  entries: Entry[] | undefined;
  failed: boolean;
}) {
  const mine = entries?.find(({ wallet }) => wallet === address)?.tickets ?? 0;
  const total = entries?.reduce((sum, { tickets }) => sum + tickets, 0);
  return (
    <section
      className="analytics-panel reward-tickets-panel"
      aria-labelledby="your-tickets-title"
    >
      <div className="ux-panel-heading">
        <h2 id="your-tickets-title">Your tickets</h2>
        <DiscoveryIcon name="ticket" />
      </div>
      <div className="reward-ticket-total">
        {address
          ? entries
            ? mine.toLocaleString("en")
            : "—"
          : "Back a raise, earn tickets."}
        {address && <span>tickets so far this week</span>}
      </div>
      {address ? (
        <Link className="market-primary" to="/">
          Find a raise to back
        </Link>
      ) : (
        <button
          className="market-primary"
          type="button"
          onClick={() =>
            window.dispatchEvent(new Event("waffles:connect-wallet"))
          }
        >
          Connect wallet
        </button>
      )}
      <p className="ux-muted-note" role="status">
        {entries
          ? `${total!.toLocaleString("en")} tickets from ${entries.length} ${entries.length === 1 ? "wallet" : "wallets"} this week.`
          : failed
            ? "Tickets couldn’t be counted. Trying again shortly."
            : "Counting this week’s tickets…"}{" "}
        New purchases can take a minute or more to count.
      </p>
    </section>
  );
}

function Prizes({
  address,
  draws,
  failed,
}: {
  address: string | undefined;
  draws: Draw[] | undefined;
  failed: boolean;
}) {
  const tx = useTransaction();
  const prizes = useQuery({
    queryKey: ["prizes", address, draws?.[0]?.hash],
    queryFn: () => unclaimedPrizes(connection, draws!, address!),
    enabled: Boolean(address && draws),
    refetchInterval: 30_000,
  });
  return (
    <section id="reward-claims" className="analytics-panel reward-claims">
      <h2>Ready to claim</h2>
      {!address ? (
        <p>Connect your wallet to check for prizes.</p>
      ) : prizes.data?.length ? (
        prizes.data.map(({ week, reward, distribution }) => (
          <div className="claim-row" key={week}>
            <span>
              <strong>Raffle prize</strong> · Week {week}
            </span>
            <button
              className="market-primary"
              disabled={tx.pending}
              onClick={() =>
                void tx.send({
                  action: "claim",
                  distribution: distribution.toBase58(),
                  amount: reward.amount,
                  proof: reward.proof.map((step) => Array.from(unhex(step))),
                })
              }
            >
              {tx.pending
                ? tx.label
                : `Claim ${formatUnits(reward.amount)} SOL`}
            </button>
          </div>
        ))
      ) : (
        <p role="status">
          {prizes.isError || failed
            ? "Your prizes couldn’t be checked. Trying again shortly."
            : prizes.isPending
              ? "Checking for prizes…"
              : "No prizes are waiting for this wallet."}
        </p>
      )}
      <TransactionNotice
        error={tx.error}
        signature={tx.signature}
        phase={tx.phase}
      />
    </section>
  );
}

function Rules() {
  return (
    <section className="analytics-panel">
      <h2>How tickets work</h2>
      <ul>
        <li>
          Every 0.01 SOL you put into a raise earns one ticket. For raises
          priced in a mock token, every 1 token earns one.
        </li>
        <li>
          Selling from the same wallet in the same week takes those tickets
          away.
        </li>
        <li>
          Each wallet can earn up to {TICKET_CAP.toLocaleString("en")} tickets a
          week. Tickets start again each week.
        </li>
        <li>
          Creators earn none from their own raise, and buying after a raise
          meets its goal earns none.
        </li>
        <li>
          A week with no tickets has no draw, and its pot moves to the next
          week.
        </li>
      </ul>
    </section>
  );
}

function PastDraws({
  draws,
  failed,
}: {
  draws: Draw[] | undefined;
  failed: boolean;
}) {
  return (
    <section className="analytics-panel">
      <h2>Past draws</h2>
      <p>
        Waffles runs each draw. The ticket list is locked on Solana first, then
        a public random number from Drand picks the winners. You can repeat any
        draw here to check it. The latest 30 draws are listed, and their prizes
        can be claimed above.
      </p>
      {draws?.length ? (
        draws.map((draw) => <PastDraw key={draw.hash} draw={draw} />)
      ) : (
        <p role="status">
          {draws
            ? "The first draw will appear here."
            : failed
              ? "Past draws couldn’t be loaded. Trying again shortly."
              : "Loading past draws…"}
        </p>
      )}
    </section>
  );
}
function PastDraw({ draw }: { draw: Draw }) {
  const { week, end, pot } = JSON.parse(draw.snapshot) as Snapshot;
  const check = useMutation({ mutationFn: () => checkDraw(connection, draw) });
  return (
    <article className="raffle-draw">
      <div className="claim-row">
        <span>
          <strong>Week {week}</strong> · {dateTime(end)}
        </span>
        <button
          className="market-button"
          disabled={check.isPending}
          onClick={() => check.mutate()}
        >
          {check.isPending ? "Checking…" : "Check this draw"}
        </button>
      </div>
      <p>
        {formatUnits(pot)} SOL pot
        {BigInt(draw.topUp) > 0n &&
          `, including ${formatUnits(draw.topUp)} test SOL added by Waffles`}
      </p>
      <ul>
        {draw.rewards.map(({ wallet, amount }) => (
          <li key={wallet}>
            <AddressLink address={wallet} /> won {formatUnits(amount)} SOL
          </li>
        ))}
      </ul>
      {check.data && (
        <ul role="status">
          {check.data.map(({ label, passed }) => (
            <li key={label}>
              <strong>{passed ? "Passed" : "Failed"}:</strong> {label}
            </li>
          ))}
        </ul>
      )}
      {check.isError && (
        <p role="alert">
          This draw couldn’t be checked just now. Try again in a moment.
        </p>
      )}
    </article>
  );
}
