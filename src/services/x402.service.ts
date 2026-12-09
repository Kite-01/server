import {
  HttpError,
  ChainNotConfiguredForx402Error,
  PreconditionError,
  QuoteExpiredError,
  NotFoundError,
  postgresErrorCode,
} from "../shared/errors";
import {
  x402_PaymentPayloadSchema,
  x402_RequirementSchema,
} from "../schemas/x402.schema";
import {
  type PaymentRequirements,
  type PaymentPayload,
  type SettleResponse,
  type VerifyResponse,
} from "@x402/core/types";
import {
  ChainType,
  QuoteChannel,
  TransferStatus,
  x402_MaxTimeoutSeconds,
  x402_SettlementReserveSeconds,
  x402_MinTimeoutSeconds,
  x402_SettlementLeaseSeconds,
  x402_RetryWindowMs,
  x402_SettleRequestBudgetMs,
  x402_SettlementFollowUpMs,
  x402_StellarMaxFeeStroops,
} from "../shared/constants";
import {
  getNearActor,
  getOnchainActor,
  getStellarActor,
  getGnoActor,
} from "../shared/onchainActor";
import {
  ExactGnoFacilitator,
  decodeGnoPayment,
} from "../sdks/x402GnoFacilitator";
import {
  ESTIMATED_BLOCK_SECONDS,
  decodeSignedDelegateB64,
  fromBase64,
  parseFtTransferArgs,
} from "@x402/near";
import {
  getAddressCredentials,
  getEstimatedLedgerCloseTimeSeconds,
} from "@x402/stellar";
import {
  stellarAuthorizationValidBefore,
  x402StellarFacilitatorSigner,
} from "../sdks/x402StellarFacilitatorSigner";
import {
  Address as StellarAddress,
  scValToNative,
  Transaction as StellarTransaction,
} from "@stellar/stellar-sdk";
import { getAddress, keccak256, parseAbiItem, toHex, type Hex } from "viem";
import { deposit, quote, token, transfer, x402Resource } from "../db/schema";
import { x402NearFacilitatorSigner } from "../sdks/x402NearFacilitatorSigner";
import { extractPaymentIdentifier } from "@x402/extensions/payment-identifier";
import { x402EvmFacilitatorSigner } from "../sdks/x402EvmFacilitatorSigner";
import { and, eq, isNull, sql } from "drizzle-orm";
import { ExactStellarScheme } from "@x402/stellar/exact/facilitator";
import { x402AccessService } from "./x402Access.service";
import { withX402Observer } from "../shared/context/x402";
import { ExactNearScheme } from "@x402/near/exact/facilitator";
import { NearNativeToken } from "../shared/kiteNearContract";
import { TransferService } from "./Transfer.service";
import { x402Facilitator } from "@x402/core/facilitator";
import { ExactEvmScheme } from "@x402/evm/exact/facilitator";
import { GnoNativeToken } from "../shared/gnoAddress";
import { SafeHttpClient } from "../shared/safeHttpClient";
import { TokenService } from "./Token.service";
import { ChainService } from "./Chain.service";
import { Scheduler } from "../shared/scheduler";
import { KvService } from "./Kv.service";
import { getChain } from "../shared/chains";
import { ZodError } from "zod";
import { common } from "../shared/common";
import { kite } from "../shared/kiteContract";
import { db } from "../db";

type ValidatedPayment = Awaited<ReturnType<x402Service["validatePayment"]>>;

type x402ResourceInput = {
  url: string;
  description?: string;
  serviceName?: string;
  tags?: string[];
  iconUrl?: string;
  accepts: unknown[];
  extensions: Record<string, unknown>;
};

export type x402SettlementFollowUp = {
  appId: string;
  transferId: string;
  paymentPayload: PaymentPayload;
  paymentRequirements: PaymentRequirements;
  paymentId: string | null;
  resource?: x402ResourceInput;
  deadline: number;
};

const hasControlCharacters = (value: string) => {
  return [...value].some((character) => {
    const code = character.codePointAt(0);
    return (
      code !== undefined && (code <= 0x1f || (code >= 0x7f && code <= 0x9f))
    );
  });
};

const safeServiceName = (value: string | undefined) => {
  return value && [...value].length <= 32 && !hasControlCharacters(value)
    ? value
    : null;
};

