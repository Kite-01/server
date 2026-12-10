import { createQuoteRow, createTransferRow } from "../../../test/transfers";
import { createApp, createConfiguredChain } from "../../../test/factories";
import { beforeEach, describe, expect, it } from "vitest";
import { x402Resource, transfer } from "../../../db/schema";
import { call } from "../../../test/api";
import { eq } from "drizzle-orm";
import { db } from "../../../db";

describe("x402 discovery API", () => {
  let appId: string;
  let otherAppId: string;
  let chainId: string;
  let tokenId: string;

  beforeEach(async () => {
    appId = (await createApp()).id;
    otherAppId = (await createApp()).id;
    const configured = await createConfiguredChain();
    chainId = configured.chain.id;
    tokenId = configured.usdc.id;
  });

  const resource = async (
    ownerAppId: string,
    url: string,
    lastSettledAt = new Date(),
    values: Partial<typeof x402Resource.$inferInsert> = {},
  ) => {
    const [row] = await db
      .insert(x402Resource)
      .values({
        appId: ownerAppId,
        url,
        accepts: [{ network: "eip155:8453" }],
        extensions: { bazaar: {} },
        lastSettledAt,
        ...values,
      })
      .returning();
    return row;
  };

  const callForResource = async (
    row: typeof x402Resource.$inferSelect,
    input: {
      ageHours: number;
      payer: string;
      usd: string;
    },
  ) => {
    const quote = await createQuoteRow({
      appId: row.appId,
      chainId,
      sourceTokenId: tokenId,
      targetTokenId: tokenId,
      targetUsdAmount: input.usd,
    });
    const transferRow = await createTransferRow({
      appId: row.appId,
      quote,
    });
    await db
      .update(transfer)
      .set({
        x402ResourceId: row.id,
        x402SettledAt: new Date(Date.now() - input.ageHours * 60 * 60 * 1000),
        x402Payer: input.payer,
      })
      .where(eq(transfer.id, transferRow.id));
  };

  it("is public and reports call, payer, returning-payer, and USD metrics", async () => {
    const listed = await resource(appId, "https://api.example.com/weather");
    await callForResource(listed, {
      ageHours: 2,
      payer: "0xABC",
      usd: "1.25",
    });
    await callForResource(listed, {
      ageHours: 48,
      payer: "0xabc",
      usd: "2.50",
    });
    await callForResource(listed, {
      ageHours: 240,
      payer: "0xdef",
      usd: "3.10",
    });

    const response = await call("GET", "/api/x402/discovery/resources", {});

    expect(response.status).toBe(200);
    expect(response.json).toMatchObject({
      x402Version: 2,
      items: [
        {
          resource: listed.url,
          type: "http",
          x402Version: 2,
          extensions: { bazaar: {} },
          quality: {
            l24HoursTotalCalls: 1,
            l24HoursUniquePayers: 1,
            l7DaysTotalCalls: 2,
            l7DaysUniquePayers: 1,
            l30DaysTotalCalls: 3,
            l30DaysUniquePayers: 2,
            l30DaysReturningPayers: 1,
            l30DaysVolumeUsd: "6.85",
          },
        },
      ],
      pagination: { limit: 20, offset: 0, total: 1 },
    });
  });

  it("filters by app, paginates ranked rows, and hides resources older than 30 days", async () => {
    const best = await resource(appId, "https://api.example.com/best");
    await callForResource(best, {
      ageHours: 2,
      payer: "0x1",
      usd: "1",
    });
    await callForResource(best, {
      ageHours: 3,
      payer: "0x2",
      usd: "1",
    });

    const next = await resource(appId, "https://api.example.com/next");
    await callForResource(next, {
      ageHours: 4,
      payer: "0x3",
      usd: "1",
    });
    await resource(
      appId,
      "https://api.example.com/old",
      new Date(Date.now() - 31 * 24 * 60 * 60 * 1000),
    );

    const other = await resource(otherAppId, "https://api.example.com/other");
    await callForResource(other, {
      ageHours: 5,
      payer: "0x4",
      usd: "1",
    });

    const paged = await call(
      "GET",
      `/api/x402/discovery/resources?appId=${appId}&limit=1&offset=1`,
      {},
    );
    expect(paged.status).toBe(200);
    expect(
      paged.json.items.map((item: { resource: string }) => item.resource),
    ).toEqual([next.url]);
    expect(paged.json.pagination).toEqual({ limit: 1, offset: 1, total: 2 });

    const allApps = await call("GET", "/api/x402/discovery/resources", {});
    expect(allApps.json.pagination.total).toBe(3);
  });

  it("filters by the standard payTo, scheme, network and extensions parameters", async () => {
    const base = await resource(
      appId,
      "https://api.example.com/base",
      undefined,
      {
        mimeType: "application/json",
        accepts: [{ scheme: "exact", network: "eip155:8453", payTo: "0xbase" }],
        extensions: { bazaar: {}, "payment-identifier": {} },
      },
    );
    await callForResource(base, { ageHours: 1, payer: "0x1", usd: "1" });

    const stellar = await resource(
      appId,
      "https://api.example.com/stellar",
      undefined,
      {
        accepts: [
          { scheme: "exact", network: "stellar:pubnet", payTo: "CSTELLAR" },
        ],
      },
    );
    await callForResource(stellar, { ageHours: 1, payer: "0x2", usd: "1" });

    const urls = async (query: string) => {
      const response = await call(
        "GET",
        `/api/x402/discovery/resources?${query}`,
        {},
      );
      expect(response.status).toBe(200);
      return response.json.items.map(
        (item: { resource: string }) => item.resource,
      );
    };

    expect(await urls("network=stellar:pubnet")).toEqual([stellar.url]);
    expect(await urls("payTo=0xbase")).toEqual([base.url]);
    expect(await urls("scheme=exact")).toHaveLength(2);
    expect(await urls("scheme=upto")).toEqual([]);
    expect(await urls("extensions=payment-identifier")).toEqual([base.url]);

    const [item] = (
      await call("GET", "/api/x402/discovery/resources?payTo=0xbase", {})
    ).json.items;
    expect(item.mimeType).toBe("application/json");
  });

  it("rejects unsupported resource types", async () => {
    const response = await call(
      "GET",
      "/api/x402/discovery/resources?type=websocket",
      {},
    );

    expect(response.status).toBe(422);
  });
});
