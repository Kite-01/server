import { db, dbWithTransaction } from "../db";
import { cctpPayout } from "../shared/cctp";
import { chain, event } from "../db/schema";
import { ChainStatus, WebhookCategory } from "../shared/constants";
import { chainStatusOf } from "./x402Access.service";
import { Chains } from "../shared/chains/registry";
import { Scheduler } from "../shared/scheduler";
import { eq } from "drizzle-orm";

const load = (chainId: string) =>
  db.query.chain.findFirst({
    where: eq(chain.id, chainId),
    with: { config: { with: { settlementToken: true } } },
  });

type Row = NonNullable<Awaited<ReturnType<typeof load>>>;

// the status a change from `before` to `after` announces, if any
const change = (before: Row | undefined, after: Row) => {
  const from = before ? chainStatusOf(before) : null;
  const to = chainStatusOf(after);
  if (from === to) return null;

  if (to === ChainStatus.Live) return { from, to };
  if (from === ChainStatus.Live) return { from, to };
  // a chain that was configured but off can still be deleted; one that never was isn't announced
  if (to === ChainStatus.Deleted && before?.config) return { from, to };
  return null;
};

export class ChainEventsService {
  /** Runs a write to a chain and announces the state it moved the chain to, if it moved. */
  track = async <T>(chainId: string, write: () => Promise<T>) => {
    const before = await load(chainId);
    const result = await write();
    const after = await load(chainId);

    const moved = after && change(before, after);
    if (!moved) return result;

    await db.transaction(async (tx) => {
      const meta = Chains[after.caip2Id];
      const [created] = await tx
        .insert(event)
        .values({
          appId: null,
          category: WebhookCategory.Chain,
          previousCategoryStatus: moved.from,
          currentCategoryStatus: moved.to,
          data: {
            chainId,
            caip2Id: after.caip2Id,
            name: meta?.name ?? after.caip2Id,
            testnet: !!meta?.testnet,
            beta: !!meta?.beta,
            settlementToken: after.config?.settlementToken ?? null,
            x402: !!after.config?.x402Enabled,
            cctpPayout: cctpPayout(
              after.caip2Id,
              after.config?.settlementToken?.address,
            ),
          },
        })
        .returning({ id: event.id });

      await Scheduler.enqueueEvent(null, created.id, dbWithTransaction(tx));
    });

    return result;
  };
}
