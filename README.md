# Pump.fun Paper Sprint: Sharpest 6h Trader Bot

[![make.fun · u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe](https://make.fun/badge/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe?utm_source=github&utm_medium=readme&utm_campaign=u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe)
[![rank](https://make.fun/badge/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe/aangerk/pumpfun-sharpest-6h-20261214/rank.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe)
[![reward](https://make.fun/badge/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe/aangerk/pumpfun-sharpest-6h-20261214/reward.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe?utm_source=github&utm_medium=readme&utm_campaign=u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe)

A deterministic paper-trading bot for pump.fun bonding curves — a highly
selective momentum follower with tight exits and inflow-chosen probe
round trips — for the make.fun bounty:
https://make.fun/bounty/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe

## Strategy

Most fresh curves bleed after fees, so this bot trades rarely and small.
It waits 10–60 slots after creation, then buys 0.02 SOL only when a curve
is already climbing on broad buying: price up ≥ 12% over ~20 slots,
recent net flow ≥ 0.12 SOL from ≥ 3 buyers, ≥ 8 distinct buyers in
total, creator hasn't sold, and not already up more than 40% from
creation. Exit at +12% take-profit, −5% stop, a trailing stop once up
6%, an 80-slot hold cap, or immediately when the creator sells or flow
turns hard negative. Minimum-size 0.01 SOL probes on the strongest
recent-inflow curves, held at most 25 slots, keep the 20-coin guardrail
on pace. Full detail: [STRATEGY.md](STRATEGY.md).

## Dev-window result

Two identical `grade-local` runs on the dev window (128,058 events):
net PnL **−0.0152 SOL** on 10 SOL paper, 54 fills / 27 coins, 27 round
trips, win rate 14.8%, max drawdown 0.15%, guardrails met, identical
action-log sha256
`63975df4a6106afbe6e15311f013d64908757aa89d4a6524d883705f0ec0a435`.
Honest read: slightly below hold-cash on the dev window, with the loss
mostly the fixed probe/guardrail fee cost; the final window is fresh
data. See [STRATEGY.md](STRATEGY.md) for the full iteration history.

## Files

- `main.ts` — the bot (Node 22 standard library only; the kit's
  `sdk/ts/makefun-bot.ts` shim vendored unchanged in `vendor/`). Run by
  the grader as `node /bot/main.ts`.
- `STRATEGY.md` — strategy notes and dev-window results.
- `LICENSE` — MIT.

## Local check

From the unpacked kit directory:

```sh
node cli/makefun.mjs grade-local --kit . --bot <repo> --driver process --worktree
```

Deterministic: no clock, no randomness, no network — two runs produce
byte-identical action logs.
