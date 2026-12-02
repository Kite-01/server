import { and, eq, isNull } from "drizzle-orm";
import { app, appChain, appX402Chain, chain } from "../db/schema";
import { ChainStatus } from "../shared/constants";
import { HttpError } from "../shared/errors";
import { getChain, getSupportedChains } from "../shared/chains";
import { db } from "../db";

type ChainState = {
  caip2Id: string;
  isActive: boolean;
  deletedAt: Date | null;
  config: unknown;
};

export type x402Level = "chain" | "app" | "allowed" | "enabled";

export const chainName = (caip2Id: string) => {
  try {
    return getChain(caip2Id as Caip2Id).name;
  } catch {
    return caip2Id;
  }
};

// Deactivated also covers a chain that has never been Live; events tell the two apart
export const chainStatusOf = (row: ChainState | undefined) => {
  if (!row || row.deletedAt) return ChainStatus.Deleted;

  const inRegistry = getSupportedChains().some(
    (item) => item.caip2Id === row.caip2Id,
  );

  if (inRegistry && row.isActive && row.config) return ChainStatus.Live;
  return ChainStatus.Deactivated;
};

export const x402Errors = {
  chain: (name: string) => `Kite doesn't support x402 on ${name}`,
  app: () => "x402 isn't enabled for this app",
  allowed: (name: string) => `This app isn't allowed to accept x402 on ${name}`,
  enabled: (name: string) => `This app doesn't accept x402 on ${name}`,
};

export class x402AccessService {
  getChainLevel = async (chainId: string) => {
    const row = await db.query.chain.findFirst({
      where: eq(chain.id, chainId),
      with: { config: { columns: { x402Enabled: true } } },
    });

    return {
      row,
      on:
        !!row &&
        chainStatusOf(row) === ChainStatus.Live &&
        !!row.config?.x402Enabled,
    };
  };

  getAppLevels = async (appId: string) => {
    const [row, allowed, chains] = await Promise.all([
      db.query.app.findFirst({
        where: and(eq(app.id, appId), isNull(app.deletedAt)),
        columns: { x402Enabled: true },
      }),
      db
        .select({ chainId: appX402Chain.chainId })
        .from(appX402Chain)
        .where(eq(appX402Chain.appId, appId)),
      db
        .select({
          chainId: appChain.chainId,
          x402Enabled: appChain.x402Enabled,
        })
        .from(appChain)
        .where(eq(appChain.appId, appId)),
    ]);

    return {
      app: !!row?.x402Enabled,
      allowed: new Set(allowed.map((item) => item.chainId)),
      enabled: new Set(
        chains.filter((item) => item.x402Enabled).map((item) => item.chainId),
      ),
    };
  };

  // the first level that is off for this app and chain, with its error, or null when all four are on
  whyOff = async (
    appId: string | undefined,
    chainId: string,
  ): Promise<{ level: x402Level; message: string } | null> => {
    const level = await this.getChainLevel(chainId);
    const name = chainName(level.row?.caip2Id ?? chainId);

    if (!level.on) return { level: "chain", message: x402Errors.chain(name) };
    if (!appId) return null;

    const levels = await this.getAppLevels(appId);
    if (!levels.app) return { level: "app", message: x402Errors.app() };
    if (!levels.allowed.has(chainId)) {
      return { level: "allowed", message: x402Errors.allowed(name) };
    }

    if (!levels.enabled.has(chainId)) {
      return { level: "enabled", message: x402Errors.enabled(name) };
    }

    return null;
  };

  assert = async (appId: string | undefined, chainId: string) => {
    const off = await this.whyOff(appId, chainId);
    if (off) throw new HttpError(403, "Forbidden", off.message);
  };
}
