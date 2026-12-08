import {
  getProvider,
  isProviderConfiguredForAction,
} from "../shared/providers";
import {
  getNearActor,
  getOnchainActor,
  getStellarActor,
  getGnoActor,
} from "../shared/onchainActor";
import {
  ChainStatus,
  ChainType,
  ProviderAction,
  WebhookCategory,
} from "../shared/constants";
import { type Address, isAddress, keccak256, toHex } from "viem";
import { CCTPPayout, CCTPRoute, noPayoutReason } from "../shared/cctp";
import { chain, chainConfig, event, token } from "../db/schema";
import { and, eq, inArray, isNull, desc } from "drizzle-orm";
import { getChain, getSupportedChains } from "../shared/chains";
import { Address as StellarAddress } from "@stellar/stellar-sdk";
import { AppError, NotFoundError } from "../shared/errors";
import { db, dbWithTransaction } from "../db";
import { KiteFactory__factory } from "@kite-01/contracts/typechain/factories/contracts/KiteFactory__factory.js";
import { type OnchainNotifier } from "../sdks/interfaces/OnchainNotifier";
import { isStellarContract } from "../shared/stellarAddress";
import { isNearAccountId } from "../shared/kiteNearContract";
import { chainStatusOf } from "./x402Access.service";
import { isGnoRealm } from "../shared/gnoAddress";
import { Scheduler } from "../shared/scheduler";
import { KvService } from "./Kv.service";
import { Chains } from "../shared/chains/registry";
import { common } from "../shared/common";
import { omit } from "lodash";

export class ChainService {
  private supportedCaip2Ids = () => {
    return inArray(
      chain.caip2Id,
      getSupportedChains().map((item) => item.caip2Id),
    );
  };

  createChain = async (input: typeof chain.$inferInsert) => {
    getChain(input.caip2Id); // to be sure chain is supported

    const [row] = await db.insert(chain).values(input).returning();
    return row;
  };

  updateChainActiveStatus = async (chainId: string, isActive: boolean) => {
    const [row] = await this.track(chainId, () => {
      return db
        .update(chain)
        .set({ isActive })
        .where(and(eq(chain.id, chainId), isNull(chain.deletedAt)))
        .returning();
    });

    return row;
  };

  // null goes back to the registry's icon
  setChainIcon = async (chainId: string, icon: string | null) => {
    const [row] = await db
      .update(chain)
      .set({ icon })
      .where(and(eq(chain.id, chainId), isNull(chain.deletedAt)))
      .returning();

    return row;
  };

  setChainX402 = async (chainId: string, x402Enabled: boolean) => {
    const [row] = await db
      .update(chainConfig)
      .set({ x402Enabled })
      .where(eq(chainConfig.chainId, chainId))
      .returning({ chainId: chainConfig.chainId });

    if (!row) throw new AppError("This chain is not configured yet");
  };

  getChains = async () => {
    return await db.query.chain.findMany({
      where: and(isNull(chain.deletedAt), this.supportedCaip2Ids()),
      orderBy: desc(chain.createdAt),
      with: {
        config: {
          with: {
            settlementToken: true,
            usdPeggedToken: true,
          },
        },
      },
    });
  };

  getActiveChains = async () => {
    return await db.query.chain.findMany({
      where: and(
        eq(chain.isActive, true),
        isNull(chain.deletedAt),
        this.supportedCaip2Ids(),
      ),
      orderBy: desc(chain.createdAt),
      with: {
        config: {
          with: {
            settlementToken: true,
            usdPeggedToken: true,
          },
        },
      },
    });
  };

  getChainById = async (chainId: string) => {
    return await db.query.chain.findFirst({
      where: and(eq(chain.id, chainId), isNull(chain.deletedAt)),
      with: {
        config: {
          with: {
            settlementToken: true,
            usdPeggedToken: true,
          },
        },
      },
    });
  };

  getChainByCaip2Id = async (caip2Id: Caip2Id) => {
    return await db.query.chain.findFirst({
      where: and(eq(chain.caip2Id, caip2Id), isNull(chain.deletedAt)),
      with: {
        config: {
          with: {
            settlementToken: true,
            usdPeggedToken: true,
          },
        },
      },
    });
  };

