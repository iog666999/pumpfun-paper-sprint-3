// Deterministic two-leg paper trader for the pump.fun replay harness.
//
// The economics that shape this bot, from studying an earlier dev window:
// a bonding curve's price tracks its real SOL reserve almost mechanically,
// so sustained net buying is the only momentum signal worth reading; most
// launches peak early and bleed, while the rare coin that pushes its real
// reserve deep into the curve can complete (migrate) at a large multiple of
// its launch price. Round-trip curve fees (95 bps protocol + 30 bps
// creator, both ways) plus a fixed per-transaction fee make frequent small
// flips a slow bleed, so the frequent leg is kept tiny and exists mainly to
// satisfy the breadth guardrail (round trips of at least 0.01 SOL on at
// least 20 coins). The rare, large leg carries the expected profit and
// also most of the variance: in a fresh six-hour final window the outcome
// hinges on whether a handful of deep-curve coins happen to complete.
//
// Everything here is a pure function of the batch stream: no wall clock, no
// randomness, no I/O, and every amount is a BigInt count of lamports, so
// two grading runs emit byte-identical action logs.

import {
  BPS,
  type Batch,
  type Bot,
  type BotState,
  type OrderInput,
  type Pubkey,
} from './vendor/makefun-bot.ts';

// Combined curve fee charged on a trade, in basis points.
const CURVE_FEE_BPS = 125n;
// Accept whatever the curve gives at fill time; the decision logic, not a
// slippage guard, is what controls risk at these sizes.
const NO_SLIPPAGE_GUARD = 10_000;

/** One trading leg: when to enter a coin, how much to stake, when to leave. */
export interface LegConfig {
  tag: string;
  stakeLamports: bigint;
  smallestBuyLamports: bigint;
  reserveFloorLamports: bigint;
  reserveCeilingLamports: bigint;
  flowWindowSlots: number;
  flowNetFloorLamports: bigint;
  flowBuysFloor: number;
  flowBuyersFloor: number;
  runupFloorBps: bigint;
  runupCeilingBps: bigint;
  takeProfitBps: bigint;
  stopLossBps: bigint;
  maxHoldSlots: number;
  bailWhenCreatorSells: boolean;
}

interface TapePrint {
  slot: number;
  buy: boolean;
  lamports: bigint;
  user: Pubkey;
}

/** What the bot remembers about one mint between batches. */
interface CoinMemory {
  bornSlot: number | null;
  creator: Pubkey | null;
  startQuote: bigint;
  startToken: bigint;
  creatorHasSold: boolean;
  finished: boolean;
  prints: TapePrint[];
  legsTried: Set<string>;
}

/** Bookkeeping for a position this bot opened (or is opening). */
interface OpenTrade {
  leg: LegConfig;
  decidedSlot: number;
  txFeesPaid: bigint;
}

/** Lamports a sale of `tokens` would net against reserves (vq, vt), after curve fees. */
function netSaleProceeds(tokens: bigint, vq: bigint, vt: bigint): bigint {
  if (tokens <= 0n || vt <= 0n) return 0n;
  const gross = (tokens * vq) / (vt + tokens);
  const fee = (gross * CURVE_FEE_BPS + BPS - 1n) / BPS;
  return gross - fee;
}

/**
 * Build the bot from an ordered list of legs. Legs are tried in list order
 * each batch, so put the leg that matters most first: it gets first claim
 * on the limited open-position slots.
 */
