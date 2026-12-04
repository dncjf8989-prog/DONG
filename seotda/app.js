'use strict';
// 섯다 온라인 — UI + 공개 MQTT 중계(웹소켓) 네트워크.
// 방장 브라우저가 Seotda.Table(진행자)을 돌리고, 참가자는 자기 화면용 view만 받는다.
// 서버/로그인 없이 방 코드만으로 접속한다.

// 회사·학교망에서도 되도록 P2P(WebRTC) 대신 공개 MQTT 서버를 웹소켓(wss)으로 중계로 쓴다.
// 서버 여러 곳에 동시에 접속해 한두 곳이 막혀 있어도 된다. 공개 서버라 누구나 구독할 수 있으므로
// 모든 메시지는 방 코드로 만든 키(AES-GCM)로 암호화하고, 토픽 이름도 코드의 해시를 쓴다.
const BROKERS = window.SEOTDA_BROKERS || [
  'wss://broker.emqx.io:8084/mqtt',
  'wss://broker.hivemq.com:8884/mqtt',
  'wss://mqtt.eclipseprojects.io/mqtt',
  'wss://test.mosquitto.org:8081',
];
const CODE_LEN = 6;
const HEARTBEAT_MS = 4000;
const LOST_MS = 15000;
const $ = (s) => document.querySelector(s);
const fmt = (n) => Number(n).toLocaleString('ko-KR');
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const ST = {
  view: null, // 내 화면용 상태
  role: null, // 'host' | 'guest'
  code: '',
  table: null, // 방장만
  links: [], // 접속된 MQTT 연결들
  topic: '',
  key: null,
  gid: '', // 참가자 자신의 id
  n: 0, // 참가자가 보내는 메시지 번호 (여러 서버로 보내므로 중복 제거용)
  members: new Set(), // 방장: 방에 들어온 참가자 id
  glinks: {}, // 방장: 참가자 id → 그 참가자가 쓰는 연결들
  seen: {}, // 방장: 참가자 id → 마지막 수신 시각
  lastN: {},
  lastHostMsg: 0,
  timers: [],
  name: localStorage.getItem('sd_name') || '',
  joinCode: new URLSearchParams(location.search).get('room') || '',
  error: '',
  busy: '',
  peek: false,
  always: localStorage.getItem('sd_always') === '1',
  autoBoss: localStorage.getItem('sd_autoboss') === '1',
  boss: false,
  sig: '',
};
ST.joinCode = ST.joinCode.toUpperCase().slice(0, CODE_LEN);

// ================= 암호화 =================
const te = new TextEncoder();
const td = new TextDecoder();
const b64 = (u8) => btoa(String.fromCharCode.apply(null, u8));
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function setupCrypto(code) {
  if (!window.crypto || !crypto.subtle) throw new Error('이 브라우저는 암호화를 지원하지 않아요 (https 필요)');
  const base = await crypto.subtle.importKey('raw', te.encode(code), 'PBKDF2', false, ['deriveKey']);
  ST.key = await crypto.subtle.deriveKey({ name: 'PBKDF2', salt: te.encode('seotda-v1'), iterations: 50000, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  const h = new Uint8Array(await crypto.subtle.digest('SHA-256', te.encode('seotda-topic-' + code)));
  ST.topic = 'seotda1/' + Array.from(h.slice(0, 8)).map((x) => x.toString(16).padStart(2, '0')).join('');
}
async function encrypt(obj) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, ST.key, te.encode(JSON.stringify(obj))));
  return b64(iv) + '.' + b64(ct);
}
async function decrypt(str) {
  try {
    const [i, c] = String(str).split('.');
    const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(i) }, ST.key, unb64(c));
    return JSON.parse(td.decode(pt));
  } catch (e) {
    return null;
  }
}

// ================= 네트워크 =================
function randomCode() {
  const chars = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  const r = crypto.getRandomValues(new Uint8Array(CODE_LEN));
  return Array.from(r).map((x) => chars[x % chars.length]).join('');
}
function randomId() {
  return Array.from(crypto.getRandomValues(new Uint8Array(6))).map((x) => x.toString(16).padStart(2, '0')).join('');
}

function netOK() {
  if (typeof mqtt === 'undefined') {
    ST.error = '연결 라이브러리를 불러오지 못했어요. 네트워크를 확인하고 새로고침해 주세요.';
    render(true);
    return false;
  }
  return true;
}

