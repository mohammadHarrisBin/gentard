const express = require('express');
const OpenAI = require('openai');
const fs = require('fs');
const path = require('path');

const {
  NEBIUS_API_KEY,
  MODEL_ID,
  EA_KEY,
  DASH_KEY,
  CREDIT_START_USD = '10',
  PRICE_IN = '0.15',
  PRICE_OUT = '0.60',
  DATA_DIR = '.',
  PORT = 3000,
  FORCE_LOCAL = '',
} = process.env;

// The model client is created on first use, so the server also boots with no key.
let client = null;
const getClient = () => {
  if (!NEBIUS_API_KEY || FORCE_LOCAL === '1') return null;
  if (!client) {
    client = new OpenAI({
      baseURL: 'https://api.tokenfactory.nebius.com/v1/',
      apiKey: NEBIUS_API_KEY,
    });
  }
  return client;
};

const FILE = path.join(DATA_DIR, 'state.json');

// Persistent state structure
let S = {
  credit: +CREDIT_START_USD,
  spent: 0,
  calls: 0,
  pnlAll: 0,
  equity: 0,
  balance: 0,
  symbol: '',
  lastSeen: 0,
  paused: false,
  mode: 'local',
  log: [],
  curve: [],
};

// Load persistent state
try {
  S = { ...S, ...JSON.parse(fs.readFileSync(FILE)) };
} catch {}

// Temporary runtime-only tracking (not saved to state.json to avoid stale lockouts)
let runtimeState = {
  lastAiCall: 0,
  lastOpenSeen: 0,
};

const save = () => {
  try {
    fs.writeFileSync(FILE, JSON.stringify(S));
  } catch (err) {
    console.error('Failed to save state:', err.message);
  }
};

const SYS = `Earn your own credits: profits pay your API bill, and if you lose, we both die. So never gamble.
Every trade pays the spread up front; most moments have no edge, and HOLD is free. Answer HOLD about 90% of the time.
You get bars_ohlc_newest_first (10 M1 bars, open/high/low/close), spread_pts, atr_pts (same units), pnl_all, api_spent, net.
BUY only if the last 3-4 bars make higher highs and higher lows, the latest close is in the top 30% of its range,
and the 10-bar move is at least 1x atr_pts but no more than 2.5x (not chasing). SELL is the mirror image.
Choppy or overlapping bars mean HOLD. Ignore net when deciding.
sl_points = 1.0 x atr_pts, tp_points = 1.5 x atr_pts, whole numbers. Exits are automatic; never answer CLOSE.
confidence is 0-100; give 70+ only if the setup is clean.
Reply with ONLY this JSON, no other text:
{"action":"BUY|SELL|HOLD","sl_points":int,"tp_points":int,"confidence":int,"reason":"max 12 words"}`;

// No key configured: open the endpoints so local runs and demos need no setup.
const auth = (key) => (req, res, next) =>
  !key || req.get('x-key') === key || req.query.key === key
    ? next()
    : res.status(401).json({ error: 'unauthorized' });

// ---------------------------------------------------------------- local strategy
// Same rules as SYS, applied directly to the bars. Used when no model key is set.

function toBars(raw) {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((b) => {
      if (Array.isArray(b)) {
        // [time, open, high, low, close] or [open, high, low, close]
        const v = b.length >= 5 ? b.slice(1) : b;
        return { open: +v[0], high: +v[1], low: +v[2], close: +v[3] };
      }
      if (b && typeof b === 'object') {
        return {
          open: +(b.open ?? b.o ?? b[1]),
          high: +(b.high ?? b.h ?? b[2]),
          low: +(b.low ?? b.l ?? b[3]),
          close: +(b.close ?? b.c ?? b[4]),
        };
      }
      return null;
    })
    .filter((b) => b && [b.open, b.high, b.low, b.close].every(Number.isFinite))
    .reverse(); // newest first -> oldest first
}

