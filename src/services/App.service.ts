import {
  paginate,
  searchPattern,
  type WithPageInput,
} from "../shared/pagination";
import {
  x402AccessService,
  x402Errors,
  chainName,
  chainStatusOf,
} from "./x402Access.service";
import {
  ChainStatus,
  RecordStatus,
  WebhookCategory,
} from "../shared/constants";
import { and, asc, eq, isNull, desc, count, ilike, inArray } from "drizzle-orm";
import { app, appChain, appX402Chain, chain as chainTable } from "../db/schema";
import { AppError, HttpError, NotFoundError } from "../shared/errors";
import { whyCantReceive } from "../shared/recipients";
import { IntentsService } from "./Intents.service";
import { ChainService } from "./Chain.service";
import { EventService } from "./Event.service";
import { CCTPPayout } from "../shared/cctp";
import { getChain } from "../shared/chains";
import { common } from "../shared/common";
import { db } from "../db";

type PayoutInput = {
  payoutChainId?: string | null;
  payoutAddress?: string | null;
};

type IntentsInput = {
  nearIntentsChainId?: string | null;
  nearIntentsAppPaysFee?: boolean;
};

type AppRow = typeof app.$inferSelect & {
  x402Chains: {
    chainId: string;
  }[];
};

const appChainColumns = {
  chainId: appChain.chainId,
  address: appChain.address,
  x402Enabled: appChain.x402Enabled,
  createdAt: appChain.createdAt,
  updatedAt: appChain.updatedAt,
};

export class AppService {
  private toApp = (row: AppRow) => {
    return {
      ...row,
      x402Chains: row.x402Chains.map((item) => item.chainId),
    };
  };

  private withX402Chains = {
    x402Chains: {
      columns: {
        chainId: true,
      },
    },
  } as const;

  private reload = async (appId: string, includeDeleted = false) => {
    const row = await db.query.app.findFirst({
      where: includeDeleted
        ? eq(app.id, appId)
        : and(eq(app.id, appId), isNull(app.deletedAt)),
      with: this.withX402Chains,
    });

    return row ? this.toApp(row) : undefined;
  };

  private payoutValues = async (input: PayoutInput) => {
    const { payoutChainId, payoutAddress } = input;

    if (payoutChainId === undefined && payoutAddress === undefined) {
      return {};
    }

    if ((payoutChainId == null) !== (payoutAddress == null)) {
      throw new AppError("Set payoutChainId and payoutAddress together");
    }

    if (payoutChainId == null || payoutAddress == null) {
      return {
        payoutChainId: null,
        payoutAddress: null,
      };
    }

    const chain = await new ChainService().getChainById(payoutChainId);
    if (!chain) throw new NotFoundError("chain", payoutChainId);

    const { type: chainType, name } = getChain(chain.caip2Id);

    if (chainStatusOf(chain) !== ChainStatus.Live || !chain.config) {
      throw new AppError(`${name} isn't live on Kite`);
    }

    if (!CCTPPayout(chain.caip2Id, chain.config.settlementToken.address)) {
      throw new AppError(`Kite can't pay out to ${name}`);
    }

    if (!common.isValidAddress(chainType, payoutAddress)) {
      throw new AppError(`The address is not a valid address on ${name}`);
    }

    const address = common.normalizeAddressFor(chainType, payoutAddress);
    const reason = await whyCantReceive({
      caip2Id: chain.caip2Id,
      address,
      token: chain.config.settlementToken,
      rpcUrls: chain.config.rpcUrls ?? [],
    });
    if (reason)
      throw new AppError(`This address can't receive USDC: ${reason}`);

    return { payoutChainId, payoutAddress: address };
  };

  createApp = async (
    input: Omit<
      typeof app.$inferInsert,
      "x402Enabled" | "deletedAt" | "payoutChainId" | "payoutAddress"
    > &
      PayoutInput,
  ) => {
    const { payoutChainId, payoutAddress, ...rest } = input;

    const payout = await this.payoutValues({ payoutChainId, payoutAddress });
    const [row] = await db
      .insert(app)
      .values({
        ...rest,
        ...payout,
      })
      .returning();

    await new EventService().systemEvent(
      WebhookCategory.App,
      RecordStatus.Created,
      { appId: row.id, name: row.name },
    );

    return {
      ...row,
      x402Chains: [] as string[],
    };
  };

