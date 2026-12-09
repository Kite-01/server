export const Blockchains: Record<
  string,
  {
    name: string;
    icon?: string;
    trustWallet?: string;
    coingecko?: string;
  }
> = {
  abs: {
    name: "Abstract",
    icon: "https://icons.llamao.fi/icons/chains/rsz_abstract.jpg",
  },
  adi: {
    name: "ADI",
    coingecko: "adi-token",
  },
  aleo: {
    name: "Aleo",
    coingecko: "aleo",
  },
  aptos: {
    name: "Aptos",
    trustWallet: "aptos",
  },
  arb: {
    name: "Arbitrum",
    trustWallet: "arbitrum",
  },
  avax: {
    name: "Avalanche",
    trustWallet: "avalanchec",
  },
  base: {
    name: "Base",
    trustWallet: "base",
  },
  bch: {
    name: "Bitcoin Cash",
    trustWallet: "bitcoincash",
  },
  bera: {
    name: "Berachain",
    coingecko: "berachain-bera",
  },
  bsc: {
    name: "BNB Chain",
    trustWallet: "smartchain",
  },
  btc: {
    name: "Bitcoin",
    trustWallet: "bitcoin",
  },
  cardano: {
    name: "Cardano",
    trustWallet: "cardano",
  },
  dash: {
    name: "Dash",
    trustWallet: "dash",
  },
  doge: {
    name: "Dogecoin",
    trustWallet: "doge",
  },
  eth: {
    name: "Ethereum",
    trustWallet: "ethereum",
  },
  fogo: {
    name: "Fogo",
    coingecko: "fogo",
  },
  gnosis: {
    name: "Gnosis",
    trustWallet: "xdai",
  },
  hood: {
    name: "Robinhood Chain",
  },
  hypercore: {
    name: "Hyperliquid",
    coingecko: "hyperliquid",
  },
  ltc: {
    name: "Litecoin",
    trustWallet: "litecoin",
  },
  miden: {
    name: "Miden",
  },
  monad: {
    name: "Monad",
    trustWallet: "monad",
  },
  movement: {
    name: "Movement",
    coingecko: "movement",
  },
  near: {
    name: "NEAR",
    trustWallet: "near",
  },
  op: {
    name: "Optimism",
    trustWallet: "optimism",
  },
  plasma: {
    name: "Plasma",
    trustWallet: "plasma",
  },
  pol: {
    name: "Polygon",
    trustWallet: "polygon",
  },
  scroll: {
    name: "Scroll",
    trustWallet: "scroll",
  },
  sol: {
    name: "Solana",
    trustWallet: "solana",
  },
  starknet: {
    name: "Starknet",
    coingecko: "starknet",
  },
  stellar: {
    name: "Stellar",
    trustWallet: "stellar",
  },
  sui: {
    name: "Sui",
    trustWallet: "sui",
  },
  ton: {
    name: "TON",
    trustWallet: "ton",
  },
  tron: {
    name: "TRON",
    trustWallet: "tron",
  },
  xlayer: {
    name: "X Layer",
    coingecko: "okb",
  },
  xrp: {
    name: "XRP Ledger",
    trustWallet: "ripple",
  },
  zec: {
    name: "Zcash",
    trustWallet: "zcash",
  },
};
