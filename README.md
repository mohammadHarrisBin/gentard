# Gentard

![Gentard banner](docs/banner.png)

Gentard is an autonomous AI trader. A small Express server asks Nebius Token Factory models for a trade decision, sends the order to a MetaTrader 5 expert advisor (`AI_Bridge_EA.mq5`) and serves a dashboard that shows credit spent, model calls, PnL and an equity curve.

## Status

No screenshots: the server does not start without `NEBIUS_API_KEY` (the OpenAI client is created at boot), and there is no hosted demo. Run it with your own keys to see the dashboard.

## How it works

- `server.js`: Express API. `POST /api/decide` (needs `x-key: EA_KEY`) sends market state to the model and returns a decision. `GET /api/state`, `POST /api/pause` and `POST /api/topup` need `DASH_KEY`.
- `AI_Bridge_EA.mq5`: MetaTrader 5 expert advisor that talks to the server.
- `public/index.html`: the dashboard.
- `state.json`: runtime state, written to `DATA_DIR`.

## Run locally

```bash
npm install
NEBIUS_API_KEY=... MODEL_ID=... EA_KEY=... DASH_KEY=... npm start
```

Then open http://localhost:3000. Pass the dashboard key as `?key=...` or the `x-key` header.

## Stack

Node.js, Express, openai SDK pointed at Nebius Token Factory, MetaTrader 5 EA.

## License

MIT
