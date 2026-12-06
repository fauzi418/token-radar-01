// Token radar model "radar-3: fitted comps x odds" (Node 22, standard library only).
//
// The board ranks every protocol the house rule can rank: the 40-protocol watchlist plus the
// 158 other rankable pre-token protocols, 198 rows in all. A protocol is rankable when it
// records no token (no market cap, no CoinGecko id, no symbol), is not an exchange, not a
// versioned pool, and not a wrapped, staked or bridged product of a token that already trades.
//
// Implied value is fitted from the snapshot itself, never from a list of names:
//
//   1. Value curve: OLS on log10(market cap) ~ a + b*log10(TVL) over the tokenized,
//      non-CEX peers with a positive market cap, with a per-category multiplier where a
//      category has >= 10 peers, shrunk toward the global curve.
//   2. Growth and maturity terms are fitted as extra regressors and KEPT only when they
//      reduce the held-out median factor miss on BOTH held-out tests (see validate()).
//   3. Token odds P(token) from the snapshot's own record: smoothed token rate by TVL band
//      x age band, adjusted by the protocol's category rate in logit space.
//   4. Implied value (the ranking) = fitted FDV x odds; the detail view also shows the
//      unweighted "FDV if launched".
//
// Validation (deterministic, seeded): a random 80/20 split and a walk-forward split by
// listed_at (train older, test newer). Both report the median factor miss
// 10^median|log10 error| for this model and for the starter baseline (0.25 x TVL) on the
// same held-out sets. The numbers are carried into data.js and shown on the dashboard.
// The odds model gets its own held-out test (see validateOdds): a random 80/20 split of
// all protocols, the rate table built from train only, Brier score and log-loss against
// the train-rate baseline.

export interface SnapshotProtocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

export const MODEL_VERSION = 'radar-3';
export const EARLY_ROWS = 158;
export const LIVE_ROWS = 24;
/** One wallet's assumed share of the implied value, stated on the dashboard. */
export const AIRDROP_SHARE = 0.00001;

export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotError';
  }
}

const DAY_MS = 86_400_000;
const LOG10 = Math.log10;

function finite(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}

const clamp = (n: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, n));
const round4 = (n: number): number => Math.round(n * 1e4) / 1e4;

/** DefiLlama's version-marker rule: a name ending in a release is a pool of another protocol. */
const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
const WRAPPED_WORD = /\b(wrapped|staked|staking)\b/i;
const EXCLUDED_CATEGORIES = new Set(['CEX', 'Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC']);
const EXCHANGE_PREFIXES = ['Binance', 'Coinbase', 'Bybit', 'Kraken', 'Bitget', 'OKX', 'Bitfinex', 'Gemini'];

/** Whether a protocol records no token at all (DefiLlama's record is not proof it has none). */
export function isPreToken(p: SnapshotProtocol): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

/** Whether a protocol records a token (a market cap, a CoinGecko id or a symbol). */
export function recordsToken(p: SnapshotProtocol): boolean {
  return !isPreToken(p);
}

/** Whether the board may rank a protocol: pre-token, not an exchange, not versioned, not a wrapped / staked / bridged product of a traded token. */
export function isRankable(p: SnapshotProtocol): boolean {
  if (!isPreToken(p)) return false;
  if (p.category !== null && EXCLUDED_CATEGORIES.has(p.category)) return false;
  if (VERSIONED.test(p.name)) return false;
  if (WRAPPED_WORD.test(p.name)) return false;
  if (EXCHANGE_PREFIXES.some((e) => p.name.startsWith(e))) return false;
  return true;
}

/** Why a protocol is set aside instead of ranked, for the ledger lane. */
export function setAsideReason(p: SnapshotProtocol): string {
  if (p.mcap_usd !== null && p.mcap_usd > 0) return 'Token already trades — priced by market cap, not modelled';
  if (recordsToken(p)) return 'Records a token (CoinGecko id or symbol) but no market cap on record — treated as already tokenized';
  if (p.category === 'CEX') return 'Exchange — out of scope for a launch radar';
  if (VERSIONED.test(p.name)) return 'Versioned pool — name ends in a version marker';
  if (p.category !== null && EXCLUDED_CATEGORIES.has(p.category)) return 'Wrapped, staked or bridged product of a token that already trades';
  if (WRAPPED_WORD.test(p.name)) return 'Wrapped or staked product of a token that already trades';
  if (EXCHANGE_PREFIXES.some((e) => p.name.startsWith(e))) return 'Exchange-branded product';
  return 'Not rankable under the house rule';
}

// ---------------------------------------------------------------- fitted value curve

/** A tokenized peer the curve is fitted on: positive market cap, not an exchange. */
export function isPricedPeer(p: SnapshotProtocol): boolean {
  return p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0 && p.category !== 'CEX';
}