  updateApp = async (
    appId: string,
    update: Partial<
      Pick<
        typeof app.$inferInsert,
        | "name"
        | "icon"
        | "websiteUrl"
        | "termsOfServiceUrl"
        | "privacyPolicyUrl"
      >
    > &
      PayoutInput &
      IntentsInput,
  ) => {
    const { payoutChainId, payoutAddress, nearIntentsChainId, ...rest } =
      update;

    const payout = await this.payoutValues({
      payoutChainId,
      payoutAddress,
    });

    if (nearIntentsChainId) {
      const reason = await new IntentsService().whyOff(
        appId,
        nearIntentsChainId,
      );

      if (reason) {
        throw new HttpError(422, "ValidationError", reason);
      }
    }

    const [row] = await db
      .update(app)
      .set({ ...rest, ...payout, nearIntentsChainId })
      .where(and(eq(app.id, appId), isNull(app.deletedAt)))
      .returning({ id: app.id });

    return row ? this.reload(row.id) : undefined;
  };

  setX402 = async (appId: string, enabled: boolean) => {
    const [row] = await db
      .update(app)
      .set({ x402Enabled: enabled })
      .where(and(eq(app.id, appId), isNull(app.deletedAt)))
      .returning({ id: app.id });

    return row ? this.reload(row.id) : undefined;
  };

  allowX402Chain = async (appId: string, chainId: string) => {
    if (!(await this.getApp(appId))) throw new NotFoundError("app", appId);

    const chain = await new ChainService().getChainById(chainId);
    if (!chain) throw new NotFoundError("chain", chainId);

    await db
      .insert(appX402Chain)
      .values({ appId, chainId })
      .onConflictDoNothing();

    return (await this.reload(appId))!;
  };

  disallowX402Chain = async (appId: string, chainId: string) => {
    if (!(await this.getApp(appId))) throw new NotFoundError("app", appId);

    await db
      .delete(appX402Chain)
      .where(
        and(eq(appX402Chain.appId, appId), eq(appX402Chain.chainId, chainId)),
      );

    return (await this.reload(appId))!;
  };

  deleteApp = async (appId: string) => {
    const [row] = await db
      .update(app)
      .set({ deletedAt: new Date() })
      .where(and(eq(app.id, appId), isNull(app.deletedAt)))
      .returning({ id: app.id, name: app.name });

    if (row) {
      await new EventService().systemEvent(
        WebhookCategory.App,
        RecordStatus.Deleted,
        { appId: row.id, name: row.name },
      );
    }

    return row ? this.reload(row.id, true) : undefined;
  };

  doesAppExist = async (appId: string) => {
    const result = await db
      .select({ count: count() })
      .from(app)
      .where(eq(app.id, appId));

    return result[0].count > 0;
  };

  getApp = async (appId: string) => this.reload(appId);

  getApps = async (
    input: WithPageInput<{
      q?: string;
    }>,
  ) => {
    const where = and(
      isNull(app.deletedAt),
      input.q ? ilike(app.name, searchPattern(input.q)) : undefined,
    );

    return paginate(
      input,
      async (limit, offset) => {
        const rows = await db.query.app.findMany({
          where,
          orderBy: desc(app.createdAt),
          limit,
          offset,
          with: this.withX402Chains,
        });

        return rows.map((row) => this.toApp(row));
      },

      async () => {
        const [row] = await db
          .select({ value: count() })
          .from(app)
          .where(where);

        return row.value;
      },
    );
  };

  private withAllowed = async <T extends { chainId: string }>(
    appId: string,
    rows: T[],
  ) => {
    const [levels, payouts] = await Promise.all([
      new x402AccessService().getAppLevels(appId),
      this.CCTPPayoutOf(rows.map((row) => row.chainId)),
    ]);

    return rows.map((row) => ({
      ...row,
      x402Allowed: levels.app && levels.allowed.has(row.chainId),
      CCTPPayout: payouts.get(row.chainId) ?? false,
    }));
  };

