import {
  paginate,
  searchPattern,
  type WithPageInput,
} from "../shared/pagination";
import { and, eq, isNull, or, desc, count, ilike } from "drizzle-orm";
import { AppError, NotFoundError } from "../shared/errors";
import {
  FeeType,
  QuoteChannel,
  RecordStatus,
  WebhookCategory,
} from "../shared/constants";
import { EventService } from "./Event.service";
import { whyCantReceive } from "../shared/recipients";
import { chain, fee } from "../db/schema";
import { getChain } from "../shared/chains";
import { common } from "../shared/common";
import { db } from "../db";

type Scalar = string | number | boolean;

type EqIn<T> = {
  _eq?: T;
  _in?: T[];
};

type FeeMatchContext = {
  customer: Maybe<{
    id: string;
    traits: Maybe<Record<string, unknown>>;
  }>;
  sourceAmount: bigint;
  sourceToken: {
    address: string;
  };
  targetToken: {
    address: string;
  };
  channel: QuoteChannel;
};

export class FeeService {
  private assertFeeAddress = async (
    chainId: string,
    feeAddress: string | null | undefined,
  ) => {
    if (!feeAddress) return feeAddress;

    const row = await db.query.chain.findFirst({
      where: eq(chain.id, chainId),
      columns: { caip2Id: true },
      with: { config: { with: { settlementToken: true } } },
    });
    if (!row) throw new NotFoundError("chain", chainId);

    const { type, name } = getChain(row.caip2Id);
    if (!common.isValidAddress(type, feeAddress)) {
      throw new AppError(`The fee address is not a valid address on ${name}`);
    }

    const normalized = common.normalizeAddressFor(type, feeAddress);
    if (row.config) {
      const reason = await whyCantReceive({
        caip2Id: row.caip2Id,
        address: normalized,
        token: row.config.settlementToken,
        rpcUrls: row.config.rpcUrls ?? [],
      });

      if (reason) {
        throw new AppError(`This address can't receive fees: ${reason}`);
      }
    }

    return normalized;
  };

  createFee = async (input: typeof fee.$inferInsert) => {
    const feeAddress = await this.assertFeeAddress(
      input.chainId,
      input.feeAddress,
    );
    const [row] = await db
      .insert(fee)
      .values({ ...input, feeAddress })
      .returning();

    await this.announce(RecordStatus.Created, row);
    return row;
  };

  private announce = (
    status: RecordStatus,
    row: typeof fee.$inferSelect | undefined,
  ) => {
    if (!row) return;
    return new EventService().systemEvent(WebhookCategory.Fee, status, row);
  };

  private ownedBy = (appId: string | null) => {
    return appId === null ? isNull(fee.appId) : eq(fee.appId, appId);
  };

  getFees = async (
    input: WithPageInput<{
      appId: string | null;
      chainId?: string;
      q?: string;
    }>,
  ) => {
    const where = and(
      input.q ? ilike(fee.label, searchPattern(input.q)) : undefined,
      input.appId === null
        ? isNull(fee.appId)
        : or(eq(fee.appId, input.appId), isNull(fee.appId)),
      input.chainId ? eq(fee.chainId, input.chainId) : undefined,
    );

    return paginate(
      input,
      (limit, offset) => {
        return db.query.fee.findMany({
          where,
          orderBy: desc(fee.createdAt),
          limit,
          offset,
          with: { chain: true },
        });
      },
      async () => {
        const [row] = await db
          .select({ value: count() })
          .from(fee)
          .where(where);

        return row.value;
      },
    );
  };

  getFeesByChainId = async (appId: string, chainId: string) => {
    return db.query.fee.findMany({
      with: { chain: true },
      where: and(
        eq(fee.chainId, chainId),
        or(eq(fee.appId, appId), isNull(fee.appId)),
      ),
    });
  };

  getFee = async (appId: string | null, feeId: string) => {
    return db.query.fee.findFirst({
      where: and(
        eq(fee.id, feeId),
        appId === null
          ? isNull(fee.appId)
          : or(eq(fee.appId, appId), isNull(fee.appId)),
      ),
      with: { chain: true },
    });
  };

  updateFee = async (
    appId: string | null,
    feeId: string,
    input: Partial<Omit<typeof fee.$inferInsert, "appId">>,
  ) => {
    if (input.feeAddress) {
      const existing = await db.query.fee.findFirst({
        where: and(eq(fee.id, feeId), this.ownedBy(appId)),
        columns: { chainId: true },
      });

      if (!existing) return undefined;

      input = {
        ...input,
        feeAddress: await this.assertFeeAddress(
          input.chainId ?? existing.chainId,
          input.feeAddress,
        ),
      };
    }

    const [row] = await db
      .update(fee)
      .set(input)
      .where(and(eq(fee.id, feeId), this.ownedBy(appId)))
      .returning();

    await this.announce(RecordStatus.Updated, row);
    return row;
  };

