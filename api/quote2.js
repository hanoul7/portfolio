// /api/quote2 — 배치 시세 어댑터 (v1·v2 공용)
// GET /api/quote2?symbols=005930:KR,AAPL:US,USDKRW:FX
// 응답: { today: 한국 날짜, quotes: { "005930:KR": {price, prevClose, midnight, day, at, name, state, currency} | {error} } }
//
// 등락의 기준 두 가지 (현지 통화):
//   prevClose = 직전 정규장 종가 (HTS와 같음). day = 그 등락이 어느 날 장의 것인지 (현지 날짜)
//   midnight  = 한국 시각 오늘 0시 직전의 마지막 가격 (국내는 종가). 0시 뒤로 거래가 없으면 지금 가격과 같다
// KR = 네이버 폴링 우선(장전/장후 시간외 반영) → 야후 폴백. US/FX = 야후.
// 서버 캐시 10초. 심볼별 독립 — 하나가 실패해도 나머지는 정상 응답.

const cache = new Map();   // key → {t, today, data}
const TTL = 10 * 1000;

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
  if (m >= 510 && m < 540) return 'PRE';       // 08:30-09:00 장전
  if (m >= 540 && m < 930) return 'REGULAR';   // 09:00-15:30
  if (m >= 940 && m < 1080) return 'POST';     // 15:40-18:00 장후/단일가
  return 'CLOSED';
}

// ── KR: 네이버 폴링 ──
async function naverStock(code) {
  const r = await fetchWithTimeout(`https://polling.finance.naver.com/api/realtime/domestic/stock/${code}`, 4000);
  if (!r.ok) throw new Error('naver ' + r.status);
  const s = (await r.json())?.datas?.[0];
  if (!s) throw new Error('naver empty');
  const regular = num(s.closePriceRaw) ?? num(s.closePrice);
  // 직전 정규장 종가 = 정규가 − 부호 반영 등락폭
  const deltaRaw = num(s.compareToPreviousClosePriceRaw);
  const deltaPretty = num(s.compareToPreviousClosePrice);
  const code4 = s.compareToPreviousPrice?.code;
  let delta = 0;
  if (deltaRaw != null) delta = deltaRaw;
  else if (deltaPretty != null) delta = deltaPretty < 0 ? deltaPretty : ((code4 === '4' || code4 === '5') ? -deltaPretty : deltaPretty);
  const dateOf = v => /^\d{4}-\d\d-\d\d/.test(v || '') ? v.slice(0, 10) : '';
  const over = s.overMarketPriceInfo;
  return { regular, prev: regular ? regular - delta : null, day: dateOf(s.localTradedAt), over: num(over?.overPrice), overDay: dateOf(over?.localTradedAt), name: s.stockName || null };
}

// 오늘 국내 장이 열렸는지. open = true / false / null(알 수 없음), last = 오늘 전 마지막 거래일
// 휴장일에는 네이버가 지난 장의 값을 그대로 주므로 삼성전자 일봉과 견줘 가린다.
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
      if (!early && rows.some(r => r.day === today)) open = true;
      // 오늘 봉이 아직 없으면 등락의 기준이 마지막 종가인지(오늘 장) 그 전 종가인지(지난 장)로 가린다
      else if (!early && ref && ref.prev === before.close && ref.regular !== before.close) open = true;
      else if (!early && ref && ref.regular === before.close && ref.prev !== before.close) open = false;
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
  const over = s.over > 0 && (!s.overDay || s.overDay === today) ? s.over : null;   // 지난 장의 시간외 가격은 쓰지 않는다
  const extended = session === 'PRE' || session === 'POST';
  const price = extended ? (over || s.regular) : (s.regular || s.over);
  if (!(price > 0)) throw new Error('naver no price');
  let prevClose = s.prev;
  if (session === 'PRE' && over && s.regular) { prevClose = s.regular; day = today; }   // 장전 시간외는 마지막 종가 대비
  return {
    price, prevClose, midnight: day === today ? prevClose : price, day,
    regularClose: s.regular, name: s.name, state: session, currency: 'KRW', src: 'naver',
  };
}

// ── 야후 공통 (US 주식 / KR 폴백 / FX) ──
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
    if (state === 'REGULAR' && kind !== 'FX' && now > tp.regular.start + 1800 && dayOf(seen) !== dayOf(now)) state = 'CLOSED';
    const extended = state !== 'REGULAR' && last >= 0;   // 정규장이 아니면 시간외를 포함한 마지막 봉
    return {
      price: extended ? closes[last] : meta.regularMarketPrice, at: extended ? ts[last] : at,
      // HTS 기준: 직전 정규장 종가. 정규장 중·장외 모두 chartPreviousClose가 그 값.
      prevClose: meta.chartPreviousClose || meta.previousClose || null,
      // 오늘 봉이 하나도 없으면(프리마켓이 막 열림) 등락은 새 장의 것이다
      day: last < 0 && tp?.regular ? dayOf(tp.regular.start) : seen ? dayOf(seen) : '',
      regularClose: meta.regularMarketPrice,
      name: meta.longName || meta.shortName || null,
      state: kind === 'FX' ? 'FX' : state,
      currency: meta.currency || null, src: 'yahoo',
    };
  });
  if (kind === 'KR') q.midnight = q.day === kstDay() ? q.prevClose : q.price;
  if (kind === 'US') q.midnight = q.at && q.at < midnightSec() ? q.price : await mid;
  return q;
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
    } else {  // US
      data = await yahoo(sym, 'US');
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