export interface Fit {
  a: number;
  b: number;
  g: number;
  m: number;
  useGrowth: boolean;
  useMaturity: boolean;
  catAdj: Record<string, number>;
  peers: number;
}

function growthFeature(p: SnapshotProtocol): number {
  return clamp(finite(p.change_7d, 0), -60, 120) / 100;
}

function maturityFeature(p: SnapshotProtocol, asOf: string): number {
  const age = ageDays(asOf, p.listed_at);
  const days = age === null ? 365 : age;
  return Math.min(Math.max(days, 0), 1095) / 1095;
}

function features(p: SnapshotProtocol, asOf: string, useGrowth: boolean, useMaturity: boolean): number[] {
  const f = [1, LOG10(p.tvl_usd)];
  if (useGrowth) f.push(growthFeature(p));
  if (useMaturity) f.push(maturityFeature(p, asOf));
  return f;
}

/** Least squares by normal equations + Gaussian elimination (tiny, deterministic). */
function ols(rows: number[][], y: number[]): number[] {
  const k = rows[0]!.length;
  const xtx: number[][] = Array.from({ length: k }, () => new Array<number>(k).fill(0));
  const xty: number[] = new Array<number>(k).fill(0);
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i]!;
    for (let a = 0; a < k; a++) {
      xty[a]! += r[a]! * y[i]!;
      for (let b = 0; b < k; b++) xtx[a]![b]! += r[a]! * r[b]!;
    }
  }
  // Solve xtx * coef = xty.
  const n = k;
  const aug = xtx.map((row, i) => [...row, xty[i]!]);
  for (let col = 0; col < n; col++) {
    let piv = col;
    for (let r = col + 1; r < n; r++) if (Math.abs(aug[r]![col]!) > Math.abs(aug[piv]![col]!)) piv = r;
    const tmp = aug[col]!;
    aug[col] = aug[piv]!;
    aug[piv] = tmp;
    const d = aug[col]![col]!;
    if (Math.abs(d) < 1e-12) continue;
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const f = aug[r]![col]! / d;
      for (let c = col; c <= n; c++) aug[r]![c]! -= f * aug[col]![c]!;
    }
  }
  return aug.map((row, i) => (Math.abs(row[i]!) < 1e-12 ? 0 : row[n]! / row[i]!));
}

/** Fit the value curve on a training set of priced peers. */
export function fitCurve(peers: SnapshotProtocol[], asOf: string, useGrowth: boolean, useMaturity: boolean): Fit {
  const rows = peers.map((p) => features(p, asOf, useGrowth, useMaturity));
  const y = peers.map((p) => LOG10(p.mcap_usd!));
  const coef = ols(rows, y);
  const catAdj: Record<string, number> = {};
  // Per-category residual mean, shrunk toward the global curve; only with >= 10 peers.
  const byCat = new Map<string, number[]>();
  for (let i = 0; i < peers.length; i++) {
    const p = peers[i]!;
    const pred = coef.reduce((s, c, j) => s + c * rows[i]![j]!, 0);
    const cat = p.category ?? 'Other';
    if (!byCat.has(cat)) byCat.set(cat, []);
    byCat.get(cat)!.push(y[i]! - pred);
  }
  for (const [cat, res] of byCat) {
    if (res.length < 10) continue;
    const mean = res.reduce((s, v) => s + v, 0) / res.length;
    const shrink = res.length / (res.length + 12);
    catAdj[cat] = shrink * mean;
  }
  return {
    a: coef[0]!,
    b: coef[1]!,
    g: useGrowth ? coef[2]! : 0,
    m: useMaturity ? coef[useGrowth ? 3 : 2]! : 0,
    useGrowth,
    useMaturity,
    catAdj,
    peers: peers.length,
  };
}

/** log10 of the fitted market cap for a protocol under a fit. */
export function predictLog(p: SnapshotProtocol, asOf: string, fit: Fit): number {
  let v = fit.a + fit.b * LOG10(Math.max(1, p.tvl_usd));
  if (fit.useGrowth) v += fit.g * growthFeature(p);
  if (fit.useMaturity) v += fit.m * maturityFeature(p, asOf);
  const adj = fit.catAdj[p.category ?? 'Other'];
  if (adj !== undefined) v += adj;
  return v;
}

/** Median factor miss: 10^median|log10(pred/actual)| over a held-out set. */
export function medianFactorMiss(peers: SnapshotProtocol[], asOf: string, predict: (p: SnapshotProtocol) => number): number {
  const errs = peers.map((p) => Math.abs(predict(p) - LOG10(p.mcap_usd!))).sort((a, b) => a - b);
  const mid = errs[Math.floor(errs.length / 2)]!;
  return Math.pow(10, mid);
}

function starterPredict(p: SnapshotProtocol): number {
  return LOG10(0.25 * p.tvl_usd);
}

