// pumpfun-sharpest-6h-20261214
// Pump.fun Paper Sprint: Sharpest 6h Trader Wins
// make.fun bounty u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe
//
// Selective momentum follower for pump.fun bonding curves. The bot waits
// briefly after a coin is created and only buys when the curve is already
// rising on broad, recent buying: a clear price climb over roughly twenty
// slots, material positive net flow, several distinct non-creator buyers,
// little selling by others, and no creator sale. It takes one small
// position per coin and never averages down. Exits are deliberately fast:
// take-profit, stop-loss, a trailing stop after a modest gain, a hold cap,
// stale-coin exit, creator-sale exit, and hard negative-flow exit. Small
// probe round trips keep the 20-coin guardrail comfortably on pace.
//
// The protocol shim is the kit SDK vendored unchanged in vendor/. The bot
// is a pure function of the harness batches: no clock, randomness,
// environment, network, or file access, and iteration is insertion-ordered.

import {
  BPS,
  runBot,
  type Batch,
  type BotState,
  type OrderInput,
  type Pubkey,
} from "./vendor/makefun-bot.ts";

// Entry tuning, tightened over several dev-window grade-local runs;
// STRATEGY.md records the iteration and the honest dev numbers.
const ENTRY_MIN_AGE = 10;
const ENTRY_MAX_AGE = 60;
// 0.02 SOL: dev loss was stake-sensitive (0.10 -> -0.0177, 0.03 -> -0.0165,
// 0.015 -> -0.0144, 0.01 -> -0.0136 SOL), but the minimum stake also caps
// the upside needed to clear the fixed probe cost and finish above zero
// on the fresh final window, so keep a small but meaningful stake.
const STAKE_LAMPORTS = 20_000_000n;
const MIN_BUY_LAMPORTS = 10_000_000n;
const MIN_REAL_SOL = 1_000_000_000n;
const MAX_REAL_SOL = 12_000_000_000n;
const MOMENTUM_MIN_BPS = 1200n;
const MAX_RUNUP_BPS = 4000n;
const FLOW_WINDOW = 15;
const MIN_FLOW_LAMPORTS = 120_000_000n;
const MIN_RECENT_BUYERS = 3;
const MIN_BUYERS = 8;
const MAX_SELL_RATIO_BPS = 3500n;
const BUY_SLIPPAGE_BPS = 10_000;

// Exit tuning: bank a moderate win, cut losses early, trail after +6%.
const TP_BPS = 1200n;
const SL_BPS = 500n;
const TRAIL_ARM_BPS = 600n;
const TRAIL_BPS = 350n;
const MAX_HOLD = 80;
const STALE_SLOTS = 60;
const EXIT_FLOW_LAMPORTS = 300_000_000n;

// Guardrail pacing: aim a little above the required 20 round-trip coins.
const TARGET_COINS = 22;
const WINDOW_SECONDS = 21_600;
const PROBE_LAMPORTS = 10_000_000n;
const MAX_PROBES = 1;
const FEE_BPS = 125n;

function sellValue(tokens: bigint, vq: bigint, vt: bigint): bigint {
  if (tokens <= 0n || vt <= 0n) return 0n;
  const gross = (tokens * vq) / (vt + tokens);
  return gross - (gross * FEE_BPS + BPS - 1n) / BPS;
}

function priceRatioBps(vq: bigint, vt: bigint, vq0: bigint, vt0: bigint): bigint {
  if (vt <= 0n || vq0 <= 0n || vt0 <= 0n) return 0n;
  return (vq * vt0 * BPS) / (vt * vq0);
}

interface Snap { slot: number; vq: bigint; vt: bigint; }
interface Tick { slot: number; isBuy: boolean; sol: bigint; user: Pubkey; }
interface Coin {
  mint: Pubkey;
  createSlot: number;
  creator: Pubkey;
  vq0: bigint;
  vt0: bigint;
  devSold: boolean;
  trades: number;
  buyers: Set<Pubkey>;
  bought: bigint;
  soldByOthers: bigint;
  lastTradeSlot: number;
  snaps: Snap[];
  recent: Tick[];
  boughtOnce: boolean;
  done: boolean;
  complete: boolean;
}
interface Held {
  openedSlot: number;
  txPaid: bigint;
  best: bigint;
  devSoldAtOpen: boolean;
}

