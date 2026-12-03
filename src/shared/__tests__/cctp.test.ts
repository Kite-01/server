import {
  buildCCTPLeg,
  CCTPPayout,
  forwarderHookData,
  noPayoutReason,
} from "../cctp";
import { encodeAbiParameters, keccak256 } from "viem";
import { KiteFactory__factory } from "@kite-01/contracts/typechain/factories/contracts/KiteFactory__factory.js";
import { describe, expect, it } from "vitest";
import { Chains } from "../chains/registry";
import { kite } from "../kiteContract";

const ShopAddress = "GCFIRY65OQE7DFP5KLNS2PF2LVZMUZYJX4OZIEQ36N2IQANUB5XVYOJR";
const BaseSepoliaUsdc = "0x036CbD53842c5426634e7929541eC2318f3dCF7e";

describe("CCTPPayout", () => {
  it("is true exactly for registry entries with a CCTP domain", () => {
    for (const chain of Object.values(Chains)) {
      expect(CCTPPayout(chain.caip2Id)).toBe(!!chain.descriptors?.CCTP);
    }

    expect(CCTPPayout("eip155:84532")).toBe(true);
    expect(CCTPPayout("stellar:testnet")).toBe(true);
    expect(CCTPPayout("eip155:97")).toBe(false);
    expect(CCTPPayout("near:testnet")).toBe(false);
  });

  it("needs the chain to settle in its native USDC", () => {
    expect(noPayoutReason("eip155:84532", BaseSepoliaUsdc)).toBeNull();
    expect(noPayoutReason("eip155:97", BaseSepoliaUsdc)).toBe("NoCctpRoute");
    expect(noPayoutReason("eip155:84532", `0x${"11".repeat(20)}`)).toBe(
      "SettlementTokenNotUsdc",
    );
  });
});

describe("buildCCTPLeg", () => {
  it("mints to an EVM address with any caller and no hook", () => {
    const leg = buildCCTPLeg({
      source: "eip155:84532",
      payout: {
        caip2Id: "eip155:5042002",
        address: `0x${"AB".repeat(20)}`,
      },
    });

    expect(leg).toEqual({
      tokenMessenger: "0x8FE6B999Dc680CcFDD5Bf7EB0974218be2542DAA",
      destinationDomain: 26,
      mintRecipient: `0x${"00".repeat(12)}${"ab".repeat(20)}`,
      destinationCaller: `0x${"00".repeat(32)}`,
      hookData: "0x",
      maxFee: 0n,
      minFinalityThreshold: 2000,
    });
  });

  it("mints to Stellar through the forwarder, with the payout in the hook", () => {
    const leg = buildCCTPLeg({
      source: "eip155:84532",
      payout: {
        caip2Id: "stellar:testnet",
        address: ShopAddress,
      },
    });

    const forwarder =
      "0x3de86ac50b47eaf2840fe23e48179551660fd1072fba6f445d4a6bd7af4ab93e";
    expect(leg.destinationDomain).toBe(27);
    expect(leg.mintRecipient).toBe(forwarder);
    expect(leg.destinationCaller).toBe(forwarder);
    expect(leg.hookData).toBe(forwarderHookData(ShopAddress));
    expect(leg.hookData).toBe(
      `0x${"00".repeat(28)}00000038${Buffer.from(ShopAddress).toString("hex")}`,
    );
  });

  it("refuses a chain without a route", () => {
    expect(() =>
      buildCCTPLeg({
        source: "eip155:97",
        payout: {
          caip2Id: "eip155:84532",
          address: `0x${"ab".repeat(20)}`,
        },
      }),
    ).toThrow();
  });
});

describe("EVM transfer with a CCTP leg", () => {
  it("hashes to the contracts' salt", () => {
    const t = kite.buildTransferInput({
      transferId: "7d0c3a52-2f1e-4b8a-9c61-0f3e2d1c4b5a",
      payInTokenAddress: BaseSepoliaUsdc,
      amountIn: 5_000_000n,
      settlementTokenAddress: BaseSepoliaUsdc,
      settlementRecipient: `0x${"11".repeat(20)}`,
      minAmountOut: 4_950_000n,
      fees: [
        {
          id: "1f2e3d4c-5b6a-4978-8695-a4b3c2d1e0f9",
          recipient: `0x${"22".repeat(20)}`,
          amount: 50_000n,
        },
      ],
      refundAddress: `0x${"33".repeat(20)}`,
      expiresAt: new Date(1_800_000_000_000),
      routerAddress: `0x${"00".repeat(20)}`,
      poolFeeTier: 0,
      implementation: `0x${"55".repeat(20)}`,
      cctp: buildCCTPLeg({
        source: "eip155:84532",
        payout: {
          caip2Id: "stellar:testnet",
          address: ShopAddress,
        },
      }),
    });

    expect(kite.validateTransferInput(t)).toBeNull();

    const input = KiteFactory__factory.abi.find(
      (item) => item.type === "function" && item.name === "predictAddress",
    )!.inputs;
    expect(keccak256(encodeAbiParameters(input, [t]))).toBe(
      "0xf4d0916994e7b6c7b5f3f3410512f41ec03eb34d696cfb1354983a18e8990fc1",
    );
  });
});
