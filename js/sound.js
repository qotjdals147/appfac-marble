// 앱팩마블 사운드 — Web Audio API 자체 신스(외부 음원 0 · 저작권 100% 무관)
//   BGM: 밝고 경쾌한 32스텝 멜로디+베이스 루프 / SFX: 주사위·이동·매입·건설·월급·카드·통행료·더블·승리
//   - 브라우저 정책상 첫 클릭/터치/키 입력에서 AudioContext 를 깨워(unlock) BGM 을 시작한다.
//   - 미지원/일시정지/생성 실패 시에도 절대 예외를 던지지 않는다.
//   - ON/OFF 상태는 localStorage(mb_bgm / mb_sfx)에 저장.
(function () {
  'use strict';
  var AC = null, master = null, bgmGain = null, sfxGain = null;
  var bgmOn = true, sfxOn = true;
  try {
    bgmOn = localStorage.getItem('mb_bgm') !== '0';
    sfxOn = localStorage.getItem('mb_sfx') !== '0';
  } catch (e) { /* ignore */ }

  function now() { try { return AC ? AC.currentTime : 0; } catch (e) { return 0; } }
  // 내부 의사난수 — 게임 로직(Math.random)과 섞이지 않도록 별도 LCG 사용
  var _seed = 987654321;
  function rnd() { _seed = (_seed * 1664525 + 1013904223) >>> 0; return _seed / 4294967296; }

  function ensure() {
    if (AC) return AC;
    try {
      var Ctor = window.AudioContext || window.webkitAudioContext;
      if (!Ctor) return null;
      AC = new Ctor();
      master = AC.createGain(); master.gain.value = 0.85; master.connect(AC.destination);
      bgmGain = AC.createGain(); bgmGain.gain.value = 0.13; bgmGain.connect(master);
      sfxGain = AC.createGain(); sfxGain.gain.value = 0.5; sfxGain.connect(master);
    } catch (e) { AC = null; }
    return AC;
  }

  function tone(freq, start, dur, type, vol, dest, slideTo) {
    try {
      if (!AC) return;
      var o = AC.createOscillator(), g = AC.createGain();
      o.type = type || 'sine';
      o.frequency.setValueAtTime(freq, start);
      if (slideTo) o.frequency.exponentialRampToValueAtTime(Math.max(30, slideTo), start + dur);
      g.gain.setValueAtTime(0.0001, start);
      g.gain.exponentialRampToValueAtTime(Math.max(0.0002, vol), start + Math.min(0.02, dur * 0.25));
      g.gain.exponentialRampToValueAtTime(0.0001, start + dur);
      o.connect(g); g.connect(dest || sfxGain);
      o.start(start); o.stop(start + dur + 0.04);
    } catch (e) { /* ignore */ }
  }

  function noise(start, dur, vol, filterFreq) {
    try {
      if (!AC) return;
      var len = Math.max(1, Math.floor(AC.sampleRate * dur));
      var buf = AC.createBuffer(1, len, AC.sampleRate);
      var d = buf.getChannelData(0);
      for (var i = 0; i < len; i++) d[i] = (rnd() * 2 - 1) * (1 - i / len);
      var src = AC.createBufferSource(); src.buffer = buf;
      var f = AC.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = filterFreq || 2200; f.Q.value = 0.9;
      var g = AC.createGain(); g.gain.value = vol || 0.25;
      src.connect(f); f.connect(g); g.connect(sfxGain);
      src.start(start);
    } catch (e) { /* ignore */ }
  }

  // ── 배경음악 (자체 작곡 32스텝 루프 · C장조 밝은 멜로디) ──────────────
  var STEP_T = 0.215;
  var MEL = [
    523.25, 659.25, 783.99, 659.25, 880.00, 783.99, 659.25, 587.33,
    659.25, 783.99, 880.00, 1046.50, 880.00, 783.99, 659.25, 587.33,
    523.25, 0, 659.25, 783.99, 880.00, 0, 783.99, 659.25,
    587.33, 659.25, 783.99, 659.25, 523.25, 0, 523.25, 0,
  ];
  var BASS = [
    130.81, 0, 0, 0, 164.81, 0, 0, 0, 174.61, 0, 0, 0, 196.00, 0, 146.83, 0,
    130.81, 0, 0, 0, 164.81, 0, 0, 0, 174.61, 0, 0, 0, 196.00, 0, 130.81, 0,
  ];
  var bgmTimer = null, nextT = 0, bgmStep = 0;

  function scheduleBgm() {
    try {
      if (!AC || !bgmOn || AC.state !== 'running') return;
      while (nextT < AC.currentTime + 0.4) {
        var m = MEL[bgmStep % MEL.length], b = BASS[bgmStep % BASS.length];
        if (m) {
          tone(m, nextT, STEP_T * 0.9, 'triangle', 0.16, bgmGain);
          tone(m * 2, nextT, STEP_T * 0.45, 'sine', 0.045, bgmGain);
        }
        if (b) tone(b, nextT, STEP_T * 1.7, 'sine', 0.22, bgmGain);
        if (bgmStep % 4 === 2) noise(nextT, 0.03, 0.05, 6000);
        nextT += STEP_T; bgmStep++;
      }
    } catch (e) { /* ignore */ }
  }
  function startBgm() {
    try {
      if (!bgmOn || !AC || bgmTimer) return;
      if (AC.state !== 'running') return;
      nextT = AC.currentTime + 0.08;
      bgmTimer = setInterval(scheduleBgm, 120);
      scheduleBgm();
    } catch (e) { /* ignore */ }
  }
  function stopBgm() {
    try { if (bgmTimer) clearInterval(bgmTimer); } catch (e) { /* ignore */ }
    bgmTimer = null;
  }

  var unlockBound = false;
  function unlock() {
    try {
      ensure();
      if (!AC) return;
      if (AC.state === 'suspended' && AC.resume) {
        var p = AC.resume();
        if (p && p.then) p.then(function () { if (bgmOn) startBgm(); }).catch(function () {});
      } else if (bgmOn) startBgm();
    } catch (e) { /* ignore */ }
  }
  if (!unlockBound) {
    unlockBound = true;
    try {
      ['pointerdown', 'keydown', 'touchstart'].forEach(function (ev) {
        document.addEventListener(ev, function () { unlock(); }, true);
      });
      document.addEventListener('visibilitychange', function () {
        if (document.hidden) stopBgm(); else if (bgmOn) startBgm();
      });
    } catch (e) { /* ignore */ }
  }

  // ── 효과음 ─────────────────────────────────────────────────────────
  function chime(freqs, gap, dur, type, vol) {
    var t = now() + 0.012;
    for (var i = 0; i < freqs.length; i++) tone(freqs[i], t + i * gap, dur || 0.2, type || 'triangle', vol || 0.28, sfxGain);
  }
  var SFX = {
    dice: function () { // 주사위 구르는 소리 — 다다닥
      var t = now() + 0.01;
      for (var i = 0; i < 6; i++) {
        var tt = t + i * 0.07 + rnd() * 0.015;
        noise(tt, 0.045, 0.22, 1800 + rnd() * 900);
        tone(220 + rnd() * 90, tt, 0.03, 'square', 0.06, sfxGain);
      }
    },
    step: function () { tone(540 + rnd() * 70, now() + 0.004, 0.065, 'triangle', 0.26, sfxGain, 660); },
    buy: function () { chime([523.25, 659.25, 783.99], 0.075, 0.22, 'triangle', 0.28); },
    build: function () { chime([440, 554.37, 659.25, 880], 0.07, 0.2, 'triangle', 0.26); },
    salary: function () { chime([987.77, 1318.51, 987.77], 0.075, 0.2, 'square', 0.1); chime([987.77, 1318.51], 0.085, 0.24, 'triangle', 0.24); },
    card: function () { var t = now() + 0.01; noise(t, 0.18, 0.15, 3200); chime([880, 1174.66, 1567.98], 0.06, 0.16, 'sine', 0.2); },
    toll: function () { chime([392, 329.63, 261.63], 0.08, 0.2, 'square', 0.13); },
    double: function () { chime([659.25, 880], 0.07, 0.18, 'triangle', 0.28); try { setTimeout(function () { chime([880, 1174.66], 0.06, 0.2, 'triangle', 0.22); }, 130); } catch (e) {} },
    win: function () {
      var t = now() + 0.02, seq = [523.25, 659.25, 783.99, 1046.5, 1318.51];
      for (var i = 0; i < seq.length; i++) {
        tone(seq[i], t + i * 0.13, i === seq.length - 1 ? 0.6 : 0.2, 'triangle', 0.3, sfxGain);
        tone(seq[i] / 2, t + i * 0.13, 0.2, 'sine', 0.15, sfxGain);
      }
      chime([523.25, 659.25, 783.99, 1046.5], 0.02, 0.7, 'sine', 0.12);
    },
    turn: function () { chime([440, 554.37], 0.07, 0.14, 'sine', 0.16); },
  };

  function play(name) {
    try {
      if (!sfxOn || !AC || AC.state !== 'running') return;
      var fn = SFX[name];
      if (fn) fn();
    } catch (e) { /* ignore */ }
  }

  function persist() {
    try {
      localStorage.setItem('mb_bgm', bgmOn ? '1' : '0');
      localStorage.setItem('mb_sfx', sfxOn ? '1' : '0');
    } catch (e) { /* ignore */ }
  }
  function updateButtons() {
    try {
      var b1 = document.getElementById('btnBgm'), b2 = document.getElementById('btnSfx');
      if (b1) {
        b1.classList.toggle('off', !bgmOn);
        b1.setAttribute('aria-pressed', bgmOn ? 'true' : 'false');
        b1.title = bgmOn ? '배경음악 끄기' : '배경음악 켜기';
        var ic1 = b1.querySelector('.snd-ic'); if (ic1) ic1.textContent = '🎵';
      }
      if (b2) {
        b2.classList.toggle('off', !sfxOn);
        b2.setAttribute('aria-pressed', sfxOn ? 'true' : 'false');
        b2.title = sfxOn ? '효과음 끄기' : '효과음 켜기';
        var ic2 = b2.querySelector('.snd-ic'); if (ic2) ic2.textContent = sfxOn ? '🔊' : '🔇';
      }
    } catch (e) { /* ignore */ }
  }
  function setBgm(v) {
    bgmOn = !!v; persist();
    try {
      if (bgmOn) { ensure(); unlock(); if (AC && AC.state === 'running') startBgm(); } else stopBgm();
    } catch (e) { /* ignore */ }
    updateButtons();
  }
  function setSfx(v) {
    sfxOn = !!v; persist();
    try { if (sfxOn) { ensure(); unlock(); play('step'); } } catch (e) { /* ignore */ }
    updateButtons();
  }
  function toggleBgm() { setBgm(!bgmOn); }
  function toggleSfx() { setSfx(!sfxOn); }

  try { document.addEventListener('DOMContentLoaded', updateButtons); } catch (e) { /* ignore */ }
  window.MB_Sound = {
    play: play, unlock: unlock, toggleBgm: toggleBgm, toggleSfx: toggleSfx, setBgm: setBgm, setSfx: setSfx,
    bgmOn: function () { return bgmOn; }, sfxOn: function () { return sfxOn; },
    supported: function () { return !!(window.AudioContext || window.webkitAudioContext); },
    ctxState: function () { try { return AC ? AC.state : 'none'; } catch (e) { return 'none'; } },
    updateButtons: updateButtons,
  };
})();
