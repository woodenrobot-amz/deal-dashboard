const fs = require("node:fs");
const { requestKeepa } = require("./keepa-request");
const { ROOT_CATEGORIES, selection, discover, expiry, apiUrl } = require("./lightning-deals");
const normalize = value => String(value || "").trim().toUpperCase();

function read(path, fallback) {
  if (!fs.existsSync(path)) return fallback;
  return JSON.parse(fs.readFileSync(path, "utf8"));
}

function ignored(path, key) {
  const data = read(path, []);
  return new Set((Array.isArray(data) ? data : data[key] || []).map(normalize));
}

function auditResult(audit, asin) {
  if (!audit) return { reason: "no_historical_audit" };
  const discovery = (audit.pages || []).flatMap(page => page.events).filter(event => event.asin === asin);
  const enrichment = (audit.enrichment || []).filter(event => event.asin === asin);
  const merge = (audit.merge || []).filter(event => event.asin === asin);
  const absent = audit.stage !== "complete" && !audit.discovery ? "discovery_incomplete" :
    audit.discovery?.stopReason === "last_page" ? "not_returned_in_completed_query" :
      "not_returned_in_fetched_pages";
  return { runId: audit.runId, runAttempt: audit.runAttempt, startedAt: audit.startedAt,
    stage: audit.stage, query: audit.selection, discoveryCounts: audit.discovery,
    reason: merge.at(-1)?.reason || enrichment.at(-1)?.reason ||
      (discovery.some(e => e.reason === "selected") ? "selected_no_later_decision" : discovery[0]?.reason) || absent,
    discovery, enrichment, merge };
}

async function diagnose({ asin, key, replay = true, request = requestKeepa, now = Date.now }) {
  asin = normalize(asin);
  if (!/^[A-Z0-9]{10}$/.test(asin)) throw new Error("ASIN must contain exactly 10 letters or digits.");
  if (!key) throw new Error("Missing KEEPA_API_KEY");
  const ignoredAsins = ignored("data/ignored-asins.json", "ignoredAsins");
  const ignoredParents = ignored("data/ignored-parent-asins.json", "ignoredParentAsins");
  const allIgnored = new Set([...ignoredAsins, ...ignoredParents]);
  const deals = read("data/deals.json", { deals: [] });
  const pool = read("data/discovered-asins.json", { asins: [] });
  const audit = read("data/lightning-audit.json", null);
  const report = { asin, checkedAt: new Date(now()).toISOString(),
    historic: auditResult(audit, asin),
    storage: { ignoredAsin: ignoredAsins.has(asin), ignoredParent: ignoredParents.has(asin),
      deal: (deals.deals || []).find(d => normalize(d.asin) === asin) || null,
      familyMatches: (deals.deals || []).filter(d => normalize(d.asin) !== asin &&
        (normalize(d.parentAsin) === asin || (d.siblingAsins || []).map(normalize).includes(asin)))
        .map(d => ({ asin: d.asin, parentAsin: d.parentAsin, category: d.category })),
      ordinaryDiscovery: (pool.asins || []).find(d => normalize(d.asin) === asin) || null },
    live: {}, errors: [] };
  let previousStatus = null;
  const bounded = (url, opts) => request(url, { ...opts, maxWaitMs: 60000 });
  async function check(name, fn) {
    try { report.live[name] = await fn(); }
    catch (error) { report.errors.push({ check: name, message: String(error.message).split(key).join("[redacted]") }); }
  }
  await check("product", async () => {
    const data = await bounded(apiUrl("product", key, { domain: 1, asin, stats: 365, rating: 1, history: 0 }),
      { source: "diagnostic:product", minimumTokens: 57, previousStatus });
    previousStatus = data;
    if (!Array.isArray(data.products)) throw Error("Missing products array");
    const p = data.products.find(p => normalize(p.asin) === asin);
    if (!p) return { returned: false };
    const rootCategory = p.rootCategory ?? p.categoryTree?.[0]?.catId ?? null;
    const ratingTenths = typeof p.rating === "number" && p.rating > 0 ? p.rating : p.stats?.current?.[16];
    const parentAsin = normalize(p.parentAsin || p.parentASIN);
    return { returned: true, title: p.title ?? null, brand: p.brand ?? null, parentAsin,
      rootCategory, categoryTree: p.categoryTree || [], categoryAllowed: rootCategory == null ? null : ROOT_CATEGORIES.includes(Number(rootCategory)),
      rating: ratingTenths > 0 ? ratingTenths / 10 : null,
      ratingAllowed: ratingTenths >= 40, ignoredFamily: ignoredParents.has(parentAsin),
      lightningPriceCents: p.stats?.current?.[8] ?? null };
  });
  await check("lightningOffers", async () => {
    const data = await bounded(apiUrl("lightningdeal", key, { domain: 1, asin }),
      { source: "diagnostic:lightningdeal", minimumTokens: 56, previousStatus });
    previousStatus = data;
    if (!Array.isArray(data.lightningDeals)) throw Error("Missing lightningDeals array");
    const iso = value => expiry(value) ? new Date(expiry(value)).toISOString() : null;
    const observedAt = now();
    return { observedAt: new Date(observedAt).toISOString(), offers: data.lightningDeals.filter(o => normalize(o.asin) === asin)
      .map(o => ({ state: o.dealState, priceCents: o.dealPrice, start: iso(o.startTime), end: iso(o.endTime),
        percentClaimed: o.percentClaimed ?? null,
        withinOfferWindowNow: expiry(o.startTime) > 0 && expiry(o.startTime) <= observedAt && expiry(o.endTime) > observedAt,
        withinHistoricalRunWindow: audit?.startedAt && expiry(o.startTime) && expiry(o.endTime)
          ? expiry(o.startTime) <= Date.parse(audit.startedAt) && expiry(o.endTime) > Date.parse(audit.startedAt) : null })) };
  });
  if (replay) await check("discoveryReplay", async () => {
    const pages = [];
    const result = await discover(key, allIgnored, (url, opts) => bounded(url, {
      ...opts, previousStatus: opts.previousStatus || previousStatus
    }), now, page => pages.push({ ...page, events: page.events.filter(e => e.asin === asin) }));
    return { query: selection(0), returned: result.found, selected: result.rows.length, stopReason: result.stopReason,
      ...auditResult({ stage: "discovery", selection: selection(0), pages,
        discovery: { stopReason: result.stopReason } }, asin),
      selectedNow: result.rows.some(row => normalize(row.asin) === asin) };
  });
  return report;
}

