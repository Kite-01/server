import {
  evmWallet,
  gnoWallet,
  stellarWallet,
  submit,
  type Adena,
  type Wallet as Payer,
} from "@kite-01/paywall/wallets";
import { decodePaymentRequiredHeader } from "@x402/core/http";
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
 * Pays the link's x402 offer on this chain, as an agent would: the payer
 * signs, and Kite settles it at once, paying the gas.
 */
export const payWithX402 = async (options: {
  linkId: string;
  network: string;
  payer: Payer;
  progress: (label: string) => void;
}) => {
  const url = `/pay/${options.linkId}`;

  options.progress("Preparing payment…");
  const offered = await fetch(url, { headers: { accept: "application/json" } });
  const header = offered.headers.get("PAYMENT-REQUIRED");
  if (offered.status !== 402 || !header) {
    throw new Error("This link isn't taking x402 payments right now");
  }

  const required = decodePaymentRequiredHeader(header);
  const accepted = required.accepts.find(
    (offer) => offer.network === options.network,
  );
  if (!accepted) {
    throw new Error("This link doesn't take x402 payments on this chain");
  }

  options.progress("Confirm in your wallet…");
  const payload = await options.payer.pay(accepted);

  // every answer names the transfer, settled or still settling
  let transferId: string | null = null;
  const result = await submit({
    url,
    required,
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
