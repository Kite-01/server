import { WebhookCategory } from "../../shared/constants";
import { SystemService } from "../../services/System.service";
import { EventService } from "../../services/Event.service";
import { StatsService } from "../../services/Stats.service";
import { PageQuery } from "../schema";
import { models } from "../models";
import { Elysia } from "elysia";
import { Auth } from "../middlewares/auth";
import { t } from "../schema";

const systemService = new SystemService();
const statsService = new StatsService();
const eventService = new EventService();

export const overviewRoutes = new Elysia({
  name: "OverviewRoute",
  prefix: "/overview",
})
  .use(Auth.plugin)
  .use(models)
  .onBeforeHandle(Auth.access({ root: true }))
  .get(
    "/info",
    async ({ actor }) => ({
      ...(await systemService.getInfo()),
      demo: actor.kind === "root" && !!actor.demo,
    }),
    {
      response: {
        200: "SystemInfo",
      },
      detail: {
        operationId: "overview.info",
        security: [{ rootKey: [] }],
        tags: ["Overview"],
        summary: "Service version & operator address",
      },
    },
  )
  .get("/gas", () => systemService.getGas(), {
    response: {
      200: "OperatorGasList",
    },
    detail: {
      operationId: "overview.gas",
      security: [{ rootKey: [] }],
      tags: ["Overview"],
      summary: "The operator's gas on each chain",
      description:
        "`low` is true when the operator pays its own gas on a chain (no gas sponsor, or not EVM) and has too little left for a few more settlements.",
    },
  })
  .get(
    "/stats",
    ({ actor, query }) => {
      return statsService.getStats({
        appId: actor.appId,
        from: new Date(query.from),
        to: new Date(query.to),
        timeZone: query.timeZone,
        rank: query.rank,
      });
    },
    {
      query: t.Object({
        from: t.String({
          format: "date-time",
        }),
        to: t.String({
          format: "date-time",
        }),
        timeZone: t.Optional(
          t.String({
            maxLength: 64,
          }),
        ),
        rank: t.Optional(t.Union([t.Literal("volume"), t.Literal("value")])),
      }),
      response: {
        200: "Stats",
      },
      detail: {
        operationId: "overview.stats",
        security: [{ rootKey: [] }],
        tags: ["Overview"],
        summary: "Basic dashboard statistics",
      },
    },
  )
  .get(
    "/events",
    ({ actor, query }) => {
      return eventService.getEvents({
        ...query,
        appId: actor.appId,
        system: query.system && actor.kind === "root" && !actor.appId,
      });
    },
    {
      query: t.Object({
        category: t.Optional(t.Enum(WebhookCategory)),
        system: t.Optional(t.Boolean()),
        ...PageQuery,
      }),
      response: {
        200: "EventPage",
      },
      detail: {
        operationId: "overview.events",
        security: [{ rootKey: [] }],
        tags: ["Overview"],
        summary: "Recent events",
      },
    },
  );
