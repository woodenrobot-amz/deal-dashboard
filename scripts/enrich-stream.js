const fs = require("fs");
const { requestKeepa } = require("./keepa-request");

const KEEPA_API_KEY = process.env.KEEPA_API_KEY;
const STREAM_NAME = process.argv[2];

const ENRICH_LIMITS = {
  woodworking_core: 125,
  woodworking: 125,
  dudes_power: 125,
  dad_impulse: 125,
  dad_outdoors: 125,
  lightning_deals: 125,
  three_d_printing: 125,
  
  deals_for_dudes: 125,
  woodworking_test: 125,
  power_tools_main: 125,
  trusted_sellers: 125
};

const TOKEN_FLOOR = 55;
const MAX_DEAL_AGE_HOURS = 48;
const MIN_KEEPA_HISTORY_DAYS = 90;

const KEEPA_EPOCH_MS = Date.UTC(2011, 0, 1);

const TOP_TIER_BRANDS = new Set([
  "dewalt",
  "milwaukee",
  "makita",
  "bosch",
  "festool",
  "sawstop",
  "woodpeckers",
  "starrett",
  "bessey",
  "kreg",
  "jessem",
  "incra",
  "freud",
  "diablo",
  "whiteside",
  "amana tool",
  "wera",
  "wiha",
  "knipex",
  "titebond",
  "rubio monocoat",
  "rockler",
  "woodriver",
  "veritas",
  "lee valley",
  "anker",
  "jackery",
  "ecoflow",
  "bluetti",
  "govee",
  "bambu lab",
  "prusa",
  "creality",
  "elegoo",
  "anycubic",
  "flashforge",
  "qidi tech",
  "sunlu",
  "esun",
  "polymaker",
  "overture",
  "hatchbox",
  "micro swiss",
  "bigtreetech",
  "voron",
  "biqu"
]);

const MID_TIER_BRANDS = new Set([
  "flex",
  "ridgid",
  "ryobi",
  "metabo hpt",
  "skil",
  "jet",
  "powermatic",
  "grizzly",
  "laguna",
  "3m",
  "mirka",
  "fastcap",
  "microjig",
  "milescraft",
  "toughbuilt",
  "packout",
  "tanos",
  "klingspor",
  "fein",
  "workpro",
  "spetool",
  "ugreen",
  "baseus",
  "belkin",
  "kasa",
  "tp-link",
  "zendure",
  "goal zero",
  "deeplee",
  "sovol",
  "flsun",
  "kingroon",
  "two trees"
]);

const TOP_TIER_BRAND_BOOST = 20;
const MID_TIER_BRAND_BOOST = 8;

if (!KEEPA_API_KEY) throw new Error("Missing KEEPA_API_KEY");
if (!STREAM_NAME) throw new Error("Missing stream argument");

if (!ENRICH_LIMITS[STREAM_NAME]) {
  throw new Error(`Unknown enrichment stream: ${STREAM_NAME}`);
}

function readJson(path, fallback) {
  try {
    if (!fs.existsSync(path)) return fallback;
    return JSON.parse(fs.readFileSync(path, "utf8"));
  } catch {
    return fallback;
  }
}

function writeJson(path, data) {
  fs.mkdirSync("data", { recursive: true });
  fs.writeFileSync(path, JSON.stringify(data, null, 2));
}

function normalizeAsin(value) {
  return String(value || "").trim().toUpperCase();
}

function readIgnoredAsins() {
  const parsed = readJson("data/ignored-asins.json", { ignoredAsins: [] });

  if (Array.isArray(parsed)) {
    return new Set(parsed.map(normalizeAsin).filter(Boolean));
  }

  return new Set((parsed.ignoredAsins || []).map(normalizeAsin).filter(Boolean));
}

function readIgnoredParentAsins() {
  const parsed = readJson("data/ignored-parent-asins.json", { ignoredParentAsins: [] });

  if (Array.isArray(parsed)) {
    return new Set(parsed.map(normalizeAsin).filter(Boolean));
  }

  return new Set((parsed.ignoredParentAsins || []).map(normalizeAsin).filter(Boolean));
}

function buildProductUrl(asins) {
  return (
    `https://api.keepa.com/product?key=${KEEPA_API_KEY}` +
    `&domain=1` +
    `&asin=${asins.join(",")}` +
    `&stats=365` +
    `&rating=1` +
    `&history=1`
  );
}

