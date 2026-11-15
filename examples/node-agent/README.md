# Node agent example

A minimal Node agent that spends from a paired FOSAY wallet: it pays an x402 endpoint
within the mandate and, when the price is over the cap, asks the owner and waits for the
answer. It uses `@fosay/agent` directly — no MCP server.

Full walkthrough: [`docs/AGENT_INTEGRATION.md`](../../docs/AGENT_INTEGRATION.md).

## 1. Pair a key

```bash
pnpm install
node packages/agent/bin/fosay-agent.mjs keygen     # prints the agent public key
```

In the FOSAY web app: **Connect agent**, paste the public key, approve the two passkey
prompts, then copy the pairing code and save it:

```bash
node packages/agent/bin/fosay-agent.mjs pair <code>
node packages/agent/bin/fosay-agent.mjs status
```

## 2. Configure

```bash
cp examples/node-agent/.env.example .env
```

The network block is the FOSAY testnet deployment; the agent block points at the key file
and the FOSAY API (the relayer is at `<FOSAY_API_URL>/relay`). Every variable is listed in
[`.env.example`](.env.example).

## 3. Run it

```bash
set -a && . ./.env && set +a
pnpm --filter @fosay/example-node-agent start -- https://paid-api.example/report
```

```bash
# never pay more than 1 USDC for a single call
pnpm --filter @fosay/example-node-agent start -- https://paid-api.example/report --max 1
```

What you see:

- The wallet line comes from `agent.status()`: balance left, per-payment cap, pending asks.
- `HTTP 200, paid (tx …)` — the 402 was paid inside the mandate and the body follows.
- `HTTP 200` with no `paid` — the endpoint asked for nothing.
- `needs approval (over_per_tx_cap|over_budget|over_call_cap): … request #8` — nothing was
  paid. The agent opens a request, the owner is notified, and the script polls
  `agent.requestStatus(#8)` every 5 s until it reads `Executed`, `Cancelled` or `Expired`.

```text
wallet CD54…Z6NP — 4 USDC of 5 USDC left, 2 USDC per payment, 0 pending
needs approval (over_per_tx_cap): asked the owner for 3 USDC to GBP5…XZ77 — request #8
approved and paid: 3 USDC to GBP5…XZ77 — "e2e: buy the full dataset (3 USDC)"
```

## Notes

- Requires Node ≥ 22.12 and pnpm 10.
- Testnet only. The wallet must hold testnet USDC and the API must be reachable.
- The agent key never leaves this machine and is never printed by this example.
