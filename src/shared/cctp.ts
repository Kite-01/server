import { type Hex, getAddress, pad, toHex, zeroAddress, zeroHash } from "viem";
import { ChainType, SettlementReason } from "./constants";
import { Chains, type CCTPContracts } from "./chains/registry";
import { StrKey } from "@stellar/stellar-sdk";
import { common } from "./common";

export const CctpStandardFinality = 2000;

export type CCTPLeg = {
  tokenMessenger: string;
  destinationDomain: number;
  mintRecipient: Hex;
  destinationCaller: Hex;
  hookData: Hex;
  maxFee: bigint;
  minFinalityThreshold: number;
};

export const NoCCTPLeg: CCTPLeg = {
  tokenMessenger: zeroAddress,
  destinationDomain: 0,
  mintRecipient: zeroHash,
  destinationCaller: zeroHash,
  hookData: "0x",
  maxFee: 0n,
  minFinalityThreshold: 0,
};

export const CCTPRoute = (caip2Id: Caip2Id) => {
  const chain = Chains[caip2Id];
  const domain = (chain?.descriptors?.CCTP as { domain: number } | undefined)
    ?.domain;

  if (domain === undefined) {
    return null;
  }

  const contracts = (chain.contracts as { CCTP?: CCTPContracts }).CCTP;
  if (!contracts) {
    return null;
  }

  return {
    domain,
    type: chain.type,
    ...(contracts as CCTPContracts & {
      forwarder?: string;
    }),
  };
};

export const noPayoutReason = (
  caip2Id: Caip2Id,
  settlementTokenAddress?: string | null,
) => {
  const route = CCTPRoute(caip2Id);
  if (!route) {
    return SettlementReason.NoCctpRoute;
  }

  if (
    settlementTokenAddress &&
    !common.isSameAddress(settlementTokenAddress, route.usdc)
  ) {
    return SettlementReason.SettlementTokenNotUsdc;
  }

  return null;
};

export const CCTPPayout = (
  caip2Id: Caip2Id,
  settlementTokenAddress?: string | null,
) => {
  return noPayoutReason(caip2Id, settlementTokenAddress) === null;
};

export const forwarderHookData = (recipient: string): Hex => {
  const strkey = Buffer.from(recipient, "utf8");

  const head = Buffer.alloc(32);
  head.writeUInt32BE(strkey.length, 28);

  return toHex(Buffer.concat([head, strkey]));
};

export const buildCCTPLeg = (input: {
  source: Caip2Id;
  payout: {
    caip2Id: Caip2Id;
    address: string;
  };
  maxFee?: bigint;
}): CCTPLeg => {
  const source = CCTPRoute(input.source);
  const destination = CCTPRoute(input.payout.caip2Id);
  if (!source || !destination) {
    throw new Error(
      `No CCTP route from ${input.source} to ${input.payout.caip2Id}`,
    );
  }

  const base = {
    tokenMessenger: source.tokenMessenger,
    destinationDomain: destination.domain,
    maxFee: input.maxFee ?? 0n,
    minFinalityThreshold: CctpStandardFinality,
  };

  if (destination.type === ChainType.Stellar) {
    const forwarder = toHex(StrKey.decodeContract(destination.forwarder!));
    return {
      ...base,
      mintRecipient: forwarder,
      destinationCaller: forwarder,
      hookData: forwarderHookData(input.payout.address),
    };
  }

  return {
    ...base,
    mintRecipient: pad(getAddress(input.payout.address)).toLowerCase() as Hex,
    destinationCaller: zeroHash,
    hookData: "0x",
  };
};
