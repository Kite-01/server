import {
  createApp,
  createConfiguredChain,
  createToken,
  FACTORY,
  USDC,
} from "../../test/factories";
import {
  ChainNotSupportedError,
  ProviderYetToBeConfiguredError,
  NotFoundError,
  AppError,
} from "../../shared/errors";
import {
  fakeActor,
  fakeStellarActor,
  nearIntentsMock,
  operatorAddress,
  resetMocks,
} from "../../test/mocks";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  ChainStatesKvKey,
  ChainStatus,
  KeyType,
  KeyVars,
  Provider,
  WebhookCategory,
} from "../../shared/constants";
import { ChainEventsService } from "../ChainEvents.service";
import { x402AccessService } from "../x402Access.service";
import { acceptChain, enableX402 } from "../../test/factories";
import { schedulerMock } from "../../test/mocks";
import { chain, event, kv } from "../../db/schema";
import { asc, eq } from "drizzle-orm";
import { db } from "../../db";
import { ChainService } from "../Chain.service";
import { KvService } from "../Kv.service";
import { env } from "../../shared/env";

const service = new ChainService();

const readContract = vi.fn();

const providerVars = async () => {
  const kv = new KvService();
  await kv.upsertKv({
    key: KeyVars.AlchemyApiKey,
    type: KeyType.SecureString,
    value: "a",
  });
  await kv.upsertKv({
    key: KeyVars.AlchemyGasPolicyId,
    type: KeyType.String,
    value: "p",
  });
  await kv.upsertKv({
    key: KeyVars.QuickNodeApiKey,
    type: KeyType.SecureString,
    value: "q",
  });
};

const config = (tokens: { settlement: string; usd: string }) => ({
  rpcUrls: ["https://rpc.example"],
  slippageBps: 100,
  kiteFactoryAddress: FACTORY.toLowerCase(),
  usdPeggedTokenId: tokens.usd,
  settlementTokenId: tokens.settlement,
  onchainNotifierProviders: [Provider.QuickNode],
  gasSponsorProviders: [Provider.Alchemy],
});

