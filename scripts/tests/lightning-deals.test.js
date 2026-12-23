const test = require("node:test");
const assert = require("node:assert/strict");
const { selection, discover, verify, discoveryOffer, isExpired, ROOT_CATEGORIES, LIMIT } = require("../lightning-deals");

const now = Date.UTC(2026, 11, 19, 19, 30);
const minute = (now - Date.UTC(2011, 0, 1)) / 60000;
const asin = i => "B" + String(i).padStart(9, "0");
const row = (i, extra = {}) => ({ asin: asin(i), rootCat: 228013,
  current: Array(8).fill(-1).concat(1), lightningEnd: minute + 1, ...extra });
const clock = () => now;

test("query targets five roots and only Lightning Deal pricing; rating is the only quality filter", () => {
  assert.deepEqual(selection(0).includeCategories, ROOT_CATEGORIES);
  assert.deepEqual(selection(0).priceTypes, [8]);
  assert.equal(selection(0).minRating, 40);
  for (const field of ["currentRange", "deltaPercentRange", "hasReviews", "salesRankRange"]) {
    assert.equal(field in selection(0), false);
  }
});

test("discovery excludes expired, ordinary-price, ignored, and wrong-category rows; dedupes", async () => {
  const rows = [row(1), row(1), row(2, { lightningEnd: minute }),
    row(3, {current: Array(9).fill(-1)}), row(4), row(5, {rootCat: 1}),
    row(6, {parentAsin: asin(99)})];
  const result = await discover("test", new Set([asin(4), asin(99)]), async url => {
    assert.equal(new URL(url).pathname, "/deal");
    return { deals: {dr: rows}, tokensLeft: 100 };
  }, clock);
  assert.deepEqual(result.rows.map(r => r.asin), [asin(1)]);
});

test("discovery pages when needed and never exceeds 125 unique ASINs", async () => {
  const pages = [];
  const result = await discover("test", new Set(), async (url, opts) => {
    const p = JSON.parse(new URL(url).searchParams.get("selection")).page;
    pages.push(p);
    if (p === 0) return {deals:{dr:Array.from({length:150}, (_, i) => row(i % 100))}, tokensLeft: 300};
    assert.equal(opts.previousStatus.tokensLeft, 300);
    return {deals:{dr:Array.from({length:100}, (_, i) => row(100+i))}, tokensLeft: 300};
  }, clock);
  assert.equal(result.rows.length, LIMIT);
  assert.deepEqual(pages,[0,1]);
});

test("verification returns the actual cents price and exact end, excludes sold out or expired offers", async () => {
  const offers = [
    {asin:asin(1), dealState:"SOLDOUT", dealPrice:999, startTime:minute-60,endTime:minute+60},
    {asin:asin(1), dealState:"AVAILABLE",dealPrice:2000,startTime:minute-60,endTime:minute},
    {asin:asin(1), dealState:"AVAILABLE",dealPrice:99,startTime:minute-60,endTime:minute+1,percentClaimed:20}
  ];
  const result = await verify("test", asin(1), null, async url => {
    assert.equal(new URL(url).searchParams.get("state"), "AVAILABLE");
    assert.equal(new URL(url).searchParams.get("asin"), asin(1));
    return {lightningDeals:offers};
  }, clock);
  assert.equal(result.offer.price, .99);
  assert.equal(result.offer.expiresAt, new Date(now+60000).toISOString());
  assert.equal(isExpired({lightningDeal:true, expiresAt:result.offer.expiresAt}, now+60000),true);
  assert.equal(isExpired({lightningDeal:true, expiresAt:result.offer.expiresAt},now),false);
  assert.equal(isExpired({updatedAt: "yesterday"},now),false);
  const sold = await verify("test", asin(1), null, async () => ({lightningDeals:[offers[0]]}),clock);
  assert.equal(sold.offer,null);
});

test("malformed API data fails closed", async () => {
  await assert.rejects(discover("test", new Set(), async () => ({ deals: {} }), clock), /missing deals.dr/);
  await assert.rejects(verify("test", asin(1), null, async () => ({}), clock), /missing lightningDeals/);
});

test("audit includes rejected rows, duplicates and rows beyond the selection cap", async () => {
  const pages = [];
  const rows = [row(1), row(1), row(2, { rootCat: 1 }), row(3, {lightningEnd: minute}),
    row(4), ...Array.from({length:145}, (_,i)=>row(i+5))];
  const result = await discover("test", new Set([asin(4)]), async () => ({deals:{dr:rows}}), clock, p=>pages.push(p));
  assert.equal(result.rows.length, 125);
  assert.equal(result.stopReason, "selection_cap");
  assert.equal(pages[0].events.length,150);
  assert.deepEqual(pages[0].events.slice(0,5).map(e=>e.reason), ["selected","duplicate","root_category","expired_or_missing_end","ignored_asin"]);
  assert.equal(pages[0].events.at(-1).reason,"limit_reached");
  assert.deepEqual(discoveryOffer(row(1),now), {price:.01, expiresAt:new Date(now+60000).toISOString()});
});

test("historical diagnostic distinguishes missing data, capped search and family dedupe", () => {
  const {auditResult} = require("../asin-diagnostic");
  assert.equal(auditResult(null,asin(1)).reason,"no_historical_audit");
  const audit={stage:"complete", discovery:{stopReason:"selection_cap"}, pages:[], enrichment:[], merge:[]};
  assert.equal(auditResult(audit,asin(1)).reason,"not_returned_in_fetched_pages");
  audit.discovery.stopReason="last_page";
  assert.equal(auditResult(audit,asin(1)).reason,"not_returned_in_completed_query");
  audit.merge.push({asin:asin(1),reason:"family_deduped",winnerAsin:asin(2)});
  assert.equal(auditResult(audit,asin(1)).merge[0].winnerAsin,asin(2));
  assert.equal(auditResult(audit,asin(1)).reason,"family_deduped");
});

test("diagnostic checks the exact ASIN without changing deal files and compares live discovery", async () => {
  const {diagnose} = require("../asin-diagnostic");
  const calls=[];
  const report=await diagnose({asin:asin(1), key:"test", now:clock, request:async url=>{
    const u=new URL(url); calls.push(u.pathname);
    if(u.pathname==="/product") return {products:[{asin:asin(1),rootCategory:228013,rating:45}],tokensLeft:100};
    if(u.pathname==="/lightningdeal") {
      assert.equal(u.searchParams.has("state"),false);
      assert.equal(u.searchParams.get("asin"),asin(1));
      return {lightningDeals:[{asin:asin(1),dealState:"SOLDOUT",startTime:minute-1,endTime:minute+1,dealPrice:100}],tokensLeft:100};
    }
    return {deals:{dr:[row(2)]},tokensLeft:100};
  }});
  assert.deepEqual(calls,["/product","/lightningdeal","/deal"]);
  assert.equal(report.live.product.categoryAllowed,true);
  assert.equal(report.live.lightningOffers.offers[0].state,"SOLDOUT");
  assert.equal(report.live.discoveryReplay.reason,"not_returned_in_completed_query");
  assert.equal(report.live.discoveryReplay.selectedNow,false);
  assert.deepEqual(report.errors,[]);
});
