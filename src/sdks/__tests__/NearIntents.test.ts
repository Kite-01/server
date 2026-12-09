import { beforeEach, describe, expect, it, vi } from "vitest";
import { NearIntents } from "../NearIntents";
import { KeyVars } from "../../shared/constants";
import { USDC } from "../../test/factories";

vi.unmock("../NearIntents");

const http = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  headers: [] as Record<string, string>[],
}));

vi.mock("../Http", () => ({
  Http: class {
    constructor(_baseURL: string, headers: Record<string, string>) {
      http.headers.push(headers);
    }

    get = http.get;
    post = http.post;
  },
}));

const BASE_USDC = `nep141:base-${USDC.toLowerCase()}.omft.near`;
const options = {
  variables: {
    [KeyVars.NearIntentsApiKey]: "key",
  },
};

describe("NearIntents", () => {
  beforeEach(() => {
    http.get.mockReset().mockResolvedValue({
      isOk: true,
      data: [
        {
          assetId: BASE_USDC,
          blockchain: "base",
          symbol: "USDC",
          decimals: 6,
          contractAddress: USDC.toLowerCase(),
          coingeckoId: "usd-coin",
        },
        {
          assetId: "nep141:xlayer.omft.near",
          blockchain: "xlayer",
          symbol: "OKB",
          decimals: 18,
          contractAddress: null,
          coingeckoId: "okb",
        },
        {
          assetId: "nep141:unknown.omft.near",
          blockchain: "newchain",
          symbol: "NEW",
          decimals: 18,
        },
      ],
    });
    http.post.mockReset();
    http.headers.length = 0;
  });

  it("finds a token's asset id", async () => {
    const client = new NearIntents();

    expect(await client.getAssetId("eip155:8453", USDC, options)).toBe(
      BASE_USDC,
    );

    expect(
      await client.getAssetId("eip155:8453", `0x${"0".repeat(40)}`, options),
    ).toBeNull();

    expect(await client.getAssetId("eip155:130", USDC, options)).toBeNull();

    expect(http.headers[0]["X-API-Key"]).toBe("key");
  });

  it("names each token's chain with an icon, and skips chains it doesn't know", async () => {
    const tokens = await new NearIntents().getTokensWithIcons(options);

    expect(tokens).toEqual([
      expect.objectContaining({
        assetId: BASE_USDC,
        icon: expect.stringContaining("coingecko.com"),
        chain: {
          id: "base",
          name: "Base",
          icon: expect.stringContaining("/blockchains/base/info/logo.png"),
        },
      }),

      expect.objectContaining({
        symbol: "OKB",
        chain: expect.objectContaining({
          name: "X Layer",
        }),
      }),
    ]);
  });

  it("needs the API key", async () => {
    await expect(
      new NearIntents().getTokens({
        variables: {},
      }),
    ).rejects.toThrow();
  });
});
