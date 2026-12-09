import type { ProviderStatus } from "@/api/types.gen";

export const providerActionLabels: Record<ProviderStatus["action"], string> = {
  GasSponsor: "Gas sponsor",
  OnchainNotifier: "Deposit notifier",
  CrossChainCheckout: "Pay from any chain",
};

export const providerNames: Partial<
  Record<ProviderStatus["provider"], string>
> = { NearIntents: "NEAR Intents" };
