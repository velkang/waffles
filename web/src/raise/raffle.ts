import {
  allocatePrizes,
  bytes,
  claimLeaf,
  drawTickets,
  hex,
  merkle,
  sha,
  u64,
  unhex,
} from "@waffles/shared/rewards";
import { key, programKey, zeroKey } from "@waffles/shared/client";
import { epochAt, epochBounds } from "@waffles/shared/solana";
import { PAYMENT_TOKENS } from "./terms";

/** The devnet contract runs a ten-minute week, so a whole draw can be shown. */
export const RAFFLE_WEEK = 600;
export const weekAt = (time: number) => epochAt(time, RAFFLE_WEEK);
export const weekBounds = (week: number) => epochBounds(week, RAFFLE_WEEK);

export const TICKET_CAP = 1_000;
export const MAX_WINNERS = 3;
/** What one ticket costs in raw units: 0.01 SOL, or 1 of a test token. */
export const ticketPrice = (mint: string) => {
  const token = PAYMENT_TOKENS.find((entry) => entry.mint === mint);
  if (!token) return undefined;
  const one = 10n ** BigInt(token.decimals);
  return token.symbol === "SOL" ? one / 100n : one;
};

/** One purchase or sale in a raise before it met its goal. */
export interface WeekTrade {
  signature: string;
  mint: string;
  payMint: string;
  creator: string;
  wallet: string;
  buy: boolean;
  paid: string;
}
export interface Entry {
  wallet: string;
  tickets: number;
}
/** Everything the draw depends on. Its hash is stored onchain before the draw. */
export interface Snapshot {
  version: 1;
  genesis: string;
  program: string;
  week: number;
  start: number;
  end: number;
  prices: Record<string, string>;
  cap: number;
  maxWinners: number;
  pot: string;
  trades: WeekTrade[];
}
export interface Reward {
  wallet: string;
  amount: string;
  proof: string[];
}
export interface Draw {
  /** Kept as the exact text that was hashed. */
  snapshot: string;
  hash: string;
  topUp: string;
  beacon: { chain: string; round: number; signature: string };
  root: string;
  winners: { wallet: string; ticket: string }[];
  rewards: Reward[];
}

/**
 * Tickets follow what a wallet put into each raise this week, less what it
 * sold back. Creators earn none from their own raise.
 */
export function countTickets(
  trades: WeekTrade[],
  prices: Record<string, string>,
  cap = TICKET_CAP,
): Entry[] {
  const spent = trades
    .filter(({ wallet, creator }) => wallet !== creator)
    .reduce((totals, { wallet, mint, payMint, buy, paid }) => {
      const id = `${wallet} ${mint} ${payMint}`;
      const change = buy ? BigInt(paid) : -BigInt(paid);
      return totals.set(id, (totals.get(id) ?? 0n) + change);
    }, new Map<string, bigint>());
  const tickets = [...spent].reduce((totals, [id, amount]) => {
    const [wallet, , payMint] = id.split(" ");
    const price = BigInt(prices[payMint] ?? 0);
    if (amount <= 0n || price <= 0n) return totals;
    return totals.set(
      wallet,
      (totals.get(wallet) ?? 0) + Number(amount / price),
    );
  }, new Map<string, number>());
  return [...tickets]
    .map(([wallet, count]) => ({ wallet, tickets: Math.min(count, cap) }))
    .filter((entry) => entry.tickets > 0)
    .sort((a, b) => (a.wallet < b.wallet ? -1 : 1));
}
export const currentPrices = () =>
  Object.fromEntries(
    PAYMENT_TOKENS.map(({ mint }) => [mint, String(ticketPrice(mint))]),
  );

export const hashText = async (text: string) =>
  hex(await sha(new TextEncoder().encode(text)));

/** Pick winners from the frozen snapshot and randomness published after it. */
export async function settle(text: string, signature: string) {
  const snapshot = JSON.parse(text) as Snapshot;
  const entries = countTickets(snapshot.trades, snapshot.prices, snapshot.cap);
  const total = entries.reduce((sum, { tickets }) => sum + tickets, 0);
  if (!total) throw new Error("Nobody earned a ticket that week.");
  const week = BigInt(snapshot.week);
  const genesis = await sha(new TextEncoder().encode(snapshot.genesis));
  const seed = await sha(
    bytes(
      key(snapshot.program).toBytes(),
      genesis,
      u64(week),
      unhex(await hashText(text)),
      unhex(signature),
    ),
  );
  const winners = await drawTickets(
    entries.map(({ wallet, tickets }) => ({
      wallet,
      tickets: BigInt(tickets),
    })),
    BigInt(Math.min(snapshot.maxWinners, total)),
    seed,
  );
  const prizes = allocatePrizes(winners, BigInt(snapshot.pot));
  const { root, proofs } = await merkle(
    await Promise.all(
      prizes.map(({ wallet, amount }) =>
        claimLeaf(
          programKey.toBytes(),
          genesis,
          week,
          0,
          zeroKey.toBytes(),
          key(wallet).toBytes(),
          amount,
        ),
      ),
    ),
  );
  return {
    root,
    winners,
    rewards: prizes.map(({ wallet, amount }, index) => ({
      wallet,
      amount: amount.toString(),
      proof: proofs[index],
    })),
  };
}