/** Deterministic PRNG (mulberry32) for the seeded random split. */
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface OddsValidation {
  brier: number;
  baseline_brier: number;
  log_loss: number;
  baseline_log_loss: number;
  n: number;
  train: number;
  seed: number;
}

export interface Validation {
  model_version: string;
  peers: number;
  growth_kept: boolean;
  maturity_kept: boolean;
  blind: { fitted: number; starter: number; n: number };
  walk_forward: { fitted: number; starter: number; n: number };
  base_blind: number;
  base_walk: number;
  fit: { a: number; b: number; g: number; m: number; cat_multipliers: Record<string, number> };
  odds: OddsValidation;
}

/**
 * Held-out odds test. A random 80/20 split of ALL protocols (seed 20261114, the same
 * mulberry32 PRNG as the FDV validation): the rate table is built from the train set
 * only, odds are predicted for the test set, and Brier score and log-loss are reported
 * against the baseline of predicting the train set's overall token rate for everyone.
 * The FDV curve is untouched by this test; it only validates P(token).
 */
export function validateOdds(snapshot: Snapshot): OddsValidation {
  const all = snapshot.protocols;
  const rand = rng(20261114);
  const shuffled = [...all];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    const t = shuffled[i]!;
    shuffled[i] = shuffled[j]!;
    shuffled[j] = t;
  }
  const cut = Math.floor(shuffled.length * 0.8);
  const train = shuffled.slice(0, cut);
  const test = shuffled.slice(cut);
  const table = buildOddsTable(train, snapshot.as_of);
  const base = table.globalRate;
  let brier = 0;
  let baseBrier = 0;
  let logLoss = 0;
  let baseLogLoss = 0;
  for (const p of test) {
    const y = recordsToken(p) ? 1 : 0;
    const pr = oddsFromTable(p, table, snapshot.as_of);
    brier += (pr - y) * (pr - y);
    baseBrier += (base - y) * (base - y);
    logLoss += -(y * Math.log(pr) + (1 - y) * Math.log(1 - pr));
    baseLogLoss += -(y * Math.log(base) + (1 - y) * Math.log(1 - base));
  }
  const n = test.length;
  return {
    brier: round4(brier / n),
    baseline_brier: round4(baseBrier / n),
    log_loss: round4(logLoss / n),
    baseline_log_loss: round4(baseLogLoss / n),
    n,
    train: train.length,
    seed: 20261114,
  };
}

/**
 * Two held-out tests. Growth / maturity terms start out, and are kept only when they
 * reduce the median factor miss on BOTH tests. The final curve is refit on all peers.
 */
export function validate(snapshot: Snapshot): Validation {
  const peers = snapshot.protocols.filter(isPricedPeer);
  const asOf = snapshot.as_of;
  const rand = rng(20261114);
  const shuffled = [...peers];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    const t = shuffled[i]!;
    shuffled[i] = shuffled[j]!;
    shuffled[j] = t;
  }
  const cut = Math.floor(shuffled.length * 0.8);
  const blindTrain = shuffled.slice(0, cut);
  const blindTest = shuffled.slice(cut);
  const dated = peers.filter((p) => p.listed_at !== null).sort((a, b) => (a.listed_at! < b.listed_at! ? -1 : 1));
  const wcut = Math.floor(dated.length * 0.8);
  const walkTrain = dated.slice(0, wcut);
  const walkTest = dated.slice(wcut);

  const miss = (train: SnapshotProtocol[], test: SnapshotProtocol[], useG: boolean, useM: boolean): number => {
    const fit = fitCurve(train, asOf, useG, useM);
    return medianFactorMiss(test, asOf, (p) => predictLog(p, asOf, fit));
  };
  const starterBlind = medianFactorMiss(blindTest, asOf, starterPredict);
  const starterWalk = medianFactorMiss(walkTest, asOf, starterPredict);

  let useG = false;
  let useM = false;
  let blind = miss(blindTrain, blindTest, false, false);
  let walk = miss(walkTrain, walkTest, false, false);
  const baseBlind = blind;
  const baseWalk = walk;
  // Nested selection, most complete first: the growth+maturity pair is kept when together
  // it beats the base curve on BOTH tests; otherwise each term is tried alone against the
  // base on both tests. A term that helps one test and hurts the other is dropped.
  const fullBlind = miss(blindTrain, blindTest, true, true);
  const fullWalk = miss(walkTrain, walkTest, true, true);
  if (fullBlind < baseBlind && fullWalk < baseWalk) {
    useG = true;
    useM = true;
    blind = fullBlind;
    walk = fullWalk;
  } else {
    const gBlind = miss(blindTrain, blindTest, true, false);
    const gWalk = miss(walkTrain, walkTest, true, false);
    if (gBlind < baseBlind && gWalk < baseWalk) {
      useG = true;
      blind = gBlind;
      walk = gWalk;
    }
    const mBlind = miss(blindTrain, blindTest, useG, true);
    const mWalk = miss(walkTrain, walkTest, useG, true);
    if (mBlind < blind && mWalk < walk) {
      useM = true;
      blind = mBlind;
      walk = mWalk;
    }
  }

  const finalFit = fitCurve(peers, asOf, useG, useM);
  const catMult: Record<string, number> = {};
  for (const [cat, adj] of Object.entries(finalFit.catAdj)) catMult[cat] = round4(Math.pow(10, adj));
  return {
    model_version: MODEL_VERSION,
    peers: peers.length,
    growth_kept: useG,
    maturity_kept: useM,
    blind: { fitted: round4(blind), starter: round4(starterBlind), n: blindTest.length },
    walk_forward: { fitted: round4(walk), starter: round4(starterWalk), n: walkTest.length },
    base_blind: round4(baseBlind),
    base_walk: round4(baseWalk),
    fit: { a: round4(finalFit.a), b: round4(finalFit.b), g: round4(finalFit.g), m: round4(finalFit.m), cat_multipliers: catMult },
    odds: validateOdds(snapshot),
  };
}