// Compact, ASIN-scoped report for the public check annotation. Full details
// remain in the existing JSON artifact; no diagnostic data is committed.
function pwaReport(report, runId, runAttempt) {
  const deal = report.storage.deal;
  const ordinary = report.storage.ordinaryDiscovery;
  return {
    ...report, runId: String(runId || ""), runAttempt: String(runAttempt || ""),
    storage: { ...report.storage,
      deal: deal ? { asin: deal.asin, title: deal.title, category: deal.category,
        price: deal.price, lightningDeal: deal.lightningDeal, updatedAt: deal.updatedAt } : null,
      ordinaryDiscovery: ordinary ? { asin: ordinary.asin, streams: ordinary.streams,
        enrichedAt: ordinary.enrichedAt } : null }
  };
}

function annotationMessage(report) {
  return JSON.stringify(report).replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
}

async function main() {
  // This workflow is read-only: no production data files or token status writes.
  process.env.CAPTURE_KEEPA_STATUS = "0";
  const report = await diagnose({ asin: process.env.DIAGNOSTIC_ASIN || process.argv[2],
    key: process.env.KEEPA_API_KEY, replay: process.env.DIAGNOSTIC_REPLAY !== "false" });
  const output = JSON.stringify(report, null, 2);
  console.log(output);
  fs.writeFileSync("asin-diagnostic.json", output);
  if (process.env.GITHUB_ACTIONS === "true") {
    console.log("::notice file=scripts/asin-diagnostic.js,line=1,title=ASIN Diagnostic Result::" +
      annotationMessage(pwaReport(report, process.env.GITHUB_RUN_ID, process.env.GITHUB_RUN_ATTEMPT)));
  }
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY,
    "## ASIN diagnostic: " + report.asin + "\n\n" +
    "Historical audit: **" + report.historic.reason + "** (latest recorded sweep only).\n\n" +
    "Live checks are current observations, not proof of past availability.\n\n" +
    "See the job log or JSON artifact for detailed results.\n");
  if (report.errors.length) process.exitCode = 1;
}

if (require.main === module) main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
module.exports = { diagnose, auditResult, pwaReport, annotationMessage };
