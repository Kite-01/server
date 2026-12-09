import {
  chainConfig,
  customer,
  event,
  quote,
  quoteFee,
  transfer,
  transferTimeline,
  deposit,
  app,
  payout,
} from "../db/schema";
import type { TimelineRef } from "../db/schema/transferTimeline";
import {
  AppError,
  NotFoundError,
  PreconditionError,
  QuoteExpiredError,
  TransferStructMismatchError,
} from "../shared/errors";
import {
  CancelledTransferWatchSeconds,
  ChainType,
  OneMinute,
  Provider,
  PayoutStatus,
  QuoteChannel,
  Settlement,
  SettlementReason,
  SettleableTransferStatuses,
  TerminalTransferStatuses,
  TransferStatus,
  WebhookCategory,
} from "../shared/constants";
import {
  paginate,
  searchPattern,
  type WithPageInput,
} from "../shared/pagination";
import {
  and,
  asc,
  count,
  desc,
  eq,
  ilike,
  inArray,
  isNull,
  not,
  or,
  sql,
} from "drizzle-orm";
import {
  getNearActor,
  getOnchainActor,
  getStellarActor,
  getGnoActor,
} from "../shared/onchainActor";
import {
  kiteStellar,
  StellarKiteErrors,
  StellarSacErrors,
  type StellarKiteStatus,
  type StellarKiteTransfer,
} from "../shared/kiteStellarContract";
import {
  Address as StellarAddress,
  nativeToScVal,
  type xdr,
} from "@stellar/stellar-sdk";
import {
  isLegacyNearImplementation,
  kiteNear,
  nearNativeAvailable,
  NearNativeToken,
  type NearKiteStatus,
  type NearKiteTransfer,
} from "../shared/kiteNearContract";
import {
  getChain,
  getEvmChain,
  getNearChain,
  getStellarChain,
  getGnoChain,
} from "../shared/chains";
import { db, dbWithTransaction, type DatabaseOrTransaction } from "../db";
import { formatUnits, getAddress, zeroAddress, type Hex } from "viem";
import { buildCCTPLeg, noPayoutReason, type CCTPLeg } from "../shared/cctp";
import { kiteGno, type GnoKiteTransfer } from "../shared/kiteGnoContract";
import { OperatorForwardService } from "./OperatorForward.service";
import { StellarSimulationError } from "../sdks/StellarActor";
import { type OnchainNotifier } from "../sdks/interfaces/OnchainNotifier";
import { PaymentLinkService } from "./PaymentLink.service";
import { runProviderMethod } from "../shared/providers";
import { isStellarMuxed } from "../shared/stellarAddress";
import { whyCantReceive } from "../shared/recipients";
import { PayoutService } from "./Payout.service";
import { GnoCallError } from "../sdks/GnoActor";
import { ChainService } from "./Chain.service";
import { TokenService } from "./Token.service";
import { QuoteService } from "./Quote.service";
import { AppService } from "./App.service";
import { Scheduler } from "../shared/scheduler";
import { KvService } from "./Kv.service";
import { common } from "../shared/common";
import { kite } from "../shared/kiteContract";
import { omit } from "lodash";

type PrepareTransferInput = {
  transferId: string;
  quote: {
    sourceAmount: bigint;
    expiresAt: Date;
    uniswapPoolFeeTier: number | null;
    swapPool: string | null;
    sourceToken: {
      id: string;
      address: string;
    };
    targetToken: {
      id: string;
      address: string;
    };
    fees: Array<{
      id: string;
      feeAddress: string;
      amount: bigint;
    }>;
    chain: {
      caip2Id: Caip2Id;
    };
  };
  config: typeof chainConfig.$inferSelect;
  settlementRecipient: string;
  refundAddress: string;
  minAmountOut: bigint;
  track: boolean;
  cctp: CCTPLeg | null;
};

type PreparedTransfer = {
  kiteTransferInput: unknown;
  payinAddress: string;
  trackedBy: Provider[];
  refundAddress: string;
  settlementRecipient: string;
};

const NearFactoryCallGas = 300_000_000_000_000n;

export class TransferService {
  private sdkOptions = async (): Promise<SdkOptions> => {
    return {
      variables: await new KvService().getSdkOptionVariables(),
    };
  };

  private callbackSourceId = (item: OnchainNotifierCallbackResultItem) => {
    return `${item.caip2Id}/${item.blockchainHash.toLowerCase()}/${item.logIndex}/${item.type}`;
  };

  private loadTransfer = (
    transferId: string,
    executor: DatabaseOrTransaction = db,
  ) => {
    return executor.query.transfer.findFirst({
      where: eq(transfer.id, transferId),
      with: {
        quote: {
          with: {
            sourceToken: true,
            targetToken: true,
            chain: {
              with: {
                config: true,
              },
            },
          },
        },
      },
    });
  };

  private getOnchainTransfer = async (transferId: string) => {
    const row = await this.loadTransfer(transferId);
    if (!row) {
      throw new NotFoundError("transfer", transferId);
    }

    const config = row.quote.chain.config;
    if (!config) {
      throw new AppError("Selected chain is not configured");
    }

    const caip2Id = row.quote.chain.caip2Id;
    const onchainActor = getOnchainActor(getChain(caip2Id).type);
    const client = await onchainActor.publicClient(
      caip2Id,
      config.rpcUrls ?? [],
    );

    const struct = kite.deserializeTransferInput(row.kiteTransferInput);
    const predictedAddress = await kite.predictAddress(
      client,
      config.kiteFactoryAddress,
      struct,
    );

    if (!common.isSameAddress(predictedAddress, row.payinAddress)) {
      throw new TransferStructMismatchError(
        row.id,
        row.payinAddress,
        predictedAddress,
      );
    }

    return {
      row,
      caip2Id,
      factoryAddress: config.kiteFactoryAddress,
      struct,
      client,
      onchainActor,
    };
  };

  private sendFactoryCall = async (
    ctx: Awaited<ReturnType<TransferService["getOnchainTransfer"]>>,
    data: Hex,
    useGasSponsor = true,
    onSubmitted?: (callId: string) => Promise<void>,
  ) => {
    const options = await this.sdkOptions();
    const transactionHash = await ctx.onchainActor.sendTransaction(
      { caip2Id: ctx.caip2Id, to: ctx.factoryAddress, data, value: 0n },
      options,
      { useGasSponsor, onSubmitted },
    );

    return ctx.onchainActor.waitForReceipt(ctx.caip2Id, transactionHash);
  };

  private triggerCallbackFromReceipt = async (
    caip2Id: Caip2Id,
    payinAddress: string,
    receipt: OnchainActorReceipt,
  ) => {
    const items = kite
      .parseContractLogs(
        caip2Id,
        receipt.logs.map((log) => ({
          ...log,
          logIndex: String(log.logIndex),
          transactionHash: log.transactionHash ?? receipt.transactionHash,
        })),
      )
      .filter((item) => common.isSameAddress(item.payinAddress, payinAddress));

    await this.handleOnchainNotifierCallback(items);
  };

  private trackAddress = async (
    caip2Id: Caip2Id,
    address: string,
    providers: Provider[],
  ): Promise<Provider[]> => {
    if (!providers.length) {
      return [];
    }

    const firstAccepting = async (
      track: (provider: Provider) => Promise<unknown>,
    ) => {
      let error: unknown;

      for (const provider of providers) {
        try {
          await track(provider);
          return provider;
        } catch (e) {
          error = e;
        }
      }

      throw error;
    };

    const options = await this.sdkOptions();
    const trackedBy = await Promise.all([
      firstAccepting((provider) =>
        runProviderMethod<OnchainNotifier, "trackAddressActivity">(
          [provider],
          "trackAddressActivity",
          { caip2Id, address },
          options,
        ),
      ),
      firstAccepting((provider) =>
        runProviderMethod<OnchainNotifier, "trackKiteContractEvent">(
          [provider],
          "trackKiteContractEvent",
          { caip2Id, contractAddress: address },
          options,
        ),
      ),
    ]);

    return [...new Set(trackedBy)];
  };

  private abandonSettlement = async (
    row: {
      id: string;
      status: TransferStatus;
      x402SettledAt: Date | null;
    },
    reason: string,
    balance: bigint,
  ) => {
    if (row.x402SettledAt) {
      await this.transitionTransferStatus(
        row.id,
        row.status,
        TransferStatus.Failed,
        `Settlement failed (${reason}); funds held for manual resolution`,
      );

      return;
    }

    if (balance === 0n) {
      await this.transitionTransferStatus(
        row.id,
        row.status,
        TransferStatus.Cancelled,
        "Transfer expired without payment",
      );

      return;
    }

    await db.transaction(async (transaction) => {
      const moved = await this.transitionTransferStatus(
        row.id,
        row.status,
        TransferStatus.Failed,
        `Settlement failed (${reason})`,
        undefined,
        transaction,
      );

      if (moved) {
        await Scheduler.enqueueRefund(row.id, dbWithTransaction(transaction));
      }
    });
  };

  private reconcileClosedTransfer = async (
    ctx: {
      row: {
        id: string;
        status: TransferStatus;
        payinAddress: string;
      };
    },
    status: string | null,
  ) => {
    if (status === "Settled") {
      await this.transitionTransferStatus(
        ctx.row.id,
        ctx.row.status,
        TransferStatus.Settled,
        "Transfer settled",
      );
    } else if (status === "Refunded") {
      await this.transitionTransferStatus(
        ctx.row.id,
        ctx.row.status,
        TransferStatus.Refunded,
        "Transfer refunded",
      );
    } else {
      throw new AppError(
        `Transfer ${ctx.row.id} is ${status} on-chain; expected it to be closed`,
      );
    }

    await this.enqueueLeftoverRecovery(ctx.row.id);
  };

  private enqueueLeftoverRecovery = async (transferId: string) => {
    const row = await db.query.transfer.findFirst({
      where: eq(transfer.id, transferId),
      with: {
        quote: {
          with: {
            sourceToken: true,
            targetToken: true,
          },
        },
        deposits: {
          with: {
            token: true,
          },
        },
      },
    });

    if (!row) {
      return;
    }

    const tokens = new Set(
      [
        row.quote.sourceToken.address,
        row.quote.targetToken.address,
        ...row.deposits.map((d) => d.token.address),
      ].map((address) => common.normalizeAddress(address)),
    );

    for (const tokenAddress of tokens) {
      await Scheduler.enqueueRecover(transferId, tokenAddress);
    }
  };

