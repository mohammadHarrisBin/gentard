# Gentard

![Gentard banner](docs/banner.png)

Gentard is an autonomous AI trader. A small Express server turns M1 market data into BUY / SELL / HOLD decisions, sends them to a MetaTrader 5 expert advisor (`AI_Bridge_EA.mq5`) and serves a dashboard with credit spent, model calls, PnL, an equity curve and a decision log.

Dashboard demo: https://mohammadharrisbin.github.io/gentard/

## Screenshots

![Live dashboard with synthetic market feed](docs/screenshots/01-dashboard.jpg)

![Dashboard in demo replay mode](docs/screenshots/02-demo.jpg)

## It runs with no key now

Earlier the server crashed at boot without `NEBIUS_API_KEY`. Now:

- The model client is created on first use, so the server starts with zero config.
- With no `NEBIUS_API_KEY`, a built-in rule strategy makes the calls. It applies the same rules as the model prompt: higher highs and higher lows over the last 4 bars, close in the top (or bottom) 30% of the range, 10-bar move between 1x and 2.5x ATR, spread/ATR filter, cooldowns and a confidence floor. Cost is $0.
- If the model call fails or a key runs out, the server falls back to the rule strategy instead of returning HOLD.
- `EA_KEY` and `DASH_KEY` are optional. When unset the endpoints are open, so the dashboard loads with no prompt.
- The dashboard doubles as a static demo. When it cannot reach the API (for example on GitHub Pages), it loads `public/demo-state.json` and shows "Demo replay".

With `NEBIUS_API_KEY` and `MODEL_ID` set, decisions come from Nebius Token Factory and `cost` is tracked per call, as before.

## Run locally

```bash
npm install
npm start                  # http://localhost:3000
```

Open a second terminal to feed it a synthetic market and fill the dashboard:

```bash
npm run demo               # sends 80 simulated ticks to /api/decide
npm run demo:save          # same, and rewrites public/demo-state.json
```

Use your own EA or a real key:

```bash
NEBIUS_API_KEY=... MODEL_ID=... EA_KEY=... DASH_KEY=... npm start
```

`POST /api/decide` needs `x-key: EA_KEY` only when `EA_KEY` is set. `GET /api/state`, `POST /api/pause` and `POST /api/topup` need `DASH_KEY` only when it is set. `GET /api/health` reports the active mode.

## Files

- `server.js`: Express API, guard rails, rule strategy and model call.
- `scripts/simulate.js`: synthetic M1 feed for demos and screenshots.
- `AI_Bridge_EA.mq5`: MetaTrader 5 expert advisor that talks to the server.
- `public/index.html`: dashboard. `public/demo-state.json`: saved demo session.
- `state.json`: runtime state, written to `DATA_DIR`.

## Stack

Node.js, Express, openai SDK pointed at Nebius Token Factory, MetaTrader 5 EA, vanilla JS canvas dashboard.

## License

MIT