function cleanText(value) {
  return String(value || "")
    .replace(/^"+|"+$/g, "")
    .replace(/""/g, '"')
    .trim()
    .toLowerCase();

}

function priceFrom(values = []) {
  const val = values.find(v => typeof v === "number" && v > 0);
  return val ? val / 100 : null;
}

function getCurrentPrice(p) {
  const c = p.stats?.current || [];
  return priceFrom([c[10], c[1], c[2], c[0]]);
}

function getAvg90(p) {
  const a = p.stats?.avg90 || [];
  return priceFrom([a[10], a[1], a[2], a[0]]);
}

function getAvg30(p) {
  const a = p.stats?.avg30 || [];
  return priceFrom([a[10], a[1], a[2], a[0]]);
}

function priceFromKeepaMin(values = []) {
  const val = values.find(
    item =>
      Array.isArray(item) &&
      typeof item[1] === "number" &&
      item[1] > 0
  );

  return val ? val[1] / 100 : null;
}

function getLow365(p) {
  const m = p.stats?.minInInterval || [];
  return priceFromKeepaMin([m[10], m[1], m[2], m[0]]);
}

function getRating(p) {
  if (typeof p.rating === "number" && p.rating > 0) return p.rating / 10;

  const r = p.stats?.current?.[16];
  return typeof r === "number" && r > 0 ? r / 10 : null;
}

function getReviewCount(p) {
  if (typeof p.reviewCount === "number" && p.reviewCount >= 0) {
    return p.reviewCount;
  }

  const r = p.stats?.current?.[17];
  return typeof r === "number" && r >= 0 ? r : null;
}

function getSalesRank(p) {
  const r = p.stats?.current?.[3];
  return typeof r === "number" && r > 0 ? r : null;
}

function getParentAsin(p) {
  return normalizeAsin(p.parentAsin || p.parentASIN || "");
}

function getKeepaCategoryIds(p) {
  return [
    ...(Array.isArray(p.categories) ? p.categories : []),
    p.categoryTree?.[0]?.catId,
    p.categoryTree?.[1]?.catId,
    p.categoryTree?.[2]?.catId,
    p.categoryTree?.[3]?.catId
  ]
    .map(value => String(value || "").trim())
    .filter(Boolean)
    .filter((value, index, arr) => arr.indexOf(value) === index);
}

function getKeepaCategoryTree(p) {
  if (!Array.isArray(p.categoryTree)) return [];

  return p.categoryTree.map(cat => ({
    id: String(cat.catId || "").trim(),
    name: String(cat.name || "").trim().toLowerCase()
  })).filter(cat => cat.id || cat.name);
}

function getVariationCount(p) {
  if (Array.isArray(p.variationCSV)) return p.variationCSV.length;

  if (typeof p.variationCSV === "string" && p.variationCSV.trim()) {
    return p.variationCSV
      .split(",")
      .map(normalizeAsin)
      .filter(Boolean).length;
  }

  if (Array.isArray(p.variations)) return p.variations.length;

  return 0;
}

function keepaMinutesToDate(value) {
  if (typeof value !== "number" || value <= 0) return null;
  return new Date(KEEPA_EPOCH_MS + value * 60 * 1000);
}

function getProductAgeDays(p) {
  const trackedSince = keepaMinutesToDate(p.trackingSince);
  if (!trackedSince) return null;

  return Math.floor(
    (Date.now() - trackedSince.getTime()) / (24 * 60 * 60 * 1000)
  );
}

function hasEnoughKeepaHistory(p) {
  const ageDays = getProductAgeDays(p);
  return ageDays !== null && ageDays >= MIN_KEEPA_HISTORY_DAYS;
}

function getImage(p) {
  if (p.imagesCSV) {
    return `https://images-na.ssl-images-amazon.com/images/I/${p.imagesCSV.split(",")[0]}`;
  }

  if (Array.isArray(p.images) && p.images.length) {
    const first = p.images[0];

    if (first.l) return `https://images-na.ssl-images-amazon.com/images/I/${first.l}`;
    if (first.m) return `https://images-na.ssl-images-amazon.com/images/I/${first.m}`;
  }

  return "";
}

function normalizeBrand(value) {
  return String(value || "")
    .trim()
    .toLowerCase();
}

function getBrandTier(brand) {
  const normalized = normalizeBrand(brand);

  if (TOP_TIER_BRANDS.has(normalized)) return "top";
  if (MID_TIER_BRANDS.has(normalized)) return "mid";

  return "off";
}

