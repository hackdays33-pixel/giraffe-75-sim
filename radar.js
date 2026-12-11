/* ИКО (PPI) — Canvas. Люминофорный буфер + развёртка 60 об/мин. */
'use strict';
const Radar = (() => {
  let cv, ctx, buf, bctx, grid, gctx, W = 0, H = 0, R = 0, cx = 0, cy = 0, dpr = 1;
  let ang = 0, jumpT = 0, jumpErr = 0, dropT = 0, dropOn = false, time = 0, pwrDark = 0;
  const targets = [];
  const clutter = [];            // clutter[deg] = [{r,s,a}]
  const KM_MAX = 78;
  const rnd = (a, b) => a + Math.random() * (b - a);
  const TS = 11;                 // ускорение времени для движения целей

  function mkTarget(type, inside) {
    const spec = {
      air:  { v: 780, rcs: 1.0, sz: 3.4 },
      heli: { v: 190, rcs: 0.72, sz: 3 },
      uav:  { v: 95,  rcs: 0.45, sz: 2.5 }
    }[type];
    const t = { type, rcs: spec.rcs, sz: spec.sz, v: spec.v * rnd(0.85, 1.2) / 3600 };
    spawn(t, inside);
    return t;
  }
  function spawn(t, inside) {
    const az = rnd(0, 360), r = inside ? rnd(10, 70) : 76;
    t.x = Math.sin(az * Math.PI / 180) * r;
    t.y = Math.cos(az * Math.PI / 180) * r;
    const toC = Math.atan2(-t.x, -t.y);           // направление к центру
    t.h = toC + rnd(-0.9, 0.9);
  }
  function genClutter() {
    for (let d = 0; d < 360; d++) {
      const list = [];
      const base = 0.55 + 0.45 * Math.sin(d * 0.07) * Math.sin(d * 0.023 + 1);
      const n = 6 + Math.floor(Math.max(0, base) * 26);
      for (let i = 0; i < n; i++) {
        const r = Math.pow(Math.random(), 1.4) * 0.62 + 0.02;       // доля радиуса
        list.push({ r, s: rnd(1.5, 4.5), a: rnd(0.35, 1) * (1 - r * 0.7) });
      }
      clutter.push(list);
    }
  }

  function init(canvas) {
    cv = canvas; ctx = cv.getContext('2d');
    buf = document.createElement('canvas'); bctx = buf.getContext('2d');
    grid = document.createElement('canvas'); gctx = grid.getContext('2d');
    genClutter();
    for (let i = 0; i < 3; i++) targets.push(mkTarget('air', true));
    for (let i = 0; i < 2; i++) targets.push(mkTarget('heli', true));
    for (let i = 0; i < 3; i++) targets.push(mkTarget('uav', true));
    resize();
    new ResizeObserver(resize).observe(cv.parentElement);
  }

  function resize() {
    const size = Math.max(160, Math.floor(cv.parentElement.clientWidth));
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    W = H = Math.floor(size * dpr);
    cv.width = buf.width = grid.width = W;
    cv.height = buf.height = grid.height = H;
    cv.style.width = cv.style.height = size + 'px';
    cx = W / 2; cy = H / 2; R = W / 2 - 14 * dpr;
    bctx.fillStyle = '#030c06'; bctx.fillRect(0, 0, W, H);
    drawGrid();
  }

  function drawGrid() {
    gctx.clearRect(0, 0, W, H);
    gctx.lineWidth = Math.max(1, dpr * 0.8);
    gctx.strokeStyle = 'rgba(93,255,122,0.28)';
    gctx.fillStyle = 'rgba(150,255,170,0.75)';
    gctx.font = `${Math.round(10 * dpr)}px ui-monospace, Menlo, Consolas, monospace`;
    gctx.textAlign = 'center'; gctx.textBaseline = 'middle';
    // кольца дальности 25/50/75 км
    [25, 50, 75].forEach(km => {
      const r = R * km / 75;
      gctx.beginPath(); gctx.arc(cx, cy, r, 0, Math.PI * 2); gctx.stroke();
      gctx.fillText(km + ' км', cx + r * 0.7071 + 2 * dpr, cy - r * 0.7071 - 7 * dpr + 8 * dpr * 0);
    });
    // риски азимута
    for (let a = 0; a < 360; a += 5) {
      const big = a % 30 === 0, mid = a % 10 === 0;
      const len = big ? 11 : mid ? 7 : 4;
      const rad = (a - 90) * Math.PI / 180;
      gctx.beginPath();
      gctx.moveTo(cx + Math.cos(rad) * R, cy + Math.sin(rad) * R);
      gctx.lineTo(cx + Math.cos(rad) * (R - len * dpr), cy + Math.sin(rad) * (R - len * dpr));
      gctx.stroke();
      if (big) {
        gctx.fillText(String(a).padStart(3, '0'),
          cx + Math.cos(rad) * (R + 0 * dpr) * 1 - (Math.cos(rad)) * 22 * dpr,
          cy + Math.sin(rad) * (R) - (Math.sin(rad)) * 22 * dpr);
      }
    }
    // радиальные линии каждые 30°
    gctx.strokeStyle = 'rgba(93,255,122,0.12)';
    for (let a = 0; a < 180; a += 30) {
      const rad = (a - 90) * Math.PI / 180;
      gctx.beginPath();
      gctx.moveTo(cx - Math.cos(rad) * R, cy - Math.sin(rad) * R);
      gctx.lineTo(cx + Math.cos(rad) * R, cy + Math.sin(rad) * R);
      gctx.stroke();
    }
    // центр
    gctx.strokeStyle = 'rgba(255,176,0,0.9)';
    gctx.beginPath(); gctx.arc(cx, cy, 3 * dpr, 0, Math.PI * 2); gctx.stroke();
  }

  const pol = (azDeg, rFrac) => {
    const rad = (azDeg - 90) * Math.PI / 180;
    return [cx + Math.cos(rad) * rFrac * R, cy + Math.sin(rad) * rFrac * R];
  };

  function paintWedge(a0, a1, fx, mode) {
    const wedge = Math.max(0.5, a1 - a0);
    // шум
    if (fx.noise > 0.01) {
      const n = Math.floor(fx.noise * wedge * 16 + Math.random());
      for (let i = 0; i < n; i++) {
        const [x, y] = pol(rnd(a0, a1), Math.sqrt(Math.random()));
        const al = rnd(0.15, 0.85) * (0.4 + fx.noise * 0.6);
        bctx.fillStyle = `rgba(110,255,130,${al})`;
        const s = dpr * rnd(1, 2.6);
        bctx.fillRect(x, y, s, s);
      }
    }
    // засветки от местных предметов (MTI подавляет — остатки едва видны)
    const cl = Math.max(fx.clutter, 0.045);
    for (let d = Math.floor(a0); d <= Math.floor(a1); d++) {
      const list = clutter[((d % 360) + 360) % 360];
      for (let i = 0; i < list.length; i++) {
        const c = list[i], al = c.a * cl;
        if (al < 0.05) continue;
        const [x, y] = pol(d + Math.random(), c.r + rnd(-0.01, 0.01));
        bctx.fillStyle = `rgba(80,${200 + (al * 50) | 0},100,${Math.min(0.9, al)})`;
        const s = c.s * dpr * (0.7 + fx.clutter * 0.8);
        bctx.fillRect(x - s / 2, y - s / 2, s, s * 0.8);
      }
    }
    // цели
    if (fx.gain > 0.01) {
      for (const t of targets) {
        const rkm = Math.hypot(t.x, t.y);
        if (rkm > fx.rangeMax) continue;
        let az = Math.atan2(t.x, t.y) * 180 / Math.PI; if (az < 0) az += 360;
        const rel = ((az - a0) % 360 + 360) % 360;
        if (mode === 'stop') { if (Math.min(rel, 360 - rel) > 2) continue; }
        else if (rel > wedge + 0.5) continue;
        const strength = Math.min(1, fx.gain * t.rcs * (1.15 - (rkm / fx.rangeMax) * 0.55) * rnd(0.85, 1.1));
        if (strength < 0.06) continue;
        let paz = az + (fx.shake ? rnd(-fx.shake, fx.shake) * 0.6 : 0);
        if (mode === 'jump') paz += jumpErr;
        const [x, y] = pol(paz, rkm / 75);
        const s = t.sz * dpr * (0.8 + strength * 0.5);
        bctx.fillStyle = `rgba(190,255,200,${Math.min(1, strength + 0.15)})`;
        bctx.beginPath();
        if (t.type === 'air') { bctx.moveTo(x, y - s); bctx.lineTo(x + s, y); bctx.lineTo(x, y + s); bctx.lineTo(x - s, y); bctx.closePath(); }
        else if (t.type === 'heli') { bctx.rect(x - s, y - s, s * 2, s * 2); }
        else { bctx.arc(x, y, s, 0, Math.PI * 2); }
        bctx.fill();
        bctx.fillStyle = `rgba(80,255,120,${strength * 0.5})`;
        bctx.fillRect(x - s * 1.8, y - s * 1.8, s * 3.6, s * 3.6);
      }
    }
    // дуговой разряд в волноводе
    if (fx.arc && Math.random() < 0.06) {
      const az = rnd(0, 360);
      const [x1, y1] = pol(az, rnd(0.05, 0.3));
      const [x2, y2] = pol(az + rnd(-2, 2), rnd(0.5, 1));
      bctx.strokeStyle = 'rgba(210,255,215,0.8)'; bctx.lineWidth = dpr * 1.2;
      bctx.beginPath(); bctx.moveTo(x1, y1); bctx.lineTo(x2, y2); bctx.stroke();
    }
  }

  function frame(dt, fx, tracking) {
    time += dt;
    // движение целей
    for (const t of targets) {
      t.x += Math.sin(t.h) * t.v * dt * TS;
      t.y += Math.cos(t.h) * t.v * dt * TS;
      if (Math.hypot(t.x, t.y) > KM_MAX) spawn(t, false);
    }
    const on = fx.power > 0.5;
    // затухание люминофора
    const tau = on ? 0.95 : 0.12;
    bctx.globalCompositeOperation = 'source-over';
    bctx.fillStyle = `rgba(3,12,6,${1 - Math.exp(-dt / tau)})`;
    bctx.fillRect(0, 0, W, H);

    // перерывы связи (BUS)
    let blank = false;
    if (fx.drop > 0) {
      dropT -= dt;
      if (dropT <= 0) { dropOn = !dropOn; dropT = dropOn ? rnd(0.5, 1.5) : rnd(0.9, 2.4); }
      blank = dropOn;
    } else { dropOn = false; }

    // развёртка
    let a0 = ang, a1 = ang;
    if (on) {
      const mode = fx.sweep;
      if (mode === 'normal') {
        a1 = ang + 6 * fx.rpmLive * dt; ang = a1;
      } else if (mode === 'stop') {
        a0 = ang - 0.6; a1 = ang + 0.6;
      } else if (mode === 'jump') {
        jumpT -= dt;
        if (jumpT <= 0) { ang += rnd(-90, 150); jumpT = rnd(0.28, 0.85); jumpErr = rnd(-35, 35); }
        a0 = ang; a1 = ang + 3;
      }
      if (a1 - a0 > 40) a0 = a1 - 40;
      if (!blank) paintWedge(a0, a1, fx, mode);
    }
    ang = ((ang % 360) + 360) % 360;

    // композиция
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = '#020805'; ctx.fillRect(0, 0, W, H);
    ctx.beginPath(); ctx.arc(cx, cy, R + 4 * dpr, 0, Math.PI * 2); ctx.clip();
    let ox = 0, oy = 0;
    if (fx.shake > 0.1 && on) { ox = rnd(-fx.shake, fx.shake) * dpr; oy = rnd(-fx.shake, fx.shake) * dpr * 0.6; }
    let alpha = 1;
    if (fx.flicker > 0) alpha = Math.max(0.15, 1 - Math.random() * fx.flicker * (Math.random() < 0.55 ? 1.4 : 0.15));
    ctx.globalAlpha = alpha * Math.min(1, fx.power);
    ctx.drawImage(buf, ox, oy);
    ctx.globalAlpha = 1;
    // луч + послесвечение
    if (on && !blank) {
      const rad = (ang - 90) * Math.PI / 180;
      if (ctx.createConicGradient) {
        const g = ctx.createConicGradient(rad - 0.55, cx, cy);
        const f = 0.55 / (Math.PI * 2);
        g.addColorStop(0, 'rgba(93,255,122,0)');
        g.addColorStop(f, `rgba(93,255,122,${0.32 * alpha})`);
        g.addColorStop(f + 0.001, 'rgba(93,255,122,0)');
        g.addColorStop(1, 'rgba(93,255,122,0)');
        ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
      }
      ctx.strokeStyle = `rgba(200,255,210,${0.85 * alpha})`; ctx.lineWidth = Math.max(1.2, dpr * 1.3);
      ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(cx + Math.cos(rad) * R, cy + Math.sin(rad) * R); ctx.stroke();
    }
    // сетка поверх
    ctx.globalAlpha = Math.min(1, fx.power) * (blank ? 0.35 : 1);
    ctx.drawImage(grid, 0, 0);
    ctx.globalAlpha = 1;
    // помехи при пропадании
    if (blank) {
      for (let i = 0; i < 9; i++) {
        const y = rnd(0, H), h = rnd(2, 14) * dpr;
        ctx.fillStyle = `rgba(120,255,140,${rnd(0.05, 0.35)})`;
        ctx.fillRect(0, y, W, h);
      }
      for (let i = 0; i < 220; i++) {
        ctx.fillStyle = `rgba(150,255,160,${rnd(0.1, 0.6)})`;
        ctx.fillRect(rnd(0, W), rnd(0, H), dpr * 2, dpr * 1.5);
      }
    }
    // обесточено
    if (!on) { ctx.fillStyle = 'rgba(0,0,0,0.88)'; ctx.fillRect(0, 0, W, H); }
    ctx.restore();

    // HUD (поверх всего, не затемняется кроме обесточки)
    if (on) {
      ctx.save();
      ctx.font = `bold ${Math.round(10.5 * dpr)}px ui-monospace, Menlo, Consolas, monospace`;
      ctx.fillStyle = 'rgba(255,176,0,0.95)';
      ctx.textBaseline = 'top'; ctx.textAlign = 'left';
      ctx.fillText('ДАЛЬН 75 КМ', 8 * dpr, 8 * dpr);
      ctx.textAlign = 'right';
      ctx.fillText('АЗ ' + String(Math.round(ang) % 360).padStart(3, '0') + '°', W - 8 * dpr, 8 * dpr);
      ctx.textBaseline = 'bottom'; ctx.textAlign = 'left';
      ctx.fillStyle = fx.sweep === 'normal' && fx.rpmLive > 58 ? 'rgba(93,255,122,0.95)' : 'rgba(255,176,0,0.95)';
      ctx.fillText(Math.round(fx.rpmLive) + ' ОБ/МИН', 8 * dpr, H - 8 * dpr);
      ctx.textAlign = 'right';
      ctx.fillStyle = fx.gain > 0.85 && fx.noise < 0.3 ? 'rgba(93,255,122,0.95)' : 'rgba(255,176,0,0.95)';
      ctx.fillText(fx.gain < 0.02 ? 'ПРД: ВЫКЛ' : 'MTI ' + (fx.clutter > 0.5 ? 'ОТКЛ' : 'ВКЛ'), W - 8 * dpr, H - 8 * dpr);
      ctx.restore();
    }
  }

  function azNow() { return ang; }
  return { init, frame, azNow };
})();
