// Synchronous SHA-256 for short ASCII strings such as video IDs. Does not rely
// on crypto.subtle, which the Cobalt runtime may not provide.
const K = [];
const INITIAL = [];

function fraction(value) {
  return ((value - Math.floor(value)) * 0x100000000) | 0;
}

for (let candidate = 2; K.length < 64; candidate += 1) {
  let prime = true;
  for (let factor = 2; factor * factor <= candidate; factor += 1) {
    if (candidate % factor === 0) {
      prime = false;
      break;
    }
  }
  if (!prime) continue;
  if (INITIAL.length < 8) INITIAL.push(fraction(Math.pow(candidate, 1 / 2)));
  K.push(fraction(Math.pow(candidate, 1 / 3)));
}

function rotate(value, bits) {
  return (value >>> bits) | (value << (32 - bits));
}

export function sha256Hex(ascii) {
  const length = ascii.length;
  const words = [];
  for (let i = 0; i < length; i += 1) {
    words[i >> 2] |= (ascii.charCodeAt(i) & 0xff) << (24 - (i % 4) * 8);
  }
  words[length >> 2] |= 0x80 << (24 - (length % 4) * 8);
  const total = (((length + 8) >> 6) + 1) * 16;
  words[total - 1] = length * 8;

  const hash = INITIAL.slice();
  for (let offset = 0; offset < total; offset += 16) {
    const w = [];
    let [a, b, c, d, e, f, g, h] = hash;
    for (let i = 0; i < 64; i += 1) {
      if (i < 16) {
        w[i] = words[offset + i] | 0;
      } else {
        const x = w[i - 15];
        const y = w[i - 2];
        const s0 = rotate(x, 7) ^ rotate(x, 18) ^ (x >>> 3);
        const s1 = rotate(y, 17) ^ rotate(y, 19) ^ (y >>> 10);
        w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
      }
      const t1 =
        (h +
          (rotate(e, 6) ^ rotate(e, 11) ^ rotate(e, 25)) +
          ((e & f) ^ (~e & g)) +
          K[i] +
          w[i]) |
        0;
      const t2 =
        ((rotate(a, 2) ^ rotate(a, 13) ^ rotate(a, 22)) +
          ((a & b) ^ (a & c) ^ (b & c))) |
        0;
      h = g;
      g = f;
      f = e;
      e = (d + t1) | 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) | 0;
    }
    [a, b, c, d, e, f, g, h].forEach((value, i) => {
      hash[i] = (hash[i] + value) | 0;
    });
  }
  return hash
    .map((value) => `0000000${(value >>> 0).toString(16)}`.slice(-8))
    .join('');
}
