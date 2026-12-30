import {
  TOKEN_PROGRAM_ID,
  createAssociatedTokenAccountInstruction,
  createMintToInstruction,
  getAssociatedTokenAddressSync,
} from "@solana/spl-token";
import { Transaction, type PublicKey } from "@solana/web3.js";

export const MOCK_AMOUNT = 25;
const MOCK_DECIMALS = 6;

/**
 * Give a wallet its mock tokens. The site and its Worker both build this, so
 * the Worker only ever signs a transaction it made itself. Creating the token
 * account fails while one exists, so a wallet can’t simply claim again.
 */
export function mockTokenTransaction(
  owner: PublicKey,
  mint: PublicKey,
  authority: PublicKey,
  blockhash?: string,
) {
  const account = getAssociatedTokenAddressSync(mint, owner);
  const transaction = new Transaction().add(
    createAssociatedTokenAccountInstruction(owner, account, owner, mint),
    createMintToInstruction(
      mint,
      account,
      authority,
      BigInt(MOCK_AMOUNT) * 10n ** BigInt(MOCK_DECIMALS),
      [],
      TOKEN_PROGRAM_ID,
    ),
  );
  transaction.feePayer = owner;
  transaction.recentBlockhash = blockhash;
  return transaction;
}
