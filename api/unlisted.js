// 비상장 주식의 하루 기준가 (두나무 등)
// GET /api/unlisted?codes=389930[,458860][&fresh=1]
// 응답: { quotes: { "389930": { name, price, date, closes: {"YYYY-MM-DD": 기준가}, last?: {price, at}, now?: {price, at}, src } | {error} } }
//   기준가 = 그날 체결된 거래의 평균 가격. 영업일마다 한 번, 장(오전 7시~오후 7시)이 끝나는 오후 7시쯤 정해진다
//   last = 마지막 체결가, now = 장중에만 있는 '오늘 그때까지의 평균' (둘 다 참고용)
// 네이버페이 비상장(옛 증권플러스 비상장)의 종목 페이지에서 1년치를 읽고, 안 되면 한국경제의 비상장 시세표에서 하루치만 읽는다

const cache = new Map();
const TTL = 10 * 60 * 1000;
const isDay = v => /^20\d\d-\d\d-\d\d$/.test(v || '');

async function page(url, ms) {
  const r = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'text/html', 'Accept-Language': 'ko-KR,ko;q=0.9' }, signal: AbortSignal.timeout(ms) });
  if (!r.ok) throw new Error('http ' + r.status);
  return r.text();
}

// text[at]에서 시작하는 배열 하나 (문자열 안의 괄호는 세지 않는다)
function arrayAt(text, at) {
  let depth = 0, quoted = false;
  for (let i = at; i < text.length; i++) {
    const c = text[i];
    if (quoted) { if (c === '\\') i++; else if (c === '"') quoted = false; }
    else if (c === '"') quoted = true;
    else if (c === '[' || c === '{') depth++;
    else if ((c === ']' || c === '}') && !--depth) return JSON.parse(text.slice(at, i + 1));
  }
  return [];
}

// 페이지에 함께 실려 오는 자료(queries)에서 종목 정보와 날짜별 기준가를 꺼낸다
export function readPage(html, code) {
  const text = [...html.matchAll(/self\.__next_f\.push\(\[1,("(?:[^"\\]|\\.)*")\]\)/g)].map(m => JSON.parse(m[1])).join('');
  const queries = [...text.matchAll(/"queries":(?=\[)/g)].flatMap(m => arrayAt(text, m.index + m[0].length));
  const of = (...key) => ((queries.find(q => q.queryKey && key.every((k, i) => String(q.queryKey[i]) === k)) || {}).state || {}).data;
  const closes = {}, put = rows => { for (const x of rows || []) if (x && isDay(x.date) && x.price > 0 && x.isPriceExist !== false) closes[x.date] = x.price; };
  put((of('dailyBasePriceLineChart', code, '1y') || {}).data);
  put((of('dailyPriceHistories', code) || {}).dailyPriceHistories);
  const detail = of('stockDetail', code) || {}, stock = detail.stock || {}, clock = detail.marketStatus || {}, date = Object.keys(closes).sort().pop();
  if (!date || String(stock.code) !== code) throw new Error('no data');
  const trade = ((of('tradeCompleteHistories', code) || {}).tradeCompleteHistories || [])[0];
  const sold = trade && trade.price > 0 && trade.tradedAt, day = sold ? trade.tradedAt.slice(0, 10) : '';
  const open = clock.status === 'OPEN' && /^\d\d:\d\d$/.test(clock.displayText) && stock.currentPrice > 0 && isDay(day) && !closes[day];   // 오늘 체결이 있고 아직 장중
  return { name: stock.name, price: closes[date], date, closes, ...(sold && { last: { price: trade.price, at: trade.tradedAt } }), ...(open && { now: { price: stock.currentPrice, at: `${day}T${clock.displayText}:00+09:00` } }), src: 'npay' };
}

// 한국경제 시세표: <span class="txt-date">2026.12.28</span> … <tr data-name="두나무" data-price="128000" …> … ustock.naver.com/stock/389930
export function readTable(html, code) {
  const day = (/txt-date"[^>]*>\s*(20\d\d)\.(\d\d)\.(\d\d)/.exec(html) || []).slice(1).join('-');
  const row = (html.match(/<tr[^>]*data-name=[\s\S]*?<\/tr>/g) || []).find(r => new RegExp(`/stock/${code}["?]`).test(r));
  const attr = name => ((row || '').match(new RegExp(`data-${name}="([^"]*)"`)) || [])[1], price = Number(attr('price'));
  if (!isDay(day) || !(price > 0)) throw new Error('no data');
  return { name: attr('name'), price, date: day, closes: { [day]: price }, src: 'hankyung' };
}

async function quote(code, fresh, table) {
  const hit = cache.get(code);
  if (!fresh && hit && Date.now() - hit.t < TTL) return hit.data;
  let data;
  try { data = readPage(await page(`https://ustock.naver.com/stock/${code}`, 8000), code); }
  catch (e) {
    try { data = readTable(await table(), code); }
    catch (e2) { console.log(`[unlisted] ${code}: ${e.message} / ${e2.message}`); return hit ? hit.data : { error: e.message || 'failed' }; }
  }
  cache.set(code, { t: Date.now(), data });
  return data;
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  const codes = [...new Set(String(req.query.codes || '').split(',').map(s => s.trim()))].filter(c => /^[0-9A-Z]{6}$/.test(c)).slice(0, 10);
  if (!codes.length) return res.status(400).json({ error: 'codes required' });
  let sheet;
  const table = () => sheet = sheet || page('https://www.hankyung.com/tech/data/unlisted', 8000);
  const quotes = Object.fromEntries(await Promise.all(codes.map(c => quote(c, !!req.query.fresh, table).then(d => [c, d]))));
  res.setHeader('Cache-Control', req.query.fresh || Object.values(quotes).some(q => q.error) ? 'no-store' : 's-maxage=600');
  return res.json({ quotes });
}
