import { sql as drizzleSql } from "drizzle-orm";
import { common } from "../shared/common";
import { db } from "../db";

type ResourceMetrics = {
  id: string;
  url: string;
  description: string | null;
  mimeType: string | null;
  serviceName: string | null;
  tags: string[] | null;
  iconUrl: string | null;
  accepts: unknown[];
  extensions: Record<string, unknown>;
  createdAt: Date;
  lastSettledAt: Date;
  l24HoursTotalCalls: number;
  l24HoursUniquePayers: number;
  l7DaysTotalCalls: number;
  l7DaysUniquePayers: number;
  l30DaysTotalCalls: number;
  l30DaysUniquePayers: number;
  l30DaysReturningPayers: number;
  l30DaysVolumeUsd: string;
  lastCalledAt: Date;
};

export class X402DiscoveryService {
  getResources = async (input: {
    limit?: number;
    offset?: number;
    appId?: string;
    payTo?: string;
    scheme?: string;
    network?: string;
    extensions?: string;
  }) => {
    const limit = input.limit ?? 20;
    const offset = input.offset ?? 0;

    const accepts = (field: string, value: string) => {
      return drizzleSql`resource.accepts @> ${JSON.stringify([{ [field]: value }])}::jsonb`;
    };

    const filters = [
      drizzleSql`resource.last_settled_at >= now() - interval '30 days'`,
      input.appId ? drizzleSql`resource.app_id = ${input.appId}` : undefined,
      input.payTo ? accepts("payTo", input.payTo) : undefined,
      input.scheme ? accepts("scheme", input.scheme) : undefined,
      input.network ? accepts("network", input.network) : undefined,
      input.extensions
        ? drizzleSql`resource.extensions ? ${input.extensions}`
        : undefined,
    ].filter((filter) => filter !== undefined);

    const where = drizzleSql.join(filters, drizzleSql` AND `);

    const [page, total] = await Promise.all([
      db.execute(drizzleSql`
        WITH recent AS (
          SELECT
            transfer.x402_resource_id AS resource_id,
            lower(transfer.x402_payer) AS payer,
            transfer.x402_settled_at AS settled_at,
            quote.target_usd_amount AS volume_usd
          FROM kite_transfer transfer
          INNER JOIN kite_quote quote ON quote.id = transfer.quote_id
          WHERE transfer.x402_resource_id IS NOT NULL
            AND transfer.x402_settled_at >= now() - interval '30 days'
        ),
        payer_days AS (
          SELECT resource_id, payer, count(DISTINCT date_trunc('day', settled_at)) AS days
          FROM recent
          WHERE payer IS NOT NULL
          GROUP BY resource_id, payer
        ),
        metrics AS (
          SELECT
            recent.resource_id,
            count(*) FILTER (WHERE settled_at >= now() - interval '24 hours')::int AS l24_hours_total_calls,
            count(DISTINCT payer) FILTER (WHERE settled_at >= now() - interval '24 hours')::int AS l24_hours_unique_payers,
            count(*) FILTER (WHERE settled_at >= now() - interval '7 days')::int AS l7_days_total_calls,
            count(DISTINCT payer) FILTER (WHERE settled_at >= now() - interval '7 days')::int AS l7_days_unique_payers,
            count(*)::int AS l30_days_total_calls,
            count(DISTINCT payer)::int AS l30_days_unique_payers,
            round(coalesce(sum(volume_usd), 0)::numeric, 2)::text AS l30_days_volume_usd,
            max(settled_at) AS last_called_at
          FROM recent
          GROUP BY recent.resource_id
        ),
        returning_payers AS (
          SELECT resource_id, count(*)::int AS l30_days_returning_payers
          FROM payer_days
          WHERE days >= 2
          GROUP BY resource_id
        )
        SELECT
          resource.id,
          resource.url,
          resource.description,
          resource.mime_type AS "mimeType",
          resource.service_name AS "serviceName",
          resource.tags,
          resource.icon_url AS "iconUrl",
          resource.accepts,
          resource.extensions,
          resource.created_at AS "createdAt",
          resource.last_settled_at AS "lastSettledAt",
          metrics.l24_hours_total_calls AS "l24HoursTotalCalls",
          metrics.l24_hours_unique_payers AS "l24HoursUniquePayers",
          metrics.l7_days_total_calls AS "l7DaysTotalCalls",
          metrics.l7_days_unique_payers AS "l7DaysUniquePayers",
          metrics.l30_days_total_calls AS "l30DaysTotalCalls",
          metrics.l30_days_unique_payers AS "l30DaysUniquePayers",
          coalesce(returning_payers.l30_days_returning_payers, 0)::int AS "l30DaysReturningPayers",
          metrics.l30_days_volume_usd AS "l30DaysVolumeUsd",
          metrics.last_called_at AS "lastCalledAt"
        FROM kite_x402_resource resource
        INNER JOIN metrics ON metrics.resource_id = resource.id
        LEFT JOIN returning_payers ON returning_payers.resource_id = resource.id
        WHERE ${where}
        ORDER BY metrics.l30_days_unique_payers DESC,
          metrics.l30_days_total_calls DESC,
          resource.last_settled_at DESC
        LIMIT ${limit} OFFSET ${offset}
      `),
      db
        .execute(
          drizzleSql`SELECT count(*)::int AS total FROM kite_x402_resource resource WHERE ${where}`,
        )
        .then((rows) => (rows as unknown as { total: number }[])[0].total),
    ]);

    const rows = page as unknown as ResourceMetrics[];

    return {
      x402Version: 2 as const,
      items: rows.map((row) => ({
        resource: row.url,
        type: "http" as const,
        x402Version: 2 as const,
        ...(row.description ? { description: row.description } : {}),
        ...(row.mimeType ? { mimeType: row.mimeType } : {}),
        ...(row.serviceName ? { serviceName: row.serviceName } : {}),
        ...(row.tags ? { tags: row.tags } : {}),
        ...(row.iconUrl ? { iconUrl: row.iconUrl } : {}),
        accepts: row.accepts.map(common.withoutKite),
        extensions: row.extensions,
        lastUpdated: row.lastSettledAt,
        quality: {
          l24HoursTotalCalls: row.l24HoursTotalCalls,
          l24HoursUniquePayers: row.l24HoursUniquePayers,
          l7DaysTotalCalls: row.l7DaysTotalCalls,
          l7DaysUniquePayers: row.l7DaysUniquePayers,
          l30DaysTotalCalls: row.l30DaysTotalCalls,
          l30DaysUniquePayers: row.l30DaysUniquePayers,
          l30DaysReturningPayers: row.l30DaysReturningPayers,
          l30DaysVolumeUsd: row.l30DaysVolumeUsd,
          listedAt: row.createdAt,
          lastCalledAt: row.lastCalledAt,
        },
      })),
      pagination: {
        limit,
        offset,
        total,
      },
    };
  };
}
