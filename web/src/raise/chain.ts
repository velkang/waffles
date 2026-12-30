import {
  DAMM_V2_MIGRATION_FEE_ADDRESS,
  DYNAMIC_BONDING_CURVE_PROGRAM_ID,
  DynamicBondingCurveClient,
  METAPLEX_PROGRAM_ID,
  MigrationFeeOption,
  SwapMode,
  createDbcProgram,
  deriveDammV2PoolAddress,
  deriveDbcPoolAddress,
  getPriceFromSqrtPrice,
  type PoolConfig,
  type VirtualPool,
} from "@meteora-ag/dynamic-bonding-curve-sdk";
import {
  CP_AMM_PROGRAM_ID,
  CpAmm,
  SwapMode as PoolSwapMode,
  type PoolState,
} from "@meteora-ag/cp-amm-sdk";
import {
  AccountLayout,
  TOKEN_PROGRAM_ID,
  getAssociatedTokenAddressSync,
} from "@solana/spl-token";
import {
  Keypair,
  PublicKey,
  type AccountInfo,
  type Signer,
  type Transaction,
} from "@solana/web3.js";
import { BN } from "@waffles/shared/client";
import { request } from "../api";
import { connection } from "../wallet";
import { mockTokenTransaction } from "./mock-tokens";
import {
  PAYMENT_TOKENS,
  TOKEN_DECIMALS,
  TOTAL_SUPPLY,
  curveFor,
  keepsWafflesRules,
  paymentToken,
  type PaymentToken,
  type RaiseTerms,
} from "./terms";

export type Stage = "raising" | "goal-met" | "ready" | "trading";
export interface Raise {
  mint: string;
  pool: string;
  creator: string;
  name: string;
  symbol: string;
  description: string;
  image: string;
  payment: PaymentToken;
  goal: bigint;
  raised: bigint;
  marketCap: number;
  sharePct: number;
  shareAmount: bigint;
  sharePaid: boolean;
  unclaimedFees: bigint;
  lockedTokens: bigint;
  lockSeconds: number;
  unlockAt: number | null;
  launchedAt: number;
  stage: Stage;
  tradingPool: string;
}
export interface Built {
  transaction: Transaction;
  signers: Signer[];
}

const client = new DynamicBondingCurveClient(connection, "confirmed");
const amm = new CpAmm(connection);
const big = (value: { toString(): string }) => BigInt(value.toString());
const U64_MAX = new BN("18446744073709551615");
const CREATOR_SHARE_PAID = 2;

function platform() {
  const address = import.meta.env.VITE_PLATFORM_WALLET;
  if (!address) throw new Error("VITE_PLATFORM_WALLET is not configured");
  return new PublicKey(address);
}

const metadataAddress = (mint: PublicKey) =>
  PublicKey.findProgramAddressSync(
    [
      new TextEncoder().encode("metadata"),
      METAPLEX_PROGRAM_ID.toBytes(),
      mint.toBytes(),
    ],
    METAPLEX_PROGRAM_ID,
  )[0];
/** Name, symbol and URI follow a one-byte key and two addresses. */
export function decodeMetadata(data: Uint8Array) {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let offset = 65;
  const text = () => {
    const length = view.getUint32(offset, true);
    const value = new TextDecoder().decode(
      data.subarray(offset + 4, offset + 4 + length),
    );
    offset += 4 + length;
    return value.replaceAll("\0", "").trim();
  };
  return { name: text(), symbol: text(), uri: text() };
}
/** Only follow files this site stores; other launches could point anywhere. */
export function ownAsset(uri: unknown, folder: "images" | "metadata") {
  if (typeof uri !== "string") return "";
  try {
    const { pathname } = new URL(uri);
    return new RegExp(`^/v1/assets/${folder}/[a-zA-Z0-9-]+$`).test(pathname)
      ? pathname
      : "";
  } catch {
    return "";
  }
}
async function details(uri: string) {
  const path = ownAsset(uri, "metadata");
  if (!path) return { description: "", image: "" };
  try {
    const response = await fetch(path);
    if (!response.ok) return { description: "", image: "" };
    const data = (await response.json()) as Record<string, unknown>;
    return {
      description: typeof data.description === "string" ? data.description : "",
      image: ownAsset(data.image, "images"),
    };
  } catch {
    return { description: "", image: "" };
  }
}

