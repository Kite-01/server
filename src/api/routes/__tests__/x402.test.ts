import {
  acceptChain,
  createApiKey,
  createApp,
  createConfiguredChain,
  address,
  USDC,
  IMPLEMENTATION,
} from "../../../test/factories";
import {
  fakeActor,
  fakeStellarActor,
  operatorAddress,
  resetMocks,
} from "../../../test/mocks";
import {
  createQuoteRow,
  createTransferRow,
  payinFor,
} from "../../../test/transfers";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { declarePaymentIdentifierExtension } from "@x402/extensions/payment-identifier";
import { enableChainX402, enableX402 } from "../../../test/factories";
import { ApiKeyScope, QuoteChannel } from "../../../shared/constants";
import {
  quote as quoteTable,
  transfer as transferTable,
} from "../../../db/schema";
import { x402OfferRenewals } from "../../../services/x402Offer.service";
import { client, rootCredentials } from "../../../test/api";
import { common } from "../../../shared/common";
import { kite } from "../../../shared/kiteContract";
import { eq } from "drizzle-orm";
import { db } from "../../../db";

const facilitator = vi.hoisted(() => ({
  verify: vi.fn(),
  settle: vi.fn(),
}));

vi.mock("@x402/core/facilitator", () => ({
  x402Facilitator: class {
    register() {
      return this;
    }
    verify = facilitator.verify;
    settle = facilitator.settle;
  },
}));

vi.mock("@x402/evm/exact/facilitator", () => ({
  ExactEvmScheme: class {},
}));

const PAYER = address(0x9a7);

