import { deriveTokenVaultAddress } from "@meteora-ag/cp-amm-sdk";
import { deriveDbcTokenVaultAddress } from "@meteora-ag/dynamic-bonding-curve-sdk";
import {
  PublicKey,
  type Connection,
  type TokenBalance,
  type VersionedTransactionResponse,
} from "@solana/web3.js";
import { TOTAL_SUPPLY } from "./terms";

export interface Trade {
  signature: string;
  at: number;
  buy: boolean;
  wallet: string;
  /** Raw token units, kept as text so trades can be stored in the browser. */
  coins: string;
  paid: string;
}
export interface TradeHistory {
  trades: Trade[];
  loading: boolean;
  capped: boolean;
}
export interface Candle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
}
export interface Market {
  mint: string;
  payMint: string;
  pools: PublicKey[];
}

/**
 * The accounts holding a pool's coins and payment. Every Meteora pool shares
 * one owner, so trades must be read from these exact accounts.
 */
export function vaultsOf({ mint, payMint, pools }: Market) {
  const [coin, payment] = [new PublicKey(mint), new PublicKey(payMint)];
  return pools.flatMap((pool) => [
    {
      coins: deriveDbcTokenVaultAddress(pool, coin).toBase58(),
      paid: deriveDbcTokenVaultAddress(pool, payment).toBase58(),
    },
    {
      coins: deriveTokenVaultAddress(coin, pool).toBase58(),
      paid: deriveTokenVaultAddress(payment, pool).toBase58(),
    },
  ]);
}
const HISTORY_LIMIT = 100;
// Public devnet allows about ten transaction reads every ten seconds.
const READS_PER_REFRESH = 7;
const REQUESTS_PER_REFRESH = 10;

/**
 * A trade moves coins and payment in opposite directions through a pool.
 * Launches, payouts, locks and pool openings never do, so they are skipped.
 */
export function decodeTrade(
  signature: string,
  tx: VersionedTransactionResponse,
  vaults: ReturnType<typeof vaultsOf>,
): Trade | null {
  if (!tx.meta || tx.meta.err || !tx.blockTime) return null;
  const { preTokenBalances, postTokenBalances, loadedAddresses } = tx.meta;
  const accounts = [
    ...tx.transaction.message.staticAccountKeys,
    ...(loadedAddresses?.writable ?? []),
    ...(loadedAddresses?.readonly ?? []),
  ].map(String);
  const change = (vault: string) => {
    const amount = (balances: TokenBalance[] | null | undefined) =>
      BigInt(
        balances?.find((entry) => accounts[entry.accountIndex] === vault)
          ?.uiTokenAmount.amount ?? 0,
      );
    return amount(postTokenBalances) - amount(preTokenBalances);
  };
  for (const vault of vaults) {
    const coins = change(vault.coins),
      paid = change(vault.paid);
    if (coins * paid >= 0n) continue;
    const buy = coins < 0n;
    return {
      signature,
      at: tx.blockTime,
      buy,
      wallet: tx.transaction.message.staticAccountKeys[0].toBase58(),
      coins: String(buy ? -coins : coins),
      paid: String(buy ? paid : -paid),
    };
  }
  return null;
}

type Known = Map<string, Trade | null>;
const storageKey = (mint: string) => `waffles-trades:${mint}`;
function knownTrades(mint: string): Known {
  try {
    return new Map(JSON.parse(localStorage.getItem(storageKey(mint)) ?? "[]"));
  } catch {
    return new Map();
  }
}
/** Newest trades first. Older ones fill in over the next few refreshes. */
export async function readTrades(
  connection: Connection,
  market: Market,
): Promise<TradeHistory> {
  const pages = await Promise.all(
    market.pools.map((pool) =>
      connection.getSignaturesForAddress(pool, { limit: HISTORY_LIMIT }),
    ),
  );
  const signatures = [
    ...new Set(
      pages
        .flat()
        .filter(({ err }) => !err)
        .sort((a, b) => b.slot - a.slot)
        .map(({ signature }) => signature),
    ),
  ];
  const vaults = vaultsOf(market);
  const saved = knownTrades(market.mint);
  const known: Known = new Map(
    signatures
      .filter((signature) => saved.has(signature))
      .map((signature) => [signature, saved.get(signature) ?? null]),
  );
  const unread = signatures.filter((signature) => !known.has(signature));
  let read = 0;
  for (const signature of unread.slice(0, REQUESTS_PER_REFRESH)) {
    if (read === READS_PER_REFRESH) break;
    try {
      const tx = await connection.getTransaction(signature, {
        commitment: "confirmed",
        maxSupportedTransactionVersion: 0,
      });
      // Not readable yet: skip it now and ask again next time.
      if (!tx?.blockTime) continue;
      known.set(signature, decodeTrade(signature, tx, vaults));
      read += 1;
    } catch (error) {
      // Usually throttling. Keep what was read and carry on next time.
      if (!known.size) throw error;
      break;
    }
  }
  try {
    localStorage.setItem(storageKey(market.mint), JSON.stringify([...known]));
  } catch {
    /* Trades are read again next time when storage is unavailable. */
  }
  return {
    trades: signatures.flatMap((signature) => known.get(signature) ?? []),
    loading: known.size < signatures.length,
    capped: pages.some((page) => page.length === HISTORY_LIMIT),
  };
}

const INTERVALS = [60, 300, 900, 3_600, 14_400, 86_400];
const MAX_CANDLES = 120;
/** Market cap candles, which read better than a tiny price per coin. */
export function toCandles(
  trades: Trade[],
  coinDecimals: number,
  payDecimals: number,
): Candle[] {
  if (!trades.length) return [];
  const span = trades[0].at - trades[trades.length - 1].at;
  const interval =
    INTERVALS.find((seconds) => span / seconds <= MAX_CANDLES) ??
    INTERVALS[INTERVALS.length - 1];
  const scale = (TOTAL_SUPPLY * 10 ** coinDecimals) / 10 ** payDecimals;
  return trades.toReversed().reduce<Candle[]>((candles, trade) => {
    const price = (Number(trade.paid) / Number(trade.coins)) * scale;
    const time = Math.floor(trade.at / interval) * interval;
    const last = candles.at(-1);
    if (last?.time === time)
      return [
        ...candles.slice(0, -1),
        {
          ...last,
          high: Math.max(last.high, price),
          low: Math.min(last.low, price),
          close: price,
        },
      ];
    const open = last?.close ?? price;
    return [
      ...candles,
      {
        time,
        open,
        high: Math.max(open, price),
        low: Math.min(open, price),
        close: price,
      },
    ];
  }, []);
}
