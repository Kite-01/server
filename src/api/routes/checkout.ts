import { ChainAddress, Uuid, UuidIdParams } from "../schema";
import { CheckoutService } from "../../services/Checkout.service";
import type { PaymentPayload } from "@x402/core/types";
import { AppError } from "../../shared/errors";
import { models } from "../models";
import { Elysia } from "elysia";
import { Auth } from "../middlewares/auth";
import { t } from "../schema";

const checkoutService = new CheckoutService();

export const checkoutRoutes = new Elysia({
  name: "CheckoutRoute",
  prefix: "/checkout",
})
  .use(models)
  .onParse(Auth.parseJson)
  .get("/:id", ({ params }) => checkoutService.getCheckout(params.id), {
    params: UuidIdParams,
    response: {
      200: "Checkout",
    },
    detail: {
      operationId: "checkout.get",
      security: [],
      tags: ["Checkout"],
      summary: "What a payment link charges and how it can be paid",
    },
  })
  .post(
    "/:id/quote",
    async ({ params, body, set }) => {
      const created = await checkoutService.createQuote(params.id, body);

      set.status = 201;
      return created;
    },
    {
      params: UuidIdParams,
      parse: "json",
      body: t.Object({
        chainId: Uuid,
        sourceTokenAddress: ChainAddress,
      }),
      response: {
        201: "Quote",
      },
      detail: {
        operationId: "checkout.quote",
        security: [],
        tags: ["Checkout"],
        summary: "Quote a payment link in a token",
      },
    },
  )
  .post(
    "/:id/x402",
    async ({ params, body, set }) => {
      const offer = await checkoutService.offerX402On(params.id, body.chainId);

      set.status = 201;
      return offer;
    },
    {
      params: UuidIdParams,
      parse: "json",
      body: t.Object({
        chainId: Uuid,
      }),
      response: {
        201: "CheckoutX402Offer",
      },
      detail: {
        operationId: "checkout.offerX402",
        security: [],
        tags: ["Checkout"],
        summary: "The link's x402 offer on one chain, for a wallet to sign",
      },
    },
  )
  .post(
    "/:id/x402/settle",
    async ({ params, body }) => {
      const { transferId, result } = await checkoutService.payX402(
        params.id,
        body.payment as PaymentPayload,
      );

      const pending =
        !result.success && result.errorReason === "settlement_pending";
      if (!result.success && !pending) {
        throw new AppError(
          result.errorMessage ??
            result.errorReason ??
            "The payment was refused",
        );
      }

      return {
        transferId,
        transaction: result.transaction,
        settled: result.success,
      };
    },
    {
      params: UuidIdParams,
      parse: "json",
      body: t.Object({
        payment: t.Any(),
      }),
      response: {
        200: "CheckoutX402Payment",
      },
      detail: {
        operationId: "checkout.settleX402",
        security: [],
        tags: ["Checkout"],
        summary: "Settle a payment signed for the link's x402 offer",
      },
    },
  )
  .post(
    "/:id/transfer",
    async ({ params, body, set }) => {
      const created = await checkoutService.createTransfer(
        params.id,
        body.quoteId,
        body.refundAddress,
      );

      set.status = 201;
      return created;
    },
    {
      params: UuidIdParams,
      parse: "json",
      body: t.Object({
        quoteId: Uuid,
        refundAddress: ChainAddress,
      }),
      response: {
        201: "CreatedTransfer",
      },
      detail: {
        operationId: "checkout.openTransfer",
        security: [],
        tags: ["Checkout"],
        summary: "Open a transfer to be paid by sending tokens",
      },
    },
  )
  .get(
    "/:id/transfer/:transferId",
    ({ params }) => {
      return checkoutService.getTransfer(params.id, params.transferId);
    },
    {
      params: t.Object({
        id: Uuid,
        transferId: Uuid,
      }),
      response: {
        200: "CheckoutTransfer",
      },
      detail: {
        operationId: "checkout.getTransfer",
        security: [],
        tags: ["Checkout"],
        summary: "Track a transfer opened from a payment link",
      },
    },
  )
  .post(
    "/:id/transfer/:transferId/paid",
    ({ params }) => {
      return checkoutService.reportPaid(params.id, params.transferId);
    },
    {
      params: t.Object({
        id: Uuid,
        transferId: Uuid,
      }),
      response: {
        200: "CheckoutTransfer",
      },
      detail: {
        operationId: "checkout.reportPaid",
        security: [],
        tags: ["Checkout"],
        summary:
          "Look for the payment now, after the payer says they've sent it",
      },
    },
  )
  .post(
    "/:id/transfer/:transferId/cancel",
    async ({ params }) => {
      return checkoutService.cancelTransfer(params.id, params.transferId);
    },
    {
      params: t.Object({
        id: Uuid,
        transferId: Uuid,
      }),
      response: {
        200: "CheckoutTransfer",
      },
      detail: {
        operationId: "checkout.cancelTransfer",
        security: [],
        tags: ["Checkout"],
        summary: "Cancel a transfer that hasn't been paid",
      },
    },
  );