describe("x402 API", () => {
  let appId: string;
  let chainId: string;
  let tokenId: string;
  let transferRow: Awaited<ReturnType<typeof createTransferRow>>;
  let key: Awaited<ReturnType<typeof createApiKey>>;

  beforeEach(async () => {
    resetMocks();
    facilitator.verify
      .mockReset()
      .mockResolvedValue({ isValid: true, payer: PAYER });
    facilitator.settle.mockReset().mockResolvedValue({
      success: true,
      payer: PAYER,
      transaction: "0xsettled",
      network: "eip155:8453",
    });
    fakeActor.publicClient.mockResolvedValue({
      multicall: vi
        .fn()
        .mockResolvedValue([
          { result: "USD Coin" },
          { result: "2" },
          { result: false },
        ]),
    });

    const app = await createApp();
    appId = app.id;

    const { chain, usdc } = await createConfiguredChain();
    chainId = chain.id;
    tokenId = usdc.id;
    await acceptChain(appId, chainId);
    await enableX402(appId, chainId);
    const quote = await createQuoteRow({
      channel: QuoteChannel.x402,
      appId,
      chainId: chain.id,
      sourceTokenId: usdc.id,
      targetTokenId: usdc.id,
    });

    transferRow = await createTransferRow({
      appId,
      quote,
      refundAddress: operatorAddress,
    });

    key = await createApiKey(appId, {
      scopes: [ApiKeyScope.x402],
    });
  });

  const body = () => {
    const requirements = {
      scheme: "exact",
      network: "eip155:8453",
      asset: USDC,
      amount: "1000000",
      payTo: transferRow.payinAddress,
      maxTimeoutSeconds: 60,
      extra: {
        name: "USD Coin",
        version: "2",
      },
    };

    return {
      x402Version: 2,
      paymentRequirements: requirements,
      paymentPayload: {
        x402Version: 2,
        accepted: requirements,
        payload: {
          signature: `0x${"ab".repeat(65)}`,
          authorization: {
            from: PAYER,
            to: transferRow.payinAddress,
            value: "1000000",
            validAfter: "0",
            validBefore: String(Math.floor(Date.now() / 1000) + 60),
            nonce: `0x${"11".repeat(32)}`,
          },
        },
      },
    };
  };

  it("advertises payment kinds on the chains the app takes payments on", async () => {
    const other = await createConfiguredChain("eip155:10");
    await acceptChain(appId, other.chain.id);
    await enableChainX402(other.chain.id);

    const res = await client(key.credentials).get("/api/x402/supported");

    expect(res.status).toBe(200);
    expect(res.json.kinds).toEqual([
      expect.objectContaining({
        scheme: "exact",
        network: "eip155:8453",
      }),
    ]);

    expect(res.json.signers).toEqual({
      "eip155:*": [operatorAddress],
      "stellar:*": [fakeStellarActor.keypair(1).publicKey()],
    });
    expect(res.json.extensions).toEqual(["bazaar", "payment-identifier"]);
  });

  it("advertises every chain with x402 on to the root key", async () => {
    const other = await createConfiguredChain("eip155:10");
    await enableChainX402(other.chain.id);
    await createConfiguredChain("eip155:137");

    const res = await client(rootCredentials()).get("/api/x402/supported");

    expect(
      res.json.kinds.map((kind: { network: string }) => kind.network).sort(),
    ).toEqual(["eip155:10", "eip155:8453"]);
  });

  it("needs the x402 scope to list payment kinds", async () => {
    const other = await createApiKey(appId, {
      scopes: [ApiKeyScope.QuoteRead],
    });

    const res = await client(other.credentials).get("/api/x402/supported");
    expect(res.status).toBe(403);
  });

  it("serves payment requirements for a transfer", async () => {
    const res = await client(key.credentials).get(
      `/api/x402/transfer/${transferRow.id}/requirements`,
    );

    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({
      scheme: "exact",
      asset: USDC,
      amount: "1000000",
      payTo: transferRow.payinAddress,
    });
  });

  it("verifies and settles payments", async () => {
    const api = client(key.credentials);

    const verified = await api.post("/api/x402/verify", body());
    expect(verified).toMatchObject({
      status: 200,
      json: {
        isValid: true,
      },
    });

    const settled = await api.post("/api/x402/settle", body());
    expect(settled).toMatchObject({
      status: 200,
      json: {
        success: true,
        transaction: "0xsettled",
      },
    });
  });

  it("returns 409 when an app reuses a payment id on another transfer", async () => {
    const makeBody = (row: typeof transferRow) => {
      const request = body();
      const requirements = {
        ...request.paymentRequirements,
        payTo: row.payinAddress,
      };

      return {
        ...request,
        paymentRequirements: requirements,
        paymentPayload: {
          ...request.paymentPayload,
          accepted: requirements,
          payload: {
            ...request.paymentPayload.payload,
            authorization: {
              ...request.paymentPayload.payload.authorization,
              to: row.payinAddress,
            },
          },
          extensions: {
            "payment-identifier": {
              ...declarePaymentIdentifierExtension(false),
              info: {
                required: false,
                id: "pay_1234567890123456",
              },
            },
          },
        },
      };
    };

    const api = client(key.credentials);
    const first = await api.post("/api/x402/settle", makeBody(transferRow));
    expect(first.status).toBe(200);

    const quote = await createQuoteRow({
      channel: QuoteChannel.x402,
      appId,
      chainId,
      sourceTokenId: tokenId,
      targetTokenId: tokenId,
    });

    const second = await createTransferRow({
      appId,
      quote,
      refundAddress: operatorAddress,
    });

    const duplicate = await api.post("/api/x402/settle", makeBody(second));
    expect(duplicate.status).toBe(200);
    expect(duplicate.json).toMatchObject({
      success: false,
      errorReason: "payment_identifier_conflict",
      errorMessage: "Payment identifier is already used",
      transaction: "",
    });
    expect(facilitator.settle).toHaveBeenCalledTimes(1);
  });

  it("requires the x402 scope", async () => {
    const other = await createApiKey(appId, {
      scopes: [ApiKeyScope.QuoteRead],
    });

    const res = await client(other.credentials).post(
      "/api/x402/settle",
      body(),
    );

    expect(res.status).toBe(403);
  });

  it("does not settle payments for another app's transfer", async () => {
    const app = await createApp();
    const otherKey = await createApiKey(app.id, {
      scopes: [ApiKeyScope.x402],
    });

    const res = await client(otherKey.credentials).post(
      "/api/x402/settle",
      body(),
    );

    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({
      success: false,
      errorReason: "unknown_pay_to",
      transaction: "",
      network: body().paymentRequirements.network,
    });
    expect(facilitator.settle).not.toHaveBeenCalled();
  });

  it("refuses mismatched payment terms as an invalid payment", async () => {
    const wrong = body();
    wrong.paymentRequirements.amount = "5";

    const res = await client(key.credentials).post("/api/x402/verify", wrong);

    expect(res.status).toBe(200);
    expect(res.json).toEqual({
      isValid: false,
      invalidReason: "invalid_payment_requirements",
      invalidMessage: "Payment amount does not match the quote",
      payer: wrong.paymentPayload.payload.authorization.from,
    });
  });

  it("refuses a malformed payload as invalid_payload", async () => {
    const res = await client(key.credentials).post("/api/x402/verify", {
      x402Version: 2,
      paymentPayload: { x402Version: 2, payload: {} },
      paymentRequirements: {},
    });

    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({
      isValid: false,
      invalidReason: "invalid_payload",
    });
  });

  it("opens transfers as offers, hidden from the transfer list until paid", async () => {
    vi.spyOn(kite, "predictAddress").mockImplementation(
      async (_client, _factory, struct) =>
        payinFor(common.bytes32ToUuid(struct.id)!),
    );
    vi.spyOn(kite, "simulateFactoryCall").mockResolvedValue({ ok: true });
    vi.spyOn(kite, "getImplementation").mockResolvedValue(IMPLEMENTATION);

    const other = await createConfiguredChain("eip155:10");
    await acceptChain(appId, other.chain.id);
    await enableX402(appId, other.chain.id);
    const quote = await createQuoteRow({
      channel: QuoteChannel.x402,
      appId,
      chainId: other.chain.id,
      sourceTokenId: other.usdc.id,
      targetTokenId: other.usdc.id,
    });

    const res = await client(key.credentials).post("/api/x402/pay", {
      quoteId: quote.id,
    });

    expect(res.status).toBe(201);
    const row = await db.query.transfer.findFirst({
      where: eq(transferTable.id, res.json.id),
    });
    expect(row).toMatchObject({ x402Offer: true, trackedBy: [] });

    const listed = async () => {
      const list = await client(rootCredentials(appId)).get("/api/transfers");
      return list.json.data.map((t: { id: string }) => t.id);
    };
    expect(await listed()).not.toContain(res.json.id);

    await db
      .update(transferTable)
      .set({ x402AuthorizationNonce: "0x01" })
      .where(eq(transferTable.id, res.json.id));
    expect(await listed()).toContain(res.json.id);
  });

  it("lets the root key act for an app", async () => {
    const res = await client(rootCredentials(appId)).post(
      "/api/x402/verify",
      body(),
    );

    expect(res.status).toBe(200);
  });

  describe("POST /x402/offers", () => {
    const offers = (body: Record<string, unknown>) =>
      client(key.credentials).post("/api/x402/offers", body);

    it("opens one offer per network for a price, and reuses it", async () => {
      const first = await offers({ price: "0.01", currency: "usd" });

      expect(first.status).toBe(200);
      expect(first.json.accepts).toEqual([
        expect.objectContaining({
          scheme: "exact",
          network: "eip155:8453",
          asset: USDC,
          amount: "10000",
        }),
      ]);
      expect(first.json.networks["eip155:8453"]).toMatchObject({
        symbol: "USDC",
        decimals: 6,
      });

      const again = await offers({ price: "0.010", currency: "USD" });
      expect(again.json.accepts[0].payTo).toBe(first.json.accepts[0].payTo);

      const other = await offers({ price: "0.02", currency: "USD" });
      expect(other.json.accepts[0].payTo).not.toBe(first.json.accepts[0].payTo);
      expect(other.json.accepts[0].amount).toBe("20000");
    });

    it("renews an offer before it stops being reused", async () => {
      const first = await offers({ price: "0.01", currency: "USD" });
      const payTo = first.json.accepts[0].payTo;
      const offered = await db.query.transfer.findFirst({
        where: eq(transferTable.payinAddress, payTo),
      });
      await db
        .update(quoteTable)
        .set({ expiresAt: new Date(Date.now() + common.toMs(180)) })
        .where(eq(quoteTable.id, offered!.quoteId));

      const still = await offers({ price: "0.01", currency: "USD" });
      expect(still.json.accepts[0].payTo).toBe(payTo);
      await x402OfferRenewals();

      const next = await offers({ price: "0.01", currency: "USD" });
      expect(next.json.accepts[0].payTo).not.toBe(payTo);
    });

    it("offers only the networks asked for", async () => {
      const res = await offers({
        price: "1",
        currency: "USD",
        networks: ["eip155:10"],
      });

      expect(res.status).toBe(409);
    });

    it("keeps offers separate for each network scope", async () => {
      vi.spyOn(kite, "predictAddress").mockImplementation(
        async (_client, _factory, struct) =>
          payinFor(common.bytes32ToUuid(struct.id)!),
      );
      vi.spyOn(kite, "simulateFactoryCall").mockResolvedValue({ ok: true });
      vi.spyOn(kite, "getImplementation").mockResolvedValue(IMPLEMENTATION);

      const other = await createConfiguredChain("eip155:10");
      await acceptChain(appId, other.chain.id);
      await enableX402(appId, other.chain.id);

      const all = await offers({ price: "0.01", currency: "USD" });
      const withoutBase = await offers({
        price: "0.01",
        currency: "USD",
        exclude: ["eip155:8453"],
      });

      expect(all.status).toBe(200);
      expect(
        all.json.accepts.map((accept: { network: string }) => accept.network),
      ).toEqual(["eip155:10", "eip155:8453"]);
      expect(withoutBase.status).toBe(200);
      expect(
        withoutBase.json.accepts.map(
          (accept: { network: string }) => accept.network,
        ),
      ).toEqual(["eip155:10"]);

      const otherAll = all.json.accepts.find(
        (accept: { network: string }) => accept.network === "eip155:10",
      );
      expect(withoutBase.json.accepts[0].payTo).not.toBe(otherAll.payTo);

      const again = await offers({
        price: "0.01",
        currency: "USD",
        exclude: ["eip155:8453"],
      });
      expect(again.json.accepts[0].payTo).toBe(
        withoutBase.json.accepts[0].payTo,
      );
    });

    it("refuses a currency without a price feed", async () => {
      const res = await offers({ price: "1", currency: "XYZ" });

      expect(res.status).toBe(422);
    });
  });
});
