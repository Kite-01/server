import { X402DiscoveryService } from "../../services/x402Discovery.service";
import { Uuid, t } from "../schema";
import { models } from "../models";
import { Elysia } from "elysia";

const discovery = new X402DiscoveryService();

export const x402DiscoveryRoutes = new Elysia({
  name: "x402DiscoveryRoute",
  prefix: "/x402/discovery",
})
  .use(models)
  .get(
    "/resources",
    ({ query, set }) => {
      set.headers["cache-control"] =
        "public, max-age=30, stale-while-revalidate=60";
      return discovery.getResources(query);
    },
    {
      query: t.Object({
        type: t.Optional(t.Literal("http")),
        limit: t.Optional(
          t.Numeric({
            minimum: 1,
            maximum: 100,
            multipleOf: 1,
          }),
        ),
        offset: t.Optional(
          t.Numeric({
            minimum: 0,
            multipleOf: 1,
          }),
        ),
        appId: t.Optional(Uuid),
        payTo: t.Optional(t.String({ maxLength: 256 })),
        scheme: t.Optional(t.String({ maxLength: 32 })),
        network: t.Optional(t.String({ maxLength: 64 })),
        extensions: t.Optional(t.String({ maxLength: 64 })),
      }),
      response: {
        200: "x402DiscoveryResources",
      },
      detail: {
        operationId: "x402.discovery.resources",
        security: [],
        tags: ["x402"],
        summary: "Discover recently paid x402 HTTP resources",
      },
    },
  );