export function buildBot(legs: readonly LegConfig[]): Bot {
  const coins = new Map<Pubkey, CoinMemory>();
  const openTrades = new Map<Pubkey, OpenTrade>();
  const longestWindow = Math.max(...legs.map((leg) => leg.flowWindowSlots));

  function memoryFor(mint: Pubkey): CoinMemory {
    let memory = coins.get(mint);
    if (memory === undefined) {
      memory = {
        bornSlot: null,
        creator: null,
        startQuote: 0n,
        startToken: 1n,
        creatorHasSold: false,
        finished: false,
        prints: [],
        legsTried: new Set<string>(),
      };
      coins.set(mint, memory);
    }
    return memory;
  }

  /** Net bought lamports, buy count and distinct buyers inside the window ending now. */
  function recentFlow(
    memory: CoinMemory,
    now: number,
    windowSlots: number,
  ): { net: bigint; buys: number; buyers: number } {
    let net = 0n;
    let buys = 0;
    const buyers = new Set<Pubkey>();
    for (const print of memory.prints) {
      if (print.slot <= now - windowSlots) continue;
      if (print.buy) {
        net += print.lamports;
        buys += 1;
        buyers.add(print.user);
      } else {
        net -= print.lamports;
      }
    }
    return { net, buys, buyers: buyers.size };
  }

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const now = batch.slot;
      const txFee = state.txFeeLamports();
      const touched = new Set<Pubkey>();

      // Fold this batch's chain events into per-coin memory.
      for (const event of batch.events) {
        const memory = memoryFor(event.mint);
        if (event.event === 'CreateEvent') {
          memory.bornSlot = event.slot;
          memory.creator = event.creator;
          memory.startQuote = BigInt(event.virtual_quote_reserves);
          memory.startToken = BigInt(event.virtual_token_reserves);
        } else if (event.event === 'TradeEvent') {
          memory.prints.push({
            slot: event.slot,
            buy: event.is_buy,
            lamports: BigInt(event.sol_amount),
            user: event.user,
          });
          touched.add(event.mint);
          if (!event.is_buy && event.user === memory.creator) {
            memory.creatorHasSold = true;
          }
        } else {
          memory.finished = true;
        }
      }

      // Old prints can never enter a flow window again; drop them so the
      // per-batch scan stays proportional to recent activity.
      for (const mint of touched) {
        const prints = coins.get(mint)!.prints;
        let stale = 0;
        while (stale < prints.length && prints[stale]!.slot <= now - longestWindow - 5) {
          stale += 1;
        }
        if (stale > 0) prints.splice(0, stale);
      }

      // Charge the transaction fees our fills actually paid to their trades,
      // so exit thresholds are measured against true all-in cost.
      for (const fill of batch.fills) {
        if (fill.client_id.startsWith('_')) continue;
        const trade = openTrades.get(fill.mint);
        if (trade !== undefined && fill.status !== 'rejected') {
          trade.txFeesPaid += BigInt(fill.tx_fee_lamports);
        }
      }

      const markByMint = new Map(batch.marks.map((mark) => [mark.mint, mark] as const));
      const buyPending = new Set<Pubkey>();
      const sellPending = new Set<Pubkey>();
      for (const pending of state.pending.values()) {
        if (pending.order.side === 'buy') buyPending.add(pending.order.mint);
        else sellPending.add(pending.order.mint);
      }

      const orders: OrderInput[] = [];
      const orderCap = state.hello.caps.max_orders_per_batch;

      // Exits before entries: a slot freed this batch can be reused below,
      // and a position past its stop should never wait behind a new buy.
      for (const [mint, trade] of openTrades) {
        if (orders.length >= orderCap) break;
        const holding = state.positions.get(mint);
        if (holding === undefined) {
          // The buy never landed (rejected or failed) and nothing is in
          // flight, so this trade is over before it began.
          if (!buyPending.has(mint) && !sellPending.has(mint)) openTrades.delete(mint);
          continue;
        }
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue; // harness closes it
        if (sellPending.has(mint)) continue;

        const mark = markByMint.get(mint);
        const vq = mark !== undefined ? BigInt(mark.virtual_quote_reserves) : curve.virtual_quote_reserves;
        const vt = mark !== undefined ? BigInt(mark.virtual_token_reserves) : curve.virtual_token_reserves;
        const exitValue = netSaleProceeds(holding.token_amount, vq, vt) - txFee;
        const allInCost = holding.cost_lamports + trade.txFeesPaid;

        let shouldExit = now - trade.decidedSlot >= trade.leg.maxHoldSlots;
        if (allInCost > 0n) {
          if (exitValue * BPS <= allInCost * (BPS - trade.leg.stopLossBps)) shouldExit = true;
          if (exitValue * BPS >= allInCost * (BPS + trade.leg.takeProfitBps)) shouldExit = true;
        }
        if (trade.leg.bailWhenCreatorSells && coins.get(mint)?.creatorHasSold) {
          shouldExit = true;
        }
        if (!shouldExit) continue;

        orders.push({
          side: 'sell',
          mint,
          token_amount: holding.token_amount,
          max_slippage_bps: NO_SLIPPAGE_GUARD,
        });
      }

      // Entries, leg by leg in priority order. Cash and the position count
      // are tracked locally because orders queued in this same reply are
      // not yet visible through the state helpers.
      let spendable = state.freeCashLamports() - txFee * BigInt(orders.length);
      let committed = state.committedPositionCount();
      const positionCap = state.hello.caps.max_open_positions;

      for (const leg of legs) {
        for (const mint of touched) {
          if (orders.length >= orderCap) break;
          if (committed >= positionCap) break;

          const memory = coins.get(mint)!;
          if (memory.bornSlot === null || memory.finished) continue;
          if (memory.creatorHasSold) continue;
          if (memory.legsTried.has(leg.tag)) continue;
          if (openTrades.has(mint) || buyPending.has(mint) || sellPending.has(mint)) continue;

          const curve = state.curves.get(mint);
          if (curve === undefined || curve.complete) continue;
          const reserve = curve.real_quote_reserves;
          if (reserve < leg.reserveFloorLamports || reserve > leg.reserveCeilingLamports) {
            continue;
          }

          const flow = recentFlow(memory, now, leg.flowWindowSlots);
          if (flow.buys < leg.flowBuysFloor || flow.buyers < leg.flowBuyersFloor) continue;
          if (flow.net < leg.flowNetFloorLamports) continue;

          // Price now versus price at creation, in bps over the start,
          // cross-multiplied to stay in integers:
          //   (vq/vt) / (startQuote/startToken) - 1
          if (memory.startQuote <= 0n || curve.virtual_token_reserves <= 0n) continue;
          const runupBps =
            (curve.virtual_quote_reserves * memory.startToken * BPS) /
              (curve.virtual_token_reserves * memory.startQuote) -
            BPS;
          if (runupBps < leg.runupFloorBps || runupBps > leg.runupCeilingBps) continue;

          // Never stake more than the harness allows on this coin (1% of
          // its real reserve), and never below the guardrail's round-trip
          // floor, where fees would eat the trade alive anyway.
          const allowed = state.maxBuyLamports(mint);
          const stake = leg.stakeLamports < allowed ? leg.stakeLamports : allowed;
          if (stake < leg.smallestBuyLamports) continue;
          if (spendable < stake + txFee) continue;

          orders.push({
            side: 'buy',
            mint,
            quote_lamports: stake,
            max_slippage_bps: NO_SLIPPAGE_GUARD,
          });
          spendable -= stake + txFee;
          committed += 1;
          memory.legsTried.add(leg.tag);
          // Record the trade at decision time; the fill two slots later
          // confirms it, and the exit pass above cleans up if it never lands.
          openTrades.set(mint, { leg, decidedSlot: now, txFeesPaid: 0n });
        }
      }

      return orders;
    },
  };
}
