import { useEffect, useState } from "react";
import { Link } from "@tanstack/react-router";
import { formatUnits } from "@waffles/shared/solana";
import type { Raise } from "./raise/chain";
import { lockSummary, progressPct, stageLabels } from "./raise/display";

type IconName = "arrow" | "search" | "lock" | "ticket" | "layers" | "info";
const iconPaths: Record<IconName, string> = {
  arrow: "M5 12h14m-6-6 6 6-6 6",
  search: "m16 16 4 4M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0Z",
  lock: "M7 10V7a5 5 0 0 1 10 0v3M5 10h14v11H5ZM12 14v3",
  ticket: "M3 5h18v5a2 2 0 0 0 0 4v5H3v-5a2 2 0 0 0 0-4ZM15 5v2m0 3v2m0 3v4",
  layers: "m12 3 9 5-9 5-9-5 9-5Zm-9 9 9 5 9-5M3 16l9 5 9-5",
  info: "M12 11v6m0-10v.01M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0Z",
};

export function DiscoveryIcon({ name }: { name: IconName }) {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={iconPaths[name]} />
    </svg>
  );
}

export function useDiscoveryTime() {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

export function RaiseCard({ raise }: { raise: Raise }) {
  const [failedImage, setFailedImage] = useState("");
  const progress = progressPct(raise);
  const { symbol: unit, decimals } = raise.payment;
  return (
    <Link
      to="/token/$mint"
      params={{ mint: raise.mint }}
      className="discover-token"
    >
      <div className="discover-token-heading">
        <div className="discover-token-art">
          {raise.image && failedImage !== raise.image ? (
            <img
              src={raise.image}
              alt=""
              loading="lazy"
              width="64"
              height="64"
              onError={() => setFailedImage(raise.image)}
            />
          ) : (
            <span>{raise.symbol.slice(0, 3)}</span>
          )}
        </div>
        <div className="discover-token-identity">
          <h3 title={raise.name}>{raise.name}</h3>
          <span title={raise.symbol}>${raise.symbol}</span>
          <span className="discover-token-address" title={raise.mint}>
            {raise.mint.slice(0, 5)}…{raise.mint.slice(-5)}
          </span>
        </div>
        <span className="discover-open">
          <DiscoveryIcon name="arrow" />
        </span>
      </div>
      <dl className="discover-token-values">
        <div>
          <dt>
            Goal <span>{unit}</span>
          </dt>
          <dd>{formatUnits(raise.goal, decimals)}</dd>
        </div>
        <div>
          <dt>Creator can claim</dt>
          <dd>{raise.sharePct}%</dd>
        </div>
      </dl>
      <div className="discover-curve">
        <div>
          <span>{stageLabels[raise.stage]}</span>
          <strong>{progress.toFixed(1)}%</strong>
        </div>
        <progress
          max="100"
          value={progress}
          aria-label={`${raise.name} progress to goal`}
        />
      </div>
      <div
        className={`discover-commitment${raise.lockedTokens > 0n ? " is-active" : ""}`}
      >
        <DiscoveryIcon name="lock" />
        <span>{lockSummary(raise)}</span>
      </div>
      <div className="discover-token-footer">
        <span title={raise.creator}>
          Creator {raise.creator.slice(0, 4)}…{raise.creator.slice(-4)}
        </span>
        <span>
          View raise <DiscoveryIcon name="arrow" />
        </span>
      </div>
    </Link>
  );
}