const coins = new Map<Pubkey, Coin>();
const watch = new Set<Pubkey>();
const held = new Map<Pubkey, Held>();
const selling = new Set<Pubkey>();
const probes = new Map<Pubkey, boolean>();
const probeOpened = new Map<Pubkey, number>();
const myCoins = new Set<Pubkey>();
let firstTime: number | null = null;
let lastTime: number | null = null;

function readEvents(batch: Batch): void {
  for (const e of batch.events) {
    if (e.event === "CreateEvent") {
      coins.set(e.mint, {
        mint: e.mint,
        createSlot: e.slot,
        creator: e.creator,
        vq0: BigInt(e.virtual_quote_reserves),
        vt0: BigInt(e.virtual_token_reserves),
        devSold: false,
        trades: 0,
        buyers: new Set(),
        bought: 0n,
        soldByOthers: 0n,
        lastTradeSlot: e.slot,
        snaps: [],
        recent: [],
        boughtOnce: false,
        done: false,
        complete: false,
      });
      watch.add(e.mint);
    } else if (e.event === "TradeEvent") {
      const c = coins.get(e.mint);
      if (c === undefined) continue;
      const sol = BigInt(e.sol_amount);
      c.trades += 1;
      c.lastTradeSlot = e.slot;
      c.recent.push({ slot: e.slot, isBuy: e.is_buy, sol, user: e.user });
      const isDev = e.user === c.creator;
      if (e.is_buy) {
        c.bought += sol;
        if (!isDev) c.buyers.add(e.user);
      } else if (isDev) {
        c.devSold = true;
      } else {
        c.soldByOthers += sol;
      }
      const vq = BigInt(e.virtual_quote_reserves);
      const vt = BigInt(e.virtual_token_reserves);
      const last = c.snaps[c.snaps.length - 1];
      if (last !== undefined && last.slot === e.slot) {
        last.vq = vq;
        last.vt = vt;
      } else {
        c.snaps.push({ slot: e.slot, vq, vt });
      }
      while (c.snaps.length > 0 && c.snaps[0]!.slot <= e.slot - 40) c.snaps.shift();
    } else {
      const c = coins.get(e.mint);
      if (c !== undefined) {
        c.complete = true;
        c.done = true;
        watch.delete(e.mint);
      }
    }
  }
}

function flow(c: Coin, slot: number): { net: bigint; buyers: number } {
  const from = slot - FLOW_WINDOW;
  let drop = 0;
  while (drop < c.recent.length && c.recent[drop]!.slot <= from) drop++;
  if (drop > 0) c.recent.splice(0, drop);
  let net = 0n;
  const buyers = new Set<Pubkey>();
  for (const t of c.recent) {
    if (t.isBuy) {
      net += t.sol;
      if (t.user !== c.creator) buyers.add(t.user);
    } else {
      net -= t.sol;
    }
  }
  return { net, buyers: buyers.size };
}

function momentumBps(c: Coin, slot: number, vq: bigint, vt: bigint): bigint {
  let ref: Snap | undefined;
  for (const s of c.snaps) {
    if (s.slot > slot - 12) break;
    ref = s;
  }
  if (ref === undefined) return 0n;
  return priceRatioBps(vq, vt, ref.vq, ref.vt);
}

function hasPendingBuy(state: BotState, mint: Pubkey): boolean {
  for (const p of state.pending.values()) {
    if (p.order.mint === mint && p.order.side === "buy") return true;
  }
  return false;
}

function hasPendingSell(state: BotState, mint: Pubkey): boolean {
  for (const p of state.pending.values()) {
    if (p.order.mint === mint && p.order.side === "sell") return true;
  }
  return false;
}