  private assertEvmFactory = async (
    caip2Id: Caip2Id,
    input: Omit<typeof chainConfig.$inferInsert, "chainId">,
  ) => {
    const onchainActor = getOnchainActor(ChainType.Evm);
    const client = await onchainActor.publicClient(
      caip2Id,
      input.rpcUrls ?? [],
    );

    if (!isAddress(input.kiteFactoryAddress)) {
      throw new AppError("The KiteFactory address is not a valid address");
    }

    const operatorAddress = onchainActor.getAddress();
    const hasRole = await client
      .readContract({
        abi: KiteFactory__factory.abi,
        address: common.normalizeEvmAddress(input.kiteFactoryAddress),
        functionName: "hasRole",
        args: [keccak256(toHex("OPERATOR_ROLE")), operatorAddress as Address],
      })
      .catch(() => {
        throw new AppError("Is this a valid KiteFactory contract?");
      });

    if (!hasRole) {
      throw new AppError(
        "Server wallet is not a configured operator on provided KiteFactory",
      );
    }
  };

  private assertNearFactory = async (
    caip2Id: Caip2Id,
    input: Omit<typeof chainConfig.$inferInsert, "chainId">,
  ) => {
    if (!isNearAccountId(input.kiteFactoryAddress)) {
      throw new AppError(
        "The Kite factory account is not a valid NEAR account",
      );
    }

    if (input.onchainNotifierProviders?.length) {
      throw new AppError(
        "NEAR has no onchain notifier; deposits are found by the balance check",
      );
    }

    if (input.gasSponsorProviders?.length) {
      throw new AppError("NEAR has no gas sponsor; the operator pays gas");
    }

    const actor = getNearActor();
    const isOperator = await actor
      .view<boolean>(
        caip2Id,
        input.kiteFactoryAddress,
        "is_operator",
        { account_id: actor.getAddress() },
        input.rpcUrls ?? [],
      )
      .catch(() => {
        throw new AppError("Is this a valid Kite factory contract?");
      });

    if (!isOperator) {
      throw new AppError(
        "The server's NEAR account is not an operator on the provided Kite factory",
      );
    }
  };

  private assertGnoRealm = async (
    caip2Id: Caip2Id,
    input: Omit<typeof chainConfig.$inferInsert, "chainId">,
  ) => {
    if (!isGnoRealm(input.kiteFactoryAddress)) {
      throw new AppError("The Kite realm is not a Gno realm path");
    }

    if (input.onchainNotifierProviders?.length) {
      throw new AppError(
        "Gno has no onchain notifier; deposits are found by the balance check",
      );
    }

    if (input.gasSponsorProviders?.length) {
      throw new AppError("Gno has no gas sponsor; the operator pays fees");
    }

    const actor = getGnoActor();
    const isOperator = await actor
      .evaluate(
        caip2Id,
        input.kiteFactoryAddress,
        `IsOperator(${JSON.stringify(actor.getAddress())})`,
        input.rpcUrls ?? [],
      )
      .catch(() => {
        throw new AppError("Is this a valid Kite realm?");
      });

    if (isOperator !== "true") {
      throw new AppError(
        "The server's Gno address is not an operator on the provided Kite realm",
      );
    }
  };

  private assertStellarFactory = async (
    caip2Id: Caip2Id,
    input: Omit<typeof chainConfig.$inferInsert, "chainId">,
  ) => {
    if (!isStellarContract(input.kiteFactoryAddress)) {
      throw new AppError("The Kite factory is not a Stellar contract address");
    }

    if (input.onchainNotifierProviders?.length) {
      throw new AppError(
        "Stellar has no onchain notifier; deposits are found by the balance check",
      );
    }

    if (input.gasSponsorProviders?.length) {
      throw new AppError("Stellar has no gas sponsor; the operator pays fees");
    }

    const actor = getStellarActor();
    const isOperator = await actor
      .view<boolean>(
        caip2Id,
        input.kiteFactoryAddress,
        "is_operator",
        [StellarAddress.fromString(actor.getAddress()).toScVal()],
        input.rpcUrls ?? [],
      )
      .catch(() => {
        throw new AppError("Is this a valid Kite factory contract?");
      });

    if (!isOperator) {
      throw new AppError(
        "The server's Stellar account is not an operator on the provided Kite factory",
      );
    }
  };

