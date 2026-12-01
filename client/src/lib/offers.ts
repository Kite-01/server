import type { PaymentRequired } from "@x402/core/types";

/** The 402 the server put in the checkout page, if the link takes x402. */
export const embeddedOffers = (): PaymentRequired | null => {
  const script = document.getElementById("kite-x402");
  if (!script?.textContent) return null;

  try {
    return JSON.parse(script.textContent) as PaymentRequired;
  } catch {
    return null;
  }
};
