import {
  ApiKeyScope,
  ChainStatus,
  ChainType,
  FeeType,
  KeyType,
  KeyVars,
  PaymentLinkUsage,
  Provider,
  ProviderAction,
  PayoutStatus,
  QuoteChannel,
  Settlement,
  SettlementReason,
  TransferStatus,
  WebhookCategory,
} from "../shared/constants";
import { type Static, type TSchema, Type } from "@sinclair/typebox";
import { Digits, ChainAddress, t, Uuid } from "./schema";
import { Elysia } from "elysia";

const named = (name: string) => {
  return {
    $id: `#/components/schemas/${name}`,
  };
};

const ref = <T extends TSchema>(schema: T) => {
  return t.Unsafe<Static<T>>(t.Ref(schema.$id!));
};

const Nullable = <T extends TSchema>(schema: T) => {
  return t.Union([schema, t.Null()]);
};

const List = <T extends TSchema>(name: string, item: T) => {
  return t.Array(ref(item), named(name));
};

const Page = <T extends TSchema>(name: string, item: T) => {
  return t.Object(
    { data: t.Array(ref(item)), page: Int, pageSize: Int, total: Int },
    named(name),
  );
};

const Int = Type.Integer();
const Json = t.Record(t.String(), t.Unknown());
const BigIntString = t.Unsafe<bigint>(Digits);
const Timestamp = t.Unsafe<Date>(t.String({ format: "date-time" }));

const App = t.Object(
  {
    id: Uuid,
    name: t.String(),
    icon: Nullable(t.String()),
    websiteUrl: Nullable(t.String()),
    termsOfServiceUrl: Nullable(t.String()),
    privacyPolicyUrl: Nullable(t.String()),
    x402Enabled: t.Boolean(),
    x402Chains: t.Array(Uuid),
    payoutChainId: Nullable(Uuid),
    payoutAddress: Nullable(t.String()),
    nearIntentsChainId: Nullable(Uuid),
    nearIntentsAppPaysFee: t.Boolean(),
    deletedAt: Nullable(Timestamp),
    createdAt: Timestamp,
    updatedAt: Timestamp,
  },
  named("App"),
);

const AppChain = t.Object(
  {
    chainId: Uuid,
    address: ChainAddress,
    x402Allowed: t.Boolean(),
    x402Enabled: t.Boolean(),
    CCTPPayout: t.Boolean(),
    createdAt: Timestamp,
    updatedAt: Timestamp,
  },
  named("AppChain"),
);

const ApiKey = t.Object(
  {
    id: Uuid,
    appId: Uuid,
    label: t.String(),
    publicKey: t.String(),
    scopes: t.Array(t.Enum(ApiKeyScope)),
    lastUsedAt: Nullable(Timestamp),
    revokedAt: Nullable(Timestamp),
    expiresAt: Nullable(Timestamp),
    createdAt: Timestamp,
    updatedAt: Timestamp,
  },
  named("ApiKey"),
);

const Chain = t.Object(
  {
    id: Uuid,
    isActive: t.Boolean(),
    caip2Id: t.String(),
    icon: Nullable(t.String()),
    deletedAt: Nullable(Timestamp),
    createdAt: Timestamp,
    updatedAt: Timestamp,
  },
  named("Chain"),
);

const Token = t.Object(
  {
    id: Uuid,
    chainId: Uuid,
    address: ChainAddress,
    symbol: t.String(),
    decimals: Int,
    name: t.String(),
    version: Nullable(t.String()),
    icon: Nullable(t.String()),
    coingeckoId: Nullable(t.String()),
    supportsEIP3009: t.Boolean(),
    listed: t.Boolean(),
    deletedAt: Nullable(Timestamp),
    createdAt: Timestamp,
    updatedAt: Timestamp,
  },
  named("Token"),
);

const TokenWithChain = t.Object(
  { ...Token.properties, chain: ref(Chain) },
  named("TokenWithChain"),
);

