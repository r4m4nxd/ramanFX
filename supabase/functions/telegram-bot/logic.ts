// RamanFX Telegram bot: commands -> reply text. Pure (no Deno, no network): the edge function (index.ts) and the
// vitest suite (src/core/telegramBot.test.ts) both import it. Data comes through ctx.load(path), path relative to the
// published site ('fx/latest.json', 'fx/d/<k>.json', 'scanner/latest.json', 'scanner/index.json', 'scanner/t/<k>.json',
// 'research/market_hours_by_symbol.json') plus 'events.json' (tools/reminders/events.json); null = missing / bad.
// Layout = the scanners' calm Telegram style: a bold heading, short lines, a timeframe per symbol (MN W1 D1 4H 1H),
// distances in percent (never pips), Calgary 12-hour times (America/Edmonton zone rules), HTML escaped, < 4096 chars.

import { bestQuote, buildIndex, lessonPath, mentorOf, search as askSearch, type AskIndex } from './ask.ts';
import { newsButton, newsText, symbolNews, withLatest, withTopHeadlines, loadHeadlines } from './news.ts';
import { FOCUS_DEFAULT, MAX_FOCUS, MAX_ALERTS, MAX_WATCH, parseDuration, parsePrice, parseQuiet, parseTap, type Alert, type Prefs, type PrefsStore } from './prefs.ts';
import { aggregate, monthKey, quarterKey, tfLabel, weekKey, type ArrTp, type Band, type Bar, type ChartModel, type Panel, type TLine } from './chart.ts';
import { FX_PARAMS, fxZonesOf, nextBusinessDay, OWNER_FX, OWNER_STOCK, RAJA, RULE, Series, stockZonesOf, tfZonesOf, type LiveZone, type ZBar } from './zonecore.ts';
import { arrivalTf, CONFIRM_TF, HIGHER_TF, stockSpread, type ArrivalTf, type ArrZone } from './arrival.ts';
import { panelTrendlines, panelZigzag, ZV_DEBUG, type PubLine, type TlSeries } from './zvTrend.ts';
import { arrivalLine, atrPct, isWide, nestNote, refineOf, verdict } from './chartnotes.ts';
import type { LiveFx, LiveSource, LiveStock } from './live.ts';
import { cmdFund, earningsLine, fundButton } from './fundamentals.ts';
import { nyseHolidays } from '../trader-coach/health.ts';
import { cmdInsiders, insiderLine } from './insiders.ts';
import { symbolLines } from './headlines.ts';
import { ALIAS, GREETING, THANKS, candidates } from './understand.ts';
import { caption as cardCaption, plainFund, plainName, trendOf, type CardData, type CardZone } from './card.ts';
import { cmdHolders, holdersButton } from './holders.ts';

export type Button = { text: string; url: string } | { text: string; callback_data: string };
export interface Reply {
  text: string; cmd: string;
  buttons?: Button[][];   // inline keyboard
  keyboard?: boolean;     // attach the persistent quick-reply keyboard instead (MAIN_KEYBOARD)
  photo?: string;         // send a photo (URL) with `text` as its caption
  edit?: boolean;         // a chart view switch / list refresh: edit the tapped message when there is one
  toast?: string;         // short answerCallbackQuery text (only when the optional TELEGRAM_BOT_TOKEN secret is set)
}
export interface Ctx {
  load(path: string): Promise<unknown>;
  now: Date;
  /** Starts the FX + stock scans (GitHub workflow_dispatch); undefined = no GITHUB_DISPATCH_TOKEN. */
  dispatch?: () => Promise<boolean>;
  /** Public PNG URL of a chart view ('Q' = 4 timeframes, or a TF) for a scan version; undefined = no charts. */
  imageUrl?: (sym: string, view: string, v: string) => string;
  /** Owner preferences (alerts, mutes, quiet hours, watchlist); undefined = no database. */
  prefs?: PrefsStore;
  /** Live candles at request time (live.ts): fx with OANDA_API_TOKEN, stock with the Alpaca keys; undefined = none. */
  live?: LiveSource;
  /** On-demand scan of ONE symbol (fx-scan.yml only= / stock-scan.yml tickers=, with ondemand=true): the scanner
   *  sends the result card itself. undefined = no GITHUB_DISPATCH_TOKEN. */
  scanOne?: (market: 'fx' | 'stock', sym: string) => Promise<ScanResult>;
  /** /health: the trader coach's last watchdog snapshot as text (trader-coach/health.ts); undefined = no database. */
  health?: () => Promise<string>;
  /** SEC EDGAR getter with the SEC User-Agent (url -> text, null on failure): /insiders SYM live; undefined = no SEC_UA. */
  sec?: (url: string) => Promise<string | null>;
  /** StockTwits chatter for a symbol (index.ts): recent posts with their bullish / bearish tags; undefined = off. */
  social?: (sym: string) => Promise<{ n: number; bull: number; bear: number; watchers?: number; top?: string } | null>;
  /** Who is asking: the owner (default) or a guest the owner added (guests.ts: market commands, own prefs only). */
  role?: Role;
}
export type Role = 'owner' | 'guest';
/** Owner-only commands (journal, health, guest admin): hidden from guests' /help and menu, refused for guests (guests.ts). */
export const OWNER_ONLY = new Set(['took', 'health', 'focus', 'status', 'adduser', 'removeuser', 'deluser', 'users', 'guests']);
/** The owner's guest admin commands (guests.ts), in the owner's /help and chat-scoped menu only (commands_owner.json). */
export const OWNER_COMMANDS: { command: string; description: string; usage: string; help: string }[] = [
  { command: 'adduser', description: 'Share the bot with someone (max 5)', usage: '/adduser 123456789 Name', help: 'they get the market commands + market messages, never your data' },
  { command: 'removeuser', description: 'Stop sharing with someone', usage: '/removeuser 123456789', help: 'removes them and their settings' },
  { command: 'users', description: 'Who the bot is shared with', usage: '/users', help: 'names, IDs, since when' },
];
export type ScanResult = 'ok' | 'limited' | 'fail';

/** The command list: Telegram's Menu (setMyCommands reads commands.json, kept equal by a test), /help and the pin. */
export type Group = 'Markets' | 'Symbol lookup' | 'Alerts' | 'Times' | 'Journal' | 'Learn';
export const GROUPS: Group[] = ['Markets', 'Symbol lookup', 'Alerts', 'Times', 'Journal', 'Learn'];
export const COMMANDS: { command: string; description: string; group: Group; usage: string; help: string }[] = [
  { command: 'fx', description: 'Open FX setups + getting close', group: 'Markets', usage: '/fx', help: 'open FX setups, getting close, in a zone' },
  { command: 'stocks', description: "Today's stock BUY / WATCH", group: 'Markets', usage: '/stocks', help: "today's stock BUY / WATCH, close to a zone" },
  { command: 'signals', description: 'Every open BUY / SELL / WATCH', group: 'Markets', usage: '/signals', help: 'every open BUY / SELL / WATCH, both markets' },
  { command: 'turns', description: 'FX daily / weekly direction changes', group: 'Markets', usage: '/turns', help: 'D1 / W1 trend line broken by a close, then 1 and 2 opposite zones removed (CHANGED): alerts at each step' },
  { command: 'areas', description: 'FX realignment areas (A+ trades)', group: 'Markets', usage: '/areas', help: 'where a higher-timeframe correction should end; the trade is the lower-TF arrival inside (✅ Confirmation alert)' },
  { command: 'tfsa', description: 'TFSA: stocks at a W1/MN/3M demand zone', group: 'Markets', usage: '/tfsa', help: 'TFSA buys at the best price: stocks inside, near or just leaving a W1 / MN / 3M demand zone (/tfsa ca: Canadian listings)' },
  { command: 'near', description: 'Everything within 1% of a zone', group: 'Markets', usage: '/near', help: 'everything within 1% of a strong zone' },
  { command: 'insiders', description: 'Insider buys, sales, 144, 13D (SEC)', group: 'Markets', usage: '/insiders', help: 'latest insider cluster / early buys, ⭐ first, big sales, planned sales (Form 144), activists (13D); /insiders NVDA: one stock\'s buys / sells' },
  { command: 'scan', description: 'Fresh scan of a symbol (or all)', group: 'Markets', usage: '/scan EURUSD', help: 'fresh scan of one symbol, result in ~1 min (/scan alone: every market)' },
  { command: 'zones', description: 'Every zone of a symbol', group: 'Symbol lookup', usage: '/zones EURUSD', help: 'every zone on every timeframe (or just send the symbol)' },
  { command: 'chart', description: 'Chart: 4 timeframes, or one', group: 'Symbol lookup', usage: '/chart EURUSD', help: 'one image, 4 timeframes (/chart EURUSD H4: one TF; /chart EURUSD MN 4: 4 views from MN down)' },
  { command: 'hours', description: 'Best times / days for a symbol', group: 'Symbol lookup', usage: '/hours XAUUSD', help: 'best Calgary times and weekdays' },
  { command: 'fund', description: 'Fundamentals: rates, CPI, P/E, earnings', group: 'Symbol lookup', usage: '/fund EURUSD', help: 'rates + carry + bias (FX), P/E, revenue, earnings (stocks); /fund alone: central banks' },
  { command: 'holders', description: 'Who owns a stock: 5%+, insiders, funds', group: 'Symbol lookup', usage: '/holders NVDA', help: '5%+ holders, insiders and the top 13F funds (index ones marked), plus its last 30 days of insider buys / sales, Form 144 and 13D' },
  { command: 'alert', description: 'Alert at a price, or on a zone', group: 'Alerts', usage: '/alert XAUUSD 2650', help: 'one-shot price alert (/alert NVDA zone: price enters a strong zone)' },
  { command: 'alerts', description: 'Your alerts, mutes, quiet hours', group: 'Alerts', usage: '/alerts', help: 'your alerts (🗑 to delete), mutes, quiet hours, watchlist' },
  { command: 'unalert', description: 'Delete an alert', group: 'Alerts', usage: '/unalert 12', help: 'delete an alert by its number' },
  { command: 'mute', description: 'Mute a symbol (1d or 1w)', group: 'Alerts', usage: '/mute EURUSD 1w', help: 'no scanner alerts for it (1d default, 1w, 12h)' },
  { command: 'unmute', description: 'Unmute a symbol', group: 'Alerts', usage: '/unmute EURUSD', help: 'alerts back on for it' },
  { command: 'quiet', description: 'Quiet hours (Calgary)', group: 'Alerts', usage: '/quiet 22:00-06:00', help: 'silent alerts overnight (/quiet off)' },
  { command: 'focus', description: 'Focus mode: only your daily plan', group: 'Alerts', usage: '/focus fx', help: 'holds back alerts: /focus on = only your daily plan, /focus fx = also every forex alert, /focus off = everything (/focus EURUSD XAUUSD NAS100 sets the plan markets)' },
  { command: 'watch', description: 'Add a symbol to the watchlist', group: 'Alerts', usage: '/watch AUDNZD', help: 'extra watchlist symbol (/watch: the list)' },
  { command: 'unwatch', description: 'Remove a watchlist symbol', group: 'Alerts', usage: '/unwatch AUDNZD', help: 'take it off the extra watchlist' },
  { command: 'markets', description: 'Which markets message you', group: 'Alerts', usage: '/markets', help: 'pick stocks / crypto / forex / indices for the automatic messages (shared users)' },
  { command: 'times', description: "Today's key Calgary times", group: 'Times', usage: '/times', help: "today's key Calgary times" },
  { command: 'next', description: 'Next NFP, CPI and Fed decision', group: 'Times', usage: '/next', help: 'next jobs report, CPI, Fed decision' },
  { command: 'news', description: 'Calendar + top market headlines', group: 'Times', usage: '/news', help: "today's high-impact events + top headlines (/news NVDA: one symbol's headlines)" },
  { command: 'took', description: 'Log a trade you took as a plan', group: 'Journal', usage: '/took EURUSD buy 1.0850 sl 1.0820 tp 1.0910', help: 'adds it to the Planner; reply to a 📝 prompt to save why' },
  { command: 'ask', description: 'Ask the lessons a question', group: 'Learn', usage: '/ask what is a proximal line', help: "the mentors' own words (or end any message with ?)" },
  { command: 'health', description: 'Are the scans and keys OK?', group: 'Learn', usage: '/health', help: 'last FX / stock scan, keys OK (the watchdog messages only when something breaks)' },
  { command: 'learn', description: 'What the scanners learned from history', group: 'Learn', usage: '/learn', help: 'the rules the scanners tested on past years, what they now use, and how live ideas are doing' },
  { command: 'guide', description: 'How-to cheat sheet + the full guide', group: 'Learn', usage: '/guide', help: 'short how-to + a link to the full guide in the app' },
  { command: 'help', description: 'This list', group: 'Learn', usage: '/help', help: 'this list' },
];

export const APP = 'https://raman-fx.vercel.app';
const LIMIT = 4000;
const FOOT = 'For learning only, not financial advice';
const TF_SHORT: Record<string, string> = { M15: '15m', H1: '1H', H4: '4H', D1: 'D1', W1: 'W1', MN: 'MN', '3M': '3M', '6M': '6M' };
const TF_ORDER = ['MN', 'W1', 'D1', 'H4', 'H1', 'M15', '3M', '6M'];
export const CAL = 'America/Edmonton';
export const NY = 'America/New_York';

type J = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const obj = (v: unknown): J => (v && typeof v === 'object' && !Array.isArray(v) ? (v as J) : {});
const arr = (v: unknown): any[] => (Array.isArray(v) ? v : []); // eslint-disable-line @typescript-eslint/no-explicit-any
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

// ---- text helpers --------------------------------------------------------------------------------------------------
export const esc = (s: unknown) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
/** Last guard before Telegram: a stray '<' or '&' (not a tag / entity Telegram knows) makes it drop the whole reply silently
 *  (webhook replies report no error), so escape them; real tags and entities pass unchanged. */
