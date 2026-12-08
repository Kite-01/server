import {
  IntentsQuoteTTLSeconds,
  KeyVars,
  OneMinute,
  TransferStatus,
} from "../shared/constants";
import { FinalIntentsStatuses, NearIntents } from "../sdks/NearIntents";
import { AppError, NotFoundError, PreconditionError } from "../shared/errors";
import { app, chain as chainTable, intentsSwap, transfer } from "../db/schema";
import { TransferService } from "./Transfer.service";
import { CheckoutService } from "./Checkout.service";
import { ChainService } from "./Chain.service";
import { Scheduler } from "../shared/scheduler";
import { AppService } from "./App.service";
import { getChain } from "../shared/chains";
import { KvService } from "./Kv.service";
import { common } from "../shared/common";
import { env } from "../shared/env";
import { and, eq, isNotNull, isNull } from "drizzle-orm";
import { db } from "../db";

// time left after 1Click's deadline for the delivery to settle on Kite
const SettleMarginSeconds = 15 * OneMinute;

export class IntentsService {
  private sdk = new NearIntents();

  private options = async (): Promise<SdkOptions> => ({
    variables: await new KvService().getSdkOptionVariables(),
  });

  /** Why NEAR Intents can't deliver to this chain for this app, if it can't */
  whyOff = async (appId: string, chainId: string) => {
    if (env.KITE_IS_TESTNET) return "NEAR Intents is mainnet only";

    const options = await this.options();
    if (!common.getVar(options, KeyVars.NearIntentsApiKey)) {
      return "NEAR Intents isn't set up on this Kite server";
    }

    if (!(await new AppService().getChainIds(appId)).has(chainId)) {
      return "Pick one of the app's chains";
    }

    const chain = await new ChainService().getChainById(chainId);
    if (!chain?.config) return "This chain is not configured yet";

    const assetId = await this.sdk.getAssetId(
      chain.caip2Id,
      chain.config.settlementToken.address,
      options,
    );

    if (!assetId) {
      return `NEAR Intents doesn't deliver ${chain.config.settlementToken.symbol} on ${getChain(chain.caip2Id).name}`;
    }

    return null;
  };

  private requireChain = async (appId: string) => {
    const row = await db.query.app.findFirst({
      where: eq(app.id, appId),
      columns: { nearIntentsChainId: true },
    });

    const chainId = row?.nearIntentsChainId;
    if (!chainId || (await this.whyOff(appId, chainId))) {
      throw new PreconditionError("This link can't be paid from any chain");
    }

    return chainId;
  };

  isOn = async (appId: string) => {
    return this.requireChain(appId).then(
      () => true,
      () => false,
    );
  };

  getTokens = async (appId: string) => {
    const chainId = await this.requireChain(appId);
    const chain = await new ChainService().getChainById(chainId);
    const options = await this.options();
    const destination = await this.sdk.getAssetId(
      chain!.caip2Id,
      chain!.config!.settlementToken.address,
      options,
    );

    const icons = await db
      .select({ caip2Id: chainTable.caip2Id, icon: chainTable.icon })
      .from(chainTable)
      .where(and(isNotNull(chainTable.icon), isNull(chainTable.deletedAt)));
    const tokens = await this.sdk.getTokensWithIcons(
      options,
      Object.fromEntries(icons.map((row) => [row.caip2Id, row.icon!])),
    );
    return tokens.filter((token) => token.assetId !== destination);
  };