describe("ChainService", () => {
  beforeEach(() => {
    resetMocks();
    readContract.mockReset();
    fakeActor.publicClient.mockResolvedValue({ readContract });
  });

  describe("chains", () => {
    it("creates a supported chain and rejects an unsupported one", async () => {
      const created = await service.createChain({ caip2Id: "eip155:8453" });

      expect(created).toMatchObject({ caip2Id: "eip155:8453", isActive: true });
      await expect(
        service.createChain({ caip2Id: "eip155:999999" }),
      ).rejects.toBeInstanceOf(ChainNotSupportedError);
    });

    it("allows one live chain per network, and a new one after deletion", async () => {
      const first = await service.createChain({ caip2Id: "eip155:8453" });

      await expect(
        service.createChain({ caip2Id: "eip155:8453" }),
      ).rejects.toThrow();

      await service.deleteChain(first.id);
      await expect(
        service.createChain({ caip2Id: "eip155:8453" }),
      ).resolves.toBeDefined();
    });

    it("finds chains by id and caip2 id, with config and tokens", async () => {
      const { chain, usdc } = await createConfiguredChain();

      const byId = await service.getChainById(chain.id);
      const byCaip = await service.getChainByCaip2Id("eip155:8453");

      expect(byId?.config?.settlementToken.id).toBe(usdc.id);
      expect(byCaip?.id).toBe(chain.id);
    });

    it("toggles a chain active and hides inactive ones from the active list", async () => {
      const { chain } = await createConfiguredChain();

      await service.updateChainActiveStatus(chain.id, false);
      expect(await service.getActiveChains()).toHaveLength(0);
      expect(await service.getChains()).toHaveLength(1);

      await service.updateChainActiveStatus(chain.id, true);
      expect(await service.getActiveChains()).toHaveLength(1);
    });

    it("soft deletes a chain once", async () => {
      const { chain } = await createConfiguredChain();

      expect((await service.deleteChain(chain.id))?.deletedAt).toBeInstanceOf(
        Date,
      );
      expect(await service.deleteChain(chain.id)).toBeUndefined();
      expect(await service.getChainById(chain.id)).toBeUndefined();
      expect(await service.getChains()).toHaveLength(0);
    });
  });

  describe("upsertChainConfig", () => {
    let chainId: string;
    let tokens: { settlement: string; usd: string };

    beforeEach(async () => {
      await providerVars();
      const created = await service.createChain({ caip2Id: "eip155:8453" });
      chainId = created.id;
      const usdc = await createToken(chainId, {
        address: USDC,
        symbol: "USDC",
        decimals: 6,
      });
      tokens = { settlement: usdc.id, usd: usdc.id };
      readContract.mockResolvedValue(true);
    });

    it("refreshes the settlement token's NEAR Intents asset id", async () => {
      nearIntentsMock.getAssetId.mockResolvedValue("nep141:base-usdc.near");
      await service.upsertChainConfig(chainId, config(tokens));

      expect(
        (await service.getChainById(chainId))?.config?.settlementToken,
      ).toMatchObject({ nearIntentsAssetId: "nep141:base-usdc.near" });

      nearIntentsMock.getAssetId.mockRejectedValue(new Error("down"));
      await service.upsertChainConfig(chainId, config(tokens));

      expect(
        (await service.getChainById(chainId))?.config?.settlementToken,
      ).toMatchObject({ nearIntentsAssetId: "nep141:base-usdc.near" });
    });

    it("saves a normalised configuration and updates it in place", async () => {
      await service.upsertChainConfig(chainId, config(tokens));

      const saved = await service.getChainById(chainId);
      expect(saved?.config).toMatchObject({
        kiteFactoryAddress: FACTORY,
        slippageBps: 100,
      });
      expect(readContract).toHaveBeenCalledWith(
        expect.objectContaining({
          functionName: "hasRole",
          address: FACTORY,
          args: [expect.any(String), operatorAddress],
        }),
      );

      await service.upsertChainConfig(chainId, {
        ...config(tokens),
        slippageBps: 250,
      });

      const updated = await service.getChainById(chainId);
      expect(updated?.config?.slippageBps).toBe(250);
      expect(updated?.config).not.toHaveProperty("settlementAddress");
    });

    it("rejects an unknown chain", async () => {
      await expect(
        service.upsertChainConfig(crypto.randomUUID(), config(tokens)),
      ).rejects.toBeInstanceOf(NotFoundError);
    });

    it.each([-1, 9901])("rejects slippage of %s bps", async (slippageBps) => {
      await expect(
        service.upsertChainConfig(chainId, { ...config(tokens), slippageBps }),
      ).rejects.toThrow("Slippage must be between 0 and 9900 Bps");
    });

    it("rejects a malformed factory address", async () => {
      await expect(
        service.upsertChainConfig(chainId, {
          ...config(tokens),
          kiteFactoryAddress: "0x123",
        }),
      ).rejects.toThrow("KiteFactory address is not a valid address");
    });

    it("says so when the server wallet is not an operator", async () => {
      readContract.mockResolvedValue(false);

      await expect(
        service.upsertChainConfig(chainId, config(tokens)),
      ).rejects.toThrow(
        "Server wallet is not a configured operator on provided KiteFactory",
      );
    });

    it("says so when the factory cannot be read", async () => {
      readContract.mockRejectedValue(new Error("execution reverted"));

      await expect(
        service.upsertChainConfig(chainId, config(tokens)),
      ).rejects.toThrow("Is this a valid KiteFactory contract?");
    });

    it("requires the chosen providers to be configured", async () => {
      await new KvService().deleteKv(KeyVars.AlchemyGasPolicyId);

      await expect(
        service.upsertChainConfig(chainId, config(tokens)),
      ).rejects.toBeInstanceOf(ProviderYetToBeConfiguredError);
    });

    it("says so when the gas sponsor cannot sponsor calls on the chain", async () => {
      fakeActor.getSponsorshipError.mockResolvedValue(
        "EIP-7702 is not enabled on Base.",
      );

      await expect(
        service.upsertChainConfig(chainId, config(tokens)),
      ).rejects.toThrow(
        "Alchemy cannot sponsor gas on Base: EIP-7702 is not enabled on Base.",
      );

      expect(fakeActor.getSponsorshipError).toHaveBeenCalledWith(
        "eip155:8453",
        Provider.Alchemy,
        {
          variables: expect.objectContaining({
            [KeyVars.AlchemyGasPolicyId]: "p",
          }),
        },
      );
      expect((await service.getChainById(chainId))?.config).toBeNull();
    });

    it("says so when the notifier cannot track activity on the chain", async () => {
      const aurora = await service.createChain({
        caip2Id: "eip155:1313161554",
      });
      const usdc = await createToken(aurora.id, {
        address: USDC,
        symbol: "USDC",
        decimals: 6,
      });

      await expect(
        service.upsertChainConfig(
          aurora.id,
          config({ settlement: usdc.id, usd: usdc.id }),
        ),
      ).rejects.toThrow(
        "QuickNode cannot track activity on Aurora: not one of its supported networks",
      );

      expect(fakeActor.getSponsorshipError).not.toHaveBeenCalled();
      expect((await service.getChainById(aurora.id))?.config).toBeNull();
    });

    it("does not save anything when validation fails", async () => {
      await expect(
        service.upsertChainConfig(chainId, {
          ...config(tokens),
          slippageBps: -5,
        }),
      ).rejects.toBeInstanceOf(AppError);

      expect((await service.getChainById(chainId))?.config).toBeNull();
    });

    it("refuses settlement tokens that belong to another chain", async () => {
      const other = await service.createChain({ caip2Id: "eip155:1" });
      const foreign = await createToken(other.id);

      await expect(
        service.upsertChainConfig(chainId, {
          ...config(tokens),
          settlementTokenId: foreign.id,
        }),
      ).rejects.toThrow();
    });
  });

  it("has the Stellar operator trust the settlement token when it's configured", async () => {
    env.KITE_IS_TESTNET = true;
    const created = await service.createChain({ caip2Id: "stellar:testnet" });
    const usdc = await createToken(created.id, {
      address: "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA",
      symbol: "USDC",
      decimals: 7,
    });
    await createToken(created.id, {
      address: "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC",
      symbol: "XLM",
      decimals: 7,
    });
    fakeStellarActor.view.mockResolvedValue(true);

    await service.upsertChainConfig(created.id, {
      rpcUrls: [],
      slippageBps: 100,
      kiteFactoryAddress:
        "CA7OSTMOZ5LSMQYSKXONCDKCPHVCNEF6E2IK7GUX2IX4C65RLUDCFLMK",
      usdPeggedTokenId: usdc.id,
      settlementTokenId: usdc.id,
      onchainNotifierProviders: [],
      gasSponsorProviders: [],
    });

    expect(fakeStellarActor.trust.mock.calls.map((call) => call[1])).toEqual([
      usdc.address,
    ]);
  });

  it("is untouched by app data", async () => {
    await createApp();
    expect(await service.getChains()).toEqual([]);
  });
});

