import {
  eq,
  and,
  desc,
  arrayContains,
  isNull,
  count,
  ilike,
  or,
  isNotNull,
} from "drizzle-orm";
import {
  paginate,
  searchPattern,
  type WithPageInput,
  type PageInput,
} from "../shared/pagination";
import { webhook, webhookDelivery } from "../db/schema";
import { SystemWebhookCategories, WebhookCategory } from "../shared/constants";
import { AppError } from "../shared/errors";
import { common } from "../shared/common";
import { crypt } from "../shared/crypt";
import { db } from "../db";

const ownedBy = (appId: string | null) => {
  return appId === null ? isNull(webhook.appId) : eq(webhook.appId, appId);
};

export class WebhookService {
  // system webhooks (no app) take only system categories, and app webhooks never do
  private assertCategories = (
    appId: string | null,
    categories: WebhookCategory[],
  ) => {
    const system = categories.filter((c) =>
      SystemWebhookCategories.includes(c),
    );

    if (appId === null && system.length !== categories.length) {
      throw new AppError(
        `A system webhook only takes ${SystemWebhookCategories.join(", ")}`,
      );
    }

    if (appId !== null && system.length) {
      throw new AppError(
        `${system.join(", ")} is only for system webhooks, set up with the root key`,
      );
    }
  };

  createWebhook = async (
    input: Omit<
      typeof webhook.$inferInsert,
      "signingKey" | "signingKeyHint" | "deletedAt"
    >,
  ) => {
    this.assertCategories(input.appId ?? null, input.categories);

    const { secret, secretHint } = common.generateSecret("whsec_");
    const [row] = await db
      .insert(webhook)
      .values({
        ...input,
        signingKey: crypt.encrypt(secret),
        signingKeyHint: secretHint,
      })
      .returning();

    return { ...row, signingKey: secret };
  };

  updateWebhook = async (
    appId: string | null,
    webhookId: string,
    input: Partial<
      Pick<
        typeof webhook.$inferInsert,
        | "url"
        | "label"
        | "categories"
        | "maxRetries"
        | "retryIntervalInSeconds"
        | "timeoutInSeconds"
      >
    >,
  ) => {
    if (input.categories) this.assertCategories(appId, input.categories);

    const [row] = await db
      .update(webhook)
      .set(input)
      .where(
        and(
          ownedBy(appId),
          eq(webhook.id, webhookId),
          isNull(webhook.deletedAt),
        ),
      )
      .returning();

    return row;
  };

  getWebhook = async (appId: string | null, webhookId: string) => {
    return db.query.webhook.findFirst({
      where: and(
        ownedBy(appId),
        eq(webhook.id, webhookId),
        isNull(webhook.deletedAt),
      ),
    });
  };

  getWebhooks = async (
    input: WithPageInput<{
      appId?: string;
      system?: boolean;
      q?: string;
    }>,
  ) => {
    const pattern = input.q ? searchPattern(input.q) : undefined;
    const where = and(
      pattern
        ? or(ilike(webhook.label, pattern), ilike(webhook.url, pattern))
        : undefined,
      input.system
        ? isNull(webhook.appId)
        : input.appId
          ? eq(webhook.appId, input.appId)
          : isNotNull(webhook.appId),
      isNull(webhook.deletedAt),
    );

    return paginate(
      input,
      (limit, offset) => {
        return db.query.webhook.findMany({
          where,
          orderBy: desc(webhook.createdAt),
          limit,
          offset,
        });
      },
      async () => {
        const [row] = await db
          .select({ value: count() })
          .from(webhook)
          .where(where);

        return row.value;
      },
    );
  };

  getWebhooksByCategory = async (
    appId: string | null,
    category: WebhookCategory,
  ) => {
    return db.query.webhook.findMany({
      where: and(
        ownedBy(appId),
        isNull(webhook.deletedAt),
        arrayContains(webhook.categories, [category]),
      ),
      orderBy: desc(webhook.createdAt),
    });
  };

  getWebhookDeliveries = async (
    appId: string | null,
    webhookId: string,
    input: PageInput = {},
  ) => {
    const webhook_ = await this.getWebhook(appId, webhookId);
    if (!webhook_) {
      return null;
    }

    const where = eq(webhookDelivery.webhookId, webhookId);

    return paginate(
      input,
      (limit, offset) => {
        return db
          .select()
          .from(webhookDelivery)
          .where(where)
          .limit(limit)
          .offset(offset)
          .orderBy(desc(webhookDelivery.createdAt));
      },
      async () => {
        const [row] = await db
          .select({ value: count() })
          .from(webhookDelivery)
          .where(where);

        return row.value;
      },
    );
  };

  deleteWebhook = async (appId: string | null, webhookId: string) => {
    const [row] = await db
      .update(webhook)
      .set({ deletedAt: new Date() })
      .where(
        and(
          ownedBy(appId),
          eq(webhook.id, webhookId),
          isNull(webhook.deletedAt),
        ),
      )
      .returning();

    return row;
  };

  createWebhookDelivery = async (
    input: typeof webhookDelivery.$inferInsert,
  ) => {
    const [row] = await db
      .insert(webhookDelivery)
      .values(input)
      .onConflictDoNothing()
      .returning({ id: webhookDelivery.id });

    return row;
  };

  completeWebhookDelivery = async (
    webhookDeliveryId: string,
    input: Partial<typeof webhookDelivery.$inferInsert>,
  ) => {
    await db
      .update(webhookDelivery)
      .set(input)
      .where(eq(webhookDelivery.id, webhookDeliveryId));
  };
}
