import {
  ChainStatesKvKey,
  ChainStatus,
  KeyType,
  WebhookCategory,
} from "../shared/constants";
import { db, dbWithTransaction } from "../db";
import { getSupportedChains } from "../shared/chains";
import { chain, event, kv } from "../db/schema";
import { chainStatusOf } from "./x402Access.service";
import { Scheduler } from "../shared/scheduler";
import { Chains } from "../shared/chains/registry";
import { eq } from "drizzle-orm";

type Announced = Record<string, { status: ChainStatus; changes: number }>;

export class ChainEventsService {
  // emits a Chain event when the chain's state differs from the last one announced
  announce = async (chainId: string) => {
    return db.transaction(async (tx) => {
      await tx
        .insert(kv)
        .values({ key: ChainStatesKvKey, type: KeyType.String, value: "{}" })
        .onConflictDoNothing();

      const [locked] = await tx
        .select({ value: kv.value })
        .from(kv)
        .where(eq(kv.key, ChainStatesKvKey))
        .for("update");

      const announced = JSON.parse(locked?.value ?? "{}") as Announced;
      const row = await tx.query.chain.findFirst({
        where: eq(chain.id, chainId),
        with: { config: { with: { settlementToken: true } } },
      });

      if (!row) {
        return null;
      }

      const current = chainStatusOf(row);
      const last = announced[chainId];
      const inRegistry = getSupportedChains().some(
        (item) => item.caip2Id === row.caip2Id,
      );

      let status: ChainStatus | null = null;
      if (current === ChainStatus.Live && last?.status !== ChainStatus.Live) {
        status = ChainStatus.Live;
      } else if (
        current === ChainStatus.Deactivated &&
        last?.status === ChainStatus.Live
      ) {
        status = ChainStatus.Deactivated;
      } else if (
        current === ChainStatus.Deleted &&
        last &&
        last.status !== ChainStatus.Deleted
      ) {
        status = ChainStatus.Deleted;
      }

      if (!status) {
        return null;
      }

      const changes = (last?.changes ?? 0) + 1;
      announced[chainId] = { status, changes };

      await tx
        .update(kv)
        .set({ value: JSON.stringify(announced) })
        .where(eq(kv.key, ChainStatesKvKey));

      const meta = Chains[row.caip2Id];
      const reason =
        status === ChainStatus.Deactivated && !inRegistry
          ? "This server no longer supports the chain"
          : undefined;

      const [created] = await tx
        .insert(event)
        .values({
          appId: null,
          sourceId: `chain:${chainId}:${status}:${changes}`,
          category: WebhookCategory.Chain,
          previousCategoryStatus: last?.status ?? null,
          currentCategoryStatus: status,
          data: {
            chainId,
            caip2Id: row.caip2Id,
            name: meta?.name ?? row.caip2Id,
            testnet: !!meta?.testnet,
            beta: !!meta?.beta,
            settlementToken: row.config?.settlementToken ?? null,
            x402: !!row.config?.x402Enabled,
            ...(reason ? { reason } : {}),
          },
        })
        .onConflictDoNothing()
        .returning();

      if (created) {
        await Scheduler.enqueueEvent(null, created.id, dbWithTransaction(tx));
      }

      return created ?? null;
    });
  };

  // a deploy can add chains to the registry or remove them: announce the difference once
  announceAll = async () => {
    const rows = await db.select({ id: chain.id }).from(chain);
    for (const row of rows) {
      await this.announce(row.id);
    }
  };
}
