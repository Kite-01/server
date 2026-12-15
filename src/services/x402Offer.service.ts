import {
  ChainType,
  TransferStatus,
  x402_MaxTimeoutSeconds,
  x402_SettlementReserveSeconds,
} from "../shared/constants";
import { and, desc, eq, gt, gte, isNull, sql } from "drizzle-orm";
import { HttpError, PreconditionError } from "../shared/errors";
import { type PaymentRequirements } from "@x402/core/types";
import { formatUnits, parseUnits } from "viem";
import { chainIcon, getChain } from "../shared/chains";
import { x402AccessService } from "./x402Access.service";
import { PriceFeedService } from "./PriceFeed.service";
import { quote, transfer } from "../db/schema";
import { GnoNativeToken } from "../shared/gnoAddress";
import { QuoteService } from "./Quote.service";
import { ChainService } from "./Chain.service";
import { x402Service } from "./x402.service";
import { AppService } from "./App.service";
import { common } from "../shared/common";
import { db } from "../db";

// An offer is reused while a payer still has time to sign it and settle.
const ReuseMarginSeconds =
  x402_MaxTimeoutSeconds + x402_SettlementReserveSeconds;

// Its successor is opened this long before it stops being reused, so that a
// request never waits for a new offer.
const RenewAheadSeconds = 60;
const PriceDecimals = 8;

export const takesX402 = (
  caip2Id: Caip2Id,
  config: {
    settlementToken: {
      address: string;
      supportsEIP3009: boolean;
      version: string | null;
    };
  },
) => {
  if (getChain(caip2Id).type === ChainType.Stellar) {
    return true;
  }

  if (getChain(caip2Id).type === ChainType.Gno) {
    return config.settlementToken.address === GnoNativeToken;
  }

  return (
    config.settlementToken.supportsEIP3009 && !!config.settlementToken.version
  );
};

export type x402OfferInput = {
  appId: string;
  currency: string;
  price: string;
  link?: {
    id: string;
    updatedAt: Date;
  };
  networks?: string[];
  exclude?: string[];
};

export type x402OfferScope = {
  include?: string[];
  exclude?: string[];
};

export const x402ScopeKey = (scope: x402OfferScope = {}) => {
  const include = [...new Set(scope.include ?? [])].sort();
  const exclude = [...new Set(scope.exclude ?? [])].sort();

  if (!include.length && !exclude.length) {
    return "*";
  }

  return JSON.stringify({
    ...(include.length ? { include } : {}),
    ...(exclude.length ? { exclude } : {}),
  });
};

type x402OfferMatch = {
  appId: string;
  price: string;
  currency: string;
  link?: x402OfferInput["link"];
  scope: string;
};

type ActiveChain = Awaited<ReturnType<ChainService["getActiveChains"]>>[number];

const renewals = new Map<string, Promise<unknown>>();

export const x402OfferRenewals = () => {
  return Promise.allSettled(renewals.values());
};

export class x402OfferService {
  private priceOf = (price: string) => {
    try {
      const scaled = parseUnits(price, PriceDecimals);
      if (scaled > 0n) {
        return formatUnits(scaled, PriceDecimals);
      }
    } catch {
      // ...
    }

    throw new HttpError(
      422,
      "ValidationError",
      `${price} is not a valid price`,
    );
  };

  private scopeKey = (input: x402OfferInput) => {
    return x402ScopeKey({
      include: input.networks,
      exclude: input.exclude,
    });
  };

  private matchOf = (input: x402OfferInput): x402OfferMatch => {
    return {
      appId: input.appId,
      price: input.price,
      currency: input.currency,
      ...(input.link ? { link: input.link } : {}),
      scope: this.scopeKey(input),
    };
  };

  private find = async (input: x402OfferMatch, chain: ActiveChain) => {
    const reusableUntil = new Date(
      Date.now() + common.toMs(ReuseMarginSeconds),
    );

    const [offer] = await db
      .select({ id: transfer.id, expiresAt: quote.expiresAt })
      .from(transfer)
      .innerJoin(quote, eq(quote.id, transfer.quoteId))
      .where(
        and(
          eq(transfer.appId, input.appId),
          eq(transfer.x402Offer, true),
          eq(transfer.status, TransferStatus.AwaitingDeposit),
          isNull(transfer.x402AuthorizationNonce),
          eq(quote.chainId, chain.id),
          eq(quote.sourceTokenId, chain.config!.settlementToken.id),
          gt(quote.expiresAt, reusableUntil),
          ...(input.link
            ? [
                eq(quote.paymentLinkId, input.link.id),
                gte(quote.createdAt, input.link.updatedAt),
              ]
            : [
                isNull(quote.paymentLinkId),
                sql`${quote.meta} @> ${JSON.stringify({
                  x402Offer: { price: input.price, currency: input.currency },
                })}::jsonb`,
                sql`coalesce(${quote.meta}->'x402Offer'->>'scope', '*') = ${input.scope}`,
              ]),
        ),
      )
      .orderBy(desc(quote.expiresAt))
      .limit(1);

    return offer;
  };

  private open = async (
    input: x402OfferInput,
    chain: ActiveChain,
    fxPrice: Awaited<ReturnType<QuoteService["fxPrice"]>>,
  ) => {
    const created = await new QuoteService().createX402OfferQuote(
      input.appId,
      {
        paymentLinkId: input.link?.id,
        currency: input.currency,
        price: input.price,
        meta: input.link
          ? undefined
          : {
              x402Offer: {
                price: input.price,
                currency: input.currency,
                scope: this.scopeKey(input),
              },
            },
      },
      { chain, fxPrice },
    );

    return new x402Service().createTransfer(input.appId, created.id, {
      track: false,
      x402Offer: true,
    });
  };