  private recoverToken = async (
    transferId: string,
    tokenAddress: string,
    destinationAddress: string,
    useGasSponsor = true,
  ) => {
    const _isNearTransfer = await this.isNearTransfer(transferId);
    if (_isNearTransfer) {
      return this.recoverNearToken(
        transferId,
        tokenAddress,
        destinationAddress,
      );
    }

    const _isStellarTransfer = await this.isStellarTransfer(transferId);
    if (_isStellarTransfer) {
      return this.recoverStellarToken(
        transferId,
        tokenAddress,
        destinationAddress,
      );
    }

    const _isGnoTransfer = await this.isGnoTransfer(transferId);
    if (_isGnoTransfer) {
      return this.recoverGnoToken(transferId, tokenAddress, destinationAddress);
    }

    const ctx = await this.getOnchainTransfer(transferId);
    const balance = await ctx.onchainActor.getBalance(
      ctx.caip2Id,
      tokenAddress,
      ctx.row.payinAddress,
    );

    if (balance === 0n) {
      return { status: "empty" as const };
    }

    const data = kite.factory.recover(
      ctx.struct,
      tokenAddress,
      destinationAddress,
    );

    const simulation = await kite.simulateFactoryCall(
      ctx.client,
      ctx.factoryAddress,
      ctx.onchainActor.getAddress(),
      data,
    );

    if (!simulation.ok) {
      return {
        status: "failed" as const,
        failure: simulation,
      };
    }

    const receipt = await this.sendFactoryCall(ctx, data, useGasSponsor);
    await this.triggerCallbackFromReceipt(
      ctx.caip2Id,
      ctx.row.payinAddress,
      receipt,
    );

    return { status: "sent" as const };
  };

  transitionTransferStatus = async (
    transferId: string,
    previousStatus: TransferStatus,
    currentStatus: TransferStatus,
    description: string,
    extra?: {
      settlementBlockchainHash?: string;
      refundBlockchainHash?: string;
      refs?: TimelineRef[];
    },
    executor: DatabaseOrTransaction = db,
  ) => {
    if (previousStatus === currentStatus) {
      return false;
    }

    return executor.transaction(async (transaction) => {
      const [updated] = await transaction
        .update(transfer)
        .set({
          status: currentStatus,
          ...(currentStatus === TransferStatus.Settled &&
          extra?.settlementBlockchainHash
            ? { settlementBlockchainHash: extra.settlementBlockchainHash }
            : {}),
          ...(currentStatus === TransferStatus.Refunded &&
          extra?.refundBlockchainHash
            ? { refundBlockchainHash: extra.refundBlockchainHash }
            : {}),
        })
        .where(
          and(eq(transfer.id, transferId), eq(transfer.status, previousStatus)),
        )
        .returning({
          appId: transfer.appId,
          x402Offer: transfer.x402Offer,
          x402AuthorizationNonce: transfer.x402AuthorizationNonce,
        });

      if (!updated) {
        return false;
      }

      const unusedOffer =
        updated.x402Offer &&
        !updated.x402AuthorizationNonce &&
        previousStatus === TransferStatus.AwaitingDeposit &&
        currentStatus === TransferStatus.Cancelled;

      if (unusedOffer) {
        await transaction.insert(transferTimeline).values({
          transferId,
          description,
          refs: extra?.refs,
        });

        await Scheduler.enqueueUntrack(
          transferId,
          0,
          dbWithTransaction(transaction),
        );

        return true;
      }

      const transfer_ = await transaction.query.transfer.findFirst({
        where: eq(transfer.id, transferId),
        columns: {
          trackedBy: false,
        },
        with: {
          quote: {
            with: {
              sourceToken: true,
              targetToken: true,
              chain: true,
              fees: true,
              customer: true,
              paymentLink: true,
            },
          },
        },
      });

      const [createdEvent] = await transaction
        .insert(event)
        .values({
          appId: updated.appId,
          category: WebhookCategory.Transfer,
          previousCategoryStatus: previousStatus,
          currentCategoryStatus: currentStatus,
          data: common.serializeData(transfer_),
        })
        .returning({ id: event.id });

      const caip2Id = transfer_!.quote.chain.caip2Id;
      const hash =
        currentStatus === TransferStatus.Settled
          ? extra?.settlementBlockchainHash
          : currentStatus === TransferStatus.Refunded
            ? extra?.refundBlockchainHash
            : undefined;

      await transaction.insert(transferTimeline).values({
        eventId: createdEvent.id,
        transferId,
        description,
        refs: [
          ...(hash ? [{ kind: "tx" as const, caip2Id, value: hash }] : []),
          ...(extra?.refs ?? []),
        ],
      });

      await Scheduler.enqueueEvent(
        updated.appId,
        createdEvent.id,
        dbWithTransaction(transaction),
      );

      if (TerminalTransferStatuses.includes(currentStatus)) {
        await Scheduler.enqueueUntrack(
          transferId,
          currentStatus === TransferStatus.Cancelled
            ? CancelledTransferWatchSeconds
            : 0,
          dbWithTransaction(transaction),
        );
      }

      return true;
    });
  };

  untrackTransfer = async (transferId: string) => {
    const row = await this.loadTransfer(transferId);
    if (!row) return;

    const caip2Id = row.quote.chain.caip2Id;
    const address = row.payinAddress;
    const options = await this.sdkOptions();

    for (const provider of row.trackedBy) {
      await runProviderMethod<OnchainNotifier, "untrackAddressActivity">(
        [provider],
        "untrackAddressActivity",
        { caip2Id, address },
        options,
      );

      await runProviderMethod<OnchainNotifier, "untrackKiteContractEvent">(
        [provider],
        "untrackKiteContractEvent",
        { caip2Id, contractAddress: address },
        options,
      );

      await db
        .update(transfer)
        .set({
          trackedBy: sql`array_remove(${transfer.trackedBy}, ${provider})`,
        })
        .where(eq(transfer.id, transferId));
    }
  };

  createDeposit = async (
    input: typeof deposit.$inferInsert,
    appId: string,
    transferId: string,
    sourceId: string,
  ) => {
    return db.transaction(async (transaction) => {
      const [row] = await transaction
        .insert(deposit)
        .values(input)
        .onConflictDoNothing()
        .returning();

      if (!row) {
        return false;
      }

      const [createdEvent] = await transaction
        .insert(event)
        .values({
          appId,
          category: WebhookCategory.Deposit,
          currentCategoryStatus: "Completed",
          sourceId,
          data: common.serializeData({ ...row, transferId }),
        })
        .onConflictDoNothing()
        .returning({ id: event.id });

      if (createdEvent) {
        await Scheduler.enqueueEvent(
          appId,
          createdEvent.id,
          dbWithTransaction(transaction),
        );
      }

      return true;
    });
  };

  getDepositsByAddress = async (address: string) => {
    return await db.query.deposit.findMany({
      where: eq(deposit.address, address),
      orderBy: desc(deposit.createdAt),
    });
  };

  private prepareEvmTransfer = async (
    input: PrepareTransferInput,
  ): Promise<PreparedTransfer> => {
    const { quote: quote_, config } = input;
    const caip2Id = quote_.chain.caip2Id;
    const chain = getEvmChain(caip2Id);
    const onchainActor = getOnchainActor(chain.type);
    const settlementRecipient = getAddress(input.settlementRecipient);

    const isSameToken = quote_.sourceToken.id === quote_.targetToken.id;
    const router =
      quote_.uniswapPoolFeeTier === 0
        ? chain.contracts.Uniswap?.UniswapV2Router02
        : chain.contracts.Uniswap?.SwapRouter02;

    if (!isSameToken && !router) {
      throw new AppError("This chain has no swap router");
    }

    const client = await onchainActor.publicClient(
      caip2Id,
      config.rpcUrls ?? [],
    );

    const struct = kite.buildTransferInput({
      transferId: input.transferId,
      payInTokenAddress: quote_.sourceToken.address,
      amountIn: quote_.sourceAmount,
      settlementTokenAddress: quote_.targetToken.address,
      settlementRecipient,
      minAmountOut: input.minAmountOut,
      fees: quote_.fees.map((fee) => ({
        id: fee.id,
        recipient: fee.feeAddress,
        amount: fee.amount,
      })),
      refundAddress: input.refundAddress,
      expiresAt: quote_.expiresAt,
      routerAddress: isSameToken || !router ? zeroAddress : router,
      poolFeeTier: quote_.uniswapPoolFeeTier ?? 0,
      implementation: await kite.getImplementation(
        client,
        config.kiteFactoryAddress,
      ),
      cctp: input.cctp,
    });

    const error = kite.validateTransferInput(struct);
    if (error) throw new AppError(error);

    const deployment = await kite.simulateFactoryCall(
      client,
      config.kiteFactoryAddress,
      onchainActor.getAddress(),
      kite.factory.deploy(struct),
    );

    if (!deployment.ok) {
      throw new AppError(
        deployment.kind === "revert"
          ? (deployment.errorName ?? deployment.message)
          : deployment.message,
      );
    }

    const payinAddress = await kite.predictAddress(
      client,
      config.kiteFactoryAddress,
      struct,
    );

    const trackedBy = input.track
      ? await this.trackAddress(
          caip2Id,
          payinAddress,
          config.onchainNotifierProviders ?? [],
        )
      : [];

    return {
      kiteTransferInput: kite.serializeTransferInput(struct),
      payinAddress,
      trackedBy,
      refundAddress: struct.refundAddress,
      settlementRecipient,
    };
  };

  private prepareNearTransfer = async (
    input: PrepareTransferInput,
  ): Promise<PreparedTransfer> => {
    const { quote: quote_, config } = input;
    const caip2Id = quote_.chain.caip2Id;
    const chain = getNearChain(caip2Id);
    const actor = getNearActor();
    const rpcUrls = config.rpcUrls ?? [];
    const factory = config.kiteFactoryAddress;

    const isSameToken = quote_.sourceToken.id === quote_.targetToken.id;
    const dcl = chain.contracts.Rhea?.dcl;
    if (!isSameToken && (!dcl || !quote_.swapPool)) {
      throw new AppError("This chain has no swap route for this token");
    }

    const implementation = await actor.view<string>(
      caip2Id,
      factory,
      "implementation",
      {},
      rpcUrls,
    );

    const struct = kiteNear.buildTransferInput({
      transferId: input.transferId,
      payInToken: quote_.sourceToken.address,
      amountIn: quote_.sourceAmount,
      settlementToken: quote_.targetToken.address,
      settlementRecipient: input.settlementRecipient,
      minAmountOut: input.minAmountOut,
      fees: quote_.fees.map((fee) => ({
        id: fee.id,
        recipient: fee.feeAddress,
        amount: fee.amount,
      })),
      refundAccount: input.refundAddress,
      expiresAt: quote_.expiresAt,
      swap:
        isSameToken || !dcl || !quote_.swapPool
          ? null
          : {
              router: dcl,
              pool: { Dcl: quote_.swapPool },
              wrap: chain.contracts.wrapNear,
            },
      implementation,
    });

    const error = kiteNear.validateTransferInput(struct);
    if (error) {
      throw new AppError(error);
    }

    const payinAddress = kiteNear.predictAddress(factory, struct);
    const derived = await actor.view<string>(
      caip2Id,
      factory,
      "predict_address",
      { transfer: struct },
      rpcUrls,
    );

    if (derived !== payinAddress) {
      throw new AppError(
        `The Kite factory derives ${derived} for this transfer, not ${payinAddress}`,
      );
    }

    if (struct.pay_in !== "Native") {
      const bounds = await actor.view<{ min: string }>(
        caip2Id,
        struct.pay_in.Token,
        "storage_balance_bounds",
        {},
        rpcUrls,
      );

      const result = await actor.functionCall(
        caip2Id,
        {
          contractId: factory,
          method: "register",
          args: { transfer: struct },
          deposit: BigInt(bounds.min),
          gas: 50_000_000_000_000n,
        },
        rpcUrls,
      );

      if (result.status !== "success") {
        throw new AppError(
          `Could not register the deposit account on ${struct.pay_in.Token}: ${result.failure ?? "unknown error"}`,
        );
      }
    }

    return {
      kiteTransferInput: struct,
      payinAddress,
      trackedBy: [],
      refundAddress: input.refundAddress,
      settlementRecipient: input.settlementRecipient,
    };
  };

