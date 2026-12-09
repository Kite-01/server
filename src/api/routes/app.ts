import { ChainAddress, PageQuery, t, Uuid } from "../schema";
import { ApiKeyScope } from "../../shared/constants";
import { AppService } from "../../services/App.service";
import { IntentsService } from "../../services/Intents.service";
import { HttpError } from "../../shared/errors";
import { models } from "../models";
import { Elysia } from "elysia";
import { Auth } from "../middlewares/auth";

const appService = new AppService();

const Url = t.Union([
  t.String({
    format: "uri",
    maxLength: 2048,
  }),
  t.Null(),
]);

const Fields = {
  name: t.String({
    minLength: 1,
    maxLength: 120,
  }),
  icon: t.Union([
    t.String({
      format: "uri",
      maxLength: 2048,
    }),
    t.Null(),
  ]),
  websiteUrl: Url,
  termsOfServiceUrl: Url,
  privacyPolicyUrl: Url,
  payoutChainId: t.Union([Uuid, t.Null()]),
  payoutAddress: t.Union([ChainAddress, t.Null()]),
};

const UpdateFields = t.Partial(
  t.Object({
    ...Fields,
    nearIntentsChainId: t.Union([Uuid, t.Null()]),
    nearIntentsAppPaysFee: t.Boolean(),
  }),
);

const ChainParams = t.Object({ chainId: Uuid });
const AppParams = t.Object({ appId: Uuid });
const AppChainParams = t.Object({ appId: Uuid, chainId: Uuid });

const notFound = () => new HttpError(404, "NotFound", "App not found");

