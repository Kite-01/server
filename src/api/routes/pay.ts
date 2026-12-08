import {
  decodePaymentSignatureHeader,
  encodePaymentRequiredHeader,
  encodePaymentResponseHeader,
} from "@x402/core/http";
import {
  type PaymentPayload,
  type PaymentRequired,
  type SettleResponse,
} from "@x402/core/types";
import {
  NotFoundError,
  PreconditionError,
  QuoteExpiredError,
} from "../../shared/errors";
import { declarePaymentIdentifierExtension } from "@x402/extensions/payment-identifier";
import { paymentComplete, paywall } from "@kite-01/paywall";
import { CheckoutService } from "../../services/Checkout.service";
import { formatUnits } from "viem";
import { ChainType } from "../../shared/constants";
import { getChain } from "../../shared/chains";
import { Elysia } from "elysia";
import { env } from "../../shared/env";

const checkoutService = new CheckoutService();

const PayPath =
  /^\/pay\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/?$/i;

const x402LinkId = (request: Request) => {
  if (request.method !== "GET" && request.method !== "POST") {
    return null;
  }

  const id = PayPath.exec(new URL(request.url).pathname)?.[1];
  return new URL(request.url).searchParams.get("channel") === "x402"
    ? (id?.toLowerCase() ?? null)
    : null;
};

const json = (
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
) => {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json",
      "cache-control": "no-store",
      ...headers,
    },
  });
};

const resourceUrl = (id: string) => {
  const url = new URL(`/pay/${id}`, env.KITE_PUBLIC_BASE_URL);
  url.searchParams.set("channel", "x402");
  return url.toString();
};

const statusUrl = (id: string, transferId: string) => {
  const url = new URL(
    `/api/checkout/${id}/transfer/${transferId}`,
    env.KITE_PUBLIC_BASE_URL,
  );

  return url.toString();
};

const completedUrl = (returnUrl: string, transferId: string) => {
  const url = new URL(returnUrl);
  url.searchParams.set("status", "completed");
  url.searchParams.set("transferId", transferId);

  return url.toString();
};

const safeReturnUrl = (returnUrl: string) => {
  const url = new URL(returnUrl);
  return !url.username &&
    !url.password &&
    (url.protocol === "https:" || url.protocol === "http:")
    ? returnUrl
    : null;
};

const explorerLink = (
  network: {
    type: ChainType;
    explorerUrl?: string;
  },
  entity: "address" | "transaction",
  value: string,
) => {
  if (!network.explorerUrl) {
    return undefined;
  }

  const url = new URL(network.explorerUrl);
  const path =
    entity === "transaction"
      ? network.type === ChainType.Near
        ? "txns"
        : "tx"
      : network.type === ChainType.Stellar || network.type === ChainType.Gno
        ? "account"
        : "address";

  url.pathname = `${url.pathname.replace(/\/$/, "")}/${path}/${encodeURIComponent(value)}`;
  return url.toString();
};

const quoteAmount = (amount: string, currency: string) => {
  const numericAmount = Number(amount);
  if (!Number.isFinite(numericAmount)) {
    return `${amount} ${currency}`;
  }

  try {
    return new Intl.NumberFormat("en-US", {
      style: "currency",
      currency,
      maximumFractionDigits: 8,
    }).format(numericAmount);
  } catch {
    return `${amount} ${currency}`;
  }
};

const isBrowser = (request: Request) => {
  const accept = request.headers.get("accept") ?? "";
  const userAgent = request.headers.get("user-agent") ?? "";
  return accept.includes("text/html") && userAgent.includes("Mozilla");
};

const challenge = async (request: Request, id: string, error?: string) => {
  const offer = await checkoutService.offerX402(id);
  const required: PaymentRequired = {
    x402Version: 2,
    resource: {
      url: resourceUrl(id),
      description: offer.title,
      mimeType: "application/json",
    },
    accepts: offer.accepts,
    extensions: {
      "payment-identifier": declarePaymentIdentifierExtension(false),
    },
    ...(error ? { error } : {}),
  };

  if (isBrowser(request)) {
    return new Response(
      paywall().generateHtml(required, {
        price: offer.price,
        currency: offer.currency,
        networks: offer.networks,
      }),
      {
        status: 402,
        headers: {
          "content-type": "text/html; charset=utf-8",
          "cache-control": "no-store",
          "PAYMENT-REQUIRED": encodePaymentRequiredHeader(required),
        },
      },
    );
  }

  return json(402, required, {
    "PAYMENT-REQUIRED": encodePaymentRequiredHeader(required),
  });
};