  private isNearTransfer = async (transferId: string) => {
    const row = await this.loadTransfer(transferId);
    return !!row && getChain(row.quote.chain.caip2Id).type === ChainType.Near;
  };

  private getNearTransfer = async (transferId: string) => {
    const row = await this.loadTransfer(transferId);
    if (!row) throw new NotFoundError("transfer", transferId);

    const config = row.quote.chain.config;
    if (!config) throw new AppError("Selected chain is not configured");

    const struct = row.kiteTransferInput as unknown as NearKiteTransfer;
    const predicted = kiteNear.predictAddress(
      config.kiteFactoryAddress,
      struct,
    );

    if (predicted !== row.payinAddress) {
      throw new TransferStructMismatchError(
        row.id,
        row.payinAddress,
        predicted,
      );
    }

    return {
      row,
      caip2Id: row.quote.chain.caip2Id,
      factory: config.kiteFactoryAddress,
      rpcUrls: config.rpcUrls ?? [],
      struct,
      actor: getNearActor(),
    };
  };

  private nearBalance = async (
    ctx: Awaited<ReturnType<TransferService["getNearTransfer"]>>,
    token: string,
  ) => {
    return this.nearPayinBalance(
      ctx.caip2Id,
      token,
      ctx.row.payinAddress,
      ctx.struct.implementation,
    );
  };

  private nearPayinBalance = async (
    caip2Id: Caip2Id,
    token: string,
    address: string,
    implementation: string,
  ) => {
    const actor = getNearActor();
    if (token !== NearNativeToken) {
      return actor.getBalance(caip2Id, token, address);
    }

    const account = await actor.getAccount(caip2Id, address);
    return account ? nearNativeAvailable(account, implementation) : 0n;
  };

  private nearStatus = async (
    ctx: Awaited<ReturnType<TransferService["getNearTransfer"]>>,
  ) => {
    const account = await ctx.actor.getAccount(
      ctx.caip2Id,
      ctx.row.payinAddress,
      ctx.rpcUrls,
    );

    if (!account?.contract) {
      return null;
    }

    return ctx.actor.view<NearKiteStatus>(
      ctx.caip2Id,
      ctx.row.payinAddress,
      "get_status",
      {},
      ctx.rpcUrls,
    );
  };

  private deployNearDeposit = async (
    ctx: Awaited<ReturnType<TransferService["getNearTransfer"]>>,
  ) => {
    const deposit = await ctx.actor.view<string>(
      ctx.caip2Id,
      ctx.factory,
      "deploy_deposit",
      { transfer: ctx.struct },
      ctx.rpcUrls,
    );

    const result = await ctx.actor.functionCall(
      ctx.caip2Id,
      {
        contractId: ctx.factory,
        method: "deploy",
        args: { transfer: ctx.struct },
        deposit: BigInt(deposit),
        gas: 100_000_000_000_000n,
      },
      ctx.rpcUrls,
    );

    if (result.status !== "success") {
      throw new AppError(
        `Could not create the deposit account: ${result.failure ?? "unknown error"}`,
      );
    }
  };

  private reportStrandedExcess = async (
    ctx: Awaited<ReturnType<TransferService["getNearTransfer"]>>,
  ) => {
    const payIn = kiteNear.payInToken(ctx.struct);
    if (payIn === NearNativeToken) {
      return;
    }

    const amount = await this.nearBalance(ctx, payIn);
    if (amount === 0n) {
      return;
    }

    const { row } = ctx;

    const to = ctx.struct.refund_account;
    const { symbol, decimals } = row.quote.sourceToken;

    await db.transaction(async (tx) => {
      const [createdEvent] = await tx
        .insert(event)
        .values({
          appId: row.appId,
          category: WebhookCategory.ExcessRefund,
          currentCategoryStatus: "Failed",
          sourceId: `excess-refund-failed:${row.id}`,
          data: common.serializeData({
            transferId: row.id,
            caip2Id: ctx.caip2Id,
            tokenAddress: payIn,
            amount,
            to,
          }),
        })
        .onConflictDoNothing()
        .returning({ id: event.id });

      if (!createdEvent) return;

      await tx.insert(transferTimeline).values({
        transferId: row.id,
        eventId: createdEvent.id,
        description: `The overpayment of ${formatUnits(amount, decimals)} ${symbol} couldn't be returned; recover it from the pay-in address`,
        refs: [
          {
            kind: "address",
            caip2Id: ctx.caip2Id,
            value: to,
            label: "Refund address",
          },
          {
            kind: "address",
            caip2Id: ctx.caip2Id,
            value: row.payinAddress,
            label: "Pay-in address",
          },
        ],
      });

      await Scheduler.enqueueEvent(
        row.appId,
        createdEvent.id,
        dbWithTransaction(tx),
      );
    });
  };

  private closeNearDeposit = async (
    ctx: Awaited<ReturnType<TransferService["getNearTransfer"]>>,
  ) => {
    if (isLegacyNearImplementation(ctx.struct.implementation)) {
      return;
    }

    const failed = (reason: unknown) => {
      return console.warn(
        `Could not close the deposit account of transfer ${ctx.row.id}: ${reason}`,
      );
    };

    try {
      const result = await ctx.actor.functionCall(
        ctx.caip2Id,
        {
          contractId: ctx.factory,
          method: "close",
          args: { transfer: ctx.struct },
          gas: NearFactoryCallGas,
        },
        ctx.rpcUrls,
      );

      if (result.status !== "success") {
        failed(result.failure);
      }
    } catch (error) {
      failed(error);
    }
  };

  private sendNearFactoryCall = async (
    ctx: Awaited<ReturnType<TransferService["getNearTransfer"]>>,
    method: "settle" | "refund" | "recover",
    args: Record<string, unknown> = {},
  ) => {
    const result = await ctx.actor.functionCall(
      ctx.caip2Id,
      {
        contractId: ctx.factory,
        method,
        args: { transfer: ctx.struct, ...args },
        gas: NearFactoryCallGas,
      },
      ctx.rpcUrls,
    );

    const parsed = kiteNear.parseEvents(ctx.caip2Id, result.outcome);
    await this.handleOnchainNotifierCallback(
      parsed.items.filter((item) => item.payinAddress === ctx.row.payinAddress),
    );

    return { ...result, stopped: parsed.stopped };
  };

  private registerNearRecipients = async (
    ctx: Awaited<ReturnType<TransferService["getNearTransfer"]>>,
  ) => {
    await this.registerOnNearToken(ctx, kiteNear.settlementToken(ctx.struct), [
      ctx.struct.settlement_recipient,
      ...ctx.struct.fees.map((fee) => fee.recipient),
    ]);

    const payIn = kiteNear.payInToken(ctx.struct);

    if (
      payIn !== NearNativeToken &&
      (await this.nearBalance(ctx, payIn)) > BigInt(ctx.struct.amount_in)
    ) {
      await this.registerOnNearToken(ctx, payIn, [ctx.struct.refund_account]);
    }
  };

  private registerOnNearToken = async (
    ctx: Awaited<ReturnType<TransferService["getNearTransfer"]>>,
    token: string,
    recipients: string[],
  ) => {
    if (token === NearNativeToken) return;
    const accounts = [...new Set(recipients)];

    const unregistered: string[] = [];

    for (const account of accounts) {
      const balance = await ctx.actor.view<unknown>(
        ctx.caip2Id,
        token,
        "storage_balance_of",
        { account_id: account },
        ctx.rpcUrls,
      );

      if (!balance) {
        unregistered.push(account);
      }
    }

    if (!unregistered.length) {
      return;
    }

    const bounds = await ctx.actor.view<{ min: string }>(
      ctx.caip2Id,
      token,
      "storage_balance_bounds",
      {},
      ctx.rpcUrls,
    );

    const result = await ctx.actor.functionCall(
      ctx.caip2Id,
      unregistered.map((account) => ({
        contractId: token,
        method: "storage_deposit",
        args: { account_id: account, registration_only: true },
        deposit: BigInt(bounds.min),
        gas: 10_000_000_000_000n,
      })),
      ctx.rpcUrls,
    );

    if (result.status !== "success") {
      throw new AppError(
        `Could not register ${unregistered.join(", ")} on ${token}: ${result.failure}`,
      );
    }
  };

