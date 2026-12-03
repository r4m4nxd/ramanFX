// Every downloadable trading tool in public/tools, grouped by platform for the /tools page.
// Versions are read from each file's header (#property version / the Pine indicator title); keep them in step when a file
// is updated. manifest.test.ts fails if a file in public/tools is missing here or a listed file does not exist.

export type Platform = 'mt5' | 'mt4' | 'tv';
export type ToolFile = { file: string; note?: string };
export type PresetGroup = { title: string; note?: string; files: ToolFile[]; collapsed?: boolean };
export type Tool = {
  id: string;
  platform: Platform;
  name: string;
  version: string;
  kind: 'Indicator' | 'Expert Advisor' | 'Script' | 'Strategy';
  purpose: string;
  /** Files that must sit together (same folder) for it to compile / run. */
  files: ToolFile[];
  install: string[];
  presets?: PresetGroup[];
  /** Contextual guide in the app, if any. */
  guide?: { to: string; label: string };
  demoOnly?: boolean;
};

export const PLATFORMS: { value: Platform; label: string }[] = [
  { value: 'mt5', label: 'MT5' },
  { value: 'mt4', label: 'MT4' },
  { value: 'tv', label: 'TradingView' },
];

const mt5Compile = 'Open the .mq5 in MetaEditor (F4) and press F7: it must say 0 errors. Then Navigator → Refresh.';
const mt4Compile = 'Open it in MetaEditor (F4) and press F7: it must say 0 errors. Then Navigator → Refresh.';
const pineSteps = (name: string, preset = true) => [
  'Tap Copy code (or View → Copy).',
  'TradingView: Pine Editor → Open → New blank indicator → select all, paste → Save.',
  'Add to chart.',
  ...(preset ? [`Settings → Inputs: set Preset = Raja (or Custom to use every input as set). Use the same preset in every ${name} script.`] : []),
];

