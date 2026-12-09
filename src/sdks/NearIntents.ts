import { ChainType, KeyVars, Provider } from "../shared/constants";
import { getSupportedChains, getChain } from "../shared/chains";
import { SdkRequestError } from "../shared/errors";
import { Blockchains } from "./NearIntentsChains";
import { BaseSdk } from "./interfaces/BaseSdk";
import { common } from "../shared/common";
import { Asset } from "@stellar/stellar-sdk";
import { icon } from "../shared/chains/registry";
import { Http } from "./Http";
import images from "./coingecko.json";

/** @see https://docs.near-intents.org/integration/distribution-channels/1click-api/about-1click-api */
const BaseUrl = "https://1click.chaindefuser.com/v0";

export type NearIntentsToken = {
  assetId: string;
  blockchain: string;
  symbol: string;
  decimals: number;
  price?: number;
  contractAddress?: string | null;
  coingeckoId?: string | null;
};

export type NearIntentsQuoteRequest = {
  dry: boolean;
  swapType: "EXACT_INPUT" | "EXACT_OUTPUT";
  slippageTolerance: number;
  originAsset: string;
  depositType: "ORIGIN_CHAIN";
  destinationAsset: string;
  amount: string;
  refundTo: string;
  refundType: "ORIGIN_CHAIN";
  recipient: string;
  recipientType: "DESTINATION_CHAIN";
  deadline: string;
  referral?: string;
};

export type NearIntentsQuote = {
  correlationId?: string;
  signature?: string;
  quote: {
    depositAddress?: string;
    amountIn: string;
    amountInFormatted: string;
    minAmountIn: string;
    amountOut: string;
    minAmountOut?: string;
    deadline?: string;
  };
};

export type NearIntentsStatus = {
  status:
    | "KNOWN_DEPOSIT_TX"
    | "PENDING_DEPOSIT"
    | "INCOMPLETE_DEPOSIT"
    | "PROCESSING"
    | "SUCCESS"
    | "REFUNDED"
    | "FAILED";
  swapDetails?: {
    refundReason?: string;
    originChainTxHashes?: { hash: string }[];
    destinationChainTxHashes?: { hash: string }[];
  };
};

export const FinalIntentsStatuses: NearIntentsStatus["status"][] = [
  "SUCCESS",
  "REFUNDED",
  "FAILED",
];

export class NearIntents implements BaseSdk {
  private failure = (url: string, response: HttpResponse) => {
    const message = (response.data as { message?: unknown } | undefined)
      ?.message;

    return new SdkRequestError(
      Provider.NearIntents,
      url,
      response,
      typeof message === "string" ? message : undefined,
    );
  };

  getClient = (options: SdkOptions) => {
    return new Http(BaseUrl, {
      "Content-Type": "application/json",
      Accept: "application/json",
      "X-API-Key": common.requireVar(options, KeyVars.NearIntentsApiKey),
    });
  };

  getTokens = async (options: SdkOptions) => {
    const url = "/tokens";
    const response = await this.getClient(options).get<NearIntentsToken[]>(url);
    if (!response.isOk || !Array.isArray(response.data)) {
      throw this.failure(url, response);
    }

    return response.data;
  };

  getTokensWithIcons = async (
    options: SdkOptions,
    icons: Partial<Record<Caip2Id, string>> = {},
  ) => {
    const list = await this.getTokens(options);
    const logo = (id?: string | null) => {
      return (images as Record<string, string>)[id ?? ""] ?? null;
    };

    const kite = new Map(
      getSupportedChains().flatMap((chain) => {
        const code = chain.descriptors?.[Provider.NearIntents];
        return typeof code === "string" && !chain.testnet
          ? [[code, icons[chain.caip2Id] ?? chain.icon] as const]
          : [];
      }),
    );

    return list.flatMap((token) => {
      const chain = Blockchains[token.blockchain];
      if (!chain) {
        return [];
      }

      return {
        assetId: token.assetId,
        symbol: token.symbol,
        decimals: token.decimals,
        price: token.price ?? null,
        icon: logo(token.coingeckoId),
        chain: {
          id: token.blockchain,
          name: chain.name,
          icon:
            kite.get(token.blockchain) ??
            chain.icon ??
            (chain.trustWallet ? icon(chain.trustWallet) : null) ??
            logo(chain.coingecko),
        },
      };
    });
  };

  getAssetId = async (
    caip2Id: Caip2Id,
    tokenAddress: string,
    options: SdkOptions,
  ) => {
    const chain = getChain(caip2Id);
    const blockchain = chain.descriptors?.[Provider.NearIntents];

    if (
      typeof blockchain !== "string" ||
      common.isZeroAddress(tokenAddress) ||
      chain.testnet
    ) {
      return null;
    }

    const contractOf = (item: NearIntentsToken) => {
      if (chain.type !== ChainType.Stellar) {
        return item.contractAddress;
      }

      const asset = item.contractAddress
        ? new Asset(item.symbol, item.contractAddress)
        : item.symbol === chain.nativeCurrency.symbol
          ? Asset.native()
          : null;

      return asset?.contractId(chain.networkPassphrase);
    };

    const list = await this.getTokens(options);
    const match = list.find(
      (item) =>
        item.blockchain === blockchain &&
        common.isSameAddress(contractOf(item), tokenAddress),
    );

    return match?.assetId ?? null;
  };

  quote = async (input: NearIntentsQuoteRequest, options: SdkOptions) => {
    const url = "/quote";
    const response = await this.getClient(options).post<NearIntentsQuote>(
      url,
      input,
    );

    if (!response.isOk || !response.data?.quote?.depositAddress) {
      throw this.failure(url, response);
    }

    return response.data;
  };

  getStatus = async (depositAddress: string, options: SdkOptions) => {
    const url = `/status?depositAddress=${encodeURIComponent(depositAddress)}`;
    const response = await this.getClient(options).get<NearIntentsStatus>(url);
    if (!response.isOk || !response.data?.status) {
      throw this.failure(url, response);
    }

    return response.data;
  };
}