const ChainConfig = t.Object(
  {
    chainId: Uuid,
    rpcUrls: Nullable(t.Array(t.String())),
    slippageBps: Int,
    kiteFactoryAddress: ChainAddress,
    usdPeggedTokenId: Nullable(Uuid),
    settlementTokenId: Uuid,
    onchainNotifierProviders: t.Array(t.Enum(Provider)),
    gasSponsorProviders: t.Array(t.Enum(Provider)),
    maxGasPrice: Nullable(BigIntString),
    x402Enabled: t.Boolean(),
    createdAt: Timestamp,
    updatedAt: Timestamp,
    settlementToken: ref(Token),
    usdPeggedToken: Nullable(ref(Token)),
  },
  named("ChainConfig"),
);

const ChainWithConfig = t.Object(
  {
    ...Chain.properties,
    config: Nullable(ref(ChainConfig)),
    status: t.Enum(ChainStatus),
    cctp: Nullable(
      t.Object({
        domain: Int,
        tokenMessenger: t.String(),
        messageTransmitter: t.String(),
        usdc: t.String(),
        forwarder: t.Optional(t.String()),
      }),
    ),
    CCTPPayout: t.Boolean(),
    noPayoutReason: Nullable(t.Enum(SettlementReason)),
  },
  named("ChainWithConfig"),
);

const ConfiguredChain = t.Object(
  {
    id: Uuid,
    caip2Id: t.String(),
    name: t.String(),
    icon: t.String(),
    settlementToken: ref(Token),
    usdPeggedToken: Nullable(ref(Token)),
    CCTPPayout: t.Boolean(),
  },
  named("ConfiguredChain"),
);

const SupportedChain = t.Object(
  {
    caip2Id: t.String(),
    name: t.String(),
    icon: t.String(),
    chainId: Nullable(Int),
    testnet: t.Boolean(),
    beta: t.Boolean(),
    nativeCurrency: t.Object({
      name: t.String(),
      symbol: t.String(),
      decimals: Int,
    }),
    blockExplorer: t.Optional(
      t.Object({
        name: t.String(),
        url: t.String(),
      }),
    ),
    confirmations: Int,
    CCTPPayout: t.Boolean(),
    cctpDomain: Nullable(Int),
  },
  named("SupportedChain"),
);

const Customer = t.Object(
  {
    id: Uuid,
    appId: Uuid,
    externalId: t.String(),
    name: Nullable(t.String()),
    traits: Nullable(Json),
    createdAt: Timestamp,
    updatedAt: Timestamp,
  },
  named("Customer"),
);

const Fee = t.Object(
  {
    id: Uuid,
    appId: Nullable(Uuid),
    chainId: Uuid,
    label: t.String(),
    type: t.Enum(FeeType),
    value: BigIntString,
    minAmountToCharge: Nullable(BigIntString),
    maxAmountToCharge: Nullable(BigIntString),
    condition: Json,
    feeAddress: Nullable(ChainAddress),
    createdAt: Timestamp,
    updatedAt: Timestamp,
  },
  named("Fee"),
);

const FeeWithChain = t.Object(
  { ...Fee.properties, chain: ref(Chain) },
  named("FeeWithChain"),
);

const PaymentLink = t.Object(
  {
    id: Uuid,
    appId: Uuid,
    title: t.String(),
    currency: t.String(),
    amount: t.String(),
    usage: t.Enum(PaymentLinkUsage),
    lineItems: t.Unsafe<unknown>(
      Nullable(
        t.Array(
          t.Object({
            image: t.Optional(Nullable(t.String())),
            name: t.String(),
            price: t.String(),
            quantity: t.Number(),
          }),
        ),
      ),
    ),
    reference: Nullable(t.String()),
    meta: t.Unsafe<unknown>(Nullable(Json)),
    returnUrl: Nullable(t.String()),
    createdAt: Timestamp,
    updatedAt: Timestamp,
  },
  named("PaymentLink"),
);

const PriceFeed = t.Object(
  {
    id: Uuid,
    chainId: Uuid,
    baseCurrency: t.String(),
    quoteCurrency: t.String(),
    address: ChainAddress,
    decimals: Int,
    createdAt: Timestamp,
    updatedAt: Timestamp,
  },
  named("PriceFeed"),
);

const PriceFeedWithChain = t.Object(
  {
    ...PriceFeed.properties,
    chain: ref(Chain),
    rate: Nullable(t.String()),
  },
  named("PriceFeedWithChain"),
);

