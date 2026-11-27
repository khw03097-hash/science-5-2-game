/*
 * 아주 작은 QR 코드 생성기
 * 바이트 모드 · 오류 정정 수준 M · 버전 1~9 (주소 180바이트 안팎까지)
 * 접속 주소를 QR로 보여 주는 용도라서 필요한 기능만 넣었어요. 외부 라이브러리는 쓰지 않아요.
 * (버전 10부터는 글자 수 칸이 16비트로 바뀌므로 9에서 멈춰요)
 */
(function (root) {
  'use strict';

  // 버전 1~9, 오류 정정 수준 M
  const ECC_PER_BLOCK = [10, 16, 26, 18, 24, 16, 18, 22, 22];
  const NUM_BLOCKS = [1, 1, 1, 2, 2, 4, 4, 4, 5];
  const MAX_VERSION = ECC_PER_BLOCK.length;
  const FORMAT_BITS_M = 0; // 오류 정정 수준 M의 형식 비트

  /* ---- 리드-솔로몬 오류 정정 (GF(256), 다항식 0x11D) ---- */

  function gfMultiply(x, y) {
    let z = 0;
    for (let i = 7; i >= 0; i--) {
      z = (z << 1) ^ ((z >>> 7) * 0x11d);
      z ^= ((y >>> i) & 1) * x;
    }
    return z;
  }

  function rsGenerator(degree) {
    const result = new Array(degree).fill(0);
    result[degree - 1] = 1;
    let root = 1;
    for (let i = 0; i < degree; i++) {
      for (let j = 0; j < degree; j++) {
        result[j] = gfMultiply(result[j], root);
        if (j + 1 < degree) result[j] ^= result[j + 1];
      }
      root = gfMultiply(root, 0x02);
    }
    return result;
  }

  function rsRemainder(data, divisor) {
    const result = divisor.map(() => 0);
    for (const b of data) {
      const factor = b ^ result.shift();
      result.push(0);
      divisor.forEach((coef, i) => {
        result[i] ^= gfMultiply(coef, factor);
      });
    }
    return result;
  }

  /* ---- 크기·용량 ---- */

  function numRawCodewords(version) {
    let bits = (16 * version + 128) * version + 64;
    if (version >= 2) {
      const numAlign = Math.floor(version / 7) + 2;
      bits -= (25 * numAlign - 10) * numAlign - 55;
      if (version >= 7) bits -= 36; // 버전 정보 영역
    }
    return Math.floor(bits / 8);
  }

  /* ---- 데이터 → 코드워드 (오류 정정 포함, 블록 섞기) ---- */

  function buildCodewords(bytes, version) {
    const raw = numRawCodewords(version);
    const numBlocks = NUM_BLOCKS[version - 1];
    const eccLen = ECC_PER_BLOCK[version - 1];
    const dataLen = raw - numBlocks * eccLen;

    const bits = [];
    const put = (value, len) => {
      for (let i = len - 1; i >= 0; i--) bits.push((value >>> i) & 1);
    };
    put(0b0100, 4); // 바이트 모드
    put(bytes.length, 8);
    bytes.forEach((b) => put(b, 8));
    put(0, Math.min(4, dataLen * 8 - bits.length)); // 종료 패턴
    put(0, (8 - (bits.length % 8)) % 8);
    for (let pad = 0xec; bits.length < dataLen * 8; pad ^= 0xec ^ 0x11) put(pad, 8);

    const data = [];
    for (let i = 0; i < bits.length; i += 8) data.push(parseInt(bits.slice(i, i + 8).join(''), 2));

    const numShortBlocks = numBlocks - (raw % numBlocks);
    const shortBlockLen = Math.floor(raw / numBlocks);
    const divisor = rsGenerator(eccLen);
    const blocks = [];
    for (let i = 0, k = 0; i < numBlocks; i++) {
      const chunk = data.slice(k, k + shortBlockLen - eccLen + (i < numShortBlocks ? 0 : 1));
      k += chunk.length;
      const ecc = rsRemainder(chunk, divisor);
      if (i < numShortBlocks) chunk.push(0);
      blocks.push(chunk.concat(ecc));
    }

    const result = [];
    for (let i = 0; i < blocks[0].length; i++) {
      blocks.forEach((block, j) => {
        if (i !== shortBlockLen - eccLen || j >= numShortBlocks) result.push(block[i]);
      });
    }
    return result;
  }

  /* ---- 모듈(점) 배치 ---- */

  function encode(text) {
    const bytes = Array.from(new TextEncoder().encode(text));
    let version = 0;
    for (let v = 1; v <= MAX_VERSION; v++) {
      const dataLen = numRawCodewords(v) - NUM_BLOCKS[v - 1] * ECC_PER_BLOCK[v - 1];
      if (12 + bytes.length * 8 <= dataLen * 8) {
        version = v;
        break;
      }
    }
    if (!version) throw new Error('QR 코드로 만들기에는 주소가 너무 길어요.');

    const size = version * 4 + 17;
    const modules = Array.from({ length: size }, () => new Array(size).fill(false));
    const isFunction = Array.from({ length: size }, () => new Array(size).fill(false));

    const setFunction = (x, y, dark) => {
      modules[y][x] = dark;
      isFunction[y][x] = true;
    };
    const getBit = (value, i) => ((value >>> i) & 1) !== 0;

    // 타이밍 패턴
    for (let i = 0; i < size; i++) {
      setFunction(6, i, i % 2 === 0);
      setFunction(i, 6, i % 2 === 0);
    }
    // 위치 찾기 패턴 (세 모서리)
    const drawFinder = (cx, cy) => {
      for (let dy = -4; dy <= 4; dy++) {
        for (let dx = -4; dx <= 4; dx++) {
          const dist = Math.max(Math.abs(dx), Math.abs(dy));
          const x = cx + dx;
          const y = cy + dy;
          if (x >= 0 && x < size && y >= 0 && y < size) setFunction(x, y, dist !== 2 && dist !== 4);
        }
      }
    };
    drawFinder(3, 3);
    drawFinder(size - 4, 3);
    drawFinder(3, size - 4);
    // 정렬 패턴: 버전 2~6은 오른쪽 아래 하나, 7~9는 3x3 격자(위치 찾기 패턴과 겹치는 세 곳 제외)
    const alignPositions = (() => {
      if (version === 1) return [];
      const numAlign = Math.floor(version / 7) + 2;
      const step = Math.ceil((version * 4 + 4) / (numAlign * 2 - 2)) * 2;
      const result = [6];
      for (let pos = size - 7; result.length < numAlign; pos -= step) result.splice(1, 0, pos);
      return result;
    })();
    const last = alignPositions.length - 1;
    alignPositions.forEach((cy, i) => {
      alignPositions.forEach((cx, j) => {
        if ((i === 0 && j === 0) || (i === 0 && j === last) || (i === last && j === 0)) return;
        for (let dy = -2; dy <= 2; dy++) {
          for (let dx = -2; dx <= 2; dx++) {
            setFunction(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
          }
        }
      });
    });

    // 버전 정보 (버전 7 이상): 오른쪽 위·왼쪽 아래 6x3 칸 두 곳
    if (version >= 7) {
      let rem = version;
      for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
      const bits = (version << 12) | rem;
      for (let i = 0; i < 18; i++) {
        const dark = getBit(bits, i);
        const a = size - 11 + (i % 3);
        const b = Math.floor(i / 3);
        setFunction(a, b, dark);
        setFunction(b, a, dark);
      }
    }

    const drawFormat = (mask) => {
      const data = (FORMAT_BITS_M << 3) | mask;
      let rem = data;
      for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
      const bits = ((data << 10) | rem) ^ 0x5412;
      for (let i = 0; i <= 5; i++) setFunction(8, i, getBit(bits, i));
      setFunction(8, 7, getBit(bits, 6));
      setFunction(8, 8, getBit(bits, 7));
      setFunction(7, 8, getBit(bits, 8));
      for (let i = 9; i < 15; i++) setFunction(14 - i, 8, getBit(bits, i));
      for (let i = 0; i < 8; i++) setFunction(size - 1 - i, 8, getBit(bits, i));
      for (let i = 8; i < 15; i++) setFunction(8, size - 15 + i, getBit(bits, i));
      setFunction(8, size - 8, true); // 항상 어두운 점
    };
    drawFormat(0); // 형식 영역을 먼저 '고정 영역'으로 표시

    // 코드워드를 지그재그로 채움
    const codewords = buildCodewords(bytes, version);
    let bitIndex = 0;
    for (let right = size - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (let vert = 0; vert < size; vert++) {
        for (let j = 0; j < 2; j++) {
          const x = right - j;
          const upward = ((right + 1) & 2) === 0;
          const y = upward ? size - 1 - vert : vert;
          if (!isFunction[y][x] && bitIndex < codewords.length * 8) {
            modules[y][x] = getBit(codewords[bitIndex >>> 3], 7 - (bitIndex & 7));
            bitIndex++;
          }
        }
      }
    }

    // 8가지 마스크 중 점수(읽기 쉬운 정도)가 가장 좋은 것을 고름
    const applyMask = (mask) => {
      for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
          let invert;
          switch (mask) {
            case 0: invert = (x + y) % 2 === 0; break;
            case 1: invert = y % 2 === 0; break;
            case 2: invert = x % 3 === 0; break;
            case 3: invert = (x + y) % 3 === 0; break;
            case 4: invert = (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0; break;
            case 5: invert = ((x * y) % 2) + ((x * y) % 3) === 0; break;
            case 6: invert = (((x * y) % 2) + ((x * y) % 3)) % 2 === 0; break;
            default: invert = (((x + y) % 2) + ((x * y) % 3)) % 2 === 0;
          }
          if (!isFunction[y][x] && invert) modules[y][x] = !modules[y][x];
        }
      }
    };

    let bestMask = 0;
    let bestScore = Infinity;
    for (let mask = 0; mask < 8; mask++) {
      applyMask(mask);
      drawFormat(mask);
      const score = penalty(modules, size);
      if (score < bestScore) {
        bestScore = score;
        bestMask = mask;
      }
      applyMask(mask); // 되돌리기
    }
    applyMask(bestMask);
    drawFormat(bestMask);

    return { size, version, mask: bestMask, modules };
  }

  function penalty(modules, size) {
    let score = 0;

    // 규칙 1: 같은 색이 5개 이상 이어질 때
    for (let a = 0; a < size; a++) {
      for (const byRow of [true, false]) {
        let run = 1;
        for (let b = 1; b < size; b++) {
          const cur = byRow ? modules[a][b] : modules[b][a];
          const prev = byRow ? modules[a][b - 1] : modules[b - 1][a];
          if (cur === prev) {
            run++;
            if (run === 5) score += 3;
            else if (run > 5) score++;
          } else run = 1;
        }
      }
    }

    // 규칙 2: 같은 색 2x2 블록
    for (let y = 0; y < size - 1; y++) {
      for (let x = 0; x < size - 1; x++) {
        const c = modules[y][x];
        if (c === modules[y][x + 1] && c === modules[y + 1][x] && c === modules[y + 1][x + 1]) score += 3;
      }
    }

    // 규칙 3: 위치 찾기 패턴(1:1:3:1:1)과 비슷한 줄무늬
    const finderLike = [true, false, true, true, true, false, true];
    const light = (line, i) => i < 0 || i >= size || !line(i);
    for (let a = 0; a < size; a++) {
      for (const byRow of [true, false]) {
        const line = byRow ? (i) => modules[a][i] : (i) => modules[i][a];
        for (let s = 0; s + 7 <= size; s++) {
          if (!finderLike.every((dark, k) => line(s + k) === dark)) continue;
          const lightBefore = [1, 2, 3, 4].every((k) => light(line, s - k));
          const lightAfter = [0, 1, 2, 3].every((k) => light(line, s + 7 + k));
          if (lightBefore || lightAfter) score += 40;
        }
      }
    }

    // 규칙 4: 어두운 점과 밝은 점의 비율
    let dark = 0;
    for (const row of modules) for (const m of row) if (m) dark++;
    const total = size * size;
    score += (Math.ceil(Math.abs(dark * 20 - total * 10) / total) - 1) * 10;

    return score;
  }

  /* ---- 화면에 그리기용 SVG ---- */

  function toSvg(qr, { border = 4, dark = '#000', light = '#fff' } = {}) {
    const dim = qr.size + border * 2;
    let path = '';
    for (let y = 0; y < qr.size; y++) {
      for (let x = 0; x < qr.size; x++) {
        if (qr.modules[y][x]) path += `M${x + border},${y + border}h1v1h-1z`;
      }
    }
    return (
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${dim} ${dim}" shape-rendering="crispEdges" role="img" aria-label="접속 QR 코드">` +
      `<rect width="100%" height="100%" fill="${light}"/><path d="${path}" fill="${dark}"/></svg>`
    );
  }

  const api = { encode, toSvg };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.QR = api;
})(typeof window !== 'undefined' ? window : globalThis);
