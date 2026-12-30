import test from "node:test";
import assert from "node:assert/strict";
import { NATIVE_MINT } from "@solana/spl-token";
import { Keypair, type VersionedTransactionResponse } from "@solana/web3.js";
import type { PoolConfig } from "@meteora-ag/dynamic-bonding-curve-sdk";
import { BN } from "@waffles/shared/client";
import {
  checkLabel,
  curveFor,
  keepsWafflesRules,
  parseTerms,
} from "../src/raise/terms";
import { lockSummary, progressPct } from "../src/raise/display";
import {
  decodeTrade,
  readTrades,
  toCandles,
  vaultsOf,
  type Trade,
} from "../src/raise/trades";
import { mockTokenTransaction } from "../src/raise/mock-tokens";
import worker from "../worker";

const form = {
  goal: "50",
  payWith: NATIVE_MINT.toBase58(),
  sharePct: "20",
  lockPct: "5",
  lockDays: "30",
};

test("launch settings carry the creator's published terms", () => {
  const curve = curveFor(parseTerms(form));
  assert.equal(curve.migrationQuoteThreshold.toString(), "50000000000");
  assert.equal(curve.migrationFee.feePercentage, 20);
  assert.equal(curve.migrationFee.creatorFeePercentage, 100);
  assert.equal(curve.creatorPermanentLockedLiquidityPercentage, 100);
  assert.equal(
    curve.lockedVesting.amountPerPeriod.toString(),
    "50000000000000",
  );
  assert.equal(
    curve.lockedVesting.cliffDurationFromMigrationTime.toString(),
    String(30 * 86_400),
  );
});

test("a raise can launch without locked creator tokens", () => {
  const curve = curveFor(parseTerms({ ...form, lockPct: "0", lockDays: "" }));
  assert.equal(curve.lockedVesting.amountPerPeriod.toString(), "0");
});

test("terms outside the allowed range are refused", () => {
  for (const change of [
    { goal: "" },
    { goal: "0" },
    { goal: "-5" },
    { sharePct: "0" },
    { sharePct: "51" },
    { sharePct: "12.5" },
    { lockPct: "21" },
    { lockDays: "0" },
    { payWith: Keypair.generate().publicKey.toBase58() },
  ])
    assert.throws(
      () => parseTerms({ ...form, ...change }),
      JSON.stringify(change),
    );
});

test("launches that break a promise shown on the page are hidden", () => {
  const platform = Keypair.generate().publicKey,
    stranger = Keypair.generate().publicKey;
  const curve = curveFor(parseTerms(form));
  const supply = new BN("1000000000000000");
  // The account Meteora stores for the settings this site launches with.
  const honest = {
    ...curve,
    quoteMint: NATIVE_MINT,
    feeClaimer: platform,
    leftoverReceiver: platform,
    fixedTokenSupplyFlag: 1,
    preMigrationTokenSupply: supply,
    postMigrationTokenSupply: supply,
    tokenUpdateAuthority: curve.tokenUpdateAuthority,
    migrationFeePercentage: curve.migrationFee.feePercentage,
    creatorMigrationFeePercentage: curve.migrationFee.creatorFeePercentage,
    lockedVestingConfig: curve.lockedVesting,
    poolFees: {
      baseFee: {
        cliffFeeNumerator: curve.poolFees.baseFee.cliffFeeNumerator,
        baseFeeMode: 0,
        firstFactor: 0,
        secondFactor: new BN(0),
        thirdFactor: new BN(0),
      },
      dynamicFee: { initialized: 0 },
    },
  };
  const listed = (change: object = {}) =>
    keepsWafflesRules(
      { ...honest, ...change } as unknown as PoolConfig,
      platform,
    );
  const fee = (change: object) => ({
    poolFees: {
      ...honest.poolFees,
      baseFee: { ...honest.poolFees.baseFee, ...change },
    },
  });
  assert.equal(listed(), true);
  const broken: Record<string, object> = {
    "another platform": { feeClaimer: stranger },
    "leftover coins for a stranger": { leftoverReceiver: stranger },
    "coins minted beyond the supply": {
      preMigrationTokenSupply: supply.muln(2),
    },
    "hidden 50% fee": fee({ cliffFeeNumerator: new BN(500_000_000) }),
    "changing fee": fee({ firstFactor: 10 }),
    "liquidity that can be pulled": {
      creatorPermanentLockedLiquidityPercentage: 10,
    },
    "a share above the limit": { migrationFeePercentage: 99 },
    "unknown payment token": { quoteMint: stranger },
    "coins released at the goal": {
      lockedVestingConfig: {
        ...honest.lockedVestingConfig,
        cliffUnlockAmount: new BN(1),
      },
    },
    "several unlock dates": {
      lockedVestingConfig: {
        ...honest.lockedVestingConfig,
        numberOfPeriod: new BN(12),
      },
    },
  };
  for (const [reason, change] of Object.entries(broken))
    assert.equal(listed(change), false, reason);
});