const Quote = t.Object(
  {
    id: Uuid,
    appId: Uuid,
    chainId: Uuid,
    paymentLinkId: Nullable(Uuid),
    customerId: Nullable(Uuid),
    sourceTokenId: Uuid,
    targetTokenId: Uuid,
    sourceUsdAmount: t.String(),
    sourceAmount: BigIntString,
    targetAmount: BigIntString,
    targetUsdAmount: t.String(),
    rate: t.String(),
    uniswapPoolFeeTier: Nullable(Int),
    swapPool: Nullable(t.String()),
    reference: Nullable(t.String()),
    meta: t.Unsafe<unknown>(Nullable(Json)),
    channel: t.Enum(QuoteChannel),
    expiresAt: Timestamp,
    createdAt: Timestamp,
    updatedAt: Timestamp,
  },
  named("Quote"),
);

const QuoteFee = t.Object(
  {
    id: Uuid,
    quoteId: Uuid,
    feeId: Nullable(Uuid),
    label: t.String(),
    amount: BigIntString,
    feeAddress: ChainAddress,
    blockchainHash: Nullable(t.String()),
    createdAt: Timestamp,
  },
  named("QuoteFee"),
);

const QuoteDetails = t.Object(
  {
    ...Quote.properties,
    customer: Nullable(ref(Customer)),
    paymentLink: Nullable(ref(PaymentLink)),
    chain: ref(Chain),
    sourceToken: ref(Token),
    targetToken: ref(Token),
    fees: t.Array(ref(QuoteFee)),
  },
  named("QuoteDetails"),
);

const EvmKiteTransferInput = t.Object(
  {
    id: t.String(),
    payInTokenAddress: ChainAddress,
    amountIn: Digits,
    settlementTokenAddress: ChainAddress,
    settlementRecipient: ChainAddress,
    minAmountOut: Digits,
    fees: t.Array(
      t.Object({
        id: t.String(),
        recipient: ChainAddress,
        amount: Digits,
      }),
    ),
    refundAddress: ChainAddress,
    expiresAt: Digits,
    routerAddress: ChainAddress,
    poolFeeTier: Int,
    implementation: ChainAddress,
    cctp: t.Optional(
      t.Object({
        tokenMessenger: ChainAddress,
        destinationDomain: Int,
        mintRecipient: t.String(),
        destinationCaller: t.String(),
        hookData: t.String(),
        maxFee: Digits,
        minFinalityThreshold: Int,
      }),
    ),
  },
  named("EvmKiteTransferInput"),
);

const StellarKiteTransferInput = t.Object(
  {
    id: t.String(),
    pay_in: ChainAddress,
    amount_in: Digits,
    settlement_token: ChainAddress,
    settlement_recipient: ChainAddress,
    min_amount_out: Digits,
    fees: t.Array(
      t.Object({
        recipient: ChainAddress,
        amount: Digits,
      }),
    ),
    refund_address: ChainAddress,
    expires_at: Digits,
    swap: Nullable(
      t.Object({
        router: ChainAddress,
        path: t.Array(ChainAddress),
      }),
    ),
    implementation: t.String(),
    cctp: t.Optional(
      Nullable(
        t.Object({
          token_messenger: ChainAddress,
          destination_domain: Int,
          mint_recipient: t.String(),
          destination_caller: t.String(),
          hook_data: t.String(),
          max_fee: Digits,
          min_finality_threshold: Int,
        }),
      ),
    ),
  },
  named("StellarKiteTransferInput"),
);

const GnoKiteTransferInput = t.Object(
  {
    id: t.String(),
    token: ChainAddress,
    amount: Digits,
    settle: ChainAddress,
    min_out: Digits,
    route: t.String(),
    recipient: ChainAddress,
    fees: t.Array(
      t.Object({
        recipient: ChainAddress,
        amount: Digits,
      }),
    ),
    refund: ChainAddress,
    expires_at: Digits,
  },
  named("GnoKiteTransferInput"),
);

const NearAsset = t.Union([
  t.Literal("Native"),
  t.Object({ Token: ChainAddress }),
]);

