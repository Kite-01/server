import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  acceptChain,
  createApiKey,
  createConfiguredChain,
  enableX402,
  IMPLEMENTATION,
} from "../../../test/factories";
import { fakeActor, resetMocks } from "../../../test/mocks";
import { payinFor } from "../../../test/transfers";
import { ApiKeyScope } from "../../../shared/constants";
import { common } from "../../../shared/common";
import { kite } from "../../../shared/kiteContract";
import { setupGnoChain } from "../../../test/gno";
import { client } from "../../../test/api";

describe("POST /x402/offers with a chain that can't be priced", () => {
  beforeEach(() => resetMocks());

  it("still offers the chains that answered", async () => {
    // Onyx's GnoSwap is mocked to fail below, standing in for an RPC 504.
    const { appId, chainId: gnoChainId } = await setupGnoChain();
    const { chain } = await createConfiguredChain("eip155:84532");
    await acceptChain(appId, chain.id);
    await enableX402(appId, chain.id);
    await enableX402(appId, gnoChainId);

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
      async (_client, _factory, struct) =>
        payinFor(common.bytes32ToUuid(struct.id)!),
    );
    vi.spyOn(kite, "simulateFactoryCall").mockResolvedValue({ ok: true });
    vi.spyOn(kite, "getImplementation").mockResolvedValue(IMPLEMENTATION);

    const key = await createApiKey(appId, {
      scopes: [ApiKeyScope.x402],
    });
    const res = await client(key.credentials).post("/api/x402/offers", {
      price: "0.01",
      currency: "USD",
    });

    expect(res.status).toBe(200);
    expect(
      res.json.accepts.map((accept: { network: string }) => accept.network),
    ).toEqual(["eip155:84532"]);
  });

  it("answers 503, not 500, when every chain fails", async () => {
    const { appId, chainId } = await setupGnoChain();
    await enableX402(appId, chainId);

    const key = await createApiKey(appId, {
      scopes: [ApiKeyScope.x402],
    });
    const res = await client(key.credentials).post("/api/x402/offers", {
      price: "0.01",
      currency: "USD",
    });

    expect(res.status).toBe(503);
    expect(res.json.error.code).toBe("ServiceUnavailable");
  });
});
