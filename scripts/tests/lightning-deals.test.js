const test = require("node:test");
const assert = require("node:assert/strict");
const { selection, discover, verify, isExpired, ROOT_CATEGORIES, LIMIT } = require("../lightning-deals");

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
