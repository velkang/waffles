import {
  createRootRouteWithContext,
  Link,
  Outlet,
} from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { useQuery, type QueryClient } from "@tanstack/react-query";
import { api } from "../api";
import { useWallet } from "../wallet";
import { WaffleMark } from "../brand";
import { ThemeToggle } from "../theme";
export const Route = createRootRouteWithContext<{ queryClient: QueryClient }>()(
  {
    component: Shell,
    notFoundComponent: () => (
      <div className="market-empty">
        <h1>Page not found</h1>
        <Link to="/">Explore markets</Link>
      </div>
    ),
  },
);
function Shell() {
  const wallet = useWallet();
  const [open, setOpen] = useState(false),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const config = useQuery({ queryKey: ["config"], queryFn: api.config });
  const walletMenu = useRef<HTMLElement>(null);
  const walletTrigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    walletMenu.current?.querySelector<HTMLButtonElement>("button")?.focus();
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
        walletTrigger.current?.focus();
      }
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [open]);
  useEffect(() => {
    const openWallet = () => setOpen(true);
    window.addEventListener("waffles:connect-wallet", openWallet);
    return () =>
      window.removeEventListener("waffles:connect-wallet", openWallet);
  }, []);
  return (
    <>
      <header className="market-header">
        <div className="market-header-inner">
          <Link to="/" className="market-brand">
            <WaffleMark />{" "}
            <span className="waffle-wordmark">
              waffles<span>.meme</span>
            </span>
          </Link>
          <nav aria-label="Main navigation">
            <Link to="/">Explore</Link>
            <Link to="/rewards">Raffle</Link>
            <Link to="/portfolio">Portfolio</Link>
          </nav>
          <div className="market-header-actions">
            <ThemeToggle />
            <Link to="/create" className="market-button">
              Try a raise{" "}
            </Link>
            <button
              className="market-primary"
              ref={walletTrigger}
              aria-expanded={open}
              aria-controls="waffles-wallet-menu"
              onClick={() => setOpen(!open)}
            >
              {wallet.account ? (
                `${wallet.account.address.slice(0, 4)}…${wallet.account.address.slice(-4)}`
              ) : (
                <>
                  <span className="wallet-label-long">Connect wallet</span>
                  <span className="wallet-label-short">Connect</span>
                </>
              )}
            </button>
          </div>
        </div>
      </header>
      <div className="devnet-notice">
        Solana {config.data?.network ?? "devnet"} · Test tokens only · Built on
        Meteora
      </div>
      {open && (
        <section
          id="waffles-wallet-menu"
          ref={walletMenu}
          className="wallet-drawer"
          aria-label="Connect wallet"
        >
          <h2>{wallet.account ? "Your wallet" : "Connect a Solana wallet"}</h2>
          {wallet.account ? (
            <button
              className="market-button"
              onClick={() =>
                void wallet.disconnect().then(() => setOpen(false))
              }
            >
              Disconnect
            </button>
          ) : wallet.wallets.length ? (
            wallet.wallets.map((w) => (
              <button
                className="market-button"
                disabled={busy}
                key={w.name}
                onClick={() => {
                  setBusy(true);
                  setError("");
                  void wallet
                    .connect(w)
                    .then(() => setOpen(false))
                    .catch((e) => setError(e.message))
                    .finally(() => setBusy(false));
                }}
              >
                {w.name}
              </button>
            ))
          ) : (
            <p>
              {config.data?.network === "localnet"
                ? "No wallet detected. This app uses a local validator. Connect a wallet that supports localnet."
                : "No compatible wallet detected. Install Phantom or Solflare, enable devnet, and reload."}
            </p>
          )}
          {error && <p role="alert">{error}</p>}
          <button className="market-button" onClick={() => setOpen(false)}>
            Close
          </button>
        </section>
      )}
      <main className="mx-auto w-full max-w-7xl flex-1 px-3 py-5 sm:px-6 lg:px-8">
        <Outlet />
      </main>
      <footer className="app-footer">
        Backers can buy and sell on the curve until the goal is met. There are
        no refunds after that, and prices can fall.
      </footer>
    </>
  );
}