  open = async (
    paymentLinkId: string,
    appId: string,
    input: { originAsset: string; refundTo: string },
  ) => {
    const chainId = await this.requireChain(appId);
    const chain = (await new ChainService().getChainById(chainId))!;
    const options = await this.options();
    const destinationAsset = await this.sdk.getAssetId(
      chain.caip2Id,
      chain.config!.settlementToken.address,
      options,
    );

    const tokens = await this.sdk.getTokens(options);
    if (!tokens.some((token) => token.assetId === input.originAsset)) {
      throw new NotFoundError("token", input.originAsset);
    }

    const checkout = new CheckoutService();
    const quote = await checkout.createQuote(paymentLinkId, {
      chainId,
      sourceTokenAddress: chain.config!.settlementToken.address,
      ttlSeconds: IntentsQuoteTTLSeconds,
    });

    // a delivery Kite can't settle goes back to the app, on its own chain
    const appAddress = await new AppService().getChainAddress(appId, chainId);
    const transfer = await checkout.createTransfer(
      paymentLinkId,
      quote.id,
      appAddress!,
    );

    const deadline = new Date(
      new Date(transfer.paymentInstructions.expiresAt).getTime() -
        common.toMs(SettleMarginSeconds),
    );

    const quoted = await this.sdk
      .quote(
        {
          dry: false,
          swapType: "EXACT_OUTPUT",
          slippageTolerance: 100,
          originAsset: input.originAsset,
          depositType: "ORIGIN_CHAIN",
          destinationAsset: destinationAsset!,
          amount: transfer.paymentInstructions.amount,
          refundTo: input.refundTo,
          refundType: "ORIGIN_CHAIN",
          recipient: transfer.payinAddress,
          recipientType: "DESTINATION_CHAIN",
          deadline: deadline.toISOString(),
          referral: "kite",
        },
        options,
      )
      .catch(async (error) => {
        await checkout.cancelTransfer(paymentLinkId, transfer.id);
        throw new AppError(
          error instanceof Error
            ? error.message
            : "NEAR Intents can't quote this",
        );
      });

    const [swap] = await db
      .insert(intentsSwap)
      .values({
        transferId: transfer.id,
        originAsset: input.originAsset,
        refundTo: input.refundTo,
        depositAddress: quoted.quote.depositAddress!,
        amountIn: quoted.quote.amountIn,
        amountInFormatted: quoted.quote.amountInFormatted,
        deadline,
        correlationId: quoted.correlationId,
        signature: quoted.signature,
        status: "PENDING_DEPOSIT",
      })
      .returning();

    await Scheduler.enqueueIntentsStatus(transfer.id);

    return {
      transferId: transfer.id,
      depositAddress: swap.depositAddress,
      amountIn: swap.amountIn,
      amountInFormatted: swap.amountInFormatted,
      deadline: swap.deadline,
    };
  };

  getSwap = (transferId: string) => {
    return db.query.intentsSwap.findFirst({
      where: eq(intentsSwap.transferId, transferId),
    });
  };

  /** Polled until 1Click's swap is final; throws to be retried while it isn't */
  track = async (transferId: string) => {
    const swap = await this.getSwap(transferId);
    if (!swap || FinalIntentsStatuses.includes(swap.status as never)) return;

    const { status, swapDetails } = await this.sdk.getStatus(
      swap.depositAddress,
      await this.options(),
    );

    if (status !== swap.status) {
      await db
        .update(intentsSwap)
        .set({ status })
        .where(eq(intentsSwap.transferId, transferId));
    }

    if (status === "SUCCESS") {
      await Scheduler.enqueueSettle(transferId);
      return;
    }

    if (status === "REFUNDED" || status === "FAILED") {
      const transferService = new TransferService();
      const row = await db.query.transfer.findFirst({
        where: eq(transfer.id, transferId),
        columns: { status: true },
        with: {
          quote: { with: { sourceToken: { columns: { address: true } } } },
        },
      });
      const balance = row
        ? await transferService.getRecoveryBalance(
            transferId,
            row.quote.sourceToken.address,
          )
        : 0n;

      if (row?.status === TransferStatus.AwaitingDeposit && balance === 0n) {
        await transferService.transitionTransferStatus(
          transferId,
          TransferStatus.AwaitingDeposit,
          TransferStatus.Cancelled,
          `NEAR Intents ${status === "REFUNDED" ? "refunded the payer" : "failed"}${swapDetails?.refundReason ? `: ${swapDetails.refundReason}` : ""}`,
        );
      }

      return;
    }

    throw new AppError(`NEAR Intents swap is ${status}`);
  };
}