  private settleNearTransfer = async (transferId: string) => {
    const ctx = await this.getNearTransfer(transferId);
    let row = ctx.row;

    if (!SettleableTransferStatuses.includes(row.status)) {
      return;
    }

    const status = await this.nearStatus(ctx);
    if (status === "Settled" || status === "Refunded") {
      return this.reconcileClosedTransfer(ctx, status);
    }

    // a settlement that stopped after its swap resumes; nothing is checked again
    const resuming = status === "Executing";
    const amountIn = BigInt(ctx.struct.amount_in);
    const balance = await this.nearBalance(
      ctx,
      kiteNear.payInToken(ctx.struct),
    );

    if (!resuming) {
      const expired =
        BigInt(Math.floor(Date.now() / 1000)) > BigInt(ctx.struct.expires_at);

      if (balance < amountIn) {
        if (expired) {
          return this.abandonSettlement(
            row,
            "Transfer expired before it was paid in full",
            balance,
          );
        }

        if (row.status === TransferStatus.AwaitingDeposit) {
          return;
        }

        throw new AppError("Transfer is awaiting full deposit");
      }

      if (expired) {
        return this.abandonSettlement(
          row,
          "Transfer expired before it was settled",
          balance,
        );
      }
    }

    if (row.status !== TransferStatus.Processing) {
      const moved = await this.transitionTransferStatus(
        row.id,
        row.status,
        TransferStatus.Processing,
        "Transfer settlement submitted",
      );

      if (!moved) {
        return;
      }

      row = {
        ...row,
        status: TransferStatus.Processing,
      };
    }

    if (status === null || status === "Uninitialized") {
      await this.deployNearDeposit(ctx);
    }

    await this.registerNearRecipients(ctx);

    let stop;

    for (let attempt = 0; attempt < 3; attempt++) {
      const result = await this.sendNearFactoryCall(ctx, "settle");
      if (result.status !== "success") {
        throw new AppError(`Settlement failed: ${result.failure}`);
      }

      stop = result.stopped.at(-1);

      if (!stop || stop.status !== "Executing") {
        break;
      }
    }

    if (!stop) {
      await this.reportStrandedExcess(ctx);
      await this.closeNearDeposit(ctx);
      return;
    }

    if (stop.status === "Open") {
      if (stop.reason.startsWith("InsufficientPayment")) {
        throw new AppError("Deposit not visible to the contract yet");
      }

      return this.abandonSettlement(row, stop.reason, balance);
    }

    throw new AppError(
      `Settlement stopped at ${stop.step} (${stop.reason}); it resumes on the next attempt`,
    );
  };

  private refundNearTransfer = async (
    transferId: string,
  ): Promise<{ refunded: true } | { refunded: false; reason: string }> => {
    const ctx = await this.getNearTransfer(transferId);
    const row = ctx.row;

    const closed = this.closedReason(row);
    if (closed) {
      return {
        refunded: false,
        reason: closed,
      };
    }

    const status = await this.nearStatus(ctx);
    if (status === "Settled" || status === "Refunded") {
      await this.reconcileClosedTransfer(ctx, status);
      return {
        refunded: false,
        reason: "The transfer has already closed on-chain",
      };
    }

    if (status === "Executing") {
      throw new AppError("The transfer is settling; it can't be refunded now");
    }

    const progress =
      status === "Open"
        ? await ctx.actor.view<{ wrapped: boolean }>(
            ctx.caip2Id,
            row.payinAddress,
            "get_progress",
            {},
            ctx.rpcUrls,
          )
        : null;

    const balance = await this.nearBalance(
      ctx,
      kiteNear.payInToken(ctx.struct),
    );

    if (balance === 0n && !progress?.wrapped) {
      return {
        refunded: false,
        reason: `There is nothing to refund: the pay-in address holds no ${row.quote.sourceToken.symbol}`,
      };
    }

    await this.registerOnNearToken(ctx, kiteNear.payInToken(ctx.struct), [
      ctx.struct.refund_account,
    ]);

    if (status === null || status === "Uninitialized") {
      await this.deployNearDeposit(ctx);
    }

    const result = await this.sendNearFactoryCall(ctx, "refund");
    if (result.status !== "success") {
      throw new AppError(`Refund failed: ${result.failure}`);
    }

    await this.closeNearDeposit(ctx);
    return { refunded: true };
  };

  private recoverNearToken = async (
    transferId: string,
    tokenAddress: string,
    destinationAddress: string,
  ) => {
    const ctx = await this.getNearTransfer(transferId);
    const balance = await this.nearBalance(ctx, tokenAddress);

    if (balance === 0n) {
      return { status: "empty" as const };
    }

    const revert = (errorName: string) => {
      return {
        status: "failed",
        failure: {
          ok: false,
          kind: "revert",
          errorName,
          message: errorName,
        },
      } as const;
    };

    const status = await this.nearStatus(ctx);
    if (status === "Executing") {
      return revert("InvoiceNotOpen");
    }

    const ownTokens = [
      kiteNear.payInToken(ctx.struct),
      kiteNear.settlementToken(ctx.struct),
    ];

    if (status === "Open" && ownTokens.includes(tokenAddress)) {
      return revert("RecoveryNotAllowed");
    }

    const destination =
      !destinationAddress || common.isZeroAddress(destinationAddress)
        ? null
        : destinationAddress;

    await this.registerOnNearToken(ctx, tokenAddress, [
      destination ?? ctx.struct.refund_account,
    ]);

    if (status === null || status === "Uninitialized") {
      await this.deployNearDeposit(ctx);
    }

    const result = await this.sendNearFactoryCall(ctx, "recover", {
      token: tokenAddress === NearNativeToken ? null : tokenAddress,
      destination,
    });

    if (result.status !== "success") {
      return {
        status: "failed",
        failure: {
          ok: false,
          kind: "revert",
          errorName: "Unknown",
          message: result.failure ?? "Recovery failed",
        },
      } as const;
    }

    return { status: "sent" as const };
  };

  private prepareStellarTransfer = async (
    input: PrepareTransferInput,
  ): Promise<PreparedTransfer> => {
    const { quote: quote_, config } = input;
    const caip2Id = quote_.chain.caip2Id;
    const chain = getStellarChain(caip2Id);
    const actor = getStellarActor();
    const rpcUrls = config.rpcUrls ?? [];
    const factory = config.kiteFactoryAddress;

    const isSameToken = quote_.sourceToken.id === quote_.targetToken.id;
    const router = chain.contracts.Soroswap?.router;
    if (!isSameToken && (!router || !quote_.swapPool)) {
      throw new AppError("This chain has no swap route for this token");
    }

    const implementation = await actor.view<Buffer>(
      caip2Id,
      factory,
      "implementation",
      [],
      rpcUrls,
    );

    const struct = kiteStellar.buildTransferInput({
      transferId: input.transferId,
      payInToken: quote_.sourceToken.address,
      amountIn: quote_.sourceAmount,
      settlementToken: quote_.targetToken.address,
      settlementRecipient: input.settlementRecipient,
      minAmountOut: input.minAmountOut,
      fees: quote_.fees.map((fee) => ({
        id: fee.id,
        recipient: fee.feeAddress,
        amount: fee.amount,
      })),
      refundAddress: input.refundAddress,
      expiresAt: quote_.expiresAt,
      swap:
        isSameToken || !router || !quote_.swapPool
          ? null
          : { router, path: quote_.swapPool.split(",") },
      implementation: Buffer.from(implementation).toString("hex"),
      cctp: input.cctp,
    });

    const muxed = [
      struct.settlement_recipient,
      struct.refund_address,
      ...struct.fees.map((fee) => fee.recipient),
    ].some(isStellarMuxed);

    const sac = muxed
      ? {
          payIn: await actor.isSac(caip2Id, struct.pay_in, rpcUrls),
          settlement: await actor.isSac(
            caip2Id,
            struct.settlement_token,
            rpcUrls,
          ),
        }
      : undefined;

    const error = kiteStellar.validateTransferInput(struct, sac);
    if (error) throw new AppError(error);

    const payinAddress = kiteStellar.predictAddress(
      factory,
      struct,
      chain.networkPassphrase,
    );

    const derived = await actor.view<string>(
      caip2Id,
      factory,
      "predict_address",
      [kiteStellar.toScVal(struct)],
      rpcUrls,
    );

    if (derived !== payinAddress) {
      throw new AppError(
        `The Kite factory derives ${derived} for this transfer, not ${payinAddress}`,
      );
    }

    return {
      kiteTransferInput: struct,
      payinAddress,
      trackedBy: [],
      refundAddress: input.refundAddress,
      settlementRecipient: input.settlementRecipient,
    };
  };

  private isStellarTransfer = async (transferId: string) => {
    const row = await this.loadTransfer(transferId);
    return (
      !!row && getChain(row.quote.chain.caip2Id).type === ChainType.Stellar
    );
  };

  private getStellarTransfer = async (transferId: string) => {
    const row = await this.loadTransfer(transferId);
    if (!row) throw new NotFoundError("transfer", transferId);

    const config = row.quote.chain.config;
    if (!config) throw new AppError("Selected chain is not configured");

    const caip2Id = row.quote.chain.caip2Id;
    const struct = row.kiteTransferInput as unknown as StellarKiteTransfer;
    const predicted = kiteStellar.predictAddress(
      config.kiteFactoryAddress,
      struct,
      getStellarChain(caip2Id).networkPassphrase,
    );

    if (predicted !== row.payinAddress) {
      throw new TransferStructMismatchError(
        row.id,
        row.payinAddress,
        predicted,
      );
    }

    const fees = await db.query.quoteFee.findMany({
      where: eq(quoteFee.quoteId, row.quoteId),
      columns: { id: true },
    });

    return {
      row,
      caip2Id,
      factory: config.kiteFactoryAddress,
      rpcUrls: config.rpcUrls ?? [],
      struct,
      feeIds: kiteStellar.sortFees(fees).map((fee) => fee.id),
      actor: getStellarActor(),
    };
  };

  private stellarStatus = async (
    ctx: Awaited<ReturnType<TransferService["getStellarTransfer"]>>,
  ): Promise<StellarKiteStatus | null> => {
    try {
      return kiteStellar.status(
        await ctx.actor.simulate(
          ctx.caip2Id,
          ctx.row.payinAddress,
          "get_status",
          [],
          ctx.rpcUrls,
        ),
      );
    } catch (e) {
      // not deployed yet
      if (e instanceof StellarSimulationError) {
        return null;
      }

      throw e;
    }
  };

  private stellarErrorName = (
    ctx: Awaited<ReturnType<TransferService["getStellarTransfer"]>>,
    error: unknown,
  ) => {
    if (!(error instanceof StellarSimulationError) || error.code === null) {
      return null;
    }

    if ([ctx.factory, ctx.row.payinAddress].includes(error.contract ?? "")) {
      return StellarKiteErrors[error.code] ?? null;
    }

    const token = [ctx.row.quote.sourceToken, ctx.row.quote.targetToken].find(
      (item) => item.address === error.contract,
    );

    return token
      ? `${StellarSacErrors[error.code] ?? `Error #${error.code}`} on ${token.symbol}`
      : null;
  };

  private sendStellarFactoryCall = async (
    ctx: Awaited<ReturnType<TransferService["getStellarTransfer"]>>,
    method: "settle" | "refund" | "recover",
    args: xdr.ScVal[],
  ) => {
    const result = await ctx.actor.invoke(
      ctx.caip2Id,
      ctx.factory,
      method,
      args,
      ctx.rpcUrls,
    );

    if (result.status === "success") {
      await this.handleOnchainNotifierCallback(
        kiteStellar
          .parseEvents(
            ctx.caip2Id,
            result.transactionHash,
            result.events,
            ctx.feeIds,
          )
          .filter((item) => item.payinAddress === ctx.row.payinAddress),
      );
    }

    return result;
  };