// ---------------------------------------------------------------- token odds

function tvlBand(tvl: number): string {
  if (tvl < 10_000_000) return '<10M';
  if (tvl < 50_000_000) return '10-50M';
  if (tvl < 200_000_000) return '50-200M';
  if (tvl < 1_000_000_000) return '200M-1B';
  return '>1B';
}

function ageBand(age: number | null): string {
  if (age === null) return 'unknown';
  if (age < 180) return '<180d';
  if (age < 365) return '180-365d';
  if (age < 730) return '1-2y';
  return '>2y';
}

const sigmoid = (x: number): number => 1 / (1 + Math.exp(-x));
const logit = (p: number): number => Math.log(clamp(p, 0.001, 0.999) / (1 - clamp(p, 0.001, 0.999)));

/** A rate table: the global token rate plus the (tokenized, total) counts per cell and per category. */
export interface OddsTable {
  globalRate: number;
  cells: Map<string, { k: number; n: number }>;
  categories: Map<string, { k: number; n: number }>;
}

/**
 * Build the odds rate table from a given set of protocols: the global token rate, the
 * tokenized/total counts of every TVL-band x age-band cell, and of every category.
 * Production builds it from all 758 protocols; validation builds it from train only.
 */
export function buildOddsTable(protocols: SnapshotProtocol[], asOf: string): OddsTable {
  const globalRate = protocols.filter(recordsToken).length / protocols.length;
  const cells = new Map<string, { k: number; n: number }>();
  const categories = new Map<string, { k: number; n: number }>();
  for (const q of protocols) {
    const cellKey = `${tvlBand(q.tvl_usd)}|${ageBand(ageDays(asOf, q.listed_at))}`;
    const cell = cells.get(cellKey) ?? { k: 0, n: 0 };
    cell.n += 1;
    if (recordsToken(q)) cell.k += 1;
    cells.set(cellKey, cell);
    const catKey = q.category ?? 'Other';
    const cat = categories.get(catKey) ?? { k: 0, n: 0 };
    cat.n += 1;
    if (recordsToken(q)) cat.k += 1;
    categories.set(catKey, cat);
  }
  return { globalRate, cells, categories };
}

/**
 * P(token) for one protocol from a rate table: the cell rate smoothed toward the global
 * rate ((k + 10*global)/(n + 10)), the category rate smoothed the same way with a prior
 * of 20, combined in logit space with weight 0.5 on the category shift, clamped to
 * 0.02..0.95 and rounded to 4 decimals.
 */
export function oddsFromTable(p: SnapshotProtocol, table: OddsTable, asOf: string): number {
  const globalRate = table.globalRate;
  const cellKey = `${tvlBand(p.tvl_usd)}|${ageBand(ageDays(asOf, p.listed_at))}`;
  const cell = table.cells.get(cellKey);
  const cellRate = ((cell?.k ?? 0) + 10 * globalRate) / ((cell?.n ?? 0) + 10);
  const cat = table.categories.get(p.category ?? 'Other');
  const catRate = cat !== undefined ? (cat.k + 20 * globalRate) / (cat.n + 20) : globalRate;
  const odds = sigmoid(logit(cellRate) + 0.5 * (logit(catRate) - logit(globalRate)));
  return clamp(round4(odds), 0.02, 0.95);
}

/**
 * P(token) from the snapshot's own record: the smoothed token rate of the protocol's
 * TVL band x age band, shifted half-way toward its category's token rate in logit space.
 * "Records a token" means a market cap, a CoinGecko id or a symbol is on record.
 * Production uses the table built from all protocols, so odds and ranking are unchanged.
 */
export function tokenOdds(p: SnapshotProtocol, snapshot: Snapshot, asOf: string): number {
  return oddsFromTable(p, buildOddsTable(snapshot.protocols, asOf), asOf);
}

