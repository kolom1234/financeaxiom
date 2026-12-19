import type { CommercialStatus, FeedItemPayload } from "@ofp/shared";
import type { Env, KeyIndicatorCard, SeriesObservation } from "../types";
import { escapeLikePattern, withDb, type PgClient } from "./db";
import type { FeedCursor } from "./cursor";
import { resolveOpenSourceUrl } from "./links";

type AnyRow = Record<string, unknown>;

export type FeedTab = "breaking" | "filings" | "macro" | "newsindex";
export type FeedRegion = "US" | "EU" | "GLOBAL";

function tabFilter(tab: FeedTab): string {
  switch (tab) {
    case "breaking":
      return "ci.is_breaking = true";
    case "filings":
      return "ci.item_type in ('sec_filing','fact_flash')";
    case "macro":
      return "ci.item_type = 'macro_update'";
    case "newsindex":
      return "ci.item_type = 'gdelt_link'";
  }
}

function toIso(value: unknown): string {
  return value instanceof Date ? value.toISOString() : new Date(String(value)).toISOString();
}

function asNullableString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function asCommercialStatus(value: unknown): CommercialStatus {
  return value === "allowed" || value === "disallowed" ? value : "conditional";
}

async function loadEntitiesForItems(
  client: PgClient,
  itemIds: string[]
): Promise<Map<string, FeedItemPayload["entities"]>> {
  const entityMap = new Map<string, FeedItemPayload["entities"]>();
  if (itemIds.length === 0) {
    return entityMap;
  }
  const rows = await client.query(
    `
      select cie.item_id, e.slug, e.name, e.primary_ticker
      from content_item_entities cie
      join entities e on e.entity_id = cie.entity_id
      where cie.item_id = any($1::uuid[])
      order by e.name asc
    `,
    [itemIds]
  );
  for (const row of rows.rows as AnyRow[]) {
    const itemId = String(row.item_id);
    const current = entityMap.get(itemId) ?? [];
    current.push({
      slug: String(row.slug),
      name: String(row.name),
      primary_ticker: asNullableString(row.primary_ticker) ?? undefined
    });
    entityMap.set(itemId, current);
  }
  return entityMap;
}

function mapFeedRow(row: AnyRow, entities: FeedItemPayload["entities"]): FeedItemPayload {
  const itemType = row.item_type as FeedItemPayload["item_type"];
  const headline = String(row.headline);
  return {
    item_id: String(row.item_id),
    item_type: itemType,
    event_time: toIso(row.event_time),
    headline,
    summary: asNullableString(row.summary),
    meta: (row.meta as Record<string, unknown> | null) ?? undefined,
    external_url: resolveOpenSourceUrl({
      externalUrl: asNullableString(row.external_url),
      itemType,
      headline,
      entities
    }),
    entities,
    source: {
      name: asNullableString(row.source_name) ?? "Unknown",
      policy_url: asNullableString(row.source_policy_url) ?? ""
    },
    license: {
      code: asNullableString(row.license_code) ?? "UNKNOWN",
      commercial_status: asCommercialStatus(row.commercial_status),
      attribution_text: asNullableString(row.attribution_text) ?? "",
      disclaimer_text: asNullableString(row.disclaimer_text) ?? ""
    }
  };
}

const FEED_SELECT = `
  select
    ci.item_id,
    ci.item_type,
    ci.event_time,
    ci.headline_generated as headline,
    ci.summary_generated as summary,
    ci.meta,
    ci.external_url,
    s.name as source_name,
    s.docs_url as source_policy_url,
    l.code as license_code,
    l.commercial_status,
    l.attribution_template as attribution_text,
    l.required_disclaimer as disclaimer_text
  from content_items ci
  left join sources s on s.source_id = ci.source_id
  left join licenses l on l.license_id = ci.license_id
`;

export interface FeedPage {
  items: FeedItemPayload[];
  nextCursor: FeedCursor | null;
}

/**
 * Feed page using keyset pagination on (event_time, item_id) so new items
 * arriving between requests never cause duplicates or skipped rows.
 */
