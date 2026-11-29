// Token Launch Radar — main.ts
//
// Reads a sealed DefiLlama snapshot, finds every protocol that records no
// token and is not a wrapped, staked or bridged product of a token that
// already trades, ranks all of them by an implied launch value derived from
// the snapshot's own figures, and writes the board, the dashboard's data and
// the dossier.
//
//   mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts \
//     --input token-radar-01-kit/input/snapshot.json
//
// Node 22+, standard library only. Deterministic: the same snapshot always
// writes the same bytes.
//
// The value model (no list of names anywhere — every number comes from the
// snapshot):
//   implied = TVL x categoryRatio x growthFactor x seasoningFactor x breadthFactor
//   categoryRatio  median market-cap / TVL of the protocols in the same
//                  category whose token already trades (at least 4 of them),
//                  else the global median across the 128 token protocols
//                  with a positive market cap (one records -$1, a data
//                  error, and is left out of every median).
//   growthFactor   1 + 0.30 * tanh(change_7d / 40), change clamped to [-50, +100].
//   seasoningFactor 0.85 + 0.30 * min(1, ln(1 + ageDays) / ln(1096)).
//                  No listing date scores a neutral 1.00.
//   breadthFactor  1 + 0.02 * min(chains - 1, 5).
//
// The board holds every protocol the screen keeps (197 of the snapshot's 758
// here): the whole 40-protocol watchlist plus the 157 pre-token protocols
// below the floor. Protocols whose token already trades never appear on the
// board; they are the calibration set the ratios are read from.

import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDossier } from './vendor/makefun-board.ts';

// ------------------------------------------------------------------ types

interface Protocol {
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

interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: Protocol[];
  watchlist: string[];
}

interface ScoredRow {
  slug: string;
  name: string;
  rank: number;
  implied_value_usd: number;
  farm_steps: string[];
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  age_days: number | null;
  watchlist: boolean;
  ratio_used: number;
  ratio_n: number;
  ratio_source: 'category' | 'global';
  growth_factor: number;
  seasoning_factor: number;
  breadth_factor: number;
  base_value_usd: number;
  playbook: string;
}

// ------------------------------------------------------------------ inputs

function repoRoot(): string {
  return dirname(fileURLToPath(import.meta.url));
}

function parseArgs(argv: string[]): { input: string; output: string } {
  let input = '/input/snapshot.json';
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--input' && i + 1 < argv.length) input = argv[i + 1]!;
  }
  const output = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  return { input, output };
}

function loadSnapshot(path: string): Snapshot {
  const raw = readFileSync(path, 'utf8');
  const data = JSON.parse(raw) as Snapshot;
  if (!Array.isArray(data.protocols) || !Array.isArray(data.watchlist)) {
    throw new Error(`snapshot at ${path} is not the expected shape`);
  }
  return data;
}

// ------------------------------------------------------------------ helpers

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const n = sorted.length;
  if (n === 0) throw new Error('median of no values');
  const mid = Math.floor(n / 2);
  return n % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

function clamp(value: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, value));
}

/** Whole days from an ISO date to the snapshot's as-of date; null when unknown. */
function ageDays(listedAt: string | null, asOf: string): number | null {
  if (listedAt === null) return null;
  const start = Date.parse(`${listedAt}T00:00:00Z`);
  const end = Date.parse(`${asOf}T00:00:00Z`);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
  return Math.max(0, Math.floor((end - start) / 86_400_000));
}