const safeTags = (tags: string[] | undefined) => {
  if (!tags) {
    return null;
  }

  const seen = new Set<string>();
  const valid = tags.filter((tag) => {
    if ([...tag].length > 32 || !tag || hasControlCharacters(tag)) return false;
    const key = tag.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  const limited = valid.slice(0, 5);
  return limited.length ? limited : null;
};

const isSafeIconUrl = (value: string) => {
  if (value.length > 2048 || hasControlCharacters(value)) {
    return false;
  }

  try {
    const url = SafeHttpClient.getInstance().assertPublicUrl(value, () => true);
    const hostname = url.hostname.toLowerCase().replace(/\.$/, "");

    return !new Set([
      "localhost.localdomain",
      "ip6-localhost",
      "ip6-loopback",
    ]).has(hostname);
  } catch {
    return false;
  }
};

export class x402Service {
  private readonly facilitators = new Map<Caip2Id, x402Facilitator>();

  private facilitatorFor = async (caip2Id: Caip2Id) => {
    const chain = await new ChainService().getChainByCaip2Id(caip2Id);
    if (!chain?.isActive || !chain.config) {
      throw new ChainNotConfiguredForx402Error(caip2Id);
    }

    let facilitator = this.facilitators.get(caip2Id);

    if (!facilitator && getChain(caip2Id).type === ChainType.Stellar) {
      const { signer, feeBumpSigner } = x402StellarFacilitatorSigner(
        caip2Id,
        getStellarActor(),
      );

      const url =
        chain.config.rpcUrls?.[0] ?? getChain(caip2Id).publicRpcUrls[0];

      facilitator = new x402Facilitator().register(
        caip2Id,
        new ExactStellarScheme([signer], {
          rpcConfig: { url },
          areFeesSponsored: true,
          feeBumpSigner,
          maxTransactionFeeStroops: x402_StellarMaxFeeStroops,
        }),
      );

      this.facilitators.set(caip2Id, facilitator);
    }

    if (!facilitator && getChain(caip2Id).type === ChainType.Gno) {
      facilitator = new x402Facilitator().register(
        caip2Id,
        new ExactGnoFacilitator(getGnoActor(), chain.config.rpcUrls ?? []),
      );

      this.facilitators.set(caip2Id, facilitator);
    }

    if (!facilitator && getChain(caip2Id).type === ChainType.Near) {
      facilitator = new x402Facilitator().register(
        caip2Id,
        new ExactNearScheme(
          x402NearFacilitatorSigner(
            caip2Id,
            getNearActor(),
            chain.config.rpcUrls ?? [],
          ),
        ),
      );

      this.facilitators.set(caip2Id, facilitator);
    }

    if (!facilitator) {
      const signer = new x402EvmFacilitatorSigner(
        caip2Id,
        getOnchainActor(ChainType.Evm),
      );

      facilitator = new x402Facilitator().register(
        caip2Id,
        new ExactEvmScheme(signer, {
          pendingSettlementStore: {
            get: async (signature: string) => {
              const row = await db.query.transfer.findFirst({
                where: eq(
                  transfer.x402AuthorizationHash,
                  keccak256(signature as Hex),
                ),
                columns: {
                  x402BlockchainHash: true,
                },
              });

              return row?.x402BlockchainHash ?? undefined;
            },
            set: async (signature: string, transactionHash: string) => {
              await db
                .update(transfer)
                .set({ x402BlockchainHash: transactionHash })
                .where(
                  and(
                    eq(
                      transfer.x402AuthorizationHash,
                      keccak256(signature as Hex),
                    ),
                    isNull(transfer.x402BlockchainHash),
                  ),
                );
            },
            // reservations are cleared by this service once an outcome is known
            delete: async () => undefined,
          },
        }),
      );

      this.facilitators.set(caip2Id, facilitator);
    }

    return facilitator;
  };

  private assertCanTakePayment = (
    transfer_: {
      status: TransferStatus;
      quote: {
        id: string;
        expiresAt: Date;
      };
    },
    validBefore: string,
  ) => {
    if (transfer_.status !== TransferStatus.AwaitingDeposit) {
      throw new PreconditionError("Transfer is not awaiting a deposit");
    }

    const deadline = this.x402SettlementDeadline(transfer_.quote.expiresAt);
    if (Math.floor(Date.now() / 1000) > deadline) {
      throw new QuoteExpiredError(transfer_.quote.id);
    }

    if (BigInt(validBefore) > BigInt(deadline)) {
      throw new PreconditionError(
        "The authorization stays valid past the transfer's settlement window; sign it with a shorter validity",
      );
    }
  };

  private authorizationOf = async (
    payload: ReturnType<typeof x402_PaymentPayloadSchema.parse>["payload"],
    requirements: ReturnType<typeof x402_RequirementSchema.parse>,
  ) => {
    if ("authorization" in payload) {
      return {
        ...payload.authorization,
        from: common.normalizeAddress(payload.authorization.from),
        nonce: payload.authorization.nonce.toLowerCase(),
        hash: keccak256(payload.signature as Hex),
      };
    }

    if (
      "transaction" in payload &&
      getChain(requirements.network as Caip2Id).type === ChainType.Gno
    ) {
      return this.gnoAuthorizationOf(payload.transaction, requirements);
    }

    if ("transaction" in payload) {
      return this.stellarAuthorizationOf(payload.transaction, requirements);
    }

    let delegate;
    try {
      delegate = decodeSignedDelegateB64(payload.signedDelegateAction).delegate;
    } catch {
      throw new PreconditionError(
        "The signed delegate action can't be decoded",
      );
    }

    const call = delegate.functionCall;
    if (
      delegate.actionCount !== 1 ||
      !call ||
      call.methodName !== "ft_transfer"
    ) {
      throw new PreconditionError(
        "The delegate action must be a single ft_transfer",
      );
    }

    if (delegate.receiverId !== requirements.asset) {
      throw new PreconditionError("Payment asset does not match source token");
    }

    const args = parseFtTransferArgs(call.args);
    const height = await getNearActor().getBlockNumber(
      requirements.network as Caip2Id,
    );
    const blocksLeft =
      delegate.maxBlockHeight > height ? delegate.maxBlockHeight - height : 0n;

    return {
      from: delegate.senderId,
      to: args.receiver_id,
      value: args.amount,
      validBefore: String(
        Math.ceil(
          Date.now() / 1000 + Number(blocksLeft) * ESTIMATED_BLOCK_SECONDS,
        ),
      ),
      nonce: `${delegate.publicKey}:${delegate.nonce}`,
      hash: keccak256(toHex(fromBase64(payload.signedDelegateAction))),
    };
  };

  private gnoAuthorizationOf = (
    transaction: string,
    requirements: ReturnType<typeof x402_RequirementSchema.parse>,
  ) => {
    const payment = decodeGnoPayment(transaction);
    if (!payment) {
      throw new PreconditionError(
        "The payment must be a signed transaction with one bank send",
      );
    }

    const suffix = `${GnoNativeToken}`;
    if (!payment.amount.endsWith(suffix) || requirements.asset !== suffix) {
      throw new PreconditionError("x402 on Gno pays in GNOT only");
    }

    return {
      from: payment.from,
      to: payment.to,
      value: payment.amount.slice(0, -suffix.length),
      validBefore: String(
        Math.floor(Date.now() / 1000) + requirements.maxTimeoutSeconds,
      ),
      nonce: `${payment.from}:${payment.hash}`,
      hash: keccak256(toHex(payment.bytes)),
    };
  };

  private stellarAuthorizationOf = async (
    transaction: string,
    requirements: ReturnType<typeof x402_RequirementSchema.parse>,
  ) => {
    const caip2Id = requirements.network as Caip2Id;
    const actor = getStellarActor();

    let call;
    let credentials;
    try {
      const tx = new StellarTransaction(transaction, actor.passphrase(caip2Id));
      const [op] = tx.operations;
      if (tx.operations.length !== 1 || op.type !== "invokeHostFunction") {
        throw new Error();
      }
      call = op.func.invokeContract();
      credentials = getAddressCredentials(op.auth![0].credentials());
    } catch {
      throw new PreconditionError(
        "The payment must be a transaction with one token transfer",
      );
    }

    if (
      call.functionName().toString() !== "transfer" ||
      call.args().length !== 3 ||
      !credentials
    ) {
      throw new PreconditionError(
        "The payment must be a single signed token transfer",
      );
    }

    if (
      StellarAddress.fromScAddress(call.contractAddress()).toString() !==
      requirements.asset
    ) {
      throw new PreconditionError("Payment asset does not match source token");
    }

    const [from, to, amount] = call.args().map((arg) => scValToNative(arg));
    const expirationLedger = credentials.signatureExpirationLedger();
    const [latestLedger, ledgerSeconds] = await Promise.all([
      actor.getBlockNumber(caip2Id),
      getEstimatedLedgerCloseTimeSeconds(caip2Id),
    ]);

    return {
      from: String(from),
      to: String(to),
      value: String(amount),
      validBefore: stellarAuthorizationValidBefore({
        expirationLedger,
        latestLedger: Number(latestLedger),
        ledgerSeconds,
      }),
      nonce: `${from}:${credentials.nonce().toString()}`,
      hash: keccak256(toHex(Buffer.from(transaction, "base64"))),
      expirationLedger,
    };
  };

  private validatePayment = async (
    appId: string,
    paymentPayload: PaymentPayload,
    paymentRequirements: PaymentRequirements,
    allowReservedRetry = false,
  ) => {
    const payment = x402_PaymentPayloadSchema.parse(paymentPayload);
    const requirements = x402_RequirementSchema.parse(paymentRequirements);

    const authorization = await this.authorizationOf(
      payment.payload,
      requirements,
    );
    const payer = authorization.from;
    const nonce = authorization.nonce;
    const authorizationHash = authorization.hash;
    const transfer_ = await new TransferService().getTransferByPayinAddress(
      appId,
      requirements.payTo,
    );

    if (!transfer_) {
      throw new NotFoundError("transfer", requirements.payTo);
    }

    // the flags can change after the transfer was opened: never pay gas for an app no longer on x402
    await new x402AccessService().assert(appId, transfer_.quote.chainId);

    const accepted = payment.accepted;

    if (
      accepted.scheme !== requirements.scheme ||
      accepted.network !== requirements.network ||
      accepted.amount !== requirements.amount ||
      !common.isSameAddress(accepted.asset, requirements.asset) ||
      !common.isSameAddress(accepted.payTo, requirements.payTo)
    ) {
      throw new PreconditionError(
        "Payment terms do not match payment requirements",
      );
    }

    const matchesReservation =
      allowReservedRetry &&
      transfer_.x402Payer === payer &&
      transfer_.x402AuthorizationNonce === nonce &&
      transfer_.x402AuthorizationHash === authorizationHash;

    if (!matchesReservation) {
      if (transfer_.x402AuthorizationNonce) {
        throw new PreconditionError(
          "Transfer already has a reserved x402 authorization",
        );
      }

      this.assertCanTakePayment(transfer_, authorization.validBefore);
    }

    if (requirements.scheme !== "exact") {
      throw new PreconditionError("Only the exact x402 scheme is supported");
    }

    if (requirements.network !== transfer_.quote.chain.caip2Id) {
      throw new PreconditionError(
        "Payment network does not match the transfer",
      );
    }

    if (
      !common.isSameAddress(
        requirements.asset,
        transfer_.quote.sourceToken.address,
      )
    ) {
      throw new PreconditionError("Payment asset does not match source token");
    }

    if (requirements.amount !== transfer_.quote.sourceAmount.toString()) {
      throw new PreconditionError("Payment amount does not match the quote");
    }

    if (!common.isSameAddress(requirements.payTo, transfer_.payinAddress)) {
      throw new PreconditionError(
        '"PayTo" does not match the transfer address',
      );
    }

    if (!common.isSameAddress(authorization.to, transfer_.payinAddress)) {
      throw new PreconditionError(
        "Authorization destination does not match payTo",
      );
    }

    if (authorization.value !== requirements.amount) {
      throw new PreconditionError(
        "Authorization value does not match the quote",
      );
    }

    return {
      payment: {
        payer,
        nonce,
        authorizationHash,
        authorization,
        transfer: transfer_,
        matchesReservation,
      },
      paymentPayload,
      paymentRequirements,
    };
  };

  private reserve = async (transferId: string, ctx: ValidatedPayment) => {
    const [row] = await db
      .update(transfer)
      .set({
        x402Payer: ctx.payment.payer,
        x402AuthorizationNonce: ctx.payment.nonce,
        x402AuthorizationHash: ctx.payment.authorizationHash,
        x402SettlementCallId: null,
        x402BlockchainHash: null,
        x402LeaseExpiresAt: new Date(
          Date.now() + common.toMs(x402_SettlementLeaseSeconds),
        ),
      })
      .where(
        and(
          eq(transfer.id, transferId),
          eq(transfer.status, TransferStatus.AwaitingDeposit),
          isNull(transfer.x402AuthorizationNonce),
        ),
      )
      .returning({ id: transfer.id });

    return !!row;
  };

  private clearReservation = async (transferId: string, nonce: string) => {
    await db
      .update(transfer)
      .set({
        x402Payer: null,
        x402AuthorizationNonce: null,
        x402AuthorizationHash: null,
        x402SettlementCallId: null,
        x402BlockchainHash: null,
        x402LeaseExpiresAt: null,
        // not offered again: the released authorization may still land
        x402Offer: false,
      })
      .where(
        and(
          eq(transfer.id, transferId),
          eq(transfer.x402AuthorizationNonce, nonce),
        ),
      );
  };

  private paysAuthorization = async (
    caip2Id: Caip2Id,
    transactionHash: string,
    ctx: ValidatedPayment,
  ) => {
    const client = await getOnchainActor(ChainType.Evm).publicClient(caip2Id);
    const receipt = await client
      .getTransactionReceipt({ hash: transactionHash as Hex })
      .catch(() => null);

    if (!receipt) return null;
    if (receipt.status !== "success") return false;

    const { authorization } = ctx.payment;

    return receipt.logs.some((log) => {
      const transferLog = kite.parseErc20TransferLog({
        ...log,
        logIndex: log.logIndex.toString(),
      });

      return (
        !!transferLog &&
        common.isSameAddress(
          transferLog.token,
          ctx.paymentRequirements.asset,
        ) &&
        common.isSameAddress(transferLog.from, authorization.from) &&
        common.isSameAddress(transferLog.to, authorization.to) &&
        transferLog.amount === BigInt(authorization.value)
      );
    });
  };

  private findAuthorizationTransaction = async (
    caip2Id: Caip2Id,
    ctx: ValidatedPayment,
  ) => {
    const { transfer: transfer_, authorization } = ctx.payment;

    const tokenRow = await db.query.token.findFirst({
      where: and(
        eq(token.chainId, transfer_.quote.chainId),
        eq(token.address, getAddress(ctx.paymentRequirements.asset)),
      ),
    });

    if (tokenRow) {
      const recorded = await db.query.deposit.findFirst({
        where: and(
          eq(deposit.address, transfer_.payinAddress),
          eq(deposit.tokenId, tokenRow.id),
          eq(deposit.senderAddress, getAddress(authorization.from)),
          eq(deposit.amount, BigInt(authorization.value)),
        ),
      });

      if (recorded) return recorded.blockchainHash;
    }

    try {
      // how far back to look for an authorization's transaction (well beyond a quote's life)
      const AuthorizationLookbackBlocks = 5000n;
      const AuthorizationUsedEvent = parseAbiItem(
        "event AuthorizationUsed(address indexed authorizer, bytes32 indexed nonce)",
      );

      const client = await getOnchainActor(ChainType.Evm).publicClient(caip2Id);
      const latest = await client.getBlockNumber();
      const logs = await client.getLogs({
        address: getAddress(ctx.paymentRequirements.asset),
        event: AuthorizationUsedEvent,
        args: {
          authorizer: getAddress(authorization.from),
          nonce: authorization.nonce as Hex,
        },
        fromBlock:
          latest > AuthorizationLookbackBlocks
            ? latest - AuthorizationLookbackBlocks
            : 0n,
        toBlock: latest,
      });

      for (const log of logs) {
        if (
          log.transactionHash &&
          (await this.paysAuthorization(caip2Id, log.transactionHash, ctx))
        ) {
          return log.transactionHash;
        }
      }
    } catch {
      // not found this time; a later retry looks again.
    }

    return null;
  };

  private resolveReservation = async (
    ctx: ValidatedPayment,
    holdsLease: boolean,
  ): Promise<
    | { kind: "settled"; transactionHash: string }
    | { kind: "pending"; transactionHash?: string }
    | { kind: "unpaid" }
  > => {
    const caip2Id = ctx.payment.transfer.quote.chain.caip2Id;
    const row = await db.query.transfer.findFirst({
      where: eq(transfer.id, ctx.payment.transfer.id),
    });

    if (!row || row.x402AuthorizationNonce !== ctx.payment.nonce) {
      return {
        kind: "unpaid",
      };
    }

    if (getChain(caip2Id).type === ChainType.Near) {
      return this.resolveNearReservation(ctx, row, holdsLease);
    }

    if (getChain(caip2Id).type === ChainType.Stellar) {
      return this.resolveStellarReservation(ctx, row, holdsLease);
    }

    if (getChain(caip2Id).type === ChainType.Gno) {
      return this.resolveGnoReservation(ctx, row, holdsLease);
    }

    if (row.x402BlockchainHash) {
      const paid = await this.paysAuthorization(
        caip2Id,
        row.x402BlockchainHash,
        ctx,
      );

      if (paid) {
        return {
          kind: "settled",
          transactionHash: row.x402BlockchainHash,
        };
      }

      if (paid === null) {
        return {
          kind: "pending",
          transactionHash: row.x402BlockchainHash,
        };
      }
    }

    if (row.x402SettlementCallId) {
      const onchainActor = getOnchainActor(ChainType.Evm);
      const status = await onchainActor
        .getTransactionStatus(caip2Id, row.x402SettlementCallId, {
          variables: await new KvService().getSdkOptionVariables(),
        })
        .catch((): OnchainActorCallStatus => ({ status: "pending" }));

      if (status.status === "pending") {
        return {
          kind: "pending",
        };
      }

      if (status.status === "success") {
        const paid = await this.paysAuthorization(
          caip2Id,
          status.transactionHash,
          ctx,
        );

        if (paid) {
          return {
            kind: "settled",
            transactionHash: status.transactionHash,
          };
        }

        if (paid === null) {
          return {
            kind: "pending",
            transactionHash: status.transactionHash,
          };
        }
      }
    }

    const used = await new TokenService().isAuthorizationUsed(
      caip2Id,
      ctx.paymentRequirements.asset,
      ctx.payment.payer,
      ctx.payment.nonce,
    );

    if (used === null) {
      return {
        kind: "pending",
      };
    }

    if (used) {
      const transactionHash = await this.findAuthorizationTransaction(
        caip2Id,
        ctx,
      );

      return transactionHash
        ? { kind: "settled", transactionHash }
        : { kind: "pending" };
    }

    if (
      !holdsLease &&
      row.x402LeaseExpiresAt &&
      row.x402LeaseExpiresAt > new Date()
    ) {
      return {
        kind: "pending",
      };
    }

    await this.clearReservation(row.id, ctx.payment.nonce);

    return {
      kind: "unpaid",
    };
  };

  private resolveNearReservation = async (
    ctx: ValidatedPayment,
    row: {
      id: string;
      x402BlockchainHash: string | null;
      x402LeaseExpiresAt: Date | null;
    },
    holdsLease: boolean,
  ): Promise<
    | { kind: "settled"; transactionHash: string }
    | { kind: "pending"; transactionHash?: string }
    | { kind: "unpaid" }
  > => {
    const caip2Id = ctx.payment.transfer.quote.chain.caip2Id;
    const actor = getNearActor();

    if (row.x402BlockchainHash) {
      const outcome = await actor
        .getOutcome(caip2Id, row.x402BlockchainHash)
        .catch(() => null);

      if (outcome?.status === "success" && !outcome.failure) {
        return {
          kind: "settled",
          transactionHash: row.x402BlockchainHash,
        };
      }

      if (!outcome) {
        return {
          kind: "pending",
          transactionHash: row.x402BlockchainHash,
        };
      }
    }

    // `ed25519:<key>:<nonce>`
    const split = ctx.payment.nonce.lastIndexOf(":");
    const publicKey = ctx.payment.nonce.slice(0, split);
    const nonce = ctx.payment.nonce.slice(split + 1);

    const key = await actor
      .viewAccessKey(caip2Id, ctx.payment.payer, publicKey)
      .catch(() => undefined);

    if (key === undefined) return { kind: "pending" };
    if (key && key.nonce >= BigInt(nonce)) return { kind: "pending" };

    if (
      !holdsLease &&
      row.x402LeaseExpiresAt &&
      row.x402LeaseExpiresAt > new Date()
    ) {
      return {
        kind: "pending",
      };
    }

    await this.clearReservation(row.id, ctx.payment.nonce);
    return {
      kind: "unpaid",
    };
  };

  private resolveStellarReservation = async (
    ctx: ValidatedPayment,
    row: {
      id: string;
      x402BlockchainHash: string | null;
      x402LeaseExpiresAt: Date | null;
    },
    holdsLease: boolean,
  ): Promise<
    | { kind: "settled"; transactionHash: string }
    | { kind: "pending"; transactionHash?: string }
    | { kind: "unpaid" }
  > => {
    const caip2Id = ctx.payment.transfer.quote.chain.caip2Id;
    const actor = getStellarActor();
    const transactionHash = row.x402BlockchainHash;

    if (transactionHash) {
      const status = await actor.getTransactionStatus(caip2Id, transactionHash);
      if (status.status === "success") {
        return {
          kind: "settled",
          transactionHash,
        };
      }

      if (status.status === "pending") {
        const latest = await actor.getBlockNumber(caip2Id).catch(() => null);
        const expiration = (
          ctx.payment.authorization as { expirationLedger?: number }
        ).expirationLedger;
        if (latest === null || !expiration || latest <= BigInt(expiration)) {
          return {
            kind: "pending",
            transactionHash,
          };
        }
      }
    }

    if (
      !holdsLease &&
      row.x402LeaseExpiresAt &&
      row.x402LeaseExpiresAt > new Date()
    ) {
      return {
        kind: "pending",
      };
    }

    await this.clearReservation(row.id, ctx.payment.nonce);
    return {
      kind: "unpaid",
    };
  };

  private resolveGnoReservation = async (
    ctx: ValidatedPayment,
    row: {
      id: string;
      x402BlockchainHash: string | null;
      x402LeaseExpiresAt: Date | null;
    },
    holdsLease: boolean,
  ): Promise<
    | { kind: "settled"; transactionHash: string }
    | { kind: "pending"; transactionHash?: string }
    | { kind: "unpaid" }
  > => {
    const caip2Id = ctx.payment.transfer.quote.chain.caip2Id;
    const transactionHash = row.x402BlockchainHash;

    if (transactionHash) {
      const status = await getGnoActor().getTransactionStatus(
        caip2Id,
        transactionHash,
      );
      if (status.status === "success") {
        return {
          kind: "settled",
          transactionHash,
        };
      }

      if (status.status === "pending") {
        const facilitator = await this.facilitatorFor(caip2Id);
        const landable = await facilitator
          .verify(ctx.paymentPayload, ctx.paymentRequirements)
          .then((result) => result.isValid)
          .catch(() => true);

        if (landable) {
          return {
            kind: "pending",
            transactionHash,
          };
        }
      }
    }

    if (
      !holdsLease &&
      row.x402LeaseExpiresAt &&
      row.x402LeaseExpiresAt > new Date()
    ) {
      return {
        kind: "pending",
      };
    }

    await this.clearReservation(row.id, ctx.payment.nonce);
    return {
      kind: "unpaid",
    };
  };

  private acceptSettlement = async (
    ctx: ValidatedPayment,
    transactionHash: string,
    paymentId: string | null,
    resource?: x402ResourceInput,
  ): Promise<SettleResponse> => {
    const transferId = ctx.payment.transfer.id;
    const caip2Id = ctx.payment.transfer.quote.chain.caip2Id;

    let accepted: { status: TransferStatus } | undefined;

    try {
      accepted = await db.transaction(async (tx) => {
        let resourceId: string | null = null;
        const bazaar =
          resource?.extensions &&
          Object.hasOwn(resource.extensions, "bazaar") &&
          resource.extensions.bazaar !== undefined;

        if (resource && bazaar) {
          const serviceName = safeServiceName(resource.serviceName);
          const tags = safeTags(resource.tags);
          const iconUrl =
            resource.iconUrl && isSafeIconUrl(resource.iconUrl)
              ? resource.iconUrl
              : null;

          const extensions = {
            bazaar: resource.extensions.bazaar,
          };

          const [catalogued] = await tx
            .insert(x402Resource)
            .values({
              appId: ctx.payment.transfer.appId,
              url: resource.url,
              description: resource.description ?? null,
              serviceName,
              tags,
              iconUrl,
              accepts: resource.accepts,
              extensions,
              lastSettledAt: new Date(),
            })
            .onConflictDoUpdate({
              target: [x402Resource.appId, x402Resource.url],
              set: {
                description: resource.description ?? null,
                serviceName,
                tags,
                iconUrl,
                accepts: resource.accepts,
                extensions,
                lastSettledAt: new Date(),
              },
            })
            .returning({ id: x402Resource.id });

          resourceId = catalogued.id;
        }

        const [updated] = await tx
          .update(transfer)
          .set({
            x402BlockchainHash: transactionHash,
            x402LeaseExpiresAt: null,
            x402SettledAt: sql`coalesce(${transfer.x402SettledAt}, now())`,
            ...(paymentId ? { x402PaymentId: paymentId } : {}),
            ...(resourceId ? { x402ResourceId: resourceId } : {}),
          })
          .where(
            and(
              eq(transfer.id, transferId),
              eq(transfer.x402AuthorizationNonce, ctx.payment.nonce),
            ),
          )
          .returning({ status: transfer.status });

        return updated;
      });
    } catch (error) {
      if (paymentId && postgresErrorCode(error) === "23505") {
        throw new HttpError(
          409,
          "Conflict",
          "Payment identifier is already used",
        );
      }

      throw error;
    }

    if (accepted?.status === TransferStatus.AwaitingDeposit) {
      await new TransferService().transitionTransferStatus(
        transferId,
        TransferStatus.AwaitingDeposit,
        TransferStatus.x402Settled,
        "x402 authorization settled",
      );
    }

    await Scheduler.enqueueSettle(transferId);

    return {
      success: true,
      payer: ctx.payment.payer,
      transaction: transactionHash,
      network: caip2Id,
    };
  };

  private pendingResponse = (
    ctx: ValidatedPayment,
    transactionHash?: string,
  ): SettleResponse => {
    return {
      success: false,
      errorReason: "settlement_pending",
      errorMessage:
        "The payment was submitted but isn't confirmed yet; retry settle with the same payload",
      payer: ctx.payment.payer,
      transaction: transactionHash ?? "",
      network: ctx.payment.transfer.quote.chain.caip2Id,
    };
  };

  private enqueueSettlementFollowUp = async (
    ctx: ValidatedPayment,
    paymentId: string | null,
    resource?: x402ResourceInput,
  ) => {
    await Scheduler.enqueueX402SettlementFollowUp({
      appId: ctx.payment.transfer.appId,
      transferId: ctx.payment.transfer.id,
      paymentPayload: ctx.paymentPayload,
      paymentRequirements: ctx.paymentRequirements,
      paymentId,
      resource,
      deadline: Math.min(
        this.x402SettlementDeadline(ctx.payment.transfer.quote.expiresAt) *
          1000,
        Date.now() + x402_SettlementFollowUpMs,
      ),
    });
  };

  followUpSettlement = async (followUp: x402SettlementFollowUp) => {
    let ctx: ValidatedPayment;

    try {
      ctx = await this.validatePayment(
        followUp.appId,
        followUp.paymentPayload,
        followUp.paymentRequirements,
        true,
      );
    } catch (error) {
      if (
        error instanceof HttpError ||
        error instanceof PreconditionError ||
        error instanceof NotFoundError ||
        error instanceof QuoteExpiredError ||
        error instanceof ZodError
      ) {
        return;
      }

      throw error;
    }

    if (
      !ctx.payment.matchesReservation ||
      ctx.payment.transfer.id !== followUp.transferId ||
      ctx.payment.transfer.x402SettledAt
    ) {
      return;
    }

    const outcome = await this.resolveReservation(ctx, false);

    if (outcome.kind === "settled") {
      try {
        await this.acceptSettlement(
          ctx,
          outcome.transactionHash,
          followUp.paymentId,
          followUp.resource,
        );
      } catch (error) {
        if (error instanceof HttpError && error.status === 409) {
          return;
        }

        throw error;
      }

      return;
    }

    if (outcome.kind === "unpaid" || Date.now() >= followUp.deadline) {
      return;
    }

    throw new Error("x402 settlement is still pending");
  };

  x402SettlementDeadline = (expiresAt: Date) => {
    return (
      Math.floor(expiresAt.getTime() / 1000) - x402_SettlementReserveSeconds
    );
  };

  x402MaxTimeoutSeconds = (expiresAt: Date, now = Date.now()) => {
    return Math.min(
      x402_MaxTimeoutSeconds,
      this.x402SettlementDeadline(expiresAt) -
        x402_SettlementReserveSeconds -
        Math.ceil(now / 1000),
    );
  };

  getSupported = async (appId?: string) => {
    const kinds: Array<{
      x402Version: number;
      scheme: string;
      network: string;
      extra?: Record<string, unknown>;
    }> = [];

    const chains = await new ChainService().getActiveChains();
    const levels = appId
      ? await new x402AccessService().getAppLevels(appId)
      : null;

    for (const chain of chains) {
      if (!chain.config?.x402Enabled) continue;
      if (
        levels &&
        (!levels.app ||
          !levels.allowed.has(chain.id) ||
          !levels.enabled.has(chain.id))
      ) {
        continue;
      }

      const tokens = await new TokenService().getTokensByChainId(chain.id);
      const near = getChain(chain.caip2Id).type === ChainType.Near;
      const stellar = getChain(chain.caip2Id).type === ChainType.Stellar;
      const gno = getChain(chain.caip2Id).type === ChainType.Gno;

      for (const token of tokens) {
        if (gno) {
          if (token.address === GnoNativeToken) {
            kinds.push({
              x402Version: 2,
              scheme: "exact",
              network: chain.caip2Id,
              extra: {
                asset: token.address,
                areFeesSponsored: false,
              },
            });
          }

          continue;
        }

        if (stellar) {
          kinds.push({
            x402Version: 2,
            scheme: "exact",
            network: chain.caip2Id,
            extra: {
              asset: token.address,
              areFeesSponsored: true,
            },
          });

          continue;
        }

        if (near) {
          if (token.address !== NearNativeToken) {
            kinds.push({
              x402Version: 2,
              scheme: "exact",
              network: chain.caip2Id,
              extra: {
                asset: token.address,
              },
            });
          }

          continue;
        }

        if (!token.supportsEIP3009 || !token.version) {
          continue;
        }

        kinds.push({
          x402Version: 2,
          scheme: "exact",
          network: chain.caip2Id,
          extra: {
            asset: token.address,
            name: token.name,
            version: token.version,
          },
        });
      }
    }

    return {
      kinds,
      extensions: ["bazaar", "payment-identifier"],
      signers: {
        "eip155:*": [getOnchainActor(ChainType.Evm).getAddress()],
        "near:*": [getNearActor().getAddress()],
        "stellar:*": [getStellarActor().keypair(1).publicKey()],
      },
    };
  };

  createTransfer = async (
    appId: string,
    quoteId: string,
    options?: { track?: boolean; x402Offer?: boolean },
  ) => {
    const quote_ = await db.query.quote.findFirst({
      where: eq(quote.id, quoteId),
      with: {
        chain: {
          columns: {
            caip2Id: true,
          },
        },
      },
      columns: {
        id: true,
        chainId: true,
      },
    });

    if (!quote_) throw new NotFoundError("quote", quoteId);
    await new x402AccessService().assert(appId, quote_.chainId);

    const operatorAddress = getOnchainActor(
      getChain(quote_.chain.caip2Id).type,
    ).getAddress();

    return new TransferService().createTransfer(
      appId,
      quoteId,
      operatorAddress,
      { ...options, channel: QuoteChannel.x402 },
    );
  };

  getPaymentRequirements = async (appId: string, transferId: string) => {
    const transfer_ = await new TransferService().getTransfer(
      appId,
      transferId,
    );

    if (!transfer_) {
      throw new NotFoundError("transfer", transferId);
    }

    if (transfer_.status !== TransferStatus.AwaitingDeposit) {
      throw new PreconditionError("Transfer is not awaiting a deposit");
    }

    if (transfer_.quote.expiresAt.getTime() <= Date.now()) {
      throw new QuoteExpiredError(transfer_.quote.id);
    }

    const caip2Id = transfer_.quote.chain.caip2Id;
    await this.facilitatorFor(caip2Id);

    const maxTimeoutSeconds = this.x402MaxTimeoutSeconds(
      transfer_.quote.expiresAt,
    );

    if (maxTimeoutSeconds < x402_MinTimeoutSeconds) {
      throw new PreconditionError(
        "The quote expires too soon to take an x402 payment; create a new quote",
      );
    }

    if (getChain(caip2Id).type === ChainType.Stellar) {
      return {
        scheme: "exact" as const,
        network: caip2Id,
        asset: transfer_.quote.sourceToken.address,
        amount: transfer_.quote.sourceAmount.toString(),
        payTo: transfer_.payinAddress,
        maxTimeoutSeconds,
        extra: { areFeesSponsored: true },
      };
    }

    if (getChain(caip2Id).type === ChainType.Gno) {
      if (transfer_.quote.sourceToken.address !== GnoNativeToken) {
        throw new PreconditionError("x402 on Gno pays in GNOT only");
      }

      return {
        scheme: "exact" as const,
        network: caip2Id,
        asset: GnoNativeToken,
        amount: transfer_.quote.sourceAmount.toString(),
        payTo: transfer_.payinAddress,
        maxTimeoutSeconds,
        extra: { areFeesSponsored: false },
      };
    }

    if (getChain(caip2Id).type === ChainType.Near) {
      if (transfer_.quote.sourceToken.address === NearNativeToken) {
        throw new PreconditionError(
          "x402 on NEAR pays with a token's ft_transfer, not native NEAR",
        );
      }

      return {
        scheme: "exact" as const,
        network: caip2Id,
        asset: transfer_.quote.sourceToken.address,
        amount: transfer_.quote.sourceAmount.toString(),
        payTo: transfer_.payinAddress,
        maxTimeoutSeconds,
        extra: {},
      };
    }

    const domain = await new TokenService().readTokenDomain(
      caip2Id,
      transfer_.quote.sourceToken.address,
    );

    if (!domain) {
      throw new PreconditionError(
        "Source token doesn't support EIP-3009 transfers",
      );
    }

    return {
      scheme: "exact" as const,
      network: caip2Id,
      asset: transfer_.quote.sourceToken.address,
      amount: transfer_.quote.sourceAmount.toString(),
      payTo: transfer_.payinAddress,
      maxTimeoutSeconds,
      extra: {
        name: domain.name,
        version: domain.version,
      },
    };
  };

  verify = async (
    appId: string,
    paymentPayload: PaymentPayload,
    paymentRequirements: PaymentRequirements,
  ): Promise<VerifyResponse> => {
    const ctx = await this.validatePayment(
      appId,
      paymentPayload,
      paymentRequirements,
      true,
    );

    if (ctx.payment.matchesReservation) {
      const transfer_ = ctx.payment.transfer;
      const paymentId = extractPaymentIdentifier(paymentPayload);
      const retry =
        transfer_.status === TransferStatus.AwaitingDeposit ||
        (!!paymentId &&
          paymentId === transfer_.x402PaymentId &&
          !!transfer_.x402SettledAt &&
          Date.now() - transfer_.x402SettledAt.getTime() < x402_RetryWindowMs);

      if (!retry) {
        throw new PreconditionError("This payment has already been used");
      }

      return { isValid: true, payer: ctx.payment.payer };
    }

    const facilitator = await this.facilitatorFor(
      ctx.payment.transfer.quote.chain.caip2Id,
    );

    return facilitator.verify(ctx.paymentPayload, ctx.paymentRequirements);
  };

  settle = async (
    appId: string,
    paymentPayload: PaymentPayload,
    paymentRequirements: PaymentRequirements,
    beforeNewPayment?: () => Promise<void>,
    resource?: x402ResourceInput,
  ): Promise<SettleResponse> => {
    const ctx = await this.validatePayment(
      appId,
      paymentPayload,
      paymentRequirements,
      true,
    );

    const transfer_ = ctx.payment.transfer;
    const caip2Id = transfer_.quote.chain.caip2Id;
    const facilitator = await this.facilitatorFor(caip2Id);
    const paymentId = extractPaymentIdentifier(paymentPayload);

    if (paymentId) {
      const existing = await db.query.transfer.findFirst({
        where: and(
          eq(transfer.appId, appId),
          eq(transfer.x402PaymentId, paymentId),
        ),
        columns: {
          id: true,
        },
      });

      if (existing && existing.id !== transfer_.id) {
        throw new HttpError(
          409,
          "Conflict",
          "Payment identifier is already used",
        );
      }

      if (transfer_.x402PaymentId && transfer_.x402PaymentId !== paymentId) {
        throw new HttpError(
          409,
          "Conflict",
          "Transfer already has a different payment identifier",
        );
      }
    }

    if (ctx.payment.matchesReservation) {
      const outcome = await this.resolveReservation(ctx, false);
      if (outcome.kind === "settled") {
        return this.acceptSettlement(
          ctx,
          outcome.transactionHash,
          paymentId,
          resource,
        );
      }

      if (outcome.kind === "pending") {
        return this.pendingResponse(ctx, outcome.transactionHash);
      }

      const latest = await new TransferService().getTransfer(
        appId,
        transfer_.id,
      );

      if (!latest) {
        throw new NotFoundError("transfer", transfer_.id);
      }

      this.assertCanTakePayment(latest, ctx.payment.authorization.validBefore);
    }

    await beforeNewPayment?.();

    const verification = await facilitator.verify(
      ctx.paymentPayload,
      ctx.paymentRequirements,
    );

    if (!verification.isValid) {
      return {
        success: false,
        errorReason: verification.invalidReason,
        errorMessage: verification.invalidMessage,
        payer: ctx.payment.payer,
        transaction: "",
        network: caip2Id,
      };
    }

    if (!(await this.reserve(transfer_.id, ctx))) {
      throw new PreconditionError(
        "Another x402 settlement is already in progress for this transfer",
      );
    }

    const reservation = and(
      eq(transfer.id, transfer_.id),
      eq(transfer.x402AuthorizationNonce, ctx.payment.nonce),
    );

    let result: SettleResponse | undefined;
    let failure: unknown;
    let expired = false;
    let timer: ReturnType<typeof setTimeout>;

    const budget = new Promise<null>((resolve) => {
      timer = setTimeout(() => {
        expired = true;
        resolve(null);
      }, x402_SettleRequestBudgetMs);
    });

    const settlement = withX402Observer(
      {
        onSubmitted: async (callId) => {
          await db
            .update(transfer)
            .set({ x402SettlementCallId: callId })
            .where(reservation);
        },
        onBroadcast: async (transactionHash) => {
          await db
            .update(transfer)
            .set({ x402BlockchainHash: transactionHash })
            .where(and(reservation, isNull(transfer.x402BlockchainHash)));
        },
      },
      () => facilitator.settle(ctx.paymentPayload, ctx.paymentRequirements),
    );

    try {
      result = (await Promise.race([settlement, budget])) ?? undefined;
    } catch (error) {
      failure = error;
    } finally {
      clearTimeout(timer!);
    }

    if (expired) {
      void settlement
        .then(async (settled) => {
          if (settled?.success) {
            await this.acceptSettlement(
              ctx,
              settled.transaction,
              paymentId,
              resource,
            );
          }
        })
        .catch(() => undefined);

      void this.enqueueSettlementFollowUp(ctx, paymentId, resource).catch(
        () => undefined,
      );

      const row = await db.query.transfer.findFirst({
        where: eq(transfer.id, transfer_.id),
        columns: {
          x402BlockchainHash: true,
        },
      });

      return this.pendingResponse(ctx, row?.x402BlockchainHash ?? undefined);
    }

    if (result?.success) {
      return this.acceptSettlement(
        ctx,
        result.transaction,
        paymentId,
        resource,
      );
    }

    const outcome = await this.resolveReservation(ctx, true);

    if (outcome.kind === "settled") {
      return this.acceptSettlement(
        ctx,
        outcome.transactionHash,
        paymentId,
        resource,
      );
    }

    if (outcome.kind === "pending") {
      return this.pendingResponse(
        ctx,
        outcome.transactionHash ?? result?.transaction,
      );
    }

    if (failure || !result) throw failure;
    return result;
  };
}
