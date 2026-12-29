// 미국 종목 이름 — 네이버의 한글 이름을 먼저 찾고, 없으면 야후의 영문 이름
// GET /api/stock-name?symbol=AAPL → { name: "애플" } 또는 { name: null }
const same = s => String(s || '').toUpperCase().replace(/\./g, '-');
const get = async url => {
  const r = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' }, signal: AbortSignal.timeout(5000) });
  if (!r.ok) throw new Error('http ' + r.status);
  return r.json();
};
// 검색은 비슷한 종목도 돌려주므로 티커가 똑같은 것만 쓴다 (NAVER를 찾으면 국내 종목 035420.KS가 먼저 나온다)
async function naver(symbol) {
  const d = await get(`https://ac.stock.naver.com/ac?q=${encodeURIComponent(symbol)}&target=stock`);
  const hit = (d.items || []).find(x => x.nationCode === 'USA' && same(x.code) === same(symbol));
  return hit ? String(hit.name || '').replace(/\s+/g, ' ').trim() : '';
}
async function yahoo(symbol) {
  const d = await get(`https://query1.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(symbol.replace(/\./g, '-'))}&lang=en-US&region=US&quotesCount=6`);
  const hit = (d.quotes || []).find(x => same(x.symbol) === same(symbol));
  return (hit && (hit.longname || hit.shortname)) || '';
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  const symbol = String(req.query.symbol || '').trim().toUpperCase();
  if (!symbol) return res.json({ name: null });
  let name = '';
  for (const find of [naver, yahoo]) {
    try { name = await find(symbol); } catch (e) { console.log(`[stock-name] ${symbol} ${find.name}: ${e.message}`); }
    if (name) break;
  }
  if (name) res.setHeader('Cache-Control', 's-maxage=86400');
  return res.json({ name: name || null });
}