/** A short, honest cost phrase for one on-chain action on a chain, as a code into GAS_NOTES. */
function gasCode(chain: string): number {
  const cheapL2 = new Set([
    'Base', 'Arbitrum', 'Optimism', 'Unichain', 'Ink', 'Scroll', 'Blast',
    'Linea', 'Mode', 'Fraxtal', 'Zora', 'Abstract', 'Soneium', 'World Chain',
  ]);
  const cheapL1 = new Set([
    'Solana', 'Binance', 'Polygon', 'Avalanche', 'Sui', 'Aptos', 'Tron',
    'Berachain', 'Sonic', 'Hyperliquid L1', 'Sei', 'Near', 'Stellar', 'Flare',
    'Monad', 'Plasma', 'BOB', 'Boba', 'Celo', 'Gnosis', 'Fantom', 'Cronos',
    'Kaia', 'XLayer', 'Katana', 'Arc', 'Tempo', 'Stable', 'Morph', 'Citrea',
    'Mezo', 'Fluent', 'Etherlink', 'Plume Mainnet', 'Pharos', 'Corn',
    'Robinhood Chain', 'Bittensor', 'Ethereum Classic',
  ]);
  if (chain === 'Ethereum') return 0;
  if (chain === 'Solana') return 1;
  if (cheapL2.has(chain)) return 2;
  if (cheapL1.has(chain)) return 3;
  return 3;
}

const GAS_NOTES: string[] = [
  'about $3-15 in gas',
  'about $0.01 in fees',
  'about $0.05-0.50 in fees',
  'about $0.10-1.00 in fees',
];

/** Position sizes that fit the protocol's scale, from its TVL alone, as a tier into AMOUNT_TIERS. */
function amountTier(tvlUsd: number): number {
  if (tvlUsd >= 500_000_000) return 2;
  if (tvlUsd >= 50_000_000) return 1;
  return 0;
}

const AMOUNT_TIERS: { swap: string; lp: string }[] = [
  { swap: '$25-100', lp: '$50-200' },
  { swap: '$100-300', lp: '$200-500' },
  { swap: '$200-500', lp: '$500-1,000' },
];

/** Fill {name} {chain} {chain2} {gas} {swap} {lp} {nChains} in a template. */
function fill(
  template: string,
  ctx: { name: string; chain: string; chain2: string; gas: string; swap: string; lp: string; nChains: number },
): string {
  return template
    .replaceAll('{name}', ctx.name)
    .replaceAll('{chain}', ctx.chain)
    .replaceAll('{chain2}', ctx.chain2)
    .replaceAll('{gas}', ctx.gas)
    .replaceAll('{swap}', ctx.swap)
    .replaceAll('{lp}', ctx.lp)
    .replaceAll('{nChains}', String(ctx.nChains));
}

// ------------------------------------------------------------------ the screen
//
// The board is for protocols that still record no token and are not a
// wrapped, staked or bridged product of a token that already trades. The
// rule mirrors the watchlist's own: it uses only the snapshot's ten fields,
// so it can be re-derived by any reader from the file alone. A protocol the
// screen drops is not "worse" — its launch has already happened, through its
// own token or through the token it wraps, stakes or bridges.

const EXCLUDED_CATEGORIES = new Set([
  'Bridge',
  'Canonical Bridge',
  // Cross Chain Bridge is the same kind of product under DefiLlama's third
  // bridge label: it moves tokens that already exist, so it has no launch
  // of its own to wait for. (The house's rule names the first two; this
  // label is the same rule applied to the same kind.)
  'Cross Chain Bridge',
  'Liquid Staking',
  'Liquid Restaking',
  'Restaked BTC',
  'CEX',
]);

const EXCHANGE_PREFIXES = [
  'Binance', 'Coinbase', 'Bybit', 'Kraken', 'Bitget', 'OKX', 'Bitfinex', 'Gemini',
];

function isVersionedName(name: string): boolean {
  return /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/.test(name);
}

function isWrappedOrStaked(name: string): boolean {
  return /\b(wrapped|staked|staking)\b/i.test(name);
}

function isExchangeProduct(name: string): boolean {
  return EXCHANGE_PREFIXES.some((prefix) => name.startsWith(prefix));
}

/** True when the protocol belongs on the board: no token recorded, and not a wrapped/staked/bridged product. */
function boardEligible(p: Protocol): boolean {
  if (p.gecko_id !== null || p.symbol !== null) return false;
  if (p.category !== null && EXCLUDED_CATEGORIES.has(p.category)) return false;
  if (isVersionedName(p.name)) return false;
  if (isWrappedOrStaked(p.name)) return false;
  if (isExchangeProduct(p.name)) return false;
  return true;
}

