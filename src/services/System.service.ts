import { getOnchainActor } from "../shared/onchainActor";
import { NearNativeToken } from "../shared/nearAccount";
import { GnoNativeToken } from "../shared/gnoAddress";
import { ChainService } from "./Chain.service";
import { zeroAddress } from "viem";
import { ChainType } from "../shared/constants";
import { getChain } from "../shared/chains";
import { version } from "../../package.json";

export class SystemService {
  getGas = async () => {
    const chains = await new ChainService().getChains();
    const config = {
      [ChainType.Near]: 10n ** 24n,
      [ChainType.Stellar]: 5n * 10n ** 7n,
      [ChainType.Gno]: 5n * 10n ** 6n,
      [ChainType.Evm]: 1_500_000n,
    };

    return Promise.all(
      chains
        .filter((chain) => chain.isActive && chain.config)
        .map(async (chain) => {
          const registry = getChain(chain.caip2Id);
          const actor = getOnchainActor(registry.type);
          const address = actor.getAddress();
          const sponsored =
            registry.type === ChainType.Evm &&
            !!chain.config?.gasSponsorProviders.length;

          const native =
            registry.type === ChainType.Evm
              ? zeroAddress
              : registry.type === ChainType.Near
                ? NearNativeToken
                : registry.type === ChainType.Stellar
                  ? registry.contracts.nativeToken
                  : registry.type === ChainType.Gno
                    ? GnoNativeToken
                    : null;

          let low = false;
          let balance: bigint | null = null;

          if (native) {
            let floor = config[registry.type];

            try {
              balance = await actor.getBalance(chain.caip2Id, native, address);

              if (registry.type === ChainType.Evm) {
                const gasPrice = await getOnchainActor(ChainType.Evm)
                  .publicClient(chain.caip2Id)
                  .then((client) => client.getGasPrice());

                floor *= gasPrice;
              }

              low = !sponsored && balance < floor;
            } catch {
              // an unreachable RPC says nothing about the balance
            }
          }

          return {
            chainId: chain.id,
            caip2Id: chain.caip2Id,
            address,
            balance: balance?.toString() ?? null,
            symbol: registry.nativeCurrency.symbol,
            decimals: registry.nativeCurrency.decimals,
            sponsored,
            low,
          };
        }),
    );
  };

  getInfo = async () => {
    const chains = await new ChainService().getChains();
    const addressUrl = (explorer: string, address: string) => {
      const [base, query] = explorer.split("?");
      return /gnoscan\.io/.test(base)
        ? `${base}/account/${address}${query ? `?${query}` : ""}`
        : `${explorer}/address/${address}`;
    };

    return {
      version,
      operators: Object.values(ChainType).map((chainType) => ({
        chainType,
        address: getOnchainActor(chainType).getAddress(),
      })),
      chains: chains.map((chain) => {
        const registry = getChain(chain.caip2Id);
        const operatorAddress = getOnchainActor(registry.type).getAddress();
        return {
          id: chain.id,
          caip2Id: chain.caip2Id,
          name: registry.name,
          isActive: chain.isActive,
          isConfigured: !!chain.config,
          operatorAddress,
          explorerUrl: registry.blockExplorer
            ? addressUrl(registry.blockExplorer.url, operatorAddress)
            : null,
        };
      }),
    };
  };
}