const settle = async (
  request: Request,
  id: string,
  payment: PaymentPayload,
) => {
  const transferId = await checkoutService.getX402TransferId(
    id,
    payment.accepted.payTo,
  );

  const result: SettleResponse = await checkoutService.settleX402Payment(
    id,
    payment,
    payment.accepted,
  );

  const headers = {
    "PAYMENT-RESPONSE": encodePaymentResponseHeader(result),
    "X-Kite-Transfer-Id": transferId,
  };

  if (result.success) {
    // the payment has already moved: an unreadable receipt must not turn a
    // successful settlement into an error
    const receipt = await checkoutService
      .getReceipt(id, transferId)
      .catch(() => null);

    const returnUrl =
      receipt?.returnUrl && safeReturnUrl(receipt.returnUrl)
        ? completedUrl(receipt.returnUrl, transferId)
        : null;

    if (isBrowser(request)) {
      try {
        const chain = (() => {
          try {
            return getChain(result.network as Caip2Id);
          } catch {
            return undefined;
          }
        })();

        const network =
          receipt?.network ??
          (chain
            ? {
                name: chain.name,
                icon: chain.icon,
                type: chain.type,
                explorerUrl: chain.blockExplorer?.url,
              }
            : undefined);

        return new Response(
          paymentComplete({
            title: receipt?.title,
            amount: receipt
              ? `${formatUnits(BigInt(payment.accepted.amount), receipt.token.decimals)} ${receipt.token.symbol}`
              : undefined,
            quote: receipt
              ? quoteAmount(receipt.amount, receipt.currency)
              : undefined,
            network: {
              name: network?.name,
              icon: network?.icon,
            },
            payer: {
              address: result.payer,
              explorerUrl:
                result.payer && network
                  ? explorerLink(network, "address", result.payer)
                  : undefined,
            },
            transaction: {
              hash: result.transaction,
              explorerUrl: network
                ? explorerLink(network, "transaction", result.transaction)
                : undefined,
            },
            returnUrl,
          }),
          {
            status: 200,
            headers: {
              "content-type": "text/html; charset=utf-8",
              "cache-control": "no-store",
              ...headers,
            },
          },
        );
      } catch {
        // the settlement still stands; show the plain confirmation below
      }

      return new Response(
        `<!doctype html><meta charset="utf-8"><title>Payment complete</title><p>Your payment was received.</p>${returnUrl ? `<p><a href="${returnUrl}">Continue</a></p>` : ""}`,
        {
          status: 200,
          headers: {
            "content-type": "text/html; charset=utf-8",
            "cache-control": "no-store",
            ...headers,
          },
        },
      );
    }

    return json(
      200,
      {
        paymentLinkId: id,
        transferId,
        ...(receipt
          ? {
              merchant: receipt.merchant,
              title: receipt.title,
              amount: receipt.amount,
              currency: receipt.currency,
              lineItems: receipt.lineItems,
            }
          : {}),
        transaction: result.transaction,
        network: result.network,
        payer: result.payer,
        status: statusUrl(id, transferId),
        returnUrl,
      },
      headers,
    );
  }

  // still pending? retrying with the same signature picks it up
  if (result.errorReason === "settlement_pending") {
    return json(402, {}, headers);
  }

  return challenge(request, id, result.errorMessage ?? result.errorReason);
};

const pay = async (request: Request, id: string) => {
  const signature = request.headers.get("PAYMENT-SIGNATURE");
  if (!signature) {
    return challenge(request, id);
  }

  let payment: PaymentPayload;

  try {
    payment = decodePaymentSignatureHeader(signature);
  } catch {
    return json(400, {
      error: {
        code: "BadRequest",
        message: "Invalid PAYMENT-SIGNATURE header",
      },
    });
  }

  if (payment.x402Version !== 2 || !payment.accepted) {
    return challenge(request, id, "Only x402 version 2 payments are accepted");
  }

  if (payment.resource && payment.resource.url !== resourceUrl(id)) {
    return challenge(request, id, "Payment resource mismatch");
  }

  try {
    return await settle(request, id, payment);
  } catch (error) {
    if (
      error instanceof PreconditionError ||
      error instanceof QuoteExpiredError ||
      (error instanceof NotFoundError && error.resource === "transfer")
    ) {
      return challenge(request, id, error.message);
    }

    throw error;
  }
};

export const payLinkRoutes = new Elysia({ name: "PayLinkRoute" }).onRequest(
  ({ request, set }) => {
    const id = x402LinkId(request);
    if (id) return pay(request, id);

    const url = new URL(request.url);
    const pathId = PayPath.exec(url.pathname)?.[1];
    if (!pathId || url.searchParams.get("channel") === "x402") {
      return;
    }

    if (request.method === "GET" && !request.headers.has("PAYMENT-SIGNATURE")) {
      set.headers["x-kite-x402-url"] = resourceUrl(pathId.toLowerCase());
      return;
    }

    if (request.method === "POST" || request.headers.has("PAYMENT-SIGNATURE")) {
      return json(400, {
        error: {
          code: "BadRequest",
          message: "Add ?channel=x402 to pay this link with x402",
        },
      });
    }
  },
);
