import { Digits, ChainAddress, t, Uuid, UuidIdParams } from "../schema";
import { chainIcon, getChain, getSupportedChains } from "../../shared/chains";
import { CCTPPayout, CCTPRoute } from "../../shared/cctp";
import { ChainService } from "../../services/Chain.service";
import { HttpError } from "../../shared/errors";
import { Provider } from "../../shared/constants";
import { models } from "../models";
import { Elysia } from "elysia";
import { Auth } from "../middlewares/auth";

const chainService = new ChainService();

const Providers = t.Array(t.Enum(Provider), {
  uniqueItems: true,
});

export const chainRoutes = new Elysia({ name: "ChainsRoute" })
  .use(Auth.plugin)
  .use(models)
  .get(
    "/chains",
    async () => {
      const chains = await chainService.getActiveChains();

      return {
        data: chains.flatMap((chain) =>
          chain.config
            ? [
                {
                  id: chain.id,
                  caip2Id: chain.caip2Id,
                  name: getChain(chain.caip2Id).name,
                  icon: chainIcon(chain),
                  settlementToken: chain.config.settlementToken,
                  usdPeggedToken: chain.config.usdPeggedToken,
                  CCTPPayout: CCTPPayout(
                    chain.caip2Id,
                    chain.config.settlementToken.address,
                  ),
                },
              ]
            : [],
        ),
      };
    },
    {
      response: {
        200: "ConfiguredChainList",
      },
      detail: {
        operationId: "chains.list",
        tags: ["Chains"],
        summary: "List configured chains",
      },
    },
  )
  .get(
    "/chains/full",
    async () => (await chainService.getChains()).map(chainService.withStatus),
    {
      response: {
        200: "ChainWithConfigList",
      },
      beforeHandle: Auth.access({ root: true }),
      detail: {
        operationId: "chains.listFull",
        security: [{ rootKey: [] }],
        tags: ["Chains"],
        summary: "List chains (with full metadata)",
      },
    },
  )
  .get(
    "/chains/supported",
    () => {
      return getSupportedChains().map((chain) => ({
        caip2Id: chain.caip2Id,
        name: chain.name,
        icon: chain.icon,
        chainId: "chainId" in chain ? chain.chainId : null,
        testnet: !!chain.testnet,
        beta: !!chain.beta,
        nativeCurrency: chain.nativeCurrency,
        blockExplorer: chain.blockExplorer,
        confirmations: chain.confirmations,
        CCTPPayout: CCTPPayout(chain.caip2Id),
        cctpDomain: CCTPRoute(chain.caip2Id)?.domain ?? null,
      }));
    },
    {
      response: {
        200: "SupportedChainList",
      },
      beforeHandle: Auth.access({ root: true }),
      detail: {
        operationId: "chains.listSupported",
        security: [{ rootKey: [] }],
        tags: ["Chains"],
        summary: "Chains this server knows how to run on",
      },
    },
  )
  .post(
    "/chains",
    async ({ body, set }) => {
      const created = await chainService.createChain(
        body as { caip2Id: Caip2Id },
      );

      set.status = 201;
      return created;
    },
    {
      parse: "json",
      body: t.Object({
        caip2Id: t.String({
          pattern:
            "^(eip155:[0-9]+|near:(mainnet|testnet)|stellar:(pubnet|testnet)|gno:[a-z0-9-]+)$",
        }),
      }),
      response: {
        201: "Chain",
      },
      beforeHandle: Auth.access({ root: true }),
      detail: {
        operationId: "chains.create",
        security: [{ rootKey: [] }],
        tags: ["Chains"],
        summary: "Add a chain",
      },
    },
  )
  .patch(
    "/chains/:id",
    async ({ params, body }) => {
      const found = await chainService.getChainById(params.id);
      if (!found) throw new HttpError(404, "NotFound", "Chain not found");

      const { config: _config, ...current } = found;

      if (body.x402Enabled !== undefined)
        await chainService.setChainX402(params.id, body.x402Enabled);

      let chain =
        body.isActive === undefined
          ? current
          : await chainService.updateChainActiveStatus(
              params.id,
              body.isActive,
            );

      if (chain && body.icon !== undefined)
        chain = await chainService.setChainIcon(params.id, body.icon);

      if (!chain) throw new HttpError(404, "NotFound", "Chain not found");
      return chain;
    },
    {
      params: UuidIdParams,
      parse: "json",
      body: t.Object({
        isActive: t.Optional(t.Boolean()),
        x402Enabled: t.Optional(t.Boolean()),
        icon: t.Optional(
          t.Union([
            t.String({ format: "uri", pattern: "^https?://", maxLength: 2048 }),
            t.Null(),
          ]),
        ),
      }),
      response: {
        200: "Chain",
      },
      beforeHandle: Auth.access({ root: true }),
      detail: {
        operationId: "chains.update",
        security: [{ rootKey: [] }],
        tags: ["Chains"],
        summary: "Turn a chain or its x402 on or off, or set its icon",
      },
    },
  )
  .put(
    "/chains/:id/config",
    async ({ params, body }) => {
      await chainService.upsertChainConfig(params.id, {
        ...body,
        rpcUrls: body.rpcUrls ?? null,
        maxGasPrice:
          body.maxGasPrice === undefined || body.maxGasPrice === null
            ? null
            : BigInt(body.maxGasPrice),
      });

      const chain = await chainService.getChainById(params.id);
      if (!chain) throw new HttpError(404, "NotFound", "Chain not found");
      return chainService.withStatus(chain);
    },
    {
      params: UuidIdParams,
      parse: "json",
      body: t.Object({
        rpcUrls: t.Optional(
          t.Union([
            t.Array(
              t.String({
                format: "uri",
                pattern: "^https?://",
              }),
              { maxItems: 10 },
            ),
            t.Null(),
          ]),
        ),
        slippageBps: t.Integer({
          minimum: 0,
          maximum: 9900,
        }),
        kiteFactoryAddress: ChainAddress,
        usdPeggedTokenId: Uuid,
        settlementTokenId: Uuid,
        onchainNotifierProviders: Providers,
        gasSponsorProviders: Providers,
        maxGasPrice: t.Optional(t.Union([Digits, t.Null()])),
        x402Enabled: t.Optional(t.Boolean()),
      }),
      response: {
        200: "ChainWithConfig",
      },
      beforeHandle: Auth.access({ root: true }),
      detail: {
        operationId: "chains.configure",
        security: [{ rootKey: [] }],
        tags: ["Chains"],
        summary: "Configure a chain",
      },
    },
  )
  .delete(
    "/chains/:id",
    async ({ params }) => {
      const chain = await chainService.deleteChain(params.id);
      if (!chain) throw new HttpError(404, "NotFound", "Chain not found");
      return chain;
    },
    {
      params: UuidIdParams,
      response: {
        200: "Chain",
      },
      beforeHandle: Auth.access({ root: true }),
      detail: {
        operationId: "chains.delete",
        security: [{ rootKey: [] }],
        tags: ["Chains"],
        summary: "Delete a chain",
      },
    },
  );