  private stellarOperator = () => {
    return StellarAddress.fromString(getStellarActor().getAddress()).toScVal();
  };

  private settleStellarTransfer = async (transferId: string) => {
    const ctx = await this.getStellarTransfer(transferId);
    let row = ctx.row;

    if (!SettleableTransferStatuses.includes(row.status)) {
      return;
    }

    const status = await this.stellarStatus(ctx);
    if (status === "Settled" || status === "Refunded") {
      return this.reconcileClosedTransfer(ctx, status);
    }

    const expired =
      BigInt(Math.floor(Date.now() / 1000)) > BigInt(ctx.struct.expires_at);
    const balance = await ctx.actor.getBalance(
      ctx.caip2Id,
      ctx.struct.pay_in,
      row.payinAddress,
    );

    if (balance < BigInt(ctx.struct.amount_in)) {
      if (expired) {
        return this.abandonSettlement(
          row,
          "Transfer expired before it was paid in full",
          balance,
        );
      }

      if (row.status === TransferStatus.AwaitingDeposit) {
        return;
      }

      throw new AppError("Transfer is awaiting full deposit");
    }

    if (expired) {
      return this.abandonSettlement(
        row,
        "Transfer expired before it was settled",
        balance,
      );
    }

    if (row.status !== TransferStatus.Processing) {
      const moved = await this.transitionTransferStatus(
        row.id,
        row.status,
        TransferStatus.Processing,
        "Transfer settlement submitted",
      );

      if (!moved) {
        return;
      }

      row = {
        ...row,
        status: TransferStatus.Processing,
      };
    }

    let result;
    try {
      result = await this.sendStellarFactoryCall(ctx, "settle", [
        this.stellarOperator(),
        kiteStellar.toScVal(ctx.struct),
      ]);
    } catch (e) {
      if (!(e instanceof StellarSimulationError)) throw e;

      const name = this.stellarErrorName(ctx, e);
      if (name === "NotOpen") {
        return this.reconcileClosedTransfer(
          { row },
          await this.stellarStatus(ctx),
        );
      }

      if (name === "InsufficientPayment") {
        throw new AppError("Deposit not visible to the contract yet");
      }

      return this.abandonSettlement(row, name ?? e.message, balance);
    }

    if (result.status !== "success") {
      throw new AppError(`Settlement failed: ${result.failure}`);
    }
  };

  private refundStellarTransfer = async (
    transferId: string,
  ): Promise<{ refunded: true } | { refunded: false; reason: string }> => {
    const ctx = await this.getStellarTransfer(transferId);
    const row = ctx.row;

    const closed = this.closedReason(row);
    if (closed) {
      return {
        refunded: false,
        reason: closed,
      };
    }

    const status = await this.stellarStatus(ctx);
    if (status === "Settled" || status === "Refunded") {
      await this.reconcileClosedTransfer(ctx, status);
      return {
        refunded: false,
        reason: "The transfer has already closed on-chain",
      };
    }

    const balance = await ctx.actor.getBalance(
      ctx.caip2Id,
      ctx.struct.pay_in,
      row.payinAddress,
    );

    if (balance === 0n) {
      return {
        refunded: false,
        reason: `There is nothing to refund: the pay-in address holds no ${row.quote.sourceToken.symbol}`,
      };
    }

    const result = await this.sendStellarFactoryCall(ctx, "refund", [
      kiteStellar.toScVal(ctx.struct),
      this.stellarOperator(),
    ]).catch((e: unknown) => {
      throw new AppError(
        `Refund failed: ${this.stellarErrorName(ctx, e) ?? (e as Error).message}`,
      );
    });

    if (result.status !== "success") {
      throw new AppError(`Refund failed: ${result.failure}`);
    }

    return { refunded: true };
  };

  private recoverStellarToken = async (
    transferId: string,
    tokenAddress: string,
    destinationAddress: string,
  ) => {
    const ctx = await this.getStellarTransfer(transferId);
    const balance = await ctx.actor.getBalance(
      ctx.caip2Id,
      tokenAddress,
      ctx.row.payinAddress,
    );

    if (balance === 0n) {
      return { status: "empty" as const };
    }

    const failed = (errorName: string, message = errorName) => {
      return {
        status: "failed",
        failure: {
          ok: false,
          kind: "revert",
          errorName,
          message,
        },
      } as const;
    };

    const destination =
      !destinationAddress || common.isZeroAddress(destinationAddress)
        ? null
        : destinationAddress;

    try {
      const result = await this.sendStellarFactoryCall(ctx, "recover", [
        this.stellarOperator(),
        kiteStellar.toScVal(ctx.struct),
        StellarAddress.fromString(tokenAddress).toScVal(),
        destination
          ? StellarAddress.fromString(destination).toScVal()
          : nativeToScVal(null),
      ]);

      if (result.status !== "success") {
        return failed("Unknown", result.failure ?? "Recovery failed");
      }
    } catch (e) {
      if (!(e instanceof StellarSimulationError)) {
        throw e;
      }

      return failed(this.stellarErrorName(ctx, e) ?? "Unknown", e.message);
    }

    return { status: "sent" as const };
  };

  private prepareGnoTransfer = async (
    input: PrepareTransferInput,
  ): Promise<PreparedTransfer> => {
    const { quote: quote_, config } = input;
    const caip2Id = quote_.chain.caip2Id;

    getGnoChain(caip2Id);

    const realm = config.kiteFactoryAddress;
    const isSameToken = quote_.sourceToken.id === quote_.targetToken.id;
    if (!isSameToken && !quote_.swapPool) {
      throw new AppError("This chain has no swap route for this token");
    }

    const struct = kiteGno.buildTransferInput({
      transferId: input.transferId,
      token: quote_.sourceToken.address,
      amount: quote_.sourceAmount,
      settle: quote_.targetToken.address,
      minAmountOut: input.minAmountOut,
      route: quote_.swapPool,
      recipient: input.settlementRecipient,
      fees: quote_.fees.map((fee) => ({
        id: fee.id,
        recipient: fee.feeAddress,
        amount: fee.amount,
      })),
      refundAddress: input.refundAddress,
      expiresAt: quote_.expiresAt,
    });

    const payinAddress = kiteGno.predictAddress(realm, struct);
    const derived = await getGnoActor().evaluate(
      caip2Id,
      realm,
      `DepositAddress(${JSON.stringify(kiteGno.encode(struct))})`,
      config.rpcUrls ?? [],
    );

    if (derived !== payinAddress) {
      throw new AppError(
        `The Kite realm derives ${derived} for this transfer, not ${payinAddress}`,
      );
    }

    return {
      kiteTransferInput: struct,
      payinAddress,
      trackedBy: [],
      refundAddress: input.refundAddress,
      settlementRecipient: input.settlementRecipient,
    };
  };

  private isGnoTransfer = async (transferId: string) => {
    const row = await this.loadTransfer(transferId);
    return !!row && getChain(row.quote.chain.caip2Id).type === ChainType.Gno;
  };

  private getGnoTransfer = async (transferId: string) => {
    const row = await this.loadTransfer(transferId);
    if (!row) throw new NotFoundError("transfer", transferId);

    const config = row.quote.chain.config;
    if (!config) throw new AppError("Selected chain is not configured");

    const struct = row.kiteTransferInput as unknown as GnoKiteTransfer;
    const realm = config.kiteFactoryAddress;
    const predicted = kiteGno.predictAddress(realm, struct);
    if (predicted !== row.payinAddress) {
      throw new TransferStructMismatchError(
        row.id,
        row.payinAddress,
        predicted,
      );
    }

    const fees = await db.query.quoteFee.findMany({
      where: eq(quoteFee.quoteId, row.quoteId),
      columns: { id: true },
    });

    return {
      row,
      caip2Id: row.quote.chain.caip2Id,
      realm,
      rpcUrls: config.rpcUrls ?? [],
      struct,
      feeIds: kiteGno.sortFees(fees).map((fee) => fee.id),
      actor: getGnoActor(),
    };
  };

  private gnoStatus = (
    ctx: Awaited<ReturnType<TransferService["getGnoTransfer"]>>,
  ) => {
    return ctx.actor.evaluate(
      ctx.caip2Id,
      ctx.realm,
      `StatusOf(${JSON.stringify(kiteGno.hash(ctx.struct))})`,
      ctx.rpcUrls,
    );
  };

  private sendGnoCall = async (
    ctx: Awaited<ReturnType<TransferService["getGnoTransfer"]>>,
    method: "Settle" | "Refund" | "Recover",
    args: string[] = [],
  ) => {
    const result = await ctx.actor.call(
      ctx.caip2Id,
      ctx.realm,
      method,
      [kiteGno.encode(ctx.struct), ...args],
      ctx.rpcUrls,
    );

    await this.handleOnchainNotifierCallback(
      kiteGno
        .parseEvents({
          caip2Id: ctx.caip2Id,
          realm: ctx.realm,
          transactionHash: result.transactionHash,
          token: ctx.struct.token,
          feeIds: ctx.feeIds,
          events: result.events,
        })
        .filter((item) => item.payinAddress === ctx.row.payinAddress),
    );

    return result;
  };

  private settleGnoTransfer = async (transferId: string) => {
    const ctx = await this.getGnoTransfer(transferId);
    let row = ctx.row;

    if (!SettleableTransferStatuses.includes(row.status)) {
      return;
    }

    const status = await this.gnoStatus(ctx);
    if (status === "Settled" || status === "Refunded") {
      return this.reconcileClosedTransfer(ctx, status);
    }

    const expired =
      BigInt(Math.floor(Date.now() / 1000)) > BigInt(ctx.struct.expires_at);
    const balance = await ctx.actor.getBalance(
      ctx.caip2Id,
      ctx.struct.token,
      row.payinAddress,
      ctx.rpcUrls,
    );

    if (balance < BigInt(ctx.struct.amount)) {
      if (expired) {
        return this.abandonSettlement(
          row,
          "Transfer expired before it was paid in full",
          balance,
        );
      }

      if (row.status === TransferStatus.AwaitingDeposit) {
        return;
      }

      throw new AppError("Transfer is awaiting full deposit");
    }

    if (expired) {
      return this.abandonSettlement(
        row,
        "Transfer expired before it was settled",
        balance,
      );
    }

    if (row.status !== TransferStatus.Processing) {
      const moved = await this.transitionTransferStatus(
        row.id,
        row.status,
        TransferStatus.Processing,
        "Transfer settlement submitted",
      );

      if (!moved) {
        return;
      }

      row = {
        ...row,
        status: TransferStatus.Processing,
      };
    }

    try {
      await this.sendGnoCall(ctx, "Settle");
    } catch (e) {
      if (!(e instanceof GnoCallError)) throw e;

      const name = kiteGno.errorName(e.message);
      if (name === "NotOpen") {
        return this.reconcileClosedTransfer({ row }, await this.gnoStatus(ctx));
      }

      if (!name || name === "InsufficientPayment") {
        throw new AppError(`Settlement failed: ${e.message}`);
      }

      return this.abandonSettlement(row, name, balance);
    }
  };

