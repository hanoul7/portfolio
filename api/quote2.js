// /api/quote2 — 배치 시세 어댑터 (v1·v2 공용)
// GET /api/quote2?symbols=005930:KR,AAPL:US,USDKRW:FX,^KS11:IDX
// 응답: { today: 한국 날짜, quotes: { "005930:KR": {price, prevClose, midnight, day, at, name, state, currency} | {error} } }
//
// 등락의 기준 두 가지 (현지 통화):
//   prevClose = 직전 정규장 종가 (HTS와 같음). day = 그 등락이 어느 날 장의 것인지 (현지 날짜)
//   midnight  = 한국 시각 오늘 0시 직전의 마지막 가격 (국내는 종가). 0시 뒤로 거래가 없으면 지금 가격과 같다
// KR = 네이버(프리마켓·애프터마켓 포함), 안 되면 야후. FX·지수 = 야후 (코스피는 네이버: 야후는 늦다)
// US = 야후(프리마켓·정규장·애프터마켓)와 네이버를 함께 받아 더 늦은 체결을 쓴다. 한국 낮의 주간거래 가격은 네이버에만 있다
// state: PRE, REGULAR, POST, NIGHT(미국 주간거래), CLOSED
// 심볼별 독립 — 하나가 실패해도 나머지는 정상 응답.

const cache = new Map();   // key → {t, today, data}
const TTL = 7 * 1000;      // 앱은 10초마다 묻는다. 그보다 짧아야 물을 때마다 새 가격이 간다

function fetchWithTimeout(url, ms, headers) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), ms);
  return fetch(url, {
    headers: { 'User-Agent': 'Mozilla/5.0', 'Accept': 'application/json', ...headers },
    signal: ctl.signal,
  }).finally(() => clearTimeout(timer));
}

const num = v => {
  if (v == null) return null;
  const n = Number(String(v).replace(/,/g, ''));
  return Number.isFinite(n) ? n : null;
};

// ── 한국 시각 ──
const kst = (t = Date.now()) => new Date(t + 9 * 3600 * 1000);
const kstDay = t => kst(t).toISOString().slice(0, 10);
const kstMinutes = () => kst().getUTCHours() * 60 + kst().getUTCMinutes();
const isWeekend = day => [0, 6].includes(new Date(day + 'T00:00:00Z').getUTCDay());
const midnightSec = () => Date.parse(kstDay() + 'T00:00:00+09:00') / 1000;
const nyDay = sec => new Date(sec * 1000).toLocaleDateString('en-CA', { timeZone: 'America/New_York' });

// ── KST 기준 국장 세션 (시각만 본다 — 휴장일은 krMarketDay로 따로 가린다) ──
function krSession() {
  if (isWeekend(kstDay())) return 'CLOSED';
  const m = kstMinutes();
  if (m >= 480 && m < 540) return 'PRE';       // 08:00-09:00 장전 (넥스트레이드 프리마켓은 08:50까지)
  if (m >= 540 && m < 930) return 'REGULAR';   // 09:00-15:30
  if (m >= 940 && m < 1200) return 'POST';     // 15:40-20:00 장후 (넥스트레이드, 한국거래소 애프터마켓은 16:00부터)
  return 'CLOSED';
}

// ── 네이버 실시간 시세 ── 같은 순간에 찾는 종목은 한 번에 묻는다 (쉼표로 이은 목록을 받고, 없는 종목은 빼고 돌려준다)
const asks = new Map();   // 'domestic/stock' 등 → 지금 모으고 있는 묶음
function naverPoll(path, codes) {
  let ask = asks.get(path);
  if (!ask) {
    ask = { codes: new Set() };
    ask.done = Promise.resolve().then(async () => {
      asks.delete(path);
      const all = [...ask.codes].map(encodeURIComponent), parts = [];
      while (all.length) parts.push(all.splice(0, 90));
      return (await Promise.all(parts.map(async part => {
        const r = await fetchWithTimeout(`https://polling.finance.naver.com/api/realtime/${path}/${part.join(',')}`, 4000);
        if (!r.ok) throw new Error('naver ' + r.status);
        return (await r.json())?.datas || [];
      }))).flat();
    });
    asks.set(path, ask);
  }
  for (const c of codes) ask.codes.add(c);
  return ask.done;
}
// 부호를 반영한 등락폭
const delta = x => {
  const raw = num(x.compareToPreviousClosePriceRaw), pretty = num(x.compareToPreviousClosePrice), code = x.compareToPreviousPrice?.code;
  return raw ?? (pretty > 0 && (code === '4' || code === '5') ? -pretty : pretty ?? 0);
};