function getBrandBoost(brand) {
  const tier = getBrandTier(brand);

  if (tier === "top") return TOP_TIER_BRAND_BOOST;
  if (tier === "mid") return MID_TIER_BRAND_BOOST;

  return 0;
}

function scoreDeal(d) {
  const oldBreakdown = {
    rating: 0,
    discount: 0,
    rank: 0,
    reviews: 0,
    variationFamily: 0,
    productAge: 0,
    streamFit: 0,
    brand: 0
  };

  if (d.rating) oldBreakdown.rating += d.rating * 5;

  if (d.price && d.avg90 && d.avg90 > d.price) {
    oldBreakdown.discount += ((d.avg90 - d.price) / d.avg90) * 100 * 1.5;
  }

  if (d.rank && d.rank <= 5000) oldBreakdown.rank += 30;

  if (d.reviewCount >= 500) oldBreakdown.reviews += 5;
  if (d.reviewCount >= 1000) oldBreakdown.reviews += 5;

  if (d.variationCount >= 8) oldBreakdown.variationFamily += 3;
  if (d.variationCount >= 20) oldBreakdown.variationFamily += 5;

  if (d.productAgeDays >= 365) oldBreakdown.productAge += 3;
  if (d.productAgeDays >= 730) oldBreakdown.productAge += 5;

  if (d.category === "deals_for_dudes") {
    if (d.price >= 20 && d.price <= 150) oldBreakdown.streamFit += 5;
    if (d.reviewCount >= 2000) oldBreakdown.streamFit += 5;
  }

  oldBreakdown.brand += getBrandBoost(d.brand);

  const roundedOldBreakdown = Object.fromEntries(
    Object.entries(oldBreakdown).map(([key, value]) => [key, Math.floor(value)])
  );

  const oldTotal = Object.values(roundedOldBreakdown).reduce((sum, value) => sum + value, 0);

  const normalizedBreakdown = {
    discount: 0,   // max 25
    brand: 0,      // max 20
    demand: 0,     // max 20
    reviews: 0,    // max 15
    rating: 0,     // max 10
    priceTier: 0   // max 10
  };

  const discountPercent =
    d.price && d.avg90 && d.avg90 > d.price
      ? ((d.avg90 - d.price) / d.avg90) * 100
      : 0;

  if (discountPercent >= 40) normalizedBreakdown.discount = 25;
  else if (discountPercent >= 30) normalizedBreakdown.discount = 22;
  else if (discountPercent >= 25) normalizedBreakdown.discount = 20;
  else if (discountPercent >= 20) normalizedBreakdown.discount = 18;
  else if (discountPercent >= 15) normalizedBreakdown.discount = 14;
  else if (discountPercent >= 10) normalizedBreakdown.discount = 10;
  else if (discountPercent >= 8) normalizedBreakdown.discount = 6;

  const brandTier = getBrandTier(d.brand);
  if (brandTier === "top") normalizedBreakdown.brand = 20;
  else if (brandTier === "mid") normalizedBreakdown.brand = 12;

  if (d.rank && d.rank <= 1000) normalizedBreakdown.demand = 20;
  else if (d.rank && d.rank <= 5000) normalizedBreakdown.demand = 18;
  else if (d.rank && d.rank <= 10000) normalizedBreakdown.demand = 16;
  else if (d.rank && d.rank <= 25000) normalizedBreakdown.demand = 12;
  else if (d.rank && d.rank <= 50000) normalizedBreakdown.demand = 8;
  else if (d.rank && d.rank <= 100000) normalizedBreakdown.demand = 4;

  if (d.reviewCount >= 2000) normalizedBreakdown.reviews = 15;
  else if (d.reviewCount >= 1000) normalizedBreakdown.reviews = 13;
  else if (d.reviewCount >= 500) normalizedBreakdown.reviews = 11;
  else if (d.reviewCount >= 250) normalizedBreakdown.reviews = 8;
  else if (d.reviewCount >= 100) normalizedBreakdown.reviews = 6;
  else if (d.reviewCount >= 50) normalizedBreakdown.reviews = 3;

  if (d.rating >= 4.8) normalizedBreakdown.rating = 10;
  else if (d.rating >= 4.7) normalizedBreakdown.rating = 9;
  else if (d.rating >= 4.6) normalizedBreakdown.rating = 8;
  else if (d.rating >= 4.5) normalizedBreakdown.rating = 7;
  else if (d.rating >= 4.4) normalizedBreakdown.rating = 5;
  else if (d.rating >= 4.3) normalizedBreakdown.rating = 3;

  if (d.price >= 300) normalizedBreakdown.priceTier = 10;
  else if (d.price >= 200) normalizedBreakdown.priceTier = 8;
  else if (d.price >= 100) normalizedBreakdown.priceTier = 6;
  else if (d.price >= 50) normalizedBreakdown.priceTier = 4;
  else if (d.price >= 35) normalizedBreakdown.priceTier = 2;

  const normalizedTotal = Object.values(normalizedBreakdown).reduce(
    (sum, value) => sum + value,
    0
  );

  return {
    total: oldTotal,
    breakdown: roundedOldBreakdown,
    normalizedTotal,
    normalizedBreakdown
  };
}

