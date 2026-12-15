import {
  x402NetworkOf,
  x402PayerOf,
  x402RefusalOf,
} from "../../services/x402Refusal";
import { UuidIdParams, Uuid } from "../schema";
import { x402OfferService } from "../../services/x402Offer.service";
import { x402Service } from "../../services/x402.service";
import { ApiKeyScope } from "../../shared/constants";
import { models } from "../models";
import { Elysia } from "elysia";
import { Auth } from "../middlewares/auth";
import { t } from "../schema";

const x402 = new x402Service();

const PaymentBody = t.Object({
  x402Version: t.Optional(t.Number()),
  paymentPayload: t.Any(),
  paymentRequirements: t.Any(),
  resource: t.Optional(
    t.Object({
      url: t.String({ pattern: "^https?://", maxLength: 2048 }),
      description: t.Optional(t.String({ maxLength: 2048 })),
      serviceName: t.Optional(t.String({ maxLength: 32 })),
      tags: t.Optional(t.Array(t.String({ maxLength: 32 }), { maxItems: 5 })),
      iconUrl: t.Optional(t.String({ maxLength: 2048 })),
      accepts: t.Array(t.Unknown(), { maxItems: 20 }),
      extensions: t.Record(t.String(), t.Unknown()),
    }),
  ),
});

export const x402Routes = new Elysia({ name: "x402Route", prefix: "/x402" })
  .use(Auth.plugin)
  .use(models)
  .get("/supported", ({ actor }) => x402.getSupported(actor.appId), {
    response: {
      200: "x402Supported",
    },
    beforeHandle: Auth.access({ scope: ApiKeyScope.x402 }),
    detail: {
      operationId: "x402.supported",
      tags: ["x402"],
      summary: "Payment kinds this facilitator supports",
    },
  })
  .post(
    "/offers",
    async ({ actor, body }) =>
      await new x402OfferService().offer({
        appId: Auth.requireAppId(actor),
        price: body.price,
        currency: body.currency,
        networks: body.networks,
        exclude: body.exclude,
      }),
    {
      beforeHandle: Auth.access({ scope: ApiKeyScope.x402 }),
      parse: "json",
      body: t.Object({
        price: t.String({ pattern: "^\\d+(\\.\\d+)?$", maxLength: 32 }),
        currency: t.String({ pattern: "^[A-Za-z]{3}$" }),
        networks: t.Optional(
          t.Array(t.String({ maxLength: 64 }), { minItems: 1, maxItems: 20 }),
        ),
        exclude: t.Optional(
          t.Array(t.String({ maxLength: 64 }), { minItems: 1, maxItems: 20 }),
        ),
      }),
      response: {
        200: "x402Offers",
      },
      detail: {
        operationId: "x402.offers",
        tags: ["x402"],
        summary: "Offers for a price on every network the app takes x402 on",
      },
    },
  )
  .post(
    "/pay",
    async ({ actor, body, set }) => {
      const created = await x402.createTransfer(
        Auth.requireAppId(actor),
        body.quoteId,
        { track: false, x402Offer: true },
      );

      set.status = 201;
      return created;
    },
    {
      beforeHandle: Auth.access({ scope: ApiKeyScope.x402 }),
      parse: "json",
      body: t.Object({
        quoteId: Uuid,
      }),
      response: {
        201: "CreatedTransfer",
      },
      detail: {
        operationId: "x402.pay",
        tags: ["x402"],
        summary: "Open a transfer to be paid with x402",
      },
    },
  )
  .get(
    "/transfer/:id/requirements",
    ({ actor, params }) => {
      return x402.getPaymentRequirements(Auth.requireAppId(actor), params.id);
    },
    {
      params: UuidIdParams,
      beforeHandle: Auth.access({ scope: ApiKeyScope.x402 }),
      response: {
        200: "x402PaymentRequirements",
      },
      detail: {
        operationId: "x402.requirements",
        tags: ["x402"],
        summary: "Payment requirements for a transfer",
      },
    },
  )
  .post(
    "/verify",
    async ({ actor, body }) => {
      const appId = Auth.requireAppId(actor);

      try {
        return await x402.verify(
          appId,
          body.paymentPayload,
          body.paymentRequirements,
        );
      } catch (error) {
        const refusal = x402RefusalOf(error);
        if (!refusal) {
          throw error;
        }

        return {
          isValid: false,
          invalidReason: refusal.reason,
          invalidMessage: refusal.message,
          payer: x402PayerOf(body.paymentPayload),
        };
      }
    },
    {
      parse: "json",
      body: PaymentBody,
      response: {
        200: "x402VerifyResult",
      },
      beforeHandle: Auth.access({ scope: ApiKeyScope.x402 }),
      detail: {
        operationId: "x402.verify",
        tags: ["x402"],
        summary: "Verify an x402 payment",
      },
    },
  )
  .post(
    "/settle",
    async ({ actor, body }) => {
      const appId = Auth.requireAppId(actor);

      try {
        return await x402.settle(
          appId,
          body.paymentPayload,
          body.paymentRequirements,
          undefined,
          body.resource,
        );
      } catch (error) {
        const refusal = x402RefusalOf(error);
        if (!refusal) {
          throw error;
        }

        return {
          success: false,
          errorReason: refusal.reason,
          errorMessage: refusal.message,
          payer: x402PayerOf(body.paymentPayload),
          transaction: "",
          network: x402NetworkOf(body.paymentRequirements),
        };
      }
    },
    {
      parse: "json",
      body: PaymentBody,
      response: {
        200: "x402SettleResult",
      },
      beforeHandle: Auth.access({ scope: ApiKeyScope.x402 }),
      detail: {
        operationId: "x402.settle",
        tags: ["x402"],
        summary: "Settle an x402 payment",
      },
    },
  );