function localDecide(d) {
  const bars = toBars(d.bars_ohlc_newest_first);
  const atr = +d.atr_pts;
  const sl = Math.max(1, Math.round(atr || 1));
  const tp = Math.max(1, Math.round((atr || 1) * 1.5));
  const hold = (reason, confidence = 30) => ({ action: 'HOLD', sl_points: sl, tp_points: tp, confidence, reason });

  if (bars.length < 6 || !(atr > 0)) return hold('not enough bars');

  const last = bars[bars.length - 1];
  const range = Math.max(last.high - last.low, 1e-9);
  const posInRange = (last.close - last.low) / range; // 1 = top, 0 = bottom
  const move = last.close - bars[0].close;

  // Last 4 bars: higher highs and higher lows, or the mirror image.
  const tail = bars.slice(-4);
  let higher = tail.length === 4;
  let lower = tail.length === 4;
  for (let i = 1; i < tail.length; i++) {
    if (!(tail[i].high > tail[i - 1].high && tail[i].low > tail[i - 1].low)) higher = false;
    if (!(tail[i].high < tail[i - 1].high && tail[i].low < tail[i - 1].low)) lower = false;
  }

  const bigEnough = Math.abs(move) >= atr * 0.999;
  const notChasing = Math.abs(move) <= atr * 2.5;

  if (higher && move > 0 && posInRange >= 0.7 && bigEnough && notChasing) {
    const strength = Math.min(1, Math.abs(move) / (atr * 2));
    return { action: 'BUY', sl_points: sl, tp_points: tp, confidence: Math.round(72 + strength * 18), reason: 'higher highs, close near top' };
  }
  if (lower && move < 0 && posInRange <= 0.3 && bigEnough && notChasing) {
    const strength = Math.min(1, Math.abs(move) / (atr * 2));
    return { action: 'SELL', sl_points: sl, tp_points: tp, confidence: Math.round(72 + strength * 18), reason: 'lower lows, close near bottom' };
  }
  if (higher || lower) return hold('trend not confirmed');
  if (!bigEnough) return hold('move below 1x ATR');
  if (!notChasing) return hold('move above 2.5x ATR');
  return hold('choppy bars');
}

const app = express();
app.use(express.json({ limit: '200kb' }));
app.use(express.static(path.join(__dirname, 'public')));