  private refundGnoTransfer = async (
    transferId: string,
  ): Promise<{ refunded: true } | { refunded: false; reason: string }> => {
    const ctx = await this.getGnoTransfer(transferId);
    const row = ctx.row;

    const closed = this.closedReason(row);
    if (closed) return { refunded: false, reason: closed };

    const status = await this.gnoStatus(ctx);
    if (status === "Settled" || status === "Refunded") {
      await this.reconcileClosedTransfer(ctx, status);
      return {
        refunded: false,
        reason: "The transfer has already closed on-chain",
      };
    }

    const balance = await ctx.actor.getBalance(
      ctx.caip2Id,
      ctx.struct.token,
      row.payinAddress,
      ctx.rpcUrls,
    );

    if (balance === 0n) {
      return {
        refunded: false,
        reason: `There is nothing to refund: the pay-in address holds no ${row.quote.sourceToken.symbol}`,
      };
    }

    await this.sendGnoCall(ctx, "Refund").catch((e: unknown) => {
      const message = (e as Error).message;
      throw new AppError(
        `Refund failed: ${kiteGno.errorName(message) ?? message}`,
      );
    });

    return { refunded: true };
  };

  private recoverGnoToken = async (
    transferId: string,
    tokenAddress: string,
    destinationAddress: string,
  ) => {
    const ctx = await this.getGnoTransfer(transferId);
    const balance = await ctx.actor.getBalance(
      ctx.caip2Id,
      tokenAddress,
      ctx.row.payinAddress,
      ctx.rpcUrls,
    );

    if (balance === 0n) {
      return { status: "empty" as const };
    }

    const destination =
      !destinationAddress || common.isZeroAddress(destinationAddress)
        ? ""
        : destinationAddress;

    try {
      await this.sendGnoCall(ctx, "Recover", [tokenAddress, destination]);
    } catch (e) {
      if (!(e instanceof GnoCallError)) throw e;
      return {
        status: "failed",
        failure: {
          ok: false,
          kind: "revert",
          errorName: kiteGno.errorName(e.message) ?? "Unknown",
          message: e.message,
        },
      } as const;
    }

    return { status: "sent" as const };
  };

  createTransfer = async (
    appId: string,
    quoteId: string,
    refundAddress: string,
    extra: {
      track?: boolean;
      x402Offer?: boolean;
      channel?: QuoteChannel;
    } = {},
  ) => {
    const {
      track = true,
      x402Offer = false,
      channel = QuoteChannel.Checkout,
    } = extra;

    const result = await db
      .select({ count: count() })
      .from(transfer)
      .where(eq(transfer.quoteId, quoteId));

    const hasQuoteBeenUsed = result[0].count > 0;
    if (hasQuoteBeenUsed) {
      throw new AppError("Quote has been consumed, create a new one");
    }

    const quote_ = await db.query.quote.findFirst({
      where: and(eq(quote.id, quoteId), eq(quote.appId, appId)),
      with: {
        sourceToken: true,
        targetToken: true,
        paymentLink: true,
        fees: {
          orderBy: [asc(quoteFee.id)],
        },
        chain: {
          with: {
            config: true,
          },
        },
      },
    });

    if (!quote_) throw new NotFoundError("quote", quoteId);
    if (channel === QuoteChannel.x402 && quote_.channel !== QuoteChannel.x402) {
      throw new PreconditionError(
        'This quote isn\'t for x402: create it with channel "x402"',
      );
    }

    if (channel !== QuoteChannel.x402 && quote_.channel === QuoteChannel.x402) {
      throw new PreconditionError(
        "This quote is for x402: pay it through /x402/pay",
      );
    }

    if (quote_.paymentLink) {
      await new PaymentLinkService().assertPayable(quote_.paymentLink);
    }

    if (quote_.expiresAt.getTime() <= Date.now()) {
      throw new QuoteExpiredError(quote_.id);
    }

    const config = quote_.chain.config;
    if (!config) {
      throw new AppError("Selected chain is not configured");
    }

    const caip2Id = quote_.chain.caip2Id;
    const chain = getChain(caip2Id);
    if (!common.isValidAddress(chain.type, refundAddress)) {
      throw new AppError("The refund address is not a valid address");
    }

    if (
      !common.isSameAddress(
        refundAddress,
        getOnchainActor(chain.type).getAddress(),
      )
    ) {
      const reason = await whyCantReceive({
        caip2Id,
        address: common.normalizeAddressFor(chain.type, refundAddress),
        token: quote_.sourceToken,
        rpcUrls: config.rpcUrls ?? [],
      });

      if (reason) {
        throw new AppError(`Can't refund to this address: ${reason}`);
      }
    }

    const settlementAddress = await new AppService().getChainAddress(
      appId,
      quote_.chain.id,
    );

    if (!settlementAddress) {
      throw new AppError(`App doesn't accept payments on ${chain.name}`);
    }

    const plan = await this.planSettlement(appId, settlementAddress, quote_);
    const minAmountOut =
      (quote_.targetAmount * (10000n - BigInt(config.slippageBps))) / 10000n;

    const prepare = {
      [ChainType.Evm]: this.prepareEvmTransfer,
      [ChainType.Near]: this.prepareNearTransfer,
      [ChainType.Stellar]: this.prepareStellarTransfer,
      [ChainType.Gno]: this.prepareGnoTransfer,
    }[chain.type];

    const transferId = common.uuidv4();
    const prepared = await prepare({
      transferId,
      quote: quote_,
      config,
      settlementRecipient: common.normalizeAddressFor(
        chain.type,
        plan.recipient,
      ),
      refundAddress: common.normalizeAddressFor(chain.type, refundAddress),
      minAmountOut,
      track,
      cctp: plan.leg,
    });

    const { payinAddress, trackedBy, settlementRecipient } = prepared;

    const paymentInstructions = {
      caip2Id,
      address: payinAddress,
      tokenAddress: quote_.sourceToken.address,
      amount: quote_.sourceAmount.toString(),
      expiresAt: quote_.expiresAt,
    };

    const saved = await db.transaction(async (transaction) => {
      const [inserted] = await transaction
        .insert(transfer)
        .values({
          id: transferId,
          appId,
          quoteId,
          settlementRecipient,
          settlement: plan.settlement,
          settlementReason: plan.reason,
          minAmountOut,
          refundAddress: prepared.refundAddress,
          payinAddress,
          trackedBy,
          kiteTransferInput:
            prepared.kiteTransferInput as typeof transfer.$inferInsert.kiteTransferInput,
          status: TransferStatus.AwaitingDeposit,
          x402Offer,
        })
        .returning();

      const created = omit(inserted, ["trackedBy", "x402ResourceId"]);
      const [createdEvent] = x402Offer
        ? []
        : await transaction
            .insert(event)
            .values({
              appId,
              category: WebhookCategory.Transfer,
              previousCategoryStatus: TransferStatus.Created,
              currentCategoryStatus: TransferStatus.AwaitingDeposit,
              data: common.serializeData({
                ...created,
                quote: {
                  ...quote_,
                  chain: {
                    id: quote_.chain.id,
                    caip2Id: quote_.chain.caip2Id,
                    isActive: quote_.chain.isActive,
                    createdAt: quote_.chain.createdAt,
                    updatedAt: quote_.chain.updatedAt,
                    deletedAt: quote_.chain.deletedAt,
                  },
                },
                paymentInstructions,
              }),
            })
            .returning({ id: event.id });

      await transaction.insert(transferTimeline).values({
        transferId: created.id,
        eventId: createdEvent?.id ?? null,
        description: "Transfer created; awaiting deposit",
      });

      if (plan.note) {
        await transaction
          .insert(transferTimeline)
          .values({ transferId: created.id, ...plan.note });
      }

      if (plan.leg && plan.payout) {
        await transaction.insert(payout).values({
          transferId: created.id,
          destinationChainId: plan.payout.chainId,
          recipient: plan.payout.address,
          mintRecipient: plan.leg.mintRecipient,
          maxFee: plan.leg.maxFee,
          status: PayoutStatus.Pending,
        });
      }

      if (createdEvent) {
        await Scheduler.enqueueEvent(
          appId,
          createdEvent.id,
          dbWithTransaction(transaction),
        );
      }

      return created;
    });

    return {
      ...saved,
      paymentInstructions,
    };
  };

  private planSettlement = async (
    appId: string,
    appAddress: string,
    quote_: {
      chain: {
        id: string;
        caip2Id: Caip2Id;
      };
      targetToken: {
        address: string;
      };
    },
  ) => {
    const row = await db.query.app.findFirst({
      where: eq(app.id, appId),
      columns: {
        payoutChainId: true,
        payoutAddress: true,
      },
      with: {
        payoutChain: {
          columns: {
            caip2Id: true,
          },
        },
      },
    });

    const source = quote_.chain.caip2Id;
    const local = (
      reason: SettlementReason,
      note?: { description: string; refs: TimelineRef[] },
    ) => {
      return {
        recipient: appAddress,
        settlement: Settlement.Local,
        reason,
        leg: null,
        payout: null,
        note,
      };
    };

    if (!row?.payoutChainId || !row.payoutAddress || !row.payoutChain) {
      return local(SettlementReason.NoPayoutSet);
    }

    if (row.payoutChainId === quote_.chain.id) {
      return {
        recipient: row.payoutAddress,
        settlement: Settlement.Payout,
        reason: null,
        leg: null,
        payout: null,
        note: undefined,
      };
    }

    const name = getChain(source).name;
    const reason = noPayoutReason(source, quote_.targetToken.address);
    if (reason) {
      return local(reason, {
        description: `Kite can't pay out from ${name}, so it settles locally`,
        refs: [
          {
            kind: "address",
            caip2Id: source,
            value: appAddress,
            label: "Settles to",
          },
        ],
      });
    }

    const destination = {
      caip2Id: row.payoutChain.caip2Id,
      address: row.payoutAddress,
    };

    return {
      recipient: appAddress,
      settlement: Settlement.Payout,
      reason: null,
      leg: buildCCTPLeg({ source, payout: destination }),
      payout: {
        chainId: row.payoutChainId,
        address: row.payoutAddress,
      },
      note: {
        description: `Pays out on ${getChain(destination.caip2Id).name} through CCTP`,
        refs: [
          {
            kind: "address" as const,
            caip2Id: destination.caip2Id,
            value: row.payoutAddress,
            label: "Recipient",
          },
        ],
      },
    };
  };

