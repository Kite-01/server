import {
  acceptChain,
  createApiKey,
  createApp,
  createConfiguredChain,
  createToken,
} from "../../../test/factories";
import { createQuoteRow, createTransferRow } from "../../../test/transfers";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiKeyScope } from "../../../shared/constants";
import { swapQuoter } from "../../../shared/swapQuoter";
import { resetMocks } from "../../../test/mocks";
import { chainConfig } from "../../../db/schema";
import { client } from "../../../test/api";
import { eq } from "drizzle-orm";
import { db } from "../../../db";

describe("quotes and transfers API", () => {
  let appId: string;
  let chain: Awaited<ReturnType<typeof createConfiguredChain>>;
  let key: Awaited<ReturnType<typeof createApiKey>>;

  beforeEach(async () => {
    resetMocks();
    vi.restoreAllMocks();

    appId = (await createApp()).id;
    chain = await createConfiguredChain();
    await acceptChain(appId, chain.chain.id);
    key = await createApiKey(appId, {
      scopes: [ApiKeyScope.QuoteWrite, ApiKeyScope.TransferRead],
    });
  });

  describe("POST /api/quotes with a price", () => {
    it("prices a chain that settles in its USD token without a swap", async () => {
      const res = await client(key.credentials).post("/api/quotes", {
        chainId: chain.chain.id,
        sourceTokenAddress: chain.usdc.address,
        currency: "usd",
        price: "0.05",
      });

      expect(res.status).toBe(201);
      expect(res.json).toMatchObject({
        sourceAmount: "50000",
        targetAmount: "50000",
        sourceUsdAmount: "0.050000000000000000",
        paymentLinkId: null,
      });
    });

    it("prices a chain that settles in another token through the swap quoter", async () => {
      const gnot = await createToken(chain.chain.id, { decimals: 6 });
      await db
        .update(chainConfig)
        .set({ settlementTokenId: gnot.id })
        .where(eq(chainConfig.chainId, chain.chain.id));
      const quoter = vi
        .spyOn(swapQuoter, "quoteExactInput")
        .mockResolvedValue({ amount: 312_345n, feeTier: null, pool: "pool" });

      const res = await client(key.credentials).post("/api/quotes", {
        chainId: chain.chain.id,
        sourceTokenAddress: gnot.address,
        currency: "USD",
        price: "0.05",
      });

      expect(res.status).toBe(201);
      expect(quoter).toHaveBeenCalledWith(
        expect.objectContaining({
          tokenIn: chain.usdc.address,
          amountIn: 50_000n,
          tokenOut: gnot.address,
        }),
      );
      expect(res.json).toMatchObject({
        sourceAmount: "312345",
        targetAmount: "312345",
        sourceUsdAmount: "0.050000000000000000",
      });
    });

    it("still takes an exact amount", async () => {
      const res = await client(key.credentials).post("/api/quotes", {
        chainId: chain.chain.id,
        sourceTokenAddress: chain.usdc.address,
        amount: "1234",
      });

      expect(res.status).toBe(201);
      expect(res.json.sourceAmount).toBe("1234");
    });

    it.each([
      [
        "both an amount and a price",
        { amount: "1", currency: "USD", price: "1" },
      ],
      ["neither", {}],
      ["a price without a currency", { price: "1" }],
      ["a currency without a price", { amount: "1", currency: "USD" }],
    ])("refuses %s", async (_, fields) => {
      const res = await client(key.credentials).post("/api/quotes", {
        chainId: chain.chain.id,
        sourceTokenAddress: chain.usdc.address,
        ...fields,
      });

      expect(res.status).toBe(422);
    });

    it("refuses a currency without a price feed", async () => {
      const res = await client(key.credentials).post("/api/quotes", {
        chainId: chain.chain.id,
        sourceTokenAddress: chain.usdc.address,
        currency: "XYZ",
        price: "1",
      });

      expect(res.status).toBe(422);
      expect(res.json.error.message).toBe("XYZ is not a supported currency");
    });
  });

  describe("GET /api/transfers/payin/:address", () => {
    const transferIn = async (owner: string) => {
      const quote = await createQuoteRow({
        appId: owner,
        chainId: chain.chain.id,
        sourceTokenId: chain.usdc.id,
        targetTokenId: chain.usdc.id,
      });
      return createTransferRow({ appId: owner, quote });
    };

    it("finds the app's transfer by its pay-in address", async () => {
      const transfer = await transferIn(appId);

      const res = await client(key.credentials).get(
        `/api/transfers/payin/${transfer.payinAddress}`,
      );

      expect(res.status).toBe(200);
      expect(res.json).toMatchObject({
        id: transfer.id,
        payinAddress: transfer.payinAddress,
        quote: { id: transfer.quoteId },
      });
    });

    it("doesn't find another app's transfer", async () => {
      const other = await transferIn((await createApp()).id);

      const res = await client(key.credentials).get(
        `/api/transfers/payin/${other.payinAddress}`,
      );

      expect(res.status).toBe(404);
    });

    it("needs Transfer:Read", async () => {
      const transfer = await transferIn(appId);
      const quotesOnly = await createApiKey(appId, {
        scopes: [ApiKeyScope.QuoteWrite],
      });

      const res = await client(quotesOnly.credentials).get(
        `/api/transfers/payin/${transfer.payinAddress}`,
      );

      expect(res.status).toBe(403);
    });
  });
});