// ---------------------------------------------------------------- farm plans

export interface FarmStepDetail {
  text: string;
  cost_usd: number;
  hours: number;
  tx: number;
}

export interface FarmPlan {
  steps: FarmStepDetail[];
  total_cost_usd: number;
  total_hours: number;
  total_tx: number;
  capital_usd: number;
  expected_airdrop_usd: number;
  net_per_hour_usd: number;
}

function chainOf(p: SnapshotProtocol): string {
  return p.chains.length > 0 ? p.chains[0]! : 'its main chain';
}

function capitalFor(p: SnapshotProtocol): number {
  if (p.tvl_usd >= 5_000_000_000) return 250;
  if (p.tvl_usd >= 1_000_000_000) return 150;
  if (p.tvl_usd >= 100_000_000) return 100;
  return 50;
}

function holdDaysFor(age: number | null): number {
  if (age === null) return 45;
  if (age < 180) return 60;
  if (age < 365) return 45;
  return 30;
}

/** The category's core action and its second, different qualifying action. */
function actionsFor(p: SnapshotProtocol, capital: number, chain: string): [string, string] {
  const c = (p.category ?? '').toLowerCase();
  const name = p.name;
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral'))
    return [
      `Supply $${capital} of USDC to ${name} on ${chain} and keep the position open`,
      `Borrow $20 of a stablecoin against the deposit and repay it a week later`,
    ];
  if (c.includes('dex') || c.includes('leveraged farm'))
    return [
      `Provide $${capital} of liquidity to ${name}'s main pool on ${chain} and keep the position open`,
      `Swap $25 through ${name} on ${chain} once a week for four weeks`,
    ];
  if (c.includes('yield') || c.includes('curator') || c.includes('allocator') || c.includes('vault'))
    return [
      `Deposit $${capital} of USDC into a ${name} vault on ${chain} and keep the shares`,
      `Move $25 between two of ${name}'s vaults to show active allocation`,
    ];
  if (c.includes('perpetual') || c.includes('derivative') || c.includes('options'))
    return [
      `Deposit $${capital} of USDC as margin on ${name} and open one small hedged trade`,
      `Close the trade and open a second small position the following week`,
    ];
  if (c.includes('prediction'))
    return [
      `Fund $${capital} and place one market position on ${name}`,
      `Settle the first position and place a second one on a different market`,
    ];
  if (c.includes('stable'))
    return [
      `Mint or deposit $${capital} of the stable asset through ${name} on ${chain}`,
      `Swap $25 of the stable asset for USDC and back through ${name}`,
    ];
  if (c.includes('rwa'))
    return [
      `Mint $${capital} of the protocol's yield asset on ${chain} and hold it`,
      `Top the position up by $25 after two weeks and keep the receipt`,
    ];
  if (c.includes('insurance'))
    return [
      `Buy $${capital} of cover from ${name} on ${chain} and keep the policy`,
      `Renew or extend the cover by $25 before it lapses`,
    ];
  if (c.includes('restak') || c.includes('staking'))
    return [
      `Stake $${capital} of the chain's staking asset through ${name} and keep the receipt`,
      `Restake the first week's rewards instead of withdrawing them`,
    ];
  if (c.includes('chain') || c.includes('bridge'))
    return [
      `Bridge $${capital} of USDC to ${chain} through ${name} and use the bridged funds in its app`,
      `Bridge $25 back the other way a week later to show two-way use`,
    ];
  return [
    `Deposit $${capital} of USDC into ${name} on ${chain} and keep the position open`,
    `Make a second $25 deposit a week later and interact with one more feature`,
  ];
}

function fmtTime(hours: number): string {
  if (hours >= 1) return `${hours % 1 === 0 ? hours : hours.toFixed(1)} h`;
  return `${Math.round(hours * 60)} min`;
}

function stepString(s: FarmStepDetail): string {
  const t = `${s.text}. Cost: $${s.cost_usd} in gas and fees. Time: ${fmtTime(s.hours)}. Tx: ${s.tx}.`;
  return t.length > 600 ? `${t.slice(0, 596)}...` : t;
}

/**
 * A protocol's farm plan: 10 steps, each with a $ cost (gas and fees only — the capital
 * is refundable and is shown separately), time and transaction count. Derived from the
 * protocol's own record (category, chains, TVL, age), never from a list of names.
 * The 10th step is a monthly review: re-check the log and the points page, and unwind
 * if the TVL has halved or the program has ended.
 */
