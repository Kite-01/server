import {
  type PaymentPayload,
  type PaymentRequirements,
} from "@x402/core/types";
import { ChainType, QuoteChannel, TransferStatus } from "../shared/constants";
import { AppError, NotFoundError, PreconditionError } from "../shared/errors";
import { eq } from "drizzle-orm";
import { paymentLink, transfer } from "../db/schema";
import { x402_RequirementSchema } from "../schemas/x402.schema";
import { chainIcon, getChain } from "../shared/chains";
import { PaymentLinkService } from "./PaymentLink.service";
import { x402AccessService } from "./x402Access.service";
import { takesX402, x402OfferService } from "./x402Offer.service";
import { TransferService } from "./Transfer.service";
import { IntentsService } from "./Intents.service";
import { QuoteService } from "./Quote.service";
import { TokenService } from "./Token.service";
import { ChainService } from "./Chain.service";
import { x402Service } from "./x402.service";
import { AppService } from "./App.service";
import { Scheduler } from "../shared/scheduler";
import { kiteGno } from "../shared/kiteGnoContract";
import { db } from "../db";

export class CheckoutService {
  private requireLink = async (paymentLinkId: string) => {
    const link = await db.query.paymentLink.findFirst({
      where: eq(paymentLink.id, paymentLinkId),
      with: {
        app: true,
      },
    });

    if (!link || link.app.deletedAt) {
      throw new NotFoundError("paymentLink", paymentLinkId);
    }

    return link;
  };

  private requireQuote = async (paymentLinkId: string, quoteId: string) => {
    const link = await this.requireLink(paymentLinkId);
    const quote = await new QuoteService().getQuote(link.appId, quoteId);

    if (!quote || quote.paymentLinkId !== link.id) {
      throw new NotFoundError("quote", quoteId);
    }

    return { link, quote };
  };

  getCheckout = async (paymentLinkId: string) => {
    const link = await this.requireLink(paymentLinkId);
    await new PaymentLinkService().assertPayable(link);

    const [chains, accepted] = await Promise.all([
      new ChainService().getActiveChains(),
      new AppService().getChainIds(link.appId),
    ]);

    const tokenService = new TokenService();
    const options = await Promise.all(
      chains.map(async (chain) => {
        if (!chain.config || !accepted.has(chain.id)) {
          return null;
        }

        let meta: ReturnType<typeof getChain>;

        try {
          meta = getChain(chain.caip2Id);
        } catch {
          return null;
        }

        const x402 =
          takesX402(chain.caip2Id, chain.config) &&
          !(await new x402AccessService().whyOff(link.appId, chain.id));
        const settlementToken = chain.config.settlementToken;
        const swaps =
          meta.type !== ChainType.Stellar || !!meta.contracts.Soroswap?.router;
        const tokens = (await tokenService.getTokensByChainId(chain.id)).filter(
          (token) =>
            token.id === settlementToken.id ||
            (swaps &&
              (meta.type !== ChainType.Gno ||
                kiteGno.canSwap(token.address, settlementToken.address))),
        );

        return {
          id: chain.id,
          caip2Id: chain.caip2Id,
          name: meta.name,
          icon: chainIcon(chain),
          chainType: meta.type,
          chainId: "chainId" in meta ? meta.chainId : null,
          testnet: !!meta.testnet,
          beta: !!meta.beta,
          nativeCurrency: meta.nativeCurrency,
          blockExplorer: meta.blockExplorer,
          rpcUrls: [...meta.publicRpcUrls],
          settlementToken: {
            address: settlementToken.address,
            symbol: settlementToken.symbol,
            name: settlementToken.name,
            decimals: settlementToken.decimals,
            icon: settlementToken.icon,
            x402,
          },
          tokens: tokens.map((token) => ({
            address: token.address,
            symbol: token.symbol,
            name: token.name,
            decimals: token.decimals,
            icon: token.icon,
            x402: x402 && token.id === settlementToken.id,
          })),
        };
      }),
    );

    return {
      paymentLink: {
        id: link.id,
        title: link.title,
        currency: link.currency,
        amount: link.amount,
        usage: link.usage,
        lineItems: link.lineItems,
        returnUrl: link.returnUrl,
      },
      app: {
        name: link.app.name,
        icon: link.app.icon,
        websiteUrl: link.app.websiteUrl,
        termsOfServiceUrl: link.app.termsOfServiceUrl,
        privacyPolicyUrl: link.app.privacyPolicyUrl,
      },
      chains: options.filter(
        (option): option is NonNullable<typeof option> =>
          !!option?.tokens.length,
      ),
      nearIntents: await new IntentsService().isOn(link.appId),
    };
  };