function stageOf(pool: VirtualPool["poolState"], config: PoolConfig): Stage {
  if (pool.isMigrated) return "trading";
  if (pool.quoteReserve.lt(config.migrationQuoteThreshold)) return "raising";
  // Progress 1 means the creator's tokens still have to be locked.
  return pool.migrationProgress <= 1 ? "goal-met" : "ready";
}
async function toRaise(
  address: PublicKey,
  { poolState: pool }: VirtualPool,
  config: PoolConfig,
  metadata: Uint8Array | undefined,
  poolPrice: BN | undefined,
): Promise<Raise> {
  const payment = paymentToken(config.quoteMint.toBase58())!;
  const token = metadata
    ? decodeMetadata(metadata)
    : { name: "Unnamed", symbol: "?", uri: "" };
  const goal = big(config.migrationQuoteThreshold);
  const reserve = big(pool.quoteReserve);
  const vesting = config.lockedVestingConfig;
  const lockSeconds = Number(vesting.cliffDurationFromMigrationTime);
  const finished = Number(pool.finishCurveTimestamp);
  return {
    mint: pool.baseMint.toBase58(),
    pool: address.toBase58(),
    creator: pool.creator.toBase58(),
    name: token.name,
    symbol: token.symbol,
    ...(await details(token.uri)),
    payment,
    goal,
    raised: reserve < goal ? reserve : goal,
    marketCap:
      getPriceFromSqrtPrice(
        poolPrice ?? pool.sqrtPrice,
        TOKEN_DECIMALS,
        payment.decimals,
      ).toNumber() * TOTAL_SUPPLY,
    sharePct: config.migrationFeePercentage,
    shareAmount: (goal * BigInt(config.migrationFeePercentage)) / 100n,
    sharePaid: (pool.migrationFeeWithdrawStatus & CREATOR_SHARE_PAID) !== 0,
    unclaimedFees: big(pool.creatorQuoteFee),
    lockedTokens:
      big(vesting.cliffUnlockAmount) +
      big(vesting.amountPerPeriod) * big(vesting.numberOfPeriod),
    lockSeconds,
    unlockAt: finished ? finished + lockSeconds : null,
    launchedAt: Number(pool.activationPoint),
    stage: stageOf(pool, config),
    tradingPool: tradingPoolOf(pool, config).toBase58(),
  };
}
const tradingPoolOf = (pool: VirtualPool["poolState"], config: PoolConfig) =>
  deriveDammV2PoolAddress(
    DAMM_V2_MIGRATION_FEE_ADDRESS[MigrationFeeOption.FixedBps100],
    pool.baseMint,
    config.quoteMint,
  );
/** Account names and layouts come from Meteora's published interface. */
const dbc = createDbcProgram(connection, "confirmed");
const ACCOUNTS_PER_CALL = 100;
const HISTORY_PAGE = 1_000;
function decode<T>(name: string, account: AccountInfo<Uint8Array> | null) {
  if (!account?.owner.equals(DYNAMIC_BONDING_CURVE_PROGRAM_ID)) return null;
  try {
    return dbc.coder.accounts.decode<T>(name, Buffer.from(account.data));
  } catch {
    return null;
  }
}

/**
 * Every launch names the platform wallet, so its history lists all of them.
 * This avoids program-wide searches, which public devnet strictly limits.
 * Addresses never change, so each transaction is only read once per browser.
 */
interface Launch {
  mint: string;
  pool: string;
  config: string;
}
/** Every checked transaction, with null for those that launched nothing. */
type History = Map<string, Launch | null>;
// Raise the version when payment tokens are added: launches priced in a token
// the site didn't know yet were remembered as "launched nothing".
const storageKey = () => `waffles-launch-history-v2:${platform().toBase58()}`;
let history: History | undefined;
function launchHistory(): History {
  if (history) return history;
  try {
    history = new Map(JSON.parse(localStorage.getItem(storageKey()) ?? "[]"));
  } catch {
    history = new Map();
  }
  return history;
}
function remember(signature: string, launch: Launch | null) {
  const known = launchHistory().set(signature, launch);
  try {
    localStorage.setItem(storageKey(), JSON.stringify([...known]));
  } catch {
    /* The list still works when storage is unavailable. */
  }
}
const knownLaunches = () =>
  [...launchHistory().values()].filter((launch) => launch !== null);
