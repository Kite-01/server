import { getStellarActor } from "./onchainActor";
import { ChainType } from "./constants";
import { getChain } from "./chains";

export const whyCantReceive = async (input: {
  caip2Id: Caip2Id;
  address: string;
  token: {
    address: string;
    symbol: string;
  };
  rpcUrls?: string[];
}) => {
  const { caip2Id, address, token, rpcUrls } = input;
  const chain = getChain(caip2Id);

  if (chain.type === ChainType.Stellar) {
    const state = await getStellarActor().receivable(
      caip2Id,
      token.address,
      address,
      rpcUrls,
    );

    if (state === "unfunded")
      return `${address} isn't activated on ${chain.name}; fund it with XLM first`;
    if (state === "untrusted")
      return `${address} has no trustline for ${token.symbol} on ${chain.name}; add one first`;
  }

  return null;
};
