import {
  acceptChain,
  createApp,
  createConfiguredChain,
  createPaymentLink,
  IMPLEMENTATION,
} from "../../../test/factories";
import {
  fakeActor,
  nearIntentsMock,
  resetMocks,
  schedulerMock,
} from "../../../test/mocks";
import {
  intentsSwap,
  transfer as transferTable,
  transferTimeline,
} from "../../../db/schema";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { call, client, rootCredentials } from "../../../test/api";
import { KeyVars, TransferStatus } from "../../../shared/constants";
import { IntentsService } from "../../../services/Intents.service";
import { KvService } from "../../../services/Kv.service";
import { payinFor } from "../../../test/transfers";
import { common } from "../../../shared/common";
import { kite } from "../../../shared/kiteContract";
import { env } from "../../../shared/env";
import { eq } from "drizzle-orm";
import { db } from "../../../db";

vi.mock("../../../shared/providers", () => ({
  runProviderMethod: vi.fn(async () => undefined),
  isProviderConfiguredForAction: vi.fn(),
  getProvider: vi.fn(),
  ProvidersMap: {},
}));

const BASE_USDC = "nep141:base-usdc.omft.near";
const BTC = "nep141:btc.omft.near";

const post = (path: string, body: unknown) => {
  return call("POST", path, { "content-type": "application/json" }, { body });
};

