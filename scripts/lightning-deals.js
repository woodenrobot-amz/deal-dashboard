const { requestKeepa } = require("./keepa-request");

const ROOT_CATEGORIES = [2617941011, 16310091, 2972638011, 228013, 3375251];
const LIMIT = 125;
const EPOCH = Date.UTC(2011, 0, 1);
const TOKEN_FLOOR = 55;
const normalizeAsin = value => String(value || "").trim().toUpperCase();

function selection(page) {
  return {
    page, domainId: 1, priceTypes: [8], includeCategories: ROOT_CATEGORIES,
    isFilterEnabled: true, minRating: 40, dateRange: 0, sortType: 1
  };
}

function expiry(value) {
  return Number.isFinite(value) && value > 0 ? EPOCH + value * 60000 : 0;
}

function apiUrl(endpoint, key, params) {
  const url = new URL("https://api.keepa.com/" + endpoint);
  url.searchParams.set("key", key);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, String(v));
  return url.toString();
}

function activeDiscovery(row, now) {
  return ROOT_CATEGORIES.includes(Number(row.rootCat)) &&
    Number(row.current?.[8]) > 0 && expiry(row.lightningEnd) > now &&
    /^[A-Z0-9]{10}$/.test(normalizeAsin(row.asin));
}

// One category-filtered query, paging only as necessary. Never carry an old
// Lightning Deal into a future run through the ordinary pending ASIN pool.
async function discover(key, ignored, request = requestKeepa, now = Date.now) {
  const selected = new Map();
  let status = null;
  let found = 0;
  for (let page = 0; page < 10 && selected.size < LIMIT; page++) {
    status = await request(apiUrl("deal", key, { selection: JSON.stringify(selection(page)) }), {
      source: "discovery:lightning_deals", minimumTokens: 5 + TOKEN_FLOOR,
      previousStatus: status
    });
    const rows = status.deals?.dr;
    if (!Array.isArray(rows)) throw new Error("Keepa Deals response missing deals.dr");
    found += rows.length;
    for (const row of rows) {
      const asin = normalizeAsin(row.asin);
      if (activeDiscovery(row, now()) && !ignored.has(asin) &&
          !ignored.has(normalizeAsin(row.parentAsin))) {
        if (!selected.has(asin)) selected.set(asin, row);
        if (selected.size === LIMIT) break;
      }
    }
    if (rows.length < 150) break;
  }
  return { rows: [...selected.values()], status, found };
}

function availableOffer(rows, asin, now) {
  return rows.find(row => normalizeAsin(row.asin) === asin &&
    row.dealState === "AVAILABLE" && Number(row.dealPrice) > 0 &&
    expiry(row.startTime) > 0 && expiry(row.startTime) <= now &&
    expiry(row.endTime) > now) || null;
}

// The browsing endpoint does not expose sold-out state. Verify the exact
// offer before saving it; a regular Buy Box price is never a fallback.
async function verify(key, asin, previousStatus, request = requestKeepa, now = Date.now) {
  const status = await request(apiUrl("lightningdeal", key, { domain: 1, asin, state: "AVAILABLE" }), {
    source: "verify:lightning_deals", minimumTokens: 1 + TOKEN_FLOOR, previousStatus
  });
  if (!Array.isArray(status.lightningDeals)) throw new Error("Keepa Lightning response missing lightningDeals");
  const offer = availableOffer(status.lightningDeals, asin, now());
  return { status, offer: offer ? {
    price: Number(offer.dealPrice) / 100,
    expiresAt: new Date(expiry(offer.endTime)).toISOString(),
    lightningDealId: offer.dealId || null,
    percentClaimed: offer.percentClaimed ?? null
  } : null };
}

function isExpired(deal, now = Date.now()) {
  return Boolean(deal.lightningDeal && !(Date.parse(deal.expiresAt) > now));
}

module.exports = { ROOT_CATEGORIES, LIMIT, selection, expiry, activeDiscovery, discover, availableOffer, verify, isExpired };
