import { encodeFunctionData, keccak256, parseAbi, type Hex } from "viem";
import { db, dbWithTransaction, type DatabaseOrTransaction } from "../db";
import { event, payout, transfer, transferTimeline } from "../db/schema";
import type { TimelineRef } from "../db/schema/transferTimeline";
import { ChainType, PayoutStatus, WebhookCategory } from "../shared/constants";
import { getOnchainActor, getStellarActor } from "../shared/onchainActor";
import { NotFoundError, PreconditionError } from "../shared/errors";
import { findChain, getChain } from "../shared/chains";
import { and, eq, inArray } from "drizzle-orm";
import { ChainService } from "./Chain.service";
import { Scheduler } from "../shared/scheduler";
import { CCTPRoute } from "../shared/cctp";
import { KvService } from "./Kv.service";
import { common } from "../shared/common";
import { iris } from "../sdks/Iris";
import { xdr } from "@stellar/stellar-sdk";

type PayoutRow = typeof payout.$inferSelect & {
  destinationChain: {
    caip2Id: Caip2Id;
  };
};

export class PayoutService {
  private explorerUrl = (caip2Id: Caip2Id, hash: string | null) => {
    const url = findChain(caip2Id)?.blockExplorer?.url;
    return hash && url ? `${url}/tx/${hash}` : null;
  };

