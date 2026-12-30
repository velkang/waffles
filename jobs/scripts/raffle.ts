/**
 * Runs the devnet raffle. Usage, from the repository root:
 *   pnpm raffle fund [extra SOL]   collect Meteora fees and add half to the pot
 *   pnpm raffle draw [week]        wait for the week to end, then draw it
 * Set RAFFLE_PLATFORM_KEY to the platform wallet's key file for `fund`.
 * Draws are published to local storage unless RAFFLE_PUBLISH=remote.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  Connection,
  Keypair,
  SystemProgram,
  Transaction,
  sendAndConfirmTransaction,
  type PublicKey,
  type TransactionInstruction,
} from "@solana/web3.js";
import {
  BN,
  configAddress,
  distributionAddress,
  eventAccounts,
  fundAddress,
  makeInstruction,
  program,
  zeroKey,
} from "@waffles/shared/client";
import { hex, unhex } from "@waffles/shared/rewards";
import { LAMPORTS, PROGRAM_ID, parseUnits } from "@waffles/shared/solana";
import { fetchBeacon, quicknetClient, roundAt, roundTime } from "drand-client";
import { claimPlatformFees, listEveryRaise } from "../../web/src/raise/chain";
import { readPot, readWeekTrades } from "../../web/src/raise/draws";
import {
  MAX_WINNERS,
  RAFFLE_WEEK,
  TICKET_CAP,
  countTickets,
  currentPrices,
  hashText,
  settle,
  weekAt,
  weekBounds,
  type Draw,
  type Snapshot,
} from "../../web/src/raise/raffle";

const root = process.cwd();
const folder = join(root, ".wrangler/raffle");
const connection = new Connection(
  process.env.SOLANA_RPC_URL ?? "https://api.devnet.solana.com",
  "confirmed",
);
const say = (text: string) => process.stdout.write(`${text}\n`);
const now = () => Math.floor(Date.now() / 1000);
const until = (time: number) =>
  new Promise((resolve) =>
    setTimeout(resolve, Math.max(0, time - now()) * 1000),
  );
const loadKey = (path: string) =>
  Keypair.fromSecretKey(
    Uint8Array.from(JSON.parse(readFileSync(path, "utf8")) as number[]),
  );
const send = (instructions: TransactionInstruction[], signer: Keypair) =>
  sendAndConfirmTransaction(
    connection,
    new Transaction().add(...instructions),
    [signer],
    { commitment: "confirmed" },
  );
const file = (name: string) => join(folder, name);
const topUpFile = (week: number) => file(`${week}.topup`);
const savedTopUp = (week: number) =>
  existsSync(topUpFile(week)) ? readFileSync(topUpFile(week), "utf8") : "0";

/** Instructions that add SOL to the current week's pot. */
async function deposit(payer: PublicKey, amount: bigint) {
  const week = weekAt(now());
  const raffle = fundAddress(0, zeroKey, week);
  const accounts = { payer, systemProgram: SystemProgram.programId };
  return {
    week,
    instructions: [
      await makeInstruction(
        connection,
        "initFund",
        [0, zeroKey, new BN(week)],
        { ...accounts, fund: raffle },
      ),
      await makeInstruction(
        connection,
        "fundRaffle",
        [new BN(amount.toString())],
        { ...accounts, raffle },
      ),
    ],
  };
}
async function fund(extra = "0") {
  const path = process.env.RAFFLE_PLATFORM_KEY;
  if (!path) throw new Error("Set RAFFLE_PLATFORM_KEY");
  const platform = loadKey(path);
  const topUp = parseUnits(extra, 9);
  // Each claim adds its half to the pot in the same transaction, so collected
  // fees can't be left behind if the script stops.
  for (const raise of await listEveryRaise()) {
    if (raise.payment.symbol !== "SOL") continue;
    const claim = await claimPlatformFees(raise);
    if (!claim || claim.fees < 2n) continue;
    const half = claim.fees / 2n;
    const { week, instructions } = await deposit(platform.publicKey, half);
    const signature = await send(
      [...claim.transaction.instructions, ...instructions],
      platform,
    );
    say(`Week ${week}: ${half} lamports from ${raise.name} (${signature})`);
  }
  if (!topUp) return;
  const { week, instructions } = await deposit(platform.publicKey, topUp);
  // Recorded first, so test SOL is never left out of the published draw.
  writeFileSync(topUpFile(week), String(BigInt(savedTopUp(week)) + topUp));
  const signature = await send(instructions, platform);
  say(`Week ${week}: ${extra} test SOL added (${signature})`);
}
/** A pot nobody has tickets for moves to the following week. */
async function rollOver(week: number, pot: bigint, finalizer: Keypair) {
  const destination = fundAddress(0, zeroKey, week + 1);
  const signature = await send(
    [
      await makeInstruction(
        connection,
        "initFund",
        [0, zeroKey, new BN(week + 1)],
        {
          payer: finalizer.publicKey,
          fund: destination,
          systemProgram: SystemProgram.programId,
        },
      ),
      await makeInstruction(connection, "moveFund", [new BN(pot.toString())], {
        finalizer: finalizer.publicKey,
        config: configAddress(),
        source: fundAddress(0, zeroKey, week),
        destination,
        ...eventAccounts(),
      }),
    ],
    finalizer,
  );
  writeFileSync(
    topUpFile(week + 1),
    String(BigInt(savedTopUp(week + 1)) + BigInt(savedTopUp(week))),
  );
  say(`Week ${week}: no tickets, so its pot moved on (${signature})`);
}