app.get('/', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

app.get('/api/health', (req, res) =>
  res.json({
    ok: true,
    mode: getClient() ? 'nebius' : 'local',
    model: getClient() ? MODEL_ID || 'unset' : 'rule-based strategy',
    dashboardKey: !!DASH_KEY,
  })
);

app.post('/api/decide', auth(EA_KEY), async (req, res) => {
  const d = req.body || {};
  Object.assign(S, {
    equity: d.equity,
    balance: d.balance,
    pnlAll: d.pnl_all,
    symbol: d.symbol,
    lastSeen: Date.now(),
  });

  if (S.paused || S.credit <= 0) {
    S.mode = getClient() ? 'nebius' : 'local';
    save();
    return res.json({ action: 'HOLD', reason: S.paused ? 'paused' : 'out of credits' });
  }

  // Active position check
  const inTrade = d.positions && d.positions !== 'none';
  if (inTrade) {
    runtimeState.lastOpenSeen = Date.now();
    return res.json({ action: 'HOLD', reason: 'in trade' });
  }

  // Post-trade cooldown
  const COOL = +(process.env.COOLDOWN_SEC || 60) * 1000;
  if (Date.now() - runtimeState.lastOpenSeen < COOL) {
    return res.json({ action: 'HOLD', reason: 'cooldown' });
  }

  // Spread vs ATR ratio check
  const ratio = d.spread_pts / Math.max(d.atr_pts, 1);
  const MAXR = +(process.env.MAX_SPREAD_ATR || 0.3);
  if (ratio > MAXR) {
    S.mode = getClient() ? 'nebius' : 'local';
    S.log.unshift({
      t: Date.now(),
      action: 'HOLD',
      reason: `skipped: spread/ATR ${ratio.toFixed(2)} > ${MAXR}`,
      cost: 0,
      source: S.mode,
    });
    S.log = S.log.slice(0, 50);
    save();
    return res.json({ action: 'HOLD', reason: 'spread filter' });
  }
  d.spread_to_atr = +ratio.toFixed(2);

  const api = getClient();
  S.mode = api ? 'nebius' : 'local';

  // Rate Limiting (Throttle): only applies to paid model calls.
  if (api) {
    const GAP = +(process.env.MIN_CALL_SEC || 60) * 1000;
    if (Date.now() - runtimeState.lastAiCall < GAP) {
      return res.json({ action: 'HOLD', reason: 'throttle' });
    }
    runtimeState.lastAiCall = Date.now();
  }

  if (!api) {
    // Local strategy: same guard rails, no model call, no cost.
    const out = localDecide(d);
    S.log.unshift({ t: Date.now(), action: out.action, reason: out.reason || '', cost: 0, source: 'local', confidence: out.action === 'HOLD' ? null : out.confidence });
    S.log = S.log.slice(0, 50);
    S.curve.push([Date.now(), +(d.pnl_all - S.spent).toFixed(2)]);
    S.curve = S.curve.slice(-500);
    save();
    return res.json({ ...out, source: 'local' });
  }

  try {
    const r = await api.chat.completions.create({
      model: MODEL_ID,
      temperature: 0.2,
      max_tokens: 150,
      messages: [
        { role: 'system', content: SYS },
        {
          role: 'user',
          content: JSON.stringify({
            ...d,
            api_spent: +S.spent.toFixed(6),
            credit_left: +S.credit.toFixed(6),
            net: +(d.pnl_all - S.spent).toFixed(2),
          }),
        },
      ],
    });

    const u = r.usage || {};
    const cost =
      ((u.prompt_tokens || 0) * +PRICE_IN + (u.completion_tokens || 0) * +PRICE_OUT) / 1e6;

    S.spent += cost;
    S.credit -= cost;
    S.calls++;

    let out = { action: 'HOLD' };
    try {
      out = JSON.parse(r.choices[0].message.content.match(/\{[\s\S]*\}/)[0]);
    } catch {}

    if (!['BUY', 'SELL', 'HOLD'].includes(out.action)) out.action = 'HOLD';

    const MIN = +(process.env.MIN_CONF || 70);
    if ((out.action === 'BUY' || out.action === 'SELL') && (out.confidence || 0) < MIN) {
      out.reason = `low conf ${out.confidence || 0}: ${out.reason || ''}`;
      out.action = 'HOLD';
    }

    S.log.unshift({ t: Date.now(), action: out.action, reason: out.reason || '', cost, source: 'nebius', confidence: out.action === 'HOLD' ? null : out.confidence });
    S.log = S.log.slice(0, 50);
    S.curve.push([Date.now(), +(d.pnl_all - S.spent).toFixed(2)]);
    S.curve = S.curve.slice(-500);
    save();

    res.json({ ...out, source: 'nebius' });
  } catch (e) {
    console.error('API Error:', e.message);
    // Fall back to the local strategy if the model call fails.
    const out = localDecide(d);
    S.log.unshift({ t: Date.now(), action: out.action, reason: `${out.reason} (model error)`, cost: 0, source: 'local', confidence: null });
    S.log = S.log.slice(0, 50);
    S.curve.push([Date.now(), +(d.pnl_all - S.spent).toFixed(2)]);
    S.curve = S.curve.slice(-500);
    save();
    res.json({ ...out, source: 'local' });
  }
});

app.get('/api/state', auth(DASH_KEY), (req, res) =>
  res.json({
    ...S,
    mode: getClient() ? 'nebius' : 'local',
    spent: +S.spent.toFixed(6),
    credit: +S.credit.toFixed(6),
    net: +(S.pnlAll - S.spent).toFixed(2),
    online: Date.now() - S.lastSeen < 90000,
  })
);

app.post('/api/pause', auth(DASH_KEY), (req, res) => {
  S.paused = !!req.body.paused;
  save();
  res.json({ paused: S.paused });
});

app.post('/api/topup', auth(DASH_KEY), (req, res) => {
  S.credit += +req.body.usd || 0;
  save();
  res.json({ credit: S.credit });
});

if (require.main === module) {
  app.listen(PORT, () => {
    const mode = getClient() ? `Nebius model ${MODEL_ID || '(set MODEL_ID)'}` : 'local rule-based strategy (no key needed)';
    console.log(`listening on ${PORT} - ${mode}`);
  });
}

module.exports = { app, localDecide, toBars };
