import {
  ChainNotConfiguredForx402Error,
  ChainNotSupportedError,
  HttpError,
  NotFoundError,
  PreconditionError,
  QuoteExpiredError,
} from "../shared/errors";
import { ZodError } from "zod";

export type x402Refusal = {
  reason: string;
  message: string;
};

export const x402RefusalOf = (error: unknown): x402Refusal | null => {
  if (error instanceof ZodError) {
    return {
      reason: "invalid_payload",
      message: "The payment payload or requirements are malformed",
    };
  }

  if (error instanceof NotFoundError) {
    return {
      reason: "unknown_pay_to",
      message: "No open Kite offer pays to this address",
    };
  }

  if (error instanceof QuoteExpiredError) {
    return {
      reason: "offer_expired",
      message: error.message,
    };
  }

  if (
    error instanceof ChainNotConfiguredForx402Error ||
    error instanceof ChainNotSupportedError
  ) {
    return {
      reason: "invalid_network",
      message: error.message,
    };
  }

  if (error instanceof HttpError && error.status === 403) {
    return {
      reason: "x402_not_accepted",
      message: error.message,
    };
  }

  if (error instanceof HttpError && error.status === 409) {
    return {
      reason: "payment_identifier_conflict",
      message: error.message,
    };
  }

  if (error instanceof PreconditionError) {
    const reasons: [RegExp, string][] = [
      [/already been used|already has a reserved/, "payment_already_used"],
      [/already in progress/, "settlement_in_progress"],
      [/settlement window|expires too soon/, "invalid_timeout"],
      [/do(es)? not match|doesn't match/, "invalid_payment_requirements"],
      [/scheme/, "unsupported_scheme"],
    ];

    const reason =
      reasons.find(([pattern]) => pattern.test(error.message))?.[1] ??
      "invalid_payment";

    return {
      reason,
      message: error.message,
    };
  }

  return null;
};

export const x402PayerOf = (paymentPayload: unknown) => {
  const from = (
    paymentPayload as {
      payload?: {
        authorization?: {
          from?: unknown;
        };
      };
    }
  )?.payload?.authorization?.from;

  return typeof from === "string" ? from : undefined;
};

export const x402NetworkOf = (paymentRequirements: unknown) => {
  const network = (paymentRequirements as { network?: unknown })?.network;
  return typeof network === "string" ? network : "";
};
