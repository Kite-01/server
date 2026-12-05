import {
  acceptChain,
  createApiKey,
  createApp,
  createConfiguredChain,
  createFee,
} from "../../../test/factories";
import { createQuoteRow, createTransferRow } from "../../../test/transfers";
import { beforeEach, describe, expect, it } from "vitest";
import {
  ApiKeyScope,
  QuoteChannel,
  WebhookCategory,
} from "../../../shared/constants";
import { client, rootCredentials } from "../../../test/api";
import {
  app,
  appChain,
  appX402Chain,
  event,
  fee,
  priceFeed,
  quote,
  transfer,
} from "../../../db/schema";
import { fakeActor, resetMocks } from "../../../test/mocks";
import { eq, sql } from "drizzle-orm";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { db } from "../../../db";

describe("system webhooks and events", () => {
  let appId: string;
  let key: Awaited<ReturnType<typeof createApiKey>>;

  const body = (categories: WebhookCategory[]) => ({
    url: "https://kiteapp.example/api/kite-webhook",
    label: "kiteapp",
    categories,
  });

  beforeEach(async () => {
    resetMocks();
    appId = (await createApp()).id;
    key = await createApiKey(appId, {
      scopes: [
        ApiKeyScope.WebhookRead,
        ApiKeyScope.WebhookWrite,
        ApiKeyScope.WebhookDelete,
      ],
    });
  });

  it("manages system webhooks with the root key only", async () => {
    const app_ = client(key.credentials);
    expect((await app_.get("/api/webhooks/system")).status).toBe(403);
    expect(
      (await app_.post("/api/webhooks/system", body([WebhookCategory.Chain])))
        .status,
    ).toBe(403);

    const root = client(rootCredentials());
    const created = await root.post(
      "/api/webhooks/system",
      body([WebhookCategory.Chain]),
    );
    expect(created.status).toBe(201);
    expect(created.json).toMatchObject({ appId: null });
    expect(created.json.signingKey).toMatch(/^whsec_/);

    const updated = await root.patch(
      `/api/webhooks/system/${created.json.id}`,
      { label: "renamed" },
    );
    expect(updated.json.label).toBe("renamed");

    const listed = await root.get("/api/webhooks/system");
    expect(listed.json.data.map((w: { id: string }) => w.id)).toEqual([
      created.json.id,
    ]);

    // never reachable through the app routes, nor listed with the apps' webhooks
    expect((await app_.delete(`/api/webhooks/${created.json.id}`)).status).toBe(
      404,
    );
    expect((await app_.get("/api/webhooks")).json.data).toEqual([]);
    expect((await root.get("/api/webhooks")).json.data).toEqual([]);

    const deleted = await root.delete(
      `/api/webhooks/system/${created.json.id}`,
    );
    expect(deleted.status).toBe(200);
  });

  it("keeps system categories and app categories apart", async () => {
    const system = await client(rootCredentials()).post(
      "/api/webhooks/system",
      body([WebhookCategory.Chain, WebhookCategory.Transfer]),
    );
    expect(system.status).toBe(400);

    const forApp = await client(key.credentials).post(
      "/api/webhooks",
      body([WebhookCategory.Chain]),
    );
    expect(forApp.status).toBe(400);
    expect(forApp.json.error.message).toContain("only for system webhooks");
  });

  it("records apps, price feeds and fees as system events", async () => {
    const root = client(rootCredentials());
    const { chain } = await createConfiguredChain();
    const events = async (category: WebhookCategory) =>
      (
        await db
          .select()
          .from(event)
          .where(eq(event.category, category))
          .orderBy(event.createdAt)
      ).map((e) => [e.appId, e.currentCategoryStatus, e.data]);

    const created = await root.post("/api/apps", { name: "Shop" });
    await client(rootCredentials(created.json.id)).delete("/api/apps");
    expect(await events(WebhookCategory.App)).toEqual([
      [null, "Created", { appId: created.json.id, name: "Shop" }],
      [null, "Deleted", { appId: created.json.id, name: "Shop" }],
    ]);

    const systemFee = await root.post("/api/fees", {
      chainId: chain.id,
      label: "Platform",
      type: "Variable",
      value: "50",
      condition: {},
    });
    await root.patch(`/api/fees/${systemFee.json.id}`, { value: "40" });
    await root.delete(`/api/fees/${systemFee.json.id}`);
    expect(
      (await events(WebhookCategory.Fee)).map(([appId, status, data]) => [
        appId,
        status,
        (data as { value: string }).value,
      ]),
    ).toEqual([
      [null, "Created", "50"],
      [null, "Updated", "40"],
      [null, "Deleted", "40"],
    ]);

    fakeActor.publicClient.mockResolvedValue({
      multicall: async () => [{ result: "EUR / USD" }, { result: 8 }],
    });
    const feed = await root.post("/api/price-feeds", {
      chainId: chain.id,
      address: "0x0000000000000000000000000000000000000001",
    });
    expect(feed.status).toBe(201);
    await root.delete(`/api/price-feeds/${feed.json.id}`);
    expect(
      (await events(WebhookCategory.PriceFeed)).map(([, status, data]) => [
        status,
        (data as { baseCurrency: string }).baseCurrency,
      ]),
    ).toEqual([
      ["Created", "EUR"],
      ["Deleted", "EUR"],
    ]);
    expect(await db.select().from(priceFeed)).toEqual([]);
  });

  it("never shows system events in an app's event list", async () => {
    await db.insert(event).values({
      appId: null,
      category: WebhookCategory.Chain,
      currentCategoryStatus: "Live",
      data: {},
    });
    await db.insert(event).values({
      appId,
      category: WebhookCategory.Transfer,
      currentCategoryStatus: "Created",
      data: {},
    });

    const forApp = await client(rootCredentials(appId)).get(
      "/api/overview/events",
    );
    expect(forApp.json.data.map((e: { appId: string }) => e.appId)).toEqual([
      appId,
    ]);

    const all = await client(rootCredentials()).get("/api/overview/events");
    expect(all.json.data).toHaveLength(1);

    const system = await client(rootCredentials()).get("/api/overview/events", {
      system: "true",
    });
    expect(system.json.data).toEqual([
      expect.objectContaining({ appId: null, category: "Chain" }),
    ]);
  });
});