/** Store the ticket list's hash onchain, before the random number exists. */
async function freeze(week: number, finalizer: Keypair) {
  const path = file(`${week}.snapshot`);
  const distribution = distributionAddress(0, zeroKey, week);
  if (!existsSync(path)) {
    const pot = await readPot(connection, week);
    if (!pot) throw new Error(`Week ${week} has no pot.`);
    writeFileSync(
      path,
      JSON.stringify({
        version: 1,
        genesis: await connection.getGenesisHash(),
        program: PROGRAM_ID,
        week,
        ...weekBounds(week),
        prices: currentPrices(),
        cap: TICKET_CAP,
        maxWinners: MAX_WINNERS,
        pot: pot.toString(),
        trades: await readWeekTrades(connection, await listEveryRaise(), week),
      } satisfies Snapshot),
    );
  }
  const snapshot = readFileSync(path, "utf8");
  const { trades, prices, pot } = JSON.parse(snapshot) as Snapshot;
  if (!countTickets(trades, prices).length) {
    await rollOver(week, BigInt(pot), finalizer);
    return null;
  }
  const hash = await hashText(snapshot);
  if (!(await connection.getAccountInfo(distribution))) {
    const signature = await send(
      [
        await makeInstruction(
          connection,
          "prepareDistribution",
          [new BN(week), 0, zeroKey, new BN(pot), Array.from(unhex(hash))],
          {
            finalizer: finalizer.publicKey,
            config: configAddress(),
            source: fundAddress(0, zeroKey, week),
            distribution,
            systemProgram: SystemProgram.programId,
            ...eventAccounts(),
          },
        ),
      ],
      finalizer,
    );
    say(`Week ${week}: ticket list frozen (${signature})`);
  }
  return { snapshot, hash, distribution };
}
async function randomness(after: number) {
  const client = quicknetClient();
  const info = await client.chain().info();
  const first = roundAt(after * 1000, info);
  const round = roundTime(info, first) > after * 1000 ? first : first + 1;
  await until(Math.ceil(roundTime(info, round) / 1000) + 2);
  // The Drand client checks the signature before returning it.
  const { signature } = await fetchBeacon(client, round);
  return {
    chain: info.hash,
    round,
    signature,
    time: roundTime(info, round) / 1000,
  };
}
function publish(week: number, draw: Draw) {
  const path = file(`${week}.json`);
  writeFileSync(path, JSON.stringify(draw));
  const target =
    process.env.RAFFLE_PUBLISH === "remote"
      ? ["--remote"]
      : ["--local", "--persist-to", "../.wrangler/state"];
  execFileSync(
    "npx",
    [
      "wrangler",
      "r2",
      "object",
      "put",
      `waffles-devnet/raffle/${week}.json`,
      `--file=${path}`,
      "--content-type=application/json",
      ...target,
    ],
    { cwd: join(root, "web"), stdio: "inherit" },
  );
}
async function draw(week = weekAt(now())) {
  const finalizer = loadKey(
    process.env.RAFFLE_FINALIZER_KEY ??
      join(root, "solana/keys/devnet-finalizer.keypair.json"),
  );
  const { end } = weekBounds(week);
  if (now() < end) say(`Week ${week} ends in ${end - now()} seconds.`);
  // Leave time for the week's last trades to be readable everywhere.
  await until(end + 20);
  const frozen = await freeze(week, finalizer);
  if (!frozen) return;
  const { snapshot, hash, distribution } = frozen;
  const onchain =
    await program(connection).account.distribution.fetch(distribution);
  const text = (value: number[]) => hex(Uint8Array.from(value));
  if (text(onchain.snapshot) !== hash)
    throw new Error("The saved ticket list differs from the one onchain.");
  const beacon = await randomness(onchain.beaconAfter.toNumber());
  const result = await settle(snapshot, beacon.signature);
  const drawn = onchain.root.some((byte) => byte !== 0);
  if (drawn && text(onchain.root) !== result.root)
    throw new Error("The recalculated winners differ from those onchain.");
  if (!drawn) {
    const signature = await send(
      [
        await makeInstruction(
          connection,
          "finalizeDistribution",
          [
            Array.from(unhex(result.root)),
            new BN(beacon.round),
            Buffer.from(unhex(beacon.signature)),
            new BN(beacon.time),
          ],
          {
            finalizer: finalizer.publicKey,
            config: configAddress(),
            distribution,
            ...eventAccounts(),
          },
        ),
      ],
      finalizer,
    );
    say(`Week ${week}: winners stored (${signature})`);
  }
  const { time: _, ...published } = beacon;
  publish(week, {
    snapshot,
    hash,
    topUp: savedTopUp(week),
    beacon: published,
    ...result,
  });
  for (const { wallet, amount } of result.rewards)
    say(`${wallet} won ${Number(amount) / Number(LAMPORTS)} SOL`);
}

export async function main([command, value]: string[]) {
  mkdirSync(folder, { recursive: true });
  if (command === "fund") return fund(value);
  if (command === "draw") return draw(value ? Number(value) : undefined);
  say(`Usage: pnpm raffle fund [extra SOL] | draw [week]`);
  say(`This is week ${weekAt(now())}. A week lasts ${RAFFLE_WEEK} seconds.`);
}