const NearKiteTransferInput = t.Object(
  {
    id: t.String(),
    pay_in: NearAsset,
    amount_in: Digits,
    settlement_token: NearAsset,
    settlement_recipient: ChainAddress,
    min_amount_out: Digits,
    fees: t.Array(
      t.Object({
        id: t.String(),
        recipient: ChainAddress,
        amount: Digits,
      }),
    ),
    refund_account: ChainAddress,
    expires_at: Digits,
    swap: Nullable(
      t.Object({
        router: ChainAddress,
        pool: t.Union([
          t.Object({ Dcl: t.String() }),
          t.Object({ RefV1: Digits }),
        ]),
        wrap: ChainAddress,
      }),
    ),
    implementation: t.String(),
  },
  {
    ...named("NearKiteTransferInput"),
    description:
      "Deprecated: a transfer on NEAR, which Kite no longer supports.",
  },
);

const Transfer = t.Object(
  {
    id: Uuid,
    appId: Uuid,
    quoteId: Uuid,
    settlementRecipient: ChainAddress,
    settlement: t.Enum(Settlement),
    settlementReason: Nullable(t.Enum(SettlementReason)),
    minAmountOut: BigIntString,
    refundAddress: ChainAddress,
    payinAddress: ChainAddress,
    kiteTransferInput: t.Union([
      EvmKiteTransferInput,
      StellarKiteTransferInput,
      GnoKiteTransferInput,
      NearKiteTransferInput,
    ]),
    status: t.Enum(TransferStatus),
    settlementBlockchainHash: Nullable(t.String()),
    refundBlockchainHash: Nullable(t.String()),
    x402Payer: Nullable(t.String()),
    x402AuthorizationNonce: Nullable(t.String()),
    x402AuthorizationHash: Nullable(t.String()),
    settlementCallId: Nullable(t.String()),
    x402SettlementCallId: Nullable(t.String()),
    x402BlockchainHash: Nullable(t.String()),
    x402PaymentId: Nullable(t.String()),
    x402LeaseExpiresAt: Nullable(Timestamp),
    x402SettledAt: Nullable(Timestamp),
    x402Offer: t.Boolean(),
    createdAt: Timestamp,
    updatedAt: Timestamp,
  },
  named("Transfer"),
);

const Payout = t.Object(
  {
    status: t.Enum(PayoutStatus),
    destinationChainId: Uuid,
    destinationCaip2Id: t.String(),
    recipient: ChainAddress,
    amount: Nullable(BigIntString),
    maxFee: BigIntString,
    burnHash: Nullable(t.String()),
    burnExplorerUrl: Nullable(t.String()),
    destinationHash: Nullable(t.String()),
    destinationExplorerUrl: Nullable(t.String()),
    attested: t.Boolean(),
    attempts: Int,
    error: Nullable(t.String()),
    createdAt: Timestamp,
    updatedAt: Timestamp,
  },
  named("Payout"),
);

const TransferTimelineEntry = t.Object(
  {
    id: Uuid,
    transferId: Uuid,
    eventId: Nullable(Uuid),
    description: t.String(),
    refs: t.Array(
      t.Object({
        kind: t.Union([
          t.Literal("tx"),
          t.Literal("address"),
          t.Literal("intents"),
        ]),
        value: t.String(),
        caip2Id: t.Optional(t.String()),
        label: t.Optional(t.String()),
      }),
    ),
    createdAt: Timestamp,
  },
  named("TransferTimelineEntry"),
);

const TransferDetails = t.Object(
  {
    ...Transfer.properties,
    timeline: t.Array(ref(TransferTimelineEntry)),
    quote: ref(QuoteDetails),
    payout: Nullable(ref(Payout)),
  },
  named("TransferDetails"),
);

const TransferListItem = t.Object(
  {
    ...TransferDetails.properties,
    app: t.Object({
      id: Uuid,
      icon: Nullable(t.String()),
      name: t.String(),
    }),
  },
  named("TransferListItem"),
);

const CreatedTransfer = t.Object(
  {
    ...Transfer.properties,
    paymentInstructions: t.Object({
      caip2Id: t.String(),
      address: ChainAddress,
      tokenAddress: ChainAddress,
      amount: Digits,
      expiresAt: Timestamp,
    }),
  },
  named("CreatedTransfer"),
);

const Webhook = t.Object(
  {
    id: Uuid,
    appId: Nullable(Uuid),
    url: t.String(),
    label: t.String(),
    categories: t.Array(t.Enum(WebhookCategory)),
    signingKeyHint: t.String(),
    maxRetries: Int,
    retryIntervalInSeconds: Int,
    timeoutInSeconds: Int,
    deletedAt: Nullable(Timestamp),
    createdAt: Timestamp,
    updatedAt: Timestamp,
  },
  named("Webhook"),
);