// 모든 서버에 동시에 접속하고, 접속에 성공하는 대로 onLink(client)를 부른다. 첫 성공을 기다리는 Promise 반환.
function openLinks(onLink) {
  return new Promise((resolve) => {
    let first = false;
    let pending = BROKERS.length;
    const finish = (ok) => {
      if (ok && !first) {
        first = true;
        resolve(true);
      } else if (!ok && --pending === 0 && !first) resolve(false);
    };
    BROKERS.forEach((url) => {
      let c;
      try {
        c = mqtt.connect(url, { clientId: 'sd_' + randomId(), clean: true, connectTimeout: 10000, reconnectPeriod: 3000, keepalive: 20 });
      } catch (e) {
        return finish(false);
      }
      let ok = false;
      c.on('error', () => {});
      c.once('connect', () => {
        ok = true;
        ST.links.push(c);
        onLink(c);
        finish(true);
      });
      setTimeout(() => {
        if (!ok) {
          try {
            c.end(true);
          } catch (e) {}
          finish(false);
        }
      }, 10500);
    });
  });
}

function cleanup() {
  ST.timers.forEach(clearInterval);
  ST.links.forEach((c) => {
    try {
      c.end(true);
    } catch (e) {}
  });
  Object.assign(ST, { view: null, role: null, code: '', table: null, links: [], topic: '', key: null, gid: '', n: 0, members: new Set(), glinks: {}, seen: {}, lastN: {}, timers: [], busy: '' });
}

function leave(msg) {
  if (ST.role === 'host') hostBroadcast({ t: 'closed' });
  cleanup();
  ST.error = msg || '';
  render(true);
}

// ----- 방장 -----
async function hostCreate() {
  if (!netOK()) return;
  ST.busy = '방 만드는 중…';
  ST.error = '';
  render(true);
  const code = randomCode();
  try {
    await setupCrypto(code);
  } catch (e) {
    return leave(e.message);
  }
  ST.role = 'host';
  ST.code = code;
  ST.table = new Seotda.Table();
  ST.table.addPlayer('host', ST.name);
  const ok = await openLinks((c) => {
    c.subscribe(ST.topic + '/h');
    c.on('message', (t, p) => hostRecv(c, p.toString()));
  });
  if (!ok) return leave('중계 서버에 연결하지 못했어요. 네트워크가 중계 서버를 막고 있을 수 있어요.');
  ST.busy = '';
  ST.timers.push(
    setInterval(() => {
      const now = Date.now();
      Object.keys(ST.seen).forEach((id) => {
        if (ST.members.has(id) && now - ST.seen[id] > LOST_MS) dropGuest(id);
      });
      ST.table.tick();
      hostPush();
    }, 1000)
  );
  hostPush();
}

async function hostRecv(link, str) {
  const T = ST.table;
  const m = await decrypt(str);
  if (!T || !m || !m.f) return;
  const id = m.f;
  ST.seen[id] = Date.now();
  (ST.glinks[id] = ST.glinks[id] || new Set()).add(link);
  if (m.t === 'ping') return;
  if (m.n > 0) {
    if (m.n <= (ST.lastN[id] || 0)) return; // 다른 서버로 중복 도착한 메시지
    ST.lastN[id] = m.n;
  }
  if (m.t === 'hello') {
    if (!ST.members.has(id)) {
      if (T.phase !== 'lobby') return hostSendTo(id, { t: 'reject', msg: '이미 게임이 시작된 방이에요.' });
      if (T.addPlayer(id, m.name) < 0) return hostSendTo(id, { t: 'reject', msg: '방이 가득 찼어요. (최대 ' + Seotda.MAX_PLAYERS + '명)' });
      ST.members.add(id);
    }
  } else if (!ST.members.has(id)) {
    return;
  } else if (m.t === 'act') {
    const r = T.act(id, m.a || {});
    if (r.error) hostSendTo(id, { t: 'err', msg: r.error });
  } else if (m.t === 'ready') {
    T.ready(id);
  } else if (m.t === 'bye') {
    return dropGuest(id);
  }
  hostPush();
}

function dropGuest(id) {
  if (!ST.members.has(id)) return;
  ST.members.delete(id);
  ST.table.setDisconnected(id);
  hostPush();
}

