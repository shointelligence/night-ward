// 描画エンジン：レイキャスティング（壁）＋床の逆投影＋懐中電灯のライティング
// テクスチャはすべてコード上で生成するため、画像素材の著作権の問題はありません。
const Renderer = (() => {
  const W = 640, H = 360;
  const TAN_HALF_FOV = Math.tan(Math.PI / 6);   // 画角 60°
  const TEX = 64;
  const REACH = 9.5;                             // 懐中電灯の届く距離（マス）
  const CONE_COS = Math.cos(0.5);                // 照射角（約 28°）

  const canvas = document.getElementById('view');
  const ctx = canvas.getContext('2d');
  const frame = ctx.createImageData(W, H);
  const buf = new Uint32Array(frame.data.buffer);
  const zbuf = new Float32Array(W);
  const textures = {};
  let tex = null;                                // 壁の種類マップ（0 = 通れる）
  let noisePattern = null;

  const spriteCv = document.createElement('canvas');
  spriteCv.width = 64; spriteCv.height = 128;
  const sctx = spriteCv.getContext('2d');

  const clamp255 = (v) => (v < 0 ? 0 : v > 255 ? 255 : v | 0);
  const pk = (r, g, b) => (0xff000000 | (clamp255(b) << 16) | (clamp255(g) << 8) | clamp255(r));
  const rnd = (a, b) => a + Math.random() * (b - a);

  // ---- テクスチャ生成 ----
  // 1: 汚れた白タイル壁 / 2: 錆びた金属パネル / 3: 施錠された赤い扉 / 4: ロッカー / 5: 点灯した出口 / 6: 床
  function genTexture(id) {
    const d = new Uint8ClampedArray(TEX * TEX * 4);
    for (let y = 0; y < TEX; y++) {
      for (let x = 0; x < TEX; x++) {
        const i = (y * TEX + x) * 4;
        const n = (Math.random() - 0.5) * 16;
        const grime = Math.sin(x * 0.21 + y * 0.07) * Math.cos(y * 0.13 - x * 0.05) * 9;
        let r, g, b;
        if (id === 1) {
          const seam = x % 16 < 1 || y % 16 < 1;
          const base = seam ? 60 : 150 + (Math.sin(y * 0.4) * 4);
          r = base * 0.92 + n + grime; g = base * 0.98 + n + grime; b = base * 0.9 + n + grime;
          if (!seam && Math.random() < 0.006) { r *= 0.45; g *= 0.5; b *= 0.45; }   // 黒ずみ
          if (!seam && Math.random() < 0.003) { r = 120; g = 30; b = 30; }           // 血痕の跡
        } else if (id === 2) {
          const rivet = (x % 32 === 4 || x % 32 === 28) && (y % 32 === 4 || y % 32 === 28);
          const base = rivet ? 135 : 92;
          r = base * 1.08 + n + grime; g = base * 0.7 + n + grime; b = base * 0.5 + n + grime;
          if (Math.random() < 0.01) { r *= 0.6; g *= 0.6; b *= 0.6; }
        } else if (id === 3) {
          const band = y % 8 < 1;
          const base = band ? 28 : 55;
          r = base * 1.5 + n; g = base * 0.4 + n; b = base * 0.4 + n;
          if ((x === 32 && y > 18 && y < 46) || (y === 32 && x > 18 && x < 46)) { r = 150; g = 140; b = 110; }
        } else if (id === 4) {
          const stripe = x % 8 < 1 ? 35 : 0;
          const base = 80 + stripe;
          r = base * 0.8 + n + grime; g = base * 0.9 + n + grime; b = base * 1.05 + n + grime;
          if (y < 2 || y > 61) { r *= 0.6; g *= 0.6; b *= 0.6; }
        } else if (id === 5) {
          const base = 80 + (Math.sin(y * 0.3) + 1) * 10;
          r = base * 0.4 + n; g = base * 1.6 + n; b = base * 0.6 + n;
        } else {
          const checker = ((x >> 4) + (y >> 4)) & 1;
          const base = checker ? 70 : 52;
          r = base * 0.95 + n + grime; g = base * 0.9 + n + grime; b = base * 0.85 + n + grime;
          if (Math.random() < 0.004) { r *= 0.5; g *= 0.5; b *= 0.5; }
        }
        d[i] = r; d[i + 1] = g; d[i + 2] = b; d[i + 3] = 255;
      }
    }
    return d;
  }

  function init() {
    for (const id of [1, 2, 3, 4, 5, 6]) textures[id] = genTexture(id);
    const nc = document.createElement('canvas');
    nc.width = nc.height = 160;
    const nctx = nc.getContext('2d');
    const nd = nctx.createImageData(160, 160);
    for (let i = 0; i < nd.data.length; i += 4) {
      const v = Math.random() * 255;
      nd.data[i] = nd.data[i + 1] = nd.data[i + 2] = v;
      nd.data[i + 3] = 255;
    }
    nctx.putImageData(nd, 0, 0);
    noisePattern = ctx.createPattern(nc, 'repeat');
  }

  function setWorld(texGrid) { tex = texGrid; }

  // 懐中電灯の明るさ（視線方向との角度・距離で決まる）
  function beam(vx, vy, dx, dy, d) {
    if (d <= 0.001) return 0;
    const c = (vx * dx + vy * dy) / d;
    if (c < CONE_COS) return 0;
    const k = (c - CONE_COS) / (1 - CONE_COS);
    const f = 1 - d / REACH;
    return f <= 0 ? 0 : k * Math.pow(f, 0.9) * 1.6;
  }
  // 足元の弱い環境光（プレイヤー周辺だけ少し見える）
  const ambient = (d) => 0.06 + Math.max(0, 1 - d / 2.4) * 0.14;

  // DDA による壁判定
  function castRay(px, py, rdx, rdy) {
    let mapX = Math.floor(px), mapY = Math.floor(py);
    const ddx = Math.abs(1 / rdx), ddy = Math.abs(1 / rdy);
    let stepX, stepY, sdx, sdy;
    if (rdx < 0) { stepX = -1; sdx = (px - mapX) * ddx; } else { stepX = 1; sdx = (mapX + 1 - px) * ddx; }
    if (rdy < 0) { stepY = -1; sdy = (py - mapY) * ddy; } else { stepY = 1; sdy = (mapY + 1 - py) * ddy; }
    let side = 0, t = 0;
    for (let i = 0; i < 96; i++) {
      if (sdx < sdy) { sdx += ddx; mapX += stepX; side = 0; }
      else { sdy += ddy; mapY += stepY; side = 1; }
      if (mapY < 0 || mapY >= tex.length || mapX < 0 || mapX >= tex[0].length) { t = 1; break; }
      t = tex[mapY][mapX];
      if (t) break;
    }
    if (!t) return null;
    const dist = side === 0 ? (mapX - px + (1 - stepX) / 2) / rdx : (mapY - py + (1 - stepY) / 2) / rdy;
    let wallX = side === 0 ? py + dist * rdy : px + dist * rdx;
    wallX -= Math.floor(wallX);
    return { dist: Math.abs(dist), side, tex: t, wallX };
  }

  // 亡霊のスプライト（人型の影・白い顔）を小さなキャンバスに描く
  function drawSpriteCanvas(kind, t) {
    sctx.clearRect(0, 0, 64, 128);
    const sway = Math.sin(t * 4.2) * 1.2;
    const step = Math.sin(t * 6);
    sctx.fillStyle = '#1c1a18';
    sctx.strokeStyle = '#161412';
    sctx.lineCap = 'round';
    // 胴体
    sctx.beginPath();
    sctx.moveTo(22 + sway, 38); sctx.lineTo(42 + sway, 38);
    sctx.lineTo(38, 80); sctx.lineTo(26, 80);
    sctx.closePath(); sctx.fill();
    // 脚
    sctx.lineWidth = 3.2;
    sctx.beginPath();
    sctx.moveTo(28, 78); sctx.lineTo(26 + step * 3, 124);
    sctx.moveTo(36, 78); sctx.lineTo(38 - step * 3, 124);
    sctx.stroke();
    // 長い腕（指先が膝のあたりまで届く）
    sctx.beginPath();
    sctx.moveTo(22 + sway, 40); sctx.lineTo(8, 74); sctx.lineTo(12, 94);
    sctx.moveTo(42 + sway, 40); sctx.lineTo(56, 72); sctx.lineTo(51, 96);
    sctx.stroke();
    // 頭（細長く白っぽい）
    const hg = sctx.createRadialGradient(32, 20, 2, 32, 22, 16);
    hg.addColorStop(0, kind === 'fake' ? '#f0ece0' : '#dcd6c4');
    hg.addColorStop(0.7, '#8c8778');
    hg.addColorStop(1, 'rgba(0,0,0,0)');
    sctx.fillStyle = hg;
    sctx.beginPath(); sctx.ellipse(32 + sway * 0.5, 20, 7, 15, 0, 0, Math.PI * 2); sctx.fill();
    // 目の穴・口
    sctx.fillStyle = '#000';
    sctx.beginPath();
    sctx.ellipse(29, 18, 1.7, 2.8, 0, 0, Math.PI * 2);
    sctx.ellipse(35, 18, 1.7, 2.8, 0, 0, Math.PI * 2);
    sctx.fill();
    sctx.beginPath();
    sctx.ellipse(32, 27, 2.2, kind === 'fake' ? 4.5 : 1.4 + Math.abs(Math.sin(t * 3)) * 2.2, 0, 0, Math.PI * 2);
    sctx.fill();
    // ノイズ（にじみ・赤い走査線）
    if (Math.random() < 0.3) {
      sctx.fillStyle = 'rgba(160,0,0,0.45)';
      sctx.fillRect(0, Math.random() * 128, 64, 1 + Math.random() * 2);
    }
  }

  // 1 フレーム描画
  // p: {x,y,a,flashOn,sanity,shakeY,blackout}  sprites: [{x,y,alpha,kind,scale}]
  function render(p, sprites, t, calm) {
    const dx = Math.cos(p.a), dy = Math.sin(p.a);
    const plX = -dy * TAN_HALF_FOV, plY = dx * TAN_HALF_FOV;
    const horizon = H / 2 + (p.shakeY || 0);
    const flash = p.flashOn ? 1 : 0;
    const sanityLow = Math.max(0, Math.min(1, (45 - p.sanity) / 45));
    const tint = calm ? 1 : 1 + sanityLow * 0.3;

    // 天井・床（行ごとに逆投影）
    const rLX = dx - plX, rLY = dy - plY;
    const rRX = dx + plX, rRY = dy + plY;
    const floorT = textures[6];
    for (let y = 0; y < H; y++) {
      const row = y * W;
      const yy = y - horizon;
      if (yy <= 0.5) {
        const c = 8 + Math.max(0, (horizon - y)) / H * 16;
        const col = pk(c * 0.9, c, c * 1.1);
        for (let x = 0; x < W; x++) buf[row + x] = col;
        continue;
      }
      const rowDist = (H * 0.5) / yy;
      const stepX = rowDist * (rRX - rLX) / W;
      const stepY = rowDist * (rRY - rLY) / W;
      let fx = p.x + rowDist * rLX, fy = p.y + rowDist * rLY;
      const fog = Math.max(0.12, 1 - rowDist / 15);
      for (let x = 0; x < W; x++) {
        const ix = fx - p.x, iy = fy - p.y;
        const d = Math.sqrt(ix * ix + iy * iy);
        const lum = (ambient(d) + flash * beam(ix, iy, dx, dy, d)) * fog;
        const ti = ((((fy * TEX) | 0) & 63) * TEX + (((fx * TEX) | 0) & 63)) * 4;
        buf[row + x] = pk(floorT[ti] * lum * tint, floorT[ti + 1] * lum, floorT[ti + 2] * lum);
        fx += stepX; fy += stepY;
      }
    }

    // 壁（列ごとにレイ）
    for (let x = 0; x < W; x++) {
      const camX = 2 * x / W - 1;
      const rdx = dx + plX * camX, rdy = dy + plY * camX;
      const hit = castRay(p.x, p.y, rdx, rdy);
      if (!hit) { zbuf[x] = 99; continue; }
      const dist = hit.dist;
      zbuf[x] = dist;
      const lineH = H / dist;
      const top = horizon - lineH / 2;
      const bot = horizon + lineH / 2;
      let texX = (hit.wallX * TEX) | 0;
      if ((hit.side === 0 && rdx > 0) || (hit.side === 1 && rdy < 0)) texX = TEX - 1 - texX;
      const tt = textures[hit.tex];
      const vx = rdx * dist, vy = rdy * dist;
      const realD = Math.hypot(vx, vy);
      const lum = (ambient(realD) + flash * beam(vx, vy, dx, dy, realD))
                * (hit.side ? 0.72 : 1) * Math.max(0.1, 1 - dist / 16);
      const yStart = Math.max(0, Math.floor(top)), yEnd = Math.min(H - 1, Math.floor(bot));
      for (let y = yStart; y <= yEnd; y++) {
        let texY = ((y - top) / lineH * TEX) | 0;
        if (texY < 0) texY = 0; else if (texY > TEX - 1) texY = TEX - 1;
        const ti = (texY * TEX + texX) * 4;
        buf[y * W + x] = pk(tt[ti] * lum * tint, tt[ti + 1] * lum, tt[ti + 2] * lum);
      }
    }
    ctx.putImageData(frame, 0, 0);

    // スプライト（亡霊）
    for (const s of sprites) {
      const spx = s.x - p.x, spy = s.y - p.y;
      const inv = 1 / (plX * dy - dx * plY);
      const tX = inv * (dy * spx - dx * spy);
      const tY = inv * (-plY * spx + plX * spy);
      if (tY < 0.25) continue;
      drawSpriteCanvas(s.kind, t);
      const sxC = (W / 2) * (1 + tX / tY);
      const h = Math.abs(H / tY) * (s.scale || 1);
      const w = h * 0.5;
      const top = horizon - h * 0.52;
      const x0 = Math.floor(sxC - w / 2), x1 = Math.floor(sxC + w / 2);
      ctx.globalAlpha = Math.max(0, Math.min(1, s.alpha));
      for (let x = Math.max(0, x0); x <= Math.min(W - 1, x1); x++) {
        if (zbuf[x] < tY) continue;
        const col = Math.min(63, Math.floor((x - x0) / Math.max(1, x1 - x0) * 64));
        ctx.drawImage(spriteCv, col, 0, 1, 128, x, top, 1, h);
      }
      ctx.globalAlpha = 1;
    }

    // ポストエフェクト：ノイズ・周辺減光・正気度の赤み・暗転
    if (noisePattern) {
      ctx.save();
      ctx.globalAlpha = calm ? 0.035 : 0.06;
      ctx.translate(Math.random() * -160, Math.random() * -160);
      ctx.fillStyle = noisePattern;
      ctx.fillRect(0, 0, W + 320, H + 320);
      ctx.restore();
    }
    const vg = ctx.createRadialGradient(W / 2, H / 2, H * 0.35, W / 2, H / 2, W * 0.62);
    vg.addColorStop(0, 'rgba(0,0,0,0)');
    vg.addColorStop(1, 'rgba(0,0,0,0.7)');
    ctx.fillStyle = vg;
    ctx.fillRect(0, 0, W, H);
    if (sanityLow > 0) {
      const a = sanityLow * (calm ? 0.2 : 0.42);
      const rg = ctx.createRadialGradient(W / 2, H / 2, H * 0.2, W / 2, H / 2, W * 0.6);
      rg.addColorStop(0, 'rgba(90,0,0,0)');
      rg.addColorStop(1, `rgba(120,0,0,${a.toFixed(3)})`);
      ctx.fillStyle = rg;
      ctx.fillRect(0, 0, W, H);
    }
    if (p.blackout > 0) {
      ctx.fillStyle = `rgba(0,0,0,${Math.min(1, p.blackout).toFixed(3)})`;
      ctx.fillRect(0, 0, W, H);
    }
  }

  return { init, setWorld, render, W, H };
})();
