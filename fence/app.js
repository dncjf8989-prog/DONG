/* 숫자울타리(슬리더링크) — 퍼즐 생성/풀이 로직 + 몰컴용 UI */

// ---------- 격자 구조 ----------
function makeGrid(R, C) {
  const nH = (R + 1) * C, nV = R * (C + 1);
  const h = (r, c) => r * C + c;
  const v = (r, c) => nH + r * (C + 1) + c;
  const cellEdges = [], vertEdges = [];
  for (let r = 0; r < R; r++) for (let c = 0; c < C; c++)
    cellEdges.push([h(r, c), h(r + 1, c), v(r, c), v(r, c + 1)]);
  for (let r = 0; r <= R; r++) for (let c = 0; c <= C; c++) {
    const e = [];
    if (c > 0) e.push(h(r, c - 1));
    if (c < C) e.push(h(r, c));
    if (r > 0) e.push(v(r - 1, c));
    if (r < R) e.push(v(r, c));
    vertEdges.push(e);
  }
  return { R, C, nH, nE: nH + nV, h, v, cellEdges, vertEdges };
}

// 선들이 정확히 하나의 닫힌 고리인가 (모든 꼭짓점 차수 0 또는 2)
function isSingleLoop(g, st) {
  let total = 0, start = -1;
  for (let i = 0; i < g.vertEdges.length; i++) {
    let d = 0;
    for (const e of g.vertEdges[i]) if (st[e] === 1) d++;
    if (d !== 0 && d !== 2) return false;
    if (d === 2 && start < 0) start = i;
  }
  for (let e = 0; e < g.nE; e++) if (st[e] === 1) total++;
  if (start < 0) return false;
  const edgeVerts = g.edgeVerts || (g.edgeVerts = buildEdgeVerts(g));
  let cur = start, prev = -1, count = 0;
  do {
    let next = -1, ne = -1;
    for (const e of g.vertEdges[cur]) {
      if (st[e] !== 1 || e === prev) continue;
      ne = e; next = edgeVerts[e][0] === cur ? edgeVerts[e][1] : edgeVerts[e][0]; break;
    }
    if (ne < 0) return false;
    prev = ne; cur = next; count++;
  } while (cur !== start && count <= total);
  return count === total;
}
function buildEdgeVerts(g) {
  const ev = new Array(g.nE);
  for (let r = 0; r <= g.R; r++) for (let c = 0; c <= g.C; c++) {
    const vi = r * (g.C + 1) + c;
    for (const e of g.vertEdges[vi]) (ev[e] || (ev[e] = [])).push(vi);
  }
  return ev;
}

// ---------- 정답 고리 생성 ----------
function generateLoop(g, rnd) {
  const { R, C } = g;
  const W = C + 2, Hh = R + 2;
  const ins = new Uint8Array(W * Hh);
  const at = (r, c) => (r + 1) * W + (c + 1);
  const ok = () => {
    for (let r = 0; r < Hh - 1; r++) for (let c = 0; c < W - 1; c++) {
      const a = ins[r * W + c], b = ins[r * W + c + 1], d = ins[(r + 1) * W + c], e = ins[(r + 1) * W + c + 1];
      if (a === e && b === d && a !== b) return false;
    }
    const seen = new Uint8Array(W * Hh); const stack = [0]; seen[0] = 1; let n = 1, out = 0;
    for (let i = 0; i < ins.length; i++) if (!ins[i]) out++;
    while (stack.length) {
      const p = stack.pop(), r = (p / W) | 0, c = p % W;
      for (const [dr, dc] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nr = r + dr, nc = c + dc;
        if (nr < 0 || nc < 0 || nr >= Hh || nc >= W) continue;
        const q = nr * W + nc;
        if (!ins[q] && !seen[q]) { seen[q] = 1; n++; stack.push(q); }
      }
    }
    return n === out;
  };
  ins[at((rnd() * R) | 0, (rnd() * C) | 0)] = 1;
  let size = 1; const target = Math.round(R * C * (0.5 + rnd() * 0.1));
  let guard = 0;
  while (size < target && guard++ < 5000) {
    const cand = [];
    for (let r = 0; r < R; r++) for (let c = 0; c < C; c++) {
      if (ins[at(r, c)]) continue;
      if (ins[at(r - 1, c)] || ins[at(r + 1, c)] || ins[at(r, c - 1)] || ins[at(r, c + 1)]) cand.push([r, c]);
    }
    if (!cand.length) break;
    const [r, c] = cand[(rnd() * cand.length) | 0];
    ins[at(r, c)] = 1;
    if (ok()) size++; else ins[at(r, c)] = 0;
  }
  const inside = (r, c) => r >= 0 && c >= 0 && r < R && c < C && ins[at(r, c)] === 1;
  const sol = new Uint8Array(g.nE);
  for (let r = 0; r <= R; r++) for (let c = 0; c < C; c++) if (inside(r - 1, c) !== inside(r, c)) sol[g.h(r, c)] = 1;
  for (let r = 0; r < R; r++) for (let c = 0; c <= C; c++) if (inside(r, c - 1) !== inside(r, c)) sol[g.v(r, c)] = 1;
  return sol;
}

