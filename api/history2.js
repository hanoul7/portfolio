// /api/history2 — 일별 종가 이력 (연말 정산 종가·스냅샷 백필·연간 곡선용)과 배당 이력
// GET /api/history2?symbols=005930:KR,AAPL:US,USDKRW:FX&days=400[&fresh=1]
// 응답: { histories: { key: { closes: {"YYYY-MM-DD": close}, splits? } | {error} } }
//   splits = 그동안의 분할·무상증자 { "YYYY-MM-DD": 1주가 몇 주가 되었는지 (10:1 분할 = 10, 1:10 병합 = 0.1) }. 야후에서 받지 못하면 없다.
//   closes는 그 뒤의 분할에 맞추어 고친 가격이다. 그날 실제 가격 = close × (그날 뒤의 비율을 모두 곱한 값)
// GET /api/history2?div=1&symbols=005930:KR,AAPL:US → 최근 2년의 주당 배당금 (야후). date = 배당락일(현지), pay = 현지 지급일(미국만, 나스닥에서 받았을 때)
// 응답: { dividends: { key: { list: [{ date, amount, pay? }], etf? } | {error} } } — 배당이 없는 종목은 빈 목록
// GET /api/history2?notice=005930&from=2025-10-01 → 국내 회사의 배당 공시 { list: [{ record: 기준일, amount: 1주당 배당금, pay | by }] }
//   pay = 공시된 지급 예정일, by = 지급일이 비어 있을 때 '기준일부터 1개월 안' 같은 글로 어림한 날. 우선주에서 금액을 알 수 없으면 amount가 0
// KR = 날짜는 네이버 일봉, 가격은 야후 일봉의 정규장 종가('국내 종가' 참고). US/FX = 야후 일봉.
// 캐시 10분 (fresh=1이면 캐시를 쓰지 않고 새로 받는다). 한 종목은 길어도 9초 안에 끝난다.

const cache = new Map();
const TTL = 10 * 60 * 1000;
const WAIT = 4500;
const json = r => { if (!r.ok) throw new Error('http ' + r.status); return r.json(); };
const num = v => Number(String(v ?? '').replace(/[,\s]/g, '')) || 0;
const dayOf = v => (/^\d{4}-\d\d-\d\d/.exec(String(v || '').trim()) || [''])[0];
const yahooName = sym => sym.replace(/^([A-Z]+)\.([A-Z])$/, '$1-$2');   // 종류주(BRK.B)를 야후는 BRK-B로 적는다
const dayAfter = (day, n) => new Date(Date.parse(day + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);

// 본문을 다 읽을 때까지를 제한 시간 안에 끝낸다 (응답이 중간에 멈춰도 끝없이 기다리지 않게)
async function get(url, read, wait = WAIT, headers = { 'User-Agent': 'Mozilla/5.0', Accept: '*/*' }) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), wait);
  try {
    return await read(await fetch(url, { headers, signal: ctl.signal }));
  } finally { clearTimeout(t); }
}

async function naverHistory(code, days) {
  const text = await get(
    `https://fchart.stock.naver.com/sise.nhn?symbol=${code}&timeframe=day&count=${days}&requestType=0`,
    r => { if (!r.ok) throw new Error('naver ' + r.status); return r.text(); });
  const closes = {};
  const re = /data="(\d{8})\|[\d.]*\|[\d.]*\|[\d.]*\|([\d.]+)\|/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    const d = `${m[1].slice(0, 4)}-${m[1].slice(4, 6)}-${m[1].slice(6, 8)}`;
    closes[d] = parseFloat(m[2]);
  }
  if (Object.keys(closes).length === 0) throw new Error('naver empty');
  return { closes };
}

// 분할하는 날에는 지난 종가가 아직 고쳐지지 않은 채로 올 때가 있다: 분할 전후의 가격이 그 비율만큼 벌어져 있으면 앞의 종가를 고친다
export function evenCloses(closes, splits) {
  const days = Object.keys(closes).sort();
  for (const [day, r] of Object.entries(splits)) {
    const next = days.find(d => d >= day), prev = days.filter(d => d < day).pop();
    if (!next || !prev || Math.abs(Math.log(r)) < 0.3) continue;   // 작은 비율은 하루에 오르내린 것과 가릴 수 없다 (야후는 대개 고쳐서 준다)
    const gap = Math.log(closes[prev] / closes[next]);
    if (Math.abs(gap - Math.log(r)) < Math.abs(gap)) for (const d of days) if (d < day) closes[d] /= r;
  }
  return closes;
}

