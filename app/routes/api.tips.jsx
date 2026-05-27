import { data } from '@remix-run/node';
import { shopify } from '../shopify.server.js';

const ORDERS_TIPS_GQL = `
  query OrdersTips($query: String!, $cursor: String) {
    orders(first: 250, query: $query, sortKey: CREATED_AT, after: $cursor) {
      pageInfo { hasNextPage endCursor }
      nodes {
        createdAt
        totalTipReceivedSet { shopMoney { amount currencyCode } }
        totalPriceSet { shopMoney { amount currencyCode } }
      }
    }
  }
`;

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function isIsoDate(value) {
  // Accept strict YYYY-MM-DD only; no UTC parsing to avoid off-by-one issues
  return Boolean(value) && ISO_DATE_RE.test(value);
}

function addDaysLocal(dateStr, delta) {
  // Build using local time to avoid UTC day shifts
  const [y, m, d] = (dateStr || '').split('-').map(Number);
  if (!y || !m || !d) return dateStr;
  const dt = new Date(y, m - 1, d, 0, 0, 0, 0); // local midnight
  dt.setDate(dt.getDate() + delta);
  const yy = dt.getFullYear();
  const mm = String(dt.getMonth() + 1).padStart(2, '0');
  const dd = String(dt.getDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

function exclusiveEndDate(start, end) {
  if (!end) return end;
  if (start && start === end) return addDaysLocal(end, 1);
  return end;
}

function clientFromSession(shop, session) {
  const domain = shop.replace(/^https?:\/\//,'').replace(/\/$/,'');
  const token = session?.accessToken || session?.access_token;
  if (!token) throw new Error('Session missing accessToken');
  const apiVersion = '2025-07';
  return {
    async request(query, { variables } = {}) {
      const resp = await fetch(`https://${domain}/admin/api/${apiVersion}/graphql.json`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Shopify-Access-Token': token,
        },
        body: JSON.stringify({ query, variables }),
      });
      if (!resp.ok) {
        throw new Error(`Admin API HTTP ${resp.status}`);
      }
      return await resp.json();
    }
  };
}

function getShopFromRequest(request) {
  const url = new URL(request.url);
  const headerShop = request.headers.get('x-shopify-shop-domain') || request.headers.get('x-shop-domain');
  const qpShop = url.searchParams.get('shop');
  const envShop = process.env.SHOP;
  const shop = (headerShop || qpShop || envShop || '').replace(/^https?:\/\//,'').replace(/\/$/,'');
  return shop;
}

function getLocationIdFromRequest(request, url) {
  const qpLocationId = url.searchParams.get('locationId');
  if (qpLocationId) return qpLocationId;
  const headerKeys = [
    'x-shopify-pos-location-id',
    'x-shopify-pos-location',
    'x-shopify-location-id',
  ];
  for (const key of headerKeys) {
    const val = request.headers.get(key);
    if (val) return val;
  }
  return null;
}

async function getAdminClient(request) {
  const shop = getShopFromRequest(request);
  if (!shop) {
    return data({ error: 'Missing shop. Send X-Shopify-Shop-Domain header or ?shop=...' }, { status: 400 });
  }

  // Always try to use an existing OFFLINE session for the shop.
  try {
    const sessions = await shopify.sessionStorage.findSessionsByShop(shop);
    const offline = (sessions || []).find(s => s.isOnline === false) || (sessions || [])[0];
    if (!offline) {
      return data({ error: `No offline session for ${shop}. Open the app root once to install/approve.` }, { status: 401 });
    }
    return clientFromSession(shop, offline);
  } catch (e) {
    return data({ error: e?.message || String(e) }, { status: 500 });
  }
}

async function runAdminGraphQL(client, query, variables) {
  if (client && typeof client.request === 'function') {
    const json = await client.request(query, { variables });
    const gqlErrors = Array.isArray(json?.errors) ? json.errors : null;
    if (gqlErrors?.length) {
      const message = gqlErrors.map(e => e?.message || JSON.stringify(e)).join('; ');
      throw new Error(`Admin API GraphQL error: ${message}`);
    }
    return json?.data;
  }
  throw new Error('Unsupported admin client shape (no request)');
}

export async function loader({ request }) {
  try {
    const url = new URL(request.url);
    const rawQ = url.searchParams.get('q');
    const mock = url.searchParams.get('mock');
    const sourceName = url.searchParams.get('source') || 'pos';
    const useProcessed = url.searchParams.get('useProcessedAt') === '1' || url.searchParams.get('useProcessedAt') === 'true';
    const start = url.searchParams.get('start');     // YYYY-MM-DD
    const end   = url.searchParams.get('end');       // YYYY-MM-DD (exclusive)
    const locationId = getLocationIdFromRequest(request, url);
    const currency = url.searchParams.get('currency') || 'EUR';

    if (!start || !end) {
      return data({ error: 'Missing required start or end date (YYYY-MM-DD)' }, { status: 400 });
    }

    if (!isIsoDate(start) || !isIsoDate(end)) {
      return data({ error: 'Invalid date format. Use YYYY-MM-DD.' }, { status: 400 });
    }

    if (start && end && start > end) {
      return data({ error: '`end` must be on or after `start`' }, { status: 400 });
    }

    if (!rawQ && !locationId) {
      return data({ error: 'Missing POS location. Pass ?locationId=... or send X-Shopify-POS-Location-Id header (or provide a full q= search string).' }, { status: 400 });
    }

    const exclusiveEnd = exclusiveEndDate(start, end);

    if (mock === '1') {
      return data({
        source: 'orders',
        tips: 42.75,
        total_sales: 0,
        orders_count: 3,
        tip_currency: 'EUR',
        sales_currency: 'EUR',
        start,
        end: exclusiveEnd,
        requestedEnd: end,
        locationId: locationId || '105265824119',
        note: 'Mock response (remove mock=1 to query live Admin API)'
      });
    }

    const timeField = useProcessed ? 'processed_at' : 'created_at';

    const builtParts = [
      start ? `${timeField}:>=${start}` : null,
      exclusiveEnd ? `${timeField}:<${exclusiveEnd}` : null,
      sourceName ? `source_name:${sourceName}` : null,
      'financial_status:paid',
      '-is:test',
      '-cancelled_at:*',
      locationId ? `location_id:${locationId}` : null,
    ].filter(Boolean);

    const q = rawQ || builtParts.join(' ');

    const admin = await getAdminClient(request);
    if (admin instanceof Response) return admin; // early JSON error

    let cursor = null;
    let hasNext = true;
    let tips = 0;
    let sales = 0;
    let tipCurrency = currency;
    let salesCurrency = currency;
    let orderCount = 0;

    while (hasNext) {
      const dataPayload = await runAdminGraphQL(admin, ORDERS_TIPS_GQL, { query: q, cursor });
      const page = dataPayload?.orders;
      if (!page) return data({ error: 'No orders payload' }, { status: 400 });

      for (const o of page.nodes || []) {
        const amt = Number(o?.totalTipReceivedSet?.shopMoney?.amount || 0);
        const saleAmt = Number(o?.totalPriceSet?.shopMoney?.amount || 0);
        tips += amt;
        tipCurrency = o?.totalTipReceivedSet?.shopMoney?.currencyCode || tipCurrency;
        sales += saleAmt;
        salesCurrency = o?.totalPriceSet?.shopMoney?.currencyCode || salesCurrency;
        orderCount += 1;
      }

      hasNext = page.pageInfo?.hasNextPage;
      cursor  = page.pageInfo?.endCursor || null;
    }

    return data({
      source: 'orders',
      tips,
      total_sales: sales,
      orders_count: orderCount,
      tip_currency: tipCurrency || currency,
      sales_currency: salesCurrency || currency,
      start,
      end: exclusiveEnd,
      requestedEnd: end,
      locationId,
    });
  } catch (e) {
    if (e instanceof Response) return e; // allow Remix/Auth redirect
    const msg = (e && typeof e === 'object' && 'message' in e) ? e.message : String(e);
    return data({ error: msg }, { status: 500 });
  }
}