async function hostSendTo(id, msg) {
  const data = await encrypt(msg);
  (ST.glinks[id] ? Array.from(ST.glinks[id]) : []).forEach((c) => {
    if (c.connected) c.publish(ST.topic + '/g/' + id, data);
  });
}
function hostBroadcast(msg) {
  ST.members.forEach((id) => hostSendTo(id, msg));
}

function hostPush() {
  const T = ST.table;
  if (!T) return;
  ST.view = T.view('host');
  ST.members.forEach((id) => hostSendTo(id, { t: 'view', v: T.view(id) }));
  render();
}

// ----- 참가자 -----
async function guestJoin(code) {
  if (!netOK()) return;
  ST.busy = '방에 들어가는 중…';
  ST.error = '';
  render(true);
  try {
    await setupCrypto(code);
  } catch (e) {
    return leave(e.message);
  }
  ST.role = 'guest';
  ST.code = code;
  ST.gid = randomId();
  ST.lastHostMsg = Date.now();
  const ok = await openLinks((c) => {
    c.subscribe(ST.topic + '/g/' + ST.gid);
    c.on('message', (t, p) => guestRecv(p.toString()));
    guestPublish(c, { t: 'hello', n: 0, name: ST.name });
  });
  if (!ok) return leave('중계 서버에 연결하지 못했어요. 네트워크가 중계 서버를 막고 있을 수 있어요.');
  const started = Date.now();
  ST.timers.push(
    setInterval(() => {
      if (!ST.view) {
        // 아직 방장 응답 없음: hello를 다시 보내고, 너무 오래 걸리면 포기
        ST.links.forEach((c) => guestPublish(c, { t: 'hello', n: 0, name: ST.name }));
        if (Date.now() - started > 25000) leave('방장을 찾지 못했어요. 코드가 맞는지, 방장이 방을 새로 만들지 않았는지 확인해 주세요.');
      } else {
        guestSend({ t: 'ping' });
        if (Date.now() - ST.lastHostMsg > LOST_MS) leave('방장과 연결이 끊어졌어요.');
      }
    }, HEARTBEAT_MS / 2)
  );
}

async function guestPublish(c, msg) {
  if (!c.connected) return;
  c.publish(ST.topic + '/h', await encrypt(Object.assign({ f: ST.gid }, msg)));
}
function guestSend(msg) {
  if (msg.t !== 'ping' && msg.t !== 'hello') msg.n = ++ST.n;
  ST.links.forEach((c) => guestPublish(c, msg));
}

async function guestRecv(str) {
  const m = await decrypt(str);
  if (!m) return;
  ST.lastHostMsg = Date.now();
  if (m.t === 'view') {
    ST.busy = '';
    ST.view = m.v;
    render();
  } else if (m.t === 'reject') leave(m.msg);
  else if (m.t === 'closed') leave('방장이 방을 닫았어요.');
  else if (m.t === 'err') toast(m.msg);
}

// ----- 행동 (방장/참가자 공통 진입점) -----
function send(msg) {
  if (ST.role === 'host') {
    const T = ST.table;
    if (msg.t === 'act') {
      const r = T.act('host', msg.a);
      if (r.error) toast(r.error);
    } else if (msg.t === 'ready') T.ready('host');
    hostPush();
  } else if (ST.role === 'guest') {
    guestSend(msg);
  }
}
const act = (a) => send({ t: 'act', a });

// ================= 화면 =================
let toastTimer;
function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.hidden = true), 2200);
}

// 멀리서 봐도 게임으로 안 보이도록 그림 대신 글자로만 표시: 광/열끗 패 = "N그림", 일반 패 = "N띠"
function cardText(c) {
  return c.m + (c.k === 'pi' ? '띠' : '그림');
}
function cardHTML(c) {
  return c ? '<span class="tk">' + cardText(c) + '</span>' : '<span class="tk hid">··</span>';
}
// 내 패: 글자(.face)와 가림(.cover)을 모두 넣고 .hand.show 로 전환 (재렌더 없이 즉시 엿보기)
function myCardHTML(c) {
  return '<span class="flip"><span class="tk face">' + cardText(c) + '</span><span class="tk hid cover">··</span></span>';
}

function secLabel(v) {
  return v.timeLeft > 0 ? '<span class="timer" data-t>' + v.timeLeft + '</span>' : '';
}