/** A launch is signed by its new config and coin; the pool address proves it. */
export function launchFrom(
  signers: PublicKey[],
  accounts: PublicKey[],
): Launch | null {
  const present = new Set(accounts.map(String));
  for (const config of signers)
    for (const mint of signers)
      if (config !== mint)
        for (const token of PAYMENT_TOKENS) {
          const pool = deriveDbcPoolAddress(
            new PublicKey(token.mint),
            mint,
            config,
          ).toBase58();
          if (present.has(pool))
            return {
              mint: mint.toBase58(),
              pool,
              config: config.toBase58(),
            };
        }
  return null;
}
/** `complete` refuses a partial list, for uses where a missing raise matters. */
async function findLaunches(complete = false): Promise<Launch[]> {
  const known = launchHistory();
  const page = await connection.getSignaturesForAddress(platform(), {
    limit: HISTORY_PAGE,
  });
  if (complete && page.length === HISTORY_PAGE)
    throw new Error("There are more launches than can be read.");
  // Oldest first, so an interrupted visit resumes where it stopped.
  for (const { signature, err } of page.toReversed()) {
    if (known.has(signature)) continue;
    if (err) {
      remember(signature, null);
      continue;
    }
    // The raffle script starts with no saved history, so it paces every read.
    if (complete) await new Promise((resolve) => setTimeout(resolve, 1_200));
    const message = (
      await connection.getTransaction(signature, {
        commitment: "confirmed",
        maxSupportedTransactionVersion: 0,
      })
    )?.transaction.message;
    // Not readable yet: leave it for the next refresh.
    if (!message && complete)
      throw new Error("A launch isn’t readable yet. Try again soon.");
    if (!message) continue;
    const signers = message.header.numRequiredSignatures;
    remember(
      signature,
      launchFrom(
        message.staticAccountKeys.slice(0, signers),
        message.staticAccountKeys,
      ),
    );
  }
  return knownLaunches();
}
async function readAccounts(addresses: PublicKey[]) {
  const accounts: (AccountInfo<Uint8Array> | null)[] = [];
  for (let i = 0; i < addresses.length; i += ACCOUNTS_PER_CALL)
    accounts.push(
      ...(await connection.getMultipleAccountsInfo(
        addresses.slice(i, i + ACCOUNTS_PER_CALL),
      )),
    );
  return accounts;
}
function poolPrice(account: AccountInfo<Uint8Array> | null) {
  if (!account?.owner.equals(CP_AMM_PROGRAM_ID)) return undefined;
  return amm._program.coder.accounts.decode<PoolState>(
    "pool",
    Buffer.from(account.data),
  ).sqrtPrice;
}
type Found = { address: PublicKey; pool: VirtualPool; config: PoolConfig };
async function withMetadata(found: Found[]) {
  const accounts = await readAccounts(
    found.flatMap(({ pool: { poolState }, config }) => [
      metadataAddress(poolState.baseMint),
      tradingPoolOf(poolState, config),
    ]),
  );
  return Promise.all(
    found.map(({ address, pool, config }, index) =>
      toRaise(
        address,
        pool,
        config,
        accounts[index * 2]?.data,
        pool.poolState.isMigrated
          ? poolPrice(accounts[index * 2 + 1])
          : undefined,
      ),
    ),
  );
}

