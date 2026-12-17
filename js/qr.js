/* 앱팩마블 — 초대 QR 코드 생성기 (외부 라이브러리·서버 호출 없음)
 *
 * 브라우저 안에서만 QR(모델2, 바이트 모드, 오류정정 M)을 만들고 캔버스에 그린다.
 * 버전 1~10(최대 214바이트)까지 자동 선택. 초대 링크 길이(약 60자)에 충분하다.
 *
 * 사용: MB_QR.draw(canvasEl, 'https://…/play/?q=…', { size: 200, quiet: 4 })
 */
window.MB_QR = (function () {
  'use strict';

  /* ── GF(256) ── */
  var EXP = new Array(512), LOG = new Array(256);
  (function () {
    var x = 1;
    for (var i = 0; i < 255; i++) { EXP[i] = x; LOG[x] = i; x <<= 1; if (x & 0x100) x ^= 0x11d; }
    for (var j = 255; j < 512; j++) EXP[j] = EXP[j - 255];
  })();
  function gmul(a, b) { return (a === 0 || b === 0) ? 0 : EXP[LOG[a] + LOG[b]]; }

  /* ── RS 블록 표 (버전 1~10, 오류정정 M) : [블록 수, 블록당 데이터 코드워드, 블록당 ECC] ── */
  var RS_M = {
    1: [[1, 16, 10]],
    2: [[1, 28, 16]],
    3: [[1, 44, 26]],
    4: [[2, 32, 18]],
    5: [[2, 43, 24]],
    6: [[4, 27, 16]],
    7: [[4, 31, 18]],
    8: [[2, 38, 22], [2, 39, 22]],
    9: [[3, 36, 22], [2, 37, 22]],
    10: [[4, 43, 26], [1, 44, 26]]
  };
  var ALIGN = {
    1: [], 2: [6, 18], 3: [6, 22], 4: [6, 26], 5: [6, 30],
    6: [6, 34], 7: [6, 22, 38], 8: [6, 24, 42], 9: [6, 26, 46], 10: [6, 28, 50]
  };
  var ECC_FORMAT_BITS_M = 0; // L=1, M=0, Q=3, H=2

  function blocksOf(version) { return RS_M[version]; }
  function dataCapacity(version) {
    var b = blocksOf(version), n = 0;
    for (var i = 0; i < b.length; i++) n += b[i][0] * b[i][1];
    return n; // 데이터 코드워드 수
  }

  /* ── 비트 버퍼 ── */
  function Bits() { this.a = []; }
  Bits.prototype.put = function (val, len) {
    for (var i = len - 1; i >= 0; i--) this.a.push((val >>> i) & 1);
  };
  Bits.prototype.len = function () { return this.a.length; };

  function utf8Bytes(str) {
    if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(str);
    var out = [], s = unescape(encodeURIComponent(str));
    for (var i = 0; i < s.length; i++) out.push(s.charCodeAt(i));
    return out;
  }

  /* ── 리드 솔로몬 ── */
  function genPoly(deg) {
    var g = [1];
    for (var i = 0; i < deg; i++) {
      var next = new Array(g.length + 1);
      for (var k = 0; k < next.length; k++) next[k] = 0;
      for (var j = 0; j < g.length; j++) {
        next[j] ^= g[j];
        next[j + 1] ^= gmul(g[j], EXP[i]);
      }
      g = next;
    }
    return g; // 최고차항이 index 0
  }
  function rsEncode(data, eccLen) {
    var gen = genPoly(eccLen);
    var res = new Array(eccLen);
    for (var i = 0; i < eccLen; i++) res[i] = 0;
    for (var d = 0; d < data.length; d++) {
      var factor = data[d] ^ res[0];
      for (var s = 0; s < eccLen - 1; s++) res[s] = res[s + 1];
      res[eccLen - 1] = 0;
      if (factor) for (var j = 0; j < eccLen; j++) res[j] ^= gmul(gen[j + 1], factor);
    }
    return res;
  }

  /* ── 데이터 코드워드 만들기 ── */
  function makeCodewords(bytes, version) {
    var cap = dataCapacity(version);
    var bits = new Bits();
    bits.put(4, 4);                      // 바이트 모드
    bits.put(bytes.length, version < 10 ? 8 : 16);
    for (var i = 0; i < bytes.length; i++) bits.put(bytes[i], 8);
    var capBits = cap * 8;
    var term = Math.min(4, capBits - bits.len());
    if (term > 0) bits.put(0, term);
    while (bits.len() % 8 !== 0) bits.a.push(0);
    var pads = [0xEC, 0x11], pi = 0;
    while (bits.len() < capBits) bits.put(pads[pi++ % 2], 8);

    var data = [];
    for (var k = 0; k < bits.len(); k += 8) {
      var v = 0;
      for (var b = 0; b < 8; b++) v = (v << 1) | bits.a[k + b];
      data.push(v);
    }

    // 블록 분할 + ECC
    var spec = blocksOf(version), blocks = [], offset = 0;
    for (var s = 0; s < spec.length; s++) {
      var count = spec[s][0], dLen = spec[s][1], eLen = spec[s][2];
      for (var c = 0; c < count; c++) {
        var chunk = data.slice(offset, offset + dLen);
        offset += dLen;
        blocks.push({ d: chunk, e: rsEncode(chunk, eLen) });
      }
    }
    // 인터리브
    var maxD = 0, maxE = 0;
    blocks.forEach(function (bl) { maxD = Math.max(maxD, bl.d.length); maxE = Math.max(maxE, bl.e.length); });
    var out = [];
    for (var i2 = 0; i2 < maxD; i2++) {
      for (var bi = 0; bi < blocks.length; bi++) {
        if (i2 < blocks[bi].d.length) out.push(blocks[bi].d[i2]);
      }
    }
    for (var i3 = 0; i3 < maxE; i3++) {
      for (var bj = 0; bj < blocks.length; bj++) {
        if (i3 < blocks[bj].e.length) out.push(blocks[bj].e[i3]);
      }
    }
    return out;
  }

  /* ── 행렬 ── */
  function getBit(v, i) { return ((v >>> i) & 1) !== 0; }

  function buildMatrix(version, codewords) {
    var size = version * 4 + 17;
    var mod = [], fn = [];
    for (var y = 0; y < size; y++) {
      mod.push(new Array(size));
      fn.push(new Array(size));
      for (var x = 0; x < size; x++) { mod[y][x] = false; fn[y][x] = false; }
    }
    function setFn(x, y, dark) {
      if (x < 0 || y < 0 || x >= size || y >= size) return;
      mod[y][x] = !!dark; fn[y][x] = true;
    }

    // 타이밍
    for (var i = 0; i < size; i++) { setFn(6, i, i % 2 === 0); setFn(i, 6, i % 2 === 0); }

    // 파인더 (모서리 3곳)
    function finder(cx, cy) {
      for (var dy = -4; dy <= 4; dy++) {
        for (var dx = -4; dx <= 4; dx++) {
          var dist = Math.max(Math.abs(dx), Math.abs(dy));
          setFn(cx + dx, cy + dy, dist !== 2 && dist !== 4);
        }
      }
    }
    finder(3, 3); finder(size - 4, 3); finder(3, size - 4);

    // 얼라인먼트
    var pos = ALIGN[version], n = pos.length;
    for (var a = 0; a < n; a++) {
      for (var b = 0; b < n; b++) {
        if ((a === 0 && b === 0) || (a === 0 && b === n - 1) || (a === n - 1 && b === 0)) continue;
        for (var dy2 = -2; dy2 <= 2; dy2++) {
          for (var dx2 = -2; dx2 <= 2; dx2++) {
            setFn(pos[a] + dx2, pos[b] + dy2, Math.max(Math.abs(dx2), Math.abs(dy2)) !== 1);
          }
        }
      }
    }

    // 포맷 자리(더미)
    function formatBits(mask) {
      var data = (ECC_FORMAT_BITS_M << 3) | mask;
      var rem = data;
      for (var i5 = 0; i5 < 10; i5++) rem = (rem << 1) ^ (((rem >>> 9) & 1) * 0x537);
      return ((data << 10) | (rem & 0x3FF)) ^ 0x5412;
    }
    function drawFormat(mask) {
      var bits = formatBits(mask);
      for (var i6 = 0; i6 <= 5; i6++) setFn(8, i6, getBit(bits, i6));
      setFn(8, 7, getBit(bits, 6));
      setFn(8, 8, getBit(bits, 7));
      setFn(7, 8, getBit(bits, 8));
      for (var i7 = 9; i7 < 15; i7++) setFn(14 - i7, 8, getBit(bits, i7));
      for (var i8 = 0; i8 < 8; i8++) setFn(size - 1 - i8, 8, getBit(bits, i8));
      for (var i9 = 8; i9 < 15; i9++) setFn(8, size - 15 + i9, getBit(bits, i9));
      setFn(8, size - 8, true);
    }
    drawFormat(0);

    // 버전 정보 (v7 이상)
    if (version >= 7) {
      var rem = version;
      for (var i4 = 0; i4 < 12; i4++) rem = (rem << 1) ^ (((rem >>> 11) & 1) * 0x1F25);
      var vbits = (version << 12) | (rem & 0xFFF);
      for (var i10 = 0; i10 < 18; i10++) {
        var bit = getBit(vbits, i10);
        var aa = size - 11 + (i10 % 3), bb = Math.floor(i10 / 3);
        setFn(aa, bb, bit);
        setFn(bb, aa, bit);
      }
    }

    // 데이터 배치
    var idx = 0, totalBits = codewords.length * 8;
    for (var right = size - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (var vert = 0; vert < size; vert++) {
        for (var j = 0; j < 2; j++) {
          var xx = right - j;
          var upward = ((right + 1) & 2) === 0;
          var yy = upward ? size - 1 - vert : vert;
          if (!fn[yy][xx] && idx < totalBits) {
            mod[yy][xx] = getBit(codewords[idx >>> 3], 7 - (idx & 7));
            idx++;
          }
        }
      }
    }

    function applyMask(mask) {
      for (var y2 = 0; y2 < size; y2++) {
        for (var x2 = 0; x2 < size; x2++) {
          if (fn[y2][x2]) continue;
          var inv;
          switch (mask) {
            case 0: inv = (x2 + y2) % 2 === 0; break;
            case 1: inv = y2 % 2 === 0; break;
            case 2: inv = x2 % 3 === 0; break;
            case 3: inv = (x2 + y2) % 3 === 0; break;
            case 4: inv = (Math.floor(x2 / 3) + Math.floor(y2 / 2)) % 2 === 0; break;
            case 5: inv = ((x2 * y2) % 2) + ((x2 * y2) % 3) === 0; break;
            case 6: inv = (((x2 * y2) % 2) + ((x2 * y2) % 3)) % 2 === 0; break;
            default: inv = (((x2 + y2) % 2) + ((x2 * y2) % 3)) % 2 === 0; break;
          }
          if (inv) mod[y2][x2] = !mod[y2][x2];
        }
      }
    }

    // 간단한 페널티(연속·2x2·흑백 비율)로 마스크 선택
    function penalty() {
      var score = 0;
      for (var y3 = 0; y3 < size; y3++) {
        var runR = 1;
        for (var x3 = 1; x3 < size; x3++) {
          if (mod[y3][x3] === mod[y3][x3 - 1]) { runR++; if (runR === 5) score += 3; else if (runR > 5) score++; }
          else runR = 1;
        }
        var runC = 1;
        for (var x4 = 1; x4 < size; x4++) {
          if (mod[x4][y3] === mod[x4 - 1][y3]) { runC++; if (runC === 5) score += 3; else if (runC > 5) score++; }
          else runC = 1;
        }
      }
      for (var y4 = 0; y4 < size - 1; y4++) {
        for (var x5 = 0; x5 < size - 1; x5++) {
          var c = mod[y4][x5];
          if (c === mod[y4][x5 + 1] && c === mod[y4 + 1][x5] && c === mod[y4 + 1][x5 + 1]) score += 3;
        }
      }
      // 파인더 모양(1:1:3:1:1 + 양옆 4칸 밝음)이 우연히 생긴 곳
      var P1 = '10111010000', P2 = '00001011101';
      function lineScore(line) {
        var s = '0000' + line + '0000', add = 0, i;
        for (i = 0; i + 11 <= s.length; i++) {
          var seg = s.substr(i, 11);
          if (seg === P1 || seg === P2) add += 40;
        }
        return add;
      }
      for (var y6 = 0; y6 < size; y6++) {
        var rowStr = '', colStr = '';
        for (var x7 = 0; x7 < size; x7++) {
          rowStr += mod[y6][x7] ? '1' : '0';
          colStr += mod[x7][y6] ? '1' : '0';
        }
        score += lineScore(rowStr) + lineScore(colStr);
      }
      var dark = 0;
      for (var y5 = 0; y5 < size; y5++) for (var x6 = 0; x6 < size; x6++) if (mod[y5][x6]) dark++;
      var total = size * size;
      var k = Math.ceil(Math.abs(dark * 20 - total * 10) / total) * 10;
      score += Math.floor(k / 10) * 10;
      return score;
    }

    var bestMask = 0, bestScore = Infinity, bestMatrix = null;
    for (var mask = 0; mask < 8; mask++) {
      applyMask(mask);
      drawFormat(mask);
      var sc = penalty();
      if (sc < bestScore) {
        bestScore = sc;
        bestMask = mask;
        bestMatrix = mod.map(function (row) { return row.slice(); });
      }
      applyMask(mask); // 되돌리기
    }
    return { size: size, modules: bestMatrix, mask: bestMask };
  }

  function encode(text) {
    var bytes = utf8Bytes(String(text));
    var version = 0;
    for (var v = 1; v <= 10; v++) {
      // 모드(4bit) + 문자수(8bit) = 12bit
      if (dataCapacity(v) - 2 >= bytes.length) { version = v; break; }
    }
    if (!version) throw new Error('too_long');
    return buildMatrix(version, makeCodewords(bytes, version));
  }

  /* ── 캔버스에 그리기 ── */
  function draw(canvas, text, opts) {
    if (!canvas) return null;
    opts = opts || {};
    var qr = encode(text);
    var quiet = opts.quiet === undefined ? 4 : opts.quiet;
    var modules = qr.size + quiet * 2;
    var target = opts.size || 200;
    var scale = Math.max(1, Math.floor(target / modules));
    var px = modules * scale;

    canvas.width = px;
    canvas.height = px;
    canvas.style.width = Math.min(target, px) + 'px';
    canvas.style.height = Math.min(target, px) + 'px';
    canvas.setAttribute('role', 'img');
    canvas.setAttribute('aria-label', '앱팩마블 초대 QR 코드');

    var ctx = canvas.getContext('2d');
    if (!ctx) return qr;
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, px, px);
    ctx.fillStyle = '#191F28';
    for (var y = 0; y < qr.size; y++) {
      for (var x = 0; x < qr.size; x++) {
        if (qr.modules[y][x]) ctx.fillRect((x + quiet) * scale, (y + quiet) * scale, scale, scale);
      }
    }
    return qr;
  }

  /* 디버그·테스트용: 모듈 문자열 */
  function matrix(text) {
    var qr = encode(text);
    var rows = [];
    for (var y = 0; y < qr.size; y++) {
      var s = '';
      for (var x = 0; x < qr.size; x++) s += qr.modules[y][x] ? '1' : '0';
      rows.push(s);
    }
    return { size: qr.size, mask: qr.mask, rows: rows };
  }

  return { encode: encode, draw: draw, matrix: matrix };
})();