  settleTransfer = async (transferId: string) => {
    if (await this.isNearTransfer(transferId)) {
      return this.settleNearTransfer(transferId);
    }

    if (await this.isStellarTransfer(transferId)) {
      return this.settleStellarTransfer(transferId);
    }

    if (await this.isGnoTransfer(transferId)) {
      return this.settleGnoTransfer(transferId);
    }

    const ctx = await this.getOnchainTransfer(transferId);
    let row = ctx.row;

    if (!SettleableTransferStatuses.includes(row.status)) {
      return;
    }

    const status = await kite.readStatus(ctx.client, row.payinAddress);
    if (status === "Settled" || status === "Refunded") {
      // the settlement landed but its receipt wasn't handled; replay it for its payout and fees
      if (status === "Settled" && row.settlementCallId) {
        const call = await ctx.onchainActor.getTransactionStatus(
          ctx.caip2Id,
          row.settlementCallId,
          await this.sdkOptions(),
        );

        if (call.status === "success") {
          await this.triggerCallbackFromReceipt(
            ctx.caip2Id,
            row.payinAddress,
            await ctx.onchainActor.waitForReceipt(
              ctx.caip2Id,
              call.transactionHash,
            ),
          );
        }
      }

      return this.reconcileClosedTransfer({ row }, status);
    }

    const balance = await ctx.onchainActor.getBalance(
      ctx.caip2Id,
      ctx.struct.payInTokenAddress,
      row.payinAddress,
    );

    const expired =
      BigInt(Math.floor(Date.now() / 1000)) > ctx.struct.expiresAt;

    if (balance < ctx.struct.amountIn) {
      if (expired) {
        return this.abandonSettlement(
          row,
          "Transfer expired before it was paid in full",
          balance,
        );
      }

      if (row.status === TransferStatus.AwaitingDeposit) {
        return;
      }

      throw new AppError("Transfer is awaiting full deposit");
    }

    if (expired) {
      return this.abandonSettlement(
        row,
        "Transfer expired before it was settled",
        balance,
      );
    }

    if (row.status !== TransferStatus.Processing) {
      const moved = await this.transitionTransferStatus(
        row.id,
        row.status,
        TransferStatus.Processing,
        "Transfer settlement submitted",
      );

      if (!moved) {
        return;
      }

      row = {
        ...row,
        status: TransferStatus.Processing,
      };
    }

    const data = kite.factory.settle(ctx.struct);
    const simulation = await kite.simulateFactoryCall(
      ctx.client,
      ctx.factoryAddress,
      ctx.onchainActor.getAddress(),
      data,
    );

    if (!simulation.ok) {
      if (simulation.kind === "transient")
        throw new AppError(simulation.message);

      if (simulation.errorName === "InvoiceNotOpen")
        return this.reconcileClosedTransfer(
          { row },
          await kite.readStatus(ctx.client, row.payinAddress),
        );

      if (simulation.errorName === "InsufficientPayment")
        throw new AppError("Deposit not visible to the contract yet");

      return this.abandonSettlement(
        row,
        simulation.errorName ?? simulation.message,
        balance,
      );
    }

    const receipt = await this.sendFactoryCall(ctx, data, true, (callId) =>
      db
        .update(transfer)
        .set({ settlementCallId: callId })
        .where(eq(transfer.id, row.id))
        .then(() => undefined),
    );

    await this.triggerCallbackFromReceipt(
      ctx.caip2Id,
      row.payinAddress,
      receipt,
    );
  };

  private closedReason = (row: {
    status: TransferStatus;
    x402SettledAt: Date | null;
  }) => {
    if (row.status === TransferStatus.Settled) {
      return "The transfer has settled";
    }

    if (row.status === TransferStatus.Refunded) {
      return "The transfer has already been refunded";
    }

    if (row.status === TransferStatus.Failed && row.x402SettledAt) {
      return "The x402 payment was accepted, so its funds are held for manual resolution";
    }

    return null;
  };

  refundTransfer = async (
    transferId: string,
    useGasSponsor = true,
  ): Promise<{ refunded: true } | { refunded: false; reason: string }> => {
    if (await this.isNearTransfer(transferId)) {
      return this.refundNearTransfer(transferId);
    }

    if (await this.isStellarTransfer(transferId)) {
      return this.refundStellarTransfer(transferId);
    }

    if (await this.isGnoTransfer(transferId)) {
      return this.refundGnoTransfer(transferId);
    }

    const ctx = await this.getOnchainTransfer(transferId);
    const row = ctx.row;

    const closed = this.closedReason(row);
    if (closed) {
      return {
        refunded: false,
        reason: closed,
      };
    }

    const balance = await ctx.onchainActor.getBalance(
      ctx.caip2Id,
      ctx.struct.payInTokenAddress,
      row.payinAddress,
    );

    if (balance === 0n) {
      return {
        refunded: false,
        reason: `There is nothing to refund: the pay-in address holds no ${row.quote.sourceToken.symbol}`,
      };
    }

    const data = kite.factory.refund(ctx.struct);
    const simulation = await kite.simulateFactoryCall(
      ctx.client,
      ctx.factoryAddress,
      ctx.onchainActor.getAddress(),
      data,
    );

    if (!simulation.ok) {
      if (simulation.kind === "transient") {
        throw new AppError(simulation.message);
      }

      if (simulation.errorName === "InvoiceNotOpen") {
        await this.reconcileClosedTransfer(
          ctx,
          await kite.readStatus(ctx.client, ctx.row.payinAddress),
        );

        return {
          refunded: false,
          reason: "The transfer has already closed on-chain",
        };
      }

      throw new AppError(simulation.errorName ?? simulation.message);
    }

    const receipt = await this.sendFactoryCall(ctx, data, useGasSponsor);

    await this.triggerCallbackFromReceipt(
      ctx.caip2Id,
      ctx.row.payinAddress,
      receipt,
    );

    return { refunded: true };
  };

  recoverTransferToken = async (transferId: string, tokenAddress: string) => {
    const row = await this.loadTransfer(transferId);
    if (!row || (row.status === TransferStatus.Failed && row.x402SettledAt)) {
      return;
    }

    const result = await this.recoverToken(
      transferId,
      tokenAddress,
      zeroAddress,
    );

    if (result.status !== "failed") {
      return;
    }

    const { failure } = result;
    if (failure.kind === "transient") {
      throw new AppError(failure.message);
    }

    if (failure.errorName !== "RecoveryNotAllowed") {
      console.warn(
        `Recovering ${tokenAddress} from transfer ${transferId} needs attention: ${failure.errorName ?? failure.message}`,
      );
    }
  };

  recover = async (
    transferId: string,
    tokenAddress: string,
    destinationAddress: string,
    useGasSponsor = true,
  ) => {
    const row = await this.loadTransfer(transferId);
    if (!row) throw new NotFoundError("transfer", transferId);
    if (row.status === TransferStatus.Failed && row.x402SettledAt) {
      throw new PreconditionError(this.closedReason(row)!);
    }

    const token = [row.quote.sourceToken, row.quote.targetToken].find((item) =>
      common.isSameAddress(item.address, tokenAddress),
    );

    const open =
      row.status !== TransferStatus.Settled &&
      row.status !== TransferStatus.Refunded;

    if (open && token) {
      throw new PreconditionError(
        `${token.symbol} is the transfer's own token; while the transfer is open it leaves by settling or refunding`,
      );
    }

    const result = await this.recoverToken(
      transferId,
      common.normalizeAddress(tokenAddress),
      common.normalizeAddress(destinationAddress),
      useGasSponsor,
    );

    if (result.status === "empty") {
      throw new PreconditionError(
        "There is nothing to recover: the pay-in address holds none of that token",
      );
    }

    if (result.status === "failed") {
      const { failure } = result;
      throw new AppError(
        failure.kind === "revert"
          ? (failure.errorName ?? failure.message)
          : failure.message,
      );
    }
  };

  getRecoveryBalance = async (transferId: string, tokenAddress: string) => {
    const _isNearTransfer = await this.isNearTransfer(transferId);
    if (_isNearTransfer) {
      return this.nearBalance(
        await this.getNearTransfer(transferId),
        common.normalizeAddress(tokenAddress),
      );
    }

    const _isStellarTransfer = await this.isStellarTransfer(transferId);
    if (_isStellarTransfer) {
      const ctx = await this.getStellarTransfer(transferId);
      return ctx.actor.getBalance(
        ctx.caip2Id,
        common.normalizeAddress(tokenAddress),
        ctx.row.payinAddress,
      );
    }

    const _isGnoTransfer = await this.isGnoTransfer(transferId);
    if (_isGnoTransfer) {
      const ctx = await this.getGnoTransfer(transferId);
      return ctx.actor.getBalance(
        ctx.caip2Id,
        tokenAddress,
        ctx.row.payinAddress,
        ctx.rpcUrls,
      );
    }

    const ctx = await this.getOnchainTransfer(transferId);
    return ctx.onchainActor.getBalance(
      ctx.caip2Id,
      common.normalizeAddress(tokenAddress),
      ctx.row.payinAddress,
    );
  };

  sweep = async () => {
    const staleBefore = new Date(Date.now() - common.toMs(2 * OneMinute));
    const rows = await db.query.transfer.findMany({
      where: inArray(transfer.status, [...SettleableTransferStatuses]),
      orderBy: asc(transfer.updatedAt),
      columns: {
        id: true,
        status: true,
        updatedAt: true,
      },
      with: {
        quote: {
          columns: {
            expiresAt: true,
          },
        },
      },
      limit: 500,
    });

    for (const row of rows) {
      const expired = row.quote.expiresAt.getTime() <= Date.now();

      if (
        expired ||
        row.status === TransferStatus.AwaitingDeposit ||
        row.updatedAt < staleBefore
      ) {
        await Scheduler.enqueueSettle(row.id);
      }
    }

    await new OperatorForwardService().requeueStuck();
  };

