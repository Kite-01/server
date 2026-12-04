import { ApiKeyScope, WebhookCategory } from "../../shared/constants";
import { UuidIdParams, PageQuery } from "../schema";
import { WebhookService } from "../../services/Webhook.service";
import { HttpError } from "../../shared/errors";
import { models } from "../models";
import { Elysia } from "elysia";
import { Scope } from "../middlewares/scope";
import { Auth } from "../middlewares/auth";
import { t } from "../schema";

const webhookService = new WebhookService();

const WebhookBody = t.Object({
  url: t.String({
    format: "uri",
    pattern: "^https?://",
    maxLength: 2048,
  }),
  label: t.String({
    minLength: 1,
    maxLength: 120,
  }),
  categories: t.Array(t.Enum(WebhookCategory), {
    minItems: 1,
    uniqueItems: true,
  }),
  maxRetries: t.Optional(
    t.Integer({
      minimum: 0,
      maximum: 20,
    }),
  ),
  retryIntervalInSeconds: t.Optional(
    t.Integer({
      minimum: 1,
      maximum: 86400,
    }),
  ),
  timeoutInSeconds: t.Optional(
    t.Integer({
      minimum: 1,
      maximum: 120,
    }),
  ),
});

const withoutSigningKey = <T extends { signingKey: string }>({
  signingKey: _signingKey,
  ...rest
}: T) => rest;

export const webhookRoutes = new Elysia({ name: "WebhooksRoute" })
  .use(Auth.plugin)
  .use(models)
  .post(
    "/webhooks",
    async ({ actor, body, set }) => {
      const created = await webhookService.createWebhook({
        ...body,
        appId: Auth.requireAppId(actor),
      });

      set.status = 201;
      return created;
    },
    {
      parse: "json",
      body: WebhookBody,
      response: {
        201: "CreatedWebhook",
      },
      beforeHandle: Auth.access({ scope: ApiKeyScope.WebhookWrite }),
      detail: {
        operationId: "webhooks.create",
        tags: ["Webhooks"],
        summary: "Create a webhook",
      },
    },
  )
  .get(
    "/webhooks",
    async ({ actor, query }) => {
      const page = await webhookService.getWebhooks({
        ...query,
        appId: actor.appId,
      });

      return {
        ...page,
        data: page.data.map(withoutSigningKey),
      };
    },
    {
      query: t.Object({
        q: t.Optional(t.String({ maxLength: 100 })),
        ...PageQuery,
      }),
      response: {
        200: "WebhookPage",
      },
      beforeHandle: Auth.access({ scope: ApiKeyScope.WebhookRead }),
      detail: {
        operationId: "webhooks.list",
        tags: ["Webhooks"],
        summary: "List webhooks",
      },
    },
  )
  .get(
    "/webhooks/system",
    async ({ query }) => {
      const page = await webhookService.getWebhooks({ ...query, system: true });
      return { ...page, data: page.data.map(withoutSigningKey) };
    },
    {
      query: t.Object({
        q: t.Optional(t.String({ maxLength: 100 })),
        ...PageQuery,
      }),
      response: {
        200: "WebhookPage",
      },
      beforeHandle: Auth.access({ root: true }),
      detail: {
        operationId: "webhooks.listSystem",
        security: [{ rootKey: [] }],
        tags: ["Webhooks"],
        summary: "List system webhooks",
        description:
          "System webhooks belong to no app and hear about the whole server, such as Chain events. They only take system categories.",
      },
    },
  )
  .post(
    "/webhooks/system",
    async ({ body, set }) => {
      const created = await webhookService.createWebhook({
        ...body,
        appId: null,
      });

      set.status = 201;
      return created;
    },
    {
      parse: "json",
      body: WebhookBody,
      response: {
        201: "CreatedWebhook",
      },
      beforeHandle: Auth.access({ root: true }),
      detail: {
        operationId: "webhooks.createSystem",
        security: [{ rootKey: [] }],
        tags: ["Webhooks"],
        summary: "Create a system webhook",
      },
    },
  )
  .patch(
    "/webhooks/system/:id",
    async ({ params, body }) => {
      const webhook = await webhookService.updateWebhook(null, params.id, body);

      if (!webhook) throw new HttpError(404, "NotFound", "Webhook not found");
      return withoutSigningKey(webhook);
    },
    {
      params: UuidIdParams,
      parse: "json",
      body: t.Partial(WebhookBody),
      response: {
        200: "Webhook",
      },
      beforeHandle: Auth.access({ root: true }),
      detail: {
        operationId: "webhooks.updateSystem",
        security: [{ rootKey: [] }],
        tags: ["Webhooks"],
        summary: "Update a system webhook",
      },
    },
  )
  .delete(
    "/webhooks/system/:id",
    async ({ params }) => {
      const webhook = await webhookService.deleteWebhook(null, params.id);

      if (!webhook) throw new HttpError(404, "NotFound", "Webhook not found");
      return withoutSigningKey(webhook);
    },
    {
      params: UuidIdParams,
      response: {
        200: "Webhook",
      },
      beforeHandle: Auth.access({ root: true }),
      detail: {
        operationId: "webhooks.deleteSystem",
        security: [{ rootKey: [] }],
        tags: ["Webhooks"],
        summary: "Delete a system webhook",
      },
    },
  )
  .get(
    "/webhooks/system/:id/deliveries",
    async ({ params, query }) => {
      const deliveries = await webhookService.getWebhookDeliveries(
        null,
        params.id,
        query,
      );

      if (!deliveries)
        throw new HttpError(404, "NotFound", "Webhook not found");

      return deliveries;
    },
    {
      params: UuidIdParams,
      query: t.Object(PageQuery),
      response: {
        200: "WebhookDeliveryPage",
      },
      beforeHandle: Auth.access({ root: true }),
      detail: {
        operationId: "webhooks.listSystemDeliveries",
        security: [{ rootKey: [] }],
        tags: ["Webhooks"],
        summary: "List a system webhook's delivery attempts",
      },
    },
  )
  .get(
    "/webhooks/:id/deliveries",
    async ({ actor, params, query }) => {
      const appId = await Scope.appFor(actor, "webhook", params.id);
      const deliveries = await webhookService.getWebhookDeliveries(
        appId,
        params.id,
        query,
      );

      if (!deliveries)
        throw new HttpError(404, "NotFound", "Webhook not found");

      return deliveries;
    },
    {
      params: UuidIdParams,
      query: t.Object(PageQuery),
      response: {
        200: "WebhookDeliveryPage",
      },
      beforeHandle: Auth.access({ scope: ApiKeyScope.WebhookRead }),
      detail: {
        operationId: "webhooks.listDeliveries",
        tags: ["Webhooks"],
        summary: "List a webhook's delivery attempts",
      },
    },
  )
  .delete(
    "/webhooks/:id",
    async ({ actor, params }) => {
      const appId = await Scope.appFor(actor, "webhook", params.id);
      const webhook = await webhookService.deleteWebhook(appId, params.id);

      if (!webhook) throw new HttpError(404, "NotFound", "Webhook not found");
      return withoutSigningKey(webhook);
    },
    {
      params: UuidIdParams,
      response: {
        200: "Webhook",
      },
      beforeHandle: Auth.access({ scope: ApiKeyScope.WebhookDelete }),
      detail: {
        operationId: "webhooks.delete",
        tags: ["Webhooks"],
        summary: "Delete a webhook",
      },
    },
  );
