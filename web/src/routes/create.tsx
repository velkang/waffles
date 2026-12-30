import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useState, type FormEvent } from "react";
import { WaffleMark } from "../brand";
import { TransactionNotice, Upload } from "../components";
import { request } from "../api";
import { launchRaise } from "../raise/chain";
import {
  LAUNCH_TOKENS,
  MAX_LOCK_DAYS,
  MAX_LOCK_PCT,
  MAX_SHARE_PCT,
  checkLabel,
  parseTerms,
  paymentToken,
} from "../raise/terms";
import { useTransaction } from "../transaction";
import { useWallet } from "../wallet";

export const Route = createFileRoute("/create")({ component: Create });

function Create() {
  const navigate = useNavigate(),
    tx = useTransaction(),
    wallet = useWallet();
  const [coin, setCoin] = useState({
    name: "",
    symbol: "",
    description: "",
    image: "",
  });
  const [form, setForm] = useState({
    goal: "",
    payWith: LAUNCH_TOKENS[0].mint,
    sharePct: "20",
    lockPct: "5",
    lockDays: "30",
  });
  const [error, setError] = useState("");
  const unit = paymentToken(form.payWith)?.symbol ?? "";
  const goal = Number(form.goal) || 0,
    share = (goal * (Number(form.sharePct) || 0)) / 100;
  const amount = (value: number) =>
    `${value.toLocaleString("en", { maximumFractionDigits: 4 })} ${unit}`;

  async function submit(event: FormEvent) {
    event.preventDefault();
    setError("");
    if (!wallet.account) {
      window.dispatchEvent(new Event("waffles:connect-wallet"));
      return;
    }
    try {
      const terms = parseTerms(form);
      checkLabel(coin.name, 32, "name");
      checkLabel(coin.symbol, 10, "ticker");
      const result = await tx.run(async (creator) => {
        const { url } = await request<{ url: string }>("/v1/metadata", {
          method: "POST",
          body: JSON.stringify(coin),
        });
        return launchRaise(
          creator,
          { name: coin.name.trim(), symbol: coin.symbol.trim(), uri: url },
          terms,
        );
      });
      if (result)
        await navigate({ to: "/token/$mint", params: { mint: result.mint } });
    } catch (issue) {
      setError(issue instanceof Error ? issue.message : String(issue));
    }
  }

  return (
    <div className="market-page create-page">
      <div className="market-heading">
        <div>
          <h1>Try a raise.</h1>
          <p>Launch a coin to fund a shared goal, on Solana devnet.</p>
        </div>
      </div>
      <form onSubmit={submit} className="create-form creation-wizard">
        <fieldset className="form-main" disabled={tx.pending}>
          <section className="form-section">
            <h2>What’s the shared goal?</h2>
            <div className="field-pair">
              <label className="field">
                Name
                <input
                  required
                  maxLength={32}
                  placeholder="e.g. Waffle Truck"
                  value={coin.name}
                  onChange={(e) => setCoin({ ...coin, name: e.target.value })}
                />
              </label>
              <label className="field">
                Ticker
                <input
                  required
                  maxLength={10}
                  placeholder="e.g. TRUCK"
                  value={coin.symbol}
                  onChange={(e) =>
                    setCoin({ ...coin, symbol: e.target.value.toUpperCase() })
                  }
                />
              </label>
            </div>
            <label className="field">
              What the money is for
              <textarea
                required
                maxLength={280}
                placeholder="Tell backers what you’ll do when you reach the goal…"
                value={coin.description}
                onChange={(e) =>
                  setCoin({ ...coin, description: e.target.value })
                }
              />
            </label>
            <Upload
              onUploaded={(image) =>
                setCoin((current) => ({ ...current, image }))
              }
            />
          </section>
          <section className="form-section">
            <h2>Your terms</h2>
            <p>
              Everyone can check these on Solana before buying. They can’t be
              changed after launch.
            </p>
            <div className="field-pair">
              <label className="field">
                Goal
                <input
                  required
                  inputMode="decimal"
                  placeholder="e.g. 5"
                  value={form.goal}
                  onChange={(e) => setForm({ ...form, goal: e.target.value })}
                />
              </label>
              <label className="field">
                Backers pay with{" "}
                <select
                  value={form.payWith}
                  onChange={(e) =>
                    setForm({ ...form, payWith: e.target.value })
                  }
                >
                  {LAUNCH_TOKENS.map((token) => (
                    <option key={token.mint} value={token.mint}>
                      {token.label}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <label className="field">
              What you can claim if the raise succeeds, %
              <input
                required
                type="number"
                min="1"
                max={MAX_SHARE_PCT}
                step="1"
                value={form.sharePct}
                onChange={(e) => setForm({ ...form, sharePct: e.target.value })}
              />
            </label>
            <div className="field-pair">
              <label className="field">
                Tokens you commit to locking, % of supply
                <input
                  required
                  type="number"
                  min="0"
                  max={MAX_LOCK_PCT}
                  step="1"
                  value={form.lockPct}
                  onChange={(e) =>
                    setForm({ ...form, lockPct: e.target.value })
                  }
                />
              </label>
              {Number(form.lockPct) > 0 && (
                <label className="field">
                  Days locked after the goal
                  <input
                    required
                    type="number"
                    min="1"
                    max={MAX_LOCK_DAYS}
                    step="1"
                    value={form.lockDays}
                    onChange={(e) =>
                      setForm({ ...form, lockDays: e.target.value })
                    }
                  />
                </label>
              )}
            </div>
          </section>
          <TransactionNotice
            error={error || tx.error}
            signature={tx.signature}
            phase={tx.phase}
          />
          <div className="wizard-actions">
            <span>Nothing is charged until you approve in your wallet.</span>
            <button className="market-primary" type="submit">
              {tx.pending
                ? tx.label
                : wallet.account
                  ? "Launch raise"
                  : "Connect wallet to launch"}
            </button>
          </div>
        </fieldset>
        <aside className="launch-terms coin-preview">
          <h2>What backers will see</h2>
          <div className="coin-preview-art">
            {coin.image ? (
              <img src={coin.image} alt="Your uploaded artwork" />
            ) : (
              <div>
                <WaffleMark />
                <span>Image preview</span>
              </div>
            )}
          </div>
          <h3>{coin.name || "Your project"}</h3>
          <p className="coin-preview-ticker">${coin.symbol || "TICKER"}</p>
          <p>{coin.description || "What the money is for."}</p>
          <dl>
            <div>
              <dt>Goal</dt>
              <dd>{amount(goal)}</dd>
            </div>
            <div>
              <dt>You can claim if it succeeds</dt>
              <dd>{amount(share)}</dd>
            </div>
            <div>
              <dt>Goes to the DAMM v2 pool</dt>
              <dd>about {amount(goal - share)}</dd>
            </div>
            <div>
              <dt>Token lock</dt>
              <dd>
                {Number(form.lockPct) > 0
                  ? `${form.lockPct}% for ${form.lockDays || "?"} days`
                  : "None"}
              </dd>
            </div>
            <div>
              <dt>Trading fee</dt>
              <dd>1%</dd>
            </div>
          </dl>
          <p className="ux-muted-note">
            Backers can buy and sell on Meteora’s Dynamic Bonding Curve until
            the goal is met. Then the coin can move into a DAMM v2 trading pool
            with the initial liquidity locked. Network costs are extra.
          </p>
        </aside>
      </form>
    </div>
  );
}