export const TOOLS: Tool[] = [
  // ─── MT5 ────────────────────────────────────────────────────────────
  {
    id: 'botview5', platform: 'mt5', name: 'BotView', version: '1.06', kind: 'Expert Advisor',
    purpose: 'Draws on MT5 exactly what the Telegram bot draws: its zones (this timeframe + the next higher one) and its live trend lines, from the bot\'s hourly scan on Pepperstone prices. Nothing is computed on the chart, so it always matches the bot. 1.06: broken trend lines stay on the chart, dotted. 1.05: the trend lines of every bigger timeframe on the chart (green up, red down). 1.04: the owner\'s zones (the whole pause before the move, ended by a wick through the far edge) and an option to hide the small zones that removed nothing. 1.03: the same picture as the TradingView BotView 1.1 (nearest live zones, ARRIVAL zones marked, structure trend lines, the line of the timeframe below when a timeframe has none).',
    files: [{ file: 'RamanFX_BotView.mq5' }],
    install: [
      'MT5: File → Open Data Folder → MQL5 → Experts (an Expert Advisor: only EAs may download; it never trades).',
      'Put RamanFX_BotView.mq5 there.',
      mt5Compile,
      'Tools → Options → Expert Advisors → tick "Allow WebRequest for listed URL" and add https://raw.githubusercontent.com.',
      'Drag it onto a chart (one EA per chart). Symbols: the bot\'s watchlist and Pepperstone forex.',
    ],
  },
  {
    id: 'zv5', platform: 'mt5', name: 'ZoneVision', version: '2.22', kind: 'Indicator',
    purpose: '2.22: MY RULES (input \'My rules\', on by default) - the same zones and trend lines as BotView: a zone is the whole pause before the move and is broken by a wick; trend lines join two real pivots read off the closes and stay until a candle closes beyond them. Switch it off for the 2.21 structure-model lines and zone filter. 2.16 - 2.21: the structure model (STRUCTURE / DIRECTION lines, realignment target), Panels and Dots buttons. Draws the zones, trendlines, Direction box and mentor grades exactly as the ZoneBot sees them. 2.15: the owner\'s teaching - trend lines between REAL pivots (ends of real corrections), red dashed momentum lines, impulse / correction per TF; 2.14: trend lines: owner\'s structure method; ARRIVAL zones with weak zones, realignment area, stop rule, TP / ceiling and lower-TF confirmation + alerts, the same engine as the Telegram bot. Never trades.',
    files: [{ file: 'RamanFX_ZoneVision.mq5' }, { file: 'RFX_ZoneCore.mqh', note: 'shared core, same folder' }],
    install: [
      'MT5: File → Open Data Folder → MQL5 → Indicators.',
      'Put RamanFX_ZoneVision.mq5 and RFX_ZoneCore.mqh in that same folder.',
      mt5Compile,
      'Drag it onto a chart → Inputs → Load → pick a template (Raja first).',
      'Updating to 2.22: copy BOTH files again (the core changed), compile, re-attach. ZoneBot 1.67 uses the same core file.',
      "2.15: the owner's teaching (Train page marks): REAL pivots = the end of a real correction (back ~38-50% of the impulse or to the base that started it; dots on the chart), trend lines between them (the extreme is pivot 1 unless an impulse leaves it; kept until a close beyond it, re-anchored while the structure continues), red dashed MOMENTUM line out of an impulse, and a bottom-left STRUCTURE line: impulse / correction per TF top-down with where correction trades end. Inputs InpRealLines / InpRealPivots / InpRealPhase / InpRealRC (off = the 2.14 lines).",
      "2.14: trend lines: owner's structure method (the top is not a pivot; first lower high after it -> tangent over the later lower highs, clean anchors; kept until a candle closes beyond it, then faint up to the break).",
    ],
    presets: [
      {
        title: 'Templates per mentor', note: 'Indicator Inputs tab → Load.',
        files: [
          { file: 'ZV_Template_Raja.set', note: 'Raja v2.1: curve, realignment, WOW targets' },
          { file: 'ZV_Template_Kevin.set', note: 'Kevin: top-down table, trendlines decide bias' },
          { file: 'ZV_Template_Seiden.set', note: 'Sam Seiden: odds enhancers, 3:1 profit margin' },
          { file: 'ZV_Template_Baker.set', note: 'Kevin Baker: candle zones, deep entry' },
          { file: 'ZV_Template_Global.set', note: 'All four merged by your weights' },
        ],
      },
    ],
    guide: { to: '/bot-guide?t=vision', label: 'ZoneVision guide' },
  },
  {
    id: 'bot5', platform: 'mt5', name: 'ZoneBot', version: '1.67', kind: 'Expert Advisor', demoOnly: true,
    purpose: "1.67: zones by MY RULES (input InpOwnerZones, on by default; the whole pause before the move, broken by a wick). The presets were tested with the older zones: switch it off to reproduce those tests. Expert Advisor built from your mentor's rules: fresh zones with the HTF trend, 1% risk, always a stop. Needs a hedging account for the hedging presets.",
    files: [{ file: 'RamanFX_ZoneBot.mq5' }, { file: 'RFX_ZoneCore.mqh', note: 'shared core, same folder' }],
    install: [
      'MT5: File → Open Data Folder → MQL5 → Experts.',
      'Put RamanFX_ZoneBot.mq5 and RFX_ZoneCore.mqh in that same folder.',
      mt5Compile,
      'Drag it onto one chart, allow Algo Trading, Inputs → Load a preset. Demo account only.',
      "1.66: trend lines: owner's structure method in the shared arrival engine (copy RFX_ZoneCore.mqh too).",
      '1.65: optional arrival entries (Arrival zone limit / Realignment + LTF confirmation, the bot\'s stop rule), off by default; the two Arrival presets test them on demo.',
    ],
    presets: [
      {
        title: 'Presets', note: 'EA Inputs tab → Load.',
        files: [
          { file: 'MT5_ZoneBot_KevinBest.set', note: 'Kevin best: M15 / H1 / H4, grade A' },
          { file: 'MT5_ZoneBot_Zones3R.set', note: 'Every zone ZoneVision draws, 1:3' },
          { file: 'MT5_ZoneBot_TopDown.set', note: 'Top-down variant of Zones 3R' },
          { file: 'MT5_ZoneBot_Breakout.set', note: "Kevin's stop order beyond the opposing zone" },
          { file: 'MT5_ZoneBot_Impulse.set', note: 'Market order after an impulse candle' },
        ],
      },
      {
        title: 'Arrival presets (demo)', note: 'Owner arrival rules, only the arrival entries trade.',
        files: [
          { file: 'MT5_ZoneBot_ArrivalLimit.set', note: 'Arrival zone limit, H1 / H4 / D1' },
          { file: 'MT5_ZoneBot_ArrivalRealign.set', note: 'Realignment + LTF confirmation, H4 / D1 / W1' },
        ],
      },
      {
        title: 'More presets', note: 'Strategy Tester A/B runs.', collapsed: true,
        files: [
          { file: 'MT5_ZoneBot_Test_A_Baseline.set', note: 'Baseline' },
          { file: 'MT5_ZoneBot_Test_B_ZVzones_A.set', note: 'ZoneVision zones, grade A' },
          { file: 'MT5_ZoneBot_Test_C_ZVzones_A_Direction.set', note: 'B + Direction filter' },
          { file: 'MT5_ZoneBot_Test_D_A_plus_WeeklyTrend.set', note: 'A + weekly trend' },
          { file: 'MT5_ZoneBot_Test_E_A_plus_DailyTrend.set', note: 'A + daily trend' },
        ],
      },
    ],
    guide: { to: '/bot-guide', label: 'Bot guide' },
  },
  {
    id: 'chanmid5', platform: 'mt5', name: 'ChannelMid', version: '1.01', kind: 'Indicator',
    purpose: 'Adds a dotted 50% line inside every channel you draw with the MT5 Equidistant Channel tool, and keeps it in place when you move, stretch or delete the channel. Display only.',
    files: [{ file: 'RamanFX_ChannelMid.mq5' }],
    install: ['MT5: File → Open Data Folder → MQL5 → Indicators.', 'Put RamanFX_ChannelMid.mq5 there.', mt5Compile, 'Drag it onto a chart, then draw a channel.'],
  },
  {
    id: 'drawreader5', platform: 'mt5', name: 'DrawReader', version: '1.02', kind: 'Indicator',
    purpose: 'You draw the zones (rectangles) and trend lines; it measures each one and writes a short note next to it (edges on wick or body, base, pattern, tests, breaks, candles cut, touches) and saves your drawings and the candles as CSV files.',
    files: [{ file: 'RamanFX_DrawReader.mq5' }],
    install: ['MT5: File → Open Data Folder → MQL5 → Indicators.', 'Put RamanFX_DrawReader.mq5 there.', mt5Compile, 'Drag it onto a chart and draw.'],
  },
  {
    id: 'exc5', platform: 'mt5', name: 'Excursions', version: '2.00', kind: 'Script',
    purpose: 'Exact MAE / MFE for every closed position, the opening stop, how it closed and R-level touches. Import the CSV into the MAE / MFE lab.',
    files: [{ file: 'RamanFX_Excursions.mq5' }],
    install: [
      'MT5: File → Open Data Folder → MQL5 → Scripts. Put the file there.',
      mt5Compile,
      'Drag it onto any chart → OK. It saves RamanFX_Excursions.csv in MQL5\\Files.',
      'Here: Import → drop the CSV.',
    ],
    guide: { to: '/exits', label: 'MAE / MFE lab' },
  },
  {
    id: 'charts5', platform: 'mt5', name: 'Charts', version: '1.10', kind: 'Script',
    purpose: "Exports your broker's candles around every closed position so each trade replays on a real chart.",
    files: [{ file: 'RamanFX_Charts.mq5' }],
    install: [
      'MT5: File → Open Data Folder → MQL5 → Scripts. Put the file there.',
      mt5Compile,
      'Drag it onto any chart → OK. It saves a CSV in MQL5\\Files.',
      'Here: Import → drop the CSV.',
    ],
    guide: { to: '/guide#charts', label: 'How to' },
  },

  // ─── MT4 ────────────────────────────────────────────────────────────
  {
    id: 'zv4', platform: 'mt4', name: 'ZoneVision', version: '2.01', kind: 'Indicator',
    purpose: 'The v1 indicator: zones with their 4 parts labelled, trendlines, HTF zones and the trade the bot would take. 2.00: the owner trend-line rule and the ARRIVAL zones (weak zones, realignment, stop rule, lower-TF confirmation) + alerts, as MT5 2.13. 2.01: trend lines: owner\'s structure method (as MT5 2.14).',
    files: [{ file: 'RamanFX_ZoneVision.mq4' }],
    install: [
      'MT4: File → Open Data Folder → MQL4 → Indicators. Put the file there.',
      mt4Compile,
      'Drag it onto a chart.',
    ],
    guide: { to: '/bot-guide?t=vision', label: 'ZoneVision guide' },
  },
  {
    id: 'bot4', platform: 'mt4', name: 'ZoneBot', version: '1.64', kind: 'Expert Advisor', demoOnly: true,
    purpose: "Expert Advisor built from your mentor's rules. Logs every setup and a replay of every take-profit and break-even variant.",
    files: [{ file: 'RamanFX_ZoneBot.mq4' }],
    install: [
      'MT4: File → Open Data Folder → MQL4 → Experts. Put the file there.',
      mt4Compile,
      'Drag it onto one chart, tick "Allow live trading", Inputs → Load a preset. Demo account only.',
      'Updating: overwrite, compile, then remove the bot and drag it on again so new defaults load.',
      "1.64: trend lines: owner's structure method in the arrival engine.",
    ],
    presets: [
      {
        title: 'Presets', note: 'EA Inputs tab → Load.',
        files: [
          { file: 'RamanFX_ZoneBot_KevinBest.set', note: 'Kevin best' },
          { file: 'RamanFX_ZoneBot_Zones3R.set', note: 'Every zone, 1:3' },
          { file: 'RamanFX_ZoneBot_TopDown.set', note: 'Top-down' },
          { file: 'RamanFX_ZoneBot_Breakout.set', note: 'Breakout stop order' },
          { file: 'RamanFX_ZoneBot_Impulse.set', note: 'Impulse candle' },
        ],
      },
      {
        title: 'Arrival presets (demo)', note: '1.63: owner arrival rules, only the arrival entries trade.',
        files: [
          { file: 'RamanFX_ZoneBot_ArrivalLimit.set', note: 'Arrival zone limit, H1 / H4 / D1' },
          { file: 'RamanFX_ZoneBot_ArrivalRealign.set', note: 'Realignment + LTF confirmation, H4 / D1 / W1' },
        ],
      },
    ],
    guide: { to: '/bot-guide', label: 'Bot guide' },
  },
  {
    id: 'exc4', platform: 'mt4', name: 'Excursions', version: '2.00', kind: 'Script',
    purpose: 'MAE / MFE, how each trade closed and R-level touches (MT4 does not store the opening stop).',
    files: [{ file: 'RamanFX_Excursions.mq4' }],
    install: [
      'MT4: File → Open Data Folder → MQL4 → Scripts. Put the file there.',
      mt4Compile,
      'Drag it onto any chart → OK. It saves a CSV in MQL4\\Files.',
      'Here: Import → drop the CSV.',
    ],
    guide: { to: '/exits', label: 'MAE / MFE lab' },
  },
  {
    id: 'charts4', platform: 'mt4', name: 'Charts', version: '1.10', kind: 'Script',
    purpose: "Your broker's candles around every closed trade, so each trade replays on a real chart.",
    files: [{ file: 'RamanFX_Charts.mq4' }],
    install: [
      'MT4: File → Open Data Folder → MQL4 → Scripts. Put the file there.',
      mt4Compile,
      'Drag it onto any chart → OK. It saves a CSV in MQL4\\Files.',
      'Here: Import → drop the CSV.',
    ],
    guide: { to: '/guide#charts', label: 'How to' },
  },

  // ─── TradingView ────────────────────────────────────────────────────
  {
    id: 'zvtv', platform: 'tv', name: 'ZoneVision', version: '2.15', kind: 'Indicator',
    purpose: '2.15: MY RULES - the same zones and trend lines as BotView (a zone is the whole pause before the move, broken by a wick; trend lines join two real pivots read off the closes). They replace the older zone and line rules here: TradingView limits a script\'s size, both did not fit. Port of the MT5 ZoneVision: same zones, trendlines (2.14: trend lines: owner\'s structure method), HTF trend, mentor lenses, potential trades and alerts. ARRIVAL zones: add ZoneVision Arrival.',
    files: [{ file: 'RamanFX_ZoneVision.pine' }],
    install: pineSteps('ZoneVision'),
    guide: { to: '/bot-guide?t=vision', label: 'ZoneVision guide' },
  },
  {
    id: 'zvdirtv', platform: 'tv', name: 'ZoneVision Direction', version: '2.15', kind: 'Indicator',
    purpose: '2.15: reads the zones and trend lines by MY RULES (input \'My rules\', on by default), as ZoneVision 2.15. Companion of ZoneVision: the top-down Direction box, Raja curve 25 / 50 / 75, the WOW ladder and Direction alerts.',
    files: [{ file: 'RamanFX_ZoneVision_Direction.pine' }],
    install: pineSteps('ZoneVision'),
  },
  {
    id: 'zvarrtv', platform: 'tv', name: 'ZoneVision Arrival', version: '2.14', kind: 'Indicator',
    purpose: "Companion of ZoneVision: the owner ARRIVAL rules (the Telegram bot's engine) - arrival zone, the zones it removed (X), weak zones, realignment area, stop rule, TP / ceiling, lower-TF confirmation, momentum line, 3 alert conditions.",
    files: [{ file: 'RamanFX_ZoneVision_Arrival.pine' }],
    install: [
      ...pineSteps('ZoneVision', false),
      'With RamanFX ZoneVision on the same chart, switch this one\'s trend lines off (Inputs: This TF\'s two trend lines) - ZoneVision draws them.',
      'Alerts: Create alert → Condition ZV Arrival → Any alert() function call (or one of its 3 conditions).',
    ],
    guide: { to: '/bot-guide?t=vision', label: 'ZoneVision guide' },
  },
  {
    id: 'botviewtv', platform: 'tv', name: 'BotView', version: '1.9', kind: 'Indicator',
    purpose: "1.9: the zone and trend-line engine is checked candle by candle against the bot; trend lines follow the bot's current rule (double tops handled, a close a hair beyond a line is a touch). The MT5 BotView for TradingView: the bot's own zones and trend lines, computed on the chart with the bot's engine. Nearest zones each side (fresh / tested), the next higher timeframe's nearest zone and lines, the ARRIVAL zone marked, one alert for a new arrival. 1.8: broken trend lines stay on the chart, dotted. 1.7: the trend lines of the two bigger timeframes on every chart. 1.5: the owner's zones (the whole pause before the move, ended by a wick) with an option to hide the small ones that removed nothing. 1.4: trend lines by the owner's line-chart rule (the bot's own) - the top is never a pivot, the line joins the first lower peak and the next lower real one and is kept until a candle closes beyond it; one lower peak only = the red momentum line.",
    files: [{ file: 'RamanFX_BotView.pine' }],
    install: [
      ...pineSteps('BotView', false),
      'Use a Pepperstone chart for the same candles as the bot.',
      'Alert: Create alert → Condition BotView → Any alert() function call.',
    ],
  },
  {
    id: 'pivottesttv', platform: 'tv', name: 'Pivot Test', version: '0.1', kind: 'Indicator',
    purpose: 'TEST of the new trend-line rule, to check by eye: a real peak / valley is the extreme of a return into a strong zone (one that removed an opposite zone) that then made a new low / high; the line joins two of them without cutting candles.',
    files: [{ file: 'RamanFX_PivotTest.pine' }],
    install: pineSteps('Pivot Test', false),
  },
  {
    id: 'stratv', platform: 'tv', name: 'Zone Strategy', version: '1.2', kind: 'Strategy',
    purpose: 'Automatic backtest of the ZoneVision / ZoneBot zone rules in the Strategy Tester (no trendline checks). 1.1: optional Entry mode Arrival zone limit / Realignment + LTF confirmation (the bot\'s arrival engine and stop rule), off by default. 1.2: trend lines: owner\'s structure method.',
    files: [{ file: 'RamanFX_ZoneStrategy.pine' }],
    install: [
      'Tap Copy code (or View → Copy).',
      'TradingView: Pine Editor → Open → New strategy → select all, paste → Save.',
      'Add to chart, then open the Strategy Tester tab.',
    ],
  },
];

/** In-app tools (not downloads). */
export const IN_APP: { to: string; label: string; hint: string }[] = [
  { to: '/calculator', label: 'Calculator', hint: 'Lot size, pip value, R:R' },
  { to: '/risk', label: 'Risk rules', hint: 'Daily loss and trade limits' },
  { to: '/exits', label: 'MAE / MFE lab', hint: 'Import the Excursions CSV' },
  { to: '/practice', label: 'Sandbox', hint: 'Blind chart tests and drills' },
  { to: '/scanner', label: 'Stock scanner', hint: 'Daily S&P 500 zone scan (Raja rules), also sent to Telegram' },
];

export const toolUrl = (file: string) => `/tools/${file}`;
export const isPine = (file: string) => file.endsWith('.pine');
export const allToolFiles = () => [...new Set(TOOLS.flatMap(t => [...t.files, ...(t.presets ?? []).flatMap(p => p.files)].map(f => f.file)))];
