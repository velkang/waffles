import test from "node:test";
import assert from "node:assert/strict";
import { NATIVE_MINT } from "@solana/spl-token";
import { Keypair } from "@solana/web3.js";
import { PROGRAM_ID } from "@waffles/shared/solana";
import {
  countTickets,
  currentPrices,
  settle,
  weekAt,
  weekBounds,
  type Snapshot,
  type WeekTrade,
} from "../src/raise/raffle";

const SOL = NATIVE_MINT.toBase58();
const address = () => Keypair.generate().publicKey.toBase58();
const [ana, ben, creator, raise, other] = Array.from({ length: 5 }, address);
const trade = (change: Partial<WeekTrade>): WeekTrade => ({
  signature: "s",
  mint: raise,
  payMint: SOL,
  creator,
  wallet: ana,
  buy: true,
  paid: "100000000",
  ...change,
});
const tickets = (trades: WeekTrade[]) =>
  Object.fromEntries(
    countTickets(trades, currentPrices()).map((e) => [e.wallet, e.tickets]),
  );

test("a raffle week lasts ten minutes and matches the contract's numbering", () => {
  const { start, end } = weekBounds(weekAt(1_798_500_000));
  assert.equal(end - start, 600);
  assert.equal(weekAt(start), weekAt(end - 1));
  assert.equal(weekAt(end), weekAt(start) + 1);
  assert.equal((start - 345_600) % 600, 0);
});

test("tickets follow what was put in, less what was sold back", () => {
  assert.deepEqual(tickets([trade({})]), { [ana]: 10 });
  assert.deepEqual(
    tickets([trade({}), trade({ buy: false, paid: "60000000" })]),
    { [ana]: 4 },
  );
  // Selling old coins never goes below zero or cancels another raise.
  assert.deepEqual(
    tickets([
      trade({}),
      trade({ mint: other, buy: false, paid: "9000000000" }),
    ]),
    { [ana]: 10 },
  );
});

test("creators, unknown tokens and oversized buys can't inflate tickets", () => {
  assert.deepEqual(tickets([trade({ wallet: creator })]), {});
  assert.deepEqual(tickets([trade({ payMint: other })]), {});
  assert.deepEqual(tickets([trade({ paid: "500000000000" })]), { [ana]: 1000 });
});

const snapshot = (trades: WeekTrade[]) =>
  JSON.stringify({
    version: 1,
    genesis: "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG",
    program: PROGRAM_ID,
    week: 1,
    ...weekBounds(1),
    prices: currentPrices(),
    cap: 1000,
    maxWinners: 3,
    pot: "100000001",
    trades,
  } satisfies Snapshot);

test("the same snapshot and randomness always give the same winners", async () => {
  const text = snapshot([trade({}), trade({ wallet: ben })]);
  const first = await settle(text, "ab".repeat(48));
  assert.deepEqual(await settle(text, "ab".repeat(48)), first);
  assert.equal(first.winners.length, 3);
  assert.equal(
    first.rewards.reduce((sum, { amount }) => sum + BigInt(amount), 0n),
    100_000_001n,
  );
  const changed = await settle(
    snapshot([trade({}), trade({ wallet: ben, paid: "110000000" })]),
    "ab".repeat(48),
  );
  assert.notEqual(changed.root, first.root);
});

test("a week without tickets has no draw", async () => {
  await assert.rejects(settle(snapshot([]), "ab".repeat(48)), /Nobody/);
});