  deleteFee = async (appId: string | null, feeId: string) => {
    const [row] = await db
      .delete(fee)
      .where(and(eq(fee.id, feeId), this.ownedBy(appId)))
      .returning();

    await this.announce(RecordStatus.Deleted, row);
    return row;
  };

  matchesCondition = (condition: Record<string, any>, ctx: FeeMatchContext) => {
    const matchAmount = (
      filter: Record<string, string | undefined>,
      actual: bigint,
    ) => {
      const AmountOps: Record<string, (a: bigint, b: bigint) => boolean> = {
        _eq: (a, b) => a === b,
        _gt: (a, b) => a > b,
        _gte: (a, b) => a >= b,
        _lt: (a, b) => a < b,
        _lte: (a, b) => a <= b,
      };

      return Object.entries(filter).every(([op, raw]) => {
        if (raw === undefined) {
          return true;
        }

        const cmp = AmountOps[op];
        return cmp ? cmp(actual, BigInt(raw)) : false;
      });
    };

    const getPath = (obj: unknown, path: string[]) => {
      return path.reduce<unknown>(
        (acc, key) =>
          acc && typeof acc === "object"
            ? (acc as Record<string, unknown>)[key]
            : undefined,
        obj,
      );
    };

    const matchEqIn = <T>(
      actual: T | undefined,
      filter: EqIn<T>,
      same: (a: T, b: T) => boolean = (a, b) => a === b,
    ): boolean => {
      if (actual === undefined) {
        return false;
      }

      const keys = Object.keys(filter);

      if (keys.some((k) => k !== "_eq" && k !== "_in")) {
        // unknown op
        return false;
      }

      if (filter._eq !== undefined && !same(actual, filter._eq)) {
        return false;
      }

      if (
        filter._in !== undefined &&
        !filter._in.some((v) => same(actual, v))
      ) {
        return false;
      }

      return true;
    };

    const matchCustomer = (
      filter: Record<string, EqIn<Scalar>>,
      customer: FeeMatchContext["customer"],
    ) => {
      if (!customer) {
        return false;
      }

      return Object.entries(filter).every(([key, f]) => {
        if (!f) {
          return true;
        }

        const actual =
          key === "id"
            ? customer.id
            : key.startsWith("traits.")
              ? getPath(customer.traits, key.slice("traits.".length).split("."))
              : undefined;

        return matchEqIn(actual as Scalar | undefined, f);
      });
    };

    const matchCurrency = (
      filter: Record<string, EqIn<string>>,
      tokenAddress: string,
    ) => {
      return Object.entries(filter).every(([key, f]) => {
        if (!f) return true;
        switch (key) {
          case "contractAddress":
            return matchEqIn(
              tokenAddress,
              f,
              (a, b) => a.toLowerCase() === b.toLowerCase(),
            );

          default:
            return false;
        }
      });
    };

    if (
      condition.customer &&
      !matchCustomer(condition.customer, ctx.customer)
    ) {
      return false;
    }

    if (
      condition.sourceCurrency &&
      !matchCurrency(condition.sourceCurrency, ctx.sourceToken.address)
    ) {
      return false;
    }

    if (
      condition.sourceAmount &&
      !matchAmount(condition.sourceAmount, ctx.sourceAmount)
    ) {
      return false;
    }

    if (
      condition.channel &&
      !matchEqIn<string>(ctx.channel, condition.channel)
    ) {
      return false;
    }

    if (
      condition.targetCurrency &&
      !matchCurrency(condition.targetCurrency, ctx.targetToken.address)
    ) {
      return false;
    }

    return true;
  };

  getMatchingFees = async (
    appId: string,
    chainId: string,
    ctx: FeeMatchContext,
  ) => {
    const fees = await this.getFeesByChainId(appId, chainId);
    return fees.filter((fee) => this.matchesCondition(fee.condition, ctx));
  };

  computeFeeAmount = (f: typeof fee.$inferSelect, base: bigint) => {
    let amount =
      f.type === FeeType.Variable
        ? common.ceilDiv(base * f.value, 10000n)
        : f.value;

    if (f.minAmountToCharge !== null && amount < f.minAmountToCharge)
      amount = f.minAmountToCharge;
    if (f.maxAmountToCharge !== null && amount > f.maxAmountToCharge)
      amount = f.maxAmountToCharge;

    return amount;
  };
}