async function readAll(launches: Launch[]): Promise<Raise[]> {
  const accounts = await readAccounts(
    launches.flatMap(({ pool, config }) => [
      new PublicKey(pool),
      new PublicKey(config),
    ]),
  );
  const found = launches.flatMap((launch, index) => {
    const pool = decode<VirtualPool>("virtualPool", accounts[index * 2]);
    const config = decode<PoolConfig>("poolConfig", accounts[index * 2 + 1]);
    return pool &&
      config &&
      pool.poolState.config.equals(new PublicKey(launch.config)) &&
      keepsWafflesRules(config, platform())
      ? [{ address: new PublicKey(launch.pool), pool, config }]
      : [];
  });
  return withMetadata(found);
}
export async function listRaises(): Promise<Raise[]> {
  return (await readAll(await findLaunches())).sort(
    (a, b) => b.launchedAt - a.launchedAt,
  );
}
/** Every raise, or an error if any can't be read. Used by the raffle. */
export const listEveryRaise = async () => readAll(await findLaunches(true));
export async function readRaise(mint: string): Promise<Raise | null> {
  const isMint = (launch: Launch) => launch.mint === mint;
  const launch =
    knownLaunches().find(isMint) ?? (await findLaunches()).find(isMint);
  return launch ? ((await readAll([launch]))[0] ?? null) : null;
}

/** Coins this wallet can spend, by coin address. */
export async function readHoldings(owner: PublicKey) {
  const { value } = await connection.getTokenAccountsByOwner(owner, {
    programId: TOKEN_PROGRAM_ID,
  });
  return value.reduce((holdings, { account }) => {
    const { mint, amount } = AccountLayout.decode(account.data);
    const key = mint.toBase58();
    return holdings.set(key, (holdings.get(key) ?? 0n) + amount);
  }, new Map<string, bigint>());
}

export async function launchRaise(
  creator: PublicKey,
  coin: { name: string; symbol: string; uri: string },
  terms: RaiseTerms,
): Promise<Built & { mint: string }> {
  const config = Keypair.generate(),
    baseMint = Keypair.generate();
  const transaction = await client.partner.createConfigAndPool({
    ...curveFor(terms),
    config: config.publicKey,
    feeClaimer: platform(),
    leftoverReceiver: platform(),
    quoteMint: new PublicKey(terms.payment.mint),
    payer: creator,
    preCreatePoolParam: {
      ...coin,
      poolCreator: creator,
      baseMint: baseMint.publicKey,
    },
  });
  return {
    transaction,
    signers: [config, baseMint],
    mint: baseMint.publicKey.toBase58(),
  };
}

export interface Quote {
  output: bigint;
  spent: bigint;
}
const nowPoint = () => new BN(Math.floor(Date.now() / 1000));
export async function quoteTrade(
  raise: Raise,
  buy: boolean,
  amount: bigint,
): Promise<Quote> {
  const amountIn = new BN(amount.toString());
  if (raise.stage === "trading") {
    const poolState = await amm.fetchPoolState(
      new PublicKey(raise.tradingPool),
    );
    const result = amm.getQuote2({
      inputTokenMint: new PublicKey(buy ? raise.payment.mint : raise.mint),
      slippage: 0,
      currentPoint: nowPoint(),
      poolState,
      tokenADecimal: TOKEN_DECIMALS,
      tokenBDecimal: raise.payment.decimals,
      hasReferral: false,
      swapMode: PoolSwapMode.ExactIn,
      amountIn,
    });
    return { output: big(result.outputAmount), spent: amount };
  }
  const virtualPool = await client.state.getPool(raise.pool);
  const config =
    virtualPool &&
    (await client.state.getPoolConfig(virtualPool.poolState.config));
  if (!virtualPool || !config) throw new Error("This raise is unavailable.");
  const result = client.pool.swapQuote2({
    virtualPool,
    config,
    swapBaseForQuote: !buy,
    currentPoint: nowPoint(),
    slippageBps: 0,
    swapMode: SwapMode.PartialFill,
    amountIn,
  });
  // The last buyer only pays up to the goal; the rest never leaves the wallet.
  return {
    output: big(result.outputAmount),
    spent: big(result.includedFeeInputAmount),
  };
}
export async function trade(
  owner: PublicKey,
  raise: Raise,
  buy: boolean,
  amount: bigint,
  minimum: bigint,
): Promise<Built> {
  const amountIn = new BN(amount.toString()),
    minimumAmountOut = new BN(minimum.toString());
  if (raise.stage !== "trading")
    return {
      transaction: await client.pool.swap2({
        owner,
        pool: new PublicKey(raise.pool),
        swapBaseForQuote: !buy,
        referralTokenAccount: null,
        swapMode: SwapMode.PartialFill,
        amountIn,
        minimumAmountOut,
      }),
      signers: [],
    };
  const pool = new PublicKey(raise.tradingPool),
    state = await amm.fetchPoolState(pool);
  const coin = new PublicKey(raise.mint),
    payment = new PublicKey(raise.payment.mint);
  return {
    transaction: await amm.swap({
      payer: owner,
      pool,
      inputTokenMint: buy ? payment : coin,
      outputTokenMint: buy ? coin : payment,
      amountIn,
      minimumAmountOut,
      tokenAMint: state.tokenAMint,
      tokenBMint: state.tokenBMint,
      tokenAVault: state.tokenAVault,
      tokenBVault: state.tokenBVault,
      tokenAProgram: TOKEN_PROGRAM_ID,
      tokenBProgram: TOKEN_PROGRAM_ID,
      referralTokenAccount: null,
    }),
    signers: [],
  };
}

