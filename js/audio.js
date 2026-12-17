// 音響：すべて Web Audio API でその場合成（音源ファイルは一切使用しません）
const SoundFX = (() => {
  let ac = null, master = null, noiseBuf = null, droneLP = null, droneG = null, calm = false;

  function init(opts) {
    if (ac) { if (ac.state === 'suspended') ac.resume(); return true; }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return false;
    try { ac = new AC(); } catch (e) { return false; }
    calm = !!opts.calm;
    master = ac.createGain();
    master.gain.value = (calm ? 0.4 : 0.85) * (opts.volume ?? 0.8);
    master.connect(ac.destination);

    noiseBuf = ac.createBuffer(1, ac.sampleRate * 2, ac.sampleRate);
    const nd = noiseBuf.getChannelData(0);
    for (let i = 0; i < nd.length; i++) nd[i] = Math.random() * 2 - 1;

    // 低音のドローン（不安を煽る持続音）
    droneLP = ac.createBiquadFilter();
    droneLP.type = 'lowpass'; droneLP.frequency.value = 140; droneLP.Q.value = 4;
    droneG = ac.createGain(); droneG.gain.value = 0.08;
    droneLP.connect(droneG); droneG.connect(master);
    [['sawtooth', 36.7, 0.5], ['sine', 37.4, 0.8], ['triangle', 55.2, 0.3]].forEach(([type, f, g]) => {
      const o = ac.createOscillator(); o.type = type; o.frequency.value = f;
      const og = ac.createGain(); og.gain.value = g * 0.4;
      o.connect(og); og.connect(droneLP); o.start();
    });

    // 空調・風のうなり（ゆっくり揺れる）
    const ns = ac.createBufferSource(); ns.buffer = noiseBuf; ns.loop = true;
    const bp = ac.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 320; bp.Q.value = 0.7;
    const windG = ac.createGain(); windG.gain.value = 0.05;
    ns.connect(bp); bp.connect(windG); windG.connect(master); ns.start();
    const lfo = ac.createOscillator(); lfo.frequency.value = 0.07;
    const lfoG = ac.createGain(); lfoG.gain.value = 0.03;
    lfo.connect(lfoG); lfoG.connect(windG.gain); lfo.start();
    return true;
  }

  const ready = () => !!ac && ac.state !== 'closed';

  function env(g, t0, attack, hold, release, peak) {
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak), t0 + attack);
    g.gain.setValueAtTime(Math.max(0.0002, peak), t0 + attack + hold);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + attack + hold + release);
  }

  // 左右の定位（-1 = 左, 1 = 右）
  function panTo(node, p) {
    if (ac.createStereoPanner) {
      const sp = ac.createStereoPanner();
      sp.pan.value = Math.max(-1, Math.min(1, p));
      node.connect(sp);
      return sp;
    }
    return node;
  }

  function noise(dur, freq, q, peak, p = 0, type = 'bandpass', attack = 0.004) {
    if (!ready()) return;
    const t0 = ac.currentTime;
    const src = ac.createBufferSource();
    src.buffer = noiseBuf; src.playbackRate.value = 0.8 + Math.random() * 0.4;
    const f = ac.createBiquadFilter(); f.type = type; f.frequency.value = freq; f.Q.value = q;
    const g = ac.createGain();
    env(g, t0, attack, 0.01, dur, peak);
    src.connect(f); f.connect(g);
    panTo(g, p).connect(master);
    src.start(t0, Math.random());
    src.stop(t0 + attack + dur + 0.1);
  }

  function thump(p = 0, vol = 1, freq = 60) {
    if (!ready()) return;
    const t0 = ac.currentTime;
    const o = ac.createOscillator(); o.type = 'sine';
    o.frequency.setValueAtTime(freq, t0);
    o.frequency.exponentialRampToValueAtTime(28, t0 + 0.25);
    const g = ac.createGain();
    env(g, t0, 0.005, 0.02, 0.22, 0.9 * vol);
    o.connect(g); panTo(g, p).connect(master);
    o.start(t0); o.stop(t0 + 0.32);
  }

  // 心臓の鼓動（「ドクン・ドク」）
  function heartbeat(danger) {
    const v = calm ? 0.45 : 0.6 + danger * 0.4;
    thump(0, v, 55);
    setTimeout(() => thump(0, v * 0.7, 50), 230);
  }

  function footstep(p = 0, vol = 0.6) {
    noise(0.07, 900, 1.2, 0.5 * vol, p, 'bandpass', 0.003);
    thump(p, 0.5 * vol, 80);
  }

  function click() { noise(0.04, 3200, 2, 0.35, 0, 'bandpass', 0.001); }

  // 金属をひっかく音
  function scrape(p = 0) { noise(1.1, 2200, 6, calm ? 0.08 : 0.22, p, 'bandpass', 0.05); }

  // ささやき声風（帯域を動かしたノイズ）
  function whisper(p = 0, vol = 0.25) {
    if (!ready()) return;
    const t0 = ac.currentTime, dur = 2.4 + Math.random() * 1.5;
    const src = ac.createBufferSource(); src.buffer = noiseBuf; src.loop = true;
    const bp = ac.createBiquadFilter(); bp.type = 'bandpass'; bp.Q.value = 6;
    bp.frequency.setValueAtTime(1200, t0);
    bp.frequency.linearRampToValueAtTime(2600, t0 + dur * 0.5);
    bp.frequency.linearRampToValueAtTime(900, t0 + dur);
    const g = ac.createGain();
    env(g, t0, 0.6, Math.max(0.1, dur - 1.2), 0.6, vol * (calm ? 0.5 : 1));
    src.connect(bp); bp.connect(g); panTo(g, p).connect(master);
    src.start(t0); src.stop(t0 + dur + 0.8);
  }

  // 驚かせの一撃（通常モードのみ）
  function stinger() {
    if (!ready() || calm) return;
    const t0 = ac.currentTime;
    [110, 116.5, 329.6, 440].forEach((f, i) => {
      const o = ac.createOscillator(); o.type = 'sawtooth'; o.frequency.value = f;
      const g = ac.createGain();
      env(g, t0, 0.01, 0.15, 1.2, 0.25 / (i + 1));
      o.connect(g); g.connect(master);
      o.start(t0); o.stop(t0 + 1.5);
    });
    noise(0.9, 3000, 0.8, 0.9, 0, 'highpass', 0.002);
    thump(0, 1.2, 45);
  }

  // 緊張度に応じてドローンを厚くする（0〜1）
  function tension(t) {
    if (!ready()) return;
    const now = ac.currentTime;
    droneLP.frequency.setTargetAtTime(140 + t * 260, now, 0.6);
    droneG.gain.setTargetAtTime(0.08 + t * 0.12, now, 0.6);
  }

  function suspend() { if (ac && ac.state === 'running') ac.suspend(); }
  function resume() { if (ac && ac.state === 'suspended') ac.resume(); }

  return { init, heartbeat, footstep, click, scrape, whisper, stinger, tension, suspend, resume };
})();