  upsertChainConfig = async (
    chainId: string,
    input: Omit<typeof chainConfig.$inferInsert, "chainId">,
  ) => {
    const chain = await this.getChainById(chainId);
    if (!chain) throw new NotFoundError("chain", chainId);

    if (input.slippageBps < 0 || input.slippageBps > 9900) {
      throw new AppError("Slippage must be between 0 and 9900 Bps");
    }

    const internalChain = getChain(chain.caip2Id);
    const onchainActor = getOnchainActor(internalChain.type);

    if (internalChain.type === ChainType.Near) {
      await this.assertNearFactory(chain.caip2Id, input);
    } else if (internalChain.type === ChainType.Stellar) {
      await this.assertStellarFactory(chain.caip2Id, input);

      const settlementToken = await db.query.token.findFirst({
        where: eq(token.id, input.settlementTokenId),
      });

      if (settlementToken) {
        await getStellarActor().trust(
          chain.caip2Id,
          settlementToken.address,
          input.rpcUrls ?? [],
        );
      }
    } else if (internalChain.type === ChainType.Gno) {
      await this.assertGnoRealm(chain.caip2Id, input);
    } else {
      await this.assertEvmFactory(chain.caip2Id, input);
    }

    const variables = await new KvService().getSdkOptionVariables();

    input.onchainNotifierProviders.map((provider) =>
      isProviderConfiguredForAction(provider, ProviderAction.OnchainNotifier, {
        variables,
      }),
    );

    input.gasSponsorProviders.map((provider) =>
      isProviderConfiguredForAction(provider, ProviderAction.GasSponsor, {
        variables,
      }),
    );

    for (const provider of input.onchainNotifierProviders) {
      const reason = getProvider<OnchainNotifier>(provider).getTrackingError(
        chain.caip2Id,
        { variables },
      );

      if (reason) {
        throw new AppError(
          `${provider} cannot track activity on ${internalChain.name}: ${reason}`,
        );
      }
    }

    for (const provider of input.gasSponsorProviders) {
      const reason = await onchainActor.getSponsorshipError(
        chain.caip2Id,
        provider,
        { variables },
      );

      if (reason) {
        throw new AppError(
          `${provider} cannot sponsor gas on ${internalChain.name}: ${reason}`,
        );
      }
    }

    const values = {
      ...input,
      kiteFactoryAddress: common.normalizeAddress(input.kiteFactoryAddress),
    };

    await this.track(chainId, () => {
      return db
        .insert(chainConfig)
        .values({ ...values, chainId })
        .onConflictDoUpdate({
          target: chainConfig.chainId,
          set: {
            ...omit(values, ["chainId"]),
            updatedAt: new Date(),
          },
        });
    });
  };

  withStatus = <T extends Parameters<typeof chainStatusOf>[0] & object>(
    row: T,
  ) => {
    const caip2Id = row.caip2Id as Caip2Id;
    const route = CCTPRoute(caip2Id);
    const reason = noPayoutReason(
      caip2Id,
      (row.config as any | null)?.settlementToken?.address,
    );

    return {
      ...row,
      status: chainStatusOf(row),
      cctp: route && omit(route, ["type"]),
      CCTPPayout: !reason,
      noPayoutReason: reason,
    };
  };

  track = async <T>(chainId: string, write: () => Promise<T>) => {
    const load = (chainId: string) => {
      return db.query.chain.findFirst({
        where: eq(chain.id, chainId),
        with: {
          config: {
            with: {
              settlementToken: true,
            },
          },
        },
      });
    };

    type Row = NonNullable<Awaited<ReturnType<typeof load>>>;

    const change = (before: Row | undefined, after: Row) => {
      const from = before ? chainStatusOf(before) : null;
      const to = chainStatusOf(after);

      if (from === to) return null;
      if (to === ChainStatus.Live) return { from, to };
      if (from === ChainStatus.Live) return { from, to };
      if (to === ChainStatus.Deleted && before?.config) return { from, to };

      return null;
    };

    const before = await load(chainId);
    const result = await write();
    const after = await load(chainId);

    const moved = after && change(before, after);
    if (!moved) return result;

    await db.transaction(async (tx) => {
      const meta = Chains[after.caip2Id];
      if (!meta) {
        throw new AppError(`Unknown chain id: ${after.caip2Id}`);
      }

      const [created] = await tx
        .insert(event)
        .values({
          appId: null,
          category: WebhookCategory.Chain,
          previousCategoryStatus: moved.from,
          currentCategoryStatus: moved.to,
          data: {
            chainId,
            caip2Id: after.caip2Id,
            name: meta.name,
            testnet: !!meta.testnet,
            beta: !!meta.beta,
            settlementToken: after.config?.settlementToken ?? null,
            x402: !!after.config?.x402Enabled,
            CCTPPayout: CCTPPayout(
              after.caip2Id,
              after.config?.settlementToken?.address,
            ),
          },
        })
        .returning({ id: event.id });

      await Scheduler.enqueueEvent(null, created.id, dbWithTransaction(tx));
    });

    return result;
  };

  deleteChain = async (chainId: string) => {
    const [row] = await this.track(chainId, () => {
      return db
        .update(chain)
        .set({ deletedAt: new Date() })
        .where(and(eq(chain.id, chainId), isNull(chain.deletedAt)))
        .returning();
    });

    return row;
  };
}
