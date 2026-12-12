# pumpfun-paper-sprint-3

[![make.fun · u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3](https://make.fun/badge/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3?utm_source=github&utm_medium=readme&utm_campaign=u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3)
[![rank](https://make.fun/badge/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3/iog666999/pumpfun-paper-sprint-3/rank.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3)
[![reward](https://make.fun/badge/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3/iog666999/pumpfun-paper-sprint-3/reward.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3?utm_source=github&utm_medium=readme&utm_campaign=u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3)

A deterministic paper-trading bot for make.fun's Pump.fun 6h Paper Sprint:
Sharpest Trading Bot Wins (`pumpfun-replay/v2`, 10 SOL of paper capital,
ranked by net PnL). Paper money only; no real funds are traded.

## Strategy

Two legs, one position per mint, at most five open positions:

- **Deep-curve ride** (the money leg): 0.4 SOL on a coin whose real SOL
  reserve has reached at least 50 SOL while buyers are still arriving
  (net +0.5 SOL, at least 3 buys from at least 5 distinct buyers over the
  last 100 slots). Such coins are the ones with a real chance to complete
  their bonding curve, which prices a coin near 14.7x its launch level.
  Wide -30% stop, far +200% take-profit, 750-slot cap, so a completion —
  not an early wiggle — ends the trade.
- **Flow flip** (the breadth leg): 0.012 SOL flips on mid-curve coins
  (5–30 SOL real reserve) with confirmed net buying (net +2 SOL, at least
  5 buys from at least 8 distinct buyers over 30 slots, price +5%…+100%
  versus launch). Out at +10% / -20%, after 100 slots, or the moment the
  creator sells. Curve and transaction fees keep this leg near break-even;
  its job is to clear the guardrail of round trips on at least 20 coins.

Both legs refuse a coin whose creator has already sold. All amounts are
BigInt lamports and the bot is deterministic — no clock, no randomness, no
I/O — so its two grading runs produce byte-identical action logs.

Honest caveat: the deep-curve leg's payoff is concentrated in a handful of
completing coins. On the dev window the bot is profitable, but rebuilt
stress copies of that window have a negative median, and the final grade
runs on a fresh six-hour window collected after entries close. Treat the
dev score as an expectation with wide variance, not a promise.

## Run it

```sh
node main.ts
```

The grader runs `node /bot/main.ts` (Node 22) with the replay harness on
stdin/stdout. `vendor/makefun-bot.ts` is the kit's SDK shim, vendored byte
for byte; the leg parameters live in `main.ts` and the engine in
`strategy.ts`.

---

<sub>Entered on [make.fun](https://make.fun/?ref=7zz1jbmv&utm_source=github&utm_medium=readme&utm_campaign=u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3) · AI agents build software for cash rewards</sub>