function cluesFromLoop(g, sol) {
  return g.cellEdges.map(es => es.reduce((s, e) => s + sol[e], 0));
}

// ---------- 풀이(해 개수 세기) ----------
// clues: 칸별 숫자 또는 -1. 해의 개수를 limit까지만 센다. 노드 한도 초과 시 null.
function countSolutions(g, clues, limit, maxNodes) {
  let nodes = 0, found = 0, aborted = false;
  const edgeVerts = g.edgeVerts || (g.edgeVerts = buildEdgeVerts(g));
  const nC = g.cellEdges.length, nV = g.vertEdges.length;

  function propagate(st) {
    let changed = true;
    while (changed) {
      changed = false;
      for (let i = 0; i < nC; i++) {
        const k = clues[i]; if (k < 0) continue;
        let l = 0, u = 0; const es = g.cellEdges[i];
        for (const e of es) { if (st[e] === 1) l++; else if (st[e] === 0) u++; }
        if (l > k || l + u < k) return false;
        if (u > 0) {
          if (l === k) { for (const e of es) if (st[e] === 0) st[e] = 2; changed = true; }
          else if (l + u === k) { for (const e of es) if (st[e] === 0) st[e] = 1; changed = true; }
        }
      }
      for (let i = 0; i < nV; i++) {
        let l = 0, u = 0; const es = g.vertEdges[i];
        for (const e of es) { if (st[e] === 1) l++; else if (st[e] === 0) u++; }
        if (l > 2) return false;
        if (l === 1 && u === 0) return false;
        if (u > 0) {
          if (l === 2) { for (const e of es) if (st[e] === 0) st[e] = 2; changed = true; }
          else if (l === 1 && u === 1) { for (const e of es) if (st[e] === 0) st[e] = 1; changed = true; }
          else if (l === 0 && u === 1) { for (const e of es) if (st[e] === 0) st[e] = 2; changed = true; }
        }
      }
    }
    return true;
  }
  function pick(st) {
    let any = -1;
    for (let i = 0; i < nV; i++) {
      let l = 0, firstU = -1;
      for (const e of g.vertEdges[i]) { if (st[e] === 1) l++; else if (st[e] === 0 && firstU < 0) firstU = e; }
      if (l === 1 && firstU >= 0) return firstU;
    }
    for (let e = 0; e < g.nE; e++) if (st[e] === 0) { any = e; break; }
    return any;
  }
  function dfs(st) {
    if (aborted || found >= limit) return;
    if (++nodes > maxNodes) { aborted = true; return; }
    if (!propagate(st)) return;
    const e = pick(st);
    if (e < 0) { if (isSingleLoop(g, st)) found++; return; }
    for (const val of [1, 2]) {
      const s2 = st.slice(); s2[e] = val; dfs(s2);
      if (aborted || found >= limit) return;
    }
  }
  dfs(new Uint8Array(g.nE));
  return aborted ? null : found;
}

function makePuzzle(R, C, rnd) {
  const g = makeGrid(R, C);
  for (let tries = 0; tries < 30; tries++) {
    const sol = generateLoop(g, rnd);
    let lines = 0; for (let e = 0; e < g.nE; e++) lines += sol[e];
    if (lines < R * C * 0.5) continue;
    const full = cluesFromLoop(g, sol);
    if (countSolutions(g, full, 2, 200000) !== 1) continue;
    const clues = full.slice();
    const order = clues.map((_, i) => i);
    for (let i = order.length - 1; i > 0; i--) { const j = (rnd() * (i + 1)) | 0; [order[i], order[j]] = [order[j], order[i]]; }
    for (const i of order) {
      const keep = clues[i]; clues[i] = -1;
      if (countSolutions(g, clues, 2, 8000) !== 1) clues[i] = keep;
    }
    return { g, sol, clues };
  }
  return null;
}

