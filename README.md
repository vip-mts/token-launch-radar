[![make.fun](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/vip-mts/token-launch-radar/rank.svg)](https://make.fun/bounty/token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/vip-mts/token-launch-radar/reward.svg)](https://make.fun/bounty/token-radar-01)

# Token Launch Radar

A radar for the token that does not exist yet. It reads a sealed DefiLlama
snapshot (758 protocols, 2026-11-14), finds every protocol that records no
token and is not a wrapped, staked or bridged product of a token that already
trades, and ranks all 197 of them by what a launch would be worth — each with
a concrete plan to farm it.

## The value model

No list of names, no guesswork. Every implied value is derived from the
snapshot's own figures:

```
implied value = TVL x category ratio x growth factor x seasoning factor x breadth factor
```

- **Category ratio** — the median market-cap / TVL of the protocols in the
  same category whose token already trades (11 categories have at least 4 such
  protocols; every other category uses the global median, 0.214, across the
  128 token protocols with a positive market cap). This is the market's own answer to "what is a dollar
  of this kind of TVL worth as a token".
- **Growth factor** — 1 + 0.30 x tanh(change_7d / 40), with the 7-day TVL
  change clamped to [-50%, +100%]. A protocol growing fast is worth more
  than one shrinking; the tanh curve keeps a single wild week from taking
  over the board.
- **Seasoning factor** — 0.85 + 0.30 x min(1, ln(1 + age in days) / ln(1096)).
  A protocol that has run for years with large TVL and still no token carries
  more pent-up launch value than one listed last month. Protocols with no
  listing date are scored neutral (1.00).
- **Breadth factor** — 1 + 0.02 x min(chains - 1, 5). A protocol live on more
  chains reaches more users; the effect is capped at +10%.

The four factors multiply, and the product is rounded to whole dollars. Every
row in `board.json` carries the ratio and the three factors it was scored
with, so any reader can recompute the number from the snapshot alone.

The board is a relative ranking, not a price prediction, and an implied value
is this entry's own claim. Protocols whose token already trades never appear
on the board: they are the calibration set, shown in the dashboard with the
ratios they imply, so the reader can check the model against the market.

## The dashboard

`dashboard/` is a static page with no network: a sortable, filterable board,
a detail view for every protocol (value breakdown, farm steps, chains, age),
the full method, and the calibration table the model is built on.

## Run it

```sh
mkdir -p out
MAKEFUN_OUTPUT_DIR=out node main.ts --input token-radar-01-kit/input/snapshot.json
```

`main.ts` (Node 22, standard library only) reads the snapshot, writes
`board.json`, the dashboard's data beside the page, copies `dashboard/` and
`screenshots/` to the output directory, and writes `dossier.json` with
`buildDossier` from `vendor/makefun-board.ts`.

## Honesty notes

- The snapshot says a protocol *records* no token; that is not proof it has
  none. The dashboard says so wherever it matters.
- The snapshot's ten fields carry no parent-protocol record, so a few rows may
  be a vault or curator of a larger protocol. They are ranked on their own
  TVL all the same, and the dashboard says so.
- Farm steps are generic playbook steps fitted to each protocol's category and
  chains, with costs and times. They are a plan, not a guarantee of an
  airdrop: nothing here predicts whether or when a token is issued.
- One token protocol records a market cap of −$1, an evident data error; the
  model uses only the 128 token protocols with a positive market cap.
