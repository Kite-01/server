import { getAddress } from "viem";
import { and, eq } from "drizzle-orm";
import { db } from "../db";
import {
  apiKey,
  app,
  appChain,
  appX402Chain,
  chain,
  chainConfig,
  customer,
  fee,
  paymentLink,
  token,
} from "../db/schema";
import { FeeType, Provider } from "../shared/constants";
import { operatorAddress } from "./mocks";
import { signing } from "../shared/signing";

let sequence = 0;

export const nextId = () => {
  return `${Date.now().toString(36)}${(sequence++).toString(36)}`;
};

export const address = (n: number) => {
  return getAddress(`0x${n.toString(16).padStart(40, "0")}`);
};

export const FACTORY = address(0xfac);
export const IMPLEMENTATION = address(0x1e7e);
export const USDC = address(0xa11ce);
export const WETH = address(0xb0b);
export const ZERO = address(0);

export const createApp = async (
  values: Partial<typeof app.$inferInsert> = {},
) => {
  const [row] = await db
    .insert(app)
    .values({ name: `App ${nextId()}`, ...values })
    .returning();

  return row;
};

export const createChain = async (caip2Id: Caip2Id = "eip155:8453") => {
  const [row] = await db.insert(chain).values({ caip2Id }).returning();
  return row;
};

export const createToken = async (
  chainId: string,
  values: Partial<typeof token.$inferInsert> = {},
) => {
  const [row] = await db
    .insert(token)
    .values({
      chainId,
      address: address(Math.floor(Math.random() * 1e12)),
      symbol: "TKN",
      decimals: 18,
      name: "Token",
      listed: true,
      ...values,
    })
    .returning();

  return row;
};

export const createConfiguredChain = async (
  caip2Id: Caip2Id = "eip155:8453",
) => {
  const row = await createChain(caip2Id);
  const usdc = await createToken(row.id, {
    address: USDC,
    symbol: "USDC",
    name: "USD Coin",
    decimals: 6,
    version: "2",
    supportsEIP3009: true,
  });

  const [config] = await db
    .insert(chainConfig)
    .values({
      chainId: row.id,
      slippageBps: 100,
      kiteFactoryAddress: FACTORY,
      usdPeggedTokenId: usdc.id,
      settlementTokenId: usdc.id,
      onchainNotifierProviders: [Provider.QuickNode],
      gasSponsorProviders: [Provider.Alchemy],
    })
    .returning();

  return { chain: row, usdc, config };
};

// the app takes payments on the chain, paid to `address` there
export const acceptChain = async (
  appId: string,
  chainId: string,
  address = operatorAddress,
) => {
  const [row] = await db
    .insert(appChain)
    .values({ appId, chainId, address })
    .returning();

  return row;
};

// turns x402 on at all four levels: the chain, the app, the allowed list and the app's own switch
export const enableChainX402 = async (chainId: string, enabled = true) => {
  await db
    .update(chainConfig)
    .set({ x402Enabled: enabled })
    .where(eq(chainConfig.chainId, chainId));
};

export const enableX402 = async (appId: string, chainId: string) => {
  await enableChainX402(chainId);
  await db.update(app).set({ x402Enabled: true }).where(eq(app.id, appId));
  await db
    .insert(appX402Chain)
    .values({ appId, chainId })
    .onConflictDoNothing();
  await db
    .update(appChain)
    .set({ x402Enabled: true })
    .where(and(eq(appChain.appId, appId), eq(appChain.chainId, chainId)));
};

export const createCustomer = async (
  appId: string,
  values: Partial<typeof customer.$inferInsert> = {},
) => {
  const [row] = await db
    .insert(customer)
    .values({ appId, externalId: `ext-${nextId()}`, ...values })
    .returning();

  return row;
};

export const createFee = async (
  chainId: string,
  values: Partial<typeof fee.$inferInsert> = {},
) => {
  const [row] = await db
    .insert(fee)
    .values({
      chainId,
      label: "Fee",
      type: FeeType.Fixed,
      value: 0n,
      condition: {},
      ...values,
    })
    .returning();

  return row;
};

export const createPaymentLink = async (
  appId: string,
  values: Partial<typeof paymentLink.$inferInsert> = {},
) => {
  const [row] = await db
    .insert(paymentLink)
    .values({
      appId,
      title: "Link",
      currency: "USD",
      amount: "10",
      ...values,
    })
    .returning();

  return row;
};

export const createApiKey = async (
  appId: string,
  values: Partial<typeof apiKey.$inferInsert> = {},
) => {
  const pair = signing.generateKeyPair();
  const [row] = await db
    .insert(apiKey)
    .values({
      appId,
      label: "test key",
      publicKey: pair.publicKey,
      scopes: [],
      ...values,
    })
    .returning();

  return {
    row,
    publicKey: pair.publicKey,
    credentials: {
      keyId: row.id,
      privateKey: pair.privateKey,
    },
  };
};
