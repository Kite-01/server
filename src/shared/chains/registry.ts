import {
  mainnet,
  sepolia,
  optimism,
  optimismSepolia,
  bsc,
  bscTestnet,
  polygon,
  polygonAmoy,
  robinhood,
  robinhoodTestnet,
  base,
  baseSepolia,
  arbitrum,
  arbitrumSepolia,
  monad,
  monadTestnet,
  hardhat,
  aurora,
  auroraTestnet,
  zora,
  zoraSepolia,
  unichain,
  unichainSepolia,
  arc,
  arcTestnet,
  avalanche,
  avalancheFuji,
  hashkeyTestnet,
  xLayer,
  xLayerTestnet,
} from "viem/chains";
import { Address, zeroAddress } from "viem";
import { ChainType } from "../constants";

type ChainBase = {
  caip2Id: Caip2Id;
  name: string;
  icon: string;
  testnet?: true;
  beta?: true;
  publicRpcUrls: readonly string[];
  confirmations: number;
  blockExplorer?: {
    name: string;
    url: string;
  };
  nativeCurrency: {
    name: string;
    symbol: string;
    decimals: number;
  };
  descriptors?: Record<string, unknown>;
};

export type CCTPContracts = {
  tokenMessenger: string;
  messageTransmitter: string;
  usdc: string;
};

export type EvmChain = ChainBase & {
  type: ChainType.Evm;
  chainId: number;
  contracts: {
    multicall3?: {
      address: Address;
      blockCreated?: number;
    };
    WETH9: string;
    /**
     * @see https://developers.uniswap.org/deployments
     */
    Uniswap?: {
      SwapRouter02?: string;
      UniswapV2Router02?: string;
    };
    /**
     * @see https://developers.circle.com/cctp/references/contract-addresses
     */
    CCTP?: CCTPContracts;
  };
};

export type NearChain = ChainBase & {
  type: ChainType.Near;
  networkId: "mainnet" | "testnet";
  contracts: {
    wrapNear: string;
    /**
     * @see https://guide.rhea.finance/developers/contracts
     */
    Rhea?: {
      dcl?: string;
      refV1?: string;
    };
  };
};

export type StellarChain = ChainBase & {
  type: ChainType.Stellar;
  networkPassphrase: string;
  contracts: {
    nativeToken: string;
    usdc: string;
    Soroswap?: {
      router: string;
    };
    /**
     * @see https://developers.circle.com/cctp/references/stellar-contracts
     */
    CCTP?: CCTPContracts & {
      forwarder: string;
    };
  };
};

export type GnoChain = ChainBase & {
  type: ChainType.Gno;
  networkId: string;
  contracts: {
    wugnot: string;
    GnoSwap?: {
      router: string;
      pool: string;
    };
  };
};

export type Chain = EvmChain | NearChain | StellarChain | GnoChain;

export const icon = (folder: string) => {
  return `https://cdn.jsdelivr.net/gh/trustwallet/assets@master/blockchains/${folder}/info/logo.png`;
};