describe("Chain events", () => {
  let chainId: string;
  let tokens: { settlement: string; usd: string };

  const chainEvents = () =>
    db
      .select()
      .from(event)
      .where(eq(event.category, WebhookCategory.Chain))
      .orderBy(asc(event.createdAt));

  const statuses = async () =>
    (await chainEvents()).map((row) => row.currentCategoryStatus);

  beforeEach(async () => {
    env.KITE_IS_TESTNET = false;
    resetMocks();
    readContract.mockReset().mockResolvedValue(true);
    fakeActor.publicClient.mockResolvedValue({ readContract });
    await providerVars();
    chainId = (await service.createChain({ caip2Id: "eip155:8453" })).id;
    const usdc = await createToken(chainId, {
      address: USDC,
      symbol: "USDC",
      decimals: 6,
    });
    tokens = { settlement: usdc.id, usd: usdc.id };
  });

  it("announces Live once when the configuration completes, as a system event", async () => {
    expect(await statuses()).toEqual([]);

    await service.upsertChainConfig(chainId, config(tokens));
    await service.upsertChainConfig(chainId, {
      ...config(tokens),
      slippageBps: 200,
      x402Enabled: true,
    });

    const [live] = await chainEvents();
    expect(await statuses()).toEqual([ChainStatus.Live]);
    expect(live).toMatchObject({
      appId: null,
      previousCategoryStatus: null,
      sourceId: `chain:${chainId}:Live:1`,
      data: expect.objectContaining({
        chainId,
        caip2Id: "eip155:8453",
        name: "Base",
        testnet: false,
        x402: false,
      }),
    });
    expect(schedulerMock.enqueueEvent).toHaveBeenCalledWith(
      null,
      live.id,
      expect.anything(),
    );
  });

  it("announces Deactivated, Live again and Deleted", async () => {
    await service.upsertChainConfig(chainId, config(tokens));
    await service.updateChainActiveStatus(chainId, false);
    await service.updateChainActiveStatus(chainId, false);
    await service.updateChainActiveStatus(chainId, true);
    await service.deleteChain(chainId);

    const rows = await chainEvents();
    expect(rows.map((row) => row.currentCategoryStatus)).toEqual([
      ChainStatus.Live,
      ChainStatus.Deactivated,
      ChainStatus.Live,
      ChainStatus.Deleted,
    ]);
    expect(rows.map((row) => row.previousCategoryStatus)).toEqual([
      null,
      ChainStatus.Live,
      ChainStatus.Deactivated,
      ChainStatus.Live,
    ]);
    expect(new Set(rows.map((row) => row.sourceId)).size).toBe(4);
  });

  it("announces nothing for a chain that was never Live", async () => {
    await service.updateChainActiveStatus(chainId, false);
    await service.deleteChain(chainId);

    expect(await statuses()).toEqual([]);
  });

  it("doesn't announce twice on a retry", async () => {
    await service.upsertChainConfig(chainId, config(tokens));
    await new ChainEventsService().announce(chainId);
    await new ChainEventsService().announceAll();

    expect(await statuses()).toEqual([ChainStatus.Live]);
  });

  it("announces once at startup a chain a deploy took out of the registry", async () => {
    const [gone] = await db
      .insert(chain)
      .values({ caip2Id: "eip155:84532" as Caip2Id })
      .returning();
    await db
      .update(kv)
      .set({
        value: JSON.stringify({
          [gone.id]: { status: ChainStatus.Live, changes: 1 },
        }),
      })
      .where(eq(kv.key, ChainStatesKvKey));

    await new ChainEventsService().announceAll();
    await new ChainEventsService().announceAll();

    const rows = await chainEvents();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      currentCategoryStatus: ChainStatus.Deactivated,
      sourceId: `chain:${gone.id}:Deactivated:2`,
      data: expect.objectContaining({
        reason: "This server no longer supports the chain",
      }),
    });
  });

  it("refuses x402 on a chain that isn't Live, whatever its flags", async () => {
    const app_ = await createApp();
    await service.upsertChainConfig(chainId, {
      ...config(tokens),
      x402Enabled: true,
    });
    await acceptChain(app_.id, chainId);
    await enableX402(app_.id, chainId);
    const access = new x402AccessService();

    expect(await access.whyOff(app_.id, chainId)).toBeNull();

    await service.updateChainActiveStatus(chainId, false);
    expect(await access.whyOff(app_.id, chainId)).toEqual({
      level: "chain",
      message: "Kite doesn't support x402 on Base",
    });
  });
});
