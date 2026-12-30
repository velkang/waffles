import { useRef, useState } from "react";
import { PublicKey, type Signer, type Transaction } from "@solana/web3.js";
import { buildTransaction, type TxAction } from "@waffles/shared/client";
import { connection, useWallet } from "./wallet";
import { useQueryClient } from "@tanstack/react-query";
import { transactionLabels, type TransactionPhase } from "./transaction-status";
export function useTransaction() {
  const wallet = useWallet(),
    query = useQueryClient();
  const inFlight = useRef(false);
  const [phase, setPhase] = useState<TransactionPhase>("idle");
  const [pending, setPending] = useState(false),
    [error, setError] = useState(""),
    [signature, setSignature] = useState("");
  const send = (input: TxAction) =>
    submit((owner) => buildTransaction(connection, owner, input));
  /** Send a transaction built elsewhere, adding its fee payer and signatures. */
  const run = <
    T extends {
      transaction: Transaction;
      signers: Signer[];
      /** Adds a signature from elsewhere, once the blockhash is set. */
      cosign?: () => Promise<void>;
    },
  >(
    build: (owner: PublicKey) => Promise<T>,
  ) =>
    submit(async (owner) => {
      const built = await build(owner);
      const latest = await connection.getLatestBlockhash("confirmed");
      built.transaction.feePayer = owner;
      built.transaction.recentBlockhash = latest.blockhash;
      built.transaction.lastValidBlockHeight = latest.lastValidBlockHeight;
      if (built.signers.length) built.transaction.partialSign(...built.signers);
      await built.cosign?.();
      return { ...built, lastValidBlockHeight: latest.lastValidBlockHeight };
    });
  async function submit<
    T extends { transaction: Transaction; lastValidBlockHeight: number },
  >(build: (owner: PublicKey) => Promise<T>) {
    if (inFlight.current) return null;
    inFlight.current = true;
    setPending(true);
    setPhase("preparing");
    setError("");
    setSignature("");
    try {
      if (!wallet.account)
        throw new Error("Connect a Solana devnet wallet first");
      const built = await build(new PublicKey(wallet.account.address));
      const hash = await wallet.send(
        built.transaction,
        built.lastValidBlockHeight,
        (nextPhase, hash) => {
          setPhase(nextPhase);
          if (hash) setSignature(hash);
        },
      );
      setSignature(hash);
      setPhase("indexing");
      try {
        // Trades can be slow to read, so don't hold the confirmation for them.
        void query.invalidateQueries({ queryKey: ["trades"] });
        await query.invalidateQueries({
          predicate: ({ queryKey }) => queryKey[0] !== "trades",
        });
      } catch {
        /* Confirmation is independent of refreshing indexed data. */
      }
      setPhase("confirmed");
      return { ...built, signature: hash };
    } catch (error) {
      setPhase("error");
      setError(error instanceof Error ? error.message : String(error));
      return null;
    } finally {
      inFlight.current = false;
      setPending(false);
    }
  }
  return {
    send,
    run,
    pending,
    error,
    signature,
    phase,
    label: transactionLabels[phase],
  };
}
