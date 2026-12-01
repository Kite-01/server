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
import { CheckoutService } from "../../services/Checkout.service";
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
  if (!id) {
    return null;
  }

  // browsers only GET the link, for the checkout page
  const accept = request.headers.get("accept") ?? "";
  const isX402 =
    request.method === "POST" ||
    request.headers.has("PAYMENT-SIGNATURE") ||
    !accept.includes("text/html");

  return isX402 ? id.toLowerCase() : null;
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
  return new URL(`/pay/${id}`, env.KITE_PUBLIC_BASE_URL).toString();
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

const paymentRequired = async (
  id: string,
  error?: string,
): Promise<PaymentRequired> => {
  const offer = await checkoutService.offerX402(id);
  return {
    x402Version: 2,
    resource: {
      url: resourceUrl(id),
      description: offer.title,
      mimeType: "application/json",
    },
    accepts: offer.accepts,
    ...(error ? { error } : {}),
  };
};

const challenge = async (id: string, error?: string) => {
  const required = await paymentRequired(id, error);

  return json(402, required, {
    "PAYMENT-REQUIRED": encodePaymentRequiredHeader(required),
  });
};

const settle = async (id: string, payment: PaymentPayload) => {
  const transferId = await checkoutService.getX402TransferId(
    id,
    payment.accepted.payTo,
  );

  let result: SettleResponse = await checkoutService.settleX402Payment(
    id,
    payment,
    payment.accepted,
  );

  // Once more, as x402 servers do: it reconciles with what was broadcast.
  if (!result.success && result.errorReason === "settlement_pending") {
    result = await checkoutService.settleX402Payment(
      id,
      payment,
      payment.accepted,
    );
  }

  const headers = {
    "PAYMENT-RESPONSE": encodePaymentResponseHeader(result),
    "X-Kite-Transfer-Id": transferId,
  };

  if (result.success) {
    const receipt = await checkoutService.getReceipt(id);

    return json(
      200,
      {
        paymentLinkId: id,
        transferId,
        merchant: receipt.merchant,
        title: receipt.title,
        amount: receipt.amount,
        currency: receipt.currency,
        lineItems: receipt.lineItems,
        transaction: result.transaction,
        network: result.network,
        payer: result.payer,
        status: statusUrl(id, transferId),
        returnUrl: receipt.returnUrl
          ? completedUrl(receipt.returnUrl, transferId)
          : null,
      },
      headers,
    );
  }

  // still pending: retrying with the same signature picks it up.
  if (result.errorReason === "settlement_pending") {
    return json(402, {}, headers);
  }

  return challenge(id, result.errorMessage ?? result.errorReason);
};

const pay = async (request: Request, id: string) => {
  const signature = request.headers.get("PAYMENT-SIGNATURE");
  if (!signature) {
    return challenge(id);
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
    return challenge(id, "Only x402 version 2 payments are accepted");
  }

  if (payment.resource && payment.resource.url !== resourceUrl(id)) {
    return challenge(id, "Payment resource mismatch");
  }

  try {
    return await settle(id, payment);
  } catch (error) {
    if (
      error instanceof PreconditionError ||
      error instanceof QuoteExpiredError ||
      (error instanceof NotFoundError && error.resource === "transfer")
    ) {
      return challenge(id, error.message);
    }

    throw error;
  }
};

// keeps the JSON inert inside the page's <script>
const scriptJson = (value: unknown) =>
  JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");

/**
 * The checkout page as a browser gets it: the same 402 agents get, with the
 * offers in the page for its gasless payment. A link that can't take x402
 * right now gets the page alone.
 */
export const checkoutPage = async (pathname: string, html: string) => {
  const id = PayPath.exec(pathname)?.[1]?.toLowerCase();
  let required: PaymentRequired | null = null;

  if (id) {
    try {
      required = await paymentRequired(id);
    } catch (error) {
      if (
        !(error instanceof PreconditionError) &&
        !(error instanceof NotFoundError)
      ) {
        console.error("Couldn't offer x402 on the checkout page", error);
      }
    }
  }

  if (!required) {
    return { status: 200, headers: {} as Record<string, string>, html };
  }

  return {
    status: 402,
    headers: { "PAYMENT-REQUIRED": encodePaymentRequiredHeader(required) },
    html: html.replace(
      "</head>",
      `<script type="application/json" id="kite-x402">${scriptJson(required)}</script></head>`,
    ),
  };
};

export const payLinkRoutes = new Elysia({ name: "PayLinkRoute" }).onRequest(
  ({ request }) => {
    const id = x402LinkId(request);
    if (id) return pay(request, id);
  },
);