test("names are limited by bytes, not characters", () => {
  assert.doesNotThrow(() => checkLabel("Night Market Film", 32, "name"));
  assert.throws(() => checkLabel("夜".repeat(11), 32, "name"), /too long/);
  assert.throws(() => checkLabel("  ", 10, "ticker"), /Enter a ticker/);
});

test("progress and locks read plainly", () => {
  assert.equal(progressPct({ raised: 1n, goal: 3n }), 33.33);
  assert.equal(
    lockSummary({ lockedTokens: 50_000_000_000_000n, lockSeconds: 86_400 }),
    "5% of token supply locked for 1 day after the goal",
  );
  assert.equal(
    lockSummary({ lockedTokens: 0n, lockSeconds: 0 }),
    "No creator tokens locked",
  );
});

test("only real trades are read from a pool's balance changes", () => {
  const mint = Keypair.generate().publicKey.toBase58(),
    payMint = NATIVE_MINT.toBase58(),
    wallet = Keypair.generate().publicKey;
  const market = () => ({
    mint,
    payMint,
    pools: [Keypair.generate().publicKey, Keypair.generate().publicKey],
  });
  const vaults = vaultsOf(market());
  // The curve of the first address, and the trading pool of the second.
  const curve = vaults[0],
    pool = vaults[3];
  const read = (
    changes: [
      vault: typeof curve,
      side: "coins" | "paid",
      before: string,
      after: string,
    ][],
    err: object | null = null,
  ) => {
    const side = (at: 2 | 3) =>
      changes.map((change, index) => ({
        accountIndex: index + 1,
        uiTokenAmount: { amount: change[at] },
      }));
    return decodeTrade(
      "signature",
      {
        blockTime: 100,
        meta: { err, preTokenBalances: side(2), postTokenBalances: side(3) },
        transaction: {
          message: {
            staticAccountKeys: [
              wallet,
              ...changes.map(([vault, kind]) => vault[kind]),
            ],
          },
        },
      } as unknown as VersionedTransactionResponse,
      vaults,
    );
  };
  const buy = read([
    [curve, "coins", "900", "400"],
    [curve, "paid", "10", "60"],
  ]);
  assert.deepEqual(buy, {
    signature: "signature",
    at: 100,
    buy: true,
    wallet: wallet.toBase58(),
    coins: "500",
    paid: "50",
  });
  const sell = read([
    [pool, "coins", "0", "70"],
    [pool, "paid", "30", "9"],
  ]);
  assert.equal(sell?.buy, false);
  assert.equal(sell?.paid, "21");
  // A creator payout, then opening the trading pool.
  assert.equal(read([[curve, "paid", "60", "0"]]), null);
  assert.equal(
    read([
      [curve, "coins", "400", "0"],
      [curve, "paid", "60", "0"],
      [pool, "coins", "0", "400"],
      [pool, "paid", "0", "60"],
    ]),
    null,
  );
  assert.equal(
    read(
      [
        [curve, "coins", "900", "400"],
        [curve, "paid", "10", "60"],
      ],
      { failed: true },
    ),
    null,
  );
  // A bigger trade in someone else's pool, in the same transaction.
  const [stranger] = vaultsOf(market());
  assert.equal(
    read([
      [curve, "coins", "900", "899"],
      [curve, "paid", "10", "11"],
      [stranger, "coins", "900", "100"],
      [stranger, "paid", "0", "5000"],
    ])?.paid,
    "1",
  );
});