function render(force) {
  const v = ST.view;
  const key = JSON.stringify([v ? Object.assign({}, v, { timeLeft: 0 }) : null, ST.error, ST.busy, ST.always, ST.autoBoss, ST.role, ST.code]);
  if (!force && key === ST.sig) {
    // 타이머 숫자만 갱신
    document.querySelectorAll('[data-t]').forEach((el) => (el.textContent = v ? v.timeLeft : ''));
    updateTitleHint();
    return;
  }
  ST.sig = key;
  const app = $('#app');
  const active = document.activeElement;
  const keepId = active && active.tagName === 'INPUT' ? active.id : null;
  const selStart = keepId ? active.selectionStart : 0;
  if (!v) app.innerHTML = homeHTML();
  else if (v.phase === 'lobby') app.innerHTML = lobbyHTML(v);
  else app.innerHTML = gameHTML(v);
  if (keepId && $('#' + keepId)) {
    const el = $('#' + keepId);
    el.focus();
    try {
      el.setSelectionRange(selStart, selStart);
    } catch (e) {}
  }
  updateTitleHint();
}

function updateTitleHint() {
  // 위장 화면의 상태바: 내 차례면 "계산 중", 아니면 "준비"
  const v = ST.view;
  const mine = v && v.phase === 'betting' && v.turn === v.you;
  const el = $('#bossStatus');
  if (el) el.textContent = mine ? '계산 중…' : '준비';
}

function topBar(extra) {
  return (
    '<header class="top"><div class="brand">섯다 <small>' + (ST.code ? '방 ' + esc(ST.code) : '') + '</small></div><div class="top-r">' +
    (extra || '') +
    '<button class="ghost" data-act="boss" title="Esc 또는 ` 키">위장 (Esc)</button>' +
    '<button class="ghost" data-act="exit">나가기</button></div></header>'
  );
}

function settingsHTML() {
  return (
    '<div class="settings"><label><input type="checkbox" id="optAlways"' + (ST.always ? ' checked' : '') + '> 내 패 항상 보기</label>' +
    '<label><input type="checkbox" id="optAutoBoss"' + (ST.autoBoss ? ' checked' : '') + '> 창을 벗어나면 자동 위장</label></div>'
  );
}

function homeHTML() {
  return (
    '<main class="home"><h1>섯다</h1><p class="sub">친구들과 링크 없이 방 코드만으로 즐기는 온라인 섯다 · 2~5명</p>' +
    '<div class="card-panel"><label>닉네임<input id="nameIn" maxlength="8" placeholder="최대 8자" value="' + esc(ST.name) + '"></label>' +
    '<button class="primary" data-act="create"' + (ST.busy ? ' disabled' : '') + '>방 만들기</button>' +
    '<div class="or">또는</div>' +
    '<div class="row"><input id="codeIn" maxlength="6" placeholder="방 코드 6자리" value="' + esc(ST.joinCode) + '" autocomplete="off"><button class="primary" data-act="join"' + (ST.busy ? ' disabled' : '') + '>참가</button></div>' +
    (ST.busy ? '<p class="busy">' + esc(ST.busy) + '</p>' : '') +
    (ST.error ? '<p class="err">' + esc(ST.error) + '</p>' : '') +
    '</div>' + settingsHTML() +
    '<details class="rules"><summary>규칙 보기</summary>' + rulesHTML() + '</details>' +
    '<p class="tip">💡 <b>Esc</b> 또는 <b>`</b> 키를 누르면 즉시 엑셀 화면으로 바뀌어요. 내 패는 <b>스페이스바(또는 패를 꾹 누르기)</b>를 누르는 동안만 보여요.</p>' +
    '</main>'
  );
}