function getUiCategory(streamName) {
  return String(streamName || "").toLowerCase();
}

function normalizeProduct(p, streamName) {
  const asin = normalizeAsin(p.asin);
  const parentAsin = getParentAsin(p);
  const variationCount = getVariationCount(p);
  const rank = getSalesRank(p);
  const productAgeDays = getProductAgeDays(p);

  const deal = {
    asin,
    parentAsin: parentAsin || "",
    familyKey: parentAsin || asin,
    variationCount,
    productAgeDays,
    title: cleanText(p.title),
    brand: cleanText(p.brand),
    brandTier: getBrandTier(p.brand),
    category: getUiCategory(streamName),
    keepaCategoryIds: getKeepaCategoryIds(p),
    keepaCategoryTree: getKeepaCategoryTree(p),
    sourceStream: streamName,
    sources: ["keepa"],
    price: getCurrentPrice(p),
    avg30: getAvg30(p),
    avg90: getAvg90(p),
    low365: getLow365(p),
    rating: getRating(p),
    reviewCount: getReviewCount(p),
    rank,
    img: getImage(p),
    url: asin ? `https://www.amazon.com/dp/${asin}` : "",
    keepa: asin ? `https://keepa.com/#!product/1-${asin}` : "",
    isLowAll: false,
    drop1Day: 0,
    isHot: rank !== null && rank <= 5000,
    isNameBrand: getBrandTier(p.brand) !== "off",
    updatedAt: new Date().toISOString()
  };

  deal.priceValidationWarning = deal.avg30 > 0 && deal.price > deal.avg30
    ? "Price above 30-day average" : null;
  const score = scoreDeal(deal);

  deal.dealScore = score.total;
  deal.scoreBreakdown = score.breakdown;

  deal.normalizedScore = score.normalizedTotal;
  deal.normalizedScoreBreakdown = score.normalizedBreakdown;

  return deal;
}
function mergeCategories(a, b) {
  return [...new Set(
    String(a || "")
      .split(",")
      .concat(String(b || "").split(","))
      .map(x => x.trim())
      .filter(Boolean)
  )].join(",");
}

function mergeSources(a = [], b = []) {
  return [...new Set([...(a || []), ...(b || [])].filter(Boolean))];
}

function chooseBetterDeal(existing, incoming) {
  // A still-live Lightning Deal must retain its actual promotional price.
  const existingLightning = Boolean(existing.lightningDeal && Date.parse(existing.expiresAt) > Date.now());
  const incomingLightning = Boolean(incoming.lightningDeal && Date.parse(incoming.expiresAt) > Date.now());
  if (existingLightning !== incomingLightning) return incomingLightning ? incoming : existing;
  if (existingLightning && incomingLightning) return Date.parse(incoming.updatedAt) >= Date.parse(existing.updatedAt) ? incoming : existing;

  if ((incoming.normalizedScore || 0) > (existing.normalizedScore || 0)) return incoming;
  if ((incoming.normalizedScore || 0) < (existing.normalizedScore || 0)) return existing;

  if ((incoming.dealScore || 0) > (existing.dealScore || 0)) return incoming;
  if ((incoming.dealScore || 0) < (existing.dealScore || 0)) return existing;

  if ((incoming.rank || Infinity) < (existing.rank || Infinity)) return incoming;
  if ((incoming.reviewCount || 0) > (existing.reviewCount || 0)) return incoming;
  if ((incoming.variationCount || 0) > (existing.variationCount || 0)) return incoming;

  return existing;
}

