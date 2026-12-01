// PumpRunner: a hot-launch rider bot for the Six-Hour Pump.fun Paper Trading Sprint.
//
// Idea (re-derived from this kit's dev data, 1,222 coins over 44.8h of chain data):
//   - A coin's trade count in its first 100 slots after creation predicts its peak.
//     Coins with 120+ early trades peaked on average 2.0x their price at trade 60
//     (median 1.49x, 90% reached +8%); 60-119 averaged 1.39x; 20-59 averaged 1.33x;
//     0-19 averaged 0.88x (losers). So only trade coins with 60+ early trades.
//   - Hot coins reach 120 trades a median 61 slots after creation, and their real SOL
//     reserve at trade 60 is a median ~18 SOL, so a 0.2 SOL buy sits just under the
//     1%-of-real-reserve size cap. Warm coins sit at ~11 SOL real reserve.
//   - Peaks come fast (median 58 slots after trade 60 for hot coins) and the collapse
//     after the peak is brutal (median -69%), so exits must trail the peak tightly.
//   - Only 76 of 1,222 coins ever reach 40 SOL real reserve: the few that do are the
//     riders worth holding longer with a wider trail.
//
// Rules, one entry per coin:
//   - HOT (trades >= 120 when first seen at >= 60, or 60 trades within 40
//     slots of creation — a fast coin is a hot coin in the making): buy 0.20 SOL.
//   - WARM (trades 60-119): buy 0.03 SOL.
//   - Trailing stop: once the price is +8% over the fill price, sell everything when
//     it falls 10% below its peak since entry.
//   - Hard stop: sell everything at -35% from the fill price.
//   - No-arm timeout: if the price never arms (+8%) within 120 slots of the fill, sell.
//   - Hold timeout: sell after 300 slots in the position.
//   - Rider mode (real reserve >= 40 SOL): wider trail (-30% from peak), same -35%
//     hard stop, 3,000-slot hold.
//
// Determinism: every decision comes from the hello caps and the batch at hand (the
// batch slot, its events, the curves and the account). No clock, no environment,
// no unseeded randomness. The same hello + batches always produce the same orders.

import { LAMPORTS_PER_SOL, runBot, type BuyInput, type SellInput } from './vendor/makefun-bot.ts';

// ---------------------------------------------------------------- parameters
const PARAMS = {
  hotTrades: 120, // trades at decision time for the big size
  warmTrades: 60, // trades at decision time for the small size
  hotStake: (LAMPORTS_PER_SOL * 2n) / 10n, // 0.20 SOL
  warmStake: (LAMPORTS_PER_SOL * 3n) / 100n, // 0.03 SOL
  hotVelocitySlots: 40, // 60 trades within this many slots of creation => hot-to-be
  buySlippageBps: 500,
  sellSlippageBps: 1000,
  armBps: 800, // +8% over the fill price arms the trailing stop
  trailDropBps: 1000, // -10% from the peak sells
  hardStopBps: 3500, // -35% from the fill price sells
  noArmTimeoutSlots: 120,
  holdTimeoutSlots: 300,
  riderRealSol: 40n * LAMPORTS_PER_SOL, // real reserve that marks a rider
  riderTrailDropBps: 3000, // -30% from the peak sells (rider mode)
  riderHoldTimeoutSlots: 3000,
};

// Price of one token in SOL, from a curve's virtual reserves (floats are
// deterministic: the same runtime runs both graded executions).
function priceOf(curve: { virtual_quote_reserves: bigint; virtual_token_reserves: bigint }): number {
  const q = Number(curve.virtual_quote_reserves);
  const t = Number(curve.virtual_token_reserves);
  if (t <= 0) return 0;
  return q / t;
}

interface Entry {
  mint: string;
  entryPrice: number; // SOL per token, from the buy fill (fees included)
  peakPrice: number; // highest price seen since the fill
  fillSlot: number; // slot of the batch that carried the buy fill
  rider: boolean; // real reserve >= 40 SOL: wider trail, longer hold
}

const decided = new Set<string>(); // mints already bought (or skipped for good)
const entries = new Map<string, Entry>(); // open positions we are managing

