import { formatUnits } from "@waffles/shared/solana";
import { TransactionNotice } from "../components";
import { useTransaction } from "../transaction";
import { useWallet } from "../wallet";
import {
  claimFees,
  lockCreatorTokens,
  openTradingPool,
  takeShare,
  type Raise,
} from "./chain";

const canTakeShare = (raise: Raise) =>
  raise.stage !== "raising" && !raise.sharePaid;
export const payoutsWaiting = (raise: Raise) =>
  canTakeShare(raise) || raise.unclaimedFees > 0n;

/** Buttons for money a creator can collect now. */
export function CreatorPayouts({
  raise,
  tx,
}: {
  raise: Raise;
  tx: ReturnType<typeof useTransaction>;
}) {
  const { symbol: unit, decimals } = raise.payment;
  return (
    <>
      {canTakeShare(raise) && (
        <button
          className="market-primary"
          disabled={tx.pending}
          onClick={() => void tx.run((creator) => takeShare(creator, raise))}
        >
          Take your share · {formatUnits(raise.shareAmount, decimals)} {unit}
        </button>
      )}
      {raise.unclaimedFees > 0n && (
        <button
          className="market-button"
          disabled={tx.pending}
          onClick={() => void tx.run((creator) => claimFees(creator, raise))}
        >
          Claim trading fees · {formatUnits(raise.unclaimedFees, decimals, 6)}{" "}
          {unit}
        </button>
      )}
    </>
  );
}

/** Finish a raise that met its goal, and pay its creator. */
export function RaiseActions({ raise }: { raise: Raise }) {
  const wallet = useWallet(),
    tx = useTransaction();
  const isCreator = wallet.account?.address === raise.creator;
  const finishing = raise.stage === "goal-met" || raise.stage === "ready";
  if (!finishing && !isCreator && tx.phase === "idle") return null;
  const needsLock = raise.stage === "goal-met" && raise.lockedTokens > 0n;
  return (
    <section className="trade-form analytics-panel">
      {finishing && (
        <>
          <h2>Goal met. Finish the raise</h2>
          <p>
            {needsLock
              ? "Step 1 of 2: lock the creator’s tokens. "
              : "Last step: move the coin into its DAMM v2 trading pool. "}
            Anyone can do this. You only pay network costs.
          </p>
          <button
            className="market-primary"
            disabled={tx.pending}
            onClick={() =>
              wallet.account
                ? void tx.run((payer) =>
                    needsLock
                      ? lockCreatorTokens(payer, raise)
                      : openTradingPool(payer, raise),
                  )
                : window.dispatchEvent(new Event("waffles:connect-wallet"))
            }
          >
            {tx.pending
              ? tx.label
              : !wallet.account
                ? "Connect wallet"
                : needsLock
                  ? "Lock creator’s tokens"
                  : "Open trading pool"}
          </button>
        </>
      )}
      {isCreator && (
        <>
          <h2>Your raise</h2>
          {raise.stage === "raising" && (
            <p>You can claim your {raise.sharePct}% if the raise succeeds.</p>
          )}
          {raise.sharePaid && <p>Your share has been paid.</p>}
          <CreatorPayouts raise={raise} tx={tx} />
        </>
      )}
      <TransactionNotice
        error={tx.error}
        signature={tx.signature}
        phase={tx.phase}
      />
    </section>
  );
}