export const Chains: Record<Caip2Id, Chain> = {
  /**
   *
   * MAINNETS
   */
  "eip155:1": {
    caip2Id: "eip155:1",
    type: ChainType.Evm,
    chainId: mainnet.id,
    name: mainnet.name,
    icon: icon("ethereum"),
    publicRpcUrls: mainnet.rpcUrls.default.http,
    confirmations: 12,
    blockExplorer: {
      name: mainnet.blockExplorers.default.name,
      url: mainnet.blockExplorers.default.url,
    },
    nativeCurrency: mainnet.nativeCurrency,
    descriptors: {
      NearIntents: "eth",
      TrustWallet: "ethereum",
      Alchemy: "ETH_MAINNET",
      QuickNode: "ethereum-mainnet",
      CCTP: {
        domain: 0,
      },
    },
    contracts: {
      multicall3: mainnet.contracts.multicall3,
      WETH9: "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2",
      Uniswap: {
        SwapRouter02: "0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45",
        UniswapV2Router02: "0x7a250d5630B4cF539739dF2C5dAcb4c659F2488D",
      },
      CCTP: {
        tokenMessenger: "0x28b5a0e9C621a5BadaA536219b3a228C8168cf5d",
        messageTransmitter: "0x81D40F21F12A8F0E3252Bccb954D722d4c464B64",
        usdc: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48",
      },
    },
  },
  "eip155:10": {
    caip2Id: "eip155:10",
    type: ChainType.Evm,
    chainId: optimism.id,
    name: optimism.name,
    icon: icon("optimism"),
    publicRpcUrls: optimism.rpcUrls.default.http,
    confirmations: 6,
    blockExplorer: {
      name: optimism.blockExplorers.default.name,
      url: optimism.blockExplorers.default.url,
    },
    nativeCurrency: optimism.nativeCurrency,
    descriptors: {
      NearIntents: "op",
      TrustWallet: "optimism",
      Alchemy: "OPT_MAINNET",
      QuickNode: "optimism-mainnet",
      CCTP: {
        domain: 2,
      },
    },
    contracts: {
      multicall3: optimism.contracts.multicall3,
      WETH9: "0x4200000000000000000000000000000000000006",
      Uniswap: {
        SwapRouter02: "0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45",
        UniswapV2Router02: "0x4A7b5Da61326A6379179b40d00F57E5bbDC962c2",
      },
      CCTP: {
        tokenMessenger: "0x28b5a0e9C621a5BadaA536219b3a228C8168cf5d",
        messageTransmitter: "0x81D40F21F12A8F0E3252Bccb954D722d4c464B64",
        usdc: "0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85",
      },
    },
  },
  "eip155:56": {
    caip2Id: "eip155:56",
    type: ChainType.Evm,
    chainId: bsc.id,
    name: bsc.name,
    icon: icon("binance"),
    // viem's default, thirdweb, rate limits requests without an API key
    publicRpcUrls: [
      "https://bsc-dataseed.bnbchain.org",
      "https://bsc-rpc.publicnode.com",
      ...bsc.rpcUrls.default.http,
    ],
    confirmations: 6,
    blockExplorer: {
      name: bsc.blockExplorers.default.name,
      url: bsc.blockExplorers.default.url,
    },
    nativeCurrency: bsc.nativeCurrency,
    descriptors: {
      NearIntents: "bsc",
      TrustWallet: "binance",
      Alchemy: "BNB_MAINNET",
      QuickNode: "bnbchain-mainnet",
    },
    contracts: {
      multicall3: bsc.contracts.multicall3,
      WETH9: "0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c",
      Uniswap: {
        SwapRouter02: "0xB971eF87ede563556b2ED4b1C0b0019111Dd85d2",
        UniswapV2Router02: "0x4752ba5DBc23f44D87826276BF6Fd6b1C372aD24",
      },
    },
  },
  "eip155:137": {
    caip2Id: "eip155:137",
    type: ChainType.Evm,
    chainId: polygon.id,
    name: polygon.name,
    icon: icon("polygon"),
    publicRpcUrls: polygon.rpcUrls.default.http,
    confirmations: 10,
    blockExplorer: {
      name: polygon.blockExplorers.default.name,
      url: polygon.blockExplorers.default.url,
    },
    nativeCurrency: polygon.nativeCurrency,
    descriptors: {
      NearIntents: "pol",
      TrustWallet: "polygon",
      Alchemy: "MATIC_MAINNET",
      QuickNode: "polygon-mainnet",
      CCTP: {
        domain: 7,
      },
    },
    contracts: {
      multicall3: polygon.contracts.multicall3,
      WETH9: "0x0d500B1d8E8eF31E21C99d1Db9A6444d3ADf1270",
      Uniswap: {
        SwapRouter02: "0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45",
        UniswapV2Router02: "0xedf6066a2b290C185783862C7F4776A2C8077AD1",
      },
      CCTP: {
        tokenMessenger: "0x28b5a0e9C621a5BadaA536219b3a228C8168cf5d",
        messageTransmitter: "0x81D40F21F12A8F0E3252Bccb954D722d4c464B64",
        usdc: "0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359",
      },
    },
  },
  "eip155:4663": {
    caip2Id: "eip155:4663",
    type: ChainType.Evm,
    chainId: robinhood.id,
    name: robinhood.name,
    icon: icon("robinhoodchain"),
    publicRpcUrls: robinhood.rpcUrls.default.http,
    confirmations: 120,
    blockExplorer: {
      name: robinhood.blockExplorers.default.name,
      url: robinhood.blockExplorers.default.url,
    },
    nativeCurrency: robinhood.nativeCurrency,
    descriptors: {
      NearIntents: "hood",
      TrustWallet: "robinhoodchain",
      Alchemy: "ROBINHOOD_MAINNET",
      QuickNode: "robinhood-mainnet",
    },
    contracts: {
      multicall3: robinhood.contracts.multicall3,
      WETH9: "0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73",
      Uniswap: {
        SwapRouter02: "0xCaf681a66D020601342297493863E78C959E5cb2",
        UniswapV2Router02: "0x89e5DB8B5aA49aA85AC63f691524311AEB649eba",
      },
    },
  },
  "eip155:8453": {
    caip2Id: "eip155:8453",
    type: ChainType.Evm,
    chainId: base.id,
    name: base.name,
    icon: icon("base"),
    publicRpcUrls: base.rpcUrls.default.http,
    confirmations: 6,
    blockExplorer: {
      name: base.blockExplorers.default.name,
      url: base.blockExplorers.default.url,
    },
    nativeCurrency: base.nativeCurrency,
    descriptors: {
      NearIntents: "base",
      TrustWallet: "base",
      Alchemy: "BASE_MAINNET",
      QuickNode: "base-mainnet",
      CCTP: {
        domain: 6,
      },
    },
    contracts: {
      multicall3: base.contracts.multicall3,
      WETH9: "0x4200000000000000000000000000000000000006",
      Uniswap: {
        SwapRouter02: "0x2626664c2603336E57B271c5C0b26F421741e481",
        UniswapV2Router02: "0x4752ba5DBc23f44D87826276BF6Fd6b1C372aD24",
      },
      CCTP: {
        tokenMessenger: "0x28b5a0e9C621a5BadaA536219b3a228C8168cf5d",
        messageTransmitter: "0x81D40F21F12A8F0E3252Bccb954D722d4c464B64",
        usdc: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
      },
    },
  },
  "eip155:42161": {
    caip2Id: "eip155:42161",
    type: ChainType.Evm,
    chainId: arbitrum.id,
    name: arbitrum.name,
    icon: icon("arbitrum"),
    publicRpcUrls: arbitrum.rpcUrls.default.http,
    confirmations: 45,
    blockExplorer: {
      name: arbitrum.blockExplorers.default.name,
      url: arbitrum.blockExplorers.default.url,
    },
    nativeCurrency: arbitrum.nativeCurrency,
    descriptors: {
      NearIntents: "arb",
      TrustWallet: "arbitrum",
      Alchemy: "ARB_MAINNET",
      QuickNode: "arbitrum-mainnet",
      CCTP: {
        domain: 3,
      },
    },
    contracts: {
      multicall3: arbitrum.contracts.multicall3,
      WETH9: "0x82aF49447D8a07e3bd95BD0d56f35241523fBab1",
      Uniswap: {
        SwapRouter02: "0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45",
        UniswapV2Router02: "0x4752ba5DBc23f44D87826276BF6Fd6b1C372aD24",
      },
      CCTP: {
        tokenMessenger: "0x28b5a0e9C621a5BadaA536219b3a228C8168cf5d",
        messageTransmitter: "0x81D40F21F12A8F0E3252Bccb954D722d4c464B64",
        usdc: "0xaf88d065e77c8cC2239327C5EDb3A432268e5831",
      },
    },
  },
  "eip155:143": {
    caip2Id: "eip155:143",
    type: ChainType.Evm,
    chainId: monad.id,
    name: monad.name,
    icon: icon("monad"),
    publicRpcUrls: monad.rpcUrls.default.http,
    confirmations: 6,
    blockExplorer: {
      name: monad.blockExplorers.default.name,
      url: monad.blockExplorers.default.url,
    },
    nativeCurrency: monad.nativeCurrency,
    descriptors: {
      NearIntents: "monad",
      TrustWallet: "monad",
      Alchemy: "MONAD_MAINNET",
      QuickNode: "monad-mainnet",
      CCTP: {
        domain: 15,
      },
    },
    contracts: {
      multicall3: monad.contracts.multicall3,
      WETH9: "0x3bd359C1119dA7Da1D913D1C4D2B7c461115433A",
      Uniswap: {
        SwapRouter02: "0xfE31F71C1b106EAc32F1A19239c9a9A72ddfb900",
        UniswapV2Router02: "0x4B2ab38DBF28D31D467aA8993f6c2585981D6804",
      },
      CCTP: {
        tokenMessenger: "0x28b5a0e9C621a5BadaA536219b3a228C8168cf5d",
        messageTransmitter: "0x81D40F21F12A8F0E3252Bccb954D722d4c464B64",
        usdc: "0x754704Bc059F8C67012fEd69BC8A327a5aafb603",
      },
    },
  },
  "eip155:7777777": {
    caip2Id: "eip155:7777777",
    type: ChainType.Evm,
    chainId: zora.id,
    name: zora.name,
    icon: "https://icons.llamao.fi/icons/chains/rsz_zora.jpg",
    publicRpcUrls: zora.rpcUrls.default.http,
    confirmations: 6,
    blockExplorer: {
      name: zora.blockExplorers.default.name,
      url: zora.blockExplorers.default.url,
    },
    nativeCurrency: zora.nativeCurrency,
    descriptors: {
      Alchemy: "ZORA_MAINNET",
      QuickNode: "zora-mainnet",
    },
    contracts: {
      multicall3: zora.contracts.multicall3,
      WETH9: "0x4200000000000000000000000000000000000006",
      Uniswap: {
        SwapRouter02: "0x7De04c96BE5159c3b5CeffC82aa176dc81281557",
        UniswapV2Router02: "0xa00F34A632630EFd15223B1968358bA4845bEEC7",
      },
    },
  },
  "eip155:130": {
    caip2Id: "eip155:130",
    type: ChainType.Evm,
    chainId: unichain.id,
    name: unichain.name,
    icon: "https://icons.llamao.fi/icons/chains/rsz_unichain.jpg",
    publicRpcUrls: unichain.rpcUrls.default.http,
    confirmations: 6,
    blockExplorer: {
      name: unichain.blockExplorers.default.name,
      url: unichain.blockExplorers.default.url,
    },
    nativeCurrency: unichain.nativeCurrency,
    descriptors: {
      Alchemy: "UNICHAIN_MAINNET",
      QuickNode: "unichain-mainnet",
      CCTP: {
        domain: 10,
      },
    },
    contracts: {
      multicall3: unichain.contracts.multicall3,
      WETH9: "0x4200000000000000000000000000000000000006",
      Uniswap: {
        SwapRouter02: "0x73855d06DE49d0fe4A9c42636Ba96c62da12FF9C",
        UniswapV2Router02: "0x284F11109359a7e1306C3e447ef14D38400063FF",
      },
      CCTP: {
        tokenMessenger: "0x28b5a0e9C621a5BadaA536219b3a228C8168cf5d",
        messageTransmitter: "0x81D40F21F12A8F0E3252Bccb954D722d4c464B64",
        usdc: "0x078D782b760474a361dDA0AF3839290b0EF57AD6",
      },
    },
  },
  "eip155:5042": {
    caip2Id: "eip155:5042",
    type: ChainType.Evm,
    chainId: arc.id,
    name: arc.name,
    icon: icon("arc"),
    publicRpcUrls: arc.rpcUrls.default.http,
    confirmations: 1,
    blockExplorer: {
      name: arc.blockExplorers.default.name,
      url: arc.blockExplorers.default.url,
    },
    nativeCurrency: arc.nativeCurrency,
    descriptors: {
      TrustWallet: "arc",
      Alchemy: "ARC_MAINNET",
      QuickNode: "arc-mainnet",
      CCTP: {
        domain: 26,
      },
    },
    contracts: {
      multicall3: arc.contracts.multicall3,
      WETH9: "0x3600000000000000000000000000000000000000",
      Uniswap: {
        SwapRouter02: "0x53BF6B0684Ec7eF91e1387Da3D1a1769bC5A6F77",
        UniswapV2Router02: "0x1f7d7550B1b028f7571E69A784071F0205FD2EfA",
      },
      CCTP: {
        tokenMessenger: "0x28b5a0e9C621a5BadaA536219b3a228C8168cf5d",
        messageTransmitter: "0x81D40F21F12A8F0E3252Bccb954D722d4c464B64",
        usdc: "0x3600000000000000000000000000000000000000",
      },
    },
  },
  "eip155:1313161554": {
    caip2Id: "eip155:1313161554",
    type: ChainType.Evm,
    chainId: aurora.id,
    name: aurora.name,
    icon: icon("aurora"),
    publicRpcUrls: aurora.rpcUrls.default.http,
    confirmations: 6,
    blockExplorer: {
      name: aurora.blockExplorers.default.name,
      url: aurora.blockExplorers.default.url,
    },
    nativeCurrency: aurora.nativeCurrency,
    descriptors: {
      TrustWallet: "aurora",
    },
    contracts: {
      multicall3: aurora.contracts.multicall3,
      WETH9: "0xC9BdeEd33CD01541e1eeD10f90519d2C06Fe3feB",
      Uniswap: {
        /**
         * @see https://trisolaris-labs.github.io/docs/contracts/#core-dex-contracts
         */
        UniswapV2Router02: "0x2CB45Edb4517d5947aFdE3BEAbF95A582506858B",
      },
    },
  },
  "eip155:43114": {
    caip2Id: "eip155:43114",
    type: ChainType.Evm,
    chainId: avalanche.id,
    name: avalanche.name,
    icon: icon("avalanchec"),
    publicRpcUrls: avalanche.rpcUrls.default.http,
    confirmations: 1,
    blockExplorer: {
      name: avalanche.blockExplorers.default.name,
      url: avalanche.blockExplorers.default.url,
    },
    nativeCurrency: avalanche.nativeCurrency,
    descriptors: {
      NearIntents: "avax",
      TrustWallet: "avalanchec",
      Alchemy: "AVAX_MAINNET",
      QuickNode: "avalanche-mainnet",
      CCTP: {
        domain: 1,
      },
    },
    contracts: {
      multicall3: avalanche.contracts.multicall3,
      WETH9: "0xB31f66AA3C1e785363F0875A1B74E27b85FD66c7",
      Uniswap: {
        SwapRouter02: "0xbb00FF08d01D300023C629E8fFfFcb65A5a578cE",
        UniswapV2Router02: "0x4752ba5DBc23f44D87826276BF6Fd6b1C372aD24",
      },
      CCTP: {
        tokenMessenger: "0x28b5a0e9C621a5BadaA536219b3a228C8168cf5d",
        messageTransmitter: "0x81D40F21F12A8F0E3252Bccb954D722d4c464B64",
        usdc: "0xB97EF9Ef8734C71904D8002F8b6Bc66Dd9c48a6E",
      },
    },
  },
  "eip155:196": {
    caip2Id: "eip155:196",
    type: ChainType.Evm,
    chainId: xLayer.id,
    name: "X Layer",
    icon: "https://icons.llamao.fi/icons/chains/rsz_x%20layer.jpg",
    publicRpcUrls: ["https://rpc.xlayer.tech", "https://xlayerrpc.okx.com"],
    confirmations: 6,
    blockExplorer: {
      name: "OKX Explorer",
      url: "https://www.okx.com/web3/explorer/xlayer",
    },
    nativeCurrency: xLayer.nativeCurrency,
    descriptors: {
      NearIntents: "xlayer",
      QuickNode: "xlayer-mainnet",
      CCTP: {
        domain: 37,
      },
    },
    contracts: {
      multicall3: xLayer.contracts.multicall3,
      WETH9: "0xe538905cf8410324e03A5A23C1c177a474D59b2b", // WOKB
      Uniswap: {
        SwapRouter02: "0x4f0c28f5926afda16bf2506d5d9e57ea190f9bca",
        UniswapV2Router02: "0x182a927119d56008d921126764bf884221b10f59",
      },
      CCTP: {
        tokenMessenger: "0x28b5a0e9C621a5BadaA536219b3a228C8168cf5d",
        messageTransmitter: "0x81D40F21F12A8F0E3252Bccb954D722d4c464B64",
        usdc: "0xB6CEceAB302E2E4948951eE7843FC24E92933061",
      },
    },
  },
  "near:mainnet": {
    caip2Id: "near:mainnet",
    type: ChainType.Near,
    networkId: "mainnet",
    name: "NEAR",
    icon: icon("near"),
    beta: true,
    publicRpcUrls: ["https://free.rpc.fastnear.com"],
    confirmations: 1,
    blockExplorer: {
      name: "NearBlocks",
      url: "https://nearblocks.io",
    },
    nativeCurrency: {
      name: "NEAR",
      symbol: "NEAR",
      decimals: 24,
    },
    descriptors: {
      NearIntents: "near",
      TrustWallet: "near",
    },
    contracts: {
      wrapNear: "wrap.near",
      Rhea: {
        dcl: "dclv2.ref-labs.near",
        refV1: "v2.ref-finance.near",
      },
    },
  },
  "stellar:pubnet": {
    caip2Id: "stellar:pubnet",
    type: ChainType.Stellar,
    networkPassphrase: "Public Global Stellar Network ; September 2015",
    name: "Stellar",
    icon: icon("stellar"),
    beta: true,
    publicRpcUrls: ["https://mainnet.sorobanrpc.com"],
    confirmations: 1,
    blockExplorer: {
      name: "StellarExpert",
      url: "https://stellar.expert/explorer/public",
    },
    nativeCurrency: {
      name: "Stellar Lumens",
      symbol: "XLM",
      decimals: 7,
    },
    descriptors: {
      NearIntents: "stellar",
      TrustWallet: "stellar",
      CCTP: {
        domain: 27,
      },
    },
    contracts: {
      nativeToken: "CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA",
      usdc: "CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75",
      CCTP: {
        tokenMessenger:
          "CAE2G5Z77UP7GYPYGFOWFGW7C7J6I4YP2AFGSADRKQY62SYUFLPNFTXL",
        messageTransmitter:
          "CACMENFFJPJMSDAJQLX4R7K3SFZIW2LJSE3R2UMLGSWHFHS353FVXAZV",
        forwarder: "CBZL2IH7F6BIDAA3WBNXYKIXSATJGMSW7K5P5MJ6STX5RXN47TZJDF5T",
        usdc: "CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75",
      },
    },
  },
  /**
   *
   * TESTNETS
   */
  "eip155:11155111": {
    caip2Id: "eip155:11155111",
    type: ChainType.Evm,
    chainId: sepolia.id,
    name: sepolia.name,
    icon: icon("sepolia"),
    testnet: sepolia.testnet,
    publicRpcUrls: sepolia.rpcUrls.default.http,
    confirmations: 12,
    blockExplorer: {
      name: sepolia.blockExplorers.default.name,
      url: sepolia.blockExplorers.default.url,
    },
    nativeCurrency: sepolia.nativeCurrency,
    descriptors: {
      Alchemy: "ETH_SEPOLIA",
      QuickNode: "ethereum-sepolia",
      CCTP: {
        domain: 0,
      },
    },
    contracts: {
      multicall3: sepolia.contracts.multicall3,
      WETH9: "0xfFf9976782d46CC05630D1f6eBAb18b2324d6B14",
      Uniswap: {
        SwapRouter02: "0x3bFA4769FB09eefC5a80d6E87c3B9C650f7Ae48E",
        UniswapV2Router02: "0xeE567Fe1712Faf6149d80dA1E6934E354124CfE3",
      },
      CCTP: {
        tokenMessenger: "0x8FE6B999Dc680CcFDD5Bf7EB0974218be2542DAA",
        messageTransmitter: "0xE737e5cEBEEBa77EFE34D4aa090756590b1CE275",
        usdc: "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238",
      },
    },
  },
  "eip155:10143": {
    caip2Id: "eip155:10143",
    type: ChainType.Evm,
    chainId: monadTestnet.id,
    name: monadTestnet.name,
    icon: icon("monad"),
    testnet: monadTestnet.testnet,
    publicRpcUrls: monadTestnet.rpcUrls.default.http,
    confirmations: 6,
    blockExplorer: {
      name: monadTestnet.blockExplorers.default.name,
      url: monadTestnet.blockExplorers.default.url,
    },
    nativeCurrency: monadTestnet.nativeCurrency,
    descriptors: {
      Alchemy: "MONAD_TESTNET",
      QuickNode: "monad-testnet",
      CCTP: {
        domain: 15,
      },
    },
    contracts: {
      multicall3: monadTestnet.contracts.multicall3,
      /**
       *
       * Puddleswap WMON address
       */
      WETH9: "0x97B3070F9Da6C002343862b35E68Bd8e22608943",
      Uniswap: {
        /**
         *
         * PuddleSwap uniswap router address
         * @see https://github.com/portdeveloper/puddleswap#contracts-monad-testnet
         */
        UniswapV2Router02: "0x430c23895c8D44883526e3E0B09327dAD8766660",
      },
      CCTP: {
        tokenMessenger: "0x8FE6B999Dc680CcFDD5Bf7EB0974218be2542DAA",
        messageTransmitter: "0xE737e5cEBEEBa77EFE34D4aa090756590b1CE275",
        usdc: "0x534b2f3A21130d7a60830c2Df862319e593943A3",
      },
    },
  },
  "eip155:84532": {
    caip2Id: "eip155:84532",
    type: ChainType.Evm,
    chainId: baseSepolia.id,
    name: baseSepolia.name,
    icon: icon("base"),
    testnet: baseSepolia.testnet,
    publicRpcUrls: baseSepolia.rpcUrls.default.http,
    confirmations: 60,
    blockExplorer: {
      name: baseSepolia.blockExplorers.default.name,
      url: baseSepolia.blockExplorers.default.url,
    },
    nativeCurrency: baseSepolia.nativeCurrency,
    descriptors: {
      Alchemy: "BASE_SEPOLIA",
      QuickNode: "base-sepolia",
      CCTP: {
        domain: 6,
      },
    },
    contracts: {
      multicall3: baseSepolia.contracts.multicall3,
      WETH9: "0x4200000000000000000000000000000000000006",
      Uniswap: {
        SwapRouter02: "0x94cC0AaC535CCDB3C01d6787D6413C739ae12bc4",
      },
      CCTP: {
        tokenMessenger: "0x8FE6B999Dc680CcFDD5Bf7EB0974218be2542DAA",
        messageTransmitter: "0xE737e5cEBEEBa77EFE34D4aa090756590b1CE275",
        usdc: "0x036CbD53842c5426634e7929541eC2318f3dCF7e",
      },
    },
  },
  "eip155:421614": {
    caip2Id: "eip155:421614",
    type: ChainType.Evm,
    chainId: arbitrumSepolia.id,
    name: arbitrumSepolia.name,
    icon: icon("arbitrum"),
    testnet: arbitrumSepolia.testnet,
    publicRpcUrls: arbitrumSepolia.rpcUrls.default.http,
    confirmations: 45,
    blockExplorer: {
      name: arbitrumSepolia.blockExplorers.default.name,
      url: arbitrumSepolia.blockExplorers.default.url,
    },
    nativeCurrency: arbitrumSepolia.nativeCurrency,
    descriptors: {
      Alchemy: "ARB_SEPOLIA",
      QuickNode: "arbitrum-sepolia",
      CCTP: {
        domain: 3,
      },
    },
    contracts: {
      multicall3: arbitrumSepolia.contracts.multicall3,
      WETH9: "0x980B62Da83eFf3D4576C647993b0c1D7faf17c73",
      Uniswap: {
        SwapRouter02: "0x101F443B4d1b059569D643917553c771E1b9663E",
      },
      CCTP: {
        tokenMessenger: "0x8FE6B999Dc680CcFDD5Bf7EB0974218be2542DAA",
        messageTransmitter: "0xE737e5cEBEEBa77EFE34D4aa090756590b1CE275",
        usdc: "0x75faf114eafb1BDbe2F0316DF893fd58CE46AA4d",
      },
    },
  },
  "eip155:11155420": {
    caip2Id: "eip155:11155420",
    type: ChainType.Evm,
    chainId: optimismSepolia.id,
    name: optimismSepolia.name,
    icon: icon("optimism"),
    testnet: optimismSepolia.testnet,
    publicRpcUrls: optimismSepolia.rpcUrls.default.http,
    confirmations: 6,
    blockExplorer: {
      name: optimismSepolia.blockExplorers.default.name,
      url: optimismSepolia.blockExplorers.default.url,
    },
    nativeCurrency: optimismSepolia.nativeCurrency,
    descriptors: {
      Alchemy: "OPT_SEPOLIA",
      QuickNode: "optimism-sepolia",
      CCTP: {
        domain: 2,
      },
    },
    contracts: {
      multicall3: optimismSepolia.contracts.multicall3,
      WETH9: "0x4200000000000000000000000000000000000006",
      Uniswap: {
        SwapRouter02: "0x94cC0AaC535CCDB3C01d6787D6413C739ae12bc4",
      },
      CCTP: {
        tokenMessenger: "0x8FE6B999Dc680CcFDD5Bf7EB0974218be2542DAA",
        messageTransmitter: "0xE737e5cEBEEBa77EFE34D4aa090756590b1CE275",
        usdc: "0x5fd84259d66Cd46123540766Be93DFE6D43130D7",
      },
    },
  },
  "eip155:46630": {
    caip2Id: "eip155:46630",
    type: ChainType.Evm,
    chainId: robinhoodTestnet.id,
    name: robinhoodTestnet.name,
    icon: icon("robinhoodchain"),
    testnet: robinhoodTestnet.testnet,
    publicRpcUrls: robinhoodTestnet.rpcUrls.default.http,
    confirmations: 45,
    blockExplorer: {
      name: robinhoodTestnet.blockExplorers.default.name,
      url: robinhoodTestnet.blockExplorers.default.url,
    },
    nativeCurrency: robinhoodTestnet.nativeCurrency,
    descriptors: {
      Alchemy: "ROBINHOOD_TESTNET",
      QuickNode: "robinhood-testnet",
    },
    contracts: {
      multicall3: robinhoodTestnet.contracts.multicall3,
      WETH9: "0x7943e237c7F95DA44E0301572D358911207852Fa",
      Uniswap: {
        /**
         *
         * Community Uniswap v2 deployment
         */
        UniswapV2Router02: "0x8A1A9197ED465023B1C0DC29282953f30C8bB23E",
      },
    },
  },
  "eip155:80002": {
    caip2Id: "eip155:80002",
    type: ChainType.Evm,
    chainId: polygonAmoy.id,
    name: polygonAmoy.name,
    icon: icon("polygon"),
    testnet: polygonAmoy.testnet,
    publicRpcUrls: polygonAmoy.rpcUrls.default.http,
    confirmations: 10,
    blockExplorer: {
      name: polygonAmoy.blockExplorers.default.name,
      url: polygonAmoy.blockExplorers.default.url,
    },
    nativeCurrency: polygonAmoy.nativeCurrency,
    descriptors: {
      Alchemy: "MATIC_AMOY",
      CCTP: {
        domain: 7,
      },
    },
    contracts: {
      multicall3: polygonAmoy.contracts.multicall3,
      /**
       *
       * DonaSwap's own WMATIC, which its router wraps with
       */
      WETH9: "0x0216a640C4d53F2a6603042d4E14A2B890efcD45",
      Uniswap: {
        /**
         * DonaSwap V2
         * @see https://docs.20lab.app/decentralized-exchanges/supported-exchanges
         */
        UniswapV2Router02: "0x6E682B51F8bb67294B522b75a1E79dDd4502cc94",
      },
      CCTP: {
        tokenMessenger: "0x8FE6B999Dc680CcFDD5Bf7EB0974218be2542DAA",
        messageTransmitter: "0xE737e5cEBEEBa77EFE34D4aa090756590b1CE275",
        usdc: "0x41E94Eb019C0762f9Bfcf9Fb1E58725BfB0e7582",
      },
    },
  },
  "eip155:999999999": {
    caip2Id: "eip155:999999999",
    type: ChainType.Evm,
    chainId: zoraSepolia.id,
    name: zoraSepolia.name,
    icon: "https://icons.llamao.fi/icons/chains/rsz_zora.jpg",
    testnet: zoraSepolia.testnet,
    publicRpcUrls: zoraSepolia.rpcUrls.default.http,
    confirmations: 6,
    blockExplorer: {
      name: zoraSepolia.blockExplorers.default.name,
      url: zoraSepolia.blockExplorers.default.url,
    },
    nativeCurrency: zoraSepolia.nativeCurrency,
    descriptors: {
      Alchemy: "ZORA_SEPOLIA",
    },
    contracts: {
      multicall3: zoraSepolia.contracts.multicall3,
      WETH9: "0x4200000000000000000000000000000000000006",
      Uniswap: {
        SwapRouter02: "0x6B36d761981d82B1e07cF3c4daF4cB4615c4850a",
      },
    },
  },
  "eip155:5042002": {
    caip2Id: "eip155:5042002",
    type: ChainType.Evm,
    chainId: arcTestnet.id,
    name: arcTestnet.name,
    icon: icon("arc"),
    testnet: arcTestnet.testnet,
    publicRpcUrls: arcTestnet.rpcUrls.default.http,
    confirmations: 1,
    blockExplorer: {
      name: arcTestnet.blockExplorers.default.name,
      url: arcTestnet.blockExplorers.default.url,
    },
    nativeCurrency: arcTestnet.nativeCurrency,
    descriptors: {
      Alchemy: "ARC_TESTNET",
      QuickNode: "arc-testnet",
      CCTP: {
        domain: 26,
      },
    },
    contracts: {
      multicall3: arcTestnet.contracts.multicall3,
      WETH9: "0x3600000000000000000000000000000000000000",
      Uniswap: {
        /**
         *
         * Community "Arc Swap" Uniswap V2 deployment
         */
        UniswapV2Router02: "0xE27d5D256B370604F1Ff060fB489c6A8E3F8A6D9",
      },
      CCTP: {
        tokenMessenger: "0x8FE6B999Dc680CcFDD5Bf7EB0974218be2542DAA",
        messageTransmitter: "0xE737e5cEBEEBa77EFE34D4aa090756590b1CE275",
        usdc: "0x3600000000000000000000000000000000000000",
      },
    },
  },
  "eip155:97": {
    caip2Id: "eip155:97",
    type: ChainType.Evm,
    chainId: bscTestnet.id,
    name: bscTestnet.name,
    icon: icon("binance"),
    testnet: bscTestnet.testnet,
    publicRpcUrls: bscTestnet.rpcUrls.default.http,
    confirmations: 6,
    blockExplorer: {
      name: bscTestnet.blockExplorers.default.name,
      url: bscTestnet.blockExplorers.default.url,
    },
    nativeCurrency: bscTestnet.nativeCurrency,
    descriptors: {
      Alchemy: "BNB_TESTNET",
    },
    contracts: {
      multicall3: bscTestnet.contracts.multicall3,
      WETH9: "0xae13d989daC2f0dEbFf460aC112a837C89BAa7cd",
      Uniswap: {
        /**
         * PancakeSwap V2
         */
        UniswapV2Router02: "0xD99D1c33F9fC3444f8101754aBC46c52416550D1",
      },
    },
  },
  "eip155:1301": {
    caip2Id: "eip155:1301",
    type: ChainType.Evm,
    chainId: unichainSepolia.id,
    name: unichainSepolia.name,
    icon: "https://icons.llamao.fi/icons/chains/rsz_unichain.jpg",
    testnet: unichainSepolia.testnet,
    publicRpcUrls: unichainSepolia.rpcUrls.default.http,
    confirmations: 6,
    blockExplorer: {
      name: unichainSepolia.blockExplorers.default.name,
      url: unichainSepolia.blockExplorers.default.url,
    },
    nativeCurrency: unichainSepolia.nativeCurrency,
    descriptors: {
      Alchemy: "UNICHAIN_SEPOLIA",
      QuickNode: "unichain-sepolia",
      CCTP: {
        domain: 10,
      },
    },
    contracts: {
      multicall3: unichainSepolia.contracts.multicall3,
      WETH9: "0x4200000000000000000000000000000000000006",
      Uniswap: {
        SwapRouter02: "0xd1AAE39293221B77B0C71fBD6dCb7Ea29Bb5B166",
        UniswapV2Router02: "0x6e8C9D62A16419357eA998229126D2fD6B1CCfbF",
      },
      CCTP: {
        tokenMessenger: "0x8FE6B999Dc680CcFDD5Bf7EB0974218be2542DAA",
        messageTransmitter: "0xE737e5cEBEEBa77EFE34D4aa090756590b1CE275",
        usdc: "0x31d0220469e10c4E71834a79b1f276d740d3768F",
      },
    },
  },
  "eip155:1313161555": {
    caip2Id: "eip155:1313161555",
    type: ChainType.Evm,
    chainId: auroraTestnet.id,
    name: auroraTestnet.name,
    icon: icon("aurora"),
    testnet: auroraTestnet.testnet,
    publicRpcUrls: auroraTestnet.rpcUrls.default.http,
    confirmations: 6,
    blockExplorer: {
      name: auroraTestnet.blockExplorers.default.name,
      url: auroraTestnet.blockExplorers.default.url,
    },
    nativeCurrency: auroraTestnet.nativeCurrency,
    contracts: {
      WETH9: "0x1b6A3d5B5DCdF7a37CFE35CeBC0C4bD28eA7e946",
      Uniswap: {
        /**
         * @see https://trisolaris-labs.github.io/docs/contracts/#testnet-deployments
         */
        UniswapV2Router02: "0x26ec2aFBDFdFB972F106100A3deaE5887353d9B9",
      },
    },
  },
  "eip155:43113": {
    caip2Id: "eip155:43113",
    type: ChainType.Evm,
    chainId: avalancheFuji.id,
    name: avalancheFuji.name,
    icon: icon("avalanchec"),
    testnet: avalancheFuji.testnet,
    publicRpcUrls: avalancheFuji.rpcUrls.default.http,
    confirmations: 1,
    blockExplorer: {
      name: avalancheFuji.blockExplorers.default.name,
      url: avalancheFuji.blockExplorers.default.url,
    },
    nativeCurrency: avalancheFuji.nativeCurrency,
    descriptors: {
      Alchemy: "AVAX_FUJI",
      QuickNode: "avalanche-fuji",
      CCTP: {
        domain: 1,
      },
    },
    contracts: {
      multicall3: avalancheFuji.contracts.multicall3,
      WETH9: "0xd00ae08403B9bbb9124bB305C09058E32C39A48c",
      Uniswap: {
        /**
         * SushiSwap V2
         * @see https://docs.sushi.com/contracts/cpamm
         */
        UniswapV2Router02: "0x1b02dA8Cb0d097eB8D57A175b88c7D8b47997506",
      },
      CCTP: {
        tokenMessenger: "0x8FE6B999Dc680CcFDD5Bf7EB0974218be2542DAA",
        messageTransmitter: "0xE737e5cEBEEBa77EFE34D4aa090756590b1CE275",
        usdc: "0x5425890298aed601595a70AB815c96711a31Bc65",
      },
    },
  },
  "eip155:44005": {
    caip2Id: "eip155:44005",
    type: ChainType.Evm,
    chainId: 44005,
    name: "QDay Aevum Testnet",
    icon: "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIzMiIgaGVpZ2h0PSIzMiIgdmlld0JveD0iMCAwIDMyIDMyIj48cmVjdCB3aWR0aD0iMzIiIGhlaWdodD0iMzIiIHJ4PSI3IiBmaWxsPSIjMTIxMjEyIi8+PGcgdHJhbnNmb3JtPSJ0cmFuc2xhdGUoNi42NTIgNi44MTYpIHNjYWxlKDAuODIpIj48Y2lyY2xlIGN4PSIxMC41OTA2IiBjeT0iMTEuMTg1NCIgcj0iOS4zNjc3MSIgc3Ryb2tlPSIjZmZmZmZmIiBzdHJva2Utd2lkdGg9IjIuNDQzNzUiIGZpbGw9Im5vbmUiLz48cGF0aCBkPSJNMTYuNjc0NSAxOC40NjAyTDEzLjYyMDYgMTIuOTk3M0wxOS44Nzg2IDEyLjkxMDdMMjIuNzQ0NCAxOC4yNjVMMTYuNjc0NSAxOC40NjAyWiIgZmlsbD0iI2ZmZmZmZiIvPjwvZz48L3N2Zz4K",
    testnet: true,
    publicRpcUrls: ["https://rpc-test.qday.info"],
    confirmations: 5,
    blockExplorer: {
      name: "QDay Testnet Explorer",
      url: "https://explorer-test.qday.info",
    },
    nativeCurrency: {
      name: "QDay Testnet",
      symbol: "tQDAY",
      decimals: 18,
    },
    contracts: {
      multicall3: {
        address: "0xcA11bde05977b3631167028862bE2a173976CA11",
      },
      WETH9: "0x4465f7e83932D2423dC60FdF364d551366c78344",
    },
  },
  "eip155:133": {
    caip2Id: "eip155:133",
    type: ChainType.Evm,
    chainId: hashkeyTestnet.id,
    name: hashkeyTestnet.name,
    icon: "https://icons.llamao.fi/icons/chains/rsz_hashkey%20chain.jpg",
    testnet: hashkeyTestnet.testnet,
    publicRpcUrls: hashkeyTestnet.rpcUrls.default.http,
    confirmations: 6,
    blockExplorer: {
      name: "HashKey Chain Testnet Explorer",
      url: "https://testnet-explorer.hskchain.net",
    },
    nativeCurrency: hashkeyTestnet.nativeCurrency,
    contracts: {
      multicall3: {
        address: "0xcA11bde05977b3631167028862bE2a173976CA11",
      },
      WETH9: "0xCA8aAceEC5Db1e91B9Ed3a344bA026c4a2B3ebF6",
      Uniswap: {
        SwapRouter02: "0xa6914E66690c6794244B5f66a09eAEbf66254237",
      },
    },
  },
  "eip155:1952": {
    caip2Id: "eip155:1952",
    type: ChainType.Evm,
    chainId: xLayerTestnet.id,
    name: "X Layer Testnet",
    icon: "https://icons.llamao.fi/icons/chains/rsz_x%20layer.jpg",
    testnet: xLayerTestnet.testnet,
    publicRpcUrls: [
      "https://testrpc.xlayer.tech/terigon",
      "https://xlayertestrpc.okx.com/terigon",
    ],
    confirmations: 6,
    blockExplorer: {
      name: "OKX Explorer",
      url: "https://www.okx.com/web3/explorer/xlayer-test",
    },
    nativeCurrency: xLayerTestnet.nativeCurrency,
    descriptors: {
      QuickNode: "xlayer-testnet",
      CCTP: {
        domain: 37,
      },
    },
    contracts: {
      multicall3: xLayerTestnet.contracts.multicall3,
      WETH9: "0x0000000000000000000000000000000000000000", // no official WOKB on testnet
      CCTP: {
        tokenMessenger: "0x8FE6B999Dc680CcFDD5Bf7EB0974218be2542DAA",
        messageTransmitter: "0xE737e5cEBEEBa77EFE34D4aa090756590b1CE275",
        usdc: "0xDec90b78111Ba2fc6FC6d84d8B9ec159A2d4b9B3",
      },
    },
  },
  "near:testnet": {
    caip2Id: "near:testnet",
    type: ChainType.Near,
    networkId: "testnet",
    name: "NEAR Testnet",
    icon: icon("near"),
    testnet: true,
    publicRpcUrls: ["https://test.rpc.fastnear.com"],
    confirmations: 1,
    blockExplorer: {
      name: "NearBlocks",
      url: "https://testnet.nearblocks.io",
    },
    nativeCurrency: {
      name: "NEAR",
      symbol: "NEAR",
      decimals: 24,
    },
    descriptors: {
      TrustWallet: "near",
    },
    contracts: {
      wrapNear: "wrap.testnet",
      Rhea: {
        dcl: "dclv2.ref-dev.testnet",
        refV1: "ref-finance-101.testnet",
      },
    },
  },
  "stellar:testnet": {
    caip2Id: "stellar:testnet",
    type: ChainType.Stellar,
    networkPassphrase: "Test SDF Network ; September 2015",
    name: "Stellar Testnet",
    icon: icon("stellar"),
    testnet: true,
    publicRpcUrls: ["https://soroban-testnet.stellar.org"],
    confirmations: 1,
    blockExplorer: {
      name: "StellarExpert",
      url: "https://stellar.expert/explorer/testnet",
    },
    nativeCurrency: {
      name: "Stellar Lumens",
      symbol: "XLM",
      decimals: 7,
    },
    descriptors: {
      TrustWallet: "stellar",
      CCTP: {
        domain: 27,
      },
    },
    contracts: {
      nativeToken: "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC",
      usdc: "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA",
      Soroswap: {
        router: "CCJUD55AG6W5HAI5LRVNKAE5WDP5XGZBUDS5WNTIVDU7O264UZZE7BRD",
      },
      CCTP: {
        tokenMessenger:
          "CDNG7HXAPBWICI2E3AUBP3YZWZELJLYSB6F5CC7WLDTLTHVM74SLRTHP",
        messageTransmitter:
          "CBJ6MTCKKZG73PMDZCJMSFRD7DQEMI4FKDH7CGDSV4W6FHCRBCQAVVJY",
        forwarder: "CA66Q2WFBND6V4UEB7RD4SAXSVIWMD6RA4X3U32ELVFGXV5PJK4T4VSZ",
        usdc: "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA",
      },
    },
  },
  "gno:onyx-1": {
    caip2Id: "gno:onyx-1",
    type: ChainType.Gno,
    networkId: "onyx-1",
    name: "Gno.land Onyx Testnet",
    icon: "https://gno.land/public/imgs/gnoland.svg",
    testnet: true,
    publicRpcUrls: ["https://rpc.onyx.testnets.gno.land:443"],
    confirmations: 1,
    blockExplorer: {
      name: "Gnoscan",
      url: "https://gnoscan.io?chainId=onyx-1",
    },
    nativeCurrency: {
      name: "GNOT",
      symbol: "GNOT",
      decimals: 6,
    },
    contracts: {
      wugnot: "gno.land/r/gnoland/wugnot.wugnot",
      GnoSwap: {
        router: "gno.land/r/gnoswap/router",
        pool: "gno.land/r/gnoswap/pool",
      },
    },
  },
  "eip155:31337": {
    caip2Id: "eip155:31337",
    type: ChainType.Evm,
    chainId: hardhat.id,
    name: hardhat.name,
    icon: "https://res.cloudinary.com/uwyuaesy/image/upload/v1796419169/hardhat-logo.png",
    testnet: true,
    publicRpcUrls: hardhat.rpcUrls.default.http,
    confirmations: 1,
    nativeCurrency: hardhat.nativeCurrency,
    contracts: {
      WETH9: zeroAddress,
    },
  },
};