  toView = (row: PayoutRow, sourceCaip2Id: Caip2Id) => {
    return {
      status: row.status,
      destinationChainId: row.destinationChainId,
      destinationCaip2Id: row.destinationChain.caip2Id,
      recipient: row.recipient,
      amount: row.amount,
      maxFee: row.maxFee,
      burnHash: row.burnHash,
      burnExplorerUrl: this.explorerUrl(sourceCaip2Id, row.burnHash),
      destinationHash: row.destinationHash,
      destinationExplorerUrl: this.explorerUrl(
        row.destinationChain.caip2Id,
        row.destinationHash,
      ),
      attested: row.attestation !== null,
      attempts: row.attempts,
      error: row.error,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  };

  private load = async (
    transferId: string,
    executor: DatabaseOrTransaction = db,
  ) => {
    const row = await executor.query.payout.findFirst({
      where: eq(payout.transferId, transferId),
      with: {
        destinationChain: {
          columns: {
            caip2Id: true,
          },
        },
        transfer: {
          columns: {
            appId: true,
          },
          with: {
            quote: {
              with: {
                chain: {
                  columns: {
                    caip2Id: true,
                  },
                },
              },
            },
          },
        },
      },
    });

    if (!row) {
      return null;
    }

    const { transfer: owner, ...rest } = row;

    return {
      row: rest as PayoutRow,
      appId: owner.appId,
      source: owner.quote.chain.caip2Id,
    };
  };

  private move = async (
    transferId: string,
    from: PayoutStatus[],
    to: PayoutStatus,
    set: Partial<typeof payout.$inferInsert>,
    description: string,
    refs: (source: string) => TimelineRef[] = () => [],
  ) => {
    return db.transaction(async (tx) => {
      const [moved] = await tx
        .update(payout)
        .set({ ...set, status: to })
        .where(
          and(eq(payout.transferId, transferId), inArray(payout.status, from)),
        )
        .returning({ status: payout.status });

      if (!moved) {
        return false;
      }

      const loaded = (await this.load(transferId, tx))!;
      const announced = [
        PayoutStatus.Burned,
        PayoutStatus.Delivered,
        PayoutStatus.Fallback,
        PayoutStatus.Failed,
      ].includes(to);

      const [created] = announced
        ? await tx
            .insert(event)
            .values({
              appId: loaded.appId,
              category: WebhookCategory.Payout,
              previousCategoryStatus: from.length === 1 ? from[0] : null,
              currentCategoryStatus: to,
              data: common.serializeData({
                transferId,
                ...this.toView(loaded.row, loaded.source),
              }),
            })
            .returning({ id: event.id })
        : [];

      await tx.insert(transferTimeline).values({
        transferId,
        eventId: created?.id ?? null,
        description,
        refs: refs(loaded.source),
      });

      if (created) {
        await Scheduler.enqueueEvent(
          loaded.appId,
          created.id,
          dbWithTransaction(tx),
        );
      }

      return true;
    });
  };

  private fail = (transferId: string, from: PayoutStatus, error: string) => {
    return this.move(
      transferId,
      [from],
      PayoutStatus.Failed,
      { error },
      `Payout failed: ${error}`,
    );
  };

  burned = async (transferId: string, amount: bigint, burnHash: string) => {
    const moved = await this.move(
      transferId,
      [PayoutStatus.Pending],
      PayoutStatus.Burned,
      { amount, burnHash },
      "Burned through CCTP; waiting for Circle's attestation",
      (source) => [{ kind: "tx", caip2Id: source, value: burnHash }],
    );

    if (moved) {
      await Scheduler.enqueuePayoutAttest(transferId);
    }
  };

  fellBack = async (transferId: string, burnHash: string) => {
    const row = await db.query.transfer.findFirst({
      where: eq(transfer.id, transferId),
      columns: {
        settlementRecipient: true,
      },
    });

    await this.move(
      transferId,
      [PayoutStatus.Pending],
      PayoutStatus.Fallback,
      { burnHash },
      "The CCTP burn failed, so the payment settled on its own chain",
      (source) => [
        { kind: "tx", caip2Id: source, value: burnHash },
        ...(row?.settlementRecipient
          ? [
              {
                kind: "address" as const,
                caip2Id: source,
                value: row.settlementRecipient,
                label: "Settled to",
              },
            ]
          : []),
      ],
    );
  };

  attest = async (transferId: string, lastAttempt = false) => {
    const loaded = await this.load(transferId);
    if (!loaded || loaded.row.status !== PayoutStatus.Burned) {
      return;
    }

    const { row, source } = loaded;

    await db
      .update(payout)
      .set({ attempts: row.attempts + 1 })
      .where(eq(payout.transferId, transferId));

    const found = await iris.attestation(
      CCTPRoute(source)!.domain,
      row.burnHash!,
    );

    if (!found) {
      if (lastAttempt) {
        await this.fail(
          transferId,
          PayoutStatus.Burned,
          "Circle hasn't attested the burn",
        );

        return;
      }

      throw new PreconditionError("Waiting for Circle's attestation");
    }

    const moved = await this.move(
      transferId,
      [PayoutStatus.Burned],
      PayoutStatus.Attested,
      {
        message: found.message,
        messageHash: keccak256(found.message as Hex),
        attestation: found.attestation,
        error: null,
      },
      "Circle attested the burn",
    );

    if (moved) {
      await Scheduler.enqueuePayoutMint(transferId);
    }
  };

  mint = async (transferId: string, lastAttempt = false) => {
    const loaded = await this.load(transferId);
    if (!loaded || loaded.row.status !== PayoutStatus.Attested) {
      return;
    }

    const { row } = loaded;

    await db
      .update(payout)
      .set({ attempts: row.attempts + 1 })
      .where(eq(payout.transferId, transferId));

    let destinationHash: string | null;

    try {
      destinationHash = await this.sendMint(row);
    } catch (e) {
      if (!lastAttempt) {
        throw e;
      }

      await this.fail(transferId, PayoutStatus.Attested, (e as Error).message);
      return;
    }

    const name = getChain(row.destinationChain.caip2Id).name;

    await this.move(
      transferId,
      [PayoutStatus.Attested],
      PayoutStatus.Delivered,
      { destinationHash, error: null },
      `Paid out on ${name}`,
      () => [
        ...(destinationHash
          ? [
              {
                kind: "tx" as const,
                caip2Id: row.destinationChain.caip2Id,
                value: destinationHash,
              },
            ]
          : []),
        {
          kind: "address",
          caip2Id: row.destinationChain.caip2Id,
          value: row.recipient,
          label: "Recipient",
        },
      ],
    );
  };

  private sendMint = async (row: PayoutRow) => {
    const caip2Id = row.destinationChain.caip2Id;
    const route = CCTPRoute(caip2Id)!;

    const chain = await new ChainService().getChainByCaip2Id(caip2Id);
    const rpcUrls = chain?.config?.rpcUrls ?? [];

    if (route.type === ChainType.Stellar) {
      const result = await getStellarActor().invoke(
        caip2Id,
        route.forwarder!,
        "mint_and_forward",
        [
          xdr.ScVal.scvBytes(
            Buffer.from(row.message!.replace(/^0x/, ""), "hex"),
          ),
          xdr.ScVal.scvBytes(
            Buffer.from(row.attestation!.replace(/^0x/, ""), "hex"),
          ),
        ],
        rpcUrls,
      );

      if (result.status !== "success") {
        throw new Error(`The mint failed: ${result.failure}`);
      }

      return result.transactionHash;
    }

    const MessageTransmitterV2 = parseAbi([
      "function receiveMessage(bytes message, bytes attestation) returns (bool)",
      "function usedNonces(bytes32 nonce) view returns (uint256)",
    ]);

    const actor = getOnchainActor(ChainType.Evm);
    const client = await actor.publicClient(caip2Id, rpcUrls);
    const used = await client.readContract({
      address: route.messageTransmitter as Hex,
      abi: MessageTransmitterV2,
      functionName: "usedNonces",
      args: [`0x${row.message!.replace(/^0x/, "").slice(24, 88)}` as Hex], // a CCTP v2 message: version, source domain, destination domain, then the nonce
    });

    if (used !== 0n) {
      return null;
    }

    return actor.sendTransaction(
      {
        caip2Id,
        to: route.messageTransmitter,
        data: encodeFunctionData({
          abi: MessageTransmitterV2,
          functionName: "receiveMessage",
          args: [row.message as Hex, row.attestation as Hex],
        }),
        value: 0n,
      },
      { variables: await new KvService().getSdkOptionVariables() },
    );
  };

  retry = async (transferId: string) => {
    const loaded = await this.load(transferId);
    if (!loaded) {
      throw new NotFoundError("payout", transferId);
    }

    if (loaded.row.status !== PayoutStatus.Failed) {
      throw new PreconditionError("Only a failed payout can be retried");
    }

    const attested = !!loaded.row.attestation;
    const to = attested ? PayoutStatus.Attested : PayoutStatus.Burned;
    await this.move(
      transferId,
      [PayoutStatus.Failed],
      to,
      { error: null },
      attested ? "Retrying the mint" : "Retrying the attestation",
    );

    await (attested
      ? Scheduler.enqueuePayoutMint(transferId)
      : Scheduler.enqueuePayoutAttest(transferId));

    return this.toView((await this.load(transferId))!.row, loaded.source);
  };
}