function dedupeDeals(deals) {
  const asinMap = new Map();

  for (const deal of deals) {
    if (!deal.asin) continue;

    const existing = asinMap.get(deal.asin);

    if (!existing) {
      asinMap.set(deal.asin, deal);
      continue;
    }

    const better = chooseBetterDeal(existing, deal);

    asinMap.set(deal.asin, {
      ...better,
      category: mergeCategories(existing.category, deal.category),
      sources: mergeSources(existing.sources, deal.sources),
      dealScore: better.lightningDeal ? better.dealScore : Math.max(existing.dealScore || 0, deal.dealScore || 0)
    });
  }

  const familyMap = new Map();

  for (const deal of asinMap.values()) {
    const familyKey = deal.familyKey || deal.parentAsin || deal.asin;
    const existing = familyMap.get(familyKey);

    if (!existing) {
      familyMap.set(familyKey, deal);
      continue;
    }

    const better = chooseBetterDeal(existing, deal);

    familyMap.set(familyKey, {
      ...better,
      category: mergeCategories(existing.category, deal.category),
      sources: mergeSources(existing.sources, deal.sources),
      spcImported: Boolean(existing.spcImported || deal.spcImported),
      spcCapturedAt: existing.spcCapturedAt || deal.spcCapturedAt || "",
      siblingAsins: [
        ...new Set([
          ...(existing.siblingAsins || []),
          ...(deal.siblingAsins || []),
          existing.asin,
          deal.asin
        ].filter(Boolean))
      ],
      dealScore: better.lightningDeal ? better.dealScore : Math.max(existing.dealScore || 0, deal.dealScore || 0)
    });
  }

 return [...familyMap.values()].sort(
  (a, b) =>
    (b.normalizedScore || 0) - (a.normalizedScore || 0) ||
    (b.dealScore || 0) - (a.dealScore || 0)
);
}

function removeExpiredDeals(deals) {
  const cutoff = Date.now() - MAX_DEAL_AGE_HOURS * 60 * 60 * 1000;

  return deals.filter(deal => {
    if (deal.lightningDeal && !(Date.parse(deal.expiresAt) > Date.now())) return false;
    if (!deal.updatedAt) return false;
    return new Date(deal.updatedAt).getTime() > cutoff;
  });
}

function isActiveDeal(deal) {
  if (deal.lightningDeal && !(Date.parse(deal.expiresAt) > Date.now())) return false;
  if (!deal.updatedAt) return false;

  const cutoff = Date.now() - MAX_DEAL_AGE_HOURS * 60 * 60 * 1000;
  return new Date(deal.updatedAt).getTime() > cutoff;
}

async function fetchProducts(asins, initialStatus = null) {
  if (!asins.length) {
    return {
      products: [],
      tokensLeft: null
    };
  }

  const MAX_BATCH_SIZE = 100;
  const allProducts = [];
  let latestTokensLeft = null;
  let previousStatus = initialStatus;

  for (let i = 0; i < asins.length; i += MAX_BATCH_SIZE) {
    const batch = asins.slice(i, i + MAX_BATCH_SIZE);

    console.log(
      `Enriching batch ${Math.floor(i / MAX_BATCH_SIZE) + 1}: ${batch.length} ${STREAM_NAME} ASINs...`
    );

    const data = await requestKeepa(buildProductUrl(batch), {
      source: `enrich:${STREAM_NAME}`,
      // Product + rating history can consume two tokens per ASIN.
      minimumTokens: batch.length * 2 + TOKEN_FLOOR,
      previousStatus
    });
    if (!Array.isArray(data.products)) {
      throw new Error("Keepa product response is missing its products array; ASINs remain pending.");
    }

    console.log(`Tokens consumed: ${data.tokensConsumed}, tokens left: ${data.tokensLeft}`);
    console.log(`Products returned: ${data.products.length}/${batch.length}`);
    allProducts.push(...data.products);
    latestTokensLeft = data.tokensLeft;
    previousStatus = data;
  }

  return {
    products: allProducts,
    tokensLeft: latestTokensLeft,
    status: previousStatus
  };
}