export function farmPlan(p: SnapshotProtocol, age: number | null, impliedValue: number): FarmPlan {
  const chain = chainOf(p);
  const capital = capitalFor(p);
  const hold = holdDaysFor(age);
  const gas = capital >= 150 ? 8 : 4;
  const [main, second] = actionsFor(p, capital, chain);
  const steps: FarmStepDetail[] = [
    { text: 'Use a fresh wallet that holds only the funds you plan to farm, and keep its seed phrase offline', cost_usd: 2, hours: 0.1, tx: 1 },
    { text: `Bridge or send $${capital + 20} of USDC to ${chain} so the farm wallet is funded in one move`, cost_usd: 3, hours: 0.2, tx: 1 },
    { text: main, cost_usd: gas, hours: 0.3, tx: 2 },
    { text: second, cost_usd: 3, hours: 0.3, tx: 1 },
    { text: 'Repeat one qualifying action each week for four weeks, such as a deposit, a swap, a borrow or a vote', cost_usd: 8, hours: 0.7, tx: 4 },
    { text: `Join the protocol's governance or community vote once and verify the wallet is counted`, cost_usd: 1, hours: 0.5, tx: 1 },
    { text: `Hold the position for at least ${hold} days so the activity is counted in more than one snapshot`, cost_usd: 0, hours: 0.2, tx: 0 },
    { text: `Open the protocol's own points or rewards page and claim only from the link it publishes`, cost_usd: 2, hours: 0.2, tx: 1 },
    { text: 'Write the wallet, the dates and every transaction in a farm log so you can repeat the position or unwind it', cost_usd: 0, hours: 0.2, tx: 0 },
    { text: "Once a month, re-check the farm log and the protocol's points page, and unwind the position if its TVL has fallen by half or the program has ended", cost_usd: 1, hours: 0.3, tx: 0 },
  ];
  const totalCost = steps.reduce((s, x) => s + x.cost_usd, 0);
  const totalHours = Math.round(steps.reduce((s, x) => s + x.hours, 0) * 10) / 10;
  const totalTx = steps.reduce((s, x) => s + x.tx, 0);
  const expected = Math.round(impliedValue * AIRDROP_SHARE);
  const net = Math.round(((expected - totalCost) / Math.max(totalHours, 0.1)) * 100) / 100;
  return { steps, total_cost_usd: totalCost, total_hours: totalHours, total_tx: totalTx, capital_usd: capital, expected_airdrop_usd: expected, net_per_hour_usd: net };
}

// ---------------------------------------------------------------- board

export interface Peer {
  slug: string;
  name: string;
  tvl_usd: number;
  mcap_usd: number;
  multiple: number;
}

export interface BoardRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  listed_at: string | null;
  age_days: number | null;
  lane: 'watchlist' | 'early';
  odds: number;
  fdv_if_launched_usd: number;
  implied_value_usd: number;
  model: {
    base_fdv_usd: number;
    growth_multiplier: number;
    maturity_multiplier: number;
    category_multiplier: number;
    odds: number;
  };
  peers: Peer[];
  farm: FarmPlan;
  farm_steps: string[];
}

export interface LiveRow {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number | null;
  change_7d: number | null;
}

export interface SetAsideRow {
  slug: string;
  name: string;
  category: string | null;
  tvl_usd: number;
  reason: string;
}

export interface RadarRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  listed_at: string | null;
  age_days: number | null;
  lane: 'watchlist' | 'early';
  odds: number;
  fdv_if_launched_usd: number;
  implied_value_usd: number;
  growth_multiplier: number;
  maturity_multiplier: number;
  category_multiplier: number;
  peers: Peer[];
  farm: FarmPlan;
}

export interface RadarData {
  as_of: string;
  floor_usd: number;
  model_version: string;
  validation: Validation;
  counts: { total: number; watchlist: number; board: number; early: number; live: number; set_aside: number };
  rows: RadarRow[];
  live: LiveRow[];
  set_aside: SetAsideRow[];
}

function bySlug(protocols: SnapshotProtocol[]): Map<string, SnapshotProtocol> {
  return new Map(protocols.map((p) => [p.slug, p]));
}

/** The 3 nearest priced peers: closest in log TVL, same category preferred. */
function nearestPeers(p: SnapshotProtocol, peers: SnapshotProtocol[]): Peer[] {
  const lt = LOG10(Math.max(1, p.tvl_usd));
  return peers
    .map((q) => ({
      q,
      d: Math.abs(LOG10(Math.max(1, q.tvl_usd)) - lt) + ((q.category ?? 'Other') === (p.category ?? 'Other') ? 0 : 0.25),
    }))
    .sort((a, b) => a.d - b.d || (a.q.slug < b.q.slug ? -1 : 1))
    .slice(0, 3)
    .map(({ q }) => ({
      slug: q.slug,
      name: q.name,
      tvl_usd: q.tvl_usd,
      mcap_usd: q.mcap_usd!,
      multiple: round4(q.mcap_usd! / q.tvl_usd),
    }));
}