export async function queryFeed(
  env: Env,
  input: { tab: FeedTab; query: string; region: FeedRegion; limit: number; cursor: FeedCursor | null; legacyOffset?: number }
): Promise<FeedPage> {
  return withDb(env, async (client) => {
    const pattern = input.query ? `%${escapeLikePattern(input.query)}%` : "";
    const result = await client.query(
      `
      ${FEED_SELECT}
      where ${tabFilter(input.tab)}
        and coalesce(l.commercial_status, 'conditional') = 'allowed'
        and ($2 = 'GLOBAL' or ci.region = $2 or ci.region = 'GLOBAL')
        and (
          $1 = ''
          or ci.headline_generated ilike $1 escape '\\'
          or ci.summary_generated ilike $1 escape '\\'
          or s.name ilike $1 escape '\\'
          or exists (
            select 1
            from content_item_entities cie_match
            join entities e_match on e_match.entity_id = cie_match.entity_id
            where cie_match.item_id = ci.item_id
              and (
                e_match.name ilike $1 escape '\\'
                or e_match.slug ilike $1 escape '\\'
                or e_match.primary_ticker ilike $1 escape '\\'
              )
          )
        )
        and ($3::timestamptz is null or (ci.event_time, ci.item_id) < ($3::timestamptz, $4::uuid))
      order by ci.event_time desc, ci.item_id desc
      limit $5 offset $6
      `,
      [pattern, input.region, input.cursor?.eventTime ?? null, input.cursor?.itemId ?? null, input.limit + 1, input.legacyOffset ?? 0]
    );

    const rows = result.rows as AnyRow[];
    const pageRows = rows.slice(0, input.limit);
    const entityMap = await loadEntitiesForItems(
      client,
      pageRows.map((row) => String(row.item_id))
    );
    const items = pageRows.map((row) => mapFeedRow(row, entityMap.get(String(row.item_id)) ?? []));
    const last = items[items.length - 1];
    return {
      items,
      nextCursor: rows.length > input.limit && last ? { eventTime: last.event_time, itemId: last.item_id } : null
    };
  });
}

/**
 * Lightweight poll used by the SSE stream: items INSERTED after `sinceIso`.
 * Polls on created_at, not event_time: event_time is the source time (GDELT
 * interval, SEC acceptance), so a newly inserted item can be older than items
 * already streamed and an event_time cursor would skip it.
 */
