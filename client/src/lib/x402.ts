import {
  evmWallet,
  gnoWallet,
  stellarWallet,
  submit,
  type Adena,
  type Wallet as Payer,
} from "@kite-01/paywall/wallets";
import type { PaymentRequired } from "@x402/core/types";
import type { Address } from "viem";
import type { GnoWallet } from "./gno-wallet";
import type { NearWallet } from "./near-wallet";
import { signStellarAuthEntry, type StellarWallet } from "./stellar-wallet";
import { toViemChain, type CheckoutChain, type Wallet } from "./wallet";

type AnyWallet = Wallet | NearWallet | StellarWallet | GnoWallet;

/**
 * The connected wallet as an x402 payer, or null where a browser wallet
 * can't sign one: NEAR's wallets don't sign delegate actions.
 */
export const payerFor = (
  wallet: AnyWallet,
  account: string,
  chain: CheckoutChain,
): Payer | null => {
  if (!("kind" in wallet)) {
    return evmWallet({
      name: wallet.name,
      icon: wallet.icon,
      address: account as Address,
      provider: wallet.provider,
      chains: chain.chainId ? [toViemChain(chain)] : [],
    });
  }

  if (wallet.kind === "stellar") {
    return stellarWallet({
      name: wallet.name,
      address: wallet.address,
      signAuthEntry: (entry, options) =>
        signStellarAuthEntry(wallet, entry, options),
    });
  }

  const adena = (window as { adena?: Adena }).adena;
  if (wallet.kind === "gno" && adena) {
    return gnoWallet({ adena, address: wallet.address });
  }

  return null;
};

/**
 * Pays one of the page's offers as any x402 client would: the payer signs,
 * the page requests the link again with the payment, and Kite settles it at
 * once, paying the gas.
 */
export const payGasless = async (options: {
  required: PaymentRequired;
  network: string;
  payer: Payer;
  progress: (label: string) => void;
}) => {
  const accepted = options.required.accepts.find(
    (offer) => offer.network === options.network,
  );
  if (!accepted) throw new Error("This link doesn't take x402 on this chain");

  options.progress("Confirm in your wallet…");
  const payload = await options.payer.pay(accepted);

  // every answer names the transfer, settled or still settling
  let transferId: string | null = null;
  const result = await submit({
    // this page's own address, which is the link
    url: window.location.pathname,
    required: options.required,
    accepted,
    payload,
    fetch: async (input, init) => {
      options.progress("Settling…");
      const response = await fetch(input, init);
      transferId = response.headers.get("X-Kite-Transfer-Id") ?? transferId;
      return response;
    },
  });

  if (result.kind === "refused") {
    throw new Error(result.required.error ?? "The payment was refused");
  }

  if (result.kind === "failed" || !transferId) {
    throw new Error("The payment couldn't be settled. Try again.");
  }

  return {
    transferId: transferId as string,
    txHash: result.settlement?.transaction || undefined,
  };
};