async function yahooHistory(symbol, days, hosts = ['query1', 'query2']) {
  const range = days > 365 ? '2y' : '1y';
  let lastErr;
  for (const host of hosts) {
    try {
      const d = await get(`https://${host}.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=1d&range=${range}&events=split`, r => r.json());
      const res = d?.chart?.result?.[0];
      const ts = res?.timestamp, cl = res?.indicators?.quote?.[0]?.close;
      if (!ts || !cl) throw new Error('no data');
      const tz = res.meta?.exchangeTimezoneName || 'America/New_York';
      const closes = {};
      for (let i = 0; i < ts.length; i++) {
        if (cl[i] == null || !(cl[i] > 0)) continue;
        const date = new Date(ts[i] * 1000).toLocaleDateString('en-CA', { timeZone: tz });
        closes[date] = cl[i];   // 같은 날 중복 시 마지막 값
      }
      if (Object.keys(closes).length === 0) throw new Error('empty');
      const splits = {};
      for (const x of Object.values(res.events?.splits || {})) {
        const ratio = num(x?.numerator) / num(x?.denominator);
        if (!(ratio > 0) || !Number.isFinite(ratio) || Math.abs(ratio - 1) < 0.001 || !(x.date > 0)) continue;
        const day = new Date(x.date * 1000).toLocaleDateString('en-CA', { timeZone: tz });
        splits[day] = +((splits[day] || 1) * ratio).toFixed(8);
      }
      return { closes: evenCloses(closes, splits), splits };
    } catch (e) { lastErr = e; }
  }
  throw lastErr || new Error('yahoo failed');
}

async function yahooDividends(symbol, hosts = ['query1', 'query2']) {
  let lastErr;
  for (const host of hosts) {
    try {
      const d = await get(`https://${host}.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=1d&range=2y&events=div`, r => r.json());
      const res = d?.chart?.result?.[0];
      if (!res?.meta) throw new Error('no data');
      const tz = res.meta.exchangeTimezoneName || 'America/New_York';
      const list = Object.values(res.events?.dividends || {}).filter(x => x && x.amount > 0 && x.date > 0)
        .map(x => ({ date: new Date(x.date * 1000).toLocaleDateString('en-CA', { timeZone: tz }), amount: x.amount }))
        .sort((a, b) => a.date < b.date ? -1 : 1);
      return { list, etf: res.meta.instrumentType === 'ETF', last: (res.timestamp || []).slice(-1)[0] || 0 };
    } catch (e) { lastErr = e; }
  }
  throw lastErr || new Error('yahoo failed');
}