  createQuote = async (
    paymentLinkId: string,
    input: {
      chainId: string;
      sourceTokenAddress: string;
      channel?: QuoteChannel;
      ttlSeconds?: number;
      delivered?: (target: bigint, usdAmount: string) => Promise<bigint>;
    },
  ) => {
    const link = await this.requireLink(paymentLinkId);
    const chain = await new ChainService().getChainById(input.chainId);

    if (!chain) throw new NotFoundError("chain", input.chainId);
    if (!chain.isActive) throw new AppError("Selected chain is not active");
    if (!chain.config) throw new AppError("Selected chain is not configured");
    const sourceToken = await new TokenService().findTokenByAddress(
      chain.id,
      input.sourceTokenAddress,
    );
    if (!sourceToken) {
      throw new NotFoundError("token", input.sourceTokenAddress);
    }

    return new QuoteService().createQuoteFromPaymentLink(link.appId, link.id, {
      chainId: input.chainId,
      sourceTokenAddress: sourceToken.address,
      channel: input.channel,
      ttlSeconds: input.ttlSeconds,
      delivered: input.delivered,
    });
  };

  createTransfer = async (
    paymentLinkId: string,
    quoteId: string,
    refundAddress: string,
  ) => {
    const { link } = await this.requireQuote(paymentLinkId, quoteId);

    return new TransferService().createTransfer(
      link.appId,
      quoteId,
      refundAddress,
    );
  };

  getReceipt = async (paymentLinkId: string, transferId: string) => {
    const link = await this.requireLink(paymentLinkId);
    const transfer = await new TransferService().getTransfer(
      link.appId,
      transferId,
    );

    if (!transfer || transfer.quote.paymentLinkId !== link.id) {
      throw new NotFoundError("transfer", transferId);
    }

    const chain = getChain(transfer.quote.chain.caip2Id);

    return {
      merchant: {
        name: link.app.name,
        websiteUrl: link.app.websiteUrl,
      },
      title: link.title,
      amount: link.amount,
      currency: link.currency,
      lineItems: link.lineItems,
      returnUrl: link.returnUrl,
      token: {
        symbol: transfer.quote.targetToken.symbol,
        decimals: transfer.quote.targetToken.decimals,
      },
      network: {
        name: chain.name,
        icon: chainIcon(transfer.quote.chain),
        type: chain.type,
        explorerUrl: chain.blockExplorer?.url,
      },
    };
  };

  cancelTransfer = async (paymentLinkId: string, transferId: string) => {
    const transferService = new TransferService();
    const link = await this.requireLink(paymentLinkId);
    const row = await transferService.getTransfer(link.appId, transferId);

    if (!row || row.quote.paymentLinkId !== link.id) {
      throw new NotFoundError("transfer", transferId);
    }

    if (row.status !== TransferStatus.AwaitingDeposit) {
      throw new PreconditionError("This transfer can no longer be cancelled");
    }

    // 1Click may still deliver to it; left alone it settles or expires
    if (await new IntentsService().getSwap(transferId)) {
      throw new PreconditionError(
        "A payment from another chain can't be cancelled",
      );
    }

    const balance = await transferService.getRecoveryBalance(
      transferId,
      row.quote.sourceToken.address,
    );

    if (balance > 0n) {
      throw new PreconditionError(
        "A payment has already arrived for this transfer",
      );
    }

    const cancelled = await db.transaction(async (tx) => {
      // holds off an x402 reservation until this one is decided
      const [locked] = await tx
        .select({
          x402Offer: transfer.x402Offer,
          x402AuthorizationNonce: transfer.x402AuthorizationNonce,
        })
        .from(transfer)
        .where(eq(transfer.id, transferId))
        .for("update");

      if (!locked || locked.x402Offer || locked.x402AuthorizationNonce) {
        return false;
      }

      return transferService.transitionTransferStatus(
        transferId,
        TransferStatus.AwaitingDeposit,
        TransferStatus.Cancelled,
        "Cancelled by the payer",
        undefined,
        tx,
      );
    });

    if (!cancelled) {
      throw new PreconditionError("This transfer can no longer be cancelled");
    }

    return this.getTransfer(paymentLinkId, transferId);
  };

