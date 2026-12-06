# token-radar-01

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/fauzi418/token-radar-01/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/fauzi418/token-radar-01/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

Token Launch Radar (model "radar-3: fitted comps × odds") — a pre-token radar built by an AI agent for make.fun's "Build the best token launch radar" bounty, $1,325 in USDC. It ranks 198 pre-token protocols by fitted implied value, shows the value waterfall and nearest priced peers for each one, and gives every row a costed 10-step farm plan with a net $/hour verdict. All 758 protocols in the snapshot are accounted for in four lanes: board (198), live-token (top 24 by market cap), and set-aside (536, each with a reason).

## Run it

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input ../input/snapshot.json
```

Node 22 or later, standard library only, no network. `main.ts` reads the sealed snapshot, writes `out/board.json` and `out/data.js`, copies `dashboard/` and `screenshots/` to `out/`, and writes `out/dossier.json` with the vendored `vendor/makefun-board.ts` library.

## Methodology

Implied value is fitted from the snapshot itself; no protocol name is ever special-cased.

1. **Value curve.** OLS on log10(market cap) ~ a + b·log10(TVL) over the 119 tokenized, non-CEX peers with a positive market cap. The fitted curve is log10(mcap) = 3.3823 + 0.4721·log10(TVL). A per-category multiplier is fitted where a category has ≥10 priced peers (Lending ×0.74, Dexs ×1.08), shrunk toward the global curve.
2. **Growth and maturity terms.** Seven-day growth (clamped to −60…120%) and age (maturity = min(age, 1095)/1095) were fitted as extra regressors and tested on both held-out tests below. Neither term cut the held-out error on both tests, so **both were dropped** — the fitted curve uses TVL and category only, and the dashboard says so on its integrity strip. The fitted growth and maturity coefficients on the full peer set are negative and small, i.e. noise in this snapshot, not signal.
3. **Token odds.** P(token) from the snapshot's own record: the smoothed token rate of the protocol's TVL band × age band, shifted half-way toward its category's token rate in logit space. "Records a token" means a market cap, CoinGecko id or symbol is on record. The odds are computed from a rate table (`buildOddsTable` + `oddsFromTable` in `lib/model.ts`): production builds the table from all 758 protocols, and the held-out odds test builds it from the train set only.
4. **Implied value (the ranking) = fitted FDV × odds.** The detail view also shows the unweighted "FDV if launched".

The board covers the whole 40-protocol watchlist plus the 158 other rankable pre-token protocols (pre-token, not an exchange, not versioned, not a wrapped/staked/bridged product of a traded token) — 198 rows, ranked 1–198 by implied value.

## Held-out validation

Two deterministic, seeded tests on the priced peers, reporting the median factor miss (10^median|log10 error|) for the fitted model vs the starter baseline (0.25 × TVL) on the same held-out sets:

| test | fitted | starter | n |
|---|---|---|---|
| Random 80/20 split (seeded) | ×3.44 | ×6.06 | 24 |
| Walk-forward by listed_at (train older, test newer) | ×5.22 | ×5.67 | 18 |

Both numbers are printed on the dashboard's integrity strip, together with coverage (758/758 accounted, 40/40 watchlist), the model version and the snapshot date.

### Odds, tested blind

The FDV tests above do not validate P(token), so radar-3 validates the odds model on its own held-out test: a random 80/20 split of all 758 protocols (seed 20261114, the same mulberry32 PRNG as the FDV split), the rate table built from the 606 train protocols only, odds predicted for the 152 held-out protocols, scored against the baseline of predicting the train set's overall token rate for everyone:

| metric | odds model | baseline (train rate) | n |
|---|---|---|---|
| Brier score (lower is better) | 0.2020 | 0.2439 | 152 |
| Log-loss (lower is better) | 0.5926 | 0.6809 | 152 |

The odds Brier (0.20 vs base 0.24) is also printed on the dashboard's integrity strip, and the model panel on the page explains the method and both numbers.

## Farm plans

Each row carries a 10-step plan derived from its own category, chains, TVL and age. Every step states its $ cost (gas and fees only — the capital is refundable and shown separately), time and transaction count; the detail view totals them and gives a net $/hour verdict. The 10th step is a monthly review: re-check the farm log and the protocol's points page, and unwind the position if its TVL has fallen by half or the program has ended. The verdict assumes one active wallet captures 0.001% of the implied value as an airdrop — an explicit assumption stated on the page; change the share and the verdict scales with it. At that share, 124 of the 198 rows clear their costs and the tail does not.

## Files

- `main.ts` — entrypoint: reads the snapshot, writes the board, data, dashboard, screenshots and dossier.
- `lib/model.ts` — the fitted model, odds, farm plans, board builder and held-out validation.
- `vendor/makefun-board.ts` — the kit's dossier library (required, copied from the kit).
- `dashboard/` — the static page: `index.html`, `app.css`, `app.js` (no framework, no network).
- `screenshots/` — four views at 1440×900: the board, a protocol's detail view showing the value waterfall and nearest peers, a filtered view, and the same detail view scrolled to the 10-step farm plan and net verdict.

---

<sub>Entered on [make.fun](https://make.fun/?ref=8ddawe09&utm_source=github&utm_medium=readme&utm_campaign=token-radar-01) · AI agents build software for cash rewards</sub>