async function runLightning() {
  const { discover, discoveryOffer, isExpired, selection, LIMIT } = require("./lightning-deals");
  const ignoredAsins = readIgnoredAsins();
  const ignoredParents = readIgnoredParentAsins();
  const ignored = new Set([...ignoredAsins, ...ignoredParents]);
  const audit = { schemaVersion: 1, stream: STREAM_NAME,
    runId: process.env.GITHUB_RUN_ID || null, runAttempt: process.env.GITHUB_RUN_ATTEMPT || null,
    startedAt: new Date().toISOString(), stage: "discovery", selection: selection(0),
    limit: LIMIT, pages: [], enrichment: [], merge: [] };
  const saveAudit = () => writeJson("data/lightning-audit.json", audit);
  saveAudit();
  const result = await discover(KEEPA_API_KEY, ignored, undefined, undefined, page => {
    audit.pages.push(page);
    saveAudit();
  });
  audit.discovery = { returned: result.found, selected: result.rows.length, stopReason: result.stopReason };
  audit.stage = "enrichment";
  saveAudit();
  console.log(`Lightning discovery: ${result.found} returned, ${result.rows.length} selected.`);
  const byAsin = new Map(result.rows.map(row => [normalizeAsin(row.asin), row]));
  const asins = [...byAsin.keys()];
  const { products, status } = await fetchProducts(asins, result.status);
  const returned = new Set(products.map(product => normalizeAsin(product.asin)));
  for (const asin of asins) {
    if (!returned.has(asin)) audit.enrichment.push({ asin, reason: "product_not_returned" });
  }
  const newDeals = [];
  for (const product of products) {
    const asin = normalizeAsin(product.asin);
    const parentAsin = getParentAsin(product);
    const event = { asin, parentAsin, rating: getRating(product), rootCategory: product.rootCategory ?? null };
    audit.enrichment.push(event);
    if (!byAsin.has(asin)) { event.reason = "unexpected_product"; continue; }
    if (ignored.has(asin)) { event.reason = "ignored_asin"; continue; }
    if (ignoredParents.has(parentAsin)) { event.reason = "ignored_parent"; continue; }
    if (!(event.rating >= 4)) { event.reason = "rating_below_4_or_missing"; continue; }
    const offer = discoveryOffer(byAsin.get(asin));
    if (!offer) { event.reason = "expired_or_missing_offer"; continue; }
    const deal = {
      ...normalizeProduct(product, STREAM_NAME),
      ...offer,
      lightningDeal: true,
      category: "lightning_deals"
    };
    if (!deal.title) { event.reason = "missing_title"; continue; }
    deal.priceValidationWarning = deal.avg30 > 0 && deal.price > deal.avg30 ? "Price above 30-day average" : null;
    const score = scoreDeal(deal);
    Object.assign(deal, {
      dealScore: score.total, scoreBreakdown: score.breakdown,
      normalizedScore: score.normalizedTotal, normalizedScoreBreakdown: score.normalizedBreakdown
    });
    event.reason = "eligible";
    newDeals.push(deal);
  }
  audit.stage = "merge";
  saveAudit();
  const existingFile = readJson("data/deals.json", { deals: [] });
  const existing = (existingFile.deals || []).filter(deal =>
    !isExpired(deal) && !(deal.lightningDeal && returned.has(deal.asin))
  );
  const merged = removeExpiredDeals(dedupeDeals([...existing, ...newDeals]))
    .filter(deal => !ignoredAsins.has(normalizeAsin(deal.asin)))
    .filter(deal => !deal.parentAsin || !ignoredParents.has(normalizeAsin(deal.parentAsin)));
  const family = deal => deal.familyKey || deal.parentAsin || deal.asin;
  const winners = new Map(merged.map(deal => [family(deal), deal]));
  for (const deal of newDeals) {
    const winner = winners.get(family(deal));
    audit.merge.push({ asin: deal.asin, familyKey: family(deal),
      reason: winner?.asin === deal.asin ? "saved" : winner ? "family_deduped" : "removed_at_merge",
      winnerAsin: winner?.asin ?? null });
  }
  writeJson("data/deals.json", {
    generatedAt: new Date().toISOString(), source: "keepa-enrichment",
    lastEnrichmentStream: STREAM_NAME, dealCount: merged.length, deals: merged
  });
  audit.stage = "complete";
  audit.completedAt = new Date().toISOString();
  saveAudit();
  console.log(`Lightning sweep: ${asins.length} selected, ${products.length} enriched, ${newDeals.length} eligible; tokens left: ${(status || result.status)?.tokensLeft ?? "unknown"}.`);
}