// 미국 배당의 현지 지급일 Map(배당락일 → 지급일). 야후에는 배당락일만 있어서 나스닥의 배당 내역에서 받는다.
// 나스닥이 막혀 있으면 10분 동안 다시 부르지 않고 네이버에서 받는다. 네이버에는 가장 최근 배당 하나만 있다. 둘 다 없으면 지급일 없이 돌려준다(앱이 어림한다)
let nasdaqOff = 0;
const BROWSER = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36';
const isoDay = s => { const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(String(s || '').trim()); return m ? `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}` : ''; };
async function payDates(sym, kind) {
  if (Date.now() < nasdaqOff) return null;
  try {
    const d = await get(`https://api.nasdaq.com/api/quote/${encodeURIComponent(sym)}/dividends?assetclass=${kind}`, json, 3000, { 'User-Agent': BROWSER, Accept: 'application/json, text/plain, */*', 'Accept-Language': 'en-US,en;q=0.9' });
    const rows = d?.data?.dividends?.rows;
    return new Map((Array.isArray(rows) ? rows : []).map(r => [isoDay(r?.exOrEffDate), isoDay(r?.paymentDate)]).filter(([ex, pay]) => ex && pay >= ex));
  } catch (e) {
    nasdaqOff = Date.now() + TTL;
    return null;
  }
}
async function naverPay(sym) {
  try {
    const found = await get(`https://ac.stock.naver.com/ac?q=${encodeURIComponent(sym)}&target=stock`, json, 2500);
    const hit = (found.items || []).find(x => x.nationCode === 'USA' && String(x.code).toUpperCase() === sym.toUpperCase());
    const d = hit && await get(`https://api.stock.naver.com/stock/${encodeURIComponent(hit.reutersCode)}/basic`, json, 2500);
    const of = code => { const x = ((d && d.stockItemTotalInfos) || []).find(x => x.code === code); return dayOf(String((x && x.value) || '').replace(/\./g, '-')); };
    const ex = of('exDividendAt'), pay = of('dividendAt');
    return ex && pay >= ex ? new Map([[ex, pay]]) : null;
  } catch (e) { return null; }
}
async function usDividends(sym) {
  const t0 = Date.now(), [y, stock] = await Promise.all([yahooDividends(yahooName(sym)), payDates(sym, 'stocks')]);
  let pays = y.etf && stock && !stock.size && Date.now() - t0 < WAIT ? await payDates(sym, 'etf') : stock;
  if (!(pays && pays.size) && y.list.length && Date.now() - t0 < WAIT) pays = await naverPay(sym);
  return { list: y.list.map(x => pays && pays.get(x.date) ? { ...x, pay: pays.get(x.date) } : x), ...(y.etf && { etf: true }) };
}
async function getDividends(key) {
  const hit = cache.get('div|' + key);
  if (hit && Date.now() - hit.t < TTL) return hit.data;
  const [sym, market] = key.split(':');
  let data;
  try {
    if (market === 'KR') {
      // 코스피와 코스닥 중 최근까지 거래된 쪽
      const got = (await Promise.all(['.KS', '.KQ'].map(s => yahooDividends(sym + s, ['query1']).catch(() => null)))).filter(Boolean);
      if (!got.length) throw new Error('yahoo failed');
      const { list, etf } = got.sort((a, b) => b.last - a.last)[0];
      data = { list, ...(etf && { etf: true }) };
    } else data = await usDividends(sym);
  } catch (e) {
    return { error: e.message || 'failed' };
  }
  cache.set('div|' + key, { t: Date.now(), data });
  return data;
}