function rulesHTML() {
  return (
    '<div class="rules-body"><p><b>진행</b> 각자 2장을 받고 한 번 베팅합니다. 다이하지 않은 사람끼리 패를 공개해 높은 쪽이 판돈을 가져가요. 베팅은 <b>삥</b>(기본 판돈) · <b>따당</b>(2배) · <b>쿼터/하프/풀</b>(판돈의 1/4·1/2·전부)이며, 모두의 칩 중 가장 적은 사람의 칩까지만 걸 수 있어요.</p>' +
    '<p><b>족보 순위</b> 38광땡 &gt; 18광땡 &gt; 13광땡 &gt; 장땡(10땡) ~ 1땡 &gt; 알리(1·2) &gt; 독사(1·4) &gt; 구삥(1·9) &gt; 장삥(1·10) &gt; 장사(4·10) &gt; 세륙(4·6) &gt; 갑오(9끗) ~ 1끗 &gt; 망통(0끗)</p>' +
    '<p><b>특수패</b> <b>땡잡이</b>(3그림+7)는 땡을 이김(광땡엔 짐) · <b>암행어사</b>(4그림+7그림)는 13·18광땡을 이김(38광땡엔 짐) · <b>구사</b>(4+9)는 광땡이 없으면 재경기 · <b>멍텅구리구사</b>(4그림+9그림)는 9땡 이하면 재경기</p>' +
    '<p><b>패 표기</b> 월 번호 + <b>그림</b>(광·열끗 패: 1·3·8·4·7·9월에 한 장씩) 또는 <b>띠</b>(나머지 일반 패). 예) 3그림 = 3광, 3띠 = 3월 일반 패</p>' +
    '<p><b>재경기</b> 무승부이거나 구사가 나오면 판돈을 이월하고 해당 플레이어끼리 다시 합니다. 한 번 행동 제한시간은 30초이고, 시간이 지나면 체크(안 되면 다이)됩니다.</p></div>'
  );
}

function lobbyHTML(v) {
  const host = ST.role === 'host';
  const link = location.origin + location.pathname + '?room=' + ST.code;
  const anteOpts = [100, 500, 1000, 5000];
  const chipOpts = [10000, 50000, 100000, 500000];
  return (
    topBar() +
    '<main class="lobby"><div class="card-panel"><div class="roomcode">' + esc(ST.code) + '</div>' +
    '<p class="sub">친구에게 이 코드를 알려주세요</p>' +
    '<button class="ghost" data-act="copy" data-link="' + esc(link) + '">초대 링크 복사</button>' +
    '<ul class="plist">' +
    v.players.map((p, i) => '<li>' + (i === 0 ? '👑 ' : '') + esc(p.name) + (i === v.you ? ' <em>(나)</em>' : '') + '</li>').join('') +
    '</ul>' +
    (host
      ? '<div class="opts"><label>기본 판돈<select id="anteSel">' + anteOpts.map((a) => '<option value="' + a + '"' + (a === v.ante ? ' selected' : '') + '>' + fmt(a) + '</option>').join('') + '</select></label>' +
        '<label>시작 칩<select id="chipSel">' + chipOpts.map((a) => '<option value="' + a + '"' + (a === v.startChips ? ' selected' : '') + '>' + fmt(a) + '</option>').join('') + '</select></label></div>' +
        '<button class="primary" data-act="start"' + (v.players.length < 2 ? ' disabled' : '') + '>' + (v.players.length < 2 ? '2명 이상 모이면 시작' : '게임 시작') + '</button>'
      : '<p class="busy">방장이 시작하기를 기다리는 중… · 판돈 ' + fmt(v.ante) + ' · 시작 칩 ' + fmt(v.startChips) + '</p>') +
    '</div>' + settingsHTML() +
    '<details class="rules"><summary>규칙 보기</summary>' + rulesHTML() + '</details></main>'
  );
}

function seatHTML(p, v, i) {
  let status = '';
  if (p.out) status = '<span class="tag dim">파산</span>';
  else if (!p.connected) status = '<span class="tag dim">연결 끊김</span>';
  else if (!p.inRound) status = '<span class="tag dim">대기</span>';
  else if (p.folded) status = '<span class="tag dim">다이</span>';
  else if (v.phase === 'betting' && v.turn === i) status = '<span class="tag turn">생각 중 ' + secLabel(v) + '</span>';
  const cards = p.inRound ? '<div class="cards' + (p.folded ? ' folded' : '') + '">' + p.cards.map((c) => cardHTML(c)).join(' ') + '</div>' : '<div class="cards"></div>';
  const hn = p.cards.length && p.cards[0] && v.phase === 'result' && !p.folded ? '<div class="hn">' + esc(p.hand) + '</div>' : '';
  const win = v.phase === 'result' && v.result && v.result.winners.includes(i) && !v.result.rematch;
  return (
    '<div class="seat' + (v.phase === 'betting' && v.turn === i ? ' turn' : '') + (win ? ' win' : '') + '">' +
    '<div class="nm">' + esc(p.name) + '</div>' + cards + hn +
    '<div class="chips">' + fmt(p.chips) + '</div>' +
    (p.inRound && p.bet ? '<div class="betline">베팅 ' + fmt(p.bet) + '</div>' : '') + status + '</div>'
  );
}