export const appRoutes = new Elysia({ name: "AppsRoute" })
  .use(Auth.plugin)
  .use(models)
  .get("/apps/all", ({ query }) => appService.getApps(query), {
    query: t.Object({
      q: t.Optional(t.String({ maxLength: 100 })),
      ...PageQuery,
    }),
    response: {
      200: "AppPage",
    },
    beforeHandle: Auth.access({ root: true }),
    detail: {
      operationId: "apps.list",
      security: [{ rootKey: [] }],
      tags: ["Apps"],
      summary: "List apps",
    },
  })
  .post(
    "/apps",
    async ({ body, set }) => {
      const created = await appService.createApp(body);
      set.status = 201;
      return created;
    },
    {
      parse: "json",
      body: t.Composite([
        t.Pick(t.Object(Fields), ["name"]),
        t.Partial(t.Omit(t.Object(Fields), ["name"])),
      ]),
      response: {
        201: "App",
      },
      beforeHandle: Auth.access({ root: true }),
      detail: {
        operationId: "apps.create",
        security: [{ rootKey: [] }],
        tags: ["Apps"],
        summary: "Create an app",
      },
    },
  )
  .get(
    "/apps",
    async ({ actor }) => {
      const appId = Auth.requireAppId(actor);
      const app = await appService.getApp(appId);

      if (!app) throw new HttpError(404, "NotFound", "App not found");
      return app;
    },
    {
      response: {
        200: "App",
      },
      detail: {
        operationId: "apps.get",
        tags: ["Apps"],
        summary: "Get app",
      },
    },
  )
  .patch(
    "/apps",
    async ({ actor, body }) => {
      const appId = Auth.requireAppId(actor);
      const app = await appService.updateApp(appId, body);

      if (!app) throw new HttpError(404, "NotFound", "App not found");
      return app;
    },
    {
      parse: "json",
      body: UpdateFields,
      response: {
        200: "App",
      },
      beforeHandle: Auth.access({ scope: ApiKeyScope.AppWrite }),
      detail: {
        operationId: "apps.update",
        tags: ["Apps"],
        summary: "Update app",
      },
    },
  )
  .delete(
    "/apps",
    async ({ actor }) => {
      const appId = Auth.requireAppId(actor);
      const app = await appService.deleteApp(appId);

      if (!app) throw new HttpError(404, "NotFound", "App not found");
      return app;
    },
    {
      response: {
        200: "App",
      },
      beforeHandle: Auth.access({ scope: ApiKeyScope.AppDelete }),
      detail: {
        operationId: "apps.delete",
        tags: ["Apps"],
        summary: "Delete app",
      },
    },
  )
  .get(
    "/apps/chains",
    async ({ actor }) => {
      const appId = Auth.requireAppId(actor);
      const data = await appService.getChains(appId);
      return { data };
    },
    {
      response: {
        200: "AppChainList",
      },
      detail: {
        operationId: "apps.listChains",
        tags: ["Apps"],
        summary: "Chains the app takes payments on",
      },
    },
  )
  .get(
    "/apps/intents/chains",
    async ({ actor }) => {
      const appId = Auth.requireAppId(actor);
      const intents = new IntentsService();
      const chains = await appService.getChains(appId);
      const data = await Promise.all(
        chains.map(async ({ chainId }) => ({
          chainId,
          reason: await intents
            .whyOff(appId, chainId)
            .catch(() => "NEAR Intents can't be reached right now"),
        })),
      );

      return { data };
    },
    {
      response: {
        200: t.Object({
          data: t.Array(
            t.Object({
              chainId: Uuid,
              reason: t.Union([t.String(), t.Null()]),
            }),
          ),
        }),
      },
      detail: {
        operationId: "apps.intentsChains",
        tags: ["Apps"],
        summary: "Whether NEAR Intents can deliver to each of the app's chains",
      },
    },
  )
  .put(
    "/apps/chains/:chainId",
    ({ actor, params, body }) => {
      return appService.setChain(
        Auth.requireAppId(actor),
        params.chainId,
        body.address,
      );
    },
    {
      parse: "json",
      params: ChainParams,
      body: t.Object({ address: ChainAddress }),
      response: {
        200: "AppChain",
      },
      beforeHandle: Auth.access({ scope: ApiKeyScope.AppWrite }),
      detail: {
        operationId: "apps.setChain",
        tags: ["Apps"],
        summary: "Take payments on a chain, paid to an address there",
      },
    },
  )
  .patch(
    "/apps/chains/:chainId",
    async ({ actor, params, body }) => {
      const row = await appService.setChainX402(
        Auth.requireAppId(actor),
        params.chainId,
        body.x402Enabled,
      );

      if (!row) {
        throw new HttpError(
          404,
          "NotFound",
          "The app doesn't take payments on this chain",
        );
      }

      return row;
    },
    {
      parse: "json",
      params: ChainParams,
      body: t.Object({ x402Enabled: t.Boolean() }),
      response: {
        200: "AppChain",
      },
      beforeHandle: Auth.access({ scope: ApiKeyScope.AppWrite }),
      detail: {
        operationId: "apps.updateChain",
        tags: ["Apps"],
        summary: "Accept x402 on a chain, or stop",
        description:
          "Turning x402 on answers 403 when the app isn't enabled for x402 or the chain isn't in its allowed list",
      },
    },
  )
  .patch(
    "/apps/:appId/x402",
    async ({ params, body }) => {
      const app = await appService.setX402(params.appId, body.enabled);
      if (!app) throw notFound();
      return app;
    },
    {
      parse: "json",
      params: AppParams,
      body: t.Object({ enabled: t.Boolean() }),
      response: {
        200: "App",
      },
      beforeHandle: Auth.access({ root: true }),
      detail: {
        operationId: "apps.setX402",
        security: [{ rootKey: [] }],
        tags: ["Apps"],
        summary: "Let an app use x402, or stop",
        description: "Let's the root key give (or stop) an app access to x402",
      },
    },
  )
  .put(
    "/apps/:appId/x402/chains/:chainId",
    ({ params }) => appService.allowX402Chain(params.appId, params.chainId),
    {
      params: AppChainParams,
      response: {
        200: "App",
      },
      beforeHandle: Auth.access({ root: true }),
      detail: {
        operationId: "apps.allowX402Chain",
        security: [{ rootKey: [] }],
        tags: ["Apps"],
        summary: "Allow an app to accept x402 on a chain",
        description:
          "Idempotent. The chain doesn't have to be one of the app's chains yet.",
      },
    },
  )
  .delete(
    "/apps/:appId/x402/chains/:chainId",
    ({ params }) => appService.disallowX402Chain(params.appId, params.chainId),
    {
      params: AppChainParams,
      response: {
        200: "App",
      },
      beforeHandle: Auth.access({ root: true }),
      detail: {
        operationId: "apps.disallowX402Chain",
        security: [{ rootKey: [] }],
        tags: ["Apps"],
        summary: "Stop allowing an app to accept x402 on a chain",
        description: "Idempotent.",
      },
    },
  )
  .delete(
    "/apps/chains/:chainId",
    async ({ actor, params }) => {
      const row = await appService.removeChain(
        Auth.requireAppId(actor),
        params.chainId,
      );

      if (!row) {
        throw new HttpError(
          404,
          "NotFound",
          "The app doesn't take payments on this chain",
        );
      }

      return row;
    },
    {
      params: ChainParams,
      response: {
        200: "AppChain",
      },
      beforeHandle: Auth.access({ scope: ApiKeyScope.AppWrite }),
      detail: {
        operationId: "apps.removeChain",
        tags: ["Apps"],
        summary: "Stop taking payments on a chain",
      },
    },
  );
