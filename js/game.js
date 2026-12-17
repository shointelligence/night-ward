// ゲーム本体：入力・亡霊のAI・正気度・演出・エンディング
(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const TAPE_TEXTS = [
    '夜勤日誌 1：三階の病室の灯りが、誰もいないのに毎晩ひとつだけ点く。主任は見間違いだと言う。',
    '夜勤日誌 2：名前のない札が、ベッドにかけられている。数えると、いつも一つ多い。',
    '夜勤日誌 3：地下の搬送口を封鎖した。中から板を叩く音がする。誰も鍵を開けるな。',
    '夜勤日誌 4（最後）：ここにいるのは「受け入れてしまった」ものだ。出口はいつも背後にある。振り返るな。',
  ];
  const DEATH_TEXTS = [
    '捕まった。',
    'すぐ後ろに、冷たい息がかかっていた。',
    'あなたは、もう病棟の一部になった。',
  ];
  const CONE_COS = Math.cos(0.5);
  const keys = Object.create(null);

  let grid = [], tex = [], W = 0, H = 0;
  let startX = 1.5, startY = 1.5, spawn = { x: 1.5, y: 1.5 };
  let exitPos = null, tapesTotal = 4, exitOpen = false;
  let calm = false, S = null, last = 0;

  // ---------- マップ ----------
  function buildWorld() {
    const rows = NIGHT_WARD_MAP;
    W = Math.max(...rows.map((r) => r.length));
    H = rows.length;
    grid = rows.map((r) => r.padEnd(W, '#').split(''));
    tapesTotal = 0;
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const c = grid[y][x];
        if (c === 'P') { startX = x + 0.5; startY = y + 0.5; grid[y][x] = '.'; }
        if (c === 'S') { spawn = { x: x + 0.5, y: y + 0.5 }; grid[y][x] = '.'; }
        if (c === 'T') tapesTotal++;
        if (c === 'E') exitPos = { x, y };
      }
    }
    refreshTex();
  }

  function refreshTex() {
    tex = [];
    for (let y = 0; y < H; y++) {
      const row = [];
      for (let x = 0; x < W; x++) {
        const c = grid[y][x];
        row.push(
          c === '#' ? ((x * 7 + y * 3) % 5 < 3 ? 1 : 2) :
          c === 'L' ? 4 :
          c === 'E' ? (exitOpen ? 5 : 3) : 0
        );
      }
      tex.push(row);
    }
    Renderer.setWorld(tex);
  }

  function solidAt(x, y) {
    const ix = Math.floor(x), iy = Math.floor(y);
    if (iy < 0 || iy >= H || ix < 0 || ix >= W) return true;
    const c = grid[iy][ix];
    return c === '#' || c === 'L' || c === 'E';
  }

  function collide(x, y) {
    const r = 0.22;
    return solidAt(x - r, y - r) || solidAt(x + r, y - r) || solidAt(x - r, y + r) || solidAt(x + r, y + r);
  }

  // 視線が通るか（壁で遮られていないか）
  function los(ax, ay, bx, by) {
    const dx = bx - ax, dy = by - ay, d = Math.hypot(dx, dy);
    const n = Math.max(1, Math.ceil(d / 0.2));
    for (let i = 1; i < n; i++) {
      const t = i / n;
      if (solidAt(ax + dx * t, ay + dy * t)) return false;
    }
    return true;
  }

  // 幅優先探索による経路（マスの中心の配列）
  function bfs(sx, sy, tx, ty) {
    const sxI = Math.floor(sx), syI = Math.floor(sy);
    const txI = Math.floor(tx), tyI = Math.floor(ty);
    if (sxI === txI && syI === tyI) return [];
    const key = (x, y) => y * W + x;
    const startK = key(sxI, syI), goalK = key(txI, tyI);
    const prev = new Map([[startK, -1]]);
    const q = [[sxI, syI]];
    let found = false;
    for (let qi = 0; qi < q.length && !found; qi++) {
      const [x, y] = q[qi];
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
        if (solidAt(nx + 0.5, ny + 0.5)) continue;
        const k = key(nx, ny);
        if (prev.has(k)) continue;
        prev.set(k, key(x, y));
        if (k === goalK) { found = true; break; }
        q.push([nx, ny]);
      }
    }
    if (!found) return [];
    const path = [];
    let k = goalK;
    while (k !== startK && k !== -1) {
      path.push({ x: (k % W) + 0.5, y: Math.floor(k / W) + 0.5 });
      k = prev.get(k);
    }
    return path.reverse();
  }

  function randomOpenCell(from, minDist) {
    for (let i = 0; i < 400; i++) {
      const x = 1 + Math.floor(Math.random() * (W - 2));
      const y = 1 + Math.floor(Math.random() * (H - 2));
      if (grid[y][x] !== '.') continue;
      const cx = x + 0.5, cy = y + 0.5;
      if (from && Math.hypot(cx - from.x, cy - from.y) < minDist) continue;
      return { x: cx, y: cy };
    }
    return null;
  }

  // 懐中電灯の明るさ（亡霊の位置が光の中にあるか）
  function beamAt(x, y) {
    const p = S.p;
    const vx = x - p.x, vy = y - p.y, d = Math.hypot(vx, vy);
    if (d < 0.01) return 0;
    const c = (vx * Math.cos(p.a) + vy * Math.sin(p.a)) / d;
    if (c < CONE_COS) return 0;
    const k = (c - CONE_COS) / (1 - CONE_COS);
    const f = 1 - d / 9.5;
    return f <= 0 ? 0 : k * f;
  }

  function nearestCell(ch, radius) {
    const p = S.p;
    let best = null, bd = Infinity;
    for (let y = Math.floor(p.y) - 2; y <= Math.floor(p.y) + 2; y++) {
      for (let x = Math.floor(p.x) - 2; x <= Math.floor(p.x) + 2; x++) {
        if (y < 0 || y >= H || x < 0 || x >= W || grid[y][x] !== ch) continue;
        const d = Math.hypot(x + 0.5 - p.x, y + 0.5 - p.y);
        if (d < radius && d < bd) { bd = d; best = { x: x + 0.5, y: y + 0.5 }; }
      }
    }
    return best;
  }

  // ---------- 状態 ----------
  function newState() {
    return {
      running: true, paused: false, over: false, time: 0,
      tapes: 0, subT: 0, subText: '',
      p: {
        x: startX, y: startY, a: 0, hidden: false, running: false,
        stamina: 100, battery: 100, flashOn: true, blinkT: 0,
        sanity: 100, shakeY: 0,
      },
      ent: {
        x: spawn.x, y: spawn.y, state: 'dormant', path: [], pathT: 0,
        stun: 0, stunCd: 0, scareT: 0, stepT: 0, target: null, lost: 0,
      },
      fake: null, shake: 0, blackout: 0, beatT: 0, whisperT: 0,
      nextScare: 30, nextFake: 0, hiddenT: 0,
    };
  }

  function subtitle(text, sec = 4) {
    S.subText = text;
    S.subT = sec;
  }

  // ---------- 入力 ----------
  function movePlayer(dt) {
    const p = S.p;
    let turn = 0, fwd = 0;
    if (keys.ArrowLeft || keys.KeyA) turn -= 1;
    if (keys.ArrowRight || keys.KeyD) turn += 1;
    if (keys.ArrowUp || keys.KeyW) fwd += 1;
    if (keys.ArrowDown || keys.KeyS) fwd -= 1;
    p.a += turn * 2.1 * dt;
    const wantRun = (keys.ShiftLeft || keys.ShiftRight) && fwd !== 0 && p.stamina > 0;
    p.running = wantRun;
    if (wantRun) p.stamina = Math.max(0, p.stamina - 24 * dt);
    else p.stamina = Math.min(100, p.stamina + 14 * dt);
    const sp = (wantRun ? 2.9 : 1.7) * dt * fwd;
    const nx = p.x + Math.cos(p.a) * sp, ny = p.y + Math.sin(p.a) * sp;
    if (!collide(nx, p.y)) p.x = nx;
    if (!collide(p.x, ny)) p.y = ny;
  }

  function toggleFlash() {
    const p = S.p;
    if (!p.flashOn && p.battery <= 0) { subtitle('電池が切れている。', 2.5); return; }
    p.flashOn = !p.flashOn;
    SoundFX.click();
  }

  function interact() {
    const p = S.p;
    if (p.hidden) {
      p.hidden = false;
      subtitle('ロッカーから出た。', 2);
      return;
    }
    if (nearestCell('L', 1.1)) {
      p.hidden = true;
      S.hiddenT = 0;
      subtitle('息をひそめる。足音が通り過ぎるのを待つ。', 3);
      return;
    }
    if (exitPos && Math.hypot(exitPos.x + 0.5 - S.p.x, exitPos.y + 0.5 - S.p.y) < 1.4) {
      if (exitOpen) win();
      else subtitle('扉は施錠されている。記録テープが4本必要だ。', 4);
    }
  }

  // ---------- 更新 ----------
  function pickups() {
    const p = S.p;
    const cx = Math.floor(p.x), cy = Math.floor(p.y);
    const c = grid[cy][cx];
    if (c === 'T') {
      grid[cy][cx] = '.';
      S.tapes++;
      subtitle(TAPE_TEXTS[Math.min(S.tapes, TAPE_TEXTS.length) - 1], 7);
      SoundFX.scrape(0);
      if (S.tapes >= tapesTotal) {
        exitOpen = true;
        refreshTex();
        subtitle('すべての記録が揃った。出口の扉が、どこかで開く音がした。', 6);
      }
    }
    if (c === 'B') {
      grid[cy][cx] = '.';
      S.p.battery = Math.min(100, S.p.battery + 50);
      subtitle('懐中電灯の電池を見つけた。', 3);
    }
  }

  function frontCell() {
    const p = S.p;
    for (const d of [1.6, 1.2, 2.0]) {
      const x = p.x + Math.cos(p.a) * d, y = p.y + Math.sin(p.a) * d;
      if (!solidAt(x, y)) return { x, y };
    }
    return null;
  }

  function relocateFar() {
    const e = S.ent;
    const c = randomOpenCell(S.p, 12) || spawn;
    e.x = c.x; e.y = c.y;
    e.path = []; e.pathT = 0; e.target = null;
    e.state = 'roam';
  }

  function updateEntity(dt) {
    const e = S.ent, p = S.p;
    if (e.state === 'dormant') {
      if (S.time > (S.tapes > 0 ? 14 : 22)) {
        e.x = spawn.x; e.y = spawn.y; e.state = 'roam';
      }
      return;
    }

    const dist = Math.hypot(e.x - p.x, e.y - p.y);

    // 懐中電灯の光を浴びると怯んで止まる（再び怯むまで 4 秒のクールダウン）
    if (e.stunCd > 0) e.stunCd -= dt;
    if (e.stun > 0) e.stun -= dt;
    if (p.flashOn && p.blinkT <= 0 && e.scareT <= 0 && e.stunCd <= 0 && dist < 9 && beamAt(e.x, e.y) > 0.12) {
      e.stun = 1.4;
      e.stunCd = 4;
    }

    // 驚かせ演出の処理（通常モードのみ）
    if (e.scareT > 0) {
      e.scareT -= dt;
      if (e.scareT <= 0) relocateFar();
      return;
    }
    if (!calm && e.state === 'roam' && !p.hidden && S.time > S.nextScare) {
      const f = frontCell();
      if (f) {
        e.x = f.x; e.y = f.y; e.path = [];
        e.scareT = 0.75;
        S.blackout = 0.85;
        S.shake = 0.7;
        SoundFX.stinger();
        S.nextScare = S.time + 40 + Math.random() * 35;
        return;
      }
      S.nextScare = S.time + 3;
    }

    // 視界と追跡
    const seeing = !p.hidden && dist < 10 && los(p.x, p.y, e.x, e.y);
    if (seeing) {
      if (e.state !== 'hunt') {
        e.state = 'hunt';
        e.path = [];
        SoundFX.scrape(0);
      }
      e.lost = 0;
    } else if (e.state === 'hunt') {
      e.lost += dt;
      if (e.lost > 3.5) { e.state = 'roam'; e.path = []; }
    }

    // 経路の再計算
    e.pathT -= dt;
    if (e.stun <= 0 && (e.pathT <= 0 || e.path.length === 0)) {
      if (e.state === 'hunt') {
        e.path = bfs(e.x, e.y, p.x, p.y);
        e.pathT = 0.4;
      } else {
        if (!e.target || Math.hypot(e.target.x - e.x, e.target.y - e.y) < 0.6) e.target = randomOpenCell();
        e.path = e.target ? bfs(e.x, e.y, e.target.x, e.target.y) : [];
        e.pathT = 0.6;
      }
    }

    // 移動
    if (e.stun <= 0 && e.path.length) {
      const speed = (e.state === 'hunt' ? (calm ? 1.25 : 2.1) : (calm ? 0.7 : 0.9)) * dt;
      const n = e.path[0];
      const dx = n.x - e.x, dy = n.y - e.y, d = Math.hypot(dx, dy);
      if (d <= speed) { e.x = n.x; e.y = n.y; e.path.shift(); }
      else { e.x += dx / d * speed; e.y += dy / d * speed; }
      e.stepT -= dt;
      if (e.stepT <= 0) {
        e.stepT = e.state === 'hunt' ? 0.36 : 0.6;
        const rx = -Math.sin(p.a), ry = Math.cos(p.a);
        const pan = ((e.x - p.x) * rx + (e.y - p.y) * ry) / Math.max(0.5, dist);
        SoundFX.footstep(pan, e.state === 'hunt' ? 0.9 : 0.5);
      }
    }

    // 捕まる判定（ロッカーに隠れていれば安全）
    if (!p.hidden && e.stun <= 0 && dist < 0.7) {
      die(DEATH_TEXTS[Math.floor(Math.random() * DEATH_TEXTS.length)]);
    }

    // 正気度：近くで見つかっていると削れ、離れると回復
    const near = !p.hidden && dist < 7 && los(p.x, p.y, e.x, e.y);
    if (near) p.sanity -= (calm ? 5 : 11) * dt;
    else p.sanity += 5 * dt;
    p.sanity = Math.max(0, Math.min(100, p.sanity));
  }

  function updateAtmos(dt) {
    const p = S.p, e = S.ent;
    const dist = Math.hypot(e.x - p.x, e.y - p.y);
    let danger = 0;
    if (e.state !== 'dormant') {
      danger = (e.state === 'hunt' ? 0.6 : 0.15) * Math.max(0, 1 - dist / 10);
      if (p.sanity < 40) danger += 0.2;
    }
    danger = Math.min(1, danger);
    SoundFX.tension(danger);

    // 心拍
    S.beatT -= dt;
    if (S.beatT <= 0) {
      SoundFX.heartbeat(danger);
      S.beatT = (calm ? 1.4 : 1.15) - 0.6 * danger;
    }

    // ささやき（正気度が下がると）
    if (p.sanity < 60) {
      S.whisperT -= dt;
      if (S.whisperT <= 0) {
        SoundFX.whisper((Math.random() * 2 - 1) * 0.8, 0.25);
        S.whisperT = (calm ? 12 : 5) + Math.random() * 6;
      }
    }

    // 幻覚（通常モードのみ・正気度が低いとき）
    if (!calm && p.sanity < 40 && S.fake === null && S.time > S.nextFake) {
      const d = 2 + Math.random() * 3;
      const fx = p.x + Math.cos(p.a) * d, fy = p.y + Math.sin(p.a) * d;
      if (!solidAt(fx, fy)) S.fake = { x: fx, y: fy, t: 0.3 };
      S.nextFake = S.time + 4 + Math.random() * 6;
    }
    if (S.fake) {
      S.fake.t -= dt;
      if (S.fake.t <= 0) S.fake = null;
    }

    // 揺れ・暗転・懐中電灯の点滅
    S.shake = Math.max(0, S.shake - dt * 2);
    p.shakeY = S.shake > 0 ? Math.sin(S.time * 50) * S.shake * 6 : 0;
    S.blackout = Math.max(0, S.blackout - dt * 3);
    if (!calm && Math.random() < dt * (0.03 + (p.sanity < 50 ? 0.08 : 0))) S.blackout = 0.6;
    if (p.flashOn && p.battery < 15 && Math.random() < dt * 0.8) p.blinkT = 0.12;
    if (p.blinkT > 0) p.blinkT -= dt;
  }

  function update(dt) {
    S.time += dt;
    const p = S.p;
    if (!p.hidden) movePlayer(dt);
    else S.hiddenT += dt;

    if (p.flashOn) {
      p.battery -= (calm ? 1.0 : 1.4) * dt;
      if (p.battery <= 0) { p.battery = 0; p.flashOn = false; subtitle('懐中電灯の電池が切れた。', 2.5); }
    }
    if (p.hidden) {
      // ロッカーの中は正気度がゆっくり戻る
      p.sanity = Math.min(100, p.sanity + 3 * dt);
      if (S.hiddenT > 14 && S.ent.state === 'hunt') S.ent.state = 'roam';
    }

    pickups();
    updateEntity(dt);
    if (S.over) return;
    updateAtmos(dt);

    if (S.subT > 0) {
      S.subT -= dt;
      if (S.subT <= 0) S.subText = '';
    }
    updateHud();
  }

  // ---------- 表示 ----------
  function visibilityOf(e) {
    const p = S.p;
    if (e.scareT > 0) return 1;
    const dist = Math.hypot(e.x - p.x, e.y - p.y);
    let a = 0;
    if (p.flashOn && p.blinkT <= 0) a = beamAt(e.x, e.y);
    if (dist < 2.2) a = Math.max(a, 0.22 * (1 - dist / 2.2) + 0.05);
    return Math.min(1, a * 1.4);
  }

  function draw() {
    const p = S ? S.p : { x: startX, y: startY, a: 0, flashOn: false, sanity: 100, shakeY: 0 };
    const sprites = [];
    if (S) {
      const e = S.ent;
      if (e.state !== 'dormant') {
        const v = visibilityOf(e);
        if (v > 0) sprites.push({ x: e.x, y: e.y, alpha: v, kind: 'real', scale: e.scareT > 0 ? 1.2 : 1 });
      }
      if (S.fake) sprites.push({ x: S.fake.x, y: S.fake.y, alpha: 0.8, kind: 'fake', scale: 1 });
    }
    Renderer.render({
      x: p.x, y: p.y, a: p.a,
      flashOn: !!(p.flashOn && p.blinkT <= 0),
      sanity: p.sanity, shakeY: p.shakeY,
      blackout: S ? S.blackout : 0,
    }, sprites, S ? S.time : 0, calm);
  }

  function updateHud() {
    const p = S.p;
    $('bBat').style.width = p.battery + '%';
    $('bSta').style.width = p.stamina + '%';
    $('bSan').style.width = p.sanity + '%';
    $('gBat').classList.toggle('low', p.battery < 20);
    $('tapes').textContent = `記録テープ ${S.tapes} / ${tapesTotal}`;
    const sub = $('subtitle');
    sub.textContent = S.subText;
    sub.classList.toggle('show', !!S.subText);
    $('veil').classList.toggle('hidden', !p.hidden);
    let prompt = '';
    if (p.hidden) prompt = '[E] ロッカーから出る';
    else if (nearestCell('L', 1.1)) prompt = '[E] ロッカーに隠れる';
    else if (exitPos && Math.hypot(exitPos.x + 0.5 - p.x, exitPos.y + 0.5 - p.y) < 1.4) {
      prompt = exitOpen ? '[E] 扉を開けて脱出する' : '扉は施錠されている';
    }
    $('prompt').textContent = prompt;
  }

  function fmt(sec) {
    const s = Math.floor(sec);
    return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
  }

  function showEnd(title, text) {
    $('endTitle').textContent = title;
    $('endText').textContent = text;
    $('end').classList.remove('hidden');
    $('hud').classList.add('hidden');
  }

  function die(msg) {
    if (S.over) return;
    S.over = true;
    S.blackout = 1;
    SoundFX.stinger();
    showEnd('ゲームオーバー', `${msg}\n生存時間：${fmt(S.time)}　記録テープ：${S.tapes} / ${tapesTotal}`);
  }

  function win() {
    if (S.over) return;
    S.over = true;
    showEnd('脱出成功',
      `夜明け前、あなたは病棟の外に出た。\n経過時間：${fmt(S.time)}\n\n……振り返ってはいけないと、誰かが言っていた。\n（でも、あなたは振り返らなかった。本当に？）`);
  }

  function togglePause() {
    if (!S || !S.running || S.over) return;
    S.paused = !S.paused;
    $('pause').classList.toggle('hidden', !S.paused);
    if (S.paused) SoundFX.suspend(); else SoundFX.resume();
  }

  // ---------- 開始・リセット ----------
  function start(mode) {
    calm = mode === 'calm';
    SoundFX.init({ calm, volume: 0.8 });
    S = newState();
    exitOpen = false;
    buildWorld();
    S.ent.x = spawn.x; S.ent.y = spawn.y;
    S.p.x = startX; S.p.y = startY;
    $('title').classList.add('hidden');
    $('end').classList.add('hidden');
    $('pause').classList.add('hidden');
    $('hud').classList.remove('hidden');
    subtitle('暗い。どこかで水の滴る音がする。まず懐中電灯をつけよう（F）。', 6);
  }

  function restart() {
    start(calm ? 'calm' : 'normal');
  }

  // ---------- イベント ----------
  const PREVENT = ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'];
  window.addEventListener('keydown', (e) => {
    if (PREVENT.includes(e.code)) e.preventDefault();
    keys[e.code] = true;
    if (!S || !S.running) return;
    if (e.code === 'Escape') { togglePause(); return; }
    if (S.paused || S.over || e.repeat) return;
    if (e.code === 'KeyF') toggleFlash();
    if (e.code === 'KeyE') interact();
  });
  window.addEventListener('keyup', (e) => { keys[e.code] = false; });
  window.addEventListener('blur', () => {
    Object.keys(keys).forEach((k) => { keys[k] = false; });
    if (S && S.running && !S.paused && !S.over) togglePause();
  });

  const canvas = $('view');
  canvas.addEventListener('mousemove', (e) => {
    if (document.pointerLockElement === canvas && S && S.running && !S.paused && !S.over) {
      S.p.a += e.movementX * 0.0025;
    }
  });
  canvas.addEventListener('click', () => {
    if (S && S.running && !S.paused && !S.over && canvas.requestPointerLock) {
      const r = canvas.requestPointerLock();
      if (r && r.catch) r.catch(() => {});
    }
  });

  $('agree').addEventListener('change', (e) => { $('startBtn').disabled = !e.target.checked; });
  $('startBtn').addEventListener('click', () => {
    const mode = document.querySelector('input[name="mode"]:checked');
    start(mode && mode.value === 'calm' ? 'calm' : 'normal');
  });
  $('resume').addEventListener('click', () => togglePause());
  $('retry').addEventListener('click', restart);
  $('home').addEventListener('click', () => location.reload());
  $('pauseHome').addEventListener('click', () => location.reload());

  // ---------- メインループ ----------
  Renderer.init();
  buildWorld();
  function loop(ts) {
    const dt = Math.min(0.05, last ? (ts - last) / 1000 : 0);
    last = ts;
    if (S && S.running && !S.paused && !S.over) update(dt);
    draw();
    requestAnimationFrame(loop);
  }
  requestAnimationFrame(loop);
})();