function gameHTML(v) {
  const me = v.players[v.you];
  const n = v.players.length;
  const others = [];
  for (let j = 1; j < n; j++) others.push((v.you + j) % n);
  const host = ST.role === 'host';
  const myTurn = v.phase === 'betting' && v.turn === v.you;
  const show = handShown();

  let actions = '';
  if (v.phase === 'betting') {
    if (myTurn && v.options) {
      const o = v.options;
      actions =
        '<button class="danger" data-act="die">다이 (D)</button>' +
        (o.check ? '<button data-act="check">체크 (C)</button>' : '<button class="primary" data-act="call">콜 ' + fmt(o.call) + ' (C)</button>') +
        o.raises.map((r) => '<button data-act="raise" data-kind="' + r.kind + '">' + r.label + ' <small>' + fmt(r.add) + '</small></button>').join('');
    } else if (!me.inRound) actions = '<span class="hint">이번 판은 쉬는 중이에요</span>';
    else if (me.folded) actions = '<span class="hint">다이했어요. 결과를 기다리는 중…</span>';
    else actions = '<span class="hint">' + esc(v.players[v.turn] ? v.players[v.turn].name : '') + '님 차례</span>';
  }

  let result = '';
  if (v.phase === 'result' && v.result) {
    const r = v.result;
    const names = r.winners.map((i) => esc(v.players[i].name)).join(', ');
    let title;
    if (r.rematch) title = '🔁 ' + esc(r.rule) + ' — 판돈 ' + fmt(v.pot) + ' 이월';
    else if (r.uncontested) title = '🏆 ' + names + ' 승 +' + fmt(r.gain) + ' <small>(모두 다이)</small>';
    else {
      const w = r.hands.find((h) => h.seat === r.winners[0]);
      title = '🏆 ' + names + ' 승 · ' + esc(w ? w.name : '') + ' +' + fmt(r.gain) + (r.rule ? ' <small>(' + esc(r.rule) + ')</small>' : '');
    }
    result =
      '<div class="result"><div class="rtitle">' + title + '</div>' +
      (r.hands.length
        ? '<div class="rhands">' + r.hands.map((h) => '<span class="rh' + (r.winners.includes(h.seat) ? ' w' : '') + '">' + esc(v.players[h.seat].name) + ' <b>' + esc(h.name) + '</b></span>').join('') + '</div>'
        : '') +
      '<button class="primary" data-act="ready"' + (me.ready ? ' disabled' : '') + '>' + (me.ready ? '다른 사람 기다리는 중…' : '다음 판') + ' ' + secLabel(v) + '</button></div>';
  }

  let over = '';
  if (v.phase === 'gameover') {
    const rank = v.players.map((p, i) => ({ p, i })).sort((a, b) => b.p.chips - a.p.chips);
    over =
      '<div class="result"><div class="rtitle">🎉 게임 종료</div><ol class="rank">' +
      rank.map((x) => '<li>' + esc(x.p.name) + ' <b>' + fmt(x.p.chips) + '</b></li>').join('') + '</ol>' +
      (host ? '<button class="primary" data-act="lobby">로비로 돌아가기</button>' : '<p class="hint">방장이 로비로 돌아가기를 기다리는 중…</p>') + '</div>';
  }

  const msg = v.logs.length ? esc(v.logs[v.logs.length - 1]) : '';
  return (
    topBar('<span class="stat">' + v.round + '판</span>') +
    '<main class="table"><div class="opps">' + others.map((i) => seatHTML(v.players[i], v, i)).join('') + '</div>' +
    '<div class="felt"><div class="pot">판돈 <b>' + fmt(v.pot) + '</b></div><div class="curbet">' +
    (v.phase === 'betting' ? '현재 베팅 ' + fmt(v.cur) + (v.rematch ? ' · 재경기' : '') : '') + '</div><div class="msg">' + msg + '</div></div>' +
    (over || result) +
    '<div class="me' + (myTurn ? ' turn' : '') + '"><div class="mehead"><span class="nm">' + esc(me.name) + '</span><span class="chips">' + fmt(me.chips) + '</span>' +
    (myTurn ? '<span class="tag turn">내 차례 ' + secLabel(v) + '</span>' : '') + '</div>' +
    (me.inRound
      ? '<div class="hand' + (show ? ' show' : '') + (me.folded ? ' folded' : '') + '" id="hand">' + me.cards.map(myCardHTML).join(' ') +
        '<div class="hname' + '">' + esc(me.hand) + '</div></div><div class="peekhint">' + (ST.always ? '' : '패를 꾹 누르거나 스페이스바를 누르고 있으면 보여요') + '</div>'
      : '<div class="hand empty"></div>') +
    '<div class="actions">' + actions + '</div></div>' +
    '<details class="logbox"><summary>기록</summary><ul>' + v.logs.slice().reverse().map((l) => '<li>' + esc(l) + '</li>').join('') + '</ul></details>' +
    settingsHTML() + '</main>'
  );
}

