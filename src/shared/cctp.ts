import { StrKey } from "@stellar/stellar-sdk";
import { type Hex, getAddress, pad, toHex, zeroAddress, zeroHash } from "viem";
import { Chains, type CctpContracts } from "./chains/registry";
import { ChainType, SettlementReason } from "./constants";
import { common } from "./common";

export const CctpStandardFinality = 2000;

export type CctpLeg = {
  tokenMessenger: string;
  destinationDomain: number;
  mintRecipient: Hex;
  destinationCaller: Hex;
  hookData: Hex;
  maxFee: bigint;
  minFinalityThreshold: number;
};

export const NoCctpLeg: CctpLeg = {
  tokenMessenger: zeroAddress,
  destinationDomain: 0,
  mintRecipient: zeroHash,
  destinationCaller: zeroHash,
  hookData: "0x",
  maxFee: 0n,
  minFinalityThreshold: 0,
};

export const cctpRoute = (caip2Id: Caip2Id) => {
  const chain = Chains[caip2Id];
  const domain = (chain?.descriptors?.CCTP as { domain: number } | undefined)
    ?.domain;
  if (domain === undefined) return null;

  const contracts = (chain.contracts as { CCTP?: CctpContracts }).CCTP;
  if (!contracts) return null;

  return {
    domain,
    type: chain.type,
    ...(contracts as CctpContracts & { forwarder?: string }),
  };
};

// the one rule for whether a chain pays out: a CCTP route, settling in its native USDC
export const noPayoutReason = (
  caip2Id: Caip2Id,
  settlementTokenAddress?: string | null,
) => {
  const route = cctpRoute(caip2Id);
  if (!route) return SettlementReason.NoCctpRoute;
  if (
    settlementTokenAddress &&
    !common.isSameAddress(settlementTokenAddress, route.usdc)
  ) {
    return SettlementReason.SettlementTokenNotUsdc;
  }
  return null;
};

export const cctpPayout = (
  caip2Id: Caip2Id,
  settlementTokenAddress?: string | null,
) => noPayoutReason(caip2Id, settlementTokenAddress) === null;

// Circle's Stellar CctpForwarder: 24 zero bytes, u32 version 0, u32 length, the strkey
export const forwarderHookData = (recipient: string): Hex => {
  const strkey = Buffer.from(recipient, "utf8");
  const head = Buffer.alloc(32);
  head.writeUInt32BE(strkey.length, 28);
  return toHex(Buffer.concat([head, strkey]));
};

const stellarBytes32 = (contract: string) =>
  toHex(StrKey.decodeContract(contract));

export const buildCctpLeg = (input: {
  source: Caip2Id;
  payout: { caip2Id: Caip2Id; address: string };
  maxFee?: bigint;
}): CctpLeg => {
  const source = cctpRoute(input.source);
  const destination = cctpRoute(input.payout.caip2Id);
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
    const forwarder = stellarBytes32(destination.forwarder!);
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