const CreatedWebhook = t.Object(
  {
    ...Webhook.properties,
    signingKey: t.String(),
  },
  named("CreatedWebhook"),
);

const WebhookDelivery = t.Object(
  {
    id: Uuid,
    webhookId: Uuid,
    eventId: Uuid,
    attempt: Int,
    error: Nullable(t.String()),
    httpResponseCode: Nullable(Int),
    httpResponseHeaders: t.Unsafe<unknown>(
      Nullable(t.Record(t.String(), t.String())),
    ),
    httpResponseBody: Nullable(t.String()),
    startedAt: Timestamp,
    completedAt: Nullable(Timestamp),
    nextRetryAt: Nullable(Timestamp),
    createdAt: Timestamp,
    updatedAt: Timestamp,
  },
  named("WebhookDelivery"),
);

const Event = t.Object(
  {
    id: Uuid,
    sourceId: Nullable(t.String()),
    appId: Nullable(Uuid),
    category: t.Enum(WebhookCategory),
    previousCategoryStatus: Nullable(t.String()),
    currentCategoryStatus: t.String(),
    data: t.Unknown(),
    createdAt: Timestamp,
  },
  named("Event"),
);

const KvEntry = t.Object(
  {
    key: t.String(),
    type: t.Enum(KeyType),
    value: Nullable(t.String()),
    createdAt: Timestamp,
    updatedAt: Timestamp,
  },
  named("KvEntry"),
);

const ProviderStatus = t.Object(
  {
    provider: t.Enum(Provider),
    action: t.Enum(ProviderAction),
    configured: t.Boolean(),
    keys: t.Array(
      t.Object({
        key: t.Enum(KeyVars),
        type: t.Enum(KeyType),
        required: t.Boolean(),
        set: t.Boolean(),
      }),
    ),
  },
  named("ProviderStatus"),
);

const SystemInfo = t.Object(
  {
    version: t.String(),
    demo: t.Boolean(),
    operators: t.Array(
      t.Object({
        chainType: t.Enum(ChainType),
        address: t.String(),
      }),
    ),
    chains: t.Array(
      t.Object({
        id: Uuid,
        caip2Id: t.String(),
        name: t.String(),
        isActive: t.Boolean(),
        isConfigured: t.Boolean(),
        operatorAddress: ChainAddress,
        explorerUrl: t.Union([t.String(), t.Null()]),
      }),
    ),
  },
  named("SystemInfo"),
);

const OperatorGas = t.Object(
  {
    chainId: Uuid,
    caip2Id: t.String(),
    address: ChainAddress,
    balance: Nullable(t.String()),
    symbol: t.String(),
    decimals: Int,
    sponsored: t.Boolean(),
    low: t.Boolean(),
  },
  named("OperatorGas"),
);

const Stats = t.Object(
  {
    from: t.String({
      format: "date-time",
    }),
    to: t.String({
      format: "date-time",
    }),
    timeZone: t.String(),
    customers: t.Object({
      total: Int,
      change: Nullable(t.Number()),
    }),
    amountProcessed: t.Object({
      amount: t.String(),
      count: Int,
      change: Nullable(t.Number()),
    }),
    series: t.Array(
      t.Object({
        bucket: t.String(),
        amount: t.String(),
        count: Int,
      }),
    ),
    topTokens: t.Array(
      t.Object({
        id: Uuid,
        symbol: t.String(),
        name: t.String(),
        icon: Nullable(t.String()),
        decimals: Int,
        address: ChainAddress,
        chainId: Uuid,
        chainName: Nullable(t.String()),
        chainIcon: Nullable(t.String()),
        volume: Int,
        value: t.String(),
      }),
    ),
  },
  named("Stats"),
);

const x402Supported = t.Object(
  {
    kinds: t.Array(
      t.Object({
        x402Version: Int,
        scheme: t.String(),
        network: t.String(),
        extra: t.Optional(Json),
      }),
    ),
    extensions: t.Array(t.Unknown()),
    signers: t.Record(t.String(), t.Array(ChainAddress)),
  },
  named("x402Supported"),
);