export const tgSafe = (s: string) => s
  .replace(/&(?!(?:amp|lt|gt|quot|#\d+|#x[0-9a-fA-F]+);)/g, '&amp;')
  .replace(/<(?!\/?(?:b|i|u|s|em|strong|code|pre|a|blockquote|tg-spoiler)(?=[\s>]))/g, '&lt;');
/** A user's own word echoed back (escaped, at most 30 characters: the reply never balloons with a pasted essay). */
export const echo = (s: unknown) => { const t = [...String(s ?? '')]; return esc(t.length > 30 ? `${t.slice(0, 29).join('')}…` : t.join('')); };
export const u16 = (s: string) => s.length; // JS strings are UTF-16 already
export const tf = (t: unknown) => TF_SHORT[String(t ?? '')] ?? String(t ?? '');
/** '1.4%', and '<0.1%' rather than a misleading '0.0%' (escape before sending). */
export const shortPct = (p: number) => (Math.abs(p) < 0.05 ? '<0.1%' : `${Math.abs(p).toFixed(1)}%`);
export function away(p: number): string {
  const a = Math.abs(p);
  return `${shortPct(a)} away${a < 0.5 ? ' · very close' : a < 2 ? ' · close' : ''}`;
}
const px = (v: unknown, digits = 2) => (num(v) == null ? 'n/a' : (v as number).toFixed(digits));
const stockPx = (v: unknown) => (num(v) == null ? 'n/a' : (v as number).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));

/** Join lines; past LIMIT, cut whole lines and say so (every tag opens and closes on one line, so a cut is safe). */
export function fit(lines: string[], limit = LIMIT): string {
  const out: string[] = [];
  let n = 0;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (n + l.length + 1 > limit - 40) {
      out.push(`… +${lines.slice(i).filter(x => x.trim()).length} more lines in the app`);
      break;
    }
    out.push(l);
    n += l.length + 1;
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

// Rule keys / labels -> plain words (same table as tools/stock_scanner/notify.py PLAIN).
const PLAIN: Record<string, string> = {
  'HTF area not reached': 'bigger area not reached yet', location: 'bigger area not reached yet',
  curve: 'wrong end of the range', 'wrong side of the curve': 'wrong end of the range', 'high on curve': 'price high in its range',
  'direction against': 'trend against it', direction: 'trend against it', 'direction not long': 'trend not up', 'HTF align': 'trend not up',
  'direction reduced (correction)': 'trend taking a breather', reduced: 'trend taking a breather',
  'opposite HTF zone on top': 'bigger opposite area in the way', 'HTF opposite': 'bigger opposite area in the way',
  'monthly supply on top': 'monthly sell area overhead', 'no HTF supply': 'bigger sell area overhead',
  'sideways market': 'price moving sideways', sideways: 'price moving sideways', 'not sideways': 'price moving sideways',
  'weak zone type': 'weak area', strong: 'weak area', 'zone already tested': 'area used before', fresh: 'area used before',
  'overlap / flip zone': 'messy area', clean: 'messy area', 'zone already did its job': 'area already played out', 'not used': 'area already played out',
  '3rd CP in a row': 'third dip in a row', 'no 3rd CP': 'third dip in a row',
  'room < 2x the stop': 'not enough room to take profit', room: 'not enough room to take profit',
  'departure < 2x': 'weak move away from the area', leg: 'weak move away from the area',
  'price not near the entry': 'price still far', 'near entry': 'price still far',
  'out of the trendline': 'off the trendline', 'out of TL': 'off the trendline', 'trendline far / 4th touch': 'trendline far', trendline: 'trendline far',
  'HTF area tested before': 'bigger area used before', 'host tested': 'bigger area used before',
  'confirmation entry only': 'confirm first', blind: 'confirm first', 'spread > 10% of the stop': 'spread too wide', spread: 'spread too wide',
  'no XAU_USD on H1 / H4 (Raja)': 'gold: daily and up only', 'gold TF': 'gold: daily and up only',
  'not on this TF (Raja)': 'not traded on this timeframe', 'market TF': 'not traded on this timeframe',
  'context only (levels unreliable)': 'context only', context: 'context only', 'W1 / MN area: enter on D1 / H4': 'big area: enter lower down', area: 'big area: enter lower down',
  'weekend gap risk': 'weekend gap risk', weekend: 'weekend gap risk',
};
export const plain = (label: unknown) => {
  const l = String(label ?? '').trim();
  return PLAIN[l] ?? l.replace(/HTF/g, 'bigger-timeframe');
};

// ---- time (zone rules via Intl, plus the 2026c Alberta rule when the runtime lacks it) ----------------------------------
interface Parts { y: number; m: number; d: number; h: number; mi: number; wd: string; mon: string }
const fmtCache = new Map<string, Intl.DateTimeFormat>();
// Alberta stays on UTC-6 all year from 2026-11-01 (tzdata 2026c: the 2026-11-01 08:00 UTC fall-back never happens).
// Runtimes whose ICU predates 2026c (Deno Deploy / Node as of 2026-10) still apply the old MST rule; patch only then.
const AB_PERMANENT = Date.UTC(2026, 10, 1, 8, 0);
let abStale: boolean | null = null;
const albertaStale = () => {
  if (abStale == null) { const p = rawParts(new Date(AB_PERMANENT + 30 * 86400000), CAL); abStale = p.h !== 2; }   // 08:00 UTC Dec 1 = 2 AM at UTC-6
  return abStale;
};
export function parts(t: Date, tz: string): Parts {
  if (tz === CAL && t.getTime() >= AB_PERMANENT && albertaStale()) return rawParts(new Date(t.getTime() - 6 * 3600000), 'UTC');
  return rawParts(t, tz);
}
function rawParts(t: Date, tz: string): Parts {
  let f = fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', weekday: 'short', hourCycle: 'h23' });
    fmtCache.set(tz, f);
  }
  const p: Record<string, string> = {};
  for (const x of f.formatToParts(t)) p[x.type] = x.value;
  const m = Number(p.month);
  return { y: Number(p.year), m, d: Number(p.day), h: Number(p.hour) % 24, mi: Number(p.minute), wd: p.weekday, mon: MON[m - 1] };
}
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const offsetMin = (t: Date, tz: string) => { const p = parts(t, tz); return (Date.UTC(p.y, p.m - 1, p.d, p.h, p.mi) - Math.floor(t.getTime() / 60000) * 60000) / 60000; };
/** The instant of a wall-clock time in a zone ('2026-11-06', '08:30', NY). */
export function zoned(day: string, hhmm: string, tz: string): Date {
  const [y, m, d] = day.split('-').map(Number), [h, mi] = hhmm.split(':').map(Number);
  const wall = Date.UTC(y, m - 1, d, h, mi);
  let t = wall - offsetMin(new Date(wall), tz) * 60000;
  t = wall - offsetMin(new Date(t), tz) * 60000;
  return new Date(t);
}
/** '6:30 AM' on the Calgary clock. */
export function clock(t: Date, tz = CAL): string {
  const p = parts(t, tz);
  return `${p.h % 12 || 12}:${String(p.mi).padStart(2, '0')} ${p.h < 12 ? 'AM' : 'PM'}`;
}
/** 'Thu Oct 29' on the Calgary calendar. */
export function day(t: Date, tz = CAL): string { const p = parts(t, tz); return `${p.wd} ${p.mon} ${p.d}`; }
export const isoDay = (t: Date, tz = CAL) => { const p = parts(t, tz); return `${p.y}-${String(p.m).padStart(2, '0')}-${String(p.d).padStart(2, '0')}`; };
const parseUtc = (s: unknown): Date | null => { const t = Date.parse(String(s ?? '')); return Number.isFinite(t) ? new Date(t) : null; };
const when = (s: unknown) => { const t = parseUtc(s); return t ? `${day(t)} · ${clock(t)}` : 'time unknown'; };
const dayOfIso = (d: string) => { const t = new Date(`${d}T12:00:00Z`); return `${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][t.getUTCDay()]} ${MON[t.getUTCMonth()]} ${t.getUTCDate()}`; };

// ---- data ----------------------------------------------------------------------------------------------------------
const NO_DATA = '⚠️ <b>Scanner data unavailable</b>\nThe published files did not load. Try again in a minute.';
const fxPct = (z: J) => { const p = num(z.px), prox = num(z.prox); if (!p || prox == null || (z.sec ?? z.section) === 'in') return 0; return Math.abs(p - prox) / p * 100; };
const stockPct = (z: J) => ((z.sec ?? z.section) === 'in' ? 0 : Math.abs(num(z.pct) ?? 0));
const fxSigPct = (s: J) => { const p = num(s.price), e = num(s.entry); return p && e != null ? Math.abs(p - e) / p * 100 : null; };
/** Price decimals of an instrument: an integer 0..10 (a corrupt value would make toFixed throw and break /fx for all). */
const digitsOf = (s: J) => { const d = num(s.digits); return d == null ? 5 : Math.min(10, Math.max(0, Math.round(d))); };

// ---- plain-English building blocks (owner 2026-11-03: "for an audience with zero trading knowledge") ----------------
const TF_ADJ: Record<string, string> = { M15: '15-minute', H1: 'hourly', H4: '4-hour', D1: 'daily', W1: 'weekly', MN: 'monthly', '3M': '3-month', '6M': '6-month' };
const tfAdj = (t: unknown) => TF_ADJ[String(t ?? '')] ?? tf(t);
const areaWord = (side: unknown) => (side === 'supply' ? 'sell area' : 'buy area');
const KIND_WORD: Record<string, string> = { BUY: 'Buy signal', SELL: 'Sell signal', WATCH: 'Watching' };
const MARK: Record<string, string> = { BUY: '▲', SELL: '▼', WATCH: '●' };
const gainX = (v: unknown) => { const r = num(v); return r == null ? '' : `possible gain ${r >= 10 ? r.toFixed(0) : r.toFixed(1)}× the risk`; };
const code = (s: string) => `<code>${s}</code>`;
/** '<i>source · time · For learning only, not financial advice</i>' (the same footer on every message). */
const footer = (...bits: (string | false | null | undefined)[]) => `<i>${[...bits.filter(Boolean), FOOT].join(' · ')}</i>`;
/** A Telegram quote block (one fit() line, so a cut never splits it); expandable = collapsed until tapped. */
const qb = (rows: string[], expandable = false) => (rows.length ? `<blockquote${expandable ? ' expandable' : ''}>${rows.join('\n')}</blockquote>` : '');
function signalRows(o: { sym: string; kind: string; tf: unknown; entry: string; stop: string; target: string | null; rr: unknown; p: number | null; note?: string }): string[] {
  const where = o.p == null ? '' : Math.abs(o.p) < 0.05 ? 'price is at it' : `price is ${shortPct(o.p)} away`;
  return [`${MARK[o.kind] ?? '●'} <b>${esc(o.sym)}</b> · ${esc(KIND_WORD[o.kind] ?? o.kind)} · ${esc(tfAdj(o.tf))}`,
    `${o.kind === 'SELL' ? 'Sell' : 'Buy'} at ${code(esc(o.entry))} · exit if wrong ${code(esc(o.stop))}${o.target ? ` · take profit ${code(esc(o.target))}` : ''}`,
    esc([gainX(o.rr), where, o.note ?? ''].filter(Boolean).join(' · '))];
}
function fxSignalLines(s: J): string[] {
  const d = digitsOf(s), k = String(s.kind);
  return signalRows({ sym: String(s.sym), kind: k, tf: s.tf, entry: px(s.entry, d), stop: px(s.stop, d), target: num(s.target) != null ? px(s.target, d) : null, rr: s.rr, p: fxSigPct(s),
    note: k === 'WATCH' ? (s.watch_kind === 'new' ? 'waiting for the price to come back' : 'wait for confirmation') : '' });
}
function stockSignalLines(s: J): string[] {
  const k = String(s.kind);
  return signalRows({ sym: String(s.symbol), kind: k, tf: s.tf, entry: stockPx(s.entry), stop: stockPx(s.stop), target: num(s.target) != null ? stockPx(s.target) : null, rr: s.rr, p: num(s.to_entry_pct),
    note: k === 'BUY' ? `quality ${s.score ?? 0}/10` : s.watch === 'new' ? 'waiting for the price to come back' : 'wait for confirmation' });
}
const names = (rows: J[], key: string, n: number, extra?: (r: J) => string) =>
  rows.slice(0, n).map(r => `${esc(r[key])} ${esc(tfAdj(r.tf))}${extra ? ` ${esc(extra(r))}` : ''}`).join(' · ') + (rows.length > n ? ` +${rows.length - n} more` : '');
function section(title: string, rows: J[], key: string, n = 8, extra?: (r: J) => string): string[] {
  return rows.length ? [`<b>${esc(title)}</b> (${rows.length})\n${names(rows, key, n, extra)}`] : [];
}
const okSig = (k: string) => (r: J) => !!r && typeof r[k] === 'string' && !!r[k] && typeof r.kind === 'string';   // a malformed row is skipped, not printed as 'null'
const fxSetups = (fx: J) => [...arr(fx.signals).filter(okSig('sym')).sort((a, b) => Number(!a.wl) - Number(!b.wl) || (b.score ?? 0) - (a.score ?? 0)),
  ...arr(fx.watch).filter(okSig('sym')).sort((a, b) => Number(!a.wl) - Number(!b.wl) || (b.score ?? 0) - (a.score ?? 0))];
const stockSetups = (st: J) => {
  const key = (a: J, b: J) => (b.score ?? 0) - (a.score ?? 0) || (b.rr ?? 0) - (a.rr ?? 0);
  const s = arr(st.signals).filter(okSig('symbol'));
  return [...s.filter(x => x.kind === 'BUY').sort(key), ...s.filter(x => x.kind === 'WATCH').sort(key)];
};
function fxCloseRows(fx: J): J[] {
  const zl = obj(fx.lists);
  const rows = ['demand', 'supply'].flatMap(side => arr(obj(zl[side]).near).filter(r => r.wl && r.loc_ok).map(r => ({ ...r, side })))
    .sort((a, b) => fxPct(a) - fxPct(b));
  const seen = new Set<string>();
  return rows.filter(r => !seen.has(r.sym) && !!seen.add(r.sym));
}
const fxList = (fx: J, side: string, sec: string) => arr(obj(obj(fx.lists)[side])[sec]).slice().sort((a, b) => Number(!a.wl) - Number(!b.wl) || fxPct(a) - fxPct(b) || (b.score ?? 0) - (a.score ?? 0));
const stList = (st: J, side: string, sec: string) => arr(obj(obj(st.zone_lists)[side])[sec]);
const kb = (label: string, path: string): Button[][] => [[{ text: label, url: `${APP}${path}` }]];

/** The persistent quick-reply keyboard (ReplyKeyboardMarkup); its button texts map to commands in handle(). */
export const QUICK: [string, string][][] = [[['Currencies', 'fx'], ['Stocks', 'stocks'], ['Near', 'near']], [['Signals', 'signals'], ['Times', 'times'], ['Next events', 'next']]];
export const MAIN_KEYBOARD = { keyboard: QUICK.map(r => r.map(([text]) => ({ text }))), is_persistent: true, resize_keyboard: true };
const QUICK_MAP = new Map<string, string>([...QUICK.flat(), ['💱 FX', 'fx'], ['📈 Stocks', 'stocks'], ['⏳ Near', 'near'], ['📋 Signals', 'signals'], ['🕐 Times', 'times'], ['📅 Next', 'next']]   // + the old keyboard's labels
  .flatMap(([label, cmd]) => [[label.toLowerCase(), cmd], [label.replace(/^\S+\s+/, '').toLowerCase(), cmd]] as [string, string][]));
/** Callback buttons for symbols: [🔎 SYM] [📊 SYM] per symbol (callback_data <= 64 bytes). */
export function symButtons(syms: string[], n = 3): Button[][] {
  return [...new Set(syms.filter(Boolean).map(String))].slice(0, n).filter(s => cbOk(`z:${s}`)).map(s => [{ text: s, callback_data: `z:${s}` }, { text: `Chart ${s}`, callback_data: `c:${s}` }]);
}
/** Buttons in rows of at most 3 (a phone shows ~3 labels per row before cutting them to '…'). */
/** Every reply's buttons, premium style (owner 2026-11-03): no leading emoji, at most 3 per row. */
export function polishButtons(rows: Button[][] | undefined): Button[][] | undefined {
  if (!rows) return rows;
  const clean = (b: Button): Button => ({ ...b, text: b.text.replace(/^(?:[\p{Extended_Pictographic}\u{1F1E6}-\u{1F1FF}\u2190-\u21FF\u2B00-\u2BFF][\uFE0F\u200D]*)+\s*/u, '').trim() || b.text });
  return rows.flatMap(r => rows3(r.map(clean)));
}
/** Every reply's text, premium style: no decorative emoji at the start of a line (▲ ▼ ● markers stay). */
export const polishText = (t: string) => t.replace(/^(?:[\p{Extended_Pictographic}\u{1F1E6}-\u{1F1FF}][\uFE0F\u200D]*)+[ \t]*/gmu, '');
export const rows3 = (bs: Button[]): Button[][] => { const out: Button[][] = []; for (let i = 0; i < bs.length; i += 3) out.push(bs.slice(i, i + 3)); return out; };
const cbOk = (d: string) => new TextEncoder().encode(d).length <= 64;

// ---- commands ------------------------------------------------------------------------------------------------------
export function helpText(role: Role = 'owner'): string {
  const lines = ['🤖 <b>RamanFX bot · commands</b>', 'Type a command, or just send a symbol (EURUSD, XAUUSD, NVDA).'];
  for (const g of GROUPS) {
    const cs = COMMANDS.filter(x => x.group === g && (role === 'owner' || !OWNER_ONLY.has(x.command)));
    if (!cs.length) continue;
    lines.push('', `<b>${g}</b>`);
    for (const c of cs) lines.push(`${esc(c.usage)} · ${esc(c.help)}`);
  }
  if (role === 'owner') {
    lines.push('', '<b>Sharing</b> (only you see these)');
    for (const c of OWNER_COMMANDS) lines.push(`${esc(c.usage)} · ${esc(c.help)}`);
  }
  lines.push('', `Times on the Calgary clock · ${FOOT}`);
  return lines.join('\n');
}

const GROUP_PLAIN: Record<string, string> = { Markets: 'Markets', 'Symbol lookup': 'One market', Alerts: 'Alerts', Times: 'Times', Journal: 'Journal', Learn: 'Learn' };
/** /help (owner UX study: the full list was a 2,800-character wall): a short menu, one button per section, [All] for the
 *  full list. section = a GROUPS index or 'all'. */
export function helpMenu(role: Role = 'owner', section?: string): Reply {
  const groups = GROUPS.filter(g => COMMANDS.some(x => x.group === g && (role === 'owner' || !OWNER_ONLY.has(x.command))));
  const btns = [...rows3(groups.map(g => ({ text: GROUP_PLAIN[g] ?? g, callback_data: `hg:${GROUPS.indexOf(g)}` }))), [{ text: 'All commands', callback_data: 'hg:all' }]];
  if (section === 'all') return { cmd: 'help', text: helpText(role), buttons: btns };
  const g = section != null ? GROUPS[Number(section)] : undefined;
  if (g) {
    const cs = COMMANDS.filter(x => x.group === g && (role === 'owner' || !OWNER_ONLY.has(x.command)));
    return { cmd: 'help', text: [`<b>${esc(GROUP_PLAIN[g] ?? g)}</b>`, `<blockquote>${cs.map(c => `${esc(c.usage)} · ${esc(c.help)}`).join('\n')}</blockquote>`, `<i>${FOOT}</i>`].join('\n'), buttons: btns };
  }
  return { cmd: 'help', text: ['<b>How to use RamanFX</b>', 'Just type a market or company in plain words: <b>gold</b>, <b>apple</b>, <b>euro</b>, <b>bitcoin</b>. You get a one-page summary with buttons for more.',
    '', 'Pick a topic below to see its commands.', `<i>${FOOT}</i>`].join('\n'), buttons: btns };
}
/** /start and greetings ('hi', 'menu', 'thanks'): a 3-line welcome and buttons to tap - never a dead end. */
export function welcome(thanks = false): Reply {
  return { cmd: 'welcome', text: [thanks ? "You're welcome." : '<b>Welcome to RamanFX</b>', 'Type any market or company in plain words, like <b>gold</b>, <b>apple</b> or <b>euro</b>, to get its one-page summary. Or tap below.',
    `<i>/help shows everything · ${FOOT}</i>`].join('\n'),
    buttons: [...popularButtons(), [{ text: "Today's ideas", callback_data: 'g' }, { text: 'Long-term buys', callback_data: 'm:tfsa' }, { text: 'Near a price', callback_data: 'n' }], [{ text: 'Help menu', callback_data: 'h' }]] };
}

/** /learn (owner 2026-11-03: "the bots should learn and improve by themselves"): public/learn/policy.json of the monthly
 *  learner (tools/learn/learner.py) - the rule changes in use, waiting for a second confirmation, or not better - and
 *  the live ideas' results (tools/learn/outcomes.py). */
export async function cmdLearn(ctx: Ctx): Promise<Reply> {
  const p = obj(await ctx.load('learn/policy.json').catch(() => null));
  const head = '<b>What the scanners learned</b>';
  if (!p.markets) return { cmd: 'learn', text: [head, 'Nothing yet. The first review runs after the monthly backtests (around the 5th). It tests each suggested rule on past years and only keeps what wins on recent data it was not tuned on.', '', `<i>${FOOT}</i>`].join('\n') };
  const WORD: Record<string, string> = { fx: 'Currencies, metals & indices', stock: 'Stocks' };
  const lines = [head, `<i>Reviewed ${esc(when(p.generated_at))} MT${p.mode === 'off' ? ' · learning is switched off' : ''}</i>`];
  for (const m of ['fx', 'stock']) {
    const x = obj(obj(p.markets)[m]);
    const use = arr(x.adopted), cand = arr(x.candidates), rej = arr(x.rejected);
    lines.push('', `<b>${esc(WORD[m])}</b> · ${num(x.tested) ?? 0} rules tested`);
    const rows = [...use.map(a => `▲ In use: ${esc(a.desc ?? a.id)} · ${esc(a.why ?? '')}`), ...cand.map(c => `● Promising, checking again next month: ${esc(c.desc ?? c.id)} · ${esc(c.why ?? '')}`)];
    if (!rows.length) rows.push(x.note ? `● ${esc(x.note)}` : '● No change beat the current rules yet');
    const lv = obj(x.live);
    if (num(lv.n)) rows.push(`● Live ideas, last 90 days: ${lv.n} · won ${Math.round((num(lv.win) ?? 0) * 100)}% · ${(num(lv.exp_r) ?? 0) >= 0 ? '+' : ''}${(num(lv.exp_r) ?? 0).toFixed(2)}R per idea`);
    if (x.half_size) rows.push('▼ Live results are weak lately: the alerts say trade half size');
    lines.push(qb(rows));
    if (rej.length) lines.push(qb([`<b>Tested, not better</b> (${rej.length})`, ...rej.slice(0, 8).map(r => `${esc(r.desc ?? r.id)} · ${esc(r.why ?? '')}`)], true));
  }
  lines.push('', '<i>R = what you risked on a trade. +0.10R per trade means +$10 on average for every $100 risked.</i>', `<i>${FOOT}</i>`);
  return { cmd: 'learn', text: fit(lines).replace(/&(?!amp;|lt;|gt;)/g, '&amp;') };
}

/** /guide, /howto: a compact cheat sheet; the full how-to is the app's /guide page (src/content/guide.ts). */
export function cmdGuide(role: Role = 'owner'): Reply {
  const text = ['📘 <b>RamanFX · quick guide</b>', 'Send a symbol (EURUSD, XAUUSD, NVDA): its zones, price and buttons.', '',
    '<b>Look</b> /fx · /stocks · /signals · /near', '<b>One symbol</b> /zones · /chart EURUSD 15m · /scan EURUSD · /fund · /holders NVDA · /news NVDA · /hours',
    '<b>Alerts</b> /alert XAUUSD 2650 · /alert NVDA zone · /alerts · /mute EURUSD 1w · /quiet 22:00-06:00 · /watch',
    role === 'owner' ? '<b>Day</b> /times · /next · /took EURUSD buy 1.0850 sl 1.0820 tp 1.0910' : '<b>Day</b> /times · /next', '<b>Learn</b> /ask what is a proximal line', '',
    '<b>Comes by itself</b> (Calgary)', role === 'owner' ? '6 AM brief + lesson · FX scan hourly (only when new) · big moves hourly · stock scan after the US close · breaking news on watched symbols · coach: rule guard, 📝 why?, Sunday 6 PM report'
      : '6 AM brief + lesson · FX scan hourly (only when new) · big moves hourly · stock scan after the US close · reminders before big US data', '',
    `All commands: /help · ${FOOT}`].join('\n');
  return { cmd: 'guide', text, buttons: [[{ text: '📘 Open the full guide', url: `${APP}/guide` }], [{ text: '🤖 Bot commands', url: `${APP}/guide#bot` }, { text: '🛠 If something breaks', url: `${APP}/guide#fix` }]] };
}

async function cmdFx(ctx: Ctx): Promise<Reply> {
  const fx = obj(await ctx.load('fx/latest.json'));
  if (!Array.isArray(fx.map)) return { cmd: 'fx', text: NO_DATA };
  const setups = fxSetups(fx), c = obj(fx.counts);
  const head = setups.length ? [c.BUY ? `${c.BUY} buy` : '', c.SELL ? `${c.SELL} sell` : '', c.WATCH ? `${c.WATCH} watching` : ''].filter(Boolean).join(' · ') : 'no trade ideas open';
  const lines = [`<b>Currencies, metals &amp; indices</b> · ${esc(head)}`, `<i>Checked ${esc(when(fx.h1_close_utc ?? fx.h4_close_utc ?? fx.generated))} MT${fx.fixture ? ' · sample data' : ''}</i>`, ''];
  for (const s of setups.slice(0, 6)) lines.push(qb(fxSignalLines(s)));
  if (setups.length > 6) lines.push(`+${setups.length - 6} more in the app`);
  const close = fxCloseRows(fx);
  lines.push('', '<b>Getting close to a good area</b>');
  if (close.length) {
    lines.push(qb([...close.slice(0, 6).map(r => `● <b>${esc(r.sym)}</b> · ${esc(tfAdj(r.tf))} ${areaWord(r.side)} · ${esc(shortPct(fxPct(r)))} away`), ...(close.length > 6 ? [`+${close.length - 6} more`] : [])]));
  } else lines.push('Nothing on the watchlist is close yet.');
  const more = [...section('Inside a buy area', fxList(fx, 'demand', 'in'), 'sym'), ...section('Inside a sell area', fxList(fx, 'supply', 'in'), 'sym'),
    ...section('Bounced up from a buy area', fxList(fx, 'demand', 'left'), 'sym', 6), ...section('Turned down from a sell area', fxList(fx, 'supply', 'left'), 'sym', 6)];
  if (more.length) lines.push('', qb(more, true));
  lines.push('', footer('Pepperstone prices', `${c.instruments ?? arr(fx.map).length} markets checked`));
  return { cmd: 'fx', text: fit(lines), buttons: [...symButtons([...setups.map(x => x.sym), ...close.map(r => r.sym)]), ...kb('Open in the app', '/scanner/fx')] };
}

async function cmdStocks(ctx: Ctx): Promise<Reply> {
  const st = obj(await ctx.load('scanner/latest.json'));
  if (!Array.isArray(st.signals)) return { cmd: 'stocks', text: NO_DATA };
  const s = stockSetups(st);
  const nb = s.filter(x => x.kind === 'BUY').length, nw = s.length - nb;
  const lines = [`<b>Stocks</b> · ${s.length ? [nb ? `${nb} buy signal${nb > 1 ? 's' : ''}` : '', nw ? `${nw} watching` : ''].filter(Boolean).join(' · ') : 'no trade ideas today'}`,
    `<i>${esc(st.date ? dayOfIso(st.date) : '')} close · checked ${esc(when(st.generated_at))} MT${st.fixture ? ' · sample data' : ''}</i>`, ''];
  for (const x of s.slice(0, 6)) lines.push(qb(stockSignalLines(x)));
  if (s.length > 6) lines.push(`+${s.length - 6} more in the app`);
  const near = (side: string) => stList(st, side, 'near').slice().sort((a, b) => stockPct(a) - stockPct(b));
  const nd = near('demand');
  lines.push('', '<b>Getting close to a buy area</b>');
  lines.push(nd.length ? qb([...nd.slice(0, 6).map(r => `● <b>${esc(r.s)}</b> · ${esc(tfAdj(r.tf))} · ${esc(shortPct(stockPct(r)))} away`), ...(nd.length > 6 ? [`+${nd.length - 6} more`] : [])]) : 'None right now.');
  const more = [...section('Close to a sell area (a place to take profit)', near('supply'), 's', 6, r => shortPct(stockPct(r))), ...section('Inside a buy area', stList(st, 'demand', 'in'), 's', 8)];
  if (more.length) lines.push('', qb(more, true));
  lines.push('', footer(`${st.scanned ?? ''} stocks checked`.trim()));
  return { cmd: 'stocks', text: fit(lines), buttons: [...symButtons([...s.map(x => x.symbol), ...nd.map(r => r.s)]), ...kb('Open in the app', '/scanner')] };
}

async function cmdSignals(ctx: Ctx): Promise<Reply> {
  const [fx, st] = [obj(await ctx.load('fx/latest.json')), obj(await ctx.load('scanner/latest.json'))];
  if (!Array.isArray(fx.map) && !Array.isArray(st.signals)) return { cmd: 'signals', text: NO_DATA };
  const f = fxSetups(fx), s = stockSetups(st);
  const lines = [`<b>Open trade ideas</b> · ${f.length + s.length}`, '<i>▲ buy signal · ▼ sell signal · ● watching (not ready yet)</i>', ''];
  const one = (sym: string, t: string, kind: string, entry: string, p: number | null) =>
    `${MARK[kind] ?? '●'} <b>${esc(sym)}</b> · ${esc((KIND_WORD[kind] ?? kind).toLowerCase())} · ${esc(tfAdj(t))} · at ${code(esc(entry))}${p != null ? ` · ${esc(Math.abs(p) < 0.05 ? 'price is there' : `${shortPct(p)} away`)}` : ''}`;
  lines.push(`<b>Currencies, metals &amp; indices</b>${Array.isArray(fx.map) ? '' : ' · data unavailable'}`);
  lines.push(f.length ? qb(f.map(x => one(x.sym, x.tf, x.kind, px(x.entry, digitsOf(x)), fxSigPct(x)))) : 'None open.');
  lines.push('', `<b>Stocks</b>${Array.isArray(st.signals) ? ` · ${esc(st.date ? dayOfIso(st.date) : '')} close` : ' · data unavailable'}`);
  lines.push(s.length ? qb(s.map(x => one(x.symbol, x.tf, x.kind, stockPx(x.entry), num(x.to_entry_pct)))) : 'None open.');
  lines.push('', 'Tap a name for its buy & sell areas and chart.'.replace('&', '&amp;'), footer(Array.isArray(fx.map) ? `checked ${when(fx.h1_close_utc ?? fx.generated)} MT` : ''));
  return { cmd: 'signals', text: fit(lines), buttons: symButtons([...f.map(x => x.sym), ...s.map(x => x.symbol)], 4) };
}

async function cmdNear(ctx: Ctx): Promise<Reply> {
  const [fx, st] = [obj(await ctx.load('fx/latest.json')), obj(await ctx.load('scanner/latest.json'))];
  if (!Array.isArray(fx.map) && !Array.isArray(st.signals)) return { cmd: 'near', text: NO_DATA };
  type Row = { m: string; sym: string; tf: string; side: string; p: number };
  const best = new Map<string, Row>();
  const add = (r: Row) => { const k = `${r.m}:${r.sym}`; const o = best.get(k); if (!o || r.p < o.p) best.set(k, r); };
  for (const side of ['demand', 'supply']) {
    for (const r of fxList(fx, side, 'near')) { const p = fxPct(r); if (p <= 1) add({ m: 'FX', sym: r.sym, tf: r.tf, side, p }); }
    for (const r of stList(st, side, 'near')) { const p = stockPct(r); if (p <= 1) add({ m: 'stock', sym: r.s, tf: r.tf, side, p }); }
  }
  const rows = [...best.values()].sort((a, b) => a.p - b.p || a.sym.localeCompare(b.sym));
  const inFx = new Set(['demand', 'supply'].flatMap(s => fxList(fx, s, 'in').map(r => r.sym))).size;
  const inSt = new Set(['demand', 'supply'].flatMap(s => stList(st, s, 'in').map(r => r.s))).size;
  const lines = [`<b>Within 1% of a buy or sell area</b> · ${rows.length}`, '<i>Closest first. A buy area is where buyers stepped in before; a sell area is where sellers took over.</i>', ''];
  if (rows.length) lines.push(qb(rows.map(r => `${r.side === 'demand' ? '▲' : '▼'} <b>${esc(r.sym)}</b> · ${esc(tfAdj(r.tf))} ${areaWord(r.side)} · ${esc(shortPct(r.p))} away`)));
  else lines.push('Nothing within 1% right now.');
  lines.push('', `Already inside an area: ${inFx} currencies & indices · ${inSt} stocks`.replace(/&/g, '&amp;'), footer());
  return { cmd: 'near', text: fit(lines), buttons: symButtons(rows.map(r => r.sym)) };
}

/** /turns (owner pick 'FX 2'): daily / weekly direction changes in progress (public/fx/trendchg.json 'current', the
 *  hourly FX scan): a trend line broken by a close (⚠️), 1 opposite zone removed (🟡), CHANGED = 2 removed (🔄). */
export async function cmdTurns(ctx: Ctx): Promise<Reply> {
  const st = obj(await ctx.load('fx/trendchg.json'));
  const cur = arr(st.current);
  const lines = ['<b>Direction changes</b> · daily & weekly'.replace('&', '&amp;'), '<i>Step 1: the price closes through the trend line. Step 2 and 3: it breaks the last two areas that held it back. After step 3 the direction has changed.</i>', ''];
  const rows = cur.slice(0, 25).map(x => {
    const up = (num(x.side) ?? 0) > 0, opp = up ? 'sell' : 'buy';
    const what = x.stage === 'changed' ? `direction changed ${up ? 'up' : 'down'} · step 3 of 3` : x.stage === 'removed1' ? `turning ${up ? 'up' : 'down'} · 1 of 2 ${opp} areas broken · step 2 of 3` : `trend line broken ${String(x.cross ?? '').slice(0, 10)} · step 1 of 3`;
    return `${up ? '▲' : '▼'} <b>${esc(x.sym)}</b> · ${esc(tfAdj(x.tf))} · ${esc(what)}`;
  });
  lines.push(rows.length ? qb(rows) : 'None in progress right now.');
  lines.push('', 'You get an alert at each step.', footer());
  return { cmd: 'turns', text: fit(lines), buttons: symButtons(cur.filter(x => x.stage === 'changed').map(x => String(x.sym)), 3) };
}
/** /areas (owner pick 'FX 1'): the open realignment areas of the hourly FX scan (public/fx/arrivals.json): where a
 *  higher-TF correction should end; the trade is the lower-TF arrival inside it (the ✅ Confirmation alert). Price
 *  inside first, then the nearest. */
export async function cmdAreas(ctx: Ctx): Promise<Reply> {
  const st = obj(await ctx.load('fx/arrivals.json'));
  const rows = Object.values(obj(st.areas)).map(obj).filter(a => !a.confirmed && num(a.lo) != null && num(a.hi) != null && num(a.price) != null);
  const title = '<b>Pullback areas</b> · where the best trades start';
  const why = '<i>When a bigger trend pulls back, it often turns again inside one of these areas. You get a confirmation alert when a smaller chart turns there too.</i>';
  if (!rows.length) return { cmd: 'areas', text: [title, why, '', 'None open right now.', '', footer()].join('\n') };
  const dist = (a: J) => { const p = a.price as number; return p >= a.lo && p <= a.hi ? 0 : Math.min(Math.abs(p - a.lo), Math.abs(p - a.hi)) / p * 100; };
  rows.sort((a, b) => Number(!a.inside) - Number(!b.inside) || dist(a) - dist(b));
  const out = rows.slice(0, 15).map(a => {
    const d = dist(a), dg = num(a.digits) ?? 5;
    return `${a.dir > 0 ? '▲' : '▼'} <b>${esc(a.sym)}</b> · ${esc(tfAdj(a.tf))} ${a.dir > 0 ? 'buy' : 'sell'} area ${code(`${(a.lo as number).toFixed(dg)}–${(a.hi as number).toFixed(dg)}`)} · ${a.inside ? `price is inside: watching the ${esc(tfAdj(a.ltf))} chart` : `${d.toFixed(1)}% away`}`;
  });
  if (rows.length > 15) out.push(`+${rows.length - 15} more in the app`);
  return { cmd: 'areas', text: fit([title, why, '', qb(out), '', footer()]), buttons: symButtons(rows.filter(a => a.inside || dist(a) < 1).map(a => String(a.sym)), 3) };
}
const usdShort = (v: unknown) => { const x = num(v); if (x == null) return ''; const a = Math.abs(x); return a >= 1e9 ? `$${(a / 1e9).toFixed(1)}B` : a >= 1e6 ? `$${(a / 1e6).toFixed(1)}M` : `$${(a / 1e3).toFixed(0)}K`; };
/** /tfsa (owner 2026-11-02: "for the TFSA I buy at the best price: near, inside or just left a higher-timeframe zone"):
 *  long-only stocks at a W1 / MN / 3M demand zone from the stock scan - inside it, within the near band, or just left
 *  it - the biggest timeframe first, then the strongest. 'ca' = Canadian-currency listings only. */
export async function cmdTfsa(q: string, ctx: Ctx, full = false): Promise<Reply> {
  const per = full ? 10 : 5;
  const st = obj(await ctx.load('scanner/latest.json'));
  if (!st.zone_lists) return { cmd: 'tfsa', text: NO_DATA };
  const caOnly = /^(ca|cad|canada|tsx)$/i.test(q.trim());
  const rank: Record<string, number> = { '3M': 0, MN: 1, W1: 2 };
  const pick = (sec: string) => {
    const best = new Map<string, J>();
    for (const r of stList(st, 'demand', sec)) {
      if (!(String(r.tf) in rank) || (caOnly && r.cur !== 'CAD')) continue;
      const o = best.get(r.s);
      if (!o || rank[r.tf] < rank[o.tf]) best.set(r.s, r);
    }
    return [...best.values()].sort((a, b) => rank[a.tf] - rank[b.tf] || (num(b.score) ?? 0) - (num(a.score) ?? 0) || (num(a.pct) ?? 0) - (num(b.pct) ?? 0));
  };
  const seen = new Set<string>();
  const sections: [string, string, J[]][] = [['in', '<b>Inside a buy area</b> (the best price now)', pick('in')], ['left', '<b>Just bounced</b> from one (still close)', pick('left')], ['near', '<b>Coming down</b> to one', pick('near')]];
  const lines = [`<b>Long-term buys</b> · at the best price${caOnly ? ' · Canadian listings' : ''}`, `<i>Stocks at a weekly, monthly or 3-month buy area: a price where buyers stepped in before. Biggest first.</i>`];
  const shown: string[] = [];
  // Baker (owner pick 2026-11-02): insiders buying while the stock sits at a big demand zone = the top section
  const ins = obj(await ctx.load('insiders/latest.json').catch(() => null));
  const buys = new Map<string, J>(arr(ins.clusters).map(c => [String(c.sym), c] as [string, J]));
  const top = sections.flatMap(([, , rows]) => rows).filter(r => buys.has(String(r.s)) && !seen.has(String(r.s)) && !!seen.add(String(r.s)));
  if (top.length) {
    lines.push('', '<b>Company insiders are buying</b> (last 30 days)');
    const rowsI: string[] = [];
    for (const r of top.slice(0, per)) {
      const c = buys.get(String(r.s))!;
      shown.push(String(r.s));
      const who = c.kind === 'cluster' ? `${num(c.n) ?? 2} insiders` : c.kind === 'early' ? '1 insider (early)' : 'big solo buy';
      rowsI.push(`▲ <b>${esc(r.s)}</b>${r.cur === 'CAD' ? ' (CA)' : ''} · ${esc(tfAdj(r.tf))} ${code(`${stockPx(r.prox)}–${stockPx(r.dist)}`)} · ${r.section === 'in' ? 'price is inside' : `${(num(r.pct) ?? 0).toFixed(1)}% away`} · ${esc(who)} bought ${esc(usdShort(c.value))}`);
    }
    lines.push(qb(rowsI));
  }
  for (const [, title, rows] of sections) {
    const rs = rows.filter(r => !seen.has(r.s)).slice(0, per);
    rs.forEach(r => seen.add(r.s));
    if (!rs.length) continue;
    lines.push('', title);
    lines.push(qb(rs.map(r => {
      shown.push(String(r.s));
      const where = r.section === 'in' ? 'price is inside' : r.section === 'left' ? `${(num(r.pct) ?? 0).toFixed(1)}% above` : `${(num(r.pct) ?? 0).toFixed(1)}% away`;
      return `● <b>${esc(r.s)}</b>${r.cur === 'CAD' ? ' (CA)' : ''} · ${esc(String(r.n ?? '').slice(0, 26))}\n   ${esc(tfAdj(r.tf))} ${code(`${stockPx(r.prox)}–${stockPx(r.dist)}`)} · ${esc(where)}`;
    })));
  }
  // Stocks 3 (owner pick): weekly down line broken + a fresh daily arrival demand (stock scan: scanner/arrivals.json)
  const turns = caOnly ? [] : arr(obj(await ctx.load('scanner/arrivals.json').catch(() => null)).weekly_turns);
  if (turns.length) {
    lines.push('', '<b>Turning up</b> (a new rise may be starting)');
    lines.push(qb(turns.slice(0, per).map(t => {
      shown.push(String(t.sym));
      return `▲ <b>${esc(t.sym)}</b> · weekly downtrend broken ${esc(String(t.w1_cross ?? '').slice(0, 10))} · daily buy area ${code(`${stockPx(t.d1_lo)}–${stockPx(t.d1_hi)}`)}`;
    })));
  }
  if (!shown.length) lines.push('', 'No stock is at a weekly, monthly or 3-month buy area right now.');
  lines.push('', 'Send a ticker for its full picture · /tfsa ca: Canadian listings only', footer(`checked ${when(st.generated_at)} MT`));
  const more = full ? [] : [[{ text: 'Show more', callback_data: caOnly ? 'm:tfsaca' : 'm:tfsa' }]];
  return { cmd: 'tfsa', text: fit(lines), buttons: [...symButtons(shown, 3), ...more] };
}

// ---- symbol lookup --------------------------------------------------------------------------------------------------
const norm = (s: string) => s.toUpperCase().replace(/^(PEPPERSTONE|OANDA|NASDAQ|NYSE|AMEX|TSX):/, '').replace(/[\s/_]/g, '');
const normStock = (s: string) => norm(s).replace(/-/g, '.');
export interface Resolved { market: 'fx' | 'stock'; sym: string; row: J }

export async function resolve(q: string, ctx: Ctx, live = true): Promise<{ hit: Resolved | null; suggest: string[] }> {
  q = ALIAS[q.trim().toLowerCase()] ?? q;                       // 'gold' -> XAUUSD, 'apple' -> AAPL (understand.ts)
  const fx = obj(await ctx.load('fx/latest.json')), ix = obj(await ctx.load('scanner/index.json'));
  const fxRows = arr(fx.map), stRows = arr(ix.tickers);
  const k = norm(q), ks = normStock(q);
  const f = fxRows.find(r => r.sym === k || r.sym === k.replace(/-/g, '') || String(r.oanda ?? '').replace(/_/g, '') === k);
  if (f) return { hit: { market: 'fx', sym: f.sym, row: f }, suggest: [] };
  const s = stRows.find(r => String(r.s).toUpperCase() === ks || String(r.s).toUpperCase() === k || String(r.s).toUpperCase().replace(/\./g, '') === k);
  if (s) return { hit: { market: 'stock', sym: s.s, row: s }, suggest: [] };
  // 2026-11 (owner: "any ticker, like NVDA"): a ticker outside the scans is looked up live - a US stock through Alpaca, any
  // other Pepperstone symbol (shares, ETFs, futures) through cTrader - and answered from its live candles (no signals)
  const adhoc = live ? await adhocResolve(q, ctx) : null;
  if (adhoc) return { hit: adhoc, suggest: [] };
  const all: string[] = [...fxRows.map(r => String(r.sym)), ...stRows.map(r => String(r.s))];
  const scored = all.map(c => [c.startsWith(k) && k.length >= 2 ? 0.5 : lev(k, c.toUpperCase().replace(/\./g, '')), c] as const)
    .filter(([d]) => d <= Math.max(1, Math.min(2, Math.floor(k.length / 3))))
    .sort((a, b) => a[0] - b[0] || a[1].length - b[1].length || a[1].localeCompare(b[1]));
  const byName = stRows.filter(r => k.length >= 3 && String(r.n ?? '').toUpperCase().split(/[\s.,&-]+/).some(w => w.startsWith(k))).map(r => String(r.s));
  return { hit: null, suggest: [...new Set([...scored.map(x => x[1]), ...byName])].slice(0, 4) };
}
/** A ticker the scans do not hold, found live: Alpaca (US stock) first, then cTrader (Pepperstone name). */
async function adhocResolve(q: string, ctx: Ctx): Promise<Resolved | null> {
  const raw = q.trim().toUpperCase().replace(/^[A-Z]+:/, '');
  if (!/^[A-Z0-9][A-Z0-9.\-]{0,14}$/.test(raw)) return null;
  try {
    if (ctx.live?.stock && /^[A-Z][A-Z0-9.]{0,9}$/.test(raw)) {
      const d = await ctx.live.stock(raw);
      if (d) return { market: 'stock', sym: raw, row: { s: raw, adhoc: true } };
    }
    if (ctx.live?.fx) {
      const d = await ctx.live.fx(raw, raw);
      if (d) {
        const p = d.price, digits = p >= 1000 ? 2 : p >= 10 ? 3 : 5;
        return { market: 'fx', sym: raw, row: { sym: raw, oanda: raw, digits, pip: Math.pow(10, -(digits - 1)), adhoc: true } };
      }
    }
  } catch (e) { console.log(JSON.stringify({ ev: 'adhoc_error', err: String((e as Error)?.message ?? e).slice(0, 60) })); }
  return null;
}
export function lev(a: string, b: string): number {
  if (Math.abs(a.length - b.length) > 3) return 9;
  const d = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = d[0];
    d[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const t = d[j];
      d[j] = Math.min(d[j] + 1, d[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = t;
    }
  }
  return d[b.length];
}
/** Tap-to-pick buttons under a 'not found' (owner UX study: beginners never retype a suggested command). */
const pickButtons = (sug: string[], code = 'v'): Button[][] => [...rows3(sug.filter(x => cbOk(`${code}:${x}`)).slice(0, 6).map(x => ({ text: x, callback_data: `${code}:${x}` }))), [{ text: 'Help menu', callback_data: 'h' }]];
const POPULAR = ['XAUUSD', 'EURUSD', 'US500', 'NVDA', 'AAPL', 'BTCUSD'];
const POP_NAME: Record<string, string> = { XAUUSD: 'Gold', EURUSD: 'Euro vs dollar', US500: 'S&P 500', NVDA: 'Nvidia', AAPL: 'Apple', BTCUSD: 'Bitcoin' };
const popularButtons = (code = 'v'): Button[][] => rows3(POPULAR.map(x => ({ text: POP_NAME[x] ?? x, callback_data: `${code}:${x}` })));
const notFound = (q: string, sug: string[]) => `🔎 <b>${echo(q.toUpperCase())}</b> not found` + (sug.length ? `\nDid you mean: ${sug.map(s => `/zones ${esc(s)}`).join(' · ')}` : '\nSend a Pepperstone FX name (EURUSD, XAUUSD, US500) or a stock ticker (NVDA, BRK.B).');

/** Where price is against a zone: 'in it', or the percent to its nearer edge. */
function placement(price: number, a: number, b: number): { inside: boolean; p: number; dir: 'above' | 'below' | 'in' } {
  const lo = Math.min(a, b), hi = Math.max(a, b);
  if (price >= lo && price <= hi) return { inside: true, p: 0, dir: 'in' };
  return price > hi ? { inside: false, p: (price - hi) / price * 100, dir: 'above' } : { inside: false, p: (lo - price) / price * 100, dir: 'below' };
}
const sameZone = (a: J, t: unknown, side: unknown, prox: unknown) => a.tf === t && a.side === side && num(a.prox ?? a.proximal) != null && Math.abs((a.prox ?? a.proximal) - (prox as number)) < 1e-9;

function zoneStatus(pl: ReturnType<typeof placement>, side: string, extra: string): string {
  const wrong = (side === 'demand' && pl.dir === 'below') || (side === 'supply' && pl.dir === 'above');
  const where = pl.inside ? 'in it' : wrong ? `price ${shortPct(pl.p)} through it` : `${shortPct(pl.p)} away`;
  return [where, extra].filter(Boolean).join(' · ');
}

// ---- live data (live.ts candles at request time + zonecore.ts zones) -----------------------------------------------
export const LIVE_HINT = '(live data needs OANDA/Alpaca keys in Supabase)';
const LIVE_DOWN = '(live data did not load just now: latest scan shown)';
/** zones = the scanners' rule (the /zones list, matched to the scan's signals); oz = the owner's zones (the chart). */
export interface LiveView { at: number; price: number; zones: LiveZone[]; oz: LiveZone[]; fx?: LiveFx; st?: LiveStock; feed: string }
const liveMemo = new WeakMap<object, LiveView>();
/** Live candles + zones computed on them (cached with the candles); null = no keys or the fetch failed. */
export async function liveFor(r: Resolved, ctx: Ctx, digits: number): Promise<LiveView | null> {
  try {
    if (r.market === 'fx') {
      if (!ctx.live?.fx || !r.row.oanda) return null;
      const d = await ctx.live.fx(String(r.row.oanda), r.row.sym ? String(r.row.sym) : undefined);
      if (!d) return null;
      let v = liveMemo.get(d);
      if (!v) {
        const pip = num(r.row.pip) ?? (digits >= 4 ? 1e-4 : 0.01);
        v = { at: d.at, price: d.price, zones: fxZonesOf(d.closed, pip, digits, d.price), oz: fxZonesOf(d.closed, pip, digits, d.price, OWNER_FX), fx: d, feed: d.feed };
        liveMemo.set(d, v);
      }
      return v;
    }
    if (!ctx.live?.stock) return null;
    const d = await ctx.live.stock(String(r.sym));
    if (!d) return null;
    let v = liveMemo.get(d);
    if (!v) { v = { at: d.at, price: d.price, zones: stockZonesOf(d.daily, d.price), oz: stockZonesOf(d.daily, d.price, OWNER_STOCK), st: d, feed: d.feed }; liveMemo.set(d, v); }
    return v;
  } catch (e) { console.log(JSON.stringify({ ev: 'live_error', market: r.market, err: String((e as Error)?.name ?? e).slice(0, 40) })); return null; }
}
/** '' when live, else why not (no keys / fetch failed). */
const liveNote = (r: Resolved, ctx: Ctx, lv: LiveView | null) => (lv ? '' : (r.market === 'fx' ? ctx.live?.fx : ctx.live?.stock) ? LIVE_DOWN : LIVE_HINT);
const liveAt = (lv: LiveView) => `live · ${clock(new Date(lv.at))}`;
/** [🔄 Live scan] (an on-demand scan of this symbol) when a GitHub token is set. */
/** [👥 Holders] under a stock's reply (5%+ holders, insiders, 13F funds: holders.ts). */
const holdersRow = (sym: string): Button[][] => (cbOk(`h:${sym}`) ? [[holdersButton(sym)]] : []);
const scanButton = (sym: string, ctx: Ctx): Button[] => [...(ctx.scanOne && cbOk(`s:${sym}`) ? [{ text: '🔄 Live scan', callback_data: `s:${sym}` }] : []), ...(cbOk(`f:${sym}`) ? [fundButton(sym)] : [])];   // + [📑 Fundamentals]

async function fxZones(r: Resolved, ctx: Ctx): Promise<Reply> {
  const fx = obj(await ctx.load('fx/latest.json'));
  const shard = obj(await ctx.load(`fx/d/${r.row.k ?? r.row.cls}.json`));
  const d = obj(obj(shard.instruments)[r.sym]);
  const dg = digitsOf(d.digits != null ? d : r.row);
  const lv = await liveFor(r, ctx, dg);
  const price = lv?.price ?? num(d.price) ?? num(r.row.px);
  const src: J[] | null = lv ? lv.zones.slice(0, 16) : Array.isArray(d.zones) ? d.zones : null;   // the scan's 16 nearest
  if (!price || !src) return { cmd: 'zones', text: `🔎 <b>${esc(r.sym)}</b>\nNo zone detail published for it yet. ${FOOT}\n${liveNote(r, ctx, lv)}`.trim() };
  const scanned = `${tf('H1')} candle closed ${when(fx.h1_close_utc ?? fx.generated)}`;
  const lines = [`🔎 <b>${esc(r.sym)}</b> · FX · price ${px(price, dg)}${lv ? ` · ${esc(liveAt(lv))}` : ''}`,
    lv ? esc(`zones + price live (${lv.feed.startsWith("Pepperstone") ? "Pepperstone" : "OANDA"}) · signals: scan of the ${scanned.replace(' candle closed ', ' candle ')}`) : esc(scanned)];
  const st = obj(d.states);
  lines.push('Trend: ' + esc(['MN', 'W1', 'D1', 'H4', 'H1'].filter(t => st[t]).map(t => `${tf(t)} ${String(st[t]).toLowerCase()}`).join(' · ')));
  const sigs = arr(d.signals);
  if (sigs.length) lines.push(`Open: ${esc(sigs.join(', '))}`);
  const hits = arr(d.hits), checks = arr(d.checks);
  const zones = src.slice().sort((a, b) => TF_ORDER.indexOf(a.tf) - TF_ORDER.indexOf(b.tf) || (b.proximal - a.proximal));
  let cur = '';
  for (const z of zones) {
    if (z.tf !== cur) { cur = z.tf; lines.push('', `<b>${esc(tf(cur))}</b>`); }
    const pl = placement(price, z.proximal, z.distal);
    const h = hits.find(x => sameZone(x, z.tf, z.side, z.proximal)), c = checks.find(x => sameZone(x, z.tf, z.side, z.proximal));
    let extra = '';
    if (h?.section === 'left') extra = z.side === 'demand' ? 'bounced' : 'turned down';
    const status = h?.status ?? c?.block;
    const label = h?.label ?? c?.label;
    if (status === 'BUY' || status === 'SELL') extra = [extra, `${status} setup`].filter(Boolean).join(' · ');
    else if (status) extra = [extra, `blocked: ${plain(label || status)}`].filter(Boolean).join(' · ');
    else if (z.tf === '3M') extra = 'context';
    else if ((z.touches ?? 0) > 0) extra = `touched ${z.touches}x`;
    else extra = extra || 'fresh';
    lines.push(`${z.side === 'demand' ? '🟩' : '🟥'} ${esc(z.side)} ${px(z.proximal, dg)}–${px(z.distal, dg)} · ${esc(zoneStatus(pl, z.side, extra))}`);
  }
  lines.push('', `Nearest ${zones.length} zones · check levels on Pepperstone · ${FOOT}`);
  const note = liveNote(r, ctx, lv);
  if (note) lines.push(note);
  return { cmd: 'zones', text: fit(lines), buttons: [...chartButtons(r.sym, 'fx', ctx), ...rows3([{ text: `📈 TradingView`, url: `https://www.tradingview.com/chart/?symbol=${encodeURIComponent(d.tv || `PEPPERSTONE:${r.sym}`)}` }, ...scanButton(r.sym, ctx), ...newsButton(r.sym)]), ...prefsButtons(r.sym, ctx)] };
}

async function stockZones(r: Resolved, ctx: Ctx): Promise<Reply> {
  const [sh, st] = [obj(await ctx.load(`scanner/t/${r.row.k}.json`)), obj(await ctx.load('scanner/latest.json'))];
  const d = obj(obj(sh.tickers)[r.sym]);
  const lv = await liveFor(r, ctx, 2);
  const price = lv?.price ?? num(d.price) ?? num(r.row.px);
  const old = arr(d.zones);
  // live zones keep the scan's verdict ('br': the first rule blocking a BUY) when the scan has the same zone
  const src: J[] | null = lv ? lv.zones.map(z => ({ ...z, br: old.find(o => o.tf === z.tf && o.side === z.side && o.proximal === z.proximal)?.br })) : Array.isArray(d.zones) ? d.zones : null;
  if (!price || !src) return { cmd: 'zones', text: `🔎 <b>${esc(r.sym)}</b>\nNo zone detail published for it yet. ${FOOT}\n${liveNote(r, ctx, lv)}`.trim() };
  const ccy = d.levels_ccy && d.levels_ccy !== 'USD' ? ` ${d.levels_ccy}` : '';
  const lines = [`🔎 <b>${esc(r.sym)}</b> · ${esc(d.name ?? r.row.n ?? '')}`,
    lv ? `price ${stockPx(price)} · ${esc(liveAt(lv))}` : `price ${stockPx(price)}${esc(ccy)} · ${esc(d.date ? dayOfIso(d.date) : '')} close · scanned ${esc(when(st.generated_at))}`];
  if (lv) lines.push(esc(`zones + price live (Alpaca) · signals: scan of ${when(st.generated_at)}`));
  lines.push('Trend: ' + esc([['W1', d.w1], ['MN', d.mn], ['3M', d.m3]].filter(x => x[1] && x[1] !== 'n/a').map(([t, v]) => `${tf(t)} ${String(v).toLowerCase()}`).join(' · ')));
  if (d.signal) lines.push(`Open: ${esc(d.signal)} (see /stocks)`);
  const earn = await earningsLine(r.sym, ctx);   // 'Next earnings report: Nov 4 (in 6 days)' within 14 days
  if (earn) lines.push(earn);
  const zl = obj(st.zone_lists);
  const mine = ['demand', 'supply'].flatMap(side => ['in', 'near', 'left'].flatMap(sec => arr(obj(zl[side])[sec]).filter(x => x.s === r.sym).map(x => ({ ...x, side, section: sec }))));
  const zones = src.slice().sort((a, b) => TF_ORDER.indexOf(a.tf) - TF_ORDER.indexOf(b.tf) || (b.proximal - a.proximal));
  let cur = '';
  for (const z of zones) {
    if (z.tf !== cur) { cur = z.tf; lines.push('', `<b>${esc(tf(cur))}</b>`); }
    const pl = placement(price, z.proximal, z.distal);
    const h = mine.find(x => sameZone(x, z.tf, z.side, z.proximal));
    const bits: string[] = [];
    if (h?.section === 'left') bits.push(z.side === 'demand' ? 'bounced' : 'turned down');
    if (z.side === 'demand') {
      const why = z.br ?? (h && h.status !== 'BUY' && h.status !== 'WATCH' && h.status !== 'ok' ? h.status : null);
      if (h?.status === 'BUY' || h?.status === 'WATCH') bits.push(`${h.status} setup`);
      else if (why) bits.push(`blocked: ${plain(h?.label || why)}`);
    }
    if (!bits.length) bits.push(z.fresh ? 'fresh' : `used ${z.touches ?? 1}x`);
    lines.push(`${z.side === 'demand' ? '🟩' : '🟥'} ${esc(z.side)} ${stockPx(z.proximal)}–${stockPx(z.distal)} · ${esc(zoneStatus(pl, z.side, bits.join(' · ')))}`);
  }
  lines.push('', `${zones.length} zones · long only (supply = where to take profit) · ${FOOT}`);
  const note = liveNote(r, ctx, lv);
  if (note) lines.push(note);
  const slug = String(r.sym).replace(/\./g, '-');
  return { cmd: 'zones', text: fit(lines), buttons: [...chartButtons(r.sym, 'stock', ctx), ...rows3([...(d.chart ? [{ text: '📈 TradingView', url: String(d.chart) }] : []), { text: '🔎 App', url: `${APP}/scanner/${encodeURIComponent(slug)}` }, ...scanButton(r.sym, ctx), ...newsButton(r.sym)]), ...holdersRow(r.sym), ...prefsButtons(r.sym, ctx)] };
}

/** The one-stop card for a bare symbol (owner 2026-11-03): price + trend, where price is against the zones (inside,
 *  approaching, just left - the biggest timeframe first), fundamentals, insiders, what people say (StockTwits), the
 *  newest headlines; every part has a button for the detail. Built from the existing replies (zones, /fund, /news). */
export async function cmdSummary(hit: Resolved, ctx: Ctx): Promise<Reply> {
  const { lines, data } = await summaryParts(hit, ctx);
  const sym = hit.sym, stock = hit.market === 'stock';
  const cb = (t: string, d: string) => (cbOk(d) ? [{ text: t, callback_data: d }] : []);
  const v = String(Math.floor(ctx.now.getTime() / 300_000));            // a new card every 5 min (Telegram caches photo URLs)
  const img = ctx.imageUrl ? ctx.imageUrl(sym, 'CARD', v) : '';
  const share: Button[] = img ? [{ text: 'Share', url: `https://t.me/share/url?url=${encodeURIComponent(img)}&text=${encodeURIComponent(`${sym} · RamanFX`)}` }] : [];
  const buttons: Button[][] = [
    [...cb('Buy & sell areas', `z:${sym}`), ...cb('Chart', `c:${sym}`), ...cb(stock ? 'Company' : 'Economy', `f:${sym}`)],
    [...newsButton(sym).map(b => ({ ...b, text: 'News' })), ...(stock ? [...cb('Holders', `h:${sym}`), ...cb('Insiders', `i:${sym}`)] : []), ...(stock ? [] : share)],
    ...(stock && share.length ? [share] : []),
    ...prefsButtons(sym, ctx),
  ].filter(r => r.length);
  if (img) return { cmd: 'summary', text: cardCaption(data), photo: img, buttons };
  return { cmd: 'summary', text: fit(lines), buttons };
}
/** The summary card's data for the image endpoint (?img=SYM&tf=CARD): null = unknown symbol. */
export async function summaryCard(q: string, ctx: Ctx): Promise<CardData | null> {
  const { hit } = await resolve(q, ctx);
  if (!hit) return null;
  const [{ data }, cd] = await Promise.all([summaryParts(hit, ctx), chartData(hit.sym, 'D1', ctx).catch(() => null)]);
  const p = cd?.model.panels[0];                                     // owner 2026-11-03: the daily chart under the summary
  if (p && p.bars.length > 10) {
    const n = Math.min(90, p.bars.length), cut = p.bars.length - n;
    data.chart = { tf: 'D1', bars: p.bars.slice(-n), digits: cd!.model.digits,
      zones: [...data.zones.map(z => ({ side: z.kind === 'buy' ? 'demand' : 'supply', lo: z.lo, hi: z.hi })), ...p.zones.filter(z => !z.removed).map(z => ({ side: z.side, lo: Math.min(z.prox, z.dist), hi: Math.max(z.prox, z.dist) }))],
      lines: (p.tls ?? []).filter(t => !t.htf && t.kind !== 'momentum' && !t.crossed && !t.broken).map(t => t.pts.map(([i, v]) => [i - cut, v] as [number, number])) };
    const bs = data.chart.bars, hi = Math.max(...bs.map(b => b.h)), lo = Math.min(...bs.map(b => b.l)), px0 = data.price ?? bs[bs.length - 1].c;
    const f = (v: number) => `${hit.market === 'stock' ? '$' : ''}${v.toLocaleString('en-US', { maximumFractionDigits: cd!.model.digits })}`;
    const off = (hi - px0) / hi * 100;
    data.points = [...(data.points ?? []), off < 1 ? `Near its ${n}-day high of ${f(hi)}.` : `${off.toFixed(1)}% below its ${n}-day high of ${f(hi)} (low ${f(lo)}).`].slice(0, 5);
  }
  return data;
}
async function summaryParts(hit: Resolved, ctx: Ctx): Promise<{ lines: string[]; data: CardData }> {
  const sym = hit.sym, stock = hit.market === 'stock';
  const [zr, fr, list, ins, soc] = await Promise.all([
    (stock ? stockZones(hit, ctx) : fxZones(hit, ctx)).catch(() => null),
    cmdFund(sym, ctx, true).catch(() => null),
    loadHeadlines(ctx, `headlines/sym/${sym}`, 3500).catch(() => null),
    stock ? insiderLine(sym, ctx).catch(() => '') : Promise.resolve(''),
    ctx.social ? ctx.social(sym).catch(() => null) : Promise.resolve(null),
  ]);
  type Z = ZRow;
  const { head, zs } = parseZoneText(zr?.text ?? '');
  const lines = [...head];
  const order = (z: Z) => -TF_SHOW.indexOf(z.tf);
  const inside = zs.filter(z => z.inside).sort((a, b) => order(a) - order(b)).slice(0, 2);
  const left = zs.filter(z => z.left && !z.inside).sort((a, b) => order(a) - order(b)).slice(0, 1);
  const near = (side: string) => zs.filter(z => z.side === side && !z.inside && z.away < 999).sort((a, b) => a.away - b.away)[0];
  const zoneLines: string[] = [];
  const cz: CardZone[] = [];
  const add = (z: Z, state: CardZone['state']) => { if (Number.isFinite(z.lo)) cz.push({ kind: z.side === 'demand' ? 'buy' : 'sell', tf: z.tf, lo: z.lo, hi: z.hi, state, away: z.away }); };
  for (const z of inside) { zoneLines.push(`📍 ${esc(z.tf)} · ${z.line}`); add(z, 'inside'); }
  for (const z of left) { zoneLines.push(`↗️ just left · ${esc(z.tf)} · ${z.line}`); add(z, 'left'); }
  for (const side of ['demand', 'supply']) { const z = near(side); if (z && !inside.includes(z) && !left.includes(z)) { zoneLines.push(`${side === 'demand' ? '⬇️ next demand' : '⬆️ next supply'} · ${esc(z.tf)} · ${z.line}`); add(z, z.away < 3 ? 'near' : 'next'); } }
  lines.push('', '<b>Zones</b>', ...(zoneLines.length ? zoneLines : ['No zone near the price.']));
  const fl = (fr?.text ?? '').split('\n').slice(1).filter(l => l.trim() && !/^<i>|^Data:|^Source|^<b>Latest 8-K/.test(l)).slice(0, 5);
  if (fl.length) lines.push('', '<b>Fundamentals</b>', ...fl);
  if (ins) lines.push('', ins);
  if (soc && soc.n > 0) lines.push('', `💬 <b>StockTwits</b> · ${soc.n} recent posts · ${soc.bull} bullish / ${soc.bear} bearish${soc.watchers ? ` · ${soc.watchers.toLocaleString('en-US')} watchers` : ''}`, ...(soc.top ? [`<i>"${esc(soc.top)}"</i>`] : []));
  const sl = symbolLines(sym, list, ctx.now.getTime(), 3);
  const nl = sl.filter(l => l.startsWith('• '));
  lines.push('', '<b>News</b>', ...(nl.length ? nl : ['No headlines about it in the last 3 days.']));
  lines.push('', `Tap a button for the detail · ${FOOT}`);
  // the card's data
  const strip = (t: string) => t.replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').trim();
  const h0 = strip(head[0] ?? '');
  const name = (/^\S*\s*\S+ · ([^·]+)/.exec(h0)?.[1] ?? '').trim();
  const pm = /price ([\d,.]+)/.exec(head.join(' '));
  const price = pm ? parseFloat(pm[1].replace(/,/g, '')) : null;
  const digits = pm && pm[1].includes('.') ? pm[1].split('.')[1].length : 2;
  const trendLine = head.find(l => l.startsWith('Trend:')) ?? '';
  const i0 = sl.findIndex(l => l.startsWith('• '));
  const headline = i0 >= 0 ? { title: strip(sl[i0].slice(2)), meta: strip(sl[i0 + 1] ?? '') } : null;
  const points: string[] = [];
  const shownBuy = cz.some(z => z.kind === 'buy'), shownSell = cz.some(z => z.kind === 'sell');
  const nb = near('demand'), ns = near('supply');
  const rng = (z: Z) => `${stock ? '$' : ''}${z.lo.toLocaleString('en-US', { maximumFractionDigits: digits })}–${stock ? '$' : ''}${z.hi.toLocaleString('en-US', { maximumFractionDigits: digits })}`;
  const tfa = (t: string) => (TF_PLAIN[t] ?? t).toLowerCase();
  if (ns && !shownSell && ns.away < 30) points.push(`Next ${tfa(ns.tf)} sell area ${rng(ns)} is ${ns.away.toFixed(1)}% higher${stock ? ': a place to take profit' : ''}.`);
  if (nb && !shownBuy && nb.away < 30) points.push(`Next ${tfa(nb.tf)} buy area ${rng(nb)} is ${nb.away.toFixed(1)}% lower.`);
  if (head.some(l => /^Open:/.test(l))) points.push('A trade idea is open on it now: see /signals.');
  const earnL = head.find(l => /earnings/i.test(l));
  if (earnL) points.push(strip(earnL).replace(/^\W+/, '') + '.');
  if (ins) points.push(strip(ins).replace(/^\W+/, '').replace(/^./, c => c.toUpperCase()) + '.');
  const tr = trendOf(strip(head.find(l => l.startsWith('Trend:')) ?? ''));
  if (tr.length) points.unshift(tr.map(t => `${t.word.toLowerCase()} ${t.label === 'BIG PICTURE' ? 'in the big picture' : t.label.toLowerCase()}`).join(', ').replace(/^./, c => c.toUpperCase()) + '.');
  if (!stock) {
    const fx = (fr?.text ?? '').split('\n').map(strip);
    const gap = fx.find(l => /Interest gap/.test(l)); if (gap) points.push(gap.replace(/^\W+/, '').replace(/, so .*$/, '.').replace(/^Interest gap: the /, 'Interest rates: the '));
    const say = fx.find(l => /What the economies say/.test(l)); if (say) points.push(say.replace(/^\W+/, '').replace(/^What the economies say: /, 'Economy: '));
  }
  if (headline && points.length < 4) points.push(`In the news: ${headline.title}`);
  const data: CardData = { points: points.slice(0, 4).map(p => p.replace(/\.\.$/, '.')), sym, name: name === 'FX' ? '' : name, market: hit.market, price, digits, live: /live/.test(head.join(' ')),
    trend: trendOf(strip(trendLine)), zones: cz.slice(0, 3), fund: stock ? plainFund(fl) : [],
    social: soc && soc.n > 0 ? { n: soc.n, bull: soc.bull, bear: soc.bear } : null, headline, at: ctx.now };
  return { lines, data };
}
const TF_SHOW = ['15m', '1H', '4H', 'Daily', 'Weekly', 'Monthly', '3-month', 'M15', 'H1', 'H4', 'D1', 'W1', 'MN', '3M'];

/** A zones reply's text (fxZones / stockZones) -> its header lines and one row per zone. */
interface ZRow { tf: string; line: string; side: string; inside: boolean; left: boolean; away: number; lo: number; hi: number }
function parseZoneText(text: string): { head: string[]; zs: ZRow[] } {
  const zl = text.split('\n');
  const cut = zl.indexOf('');
  const head = cut > 0 ? zl.slice(0, cut) : zl.slice(0, 3);
  const zs: ZRow[] = [];
  let tfh = '';
  for (const l of zl.slice(Math.max(cut, 0))) {
    const h = /^<b>([^<]{1,12})<\/b>$/.exec(l);
    if (h) { tfh = h[1]; continue; }
    if (!/^(🟩|🟥)/.test(l)) continue;
    const side = l.startsWith('🟩') ? 'demand' : 'supply';
    const m = /· ([\d.]+)% away/.exec(l), rg = /(demand|supply) ([\d,.]+)–([\d,.]+)/.exec(l);
    const a = rg ? parseFloat(rg[2].replace(/,/g, '')) : NaN, b = rg ? parseFloat(rg[3].replace(/,/g, '')) : NaN;
    zs.push({ tf: tfh, line: l, side, inside: / · in it/.test(l), left: /bounced|turned down/.test(l), away: m ? +m[1] : (/ · in it/.test(l) ? 0 : 999), lo: Math.min(a, b), hi: Math.max(a, b) });
  }
  return { head, zs };
}
const TF_PLAIN: Record<string, string> = { '15m': '15-minute', '1H': 'Hourly', '4H': '4-hour', D1: 'Daily', W1: 'Weekly', MN: 'Monthly', '3M': '3-month' };
const TF_RANK = ['15m', '1H', '4H', 'D1', 'W1', 'MN', '3M'];
/** /zones and the [Buy & sell areas] button (owner 2026-11-03: "on charts it makes sense, on text it is just clutter"):
 *  only the areas that matter now - up to 3 buy areas at or below the price and 3 sell areas above it, nearest first,
 *  within 25% - in plain words; the chart button shows every area. */
async function plainZones(hit: Resolved, ctx: Ctx): Promise<Reply> {
  const raw = await (hit.market === 'stock' ? stockZones(hit, ctx) : fxZones(hit, ctx));
  const { head, zs } = parseZoneText(raw.text);
  if (!zs.length) return raw;
  const strip = (t: string) => t.replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').trim();
  const h = strip(head.join(' · '));
  const stock = hit.market === 'stock';
  const nm = stock ? (/^\S*\s*\S+ · ([^·]+)/.exec(strip(head[0] ?? ''))?.[1] ?? '').trim() : '';
  const name = plainName(hit.sym, nm, hit.market);
  const pm = /price ([\d,.]+)/.exec(h);
  const dg = pm && pm[1].includes('.') ? pm[1].split('.')[1].length : 2;
  const money = (v: number) => `${stock ? '$' : ''}${v.toLocaleString('en-US', { minimumFractionDigits: dg, maximumFractionDigits: dg })}`;
  const live = /live · ([\d:]+ [AP]M)/.exec(h);
  const feed = /Pepperstone/.test(h) ? 'Pepperstone' : /OANDA/.test(h) ? 'OANDA' : /Questrade/.test(h) ? 'Questrade' : /Alpaca/.test(h) ? 'Alpaca' : '';
  const pick = (side: string) => {
    const ok = zs.filter(z => z.side === side && Number.isFinite(z.lo) && Number.isFinite(z.hi) && (z.inside || z.away <= 25)).sort((a, b) => a.away - b.away || TF_RANK.indexOf(b.tf) - TF_RANK.indexOf(a.tf));
    const out: ZRow[] = [];
    for (const z of ok) if (out.length < 3 && !out.some(o => z.lo <= o.hi && z.hi >= o.lo)) out.push(z);   // overlapping areas: keep one
    return out;
  };
  const why = (z: ZRow) => {
    if (/(BUY|SELL) setup/.test(z.line)) return 'signal ready';
    if (/WATCH setup/.test(z.line)) return 'on watch';
    return '';
  };
  const row = (z: ZRow) => {
    const where = z.inside ? 'price is inside' : `${z.away.toFixed(1)}% ${z.side === 'demand' ? 'lower' : 'higher'}`;
    const extra = [z.left ? (z.side === 'demand' ? 'just bounced' : 'just turned down') : '', why(z)].filter(Boolean).join(' · ');
    return `● ${TF_PLAIN[z.tf] ?? esc(z.tf)} · <code>${money(z.lo)}–${money(z.hi)}</code> · ${where}${extra ? ` · ${extra}` : ''}`;
  };
  const buys = pick('demand'), sells = pick('supply');
  const lines = [`<b>${esc(name)}</b>${name !== hit.sym ? ` (${esc(hit.sym)})` : ''}${pm ? ` · <code>${money(parseFloat(pm[1].replace(/,/g, '')))}</code>` : ''}`,
    `<i>Buy &amp; sell areas${live ? ` · live ${live[1]} MT` : ''}</i>`, ''];
  lines.push(`<blockquote><b>▲ Buy areas</b> (where buyers stepped in before)\n${buys.length ? buys.map(row).join('\n') : '● None near the price'}</blockquote>`);
  lines.push(`<blockquote><b>▼ Sell areas</b> (where sellers took over before${stock ? ': a place to take profit' : ''})\n${sells.length ? sells.map(row).join('\n') : '● None near the price'}</blockquote>`);
  const tr = trendOf(strip(head.find(l => l.startsWith('Trend:')) ?? ''));
  if (tr.length) lines.push(tr.map(t => `${t.label[0]}${t.label.slice(1).toLowerCase()}: ${t.word.toLowerCase()}`).join(' · '));
  const lead = stock ? (buys.find(z => z.inside) ?? buys[0]) : ([...buys, ...sells].find(z => /(BUY|SELL) setup/.test(z.line)) ?? [...buys, ...sells].find(z => z.inside) ?? buys[0]);
  if (lead) {
    const b = /blocked: ([^·]+)/.exec(lead.line)?.[1]?.trim().replace(/\bzone\b/g, 'area');
    const ready = /(BUY|SELL) setup/.exec(lead.line)?.[1];
    const what = stock ? 'buy signal' : 'trade signal';
    lines.push(ready ? `● <b>${ready === 'BUY' ? 'Buy' : 'Sell'} signal ready</b> in the ${(TF_PLAIN[lead.tf] ?? lead.tf).toLowerCase()} area: see /signals for the plan`
      : b ? `● No ${what} yet: ${esc(b)}` : `● No ${what} yet`);
  }
  const earn = strip(head.find(l => /earnings/.test(l)) ?? '');
  if (earn) lines.push(`● ${esc(earn)}`);
  lines.push('', `<i>${[feed && `${feed} prices`, `${zs.length} areas on the chart`, 'For learning only, not financial advice'].filter(Boolean).join(' · ')}</i>`);
  const note = raw.text.split('\n').find(l => l.startsWith('(live data'));
  if (note) lines.push(note);
  return { ...raw, text: fit(lines) };
}

async function cmdZones(q: string, ctx: Ctx): Promise<Reply> {
  if (!q) return { cmd: 'zones', text: 'Pick one, or send a name after it, e.g. <b>/zones gold</b> or <b>/zones NVDA</b>. Just the name works too.', buttons: popularButtons('z') };
  const { hit, suggest } = await resolve(q, ctx);
  if (!hit) return { cmd: 'zones', text: notFound(q, suggest), buttons: pickButtons(suggest, 'z') };
  return withLatest(hit.sym, ctx, plainZones(hit, ctx));
}

// ---- times ---------------------------------------------------------------------------------------------------------
const ET_TIME: Record<string, string> = { nfp: '08:30', cpi: '08:30', fomc: '14:00' };
const KIND_NAME: Record<string, string> = { nfp: 'Jobs report (NFP)', cpi: 'US inflation (CPI)', fomc: 'Fed decision (FOMC)' };
/** UNVERIFIED fallback (tools/reminders/reminders.py FALLBACK): used only when the fetched cache has no dates. */
export const FALLBACK: Record<string, string[]> = { nfp: ['2026-11-06', '2026-12-04'], cpi: ['2026-11-10', '2026-12-10'], fomc: ['2026-12-09'] };
interface Ev { kind: string; date: string; et: string; verified: boolean }
function eventsOf(js: unknown): Ev[] {
  const k = obj(obj(js).kinds);
  return ['nfp', 'cpi', 'fomc'].flatMap(kind => {
    const evs = arr(obj(k[kind]).events).filter(e => typeof e?.date === 'string');
    return (evs.length ? evs.map(e => ({ kind, date: e.date, et: e.et || ET_TIME[kind], verified: e.verified !== false }))
      : FALLBACK[kind].map(date => ({ kind, date, et: ET_TIME[kind], verified: false })));
  });
}

async function cmdTimes(ctx: Ctx): Promise<Reply> {
  const today = isoDay(ctx.now);
  const wd = parts(ctx.now, CAL).wd;
  const at = (et: string) => clock(zoned(today, et, NY));
  const lines = [`🕐 <b>Today · ${esc(day(ctx.now))}</b> (Calgary)`];
  if (wd === 'Sat' || wd === 'Sun') {
    lines.push('Weekend: stock markets closed.', wd === 'Sun' ? `Forex reopens ${esc(at('17:00'))} (5:00 PM New York).` : 'Forex reopens Sunday 5:00 PM New York time.');
  } else if (nyseHolidays(Number(today.slice(0, 4))).has(today)) {   // Thanksgiving, July 4th ...: no US session
    lines.push('US holiday: NYSE closed, no US data.', `${at('08:00')}–${at('12:00')} · forex / gold still trade (thin)`, `${at('17:00')} · forex day rolls over (new daily candle)`);
  } else {
    lines.push(`${at('08:30')} · US data (8:30 AM New York)`, `${at('09:30')} · NYSE opens`,
      `${at('08:00')}–${at('12:00')} · busiest window for forex, gold, indices (peak ${at('10:00')})`,
      `${at('11:00')} · London close / fix`, `${at('16:00')} · NYSE closes`, `${at('17:00')} · forex day rolls over (new daily candle)`);
  }
  const evs = eventsOf(await ctx.load('events.json')).filter(e => e.date === today);
  for (const e of evs) {
    const t = zoned(e.date, e.et, NY);
    lines.push('', `⏰ <b>${esc(KIND_NAME[e.kind])} today · ${clock(t)}</b>${e.verified ? '' : ' (date not verified)'}`);
    if (e.kind === 'fomc') lines.push(`Press conference ${clock(new Date(t.getTime() + 30 * 60000))} usually moves most.`);
    else lines.push('Big moves likely on forex, gold and US indices. Plan before it.');
  }
  if (!evs.length && wd !== 'Sat' && wd !== 'Sun') lines.push('', 'No NFP, CPI or Fed decision today (/next).');
  lines.push('', `Times follow New York, shown on the Calgary clock · ${FOOT}`);
  return { cmd: 'times', text: fit(lines) };
}

async function cmdNext(ctx: Ctx): Promise<Reply> {
  const evs = eventsOf(await ctx.load('events.json'));
  const lines = ['📅 <b>Next big US events</b> (Calgary time)', ''];
  for (const kind of ['nfp', 'cpi', 'fomc']) {
    const e = evs.filter(x => x.kind === kind).map(x => ({ ...x, t: zoned(x.date, x.et, NY) })).filter(x => x.t.getTime() > ctx.now.getTime() - 60 * 60000)
      .sort((a, b) => a.t.getTime() - b.t.getTime())[0];
    if (!e) { lines.push(`<b>${esc(KIND_NAME[kind])}</b>`, 'no date known yet', ''); continue; }
    const days = Math.round((Date.parse(`${isoDay(e.t)}T12:00:00Z`) - Date.parse(`${isoDay(ctx.now)}T12:00:00Z`)) / 86400000);
    const rel = days === 0 ? 'today' : days === 1 ? 'tomorrow' : `in ${days} days`;
    lines.push(`<b>${esc(KIND_NAME[kind])}</b>`, `${esc(day(e.t))} · ${clock(e.t)} · ${rel}${e.verified ? '' : ' · ⚠️ date not verified'}`, '');
  }
  lines.push('Dates from federalreserve.gov / bls.gov (cached by the reminders job).', FOOT);
  return { cmd: 'next', text: fit(lines) };
}

async function cmdHours(q: string, ctx: Ctx): Promise<Reply> {
  if (!q) return { cmd: 'hours', text: 'Send a symbol after it, e.g. <b>/hours XAUUSD</b> or <b>/hours NVDA</b>.' };
  const js = obj(await ctx.load('research/market_hours_by_symbol.json'));
  const rows = arr(js.symbols);
  if (!rows.length) return { cmd: 'hours', text: '⏳ <b>Market-hours study still running</b>\nThe per-symbol results are not published yet. Try again later.' };
  const k = norm(q), ks = normStock(q);
  const s = rows.find(r => String(r.s).toUpperCase() === k || String(r.s).toUpperCase() === ks || String(r.n ?? '').toUpperCase().replace(/_/g, '') === k);
  if (!s) {
    const sug = rows.map(r => String(r.s)).map(c => [lev(k, c.toUpperCase()), c] as const).filter(([d]) => d <= 2).sort((a, b) => a[0] - b[0]).slice(0, 4).map(x => x[1]);
    return { cmd: 'hours', text: `🕐 <b>${echo(q.toUpperCase())}</b> is not in the study` + (sug.length ? `\nDid you mean: ${sug.map(x => `/hours ${esc(x)}`).join(' · ')}` : '') };
  }
  const today = isoDay(ctx.now);
  const cal = (ny: string, mt: string) => (/^\d{2}:\d{2}$/.test(ny) ? clock(zoned(today, ny, NY)) : mt);
  const y = arr(s.y), w = arr(s.w), meta = obj(js.meta);
  const lines = [`🕐 <b>${esc(s.s)}</b> · best times (Calgary)`];
  arr(s.t).slice(0, 3).forEach((t, i) => {
    const a = num(t[4]), big = num(t[5]);
    lines.push(`${i + 1}. ${cal(t[1], t[0])}${t[1] ? ` (${esc(t[1])} New York)` : ''}${a != null ? ` · ${a.toFixed(1)}x normal activity` : ''}${big != null ? ` · big move ${big.toFixed(0)}% of days` : ''}`);
  });
  if (!arr(s.t).length) lines.push('No clear best time.');
  if (s.tr) lines.push(`Best times ${s.tr === 'reliable' ? 'hold up across the history' : 'are weak (they move around)'}`);
  if (w.length && w[0]) lines.push('', `Best day: ${esc(w[0])} · quietest: ${esc(w[1] ?? '')}${num(w[2]) != null ? ` · ${(w[2] as number).toFixed(2)}x` : ''}${w[5] === 'reliable' ? '' : ' (weak difference)'}`);
  const ev = (name: string, v: unknown) => { const a = arr(v); return num(a[0]) != null ? `${name} ${(a[0] as number).toFixed(1)}x a normal day` : ''; };
  const evl = [ev('NFP mornings', s.nfp), ev('Fed days', s.f1230 ?? s.f12)].filter(Boolean);
  if (evl.length) lines.push(esc(evl.join(' · ')));
  lines.push('', `Study ${esc(y[0] ?? '')} to ${esc(y[1] ?? '')}${meta.synthetic ? ' · SAMPLE DATA' : ''} · times follow New York · ${FOOT}`);
  return { cmd: 'hours', text: fit(lines), buttons: kb('Open Market hours', '/market-hours') };
}

async function cmdScan(q: string, ctx: Ctx): Promise<Reply> {
  if (q) return scanOne(q, ctx);
  if (!ctx.dispatch) return { cmd: 'scan', text: '🔒 <b>/scan needs a GitHub token (not set up yet)</b>\nThe scanners still run on their own schedule.' };
  const ok = await ctx.dispatch().catch(() => false);
  return { cmd: 'scan', text: ok ? '🔄 <b>Scan started</b>, results in ~2 min (FX first, stocks a bit later).\nThe usual Telegram alerts follow if anything is new.' : '⚠️ <b>Scan did not start</b>\nGitHub refused or is busy. Try again in a few minutes.' };
}

/** /scan SYM and [🔄 Live scan]: an on-demand scan of one symbol; the scanner itself sends the result card. */
async function scanOne(q: string, ctx: Ctx): Promise<Reply> {
  const { hit, suggest } = await resolve(q, ctx);
  if (!hit) return { cmd: 'scan', text: notFound(q, suggest).replace(/\/zones /g, '/scan ') };
  if (!ctx.scanOne) return { cmd: 'scan', text: `🔒 <b>/scan ${esc(hit.sym)} needs a GitHub token (not set up yet)</b>\nLive zones now: /zones ${esc(hit.sym)}`, toast: 'needs a GitHub token' };
  const r = await ctx.scanOne(hit.market, hit.sym).catch((): ScanResult => 'fail');
  if (r === 'limited') return { cmd: 'scan', text: `⏳ <b>On-demand scan limit reached</b> (6 an hour).\nTry again a bit later; live zones now: /zones ${esc(hit.sym)}`, toast: 'limit reached' };
  if (r === 'fail') return { cmd: 'scan', text: '⚠️ <b>Scan did not start</b>\nGitHub refused or is busy. Try again in a few minutes.', toast: 'did not start' };
  return { cmd: 'scan', text: `🔄 <b>Scanning ${esc(hit.sym)}…</b> ~1 min\nThe ${hit.market === 'fx' ? 'FX' : 'stock'} scanner sends the fresh result card here (on-demand scan, all its rules).`, toast: `scanning ${hit.sym}…` };
}

// ---- charts --------------------------------------------------------------------------------------------------------
const FX_TFS = ['MN', 'W1', 'D1', 'H4', 'H1'];
const STOCK_TFS = ['3M', 'MN', 'W1', 'D1'];
const ORDER = ['3M', 'MN', 'W1', 'D1', 'H4', 'H1', 'M15'];
export function parseTf(s: string): string | null {
  const t = (s || '').toUpperCase().replace(/[\s-]+/g, '');
  const m: Record<string, string> = { WEEKLY: 'W1', WEEK: 'W1', DAILY: 'D1', DAY: 'D1', MONTHLY: 'MN', MONTH: 'MN', HOURLY: 'H1', HOUR: 'H1', '1HR': 'H1', '1HOUR': 'H1',
    '4HR': 'H4', '4HOUR': 'H4', '4HOURS': 'H4', '4HOURLY': 'H4', QUARTERLY: '3M', QUARTER: '3M', '3MONTH': '3M', '3MONTHS': '3M', '15MIN': 'M15', '15MINS': 'M15', '15MINUTE': 'M15', '15MINUTES': 'M15', H1: 'H1', '1H': 'H1', '60': 'H1', H4: 'H4', '4H': 'H4', D1: 'D1', D: 'D1', '1D': 'D1', W1: 'W1', W: 'W1', '1W': 'W1', MN: 'MN', M: 'MN', '1M': 'MN', MN1: 'MN', '3M': '3M', Q: 'Q', M15: 'M15', '15M': 'M15', '15': 'M15' };
  return m[t] ?? null;
}
/** [📊 4 timeframes] + one button per timeframe (single large view). */
/** The single-TF views of a market (FX + 15m with live OANDA data; stocks + 1H and 15m with live Alpaca data). */
const viewTfs = (market: 'fx' | 'stock', ctx?: Ctx) => (market === 'fx' ? (ctx?.live?.fx ? [...FX_TFS, 'M15'] : FX_TFS)
  : ctx?.live?.stock ? [...STOCK_TFS, 'H4', 'H1', 'M15'] : STOCK_TFS);
/** '4 views from TF': view 'Q' + TF (e.g. 'QMN') = that TF and the 3 below it (shifted up when fewer exist). */
export const isQuad = (view: string) => view[0] === 'Q';
/** The chart views the image endpoint (index.ts ?img=SYM&tf=VIEW) renders: 'Q', a TF, or 'Q' + a TF (4 views from it). */
/** Chart decimals: the instrument's digits, but never fewer than 4 significant figures of the price (a 0.0000123 coin
 *  with 5 digits would print every level as 0.00001). */
export const chartDigits = (price: number, digits: number) => Math.min(10, Math.max(digits, 3 - Math.floor(Math.log10(price))));
export const IMG_VIEW = /^(CARD|Q|Q?(3M|MN|W1|D1|H4|H1|M15))$/;
export function quadTfs(market: 'fx' | 'stock', anchor: string, ctx?: Ctx): string[] {
  const all = ORDER.filter(t => viewTfs(market, ctx).includes(t));
  const i = all.indexOf(anchor);
  if (i < 0) return [];
  return i + 4 <= all.length ? all.slice(i, i + 4) : all.slice(Math.max(0, all.length - 4));
}
export function chartButtons(sym: string, market: 'fx' | 'stock', ctx?: Ctx): Button[][] {
  const tfs = viewTfs(market, ctx);
  return [[{ text: `📊 Chart ${sym} (4 timeframes)`, callback_data: `c:${sym}` }], tfs.map(t => ({ text: tfLabel(t), callback_data: `c:${sym}:${t}` }))];
}
function photoButtons(sym: string, market: 'fx' | 'stock', view: string, ctx: Ctx): Button[][] {
  const tfs = viewTfs(market, ctx);
  const scan = [...scanButton(sym, ctx), ...(market === 'stock' && cbOk(`h:${sym}`) ? [holdersButton(sym)] : []), ...newsButton(sym)];
  // In a 4-view chart the timeframe buttons pick the TOP timeframe of the 4; in a single view they pick the one shown.
  const quad = isQuad(view), top = quad && view.length > 1 ? view.slice(1) : '';
  return [tfs.map(t => quad
    ? { text: t === top ? `• ${tfLabel(t)}+` : `${tfLabel(t)}+`, callback_data: `c:${sym}:Q${t}` }
    : { text: t === view ? `• ${tfLabel(t)}` : tfLabel(t), callback_data: `c:${sym}:${t}` }),
    [quad ? { text: '🔳 1 view', callback_data: `c:${sym}:${top || tfs[0]}` } : { text: '🔲 4 views from here', callback_data: `c:${sym}:Q${view}` }, { text: `🔎 Zones ${sym}`, callback_data: `z:${sym}` }, { text: '⏳ Near', callback_data: 'n' }],
    ...(scan.length ? [scan] : [])];
}

/** t0 = the zone's base start (its oldest base candle, ZoneVision's box start), made = its stay-away candle. */
interface Zn { tf: string; side: 'demand' | 'supply'; prox: number; dist: number; t0?: string; made?: string }
const overlaps = (a: Zn, b: Zn) => Math.max(Math.min(a.prox, a.dist), Math.min(b.prox, b.dist)) <= Math.min(Math.max(a.prox, a.dist), Math.max(b.prox, b.dist));
const zDist = (price: number, z: Zn) => placement(price, z.prox, z.dist).p;
/** A drawable bar: every price finite and > 0 (a 0 / negative / NaN print would squash or break the chart's scale),
 *  high / low widened to hold the open and close. */
export const sane = (b: Bar): boolean => [b.o, b.h, b.l, b.c].every(v => Number.isFinite(v) && v > 0);
const fixHl = (b: Bar): Bar => ({ ...b, h: Math.max(b.h, b.o, b.c, b.l), l: Math.min(b.l, b.o, b.c, b.h) });
const toBars = (rows: unknown): Bar[] => arr(rows).filter(r => Array.isArray(r) && r.length >= 5).map(r => ({ t: String(r[0]), o: +r[1], h: +r[2], l: +r[3], c: +r[4] }))
  .filter(sane).map(fixHl);
/** Packed bars {t0: 'YYYY-MM-DD', dt: [day offsets], b: [[o, h, l, c]]} (stock shards: bars, hb.W1 / hb.MN / hb['3M']). */
export function packedBars(pb: unknown): Bar[] {
  const p = obj(pb);
  if (typeof p.t0 !== 'string') return [];
  const d0 = Date.parse(`${p.t0}T00:00:00Z`);
  if (!Number.isFinite(d0)) return [];
  return arr(p.b).filter(r => Array.isArray(r) && r.length >= 4)
    .map((r, i) => ({ t: new Date(d0 + (num(arr(p.dt)[i]) ?? i) * 86400000).toISOString().slice(0, 10), o: +r[0], h: +r[1], l: +r[2], c: +r[3] }))
    .filter(sane).map(fixHl);
}
/** Real higher-TF bars, plus the derived bars of any later (current) period they do not cover; the derived ones alone
 *  when there are no real bars. */
export function withRecent(real: Bar[], derived: Bar[], key: (t: string) => string): Bar[] {
  if (!real.length) return derived;
  const last = key(real[real.length - 1].t);
  return [...real, ...derived.filter(b => key(b.t) > last)];
}
/** A zone's base start from its stay-away candle (rows without base_start: the stock scan): the bar before the
 *  stay-away one is the leg-out, the basing candles before it (body < 50% of the range, at most RAJA.max_base) are the
 *  base, exactly as zonecore.detect finds them; the oldest one is the base start. undefined = made not in the bars. */
export function baseStartOf(bars: Bar[] | undefined, made: string | undefined, tf: string): string | undefined {
  if (!bars?.length || !made) return undefined;
  const S = new Series(bars.map(b => ({ d: b.t, o: b.o, h: b.h, l: b.l, c: b.c })), null, tf);
  let sa = -1;
  for (let i = 1; i < S.n; i++) if (S.T[i].slice(0, made.length) <= made) { sa = i; break; }   // newest bar at / before made
  if (sa < 1 || sa + 2 >= S.n) return undefined;
  const L = sa + 1;
  let k = 0;
  while (k < RAJA.max_base && L + 1 + k < S.n && S.basing(L + 1 + k)) k++;
  return S.T[L + Math.max(k, 1)];
}
const withBase = (zones: Zn[], bars: Record<string, Bar[]>): Zn[] => zones.map(z => (z.t0 ? z : { ...z, t0: baseStartOf(bars[z.tf], z.made, z.tf) }));

function zoneList(rows: unknown[], merge = false): Zn[] {
  const out: Zn[] = [], rank: number[] = [], seen = new Set<string>();
  for (const r of rows as J[]) {
    const prox = num(r?.proximal ?? r?.prox), dist = num(r?.distal ?? r?.dist);
    if (prox == null || dist == null || (r.side !== 'demand' && r.side !== 'supply') || typeof r.tf !== 'string') continue;
    const k = `${r.tf}:${r.side}:${prox}`;
    if (seen.has(k)) continue;
    seen.add(k);
    const zid = typeof r.zid === 'string' ? r.zid.split(':').slice(2).join(':') : '';
    const t0 = typeof r.base_start === 'string' && r.base_start ? r.base_start : zid || undefined;
    const z: Zn = { tf: r.tf, side: r.side, prox, dist, ...(t0 ? { t0 } : {}), ...(typeof r.made === 'string' && r.made ? { made: r.made } : {}) };
    // fresher, then stronger (score), then fewer touches
    const rk = (r.fresh === false ? 0 : 1000) + (num(r.score) ?? 0) * 10 - Math.min(9, num(r.touches) ?? 0);
    const dup = merge ? out.findIndex(o => sameArea(o, z)) : -1;
    if (dup < 0) { out.push(z); rank.push(rk); } else if (rk > rank[dup]) { out[dup] = z; rank[dup] = rk; }
  }
  return out;
}
/** Chart only: two zones of the same TF and side that cover >= 50% of the smaller one's height are drawn as one
 *  (the fresher, then higher-score, then less-touched one is kept; the scanners' lists and the alerts keep both). */
function sameArea(a: Zn, b: Zn): boolean {
  if (a.tf !== b.tf || a.side !== b.side) return false;
  const ov = Math.min(Math.max(a.prox, a.dist), Math.max(b.prox, b.dist)) - Math.max(Math.min(a.prox, a.dist), Math.min(b.prox, b.dist));
  return ov > 0 && ov >= 0.5 * Math.min(Math.abs(a.prox - a.dist), Math.abs(b.prox - b.dist));
}
/** Higher-TF bars built from daily bars whose history starts mid-period: the first, partial period dropped (a flat
 *  3M candle of a few weeks would read as a real quarter). Partial = the business day before the first daily bar falls
 *  in the same period. */
export function dropPartialHead(derived: Bar[], daily: Bar[], key: (t: string) => string): Bar[] {
  if (!derived.length || !daily.length) return derived;
  const d0 = daily[0].t.slice(0, 10), t = new Date(`${d0}T12:00:00Z`);
  do t.setUTCDate(t.getUTCDate() - 1); while (t.getUTCDay() === 0 || t.getUTCDay() === 6);
  return key(t.toISOString().slice(0, 10)) === key(d0) && key(derived[0].t) === key(d0) ? derived.slice(1) : derived;
}
/** Panels with fewer candles than this get a 'short history' note (published stocks without real higher-TF bars). */
export const SHORT_HISTORY = 12;

/** Trendline inputs of a chart: per TF whether its last bar is still forming (TFs absent = no lines), and the next
 *  higher TF whose lines each panel also draws (gold dots); pub = the scanner's published lines per TF ('tls'): passed
 *  through but not drawn (the chart draws the ZoneVision rule, zvTrend.ts, on the chart's own bars). */
export interface TlSrc { forming: Record<string, boolean>; htf: Record<string, string | null>; pub?: Record<string, unknown>; own?: boolean; market?: 'fx' | 'stock'; spread?: number }
const pubLines = (v: unknown): PubLine[] | undefined => (Array.isArray(v) ? (v as J[]).filter(t => num(t?.p) != null && num(t?.s) != null && num(t?.n) != null && typeof t?.t === 'string')
  .map(t => ({ dir: t.dir > 0 ? 1 : -1, p: t.p, s: t.s, n: t.n, t: t.t, touches: num(t.touches) ?? 0, x: !!t.x, ...(typeof t.xt === 'string' ? { xt: t.xt } : {}) })) : undefined);
/** The owner's lines the FX scan publishes for the BotViews (mt5.lines), per timeframe; null = none published. */
const ownerPub = (d: J): Record<string, unknown> | null => {
  const ls = arr(obj(d.mt5).lines);
  if (!ls.length) return null;
  const out: Record<string, unknown[]> = {};
  for (const t of ls) if (typeof t?.tf === 'string') (out[t.tf] ??= []).push(t);
  for (const t of FX_TFS) out[t] ??= [];
  return out;
};
const FX_HTF: Record<string, string | null> = { M15: 'H1', H1: 'H4', H4: 'D1', D1: 'W1', W1: 'MN', MN: '3M' };
const STOCK_HTF: Record<string, string | null> = { M15: 'H1', H1: 'H4', H4: 'D1', D1: 'W1', W1: 'MN', MN: '3M', '3M': null };
/** A stock bar built from daily bars is still forming unless its period ended with the newest daily bar. */
const periodOpen = (bars: Bar[], key: (t: string) => string, lastDay: string | undefined) =>
  !!bars.length && !!lastDay && key(bars[bars.length - 1].t) === key(lastDay) && key(nextBusinessDay(lastDay)) === key(lastDay);

/** The chart title's market-clock part (owner review: 'live · 4:40 PM' after the US close was misleading). Times on
 *  the Calgary clock with 'MT'. Stocks (New York regular session 09:30-16:00, pre-market from 04:00, after-hours to
 *  20:00): live '99.53 · live · 1:23 PM MT', 'pre-market · last …', 'after-hours · last …', otherwise (night, weekend,
 *  holiday = no session today in the live daily bars) 'closed · last 99.53 · Thu 2:00 PM MT' (the last close); the
 *  scan's data 'last close 99.53 · Thu 2:00 PM MT'. FX (crypto never closes): the week runs Sun 17:00 - Fri 17:00
 *  New York; closed = 'closed · last 1.11757 · Fri 3:00 PM MT'; the scan's data '1.11757 · scan 4:00 PM MT'. */
export function chartWhen(market: 'fx' | 'stock', now: Date, o: { px: string; live: boolean; lastDay?: string; sessionToday?: boolean; scanAt?: Date | null; crypto?: boolean }): string {
  const ny = parts(now, NY), mins = ny.h * 60 + ny.mi, wkend = ny.wd === 'Sat' || ny.wd === 'Sun';
  const nyDay = `${ny.y}-${String(ny.m).padStart(2, '0')}-${String(ny.d).padStart(2, '0')}`;
  const at = (t: Date) => {   // 'Thu 2:00 PM MT' within the last 6 days, else 'Thu Oct 22 2:00 PM MT'
    const p = parts(t, CAL), age = now.getTime() - t.getTime();
    return `${age > 6 * 86400000 ? day(t) : p.wd} ${clock(t)} MT`;
  };
  const prevWeekday = (d: string) => { let t = Date.parse(`${d}T12:00:00Z`); do t -= 86400000; while ([0, 6].includes(new Date(t).getUTCDay())); return new Date(t).toISOString().slice(0, 10); };
  if (market === 'stock') {
    if (!o.live) return o.lastDay ? `last close ${o.px} · ${at(zoned(o.lastDay, '16:00', NY))}` : o.px;
    const today = !wkend && o.sessionToday !== false;
    let closeDay = today && mins >= 16 * 60 ? nyDay : prevWeekday(nyDay);
    if (o.lastDay && o.lastDay < closeDay) closeDay = o.lastDay;
    if (today && mins >= 9 * 60 + 30 && mins < 16 * 60) return `${o.px} · live · ${clock(now)} MT`;
    if (today && mins >= 4 * 60 && mins < 9 * 60 + 30) return `pre-market · last ${o.px} · ${clock(now)} MT`;
    if (today && mins >= 16 * 60 && mins < 20 * 60) return `after-hours · last ${o.px} · ${clock(now)} MT`;
    return `closed · last ${o.px} · ${at(zoned(closeDay, '16:00', NY))}`;
  }
  const closed = !o.crypto && ((ny.wd === 'Fri' && mins >= 17 * 60) || ny.wd === 'Sat' || (ny.wd === 'Sun' && mins < 17 * 60));
  if (closed) {
    let t = Date.parse(`${nyDay}T12:00:00Z`);
    while (new Date(t).getUTCDay() !== 5) t -= 86400000;
    return `closed · last ${o.px} · ${at(zoned(new Date(t).toISOString().slice(0, 10), '17:00', NY))}`;
  }
  if (o.live) return `${o.px} · live · ${clock(now)} MT`;
  return o.scanAt ? `${o.px} · scan ${now.getTime() - o.scanAt.getTime() > 20 * 3600000 ? `${day(o.scanAt)} ` : ''}${clock(o.scanAt)} MT` : o.px;
}

/** The chart model with the display notes (chartnotes.ts): zones[i].wide (+ refine: the lower-TF zone inside a wide
 *  one), panel.nestNote, model.verdict. */
export type ZoneBand = Band & { wide: boolean; refine?: Zn | null };
export type ChartPanel = Omit<Panel, 'zones'> & { zones: ZoneBand[]; nestNote: string | null; arr?: ArrivalTf | null };
export type ChartModelX = Omit<ChartModel, 'panels'> & { panels: ChartPanel[]; verdict: string };
export interface ChartData { model: ChartModelX; v: string; market: 'fx' | 'stock'; sym: string; view: string; when: string; live?: boolean; note?: string }
const zb = (b: ZBar): Bar => fixHl({ t: b.d, o: b.o, h: b.h, l: b.l, c: b.c });
const zbs = (bs: ZBar[]): Bar[] => bs.map(zb).filter(sane);
/** Closed candles (the last 250: the trendlines' 200-bar lookback, like the scanners) + the forming one, as chart bars. */
const withForming = (closed: ZBar[], forming: ZBar | null): Bar[] => zbs([...closed.slice(-250), ...(forming ? [forming] : [])]);
/** The image version of a live chart: a new one every 30 s (Telegram caches photo URLs). */
const liveVersion = (lv: LiveView) => `L${Math.floor(lv.at / 30000)}`;

/** The arrival reading (arrival.ts) of a zone TF on the chart's bars (closed ones: a forming last bar dropped), with its
 *  higher TF (the ceiling / realignment line) and its confirmation TF; memoised per TF. Shown only when the arrival's
 *  leg-out is inside the drawn candles (`drawn` newest bars of the zone TF); null = nothing to show. Stocks: only the
 *  zone TFs (W1 / MN / 3M) get one (zones never below W1); the D1 / H4 confirmation TF is read only for the
 *  'confirm on' / 'arrival: buy' tag. T(shift) = the time of a closed bar of the zone TF. */
type ArrRead = { a: ArrivalTf; T: (shift: number) => string; I: (shift: number) => number };   // I: index into the TF's bars (oldest 0)
function arrivalReader(bars: Record<string, Bar[]>, price: number, tl?: TlSrc): (ztf: string, drawn: number) => ArrRead | null {
  const memo = new Map<string, ArrRead | null>();
  const closed = (t: string | null): ZBar[] | null => {
    if (!t || !bars[t]?.length) return null;
    const b = tl?.forming[t] ? bars[t].slice(0, -1) : bars[t];
    return b.map(r => ({ d: r.t, o: r.o, h: r.h, l: r.l, c: r.c }));
  };
  return (ztf, drawn) => {
    if (!tl?.market || (tl.market === 'stock' && !['W1', 'MN', '3M'].includes(ztf))) return null;
    if (!memo.has(ztf)) {
      let r: ArrRead | null = null;
      try {
        const own = closed(ztf);
        // the stop rule's spread floor: FX = the shard's typical spread (spread_pips x pip), stocks = 5 bps of the price
        const spread = tl.market === 'fx' ? tl.spread ?? 0 : stockSpread(price);
        if (own) r = { a: arrivalTf(own, ztf, price, tl.market === 'fx' ? (RULE.owner ? OWNER_FX : FX_PARAMS) : RULE.owner ? OWNER_STOCK : RAJA, closed(HIGHER_TF[ztf] ?? null), closed(CONFIRM_TF[ztf] ?? null), HIGHER_TF[ztf] ?? null, CONFIRM_TF[ztf] ?? null, spread), T: k => own[own.length - k]?.d ?? '', I: k => own.length - k };
      } catch (e) { console.log(JSON.stringify({ ev: 'arrival_error', tf: ztf, err: String((e as Error)?.message ?? e).slice(0, 60) })); }
      memo.set(ztf, r);
    }
    const r = memo.get(ztf) ?? null;
    return r?.a.current && r.a.current.zone.legBar <= drawn ? r : null;
  };
}
const zn = (z: ArrZone, tf: string): Zn => ({ tf, side: z.dir > 0 ? 'demand' : 'supply', prox: z.prox, dist: z.dist, t0: z.t0, made: z.made });
/** Flag a panel's bands from its zone TF's arrival reading: the arrival zone (added when the scan's list lacks it), the
 *  weak zones, the realignment area (added when missing; tag 'confirm on 15m' / '15m arrival: buy') and, on the zone
 *  TF's own panel, the opposite zones its leg-out removed (faint, crossed out, box up to the removing candle).
 *  Returns the panel's TP and SL lines (own TF only; SL = the stop rule: beyond the HTF host zone or the TF's valley). */
function decorate(bands: ZoneBand[], tls: TLine[], r: ArrRead, ztf: string, tf: string, fmt: (v: number) => string, nAll: number, nShown: number): { tp: ArrTp | null; sl: ArrTp | null } | null {
  const a = r.a, cur = a.current!, plan = a.plan!;
  const find = (z: ArrZone) => bands.find(b => !b.light && !b.removed && sameArea(b, zn(z, ztf)));
  const upsert = (z: ArrZone, extra: Partial<ZoneBand>) => {
    const b = find(z);
    if (b) Object.assign(b, extra);
    else bands.push({ ...zn(z, ztf), wide: false, light: ztf !== tf, ...extra });
  };
  upsert(cur.zone, { arrival: true, strong: cur.strong, removedN: cur.removed.length, weak: false });
  for (const w of plan.weak) { const b = find(w); if (b && !b.arrival) b.weak = true; }
  const tag = a.confirm ? `${tfLabel(a.confirm.tf)} arrival: ${plan.dir < 0 ? 'buy' : 'sell'}` : a.ltf ? `confirm on ${tfLabel(a.ltf)}` : '';
  if (plan.realign) upsert(plan.realign, { realign: true, weak: false, tag });
  if (ztf !== tf) return null;
  for (const x of cur.removed) {   // a removed zone still in the scan's list (scanned before the leg-out) is redrawn as removed
    const b = find(x);
    if (b) Object.assign(b, { removed: true, key: false, host: false, t1: r.T(x.removedBar) });
    else bands.push({ ...zn(x, ztf), wide: false, removed: true, t1: r.T(x.removedBar) });
  }
  // the line the leg-out crossed: from its older anchor to the crossing candle (dashed, '×')
  const ln = cur.line, sl = (ln.pb - ln.pa) / Math.max(1, ln.a - ln.b), i0 = nAll - nShown;
  const ka = r.I(ln.a) - i0, kc = r.I(cur.crossBar) - i0;
  if (kc > ka && kc >= 0) {
    const at = (k: number) => ln.pa + sl * (k - ka), k1 = Math.max(-0.5, ka);
    for (let i = tls.length - 1; i >= 0; i--) if (tls[i].broken && !tls[i].htf && tls[i].dir === ln.dir) tls.splice(i, 1);   // the crossed line says it
    tls.push({ tf: ztf, htf: false, dir: ln.dir, touches: 0, crossed: true, pts: [[k1, at(k1)], [kc + 0.5, at(kc + 0.5)]], kind: 'trend' });
  }
  const H = a.htf ? tfLabel(a.htf) : '';
  const dem = plan.dir > 0;
  const slTp: ArrTp = { px: plan.stop, text: `SL ${fmt(plan.stop)} · ${dem ? 'below' : 'above'} ${plan.basis === 'htf' ? `${H} ${dem ? 'demand' : 'supply'}` : `${tfLabel(ztf)} ${dem ? 'valley' : 'peak'}`}` };
  if (plan.tp == null) return { tp: null, sl: slTp };
  const why = plan.capped ? ` · ${dem ? 'below' : 'above'} ${H} line` : plan.extended ? ` · ${H} ${dem ? 'supply' : 'demand'}` : '';
  return { tp: { px: plan.tp, text: `TP ${fmt(plan.tp)}${why}${plan.rr != null ? ` · R:R ${plan.rr.toFixed(1)}` : ''}` }, sl: slTp };
}

/** Panels for the given timeframes: key zone per TF (nearest), the host of the next-lower key zone outlined, trade
 *  lines on the entry TF, higher-TF zones lighter in the single view; every zone flagged wide or not (chartnotes.isWide
 *  with the D1 ATR) and each panel's nesting note (its key zone against the next higher TF's zones; null when the
 *  panel shows another TF's zones). */
export function buildPanels(tfs: string[], bars: Record<string, Bar[]>, zones: Zn[], price: number, digits: number,
  sig: { tf: string; entry?: number; stop?: number; target?: number; kind?: string } | null, layout: 'quad' | 'single', zoneTfOf: (tf: string) => string = t => t,
  tl?: TlSrc): ChartPanel[] {
  const fmt = (v: number) => v.toFixed(digits);
  const d1 = atrPct(bars.D1 ?? []);
  const note = (z: Zn) => { const wide = isWide(z, price, d1); return wide ? { wide, refine: refineOf(z, zones, price) } : { wide }; };
  const keys = tfs.map(tf => zones.filter(z => z.tf === zoneTfOf(tf)).sort((a, b) => zDist(price, a) - zDist(price, b))[0] ?? null);
  const arrOf = arrivalReader(bars, price, tl);
  return tfs.map((tf, i) => {
    const ztf = zoneTfOf(tf);
    const own = zones.filter(z => z.tf === ztf).sort((a, b) => zDist(price, a) - zDist(price, b)).slice(0, layout === 'quad' ? 6 : 8);
    const key = keys[i], lowerKey = keys[i + 1];
    const host = lowerKey && zoneTfOf(tfs[i + 1]) !== ztf ? own.find(z => z.side === lowerKey.side && overlaps(z, lowerKey)) ?? null : null;
    const bands: ZoneBand[] = own.map(z => ({ ...z, ...note(z), key: z === key, host: z === host, light: ztf !== tf,
      label: layout === 'single' ? `${tfLabel(z.tf)} ${z.side} ${fmt(z.prox)}–${fmt(z.dist)}` : undefined }));
    if (layout === 'single') {   // the higher TF's zones for context, lighter; the one hosting this TF's key zone outlined
      const hi = ORDER[ORDER.indexOf(ztf) - 1];
      const up = hi ? zones.filter(z => z.tf === hi).sort((a, b) => zDist(price, a) - zDist(price, b)).slice(0, 4) : [];
      const h = key ? up.find(z => z.side === key.side && overlaps(z, key)) : undefined;
      bands.unshift(...up.map(z => ({ ...z, ...note(z), light: true, host: z === h, label: `${tfLabel(z.tf)} ${z.side} ${fmt(z.prox)}–${fmt(z.dist)}` })));
    }
    const ar = arrOf(ztf, layout === 'quad' ? 60 : 90), arr = ar?.a ?? null;
    const header = key ? `${ztf !== tf ? `${tfLabel(ztf)} ` : ''}${key.side} ${fmt(key.prox)}–${fmt(key.dist)} · ${zoneStatus(placement(price, key.prox, key.dist), key.side, '')}` : 'no zone in view';
    const lines = sig && sig.tf === tf ? { entry: sig.entry, stop: sig.stop, target: sig.target, kind: sig.kind } : null;
    const shown = (bars[tf] ?? []).slice(layout === 'quad' ? -60 : -90);
    const ser = (t: string): TlSeries | null => (tl && tl.forming[t] != null && bars[t]?.length ? { tf: t, bars: bars[t], forming: tl.forming[t], pub: pubLines(tl.pub?.[t]), own: !!tl.own } : null);
    const mine = ser(tf), up = tl?.htf[tf], hs = up ? ser(up) : null;
    let tls: TLine[] = [];
    try { tls = mine ? panelTrendlines(mine, shown.length, price, hs, 2) : []; } catch (e) { console.log(JSON.stringify({ ev: 'tl_error', tf, err: String((e as Error)?.message ?? e).slice(0, 60) })); }
    const dz = ar ? decorate(bands, tls, ar, ztf, tf, fmt, (bars[tf] ?? []).length, shown.length) : null;
    // the scanner's own trade lines win: the arrival SL chip only when the panel has no signal stop
    const tp = dz?.tp ?? null, sl = dz && !(lines && typeof lines.stop === 'number') ? dz.sl : null;
    const dbgZz = ZV_DEBUG.on && mine ? panelZigzag(mine, shown.length, price) : undefined;
    return { tf, header, bars: shown, zones: bands, lines, tls, dbgZz, arr, tp, sl, nestNote: ztf !== tf ? null : nestNote(key, zones),
      note: ztf !== tf ? `no ${tfLabel(tf)} zones: ${tfLabel(ztf)} zones shown` : shown.length < SHORT_HISTORY ? `short history: ${shown.length} ${tfLabel(tf)} candle${shown.length === 1 ? '' : 's'}` : undefined };
  });
}

/** Mark the panels whose last candle is still forming (drawn hollow). */
const t16 = (t: string) => (t.length >= 16 ? t.slice(0, 16) : `${t.slice(0, 10)}T00:00`);
/** The drawn bar index where a zone's box starts (ZoneVision DrawZones: t1 = the time of the oldest base candle, the box
 *  runs from there to the right edge): its own TF = that candle; a higher TF's zone = the first panel bar inside the
 *  higher-TF base candle (each panel bar belongs to the newest higher-TF bar that started at / before it, as the
 *  trendline projection does); -1 = the base is older than the first drawn bar; undefined = unknown (full width). */
export function baseIndex(t0: string | undefined, panelBars: Bar[], htfBars?: Bar[]): number | undefined {
  if (!t0 || !panelBars.length) return undefined;
  const t = t16(t0);
  if (t < t16(panelBars[0].t)) {
    // a higher-TF base candle that started before the first drawn bar but still covers it: the box starts at bar 0
    if (htfBars?.length) {
      const j = htfBars.findIndex(b => t16(b.t) === t);
      const end = j >= 0 && j + 1 < htfBars.length ? t16(htfBars[j + 1].t) : null;
      if (end && t16(panelBars[0].t) < end) return 0;
    }
    return -1;
  }
  if (htfBars?.length) {
    const ht = htfBars.map(b => t16(b.t));
    let j = -1;
    for (let i = 0; i < ht.length; i++) if (ht[i] <= t) j = i;
    if (j >= 0) {
      for (let k = 0, h = -1; k < panelBars.length; k++) {
        const pt = t16(panelBars[k].t);
        while (h + 1 < ht.length && ht[h + 1] <= pt) h++;
        if (h >= j) return k;
      }
    }
  }
  const k = panelBars.findIndex(b => t16(b.t) >= t);
  return k < 0 ? panelBars.length - 1 : k;
}
const withBaseX = <P extends { tf: string; bars: Bar[]; zones: Band[] }>(ps: P[], bars: Record<string, Bar[]>): P[] => ps.map(p => ({ ...p,
  zones: p.zones.map(z => {
    const k0 = baseIndex(z.t0, p.bars, z.tf !== p.tf ? bars[z.tf] : undefined), k1 = z.t1 ? baseIndex(z.t1, p.bars) : undefined;
    return { ...z, ...(k0 == null ? {} : { k0 }), ...(k1 == null ? {} : { k1 }) };
  }) }));
const withForming2 = <P extends { tf: string }>(ps: P[], forming: Record<string, boolean>): P[] => ps.map(p => ({ ...p, forming: !!forming[p.tf] }));
/** The chart's one-line verdict (chartnotes.verdict): the signal's TF when the scanner has one, else the lowest
 *  panel's zone TF; the trend from the lowest panel. */
export function chartVerdict(panels: ChartPanel[], zones: Zn[], price: number, digits: number, market: 'fx' | 'stock',
  sig: { tf: string; entry?: number; kind?: string } | null, zoneTfOf: (tf: string) => string = t => t): string {
  const last = panels[panels.length - 1];
  if (!last) return '';
  // zones an arrival's leg-out removed (still in a scan list made before it) are left out
  const gone = panels.flatMap(p => p.zones.filter(z => z.removed));
  zones = zones.filter(z => !gone.some(g => g.tf === z.tf && g.side === z.side && sameArea(g, z)));
  const relTf = sig && zones.some(z => z.tf === sig.tf) ? sig.tf : zoneTfOf(last.tf);
  // the image's line: compact, one line at 24 px across the image (chart.ts shrinks / clips it only past that)
  return verdict({ price, digits, market, zones, relTf, trendTf: last.tf, trendLines: last.tls ?? [], trendBars: last.bars, sig }, { px: 1280 - 32, size: 24 });
}

/** Stocks: zones never below W1 (the D1 and intraday panels show the W1 zones). */
const stockZoneTf = (t: string) => (t === 'D1' || t === 'H4' || t === 'H1' || t === 'M15' ? 'W1' : t);
const withVerdict = (m: Omit<ChartModelX, 'verdict'>, zones: Zn[], market: 'fx' | 'stock', sig: Parameters<typeof chartVerdict>[5],
  zoneTfOf?: (tf: string) => string): ChartModelX => ({ ...m, verdict: chartVerdict(m.panels, zones, m.price, m.digits, market, sig, zoneTfOf),
  arrival: chartArrival(m.panels, m.digits, market, sig?.tf ?? null) });
/** The chart's arrival line (chartnotes.arrivalLine): the signal TF's arrival when it has one, else the lowest panel's
 *  zone TF with an arrival (the most actionable); null = none on the chart. */
export function chartArrival(panels: ChartPanel[], digits: number, market: 'fx' | 'stock', sigTf: string | null): string | null {
  const withA = panels.filter(p => p.arr?.current);
  const p = withA.find(q => q.arr!.tf === sigTf) ?? withA[withA.length - 1];
  return p ? arrivalLine(p.arr!, digits, market) : null;
}

export async function chartData(q: string, view: string, ctx: Ctx): Promise<ChartData | null> {
  const { hit } = await resolve(q, ctx);
  if (!hit) return null;
  if (hit.market === 'fx') {
    const fx = obj(await ctx.load('fx/latest.json'));
    const d = obj(obj(obj(await ctx.load(`fx/d/${hit.row.k ?? hit.row.cls}.json`)).instruments)[hit.sym]);
    const lv = await liveFor(hit, ctx, digitsOf(d.digits != null ? d : hit.row));
    const price = lv?.price ?? num(d.price);
    if (price == null || !(price > 0)) return null;
    const b = obj(d.bars), bars: Record<string, Bar[]> = {};
    const forming: Record<string, boolean> = {};
    if (lv?.fx) {   // live: the closed candles + the one forming now
      for (const t of [...FX_TFS, 'M15']) { bars[t] = withForming(lv.fx.closed[t] ?? [], lv.fx.forming[t] ?? null); forming[t] = !!lv.fx.forming[t]; }
    } else {
      for (const t of ['H1', 'H4', 'D1', 'W1']) { bars[t] = toBars(b[t]); forming[t] = false; }
      const mn = toBars(b.MN);
      bars.MN = withRecent(mn, aggregate(bars.W1, monthKey), monthKey);   // real closed months + the current one
      forming.MN = bars.MN.length > mn.length;
    }
    bars['3M'] = aggregate(bars.MN, quarterKey);   // only for the MN panel's higher-TF trendlines
    const lastMn = bars.MN[bars.MN.length - 1]?.t ?? '';
    forming['3M'] = forming.MN || Number(lastMn.slice(5, 7)) % 3 !== 0;
    const digits0 = digitsOf(d.digits != null ? d : hit.row);
    // the 15m view (live only): its own zones on the 15m candles, the scanners' filters (zonecore.tfZonesOf)
    const m15 = view === 'M15' && lv?.fx?.closed.M15?.length ? tfZonesOf(lv.fx.closed.M15, 'M15', digits0, price, RULE.owner ? OWNER_FX : FX_PARAMS) : [];
    // the chart draws the owner's zones: live = computed on the live candles; the scan's data = the ones it published
    // for the BotViews (mt5.zones), else (an older shard) the scan's own list
    const pubOz = RULE.owner ? arr(obj(d.mt5).zones) : [];
    const op = RULE.owner ? ownerPub(d) : null;
    const zones = withBase(lv ? (RULE.owner ? zoneList([...lv.oz, ...m15]) : zoneList([...lv.zones, ...m15], true)) : pubOz.length ? zoneList(pubOz) : zoneList([...arr(d.zones), ...arr(d.hits)], true), bars);
    const s = fxSetups(fx).find(x => x.sym === hit.sym);
    const near = arr(d.hits).filter(h => h.section !== 'left').sort((a, z) => (num(a.pips) ?? 1e9) - (num(z.pips) ?? 1e9))[0];
    const rel = s?.tf ?? near?.tf ?? null;
    const tfs = !isQuad(view) ? [view] : view.length > 1 ? quadTfs('fx', view.slice(1), ctx) : (rel === 'H1' || rel === 'H4') && bars.H1.length ? ['W1', 'D1', 'H4', 'H1'] : ['MN', 'W1', 'D1', 'H4'];
    if (!tfs.length) return null;
    if (!tfs.every(t => FX_TFS.includes(t) || (t === 'M15' && bars.M15?.length))) return null;   // 15m: live candles only
    const digits = chartDigits(price, digitsOf(d.digits != null ? d : hit.row)), layout = isQuad(view) ? 'quad' : 'single';
    const sig = s ? { tf: s.tf, entry: num(s.entry) ?? undefined, stop: num(s.stop) ?? undefined, target: num(s.target) ?? undefined, kind: s.kind } : null;
    const t = parseUtc(fx.h1_close_utc ?? fx.generated);
    const when = chartWhen('fx', ctx.now, { px: price.toFixed(digits), live: !!lv, scanAt: t, crypto: hit.row.cls === 'crypto' || hit.row.k === 'crypto' });
    return { market: 'fx', sym: hit.sym, view, v: lv ? liveVersion(lv) : String(fx.generated ?? '').replace(/[^0-9]/g, '').slice(0, 14), when, live: !!lv, note: liveNote(hit, ctx, lv),
      model: withVerdict({ sym: hit.sym, digits, price, layout, title: `${hit.sym} · ${when}`, panels: withBaseX(withForming2(buildPanels(tfs, bars, zones, price, digits, sig, layout, t => t, { forming, htf: FX_HTF, pub: lv ? undefined : op ?? obj(d.tls), own: !lv && !!op, market: 'fx', spread: (num(d.spread_pips) ?? 0) * (num(d.pip) ?? 0) }), forming), bars) }, zones, 'fx', sig) };
  }
  const [sh, st] = [obj(await ctx.load(`scanner/t/${hit.row.k}.json`)), obj(await ctx.load('scanner/latest.json'))];
  const d = obj(obj(sh.tickers)[hit.sym]);
  const lv = await liveFor(hit, ctx, 2);
  const price = lv?.price ?? num(d.price), pb = obj(d.bars);
  if (price == null || !(price > 0) || (!pb.t0 && !lv)) return null;
  let bars: Record<string, Bar[]>, forming: Record<string, boolean>;
  if (lv?.st) {   // live: every session since 2016 + today's forming one; W1 / MN / 3M built from them; 1H from IEX
    const part = lv.st.partial ? { ...lv.st.partial, h: Math.max(lv.st.partial.h, price), l: Math.min(lv.st.partial.l, price), c: price } : null;
    const all = zbs([...lv.st.daily, ...(part ? [part] : [])]);
    bars = { D1: all, W1: dropPartialHead(aggregate(all, weekKey), all, weekKey), MN: dropPartialHead(aggregate(all, monthKey), all, monthKey), '3M': dropPartialHead(aggregate(all, quarterKey), all, quarterKey), H4: zbs(lv.st.h4 ?? []), H1: zbs(lv.st.h1), M15: zbs(lv.st.m15 ?? []) };
    const lastDay = lv.st.daily[lv.st.daily.length - 1]?.d;
    forming = { D1: !!part, H4: true, H1: true, M15: true };
    for (const [t, key] of [['W1', weekKey], ['MN', monthKey], ['3M', quarterKey]] as const) forming[t] = !!part || periodOpen(bars[t], key, lastDay);
  } else {
    const daily = packedBars(pb), hb = obj(d.hb);
    // Real higher-TF bars (hb, only for listed / signalled / watched tickers) when published; else rebuilt from D1.
    const higher = (tf: string, key: (t: string) => string) => { const real = packedBars(hb[tf]); return withRecent(real, real.length ? aggregate(daily, key) : dropPartialHead(aggregate(daily, key), daily, key), key); };
    bars = { D1: daily, W1: higher('W1', weekKey), MN: higher('MN', monthKey), '3M': higher('3M', quarterKey) };
    const lastDay = daily[daily.length - 1]?.t;
    forming = { D1: false, W1: periodOpen(bars.W1, weekKey, lastDay), MN: periodOpen(bars.MN, monthKey, lastDay), '3M': periodOpen(bars['3M'], quarterKey, lastDay) };
  }
  const tfs = view === 'Q' ? STOCK_TFS : isQuad(view) ? quadTfs('stock', view.slice(1), ctx) : [view];
  if (!tfs.length) return null;
  if (!tfs.every(t => viewTfs('stock', ctx).includes(t)) || tfs.some(t => (t === 'H4' || t === 'H1' || t === 'M15') && !bars[t]?.length)) return null;
  const s = stockSetups(st).find(x => x.symbol === hit.sym);
  const sig = s ? { tf: s.tf, entry: num(s.entry) ?? undefined, stop: num(s.stop) ?? undefined, target: num(s.target) ?? undefined, kind: s.kind } : null;
  const layout = isQuad(view) ? 'quad' : 'single';
  const lastDay = lv?.st ? (lv.st.partial?.d ?? lv.st.daily[lv.st.daily.length - 1]?.d) : d.date ? String(d.date) : undefined;
  const when = chartWhen('stock', ctx.now, { px: price.toFixed(2), live: !!lv, lastDay, sessionToday: lv?.st ? !!lv.st.partial || lastDay === isoDay(ctx.now, NY) : undefined });
  // the owner's zones on the live candles (every session since 2016); the scan's data keeps the scan's zones (its
  // shard holds too few candles to detect on)
  const zones = withBase(lv && RULE.owner ? zoneList(lv.oz) : zoneList(lv ? lv.zones : arr(d.zones), true), bars);
  return { market: 'stock', sym: hit.sym, view, v: lv ? liveVersion(lv) : String(st.generated_at ?? '').replace(/[^0-9]/g, '').slice(0, 14), when, live: !!lv, note: liveNote(hit, ctx, lv),
    model: withVerdict({ sym: hit.sym, digits: 2, price, layout, title: `${hit.sym} · ${when}`,
      panels: withBaseX(withForming2(buildPanels(tfs, bars, zones, price, 2, sig, layout, stockZoneTf, { forming, htf: STOCK_HTF, pub: lv ? undefined : obj(d.tls), market: 'stock' }), forming), bars) }, zones, 'stock', sig, stockZoneTf) };
}

async function cmdChart(q: string, tfArg: string, ctx: Ctx, mode = ''): Promise<Reply> {
  if (!q) return { cmd: 'chart', text: 'Pick one, or send a name after it, e.g. <b>/chart gold</b> (4 timeframes) or <b>/chart gold weekly</b>.', buttons: popularButtons('c') };
  const tf1 = tfArg ? parseTf(tfArg.replace(/\+$/, '')) : 'Q';
  // '/chart INTC 1M 4' or '/chart INTC 1M+' = 4 views from 1M down; 'Q<TF>' from the buttons
  const four = /\+$/.test(tfArg) || /^(4|4v|q|quad|4views)$/i.test(mode);
  const view = /^Q(3M|MN|W1|D1|H4|H1|M15)$/i.test(tfArg) ? tfArg.toUpperCase() : tf1 && four && tf1 !== 'Q' ? `Q${tf1}` : tf1;
  if (!view) return { cmd: 'chart', text: `Unknown timeframe <b>${echo(tfArg)}</b>. Use MN, W1, D1, 4H, 1H${ctx.live?.fx ? ' or 15m' : ''} (stocks: 3M, MN, W1, D1${ctx.live?.stock ? ', 4H, 1H, 15m' : ''}).` };
  const { hit, suggest } = await resolve(q, ctx);
  if (!hit) return { cmd: 'chart', text: notFound(q, suggest).replace(/\/zones /g, '/chart '), buttons: pickButtons(suggest, 'c') };
  if (!ctx.imageUrl) return { cmd: 'chart', text: 'Charts are not available right now.' };
  let cd = await chartData(hit.sym, view, ctx);
  if (!cd && view !== 'Q') {
    cd = await chartData(hit.sym, 'Q', ctx);
    // 15m exists only on live candles: say why the 4 views came instead
    if (cd && view === 'M15') cd = { ...cd, note: `15m needs live candles ${cd.note || (hit.market === 'fx' ? (ctx.live?.fx ? LIVE_DOWN : LIVE_HINT) : (ctx.live?.stock ? LIVE_DOWN : LIVE_HINT))}`.trim() };
  }
  if (!cd) return { cmd: 'chart', text: `🔎 <b>${esc(hit.sym)}</b>\nNo chart data published for ${esc(view === 'Q' ? 'it' : tfLabel(view.replace(/^Q(?=.)/, '')))} yet.` };
  const tfs = cd.model.panels.map(p => tfLabel(p.tf)).join(' ');
  const caption = `<b>${esc(cd.sym)}</b> · ${esc(isQuad(cd.view) ? `${tfs} (top-down)` : tfs)}${cd.when ? ` · ${esc(cd.when)}` : ''}\n`
    + `${cd.live ? 'zones + price live · signals from the last scan · ' : ''}${cd.market === 'fx' ? 'check levels on Pepperstone · ' : ''}${FOOT}${cd.note ? `\n${cd.note}` : ''}`;
  return withLatest(cd.sym, ctx, Promise.resolve({ cmd: 'chart', text: caption, photo: ctx.imageUrl(cd.sym, cd.view, cd.v), buttons: photoButtons(cd.sym, cd.market, cd.view, ctx) }));
}

const CB_CMDS: Record<string, string> = { n: '/near', f: '/fx', s: '/stocks', g: '/signals', t: '/times', x: '/next', h: '/help' };
/** A tapped inline button (callback_query.data): 'z:SYM' zones, 'c:SYM' 4-view chart, 'c:SYM:TF' one TF, 'f:SYM' fundamentals,
 *  'h:SYM' holders, short codes. */
export async function handleCallback(data: string, ctx: Ctx): Promise<Reply> {
  const m = /^([zcs]):([A-Za-z0-9._-]{1,20})(?::([A-Za-z0-9]{1,4}))?$/.exec(data ?? '');   // TF up to 4 chars: 'QM15'
  const nw = /^n:([A-Za-z0-9._-]{1,20})$/.exec(data ?? '');
  if (nw) return symbolNews(nw[1], ctx, FOOT);
  if (m && m[1] === 'z') return cmdZones(m[2], ctx);
  const sv = /^v:([A-Za-z0-9._-]{1,20})$/.exec(data ?? '');
  if (sv) { const { hit } = await resolve(sv[1], ctx); return hit ? cmdSummary(hit, ctx) : { cmd: 'summary', text: notFound(sv[1], []), buttons: pickButtons([]) }; }
  const hg = /^hg:(\d{1,2}|all)$/.exec(data ?? '');
  if (hg) return helpMenu(ctx.role, hg[1]);
  if (data === 'm:tfsa' || data === 'm:tfsaca') return cmdTfsa(data === 'm:tfsaca' ? 'ca' : '', ctx, true);
  if (m && m[1] === 's' && !m[3]) return scanOne(m[2], ctx);
  if (m && m[1] === 'c') return { ...(await cmdChart(m[2], m[3] ?? '', ctx)), edit: !!m[3] };
  const fd = /^f:([A-Za-z0-9._-]{1,20})$/.exec(data ?? '');
  if (fd) return cmdFund(fd[1], ctx);
  const id = /^i:([A-Za-z0-9._-]{1,20})$/.exec(data ?? '');
  if (id) return cmdInsiders(id[1], ctx);
  const hd = /^h:([A-Za-z0-9._-]{1,20})$/.exec(data ?? '');
  if (hd) return cmdHolders(hd[1], ctx);
  if (CB_CMDS[data]) return handle(CB_CMDS[data], ctx);
  const tap = parseTap(data ?? '');
  if (tap) return prefsTap(tap, ctx);
  return { cmd: 'callback?', text: HINT, buttons: welcome().buttons };
}

// ---- preferences: alerts, mutes, quiet hours, watchlist (prefs.ts) ------------------------------------------------
const NO_PREFS = '⚠️ <b>Alerts are not available right now</b>\nThe settings database did not answer. Try again in a minute.';
/** [🔕 Mute 1w] [⏰ 0.2%] under a symbol card (only with a database). */
export function prefsButtons(sym: string, ctx: Ctx): Button[][] {
  if (!ctx.prefs || !cbOk(`m:${sym}:7`) || !cbOk(`r:${sym}:0.2`)) return [];
  return [[{ text: '🔕 Mute 1w', callback_data: `m:${sym}:7` }, { text: '⏰ 0.2%', callback_data: `r:${sym}:0.2` }]];
}
interface Quote { hit: Resolved; price: number | null; digits: number; zones: Zn[] }
/** A symbol's canonical name, current price and strong zones (FX: not the 3M context zones). */
async function quote(q: string, ctx: Ctx): Promise<{ quote: Quote | null; suggest: string[] }> {
  const { hit, suggest } = await resolve(q, ctx);
  if (!hit) return { quote: null, suggest };
  if (hit.market === 'fx') {
    const d = obj(obj(obj(await ctx.load(`fx/d/${hit.row.k ?? hit.row.cls}.json`)).instruments)[hit.sym]);
    return { quote: { hit, price: num(d.price) ?? num(hit.row.px), digits: digitsOf(d.digits != null ? d : hit.row), zones: zoneList(arr(d.zones)).filter(z => z.tf !== '3M') }, suggest };
  }
  const d = obj(obj(obj(await ctx.load(`scanner/t/${hit.row.k}.json`)).tickers)[hit.sym]);
  return { quote: { hit, price: num(d.price) ?? num(hit.row.px), digits: 2, zones: zoneList(arr(d.zones)) }, suggest };
}
const fmtLevel = (v: number, q: Quote) => (q.hit.market === 'fx' ? px(v, q.digits) : stockPx(v));
const untilText = (iso: string | Date) => { const t = new Date(iso); return `${day(t)} · ${clock(t)}`; };
/** A stored level as typed: grouped thousands, no exponent ('1e-8' for a 0.00000001 coin), no float noise. */
const lvl = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v.toLocaleString('en-US', { maximumFractionDigits: 10 }) : String(v ?? ''));
function alertLine(a: Alert): string {
  if (a.kind === 'price') return `#${a.id} <b>${esc(a.sym)}</b> ${a.dir === 'above' ? '↑ above' : '↓ below'} ${esc(lvl(a.level))}`;
  if (a.kind === 'zone') return `#${a.id} <b>${esc(a.sym)}</b> · enters a strong zone`;
  return `#${a.id} <b>${esc(a.sym)}</b> · within ${esc(String(a.pct))}% of the nearest zone${a.level != null ? ` (${esc(lvl(a.level))})` : ''}`;
}

async function withPrefs(cmd: string, ctx: Ctx, f: (p: PrefsStore) => Promise<Reply>): Promise<Reply> {
  if (!ctx.prefs) return { cmd, text: NO_PREFS };
  try { return await f(ctx.prefs); } catch { return { cmd, text: NO_PREFS }; }
}
const unknownSym = (cmd: string, q: string, sug: string[]): Reply => ({ cmd, text: notFound(q, sug).replace(/\/zones /g, `/${cmd} `) });

async function cmdAlert(a1: string, a2: string, ctx: Ctx): Promise<Reply> {
  if (!a1 || !a2) return { cmd: 'alert', text: 'Send a symbol and a price, e.g. <b>/alert XAUUSD 2650</b>, or <b>/alert NVDA zone</b> (price enters any strong zone). /alerts lists them.' };
  return withPrefs('alert', ctx, async p => {
    const { quote: q, suggest } = await quote(a1, ctx);
    if (!q) return unknownSym('alert', a1, suggest);
    const cur = await p.get(ctx.now);
    if (cur.alerts.length >= MAX_ALERTS) return { cmd: 'alert', text: `You have ${cur.alerts.length} alerts, the most allowed. Delete some in /alerts first.` };
    const sym = q.hit.sym;
    if (/^zones?$/i.test(a2)) {
      const dup = cur.alerts.find(a => a.sym === sym && a.kind === 'zone');
      if (dup) return { cmd: 'alert', text: `⏰ Already set: ${alertLine(dup)}` };
      const id = await p.addAlert({ sym, kind: 'zone' });
      return { cmd: 'alert', text: [`⏰ <b>Alert #${id} set</b>`, `<b>${esc(sym)}</b>: when price enters any strong zone (any timeframe).`, `${q.zones.length} zones located now · checked on every scan · one-shot`].join('\n') };
    }
    const level = parsePrice(a2);
    if (level == null) return { cmd: 'alert', text: `<b>${echo(a2)}</b> is not a price. E.g. <b>/alert ${esc(sym)} ${q.price != null ? esc(fmtLevel(q.price, q).replace(/,/g, '')) : '1.2345'}</b> or <b>/alert ${esc(sym)} zone</b>.` };
    if (q.price == null) return { cmd: 'alert', text: `No current price published for <b>${esc(sym)}</b>, so the direction is unknown. Try again after the next scan.` };
    if (Math.abs(level - q.price) / q.price > 0.5) return { cmd: 'alert', text: `<b>${esc(fmtLevel(level, q))}</b> is more than 50% from the price (${esc(fmtLevel(q.price, q))}). Check the number.` };
    if (level === q.price) return { cmd: 'alert', text: `Price is at ${esc(fmtLevel(level, q))} already.` };
    const dir = level > q.price ? 'above' : 'below';
    const id = await p.addAlert({ sym, kind: 'price', level, dir });
    return { cmd: 'alert', text: [`⏰ <b>Alert #${id} set</b>`, `<b>${esc(sym)}</b> ${dir === 'above' ? '↑ above' : '↓ below'} ${esc(fmtLevel(level, q))}`,
      `now ${esc(fmtLevel(q.price, q))} · ${esc(shortPct(Math.abs(level - q.price) / q.price * 100))} away · checked on every scan · one-shot`].join('\n') };
  });
}

async function cmdAlerts(ctx: Ctx, edit = false): Promise<Reply> {
  return withPrefs('alerts', ctx, async p => {
    const pr: Prefs = await p.get(ctx.now);
    const lines = [`⏰ <b>Alerts · ${pr.alerts.length}</b>`];
    lines.push(...(pr.alerts.length ? pr.alerts.map(alertLine) : ['none set (/alert XAUUSD 2650, /alert NVDA zone)']));
    lines.push('', `🔕 <b>Muted · ${pr.mutes.length}</b>`);
    lines.push(...(pr.mutes.length ? pr.mutes.map(m => `<b>${esc(m.sym)}</b> until ${esc(untilText(m.until_utc))}`) : ['nothing muted (/mute EURUSD 1w)']));
    lines.push('', `🌙 <b>Quiet hours</b> · ${pr.quiet ? `${esc(pr.quiet.from)}–${esc(pr.quiet.to)} Calgary (/quiet off)` : 'off (/quiet 22:00-06:00)'}`);
    lines.push('', `👀 <b>Extra watchlist · ${pr.watch.length}</b>`, pr.watch.length ? esc(pr.watch.join(' · ')) : 'empty (/watch AUDNZD)');
    lines.push('', `The scanners check these on every run · ${FOOT}`);
    const buttons: Button[][] = [];
    const del = pr.alerts.slice(0, 20).map(a => ({ text: `🗑 #${a.id} ${a.sym}`, callback_data: `d:${a.id}` }));
    for (let i = 0; i < del.length; i += 3) buttons.push(del.slice(i, i + 3));
    const um = pr.mutes.slice(0, 6).filter(m => cbOk(`u:${m.sym}`)).map(m => ({ text: `🔔 ${m.sym}`, callback_data: `u:${m.sym}` }));
    for (let i = 0; i < um.length; i += 3) buttons.push(um.slice(i, i + 3));
    return { cmd: 'alerts', text: fit(lines), buttons, edit };
  });
}

async function cmdUnalert(a: string, ctx: Ctx): Promise<Reply> {
  const id = Number(a.replace(/^#/, ''));
  if (!a || !Number.isInteger(id) || id <= 0) return { cmd: 'unalert', text: 'Send the alert number, e.g. <b>/unalert 12</b> (numbers in /alerts).' };
  return withPrefs('unalert', ctx, async p => ({ cmd: 'unalert', text: (await p.delAlert(id)) ? `🗑 Alert #${id} deleted.` : `No open alert #${id} (/alerts).` }));
}

async function doMute(q: string, ms: number, ctx: Ctx, p: PrefsStore): Promise<Reply> {
  const { hit, suggest } = await resolve(q, ctx);
  if (!hit) return unknownSym('mute', q, suggest);
  const until = new Date(ctx.now.getTime() + ms);
  await p.mute(hit.sym, until, ctx.now);
  return { cmd: 'mute', text: `🔕 <b>${esc(hit.sym)}</b> muted until ${esc(untilText(until))} (Calgary).\nNo scanner alerts for it until then · /unmute ${esc(hit.sym)}`, toast: `${hit.sym} muted` };
}
async function cmdMute(a1: string, a2: string, ctx: Ctx): Promise<Reply> {
  if (!a1) return { cmd: 'mute', text: 'Send a symbol, e.g. <b>/mute EURUSD 1w</b> (1d by default; 12h, 3d, 2w work too).' };
  const ms = parseDuration(a2);
  if (ms == null) return { cmd: 'mute', text: `<b>${echo(a2)}</b> is not a duration. Use 1d, 1w, 12h (up to 90d).` };
  return withPrefs('mute', ctx, p => doMute(a1, ms, ctx, p));
}
async function cmdUnmute(a: string, ctx: Ctx): Promise<Reply> {
  if (!a) return { cmd: 'unmute', text: 'Send a symbol, e.g. <b>/unmute EURUSD</b>.' };
  return withPrefs('unmute', ctx, async p => {
    const { hit } = await resolve(a, ctx);
    const sym = hit?.sym ?? [...a.toUpperCase()].slice(0, 20).join('');
    return { cmd: 'unmute', text: (await p.unmute(sym)) ? `🔔 <b>${esc(sym)}</b> unmuted.` : `<b>${esc(sym)}</b> was not muted.`, toast: `${sym} unmuted` };
  });
}
/** /focus · /focus on|off · /focus EURUSD XAUUSD NAS100 (sets the markets and turns it on). */
async function cmdFocus(a: string, ctx: Ctx): Promise<Reply> {
  return withPrefs('focus', ctx, async p => {
    const cur = (await p.get(ctx.now)).focus;
    const list = (syms: string[]) => syms.map(x => `<b>${esc(x)}</b>`).join(', ');
    const planText = (syms: string[]) => `🎯 <b>Focus mode is on</b>\nMarket alerts are held back. You get two messages a day for ${list(syms)}: the evening plan and the morning check. Your own price alerts still come through.\n/focus fx adds every forex alert · /focus off brings everything back.`;
    const fxText = (syms: string[]) => `🎯 <b>Focus mode: forex only</b>\nEvery forex scanner alert is on (hourly check, arrivals, trend changes, event reminders), plus the evening plan and morning check for ${list(syms)}.\nStock, insider, big-move and news alerts stay held.\n/focus on = only the daily plan · /focus off = everything.`;
    const word = a.trim().toLowerCase();
    const syms0 = cur.syms.length ? cur.syms : [...FOCUS_DEFAULT];
    if (!word) return { cmd: 'focus', text: !cur.on ? `Focus mode is off: you get every market alert.\n<b>/focus fx</b> keeps the forex alerts and holds the rest · <b>/focus on</b> keeps only your daily plan for ${list(syms0)}.` : cur.mode === 'fx' ? fxText(syms0) : planText(syms0) };
    if (word === 'off') { await p.setFocus({ on: false, syms: cur.syms, mode: cur.mode }); return { cmd: 'focus', text: '🔔 Focus mode off. All market alerts are back: forex, stocks, insiders, big moves and news.', toast: 'Focus off' }; }
    if (word === 'on') { await p.setFocus({ on: true, syms: syms0, mode: 'plan' }); return { cmd: 'focus', text: planText(syms0), toast: 'Focus on' }; }
    if (word === 'fx' || word === 'forex') { await p.setFocus({ on: true, syms: syms0, mode: 'fx' }); return { cmd: 'focus', text: fxText(syms0), toast: 'Forex only' }; }
    const syms: string[] = [];
    for (const q of a.split(/[\s,]+/).filter(Boolean).slice(0, 8)) {
      const { hit, suggest } = await resolve(q, ctx);
      if (!hit) return unknownSym('focus', q, suggest);
      if (!syms.includes(hit.sym)) syms.push(hit.sym);
    }
    if (!syms.length) return { cmd: 'focus', text: 'Use <b>/focus on</b>, <b>/focus fx</b>, <b>/focus off</b>, or list your markets: <b>/focus EURUSD XAUUSD NAS100</b>.' };
    if (syms.length > MAX_FOCUS) return { cmd: 'focus', text: `Pick at most ${MAX_FOCUS} markets. Fewer is the point.` };
    await p.setFocus({ on: true, syms, mode: cur.on ? cur.mode : 'plan' });
    return { cmd: 'focus', text: cur.on && cur.mode === 'fx' ? fxText(syms) : planText(syms), toast: 'Focus on' };
  });
}
async function cmdQuiet(a: string, ctx: Ctx): Promise<Reply> {
  return withPrefs('quiet', ctx, async p => {
    if (!a) {
      const q = (await p.get(ctx.now)).quiet;
      return { cmd: 'quiet', text: q ? `🌙 Quiet hours ${esc(q.from)}–${esc(q.to)} Calgary. /quiet off to stop.` : '🌙 Quiet hours are off. Set them with <b>/quiet 22:00-06:00</b> (Calgary clock).' };
    }
    const q = parseQuiet(a);
    if (q === undefined) return { cmd: 'quiet', text: 'Use <b>/quiet 22:00-06:00</b> (Calgary clock) or <b>/quiet off</b>.' };
    await p.setQuiet(q);
    return { cmd: 'quiet', text: q ? `🌙 <b>Quiet hours ${esc(q.from)}–${esc(q.to)}</b> (Calgary)\nScanner alerts in that window come silently. /quiet off to stop.` : '🌙 Quiet hours off.' };
  });
}
async function cmdWatch(a: string, ctx: Ctx): Promise<Reply> {
  return withPrefs('watch', ctx, async p => {
    const cur = (await p.get(ctx.now)).watch;
    if (!a) return { cmd: 'watch', text: `👀 <b>Extra watchlist · ${cur.length}</b>\n${cur.length ? esc(cur.join(' · ')) : 'empty'}\nAdd: <b>/watch AUDNZD</b> · remove: /unwatch` };
    const { hit, suggest } = await resolve(a, ctx);
    if (!hit) return unknownSym('watch', a, suggest);
    if (cur.includes(hit.sym)) return { cmd: 'watch', text: `👀 <b>${esc(hit.sym)}</b> is on the watchlist already.` };
    if (cur.length >= MAX_WATCH) return { cmd: 'watch', text: `The extra watchlist is full (${cur.length}). /unwatch some first.` };
    await p.watch(hit.sym);
    return { cmd: 'watch', text: `👀 <b>${esc(hit.sym)}</b> added to the watchlist (${cur.length + 1}). The scanners report it like a watchlist symbol.` };
  });
}
async function cmdUnwatch(a: string, ctx: Ctx): Promise<Reply> {
  if (!a) return { cmd: 'unwatch', text: 'Send a symbol, e.g. <b>/unwatch AUDNZD</b>.' };
  return withPrefs('unwatch', ctx, async p => {
    const { hit } = await resolve(a, ctx);
    const sym = hit?.sym ?? [...a.toUpperCase()].slice(0, 20).join('');
    return { cmd: 'unwatch', text: (await p.unwatch(sym)) ? `👀 <b>${esc(sym)}</b> removed from the watchlist.` : `<b>${esc(sym)}</b> is not on the extra watchlist.` };
  });
}

/** A tapped prefs button (prefs.ts parseTap). */
async function prefsTap(t: NonNullable<ReturnType<typeof parseTap>>, ctx: Ctx): Promise<Reply> {
  if (t.op === 'mute') return withPrefs('mute', ctx, p => doMute(t.sym, t.days * 86400000, ctx, p));
  if (t.op === 'unmute') return { ...(await cmdUnmute(t.sym, ctx)), cmd: 'unmute' };
  if (t.op === 'del') {
    return withPrefs('unalert', ctx, async p => {
      const ok = await p.delAlert(t.id);
      return { ...(await cmdAlerts(ctx, true)), cmd: 'unalert', toast: ok ? `Alert #${t.id} deleted` : `Alert #${t.id} was already gone` };
    });
  }
  return withPrefs('alert', ctx, async p => {
    const { quote: q } = await quote(t.sym, ctx);
    if (!q) return { cmd: 'alert', text: notFound(t.sym, []) };
    const near = q.price != null ? q.zones.slice().sort((a, b) => zDist(q.price as number, a) - zDist(q.price as number, b))[0] : undefined;
    const cur = await p.get(ctx.now);
    const dup = cur.alerts.find(a => a.sym === q.hit.sym && a.kind === 'pct' && a.pct === t.pct);
    if (dup) return { cmd: 'alert', text: `⏰ Already set: ${alertLine(dup)}`, toast: 'Already set' };
    if (cur.alerts.length >= MAX_ALERTS) return { cmd: 'alert', text: `You have ${cur.alerts.length} alerts, the most allowed. Delete some in /alerts first.` };
    const id = await p.addAlert({ sym: q.hit.sym, kind: 'pct', pct: t.pct, ...(near ? { level: near.prox } : {}) });
    const where = near ? `nearest zone now: ${tf(near.tf)} ${near.side} ${fmtLevel(near.prox, q)}–${fmtLevel(near.dist, q)}${q.price != null ? ` (${shortPct(zDist(q.price, near))} away)` : ''}` : 'no zone located right now';
    return { cmd: 'alert', text: [`⏰ <b>Alert #${id} set</b>`, `<b>${esc(q.hit.sym)}</b>: price within ${esc(String(t.pct))}% of the nearest strong zone's proximal line.`, esc(where), 'checked on every scan · one-shot · /alerts'].join('\n'), toast: `Alert #${id} set` };
  });
}

// ---- /news (TradingView economic calendar, loaded as 'news.json' = yesterday .. +2 days; formatting in news.ts) ----
async function cmdNews(arg: string, ctx: Ctx): Promise<Reply> {
  if (arg) return symbolNews(arg, ctx, FOOT);   // /news SYM: that symbol's headlines (news.ts + headlines.ts)
  const [cal, evs, top] = await Promise.all([ctx.load('news.json'), ctx.load('events.json'), loadHeadlines(ctx, 'headlines/top')]);
  const key = eventsOf(evs).filter(e => e.verified).map(e => ({ name: KIND_NAME[e.kind], t: zoned(e.date, e.et, NY), verified: e.verified }));
  return { cmd: 'news', text: fit(withTopHeadlines(newsText(cal, key, ctx.now, FOOT), top, ctx.now)) };
}

// ---- /ask (lesson passages, BM25) ----------------------------------------------------------------------------------
let askIx: { src: unknown; ix: AskIndex | null } | null = null;
function trimQuote(t: string, n: number): string {
  const s = t.replace(/\s+/g, ' ').trim();
  if (s.length <= n) return s;
  const cut = s.slice(0, n);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(' '), n - 20))}…`;
}
async function cmdAsk(q: string, ctx: Ctx): Promise<Reply> {
  const question = q.trim().slice(0, 300);
  if (!question) return { cmd: 'ask', text: 'Ask after it, e.g. <b>/ask what is a proximal line</b>, or end any message with <b>?</b>' };
  const js = await ctx.load('ask/passages.json');
  if (!askIx || askIx.src !== js) askIx = { src: js, ix: buildIndex(js) };
  const ix = askIx.ix;
  if (!ix) return { cmd: 'ask', text: '⚠️ <b>Lessons unavailable</b>\nThe lesson passages did not load. Try again in a minute.' };
  const hits = askSearch(ix, question, 3);
  if (!hits.length) return { cmd: 'ask', text: `💬 <b>${esc(trimQuote(question, 120))}</b>\nNothing in the lessons matches those words. Try other words, the Ask page, or /help for the commands.`, buttons: kb('Open Ask', '/ask') };
  for (const qlen of [300, 230, 170, 120]) {
    const lines = [`💬 <b>${esc(trimQuote(question, 120))}</b>`, 'From the lessons, in their own words:'];
    hits.forEach((h, i) => {
      const title = h.lesson.src === 'glossary' ? 'Glossary' : `${mentorOf(h.lesson.src)} · ${h.lesson.n}. ${h.lesson.title}`;
      lines.push('', `<b>${i + 1}. ${esc(title)}</b>`, `<i>“${esc(bestQuote(h.p.t, question, qlen))}”</i>`);
    });
    lines.push('', FOOT);
    const text = lines.join('\n');
    if (text.length <= 1500 || qlen === 120) {
      return { cmd: 'ask', text: text.slice(0, 1500), buttons: hits.map(h => [{ text: `📖 Open ${h.lesson.src === 'glossary' ? 'glossary' : `${h.lesson.n}. ${trimQuote(h.lesson.title, 34)}`}`, url: `${APP}${lessonPath(h.lesson.src, h.lesson.n)}` }]) };
    }
  }
  return { cmd: 'ask', text: HINT };
}

// ---- dispatch ------------------------------------------------------------------------------------------------------
export function parseCommand(text: string): { cmd: string; arg: string; arg2: string; rest: string } | null {
  const m = /^\/([A-Za-z_]+)(?:@\w+)?(?:\s+([\s\S]*))?$/.exec(text.trim());
  if (!m) return null;
  const a = (m[2] ?? '').trim().split(/\s+/);
  return { cmd: m[1].toLowerCase(), arg: a[0] ?? '', arg2: a[1] ?? '', rest: (m[2] ?? '').trim() };
}
const SYMBOLISH = /^[A-Za-z][A-Za-z0-9.\/_:-]{0,14}$/;
const HINT = 'Sorry, I did not catch that. Type a market or company like <b>gold</b>, <b>apple</b> or <b>euro</b>, tap a button below, or send /help.';
const TRADE_Q = /\b(buy|sell|price|chart|stock|shares?|zone|area|worth|doing|going|now|today|entry|good|bullish|bearish|up|down)\b/i;

export async function handle(text: string, ctx: Ctx): Promise<Reply> {
  const t = (text ?? '').trim();
  const quick = QUICK_MAP.get(t.toLowerCase());
  const c = quick ? { cmd: quick, arg: '', arg2: '', rest: '' } : parseCommand(t);
  if (c) {
    const whole = ALIAS[c.rest.toLowerCase()], firstTwo = ALIAS[c.rest.toLowerCase().split(/\s+/).slice(0, 2).join(' ')];
    if (whole) { c.arg = whole; c.arg2 = ''; c.rest = whole; }
    else if (firstTwo && c.rest.split(/\s+/).length > 2) { const tail = c.rest.split(/\s+/).slice(2); c.arg = firstTwo; c.arg2 = tail[0] ?? ''; c.rest = [firstTwo, ...tail].join(' '); }
    else if (ALIAS[c.arg.toLowerCase()]) c.arg = ALIAS[c.arg.toLowerCase()];
    const tfw = /^(\d+)\s*(h|hr|hrs|hour|hours|min|mins|minute|minutes)$/i.exec(c.rest.split(/\s+/).slice(1, 3).join(' '));   // '/chart gold 4 hour'
    if (tfw) c.arg2 = /^m/i.test(tfw[2]) ? `${tfw[1]}MIN` : `${tfw[1]}H`;
    switch (c.cmd) {
      case 'health': case 'status': return { cmd: 'health', text: ctx.health ? await ctx.health() : '🩺 Health status needs the database (Supabase secrets of the bot).' };
      case 'start': return { ...welcome(), cmd: 'start', buttons: undefined, keyboard: true, text: welcome().text.replace('Or tap below.', 'Or tap a button at the bottom.') };
      case 'help': case 'menu': return helpMenu(ctx.role);
      case 'guide': case 'howto': return cmdGuide(ctx.role);
      case 'learn': case 'learned': return cmdLearn(ctx);
      case 'c': case 'chart': return cmdChart(c.arg, c.arg2, ctx, c.rest.split(/\s+/)[2] ?? '');
      case 'ask': return cmdAsk(c.rest, ctx);
      case 'news': return cmdNews(c.arg, ctx);
      case 'fx': return cmdFx(ctx);
      case 'stocks': return cmdStocks(ctx);
      case 'sig': case 'signals': return cmdSignals(ctx);
      case 'near': return cmdNear(ctx);
      case 'tfsa': return cmdTfsa(c.arg, ctx);
      case 'areas': case 'realign': return cmdAreas(ctx);
      case 'turns': case 'turn': return cmdTurns(ctx);
      case 'z': case 'zones': case 'zone': return cmdZones(c.arg, ctx);
      case 'times': return cmdTimes(ctx);
      case 'next': return cmdNext(ctx);
      case 'hours': return cmdHours(c.arg, ctx);
      case 'f': case 'fund': case 'fundamentals': return cmdFund(c.arg, ctx);
      case 'scan': return cmdScan(c.arg, ctx);
      case 'i': case 'insiders': case 'insider': return cmdInsiders(c.arg, ctx);
      case 'holders': case 'holder': return cmdHolders(c.arg, ctx);
      case 'took': return { cmd: 'took', text: 'Use: <code>/took EURUSD buy 1.0850 sl 1.0820 tp 1.0910</code>' };   // index.ts routes it to journal.ts first
      case 'alert': return cmdAlert(c.arg, c.arg2, ctx);
      case 'alerts': return cmdAlerts(ctx);
      case 'unalert': case 'delalert': return cmdUnalert(c.arg, ctx);
      case 'mute': return cmdMute(c.arg, c.arg2, ctx);
      case 'unmute': return cmdUnmute(c.arg, ctx);
      case 'quiet': return cmdQuiet(c.rest, ctx);
      case 'focus': return cmdFocus(c.rest, ctx);
      case 'watch': return cmdWatch(c.arg, ctx);
      case 'unwatch': return cmdUnwatch(c.arg, ctx);
      case 'markets': return { cmd: 'markets', text: '📬 <b>/markets</b> is for the people you share the bot with (/adduser): they pick which markets\' automatic messages they get. You get everything.' };   // guests: guests.ts
      default: return { cmd: 'unknown', text: HINT, buttons: welcome().buttons };
    }
  }
  // plain words (owner UX study 2026-11-03): greetings get the welcome menu; 'gold', 'apple stock', 'should I buy tesla',
  // 'is nvda a buy?' find the market (understand.ts); a lesson question ('what is a proximal line?') goes to /ask
  if (GREETING.test(t)) return welcome(THANKS.test(t));
  const question = t.endsWith('?') && t.length > 3;
  const single = SYMBOLISH.test(t);
  const cands = candidates(t);
  if (single && !GREETING.test(t) && (t === t.toUpperCase() || !cands.length) && !cands.includes(t.toUpperCase()) && /[A-Z]/.test(t)) cands.unshift(t.toUpperCase());   // a typed ticker 'A', 'IT'
  if (!cands.length && /\b(what|which|anything|any)\b.*\b(buy|trade|invest|good)\b/i.test(t)) return cmdSignals(ctx);   // 'what should I buy today'
  if (!question || TRADE_Q.test(t)) {
    for (const q of cands) {
      const { hit } = await resolve(q, ctx, single);       // live lookup only for a single word (a typed ticker)
      if (hit) return cmdSummary(hit, ctx);
    }
  }
  if (question) return cmdAsk(t, ctx);
  if (single && cands.length) {
    const { suggest } = await resolve(t, ctx, false);
    if (suggest.length) return { cmd: 'symbol?', text: notFound(t, suggest), buttons: pickButtons(suggest) };
  }
  return { cmd: 'text', text: HINT, buttons: welcome().buttons };
}
