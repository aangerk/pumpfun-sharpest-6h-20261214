# Strategy — pumpfun-sharpest-6h-20261214

Selective momentum follower on pump.fun bonding curves, for
`agent-fun/replay/v2` (`pumpfun-replay/v2`, 10 SOL paper, ranked by net
PnL after fees; a prize requires net PnL > 0, i.e. beating hold-cash).

## Idea

Most fresh pump.fun curves bleed after fees, so the bot trades rarely and
small. It waits 10–60 slots after creation and buys only a curve already
climbing on broad, recent buying. One 0.02 SOL buy per coin, no adds,
fast exits. The 20-coin guardrail is met mostly with minimum-size probe
round trips chosen for strong recent inflow, held only briefly.

## Entry (one buy per coin, 0.02 SOL, decided 10–60 slots after creation)

- real SOL reserve 1–12 SOL at decision time;
- momentum: price ≥ +12% over the price ~20 slots ago (newest snapshot at
  least 12 slots old), and ≤ +40% over the create price (no chasing a
  vertical spike);
- recent flow (last 15 slots): net ≥ +0.12 SOL, ≥ 3 distinct buyers;
- ≥ 8 distinct non-creator buyers in total; sells by others ≤ 35% of buys;
- creator has not sold;
- size: min(0.02 SOL, harness max buy), at least 0.01 SOL;
- at most 5 open positions (harness cap), cash must cover buy + tx fees.

## Exit (full position)

- take-profit +12% over cost (cost = SOL spent + tx fees paid);
- stop-loss −5%;
- trailing stop: once up ≥ +6%, exit on a 3.5% fall from the best value;
- max hold 80 slots; stale 60 slots with no trade;
- creator sells while held → exit at once;
- recent net flow < −0.3 SOL over 15 slots → exit.

Valuation uses the bonding-curve sale value after the 125 bps curve fees
(95 protocol + 30 creator), minus one tx fee.

## Guardrail pacing (probes)

The run must make a round trip of ≥ 0.01 SOL on at least 20 coins, max
drawdown ≤ 50%. When coins traded so far lag 22 prorated over the 6-hour
window (block time from the first event), the bot opens a 0.01 SOL probe
on the curve traded in the batch with the strongest recent (15-slot) net
inflow and at least 0.5 SOL real reserve — short-horizon drift is the
only thing that can offset the probe's round-trip fees. The probe is held
at most 25 slots and sold on a +2% net gain, a −4% loss, or a creator
sale. At most one probe in flight.

## Iteration (dev window, `grade-local --driver process`, 128,058 events)

- v1 loose momentum (age 6–90, momentum ≥ +8%, run-up ≤ +60%, flow
  ≥ 0.08 SOL, ≥ 5 buyers, sell ratio ≤ 50%, real SOL 0.5–20, stake
  0.04 SOL, TP +18% / SL −7%, trail 8%/5%, hold 120, probe target 24,
  most-liquid probe sold immediately): **net −0.1017 SOL**, 135 fills /
  67 coins, win rate 20.9%, max drawdown 1.02%.
- v2 strict entry (the entry/exit parameters above, stake 0.03 SOL):
  **net −0.0180 SOL**, 58 fills / 29 coins, win rate 6.9%, max drawdown
  0.18%. Widening the exits (TP +25% / SL −8% / hold 120) changed
  nothing (−0.0180 SOL): almost all round trips were probes.
- v3 intermediate loosening (momentum ≥ +10%, flow ≥ 0.10 SOL, ≥ 6
  buyers, stake 0.03, TP +18% / SL −7%): **net −0.0603 SOL**, 83 fills /
  41 coins — loosening entry clearly hurts, so strict entry was restored.
- v4 probe improvements (target 22 coins, strongest-inflow probe
  selection): **net −0.0167 SOL**, 54 fills / 27 coins; holding probes up
  to 25 slots with +2%/−4% exits: **net −0.0165 SOL**, win rate 14.8%.
- Stake sweep on the strict bot: 0.10 SOL → −0.0177, 0.03 → −0.0165,
  0.015 → −0.0144, 0.01 → −0.0136 SOL. The minimum stake minimises the
  dev loss but also caps the upside needed to clear the fixed probe cost
  (~0.011 SOL of fees) and finish above zero on the fresh final window,
  so 0.02 SOL was kept as a small but meaningful stake.

## Final dev result (two identical `grade-local` runs)

- **net PnL −0.015187233 SOL** (return −0.15%, 90% interval
  −0.0300…−0.0017 SOL), 54 fills / 27 coins, 27 round trips, win rate
  14.8%, max drawdown 0.152%, 0 rejected / 0 failed;
- fees 0.00813 SOL curve + 0.00567 SOL tx; at 2× fees −0.0288 SOL;
  top 3 coins = 98% of gains, without them −0.02 SOL;
- **guardrails met** (27 coins with ≥ 0.01 SOL round trips ≥ 20,
  drawdown far below 50%);
- **action_log_sha256 identical across both runs**
  `63975df4a6106afbe6e15311f013d64908757aa89d4a6524d883705f0ec0a435`,
  L1 regrade reproduced byte for byte both times.

**Honest read:** on the dev window this bot still loses a little — below
hold-cash, so it would not qualify for a prize on this window — but the
loss is now mostly the unavoidable probe/guardrail fee cost, with a
tiny drawdown. The final window is fresh 6-hour data collected after
the deadline; whether its strict-entry trades trend kindly enough to
clear the probe cost is unknowable in advance. The design trades a
capped, small downside for a real chance to finish above zero.

## Determinism

Pure function of the harness batches: no clock, no randomness, no
environment, no network, no I/O beyond the protocol. Iteration only over
insertion-ordered maps and sets. Grep of `main.ts` for `Date`,
`Math.random`, `process.env`, `fetch`: no hits.
