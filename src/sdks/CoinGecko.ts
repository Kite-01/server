import { parseUnits } from "viem";
import { AppError } from "../shared/errors";
import { KeyVars } from "../shared/constants";
import { common } from "../shared/common";
import { Http } from "./Http";

export class CoinGecko {
  static Decimals = 8;

  getUsdPrice = async (options: SdkOptions, coinId: string) => {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Accept: "application/json",
    };

    const apiKey = common.getVar(options, KeyVars.CoinGeckoApiKey);
    if (apiKey) {
      headers["x-cg-demo-api-key"] = apiKey;
    }

    const response = await new Http(
      "https://api.coingecko.com/api/v3",
      headers,
    ).get<Record<string, { usd?: unknown }>>(
      `/simple/price?ids=${encodeURIComponent(coinId)}&vs_currencies=usd`,
    );

    const price = response.isOk ? response.data?.[coinId]?.usd : undefined;

    if (typeof price !== "number" || !Number.isFinite(price) || price <= 0) {
      throw new AppError(
        `CoinGecko cannot price ${coinId} in USD at the moment`,
      );
    }

    return {
      answer: parseUnits(price.toFixed(CoinGecko.Decimals), CoinGecko.Decimals),
      decimals: CoinGecko.Decimals,
    };
  };
}