// ── KR ──
async function naverStock(code) {
  const s = (await naverPoll('domestic/stock', [code])).find(x => x.itemCode === code);
  if (!s) throw new Error('naver empty');
  // 한국거래소의 마지막 체결가. 15:30부터는 정규장 종가, 16:00부터는 애프터마켓 가격이고 다음 날 장이 열릴 때까지 그대로다
  const regular = num(s.closePriceRaw) ?? num(s.closePrice);
  // 직전 정규장 종가 = 가격 − 부호 반영 등락폭 (넥스트레이드의 등락폭도 정규장 종가와의 차이다)
  const dateOf = v => /^\d{4}-\d\d-\d\d/.test(v || '') ? v.slice(0, 10) : '';
  const info = s.overMarketPriceInfo, over = num(info?.overPrice);
  return {
    regular, prev: regular ? regular - delta(s) : null, day: dateOf(s.localTradedAt),
    over, overPrev: over && num(info.compareToPreviousClosePrice) != null ? over - delta(info) : null, overDay: dateOf(info?.localTradedAt), name: s.stockName || null,
    shut: s.marketStatus === 'CLOSE' && info?.overMarketStatus !== 'OPEN',   // 지금 거래할 수 있는 곳이 없다
  };
}

// 오늘 국내 장이 열렸는지. open = true / false / null(알 수 없음), last = 오늘 전 마지막 거래일
// 삼성전자의 마지막 체결일과 일봉으로 가린다. 휴장일에는 네이버가 지난 장의 값을 그대로 준다
let krDay = null, krDayJob = null;
async function loadKrDay(today, early) {
  let open = early ? false : null, last = '';
  try {
    const [text, ref] = await Promise.all([
      fetchWithTimeout('https://fchart.stock.naver.com/sise.nhn?symbol=005930&timeframe=day&count=15&requestType=0', 4000).then(r => r.text()),
      early ? null : naverStock('005930').catch(() => null),
    ]);
    const rows = [...text.matchAll(/data="(\d{4})(\d\d)(\d\d)\|[\d.]*\|[\d.]*\|[\d.]*\|([\d.]+)\|/g)].map(m => ({ day: `${m[1]}-${m[2]}-${m[3]}`, close: +m[4] }));
    const before = rows.filter(r => r.day < today).pop();
    if (before) {
      last = before.day;
      if (!early && (rows.some(r => r.day === today) || (ref && ref.day === today))) open = true;
      else if (!early && ref && ref.day && kstMinutes() >= 545) open = false;   // 9시 5분이 지나도록 오늘 체결이 없다
      // 체결일이 없으면 등락의 기준이 마지막 종가인지(오늘 장) 그 전 종가인지(지난 장)로 가린다
      else if (!early && ref && !ref.day && ref.prev === before.close && ref.regular !== before.close) open = true;
      else if (!early && ref && !ref.day && ref.regular === before.close && ref.prev !== before.close) open = false;
    }
  } catch (e) {}
  if (!last) {   // 일봉을 못 받았으면 직전 평일
    let t = Date.parse(today + 'T00:00:00Z') - 864e5;
    while (isWeekend(new Date(t).toISOString().slice(0, 10))) t -= 864e5;
    last = new Date(t).toISOString().slice(0, 10);
  }
  return krDay = { t: Date.now(), today, early, open, last };
}
function krMarketDay() {
  const today = kstDay(), early = isWeekend(today) || kstMinutes() < 540;
  const keep = krDay && krDay.today === today && krDay.early === early && Date.now() - krDay.t < (early || krDay.open ? 1800 : 60) * 1000;
  if (keep) return krDay;
  return krDayJob = krDayJob || loadKrDay(today, early).finally(() => { krDayJob = null; });
}

async function krNaver(code) {
  const [s, market] = await Promise.all([naverStock(code), krMarketDay()]);
  const today = kstDay();
  let session = krSession();
  // 이 종목의 등락이 어느 날 장의 것인지
  let day = s.day && s.day <= today ? s.day : market.open === false ? market.last : today;
  if (market.open === false && day === today) day = market.last;
  if (market.open === false && session !== 'PRE') session = 'CLOSED';   // 휴장일
  if (session === 'POST' && s.shut) session = 'CLOSED';                 // 애프터마켓에서 거래되지 않는 종목 (ETF 등)
  const over = s.over > 0 && (!s.overDay || s.overDay === today) ? s.over : null;   // 지난 장의 시간외 가격은 쓰지 않는다
  const extended = session === 'PRE' || session === 'POST';
  const price = extended ? (over || s.regular) : (s.regular || s.over);
  if (!(price > 0)) throw new Error('naver no price');
  let prevClose = s.prev;
  if (session === 'PRE' && over && s.regular) { prevClose = s.overPrev > 0 ? s.overPrev : s.regular; day = today; }   // 장전 시간외는 마지막 정규장 종가 대비
  return {
    price, prevClose, midnight: day === today ? prevClose : price, day,
    regularClose: s.regular, name: s.name, state: session, currency: 'KRW', src: 'naver',
  };
}

// ── 코스피·코스닥 지수 ──
async function naverIndex(code) {
  const s = (await naverPoll('domestic/index', [code])).find(x => x.itemCode === code), price = s && (num(s.closePriceRaw) ?? num(s.closePrice));
  if (!(price > 0)) throw new Error('naver empty');
  return { price, prevClose: price - delta(s), day: String(s.localTradedAt || '').slice(0, 10), name: s.stockName || null, state: 'IDX', currency: 'KRW', src: 'naver' };
}

// ── 야후 공통 (US 주식 / KR 폴백 / FX·지수) ──
async function yahooChart(symbol, query, read) {
  let lastErr;
  for (const host of ['query1', 'query2']) {
    try {
      const r = await fetchWithTimeout(`https://${host}.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?${query}&includePrePost=true`, 4000);
      return read((await r.json())?.chart?.result?.[0]);
    } catch (e) { lastErr = e; }
  }
  throw lastErr || new Error('yahoo failed');
}

// 한국 시각 오늘 0시 직전의 마지막 체결가 (시간외 포함). 하루 동안 바뀌지 않으므로 한 번만 받는다
const midCache = new Map();
async function yahooMidnight(symbol) {
  const t0 = midnightSec(), hit = midCache.get(symbol);
  if (hit && hit.t0 === t0 && Date.now() < hit.until) return hit.price;
  const price = await yahooChart(symbol, 'interval=5m&range=5d', res => {
    const ts = res?.timestamp || [], cl = res?.indicators?.quote?.[0]?.close || [];
    for (let i = ts.length - 1; i >= 0; i--) if (ts[i] < t0 && cl[i] > 0) return cl[i];
    throw new Error('no candle');
  });
  // 0시 직후에는 마지막 봉이 덜 채워졌을 수 있어 잠깐만 기억한다
  midCache.set(symbol, { t0, price, until: Date.now() < (t0 + 1200) * 1000 ? Date.now() + 60000 : Infinity });
  return price;
}

async function yahoo(symbol, kind) {
  const mid = kind === 'US' ? yahooMidnight(symbol).catch(() => null) : null;
  const q = await yahooChart(symbol, 'interval=1m&range=1d', res => {
    const meta = res?.meta;
    if (!meta?.regularMarketPrice) throw new Error('no price');
    const tp = meta.currentTradingPeriod, now = Math.floor(Date.now() / 1000), dayOf = kind === 'KR' ? sec => kstDay(sec * 1000) : nyDay;
    const ts = res.timestamp || [], closes = res.indicators?.quote?.[0]?.close || [];
    let last = ts.length - 1;
    while (last >= 0 && !(closes[last] > 0)) last--;
    const at = meta.regularMarketTime || 0, seen = Math.max(at, last >= 0 ? ts[last] : 0);   // 마지막 체결
    let state = 'CLOSED';
    if (tp) {
      if (tp.regular && now >= tp.regular.start && now <= tp.regular.end) state = 'REGULAR';
      else if (tp.pre && now >= tp.pre.start && now <= tp.pre.end) state = 'PRE';
      else if (tp.post && now >= tp.post.start && now <= tp.post.end) state = 'POST';
    }
    // 장이 열릴 시각에서 30분이 지났는데 오늘 체결이 하나도 없으면 휴장일이다
    if (state === 'REGULAR' && kind !== 'FX' && kind !== 'IDX' && now > tp.regular.start + 1800 && dayOf(seen) !== dayOf(now)) state = 'CLOSED';
    const extended = state !== 'REGULAR' && last >= 0;   // 정규장이 아니면 시간외를 포함한 마지막 봉
    // 오늘 봉이 하나도 없으면(프리마켓이 막 열림) 등락은 새 장의 것이다
    const day = last < 0 && tp?.regular ? dayOf(tp.regular.start) : seen ? dayOf(seen) : '';
    // HTS 기준: 직전 정규장 종가. 프리마켓 동안 야후의 chartPreviousClose는 아직 그 전 장의 종가이므로, 새 장에 정규장 체결이 없으면 마지막 정규장 종가를 쓴다
    const fresh = (kind === 'US' || kind === 'KR') && at > 0 && day > dayOf(at);
    return {
      price: extended ? closes[last] : meta.regularMarketPrice, at: extended ? ts[last] : at,
      prevClose: (fresh ? meta.regularMarketPrice : meta.chartPreviousClose || meta.previousClose) || null, day,
      regularClose: meta.regularMarketPrice,
      name: meta.longName || meta.shortName || null,
      state: kind === 'FX' || kind === 'IDX' ? kind : state,
      currency: meta.currency || null, src: 'yahoo',
    };
  });
  if (kind === 'KR') q.midnight = q.day === kstDay() ? q.prevClose : q.price;
  if (kind === 'US') q.midnight = q.at && q.at < midnightSec() ? q.price : await mid;
  return q;
}

// ── US ── 네이버의 마지막 체결 (정규장과 장외 가운데 늦은 것)
// 네이버 코드: 나스닥 AAPL.O, 그 밖은 KO·IONQ.K, 종류주는 BRKb. 어느 거래소인지 모르므로 모두 묻고 있는 것을 쓴다
async function naverUS(symbol) {
  const cls = symbol.match(/^([A-Z]+)[.-]([A-Z])$/), codes = cls ? [cls[1] + cls[2].toLowerCase()] : [symbol + '.O', symbol + '.K', symbol];
  const at = x => Date.parse(x?.localTradedAt) / 1000 || 0;
  const s = (await naverPoll('worldstock/stock', codes)).filter(x => codes.includes(x.reutersCode)).sort((a, b) => at(b) - at(a))[0];
  const info = s?.overMarketPriceInfo, close = num(s?.closePrice), over = at(info) > at(s) ? num(info.overPrice) : null;
  if (!(close > 0)) throw new Error('naver empty');
  const type = over ? info.tradingSessionType : '', on = over ? info.overMarketStatus === 'OPEN' : s.marketStatus === 'OPEN';
  return { price: over || close, at: at(over ? info : s), close, closeAt: at(s), prev: close - delta(s), type, name: s.stockName || null,
    state: !on ? 'CLOSED' : { PRE_MARKET: 'PRE', AFTER_MARKET: 'POST', OVERNIGHT: 'NIGHT' }[type] || 'REGULAR' };
}
async function usStock(symbol) {
  const code = symbol.replace(/^([A-Z]+)\.([A-Z])$/, '$1-$2'), t0 = midnightSec();   // 야후는 종류주를 BRK-B로 적는다
  const [y, n] = await Promise.all([yahoo(code, 'US').catch(e => ({ failed: e })), naverUS(symbol).catch(() => null)]);
  if (!y.failed) {
    // 네이버에 2분 넘게 더 늦은 체결이 있으면 그 가격. 등락의 기준은 그대로 둔다: 증권사도 주간거래의 등락은 마지막 정규장의 기준가(그 전 장의 종가)로 보여 준다
    if (n && n.at > y.at + 120) {
      if (y.at < t0) y.midnight = n.at < t0 ? n.price : await yahooMidnight(code).catch(() => y.midnight);   // 0시 뒤로 거래가 없었으면 지금 가격이 곧 0시의 가격
      Object.assign(y, { price: n.price, at: n.at, ...(y.state === 'CLOSED' && n.state === 'NIGHT' && { state: 'NIGHT' }) });
    }
    return y;
  }
  if (!n) throw y.failed;
  // 야후가 안 되면 네이버만으로. 프리마켓부터는 새 장이므로 마지막 정규장 종가와 비교한다
  const fresh = n.type === 'PRE_MARKET';
  return { price: n.price, at: n.at, prevClose: fresh ? n.close : n.prev, day: nyDay(fresh ? n.at : n.closeAt), regularClose: n.close, name: n.name, state: n.state, currency: 'USD', src: 'naver',
    midnight: n.at < t0 ? n.price : await yahooMidnight(code).catch(() => null) };
}

async function getQuote(key) {
  const today = kstDay(), hit = cache.get(key), same = hit && hit.today === today;
  if (same && Date.now() - hit.t < TTL) return hit.data;

  const [sym, market] = key.split(':');
  let data;
  try {
    if (market === 'KR') {
      try {
        data = await krNaver(sym);
      } catch (e) {
        for (const suffix of ['.KS', '.KQ']) {
          try { data = await yahoo(sym + suffix, 'KR'); break; } catch (e2) {}
        }
        if (!data) throw e;
      }
    } else if (market === 'FX') {
      data = await yahoo('KRW=X', 'FX');
    } else if (market === 'IDX') {
      const code = { '^KS11': 'KOSPI', '^KQ11': 'KOSDAQ' }[sym];
      data = code ? await naverIndex(code).catch(() => yahoo(sym, 'IDX')) : await yahoo(sym, 'IDX');
    } else {  // US
      data = await usStock(sym);
    }
  } catch (e) {
    // 실패 시: 캐시에 과거 성공값이 있으면 stale로 반환 (0시 가격은 날이 바뀌면 쓸 수 없다)
    if (hit) return { ...hit.data, ...(!same && { midnight: null }), stale: true };
    return { error: e.message || 'failed' };
  }
  cache.set(key, { t: Date.now(), today, data });
  return data;
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  const raw = String(req.query.symbols || '').trim();
  if (!raw) return res.status(400).json({ error: 'symbols required (e.g. 005930:KR,AAPL:US,USDKRW:FX)' });
  const keys = [...new Set(raw.split(',').map(s => s.trim()).filter(Boolean))].slice(0, 60);
  const today = kstDay();
  const results = await Promise.all(keys.map(k => getQuote(k).then(d => [k, d])));
  res.setHeader('Cache-Control', 's-maxage=5');
  return res.json({ quotes: Object.fromEntries(results), today, at: new Date().toISOString() });
}
