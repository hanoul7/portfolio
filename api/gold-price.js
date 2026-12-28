// 전일 KST 15:30(UTC 06:30) 종가 캔들 찾기 — 항상 직전 영업일 15:30 기준
function findKstClose(timestamps, closes) {
  if (!timestamps || !closes) return null;
  const now = new Date();
  const kst = new Date(now.toLocaleString('en-US', { timeZone: 'Asia/Seoul' }));
  kst.setHours(15, 30, 0, 0);
  // 항상 어제 15:30 KST를 목표로 (오늘 15:30 이후여도 '전일비'는 어제 종가 기준)
  kst.setDate(kst.getDate() - 1);
  // 주말이면 금요일로
  while (kst.getDay() === 0 || kst.getDay() === 6) kst.setDate(kst.getDate() - 1);
  // KST 15:30을 UTC 타임스탬프로 변환 (KST = UTC+9)
  const targetUtc = Math.floor(new Date(kst.toISOString().slice(0, 10) + 'T06:30:00Z').getTime() / 1000);

  let bestIdx = -1, bestDiff = Infinity;
  for (let i = 0; i < timestamps.length; i++) {
    const diff = Math.abs(timestamps[i] - targetUtc);
    if (diff < bestDiff) { bestDiff = diff; bestIdx = i; }
  }
  // 30분(1800초) 이내 캔들만 유효
  if (bestIdx >= 0 && bestDiff <= 1800 && closes[bestIdx] > 0) return closes[bestIdx];
  return null;
}

// 한국 시각 오늘 0시 직전의 마지막 가격
const kstDay = () => new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 10);
const midnightSec = () => Date.parse(kstDay() + 'T00:00:00+09:00') / 1000;
function findMidnight(timestamps, closes) {
  if (!timestamps || !closes) return null;
  const t0 = midnightSec();
  for (let i = timestamps.length - 1; i >= 0; i--) if (timestamps[i] < t0 && closes[i] > 0) return closes[i];
  return null;
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');

  // 1) 현재가 조회 (기존 로직)
  const priceSources = [
    { url: 'https://query2.finance.yahoo.com/v8/finance/chart/GC=F?interval=1m&range=1d', label: 'query2/GC=F' },
    { url: 'https://query1.finance.yahoo.com/v8/finance/chart/GC=F?interval=1m&range=1d', label: 'query1/GC=F' },
    { url: 'https://query2.finance.yahoo.com/v8/finance/chart/XAU=X?interval=1m&range=1d', label: 'query2/XAU=X' },
  ];

  let price = 0, prevClose = 0, at = 0, source = '';
  const errors = [];

  for (const { url, label } of priceSources) {
    try {
      const r = await fetch(url, {
        headers: { 'User-Agent': 'Mozilla/5.0', 'Accept': 'application/json' }
      });
      const d = await r.json();
      const meta = d?.chart?.result?.[0]?.meta;
      const p = meta?.regularMarketPrice;
      const pc = meta?.chartPreviousClose || meta?.previousClose;
      if (p > 0) {
        price = p;
        prevClose = pc;
        at = meta.regularMarketTime || 0;
        source = label;
        console.log(`[gold-price] OK from ${label}: $${price}`);
        break;
      }
      errors.push(`${label}: price=${p} (status ${r.status})`);
    } catch(e) {
      errors.push(`${label}: ${e.message}`);
    }
  }

  if (!price) {
    console.log('[gold-price] all sources failed:', errors.join(' | '));
    return res.status(500).json({ error: 'gold price unavailable', details: errors });
  }

  // 2) KST 15:30 기준 전일종가와 오늘 0시 직전 가격 조회 (5분봉 5일치)
  let kstPrevClose = null, midnight = null;
  const histSources = [
    'https://query2.finance.yahoo.com/v8/finance/chart/GC=F?interval=5m&range=5d',
    'https://query1.finance.yahoo.com/v8/finance/chart/GC=F?interval=5m&range=5d',
    'https://query2.finance.yahoo.com/v8/finance/chart/XAU=X?interval=5m&range=5d',
  ];
  for (const url of histSources) {
    try {
      const r = await fetch(url, {
        headers: { 'User-Agent': 'Mozilla/5.0', 'Accept': 'application/json' }
      });
      const d = await r.json();
      const result = d?.chart?.result?.[0];
      const timestamps = result?.timestamp;
      const closes = result?.indicators?.quote?.[0]?.close;
      const found = findKstClose(timestamps, closes);
      midnight = midnight || findMidnight(timestamps, closes);
      if (found) { kstPrevClose = found; break; }
    } catch(e) {}
  }
  console.log(`[gold-price] kstPrevClose: $${kstPrevClose}`);

  if (at && at < midnightSec()) midnight = price;   // 0시 뒤로 거래가 없으면 변화도 없다
  return res.json({ price, prevClose, kstPrevClose, midnight, today: kstDay(), source });
}