// ================= 위장 화면 =================
function buildBoss() {
  const cols = 'ABCDEFGHIJ'.split('');
  const heads = ['월', '품목', '구분', '수량', '단가', '금액', '담당', '진행', '비고'];
  const items = ['소모품', '출장비', '교육비', '복리후생', '광고선전', '통신비', '임차료', '운반비'];
  const people = ['김대리', '이과장', '박사원', '최팀장', '정주임'];
  const status = ['완료', '진행중', '검토', '대기'];
  let rows = '';
  let seed = 7;
  const rnd = () => ((seed = (seed * 9301 + 49297) % 233280) / 233280);
  for (let r = 2; r <= 46; r++) {
    let cells = '<th>' + r + '</th>';
    for (let c = 0; c < cols.length; c++) {
      let t = '';
      if (r === 2) t = c === 0 ? '2024년 4분기 비용 집행 현황' : '';
      else if (r === 3) t = heads[c] || '';
      else if (c === 0) t = ((r - 4) % 3) + 10 + '월';
      else if (c === 1) t = items[Math.floor(rnd() * items.length)];
      else if (c === 2) t = rnd() > 0.5 ? '고정' : '변동';
      else if (c === 3) t = String(Math.floor(rnd() * 90) + 1);
      else if (c === 4) t = fmt(Math.floor(rnd() * 90 + 10) * 100);
      else if (c === 5) t = fmt(Math.floor(rnd() * 900 + 100) * 1000);
      else if (c === 6) t = people[Math.floor(rnd() * people.length)];
      else if (c === 7) t = status[Math.floor(rnd() * status.length)];
      else t = '';
      const num = c >= 3 && c <= 5 && r > 3 ? ' class="num"' : r === 3 ? ' class="hd"' : '';
      cells += '<td' + num + '>' + esc(t) + '</td>';
    }
    rows += '<tr>' + cells + '</tr>';
  }
  $('#boss').innerHTML =
    '<div class="b-title"><span class="b-ico"></span>2024년 4분기 업무 현황.xlsx <span class="b-saved">저장됨</span></div>' +
    '<div class="b-menu">파일 &nbsp; 편집 &nbsp; 보기 &nbsp; 삽입 &nbsp; 서식 &nbsp; 데이터 &nbsp; 도구 &nbsp; 도움말</div>' +
    '<div class="b-tools"><span>맑은 고딕</span><span>11</span><b>B</b><i>I</i><u>U</u><span class="b-sep"></span><span>≡</span><span>%</span><span>,</span></div>' +
    '<div class="b-fx"><span class="b-name" id="bName">A1</span><span class="b-fxl">fx</span><span id="bFx"></span></div>' +
    '<div class="b-grid"><table><thead><tr><th></th>' + cols.map((c) => '<th>' + c + '</th>').join('') + '</tr></thead><tbody><tr><th>1</th>' + cols.map(() => '<td></td>').join('') + '</tr>' + rows + '</tbody></table></div>' +
    '<div class="b-tabs"><span class="on">Sheet1</span><span>요약</span><span>원본</span><span class="b-plus">+</span></div>' +
    '<div class="b-status"><span id="bossStatus">준비</span><span>합계: 1,248,300</span></div>';
}

function setBoss(on) {
  ST.boss = on;
  const b = $('#boss');
  if (on && !b.innerHTML) buildBoss();
  b.hidden = !on;
  $('#app').hidden = on;
  if (on) updateTitleHint();
}

