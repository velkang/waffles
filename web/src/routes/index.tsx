import { createFileRoute, Link } from "@tanstack/react-router";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { DiscoveryIcon, RaiseCard } from "../discovery";
import { listRaises, type Raise } from "../raise/chain";
import { progressPct } from "../raise/display";
import "../discovery.css";

export const Route = createFileRoute("/")({ component: Explore });

const views = [
  ["new", "Newest"],
  ["raising", "Raising now"],
  ["close", "Close to goal"],
  ["funded", "Goal met"],
] as const;
type View = (typeof views)[number][0];
function inView(raises: Raise[], view: View) {
  if (view === "new") return raises;
  if (view === "funded") return raises.filter((r) => r.stage !== "raising");
  const open = raises.filter((r) => r.stage === "raising");
  return view === "raising"
    ? open
    : open.toSorted((a, b) => progressPct(b) - progressPct(a));
}

function Explore() {
  const [view, setView] = useState<View>("new");
  const [search, setSearch] = useState("");
  const query = useQuery({
    queryKey: ["raises"],
    queryFn: listRaises,
    refetchInterval: 60_000,
  });
  const term = search.trim().toLowerCase();
  const raises = inView(query.data ?? [], view).filter((raise) =>
    [raise.name, raise.symbol, raise.mint].some((value) =>
      value.toLowerCase().includes(term),
    ),
  );

  return (
    <div className="discover-page">
      <section className="discover-intro" aria-labelledby="explore-title">
        <div className="discover-welcome">
          <h1 id="explore-title">
            Raise for a goal.
            <br />
            <span>Show the terms first.</span>
          </h1>
          <p>
            Launch a coin to fund something real. Your goal, your share and your
            locked tokens are fixed before anyone buys.
          </p>
          <div className="discover-intro-actions">
            <Link to="/create" className="market-primary">
              Start a raise <DiscoveryIcon name="arrow" />
            </Link>
          </div>
          <p className="discover-network-note">
            <DiscoveryIcon name="layers" /> Launches and trading pools run on
            Meteora.
          </p>
        </div>
        <div className="waffle-hero-art">
          <img
            src="/art/waffle-mascot-cartoon.png"
            alt="A happy golden waffle mascot waving"
            width="360"
            height="360"
            fetchPriority="high"
          />
        </div>
      </section>

      <section className="discover-markets" aria-labelledby="markets-title">
        <div className="discover-section-heading">
          <div className="discover-title-row">
            <h2 id="markets-title">What’s cooking?</h2>
          </div>
          <label className="discover-search">
            <DiscoveryIcon name="search" />
            <span className="discover-sr-only">Search raises in this view</span>
            <input
              type="search"
              placeholder="Search this view…"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
          </label>
        </div>
        <div className="discover-controls">
          <div className="discover-tabs" role="group" aria-label="Raise view">
            {views.map(([id, label]) => (
              <button
                key={id}
                type="button"
                aria-pressed={view === id}
                onClick={() => setView(id)}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
        <div className="discover-results-meta" role="status" aria-live="polite">
          <span>
            {query.isPending
              ? "Loading raises…"
              : query.isError && !query.data
                ? "Raises unavailable"
                : `${raises.length} ${raises.length === 1 ? "raise" : "raises"}`}
          </span>
          <span>Read from Solana devnet</span>
        </div>
        {query.isError && !query.data ? (
          <div className="discover-empty" role="alert">
            <DiscoveryIcon name="layers" />
            <h3>Raises couldn’t be loaded</h3>
            <p>Solana devnet may be busy. Please try again.</p>
            <button
              className="market-primary"
              type="button"
              onClick={() => void query.refetch()}
            >
              Try again
            </button>
          </div>
        ) : query.isPending ? (
          <div className="discover-grid" aria-busy="true">
            {Array.from({ length: 3 }, (_, index) => (
              <div className="discover-skeleton" key={index} aria-hidden="true">
                <div />
                <span />
                <span />
                <span />
              </div>
            ))}
          </div>
        ) : !raises.length ? (
          <div className="discover-empty">
            <DiscoveryIcon name={term ? "search" : "layers"} />
            <h3>{term ? "No matching raises" : "No raises here yet"}</h3>
            <p>
              {term
                ? "Try a name, ticker or coin address."
                : "Try another view, or start the first one."}
            </p>
          </div>
        ) : (
          <div className="discover-grid">
            {raises.map((raise) => (
              <RaiseCard key={raise.mint} raise={raise} />
            ))}
          </div>
        )}
        <div className="discover-market-note">
          <DiscoveryIcon name="info" />
          <p>
            Fixed terms don’t guarantee a project succeeds or a coin keeps its
            value.
          </p>
        </div>
      </section>
    </div>
  );
}
