// 증권사 파일(거래내역·잔고) 넣기. 📔 일지에서 '증권사 파일 올리기'를 누르면 불러온다
const broker = (() => {
'use strict';
// ── 1. PDF 읽기 ──
// PDF에는 표가 없고 글자와 선이 놓인 자리만 있다. pdf.js로 그 자리를 꺼내 표를 되살린다 (쓸 때만 pdf/ 폴더에서 불러온다).
// 칸은 세로선이나 위아래로 이어지는 빈 틈으로, 줄은 가로선이나 줄 간격으로 나눈다. 나누는 방법이 여럿이면 모두 만들어 두고(ways)
// '수량×단가=금액'이 가장 많이 맞는 것을 understand가 고른다. 비밀번호는 여기서 여는 데만 쓰고 어디에도 남기지 않는다
let pdfLib = null;
const loadPdf = () => pdfLib = pdfLib || import(new URL('pdf/pdf.js', document.baseURI).href).then(lib => { lib.GlobalWorkerOptions.workerSrc = new URL('pdf/worker.js', document.baseURI).href; return lib; })
  .catch(() => { pdfLib = null; throw fail('PDF를 읽는 부품을 받지 못했습니다. 인터넷 연결을 확인하고, 새로고침한 뒤 다시 골라 주세요. 계속 안 되면 브라우저를 새 버전으로 바꿔 주세요'); });

async function readPdf(b, passes = [], tell = () => {}) {
  const lib = await loadPdf(), worker = new lib.PDFWorker();
  try {
    let doc = null, err = null;
    for (const password of ['', ...passes]) {
      const task = lib.getDocument({ data: b.slice(), password, worker, cMapUrl: new URL('pdf/cmaps/', document.baseURI).href, cMapPacked: true, maxImageSize: 4096, disableFontFace: true, useSystemFonts: false, useWasm: false, isOffscreenCanvasSupported: false, isImageDecoderSupported: false, verbosity: 0 });
      try { doc = await task.promise; break; } catch(e) { err = e; task.destroy().catch(() => {}); if (e.name !== 'PasswordException') break; }
    }
    if (!doc) throw err.name === 'PasswordException' ? Object.assign(fail(passes.length ? '비밀번호가 맞지 않습니다' : '비밀번호가 걸린 PDF입니다'), { locked: true }) : fail(/encrypt|security handler/i.test(err.message) ? '이 PDF의 잠금 방식은 열 수 없습니다. 증권사 화면에서 엑셀이나 CSV로 저장해 주세요' : 'PDF를 열지 못했습니다. 파일이 깨지지 않았는지 확인해 주세요');
    if (doc.numPages > 2000) throw fail('쪽수가 너무 많습니다. 기간을 나눠 받아 주세요');
    const pages = [];
    for (let n = 1; n <= doc.numPages; n++) { if (n % 5 === 1 && doc.numPages > 5) tell(n, doc.numPages); const page = await doc.getPage(n); pages.push(await marksOf(page, lib.OPS)); page.cleanup(); }
    return pdfTables(pages);
  } finally { worker.destroy(); }
}

// ── 글자와 선의 자리 ── 왼쪽 위가 0이고 아래로 갈수록 커진다
const times = (a, b) => [a[0] * b[0] + a[2] * b[1], a[1] * b[0] + a[3] * b[1], a[0] * b[2] + a[2] * b[3], a[1] * b[2] + a[3] * b[3], a[0] * b[4] + a[2] * b[5] + a[4], a[1] * b[4] + a[3] * b[5] + a[5]];
const spot = (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
async function marksOf(page, OPS) {
  const { fnArray, argsArray } = await page.getOperatorList(), view = page.getViewport({ scale: 1 }), ids = new Set(), START = [1, 0, 0, 1, 0, 0];
  fnArray.forEach((f, i) => { if (f === OPS.setFont) ids.add(argsArray[i][0]); else if (f === OPS.setGState) for (const [k, v] of argsArray[i][0]) if (k === 'Font') ids.add(v[0]); });
  const fonts = new Map(await Promise.all([...ids].map(id => Promise.race([new Promise(ok => page.commonObjs.get(id, f => ok([id, f]))), new Promise(ok => setTimeout(ok, 8000, [id, null]))]))));
  const glyphs = [], segs = [], stack = [], strokes = new Set([OPS.stroke, OPS.closeStroke, OPS.fillStroke, OPS.eoFillStroke, OPS.closeFillStroke, OPS.closeEOFillStroke]), images = new Set([OPS.paintImageXObject, OPS.paintInlineImageXObject, OPS.paintImageMaskXObject, OPS.paintSolidColorImageMask]);
  let s = { m: view.transform, tm: START, x: 0, y: 0, lx: 0, ly: 0, size: 0, dir: 1, unit: 0.001, tall: false, cs: 0, ws: 0, hs: 1, lead: 0, rise: 0, clip: [0, 0, view.width, view.height] };
  let block = 0, cutting = false;
  const push = () => stack.push({ ...s }), pop = () => { if (stack.length) s = stack.pop(); }, move = (x, y) => { s.x = s.lx += x; s.y = s.ly += y; };
  const font = (id, size) => { const f = fonts.get(id) || {}; Object.assign(s, { size: Math.abs(size), dir: size < 0 ? -1 : 1, unit: (f.fontMatrix || [0.001])[0], tall: !!f.vertical }); };
  // 보이는 범위 (칸보다 긴 글을 칸에 맞춰 잘라 보이게 하는 문서가 많다)
  const clip = box => { if (!box || !box.every(Number.isFinite)) return; const p = [[0, 1], [2, 1], [0, 3], [2, 3]].map(([i, j]) => spot(s.m, box[i], box[j])), xs = p.map(q => q[0]), ys = p.map(q => q[1]); s.clip = [Math.max(s.clip[0], Math.min(...xs)), Math.max(s.clip[1], Math.min(...ys)), Math.min(s.clip[2], Math.max(...xs)), Math.min(s.clip[3], Math.max(...ys))]; };
  // 채운 네모가 가늘면 선 하나로, 넓으면 (칸의 바탕색) 네 변으로 본다
  const box = (x, y, x2, y2) => { const w = x2 - x, h = y2 - y; if (w <= 2.5 || h <= 2.5) segs.push(w < h ? [(x + x2) / 2, y, (x + x2) / 2, y2] : [x, (y + y2) / 2, x2, (y + y2) / 2]); else segs.push([x, y, x2, y], [x, y2, x2, y2], [x, y, x, y2], [x2, y, x2, y2]); };
  const shape = (pts, round, stroke) => {
    const p = pts.map(q => spot(s.m, q[0], q[1])), xs = p.map(q => q[0]), ys = p.map(q => q[1]), x = Math.min(...xs), x2 = Math.max(...xs), y = Math.min(...ys), y2 = Math.max(...ys);
    if (!round && !stroke && p.every(q => Math.min(q[0] - x, x2 - q[0]) < 0.6 && Math.min(q[1] - y, y2 - q[1]) < 0.6)) box(x, y, x2, y2);
    else if (stroke) for (let i = 1; i < p.length; i++) if (!pts[i][2]) segs.push([...p[i - 1], ...p[i]]);
  };
  for (let i = 0; i < fnArray.length; i++) {
    const a = argsArray[i];
    switch (fnArray[i]) {
      case OPS.save: push(); break;
      case OPS.restore: case OPS.paintFormXObjectEnd: case OPS.endAnnotation: pop(); break;
      case OPS.transform: s.m = times(s.m, a); break;
      case OPS.paintFormXObjectBegin: push(); if (a[0]) s.m = times(s.m, a[0]); if (a[1]) clip([...a[1]]); break;
      case OPS.clip: case OPS.eoClip: cutting = true; break;
      case OPS.beginAnnotation: push(); s.m = times(times(view.transform, a[2]), a[3]); break;
      case OPS.beginText: block = i; Object.assign(s, { tm: START, x: 0, y: 0, lx: 0, ly: 0 }); break;
      case OPS.setTextMatrix: Object.assign(s, { tm: a[0], x: 0, y: 0, lx: 0, ly: 0 }); break;
      case OPS.moveText: move(a[0], a[1]); break;
      case OPS.setLeadingMoveText: s.lead = a[1]; move(a[0], a[1]); break;
      case OPS.setLeading: s.lead = -a[0]; break;
      case OPS.nextLine: move(0, s.lead); break;
      case OPS.setCharSpacing: s.cs = a[0]; break;
      case OPS.setWordSpacing: s.ws = a[0]; break;
      case OPS.setHScale: s.hs = a[0] / 100; break;
      case OPS.setTextRise: s.rise = a[0]; break;
      case OPS.setFont: font(a[0], a[1]); break;
      case OPS.setGState: for (const [k, v] of a[0]) if (k === 'Font') font(v[0], v[1]); break;
      case OPS.showText: {
        const m = times(s.m, s.tm), hs = s.hs * s.dir, wide = s.size * s.unit, h = Math.hypot(m[2], m[3]) * s.size, way = [Math.sign(hs) * m[0], Math.sign(hs) * m[1]], len = Math.hypot(...way) || 1;
        const turn = Math.abs(way[1]) < 0.05 * len ? (way[0] > 0 ? 0 : 2) : Math.abs(way[0]) < 0.05 * len ? (way[1] > 0 ? 1 : 3) : -1;   // 글자가 누운 방향. 비스듬한 글자(워터마크)는 -1
        let x = 0;
        for (const g of a[0]) {
          if (typeof g === 'number') { x -= g * s.size / 1000; continue; }
          const w = g.width * wide, [gx, gy] = spot(m, s.x + x * hs, s.y + s.rise);
          if (turn >= 0 && !s.tall && g.unicode && h > 1) glyphs.push({ t: g.unicode, x: gx, y: gy, w: Math.abs(w * hs) * len, h, turn, k: i, b: block, clip: s.clip });
          x += w + ((g.isSpace ? s.ws : 0) + s.cs) * s.dir;
        }
        s.x += x * hs;
        break;
      }
      case OPS.constructPath: {
        const [op, [d], size] = a, stroke = strokes.has(op);
        if (cutting) { cutting = false; if (size) clip([...size]); }
        if (!d || op === OPS.endPath) break;
        let pts = [], round = false;
        const flush = () => { if (pts.length > 1) shape(pts, round, stroke); pts = []; round = false; };
        for (let j = 0; j < d.length;) {
          const c = d[j++];
          if (c === 0) { flush(); pts.push([d[j], d[j + 1]]); j += 2; }
          else if (c === 1) { pts.push([d[j], d[j + 1]]); j += 2; }
          else if (c === 4) { if (pts.length) pts.push([...pts[0].slice(0, 2)]); }
          else { const k = c === 2 ? 4 : 2; pts.push([d[j + k], d[j + k + 1], true]); round = true; j += k + 2; }
        }
        flush();
        break;
      }
      default: if (images.has(fnArray[i])) { const p = [spot(s.m, 0, 0), spot(s.m, 1, 1)], x = p.map(q => q[0]).sort((a, b) => a - b), y = p.map(q => q[1]).sort((a, b) => a - b); if (x[1] - x[0] <= 2.5 || y[1] - y[0] <= 2.5) box(x[0], y[0], x[1], y[1]); }
    }
  }
  return upright(glyphs, segs, view.width, view.height);
}
// 쪽이 옆으로 누워 있으면 글자가 가장 많이 향한 쪽으로 돌려 세운다
function upright(glyphs, segs, W, H) {
  const n = [0, 0, 0, 0];
  for (const g of glyphs) n[g.turn]++;
  const q = n.indexOf(Math.max(...n)), spin = [(x, y) => [x, y], (x, y) => [y, W - x], (x, y) => [W - x, H - y], (x, y) => [H - y, x]][q], hs = [], vs = [];
  for (const [x, y, x2, y2] of segs.map(([a, b, c, d]) => [...spin(a, b), ...spin(c, d)])) {
    const w = Math.abs(x - x2), h = Math.abs(y - y2);   // 점선은 점 하나하나가 따로 그려져 있어 가로·세로 양쪽으로 이어 본다
    if (h < 1) hs.push({ p: (y + y2) / 2, a: Math.min(x, x2), b: Math.max(x, x2) });
    if (w < 1 || (w < 2.5 && h < 2.5)) vs.push({ p: (x + x2) / 2, a: Math.min(y, y2), b: Math.max(y, y2) });
  }
  const near = g => g.b + '/' + Math.round(g.y), all = glyphs.filter(g => g.turn === q).map(g => {
    const [x, y] = spin(g.x, g.y), [a, b] = [spin(g.clip[0], g.clip[1]), spin(g.clip[2], g.clip[3])], x1 = Math.min(a[0], b[0]), x2 = Math.max(a[0], b[0]), c = x + g.w / 2, up = y - g.h * 0.3;
    return { t: g.t, x, y, w: c > x1 && c < x2 ? Math.min(g.w, x2 - x) : g.w, h: g.h, k: g.k, b: g.b, x0: x, hid: up < Math.min(a[1], b[1]) - 0.2 * g.h || up > Math.max(a[1], b[1]) + 0.2 * g.h, edge: c < x1 - 0.1 * g.h ? x1 : c > x2 + 0.1 * g.h ? x2 : null };
  });
  // 칸 끝에서 잘려 보이지 않는 글자는, 같은 글의 다른 글자가 보이면 칸 끝에 붙여 두고 (이름을 온전히 읽는다) 모두 가려졌으면 뺀다
  const seen = new Set(all.filter(g => !g.hid && g.edge === null).map(near)), shown = all.filter(g => !g.hid && (g.edge === null || seen.has(near(g)))), use = shown.length > all.length * 0.6 ? shown : all.map(g => ({ ...g, edge: null }));
  return { glyphs: use.map(({ hid, edge, ...g }) => edge === null ? g : { ...g, x: edge, w: 0, w0: g.w, cut: true }), hs: bars(hs), vs: bars(vs), W: q % 2 ? H : W, H: q % 2 ? W : H };
}
// 같은 자리의 선을 하나로 모으고, 끊어 그린 것은 잇는다
function bars(list) {
  const out = [];
  let group = [];
  const flush = () => {
    if (!group.length) return;
    const p = total(group, s => s.p) / group.length;
    let now = null;
    for (const s of group.sort((x, y) => x.a - y.a)) if (now && s.a <= now.b + 3) now.b = Math.max(now.b, s.b); else out.push(now = { p, a: s.a, b: s.b });
    group = [];
  };
  for (const s of list.sort((x, y) => x.p - y.p)) { if (group.length && s.p - group[0].p > 1.6) flush(); group.push(s); }
  flush();
  return out.filter(s => s.b - s.a > 5);
}

// ── 글자 → 낱말 → 줄 ──
const EM = 0.6;   // 글자 크기의 이만큼 넘게 벌어지면 다른 칸일 수 있다고 본다
const mid = l => l.sort((a, b) => a - b)[l.length >> 1] || 0;
function linesOf(pg, page, loose) {
  const lines = [];
  for (const g of pg.glyphs) {
    const l = lines.slice(-5).find(l => Math.abs(l.y - g.y) < 0.4 * Math.min(l.h, g.h) && Math.max(l.h, g.h) < 2 * Math.min(l.h, g.h));
    if (/^[\s\u200b\ufeff\u2500-\u257f]*$/.test(g.t)) { if (l) l.sp.push(g); continue; }
    if (l) l.g.push(g); else lines.push({ page, pg, y: g.y, h: g.h, g: [g], sp: [] });
  }
  for (const l of lines) {
    const mark = l.y - l.h * 0.3;
    l.cuts = pg.vs.filter(v => v.a <= mark && v.b >= mark).map(v => v.p);
    l.words = [];
    // 굵게 보이려고 같은 글자를 겹쳐 찍은 것은 하나만 둔다
    const list = l.g.sort((a, b) => a.x - b.x).filter((g, i, a) => g.cut || !a.slice(Math.max(0, i - 3), i).some(o => o.t === g.t && Math.abs(o.x - g.x) < 0.15 * g.h)), over = (a, b) => a.k !== b.k && a.x + a.w - b.x > 0.4 * Math.min(a.w, b.w);
    // 칸보다 긴 글이 옆 칸의 글 위에 겹쳐 있으면 글자가 뒤섞인다. 따로 찍은 글끼리 나눠 읽는다
    if (list.some((g, i) => i && over(list[i - 1], g))) { const from = new Map(); for (const g of list) if (!from.has(g.k)) from.set(g.k, g.x); list.sort((a, b) => from.get(a.k) - from.get(b.k) || a.k - b.k || a.x - b.x); }
    let w = null, last = null;
    const right = g => g.cut && g.x0 + g.w0 / 2 > g.x;   // 칸의 오른쪽 끝에서 잘려 보이지 않는 글자
    for (const g of list) {
      if (w && right(g)) w.x2 = Math.max(w.x, Math.min(w.x2, g.x));
      if (last && g.cut && last.b === g.b) { w.t += (g.x0 - last.x0 - (last.w0 || last.w) > loose * l.h ? ' ' : '') + g.t; w.g.push(last = g); continue; }
      const from = last && last.x + last.w / 2, to = g.x + g.w / 2;   // 칸보다 긴 글이 세로선을 넘어간 것은 한 낱말로 둔다
      if (!w || (right(last) && !g.cut && last.b !== g.b) || g.x - w.x2 > loose * l.h || over(last, g) || ((last.k !== g.k || g.x - w.x2 > 0.1 * l.h) && l.cuts.some(c => c > from && c < to))) l.words.push(w = { x: g.x, x2: g.x, g: [], t: '' });
      w.g.push(last = g); w.x2 = Math.max(w.x2, g.x + g.w); w.t += g.t;
    }
    for (const w of l.words) Object.assign(w, { t: w.t.normalize('NFC').replace(/[\uff01-\uff5e]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xfee0)), c: (w.x + w.x2) / 2, k: w.g[0].k, z: w.g[w.g.length - 1].k, full: right(w.g[w.g.length - 1]), g: null });
    l.words.sort((a, b) => a.x - b.x);
    // 앞 낱말과 띄어쓰기 하나로 떨어진 것인지 (빈칸의 폭이 글자만 한 글꼴도 있다)
    l.words.forEach((w, i) => { const p = l.words[i - 1], gap = p ? w.x - p.x2 : Infinity; w.near = !(p && p.full && w.x > p.x2) && (gap <= EM * l.h || (gap < 1.3 * l.h && p.z === w.k && l.sp.filter(s => s.k === w.k && s.x > p.x2 - 0.1 * l.h && s.x < w.x).length === 1)); });
    delete l.g; delete l.sp;
  }
  // 표 위에 크게 찍힌 글('사본' 같은 워터마크)은 뺀다: 작은 글로 된 줄과 겹쳐 있는 두 배 넘게 큰 글
  const row = l => [l.words[0].x, l.words[l.words.length - 1].x2];
  return lines.filter(l => !lines.some(o => o.h * 2 < l.h && o.y > l.y - l.h && o.y < l.y + 0.2 * l.h && apart(row(o), row(l)) < 0));
}
// 띄어쓰기로만 떨어진 낱말들을 한 덩어리로 묶고, 어떤 줄인지 본다
function sortLines(lines) {
  // 칸의 글을 띄어쓰기까지 통째로 찍는 문서인지 → 그렇다면 따로 찍은 글은 다른 칸이다. (한 줄을 통째로 찍는 문서는 넓은 틈도 함께 찍는다)
  const pairs = list => list.flatMap(l => l.words.slice(1).map((w, i) => ({ near: w.near, one: l.words[i].z === w.k }))), tight = pairs(lines).filter(p => p.near), rows = pairs(lines.filter(l => l.words.filter(w => num(w.t) !== null).length > 1));
  const whole = tight.filter(p => p.one).length > Math.max(2, tight.length * 0.05) && rows.filter(p => p.one && !p.near).length <= rows.length * 0.02;
  for (const l of lines) {
    l.runs = [];
    for (const w of l.words) {
      const r = l.runs[l.runs.length - 1];
      if (r && w.near && (!whole || r.z === w.k) && (whole || !l.cuts.some(c => c > r.x2 - 0.5 && c < w.x + 0.5))) Object.assign(r, { t: r.t + ' ' + w.t, x2: w.x2, z: w.z }); else l.runs.push({ ...w });
      w.part = whole ? l.runs[l.runs.length - 1] : w;
    }
    l.parts = whole ? l.runs : l.words;
    const nums = l.words.filter(w => num(w.t) !== null).length;
    l.text = l.words.map(w => w.t).join(' ');
    l.dated = l.runs.some(r => dayOf(r.t)) || l.words.some(w => dayOf(w.t));
    const foot = PAGE_NO.test(l.text);
    l.data = !foot && l.runs.length > 2 && nums + l.dated > 1;
    l.rich = l.data || (!foot && l.dated && nums > 1);
    const heads = new Set([...l.runs, ...l.words].map(r => roleOf(r.t)).filter(Boolean)).size, known = new Set(flat(l.text).match(HEAD_WORD) || []).size;
    l.info = isInfo(l.runs.map(r => r.t));
    l.head = l.runs.length > 2 && nums < 2 && !l.dated && Math.max(heads, known) > 2 && !l.info;
  }
  return whole;
}
const PAGE_NO = /(^|[^\d.,/])\d{1,4}\s*(\/|of)\s*\d{1,4}\s*(쪽|페이지|pages?)?\s*[)\]]?$/i;   // '1 / 5', 'Page 1 of 5'
const HEAD_WORD = /(거래|체결|매매|주문|결제|수도|처리|입고|출고|매수|매도)?(일자|일시|날짜|시간|시각)|종목|상품명|증권명|수량|좌수|주수|단가|체결가|현재가|금액|대금|수수료|제비용|세금|세액|거래세|소득세|잔고|잔액|예수금|구분|적요|내용|통화|환율|손익|수익률|평가|date|name|symbol|code|qty|quantity|price|amount|balance|fee|tax|currency|side/g;

// ── 줄 → 표 ── 제목 줄이 같은 표가 쪽마다 이어지면 하나로 잇는다
function pdfTables(pages) {
  const all = pages.flatMap(p => p.glyphs).filter(g => g.t.trim());
  if (!all.length) throw fail('글자가 없는 PDF입니다 (사진으로 된 문서). 증권사 화면에서 엑셀이나 CSV로 저장해 주세요');
  if (all.filter(g => /[가-힣ㄱ-ㅎ\d!-~\u00a0-\u00ff\u2010-\u22ff\u3000-\u33ff\uff00-\uffef]/.test(g.t)).length < all.length * 0.7) throw fail('글자를 꺼낼 수 없게 만든 PDF입니다. 증권사 화면에서 엑셀이나 CSV로 저장해 주세요');
  // 글자 사이를 벌려 쓴 문서는 그 간격만큼 더 벌어져야 다른 낱말이다
  const gaps = [];
  for (const p of pages) { p.glyphs.sort((a, b) => a.y - b.y || a.x - b.x); p.glyphs.slice(0, 3000).forEach((g, i, l) => { const n = l[i + 1]; if (n && n.y === g.y && g.t.trim() && n.t.trim()) { const d = (n.x - g.x - g.w) / g.h; if (d > -0.3 && d < EM) gaps.push(d); } }); }
  // 한 칸의 글을 한꺼번에 찍는 단위: 명령 하나, 글자마다 명령을 따로 쓰는 문서는 글 묶음 하나
  const per = k => all.length / new Set(pages.flatMap((p, i) => p.glyphs.map(g => i + '/' + g[k]))).size;
  if (per('k') < 2.5) for (const p of pages) for (const g of p.glyphs) g.k = g.b;
  const loose = Math.max(0.15, Math.min(0.45, mid(gaps) + 0.15)), lines = pages.flatMap((p, i) => linesOf(p, i, loose));
  const whole = sortLines(lines);
  markHeads(lines);
  markNotes(lines);
  const blocks = [];
  let cur = null, cap = [];
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (!l.head) { (cur ? cur.lines : cap).push(l); continue; }
    const group = l.head, text = flat(group.map(x => x.text).join('')).replace(/[^\p{L}]/gu, '');
    i += group.length - 1;
    const same = cur && (cur.text === text || (Math.min(cur.text.length, text.length) > 0.8 * Math.max(cur.text.length, text.length) && (cur.text.includes(text) || text.includes(cur.text))));
    if (same && !shifted(cur.head, group)) { cur.lines.push(...group); continue; }
    if (cur) { const k = cur.lines.findLastIndex(x => x.data || x.head); cap = cur.lines.splice(k + 1); }
    blocks.push(cur = { text, cap, head: group, lines: [...group], more: same, whole });
    cap = [];
  }
  if (!cur) blocks.push({ text: '', cap: [], head: [], lines: cap, whole });
  const real = blocks.filter(b => b.lines.some(l => l.data)), out = [];
  for (const b of real.length ? real : blocks.slice(-1)) {
    const ways = waysOf(b), last = out[out.length - 1], cap = capRows(b.cap), names = w => flat(w.rows.slice(0, w.heads).map(r => r.join('|')).join('/'));
    // 제목은 같은데 칸의 자리가 달라진 쪽: 칸을 따로 나눈 뒤에 이어 붙인다
    if (b.more && last && [...last.ways].every(([k, w]) => { const n = ways.get(k); return n && n.rows[0].length === w.rows[0].length && names(n) === names(w); })) {
      for (const [k, w] of last.ways) { const n = ways.get(k), fill = Array(Math.max(0, w.rows[0].length - 1)).fill(''); w.rows.push(...cap.map(r => [...fill, r.join(' ')]), ...n.rows.slice(n.heads)); }
    } else out.push({ page: b.lines[0].page + 1, cap, ways });
  }
  return out.map(t => {
    const seen = new Set(), ways = [...t.ways.values()].map(w => [...t.cap, ...w.rows]).filter(rows => { const id = JSON.stringify(rows), old = seen.has(id); seen.add(id); return !old; });
    return { name: out.length > 1 ? `${t.page}쪽` : '', rows: ways[0], ways };
  });
}
// 제목 낱말들의 가로 자리가 앞의 제목과 달라졌는지
const shifted = (a, b) => { const x = a.flatMap(l => l.words.map(w => w.x)), y = b.flatMap(l => l.words.map(w => w.x)); return x.length === y.length && x.filter((v, i) => Math.abs(v - y[i]) > 0.5 * a[0].h).length > x.length * 0.1; };
const close = (a, b, n) => !!a && !!b && a.page === b.page && b.y - a.y < n * a.h;
// 제목이 여러 줄이면 함께 묶는다 (칸 안에서 줄이 바뀐 제목, 묶음 제목, 한 거래를 두 줄로 적는 표)
function markHeads(lines) {
  const plain = x => !x.dated && !x.data && !x.info && !/\d/.test(x.text) && x.runs.every(r => r.t.length < 13), split = (a, b) => a.pg.hs.some(s => s.p > a.y && s.p < b.y - b.h * 0.5 && s.b - s.a > a.pg.W * 0.3);
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].head) continue;
    let a = i, z = i;
    for (let k = i + 1; k < lines.length && k - z < 4 && (lines[k].head ? close(lines[k - 1], lines[k], 3) : plain(lines[k]) && close(lines[k - 1], lines[k], 1.7)); k++) if (lines[k].head) z = k;
    while (a > i - 3 && close(lines[a - 1], lines[a], 2.4) && !lines[a - 1].head && plain(lines[a - 1]) && (lines[a - 1].runs.length > 1 || close(lines[a - 1], lines[a], 0.8))) a--;
    while (close(lines[z], lines[z + 1], 1.5) && plain(lines[z + 1]) && (close(lines[z], lines[z + 1], 0.8) || (lines[z + 1].runs.length > 1 && !split(lines[z], lines[z + 1])))) z++;
    const group = lines.slice(a, z + 1);
    group.forEach(x => { x.head = group; });
    i = z;
  }
}
// 표에서 떨어져 있는 줄(쪽의 머리글·바닥글, 안내문)을 표시하고, 쪽마다 같은 자리에 되풀이되는 것은 뺀다
function markNotes(lines) {
  const mask = l => /계좌/.test(l.text) ? flat(l.text) : flat(l.text).replace(/\d+/g, '#'), pages = [...groupBy(lines, l => l.page).values()], inside = l => l.head || l.data;
  // 거래처럼 보이는 줄(rich)은 쪽수 말고는 글자까지 똑같아야 되풀이로 본다. 같은 종목의 거래가 쪽마다 같은 자리에 올 수 있다
  const exact = l => l.words.map(w => /^\d{1,4}$/.test(w.t) ? '#' : w.t).join(' '), same = (l, other) => !!other && other.some(o => Math.abs(o.y - l.y) < 2 && (l.rich || o.rich ? exact(o) === exact(l) : mask(o) === mask(l)));
  const steps = pages.flatMap(p => p.slice(1).flatMap((l, i) => inside(l) && inside(p[i]) ? [l.y - p[i].y] : [])).sort((a, b) => a - b), step = steps[Math.floor(steps.length * 0.9)] || 0;   // 거래와 거래 사이의 간격 (한 거래가 여러 줄이면 그 안의 간격은 더 좁다)
  pages.forEach((mine, n) => {
    const far = 1.6 * Math.max(step, 1.3 * mine[0].h), next = [pages[n - 1], pages[n + 1]];
    // 날짜나 쪽수가 적힌 머리글·바닥글은 거래처럼 보인다. 맨 위나 맨 아래에 떨어져 있고 옆 쪽의 같은 자리에도 있으면 거래가 아니다
    for (const list of [mine, [...mine].reverse()]) {
      const k = list.findIndex((l, i) => i && Math.abs(l.y - list[i - 1].y) > far), edge = list.slice(0, Math.max(k, 0));
      if (edge.length < 5 && !edge.some(l => l.head) && edge.every(l => next.some(o => same(l, o)))) edge.forEach(l => { l.note = true; l.data = l.rich = false; });
    }
    const a = mine.findIndex(inside), z = mine.findLastIndex(inside);
    if (a < 0) { mine.forEach(l => { l.note = true; }); return; }
    for (let i = a - 1, l = mine[a]; i >= 0; i--) { if (l.head || l.note || l.y - mine[i].y > far) mine[i].note = true; l = mine[i]; }
    for (let i = z + 1, l = mine[z]; i < mine.length; i++) { if (l.note || mine[i].y - l.y > far || mine[i].info) mine[i].note = true; l = mine[i]; }
  });
  pages.forEach((mine, n) => { if (n) for (const l of mine) if (l.note && same(l, pages[n - 1].filter(o => o.note))) l.gone = true; });
  for (let i = lines.length - 1; i >= 0; i--) if (lines[i].gone) lines.splice(i, 1);
}

// ── 칸 ──
// 글자가 덮은 가로 구간들. n줄까지는 걸쳐 있어도 틈으로 본다
function cover(spans, n) {
  const ev = spans.flatMap(([a, b]) => b > a ? [[a, 1], [b, -1]] : []).sort((x, y) => x[0] - y[0] || x[1] - y[1]), out = [];
  let k = 0;
  for (const [x, d] of ev) { const was = k > n; k += d; if (!was && k > n) out.push([x, x]); else if (was && k <= n) out[out.length - 1][1] = x; }
  return out;
}
const apart = (p, q) => Math.max(q[0] - p[1], p[0] - q[1]);   // 두 구간 사이의 틈 (겹치면 음수)
const nearest = (list, s) => { let k = -1, best = Infinity; list.forEach((c, i) => { if (!c) return; const d = apart(c, s); if (d < best - 1e-6) { best = d; k = i; } }); return k; };
const range = w => [w.x, w.x2];
// 세로선이 없는 표: 거래 줄의 글자가 모두 비켜 가는 틈으로 칸을 나누고, 제목을 차례대로 짝짓는다 → [{ d: 값의 자리, t: 제목의 자리 }]
function gapCols(b) {
  const texts = l => l.words.map(w => w.t), inner = b.lines.filter(l => !l.head && !l.note && !l.info && !isTotal(texts(l))), body = inner.filter(l => l.data);
  if (!body.length) return null;
  const wide = Math.max(...body.map(l => l.words[l.words.length - 1].x2)) - Math.min(...body.map(l => l.words[0].x)), slim = l => l.runs.every(r => r.x2 - r.x < wide * 0.4);
  // 두 줄로 적은 거래의 둘째 줄처럼 숫자가 적은 줄도 칸을 찾는 데 쓴다. 안내문처럼 길게 이어지는 줄은 뺀다
  const use = inner.filter(l => l.data || (l.runs.length > 2 && /\d/.test(l.text) && slim(l))), h = mid(use.map(l => l.h)), spans = list => list.flatMap(l => l.parts.map(w => [w.x + 0.03 * h, w.x2 - 0.03 * h]));
  let cols = cover(spans(use), Math.floor(use.length * 0.02));
  const rare = spans(inner.filter(l => use.includes(l) || slim(l))).filter(s => !cols.some(c => apart(c, s) < 0));   // 드물게만 적히는 칸, 늘 두 줄로 넘어가서 거래 줄에는 글이 없는 칸
  if (rare.length) cols = [...cols, ...cover(rare, 0)].sort((x, y) => x[0] - y[0]);
  const cuts = [...groupBy(use.flatMap(l => l.cuts), c => Math.round(c)).values()].filter(c => c.length > use.length * 0.5).map(c => mid(c));
  cols = cols.flatMap(([a, z]) => { const mine = cuts.filter(c => c > a + 0.5 && c < z - 0.5).sort((x, y) => x - y); return [...mine, z].map((c, i) => [i ? mine[i - 1] : a, c]); });
  const heads = headCols(b, h);
  if (!heads.length) return cols.map(d => ({ d, t: null }));
  const barred = (p, q) => cuts.some(c => c > Math.min(p[1], q[1]) - 0.5 && c < Math.max(p[0], q[0]) + 0.5), join = (i, k) => cols.splice(Math.min(i, k), 2, [Math.min(cols[i][0], cols[k][0]), Math.max(cols[i][1], cols[k][1])]);
  const has = (l, c) => l.parts.some(w => apart(range(w), c) < 0), wordy = c => { const v = use.flatMap(l => l.parts.filter(w => apart(range(w), c) < 0)); return v.filter(w => num(w.t) === null && !dayOf(w.t)).length > v.length * 0.6; }, never = (p, q) => { let n = 0, m = 0; for (const l of inner) { const x = has(l, p), y = has(l, q); if (x && y) return false; n += x; m += y; } return n > 1 && m > 1; };
  for (;;) {
    const to = alignCols(cols, heads, barred, h, cols.map(c => use.some(l => has(l, c)) ? 2 : 0.4)), sides = i => [i - 1, i + 1].filter(k => cols[k] && !barred(cols[k], cols[i])).sort((p, q) => apart(cols[p], cols[i]) - apart(cols[q], cols[i]));
    // 두 줄짜리 거래에서 첫 줄은 오른쪽, 둘째 줄은 왼쪽에 붙여 적으면 한 칸이 둘로 보인다. 함께 적힌 줄이 없고 같은 제목 아래면 한 칸이다
    let i = cols.findIndex((c, i) => to[i] < 0 && sides(i).some(k => to[k] >= 0 && nearest(heads, c) === to[k] && never(c, cols[k])));
    if (i >= 0) { join(i, sides(i).find(k => to[k] >= 0 && nearest(heads, cols[i]) === to[k] && never(cols[i], cols[k]))); continue; }
    // 이름 칸 안의 띄어쓰기가 줄마다 같은 자리에 있으면 틈처럼 보인다. 제목이 없는 쪽을 가까운 칸에 합친다 (칸의 글을 통째로 찍는 문서에는 거짓 틈이 없다)
    // 다만 한글과 영문의 글꼴이 달라 '금 99.99'를 두 번에 나눠 찍기도 한다: 둘 다 글자로 된 칸이면 합친다
    const split = (i, k) => apart(cols[k], cols[i]) < EM * h && (!b.whole || (to[k] >= 0 && wordy(cols[i]) && wordy(cols[k])));
    i = cols.findIndex((c, i) => to[i] < 0 && sides(i).some(k => split(i, k)));
    if (i >= 0) { join(i, sides(i).find(k => split(i, k))); continue; }
    const out = [];
    let j = 0;
    cols.forEach((d, i) => { if (to[i] >= 0) while (j < to[i]) out.push({ d: null, t: heads[j++] }); out.push({ d, t: to[i] < 0 ? null : heads[j++] }); });
    while (j < heads.length) out.push({ d: null, t: heads[j++] });
    for (let i = out.length - 1; i >= 0; i--) if (!out[i].d && out[i].t.extra) out.splice(i, 1);
    // 값이 없는 칸의 제목이 옆 제목에 바짝 붙어 있으면 한 제목이 띄어 쓴 것이다
    if (!b.whole) for (let i = 0; i < out.length; i++) if (!out[i].d) for (const k of [i + 1, i - 1]) if (out[k] && out[k].t && apart(out[k].t, out[i].t) < EM * h && !barred(out[k].t, out[i].t)) { out[k].t = [Math.min(out[k].t[0], out[i].t[0]), Math.max(out[k].t[1], out[i].t[1])]; out.splice(i--, 1); break; }
    return out;
  }
}
// 제목의 자리. 가장 많은 칸을 적은 줄을 바탕으로, 그 줄에 없는 자리의 제목을 더한다
function headCols(b, h) {
  for (const l of b.lines) if (l.head) {
    // '거 래 일 자'처럼 글자를 벌려 쓴 제목은 그 간격보다 넓은 틈에서만 나눈다
    const gaps = l.words.slice(1).map((w, i) => w.x - l.words[i].x2), airy = l.words.filter(w => w.t.length < 2).length > l.words.length * 0.5;
    if (b.whole && !airy) { l.units = l.runs.map(range); l.words.forEach(w => { w.unit = range(w.part); }); continue; }
    const limit = airy ? Math.max(0.35 * h, 1.4 * mid([...gaps])) : 0.35 * h, units = [];
    l.words.forEach((w, i) => { const p = units[units.length - 1]; if (p && gaps[i - 1] <= limit && !l.cuts.some(c => c > p[1] - 0.5 && c < w.x + 0.5)) p[1] = w.x2; else units.push([w.x, w.x2]); w.unit = units[units.length - 1]; });
    l.units = units;
  }
  const base = b.head.reduce((a, l) => l.units.length >= a.length ? l.units : a, []), all = b.head.flatMap(l => l.units.map(u => ({ u, y: l.y })));
  let out = cover(base, 0);
  // 위·가운데·아래 가운데 하나로 줄이 맞으면 한 층짜리 제목이다. 두 층이면 '거래내역' 아래 수량·단가·금액처럼 묶음 제목이 섞여 있어, 바탕 줄에 없는 제목은 덜 믿는다
  const piles = []; for (const a of all) { const p = piles.find(p => apart(p.u, a.u) < 0); if (p) { p.u = [Math.min(p.u[0], a.u[0]), Math.max(p.u[1], a.u[1])]; p.y.push(a.y); } else piles.push({ u: a.u, y: [a.y] }); }
  const even = f => { const v = piles.map(p => f(p.y)); return Math.max(...v) - Math.min(...v) < 0.35 * h; }, extra = !(even(y => Math.min(...y)) || even(y => (Math.min(...y) + Math.max(...y)) / 2) || even(y => Math.max(...y)));
  for (const { u } of all) if (!out.some(c => apart(c, u) < 0)) out = [...out, Object.assign([...u], { extra })].sort((x, y) => x[0] - y[0]);
  return out;
}
// 값의 자리마다 몇 번째 제목인지 (없으면 -1). 순서는 바뀌지 않는다
function alignCols(cols, heads, barred, h, skip) {
  const n = cols.length, m = heads.length, c = s => (s[0] + s[1]) / 2, over = (p, q) => -apart(p, q) > 0.3 * Math.min(p[1] - p[0], q[1] - q[0]);
  const odd = (d, t) => apart(d, t) >= 0 && (heads.some(o => !o.extra && over(d, o)) || cols.some(o => over(o, t)));   // 바로 위아래에 다른 짝이 있는데 옆의 것과 잇는 경우
  if (n === m && cols.every((d, i) => !barred(d, heads[i]) && !odd(d, heads[i]) && (!i || c(heads[i - 1]) < c(d)) && (i === n - 1 || c(d) < c(heads[i + 1])))) return cols.map((_, i) => i);
  const f = Array.from({ length: n + 1 }, () => Array(m + 1).fill(Infinity)), from = f.map(r => r.map(() => 0));
  f[0][0] = 0;
  const put = (i, j, v, k) => { if (v < f[i][j]) { f[i][j] = v; from[i][j] = k; } };
  for (let i = 0; i <= n; i++) for (let j = 0; j <= m; j++) {
    if (i < n && j < m && !barred(cols[i], heads[j])) put(i + 1, j + 1, f[i][j] + 1 - Math.exp(-Math.max(0, apart(cols[i], heads[j])) / h / 5) + Math.abs(c(cols[i]) - c(heads[j])) / h * 1e-3 + (odd(cols[i], heads[j]) ? 1.5 : 0) + (heads[j].extra ? 0.3 : 0), 1);
    if (i < n) put(i + 1, j, f[i][j] + skip[i], 2);   // 거래 줄에는 없는 칸(쪽 아래의 글일 수 있다)은 쉽게 버린다
    if (j < m) put(i, j + 1, f[i][j] + (heads[j].extra ? 0 : 0.5), 3);
  }
  const out = Array(n).fill(-1);
  for (let i = n, j = m; i || j;) { const k = from[i][j]; if (k === 1) out[--i] = --j; else if (k === 2) i--; else j--; }
  return out;
}
// 칸 나누는 방법들 × 줄 나누는 방법들 → Map(방법 → { rows, heads: 제목이 몇 줄인지 })
function waysOf(b) {
  const out = new Map(), body = b.lines.filter(l => l.data && !l.head), join = list => bars(list.map(p => ({ p, a: 0, b: 9 }))).map(v => v.p), kinds = [];
  const inner = l => l.cuts.filter(c => c > l.words[0].x && c < l.words[l.words.length - 1].x2).length;
  if (body.filter(l => inner(l) > 1).length > body.length * 0.6) {   // 줄마다 세로선으로 나뉜 표
    const X = join(b.lines.flatMap(l => l.cuts));
    kinds.push({ n: X.length + 1, cut: true, left: [-1, ...X], of: (w, l) => {
      const r = b.whole ? w.part : w, at = x => { let k = 0; for (const c of l.cuts) if (c <= x) k = Math.max(k, X.findIndex(v => Math.abs(v - c) < 2) + 1); return k; }, c = (r.x + r.x2) / 2, pad = 1.2 * l.h;
      if (!l.cuts.some(c => c > r.x + 1 && c < r.x2 - 1)) return at(c);
      // 칸을 넘친 글: 왼쪽에 붙여 적은 것은 시작한 칸, 오른쪽에 붙여 적은 것은 끝난 칸, 가운데 맞춘 것은 가운데 칸
      const left = l.cuts.some(c => c <= r.x + 1 && c > r.x - pad), right = l.cuts.some(c => c >= r.x2 - 1 && c < r.x2 + pad), start = at(r.x + 1), end = at(r.x2 - 1);
      return num(r.t) !== null ? (right ? end : left ? start : at(c)) : left ? start : right ? end : at(c);
    } });
  } else if (b.head.some(l => inner(l) > 1)) {   // 제목 줄에만 칸 구분이 있는 표
    const X = join(b.head.flatMap(l => l.cuts));
    kinds.push({ n: X.length + 1, of: w => X.filter(c => c <= w.c).length });
  }
  const gaps = gapCols(b);
  if (gaps) { const D = gaps.map(g => g.d || g.t), T = gaps.map(g => g.t); kinds.push({ n: gaps.length, of: (w, l) => l.head && T.some(Boolean) ? nearest(T, w.unit) : nearest(D, range(w.part)) }); }
  kinds.forEach((col, i) => { for (const mode of ['band', 'join', 'pair', 'line']) out.set(i + mode, rowsOf(b, col, mode) || rowsOf(b, col, 'line')); });
  return out.size ? out : new Map([['', { rows: capRows(b.lines), heads: 0 }]]);
}
const capRows = lines => { const rows = lines.map(l => l.runs.map(r => r.t)); return rows.length > 90 ? rows.filter((r, i) => i >= rows.length - 60 || LABEL.test(r.join(''))).slice(-90) : rows; };

// ── 줄 ── band = 가로선 사이를 한 줄로, join = 칸 안에서 넘어간 글을 가까운 줄에 잇기, pair = 한 거래가 여러 줄인 표에서 넘어간 글만 잇기, line = 적힌 줄 그대로
const HALF_DAY = /^(19|20)\d\d[-./]\s?\d\d?[-./]$/;   // '2026-12-' 뒤에서 줄이 바뀐 날짜
function rowsOf(b, col, mode) {
  const lines = b.lines.filter(l => !l.head || b.head.includes(l)), h = mid(lines.map(l => l.h)), zero = () => Array(col.n).fill(0), [numeric, dated, filled] = [zero(), zero(), zero()];   // 되풀이된 제목은 뺀다 (한 거래의 두 줄 사이에 낄 수 있다)
  const rows = lines.map(l => {
    const cells = Array.from({ length: col.n }, () => []);
    // 표의 칸을 여러 개 가로지르는 글(쪽 사이의 안내문, 계좌번호)은 칸에 나누지 않고 맨 끝 칸에 둔다
    const wide = !l.head && (l.note || (!l.data && l.info) || (col.cut && !l.cuts.length) || (!l.rich && l.runs.some(r => new Set(l.words.filter(w => w.c > r.x && w.c < r.x2).map(w => col.of(w, l))).size > 2 && r.t.length > 24)));
    if (!wide) for (const w of l.words) cells[col.of(w, l)].push(w); else if (l.rich) cells[0].push({ t: l.text });   // 거래처럼 보이는 줄은 '읽지 못한 줄'로 남긴다
    return { l, y: l.y, y2: l.y, page: l.page, head: !!l.head, wide, note: wide && !l.rich ? l.text : '', cells: cells.map(c => c.map(w => w.t).join(' ')) };
  });
  const used = zero().map((_, c) => c).filter(c => rows.some(r => r.cells[c]));
  // 세로선으로 나눈 표에서 여러 칸에 걸친 묶음 제목은 그 아래 칸마다 채운다
  if (col.cut) for (const r of rows) if (r.head) {
    let v = '', end = 0;
    for (const c of used) {
      const w = r.l.words.find(w => col.of(w, r.l) === c);
      if (w) { v = r.cells[c]; end = Math.min(Infinity, ...r.l.cuts.filter(q => q > w.c)); } else if (v && end < Infinity && col.left[c] < end - 2) r.cells[c] = v;
    }
  }
  for (const r of rows) if (r.l.data && !r.head) r.cells.forEach((v, c) => { if (v) { const day = !!dayOf(v); filled[c]++; dated[c] += day; numeric[c] += day || (num(v) !== null && !/^[A-Z]?\d{6,}$/.test(v)) || /^\d\d:\d\d/.test(v); } });
  const wordy = c => numeric[c] < filled[c] * 0.6 || !filled[c], first = r => !r.head && r.cells.some((v, c) => v && dated[c] > filled[c] * 0.3 && dayOf(v));
  const weak = r => r.cells.filter(Boolean).length < 3 && r.cells.every((v, c) => !v || HALF_DAY.test(v) || (wordy(c) && !/\d{4}/.test(v) && !dayOf(v)));
  // 같은 칸의 글을 아래로 잇는다. 한글 낱말 중간에서 넘어간 것이면 붙인다
  const glue = (a, z) => ({ ...a, cells: a.cells.map((v, c) => { const w = z.cells[c]; return v && w ? v + (/[가-힣]$/.test(v) && /^[가-힣]/.test(w) ? '' : ' ') + w : v || w; }), y2: z.y2, notes: [...a.notes, ...z.notes] });
  // 쪽의 머리글·바닥글이 한 거래의 두 줄 사이에 끼지 않게 다음 거래 앞으로 미룬다
  let list = [], wait = [];
  const anchored = rows.some(first);
  for (const r of rows) if (r.wide) wait.push(r); else { r.notes = r.head || !anchored || first(r) ? wait.splice(0) : []; list.push(r); }
  // 가까운 줄부터 need번 붙인다. 거래의 알맹이가 있는 줄끼리는 붙이지 않는다. 간격이 같으면 넘어간 글은 아래로 이어진 것으로 본다 (표 전체가 그 반대가 아니면)
  let ups = 0;
  const gather = (list, need, loose) => {
    const links = list.slice(1).map((r, i) => ({ i, d: r.page === list[i].page && r.head === list[i].head ? r.y - list[i].y2 : Infinity })).filter(l => l.d < (loose ? 9 : 2.2) * h).sort((a, b) => a.d - b.d);
    links.forEach((l, i) => { l.rank = i && l.d - links[i - 1].d < 0.05 * h ? links[i - 1].rank : i; });
    const group = list.map((r, i) => ({ solid: !loose && !weak(r), id: i })), root = i => group[i].id === i ? i : root(group[i].id);
    for (const { i } of links.sort((a, b) => a.rank - b.rank || (ups < 0 ? b.i - a.i : a.i - b.i))) {
      const a = root(i), z = root(i + 1);
      if (need < 1 || a === z || (group[a].solid && group[z].solid)) continue;
      group[z].id = a; group[a].solid = group[a].solid || group[z].solid; need--;
    }
    return [...groupBy(list.map((r, i) => i), root).values()].map(g => g.map(i => list[i]).reduce(glue));
  };
  if (mode === 'band') {
    const top = l => mid([l.words[0], l.words[l.words.length >> 1], l.words[l.words.length - 1]].map(w => Math.max(-1, ...l.pg.hs.filter(s => s.p <= l.y - l.h * 0.3 && s.a <= w.c + 1 && s.b >= w.c - 1).map(s => s.p))));
    const groups = [...groupBy(list, (r, t = top(r.l)) => t < 0 ? r : r.page + '/' + Math.round(t) + r.head).values()];
    if (groups.length === list.length || groups.some(g => g.length > 6)) return null;
    list = groups.map(g => g.reduce(glue));
  } else if (mode !== 'line') {
    const heads = list.filter(r => r.head), body = list.filter(r => !r.head), at = body.map((r, i) => first(r) ? i : -1).filter(i => i >= 0), sizes = groupBy(at.slice(1).map((v, i) => body.slice(at[i], v).filter(r => !weak(r)).length), n => n);
    const K = mode === 'join' ? 1 : [...sizes.entries()].sort((a, b) => b[1].length - a[1].length).map(e => e[0])[0] || 1;
    if (mode === 'pair' && (K < 2 || K > 3 || heads.length < K)) return null;
    for (let i = 1; i + 1 < body.length; i++) if (weak(body[i]) && !weak(body[i - 1]) && !weak(body[i + 1]) && body[i - 1].page === body[i + 1].page) { const d = body[i + 1].y - 2 * body[i].y + body[i - 1].y; ups += Math.abs(d) < 0.05 * h ? 0 : Math.sign(d); }
    const top = heads.length > K ? gather(heads, heads.length - K, true) : heads;
    let rest;
    if (K < 2) rest = body.some(weak) ? gather(body, Infinity) : body;
    else {   // 거래(날짜가 있는 줄)에서 다음 거래까지 K줄보다 많으면 많은 만큼 붙인다
      rest = gather(body.slice(0, at[0] + 1), Infinity);
      for (let k = 0, open = rest.pop(); k < at.length; k++) {
        const z = at[k + 1] === undefined ? body.length : at[k + 1], part = [open, ...body.slice(at[k] + 1, z), ...body.slice(z, z + 1)], more = part.length - (z < body.length ? 1 : 0) - K, done = more > 0 ? gather(part, more) : part;
        open = z < body.length ? done.pop() : null;
        rest.push(...done);
      }
    }
    if (top.length + rest.length === list.length) return null;
    list = [...top, ...rest];
  }
  const row = r => [...used.map(c => r.cells[c]), r.note];
  return { rows: [...list.flatMap(r => [...r.notes, r]), ...wait].map(row), heads: list.filter(r => r.head).length };
}
// ── 1. 파일 읽기 ──
// 어떤 형식이든 [{ name, rows: [[칸, …], …] }]로 만든다. 칸은 숫자이거나 글자이고, 날짜는 'YYYY-MM-DD' 글자, 빈 칸은 ''
// 엑셀(xlsx), 옛 엑셀(xls), CSV·TXT, 확장자만 xls인 HTML 표와 XML 표를 읽는다
const fail = say => Object.assign(new Error(say), { say });
const u16 = (b, p) => b[p] | b[p + 1] << 8, u32 = (b, p) => (u16(b, p) | u16(b, p + 2) << 16) >>> 0;
const f64 = (b, p) => new DataView(b.buffer, b.byteOffset + p, 8).getFloat64(0, true);
const MAX_BYTES = 80e6;

async function readBook(b, passes = [], depth = 0, tell) {
  const head = [...b.subarray(0, 12)].map(x => x.toString(16).padStart(2, '0')).join('');
  if (!b.length) throw fail('빈 파일입니다');
  if (head.startsWith('504b0304')) return readZip(b, passes, depth);
  if (head.startsWith('d0cf11e0a1b11ae1')) return readOle(b);
  if (/^09(00|02|04|08)..00/.test(head)) return readXls(b);
  if (head.startsWith('25504446')) return readPdf(b, passes, tell);
  if (/^(ffd8ff|89504e47|47494638|52494646|.{8}66747970)/.test(head)) throw fail("사진은 여기에서 읽지 못합니다. '+ 거래 기록'의 스크린샷 불러오기를 써 주세요");
  const text = decode(b);
  if ((text.slice(0, 2000).match(/[\u0000-\u0008\u000e-\u001f\ufffd]/g) || []).length > 20) throw fail('알아볼 수 없는 파일입니다. 엑셀, CSV, PDF 가운데 하나로 받아 주세요');
  if (/<(\w+:)?Workbook[\s>]/i.test(text.slice(0, 3000))) return readXmlBook(text);
  if (/<table[\s>]/i.test(text)) return readHtml(text);
  return [{ name: '', rows: splitText(text) }];
}
// 글자표: UTF-8이 아니면 한국 증권사 프로그램이 쓰는 CP949로 본다
function decode(b) {
  if (b[0] === 0xff && b[1] === 0xfe) return new TextDecoder('utf-16le').decode(b);
  if (b[0] === 0xfe && b[1] === 0xff) return new TextDecoder('utf-16be').decode(b);
  if (b.length > 3 && !b[1] && !b[3] && b[0] && b[2]) return new TextDecoder('utf-16le').decode(b);
  try { return new TextDecoder('utf-8', { fatal: true }).decode(b); } catch (e) { return new TextDecoder('euc-kr').decode(b); }
}
const tidy = s => String(s).replace(/[\u00a0\u3000]/g, ' ').replace(/\r\n?/g, '\n').replace(/^="(.*)"$/s, '$1').replace(/^'(?=\d)/, '').replace(/[ \t]*\n[ \t]*/g, '\n').trim();

// 쉼표·탭으로 나눈 글. 따옴표 안의 쉼표와 줄바꿈은 그대로 둔다
function splitBy(text, sep) {
  const rows = [];
  let row = [], cell = '', quoted = false, start = true;
  const end = () => { row.push(tidy(cell)); cell = ''; start = true; };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c !== '"') cell += c; else if (text[i + 1] === '"') { cell += '"'; i++; } else quoted = false;
    } else if (c === '"' && (start || cell === '=')) { quoted = true; if (cell === '=') cell = ''; start = false; }
    else if (c === sep) end();
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; end(); rows.push(row); row = []; }
    else { cell += c; start = false; }
  }
  if (cell || row.length) { end(); rows.push(row); }
  return rows;
}
function splitText(text) {
  text = text.replace(/^\ufeff/, '');
  let best = { score: 3, rows: null };
  for (const sep of ['\t', ',', ';', '|']) {
    const rows = splitBy(text, sep), n = {};
    for (const r of rows.slice(0, 400)) if (r.length > 1) n[r.length] = (n[r.length] || 0) + 1;
    // 칸 수가 같은 줄이 많을수록 그 글자로 나눈 표다
    const score = Math.max(0, ...Object.entries(n).map(([w, c]) => Math.min(+w, 12) * c));
    if (score > best.score * (best.rows ? 1.05 : 1)) best = { score, rows };
  }
  return best.rows || text.split(/\r\n?|\n/).map(l => l.trim().split(/ {2,}/).map(tidy));
}

// 표의 칸을 자리(줄, 칸)에 놓는다. 합쳐진 칸은 같은 값으로 채운다
function grid() {
  const rows = [];
  return {
    rows,
    set(r, c, v) { if (r < 200000 && c < 400) (rows[r] || (rows[r] = []))[c] = v; },
    fill(r1, r2, c1, c2) {
      const v = (rows[r1] || [])[c1];
      if (v === undefined || v === '' || r2 - r1 > 2000 || c2 - c1 > 400) return;
      for (let r = r1; r <= r2; r++) for (let c = c1; c <= c2; c++) if ((rows[r] || [])[c] === undefined || rows[r][c] === '') this.set(r, c, v);
    },
    done(name) {
      const width = rows.reduce((n, r) => Math.max(n, r ? r.length : 0), 0);
      return { name, rows: Array.from(rows, r => Array.from({ length: width }, (_, c) => r && r[c] !== undefined ? r[c] : '')) };
    },
  };
}
const xml = s => new DOMParser().parseFromString(s, 'text/xml');
const tags = (n, t) => [...n.getElementsByTagNameNS('*', t)];
const attr = (n, k) => { for (const a of n.attributes) if (a.localName === k) return a.value; return null; };

function readHtml(text) {
  const doc = new DOMParser().parseFromString(text, 'text/html'), out = [];
  for (const table of doc.querySelectorAll('table')) {
    if (table.querySelector('table')) continue;
    const g = grid(), used = new Set();
    [...table.rows].forEach((tr, r) => {
      let c = 0;
      for (const td of tr.cells) {
        while (used.has(r + ',' + c)) c++;
        td.querySelectorAll('br').forEach(x => x.replaceWith('\n'));
        const w = Math.min(td.colSpan || 1, 100), h = Math.min(td.rowSpan || 1, 2000), exact = td.getAttribute('x:num');
        g.set(r, c, exact && isFinite(exact) ? +exact : tidy(td.textContent.replace(/[ \t]+/g, ' ')));
        for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) used.add((r + y) + ',' + (c + x));
        if (w > 1 || h > 1) g.fill(r, r + h - 1, c, c + w - 1);
        c += w;
      }
    });
    if (g.rows.length) out.push(g.done(''));
  }
  // 제목 표와 내용 표가 따로인 화면도 있다 → 모두 이어 붙인 것도 후보로 둔다
  if (out.length > 1) out.push({ name: '', rows: out.flatMap(t => t.rows), joined: true });
  return out;
}
function readXmlBook(text) {
  const doc = xml(text), kinds = new Map(tags(doc, 'Style').map(s => { const f = tags(s, 'NumberFormat')[0], code = f && attr(f, 'Format') || ''; return [attr(s, 'ID'), /date/i.test(code) ? 'date' : /time/i.test(code) ? 'time' : dateKind(0, code)]; }));
  return tags(doc, 'Worksheet').map(sheet => {
    const g = grid();
    let r = -1;
    for (const row of tags(sheet, 'Row')) {
      r = attr(row, 'Index') ? +attr(row, 'Index') - 1 : r + 1;
      let c = -1;
      for (const cell of row.children) {
        if (cell.localName !== 'Cell') continue;
        c = attr(cell, 'Index') ? +attr(cell, 'Index') - 1 : c + 1;
        const d = tags(cell, 'Data')[0], type = d && attr(d, 'Type'), v = d ? d.textContent : '';
        g.set(r, c, type === 'Number' && v !== '' && isFinite(v) ? (kinds.get(attr(cell, 'StyleID')) ? serialDay(+v, kinds.get(attr(cell, 'StyleID'))) : +v) : type === 'DateTime' ? v.replace('T00:00:00.000', '').replace('T', ' ').slice(0, 19) : tidy(v));
        const right = +attr(cell, 'MergeAcross') || 0, down = +attr(cell, 'MergeDown') || 0;
        if (right || down) g.fill(r, r + down, c, c + right);
        c += right;
      }
    }
    return g.done(attr(sheet, 'Name') || '');
  });
}

// ── 엑셀의 날짜 ── 숫자로 저장돼 있어 칸의 서식을 보고 날짜인지 안다
const DATE_IDS = new Set([14, 15, 16, 17, 22, 27, 28, 29, 30, 31, 36, 50, 51, 52, 53, 54, 57, 58]), TIME_IDS = new Set([18, 19, 20, 21, 32, 33, 34, 35, 45, 46, 47, 55, 56]);
function dateKind(id, code) {
  if (code === undefined) return DATE_IDS.has(id) ? 'date' : TIME_IDS.has(id) ? 'time' : '';
  const s = code.split(';')[0].replace(/"[^"]*"|\\.|\[(?!h|m|s)[^\]]*\]|_.|\*.|AM\/PM|A\/P/gi, '');
  return /[yd]/i.test(s) || /m.*[-./]|[-./].*m/i.test(s) ? 'date' : /[hs]/i.test(s) ? 'time' : '';
}
function serialDay(v, kind, d1904) {
  const t = new Date(Math.round((v + (d1904 ? 1462 : 0) - 25569) * 86400) * 1000);
  if (isNaN(t)) return v;
  const iso = t.toISOString();
  return kind === 'time' && v < 1 ? iso.slice(11, 19) : v % 1 ? iso.slice(0, 19).replace('T', ' ') : iso.slice(0, 10);
}

// ── xlsx ── 압축을 풀어 XML을 읽는다
function zipList(b) {
  let e = b.length - 22;
  while (e >= 0 && e > b.length - 70000 && u32(b, e) !== 0x06054b50) e--;
  if (e < 0 || u32(b, e) !== 0x06054b50) throw fail('파일이 온전하지 않습니다. 다시 내려받아 주세요');
  const files = new Map();
  for (let i = 0, p = u32(b, e + 16), n = u16(b, e + 10); i < n && u32(b, p) === 0x02014b50; i++) {
    const how = u16(b, p + 10), size = u32(b, p + 20), full = u32(b, p + 24), at = u32(b, p + 42), len = u16(b, p + 28);
    const name = new TextDecoder().decode(b.subarray(p + 46, p + 46 + len)).replace(/\\/g, '/');
    if (u16(b, p + 8) & 1) throw fail('암호가 걸린 파일입니다. 암호를 풀고 다시 저장해 주세요');
    files.set(name, async () => {
      if (full > MAX_BYTES) throw fail('파일이 너무 큽니다. 기간을 나눠서 받아 주세요');
      const from = at + 30 + u16(b, at + 26) + u16(b, at + 28), data = b.subarray(from, from + size);
      if (how === 0) return data;
      if (how !== 8) throw fail('읽을 수 없는 압축 방식입니다');
      let unzip = null;
      try { unzip = new DecompressionStream('deflate-raw'); } catch(e) {}   // 없거나, 있어도 이 방식은 모르는 옛 브라우저
      if (!unzip) throw fail('이 브라우저에서는 xlsx를 읽지 못합니다. 브라우저를 새 버전으로 바꾸거나 CSV로 저장해 주세요');
      return new Uint8Array(await new Response(new Blob([data]).stream().pipeThrough(unzip)).arrayBuffer());
    });
    p += 46 + len + u16(b, p + 30) + u16(b, p + 32);
  }
  return files;
}
async function readZip(b, passes, depth) {
  const files = zipList(b), names = [...files.keys()];
  if (names.some(n => /^xl\/.*\.xml$/i.test(n))) return readXlsx(files);
  if (names.some(n => /^xl\/.*\.bin$/i.test(n))) throw fail('xlsb 형식은 읽지 못합니다. 엑셀에서 xlsx로 다시 저장해 주세요');
  const out = [];
  if (!depth) for (const n of names) if (/\.(xlsx?|csv|txt|html?|pdf)$/i.test(n)) out.push(...await readBook(await files.get(n)(), passes, 1));
  if (!out.length) throw fail('압축 파일 안에서 읽을 수 있는 파일(엑셀, CSV, PDF)을 찾지 못했습니다');
  return out;
}
const colOf = ref => [...ref.replace(/[^A-Z]/g, '')].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1;
async function readXlsx(files) {
  const read = async k => files.has(k) ? new TextDecoder().decode(await files.get(k)()) : '';
  const path = t => t.startsWith('/') ? t.slice(1) : ('xl/' + t).replace(/[^/]+\/\.\.\//g, '');
  const bookName = files.has('xl/workbook.xml') ? 'xl/workbook.xml' : [...files.keys()].find(k => /^xl\/[^/]*workbook[^/]*\.xml$/i.test(k));
  const book = xml(await read(bookName)), rels = tags(xml(await read(bookName.replace(/^xl\//, 'xl/_rels/') + '.rels')), 'Relationship').map(r => ({ id: attr(r, 'Id'), type: attr(r, 'Type') || '', to: path(attr(r, 'Target') || '') }));
  const one = kind => (rels.find(r => r.type.endsWith('/' + kind)) || {}).to || '';
  const d1904 = tags(book, 'workbookPr').some(x => /^(1|true)$/.test(attr(x, 'date1904') || ''));
  const words = n => tidy(tags(n, 't').filter(t => t.parentNode.localName !== 'rPh').map(t => t.textContent).join(''));
  const strings = one('sharedStrings') ? tags(xml(await read(one('sharedStrings'))), 'si').map(words) : [];
  const styles = one('styles') ? xml(await read(one('styles'))) : null, codes = new Map(styles ? tags(styles, 'numFmt').map(f => [+attr(f, 'numFmtId'), attr(f, 'formatCode') || '']) : []);
  const box = styles && tags(styles, 'cellXfs')[0], kinds = box ? tags(box, 'xf').map(x => { const id = +attr(x, 'numFmtId') || 0; return dateKind(id, codes.get(id)); }) : [];
  const out = [];
  for (const s of tags(book, 'sheet')) {
    const rel = [...s.attributes].find(a => a.localName === 'id' && a.name !== 'id'), to = (rels.find(r => rel && r.id === rel.value) || {}).to;
    if (!to || !files.has(to) || !/sheets?\//.test(to)) continue;
    const doc = xml(await read(to)), g = grid();
    let r = -1;
    for (const row of tags(doc, 'row')) {
      r = attr(row, 'r') ? +attr(row, 'r') - 1 : r + 1;
      let c = -1;
      for (const cell of row.children) {
        if (cell.localName !== 'c') continue;
        c = attr(cell, 'r') ? colOf(attr(cell, 'r')) : c + 1;
        const t = attr(cell, 't') || 'n', kid = k => [...cell.children].find(x => x.localName === k), v = kid('v') ? kid('v').textContent : '';
        const kind = kinds[+attr(cell, 's') || 0], n = Number(v);
        g.set(r, c, t === 's' ? strings[+v] || '' : t === 'inlineStr' ? (kid('is') ? words(kid('is')) : '') : t === 'str' || t === 'd' ? tidy(v) : t === 'e' ? '' : v === '' || isNaN(n) ? tidy(v) : kind ? serialDay(n, kind, d1904) : n);
      }
    }
    for (const m of tags(doc, 'mergeCell')) {
      const [a, z] = (attr(m, 'ref') || '').split(':');
      if (z) g.fill(+a.replace(/\D/g, '') - 1, +z.replace(/\D/g, '') - 1, colOf(a), colOf(z));
    }
    out.push(g.done(attr(s, 'name') || ''));
  }
  if (!out.length) throw fail('엑셀 안에 표가 없습니다');
  return out;
}

// ── 옛 엑셀(xls) ── 복합 문서에서 Workbook을 꺼내 기록을 차례로 읽는다
function readOle(b) {
  const size = 1 << u16(b, 30), small = 1 << u16(b, 32), at = s => (s + 1) * size, END = 0xfffffffa;
  if (size !== 512 && size !== 4096) throw fail('파일이 온전하지 않습니다. 다시 내려받아 주세요');
  const long = p => p + 4 <= b.length ? u32(b, p) : 0xffffffff, list = [];
  for (let i = 0; i < 109; i++) list.push(long(76 + i * 4));
  for (let s = long(68), n = long(72); s < END && n-- > 0 && list.length < 1e6;) {
    for (let i = 0; i < size / 4 - 1; i++) list.push(long(at(s) + i * 4));
    s = long(at(s) + size - 4);
  }
  const fat = [];
  for (const s of list) if (s < END) for (let i = 0; i < size / 4; i++) fat.push(long(at(s) + i * 4));
  const chain = (s, table) => { const out = []; while (s < END && s < table.length && out.length <= table.length) { out.push(s); s = table[s]; } return out; };
  const join = (parts, step, from) => {
    const out = new Uint8Array(parts.length * step);
    parts.forEach((p, i) => out.set(from(p), i * step));
    return out;
  };
  const big = s => join(chain(s, fat), size, x => b.subarray(at(x), Math.min(at(x) + size, b.length)));
  const dir = big(long(48)), items = [];
  for (let p = 0; p + 128 <= dir.length; p += 128) {
    const len = u16(dir, p + 64);
    if (len < 2 || len > 64) continue;
    items.push({ name: new TextDecoder('utf-16le').decode(dir.subarray(p, p + len - 2)), root: dir[p + 66] === 5, start: u32(dir, p + 116), size: u32(dir, p + 120) });
  }
  if (items.some(x => /^Encrypt(ion|ed)/.test(x.name))) throw fail('암호가 걸린 엑셀 파일입니다. 암호를 풀고 다시 저장해 주세요');
  const hit = items.find(x => /^workbook$/i.test(x.name)) || items.find(x => /^book$/i.test(x.name)), root = items.find(x => x.root);
  if (!hit) throw fail('엑셀 파일이 아닙니다. 엑셀이나 CSV로 저장해 주세요');
  if (hit.size >= u32(b, 56) || !root) return readXls(big(hit.start).subarray(0, hit.size));
  const table = big(long(60)), mini = [], store = big(root.start);
  for (let p = 0; p + 4 <= table.length; p += 4) mini.push(u32(table, p));
  return readXls(join(chain(hit.start, mini), small, x => store.subarray(x * small, x * small + small)).subarray(0, hit.size));
}
function readXls(b) {
  const recs = [];
  for (let p = 0; p + 4 <= b.length;) {
    const type = u16(b, p), len = u16(b, p + 2);
    if (!type && !len) break;
    recs.push({ at: p, type, d: b.subarray(p + 4, p + 4 + len) });
    p += 4 + len;
  }
  const first = recs[0] || {}, ver = first.type === 0x809 ? (u16(first.d, 0) >= 0x600 ? 8 : 5) : { 0x409: 4, 0x209: 3, 0x009: 2 }[first.type];
  if (!ver) throw fail('엑셀 파일이 아닙니다. 엑셀이나 CSV로 저장해 주세요');
  let page = 'euc-kr', d1904 = false, strings = [];
  const wide = new TextDecoder('utf-16le'), codes = new Map(), xfs = [], sheets = [];
  const chars = (d, p, n, two) => two ? wide.decode(d.subarray(p, p + n * 2)) : Array.from(d.subarray(p, p + n), c => String.fromCharCode(c)).join('');
  const old = d => { try { return new TextDecoder(page).decode(d); } catch (e) { return new TextDecoder('euc-kr').decode(d); } };
  // 길이가 앞에 적힌 글자. n = 길이를 적은 바이트 수
  const str = (d, p, n) => { const len = n === 1 ? d[p] : u16(d, p); return ver < 8 ? old(d.subarray(p + n, p + n + len)) : (f => chars(d, p + n + 1 + (f & 8 ? 2 : 0) + (f & 4 ? 4 : 0), len, f & 1))(d[p + n]); };
  const rk = v => { const n = v & 2 ? v >> 2 : (() => { const w = new DataView(new ArrayBuffer(8)); w.setUint32(4, (v & 0xfffffffc) >>> 0, true); return w.getFloat64(0, true); })(); return v & 1 ? n / 100 : n; };

  // 앞부분: 글자 목록, 서식, 시트 목록
  if (ver >= 5) for (let i = 1, depth = 1; i < recs.length && depth; i++) {
    const { type, d } = recs[i];
    if (type === 0x809) depth++;
    else if (type === 0x0a) depth--;
    else if (type === 0x2f) throw fail('암호가 걸린 엑셀 파일입니다. 암호를 풀고 다시 저장해 주세요');
    else if (type === 0x42) page = { 949: 'euc-kr', 1200: 'euc-kr', 932: 'shift_jis', 936: 'gbk', 1252: 'windows-1252', 65001: 'utf-8' }[u16(d, 0)] || 'euc-kr';
    else if (type === 0x22) d1904 = u16(d, 0) === 1;
    else if (type === 0x41e) codes.set(u16(d, 0), str(d, 2, ver < 8 ? 1 : 2));
    else if (type === 0xe0) xfs.push(u16(d, 2));
    else if (type === 0x85) sheets.push({ from: u32(d, 0), table: d[5] === 0, name: str(d, 6, 1) });
    else if (type === 0xfc) {
      const segs = [d];
      while (recs[i + 1] && recs[i + 1].type === 0x3c) segs.push(recs[++i].d);
      strings = readStrings(segs);
    }
  }
  function readStrings(segs) {
    const out = [], count = u32(segs[0], 4);
    let s = 0, p = 8;
    const byte = () => { while (s < segs.length && p >= segs[s].length) { s++; p = 0; } return s < segs.length ? segs[s][p++] : 0; };
    const skip = n => { while (n > 0 && s < segs.length) { const m = Math.min(n, segs[s].length - p); p += m; n -= m; if (n) { s++; p = 0; } } };
    while (out.length < count && (s < segs.length - 1 || p < segs[s].length)) {
      let len = byte() | byte() << 8, text = '';
      const f = byte(), runs = f & 8 ? byte() | byte() << 8 : 0, ext = f & 4 ? byte() | byte() << 8 | byte() << 16 | byte() << 24 : 0;
      let two = f & 1;
      while (len > 0 && s < segs.length) {
        if (p >= segs[s].length) { s++; p = 0; if (s >= segs.length) break; two = segs[s][p++] & 1; }   // 다음 기록으로 넘어가면 글자 폭을 다시 적는다
        const n = Math.min(len, two ? (segs[s].length - p) >> 1 : segs[s].length - p);
        if (!n) break;
        text += chars(segs[s], p, n, two);
        p += two ? n * 2 : n;
        len -= n;
      }
      skip(runs * 4 + ext);
      out.push(tidy(text));
    }
    return out;
  }

  const readSheet = (i, name) => {
    const g = grid(), style = ver === 2 ? 7 : 6;   // 줄 2, 칸 2, 서식 2(옛것은 3)
    const kindOf = xf => ver === 2 || xfs[xf] === undefined ? '' : dateKind(xfs[xf], codes.get(xfs[xf]));
    const put = (d, v, p = 0, col = u16(d, 2)) => { const kind = typeof v === 'number' && ver > 2 ? kindOf(u16(d, p || 4)) : ''; g.set(u16(d, 0), col, kind ? serialDay(v, kind, d1904) : v); };
    let wait = null;
    for (let depth = 1; i < recs.length && depth; i++) {
      const { type, d } = recs[i];
      if (type === 0x809 || (ver < 5 && [9, 0x209, 0x409].includes(type))) depth++;
      else if (type === 0x0a) depth--;
      else if (depth > 1) continue;
      else if (type === 0x203 || type === 3) put(d, f64(d, style));
      else if (type === 2 && ver === 2) put(d, u16(d, style));
      else if (type === 0x27e) put(d, rk(u32(d, 6) | 0));
      else if (type === 0xbd) for (let p = 4, c = u16(d, 2); p + 6 <= d.length - 2; p += 6, c++) put(d, rk(u32(d, p + 2) | 0), p, c);
      else if (type === 0xfd) put(d, strings[u32(d, 6)] || '');
      else if (type === 0x204 || type === 0xd6 || type === 4) put(d, tidy(str(d, style, ver === 2 ? 1 : 2)));
      else if (type === 6 || type === 0x206 || type === 0x406) {
        wait = null;
        if (d[style + 6] !== 0xff || d[style + 7] !== 0xff) put(d, f64(d, style));
        else if (d[style] === 0) wait = d;
      } else if ((type === 0x207 || type === 7) && wait) { put(wait, tidy(str(d, 0, ver === 2 ? 1 : 2))); wait = null; }
      else if (type === 0xe5) for (let n = 0; n < u16(d, 0); n++) g.fill(u16(d, 2 + n * 8), u16(d, 4 + n * 8), u16(d, 6 + n * 8), u16(d, 8 + n * 8));
    }
    return g.done(name);
  };
  if (ver < 5) return [readSheet(1, '')];
  const starts = new Map(recs.map((x, i) => [x.at, i]));
  return sheets.filter(s => s.table && starts.has(s.from)).map(s => readSheet(starts.get(s.from) + 1, s.name));
}

// ── 2. 칸 알아보기 ──
// 제목 글자로 짐작한 뒤 '수량×단가=금액', '금액±수수료·세금=정산금액', '거래마다 잔고수량이 맞게 변하는지'로 검산해서 정한다.
// 검산이 안 되면 AI에게 칸의 뜻만 물어보고, 그 답도 똑같이 검산한다 (숫자는 언제나 파일에서 그대로 읽는다)
const flat = s => String(s ?? '').replace(/\s+/g, '').toLowerCase();
const NUM = /^\(?([-+−–△]?)(?:us\$|usd|krw|[$₩￦])?([-−]?)(\d+(?:\.\d*)?|\.\d+)(?:원|주|좌|g|usd|krw|달러|%)?\)?$/i;
function num(v) {
  if (typeof v === 'number') return isFinite(v) ? v : null;
  const s = String(v ?? '').replace(/[\s,]/g, ''), m = s.match(NUM);
  return !m ? null : /[-−–△]/.test(m[1] + m[2]) || /^\(.*\)$/.test(s) ? -m[3] : +m[3];
}
const decimals = v => { const s = typeof v === 'number' ? String(Math.round(v * 1e6) / 1e6) : String(v ?? '').replace(/[^\d.]/g, ''), p = s.indexOf('.'); return p < 0 ? 0 : Math.min(6, s.length - p - 1); };
const ymd = (y, m, d) => {
  y = +y < 100 ? +y + 2000 : +y;
  const t = new Date(Date.UTC(y, m - 1, d));
  return y >= 1990 && y < 2100 && t.getUTCMonth() === m - 1 && t.getUTCDate() === +d ? t.toISOString().slice(0, 10) : '';
};
function dayOf(v) {
  if (typeof v === 'number') return v % 1 === 0 && v > 19900000 && v < 21000000 ? ymd(Math.floor(v / 1e4), Math.floor(v / 100) % 100, v % 100) : v > 36525 && v < 73051 ? serialDay(Math.floor(v), 'date') : '';
  const s = String(v ?? '').trim();
  let m = s.match(/^(\d{4})\s*[-./년]\s*(\d{1,2})\s*[-./월]\s*(\d{1,2})(?!\d)/) || s.match(/^(\d{4})(\d\d)(\d\d)(?:\d{6})?(?!\d)/) || s.match(/^'?(\d\d)\s*[-./]\s*(\d{1,2})\s*[-./]\s*(\d{1,2})(?!\d)/);
  if (m) return ymd(m[1], m[2], m[3]);
  m = s.match(/^(\d{1,2})[-./](\d{1,2})[-./](\d{4})(?!\d)/);
  return m ? ymd(m[3], m[1], m[2]) || ymd(m[3], m[2], m[1]) : '';
}
function timeOf(v) {
  if (typeof v === 'number') return v % 1 === 0 && v >= 0 && v < 240000 && Math.floor(v / 100) % 100 < 60 && v % 100 < 60 ? String(v).padStart(6, '0').replace(/(\d\d)(\d\d)(\d\d)/, '$1:$2:$3') : '';
  const s = String(v ?? ''), m = s.match(/(\d{1,2}):(\d\d)(?::(\d\d))?/) || s.match(/^(\d\d)(\d\d)(\d\d)$/) || s.match(/^\d{8}(\d\d)(\d\d)(\d\d)$/);
  return m && +m[1] < 24 && +m[2] < 60 ? `${m[1].padStart(2, '0')}:${m[2]}:${m[3] || '00'}` : '';
}

// 제목 → 뜻. 위에서부터 먼저 맞는 것
const HEADS = [
  ['status', /상태|체결(구분|여부)|(정정|취소)[\/·]?(정정|취소)?(구분|여부|$)/],
  ['x', /^(원?주문(번호|수량|단가|가격|금액|가$)|미체결|미수|취소수량|정정수량|확인수량|거래번호|일련번호|순번$|번호$|no\.?$|대출|만기|매입일|최초|신용|시장|거래소|매체|채널|처리자|담당|지점|관리점|종목구분|증권구분|자산구분|국가|예상)|가능|대용|(주문|미체결|미확인)(잔량|잔여|잔고)/],
  ['acct', /계좌/], ['who', /고객|성명|예금주|입금자|의뢰인|받는|보낸|보내는|상대|이름/],
  ['cur', /통화|화폐|currency|^cur\.?$/], ['price', /단가.*환율|환율.*단가/], ['avgfx', /(매입|평균|매수|취득)환율/], ['fx', /환율|exchangerate|^fx/],
  ['sday', /(결제|수도)(예정)?(일자|일$|일\()/], ['tday', /(체결|매매|약정|계약|매도|매수|청산)(일자|일시|일$|일\(|날짜)/], ['oday', /주문(일자|일시|일$)/], ['asof', /기준일|조회일|평가일/],
  ['date', /^(거래|처리|입출고|입출금|입금|지급|발생|영업)?(일자|일시|날짜|일$)|^거래일|^date/], ['time', /시간$|시각$|^time$|시간\(/],
  ['code', /종목(코드|번호)|단축코드|표준코드|isin|^코드|심볼|티커|symbol|ticker|상품(코드|번호)/], ['name', /종목|상품명|증권명|품목|^명$|^name$|^security|^description$/],
  ['cash', /예수금|거래후잔액|예탁금?잔|현금잔|잔액|외화잔|원화잔|예탁총|잔고(금액|액)/], ['real', /(실현|매매|청산)손익/], ['rate', /(수익|손익)[률율]|등락|비중|이율|대비/], ['pnl', /손익|차익/],
  ['value', /평가(금액|액|금$|총액|금\()/], ['now', /현재가|^종가|^시세|평가(단가|가$)|기준가|전일가|당일가/],
  ['fee', /수수료|제비용|^fee|commission|^비용$/], ['amt', /^세전/], ['net', /^세후/], ['tax', /세금|세액|거래세|농특세|소득세|주민세|지방세|원천|제세|^tax|세$|세\(/],
  ['net', /정산|(결제|수도)(금액|대금|액)|실(수령|지급|입금|거래|결제)|입출금(액|금액)|순(수령|결제|거래|매매)?(금액|대금|액)|^net/],
  ['bq', /^매수.*(수량|량$)/], ['ba', /^매수.*(금액|대금|액$)/], ['bp', /^매수.*(단가|평균|가격|가$|평단)/], ['sq', /^매도.*(수량|량$)/], ['sa', /^매도.*(금액|대금|액$)/], ['sp', /^매도.*(단가|평균|가격|가$)/],
  ['inq', /^입고(수량|량$|$)/], ['outq', /^출고(수량|량$|$)/], ['inm', /^입금(금?액|$)/], ['outm', /^(출금|지급)(금?액|$)/],
  ['price', /(체결|거래|매매|약정|결제)평균(가|단가)|평균(체결|매매|거래)/], ['avg', /매입(단가|평균|가$|가격)|평균(단가|매입|가$|가격)|평단|(장부|취득)(단가|가$)/],
  ['cost', /(매입|취득|장부)(금액|원가|가액|총액|액$|대금)|투자원금|^원금|총매입/], ['left', /잔고|잔량|보유(수량|량|주수|$)|(잔여|거래후|유가|현재)수량/],
  ['qty', /수량|좌수|체결량|주수|quantity|^qty|^shares/], ['price', /단가|체결가|거래가|매매가|약정가|가격|price/], ['amt', /금액|대금|총액|약정액|거래액|amount/],
  ['kind', /구분|적요|종류|유형|내용|거래명|^거래$|^매매$|매도수|매수도|비고|메모|상세|내역|^side|^type|transaction|항목/],
];
const roleOf = h => { const s = flat(h); return (s && s.length < 40 && isNaN(s[0]) && (HEADS.find(([, re]) => re.test(s)) || [])[0]) || ''; };
const moneyOf = h => /\((외|usd|\$|달러|현지)|외화|usd|us\$|달러|현지/i.test(flat(h)) ? 'f' : /\((원|krw|₩)|원화|krw|환산/i.test(flat(h)) ? 'w' : '';

// 거래 종류. s = 그 줄의 '구분·적요' 글자, stock = 종목이 적혀 있는지, coded = 종목코드까지 있는지
// buy sell | div 배당금 interest 이자 | in out 입고·출고 | corp 분할·무상 등 | offer 공모·유상 | fx 환전 | cashin cashout | fee | other 주식이 아닌 상품 | ? 모름
const divOrTax = s => /세금|추징|환급|소득세|배당세|원천|withholding|tax/.test(s) && !/세후|세전|공제|차감|징수후|취소/.test(s) ? 'fee' : 'div';
function kindOf(s, stock, coded) {
  s = flat(s).replace(/입출금|입출고|매도\/?매수|매수\/?매도/g, '');
  if (!s) return '';
  const trade = /매수|매도|\bbuy\b|\bsell\b/.test(s);
  if (/취소|착오|오류정정/.test(s)) return trade || /입고|출고/.test(s) ? '?' : /배당|분배/.test(s) ? 'div' : 'etc';   // 취소된 배당은 5_div.js에서 원래 줄과 함께 뺀다
  if (!stock && /환전|외화(매수|매도)|달러(매수|매도)|통화(매수|매도)/.test(s)) return 'fx';
  if (!(coded && trade) && /(^|[^a-z])(rp|cma|mmf|mmda|els|dls|elb|cd|cp)([^a-z]|$)|환매조건|발행어음|채권|전자단기|단기사채/.test(s)) return 'other';
  if (/증거금|환불/.test(s)) return 'etc';
  const buy = /매수|\bbuy\b/.test(s), sell = /매도|\bsell\b/.test(s);
  if (buy && sell) return '?';
  if (buy || sell) return buy ? 'buy' : 'sell';
  if (/(배당|분배)금|dividend/.test(s)) return divOrTax(s);
  if (/주식배당|배당주|무상|분할|병합|감자|합병|교환|전환|단수주|종목변경|변경상장|권리|스핀/.test(s)) return 'corp';
  if (/배당|분배/.test(s)) return divOrTax(s);
  if (/이용료|이자/.test(s)) return 'interest';
  if (/공모|청약|유상|배정/.test(s)) return 'offer';
  if (/입고/.test(s) !== /출고/.test(s)) return /입고/.test(s) ? 'in' : 'out';
  if (/환전/.test(s)) return 'fx';
  if (/수수료|세금|세$|세출금|원천|소득세|주민세|보관료|이용대금/.test(s)) return 'fee';
  if (/입금/.test(s) !== /출금/.test(s)) return /입금/.test(s) ? 'cashin' : 'cashout';
  if (/이체|송금|뱅킹/.test(s)) return 'cash';
  return '?';
}

// 종목 칸 → { code, name, market }. market: KR US GOLD, 'X' = 다른 나라. isin = 코드로 바꾸지 못한 국제번호
// 금현물 = 한국거래소 금시장의 금 ('금 99.99_1Kg', '미니금 99.99_100g', '금현물'). 달러로 산 금('금 ETF(SPDR)', '금(GLD)', 뉴욕의 'GOLD')은 미국 종목이다
const GOLD_NAME = /^(krx[\s_-]*)?(미니[\s_-]*)?금(현물|지금|99|[\s_\-(]|1kg|100g|$)|^gold$/i, GOLD_FUND = /et[fnp](?![a-z])|펀드|신탁|트러스트|trust|셰어|shares?(?![a-z])|선물|레버리지|인버스|곱버스|채굴|광산|금광|[\d.]\s*(배|x(?![a-z]))|\((?!xau|krx|au\)|gold|kg)[a-z]{2,5}\)/i;
// 금현물 계좌의 표에는 종목 칸이 없기도 하다: 표의 제목이나 파일 이름, 또는 거래 종류('금현물매수')로 안다 ('현금매수'는 아니다)
const GOLD_TITLE = /금\s*현물|금\s*시장|krx\s*금|금\s*99[.,]?99/i, GOLD_WORD = /금\s*현물|krx\s*금|(^|[^가-힣])금\s*(장내|장외)?\s*매[수도]/i;
const isNameless = (recs, cols) => !recs.some(r => !isTotal(r.cells) && cols.some(c => r.cells[c] !== '' && r.cells[c] !== undefined));
const isGoldName = s => GOLD_NAME.test(s) && !GOLD_FUND.test(s);
// usd = 달러로 거래한 줄 (이름 칸의 영문을 종목코드로 볼지. 'KODEX 반도체', '…(TR)' 같은 국내 이름과 헷갈리지 않게)
function stockOf(codes, name, usd) {
  name = String(name ?? '').replace(/\n/g, ' ').trim();
  const out = { code: '', name, market: '', isin: '' };
  const take = v => {
    let s = String(v ?? '').trim().toUpperCase();
    if (typeof v === 'number') s = v % 1 === 0 && v > 0 && v < 1e6 ? String(v).padStart(6, '0') : '';
    if (!s || out.code) return;
    let m;
    if (/^(M?0402\d{4}|KRD0402\d{5})$/.test(s)) Object.assign(out, { code: 'GOLD', market: 'GOLD' });
    else if ((m = s.match(/^[AJQ]?(\d[0-9A-Z]{5})$/)) && /\d{4}/.test(s)) Object.assign(out, { code: m[1], market: 'KR' });
    else if ((m = s.match(/^KR[0-9A-Z](\d[0-9A-Z]{5})[0-9A-Z]{3}$/))) m[1].endsWith('0') ? Object.assign(out, { code: m[1], market: 'KR' }) : Object.assign(out, { isin: s, market: 'KR' });   // 우선주는 국제번호와 코드의 끝자리가 달라 이름으로 찾는다
    else if (/^[A-Z]{2}[0-9A-Z]{9}\d$/.test(s) && /\d{3}/.test(s)) Object.assign(out, { isin: s, market: out.market || 'US' });
    else if ((m = s.replace(/^(US|NAS(DAQ)?|NYSE?|AMEX?|AMS|NYQ|NSQ|ASQ)[:\s_]+/, '').replace(/[.:\s](US|O|N|OQ|K|P|NAS|NYS|AMS|AMEX|NASDAQ|NYSE)$/, '').match(/^[A-Z]{1,5}([./-][A-Z]{1,2})?$/))) Object.assign(out, { code: m[0].replace(/[/-]/, '.'), market: 'US' });
  };
  codes.forEach(take);
  // '삼성전자(005930)', '[005930] 삼성전자', 'AAPL 애플'처럼 이름 칸에 코드가 함께 적힌 것
  const word = usd ? '[A-Z]{1,5}(?:[./][A-Z])?' : 'A?\\d[0-9A-Z]{5}', tail = name.match(new RegExp(`^(.+?)\\s*[(\\[]\\s*(${word})\\s*[)\\]]$`)), front = name.match(new RegExp(`^[(\\[]?\\s*(${word})\\s*[)\\]]?\\s+(.*[가-힣].*)$`));
  const [title, code] = tail ? [tail[1], tail[2]] : front ? [front[2], front[1]] : [];
  if (title && !/^(ETF|ETN|ETP|ADR|INC|CO|PLC|LTD|REIT|CLASS|SPDR|ARK|TSMC|KLA|[A-C])$/.test(code)) { take(code); if (out.code === code.replace(/^A(?=\d)/, '')) out.name = title.trim(); }
  if (!usd && (out.market !== 'US' || (out.code === 'GOLD' && /금/.test(name))) && isGoldName(name)) Object.assign(out, { code: 'GOLD', market: 'GOLD', isin: '' });
  return out;
}
const CUR = v => { const s = flat(v).toUpperCase(); return !s ? '' : /^(KRW|원|원화|₩|한국원?|대한민국원)$/.test(s) ? 'KRW' : /^(USD|US\$|\$|달러|미국달러?|미달러)$/.test(s) ? 'USD' : /^[A-Z]{3}$/.test(s) ? s : /엔/.test(s) ? 'JPY' : /홍콩/.test(s) ? 'HKD' : /위안/.test(s) ? 'CNY' : /유로/.test(s) ? 'EUR' : ''; };

// ── 표 하나를 어떻게 읽을지 후보를 만든다 ── 제목이 한 줄, 두 줄을 합친 것, 한 거래가 두세 줄인 것
const isBlank = r => r.every(v => v === '');
// 사람 이름처럼 보이는 말. 제목 줄 근처에 적힌 고객 이름이 표의 제목으로 섞여 들어오지 않게 하고, AI에 보낼 때 가린다
const SURNAME = '김이박최정강조윤장임한오서신권황안송류유전홍고문양손배백허남심노하곽성차주우구민나진지엄채원천방공현함변염여추도소석선설마길연위표명기반라왕금옥육인맹제모탁국어은편용예경봉사부';
const LABEL = /고객|성명|성함|예금주|명의|이름|계좌|조회|기준일|출력|발급|주소|전화|연락처|생년월일|지점|영업점/;
const nameLike = w => { const s = String(w).trim().replace(/님$/, ''); return /^[가-힣]{2,4}$/.test(s) && SURNAME.includes(s[0]) && !roleOf(s) && !LABEL.test(s) && !/[금액량가번분형태구]$|수수료|종목|거래|주문|체결/.test(s); };
// '고객명 | 홍길동', '계좌번호: 1234-56'처럼 이름표와 값이 나란한 줄은 표의 제목 줄이 아니다
const isInfo = r => { const l = r.filter(v => v !== '').map(v => String(v).trim()); return l.some((v, i) => /^[가-힣]{2,4}님$/.test(v) || (LABEL.test(flat(v)) && (/[::]\s*\S|\d{4}/.test(v) || (i + 1 < l.length && (/\d{4}/.test(l[i + 1]) || nameLike(l[i + 1])))))); };
const wordy = r => [...new Set(r.filter(v => typeof v === 'string' && v && num(v) === null && !dayOf(v) && v.length < 40))];   // 여러 칸을 합친 것은 한 번만 센다
// 합계 줄: 첫 칸이 '합계…'이거나, 어느 칸에 '소계', '매수계'처럼만 적혀 있는 줄 (종목 이름 '이월드', 'TotalEnergies'는 아니다)
const SUM_WORD = /^[[<(*\s]*((매수|매도|매매|종목|일자?|월|년|거래|총|중|소|누|현금|신용)?(합계|소계|총계|누계|계)|(전일|전월|전기)이월|이월|(sub|grand)?\s*total)[\]>)*:\s]*$/i;
const isTotal = r => /^[[<(*]*(합계|소계|총계|총합계|누계|(전일|전월|전기)?이월(잔|금|$|\W)|(sub|grand)?totals?($|[^a-z]))/.test(flat(r.find(v => v !== ''))) || r.some(v => typeof v === 'string' && v.length < 20 && SUM_WORD.test(flat(v)));
function layouts(rows, title = '', gold = false) {
  const heads = [];
  rows.slice(0, 120).forEach((r, i) => {
    const roles = new Set(r.map(v => typeof v === 'string' ? roleOf(v) : '').filter(x => x && x !== 'x')), n = wordy(r).length, digits = r.filter(v => v !== '' && num(v) !== null).length;
    if (n > 2 && digits <= n / 3 && !isInfo(r)) heads.push({ i, n: roles.size + Math.min(n, 20) / 100 });
  });
  heads.sort((a, b) => b.n - a.n || a.i - b.i);
  const out = [], seen = new Set();
  const add = (from, lines, join) => {
    const id = from + ',' + lines + ',' + join, end = from + (join ? 2 : lines);
    if (from < 0 || end > rows.length || seen.has(id) || (join && new Set(rows[from].filter(v => v !== '')).size < 2)) return;
    seen.add(id);
    const top = rows.slice(from, end), names = !lines ? rows[from].map(() => '') : join ? top[0].map((v, c) => [...new Set([v, top[1][c]].filter(x => typeof x === 'string' && x))].join(' ')) : top.flat().map(v => typeof v === 'string' ? v : '');
    const same = new Set(top.map(r => flat(r.join('|')))), recs = [], body = [];
    for (let i = end; i < rows.length; i++) if (!isBlank(rows[i]) && !same.has(flat(rows[i].join('|')))) body.push(i);
    if (join || lines < 2) for (const i of body) recs.push({ at: i, cells: rows[i] });
    else {
      // 한 거래가 여러 줄: 첫 줄에 날짜가 있는 줄부터 묶는다 (날짜 칸이 없는 표는 그냥 차례로)
      const dated = top[0].map((v, c) => c).filter(c => ['tday', 'date', 'oday', 'sday'].includes(roleOf(top[0][c])));
      for (let k = 0; k + lines <= body.length;) {
        if (dated.length && !dated.some(c => dayOf(rows[body[k]][c]))) { recs.push({ at: body[k], cells: rows[body[k]].concat(Array(rows[0].length * (lines - 1)).fill('')), lone: true }); k++; continue; }
        recs.push({ at: body[k], cells: body.slice(k, k + lines).flatMap(i => rows[i]) });
        k += lines;
      }
    }
    const before = rows.slice(0, from);
    const text = [...names, ...before.flat(), title].join(' '), us = /해외|미국|외화|달러|usd|\bus\b/i.test(text);
    out.push({ from, end, lines: join ? 1 : lines, join, names, recs, before, us, gold: gold || (!us && GOLD_TITLE.test(text)) });
  };
  for (const { i } of heads.slice(0, 5)) {
    add(i, 1);
    const next = rows[i + 1], after = rows[i + 2], texty = r => r && wordy(r).length > 1 && !isInfo(r) && r.filter(v => v !== '' && (num(v) !== null || dayOf(v))).length <= 1;
    if (texty(next)) { add(i, 1, true); add(i, 2); if (texty(after)) add(i, 3); }
    if (i && texty(rows[i - 1])) { add(i - 1, 1, true); add(i - 1, 2); }
  }
  if (!out.length) add(rows.findIndex(r => r.some(v => dayOf(v)) && r.filter(v => v !== '' && num(v) !== null).length > 1), 0);   // 제목 줄이 없는 표
  return out;
}

const colsOf = (roles, ...want) => roles.map((r, c) => want.includes(r) ? c : -1).filter(c => c >= 0);
const share = (recs, c, test) => { let n = 0, hit = 0; for (const { cells } of recs) if (cells[c] !== '' && cells[c] !== undefined) { n++; if (test(cells[c])) hit++; } return n ? hit / n : 0; };
// 칸의 뜻은 합계 줄과, 한두 칸만 적힌 안내 줄을 빼고 본다 (거래가 한두 건뿐인 파일에서는 그런 줄이 절반을 차지한다)
const bodyOf = recs => { const list = recs.filter(r => !isTotal(r.cells)), full = list.filter(r => r.cells.filter(v => v !== '' && v !== undefined).length > 2); return full.length ? full : list; };
const near = (a, b, tol) => Math.abs(a - b) <= tol;
// 수량×단가가 금액과 맞는지. 단가는 반올림한 평균일 수 있어 단가 끝자리만큼 봐준다
const multiplies = (q, p, a, unit) => q > 0 && p > 0 && a > 0 && near(q * p, a, q * unit * 1.01 + Math.max(unit < 1 ? 0.011 : 1.01, a * 1e-7));

// 통화 칸이 없어도 달러 환율이 적힌 줄은 달러로 거래한 것이다
const isDollar = (cells, rates) => rates.some(c => { const v = num(cells[c]); return v > 700 && v < 2500; });

// ── 거래내역 ──
// words = 이 양식에서 AI나 사용자가 알려 준 거래 종류 { 적힌 글자: 종류 }
function readTrades(lay, roles, words = {}) {
  const { recs, names } = lay, body = bodyOf(recs), some = list => list.length ? list : null, texts = c => share(body, c, v => typeof v === 'string' && num(v) === null && !dayOf(v)) > 0.6;
  let kinds = colsOf(roles, 'kind');
  const isKind = v => /매수|매도/.test(v);
  if (!kinds.some(c => share(body, c, isKind) > 0)) kinds = [...kinds, ...names.map((_, c) => c).filter(c => !['name', 'who', 'acct'].includes(roles[c]) && share(body, c, isKind) > 0.3)];
  const pair = colsOf(roles, 'bq').length && colsOf(roles, 'sq').length;
  // 날짜: 체결일 > 거래일 > 주문일 > 결제일. 제목으로 못 찾으면 날짜가 적힌 칸
  const dated = c => share(body, c, v => !!dayOf(v)) > 0.5;
  const dates = ['tday', 'date', 'oday', 'sday'].flatMap(r => colsOf(roles, r).filter(dated).map(c => [c, r]));
  let [date, basis] = dates[0] || [null, ''];
  if (date === null) {
    const c = names.map((_, i) => i).filter(i => !roles[i] && share(body, i, v => typeof v === 'string' && !!dayOf(v)) > 0.8);
    if (c.length) { date = c.sort((a, b) => dayOf((recs.find(r => dayOf(r.cells[a])) || recs[0]).cells[a]) < dayOf((recs.find(r => dayOf(r.cells[b])) || recs[0]).cells[b]) ? -1 : 1)[0]; basis = 'date'; }
  }
  const settle = basis === 'sday' ? null : colsOf(roles, 'sday').find(dated);
  // 배당금만 모은 표에는 거래 종류 칸이 없다
  const only = !kinds.length && !pair && !colsOf(roles, 'avg', 'now', 'value', 'cost').length && (names.some(h => /배당금|분배금|배당액|배당소득/.test(flat(h))) || /(배당|분배)금?(입금|지급|수령|소득)*(내역|현황|조회|명세)/.test(flat(lay.before.flat().join(' ')))) ? 'div' : '';
  if (date === null || !(kinds.length || pair || only)) return null;
  if (only) roles = roles.map((r, c) => r || (/^(외화|원화|세전|총|현금)?(배당금|분배금|배당액)(\(.*\))?$/.test(flat(names[c])) ? 'amt' : r));
  const codes = some(colsOf(roles, 'code')) || names.map((_, c) => c).filter(c => !roles[c] && share(body, c, v => typeof v === 'string' && /^A?\d{6}$/.test(v)) > 0.8);
  const titles = colsOf(roles, 'name').filter(c => texts(c) || !codes.length), curs = colsOf(roles, 'cur'), times = [...colsOf(roles, 'time'), date];
  // 취소하거나 체결되지 않은 주문
  const status = colsOf(roles, 'status'), isOff = (c, v) => { const w = flat(v); return (/취소/.test(flat(names[c])) && /^(y|yes|예|o|1|true)$/.test(w)) || (/미체결|취소|거부|접수|확인/.test(w) && !/(^|[^미])체결/.test(w)); };

  // 줄마다 날짜·종류·종목
  const list = [], junk = [], rates = colsOf(roles, 'fx', 'avgfx'), allGold = lay.gold && isNameless(recs, [...codes, ...titles]);
  let lastDay = '';
  for (const { at, cells, lone } of recs) {
    if (isTotal(cells)) continue;
    const marks = [...new Set(kinds.map(c => String(cells[c] ?? '').trim()).filter(Boolean))], word = marks.filter(v => num(v) === null).join(' ') || marks.join(' ');
    const cur = curs.map(c => CUR(cells[c])).find(Boolean) || (!curs.length && isDollar(cells, rates) ? 'USD' : '');
    const title = titles.map(c => cells[c]).find(v => v !== '' && v !== undefined), stock = stockOf(codes.map(c => cells[c]), title, cur ? cur === 'USD' : lay.us);
    if (cur && !['KRW', 'USD'].includes(cur)) stock.market = 'X';
    if (!stock.code && !stock.isin && !stock.name && (cur || 'KRW') === 'KRW' && (pair || /매수|매도|입고|출고|인출/.test(word)) && (allGold || cells.some(v => typeof v === 'string' && GOLD_WORD.test(v)))) Object.assign(stock, { code: 'GOLD', market: 'GOLD' });
    let day = dayOf(cells[date]), by = basis;
    if (!day) for (const [c, r] of dates.slice(1)) if (!day && dayOf(cells[c])) { day = dayOf(cells[c]); by = r; }
    const has = !!(stock.code || stock.isin || (stock.name && !kindOf(stock.name)) );
    const bare = stock.name && word !== stock.name && word.includes(stock.name) ? word.split(stock.name).join(' ') : word;
    const kind = pair ? 'pair' : only || [word, ...marks].map(v => words[flat(v)]).find(Boolean) || kindOf(bare, has, !!stock.code);
    if (!day && !lone && ['buy', 'sell', 'pair'].includes(kind) && cells[date] === '') day = lastDay;   // 같은 날짜는 첫 줄에만 적는 표
    if (day) lastDay = day;
    if (!day) { if (!isBlank(cells)) junk.push({ at, cells }); continue; }
    list.push({ at, cells, day, by, settle: settle === undefined || settle === null ? '' : dayOf(cells[settle]), time: times.map(c => timeOf(c === date && !/:|\d{14}/.test(String(cells[c])) ? '' : cells[c])).find(Boolean) || '',
      kind, word, stock, has, told: !!cur, cur: cur || (stock.market === 'US' ? 'USD' : stock.market === 'KR' || stock.market === 'GOLD' ? 'KRW' : ''), off: status.some(c => isOff(c, cells[c])), blank: cells[date] === '' });
  }
  if (!list.length) return null;
  const at = (x, c) => c === undefined || c === null || c < 0 ? null : num(x.cells[c]);
  const cols = { date, kinds, codes, titles, by: {} };

  // 수량·단가·금액: 통화마다 검산이 가장 많이 맞는 칸을 고른다
  for (const cur of new Set(list.map(x => x.cur))) {
    const mine = list.filter(x => x.cur === cur && (x.kind === 'buy' || x.kind === 'sell') && !x.off), foreign = cur && cur !== 'KRW';
    const open = names.map((_, c) => c).filter(c => !roles[c] && share(body, c, v => num(v) !== null) > 0.8);
    const right = c => { const m = moneyOf(names[c]); return m === (foreign ? 'f' : 'w') ? 2 : m ? 0 : 1; };   // 달러 거래는 외화 칸, 원화 거래는 원화 칸 먼저
    const pick = (...want) => colsOf(roles, ...want).sort((a, b) => right(b) - right(a));
    // 주문한 수량·값과 체결된 수량·값이 함께 있으면 체결된 쪽
    const filledOf = list => { const l = list.filter(c => /체결|약정/.test(flat(names[c])) && mine.some(x => at(x, c))); return l.length ? l : list; };
    const Q = filledOf(pick('qty')), P = filledOf(pick('price').length ? pick('price') : pick('avg')), A = pick('amt'), nets = pick('net');
    const qs = Q.length ? Q : open, ps = P.length ? P : Q.length ? open : [], unitOfCol = c => 10 ** -Math.min(4, mine.reduce((n, x) => Math.max(n, decimals(x.cells[c])), 0));
    const cost = [...pick('fee'), ...pick('tax')].filter(c => mine.some(x => at(x, c))).slice(0, 7), sum = (x, set) => set.reduce((n, c) => n + Math.abs(at(x, c) || 0), 0);
    const sets = Array.from({ length: 1 << cost.length }, (_, m) => cost.filter((_, i) => m >> i & 1)).sort((a, b) => b.length - a.length);
    // 금액 칸이 없고 정산금액만 있으면, 수수료·세금을 되돌려 금액을 구한다
    const grossOf = c => x => Math.abs(at(x, c) || 0), fromNet = (n, set) => x => { const v = Math.abs(at(x, n) || 0); return !v ? 0 : x.kind === 'sell' ? v + sum(x, set) : v - sum(x, set); };
    const as = A.length ? A.map(c => ({ c, of: grossOf(c) })) : nets.length ? nets.flatMap(n => sets.map(set => ({ c: n, set, of: fromNet(n, set) }))) : open.map(c => ({ c, of: grossOf(c) }));
    let best = { hit: -1 };
    for (const q of qs) for (const p of ps) if (p !== q) {
      const unit = unitOfCol(p), filled = mine.filter(x => Math.abs(at(x, q)) > 0 && at(x, p) > 0).length;
      for (const a of [...as, null]) if (!a || (a.c !== q && a.c !== p)) {
        const hit = a ? mine.filter(x => multiplies(Math.abs(at(x, q)), at(x, p), a.of(x), unit)).length : 0;
        const score = hit * 2 + filled + (right(p) + right(a ? a.c : p)) / 100;
        if (best.hit < 0 || score > best.score) best = { hit, score, q, p, a, unit };
      }
    }
    if (best.hit < 0 && qs.length === 1 && as.length) best = { hit: 0, q: qs[0], p: null, a: as[0], unit: 1 };   // 단가가 없는 표: 금액÷수량
    // 찾은 칸의 제목이 낯설면, 검산이 거의 다 맞을 때만 믿는다
    if ([best.q, best.p].some(c => c !== null && c !== undefined && !roles[c]) && !(mine.length > 4 && best.hit >= mine.length * 0.95)) best = { hit: 0 };
    const by = cols.by[cur] = { q: best.q, p: best.p, a: best.a || null, amts: A, unit: best.unit, checked: best.hit, right };

    // 수수료·세금: 정산금액과 맞아떨어지는 칸들의 합
    const tol = foreign ? 0.021 : 2.1;
    let fit = { hit: -1, set: [] };
    if (by.a && by.a.set) fit = { hit: best.hit, set: by.a.set, n: by.a.c };
    else for (const n of nets) for (const set of sets) {
      const hit = mine.filter(x => { const a = by.a ? by.a.of(x) : 0, v = Math.abs(at(x, n) || 0); return a && v && near(x.kind === 'buy' ? a + sum(x, set) : a - sum(x, set), v, tol); }).length;
      if (hit > fit.hit) fit = { hit, set, n };
    }
    if (fit.hit > mine.length * 0.6) Object.assign(by, { cost: fit.set, net: fit.n, netOk: fit.hit });
    else {
      // 정산금액으로 확인할 수 없으면 '계·합'이 붙은 칸을, 없으면 같은 통화의 칸을 모두 더한다
      const part = role => { const c = cost.filter(x => roles[x] === role && (right(x) || !cost.some(y => roles[y] === role && right(y)))), t = c.find(x => /계$|합/.test(flat(names[x]))); return t !== undefined ? [t] : c.filter(x => right(x) === right(c[0])); };
      Object.assign(by, { cost: [...part('fee'), ...part('tax')], net: nets[0], netOk: 0 });
    }
    by.fees = by.cost.filter(c => roles[c] === 'fee');
    by.taxes = by.cost.filter(c => roles[c] === 'tax');
    by.sum = sum;
  }

  // 줄마다 숫자
  const fxs = colsOf(roles, 'fx'), lefts = colsOf(roles, 'left'), cashs = colsOf(roles, 'cash'), one = (...r) => colsOf(roles, ...r)[0];
  const out = [];
  let torn = 0;
  for (const x of list) {
    const by = cols.by[x.cur], abs = c => { const v = at(x, c); return v === null ? 0 : Math.abs(v); };
    const base = { at: x.at, blank: x.blank, day: x.day, by: x.by, settle: x.settle, time: x.time, word: x.word, code: x.stock.code, isin: x.stock.isin, name: x.stock.name, market: x.stock.market, cur: x.cur, cells: x.cells,
      fx: fxs.map(c => at(x, c)).find(v => v > 100 && v < 5000) || 0, left: lefts.map(c => at(x, c)), cash: cashs.map(c => at(x, c)) };
    if (pair) {
      for (const [kind, q, p, a] of [['buy', 'bq', 'bp', 'ba'], ['sell', 'sq', 'sp', 'sa']]) {
        const qty = abs(one(q)), amt = abs(one(a)), price = abs(one(p)) || (qty ? amt / qty : 0);
        if (qty) out.push({ ...base, kind, qty, price, amt: amt || qty * price, fee: 0, tax: 0, ok: !!(amt && multiplies(qty, price, amt, 1)), left: [] });
      }
      continue;
    }
    const inq = abs(one('inq')), outq = abs(one('outq')), signed = at(x, by.q) || 0;
    let kind = x.off ? 'etc' : x.kind, qty = Math.abs(signed) || inq || outq;
    if ((kind === '?' || !kind) && x.has && (inq || outq)) kind = inq ? 'in' : 'out';
    if (kind === 'corp') base.dir = outq || /출고/.test(flat(x.word)) || signed < 0 ? -1 : 1;
    // 매수·매도인데 수량 칸의 글을 숫자로 읽지 못한 줄은 말없이 버리지 않고 '넣지 않은 줄'로 보여 준다
    if ((kind === 'buy' || kind === 'sell') && !qty && num(x.cells[by.q]) === null && /\d/.test(String(x.cells[by.q] ?? ''))) { torn++; junk.push({ at: x.at, cells: x.cells }); continue; }
    if ((kind === 'buy' || kind === 'sell') && !qty) kind = 'etc';                                // 주문만 하고 체결되지 않은 줄, 매매대금만 적힌 줄
    const trade = kind === 'buy' || kind === 'sell';
    let price = abs(by.p), amt = by.a ? by.a.set && !trade ? 0 : by.a.of(x) : 0, ok = false;
    if (qty && price && amt) { ok = multiplies(qty, price, amt, by.unit); if (ok) price = amt / qty; }   // 반올림한 단가보다 금액÷수량이 정확하다
    else if (qty && !price && amt) price = amt / qty;
    const fee = by.sum(x, by.fees), tax = by.sum(x, by.taxes), inm = abs(one('inm')), outm = abs(one('outm'));
    const net = abs(by.net) || inm || outm || (trade ? 0 : amt);
    if (kind === 'cash') kind = inm ? 'cashin' : outm ? 'cashout' : 'etc';
    const row = { ...base, kind, qty, price, amt: amt || qty * price, fee, tax, net, ok, raw: amt > 0 && !!by.a };
    if (trade) goldByPrice(row, x.told);
    if (kind === 'div') {
      if (!amt) row.amt = by.amts.map(abs).find(v => v > 0) || row.amt;
      // 배당에서만 떼는 세금 칸은 거래로는 확인되지 않으므로 따로 본다. 입금된 금액이 따로 적혀 있지 않으면 금액에서 세금을 뺀다
      const taxes = colsOf(roles, 'tax').filter(c => by.right(c)), sum = taxes.find(c => /계$|합/.test(flat(names[c]))), cut = sum === undefined ? by.sum(x, taxes) : abs(sum), got = [by.net, one('inm'), one('outm')].find(c => abs(c) > 0);
      row.net = got === undefined ? Math.max(0, row.amt - cut) : abs(got);
      Object.assign(row, { tax: cut, gross: row.amt > row.net * 1.0001 ? row.amt : cut ? row.net + cut : 0, told: x.told, sure: got !== undefined, pre: got === undefined && !cut && /세전/.test(flat(names[(by.a || {}).c ?? by.amts[0]] || '')), won: x.cur === 'USD' && moneyOf(names[got === undefined ? (by.a || {}).c : got]) === 'w' });
    }
    out.push(row);
  }

  dropSums(out);

  // 오래된 거래가 앞에 오도록. 시각이 있으면 시각까지
  const up = out.reduce((n, x, i) => n + (i ? (x.day > out[i - 1].day) - (x.day < out[i - 1].day) : 0), 0), isTrade = x => x.kind === 'buy' || x.kind === 'sell';
  const timed = out.filter(isTrade).every(x => x.time);
  out.forEach((x, i) => { x.i = i; });
  const order = way => [...out].sort((a, b) => a.day < b.day ? -1 : a.day > b.day ? 1 : timed && a.time && b.time && a.time !== b.time ? (a.time < b.time ? -1 : 1) : (a.i - b.i) * way);
  const ways = (up < 0 ? [-1, 1] : [1, -1]).map(way => { const list = order(way); return { list, left: pickLeft(list, lefts, names) }; }), right = l => l ? l.ok - l.bad : 0;
  const { list: sorted, left } = right(ways[1].left) > right(ways[0].left) ? ways[1] : ways[0];
  sorted.forEach((x, i) => { const v = left ? x.left[left.n] ?? null : null; x.i = i; x.left = left && left.lone ? null : v; if (left && left.lone && v !== null) x.hint = v; });
  const trades = sorted.filter(isTrade), full = x => x.qty > 0 && x.price > 0 && (x.code || x.isin || x.name);
  const res = { type: 'trades', out: sorted, trades, junk, basis, cols, roles, timed, leftOk: left ? left.ok : 0, leftBad: left ? left.bad : 0, good: trades.filter(full).length, checked: trades.filter(x => x.ok).length, raw: trades.filter(x => x.raw).length, torn };
  res.score = res.good * 2 + res.checked + (res.leftOk || 0) + out.filter(x => !['?', '', 'etc'].includes(x.kind)).length * 0.5;
  return res;
}
// 마지막으로 값을 본다. 금현물은 1g에 몇만 원이 넘는다 → 1만도 안 되는 '금'은 달러로 산 미국 종목이고, 1만이 넘는 'GOLD'는 금현물이다. told = 통화가 적혀 있던 줄
function goldByPrice(x, told) {
  const p = x.price || x.now || x.avg;
  if (x.market === 'GOLD' && p > 0 && p < 10000) Object.assign(x, { code: '', isin: '', market: '', cur: told ? x.cur : 'USD' });
  else if (x.market === 'US' && x.code === 'GOLD' && !told && p >= 10000) Object.assign(x, { isin: '', market: 'GOLD', cur: 'KRW' });
}
// 날짜 없이 그 위 거래들의 합만 적은 줄(종목별 소계)을 뺀다. 날짜가 빈 줄이 모두 그런 줄일 때만 (같은 날짜를 첫 줄에만 적는 표에는 합과 다른 줄이 있다)
function dropSums(out) {
  const sums = new Map(), hits = [], ids = new Set(), trade = x => (x.kind === 'buy' || x.kind === 'sell') && x.qty > 0;
  let other = false;
  for (const x of out) {
    if (!trade(x)) continue;
    const id = (x.code || x.isin || normName(x.name)) + '|' + x.kind, s = sums.get(id) || { qty: 0, amt: 0, n: 0 };
    ids.add(id);
    if (x.blank && s.n && near(s.qty, x.qty, 1e-6) && near(s.amt, x.amt, Math.max(1.01, s.amt * 1e-3))) { hits.push([x, s.n, id]); sums.delete(id); continue; }
    if (x.blank) other = true;
    sums.set(id, { qty: s.qty + x.qty, amt: s.amt + x.amt, n: s.n + 1 });
  }
  if (other || !(hits.some(h => h[1] > 1) || (hits.length > 1 && new Set(hits.map(h => h[2])).size === ids.size))) return;
  const gone = new Set(hits.map(h => h[0]));
  for (let i = out.length - 1; i >= 0; i--) if (gone.has(out[i])) out.splice(i, 1);
}
// '잔고수량' 칸: 종목마다 바로 앞 줄의 잔고에 이번 거래를 더하고 빼면 맞는지. 맞으면 빠진 줄이 없다는 뜻이다
const signOf = x => x.kind === 'sell' || x.kind === 'out' ? -1 : ['buy', 'in', 'offer'].includes(x.kind) ? 1 : x.kind === 'corp' ? x.dir || 1 : 0;
function pickLeft(list, lefts, names) {
  let best = null, lone = null;
  lefts.forEach((c, n) => {
    const last = new Map(), title = flat(names[c]);
    let ok = 0, bad = 0, odd = !/수량|주수|좌수/.test(title) || /잔여|주문|체결/.test(title);
    for (const x of list) {
      const s = signOf(x), v = x.left[n], key = x.code || x.isin || normName(x.name);
      if (!s || !x.qty || v === null || v === undefined || !key) continue;
      if (v < 0 || (s > 0 && v < x.qty)) odd = true;   // 사고 나서 남은 수량이 산 수량보다 적을 수는 없다
      if (last.has(key)) near(last.get(key) + s * x.qty, v, 1e-6) ? ok++ : bad++;
      last.set(key, v);
    }
    if (ok + bad && (!best || ok - bad > best.ok - best.bad)) best = { n, ok, bad };
    else if (!lone && last.size && !odd) lone = { n, ok: 0, bad: 0, lone: true };   // 종목마다 한 번씩만 거래해 확인할 수 없다
  });
  return best && best.bad <= best.ok * 0.1 ? best : best ? null : lone;   // 거의 안 맞으면 다른 뜻의 칸이다 (예: 예수금)
}

// ── 잔고 ──
function readBalance(lay, roles) {
  const { recs, names } = lay, body = bodyOf(recs), codes = colsOf(roles, 'code'), titles = colsOf(roles, 'name');
  // 결제잔고(마지막 이틀의 거래를 세지 않은 수량)나 전일·금일 수량은 다른 수량 칸이 없을 때만 쓴다
  const part = c => /결제|전일|금일|당일/.test(flat(names[c])) ? 1 : 0, Q = [...colsOf(roles, 'left'), ...colsOf(roles, 'qty'), ...(colsOf(roles, 'sq').length ? [] : colsOf(roles, 'bq'))].sort((a, b) => part(a) - part(b)), num2 = (x, c) => c === undefined || c === null ? 0 : num(x.cells[c]) || 0;
  const V = [['avg', 'cost'], ['now', 'value'], ['bp', 'ba'], ['price', 'amt'], ['avg', 'ba'], ['bp', 'cost']];
  const allGold = lay.gold && isNameless(recs, [...codes, ...titles]);
  if (!(codes.length || titles.length || allGold) || !Q.length) return null;
  // 날짜나 판 값이 줄마다 적힌 표는 잔고가 아니라 거래나 실현손익 목록이다
  const filled = (c, test) => share(body, c, test) > 0.5;
  if (colsOf(roles, 'tday', 'date', 'oday', 'sday').some(c => !/^(매수|매입|취득|신규)/.test(flat(names[c])) && filled(c, v => !!dayOf(v))) || colsOf(roles, 'sp', 'sa').some(c => filled(c, v => num(v) > 0))) return null;
  if (colsOf(roles, 'real').length && !colsOf(roles, 'left', 'now', 'value').length) return null;
  const rows = recs.filter(r => !isTotal(r.cells)).map(r => {
    const cur = colsOf(roles, 'cur').map(c => CUR(r.cells[c])).find(Boolean) || (!colsOf(roles, 'cur').length && isDollar(r.cells, colsOf(roles, 'fx', 'avgfx')) ? 'USD' : ''), stock = stockOf(codes.map(c => r.cells[c]), titles.map(c => r.cells[c]).find(v => v !== ''), cur ? cur === 'USD' : lay.us);
    if (cur && !['KRW', 'USD'].includes(cur)) stock.market = 'X';
    if (allGold && (cur || 'KRW') === 'KRW') Object.assign(stock, { code: 'GOLD', market: 'GOLD' });
    return { ...r, stock, cur: cur || (stock.market === 'US' ? 'USD' : 'KRW') };
  }).filter(r => r.stock.code || r.stock.isin || r.stock.name);
  let best = null;
  for (const q of Q) for (const [p, a] of V) for (const pc of colsOf(roles, p)) for (const ac of colsOf(roles, a)) {
    const unit = 10 ** -Math.min(4, rows.reduce((n, x) => Math.max(n, decimals(x.cells[pc])), 0));
    const hit = rows.filter(x => multiplies(num2(x, q), num2(x, pc), Math.abs(num2(x, ac)), unit)).length;
    if (!best || hit > best.hit) best = { q, hit };
  }
  const q = best && best.hit ? best.q : Q[0], avgs = colsOf(roles, 'avg', 'bp'), costs = colsOf(roles, 'cost', 'ba'), nows = colsOf(roles, 'now'), values = colsOf(roles, 'value'), fxs = colsOf(roles, 'avgfx');
  const money = (x, list) => { const f = x.cur === 'USD', c = list.filter(i => rank(i, f) > 0).sort((a, b) => rank(b, f) - rank(a, f)); return c.map(i => num2(x, i)).find(v => v) || 0; };   // 달러 종목에 원화 값만 있으면 모르는 것으로 둔다
  const rank = (c, f) => { const m = moneyOf(names[c]); return m === (f ? 'f' : 'w') ? 2 : m ? 0 : 1; };
  const out = rows.map(x => {
    const qty = num2(x, q), cost = money(x, costs), avg = money(x, avgs) || (qty ? cost / qty : 0);
    return { at: x.at, code: x.stock.code, isin: x.stock.isin, name: x.stock.name, market: x.stock.market, cur: x.cur, qty, avg: cost && qty && multiplies(qty, avg, cost, 1) ? cost / qty : avg, cost, now: money(x, nows), value: money(x, values), fx: fxs.map(c => num2(x, c)).find(v => v > 100) || 0, cells: x.cells };
  }).filter(x => x.qty > 0);
  for (const x of out) goldByPrice(x, colsOf(roles, 'cur').some(c => CUR(x.cells[c])));
  if (!out.length || !(avgs.length || costs.length || nows.length || values.length)) return null;
  // 이름 칸에 종목코드만 적힌 줄: 한 종목을 두 줄에 나눠 적은 표를 한 줄씩 읽은 것이다
  const split = out.filter(x => !x.code && !x.isin && /^[A-Z]?\d{5}[0-9A-Z]$/.test(String(x.name).trim())).length;
  // 며칠 앞까지의 거래를 센 수량인지: '결제잔고'만 있으면 결제된 것까지(S), 결제잔고가 따로 있는데 그 옆의 칸을 골랐으면 체결한 것까지(T)
  const settledAt = c => /결제/.test(flat(names[c])), told = flat(lay.before.flat().join(' ')), basis = settledAt(q) || /결제(일|잔고)?기준/.test(told) ? 'S' : Q.some(settledAt) || /(체결|매매)(일|잔고)?기준/.test(told) ? 'T' : '';
  return { type: 'balance', basis, out, roles, checked: best ? best.hit : 0, good: out.length, score: out.length + (best ? best.hit : 0) - split * 3 };
}

// 표를 읽는 여러 방법을 모두 해 보고 가장 많이 맞는 것을 고른다.
// forms = AI나 사용자가 알려 준 양식 { 제목 줄: { cols: { 칸: 뜻 }, words: { 거래 종류 글자: 종류 }, hand: 사용자가 직접 고른 것, type } } (제목 줄이 같으면 다시 묻지 않는다)
const signature = names => names.map(flat).join('|') || '#' + names.length;
// want = 사용자가 정해 준 표의 종류 ('trades' | 'balance'). 비면 더 잘 맞는 쪽
function understand(table, forms = {}, want = '') {
  // PDF는 표를 되살리는 방법이 여럿이다 → 가장 많이 맞고, 읽지 못한 줄이 가장 적은 것 (맨 끝 칸에만 적힌 줄은 쪽의 머리글·바닥글이다)
  if (table.ways) {
    const worth = t => t.score * (doubts(t).length ? 0.3 : 1) - (t.junk || []).length * 0.25, all = table.ways.map(rows => { const t = understand({ ...table, ways: null, rows }, forms, want); return t.junk ? { ...t, junk: t.junk.filter(r => r.cells.some((v, c) => v !== '' && (c + 1) % (t.lay.names.length / t.lay.lines))) } : t; }), hand = all.filter(t => t.type && t.form && t.form.hand), known = hand.length ? hand : all.filter(t => t.type);   // 칸의 뜻을 직접 고른 방법이 있으면 그 가운데서
    if (known.length) return known.reduce((a, b) => worth(b) > worth(a) + 1e-6 ? b : a);
    return all.reduce((a, b) => b.lay && (!a.lay || likeTable(b.lay) > likeTable(a.lay) + 1e-6) ? b : a);
  }
  let best = null;
  const tried = layouts(table.rows, table.name + ' ' + (table.file || ''), table.gold), formOf = lay => forms[signature(lay.names)], hand = tried.find(lay => (formOf(lay) || {}).hand);
  for (const lay of hand ? [hand] : tried) {
    const known = formOf(lay), mine = lay.names.map(roleOf);
    for (const roles of [...(hand ? [] : [mine]), ...(known && known.cols ? [mine.map((r, c) => known.cols[c] || (hand ? '' : r))] : [])]) {
      for (const read of [readTrades, readBalance]) {
        if ((want || (known && known.type)) && (read === readTrades) !== ((want || known.type) === 'trades')) continue;
        const got = read(lay, roles, known && known.words);
        if (got && (!best || got.score > best.score * 1.02 + 0.5)) best = { ...got, lay, form: known && roles !== mine ? known : null };
      }
    }
  }
  return best || { type: '', out: [], lay: hand || mainLay(tried), score: 0 };
}
// 알아보지 못한 표에서 진짜 제목 줄로 보이는 것: 그 아래로 숫자가 든 줄이 가장 많이 이어지는 것
const likeTable = lay => { const wide = lay.names.filter(Boolean).length || lay.names.length; return total(lay.recs.slice(0, 200), r => { const n = r.cells.filter(v => v !== '').length, d = r.cells.filter(v => v !== '' && num(v) !== null).length; return d > 1 && n >= wide * 0.5 ? 1 : -0.3; }) + wide / 100 - lay.lines / 10; };
const mainLay = tried => tried.map(lay => [likeTable(lay), lay]).sort((a, b) => b[0] - a[0]).map(x => x[1])[0] || null;
// 제목은 거래내역이나 잔고인데 적힌 줄이 하나도 없는 표 (거래가 없던 기간을 조회한 파일)
const isEmptyTable = lay => !!lay && new Set(lay.names.map(roleOf).filter(r => r && r !== 'x')).size > 2 && !lay.recs.some(r => !isTotal(r.cells) && r.cells.some(v => v !== '' && (num(v) !== null || dayOf(v))));
// 제목만으로 뜻을 모르는 칸을 값으로 짐작한다. 직접 고르는 화면에 처음 골라 둘 때만 쓴다
function hintRoles(lay, roles) {
  const { names } = lay, recs = bodyOf(lay.recs).slice(0, 200), out = [...roles], has = (...want) => want.some(r => out.includes(r));
  const free = () => names.map((_, c) => c).filter(c => !out[c] && recs.some(r => r.cells[c] !== '' && r.cells[c] !== undefined)), kindsOf = c => new Set(recs.map(r => String(r.cells[c] ?? '')).filter(Boolean)).size;
  for (const c of free()) if (share(recs, c, v => (typeof v === 'string' || v > 19900000) && !!dayOf(v)) > 0.8) out[c] = !has('tday', 'date', 'oday') ? 'date' : has('sday') ? '' : 'sday';
  const code = has('code') ? undefined : free().find(c => share(recs, c, v => typeof v === 'string' && !!stockOf([v], '').code) > 0.8);
  if (code !== undefined) out[code] = 'code';
  if (!has('qty', 'price', 'amt')) {
    const nums = free().filter(c => share(recs, c, v => num(v) !== null) > 0.8), val = (r, c) => Math.abs(num(r.cells[c]) || 0), mid = c => recs.map(r => val(r, c)).sort((a, b) => a - b)[recs.length >> 1] || 0;
    let best = null;
    for (const a of nums) nums.forEach((q, i) => nums.slice(i + 1).forEach(p => {
      if (q === a || p === a) return;
      const unit = 10 ** -Math.min(4, recs.reduce((n, r) => Math.max(n, decimals(r.cells[q]), decimals(r.cells[p])), 0)), hit = recs.filter(r => val(r, q) !== 1 && val(r, p) !== 1 && multiplies(val(r, q), val(r, p), val(r, a), Math.min(unit, 0.1))).length;
      if (hit > recs.length * 0.6 && hit > (best ? best.hit : 0)) best = { hit, a, q, p };
    }));
    if (best) { const { a, q, p } = best, up = mid(q) > mid(p); out[a] = 'amt'; out[up ? p : q] = 'qty'; out[up ? q : p] = 'price'; }
  }
  const few = has('kind', 'bq', 'sq') ? [] : free().filter(c => kindsOf(c) > 1 && kindsOf(c) <= 8 && recs.length > kindsOf(c)).sort((a, b) => kindsOf(a) - kindsOf(b));
  if (few.length) out[few[0]] = 'kind';
  return out;
}
// 읽은 결과를 그대로 믿어도 되는지
function doubts(t) {
  if (!t.type) return ['표에서 날짜·종목·수량 칸을 찾지 못했습니다'];
  if (t.type === 'balance') return [];
  const out = [], strange = [...new Set(t.out.filter(x => x.kind === '?' && x.qty > 0).map(x => x.word))];
  if (t.good < (t.trades.length + (t.torn || 0)) * 0.98) out.push('수량이나 단가를 읽지 못한 줄이 많습니다');
  if (t.raw && t.checked < t.raw * 0.9) out.push('수량×단가가 금액과 맞지 않는 줄이 많습니다');
  if ((t.byAI || (t.form && !t.form.hand)) && t.trades.length && !t.raw) out.push('금액 칸이 없어 수량과 단가를 검산하지 못했습니다');
  if (!t.trades.length && !t.out.some(x => ['div', 'interest', 'fx', 'cashin', 'cashout', 'in', 'out', 'offer', 'corp'].includes(x.kind))) out.push('매수·매도를 찾지 못했습니다');
  const divs = t.out.filter(x => x.kind === 'div');
  if (!t.trades.length && divs.length && divs.filter(x => x.net > 0).length < divs.length * 0.5) out.push('배당금 금액을 읽지 못했습니다');
  if (strange.length) out.push(`처음 보는 거래 종류: ${strange.slice(0, 5).join(', ')}`);
  return out;
}
// 표 위에 적힌 조회기간과 기준일, 증권사
const DATE_TEXT = '\\d{4}\\s*[-./년]?\\s*\\d{1,2}\\s*[-./월]?\\s*\\d{1,2}';
function captionOf(before, extra = '') {
  const text = before.flat().filter(v => v !== '').join(' ') + ' ' + extra, m = text.match(new RegExp(`(${DATE_TEXT})\\s*일?\\s*(?:~|∼|～|-|–|_|부터|to)+\\s*(${DATE_TEXT})`));
  const a = m && dayOf(m[1].replace(/\s/g, '')), b = m && dayOf(m[2].replace(/\s/g, ''));
  // 잔고의 기준일. 조회한 날이나 파일 이름의 날짜는 받은 날일 수도 있으므로 soft
  const find = (re, from = text) => from.match(new RegExp(re.replace('DATE', `(${DATE_TEXT})`))), firm = find('(?:기준|잔고|평가)\\s*일?자?\\s*[:：)\\]]?\\s*[[(]?\\s*DATE') || find('DATE\\s*일?\\s*(?:현재|기준|자\\s*잔고)'), one = firm || find('(?:조회|현재)일자?\\s*[:：)\\]]?\\s*DATE') || find('DATE', extra);
  return { from: a && b && a <= b ? a : '', to: a && b && a <= b ? b : '', asof: one ? dayOf(one[1].replace(/\s/g, '')) : '', soft: !firm, broker: /메리츠|meritz/i.test(text) ? '메리츠' : /키움|영웅문|kiwoom/i.test(text) ? '키움' : '' };
}

// ── 3. 날짜 맞추기 ──
const CLS_NAME = { KR: '국내', US: '미국', GOLD: '금현물', SILVER: '은' };
const clsOf = t => ['US', 'GOLD', 'SILVER'].includes(t.market) ? t.market : 'KR';
const addDay = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
const isWeekend = d => [0, 6].includes(new Date(d + 'T00:00:00Z').getUTCDay());
const daysApart = (a, b) => Math.abs(Date.parse(a) - Date.parse(b)) / 864e5;
const isTrade = x => x.kind === 'buy' || x.kind === 'sell';
const isMove = x => ['corp', 'in', 'out', 'offer'].includes(x.kind);   // 사고팔지 않았는데 수량이 바뀐 줄
const total = (list, f) => list.reduce((n, x) => n + f(x), 0);
const groupBy = (list, f) => { const m = new Map(); for (const x of list) { const k = f(x); m.has(k) ? m.get(k).push(x) : m.set(k, [x]); } return m; };

// 장이 열린 날들. 종가가 있는 날이 장이 열린 날이고, 종가를 받지 못한 구간은 평일로 본다
function calendar(hist, us, from, to) {
  const days = new Set();
  for (const k in hist) if (hist[k] && hist[k].closes && k.endsWith(us ? ':US' : ':KR') && !k.includes('=')) for (const d in hist[k].closes) days.add(d);
  const known = [...days].sort(), first = known[0] || '9999', last = known[known.length - 1] || '';
  for (let d = addDay(from, -20); d <= addDay(to, 20); d = addDay(d, 1)) if ((d < first || d > last) && !isWeekend(d)) days.add(d);
  const list = [...days].sort(), at = d => { let a = 0, b = list.length; while (a < b) { const m = a + b >> 1; list[m] <= d ? a = m + 1 : b = m; } return a - 1; };   // d까지의 마지막 장
  const pick = i => list[Math.max(0, Math.min(list.length - 1, i))];
  return { list, back: (d, n) => pick(at(d) - n), before: d => pick(at(addDay(d, -1))), from: (d, n) => pick(at(addDay(d, -1)) + 1 - n) };   // from = d나 그 뒤의 첫 장에서 n번 앞
}
// 파일에 적힌 날짜 → 사고판 장의 날짜. lag = 몇 거래일 앞인지, 'k' = 한국 날짜로 적은 미국 거래 (새벽에 체결되면 전날 밤의 장)
const LAG_NAME = { 0: '사고판 날', k: '사고판 날 (한국 날짜)', 1: '결제일 (1거래일 뒤)', 2: '결제일 (2거래일 뒤)', 3: '결제일 (3거래일 뒤)' };
const tradedOn = (x, lag, cal) => lag === 'k' ? (x.time >= '12' ? cal.back(x.day, 0) : cal.before(x.day)) : cal.back(x.day, +lag);
// 주식 분할·병합·무상증자 (시세 서버의 기록). ratio = 1주가 몇 주가 되었는지.
// 종가는 그 뒤의 분할에 맞추어 고친 값이므로, 그날의 실제 가격은 거기에 그 뒤의 비율을 모두 곱한 것이다
const splitsOf = (hist, x) => Object.entries((hist[x.ticker + ':' + x.market] || {}).splits || {}).filter(s => s[1] > 0).map(([day, ratio]) => ({ day, ratio })).sort((a, b) => a.day < b.day ? -1 : 1);
const sinceSplit = (hist, x, day) => splitsOf(hist, x).reduce((n, s) => s.day > day ? n * s.ratio : n, 1);
const closeAt = (hist, x, day) => { const h = hist[x.ticker + ':' + x.market], v = h && h.closes && h.closes[day]; return v ? v * sinceSplit(hist, x, day) : 0; };
const priceOn = (hist, x, day) => ((closeOn(hist[x.ticker + ':' + x.market] || {}, day) || {}).close || 0) * sinceSplit(hist, x, day);   // 쉬는 날은 그 전 장의 것
const unlOn = (hist, x, day) => { const code = x.market === 'KR' || x.market === 'MANUAL' ? unlistedOf(x) : ''; return (code && (closeOn(hist[code + ':UN'] || {}, day) || {}).close) || 0; };   // 비상장 주식의 그날(까지의) 기준가
// 주식 수도 바뀌는 비율인지. 미국 회사가 나뉠 때나 국내의 증자에서 가격만 고친 것은 1.281이나 1.042978처럼 우수리가 붙는다. 국내에서 1보다 작은 것은 병합·감자이거나 회사가 나뉜 것이라 모두 주식 수가 준다
const isInt = v => v > 0.5 && Math.abs(v - Math.round(v)) < 0.002, evenRatio = r => [1, 2, 3, 4, 5].some(n => isInt(r * n));
const countsQty = (r, market) => market === 'US' ? (r >= 1.2 ? evenRatio(r) : r < 1 && evenRatio(1 / r)) : r < 1 || evenRatio(r) || isInt(r * 100);
// 국내의 무상증자·주식배당은 새 주식이 몇 주 뒤에 들어온다 (12월 말 것은 이듬해 4월)
const notYet = (s, market, today) => market === 'KR' && s.ratio > 1 && !isInt(s.ratio) && (today < addDay(s.day, 35) || (s.day.slice(5) >= '12-20' && today <= `${+s.day.slice(0, 4) + 1}-04-30`));
// 분할로 늘어나는(줄어드는) 수량. 소수점으로 가진 것이 아니면 1주가 안 되는 우수리는 돈으로 받는다
const isWhole = q => Math.abs(q - Math.round(q)) < 1e-6, growBy = (q, r) => !(q > QTY_EPS) ? 0 : cleanQty((isWhole(q) ? Math.floor(q * r + 1e-6) : q * r) - q);
function beforeSplit(q, r) {   // 분할한 뒤 q주이면 그 전에는 몇 주였는지
  if (!(q > QTY_EPS)) return 0;
  if (!isWhole(q)) return cleanQty(q / r);
  const n = Math.round(q / r);
  return [n, n + 1, n - 1].find(b => b > 0 && Math.abs(b + growBy(b, r) - q) < QTY_EPS) || n;
}
// 분할 앞의 거래들(deals)의 단가가 이미 분할 뒤의 값으로 고쳐 적혀 있는지
const restated = (hist, x, s, deals) => {
  const list = Math.abs(Math.log(s.ratio)) > 0.25 ? deals.map(t => t.price / priceOn(hist, x, t.day)).filter(v => v > 0 && v < Infinity) : [];
  return list.length > 0 && list.filter(v => Math.abs(Math.log(v * s.ratio)) < Math.abs(Math.log(v))).length * 2 > list.length;
};
// 파일에 그 분할이 적혀 있는지: 그 무렵의 분할 줄이나 입고·출고(moves)가 늘어날 수량과 비슷하다. have = 분할 전날의 수량
function inFile(moves, s, have, market) {
  const near = moves.filter(x => x.day >= addDay(s.day, -10) && x.day <= addDay(s.day, market === 'KR' && s.ratio > 1 ? 150 : 60)), sum = l => total(l, x => x.by);
  if (!near.length) return false;
  const by = growBy(cleanQty(have - sum(near.filter(x => x.day < s.day))), s.ratio), corp = sum(near.filter(x => x.corp));
  return (corp * by > 0 && corp / by > 0.5 && corp / by < 2) || Math.abs(sum(near) - by) <= Math.max(1, Math.abs(by) * 0.03);
}
const ratioText = r => r >= 1 ? `1주 → ${fmtNum(+r.toFixed(3))}주` : isInt(1 / r) ? `${Math.round(1 / r)}주 → 1주` : `1주 → ${fmtNum(+r.toFixed(3))}주`;
const splitName = (r, market) => r < 1 ? (evenRatio(1 / r) ? '주식 병합' : '회사 분할') : market === 'US' || isInt(r) ? '주식 분할' : '무상증자';
// 파일에 없는 분할을 파일의 분할 줄처럼 만든다 (auto = 비율)
const splitEvent = (k, s, by) => ({ kind: 'corp', dir: Math.sign(by), qty: Math.abs(by), price: 0, amt: 0, fee: 0, tax: 0, day: s.day, time: '', word: `${splitName(s.ratio, k.market)} ${ratioText(s.ratio)}`, auto: s.ratio, ticker: k.ticker, market: k.market, name: k.name, left: null, i: 0 });
const splitPart = (acct, cls, events) => ({ t: { leftOk: 0, timed: 0 }, acct: acct || BARE, cls, no: '', events, range: null, auto: true });
// 날짜 칸이 체결일인지 결제일인지는 증권사마다 다르다 → 그날 종가와 가장 가깝고 앱 기록의 날짜와 가장 많이 맞는 쪽으로 정한다
function pickLag(p, hist, cal, known) {
  const us = p.cls === 'US', trades = p.recs.filter(x => isTrade(x) && x.by === p.basis && x.ticker), both = trades.filter(x => x.settle);
  let list = us ? (p.basis === 'sday' ? [2, 'k', 3, 0] : p.basis === 'date' ? [0, 'k', 2, 3] : [0, 'k']) : p.basis === 'sday' ? [2, 1, 3] : p.basis === 'date' ? (p.ledger ? [2, 0, 1, 3] : [0, 2, 1, 3]) : [0];
  if (both.length && !us) list = both.every(x => x.settle === x.day) ? [2, 1, 3] : [0];
  if (list.length < 2) return { lag: list[0], list, sure: true };
  const app = new Map();
  for (const e of journalLog) for (const t of (e.trades || [])) if (t.ticker && t.type !== 'adjust' && clsOf(t) === p.cls) {
    const k = canonTicker(t.ticker, t.market) + '|' + t.type + '|' + cleanQty(t.qty);
    app.has(k) ? app.get(k).push([sessionDay(e, t), t.price]) : app.set(k, [[sessionDay(e, t), t.price]]);
  }
  const rate = lag => {
    const gaps = [];
    let score = 0;
    for (const x of trades) {
      const day = tradedOn(x, lag, cal), close = closeAt(hist, p.cls === 'GOLD' ? { ticker: '411060', market: 'KR' } : x, day);
      if (close) gaps.push(Math.log(x.price / close));
      if ((app.get(x.ticker + '|' + x.kind + '|' + cleanQty(x.qty)) || []).some(([d, price]) => d === day && samePrice(price, x.price, x.market))) score += 3;
    }
    const mid = p.cls === 'GOLD' ? [...gaps].sort((a, b) => a - b)[gaps.length >> 1] || 0 : 0;   // 금은 1g 값을 받을 수 없어, 금 ETF와 같이 움직이는지로 본다
    return score - total(gaps, g => Math.min(Math.abs(g - mid), 0.1) * 100);
  };
  const rated = list.map((lag, i) => ({ lag, raw: rate(lag), prior: i * 1.5 })).map(r => ({ ...r, score: r.raw - r.prior + (r.lag === known ? 8 : 0) })).sort((a, b) => b.score - a.score);
  return { lag: rated[0].lag, list, sure: rated[0].score - rated[1].score > 4, rated };
}
// 같은 양식이면 날짜 칸의 뜻도 같다. 석 달씩 나누어 받은 파일은 거래가 몇 건뿐이라 따로 정하면 하루씩 어긋날 수 있다 (겹친 기간의 같은 거래를 두 번 세게 된다)
// → 한 계좌에 넣은 같은 양식의 파일은 한데 모아 보고 정한다. 그래도 분명하지 않은 파일은, 전에 확인해 둔 것(known)이나 함께 올린 같은 양식의 파일을 따른다
const lagKey = p => signature(p.t.lay.names) + '|' + p.cls;
function pickLags(parts, hist, cal, known = {}, mine = () => undefined) {
  const told = new Map(Object.entries(known)), one = p => pickLag(p, hist, cal[p.cls === 'US' ? 'US' : 'KR'], told.get(lagKey(p))), first = parts.map(p => ({ p, got: one(p), my: mine(p) })), pool = new Map();
  for (const l of groupBy(first.filter(x => x.got.rated), x => lagKey(x.p) + '|' + homeOf(x.p)).values()) {
    const rows = lag => l.map(x => x.got.rated.find(r => r.lag === lag)), lags = l[0].got.list.filter(lag => rows(lag).every(Boolean));
    if (l.length < 2 || lags.length < 2) continue;
    const sum = lags.map(lag => ({ lag, score: total(rows(lag), r => r.raw) - rows(lag)[0].prior + (told.get(lagKey(l[0].p)) === lag ? 8 : 0) })).sort((a, b) => b.score - a.score), sure = sum[0].score - sum[1].score > 4;
    for (const x of l) if (sure) x.got = { ...x.got, lag: sum[0].lag, sure }; else pool.set(x.p, sum[0].lag);
  }
  for (const { p, got, my } of first) if (my !== undefined || got.sure) told.set(lagKey(p), my !== undefined ? my : got.lag);
  for (const { p, got, my } of first) { const g = got.sure ? got : one(p); Object.assign(p, { lag: my !== undefined ? my : !g.sure && pool.has(p) ? pool.get(p) : g.lag, lags: g.list, sure: g.sure || my !== undefined }); }
}
// 파일의 줄마다 사고판 날을 정한다. 입고·분할 같은 줄은 처리한 날이 곧 그날이다
function dateEvents(p, cal, today) {
  p.events = p.recs.filter(x => x.ticker && x.qty > 0 && (isTrade(x) || isMove(x))).map(x => ({ ...x, day: isTrade(x) && x.by === p.basis ? tradedOn(x, p.lag, cal) : cal.back(x.day, 0) }));
  // 담은 기간: 조회기간이 적혀 있으면 그것으로, 없으면 첫 거래부터 마지막 거래까지
  const days = p.events.map(x => x.day).sort();
  let from = days[0] || '', to = days[days.length - 1] || '';
  if (p.from) { const d = p.lag === 'k' ? cal.before(p.from) : cal.from(p.from, +p.lag); if (!from || d < from) from = d; }
  // 파일을 받은 날의 거래는 다 들어 있지 않을 수 있으므로 그 전날까지만 (받은 날을 모르면 오늘 받은 것으로 본다)
  const got = p.saved && p.saved < today ? p.saved : today, end = p.to && p.to < got ? p.to : p.to && addDay(got, -1);
  if (end) { const d = p.lag === 'k' ? cal.before(end) : cal.back(end, +p.lag); if (d > to) to = d; }
  p.range = from && to >= from ? [from, to] : null;
}
// 조회기간은 적혀 있는데 그 앞쪽이나 끝쪽이 통째로 빈 파일 → p.cut에 [부터, 까지]를 적고 그쪽의 조회기간은 믿지 않는다 (적혀 있지 않은 파일처럼 다룬다).
// HTS의 긴 표는 아래로 내려야 나머지를 불러오므로, 그 전에 저장하면 먼저 불러온 줄만 담긴다.
// app = 앱에 적힌 그 계좌의 거래 날짜들: 그사이에 거래한 날이 사흘 넘게 적혀 있을 때만 그렇게 본다.
// 그때 앱을 쓰지 않아 앱으로는 알 수 없으면(dense), 평소처럼 사고팔았을 때 거래가 여러 번 있었을 만큼 길 때도 그렇게 본다
function cutShort(p, cal, today, app, dense) {
  p.cut = [];
  if (!p.from || !p.to || !p.range || !p.events.length) return;
  const days = [...new Set(p.events.map(x => x.day))].sort(), all = [...days, ...p.recs.map(x => x.day).filter(Boolean)].sort(), first = all[0], last = all[all.length - 1], [from, to] = p.range;
  const gaps = days.slice(1).map((d, i) => daysApart(d, days[i])), most = Math.max(0, ...gaps), sum = total(gaps, x => x);
  const bare = (a, b, d, knows) => { const len = a < b ? daysApart(a, b) : 0; return len >= 20 && (new Set(app.filter(d)).size >= 3 || (dense && !knows && gaps.length >= 8 && len >= 25 && len >= most * 2 && len * gaps.length / sum >= 5)); };
  const head = bare(from, first, d => d >= from && d < first, app.some(d => daysApart(d, first) > daysApart(from, first) / 2 && d < first)), tail = bare(last, to, d => d > last && d <= to, app.length > 0);
  if (head) p.cut.push([p.from > from ? p.from : from, addDay(first, -1)]);
  if (tail) p.cut.push([addDay(last, 1), to]);
  if (head) p.from = '';
  if (tail) p.to = '';
  if (head || tail) dateEvents(p, cal, today);
}
// 파일이 어느 장까지 담았는지. 조회기간이 적혀 있지 않으면 파일을 받은 날의 전날까지로 본다 (결제일로 적힌 파일은 그보다 이틀쯤 앞의 장까지다)
const backOf = (p, cal, d) => p.lag === 'k' ? cal.before(d) : cal.back(d, +p.lag || 0);
function reachOf(p, cal, today) {
  const got = p.saved && p.saved < today ? p.saved : today;
  return p.to && p.range ? p.range[1] : [p.range ? p.range[1] : '', backOf(p, cal, p.to && p.to < got ? p.to : addDay(got, -1))].sort().pop();
}
// end 뒤로 지금까지 열린 장들. 그날 사고판 것은 파일에 없다 (국내는 아침 8시, 미국은 현지 새벽 4시부터 그날의 장으로 본다)
function tailOf(end, cal, us, today) {
  const zone = us ? 'America/New_York' : 'Asia/Seoul', now = new Date(), day = now.toLocaleDateString('en-CA', { timeZone: zone }), hour = +now.toLocaleTimeString('en-GB', { timeZone: zone, hour: '2-digit', minute: '2-digit' }).slice(0, 2);
  const last = [hour % 24 < (us ? 4 : 8) ? addDay(day, -1) : day, today].sort()[0];
  return cal.list.filter(d => d > end && d <= last);
}
// 조회기간이 적혀 있지 않은 파일들에서 파일 하나가 빠진 것 같은 기간들 → [{ from, to, n }] (n = 앱에는 적혀 있는 그 기간의 거래 수).
// 파일 하나는 한 번에 조회한 것이므로 빈 기간은 파일과 파일 사이(mid), 시작 잔고와 첫 거래 사이(head), 마지막 거래 뒤(tail)에만 있을 수 있다.
// 평소처럼 사고팔았으면 거래가 몇 번은 있었을 만큼 길거나, 나눠 받은 파일들인데 한 분기에 거래가 하나도 없거나, 앱에 그사이의 거래가 적혀 있으면 빠진 것으로 본다
function blanksOf(files, cal, { y0, end, app = [] }) {
  const parts = files.filter(p => p.range && p.events.length), out = [], spans = [];
  if (!parts.length || files.every(p => p.from && p.to)) return out;
  let n = 0, sum = 0, most = 0;
  for (const p of parts) {
    const days = [...new Set(p.events.map(x => x.day))].sort();
    days.forEach((d, i) => { if (i) { const gap = daysApart(d, days[i - 1]); n++; sum += gap; most = Math.max(most, gap); } });
    spans.push([p.from ? p.range[0] : days[0], p.to ? p.range[1] : days[days.length - 1]]);
  }
  // a 뒤, b 앞에 통째로 든 분기가 있는지 (마지막 분기는 두 달이 지났으면)
  const quarter = (a, b, open) => ['01', '04', '07', '10'].some(m => [a, b].some(d => { const q = `${d.slice(0, 4)}-${m}-01`, next = addDay(q, 95).slice(0, 8) + '01'; return q > a && (next <= b || (open && b > q && daysApart(q, b) >= 60)); }));
  const look = (a, b, [least, wide, often], open) => {
    const from = cal.from(addDay(a, 1), 0), to = cal.before(b), days = daysApart(a, b), mine = app.filter(d => d > a && d < b).length;
    if (from > to || days < 20) return;
    if (mine || (parts.length > 1 && quarter(a, b, open)) || (days >= least && n >= 8 && days >= most * wide && days * n / sum >= often)) out.push({ from: addDay(a, 1), to, n: mine });
  }, mid = [20, 1.5, 3], edge = [25, 2, 5];   // 며칠 넘게, 평소에 가장 길게 쉰 것의 몇 배, 평소대로면 몇 번 거래했을 만큼
  spans.sort((a, b) => a[0] < b[0] ? -1 : 1);
  if (y0) look(y0, spans[0][0], edge);
  const last = spans.reduce((end, r) => { if (end && r[0] > end) look(end, r[0], mid); return end > r[1] ? end : r[1]; }, '');
  if (end) look(last, addDay(end, 1), edge, true);
  return out;
}

// ── 4. 앱 기록과 맞추기 ──
// 파일이 담은 기간의 앱 기록은 파일의 거래로 바꾸고, 그 앞뒤의 기록과 이어 처음부터 다시 계산한다.
// 수량이 맞으려면 '파일의 첫 거래 직전에 몇 주 있었는지'(시작 수량)만 정하면 된다 → 여러 근거로 정하고, 서로 다르면 묻는다
const samePrice = (a, b, m) => Math.abs(a - b) <= Math.max(m === 'US' ? 0.0051 : 0.51, Math.abs(b) * 0.0005);
// 거래를 계산에 넣는 자리(기록 id와 같은 단위). 국내는 장 마감, 미국은 현지 오후 = 다음 날 새벽 5시(한국)
const PLACE = { KR: { start: 'T08:00:00+09:00', trade: 'T15:30:00+09:00', end: 'T20:00:00+09:00' }, US: { start: 'T00:30:00Z', trade: 'T20:00:00Z', end: 'T23:30:00Z' } };
const placeOf = (day, cls, when = 'trade') => Date.parse(day + PLACE[cls === 'US' ? 'US' : 'KR'][when]);
const BARE = '(미지정)', homeOf = p => p.acct === BARE ? '' : p.acct;   // 계좌 이름 없이 넣어 둔 종목들
const LEFT_OUT = '-', NEAR_DAYS = 5, AVG_GAP = 0.004;   // 이 파일은 넣지 않음 / 날짜를 잘못 적은 기록을 찾을 때 며칠까지 볼지 / 평단이 이만큼 다르면 다른 것으로 본다 (수수료를 넣은 평단은 같은 것으로)
const naturalAt = x => Number(x.t.seq || x.e.id) || 0;
const flowOf = x => signOf(x) * x.qty;

// 파일에 적힌 계좌번호 둘이 서로 다른 계좌인지 (모르거나 가려져 있으면 같은 것으로 본다)
const acctKey = no => String(no || '').replace(/[^\dxX*]/g, '').replace(/x/gi, '*') || flat(no);
function otherAcct(a, b) {
  const [x, y] = [acctKey(a), acctKey(b)].sort((p, q) => p.length - q.length), digits = v => /\d/.test(v);
  if (!x || !y || x === y || digits(x) !== digits(y)) return false;
  return x.length === y.length ? [...x].some((c, i) => c !== y[i] && c !== '*' && y[i] !== '*') : !(y.startsWith(x) || y.endsWith(x.slice(-3)));
}
// 여러 파일에 겹쳐 든 거래는 한 번만 센다. 같은 날·같은 종목의 합계가 같으면 같은 거래이고, 다르면 없는 줄만 더한다 (계좌번호가 다르면 다른 거래다)
function mergeEvents(parts) {
  const out = [], taken = new Map(), slot = x => [x.day, x.ticker, x.kind].join('|'), sig = x => cleanQty(x.qty) + '|' + Math.round(x.price * 100);
  [...parts].sort((a, b) => (b.t.leftOk > 0) - (a.t.leftOk > 0) || b.t.timed - a.t.timed || b.events.length - a.events.length).forEach((p, n) => {
    for (const [k, list] of groupBy(p.events, slot)) {
      const all = taken.get(k) || [], had = all.filter(h => !otherAcct(h.no, noOf(p))), qty = total(list, x => x.qty), left = new Map(), add = [];
      for (const h of had) for (const [s, c] of h.sigs) left.set(s, (left.get(s) || 0) + c);
      if (had.length && Math.abs(total(had, h => h.qty) - qty) < QTY_EPS) continue;
      for (const x of list) { const s = sig(x), c = left.get(s) || 0; if (c) left.set(s, c - 1); else add.push(x); }
      const next = { no: noOf(p), qty: 0, sigs: new Map() };
      for (const x of add) { next.qty += x.qty; next.sigs.set(sig(x), (next.sigs.get(sig(x)) || 0) + 1); x.n = n; delete x.appFx; out.push(x); }
      taken.set(k, [...all, next]);
    }
  });
  const timed = out.every(x => x.time || !isTrade(x));
  return out.sort((a, b) => a.day < b.day ? -1 : a.day > b.day ? 1 : !!b.auto - !!a.auto || (timed && a.time && b.time && a.time !== b.time ? (a.time < b.time ? -1 : 1) : a.n - b.n || a.i - b.i));   // 분할은 그날의 거래보다 앞이다
}
// '잔고수량' 칸이 있는 파일: 종목마다 첫 줄 직전의 수량(want)을 안다. 중간에 끊긴 곳(빠진 줄)이 있으면 그다음 줄에도 적는다
function markLeft(parts) {
  for (const p of parts) for (const rows of groupBy(p.events.filter(x => x.left !== null && x.left !== undefined && signOf(x)), x => x.ticker).values()) {
    const runs = [];
    for (const x of [...rows].sort((a, b) => a.i - b.i)) {
      const last = runs[runs.length - 1], prev = last && last[last.length - 1];
      if (prev && Math.abs(prev.left + flowOf(x) - x.left) < QTY_EPS) last.push(x); else runs.push([x]);
    }
    for (const r of runs) [...r].sort((a, b) => a.day < b.day ? -1 : a.day > b.day ? 1 : a.i - b.i)[0].want = cleanQty(r[0].left - flowOf(r[0]));
  }
}
// 파일의 종목이 앱에서 어느 종목인지. 코드 없이 이름으로 넣어 둔 종목도 같은 종목으로 본다
function appStock(acct, x, known) {
  const me = { acct, ticker: canonTicker(x.ticker, x.market), market: x.market, name: x.name || x.ticker }, key = tradeKey(me), mine = known.get(acct) || [];
  const un = me.market === 'KR' && unlistedOf(me), same = mine.find(s => s.key === key) || mine.find(s => nameOnly(s.s) && sameMoney(s.s, me) && sameName(s.s, me)) || (un && mine.find(s => unlistedOf(s.s) === un));   // '비상장 (두나무)'처럼 적어 둔 것도 파일의 두나무다
  return same ? { acct, ticker: canonTicker(same.s.ticker, same.s.market), market: same.s.market, name: same.s.name || me.name, key: same.key } : { ...me, key };
}
const chainsOf = log => { const m = groupBy(bySaveOrder(log).flatMap(e => (e.trades || []).filter(t => t.ticker).map(t => ({ e, t }))), x => tradeKey(x.t)); for (const c of m.values()) inOrder(c); return m; };

// 파일과 앱 기록을 견주어, 넣었을 때 어떻게 되는지 계산만 한다 (아무것도 저장하지 않음).
// job = { parts: 거래 파일들, balances: 잔고 파일들 { acct, cls, asof, rows }, hist: 종가, cal: { KR, US }, today, answers }
//   away(계좌, 종목) = 다른 계좌에 이미 적혀 있어 파일의 줄을 쓰지 않는 비상장 주식인지. 이 계좌에 남아 있는 그 종목의 기록은 건드리지 않는다
//   answers = { now: 종목 → 직접 확인한 지금 { qty, avg }, avg: 종목 → 시작 평단 { avg, fx }, keep: 지우지 않을 앱 기록들('-…'는 지울 것), move: 다른 계좌에서 지울 기록들, real: 계좌|해 → 'file' | 'diff' | 'keep' }
function planFiles(job) {
  const base = journalBaseline;
  try {
    let freed = null;
    if (base) {
      // 기준점으로 잠근 기록도 다시 계산해야 한다. 풀면 수량이 달라지는 종목에는 지금 수량을 남긴다 (clearJournalBaseline과 같은 방법)
      const had = new Set(runCheck().diff.map(it => it.key));
      journalBaseline = null; checkCache = null;
      const now = runCheck(), kept = new Set(Object.keys(base.holdings || {}).map(k => k.slice(0, k.lastIndexOf('|'))));
      freed = { had, list: [...now.diff.filter(it => !had.has(it.key)), ...now.lost.filter(l => kept.has(l[0])).flatMap(l => l[1])] };
    }
    return { ...planOpen(job, freed), freed: !!base };
  } finally { journalBaseline = base; checkCache = null; }
}
// 지금 기록에 더할 때: 파일이 담은 기간에 주식이 분할되었는데 파일에도 앱에도 그 줄이 없으면, 그날 가지고 있던 수량에 맞춰 넣고 다시 맞춰 본다.
// renew = 파일의 거래를 처음 모습으로 되돌린다 (한 번 맞춰 볼 때마다 거래에 표시를 해 두므로)
function planSplits(job, renew) {
  const { hist, today, answers } = job, was = chainsOf(journalLog), dayIn = x => x.t.type === 'adjust' ? x.e.date : sessionDay(x.e, x.t), byIn = x => x.t.type === 'buy' ? x.t.qty : -x.t.qty;
  let res = planFiles(job);
  const list = res.groups.filter(g => g.ranges.length).flatMap(g => {
    const mine = new Map([...res.keys.values()].filter(k => k.g === g).map(k => [k.key, k]));
    for (const s of pf) if ((s.acct || '') === g.acct && clsOf(s) === g.cls && !mine.has(tradeKey(s))) mine.set(tradeKey(s), { acct: g.acct, ticker: canonTicker(s.ticker, s.market), market: s.market, name: s.name || s.ticker, key: tradeKey(s) });
    return [...mine.values()].filter(k => ['KR', 'US'].includes(k.market)).flatMap(k => splitsOf(hist, k).filter(s => s.day <= today && g.covers(s.day, k.ticker) && countsQty(s.ratio, k.market) && ((k.all || []).length || unaware(k, s))).map(s => {
      const id = k.key + '|' + s.day, pick = answers.split && answers.split.get(id), deals = (k.all || []).filter(isTrade).filter(x => x.day < s.day);
      // 파일의 거래가 처음부터 분할 뒤의 값으로 적혀 있으면 첫 거래보다 앞에 넣는다
      return { ...s, id, at: s.day, k, g, day: restated(hist, k, s, deals) ? deals.map(x => x.day).sort()[0] : s.day, soon: notYet(s, k.market, today), picked: pick !== undefined, on: pick !== undefined ? pick : !notYet(s, k.market, today), moves: (k.all || []).filter(isMove).map(x => ({ day: x.day, by: flowOf(x), corp: x.kind === 'corp' })) };
    }));
  });
  if (!list.length) return res;
  // 파일에 나오지 않는 종목: 분할 전부터 가지고 있었고, 그 뒤에 수량을 고친 적이 없어야 한다 (고쳤으면 분할까지 담긴 수량이다)
  function unaware(k, s) {
    const chain = was.get(k.key) || [], typed = typedUntil(k.key, chain), old = traceAll(chain, heldState(k.key)), late = chain.filter(x => dayIn(x) >= s.day);
    return !late.some(x => x.t.type === 'adjust' || movedBy(old.gaps.get(x.t))) && !movedBy(old.endGap) && (!typed || (typed.known ? typed.date < s.day : !!chain.length && dayIn(chain[0]) < s.day));
  }
  // 분할하는 날 아침의 수량은 맞춰 본 결과에서 읽는다. 분할을 넣으면 시작 수량이 달라질 수 있어 바뀌지 않을 때까지 되풀이한다
  const run = () => {
    for (let i = 0; i < 5; i++) {
      const now = chainsOf(res.plan.log);
      let same = true;
      for (const c of list) {
        const chain = now.get(c.k.key) || [], at = chain.findIndex(x => dayIn(x) >= c.day), k = res.keys.get(c.k.key), end = (k && k.after ? k.after : heldState(c.k.key)).qty;
        c.was = at < 0 ? end : hasSnap(chain[at].t) ? chain[at].t.prevQty : cleanQty(end - total(chain.slice(at).filter(x => x.t.type !== 'adjust'), byIn));
        c.filed = inFile(c.moves, c, c.was, c.k.market);
        const by = !c.on || c.filed ? 0 : growBy(c.was, c.ratio);
        if (by !== (c.by || 0)) { c.by = by; same = false; }
      }
      if (same) return;
      renew();
      res = planFiles({ ...job, parts: [...job.parts, ...[...groupBy(list.filter(c => c.by), c => c.g.id).values()].map(l => splitPart(l[0].g.acct, l[0].g.cls, l.map(c => splitEvent(c.k, c, c.by))))] });
    }
  };
  run();
  // 지금 잔고도 넣었으면, 넣을 때와 뺄 때 가운데 앱의 처음 수량에서 잔고까지 더 잘 이어지는 쪽으로
  const free = list.filter(c => !c.picked && !c.filed && job.balances.some(b => homeOf(b) === c.g.acct && b.cls === c.g.cls && b.asof >= c.at));
  const miss = c => { const k = res.keys.get(c.k.key) || {}, told = (k.says || []).filter(s => s.w === 1 && ['typed', 'app', 'firm'].includes(s.how)); return (res.checks.some(x => x.k === k && x.how === 'balance' && !x.typed) ? 2 : 0) + (told.length && !told.some(s => s.starts.includes(k.open.qty)) ? 1 : 0); };
  const flip = free.map(c => ({ c, was: miss(c) })).filter(x => x.was);
  if (flip.length) {
    for (const { c } of flip) c.on = !c.on;
    run();
    const back = flip.filter(x => miss(x.c) >= x.was);
    for (const { c } of back) c.on = !c.on;
    if (back.length) run();
  }
  res.splits = list.filter(c => !c.filed && c.was > QTY_EPS && growBy(c.was, c.ratio) && !(res.keys.get(c.k.key) || {}).still).map(c => ({ ...c, now: cleanQty(c.was + growBy(c.was, c.ratio)) }));
  return res;
}
function planOpen(job, freed) {   // freed = 기준점을 풀면서 계산하는 것이면 { had: 그 전부터 어긋나 있던 종목들, list: 풀면 어긋나는 종목들 }
  const { answers } = job, res = { same: 0, changes: [], gone: [], strays: [], asks: [], noAvg: [], checks: [], warns: [], real: [], odd: [], idle: [], hand: [], again: [], memos: new Set() };   // again = 전에 맞춰 둔 기록 가운데 다시 이어 붙인 것, memos = 옮길 곳이 없어 함께 지워지는 메모가 있는 기록
  const known = groupBy([...pf, ...journalLog.flatMap(e => e.trades || [])].filter(s => s.ticker).map(s => ({ s, key: tradeKey(s) })), x => x.s.acct || '');
  const was = chainsOf(journalLog), isAway = (acct, ticker) => !!job.away && job.away(acct, ticker);

  // ① 계좌·시장별로 모은다
  const balances = job.balances.filter(b => b.acct && b.acct !== LEFT_OUT).map(b => ({ ...b, acct: homeOf(b) }));
  const groups = [...groupBy(job.parts.filter(p => p.acct && p.acct !== LEFT_OUT && p.events.length), p => homeOf(p) + '|' + p.cls)].map(([id, parts]) => {
    // 증권사 계좌 둘을 앱의 한 계좌로 모으면, 한쪽 파일의 잔고수량은 앱의 수량이 아니다
    if (!oneBook(parts)) for (const p of parts) for (const x of p.events) { x.left = null; delete x.hint; }
    markLeft(parts);
    const g = { id, acct: homeOf(parts[0]), cls: parts[0].cls, parts: parts.filter(p => !p.auto), events: mergeEvents(parts), ranges: parts.map(p => p.range).filter(Boolean).sort((a, b) => a[0] < b[0] ? -1 : 1) };
    g.events.forEach((x, i) => { x.rank = i; });
    g.sides = new Set(g.events.filter(isTrade).map(x => x.kind));
    const seen = new Set(g.events.filter(x => !x.auto).map(x => x.ticker)), mine = new Set(), inside = day => g.ranges.some(([a, b]) => day >= a && day <= b);
    for (const [key, chain] of was) if (chain.some(({ e, t }) => (t.acct || '') === g.acct && clsOf(t) === g.cls && t.type !== 'adjust' && inside(sessionDay(e, t)))) mine.add(key);
    g.only = seen.size === 1 && mine.size > 2 ? [...seen][0] : '';   // 한 종목만 조회해서 받은 파일이면 그 종목만 맞춘다
    const loose = parts.some(p => p.loose);   // 어느 종목인지 모르는 이름이 섞여 있으면, 파일에 나오지 않은 앱 종목이 바로 그것일 수 있으므로 그대로 둔다
    g.covers = (day, ticker) => inside(day) && (!g.only || g.only === ticker) && (!loose || seen.has(ticker)) && !isAway(g.acct, ticker);
    return g;
  });
  for (const b of balances) if (!groups.some(g => g.acct === b.acct && g.cls === b.cls)) groups.push({ id: b.acct + '|' + b.cls, acct: b.acct, cls: b.cls, parts: [], events: [], ranges: [], covers: () => false, sides: new Set() });
  res.groups = groups;

  // ② 종목마다 파일의 거래와 앱 기록의 짝을 짓는다
  const keys = new Map(), keyOf = (id, g) => {
    if (!keys.has(id.key)) keys.set(id.key, { ...id, g, cls: clsOf(id), file: [], drop: new Set(), fixed: new Set(), lost: new Set(), pairs: new Map(), gone: 0, checks: [], hand: [], app: (was.get(id.key) || []).map(({ e, t }) => ({ e, t, day: t.type === 'adjust' ? e.date : sessionDay(e, t), id: tidOf(e, t) })) });
    return keys.get(id.key);
  };
  const idOf = s => ({ acct: s.acct || '', ticker: canonTicker(s.ticker, s.market), market: s.market, name: s.name || s.ticker, key: tradeKey(s) });
  for (const g of groups) {
    const ids = new Map(), stock = x => { if (!ids.has(x.ticker)) ids.set(x.ticker, appStock(g.acct, x, known)); return ids.get(x.ticker); };
    for (const x of g.events) keyOf(stock(x), g).file.push(x);
    for (const k of keys.values()) if (k.g === g) k.all = k.file;
    for (const chain of was.values()) {
      const s = chain[0].t;
      if ((s.acct || '') === g.acct && clsOf(s) === g.cls && (job.anew || chain.some(({ e, t }) => g.covers(t.type === 'adjust' ? e.date : sessionDay(e, t), canonTicker(t.ticker, t.market))))) keyOf(idOf(s), g);
    }
    for (const b of balances.filter(b => b.acct === g.acct && b.cls === g.cls)) {
      // 지난 날의 잔고는 그 뒤의 거래내역이 함께 있어야 쓸 수 있다
      const since = g.parts.map(p => p.from || (p.range && addDay(p.range[0], -31)) || '9999').sort()[0] || '9999';
      if (b.asof < addDay(job.today, -7) && since > addDay(b.asof, 5)) { res.idle.push(b); continue; }
      const seen = new Set();
      for (const r of b.rows) { const k = keyOf(stock(r), g); seen.add(k); if (!r.unsure) k.checks.push({ bal: b, asof: b.asof, qty: r.qty, avg: r.avg, fx: r.fx || 0, now: r.now || 0 }); }
      if (b.loose) continue;
      // 잔고 파일에 없는 종목은 0주다 (이름으로만 넣어 둔 비상장 종목 등은 그대로 둔다)
      for (const s of pf) if ((s.acct || '') === g.acct && clsOf(s) === g.cls && s.market !== 'MANUAL' && !isAway(g.acct, canonTicker(s.ticker, s.market))) keyOf(idOf(s), g);
      for (const k of keys.values()) if (k.g === g && !seen.has(k) && k.market !== 'MANUAL' && !isAway(g.acct, k.ticker)) k.checks.push({ bal: b, asof: b.asof, qty: 0, avg: 0, fx: 0 });
    }
    const mine = [...keys.values()].filter(k => k.g === g);
    for (const k of mine) pairUp(k, g, res, answers);
    const lost = total(res.gone.filter(x => x.k.g === g && !x.lone && !x.manual), x => x.rows), all = total(mine, k => k.app.filter(a => a.t.type !== 'adjust' && g.covers(a.day, k.ticker)).length);
    if (lost > 3 && lost > all * 0.4) res.odd.push({ g, lost, all });
  }
  for (const [key, now] of answers.now) if (keys.has(key)) keys.get(key).checks.push({ asof: '9999-12-31', qty: now.qty, avg: now.avg || 0, fx: 0, typed: true });
  findStrays(keys, keyOf, idOf, groups, was, res, answers);
  // 지난번에 넣은 그대로인 종목은 손대지 않는다 (같은 파일을 몇 번 넣어도 그대로이도록)
  // (평단을 몰라 시세로 넣어 두었던 종목은 다시 묻는다)
  for (const k of keys.values()) if (k.still === k.drop.size && k.file.length && !k.checks.length && !answers.avg.has(k.key)) {
    const ref = blindStart(k, job);
    if (ref) res.noAvg.push({ k, qty: k.app[0].t.prevQty, day: k.app[0].day, value: ref, ref, answer: false });
    k.file = [];
    k.drop.clear();
  }

  // ③ 새 기록 목록: 바뀔 거래를 뺀 나머지. 파일의 거래와 '수량 맞춤'은 종목마다 계산하면서 더한다
  const drop = new Set([...keys.values()].flatMap(k => [...k.drop])), from = new Map(), auto = new Set(), empty = [], log = [];
  for (const e of journalLog) {
    const trades = e.trades || [];
    if (!trades.some(t => t.ticker && keys.has(tradeKey(t)))) { log.push(e); continue; }
    const left = trades.filter(t => !drop.has(t));
    if (!left.length) { empty.push(e); continue; }
    // 줄이 빠져 순서가 바뀌어도 다른 기록이 가리키는 이름(tidOf)이 그대로이도록 이름을 적어 둔다
    const copy = { ...e, trades: left.map(t => { const c = { ...t, ...(left.length < trades.length && !t.tid && { tid: tidOf(e, t) }) }; from.set(c, t); return c; }) };
    if (e.title === generateJournalTitle(trades)) auto.add(copy);
    log.push(copy);
  }
  const used = new Set(log.flatMap(e => [String(e.id), ...(e.trades || []).map(t => String(t.seq || ''))])), now = Date.now();
  const newId = (day, cls, when) => { let n = Math.min(placeOf(day, cls, when), now); while (used.has(String(n))) n++; used.add(String(n)); return String(n); };
  const made = new Map(), make = (id, day, cls, when, title) => {
    if (!made.has(id)) made.set(id, { id: newId(day, cls, when), date: day > job.today ? job.today : day, time: '', title, desc: '', trades: [] });
    return made.get(id);
  };
  const plan = { log: null, positions: [], realized: {}, closed: {}, oversold: [], filled: [], laterShort: [], short: new Set(), later: { count: 0, before: 0, after: 0 }, past: [], entry: null }, rank = new Map();
  const ctx = {
    job, res, plan, was, now: chainsOf(log), from, rank, freed, fxOn: day => rateOn(job, day),
    fileEntry: (g, day) => { const e = make(g.id + '|' + day, day, g.cls, 'trade', ''); e.file = [g.ranges[0][0], g.ranges[g.ranges.length - 1][1]]; return e; },
    fixEntry: (k, day, when, why) => make([k.cls, day, when, why].join('|'), day, k.cls, when, '수량 맞춤: ' + why),
    handEntry: (k, e, day, when) => { const n = make([e.id, k.cls, day, when].join('|'), day, k.cls, when, e.title || '수량 맞춤'); if (!n.desc) Object.assign(n, { desc: e.desc || '', time: e.time || '' }); return n; },
  };
  const live = [...keys.values()].filter(k => k.file.length || k.drop.size || k.checks.length), pre = new Map(live.map(k => [k, prepare(k, ctx)]));
  // 잔고 파일이 며칠 앞까지의 거래를 담았는지: 결제된 것만 센 잔고이거나 한국 날짜로 적은 미국 잔고이면 기준일보다 앞이다. 한 파일의 종목들이 가장 많이 맞는 쪽으로 정한다
  for (const bal of balances) {
    const fit = live.map(k => [pre.get(k), k.checks.find(c => c.bal === bal)]).filter(([, c]) => c).map(([x, c]) => [0, 1, 2, 3].map(n => x.fits(c, n)));
    const more = n => total(fit, f => f[n] && !f[0] ? 1 : 0), less = n => total(fit, f => f[0] && !f[n] ? 1 : 0);
    bal.back = bal.lagged !== undefined ? bal.lagged : [1, 2, 3].filter(n => more(n) >= 2 && more(n) >= 4 * less(n)).sort((x, y) => more(y) - less(y) - more(x) + less(x) || x - y)[0] || 0;   // 한 종목만 다르면 그 종목의 기록이 틀린 것일 수 있다. 기준일까지 세어야 맞는 종목이 있으면 그쪽이 맞다
  }
  // 더 나중의 잔고가 따로 있으면 앞선 잔고는 참고만 한다: 며칠 앞까지의 거래만 담은 것으로 보아 맞는 종목은 그 잔고에 맞춰 고치지 않는다
  const redo = new Set(live.filter(k => k.checks.some(c => c.bal && c.bal.back)));
  for (const bal of balances) if (balances.some(b => b.acct === bal.acct && b.cls === bal.cls && b.asof > bal.asof)) for (const k of live) {
    const c = k.checks.find(c => c.bal === bal), x = pre.get(k);
    if (c && !x.fits(c, bal.back) && [0, 1, 2, 3].some(n => x.fits(c, n))) { k.checks = k.checks.filter(o => o !== c); redo.add(k); }
  }
  for (const k of live) rebuild(k, ctx, redo.has(k) ? prepare(k, ctx) : pre.get(k));

  // ④ 새 기록을 더하고 제목을 붙인다. 지운 기록에 적어 둔 메모와 제목은 같은 종목이 든 가까운 날의 새 기록으로 옮긴다
  const news = [...made.values()];
  for (const e of news) e.trades.sort((a, b) => (rank.get(a) || 0) - (rank.get(b) || 0));
  plan.links = new Map();
  const mate = e => { for (const t of e.trades) { const k = keys.get(tradeKey(t)), f = k && k.pairs.get(t), n = f && made.get(k.g.id + '|' + f.day); if (n) return n; } return made.get([...made.keys()].find(id => id.startsWith(e.id + '|'))); };
  for (const e of empty) {
    const mine = new Set(e.trades.map(tradeKey)), near = mate(e) || news.filter(n => n.file && daysApart(n.date, e.date) <= NEAR_DAYS && n.trades.some(t => mine.has(tradeKey(t)))).sort((a, b) => daysApart(a.date, e.date) - daysApart(b.date, e.date))[0];
    if (!near) { if (e.desc) res.memos.add(e); continue; }
    plan.links.set(e.id, near.id);
    if (e.desc && !near.desc.includes(e.desc)) near.desc = near.desc ? near.desc + '\n' + e.desc : e.desc;
    if (e.title && !e.file && e.title !== generateJournalTitle(e.trades) && !e.trades.some(t => t.type === 'adjust')) near.title = near.title ? near.title + ' · ' + e.title : e.title;
  }
  for (const e of news) if (!e.title) e.title = e.trades.length > 4 ? '증권사 파일로 넣은 거래' : generateJournalTitle(e.trades);
  for (const e of auto) e.title = generateJournalTitle(e.trades);
  const loose = freed ? freed.list.filter(it => !live.some(k => k.key === it.key)) : [];
  // (지금 수량을 남기는 것이므로 어느 기록보다도 뒤에 온다)
  if (loose.length) log.push({ id: String([...used].reduce((m, n) => Math.max(m, Number(n) || 0), now - 1) + 1), date: job.today, time: '', title: `수량 맞춤: 기준점 해제 (${loose.length}개 종목)`, desc: '', trades: loose.map(it => { const t = adjustTrade(it, it.app); takeSnap(t, it.app); return t; }) });
  plan.log = [...log, ...news];
  Object.assign(res, { plan, keys, made: news });
  chooseRealized(res, job);
  return res;
}

// 지난번 파일을 넣을 때 시작 평단을 몰라 첫 거래 전날의 시세로 넣어 둔 종목이면 그 시세 (아니면 0)
function blindStart(k, job) {
  const x = k.app[0], day = x && x.e.file && hasSnap(x.t) && x.t.prevQty > 0 ? job.cal[k.cls === 'US' ? 'US' : 'KR'].before(x.day) : '', ref = day ? closeAt(job.hist, k, day) : 0;
  return ref && [1, sinceSplit(job.hist, k, day)].some(n => Math.abs(x.t.prevAvg * n / ref - 1) < 1e-5) ? ref : 0;
}
// 한 종목의 파일 거래와 앱 기록을 날짜·매수매도별로 묶어 짝짓는다. 파일이 담은 기간의 앱 기록은 모두 뺀다 (남기기로 한 것만 둔다)
function pairUp(k, g, res, answers) {
  const id = (d, side) => d + '|' + side, sum = (list, side, day, of) => ({ list, side, day, qty: cleanQty(total(list, x => of(x).qty)), amt: total(list, x => of(x).qty * of(x).price) });
  const F = new Map([...groupBy(k.file.filter(isTrade), x => id(x.day, x.kind))].map(([i, l]) => [i, sum(l, l[0].kind, l[0].day, x => x)]));
  const A = new Map([...groupBy(k.app.filter(a => a.t.type !== 'adjust' && a.t.noEffect !== 'old'), a => id(a.day, a.t.type))].map(([i, l]) => [i, sum(l, l[0].t.type, l[0].day, x => x.t)]));
  const price = x => x.amt / x.qty, like = (a, f) => Math.abs(a.qty - f.qty) < QTY_EPS && samePrice(price(a), price(f), k.market), gap = (a, f) => daysApart(a.day, f.day);
  const left = m => [...m.values()].filter(x => !x.pair), link = (a, f, how) => { a.pair = f; f.pair = a; f.how = how; }, inside = a => g.covers(a.day, k.ticker);
  // 사고팔기 전에 저장한 기록은 그 거래일 수 없다
  const saved = a => Math.min(...a.list.map(x => savedAt(x.e, x.t))), could = (a, f) => saved(a) < 1e12 || saved(a) >= Date.parse(f.day + 'T00:00:00+09:00'), soon = (a, f) => could(a, f) && saved(a) < Date.parse(f.day + 'T00:00:00+09:00') + 30 * 864e5;
  const nearest = (f, ok) => left(A).filter(a => a.side === f.side && could(a, f) && ok(a)).sort((x, y) => gap(x, f) - gap(y, f))[0];
  for (const [i, f] of F) { const a = A.get(i); if (a && like(a, f)) link(a, f, 'same'); }
  // 날짜만 다른 것: 늦게 적었거나, 미국 거래를 한국 날짜로 적었거나, 거래한 지 얼마 안 되어 저장했는데 달이나 해를 잘못 적은 것
  for (const f of left(F)) { const a = nearest(f, a => like(a, f) && (gap(a, f) <= NEAR_DAYS || soon(a, f))); if (a) link(a, f, 'date'); }
  // 나눠 적은 것: 몇 개를 더하면 그날 파일의 합계와 같다 (그중 하나의 날짜를 잘못 적었거나, 하나를 두 번 적은 경우)
  for (const f of left(F)) {
    const near = left(A).filter(a => a.side === f.side && (a.day === f.day || (could(a, f) && (gap(a, f) <= NEAR_DAYS || soon(a, f))))).sort((x, y) => gap(x, f) - gap(y, f)).flatMap(a => a.list.map(x => ({ a, x }))).filter(({ x }) => x.t.qty < f.qty).slice(0, 10);
    for (let bits = 3; near.length > 1 && bits < 1 << near.length; bits++) {
      const some = near.filter((_, i) => bits >> i & 1), all = sum(some.map(y => y.x), f.side, f.day, x => x.t);
      if (some.length < 2 || !like(all, f)) continue;
      link(all, f, 'date');
      for (const { a, x } of some) { Object.assign(a, sum(a.list.filter(y => y !== x), a.side, a.day, y => y.t)); if (!a.list.length) a.pair = f; }
      break;
    }
  }
  for (const f of left(F)) { const a = A.get(id(f.day, f.side)); if (a && !a.pair) link(a, f, 'fix'); }
  for (const f of left(F)) { const a = nearest(f, a => gap(a, f) <= 3 && ((inside(a) && Math.abs(a.qty - f.qty) < QTY_EPS) || samePrice(price(a), price(f), k.market))); if (a) link(a, f, 'fix'); }
  // 날짜를 잘못 적어 파일이 담은 기간 바깥에 있는 기록: 어느 날 체결의 전부나 일부와 수량·단가가 같고 그 직후에 저장했으면 같은 거래다. 그대로 두면 두 번 세게 된다
  const start = d => Date.parse(d + 'T00:00:00+09:00'), part = (f, t) => { const l = f.list.slice(0, 10); for (let bits = 1; bits < 1 << l.length; bits++) { const some = l.filter((_, i) => bits >> i & 1), q = total(some, x => x.qty); if (Math.abs(q - t.qty) < QTY_EPS && samePrice(total(some, x => x.qty * x.price) / q, t.price, k.market)) return true; } return false; };
  for (const a of left(A)) if (!inside(a)) for (const x of [...a.list]) {
    const { t } = x, when = savedAt(x.e, t), had = f => f.pair ? f.pair.qty : 0, twin = f => f.pair && f.pair.list.some(y => y.day === x.day && y.t.qty === t.qty && y.t.price === t.price && Math.abs(savedAt(y.e, y.t) - when) < 864e5);
    const f = when > 1e12 && [...F.values()].filter(f => f.side === a.side && when >= start(f.day) && when < start(f.day) + 30 * 864e5).sort((y, z) => z.day < y.day ? -1 : 1)
      .find(f => twin(f) || (had(f) + t.qty <= f.qty + QTY_EPS && (part(f, t) || (f.pair && Math.abs(had(f) + t.qty - f.qty) < QTY_EPS && Math.abs(t.price / price(f) - 1) < 0.15))));
    if (!f) continue;
    if (twin(f)) k.guess = true;   // 같은 기록을 두 번 적은 것으로 보인다 (확인을 받는다)
    else { const all = sum([...(f.pair ? f.pair.list : []), x], f.side, f.pair ? f.pair.day : a.day, y => y.t); link(all, f, like(all, f) ? 'date' : 'fix'); }
    k.drop.add(t);
    k.pairs.set(t, f);
    Object.assign(a, sum(a.list.filter(y => y !== x), a.side, a.day, y => y.t));
    if (!a.list.length) a.pair = f;
  }
  // 파일이 끝난 뒤의 날짜로 적혀 있지만 수량이 같고 저장한 때가 가까운 것, 기간 바깥의 날짜이지만 거래한 날 바로 저장했고 단가가 같은 것:
  // 날짜와 함께 단가나 수량을 잘못 적은 같은 거래일 수 있다 (확인을 받는다)
  for (const f of left(F)) { const a = nearest(f, a => soon(a, f) && (Math.abs(a.qty - f.qty) < QTY_EPS ? Math.abs(price(a) / price(f) - 1) < 0.15 : !inside(a) && saved(a) < start(f.day) + 2 * 864e5 && samePrice(price(a), price(f), k.market))); if (a) { link(a, f, 'fix'); k.guess = true; } }

  const say = (how, a, f) => ({ how, k, side: (f || a).side, day: (f || a).day, was: a && { day: a.day, qty: a.qty, price: price(a) }, now: f && { day: f.day, qty: f.qty, price: price(f) }, rows: f ? f.list.length : a.list.length });
  for (const f of F.values()) {
    if (f.how === 'same') res.same += f.list.length; else res.changes.push(say(f.how || 'new', f.pair, f));
    if (!f.pair) continue;
    for (const a of f.pair.list) { k.drop.add(a.t); k.pairs.set(a.t, f); if (f.how === 'fix') k.fixed.add(a.t); }
    // 맞는 기록에 적혀 있던 거래일 환율은 그대로 쓴다 (다시 받은 환율과 끝자리가 달라 실현손익이 바뀌지 않게)
    const fx = f.how === 'same' && f.pair.list.every(a => a.t.avgFx > 0 && !a.t.fxGuess) ? total(f.pair.list, a => a.t.price * a.t.qty * a.t.avgFx) / f.pair.amt : 0;
    if (fx) for (const x of f.list) x.appFx = trim(fx);
  }
  for (const a of left(A)) {
    if (!inside(a)) continue;
    const ids = a.list.map(x => x.id), lone = !g.sides.has(a.side), manual = k.market === 'MANUAL' && !k.file.length;   // 매도만 담긴 파일이면 매수 기록은 그대로 둔다
    const keep = lone || manual ? !ids.some(i => answers.keep.has('-' + i)) : ids.some(i => answers.keep.has(i));
    res.gone.push({ ...say('gone', a), ids, keep, lone, manual, list: a.list });
    if (!keep) { k.gone += a.list.length; for (const x of a.list) { k.drop.add(x.t); k.lost.add(x.t); } }
  }
  // 이 기간에 직접 맞춘 수량은 파일로 다시 계산하므로 뺀다 (그때의 수량은 시작 수량을 정하는 근거로 쓴다)
  // 사람이 고친 것은 따로 모아, 그때의 수량이 파일과 맞으면 고쳐 둔 평단과 환율을 남긴다
  if (k.file.length || k.drop.size) for (const a of k.app) if (a.t.type === 'adjust' && inside(a)) { k.drop.add(a.t); if (!a.t.firm && a.t.move === undefined) k.hand.push(a); }

  // 지난번에 파일로 넣은 그대로인지: 거래·수수료·세금·입출고가 모두 같고 새로 알려 주는 것이 없다
  const even = (f, c) => Math.abs(total(f.list, x => x[c] || 0) - total(f.pair.list, a => a.t[c] || 0)) < (k.market === 'US' ? 0.01 : 1);
  const shift = new Map([...groupBy(k.file.filter(isMove), x => x.day)].map(([d, l]) => [d, cleanQty(total(l, flowOf))])), moved = new Map([...groupBy(k.app.filter(a => a.t.move !== undefined && inside(a)), a => a.day)].map(([d, l]) => [d, cleanQty(total(l, a => a.t.move))]));
  if (k.file.length && !k.gone && !k.guess && k.file.every(x => x.want === undefined) && [...F.values()].every(f => f.how === 'same' && f.pair.list.every(a => a.e.file) && even(f, 'fee') && even(f, 'tax'))
    && shift.size === moved.size && [...shift].every(([d, q]) => moved.has(d) && Math.abs(moved.get(d) - q) < QTY_EPS)) k.still = k.drop.size;
}
// 파일에는 있는데 이 계좌의 앱 기록에는 없고, 파일이 없는 다른 계좌에 똑같은 거래가 적혀 있는 것 = 계좌를 잘못 고른 기록일 수 있다.
// 두 계좌에서 똑같이 산 것일 수도 있으므로 고르기 전에는 건드리지 않는다
function findStrays(keys, keyOf, idOf, groups, was, res, answers) {
  const taken = new Set();
  for (const c of res.changes.filter(c => c.how === 'new')) for (const [key, chain] of was) {
    const s = chain[0].t;
    if (c.stray || (s.acct || '') === c.k.acct || stockKey(s) !== stockKey(c.k)) continue;
    const g = groups.find(x => x.acct === (s.acct || '') && x.cls === clsOf(s));
    for (const { e, t } of chain) {
      if (t.type !== c.side || Math.abs(t.qty - c.now.qty) > QTY_EPS || !samePrice(t.price, c.now.price, t.market) || taken.has(t)) continue;
      const day = sessionDay(e, t), id = tidOf(e, t);
      if (daysApart(day, c.day) > 1 || (g && g.covers(day, canonTicker(t.ticker, t.market)))) continue;   // 그 계좌의 파일이 있으면 그쪽에서 이미 정해졌다
      taken.add(t);
      c.stray = { c, id, key, acct: s.acct || '', day, on: answers.move.has(id) };
      res.strays.push(c.stray);
      if (c.stray.on) keyOf(idOf(s), g || { id: '', acct: s.acct || '', cls: clsOf(s), covers: () => false, events: [], parts: [], ranges: [], sides: new Set() }).drop.add(t);
      break;
    }
  }
}

const movedBy = g => !!g && Math.abs(g.to.qty - g.from.qty) > QTY_EPS;
const rateOn = (job, day) => { const hit = closeOn((job.hist || {})['USDKRW:FX'], day); return hit ? Math.round(hit.close * 100) / 100 : 0; };
const trim = v => Math.round(v * 1e6) / 1e6;
// 기록 없이 수량이 바뀐 곳을 찾는다. 앱의 traceChain은 기록만 더해도 지금 수량이 되면 그런 곳을 무시하는데, 뒤에 '수량 맞춤'이 있으면 언제나 그렇게 되므로 '수량 맞춤'에서 끊어서 본다
function traceAll(chain, cur) {
  const cuts = chain.map((x, i) => i && x.t.type === 'adjust' && hasSnap(x.t) ? i : 0).filter(Boolean).reverse(), out = { gaps: new Map(), basis: new Map(), lacks: [] };
  let hi = chain.length, end = cur;
  for (const lo of [...cuts, 0]) {
    const one = traceChain(chain.slice(lo, hi), end);
    if (hi === chain.length) { out.c = one.c; out.endGap = one.endGap; } else if (one.endGap) out.gaps.set(chain[hi].t, one.endGap);
    for (const m of ['gaps', 'basis']) for (const [t, v] of one[m]) out[m].set(t, v);
    out.lacks.unshift(...one.c.lacks);
    out.opening = one.opening;
    if (lo) { end = snapOf(chain[lo].t); hi = lo; }
  }
  return out;
}
// 한 종목의 거래를 한 줄로 늘어놓고, 다시 계산할 곳(b)과 그 앞의 상태, 시작 수량의 근거(says)를 모은다
function prepare(k, ctx) {
  const { job } = ctx, cal = job.cal[k.cls === 'US' ? 'US' : 'KR'], changed = k.file.length > 0 || k.drop.size > 0;
  const cur = heldState(k.key), chain = ctx.was.get(k.key) || [], old = traceAll(chain, cur), typed = typedUntil(k.key, chain), firstDrop = chain.findIndex(x => k.drop.has(x.t));

  // 파일의 거래: 이어진 같은 쪽 체결은 한 거래로 합친다
  const fresh = [];
  for (const x of k.file) {
    const last = fresh[fresh.length - 1], join = last && last.day === x.day && x.want === undefined;
    if (join && isMove(x) && last.move && !x.auto && !last.move[0].auto) last.move.push(x);
    else if (join && last.run && last.run.kind === x.kind) { const r = last.run; r.amt += x.price * x.qty; r.qty = cleanQty(r.qty + x.qty); r.fee += x.fee; r.tax += x.tax; r.price = r.amt / r.qty; }
    else fresh.push({ day: x.day, qty: 0, want: x.want, ...(isMove(x) ? { move: [x] } : { run: { ...x, amt: x.price * x.qty } }) });
    const f = fresh[fresh.length - 1];
    if (x.hint !== undefined && f.hint === undefined) f.hint = cleanQty(x.hint - flowOf(x) - f.qty);
    f.qty = cleanQty(f.qty + flowOf(x));
  }
  // 남겨 둔 앱 기록이 파일의 몇 번째 거래 뒤에 오는지 날짜로 정한다. '수량 맞춤'은 저장한 때가 자리이고, 그 앞뒤의 거래가 서로 넘나들지 않게 한다
  const kept = (ctx.now.get(k.key) || []).map(({ e, t }, n) => {
    const src = ctx.from.get(t), i = chain.findIndex(x => x.t === src), pin = t.type === 'adjust', day = pin ? e.date : sessionDay(e, src);
    return { e, t, src, n, pin, day, late: firstDrop >= 0 && i > firstDrop, gap: old.gaps.get(src), spot: fresh.filter(f => pin ? placeOf(f.day, k.cls) < naturalAt({ e, t }) : f.day < day || (f.day === day && t.type === 'sell')).length };
  });
  for (let i = 0, lo = 0; i < kept.length; i++) if (kept[i].pin) lo = Math.max(lo, kept[i].spot); else kept[i].spot = Math.max(kept[i].spot, lo);
  for (let i = kept.length - 1, hi = Infinity; i >= 0; i--) if (kept[i].pin) hi = Math.min(hi, kept[i].spot); else kept[i].spot = Math.min(kept[i].spot, hi);
  kept.sort((a, b) => a.spot - b.spot || a.n - b.n);
  const line = [];
  for (let s = 0, j = 0; s <= fresh.length; s++) {
    while (j < kept.length && kept[j].spot === s) {
      const x = kept[j++];
      x.late = x.late || line.some(y => !y.t);
      if (x.late && movedBy(x.gap)) line.push({ set: x.gap, day: x.day, late: true });   // 기록 없이 직접 고친 수량: 그때의 실제 수량으로 본다
      line.push(x);
    }
    if (s < fresh.length) line.push(fresh[s]);
  }
  if (changed && movedBy(old.endGap) && line.length && line[line.length - 1].late) line.push({ set: old.endGap, day: job.today, late: true, end: true });
  let b = line.findIndex(x => !x.t || x.late);   // 여기부터 다시 계산한다
  if (b < 0) b = line.length;
  // 잔고 파일은 그날까지의 거래 뒤에 놓는다
  const dayOf = (c, back) => back ? cal.back(c.asof, back) : c.asof > job.today ? job.today : c.asof, cut = (c, back = 0) => { let i = line.length; if (back || c.asof < job.today) while (i > 0 && line[i - 1].day > dayOf(c, back)) i--; return i; };
  for (const c of [...k.checks].sort((x, y) => x.asof < y.asof ? -1 : x.asof > y.asof ? 1 : 0)) {
    const back = (c.bal && c.bal.back) || 0, i = cut(c, back);
    line.splice(i, 0, { check: c, day: dayOf(c, back) });
    if (i < b) b = i;
  }
  const lead = line.slice(0, b);
  if (fresh.length && !lead.length) for (const x of kept) if (x.t.noEffect === 'open' && !x.t.lump) delete x.t.noEffect;   // 처음 넣은 수량보다 앞서 파일의 거래가 들어오므로, '이미 들어 있음'이 아니라 그대로 센다
  // 가지고 있던 주식을 '매수'로 한꺼번에 넣어 둔 첫 기록: 장이 쉰 날이거나 그날 시세와 동떨어져 있다
  const lump = x => { if (!x || x.t.type !== 'buy' || old.opening.qty > 0) return false; const day = sessionDay(x.e, x.t), close = closeAt(job.hist, k, cal.back(day, 0)); return cal.back(day, 0) !== day || (close > 0 && Math.abs(x.t.price / close - 1) > 0.12); };
  // 그보다 앞의 거래가 파일로 들어오면 그 수량에 이미 들어 있으므로 다시 더하지 않는다
  const front = kept.find(x => x.src === (chain[0] || {}).t), ahead = !!front && !lead.length && line.indexOf(front) > line.findIndex(x => !x.t), packed = ahead && !job.anew && lump(chain[0]);
  if (packed) Object.assign(front.t, { noEffect: 'open', lump: true });   // lump = 한꺼번에 넣어 둔 것이라는 표시. 다음에 또 파일을 넣을 때도 세지 않는다

  // 수량의 드나듦: flow[i] = 다시 계산하는 곳부터 line[i] 직전까지 늘어난 수량
  const idle = (x, i) => !x.t || !x.t.noEffect || x.t.noEffect === 'base' ? false : x.t.noEffect !== 'adjust' || line.slice(0, i).some(y => y.pin && (y.e.id === x.t.inAdj || y.e.date >= x.e.date));
  const flow = [];
  let sum = 0;
  line.forEach((x, i) => { flow[i] = sum; if (i >= b && !x.check && !x.pin && !x.set && !idle(x, i)) sum = cleanQty(sum + (x.t ? (x.t.type === 'buy' ? x.t.qty : -x.t.qty) : x.qty)); });
  flow[line.length] = sum;
  const pinAt = line.findIndex((x, i) => i >= b && (x.pin || x.set)), stop = pinAt < 0 ? line.length : pinAt;
  let low = 0, tail = -1;   // 하루가 끝났을 때 수량이 0보다 작아지면 그 시작 수량은 아니다 (파일이 끝난 뒤의 앱 기록은 틀렸을 수 있어 보지 않는다)
  line.forEach((x, i) => { if (x.run || x.move) tail = i; });
  for (let i = b; i < Math.min(stop, tail < 0 ? stop : tail + 1); i++) if (i + 1 === stop || line[i + 1].day !== line[i].day) low = Math.min(low, flow[i + 1]);
  const can = q => q > -QTY_EPS && q + low > -QTY_EPS, startFrom = (qty, i) => cleanQty(qty - flow[i]);

  // 파일 앞의 기록은 있던 대로 이어 온다
  const c = startAt(old.opening), basis = new Map();
  for (const x of lead) { if (x.gap && Math.abs(c.s.qty - x.gap.from.qty) < QTY_EPS) setPos(c, applyGap(c.s, x.gap)); stepTrade(c, x.t, x.e, basis); }
  const before = { ...c.s };

  // 시작 수량의 근거: 사람이 '이때 몇 주'라고 넣어 둔 것들. 그때와 가까운 거래는 앞인지 뒤인지 모르므로 모두 후보로 본다
  const span = x => [placeOf(x.day, k.cls, 'start'), placeOf(x.day, k.cls, 'end')], says = [], range = (i, j) => Array.from({ length: Math.max(1, j - i + 1) }, (_, n) => Math.min(i + n, stop));
  const cuts = (lo, hi) => { let i = b, j; while (i < stop && span(line[i])[1] <= lo) i++; for (j = i; j < stop && span(line[j])[0] + 1000 < hi; j++); return range(i, j); };   // (하루의 맨 앞에 둔 기록은 같은 때에 여럿이면 1씩 밀려 있다)
  // w = 무게. 1보다 작은 것은 다른 근거가 똑같이 갈릴 때만 쓴다. 사이에 앱에서 손으로 적은 거래가 끼어 있으면 그 기록이 틀렸을 수 있어 가볍게 본다
  // 수량이 한 번 0이 되면 그 뒤의 평단은 파일만으로 정해진다 → 적어 둔 평단까지 같으면 그 시작 수량이 맞고, 다르면 아닐 것이다
  const avgAt = (q, i) => {
    let qty = q, avg = 0, known = q <= QTY_EPS;
    for (let n = b; n < i; n++) { const x = line[n], r = x.run || (x.t && !x.pin && !idle(x, n) && { kind: x.t.type, qty: x.t.qty, price: x.t.price }); if (x.move) known = false; if (!r) { if (x.move) qty += x.qty; continue; } if (r.kind === 'buy') { avg = (avg * qty + r.price * r.qty) / (qty + r.qty); qty += r.qty; } else qty -= r.qty; if (qty <= QTY_EPS) { qty = 0; avg = 0; known = true; } }
    return known && qty > 0 ? avg : 0;
  };
  const say = (how, st, at, day, w = line.slice(b, Math.max(...at)).some((x, n) => x.t && !idle(x, b + n)) ? 0.6 : 1) => {
    const starts = [...new Set(at.map(i => startFrom(st.qty, i)))].filter(can), plus = new Map();
    for (const i of at) { const q = startFrom(st.qty, i), avg = can(q) && st.avg > 0 && st.qty > 0 ? avgAt(q, i) : 0; if (avg) plus.set(q, Math.max(plus.get(q) ?? -9, Math.abs(avg / st.avg - 1) < AVG_GAP ? 1 : -0.4)); }
    says.push({ how, st, at, day, w, starts, plus });
  };
  // 파일이 끝난 뒤에도 장이 열렸는지 (결제일로 조회한 파일에는 마지막 이틀의 거래가 없다). 그 뒤에 적힌 수량은 그사이의 거래 때문에 다를 수 있어, 시작 수량의 근거로는 약하다
  const late = day => k.file.length > 0 && k.g.ranges.length > 0 && cal.back(day, 0) > k.g.ranges[k.g.ranges.length - 1][1];
  const card = holdingsOf(k.key)[0] || {}, born = Number(String(card.id).slice(0, 13)), first = chain[0], firstDay = first && (first.t.type === 'adjust' ? first.e.date : sessionDay(first.e, first.t));
  // 앱 기록 x 직전의 수량은 그 기록과 짝지은 파일 거래의 직전 수량으로 본다. 그사이의 다른 거래까지 담긴 수량일 수도 있다(rest)
  const beside = (x, at) => { const f = k.pairs.get(x.t), i = f ? line.findIndex(y => y.run && y.day === f.day && y.run.kind === f.side) : -1; return at.includes(i) ? [i] : at; };
  const head = chain[lead.length], redone = head && movedBy(old.gaps.get(head.t)) && old.gaps.get(head.t).to.qty > 0;   // 바로 뒤에서 직접 고쳤으면 그 전의 수량은 틀렸던 것이다
  if (lead.length) say('app', before, [b], line[b] && line[b].day, ...(redone ? [0.5] : []));
  else if (first ? old.opening.qty > 0 : cur.qty > 0) {
    // 종목 추가로 넣은 수량: 넣은 때를 알면 그때의 수량이고, 모르거나 그보다 앞에 파일로 넣은 거래가 있으면 첫 기록 직전의 수량이다
    const made = !typed || !typed.known ? null : born > 1e12 && localDay(new Date(born)) === typed.date ? [born, born] : [Date.parse(typed.date + 'T00:00:00+09:00'), Date.parse(typed.date + 'T24:00:00+09:00')];
    if (made && (!first || made[0] < naturalAt(first))) {
      const st = first ? old.opening : cur, exact = cuts(...made);
      say('typed', st, exact, typed.date);
      // 넣은 뒤 첫 기록 전에 예전 버전에서 기록 없이 고쳤을 수도 있다: 그사이의 파일 거래까지 담긴 수량일 수 있어 함께 본다
      const rest = (first ? cuts(made[0], naturalAt(first)) : range(exact[0], stop)).filter(i => !exact.includes(i));
      if (rest.length) say('later', st, rest, typed.date, 0.65);
    } else if (!first) say('typed', cur, [stop], '');
    else {
      let i = b;
      while (i < stop && line[i].day < firstDay) i++;
      const same = line.findIndex((x, j) => j >= i && j < stop && x.day === firstDay && x.run && x.run.kind === first.t.type);
      say('typed', old.opening, first.e.file || same < 0 ? [i] : range(i, same), firstDay);
    }
  }
  chain.forEach((x, i) => {
    if (lead.some(y => y.src === x.t)) return;
    const g = old.gaps.get(x.t), at = naturalAt(x);
    if (movedBy(g) && g.to.qty > 0 && k.drop.has(x.t)) {
      const st = { ...g.to, ...(nearNum(g.from.avg, g.to.avg) && { avg: 0 }) }, all = cuts(i ? naturalAt(chain[i - 1]) : at, at), one = beside(x, all), rest = all.filter(n => !one.includes(n));   // 수량만 고친 것이면 평단은 그때의 것이 아니다
      say('edit', st, one, localDay(new Date(at)));
      if (rest.length) say('edit', st, rest, localDay(new Date(at)), 0.6);
    }
    // 지난번 파일의 입고·분할로 만든 기록: 이번 파일에도 그 줄이 있으면 그 줄 직전의 수량이다
    const moved = x.t.move === undefined || !k.drop.has(x.t) ? -1 : line.findIndex(y => y.move && y.day === x.e.date);
    if (moved >= 0) { if (moved <= stop) say('pin', snapOf(x.t), [moved], x.e.date); return; }
    if (x.t.type === 'adjust' && k.drop.has(x.t)) say(x.t.firm ? 'firm' : 'pin', { qty: x.t.qty, avg: x.t.price, fx: x.t.avgFx || 0, edited: !nearNum(x.t.price, x.t.prevAvg) }, cuts(at, at), x.e.date);
    // 파일에 없는 첫 매수: 가지고 있던 주식을 '매수'로 한꺼번에 넣어 둔 것일 수 있다
    if (!i && x.t.type === 'buy' && !(old.opening.qty > 0) && k.lost.has(x.t)) say('typed', { qty: x.t.qty, avg: x.t.price, fx: x.t.avgFx || 0 }, cuts(at, at), x.e.date, lump(x) ? 1 : 0.6);
    if (!i && packed) say('typed', { qty: x.t.qty, avg: x.t.price, fx: x.t.avgFx || 0 }, [line.indexOf(front)], x.e.date);
  });
  // 가진 것보다 많이 판 것으로 적혀 0주에서 멈춘 매도: 앱에서는 그때 다 판 것이다
  for (const l of old.lacks) if (l.need > QTY_EPS && changed && !k.fixed.has(l.t) && !k.lost.has(l.t) && !lead.some(y => y.src === l.t)) { const day = sessionDay(chain.find(x => x.t === l.t).e, l.t), at = line.findIndex((x, i) => i >= b && x.day > day); say('short', { ...ZERO_POS }, [Math.min(at < 0 ? line.length : at, stop)], day, ...(late(day) ? [0.45] : [])); }
  if (movedBy(old.endGap) && changed && !line.some(x => x.set === old.endGap)) say('edit', cur, cuts(chain.length ? naturalAt(chain[chain.length - 1]) : 0, Date.now()), '');
  if (pinAt >= 0) say('pin', { qty: line[pinAt].set ? line[pinAt].set.to.qty : line[pinAt].t.qty, avg: 0, fx: 0 }, [pinAt], line[pinAt].day, ...(late(line[pinAt].day) ? [0.45] : []));
  line.forEach((x, i) => { if (x.hint !== undefined && i >= b && i <= stop) say('left', { qty: x.hint, avg: 0, fx: 0 }, [i], x.day); });
  if (first && !lead.length && !(old.opening.qty > 0)) say('none', { ...ZERO_POS }, [b], '', 0.5);   // 앱의 기록은 0주에서 시작했다
  if (pinAt < 0) say('now', cur, [line.length], '', 0.3);
  const wantAt = line.findIndex((x, i) => i >= b && i < stop && x.want !== undefined), votes = new Map();
  if (wantAt >= 0) votes.set(startFrom(line[wantAt].want, wantAt), 1000);   // 파일의 잔고수량 칸이 가장 확실하다
  const once = new Set();   // 모자란 매도가 여럿이어도 빠진 매수 하나 때문일 수 있으므로, 같은 값은 한 번만 센다
  says.forEach((s, n) => s.starts.forEach(q => { if (s.how === 'short' && once.size === once.add(q).size) return; votes.set(q, (votes.get(q) || 0) + (s.how === 'firm' ? 100 + n : Math.max(0.1, s.w + (s.w === 1 && n / 100) + (s.plus.get(q) || 0)))); }));
  if (job.anew) votes.set(before.qty, Math.max(1, votes.get(before.qty) || 0));   // 올해를 새로 만들 때는 시작 잔고가 정해져 있다
  // 잔고 파일의 수량이 back일 앞까지의 거래로 맞아떨어지는지
  const fits = (check, back) => {
    const i = Math.max(b, cut(check, back));
    for (let j = i - 1; j >= b; j--) if (line[j].pin || line[j].set) return Math.abs((line[j].set ? line[j].set.to.qty : line[j].t.qty) + flow[i] - flow[j] - check.qty) < QTY_EPS;   // 그 앞에 직접 맞춘 수량이 있으면 거기서부터
    return [...votes].some(([q, v]) => v > 0.4 && Math.abs(q + flow[i] - check.qty) < QTY_EPS);
  };
  return { cur, chain, old, typed, line, b, lead, idle, late, ahead, flow, pinAt, stop, low, can, startFrom, c, basis, before, says, votes, wantAt, changed, fits };
}
// 수량 q에서 시작해 거래들(steps)을 지난 뒤의 평단·환율이 s일 때, 시작할 때의 평단과 환율. 알 수 없으면 null
function solveAvg(q, steps, s) {
  let a = 1, p = 0, w = 0;   // 평단 = a×시작 평단 + p, 평단×환율 = a×(시작 평단×시작 환율) + w
  if (!(q > 0) || !(s.avg > 0)) return null;
  for (const x of steps) {
    if (x.kind === 'buy') { const m = q + x.qty; a = a * q / m; p = (p * q + x.price * x.qty) / m; w = (w * q + x.price * (x.fx || 1) * x.qty) / m; q = m; }
    else if (x.kind === 'sell') q -= x.qty;
    else if (q + x.qty > QTY_EPS) { if (!x.out) { const f = q / (q + x.qty); a *= f; p *= f; w *= f; } q += x.qty; } else q = 0;
    if (q <= QTY_EPS) { q = 0; a = 0; p = 0; w = 0; }
  }
  const avg = (s.avg - p) / a, won = (s.avg * (s.fx || 0) - w) / a, fx = won / avg;
  return a > 0.1 && avg > 0 ? { avg, fx: s.fx && fx > 700 && fx < 2500 ? fx : 0 } : null;
}
// 시작 수량과 평단을 정하고, 처음부터 다시 이어 계산해 새 기록에 적는다
function rebuild(k, ctx, x0) {
  const { job, res, plan, rank } = ctx, { answers } = job, us = k.market === 'US', cal = job.cal[k.cls === 'US' ? 'US' : 'KR'], { cur, chain, old, typed, line, b, lead, idle, flow, pinAt, stop, low, can, startFrom, basis, before, says, votes, wantAt, changed } = x0;
  const rate = r => us ? r.appFx || ctx.fxOn(r.day) || r.fx || usdkrw : 0;
  let { c } = x0;

  // 믿을 만한 순서: 파일의 잔고수량 칸 → 잔고 파일(직접 확인한 수량) → 사람이 넣어 둔 것들이 가장 많이 가리키는 값
  const [best, rival] = [...votes].filter(v => v[1] > 0.4).sort((x, y) => y[1] - x[1]), close = best && rival && rival[1] >= best[1] * 0.7 ? rival[0] : null, checkAt = line.findIndex((x, i) => i >= b && x.check), asked = checkAt >= 0 && checkAt <= stop ? startFrom(line[checkAt].check.qty, checkAt) : -1;
  let start = best ? best[0] : Math.max(0, cleanQty(-low)), sure = '';
  if (wantAt >= 0) sure = 'file';
  else if (checkAt >= 0) {
    sure = 'balance';
    // 파일 뒤의 거래가 앱에도 없어서 다른 것일 수 있으면, 근거가 있는 시작 수량은 그대로 두고 끝에서 맞춘다
    if (asked >= 0 && can(asked) && !(best && best[1] >= 0.5 && !(votes.get(asked) >= 0.5) && x0.late(line[checkAt].day))) start = asked;
  }
  if (start < 0) start = 0;
  if (job.anew) { start = before.qty; sure = 'start'; }   // 올해를 새로 만들 때는 '시작 잔고' 기록에서 이어 간다
  // 시작 수량이 q일 때의 끝 수량. 앱의 계산기로 센다 (가진 것보다 많이 팔면 0에서 멈추고, 모자란 만큼을 뒤의 매수가 메우는 것까지 실제 계산과 같다)
  const endQty = q => {
    const n = startAt({ qty: q, avg: 1, fx: 1 });
    for (const x of line.slice(b)) {
      if (x.t) stepTrade(n, x.t, x.e);
      else if (x.run) stepTrade(n, { type: x.run.kind, qty: x.run.qty, price: 1 }, { id: '', date: x.day });
      else if (x.move) stepTrade(n, { type: 'adjust', qty: Math.max(0, cleanQty(n.s.qty + x.qty)), price: 1 }, { id: '', date: x.day });
    }
    return n.s.qty;
  }, told = k.checks.find(x => x.typed);
  if (told) res.asks.push({ k, now: cur.qty, value: told.qty, avg: told.avg, answered: true, options: [] });
  else if (changed && !sure && pinAt < 0) {
    // 처음 넣은 수량과 지금 수량이 파일의 거래로 이어지면 묻지 않는다
    const agree = how => says.some(s => s.how === how && s.starts.includes(start)), off = agree('firm') ? [] : says.filter(s => (s.w === 1 || (s.how === 'later' && !(agree('typed') && agree('now')))) && !s.starts.includes(start));
    const clash = says.some(s => ['pin', 'firm', 'short'].includes(s.how) && s.w < 1 && !s.starts.includes(start));   // 파일이 끝난 뒤에 직접 맞춘 수량이나, 다 판 것으로 적힌 때와 이어지지 않는다
    if (off.length || close !== null || ((k.gone || k.guess || x0.ahead || clash) && Math.abs(endQty(start) - cur.qty) > QTY_EPS) || k.guess || (start > 0 && !says.some(s => s.w === 1 && s.starts.includes(start)))) {
      // 파일이 담은 기간에 산 기록이 파일에 없는 종목: 수량이 지금과 같아도, 정말 가지고 있는지 묻는다 (계좌나 종목을 잘못 적은 기록일 수 있다)
      const must = k.gone > 0 && !k.file.length && start > 0 && !says.some(s => s.w === 1 && s.starts.includes(start));
      const list = [{ qty: endQty(start), how: 'file' }, { qty: cur.qty, how: 'now' }, ...(must ? [{ qty: 0, how: 'none' }] : []), ...(close !== null ? [{ qty: endQty(close), how: 'rival' }] : []), ...off.flatMap(s => s.starts.map(q => ({ qty: endQty(q), how: s.how, day: s.day })))];
      res.asks.push({ k, now: cur.qty, value: endQty(start), must, why: off.length ? 'differ' : k.guess ? 'twice' : k.gone ? 'gone' : 'start', options: list.filter((x, i) => list.findIndex(y => Math.abs(y.qty - x.qty) < QTY_EPS) === i) });
    }
  }

  // 시작 평단: 그 뒤의 거래로 평단이 어떻게 바뀌는지는 정해져 있으므로, 아는 때의 평단에서 거꾸로 푼다
  const solve = (i, s) => solveAvg(start, line.slice(b, i).filter((x, n) => !(x.check || x.pin || x.set || idle(x, b + n))).map(x => x.t ? { kind: x.t.type, qty: x.t.qty, price: x.t.price, fx: x.t.avgFx }
    : x.run ? { kind: x.run.kind, qty: x.run.qty, price: x.run.price, fx: rate(x.run) } : { kind: 'move', qty: x.qty, out: x.move.some(m => m.kind === 'out') }), s);
  const firstDay = line[b] ? line[b].day : job.today, ref = closeAt(job.hist, k, cal.before(firstDay)) || unlOn(job.hist, k, cal.before(firstDay)) || (line.find(x => x.run && x.run.price > 0) || { run: {} }).run.price || 0;
  const okAvg = v => v > 0 && (!ref || (v > ref / 12 && v < ref * 12));
  let open = { qty: start, avg: 0, fx: 0 }, from = '';
  if (job.anew) { open = { ...before }; from = 'app'; } else if (start > 0) {
    // 잔고 파일 → 증권사를 보고 고친 평단 → 앱에 이어져 온 평단 → 수량은 안 맞지만 그나마 아는 평단
    const at = s => s.at.find(i => startFrom(s.st.qty, i) === start) ?? s.at[0], rankOf = s => !s.starts.includes(start) ? 3 : s.how === 'firm' ? 0 : s.how === 'pin' && s.st.edited ? 1 : 2;
    const tries = [...line.flatMap((x, i) => x.check && i >= b && i <= stop && startFrom(x.check.qty, i) === start ? [{ i, st: x.check, how: 'balance' }] : []), ...says.map((s, n) => [rankOf(s), n, s]).sort((x, y) => x[0] - y[0] || x[1] - y[1]).map(([, , s]) => ({ i: at(s), st: s.st, how: s.how }))];
    for (const f of tries) {
      const s = !open.avg || (us && !open.fx) ? solve(f.i, f.st) : null;
      if (!s || !okAvg(s.avg)) continue;
      if (!open.avg) { open.avg = s.avg; from = f.how; }
      if (!open.fx) open.fx = s.fx;   // 잔고 파일에 환율이 없으면 환율은 그다음 근거에서
    }
    const blind = from !== 'balance' && !lead.length && blindStart(k, job);
    if (blind && Math.abs(open.avg / blind - 1) < 1e-5) from = 'guess';
    const told = job.answers.avg.get(k.key);
    if (told && told.avg > 0) { open.avg = told.avg; if (told.fx > 0) open.fx = told.fx; from = 'answer'; }
    if (!open.avg) { open.avg = ref || cur.avg || 0; from = 'guess'; }
    if (changed && (from === 'guess' || from === 'answer')) res.noAvg.push({ k, qty: start, day: firstDay, value: open.avg, ref, answer: from === 'answer' });
    if (us && !open.fx) open.fx = (says.find(s => s.st.fx > 0) || { st: {} }).st.fx || ctx.fxOn(cal.before(firstDay)) || usdkrw;
  }

  // 하루 안의 순서를 모르는 표에서 가진 것보다 많이 판 것처럼 되면 그날 산 것을 먼저 센다
  for (let i = b; i < line.length; i++) {
    if (!line[i].run) continue;
    let j = i, have = start + flow[i], short = false;
    while (j < line.length && line[j].run && line[j].day === line[i].day && (j === i || line[j].want === undefined)) { have += line[j++].qty; if (have < -QTY_EPS) short = true; }
    if (short && have > -QTY_EPS) { const { want } = line[i]; line.splice(i, j - i, ...line.slice(i, j).sort((x, y) => (x.run.kind === 'sell') - (y.run.kind === 'sell')).map((x, n) => ({ ...x, want: n ? undefined : want }))); }
    i = j - 1;
  }

  // 이어 붙인다
  const fits = g => g && Math.abs(c.s.qty - g.from.qty) < QTY_EPS, out = [], put = (t, e, more) => { takeSnap(t, c.s); stepTrade(c, t, e, basis); out.push({ ...more, t, e }); return t; };
  const fix = (state, day, when, why, more) => { const t = { ...adjustTrade(k, state), ...more }, e = why.id ? ctx.handEntry(k, why, day, when) : ctx.fixEntry(k, day, when, why); rank.set(t, e.trades.length); e.trades.push(t); return put(t, e, { isNew: true }); };
  const note = (how, now, day, more) => { const n = { k, how, was: { ...c.s }, now, day, ...more }; res.checks.push(n); return n; };   // t = 그렇게 맞춘 기록
  if (!lead.length) c = startAt(changed ? open : old.opening);
  else if (changed && (Math.abs(before.qty - open.qty) > QTY_EPS || (open.qty > 0 && from !== 'app' && Math.abs(before.avg / open.avg - 1) > AVG_GAP))) note('start', { ...open }, firstDay).t = fix(open, firstDay, 'start', '파일의 시작 수량', (sure === 'file' || start === asked) && { firm: true });
  // 기준점은 기록 없이 고친 수량까지 덮어 두고 있었다. 풀어도 이어지도록 그 자리의 수량을 기록으로 남긴다
  const bare = (day, when, list) => { const r = ctx.freed && !ctx.freed.had.has(k.key) && recordedOf(k.key, list); if (r && Math.abs(r.s.qty - c.s.qty) > QTY_EPS) fix({ ...c.s }, day, when, '기준점 해제'); };
  if (changed && lead.length && !out.length) bare(firstDay, 'start', lead);
  // 그날의 거래 앞(from)이나 뒤(to)에서 수량이 고쳐 둔 때와 같으면 그 자리에 다시 넣는다
  const hands = k.hand.map(a => { const find = f => { const i = line.findIndex((x, n) => n >= b && f(x)); return i < 0 ? line.length : i; }; return { a, from: find(x => x.day >= a.e.date), to: find(x => x.day > a.e.date), late: naturalAt(a) >= placeOf(a.e.date, k.cls) }; });
  const redo = i => {
    for (const h of hands) if (!h.done && (h.from === i || h.to === i)) {
      const { t, e } = h.a, same = q => Math.abs(q - t.qty) < QTY_EPS, far = (x, y) => x > 0 && !(Math.abs(x / y - 1) < 0.0005);
      if (!same(c.s.qty) || !(t.qty > 0) || (i === h.from && h.to > i && h.late && same(c.s.qty + flow[h.to] - flow[i]))) continue;
      const px = !nearNum(t.price, t.prevAvg) && far(t.price, c.s.avg), fx = us && !nearNum(t.avgFx || 0, t.prevAvgFx || 0) && far(t.avgFx, c.s.fx), on = (px || fx) && !(answers.hand && answers.hand.has(h.a.id));
      h.done = { k, e, id: h.a.id, day: e.date, px, fx, on, pick: px || fx, was: { ...c.s }, now: { qty: t.qty, avg: t.price, fx: t.avgFx || 0 } };
      if (on || e.desc) { const n = fix({ qty: t.qty, avg: on && px ? t.price : c.s.avg, fx: on && fx ? t.avgFx : c.s.fx }, e.date, i === h.from && h.to > i ? 'start' : 'end', e); if (t.back) res.again.push({ k, t: n, day: e.date }); }
    }
  };
  for (let i = b; i < line.length; i++) {
    redo(i);
    const x = line[i];
    if (x.want !== undefined && Math.abs(c.s.qty - x.want) > QTY_EPS) {
      note('hole', { ...c.s, qty: x.want }, x.day).t = fix({ qty: x.want, avg: c.s.avg || open.avg || ref, fx: c.s.fx || open.fx || (us ? ctx.fxOn(x.day) : 0) }, x.day, 'start', '파일의 잔고수량', { firm: true });
    }
    if (x.set) {
      const { from: g, to } = x.set, keep = c.s.avg > 0 && nearNum(g.avg, to.avg);
      if (to.qty > 0 || c.s.qty > 0) fix({ qty: to.qty, avg: keep ? c.s.avg : to.avg, fx: keep || nearNum(g.fx, to.fx) ? c.s.fx || to.fx : to.fx }, x.day, x.end ? 'end' : 'start', '앱에서 직접 고친 수량');
    } else if (x.t) {
      if (!changed && fits(x.gap)) setPos(c, applyGap(c.s, x.gap));
      if (x.pin && Math.abs(c.s.qty - x.t.qty) < QTY_EPS && c.s.avg > 0) {   // 고치지 않은 평단과 환율은 계산한 것을 잇는다
        const same = nearNum(x.t.avgFx || 0, x.t.prevAvgFx || 0);
        if (nearNum(x.t.price, x.t.prevAvg)) x.t.price = c.s.avg;
        if (same) x.t.avgFx = c.s.fx || 0;
      }
      const w = snapOf(x.t);
      put(x.t, x.e, x);
      if (x.pin && (x.t.back || x.t.firm)) res.again.push({ k, t: x.t, day: x.e.date, old: w });
    } else if (x.run) {
      const r = x.run, e = ctx.fileEntry(k.g, x.day), t = { ticker: k.ticker, market: k.market, name: k.name, acct: k.acct, type: r.kind, qty: r.qty, price: trim(r.price), avgFx: rate(r), realized: 0, ...(r.fee && { fee: trim(r.fee) }), ...(r.tax && { tax: trim(r.tax) }), ...(us && { eve: false }) };
      rank.set(t, r.rank);
      e.trades.push(t);
      put(t, e, { isNew: true });
    } else if (x.move) {
      const qty = Math.max(0, cleanQty(c.s.qty + x.qty)), priced = x.move.find(r => r.price > 0), gone = x.move.every(r => r.kind === 'out'), split = x.move.every(r => r.kind === 'corp'), close = closeAt(job.hist, k, x.day) || ref;
      const add = split || !(x.qty > 0) ? 0 : x.qty * (priced ? priced.price : c.s.avg || close), fx = c.s.fx || (us ? ctx.fxOn(x.day) || usdkrw : 0);
      const state = !qty ? { ...ZERO_POS } : gone ? { ...c.s, qty } : { qty, avg: (c.s.avg * c.s.qty + add) / qty || close, fx };
      note('move', state, x.day, { word: x.move[0].word, rows: x.move, guess: !gone && !priced && !(split && c.s.qty > 0) }).t = fix(state, x.day, i && line[i - 1].day === x.day && !line[i - 1].check ? 'end' : 'start', x.move[0].word || '입출고', { move: x.qty, ...(x.move[0].auto && { split: x.move[0].auto }) });
    } else {
      const { qty, fx } = x.check, same = Math.abs(c.s.qty - qty) < QTY_EPS;
      let { avg } = x.check, blind = false;
      // 산 가격이 적혀 있지 않은 종목 (비상장 주식은 증권사 잔고에 단가가 나오지 않는다). 0원에 산 것으로 두면 평가금액이 모두 수익이 된다 → 적어 준 것 → 앱이 알던 것 → 모르면 그날의 시세. soft = 앱이 알던 것도 전에 시세로 넣어 둔 것 (다시 묻는다)
      if (qty > 0 && !(avg > 0)) {
        const app = job.known ? job.known(k.key) : { avg: cur.avg, chain }, last = [...app.chain].reverse().find(a => a.t.type === 'adjust'), had = c.s.avg > 1 ? c.s.avg : app.avg > 1 ? app.avg : 0, soft = !!last && !!last.t.guess && !last.t.start && nearNum(last.t.price, had);
        if (!(c.s.avg > 1) || soft) {
          const told = answers.avg.get(k.key), ref = priceOn(job.hist, k, x.day) || unlOn(job.hist, k, x.day) || x.check.now || 0;
          avg = (told && told.avg) || had || ref;
          blind = !(told && told.avg > 0) && (!had || soft);
          if (!had || soft) res.noAvg.push({ k, qty, day: x.day, value: avg, ref, answer: !blind, held: true });
        }
      }
      // 늘어난 만큼은 요즘 산 것이므로 그 몫의 환율은 그날의 환율로 섞는다
      const today = us ? ctx.fxOn(x.day) || usdkrw : 0, had = c.s.avg * c.s.qty, extra = avg * qty - had, mixed = c.s.fx && qty > c.s.qty && extra > 0 ? (had * c.s.fx + extra * today) / (avg * qty) : c.s.fx;
      const state = { qty, avg: avg || c.s.avg, fx: fx || mixed || today }, more = { typed: x.check.typed, seen: k.file.length > 0 || chain.length > 0 };
      if (same && !blind && !(qty > 0 && avg > 0 && Math.abs(c.s.avg / avg - 1) > AVG_GAP)) { note('ok', { ...c.s }, x.day, more); continue; }
      note(same ? 'avg' : 'balance', state, x.day, more).t = fix(state, x.day, 'end', x.check.typed ? '증권사 앱에서 확인한 수량' : '증권사 잔고 파일', { firm: true, ...(blind && { guess: 1 }) });
    }
  }
  redo(line.length);
  for (const h of hands) res.hand.push(h.done || { k, e: h.a.e, id: h.a.id, day: h.a.e.date, now: { qty: h.a.t.qty, avg: h.a.t.price, fx: h.a.t.avgFx || 0 }, odd: true });
  if (!changed && !k.checks.some(x => x.asof >= job.today) && fits(old.endGap)) setPos(c, applyGap(c.s, old.endGap));
  bare(job.today, 'end', [...lead, ...out]);
  const need = total(c.lacks, l => l.need);
  if (need > QTY_EPS) { plan.short.add(k.key); res.warns.push({ k, how: 'short', need: cleanQty(need) }); }

  seat([...lead, ...out], rank);
  // 실현손익: 파일의 매도는 새로 계산하고, 남겨 둔 앱 기록의 매도는 매입 원가가 달라진 것만
  for (const x of out) if (x.t.type === 'sell') {
    const now = basis.get(x.t), was = x.src && old.basis.get(x.src);
    if (x.isNew || !(was && nearNum(was.avg, now.avg) && nearNum(was.fx, now.fx))) { x.t.realized = realizedOf(now, x.t); setCost(x.t, now); }
  }
  const booked = (e, t) => t.type === 'sell' && inBooks(tradeDay(e, t), k.acct);
  for (const { e, t } of [...lead, ...out]) if (booked(e, t) && t.realized) tally(plan, k.acct, tradeDay(e, t), t.realized);
  // (확정한 금액에 이미 들어 있다고 표시해 둔 매도도 파일의 매도로 바뀌므로 그 몫을 뺀다)
  for (const { e, t } of chain) if (booked(e, t)) { const won = t.realized || (t.noPnl && k.drop.has(t) ? realizedOf(old.basis.get(t), { ...t, noPnl: false }) : 0); if (won) tally(plan, k.acct, tradeDay(e, t), -won); }
  Object.assign(k, { before: cur, after: c.s, open, avgFrom: from, sure, says });
  plan.positions.push({ key: k.key, acct: k.acct, ticker: k.ticker, market: k.market, name: k.name, before: cur, after: c.s, typed, anchor: null, effectChanged: true });
}
// 계산 순서(기록 id, 거래마다 seq)를 이어 붙인 순서와 맞춘다. 파일의 거래와 '수량 맞춤'은 제자리에 두고, 순서가 어긋난 앱 기록에만 seq를 붙인다
function seat(all, rank) {
  const firm = x => x.isNew || x.pin;
  let last = 0;
  all.forEach((x, i) => {
    const prev = all[i - 1], n = naturalAt(x), next = firm(x) ? null : all.slice(i + 1).find(firm), cap = next ? naturalAt(next) : Infinity;
    if (prev && prev.e === x.e && !prev.t.seq && !x.t.seq) return;   // 한 기록 안에서는 적힌 순서
    if (n > last && n < cap) { last = n; return; }
    if (x.t.market === 'US' && x.t.type !== 'adjust' && x.t.eve === undefined) x.t.eve = onEve(x.e, x.t);   // 저장한 때로 짐작하던 장의 날짜가 바뀌지 않게
    const near = cap - 1000 + i % 900;
    last = n >= cap && near > last ? near : last + 1;
    x.t.seq = String(last);
  });
  // 한 기록에 든 같은 종목의 거래가 계산한 순서대로 적히게
  for (const list of groupBy(all.filter(x => x.isNew && rank.has(x.t)), x => x.e).values()) { const r = list.map(x => rank.get(x.t)).sort((a, b) => a - b); list.forEach((x, i) => rank.set(x.t, r[i])); }
}

// 그날 판 것을 어느 해의 실현손익에 세는지 (앱이 아는 첫해보다, 기준일을 정한 계좌는 기준일보다 앞이면 세지 않는다)
const inBooks = (day, acct) => canFrom() ? bookOf(day, acct) !== NO_BOOK : yearOf(day) >= (yearHistory.length ? yearHistory[0].year : openYear());
// 금년(또는 정산한 해)의 실현손익: 손으로 넣어 둔 금액이 기록의 합계와 다르면 어느 쪽으로 할지 고르게 한다
function chooseRealized(res, job) {
  const { plan } = res, { answers } = job, open = openYear(), bookId = (day, acct) => { const Y = bookOf(day, acct); return acct + '|' + (Y ? Y.year : open); };
  const sums = log => { const m = new Map(); for (const e of log) for (const t of (e.trades || [])) if (t.type === 'sell' && t.realized && inBooks(tradeDay(e, t), t.acct || '')) { const id = bookId(tradeDay(e, t), t.acct || ''); m.set(id, (m.get(id) || 0) + t.realized); } return m; };
  const was = sums(journalLog), now = sums(plan.log), books = new Set([...Object.keys(plan.realized).map(a => a + '|' + open), ...Object.entries(plan.closed).flatMap(([y, s]) => Object.keys(s).map(a => a + '|' + y))]);
  for (const g of res.groups) for (const x of g.events) if (x.kind === 'sell' && inBooks(x.day, g.acct)) books.add(bookId(x.day, g.acct));
  for (const id of books) {
    const cut = id.lastIndexOf('|'), acct = id.slice(0, cut), year = +id.slice(cut + 1), Y = yearHistory.find(y => y.year === year);
    if (Y && Y.skipped) continue;
    const held = Y ? ((Y.accts || []).find(a => a.name === acct) || {}).realized || 0 : (yearAccounts.find(a => (a.name || '') === acct) || {}).realized || 0;
    const box = Y ? plan.closed[year] || (plan.closed[year] = {}) : plan.realized, diff = Math.round(box[acct] || 0), sum = Math.round(now.get(id) || 0);
    // 파일이 이 계좌의 그해 거래를 처음부터 끝까지 담았는지 (한 해의 일부만 담았으면, 직접 적어 둔 금액에는 바뀐 만큼만 더한다)
    const mine = res.groups.filter(g => g.acct === acct && g.ranges.length), kinds = new Set([...pf, ...journalLog.flatMap(e => e.trades || [])].filter(s => (s.acct || '') === acct && s.ticker).map(clsOf));
    const whole = mine.length > 0 && mine.every(g => g.ranges[0][0] <= addDay(appStart(acct, Y), 10) && g.ranges[g.ranges.length - 1][1] >= (Y ? `${year}-12-20` : addDay(job.today, -12)) && !g.only && g.sides.size > 1) && [...kinds].every(c => mine.some(g => g.cls === c));
    const typed = Math.abs(held - Math.round(was.get(id) || 0)) > 1, pick = answers.real.get(id) || (!typed || whole ? 'file' : 'diff');
    const to = pick === 'file' ? sum : pick === 'keep' ? held : held + diff;
    if (to !== held) box[acct] = to - held; else delete box[acct];
    res.real.push({ id, acct, year, settled: !!Y, was: held, sum, diff, typed, whole, pick, to });
  }
}

// ── 5. 종목 찾기 ──
// 코드가 적힌 줄은 그대로 쓰고, 이름만 적힌 줄은 전에 찾아 둔 것 → 앱에 있는 이름 → 네이버 검색 → AI → 직접 고르기 순서로 찾는다
const nameId = x => x.isin || 'n:' + normName(x.name);
const hasStock = x => !!(x.code || x.isin || x.name);
// 앱의 보유 종목과 기록에 있는 이름들. 같은 이름의 종목이 둘이면(GOOG, GOOGL) 이름으로는 정하지 않는다
function appNames() {
  const out = new Map();
  for (const s of [...journalLog.flatMap(e => e.trades || []), ...pf]) {
    if (!s.ticker || nameOnly(s)) continue;
    const id = 'n:' + normName(s.name), me = { ticker: canonTicker(s.ticker, s.market), market: s.market, name: s.name || s.ticker }, had = out.get(id);
    out.set(id, had !== undefined && (!had || had.ticker !== me.ticker || had.market !== me.market) ? null : me);
  }
  return out;
}
const fitsMoney = (x, s) => !x.cur || (x.cur === 'USD') === (s.market === 'US');
// → { ticker, market, name } 또는 null. names = 이름(또는 국제번호) → 종목
function stockFor(x, names) {
  if (x.market === 'X') return null;
  if (x.code) return { ticker: x.market === 'GOLD' ? 'GOLD' : canonTicker(x.code, x.market), market: x.market, name: x.market === 'GOLD' ? '금현물(XAU)' : x.name || x.code };
  const hit = names.get(nameId(x)) || names.get('n:' + normName(x.name));
  if (hit) return fitsMoney(x, hit) && (hit.market !== 'GOLD' || isGoldName(x.name)) ? hit : null;
  const code = x.cur !== 'USD' && unlistedOf({ market: 'MANUAL', name: x.name });   // 코드가 없어도 앱이 아는 비상장 주식 (두나무 등)
  return code ? { ticker: code, market: 'KR', name: x.name } : null;
}

// ── 6. 파일 → 계좌·시장별 조각 ──
// 국내와 해외, 금현물은 장이 열리는 날과 시각이 달라 따로 맞춘다. 표에 계좌 칸이 있고 여러 계좌가 섞여 있으면 계좌마다 나눈다
const acctNoIn = text => (String(text).match(/계좌(?:번호|명)?\s*[:：)]?\s*([\d*xX][\d*xX\- ]{4,18}[\d*xX])/) || [])[1] || '';
function partsOf(t, file, names) {
  const cap = captionOf(t.lay.before, file), col = colsOf(t.roles, 'acct')[0], shown = acctNoIn(t.lay.before.flat().join(' ')), out = [];
  // 계좌번호를 묶음의 첫 줄에만 적는 표도 있어, 표에 적힌 차례대로 이어 간다
  const nos = new Map();
  let last = shown;
  for (const r of t.lay.recs) {
    const v = isTotal(r.cells) || col === undefined ? '' : String(r.cells[col] ?? '').trim();
    last = v || (r.cells.some(c => /계좌/.test(c)) ? acctNoIn(r.cells.join(' ')) : '') || last;
    nos.set(r.at, last);
  }
  const no = x => nos.get(x.at) || shown;
  const rows = t.out.map(x => {
    const s = hasStock(x) ? stockFor(x.kind === 'div' ? { ...x, cur: '' } : x, names) : null;   // 미국 배당을 원화로 적은 표도 있다
    return { no: no(x), x: { ...x, ...(s || { ticker: '' }), market: s ? s.market : x.market, cls: !hasStock(x) ? '' : s ? clsOf(s) : x.market === 'X' ? 'X' : x.market || (x.cur ? (x.cur === 'USD' ? 'US' : x.cur === 'KRW' ? 'KR' : 'X') : '?') } };
  });
  // 어느 나라 종목인지 알 수 없는 이름은 같은 표의 다른 종목들을 따른다 (금현물은 이름으로 다 알아보므로 따르지 않는다)
  const most = [...groupBy(rows.filter(r => r.x.cls && !['?', 'GOLD', 'SILVER'].includes(r.x.cls)), r => r.x.cls)].sort((a, b) => b[1].length - a[1].length)[0], rest = most ? most[0] : t.lay.us ? 'US' : 'KR';
  for (const r of rows) if (r.x.cls === '?') r.x.cls = rest;
  // 종목 칸이 빈 배당도 버리지 않는다. 적요에 종목 이름이 함께 적혀 있으면 그 종목으로 본다
  for (const { x } of rows) if (!x.cls && (x.kind === 'div' || isDivTax(x))) {
    const s = [...names].filter(([id, s]) => s && ['KR', 'US'].includes(s.market) && id.length > 3 && id.startsWith('n:') && flat(x.word).includes(id.slice(2))).sort((a, b) => b[0].length - a[0].length).map(n => n[1])[0];
    Object.assign(x, s, { cls: s ? clsOf(s) : x.cur === 'USD' ? 'US' : x.cur === 'KRW' ? 'KR' : x.cur ? 'X' : rest });
  }
  for (const { x } of rows) if (!x.cur && (x.kind === 'div' || isDivTax(x))) x.cur = x.cls === 'US' ? 'USD' : 'KRW';
  for (const list of groupBy(rows.filter(r => r.x.cls), r => r.no + '|' + r.x.cls).values()) {
    const recs = list.map(r => r.x), base = { t, file, cls: recs[0].cls, no: list[0].no, broker: cap.broker, recs };
    if (t.type === 'balance') { out.push({ ...base, asof: cap.asof, soft: cap.soft }); continue; }
    if (!recs.some(x => isTrade(x) || isMove(x) || x.kind === 'div')) continue;
    // 날짜 칸의 뜻. 현금 입출금이나 예수금이 함께 있는 표(거래내역)는 대개 결제일로 적힌다
    out.push({ ...base, basis: t.basis, ledger: colsOf(t.roles, 'cash').length > 0 || t.out.some(x => /^cash|interest|fee/.test(x.kind)), from: cap.from, to: cap.to });
  }
  return out;
}

// ── 7. AI에게 칸의 뜻 묻기 ──
// 규칙으로 알아보지 못한 양식일 때만 부른다. 숫자는 언제나 파일에서 그대로 읽고, AI에는 '어느 칸이 무엇인지'만 묻는다.
// 제목과 예시 몇 줄만 보내며, 계좌번호와 이름처럼 개인을 알 수 있는 글자는 모두 가린다 (아래 PLAIN에 있는 말만 그대로 보낸다)
const PLAIN = /(현금|신용|융자|담보|대출|상환|매수|매도|정정|취소|체결|주문|확인|접수|완료|거부|입고|출고|입금|출금|입출|이체|대체|타사|당사|배당|분배|주식|이자|이용료|예탁금|예수금|수수료|세금|거래세|농특세|소득세|주민세|원천징수|환급|환전|외화|원화|달러|해외|국내|미국|나스닥|뉴욕|아멕스|거래소|코스피|코스닥|코넥스|장내|장외|시간외|정규장|프리마켓|애프터마켓|보통|지정가|시장가|공모|청약|유상|무상|증자|감자|분할|병합|합병|교환|전환|권리|단수주|액면|상장폐지|결제|정산|채권|펀드|금현물|보관료|기타|일반|종합|위탁|취득|처분|인수|양도|양수|반환|지급|납부|납입|만기|재투자|청산|배정|소각|전입|전출|해지|신규|거래|매매|잔고|평가|합계|소계|buy|sell|bought|sold|dividend|deposit|withdrawal|withdraw|fee|tax|interest|transfer|split|usd|krw|nasdaq|nyse|amex|kospi|kosdaq|hts|mts|[()[\]{}\-_/·.,:+%*&~\s]+)/gi;
const MASK = s => `(글자 ${String(s).length}자)`;
function veil(v) {
  const s = String(v).trim();
  if (!s) return '';
  if (/\d{4,}|\d[\d\-*xX ]{5,}\d/.test(s)) return '(번호)';
  if (/^[A-Z]{1,5}$/.test(s)) return '(영문 대문자)';   // 종목코드일 수도, 사람 이름일 수도 있다
  const parts = s.split(PLAIN);
  if (parts.length < 2) return MASK(s);
  return parts.map((x, i) => i % 2 ? x : x.replace(/[^\d\s]/g, '○')).join('').slice(0, 40);
}
// 칸 제목: 번호와 사람 이름처럼 보이는 말, '고객명' 바로 옆의 모르는 말, 제목에 쓰이지 않는 영문을 가린다
const WORD_EN = /^(tr|trade|trades|traded|order|orders|exec|executed|execution|settle|settled|settlement|date|time|day|qty|quantity|shares?|units?|vol|volume|price|avg|average|amt|amount|gross|net|total|sum|fees?|commission|cm|charges?|tax|taxes|tx|side|type|kind|class|action|b\/?s|buy|sell|bought|sold|symbol|ticker|code|isin|cusip|sedol|name|security|stock|item|itm|product|description|desc|details?|currency|cur|ccy|fx|rate|exchange|market|mkt|balance|bal|position|holdings?|cost|basis|value|val|profit|loss|pnl|p\/?l|p&l|gain|unrealized|realized|return|yield|dividends?|interest|account|acct|no|num|number|id|ref|reference|remarks?|notes?|memo|status|state|local|foreign|domestic|usd|krw|us|kr|dt|bk|exe|px|proceeds|principal|open|close|last|current|and|of|the|in|per|for|to|from)$/i;
function veilHead(names, i) {
  const h = String(names[i] || '');
  if (h && i && roleOf(names[i - 1]) === 'who' && !roleOf(h)) return MASK(h);
  const odd = w => nameLike(w) || /^[가-힣]{2,4}님/.test(w) || (/^[a-z]{2,}$/i.test(w) && !WORD_EN.test(w) && !roleOf(w));
  return h.split(/([\s()[\]{}<>,:;·|/]+)/).map((w, n) => n % 2 ? w : /\d{4,}/.test(w) ? '(번호)' : odd(w) ? MASK(w) : w).join('').slice(0, 40);
}
// 큰 수는 앞 세 자리만 남긴다 (칸의 뜻을 아는 데는 충분하고, 계좌번호나 전화번호가 숫자 칸에 섞여 있어도 드러나지 않는다)
const rough = n => { const u = Math.abs(n) < 1e4 ? 1e-4 : 10 ** (Math.floor(Math.log10(Math.abs(n))) - 2); return String(+(Math.round(n / u) * u).toFixed(4)); };
const MONEY = /^(krw|usd|jpy|hkd|cny|eur|gbp|vnd|twd|sgd|aud|cad|chf|us\$|\$|₩|원화?|달러|미국달러)$/i;
// 종목코드로 보이는지. 영문만 적힌 것은 종목코드 칸이거나 앱에 있는 종목일 때만
const codeLike = v => { const s = String(v).trim(), one = stockOf([s], ''); return one.isin || (one.code && /\d/.test(s)) ? 'num' : one.code && s === s.toUpperCase() ? 'abc' : ''; };
// 예시 한 칸. col = { role, fixed: 모든 줄이 같은지, coded: 종목코드가 여럿 적힌 칸인지 }, known = 앱에 이미 있는 종목의 이름이나 코드인지
function sample(v, { role, fixed, coded }, known) {
  if (v === '' || v === undefined || v === null) return '';
  const s = String(v).trim(), n = num(v), like = codeLike(v);
  if (['acct', 'who'].includes(role)) return n !== null || /\d{4}/.test(s) ? '(번호)' : MASK(s);
  if (like && !fixed && (role === 'code' || (like === 'num' && coded) || known(s))) return s;
  const day = typeof v === 'string' || (v > 19900000 && v < 21000000) ? dayOf(v) : '', time = typeof v === 'string' && /:\d\d/.test(v) ? timeOf(v) : '';
  if (day || time) return [day, time].filter(Boolean).join(' ');   // 날짜와 함께 적힌 다른 글자는 보내지 않는다
  if (n !== null) return Number.isInteger(n) && (Math.abs(n) >= 1e9 || /^0\d{5,}/.test(s) || (fixed && Math.abs(n) >= 1e5)) ? '(번호)' : rough(n);
  return MONEY.test(s) ? s : role === 'name' ? '(종목 이름)' : known(s) ? s : veil(s);
}
// → { ask: 보낼 내용, back: 가린 글자 → 원래 글자들 }
function question(t, names) {
  const { lay } = t, codes = new Set([...names.values()].filter(Boolean).map(s => s.ticker)), known = s => names.has('n:' + normName(s)) || codes.has(String(s).toUpperCase()), rich = r => r.cells.filter(v => v !== '').length, seen = new Set(), rows = [];
  const list = lay.recs.filter(r => !isTotal(r.cells) && r.cells.filter(v => v !== '' && num(v) !== null).length > 1);
  // 채워진 칸이 서로 다른 줄부터 고른다
  for (const r of [...list].sort((a, b) => rich(b) - rich(a))) { const shape = r.cells.map(v => v === '' ? 0 : num(v) !== null ? 1 : 2).join(''); if (!seen.has(shape) && seen.size < 4) { seen.add(shape); rows.push(r); } }
  for (const r of list) if (rows.length < 6 && !rows.includes(r)) rows.push(r);
  rows.sort((a, b) => a.at - b.at);
  const back = new Map(), hide = w => { const v = veil(w); back.set(flat(v), [...new Set([...(back.get(flat(v)) || []), w])]); return v; };
  const columns = lay.names.map((head, i) => {
    const role = roleOf(head), all = [...new Set(list.map(r => String(r.cells[i] ?? '')).filter(Boolean))], fixed = all.length === 1 || list.length < 3, coded = all.filter(codeLike).length > Math.max(2, all.length * 0.8 - 1);
    const few = list.length > 4 && all.length > 1 && all.length <= 12 && !['acct', 'who', 'name', 'code'].includes(role) && all.every(v => !dayOf(v) && (num(v) === null || /^\d{1,2}$/.test(v)));
    return { i, head: veilHead(lay.names, i), cells: rows.map(r => sample(r.cells[i], { role, fixed, coded }, known)), ...(few && { values: all.map(v => num(v) !== null || known(v) || MONEY.test(v) ? v : hide(v)) }) };
  }).filter(c => c.head || c.cells.some(Boolean));
  const words = [...new Set(t.out.filter(x => x.kind === '?' && x.qty > 0).map(x => x.word))].slice(0, 40).map(hide);
  return { ask: { mode: 'table', columns, words, names: [] }, back };
}
async function callAI(body) {
  const r = await within(fetch('/api/parse-trades', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }), 60000);
  if (!r) throw fail('AI가 1분 안에 답하지 않았습니다');
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw fail(d.detail || d.error || `AI 응답 오류 (${r.status})`);
  return d;
}
const ROLE_IDS = new Set([...HEADS.map(h => h[0]), 'x']), KIND_IDS = ['buy', 'sell', 'in', 'out', 'corp', 'offer', 'div', 'interest', 'fx', 'cashin', 'cashout', 'fee', 'etc'];
// AI의 답 → 양식. 정해진 말이 아니면 버리고, 날짜 칸이 체결일인지 결제일인지는 앱이 시세로 다시 가린다
function learn(ans, lay, back) {
  const cols = {}, words = {}, list = v => Array.isArray(v) ? v : [];
  for (const c of list(ans.columns)) if (c && lay.names[c.index] !== undefined && ROLE_IDS.has(c.role)) cols[c.index] = c.role;
  const days = Object.keys(cols).filter(i => ['tday', 'date'].includes(cols[i]));
  for (const i in cols) if ((cols[i] === 'tday' || (cols[i] === 'sday' && !days.length)) && roleOf(lay.names[i]) !== cols[i]) cols[i] = 'date';
  for (const w of list(ans.words)) if (w && KIND_IDS.includes(w.kind)) { const mine = back.get(flat(w.word)) || [w.word]; if (mine.length === 1) words[flat(mine[0])] = w.kind; }   // 가린 뒤에 같아진 말들은 어느 것인지 몰라 쓰지 않는다
  return { cols, words, ...(['trades', 'balance'].includes(ans.type) && { type: ans.type }) };
}
// 모르는 표를 AI에게 물어 다시 읽는다. 답을 넣어 읽은 것이 정말로 더 잘 맞을 때만 쓴다 (검산은 doubts가 한다)
async function askTable(t, table, forms, names) {
  if (!t.lay || t.lay.recs.length < 1) return t;
  const { ask, back } = question(t, names), form = learn(await callAI(ask), t.lay, back), sig = signature(t.lay.names);
  const next = { ...understand(table, { ...forms, [sig]: form }), byAI: true }, good = next.type && (!t.type || doubts(next).length < doubts(t).length || next.score > t.score * 1.02);
  return good ? { ...next, sig, form } : { ...t, sig, tried: true };
}

// ── 8. 종목 찾기: 이름만 적힌 종목 ──
// 국내는 네이버 검색에서 이름이 똑같은 것만, 미국은 AI가 알려 준 티커의 그날 종가가 거래 단가와 비슷할 때만 쓴다. 나머지는 사용자가 고른다
const unknownStocks = (tables, names) => {
  const out = new Map();
  for (const t of tables) for (const x of t.out) {
    // 사고판 줄과 입출고, 잔고의 종목만 찾는다 (이체한 줄의 이름 칸에는 사람 이름이 적혀 있을 수 있다)
    if (!hasStock(x) || x.market === 'X' || !(x.qty > 0) || !(t.type === 'balance' || isTrade(x) || isMove(x)) || stockFor(x, names)) continue;
    const id = nameId(x), had = out.get(id) || { id, name: x.name || x.isin, isin: x.isin, cur: x.cur || (t.lay.us ? 'USD' : 'KRW'), free: !x.cur && !t.lay.us, n: 0, seen: [] };   // free = 어느 나라 돈인지 적혀 있지 않다
    had.n++;
    if (x.day && x.price > 0 && isTrade(x)) had.seen.push({ day: x.day, price: x.price }); else if (x.now > 0) had.seen.push({ day: '', price: x.now });
    out.set(id, had);
  }
  return [...out.values()];
};
// 그 종목의 종가와 단가가 비슷한지 (날짜 칸이 결제일일 수 있어 며칠 앞까지 본다)
function fitsPrice(seen, h) {
  const hist = { 'x:x': h || {} }, x = { ticker: 'x', market: 'x' }, days = Object.keys((h && h.closes) || {}).sort();
  if (!days.length || !seen.length) return false;
  const near = ({ day, price }) => { const upto = day ? days.filter(d => d <= day).slice(-4) : days.slice(-1); return upto.some(d => Math.abs(closeAt(hist, x, d) / price - 1) < 0.2); };
  return seen.filter(near).length >= seen.length * 0.7;
}
// asked = 이미 찾아 본 이름들 (다시 묻지 않는다)
async function findStocks(tables, names, say, asked = new Set()) {
  const need = unknownStocks(tables, names).filter(x => !asked.has(x.id)), found = new Map();
  if (!need.length) return found;
  for (const x of need) asked.add(x.id);
  say('종목을 찾고 있습니다');
  const kr = need.filter(x => x.cur !== 'USD'), us = need.filter(x => x.cur === 'USD');
  for (let i = 0; i < kr.length; i += 6) await Promise.all(kr.slice(i, i + 6).map(async x => { const hit = await resolveKrCode(x.name); if (hit && hit.exact) found.set(x.id, { ticker: hit.code, market: 'KR', name: hit.name }); }));
  // 이름이 그대로 티커인 것 (AAPL)
  const guess = new Map(us.filter(x => /^[A-Z]{1,5}$/.test(x.name)).map(x => [x.id, { ticker: x.name, market: 'US', name: x.name }]));
  const rest = us.filter(x => !guess.has(x.id));
  if (rest.length) {
    say('종목 이름으로 티커를 찾고 있습니다 (AI)');
    try {
      const d = await callAI({ mode: 'table', columns: [], words: [], names: rest.slice(0, 60).map(x => ({ name: x.name, cur: x.cur, ...(x.seen[0] || {}) })) });
      for (const n of Array.isArray(d.names) ? d.names : []) { const x = rest.find(r => flat(r.name) === flat(n.name)), tk = String(n.ticker || '').toUpperCase().trim(); if (x && n.market === 'US' && /^[A-Z]{1,5}([.-][A-Z]{1,2})?$/.test(tk)) guess.set(x.id, { ticker: tk.replace('-', '.'), market: 'US', name: x.name, byAI: true }); }
    } catch(e) {}
  }
  if (guess.size) {
    const hist = await histOf([...guess.values()], [...us.flatMap(x => x.seen.map(s => s.day)).filter(Boolean)].sort()[0]);
    for (const x of us) { const g = guess.get(x.id); if (g && fitsPrice(x.seen, hist[g.ticker + ':US'])) found.set(x.id, g); }
  }
  return found;
}
// 첫 거래 3주 앞부터의 종가와 환율. 장이 열린 날을 알아야 하므로 삼성전자와 애플, 금 ETF는 언제나 함께 받는다
const histOf = (items, from) => fetchCloses(+addDay(from || localDay(), -45).slice(0, 4) - (addDay(from || localDay(), -45).slice(5) < '12-10' ? 1 : 0), [{ ticker: '005930', market: 'KR' }, { ticker: '411060', market: 'KR' }, { ticker: 'AAPL', market: 'US' }, ...items]);

// ── 8-1. 배당금 ──
// 파일에 적힌 실제 입금액(세금을 뺀 금액)을 앱의 배당 목록과 하나씩 짝짓는다. 앱이 공시로 계산해 둔 것은 실제 금액과 날짜로 바꾸고, 없던 것은 넣는다.
// 사람이 직접 넣거나 고치거나 뺀 것이 파일과 다르면 그대로 두고 보여 주기만 한다
const isBack = x => x.kind === 'div' && /취소|착오|오류정정/.test(x.word), isDiv = x => x.kind === 'div' && !isBack(x), isDivTax = x => x.kind === 'fee' && /배당|분배|dividend|원천|현지세|소득세|주민세/i.test(x.word) && !/환급|반환|환불|취소|이자/.test(x.word);   // 배당에서 뗀 세금을 따로 적은 줄
const idOfDiv = x => x.ticker ? stockId(x) : x.name ? 'n:' + normName(x.name) : '';
// 파일 한 조각의 배당 → [{ day, id, x: 첫 줄, net, gross(모르면 0), usd: 달러인지, fx }]. 같은 날 같은 종목은 더한다
function divRows(p) {
  const rows = p.recs.filter(x => isDiv(x) && x.net > 0).map(x => ({ x, net: x.net, gross: x.gross || 0, off: 0 }));
  // 취소된 배당은 원래 줄과 함께 뺀다
  for (const c of p.recs.filter(x => isBack(x) && x.net > 0)) {
    const r = rows.filter(r => r.x.cur === c.cur && r.x.day <= c.day && daysApart(r.x.day, c.day) <= 40 && (!idOfDiv(c) || idOfDiv(c) === idOfDiv(r.x)) && Math.abs(r.net / c.net - 1) < 0.2).sort((a, b) => Math.abs(a.net - c.net) - Math.abs(b.net - c.net) || (a.x.day < b.x.day ? 1 : -1))[0];
    if (r) rows.splice(rows.indexOf(r), 1);
  }
  for (const c of p.recs.filter(x => isDivTax(x) && x.net > 0)) {
    // 종목이 적혀 있지 않은 세금 줄은 세율(15.4%, 미국 15%)이 가장 가까운 배당의 것으로 본다. '배당'이라고 적혀 있지 않으면 세율까지 맞아야 한다 (소득세 14%, 지방소득세는 그 10분의 1)
    const named = /배당|분배|dividend/i.test(c.word), k = /주민세|지방/.test(c.word) && !/소득세.*주민세/.test(c.word) ? 0.1 : 1, fits = r => { const v = c.net / r.x.net / k; return v > 0.09 && v < 0.24; };
    const mine = rows.filter(r => !(r.x.gross > r.x.net) && r.x.cur === c.cur && c.day >= r.x.day && daysApart(r.x.day, c.day) <= 3 && (!idOfDiv(c) || idOfDiv(c) === idOfDiv(r.x)) && (named ? r.off + c.net < r.x.net * 0.35 : fits(r)));
    const r = mine.sort((a, b) => Math.abs((a.off + c.net) / a.x.net - 0.154) - Math.abs((b.off + c.net) / b.x.net - 0.154))[0];
    if (r) { r.off += c.net; r.net = r.x.net - r.off; r.gross = r.x.net; }
  }
  // 통화가 적혀 있지 않은 미국 배당: 모두 100이 넘는 정수면 원화로 적힌 것이다 (달러에는 센트가 있다)
  const vague = rows.filter(r => r.x.cur === 'USD' && !r.x.told), whole = vague.length > 0 && vague.every(r => r.x.net % 1 === 0 && r.x.net >= 100), usd = x => x.cur === 'USD' && !x.won && !p.won && (x.told || !whole);
  return [...groupBy(rows, r => [r.x.day, idOfDiv(r.x) || r.x.at, usd(r.x)].join('|')).values()].map(l => ({ day: l[0].x.day, id: idOfDiv(l[0].x), x: l[0].x, net: total(l, r => r.net), gross: l.every(r => r.gross) ? total(l, r => r.gross) : 0, sure: l.every(r => r.x.sure), pre: l.every(r => r.x.pre), usd: usd(l[0].x), fx: l[0].x.fx || 0, no: noOf(p), file: p.file }));
}
// job = { parts: 쓰기로 한 거래 파일 조각들, rate: 날짜 → 환율, today, answers: Map(배당 id → 체크했는지), anew: 계좌 → 올해를 새로 만드는 중인지 (직접 적은 것보다 파일을 따른다), since: 계좌 → 올해 손익이 0에서 시작하는 날 }
// → { n: 파일의 배당 수, same, add, fix, days: 날짜만 고침, ask: 직접 넣거나 뺀 것과 다름, gone: 파일에 없음, none: 확인을 기다리던 것인데 파일에 없음, old, lost, list: 넣은 뒤의 배당 목록, sums, changed }
function planDivs({ parts, rate, today, answers, anew = () => false, since = appStart }) {
  const out = { n: 0, same: 0, add: [], fix: [], days: [], ask: [], gone: [], none: 0, old: 0, lost: 0 }, start0 = bookStarts().pop();
  // 어느 해의 손익에도 들지 않는 날. 기준일을 1월 1일보다 앞으로 정한 계좌는 그날부터 센다
  const isOld = (day, acct) => { const Y = yearHistory.find(Y => day <= yearEnd(Y.year)); return Y ? !!Y.skipped || day <= [yearEnd(Y.year - 1), appStart(acct, Y)].sort()[0] : day <= [start0, since(acct)].sort()[0]; };
  const known = groupBy([...pf, ...journalLog.flatMap(e => e.trades || [])].filter(s => s.ticker).map(s => ({ s, key: tradeKey(s) })), x => x.s.acct || ''), names = new Set([...known.values()].flat().map(k => normName(k.s.name)));

  // ① 파일의 배당. 겹친 파일에 함께 든 것은 한 번만 센다 (계좌번호가 다르면 더한다)
  const slots = new Map(), torn = new Set();   // torn = 읽지 못한 배당이 있는 조각
  for (const p of parts) {
    const bad = p.recs.filter(x => isDiv(x) && !(x.net > 0)).length;
    out.lost += bad;
    if (bad) torn.add(p);
    for (const d of divRows(p)) {
      const key = [homeOf(p), d.day, d.id || d.net, d.usd].join('|'), list = slots.get(key) || slots.set(key, []).get(key), had = list.find(o => !otherAcct(o.no, d.no));
      if (!had) list.push({ ...d, acct: homeOf(p) }); else if (d.net > had.net) Object.assign(had, d);
    }
  }
  // 같은 배당을 한 파일은 달러로, 다른 파일은 원화로 적거나(3% 안쪽) 한쪽에만 종목 이름을 적은 것도 한 번만 센다
  const rows = [], heads = [...slots.values()].map(l => l[0]), wonOf1 = d => d.net * (d.usd ? d.fx || rate(d.day) : 1), twin = d => heads.some(o => o !== d && o.file !== d.file && o.acct === d.acct && o.day === d.day && (d.id ? o.id === d.id && o.usd && !d.usd : o.id) && Math.abs(wonOf1(o) / wonOf1(d) - 1) < (o.usd === d.usd ? 1e-4 : 0.03));
  for (const list of [...slots.values()].filter(l => !twin(l[0]))) {
    const [{ day, acct, x, usd, fx: own }] = list, fx = usd ? own || rate(day) : 1, sure = list.every(d => d.sure);
    let net = total(list, d => d.net), gross = list.every(d => d.gross) ? total(list, d => d.gross) : 0;
    if (list.every(d => d.pre)) { gross = net; net = usd ? Math.round(net * 85) / 100 : netDividend('KR', 1, net, taxFree(acct)); }   // '세전' 금액만 적힌 표
    if (day > today) continue;
    if (isOld(day, acct)) { out.old++; continue; }
    if (!(fx > 0)) { out.lost++; continue; }
    const s = x.ticker ? appStock(acct, x, known) : null;
    rows.push({ date: day, acct, memo: s ? s.name : x.name || '', sid: s ? stockId(s) : '', net: usd ? Math.round(net * 100) / 100 : Math.round(net), gross, sure, usd, fx });
  }
  out.n = rows.length;
  out.bare = rows.filter(r => !r.sure && !r.gross).length;   // 세금이 적혀 있지 않은 배당

  // ② 앱의 배당과 짝짓기: 같은 종목이고 날짜가 가까운 것. 종목을 모르면 금액이 거의 같은 것
  const won = r => Math.round(r.net * r.fx), all = [...dividends, ...divOff];
  const gapOf = (r, d) => {
    const gap = Math.abs(dayGap(d.date, r.date)) + (d.off === 'no' ? 0.5 : 0), sid = String(d.src || '').split('|')[0], name = normName(d.memo), mine = normName(r.memo), off = Math.abs(d.amount - won(r)) / won(r);
    if ((d.acct || '') !== r.acct && (d.acct || d.per)) return null;
    if (gap > (d.guess ? 45.5 : 12.5)) return null;
    if (sid && r.sid) return sid === r.sid ? gap : null;
    if (name && mine && (name === mine || name === normName(r.sid.split(':')[0]))) return gap;
    if (name && mine && (name.includes(mine) || mine.includes(name)) && off <= 0.2) return 100 + gap;
    if (name && r.sid && names.has(name)) return null;   // 다른 종목의 배당이다
    return off <= 0.03 ? 200 + gap : null;
  };
  const pair = new Map(), taken = new Set();
  for (const { r, d } of rows.flatMap(r => all.map(d => ({ r, d, gap: gapOf(r, d) }))).filter(p => p.gap !== null).sort((a, b) => a.gap - b.gap)) if (!pair.has(r) && !taken.has(d)) { pair.set(r, d); taken.add(d); }

  // ③ 어떻게 바꿀지
  const swap = new Map(), fresh = [], picked = (d, base) => answers.has(d.id) ? answers.get(d.id) : base;
  const made = (r, d = {}) => {
    const { auto, guess, per, qty, free, news, was, wasDate, unsure, alt, why, off, usd, fx, gross, amount, ...rest } = d;
    return { ...rest, id: d.id || newDivId(), date: r.date, acct: r.acct, amount: won(r), memo: d.memo || r.memo, ...(r.usd && { usd: r.net, fx: r.fx }), ...(r.gross > 0 && { gross: Math.round(r.gross * r.fx) }), file: 1 };
  };
  for (const r of rows) {
    const d = pair.get(r);
    if (!d) { fresh.push(made(r)); out.add.push({ r, amount: won(r) }); continue; }
    // 달러끼리, 아니면 원화로 견준다
    const both = r.usd && d.usd > 0, tol = both ? 0.015 : r.usd || d.usd ? won(r) * 0.01 : 1.01, near = (a, b) => Math.abs(a - b) <= tol, mine = both ? d.usd : d.amount, full = !d.per ? 0 : both ? Math.round(d.qty * d.per * 100) / 100 : grossOf(d), v = both ? r.net : won(r);
    let same = near(v, mine);
    // 앱이 계산한 세전 금액과 같으면 세금을 떼기 전 금액만 적힌 파일이고, 세금을 뺀 것이 앱의 금액보다 그만큼 적으면 이미 뺀 금액에서 또 뺀 것이다
    // 입금액 칸이 따로 있으면(sure) 그 금액이 맞다. 미국 배당은 어느 계좌든 15%를 떼므로 세금이 적혀 있지 않으면 세전 금액이다
    if (!same && full && !r.gross && near(v, full) && (r.usd || !r.sure)) same = true;
    else if (!same && r.gross && !r.sure && !near(mine, full) && near(both ? r.gross : r.gross * r.fx, mine)) same = true;
    const hand = !d.auto && !d.file && !d.off, moved = d.date !== r.date;
    if (same && hand) { out.same++; continue; }
    if (hand || d.off === 'no') { const on = picked(d, anew(r.acct)); out.ask.push({ d, r, on, amount: won(r) }); if (on) swap.set(d, made(r, d)); continue; }
    if (!same) { swap.set(d, made(r, d)); (d.off ? out.add : out.fix).push({ d, r, amount: won(r) }); continue; }
    // 금액이 같으면 계산에 쓴 수량과 주당 배당금을 남긴다. 달러는 날짜가 바뀌면 그날의 환율로 다시 바꾼다
    const { auto, guess, news, was, wasDate, unsure, alt, why, off, ...rest } = d, fx = both && moved ? r.fx : d.fx, next = { ...rest, date: r.date, ...(d.usd && { fx, amount: Math.round(d.usd * fx) }), file: 1 };
    if (off) { swap.set(d, next); out.add.push({ d, r, amount: next.amount }); continue; }
    if (moved) out.days.push({ d, r, amount: next.amount }); else out.same++;
    if (moved || !d.file) swap.set(d, next);
  }

  // ④ 배당까지 담은 파일인데 그 기간의 앱 배당이 없는 것
  // 국내와 해외 배당을 다른 화면에 적는 증권사도 있으므로, 같은 나라의 배당이 든 양식만 그런 파일로 본다. 읽지 못한 배당이 있으면 없다고 말할 수 없다
  const formOf = p => signature(p.t.lay.names) + '|' + p.cls, forms = new Set(parts.filter(p => p.recs.some(isDiv)).map(formOf));
  const spanOf = p => {
    const days = p.t.out.map(x => x.day).sort(), got = p.saved && p.saved < today ? p.saved : today, end = p.to || days[days.length - 1];
    return { acct: homeOf(p), cls: p.cls, from: p.from || days[0], to: end < got ? end : got };
  };
  const within = (d, spans, slack = 0) => { const cls = d.src ? (d.src.split('|')[0].endsWith(':US') ? 'US' : 'KR') : d.usd ? 'US' : 'KR'; return spans.some(l => l.acct === (d.acct || '') && l.cls === cls && d.date >= addDay(l.from, d.guess && slack ? 30 : 0) && d.date <= addDay(l.to, -slack)); };
  const ledgers = parts.filter(p => !torn.has(p) && forms.has(formOf(p)) && p.t.out.some(x => ['div', 'cashin', 'cashout', 'interest', 'fx', 'fee', 'cash'].includes(x.kind))).map(spanOf), hush = [];
  for (const d of [...dividends, ...divOff.filter(d => d.off === 'ask' || (d.off === 'gone' && d.auto))]) {
    if (taken.has(d) || d.file || !within(d, ledgers, d.guess ? 30 : d.auto ? 7 : 0)) continue;
    if (d.off === 'gone') { hush.push(d); continue; }
    if (d.off) { out.none++; swap.set(d, offDiv(d)); continue; }
    const keep = picked(d, !d.auto && (!anew(d.acct || '') || !!unlistedOf({ market: 'MANUAL', name: d.memo || '' })));   // 비상장 주식의 배당은 증권사 파일에 없다
    out.gone.push({ d, keep });
    if (!keep) swap.set(d, d.src && !d.link ? offDiv(d) : null);
  }

  out.list = [...all.map(d => swap.has(d) ? swap.get(d) : d).filter(Boolean), ...fresh];
  out.changed = swap.size + fresh.length > 0;
  // 기록이 바뀌어 빠져 있던 것이 파일에도 없으면, 파일의 거래를 넣으면서 되살아나지 않게 한다 (화면에는 달라지는 것이 없다)
  if (hush.length) out.list = out.list.map(d => { if (!hush.includes(d)) return d; const { auto, ...rest } = d; return rest; });
  out.quiet = hush.length > 0;
  out.left = rows.length || out.lost ? 0 : divTotal(dividends.filter(d => within(d, parts.map(spanOf))));   // 파일에 배당이 한 건도 없을 때, 그 기간에 앱에 있는 배당금
  const live = out.list.filter(d => !d.off), sum = (list, year) => divTotal(list.filter(d => yearOf(d.date) === year));
  out.sums = [...new Set([...rows, ...out.gone.map(g => g.d)].map(d => yearOf(d.date)))].sort().map(year => ({ year, was: sum(dividends, year), now: sum(live, year) }));
  return out;
}
// ── 8-1. 금현물에 잘못 들어간 미국 금 빼기 ──
// 예전에는 미국에서 산 금('금 ETF(SPDR)' 같은 이름)을 금현물로 읽어 넣었다. 금현물은 1g에 몇만 원이 넘으므로, 단가가 1만 원도 안 되는 금현물 기록은 달러로 적힌 미국 거래다
const isMixed = t => t.market === 'GOLD' && t.price > 0 && t.price < 10000 && (t.type !== 'adjust' || !!t.start);
// 앱의 상태를 잠시 바꿔 놓고 계산한다
function onState(state, work) {
  const real = { pf, journalLog, yearAccounts };
  try { ({ pf, journalLog, yearAccounts } = state); checkCache = null; return work(); } finally { ({ pf, journalLog, yearAccounts } = real); checkCache = null; }
}
// 그 기록들을 지우면 앱이 어떻게 되는지 계산만 한다 (하나씩 지우는 것과 같은 셈). 없으면 null
function mixedGold({ hist, year }) {
  const list = journalLog.flatMap(e => (e.trades || []).filter(isMixed).map(t => ({ e, t })));
  if (!list.length) return null;
  const out = { list, keys: new Map(), realized: {}, closed: {}, sets: new Map(), lost: false }, y0 = yearEnd(year - 1), sum = (o, more) => { for (const [a, v] of Object.entries(more)) o[a] = (o[a] || 0) + v; };
  const state = { pf: pf.map(s => ({ ...s })), journalLog, yearAccounts: yearAccounts.map(a => ({ ...a })) }, acctNow = acct => yearAccounts.find(a => (a.name || '') === acct);
  for (const { t } of list) if (!out.keys.has(tradeKey(t))) {
    const key = tradeKey(t), chain = chainFor(key, journalLog), first = chain.find(x => x.t.start && !isMixed(x.t));
    // 파일로 한 해를 새로 만들 때 섞였으면 지금 수량은 맞고 시작 잔고가 틀렸다. 진짜 금현물 파일도 넣은 적이 있으면 시작 잔고가 맞다
    out.keys.set(key, { acct: t.acct || '', name: (holdingsOf(key)[0] || {}).name || '금현물(XAU)', before: heldState(key), start: first && !chain.some(x => x.e.file && x.t.type !== 'adjust' && !isMixed(x.t)) ? first : null });
  }
  const step = (log, id) => {
    checkCache = null;
    const p = planJournalChange(log, id);
    journalLog = p.log;
    for (const x of p.positions) {
      const mine = pf.filter(s => tradeKey(s) === x.key), [card] = mine;
      pf = pf.filter(s => !mine.includes(s) || (s === card && x.after.qty > 0));
      if (!(x.after.qty > 0)) continue;
      if (card) Object.assign(card, { qty: cleanQty(x.after.qty), avg: x.after.avg }); else pf.push({ id: newPosId(), market: x.market, ticker: x.ticker, name: x.name, acct: x.acct, qty: cleanQty(x.after.qty), avg: x.after.avg });
    }
    sum(out.realized, p.realized);
    for (const [a, v] of Object.entries(p.realized)) if (acctNow(a)) acctNow(a).realized = (acctNow(a).realized || 0) + v;
    for (const [y, sums] of Object.entries(p.closed)) sum(out.closed[y] || (out.closed[y] = {}), sums);
  };
  onState(state, () => {
    for (const id of new Set(list.map(x => x.e.id))) step(journalLog.flatMap(e => {
      if (e.id !== id) return [e];
      const trades = e.trades.filter(t => !isMixed(t));
      return trades.length || e.desc ? [{ ...e, trades, title: trades.length && e.title === generateJournalTitle(e.trades) ? generateJournalTitle(trades) : e.title }] : [];
    }), id);
    for (const [key, k] of out.keys) {
      const mine = list.filter(x => tradeKey(x.t) === key && x.t.type !== 'adjust').map(x => x.t), by = cleanQty(total(mine, t => t.type === 'buy' ? t.qty : -t.qty)), ya = acctNow(k.acct);
      if (k.start) {
        out.lost = true;
        // 잘못 들어간 매도를 채우려고 만든 시작 잔고이면 진짜 금은 없던 것이다
        const { e, t } = k.start, day = appStart(k.acct) < y0 ? appStart(k.acct) : y0, low = [...groupBy(list.filter(x => mine.includes(x.t)), x => x.e.date)].sort((a, b) => a[0] < b[0] ? -1 : 1).reduce((r, [, l]) => { r.sum += total(l, x => x.t.type === 'buy' ? x.t.qty : -x.t.qty); r.low = Math.min(r.low, r.sum); return r; }, { sum: 0, low: 0 }).low;
        const to = Math.abs(t.qty + low) < QTY_EPS ? 0 : Math.max(0, cleanQty(t.qty + by)), v = closeFor({ market: 'GOLD', ticker: 'GOLD', key }, { hist, day, rate: (closeOn((hist || {})['USDKRW:FX'], day) || {}).close || usdkrw, close: new Map(), old: null }).close || t.price, more = (to - t.qty) * v;
        // 시작 잔고의 평단도 달러 거래가 섞인 채로 거꾸로 푼 값이다. 섞이기 전의 평단에서 다시 푼다 (시세로 어림한 평단은 그대로 둔다)
        const rest = chainFor(key, journalLog).filter(x => x.t.type !== 'adjust' && !x.t.noEffect && x.e.date > e.date).map(x => ({ kind: x.t.type, qty: x.t.qty, price: x.t.price, fx: 0 })), s0 = to && !t.guess && solveAvg(to, rest, { ...k.before, fx: 0 });
        const mineToo = s => s.start && tradeKey(s) === key;
        step(journalLog.flatMap(x => x.id !== e.id ? [x] : x.trades.every(mineToo) && !to ? [] : [{ ...x, trades: x.trades.filter(s => to || !mineToo(s)).map(s => mineToo(s) ? { ...s, qty: to, ...(s0 && s0.avg > 10000 && { price: s0.avg }) } : s) }]), e.id);
        const now = heldState(key), flow = total(mine, s => (s.type === 'buy' ? 1 : -1) * s.price * s.qty), won = total(mine, s => s.type === 'sell' ? s.realized || 0 : 0);
        if (ya) out.sets.set(k.acct, Object.assign(ya, { yearEndEval: Math.max(0, Math.round((ya.yearEndEval || 0) + more)), yearEndPnl: Math.round((ya.yearEndPnl || 0) + more - flow - won + k.before.qty * k.before.avg - now.qty * now.avg) }));
      }
      k.after = heldState(key);
    }
    out.clean = { pf, journalLog, yearAccounts };
  });
  // 섞이기 바로 전으로 되돌릴 수 있는지
  const u = undoInfo();
  if (u && !u.redo && u.mark === dataMark()) try { out.undo = !JSON.parse(u.data.pf_journal || '[]').some(e => (e.trades || []).some(isMixed)) && u.label; } catch(e) {}
  return out;
}
// 뺀 상태에서 계산하고, 결과에 빼는 것까지 합친다
function withoutMixed(m, work) {
  if (!m) return work();
  const res = onState(m.clean, work), { plan } = res, had = new Map(plan.positions.map(p => [p.key, p])), whole = new Set(res.anew ? res.anew.accts.map(a => a.acct) : []);   // whole = 금액을 통째로 새로 정하는 계좌
  for (const [key, k] of m.keys) {
    if (had.has(key)) had.get(key).before = k.before;
    else plan.positions.push({ key, acct: k.acct, ticker: 'GOLD', market: 'GOLD', name: k.name, before: k.before, after: k.after, typed: null, anchor: null, effectChanged: true });
  }
  for (const [a, v] of Object.entries(m.realized)) if (!whole.has(a)) plan.realized[a] = (plan.realized[a] || 0) + v;
  for (const [y, sums] of Object.entries(m.closed)) { const all = (plan.closed || (plan.closed = {}))[y] || (plan.closed[y] = {}); for (const [a, v] of Object.entries(sums)) all[a] = (all[a] || 0) + v; }
  for (const r of res.real) if (!r.settled && m.realized[r.acct]) r.was -= m.realized[r.acct];
  m.save = () => { for (const [a, v] of m.sets) if (!whole.has(a)) Object.assign(yearAcct(a), { yearEndEval: v.yearEndEval, yearEndPnl: v.yearEndPnl }); };
  return res;
}
// 잘못 들어간 금을 빼고 파일의 배당금으로 맞춘 뒤의 계좌별 손익
function rowsLeft() {
  const was = dividends;
  dividends = F.divs.list.filter(d => !d.off);
  try { return F.mixed ? onState(F.mixed.clean, () => yearNow().rows) : yearNow().rows; } finally { dividends = was; }
}
const mixedNote = m => `금현물에 잘못 들어가 있던 미국 금 거래 ${m.list.filter(x => x.t.type !== 'adjust').length || m.list.length}건을 뺐습니다`;
function mixedView() {
  const m = F.mixed;
  if (!m) return '';
  const n = m.list.filter(x => x.t.type !== 'adjust').length || m.list.length, moved = [...m.keys].filter(([, k]) => Math.abs(k.before.qty - k.after.qty) > QTY_EPS).map(([, k]) => `'${esc(acctName(k.acct || BARE))}' 금현물 ${fmtQty(k.before.qty, 'GOLD')} → ${fmtQty(k.after.qty, 'GOLD')}`).join('<br>');
  const what = '예전에 앱이 미국에서 산 금(GLD 같은 종목)을 금현물로 잘못 읽어 넣은 기록입니다.', gold = m.lost && !F.parts.some(p => p.cls === 'GOLD' && isUsed(p)) ? '<br>그때 앱에 적혀 있던 올해 금현물 기록이 함께 지워졌습니다. <b>금현물 거래내역 파일</b>도 더하시면 바로잡힙니다.' : '';
  if (m.undo) return warnCard(`금현물에 잘못 들어간 미국 금 거래가 ${n}건 있습니다`, `${what}<br>'${esc(m.undo)}' 하기 전으로 되돌린 뒤 다시 계산하면, 그때 바뀐 금현물 기록까지 원래대로 돌아옵니다.`, btn('되돌리고 다시 계산하기', 'unmix', '', '', true));
  return warnCard(`금현물에 잘못 들어간 미국 금 거래 ${n}건을 뺍니다`, `${what}${moved ? '<br>' + moved : ''}${gold}`, '');
}
// ── 8-2. 올해를 파일로 새로 만들기 ──
// 파일이 있는 계좌·시장은 앱의 기록을 쓰지 않는다. 작년 말 잔고를 '시작 잔고' 기록 하나로 적고, 거기서부터 파일의 거래를 잇는다 (잇는 일은 planFiles가 한다).
// 작년 말 잔고는 그 무렵의 잔고 파일에서, 없으면 지금 잔고에서 올해 거래를 거꾸로 빼서 구한다. 잔고 파일이 하나도 없으면 파일의 첫 거래 앞에는 가진 주식이 없던 계좌로 보고(judge),
// 그 전부터 있던 흔적이 있을 때만 지금 앱의 수량에서 거꾸로 뺀다.
// 계좌마다 기준일(from)을 정할 수 있다: 1월 1일이 아니면 그 전날(g.y0)의 잔고에서 시작해 그 뒤의 거래를 모두 센다. 지난해 10월 뒤에 처음 거래한 계좌는 첫 거래일부터 센다
// 금년 손익 = 지금 평가금액 + 판 금액 − 산 금액 + 배당금 − 작년 말 평가금액이므로, 산 가격(평단)을 몰라도 맞는다. 평단은 증권사의 '실현손익'과 견줄 때만 쓰인다
const SPLITS = [1.5, 2, 3, 4, 5, 6, 7, 8, 10, 12, 15, 20, 25, 30, 40, 50, 100];
// 두 가격(수량)의 비율이 주식 분할 때문인지: 1 = 같은 값, 2나 0.1 같은 값 = 분할(병합), 0 = 알 수 없음
function splitOf(v) {
  if (v > 0.7 && v < 1.4) return 1;
  const r = v > 1 ? v : 1 / v, n = SPLITS.find(n => Math.abs(r / n - 1) < 0.07);
  return !n ? 0 : v > 1 ? n : 1 / n;
}
// 거래 하나를 지난 뒤의 수량·평단·환율. by = 늘어난 수량
const stepOn = (s, x) => x.kind === 'buy' ? mergeStates(s, { qty: x.qty, avg: x.price, fx: x.fx }) : { ...s, qty: Math.max(0, cleanQty(s.qty + x.by)), ...(x.kind === 'move' && !x.out && s.qty > 0 && s.qty + x.by > 0 && { avg: s.avg * s.qty / (s.qty + x.by) }) };
// 종목 k의 그날 수량에 곱할 배수: 종가(그 뒤의 분할에 맞춘 값)를 그때의 가격으로 되돌린다.
// 이미 분할 뒤의 수량으로 세고 있으면 (잔고나 거래가 처음부터 그렇게 적혀 있거나, 넣지 않기로 한 분할) 되돌리지 않는다
const splitUp = (hist, k, day) => sinceSplit(hist, k, day) / (k.cuts || []).reduce((n, s) => s.at > day && (s.skip || (s.on ? s.day <= day : !s.soon)) ? n * s.ratio : n, 1);
const TAIL_DAYS = 4;   // 결제일로 조회한 파일에는 늘 마지막 며칠의 거래가 없다
const isStart = (y0, day) => day >= addDay(y0, -20) && day <= addDay(y0, 45);   // 작년 말 잔고로 볼 수 있는 날
// 앱에 정해 둔 계좌의 기준일과, 그 계좌의 손익이 0에서 시작하는 날. 예전 화면을 열어 둔 채 이 파일만 새로 받은 창은 기준일을 모른다
const canFrom = () => typeof fromOf === 'function', appFrom = acct => canFrom() ? fromOf(acct) : '', appStart = (acct, Y) => canFrom() ? startIn(acct, Y) : Y ? yearEnd(Y.year - 1) : bookStarts().pop();
const lastFall = year => `${year - 1}-10-01`;   // 이날부터 지난해 말 사이에 처음 거래한 계좌는 첫 거래일부터 센다
// 배당만 적힌 조각이 그 기간에 사고판 것이 없었다는 근거가 되는지. 키움은 해외 배당이 국내 계좌로 들어와 국내 파일에 섞인다. 그 조각을 '그 기간의 해외 거래를 다 담은 파일'로 보면
// 빠진 해외 파일을 알아채지 못하고 앱의 기록까지 지운다 → side로 적어 두고 배당만 쓴다: 같은 표나 같은 양식의 표에 다른 시장의 거래만 있거나, 이 계좌의 거래는 다른 양식에 있거나, 앱에는 그 기간의 거래가 적혀 있다
// (그 계좌의 거래내역 칸에 직접 넣은 파일(whole)이면 앱에 적힌 거래만 본다. 없으면 한 해 동안 가지고만 있던 계좌다)
function markSides(parts, y0) {
  const sig = p => signature(p.t.lay.names), kin = (a, b) => a.t === b.t || sig(a) === sig(b), busy = parts.filter(p => p.events.length);
  for (const p of parts) {
    p.side = !p.events.length && !p.range && !p.whole;
    if (p.events.length || p.side) continue;
    const mine = q => q.cls === p.cls && homeOf(q) === homeOf(p), near = busy.filter(q => kin(p, q)), [from, to] = p.range || [addDay(y0, 1), '9999'];
    p.side = !(p.whole ? busy : near).some(mine) && ((!p.whole && (near.length > 0 || busy.some(mine))) || journalLog.some(e => (e.trades || []).some(t => t.ticker && t.type !== 'adjust' && (t.acct || '') === homeOf(p) && clsOf(t) === p.cls && sessionDay(e, t) >= from && sessionDay(e, t) <= to)));
  }
}

// job = planFiles의 것 + { year: 새로 만들 해 }. answers에는 close(종목 → 시작하는 날의 종가), quiet(올해 거래가 없었다고 답한 계좌), zero(계좌|시장 → 첫 거래 앞에는 주식이 없었는지), from(계좌 → 기준일, '' = 1월 1일)이 더 있다
function planAnew(job) {
  const { year, today, hist, answers } = job, Y0 = yearEnd(year - 1), real = { pf, journalLog, journalBaseline }, rateAt = day => rateOn(job, day) || usdkrw;
  const byDay = (a, b) => a.day < b.day ? -1 : a.day > b.day ? 1 : 0, dayIn = (e, t) => t.type === 'adjust' ? e.date : sessionDay(e, t);

  // ① 파일을 계좌·시장별로 모은다. 배당만 적힌 파일로는 거래가 없었다고 볼 수 없다
  markSides(job.parts.filter(p => isUsed(p) && p.cls !== 'X'), Y0);
  const all = [...groupBy([...job.parts, ...job.balances].filter(x => isUsed(x) && x.cls !== 'X' && !x.side), x => homeOf(x) + '|' + x.cls)].map(([id, list]) => {
    const g = { id, acct: homeOf(list[0]), cls: list[0].cls, parts: list.filter(x => x.t && (x.events.length || x.ledger || x.whole)), bals: list.filter(x => !x.t).sort((a, b) => a.asof < b.asof ? -1 : 1), keys: new Map(), holes: [] }, cal = job.cal[g.cls === 'US' ? 'US' : 'KR'];
    const to = p => reachOf(p, cal, today);
    g.cal = cal;
    g.end = g.parts.map(to).sort().pop() || today;
    g.tail = tailOf(g.end, cal, g.cls === 'US', today);   // 파일이 끝난 뒤에 열린 장들
    g.stated = g.parts.length > 0 && g.parts.every(p => p.from && p.to);
    g.spans = g.stated ? g.parts.map(p => [p.range ? p.range[0] : backOf(p, cal, p.from), to(p)]).sort((a, b) => a[0] < b[0] ? -1 : 1) : [];
    g.events = mergeEvents(g.parts.filter(p => p.events.length));
    g.first = (g.events[0] || {}).day || '';
    return g;
  }), byId = new Map(all.map(g => [g.id, g]));
  // y0 뒤로 파일이 담지 않은 기간. 조회기간이 적혀 있지 않은 파일은 그해 1월 1일부터 담은 것으로 보고, 그보다 앞은 첫 거래부터만 믿는다 (quiet = 화면에 알리지 않는다)
  const gapsOf = (g, y0) => {
    const out = [], head = g.first && [addDay(g.first, -1), Y0].sort()[0];
    if (!g.stated) return head > y0 ? [{ g, from: addDay(y0, 1), to: head, quiet: true }] : [];
    g.spans.reduce((end, r) => { const last = g.cal.before(r[0]); if (last > end && g.cal.back(last, 0) > end) out.push({ g, from: addDay(end, 1), to: last }); return end > r[1] ? end : r[1]; }, y0);
    return out;
  };
  const inGaps = (g, gaps) => day => day > g.end || gaps.some(h => day >= h.from && day <= h.to);   // 파일이 담지 않은 날: 앱의 기록을 쓴다

  // 코드 없이 이름으로 넣어 둔 종목은 파일에 적힌 같은 이름의 종목으로 본다. 파일에 나오지 않는 비상장 종목은 이 파일의 것이 아니므로 그대로 둔다
  const codes = new Map(all.flatMap(g => [...g.parts.flatMap(p => p.recs), ...g.bals.flatMap(b => b.rows)].filter(r => r.ticker && r.name).flatMap(r => { const s = { ticker: canonTicker(r.ticker, r.market), market: r.market }, un = r.market === 'KR' && unlistedOf(r); return [[g.id + '|' + normName(r.name), s], ...(un ? [[g.id + '|#' + un, s]] : [])]; })));
  const codeOf = t => { const at = (t.acct || '') + '|' + clsOf(t) + '|'; return (nameOnly(t) || t.market === 'MANUAL') && (codes.get(at + normName(t.name || t.ticker)) || codes.get(at + '#' + (unlistedOf(t) || '-'))); };   // '비상장 (두나무)'처럼 적어 둔 것도 파일의 두나무다
  const groupOf = t => { const g = t.ticker && byId.get((t.acct || '') + '|' + clsOf(t)); return g && (t.market !== 'MANUAL' || codeOf(t)) ? g : null; };
  const idOf = t => { const s = { acct: t.acct || '', ticker: canonTicker(t.ticker, t.market), market: t.market, ...codeOf(t) }; return { ...s, key: tradeKey(s), name: t.name || t.ticker }; };
  const names = new Map(), old = new Map();   // old = 앱의 기록 (종목마다, 적은 차례대로)
  for (const s of [...journalLog.flatMap(e => e.trades || []), ...pf]) if (groupOf(s) && s.name && s.name !== s.ticker) names.set(idOf(s).key, s.name);
  for (const chain of chainsOf(journalLog).values()) if (groupOf(chain[0].t)) { const { key } = idOf(chain[0].t); old.set(key, [...(old.get(key) || []), ...chain]); }
  const cur = new Map(), cards = new Map();   // 지금 앱의 수량과 종목 카드
  for (const s of pf) if (groupOf(s)) { const { key } = idOf(s); if (!cards.has(key)) cards.set(key, s); cur.set(key, mergeStates(cur.get(key) || ZERO_POS, stateOf(s))); }
  const now = key => cur.get(key) || ZERO_POS, isAway = key => { const s = job.away && (cards.get(key) || ((old.get(key) || [])[0] || {}).t); return !!s && job.away(s.acct || '', idOf(s).ticker); };   // isAway = 다른 계좌에 이미 적혀 있는 비상장 주식
  // 앱이 알고 있던 시작하는 날(y0)의 수량과 평단. day = 그 수량을 앱에 넣은 날 (모르면 그 뒤 첫 기록의 날)
  const then = (key, y0) => {
    const chain = old.get(key) || [], x = chain.find(({ e, t }) => dayIn(e, t) > y0 && hasSnap(t)), made0 = chain.find(({ t }) => t.start), card = cards.get(key), made = card ? Number((String(card.id).match(/^r?(\d{13})/) || [])[1]) || 0 : 0;
    const at = x ? dayIn(x.e, x.t) : '', born = made > 1e12 ? localDay(new Date(made)) : '';
    return { ...(x ? snapOf(x.t) : now(key)), day: born && (!at || born <= at) ? born : at, start: made0 && made0.t };
  };
  const same = (a, b) => Math.abs(a - b) < QTY_EPS, byOf = t => t.type === 'buy' ? t.qty : -t.qty, cutOf = (g, b, n) => b.asof > today || (!n && b.asof >= today) ? '9999-12-31' : g.cal.back(b.asof, n);
  // 종목마다 y0 뒤의 드나듦 (파일이 담지 않은 날은 앱의 기록으로)
  const flowsOf = (g, y0) => {
    const kept = inGaps(g, gapsOf(g, y0)), own = [...old].flatMap(([key, chain]) => chain.filter(({ e, t }) => groupOf(t) === g && t.type !== 'adjust' && dayIn(e, t) > y0 && kept(dayIn(e, t))).map(({ e, t }) => ({ key, day: dayIn(e, t), by: byOf(t) })));
    return groupBy([...g.events.map(x => ({ key: idOf({ ...x, acct: g.acct }).key, day: x.day, by: flowOf(x) })), ...own].sort(byDay), x => x.key);
  };
  // 잔고 파일이 없는 계좌·시장: 파일의 첫 거래 앞에는 가진 주식이 없었다고 볼 수 있는지.
  //   short = 산 것보다 더 판 종목 (한둘은 파일에 안 나오는 입고일 수 있다), held = 앱에는 그 전부터 가지고 있던 것으로 적혀 있는데 파일에는 그만큼 산 기록이 없는 종목
  const judge = (g, y0) => {
    const flows = flowsOf(g, y0), sum = (key, day) => cleanQty(total((flows.get(key) || []).filter(x => x.day <= day), x => x.by));
    const short = [...flows].filter(([, l]) => { let q = 0; return [...groupBy(l, x => x.day).values()].some(d => (q += total(d, x => x.by)) < -QTY_EPS); }).map(x => x[0]);
    const held = [...new Set([...cur.keys(), ...old.keys()])].filter(key => {
      if (isAway(key)) return false;
      const app = groupOf((old.get(key) || [])[0] ? old.get(key)[0].t : cards.get(key)) === g && then(key, y0);
      if (!app) return false;
      const was = !(job.guess || []).includes(key) && (old.get(key) || []).find(({ t }) => t.start && t.qty > QTY_EPS);   // 전에 파일로 만들 때 넣어 둔 시작 잔고
      if (was) return sum(key, was.e.date) < was.t.qty / 2;
      if (!(app.qty > QTY_EPS)) {   // 올해 앱에 처음 적어 지금도 가진 종목인데, 그 한 달 뒤까지도 파일에는 산 적이 없다 (전부터 가지고 있던 것을 늦게 적은 것. 달을 잘못 적은 것은 아니다)
        const x = (old.get(key) || []).find(({ e, t }) => dayIn(e, t) > y0);
        return !!x && x.t.type !== 'sell' && now(key).qty > QTY_EPS && !(flows.get(key) || []).some(f => f.by > 0 && f.day <= addDay(dayIn(x.e, x.t), 35));
      }
      // 앱에 적은 날까지 파일에서 산 것이 그 수량의 절반을 넘으면 앱의 수량이 조금 틀린 것이다. y0 뒤에 적은 수량이면 그때까지 파일에 산 것이 전혀 없어야 한다
      const day = app.day || today, got = Math.max(sum(key, addDay(day, -1)), sum(key, day), sum(key, y0));
      return got < app.qty / 2 && (!app.day || day <= y0 || !(got > QTY_EPS));
    });
    const named = key => names.get(key) || (g.events.find(x => idOf({ ...x, acct: g.acct }).key === key) || {}).name || key.split('|').pop();
    return { short: short.map(named), held: held.map(named), ok: !held.length && short.length * 10 <= flows.size };
  };
  const looks = new Map(), look = (g, y0) => { const id = g.id + y0; if (!looks.has(id)) looks.set(id, judge(g, y0)); return looks.get(id); };
  // y0에 이 계좌·시장에 가진 주식이 없었는지: 직접 답한 것 → 지금 잔고에서 거꾸로 뺀 것 (열에 하나쯤은 빠진 거래로 본다) → 파일의 거래와 앱의 기록
  const emptyAt = (g, y0) => {
    if (answers.zero.has(g.id)) return answers.zero.get(g.id);
    if (!g.bals.length) return look(g, y0).ok;
    const b = g.bals[g.bals.length - 1], flows = flowsOf(g, y0), rows = new Map(b.rows.map(r => [idOf({ ...r, acct: g.acct }).key, r.qty])), keys = [...new Set([...rows.keys(), ...flows.keys()])];
    return g.parts.length > 0 && [0, 1, 2, 3].some(n => { const c = cutOf(g, b, n); return keys.filter(key => !same(rows.get(key) || 0, total((flows.get(key) || []).filter(x => x.day <= c), x => x.by))).length * 10 <= keys.length; });
  };
  // 파일이 없는 시장과 비상장 종목은 앱의 기록으로 센다
  const helds = new Map(), restAt = (acct, y0) => { if (!helds.has(y0)) helds.set(y0, [...heldAt(year - 1, rateAt(y0), y0).values()]); return helds.get(y0).filter(x => x.acct === acct && x.qty > 0 && !groupOf(x)); };

  // 계좌마다 어느 날부터 셀지: 고른 날 → 앱에 정해 둔 기준일 → 지난해 10월 뒤에 처음 거래한 계좌는 첫 거래일 → 1월 1일
  const base = new Map(), min = `${year - (yearHistory.length ? 0 : 1)}-01-01`, max = [today, yearEnd(year)].sort()[0], inRange = d => canFrom() && d >= min && d <= max;
  for (const [acct, gs] of groupBy(all, g => g.acct)) {
    const first = gs.map(g => g.first).filter(Boolean).sort()[0] || '', empty = () => gs.every(g => emptyAt(g, addDay(first, -1))) && !restAt(acct, addDay(first, -1)).some(x => !x.fresh), own = appFrom(acct);
    // 조회기간의 첫날에 바로 거래가 있으면 그 전부터 있던 계좌일 수 있다
    const began = first >= lastFall(year) && first <= Y0 && inRange(first) && (gs.every(g => !g.first || (g.stated && g.spans[0][0] <= addDay(first, -7))) || first <= `${year - 1}-12-20`) && !gs.some(g => g.bals.some(b => isStart(Y0, b.asof)));
    const jan = yearAccounts.some(a => (a.name || '') === acct && a.from === '');   // 전에 1월 1일로 정해 둔 계좌
    const pick = answers.from.has(acct) ? answers.from.get(acct) : inRange(own) ? own : began && !jan && empty() ? first : '', from = pick === `${year}-01-01` || !inRange(pick) ? '' : pick, y0 = from ? addDay(from, -1) : Y0;
    base.set(acct, { from, y0, rate: rateAt(y0), first: inRange(first) && empty() ? first : '' });   // first = 고를 수 있는 첫 거래일 (그 앞에는 주식이 없던 계좌만)
  }
  // 일지는 기준일과 상관없이 아는 데까지 담는다: 1월 1일의 잔고부터, 지난해 말에 시작한 계좌는 첫 거래부터 (g.y0 = 그 전날). 그래야 나중에 기준일을 바꾸어도 맞는다.
  // 기준일(base)은 손익을 세기 시작하는 날로만 쓴다
  for (const g of all) {
    const { y0: count } = base.get(g.acct), fresh = canFrom() && g.first >= lastFall(year) && g.first <= Y0 && (count < Y0 || !g.bals.some(b => isStart(Y0, b.asof))) && emptyAt(g, addDay(g.first, -1));
    const y0 = [count, fresh ? addDay(g.first, -1) : Y0].sort()[0], holes = gapsOf(g, y0);
    Object.assign(g, { y0, rate: rateAt(y0), holes, kept: inGaps(g, holes) });
  }
  // 그해를 담은 파일인지 (조회기간이 적혀 있으면 거래가 없어도 된다)
  const covers = (g, p) => p.events.some(x => x.day > g.y0) || (p.whole && !p.events.length) || !!(p.from && p.to && p.range && p.range[1] > addDay(g.y0, 30)) || (answers.from.has(g.acct) && p.events.length > 0 && g.first >= lastFall(year));
  const groups = all.filter(g => g.parts.some(p => covers(g, p)) || answers.quiet.has(g.id));
  for (const g of all) if (!groups.includes(g)) byId.delete(g.id);
  const out = { year, y0: Y0, base, min, max, waiting: all.filter(g => !groups.includes(g)), groups, dropped: [], kept: [], accts: [], noClose: [], more: [], thin: [], memos: [], mine: new Map() };
  if (!groups.length) return { anew: out, groups: [], same: 0, changes: [], gone: [], strays: [], asks: [], noAvg: [], checks: [], warns: [], real: [], odd: [], idle: [], hand: [], memos: new Set(), keys: new Map(), plan: { log: journalLog, positions: [], realized: {}, closed: {}, links: new Map() } };
  // ② 종목마다 올해의 드나듦을 모으고 작년 말 수량을 정한다
  const guessed = [];
  for (const g of groups) {
    const { cal, keys, y0, rate } = g, us = g.cls === 'US', fxOf = x => us ? rateOn(job, x.day) || x.fx || usdkrw : 0;
    const near = g.bals.filter(b => isStart(y0, b.asof)).sort((a, b) => daysApart(a.asof, y0) - daysApart(b.asof, y0))[0];
    const at = x => { const s = idOf({ ...x, acct: g.acct }); if (!keys.has(s.key)) keys.set(s.key, { ...s, g, cls: g.cls, name: names.get(s.key) || s.name, steps: [], row: null, cuts: [] }); return keys.get(s.key); };
    const keep = x => { out.kept.push(x); at(x.t).steps.push({ day: x.day, app: true, src: x, kind: x.t.type, qty: x.t.qty, by: byOf(x.t), price: x.t.price, fx: x.t.avgFx || fxOf(x) }); };
    const rowIn = (b, k) => b.rows.find(r => idOf({ ...r, acct: g.acct }).key === k.key), farPrice = (t, day) => { const now = closeAt(hist, idOf(t), day), was = priceOn(hist, idOf(t), addDay(day, -1)); return now > 0 && [now, was || now].every(c => Math.abs(Math.log(t.price / c)) > 0.1); };   // farPrice = 단가가 그날 시세와 크게 다르다
    const lead = g.stated ? g.spans[0][0] : (g.events[0] || { day: '9999' }).day;   // 파일이 담은 첫날
    // 앱에 없던 종목을 산 기록인지. 그 앞에 있는 것이 지난번에 파일로 새로 만들며 넣은 '시작 잔고'와 그때부터 수량에 세지 않는 기록뿐이어도 그렇다
    const none = (chain, t) => { const i = chain.findIndex(x => x.t === t); return t.type === 'buy' && ((hasSnap(t) ? !(snapOf(t).qty > QTY_EPS) : !i) || (i > 0 && chain.slice(0, i).every(x => x.t.start || x.t.noEffect))); };
    // 예전부터 가지고 있던 주식을 앱에 '매수'로 적어 둔 것은 그날의 거래가 아니다: 단가가 그날 시세와 크게 다르거나, 시작 잔고의 수량·평단과 같다
    const isOpening = ({ t, day }) => {
      if (t.type !== 'buy') return false;
      const row = near && rowIn(near, idOf(t));
      return farPrice(t, day) || !!(row && same(row.qty, t.qty) && (!(row.avg > 0) || Math.abs(t.price / row.avg - 1) < 0.03));
    };
    // 작년 말 잔고의 날짜까지 며칠 동안 앱에 적은 기록. 결제된 것만 센 잔고이면 그 거래를 더해야 한다 (체결한 것까지 센 잔고이면 아래에서 쓰이지 않는다)
    // 휴장일(국내 12월 31일)로 적은 것은 그 앞에 열린 장의 거래로 본다. held = 앱에 없던 종목을 산 기록 가운데 예전부터 가지고 있던 주식을 적어 둔 것 (잔고에 이미 들어 있다):
    // 그 며칠의 기록을 모두 더하면 잔고와 같거나, 처음 산 기록 하나가 잔고와 같거나, 단가가 그날 시세와 크게 다르다. 나머지는 그날의 진짜 거래다
    const eveOf = chain => {
      if (!near) return { list: [], held: new Set() };
      const far = cal.back(near.asof, us && g.parts.some(p => +p.lag === 3) ? 3 : 2), to = near.asof > y0 ? near.asof : y0;
      const list = chain.filter(({ e, t }) => groupOf(t) === g && t.type !== 'adjust' && !t.noEffect && dayIn(e, t) <= to).map(({ e, t }) => ({ t, day: cal.back(dayIn(e, t), 0) })).filter(({ day }) => day > far && day < lead);
      const first = list.find(({ t }) => none(chain, t)), row = first && rowIn(near, idOf(first.t)), qty = row ? row.qty : 0, whole = !!first && same(total(list, x => byOf(x.t)), qty);
      return { list, held: new Set(first ? list.filter(x => whole || (x === first && same(x.t.qty, qty)) || (x.t.type === 'buy' && farPrice(x.t, x.day))) : []) };
    };
    const filed = x => at(x).steps.push({ day: x.day, kind: isMove(x) ? 'move' : x.kind, corp: x.kind === 'corp', out: x.kind === 'out', qty: x.qty, by: flowOf(x), price: x.price || 0, fx: fxOf(x) });
    g.events.forEach(filed);
    for (const [key, chain] of old) { const eve = eveOf(chain); for (const { e, t } of chain) {
      const day = dayIn(e, t), x = eve.list.find(x => x.t === t);
      if (groupOf(t) !== g) continue;
      if (x && !eve.held.has(x) && x.day <= y0) at(t).steps.push({ day: x.day, app: true, kind: t.type, qty: t.qty, by: byOf(t), price: t.price, fx: t.avgFx || fxOf(x) });
      if (day <= y0) continue;
      // 기준일을 12월 31일로 정한 계좌: 그날로 적은 처음 주식은 산 것이 아니고, 휴장일로 적은 거래는 기준일 앞의 것이다
      if ((x && (eve.held.has(x) || x.day <= y0)) || (near && day < lead && none(chain, t) && isOpening({ t, day }))) { out.dropped.push({ e, t, g, day, held: true }); continue; }
      // 날짜만 다르게 적은 같은 거래. 2주 안에 값까지 같은 거래가 파일에 있는데 앱에는 그날 무렵에 적은 것이 없으면, 며칠 지나서 적으며 날짜를 고치지 않은 것이다
      const k = keys.get(key), alike = s => s.kind === t.type && Math.abs(s.qty - t.qty) < QTY_EPS && samePrice(t.price, s.price, t.market), noted = s => chain.some(o => o.t !== t && o.t.type === t.type && Math.abs(o.t.qty - t.qty) < QTY_EPS && daysApart(dayIn(o.e, o.t), s.day) <= NEAR_DAYS);
      const twin = k && t.type !== 'adjust' && k.steps.find(s => !s.app && alike(s) && (daysApart(s.day, day) <= NEAR_DAYS || (s.day < day && daysApart(s.day, day) <= 14 && !noted(s))));
      if (t.type === 'adjust' || !g.kept(day) || twin) out.dropped.push({ e, t, g, day, twin });
      else keep({ e, t, g, day });
    } }
    // 거래 파일에 잔고수량 칸이 있으면 올해 첫 거래 직전의 수량을 안다 (증권사 계좌 둘을 앱의 한 계좌로 모으는 것이면 쓸 수 없다)
    if (oneBook(g.parts)) for (const p of g.parts) for (const rows of groupBy(p.events.filter(x => x.day > y0 && x.left !== null && x.left !== undefined && signOf(x)), x => x.ticker).values()) {
      const x = [...rows].sort((a, b) => a.i - b.i)[0], k = at(x), day = rows.map(r => r.day).sort()[0], blank = p.events.some(e => e.ticker === x.ticker && e.day === day && signOf(e) && !rows.includes(e));
      if (!blank && !k.steps.some(s => !s.app && s.day > y0 && s.day < day)) k.left = cleanQty(x.left - flowOf(x));
    }
    // 첫 거래 앞에는 주식이 없던 계좌는 그 전날의 빈 잔고에서 시작한다
    g.zero = !near && (answers.zero.has(g.id) ? answers.zero.get(g.id) : !g.bals.length && look(g, y0).ok);
    g.from = near || g.zero ? 'start' : g.bals.length ? 'now' : 'app';
    if (g.from === 'app') g.look = look(g, y0);
    if (g.zero) g.holes = g.holes.filter(h => h.from > addDay(y0, 1) || out.kept.some(x => x.g === g && x.day <= h.to));   // 거래가 없던 기간은 알리지 않는다
    g.base = near || (g.zero && { asof: g.first && g.first <= y0 ? addDay(g.first, -1) : y0, rows: [] }) || g.bals[g.bals.length - 1] || { asof: '9999-12-31', rows: [...cur].filter(([key, s]) => s.qty > 0 && groupOf(cards.get(key)) === g && !isAway(key)).map(([key, s]) => ({ ...idOf(cards.get(key)), ...s })) };
    for (const r of g.base.rows) at(r).row = r;
    if (g.from !== 'start') for (const [key, v] of answers.now) { const k = keys.get(key); if (k) k.row = { ...k.row, qty: v.qty, avg: v.avg || (k.row || {}).avg || 0, fx: (k.row || {}).fx || 0, unsure: false }; }
    const span = (k, a, b) => k.steps.filter(s => s.day > a && s.day <= b), sumOf = (k, a, b) => total(span(k, a, b), s => s.by), cut = (b, n) => cutOf(g, b, g.zero && b === g.base ? 0 : n);
    const next = g.from === 'start' && g.bals.filter(b => b !== g.base && b.asof > g.base.asof).pop();
    const first = (k, n, qty = k.row ? k.row.qty : 0) => {
      const [c, q] = k.anchor || [cut(g.base, n), qty];
      if (k.cuts.length) { place(k, c, q); measure(k); }
      return cleanQty(q + (c < y0 ? sumOf(k, c, y0) : -sumOf(k, y0, c)));
    };
    // 시작할 때의 수량이 q이면 앱에 수량을 적은 날(모르면 첫 기록 전)의 수량과 맞는지
    const asApp = (k, q) => { const a = then(k.key, y0), d = a.day > y0 ? a.day : y0; return [addDay(d, -1), d].some(to => same(q + sumOf(k, y0, to), a.qty)); };
    // 작년 말 수량이 q이고 잔고가 m일 앞까지의 거래를 담았을 때 얼마나 맞는지
    const fine = (k, q, m) => q < k.need - QTY_EPS ? 0 : next ? +same(q + sumOf(k, y0, cut(next, m)), (rowIn(next, k) || { qty: 0 }).qty) : g.from === 'start' ? +same(q + k.sum, now(k.key).qty) : 1 + asApp(k, q);
    // 이 드나듦(날짜순)으로 하루 끝의 수량이 0 아래로 내려가지 않으려면 처음에 적어도 몇 주는 있어야 하는지
    const needOf = list => {
      let need = 0;
      for (const l of [...groupBy(list, s => s.day).values()].reverse()) {
        const s = l.find(s => s.auto);
        need = Math.max(0, need - total(l, s => s.auto ? 0 : s.by));
        if (s) need = isWhole(need) ? Math.ceil(need / s.auto.ratio - 1e-6) : need / s.auto.ratio;
      }
      return need;
    };
    const measure = k => {
      k.steps.sort((a, b) => byDay(a, b) || !!b.auto - !!a.auto);
      // 작년 말 잔고를 알면 앱에 적힌 매도 때문에 늘리지는 않는다. 앱에 적힌 매수는 센다 (파일에 없는 기간에 사서 나중에 판 것을 작년부터 가지고 있던 것으로 또 넣지 않게)
      const list = k.steps.filter(s => s.day > y0), filed = list.filter(s => !s.app);
      Object.assign(k, { need: cleanQty(g.from === 'start' && filed.length < list.length ? Math.min(needOf(list), needOf(filed)) : needOf(list)), sum: cleanQty(total(list, s => s.by)) });
    };
    // 시세 서버가 아는 분할 가운데 파일에 없는 것들(cuts). on = 넣을지, soon = 새 주식이 아직 안 들어왔을 수 있는 것, skip = 잔고 파일이 이미 분할 뒤의 수량으로 적혀 있는 것
    const cutsOf = k => {
      const own = g.from === 'start' && k.row && k.row.now > 0 && !k.row.avgWon && !k.row.won && [{ day: g.base.asof, price: k.row.now }];
      k.cuts = splitsOf(hist, k).filter(s => s.day > [y0, g.base.asof].sort()[0] && s.day <= today && countsQty(s.ratio, k.market)).map(s => {
        const id = k.key + '|' + s.day, soon = notYet(s, k.market, today), pick = answers.split && answers.split.get(id), skip = !!own && restated(hist, k, s, own);
        // 잔고는 분할 전의 것인데 거래는 처음부터 분할 뒤의 값으로 적은 파일: 첫 거래보다 앞에 넣는다
        const early = s.day > y0 && !skip && restated(hist, k, s, k.steps.filter(x => !x.app && !x.auto && x.price > 0 && x.kind !== 'move' && x.day > y0 && x.day < s.day));
        return { ...s, id, at: s.day, day: early ? addDay(y0, 1) : s.day, soon, skip, picked: pick !== undefined, on: !skip && (pick !== undefined ? pick : !soon) };
      });
      if (!k.cuts.length) return;
      // 거꾸로 셀 때의 출발점: 파일의 잔고수량 칸 → 분할을 모르고 있는 앱의 수량 (작년 말 수량에 앱의 거래만 더한 것이 지금 수량이다)
      if (g.from !== 'start' && k.left >= 0) k.anchor = [addDay(k.steps.filter(s => !s.app && s.day > y0).map(s => s.day).sort()[0], -1), k.left];
      else if (g.from === 'app' && !answers.now.has(k.key)) {
        const a = then(k.key, y0), mine = total((old.get(k.key) || []).filter(({ e, t }) => t.type !== 'adjust' && dayIn(e, t) > y0), x => byOf(x.t));
        if (same(a.qty + mine, now(k.key).qty)) k.anchor = [a.day > y0 ? addDay(a.day, -1) : y0, a.qty];
      }
    };
    // 하루(c)가 끝났을 때의 수량(q)에서 앞뒤로 이어 가며, 분할하는 날마다 그때 가진 수량으로 늘어날 수량을 정한다
    const place = (k, c, q) => {
      k.steps = k.steps.filter(s => !s.auto);
      const moves = k.steps.filter(s => s.kind === 'move'), on = k.cuts.filter(s => s.on), put = (s, by) => k.steps.push({ day: s.day, kind: 'move', corp: true, out: false, qty: Math.abs(by), by, price: 0, fx: 0, auto: s });
      let have = q, at = c;
      for (const s of on.filter(s => s.day > c)) {
        const eve = addDay(s.day, -1);
        have += sumOf(k, at, eve); at = eve;
        s.filed = inFile(moves, s, have, k.market);
        if (!s.filed) put(s, growBy(have, s.ratio));
      }
      have = q; at = c;
      for (const s of on.filter(s => s.day <= c).reverse()) {
        const eve = addDay(s.day, -1);
        have -= sumOf(k, eve, at); at = eve;
        s.filed = inFile(moves, s, have, k.market);
        if (s.filed) continue;
        const was = beforeSplit(have, s.ratio);
        put(s, cleanQty(have - was));
        have = was;
      }
    };
    // 넣을지 말지 분명하지 않은 분할은 지금 잔고(없으면 앱에 적힌 수량)와 이어지는 쪽으로 고른다
    const settleCuts = k => {
      const free = k.cuts.filter(s => !s.skip && !s.picked).slice(0, 4), was = free.map(s => s.on), n = 1 << free.length, bits = v => v ? (v & 1) + bits(v >> 1) : 0;
      const ok = () => { const q = first(k, best.n); return next ? [best.m, 0, 1, 2, 3].some(m => fine(k, q, m)) : g.from === 'start' ? same(q + k.sum, now(k.key).qty) : asApp(k, q); };
      if (!free.length || ok()) return;
      // 앱의 수량은 분할을 모르는 채로 남은 것일 수 있어, 넣지 않으려던 것을 넣을 근거로만 쓴다
      for (const pick of [...Array(n).keys()].slice(1).sort((a, b) => bits(a) - bits(b))) {
        if (g.from === 'start' && !next && was.some((on, i) => on && pick >> i & 1)) continue;
        free.forEach((s, i) => { s.on = was[i] !== !!(pick >> i & 1); });
        if (ok()) return;
      }
      free.forEach((s, i) => { s.on = was[i]; });
      first(k, best.n);
    };
    for (const k of keys.values()) {
      cutsOf(k);
      measure(k);
      // 똑같은 줄이 두 번 적힌 잔고: 하나만 세어야 거래와 이어지면 하나로 본다
      const { row } = k, one = row && row.unsure ? { ...row, qty: cleanQty(row.qty / row.rows) } : null;
      if (one && !fine(k, first(k, 0), 0) && fine(k, first(k, 0, one.qty), 0)) k.row = one;
      if (k.cuts.length) first(k, 0);
    }
    // 잔고가 며칠 앞까지의 거래를 담았는지: 결제된 것만 센 잔고이거나 한국 날짜로 적은 미국 잔고이면 기준일보다 앞이다. 그사이에 거래한 종목들이 가장 많이 맞는 쪽으로 정한다
    const moved = [...keys.values()].filter(k => span(k, cut(g.base, 3), cut(g.base, 0)).length || (next && span(k, cut(next, 3), cut(next, 0)).length));
    // 작년 말 잔고는 체결한 것까지 센 것(0일 앞), 한국 날짜로 적은 미국 잔고(1일), 결제된 것만 센 것(2일, 미국은 3일일 때도 있다) 가운데 하나다. 파일에 '결제잔고'처럼 적혀 있으면 그것을 따른다
    const start = g.from === 'start', picked = (start && answers.edge && answers.edge.get(g.id + '|' + g.base.asof)) || {}, paid = us && g.parts.some(p => +p.lag === 3) ? [2, 3] : [2];
    const lags = g.base.basis === 'T' ? (us ? [0, 1] : [0]) : g.base.basis === 'S' ? (us ? [1, ...paid] : paid) : us ? [0, 1, ...paid] : [0, ...paid], rare = w => start && !lags.includes(w.n);
    // 잔고에서 그 앞의 거래를 거꾸로 빼다가 0 아래로 내려가면, 그 거래는 아직 잔고에 들어 있지 않은 것이다
    const under = (k, n) => { let q = k.row ? k.row.qty : 0; return [...groupBy(k.steps.filter(s => !s.app && s.day <= cut(g.base, n)), s => s.day)].sort((a, b) => a[0] < b[0] ? 1 : -1).some(([, l]) => (q -= total(l, s => s.by)) < -QTY_EPS); };
    const ways = [0, 1, 2, 3].flatMap(n => [0, 1, 2, 3].map(m => {
      const w = { n, m, hit: 0, bad: 0, sig: '' };
      for (const k of moved) { const q = first(k, n); w.sig += q + '|'; w.hit += fine(k, q, m) + (start && k.left >= 0 && !k.cuts.length && same(q, k.left) ? 2 : 0); if (start && (q < k.need - QTY_EPS || under(k, n))) w.bad++; }
      return w;
    })).filter(w => !picked.ns || picked.ns.includes(w.n)).sort((a, b) => (next ? b.hit - b.bad - a.hit + a.bad : a.bad - b.bad || b.hit - a.hit) || rare(a) - rare(b) || a.n + a.m - b.n - b.m);
    let best = ways[0];
    // 지금 잔고에 마지막 며칠의 거래가 아직 들어 있지 않다고(결제된 것만 센 잔고) 보려면 근거가 있어야 한다. 파일에 있는 거래가 잔고에 없으면 한 종목으로도 알지만, 앱에만 적힌 기록이 잔고에 없는 것은
    // 그 기록이 틀린 것(두 번 적음, 다른 계좌에 적음)일 수도 있어 두 종목은 되어야 한다. 모자라면 넣어 주신 잔고를 믿는다
    const nb = next || (g.from === 'now' ? g.base : null), lagOf = w => next ? w.m : w.n, plain = us ? 1 : 0, say = answers.tail && answers.tail.get(g.id);
    if (nb && lagOf(best) > plain && say !== 'app' && nb.basis !== 'S') {
      const home = ways.find(w => lagOf(w) <= plain), [win, lose] = [[best, home], [home, best]].map(([a, b]) => moved.filter(k => fine(k, first(k, a.n), a.m) > fine(k, first(k, b.n), b.m)));
      if (home && (say === 'bal' || !(win.length > lose.length && (win.length - lose.length > 1 || win.some(k => span(k, cut(nb, lagOf(best)), cut(nb, plain)).some(s => !s.app)))))) best = home;
    }
    g.back = best.n;
    // 파일이 끝난 뒤의 앱 기록 가운데 빼야만 지금 잔고와 맞는 것은 넣지 않는다
    g.off = [];
    if (next && say !== 'app') for (const k of keys.values()) {
      const c = cut(next, best.m), list = k.cuts.length ? [] : out.kept.filter(x => x.g === g && x.day > g.end && x.day <= c && idOf(x.t).key === k.key), over = list.length ? cleanQty(first(k, best.n) + sumOf(k, y0, c) - (rowIn(next, k) || { qty: 0 }).qty) : 0;
      if (!over || list.length > 8) continue;
      const twice = x => list.some(o => o !== x && same(byOf(o.t), byOf(x.t))), order = [...list].sort((a, b) => twice(b) - twice(a));
      g.off.push(...([...order.map(x => [x]), ...order.flatMap((x, i) => order.slice(i + 1).map(o => [x, o])), list].find(l => same(total(l, x => byOf(x.t)), over)) || []));
    }
    if (g.off.length) {
      out.kept = out.kept.filter(x => !g.off.includes(x));
      out.dropped.push(...g.off.map(x => ({ ...x, off: true })));
      for (const k of keys.values()) if (k.steps.some(s => g.off.includes(s.src))) { k.steps = k.steps.filter(s => !g.off.includes(s.src)); measure(k); }
    }
    g.offCan = ways.length > 0 && lagOf(ways[0]) > lagOf(best);
    g.after = nb && lagOf(best) ? [...new Set([...keys.values()].flatMap(k => span(k, cut(nb, lagOf(best)), cut(nb, 0)).filter(s => !s.auto).map(s => s.day)))].sort() : [];   // 지금 잔고에 아직 들어 있지 않은 것으로 본 날들
    // 지금 잔고도 없고 앱의 수량으로도 가려지지 않으면(두 종목 넘게 한쪽만 맞아야 믿는다) 묻는다
    const open = start && !next ? ways.filter(w => !rare(w) && w.bad <= best.bad && best.hit - w.hit < 2) : [];
    if (open.some(w => w.sig !== best.sig)) g.edge = { ns: [...new Set(open.map(w => w.n))], not: picked.not || [], moved };
    if (next) next.lagged = best.m; else if (g.from === 'now') g.base.lagged = best.n;
    for (const k of keys.values()) if (k.cuts.length) settleCuts(k);
    // 결제일로 조회한 파일에는 마지막 며칠의 거래가 아직 없다. 앱에 적어 둔 그 거래를 넣어야만 잔고(없으면 앱의 수량)와 이어지면 앱의 기록을 쓴다
    // 조회기간이 적혀 있지 않은 파일 가운데 하나가 빠진 것 같은 기간(blanks)의 앱 기록은, 없어야 수량이 이어질 때만 지운다
    const lost = out.dropped.filter(x => x.g === g && !x.twin && !x.off && !x.held && x.t.type !== 'adjust' && !isOpening(x)), blanks = g.stated ? [] : blanksOf(g.parts, cal, { y0: near && near.rows.length ? y0 : '', end: g.end, app: lost.map(x => x.day) }).filter(b => !(answers.blank && answers.blank.has(g.id + b.from))), inBlank = day => blanks.some(b => day >= b.from && day <= b.to);
    // (같은 날 같은 쪽의 거래가 파일에 있으면, 여러 건을 하나로 합쳐 적은 것일 뿐 빠진 것이 아니다)
    const recent = cal.back(g.end, 3), gapped = groupBy(lost.filter(x => inBlank(x.day)), x => idOf(x.t).key), late = groupBy(lost.filter(x => x.day > recent && !inBlank(x.day) && !((keys.get(idOf(x.t).key) || {}).steps || []).some(s => !s.app && s.day === x.day && s.kind === x.t.type)), x => idOf(x.t).key);
    // 표가 하루의 거래 중간에서 끊겼으면 빠진 기간과 맞닿은 날도 일부만 담겨 있다 → 그날 앱에 더 많이 적힌 만큼(torn)을 파일에 있던 거래로 보고 채운다
    const deals = g.events.filter(isTrade), rims = new Map(blanks.flatMap(b => [[deals.filter(x => x.day < b.from).pop(), b], [deals.find(x => x.day > b.to), b]]).filter(([x]) => x && x.day > y0).map(([x, b]) => [x.day, { x, b }]));
    g.torn = [];
    const torn = groupBy([...groupBy(out.dropped.filter(x => x.g === g && !x.held && rims.has(x.day) && x.t.type !== 'adjust' && !isOpening(x)), x => [idOf(x.t).key, x.day, x.t.type].join('\n')).values()].map(list => {
      const [{ t, day }] = list, { key, ticker, market, name } = idOf(t), { x, b } = rims.get(day), rows = ((keys.get(key) || {}).steps || []).filter(s => !s.app && s.day === day && s.kind === t.type), sum = total(list, y => y.t.qty), qty = cleanQty(sum - total(rows, s => s.qty));
      const mean = total(list, y => y.t.qty * y.t.price) / sum, rest = (mean * sum - total(rows, s => s.qty * s.price)) / qty, price = +(Math.abs(rest / mean - 1) < 0.2 ? rest : mean).toFixed(market === 'US' ? 4 : 0), head = day > b.to;
      return { key, by: t.type === 'buy' ? qty : -qty, qty, x: { ...x, kind: t.type, ticker, market, name, qty, price, amt: qty * price, fee: 0, tax: 0, left: null, hint: undefined, time: x.time && (head ? '00:00:01' : '23:59:59'), i: head ? -1 : 1e6, blank: b, host: x } };
    }).filter(c => c.qty > QTY_EPS), c => c.key);
    // 그 기간에 앱에는 여러 날 거래가 적혀 있는지 (한두 건은 다른 계좌의 거래를 이 계좌로 잘못 적은 것일 수 있다)
    const busy = b => new Set(lost.filter(x => x.day >= b.from && x.day <= b.to).map(x => x.day)).size > 2;
    // 종목마다 무엇을 넣어야 수량이 이어지는지: 빠진 기간의 기록(gap), 끊긴 날에 모자란 만큼(edge), 마지막 며칠의 기록(fresh)
    const cases = [...new Set([...gapped.keys(), ...torn.keys(), ...late.keys()])].map(key => {
      const gap = gapped.get(key) || [], edge = torn.get(key) || [], fresh = (late.get(key) || []).filter(x => !rims.has(x.day)), k = keys.get(key) || { key, steps: [], cuts: [], row: null, need: 0, sum: 0 }, q = first(k, best.n), row = next && (rowIn(next, k) || { qty: 0 });
      // 지금 잔고만 있어도 파일에 잔고수량 칸이 있으면 첫 거래 직전의 수량을 아니, 거기서 지금 잔고까지 이어지는지 본다 (첫 거래보다 앞의 기록은 그것으로 가릴 수 없다)
      const from = g.from === 'now' && k.left >= 0 && k.steps.filter(s => !s.app && s.day > y0).map(s => s.day).sort()[0], known = from && gap.some(x => x.day >= from), after = l => total(l.filter(x => x.day >= from), x => x.by);
      const pick = (list, edge) => { const all = [...list.map(x => ({ day: x.day, by: byOf(x.t) })), ...edge.map(c => ({ day: c.x.day, by: c.by }))]; return { list, edge, all, by: cleanQty(total(all, x => x.by)) }; };
      const ok = c => next ? same(q + sumOf(k, y0, cut(next, best.m)) + c.by, row.qty) : g.from === 'start' ? same(q + k.sum + c.by, now(key).qty) : known ? same(k.left + sumOf(k, addDay(from, -1), cut(g.base, best.n)) + after(c.all), k.row ? k.row.qty : 0) : asApp(k, q - c.by);
      const hit = [pick(gap, edge), pick(gap, []), pick([...gap, ...fresh], edge), pick([...gap, ...fresh], [])].find(c => c.all.length && ok(c)), none = pick([], []), c = hit || pick(gap, []);
      // odd = 그 기록을 넣으면 가지고 있지 않던 것을 판 셈이 된다 (넣지 않으면 그렇지 않다)
      const lacks = c => needOf([...k.steps, ...c.all].filter(s => s.day > y0).sort(byDay)) > (g.from === 'start' ? q : q - c.by) + QTY_EPS;
      return { key, ...c, without: ok(none), within: !!hit, blank: gap.length + c.edge.length > 0, odd: !hit && !lacks(none) && lacks(c), busy: blanks.some(b => busy(b) && c.all.some(x => x.day >= b.from && x.day <= b.to)) };
    });
    // 빠진 기간에 샀다가 다 판 것은 수량으로는 가릴 수 없다 → 수량이 달라지는 종목들이 그 기간이 빠졌다고 가리키면(가릴 종목이 없어도) 함께 넣는다
    const votes = f => cases.filter(c => c.blank && c.by && c[f]).length, lean = votes('within') - votes('without'), missing = lean >= 0;
    // 넣어도 넣지 않아도 수량이 이어지지 않으면, 다른 종목들이 그 기간이 빠졌다고 가리키거나 앱에 여러 날의 거래가 적혀 있을 때만 넣는다 (넣으면 가지고 있지 않던 것을 판 셈이 되면 다른 종목이 가리킬 때만)
    for (const { key, list, edge, by, without, within, blank, odd, busy } of cases) {
      if ((without && (by || !blank || !missing)) || !(within || blank) || (!within && !without && !(lean > 0 || (!lean && busy && !odd)))) continue;
      out.dropped = out.dropped.filter(x => !list.includes(x));
      for (const x of list) keep(x);
      for (const { x } of edge) { g.torn.push(x); filed(x); }
      measure(keys.get(key));
    }
    // 며칠 안 되는 것은 계좌 카드에 적고, 그보다 길면 빠진 기간으로 알린다
    if (g.tail.length > TAIL_DAYS) g.holes.push({ g, from: g.tail[0], to: g.tail[g.tail.length - 1], tail: true });
    g.holes.push(...blanks.map(b => ({ g, ...b, soft: true, cut: g.parts.some(p => (p.cut || []).some(([from, to]) => from <= b.to && to >= b.from)), n: out.kept.filter(x => x.g === g && x.day >= b.from && x.day <= b.to).length + g.torn.filter(x => x.blank === b).length, left: out.dropped.filter(x => x.g === g && !x.twin && x.t.type !== 'adjust' && x.day >= b.from && x.day <= b.to) })));

    // 연말에 사고판 종목 하나의 지금 수량을 물어보면, 잔고가 어느 날까지의 거래를 담은 것인지 안다
    if (g.edge) {
      const { ns, not } = g.edge, days = [...new Set(g.edge.moved.flatMap(k => span(k, cut(g.base, 3), cut(g.base, 0)).map(s => s.day)))].sort();
      const list = g.edge.moved.filter(k => !k.cuts.length && !not.includes(k.key)).map(k => { const picks = [...groupBy(ns.map(n => ({ n, qty: cleanQty(Math.max(first(k, n), k.need) + k.sum) })), x => x.qty)].map(([qty, l]) => ({ qty, ns: l.map(x => x.n) })).sort((a, b) => a.qty - b.qty); return { k, picks, worth: Math.min(...picks.map(p => p.qty)) * (priceOn(hist, k, today) || 1) * (us ? usdkrw : 1) }; }).filter(x => x.picks.length > 1).sort((a, b) => b.picks.length - a.picks.length || b.worth - a.worth);
      g.edge = { id: g.id + '|' + g.base.asof, g, days, n: g.edge.moved.length, ...list[0] };   // k가 없으면 물어볼 종목이 더 없는 것
    }
    if (start && near) { const eve = [...keys.values()].flatMap(k => span(k, cut(g.base, 3), cut(g.base, 0)).filter(s => !s.auto && s.kind !== 'move')), c = cut(g.base, g.back), days = f => [...new Set(eve.filter(f).map(s => s.day))].sort(); g.eve = { id: g.id + '|' + g.base.asof, inside: days(s => s.day <= c), after: days(s => s.day > c), told: !!picked.ns };
      // 결제된 것만 센 잔고이면 바로 앞 며칠의 거래가 빠져 있다. 그 며칠이 거래 파일에도 앱에도 없고 지금 잔고도 없으면 알 길이 없다 → 계좌 카드에 적는다
      const from = g.stated ? g.spans[0][0] : (g.events[0] || { day: '' }).day;
      g.eve.blind = eve.length || next || g.base.basis === 'T' || !(from > cut(g.base, 2)) ? [] : cal.list.filter(d => d > cut(g.base, 2) && d <= g.base.asof && d < from); }
    for (const k of keys.values()) {
      const c = cut(g.base, g.back), { row } = k, start = Math.max(0, g.from !== 'start' && k.left >= 0 && !k.anchor ? k.left : first(k, g.back));
      k.qty = Math.max(start, k.need);
      if (k.cuts.length) { place(k, y0, k.qty); measure(k); }
      k.qty0 = k.qty;
      if (!(k.qty > 0)) continue;
      const p0 = priceAt(k), fits = (v, n) => v > 0 && (!p0 || (v > p0.close / n && v < p0.close * n));
      // 평단: 잔고 파일에서 → 직접 적은 것 → 앱이 알던 것 → 모르면 작년 말 종가
      let s = null;
      if (row && row.avgWon > 0) s = { avg: row.avgWon / rate, fx: rate };
      else if (row && row.avg > 0 && c > y0) s = solveAvg(k.qty, span(k, y0, c).map(x => x.kind === 'move' ? { ...x, qty: x.by } : x), row);
      else if (c <= y0 && (row ? row.avg > 0 : start > 0)) s = span(k, c, y0).reduce(stepOn, row ? { qty: row.qty, avg: row.avg, fx: row.fx || 0 } : ZERO_POS);
      if (!s || !fits(s.avg, c > y0 ? 15 : 90)) s = null;
      const later = next && rowIn(next, k), upTo = later && cut(next, best.m);
      if (!s && later && later.avg > 0 && !later.unsure && same(k.qty + sumOf(k, y0, upTo), later.qty)) {
        s = solveAvg(k.qty, span(k, y0, upTo).map(x => x.kind === 'move' ? { ...x, qty: x.by } : x), later);
        if (s && !fits(s.avg, 15)) s = null;
      }
      // 앱에 그 종목을 넣기 전에 사고판 것이 파일에 있으면 그만큼 거꾸로 푼다. 수량이 맞을 때만 믿는다
      const told = answers.avg.get(k.key), app = then(k.key, y0), was = [addDay(app.day || y0, -1), app.day, y0].reduce((got, d) => {
        const list = d > y0 ? span(k, y0, d) : [];
        if (got || (d > y0 && !list.length) || !same(k.qty + total(list, x => x.by), app.qty)) return got;
        return list.length ? solveAvg(k.qty, list.map(x => x.kind === 'move' ? { ...x, qty: x.by } : x), app) || { avg: 0, fx: 0 } : app;
      }, null) || { avg: 0, fx: 0 }, early = (k.steps.find(x => x.day > y0) || { day: today }).day;
      // 지난번에 평단을 몰라 시세로 넣어 둔 것은 아는 평단이 아니다 (시작 잔고에 적어 둔 표시, 없으면 첫 거래 바로 전의 종가와 같은지)
      const blind = v => {
        if (app.start) return !!app.start.guess && nearNum(v, app.start.price);
        const h = (hist[k.ticker + ':' + k.market] || {}).closes || {}, before = [early, (k.steps[0] || { day: early }).day];
        return Object.keys(h).some(d => before.some(x => d < x && d >= addDay(x, -12)) && [h[d], closeAt(hist, k, d)].some(c => Math.abs(c / v - 1) < 1e-5));
      };
      k.how = g.from === 'app' ? 'app' : 'file';
      if (told && told.avg > 0) { s = { avg: told.avg, fx: told.fx || (s && s.fx) || 0 }; k.how = 'answer'; }
      else if (!s && fits(was.avg, 15) && !blind(was.avg)) { s = { avg: was.avg, fx: was.fx }; k.how = 'app'; }
      else if (!s) { s = { avg: (p0 && p0.close) || unlOn(hist, k, y0) || (row && row.now) || (k.steps.find(x => x.price > 0) || {}).price || 0, fx: rate }; k.how = 'guess'; }
      if (us && !(s.fx > 0)) s.fx = was.fx > 0 && Math.abs(was.avg / s.avg - 1) < 0.02 ? was.fx : rate;
      // 작년 말 뒤에 분할되었는데 파일에는 분할 줄이 없는 종목: 첫 거래부터 분할 뒤의 수량으로 적혀 있다 → 시작 잔고도 분할 뒤의 수량으로 적는다
      if (p0 && p0.hidden) { const n = p0.split; Object.assign(k, { qty: Math.max(cleanQty(start * n), k.need), cut: n }); s.avg /= n; p0.close /= n; }
      k.more = k.need > start * (k.cut || 1) + QTY_EPS ? cleanQty(k.need - start * (k.cut || 1)) : 0;   // 작년 말 잔고에 적힌 것보다 더 판 몫
      if (k.more) out.more.push(k);
      Object.assign(k, { avg: s.avg, fx: us ? s.fx : 0, p0, split: p0 && !p0.hidden && p0.split });
      if (k.how === 'answer' || k.how === 'guess') guessed.push({ k, qty: k.qty, day: addDay(y0, 1), value: s.avg, ref: p0 ? p0.close : 0, answer: k.how === 'answer', sold: k.steps.some(x => x.day > y0 && x.kind === 'sell') });
    }
    // 조회기간이 적혀 있지 않은 파일: 앱에는 거래가 여럿인데 파일에는 한 건도 없는 달이 있으면 그 달의 파일이 빠졌을 수 있다
    if (!g.stated) for (const [month, list] of groupBy(out.dropped.filter(x => x.g === g && x.t.type !== 'adjust' && !g.holes.some(h => x.day >= h.from && x.day <= h.to)), x => x.day.slice(0, 7))) if (list.length > 2 && ![...keys.values()].some(k => k.steps.some(s => !s.app && s.day.startsWith(month)))) out.thin.push({ g, month, n: list.length });
  }
  // 작년 말 종가. 그 뒤에 분할된 종목은 조회한 종가가 분할 뒤의 값으로 고쳐져 있으므로, 잔고 파일의 현재가나 거래 단가와 견주어 그때의 값으로 되돌린다
  function priceAt(k, y0 = k.g.y0) {
    const { g, row } = k, here = y0 === g.y0, rate = rateAt(y0), typed = answers.close.get(k.key), onDay = g.base.asof <= addDay(y0, 1), on = d => priceOn(hist, k, d);
    const own = here && g.from === 'start' && row && row.now > 0 && !row.avgWon && !row.won && !unlOn(hist, k, y0) ? row.now : 0;   // (비상장 주식은 앱이 쓰는 기준가로 센다)
    if (typed > 0) return { close: typed, typed: true };
    const { close: plain } = closeFor(k, { hist, day: y0, rate, close: new Map(), old: null });
    if (!(plain > 0)) return own ? { close: own } : null;
    // 시세 서버가 아는 분할은 그 비율대로 되돌린다
    const known = splitsOf(hist, k).some(s => s.day > y0 && s.day <= today), close = plain * splitUp(hist, k, y0);
    if (k.cls === 'GOLD' || k.cls === 'SILVER') return { close: own && onDay ? own : close };
    // 파일의 분할 기록과, 그 앞의 첫 거래 단가
    const corp = k.steps.find(s => s.day > y0 && s.corp && s.by > 0), t = k.steps.find(s => s.day > y0 && s.price > 0 && s.kind !== 'move' && (!corp || s.day < corp.day)), seen = t && on(t.day) ? splitOf(t.price / on(t.day)) : 0;
    const ref = own ? on(onDay ? y0 : g.base.asof) : 0, ratio = ref ? splitOf(own / ref) : 0;
    if (known) return { close: ratio === 1 || !own || !onDay ? close : own };
    if (ratio) return { close: close * ratio, split: ratio, hidden: ratio !== 1 && !corp && seen === 1 };
    if (own && onDay) return { close: own };   // 시세 서버의 값과 맞지 않으면 파일에 적힌 그날의 가격이 맞다
    if (seen && seen !== 1) return { close: close * seen, split: seen };
    if (corp && !seen) { const have = k.qty + total(k.steps.filter(s => s.day > y0 && s.day < corp.day), s => s.by); if (have > 0) return { close: close * (have + corp.by) / have, split: (have + corp.by) / have }; }
    if (!here) return { close: close * (!seen && !k.steps.some(s => s.corp) && k.split || 1) };
    const later = g.from === 'start' && !corp && g.bals.filter(b => b !== g.base).pop(), r = later && later.rows.find(r => idOf({ ...r, acct: g.acct }).key === k.key), end = k.qty + k.sum, n = r && row && row.avg > 0 && r.avg > 0 && end > 0 ? splitOf(r.qty / end) : 0;
    return n && n !== 1 && Math.abs(row.avg / r.avg / n - 1) < 0.1 ? { close: close * n, split: n } : { close };
  }

  // ③ 앱의 기록에서 이 계좌들의 것을 걷어 내고 '시작 잔고'를 넣은 상태를 만든다. 작년의 기록은 일지에 남기되 수량에는 세지 않는다
  const log = [], drops = new Set(out.dropped.map(x => x.t)), keeps = new Set(), past = new Map(), gone = [];
  for (const e of journalLog) {
    const trades = e.trades || [];
    if (!trades.some(groupOf)) { log.push(e); continue; }
    const left = trades.filter(t => !groupOf(t) || !(drops.has(t) || t.type === 'adjust'));
    if (!left.length) { gone.push(e); continue; }
    const copy = { ...e, trades: left.map(t => {
      const c = { ...t, ...(left.length < trades.length && !t.tid && { tid: tidOf(e, t) }) };
      if (!groupOf(t)) return c;
      for (const f of ['noEffect', 'inAdj', 'lump', 'noPnl', 'cost', 'typedAt']) delete c[f];
      if (dayIn(e, t) > groupOf(t).y0) { Object.assign(c, codeOf(t)); keeps.add(c); return c; }
      c.noEffect = 'old';
      past.set(c, t.cost || snapOf(t));
      return c;
    }) };
    if (e.title === generateJournalTitle(trades)) copy.title = generateJournalTitle(copy.trades);
    log.push(copy);
  }
  const used = new Set(log.map(e => String(e.id)));
  for (const g of groups) {
    const list = [...g.keys.values()].filter(k => k.qty > 0);
    if (!list.length) continue;
    let id = placeOf(g.y0, g.cls, 'end');
    while (used.has(String(id))) id++;
    used.add(String(id));
    log.push({ id: String(id), date: g.y0, time: '', title: g.y0 === Y0 ? `${year}년 시작 잔고` : '시작 잔고', desc: '', trades: list.map(k => { const t = { ...adjustTrade(k, k), firm: true, start: 1, ...(k.how === 'guess' && { guess: 1 }) }; takeSnap(t, ZERO_POS); return t; }) });
  }
  const mine = new Map(groups.flatMap(g => [...g.keys])), states = new Map([...mine.keys()].map(key => [key, ZERO_POS]));
  for (const [key, chain] of chainsOf(log)) {
    const c = startAt(ZERO_POS), basis = new Map();
    for (const { e, t } of chain) {
      if (keeps.has(t) || past.has(t)) takeSnap(t, c.s);
      if (past.has(t) && t.type === 'sell') setCost(t, { avg: past.get(t).avg || 0, fx: past.get(t).fx || 0 });
      stepTrade(c, t, e, basis);
      if (keeps.has(t) && t.type === 'sell') { t.realized = realizedOf(basis.get(t), t); setCost(t, basis.get(t)); }
    }
    if (mine.has(key)) states.set(key, c.s);
  }
  // ④ 그 상태에 파일의 올해 거래를 넣는다
  let res;
  try {
    pf = [...real.pf.filter(s => !groupOf(s)), ...[...states].filter(([, s]) => s.qty > 0).map(([key, s]) => { const k = mine.get(key), card = real.pf.find(x => tradeKey(x) === key); return { ...(card || { id: newPosId(), market: k.market, ticker: k.ticker, name: k.name, acct: k.acct }), qty: s.qty, avg: s.avg, avgFx: s.fx }; })];
    journalLog = log;
    if (journalBaseline) journalBaseline = { ...journalBaseline, holdings: Object.fromEntries(Object.entries(journalBaseline.holdings || {}).filter(([key]) => !mine.has(key))) };
    checkCache = null;
    const autos = g => { const list = [...g.keys.values()].flatMap(k => k.steps.filter(s => s.auto && s.by && s.day > g.y0).map(s => splitEvent(k, { ...s.auto, day: s.day }, s.by))); return list.length ? [splitPart(g.acct, g.cls, list)] : []; };
    const clip = (p, { y0, torn }) => { const events = [...p.events, ...torn.filter(x => p.events.includes(x.host))].filter(x => x.day > y0); return { ...p, events, range: events.length && p.range ? [p.range[0] > y0 ? p.range[0] : addDay(y0, 1), p.range[1]] : null }; };
    res = planFiles({ ...job, parts: groups.flatMap(g => [...g.parts.map(p => clip(p, g)), ...autos(g)]).filter(p => p.events.length), balances: groups.flatMap(g => g.bals.filter(b => b !== g.base || g.from !== 'start')), anew: true, known: key => ({ avg: now(key).avg, chain: old.get(key) || [] }), answers: { ...answers, keep: new Set(), hand: new Set() } });
  } finally { ({ pf, journalLog, journalBaseline } = real); checkCache = null; }

  // 손익을 세기 시작하는 날(기준일의 전날)의 수량과 평단, 그날의 종가
  for (const [key, chain] of chainsOf(res.plan.log)) if (mine.has(key)) {
    const k = mine.get(key), { y0 } = base.get(k.acct), c = startAt(ZERO_POS);
    if (y0 === k.g.y0) continue;
    for (const { e, t } of chain) if (dayIn(e, t) <= y0) stepTrade(c, t, e);
    Object.assign(k, c.s, { p0: c.s.qty > 0 ? priceAt(k, y0) : null });
  }
  for (const k of mine.values()) if (k.qty > 0) {
    const { rate } = base.get(k.acct), us = k.market === 'US';
    if (!k.p0) out.noClose.push(k);
    Object.assign(k, { v0: (k.p0 ? k.p0.close : k.avg) * k.qty * (us ? rate : 1), c0: k.avg * k.qty * (us ? k.fx : 1) });
  }

  // 화면에 보여 줄 분할들: 그 전날 가지고 있던 수량(was)과 분할한 뒤의 수량(now)
  out.splits = [...mine.values()].flatMap(k => k.cuts.filter(s => !s.skip && !s.filed && s.at > k.g.y0).map(s => { const was = cleanQty(k.qty0 + total(k.steps.filter(x => x.day > k.g.y0 && x.day < s.day), x => x.by)); return { k, ...s, was, now: cleanQty(was + growBy(was, s.ratio)) }; })).filter(s => s.was > QTY_EPS && s.now !== s.was);

  // ⑤ 지금 앱과 견준다
  const { plan } = res, seen = new Set(), accts = new Set(groups.map(g => g.acct));
  for (const p of plan.positions) if (mine.has(p.key) || groups.some(g => g.id === p.acct + '|' + clsOf(p))) { Object.assign(p, { before: heldState(p.key), name: names.get(p.key) || p.name, typed: null }); seen.add(p.key); }
  const add = (s, after) => { if (!seen.has(s.key)) { seen.add(s.key); plan.positions.push({ ...s, before: heldState(s.key), after, typed: null, anchor: null, effectChanged: true }); } };
  for (const [key, s] of states) { const { acct, ticker, market, name } = mine.get(key); add({ key, acct, ticker, market, name }, s); }
  for (const s of [...pf, ...journalLog.flatMap(e => e.trades || [])]) if (groupOf(s)) add({ key: tradeKey(s), acct: s.acct || '', ticker: canonTicker(s.ticker, s.market), market: s.market, name: s.name || s.ticker }, { ...ZERO_POS });
  // 지운 기록에 적어 둔 메모는 같은 종목이 든 가까운 날의 새 기록으로 옮긴다
  for (const e of gone) {
    const ids = new Set(e.trades.map(t => idOf(t).key)), near = plan.log.filter(n => n.file && daysApart(n.date, e.date) <= NEAR_DAYS && n.trades.some(t => ids.has(tradeKey(t)))).sort((a, b) => daysApart(a.date, e.date) - daysApart(b.date, e.date))[0];
    if (near) plan.links.set(e.id, near.id);
    if (!e.desc) continue;
    if (!near) out.memos.push(e); else if (!near.desc.includes(e.desc)) near.desc = near.desc ? near.desc + '\n' + e.desc : e.desc;
  }
  for (const a of accts) delete plan.realized[a];   // 이 계좌들의 금액은 아래에서 통째로 새로 정한다
  Object.assign(res, { real: res.real.filter(r => !accts.has(r.acct)), noAvg: [...guessed.sort((a, b) => b.sold - a.sold), ...res.noAvg.filter(a => a.held && !mine.has(a.k.key))], anew: out });
  out.mine = mine;
  for (const acct of accts) out.accts.push(yearOfAcct(acct, { job, out, res, rest: restAt(acct, base.get(acct).y0) }));
  return res;
}

// 한 계좌의 올해 숫자. 금년 손익이 (지금 평가금액 + 판 금액 − 산 금액 + 배당금 − 작년 말 평가금액)이 되도록 '작년 말 손익액'을 정한다 (기준일을 정한 계좌는 작년 말 대신 그 전날).
// 평단이 틀려도 이 합계는 그대로다. 파일이 없는 시장과 비상장 종목(rest)은 앱의 기록과 그때의 종가로 계산한다
// 거래가 아닌데 수량이나 평단이 바뀐 곳에서 실제로 들어오고 나간 금액(moved)과, 그때 달라진 원가(cost). 둘 다 원
// 입고·출고와 파일에 빠진 거래는 그날의 시세로 사고판 것으로, 분할과 평단만 바로잡은 것은 0으로 본다. blind = 그 앞의 평단이 짐작한 것이라 산 값을 거꾸로 셀 수 없는 것
function movedWorth(job, { k, how, was, now, day, rows = [] }, rate, blind) {
  const { hist } = job, us = k.market === 'US', fx = us ? rateOn(job, day) || usdkrw : 1, worth = s => s.qty * s.avg * (us ? s.fx || rate : 1), by = cleanQty(now.qty - was.qty), cost = worth(now) - worth(was);
  const [card] = holdingsOf(k.key), live = card && px[card.id] && daysApart(day, job.today) <= 7 ? px[card.id].priceKrw : 0;
  const one = (k.cls === 'GOLD' || k.cls === 'SILVER' ? closeFor(k, { hist, day, rate: rateOn(job, day) || usdkrw, close: new Map(), old: null }).close || 0 : ((closeOn(hist[k.ticker + ':' + k.market] || {}, day) || {}).close || 0) * splitUp(hist, k, day)) * fx || unlOn(hist, k, day) || live || 0;
  if (how === 'move') {
    const sold = rows.filter(x => x.kind === 'offer' && x.price > 0), paid = total(sold, x => x.price * flowOf(x)) * fx, qty = total(rows.filter(x => x.kind !== 'corp' && !sold.includes(x)), flowOf);
    return { cost, moved: paid + (qty ? one ? qty * one : cost - paid : 0) };
  }
  if (!by || (was.qty > 0 && now.qty > 0 && Math.abs(cost / worth(was)) < 0.05 && ![0, 1].includes(splitOf(now.qty / was.qty)))) return { cost, moved: 0 };   // 파일에 분할 줄이 없는 분할
  const fair = !one || (!blind && cost / by > one * 0.6 && cost / by < one * 1.6);
  return { cost, moved: by > 0 && fair && !(blind && !one) ? cost : by * (one || worth(by > 0 ? now : was) / (by > 0 ? now : was).qty) };
}
// ── 사고판 것이 아닌 맞춤 ── 지금 기록에 더할 때, 잔고에 맞춰 평단·수량을 고친 만큼은 금년 손익이 달라지지 않도록 시작 손익에서도 함께 옮긴다.
// 옮길 금액을 기록에 back으로 적어 두면 앱(moveBacks)이 옮기고, 그 기록을 지우거나 바꿀 때 되돌린다
const canBack = () => typeof moveBacks === 'function';
// 시작할 때의 금액을 앱이 제 수량과 평단으로 계산해 둔 계좌인지 (파일로 새로 만든 계좌, 지난해를 정산한 계좌). 직접 적어 둔 금액이면 그 금액이 맞는 것이므로 옮기지 않는다
function ownStart(acct, Y, log) {
  if (Y && Y.skipped) return false;
  const a = (Y ? Y.accts : yearAccounts).find(a => (a.name || '') === acct), since = startIn(acct, Y), prev = yearHistory.find(y => !y.skipped && yearEnd(y.year) === since);
  if (!a || a.from) return !!a && !!a.fromPx;
  if (log.some(e => e.date === since && (e.trades || []).some(t => t.start && (t.acct || '') === acct))) return true;
  const row = prev && yearSum(prev).rows.find(r => r.name === acct);
  return !!row && Math.abs(((Y ? a.prevPnl : a.yearEndPnl) || 0) - row.pnl - (sumBacks(journalLog).get((Y ? Y.year : '') + '|' + acct) || 0)) <= 2;
}
function markBacks(res, job) {
  if (!canBack()) return;
  const own = new Map(), { log } = res.plan;
  for (const { k, t, day, old, ...c } of [...res.checks.filter(c => c.t), ...res.again]) {
    const Y = bookOf(day, k.acct), id = k.acct + '|' + (Y ? Y.year : ''), had = t.back || 0, was = snapOf(t), now = { qty: t.qty, avg: t.price, fx: t.avgFx || 0 };
    if (!own.has(id)) own.set(id, ownStart(k.acct, Y, log));
    if (old && (samePos(old, was) || !own.get(id))) continue;
    for (const f of ['back', 'backIn', 'backPx']) delete t[f];
    if (!own.get(id)) continue;
    const since = startIn(k.acct, Y), chain = chainFor(k.key, log), before = chain.slice(0, chain.findIndex(x => x.t === t)), last = before.filter(({ t }) => t.type === 'adjust' && t.move === undefined).pop(), blind = !!last && !!last.t.start && !!last.t.guess;
    // 올해 산 것을 손으로 적어 둔 종목이면, 평단이 다른 것은 그 거래를 잘못 적은 것일 수 있다 → 앱의 손익도 잔고를 따라가게 둔다
    if (!blind && before.some(({ e, t }) => t.type === 'buy' && !t.noEffect && !e.file && tradeDay(e, t) > since)) continue;
    const { moved, cost } = movedWorth(job, { ...c, k, was, now, day }, usdkrw, blind), n = Math.round(old && t.move !== undefined ? had + movedWorth(job, { k, was: old, now, day }, usdkrw).cost - cost : moved - cost);
    if (n) Object.assign(t, { back: n }, Y && { backIn: Y.year });
  }
}
function yearOfAcct(acct, { job, out, res, rest }) {
  const { mine } = out, { from, y0, rate, first } = out.base.get(acct), { hist, answers } = job, a = { acct, from, y0, first, groups: out.groups.filter(g => g.acct === acct), start: 0, buys: 0, sells: 0, moves: 0, realized: 0, held: 0, restStart: 0, restCost: 0, restReal: 0, restBuys: 0, restSells: 0, rest: [], late: rest.filter(x => x.fresh), stocks: new Map(), us: false, mix: false, usd0: { usd: 0, won: 0, moves: 0, movesWon: 0, rate }, feeUsd: 0, fee: 0 };
  // 국내와 해외 주식이 함께 있는 계좌(mix)는 시작 금액과 입고·출고를 해외주식만 달러로 따로 센다 (usd0)
  const begin = (k, v) => { if (k.market === 'US') { a.us = true; a.usd0.usd += v / rate; a.usd0.won += v; } else a.mix = true; }, move = (k, day, v) => { a.moves += v; if (k.market === 'US') { a.usd0.moves += v / (rateOn(job, day) || usdkrw); a.usd0.movesWon += v; } };
  for (const k of mine.values()) if (k.acct === acct && k.qty > 0) { a.start += k.v0; begin(k, k.v0); }
  for (const e of res.plan.log) for (const t of (e.trades || [])) {
    const key = t.ticker ? tradeKey(t) : '';
    if ((t.acct || '') !== acct || (t.type !== 'buy' && t.type !== 'sell') || tradeDay(e, t) <= y0) continue;
    if (!mine.has(key)) {
      if (t.type === 'sell') a.restReal += t.realized || realizedOf(t.cost || snapOf(t), { ...t, noPnl: false });
      a[t.type === 'sell' ? 'restSells' : 'restBuys'] += wonOf(t, rate);
      continue;
    }
    const us = t.market === 'US', won = wonOf(t, rate), s = a.stocks.get(key) || { key, name: mine.get(key).name, market: t.market, qty: 0, amt: 0, cost: 0, won: 0, fee: 0 };
    begin(t, 0);
    if (t.type === 'buy') { a.buys += won; continue; }
    a.sells += won;
    a.realized += t.realized || 0;
    // 증권사의 '실현손익'과 견줄 금액: 산 가격부터, 판 종목만
    const cost = (t.cost || snapOf(t)).avg || 0, paid = (t.fee || 0) + (t.tax || 0);
    s.qty = cleanQty(s.qty + t.qty); s.amt += t.price * t.qty; s.cost += cost * t.qty; s.won += t.realized || 0; s.fee += paid;
    a.stocks.set(key, s);
    a[us ? 'feeUsd' : 'fee'] += paid;
  }
  // 거래가 아닌데 수량이 바뀐 곳: 입고·출고는 그날의 시세로 들어오고 나간 것으로, 분할은 금액이 그대로인 것으로 본다
  for (const c of res.checks) {
    const { k, day } = c;
    if (k.acct !== acct || !mine.has(k.key) || c.how === 'ok' || day <= y0) continue;
    const { moved, cost } = movedWorth(job, { ...c, k: mine.get(k.key) }, rate);
    if (moved) move(k, day, moved);
    if (c.t && canBack() && Math.round(moved - cost)) c.t.back = Math.round(moved - cost);   // a.set.yearEndPnl에 이미 들어 있다
  }
  for (const p of res.plan.positions) if (p.acct === acct && mine.has(p.key)) a.held += p.after.qty * p.after.avg * (p.market === 'US' ? p.after.fx || usdkrw : 1);
  for (const x of rest) {
    const typed = answers.close.get(x.key), un = x.market === 'MANUAL' && ((hist[(unlistedOf(x) || '') + ':UN'] || {}).closes || {}), early = un && Object.keys(un).sort()[0];
    const p = typed > 0 ? { close: typed } : un ? closeOn({ closes: un }, y0) || (early && daysApart(early, y0) <= 60 ? { close: un[early], day: early } : {}) : closeFor(x, { hist, day: y0, rate, close: new Map(), old: null });
    Object.assign(x, { p0: p.close > 0 ? p : null, v0: p.close > 0 ? p.close * x.qty * (x.market === 'US' ? rate : 1) : x.cost });
  }
  // 올해 앱에 '종목 추가'로 넣은 종목(late)은 작년 말에도 있었는지 기록만으로는 모른다. 앱에 적어 둔 작년 말 평가금액과 맞아떨어지면 있었던 것으로 보고, 화면에서 바꿀 수 있게 한다
  const ya = yearAccounts.find(x => (x.name || '') === acct) || {}, eval0 = ((ya.from || '') === from ? ya : !from && ya.fromWas || {}).yearEndEval || 0, gap = eval0 - a.start - total(rest.filter(x => !x.fresh), x => x.v0), sum = total(a.late, x => x.v0), fits = eval0 > 0 && Math.abs(gap - sum) < Math.abs(gap) && Math.abs(gap - sum) < eval0 * 0.1;
  for (const x of a.late) x.on = answers.held && answers.held.has(x.key) ? answers.held.get(x.key) : fits;
  a.rest = rest.filter(x => !x.fresh || x.on);
  for (const x of a.rest) {
    if (!x.p0) out.noClose.push({ ...x, rest: true });
    a.restStart += x.v0; a.restCost += x.cost;
    begin(x, x.v0);
  }
  const had = Math.round(a.start + a.buys + a.moves - a.sells + a.realized - a.held + a.restStart - a.restCost);   // 시작할 때 가진 것이 없었으면 나 있던 손익도 없다 (종목마다 원 단위로 맞추며 생긴 몇 원은 버린다)
  a.set = { yearEndEval: Math.round(a.start + a.restStart), yearEndPnl: a.start || a.restStart || Math.abs(had) > 100 ? had : 0, yearEndFx: a.us ? rate : 0, realized: Math.round(a.realized + a.restReal), yearNetFlow: 0, flowAuto: true };
  // 기준일 앞의 거래를 나중에 고치면 앱이 시작 금액도 함께 고칠 수 있게, 그날의 1주 가격(원)을 적어 둔다
  // (빼기 표가 붙은 가격이나 0 = 그날 가지고 있던 것으로 세지 않은 종목. 앱은 지금 보유에서 거꾸로 세므로, 그 뒤에 분할된 종목은 분할 뒤의 값으로)
  const grown = k => (k.cuts || []).reduce((n, s) => s.on && !s.filed && s.day > y0 ? n * s.ratio : n, 1);
  if (from) a.px = Object.fromEntries([...[...mine.values()].filter(k => k.acct === acct), ...rest].map(k => { const off = k.fresh && !k.on && rest.includes(k), v = ((k.p0 || closeFor(k, { hist, day: y0, rate, close: new Map(), old: null }) || {}).close || 0) * (k.market === 'US' ? rate : 1) / grown(k); return [priceKey(k), +(off ? -v : v).toFixed(4), off]; }).filter(([, v, off]) => off || v > 0).map(([key, v]) => [key, v]));
  a.typed = eval0;
  return a;
}

// 새로 만든 뒤의 일별 금년 손익을 1월 1일부터 그날그날의 종가로 다시 그린다 → [{ date, value }].
// 오늘의 금년 손익에서, 그날 뒤로 오르내린 평가금액과 사고판 금액을 빼므로 오늘 값과 그대로 이어진다 (파일이 없는 계좌는 앱의 기록으로).
// 기준일이 1월 1일보다 늦은 계좌는 기준일 앞의 날들에 아무것도 더하지 않는다
function redraw({ y0, accts, mine = new Map() }, hist) {
  const made = new Set(accts.map(a => a.acct)), last = addDay(new Date().toISOString().slice(0, 10), -1), days = [], rows = new Map();
  for (let d = addDay(y0, 1); d <= last; d = addDay(d, 1)) days.push(d);
  if (!days.length) return [];
  // 날마다의 종가: 그날까지의 마지막 것, 없으면 그 뒤의 첫 것
  const line = closes => { const list = Object.keys(closes || {}).filter(d => closes[d] > 0).sort(); let i = 0; return days.map(d => { while (i + 1 < list.length && list[i + 1] <= d) i++; return list.length ? closes[list[i]] : 0; }); };
  const fx = line((hist['USDKRW:FX'] || {}).closes).map(v => v || usdkrw), metals = {}, won = (s, m) => s.qty * s.avg * (m === 'US' ? s.fx || usdkrw : 1);
  const metal = m => metals[m] || (metals[m] = days.map((day, n) => closeFor({ market: m, ticker: m }, { hist, day, rate: fx[n], close: new Map(), old: null }).close || 0));
  const at = s => { const key = tradeKey(s); if (!rows.has(key)) rows.set(key, { s, moves: [], qty: 0, now: 0 }); return rows.get(key); };
  for (const s of pf) { const r = at(s); r.s = s; r.qty += s.qty; r.now += px[s.id] ? px[s.id].priceKrw * s.qty : won(stateOf(s), s.market); }
  for (const [key, chain] of chainsOf(journalLog)) {
    const r = at(chain[0].t), c = startAt(openingOf(chain, heldState(key)));
    for (const { e, t } of chain) {
      const was = { ...c.s };
      stepTrade(c, t, e);
      const by = cleanQty(c.s.qty - was.qty), fixed = t.type === 'adjust', day = fixed ? e.date : sessionDay(e, t), cost = won(c.s, t.market) - won(was, t.market);
      if (!(day > y0) || (!by && (fixed || t.noEffect))) continue;
      // 원가는 그대로인데 수량만 바뀐 것은 분할이다. 새로 만든 계좌의 입고·출고는 그날의 시세로 들고 난 것으로 본다 (won = null)
      const split = fixed && was.qty > 0 && c.s.qty > 0 && Math.abs(cost) <= won(was, t.market) * 0.001 + 1 ? t.split || c.s.qty / was.qty : 1;
      r.moves.push({ day, by, split, won: !fixed ? (t.type === 'buy' ? 1 : -1) * wonOf(t, usdkrw) : split !== 1 ? 0 : made.has(t.acct || '') ? null : cost });
    }
  }
  const sums = days.map(() => 0);
  for (const { s, moves, qty, now } of rows.values()) {
    const m = s.market, own = s.ticker + ':' + m, code = m === 'MANUAL' || (m === 'KR' && !(hist[own] || {}).closes && unlistedOf(s)) ? unlistedOf(s) + ':UN' : own, flat = now > 0 ? now / qty : (s.avg || s.price || 0) * (m === 'US' ? s.avgFx || usdkrw : 1);
    const list = m === 'GOLD' || m === 'SILVER' ? metal(m) : line((hist[code] || {}).closes).map((v, n) => v * (m === 'US' ? fx[n] : 1));
    moves.sort((a, b) => a.day < b.day ? -1 : a.day > b.day ? 1 : 0);
    // 종가는 분할 뒤의 값으로 고쳐져 있으므로, 분할 전의 날에는 그때의 수량에 맞는 값으로 되돌린다
    // (수량은 그대로이고 가격만 고친 것, 새 주식이 아직 안 들어온 것도 그날까지는 그때의 값으로)
    const k = mine.get(tradeKey(s)), odd = k ? splitsOf(hist, k).filter(e => { const c = k.cuts.find(c => c.at === e.day); return !c || (!c.on && c.soon && !c.skip); }) : [];
    let part = moves.reduce((n, x) => n * x.split, 1), i = 0;
    const price = days.map((d, n) => { for (; i < moves.length && moves[i].day <= d; i++) part /= moves[i].split; return (list[n] || flat) * odd.reduce((v, e) => e.day > d ? v * e.ratio : v, part); });
    for (const x of moves) if (x.won === null) x.won = x.by * price[Math.max(0, Math.min(days.length - 1, days.indexOf(x.day) < 0 ? days.length - 1 : days.indexOf(x.day)))];
    let have = cleanQty(qty - total(moves, x => x.by)), later = total(moves, x => x.won);   // later = 그날 뒤에 산 금액 − 판 금액
    i = 0;
    const back = days.map((d, n) => { for (; i < moves.length && moves[i].day <= d; i++) { have = cleanQty(have + moves[i].by); later -= moves[i].won; } return Math.max(0, have) * price[n] - now + later; });
    const at0 = days.findIndex(d => d >= appStart(s.acct || ''));
    if (at0 >= 0) back.forEach((v, n) => { sums[n] += back[Math.max(n, at0)]; });
  }
  const today = total([...yearNow().rows.values()].filter(r => appStart(r.name) <= last), r => r.gain - divNow(r.name));   // 배당금은 받은 날부터 더한다
  return days.map((d, n) => ({ date: d, value: Math.round(today + sums[n] + (canFrom() ? divUntil(d) : divBetween(y0, d))) }));
}

// ── 8-3. 한 해를 새로 만드는 화면 ──
const emptyApp = () => !pf.length && !journalLog.length;
// 새로 만들 해. 새해 5월까지는 막 정산한 지난해를 고치는 것으로 본다 (파일을 고르면 파일에 거래가 가장 많은 해로 정한다)
const anewYear = () => { const open = openYear(), last = yearHistory[yearHistory.length - 1]; return last && open === yearOf(kstDay()) && kstDay().slice(5) < '06' ? last.year : open; };
// days = 파일의 거래 날짜들. shut = 새로 만들 수 없는 까닭: settled 이미 정산함(취소하고 할 수 있음), early 앞 해를 아직 정산하지 않음, old 더 지난 해
function yearFor(days) {
  const open = openYear(), last = yearHistory[yearHistory.length - 1], years = [...groupBy(days.filter(Boolean), yearOf)].sort((a, b) => b[1].length - a[1].length || b[0] - a[0]).map(x => x[0]), main = years[0] || anewYear();
  if (emptyApp() && !yearHistory.length) return { year: Math.max(2026, main), years };
  if (F.pick === open || (main >= open && (years.includes(open) || !years.length))) return { year: open, years };
  // 지난해 거래가 더 많아도 올해 거래가 있거나, 지난해 10월 뒤의 거래뿐이면 올해를 새로 만드는 것이다 (지난해를 앱에서 정산하지 않았을 때)
  if (!last && main === open - 1 && (years.includes(open) || (canFrom() && days.every(d => !d || d >= lastFall(open))))) return { year: open, years };
  return { year: main, years, shut: main > open ? 'early' : last && last.year === main ? 'settled' : 'old' };
}
// 기준일이 분명하지 않은 잔고 파일이 작년 말 것인지 지금 것인지: 적힌 현재가 → 작년 말이라고 한 파일 이름 → 거래와 이어지는 쪽 → 파일 이름이나 조회일의 날짜. 모르면 '' (골라 달라고 한다)
const nowDay = p => p.saved && p.saved < F.today && !isStart(yearEnd(F.year - 1), p.saved) ? p.saved : F.today;
function dayByPrice(p) {
  const y0 = yearEnd(F.year - 1), now = nowDay(p), priced = p.recs.filter(r => r.now > 0 && r.ticker), near = day => priced.filter(r => { const c = priceOn(F.hist, r, day); return !!c && Math.abs(r.now / c - 1) < 0.02; }).length / (priced.length || 1), a = near(y0), b = near(now);
  return a >= 0.6 && a > b * 1.5 ? y0 : b >= 0.5 && b > a * 1.5 ? now : '';
}
// 작년 말 잔고에 적힌 현재가가 그날의 가격인지. 수량은 그날 것인데 가격은 지금 것으로 적어 주는 화면이 있다. 그 가격으로 작년 말 평가금액을 세거나 분할이 있었다고 보면 안 된다
function datedPrice(p) {
  const list = p.recs.filter(r => r.now > 0 && r.ticker && priceOn(F.hist, r, p.asof) > 0), near = (r, d, tol) => [priceOn(F.hist, r, d), (closeOn(F.hist[r.ticker + ':' + r.market] || {}, d) || {}).close].some(c => c > 0 && Math.abs(r.now / c - 1) < tol), share = (days, tol) => Math.max(...days.map(d => list.filter(r => near(r, d, tol)).length / list.length));   // 그 뒤에 분할된 종목은 분할 전후의 값 어느 쪽이든
  if (!list.length) return true;
  const own = share([-1, 0, 1].map(n => addDay(p.asof, n)), 0.025), late = tol => share(Array.from({ length: 14 }, (_, n) => addDay(nowDay(p), -n)), tol);
  return own >= 0.5 ? own >= late(0.025) : list.length < 3 && own >= late(0.05);
}
// 이 잔고와 같은 칸에 함께 넣은 잔고 파일들의 종목까지 더한 수량 (나눠 저장한 잔고이면 한 파일에 없는 종목이 다른 파일에 있다)
function slotStocks(p) {
  const at = q => { const b = boxOf(q.x); return b && b.acct + '|' + b.kind; }, kin = at(p) ? F.parts.filter(q => q.t.type === 'balance' && q.cls === p.cls && at(q) === at(p)) : [p], seen = new Set();
  return qtyMap(kin.filter(q => { const id = q.recs.map(r => r.ticker + ' ' + r.qty).sort().join(); return !seen.has(id) && seen.add(id); }).flatMap(q => q.recs));
}
// 거래와 견주어 [작년 말 것이어야 맞는 종목 수, 지금 것이어야 맞는 종목 수]: 하루 끝의 수량이 0 아래로 내려가지 않는 쪽 + 앱에 적힌 지금 수량과 맞는 쪽
// 같은 칸에 잔고 파일이 둘이면 이 파일만 볼 때와 함께 더해 볼 때 가운데 한쪽으로 더 뚜렷한 것으로 센다 (나눠 저장한 것이면 더해야, 다시 받은 것이면 하나만 보아야 맞다)
function dayFits(p, deals) {
  const y0 = yearEnd(F.year - 1), mine = groupBy(mergeEvents(deals.filter(d => homeOf(d) === homeOf(p) && d.cls === p.cls && d.events.length)).filter(x => x.day > y0), x => x.ticker), have = heldIn(homeOf(p), p.cls);
  const low = (start, list) => { let q = start; return [...groupBy(list, x => x.day)].sort((x, y) => x[0] < y[0] ? -1 : 1).every(([, l]) => (q += total(l, flowOf)) > -QTY_EPS); }, eq = (x, y) => Math.abs(x - y) < QTY_EPS;
  const count = rows => {
    const votes = [0, 0];
    for (const [t, l] of mine) {
      const q = rows.get(t) || 0, by = total(l, flowOf), now = have.get(t) || 0, can = [low(q, l), q - by > -QTY_EPS && low(q - by, l)];
      if (can[0] !== can[1]) votes[can[0] ? 0 : 1]++;
      if (now && !eq(by, 0) && (eq(q + by, now) || eq(q, now))) votes[eq(q, now) ? 1 : 0]++;
    }
    return votes;
  };
  const alone = count(qtyMap(p.recs)), both = count(slotStocks(p)), clear = ([a, b]) => Math.abs(a - b);
  return clear(both) >= clear(alone) ? both : alone;
}
// 앱에 적힌 이 계좌의 지금 수량: 종목 → 수량
const heldIn = (acct, cls) => new Map([...groupBy(pf.filter(s => (s.acct || '') === acct && clsOf(s) === cls), s => canonTicker(s.ticker, s.market))].map(([t, l]) => [t, cleanQty(total(l, s => s.qty))]));
function balanceDay(p, deals) {
  const y0 = yearEnd(F.year - 1), now = nowDay(p), [A, B] = dayFits(p, deals);
  const day = (p.file.match(/(20\d\d)[.\-_년 ]*(0[1-9]|1[0-2])[.\-_월 ]*([0-2]\d|3[01])(?!\d)/) || []).slice(1).join('-');
  // 작년 말 수량을 지금 가격으로 적어 주는 화면도 있다. 지금 가격인데 거래와는 작년 말 것으로만 이어지면, 뚜렷하면 작년 말로 보고 아니면 묻는다
  const price = dayByPrice(p);
  if (price === now && A > B * 3) return A > 2 ? y0 : '';
  return price || (/작년|전년|연초|기초|시작|1월\s*1일/.test(p.file) || (day && isStart(y0, day)) ? y0 : '')
    || (A > B * 3 ? y0 : B > A * 3 ? now : '') || (day && day <= F.today ? day : '') || p.told || (/현재|지금|오늘/.test(p.file) ? now : '');
}
function countAnew(deals) {
  const { year, years, shut } = yearFor(deals.flatMap(p => p.events).filter(isTrade).map(x => x.day));
  Object.assign(F, { year, years, shut: shut || '', far: [], holes: [], edges: [], costs: [], twins: [], res: null, divs: null, mixed: null });
  for (const p of F.parts) if (p.t.type === 'balance') { const day = setOf(p).asof || (boxOf(p.x) ? dayByBox(p, deals) : (!p.soft && p.told) || p.twin || balanceDay(p, deals)); Object.assign(p, { vague: !day, asof: day || F.today }); }
  if (shut) return;
  for (const p of deals) trustSpan(p, F.parts.some(q => q.t.type === 'balance' && !q.vague && q.recs.length && homeOf(q) === homeOf(p) && q.cls === p.cls && isStart(yearEnd(year - 1), q.asof)));
  F.mixed = mixedGold({ hist: F.hist, year });
  const guess = F.mixed ? [...F.mixed.keys].filter(([, k]) => k.start).map(([key]) => key) : [];   // 섞인 채로 거꾸로 푼 시작 잔고는 작년부터 있었다는 근거가 아니다
  F.res = withoutMixed(F.mixed, () => planAnew({ year, guess, parts: deals, balances: gatherBalances(), hist: F.hist, cal: F.cal, today: F.today, answers: F.ans, away: isAway }));
  F.holes = F.res.anew.groups.flatMap(g => g.holes);
  F.far = farOff();
  F.costs = costsOf();
  const on = new Set(F.res.anew.groups.map(g => g.id));
  // 국내 파일에 섞여 온 해외 배당은, 그 해외 계좌를 새로 만들지 않더라도 배당금만 맞춘다
  F.divs = planDivs({ parts: deals.filter(p => isUsed(p) && (p.side || on.has(homeOf(p) + '|' + p.cls))), rate: day => rateOn(F, day), today: F.today, answers: F.ans.div, anew: acct => F.res.anew.groups.some(g => g.acct === acct), since: sinceOf });
}
// 이 계좌의 손익이 0에서 시작하는 날. 새로 만드는 계좌는 이번에 정한 기준일의 전날
const sinceOf = acct => { const b = F.anew && F.res && F.res.anew.base.get(acct); return b ? b.y0 : appStart(acct); };
const korDay = d => `${d.slice(0, 4) === String(F.year) ? '' : +d.slice(2, 4) + '년 '}${+d.slice(5, 7)}월 ${+d.slice(8)}일`, lineDay = d => d.slice(0, 4) === String(F.year) ? shortDate(d) : longDay(d).slice(2);
const startText = a => a.from ? korDay(a.y0) : `${F.year - 1}년 말`;   // 손익이 0에서 시작하는 날
const beganText = g => !g.first || g.first > F.res.anew.y0 ? '올해' : `${+g.first.slice(2, 4)}년 ${+g.first.slice(5, 7)}월에`;

// 지금 가격(원): 화면의 시세 → 받아 둔 마지막 종가 → 산 값
function priceNow(p) {
  const card = [...holdingsOf(p.key), ...pf.filter(s => s.market === p.market && canonTicker(s.ticker, s.market) === p.ticker)].find(s => px[s.id]);
  if (card) return px[card.id].priceKrw;
  const c = ['KR', 'US'].includes(p.market) && closeOn(F.hist[p.ticker + ':' + p.market] || {}, F.today);
  return c ? c.close * (p.market === 'US' ? usdkrw : 1) : unlOn(F.hist, p, F.today) || p.after.avg * (p.market === 'US' ? p.after.fx || usdkrw : 1);
}
// 새로 만든 뒤 한 계좌의 금년 손익과 그 셈
function gainOf(a) {
  const { y0 } = a, wonAvg = (s, m) => s.avg * (m === 'US' ? s.fx || usdkrw : 1), mine = F.res.plan.positions.filter(p => p.acct === a.acct), keys = new Set(mine.map(p => p.key));
  const all = [...mine, ...[...new Set(pf.filter(s => (s.acct || '') === a.acct && !keys.has(tradeKey(s))).map(tradeKey))].map(key => { const [s] = holdingsOf(key); return { key, ticker: canonTicker(s.ticker, s.market), market: s.market, name: s.name, after: heldState(key) }; })].filter(p => p.after.qty > QTY_EPS);
  const value = total(all, p => p.after.qty * priceNow(p)), held = total(all, p => p.after.qty * wonAvg(p.after, p.market)), div = divBetween(y0, '9999', F.divs.list.filter(d => !d.off), a.acct);
  const gain = value - held - a.set.yearEndPnl + a.set.realized + div, start = a.set.yearEndEval, buys = a.buys + a.restBuys, sells = a.sells + a.restSells;
  return { a, gain, value, held, div, start, buys, sells, other: Math.round(value - start + sells - buys + div - gain) };
}
const cash = v => fmt(Math.round(v)) + '원', dollar = v => (v < 0 ? '-' : '') + '$' + Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }), tone = v => v < 0 ? 'yr-down' : 'yr-up';
const listOf = (l, n = 6) => l.slice(0, n).map(esc).join(', ') + (l.length > n ? ` 외 ${l.length - n}개` : '');
const pair = (left, right, css = '') => `<div class="yr-row"${css && ` style="${css}"`}><span>${left}</span><b style="max-width:66%">${right}</b></div>`;

// 새로 만든 뒤의 앱에서 달러로 센 손익 → Map(계좌 → u). 넣은 뒤에 보일 숫자와 같도록 앱의 계산(usdYear)을 그대로 쓴다. 새로고침하지 않은 옛 화면에는 없다
function dollarsOf(gains) {
  if (typeof usdYear !== 'function' || typeof usdTable !== 'function') return new Map();
  const { res } = F, was = { dividends, px, usdGot }, now = { ...px }, keys = new Set(res.plan.positions.map(p => p.key)), own = new Map(gains.map(({ a }) => [a.acct, a]));
  const cards = res.plan.positions.filter(p => p.after.qty > QTY_EPS).map((p, i) => {
    const [card] = holdingsOf(p.key), id = card ? card.id : 'after' + i, us = p.market === 'US', c = us && closeOn(F.hist[p.ticker + ':US'] || {}, F.today);
    if (!now[id]) now[id] = { priceKrw: priceNow(p), priceLocal: priceNow(p) / (us ? usdkrw : 1), close: c ? c.close : 0 };
    return { id, market: p.market, ticker: p.ticker, name: p.name, acct: p.acct, qty: p.after.qty, avg: p.after.avg, avgFx: p.after.fx || 0 };
  });
  const accts = [...yearAccounts, ...gains.filter(({ a }) => !yearAccounts.some(y => (y.name || '') === a.acct)).map(({ a }) => ({ name: a.acct }))].map(y => {
    const a = own.get(y.name || '');
    if (!a) return y;
    const { flowSet, from, fromPx, fromWas, ...rest } = y;
    return { ...rest, ...a.set, ...(a.from && { from: a.from }) };
  });
  try {
    return onState({ pf: [...pf.filter(s => !keys.has(tradeKey(s))), ...cards], journalLog: res.plan.log, yearAccounts: accts }, () => {
      dividends = F.divs.list.filter(d => !d.off);
      px = now;
      usdGot = { stamp: dataStamp(), of: new Map(gains.filter(({ a }) => a.us && a.mix).map(({ a }) => [a.acct + '|' + a.y0, a.usd0])) };
      return usdYear();
    });
  } finally { ({ dividends, px, usdGot } = was); }
}
// 증권사의 '실현손익'과 앱의 손익이 어떻게 이어지는지
function bridge(g) {
  const { a } = g, us = a.us, fee = a.fee + a.feeUsd;
  const sold = [...a.stocks.values()].sort((x, y) => x.won - y.won), one = s => s.market === 'US' ? dollar(s.amt - s.cost) : won(Math.round(s.amt - s.cost));
  const unknown = [...F.res.anew.mine.values()].filter(k => k.acct === a.acct && k.qty > 0 && k.how === 'guess' && a.stocks.has(k.key));
  return `<div class="check-help">증권사의 '실현손익'은 판 종목만, <b>처음 산 가격</b>부터 셉니다. 앱의 ${F.year}년 손익은 가진 종목까지, <b>${a.from ? korDay(a.from) : `${F.year}년 1월 1일`}</b>부터 셉니다. 그래서 두 숫자는 원래 다릅니다.</div>`
    + pair(us ? '판 종목의 실현손익 (원)' : '판 종목의 실현손익', won(a.set.realized)) + (!us && a.fee ? pair('수수료·세금까지 빼면', won(Math.round(a.set.realized - a.fee))) : '')
    + pair('+ 지금 가진 종목의 평가손익', won(Math.round(g.value - g.held)))
    + pair(`− ${a.from ? korDay(a.y0) : `${F.year - 1}년`}까지 나 있던 손익`, won(a.set.yearEndPnl)) + (g.div ? pair('+ 배당금', won(Math.round(g.div))) : '') + pair(`= ${F.year}년 손익`, `<span class="${tone(g.gain)}">${won(Math.round(g.gain))}</span>`)
    + (fee ? '' : sub('파일에 수수료가 적혀 있지 않아 수수료를 빼지 않은 금액입니다', 'margin-top:6px'))
    + (sold.length ? sub(`앱은 산 가격을 평균으로 셉니다. 먼저 산 것부터 판 것으로 세는 증권사와는 실현손익이 조금 다를 수 있습니다. ${F.year}년 손익은 어느 쪽이든 같습니다`, 'margin-top:6px') : '')
    + (unknown.length ? sub(`산 가격을 모르는 ${unknown.length}종목(${listOf(unknown.map(k => k.name), 3)})은 ${a.from ? korDay(a.y0) : '작년 말'} 종가로 샀다고 보았습니다. 실현손익은 증권사와 다르지만 ${F.year}년 손익은 그대로 맞습니다`, 'margin-top:6px') : '')
    + (sold.length ? fold('sold' + a.acct, `판 종목 ${sold.length}개`, sold.map(s => `<div class="bk-line"><span>${esc(s.name)}</span><span>${fmtQty(s.qty, s.market)} · ${one(s)}</span></div>`).join('')) : '');
}
// 시작 잔고와 거래를 더한 것이 지금 잔고와 같은지
const tailDays = g => { const seen = g.bals.filter(b => b !== g.base || g.from !== 'start').map(b => b.asof).sort().pop() || ''; return g.tail.filter(d => d > seen); };   // 파일에도 지금 잔고에도 담기지 않은 날들
const tailKept = g => { const [d] = tailDays(g); return d ? F.res.anew.kept.filter(x => x.g === g && x.day >= d).length : 0; };
const spanDays = l => lineDay(l[0]) + (l.length > 1 ? ` ~ ${lineDay(l[l.length - 1])}` : '');
function proofOf(a) {
  const { res } = F, mine = res.checks.filter(c => c.k.acct === a.acct && !c.typed && ['ok', 'avg', 'balance'].includes(c.how)), off = mine.filter(c => c.how === 'balance'), both = a.groups.some(g => g.from === 'start' && g.bals.some(b => b !== g.base)), last = a.groups.filter(g => tailDays(g).length).map(g => g.end).sort()[0], upTo = last && !a.groups.some(tailKept) ? `${lineDay(last)}까지의 ` : '', from = a.groups.every(g => g.zero) ? `파일의 ${upTo}거래를 처음부터 더하니` : `${a.from ? '시작' : '1월 1일'} 잔고에 ${upTo}거래를 더하니`, ok = new Set(mine.map(c => c.k.key)).size - new Set(off.map(c => c.k.key)).size;
  if (off.length || !a.groups.length) return '';
  if (both && ok) return sub(`✓ ${from} 지금 잔고와 같습니다 (${ok}종목)`, 'margin-top:8px;color:var(--up)');
  const moved = res.plan.positions.filter(p => p.acct === a.acct && res.anew.mine.has(p.key) && qtyMoved(p)).length;
  return a.groups.every(g => g.from === 'start' && !g.holes.length) && !moved ? sub(`✓ ${from} 지금 앱의 수량과 같습니다`, 'margin-top:8px;color:var(--up)') : '';
}
// 파일이 끝난 뒤 며칠 사이에 사고판 것은 파일에 없다 (길면 '확인할 것'에서 알린다)
const tailNote = a => a.groups.map(g => {
  const days = tailDays(g), n = tailKept(g), late = g.parts.some(p => +p.lag > 0);
  return !days.length || g.tail.length > TAIL_DAYS ? '' : sub(`⏳ ${a.groups.length > 1 ? `${PART_KO[g.cls]}: ` : ''}${spanDays(days)}에 사고판 것은 ${late ? '아직 결제 전이라 ' : ''}파일에 ${late || g.stated ? '없습니다' : '없을 수 있습니다'}. ${n ? `앱에 적어 두신 ${n}건은 넣었습니다. 더 있으면` : '있으면'} <b>지금 잔고</b> 파일도 더해 주세요.`, 'margin-top:8px');
}).join('');
// 앱에 적힌 마지막 며칠의 기록이 지금 잔고에 없을 때 어느 쪽을 따랐는지
const nowNote = a => a.groups.map(g => {
  const part = a.groups.length > 1 ? `${PART_KO[g.cls]}: ` : '', ask = (label, to) => `<div class="check-btns" style="margin-top:4px">${btn(label, 'tail', g.id, to)}</div>`;
  if (!g.events.length && g.parts.some(p => p.whole)) return sub(`${part}거래내역에 사고판 것이 없어, 올해 그대로 가지고 계셨던 것으로 보았습니다.`, 'margin-top:8px');
  if (g.off.length) return sub(`${part}앱에 적힌 거래(${dealNames(g.off)})는 <b>지금 잔고와 맞지 않아</b> 넣지 않았습니다. 잔고 파일을 받은 뒤에 사고판 것이면 ${g.offCan ? '아래를 눌러 주세요.' : '넣은 다음 그 거래만 다시 적어 주세요.'}`, 'margin-top:8px') + (g.offCan ? ask('그 거래도 더하기', 'app') : '');
  return g.after.length ? sub(`${part}${spanDays(g.after)}에 사고판 것은 지금 잔고에 아직 들어 있지 않아 더했습니다.`, 'margin-top:8px') + ask('더하지 않고 잔고대로 하기', 'bal') : '';
}).join('');
// 작년 말 잔고의 날짜 바로 앞 며칠에 사고판 것을 어떻게 셌는지
const eveNote = a => a.groups.filter(g => g.eve && !g.edge && (g.eve.after.length || g.eve.inside.length || g.eve.blind.length)).map(g => {
  const { inside, after, told, id, blind } = g.eve, l = after.length ? after : inside, part = a.groups.length > 1 ? `${PART_KO[g.cls]}: ` : '';
  if (blind.length) return sub(`${part}${spanDays(blind)}에 사고판 것이 있으면 ${lineDay(g.base.asof)} 잔고에 아직 들어 있지 않았을 수 있습니다. 그때는 <b>지금 잔고</b>나 ${korDay(addDay(g.base.asof, -11))}부터의 거래내역도 더해 주세요.`, 'margin-top:8px');
  return sub(`${part}${spanDays(l)}에 사고판 것은 ${lineDay(g.base.asof)} 잔고에 ${after.length ? '아직 들어 있지 않아 더했습니다' : '이미 들어 있어 다시 더하지 않았습니다'}`, 'margin-top:8px') + (told ? `<div class="check-btns" style="margin-top:4px">${btn('다시 고르기', 'edge', id, 'x')}</div>` : '');
}).join('');
// 1월 1일(기준일)에 가진 주식이 없던 계좌로 본 까닭과, 아니면 바꾸는 단추
function zeroNote(a) {
  const { y0 } = F.res.anew, jan = a.from ? korDay(a.y0) : '1월 1일';
  return a.groups.map(g => {
    const part = a.groups.length > 1 ? `${PART_KO[g.cls]}: ` : '', day = g.first && korDay(g.first), none = g.from === 'now' && g.first && ![...g.keys.values()].some(k => k.qty > 0);
    if (none) return sub(`${part}${day}에 거래를 시작한 계좌입니다. 지금 잔고에서 거래를 거꾸로 빼니 그 전에는 주식이 없었습니다`, 'margin-top:8px');
    if (!g.zero) return '';
    // 조회기간이 첫 거래 무렵에야 시작하는 파일이면 그 앞의 거래가 빠졌을 수도 있다
    const cut = g.stated && g.first && g.spans[0][0] > addDay(a.y0, 7) && g.first <= addDay(g.spans[0][0], 7) ? ` 파일에는 ${korDay(g.spans[0][0])}부터의 거래만 있으니, 그 전에 사고판 것이 있으면 그 기간의 거래내역도 더해 주세요.` : '';
    return sub(part + (!day ? `${jan}에 가진 주식이 없던 계좌로 보았습니다.` : `${day}에 거래를 시작한 계좌로 ${g.first <= a.y0 ? `보고, 그때부터의 거래를 이어 ${jan} 수량을 구했습니다.` : '보았습니다. 그래서 1월 1일 잔고가 없어도 됩니다.'}`) + cut, 'margin-top:8px') + `<div class="check-btns" style="margin-top:4px">${btn(g.first && g.first <= y0 ? '그 전부터 있던 계좌입니다' : '작년부터 있던 계좌입니다', 'zero', g.id, '-')}</div>`;
  }).join('');
}
// 계좌의 기준일: 이날부터의 손익을 올해 손익에 넣는다
function sinceBox(a) {
  if (!canFrom()) return '';
  const { min, max } = F.res.anew, y = F.year, jan = `${y}-01-01`, first = a.first && a.first !== jan ? a.first : '';
  return fold('since' + a.acct, `기준일 ${a.from ? `${korDay(a.from)}${a.from === first ? ' (첫 거래일)' : ''}` : '1월 1일'}`, `<div class="check-help">이날부터의 손익을 ${y}년 손익에 넣습니다. 1월 1일보다 앞으로 정하면 그날부터의 거래내역도 있어야 합니다.</div><div class="check-btns">${btn(`${y}년 1월 1일`, 'since', a.acct, '', !a.from)}${first ? btn(`첫 거래일 ${korDay(first)}`, 'since', a.acct, first, a.from === first) : ''}${dateBox('sinceDay', a.from || jan, a.acct, `style="font-size:13px;padding:6px 8px" aria-label="기준일" min="${min}" max="${max}"`)}</div>`);
}
function acctCard(g, was, usd) {
  const { a } = g, u = usd.get(a.acct), y = F.year, old = was.get(a.acct), known = a.rest.filter(x => !x.fresh), left = known.length ? `파일이 없는 ${known.length}종목(${listOf(known.map(x => x.name), 4)})은 앱의 기록으로 계산했습니다` : '';
  const typed = a.typed > 0 && g.start > 0 && Math.abs(a.typed / g.start - 1) > 0.005 ? sub(`앱에 적혀 있던 금액은 ${cash(a.typed)}`, 'text-align:right') : '';
  const late = a.late.length ? fold('late' + a.acct, `파일에 없는 종목 ${a.late.length}개: ${a.from ? korDay(a.y0) : `${y}년 1월 1일`}에도 가지고 계셨나요?`, `<div class="check-help">앱에 직접 넣으신 종목이라 언제 사셨는지 앱이 모릅니다. 체크하면 ${a.from ? '그날' : '1월 1일'}부터의 손익만, 풀면 산 가격부터의 손익을 셉니다.</div>` + a.late.map(x => `<label class="bk-line"><span><input type="checkbox"${x.on ? ' checked' : ''} onchange="broker.act('held',this)" data-id="${esc(x.key)}"> ${esc(x.name)}</span><span>${fmtQty(x.qty, x.market)}</span></label>`).join(''), true) : '';
  return card(`<div style="display:flex;justify-content:space-between;gap:10px"><b>${esc(acctName(a.acct))}</b><span>${y}년 손익</span></div><div class="yr-big ${tone(g.gain)}" style="text-align:right">${won(Math.round(g.gain))}</div>${old ? sub(`지금 앱에는 ${won(Math.round(old.gain))}`, 'text-align:right;margin-bottom:6px') : ''}`
    + pair('지금 평가금액', cash(g.value)) + pair(a.from ? '+ 판 금액' : '+ 올해 판 금액', cash(g.sells)) + pair(a.from ? '− 산 금액' : '− 올해 산 금액', cash(g.buys)) + (g.div ? pair('+ 받은 배당금 (세금 뺀 것)', cash(g.div)) : '') + (Math.abs(g.other) > 1 ? pair('− 입고·출고 등', won(g.other)) : '') + pair(`− ${startText(a)} 평가금액`, cash(g.start)) + typed
    + proofOf(a) + twinNote(a.acct) + bookNote(a.acct) + eveNote(a) + nowNote(a) + tailNote(a) + zeroNote(a) + (left ? sub(left, 'margin-top:6px') : '') + late + sinceBox(a) + (u && u.start !== null ? fold('usd' + a.acct, '달러로 보기: HTS와 견주기', usdTable(u, { year: y, from: a.from }), true) : '') + (u && !u.mixed ? '' : fold('hts' + a.acct, '증권사의 실현손익과 견주기', bridge(g))), '');
}
const baseText = acct => { const b = F.res.anew.base.get(acct); return b && b.from ? korDay(b.y0) : '작년 말'; };   // '작년 말' 또는 기준일의 전날
const closeBoxes = list => '<div class="check-help">이 종목들은 그날의 종가를 찾지 못했습니다. 비워 두면 산 가격으로 계산합니다. 미국 주식은 달러로 적어 주세요.</div>' + list.map(k => {
  const mine = F.ans.close.get(k.key), end = baseText(k.acct);
  return `<div class="bk-avg"><span>${who(k)}<br><small>${end} ${fmtQty(k.qty, k.market)}</small></span><input class="q-box" type="text" inputmode="decimal" data-comma aria-label="${esc(stockLabel(k))} ${end} 종가" oninput="broker.act('closing',this)" data-id="${esc(k.key)}" value="${mine ? fmtNum(mine) : ''}" placeholder="${end} 종가"></div>`;
}).join('') + `<div class="check-btns">${btn('적은 종가로 다시 계산', 'avg')}</div>`;

// 정산한 해처럼 그대로는 새로 만들 수 없을 때
function shutView() {
  const { year, years } = F, open = openYear(), other = years.includes(open) ? btn(`${open}년을 새로 만들기`, 'pick', '', open) : '';
  if (F.shut === 'settled') return warnCard(`${year}년은 이미 정산해 두셨습니다`, `새로 만들려면 먼저 정산을 취소해야 합니다. 새로 만드신 뒤에 📅 연말 정산을 다시 한 번 누르시면 됩니다.`, btn('정산을 취소하고 계속', 'reopen', '', '', true) + other);
  if (F.shut === 'early') return warnCard(`${open}년을 아직 정산하지 않으셨습니다`, `고르신 파일은 ${year}년 거래입니다. ${open}년을 먼저 📅 정산하시면 ${year}년을 새로 만들 수 있습니다. ${open}년을 새로 만들려면 그해의 거래내역을 골라 주세요.`, '');
  return warnCard(`${year}년 거래내역입니다`, `앱에서 새로 만들 수 있는 해는 ${open}년입니다. ${open}년 거래내역을 골라 주세요.`, other);
}
// 거래를 더한 수량이 잔고와 다른 까닭: 파일이 끝난 뒤의 거래이거나, 파일에 빠진 거래이거나, 분할
const missText = list => {
  const { groups } = F.res.anew, tails = [...new Set(list.map(c => c.k.g.id))].map(id => groups.find(g => g.id === id)).filter(g => g && g.tail.length && g.tail.length <= TAIL_DAYS), cut = list.filter(c => c.was.qty > 0 && c.now.qty > 0 && ![0, 1].includes(splitOf(c.now.qty / c.was.qty))).length;
  return `${tails.length ? `파일에 없는 ${spanDays([...new Set(tails.flatMap(g => g.tail))].sort())} 거래이거나, 그 전에 빠진 거래가 있는 것 같습니다.` : '빠진 거래가 있는 것 같습니다.'}${cut ? ` ${cut}개는 주식이 분할된 것일 수 있습니다.` : ''}`;
};
function anewView() {
  const { res } = F, A = res.anew, y = A.year;
  let html = '';
  const warn = (...x) => { html += warnCard(...x); }, quiet = A.waiting.filter(g => !g.parts.length), wrong = A.waiting.filter(g => g.parts.length);
  for (const g of wrong) warn(`'${esc(acctName(g.acct))}' 파일에는 ${y}년 거래가 없습니다`, `${longDay(g.parts[0].range ? g.parts[0].range[0] : '')} ~ ${longDay(g.end)} 거래만 있어 이 계좌는 새로 만들지 않습니다. ${y}년 거래내역을 골라 주세요.`);
  for (const g of quiet) warn(`'${esc(acctName(g.acct))}' ${PART_KO[g.cls]}의 거래내역이 없습니다`, F.parts.some(p => p.whole && p.side && p.cls === g.cls && homeOf(p) === g.acct) ? `넣으신 거래내역에는 배당만 있고 사고판 것이 없는데, 앱에는 ${y}년에 사고판 기록이 있습니다. 사고판 내역이 담긴 파일도 더해 주세요.` : `잔고만으로는 ${y}년 손익을 계산할 수 없습니다. 1월 1일부터 지금까지의 거래내역 파일도 더해 주세요.`, btn(`${y}년에 사고판 적이 없습니다`, 'quiet', g.id));
  html += twinAsks();
  if (!A.groups.length && !html) warn('사고판 기록이 없는 파일입니다', `배당만 적혀 있어 ${y}년을 새로 만들 수 없습니다. 거래내역 파일을 골라 주세요. 배당금만 맞추시려면 위의 '지금 기록에 더하기로 바꾸기'를 눌러 주세요.`);
  if (!A.groups.length) return html;

  const was = yearNow().rows, gains = A.accts.map(gainOf), others = [...rowsLeft().values()].filter(r => !A.accts.some(a => a.acct === r.name)), sum = total(gains, g => g.gain) + total(others, r => r.gain), old = total([...was.values()], r => r.gain);
  html = `<div class="yr-sum">${sub(`파일로 계산한 ${y}년 손익`)}<div class="yr-big ${tone(sum)}" style="font-size:22px">${won(Math.round(sum))}</div>${was.size ? sub(`지금 앱에는 ${won(Math.round(old))}으로 되어 있습니다`) : ''}${others.length ? sub(`파일이 없는 계좌는 그대로 둡니다: ${others.map(r => `${esc(r.name || '미지정')} ${won(Math.round(r.gain))}`).join(', ')}`, 'margin-top:4px') : ''}</div>` + awayView() + html;

  // 확인할 것
  for (const g of A.groups) { const l = A.dropped.filter(x => x.g === g && x.t.type !== 'adjust'), n = l.filter(x => x.twin).length; if (l.length >= 5 && n < l.length * 0.3) warn(`'${esc(acctName(g.acct))}' ${PART_KO[g.cls]}의 파일이 맞나요?`, `앱에 적힌 ${y}년 거래 ${l.length}건 가운데 ${n}건만 이 파일에 있습니다. 다른 계좌의 파일이면 위에서 계좌를 바꿔 주세요. 맞는 파일이면 그대로 두시면 됩니다.`); }
  const late = A.groups.filter(g => g.from === 'now' && !isStart(A.y0, g.base.asof) && !isStart(g.y0, g.base.asof) && g.base.asof < addDay(F.today, -10));
  for (const g of A.groups.filter(g => g.from === 'app')) {
    const { held, short } = g.look, why = F.ans.zero.has(g.id) ? '' : held.length ? `앱에는 있는데 파일에는 산 기록이 없거나 모자란 종목이 ${held.length}개 있어 (${listOf(held, 3)}) 작년부터 있던 계좌로 보았습니다. ` : `산 것보다 더 판 종목이 ${short.length}개 있어 (${listOf(short, 3)}) 작년부터 있던 계좌로 보았습니다. `;
    warn(`'${esc(acctName(g.acct))}' ${PART_KO[g.cls]}의 잔고 파일이 없습니다`, `${why}지금 앱에 적힌 수량에서 파일의 거래를 거꾸로 빼서 ${g.y0 === A.y0 ? '1월 1일' : korDay(g.y0)} 수량을 구했습니다. 앱의 수량이 틀렸을 수 있으니 <b>1월 1일 잔고</b>나 <b>지금 잔고</b> 파일을 더해 주세요.`, btn(`${beganText(g)} 시작한 계좌입니다`, 'zero', g.id, '+'));
  }
  // 작년 말 며칠의 거래가 잔고 파일에 이미 들어 있는지 알 수 없다 → 종목 하나의 지금 수량을 물어보면 안다
  for (const { edge: e, acct, base } of A.groups.filter(g => g.edge)) {
    const day = lineDay(base.asof), what = `${spanDays(e.days)}에 사고판 ${e.n > 1 ? `${e.n}종목이` : '것이'} ${day} 잔고 파일에 이미 들어 있는지 파일만으로는 알 수 없습니다.`;
    if (e.k) warn(`${esc(acctName(acct))} ${esc(e.k.name)}, 지금 몇 ${e.k.cls === 'GOLD' ? 'g' : '주'} 가지고 계신가요?`, `${what} ${e.n > 1 ? '이 종목만 골라 주시면 나머지도 함께 맞춥니다. ' : ''}<b>지금 잔고</b> 파일을 더하시면 묻지 않고 맞춥니다.`, e.picks.map(p => btn(fmtQty(p.qty, e.k.market), 'edge', e.id, JSON.stringify(p.ns))).join('') + btn(e.picks.length > 2 ? '모두 아닙니다' : '둘 다 아닙니다', 'edge', e.id, '-'));
    else warn(`'${esc(acctName(acct))}' ${spanDays(e.days)} 거래를 확인하지 못했습니다`, `${what} 잔고에 들어 있는 것으로 보고 계산했습니다. <b>지금 잔고</b> 파일을 더해 주시면 맞춰 봅니다.`, btn('다시 고르기', 'edge', e.id, 'x'));
  }
  // 파일만 보면 1월 1일에 주식이 없던 계좌인데 앱에는 작년 말 평가금액이 적혀 있다
  for (const { a, start } of gains) {
    const list = a.groups.filter(g => g.zero && !F.ans.zero.has(g.id)), ids = list.map(g => g.id).join('\n'), gap = a.typed - start;
    if (list.length && gap > Math.max(100000, a.typed * 0.05)) warn(`'${esc(acctName(a.acct))}' 계좌는 ${beganText(list[0])} 시작한 계좌인가요?`, `파일로는 ${startText(a)}에 가진 주식이 ${start > 0 ? `${cash(start)}어치입니다` : '없습니다'}. 그런데 앱에는 ${startText(a)} 평가금액이 ${cash(a.typed)}으로 적혀 있습니다. 전부터 있던 계좌면 <b>1월 1일 잔고</b> 파일을 더해 주세요.`, btn(`${beganText(list[0])} 시작한 계좌입니다`, 'zero', ids, '+') + btn('전부터 있던 계좌입니다', 'zero', ids, '-'));
  }
  // 같은 계좌에 파일이 없는 시장의 주식도 있다
  for (const a of A.accts) for (const [cls, list] of groupBy(pf.filter(s => (s.acct || '') === a.acct && s.qty > QTY_EPS && ['KR', 'US'].includes(s.market) && !a.groups.some(g => g.cls === s.market) && !A.waiting.some(g => g.id === a.acct + '|' + s.market)), s => s.market)) warn(`'${esc(acctName(a.acct))}' 계좌의 ${PART_KO[cls]} 파일이 없습니다`, `${list.length}종목(${listOf(list.map(s => s.name || s.ticker), 5)})은 앱의 기록으로 계산합니다. 이 계좌의 ${PART_KO[cls]} 거래내역과 1월 1일 잔고도 함께 고르시면 더 정확합니다.`);
  for (const [acct, list] of groupBy(res.checks.filter(c => c.how === 'balance' && !c.typed && res.anew.mine.has(c.k.key)), c => c.k.acct)) warn(`'${esc(acctName(acct))}' 거래를 더해도 지금 잔고와 다른 종목 ${list.length}개`, `${list.slice(0, 8).map(c => `${esc(c.k.name)}: 거래로는 ${fmtQty(c.was.qty, c.k.market)}, 잔고는 ${fmtQty(c.now.qty, c.k.market)}`).join('<br>')}${list.length > 8 ? `<br>외 ${list.length - 8}개` : ''}<br>${missText(list)} 수량은 잔고에 맞추고, 차이는 그날의 시세로 사고판 것으로 보았습니다.`);
  for (const [acct, list] of groupBy(res.checks.filter(c => c.how === 'balance' && !c.typed && c.now.qty > QTY_EPS && !A.mine.has(c.k.key)), c => c.k.acct)) warn(`'${esc(acctName(acct))}' 지금 잔고에만 있는 종목 ${list.length}개`, `${list.slice(0, 8).map(c => `${esc(c.k.name)} ${fmtQty(c.now.qty, c.k.market)}`).join(', ')}${list.length > 8 ? ` 외 ${list.length - 8}개` : ''}<br>시작 잔고에도 거래내역에도 없습니다. 올해 새로 들어온 것으로 보고, 산 가격부터 손익을 셉니다. 전부터 가지고 있던 것이면 <b>1월 1일 잔고</b>에, 올해 산 것이면 <b>거래내역</b>에 빠진 것이 없는지 봐 주세요.`);
  if (A.more.length) warn(`가진 것보다 더 판 종목 ${A.more.length}개`, `${A.more.slice(0, 8).map(k => `${esc(k.name)}: ${fmtQty(k.more, k.market)} 모자람`).join('<br>')}${A.more.length > 8 ? `<br>외 ${A.more.length - 8}개` : ''}<br>모자란 만큼 작년 말에 가지고 있던 것으로 보았습니다. 빠진 매수 거래나 다른 계좌에서 옮겨 온 주식이 있는지 봐 주세요.`);
  for (const [g, list] of groupBy(F.holes, h => h.g)) {
    const soft = list.filter(h => h.soft), off = res.checks.some(c => c.how === 'balance' && !c.typed && c.k.g.id === g.id), n = total(soft, h => h.n), left = soft.flatMap(h => h.left || []), span = l => l.slice(0, 4).map(h => `${lineDay(h.from)} ~ ${lineDay(h.to)}`).join(', ') + (l.length > 4 ? ` 외 ${l.length - 4}곳` : '');
    if (list.length > soft.length) warn(`'${esc(acctName(g.acct))}' ${span(list.filter(h => !h.soft))} 거래는 어느 파일에도 없습니다`, '그 기간은 앱에 적힌 기록을 씁니다. 그 기간의 거래내역도 더하시면 더 정확합니다.');
    // 조회기간이 적혀 있지 않아 짐작한 것. 지금 잔고와 맞으면 말하지 않는다
    if (soft.length && (n || off || !g.bals.some(b => b.asof > addDay(F.today, -10)))) warn(`'${esc(acctName(g.acct))}' ${span(soft)} 거래가 파일에 하나도 없습니다`, `${lackText(soft.some(h => h.cut))} ${n ? `빠진 것으로 보고, 앱에 적혀 있던 그 기간의 거래 ${n}건을 넣었습니다.` : '사고판 적이 없으면 그대로 두시면 됩니다.'}${left.length ? ` 앱에만 적혀 있던 기록(${dealNames(left)})은 수량이 맞지 않아 넣지 않았습니다.` : ''}`, n ? btn(`그 기간도 조회한 파일입니다: ${n}건 빼기`, 'blank', soft.filter(h => h.n).map(h => g.id + h.from).join('\n')) : '');
  }
  for (const [acct, list] of groupBy(A.thin, t => t.g.acct)) warn(`'${esc(acctName(acct))}' ${list.map(t => +t.month.slice(5) + '월').join(', ')} 거래가 파일에 없습니다`, `앱에는 그달에 ${total(list, t => t.n)}건이 적혀 있습니다. 조회기간에서 빠졌으면 그달의 파일도 더해 주세요.`);
  if (late.length) warn(`'${esc(acctName(late[0].acct))}' 잔고의 기준일이 ${longDay(late[0].base.asof)}입니다`, '1월 1일이나 지금의 잔고가 아니면 그날부터 거꾸로 계산합니다. 날짜가 맞는지 위에서 확인해 주세요.');
  const twice = F.parts.filter(p => p.t.type === 'balance' && isUsed(p)).flatMap(p => p.rows.filter(r => r.unsure));
  if (twice.length) warn(`잔고 파일에 두 번 적힌 종목 ${twice.length}개`, `${listOf(twice.map(r => r.name || r.ticker))}. 두 줄을 더해야 할지 한 줄만 세야 할지 알 수 없어, 거래와 이어지는 쪽으로 골랐습니다. 수량을 확인해 주세요.`);
  if (F.far.length) warn(`단가가 그날 시세와 크게 다른 거래 ${F.far.length}건`, `${F.far.slice(0, 5).map(({ x, close }) => `${shortDate(x.day)} ${esc(x.name || x.ticker)}(${esc(x.ticker)}) ${fmtPx(x.price, x.market)}, 그날 종가 ${fmtPx(close, x.market)}`).join('<br>')}<br>종목이나 칸을 잘못 읽었을 수 있습니다. 그 뒤에 주식이 분할된 종목이면 괜찮습니다.`);
  for (const w of res.warns) if (!A.more.some(k => k.key === w.k.key)) warn(`${esc(w.k.name)}: 판 수량이 ${fmtQty(w.need, w.k.market)} 많습니다`, '가지고 있던 것보다 많이 판 것으로 나옵니다. 빠진 매수가 있는지 확인해 주세요.');
  const typed = A.noClose.filter(k => k.qty > 0);
  if (typed.length) html += fold('close', `${[...new Set(typed.map(k => baseText(k.acct)))].join(', ')} 종가를 적어 주세요 ${typed.length}개`, closeBoxes(typed), true);

  html += splitsView(A.splits) + straysView();

  const usd = dollarsOf(gains);
  html += head('계좌별 결과') + gains.map(g => acctCard(g, was, usd)).join('');
  if (res.noAvg.length) html += fold('avg', `산 가격을 모르는 종목 ${res.noAvg.length}개 (안 적으셔도 됩니다)`, avgBoxes(res.noAvg, true), res.noAvg.some(a => a.answer));

  // 펼쳐 볼 것
  const told = [...F.ans.now.keys()].map(key => ({ k: { key } })), moved = res.plan.positions.filter(qtyMoved), same = res.plan.positions.filter(p => A.groups.some(g => g.id === p.acct + '|' + clsOf(p)) && p.after.qty > QTY_EPS && !moved.includes(p)), byValue = (a, b) => b.v0 - a.v0;
  if (moved.length) html += fold('moved', `지금 앱과 수량이 달라지는 종목 ${moved.length}개`, '<div class="check-help">증권사 앱의 잔고와 같은지 봐 주세요. 다르면 눌러서 실제 수량을 적으실 수 있습니다.</div>' + moved.map(p => stockRow(p, [], told)).join(''), true);
  if (same.length) html += fold('same', `수량이 그대로인 종목 ${same.length}개`, same.map(p => stockRow(p, [], told)).join(''));
  const first = [...A.mine.values()].filter(k => k.qty > 0).sort(byValue);
  const own = A.accts.some(a => a.from), older = A.groups.some(g => g.y0 < A.y0);   // 기준일을 정한 계좌가 있는지, 지난해의 거래부터 담는 계좌가 있는지
  if (first.length) html += fold('first', `${own ? '시작할 때' : `${y}년 1월 1일에`} 가지고 있던 종목 ${first.length}개`, `<div class="check-help">${A.groups.some(g => g.from !== 'start') ? '1월 1일 잔고 파일이 없는 계좌는 지금 수량에서 올해 거래를 거꾸로 빼서 구한 것입니다.' : `${own ? '기준일 전날의' : '작년 말'} 종가로 계산한 평가금액입니다.`}</div>` + first.map(k => `<div class="bk-line"><span>${esc(k.name)}${A.accts.length > 1 ? `<br>${esc(acctName(k.acct))}` : ''}${own ? ` ${baseText(k.acct)}` : ''}</span><span>${fmtQty(k.qty, k.market)} × ${k.p0 ? fmtPx(k.p0.close, k.market) : '종가 모름'}<br>${cash(k.v0)}</span></div>`).join(''));
  const byDay = (a, b) => a.day < b.day ? -1 : a.day > b.day ? 1 : 0, line = ({ t, day }) => `<div class="bk-line"><span>${lineDay(day)} ${esc(t.name || t.ticker)}</span><span>${t.type === 'adjust' ? `수량 맞춤 ${fmtQty(t.qty, t.market)}` : `${side(t.type)} ${at(t, t.market)}`}</span></div>`, rows = l => [...l].sort(byDay).slice(0, 300).map(line).join('') + (l.length > 300 ? sub(`… 나머지 ${l.length - 300}건`) : '');
  if (A.kept.length) html += fold('kept', `파일이 담지 않은 날의 앱 기록 ${A.kept.length}건은 남깁니다`, rows(A.kept));
  if (A.dropped.length) html += fold('dropped', `지우는 앱 기록 ${A.dropped.length}건`, `<div class="check-help">${older ? '' : `${y}년에 `}앱에 적어 두신 기록입니다. 파일의 거래로 바뀝니다. ${older ? '그 앞의' : `${y - 1}년까지의`} 기록은 일지에 남기고 수량에는 세지 않습니다.</div>` + rows(A.dropped));
  if (A.memos.length) warn(`옮길 곳이 없어 지워지는 메모 ${A.memos.length}개`, A.memos.slice(0, 10).map(e => `${shortDate(e.date)} ${esc(e.desc.slice(0, 80))}`).join('<br>'));
  return html;
}

// ③ 새로 만들기
async function putAnew() {
  const { res, divs, hist, mixed } = F, A = res.anew, y = A.year, names = A.accts.map(a => `'${acctName(a.acct)}'`).join(', '), own = A.accts.filter(a => a.from).map(a => `'${acctName(a.acct)}' 계좌는 ${korDay(a.from)}부터 셉니다`), older = A.groups.some(g => g.y0 < A.y0);
  if (!await confirmFresh(`${names} 계좌의 ${y}년을 파일로 새로 만듭니다.\n${own.map(t => t + '.\n').join('')}\n지금 앱에 적힌 ${older ? '이 계좌의' : `${y}년`} 기록 ${A.dropped.length}건은 파일의 거래로 바뀝니다. 다른 계좌${older ? '의' : `와 ${y - 1}년까지의`} 기록은 그대로 둡니다.\n누른 뒤에도 바로 되돌릴 수 있습니다.`)) return;
  if (!await keepUndo(`${y}년 새로 만들기`, true, { adds: true })) return;
  const before = yearNow().rows, div0 = divNow(), was = total([...before.values()], r => r.gain), gains = A.accts.map(gainOf), now = total(gains, g => g.gain) + total([...rowsLeft().values()].filter(r => !A.accts.some(a => a.acct === r.name)), r => r.gain), moved = res.plan.positions.filter(qtyMoved).length;
  const ok = saveTogether(() => {
    withYears(() => {
      applyPlan(res.plan);
      if (mixed) mixed.save();
      for (const a of A.accts) {
        const ya = yearAcct(a.acct, a.us);
        Object.assign(ya, a.set);
        delete ya.flowSet;
        if (canFrom()) dropFrom(ya);
        if (a.from) Object.assign(ya, { from: a.from, fromPx: a.px }); else if (F.ans.from.has(a.acct)) ya.from = '';   // '' = 1월 1일로 정해 둠
      }
      saveYear();
      if (divs.changed || divs.quiet) changeDivs(() => splitDivs(divs.list));
    });
    keepApart();
    if (res.freed) { journalBaseline = null; saveBaseline(); checkCache = null; }
    redoDivs();
    for (const d of dailyPnl) if (res.plan.links.has(d.journalId)) d.journalId = res.plan.links.get(d.journalId);
    const days = redraw(A, hist), first = new Map([...journalLog].reverse().filter(e => (e.trades || []).some(t => t.type !== 'adjust' && !t.noEffect)).map(e => [e.date, e.id]));
    if (days.length) dailyPnl = [...dailyPnl.filter(d => d.date <= A.y0 || d.date > days[days.length - 1].date), ...days.map(d => ({ ...d, missed: false, ...(first.has(d.date) && { journalId: first.get(d.date) }) }))].sort((a, b) => a.date < b.date ? -1 : 1);
    saveDailyPnl();
    cleanDailyLinks();
    snapshotDailyPnl();
  }, `${y}년을 새로 만들지`);
  if (!ok) { plan(); halt('저장 공간이 부족해 넣지 못했습니다. 앱의 기록은 그대로입니다'); return; }
  if (yrKept && yrKept.year === y && yrKept.typed && yrKept.typed.qty) for (const p of res.plan.positions) yrKept.typed.qty.delete(p.key);   // 정산 화면에 직접 적어 둔 연말 수량은 옛 기록에 맞춘 것이다
  keepMemo();
  render();
  sealUndo();
  const n = total(A.groups, g => total(g.parts, p => p.events.filter(x => isTrade(x) && x.day > g.y0).length));
  // 처음에는 확인 화면의 금액으로, 새 종목의 시세와 배당까지 받은 뒤에는 앱에 보이는 금액으로 적는다
  const note = takeYearNote(), lines = live => {
    const rows = live && pf.every(s => px[s.id]) ? yearNow().rows : null, sum = rows ? total([...rows.values()], r => r.gain) : now, div = divNow(), one = ({ a, gain }) => { const o = before.get(a.acct), r = rows && rows.get(a.acct); return `${acctName(a.acct)}: ${o ? `${won(Math.round(o.gain))} → ` : ''}${won(Math.round(r ? r.gain : gain))}`; };
    return [`${y}년을 파일로 새로 만들었습니다`, `${y}년 손익 ${before.size ? `${won(Math.round(was))} → ` : ''}${won(Math.round(sum))}`, ...(A.accts.length > 1 || before.size > 1 ? gains.map(one) : []),
      live && div !== div0 && `그 가운데 배당금 ${cash(div0)} → ${cash(div)}`, `거래 ${n}건을 넣었습니다${moved ? `. 수량이 달라진 종목은 ${moved}개입니다` : ''}`, mixed && mixedNote(mixed), ...own, '금년 손익 그래프도 1월 1일부터 그날그날의 종가로 다시 그렸습니다',
      settleDue() === y && `이제 첫 화면의 '📅 ${y}년 연말 정산'을 누르시면 ${y}년이 확정됩니다`, ...note];
  };
  const mine = F = { ...fresh(), step: 'done', prev: F, done: lines() }, again = () => { if (F === mine && F.step === 'done') { F.done = lines(true); draw(); } };
  turn++;
  draw();
  freshPrices().then(() => { again(); return divJob; }).then(again).catch(() => null);
}
// 마침 시세를 받는 중이면 그것은 옛 종목들의 것이므로, 끝난 뒤에 다시 받는다
async function freshPrices() {
  for (let n = 0; refreshing && n < 100; n++) await new Promise(done => setTimeout(done, 300));
  await refreshAll();
}
// ── 8-4. 계좌마다 칸을 나눠 넣는 화면 ──
// 1월 1일 잔고 · 거래내역 · 지금 잔고를 따로 받는다. 어느 계좌의 무슨 파일인지 짐작하지 않고 넣은 칸을 따르고, 파일의 내용이 칸과 어긋나 보이면 계산하기 전에 묻는다
// F.box = 파일 → 넣은 칸 { acct, kind: 'start' | 'deals' | 'now', name: 파일 이름, sure: 맞다고 답한 것들, want: 답한 표의 종류, was: 옮기기 전의 칸 }
const boxOf = x => (F.slots && F.box.get(x.from)) || null;
const slotYear = () => F.anew ? yearFor(F.parts.flatMap(p => p.recs).filter(isTrade).map(x => x.day)).year : openYear();
const slotName = (kind, y = slotYear()) => kind === 'start' ? `${y}년 1월 1일 잔고` : kind === 'now' ? '지금 잔고' : F.anew ? `${y}년 거래내역` : '거래내역';
const recordsIn = acct => [...pf, ...journalLog.flatMap(e => e.trades || [])].filter(s => s.ticker && s.market !== 'MANUAL' && (s.acct || BARE) === acct);
const ownsCls = (acct, cls) => recordsIn(acct).some(s => clsOf(s) === cls) || F.tables.some(x => x.main === cls && (boxOf(x) || {}).acct === acct);
// 칸을 보여 줄 계좌. 비상장만 든 계좌는 넣을 파일이 없다
const slotAccts = () => [...new Set([...acctList().filter(a => recordsIn(a).length || !pf.some(s => s.acct === a)), ...(recordsIn(BARE).length ? [BARE] : []), ...F.extra, ...[...F.box.values()].map(b => b.acct)])];
// 이 표에 가장 많이 든 시장 (배당만 든 표는 '')
function mainCls(x) {
  const n = [...groupBy(F.parts.filter(p => p.x === x && p.cls !== 'X'), p => p.cls)].map(([cls, l]) => [cls, total(l, p => p.t.type === 'balance' ? p.recs.length : p.recs.filter(r => isTrade(r) || isMove(r)).length)]).sort((a, b) => b[1] - a[1])[0];
  return n && n[1] ? n[0] : '';
}
// 칸에 넣은 파일의 조각이 갈 계좌. 그 계좌에 없는 시장의 것이 섞여 있으면(키움 국내 파일에 들어온 해외 배당) 같은 증권사의 그 시장 계좌로 보내고, 알 수 없으면 '' (묻는다)
// 계좌번호가 여럿 적힌 표는 칸 하나로 정할 수 없어 undefined (번호마다 짐작한다)
function acctByBox(p) {
  const b = boxOf(p.x);
  if (!b || p.cls === 'X' || new Set(F.parts.filter(q => q.x === p.x && q.cls === p.cls).map(q => last3(q.no)).filter(Boolean)).size > 1) return;
  if (p.x.main === p.cls || ownsCls(b.acct, p.cls)) return b.acct;
  const mine = new Set(p.recs.map(r => r.ticker).filter(Boolean)), list = slotAccts().filter(a => a !== b.acct && ownsCls(a, p.cls)), kin = list.filter(a => ownName(a) && ownName(a) === ownName(b.acct)), near = kin.length ? kin : list;
  const has = a => recordsIn(a).some(s => mine.has(canonTicker(s.ticker, s.market))) || F.parts.some(q => q.cls === p.cls && q !== p && (boxOf(q.x) || {}).acct === a && q.recs.some(r => mine.has(r.ticker))), hit = near.length > 1 ? near.filter(has) : near;
  return hit.length === 1 ? hit[0] : !recordsIn(b.acct).length || p.recs.some(r => isTrade(r) || isMove(r)) ? b.acct : '';
}
// 칸이 알려 주는 잔고의 날짜. 작년 말 잔고에 지금 가격이 적혀 나오는 화면도 있어 가격만으로는 뒤집지 않고, 거래와도 어긋날 때만 '' (묻는다)
function dayByBox(p, deals) {
  const { kind, sure } = boxOf(p.x), y0 = yearEnd(F.year - 1), told = p.told || '', early = told && isStart(y0, told), [a, b] = sure.has('day') ? [0, 0] : dayFits(p, deals), by = dayByPrice(p);
  if (kind === 'start') return early ? told : by && by !== y0 && b > a * 3 ? '' : y0;
  if (kind === 'now') return told && !early && told <= F.today ? told : by === y0 && a > b * 3 ? '' : nowDay(p);
  return (!p.soft && told) || balanceDay(p, deals);
}
// 두 표에 똑같이 적힌 것의 수
const deedsOf = x => x.t.type === 'balance' ? x.t.out.map(r => [r.isin || r.code || r.name, r.qty].join('|')) : (x.t.trades || []).map(r => [r.day, r.isin || r.code || r.name, r.kind, r.qty, r.price].join('|'));
// 칸과 어긋나 보이는 파일 → { why, text, to: [[계좌, 칸, 단추 글]], keep: 그대로 둘 때의 단추 글 }
function doubtOf(id) {
  const b = F.box.get(id), list = F.tables.filter(x => x.from === id && x.t.type), want = b.kind === 'deals' ? 'trades' : 'balance', y0 = yearEnd(slotYear() - 1), ask = why => !b.sure.has(why), move = (acct, kind) => [acct, kind, acct === b.acct ? `'${slotName(kind)}' 칸으로 옮기기` : `'${acctName(acct)}' 칸으로 옮기기`];
  if (!list.length) return null;
  if (ask('type') && !list.some(x => x.t.type === want)) return { why: 'type', text: want === 'trades' ? '거래내역이 아니라 잔고 파일로 보입니다' : '잔고가 아니라 거래내역 파일로 보입니다', to: (want === 'trades' ? F.anew ? ['start', 'now'] : ['now'] : ['deals']).map(k => move(b.acct, k)), keep: want === 'trades' ? '거래내역이 맞습니다' : '잔고가 맞습니다' };
  const dates = F.parts.filter(p => p.x.from === id && p.t.type === 'balance' && p.asof), firm = dates.find(p => !p.soft) || {}, late = dates.find(p => isStart(y0, p.asof) && daysApart(p.asof, F.today) > 10);
  if (F.anew && ask('day') && b.kind === 'start' && firm.asof && !isStart(y0, firm.asof)) return { why: 'day', text: `${longDay(firm.asof)} 기준이라고 적힌 잔고입니다`, to: [move(b.acct, 'now')], keep: '1월 1일 잔고가 맞습니다' };
  if (F.anew && ask('day') && b.kind === 'now' && late) return { why: 'day', text: `${longDay(late.asof)}의 잔고로 보입니다`, to: [move(b.acct, 'start')], keep: '지금 잔고가 맞습니다' };
  const cls = (list.find(x => x.main) || {}).main, mine = recordsIn(b.acct), other = cls && slotAccts().filter(a => a !== b.acct && recordsIn(a).some(s => clsOf(s) === cls));
  if (ask('acct') && cls && mine.length && !mine.some(s => clsOf(s) === cls) && other.length) return { why: 'acct', text: `${PART_KO[cls]} 파일인데, '${acctName(b.acct)}'에는 ${PART_KO[cls]} 기록이 없습니다`, to: other.map(a => move(a, b.kind)), keep: `'${acctName(b.acct)}' 파일이 맞습니다` };
  // 증권사 화면에서 계좌나 날짜를 바꾸지 않고 다시 저장하면 같은 내용이 두 칸에 들어간다. 나중에 넣은 쪽에 적는다
  if (ask('same')) for (const x of list) for (const y of F.tables.slice(0, F.tables.indexOf(x))) {
    const at = boxOf(y);
    if (!at || y.from === id || y.t.type !== x.t.type || (at.acct === b.acct && (x.t.type !== 'balance' || at.kind === b.kind))) continue;
    const mine = new Set(deedsOf(x)), theirs = new Set(deedsOf(y)), n = [...mine].filter(d => theirs.has(d)).length, all = n === mine.size && n === theirs.size;
    if (at.acct === b.acct ? !all || !F.tables.some(z => z.t.type === 'trades' && (boxOf(z) || {}).acct === b.acct && z.t.trades.length) : x.t.type === 'balance' ? !all || n < 2 : n < 3 || n < Math.min(mine.size, theirs.size) / 2) continue;
    return { why: 'same', text: at.acct === b.acct ? `'${slotName(at.kind)}' 칸의 파일과 내용이 똑같습니다. 날짜를 바꾸지 않고 저장한 파일인지 봐 주세요` : `'${acctName(at.acct)}' 칸의 파일과 ${all ? '내용이 똑같습니다' : `거래 ${n}건이 똑같습니다`}. 계좌를 바꾸지 않고 저장한 파일인지 봐 주세요`, to: [], keep: '둘 다 맞습니다' };
  }
  return null;
}
// 파일 하나를 어떻게 읽었는지 한두 줄로
function readText(id) {
  const b = F.box.get(id), bad = F.bad.find(x => x.id === id), parts = F.parts.filter(p => p.x.from === id), span = l => { const d = l.map(r => r.day).filter(Boolean).sort(), t = v => v.slice(0, 4) === String(slotYear()) ? shortDate(v) : longDay(v).slice(2); return d.length ? ` · ${t(d[0])} ~ ${t(d[d.length - 1])}` : ''; };
  if (bad) return `<span style="color:var(--gold)">${esc(bad.why)}</span>`;
  const out = parts.filter(p => p.cls !== 'X').map(p => {
    const T = p.recs.filter(isTrade).length, M = p.recs.filter(isMove).length, D = p.recs.filter(isDiv).length, to = acctByBox(p), stray = to !== undefined && to !== b.acct;
    const what = p.t.type === 'balance' ? `${PART_KO[p.cls]} ${p.recs.length}종목${p.asof ? ` · ${longDay(p.asof)}` : ''}` : `${PART_KO[p.cls]} ${[T && `거래 ${T}건`, M && `입고·분할 ${M}건`, D && `배당 ${D}건`].filter(Boolean).join(' · ')}`;
    return stray ? `${what} → ${to ? `'${esc(acctName(to))}'에 넣습니다` : '<span style="color:var(--gold)">어느 계좌 것인지 다음 화면에서 골라 주세요</span>'}` : `<span style="color:var(--up)">✓</span> ${what}${p.t.type === 'balance' ? '' : span(p.recs)}`;
  });
  if (parts.some(p => p.cls === 'X')) out.push('다른 나라 주식은 넣지 않습니다');
  if (F.tables.some(x => x.from === id && !isReady(x))) out.push('<span style="color:var(--gold)">읽은 내용을 다음 화면에서 확인해 주세요</span>');
  if (b.was) out.push(`${esc(b.was)} 칸에서 옮겼습니다`);
  return out.join('<br>') || '넣을 거래가 없는 파일입니다';
}
function slotRow(acct, kind, y) {
  const files = [...F.box].filter(([, b]) => b.acct === acct && b.kind === kind);
  return `<div class="bk-slot"><b>${slotName(kind, y)}</b><label>${files.length ? '더 고르기' : '파일 고르기'}<input type="file" multiple aria-label="${esc(`${acctName(acct)} ${slotName(kind, y)}`)}" data-id="slot" data-more="${esc(JSON.stringify([acct, kind]))}" onchange="broker.act('file',this)"></label></div>` + files.map(([id, b]) => {
    const d = doubtOf(id);
    return `<div class="bk-got"><span>📄 ${esc(b.name)}<br>${readText(id)}</span><button ${on('unslot', id)} aria-label="${esc(b.name)} 빼기">✕</button></div>` + (d ? `<div class="bk-odd">${esc(d.text)}<div class="check-btns">${d.to.map(([a, k, label]) => btn(label, 'toslot', id, JSON.stringify([a, k]))).join('')}${btn(d.keep, 'sure', id, d.why)}</div></div>` : '');
  }).join('') + twinHint(acct, kind);
}
function slotsView() {
  const y = slotYear(), kinds = acct => F.anew || [...F.box.values()].some(b => b.acct === acct && b.kind === 'start') ? ['start', 'deals', 'now'] : ['deals', 'now'], accts = slotAccts(), has = (a, k) => [...F.box.values()].some(b => b.acct === a && b.kind === k), odd = [...F.box.keys()].filter(id => doubtOf(id)).length;
  const line = (t, text) => `<div class="bk-tip"><b>${t}</b><span>${text}</span></div>`;
  return (F.note ? `<div class="notice">${esc(F.note)}</div>` : '') + `<div class="bk-mode"><span><b>${F.anew ? `${y}년을 파일로 새로 만들기` : '지금 기록에 더하기'}</b></span></div>
    <div class="check-help" style="font-size:13px;color:var(--text2)">계좌마다 칸에 맞춰 파일을 넣어 주세요. 한 칸에 파일을 여러 개 넣어도 됩니다. 파일이 없는 계좌는 비워 두시면 그대로 둡니다.</div>
    ${F.anew ? line('1월 1일 잔고', `${y - 1}년 12월 31일 잔고도 됩니다. 그 뒤에 시작한 계좌는 비워 두세요`) + line('거래내역', `여러 개를 한꺼번에 골라도 됩니다. ${y - 1}년 12월 20일부터 받으시면 연말 며칠의 거래까지 정확합니다`) : line('거래내역', '여러 개를 한꺼번에 골라도 되고, 전에 넣은 기간과 겹쳐도 됩니다')}
    ${line('지금 잔고', '수량이 맞는지 확인합니다. 되도록 꼭 넣어 주세요')}
    ${accts.map(a => `<div class="check-item bk-acct"><b>${esc(acctName(a))}</b>${kinds(a).map(k => slotRow(a, k, y)).join('')}${has(a, 'deals') && !has(a, 'now') ? sub('지금 잔고를 넣지 않으면 수량이 맞는지 확인하지 못합니다', 'color:var(--gold)') : ''}</div>`).join('')}
    <button class="btn-secondary" style="padding:10px;font-size:13px;margin:0" ${on('newslot')}>+ 다른 계좌</button>
    ${odd ? `<div class="check-help" style="margin-top:14px;color:var(--gold)">확인할 파일이 ${odd}개 있습니다. 위에서 골라 주세요.</div>` : ''}
    <button class="q-save" ${on('count')}${F.tables.length && !odd ? '' : ' disabled'}>계산하기</button><div class="check-help" style="text-align:center;margin-top:8px">무엇이 바뀌는지 먼저 보여 드립니다. 아직 앱에 넣지 않습니다</div>${howText()}`;
}
// 파일을 빼거나 다른 칸으로 옮기면, 그 파일에 골라 둔 계좌와 날짜도 잊는다
const forgetFile = id => { for (const k of F.set.keys()) if (k.startsWith(id + '/')) F.set.delete(k); };
const rereadBox = id => { const { want } = F.box.get(id); for (const x of F.tables) if (x.from === id) Object.assign(x, { t: understand(x.table, F.forms, want), want, fine: false }); };
function dropFile(id) {
  forgetFile(id);
  F.box.delete(id);
  for (const k of ['tables', 'locked']) F[k] = F[k].filter(x => (x.from || x.id) !== id);
  F.bad = F.bad.filter(b => b.id !== id);
}
function toSlots(note = '') { Object.assign(F, { step: 'slots', slots: true, note, err: '', shut: '', edit: '' }); sort(); draw(); const m = document.querySelector('#journal-modal .modal'); if (m) m.scrollTop = F.top || 0; F.top = 0; }
// 계산한 화면에서 보여 주는 파일들: 확인할 것이 있는 파일만 펴고 나머지는 접어 둔다
function slotFiles() {
  const open = x => !isReady(x) || F.parts.some(p => p.x === x && p.cls !== 'X' && (!p.acct || (p.vague && isUsed(p)) || unsureDay(p))), ok = F.tables.filter(x => !open(x));
  return F.tables.filter(open).map(tableCard).join('') + `<div class="bk-mode" style="margin-top:4px"><span>파일 ${new Set(F.tables.map(x => x.from)).size}개를 읽었습니다</span>${btn('파일 더하거나 바꾸기', 'slots')}</div>` + (ok.length ? fold('files', '파일마다 읽은 내용', ok.map(tableCard).join('')) : '');
}
// ── 8-5. 한 계좌에 파일이 여럿일 때 ──
// 잔고: 나누어 저장한 것이나 증권사 계좌 둘의 것이면 더하고, 같은 계좌의 잔고를 다시 받은 것이면 새것 하나만 쓴다.
//   어느 쪽인지는 거래를 더하고 빼 본 것과 앱의 수량으로 가린다. 모르면 묻고, 답하기 전에는 넣지 않는다
// 거래내역: 겹친 거래는 한 번만 센다. 증권사 계좌가 서로 다른 파일이면 똑같아 보이는 거래도 저마다 센다 (p.apart)
const noOf = p => p.apart || p.no, oneBook = parts => !parts.some(p => p.mute) && !parts.some(a => parts.some(b => otherAcct(noOf(a), noOf(b))));   // oneBook = 모두 한 증권사 계좌의 파일로 볼 수 있는지 (아니면 파일의 잔고수량은 앱의 수량이 아니다)
const rowId = r => r.ticker + ':' + r.market, sameNum = (a, b) => Math.abs(a - b) < QTY_EPS, qtyMap = rows => new Map([...groupBy(rows.filter(r => r.ticker), r => r.ticker)].map(([t, l]) => [t, total(l, r => r.qty)]));
function sumRows(rows) {
  return [...groupBy(rows, rowId).values()].map(l => {
    if (l.length < 2) return l[0];
    const qty = cleanQty(total(l, r => r.qty)), cost = total(l, r => r.avg * r.qty), all = k => l.every(r => r[k] > 0);
    return { ...l[0], qty, avg: all('avg') ? cost / qty : 0, fx: all('avg') && all('fx') ? total(l, r => r.avg * r.qty * r.fx) / cost : 0, avgWon: all('avgWon') ? total(l, r => r.avgWon * r.qty) / qty : 0, unsure: l.some(r => r.unsure) };
  });
}
// 기간이 겹치는 거래 파일 둘에 서로 없는 거래가 많으면 다른 증권사 계좌의 것이다 → 파일마다 묶음 번호 (모두 한 계좌로 보이면 null)
// two = 증권사 계좌가 둘인 것을 잔고로 이미 안다. link = 겹친 거래가 한 건뿐이라 우연인지 모르는 파일도 같은 계좌의 것으로 본다
function booksOf(deals, two, link) {
  const trades = deals.map(p => p.events.filter(isTrade)), ends = trades.map(l => { const d = l.map(x => x.day).sort(); return [d[0], d[d.length - 1]]; }), divs = deals.map(p => p.recs.filter(isDiv)), pairs = [];
  const daily = l => [...groupBy(l, t => [t.day, t.ticker, t.kind].join('|')).values()].map(l => ({ ...l[0], qty: total(l, t => t.qty) }));
  const match = (x, y, same) => { const rest = [...y]; return x.filter(t => { const k = rest.findIndex(o => o.ticker === t.ticker && o.kind === t.kind && same(t, o)); return k >= 0 && rest.splice(k, 1); }).length; };
  for (let i = 0; i < deals.length; i++) for (let j = 0; j < i; j++) {
    if (otherAcct(deals[i].no, deals[j].no)) { pairs.push({ i, j, other: true }); continue; }
    const a = ends[i][0] > ends[j][0] ? ends[i][0] : ends[j][0], b = ends[i][1] < ends[j][1] ? ends[i][1] : ends[j][1], [p, q] = [i, j].map(n => trades[n].filter(t => t.day >= a && t.day <= b)), [x, y] = [p, q].map(daily), n = Math.min(x.length, y.length), raw = Math.min(p.length, q.length);
    // 똑같은 배당금은 같은 계좌의 파일이라는 근거로만 쓴다 (화면마다 세전·세후나 날짜가 달라, 다르다고 다른 계좌인 것은 아니다)
    const pays = match(divs[i], divs[j], (t, o) => t.day === o.day && t.cur === o.cur && t.net > 0 && sameNum(t.net, o.net));
    if (!n) { if (pays) pairs.push({ i, j, n: 0, hit: 0, miss: 0, weight: pays }); continue; }
    // 마지막 날 도중에 받은 파일에는 그날의 거래가 덜 들어 있다
    const early = (t, o) => t.day === b && o.day === b && (ends[i][1] === b && t.qty < o.qty || ends[j][1] === b && o.qty < t.qty);
    const fills = match(p, q, (t, o) => t.day === o.day && sameNum(t.qty, o.qty) && samePrice(t.price, o.price, t.market)), days = match(x, y, (t, o) => t.day === o.day && (sameNum(t.qty, o.qty) || early(t, o)));
    const hit = Math.max(days, fills / raw * n), near = Math.max(hit, match(x, y, (t, o) => sameNum(t.qty, o.qty) && daysApart(t.day, o.day) <= 5));   // near = 날짜 칸이 달라 며칠씩 밀린 것도 같은 것으로 센다
    pairs.push({ i, j, n, hit, miss: n - near, few: raw < 2 && hit > 0 && (ends[i][0] >= ends[j][0] && ends[i][1] <= ends[j][1] || ends[j][0] >= ends[i][0] && ends[j][1] <= ends[i][1]), weight: Math.max(fills, days) + pays });
  }
  const odd = l => { const miss = total(l, o => o.miss), n = total(l, o => o.n); return miss >= 2 && miss * 3 >= n; }, seen = pairs.filter(o => !o.other);
  if (!two && !pairs.some(o => o.other) && !seen.some(o => odd([o])) && !odd(seen)) return null;
  // 계좌가 둘이면 거의 다 같아야 같은 계좌의 파일이다. 같은 거래가 많은 짝부터 잇고, 다른 계좌로 보이는 짝이 한 묶음에 들어가게 되면 잇지 않는다
  const differ = pairs.filter(o => o.other || o.hit < o.n * 0.8), book = deals.map((p, i) => i);
  for (const o of seen.filter(o => !differ.includes(o) && (link || !o.few)).sort((a, b) => b.weight - a.weight)) {
    const [from, to] = [book[o.i], book[o.j]];
    if (from !== to && !differ.some(d => [book[d.i], book[d.j]].sort().join() === [from, to].sort().join())) book.forEach((b, k) => { if (b === from) book[k] = to; });
  }
  return differ.length ? book : null;
}
function gatherBalances() {
  const y0 = F.anew ? yearEnd(F.year - 1) : '';
  F.twins = [];
  for (const p of F.parts) {
    Object.assign(p, { apart: '', mute: false });
    if (p.t.type !== 'balance') continue;
    p.rows = holdRows(p);
    p.undated = !!y0 && isStart(y0, p.asof) && !datedPrice(p);
    if (p.undated) p.rows = p.rows.map(r => ({ ...r, now: 0 }));
  }
  return [...groupBy(F.parts.filter(p => isUsed(p) && !p.vague), p => homeOf(p) + '|' + p.cls).values()].flatMap(list => settleTwins(list, y0));
}
const touched = p => +p.x.from.split('|').pop() || 0, nearAvg = (a, b, tol = 0.01) => a.avg > 0 && b.avg > 0 && Math.abs(a.avg - b.avg) <= Math.max(a.avg, b.avg) * tol;   // touched = 파일을 저장한 때
// 두 잔고에 함께 있는 종목이 절반 넘게 수량도 평단도 같으면 같은 계좌의 잔고다
function kinRows(p, q) {
  const both = p.rows.flatMap(r => q.rows.filter(o => rowId(o) === rowId(r)).map(o => [r, o]));
  return both.length > 0 && both.filter(([a, b]) => sameNum(a.qty, b.qty) && (nearAvg(a, b) || (!(a.avg > 0 && b.avg > 0) && both.length > 1))).length * 2 >= both.length;
}
function settleTwins(list, y0) {
  const deals = list.filter(p => p.t.type === 'trades' && p.events.length), bals = list.filter(p => p.t.type === 'balance'), acct = homeOf(list[0]), { cls } = list[0], out = [], own = { start: [], now: [] };
  const sideOf = p => y0 && isStart(y0, p.asof) ? 'start' : 'now', known = p => p.rows.filter(r => r.avg > 0).length, nearer = (a, b) => sideOf(a) === 'start' ? daysApart(a.asof, y0) < daysApart(b.asof, y0) : a.asof > b.asof;
  // 내용이 같은 파일은 하나만 둔다 (평단이 적힌 것으로, 날짜는 작년 말이나 지금에 가까운 것으로)
  const alike = (a, b) => a.rows.length === b.rows.length && !otherAcct(a.no, b.no) && a.rows.every(x => b.rows.some(y => rowId(y) === rowId(x) && sameNum(x.qty, y.qty) && (!(x.avg > 0 && y.avg > 0) || nearAvg(x, y, a.rows.length > 1 ? 0.01 : 5e-4))));
  for (const p of [...bals].sort((a, b) => known(b) - known(a))) { const l = own[sideOf(p)], i = l.findIndex(q => alike(q, p)); if (i < 0) l.push(p); else if (nearer(p, l[i])) l[i] = { ...l[i], asof: p.asof }; }
  const put = (use, rows, asof) => out.push({ acct: use[0].acct, cls, asof, rows, loose: use.some(p => p.loose), basis: use.every(p => p.t.basis === use[0].t.basis) ? use[0].t.basis : '' });
  // 거래를 세는 방법들: 겹친 것은 모두 한 번만, 증권사 계좌가 둘로 보이면 계좌마다 한 번씩, 파일마다 따로 (맞춰 볼 지금 잔고가 있을 때만)
  const merged = mergeEvents(deals), each = deals.flatMap(p => p.events), byStock = l => groupBy([...l].sort((a, b) => a.day < b.day ? -1 : a.day > b.day ? 1 : 0), x => x.ticker), counts = [{ l: merged, book: null }];
  const split = each.length > merged.length && F.ans.twin.get(bookKey(acct, cls)) !== 'one';
  if (split) {
    for (const cut of [booksOf(deals, true, true), booksOf(deals, true)]) if (cut) counts.push({ l: [...new Set(cut)].flatMap(b => mergeEvents(deals.filter((p, i) => cut[i] === b))), book: cut });
    if (own.now.length) counts.push({ l: each, book: deals.map((p, i) => i) });
  }
  for (const c of counts) { c.flow = byStock(c.l); c.text = [...c.flow].map(([t, l]) => [t, l.length, cleanQty(total(l, flowOf))].join()).sort().join('|'); }
  const ledgers = counts.filter((c, i) => !counts.slice(0, i).some(o => o.text === c.text)), flows = ledgers.map(c => c.flow);
  if (own.start.length < 2 && own.now.length < 2 && flows.length < 2) { for (const p of [...own.start, ...own.now]) put([p], p.rows, p.asof); return out; }

  // 파일이 끝난 뒤에 앱에 적은 거래. 결제 전이라 파일에는 없지만 지금 잔고에는 들어 있을 수 있다
  const end = each.map(x => x.day).sort().pop() || '', tail = groupBy(journalLog.flatMap(e => (e.trades || []).filter(t => ['buy', 'sell'].includes(t.type) && t.ticker && (t.acct || '') === acct && clsOf(t) === cls).map(t => ({ day: sessionDay(e, t), ticker: canonTicker(t.ticker, t.market), kind: t.type, qty: t.qty }))).filter(x => end && x.day > end), x => x.ticker);
  const net = (f, t, a, b) => total((f.get(t) || []).filter(x => x.day > a && x.day <= b), flowOf), app = heldIn(acct, cls), has = (w, t) => w.map.get(t) || 0;
  // 한쪽 잔고를 볼 수 있는 방법들: 모두 더하기, 겹치는 종목은 한 번만, 가장 가까운 날의 것끼리, 하나만
  const waysOf = l => {
    if (!l.length) return { own: l, ways: [null] };
    const way = (id, use, rows, asof) => ({ id, use, rows, asof, map: qtyMap(rows), adds: ['add', 'join', 'last'].includes(id) }), asof = l.map(p => p.asof).sort().pop(), last = l.filter(p => p.asof === asof), spread = last.length < l.length;
    if (l.length < 2) return { own: l, ways: [way(l[0].id, l, l[0].rows, asof)] };
    // 앞선 날의 파일에만 있는 종목은 그 뒤의 거래를 더해 날짜를 맞춘다
    const aged = [...l].sort((a, b) => a.asof < b.asof ? 1 : a.asof > b.asof ? -1 : 0).map(p => p.asof === asof ? p.rows : p.rows.map(r => {
      const by = l.some(q => q.asof > p.asof && q.rows.some(o => rowId(o) === rowId(r))) ? 0 : net(flows[0], r.ticker, p.asof, asof);
      return sameNum(by, 0) ? r : { ...r, qty: cleanQty(r.qty + by), ...(by > 0 && { avg: 0, fx: 0, avgWon: 0 }) };
    }).filter(r => r.qty > QTY_EPS)), twice = [...groupBy(aged.flat(), rowId).values()].filter(x => x.length > 1), side = { own: l, asof, last, spread, twice, ways: [way('add', l, sumRows(aged.flat()), asof)] };
    if (l.every((a, i) => l.every((b, j) => i === j || otherAcct(a.no, b.no)))) return { ...side, sure: true };   // 계좌번호가 모두 다르다
    side.even = twice.length > 0 && twice.every(x => x.every(r => sameNum(r.qty, x[0].qty)));
    if (side.even) side.ways.push(way('join', l, [...groupBy(aged.flat(), rowId).values()].map(x => x[0]), asof));
    if (spread && last.length > 1) side.ways.push(way('last', last, sumRows(last.flatMap(p => p.rows)), asof));
    side.ways.push(...(y0 && sideOf(l[0]) === 'start' ? l : last).map(p => way(p.id, [p], p.rows, p.asof)));
    return side;
  };
  const S = waysOf(own.start), N = waysOf(own.now), stocks = [...new Set([...S.ways, ...N.ways].filter(Boolean).flatMap(w => [...w.map.keys()]).concat([...flows[0].keys()]))];
  // 종목마다 u = 작년 말 수량에 거래를 더하면 지금 수량이 되는지, v = 그렇거나 앱의 수량과 같은지
  const reach = (s, f, t, to) => { const q = has(s, t) + net(f, t, s.asof, to); return [q, q + net(tail, t, s.asof, to)]; };
  const tries = S.ways.flatMap(s => N.ways.flatMap(n => flows.map((f, i) => { const u = stocks.map(t => !!s && reach(s, f, t, n ? n.asof : '9999').some(q => sameNum(q, n ? has(n, t) : app.get(t) || 0))); return { s, n, i, u, v: stocks.map((t, k) => u[k] || (!!n && sameNum(has(n, t), app.get(t) || 0))) }; })));
  const won = (a, b, m, only) => a[m].filter((x, i) => x && !b[m][i] && (!only || only.has(stocks[i]))).length, score = (c, m) => c[m].filter(Boolean).length, sound = (c, m) => score(c, m) * 4 >= stocks.length * 3;
  // k(s 작년 말, n 지금, i 거래)의 방법마다 가장 잘 맞는 짝을 찾고, 그 가운데 다른 모든 것보다 뚜렷이 나은 것 (없으면 null)
  const bestOf = (k, m) => [...new Set(tries.map(c => c[k]))].map(w => tries.filter(c => c[k] === w).sort((a, b) => score(b, m) - score(a, m) || a.i - b.i)[0]).sort((a, b) => score(b, m) - score(a, m));
  const clear = (k, m) => { const [a, ...rest] = bestOf(k, m); return rest.length && rest.every(b => won(a, b, m) > won(b, a, m) * 3) ? a : null; };
  const both = own.start.length > 1 && own.now.length > 1 && tries.find(c => c.s.id === 'add' && c.n.id === 'add' && c.u.every(Boolean));
  // p가 q보다 앞선 날의 같은 계좌 잔고인지: q에서 그 뒤의 거래를 거꾸로 빼면 p가 되는 날이 있다
  const days = [...new Set([...merged, ...[...tail.values()].flat()].map(x => x.day))].sort(), before = (p, q) => {
    const a = qtyMap(p.rows), b = qtyMap(q.rows), all = [...new Set([...a.keys(), ...b.keys()])];
    // 종목이 한둘뿐이면 우연히 맞기 쉬우므로, q가 작년 말 잔고에 거래를 더한 것과도 같아야 한다
    if (all.length < 3 && !(S.ways.length === 1 && S.ways[0] && all.every(t => reach(S.ways[0], flows[0], t, q.asof).some(v => sameNum(v, b.get(t) || 0))))) return false;
    return [tail, new Map()].some(more => days.some(d => all.filter(t => !sameNum((b.get(t) || 0) - total([...(flows[0].get(t) || []), ...(more.get(t) || [])].filter(x => x.day >= d), flowOf), a.get(t) || 0)).length <= Math.floor(all.length / 4)));
  };
  const oneAcct = (p, q) => !otherAcct(p.no, q.no) && (kinRows(p, q) || before(p, q) || before(q, p));

  const choose = (side, k) => {
    const { ways, twice, even, spread, own: l } = side, m = k === 's' ? 'u' : 'v';
    if (!l.length) return null;
    if (l.length < 2 || side.sure) return { way: ways[0], how: l.length < 2 ? '' : 'said' };
    const find = id => ways.find(w => w.id === id), key = l.map(p => p.id).sort().join('+'), told = find(F.ans.twin.get(key)), c = clear(k, m), by = c && c[k], ids = new Set(twice.map(x => x[0].ticker)), boxed = l.every(p => boxOf(p.x)), as = (way, how) => ({ key, way, how, best: c && sound(c, 'u') ? by : null });
    const singles = ways.filter(w => !w.adds), only = singles.length === 1 ? singles[0] : null, nearest = [...singles].sort((a, b) => daysApart(a.asof, y0) - daysApart(b.asof, y0))[0];
    if (told) return as(told, 'told');
    if (!boxed && spread) return { way: k === 's' ? nearest : find('last') || only, how: '' };
    if (!twice.length) return F.ans.twin.get(key) !== '?' && !(by && !by.adds && sound(c, m)) ? as(ways[0], 'split') : as(ways[0], 'ask');
    if (F.ans.twin.get(key) === '?') return as(by || ways[0], 'ask');
    const one = l.every((p, i) => l.every((q, j) => j >= i || oneAcct(p, q)));
    // 더하기: 겹치는 종목에서도 더해야만 맞을 때
    if (!one && by && by.id === 'add' && bestOf(k, m).slice(1).every(o => won(c, o, m, ids) > won(o, c, m, ids) * 3)) return as(by, 'fit');
    if (both) return as(both[k], 'fit');
    if (by && by.id === 'last' && l.every(p => by.use.includes(p) || by.use.some(q => oneAcct(p, q)))) return as(by, 'late');
    if (k === 's') {
      // 작년 말 잔고: 지금 잔고가 있으면 거래를 더해 맞는 쪽, 날짜가 적혀 있으면 작년 말에 가까운 쪽. 지금 잔고가 없으면 앱의 수량만으로 하나를 고르지는 않는다
      if (by && (N.ways[0] ? by.id !== 'add' && by.id !== 'last' : one && by.id === 'join' && sound(c, 'u'))) return as(by, by.id === 'join' ? 'once' : 'fit');
      return spread && one ? as(nearest, 'late') : as(ways[0], 'ask');
    }
    // 지금 잔고: 같은 계좌의 것이 뚜렷할 때만 새것을 쓰거나 합친다. 한쪽에만 있는 종목은 그사이에 판 것인지, 나눠 저장한 것인지 본다
    if (one) {
      const order = [...l].sort((a, b) => a.asof < b.asof ? 1 : a.asof > b.asof ? -1 : touched(b) - touched(a)), [top, next] = order, from = S.ways.length === 1 ? S.ways[0] : null;
      const first = top.asof !== next.asof || touched(top) - touched(next) > 1000 ? find(top.id) : by && !by.adds && l.every(p => by.use.includes(p) || before(p, by.use[0])) ? by : null, base = first || ways[0];
      const follow = stocks.filter(t => has(base, t) && app.get(t)), trust = app.size > 0 && follow.filter(t => sameNum(has(base, t), app.get(t))).length * 2 >= follow.length;
      const lone = stocks.filter(t => l.some(p => p.rows.some(r => r.ticker === t)) && !l.every(p => p.rows.some(r => r.ticker === t))), state = new Map(lone.map(t => {
        const q = Math.max(...l.map(p => qtyMap(p.rows).get(t) || 0)), h = app.get(t) || 0, e = from && reach(from, flows[0], t, base.asof)[1], is = v => from ? sameNum(e, v) && (!trust || sameNum(h, v)) : trust && sameNum(h, v);
        return [t, is(0) ? 'sold' : is(q) ? 'held' : '?'];
      })), gone = first ? lone.filter(t => !has(first, t)) : lone;
      if (gone.length && even && gone.every(t => state.get(t) === 'held')) return as(find('join'), 'once');
      const mine = w => tries.filter(o => o.n === w).sort((a, b) => score(b, m) - score(a, m))[0];
      if (first && gone.every(t => state.get(t) === 'sold') && ways.every(w => w === first || won(mine(first), mine(w), m) >= won(mine(w), mine(first), m))) return as(first, 'late');
    }
    return as(by || (twice.length * 2 <= Math.min(...l.map(p => p.rows.length)) ? ways[0] : find(l[l.length - 1].id) || ways[0]), 'ask');
  };
  const picks = [[S, 's'], [N, 'n']].map(([side, k]) => ({ side, ...choose(side, k) })).filter(p => p.way);
  for (const { side, way, how, key, side: { own: l, twice = [] }, best } of picks) {
    put(way.use, way.rows, way.asof);
    if (side === N && way.use.length < l.length) for (const old of groupBy(l.filter(p => p.asof < way.asof), p => p.asof).values()) if (old.length < 2) put(old, old[0].rows, old[0].asof);   // 앞선 날의 잔고로는 그날의 수량을 확인한다
    if (key) F.twins.push({ key, acct: l[0].acct, home: acct, cls, side: side === S ? 'start' : 'now', own: l, twice, way, how, best, ways: side.ways });
  }
  // 거래 파일: 따로 세어야 잔고와 맞거나, 겹친 기간의 거래가 서로 다르면 증권사 계좌가 다른 것이다
  const two = picks.some(p => p.way.id === 'add' && (p.side.twice || []).length), sum = flows.length > 1 && clear('i', 'u');
  if (split) {
    // 맞춰 볼 지금 잔고가 없으면, 앱의 수량은 틀렸을 수 있으므로 파일끼리 견준 것을 먼저 믿는다
    const files = booksOf(deals, two), book = sum && (own.now.length || files) ? ledgers[sum.i].book || (own.now.length ? null : files) : files;
    if (book) deals.forEach((p, i) => { p.apart = String(1001 + book[i]); });
  }
  if (two) for (const p of deals) p.mute = true;
  return out;
}
const nick = p => { const name = p.x.file.replace(/\.\w{2,5}$/, ''); return name.length > 24 ? name.slice(0, 22) + '…' : name; }, nicks = l => l.map(p => `'${esc(nick(p))}'`).join(', ');
const twinName = t => t.side === 'start' ? `${F.year}년 1월 1일 잔고` : F.anew ? '지금 잔고' : '잔고';
// 어느 것을 쓸지 모르는 잔고 파일들. 어느 파일이 새것인지 알 수 있게 저장한 때를 함께 적는다
const twinAsks = () => F.twins.filter(t => t.how === 'ask').map(t => {
  const ids = new Set(t.twice.map(l => rowId(l[0]))), first = t.best && !t.best.adds ? t.best.id : '', n = t.own.length, when = p => { const d = new Date(touched(p)); return touched(p) > 1.4e12 ? ` <span style="color:var(--muted)">${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')} 저장</span>` : ''; };
  const lines = [...t.own].sort((a, b) => touched(a) - touched(b)).map(p => { const l = [...p.rows].sort((a, b) => ids.has(rowId(b)) - ids.has(rowId(a))).slice(0, 3); return `<b style="word-break:break-all">${esc(nick(p))}</b>${when(p)}<br>${l.map(r => `${esc(r.name || r.ticker)} ${fmtQty(r.qty, r.market)}`).join(', ')}${p.rows.length > 3 ? ` 등 ${p.rows.length}종목` : ''}${p.id === first ? ' (거래내역과 맞음)' : ''}`; });
  const label = w => w.id === 'add' ? (n > 2 ? `${n}개를 더하기` : '두 파일 더하기') : w.id === 'join' ? '합치고, 겹치는 종목은 한 번만' : w.id === 'last' ? `${lineDay(w.asof)} 것 ${w.use.length}개만 더하기` : `'${nick(w.use[0])}'만 쓰기`;
  return warnCard(`'${esc(acctName(t.acct))}' ${twinName(t)} 파일이 ${n}개입니다`, `${lines.join('<br>')}<br>증권사 계좌가 둘이거나 나눠 저장한 것이면 더하고, 같은 계좌의 잔고를 다시 받은 것이면 맞는 파일 하나만 골라 주세요.`, t.ways.map(w => btn(label(w), 'twin', t.key, w.id)).join(''));
}).join('');
// 여러 잔고 파일을 어떻게 썼는지
const twinNote = (home, cls) => F.twins.filter(t => t.how !== 'ask' && t.home === home && (!cls || t.cls === cls)).map(t => {
  const rest = t.own.filter(p => !t.way.use.includes(p)), n = t.own.length, part = new Set(F.twins.map(x => x.cls)).size > 1 ? `${PART_KO[t.cls]} ` : '', use = `${part}${twinName(t)}는 ${nicks(t.way.use)}${t.way.use.length > 1 ? '을 더했습니다' : '을(를) 썼습니다'}.`;
  const text = rest.length ? `${use} ${nicks(rest)}은(는) ${t.how === 'told' ? '쓰지 않았습니다.' : t.how === 'late' ? '더 예전 잔고로 보여 쓰지 않았습니다.' : '거래와 맞지 않아 쓰지 않았습니다.'}` : t.way.id === 'join' ? `${part}${twinName(t)} 파일 ${n}개를 합치고, 겹치는 종목은 한 번만 셌습니다.` : `${part}${twinName(t)} 파일 ${n}개를 ${t.twice.length ? '더했습니다' : '합쳤습니다'}.`;
  return sub(text, 'margin-top:8px') + (t.how === 'said' ? '' : `<div class="check-btns" style="margin-top:4px">${btn('다르게 고르기', 'twin', t.key, '?')}</div>`);
}).join('');
// 거래 파일을 증권사 계좌 여럿의 것으로 보고 센 것도 알린다. 잘못 본 것이면 되돌릴 수 있다 (파일에 계좌번호가 적혀 있으면 알릴 것이 없다)
const bookKey = (home, cls) => ['d', home, cls].join('|');
const bookNote = home => [...groupBy(F.parts.filter(p => p.t.type === 'trades' && isUsed(p) && p.cls !== 'X' && homeOf(p) === home && p.events.length), p => p.cls)].map(([cls, l]) => {
  const key = bookKey(home, cls), one = F.ans.twin.get(key) === 'one';
  if (!one && (l.every(p => !p.apart) || l.every(p => p.no))) return '';
  return sub(one ? '거래 파일을 모두 한 계좌의 것으로 보고, 겹친 거래는 한 번만 셌습니다.' : `거래 파일 ${l.length}개에 다른 증권사 계좌의 것이 섞여 있다고 보고, 똑같은 거래도 계좌마다 따로 셌습니다.`, 'margin-top:8px') + `<div class="check-btns" style="margin-top:4px">${btn(one ? '계좌마다 따로 세기' : '모두 한 계좌의 것입니다', 'twin', key, one ? '' : 'one')}</div>`;
}).join('');
// 칸 화면: 한 칸에 파일을 둘 넘게 넣으면 어떻게 볼지 바로 알려 준다
function twinHint(acct, kind) {
  const files = new Set(F.parts.filter(p => { const b = boxOf(p.x); return b && b.acct === acct && b.kind === kind && p.cls !== 'X'; }).map(p => p.x.from)).size;
  if (kind === 'deals') return files > 1 ? sub(`✓ 파일 ${files}개를 이어서 봅니다. 기간이 겹쳐도 같은 거래는 한 번만 셉니다`, 'margin:4px 0 8px') : '';
  return [...groupBy(F.parts.filter(p => { const b = boxOf(p.x); return b && b.acct === acct && b.kind === kind && p.t.type === 'balance' && p.cls !== 'X'; }), p => p.cls).values()].filter(l => new Set(l.map(p => p.x.from)).size > 1).map(l => {
    const maps = l.map(p => qtyMap(p.recs)), text = m => [...m].map(([t, q]) => t + ' ' + cleanQty(q)).sort().join(), twice = [...groupBy(maps.flatMap(m => [...m.keys()]), t => t).values()].some(x => x.length > 1);
    return sub(!twice ? `✓ 파일 ${l.length}개의 종목을 합쳐서 봅니다` : new Set(maps.map(text)).size < 2 ? '✓ 내용이 같은 파일이라 한 번만 셉니다' : '같은 종목이 든 파일이 있습니다. 더할지 하나만 쓸지 거래내역과 맞춰 보고, 모르면 여쭤봅니다', 'margin:4px 0 8px');
  }).join('');
}

// ── 9. 넣기 화면 ──
// 파일 고르기 → 읽기 → 무엇이 바뀌는지 보여 주기 → [앱에 넣기]. 누르기 전에는 앱의 기록을 바꾸지 않는다
// 양식(칸의 뜻, 날짜 칸이 거래일인지 결제일인지)·종목 이름·계좌는 넣은 뒤에 기억해 두고 다음에 다시 묻지 않는다. 계좌번호는 끝 3자리만 기억한다
const MEMO = 'pf_broker_form', memo = () => { try { return JSON.parse(localStorage.getItem(MEMO)) || {}; } catch(e) { return {}; } };
const KINDS_KO = { buy: '매수', sell: '매도', in: '입고', out: '출고', corp: '분할·무상증자', offer: '공모·유상청약', div: '배당금', interest: '이자', fx: '환전', cashin: '입금', cashout: '출금', fee: '수수료·세금', etc: '상관없음 (넣지 않음)' };
const ROLE_KO = [['', '(상관없음)'], ['date', '거래한 날'], ['sday', '결제일'], ['time', '시각'], ['kind', '매수·매도 구분'], ['code', '종목코드'], ['name', '종목명'], ['qty', '수량'], ['price', '단가'], ['amt', '금액'], ['fee', '수수료'], ['tax', '세금'], ['net', '정산금액'], ['left', '잔고 수량'], ['cur', '통화'], ['fx', '환율'],
  ['bq', '매수 수량'], ['bp', '매수 단가'], ['ba', '매수 금액'], ['sq', '매도 수량'], ['sp', '매도 단가'], ['sa', '매도 금액'], ['avg', '매입 단가'], ['cost', '매입 금액'], ['now', '현재가'], ['value', '평가 금액']];
let F = null, turn = 0;
const fresh = anew => ({ step: 'pick', anew: !!anew, year: 0, years: [], pick: 0, shut: '', say: '', err: '', note: '', tables: [], bad: [], locked: [], keys: [], opened: 0, parts: [], set: new Map(), forms: { ...memo().forms }, tried: new Set(), names: new Map(), asked: new Set(), skip: new Set(), unknown: [], hist: null, cal: null, today: localDay(), res: null, far: [], edges: [], holes: [], twins: [], mixed: null, stamp: '', edit: '', more: new Set(), slots: false, box: new Map(), extra: [], away: [],
  ans: { now: new Map(), avg: new Map(), keep: new Set(), move: new Set(), real: new Map(), hand: new Set(), div: new Map(), close: new Map(), quiet: new Set(), held: new Map(), zero: new Map(), from: new Map(), blank: new Set(), split: new Map(), edge: new Map(), tail: new Map(), twin: new Map(), own: new Set() } });   // own = 다른 계좌의 것과 따로 가진 비상장 주식이라고 답한 것(계좌|종목), close = 적어 준 작년 말 종가, quiet = 올해 거래가 없었다고 답한 계좌, held = 파일에 없는 종목을 작년 말에도 가지고 있었는지, zero = 첫 거래 앞에는 주식이 없던 계좌인지, from = 고른 기준일, blank = 빠진 것 같다고 했지만 조회한 것이 맞는 기간(계좌|시장 + 첫날), split = 파일에 없는 분할(종목 + 날)을 넣을지, edge = 작년 말 잔고가 며칠 앞까지의 거래를 담았는지(ns)와 고를 수 없다고 한 종목(not), tail = 지금 잔고에 없는 앱의 마지막 며칠 기록을 넣을지(app) 잔고대로 할지(bal)
const draw = () => { if (journalView === 'files' && document.getElementById('journal-modal').classList.contains('open')) renderJournalContent(); };

// ① 파일 읽기
// key = 비밀번호가 걸린 PDF에 적어 준 비밀번호. 이 화면이 열려 있는 동안만 기억해(F.keys) 뒤에 고른 PDF에도 써 본다. 저장하거나 보내지 않는다
const fileId = f => [f.name, f.size, f.lastModified].join('|');
async function take(files, key = '') {
  const keys = [...new Set([key, key.normalize('NFKC').replace(/\s/g, ''), ...F.keys].filter(Boolean))], me = ++turn, gone = () => me !== turn, say = t => { if (!gone()) { F.say = t; draw(); } };
  Object.assign(F, { step: 'busy', err: '', note: '', bad: F.bad.filter(b => !files.some(f => f.name === b.file)) });
  for (const f of files) {
    const id = fileId(f), want = (F.slots && (F.box.get(id) || {}).want) || '';
    say(`${f.name} 읽는 중`);
    let book = null, why = '파일을 읽지 못했습니다', locked = false;
    try { book = await readBook(new Uint8Array(await f.arrayBuffer()), keys, 0, (n, all) => say(`${f.name} 읽는 중 (${n}/${all}쪽)`)); } catch(e) { why = e.say || why; locked = !!e.locked; }
    if (gone()) return;
    // 같은 파일을 다시 고르면 새로 읽는다. 이름만 같은 다른 파일은 따로 둔다 (겹친 거래는 한 번만 센다)
    F.locked = F.locked.filter(x => x.id !== id);
    F.tables = F.tables.filter(x => x.from !== id);
    if (locked) { F.locked.push({ id, f, wrong: !!key }); continue; }
    if (!book) { F.bad.push({ id, file: f.name, why }); continue; }
    const sheets = book.filter(s => s.rows.filter(r => !isBlank(r)).length > 1);
    const mine = sheets.map((sheet, i) => { const table = { ...sheet, file: f.name }; return { id: id + '/' + i, from: id, file: f.name, sheet: sheets.length > 1 ? sheet.name : '', saved: f.lastModified > 1.4e12 ? localDay(new Date(f.lastModified)) : '', table, t: understand(table, F.forms, want), want, aiErr: '' }; });
    const got = mine.filter(x => x.t.type), use = got.length ? got : mine.filter(x => x.t.lay).sort((a, b) => b.t.lay.recs.length - a.t.lay.recs.length).slice(0, 1);   // 표지나 안내만 적힌 시트는 말하지 않는다
    if (!got.length && use.length && isEmptyTable(use[0].t.lay)) { F.bad.push({ id, file: f.name, why: '표에 적힌 거래가 한 건도 없습니다. 조회기간을 확인해 주세요' }); continue; }
    for (const x of use) { await askForm(x, say); if (gone()) return; }
    F.tables.push(...use);
    if (!use.length) F.bad.push({ id, file: f.name, why: '거래내역이나 잔고 표를 찾지 못했습니다' });
  }
  F.keys = keys;
  F.opened = key ? files.length - F.locked.length : 0;
  if (!F.locked.length) return F.slots ? toSlots() : match(me);
  F.step = 'lock';
  draw();
  const box = document.querySelector('#journal-content .bk-key');
  if (box) box.focus();
}
// 규칙으로 읽은 것이 미심쩍으면 AI에게 칸의 뜻을 묻는다 (같은 양식은 한 번만)
async function askForm(x, say) {
  const { lay } = x.t, sig = lay && signature(lay.names);
  if (!doubts(x.t).length || !lay || F.tried.has(sig) || (F.forms[sig] || {}).hand || !lay.recs.some(r => r.cells.filter(v => v !== '' && num(v) !== null).length > 1)) return;
  say('처음 보는 양식이라 AI에 칸의 뜻을 묻고 있습니다. 1분까지 걸릴 수 있습니다');
  const { forms, tried } = F;
  try {
    x.t = await askTable(x.t, x.table, forms, appNames());
    if (x.t.byAI) forms[x.t.sig] = x.t.form;
    tried.add(sig);
  } catch(e) { x.aiErr = e.say || 'AI에 연결하지 못했습니다'; }
}

// ② 종목·시세·계좌 → 계산
const namesNow = () => new Map([...[...appNames()].filter(n => n[1]), ...Object.entries(memo().names || {}), ...F.names]);
const isReady = x => !!x.t.type && !(doubts(x.t).length && !x.fine);
const readyTables = () => F.tables.filter(isReady).map(x => x.t);
async function match(me) {
  const gone = () => me !== turn, say = t => { if (!gone()) { F.say = t; draw(); } };
  Object.assign(F, { step: 'busy', err: '' });
  try {
    const found = await findStocks(readyTables(), namesNow(), say, F.asked);
    if (gone()) return;
    for (const [id, s] of found) F.names.set(id, s);
    sort();
    const jan = F.anew ? yearFor(F.parts.flatMap(p => p.recs).filter(isTrade).map(x => x.day)).year : 0;
    // 1월 1일보다 먼저 세기 시작할 수 있는 계좌가 있으면 그날부터의 종가가 있어야 한다: 고른 날, 앱에 정해 둔 기준일, 지난해 10월 뒤의 첫 거래일
    const early = jan ? [...F.ans.from.values(), ...yearAccounts.map(a => a.from || ''), ...F.parts.map(p => p.recs.map(r => r.day || '').filter(Boolean).sort()[0] || '').filter(d => d >= lastFall(jan))].filter(d => d && d <= yearEnd(jan - 1)).sort()[0] : '';
    const y0 = F.reach = early ? addDay(early, -1) : jan ? yearEnd(jan - 1) : '', recent = x => !y0 || !x || x > addDay(y0, -20), id = r => r.ticker + ':' + r.market;
    // 그보다 전에 사서 아직 가지고 있는 종목도 시작하는 날의 종가가 필요하다
    const lasting = new Set([...groupBy(F.parts.flatMap(p => p.recs.filter(r => r.ticker && !recent(r.day) && signOf(r))), id)].filter(([, l]) => Math.abs(total(l, flowOf)) > QTY_EPS).map(x => x[0])), used = r => recent(r.day) || lasting.has(id(r));
    const days = F.parts.flatMap(p => [p.from, ...p.recs.map(x => x.day)]).filter(Boolean).sort(), kinds = new Set(F.parts.map(p => p.cls)), items = new Map(), first = y0 ? [days[0], addDay(y0, -21)].filter(Boolean).sort()[0] : days[0] || F.today;
    for (const s of [...F.parts.flatMap(p => p.recs.filter(used)), ...pf, ...journalLog.filter(e => recent(e.date)).flatMap(e => e.trades || [])]) {
      if (s.ticker && ['KR', 'US'].includes(s.market) && (y0 || kinds.has(clsOf(s))) && !nameOnly(s)) { const t = canonTicker(s.ticker, s.market); items.set(t + ':' + s.market, { ticker: t, market: s.market, name: s.name || (items.get(t + ':' + s.market) || {}).name }); }
      else if (y0 && s.ticker && ['GOLD', 'SILVER', 'MANUAL'].includes(s.market)) items.set(s.market + ':' + (s.name || s.ticker), { ticker: s.ticker, market: s.market, name: s.name });
    }
    if (F.parts.length) {
      say('그동안의 종가와 환율을 받고 있습니다');
      const hist = await histOf([...items.values()], y0 ? addDay(y0, 26) : days[0]), ok = k => hist[k] && hist[k].closes;
      if (gone()) return;
      if (!ok('005930:KR') || (kinds.has('US') && (!ok('AAPL:US') || !ok('USDKRW:FX')))) F.err = '시세 서버에서 그동안의 종가와 환율을 받지 못했습니다. 날짜와 환율을 확인할 수 없어 여기서 멈췄습니다';
      Object.assign(F, { hist, today: localDay() });
      F.cal = { KR: calendar(hist, false, first, F.today), US: calendar(hist, true, first, F.today) };
    }
  } catch(e) { if (gone()) return; console.error(e); F.err = '파일을 맞춰 보다가 문제가 생겼습니다: ' + (e.say || e.message); }
  F.step = 'check';
  if (!F.err) plan();
  draw();
  const m = document.querySelector('#journal-modal .modal');
  if (m) m.scrollTop = F.top || 0;   // top = 기준일을 고른 자리
  F.top = 0;
}
// 표 → 계좌·시장별 조각
const last3 = no => no.replace(/\D/g, '').slice(-3);
function sort() {
  const names = namesNow(), seen = new Map();
  F.parts = F.tables.filter(isReady).flatMap(x => partsOf(x.t, x.file, names).map(p => {
    const id = [x.id, last3(p.no), p.cls].join('/'), n = seen.get(id) || 0, end = p.recs.map(r => r.day || '').sort().pop() || '';
    seen.set(id, n + 1);
    return { ...p, id: n ? id + '#' + n : id, x, saved: x.saved >= end ? x.saved : '', loose: p.recs.some(r => hasStock(r) && !r.ticker && r.cls !== 'X' && r.kind !== 'div' && !isDivTax(r)) };   // loose = 어느 종목인지 모르는 이름이 섞여 있음
  }));
  for (const x of F.tables) x.main = mainCls(x);
  F.unknown = unknownStocks(readyTables(), names).filter(u => !F.skip.has(u.id));
}
const setOf = p => { if (!F.set.has(p.id)) F.set.set(p.id, {}); return F.set.get(p.id); };
const acctName = a => a === BARE ? '계좌 이름 없이 넣은 종목' : a || '미지정', hasBare = () => pf.some(s => !s.acct) || journalLog.some(e => (e.trades || []).some(t => t.ticker && !t.acct));
// 파일에 적힌 이름으로 아는 계좌: 파일 이름에 앱의 계좌 이름이 통째로 들어 있는 것('키움해외 거래내역.xlsx') → 증권사 이름이 든 계좌
// '해외'처럼 증권사가 파일 이름에 늘 붙이는 말뿐인 계좌 이름과, 그 시장의 주식이 없는 계좌는 보지 않는다
const UNSURE = '?', tidyName = s => String(s || '').normalize('NFC').toLowerCase().replace(/[^0-9a-z가-힣]/g, ''), ownName = a => tidyName(a).replace(/해외|국내|미국|한국|주식|거래|내역|잔고|현물|선물|계좌|증권|종합|위탁|금|us|kr/g, '');
const dealsIn = (acct, cls) => { const mine = [...pf, ...journalLog.flatMap(e => e.trades || [])].filter(s => s.ticker && s.acct === acct); return !mine.length || mine.some(s => clsOf(s) === cls); };
function acctWritten(p) {
  const file = tidyName(p.file), hits = acctList().filter(a => ownName(a).length >= 2 && file.includes(tidyName(a)) && dealsIn(a, p.cls)).sort((a, b) => tidyName(b).length - tidyName(a).length);
  if (hits.length && hits.every(a => tidyName(hits[0]).includes(tidyName(a)))) return hits[0];
  const by = acctForBroker(p.broker, p.cls === 'US' ? 'US' : 'KR');
  return by && (acctList().length === 1 || dealsIn(by, p.cls)) ? by : '';
}
const acctSaved = p => { const a = p.no && (memo().accts || {})[last3(p.no) + '|' + p.cls]; return a && [...acctList(), BARE].includes(a) ? a : ''; };
// 국내 파일에 섞여 온 해외 배당은 같은 증권사의 해외 계좌 것이다: 그 파일의 거래가 든 계좌에 해외 주식도 있으면 그 계좌, 아니면 이름이 이어지는 계좌('키움' → '키움해외') 하나
function acctBeside(p) {
  if (p.t.type !== 'trades' || p.recs.some(x => isTrade(x) || isMove(x))) return '';
  const main = F.parts.find(q => q.x === p.x && q !== p && q.recs.some(isTrade) && setOf(q).acct && setOf(q).acct !== LEFT_OUT), from = main && setOf(main).acct, holds = a => [...pf, ...journalLog.flatMap(e => e.trades || [])].some(s => s.ticker && (s.acct || BARE) === a && clsOf(s) === p.cls);
  if (!from) return '';
  const kin = holds(from) ? [from] : acctList().filter(a => ownName(a) && ownName(a) === ownName(from) && holds(a));
  return kin.length === 1 ? kin[0] : '';
}
// 어느 계좌의 파일인지: 앱 기록과 가장 많이 맞는 계좌 → 전에 골랐던 계좌 → 파일에 적힌 이름. 잔고 파일은 지금 가진 종목과 견주는 것이라, 적힌 이름이 있으면 그것이 먼저다
function guessAcct(p) {
  const hits = new Map(), add = (a, n) => hits.set(a, (hits.get(a) || 0) + n), names = [...acctList(), BARE], written = acctWritten(p);
  if (p.t.type === 'trades') {
    const mine = groupBy(p.recs.filter(x => isTrade(x) && x.ticker), x => x.ticker + '|' + x.kind + '|' + cleanQty(x.qty));
    for (const e of journalLog) for (const t of e.trades || []) if (t.type !== 'adjust' && t.ticker && clsOf(t) === p.cls && (mine.get(canonTicker(t.ticker, t.market) + '|' + t.type + '|' + cleanQty(t.qty)) || []).some(x => daysApart(x.day, e.date) <= 5)) add(t.acct || BARE, 1);
  } else if (written) return written;
  // 잔고 파일이나 배당만 든 파일은 가지고 있는 종목으로 본다
  if (!p.recs.some(isTrade)) for (const x of p.recs) for (const s of pf) if (x.ticker && clsOf(s) === p.cls && canonTicker(s.ticker, s.market) === x.ticker) add(s.acct || BARE, Math.abs(s.qty - x.qty) < QTY_EPS ? 2 : 1);
  const [top, next] = [...hits].filter(h => names.includes(h[0])).sort((a, b) => b[1] - a[1]);
  if (top && top[1] >= 2 && (!next || top[1] >= next[1] * 2)) return top[0];
  const holds = [...new Set(pf.filter(s => clsOf(s) === p.cls).map(s => s.acct || BARE))], metal = ['GOLD', 'SILVER'].includes(p.cls);
  p.weak = !acctSaved(p) && !written && !!top && !!next && top[1] > next[1];   // 두 계좌에 비슷하게 맞아 짐작한 것
  return acctSaved(p) || written || (top && (!next || top[1] > next[1]) ? top[0] : '') || (holds.length === 1 && (metal || !p.broker) ? holds[0] : '');
}
// 새로 만들기: 거래 파일과 잔고 파일은 서로를 보고 계좌를 안다. 계좌번호가 같은 것 → 거래와 이어지는 것(산 것보다 더 판 종목이 1월 1일 잔고에 있거나, 판 것보다 더 산 종목이 지금 잔고에 있다) → 짝이 하나뿐이면 그 계좌
function acctByPair(p) {
  const type = p.t.type, list = F.parts.filter(q => q.t.type !== type && q.cls === p.cls && q.acct && isUsed(q)), same = list.find(q => p.no && q.no && last3(p.no) === last3(q.no));
  if (same) return same.acct;
  const fitOf = (bal, deals) => {
    const rows = new Map(bal.recs.filter(r => r.ticker).map(r => [r.ticker, r.qty])), net = [...groupBy(deals.flatMap(q => q.recs).filter(r => isTrade(r) && r.ticker), r => r.ticker)].map(([t, l]) => [t, total(l, r => r.kind === 'buy' ? r.qty : -r.qty)]).filter(([, n]) => Math.abs(n) > QTY_EPS);
    const [a, b] = [-1, 1].map(way => { const l = net.filter(([, n]) => n * way > 0); return [l.filter(([t, n]) => (rows.get(t) || 0) > Math.abs(n) - QTY_EPS).length, l.length]; }), [hit, all] = a[0] * (b[1] || 1) >= b[0] * (a[1] || 1) ? a : b;
    return { hit, rate: all ? hit / all : 0, none: !a[1] && !b[1] };
  };
  const pairs = [...groupBy(list.filter(q => !p.no || !q.no), q => q.acct)];
  if (type === 'trades') {   // 아직 거래 파일이 없는 계좌의 잔고가 하나 있고, 계좌를 모르는 거래 파일도 이것뿐일 때
    const free = pairs.filter(([acct]) => !F.parts.some(q => q !== p && q.t.type === type && q.cls === p.cls && isUsed(q) && (!q.acct || q.acct === acct))), f = free.length === 1 && fitOf(free[0][1][0], [p]);
    return f && (f.none || f.rate >= 0.5) ? free[0][0] : '';
  }
  const written = acctWritten(p), hands = p.when ? [...new Set(pf.filter(s => clsOf(s) === p.cls).map(s => s.acct || BARE))].filter(a => !pairs.some(x => x[0] === a)) : [];   // hands = 거래 파일을 넣지 않은 계좌들
  if (written) return written;
  // 날짜가 적힌 잔고는 종목마다 견준다. 그 계좌의 '지금 수량'은 지금 잔고 파일이 있으면 그것, 없으면 앱의 수량이다
  // 작년 말 잔고: 거래를 더하면 지금 수량이 되면 +2, 거래만으로 이미 지금 수량이면(= 그때는 없던 종목) −2, 산 것보다 더 판 만큼이 잔고에 있으면 +1, 모자라면 −1
  // 지금 잔고: 지금 수량과 같으면 +2, 거래를 거꾸로 빼면 0보다 적어지면 −2
  if (p.when && pairs.length) {
    const sums = (l, f) => new Map([...groupBy(l.filter(r => r.ticker), r => r.ticker)].map(([t, x]) => [t, total(x, f)])), rowsOf = q => sums(q.recs, r => r.qty), rows = rowsOf(p), eq = (x, y) => Math.abs(x - y) < QTY_EPS;
    const all = pairs.flatMap(x => x[1]).flatMap(q => q.recs).filter(isTrade), first = all.filter(r => r.day > p.when).length > all.length / 2;
    const list = [...pairs, ...hands.map(a => [a, []])].map(([acct, qs]) => {
      const net = sums(qs.flatMap(q => q.recs).filter(r => isTrade(r) && r.day > p.when === first), r => r.kind === 'buy' ? r.qty : -r.qty);
      const end = first && F.parts.find(q => q.t.type === type && q.cls === p.cls && q.acct === acct && q.when > p.when), mine = pf.filter(s => (s.acct || BARE) === acct && clsOf(s) === p.cls).map(s => ({ ticker: canonTicker(s.ticker, s.market), qty: s.qty })), held = end ? rowsOf(end) : mine.length ? sums(mine, s => s.qty) : null;
      let ties = 0, n = 0;
      for (const t of first ? rows.keys() : new Set([...rows.keys(), ...net.keys()])) {
        const qty = rows.get(t) || 0, by = net.get(t) || 0, now = held ? held.get(t) || 0 : NaN, tie = qty && eq(first ? qty + by : qty, now);
        if (tie) { ties++; n += 2; }
        if (first) n += (!tie && by && eq(by, now) ? -2 : 0) + (by > -QTY_EPS ? 0 : qty + by > -QTY_EPS ? 1 : -1);
        else if (qty - by < -QTY_EPS) n -= 2;
      }
      return { acct, ties, n };
    }).sort((x, y) => y.n - x.n), [a, b] = list;
    if (b ? (a.n > 0 && b.n <= a.n / 2 && (a.ties || !hands.length)) || (!a.n && b.n <= -2 && !hands.length) : first && a.n > 0) return a.acct;
    if (b && first) return acctSaved(p) || UNSURE;   // 작년 말 잔고가 어느 쪽인지 알 수 없으면 짐작하지 않고 묻는다
  }
  const fits = pairs.map(([acct, qs]) => ({ acct, ...fitOf(p, qs) })).sort((x, y) => y.rate - x.rate || y.hit - x.hit), [top, next] = fits, mine = fits.find(f => f.acct === p.acct);
  if (!p.acct && fits.length === 1) return top.acct;
  return top && top.hit >= 2 && top.rate >= 0.8 && (!next || next.rate <= top.rate * 0.6) && (!mine || mine.rate <= top.rate * 0.6) ? top.acct : '';
}
// 계좌도 날짜도 적혀 있지 않은 잔고가 둘 넘게 있으면 둘씩 짝지어 본다: 작년 말 수량 + 거래 = 지금 수량이 되는 두 파일은 그 계좌의 작년 말 잔고와 지금 잔고다
function twinUp(bals, deals) {
  const y0 = yearEnd(F.year - 1), free = bals.filter(p => !p.fixed && p.cls !== 'X' && !(p.told && !p.soft)), found = [], rowsOf = p => new Map([...groupBy(p.recs.filter(r => r.ticker), r => r.ticker)].map(([t, l]) => [t, total(l, r => r.qty)]));
  for (const p of bals) p.twin = '';
  if (free.length < 2) return;
  const rows = new Map(free.map(p => [p, rowsOf(p)]));
  for (const [id, qs] of groupBy(deals.filter(q => q.acct && isUsed(q) && q.recs.some(isTrade)), q => q.acct + '|' + q.cls)) {
    const [acct, cls] = [qs[0].acct, qs[0].cls], seen = new Set(), net = new Map(), mine = free.filter(p => p.cls === cls && (!acctWritten(p) || acctWritten(p) === acct));
    for (const r of qs.flatMap(q => q.recs)) if (isTrade(r) && r.ticker && r.day > y0) { const sig = [r.day, r.ticker, r.kind, r.qty, r.price, r.n].join('|'); if (seen.has(sig) && qs.length > 1) continue; seen.add(sig); net.set(r.ticker, (net.get(r.ticker) || 0) + (r.kind === 'buy' ? r.qty : -r.qty)); }
    for (const s of mine) for (const e of mine) if (s !== e) {
      const [x, y] = [rows.get(s), rows.get(e)];
      let hit = 0, miss = 0;
      for (const t of new Set([...x.keys(), ...y.keys(), ...net.keys()])) { const [q, by, now] = [x.get(t) || 0, net.get(t) || 0, y.get(t) || 0]; if (Math.abs(q + by - now) > QTY_EPS) miss++; else if (Math.abs(by) > QTY_EPS) hit++; }
      if (hit >= 2 && hit > miss * 1.5) found.push({ s, e, acct, n: hit - miss * 1.5 });
    }
  }
  for (const f of found.sort((a, b) => b.n - a.n)) {
    if (f.s.twin || f.e.twin || found.some(g => g !== f && g.n > f.n * 0.7 && !g.s.twin && !g.e.twin && (g.s === f.s || g.e === f.e || g.s === f.e || g.e === f.s))) continue;
    for (const [p, day] of [[f.s, y0], [f.e, nowDay(f.e)]]) { p.twin = day; p.when = day; p.acct = setOf(p).acct = f.acct; }
  }
}
function plan() {
  try { count(); } catch(e) { console.error(e); F.err = '파일을 맞춰 보다가 문제가 생겼습니다: ' + (e.say || e.message); }
}
// 잔고 파일 한 조각 → 종목마다 하나. 같은 종목이 여러 줄이면(현금·신용, 산 날마다 나눈 것) 더한다. 어느 줄이 맞는지 알 수 없으면 unsure
function holdRows(p) {
  return [...groupBy(p.recs.filter(r => r.ticker), r => r.ticker + ':' + r.market).values()].map(rows => {
    const close = closeOn((F.hist[rows[0].ticker + ':US'] || {}), p.asof);
    // 미국 종목의 평단이 종가의 100배가 넘으면 원화로 적힌 것이다
    const list = rows.map(r => r.market === 'US' && close && close.close > 0 && r.avg / close.close > 100 ? { ...r, avg: 0, fx: 0, won: true, avgWon: r.avg, now: r.now > close.close * 100 ? 0 : r.now } : r.market === 'KR' && (r.avg > 0 && r.avg <= 1 || r.now > 0 && r.now <= 1) ? { ...r, avg: r.avg > 1 ? r.avg : 0, now: r.now > 1 ? r.now : 0 } : r), [r] = list;   // 1원은 가격을 모른다는 표시다
    if (r.won) p.won = true;
    if (list.length < 2) return r;
    const qty = cleanQty(total(list, x => x.qty)), all = list.length > 2 && list.find(x => Math.abs(qty - 2 * x.qty) < QTY_EPS);   // 나눈 줄들 아래에 그 합계 줄이 함께 있는 것
    if (all) return all;
    const cost = total(list, x => x.avg * x.qty), fx = list.every(x => x.fx > 0) && cost ? total(list, x => x.avg * x.qty * x.fx) / cost : 0;
    const odd = list.some((x, i) => (x.now > 0 && r.now > 0 && Math.abs(x.now / r.now - 1) > 1e-4) || list.some((y, j) => j < i && Math.abs(x.qty - y.qty) < QTY_EPS && nearNum(x.avg, y.avg)));   // 현재가가 서로 다르거나 똑같은 줄이 둘이다
    return { ...r, qty, avg: list.every(x => x.avg > 0) ? cost / qty : 0, fx, unsure: odd, rows: list.length, ...(r.avgWon && { avgWon: list.every(x => x.avgWon > 0) ? total(list, x => x.avgWon * x.qty) / qty : 0 }) };
  });
}
// 미국 거래의 단가를 원화로만 적은 표: 단가가 종가에 환율을 곱한 것쯤 된다 → 그날의 환율로 나눈다
function toDollar(p) {
  const fx = x => x.fx || rateOn(F, x.day), T = p.recs.filter(x => isTrade(x) && x.ticker && x.price > 0).map(x => [x, priceOn(F.hist, x, x.day), fx(x)]).filter(t => t[1] > 0 && t[2] > 0);
  if (!T.length || T.filter(([x, close, r]) => Math.abs(Math.log(x.price / close / r)) < 0.3).length < T.length * 0.7) return;
  p.won = true;
  p.recs = p.recs.map(x => { const r = fx(x); return r > 0 && x.kind !== 'div' && !isDivTax(x) ? { ...x, price: x.price / r, amt: (x.amt || 0) / r, fee: (x.fee || 0) / r, tax: (x.tax || 0) / r } : x; });
}
// 조회기간보다 적게 담긴 파일 가려내기. 직접 알려 준 기간은 그대로 믿는다. dense = 앱에 기록이 없어도 거래가 뜸한 정도로 본다
function trustSpan(p, dense) {
  p.cut = [];
  if (setOf(p).from || setOf(p).to) return;
  const app = journalLog.flatMap(e => (e.trades || []).filter(t => t.ticker && t.type !== 'adjust' && (t.acct || '') === homeOf(p) && clsOf(t) === p.cls).map(t => ({ day: sessionDay(e, t), id: canonTicker(t.ticker, t.market) + '|' + t.type, qty: t.qty })));
  cutShort(p, F.cal[p.cls === 'US' ? 'US' : 'KR'], F.today, app.map(x => x.day), dense);
  if (!p.cut.length) return;
  p.stated = false;
  if (F.anew) return;
  // 지금 기록에 더할 때: 표가 하루의 거래 중간에서 끊겼으면 (그날 앱에 더 많이 적혀 있으면) 그날은 앱의 기록을 그대로 둔다
  const days = [...new Set(p.events.map(x => x.day))].sort(), sums = l => new Map([...groupBy(l, x => x.id)].map(([id, m]) => [id, total(m, x => x.qty)]));
  for (const [cut, day, i] of [[!p.from, days[0], 0], [!p.to, days[days.length - 1], 1]]) if (cut && days.length > 1) {
    const mine = sums(app.filter(x => x.day === day)), file = sums(p.events.filter(x => x.day === day).map(x => ({ id: x.ticker + '|' + x.kind, qty: x.qty })));
    if (![...file].every(([id, qty]) => (mine.get(id) || 0) > qty - QTY_EPS) || ![...mine].some(([id, qty]) => qty > (file.get(id) || 0) + QTY_EPS)) continue;
    p.events = p.events.filter(x => x.day !== day);
    p.range = i ? [p.range[0], addDay(day, -1)] : [addDay(day, 1), p.range[1]];
  }
}
// 증권사에 들어 있는 비상장 주식(두나무 등)은 그 증권사의 잔고 파일에도 나온다. 앱의 다른 계좌에 이미 직접 적어 둔 종목이면 파일의 줄은 쓰지 않는다: 같은 주식을 두 번 세게 되고, 파일에는 산 가격도 없다.
// F.away = [{ id, acct, ticker, name, keeps: 적어 둔 카드들, had: 이 계좌에 이미 들어와 있는 것, qty: 잔고의 수량, deals: 파일의 거래, own }]. own = 따로 가진 주식이라고 답해 파일대로 넣는 것
const canAway = () => typeof byFile === 'function' && typeof plainNames === 'function';   // 새로고침하지 않은 옛 화면에는 없다
function setAway() {
  F.away = [];
  const typed = canAway() ? pf.filter(s => s.qty > QTY_EPS && (s.market === 'MANUAL' || unlistedOf(s)) && !byFile(s)) : [], parts = F.parts.filter(p => isUsed(p) && p.cls === 'KR');
  if (!typed.length) return;
  const moves = r => isTrade(r) || isMove(r), rowsOf = (p, t) => p.recs.filter(r => r.ticker === t && r.market === 'KR' && (p.t.type === 'balance' || moves(r)));
  for (const [acct, mine] of groupBy(parts, homeOf)) for (const ticker of new Set(mine.flatMap(p => p.recs.filter(r => r.ticker && r.market === 'KR' && (p.t.type === 'balance' || moves(r))).map(r => r.ticker)))) {
    const bals = mine.filter(p => p.t.type === 'balance' && rowsOf(p, ticker).length).sort((a, b) => a.asof < b.asof ? -1 : 1), row = (bals.flatMap(p => rowsOf(p, ticker))[0] || mine.flatMap(p => rowsOf(p, ticker))[0]), code = unlistedOf(row);
    // 앱이 기준가를 모르는 종목은 이름이 같고, 잔고에 산 가격이 없고, 시세도 없을 때만 같은 주식으로 본다
    const bare = !code && bals.length > 0 && bals.every(p => rowsOf(p, ticker).every(r => !(r.avg > 1))) && !(F.hist[ticker + ':KR'] || {}).closes, names = bare ? plainNames(row.name).filter(Boolean) : [];
    const like = s => code ? unlistedOf(s) === code : bare && s.market === 'MANUAL' && !unlistedOf(s) && plainNames(s.name).some(n => names.includes(n));
    const all = typed.filter(like), keeps = all.filter(s => !(s.apart || []).includes(acct));
    if (!keeps.length || all.some(s => (s.acct || '') === acct)) continue;
    const id = acct + '|' + ticker, seen = new Set(), deals = mine.filter(p => p.t.type === 'trades').flatMap(p => rowsOf(p, ticker)).filter(r => { const sig = [r.day, r.kind, r.qty, r.price].join('|'); return !seen.has(sig) && seen.add(sig); });
    F.away.push({ id, acct, ticker, name: row.name || keeps[0].name, keeps, had: pf.filter(s => (s.acct || '') === acct && s.qty > QTY_EPS && (canonTicker(s.ticker, s.market) === ticker || like(s))), qtys: bals.map(p => holdRows({ ...p, recs: rowsOf(p, ticker) })[0].qty), deals, own: F.ans.own.has(id) });
    if (!F.ans.own.has(id)) for (const p of mine) { const out = new Set(rowsOf(p, ticker)); p.recs = p.recs.filter(r => !out.has(r)); }
  }
}
const isAway = (acct, ticker) => F.away.some(x => !x.own && x.acct === acct && (x.ticker === ticker || x.had.some(s => canonTicker(s.ticker, s.market) === ticker)));
// 따로 가진 주식이라고 답한 것은 적어 둔 카드에 표시해, 다음부터 묻지도 빼지도 않는다
function keepApart() {
  const list = F.away.filter(x => x.own);
  for (const x of list) for (const s of pf) if (x.keeps.some(k => k.id === s.id)) s.apart = [...new Set([...(s.apart || []), x.acct])];
  if (list.length) save();
}
const awayView = () => F.away.map(x => {
  const at = `'${esc(acctName(x.acct))}'`, mine = [...new Set(x.keeps.map(s => `'${esc(s.acct || '미지정')}'`))].join(', '), have = cleanQty(total(x.keeps, s => s.qty)), last = x.qtys[x.qtys.length - 1], q = last ? fmtQty(last, 'KR') : '', had = cleanQty(total(x.had, s => s.qty)), gone = F.anew && x.had.every(s => F.res.plan.positions.some(p => p.key === tradeKey(s) && !(p.after.qty > QTY_EPS)));   // gone = 새로 만들면서 함께 빠진다
  if (x.own) return warnCard(`${esc(x.name)}${q && ` ${q}`}: ${at}에도 넣습니다`, `${mine}에 적으신 것과 다른 주식이라고 하셨습니다.`, btn(`같은 주식입니다 (${acctName(x.acct)}에는 넣지 않기)`, 'own', x.id, '-'));
  return warnCard(`${esc(x.name)}${q && ` ${q}`}: ${at}에는 넣지 않습니다`, [`${mine}에 이미 적혀 있는 주식입니다. ${at}에 또 넣으면 두 번 세게 되어, 적어 두신 수량(${fmtQty(have, x.keeps[0].market)})${x.keeps.every(s => s.avg > 1) ? '과 산 가격' : ''}을 그대로 씁니다.`,
    had > 0 && (gone ? `전에 ${at}에 들어와 있던 ${fmtQty(had, 'KR')}는 뺍니다.` : `전에 ${at}에 들어와 있던 ${fmtQty(had, 'KR')}는 그대로 있습니다. 넣으신 뒤 첫 화면 맨 위의 안내를 눌러 정리해 주세요.`),
    last && !x.qtys.some(n => Math.abs(n - have) < QTY_EPS) && `⚠️ 파일에는 ${q}, 앱에는 ${fmtQty(have, x.keeps[0].market)}입니다. 어느 쪽이 맞는지 봐 주세요.`,
    x.deals.length && `파일에 적힌 이 종목의 거래 ${x.deals.length}건(${x.deals.slice(0, 3).map(r => `${shortDate(r.day)} ${KINDS_KO[r.kind]} ${fmtQty(r.qty, 'KR')}`).join(', ')}${x.deals.length > 3 ? ' 등' : ''})도 넣지 않았습니다. ${mine}의 수량에 들어 있는지 봐 주세요.`].filter(Boolean).join('<br>'), btn('서로 다른 주식입니다 (둘 다 넣기)', 'own', x.id, '+'));
}).join('');
function count() {
  F.stamp = dataStamp();
  F.due = false;
  sort();
  for (const p of F.parts) {
    Object.assign(p, { apart: '', mute: false });   // 앞서 계산할 때 증권사 계좌를 나눠 본 것은 잊고 새로 본다
    const mine = setOf(p), by = mine.hand ? undefined : acctByBox(p);
    if (by !== undefined) mine.acct = by;
    else if (mine.acct === undefined) { mine.acct = p.cls === 'X' ? LEFT_OUT : guessAcct(p); mine.weak = !!p.weak; }
    p.acct = mine.acct;
    p.fixed = !!mine.hand || by !== undefined;   // 계좌를 직접 골랐거나 넣은 칸으로 아는 것은 짐작으로 바꾸지 않는다
    p.whole = F.anew && p.t.type === 'trades' && !!boxOf(p.x) && boxOf(p.x).kind === 'deals' && boxOf(p.x).acct === mine.acct && !F.parts.some(q => q.x === p.x && q !== p && q.recs.some(isTrade));   // 그 계좌의 거래내역 칸에 넣었고 다른 시장의 거래는 없는 파일
    if (p.t.type === 'balance') { p.told = p.asof; p.known = !!(mine.asof || (F.anew && boxOf(p.x)) || (p.asof && !(F.anew && p.soft))); p.asof = mine.asof || p.asof || (p.saved && p.saved < F.today ? p.saved : F.today); continue; }
    if (p.cls === 'US') toDollar(p);
    p.said = p.said || [p.from, p.to];   // 파일에 적힌 조회기간
    p.stated = !!(p.said[0] || p.said[1]);
    Object.assign(p, { from: mine.from || p.said[0], to: mine.to || p.said[1] });
  }
  const deals = F.parts.filter(p => p.t.type === 'trades');
  for (const p of deals) if (!p.fixed && p.cls !== 'X') { const to = acctBeside(p); if (to) p.acct = setOf(p).acct = to; }
  if (F.anew) {
    const bals = F.parts.filter(q => q.t.type === 'balance');
    F.year = yearFor(deals.flatMap(p => p.recs).filter(isTrade).map(x => x.day)).year;
    for (const p of bals) p.when = (!p.soft && p.told) || dayByPrice(p) || p.told;
    twinUp(bals, deals);
    for (const p of [...deals.filter(q => !q.acct), ...bals.sort((a, b) => (b.when || '') < (a.when || '') ? -1 : 1)]) {
      const mine = setOf(p), to = p.cls !== 'X' && !p.fixed && !p.twin && acctByPair(p);
      if (to) p.acct = mine.acct = to === UNSURE ? '' : to; else if (mine.weak && !p.fixed && !p.twin && p.t.type === 'balance') p.acct = mine.acct = '';
    }
    // 같은 계좌·같은 날의 것으로 본 잔고가 서로 다르면 적어도 하나는 다른 계좌의 것이다. 파일에 계좌가 적혀 있지 않으면 묻는다
    const text = p => p.recs.map(r => r.ticker + ' ' + r.qty).sort().join();
    for (const l of groupBy(bals.filter(p => isUsed(p) && p.cls !== 'X'), p => [p.acct, p.cls, p.when && isStart(yearEnd(F.year - 1), p.when) ? 's' : p.when].join('|')).values())
      if (new Set(l.map(text)).size > 1) for (const p of l) if (!p.fixed && !p.twin && !p.no && !acctWritten(p)) p.acct = setOf(p).acct = '';
  }
  setAway();
  pickLags(deals, F.hist, F.cal, memo().lags, p => setOf(p).lag);
  const dated = () => { for (const p of deals) dateEvents(p, F.cal[p.cls === 'US' ? 'US' : 'KR'], F.today); };
  dated();
  if (!F.anew) for (const p of deals) trustSpan(p);
  if (F.anew) return countAnew(deals);
  F.mixed = mixedGold({ hist: F.hist, year: openYear() });
  F.res = withoutMixed(F.mixed, () => planSplits({ parts: deals, balances: gatherBalances(), hist: F.hist, cal: F.cal, today: F.today, answers: F.ans, away: isAway }, dated));
  markBacks(F.res, F);
  F.divs = planDivs({ parts: deals.filter(isUsed), rate: day => rateOn(F, day), today: F.today, answers: F.ans.div });
  F.costs = costsOf();
  F.far = farOff();
  // 조회기간이 적혀 있지 않은 파일: 담은 기간의 바로 바깥에 앱에만 있는 기록이 있으면, 거기까지 조회한 파일인지 묻는다 (그렇다면 파일에 없는 기록이므로 지운다)
  const paired = new Set([...F.res.keys.values()].flatMap(k => [...k.pairs.keys()]));
  F.holes = F.res.groups.flatMap(holesOf);
  F.edges = F.res.groups.filter(g => g.ranges.length && !g.only && !g.parts.some(p => p.stated || setOf(p).span)).map(g => {
    const parts = g.parts.filter(p => p.range).sort((a, b) => a.range[0] < b.range[0] ? -1 : 1), first = parts[0].range[0], start = parts[0].said[0] || first.slice(0, 5) + '01-01', end = parts.map(p => { const got = p.saved || F.today; return p.said[1] && p.said[1] < got ? p.said[1] : got; }).sort().pop();
    const out = journalLog.flatMap(e => (e.trades || []).filter(t => t.type !== 'adjust' && t.ticker && (t.acct || '') === g.acct && clsOf(t) === g.cls && !paired.has(t)).map(t => ({ t, day: sessionDay(e, t) }))).filter(({ t, day }) => day <= end && day >= start && !g.covers(day, canonTicker(t.ticker, t.market)));
    return { g, parts, start, end, cut: parts.some(p => p.cut.length), early: out.filter(x => x.day < first), late: out.filter(x => x.day > first) };
  }).filter(x => x.early.length || x.late.length);
}
// 단가가 그날 시세와 크게 다른 거래: 종목이나 칸을 잘못 알아본 것일 수 있다 (분할 전의 거래도 여기에 걸린다)
const farOff = () => F.res.groups.flatMap(g => g.events.filter(isTrade).map(x => ({ x, close: closeAt(F.hist, x, x.day) })).filter(({ x, close }) => close > 0 && [close, close / sinceSplit(F.hist, x, x.day)].every(c => Math.abs(Math.log(x.price / c)) > (x.market === 'US' ? 0.42 : 0.32))));
// 파일에 적힌 실제 수수료·세금: 파일이 담은 해마다 이 파일들의 계좌 합계 → [{ year, fee, tax }]
function costsOf() {
  const groups = F.res.groups.filter(g => g.events.length), accts = groups.map(g => g.acct), settled = day => yearHistory.find(Y => day <= yearEnd(Y.year));
  const yearOn = (day, acct) => { const Y = settled(day); return day > (Y ? appStart(acct, Y) : sinceOf(acct)) ? Y ? Y.year : F.anew ? F.year : openYear() : 0; };
  return [...new Set(groups.flatMap(g => g.events.map(x => yearOn(x.day, g.acct))))].filter(Boolean).sort().map(year => {
    const Y = yearHistory.find(y => y.year === year), paid = paidCosts(canFrom() ? acct => Y ? startIn(acct, Y) : sinceOf(acct) : yearEnd(year - 1), Y ? yearEnd(year) : '9999', F.res.plan.log), sum = k => total([...new Set(accts)], a => (paid.get(a) || {})[k] || 0);
    return { year, fee: Math.round(sum('fee')), tax: Math.round(sum('tax')) };
  }).filter(c => c.fee || c.tax);
}
// 어느 파일에도 없는 기간: 지난번에 넣은 파일과 이번 파일 사이, 또는 이번에 고른 파일들 사이
function holesOf(g) {
  if (!g.ranges.length || g.only) return [];
  const cal = F.cal[g.cls === 'US' ? 'US' : 'KR'], first = g.ranges[0][0], out = [], hole = (a, b) => { const to = cal.before(b); if (to > a) out.push({ g, from: addDay(a, 1), to }); };
  const last = journalLog.filter(e => e.file && e.file[0] < first && (e.trades || []).some(t => (t.acct || '') === g.acct && clsOf(t) === g.cls)).map(e => e.file[1]).sort().pop();
  if (last) hole(last, first);
  const stated = g.parts.filter(p => p.range && p.from && p.to).map(p => p.range).sort((a, b) => a[0] < b[0] ? -1 : 1);
  stated.reduce((end, r) => { if (end) hole(end, r[0]); return end > r[1] ? end : r[1]; }, '');
  const cuts = g.parts.flatMap(p => (p.cut || []).filter(([from, to]) => !g.parts.some(q => q !== p && q.range && q.range[0] <= from && q.range[1] >= to)).map(([from, to]) => ({ g, from, to, soft: true, cut: true })));
  return [...out, ...cuts, ...blanksOf(g.parts, cal, {}).filter(b => !cuts.some(c => c.from <= b.to && c.to >= b.from)).map(b => ({ g, ...b, soft: true }))];
}
// 앱 기록들을 한 줄로: 05/12 엔비디아 매도 10주, …
const dealNames = l => l.slice(0, 4).map(({ t, day }) => `${shortDate(day)} ${esc(t.name || t.ticker)} ${side(t.type)} ${fmtQty(t.qty, t.market)}`).join(', ') + (l.length > 4 ? ` 등 ${l.length}건` : '');
// 파일에 거래가 하나도 없는 기간의 까닭. cut = 조회기간에는 들어 있는 기간
const lackText = cut => cut ? '조회기간에는 들어 있으니, 표를 끝까지 내려 모두 불러오기 전에 저장한 파일일 수 있습니다. 그렇다면 끝까지 내린 뒤 다시 저장한 파일로 바꿔 주세요.' : '그 기간의 파일이 빠졌거나 표를 끝까지 내리지 않고 저장했으면, 다시 받아 더해 주세요.';
// 바뀌는 종목들
const qtyMoved = p => Math.abs(p.before.qty - p.after.qty) > QTY_EPS;
const avgMoved = p => p.after.qty > QTY_EPS && Math.abs(p.before.avg / p.after.avg - 1) > AVG_GAP, fxMoved = p => p.market === 'US' && p.after.qty > QTY_EPS && p.before.qty > QTY_EPS && p.before.fx > 0 && p.after.fx > 0 && Math.abs(p.before.fx / p.after.fx - 1) > AVG_GAP;
const movedNow = () => F.res.plan.positions.filter(p => qtyMoved(p) || avgMoved(p) || fxMoved(p));
// 계산한 수량이 지금과 같아도 다른 후보가 있으면 묻는다. 후보가 하나뿐이면 묻지 않고 '한번 봐 주세요'에 적어 둔다
const sameQty = a => Math.abs(a.value - a.now) <= QTY_EPS, others = a => a.options.filter(o => Math.abs(o.qty - a.value) > QTY_EPS && Math.abs(o.qty - a.now) > QTY_EPS).slice(0, 2);
const openAsks = () => F.res.asks.filter(a => !a.answered && (a.must || !sameQty(a) || others(a).length)), vagueAsks = () => F.res.asks.filter(a => !a.answered && !a.must && sameQty(a) && !others(a).length);
const openReal = () => F.res.real.filter(r => r.typed && r.to !== r.was && !F.ans.real.has(r.id));
const isUsed = p => p.acct && p.acct !== LEFT_OUT;
const blocks = () => [
  ...F.tables.filter(x => !isReady(x)).map(x => `${x.file}: 칸을 확인해 주세요`),
  ...(F.unknown.length ? [`어느 종목인지 모르는 이름이 ${F.unknown.length}개 있습니다`] : []),
  ...F.parts.filter(p => !p.acct).map(p => `${p.x.file}: 계좌를 골라 주세요`),
  ...F.parts.filter(p => p.vague && isUsed(p)).map(p => `${p.x.file}: 언제의 잔고인지 골라 주세요`),
  ...F.twins.filter(t => t.how === 'ask').map(t => `${acctName(t.acct)} ${twinName(t)}: 파일 ${t.own.length}개를 더할지, 하나만 쓸지 골라 주세요`),
  ...(F.res && F.res.anew ? F.res.anew.groups.filter(g => g.edge && g.edge.k).map(g => `${acctName(g.acct)} ${g.edge.k.name}: 지금 몇 주인지 골라 주세요`) : []),
];

// ③ 넣기
// 넣기를 눌렀는데 넣지 않은 까닭은 맨 위와, 누른 분이 보고 있는 단추 바로 위에 함께 적는다
function halt(text) {
  F.note = F.near = text;
  draw();
  const el = document.querySelector('#journal-content .bk-near');
  if (el) el.scrollIntoView({ block: 'center' });
}
// 이미 정산한 해의 연말 보유에 새로 들어온 종목의 그해 마지막 종가. 함께 적어 두지 않으면 정산 결과를 산 값으로 세고, 첫 화면에서 종가를 넣어 달라고 한다
function lastCloses() {
  for (const Y of yearHistory.filter(Y => !Y.skipped)) for (const x of heldAt(Y.year, Y.fx).values()) {
    const key = priceKey(x), has = Y.items.some(i => priceKey(i) === key && i.close != null) || (Y.closes || {})[key];
    if (has || x.fresh || !(x.qty > 0) || x.market === 'MANUAL') continue;
    const { close, day } = closeFor(x, { hist: F.hist, day: yearEnd(Y.year), rate: Y.fx, close: new Map(), old: null });
    if (close > 0 && day) Y.closes = { ...Y.closes, [key]: { close, day } };
  }
}
async function put() {
  pullFromStorage();
  if (F.today !== localDay()) { await match(++turn); if (F) halt('날짜가 바뀌어 다시 계산했습니다. 바뀐 내용을 보고 다시 눌러 주세요'); return; }
  if (F.stamp !== dataStamp()) { plan(); halt('그 사이 앱의 기록이 바뀌어 다시 계산했습니다. 바뀐 내용을 보고 다시 눌러 주세요'); return; }
  // 단추를 누르지 않고 적어만 둔 것도 넣는다
  if (!takeEdit()) return;
  if (pending(document.getElementById('journal-content')).some(x => x.options)) { alert("칸의 뜻을 바꾸고 아직 '다시 읽기'를 누르지 않으셨습니다. 누르신 뒤에 넣어 주세요."); return; }
  if (F.due) { plan(); if (F.err) { draw(); return; } }
  const blank = F.res.noAvg.filter(a => !a.answer), odd = F.res.noAvg.filter(a => a.answer && a.ref > 0 && (a.value > a.ref * 8 || a.value < a.ref / 8)), names = l => l.slice(0, 6).map(a => stockLabel(a.k)).join(', ') + (l.length > 6 ? ` 외 ${l.length - 6}개` : '');
  if (odd.length && !await confirmFresh(`적으신 평단이 그때 시세와 크게 다릅니다.\n\n${odd.slice(0, 8).map(a => `· ${stockLabel(a.k)}: ${fmtPx(a.value, a.k.market)} (그때 시세 ${fmtPx(a.ref, a.k.market)})`).join('\n')}${odd.some(a => a.k.market === 'US') ? '\n\n미국 주식은 달러로 적어 주세요.' : ''}\n\n이대로 넣을까요?`)) return;
  if (F.anew) return putAnew();
  if (blank.length && !await confirmFresh(`산 가격(평단)을 적지 않은 종목이 ${blank.length}개 있습니다.\n${names(blank)}\n\n${blank.every(a => a.held) ? '그날의 시세로 산 것으로 보아, 지금까지의 손익은 0원으로 시작합니다.' : '그때 시세로 계산하므로 실현손익이 증권사와 다르게 나옵니다.'} 이대로 넣을까요?`)) return;
  const todo = [...openAsks().map(a => `· ${stockLabel(a.k)}: ${fmtQty(a.now, a.k.market)}${!sameQty(a) ? ` → ${fmtQty(a.value, a.k.market)}` : ` 그대로 (${a.must ? '파일에는 산 기록이 없음' : `다른 계산으로는 ${others(a).map(o => fmtQty(o.qty, a.k.market)).join(' 또는 ')}`})`}`), ...openReal().map(r => `· ${r.acct || '미지정'} ${yearWord(r)} 실현 수익금: ${won(r.was)} → ${won(r.to)}`)];
  if (todo.length && !await confirmFresh(`아직 고르지 않은 것이 ${todo.length}개 있습니다.\n\n${todo.slice(0, 12).join('\n')}${todo.length > 12 ? `\n… 외 ${todo.length - 12}개` : ''}\n\n이대로 넣을까요?`)) return;
  // 기준일을 따로 정한 계좌의 기준일 앞 거래가 있으면, 시작 금액을 그날의 종가로 고칠 수 있게 받아 둔다
  if (canFrom() && typeof knowStarts === 'function') {
    const mark = () => JSON.stringify([storeRaw.pf_kis, storeRaw.pf_journal, storeRaw.pf_dividends, yearAccounts.map(({ fromPx, yearEndEval, yearEndPnl, ...a }) => a)]), was = mark();
    await knowStarts(F.res.plan);
    if (!F) return;
    if (mark() !== was) { plan(); halt('그 사이 앱의 기록이 바뀌어 다시 계산했습니다. 바뀐 내용을 보고 다시 눌러 주세요'); return; }
    F.stamp = dataStamp();
  }
  if (!await keepUndo('증권사 파일 넣기', false, { adds: true })) return;
  const { res, divs, costs, mixed } = F, moved = movedNow(), backs = backsOf(res), first = b => { const Y = b.year && yearHistory.find(y => y.year === b.year), a = (Y ? Y.accts || [] : yearAccounts).find(a => (a.name || '') === b.acct) || {}; return Math.round((Y ? a.prevPnl : a.yearEndPnl) || 0); }, count = how => res.changes.filter(c => c.how === how).length, cut = res.gone.filter(g => !g.keep).length, fixed = count('date') + count('fix');
  const ok = saveTogether(() => {
    withYears(() => {
      applyPlan(res.plan);
      if (mixed) { mixed.save(); for (const b of backs) if (!b.year && mixed.sets.has(b.acct)) yearAcct(b.acct).yearEndPnl += b.diff; }
      if (divs.changed || divs.quiet) changeDivs(() => splitDivs(divs.list));
      lastCloses();
    });
    if (res.freed) { journalBaseline = null; saveBaseline(); checkCache = null; }
    keepApart();
    for (const d of dailyPnl) if (res.plan.links.has(d.journalId)) d.journalId = res.plan.links.get(d.journalId);
    saveDailyPnl();
    cleanDailyLinks();
    snapshotDailyPnl();
  }, '파일의 거래를 넣지');
  if (!ok) { plan(); halt('저장 공간이 부족해 넣지 못했습니다. 앱의 기록은 그대로입니다'); return; }
  keepMemo();
  render();
  sealUndo();
  const say = moved.map(p => qtyMoved(p) ? `${stockLabel(p)} ${fmtQty(p.before.qty, p.market)} → ${fmtQty(p.after.qty, p.market)}` : avgMoved(p) ? `${stockLabel(p)} 평단 ${fmtPx(p.before.avg, p.market)} → ${fmtPx(p.after.avg, p.market)}` : `${stockLabel(p)} 매입환율 ${fmt(p.before.fx)} → ${fmt(p.after.fx)}`);
  F = { ...fresh(), step: 'done', prev: F, done: [
    res.groups.length ? '파일의 거래를 넣었습니다' : divs.changed ? '파일의 배당금을 넣었습니다' : '바꿀 것이 없었습니다. 앱의 기록은 그대로입니다',
    [res.groups.some(g => g.events.length) && `이미 있던 거래 ${res.same}건`, count('new') && `새로 넣은 거래 ${count('new')}건`, fixed && `고친 거래 ${fixed}건`, cut && `지운 기록 ${cut}건`].filter(Boolean).join(' · '),
    odd.length + F.res.noAvg.length > blank.length && `평단을 적으신 ${F.res.noAvg.length - blank.length}종목은 그 평단으로 계산했습니다`, blank.length && `평단을 적지 않은 ${blank.length}종목은 그때 시세로 계산했습니다. 같은 파일을 다시 넣으시면 적을 수 있습니다`,
    ...say.slice(0, 15), ...(say.length > 15 ? [`… 외 ${say.length - 15}종목`] : []),
    ...res.real.filter(r => r.to !== r.was).map(r => `${r.acct || '미지정'} ${yearWord(r)} 실현 수익금 ${won(r.was)} → ${won(r.to)}`),
    ...backs.map(b => `평단을 바로잡아도 ${b.year ? `${b.year}년` : '금년'} 손익은 그대로이도록 '${b.acct || '미지정'}' 계좌의 시작 손익액도 함께 고쳤습니다: ${won(first(b) - b.diff)} → ${won(first(b))}`),
    ...(divs.changed ? divs.sums.map(s => `${s.year}년 배당금 ${s.was === s.now ? `${fmt(s.now)}원 (입금액 확인)` : `${fmt(s.was)}원 → ${fmt(s.now)}원`}`) : []), ...costs.map(c => `${c.year}년 수수료 ${fmt(c.fee)}원, 거래세 ${fmt(c.tax)}원을 '세후 실제 손익'에서 뺍니다`),
    ...(mixed ? [mixedNote(mixed)] : []), ...(res.freed ? ['기준점은 해제했습니다 (잠가 두었던 기록까지 파일로 다시 계산했습니다)'] : []), ...takeYearNote()] };
  turn++;
  draw();
  freshPrices().catch(() => null);
}
function keepMemo() {
  const m = memo(), last = (o, n) => Object.fromEntries(Object.entries(o).slice(-n)), forms = { ...m.forms }, accts = { ...m.accts }, lags = { ...m.lags };
  for (const x of F.tables) { const sig = x.t.lay && signature(x.t.lay.names); if (sig && !sig.startsWith('#') && F.forms[sig] && isReady(x)) { delete forms[sig]; forms[sig] = F.forms[sig]; } }
  for (const p of F.parts) if (last3(p.no) && isUsed(p)) accts[last3(p.no) + '|' + p.cls] = p.acct;
  for (const p of F.parts) if (p.t.type === 'trades' && isUsed(p) && p.sure && p.lags.length > 1 && !lagKey(p).startsWith('#')) { delete lags[lagKey(p)]; lags[lagKey(p)] = p.lag; }
  const names = { ...m.names, ...Object.fromEntries([...F.names].map(([id, s]) => [id, { ticker: s.ticker, market: s.market, name: s.name }])) };
  try { localStorage.setItem(MEMO, JSON.stringify({ forms: last(forms, 40), accts, names: last(names, 500), lags: last(lags, 40) })); } catch(e) {}
}
// 평단·수량을 잔고에 맞추면서 시작 손익에서도 함께 옮기는 금액 [{ year, acct, diff }]
const backsOf = res => canBack() ? backDiffs(sumBacks(journalLog), sumBacks(res.plan.log)).filter(b => Math.abs(b.diff) >= 1000) : [];
const yearWord = r => r.settled ? `${r.year}년` : '금년', won = v => (v ? fmtSign(v) : '0') + '원';

// ④ 그리기
const on = (name, id = '', more = '') => `onclick="broker.act('${name}',this)" data-id="${esc(id)}"${more !== '' ? ` data-more="${esc(more)}"` : ''}`;
// 날짜 칸. 글자로 치면 한 글자마다 바뀐 것으로 온다 → Enter를 누르거나 칸을 떠날 때 받는다 (달력에서 고르면 바로)
const dateBox = (name, value, id, more = '') => `<input type="date" class="bk-date" value="${esc(value)}" data-id="${esc(id)}" ${more} onkeydown="this.typed=event.key!=='Enter';if(!this.typed)broker.day('${name}',this)" onchange="if(!this.typed)broker.day('${name}',this)" onblur="if(this.typed)broker.day('${name}',this)">`;
function day(name, el) { el.typed = false; if (el.value !== el.defaultValue) act(name, el); }
const btn = (label, name, id, more, main) => `<button${main ? ' class="main"' : ''} ${on(name, id, more)}>${esc(label)}</button>`;
const card = (body, btns, cls = '') => `<div class="check-item${cls && ' ' + cls}">${body}${btns ? `<div class="check-btns">${btns}</div>` : ''}</div>`;
const sub = (t, css = '') => `<div class="yr-sub"${css && ` style="${css}"`}>${t}</div>`;
const head = (t, help) => `<div class="check-title">${t}</div>${help ? `<div class="check-help">${help}</div>` : ''}`;
const details = (id, cls, title, body, opened) => `<details class="${cls}"${F.more.has(id) || (opened && !F.more.has('-' + id)) ? ' open' : ''} ontoggle="broker.act('fold',this)" data-id="${esc(id)}">${title}${body}</details>`;
const fold = (id, title, body, opened) => details(id, 'check-fold', `<summary class="check-title">${title}</summary>`, body, opened);
const who = k => `<b>${esc(k.name || k.ticker)}</b>${k.acct ? ` <span class="yr-sub">${esc(k.acct)}</span>` : ''}`;
const side = s => s === 'sell' ? '매도' : '매수';
const opts = (list, now) => list.map(([v, label]) => `<option value="${esc(v)}"${String(v) === String(now) ? ' selected' : ''}>${esc(label)}</option>`).join('');
const PART_KO = { KR: '국내주식', US: '미국주식', GOLD: '금현물', SILVER: '은', X: '다른 나라 주식' };
const longDay = d => d ? d.replace(/-/g, '.') : '';
const picker = (label, cls, css = '', id = '') => `<label class="${cls}" style="display:block;text-align:center;box-sizing:border-box;cursor:pointer;${css}">${label}<input type="file" multiple data-id="${id}" onchange="broker.act('file',this)" style="position:absolute;width:1px;height:1px;opacity:0"></label>`;
const morePicker = label => picker(label, 'btn-secondary', 'padding:10px;font-size:13px;margin:0 0 6px');

function view(el) {
  if (!F) F = fresh();
  if (F.step === 'check' && !F.err && F.stamp !== dataStamp()) { plan(); F.note = '앱의 기록이 바뀌어 다시 계산했습니다'; }
  const kept = new Map(pending(el).map(x => [x.dataset.keep, x.value]));   // 단추를 누르기 전에 다시 그려도 적던 글자와 고르던 칸은 그대로 둔다
  el.innerHTML = `<div class="modal-title" style="display:flex;align-items:center;justify-content:space-between;margin-bottom:12px"><span>증권사 파일 넣기</span>
    <button ${on('back')} style="font-size:12px;padding:4px 12px;border-radius:6px;border:1px solid var(--border);background:var(--bg3);color:var(--text2);cursor:pointer">← 뒤로</button></div>` + (F.step === 'busy' ? busyView() : F.step === 'lock' ? lockView() : F.step === 'check' ? checkView() : F.step === 'slots' ? slotsView() : F.step === 'done' ? doneView() : pickView());
  for (const x of el.querySelectorAll('[data-keep]')) if (kept.has(x.dataset.keep)) x.value = kept.get(x.dataset.keep);
}
// 고쳐 놓고 아직 단추를 누르지 않은 칸들
const pending = el => [...el.querySelectorAll('[data-keep]')].filter(x => x.options ? [...x.options].some(o => o.selected !== o.defaultSelected) : x.value !== x.defaultValue);
const pickView = () => { const y = anewYear(), ways = id => `<button class="q-save" ${on('slots', '', id)}>계좌별로 파일 넣기</button>${picker('한꺼번에 고르기', 'btn-secondary', 'padding:10px;font-size:13px;margin:8px 0 0', id)}`; return noticeHtml() + `<div class="check-help" style="font-size:13px;color:var(--text2)">증권사에서 받은 엑셀·CSV·PDF 파일을 읽습니다. 비밀번호가 걸린 PDF도 됩니다. 무엇이 바뀌는지 먼저 보여 드린 뒤 확인을 누르셔야 들어갑니다.</div>
  <div class="check-item bk-way"><b>${y}년을 파일로 새로 만들기</b>${sub(`앱에 적힌 ${y}년 기록은 무시하고, 고르신 파일만으로 ${y}년 손익을 처음부터 다시 계산합니다. 파일이 없는 계좌는 그대로 둡니다.`)}
    <ol><li><b>${y}년 1월 1일 잔고</b> (${y - 1}년 12월 말 잔고도 됩니다. 그 뒤에 시작한 계좌는 없어도 됩니다)</li><li><b>1월 1일부터 지금까지의 거래내역</b></li><li><b>지금 잔고</b> (수량이 맞는지 확인합니다)</li></ol>${ways('anew')}</div>
  <div class="check-item bk-way"><b>지금 기록에 더하기</b>${sub('앱의 기록과 맞춰 보고, 빠진 거래를 넣고 틀린 것을 고칩니다. 한 달에 한 번처럼 이어서 넣을 때 쓰세요. 수량만 맞추시려면 <b>지금 잔고</b> 파일만 넣으셔도 됩니다.')}${ways('add')}</div>
  <div class="check-help" style="margin-top:14px"><b>계좌별로 파일 넣기</b>는 계좌와 파일 종류를 칸으로 정해 주는 방법이라 헷갈리지 않습니다. <b>한꺼번에 고르기</b>는 앱이 파일을 보고 알아맞힙니다.</div>${howText()}`; };
const howText = () => `<div class="check-help" style="margin-top:14px">앱의 기록은 이 기기에만 있으니, PC에서 받은 파일은 이 기기로 옮긴 뒤 골라 주세요.</div>
  <div class="check-help">파일은 이 기기 안에서만 읽고 서버에 올리지 않습니다. 처음 보는 양식이면 칸 제목과 예시 몇 줄(날짜·종목·수량·금액)만 AI에 보내 칸의 뜻을 묻습니다. 계좌번호와 이름은 가립니다.</div>
  ${fold('how', '어디서 받나요?', `<div class="check-help"><b>키움 국내</b> 영웅문4 [0365] 거래내역에서 표를 오른쪽 클릭 → Excel로 저장<br><b>키움 해외</b> 영웅문Global [2110] 거래내역. 한 번에 3개월까지라 나눠 받아 모두 고르면 됩니다<br><b>키움 금현물</b> 영웅문4 [1365]<br><b>메리츠</b> 거래내역 화면의 엑셀 저장이나 파일로 보내기<br>표가 길면 <b>맨 아래까지 내려</b> 모두 불러온 뒤 저장해 주세요. 불러온 줄만 담길 수 있습니다<br>마지막 2~3일의 거래는 결제 전이라 거래내역에 없을 수 있습니다. 지금 잔고를 넣으시면 그만큼도 맞춥니다<br>PDF로만 받을 수 있으면 PDF도 됩니다. 둘 다 있으면 엑셀이 더 정확합니다<br>화면 번호는 바뀌었을 수 있습니다. 기간이 서로 겹쳐도 같은 거래는 한 번만 셉니다.</div>`)}`;
// 비밀번호가 걸린 PDF. 브라우저가 비밀번호를 저장하겠냐고 묻지 않도록 password 칸을 쓰지 않고 글자만 가린다
function lockView() {
  const n = F.locked.length, wrong = F.locked.some(x => x.wrong);
  return card(`<b>${n > 1 ? `비밀번호가 걸린 PDF ${n}개` : '비밀번호가 걸린 PDF입니다'}</b>${sub(F.locked.map(x => `📄 ${esc(x.f.name)}`).join('<br>'), 'word-break:break-all')}${wrong ? `<div style="margin-top:8px;font-size:13px;color:var(--down)">${F.opened ? `${F.opened}개는 열었습니다. 남은 파일은` : '파일이'} 이 비밀번호로 열리지 않습니다. 다시 적어 주세요</div>` : ''}`,
    `<input class="bk-in bk-key" type="text" placeholder="비밀번호" aria-label="PDF 비밀번호" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" data-1p-ignore data-lpignore="true" onkeydown="if(event.key==='Enter'&&!event.isComposing)this.nextElementSibling.click()">` + btn('열기', 'unlock', '', '', true) + btn(n > 1 ? '이 파일들은 빼기' : '이 파일은 빼기', 'unlocked') + `<label class="bk-peek"><input type="checkbox" onchange="this.closest('.check-item').querySelector('.bk-key').classList.toggle('bk-shown',this.checked)"> 글자 보이기</label>`, 'bk-warn')
    + `<div class="check-help">증권사가 알려 준 비밀번호를 적어 주세요. 생년월일 6자리(예: 850101)인 경우가 많습니다.</div><div class="check-help">비밀번호는 이 화면에서 파일을 여는 데만 씁니다. 저장하지 않고, 서버나 AI로 보내지 않습니다.</div>`;
}
const busyView = () => `<div class="yr-sum">${sub('잠시만 기다려 주세요')}<div style="font-size:14px;font-weight:600;color:var(--text);margin-top:6px;word-break:break-all">${esc(F.say || '파일을 읽는 중')}…</div></div>`;
const doneView = () => `<div class="notice">${F.done.filter(Boolean).map((l, i) => `<div${i ? '' : ' style="font-weight:700"'}>${esc(l)}</div>`).join('')}</div>
  <div class="check-btns">${undoInfo() ? btn('↩ 되돌리기', 'undo') : ''}${btn('다른 파일 넣기', 'again')}${btn('일지로', 'back', '', '', true)}</div>
  ${undoInfo() ? '<div class="check-help" style="margin-top:10px">나중에 되돌리려면 📔 일지 → 🔍 수량 점검의 되돌리기를 누르시면 됩니다.</div>' : ''}`;

// 파일 한 조각(계좌·시장)
const lagPick = p => `<div class="check-btns"><select data-id="${esc(p.id)}" onchange="broker.act('lag',this)">${opts(p.lags.map(l => [l, LAG_NAME[l]]), p.lag)}</select></div>`;
const unsureDay = p => p.t.type === 'trades' && isUsed(p) && p.lags.length > 1 && !p.sure && p.events.some(isTrade);
// 새로 만들 때, 기준일이 적혀 있지 않은 잔고가 작년 말 것인지 지금 것인지 고르는 단추
function whenPick(p) {
  if (!F.anew || (p.told && !p.soft && !p.vague) || !F.year || !isUsed(p) || (boxOf(p.x) && !p.vague && !setOf(p).asof)) return '';
  const y0 = yearEnd(F.year - 1), mine = !p.vague && (isStart(y0, p.asof) ? 'a' : p.asof >= addDay(F.today, -10) ? 'b' : '');
  return sub(p.vague ? boxOf(p.x) ? `'${slotName(boxOf(p.x).kind)}' 칸에 넣으셨는데, 적힌 가격과 거래를 보면 ${boxOf(p.x).kind === 'start' ? '지금 잔고' : '작년 말 잔고'} 같습니다. 골라 주세요` : '언제의 잔고인지 파일에 적혀 있지 않습니다. 골라 주세요' : p.known ? '' : '기준일이 분명히 적혀 있지 않아 가격과 거래를 보고 정했습니다. 다르면 바꿔 주세요', `margin-top:6px${p.vague ? ';color:var(--gold)' : ''}`) + `<div class="check-btns">${btn(`${F.year}년 1월 1일`, 'when', p.id, y0, mine === 'a')}${btn('지금', 'when', p.id, F.today, mine === 'b')}</div>`;
}
const partTitle = p => `${PART_KO[p.cls] || p.cls} ${p.t.type === 'balance' ? '잔고' : '거래내역'}`;
function partCard(p) {
  const mine = setOf(p), T = p.recs.filter(isTrade), n = f => p.recs.filter(f).length, moves = n(isMove), divs = n(isDiv), no = last3(p.no);
  let html = `<div><b>${partTitle(p)}</b>${no ? ` <span class="yr-sub">계좌 끝자리 ${esc(no)}</span>` : ''}</div>`;
  if (p.cls === 'X') return html + sub('앱은 한국과 미국 주식만 다루므로 넣지 않습니다');
  html += p.t.type === 'balance' ? sub(`${p.recs.length}종목 · 기준일 ${dateBox('asof', p.vague ? '' : p.asof, p.id)}${p.known || F.anew ? '' : ' (파일에 없어 받은 날로 봤습니다)'}`) + whenPick(p)
    : sub(`${[T.length && `매수 ${T.filter(x => x.kind === 'buy').length}건 · 매도 ${T.filter(x => x.kind === 'sell').length}건`, moves && `입고·분할 ${moves}건`, divs && `배당 ${divs}건`].filter(Boolean).join(' · ')}${p.range ? ` · ${p.lag ? '거래일 ' : ''}${longDay(p.range[0])} ~ ${longDay(p.range[1])}` : ''}`);
  if (p.undated) html += sub('가격이 그날 것이 아니어서 수량과 평단만 쓰고, 그날의 종가는 시세에서 가져왔습니다', 'margin-top:6px');
  if (p.won) html += sub(p.t.type === 'balance' ? '평단이 원화로 적혀 있어 수량만 맞춥니다' : '단가가 원화로 적혀 있어 그날의 환율로 나눠 달러로 바꿨습니다. 실제 체결가와 조금 다를 수 있습니다', 'margin-top:6px;color:var(--gold)');
  const accts = [...(mine.acct ? [] : [['', '계좌를 골라 주세요']]), ...[...new Set([...acctList(), ...[...F.set.values()].map(s => s.acct)])].filter(a => a && a !== LEFT_OUT && a !== BARE).map(a => [a, a]), ...(hasBare() ? [[BARE, acctName(BARE)]] : []), ['+', '새 계좌 만들기…'], [LEFT_OUT, '이 부분은 넣지 않기']];
  html += `<div class="check-btns"><select data-id="${esc(p.id)}" onchange="broker.act('acct',this)"${mine.acct ? '' : ' style="border-color:var(--gold);color:var(--gold)"'}>${opts(accts, mine.acct || '')}</select></div>`;
  if (unsureDay(p)) {
    const x = p.events.find(isTrade), raw = x && p.recs.find(r => r.at === x.at && r.kind === x.kind);
    html += sub(`날짜 칸이 사고판 날인지 결제일인지 분명하지 않아 이렇게 읽었습니다${raw ? `. 예: ${shortDate(raw.day)}로 적힌 ${esc(x.name || x.ticker)} ${side(x.kind)} ${fmtQty(x.qty, x.market)} → ${shortDate(x.day)} 거래` : ''}`, 'margin-top:8px;color:var(--gold)') + lagPick(p);
  }
  return html;
}
// 표 하나: 읽은 결과, 계좌, 자세히
function tableCard(x) {
  const { t } = x, why = doubts(t), title = `<span style="word-break:break-all">📄 ${esc(x.file)}${x.sheet ? ` · ${esc(x.sheet)}` : ''}</span>`;
  if (!isReady(x)) return card(`${sub(title)}<b>${t.type ? '읽은 내용이 맞는지 확인이 필요합니다' : '어떤 표인지 알아보지 못했습니다'}</b>${sub(`${esc([...(x.aiErr ? [x.aiErr] : []), ...why].join('. '))}. 칸의 뜻을 골라 주시면 다음부터는 묻지 않습니다.`)}${colsView(x)}`,
    btn('다시 읽기', 'reread', x.id, '', true) + (t.lay && !t.lay.gold && !t.lay.us && isNameless(t.lay.recs, colsOf(t.roles || t.lay.names.map(roleOf), 'code', 'name')) ? btn('금현물 파일입니다', 'gold', x.id) : '') + (t.type && t.good && !t.out.some(r => r.kind === '?' && r.qty > 0) ? btn('이대로 맞음', 'fine', x.id) : '') + btn('이 파일은 빼기', 'out', x.id), 'bk-warn');
  const parts = F.parts.filter(p => p.x === x), T = t.type === 'trades' ? t.trades : [], miss = T.filter(r => !(r.qty > 0 && r.price > 0 && hasStock(r))), lost = [...miss, ...t.out.filter(r => r.kind === '?' && !miss.includes(r)), ...(t.junk || [])], n = (...k) => t.out.filter(r => k.includes(r.kind)).length;
  const proof = t.type === 'trades' ? (t.raw ? `✓ 수량 × 단가 = 금액 ${t.checked}건 확인${t.checked < t.raw ? ` (${t.raw - t.checked}건은 다름)` : ''}` : '') + (t.leftOk && !t.leftBad ? `${t.raw ? '<br>' : ''}✓ 잔고 수량도 끊김 없이 이어집니다` : '') : t.checked ? `✓ 수량 × 단가 = 금액 ${t.checked}종목 확인` : '';
  const rest = [['환전', n('fx')], ['입출금', n('cashin', 'cashout')], ['이자', n('interest')], ['수수료·세금', t.out.filter(r => r.kind === 'fee' && !isDivTax(r)).length], ['주식이 아닌 상품', n('other')]].filter(r => r[1]).map(([w, c]) => `${w} ${c}건`).join(' · ');
  const taught = Object.entries((t.form && t.form.words) || {}).filter(([w]) => t.out.some(r => flat(r.word).includes(w))), dated = parts.filter(p => p.t.type === 'trades' && isUsed(p) && p.lags.length > 1 && p.sure);
  const more = `${dated.map(p => sub(`${PART_KO[p.cls]} 날짜 칸을 이렇게 읽었습니다`) + lagPick(p)).join('')}${rest ? sub(`${rest}은 수량과 손익 계산에 쓰지 않습니다`, 'margin-top:8px') : ''}${lost.length ? sub(`넣지 않은 줄 ${lost.length}개`, 'margin-top:8px') + lost.slice(0, 12).map(r => sub(`· ${esc(r.cells.filter(v => v !== '').join(' | ').slice(0, 120))}`, 'word-break:break-all')).join('') : ''}${colsView(x)}`;
  const body = (parts.length ? parts.map((p, i) => `<div${i ? ' style="border-top:1px solid var(--border);margin-top:10px;padding-top:10px"' : ''}>${partCard(p)}</div>`).join('') : `<b>매수·매도가 없는 표입니다</b>${sub(rest ? `${rest}은 수량과 손익 계산에 쓰지 않습니다` : '넣을 것이 없습니다')}`)
    + (proof ? sub(proof, 'margin-top:8px;color:var(--up)') : '')
    + (t.form ? sub(`${t.form.hand ? '골라 주신 칸으로 읽었습니다' : 'AI가 알려 준 칸의 뜻으로 읽고, 숫자는 다시 계산해 확인했습니다'}${taught.length ? `. 거래 종류: ${taught.map(([w, k]) => `${esc(w)} = ${KINDS_KO[k]}`).join(', ')}` : ''}`, 'margin-top:4px') : '')
    + fold('t' + x.id, '자세히', more + `<div class="check-btns">${btn('칸을 고쳐 다시 읽기', 'reread', x.id)}${btn('이 파일은 빼기', 'out', x.id)}</div>`);
  // 파일이 여럿이면 확인할 것이 없는 파일은 한 줄로 접는다
  if (F.tables.length < 3 || !parts.length || parts.some(p => !p.acct || unsureDay(p))) return card(sub(title) + body);
  return details('f' + x.id, 'check-item bk-file', `<summary><span>${parts.map(p => `<b>${partTitle(p)}</b> → ${p.acct === LEFT_OUT ? '넣지 않음' : esc(acctName(p.acct))}`).join('<br>')}${sub(title)}</span></summary>`, `<div style="margin-top:10px">${body}</div>`);
}
// 칸마다 뜻을 고르는 표
function colsView(x) {
  const { lay } = x.t;
  if (!lay) return '';
  const now = isReady(x) ? x.t.roles : hintRoles(lay, x.t.roles || lay.names.map(roleOf)), rows = lay.recs.filter(r => r.cells.filter(v => v !== '').length > 2).slice(0, 3), words = [...new Set(x.t.out.filter(r => r.kind === '?' && r.qty > 0).map(r => r.word))].slice(0, 12);
  const same = { tday: 'date', oday: 'date' }, ids = new Set(ROLE_KO.map(r => r[0]));
  return `<div class="bk-cols">${words.map(w => `<label><span>거래 종류 <b>${esc(w)}</b></span><select data-word="${esc(w)}" data-keep="${esc(`${x.id}|w|${w}`)}">${opts([['', '골라 주세요'], ...Object.entries(KINDS_KO)], '')}</select></label>`).join('')}
    <label><span>표의 종류</span><select data-type data-keep="${esc(x.id + '|t')}">${opts([['trades', '거래내역'], ['balance', '잔고 (가진 종목)']], x.t.type || x.want || 'trades')}</select></label>
    ${lay.names.map((h, i) => { const v = rows.map(r => r.cells[i]).filter(c => c !== '' && c !== undefined).slice(0, 2).join(', '), r = same[now[i]] || now[i]; return h || v ? `<label><span><b>${esc(h || `${i + 1}번째 칸`)}</b><br><i>${esc(v.slice(0, 40))}</i></span><select data-col="${i}" data-keep="${esc(`${x.id}|c|${i}`)}">${opts(ROLE_KO, ids.has(r) ? r : '')}</select></label>` : ''; }).join('')}</div>`;
}

// 거래 하나, 고치기 전 → 고친 뒤
const at = (v, m) => `${fmtQty(v.qty, m)} @ ${fmtPx(v.price, m)}`;
function fixText({ was, now, k: { market: m } }) {
  const q = Math.abs(was.qty - now.qty) > QTY_EPS, p = !samePrice(was.price, now.price, m), d = was.day !== now.day ? `${shortDate(was.day)} → ${shortDate(now.day)}, ` : '';
  return d + (q && p ? `${at(was, m)} → ${at(now, m)}` : q ? `${fmtQty(was.qty, m)} → ${at(now, m)}` : `${at(was, m)}${p ? ' → ' + fmtPx(now.price, m) : ''}`);
}
// 수량이 왜 그렇게 되는지: 파일 전 + 매수 − 매도 = 지금
function sumText(k) {
  if (!k || !k.file.length || !k.after) return '';
  const q = kind => cleanQty(total(k.file.filter(x => x.kind === kind), x => x.qty)), n = v => fmtQty(Math.abs(v), k.market), b = q('buy'), s = q('sell'), m = cleanQty(total(k.file.filter(isMove), flowOf)), rest = cleanQty(k.after.qty - k.open.qty - b + s - m), sign = v => v > 0 ? ' + ' : ' − ';
  return `파일 전 ${n(k.open.qty)}${b ? ` + 매수 ${n(b)}` : ''}${s ? ` − 매도 ${n(s)}` : ''}${m ? `${sign(m)}입고·분할 ${n(m)}` : ''}${rest ? `${sign(rest)}그 밖의 기록 ${n(rest)}` : ''} = ${n(k.after.qty)}`;
}
const editor = (k, qty) => `<div class="q-grid" style="margin:8px 0 0"><div><div class="q-cap">실제 수량</div><input class="q-box" type="text" inputmode="decimal" data-comma data-qty data-keep="${esc('q|' + k.key)}" value="${fmtNum(qty)}"></div><div><div class="q-cap">평단 (비워도 됨)</div><input class="q-box" type="text" inputmode="decimal" data-comma data-avg data-keep="${esc('a|' + k.key)}"></div></div><div class="check-btns">${btn('이대로', 'set', k.key, '', true)}${btn('닫기', 'edit', '')}</div>`;
function stockRow(p, asks, told) {
  const m = p.market, mine = told.some(a => a.k.key === p.key), open = F.edit === p.key && !asks.some(a => a.k.key === p.key), avg = p.after.qty > QTY_EPS && (!p.before.qty || Math.abs(p.before.avg / p.after.avg - 1) > AVG_GAP);
  return `<div class="bk-stock"><button ${on('edit', p.key)}><span>${who(p)}${mine ? ' <span class="yr-sub">직접 정함</span>' : ''}</span><span class="bk-num">${qtyMoved(p) ? `${fmtQty(p.before.qty, m)} → <b>${fmtQty(p.after.qty, m)}</b>` : `<b>${fmtQty(p.after.qty, m)}</b> 그대로`}${avg ? `<br><small>평단 ${p.before.qty ? fmtPx(p.before.avg, m) + ' → ' : ''}${fmtPx(p.after.avg, m)}</small>` : ''}${fxMoved(p) ? `<br><small>매입환율 ${fmt(p.before.fx)} → ${fmt(p.after.fx)}</small>` : ''}</span></button>${open ? sub(sumText(F.res.keys.get(p.key))) + editor(p, p.after.qty) + (mine ? `<div class="check-btns">${btn('정한 수량 취소', 'unset', p.key)}</div>` : '') : ''}</div>`;
}

// 파일의 첫 거래보다 먼저 산 주식의 평단을 적는 칸들
const HELD_HELP = '잔고 파일에 산 가격이 적혀 있지 않은 주식입니다. 적어 주시면 그 가격부터 손익을 셉니다. 비워 두면 그날의 시세로 산 것으로 보아 지금까지의 손익은 0원이 됩니다.';
const avgBoxes = (list, soft) => `<div class="check-help">${list.every(a => a.held) ? HELD_HELP : soft ? `시작하기 전에 산 주식이라 파일만으로는 산 가격을 알 수 없습니다. <b>비워 두셔도 ${F.year}년 손익은 맞습니다.</b> 적으시면 판 종목의 실현손익까지 증권사와 같아집니다. 증권사 앱의 평단이나, 다 판 종목은 실현손익 화면의 매입단가를 적으시면 됩니다.` : '파일의 첫 거래보다 먼저 산 주식이라 산 가격을 모릅니다. 증권사 앱의 평단을 적어 주세요. 이미 다 판 종목은 실현손익 화면의 매입단가입니다. 비워 두면 그때 시세로 계산해, 실현손익이 증권사와 다르게 나옵니다.'}</div>` + list.map(a => {
  const mine = F.ans.avg.get(a.k.key);
  return `<div class="bk-avg"><span>${who(a.k)}<br><small>${a.held ? '지금' : soft ? addDay(a.day, -1) === F.res.anew.y0 ? '작년 말' : korDay(addDay(a.day, -1)) : `${shortDate(a.day)} 전부터`} ${fmtQty(a.qty, a.k.market)}</small></span><input class="q-box" type="text" inputmode="decimal" data-comma aria-label="${esc(stockLabel(a.k))} 평단" oninput="broker.act('typing',this)" data-id="${esc(a.k.key)}" value="${mine ? fmtNum(mine.avg) : ''}" placeholder="${!(a.ref || a.value) ? '산 가격' : `${soft && !a.held ? '종가' : '시세'} ${esc(fmtPx(a.ref || a.value, a.k.market))}`}"></div>`;
}).join('') + `<div class="check-btns">${btn('적은 평단으로 다시 계산', 'avg')}</div>`;

function checkView() {
  let html = F.note ? `<div class="notice">${esc(F.note)}</div>` : '';
  for (const b of F.bad) html += card(`<b style="word-break:break-all">${esc(b.file)}</b>${sub(esc(b.why))}`, '', 'bk-warn');
  if (F.err) return html + card(`<b>${esc(F.err)}</b>`, btn('다시 시도', 'retry', '', '', true) + (F.slots ? btn('파일 더하거나 바꾸기', 'slots') : ''), 'bk-warn') + (F.slots ? '' : morePicker('다른 파일 고르기'));
  if (!F.tables.length) return html + picker('다른 파일 고르기', 'q-save');
  const stop = blocks(), used = F.parts.filter(isUsed);
  html += `<div class="bk-mode"><span>${F.anew ? `<b>${F.year}년을 파일로 새로 만들기</b>` : '<b>지금 기록에 더하기</b>'}</span>${btn(F.anew ? '지금 기록에 더하기로 바꾸기' : '새로 만들기로 바꾸기', 'mode')}</div>`;
  if (used.length && !F.shut) html += mixedView();
  html += F.slots ? slotFiles() : F.tables.map(tableCard).join('') + morePicker('+ 파일 더하기');
  if (F.unknown.length) html += head('어느 종목인가요?', '파일에 이름만 적혀 있어 찾지 못한 종목입니다. 종목코드(국내 6자리)나 미국 티커를 적어 주세요. 다음부터는 기억합니다.') + F.unknown.map(u => card(`<b>${esc(u.name)}</b> <span class="yr-sub">거래 ${u.n}건${u.seen[0] ? ` · 단가 ${fmtPx(u.seen[0].price, u.cur === 'USD' ? 'US' : 'KR')}` : ''}</span>`,
    `<input class="bk-in" type="text" data-keep="${esc('n|' + u.id)}" placeholder="${u.cur === 'USD' ? '예: AAPL' : '예: 005930'}" autocapitalize="characters" autocomplete="off" onkeydown="if(event.key==='Enter')this.nextElementSibling.click()">` + btn('이 종목', 'name', u.id, '', true) + btn('넣지 않기', 'skip', u.id))).join('');
  if (used.length) html += F.shut ? shutView() : (F.anew ? anewView() : F.res.groups.length ? resultView() : twinAsks() + awayView()) + divsView() + costsView();
  if (used.length && F.res && F.res.freed) html += `<div class="check-help" style="margin-top:14px">📌 기준점(${esc(shortDate(journalBaseline.date))} 확정)은 해제됩니다. 잠가 둔 기록까지 파일로 다시 계산하고, 파일에 없는 종목은 지금 수량을 그대로 둡니다.</div>`;
  if (stop.length) html += `<div class="check-help" style="margin-top:16px;color:var(--gold)">${stop.map(s => `· ${esc(s)}`).join('<br>')}</div>`;
  if (F.near && F.near === F.note) html += `<div class="notice bk-near" style="margin:16px 0 0">${esc(F.near)}</div>`;
  return html + `<button class="q-save" ${on('put')}${stop.length || !used.length || F.shut || (F.anew && !F.res.anew.groups.length) ? ' disabled' : ''}>${F.anew ? `${F.year}년 새로 만들기` : '앱에 넣기'}</button><div class="check-help" style="text-align:center;margin-top:8px">넣은 뒤에도 바로 되돌릴 수 있습니다</div>`;
}
// 기록과 함께 지워지는 메모
const memoOf = list => { const l = [...new Set(list)].filter(e => F.res.memos.has(e)); return l.length ? sub(`함께 지워지는 메모: ${esc(l.map(e => e.desc).join(' / ').slice(0, 200))}`, 'margin:-2px 0 6px;color:var(--gold)') : ''; };
const warnCard = (title, text, btns) => card(`<b>${title}</b>${sub(text)}`, btns, 'bk-warn');
// 다른 계좌에 똑같이 적힌 거래
function straysView() {
  const { res } = F;
  if (!res.strays.length) return '';
  const rows = res.strays.map(s => `<label class="bk-line"><span><input type="checkbox"${s.on ? ' checked' : ''} onchange="broker.act('move',this)" data-id="${esc(s.id)}"> ${shortDate(s.day)} ${esc(s.c.k.name)} ${side(s.c.side)}<br>'${esc(s.acct || '미지정')}'의 기록</span><span>${at(s.c.now, s.c.k.market)}${s.on ? ' <em>지움</em>' : ''}</span></label>`).join('');
  return card(`<b>다른 계좌에 똑같이 적힌 거래 ${res.strays.length}건</b>${sub(`파일은 ${[...new Set(res.strays.map(s => `'${esc(acctName(s.c.k.acct))}'`))].join(', ')} 계좌입니다. 계좌를 잘못 골라 적은 기록이면 체크해서 지워 주세요. 두 계좌에서 똑같이 산 것이면 그대로 두세요.`)}${rows}`, res.strays.length > 2 ? btn(res.strays.every(s => s.on) ? '모두 체크 풀기' : '모두 체크', 'moves') : '');
}
// 파일에는 적혀 있지 않은 주식 분할·무상증자 (시세 서버가 아는 것)
function splitsView(list) {
  if (!list || !list.length) return '';
  const on = list.filter(s => s.on).length, wait = list.some(s => !s.on && s.soon), part = list.some(s => s.on && s.ratio < 1 && !evenRatio(1 / s.ratio)), day = d => d < openYear() + '' ? longDay(d) : shortDate(d);
  const help = [on && '그날 가지고 계시던 수량에 맞춰 늘렸습니다(병합은 줄였습니다). 증권사 앱의 수량과 다르면 체크를 풀어 주세요.', wait && `${on ? '체크하지 않은 것은 ' : ''}새 주식이 아직 들어오지 않았을 수 있어 넣지 않았습니다. 들어왔으면 체크해 주세요.`, part && '회사가 나뉘면서 받은 새 회사의 주식은 파일에 없으니 <b>지금 잔고</b> 파일도 더해 주세요.'].filter(Boolean).join(' ');
  return card(`<b>${on ? `파일에 없는 주식 분할 ${on}건을 넣었습니다` : `주식 수가 바뀌었을 수 있는 종목 ${list.length}개`}</b>${sub(help)}` + [...list].sort((a, b) => a.at < b.at ? -1 : 1).map(s => `<label class="bk-line"><span><input type="checkbox"${s.on ? ' checked' : ''} onchange="broker.act('split',this)" data-id="${esc(s.id)}"> ${esc(s.k.name || s.k.ticker)}<br>${day(s.at)} ${splitName(s.ratio, s.k.market)} ${ratioText(s.ratio)}</span><span>${fmtQty(s.was, s.k.market)} → ${fmtQty(s.now, s.k.market)}</span></label>`).join(''), '');
}
// 파일과 앱을 맞춰 본 결과
function resultView() {
  const { res } = F, moved = movedNow(), asks = openAsks(), told = res.asks.filter(a => a.answered), byDay = (a, b) => a.day < b.day ? -1 : a.day > b.day ? 1 : 0;
  const n = (...how) => res.changes.filter(c => how.includes(c.how)).length, cut = res.gone.filter(g => !g.keep).length;
  const blind = res.groups.some(g => g.events.length && !g.parts.some(p => p.t.leftOk > 0) && !F.parts.some(p => p.t.type === 'balance' && isUsed(p) && homeOf(p) === g.acct && p.cls === g.cls));   // 거래만 있고 잔고로는 확인하지 못한 계좌
  // 파일이 끝난 뒤에 사고판 것은 앱의 기록을 그대로 쓴다
  const ends = res.groups.filter(g => g.events.length).map(g => { const cal = F.cal[g.cls === 'US' ? 'US' : 'KR'], end = g.parts.map(p => reachOf(p, cal, F.today)).sort().pop(); return tailOf(end, cal, g.cls === 'US', F.today).length ? end : ''; }).filter(Boolean).sort(), tail = ends.length ? `파일에는 ${shortDate(ends[0])} 거래까지 있습니다. 그 뒤에 사고판 것은 앱에 적힌 대로 둡니다.<br>` : '';
  let html = `<div class="yr-sum">${sub('파일과 앱을 맞춰 보니')}<div class="yr-big" style="font-family:var(--sans);font-size:20px">${moved.length ? `${moved.length}종목이 바뀝니다` : blind ? '거래가 모두 맞습니다' : '수량과 평단이 모두 맞습니다'}</div>${sub([res.groups.some(g => g.events.length) && `같은 기록 ${res.same}건`, n('new') && `새로 넣음 ${n('new')}건`, n('date', 'fix') && `고침 ${n('date', 'fix')}건`, cut && `지움 ${cut}건`].filter(Boolean).join(' · '))}${blind && !asks.length ? sub(`${tail}<b>지금 잔고</b> 파일도 더하시면, 이 기간 전부터 틀려 있던 수량까지 찾습니다`, 'margin-top:4px') : ''}</div>`;
  const warn = (...a) => { html += warnCard(...a); };

  html += awayView();
  for (const { g, lost, all } of res.odd) warn(`'${esc(acctName(g.acct))}' 계좌의 파일이 맞나요?`, `이 기간에 앱에 적힌 ${all}건 가운데 ${lost}건이 파일에 없습니다. 다른 계좌의 파일이거나 일부만 조회한 파일이면 위에서 계좌를 바꾸거나 빼 주세요.`);
  for (const [id, list] of groupBy(res.checks.filter(c => c.how === 'balance' && !c.typed && !(c.now.qty > 0)), c => c.k.acct + '|' + c.k.cls)) {
    const all = pf.filter(s => (s.acct || '') + '|' + clsOf(s) === id).length;
    if (list.length > 1 && list.length >= all * 0.4) warn(`잔고 파일에 없는 ${list.length}종목이 0주가 됩니다`, `${esc(list.slice(0, 6).map(c => c.k.name).join(', '))}${list.length > 6 ? ' 등' : ''}. '${esc(acctName(list[0].k.acct))}' 계좌의 전체 잔고가 맞는지 확인해 주세요.`);
  }
  const used = [...new Set(F.parts.filter(isUsed).map(homeOf))].map(a => twinNote(a) + bookNote(a)).join('');
  html += twinAsks() + (used ? card(`<b>함께 넣은 파일</b>${used}`, '') : '');
  const twice = F.parts.filter(p => p.t.type === 'balance' && isUsed(p)).flatMap(p => p.rows.filter(r => r.unsure));
  if (twice.length) warn(`잔고 파일에 두 번 적힌 종목 ${twice.length}개`, `${twice.slice(0, 6).map(r => esc(r.name || r.ticker)).join(', ')}. 어느 줄이 맞는지 알 수 없어 이 종목은 잔고로 맞추지 않았습니다. 수량이 다르면 아래에서 직접 적어 주세요.`);
  for (const h of F.holes.filter(h => !h.soft || (blind && !F.edges.some(e => e.g === h.g && e.cut)))) warn(`'${esc(acctName(h.g.acct))}' ${shortDate(h.from)} ~ ${shortDate(h.to)} ${h.soft ? '거래가 파일에 하나도 없습니다' : '거래는 어느 파일에도 없습니다'}`, `그 기간은 앱에 적힌 기록을 그대로 씁니다. ${h.soft ? `${lackText(h.cut)} 사고판 적이 없으면 그대로 두시면 됩니다.` : '빠진 거래가 있을 수 있으니, 그 기간까지 담아 받은 파일을 더하시면 더 정확합니다.'}`);
  if (F.far.length) warn(`단가가 그날 시세와 크게 다른 거래 ${F.far.length}건`, `${F.far.slice(0, 5).map(({ x, close }) => `${shortDate(x.day)} ${esc(x.name || x.ticker)}(${esc(x.ticker)}) ${fmtPx(x.price, x.market)}, 그날 종가 ${fmtPx(close, x.market)}`).join('<br>')}<br>종목이나 칸을 잘못 읽었을 수 있습니다. 그 뒤에 주식이 분할된 종목이면 괜찮습니다.`);
  for (const w of res.warns) warn(`${esc(w.k.name)}: 판 수량이 ${fmtQty(w.need, w.k.market)} 많습니다`, '가지고 있던 것보다 많이 판 것으로 나옵니다. 빠진 매수가 있는지 확인해 주세요.');

  // 물어볼 것
  const reals = res.real.filter(r => r.typed && (r.to !== r.was || F.ans.real.has(r.id)));
  if (asks.length || reals.length || F.edges.length || res.strays.length) html += head('확인해 주세요', asks.length ? `증권사 앱의 잔고를 보고 맞는 쪽을 눌러 주세요.${blind ? ' <b>지금 잔고</b> 파일을 더하시면 묻지 않고 맞춥니다.' : ''}` : '');
  html += asks.map(a => {
    const m = a.k.market, same = sameQty(a);
    const why = [sumText(a.k), a.must ? '이 기간에 산 기록이 파일에 없어 앱의 기록을 지웁니다. 계좌나 종목을 잘못 적은 것이면 0주입니다' : a.why === 'gone' ? '앱에만 있던 기록을 지웠습니다' : a.why === 'twice' ? '앱의 뒷날짜 기록이 파일의 거래와 같은 것으로 보입니다' : ''].filter(Boolean).join('. ');
    return card(`${who(a.k)} 지금 몇 ${['GOLD', 'SILVER'].includes(m) ? 'g' : '주'}인가요?${sub(why)}${F.edit === a.k.key ? editor(a.k, a.value) : ''}`,
      (same ? '' : btn(`${fmtQty(a.value, m)} (파일로 계산)`, 'qty', a.k.key, a.value, true)) + btn(`${fmtQty(a.now, m)} (지금 앱)`, 'qty', a.k.key, a.now, same) + others(a).map(o => btn(fmtQty(o.qty, m), 'qty', a.k.key, o.qty)).join('') + btn('직접 입력', 'edit', a.k.key));
  }).join('');
  html += reals.map(r => {
    const add = r.was + r.diff, now = r.pick !== 'diff' ? r.pick : add === r.sum ? 'file' : add === r.was ? 'keep' : 'diff', pick = (id, label) => btn(label, 'real', r.id, id, now === id);   // 고르기 전에도 지금 들어갈 값을 표시한다
    return card(`<b>${esc(r.acct || '미지정')} ${yearWord(r)} 실현 수익금</b>${sub(`직접 적어 두신 ${won(r.was)}이 앱 기록의 합계와 다릅니다. 어느 쪽으로 할까요?`)}`,
      pick('file', `파일로 계산한 ${won(r.sum)}${r.whole ? '' : ' (파일에 없는 기간은 앱 기록)'}`) + (add !== r.was && add !== r.sum ? pick('diff', `바뀐 만큼만 더해 ${won(add)}`) : '') + pick('keep', `그대로 ${won(r.was)}`));
  }).join('');
  html += F.edges.map(({ g, start, end, cut, early, late }) => card(`<b>'${esc(acctName(g.acct))}' 앱에만 있는 기록 ${early.length + late.length}건</b>${sub(`${dealNames([...early, ...late])}<br>${cut ? `그 기간의 거래가 파일에 하나도 없어 그대로 둡니다. ${lackText(true)} 다 담긴 파일이면 지워야 맞습니다.` : '파일에 조회기간이 적혀 있지 않아 그대로 둡니다. 그 기간까지 조회한 파일이면 지워야 맞습니다.'}`)}`,
    (early.length ? btn(`${shortDate(start)}부터 조회했음: ${early.length}건 지우기`, 'from', g.id) : '') + (late.length ? btn(`${shortDate(end)}까지 조회했음: ${late.length}건 지우기`, 'to', g.id) : '') + btn('그대로 두기', 'span', g.id))).join('');
  html += splitsView(res.splits) + straysView();

  if (res.noAvg.length) html += fold('avg', `평단을 적어 주세요 ${res.noAvg.length}개`, avgBoxes(res.noAvg), true);

  const vague = vagueAsks().map(a => res.plan.positions.find(p => p.key === a.k.key)).filter(p => p && p.after.qty > QTY_EPS && !moved.includes(p));
  if (vague.length) html += head('한번 봐 주세요', '기록만으로는 수량이 확실하지 않은 종목입니다. 증권사 앱과 다르면 눌러서 고쳐 주세요.') + vague.map(p => stockRow(p, asks, told)).join('');
  // 바뀌는 종목
  if (moved.length) html += fold('moved', `바뀌는 종목 ${moved.length}개`, `<div class="check-help">누르면 계산한 식이 나오고, 실제 수량과 평단을 직접 적을 수도 있습니다.${backsOf(res).length ? ' 잔고에 맞춰 평단을 바로잡는 것은 금년 손익을 바꾸지 않습니다.' : ''}</div>` + moved.map(p => stockRow(p, asks, told)).join(''), moved.length <= 12 || !asks.length);
  html += told.filter(a => !moved.some(p => p.key === a.k.key)).map(a => card(`${who(a.k)} ${fmtQty(a.value, a.k.market)}로 정했습니다`, btn('바꾸기', 'unset', a.k.key))).join('');
  const wons = res.real.filter(r => !r.typed && r.to !== r.was);
  if (wons.length) html += head('실현 수익금') + wons.map(r => `<div class="yr-row"><span>${esc(r.acct || '미지정')} ${yearWord(r)}</span><b style="max-width:70%">${won(r.was)} → ${won(r.to)}</b></div>`).join('');

  // 기록이 어떻게 바뀌는지
  const line = c => `<div class="bk-line"><span>${shortDate(c.day)} ${esc(c.k.name || c.k.ticker)} ${side(c.side)}</span><span>${c.how === 'new' ? at(c.now, c.k.market) : fixText(c)}</span></div>`;
  const by = (how, title, opened) => { const list = res.changes.filter(c => c.how === how).sort(byDay); return list.length ? fold(how, `${title} ${list.length}건`, list.slice(0, 300).map(line).join('') + (list.length > 300 ? sub(`… 나머지 ${list.length - 300}건`) : ''), opened) : ''; };
  html += by('fix', '고치는 거래', true) + by('date', '날짜만 고치는 거래') + by('new', '새로 넣는 거래');
  if (res.gone.length) html += fold('gone', `파일에 없는 앱 기록 ${res.gone.length}건`, '<div class="check-help">파일이 담은 기간인데 파일에는 없는 기록입니다. 체크한 것은 남깁니다.</div>' + [...res.gone].sort(byDay).map(g => `<label class="bk-line"><span><input type="checkbox"${g.keep ? ' checked' : ''} onchange="broker.act('keep',this)" data-id="${esc(JSON.stringify(g.ids))}" data-more="${g.lone || g.manual ? '-' : ''}"> ${shortDate(g.day)} ${esc(g.k.name || g.k.ticker)} ${side(g.side)}</span><span>${at(g.was, g.k.market)}${g.keep ? '' : ' <em>지움</em>'}</span></label>${memoOf(g.keep ? [] : g.list.map(x => x.e))}`).join(''), true);
  const picked = res.hand.filter(h => h.pick).sort(byDay), undone = res.hand.filter(h => h.odd).sort(byDay);
  if (picked.length) html += fold('hand', `직접 고치신 평단·환율 ${picked.length}건`, '<div class="check-help">직접 고쳐 두신 값은 그대로 둡니다. 체크를 풀면 파일로 계산한 값을 씁니다.</div>' + picked.map(h => `<label class="bk-line"><span><input type="checkbox"${h.on ? ' checked' : ''} onchange="broker.act('hand',this)" data-id="${esc(h.id)}"> ${shortDate(h.day)} ${esc(h.k.name || h.k.ticker)}</span><span>${[h.px && `평단 ${fmtPx(h.now.avg, h.k.market)} (파일로는 ${fmtPx(h.was.avg, h.k.market)})`, h.fx && `환율 ${fmt(h.now.fx)} (파일로는 ${fmt(h.was.fx)})`].filter(Boolean).join('<br>')}</span></label>`).join(''), true);
  if (undone.length) html += fold('undone', `지우는 '수량 맞춤' 기록 ${undone.length}건`, '<div class="check-help">직접 맞춰 두신 수량이지만 그날의 수량이 파일로 계산한 것과 달라, 파일로 다시 계산하고 지웁니다.</div>' + undone.map(h => `<div class="bk-line"><span>${shortDate(h.day)} ${esc(h.k.name || h.k.ticker)}</span><span>${at({ qty: h.now.qty, price: h.now.avg }, h.k.market)}</span></div>${memoOf([h.e])}`).join(''), undone.some(h => res.memos.has(h.e)));
  const WHY = { balance: '거래만으로는 잔고와 달라 잔고에 맞춥니다', hole: '파일에 빠진 거래가 있어 잔고 수량에 맞춥니다', start: '파일의 첫 거래 직전 수량으로 맞춥니다' };
  const fixes = res.checks.filter(c => (WHY[c.how] || c.how === 'move') && !c.typed && Math.abs(c.was.qty - c.now.qty) > QTY_EPS);
  if (fixes.length) html += fold('fixes', `거래가 아닌 수량 맞춤 ${fixes.length}건`, (fixes.some(c => c.how === 'balance') ? `<div class="check-help">거래로는 까닭을 알 수 없어 수량만 잔고에 맞춘 것이 있습니다. ${openYear()}년 1월 1일 잔고와 올해 거래내역이 모두 있으면 '새로 만들기'로 넣으시는 쪽이 손익까지 정확합니다.</div>` : '') + fixes.map(c => `<div class="bk-line"><span>${shortDate(c.day)} ${esc(c.k.name)}<br>${esc(c.how === 'move' ? (c.word || '입고·분할') + (c.guess ? ' (평단은 그때 시세로 어림했습니다)' : '') : WHY[c.how])}</span><span>${fmtQty(c.was.qty, c.k.market)} → ${fmtQty(c.now.qty, c.k.market)}</span></div>`).join(''));
  if (res.idle.length) warn('쓰지 않은 잔고 파일', `${[...new Set(res.idle.map(b => longDay(b.asof)))].join(', ')} 잔고는 그 뒤의 거래내역이 함께 있어야 맞춰 볼 수 있습니다. 그날부터 지금까지의 거래내역을 같이 골라 주세요.`);
  return html;
}

// 배당금: 파일의 입금액으로 어떻게 바뀌는지
function divsView() {
  const v = F.divs, many = new Set(F.parts.filter(isUsed).map(homeOf)).size > 1;
  if (!v.n && !v.gone.length && !v.lost) return v.left ? head('배당금', `파일에 배당금이 적혀 있지 않습니다. 앱에 있는 이 기간의 배당금 ${fmt(v.left)}원${F.anew && divAuto() ? '으로 계산했습니다. 넣은 뒤에 앱이 새 수량으로 다시 세므로 손익이 조금 달라질 수 있습니다.' : '은 그대로 둡니다.'}`) : F.anew && !v.old && divAuto() ? head('배당금', '파일에 배당금이 적혀 있지 않습니다. 넣은 뒤에 앱이 공시된 배당을 새 수량으로 세어 넣으므로 손익이 조금 달라질 수 있습니다.') : '';
  const money = n => fmt(n) + '원', byDay = f => (a, b) => f(a) < f(b) ? -1 : 1, name = d => `${shortDate(d.date)}${d.guess ? '(추정)' : ''} ${esc(d.memo || '배당금')}${d.usd ? ` $${fmtNum(d.usd)}` : ''}${many ? `<br>${esc(d.acct || '미지정')}` : ''}`;
  const now = x => name({ date: x.r.date, memo: (x.d && x.d.memo) || x.r.memo, acct: x.r.acct, usd: x.r.usd ? x.r.net : 0 }), when = x => x.d && x.d.date !== x.r.date ? `<br><small>${shortDate(x.d.date)}${x.d.guess ? '(추정)' : ''} → ${shortDate(x.r.date)}</small>` : '';
  const row = (left, right) => `<div class="bk-line"><span>${left}</span><span>${right}</span></div>`, tick = (x, on, left, right) => `<label class="bk-line"><span><input type="checkbox"${on ? ' checked' : ''} onchange="broker.act('div',this)" data-id="${esc(x.d.id)}"> ${left}</span><span>${right}</span></label>`;
  const part = (id, title, list, help, line, opened) => list.length ? fold(id, `${title} ${list.length}건`, (help ? `<div class="check-help">${help}</div>` : '') + [...list].sort(byDay(x => x.r ? x.r.date : x.d.date)).map(line).join(''), opened) : '';
  return head('배당금', [v.n && `파일에 적힌 입금액(세금을 뺀 금액)으로 맞춥니다. 배당 ${v.n}건${v.same ? ` 가운데 ${v.same}건은 앱과 같습니다` : ''}.`, v.bare && `${v.bare === v.n ? '이 파일에는' : `${v.bare}건에는`} 세금이 적혀 있지 않아, 적힌 금액을 입금액으로 봅니다.`, v.old && `이번 손익이 시작되기 전에 받은 ${v.old}건은 넣지 않습니다.`, v.lost && `금액이나 환율을 알 수 없는 ${v.lost}건은 넣지 않습니다.`, v.none && `받았는지 확인을 기다리던 배당 ${v.none}건은 파일에 없어 받지 않은 것으로 합니다.`].filter(Boolean).join(' '))
    + v.sums.map(s => `<div class="yr-row"><span>${s.year}년 배당금</span><b style="max-width:70%">${s.was === s.now ? `${money(s.now)} 그대로` : `${money(s.was)} → ${money(s.now)}`}</b></div>`).join('')
    + part('dfix', '금액을 고치는 배당', v.fix, '앱이 공시로 계산해 둔 금액을 실제 입금액으로 바꿉니다.', x => row(now(x), `${money(x.d.amount)} → ${money(x.amount)}${when(x)}`), v.fix.length <= 12)
    + part('dday', '날짜만 고치는 배당', v.days, '', x => row(now(x), money(x.amount) + when(x)))
    + part('dadd', '새로 넣는 배당', v.add, '', x => row(now(x), money(x.amount)))
    + part('dask', '직접 고치거나 빼 두신 배당', v.ask, F.anew ? '파일에 적힌 금액으로 바꿉니다. 체크를 풀면 적어 두신 대로 둡니다.' : "그대로 둡니다. 체크하면 파일에 적힌 금액으로 넣습니다. ('금년 실현 수익금'에 이미 더해 두신 배당이면 그대로 두세요)", x => tick(x, x.on, now(x), `${x.d.off ? '뺀 배당' : money(x.d.amount)}${x.on ? ' → ' : ' · 파일 '}${money(x.amount)}`), true)
    + part('dgone', '파일에 없는 배당', v.gone, '파일이 담은 기간인데 파일에는 없는 배당입니다. 체크한 것은 남깁니다.' + (v.gone.some(g => !g.d.auto) ? ' 여러 배당을 한 번에 합쳐 적어 두신 것이면 두 번 세지 않도록 체크를 풀어 주세요.' : ''), x => tick(x, x.keep, name(x.d), `${money(x.d.amount)}${x.keep ? '' : ' <em>뺌</em>'}`), true);
}
// 수수료·세금: 첫 화면의 '세후 실제 손익'에서 뺄 실제 금액
const costsView = () => !F.costs.length ? '' : head('수수료·세금', "파일에 적힌 실제 금액입니다. 첫 화면의 '세후 실제 손익'에서 뺍니다. 파일에 없는 거래는 같은 비율로 어림합니다.") + F.costs.map(c => `<div class="yr-row"><span>${c.year}년</span><b style="max-width:75%">수수료 ${fmt(c.fee)}원 · 거래세 ${fmt(c.tax)}원</b></div>`).join('');

// ⑤ 누른 것
async function act(name, el) {
  if (!F || (savingEntry && name !== 'fold')) return;   // 넣거나 되돌리는 중에 누른 것은 받지 않는다 (끝나면 다시 그린다)
  const { id = '', more = '' } = el.dataset, part = () => F.parts.find(p => p.id === id), table = () => F.tables.find(x => x.id === id), group = () => F.edges.find(x => x.g.id === id), again = () => { F.note = ''; plan(); draw(); };
  if (name === 'fold') { F.more[el.open ? 'add' : 'delete'](id); F.more[el.open ? 'delete' : 'add']('-' + id); return; }
  if (name === 'back' && F.slots && ['busy', 'lock', 'check'].includes(F.step)) { turn++; for (const id of [...F.box.keys()]) if (!F.tables.some(x => x.from === id) && !F.bad.some(b => b.id === id)) dropFile(id); F.locked = []; toSlots(); return; }   // 다 읽은 파일은 칸에 그대로 두고 돌아간다
  if (name === 'back' && F.step === 'slots') { if (leave()) { turn++; F = fresh(); draw(); } return; }
  if (name === 'back') { if (leave()) { turn++; F = null; openJournalModal(); } return; }
  if (name === 'again') { F = fresh(); draw(); return; }
  if (name === 'undo') {
    // 되돌린 뒤에는 넣기 전 화면으로 돌아가, 답을 고쳐 다시 넣을 수 있게 한다
    const { prev } = F;
    savingEntry = true;
    el.disabled = true;
    try { await undoLast(); } finally { savingEntry = false; }
    const u = undoInfo();
    if (u && u.redo && prev) { F = { ...prev, step: 'check' }; plan(); F.note = '넣기 전으로 되돌렸습니다. 답을 고쳐 다시 넣을 수 있습니다'; }
    draw();
    return;
  }
  if (name === 'unmix') { savingEntry = true; el.disabled = true; try { await undoLast(); } finally { savingEntry = false; } F.note = ''; return match(++turn); }
  if (name === 'file' && id === 'slot') {
    const files = [...el.files], [acct, kind] = JSON.parse(more);
    for (const f of files) { const key = fileId(f), was = F.box.get(key); forgetFile(key); F.box.delete(key); F.box.set(key, { acct, kind, name: f.name, sure: new Set(), want: '', was: was && (was.acct !== acct || was.kind !== kind) ? `'${acctName(was.acct)}' ${slotName(was.kind)}` : '' }); }
    F.top = document.querySelector('#journal-modal .modal').scrollTop;
    if (files.length) await take(files);
    return;
  }
  if (name === 'file') { const files = [...el.files]; if (id) F.anew = id === 'anew'; if (files.length) await take(files); return; }
  if (name === 'slots') { if (more) F.anew = more === 'anew'; turn++; toSlots(); return; }
  if (name === 'count') return match(++turn);
  if (name === 'newslot') { const to = (prompt('계좌 이름을 적어 주세요 (예: 키움 해외)') || '').trim(); if (to && to !== LEFT_OUT && to !== BARE && !F.extra.includes(to)) F.extra.push(to); draw(); return; }
  if (name === 'unslot' || name === 'toslot' || name === 'sure') {
    const b = F.box.get(id), m = document.querySelector('#journal-modal .modal');
    F.top = m.scrollTop;
    if (name === 'unslot') dropFile(id);
    else if (name === 'sure') { b.sure.add(more); if (more === 'type') { b.want = b.kind === 'deals' ? 'trades' : 'balance'; rereadBox(id); } }
    else { const [acct, kind] = JSON.parse(more), want = b.want; forgetFile(id); Object.assign(b, { acct, kind, sure: new Set(), want: '', was: '' }); if (want) rereadBox(id); }
    toSlots();
    return;
  }
  if (name === 'mode') { F.anew = !F.anew; F.shut = ''; F.edit = ''; F.note = ''; return match(++turn); }
  if (name === 'pick') { F.pick = +more; F.note = ''; return match(++turn); }
  if (name === 'when') { setOf(part()).asof = more; return again(); }
  if (name === 'quiet') { F.ans.quiet.add(id); return again(); }
  if (name === 'blank') { for (const i of id.split('\n')) F.ans.blank.add(i); return again(); }
  if (name === 'edge') {
    const was = F.ans.edge.get(id) || {}, g = F.res.anew.groups.find(g => g.edge && g.edge.id === id);
    F.ans.edge.set(id, more === 'x' ? {} : more === '-' ? { ...was, not: [...(was.not || []), g.edge.k.key] } : { ...was, ns: JSON.parse(more) });
    return again();
  }
  if (name === 'tail') { F.ans.tail.set(id, more); return again(); }
  if (name === 'own') { F.ans.own[more === '+' ? 'add' : 'delete'](id); return again(); }
  if (name === 'twin') { if (more) F.ans.twin.set(id, more); else F.ans.twin.delete(id); return again(); }
  if (name === 'split') { F.ans.split.set(id, el.checked); return again(); }
  if (name === 'held') { F.ans.held.set(id, el.checked); return again(); }
  if (name === 'zero') { for (const i of id.split('\n')) F.ans.zero.set(i, more === '+'); return again(); }
  if (name === 'since' || name === 'sinceDay') {
    const day = name === 'since' ? more : el.value, { min, max } = F.res.anew;
    if (name === 'sinceDay' && !(day >= min && day <= max)) { alert(`${longDay(min)}부터 ${longDay(max)} 사이의 날을 골라 주세요.`); draw(); return; }
    F.ans.from.set(id, day === `${F.year}-01-01` ? '' : day);
    if (!day || addDay(day, -1) >= F.reach) return again();
    F.top = document.querySelector('#journal-modal .modal').scrollTop;   // 더 앞날의 종가를 받아야 한다
    F.note = '';
    return match(++turn);
  }
  if (name === 'reopen') { savingEntry = true; try { await undoYear(true); } finally { savingEntry = false; } F.note = ''; return match(++turn); }
  if (name === 'unlock') { const key = el.closest('.check-item').querySelector('.bk-key').value; if (key.trim()) await take(F.locked.map(x => x.f), key); return; }
  if (name === 'unlocked' && F.slots) { for (const x of F.locked) dropFile(x.id); toSlots(); return; }
  if (name === 'unlocked') { F.locked = []; if (F.tables.length || F.bad.length) return match(++turn); F = { ...fresh(), forms: F.forms, tried: F.tried }; draw(); return; }
  if (name === 'retry') { F.asked.clear(); await match(++turn); return; }
  if (name === 'put') { if (savingEntry) return; savingEntry = true; el.disabled = true; try { await put(); } finally { savingEntry = false; if (F && F.step === 'check') draw(); } return; }
  if (name === 'acct') {
    let to = el.value;
    if (to === '+') { to = (prompt('새 계좌 이름을 적어 주세요 (예: 키움 금현물)') || '').trim(); if (!to || to === LEFT_OUT || to === BARE) { draw(); return; } }
    Object.assign(setOf(part()), { acct: to, hand: true });
    return again();
  }
  if (name === 'lag') { setOf(part()).lag = el.value === 'k' ? 'k' : +el.value; return again(); }
  if (name === 'asof') { if (el.value) setOf(part()).asof = el.value; return again(); }
  if (name === 'from') { const { parts, start } = group(); setOf(parts[0]).from = start; return again(); }
  if (name === 'to') { const { parts, end } = group(); parts.forEach((p, i) => { setOf(p).to = parts[i + 1] ? parts[i + 1].range[0] : addDay(end, 1); setOf(p).from = setOf(p).from || p.range[0]; }); return again(); }
  if (name === 'span') { for (const p of group().parts) setOf(p).span = true; return again(); }
  if (name === 'out' && F.slots) { const { from } = table(); F.tables = F.tables.filter(x => x.id !== id); if (!F.tables.some(x => x.from === from)) dropFile(from); if (F.tables.length) again(); else toSlots(); return; }
  if (name === 'out') { F.tables = F.tables.filter(x => x.id !== id); if (F.tables.length) plan(); else F = { ...fresh(), forms: F.forms, tried: F.tried }; draw(); return; }
  if (name === 'fine') { table().fine = true; return match(++turn); }
  if (name === 'gold') { const x = table(); x.table.gold = true; Object.assign(x, { t: understand(x.table, F.forms, x.want), fine: false, aiErr: '' }); return match(++turn); }
  if (name === 'reread') {
    const x = table(), sig = signature(x.t.lay.names), box = el.closest('.check-item').querySelector('.bk-cols'), cols = {}, words = { ...(F.forms[sig] || {}).words }, keep = { date: ['tday', 'oday'] };
    for (const s of box.querySelectorAll('[data-col]')) { const i = +s.dataset.col, had = (x.t.roles || [])[i] || roleOf(x.t.lay.names[i]); cols[i] = s.value === '' ? 'x' : (keep[s.value] || []).includes(had) ? had : s.value; }
    for (const s of box.querySelectorAll('[data-word]')) if (s.value) words[flat(s.dataset.word)] = s.value;
    F.forms[sig] = { cols, words, hand: true, type: box.querySelector('[data-type]').value };
    for (const y of F.tables) if (y.t.lay && signature(y.t.lay.names) === sig) Object.assign(y, { t: understand(y.table, F.forms, F.forms[sig].type === y.want ? y.want : ''), fine: false, aiErr: '' });   // 같은 양식의 다른 파일도 함께
    return match(++turn);
  }
  if (name === 'name') return pickName(el, id);
  if (name === 'skip') { F.skip.add(id); return again(); }
  if (name === 'qty') { F.ans.now.set(id, { qty: Math.max(0, +more), avg: 0 }); F.edit = ''; return again(); }
  if (name === 'edit') { if (id && id !== F.edit && !takeEdit()) return; F.edit = F.edit === id ? '' : id; if (F.due) plan(); draw(); const q = F.edit && document.querySelector('#journal-content [data-qty]'); if (q) { q.focus(); q.select(); } return; }
  if (name === 'set') return takeEdit(true) && again();
  if (name === 'unset') { F.ans.now.delete(id); F.edit = ''; return again(); }
  if (name === 'typing') { const v = commaVal(el); if (v > 0) F.ans.avg.set(id, { avg: v }); else F.ans.avg.delete(id); F.due = true; return; }   // 평단은 적는 즉시 기억하고, 계산은 단추나 '앱에 넣기'를 누를 때 한다
  if (name === 'closing') { const v = commaVal(el); if (v > 0) F.ans.close.set(id, v); else F.ans.close.delete(id); F.due = true; return; }
  if (name === 'avg') return again();
  if (name === 'keep') { for (const i of JSON.parse(id)) F.ans.keep[(more === '-') === el.checked ? 'delete' : 'add'](more + i); return again(); }
  if (name === 'hand') { F.ans.hand[el.checked ? 'delete' : 'add'](id); return again(); }
  if (name === 'move') { F.ans.move[el.checked ? 'add' : 'delete'](id); return again(); }
  if (name === 'moves') { const all = F.res.strays.every(s => s.on); for (const s of F.res.strays) F.ans.move[all ? 'delete' : 'add'](s.id); return again(); }
  if (name === 'real') { F.ans.real.set(id, more); return again(); }
  if (name === 'div') { F.ans.div.set(id, el.checked); return again(); }
}
// 열려 있는 수량·평단 칸에 적은 것을 받는다. 고친 것이 없으면 그냥 지나가고(sure = 그대로여도 이 수량이 맞다고 누른 것), 숫자가 아니면 false
function takeEdit(sure) {
  const q = F.edit && document.querySelector('#journal-content [data-qty]'), box = q && q.closest('.q-grid');
  if (!box || !(sure || pending(box).length)) return true;
  const avg = commaVal(box.querySelector('[data-avg]'));
  if (!q.value.trim() || !(commaVal(q) >= 0)) { alert('수량을 숫자로 적어 주세요.'); return false; }
  if (avg < 0) { alert('평단을 0보다 큰 숫자로 적어 주세요. 모르면 비워 두어도 됩니다.'); return false; }
  F.ans.now.set(F.edit, { qty: cleanQty(commaVal(q)), avg });
  F.edit = '';
  F.due = true;
  return true;
}
// 이름만 적힌 종목이 어느 종목인지 직접 적은 것. 그때의 시세와 단가가 맞는지 본다
async function pickName(el, id) {
  const me = turn, u = F.unknown.find(u => u.id === id), q = el.parentElement.querySelector('input').value.trim(), usd = u.cur === 'USD';
  let hit = null;
  if (!q) return;
  el.disabled = true;
  if (/^\d[0-9A-Za-z]{5}$/.test(q)) hit = { ticker: q.toUpperCase(), market: 'KR', name: u.name };
  else if (/^[A-Za-z]{1,5}([./-][A-Za-z]{1,2})?$/.test(q)) hit = { ticker: q.toUpperCase().replace(/[/-]/, '.'), market: 'US', name: u.name };
  else { const k = await resolveKrCode(q); if (k && k.exact) hit = { ticker: k.code, market: 'KR', name: k.name }; }
  if (me !== turn) return;
  if (!hit || (!u.free && (hit.market === 'US') !== usd)) { el.disabled = false; alert(usd ? '미국 주식의 티커를 적어 주세요 (예: AAPL)' : u.free ? '6자리 종목코드(예: 005930)나 미국 티커(예: AAPL)를 적어 주세요' : '6자리 종목코드나 정확한 종목명을 적어 주세요 (예: 005930)'); return; }
  const h = (await histOf([hit], u.seen.map(s => s.day).filter(Boolean).sort()[0]))[hit.ticker + ':' + hit.market];
  if (me !== turn) return;
  if (!fitsPrice(u.seen, h) && !confirm(h && h.closes ? `${hit.ticker}의 그때 시세와 파일의 단가가 많이 다릅니다.\n그래도 '${u.name}'의 종목이 ${hit.ticker}인가요?` : `${hit.ticker}의 시세를 찾지 못했습니다. 코드가 맞나요?`)) { el.disabled = false; return; }
  F.names.set(id, hit);
  return match(++turn);
}
const leave = () => !F || !(F.step === 'check' ? F.parts : F.step === 'lock' || F.step === 'slots' ? F.tables : []).length || confirm('파일을 앱에 넣지 않고 닫을까요?');
const CSS = `.bk-warn { border-color: var(--gold); }
.check-btns .bk-in { flex: 1 1 110px; min-width: 0; font: 600 14px var(--sans); padding: 7px 10px; border-radius: 8px; border: 1px solid var(--border2); background: var(--bg2); color: var(--text); }
.check-btns .bk-in::placeholder { font-weight: 400; color: var(--text3); }
.check-btns select { max-width: 100%; }
.check-btns .bk-key { flex-basis: 100%; font-size: 16px; padding: 10px 12px; -webkit-text-security: disc; }
.check-btns .bk-key.bk-shown, .check-btns .bk-key::placeholder { -webkit-text-security: none; }
.bk-peek { display: flex; align-items: center; gap: 5px; margin-left: auto; font-size: 12px; color: var(--text2); cursor: pointer; }
.bk-avg { display: grid; grid-template-columns: minmax(0, 1fr) 136px; align-items: center; gap: 10px; padding: 7px 0; border-top: 1px solid var(--border); font-size: 13px; line-height: 1.5; color: var(--text); }
.bk-avg small { font-size: 11px; color: var(--text3); }
.bk-avg .q-box { font-size: 14px; padding: 8px 10px; text-align: right; }
.bk-date { font: 400 12px var(--sans); padding: 3px 6px; border-radius: 6px; border: 1px solid var(--border2); background: var(--bg2); color: var(--text); }
.bk-way { padding: 14px; }
.bk-way > b { font-size: 15px; }
.bk-way ol { margin: 8px 0; padding-left: 20px; font-size: 13px; line-height: 1.7; color: var(--text2); }
.bk-way .q-save { margin-top: 10px; padding: 12px; }
.bk-acct { padding: 12px 14px; }
.bk-acct > b { display: block; font-size: 15px; margin-bottom: 8px; }
.bk-tip { display: flex; gap: 8px; margin: 0 0 6px; font-size: 12px; line-height: 1.6; color: var(--text2); }
.bk-tip > b { flex: none; width: 74px; color: var(--text); }
.bk-tip:last-of-type { margin-bottom: 12px; }
.bk-slot { display: flex; justify-content: space-between; align-items: center; gap: 10px; padding: 8px 0; border-top: 1px solid var(--border); font-size: 13px; }
.bk-slot > b { font-weight: 500; }
.bk-slot label { position: relative; flex: none; padding: 7px 12px; border-radius: 8px; border: 1px solid var(--border2); background: var(--bg2); color: var(--text); font-size: 12px; cursor: pointer; }
.bk-slot label:focus-within { outline: 2px solid var(--accent); outline-offset: 1px; }
.bk-slot input { position: absolute; width: 1px; height: 1px; opacity: 0; }
.bk-got { display: flex; justify-content: space-between; align-items: flex-start; gap: 8px; padding: 0 0 8px; font-size: 12px; line-height: 1.6; color: var(--text2); }
.bk-got > span { min-width: 0; word-break: break-all; }
.bk-got button { flex: none; border: none; background: none; color: var(--text3); font-size: 14px; line-height: 1; padding: 6px 8px; cursor: pointer; }
.bk-odd { margin: 0 0 10px; padding: 9px 11px; border: 1px solid var(--gold); border-radius: 8px; background: var(--bg2); font-size: 12px; line-height: 1.6; color: var(--text); }
.bk-mode { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 4px 10px; margin: 0 0 8px; font-size: 13px; color: var(--text); }
.bk-mode button { border: none; background: none; padding: 4px 0; font: 400 12px var(--sans); color: var(--text3); text-decoration: underline; cursor: pointer; }
.bk-line { display: flex; justify-content: space-between; gap: 10px; padding: 6px 0; border-top: 1px solid var(--border); font-size: 12px; line-height: 1.5; color: var(--text2); }
.bk-line > span:first-child { min-width: 0; }
.bk-line > span:last-child { flex: none; max-width: 62%; text-align: right; font-variant-numeric: tabular-nums; }
.bk-line em { color: var(--down); font-style: normal; font-weight: 600; }
.bk-stock { border-top: 1px solid var(--border); padding: 4px 0; }
.bk-stock > button { display: flex; justify-content: space-between; align-items: center; gap: 10px; width: 100%; padding: 7px 0; border: none; background: none; color: var(--text); font: 400 13px/1.5 var(--sans); text-align: left; cursor: pointer; }
.bk-num { flex: none; max-width: 62%; text-align: right; font-size: 13px; color: var(--text2); font-variant-numeric: tabular-nums; }
.bk-num b { color: var(--text); }
.bk-num small { font-size: 11px; color: var(--text3); }
.bk-file > summary { display: flex; justify-content: space-between; align-items: center; gap: 10px; cursor: pointer; list-style: none; font-size: 13px; line-height: 1.6; }
.bk-file > summary::-webkit-details-marker { display: none; }
.bk-file > summary::after { content: '▾'; color: var(--text3); }
.bk-file[open] > summary::after { content: '▴'; }
.bk-cols { margin: 10px 0; }
.bk-cols label { display: grid; grid-template-columns: minmax(0, 1fr) 124px; align-items: center; gap: 8px; padding: 6px 0; border-top: 1px solid var(--border); font-size: 12px; line-height: 1.4; }
.bk-cols i { font-style: normal; font-size: 11px; color: var(--text3); word-break: break-all; }
.bk-cols select { width: 100%; font: 400 12px var(--sans); padding: 7px 6px; border-radius: 8px; border: 1px solid var(--border2); background: var(--bg2); color: var(--text); }`;
const VIEW = {
  act, view, leave,
  open() {
    if (!document.getElementById('bk-css')) { const s = document.createElement('style'); s.id = 'bk-css'; s.textContent = CSS; document.head.appendChild(s); }
    turn++; F = fresh(); journalView = 'files'; journalNotice = null; renderJournalContent();
  },
  closed() { turn++; F = null; },
  day,
  state: () => F,
};
return { readBook, understand, doubts, captionOf, signature, calendar, pickLag, pickLags, lagKey, dateEvents, planFiles, planAnew, redraw, partsOf, groupBy, clsOf, LAG_NAME, appNames, stockFor, question, learn, veil, askTable, findStocks, planDivs, ...VIEW };
})();