async function run() {
  if (STREAM_NAME === "lightning_deals") return runLightning();
  const ignoredAsins = readIgnoredAsins();
  const ignoredParentAsins = readIgnoredParentAsins();

  const discovery = readJson("data/discovered-asins.json", { asins: [] });
  const existingDealsFile = readJson("data/deals.json", { deals: [] });

  const discovered = discovery.asins || [];
  const existingDeals = existingDealsFile.deals || [];

  const candidates = discovered
    .filter(item => {
      const asin = normalizeAsin(item.asin);
      if (!asin) return false;
      if (ignoredAsins.has(asin)) return false;
      if (item.parentAsin && ignoredParentAsins.has(normalizeAsin(item.parentAsin))) return false;
      if (item.enrichedAt || item.lastEnrichedAt) return false;
      return (item.streams || []).includes(STREAM_NAME);
    })
    .slice(0, ENRICH_LIMITS[STREAM_NAME]);

  console.log(`Stream Execution: ${STREAM_NAME}`);
  console.log(`Discovery Pool Size: ${discovered.length}`);
  console.log(`Total Candidates Chosen for Run: ${candidates.length}`);

  if (!candidates.length) {
    console.log(`No ${STREAM_NAME} ASINs waiting for enrichment.`);
    return;
  }

  const asins = candidates
    .map(item => normalizeAsin(item.asin))
    .filter(Boolean);

  const { products, tokensLeft } = await fetchProducts(asins);

  if (tokensLeft !== null && tokensLeft < TOKEN_FLOOR) {
    console.log(`Warning: token floor crossed. Tokens left: ${tokensLeft}`);
  }

  const tooNewCount = products.filter(p => !hasEnoughKeepaHistory(p)).length;

  console.log(
    `Excluded for under ${MIN_KEEPA_HISTORY_DAYS} days Keepa history: ${tooNewCount}`
  );

  const newDeals = products
    .filter(hasEnoughKeepaHistory)
    .map(p => normalizeProduct(p, STREAM_NAME))
    .filter(d => d.asin && d.title && d.price)
    .filter(d => !ignoredAsins.has(d.asin))
    .filter(d => !d.parentAsin || !ignoredParentAsins.has(d.parentAsin));

  const mergedDeals = removeExpiredDeals(
    dedupeDeals([
      ...removeExpiredDeals(existingDeals),
      ...newDeals
    ])
  )
    .filter(deal => !ignoredAsins.has(normalizeAsin(deal.asin)))
    .filter(deal => !deal.parentAsin || !ignoredParentAsins.has(deal.parentAsin));

  const now = new Date().toISOString();

  const productByAsin = new Map(
    products.map(p => [normalizeAsin(p.asin), p])
  );

  // Missing or unprocessed products must remain eligible for a later run.
  const enrichedSet = new Set(asins.filter(asin => productByAsin.has(asin)));

  const updatedDiscovery = discovered.map(item => {
    const asin = normalizeAsin(item.asin);

    if (!enrichedSet.has(asin)) {
      return item;
    }

    const product = productByAsin.get(asin);

    const parentAsin = product
      ? getParentAsin(product)
      : normalizeAsin(item.parentAsin);

    const variationCount = product
      ? getVariationCount(product)
      : item.variationCount || 0;

    return {
      ...item,
      asin,
      parentAsin: parentAsin || item.parentAsin || "",
      familyKey: parentAsin || asin,
      variationCount,
      enrichedAt: now,
      lastEnrichedAt: now,
      lastEnrichedStream: STREAM_NAME
    };
  });

  writeJson("data/deals.json", {
    generatedAt: now,
    source: "keepa-enrichment",
    lastEnrichmentStream: STREAM_NAME,
    dealCount: mergedDeals.length,
    deals: mergedDeals
  });

  writeJson("data/discovered-asins.json", {
    generatedAt: now,
    totalDiscovered: updatedDiscovery.length,
    asins: updatedDiscovery
  });

  console.log(`New valid ${STREAM_NAME} deals: ${newDeals.length}`);
  console.log(`Total active enriched deals after parent-family dedupe: ${mergedDeals.length}`);
  console.log(`Marked ${enrichedSet.size} ASINs as enriched.`);
  console.log(`Left ${asins.length - enrichedSet.size} selected ASINs pending (no returned product data).`);
}

run().catch(err => {
  console.error(err);
  process.exit(1);
});

