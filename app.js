/* Giraffe 75 — логика симулятора */
'use strict';
(() => {
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const rnd = (a, b) => a + Math.random() * (b - a);
const TEL = G.TEL, TM = G.TELMAP;
const DIFF_TIME = { 'Лёгкая': 150, 'Средняя': 210, 'Сложная': 270 };
const DIFF_PTS = { 'Лёгкая': 100, 'Средняя': 150, 'Сложная': 200 };
const DIFF_CLS = { 'Лёгкая': 'easy', 'Средняя': 'mid', 'Сложная': 'hard' };
const TILE_KEYS = [['gen_hz','ЧАСТОТА'],['dc_v','ШИНА 28 В'],['hyd_press','ДАВЛ. ГС'],['ant_rpm','АНТЕННА'],['twt_temp','ЛБВ t°'],['vswr','КСВ']];

/* ---------- состояние ---------- */
const store = { solved: {}, best: 0, fixed: 0, muted: true };
try { Object.assign(store, JSON.parse(localStorage.getItem('g75') || '{}')); } catch (e) {}
const save = () => { try { localStorage.setItem('g75', JSON.stringify(store)); } catch (e) {} };

const st = {
  mode: 'train', tab: 'radar', sys: 'pwr', fault: null, last: null, lastId: 0, ft: 0, timeLeft: 0,
  score: 0, streak: 0, wrong: 0, hints: 0, probed: {}, tried: {}, sel: null,
  restoring: 0, slowKeys: new Set(), busy: false, led: {}, toastT: 0, flickT: 0, alarmT: 0
};
const live = {}, liveS = {}, disp = {}, dispS = {};
TEL.forEach(t => { if (t.type === 'num') live[t.key] = t.nom; else liveS[t.key] = t.ok; });

const FX0 = { power: 1, gain: 1, noise: 0.025, clutter: 0, sweep: 'normal', rpm: 60, rpmLive: 60, rangeMax: 75, arc: false, flicker: 0, shake: 0, drop: 0 };
const fx = { ...FX0 };
const NUMFX = ['power', 'gain', 'noise', 'clutter', 'rpmLive', 'rangeMax', 'flicker', 'shake', 'drop'];

/* ---------- звук ---------- */
let AC = null;
function actx() {
  if (store.muted) return null;
  try { AC = AC || new (window.AudioContext || window.webkitAudioContext)(); if (AC.state === 'suspended') AC.resume(); } catch (e) { return null; }
  return AC;
}
function beep(freq, dur, type = 'sine', vol = 0.05, delay = 0) {
  const a = actx(); if (!a) return;
  const t = a.currentTime + delay, o = a.createOscillator(), g = a.createGain();
  o.type = type; o.frequency.value = freq;
  g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(vol, t + 0.01); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g); g.connect(a.destination); o.start(t); o.stop(t + dur + 0.02);
}
const sfx = {
  click: () => beep(1400, 0.04, 'square', 0.025),
  alarm: () => { beep(880, 0.14, 'square', 0.04); beep(660, 0.14, 'square', 0.04, 0.18); },
  wrong: () => { beep(160, 0.28, 'sawtooth', 0.05); },
  ok: () => { beep(660, 0.14, 'sine', 0.06); beep(880, 0.14, 'sine', 0.06, 0.14); beep(1320, 0.3, 'sine', 0.06, 0.28); },
  probe: () => { beep(2000, 0.05, 'sine', 0.03); beep(2400, 0.05, 'sine', 0.03, 0.07); }
};

/* ---------- утилиты ---------- */
const fmtNum = (t, v) => (t.dec ? v.toFixed(t.dec) : String(Math.round(v))).replace('.', ',');
const fmtTime = s => { s = Math.max(0, Math.ceil(s)); return String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0'); };
function stat(t, v) { // 'ok' | 'bad' для числового или строкового
  if (t.type === 'state') return v === t.ok ? 'ok' : 'bad';
  return v >= t.min - 1e-9 && v <= t.max + 1e-9 ? 'ok' : (Math.abs(v - t.nom) > (t.max - t.min) * 1.5 ? 'bad' : 'warn');
}
function toast(msg) {
  const el = $('#toast'); el.textContent = msg; el.hidden = false; el.classList.remove('show'); void el.offsetWidth; el.classList.add('show');
  clearTimeout(st.toastT); st.toastT = setTimeout(() => { el.hidden = true; }, 2600);
}

/* ---------- эффективные параметры неисправности ---------- */
function eff() {
  const f = st.fault;
  if (!f) return { tel: {}, fx: {}, banner: null };
  let tel = { ...f.tel }, fxx = { ...f.fx };
  if (f.after && st.ft >= f.after.t) { Object.assign(tel, f.after.tel || {}); Object.assign(fxx, f.after.fx || {}); }
  return { tel, fx: fxx, banner: fxx.banner || null };
}

/* ---------- запуск / завершение ---------- */
function startFault(id) {
  const f = G.FAULTS.find(x => x.id === id); if (!f) return;
  st.fault = f; st.last = f; st.lastId = id; st.ft = 0; st.wrong = 0; st.hints = 0;
  st.probed = {}; st.tried = {}; st.sel = null; st.restoring = 0; st.busy = false;
  st.slowKeys = new Set([...(f.slow || []), ...(f.slowT || [])]);
  st.timeLeft = st.mode === 'exam' ? DIFF_TIME[f.diff] : 0;
  Object.keys(st.led).forEach(k => delete st.led[k]);
  G.SYS.forEach(s => { st.led[s.id] = f.led[s.id] || 'ok'; });
  $('#feedback').hidden = true; $('#hintBox').hidden = true; $('#hintBox2').hidden = true;
  closeModal(); sfx.alarm(); st.alarmT = 0;
  renderAll();
}
function randomFault() {
  const pool = G.FAULTS.filter(f => f.id !== st.lastId);
  const unsolved = pool.filter(f => !store.solved[f.id]);
  const list = unsolved.length && Math.random() < 0.6 ? unsolved : pool;
  startFault(list[Math.floor(Math.random() * list.length)].id);
}
function restoreStation(ok) {
  st.fault = null; st.restoring = 5; st.timeLeft = 0;
  const order = G.SYS.map(s => s.id).filter(id => st.led[id] !== 'ok');
  order.forEach((id, i) => setTimeout(() => { st.led[id] = 'ok'; renderLeds(); sfx.click(); }, 250 + i * 260));
  G.SYS.forEach(s => { if (!order.includes(s.id)) st.led[s.id] = 'ok'; });
  renderAll();
}

/* ---------- действия ---------- */
function doProbe(compId, btn) {
  if (st.busy) return;
  const sysId = Object.keys(G.COMP).find(k => G.COMP[k].some(c => c.id === compId));
  btn.disabled = true; btn.classList.add('busy'); btn.textContent = 'ЗАМЕР…'; sfx.probe();
  setTimeout(() => { st.probed[compId] = true; renderComps(); }, 650);
}
function doRepair() {
  const f = st.fault; if (!f || !st.sel || st.busy) return;
  const act = G.ACTMAP[st.sel];
  if (act.id === f.fix) return success(f);
  st.wrong++; st.tried[act.id] = true;
  let msg = (f.wrong && f.wrong[act.id]) || act.why;
  let pen = '';
  if (st.mode === 'exam') { st.score = Math.max(0, st.score - 25); st.timeLeft = Math.max(0, st.timeLeft - 15); pen = ' Штраф: −25 очков и −15 с.'; }
  sfx.wrong();
  const fb = $('#feedback'); fb.hidden = false; fb.className = 'feedback bad';
  fb.innerHTML = `<b>✗ Не помогло: ${act.label}</b><p>${msg}${pen}</p><p class="muted">Неисправность осталась. Вернитесь к замерам и найдите первопричину.</p>`;
  st.sel = null; renderActs(); renderStats();
  fb.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}
function success(f) {
  st.busy = true;
  const clean = st.wrong === 0;
  let pts = 0, bonus = 0, sb = 0;
  if (st.mode === 'exam') {
    pts = DIFF_PTS[f.diff]; bonus = Math.floor(st.timeLeft / 3);
    sb = clean ? st.streak * 10 : 0;
    st.score += pts + bonus + sb;
    st.streak = clean ? st.streak + 1 : 0;
    store.best = Math.max(store.best, st.score);
  }
  store.solved[f.id] = true; store.fixed++; save();
  sfx.ok();
  const timeUsed = st.mode === 'exam' ? DIFF_TIME[f.diff] - st.timeLeft : null;
  const wrongN = st.wrong, hints = st.hints, mode = st.mode;
  $('#feedback').hidden = true;
  restoreStation(true);
  setTimeout(() => {
    const rows = mode === 'exam'
      ? `<div class="rows"><div><span>Базовые очки</span><b>+${pts}</b></div><div><span>Бонус за время</span><b>+${bonus}</b></div><div><span>Серия без ошибок</span><b>+${sb}</b></div><div><span>Ошибочных ремонтов</span><b>${wrongN}</b></div><div class="tot"><span>Итого очков</span><b>${st.score}</b></div></div>`
      : `<div class="rows"><div><span>Ошибочных ремонтов</span><b>${wrongN}</b></div><div><span>Подсказок</span><b>${hints}</b></div></div>`;
    openModal(`<div class="m-ok"><i class="led ok big"></i><h2>Неисправность устранена</h2></div>
      <p class="m-t"><b>${f.code}</b> · ${f.title}</p>${rows}
      <h4>Что произошло</h4><p>${f.expl}</p>
      <div class="btn-row"><button class="btn primary big" data-a="next">Следующая поломка</button><button class="btn" data-a="scen">К сценариям</button><button class="btn" data-a="close">Закрыть</button></div>`);
    st.busy = false;
  }, 1700);
}
function timeout(f) {
  st.busy = true; st.streak = 0; sfx.wrong();
  const act = G.ACTMAP[f.fix], comp = Object.values(G.COMP).flat().find(c => c.id === f.comp);
  restoreStation(false);
  setTimeout(() => {
    openModal(`<div class="m-ok"><i class="led fault big"></i><h2>Время вышло</h2></div>
      <p class="m-t"><b>${f.code}</b> · ${f.title}</p>
      <h4>Где была причина</h4><p>Узел: <b>${comp.name}</b>.<br>Правильное действие: <b>${act.label}</b>.</p>
      <h4>Разбор</h4><p>${f.expl}</p>
      <div class="btn-row"><button class="btn primary big" data-a="retry">Ещё раз</button><button class="btn" data-a="close">Закрыть</button></div>`);
    st.busy = false;
  }, 900);
}
function doHint() {
  const f = st.fault;
  if (!f) return toast('Сначала запустите поломку');
  if (st.mode === 'exam') return toast('В режиме «Тревога» подсказки недоступны');
  st.hints = Math.min(3, st.hints + 1);
  renderHint(); sfx.click();
}
function hintText() {
  const f = st.fault; if (!f || !st.hints) return '';
  const sys = G.SYS.find(s => s.id === f.sys);
  const comp = G.COMP[f.sys].find(c => c.id === f.comp);
  const act = G.ACTMAP[f.fix];
  const lines = [`<b>Подсказка 1/3.</b> Неисправность в подсистеме «${sys.name}».`];
  if (st.hints > 1) lines.push(`<b>Подсказка 2/3.</b> Замерьте узел «${comp.name}».`);
  if (st.hints > 2) lines.push(`<b>Подсказка 3/3.</b> Нужное действие: «${act.label}».`);
  return lines.join('<br>');
}

/* ---------- рендер ---------- */
function renderHint() {
  const t = hintText();
  ['#hintBox', '#hintBox2'].forEach(s => { const el = $(s); el.hidden = !t; el.innerHTML = t; });
}
function renderLeds() {
  $('#lamps').innerHTML = G.SYS.map(s => `<div class="lamp"><i class="led ${st.led[s.id] || 'ok'}"></i><span>${s.short}</span></div>`).join('');
  $$('#sysgrid .sysbtn').forEach(b => { const led = $('.led', b); led.className = 'led ' + (st.led[b.dataset.sys] || 'ok'); });
  const l = $('#sysLed'); if (l) l.className = 'led ' + (st.led[st.sys] || 'ok');
}
function renderStats() {
  const ex = st.mode === 'exam';
  $('#stScore').textContent = ex ? st.score : '—';
  $('#stStreak').textContent = ex ? st.streak : '—';
  $('#hiScore').textContent = store.best;
  tickTimerText();
}
function tickTimerText() {
  const ex = st.mode === 'exam';
  const txt = ex ? (st.fault ? fmtTime(st.timeLeft) : '--:--') : '∞';
  ['#stTimer', '#stripTimer'].forEach(s => { const el = $(s); el.textContent = txt; el.classList.toggle('low', ex && !!st.fault && st.timeLeft < 30); });
}
function renderBite() {
  const f = st.fault;
  const led = f ? (Object.values(st.led).includes('fault') ? 'fault' : 'warn') : 'ok';
  $('#biteLed').className = 'led ' + led + (f ? ' blink' : '');
  $('#stripLed').className = 'led ' + led + (f ? ' blink' : '');
  $('#biteCode').textContent = f ? 'BITE · ' + f.code : 'BITE · ОШИБОК НЕТ';
  $('#stripCode').textContent = $('#biteCode').textContent;
  $('#biteTitle').textContent = f ? f.codeText : (st.restoring > 0 ? 'Система восстановлена' : 'Станция исправна');
  $('#stripTitle').textContent = $('#biteTitle').textContent;
  $('#biteSym').innerHTML = f ? '<b>Жалоба оператора:</b> ' + f.symptom : 'Нажмите «Случайная поломка» или выберите сценарий во вкладке «Сценарии».';
  const d = $('#biteDiff'); d.hidden = !f;
  if (f) { d.textContent = f.diff; d.className = 'pill ' + DIFF_CLS[f.diff]; }
  $('#btnHint').disabled = st.mode === 'exam'; $('#btnHint2').disabled = st.mode === 'exam';
  $('#btnHint').textContent = st.mode === 'exam' ? 'Без подсказок' : 'Подсказка'; $('#btnHint2').textContent = $('#btnHint').textContent;
  $$('#modeSeg button').forEach(b => b.classList.toggle('on', b.dataset.mode === st.mode));
  $('#scenMode').textContent = st.mode === 'exam' ? 'Тревога' : 'Обучение';
  renderHint();
}
function renderTiles() {
  const el = $('#tiles');
  if (!el.children.length) el.innerHTML = TILE_KEYS.map(([k, n]) => `<div class="tile" data-tk="${k}"><small>${n}</small><b></b><i></i></div>`).join('');
  $$('.tile', el).forEach(tl => {
    const k = tl.dataset.tk, t = TM[k], v = t.type === 'num' ? disp[k] : dispS[k];
    const s = stat(t, v);
    tl.className = 'tile ' + s;
    $('b', tl).innerHTML = (t.type === 'num' ? fmtNum(t, v) : v) + (t.unit ? `<em>${t.unit}</em>` : '');
  });
}
function renderSysGrid() {
  $('#sysgrid').innerHTML = G.SYS.map(s => `<button class="sysbtn${st.sys === s.id ? ' on' : ''}" data-sys="${s.id}"><i class="led ${st.led[s.id] || 'ok'}"></i><span class="ico">${s.icon}</span><span class="nm">${s.short}</span></button>`).join('');
}
function mastSvg() {
  return `<svg class="mast" viewBox="0 0 220 120" aria-label="Схема мачты"><rect x="8" y="98" width="204" height="2" fill="#3a4229"/>
  <rect x="26" y="78" width="130" height="18" rx="3" fill="#2b3320" stroke="#4d5a36"/><rect x="156" y="84" width="34" height="12" rx="3" fill="#2b3320" stroke="#4d5a36"/>
  <circle cx="52" cy="99" r="7" fill="#14170f" stroke="#6b7a4b"/><circle cx="130" cy="99" r="7" fill="#14170f" stroke="#6b7a4b"/><circle cx="176" cy="99" r="7" fill="#14170f" stroke="#6b7a4b"/>
  <line id="mastLine" x1="90" y1="78" x2="90" y2="18" stroke="#ffb000" stroke-width="4" stroke-linecap="round"/>
  <g id="mastAnt"><rect x="66" y="12" width="48" height="7" rx="2" fill="#5dff7a" opacity=".85"/></g>
  <text id="mastTxt" x="124" y="40" fill="#ffb000" font-size="13" font-family="ui-monospace,Menlo,monospace">13,0 м</text></svg>`;
}
function renderSys() {
  const s = G.SYS.find(x => x.id === st.sys);
  $('#sysName').textContent = s.name;
  $('#sysExtra').innerHTML = st.sys === 'hyd' ? mastSvg() : '';
  renderLeds(); renderComps(); renderActs();
}
function probeRows(c) {
  return c.keys.map(k => {
    const t = TM[k], rng = t.type === 'num' ? `норма ${fmtNum(t, t.min)}–${fmtNum(t, t.max)} ${t.unit}` : `норма: ${t.ok}`;
    return `<div class="prow" data-row="${k}"><span class="pl">${t.label}<small>${rng}</small></span><span class="pv"><b data-k="${k}">—</b><em>${t.unit}</em></span><span class="pb"></span></div>`;
  }).join('');
}
function clueFor(c) {
  const f = st.fault;
  if (f && f.clues && f.clues[c.id]) return f.clues[c.id];
  const bad = c.keys.some(k => stat(TM[k], TM[k].type === 'num' ? disp[k] : dispS[k]) !== 'ok');
  return bad ? 'Параметры вне допуска, но это следствие другой неисправности. Ищите первопричину в других узлах.' : 'Отклонений не обнаружено: узел исправен.';
}
function renderComps() {
  const list = G.COMP[st.sys];
  $('#comps').innerHTML = list.map(c => {
    const p = st.probed[c.id];
    return `<div class="comp${p ? ' open' : ''}" data-c="${c.id}">
      <div class="comp-h"><div><b>${c.name}</b><small>${c.sub}</small></div>
      <button class="btn small probe" data-probe="${c.id}">${p ? 'Замерить ещё' : 'Замерить / прозвонить'}</button></div>
      ${p ? `<div class="probe"><div class="mm"><span class="mm-h">ЦИФРОВОЙ МУЛЬТИМЕТР · ТЕСТЕР</span>${probeRows(c)}</div><p class="clue">${clueFor(c)}</p></div>` : ''}
    </div>`;
  }).join('');
  updateProbeValues();
}
function updateProbeValues() {
  $$('[data-k]').forEach(el => {
    const k = el.dataset.k, t = TM[k]; if (!t) return;
    const v = t.type === 'num' ? disp[k] : dispS[k];
    el.textContent = t.type === 'num' ? fmtNum(t, v) : v;
    const row = el.closest('.prow'); if (!row) return;
    const s = stat(t, v);
    row.className = 'prow ' + s;
    $('.pb', row).textContent = s === 'ok' ? 'НОРМА' : s === 'warn' ? 'ОТКЛ.' : 'ВНЕ ДОПУСКА';
  });
  // мачта
  const ml = $('#mastLine');
  if (ml) {
    const h = disp.mast_h, y = 78 - (h / 13) * 60;
    ml.setAttribute('y2', y.toFixed(1));
    $('#mastAnt rect').setAttribute('y', (y - 6).toFixed(1));
    const tx = $('#mastTxt'); tx.textContent = fmtNum(TM.mast_h, h) + ' м'; tx.setAttribute('y', Math.max(24, y + 22));
    ml.setAttribute('stroke', stat(TM.mast_h, h) === 'ok' ? '#ffb000' : '#ff4a3a');
  }
}
function renderActs() {
  const list = G.ACT.filter(a => a.sys === st.sys);
  $('#acts').innerHTML = list.map(a => `<button class="act${st.sel === a.id ? ' on' : ''}${st.tried[a.id] ? ' tried' : ''}" data-act="${a.id}"><i></i><span>${a.label}</span>${st.tried[a.id] ? '<em>✗ не помогло</em>' : ''}</button>`).join('');
  const b = $('#btnRepair'); b.disabled = !st.sel || !st.fault;
  b.textContent = !st.fault ? 'Станция исправна' : st.sel ? 'Выполнить ремонт' : 'Выберите действие';
}
function renderScen() {
  $('#scen').innerHTML = G.FAULTS.map(f => {
    const sys = G.SYS.find(s => s.id === f.sys);
    return `<button class="scard${st.fault && st.fault.id === f.id ? ' on' : ''}" data-f="${f.id}">
      <span class="num">${String(f.id).padStart(2, '0')}</span>
      <span class="sc-b"><b>${f.title}</b><small>${f.code} · ${sys.short}</small></span>
      <span class="sc-r"><span class="pill ${DIFF_CLS[f.diff]}">${f.diff}</span>${store.solved[f.id] ? '<i class="done">✓</i>' : ''}</span></button>`;
  }).join('');
}
function renderRef() {
  $('#specTable').innerHTML = G.REF_SPECS.map(([a, b]) => `<tr><th>${a}</th><td>${b}</td></tr>`).join('');
  $('#refParams').innerHTML = G.SYS.map(s => `<details><summary>${s.name}</summary><table class="spec">${TEL.filter(t => t.sys === s.id).map(t => `<tr><th>${t.label}</th><td>${t.type === 'num' ? `${fmtNum(t, t.nom)} ${t.unit} <small>(${fmtNum(t, t.min)}–${fmtNum(t, t.max)})</small>` : t.ok}</td></tr>`).join('')}</table></details>`).join('');
  $('#gloss').innerHTML = G.GLOSSARY.map(([a, b]) => `<dt>${a}</dt><dd>${b}</dd>`).join('');
  const n = Object.keys(store.solved).length;
  $('#progress').textContent = `Решено сценариев: ${n} из ${G.FAULTS.length}. Всего ремонтов: ${store.fixed}. Рекорд в режиме «Тревога»: ${store.best}.`;
}
function renderBanner() {
  const b = $('#banner'), e = eff();
  let ban = e.banner;
  if (!st.fault && st.restoring > 0) ban = { text: 'СИСТЕМА ВОССТАНОВЛЕНА', kind: 'green' };
  if (ban) { b.hidden = false; b.textContent = ban.text; b.className = 'banner ' + ban.kind; }
  else b.hidden = true;
}
function renderSound() {
  $('#soundLed').className = 'led ' + (store.muted ? 'off' : 'ok');
  $('#soundTxt').textContent = store.muted ? 'ЗВУК ВЫКЛ' : 'ЗВУК ВКЛ';
  $('#btnSound').setAttribute('aria-pressed', String(!store.muted));
}
function renderAll() {
  renderBite(); renderStats(); renderSysGrid(); renderLeds(); renderSys(); renderScen(); renderRef(); renderBanner(); renderTiles();
}

/* ---------- модалка ---------- */
function openModal(html) { $('#sheet').innerHTML = html; $('#modal').hidden = false; $('#sheet').scrollTop = 0; }
function closeModal() { $('#modal').hidden = true; }
function setTab(t) {
  st.tab = t;
  $$('.tab').forEach(s => s.classList.toggle('active', s.id === 'tab-' + t));
  $$('#tabbar button').forEach(b => b.classList.toggle('on', b.dataset.tab === t));
  window.scrollTo(0, 0);
  if (t === 'diag') { renderComps(); }
}
function setMode(m) {
  if (st.mode === m) return;
  st.mode = m; st.score = 0; st.streak = 0;
  sfx.click();
  if (st.fault) startFault(st.fault.id); else renderAll();
}

/* ---------- физика телеметрии ---------- */
function stepTelemetry(dt) {
  const e = eff(), f = st.fault;
  if (st.restoring > 0) st.restoring -= dt;
  for (const t of TEL) {
    const k = t.key;
    if (t.type === 'num') {
      let tgt = t.nom;
      if (f && e.tel[k] !== undefined) tgt = e.tel[k];
      const slow = st.slowKeys.has(k);
      const rate = slow ? (f ? 0.09 : 0.6) : (f ? 2.4 : 1.6);
      live[k] += (tgt - live[k]) * (1 - Math.exp(-rate * dt));
      let v = live[k];
      // мерцающие параметры
      if (f && f.flick && f.flick[k]) {
        if (st.flickT <= 0) { st.flick = st.flick || {}; st.flick[k] = Math.random() < 0.45 ? 1 : 0; }
        const [a, b] = f.flick[k]; v = (st.flick && st.flick[k]) ? b : a;
        if (k === 'conn_res' || k === 'video_lvl') v = Math.max(0, v + rnd(-0.02, 0.02));
      }
      // шум измерения
      const amp = (f && f.jit && f.jit[k] !== undefined) ? f.jit[k] : (t.max - t.min) * 0.004;
      if (Math.abs(live[k] - t.nom) < 1e-6 && !(f && f.jit && f.jit[k])) v += rnd(-amp, amp);
      else v += rnd(-amp, amp) * (f && f.jit && f.jit[k] ? 1 : 0.4);
      if (v < 0) v = 0;
      disp[k] = v;
    } else {
      dispS[k] = (f && e.tel[k] !== undefined) ? e.tel[k] : t.ok;
    }
  }
  if (st.flickT <= 0) st.flickT = rnd(0.35, 0.9); else st.flickT -= dt;
  // эффекты ИКО
  const target = { ...FX0, ...(f ? e.fx : {}) };
  const rr = 1 - Math.exp(-3 * dt);
  fx.rpm = target.rpm;
  for (const k of NUMFX) {
    const tv = k === 'rpmLive' ? (target.sweep === 'stop' ? 0 : target.rpm) : target[k];
    const rate = (k === 'power') ? (tv > fx.power ? rr : 1 - Math.exp(-6 * dt)) : rr;
    fx[k] += (tv - fx[k]) * rate;
  }
  fx.sweep = target.sweep; fx.arc = !!target.arc;
  if (st.fault && st.fault.id === 6) fx.rpmLive = disp.ant_rpm; // обороты привязаны к частоте
  if (target.sweep === 'stop') fx.rpmLive = 0;
  // сбой 12: перерывы связи включает сам радар по fx.drop
}

/* ---------- главный цикл ---------- */
let last = performance.now(), acc = 0, secAcc = 0;
function loop(now) {
  const dt = Math.min(0.1, (now - last) / 1000); last = now;
  if (st.fault && !st.busy) {
    st.ft += dt;
    if (st.mode === 'exam') {
      st.timeLeft -= dt;
      if (st.timeLeft <= 0) { const f = st.fault; st.timeLeft = 0; timeout(f); }
    }
    if (!store.muted) { st.alarmT -= dt; if (st.alarmT <= 0) { sfx.alarm(); st.alarmT = 4; } }
  }
  stepTelemetry(dt);
  if (st.tab === 'radar') Radar.frame(dt, fx);
  else Radar.frame(dt, fx); // держим развёртку живой, чтобы картинка была актуальной
  acc += dt; secAcc += dt;
  if (acc > 0.2) { acc = 0; renderTiles(); updateProbeValues(); renderBanner(); tickTimerText(); }
  requestAnimationFrame(loop);
}

/* ---------- события ---------- */
document.addEventListener('click', e => {
  const t = e.target.closest('button'); if (!t) return;
  if (t.dataset.tab) { sfx.click(); setTab(t.dataset.tab); return; }
  if (t.dataset.mode) { setMode(t.dataset.mode); return; }
  if (t.dataset.sys) { st.sys = t.dataset.sys; st.sel = null; $('#feedback').hidden = true; sfx.click(); renderSysGrid(); renderSys(); return; }
  if (t.dataset.probe) { doProbe(t.dataset.probe, t); return; }
  if (t.dataset.act) { st.sel = st.sel === t.dataset.act ? null : t.dataset.act; sfx.click(); renderActs(); return; }
  if (t.dataset.f) { startFault(+t.dataset.f); setTab('radar'); return; }
  if (t.dataset.a) {
    const a = t.dataset.a;
    if (a === 'next') { closeModal(); randomFault(); setTab('radar'); }
    else if (a === 'retry') { closeModal(); startFault(st.lastId); setTab('radar'); }
    else if (a === 'scen') { closeModal(); setTab('scen'); }
    else if (a === 'close') closeModal();
    else if (a === 'start-train' || a === 'start-exam') { st.mode = a === 'start-exam' ? 'exam' : 'train'; closeModal(); randomFault(); setTab('radar'); }
    else if (a === 'free') { closeModal(); renderAll(); }
    return;
  }
  switch (t.id) {
    case 'btnRandom': case 'btnRandom2': sfx.click(); randomFault(); setTab('radar'); break;
    case 'btnToDiag': sfx.click(); setTab('diag'); break;
    case 'btnHint': case 'btnHint2': doHint(); break;
    case 'btnRepair': doRepair(); break;
    case 'btnSound': store.muted = !store.muted; save(); renderSound(); if (!store.muted) { actx(); sfx.click(); } break;
    case 'btnReset': store.solved = {}; store.best = 0; store.fixed = 0; save(); renderScen(); renderRef(); renderStats(); toast('Прогресс сброшен'); break;
  }
});
$('#modal').addEventListener('click', e => { if (e.target.id === 'modal') closeModal(); });

/* ---------- старт ---------- */
function intro() {
  openModal(`<div class="m-intro"><svg class="logo big" viewBox="0 0 32 32"><circle cx="16" cy="16" r="12" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="16" cy="16" r="6" fill="none" stroke="currentColor" stroke-width="1" opacity=".6"/><path d="M16 16 L26 8" stroke="#ffb000" stroke-width="2.5" stroke-linecap="round"/></svg>
    <h2>Giraffe 75 · Тренажёр неисправностей</h2>
    <p class="muted">Найдите неисправность по коду BITE, замерьте узлы и выполните точный ремонт. РЛС С-диапазона, мачта 13 м, ЛБВ, MTI.</p></div>
    <div class="how"><div><b>1</b> Смотрите ИКО и код BITE</div><div><b>2</b> Замеряйте узлы в «Диагностике»</div><div><b>3</b> Выберите ремонт и подтвердите</div></div>
    <div class="btn-row"><button class="btn primary big" data-a="start-train"><span>Обучение</span><small>подсказки, без штрафов</small></button><button class="btn danger big" data-a="start-exam"><span>Тревога</span><small>таймер, очки, штрафы</small></button><button class="btn" data-a="free">Просто осмотреться</button></div>`);
}
function init() {
  for (const t of TEL) { if (t.type === 'num') disp[t.key] = t.nom; else dispS[t.key] = t.ok; }
  Radar.init($('#ppi'));
  renderSound(); renderAll(); renderRef();
  const q = new URLSearchParams(location.search);
  if (q.get('mode') === 'exam') st.mode = 'exam';
  if (q.get('tab')) setTab(q.get('tab'));
  if (q.get('fault')) { startFault(+q.get('fault')); renderAll(); }
  else if (!q.get('nointro')) intro();
  requestAnimationFrame(loop);
  window.__g75 = { st, startFault, setTab, fx, live, disp };
}
window.addEventListener('error', e => { console.error('G75 error', e.message); });
init();
})();
