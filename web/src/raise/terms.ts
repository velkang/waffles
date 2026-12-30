import {
  ActivationType,
  BaseFeeMode,
  CollectFeeMode,
  MigrationFeeOption,
  MigrationOption,
  TokenAuthorityOption,
  TokenDecimal,
  TokenType,
  buildCurve,
  type ConfigParameters,
  type PoolConfig,
} from "@meteora-ag/dynamic-bonding-curve-sdk";
import { NATIVE_MINT } from "@solana/spl-token";
import type { PublicKey } from "@solana/web3.js";
import { BN } from "@waffles/shared/client";
import { DAY, parseUnits } from "@waffles/shared/solana";

export const TOKEN_DECIMALS = 6;
export const TOTAL_SUPPLY = 1_000_000_000;
/** 1%, out of Meteora's fee denominator of 1,000,000,000. */
const TRADING_FEE_NUMERATOR = 10_000_000;
export const MAX_SHARE_PCT = 50;
export const MAX_LOCK_PCT = 20;
export const MAX_LOCK_DAYS = 365;

export interface PaymentToken {
  mint: string;
  symbol: string;
  label: string;
  decimals: number;
  /** Who can hand out more of a mock token. Missing for the first ones. */
  minter?: string;
}
const MINTER = import.meta.env?.VITE_MOCK_MINT_AUTHORITY;
const mockToken = (
  mint: string | undefined,
  symbol: string,
  label: string,
  minter?: string,
): PaymentToken[] =>
  mint ? [{ mint, symbol, label, decimals: 6, minter }] : [];

/** What a raise can be priced in. Mock tokens have no real asset behind them. */
export const PAYMENT_TOKENS: PaymentToken[] = [
  { mint: NATIVE_MINT.toBase58(), symbol: "SOL", label: "SOL", decimals: 9 },
  ...mockToken(
    import.meta.env?.VITE_MOCK_STOCK_MINT,
    "mSTOCK",
    "Mock stock token",
    MINTER,
  ),
  ...mockToken(
    import.meta.env?.VITE_MOCK_COLLECTIBLE_MINT,
    "mCARD",
    "Mock collectible token",
    MINTER,
  ),
  // The first mock tokens can't be handed out, but older raises use them.
  ...mockToken(import.meta.env?.VITE_TEST_STOCK_MINT, "tSTOCK", "Old stock"),
  ...mockToken(
    import.meta.env?.VITE_TEST_COLLECTIBLE_MINT,
    "tCARD",
    "Old card",
  ),
];
/** What a new raise can use: SOL, and mock tokens visitors can get. */
export const LAUNCH_TOKENS = PAYMENT_TOKENS.filter(
  ({ mint, minter }) => minter || mint === NATIVE_MINT.toBase58(),
);
export const paymentToken = (mint: string) =>
  PAYMENT_TOKENS.find((token) => token.mint === mint);

export interface RaiseForm {
  goal: string;
  payWith: string;
  sharePct: string;
  lockPct: string;
  lockDays: string;
}
export interface RaiseTerms {
  goal: number;
  payment: PaymentToken;
  sharePct: number;
  lockPct: number;
  lockDays: number;
}
function whole(value: string, min: number, max: number, label: string) {
  const number = Number(value);
  if (!/^\d+$/.test(value.trim()) || number < min || number > max)
    throw new Error(`${label} must be a whole number from ${min} to ${max}.`);
  return number;
}
export function parseTerms(form: RaiseForm): RaiseTerms {
  const payment = paymentToken(form.payWith);
  if (!payment) throw new Error("Choose what people pay with.");
  let units = 0n;
  try {
    units = parseUnits(form.goal, payment.decimals);
  } catch {
    throw new Error("Enter your goal as a number.");
  }
  const goal = Number(units) / 10 ** payment.decimals;
  if (goal < 0.1 || goal > 1_000_000)
    throw new Error(
      `Your goal must be from 0.1 to 1,000,000 ${payment.symbol}.`,
    );
  const lockPct = whole(form.lockPct, 0, MAX_LOCK_PCT, "Locked tokens");
  return {
    goal,
    payment,
    sharePct: whole(form.sharePct, 1, MAX_SHARE_PCT, "Your share"),
    lockPct,
    lockDays: lockPct
      ? whole(form.lockDays, 1, MAX_LOCK_DAYS, "Lock length in days")
      : 0,
  };
}