// ================= 이벤트 =================
document.addEventListener('click', (e) => {
  const cell = e.target.closest('#boss td');
  if (cell) {
    const tr = cell.parentElement;
    $('#bName').textContent = 'ABCDEFGHIJ'[cell.cellIndex - 1] + tr.rowIndex;
    $('#bFx').textContent = cell.textContent;
    return;
  }
  const b = e.target.closest('[data-act]');
  if (!b) return;
  const a = b.dataset.act;
  if (a === 'create') {
    saveName();
    hostCreate();
  } else if (a === 'join') {
    saveName();
    const code = ($('#codeIn').value || '').trim().toUpperCase();
    if (code.length !== CODE_LEN) {
      ST.error = '방 코드 ' + CODE_LEN + '자리를 입력해 주세요.';
      return render(true);
    }
    guestJoin(code);
  } else if (a === 'start') {
    ST.table.setOptions({ ante: +$('#anteSel').value, startChips: +$('#chipSel').value });
    ST.table.start();
    hostPush();
  } else if (a === 'lobby') {
    ST.table.reset();
    hostPush();
  } else if (a === 'exit') {
    if (confirm('방에서 나갈까요?')) leave('');
  } else if (a === 'boss') setBoss(true);
  else if (a === 'copy') {
    const link = b.dataset.link;
    (navigator.clipboard ? navigator.clipboard.writeText(link) : Promise.reject()).then(() => toast('초대 링크를 복사했어요'), () => toast(link));
  } else if (a === 'die' || a === 'check' || a === 'call') act({ type: a });
  else if (a === 'raise') act({ type: 'raise', kind: b.dataset.kind });
  else if (a === 'ready') send({ t: 'ready' });
});

document.addEventListener('input', (e) => {
  if (e.target.id === 'nameIn') ST.name = e.target.value;
  if (e.target.id === 'codeIn') {
    ST.joinCode = e.target.value.toUpperCase();
    e.target.value = ST.joinCode;
  }
});
document.addEventListener('change', (e) => {
  if (e.target.id === 'optAlways') {
    ST.always = e.target.checked;
    localStorage.setItem('sd_always', ST.always ? '1' : '0');
    render(true);
  } else if (e.target.id === 'optAutoBoss') {
    ST.autoBoss = e.target.checked;
    localStorage.setItem('sd_autoboss', ST.autoBoss ? '1' : '0');
  } else if (e.target.id === 'anteSel' && ST.table) ST.table.setOptions({ ante: +e.target.value });
  else if (e.target.id === 'chipSel' && ST.table) ST.table.setOptions({ startChips: +e.target.value });
});
document.addEventListener('keydown', (e) => {
  const typing = e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT';
  if (e.key === 'Escape' || e.key === '`') {
    e.preventDefault();
    setBoss(!ST.boss);
    return;
  }
  if (typing || ST.boss || e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.code === 'Space') {
    e.preventDefault();
    setPeek(true);
  } else if (e.key === 'd' || e.key === 'D' || e.key === 'ㅇ') clickIf('[data-act="die"]');
  else if (e.key === 'c' || e.key === 'C' || e.key === 'ㅊ') clickIf('[data-act="call"],[data-act="check"]');
});
document.addEventListener('keyup', (e) => {
  if (e.code === 'Space') setPeek(false);
});
document.addEventListener('pointerdown', (e) => {
  if (e.target.closest('#hand')) setPeek(true);
});
['pointerup', 'pointercancel'].forEach((ev) => document.addEventListener(ev, () => setPeek(false)));
window.addEventListener('blur', () => {
  setPeek(false);
  if (ST.autoBoss && !ST.boss) setBoss(true);
});

function clickIf(sel) {
  const b = document.querySelector(sel);
  if (b && !b.disabled) b.click();
}
function handShown() {
  const v = ST.view;
  if (!v) return false;
  const me = v.players[v.you];
  const revealed = v.phase === 'result' && v.result && !v.result.uncontested && me && me.inRound && !me.folded;
  return ST.always || ST.peek || !!revealed;
}
function setPeek(on) {
  if (ST.peek === on) return;
  ST.peek = on;
  const h = $('#hand');
  if (h) h.classList.toggle('show', handShown());
}
function saveName() {
  ST.name = ($('#nameIn').value || '').trim().slice(0, 8);
  localStorage.setItem('sd_name', ST.name);
}

render(true);
