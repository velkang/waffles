import { useState, type FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { PublicKey } from "@solana/web3.js";
import { NATIVE_MINT, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { formatUnits, parseUnits } from "@waffles/shared/solana";
import { TransactionNotice } from "./components";
import { getMockTokens, quoteTrade, trade, type Raise } from "./raise/chain";
import { MOCK_AMOUNT } from "./raise/mock-tokens";
import { TOKEN_DECIMALS, type PaymentToken } from "./raise/terms";
import { useTransaction } from "./transaction";
import { connection, useWallet } from "./wallet";

async function balanceOf(owner: PublicKey, mint: PublicKey) {
  if (mint.equals(NATIVE_MINT))
    return BigInt(await connection.getBalance(owner, "confirmed"));
  const account = getAssociatedTokenAddressSync(mint, owner);
  if (!(await connection.getAccountInfo(account, "confirmed"))) return 0n;
  const { value } = await connection.getTokenAccountBalance(
    account,
    "confirmed",
  );
  return BigInt(value.amount);
}

/** Lets a visitor with no mock tokens try a raise priced in them. */
function MockTokens({ token }: { token: PaymentToken }) {
  const tx = useTransaction();
  if (!token.minter)
    return (
      <p className="ux-muted-note">
        This older raise uses {token.symbol}, which we no longer give out. Try a
        newer raise.
      </p>
    );
  return (
    <div className="mock-tokens">
      <p>
        You need mock tokens to back this raise. They’re free, have no value,
        and each wallet can get them once. Your wallet pays a small devnet SOL
        cost.
      </p>
      <button
        className="market-button"
        type="button"
        disabled={tx.pending}
        onClick={() => void tx.run((owner) => getMockTokens(owner, token))}
      >
        {tx.pending ? tx.label : `Get ${MOCK_AMOUNT} ${token.symbol}`}
      </button>
      {tx.error && (
        <p role="alert" className="form-error">
          {tx.error}
        </p>
      )}
    </div>
  );
}

export function TradePanel({ raise }: { raise: Raise }) {
  const wallet = useWallet(),
    tx = useTransaction();
  const [buy, setBuy] = useState(true),
    [amount, setAmount] = useState(""),
    [slippage, setSlippage] = useState("1"),
    [error, setError] = useState("");
  const tradable = raise.stage === "raising" || raise.stage === "trading";
  const { symbol: unit, decimals, mint: payMint } = raise.payment;
  const from = buy
    ? { symbol: unit, decimals, mint: payMint }
    : { symbol: raise.symbol, decimals: TOKEN_DECIMALS, mint: raise.mint };
  const to = buy
    ? { symbol: raise.symbol, decimals: TOKEN_DECIMALS }
    : { symbol: unit, decimals };
  const address = wallet.account?.address;
  const balance = useQuery({
    queryKey: ["wallet-balance", address, from.mint],
    enabled: Boolean(address),
    refetchInterval: 20_000,
    queryFn: () => balanceOf(new PublicKey(address!), new PublicKey(from.mint)),
  });
  let raw = 0n,
    problem = "";
  try {
    if (amount) raw = parseUnits(amount, from.decimals);
  } catch {
    problem = `Enter an amount with up to ${from.decimals} decimal places.`;
  }
  let slippageBps: bigint | null = null;
  try {
    const parsed = parseUnits(slippage, 2);
    if (parsed <= 500n) slippageBps = parsed;
  } catch {}
  const quote = useQuery({
    queryKey: ["quote", raise.mint, raise.stage, buy, raw.toString()],
    queryFn: () => quoteTrade(raise, buy, raw),
    enabled: tradable && raw > 0n,
    refetchInterval: 8_000,
    retry: 1,
  });
  const minimum =
    quote.data && slippageBps !== null
      ? (quote.data.output * (10_000n - slippageBps)) / 10_000n
      : null;
  const overBalance = balance.data !== undefined && raw > balance.data;

  async function submit(event: FormEvent) {
    event.preventDefault();
    setError("");
    if (!wallet.account) {
      window.dispatchEvent(new Event("waffles:connect-wallet"));
      return;
    }
    if (minimum === null || minimum <= 0n) {
      setError("This amount is too small, or the quote isn’t ready.");
      return;
    }
    if (await tx.run((owner) => trade(owner, raise, buy, raw, minimum)))
      setAmount("");
  }

  // Reaching the goal closes trading; keep the last buyer's receipt on screen.
  if (!tradable && tx.phase === "idle") return null;
  return (
    <section className="trade-form analytics-panel">
      {tradable && (
        <>
          <div className="ux-panel-heading">
            <h2>{raise.stage === "raising" ? "Back this raise" : "Trade"}</h2>
            <span className="ux-network-chip">{unit} · Devnet</span>
          </div>
          <form onSubmit={submit}>
            <div
              className="market-segment trade-side"
              role="group"
              aria-label="Trade direction"
            >
              {[true, false].map((side) => (
                <button
                  key={String(side)}
                  type="button"
                  disabled={tx.pending}
                  aria-pressed={buy === side}
                  onClick={() => {
                    setBuy(side);
                    setAmount("");
                    setError("");
                  }}
                >
                  {side ? "Buy" : "Sell"}
                </button>
              ))}
            </div>
            <label className="field trade-amount">
              Amount in {from.symbol}
              <input
                aria-describedby="trade-balance trade-input-error"
                inputMode="decimal"
                required
                placeholder="0.00"
                disabled={tx.pending}
                value={amount}
                onChange={(event) => setAmount(event.target.value)}
              />
            </label>
            <p className="trade-balance" id="trade-balance">
              {!address
                ? "Connect to see your balance"
                : balance.isPending
                  ? "Loading balance…"
                  : balance.isError
                    ? "Balance unavailable"
                    : `Balance: ${formatUnits(balance.data, from.decimals)} ${from.symbol}`}
            </p>
            {buy &&
              balance.data === 0n &&
              payMint !== NATIVE_MINT.toBase58() && (
                <MockTokens token={raise.payment} />
              )}
            {!buy && balance.data !== undefined && (
              <div
                className="quick-amounts"
                role="group"
                aria-label="Sell percentage"
              >
                {[25n, 50n, 100n].map((percent) => (
                  <button
                    type="button"
                    key={String(percent)}
                    disabled={tx.pending}
                    onClick={() =>
                      setAmount(
                        formatUnits(
                          (balance.data * percent) / 100n,
                          TOKEN_DECIMALS,
                          TOKEN_DECIMALS,
                        ).replaceAll(",", ""),
                      )
                    }
                  >
                    {String(percent)}%
                  </button>
                ))}
              </div>
            )}
            <p
              id="trade-input-error"
              className="form-error"
              role={problem || overBalance ? "alert" : undefined}
            >
              {problem ||
                (overBalance ? "This is more than your balance." : "")}
            </p>
            <label className="field">
              Slippage tolerance, %
              <input
                type="number"
                min="0"
                max="5"
                step="0.1"
                disabled={tx.pending}
                value={slippage}
                onChange={(event) => setSlippage(event.target.value)}
              />
            </label>
            <div className="trade-receipt" aria-live="polite">
              <dl>
                <div>
                  <dt>You receive about</dt>
                  <dd>
                    {quote.data
                      ? `${formatUnits(quote.data.output, to.decimals)} ${to.symbol}`
                      : raw > 0n && quote.isPending
                        ? "Calculating…"
                        : "—"}
                  </dd>
                </div>
                <div>
                  <dt>At least</dt>
                  <dd>
                    {minimum !== null
                      ? `${formatUnits(minimum, to.decimals)} ${to.symbol}`
                      : "—"}
                  </dd>
                </div>
                <div>
                  <dt>Trading fee</dt>
                  <dd>1%, included</dd>
                </div>
              </dl>
            </div>
            {quote.data && quote.data.spent < raw && (
              <p className="ux-muted-note">
                This reaches the goal. Only{" "}
                {formatUnits(quote.data.spent, from.decimals)} {from.symbol}{" "}
                will be spent.
              </p>
            )}
            {quote.isError && raw > 0n && (
              <p role="alert" className="form-error">
                Couldn’t get a quote. The amount may be too small, or devnet may
                be busy.
              </p>
            )}
            <button
              className="market-primary trade-submit"
              type="submit"
              disabled={
                tx.pending ||
                Boolean(
                  address && (minimum === null || raw <= 0n || overBalance),
                )
              }
            >
              {tx.pending
                ? tx.label
                : !address
                  ? "Connect wallet"
                  : `${buy ? "Buy" : "Sell"} ${raise.symbol}`}
            </button>
          </form>
        </>
      )}
      <TransactionNotice
        error={error || tx.error}
        signature={tx.signature}
        phase={tx.phase}
      />
    </section>
  );
}