const x402PaymentRequirements = t.Object(
  {
    scheme: t.Literal("exact"),
    network: t.String(),
    asset: ChainAddress,
    amount: Digits,
    payTo: ChainAddress,
    maxTimeoutSeconds: Int,
    extra: t.Object({
      name: t.Optional(t.String()),
      version: t.Optional(t.String()),
      areFeesSponsored: t.Optional(t.Boolean()),
    }),
  },
  named("x402PaymentRequirements"),
);

const x402Offers = t.Object(
  {
    accepts: t.Array(x402PaymentRequirements),
    networks: t.Record(
      t.String(),
      t.Object({
        name: t.String(),
        icon: t.String(),
        symbol: t.String(),
        decimals: Int,
        rpcUrls: t.Array(t.String()),
      }),
    ),
  },
  named("x402Offers"),
);

const x402VerifyResult = t.Object(
  {
    isValid: t.Boolean(),
    invalidReason: t.Optional(t.String()),
    invalidMessage: t.Optional(t.String()),
    payer: t.Optional(t.String()),
    extensions: t.Optional(Json),
    extensionResponses: t.Optional(Json),
    extra: t.Optional(Json),
  },
  { ...named("x402VerifyResult"), additionalProperties: true },
);

const x402SettleResult = t.Object(
  {
    success: t.Boolean(),
    errorReason: t.Optional(t.String()),
    errorMessage: t.Optional(t.String()),
    payer: t.Optional(t.String()),
    transaction: t.String(),
    network: t.String(),
    amount: t.Optional(t.String()),
    extensions: t.Optional(Json),
    extensionResponses: t.Optional(Json),
    extra: t.Optional(Json),
  },
  { ...named("x402SettleResult"), additionalProperties: true },
);

const x402DiscoveryQuality = t.Object({
  l24HoursTotalCalls: Int,
  l24HoursUniquePayers: Int,
  l7DaysTotalCalls: Int,
  l7DaysUniquePayers: Int,
  l30DaysTotalCalls: Int,
  l30DaysUniquePayers: Int,
  l30DaysReturningPayers: Int,
  l30DaysVolumeUsd: t.String(),
  listedAt: Timestamp,
  lastCalledAt: Timestamp,
});

const x402DiscoveryResource = t.Object({
  resource: t.String(),
  type: t.Literal("http"),
  x402Version: t.Literal(2),
  description: t.Optional(t.String()),
  mimeType: t.Optional(t.String()),
  serviceName: t.Optional(t.String()),
  tags: t.Optional(t.Array(t.String())),
  iconUrl: t.Optional(t.String()),
  accepts: t.Array(t.Unknown()),
  extensions: Json,
  lastUpdated: Timestamp,
  quality: x402DiscoveryQuality,
});

const x402DiscoveryResources = t.Object({
  x402Version: t.Literal(2),
  items: t.Array(x402DiscoveryResource),
  pagination: t.Object({
    limit: Int,
    offset: Int,
    total: Int,
  }),
});

const Checkout = t.Object(
  {
    paymentLink: t.Object({
      id: Uuid,
      title: t.String(),
      currency: t.String(),
      amount: t.String(),
      usage: t.Enum(PaymentLinkUsage),
      lineItems: PaymentLink.properties.lineItems,
      returnUrl: Nullable(t.String()),
    }),
    app: t.Object({
      name: t.String(),
      icon: Nullable(t.String()),
      websiteUrl: Nullable(t.String()),
      termsOfServiceUrl: Nullable(t.String()),
      privacyPolicyUrl: Nullable(t.String()),
    }),
    chains: t.Array(
      t.Object({
        id: Uuid,
        caip2Id: t.String(),
        name: t.String(),
        chainType: t.Union([
          t.Literal("Evm"),
          t.Literal("Stellar"),
          t.Literal("Gno"),
        ]),
        chainId: Nullable(Int),
        testnet: t.Boolean(),
        beta: t.Boolean(),
        icon: t.String(),
        nativeCurrency: SupportedChain.properties.nativeCurrency,
        blockExplorer: SupportedChain.properties.blockExplorer,
        rpcUrls: t.Array(t.String()),
        settlementToken: t.Object({
          address: ChainAddress,
          symbol: t.String(),
          name: t.String(),
          decimals: Int,
          icon: Nullable(t.String()),
          x402: t.Boolean(),
        }),
        tokens: t.Array(
          t.Object({
            address: ChainAddress,
            symbol: t.String(),
            name: t.String(),
            decimals: Int,
            icon: Nullable(t.String()),
            x402: t.Boolean(),
          }),
        ),
      }),
    ),
    nearIntents: t.Boolean(),
  },
  named("Checkout"),
);

