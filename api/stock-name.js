export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');

  const symbol = (req.query.symbol || '').trim().toUpperCase();
  if (!symbol) return res.json({ name: null });

  try {
    const url = `https://query1.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(symbol)}&lang=en-US&region=US&quotesCount=6`;
    const r = await fetch(url, {
      headers: { 'User-Agent': 'Mozilla/5.0', 'Accept': 'application/json' }
    });
    const d = await r.json();
    // 검색은 비슷한 종목도 돌려주므로 티커가 똑같은 것만 쓴다 (NAVER를 찾으면 국내 종목 035420.KS가 먼저 나온다)
    const same = s => String(s || '').toUpperCase().replace(/\./g, '-');
    const q = (d?.quotes || []).find(x => same(x.symbol) === same(symbol));
    const name = q?.longname || q?.shortname || null;
    console.log(`[stock-name] ${symbol}: ${name || 'not found'}`);
    return res.json({ name });
  } catch(e) {
    console.log(`[stock-name] ${symbol} error: ${e.message}`);
    return res.json({ name: null });
  }
}