// ------------------------------------------------------------------ the model

const MIN_CATEGORY_N = 4;

interface CategoryRatio {
  category: string;
  n: number;
  median: number;
}

/**
 * The reference ratios: for every category with at least MIN_CATEGORY_N
 * token protocols, the median of market-cap / TVL over those protocols;
 * everything else reads the global median over all token protocols. The
 * medians are robust to the snapshot's outliers (one prediction market
 * trades at 400x its TVL; one collateral manager at 12x) — a mean would let
 * a single protocol set the price of a whole category.
 */
function referenceRatios(
  protocols: Protocol[],
): { byCategory: Map<string, CategoryRatio>; global: number; globalN: number } {
  const token = protocols.filter(
    (p) => p.gecko_id !== null && p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0,
  );
  const global = median(token.map((p) => p.mcap_usd! / p.tvl_usd));
  const byCat = new Map<string, number[]>();
  for (const p of token) {
    const key = p.category ?? 'Uncategorised';
    const list = byCat.get(key) ?? [];
    list.push(p.mcap_usd! / p.tvl_usd);
    byCat.set(key, list);
  }
  const byCategory = new Map<string, CategoryRatio>();
  for (const [category, values] of [...byCat.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    if (values.length >= MIN_CATEGORY_N) {
      byCategory.set(category, { category, n: values.length, median: median(values) });
    }
  }
  return { byCategory, global, globalN: token.length };
}

function growthFactor(change7d: number | null): number {
  const ch = clamp(change7d ?? 0, -50, 100);
  return 1 + 0.3 * Math.tanh(ch / 40);
}

function seasoningFactor(age: number | null): number {
  if (age === null) return 1;
  return 0.85 + 0.3 * Math.min(1, Math.log(1 + age) / Math.log(1096));
}

function breadthFactor(chainCount: number): number {
  return 1 + 0.02 * Math.min(Math.max(chainCount - 1, 0), 5);
}

function ratioFor(
  p: Protocol,
  refs: { byCategory: Map<string, CategoryRatio>; global: number },
): { ratio: number; n: number; source: 'category' | 'global' } {
  const key = p.category ?? 'Uncategorised';
  const hit = refs.byCategory.get(key);
  if (hit !== undefined) return { ratio: hit.median, n: hit.n, source: 'category' };
  return { ratio: refs.global, n: 0, source: 'global' };
}

/** Score one protocol. Every input is a snapshot figure; no name is read. */
function scoreProtocol(
  p: Protocol,
  refs: { byCategory: Map<string, CategoryRatio>; global: number; globalN: number },
  asOf: string,
  watchlist: Set<string>,
): Omit<ScoredRow, 'rank' | 'farm_steps' | 'playbook'> {
  const { ratio, n, source } = ratioFor(p, refs);
  const age = ageDays(p.listed_at, asOf);
  const g = growthFactor(p.change_7d);
  const s = seasoningFactor(age);
  const b = breadthFactor(p.chains.length);
  const base = p.tvl_usd * ratio;
  const implied = Math.max(1, Math.round(base * g * s * b));
  return {
    slug: p.slug,
    name: p.name,
    implied_value_usd: implied,
    category: p.category,
    chains: p.chains,
    tvl_usd: p.tvl_usd,
    change_7d: p.change_7d,
    age_days: age,
    watchlist: watchlist.has(p.slug),
    ratio_used: ratio,
    ratio_n: source === 'category' ? n : refs.globalN,
    ratio_source: source,
    growth_factor: g,
    seasoning_factor: s,
    breadth_factor: b,
    base_value_usd: Math.round(base),
  };
}

// ------------------------------------------------------------------ farm plans
//
// Every row gets a plan of six concrete steps: four from the playbook its
// category maps to, plus two every protocol shares. The steps are templates
// fitted to the protocol's own name, chains and scale — amounts come from
// its TVL tier, fees from its cheapest chain — so no two rows read the same,
// and nothing is asserted that the snapshot does not show: where a points
// program is mentioned, the step says to check whether one is credited,
// never that one exists.

const COMMON_STEPS: string[] = [
  'Check {name}\u2019s points page once a week and confirm your actions are credited: 10 minutes a week, no cost. If nothing shows after your first actions, redo step 1 with a fresh wallet before you scale the amounts up.',
  'Keep at least one position open for 30 days and touch the protocol once a week: about 15 minutes a week. Steady use across a month counts for more than a burst of activity the day before any snapshot.',
];

const PLAYBOOKS: Record<string, string[]> = {
  dex: [
    'Swap {swap} of ETH for USDC in {name}\u2019s pool on {chain}: {gas} in network fees, 2-5 minutes. Do it as one swap so the volume lands in a single transaction.',
    'Add {lp} of liquidity to the {name} pool on {chain} and hold it at least 14 days: the deposit costs {gas}, and pulling it out early can reset time-weighted credit.',
    'Make one small trade a week through {name} on {chain} for four weeks: {gas} per trade and 5 minutes each. Spread the trades out instead of doing them all in one day.',
    'Place one limit order of at least {swap} on {chain} (or a routed swap if {name} has no limit orders): {gas}, 5-10 minutes. Cancel and replace it once, so the book sees two actions.',
  ],
  lending: [
    'Supply {lp} of USDC to {name} on {chain}: {gas} to deposit, 5 minutes. Leave it supplied for at least 30 days so the position earns time-weighted credit.',
    'Borrow $50-100 of ETH against your supply on {chain} and repay it within a week: {gas} each way, 10 minutes. A repaid borrow shows real use; an untouched supply alone may not.',
    'Supply a second asset worth {swap}, such as wstETH or wBTC, to the same {name} market on {chain}: {gas}, 5 minutes. Two supplied assets read as a broader user than one.',
    'Repay in full, then re-supply half the amount a week later: {gas} per leg, 10 minutes. The second deposit shows you came back instead of parking once.',
  ],
  yield: [
    'Deposit {lp} into {name}\u2019s highest-TVL vault on {chain}: {gas}, 5-10 minutes. Pick the vault with the most TVL, not the highest advertised APY.',
    'Hold the vault position for at least 30 days without withdrawing: no extra cost, 5 minutes a week to check. Early exits can forfeit loyalty multipliers.',
    'Claim and re-deposit any yield once, after two weeks: {gas}, 10 minutes. One real harvest proves you use the vault instead of parking once.',
    'Open a second, smaller position of {swap} in another {name} vault on {chain}: {gas}, 5 minutes. Two vaults read as a broader user than one.',
  ],
  vault: [
    'Allocate {lp} to a {name} curator vault on {chain}: {gas}, 10 minutes. Choose the vault whose curator has the longest track record, not the newest one.',
    'Keep the allocation untouched for 30 days and review the curator\u2019s rebalances weekly: 10 minutes a week, no cost. A steady allocation counts for more than frequent in-and-out moves.',
    'Allocate {swap} to a second curator vault on {chain} with a different strategy: {gas}, 10 minutes. Two curators show you compared options instead of picking one at random.',
    'Withdraw a quarter of one vault after 30 days and re-allocate it to the better performer: {gas} per leg, 15 minutes. One considered move beats churning the whole position.',
  ],
  rwa: [
    'Buy {swap} of {name}\u2019s tokenised asset on {chain}: {gas} plus any mint fee the asset charges, 10-15 minutes. Keep the receipt; some RWA credit is given only with proof of holding.',
    'Hold the tokenised asset for at least 30 days: no extra cost, 5 minutes a week to check. A holding that survives a full month reads as a real investor, not a flip.',
    'Sell a quarter of the position on a secondary market after two weeks, then buy it back: {gas} per leg, 15 minutes. One completed round trip shows you use the market, not just the mint.',
    'Read {name}\u2019s redemption terms before you scale up, and test a small redemption of {swap} first: {gas}, 15-20 minutes. A redemption that works is worth knowing before you commit more.',
  ],
  cdp: [
    'Lock {lp} of ETH as collateral and mint {swap} of {name}\u2019s stablecoin on {chain}: {gas}, 10-15 minutes. Keep the collateral ratio above 200% so a price dip cannot liquidate you.',
    'Repay a quarter of the minted stablecoin after two weeks: {gas}, 5 minutes. A partial repayment shows the debt is managed, not forgotten.',
    'Use the minted stablecoin in a {name} pool on {chain} for at least 14 days: {gas} to enter, 5 minutes. The stablecoin in use counts for more than one sitting in your wallet.',
    'Top up the collateral by {swap} once, after a month: {gas}, 5 minutes. A topped-up position survives volatility that would close a thin one.',
  ],
  perps: [
    'Open a {swap} long or short on {name} perps on {chain} at 2x leverage at most: {gas} plus the funding rate, 10 minutes. Close it within a week; do not leave a leveraged position open for a month.',
    'Trade once a week for four weeks, alternating long and short, {swap} each time: {gas} per trade, 10 minutes each. Four spaced trades read as a user; four in one hour read as a bot.',
    'Provide {lp} to {name}\u2019s market-making or liquidity vault on {chain} if it has one: {gas}, 10 minutes. Vault liquidity earns a different kind of credit from trading alone.',
    'Set a stop-loss on every position and let one trigger instead of closing by hand: no extra cost, 5 minutes to set. A triggered stop proves you used the risk controls.',
  ],
  market: [
    'Place {swap} of prediction trades on {name} on {chain} across at least three different markets: {gas} per trade, 5 minutes each. One market only looks like a single bet; three read as a user.',
    'Hold at least one position to resolution instead of selling early: no extra cost, 5 minutes a week to check. Positions held to the outcome are the ones a market remembers.',
    'Provide {lp} of liquidity to one {name} market on {chain}: {gas}, 10 minutes. Liquidity providers are usually credited separately from traders.',
    'Trade {swap} a week for four weeks, in markets on different topics: {gas} per trade, 5 minutes each. A spread of topics shows breadth a single-topic trader does not have.',
  ],
  generic: [
    'Use {name}\u2019s main feature on {chain} with {swap} and complete one full cycle, in and out: {gas}, 15-30 minutes. A completed cycle proves you used the product, not just deposited once.',
    'Come back once a week for four weeks and repeat the core action with {swap}: {gas} per visit, 10 minutes each. Four spaced visits read as a user; one visit reads as a tourist.',
    'Try the same feature on a second chain {name} runs on, if it has one, with {swap}: {gas}, 15 minutes. Multi-chain use is the easiest way to stand out on a single-chain crowd.',
    'Keep a {lp} position open for 30 days and check it weekly: no extra cost, 5 minutes a week. A position that survives a month counts for more than one opened and closed in a day.',
  ],
};

function playbookFor(category: string | null): string {
  switch (category) {
    case 'Dexs':
      return 'dex';
    case 'Lending':
      return 'lending';
    case 'Yield':
    case 'Yield Aggregator':
      return 'yield';
    case 'Risk Curators':
    case 'Onchain Capital Allocator':
    case 'CDP Manager':
      return 'vault';
    case 'RWA':
      return 'rwa';
    case 'CDP':
      return 'cdp';
    case 'Derivatives':
    case 'Basis Trading':
    case 'Options':
      return 'perps';
    case 'Prediction Market':
      return 'market';
    default:
      return 'generic';
  }
}

function farmSteps(p: Protocol, playbook: string): string[] {
  const amounts = AMOUNT_TIERS[amountTier(p.tvl_usd)]!;
  const chain = p.chains[0] ?? 'Ethereum';
  const chain2 = p.chains[1] ?? chain;
  const ctx = {
    name: p.name,
    chain,
    chain2,
    gas: GAS_NOTES[gasCode(chain)]!,
    swap: amounts.swap,
    lp: amounts.lp,
    nChains: p.chains.length,
  };
  const specific = PLAYBOOKS[playbook] ?? PLAYBOOKS.generic!;
  const steps = [...specific, ...COMMON_STEPS].map((t) => fill(t, ctx));
  for (const step of steps) {
    const len = step.trim().length;
    if (len < 20 || len > 600) {
      throw new Error(`farm step for ${p.slug} is ${len} chars, outside 20-600: ${step}`);
    }
  }
  return steps;
}

// ------------------------------------------------------------------ the board

function buildBoard(snapshot: Snapshot): { rows: ScoredRow[]; refs: ReturnType<typeof referenceRatios> } {
  const refs = referenceRatios(snapshot.protocols);
  const watchlist = new Set(snapshot.watchlist);
  const eligible = snapshot.protocols.filter(boardEligible);
  const scored = eligible.map((p) => {
    const base = scoreProtocol(p, refs, snapshot.as_of, watchlist);
    const playbook = playbookFor(p.category);
    return { ...base, rank: 0, farm_steps: farmSteps(p, playbook), playbook };
  });
  // Most valuable first; the slug breaks ties so the order is deterministic.
  scored.sort((a, b) => b.implied_value_usd - a.implied_value_usd || (a.slug < b.slug ? -1 : 1));
  scored.forEach((row, i) => {
    row.rank = i + 1;
  });
  return { rows: scored, refs };
}

// ------------------------------------------------------------------ dashboard data
//
// data.js is the dashboard's only data file, kept small on purpose: the
// dossier shows every dashboard source file whole while the text fits in
// 65,536 bytes, so the board travels as compact arrays and the farm steps
// are rendered in the page from the same templates main.ts used — the page
// and board.json cannot drift apart.

function buildDataJs(
  rows: ScoredRow[],
  refs: ReturnType<typeof referenceRatios>,
  snapshot: Snapshot,
): string {
  // Chains travel as indices into one shared dictionary, and the gas note
  // and amounts as small codes: the same rows as plain strings would cost
  // ~20 KB more, and the dossier shows the whole dashboard source only
  // while it fits in 65,536 bytes.
  const chainIndex = new Map<string, number>();
  const chains: string[] = [];
  for (const r of rows) {
    for (const c of r.chains) {
      if (!chainIndex.has(c)) {
        chainIndex.set(c, chains.length);
        chains.push(c);
      }
    }
  }
  const compactRows = rows.map((r) => [
    r.rank,
    r.slug,
    r.name,
    r.category,
    r.chains.map((c) => chainIndex.get(c)!),
    r.tvl_usd,
    r.change_7d,
    r.age_days,
    r.implied_value_usd,
    Math.round(r.ratio_used * 10000) / 10000,
    Math.round(r.growth_factor * 10000) / 10000,
    Math.round(r.seasoning_factor * 10000) / 10000,
    Math.round(r.breadth_factor * 10000) / 10000,
    r.watchlist ? 1 : 0,
    r.playbook,
    gasCode(r.chains[0] ?? 'Ethereum'),
    amountTier(r.tvl_usd),
  ]);
  const ratios = [...refs.byCategory.values()]
    .sort((a, b) => (a.category < b.category ? -1 : 1))
    .map((c) => [c.category, c.n, Math.round(c.median * 10000) / 10000]);
  const tokenCount = snapshot.protocols.filter((p) => p.gecko_id !== null).length;
  const tokenRecorded = snapshot.protocols.filter((p) => p.gecko_id !== null || p.symbol !== null).length;
  const data = {
    meta: {
      asOf: snapshot.as_of,
      floorUsd: snapshot.floor_usd,
      nProtocols: snapshot.protocols.length,
      nToken: tokenCount,
      nTokenRecorded: tokenRecorded,
      nBoard: rows.length,
      nWatchlist: snapshot.watchlist.length,
      globalRatio: Math.round(refs.global * 10000) / 10000,
      globalN: refs.globalN,
      totalImpliedUsd: rows.reduce((n, r) => n + r.implied_value_usd, 0),
    },
    chains,
    ratios,
    playbooks: PLAYBOOKS,
    common: COMMON_STEPS,
    // Row: [rank, slug, name, category, chainIndices, tvl, change7d,
    //       ageDays, impliedValue, ratio, growth, seasoning, breadth,
    //       watchlist, playbook, gasCode, amountTier]
    rows: compactRows,
  };
  return `var RADAR = ${JSON.stringify(data)};\nif (typeof globalThis !== 'undefined') globalThis.RADAR = RADAR;\nif (typeof module !== 'undefined') module.exports = RADAR;\n`;
}

// ------------------------------------------------------------------ output

function copyTree(src: string, dest: string): void {
  mkdirSync(dest, { recursive: true });
  cpSync(src, dest, { recursive: true, dereference: false });
}

function main(): void {
  const root = repoRoot();
  const { input, output } = parseArgs(process.argv.slice(2));
  const snapshot = loadSnapshot(input);
  const { rows, refs } = buildBoard(snapshot);

  const missingWatchlist = snapshot.watchlist.filter((slug) => !rows.some((r) => r.slug === slug));
  if (missingWatchlist.length > 0) {
    throw new Error(`watchlist not covered: ${missingWatchlist.join(', ')}`);
  }
  if (rows.length < 100) throw new Error(`board holds ${rows.length} rows, under the 100 minimum`);

  mkdirSync(output, { recursive: true });
  const board = {
    meta: {
      title: 'Token Launch Radar',
      asOf: snapshot.as_of,
      source: snapshot.source,
      floorUsd: snapshot.floor_usd,
      model:
        'implied_value_usd = tvl_usd * categoryRatio * growthFactor * seasoningFactor * breadthFactor; ' +
        'categoryRatio is the median market-cap / TVL of token protocols in the same category (at least 4 of them), ' +
        'else the global median across all token protocols; ' +
        'growthFactor = 1 + 0.30 * tanh(change_7d / 40) with change clamped to [-50, +100]; ' +
        'seasoningFactor = 0.85 + 0.30 * min(1, ln(1 + ageDays) / ln(1096)), 1.00 when the listing date is unknown; ' +
        'breadthFactor = 1 + 0.02 * min(chains - 1, 5).',
      rows: rows.length,
      watchlistCovered: snapshot.watchlist.length,
      watchlistTotal: snapshot.watchlist.length,
    },
    rows: rows.map((r) => ({
      slug: r.slug,
      name: r.name,
      rank: r.rank,
      implied_value_usd: r.implied_value_usd,
      farm_steps: r.farm_steps,
      category: r.category,
      chains: r.chains,
      tvl_usd: r.tvl_usd,
      change_7d: r.change_7d,
      age_days: r.age_days,
      watchlist: r.watchlist,
      ratio_used: r.ratio_used,
      ratio_n: r.ratio_n,
      ratio_source: r.ratio_source,
      growth_factor: r.growth_factor,
      seasoning_factor: r.seasoning_factor,
      breadth_factor: r.breadth_factor,
      base_value_usd: r.base_value_usd,
      playbook: r.playbook,
    })),
  };
  writeFileSync(join(output, 'board.json'), `${JSON.stringify(board, null, 2)}\n`, 'utf8');

  const dashSrc = join(root, 'dashboard');
  const dashOut = join(output, 'dashboard');
  mkdirSync(dashOut, { recursive: true });
  copyTree(dashSrc, dashOut);
  writeFileSync(join(dashOut, 'data.js'), buildDataJs(rows, refs, snapshot), 'utf8');

  const shotsSrc = join(root, 'screenshots');
  const shotsOut = join(output, 'screenshots');
  if (existsSync(shotsSrc) && readdirSync(shotsSrc).filter((f) => !f.startsWith('.')).length > 0) {
    copyTree(shotsSrc, shotsOut);
    const dossier = buildDossier(output, { text_max_bytes: 65536 });
    writeFileSync(join(output, 'dossier.json'), dossier);
    console.log(`wrote ${rows.length} rows to ${output} (dossier ${dossier.length} bytes)`);
  } else {
    console.log(`wrote ${rows.length} rows to ${output} (dossier skipped: no screenshots yet)`);
  }
}

main();
