import {
  IntentsQuoteTTLSeconds,
  KeyVars,
  OneMinute,
  TransferStatus,
} from "../shared/constants";
import {
  app,
  chain as chainTable,
  intentsSwap,
  transfer,
  transferTimeline,
} from "../db/schema";
import type { TimelineRef } from "../db/schema/transferTimeline";
import { Blockchains } from "../sdks/NearIntentsChains";
import { AppError, NotFoundError, PreconditionError } from "../shared/errors";
import { FinalIntentsStatuses, NearIntents } from "../sdks/NearIntents";
import { and, eq, isNotNull, isNull } from "drizzle-orm";
import { TransferService } from "./Transfer.service";
import { CheckoutService } from "./Checkout.service";
import { ChainService } from "./Chain.service";
import { AppService } from "./App.service";
import { Scheduler } from "../shared/scheduler";
import { KvService } from "./Kv.service";
import { getChain } from "../shared/chains";
import { common } from "../shared/common";
import { env } from "../shared/env";
import { parseUnits } from "viem";
import { db } from "../db";

export class IntentsService {
  private sdk = new NearIntents();

  private options = async (): Promise<SdkOptions> => ({
    variables: await new KvService().getSdkOptionVariables(),
  });

  whyOff = async (appId: string, chainId: string) => {
    if (env.KITE_IS_TESTNET) {
      return "NEAR Intents is mainnet only";
    }

    const options = await this.options();
    if (!common.getVar(options, KeyVars.NearIntentsApiKey)) {
      return "NEAR Intents isn't set up on this Kite server";
    }

    if (!(await new AppService().getChainIds(appId)).has(chainId)) {
      return "Pick one of the app's chains";
    }

    const chain = await new ChainService().getChainById(chainId);
    if (!chain?.config) {
      return "This chain is not configured yet";
    }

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
      columns: {
        nearIntentsChainId: true,
      },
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
    const origin = tokens.find((token) => token.assetId === input.originAsset);
    if (!origin) {
      throw new NotFoundError("token", input.originAsset);
    }

    const appAddress = await new AppService().getChainAddress(appId, chainId);
    const row = await db.query.app.findFirst({
      where: eq(app.id, appId),
      columns: { nearIntentsAppPaysFee: true },
    });

    // the app pays NEAR Intents' fee: the payer sends the link's worth, and the transfer is for what arrives
    const delivered = async (target: bigint, usdAmount: string) => {
      if (!origin.price) {
        throw new AppError(`${origin.symbol} can't be priced right now`);
      }

      const dry = await this.sdk.quote(
        {
          dry: true,
          swapType: "EXACT_INPUT",
          slippageTolerance: 100,
          originAsset: input.originAsset,
          depositType: "ORIGIN_CHAIN",
          destinationAsset: destinationAsset!,
          amount: parseUnits(
            (Number(usdAmount) / origin.price).toFixed(origin.decimals),
            origin.decimals,
          ).toString(),
          refundTo: input.refundTo,
          refundType: "ORIGIN_CHAIN",
          recipient: appAddress!,
          recipientType: "DESTINATION_CHAIN",
          deadline: new Date(
            Date.now() + common.toMs(30 * OneMinute),
          ).toISOString(),
          referral: "kite",
        },
        options,
      );

      return BigInt(dry.quote.minAmountOut ?? dry.quote.amountOut);
    };

    const checkout = new CheckoutService();
    const quote = await checkout.createQuote(paymentLinkId, {
      chainId,
      sourceTokenAddress: chain.config!.settlementToken.address,
      ttlSeconds: IntentsQuoteTTLSeconds,
      delivered: row?.nearIntentsAppPaysFee ? delivered : undefined,
    });

    const transfer = await checkout.createTransfer(
      paymentLinkId,
      quote.id,
      appAddress!,
    );

    const deadline = new Date(
      new Date(transfer.paymentInstructions.expiresAt).getTime() -
        common.toMs(15 * OneMinute), // time left after 1Click's deadline for the delivery to settle on Kite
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

    await db.insert(transferTimeline).values({
      transferId: transfer.id,
      description: `NEAR Intents swap opened: the payer sends ${swap.amountInFormatted} ${origin.symbol} on ${Blockchains[origin.blockchain]?.name ?? origin.blockchain}`,
      refs: [
        {
          kind: "intents",
          value: swap.depositAddress,
          label: "Deposit address",
        },
      ],
    });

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

  track = async (transferId: string) => {
    const swap = await this.getSwap(transferId);
    if (!swap || FinalIntentsStatuses.includes(swap.status as never)) {
      return;
    }

    const { status, swapDetails } = await this.sdk.getStatus(
      swap.depositAddress,
      await this.options(),
    );

    if (status !== swap.status) {
      const step = {
        KNOWN_DEPOSIT_TX: "NEAR Intents saw the payer's deposit",
        INCOMPLETE_DEPOSIT:
          "NEAR Intents received less than quoted; waiting for the rest or a refund",
        PROCESSING: "NEAR Intents is swapping and delivering",
        SUCCESS: "NEAR Intents delivered to the transfer",
      }[status as string];
      const delivered = swapDetails?.destinationChainTxHashes?.[0]?.hash;
      const refs: TimelineRef[] = [];
      if (status === "SUCCESS" && delivered) {
        const row = await db.query.transfer.findFirst({
          where: eq(transfer.id, transferId),
          columns: {},
          with: { quote: { columns: {}, with: { chain: true } } },
        });
        refs.push({
          kind: "tx",
          caip2Id: row!.quote.chain.caip2Id,
          value: delivered,
        });
      }

      await db.transaction(async (tx) => {
        await tx
          .update(intentsSwap)
          .set({ status })
          .where(eq(intentsSwap.transferId, transferId));
        if (step) {
          await tx
            .insert(transferTimeline)
            .values({ transferId, description: step, refs });
        }
      });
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
          quote: {
            with: {
              sourceToken: {
                columns: {
                  address: true,
                },
              },
            },
          },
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
