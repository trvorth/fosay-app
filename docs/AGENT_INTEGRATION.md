# Integrating FOSAY into an agent (without MCP)

`@fosay/agent` gives a Node agent its own Ed25519 key and a budget on a FOSAY wallet. The
agent pays x402 (HTTP 402) endpoints on its own while the price fits the owner's mandate;
anything larger becomes an approval request the owner answers with a passkey.

This page is the code path: pairing a key, calling `fosayFetch`, handling an
`approval_requested` result and polling the request to its terminal status. The command line
is in the [README](../README.md#quick-start-local); the MCP server is in
[`apps/docs/developers/mcp.md`](../apps/docs/developers/mcp.md). A complete runnable script
lives in [`examples/node-agent/`](../examples/node-agent/).

Out of scope here: framework-specific wrappers (LangChain, CrewAI, …). They only need the
`fosayFetch` call below.

## Requirements

- Node.js ≥ 22.12 and pnpm 10 (`corepack enable`)
- A FOSAY wallet owner who will connect your agent

```bash
git clone https://github.com/fosay-labs/fosay-app && cd fosay-app
pnpm install
```

## 1. Create the agent's key

```bash
node packages/agent/bin/fosay-agent.mjs keygen
```

This writes an Ed25519 key to `FOSAY_AGENT_KEY_FILE` (default `~/.fosay/agent.key`), mode
`0600` in a `0700` directory, and prints the **public key** as raw hex
(`packages/agent/src/keys.ts:28`). The secret never leaves this machine and no FOSAY tool
prints it.

```text
created ~/.fosay/agent.key (mode 600)
agent public key: 9f1c2b…64 hex…
```

Give that public key to the wallet owner. It is what they register on the wallet's `:pay`
and `:ask` rules.

## 2. Pair the key with the wallet

In the FOSAY web app the owner opens **Connect agent**, pastes the public key, approves the
two passkey prompts and gets a **pairing code**. Save it on the agent's machine:

```bash
node packages/agent/bin/fosay-agent.mjs pair <code>
```

```text
paired with wallet CD54YFMYTNYHCJ3QQZTZ4VAV3WQRZFBOLCZVLORO52DWNRIGRIPQZ6NP (pay rule 1, ask rule 2); saved ~/.fosay/wallet.json
```

What just happened:

- The code is base64url-encoded JSON — `{ v: 1, network, wallet, payRule, askRule, agentPublicKey }`
  (`packages/sdk/src/pairing.ts:10`). It carries no secret.
- `savePairing` checks the code's `agentPublicKey` against this key and refuses a code made
  for a different key (`packages/agent/src/runtime.ts:20`).
- The pairing is written to `FOSAY_WALLET_FILE` (default `~/.fosay/wallet.json`) with mode
  `0600` (`packages/agent/src/runtime.ts:15`).

If the agent runs somewhere you would rather not write a file, set the pairing directly
instead — `FOSAY_WALLET`, `FOSAY_PAY_RULE_ID` and `FOSAY_ASK_RULE_ID`
(`packages/agent/src/runtime.ts:31`). Both paths produce the same `AgentIdentity`:
`{ wallet, payRule, askRule }`.

Check the pairing and the on-chain mandate:

```bash
node packages/agent/bin/fosay-agent.mjs status
```

## 3. Build the agent from the environment

`loadAgentRuntime` reads the configuration, the key and the pairing, and constructs a
`FosayAgent` (`packages/agent/src/runtime.ts:57`):

```ts
import { loadAgentRuntime } from '@fosay/agent';

const { cfg, agent } = loadAgentRuntime(process.env);
```

It resolves, in order:

| Piece | Source |
|---|---|
| Network + contract config | `loadConfigFromEnv` (`packages/sdk/src/config.ts:41`) |
| Agent secret | `FOSAY_AGENT_SECRET`, or the key file at `FOSAY_AGENT_KEY_FILE` (default `~/.fosay/agent.key`) (`packages/agent/src/keys.ts:45`) |
| Wallet + rule ids | `FOSAY_WALLET` / `FOSAY_PAY_RULE_ID` / `FOSAY_ASK_RULE_ID`, else the pairing file |
| Relayer | `FOSAY_RELAYER_URL`, else `<FOSAY_API_URL>/relay` |

The relayer matters: the agent signs its own transactions but the FOSAY API pays the network
fee, so `propose` and `cancel` need a reachable API. A key file readable by group or others
is refused (`packages/agent/src/keys.ts:55`).

Environment variables (the network and agent blocks are filled in in
`examples/node-agent/.env.example`):

| Variable | Default | Meaning |
|---|---|---|
| `FOSAY_API_URL` | none | FOSAY API base URL; the relayer is at `<url>/relay` |
| `FOSAY_RELAYER_URL` | `<FOSAY_API_URL>/relay` | Override the relayer URL |
| `FOSAY_AGENT_KEY_FILE` | `~/.fosay/agent.key` | Agent key file |
| `FOSAY_AGENT_SECRET` | none | Agent secret as an environment variable instead of a file |
| `FOSAY_WALLET_FILE` | `~/.fosay/wallet.json` | Where `pair` saves the pairing |
| `FOSAY_WALLET`, `FOSAY_PAY_RULE_ID`, `FOSAY_ASK_RULE_ID` | none | Set the pairing directly, without a file |
| `STELLAR_NETWORK`, `STELLAR_RPC_URL`, `STELLAR_NETWORK_PASSPHRASE` | FOSAY testnet deployment | Needed only for your own deployment |
| `FOSAY_MANDATE_POLICY_ID`, `FOSAY_APPROVALS_ID`, `USDC_SAC_ID`, `OZ_*` | FOSAY testnet deployment | Same |

`agent.status()` reads the wallet back (`packages/agent/src/agent.ts:100`):

```ts
const s = await agent.status();
// { wallet, payRule, askRule, agentPublicKey, balance, budget, remaining,
//   maxPerTx, periodLedgers, paused, pendingRequests }
```

## 4. Call `fosayFetch`

Real signature (`packages/agent/src/fetch.ts:43`):

```ts
export async function fosayFetch(
  agent: FosayAgent,
  input: string | URL,
  init: RequestInit = {},
  opts: FosayFetchOptions = {},
): Promise<FosayFetchResult>
```

Options (`packages/agent/src/fetch.ts:19`):

| Option | Type | Meaning |
|---|---|---|
| `maxAmount` | `bigint` | Refuse — and ask instead — for any single payment above this, in base units |
| `memo` | `string` | Memo for the approval request; defaults to `x402 <METHOD> <url>` |
| `ttlLedgers` | `number` | Lifetime of the approval request; default `17280` (`DEFAULT_REQUEST_TTL_LEDGERS`, `packages/agent/src/agent.ts:41`) |
| `fetchImpl` | `typeof globalThis.fetch` | Underlying fetch, for tests or a custom agent |

The result is a discriminated union on `kind` (`packages/agent/src/fetch.ts:8`):

```ts
type FosayFetchResult =
  | { kind: 'response'; response: Response; paid: boolean; transaction?: string }
  | {
      kind: 'approval_requested';
      intentId: bigint;
      hash: string;
      amount: bigint;
      payTo: string;
      reason: PaymentPreflight['reason'];
    };
```

```ts
import { fosayFetch } from '@fosay/agent';
import { fromBaseUnits, toBaseUnits } from '@fosay/sdk';

const r = await fosayFetch(
  agent,
  'https://paid-api.example/report',
  {},                                        // RequestInit: method, headers, body, …
  { maxAmount: toBaseUnits('1'), memo: 'Monthly report' },
);

if (r.kind === 'response') {
  console.info(`HTTP ${r.response.status}${r.paid ? `, paid (tx ${r.transaction})` : ''}`);
  console.info(await r.response.text());
} else {
  console.info(`asked the owner: request #${r.intentId} (${r.reason})`);
}
```

How it decides (`packages/agent/src/fetch.ts:49`): `fosayFetch` wraps `@x402/fetch` with
FOSAY's `exact`-on-Stellar payer scheme. On an HTTP 402 the scheme checks the on-chain
mandate before signing (`packages/sdk/src/x402/scheme.ts:74`):

- **Pays** when the price is within `maxAmount`, the mandate's `maxPerTx` and the remaining
  budget. `paid` is `true` and `transaction` is the settlement hash.
- **Asks** when it is not, by throwing `NEEDS_APPROVAL` internally; `fosayFetch` catches it,
  calls `agent.propose(...)` and returns `kind: 'approval_requested'`
  (`packages/agent/src/fetch.ts:61`). Nothing has been paid.
- **Throws** for a `Paused` mandate or a recipient that is not on the mandate allowlist —
  those are never turned into a request (`packages/sdk/src/x402/scheme.ts:79`).

`reason` says which limit was hit (`packages/sdk/src/x402/scheme.ts:12`), checked in this
order (`packages/sdk/src/x402/scheme.ts:96`):

| `reason` | Caused by |
|---|---|
| `over_call_cap` | `opts.maxAmount` |
| `over_per_tx_cap` | the mandate's `maxPerTx` |
| `over_budget` | the mandate's remaining budget |

Amounts are base units with 7 decimals: `toBaseUnits('1.5')` is `15_000_000n` and
`fromBaseUnits(15_000_000n)` is `'1.5'` (`packages/sdk/src/scval.ts:66`).

## 5. Handle an `approval_requested` result

An `approval_requested` result means the agent has **not** paid anything. It has opened a
request on the wallet's queue and the owner has been notified. Read the fields:

| Field | Type | Meaning |
|---|---|---|
| `intentId` | `bigint` | The request id. Use it for every later call. |
| `hash` | `string` | The `propose` transaction hash |
| `amount` | `bigint` | What was asked for, base units |
| `payTo` | `string` | Who would be paid |
| `reason` | `string` | `over_call_cap`, `over_per_tx_cap` or `over_budget` |

```ts
if (r.kind === 'approval_requested') {
  console.info(`request #${r.intentId} for ${fromBaseUnits(r.amount)} USDC to ${r.payTo} (${r.reason})`);
}
```

Then wait for the owner. Do not retry the payment: the request is the payment, and the
owner approves or rejects that request in the app.

## 6. Poll the request until it is terminal

`agent.requestStatus(id)` reads the on-chain intent (`packages/agent/src/agent.ts:173`) and
throws `NotFound` if the id belongs to a different wallet:

```ts
const intent = await agent.requestStatus(r.intentId);
// { id, account, token, to, amount, memo, mandateHash, createdLedger, expiresLedger, status }
```

`status` is one of `Pending`, `Executed`, `Cancelled`, `Expired`
(`packages/sdk/src/clients.ts:12`):

| Status | Meaning |
|---|---|
| `Pending` | Awaiting the owner. Keep polling. |
| `Executed` | Approved and paid. |
| `Cancelled` | Rejected by the owner, or withdrawn with `agent.cancel(id)` (`packages/agent/src/agent.ts:146`). |
| `Expired` | Past `expiresLedger`; nothing was paid. |

```ts
const TERMINAL = new Set(['Executed', 'Cancelled', 'Expired']);

