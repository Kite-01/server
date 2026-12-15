import { enableX402 } from "../../test/factories";
import { QuoteChannel } from "../../shared/constants";
import {
  encodeAbiParameters,
  encodeEventTopics,
  erc20Abi,
  keccak256,
  type Hex,
} from "viem";
import {
  acceptChain,
  IMPLEMENTATION,
  createApp,
  createConfiguredChain,
  createToken,
  address,
  USDC,
} from "../../test/factories";
import {
  createDepositRow,
  createQuoteRow,
  createTransferRow,
  payinFor,
} from "../../test/transfers";
import {
  fakeActor,
  fakeStellarActor,
  operatorAddress,
  resetMocks,
  schedulerMock,
} from "../../test/mocks";
import {
  ChainNotConfiguredForx402Error,
  NotFoundError,
  PreconditionError,
  QuoteExpiredError,
} from "../../shared/errors";
import {
  app,
  appX402Chain,
  chainConfig,
  quote,
  transfer,
} from "../../db/schema";
import { declarePaymentIdentifierExtension } from "@x402/extensions/payment-identifier";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { TransferStatus } from "../../shared/constants";
import { ChainService } from "../Chain.service";
import { clearTokenDomains } from "../Token.service";
import { declareDiscoveryExtension } from "@x402/extensions/bazaar";
import { x402ScopeKey } from "../x402Offer.service";
import { x402Service } from "../x402.service";
import { common } from "../../shared/common";
import { kite } from "../../shared/kiteContract";
import { eq } from "drizzle-orm";
import { db } from "../../db";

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

vi.mock("../../shared/providers", () => ({
  runProviderMethod: vi.fn(async () => undefined),
  isProviderConfiguredForAction: vi.fn(),
  getProvider: vi.fn(),
  ProvidersMap: {},
}));

const PAYER = address(0x9a7);
const NONCE = `0x${"11".repeat(32)}`;
const SIGNATURE = `0x${"ab".repeat(65)}` as Hex;
const CAIP2 = "eip155:8453" as Caip2Id;

const client = {
  multicall: vi.fn(),
  readContract: vi.fn(),
  getTransactionReceipt: vi.fn(),
  getBlockNumber: vi.fn(),
  getLogs: vi.fn(),
};

type Requirements = {
  scheme: string;
  network: string;
  asset: string;
  amount: string;
  payTo: string;
  maxTimeoutSeconds: number;
  extra: { name: string; version: string };
};

const requirementsFor = (
  row: { payinAddress: string },
  amount = "1000000",
): Requirements => ({
  scheme: "exact",
  network: CAIP2,
  asset: USDC,
  amount,
  payTo: row.payinAddress,
  maxTimeoutSeconds: 60,
  extra: { name: "USD Coin", version: "2" },
});

const payloadFor = (
  requirements: Requirements,
  overrides: Partial<{
    from: string;
    to: string;
    value: string;
    validBefore: string;
    nonce: string;
    signature: string;
    paymentId: string;
  }> = {},
) => {
  return {
    x402Version: 2 as const,
    accepted: requirements,
    payload: {
      signature: overrides.signature ?? SIGNATURE,
      authorization: {
        from: overrides.from ?? PAYER,
        to: overrides.to ?? requirements.payTo,
        value: overrides.value ?? requirements.amount,
        validAfter: "0",
        validBefore:
          overrides.validBefore ?? String(Math.floor(Date.now() / 1000) + 60),
        nonce: overrides.nonce ?? NONCE,
      },
    },
    ...(overrides.paymentId
      ? {
          extensions: {
            "payment-identifier": {
              ...declarePaymentIdentifierExtension(false),
              info: {
                required: false,
                id: overrides.paymentId,
              },
            },
          },
        }
      : {}),
  };
};

const transferLog = (row: { payinAddress: string }, amount = 1_000_000n) => ({
  address: USDC,
  topics: encodeEventTopics({
    abi: erc20Abi,
    eventName: "Transfer",
    args: { from: PAYER as Hex, to: row.payinAddress as Hex },
  }),
  data: encodeAbiParameters([{ type: "uint256" }], [amount]),
  logIndex: 0,
  transactionHash: "0xpaid",
});

const reload = async (id: string) => {
  const [row] = await db.select().from(transfer).where(eq(transfer.id, id));
  return row;
};

