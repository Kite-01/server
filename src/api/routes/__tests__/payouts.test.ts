import { beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import {
  acceptChain,
  address,
  createApiKey,
  createApp,
  createConfiguredChain,
} from "../../../test/factories";
import { client, rootCredentials } from "../../../test/api";
import { createQuoteRow, createTransferRow } from "../../../test/transfers";
import { resetMocks } from "../../../test/mocks";
import { payout, token } from "../../../db/schema";
import { ApiKeyScope, PayoutStatus } from "../../../shared/constants";
import { db } from "../../../db";

const BASE_USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";

describe("payout API", () => {
  let appId: string;
  let base: Awaited<ReturnType<typeof createConfiguredChain>>;
  let bsc: Awaited<ReturnType<typeof createConfiguredChain>>;
  let key: Awaited<ReturnType<typeof createApiKey>>;

  beforeEach(async () => {
    resetMocks();
    appId = (await createApp()).id;
    base = await createConfiguredChain("eip155:8453");
    await db
      .update(token)
      .set({ address: BASE_USDC })
      .where(eq(token.id, base.usdc.id));
    bsc = await createConfiguredChain("eip155:56");
    key = await createApiKey(appId, {
      scopes: [ApiKeyScope.AppWrite, ApiKeyScope.TransferRead],
    });
  });

  it("lists which chains pay out", async () => {
    const root = client(rootCredentials());
    const supported = await root.get("/api/chains/supported");
    expect(supported.status).toBe(200);
    expect(
      supported.json.find(
        (c: { caip2Id: string }) => c.caip2Id === "eip155:8453",
      ),
    ).toMatchObject({ cctpPayout: true, cctpDomain: 6 });
    expect(
      supported.json.find(
        (c: { caip2Id: string }) => c.caip2Id === "eip155:56",
      ),
    ).toMatchObject({ cctpPayout: false, cctpDomain: null });

    const configured = await root.get("/api/chains");
    expect(configured.status).toBe(200);
    expect(
      configured.json.data.map((c: { cctpPayout: boolean }) => c.cctpPayout),
    ).toEqual(expect.arrayContaining([true, false]));

    const full = await root.get("/api/chains/full");
    expect(full.status).toBe(200);
    expect(
      full.json.find((c: { id: string }) => c.id === bsc.chain.id),
    ).toMatchObject({
      cctp: null,
      cctpPayout: false,
      noPayoutReason: "NoCctpRoute",
    });
  });

  it("saves a payout, and adds a chain without a route all the same", async () => {
    const api = client(key.credentials);
    const saved = await api.patch("/api/apps", {
      payoutChainId: base.chain.id,
      payoutAddress: address(0xb0a7),
    });
    expect(saved.status).toBe(200);
    expect(saved.json).toMatchObject({
      payoutChainId: base.chain.id,
      payoutAddress: address(0xb0a7),
    });

    const refused = await api.patch("/api/apps", {
      payoutChainId: bsc.chain.id,
      payoutAddress: address(0xb0a7),
    });
    expect(refused.status).toBe(400);

    const added = await api.put(`/api/apps/chains/${bsc.chain.id}`, {
      address: address(0x5409),
    });
    expect(added.status).toBe(200);
    expect(added.json).toMatchObject({ cctpPayout: false });
  });

  it("shows a transfer's payout and retries a failed one with the root key", async () => {
    await acceptChain(appId, base.chain.id);
    const quote = await createQuoteRow({
      appId,
      chainId: base.chain.id,
      sourceTokenId: base.usdc.id,
      targetTokenId: base.usdc.id,
    });
    const row = await createTransferRow({ appId, quote });
    await db.insert(payout).values({
      transferId: row.id,
      destinationChainId: bsc.chain.id,
      recipient: address(0xb0a7),
      mintRecipient: `0x${"0".repeat(64)}`,
      maxFee: 0n,
      amount: 990_000n,
      burnHash: `0x${"b".repeat(64)}`,
      status: PayoutStatus.Failed,
      error: "Circle hasn't attested the burn",
    });

    const read = await client(key.credentials).get(`/api/transfers/${row.id}`);
    expect(read.status).toBe(200);
    expect(read.json).toMatchObject({
      settlement: "Local",
      payout: {
        status: "Failed",
        amount: "990000",
        burnExplorerUrl: `https://basescan.org/tx/0x${"b".repeat(64)}`,
      },
    });

    const denied = await client(key.credentials).post(
      `/api/transfers/${row.id}/payout/retry`,
    );
    expect(denied.status).toBe(403);

    const retried = await client(rootCredentials()).post(
      `/api/transfers/${row.id}/payout/retry`,
    );
    expect(retried.status).toBe(200);
    expect(retried.json).toMatchObject({ status: "Burned", error: null });
  });
});