await runBot({
  onBatch(state, batch) {
    readEvents(batch);
    for (const e of batch.events) {
      if (e.block_time !== null) {
        if (firstTime === null) firstTime = e.block_time;
        if (lastTime === null || e.block_time > lastTime) lastTime = e.block_time;
      }
    }
    const traded: Pubkey[] = [];
    for (const e of batch.events) {
      if (e.event === "TradeEvent" && !traded.includes(e.mint)) traded.push(e.mint);
    }

    const orders: OrderInput[] = [];
    const cap = state.hello.caps.max_orders_per_batch;
    const tx = state.txFeeLamports();
    const marks = new Map<Pubkey, { vq: bigint; vt: bigint }>();
    for (const m of batch.marks) {
      marks.set(m.mint, {
        vq: BigInt(m.virtual_quote_reserves),
        vt: BigInt(m.virtual_token_reserves),
      });
    }

    for (const f of batch.fills) {
      if (f.client_id.startsWith("_")) {
        held.delete(f.mint);
        selling.delete(f.mint);
        probes.delete(f.mint);
        continue;
      }
      if (f.status === "filled") myCoins.add(f.mint);
      if (f.side === "buy" && f.status === "filled" && probes.has(f.mint)) {
        probeOpened.set(f.mint, f.slot);
      }
      const h = held.get(f.mint);
      if (f.status !== "rejected" && h !== undefined) h.txPaid += BigInt(f.tx_fee_lamports);
      if (f.side === "buy" && f.status === "filled" && h === undefined) {
        held.set(f.mint, {
          openedSlot: f.slot,
          txPaid: BigInt(f.tx_fee_lamports),
          best: 0n,
          devSoldAtOpen: coins.get(f.mint)?.devSold ?? false,
        });
      }
    }
    for (const mint of [...selling]) {
      if (!hasPendingSell(state, mint)) selling.delete(mint);
    }
    for (const mint of [...held.keys()]) {
      if (!state.positions.has(mint) && !selling.has(mint) && !hasPendingBuy(state, mint)) {
        held.delete(mint);
      }
    }

    // Exits first, so a slot is never spent adding while a position rots.
    for (const [mint, pos] of state.positions) {
      if (orders.length >= cap) break;
      if (selling.has(mint) || probes.has(mint)) continue;
      const c = coins.get(mint);
      let h = held.get(mint);
      if (h === undefined) {
        h = { openedSlot: state.slot, txPaid: tx, best: 0n, devSoldAtOpen: c?.devSold ?? false };
        held.set(mint, h);
      }
      let mk = marks.get(mint);
      if (mk === undefined) {
        const cv = state.curves.get(mint);
        if (cv === undefined) continue;
        mk = { vq: cv.virtual_quote_reserves, vt: cv.virtual_token_reserves };
      }
      const value = sellValue(pos.token_amount, mk.vq, mk.vt) - tx;
      const basis = pos.cost_lamports + h.txPaid;
      if (value > h.best) h.best = value;
      let exit = false;
      if (basis > 0n) {
        if (value * BPS >= basis * (BPS + TP_BPS)) exit = true;
        if (value * BPS <= basis * (BPS - SL_BPS)) exit = true;
        if (h.best * BPS >= basis * (BPS + TRAIL_ARM_BPS) && value * BPS <= h.best * (BPS - TRAIL_BPS)) {
          exit = true;
        }
      }
      if (state.slot - h.openedSlot >= MAX_HOLD) exit = true;
      if (c !== undefined) {
        if (c.devSold && !h.devSoldAtOpen) exit = true;
        if (state.slot - c.lastTradeSlot >= STALE_SLOTS) exit = true;
        if (flow(c, state.slot).net < -EXIT_FLOW_LAMPORTS) exit = true;
      }
      if (!exit) continue;
      orders.push({ side: "sell", mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
      selling.add(mint);
      if (c !== undefined) {
        c.done = true;
        watch.delete(mint);
      }
    }

    // Probes are held only briefly: long enough for the inflow that
    // selected the coin to offset round-trip fees, never as a real bet.
    // Sell on a small net gain, a small loss, creator sale, or timeout.
    for (const [mint, sellingProbe] of probes) {
      const pos = state.positions.get(mint);
      const curve = state.curves.get(mint);
      if (pos === undefined) {
        if (!hasPendingBuy(state, mint)) {
          probes.delete(mint);
          probeOpened.delete(mint);
        }
        continue;
      }
      if (curve === undefined || curve.complete || hasPendingSell(state, mint) || hasPendingBuy(state, mint)) {
        continue;
      }
      const opened = probeOpened.get(mint) ?? state.slot;
      const mk = marks.get(mint);
      const value = sellValue(
        pos.token_amount,
        mk?.vq ?? curve.virtual_quote_reserves,
        mk?.vt ?? curve.virtual_token_reserves,
      ) - tx;
      const basis = pos.cost_lamports + tx;
      const cc = coins.get(mint);
      const shouldSell =
        value * BPS >= basis * (BPS + 200n) ||
        value * BPS <= basis * (BPS - 400n) ||
        state.slot - opened >= 25 ||
        (cc !== undefined && cc.devSold);
      if (!shouldSell) continue;
      if (orders.length >= cap) break;
      orders.push({ side: "sell", mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
      if (!sellingProbe) probes.set(mint, true);
    }

    // Momentum entries.
    let free = state.freeCashLamports() - tx * BigInt(orders.length);
    let open = state.committedPositionCount();
    for (const mint of [...watch]) {
      if (orders.length >= cap) break;
      const c = coins.get(mint);
      if (c === undefined) {
        watch.delete(mint);
        continue;
      }
      if (c.done || c.complete || c.boughtOnce) {
        watch.delete(mint);
        continue;
      }
      const age = state.slot - c.createSlot;
      if (age > ENTRY_MAX_AGE) {
        c.done = true;
        watch.delete(mint);
        continue;
      }
      if (age < ENTRY_MIN_AGE) continue;
      if (open >= state.hello.caps.max_open_positions) break;
      if (hasPendingBuy(state, mint)) continue;
      const curve = state.curves.get(mint);
      if (curve === undefined || curve.complete) continue;
      if (c.devSold) {
        c.done = true;
        watch.delete(mint);
        continue;
      }
      const rq = curve.real_quote_reserves;
      if (rq < MIN_REAL_SOL || rq > MAX_REAL_SOL) continue;
      if (c.trades < 3 || c.buyers.size < MIN_BUYERS) continue;
      if (c.bought > 0n && c.soldByOthers * BPS > c.bought * MAX_SELL_RATIO_BPS) continue;
      const vq = curve.virtual_quote_reserves;
      const vt = curve.virtual_token_reserves;
      if (momentumBps(c, state.slot, vq, vt) < BPS + MOMENTUM_MIN_BPS) continue;
      if (priceRatioBps(vq, vt, c.vq0, c.vt0) > BPS + MAX_RUNUP_BPS) continue;
      const fl = flow(c, state.slot);
      if (fl.net < MIN_FLOW_LAMPORTS || fl.buyers < MIN_RECENT_BUYERS) continue;
      const maxBuy = state.maxBuyLamports(mint);
      const amount = STAKE_LAMPORTS < maxBuy ? STAKE_LAMPORTS : maxBuy;
      if (amount < MIN_BUY_LAMPORTS) continue;
      if (free < amount + tx) continue;
      orders.push({ side: "buy", mint, quote_lamports: amount, max_slippage_bps: BUY_SLIPPAGE_BPS });
      free -= amount + tx;
      c.boughtOnce = true;
      watch.delete(mint);
      open += 1;
    }

    // Guardrail probe: only when round-trip coins lag the prorated target.
    if (
      probes.size < MAX_PROBES &&
      firstTime !== null &&
      lastTime !== null &&
      state.committedPositionCount() < state.hello.caps.max_open_positions
    ) {
      const pace = Math.min(1, (lastTime - firstTime) / WINDOW_SECONDS);
      if (myCoins.size < Math.ceil(TARGET_COINS * pace)) {
        // A probe still pays curve and tx fees, so spend it on a curve
        // with the strongest recent net inflow rather than merely the
        // deepest reserve: short-horizon drift is the only thing that can
        // offset the round-trip cost. Require some real liquidity too.
        let bestMint: Pubkey | null = null;
        let bestFlow = 0n;
        let bestRq = -1n;
        for (const mint of traded) {
          if (myCoins.has(mint)) continue;
          if (held.has(mint) || probes.has(mint) || hasPendingBuy(state, mint) || state.positions.has(mint)) continue;
          const curve = state.curves.get(mint);
          if (curve === undefined || curve.complete) continue;
          if (curve.real_quote_reserves < 500_000_000n) continue;
          const cc = coins.get(mint);
          const net = cc !== undefined ? flow(cc, state.slot).net : 0n;
          if (net <= 0n) continue;
          if (net > bestFlow || (net === bestFlow && curve.real_quote_reserves > bestRq)) {
            bestFlow = net;
            bestRq = curve.real_quote_reserves;
            bestMint = mint;
          }
        }
        if (bestMint !== null && orders.length < cap) {
          if (state.maxBuyLamports(bestMint) >= PROBE_LAMPORTS && free >= PROBE_LAMPORTS + tx) {
            orders.push({
              side: "buy",
              mint: bestMint,
              quote_lamports: PROBE_LAMPORTS,
              max_slippage_bps: BUY_SLIPPAGE_BPS,
            });
            probes.set(bestMint, false);
            free -= PROBE_LAMPORTS + tx;
          }
        }
      }
    }
    return orders;
  },
});