describe("x402Service", () => {
  const service = new x402Service();
  let appId: string;
  let chainId: string;
  let usdcId: string;

  beforeEach(async () => {
    resetMocks();
    clearTokenDomains();
    for (const fn of [
      ...Object.values(client),
      ...Object.values(facilitator),
    ]) {
      fn.mockReset();
    }

    fakeActor.publicClient.mockResolvedValue(client);
    client.multicall.mockResolvedValue([
      { result: "USD Coin" },
      { result: "2" },
      { result: false },
    ]);
    facilitator.verify.mockResolvedValue({ isValid: true, payer: PAYER });
    facilitator.settle.mockResolvedValue({
      success: true,
      payer: PAYER,
      transaction: "0xsettled",
      network: CAIP2,
    });

    appId = (await createApp()).id;
    const configured = await createConfiguredChain();
    chainId = configured.chain.id;
    usdcId = configured.usdc.id;
    await acceptChain(appId, chainId);
    await enableX402(appId, chainId);
  });

  const open = async (
    values: Partial<Parameters<typeof createTransferRow>[0]> & {
      expiresAt?: Date;
      appId?: string;
    } = {},
  ) => {
    const appId_ = values.appId ?? appId;
    const q = await createQuoteRow({
      channel: QuoteChannel.x402,
      appId: appId_,
      chainId,
      sourceTokenId: usdcId,
      targetTokenId: usdcId,
      expiresAt: values.expiresAt,
    });

    return createTransferRow({
      appId: appId_,
      quote: q,
      refundAddress: operatorAddress,
      ...values,
    });
  };

  describe("getSupported", () => {
    it("lists EIP-3009 tokens on configured chains", async () => {
      await createToken(chainId, {
        symbol: "NOPE",
        supportsEIP3009: false,
        version: "1",
      });
      await createToken(chainId, {
        symbol: "NOVER",
        supportsEIP3009: true,
        version: null,
      });

      const supported = await service.getSupported();

      expect(supported.kinds).toEqual([
        {
          x402Version: 2,
          scheme: "exact",
          network: CAIP2,
          extra: { asset: USDC, name: "USD Coin", version: "2" },
        },
      ]);
      expect(supported.extensions).toEqual(["bazaar", "payment-identifier"]);
      expect(supported.signers).toEqual({
        "eip155:*": [operatorAddress],
        "stellar:*": [fakeStellarActor.keypair(1).publicKey()],
      });
    });

    it("includes chains without a gas sponsor, where the operator pays gas", async () => {
      await db
        .update(chainConfig)
        .set({ gasSponsorProviders: [] })
        .where(eq(chainConfig.chainId, chainId));

      expect((await service.getSupported()).kinds).toEqual([
        expect.objectContaining({ network: CAIP2 }),
      ]);
    });

    it("leaves out inactive chains", async () => {
      await new ChainService().updateChainActiveStatus(chainId, false);

      expect((await service.getSupported()).kinds).toEqual([]);
    });
  });

  describe("getPaymentRequirements", () => {
    it("describes what the payer has to authorise", async () => {
      const row = await open();

      expect(await service.getPaymentRequirements(appId, row.id)).toMatchObject(
        {
          scheme: "exact",
          network: CAIP2,
          asset: USDC,
          amount: "1000000",
          payTo: row.payinAddress,
          extra: { name: "USD Coin", version: "2" },
        },
      );
    });

    it("caps the authorisation's validity inside the quote's life", async () => {
      const row = await open();
      const requirements = await service.getPaymentRequirements(appId, row.id);

      expect(requirements.maxTimeoutSeconds).toBeLessThanOrEqual(120);
      expect(requirements.maxTimeoutSeconds).toBeGreaterThanOrEqual(15);
    });

    it("does not reveal another app's transfer", async () => {
      const row = await open();
      const other = await createApp();

      await expect(
        service.getPaymentRequirements(other.id, row.id),
      ).rejects.toBeInstanceOf(NotFoundError);
    });

    it("only serves transfers that are awaiting a deposit", async () => {
      const row = await open({ status: TransferStatus.Settled });

      await expect(
        service.getPaymentRequirements(appId, row.id),
      ).rejects.toBeInstanceOf(PreconditionError);
    });

    it("refuses expired quotes and quotes about to expire", async () => {
      const expired = await open({ expiresAt: new Date(Date.now() - 1000) });
      const soon = await open({ expiresAt: new Date(Date.now() + 40_000) });

      await expect(
        service.getPaymentRequirements(appId, expired.id),
      ).rejects.toBeInstanceOf(QuoteExpiredError);
      await expect(
        service.getPaymentRequirements(appId, soon.id),
      ).rejects.toThrow("expires too soon");
    });

    it("takes payments on a chain without a gas sponsor", async () => {
      const row = await open();
      await db
        .update(chainConfig)
        .set({ gasSponsorProviders: [] })
        .where(eq(chainConfig.chainId, chainId));

      expect(await service.getPaymentRequirements(appId, row.id)).toMatchObject(
        { network: CAIP2, payTo: row.payinAddress },
      );
    });

    it("needs an active chain", async () => {
      const row = await open();
      await new ChainService().updateChainActiveStatus(chainId, false);

      await expect(
        service.getPaymentRequirements(appId, row.id),
      ).rejects.toBeInstanceOf(ChainNotConfiguredForx402Error);
    });

    it("needs a token that supports EIP-3009", async () => {
      const row = await open();
      client.multicall.mockResolvedValue([
        { result: undefined },
        { result: undefined },
        { result: undefined },
      ]);

      await expect(
        service.getPaymentRequirements(appId, row.id),
      ).rejects.toThrow("doesn't support EIP-3009");
    });
  });

  describe("createTransfer", () => {
    it("opens the transfer with the operator as refund address", async () => {
      vi.spyOn(kite, "predictAddress").mockImplementation(
        async (_client, _factory, struct) =>
          payinFor(common.bytes32ToUuid(struct.id)!),
      );
      vi.spyOn(kite, "simulateFactoryCall").mockResolvedValue({ ok: true });
      vi.spyOn(kite, "getImplementation").mockResolvedValue(IMPLEMENTATION);
      const q = await createQuoteRow({
        channel: QuoteChannel.x402,
        appId,
        chainId,
        sourceTokenId: usdcId,
        targetTokenId: usdcId,
      });

      const created = await service.createTransfer(appId, q.id);

      expect(created).toMatchObject({
        refundAddress: operatorAddress,
        status: TransferStatus.AwaitingDeposit,
      });
    });
  });

  describe("x402 switched off after the transfer opened", () => {
    it.each([
      [
        "the app",
        () => db.update(app).set({ x402Enabled: false }),
        "x402 isn't enabled for this app",
      ],
      [
        "the chain from its allowed list",
        () => db.delete(appX402Chain),
        "This app isn't allowed to accept x402 on Base",
      ],
    ])(
      "stops the settlement before broadcasting when the root key turns off %s",
      async (_, switchOff, message) => {
        const row = await open();
        const requirements = requirementsFor(row);
        const payload = payloadFor(requirements);
        await switchOff();

        await expect(
          service.settle(appId, payload as never, requirements as never),
        ).rejects.toThrow(message);
        expect(facilitator.settle).not.toHaveBeenCalled();
        expect((await reload(row.id)).x402AuthorizationNonce).toBeNull();
      },
    );
  });

  describe("verify", () => {
    it("hands a valid payment to the facilitator", async () => {
      const row = await open();
      const requirements = requirementsFor(row);
      const payload = payloadFor(requirements);

      const result = await service.verify(
        appId,
        payload as never,
        requirements as never,
      );

      expect(result).toEqual({ isValid: true, payer: PAYER });
      expect(facilitator.verify).toHaveBeenCalledWith(payload, requirements);
    });

    it.each([
      [
        "a different amount than the quote",
        (r: Requirements) => ({
          requirements: { ...r, amount: "999999" },
          payloadOverrides: { value: "999999" },
        }),
      ],
      [
        "a different asset",
        (r: Requirements) => ({
          requirements: { ...r, asset: address(0x1) },
          payloadOverrides: {},
        }),
      ],
      [
        "another network",
        (r: Requirements) => ({
          requirements: { ...r, network: "eip155:1" },
          payloadOverrides: {},
        }),
      ],
      [
        "an unsupported scheme",
        (r: Requirements) => ({
          requirements: { ...r, scheme: "upto" },
          payloadOverrides: {},
        }),
      ],
    ])("rejects %s", async (_label, mutate) => {
      const row = await open();
      const { requirements, payloadOverrides } = mutate(requirementsFor(row));
      const payload = payloadFor(requirements, payloadOverrides);

      await expect(
        service.verify(appId, payload as never, requirements as never),
      ).rejects.toBeInstanceOf(PreconditionError);
      expect(facilitator.verify).not.toHaveBeenCalled();
    });

    it("rejects an authorisation paid to somewhere else", async () => {
      const row = await open();
      const requirements = requirementsFor(row);
      const payload = payloadFor(requirements, { to: address(0xbad) });

      await expect(
        service.verify(appId, payload as never, requirements as never),
      ).rejects.toThrow("Authorization destination does not match payTo");
    });

    it("rejects an authorisation that outlives the settlement window", async () => {
      const row = await open();
      const requirements = requirementsFor(row);
      const payload = payloadFor(requirements, {
        validBefore: String(Math.floor(Date.now() / 1000) + 3600),
      });

      await expect(
        service.verify(appId, payload as never, requirements as never),
      ).rejects.toThrow("stays valid past the transfer's settlement window");
    });

    it("rejects payments for unknown or foreign pay-in addresses", async () => {
      const row = await open();
      const other = await createApp();
      const requirements = requirementsFor(row);

      await expect(
        service.verify(
          other.id,
          payloadFor(requirements) as never,
          requirements as never,
        ),
      ).rejects.toBeInstanceOf(NotFoundError);
    });

    const PAYMENT_ID = "pay_1234567890123456";
    const reserve = (
      id: string,
      status: TransferStatus,
      settledAt: Date | null = null,
    ) =>
      db
        .update(transfer)
        .set({
          status,
          x402Payer: PAYER,
          x402AuthorizationNonce: NONCE,
          x402AuthorizationHash: keccak256(SIGNATURE),
          x402PaymentId: PAYMENT_ID,
          x402SettledAt: settledAt,
        })
        .where(eq(transfer.id, id));

    it("accepts a resubmitted payment that is still settling", async () => {
      const row = await open();
      const requirements = requirementsFor(row);
      await reserve(row.id, TransferStatus.AwaitingDeposit);

      const result = await service.verify(
        appId,
        payloadFor(requirements) as never,
        requirements as never,
      );

      expect(result).toEqual({ isValid: true, payer: PAYER });
      expect(facilitator.verify).not.toHaveBeenCalled();
    });

    it("refuses a payment that already settled", async () => {
      const row = await open();
      const requirements = requirementsFor(row);
      await reserve(row.id, TransferStatus.x402Settled, new Date());

      await expect(
        service.verify(
          appId,
          payloadFor(requirements) as never,
          requirements as never,
        ),
      ).rejects.toThrow("This payment has already been used");
    });

    it("accepts a settled payment resent with its payment id soon after", async () => {
      const row = await open();
      const requirements = requirementsFor(row);
      await reserve(row.id, TransferStatus.x402Settled, new Date());

      const result = await service.verify(
        appId,
        payloadFor(requirements, { paymentId: PAYMENT_ID }) as never,
        requirements as never,
      );

      expect(result).toEqual({ isValid: true, payer: PAYER });
    });

    it("refuses a settled payment resent after the retry window", async () => {
      const row = await open();
      const requirements = requirementsFor(row);
      await reserve(
        row.id,
        TransferStatus.x402Settled,
        new Date(Date.now() - 6 * 60_000),
      );

      await expect(
        service.verify(
          appId,
          payloadFor(requirements, { paymentId: PAYMENT_ID }) as never,
          requirements as never,
        ),
      ).rejects.toThrow("This payment has already been used");
    });

    it("rejects another authorisation once the transfer is reserved", async () => {
      const row = await open();
      const requirements = requirementsFor(row);
      await db
        .update(transfer)
        .set({
          x402Payer: PAYER,
          x402AuthorizationNonce: `0x${"ab".repeat(32)}`,
          x402AuthorizationHash: keccak256(SIGNATURE),
        })
        .where(eq(transfer.id, row.id));

      await expect(
        service.verify(
          appId,
          payloadFor(requirements) as never,
          requirements as never,
        ),
      ).rejects.toThrow("Transfer already has a reserved x402 authorization");
    });

    it("rejects malformed payloads", async () => {
      const row = await open();
      const requirements = requirementsFor(row);

      await expect(
        service.verify(
          appId,
          { x402Version: 1 } as never,
          requirements as never,
        ),
      ).rejects.toThrow();
    });
  });

  describe("settle", () => {
    const attempt = async (
      row: Awaited<ReturnType<typeof open>>,
      overrides: Parameters<typeof payloadFor>[1] = {},
    ) => {
      const requirements = requirementsFor(row);
      return service.settle(
        appId,
        payloadFor(requirements, overrides) as never,
        requirements as never,
      );
    };

    it("settles, records the payment and queues the transfer's settlement", async () => {
      const row = await open();

      const result = await attempt(row);

      expect(result).toEqual({
        success: true,
        payer: PAYER,
        transaction: "0xsettled",
        network: CAIP2,
      });
      expect(await reload(row.id)).toMatchObject({
        status: TransferStatus.x402Settled,
        x402Payer: PAYER,
        x402AuthorizationNonce: NONCE,
        x402AuthorizationHash: keccak256(SIGNATURE),
        x402BlockchainHash: "0xsettled",
        x402LeaseExpiresAt: null,
      });
      expect((await reload(row.id)).x402SettledAt).toBeInstanceOf(Date);
      expect(schedulerMock.enqueueSettle).toHaveBeenCalledWith(row.id);
    });

    it("stores a payment id on its transfer", async () => {
      const row = await open();
      const paymentId = "pay_1234567890123456";

      await attempt(row, { paymentId });

      expect((await reload(row.id)).x402PaymentId).toBe(paymentId);
    });

    it("rejects a payment id already used by another transfer in the app", async () => {
      const first = await open();
      const second = await open();
      const paymentId = "pay_1234567890123456";
      await attempt(first, { paymentId });

      await expect(attempt(second, { paymentId })).rejects.toMatchObject({
        status: 409,
        code: "Conflict",
      });
      expect(facilitator.settle).toHaveBeenCalledTimes(1);
    });

    it("scopes payment ids to the app", async () => {
      const first = await open();
      const otherAppId = (await createApp()).id;
      await acceptChain(otherAppId, chainId);
      await enableX402(otherAppId, chainId);
      const second = await open({ appId: otherAppId });
      const paymentId = "pay_1234567890123456";
      await attempt(first, { paymentId });

      const requirements = requirementsFor(second);
      const result = await service.settle(
        otherAppId,
        payloadFor(requirements, {
          paymentId,
          nonce: `0x${"22".repeat(32)}`,
          signature: `0x${"cd".repeat(65)}`,
        }) as never,
        requirements as never,
      );

      expect(result.success).toBe(true);
      expect((await reload(second.id)).x402PaymentId).toBe(paymentId);
    });

    it("catalogs bazaar resources and refreshes the same app URL", async () => {
      const resource = {
        url: "https://api.example.com/weather",
        description: "Current weather",
        serviceName: "Weather Now",
        tags: ["weather", "geo"],
        iconUrl: "https://api.example.com/icon.png",
        accepts: [{ network: CAIP2 }],
        extensions: { bazaar: { info: { input: { type: "http" } } } },
      };
      const first = await open();
      await service.settle(
        appId,
        payloadFor(requirementsFor(first)) as never,
        requirementsFor(first) as never,
        undefined,
        resource,
      );
      const firstCatalog = await db.query.x402Resource.findFirst();
      expect(firstCatalog).toMatchObject({
        appId,
        url: resource.url,
        description: resource.description,
        serviceName: resource.serviceName,
        tags: resource.tags,
        iconUrl: resource.iconUrl,
        accepts: resource.accepts,
        extensions: resource.extensions,
      });
      expect((await reload(first.id)).x402ResourceId).toBe(firstCatalog!.id);

      const second = await open();
      const updatedResource = {
        ...resource,
        description: "Updated forecast",
        accepts: [{ network: CAIP2, amount: "2000000" }],
      };
      await service.settle(
        appId,
        payloadFor(requirementsFor(second), {
          nonce: `0x${"22".repeat(32)}`,
          signature: `0x${"cd".repeat(65)}`,
        }) as never,
        requirementsFor(second) as never,
        undefined,
        updatedResource,
      );

      const resources = await db.query.x402Resource.findMany();
      expect(resources).toHaveLength(1);
      expect(resources[0]).toMatchObject({
        id: firstCatalog!.id,
        description: "Updated forecast",
        accepts: updatedResource.accepts,
      });
      expect((await reload(second.id)).x402ResourceId).toBe(firstCatalog!.id);
    });

    it("catalogs every option the route still offers, not just the one paid", async () => {
      const other = await createConfiguredChain("eip155:1");
      await acceptChain(appId, other.chain.id);
      await enableX402(appId, other.chain.id);

      const price = "0.01";
      const currency = "USD";

      const openOffer = async (target: {
        chainId: string;
        tokenId: string;
      }) => {
        const quoteRow = await createQuoteRow({
          channel: QuoteChannel.x402,
          appId,
          chainId: target.chainId,
          sourceTokenId: target.tokenId,
          targetTokenId: target.tokenId,
          expiresAt: new Date(Date.now() + 10 * 60 * 1000),
        });
        await db
          .update(quote)
          .set({ meta: { x402Offer: { price, currency } } })
          .where(eq(quote.id, quoteRow.id));
        const transferRow = await createTransferRow({
          appId,
          quote: quoteRow,
          refundAddress: operatorAddress,
        });
        await db
          .update(transfer)
          .set({ x402Offer: true })
          .where(eq(transfer.id, transferRow.id));
        return transferRow;
      };

      const paid = await openOffer({ chainId, tokenId: usdcId });
      const offered = await openOffer({
        chainId: other.chain.id,
        tokenId: other.usdc.id,
      });

      const requirements = {
        ...requirementsFor(paid),
        extra: {
          name: "USD Coin",
          version: "2",
        },
      };

      const { bazaar } = declareDiscoveryExtension({
        input: { city: "Paris" },
        inputSchema: { properties: { city: { type: "string" } } },
        output: { example: { temp: 20 } },
      });
      (bazaar.info as { input: Record<string, unknown> }).input.method = "GET";

      const result = await service.settle(
        appId,
        {
          ...payloadFor(requirements),
          resource: { url: "https://api.example.com/weather?city=Paris" },
          extensions: { bazaar },
        } as never,
        requirements as never,
      );

      expect(result.success).toBe(true);
      const catalogued = await db.query.x402Resource.findFirst();
      expect(catalogued?.accepts).toHaveLength(2);
      expect(catalogued?.accepts).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            network: CAIP2,
            payTo: paid.payinAddress,
          }),
          expect.objectContaining({
            network: "eip155:1",
            payTo: offered.payinAddress,
          }),
        ]),
      );
      expect(JSON.stringify(catalogued?.accepts)).not.toContain('"kite"');
    });

    it("only lists offers opened for the paid route's network scope", async () => {
      const other = await createConfiguredChain("eip155:1");
      await acceptChain(appId, other.chain.id);
      await enableX402(appId, other.chain.id);

      const price = "0.01";
      const currency = "USD";

      const openOffer = async (
        target: { chainId: string; tokenId: string },
        scope: string,
      ) => {
        const quoteRow = await createQuoteRow({
          channel: QuoteChannel.x402,
          appId,
          chainId: target.chainId,
          sourceTokenId: target.tokenId,
          targetTokenId: target.tokenId,
        });
        await db
          .update(quote)
          .set({ meta: { x402Offer: { price, currency, scope } } })
          .where(eq(quote.id, quoteRow.id));
        const transferRow = await createTransferRow({
          appId,
          quote: quoteRow,
          refundAddress: operatorAddress,
        });
        await db
          .update(transfer)
          .set({ x402Offer: true })
          .where(eq(transfer.id, transferRow.id));
        return transferRow;
      };

      await openOffer({ chainId, tokenId: usdcId }, "*");
      await openOffer({ chainId: other.chain.id, tokenId: other.usdc.id }, "*");
      const paid = await openOffer(
        { chainId, tokenId: usdcId },
        x402ScopeKey({ include: [CAIP2] }),
      );

      const requirements = requirementsFor(paid);
      const { bazaar } = declareDiscoveryExtension({
        input: { city: "Paris" },
        inputSchema: { properties: { city: { type: "string" } } },
        output: { example: { temp: 20 } },
      });
      (bazaar.info as { input: Record<string, unknown> }).input.method = "GET";

      const result = await service.settle(
        appId,
        {
          ...payloadFor(requirements),
          resource: { url: "https://api.example.com/weather?city=Paris" },
          extensions: { bazaar },
        } as never,
        requirements as never,
      );

      expect(result.success).toBe(true);
      const catalogued = await db.query.x402Resource.findFirst();
      expect(catalogued?.accepts).toEqual([
        expect.objectContaining({
          network: CAIP2,
          payTo: paid.payinAddress,
        }),
      ]);
    });

    it("leaves Kite's paywall data out of the catalogue", async () => {
      const row = await open();
      const requirements = requirementsFor(row);
      const resource = {
        url: "https://api.example.com/weather",
        accepts: [
          {
            ...requirements,
            extra: {
              ...requirements.extra,
              kite: {
                price: "0.01",
                currency: "USD",
                network: { name: "Base", icon: "https://example.com/icon.png" },
              },
            },
          },
        ],
        extensions: { bazaar: { info: { input: { type: "http" } } } },
      };

      const result = await service.settle(
        appId,
        payloadFor(requirements) as never,
        requirements as never,
        undefined,
        resource,
      );

      expect(result.success).toBe(true);
      const catalogued = await db.query.x402Resource.findFirst();
      expect(catalogued?.accepts).toEqual([
        expect.objectContaining({
          network: CAIP2,
          extra: { name: "USD Coin", version: "2" },
        }),
      ]);
    });

    it("drops invalid catalog metadata without failing settlement", async () => {
      const row = await open();
      const resource = {
        url: "https://api.example.com/weather",
        serviceName: "x".repeat(33),
        tags: [
          "valid",
          "VALID",
          "bad\nvalue",
          "tag1",
          "tag2",
          "tag3",
          "tag4",
          "tag5",
          "tag6",
        ],
        iconUrl: "https://192.0.2.1/icon.png",
        accepts: [],
        extensions: { bazaar: {} },
      };

      const result = await service.settle(
        appId,
        payloadFor(requirementsFor(row)) as never,
        requirementsFor(row) as never,
        undefined,
        resource,
      );

      expect(result.success).toBe(true);
      expect(await db.query.x402Resource.findFirst()).toMatchObject({
        serviceName: null,
        tags: ["valid", "tag1", "tag2", "tag3", "tag4"],
        iconUrl: null,
      });
    });

    it.each([
      "https://icons.local/icon.png",
      "https://icons.local./icon.png",
      "https://localhost./icon.png",
      "https://api.internal./icon.png",
    ])("rejects non-public icon host %s", async (iconUrl) => {
      const row = await open();
      const resource = {
        url: "https://api.example.com/weather",
        iconUrl,
        accepts: [],
        extensions: { bazaar: {} },
      };

      await service.settle(
        appId,
        payloadFor(requirementsFor(row)) as never,
        requirementsFor(row) as never,
        undefined,
        resource,
      );

      expect(await db.query.x402Resource.findFirst()).toMatchObject({
        iconUrl: null,
      });
    });

    it("catalogs the resource and bazaar info the client signed", async () => {
      const { bazaar } = declareDiscoveryExtension({
        input: {
          city: "Paris",
        },
        inputSchema: {
          properties: {
            city: {
              type: "string",
            },
          },
        },
        output: {
          example: {
            temp: 20,
          },
        },
      });

      const info = bazaar.info as {
        input: Record<string, unknown>;
      };
      info.input.method = "GET";

      const row = await open();
      const requirements = requirementsFor(row);
      const payload = {
        ...payloadFor(requirements),
        resource: {
          url: "https://api.example.com/weather?city=Paris",
          description: "Current weather",
          mimeType: "application/json",
        },
        extensions: { bazaar },
      };

      const result = await service.settle(
        appId,
        payload as never,
        requirements as never,
      );

      expect(result.success).toBe(true);
      const catalogued = await db.query.x402Resource.findFirst();
      expect(catalogued).toMatchObject({
        appId,
        // one entry per route: the official extractor drops the query
        url: "https://api.example.com/weather",
        description: "Current weather",
        mimeType: "application/json",
        accepts: [requirements],
        extensions: { bazaar },
      });
      expect((await reload(row.id)).x402ResourceId).toBe(catalogued!.id);
    });

    it("does not catalog a payment whose bazaar info doesn't validate", async () => {
      const row = await open();
      const requirements = requirementsFor(row);

      await service.settle(
        appId,
        {
          ...payloadFor(requirements),
          resource: { url: "https://api.example.com/weather" },
          extensions: { bazaar: { info: { input: { type: "http" } } } },
        } as never,
        requirements as never,
      );

      expect(await db.query.x402Resource.findMany()).toEqual([]);
    });

    it("does not catalog failed or non-bazaar settlements", async () => {
      const noBazaar = await open();
      await service.settle(
        appId,
        payloadFor(requirementsFor(noBazaar)) as never,
        requirementsFor(noBazaar) as never,
        undefined,
        {
          url: "https://api.example.com/no-bazaar",
          accepts: [],
          extensions: {},
        },
      );

      const rejected = await open();
      facilitator.verify.mockResolvedValueOnce({
        isValid: false,
        invalidMessage: "invalid",
      });
      await service.settle(
        appId,
        payloadFor(requirementsFor(rejected)) as never,
        requirementsFor(rejected) as never,
        undefined,
        {
          url: "https://api.example.com/failed",
          accepts: [],
          extensions: { bazaar: {} },
        },
      );

      expect(await db.query.x402Resource.findMany()).toEqual([]);
    });

    it("does not touch the chain when the facilitator rejects the payment", async () => {
      const row = await open();
      facilitator.verify.mockResolvedValue({
        isValid: false,
        invalidReason: "invalid_exact_evm_payload_signature",
        invalidMessage: "bad signature",
      });

      const result = await attempt(row);

      expect(result).toMatchObject({
        success: false,
        errorReason: "invalid_exact_evm_payload_signature",
      });
      expect(facilitator.settle).not.toHaveBeenCalled();
      expect((await reload(row.id)).x402AuthorizationNonce).toBeNull();
    });

    it("lets only one payment reserve a transfer", async () => {
      const row = await open();
      await attempt(row);

      await expect(
        attempt(row, {
          nonce: `0x${"22".repeat(32)}`,
          signature: `0x${"cd".repeat(65)}`,
        }),
      ).rejects.toThrow(PreconditionError);
      expect(facilitator.settle).toHaveBeenCalledTimes(1);
    });

    it("releases the reservation when settlement failed and the authorisation is unused", async () => {
      const row = await open();
      facilitator.settle.mockRejectedValue(new Error("rpc down"));
      client.readContract.mockResolvedValue(false);

      await expect(attempt(row)).rejects.toThrow("rpc down");

      expect(await reload(row.id)).toMatchObject({
        status: TransferStatus.AwaitingDeposit,
        x402AuthorizationNonce: null,
        x402Payer: null,
      });
    });

    it("reports a pending settlement when the authorisation state cannot be read", async () => {
      const row = await open();
      facilitator.settle.mockRejectedValue(new Error("timeout"));
      client.readContract.mockRejectedValue(new Error("rpc down"));

      const result = await attempt(row);

      expect(result).toMatchObject({
        success: false,
        errorReason: "settlement_pending",
      });
      expect((await reload(row.id)).x402AuthorizationNonce).toBe(NONCE);
    });

    it("recognises a payment that landed even though settle threw", async () => {
      const row = await open();
      facilitator.settle.mockRejectedValue(new Error("timeout"));
      client.readContract.mockResolvedValue(true);
      await createDepositRow({
        address: row.payinAddress,
        chainId,
        tokenId: usdcId,
        sender: PAYER,
        amount: 1_000_000n,
        hash: "0xlanded",
      });

      const result = await attempt(row);

      expect(result).toMatchObject({ success: true, transaction: "0xlanded" });
      expect((await reload(row.id)).status).toBe(TransferStatus.x402Settled);
    });

    it("finishes a retried payment from its recorded transaction", async () => {
      const row = await open();
      const requirements = requirementsFor(row);
      await db
        .update(transfer)
        .set({
          x402Payer: PAYER,
          x402AuthorizationNonce: NONCE,
          x402AuthorizationHash: keccak256(SIGNATURE),
          x402BlockchainHash: "0xpaid",
          x402LeaseExpiresAt: new Date(Date.now() + 60_000),
        })
        .where(eq(transfer.id, row.id));
      client.getTransactionReceipt.mockResolvedValue({
        status: "success",
        logs: [transferLog(row)],
      });

      const result = await service.settle(
        appId,
        payloadFor(requirements) as never,
        requirements as never,
      );

      expect(result).toMatchObject({ success: true, transaction: "0xpaid" });
      expect(facilitator.settle).not.toHaveBeenCalled();
      expect((await reload(row.id)).status).toBe(TransferStatus.x402Settled);
    });

    it("follow-up settles a payment from its recorded transaction", async () => {
      const row = await open();
      const requirements = requirementsFor(row);

      await db
        .update(transfer)
        .set({
          x402Payer: PAYER,
          x402AuthorizationNonce: NONCE,
          x402AuthorizationHash: keccak256(SIGNATURE),
          x402BlockchainHash: "0xpaid",
          x402LeaseExpiresAt: new Date(Date.now() + 60_000),
        })
        .where(eq(transfer.id, row.id));

      client.getTransactionReceipt.mockResolvedValue({
        status: "success",
        logs: [transferLog(row)],
      });

      await service.followUpSettlement({
        appId,
        transferId: row.id,
        paymentPayload: payloadFor(requirements) as never,
        paymentRequirements: requirements as never,
        paymentId: null,
        deadline: Date.now() + 60_000,
      });

      expect((await reload(row.id)).status).toBe(TransferStatus.x402Settled);
      expect(schedulerMock.enqueueSettle).toHaveBeenCalledWith(row.id);
    });

    it("follow-up asks to be retried while the settlement is pending", async () => {
      const row = await open();
      const requirements = requirementsFor(row);

      await db
        .update(transfer)
        .set({
          x402Payer: PAYER,
          x402AuthorizationNonce: NONCE,
          x402AuthorizationHash: keccak256(SIGNATURE),
          x402LeaseExpiresAt: new Date(Date.now() + 60_000),
        })
        .where(eq(transfer.id, row.id));

      client.readContract.mockResolvedValue(false);

      await expect(
        service.followUpSettlement({
          appId,
          transferId: row.id,
          paymentPayload: payloadFor(requirements) as never,
          paymentRequirements: requirements as never,
          paymentId: null,
          deadline: Date.now() + 60_000,
        }),
      ).rejects.toThrow("x402 settlement is still pending");

      expect((await reload(row.id)).status).toBe(
        TransferStatus.AwaitingDeposit,
      );

      expect((await reload(row.id)).x402AuthorizationNonce).toBe(NONCE);
    });

    it("tells a retry to wait while another worker holds the lease", async () => {
      const row = await open();
      const requirements = requirementsFor(row);
      await db
        .update(transfer)
        .set({
          x402Payer: PAYER,
          x402AuthorizationNonce: NONCE,
          x402AuthorizationHash: keccak256(SIGNATURE),
          x402LeaseExpiresAt: new Date(Date.now() + 60_000),
        })
        .where(eq(transfer.id, row.id));
      client.readContract.mockResolvedValue(false);

      const result = await service.settle(
        appId,
        payloadFor(requirements) as never,
        requirements as never,
      );

      expect(result).toMatchObject({
        success: false,
        errorReason: "settlement_pending",
      });
      expect(facilitator.settle).not.toHaveBeenCalled();
    });

    it("takes the payment again once the lease has lapsed and nothing was paid", async () => {
      const row = await open();
      const requirements = requirementsFor(row);
      await db
        .update(transfer)
        .set({
          x402Payer: PAYER,
          x402AuthorizationNonce: NONCE,
          x402AuthorizationHash: keccak256(SIGNATURE),
          x402LeaseExpiresAt: new Date(Date.now() - 1000),
        })
        .where(eq(transfer.id, row.id));
      client.readContract.mockResolvedValue(false);

      const result = await service.settle(
        appId,
        payloadFor(requirements) as never,
        requirements as never,
      );

      expect(result).toMatchObject({ success: true, transaction: "0xsettled" });
      expect(facilitator.settle).toHaveBeenCalledTimes(1);
    });

    it("refuses to settle after the quote's settlement window", async () => {
      const row = await open();
      await db
        .update(quote)
        .set({ expiresAt: new Date(Date.now() + 10_000) })
        .where(eq(quote.id, row.quoteId));

      await expect(attempt(row)).rejects.toBeInstanceOf(QuoteExpiredError);
    });
  });
});