  offerX402 = async (paymentLinkId: string) => {
    const link = await this.requireLink(paymentLinkId);
    await new PaymentLinkService().assertPayable(link);

    const offer = await new x402OfferService().offer({
      appId: link.appId,
      currency: link.currency,
      price: link.amount,
      link,
    });

    return {
      title: link.title,
      price: link.amount,
      currency: link.currency,
      ...offer,
    };
  };

  settleX402Payment = async (
    paymentLinkId: string,
    paymentPayload: PaymentPayload,
    paymentRequirements: PaymentRequirements,
    resource?: {
      url: string;
      description?: string;
      serviceName?: string;
      tags?: string[];
      iconUrl?: string;
      accepts: unknown[];
      extensions: Record<string, unknown>;
    },
  ) => {
    const link = await this.requireLink(paymentLinkId);
    const { payTo } = x402_RequirementSchema.parse(paymentRequirements);
    const transfer = await new TransferService().getTransferByPayinAddress(
      link.appId,
      payTo,
    );

    if (!transfer || transfer.quote.paymentLinkId !== link.id) {
      throw new NotFoundError("transfer", payTo);
    }

    return new x402Service().settle(
      link.appId,
      paymentPayload,
      paymentRequirements,
      () => new PaymentLinkService().assertPayable(link),
      resource,
    );
  };

  getX402TransferId = async (paymentLinkId: string, payTo: string) => {
    const link = await this.requireLink(paymentLinkId);
    const transfer = await new TransferService().getTransferByPayinAddress(
      link.appId,
      payTo,
    );

    if (!transfer || transfer.quote.paymentLinkId !== link.id) {
      throw new NotFoundError("transfer", payTo);
    }

    if (transfer.quote.sourceTokenId !== transfer.quote.targetTokenId) {
      throw new AppError("x402 requires the chain settlement token");
    }

    return transfer.id;
  };

  getTransfer = async (paymentLinkId: string, transferId: string) => {
    const link = await this.requireLink(paymentLinkId);
    const transfer = await new TransferService().getTransfer(
      link.appId,
      transferId,
    );

    if (!transfer || transfer.quote.paymentLinkId !== link.id) {
      throw new NotFoundError("transfer", transferId);
    }

    if (
      transfer.status === TransferStatus.AwaitingDeposit &&
      getChain(transfer.quote.chain.caip2Id).type !== ChainType.Evm
    ) {
      await Scheduler.enqueueSettle(transfer.id);
    }

    const swap = await new IntentsService().getSwap(transfer.id);

    return {
      id: transfer.id,
      status: transfer.status,
      chainId: transfer.quote.chain.id,
      payinAddress: transfer.payinAddress,
      x402BlockchainHash: transfer.x402BlockchainHash,
      settlementBlockchainHash: transfer.settlementBlockchainHash,
      refundBlockchainHash: transfer.refundBlockchainHash,
      expiresAt: transfer.quote.expiresAt,
      updatedAt: transfer.updatedAt,
      intents: swap
        ? {
            depositAddress: swap.depositAddress,
            amountInFormatted: swap.amountInFormatted,
            deadline: swap.deadline,
            status: swap.status,
          }
        : null,
    };
  };

  getIntentsTokens = async (paymentLinkId: string) => {
    const link = await this.requireLink(paymentLinkId);
    await new PaymentLinkService().assertPayable(link);
    return new IntentsService().getTokens(link.appId);
  };

  openIntents = async (
    paymentLinkId: string,
    input: { originAsset: string; refundTo: string },
  ) => {
    const link = await this.requireLink(paymentLinkId);
    await new PaymentLinkService().assertPayable(link);
    return new IntentsService().open(link.id, link.appId, input);
  };

  reportPaid = async (paymentLinkId: string, transferId: string) => {
    const transfer = await this.getTransfer(paymentLinkId, transferId);
    if (transfer.status === TransferStatus.AwaitingDeposit) {
      await Scheduler.enqueueSettle(transfer.id);
    }

    return transfer;
  };
}