/** Mock tokens for a wallet that has no account for them yet. Waffles' Worker approves the mint. */
export async function getMockTokens(owner: PublicKey, token: PaymentToken) {
  const mint = new PublicKey(token.mint);
  if (
    await connection.getAccountInfo(getAssociatedTokenAddressSync(mint, owner))
  )
    throw new Error(`This wallet has already had its ${token.symbol}.`);
  const minter = new PublicKey(token.minter!);
  const transaction = mockTokenTransaction(owner, mint, minter);
  return {
    transaction,
    signers: [],
    cosign: async () => {
      const { signature } = await request<{ signature: number[] }>(
        "/v1/mock-tokens",
        {
          method: "POST",
          body: JSON.stringify({
            owner: owner.toBase58(),
            mint: token.mint,
            blockhash: transaction.recentBlockhash,
          }),
        },
      );
      transaction.addSignature(minter, Buffer.from(signature));
    },
  };
}

/** Anyone can finish a raise that met its goal. Devnet has no Meteora keeper. */
export async function lockCreatorTokens(
  payer: PublicKey,
  raise: Raise,
): Promise<Built> {
  return {
    transaction: await client.migration.createLocker({
      payer,
      pool: new PublicKey(raise.pool),
    }),
    signers: [],
  };
}
export async function openTradingPool(
  payer: PublicKey,
  raise: Raise,
): Promise<Built> {
  const built = await client.migration.migrateToDammV2({
    payer,
    pool: new PublicKey(raise.pool),
  });
  return {
    transaction: built.transaction,
    signers: [built.firstPositionNftKeypair, built.secondPositionNftKeypair],
  };
}
export async function takeShare(
  creator: PublicKey,
  raise: Raise,
): Promise<Built> {
  return {
    transaction: await client.creator.creatorWithdrawMigrationFee({
      pool: new PublicKey(raise.pool),
      sender: creator,
    }),
    signers: [],
  };
}
export async function claimFees(
  creator: PublicKey,
  raise: Raise,
): Promise<Built> {
  return {
    transaction: await client.creator.claimCreatorTradingFee({
      creator,
      payer: creator,
      pool: new PublicKey(raise.pool),
      maxBaseAmount: U64_MAX,
      maxQuoteAmount: U64_MAX,
    }),
    signers: [],
  };
}
/** Waffles' own trading fees, claimed by the raffle script. */
export async function claimPlatformFees(raise: Raise) {
  const pool = await client.state.getPool(raise.pool);
  const fees = big(pool?.poolState.partnerQuoteFee ?? 0);
  if (!fees) return null;
  return {
    fees,
    transaction: await client.partner.claimPartnerTradingFee({
      feeClaimer: platform(),
      payer: platform(),
      pool: new PublicKey(raise.pool),
      maxBaseAmount: new BN(0),
      maxQuoteAmount: U64_MAX,
    }),
  };
}