  private CCTPPayoutOf = async (chainIds: string[]) => {
    if (!chainIds.length) {
      return new Map<string, boolean>();
    }

    const rows = await db.query.chain.findMany({
      where: inArray(chainTable.id, chainIds),
      columns: {
        id: true,
        caip2Id: true,
      },
      with: {
        config: {
          with: {
            settlementToken: true,
          },
        },
      },
    });

    return new Map(
      rows.map((row) => [
        row.id,
        CCTPPayout(row.caip2Id, row.config?.settlementToken.address),
      ]),
    );
  };

  getChains = async (appId: string) => {
    const rows = await db
      .select(appChainColumns)
      .from(appChain)
      .innerJoin(chainTable, eq(chainTable.id, appChain.chainId))
      .where(and(eq(appChain.appId, appId), isNull(chainTable.deletedAt)))
      .orderBy(asc(appChain.createdAt));

    return this.withAllowed(appId, rows);
  };

  setChainX402 = async (appId: string, chainId: string, enabled: boolean) => {
    const existing = await db.query.appChain.findFirst({
      where: and(eq(appChain.appId, appId), eq(appChain.chainId, chainId)),
      with: { chain: { columns: { caip2Id: true } } },
    });

    if (!existing) return undefined;

    if (enabled) {
      const levels = await new x402AccessService().getAppLevels(appId);
      const name = chainName(existing.chain.caip2Id);

      if (!levels.app) throw new HttpError(403, "Forbidden", x402Errors.app());
      if (!levels.allowed.has(chainId)) {
        throw new HttpError(403, "Forbidden", x402Errors.allowed(name));
      }
    }

    const [row] = await db
      .update(appChain)
      .set({ x402Enabled: enabled })
      .where(and(eq(appChain.appId, appId), eq(appChain.chainId, chainId)))
      .returning(appChainColumns);

    const [view] = await this.withAllowed(appId, [row]);
    return view;
  };

  getChainIds = async (appId: string) => {
    const rows = await this.getChains(appId);
    return new Set(rows.map((row) => row.chainId));
  };

  getChainAddress = async (appId: string, chainId: string) => {
    const row = await db.query.appChain.findFirst({
      where: and(eq(appChain.appId, appId), eq(appChain.chainId, chainId)),
      columns: { address: true },
    });

    return row?.address ?? null;
  };

  setChain = async (appId: string, chainId: string, address: string) => {
    const chain = await new ChainService().getChainById(chainId);
    if (!chain) throw new NotFoundError("chain", chainId);

    const { type: chainType, name } = getChain(chain.caip2Id);
    if (!common.isValidAddress(chainType, address)) {
      throw new AppError(`The address is not a valid address on ${name}`);
    }

    if (!chain.config) throw new AppError("This chain is not configured yet");

    const reason = await whyCantReceive({
      caip2Id: chain.caip2Id,
      address: common.normalizeAddressFor(chainType, address),
      token: chain.config.settlementToken,
      rpcUrls: chain.config.rpcUrls ?? [],
    });
    if (reason)
      throw new AppError(`This address can't receive settlements: ${reason}`);

    const normalized = common.normalizeAddressFor(chainType, address);
    const [row] = await db
      .insert(appChain)
      .values({ appId, chainId, address: normalized })
      .onConflictDoUpdate({
        target: [appChain.appId, appChain.chainId],
        set: { address: normalized, updatedAt: new Date() },
      })
      .returning(appChainColumns);

    const [view] = await this.withAllowed(appId, [row]);
    return view;
  };

  removeChain = async (appId: string, chainId: string) => {
    const [row] = await db
      .delete(appChain)
      .where(and(eq(appChain.appId, appId), eq(appChain.chainId, chainId)))
      .returning(appChainColumns);

    if (!row) {
      return undefined;
    }

    await db
      .update(app)
      .set({ nearIntentsChainId: null })
      .where(and(eq(app.id, appId), eq(app.nearIntentsChainId, chainId)));

    const [view] = await this.withAllowed(appId, [row]);
    return view;
  };
}