/** Solana limits names by bytes, so emoji and some scripts use more room. */
export function checkLabel(value: string, maxBytes: number, label: string) {
  const bytes = new TextEncoder().encode(value.trim()).length;
  if (!bytes) throw new Error(`Enter a ${label}.`);
  if (bytes > maxBytes)
    throw new Error(
      `That ${label} is too long for Solana. Emoji and non-Latin letters take more room.`,
    );
}

/** The Meteora launch settings. These are the settings proven on devnet. */
export function curveFor(terms: RaiseTerms): ConfigParameters {
  return buildCurve({
    token: {
      tokenType: TokenType.SPLToken,
      tokenBaseDecimal: TokenDecimal.SIX,
      tokenQuoteDecimal: terms.payment.decimals,
      tokenAuthorityOption: TokenAuthorityOption.Immutable,
      totalTokenSupply: TOTAL_SUPPLY,
      leftover: 0,
    },
    fee: {
      baseFeeParams: {
        baseFeeMode: BaseFeeMode.FeeSchedulerLinear,
        feeSchedulerParam: {
          startingFeeBps: 100,
          endingFeeBps: 100,
          numberOfPeriod: 0,
          totalDuration: 0,
        },
      },
      dynamicFeeEnabled: false,
      collectFeeMode: CollectFeeMode.QuoteToken,
      creatorTradingFeePercentage: 50,
      poolCreationFee: 0,
      enableFirstSwapWithMinFee: false,
    },
    migration: {
      migrationOption: MigrationOption.MET_DAMM_V2,
      migrationFeeOption: MigrationFeeOption.FixedBps100,
      migrationFee: {
        feePercentage: terms.sharePct,
        creatorFeePercentage: 100,
      },
    },
    liquidityDistribution: {
      partnerLiquidityPercentage: 0,
      partnerPermanentLockedLiquidityPercentage: 0,
      creatorLiquidityPercentage: 0,
      creatorPermanentLockedLiquidityPercentage: 100,
    },
    lockedVesting: {
      totalLockedVestingAmount: (TOTAL_SUPPLY * terms.lockPct) / 100,
      numberOfVestingPeriod: terms.lockPct ? 1 : 0,
      cliffUnlockAmount: 0,
      totalVestingDuration: terms.lockPct ? 1 : 0,
      cliffDurationFromMigrationTime: terms.lockDays * DAY,
    },
    activationType: ActivationType.Timestamp,
    percentageSupplyOnMigration: 20,
    migrationQuoteThreshold: terms.goal,
  });
}

/**
 * Anyone can name Waffles as fee claimer, so a launch is only shown when its
 * onchain settings keep every promise the page makes.
 */
export function keepsWafflesRules(config: PoolConfig, platform: PublicKey) {
  const { baseFee, dynamicFee } = config.poolFees;
  const lock = config.lockedVestingConfig;
  const supply = new BN(TOTAL_SUPPLY).muln(10 ** TOKEN_DECIMALS);
  return [
    config.feeClaimer.equals(platform),
    Boolean(paymentToken(config.quoteMint.toBase58())),
    // The whole supply is accounted for: nothing is left over for anyone else.
    config.leftoverReceiver.equals(platform),
    config.fixedTokenSupplyFlag === 1,
    config.preMigrationTokenSupply.eq(supply),
    config.postMigrationTokenSupply.eq(supply),
    config.tokenType === TokenType.SPLToken,
    config.tokenDecimal === TOKEN_DECIMALS,
    config.tokenUpdateAuthority === TokenAuthorityOption.Immutable,
    // A flat 1% trading fee, before and after the goal.
    baseFee.cliffFeeNumerator.eq(new BN(TRADING_FEE_NUMERATOR)),
    baseFee.baseFeeMode === BaseFeeMode.FeeSchedulerLinear,
    baseFee.firstFactor === 0,
    baseFee.secondFactor.isZero(),
    baseFee.thirdFactor.isZero(),
    dynamicFee.initialized === 0,
    config.collectFeeMode === CollectFeeMode.QuoteToken,
    config.migrationFeeOption === MigrationFeeOption.FixedBps100,
    // The creator's share, and a trading pool that stays locked.
    config.migrationFeePercentage <= MAX_SHARE_PCT,
    config.creatorMigrationFeePercentage === 100,
    config.migrationOption === MigrationOption.MET_DAMM_V2,
    config.creatorPermanentLockedLiquidityPercentage +
      config.partnerPermanentLockedLiquidityPercentage ===
      100,
    // One unlock date for all of the creator's locked coins.
    config.activationType === ActivationType.Timestamp,
    lock.cliffUnlockAmount.isZero(),
    lock.numberOfPeriod.lten(1),
    lock.frequency.lten(1),
  ].every(Boolean);
}
