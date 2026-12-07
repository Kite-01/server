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
  nearOperator,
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
import { transfer as transferTable } from "../../../db/schema";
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
      "near:*": [nearOperator],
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
    expect(duplicate.status).toBe(409);
    expect(duplicate.json.error.code).toBe("Conflict");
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

    expect(res.status).toBe(404);
    expect(facilitator.settle).not.toHaveBeenCalled();
  });

  it("reports mismatched payment terms as a conflict", async () => {
    const wrong = body();
    wrong.paymentRequirements.amount = "5";

    const res = await client(key.credentials).post("/api/x402/verify", wrong);

    expect(res.status).toBe(409);
    expect(res.json.error.code).toBe("PreconditionFailed");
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
});
