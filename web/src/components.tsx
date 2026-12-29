import { useState } from "react";
import { transactionLabels, type TransactionPhase } from "./transaction-status";
export function TransactionNotice({
  error,
  signature,
  phase = signature ? "confirmed" : "idle",
}: {
  error: string;
  signature: string;
  phase?: TransactionPhase;
}) {
  return (
    <>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      {phase !== "idle" && (phase !== "error" || signature) && (
        <div
          className={`transaction-status ${phase === "confirmed" ? "is-complete" : ""}`}
          role="status"
          aria-live="polite"
        >
          <strong>
            {phase === "error" && signature
              ? "Check this transaction before retrying"
              : transactionLabels[phase]}
          </strong>
          <p>
            {phase === "awaiting-wallet"
              ? "Check the amounts and approve or reject the request in your wallet."
              : phase === "confirmed" || phase === "indexing"
                ? "Confirmed on Solana. Balances may take a moment to update."
                : phase === "confirming"
                  ? "Your transaction was submitted. Keep this page open while Solana confirms it."
                  : phase === "error"
                    ? "Confirmation was interrupted. Open the transaction to check its on-chain status."
                    : "Your balances will update after confirmation."}
          </p>
          {signature && (
            <a
              href={`https://explorer.solana.com/tx/${signature}?cluster=devnet`}
              target="_blank"
              rel="noreferrer"
            >
              View transaction
            </a>
          )}
        </div>
      )}
    </>
  );
}
export function dateTime(at: number) {
  return new Date(at * 1000).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });
}
export function AddressLink({ address }: { address: string }) {
  return (
    <a
      href={`https://explorer.solana.com/address/${address}?cluster=devnet`}
      target="_blank"
      rel="noreferrer"
      title={address}
    >
      {address.slice(0, 5)}…{address.slice(-5)}
    </a>
  );
}
export function Upload({ onUploaded }: { onUploaded: (url: string) => void }) {
  const [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  return (
    <div className="field">
      <label htmlFor="token-image">
        Token image · PNG, JPEG, WebP, or GIF up to 5 MB
      </label>
      <input
        id="token-image"
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif"
        disabled={busy}
        onChange={async (e) => {
          const file = e.target.files?.[0];
          if (!file) return;
          setBusy(true);
          setError("");
          try {
            const form = new FormData();
            form.set("file", file);
            const response = await fetch("/v1/uploads", {
              method: "POST",
              body: form,
            });
            const data = await response.json();
            if (!response.ok) throw new Error(data.error);
            onUploaded(data.url);
          } catch (error) {
            setError(String(error));
          } finally {
            e.target.value = "";
            setBusy(false);
          }
        }}
      />
      {busy && <p role="status">Uploading image…</p>}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
