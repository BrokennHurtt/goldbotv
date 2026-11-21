'use strict';

function ema(arr, p) {
  const out = new Array(arr.length).fill(null);
  if (arr.length < p) return out;
  let s = 0;
  for (let i = 0; i < p; i++) s += arr[i];
  let prev = s / p;
  out[p - 1] = prev;
  const k = 2 / (p + 1);
  for (let i = p; i < arr.length; i++) {
    prev = (arr[i] - prev) * k + prev;
    out[i] = prev;
  }
  return out;
}

function rsi(c, p = 14) {
  const out = new Array(c.length).fill(null);
  if (c.length <= p) return out;
  let g = 0, l = 0;
  for (let i = 1; i <= p; i++) {
    const d = c[i] - c[i - 1];
    if (d >= 0) g += d; else l -= d;
  }
  g /= p; l /= p;
  out[p] = l === 0 ? 100 : 100 - 100 / (1 + g / l);
  for (let i = p + 1; i < c.length; i++) {
    const d = c[i] - c[i - 1];
    g = (g * (p - 1) + (d > 0 ? d : 0)) / p;
    l = (l * (p - 1) + (d < 0 ? -d : 0)) / p;
    out[i] = l === 0 ? 100 : 100 - 100 / (1 + g / l);
  }
  return out;
}

function macd(c, fast = 12, slow = 26, sig = 9) {
  const ef = ema(c, fast), es = ema(c, slow);
  const line = c.map((_, i) => (ef[i] != null && es[i] != null ? ef[i] - es[i] : null));
  const compact = line.map(v => (v == null ? 0 : v));
  const signal = ema(compact, sig);
  const hist = line.map((v, i) => (v != null && signal[i] != null ? v - signal[i] : null));
  return { line, signal, hist };
}

function atr(candles, p = 14) {
  const out = new Array(candles.length).fill(null);
  if (candles.length <= p) return out;
  const tr = candles.map((c, i) => {
    if (i === 0) return c.h - c.l;
    const pc = candles[i - 1].c;
    return Math.max(c.h - c.l, Math.abs(c.h - pc), Math.abs(c.l - pc));
  });
  let s = 0;
  for (let i = 1; i <= p; i++) s += tr[i];
  let prev = s / p;
  out[p] = prev;
  for (let i = p + 1; i < candles.length; i++) {
    prev = (prev * (p - 1) + tr[i]) / p;
    out[i] = prev;
  }
  return out;
}

function adx(candles, p = 14) {
  const out = new Array(candles.length).fill(null);
  if (candles.length < p * 2) return out;
  const pdm = [0], ndm = [0], tr = [0];
  for (let i = 1; i < candles.length; i++) {
    const up = candles[i].h - candles[i - 1].h;
    const dn = candles[i - 1].l - candles[i].l;
    pdm.push(up > dn && up > 0 ? up : 0);
    ndm.push(dn > up && dn > 0 ? dn : 0);
    const pc = candles[i - 1].c;
    tr.push(Math.max(candles[i].h - candles[i].l, Math.abs(candles[i].h - pc), Math.abs(candles[i].l - pc)));
  }
  const smooth = (a) => {
    const o = new Array(a.length).fill(0);
    let s = 0;
    for (let i = 1; i <= p; i++) s += a[i];
    o[p] = s;
    for (let i = p + 1; i < a.length; i++) o[i] = o[i - 1] - o[i - 1] / p + a[i];
    return o;
  };
  const sp = smooth(pdm), sn = smooth(ndm), st = smooth(tr);
  const dx = [];
  for (let i = p; i < candles.length; i++) {
    const pdi = st[i] ? (100 * sp[i]) / st[i] : 0;
    const ndi = st[i] ? (100 * sn[i]) / st[i] : 0;
    const sum = pdi + ndi;
    dx[i] = sum ? (100 * Math.abs(pdi - ndi)) / sum : 0;
  }
  let first = 0;
  for (let i = p; i < p * 2 && i < dx.length; i++) first += dx[i] || 0;
  first /= p;
  out[p * 2 - 1] = first;
  for (let i = p * 2; i < candles.length; i++) {
    out[i] = (out[i - 1] * (p - 1) + (dx[i] || 0)) / p;
  }
  return out;
}

function last(arr) {
  for (let i = arr.length - 1; i >= 0; i--) if (arr[i] != null) return arr[i];
  return null;
}

module.exports = { ema, rsi, macd, atr, adx, last };