  handleOnchainNotifierCallback = async (
    result: OnchainNotifierCallbackResult,
  ) => {
    const errors: unknown[] = [];

    const handleOnchainItem = async (
      item: OnchainNotifierCallbackResultItem,
    ) => {
      const chain = await new ChainService().getChainByCaip2Id(item.caip2Id);
      if (!chain) {
        return;
      }

      const transfer_ = await db.query.transfer.findFirst({
        where: eq(
          transfer.payinAddress,
          common.normalizeAddress(item.payinAddress),
        ),
        with: {
          quote: {
            with: {
              sourceToken: true,
            },
          },
        },
      });

      if (!transfer_ || transfer_.quote.chainId !== chain.id) {
        return;
      }

      const sourceId = this.callbackSourceId(item);

      switch (item.type) {
        case "DepositReceived": {
          const token = await new TokenService().findTokenByAddress(
            chain.id,
            item.tokenAddress,
          );

          if (!token) {
            return;
          }

          const address = common.normalizeAddress(item.payinAddress);

          await this.createDeposit(
            {
              address,
              senderAddress: common.normalizeAddress(item.from),
              amount: item.amount,
              blockchainHash: item.blockchainHash,
              logIndex: item.logIndex,
              chainId: chain.id,
              tokenId: token.id,
            },
            transfer_.appId,
            transfer_.id,
            sourceId,
          );

          const isPayInToken = transfer_.quote.sourceToken.id === token.id;

          if (
            isPayInToken &&
            transfer_.x402Payer &&
            common.isSameAddress(item.from, transfer_.x402Payer) &&
            item.amount === transfer_.quote.sourceAmount
          ) {
            await db
              .update(transfer)
              .set({ x402BlockchainHash: item.blockchainHash })
              .where(
                and(
                  eq(transfer.id, transfer_.id),
                  eq(transfer.x402Payer, transfer_.x402Payer),
                  isNull(transfer.x402BlockchainHash),
                ),
              );
          }

          switch (transfer_.status) {
            case TransferStatus.Settled:
            case TransferStatus.Refunded:
              await Scheduler.enqueueRecover(transfer_.id, token.address);
              return;

            case TransferStatus.Cancelled:
              await Scheduler.enqueueRefund(transfer_.id);
              return;

            case TransferStatus.Failed:
              return;
          }

          if (!isPayInToken) {
            await Scheduler.enqueueRecover(transfer_.id, token.address);
            return;
          }

          if (
            ![
              TransferStatus.AwaitingDeposit,
              TransferStatus.x402Settled,
              TransferStatus.DepositReceived,
            ].includes(transfer_.status)
          ) {
            return;
          }

          const received = await db.query.deposit.findMany({
            columns: { amount: true },
            where: and(
              eq(deposit.address, transfer_.payinAddress),
              eq(deposit.tokenId, token.id),
            ),
          });

          const totalReceived = received.reduce(
            (total, row) => total + row.amount,
            0n,
          );

          if (totalReceived < transfer_.quote.sourceAmount) {
            return;
          }

          if (transfer_.status !== TransferStatus.DepositReceived) {
            await this.transitionTransferStatus(
              transfer_.id,
              transfer_.status,
              TransferStatus.DepositReceived,
              "Expected deposit received",
            );
          }

          await Scheduler.enqueueSettle(transfer_.id);

          return;
        }

        case "FeePaid": {
          const quoteFeeId = common.bytes32ToUuid(item.feeId);
          if (quoteFeeId) {
            await new QuoteService().addQuoteFeeReceipt(
              quoteFeeId,
              item.blockchainHash,
            );
          }

          return;
        }

        case "ExcessRefunded":
        case "Recovered": {
          await db.transaction(async (tx) => {
            const [createdEvent] = await tx
              .insert(event)
              .values({
                appId: transfer_.appId,
                category:
                  item.type === "ExcessRefunded"
                    ? WebhookCategory.ExcessRefund
                    : WebhookCategory.Recovery,
                currentCategoryStatus: "Completed",
                sourceId,
                data: common.serializeData({
                  transferId: transfer_.id,
                  caip2Id: item.caip2Id,
                  tokenAddress: item.tokenAddress,
                  amount: item.amount,
                  to: item.to,
                  blockchainHash: item.blockchainHash,
                }),
              })
              .onConflictDoNothing()
              .returning({ id: event.id });

            if (!createdEvent) {
              return;
            }

            await Scheduler.enqueueEvent(
              transfer_.appId,
              createdEvent.id,
              dbWithTransaction(tx),
            );

            await new OperatorForwardService().recordForward(tx, {
              transfer: transfer_,
              item,
              sourceId,
            });
          });

          return;
        }

        case "Refunded": {
          const symbol = transfer_.quote.sourceToken.symbol;
          const amount = formatUnits(
            item.amountRefunded,
            transfer_.quote.sourceToken.decimals,
          );

          const chainType = getChain(item.caip2Id).type;
          const sourceToken = transfer_.quote.sourceToken.address;
          const balance =
            chainType === ChainType.Near
              ? await this.nearPayinBalance(
                  item.caip2Id,
                  sourceToken,
                  transfer_.payinAddress,
                  (transfer_.kiteTransferInput as unknown as NearKiteTransfer)
                    .implementation,
                )
              : await getOnchainActor(chainType).getBalance(
                  item.caip2Id,
                  sourceToken,
                  transfer_.payinAddress,
                );

          const undelivered = item.amountRefunded === 0n && balance > 0n;
          const description = undelivered
            ? "The refund could not be delivered"
            : `Refunded ${amount} ${symbol}`;

          await db.transaction(async (tx) => {
            await this.transitionTransferStatus(
              transfer_.id,
              transfer_.status,
              TransferStatus.Refunded,
              description,
              {
                refundBlockchainHash: item.blockchainHash,
                refs: [
                  {
                    kind: "address",
                    caip2Id: chain.caip2Id,
                    value: item.refundAddress,
                    label: "Refund address",
                  },
                ],
              },
              tx,
            );

            await new OperatorForwardService().recordForward(tx, {
              transfer: transfer_,
              item,
              sourceId,
            });
          });

          await db
            .update(transfer)
            .set({ refundBlockchainHash: item.blockchainHash })
            .where(
              and(
                eq(transfer.id, transfer_.id),
                eq(transfer.status, TransferStatus.Refunded),
                isNull(transfer.refundBlockchainHash),
              ),
            );

          await this.enqueueLeftoverRecovery(transfer_.id);
          return;
        }

        case "CCTPBurned":
          await new PayoutService().burned(
            transfer_.id,
            item.amount,
            item.blockchainHash,
          );

          return;

        case "CCTPFailed":
          await new PayoutService().fellBack(transfer_.id, item.blockchainHash);
          return;

        case "Settled": {
          await this.transitionTransferStatus(
            transfer_.id,
            transfer_.status,
            TransferStatus.Settled,
            "Transfer settled",
            { settlementBlockchainHash: item.blockchainHash },
          );

          await db
            .update(transfer)
            .set({ settlementBlockchainHash: item.blockchainHash })
            .where(
              and(
                eq(transfer.id, transfer_.id),
                eq(transfer.status, TransferStatus.Settled),
                isNull(transfer.settlementBlockchainHash),
              ),
            );

          await this.enqueueLeftoverRecovery(transfer_.id);
          return;
        }
      }
    };

    for (const item of result) {
      await handleOnchainItem(item).catch((e) => errors.push(e));
    }

    if (errors.length === 1) throw errors[0];
    if (errors.length > 1) throw new AggregateError(errors);
  };

  private payoutWith = {
    with: {
      destinationChain: {
        columns: {
          caip2Id: true,
        },
      },
    },
  } as const;

  private withPayout = <
    T extends {
      payout: Parameters<PayoutService["toView"]>[0] | null;
      quote: {
        chain: {
          caip2Id: Caip2Id;
        };
      };
    },
  >(
    row: T,
  ) => {
    return {
      ...row,
      payout:
        row.payout &&
        new PayoutService().toView(row.payout, row.quote.chain.caip2Id),
    };
  };

  getTransfer = async (appId: string, transferId: string) => {
    const row = await db.query.transfer.findFirst({
      where: and(eq(transfer.appId, appId), eq(transfer.id, transferId)),
      columns: {
        trackedBy: false,
        x402ResourceId: false,
      },
      with: {
        timeline: true,
        payout: this.payoutWith,
        quote: {
          with: {
            sourceToken: true,
            targetToken: true,
            chain: true,
            fees: true,
            customer: true,
            paymentLink: true,
          },
        },
      },
    });

    return row && this.withPayout(row);
  };

  getTransferByPayinAddress = async (appId: string, payinAddress: string) => {
    const row = await db.query.transfer.findFirst({
      where: and(
        eq(transfer.appId, appId),
        eq(transfer.payinAddress, common.normalizeAddress(payinAddress)),
      ),
      columns: {
        trackedBy: false,
        x402ResourceId: false,
      },
      with: {
        timeline: true,
        payout: this.payoutWith,
        quote: {
          with: {
            sourceToken: true,
            targetToken: true,
            chain: true,
            fees: true,
            customer: true,
            paymentLink: true,
          },
        },
      },
    });

    return row && this.withPayout(row);
  };

  getTransfers = async (
    input: WithPageInput<{
      appId?: string;
      status?: TransferStatus;
      q?: string;
    }>,
  ) => {
    const pattern = input.q ? searchPattern(input.q) : undefined;
    const where = and(
      not(
        and(
          eq(transfer.x402Offer, true),
          isNull(transfer.x402AuthorizationNonce),
          inArray(transfer.status, [
            TransferStatus.AwaitingDeposit,
            TransferStatus.Cancelled,
          ]),
        )!,
      ),
      input.appId ? eq(transfer.appId, input.appId) : undefined,
      input.status ? eq(transfer.status, input.status) : undefined,
      pattern
        ? or(
            sql`${transfer.id}::text ilike ${pattern}`,
            ilike(transfer.payinAddress, pattern),
            inArray(
              transfer.quoteId,
              db
                .select({ id: quote.id })
                .from(quote)
                .leftJoin(
                  customer,
                  and(
                    eq(customer.id, quote.customerId),
                    eq(customer.appId, quote.appId),
                  ),
                )
                .where(
                  or(
                    ilike(quote.reference, pattern),
                    ilike(customer.name, pattern),
                    ilike(customer.externalId, pattern),
                  ),
                ),
            ),
          )
        : undefined,
    );

    return paginate(
      input,
      async (limit, offset) => {
        const rows = await db.query.transfer.findMany({
          where,
          orderBy: (t) => [
            desc(
              sql`case when ${t.x402Offer} then coalesce(${t.x402SettledAt}, ${t.updatedAt}) else ${t.createdAt} end`,
            ),
            desc(t.id),
          ],
          limit,
          offset,
          columns: {
            trackedBy: false,
            x402ResourceId: false,
          },
          with: {
            app: {
              columns: {
                id: true,
                icon: true,
                name: true,
              },
            },
            timeline: true,
            payout: this.payoutWith,
            quote: {
              with: {
                sourceToken: true,
                targetToken: true,
                chain: true,
                fees: true,
                customer: true,
                paymentLink: true,
              },
            },
          },
        });

        return rows.map(this.withPayout);
      },

      async () => {
        const [row] = await db
          .select({ value: count() })
          .from(transfer)
          .where(where);

        return row.value;
      },
    );
  };
}
