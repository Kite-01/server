import { Digits, ChainAddress, UuidIdParams, PageQuery, Uuid } from "../schema";
import { QuoteService } from "../../services/Quote.service";
import { ApiKeyScope, QuoteChannel } from "../../shared/constants";
import { HttpError } from "../../shared/errors";
import { models } from "../models";
import { Elysia } from "elysia";
import { Scope } from "../middlewares/scope";
import { Auth } from "../middlewares/auth";
import { t } from "../schema";

const quoteService = new QuoteService();

export const quoteRoutes = new Elysia({ name: "QuotesRoute" })
  .use(Auth.plugin)
  .use(models)
  .post(
    "/quotes",
    async ({ actor, body, set }) => {
      const appId = Auth.requireAppId(actor);
      const { amount, currency, price, ...input } = body;

      if (
        input.channel === QuoteChannel.x402 &&
        actor.kind === "app" &&
        !actor.scopes.includes(ApiKeyScope.x402)
      ) {
        throw new HttpError(
          403,
          "Forbidden",
          "An x402 quote needs an API key with the x402 scope",
        );
      }

      if ((amount === undefined) === (price === undefined)) {
        throw new HttpError(
          422,
          "ValidationError",
          "Send either amount, or currency and price",
        );
      }

      if ((price === undefined) !== (currency === undefined)) {
        throw new HttpError(
          422,
          "ValidationError",
          "currency and price go together",
        );
      }

      const created =
        amount !== undefined
          ? await quoteService.createQuote(appId, {
              ...input,
              amount: BigInt(amount),
            })
          : await quoteService.createQuoteForPrice(appId, {
              ...input,
              currency: currency!,
              price: price!,
            });

      set.status = 201;
      return created;
    },
    {
      parse: "json",
      body: t.Object({
        chainId: Uuid,
        sourceTokenAddress: ChainAddress,
        amount: t.Optional(Digits),
        currency: t.Optional(t.String({ minLength: 2, maxLength: 10 })),
        price: t.Optional(
          t.String({ pattern: "^(?:0|[1-9][0-9]{0,19})(?:\\.[0-9]{1,18})?$" }),
        ),
        customerId: t.Optional(Uuid),
        reference: t.Optional(
          t.String({
            minLength: 1,
            maxLength: 255,
          }),
        ),
        meta: t.Optional(t.Record(t.String(), t.Unknown())),
        channel: t.Optional(
          t.Enum(QuoteChannel, {
            description:
              'Where the quote will be paid. An "x402" quote can only be paid through /x402/pay, needs the x402 scope, and needs x402 on for the app and chain; any other quote can\'t be paid through /x402/pay.',
          }),
        ),
      }),
      response: {
        201: "Quote",
      },
      beforeHandle: Auth.access({ scope: ApiKeyScope.QuoteWrite }),
      detail: {
        operationId: "quotes.create",
        tags: ["Quotes"],
        summary:
          "Quote a payment of an exact amount in a token, or of a price in a currency",
      },
    },
  )
  .get(
    "/quotes",
    ({ actor, query }) => {
      return quoteService.getQuotes({
        ...query,
        appId: actor.appId,
      });
    },
    {
      query: t.Object({
        customerId: t.Optional(Uuid),
        paymentLinkId: t.Optional(Uuid),
        channel: t.Optional(t.Enum(QuoteChannel)),
        q: t.Optional(t.String({ maxLength: 100 })),
        ...PageQuery,
      }),
      response: {
        200: "QuotePage",
      },
      beforeHandle: Auth.access({ scope: ApiKeyScope.QuoteRead }),
      detail: {
        operationId: "quotes.list",
        tags: ["Quotes"],
        summary: "List quotes",
      },
    },
  )
  .get(
    "/quotes/:id",
    async ({ actor, params }) => {
      const appId = await Scope.appFor(actor, "quote", params.id);
      const quote = await quoteService.getQuote(appId, params.id);

      if (!quote) throw new HttpError(404, "NotFound", "Quote not found");
      return quote;
    },
    {
      params: UuidIdParams,
      response: {
        200: "QuoteDetails",
      },
      beforeHandle: Auth.access({ scope: ApiKeyScope.QuoteRead }),
      detail: {
        operationId: "quotes.get",
        tags: ["Quotes"],
        summary: "Get a quote",
      },
    },
  );
