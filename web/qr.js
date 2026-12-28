/* Self-contained ISO/IEC 18004 QR Code SVG generator (Byte mode, ECC Level M, Versions 1-12). */
(() => {
  const GF_EXP = new Uint8Array(512);
  const GF_LOG = new Uint8Array(256);
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];

  function gfMul(a, b) {
    if (a === 0 || b === 0) return 0;
    return GF_EXP[GF_LOG[a] + GF_LOG[b]];
  }

  function rsGeneratorPoly(ecLen) {
    let poly = [1];
    for (let i = 0; i < ecLen; i++) {
      const next = new Array(poly.length + 1).fill(0);
      const factor = GF_EXP[i];
      for (let j = 0; j < poly.length; j++) {
        next[j] ^= poly[j];
        next[j + 1] ^= gfMul(poly[j], factor);
      }
      poly = next;
    }
    return poly;
  }

  function rsRemainder(data, ecLen) {
    const gen = rsGeneratorPoly(ecLen);
    const res = new Uint8Array(data.length + ecLen);
    res.set(data);
    for (let i = 0; i < data.length; i++) {
      const coef = res[i];
      if (coef === 0) continue;
      for (let j = 1; j < gen.length; j++) {
        res[i + j] ^= gfMul(gen[j], coef);
      }
    }
    return res.slice(data.length);
  }

  // ECC Level M specification for versions 1..12:
  // [version, totalCodewords, ecPerBlock, g1Blocks, g1Data, g2Blocks, g2Data, alignCenters]
  const VERSIONS_M = [
    null,
    [1, 26, 10, 1, 16, 0, 0, []],
    [2, 44, 16, 1, 28, 0, 0, [6, 18]],
    [3, 70, 26, 1, 44, 0, 0, [6, 22]],
    [4, 100, 18, 2, 32, 0, 0, [6, 26]],
    [5, 134, 24, 2, 43, 0, 0, [6, 30]],
    [6, 172, 16, 4, 27, 0, 0, [6, 34]],
    [7, 196, 18, 4, 31, 0, 0, [6, 22, 38]],
    [8, 242, 22, 2, 38, 2, 39, [6, 24, 42]],
    [9, 292, 22, 3, 36, 2, 37, [6, 26, 46]],
    [10, 346, 26, 4, 43, 1, 44, [6, 28, 50]],
    [11, 404, 30, 1, 50, 4, 51, [6, 30, 54]],
    [12, 466, 22, 6, 36, 2, 37, [6, 32, 58]],
  ];

  function totalDataCodewords(spec) {
    return spec[3] * spec[4] + spec[5] * spec[6];
  }

  function encodeBytePayload(bytes) {
    let spec = null;
    for (let v = 1; v < VERSIONS_M.length; v++) {
      const s = VERSIONS_M[v];
      const capBits = totalDataCodewords(s) * 8;
      const countBits = v >= 10 ? 16 : 8;
      const neededBits = 4 + countBits + bytes.length * 8;
      if (neededBits <= capBits) {
        spec = s;
        break;
      }
    }
    if (!spec) throw new Error("QR payload too long");

    const ver = spec[0];
    const dataCwCount = totalDataCodewords(spec);
    const bits = [];
    const pushBits = (val, len) => {
      for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1);
    };

    pushBits(0b0100, 4); // Byte mode
    pushBits(bytes.length, ver >= 10 ? 16 : 8);
    for (const b of bytes) pushBits(b, 8);

    const maxBits = dataCwCount * 8;
    const termLen = Math.min(4, maxBits - bits.length);
    pushBits(0, termLen);
    while (bits.length % 8 !== 0) bits.push(0);

    const dataCw = [];
    for (let i = 0; i < bits.length; i += 8) {
      let byte = 0;
      for (let j = 0; j < 8; j++) byte = (byte << 1) | bits[i + j];
      dataCw.push(byte);
    }
    const padBytes = [0xec, 0x11];
    for (let idx = 0; dataCw.length < dataCwCount; idx++) {
      dataCw.push(padBytes[idx & 1]);
    }

    const ecLen = spec[2];
    const blocks = [];
    const eccBlocks = [];
    let offset = 0;
    for (let b = 0; b < spec[3]; b++) {
      const slice = dataCw.slice(offset, offset + spec[4]);
      offset += spec[4];
      blocks.push(slice);
      eccBlocks.push(rsRemainder(slice, ecLen));
    }
    for (let b = 0; b < spec[5]; b++) {
      const slice = dataCw.slice(offset, offset + spec[6]);
      offset += spec[6];
      blocks.push(slice);
      eccBlocks.push(rsRemainder(slice, ecLen));
    }

    const finalCodewords = [];
    const maxDataLen = Math.max(spec[4], spec[6] || 0);
    for (let i = 0; i < maxDataLen; i++) {
      for (const blk of blocks) {
        if (i < blk.length) finalCodewords.push(blk[i]);
      }
    }
    for (let i = 0; i < ecLen; i++) {
      for (const ec of eccBlocks) finalCodewords.push(ec[i]);
    }

    const finalBits = [];
    for (const cw of finalCodewords) {
      for (let b = 7; b >= 0; b--) finalBits.push((cw >>> b) & 1);
    }
    // Remainder bits for versions 2..12: 7 bits for v2..6, 0 bits for v7..12
    const remBits = ver >= 2 && ver <= 6 ? 7 : 0;
    for (let i = 0; i < remBits; i++) finalBits.push(0);

    return { spec, bits: finalBits };
  }

  function bch15_5(data5) {
    let d = data5 << 10;
    const poly = 0x537;
    for (let i = 14; i >= 10; i--) {
      if ((d >>> i) & 1) d ^= poly << (i - 10);
    }
    return ((data5 << 10) | d) ^ 0x5412;
  }

  function bch18_6(ver) {
    let d = ver << 12;
    const poly = 0x1f25;
    for (let i = 17; i >= 12; i--) {
      if ((d >>> i) & 1) d ^= poly << (i - 12);
    }
    return (ver << 12) | d;
  }

  function buildBaseMatrix(spec) {
    const ver = spec[0];
    const n = ver * 4 + 17;
    const mat = Array.from({ length: n }, () => new Int8Array(n).fill(-1));
    const isFunc = Array.from({ length: n }, () => new Uint8Array(n));

    const setFunc = (r, c, val) => {
      if (r < 0 || c < 0 || r >= n || c >= n) return;
      mat[r][c] = val ? 1 : 0;
      isFunc[r][c] = 1;
    };

    const drawFinder = (r0, c0) => {
      for (let dr = -1; dr <= 7; dr++) {
        for (let dc = -1; dc <= 7; dc++) {
          const r = r0 + dr;
          const c = c0 + dc;
          if (r < 0 || c < 0 || r >= n || c >= n) continue;
          const inside = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
          const border = dr === 0 || dr === 6 || dc === 0 || dc === 6;
          const core = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
          setFunc(r, c, inside && (border || core) ? 1 : 0);
        }
      }
    };

    drawFinder(0, 0);
    drawFinder(0, n - 7);
    drawFinder(n - 7, 0);

    for (let i = 8; i < n - 8; i++) {
      setFunc(6, i, i % 2 === 0 ? 1 : 0);
      setFunc(i, 6, i % 2 === 0 ? 1 : 0);
    }

    // Alignment patterns
    const centers = spec[7];
    for (let i = 0; i < centers.length; i++) {
      for (let j = 0; j < centers.length; j++) {
        const cr = centers[i];
        const cc = centers[j];
        if ((cr <= 8 && cc <= 8) || (cr <= 8 && cc >= n - 9) || (cr >= n - 9 && cc <= 8)) continue;
        for (let dr = -2; dr <= 2; dr++) {
          for (let dc = -2; dc <= 2; dc++) {
            const on = Math.max(Math.abs(dr), Math.abs(dc)) !== 1;
            setFunc(cr + dr, cc + dc, on ? 1 : 0);
          }
        }
      }
    }

    // Reserve format areas + dark module
    for (let i = 0; i <= 8; i++) {
      if (!isFunc[8][i]) setFunc(8, i, 0);
      if (!isFunc[i][8]) setFunc(i, 8, 0);
    }
    for (let i = n - 8; i < n; i++) {
      setFunc(8, i, 0);
      setFunc(i, 8, 0);
    }
    setFunc(4 * ver + 9, 8, 1);

    // Reserve & write version info for v7+
    if (ver >= 7) {
      const vbits = bch18_6(ver);
      for (let i = 0; i < 18; i++) {
        const bit = (vbits >>> i) & 1;
        const a = Math.floor(i / 3);
        const b = n - 11 + (i % 3);
        setFunc(a, b, bit);
        setFunc(b, a, bit);
      }
    }

    return { n, mat, isFunc };
  }

  function applyMaskAndFormat(base, bits, maskIdx) {
    const { n, mat, isFunc } = base;
    const out = mat.map((row) => Int8Array.from(row));

    const maskBit = (r, c) => {
      switch (maskIdx) {
        case 0: return (r + c) % 2 === 0;
        case 1: return r % 2 === 0;
        case 2: return c % 3 === 0;
        case 3: return (r + c) % 3 === 0;
        case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
        case 5: return ((r * c) % 2) + ((r * c) % 3) === 0;
        case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
        case 7: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
        default: return false;
      }
    };

    let bitIdx = 0;
    for (let right = n - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (let vert = 0; vert < n; vert++) {
        for (let j = 0; j < 2; j++) {
          const c = right - j;
          const upward = ((right + 1) & 2) === 0;
          const r = upward ? n - 1 - vert : vert;
          if (isFunc[r][c]) continue;
          const raw = bitIdx < bits.length ? bits[bitIdx++] : 0;
          out[r][c] = raw ^ (maskBit(r, c) ? 1 : 0);
        }
      }
    }

    // ECC Level M indicator is 00
    const fmt = bch15_5((0b00 << 3) | maskIdx);
    for (let i = 0; i <= 5; i++) out[8][i] = (fmt >>> (14 - i)) & 1;
    out[8][7] = (fmt >>> 8) & 1;
    out[8][8] = (fmt >>> 7) & 1;
    out[7][8] = (fmt >>> 6) & 1;
    for (let i = 9; i < 15; i++) out[14 - i][8] = (fmt >>> (14 - i)) & 1;

    for (let i = 0; i < 8; i++) out[8][n - 1 - i] = (fmt >>> i) & 1;
    for (let i = 0; i < 7; i++) out[n - 1 - i][8] = (fmt >>> (14 - i)) & 1;

    return out;
  }

  function penaltyScore(grid) {
    const n = grid.length;
    let score = 0;

    // N1: 5+ same color in row/col
    for (let r = 0; r < n; r++) {
      let runRow = 1;
      let runCol = 1;
      for (let c = 1; c < n; c++) {
        if (grid[r][c] === grid[r][c - 1]) runRow++;
        else {
          if (runRow >= 5) score += 3 + (runRow - 5);
          runRow = 1;
        }
        if (grid[c][r] === grid[c - 1][r]) runCol++;
        else {
          if (runCol >= 5) score += 3 + (runCol - 5);
          runCol = 1;
        }
      }
      if (runRow >= 5) score += 3 + (runRow - 5);
      if (runCol >= 5) score += 3 + (runCol - 5);
    }

    // N2: 2x2 blocks
    for (let r = 0; r < n - 1; r++) {
      for (let c = 0; c < n - 1; c++) {
        const v = grid[r][c];
        if (v === grid[r][c + 1] && v === grid[r + 1][c] && v === grid[r + 1][c + 1]) score += 3;
      }
    }

    // N3: finder-like patterns
    const pat1 = [1, 0, 1, 1, 1, 0, 1, 0, 0, 0, 0];
    const pat2 = [0, 0, 0, 0, 1, 0, 1, 1, 1, 0, 1];
    for (let r = 0; r < n; r++) {
      for (let c = 0; c <= n - 11; c++) {
        let m1r = true, m2r = true, m1c = true, m2c = true;
        for (let k = 0; k < 11; k++) {
          if (grid[r][c + k] !== pat1[k]) m1r = false;
          if (grid[r][c + k] !== pat2[k]) m2r = false;
          if (grid[c + k][r] !== pat1[k]) m1c = false;
          if (grid[c + k][r] !== pat2[k]) m2c = false;
        }
        if (m1r || m2r) score += 40;
        if (m1c || m2c) score += 40;
      }
    }

    // N4: balance
    let dark = 0;
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) if (grid[r][c]) dark++;
    }
    const pct = (dark * 100) / (n * n);
    const k = Math.floor(Math.abs(pct - 50) / 5);
    score += k * 10;
    return score;
  }

  function makeQrMatrix(text) {
    const bytes = new TextEncoder().encode(String(text || ""));
    const { spec, bits } = encodeBytePayload(bytes);
    const base = buildBaseMatrix(spec);
    let bestGrid = null;
    let bestScore = Infinity;
    for (let mask = 0; mask < 8; mask++) {
      const candidate = applyMaskAndFormat(base, bits, mask);
      const s = penaltyScore(candidate);
      if (s < bestScore) {
        bestScore = s;
        bestGrid = candidate;
      }
    }
    return bestGrid;
  }

  window.renderQrSvg = function renderQrSvg(text, { size = 204, margin = 4 } = {}) {
    const grid = makeQrMatrix(text);
    const n = grid.length;
    const total = n + margin * 2;
    let d = "";
    for (let r = 0; r < n; r++) {
      let c = 0;
      while (c < n) {
        if (!grid[r][c]) {
          c++;
          continue;
        }
        const start = c;
        while (c < n && grid[r][c]) c++;
        d += `M${start + margin},${r + margin}h${c - start}v1h-${c - start}z`;
      }
    }
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" width="${size}" height="${size}" shape-rendering="crispEdges" role="img" aria-label="Authenticator QR code"><rect width="${total}" height="${total}" fill="#ffffff"/><path d="${d}" fill="#111827"/></svg>`;
  };
})();
