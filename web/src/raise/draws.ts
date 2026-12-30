import type { Connection } from "@solana/web3.js";
import { PublicKey } from "@solana/web3.js";
import {
  configAddress,
  distributionAddress,
  fundAddress,
  pda,
  program,
  zeroKey,
} from "@waffles/shared/client";
import { hex, sha, unhex } from "@waffles/shared/rewards";
import type { Raise } from "./chain";
import {
  hashText,
  settle,
  weekBounds,
  type Draw,
  type Snapshot,
  type WeekTrade,
} from "./raffle";
import { decodeTrade, vaultsOf } from "./trades";

const HISTORY_LIMIT = 1_000;
// Public devnet allows about ten requests of each kind every ten seconds.
const PAUSE = 1_200;
const pause = () => new Promise((resolve) => setTimeout(resolve, PAUSE));
/** Confirmed trades never change, so each one is read once per visit. */
const seen = new Map<string, WeekTrade | null>();

/** Every trade made in a raise that week, before it met its goal. */
export async function readWeekTrades(
  connection: Connection,
  raises: Raise[],
  week: number,
): Promise<WeekTrade[]> {
  const { start, end } = weekBounds(week);
  const trades: WeekTrade[] = [];
  for (const { mint, pool, creator, payment } of raises) {
    const page = await connection.getSignaturesForAddress(new PublicKey(pool), {
      limit: HISTORY_LIMIT,
    });
    const oldest = page.at(-1)?.blockTime ?? 0;
    if (page.length === HISTORY_LIMIT && oldest >= start)
      throw new Error("This week has more trades than can be counted.");
    const vaults = vaultsOf({
      mint,
      payMint: payment.mint,
      pools: [new PublicKey(pool)],
    });
    for (const { signature, err, blockTime } of page) {
      // One transaction can trade in several raises.
      const id = `${mint} ${signature}`;
      if (err || !blockTime || blockTime < start || blockTime >= end) continue;
      if (!seen.has(id)) {
        await pause();
        const tx = await connection.getTransaction(signature, {
          commitment: "confirmed",
          maxSupportedTransactionVersion: 0,
        });
        if (!tx) throw new Error("A trade isn’t readable yet. Try again soon.");
        const trade = decodeTrade(signature, tx, vaults);
        seen.set(
          id,
          trade && {
            signature,
            mint,
            payMint: payment.mint,
            creator,
            wallet: trade.wallet,
            buy: trade.buy,
            paid: trade.paid,
          },
        );
      }
      const known = seen.get(id);
      if (known) trades.push(known);
    }
    await pause();
  }
  return trades.sort((a, b) =>
    `${a.signature}${a.mint}` < `${b.signature}${b.mint}` ? -1 : 1,
  );
}

export async function readPot(connection: Connection, week: number) {
  const fund = await program(connection).account.fund.fetchNullable(
    fundAddress(0, zeroKey, week),
  );
  return BigInt(fund?.amount.toString() ?? "0");
}

/** Prizes this wallet won and has not collected yet. */
export async function unclaimedPrizes(
  connection: Connection,
  draws: Draw[],
  wallet: string,
) {
  const won = draws.flatMap((draw) => {
    const { week } = JSON.parse(draw.snapshot) as Snapshot;
    const reward = draw.rewards.find((entry) => entry.wallet === wallet);
    return reward
      ? [{ week, reward, distribution: distributionAddress(0, zeroKey, week) }]
      : [];
  });
  if (!won.length) return [];
  const receipts = await connection.getMultipleAccountsInfo(
    won.map(({ distribution }) =>
      pda("receipt", distribution, new PublicKey(wallet)),
    ),
  );
  return won.filter((_, index) => !receipts[index]);
}

const DRAND = "https://api.drand.sh";
/** Redo a published draw and compare each step with Solana and Drand. */
export async function checkDraw(connection: Connection, draw: Draw) {
  const snapshot = JSON.parse(draw.snapshot) as Snapshot;
  const accounts = program(connection).account;
  const [onchain, config, beacon] = await Promise.all([
    accounts.distribution.fetch(distributionAddress(0, zeroKey, snapshot.week)),
    accounts.config.fetch(configAddress()),
    fetch(`${DRAND}/${draw.beacon.chain}/public/${draw.beacon.round}`).then(
      (response) => response.json() as Promise<{ signature: string }>,
    ),
  ]);
  const same = (actual: number[], expected: string) =>
    hex(Uint8Array.from(actual)) === expected;
  const result = await settle(draw.snapshot, draw.beacon.signature);
  return [
    {
      label: "The ticket list matches the one stored on Solana before the draw",
      passed:
        same(onchain.snapshot, await hashText(draw.snapshot)) &&
        same(config.genesis, await hashText(snapshot.genesis)),
    },
    {
      label: "The random number is the one Drand published",
      passed:
        beacon.signature === draw.beacon.signature &&
        onchain.drandRound.toNumber() === draw.beacon.round &&
        same(
          onchain.signatureHash,
          hex(await sha(unhex(draw.beacon.signature))),
        ),
    },
    {
      label: "Picking the winners again gives the same prizes",
      passed:
        same(onchain.root, result.root) &&
        onchain.amount.toString() === snapshot.pot &&
        JSON.stringify(result.rewards) === JSON.stringify(draw.rewards),
    },
  ];
}