// ── 국내 회사의 배당 공시 ── KRX에 낸 '현금ㆍ현물 배당 결정'을 네이버 공시에서 읽는다 (ETF는 이런 공시가 없다)
// 지급일이 '-'인 공시에는 대개 '기준일부터 1개월 안'이나 '주주총회부터 1개월 안'에 준다고 적혀 있다
const plain = html => html.replace(/<!--[\s\S]*?-->|<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, ' ').trim();
const weekday = day => { while ([0, 6].includes(new Date(day + 'T00:00:00Z').getUTCDay())) day = dayAfter(day, -1); return day; };   // 쉬는 날이면 그 전 평일
const monthAfter = day => { const [y, m, d] = day.split('-').map(Number), last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate(); return weekday(new Date(Date.UTC(y, m, Math.min(d, last))).toISOString().slice(0, 10)); };
export function readNotice(html, code = '') {
  const rows = (String(html || '').match(/<tr[\s\S]*?<\/tr>/g) || []).map(tr => (tr.match(/<td[\s\S]*?<\/td>/g) || []).map(plain)).filter(r => r.length);
  // 정정 공시는 고친 항목의 표가 먼저 나오고 그 뒤에 전문이 온다 → 언제나 마지막 것을 읽는다
  const last = name => (rows.filter(r => r.length > 1 && new RegExp('^\\d+\\.\\s*' + name).test(r[0])).pop() || ['']).slice(-1)[0];
  const fixes = dayOf(last('정정관련\\s*공시서류\\s*제출일')), out = { ...(fixes && { fixes }) };
  const at = rows.map((r, i) => /1주당\s*배당금/.test(r[0]) && r[1] === '보통주식' ? i : -1).filter(i => i >= 0).pop();
  const record = dayOf(last('배당기준일')), kind = last('배당종류');
  if (at === undefined || !record || (kind && !/현금/.test(kind))) return out;
  let amount = num(rows[at][2]);
  if (code && !code.endsWith('0')) {
    // 우선주: '종류주식명 | 구분 | 1주당 배당금' 표에 1우, 2우, 3우 순서로 있다 (코드 끝자리 5, 7, 9)
    const head = rows.findIndex(r => /종류주식명/.test(r[0]) && r.length >= 3), col = head < 0 ? -1 : rows[head].findIndex(t => /1주당/.test(t)), list = [];
    if (col > 0) for (const r of rows.slice(head + 1)) { if (r.length !== rows[head].length) break; list.push(num(r[col])); }
    amount = list.length === 1 ? list[0] : list[{ 5: 0, 7: 1, 9: 2 }[code.slice(-1)]] || 0;
  }
  Object.assign(out, { record, amount });
  const pay = dayOf(last('배당금\\s*지급'));
  if (pay) return { ...out, pay };
  // 지급일이 비어 있을 때: 분기 배당은 이사회 결의일부터 1개월 안(기준일부터 세는 회사도 있다), 결산 배당은 주주총회부터 1개월 안에 준다
  const meet = dayOf(last('주주총회\\s*예정')), decided = dayOf(last('이사회')) || record, note = rows.map(r => r[0]).filter(t => t.length > 60).join(' ');
  const month = +decided.slice(5, 7), later = decided > record ? decided : record;
  if (/결산/.test(last('배당구분')) || /주주총회[^.]{0,40}1\s*개월/.test(note)) out.by = meet ? weekday(dayAfter(meet, 28)) : month >= 11 || month <= 4 ? weekday(`${+decided.slice(0, 4) + (month >= 11 ? 1 : 0)}-04-20`) : weekday(dayAfter(decided, 75));
  else out.by = monthAfter(/기준일\S*\s*1\s*개월/.test(note) ? record : later);
  return out;
}
async function notices(code, from) {
  const base = code.slice(0, 5) + '0', url = `https://m.stock.naver.com/api/stock/${base}/disclosure`, all = [];   // 우선주의 배당은 보통주의 공시에 있다
  for (let page = 1; page <= 4; page++) {
    const rows = await get(`${url}?pageSize=100&page=${page}`, json);
    if (!Array.isArray(rows)) throw new Error('naver empty');
    all.push(...rows);
    if (rows.length < 100 || dayOf(rows[rows.length - 1].datetime) < from) break;
  }
  const hits = all.filter(x => /현금.?현물\s*배당\s*결정/.test(x.title) && !/자회사/.test(x.title) && dayOf(x.datetime) >= from).slice(0, 12), got = new Map(), old = new Set();
  const read = await Promise.all(hits.map(x => get(`${url}/${x.disclosureId}`, json).then(d => readNotice(d.disclosure && d.disclosure.contents, code))));
  // 새 공시가 먼저 온다. 정정된 옛 공시(기준일이 달라졌을 수도 있다)는 쓰지 않는다
  read.forEach((n, i) => {
    if (old.has(dayOf(hits[i].datetime)) || (n.fixes && old.has(n.fixes))) return;
    if (n.fixes) old.add(n.fixes);
    if (n.record && !got.has(n.record)) got.set(n.record, { record: n.record, amount: n.amount, ...(n.pay ? { pay: n.pay } : { by: n.by }) });
  });
  return [...got.values()].sort((a, b) => a.record < b.record ? -1 : 1);
}

