import {
  evmWallet,
  gnoWallet,
  stellarWallet,
  type Adena,
  type Wallet as Payer,
} from "@kite-01/paywall/wallets";
import type { PaymentRequirements } from "@x402/core/types";
import type { CheckoutX402Offer } from "@/api";
import { checkoutSettleX402 } from "@/api/sdk.gen";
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
 * Pays the link's x402 offer on the chosen chain: the payer signs, and Kite
 * settles it at once, paying the gas.
 */
export const payWithX402 = async (options: {
  linkId: string;
  requirements: CheckoutX402Offer["requirements"];
  payer: Payer;
  progress: (label: string) => void;
}) => {
  options.progress("Confirm in your wallet…");
  const payload = await options.payer.pay(
    options.requirements as PaymentRequirements,
  );

  options.progress("Settling…");
  const { data } = await checkoutSettleX402({
    path: { id: options.linkId },
    body: {
      payment: {
        x402Version: 2,
        accepted: options.requirements,
        payload,
      },
    },
  });

  return {
    transferId: data.transferId,
    txHash: data.transaction || undefined,
  };
};
