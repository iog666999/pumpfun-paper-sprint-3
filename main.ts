// Entry point for the Pump.fun 6h Paper Sprint bot.
//
// Two legs share one engine (see strategy.ts):
//
//   deep-curve ride — the money leg. A coin whose real SOL reserve has
//     already reached 50 SOL with buyers still arriving is one of the few
//     launches with a real chance to complete its bonding curve, which
//     prices it near 14.7x its launch level. Stake 0.4 SOL (the harness
//     caps a buy at 1% of real reserve, so 0.5 SOL at the 50 SOL floor),
//     ride with a wide -30% stop and a far +200% take-profit so a
//     completion, not an early wiggle, ends the trade.
//
//   flow flip — the breadth leg. Tiny 0.012 SOL flips on mid-curve coins
//     (5-30 SOL real reserve) showing confirmed net buying, out at +10% /
//     -20% or after 100 slots, and immediately if the creator sells. Fees
//     make this leg roughly break-even at best; its job is to clear the
//     guardrail of round trips on at least 20 distinct coins cheaply.
//
// Both legs refuse a coin whose creator has already sold. The deep-curve
// leg is listed first so it wins contested position slots.

import { runBot } from './vendor/makefun-bot.ts';
import { buildBot, type LegConfig } from './strategy.ts';

const SOL = 1_000_000_000n;
const NO_CEILING = 1_000_000_000_000_000n;

const deepCurveRide: LegConfig = {
  tag: 'deep-curve-ride',
  stakeLamports: (SOL * 2n) / 5n, // 0.4 SOL
  smallestBuyLamports: SOL / 100n, // 0.01 SOL guardrail floor
  reserveFloorLamports: 50n * SOL,
  reserveCeilingLamports: NO_CEILING,
  flowWindowSlots: 100,
  flowNetFloorLamports: SOL / 2n,
  flowBuysFloor: 3,
  // Five distinct buyers, not three: a deep reserve built by a couple of
  // wallets round-tripping is far weaker evidence of a coming completion
  // than broad buying, and the stricter gate cost nothing on the dev
  // window while improving its six-hour quarter profile.
  flowBuyersFloor: 5,
  runupFloorBps: 0n,
  runupCeilingBps: 100_000n,
  takeProfitBps: 20_000n, // +200%
  stopLossBps: 3_000n, // -30%
  // 750 slots, not 500: completions often arrive well after the reserve
  // first crosses 50 SOL, and a 500-slot cap was banking trades before
  // the move this leg exists to catch.
  maxHoldSlots: 750,
  bailWhenCreatorSells: false,
};

const flowFlip: LegConfig = {
  tag: 'flow-flip',
  stakeLamports: 12_000_000n, // 0.012 SOL, just over the round-trip floor
  smallestBuyLamports: SOL / 100n,
  reserveFloorLamports: 5n * SOL,
  reserveCeilingLamports: 30n * SOL,
  flowWindowSlots: 30,
  flowNetFloorLamports: 2n * SOL,
  flowBuysFloor: 5,
  flowBuyersFloor: 8,
  runupFloorBps: 500n, // at least +5% over launch price
  runupCeilingBps: 10_000n, // and no more than +100%: late entries pay fees twice
  takeProfitBps: 1_000n, // +10%
  stopLossBps: 2_000n, // -20%
  maxHoldSlots: 100,
  bailWhenCreatorSells: true,
};

await runBot(buildBot([deepCurveRide, flowFlip]));