// ── 국내 종가 ── 15:30 정규장 종가다. 증권사의 종가와 다음 날의 기준가가 이 가격이다.
// 네이버 일봉의 '종가'는 애프터마켓이 열린 2026-09-14부터 저녁 8시까지의 마지막 가격이고, ETF는 분배금을 줄 때마다 지난 가격을 그만큼 낮춘다.
// 그래서 어느 날 장이 열렸는지만 네이버에서 보고 가격은 야후 일봉에서 받는다. 야후에 빠진 날은 네이버에서 다른 방법으로 구한다
const AFTER = '2026-09-14';
const lastDay = h => Object.keys(h.closes).sort().pop();
const yahooKr = async (code, days) => {
  // 코스피(.KS)와 코스닥(.KQ) 중 최근까지 값이 있는 쪽 (시장을 옮긴 종목은 옛 쪽에 지난 값만 남아 있다)
  const got = (await Promise.all(['.KS', '.KQ'].map(s => yahooHistory(code + s, days, ['query1']).catch(() => null)))).filter(Boolean);
  return got.sort((a, b) => lastDay(a) < lastDay(b) ? 1 : -1)[0] || null;
};
// 네이버의 '전일비'는 전날 정규장 종가와의 차이라서 하루 뒤의 값에서 거꾸로 구할 수 있다. 마지막 날(last)은 분봉의 15:30 가격이다
async function naverRegular(code, last) {
  const key = last.replace(/-/g, ''), list = r => r.then(x => Array.isArray(x) ? x : []).catch(() => []);
  const [rows, bars] = await Promise.all([
    list(get(`https://m.stock.naver.com/api/stock/${code}/price?pageSize=60&page=1`, json)),
    list(get(`https://api.stock.naver.com/chart/domestic/item/${code}/minute?startDateTime=${key}1525&endDateTime=${key}1535`, json))]);
  const out = {}, diff = r => { const n = num(r.compareToPreviousClosePrice), code = r.compareToPreviousPrice && r.compareToPreviousPrice.code; return n > 0 && (code === '4' || code === '5') ? -n : n; };
  rows.forEach((r, i) => { if (i && dayOf(r.localTradedAt)) out[dayOf(r.localTradedAt)] = num(rows[i - 1].closePrice) - diff(rows[i - 1]); });
  for (const b of bars) if (String(b.localDateTime).startsWith(key)) out[last] = num(b.currentPrice);
  return out;
}
export async function krHistory(code, days) {
  let err;
  const [n, y] = await Promise.all([naverHistory(code, days).catch(e => { err = e; return null; }), yahooKr(code, days)]);
  if (!n && !y) throw err;
  if (!n) return y;
  const closes = { ...n.closes }, near = (day, v) => v > 0 && Math.abs(v / n.closes[day] - 1) < 0.35;   // 크게 다르면(액면분할을 한쪽만 고친 것 등) 쓰지 않는다
  for (const day of Object.keys(closes)) if (y && near(day, y.closes[day])) closes[day] = y.closes[day];
  const left = Object.keys(closes).filter(day => day >= AFTER && !(y && y.closes[day] > 0));
  if (left.length) {
    const more = await naverRegular(code, lastDay({ closes }));
    for (const day of left) if (near(day, more[day])) closes[day] = more[day];
  }
  return { closes: y ? evenCloses(closes, y.splits) : closes, ...(y && { splits: y.splits }) };
}

async function getHistory(key, days, fresh) {
  const ck = key + '|' + days;
  const hit = cache.get(ck);
  if (!fresh && hit && Date.now() - hit.t < TTL) return hit.data;
  const [sym, market] = key.split(':');
  let data;
  try {
    if (market === 'KR') data = await krHistory(sym, days);
    else if (market === 'FX') data = await yahooHistory('KRW=X', days);
    else data = await yahooHistory(yahooName(sym), days);
  } catch (e) {
    return { error: e.message || 'failed' };
  }
  cache.set(ck, { t: Date.now(), data });
  return data;
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  if (req.query.notice) {
    const code = String(req.query.notice), from = dayOf(req.query.from) || dayAfter(new Date().toISOString().slice(0, 10), -450);
    if (!/^[0-9A-Z]{6}$/.test(code)) return res.status(400).json({ error: 'invalid code' });
    try {
      const list = await notices(code, dayAfter(from, -60));
      res.setHeader('Cache-Control', 's-maxage=3600');
      return res.json({ list });
    } catch (e) { return res.status(502).json({ error: e.message || 'failed' }); }
  }
  const raw = String(req.query.symbols || '').trim();
  if (!raw) return res.status(400).json({ error: 'symbols required' });
  const days = Math.min(parseInt(req.query.days, 10) || 400, 730);
  const keys = [...new Set(raw.split(',').map(s => s.trim()).filter(Boolean))].slice(0, 60);
  if (req.query.div) {
    const got = await Promise.all(keys.map(k => getDividends(k).then(d => [k, d])));
    res.setHeader('Cache-Control', 's-maxage=300');
    return res.json({ dividends: Object.fromEntries(got) });
  }
  const results = await Promise.all(keys.map(k => getHistory(k, days, !!req.query.fresh).then(d => [k, d])));
  res.setHeader('Cache-Control', 's-maxage=300');
  return res.json({ histories: Object.fromEntries(results) });
}