async function waitForDecision(agent: FosayAgent, id: bigint, timeoutMs = 600_000): Promise<Intent> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const intent = await agent.requestStatus(id);
    if (TERMINAL.has(intent.status)) return intent;
    if (Date.now() >= deadline) throw new Error(`request #${id} still ${intent.status}`);
    await new Promise((resolve) => setTimeout(resolve, 5_000)); // ~one testnet ledger
  }
}
```

`examples/node-agent/src/index.ts` is this loop with the surrounding `fosayFetch` call, ready
to run.

If you already poll the FOSAY API yourself, the same read is `GET /intents/:id`
([HTTP API](../apps/docs/developers/api.md)). `agent.status().pendingRequests` gives the
count of open requests for the wallet.

## 7. Errors

`fosayFetch`, `propose`, `cancel` and `requestStatus` throw `FosayError`, which carries a
stable `code` (`Paused`, `BudgetExceeded`, `RecipientNotAllowed`, `TX_FAILED`, …). Wrap the
call and use `decodeError` so anything thrown by stellar-sdk or fetch is normalised too
(`packages/sdk/src/errors.ts:131`):

```ts
import { decodeError } from '@fosay/sdk';

try {
  await fosayFetch(agent, url);
} catch (e) {
  const err = decodeError(e);
  console.error(err.code, err.message); // never log the key
}
```

Error messages are safe to show; secrets are redacted. The agent key itself is never
returned by any API.

## 8. Safety

- Keep the key on the agent's machine, mode `0600`. If it leaks, the owner **Revokes** the
  agent in the app; then `keygen --force` and pair again.
- A leaked key can only spend within the mandate, so keep budgets small.
- `maxAmount` is the agent-side backstop; the mandate is the real limit and is enforced
  on-chain.
- Testnet only, not audited. Don't use it with real funds.
