'use strict';
// 섯다 게임 엔진 — DOM/네트워크와 무관한 순수 로직.
// 브라우저에서는 전역 Seotda, Node에서는 require()로 사용한다.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Seotda = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  const MAX_PLAYERS = 5;
  const TURN_SECONDS = 30;
  const NEXT_SECONDS = 12;
  const MONTH_NAMES = ['', '송학', '매조', '벚꽃', '흑싸리', '난초', '모란', '홍싸리', '공산', '국화', '단풍'];

  // ---------- 패 ----------
  // 월(1~10)마다 2장. 1·3·8월은 한 장이 광, 4·7·9월은 한 장이 열끗, 나머지는 일반(pi).
  function makeDeck() {
    const deck = [];
    for (let m = 1; m <= 10; m++) {
      const first = [1, 3, 8].includes(m) ? 'gwang' : [4, 7, 9].includes(m) ? 'yeol' : 'pi';
      deck.push({ m, k: first }, { m, k: 'pi' });
    }
    return deck;
  }

  function shuffle(arr) {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
  }

  // ---------- 족보 ----------
  // score: 38광땡 1000 > 18광땡 990 > 13광땡 980 > 장땡 910 ... 1땡 901
  //        > 알리 806 > 독사 805 > 구삥 804 > 장삥 803 > 장사 802 > 세륙 801 > 갑오 109 ... 망통 100
  // sp(특수패): ddaeng(땡잡이) amhaeng(암행어사) gusa(구사) meonggusa(멍텅구리구사)
  function evaluate(c1, c2) {
    const a = c1.m;
    const b = c2.m;
    const lo = Math.min(a, b);
    const hi = Math.max(a, b);
    const key = lo * 100 + hi;
    const kut = (a + b) % 10;
    let score;
    let name;
    if (c1.k === 'gwang' && c2.k === 'gwang') {
      if (key === 308) return { score: 1000, name: '38광땡', sp: null };
      if (key === 108) return { score: 990, name: '18광땡', sp: null };
      if (key === 103) return { score: 980, name: '13광땡', sp: null };
    }
    if (a === b) {
      score = 900 + a;
      name = a === 10 ? '장땡' : a + '땡';
      return { score, name, sp: null };
    }
    const named = { 102: ['알리', 806], 104: ['독사', 805], 109: ['구삥', 804], 110: ['장삥', 803], 410: ['장사', 802], 406: ['세륙', 801] };
    if (named[key]) return { score: named[key][1], name: named[key][0], sp: null };

    const cards = [c1, c2];
    const has = (m, k) => cards.some((c) => c.m === m && (!k || c.k === k));
    score = 100 + kut;
    name = kut === 9 ? '갑오' : kut === 0 ? '망통' : kut + '끗';
    let sp = null;
    if (has(3, 'gwang') && has(7)) {
      sp = 'ddaeng';
      name = '땡잡이';
    } else if (has(4, 'yeol') && has(7, 'yeol')) {
      sp = 'amhaeng';
      name = '암행어사';
    } else if (has(4, 'yeol') && has(9, 'yeol')) {
      sp = 'meonggusa';
      name = '멍텅구리구사';
    } else if (key === 409) {
      sp = 'gusa';
      name = '구사';
    }
    return { score, name, sp };
  }

  // entries: [{ seat, cards }] → { winners:[seat], rematch, rule, ev }
  function resolve(entries) {
    const ev = entries.map((e) => Object.assign({ seat: e.seat }, evaluate(e.cards[0], e.cards[1])));
    const best = Math.max.apply(null, ev.map((e) => e.score));
    const find = (sp) => ev.find((e) => e.sp === sp);
    const all = ev.map((e) => e.seat);
    if (find('gusa') && best < 980) return { winners: all, rematch: true, rule: '구사 재경기', ev };
    if (find('meonggusa') && best <= 909) return { winners: all, rematch: true, rule: '멍텅구리구사 재경기', ev };
    if (find('amhaeng') && (best === 990 || best === 980)) return { winners: [find('amhaeng').seat], rematch: false, rule: '암행어사가 광땡을 잡았어요', ev };
    if (find('ddaeng') && best >= 901 && best <= 910) return { winners: [find('ddaeng').seat], rematch: false, rule: '땡잡이가 땡을 잡았어요', ev };
    const top = ev.filter((e) => e.score === best).map((e) => e.seat);
    if (top.length > 1) return { winners: top, rematch: true, rule: '무승부 재경기', ev };
    return { winners: top, rematch: false, rule: '', ev };
  }

  // ---------- 테이블 (방장이 권한을 갖는 진행자) ----------
  class Table {
    constructor(opts) {
      opts = opts || {};
      this.ante = opts.ante || 500;
      this.startChips = opts.startChips || 50000;
      this.now = opts.now || (() => Date.now());
      this.players = [];
      this.phase = 'lobby'; // lobby | betting | result | gameover
      this.round = 0;
      this.pot = 0;
      this.cur = 0;
      this.turn = -1;
      this.starter = -1;
      this.deadline = 0;
      this.result = null;
      this.rematchSeats = null;
      this.logs = [];
    }

    // ----- 유틸 -----
    idx(id) {
      return this.players.findIndex((p) => p.id === id);
    }
    unit() {
      return Math.max(10, Math.floor(this.ante / 5));
    }
    log(msg) {
      this.logs.push(msg);
      if (this.logs.length > 40) this.logs.shift();
    }
    alive() {
      return this.players.map((p, i) => i).filter((i) => this.players[i].inRound && !this.players[i].folded);
    }
    cap() {
      // 이번 판에서 한 사람이 넣을 수 있는 최대 베팅 = 생존자 중 가장 작은 (칩+이미 건 돈). 사이드팟을 없애기 위한 제한.
      return Math.min.apply(null, this.alive().map((i) => this.players[i].chips + this.players[i].bet));
    }
    total() {
      return this.players.reduce((s, p) => s + p.chips, 0) + this.pot;
    }

    // ----- 로비 -----
    addPlayer(id, name) {
      if (this.phase !== 'lobby') return -1;
      if (this.players.length >= MAX_PLAYERS) return -1;
      if (this.idx(id) >= 0) return this.idx(id);
      name = String(name || '').trim().slice(0, 8) || '플레이어' + (this.players.length + 1);
      this.players.push({ id, name, chips: 0, connected: true, cards: [], inRound: false, folded: false, bet: 0, acted: false, out: false, ready: false });
      return this.players.length - 1;
    }
    setOptions(o) {
      if (this.phase !== 'lobby') return;
      if (o.ante) this.ante = o.ante;
      if (o.startChips) this.startChips = o.startChips;
    }
    start() {
      if (this.phase !== 'lobby' || this.players.length < 2) return false;
      this.players.forEach((p) => {
        p.chips = this.startChips;
        p.out = false;
      });
      this.round = 0;
      this.starter = -1;
      this.logs = [];
      this.result = null;
      this._newRound(null, 0);
      return true;
    }
    reset() {
      this.players = this.players.filter((p) => p.connected);
      this.players.forEach((p) => {
        p.chips = 0;
        p.cards = [];
        p.inRound = false;
        p.folded = false;
        p.bet = 0;
        p.out = false;
        p.ready = false;
      });
      this.phase = 'lobby';
      this.pot = 0;
      this.cur = 0;
      this.turn = -1;
      this.result = null;
      this.champion = null;
      this.logs = [];
    }

    // ----- 연결 -----
    setDisconnected(id) {
      const i = this.idx(id);
      if (i < 0) return;
      if (this.phase === 'lobby') {
        this.players.splice(i, 1);
        return;
      }
      const p = this.players[i];
      p.connected = false;
      if (this.phase === 'betting' && p.inRound && !p.folded) {
        this.log(p.name + ': 연결이 끊어져 다이');
        p.folded = true;
        this._afterAction(i);
      } else if (this.phase === 'result') {
        this._checkAllReady();
      } else if (this.phase === 'gameover') {
        // 아무 일도 없음
      }
    }

    // ----- 판 진행 -----
    _newRound(participants, carry) {
      this.round++;
      const n = this.players.length;
      this.players.forEach((p) => {
        p.cards = [];
        p.inRound = false;
        p.folded = false;
        p.bet = 0;
        p.acted = false;
        p.ready = false;
      });
      let part = participants;
      if (!part) {
        this.players.forEach((p) => {
          if (p.chips < this.ante) p.out = true;
        });
        part = this.players.map((p, i) => i).filter((i) => !this.players[i].out && this.players[i].connected);
      }
      if (part.length < 2) return this._gameOver();

      const deck = shuffle(makeDeck());
      let pot = carry;
      part.forEach((i) => {
        const p = this.players[i];
        p.cards = [deck.pop(), deck.pop()];
        p.inRound = true;
        const pay = Math.min(this.ante, p.chips);
        p.chips -= pay;
        pot += pay;
      });
      this.pot = pot;
      this.cur = 0;
      this.rematchSeats = null;
      this.result = null;
      this.phase = 'betting';

      // 선(먼저 말하는 사람)은 매 판 참가자 사이에서 돌아간다.
      let s = this.starter;
      for (let j = 1; j <= n; j++) {
        const c = (s + j + n) % n;
        if (part.includes(c)) {
          s = c;
          break;
        }
      }
      this.starter = s;
      this.log('— ' + this.round + '판 시작 · 판돈 ' + pot.toLocaleString('ko-KR') + ' —');
      if (this.cap() <= 0) return this._showdown();
      if (!this._nextTurn((s - 1 + n) % n)) this._showdown();
    }

    _need(i) {
      const p = this.players[i];
      return p.inRound && !p.folded && p.chips > 0 && (!p.acted || p.bet < this.cur);
    }
    _nextTurn(from) {
      const n = this.players.length;
      for (let j = 1; j <= n; j++) {
        const i = (from + j) % n;
        if (this._need(i)) {
          this.turn = i;
          this.deadline = this.now() + TURN_SECONDS * 1000;
          return true;
        }
      }
      this.turn = -1;
      return false;
    }

    options(i) {
      const p = this.players[i];
      const toCall = this.cur - p.bet;
      const cap = this.cap();
      const o = { check: toCall === 0, call: toCall > 0 ? Math.min(toCall, p.chips) : 0, raises: [] };
      const potAfter = this.pot + toCall;
      const u = this.unit();
      const part = (f) => Math.max(u, Math.ceil((potAfter * f) / u) * u);
      const cand = [];
      if (this.cur === 0) cand.push(['bing', '삥', this.ante]);
      else cand.push(['ddadang', '따당', this.cur * 2]);
      cand.push(['quarter', '쿼터', this.cur + part(1 / 4)]);
      cand.push(['half', '하프', this.cur + part(1 / 2)]);
      cand.push(['full', '풀', this.cur + part(1)]);
      cand.push(['allin', '올인', cap]);
      const seen = new Set();
      cand.forEach(([kind, label, level]) => {
        if (level >= cap) {
          kind = 'allin';
          label = '올인';
          level = cap;
        }
        if (level <= this.cur || seen.has(level)) return;
        seen.add(level);
        o.raises.push({ kind, label, level, add: level - p.bet });
      });
      return o;
    }

    act(id, a) {
      if (this.phase !== 'betting') return { error: '지금은 베팅 중이 아니에요' };
      const i = this.idx(id);
      if (i < 0 || i !== this.turn) return { error: '내 차례가 아니에요' };
      const p = this.players[i];
      const toCall = this.cur - p.bet;
      const money = (v) => v.toLocaleString('ko-KR');
      if (a.type === 'die') {
        p.folded = true;
        this.log(p.name + ': 다이');
      } else if (a.type === 'check') {
        if (toCall !== 0) return { error: '체크할 수 없어요' };
        p.acted = true;
        this.log(p.name + ': 체크');
      } else if (a.type === 'call') {
        if (toCall <= 0) return { error: '콜할 금액이 없어요' };
        const pay = Math.min(toCall, p.chips);
        p.chips -= pay;
        p.bet += pay;
        this.pot += pay;
        p.acted = true;
        this.log(p.name + ': 콜 ' + money(pay));
      } else if (a.type === 'raise') {
        const r = this.options(i).raises.find((x) => x.kind === a.kind);
        if (!r) return { error: '그 베팅은 할 수 없어요' };
        p.chips -= r.add;
        p.bet += r.add;
        this.pot += r.add;
        this.cur = r.level;
        this.players.forEach((q) => {
          q.acted = false;
        });
        p.acted = true;
        this.log(p.name + ': ' + r.label + ' ' + money(r.add));
      } else {
        return { error: '알 수 없는 행동' };
      }
      this._afterAction(i);
      return { ok: true };
    }

    _afterAction(i) {
      if (this.phase !== 'betting') return;
      const alive = this.alive();
      if (alive.length === 1) return this._winUncontested(alive[0]);
      if (!this._nextTurn(i)) this._showdown();
    }

    _winUncontested(i) {
      const p = this.players[i];
      const gain = this.pot;
      p.chips += gain;
      this.pot = 0;
      this.turn = -1;
      this.log(p.name + ' 승 (모두 다이) +' + gain.toLocaleString('ko-KR'));
      this.result = { uncontested: true, winners: [i], rematch: false, rule: '', gain, hands: [] };
      this._toResult();
    }

    _showdown() {
      this.turn = -1;
      const alive = this.alive();
      const entries = alive.map((i) => ({ seat: i, cards: this.players[i].cards }));
      const r = resolve(entries);
      const hands = r.ev.map((e) => ({ seat: e.seat, name: e.name }));
      if (r.rematch) {
        this.rematchSeats = r.winners.slice();
        const names = r.winners.map((i) => this.players[i].name).join(', ');
        this.log(r.rule + ' (' + names + ') · 판돈 ' + this.pot.toLocaleString('ko-KR') + ' 이월');
        this.result = { uncontested: false, winners: r.winners, rematch: true, rule: r.rule, gain: 0, hands };
      } else {
        const w = r.winners[0];
        const gain = this.pot;
        this.players[w].chips += gain;
        this.pot = 0;
        const hn = hands.find((h) => h.seat === w).name;
        this.log(this.players[w].name + ' 승 · ' + hn + ' +' + gain.toLocaleString('ko-KR'));
        this.result = { uncontested: false, winners: [w], rematch: false, rule: r.rule, gain, hands };
      }
      this._toResult();
    }

    _toResult() {
      this.phase = 'result';
      this.deadline = this.now() + NEXT_SECONDS * 1000;
      this.players.forEach((p) => {
        p.ready = !p.connected || p.out;
      });
      this._checkAllReady();
    }

    ready(id) {
      const i = this.idx(id);
      if (i < 0 || this.phase !== 'result') return;
      this.players[i].ready = true;
      this._checkAllReady();
    }
    _checkAllReady() {
      if (this.phase !== 'result') return;
      if (this.players.every((p) => p.ready || !p.connected || p.out)) this._nextRound();
    }
    _nextRound() {
      if (this.phase !== 'result') return;
      if (this.result && this.result.rematch) this._newRound(this.rematchSeats, this.pot);
      else this._newRound(null, 0);
    }

    _gameOver() {
      this.phase = 'gameover';
      this.turn = -1;
      const live = this.players.filter((p) => p.connected).sort((a, b) => b.chips - a.chips);
      const champ = live.length ? live[0] : null;
      // 이월되던 판돈이 남아 있으면 마지막 생존자(최다 칩)에게 준다.
      if (champ && this.pot > 0) {
        champ.chips += this.pot;
        this.pot = 0;
      }
      this.champion = champ ? champ.id : null;
      this.log(champ ? '게임 종료 — ' + champ.name + ' 우승!' : '게임 종료');
    }

    // 1초마다 호출: 제한 시간 처리
    tick() {
      const t = this.now();
      if (this.phase === 'betting' && this.turn >= 0 && t > this.deadline) {
        const p = this.players[this.turn];
        this.act(p.id, { type: this.options(this.turn).check ? 'check' : 'die' });
        return true;
      }
      if (this.phase === 'result' && t > this.deadline) {
        this._nextRound();
        return true;
      }
      return false;
    }

    // ----- 각 플레이어에게 보여줄 화면 데이터 (남의 패는 숨김) -----
    view(id) {
      const me = this.idx(id);
      const reveal = this.phase === 'result' && this.result && !this.result.uncontested;
      const t = this.now();
      return {
        phase: this.phase,
        round: this.round,
        ante: this.ante,
        startChips: this.startChips,
        pot: this.pot,
        cur: this.cur,
        turn: this.turn,
        you: me,
        timeLeft: this.phase === 'betting' || this.phase === 'result' ? Math.max(0, Math.ceil((this.deadline - t) / 1000)) : 0,
        rematch: !!(this.result && this.result.rematch),
        options: this.phase === 'betting' && me >= 0 && me === this.turn ? this.options(me) : null,
        result: this.result
          ? Object.assign({}, this.result, {
              hands: (this.result.hands || []).map((h) => Object.assign({}, h, { id: this.players[h.seat].id })),
            })
          : null,
        champion: this.champion || null,
        logs: this.logs.slice(-12),
        players: this.players.map((p, i) => {
          let cards = [];
          if (p.inRound) {
            const show = i === me || (reveal && !p.folded);
            cards = show ? p.cards : p.cards.map(() => null);
          }
          return {
            id: p.id,
            name: p.name,
            chips: p.chips,
            connected: p.connected,
            inRound: p.inRound,
            folded: p.folded,
            bet: p.bet,
            out: p.out,
            ready: p.ready,
            cards,
            hand: cards.length && cards[0] ? evaluate(cards[0], cards[1]).name : '',
          };
        }),
      };
    }
  }

  return { Table, evaluate, resolve, makeDeck, MAX_PLAYERS, TURN_SECONDS, NEXT_SECONDS, MONTH_NAMES };
});