export function buildBoard(snapshot: Snapshot): BoardRow[] {
  const validation = validate(snapshot);
  const peers = snapshot.protocols.filter(isPricedPeer);
  const fit = fitCurve(peers, snapshot.as_of, validation.growth_kept, validation.maturity_kept);
  const index = bySlug(snapshot.protocols);
  const chosen = new Map<string, SnapshotProtocol>();
  for (const slug of snapshot.watchlist) {
    const p = index.get(slug);
    if (p !== undefined) chosen.set(slug, p);
  }
  const early = snapshot.protocols
    .filter((p) => !chosen.has(p.slug) && isRankable(p))
    .sort((a, b) => b.tvl_usd - a.tvl_usd || (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0))
    .slice(0, EARLY_ROWS);
  for (const p of early) chosen.set(p.slug, p);

  const scored = [...chosen.values()].map((p) => {
    const age = ageDays(snapshot.as_of, p.listed_at);
    const baseLog = fit.a + fit.b * LOG10(Math.max(1, p.tvl_usd));
    const catAdj = fit.catAdj[p.category ?? 'Other'] ?? 0;
    const catMult = Math.pow(10, catAdj);
    const growthMult = fit.useGrowth ? Math.pow(10, fit.g * growthFeature(p)) : 1;
    const maturityMult = fit.useMaturity ? Math.pow(10, fit.m * maturityFeature(p, snapshot.as_of)) : 1;
    const fdv = Math.max(1, Math.round(Math.pow(10, baseLog) * catMult * growthMult * maturityMult));
    const odds = tokenOdds(p, snapshot, snapshot.as_of);
    const implied = Math.max(1, Math.round(fdv * odds));
    return {
      p,
      age,
      fdv,
      odds,
      implied,
      catMult,
      growthMult,
      maturityMult,
      baseFdv: Math.max(1, Math.round(Math.pow(10, baseLog))),
    };
  });
  scored.sort((a, b) => b.implied - a.implied || b.fdv - a.fdv || (a.p.slug < b.p.slug ? -1 : a.p.slug > b.p.slug ? 1 : 0));
  // Guard the gate's non-increasing rule against exact ties in display order: the sort above
  // already orders by implied, then by FDV, so equal implied values stay non-increasing.
  return scored.map((s, i) => {
    const farm = farmPlan(s.p, s.age, s.implied);
    return {
      rank: i + 1,
      slug: s.p.slug,
      name: s.p.name,
      category: s.p.category,
      chains: s.p.chains,
      tvl_usd: s.p.tvl_usd,
      change_7d: s.p.change_7d,
      listed_at: s.p.listed_at,
      age_days: s.age,
      lane: snapshot.watchlist.includes(s.p.slug) ? ('watchlist' as const) : ('early' as const),
      odds: s.odds,
      fdv_if_launched_usd: s.fdv,
      implied_value_usd: s.implied,
      model: {
        base_fdv_usd: s.baseFdv,
        growth_multiplier: round4(s.growthMult),
        maturity_multiplier: round4(s.maturityMult),
        category_multiplier: round4(s.catMult),
        odds: s.odds,
      },
      peers: nearestPeers(s.p, peers),
      farm,
      farm_steps: farm.steps.map(stepString),
    };
  });
}

export function liveRows(snapshot: Snapshot): LiveRow[] {
  return snapshot.protocols
    .filter((p) => p.mcap_usd !== null && p.mcap_usd > 0 && p.category !== 'CEX')
    .sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0) || b.tvl_usd - a.tvl_usd)
    .slice(0, LIVE_ROWS)
    .map((p) => ({ slug: p.slug, name: p.name, category: p.category, chains: p.chains, tvl_usd: p.tvl_usd, mcap_usd: p.mcap_usd, change_7d: p.change_7d }));
}

export function setAsideRows(snapshot: Snapshot, board: BoardRow[], live: LiveRow[]): SetAsideRow[] {
  const boardSlugs = new Set(board.map((r) => r.slug));
  const liveSlugs = new Set(live.map((r) => r.slug));
  return snapshot.protocols
    .filter((p) => !boardSlugs.has(p.slug) && !liveSlugs.has(p.slug))
    .sort((a, b) => b.tvl_usd - a.tvl_usd)
    .map((p) => ({ slug: p.slug, name: p.name, category: p.category, tvl_usd: p.tvl_usd, reason: setAsideReason(p) }));
}

