/**
 * FOSAY node-agent example: pair a key, pay an x402 endpoint, wait for the owner.
 *
 * Pairing is a separate step (see ../../docs/AGENT_INTEGRATION.md):
 *
 *   node packages/agent/bin/fosay-agent.mjs keygen
 *   # web app -> Connect agent -> paste the public key -> approve -> copy the code
 *   node packages/agent/bin/fosay-agent.mjs pair <code>
 *
 * Then run this against testnet:
 *
 *   pnpm --filter @fosay/example-node-agent start -- https://paid-api.example/report
 *   pnpm --filter @fosay/example-node-agent start -- https://paid-api.example/report --max 1
 *
 * If the price fits the mandate it is paid and the body is printed. Otherwise the agent
 * opens an approval request, prints its id, and polls the owner's decision.
 */
import { decodeError, fromBaseUnits, toBaseUnits } from '@fosay/sdk';
import type { Intent } from '@fosay/sdk';
import { fosayFetch, loadAgentRuntime } from '@fosay/agent';
import type { FosayAgent } from '@fosay/agent';

/** Statuses at which a request cannot change any more. */
const TERMINAL: ReadonlySet<Intent['status']> = new Set(['Executed', 'Cancelled', 'Expired']);

/** Testnet ledgers are ~5 s; polling faster than that only adds RPC load. */
const POLL_MS = 5_000;
const DEFAULT_TIMEOUT_MS = 10 * 60_000;

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const usdc = (units: bigint): string => fromBaseUnits(units);

/** Polls `requestStatus` until the request is decided, or the timeout expires. */
async function waitForDecision(
  agent: FosayAgent,
  id: bigint,
  timeoutMs = DEFAULT_TIMEOUT_MS,
): Promise<Intent> {
  const deadline = Date.now() + timeoutMs;
  let last: Intent | undefined;
  while (Date.now() < deadline) {
    last = await agent.requestStatus(id);
    if (TERMINAL.has(last.status)) return last;
    await sleep(POLL_MS);
  }
  throw new Error(`request #${id} is still ${last?.status ?? 'unknown'} after ${timeoutMs / 1000}s`);
}

async function main(argv: string[]): Promise<void> {
  const url = argv[0];
  if (!url) throw new Error('usage: node-agent <url> [--max <usdc>]');

  const maxAt = argv.indexOf('--max');
  const maxArg = maxAt === -1 ? undefined : argv[maxAt + 1];
  if (maxArg !== undefined && !/^\d+(?:\.\d{1,7})?$/.test(maxArg)) {
    throw new Error(`--max must be a USDC amount like "1.5", got ${maxArg}`);
  }

  const { agent } = loadAgentRuntime(process.env);

  const s = await agent.status();
  console.info(
    `wallet ${s.wallet} — ${usdc(s.remaining)} of ${usdc(s.budget)} left, ` +
      `${usdc(s.maxPerTx)} per payment, ${s.pendingRequests} pending`,
  );

  const r = await fosayFetch(agent, url, {}, maxArg === undefined ? {} : { maxAmount: toBaseUnits(maxArg) });

  if (r.kind === 'response') {
    console.info(`HTTP ${r.response.status}${r.paid ? `, paid (tx ${r.transaction ?? 'unknown'})` : ''}`);
    console.info(await r.response.text());
    return;
  }

  console.info(
    `needs approval (${r.reason}): asked the owner for ${usdc(r.amount)} to ${r.payTo} — request #${r.intentId}`,
  );

  const decision = await waitForDecision(agent, r.intentId);
  if (decision.status === 'Executed') {
    console.info(`approved and paid: ${usdc(decision.amount)} to ${decision.to} — "${decision.memo}"`);
    return;
  }
  console.info(`request #${decision.id} ${decision.status.toLowerCase()}; nothing was paid.`);
}

main(process.argv.slice(2)).catch((e: unknown) => {
  const fe = decodeError(e);
  console.error(`error (${fe.code}): ${fe.message}`);
  process.exitCode = 1;
});
