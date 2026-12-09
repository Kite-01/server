import {
  acceptChain,
  address,
  createApiKey,
  createApp,
  createConfiguredChain,
  createFee,
  enableChainX402,
  enableX402,
} from "../../../test/factories";
import { app, appChain, appX402Chain, chainConfig } from "../../../db/schema";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiKeyScope, FeeType, QuoteChannel } from "../../../shared/constants";
import { client, rootCredentials } from "../../../test/api";
import { TransferService } from "../../../services/Transfer.service";
import { createQuoteRow } from "../../../test/transfers";
import { IMPLEMENTATION } from "../../../test/factories";
import { FeeService } from "../../../services/Fee.service";
import { resetMocks } from "../../../test/mocks";
import { payinFor } from "../../../test/transfers";
import { common } from "../../../shared/common";
import { kite } from "../../../shared/kiteContract";
import { env } from "../../../shared/env";
import { eq } from "drizzle-orm";
import { db } from "../../../db";

describe("x402 fees and toggles", () => {
  let appId: string;
  let chain: Awaited<ReturnType<typeof createConfiguredChain>>;
  let key: Awaited<ReturnType<typeof createApiKey>>;

  beforeEach(async () => {
    resetMocks();
    vi.restoreAllMocks();
    vi.spyOn(kite, "predictAddress").mockImplementation(
      async (_client, _factory, struct) =>
        payinFor(common.bytes32ToUuid(struct.id)!),
    );

    vi.spyOn(kite, "simulateFactoryCall").mockResolvedValue({ ok: true });
    vi.spyOn(kite, "getImplementation").mockResolvedValue(IMPLEMENTATION);

    appId = (await createApp()).id;
    chain = await createConfiguredChain();

    await acceptChain(appId, chain.chain.id);

    key = await createApiKey(appId, {
      scopes: [
        ApiKeyScope.QuoteWrite,
        ApiKeyScope.QuoteRead,
        ApiKeyScope.TransferWrite,
        ApiKeyScope.AppWrite,
        ApiKeyScope.x402,
      ],
    });
  });

  const quote = (channel?: QuoteChannel, amount = "10000") =>
    client(key.credentials).post("/api/quotes", {
      chainId: chain.chain.id,
      sourceTokenAddress: chain.usdc.address,
      amount,
      ...(channel ? { channel } : {}),
    });

  describe("fee channel", () => {
    const ctx = (channel: QuoteChannel) => ({
      customer: null,
      sourceAmount: 1n,
      sourceToken: { address: chain.usdc.address },
      targetToken: { address: chain.usdc.address },
      channel,
    });

    it("matches a channel condition only on its channel, and a fee without one on both", () => {
      const fees = new FeeService();
      const x402Only = { channel: { _eq: QuoteChannel.x402 } };
      const both = {
        channel: { _in: [QuoteChannel.x402, QuoteChannel.Checkout] },
      };

      expect(fees.matchesCondition(x402Only, ctx(QuoteChannel.x402))).toBe(
        true,
      );
      expect(fees.matchesCondition(x402Only, ctx(QuoteChannel.Checkout))).toBe(
        false,
      );
      expect(fees.matchesCondition(both, ctx(QuoteChannel.Checkout))).toBe(
        true,
      );
      expect(fees.matchesCondition({}, ctx(QuoteChannel.x402))).toBe(true);
      expect(fees.matchesCondition({}, ctx(QuoteChannel.Checkout))).toBe(true);
    });

    it("lets a $0.01 x402 payment through Kite's x402 fee where the checkout minimum fails", async () => {
      await enableX402(appId, chain.chain.id);
      await createFee(chain.chain.id, {
        label: "Kite",
        type: FeeType.Variable,
        value: 50n,
        minAmountToCharge: 200_000n,
        feeAddress: address(0xfee),
        condition: { channel: { _eq: QuoteChannel.Checkout } },
      });
      await createFee(chain.chain.id, {
        label: "Kite x402",
        type: FeeType.Variable,
        value: 50n,
        feeAddress: address(0xfee),
        condition: { channel: { _eq: QuoteChannel.x402 } },
      });

      const checkout = await quote();
      expect(checkout.status).toBe(400);
      expect(checkout.json.error.message).toContain("Fees exceed");

      const x402 = await quote(QuoteChannel.x402);
      expect(x402.status).toBe(201);
      expect(x402.json.channel).toBe(QuoteChannel.x402);

      const details = await client(key.credentials).get(
        `/api/quotes/${x402.json.id}`,
      );
      expect(details.json.fees).toEqual([
        expect.objectContaining({ label: "Kite x402", amount: "50" }),
      ]);
    });

    it("takes the channel condition on fees through the API, and refuses an unknown channel", async () => {
      const root = client(rootCredentials());
      const ok = await root.post("/api/fees", {
        chainId: chain.chain.id,
        label: "x402",
        type: FeeType.Fixed,
        value: "1",
        condition: { channel: { _eq: "x402" } },
      });
      expect(ok.status).toBe(201);
      expect(ok.json.condition).toEqual({ channel: { _eq: "x402" } });

      const bad = await root.post("/api/fees", {
        chainId: chain.chain.id,
        label: "x402",
        type: FeeType.Fixed,
        value: "1",
        condition: { channel: { _eq: "email" } },
      });
      expect(bad.status).toBe(422);
    });
  });

  describe("quote channel", () => {
    it("defaults to checkout and filters by channel", async () => {
      await enableX402(appId, chain.chain.id);
      const checkout = await quote();
      await quote(QuoteChannel.x402);

      expect(checkout.json.channel).toBe(QuoteChannel.Checkout);

      const listed = await client(key.credentials).get("/api/quotes", {
        channel: QuoteChannel.x402,
      });
      expect(listed.json.data).toHaveLength(1);
      expect(listed.json.data[0].channel).toBe(QuoteChannel.x402);
    });

    it("needs the x402 scope for an x402 quote", async () => {
      await enableX402(appId, chain.chain.id);
      const other = await createApiKey(appId, {
        scopes: [ApiKeyScope.QuoteWrite],
      });

      const res = await client(other.credentials).post("/api/quotes", {
        chainId: chain.chain.id,
        sourceTokenAddress: chain.usdc.address,
        amount: "10000",
        channel: QuoteChannel.x402,
      });

      expect(res.status).toBe(403);
      expect(res.json.error.message).toContain("x402 scope");
    });

    it("names the level that is off", async () => {
      const expectOff = async (message: string) => {
        const res = await quote(QuoteChannel.x402);
        expect(res.status).toBe(403);
        expect(res.json.error.message).toBe(message);
      };

      await expectOff("Kite doesn't support x402 on Base");
      await enableChainX402(chain.chain.id);
      await expectOff("x402 isn't enabled for this app");
      await db.update(app).set({ x402Enabled: true }).where(eq(app.id, appId));
      await expectOff("This app isn't allowed to accept x402 on Base");
      await db.insert(appX402Chain).values({ appId, chainId: chain.chain.id });
      await expectOff("This app doesn't accept x402 on Base");
      await db
        .update(appChain)
        .set({ x402Enabled: true })
        .where(eq(appChain.appId, appId));

      expect((await quote(QuoteChannel.x402)).status).toBe(201);
    });

    it("refuses a checkout quote at /x402/pay", async () => {
      await enableX402(appId, chain.chain.id);
      const checkout = await quote();

      const res = await client(key.credentials).post("/api/x402/pay", {
        quoteId: checkout.json.id,
      });

      expect(res.status).toBe(409);
      expect(res.json.error.message).toContain('channel "x402"');
    });

    it("refuses an x402 quote on the transfers endpoint and at checkout", async () => {
      await enableX402(appId, chain.chain.id);
      const x402 = await quote(QuoteChannel.x402);

      const res = await client(key.credentials).post("/api/transfers", {
        quoteId: x402.json.id,
        refundAddress: address(0x7e7),
      });
      expect(res.status).toBe(409);
      expect(res.json.error.message).toContain("/x402/pay");

      const linkQuote = await createQuoteRow({
        appId,
        chainId: chain.chain.id,
        sourceTokenId: chain.usdc.id,
        targetTokenId: chain.usdc.id,
        channel: QuoteChannel.x402,
      });
      await expect(
        new TransferService().createTransfer(
          appId,
          linkQuote.id,
          address(0x7e7),
        ),
      ).rejects.toThrow("/x402/pay");
    });
  });

  describe("toggles", () => {
    const supportedNetworks = async () => {
      const res = await client(key.credentials).get("/api/x402/supported");
      return res.json.kinds.map((kind: { network: string }) => kind.network);
    };

    it("offers a chain only when all four levels are on", async () => {
      expect(await supportedNetworks()).toEqual([]);
      await enableX402(appId, chain.chain.id);
      expect(await supportedNetworks()).toEqual(["eip155:8453"]);

      await db
        .update(appChain)
        .set({ x402Enabled: false })
        .where(eq(appChain.appId, appId));
      expect(await supportedNetworks()).toEqual([]);
    });

    it("keeps the root switches away from the app", async () => {
      const app_ = client(key.credentials);

      expect(
        (await app_.patch(`/api/apps/${appId}/x402`, { enabled: true })).status,
      ).toBe(403);
      expect(
        (await app_.put(`/api/apps/${appId}/x402/chains/${chain.chain.id}`))
          .status,
      ).toBe(403);
      expect(
        (await app_.delete(`/api/apps/${appId}/x402/chains/${chain.chain.id}`))
          .status,
      ).toBe(403);

      // the app's own update ignores x402 fields
      const res = await app_.patch("/api/apps", {
        x402Enabled: true,
        x402Chains: [chain.chain.id],
      });
      expect(res.json.x402Enabled ?? false).toBe(false);
      const [row] = await db.select().from(app).where(eq(app.id, appId));
      expect(row.x402Enabled).toBe(false);
    });

    it("refuses to turn on a chain that isn't allowed, or when the app is off", async () => {
      const turnOn = () =>
        client(key.credentials).patch(`/api/apps/chains/${chain.chain.id}`, {
          x402Enabled: true,
        });

      let res = await turnOn();
      expect(res.status).toBe(403);
      expect(res.json.error.message).toBe("x402 isn't enabled for this app");

      const root = client(rootCredentials());
      await root.patch(`/api/apps/${appId}/x402`, { enabled: true });
      res = await turnOn();
      expect(res.status).toBe(403);
      expect(res.json.error.message).toBe(
        "This app isn't allowed to accept x402 on Base",
      );

      await root.put(`/api/apps/${appId}/x402/chains/${chain.chain.id}`);
      res = await turnOn();
      expect(res.status).toBe(200);
      expect(res.json).toMatchObject({
        x402Allowed: true,
        x402Enabled: true,
      });
    });

    it("brings the app's earlier choice back when a chain is allowed again", async () => {
      await enableX402(appId, chain.chain.id);
      const root = client(rootCredentials());

      const removed = await root.delete(
        `/api/apps/${appId}/x402/chains/${chain.chain.id}`,
      );
      expect(removed.json.x402Chains).toEqual([]);

      let chains = await client(key.credentials).get("/api/apps/chains");
      expect(chains.json.data[0]).toMatchObject({
        x402Allowed: false,
        x402Enabled: true,
      });
      await enableChainX402(chain.chain.id);
      expect(await supportedNetworks()).toEqual([]);

      await root.put(`/api/apps/${appId}/x402/chains/${chain.chain.id}`);
      chains = await client(key.credentials).get("/api/apps/chains");
      expect(chains.json.data[0]).toMatchObject({
        x402Allowed: true,
        x402Enabled: true,
      });
      expect(await supportedNetworks()).toEqual(["eip155:8453"]);
    });

    it("lets the root key allow a chain the app hasn't added yet, idempotently", async () => {
      const other = await createConfiguredChain("eip155:10");
      await enableChainX402(other.chain.id);
      const root = client(rootCredentials());

      await root.patch(`/api/apps/${appId}/x402`, { enabled: true });
      const first = await root.put(
        `/api/apps/${appId}/x402/chains/${other.chain.id}`,
      );
      const second = await root.put(
        `/api/apps/${appId}/x402/chains/${other.chain.id}`,
      );
      expect(first.status).toBe(200);
      expect(second.json.x402Chains).toEqual([other.chain.id]);

      await acceptChain(appId, other.chain.id);
      await client(key.credentials).patch(
        `/api/apps/chains/${other.chain.id}`,
        {
          x402Enabled: true,
        },
      );
      expect(await supportedNetworks()).toEqual(["eip155:10"]);

      await root.delete(`/api/apps/${appId}/x402/chains/${other.chain.id}`);
      const again = await root.delete(
        `/api/apps/${appId}/x402/chains/${other.chain.id}`,
      );
      expect(again.status).toBe(200);
      expect(again.json.x402Chains).toEqual([]);
    });

    it("lets the root key switch a chain's x402 alone, without reconfiguring it", async () => {
      const root = client(rootCredentials());
      const res = await root.patch(`/api/chains/${chain.chain.id}`, {
        x402Enabled: true,
      });
      expect(res.status).toBe(200);
      expect(res.json.isActive).toBe(true);
      const [config] = await db
        .select()
        .from(chainConfig)
        .where(eq(chainConfig.chainId, chain.chain.id));
      expect(config.x402Enabled).toBe(true);

      expect(
        (
          await client(key.credentials).patch(`/api/chains/${chain.chain.id}`, {
            x402Enabled: false,
          })
        ).status,
      ).toBe(403);
    });

    it("serves the chain icon set by the root key over the registry's", async () => {
      const root = client(rootCredentials());
      const iconOf = async () => {
        const chains = await root.get("/api/chains");
        return chains.json.data.find(
          (row: { id: string }) => row.id === chain.chain.id,
        ).icon;
      };

      const registry = await iconOf();
      expect(registry).toMatch(/^https:/);

      const icon = "https://example.com/base.png";
      const res = await root.patch(`/api/chains/${chain.chain.id}`, { icon });
      expect(res.json.icon).toBe(icon);
      expect(await iconOf()).toBe(icon);

      await root.patch(`/api/chains/${chain.chain.id}`, { icon: null });
      expect(await iconOf()).toBe(registry);
      expect(
        (await root.patch(`/api/chains/${chain.chain.id}`, { icon: "ftp://x" }))
          .status,
      ).toBe(422);
    });

    it("refuses to allow a chain that doesn't exist", async () => {
      const res = await client(rootCredentials()).put(
        `/api/apps/${appId}/x402/chains/${crypto.randomUUID()}`,
      );
      expect(res.status).toBe(404);
    });
  });

  describe("defaults", () => {
    it.each([true, false])(
      "starts with x402 off at every level (KITE_IS_TESTNET=%s)",
      async (testnet) => {
        const was = env.KITE_IS_TESTNET;
        env.KITE_IS_TESTNET = testnet;

        try {
          const created = await client(rootCredentials()).post("/api/apps", {
            name: "New",
          });
          expect(created.json).toMatchObject({
            x402Enabled: false,
            x402Chains: [],
          });
        } finally {
          env.KITE_IS_TESTNET = was;
        }

        const configured = await createConfiguredChain("eip155:10");
        expect(configured.config.x402Enabled).toBe(false);

        const added = await acceptChain(appId, configured.chain.id);
        expect(added.x402Enabled).toBe(false);
      },
    );
  });
});