function toFiniteNumber(value: unknown): number | null {
  if (value === null || value === undefined) {
    return null;
  }
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function round(value: number, digits: number): number {
  return Number(value.toFixed(digits));
}

/**
 * Key indicator cards.
 * - `change`: latest minus previous observation, in series units ("pp" for % series).
 * - `yoy`: % change versus the observation nearest to exactly one year earlier
 *   (within ±7 days, so weekly/daily series match correctly). Only defined for
 *   level series; series already expressed in % (rates, YoY derivations) get null
 *   because a "% change of a percentage" is not a meaningful YoY figure.
 */
export async function queryIndicators(env: Env): Promise<KeyIndicatorCard[]> {
  return withDb(env, async (client) => {
    const result = await client.query(
      `
      select
        s.series_id,
        s.series_code,
        s.title,
        s.units,
        s.is_derived,
        src.name as source_name,
        src.docs_url as source_policy_url,
        li.code as license_code,
        li.commercial_status,
        li.attribution_template,
        li.required_disclaimer,
        recent.points,
        recent.latest_period,
        year_ago.value_num as year_ago_value
      from series s
      left join sources src on src.source_id = s.source_id
      left join licenses li on li.license_id = s.license_id
      cross join lateral (
        select array_agg(o.value_num order by o.obs_date asc) as points,
               max(o.obs_date) as latest_date,
               (array_agg(o.obs_date::text order by o.obs_date desc))[1] as latest_period
        from (
          select so.obs_date, so.value_num
          from series_observations so
          where so.series_id = s.series_id and so.value_num is not null
          order by so.obs_date desc
          limit 6
        ) o
      ) recent
      left join lateral (
        select so.value_num
        from series_observations so
        where so.series_id = s.series_id
          and so.value_num is not null
          and so.obs_date between (recent.latest_date - interval '1 year' - interval '7 days')::date
                              and (recent.latest_date - interval '1 year' + interval '7 days')::date
        order by abs(so.obs_date - (recent.latest_date - interval '1 year')::date) asc, so.obs_date asc
        limit 1
      ) year_ago on true
      where coalesce(s.raw_locked, false) = false
        and coalesce(li.commercial_status, 'conditional') = 'allowed'
        and recent.points is not null
      order by recent.latest_date desc, s.series_code asc
      limit 10
      `
    );

    return (result.rows as AnyRow[]).map((row) => {
      const points = Array.isArray(row.points)
        ? (row.points as unknown[]).map(toFiniteNumber).filter((value): value is number => value !== null)
        : [];
      const latestValue = points[points.length - 1] ?? 0;
      const previousValue = points.length > 1 ? (points[points.length - 2] ?? null) : null;
      const units = asNullableString(row.units) ?? "";
      const isPercentSeries = units.trim() === "%";
      const yearAgo = toFiniteNumber(row.year_ago_value);
      const yoy =
        !isPercentSeries && yearAgo !== null && Math.abs(yearAgo) > 0.000001
          ? round(((latestValue - yearAgo) / Math.abs(yearAgo)) * 100, 2)
          : null;
      const change = previousValue === null ? null : round(latestValue - previousValue, 4);

      return {
        series_id: String(row.series_id),
        series_code: String(row.series_code),
        title: String(row.title),
        units,
        is_derived: Boolean(row.is_derived),
        latest_value: latestValue,
        period: String(row.latest_period),
        yoy,
        change,
        change_unit: isPercentSeries ? "pp" : units,
        sparkline: points.length > 0 ? points : [latestValue],
        source: {
          name: asNullableString(row.source_name) ?? "Unknown",
          policy_url: asNullableString(row.source_policy_url) ?? ""
        },
        license: {
          code: asNullableString(row.license_code) ?? "UNKNOWN",
          commercial_status: asCommercialStatus(row.commercial_status),
          attribution_text: asNullableString(row.attribution_template) ?? "",
          disclaimer_text: asNullableString(row.required_disclaimer) ?? ""
        }
      } satisfies KeyIndicatorCard;
    });
  });
}

/** Entity with its allowed-license feed items, or null when the entity does not exist. */
export async function queryEntity(
  env: Env,
  slug: string
): Promise<{ entity: { slug: string; name: string; primary_ticker: string | null }; items: FeedItemPayload[] } | null> {
  return withDb(env, async (client) => {
    const entityResult = await client.query(`select slug, name, primary_ticker from entities where slug = $1`, [slug]);
    const entityRow = entityResult.rows[0] as AnyRow | undefined;
    if (!entityRow) {
      return null;
    }

    const itemResult = await client.query(
      `
      ${FEED_SELECT}
      join content_item_entities cie on cie.item_id = ci.item_id
      join entities e on e.entity_id = cie.entity_id
      where e.slug = $1
        and coalesce(l.commercial_status, 'conditional') = 'allowed'
      order by ci.event_time desc, ci.item_id desc
      limit 50
      `,
      [slug]
    );

    const rows = itemResult.rows as AnyRow[];
    const entityMap = await loadEntitiesForItems(
      client,
      rows.map((row) => String(row.item_id))
    );
    return {
      entity: {
        slug: String(entityRow.slug),
        name: String(entityRow.name),
        primary_ticker: asNullableString(entityRow.primary_ticker)
      },
      items: rows.map((row) => mapFeedRow(row, entityMap.get(String(row.item_id)) ?? []))
    };
  });
}

export interface SeriesPayload {
  series_id: string;
  series_code: string;
  title: string;
  mode: "raw" | "derived";
  units: string;
  raw_locked: boolean;
  source: { name: string; policy_url: string };
  license: { code: string; commercial_status: CommercialStatus; attribution_text: string; disclaimer_text?: string };
  observations: SeriesObservation[];
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Series by UUID or public series code (e.g. US_CPI_YOY), restricted to
 * allowed licenses. Returns null when no such public series exists.
 */
export async function querySeries(
  env: Env,
  idOrCode: string,
  mode: "raw" | "derived",
  from: string | null,
  to: string | null
): Promise<SeriesPayload | null> {
  return withDb(env, async (client) => {
    const byId = UUID_PATTERN.test(idOrCode);
    const seriesResult = await client.query(
      `
      select
        s.series_id, s.series_code, s.title, s.units, s.raw_locked,
        src.name as source_name, src.docs_url as source_policy_url,
        li.code as license_code, li.commercial_status, li.attribution_template, li.required_disclaimer
      from series s
      left join sources src on src.source_id = s.source_id
      left join licenses li on li.license_id = s.license_id
      where ${byId ? "s.series_id = $1::uuid" : "s.series_code = $1"}
        and s.is_derived = $2
        and coalesce(li.commercial_status, 'conditional') = 'allowed'
      order by s.updated_at desc
      limit 1
      `,
      [idOrCode, mode === "derived"]
    );
    const row = seriesResult.rows[0] as AnyRow | undefined;
    if (!row) {
      return null;
    }

    const obsResult = await client.query(
      `
      select obs_date::text as obs_date, value_raw, value_num, source_hash
      from series_observations
      where series_id = $1
        and ($2::date is null or obs_date >= $2::date)
        and ($3::date is null or obs_date <= $3::date)
      order by obs_date asc
      limit 5000
      `,
      [row.series_id, from, to]
    );

    return {
      series_id: String(row.series_id),
      series_code: String(row.series_code),
      title: String(row.title),
      mode,
      units: asNullableString(row.units) ?? "",
      raw_locked: Boolean(row.raw_locked),
      source: {
        name: asNullableString(row.source_name) ?? "Unknown",
        policy_url: asNullableString(row.source_policy_url) ?? ""
      },
      license: {
        code: asNullableString(row.license_code) ?? "UNKNOWN",
        commercial_status: asCommercialStatus(row.commercial_status),
        attribution_text: asNullableString(row.attribution_template) ?? "",
        disclaimer_text: asNullableString(row.required_disclaimer) ?? ""
      },
      observations: (obsResult.rows as AnyRow[]).map((obs) => ({
        obs_date: String(obs.obs_date),
        value_raw: String(obs.value_raw),
        value_num: toFiniteNumber(obs.value_num),
        source_hash: asNullableString(obs.source_hash) ?? undefined
      }))
    };
  });
}

export interface FilingPayload {
  accession: string;
  cik: string | null;
  company_name: string | null;
  form_type: string | null;
  filed_at: string | null;
  accepted_at: string | null;
  sec_url: string | null;
  source: { name: string; policy_url: string };
  license: { code: string; commercial_status: CommercialStatus; attribution_text: string; disclaimer_text?: string };
}

/** Filing metadata (explicit columns only) with SEC attribution, or null if unknown. */
export async function queryFiling(env: Env, accession: string): Promise<FilingPayload | null> {
  return withDb(env, async (client) => {
    const result = await client.query(
      `
      select
        f.accession, f.cik, f.company_name, f.form_type, f.filed_at, f.accepted_at, f.sec_url,
        src.name as source_name, src.docs_url as source_policy_url,
        li.code as license_code, li.commercial_status, li.attribution_template, li.required_disclaimer
      from filings f
      left join licenses li on li.code = 'SEC_EDGAR'
      left join sources src on src.name = 'SEC EDGAR'
      where f.accession = $1
      `,
      [accession]
    );
    const row = result.rows[0] as AnyRow | undefined;
    if (!row) {
      return null;
    }
    return {
      accession: String(row.accession),
      cik: asNullableString(row.cik),
      company_name: asNullableString(row.company_name),
      form_type: asNullableString(row.form_type),
      filed_at: row.filed_at ? toIso(row.filed_at) : null,
      accepted_at: row.accepted_at ? toIso(row.accepted_at) : null,
      sec_url: asNullableString(row.sec_url),
      source: {
        name: asNullableString(row.source_name) ?? "SEC EDGAR",
        policy_url: asNullableString(row.source_policy_url) ?? "https://www.sec.gov/"
      },
      license: {
        code: asNullableString(row.license_code) ?? "SEC_EDGAR",
        commercial_status: asCommercialStatus(row.commercial_status),
        attribution_text: asNullableString(row.attribution_template) ?? "Source: SEC EDGAR (official).",
        disclaimer_text: asNullableString(row.required_disclaimer) ?? ""
      }
    };
  });
}

export async function queryLegal(env: Env): Promise<{ sources: AnyRow[]; licenses: AnyRow[] }> {
  return withDb(env, async (client) => {
    const licenses = await client.query(
      `
      select code, name, policy_url, commercial_status, attribution_template, required_disclaimer, last_reviewed_at
      from licenses
      order by code asc
      `
    );
    const sources = await client.query(
      `
      select name, homepage_url, docs_url, updated_at
      from sources
      where active = true
      order by name asc
      `
    );
    return {
      sources: sources.rows as AnyRow[],
      licenses: licenses.rows as AnyRow[]
    };
  });
}

export const RETENTION_BATCH_ROWS = 2_000;
export const RETENTION_MAX_ROWS_PER_RUN = 20_000;

/**
 * Retention: deletes ephemeral index items, oldest first, in small batches
 * (each its own short statement) and at most RETENTION_MAX_ROWS_PER_RUN rows
 * per run, so a large backlog is worked off over several daily runs instead of
 * one long delete that loads the database.
 */
export async function applyRetention(
  env: Env,
  input: { gdeltDays: number; batchRows?: number; maxRowsPerRun?: number }
): Promise<{ gdelt_items: number; more: boolean }> {
  const batchRows = input.batchRows ?? RETENTION_BATCH_ROWS;
  const maxRows = input.maxRowsPerRun ?? RETENTION_MAX_ROWS_PER_RUN;
  return withDb(env, async (client) => {
    let removed = 0;
    while (removed < maxRows) {
      const limit = Math.min(batchRows, maxRows - removed);
      const result = await client.query(
        `delete from content_items where item_id in (
           select item_id from content_items
           where item_type = 'gdelt_link' and event_time < now() - make_interval(days => $1)
           order by event_time limit $2)`,
        [input.gdeltDays, limit]
      );
      const deleted = result.rowCount ?? 0;
      removed += deleted;
      if (deleted < limit) {
        return { gdelt_items: removed, more: false };
      }
    }
    return { gdelt_items: removed, more: true };
  });
}
