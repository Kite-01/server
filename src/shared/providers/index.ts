import {
  AppError,
  ProviderNotConfiguredForActionError,
  ProviderYetToBeConfiguredError,
} from "../errors";
import { Provider, ProviderAction } from "../constants";
import { ProviderKeyVars } from "./registry";
import { NearIntents } from "../../sdks/NearIntents";
import { QuickNode } from "../../sdks/QuickNode";
import { CoinGecko } from "../../sdks/CoinGecko";
import { Thirdweb } from "../../sdks/Thirdweb";
import { Alchemy } from "../../sdks/Alchemy";

export const ProvidersMap = {
  [Provider.Alchemy]: new Alchemy(),
  [Provider.QuickNode]: new QuickNode(),
  [Provider.Thirdweb]: new Thirdweb(),
  [Provider.TrustWallet]: null,
  [Provider.NearIntents]: new NearIntents(),
  [Provider.CoinGecko]: new CoinGecko(),
};

export const getProvider = <T>(provider: Provider) =>
  ProvidersMap[provider] as T;

export const runProviderMethod = async <
  T extends object,
  M extends keyof T,
  R = T[M] extends (...args: any[]) => infer ReturnType
    ? Awaited<ReturnType>
    : T[M],
>(
  providers: Provider[],
  method: M,
  ...args: T[M] extends (...args: infer A) => any ? A : never
): Promise<R> => {
  let error_: unknown;

  for (const provider of providers) {
    const fn = getProvider<T>(provider)[method];
    if (typeof fn !== "function") {
      return fn as R;
    }

    try {
      return (await fn(...args)) as R;
    } catch (e) {
      error_ = e;
    }
  }

  throw (
    error_ ??
    new AppError(
      `No provider returned a valid response for method "${String(method)}"`,
    )
  );
};

export const missingProviderKeys = (
  provider: Provider,
  action: ProviderAction,
  variables: SdkOptions["variables"],
) => {
  const configuredVars = ProviderKeyVars[provider]?.[action];
  if (!configuredVars) {
    throw new ProviderNotConfiguredForActionError(provider, action);
  }

  return configuredVars
    .filter((item) => item.required && !variables[item.key])
    .map((item) => item.key);
};

export const isProviderConfiguredForAction = (
  provider: Provider,
  action: ProviderAction,
  options: SdkOptions,
) => {
  if (missingProviderKeys(provider, action, options.variables).length) {
    throw new ProviderYetToBeConfiguredError(provider, action);
  }
};