const IntentsToken = t.Object(
  {
    assetId: t.String(),
    symbol: t.String(),
    decimals: Int,
    price: Nullable(t.Number()),
    icon: Nullable(t.String()),
    chain: t.Object({
      id: t.String(),
      name: t.String(),
      icon: Nullable(t.String()),
    }),
  },
  named("IntentsToken"),
);

const IntentsDeposit = t.Object(
  {
    transferId: Uuid,
    depositAddress: t.String(),
    amountIn: Digits,
    amountInFormatted: t.String(),
    deadline: Timestamp,
  },
  named("IntentsDeposit"),
);

const CheckoutTransfer = t.Object(
  {
    id: Uuid,
    status: t.Enum(TransferStatus),
    chainId: Uuid,
    payinAddress: ChainAddress,
    x402BlockchainHash: Nullable(t.String()),
    settlementBlockchainHash: Nullable(t.String()),
    refundBlockchainHash: Nullable(t.String()),
    expiresAt: Timestamp,
    updatedAt: Timestamp,
    intents: Nullable(
      t.Object({
        depositAddress: t.String(),
        amountInFormatted: t.String(),
        deadline: Timestamp,
        status: t.String(),
      }),
    ),
  },
  named("CheckoutTransfer"),
);

export const models = new Elysia({ name: "Models" }).model({
  App,
  AppPage: Page("AppPage", App),
  AppChain,
  AppChainList: t.Object(
    { data: t.Array(ref(AppChain)) },
    named("AppChainList"),
  ),
  ApiKey,
  ApiKeyPage: Page("ApiKeyPage", ApiKey),
  Chain,
  ChainConfig,
  ChainWithConfig,
  ChainWithConfigList: List("ChainWithConfigList", ChainWithConfig),
  ConfiguredChain,
  ConfiguredChainList: t.Object(
    { data: t.Array(ref(ConfiguredChain)) },
    named("ConfiguredChainList"),
  ),
  SupportedChain,
  SupportedChainList: List("SupportedChainList", SupportedChain),
  Token,
  TokenWithChain,
  TokenPage: Page("TokenPage", TokenWithChain),
  Customer,
  CustomerPage: Page("CustomerPage", Customer),
  Fee,
  FeeWithChain,
  FeePage: Page("FeePage", FeeWithChain),
  PaymentLink,
  PaymentLinkPage: Page("PaymentLinkPage", PaymentLink),
  PriceFeed,
  PriceFeedWithChain,
  PriceFeedWithChainList: List("PriceFeedWithChainList", PriceFeedWithChain),
  Quote,
  QuoteFee,
  QuoteDetails,
  QuotePage: Page("QuotePage", QuoteDetails),
  Transfer,
  TransferTimelineEntry,
  Payout,
  TransferDetails,
  TransferListItem,
  TransferPage: Page("TransferPage", TransferListItem),
  CreatedTransfer,
  Webhook,
  WebhookPage: Page("WebhookPage", Webhook),
  CreatedWebhook,
  WebhookDelivery,
  WebhookDeliveryPage: Page("WebhookDeliveryPage", WebhookDelivery),
  Event,
  EventPage: Page("EventPage", Event),
  KvEntry,
  KvEntryList: List("KvEntryList", KvEntry),
  ProviderStatus,
  ProviderStatusList: List("ProviderStatusList", ProviderStatus),
  SystemInfo,
  OperatorGas,
  OperatorGasList: List("OperatorGasList", OperatorGas),
  Stats,
  x402Supported,
  x402PaymentRequirements,
  x402Offers,
  x402VerifyResult,
  x402SettleResult,
  x402DiscoveryResources,
  Checkout,
  CheckoutTransfer,
  IntentsToken,
  IntentsTokenList: List("IntentsTokenList", IntentsToken),
  IntentsDeposit,
});