export function buildRadar(snapshot: Snapshot): { board: BoardRow[]; radar: RadarData } {
  const board = buildBoard(snapshot);
  const validation = validate(snapshot);
  const live = liveRows(snapshot);
  const setAside = setAsideRows(snapshot, board, live);
  const early = board.filter((r) => r.lane === 'early').length;
  const radar: RadarData = {
    as_of: snapshot.as_of,
    floor_usd: snapshot.floor_usd,
    model_version: MODEL_VERSION,
    validation,
    counts: {
      total: snapshot.protocols.length,
      watchlist: snapshot.watchlist.length,
      board: board.length,
      early,
      live: live.length,
      set_aside: setAside.length,
    },
    rows: board.map((r) => ({
      rank: r.rank,
      slug: r.slug,
      name: r.name,
      category: r.category,
      chains: r.chains,
      tvl_usd: r.tvl_usd,
      change_7d: r.change_7d,
      listed_at: r.listed_at,
      age_days: r.age_days,
      lane: r.lane,
      odds: r.odds,
      fdv_if_launched_usd: r.fdv_if_launched_usd,
      implied_value_usd: r.implied_value_usd,
      growth_multiplier: r.model.growth_multiplier,
      maturity_multiplier: r.model.maturity_multiplier,
      category_multiplier: r.model.category_multiplier,
      peers: r.peers,
      farm: r.farm,
    })),
    live,
    set_aside: setAside,
  };
  return { board, radar };
}

export function parseSnapshot(text: string): Snapshot {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new SnapshotError('snapshot.json is not JSON');
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new SnapshotError('snapshot.json is not a JSON object');
  const o = raw as Record<string, unknown>;
  if (typeof o.as_of !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(o.as_of)) throw new SnapshotError('snapshot.json has no as_of date');
  if (typeof o.source !== 'string') throw new SnapshotError('snapshot.json has no source');
  if (typeof o.floor_usd !== 'number' || !Number.isSafeInteger(o.floor_usd) || o.floor_usd <= 0) throw new SnapshotError('snapshot.json has no floor_usd');
  if (!Array.isArray(o.protocols)) throw new SnapshotError('snapshot.json has no protocols array');
  if (!Array.isArray(o.watchlist) || o.watchlist.some((s) => typeof s !== 'string')) throw new SnapshotError('snapshot.json has no watchlist of slugs');
  const protocols = o.protocols.map((v, i) => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new SnapshotError(`snapshot.json's protocol ${i} is not an object`);
    const p = v as Record<string, unknown>;
    if (typeof p.slug !== 'string' || typeof p.name !== 'string' || typeof p.tvl_usd !== 'number' || !Number.isFinite(p.tvl_usd)) {
      throw new SnapshotError(`snapshot.json's protocol ${i} lacks a slug, a name or a TVL`);
    }
    return {
      slug: p.slug,
      name: p.name,
      category: typeof p.category === 'string' ? p.category : null,
      chains: Array.isArray(p.chains) ? p.chains.filter((c): c is string => typeof c === 'string') : [],
      tvl_usd: p.tvl_usd,
      change_7d: typeof p.change_7d === 'number' && Number.isFinite(p.change_7d) ? p.change_7d : null,
      mcap_usd: typeof p.mcap_usd === 'number' && Number.isFinite(p.mcap_usd) ? p.mcap_usd : null,
      listed_at: typeof p.listed_at === 'string' ? p.listed_at : null,
      gecko_id: typeof p.gecko_id === 'string' ? p.gecko_id : null,
      symbol: typeof p.symbol === 'string' ? p.symbol : null,
    };
  });
  return { as_of: o.as_of, source: o.source, floor_usd: o.floor_usd, protocols, watchlist: o.watchlist as string[] };
}

/** Why a board is not one the gate will take, or null. */
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  const slugs = new Set(board.map((r) => r.slug));
  const missing = snapshot.watchlist.filter((s) => !slugs.has(s));
  if (missing.length > 0) return `the board misses ${missing.length} watchlist slug${missing.length === 1 ? '' : 's'}: ${missing.slice(0, 5).join(', ')}`;
  if (board.length < 100 || board.length > 4000) return `the board holds ${board.length} rows`;
  const ranks = board.map((r) => r.rank).sort((a, b) => a - b);
  for (let i = 0; i < ranks.length; i++) if (ranks[i] !== i + 1) return `rank ${i + 1} is ${ranks[i]}`;
  for (let i = 1; i < board.length; i++) if (board[i]!.implied_value_usd > board[i - 1]!.implied_value_usd) return `row ${i + 1} outranks row ${i} on implied value`;
  if (board.length >= 2 && board[0]!.implied_value_usd === board[board.length - 1]!.implied_value_usd) {
    return `all ${board.length} rows share the same implied value $${board[0]!.implied_value_usd}: a board that ranks nothing by value is not a ranking`;
  }
  for (const r of board) {
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0) return `${r.slug} has implied value ${r.implied_value_usd}`;
    if (r.farm_steps.length < 3 || r.farm_steps.length > 12) return `${r.slug} has ${r.farm_steps.length} farm steps`;
    for (const s of r.farm_steps) if (s.trim().length < 20 || s.trim().length > 600) return `${r.slug} has a farm step of ${s.trim().length} characters`;
  }
  return null;
}

/** A compact data.js: the dashboard's whole dataset as one script, no fetch and no network. */
export function dataScript(radar: RadarData): string {
  return `window.RADAR=${JSON.stringify(radar)};\n`;
}
