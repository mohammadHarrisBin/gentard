// Demo feed for the Gentard dashboard.
// Plays a synthetic M1 market into POST /api/decide so the dashboard has
// decisions, PnL and an equity curve to show. No broker and no API key needed.
//
//   node scripts/simulate.js                (server must be running on :3000)
//   node scripts/simulate.js --save         (also writes public/demo-state.json)
//   SERVER=http://localhost:3000 TICKS=120 DELAY=200 node scripts/simulate.js

const fs = require('fs');
const path = require('path');

const SERVER = process.env.SERVER || 'http://localhost:3000';
const TICKS = +(process.env.TICKS || 80);
const DELAY = +(process.env.DELAY || 250);
const KEY = process.env.DASH_KEY || '';
const SYMBOL = process.env.SYMBOL || 'BTCUSD';
const SAVE = process.argv.includes('--save');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const round = (v, d = 2) => Math.round(v * 10 ** d) / 10 ** d;

// A small trend / chop generator so the strategy sees both setups and noise.
let seed = 42;
const rand = () => {
  seed = (seed * 1664525 + 1013904223) % 4294967296;
  return seed / 4294967296;
};

function makeBars() {
  // Build 10 M1 bars with a known shape: the last 4 bars are the setup,
  // the first 6 are the background. Ranges are equal, so ATR is known.
  const r = 10;
  const base = 60000 + round((rand() - 0.5) * 400, 0);
  const phase = rand();
  const mode = phase < 0.32 ? 'up' : phase < 0.64 ? 'down' : phase < 0.82 ? 'chop' : 'burst';
  const dir = mode === 'down' ? -1 : 1;
  const chrono = [];
  let prev = base;
  const push = (close, low, high) => {
    chrono.push([prev, high, low, close]);
    prev = close;
  };
  // background: choppy trading around the base
  for (let i = 0; i < 6; i++) {
    const c = round(base + (rand() - 0.5) * 6, 1);
    push(c, round(c - r + 2, 1), round(c + 2, 1));
  }
  // setup bars
  if (mode === 'up' || mode === 'down') {
    for (let i = 1; i <= 4; i++) {
      const c = round(base + dir * (i * 3), 1);
      const low = dir > 0 ? round(c - 8, 1) : round(c - 2, 1);
      const high = round(low + r, 1);
      // closes sit near the top (up) or bottom (down) of each bar's range
      const close = dir > 0 ? round(low + 8, 1) : round(low + 2, 1);
      push(close, low, high);
    }
  } else if (mode === 'burst') {
    // overextended run: move far above 2.5x ATR -> should be rejected
    for (let i = 1; i <= 4; i++) {
      const low = round(base + i * 14 - 6, 1);
      push(round(low + 8, 1), low, round(low + r, 1));
    }
  } else {
    for (let i = 1; i <= 4; i++) {
      const c = round(base + (rand() - 0.5) * 16, 1);
      push(c, round(Math.min(c, prev) - 1, 1), round(Math.max(c, prev) + 1, 1));
    }
  }
  return chrono.reverse(); // newest first, like the EA sends
}

function atrOf(bars) {
  const trs = bars.map((b) => b[1] - b[2]);
  return round(trs.reduce((a, b) => a + b, 0) / trs.length, 2);
}

async function main() {
  const health = await fetch(`${SERVER}/api/health`).then((r) => r.json());
  console.log(`server mode: ${health.mode} (${health.model})`);

  let balance = 1000;
  let pnl = 0;
  let inTrade = null;

  for (let t = 0; t < TICKS; t++) {
    const bars = makeBars();
    const atr = atrOf(bars);

    // Close an open trade after a few ticks, at its TP (win) or SL (loss).
    if (inTrade && t >= inTrade.closesAt) {
      const win = rand() < 0.55;
      pnl = round(pnl + (win ? inTrade.tp : -inTrade.sl), 2);
      balance = round(balance, 2);
      inTrade = null;
    }

    const body = {
      symbol: SYMBOL,
      bars_ohlc_newest_first: bars,
      spread_pts: round(Math.max(0.5, atr * (0.05 + rand() * 0.12)), 2),
      atr_pts: atr,
      pnl_all: pnl,
      equity: round(balance + pnl, 2),
      balance,
      positions: inTrade ? inTrade.side : 'none',
    };

    const res = await fetch(`${SERVER}/api/decide`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(KEY ? { 'x-key': KEY } : {}) },
      body: JSON.stringify(body),
    });
    const out = await res.json();

    if (!inTrade && (out.action === 'BUY' || out.action === 'SELL')) {
      inTrade = {
        side: out.action,
        closesAt: t + 2 + Math.floor(rand() * 3),
        entry: bars[0][3],
        sl: (out.sl_points || Math.round(atr)) * 1,
        tp: (out.tp_points || Math.round(atr * 1.5)) * 1,
      };
    }

    if (t % 10 === 0 || out.action !== 'HOLD') {
      console.log(`${String(t).padStart(3)} ${out.action.padEnd(4)} ${String(out.confidence ?? '').padStart(3)}  ${out.reason}${inTrade ? '  -> open ' + inTrade.side + ' sl ' + inTrade.sl + ' tp ' + inTrade.tp : ''}`);
    }
    await sleep(DELAY);
  }

  const state = await fetch(`${SERVER}/api/state`, { headers: KEY ? { 'x-key': KEY } : {} }).then((r) => r.json());
  state.online = false;
  state.demo = true;
  state.symbol = SYMBOL;
  console.log(`done: ${state.calls} model calls, pnl ${state.pnlAll}, ${state.log.length} log rows, ${state.curve.length} curve points`);

  if (SAVE) {
    const out = path.join(__dirname, '..', 'public', 'demo-state.json');
    fs.writeFileSync(out, JSON.stringify(state));
    console.log('saved', out);
  }
}

main().catch((e) => {
  console.error('simulate failed:', e.message);
  process.exit(1);
});