  private renew = (
    input: x402OfferInput,
    chain: ActiveChain,
    fxPrice: () => ReturnType<QuoteService["fxPrice"]>,
  ) => {
    const key = [
      input.appId,
      chain.id,
      input.link?.id ??
        `${input.price}:${input.currency}:${this.scopeKey(input)}`,
    ].join(":");

    if (renewals.has(key)) {
      return;
    }

    const renewal = (async () => {
      const next = await this.find(this.matchOf(input), chain);
      const renewBefore =
        Date.now() + common.toMs(ReuseMarginSeconds + RenewAheadSeconds);

      if (!next || next.expiresAt.getTime() <= renewBefore) {
        await this.open(input, chain, await fxPrice());
      }
    })()
      .catch((error) => console.error("Couldn't renew an x402 offer", error))
      .finally(() => renewals.delete(key));

    renewals.set(key, renewal);
  };

  offer = async (input: x402OfferInput) => {
    input = {
      ...input,
      price: this.priceOf(input.price),
      currency: input.currency.toUpperCase(),
    };

    if (
      !input.link &&
      !(await new PriceFeedService().isSupportedCurrency(input.currency))
    ) {
      throw new HttpError(
        422,
        "ValidationError",
        `${input.currency} is not a supported currency`,
      );
    }

    const [chains, accepted] = await Promise.all([
      new ChainService().getActiveChains(),
      new AppService().getChainIds(input.appId),
    ]);

    const x402 = new x402Service();
    const access = new x402AccessService();

    let fx: ReturnType<QuoteService["fxPrice"]> | undefined;
    const fxPrice = () => (fx ??= new QuoteService().fxPrice(input.currency));
    const renewBefore =
      Date.now() + common.toMs(ReuseMarginSeconds + RenewAheadSeconds);

    const excluded = new Set(input.exclude ?? []);
    const included = input.networks ? new Set(input.networks) : undefined;

    const offerOn = async (chain: ActiveChain) => {
      if (
        !chain.config ||
        !accepted.has(chain.id) ||
        (included && !included.has(chain.caip2Id)) ||
        excluded.has(chain.caip2Id) ||
        !takesX402(chain.caip2Id, chain.config) ||
        (await access.whyOff(input.appId, chain.id))
      ) {
        return null;
      }

      const found = await this.find(this.matchOf(input), chain);
      let transferId = found?.id;

      if (!found) {
        const transfer = await this.open(input, chain, await fxPrice());
        transferId = transfer.id;
      } else if (found.expiresAt.getTime() <= renewBefore) {
        this.renew(input, chain, fxPrice);
      }

      return {
        chain,
        requirements: await x402.getPaymentRequirements(
          input.appId,
          transferId!,
        ),
      };
    };

    const offers = await Promise.allSettled(chains.map(offerOn));
    const opened = offers.flatMap((offer) =>
      offer.status === "fulfilled" && offer.value ? [offer.value] : [],
    );

    offers.forEach((offer, index) => {
      if (offer.status === "rejected") {
        console.warn(
          `skipping ${chains[index]?.caip2Id}: no x402 offer at the moment`,
          offer.reason,
        );
      }
    });

    if (!opened.length) {
      const failed = offers.some((offer) => offer.status === "rejected");
      if (failed) {
        throw new HttpError(
          503,
          "ServiceUnavailable",
          "Server can't price an x402 offer right now, try again shortly",
        );
      }

      throw new PreconditionError(
        input.link
          ? "This link can't be paid with x402"
          : "This app can't be paid with x402",
      );
    }

    return {
      accepts: opened.map((offer) => offer.requirements),
      networks: Object.fromEntries(
        opened.map(({ chain }) => {
          const meta = getChain(chain.caip2Id);
          const settlementToken = chain.config!.settlementToken;
          return [
            chain.caip2Id,
            {
              name: meta.name,
              icon: chainIcon(chain),
              symbol: settlementToken.symbol,
              decimals: settlementToken.decimals,
              rpcUrls: [...meta.publicRpcUrls],
            },
          ];
        }),
      ),
    };
  };

  catalog = async (input: {
    appId: string;
    price: string;
    currency: string;
    seed: PaymentRequirements;
    scope?: string;
  }) => {
    const price = this.priceOf(input.price);
    const currency = input.currency.toUpperCase();
    const scope = input.scope ?? "*";
    const [chains, accepted] = await Promise.all([
      new ChainService().getActiveChains(),
      new AppService().getChainIds(input.appId),
    ]);

    const x402 = new x402Service();
    const access = new x402AccessService();
    const accepts = [common.withoutKite(input.seed) as PaymentRequirements];
    const networks = new Set([input.seed.network]);

    await Promise.allSettled(
      chains.map(async (chain) => {
        if (
          networks.has(chain.caip2Id) ||
          !chain.config ||
          !accepted.has(chain.id) ||
          !takesX402(chain.caip2Id, chain.config) ||
          (await access.whyOff(input.appId, chain.id))
        ) {
          return;
        }

        const found = await this.find(
          {
            appId: input.appId,
            price,
            currency,
            scope,
          },
          chain,
        );

        if (!found) {
          return;
        }

        try {
          const requirements = await x402.getPaymentRequirements(
            input.appId,
            found.id,
          );

          if (!networks.has(requirements.network)) {
            networks.add(requirements.network);
            accepts.push(
              common.withoutKite(requirements) as PaymentRequirements,
            );
          }
        } catch {
          // leave it out; its offer isn't payable
        }
      }),
    );

    return accepts;
  };
}