test("candles run oldest to newest and join up", () => {
  const trade = (at: number, paid: string): Trade => ({
    signature: String(at),
    at,
    buy: true,
    wallet: "",
    coins: "1000000",
    paid,
  });
  // One coin for 1, 3 and 2 units of a six-decimal token, newest first.
  const candles = toCandles(
    [trade(130, "2000000"), trade(50, "3000000"), trade(10, "1000000")],
    6,
    6,
  );
  assert.deepEqual(candles, [
    { time: 0, open: 1e9, high: 3e9, low: 1e9, close: 3e9 },
    { time: 120, open: 3e9, high: 3e9, low: 2e9, close: 2e9 },
  ]);
  assert.deepEqual(toCandles([], 6, 6), []);
});

test("a throttled read keeps the trades already read", async () => {
  const mint = Keypair.generate().publicKey;
  const market = {
    mint: mint.toBase58(),
    payMint: NATIVE_MINT.toBase58(),
    pools: [mint],
  };
  const [curve] = vaultsOf(market);
  const balances = (coins: string, paid: string) =>
    [coins, paid].map((amount, index) => ({
      accountIndex: index + 1,
      uiTokenAmount: { amount },
    }));
  const connectionFailingAt = (failing: number) => {
    let requests = 0;
    return {
      getSignaturesForAddress: async () =>
        [3, 2, 1].map((slot) => ({ signature: `s${slot}`, slot, err: null })),
      getTransaction: async () => {
        requests += 1;
        if (requests === failing) throw new Error("429");
        return {
          blockTime: 100,
          meta: {
            err: null,
            preTokenBalances: balances("9", "1"),
            postTokenBalances: balances("4", "6"),
          },
          transaction: {
            message: { staticAccountKeys: [mint, curve.coins, curve.paid] },
          },
        };
      },
    } as unknown as Connection;
  };
  const partial = await readTrades(connectionFailingAt(2), market);
  assert.deepEqual(
    partial.trades.map(({ signature }) => signature),
    ["s3"],
  );
  assert.equal(partial.loading, true);
  await assert.rejects(readTrades(connectionFailingAt(1), market), /429/);
  assert.equal(
    (await readTrades(connectionFailingAt(0), market)).trades.length,
    3,
  );
});

test("the Worker only approves the mock token transaction it builds", async () => {
  const [owner, mint, minter, blockhash] = Array.from({ length: 4 }, () =>
    Keypair.generate(),
  );
  const ask = async (body: object) =>
    worker.fetch(
      new Request("https://waffles.test/v1/mock-tokens", {
        method: "POST",
        body: JSON.stringify(body),
      }) as never,
      {
        UPLOAD_LIMIT: { limit: async () => ({ success: true }) },
        MOCK_MINT_KEY: JSON.stringify([...minter.secretKey]),
      } as never,
      {} as never,
    );
  const address = (key: Keypair) => key.publicKey.toBase58();
  const transaction = mockTokenTransaction(
    owner.publicKey,
    mint.publicKey,
    minter.publicKey,
    address(blockhash),
  );
  const response = await ask({
    owner: address(owner),
    mint: address(mint),
    blockhash: address(blockhash),
  });
  const { signature } = (await response.json()) as { signature: number[] };
  transaction.addSignature(minter.publicKey, Buffer.from(signature));
  transaction.partialSign(owner);
  assert.equal(transaction.verifySignatures(), true);
  assert.equal((await ask({ owner: "nonsense" })).status, 400);
});
