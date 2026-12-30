# waffles.meme

A Solana devnet launchpad built around visible creator commitments, measured
holding behavior, configurable creator earnings, and weekly fee-funded rewards.

Tokens trade in SOL on Waffles' bonding curve and graduate into its permanent
pool. Creators publish their earnings allocations and funded token/fee locks.
Weekly raffle prize counts vary with the funded pool; there is no 20-winner cap.

**Status:** The program is deployed and initialized on public Solana devnet.
Contracts are unaudited. The web, API, and jobs are deployed to Cloudflare; deployed-pilot
acceptance checks remain outstanding. Mainnet and real-funds readiness are separate.

## Workspace

| Directory | Purpose                                                                        |
| --------- | ------------------------------------------------------------------------------ |
| `web/`    | React, Vite, TanStack Router/Query, Tailwind, and Static Assets Worker         |
| `api/`    | Hono API, D1 migrations, R2 uploads, and live-update Durable Object            |
| `jobs/`   | Finalized ingestion, Queues, coordination, Workflows, and scheduled operations |
| `shared/` | Solana transaction client, IDL, integer accounting, and reward calculations    |
| `solana/` | Rust/Anchor program and tests                                                  |

## Development

Use Node 22+, pnpm 10.15.1, Rust 1.93 and Anchor 0.31.1.

```sh
pnpm install --frozen-lockfile
cp web/.env.example web/.env.local
pnpm dev
```

This starts the site on `http://localhost:5173` and its Worker on port 8787.
Raises launch and trade on Meteora, and the browser reads them directly from
Solana, so the API and ingestion are not needed. The `VITE_*` values in
`web/.env.example` are public addresses. A deployed build needs them set as build
variables too.

To run the earlier API and ingestion separately, copy `api/.dev.vars.example` and
`jobs/.dev.vars.example` to `.dev.vars`, run `pnpm db:local`, then `pnpm dev:api`.

Configure a devnet RPC and matching runtime settings in the ignored `.dev.vars`
files before starting ingestion. Never commit RPC credentials or signing keys.
Keep wallets on public Solana devnet.

### Weekly raffle on devnet

The Raffle page reads the pot and tickets from Solana. An operator runs each
draw from this computer:

```sh
RAFFLE_PLATFORM_KEY=/path/to/platform.json pnpm raffle fund 0.1
pnpm raffle draw
```

`fund` collects Waffles' trading fees from SOL raises, adds half to this week's
pot, then adds the optional extra test SOL. `draw` waits for the week to end,
stores the ticket list's hash onchain, picks winners with Drand, and publishes the
result to local storage, or to the live site with `RAFFLE_PUBLISH=remote`. If a
draw stops partway, run it again with the week number: `pnpm raffle draw <week>`.
Keep `.wrangler/raffle` until then, because it holds the frozen ticket list.

Devnet runs the contract built with the `short-week` feature, where a week lasts
ten minutes. Any other build keeps seven days. The earlier jobs Worker assumes
seven-day weeks, so don't restart it against this deployment.

Devnet only accepts contracts in the sBPFv3 format, which older Solana tools
can't build. Use `cargo-build-sbf` from Agave 4.3.0 with platform-tools v1.57:

```sh
cd solana/programs/waffles
CARGO_PROFILE_RELEASE_OPT_LEVEL=z cargo-build-sbf --arch v3 --tools-version v1.57 \
  --features short-week,no-idl,no-log-ix-name
```

## Cloudflare deployment

The public site is https://waffles-web.velikanghost.workers.dev.
Deploy the API, jobs, and web Workers using their existing Wrangler configurations.
Supply RPC and signing credentials through Worker secrets, never plaintext variables.
The web Worker needs `MOCK_MINT_KEY`, which lets visitors claim mock tokens.

With GitHub integration enabled, pushes to the configured production branch
trigger builds for each connected Worker. Check all three Workers' Builds pages
to confirm the commit was deployed successfully.

The jobs coordinator uses a recurring Durable Object alarm for ingestion and
minute-level maintenance; it does not require a cron slot. After the first jobs
deployment (or to restart scheduling), send an authenticated `POST /start` to the
jobs Worker with its `OPERATIONS_TOKEN` as a Bearer token. The same operation
starts local ingestion after `pnpm dev:api`. Preserve indexing checkpoints on restart.
RPC reads and submissions from the API and jobs share the jobs Worker's `RPC`
Durable Object. `RPC_CU_PER_SECOND` is set to 320 against the deployment's reported
400 CU/s allowance; background work gets half of the configured refill rate so
interactive calls retain capacity. Set this below the provider's account allowance,
including any other apps sharing that account. Provider cooldowns and network
validation survive restarts. Changing the jobs RPC URL or expected genesis hash
invalidates cached validation automatically. SDK rate-limit retries are disabled.

Durable Object duration is an account-wide daily allowance on Workers Free
(13,000 GB-s, about 28 object-hours, billed while executing or awaiting I/O).
The `RPC` limiter therefore only grants capacity; callers make the upstream
request themselves, so the limiter is never held open while the provider
responds. The coordinator tracks its own active time and pauses until the UTC
reset after 10 hours, re-arms every 5 seconds while catching up and every 30
seconds when caught up. Ingestion no longer uses Queues. If a platform quota
refuses the coordinator's alarm, `/v1/config` and `/health/ready` re-arm it
(at most every 10 minutes) once finalized history lags by 5 minutes or more.

## Verification

```sh
pnpm check
pnpm test
pnpm test:program
pnpm build
```

Use the built-in browser for manual checks of the running app. See
[SOLANA.md](SOLANA.md) for custom
ports, program deployment details, Cloudflare dashboard setup, operational
secrets, distribution replay, recovery, and outstanding acceptance checks.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md).

## Security

See [SECURITY.md](SECURITY.md). Report vulnerabilities privately.

## License

[MIT](LICENSE)
