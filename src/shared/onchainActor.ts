import { OnchainActor } from "../sdks/interfaces/OnchainActor";
import { StellarActor } from "../sdks/StellarActor";
import { ChainType } from "./constants";
import { EvmActor } from "../sdks/EvmActor";
import { GnoActor } from "../sdks/GnoActor";

export const OnchainActorMap = {
  [ChainType.Evm]: new EvmActor(),
  [ChainType.Stellar]: new StellarActor(),
  [ChainType.Gno]: new GnoActor(),
};

export const getOnchainActor = <T = OnchainActor>(chainType: ChainType) => {
  return OnchainActorMap[chainType] as T;
};

export const getStellarActor = () => OnchainActorMap[ChainType.Stellar];

export const getGnoActor = () => OnchainActorMap[ChainType.Gno];
