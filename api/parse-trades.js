// 증권사 체결 알림·체결내역 스크린샷 → 거래 내역 자동 추출 (Claude 비전 + tool use)
// 요청(POST): { image: "<base64>", mediaType: "image/png" }
// 응답: { broker, account_type: "KR"|"US"|"UNKNOWN", date: "YYYY-MM-DD", trades: [{name, ticker?, action, qty, price, amount?}] }
export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' });

  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) return res.status(500).json({ error: 'ANTHROPIC_API_KEY 미설정' });

  // body 파싱 (문자열로 올 수도 있음)
  let body = req.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch { body = {}; } }
  let data = (body && body.image) || '';
  const mediaType = (body && body.mediaType) || 'image/png';
  if (!data) return res.status(400).json({ error: 'image required' });
  // data URL 접두사 제거
  data = String(data).replace(/^data:[^;]+;base64,/, '');

  // 화면에 연도가 없을 때 기준이 되도록 오늘 날짜(한국 시간)를 알려준다
  const today = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);

  const tool = {
    name: 'record_trades',
    description: '증권사 체결 알림 스크린샷에서 읽어낸 거래 내역을 기록한다.',
    input_schema: {
      type: 'object',
      properties: {
        broker: { type: 'string', description: '증권사 이름 (예: 키움증권). 모르면 빈 문자열.' },
        account_type: {
          type: 'string',
          enum: ['KR', 'US', 'UNKNOWN'],
          description: '국내주식 계좌면 KR, 미국주식 계좌면 US. 한글 종목명·원 단위면 KR.'
        },
        date: { type: 'string', description: '거래 날짜 YYYY-MM-DD. 카톡 상단 날짜 구분선(예: "2026년 6월 8일")을 기준으로 한다. 날짜가 보이지 않으면 빈 문자열.' },
        trades: {
          type: 'array',
          description: '체결 통보 1건당 거래 1개.',
          items: {
            type: 'object',
            properties: {
              name: { type: 'string', description: '종목명 (예: 삼성전자, KODEX 200, 쓰리빌리언)' },
              ticker: { type: 'string', description: '화면에 적혀 있을 때만: 국내는 6자리 종목코드(예: 005930), 미국은 티커(예: AAPL). 국내 종목코드가 화면에 없으면 추측하지 말고 생략.' },
              action: { type: 'string', enum: ['buy', 'sell'], description: '매수=buy, 매도=sell' },
              qty: { type: 'number', description: '체결 수량 (주). 주문 수량이 아님.' },
              price: { type: 'number', description: '체결단가(평균단가), 숫자만 (콤마·원 제거)' },
              amount: { type: 'number', description: '화면에 체결금액(거래금액)이 따로 적혀 있을 때만 그 숫자. 단가 × 수량으로 계산해서 넣지 말 것.' }
            },
            required: ['name', 'action', 'qty', 'price']
          }
        }
      },
      required: ['account_type', 'date', 'trades']
    }
  };

  const payload = {
    model: 'claude-opus-4-8',
    max_tokens: 8000,
    tools: [tool],
    tool_choice: { type: 'tool', name: 'record_trades' },
    messages: [{
      role: 'user',
      content: [
        { type: 'image', source: { type: 'base64', media_type: mediaType, data } },
        { type: 'text', text: `이 스크린샷은 증권사 체결 알림(카카오 알림톡 등) 또는 증권사 앱의 체결내역 화면입니다. 오늘은 ${today}(한국 시간)입니다.
증권사, 국내/해외 계좌 구분, 거래 날짜를 파악하고, 체결된 거래를 빠짐없이 record_trades 도구로 기록하세요.
- 각 체결 건의 종목명·매수매도·체결수량·평균단가를 화면에 적힌 그대로 옮깁니다. 숫자는 한 자리씩 확인하세요 (1과 7, 3과 8, 0과 6을 혼동하기 쉽습니다).
- 미체결·취소·정정·주문접수 줄과 합계 줄은 거래가 아니므로 뺍니다. 한 건을 두 번 적지 않습니다.
- 한글 종목명과 원 단위 단가면 국내(KR) 계좌입니다.` }
      ]
    }]
  };

  try {
    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01'
      },
      body: JSON.stringify(payload)
    });
    const d = await r.json();
    if (!r.ok) {
      console.log('[parse-trades] anthropic error', r.status, JSON.stringify(d).slice(0, 300));
      return res.status(502).json({ error: 'anthropic api error', detail: d?.error?.message || r.status });
    }
    // 거래가 많아 응답이 중간에 잘리면 일부만 담긴다 — 빠진 채로 넘기지 않는다
    if (d.stop_reason === 'max_tokens') {
      return res.status(502).json({ error: 'truncated', detail: '거래가 너무 많아 끝까지 읽지 못했습니다. 화면을 나눠서 찍어 주세요' });
    }
    const block = Array.isArray(d.content) ? d.content.find(b => b.type === 'tool_use') : null;
    if (!block) return res.status(502).json({ error: '추출 실패 (tool_use 없음)' });
    return res.json(block.input);
  } catch (e) {
    console.log('[parse-trades] fail', e.message);
    return res.status(500).json({ error: 'parse failed', detail: e.message });
  }
}
