// 종목별 투자자 매매동향 — 네이버 모바일증권 /trend (장 마감 후 집계, 첫 줄 = 직전 거래일)
// GET /api/investor-flow?symbol=005930
// 응답: { symbol, data: [{ date, close, change, foreign, foreignHoldRatio, organ, individual, volume }, …] }
// 네이버의 종가는 애프터마켓까지의 마지막 가격이라, 가격과 등락은 정규장 종가로 바꿔 준다 (api/history2.js의 '국내 종가' 참고)
import { krHistory } from './history2.js';

const num = v => {
  if (v == null) return null;
  const n = Number(String(v).replace(/[+,\s%]/g, ''));
  return Number.isFinite(n) ? n : null;
};

async function trend(symbol) {
  const r = await fetch(`https://m.stock.naver.com/api/stock/${symbol}/trend`, { headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' }, signal: AbortSignal.timeout(8000) });
  const rows = r.ok ? await r.json() : null;
  return (Array.isArray(rows) ? rows : []).filter(d => /^\d{8}$/.test(d.bizdate || '')).map(d => {
    const code = d.compareToPreviousPrice?.code, change = num(d.compareToPreviousClosePrice) || 0;
    return {
      date: `${d.bizdate.slice(0, 4)}-${d.bizdate.slice(4, 6)}-${d.bizdate.slice(6, 8)}`,
      close: num(d.closePrice),
      change: code === '4' || code === '5' ? -Math.abs(change) : change,
      foreign: num(d.foreignerPureBuyQuant),
      foreignHoldRatio: num(d.foreignerHoldRatio),
      organ: num(d.organPureBuyQuant),
      individual: num(d.individualPureBuyQuant),
      volume: num(d.accumulatedTradingVolume),
    };
  });
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  const { symbol } = req.query;
  if (!symbol || !/^\d{6}$/.test(symbol)) return res.status(400).json({ error: 'invalid symbol (6-digit code required)' });
  const [data, closes] = await Promise.all([trend(symbol).catch(() => []), krHistory(symbol, 60).then(h => h.closes).catch(() => ({}))]);
  const days = Object.keys(closes).sort();
  for (const d of data) {
    const before = closes[days[days.indexOf(d.date) - 1]];
    if (before) Object.assign(d, { close: closes[d.date], change: closes[d.date] - before });
  }
  res.setHeader('Cache-Control', 's-maxage=300');
  return res.json({ symbol, data });
}