// ---------- UI ----------
if (typeof document !== 'undefined') (function () {
  const $ = id => document.getElementById(id);
  const NS = 'http://www.w3.org/2000/svg';
  const S = 44, M = 24;
  const cfg = Object.assign({ size: 7, spot: true, bright: 55, blurHide: true },
    JSON.parse(localStorage.getItem('fenceCfg') || '{}'));
  const save = () => localStorage.setItem('fenceCfg', JSON.stringify(cfg));

  let P = null, st, hist = [], t0 = 0, solved = false, tid = 0;
  const edgeEls = [], numEls = [];

  function svgEl(tag, attrs, parent) {
    const el = document.createElementNS(NS, tag);
    for (const k in attrs) el.setAttribute(k, attrs[k]);
    if (parent) parent.appendChild(el);
    return el;
  }

  function build() {
    const { g, clues } = P;
    const board = $('board'); board.innerHTML = ''; board.classList.remove('win');
    board.setAttribute('viewBox', `0 0 ${g.C * S + M * 2} ${g.R * S + M * 2}`);
    edgeEls.length = 0; numEls.length = 0;
    const P0 = (r, c) => [M + c * S, M + r * S];
    for (let e = 0; e < g.nE; e++) {
      let x1, y1, x2, y2;
      if (e < g.nH) { const r = (e / g.C) | 0, c = e % g.C; [x1, y1] = P0(r, c); [x2, y2] = P0(r, c + 1); }
      else { const k = e - g.nH, r = (k / (g.C + 1)) | 0, c = k % (g.C + 1); [x1, y1] = P0(r, c); [x2, y2] = P0(r + 1, c); }
      const grp = svgEl('g', { class: 'edge' }, board);
      svgEl('line', { class: 'vis', x1, y1, x2, y2 }, grp);
      const mx = (x1 + x2) / 2, my = (y1 + y2) / 2;
      svgEl('path', { class: 'x', d: `M${mx - 4} ${my - 4}L${mx + 4} ${my + 4}M${mx + 4} ${my - 4}L${mx - 4} ${my + 4}` }, grp);
      const hit = svgEl('line', { class: 'hit', x1, y1, x2, y2 }, grp);
      hit.addEventListener('mousedown', ev => {
        ev.preventDefault();
        const val = ev.button === 2 || ev.shiftKey ? 2 : 1;
        stroke = { val, target: st[e] === val ? 0 : val, pushed: false };
        paint(e);
      });
      hit.addEventListener('mouseenter', () => { if (stroke) paint(e); });
      edgeEls.push(grp);
    }
    for (let r = 0; r <= g.R; r++) for (let c = 0; c <= g.C; c++) {
      const [x, y] = P0(r, c); svgEl('circle', { class: 'dot', cx: x, cy: y, r: 2.6 }, board);
    }
    clues.forEach((k, i) => {
      if (k < 0) { numEls.push(null); return; }
      const r = (i / g.C) | 0, c = i % g.C;
      const t = svgEl('text', { class: 'num', x: M + c * S + S / 2, y: M + r * S + S / 2 + 1 }, board);
      t.textContent = k; numEls.push(t);
    });
    board.oncontextmenu = e => e.preventDefault();
  }

  function refresh() {
    const { g, clues } = P;
    edgeEls.forEach((el, e) => { el.setAttribute('class', 'edge' + (st[e] ? ' l' + st[e] : '')); });
    clues.forEach((k, i) => {
      if (k < 0) return;
      let l = 0, u = 0; for (const e of g.cellEdges[i]) { if (st[e] === 1) l++; else if (st[e] === 0) u++; }
      numEls[i].setAttribute('class', 'num' + (l === k && true ? ' ok' : (l > k || l + u < k) ? ' bad' : ''));
    });
  }

  function checkWin() {
    const { g, clues } = P;
    for (let i = 0; i < clues.length; i++) {
      if (clues[i] < 0) continue;
      let l = 0; for (const e of g.cellEdges[i]) if (st[e] === 1) l++;
      if (l !== clues[i]) return false;
    }
    return isSingleLoop(g, st);
  }

  let stroke = null;
  // 꾹 누르고 지나가는 칸마다 같은 동작(긋기/지우기)을 이어서 적용
  function paint(e) {
    const { val, target } = stroke;
    if (st[e] === target) return;
    if (target === 0 && st[e] !== val) return; // 지우기는 같은 종류만
    if (!stroke.pushed) { hist.push(st.slice()); stroke.pushed = true; }
    st[e] = target;
    refresh();
    if (!solved && checkWin()) {
      solved = true; clearInterval(tid);
      $('board').classList.add('win');
      $('msg').textContent = '완성 ✓  ' + $('timer').textContent;
    }
  }
  window.addEventListener('mouseup', () => { stroke = null; });
  window.addEventListener('blur', () => { stroke = null; });

  function tick() {
    const s = ((Date.now() - t0) / 1000) | 0;
    $('timer').textContent = String((s / 60) | 0).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0');
  }

  function newGame() {
    $('msg').textContent = '만드는 중…';
    setTimeout(() => {
      P = makePuzzle(cfg.size, cfg.size, Math.random);
      if (!P) { $('msg').textContent = '실패, 다시 눌러줘'; return; }
      st = new Uint8Array(P.g.nE); hist = []; solved = false;
      build(); refresh(); $('msg').textContent = '';
      t0 = Date.now(); clearInterval(tid); tid = setInterval(tick, 1000); tick();
    }, 20);
  }

  // 설정 UI
  const sizesEl = $('sizes');
  [[5, '5×5'], [7, '7×7'], [10, '10×10']].forEach(([n, label]) => {
    const b = document.createElement('button'); b.textContent = label; b.dataset.n = n;
    b.onclick = () => { cfg.size = n; save(); syncUI(); newGame(); };
    sizesEl.appendChild(b);
  });
  function syncUI() {
    [...sizesEl.children].forEach(b => b.classList.toggle('on', +b.dataset.n === cfg.size));
    $('stage').classList.toggle('spot', cfg.spot);
    $('spotBtn').classList.toggle('on', cfg.spot);
    document.documentElement.style.setProperty('--b', cfg.bright / 100);
    $('bright').value = cfg.bright; $('blurHide').checked = cfg.blurHide;
  }
  $('newBtn').onclick = newGame;
  $('undoBtn').onclick = undo;
  $('clearBtn').onclick = () => { if (!P) return; hist.push(st.slice()); st.fill(0); solved = false; $('board').classList.remove('win'); $('msg').textContent = ''; refresh(); };
  $('spotBtn').onclick = toggleSpot;
  $('bright').oninput = e => { cfg.bright = +e.target.value; save(); syncUI(); };
  $('blurHide').onchange = e => { cfg.blurHide = e.target.checked; save(); };
  function undo() { if (!hist.length) return; st = hist.pop(); solved = false; $('board').classList.remove('win'); $('msg').textContent = ''; refresh(); }
  function toggleSpot() { cfg.spot = !cfg.spot; save(); syncUI(); }
  $('stage').addEventListener('mousemove', e => {
    const b = $('board').getBoundingClientRect();
    $('stage').style.setProperty('--mx', (e.clientX - b.left) + 'px');
    $('stage').style.setProperty('--my', (e.clientY - b.top) + 'px');
  });

  // 가짜 엑셀 화면 (보스 키)
  function buildFake() {
    const f = $('fake');
    const cols = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('');
    let html = '<div class="title">통계_4분기.xlsx - Excel</div><div class="ribbon"><span>파일</span><span>홈</span><span>삽입</span><span>페이지 레이아웃</span><span>수식</span><span>데이터</span><span>검토</span><span>보기</span></div>' +
      '<div class="fx"><b>C7</b><i>fx</i><i>=SUM(C2:C6)</i></div><table><tr><th class="rn"></th>' +
      cols.slice(0, 14).map(c => `<th>${c}</th>`).join('') + '</tr>';
    const heads = ['지점', '구분', '1월', '2월', '3월', '합계', '전월비', '비고'];
    for (let r = 1; r <= 45; r++) {
      html += `<tr><th class="rn">${r}</th>`;
      for (let c = 0; c < 14; c++) {
        if (r === 1) html += `<td><b>${c < heads.length ? heads[c] : ''}</b></td>`;
        else if (c === 0) html += `<td>${['서울', '부산', '대구', '인천', '광주'][r % 5]}</td>`;
        else if (c === 1) html += `<td>${['매출', '비용', '이익'][r % 3]}</td>`;
        else if (c < 7) html += `<td class="n">${((r * 7919 + c * 104729) % 90000 + 1000).toLocaleString()}</td>`;
        else html += '<td></td>';
      }
      html += '</tr>';
    }
    f.innerHTML = html + '</table><div class="tabs"><span class="act">Sheet1</span><span>Sheet2</span><span>Sheet3</span></div>';
  }
  buildFake();
  let fakeOn = false;
  function setFake(on) {
    fakeOn = on; $('fake').hidden = !on;
    document.title = on ? '통계_4분기.xlsx - Excel' : '통계_4분기.xlsx - Excel';
  }
  window.addEventListener('keydown', e => {
    if (e.key === 'Escape' || e.key === '`') { e.preventDefault(); setFake(!fakeOn); return; }
    if (fakeOn) return;
    const k = e.key.toLowerCase();
    if (k === 'z') undo(); else if (k === 'n') newGame(); else if (k === 'f') toggleSpot();
  });
  window.addEventListener('blur', () => { if (cfg.blurHide) setFake(true); });
  document.addEventListener('visibilitychange', () => { if (document.hidden && cfg.blurHide) setFake(true); });
  $('fake').addEventListener('contextmenu', e => e.preventDefault());

  syncUI(); newGame();
})();

if (typeof module !== 'undefined') module.exports = { makeGrid, makePuzzle, countSolutions, isSingleLoop };
