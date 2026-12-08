import { x402EvmFacilitatorSigner } from "../x402EvmFacilitatorSigner";
import { describe, expect, it, vi } from "vitest";
import { type OnchainActor } from "../interfaces/OnchainActor";
import { type Hex } from "viem";

describe("x402EvmFacilitatorSigner", () => {
  it("returns pending before an EVM receipt wait exceeds the edge timeout", async () => {
    const waitForReceipt = vi
      .fn()
      .mockResolvedValue({ status: "success", logs: [] });

    const actor: OnchainActor = {
      getAddress: vi.fn(),
      publicClient: vi.fn(),
      submitTransaction: vi.fn(),
      getTransactionStatus: vi.fn(),
      getSponsorshipError: vi.fn(),
      waitForTransaction: vi.fn(),
      sendTransaction: vi.fn(),
      waitForReceipt,
      getConfirmations: vi.fn(),
      ethCall: vi.fn(),
      getBalance: vi.fn(),
      getContractCode: vi.fn(),
      getBlockNumber: vi.fn(),
      getBlockTimestamp: vi.fn(),
      getGasPrice: vi.fn(),
    };

    const caip2Id = "eip155:11155111" as Caip2Id;
    const hash = `0x${"a".repeat(64)}` as Hex;
    const signer = new x402EvmFacilitatorSigner(caip2Id, actor);

    await signer.waitForTransactionReceipt({
      hash,
    });

    expect(waitForReceipt).toHaveBeenCalledWith(caip2Id, hash, 45_000);
  });
});