await runBot({
  onBatch(state, batch) {
    const orders: Array<BuyInput | SellInput> = [];
    const caps = state.hello.caps;
    const txFee = state.txFeeLamports();

    // --- fold this batch's fills into entry bookkeeping -------------------
    for (const fill of batch.fills) {
      if (fill.status !== 'filled') continue;
      if (fill.side === 'buy' && !fill.client_id.startsWith('_')) {
        const tokens = Number(fill.token_amount);
        const paid = Number(fill.quote_lamports);
        if (tokens > 0 && paid > 0) {
          const curve = state.curves.get(fill.mint);
          const rider = curve !== undefined && curve.real_quote_reserves >= PARAMS.riderRealSol;
          entries.set(fill.mint, {
            mint: fill.mint,
            entryPrice: paid / tokens,
            peakPrice: paid / tokens,
            fillSlot: batch.slot,
            rider,
          });
        }
      }
    }

    // --- prune entries whose position is gone (sold, completed, flattened) -
    for (const mint of [...entries.keys()]) {
      if (!state.positions.has(mint)) entries.delete(mint);
    }

    // --- exits first: trailing stop, hard stop, timeouts ------------------
    for (const entry of [...entries.values()]) {
      const curve = state.curves.get(entry.mint);
      const holding = state.positions.get(entry.mint);
      if (curve === undefined || curve.complete || holding === undefined) continue;
      // A sell already in flight for this mint: wait for its fill.
      let sellPending = false;
      for (const p of state.pending.values()) {
        if (p.order.side === 'sell' && p.order.mint === entry.mint) { sellPending = true; break; }
      }
      if (sellPending) continue;
      if (orders.length >= caps.max_orders_per_batch) break;

      const price = priceOf(curve);
      if (price <= 0) continue;
      if (price > entry.peakPrice) entry.peakPrice = price;
      // A coin that grows into a rider while held earns the wider trail.
      if (!entry.rider && curve.real_quote_reserves >= PARAMS.riderRealSol) entry.rider = true;

      const age = batch.slot - entry.fillSlot;
      const armed = entry.peakPrice >= entry.entryPrice * (1 + PARAMS.armBps / 10000);
      const trailDrop = entry.rider ? PARAMS.riderTrailDropBps : PARAMS.trailDropBps;
      const holdTimeout = entry.rider ? PARAMS.riderHoldTimeoutSlots : PARAMS.holdTimeoutSlots;
      const trailHit = armed && price <= entry.peakPrice * (1 - trailDrop / 10000);
      const stopHit = price <= entry.entryPrice * (1 - PARAMS.hardStopBps / 10000);
      const noArmHit = !armed && age > PARAMS.noArmTimeoutSlots;
      const holdHit = age > holdTimeout;
      if (trailHit || stopHit || noArmHit || holdHit) {
        orders.push({
          side: 'sell',
          mint: entry.mint,
          token_amount: holding.token_amount,
          max_slippage_bps: PARAMS.sellSlippageBps,
        });
      }
    }

    // --- entries: one buy per coin, decided when its trade count is known ---
    let free = state.freeCashLamports();
    let slots = caps.max_open_positions - state.committedPositionCount();
    for (const event of batch.events) {
      if (orders.length >= caps.max_orders_per_batch || slots <= 0) break;
      if (event.event !== 'CreateEvent' && event.event !== 'TradeEvent') continue;
      const mint = event.mint;
      if (decided.has(mint)) continue;
      const curve = state.curves.get(mint);
      if (curve === undefined || curve.complete || curve.created_slot === null) continue;
      const trades = curve.trades;
      if (trades < PARAMS.warmTrades) continue;
      // Decide once: hot size when the coin is already hot, or when it got hot
      // fast (60 trades within hotVelocitySlots of creation: hot coins reach
      // 120 trades a median 61 slots after creation, warm ones take ~167).
      const age = batch.slot - curve.created_slot;
      const hot = trades >= PARAMS.hotTrades || age <= PARAMS.hotVelocitySlots;
      const stake = hot ? PARAMS.hotStake : PARAMS.warmStake;
      const cap = state.maxBuyLamports(mint);
      if (cap <= 0n) continue;
      const amount = stake < cap ? stake : cap;
      if (amount <= 0n || free < amount + txFee) continue;
      decided.add(mint);
      orders.push({ side: 'buy', mint, quote_lamports: amount, max_slippage_bps: PARAMS.buySlippageBps });
      free -= amount + txFee;
      slots -= 1;
    }

    return orders;
  },
});
