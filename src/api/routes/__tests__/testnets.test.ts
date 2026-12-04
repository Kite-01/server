import {
  acceptChain,
  address,
  createApp,
  createChain,
  createConfiguredChain,
  createPaymentLink,
} from "../../../test/factories";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { call, client, rootCredentials } from "../../../test/api";
import { fakeActor, resetMocks } from "../../../test/mocks";
import { Uniswap } from "../../../sdks/Uniswap";
import { env } from "../../../shared/env";
import { Chains } from "../../../shared/chains/registry";

const root = client(rootCredentials());

const marksBeta = async () => {
  const { json } = await root.get("/api/chains/supported");
  for (const chain of json) {
    expect(chain.beta, chain.caip2Id).toBe(
      !!Chains[chain.caip2Id as keyof typeof Chains].beta,
    );
  }
};

describe("testnets", () => {
  beforeEach(() => {
    resetMocks();
  });

  afterEach(() => {
    env.KITE_IS_TESTNET = false;
  });

  it("offers only mainnets by default", async () => {
    const res = await root.get("/api/chains/supported");

    expect(res.status).toBe(200);
    expect(res.json.length).toBeGreaterThan(0);
    expect(res.json.every((chain: any) => !chain.testnet)).toBe(true);

    const created = await root.post("/api/chains", {
      caip2Id: "eip155:11155111",
    });
    expect(created.status).toBe(422);
  });

  it("marks a chain beta exactly when the registry does", marksBeta);

  it("offers NEAR mainnet and refuses NEAR testnet", async () => {
    const supported = await root.get("/api/chains/supported");
    expect(supported.json).toContainEqual(
      expect.objectContaining({
        caip2Id: "near:mainnet",
        chainId: null,
      }),
    );

    expect(
      (await root.post("/api/chains", { caip2Id: "near:mainnet" })).status,
    ).toBe(201);
    expect(
      (await root.post("/api/chains", { caip2Id: "near:testnet" })).status,
    ).toBe(422);
  });

  it("lists configured chains with their name and icon", async () => {
    await createConfiguredChain("eip155:8453");

    const res = await root.get("/api/chains");

    expect(res.status).toBe(200);
    expect(res.json.data).toEqual([
      expect.objectContaining({
        caip2Id: "eip155:8453",
        name: "Base",
        icon: expect.stringMatching(/^https:\/\/.+\/logo\.png$/),
      }),
    ]);
  });

  describe("with KITE_TESTNETS", () => {
    beforeEach(() => {
      env.KITE_IS_TESTNET = true;
    });

    it("marks a chain beta exactly when the registry does", marksBeta);

    it("offers only testnets", async () => {
      const res = await root.get("/api/chains/supported");

      expect(res.json.length).toBeGreaterThan(0);
      expect(
        res.json.every((chain: { testnet: boolean }) => chain.testnet === true),
      ).toBe(true);
    });

    it("adds a testnet and refuses a mainnet", async () => {
      const testnet = await root.post("/api/chains", {
        caip2Id: "eip155:10143",
      });
      expect(testnet.status).toBe(201);

      const mainnet = await root.post("/api/chains", {
        caip2Id: "eip155:8453",
      });
      expect(mainnet.status).toBe(422);
    });

    it("adds NEAR testnet, with no EVM chain id", async () => {
      const created = await root.post("/api/chains", {
        caip2Id: "near:testnet",
      });
      expect(created.status).toBe(201);

      const supported = await root.get("/api/chains/supported");
      expect(supported.json).toContainEqual(
        expect.objectContaining({
          caip2Id: "near:testnet",
          chainId: null,
          nativeCurrency: { name: "NEAR", symbol: "NEAR", decimals: 24 },
        }),
      );

      const mainnet = await root.post("/api/chains", {
        caip2Id: "near:mainnet",
      });
      expect(mainnet.status).toBe(422);
    });

    it("adds Gno.land's Onyx testnet, with no EVM chain id", async () => {
      const created = await root.post("/api/chains", {
        caip2Id: "gno:onyx-1",
      });
      expect(created.status).toBe(201);

      const supported = await root.get("/api/chains/supported");
      expect(supported.json).toContainEqual(
        expect.objectContaining({
          caip2Id: "gno:onyx-1",
          chainId: null,
          nativeCurrency: { name: "GNOT", symbol: "GNOT", decimals: 6 },
        }),
      );
    });

    it("adds Stellar testnet, with no EVM chain id", async () => {
      const created = await root.post("/api/chains", {
        caip2Id: "stellar:testnet",
      });
      expect(created.status).toBe(201);

      const supported = await root.get("/api/chains/supported");
      expect(supported.json).toContainEqual(
        expect.objectContaining({
          caip2Id: "stellar:testnet",
          chainId: null,
          nativeCurrency: {
            name: "Stellar Lumens",
            symbol: "XLM",
            decimals: 7,
          },
        }),
      );

      const mainnet = await root.post("/api/chains", {
        caip2Id: "stellar:pubnet",
      });
      expect(mainnet.status).toBe(422);
    });

    it("hides mainnet chains already in the database instead of failing", async () => {
      await createConfiguredChain("eip155:8453");
      const sepolia = await createChain("eip155:11155111");

      const full = await root.get("/api/chains/full");
      expect(full.json.map((chain: any) => chain.id)).toEqual([sepolia.id]);

      const info = await root.get("/api/overview/info");
      expect(info.status).toBe(200);
      expect(info.json.chains).toEqual([
        expect.objectContaining({ id: sepolia.id, name: "Sepolia" }),
      ]);
    });

    it("marks checkout networks as testnets", async () => {
      const sepolia = await createConfiguredChain("eip155:11155111");
      const app = await createApp();
      await acceptChain(app.id, sepolia.chain.id);
      const link = await createPaymentLink(app.id);

      const res = await call("GET", `/api/checkout/${link.id}`, {});

      expect(res.status).toBe(200);
      expect(res.json.chains).toEqual([
        expect.objectContaining({
          caip2Id: "eip155:11155111",
          name: "Sepolia",
          testnet: true,
        }),
      ]);
    });

    it("has no swap quotes where Uniswap isn't deployed", async () => {
      const quote = await new Uniswap().quoteExactInput({
        caip2Id: "eip155:31337",
        tokenIn: address(0x1),
        tokenOut: address(0x2),
        amountIn: 1_000_000n,
      });

      expect(quote).toBeNull();
      expect(fakeActor.ethCall).not.toHaveBeenCalled();
    });
  });
});