describe("NEAR Intents checkout", () => {
  let appId: string;
  let chain: Awaited<ReturnType<typeof createConfiguredChain>>;
  let link: Awaited<ReturnType<typeof createPaymentLink>>;

  const owner = () => client(rootCredentials(appId));

  beforeEach(async () => {
    resetMocks();

    fakeActor.publicClient.mockResolvedValue({
      multicall: vi
        .fn()
        .mockResolvedValue([
          { result: "USD Coin" },
          { result: "2" },
          { result: false },
        ]),
    });

    vi.spyOn(kite, "predictAddress").mockImplementation(
      async (_client, _factory, struct) => {
        return payinFor(common.bytes32ToUuid(struct.id)!);
      },
    );

    vi.spyOn(kite, "simulateFactoryCall").mockResolvedValue({ ok: true });
    vi.spyOn(kite, "getImplementation").mockResolvedValue(IMPLEMENTATION);
    nearIntentsMock.getAssetId.mockResolvedValue(BASE_USDC);
    nearIntentsMock.getTokens.mockResolvedValue([
      { assetId: BTC, symbol: "BTC", blockchain: "btc" },
    ]);

    await new KvService().setKey(KeyVars.NearIntentsApiKey, "test-key");

    const app = await createApp({
      name: "Shop",
    });

    appId = app.id;
    chain = await createConfiguredChain();

    await acceptChain(appId, chain.chain.id);
    link = await createPaymentLink(appId, {
      amount: "25",
    });
  });

  const turnOn = () => {
    return owner().patch("/api/apps", {
      nearIntentsChainId: chain.chain.id,
    });
  };

  describe("app setting", () => {
    it("takes one of the app's chains that NEAR Intents delivers to", async () => {
      const res = await turnOn();

      expect(res.status).toBe(200);
      expect(res.json.nearIntentsChainId).toBe(chain.chain.id);
    });

    it("refuses a chain the app doesn't take, one without an asset id, and testnet", async () => {
      const other = await createConfiguredChain("eip155:10");
      let res = await owner().patch("/api/apps", {
        nearIntentsChainId: other.chain.id,
      });

      expect(res.status).toBe(422);
      expect(res.json.error.message).toBe("Pick one of the app's chains");

      nearIntentsMock.getAssetId.mockResolvedValue(null);
      res = await turnOn();

      expect(res.status).toBe(422);
      expect(res.json.error.message).toContain("doesn't deliver USDC");

      const testnet = vi.spyOn(env, "KITE_IS_TESTNET", "get");
      testnet.mockReturnValue(true);

      res = await turnOn();
      testnet.mockRestore();
      expect(res.status).toBe(422);
      expect(res.json.error.message).toBe("NEAR Intents is mainnet only");
    });

    it("is cleared when the app stops taking that chain", async () => {
      await turnOn();
      await owner().delete(`/api/apps/chains/${chain.chain.id}`);

      const res = await owner().get("/api/apps");
      expect(res.json.nearIntentsChainId).toBeNull();
    });
  });

  it("is off at checkout without the provider key", async () => {
    await turnOn();
    expect(
      (await call("GET", `/api/checkout/${link.id}`, {})).json.nearIntents,
    ).toBe(true);

    await new KvService().setKey(KeyVars.NearIntentsApiKey, null);
    const res = await call("GET", `/api/checkout/${link.id}`, {});
    expect(res.json.nearIntents).toBe(false);
  });

  it("opens a transfer on the app's chain and quotes 1Click for its exact amount", async () => {
    await turnOn();
    nearIntentsMock.quote.mockResolvedValue({
      correlationId: "corr",
      signature: "sig",
      quote: {
        depositAddress: "bc1qdeposit",
        amountIn: "41000",
        amountInFormatted: "0.00041",
        minAmountIn: "41000",
        amountOut: "25000000",
      },
    });

    const res = await post(`/api/checkout/${link.id}/intents`, {
      originAsset: BTC,
      refundTo: "bc1qpayer",
    });

    expect(res.status).toBe(201);
    expect(res.json).toMatchObject({
      depositAddress: "bc1qdeposit",
      amountInFormatted: "0.00041",
    });

    const row = await db.query.transfer.findFirst({
      where: eq(transferTable.id, res.json.transferId),
      with: {
        quote: true,
      },
    });

    const ttl = row!.quote.expiresAt.getTime() - Date.now();
    expect(ttl).toBeGreaterThan(55 * 60_000);

    const [body] = nearIntentsMock.quote.mock.calls[0];
    expect(body).toMatchObject({
      swapType: "EXACT_OUTPUT",
      originAsset: BTC,
      destinationAsset: BASE_USDC,
      amount: row!.quote.sourceAmount.toString(),
      recipient: row!.payinAddress,
      recipientType: "DESTINATION_CHAIN",
      refundTo: "bc1qpayer",
      dry: false,
    });

    expect(schedulerMock.enqueueIntentsStatus).toHaveBeenCalledWith(row!.id);
    expect(new Date(body.deadline).getTime()).toBeLessThan(
      row!.quote.expiresAt.getTime(),
    );

    const tracked = await call(
      "GET",
      `/api/checkout/${link.id}/transfer/${row!.id}`,
      {},
    );

    expect(tracked.json.intents).toMatchObject({
      depositAddress: "bc1qdeposit",
      status: "PENDING_DEPOSIT",
    });
  });

  it("quotes what arrives when the app pays the NEAR Intents fee", async () => {
    await owner().patch("/api/apps", {
      nearIntentsChainId: chain.chain.id,
      nearIntentsAppPaysFee: true,
    });
    nearIntentsMock.getTokens.mockResolvedValue([
      {
        assetId: BTC,
        symbol: "BTC",
        blockchain: "btc",
        decimals: 8,
        price: 100000,
      },
    ]);
    nearIntentsMock.quote
      .mockResolvedValueOnce({
        quote: {
          amountIn: "25000",
          amountInFormatted: "0.00025",
          minAmountIn: "25000",
          amountOut: "24600000",
          minAmountOut: "24500000",
        },
      })
      .mockResolvedValueOnce({
        quote: {
          depositAddress: "bc1qdeposit",
          amountIn: "25100",
          amountInFormatted: "0.000251",
          minAmountIn: "25100",
          amountOut: "24500000",
        },
      });

    const res = await post(`/api/checkout/${link.id}/intents`, {
      originAsset: BTC,
      refundTo: "bc1qpayer",
    });

    expect(res.status).toBe(201);
    const row = await db.query.transfer.findFirst({
      where: eq(transferTable.id, res.json.transferId),
      with: { quote: true },
    });

    expect(row!.quote.targetAmount).toBe(24500000n);
    expect(row!.quote.targetUsdAmount).toBe("24.5");

    const [dry, real] = nearIntentsMock.quote.mock.calls.map(([body]) => body);
    expect(dry).toMatchObject({
      dry: true,
      swapType: "EXACT_INPUT",
      amount: "25000",
    });
    expect(real).toMatchObject({
      dry: false,
      swapType: "EXACT_OUTPUT",
      amount: "24500000",
    });
  });

  it("refuses a token 1Click doesn't list, and when the app hasn't turned it on", async () => {
    let res = await post(`/api/checkout/${link.id}/intents`, {
      originAsset: BTC,
      refundTo: "bc1qpayer",
    });

    expect(res.status).toBe(409);

    await turnOn();
    res = await post(`/api/checkout/${link.id}/intents`, {
      originAsset: "nep141:nope.near",
      refundTo: "bc1qpayer",
    });

    expect(res.status).toBe(404);
  });

  describe("tracking", () => {
    const open = async () => {
      await turnOn();
      nearIntentsMock.quote.mockResolvedValue({
        quote: {
          depositAddress: "bc1qdeposit",
          amountIn: "41000",
          amountInFormatted: "0.00041",
          minAmountIn: "41000",
          amountOut: "25000000",
        },
      });

      const res = await post(`/api/checkout/${link.id}/intents`, {
        originAsset: BTC,
        refundTo: "bc1qpayer",
      });

      return res.json.transferId as string;
    };

    const statusOf = async (transferId: string) => {
      const row = await db.query.transfer.findFirst({
        where: eq(transferTable.id, transferId),
      });

      return row!.status;
    };

    it("keeps polling until the swap is final", async () => {
      const transferId = await open();
      nearIntentsMock.getStatus.mockResolvedValue({ status: "PROCESSING" });

      await expect(new IntentsService().track(transferId)).rejects.toThrow(
        "PROCESSING",
      );
      const swap = await db.query.intentsSwap.findFirst({
        where: eq(intentsSwap.transferId, transferId),
      });
      expect(swap!.status).toBe("PROCESSING");
    });

    it("settles on SUCCESS", async () => {
      const transferId = await open();
      nearIntentsMock.getStatus.mockResolvedValue({ status: "SUCCESS" });

      await new IntentsService().track(transferId);
      expect(schedulerMock.enqueueSettle).toHaveBeenCalledWith(transferId);
    });

    it("records each step 1Click reports on the timeline", async () => {
      const transferId = await open();
      nearIntentsMock.getStatus.mockResolvedValueOnce({
        status: "PROCESSING",
      });
      await new IntentsService().track(transferId).catch(() => {});
      nearIntentsMock.getStatus.mockResolvedValueOnce({
        status: "PROCESSING",
      });
      await new IntentsService().track(transferId).catch(() => {});
      nearIntentsMock.getStatus.mockResolvedValueOnce({
        status: "SUCCESS",
        swapDetails: { destinationChainTxHashes: [{ hash: "0xabc" }] },
      });
      await new IntentsService().track(transferId);

      const steps = await db.query.transferTimeline.findMany({
        where: eq(transferTimeline.transferId, transferId),
        orderBy: (row, { asc }) => asc(row.createdAt),
      });
      expect(steps.map((step) => step.description)).toEqual([
        "Transfer created; awaiting deposit",
        "NEAR Intents swap opened: the payer sends 0.00041 BTC on Bitcoin",
        "NEAR Intents is swapping and delivering",
        "NEAR Intents delivered to the transfer",
      ]);
      expect(steps[1].refs).toEqual([
        { kind: "intents", value: "bc1qdeposit", label: "Deposit address" },
      ]);
      expect(steps[3].refs).toEqual([
        { kind: "tx", caip2Id: chain.chain.caip2Id, value: "0xabc" },
      ]);
    });

    it("cancels the transfer when 1Click refunds the payer", async () => {
      const transferId = await open();
      fakeActor.getBalance.mockResolvedValue(0n);
      nearIntentsMock.getStatus.mockResolvedValue({
        status: "REFUNDED",
        swapDetails: {
          refundReason: "Deposit too low",
        },
      });

      await new IntentsService().track(transferId);
      expect(await statusOf(transferId)).toBe(TransferStatus.Cancelled);

      nearIntentsMock.getStatus.mockClear();
      await new IntentsService().track(transferId);
      expect(nearIntentsMock.getStatus).not.toHaveBeenCalled();
    });
  });
});
