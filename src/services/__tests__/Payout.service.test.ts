import { beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { StrKey } from "@stellar/stellar-sdk";
import {
  acceptChain,
  address,
  createConfiguredChain,
  IMPLEMENTATION,
  USDC,
} from "../../test/factories";
import { createQuoteRow, payinFor } from "../../test/transfers";
import {
  fakeActor,
  fakeStellarActor,
  resetMocks,
  schedulerMock,
} from "../../test/mocks";
import { setupStellarChain, STELLAR_USDC } from "../../test/stellar";
import {
  event,
  payout,
  token,
  transfer,
  transferTimeline,
} from "../../db/schema";
import {
  PayoutStatus,
  Settlement,
  SettlementReason,
  TransferStatus,
  WebhookCategory,
} from "../../shared/constants";
import { runProviderMethod } from "../../shared/providers";
import { PreconditionError } from "../../shared/errors";
import { kite, type SerializedKite_ITransfer } from "../../shared/kiteContract";
import { common } from "../../shared/common";
import { iris } from "../../sdks/Iris";
import { TransferService } from "../Transfer.service";
import { PayoutService } from "../Payout.service";
import { AppService } from "../App.service";
import { db } from "../../db";

vi.mock("../../shared/providers", () => ({
  runProviderMethod: vi.fn(async () => undefined),
  isProviderConfiguredForAction: vi.fn(),
  getProvider: vi.fn(),
  ProvidersMap: {},
}));

const BASE_SEPOLIA = "eip155:84532" as Caip2Id;
const BSC_TESTNET = "eip155:97" as Caip2Id;
const ARC_TESTNET = "eip155:5042002" as Caip2Id;
const SHOP_EVM = address(0x5409);
const PAYOUT_EVM = address(0xb0a7);
const REFUND_TO = address(0x7e7);
const PAYOUT_STELLAR =
  "GDWUSKGGFDI4FRXK5EBTRECZSVQSSWJHHJOGH6JWG3AUMFFMQ435DIAG";
const FORWARDER = `0x${Buffer.from(
  StrKey.decodeContract(
    "CA66Q2WFBND6V4UEB7RD4SAXSVIWMD6RA4X3U32ELVFGXV5PJK4T4VSZ",
  ),
).toString("hex")}`;

const transfers = new TransferService();
const payouts = new PayoutService();
const apps = new AppService();

// a configured chain whose settlement token is the registry's USDC
const usdcChain = async (caip2Id: Caip2Id, usdc: string) => {
  const configured = await createConfiguredChain(caip2Id);
  await db
    .update(token)
    .set({ address: usdc })
    .where(eq(token.id, configured.usdc.id));
  return configured;
};

const payoutRow = async (transferId: string) => {
  const [row] = await db
    .select()
    .from(payout)
    .where(eq(payout.transferId, transferId));
  return row;
};

const entries = (transferId: string) =>
  db
    .select()
    .from(transferTimeline)
    .where(eq(transferTimeline.transferId, transferId));

describe("CCTP payouts", () => {
  let appId: string;
  let stellarId: string;
  let baseId: string;
  let baseUsdcId: string;
  let bscId: string;
  let bscUsdcId: string;
  let arcId: string;

  beforeEach(async () => {
    resetMocks();
    vi.mocked(runProviderMethod).mockImplementation(
      async () => undefined as never,
    );
    vi.spyOn(kite, "predictAddress").mockImplementation(
      async (_client, _factory, struct) =>
        payinFor(common.bytes32ToUuid(struct.id)!),
    );
    vi.spyOn(kite, "simulateFactoryCall").mockResolvedValue({ ok: true });
    vi.spyOn(kite, "getImplementation").mockResolvedValue(IMPLEMENTATION);
    fakeActor.publicClient.mockResolvedValue({});

    const stellar = await setupStellarChain();
    appId = stellar.appId;
    stellarId = stellar.chainId;

    const base = await usdcChain(
      BASE_SEPOLIA,
      "0x036CbD53842c5426634e7929541eC2318f3dCF7e",
    );
    baseId = base.chain.id;
    baseUsdcId = base.usdc.id;
    await acceptChain(appId, baseId, SHOP_EVM);

    const bsc = await createConfiguredChain(BSC_TESTNET);
    bscId = bsc.chain.id;
    bscUsdcId = bsc.usdc.id;
    await acceptChain(appId, bscId, SHOP_EVM);

    arcId = (
      await usdcChain(ARC_TESTNET, "0x3600000000000000000000000000000000000000")
    ).chain.id;
  });

  const setPayout = (payoutChainId: string, payoutAddress: string) =>
    apps.updateApp(appId, { payoutChainId, payoutAddress });

  const pay = async (
    chainId: string,
    tokenId: string,
    refundTo: string = REFUND_TO,
  ) => {
    const quote = await createQuoteRow({
      appId,
      chainId,
      sourceTokenId: tokenId,
      targetTokenId: tokenId,
    });
    return transfers.createTransfer(appId, quote.id, refundTo);
  };

  const legOf = (created: { kiteTransferInput: unknown }) =>
    (created.kiteTransferInput as SerializedKite_ITransfer).cctp!;

  describe("the app's payout", () => {
    it("saves a chain that pays out, and removes it with nulls", async () => {
      const saved = await setPayout(stellarId, PAYOUT_STELLAR);
      expect(saved).toMatchObject({
        payoutChainId: stellarId,
        payoutAddress: PAYOUT_STELLAR,
      });

      const removed = await apps.updateApp(appId, {
        payoutChainId: null,
        payoutAddress: null,
      });
      expect(removed).toMatchObject({
        payoutChainId: null,
        payoutAddress: null,
      });
    });

    it("refuses a chain without a CCTP route", async () => {
      await expect(setPayout(bscId, PAYOUT_EVM)).rejects.toThrow(
        "Kite can't pay out to BNB Smart Chain Testnet",
      );
    });

    it("refuses an invalid address, or one half of the pair", async () => {
      await expect(setPayout(baseId, "nope")).rejects.toThrow(
        "not a valid address",
      );
      await expect(
        apps.updateApp(appId, { payoutChainId: baseId }),
      ).rejects.toThrow("together");
    });

    it("refuses a Stellar address that can't hold USDC", async () => {
      fakeStellarActor.receivable.mockResolvedValue("untrusted");
      await expect(setPayout(stellarId, PAYOUT_STELLAR)).rejects.toThrow(
        "no trustline for USDC",
      );
    });
  });

  describe("settling a payment", () => {
    it("settles locally without a payout", async () => {
      const created = await pay(baseId, baseUsdcId);
      expect(created).toMatchObject({
        settlementRecipient: SHOP_EVM,
        settlement: Settlement.Local,
        settlementReason: SettlementReason.NoPayoutSet,
      });
      expect(legOf(created).tokenMessenger).toBe(
        "0x0000000000000000000000000000000000000000",
      );
      expect(await payoutRow(created.id)).toBeUndefined();
    });

    it("pays the payout address directly on the payout chain", async () => {
      await setPayout(baseId, PAYOUT_EVM);
      const created = await pay(baseId, baseUsdcId);
      expect(created).toMatchObject({
        settlementRecipient: PAYOUT_EVM,
        settlement: Settlement.Payout,
        settlementReason: null,
      });
      expect(await payoutRow(created.id)).toBeUndefined();
    });

    it("burns to Stellar through the forwarder, falling back to the app's address", async () => {
      await setPayout(stellarId, PAYOUT_STELLAR);
      const created = await pay(baseId, baseUsdcId);

      expect(created).toMatchObject({
        settlementRecipient: SHOP_EVM,
        settlement: Settlement.Payout,
      });
      expect(legOf(created)).toMatchObject({
        tokenMessenger: "0x8FE6B999Dc680CcFDD5Bf7EB0974218be2542DAA",
        destinationDomain: 27,
        mintRecipient: FORWARDER,
        destinationCaller: FORWARDER,
        maxFee: "0",
        minFinalityThreshold: 2000,
      });
      expect(legOf(created).hookData).toContain(
        Buffer.from(PAYOUT_STELLAR).toString("hex"),
      );
      expect(await payoutRow(created.id)).toMatchObject({
        status: PayoutStatus.Pending,
        recipient: PAYOUT_STELLAR,
        destinationChainId: stellarId,
      });
      expect(await entries(created.id)).toContainEqual(
        expect.objectContaining({
          description: "Pays out on Stellar Testnet through CCTP",
          refs: [
            {
              kind: "address",
              caip2Id: "stellar:testnet",
              value: PAYOUT_STELLAR,
              label: "Recipient",
            },
          ],
        }),
      );
    });

    it("burns from Stellar to an EVM address with any caller", async () => {
      await setPayout(baseId, PAYOUT_EVM);
      const usdc = (
        await db.select().from(token).where(eq(token.address, STELLAR_USDC))
      )[0];
      const created = await pay(stellarId, usdc.id, PAYOUT_STELLAR);

      const cctp = (
        created.kiteTransferInput as { cctp: Record<string, unknown> }
      ).cctp;
      expect(cctp).toMatchObject({
        token_messenger:
          "CDNG7HXAPBWICI2E3AUBP3YZWZELJLYSB6F5CC7WLDTLTHVM74SLRTHP",
        destination_domain: 6,
        mint_recipient: `${"00".repeat(12)}${PAYOUT_EVM.slice(2).toLowerCase()}`,
        destination_caller: "00".repeat(32),
        hook_data: "",
      });
      expect(created.settlementRecipient).not.toBe(PAYOUT_EVM);
    });

    it("settles locally on a chain without a CCTP route, and says why", async () => {
      await setPayout(stellarId, PAYOUT_STELLAR);
      const created = await pay(bscId, bscUsdcId);

      expect(created).toMatchObject({
        settlementRecipient: SHOP_EVM,
        settlement: Settlement.Local,
        settlementReason: SettlementReason.NoCctpRoute,
      });
      expect(await payoutRow(created.id)).toBeUndefined();
      expect(await entries(created.id)).toContainEqual(
        expect.objectContaining({
          description:
            "Kite can't pay out from BNB Smart Chain Testnet, so it settles locally",
          refs: [
            expect.objectContaining({ value: SHOP_EVM, label: "Settles to" }),
          ],
        }),
      );
    });

    it("settles locally when the chain doesn't settle in its native USDC", async () => {
      await setPayout(stellarId, PAYOUT_STELLAR);
      await db
        .update(token)
        .set({ address: USDC })
        .where(eq(token.id, baseUsdcId));
      const created = await pay(baseId, baseUsdcId);
      expect(created.settlementReason).toBe(
        SettlementReason.SettlementTokenNotUsdc,
      );
    });
  });

  describe("tracking", () => {
    const burnHash = `0x${"b".repeat(64)}`;

    const burned = async (payoutChainId = arcId, to: string = PAYOUT_EVM) => {
      await setPayout(payoutChainId, to);
      const created = await pay(baseId, baseUsdcId);
      await transfers.handleOnchainNotifierCallback([
        {
          type: "CCTPBurned",
          caip2Id: BASE_SEPOLIA,
          payinAddress: created.payinAddress,
          blockchainHash: burnHash,
          logIndex: "3",
          transferId: created.id,
          amount: 990_000n,
        },
      ]);
      return created.id;
    };

    const attested = {
      message: `0x${"0".repeat(24)}${"1".repeat(64)}`,
      attestation: "0xa77e",
    };

    it("replays a settlement whose receipt was never handled", async () => {
      await setPayout(arcId, PAYOUT_EVM);
      const created = await pay(baseId, baseUsdcId);
      await db
        .update(transfer)
        .set({ status: TransferStatus.Processing, settlementCallId: "call-1" })
        .where(eq(transfer.id, created.id));

      vi.spyOn(kite, "readStatus").mockResolvedValue("Settled");
      fakeActor.getTransactionStatus.mockResolvedValue({
        status: "success",
        transactionHash: burnHash,
      });
      const base = {
        caip2Id: BASE_SEPOLIA,
        payinAddress: created.payinAddress,
        blockchainHash: burnHash,
        transferId: created.id,
      };
      vi.spyOn(kite, "parseContractLogs").mockReturnValue([
        { ...base, type: "CCTPBurned", logIndex: "3", amount: 990_000n },
        { ...base, type: "Settled", logIndex: "4" },
      ]);

      await transfers.settleTransfer(created.id);

      expect(fakeActor.getTransactionStatus).toHaveBeenCalledWith(
        BASE_SEPOLIA,
        "call-1",
        expect.anything(),
      );
      expect(await payoutRow(created.id)).toMatchObject({
        status: PayoutStatus.Burned,
        burnHash,
      });
      const [row] = await db
        .select()
        .from(transfer)
        .where(eq(transfer.id, created.id));
      expect(row).toMatchObject({
        status: TransferStatus.Settled,
        settlementBlockchainHash: burnHash,
      });
    });

    it("moves Burned → Attested → Delivered", async () => {
      const id = await burned();
      expect(await payoutRow(id)).toMatchObject({
        status: PayoutStatus.Burned,
        amount: 990_000n,
        burnHash,
      });
      expect(schedulerMock.enqueuePayoutAttest).toHaveBeenCalledWith(id);

      const attestation = vi.spyOn(iris, "attestation").mockResolvedValue(null);
      await expect(payouts.attest(id)).rejects.toThrow(PreconditionError);
      expect(attestation).toHaveBeenCalledWith(6, burnHash);

      attestation.mockResolvedValue(attested);
      await payouts.attest(id);
      expect(await payoutRow(id)).toMatchObject({
        status: PayoutStatus.Attested,
        attestation: "0xa77e",
      });
      expect(schedulerMock.enqueuePayoutMint).toHaveBeenCalledWith(id);

      const readContract = vi.fn().mockResolvedValue(0n);
      fakeActor.publicClient.mockResolvedValue({ readContract });
      fakeActor.sendTransaction.mockResolvedValue(`0x${"d".repeat(64)}`);
      await payouts.mint(id);

      expect(readContract.mock.calls[0][0]).toMatchObject({
        address: "0xE737e5cEBEEBa77EFE34D4aa090756590b1CE275",
        functionName: "usedNonces",
        args: [`0x${"1".repeat(64)}`],
      });
      expect(fakeActor.sendTransaction.mock.calls[0][0]).toMatchObject({
        caip2Id: ARC_TESTNET,
        to: "0xE737e5cEBEEBa77EFE34D4aa090756590b1CE275",
      });
      expect(await payoutRow(id)).toMatchObject({
        status: PayoutStatus.Delivered,
        destinationHash: `0x${"d".repeat(64)}`,
      });

      const announced = await db
        .select()
        .from(event)
        .where(eq(event.category, WebhookCategory.Payout));
      expect(announced.map((row) => row.currentCategoryStatus)).toEqual([
        PayoutStatus.Burned,
        PayoutStatus.Delivered,
      ]);

      const view = await transfers.getTransfer(appId, id);
      expect(view!.payout).toMatchObject({
        status: PayoutStatus.Delivered,
        destinationCaip2Id: ARC_TESTNET,
        attested: true,
        burnExplorerUrl: `https://sepolia.basescan.org/tx/${burnHash}`,
      });
    });

    it("counts a message someone else minted as delivered", async () => {
      const id = await burned();
      vi.spyOn(iris, "attestation").mockResolvedValue(attested);
      await payouts.attest(id);

      fakeActor.publicClient.mockResolvedValue({
        readContract: vi.fn().mockResolvedValue(1n),
      });
      await payouts.mint(id);

      expect(fakeActor.sendTransaction).not.toHaveBeenCalled();
      expect(await payoutRow(id)).toMatchObject({
        status: PayoutStatus.Delivered,
        destinationHash: null,
      });
    });

    it("mints on Stellar through the forwarder", async () => {
      const id = await burned(stellarId, PAYOUT_STELLAR);
      vi.spyOn(iris, "attestation").mockResolvedValue(attested);
      await payouts.attest(id);

      fakeStellarActor.invoke.mockResolvedValue({
        transactionHash: "f".repeat(64),
        status: "success",
        events: [],
      });
      await payouts.mint(id);

      expect(fakeStellarActor.invoke.mock.calls[0].slice(0, 3)).toEqual([
        "stellar:testnet",
        "CA66Q2WFBND6V4UEB7RD4SAXSVIWMD6RA4X3U32ELVFGXV5PJK4T4VSZ",
        "mint_and_forward",
      ]);
      expect((await payoutRow(id)).status).toBe(PayoutStatus.Delivered);
    });

    it("records a failed burn as Fallback", async () => {
      await setPayout(arcId, PAYOUT_EVM);
      const created = await pay(baseId, baseUsdcId);
      await transfers.handleOnchainNotifierCallback([
        {
          type: "CCTPFailed",
          caip2Id: BASE_SEPOLIA,
          payinAddress: created.payinAddress,
          blockchainHash: burnHash,
          logIndex: "3",
          transferId: created.id,
        },
      ]);

      expect((await payoutRow(created.id)).status).toBe(PayoutStatus.Fallback);
      const [fallback] = await db
        .select()
        .from(transferTimeline)
        .where(
          eq(
            transferTimeline.description,
            "The CCTP burn failed, so the payment settled on its own chain",
          ),
        );
      expect(fallback.refs).toEqual([
        { kind: "tx", caip2Id: BASE_SEPOLIA, value: burnHash },
        {
          kind: "address",
          caip2Id: BASE_SEPOLIA,
          value: SHOP_EVM,
          label: "Settled to",
        },
      ]);
    });

    it("fails after the last attempt, and retry re-queues only the failed step", async () => {
      const id = await burned();
      vi.spyOn(iris, "attestation").mockResolvedValue(null);
      await payouts.attest(id, true);
      expect(await payoutRow(id)).toMatchObject({
        status: PayoutStatus.Failed,
        error: "Circle hasn't attested the burn",
      });

      schedulerMock.enqueuePayoutAttest.mockClear();
      await expect(payouts.retry(id)).resolves.toMatchObject({
        status: PayoutStatus.Burned,
      });
      expect(schedulerMock.enqueuePayoutAttest).toHaveBeenCalledWith(id);

      vi.spyOn(iris, "attestation").mockResolvedValue(attested);
      await payouts.attest(id);
      fakeActor.publicClient.mockRejectedValue(new Error("rpc down"));
      await payouts.mint(id, true);
      expect((await payoutRow(id)).status).toBe(PayoutStatus.Failed);

      await payouts.retry(id);
      expect((await payoutRow(id)).status).toBe(PayoutStatus.Attested);
      expect(schedulerMock.enqueuePayoutMint).toHaveBeenLastCalledWith(id);

      await expect(payouts.retry(id)).rejects.toThrow(PreconditionError);
    });
  });
});

describe("PayoutService.toView", () => {
  it("skips the explorer link for a chain Kite no longer supports", () => {
    const view = new PayoutService().toView(
      {
        transferId: crypto.randomUUID(),
        destinationChainId: crypto.randomUUID(),
        destinationChain: { caip2Id: BASE_SEPOLIA },
        recipient: PAYOUT_EVM,
        mintRecipient: PAYOUT_EVM,
        amount: 1n,
        maxFee: 1n,
        message: null,
        messageHash: null,
        attestation: null,
        burnHash: "0xburn",
        destinationHash: null,
        status: PayoutStatus.Failed,
        attempts: 0,
        error: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      } as unknown as Parameters<PayoutService["toView"]>[0],
      "near:mainnet" as Caip2Id,
    );

    expect(view.burnExplorerUrl).toBeNull();
  });
});