describe("x402 backfill migration", () => {
  const backfill = () => {
    const file = readFileSync(
      join(__dirname, "../../../../drizzle/0017_x402_toggles.sql"),
      "utf8",
    );
    const statements = file
      .split("--> statement-breakpoint")
      .map((s) => s.trim())
      .filter((s) => /^(UPDATE|INSERT)/.test(s));

    expect(statements).toHaveLength(5);
    return statements;
  };

  it("keeps x402 for apps that used it, on the chains they used, and nowhere else", async () => {
    const base = await createConfiguredChain();
    const optimism = await createConfiguredChain("eip155:10");
    const user = (await createApp()).id;
    const other = (await createApp()).id;
    for (const id of [user, other]) {
      await acceptChain(id, base.chain.id);
      await acceptChain(id, optimism.chain.id);
    }

    const q = await createQuoteRow({
      appId: user,
      chainId: base.chain.id,
      sourceTokenId: base.usdc.id,
      targetTokenId: base.usdc.id,
    });
    const offer = await createTransferRow({ appId: user, quote: q });
    await db
      .update(transfer)
      .set({ x402Offer: true })
      .where(eq(transfer.id, offer.id));
    const plain = await createQuoteRow({
      appId: other,
      chainId: base.chain.id,
      sourceTokenId: base.usdc.id,
      targetTokenId: base.usdc.id,
    });
    await createTransferRow({ appId: other, quote: plain });

    const kiteFee = await createFee(base.chain.id, {
      condition: { sourceAmount: { _gte: "1" } },
    });
    const appFee = await createFee(base.chain.id, { appId: user });

    for (const statement of backfill()) {
      await db.execute(sql.raw(statement));
    }

    const apps = await db.select().from(app);
    expect(
      Object.fromEntries(apps.map((row) => [row.id, row.x402Enabled])),
    ).toEqual({ [user]: true, [other]: false });
    expect(await db.select().from(appX402Chain)).toEqual([
      expect.objectContaining({ appId: user, chainId: base.chain.id }),
    ]);
    const enabled = await db
      .select()
      .from(appChain)
      .where(eq(appChain.x402Enabled, true));
    expect(enabled).toEqual([
      expect.objectContaining({ appId: user, chainId: base.chain.id }),
    ]);

    const [migrated] = await db.select().from(quote).where(eq(quote.id, q.id));
    expect(migrated.channel).toBe(QuoteChannel.x402);
    const [untouched] = await db
      .select()
      .from(quote)
      .where(eq(quote.id, plain.id));
    expect(untouched.channel).toBe(QuoteChannel.Checkout);

    const fees = Object.fromEntries(
      (await db.select().from(fee)).map((row) => [row.id, row.condition]),
    );
    expect(fees[kiteFee.id]).toEqual({
      sourceAmount: { _gte: "1" },
      channel: { _eq: "checkout" },
    });
    expect(fees[appFee.id]).toEqual({});
  });
});
