'use client';

import { canStartHandoffAsk, canApplyHydratedThread, pendingDetailAskQuestion } from '@/lib/detail-ask-state';
import { ASK_STOPPED_LINE, dropBlankInFlightTurn, isTransientAskError } from '@/lib/detail-ask-stop';
import { requestAssistantTurn, FEEDBACK_REVIEW_LINE, assistantTurnFailureMessage } from '@/lib/assistant-turn';
import { requestFeedbackDraft, subscribeFeedbackState, isFeedbackDrawerOpen } from '@/lib/feedback-draft-client';
import { Fragment, useEffect, useLayoutEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react';
import { amount, anomaliesConclusion, attributionConclusion, buildPeriodCompare, comparableHistory, sequentialHistory, filingType, format, historyConclusion, keyFindings, labels, metricNames, metricYoyDetail, moduleForQuestion, peersConclusion, period, periodKey, pickCanonicalReports, priorYear, profitBridge, resolveMetricPrior, sourceRange, suggestClosestReport, unitOf, value, type Citation, type HeadlineMetric, type MetricName, type PeriodCompareCell, type Report } from '@/lib/detail-model';
import { describeYoy, resolveYoy, yoyTone } from '@/lib/crawl-display';
import { buildMetricRelationships } from '@/lib/metric-relationships';
import MetricLinkage from './metric-linkage';
import { verdictTone, type ReportVerdict } from '@/lib/report-verdict';
import { requestReportVerdict } from '@/lib/request-report-verdict';
import { parsePeriodHints, reportMatchesPeriod } from '@/lib/home-search';
import { assembleFocusPrompt, displayFocusPrompt, focusAttachNote, mergeLiveSelectionFocus, readSourceSelection, FOCUS_MAX_ITEMS, FOCUS_QUOTE_MAX, type FocusItem, type FocusKind } from '@/lib/focus-prompt';
import { citeFilingLabel, citeHoverText, embedAttributionPageCites, filingPageHref, matchAnswerCitation, parseFilingHref, tokenizeAnswerCites, uniqueAnswerSources, uniqueCitationsByPage } from '@/lib/answer-cite';
import { copyAndDownloadAnswerExport } from '@/lib/answer-export';
import { placeCiteTip } from '@/lib/cite-tip';
import { type PdfPageLabel } from '@/lib/pdf-pages';
import { readContractJson } from '@/contracts/common';
import { parseReportListResponse } from '@/contracts/reports';
import {
  parseConversationDetailResponse,
  parseConversationListResponse,
  parseCreateConversationResponse,
} from '@/contracts/conversations';
import type { ChatStreamEvent } from '@/contracts/chat';
import AnswerMarkdown from './answer-markdown';
import { AnswerFeedback, type AnswerFeedbackPayload } from './answer-feedback';
import PdfEvidence from './pdf-evidence';
import { Icon } from './ui-icons';
import { clientUuid } from '@/lib/client-uuid';
import { guestAiBlocked, handleQuotaFailure, openAccountDialog, refreshAccount, requestLoginForRestricted } from '@/lib/account-client';
import { ensureGuestCookie } from '@/lib/guest-session-client';
import { reflectReaderMemory } from '@/lib/reader-memory-client';
import { CONVERSATION_DELETED_EVENT, MEMORY_CLEARED_EVENT, readReaderPrefs, readerChatFields } from '@/lib/reader-prefs-client';
import {
  clampAttributionTitle,
  expandAttributionModulePool,
  industryAttributionModules,
  selectDisplayAttributionModules,
} from '@/lib/industry-skills-ui';
import { isCanonicalPeriod } from '@/lib/ingest-period';
import { reportIsParsed, reportNeedsDownload, reportNeedsParse, reportParseInFlight } from '@/lib/detail-auto';
import { pickVoiceHomeLine, resolveGotoPage } from '@/lib/voice/nav-intent';
import { parseLocalCommand, type LocalCommand, type LocalCommandSource, type PageNavCommand } from '@/lib/voice/local-command';
import { pickVoiceFarewellLine } from '@/lib/voice/farewell-intent';
import { correctAsrHomophones } from '@/lib/voice/asr-correct';
import { nextPdfZoom, VOICE_PDF_ZOOM_DEFAULT, VOICE_PDF_ZOOM_MIN, VOICE_PDF_ZOOM_MAX } from '@/lib/voice/zoom-intent';
import { VOICE_CITE_MISSING_LINE } from '@/lib/voice/cite-intent';
import { voiceStyleConfirmLine, type VoiceAnswerStyle } from '@/lib/voice/style-intent';
import { AccountMenu } from '@/components/account-access';
import { LEGAL_PAGES, type LegalPage } from '@/lib/legal-content';
import { CollectStatusNote, NotificationBell, shareCurrentAnswer } from '@/components/product-workspace';
import HomeOverflowMenu from './home-overflow-menu';
import { findTocPage, matchSection, buildSectionReadChunks } from '@/lib/voice/section-match';
import { useVoiceSession, type VoiceUtteranceResult } from '@/components/voice-session-provider';
import { clearHomeChatTurns, consumeHomeAskHandoff } from '@/lib/chat-surface';
import { VOICE_IDLE_EMPTY_TURNS, VOICE_IDLE_EXIT_TOAST, VOICE_SEND_COUNTDOWN_MS, isMeaningfulBargePartial } from '@/lib/voice/timing';
import { createSilenceEndpoint, type SilenceEndpoint } from '@/lib/voice/silence-endpoint';
import { extractQuestionTokens, findPageLocalHighlight } from '@/lib/pdf/page-local-highlight';
import { effectivePaneFlex, paneCollapseGate } from '@/lib/pane-collapse';
import { openAsrSession, type AsrSession } from '@/lib/voice/client-asr';
import { hasReportAuditRisk } from '@/lib/voice/report-audit-risk';
import { startPcmCapture, type PcmCapture } from '@/lib/voice/client-pcm';
import { speakAnswer, pauseVoiceTts, resumeVoiceTts, isVoiceTtsPaused, hasVoiceTtsPlayback } from '@/lib/voice/client-tts';
import { isReportReadingGuideQuestion, REPORT_READING_GUIDE, isUnnamedPeerCompare, isDataDoubtQuestion, UNNAMED_PEER_REPLY, DATA_DOUBT_REPLY } from '@/lib/report-reading-guide';
import { isHomeProductGuideQuestion } from '@/lib/home-roster-intent';
import './company-detail.css';
import './voice-glyph.css';

type Outline = { pageLabels?: PdfPageLabel[]; indexedPages: number; pages: { page: number; content: string }[]; outline: { id: string; title: string; page: number; highlight: string }[] };
type Peer = { code: string; company_name: string; metric: string; value: number; unit: string };
type Analysis = { peers?: Peer[]; industry?: string };
// Follow-ups belong to the answer that produced them, so they travel on the message
// itself and survive a period switch together with the conversation.
type Message = {
  role: 'user' | 'assistant';
  text: string;
  citations?: Citation[];
  followups?: string[];
  followupBusy?: boolean;
  feedback?: 'up' | 'down';
  feedbackDone?: boolean;
  /** attachNote: count line. shownFocus: clips the user actually attached, never the silent current-page merge. */
  ask?: { question: string; focus?: FocusItem[]; shownFocus?: FocusItem[]; attachNote?: string };
  /** Local command echo (翻页 / 缩放 / 回首页 …): no AI answer, no vote / regenerate. */
  local?: boolean;
};
type Clip = { id: string; kind: FocusKind; quote: string; page?: number; title?: string };
const emptyOutline: Outline = { indexedPages: 0, pages: [], outline: [] };
const starterAsks = [
  { label: '营收增长主因', question: '营业收入变动的主要原因是什么？请引用原文。' },
  { label: '净利润增长主因', question: '归母净利润变动的主要原因是什么？请引用原文。' },
  { label: '现金流变动', question: '经营现金流变动的主要原因是什么？请引用原文。' },
];
// Material Symbols "dock to left" / "dock to right", inlined to avoid a font request.
const dockPaths = {
  left: 'M120-120q-33 0-56.5-23.5T40-200v-560q0-33 23.5-56.5T120-840h720q33 0 56.5 23.5T920-760v560q0 33-23.5 56.5T840-120H120Zm200-80h520v-560H320v560Zm-80 0v-560H120v560h120Z',
  right: 'M120-120q-33 0-56.5-23.5T40-200v-560q0-33 23.5-56.5T120-840h720q33 0 56.5 23.5T920-760v560q0 33-23.5 56.5T840-120H120Zm0-80h520v-560H120v560Zm600 0h120v-560H720v560Z',
};
function DockIcon({ side }: { side: 'left' | 'right' }) {
  return <svg className="cd-dock-icon" viewBox="0 -960 960 960" aria-hidden="true" focusable="false"><path d={dockPaths[side]} /></svg>;
}
function ActIcon({ children }: { children: ReactNode }) {
  return (
    <svg className="cd-act-icon" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      {children}
    </svg>
  );
}

function EvaAnalyzing({ phase }: { phase: 'retrieving' | 'reasoning' }) {
  const label = phase === 'reasoning' ? 'Eva正在推理' : 'Eva正在分析';
  return (
    <div className="cd-analyzing" role="status" aria-live="polite" aria-label={`${label}中`}>
      <span className="cd-analyzing-spark" aria-hidden="true">✧</span>
      <span className="cd-analyzing-copy">{label}</span>
      <span className="cd-analyzing-dots" aria-hidden="true">
        <span className="cd-analyzing-dot" />
        <span className="cd-analyzing-dot" />
        <span className="cd-analyzing-dot" />
      </span>
    </div>
  );
}
const pct = (n: number | undefined) => n === undefined ? '暂无同期数据' : `${n >= 0 ? '+' : ''}${n.toFixed(2)}%`;
function yoyPillText(yoy: ReturnType<typeof describeYoy> | ReturnType<typeof resolveYoy>, baselineIsDefault: boolean) {
  if (!yoy) return '暂无同期比较';
  const prefix = baselineIsDefault ? '同比' : '较基准';
  if (yoy.naPercent || yoy.kind === 'qualitative' || yoy.kind === 'flat') return `${prefix} ${yoy.label}`;
  if (yoy.label.startsWith('减亏') || yoy.label.startsWith('增亏')) return `${prefix} ${yoy.label}`;
  return `${prefix} ${pct(yoy.pct)}`;
}

function yoyPillHover(detail: string | undefined) {
  return detail || undefined;
}

function reportTypeLabel(r: Report) {
  const kind = filingType(r);
  return kind === 'annual' ? '年报' : kind === 'semiannual' ? '中报' : '季报';
}

function polylinePath(xs: number[], ys: Array<number | undefined>) {
  const parts: string[] = [];
  let drawing = false;
  for (let i = 0; i < xs.length; i++) {
    const yv = ys[i];
    if (yv === undefined) {
      drawing = false;
      continue;
    }
    parts.push(`${drawing ? 'L' : 'M'}${xs[i]} ${yv}`);
    drawing = true;
  }
  return parts.join(' ');
}

function Trend({ reports, metric, compare, onSelect }: { reports: Report[]; metric: HeadlineMetric; compare: HeadlineMetric | null; onSelect: (r: Report) => void }) {
  const rows = reports.slice(-8);
  const primary = rows.map((r) => value(r, metric));
  const values = primary.filter((v): v is number => v !== undefined);
  if (values.length < 2) return <div className="cd-empty">至少需要两期同口径数据才能绘制趋势。已覆盖 {values.length} 期。</div>;
  const compareSeries = compare ? rows.map((r) => value(r, compare)) : [];
  const base = compareSeries.find((v): v is number => v !== undefined && v !== 0);
  const indexed = base ? compareSeries.map((v) => v === undefined ? undefined : v / base * (values[0] ?? 0)) : [];
  const overlayVals = indexed.filter((v): v is number => v !== undefined);
  const dataMin = Math.min(...values, ...overlayVals);
  const dataMax = Math.max(...values, ...overlayVals);
  const range = dataMax - dataMin;
  const pad = (range === 0 ? Math.abs(dataMax) || 1 : range) * 0.12;
  let min = dataMin - pad;
  let max = dataMax + pad;
  if (dataMin < 0 && dataMax > 0) {
    min = Math.min(min, 0);
    max = Math.max(max, 0);
  }
  const span = max - min || 1;
  const plot = { left: 36, right: 554, top: 28, bottom: 148 };
  const xs = rows.map((_, i) => plot.left + i * ((plot.right - plot.left) / Math.max(rows.length - 1, 1)));
  const yOf = (v: number) => plot.bottom - (v - min) / span * (plot.bottom - plot.top);
  const primaryYs = primary.map((v) => v === undefined ? undefined : yOf(v));
  const compareYs = indexed.map((v) => v === undefined ? undefined : yOf(v));
  const primaryPath = polylinePath(xs, primaryYs);
  const comparePath = polylinePath(xs, compareYs);
  const showZero = min < 0 && max > 0;
  return (
    <svg className="cd-trend" viewBox="0 0 590 190" role="img" aria-label={`${labels[metric]}近${rows.length}期趋势${compare ? `，并叠加指数化后的${labels[compare]}` : ''}`}>
      {[0, 0.5, 1].map((t) => (
        <line key={t} className="cd-trend-grid" x1={plot.left - 6} x2={plot.right + 6} y1={plot.top + (plot.bottom - plot.top) * t} y2={plot.top + (plot.bottom - plot.top) * t} />
      ))}
      {showZero ? <line className="cd-trend-zero" x1={plot.left - 6} x2={plot.right + 6} y1={yOf(0)} y2={yOf(0)} /> : null}
      {primaryPath ? <path className="cd-trend-line" d={primaryPath} /> : null}
      {comparePath ? <path className="cd-trend-line compare" d={comparePath} /> : null}
      {rows.map((r, i) => {
        const n = primary[i];
        const cy = primaryYs[i];
        return (
          <g key={r.id}>
            {n !== undefined && cy !== undefined ? (
              <text className="cd-trend-value" x={xs[i]} y={cy - 10} textAnchor="middle">{format(n, metric)}</text>
            ) : null}
            <text className="cd-trend-axis" x={xs[i]} y="176" textAnchor="middle" onClick={() => onSelect(r)}>{period(r)}</text>
          </g>
        );
      })}
      {compareYs.map((cy, i) => cy === undefined ? null : (
        <circle key={`c-${i}`} className="cd-trend-dot compare" cx={xs[i]} cy={cy} r="3.5">
          <title>{labels[compare!]}（指数化）：{format(value(rows[i], compare!), compare!)}</title>
        </circle>
      ))}
      {rows.map((r, i) => {
        const n = primary[i];
        const cy = primaryYs[i];
        if (n === undefined || cy === undefined) return null;
        return (
          <circle key={`p-${r.id}`} className="cd-trend-dot" cx={xs[i]} cy={cy} r="4">
            <title>{r.title}：{format(n, metric)}</title>
          </circle>
        );
      })}
    </svg>
  );
}

function jumpTargetLabel(label: string) {
  return <span className="cd-jump-target">{label}</span>;
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function loadCompanyReports(code: string): Promise<Report[]> {
  const response = await fetch(`/api/reports?code=${encodeURIComponent(code)}&limit=100`, { cache: 'no-store' });
  const data = await readContractJson(response, parseReportListResponse);
  const usable = data.reports.filter((item) => item.id && !item.id.startsWith('pending:'));
  return pickCanonicalReports(usable);
}

async function waitForParsedReport(code: string, id: string, signal: AbortSignal, timeoutMs = 360_000): Promise<Report | null> {
  const started = Date.now();
  while (!signal.aborted && Date.now() - started < timeoutMs) {
    const reports = await loadCompanyReports(code).catch(() => [] as Report[]);
    const hit = reports.find((item) => item.id === id);
    if (hit && reportIsParsed(hit)) return hit;
    await sleep(2000);
  }
  if (signal.aborted) return null;
  const reports = await loadCompanyReports(code).catch(() => [] as Report[]);
  return reports.find((item) => item.id === id && reportIsParsed(item)) ?? null;
}


function focusKindLabel(kind: FocusKind) {
  return kind === 'pdf' || kind === 'text' ? '原文' : '概览';
}

function FocusShown({ note, items }: { note: string; items: FocusItem[] }) {
  const [open, setOpen] = useState(false);
  const [full, setFull] = useState<number | null>(null);
  return (
    <div className="cd-msg-attach">
      <button type="button" className="cd-msg-attach-sum" aria-expanded={open} onClick={() => setOpen((value) => !value)}>
        {note}
      </button>
      {open && items.length > 0 && (
        <ul className="cd-msg-attach-list">
          {items.map((item, index) => {
            const text = item.text.replace(/\s+/g, ' ').trim();
            const head = [focusKindLabel(item.kind), item.page ? `第${item.page}页` : '', item.title || ''].filter(Boolean).join(' · ');
            const expanded = full === index;
            const short = text.length > 48 ? `${text.slice(0, 48)}…` : text;
            return (
              <li key={`${item.kind}-${index}`}>
                <button
                  type="button"
                  title={text.slice(0, 240)}
                  aria-expanded={expanded}
                  onClick={() => setFull(expanded ? null : index)}
                >
                  <b>{head}</b>
                  <span>{expanded ? text : short}</span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

export default function CompanyDetail({ initialReport, onBack, onSelect, onApprove, autoAskQuestion = null, preferredPeriod = null, preferredCite = null, preferredConversation = null, preferredReport = null }: { initialReport: Report; onBack: () => void; onSelect: (id: string) => void; onApprove?: (reportId: string) => void; autoAskQuestion?: string | null; preferredPeriod?: string | null; preferredCite?: { page: number; quote: string } | null; preferredConversation?: string | null; preferredReport?: string | null }) {
  const [reports, setReports] = useState<Report[]>([initialReport]);
  const [selected, setSelected] = useState(initialReport);
  const [watching, setWatching] = useState(false);
  const [watchBusy, setWatchBusy] = useState(false);
  const [sharedSlot, setSharedSlot] = useState<number | null>(null);
  const [outline, setOutline] = useState<Outline>(emptyOutline);
  const [analysis, setAnalysis] = useState<Analysis>({});
  const [loading, setLoading] = useState(() => !initialReport.id.startsWith('pending:') && Boolean(initialReport.parsed_at || initialReport.metrics.length));
  const [error, setError] = useState('');
  const [sourcePage, setSourcePage] = useState(1);
  const [pdfJumpNonce, setPdfJumpNonce] = useState(0);
  const [highlight, setHighlight] = useState('');
  const [pdfSearch, setPdfSearch] = useState('');
  const [pdfSearchHits, setPdfSearchHits] = useState<{ page: number; snippet: string }[]>([]);
  const [pdfSearchOpen, setPdfSearchOpen] = useState(false);
  const [searchHighlight, setSearchHighlight] = useState<{ page: number; quote: string } | null>(null);
  const [reportListOpen, setReportListOpen] = useState(false);
  const [sourceDrawerOpen, setSourceDrawerOpen] = useState(false);
  // Source pane starts expanded (NotebookLM-like), not the thin rail.
  const [sourceCollapsed, setSourceCollapsed] = useState(false);
  const [resolvedPage, setResolvedPage] = useState<number | null>(null);
  const [citedMetric, setCitedMetric] = useState<MetricName | null>(null);
  const [feedback, setFeedback] = useState<Record<string, string>>({});
  const [feedbackBusy, setFeedbackBusy] = useState(false);
  const [feedbackError, setFeedbackError] = useState('');
  const [chatCollapsed, setChatCollapsed] = useState(false);
  const [middleCollapsed, setMiddleCollapsed] = useState(false);
  // Session column ratios (~25 / 48 / 25); gutters are fixed px outside the %.
  const SOURCE_DEFAULT = 25;
  const SOURCE_WIDE = 40;
  const [colRatios, setColRatios] = useState({ source: SOURCE_DEFAULT, middle: 48, chat: 25 });
  const scrollPageSync = useRef(false);
  const columnsRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ side: 'source' | 'chat'; startX: number; source: number; middle: number; chat: number } | null>(null);
  const middleShareRef = useRef(48);
  const sourcePaneRef = useRef<HTMLElement>(null);
  const readingPosition = useRef<{ key: string; top: number; left: number } | null>(null);
  const drawerCloseRef = useRef<HTMLButtonElement>(null);
  const drawerTriggerRef = useRef<HTMLElement | null>(null);
  const [sourceMode, setSourceMode] = useState<'pdf' | 'text'>('pdf');
  const [pageNoticeHidden, setPageNoticeHidden] = useState(false);
  const [metric, setMetric] = useState<HeadlineMetric>('revenue');
  const [overlay, setOverlay] = useState<HeadlineMetric | null>(null);
  const [focused, setFocused] = useState<string | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [question, setQuestion] = useState('');
  const [clips, setClips] = useState<Clip[]>([]);
  const [pick, setPick] = useState<{ quote: string; page: number; x: number; y: number } | null>(null);
  const [clipToast, setClipToast] = useState<string | null>(null);
  const [copiedSlot, setCopiedSlot] = useState<number | null>(null);
  const [exportedSlot, setExportedSlot] = useState<number | null>(null);
  const [clipsFlash, setClipsFlash] = useState(false);
  const pageEnter = useRef<'start' | 'next' | 'prev'>('start');
  const [asking, setAsking] = useState(false);
  const [preflightQuestion, setPreflightQuestion] = useState<string | null>(null);
  const [handoffPending, setHandoffPending] = useState(Boolean(autoAskQuestion?.trim()));
  const voice = useVoiceSession();
  const voiceApiRef = useRef(voice);
  const voiceRequestRef = useRef<AbortController | null>(null);
  const feedbackStateHandlerRef = useRef<(open: boolean) => void>(() => undefined);
  /** Mirror global realtime voice — float/ASR live in VoiceSessionProvider. */
  const voiceSession = voice.active;
  const voiceListening = voice.listening;
  const voiceSpeaking = voice.speaking;
  const voicePartial = voice.partial;
  const voiceMode = voice.active || voice.listening || voice.speaking || voice.busy;
  const setVoiceMode = (_v: boolean) => { /* global */ };
  const setVoiceSession = (v: boolean) => { if (!v) voice.end(); };
  const setVoiceListening = (_v: boolean) => { /* global */ };
  const setVoiceSpeaking = (v: boolean) => { voice.setSpeaking(v); };
  const setVoicePartial = (v: string) => { voice.setPartial(v); };
  const [voiceJumpHint, setVoiceJumpHint] = useState<Citation | null>(null);
  const voiceHandoffHomeRef = useRef(false);
  /** Last successful voice next/prev — seeds short-lived 「继续 / 再翻」 (12s). */
  const lastVoicePageNavRef = useRef<{ kind: 'next' | 'prev'; at: number } | null>(null);
  /** Last answer citation for 「出处在哪」. */
  const lastVoiceCiteRef = useRef<Citation | null>(null);
  /** Session answer length preference for subsequent voice asks. */
  const voiceAnswerStyleRef = useRef<VoiceAnswerStyle | null>(null);
  /** Continuous section-read job (page chunks + generation token). */
  const sectionReadRef = useRef<{ gen: number; chunks: { page: number; text: string }[]; index: number } | null>(null);
  const [pdfZoom, setPdfZoom] = useState(VOICE_PDF_ZOOM_DEFAULT);
  const pdfZoomRef = useRef(pdfZoom);
  pdfZoomRef.current = pdfZoom;
  const handleVoiceUtteranceRef = useRef<(raw: string) => Promise<void> | void>(async () => undefined);
  const [regenMenu, setRegenMenu] = useState<number | null>(null);
  const [jumpAsk, setJumpAsk] = useState<null | { href: string; title: string; detail: ReactNode }>(null);
  const [jumpBlocked, setJumpBlocked] = useState(false);
  // A reasoning model thinks before it speaks; say so instead of showing dead air.
  const [thinking, setThinking] = useState(false);
  const [mobilePane, setMobilePane] = useState(autoAskQuestion?.trim() ? 'chat' : 'dashboard');
  const [legalSlug, setLegalSlug] = useState<LegalPage['slug'] | null>(null);
  // Conversations are reportId-scoped (server-enforced). Map survives period switches
  // within this mount so each report can resume its own thread — never cross-company,
  // and never hydrate a prior thread on a home→detail `?q=` handoff.
  const conversationIds = useRef(new Map<string, string>());
  /** One-shot: home ask deep-link starts a fresh report thread (seed question first). */
  const homeAskHandoffRef = useRef(Boolean(autoAskQuestion?.trim()));
  const initialHandoffQuestionRef = useRef(autoAskQuestion);
  const memoryReady = useRef(false);
  const [memoryLoading, setMemoryLoading] = useState(true);
  const [baselineId, setBaselineId] = useState<string | null>(null);
  const requestRef = useRef<AbortController | null>(null);
  /** Why the current ask was aborted. Voice takeover must not look like a failed answer. */
  const askAbortReasonRef = useRef<'user-stop' | 'voice-takeover' | 'leave' | null>(null);
  const activeId = useRef(selected.id);
  const busyRef = useRef(false);
  /** Live PDF/text selection kept even without 「加入AI分析」 — used on next ask (esp. voice). */
  const pendingSelectionRef = useRef<{ quote: string; page: number; kind: 'pdf' | 'text' } | null>(null);
  const sourceRef = useRef<HTMLDivElement>(null);
  const chatEnd = useRef<HTMLDivElement>(null);
  const chatScrollRef = useRef<HTMLDivElement>(null);
  /** When false, user scrolled up — do not auto-pin to bottom until they return near bottom or send a new ask. */
  const chatStickRef = useRef(true);
  const typewriterTimerRef = useRef<number | null>(null);
  const questionRef = useRef<HTMLTextAreaElement>(null);
  const asrSessionRef = useRef<AsrSession | null>(null);
  const pcmCaptureRef = useRef<PcmCapture | null>(null);
  const voiceSpeakRef = useRef(false);
  const voiceTtsAbortRef = useRef<AbortController | null>(null);
  const voiceFinalTimerRef = useRef<number | null>(null);
  const voiceUtteranceHandledRef = useRef(false);
  const voiceConvRef = useRef(false);
  const voiceGenRef = useRef(0);
  const voiceEmptyTurnsRef = useRef(0);
  const voiceNoSpeechTimerRef = useRef<number | null>(null);
  const voiceEndpointTimerRef = useRef<number | null>(null);
  const silenceEndpointRef = useRef<SilenceEndpoint | null>(null);
  const bargeArmTimerRef = useRef<number | null>(null);
  const voiceEarlyJumpRef = useRef(false);
  const userScrollAtRef = useRef(0);
  const sourcePageRef = useRef(1);
  const outlineRef = useRef(emptyOutline);
  const voicePartialRef = useRef('');
  const overviewRef = useRef<HTMLDivElement>(null);
  const autoAskedRef = useRef(false);
  const deepCitedRef = useRef(false);
  const askRef = useRef<(text: string) => Promise<void>>(async () => undefined);
  const [periodBootstrapDone, setPeriodBootstrapDone] = useState(!preferredPeriod);
  const [overviewPick, setOverviewPick] = useState<null | { quote: string; x: number; y: number; kind: FocusKind; page?: number; title?: string; cardId?: string }>(null);
  const [verdict, setVerdict] = useState<ReportVerdict | null>(null);
  const [verdictStatus, setVerdictStatus] = useState<'loading' | 'ready' | 'unavailable'>('loading');
  const [verdictError, setVerdictError] = useState('');
  const [quietToast, setQuietToast] = useState<{ text: string; at: number } | null>(null);
  const [periodMiss, setPeriodMiss] = useState<null | { requested: string; showing: string; suggestionId: string | null }>(null);
  const autoParsePosted = useRef(new Set<string>());

  function selectReport(report: Report, opts?: { syncUrl?: boolean; clearMiss?: boolean }) {
    setReportListOpen(false);
    if (report.id === activeId.current) return;
    if (opts?.clearMiss !== false) setPeriodMiss(null);
    if (opts?.syncUrl !== false) {
      try {
        const url = new URL(window.location.href);
        const token = period(report);
        if (isCanonicalPeriod(token)) url.searchParams.set('period', token);
        else url.searchParams.delete('period');
        const next = url.pathname + (url.searchParams.toString() ? `?${url.searchParams}` : '');
        window.history.replaceState(null, '', next);
      } catch { /* ignore */ }
    }
    abortInFlightAsk('leave'); busyRef.current = false;
    // Period switch → different reportId → different thread. Clear UI immediately so
    // company/period A messages cannot flash or stick on B while hydrate runs.
    memoryReady.current = false; setMemoryLoading(true);
    setMessages([]); setQuestion('');
    activeId.current = report.id;
    setSelected(report); onSelect(report.id); clearPendingSelection(); setPick(null); setOverviewPick(null); setAsking(false); setBaselineId(null);
    setOutline(emptyOutline); setAnalysis({}); setSourcePage(1); setPdfJumpNonce(0); setHighlight(''); setCitedMetric(null); setFocused(null);
    setPdfSearch(''); setPdfSearchHits([]); setPdfSearchOpen(false); setSearchHighlight(null);
    setVerdict(null); setVerdictStatus('loading'); setVerdictError('');
  }
  useEffect(() => {
    const abort = new AbortController();
    void loadCompanyReports(initialReport.code).then((all) => {
      if (abort.signal.aborted) return;
      if (!all.length) {
        setPeriodBootstrapDone(true);
        return;
      }
      setReports(all);
      const hint = preferredPeriod ? parsePeriodHints(preferredPeriod) : parsePeriodHints('');
      if (preferredPeriod && !hint.token && /^20\d{2}(FY|H1|Q[1-3])$/i.test(preferredPeriod)) {
        hint.token = preferredPeriod.toUpperCase();
      }
      const reportMatch = preferredReport ? all.find(r => r.id === preferredReport) : null;
      const matched = reportMatch ?? (preferredPeriod
        ? all.find(r => reportMatchesPeriod(r, hint) || r.metrics.some(m => m.period === preferredPeriod) || r.title.includes(preferredPeriod))
        : null);
      if (matched) {
        selectReport(matched);
        setPeriodMiss(null);
      } else if (preferredPeriod) {
        const suggestion = suggestClosestReport(all, preferredPeriod) ?? all[0];
        // Keep ?period= requested token in the URL; do not pretend the fallback is that period.
        if (suggestion) selectReport(suggestion, { syncUrl: false, clearMiss: false });
        if (suggestion && !abort.signal.aborted) {
          const showing = period(suggestion);
          setPeriodMiss({
            requested: preferredPeriod.toUpperCase(),
            showing,
            suggestionId: suggestion.id,
          });
          setQuietToast({
            text: `未找到 ${preferredPeriod.toUpperCase()}，当前为 ${showing}（同类型最近期）`,
            at: Date.now(),
          });
        }
      } else if (all[0]) {
        selectReport(all[0]);
        setPeriodMiss(null);
      }
      if (!abort.signal.aborted) setPeriodBootstrapDone(true);
    }).catch(() => {
      if (!abort.signal.aborted) {
        setError('多期财报暂时无法加载，当前仍可阅读已选报告。');
        setPeriodBootstrapDone(true);
      }
    });
    return () => { abort.abort(); abortInFlightAsk('leave'); };
    // One company owns this workspace; changing a period must not reload or reset the list.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialReport.code]);
  const canLoadReportData = !selected.id.startsWith('pending:') && reportIsParsed(selected);
  const reportDataKey = `${selected.id}:${selected.parsed_at ?? ''}`;
  const [loadedDataKey, setLoadedDataKey] = useState(reportDataKey);
  if (loadedDataKey !== reportDataKey) {
    setLoadedDataKey(reportDataKey);
    setOutline(emptyOutline);
    setAnalysis({});
    setLoading(canLoadReportData);
    setVerdict(null);
    setVerdictError('');
    setVerdictStatus('loading');
  }
  useEffect(() => {
    if (!canLoadReportData) return;
    const abort = new AbortController();
    void Promise.all([
      fetch(`/api/reports/${encodeURIComponent(selected.id)}/outline`, { signal: abort.signal }).then(async r => { if (!r.ok) throw new Error(); return r.json() as Promise<Outline>; }),
      fetch(`/api/reports/${encodeURIComponent(selected.id)}/analysis`, { signal: abort.signal }).then(async r => { if (!r.ok) throw new Error(); return r.json() as Promise<Analysis>; }),
    ]).then(([o,a]) => { if (!abort.signal.aborted) { setOutline(o); setAnalysis(a);  setError(''); } }).catch(() => { if (!abort.signal.aborted) setError('部分报告数据加载失败，请切换报告重试。'); }).finally(() => { if (!abort.signal.aborted) setLoading(false); });
    return () => abort.abort();
  }, [selected.id, selected.parsed_at, canLoadReportData]);
  useEffect(() => {
    if (!quietToast) return;
    const timer = window.setTimeout(() => setQuietToast(null), 5000);
    return () => window.clearTimeout(timer);
  }, [quietToast]);
  useEffect(() => {
    if (!periodBootstrapDone) return;
    if (!reportNeedsParse(selected)) return;
    const id = selected.id;
    const code = selected.code;
    const abort = new AbortController();
    const token = period(selected);
    const periods = isCanonicalPeriod(token) ? [token] : [];
    const downloading = reportNeedsDownload(selected);
    const inFlight = reportParseInFlight(selected);
    const first = !autoParsePosted.current.has(id);
    if (first) {
      autoParsePosted.current.add(id);
    }
    const toastTimer = first ? window.setTimeout(() => {
      if (!abort.signal.aborted) {
        setQuietToast({ text: downloading ? '正在抓取并解析本期财报，完成后会通知你，无需反复刷新' : '正在解析本期财报，完成后会通知你，无需反复刷新', at: Date.now() });
      }
    }, 0) : 0;
    void (async () => {
      try {
        if (first && !inFlight) {
          const body = downloading
            ? {
                mode: 'manual',
                codes: [code],
                fullHistory: false,
                immediate: true,
                ...(periods.length ? { periods } : {}),
                announcementIds: [id],
              }
            : {
                mode: 'parse',
                codes: [code],
                parseOnly: true,
                immediate: true,
                ...(periods.length ? { periods } : {}),
                announcementIds: [id],
              };
          await fetch('/api/crawl/trigger', {
            method: 'POST',
            cache: 'no-store',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body),
          });
        }
        const updated = await waitForParsedReport(code, id, abort.signal);
        if (abort.signal.aborted) return;
        if (updated) {
          setReports((prev) => {
            const next = prev.map((item) => item.id === updated.id ? updated : item);
            return next.some((item) => item.id === updated.id) ? pickCanonicalReports(next) : pickCanonicalReports([...next, updated]);
          });
          setSelected((prev) => prev.id === updated.id ? updated : prev);
        } else if (first) {
          setQuietToast({ text: '本期解析未完成，可稍后刷新', at: Date.now() });
        }
      } catch {
        if (abort.signal.aborted) return;
        autoParsePosted.current.delete(id);
        setQuietToast({ text: '本期解析未完成，可稍后刷新', at: Date.now() });
      }
    })();
    return () => {
      if (toastTimer) window.clearTimeout(toastTimer);
      abort.abort();
    };
  }, [periodBootstrapDone, selected]);
  useEffect(() => {
    if (!canLoadReportData) return;
    const abort = new AbortController();
    const toastTimer = window.setTimeout(() => {
      if (!abort.signal.aborted) setQuietToast({ text: '正在生成本期智析', at: Date.now() });
    }, 400);
    void requestReportVerdict(selected.id, { fill: true })
      .then((parsedVerdict) => {
        if (abort.signal.aborted) return;
        window.clearTimeout(toastTimer);
        setVerdict(parsedVerdict);
        setVerdictStatus('ready');
        setVerdictError('');
      })
      .catch((error) => {
        window.clearTimeout(toastTimer);
        if (abort.signal.aborted) return;
        setVerdict(null);
        setVerdictStatus('unavailable');
        setVerdictError(error instanceof Error ? error.message : '');
      });
    return () => {
      window.clearTimeout(toastTimer);
      abort.abort();
    };
  }, [selected.id, canLoadReportData]);
  useEffect(() => {
    const abort = new AbortController();
    const hydrationReportId = selected.id;
    const hydrationRequest = requestRef.current;
    const canHydrate = () => canApplyHydratedThread({ aborted: abort.signal.aborted, reportId: hydrationReportId, activeId: activeId.current, requestUnchanged: requestRef.current === hydrationRequest, busy: busyRef.current });
    memoryReady.current = false;
    // Always drop previous report's UI thread before hydrate (home/detail + A→B isolation).
    setMessages([]);
    clearHomeChatTurns();
    void (async () => {
      try {
        // Guest cookie must land before hydrate so Postgres owner_key stays stable on HTTP demos.
        await ensureGuestCookie();
        if (abort.signal.aborted) return;
        if (preferredConversation) {
          const detail = await fetch(`/api/conversations/${encodeURIComponent(preferredConversation)}`, { signal: abort.signal, cache: 'no-store', credentials: 'same-origin' });
          const payload = await readContractJson(detail, parseConversationDetailResponse);
          if (!canHydrate()) return;
          conversationIds.current.set(selected.id, preferredConversation);
          setMessages(payload.messages.map(m => ({ role: m.role, text: m.content || (m.role === 'assistant' ? '这次回答尚未完成，可重新提问。' : ''), citations: m.evidence })));
          return;
        }
        if (!readReaderPrefs().memory) {
          conversationIds.current.delete(selected.id);
          if (canHydrate()) setMessages([]);
          return;
        }

        // Home → detail ask: do not carry home chitchat or an older report thread.
        // Fresh conversation so the deep-link utterance seeds as the first turn.
        // Once auto-asked, later period switches hydrate normally even if `q` lingers.
        const wantFreshHandoff = !autoAskedRef.current
          && (homeAskHandoffRef.current || consumeHomeAskHandoff(initialHandoffQuestionRef.current));
        if (wantFreshHandoff) {
          homeAskHandoffRef.current = true;
          conversationIds.current.delete(selected.id);
          try {
            const created = await fetch('/api/conversations', {
              method: 'POST',
              signal: abort.signal,
              credentials: 'same-origin',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ reportId: selected.id }),
            });
            const payload = await readContractJson(created, parseCreateConversationResponse);
            if (!abort.signal.aborted && payload.conversation) {
              conversationIds.current.set(selected.id, payload.conversation.id);
            }
          } catch {
            conversationIds.current.delete(selected.id);
          }
          if (canHydrate()) setMessages([]);
          return;
        }

        const response = await fetch(`/api/conversations?reportId=${encodeURIComponent(selected.id)}`, { signal: abort.signal, cache: 'no-store', credentials: 'same-origin' });
        const data = await readContractJson(response, parseConversationListResponse);
        const id = conversationIds.current.get(selected.id) ?? data.conversations[0]?.id;
        if (!id) {
          if (canHydrate()) setMessages([]);
          return;
        }
        const detail = await fetch(`/api/conversations/${id}`, { signal: abort.signal, cache: 'no-store', credentials: 'same-origin' });
        const payload = await readContractJson(detail, parseConversationDetailResponse);
        if (!canHydrate()) return;
        conversationIds.current.set(selected.id, id);
        setMessages(payload.messages.map(m => ({ role: m.role, text: m.content || (m.role === 'assistant' ? '这次回答尚未完成，可重新提问。' : ''), citations: m.evidence })));
      } catch {
        // Fail / 401 / empty: stay empty — never keep another report's messages.
        if (canHydrate()) setMessages([]);
      }
      finally { if (!abort.signal.aborted) { memoryReady.current = true; setMemoryLoading(false); } }
    })();
    return () => abort.abort();
  }, [selected.id, preferredConversation]);
  useEffect(() => {
    const onCleared = () => {
      conversationIds.current.clear();
      setMessages([]);
    };
    const onDeleted = (event: Event) => {
      const id = (event as CustomEvent<string>).detail;
      if (!id) return;
      let clearedCurrent = false;
      for (const [reportId, conversationId] of [...conversationIds.current]) {
        if (conversationId !== id) continue;
        conversationIds.current.delete(reportId);
        if (reportId === activeId.current) clearedCurrent = true;
      }
      if (clearedCurrent) setMessages([]);
    };
    window.addEventListener(MEMORY_CLEARED_EVENT, onCleared);
    window.addEventListener(CONVERSATION_DELETED_EVENT, onDeleted);
    return () => {
      window.removeEventListener(MEMORY_CLEARED_EVENT, onCleared);
      window.removeEventListener(CONVERSATION_DELETED_EVENT, onDeleted);
    };
  }, []);
  useEffect(() => {
    const abort = new AbortController();
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setFeedback({});
    void fetch(`/api/reports/${encodeURIComponent(selected.id)}/feedback`, { signal: abort.signal, cache: 'no-store' })
      // Feedback is an optional enhancement; reading must never depend on it.
      .then(async r => { if (!r.ok) return; const p = await r.json() as { mine?: Record<string,string> }; if (!abort.signal.aborted && p.mine) setFeedback(p.mine); })
      .catch(() => undefined);
    return () => abort.abort();
  }, [selected.id]);
  // Pin to bottom on new turns / streamed answer text.
  // Only wheel/touch/keys can cancel stick — never the scroll event itself (content growth
  // fires scroll and would look like "user scrolled up").
  const chatPinKey = messages.map((m) => `${m.role}\0${m.text}`).join('\n');
  const pinChatToBottom = (force = false) => {
    if (!force && !chatStickRef.current) return;
    const root = chatScrollRef.current;
    if (root) {
      root.scrollTop = root.scrollHeight;
      chatEnd.current?.scrollIntoView({ block: 'end', behavior: 'auto' });
    } else {
      chatEnd.current?.scrollIntoView({ block: 'end', behavior: 'auto' });
    }
  };
  useEffect(() => {
    const root = chatScrollRef.current;
    if (!root) return;
    const onScroll = () => {
      // Re-arm stick only when the user (or pin) is near the bottom again.
      const distance = root.scrollHeight - root.scrollTop - root.clientHeight;
      if (distance <= 48) chatStickRef.current = true;
    };
    const onUserScrollIntent = (event: WheelEvent | TouchEvent | KeyboardEvent) => {
      if (event instanceof WheelEvent && event.deltaY === 0 && event.deltaX === 0) return;
      if (event instanceof KeyboardEvent) {
        const keys = ['ArrowUp', 'PageUp', 'Home'];
        if (!keys.includes(event.key)) return;
      }
      // Any intentional upward browse cancels auto-follow until near bottom again.
      const distance = root.scrollHeight - root.scrollTop - root.clientHeight;
      if (event instanceof WheelEvent && event.deltaY < 0) {
        chatStickRef.current = false;
        return;
      }
      if (event instanceof WheelEvent && event.deltaY > 0) {
        // scrolling down: keep/restore stick only if already near bottom after event
        return;
      }
      if (distance > 24 || event instanceof KeyboardEvent) chatStickRef.current = false;
    };
    root.addEventListener('scroll', onScroll, { passive: true });
    root.addEventListener('wheel', onUserScrollIntent, { passive: true });
    root.addEventListener('touchmove', onUserScrollIntent, { passive: true });
    root.addEventListener('keydown', onUserScrollIntent);
    return () => {
      root.removeEventListener('scroll', onScroll);
      root.removeEventListener('wheel', onUserScrollIntent);
      root.removeEventListener('touchmove', onUserScrollIntent);
      root.removeEventListener('keydown', onUserScrollIntent);
    };
  }, []);
  useEffect(() => {
    if (!messages.length || !chatStickRef.current) return;
    // Double rAF: wait for bubble DOM height after send / typewriter paint.
    const id = window.requestAnimationFrame(() => {
      pinChatToBottom();
      window.requestAnimationFrame(() => pinChatToBottom());
    });
    return () => window.cancelAnimationFrame(id);
  }, [chatPinKey, messages.length, asking, thinking]);
  useEffect(() => {
    if (regenMenu == null) return;
    function onDoc(event: MouseEvent) {
      const target = event.target;
      if (target instanceof Element && target.closest('.cd-regen')) return;
      setRegenMenu(null);
    }
    function onKey(event: KeyboardEvent) {
      if (event.key === 'Escape') setRegenMenu(null);
    }
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDoc);
      document.removeEventListener('keydown', onKey);
    };
  }, [regenMenu]);
  useEffect(() => {
    if (!jumpAsk) return;
    function onKey(event: KeyboardEvent) {
      if (event.key === 'Escape') { setJumpAsk(null); setJumpBlocked(false); }
    }
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [jumpAsk]);
  useEffect(() => {
    if (!pdfSearchOpen) return;
    function onDoc(event: MouseEvent) {
      const target = event.target;
      if (target instanceof Element && target.closest('.cd-pdf-search')) return;
      setPdfSearchOpen(false);
    }
    function onKey(event: KeyboardEvent) {
      if (event.key === 'Escape') setPdfSearchOpen(false);
    }
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDoc);
      document.removeEventListener('keydown', onKey);
    };
  }, [pdfSearchOpen]);
  useLayoutEffect(() => {
    const el = questionRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(180, Math.max(40, el.scrollHeight))}px`;
  }, [question]);
  useEffect(() => {
    const timer = window.setTimeout(() => {
      const hit = sourceRef.current?.querySelector('mark');
      if (sourceMode === 'text' && hit) hit.scrollIntoView({ block: 'center', behavior: 'smooth' });
      else if (sourceMode === 'pdf') return; // Continuous PdfEvidence scrolls the cite page into view.
      else sourceRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
    }, 80);
    return () => window.clearTimeout(timer);
  }, [sourcePage, highlight, searchHighlight, sourceMode]);

  useEffect(() => {
    const root = sourceRef.current;
    if (!root) return;
    function onUp(ev: MouseEvent) {
      const t = ev.target;
      // Never clear / reposition the pick bar when clicking its own buttons.
      if (t instanceof Element && t.closest('.cd-pick-bar')) return;
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed || !sel.rangeCount) { setPick(null); return; }
      const anchor = sel.anchorNode;
      if (!anchor || !root!.contains(anchor)) { setPick(null); return; }
      // PDF text-layer picks are handled inside PdfEvidence — do not clear its pick bar.
      if (anchor instanceof Element ? anchor.closest('.cd-pdf-textlayer') : anchor.parentElement?.closest('.cd-pdf-textlayer')) {
        return;
      }
      const raw = sel.toString().replace(/\s+/g, ' ').trim();
      if (raw.length < 2) { setPick(null); return; }
      const page = resolvedPage ?? sourcePage;
      rememberPendingSelection(raw, page, sourceMode === 'text' ? 'text' : 'pdf');
      if (raw.length < 4) { setPick(null); return; }
      const range = sel.getRangeAt(0).getBoundingClientRect();
      setOverviewPick(null);
      setPick({
        quote: raw,
        page,
        x: range.left + range.width / 2,
        y: Math.max(8, range.top - 40),
      });
    }
    root.addEventListener('mouseup', onUp);
    return () => root.removeEventListener('mouseup', onUp);
  }, [sourcePage, resolvedPage, sourceMode, selected.id]);

  useEffect(() => {
    const root = sourceRef.current;
    if (!root) return;
    function onScroll() { setPick(null); }
    root.addEventListener('scroll', onScroll, { passive: true });
    return () => root.removeEventListener('scroll', onScroll);
  }, [selected.id, sourceMode]);

  // Remember while selection still exists: mic/input focus and PDF virtualization can
  // collapse it before ASR finishes. Keyboard/touch selections need no pick-bar click.
  useEffect(() => {
    const capture = () => {
      const live = readSourceSelection(sourceRef.current, window.getSelection(), sourcePageRef.current);
      if (live) pendingSelectionRef.current = live;
    };
    document.addEventListener('selectionchange', capture);
    return () => document.removeEventListener('selectionchange', capture);
  }, [selected.id]);

  // Continuous PDF scroll: wheel page-flip removed — .cd-source-scroll owns vertical scrolling.


  const readingKey = `${selected.id}|${sourcePage}|${sourceMode}|${highlight}`;
  function openSource() {
    if (!sourceDrawerOpen) drawerTriggerRef.current = document.activeElement as HTMLElement;
    setSourceCollapsed(false);
    setSourceDrawerOpen(true);
  }
  function closeSource(restoreFocus = true) {
    if (sourceRef.current) readingPosition.current = { key: readingKey, top: sourceRef.current.scrollTop, left: sourceRef.current.scrollLeft };
    setSourceDrawerOpen(false);
    if (restoreFocus) window.requestAnimationFrame(() => {
      if (drawerTriggerRef.current?.isConnected) drawerTriggerRef.current.focus({ preventScroll: true });
    });
  }
  useLayoutEffect(() => {
    if (!sourceDrawerOpen) return;
    const saved = readingPosition.current;
    if (saved?.key === readingKey && sourceRef.current) {
      sourceRef.current.scrollTop = saved.top;
      sourceRef.current.scrollLeft = saved.left;
    }
  }, [sourceDrawerOpen, readingKey]);
  useEffect(() => {
    if (!sourceDrawerOpen) return;
    drawerCloseRef.current?.focus({ preventScroll: true });
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); closeSource(); }
    };
    const outside = (event: MouseEvent) => {
      const target = event.target;
      if (!(target instanceof Element) || sourcePaneRef.current?.contains(target)) return;
      // A new citation should navigate directly, without closing the reader.
      if (target.closest('.cd-cite, [data-source-jump]')) return;
      closeSource(false);
    };
    document.addEventListener('keydown', escape);
    document.addEventListener('mousedown', outside);
    return () => { document.removeEventListener('keydown', escape); document.removeEventListener('mousedown', outside); };
    // The listeners need the current reading key when saving the scroll position.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sourceDrawerOpen, readingKey]);

  useEffect(() => {
    if (!reportListOpen) return;
    function onPointerDown(e: PointerEvent) {
      const t = e.target as HTMLElement | null;
      if (!t) return;
      if (!t.closest('.cd-period-wrap, .cd-period-switch, .cd-report-popover, .cd-report-list')) setReportListOpen(false);
    }
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [reportListOpen]);
  const pageLabels = outline.pageLabels ?? [];
  useEffect(() => { setPageNoticeHidden(false); }, [selected.id]);
  // Printed numbering is what users see in the document, so it is the only
  // vocabulary shown inline; the physical page stays in the tooltip.
  const printedKnown = pageLabels.some(p => p.printed !== null);
  function pageLabel(page: number) {
    const item = pageLabels.find(p=>p.page===page);
    if (item?.printed != null) return `P${item.printed}`;
    // Cover / unnumbered pages keep Chinese labels; everything else is Pxx (never "PDF n").
    if (printedKnown && item && (item.label === '封面' || item.label === '未编号页')) return item.label;
    return `P${item?.printed ?? page}`;
  }
  /** Quiet chip label for all user-visible cite badges — always [Pxx], never "PDF n". */
  function pageChip(page: number) {
    const item = pageLabels.find(p => p.page === page);
    return `P${item?.printed ?? page}`;
  }
  function pageDescription(page: number) {
    const item = pageLabels.find(p=>p.page===page);
    return item?.printed != null ? `正文第 ${item.printed} 页（PDF 第 ${page} 页）` : `${pageLabel(page)}（PDF 第 ${page} 页）`;
  }

  const history = comparableHistory(reports, selected);
  const trendHistory = sequentialHistory(reports, selected);
  const defaultPrevious = priorYear(reports, selected);
  const periodCompare = buildPeriodCompare(reports, selected);
  const baselineOptions = reports.filter(r => r.id !== selected.id && filingType(r) === filingType(selected) && periodKey(r) < periodKey(selected) && r.metrics.length);
  const previous = (baselineId ? reports.find(r => r.id === baselineId) : undefined) ?? defaultPrevious;
  const baselineIsDefault = !baselineId || previous?.id === defaultPrevious?.id;
  const peers = analysis.peers ?? [];
  // A comparison inherits the weakest of the two parses; surface that on the pill.
  function confidenceOf(report: Report | undefined, m: MetricName) { return report?.metrics.find(x => x.metric === m)?.confidence; }
  const deltas = metricNames.map(m => {
    const currentConf = confidenceOf(selected, m), priorConf = confidenceOf(previous, m);
    const weakest = [currentConf, priorConf].filter((n): n is number => n !== undefined);
    const metricRow = selected.metrics.find(x => x.metric === m);
    const currentVal = value(selected, m);
    const crossPrior = value(previous, m);
    const yoy = baselineIsDefault
      ? resolveYoy(currentVal, {
        disclosedPrior: metricRow?.prior_value,
        disclosedYoyPct: metricRow?.yoy_pct,
        crossReportPrior: crossPrior,
        metric: m,
      })
      : describeYoy(currentVal, crossPrior);
    const priorVal = baselineIsDefault
      ? resolveMetricPrior(currentVal, {
        disclosedPrior: metricRow?.prior_value,
        disclosedYoyPct: metricRow?.yoy_pct,
        crossReportPrior: crossPrior,
        metric: m,
      })
      : crossPrior;
    const detail = currentVal !== undefined && yoy
      ? metricYoyDetail(m, currentVal, priorVal, priorVal !== undefined ? currentVal - priorVal : undefined)
      : undefined;
    return {
      metric: m,
      amount: yoy && !yoy.naPercent ? yoy.pct : undefined,
      yoy,
      detail,
      confidence: weakest.length ? Math.min(...weakest) : undefined,
    };
  });
  const changes = deltas.filter(d => d.amount !== undefined).sort((a,b) => Math.abs(b.amount!) - Math.abs(a.amount!));
  const metricRelationships = buildMetricRelationships(selected, {
    previous: previous ?? null,
    preferDisclosedYoy: baselineIsDefault,
  });
  const revenue = value(selected, 'revenue'), profit = value(selected, 'net_profit');
  const pr = value(previous,'revenue'), pp = value(previous,'net_profit');
  const bridge = revenue !== undefined && profit !== undefined && pr !== undefined && pp !== undefined ? profitBridge(revenue, profit, pr, pp) : null;
  const peerCodes = [...new Set(peers.map(p => p.code))];
  const profitRanks = peers.filter(p => p.metric === 'roe');
  const roe = value(selected,'roe');
  // Report the ordinal position inside the covered sample; a percentile reads as a grade.
  function standing(rows: Peer[], self: number | undefined) {
    if (self === undefined || rows.length < 2 || !rows.some(r => r.code === selected.code)) return undefined;
    return { rank: rows.filter(r => r.value > self).length + 1, total: rows.length };
  }
  const profitStanding = standing(profitRanks, roe);
  const growthRanks = peers.filter(p => p.metric === 'revenue_growth');
  const selfGrowth = growthRanks.find(p => p.code === selected.code)?.value;
  const growthStanding = standing(growthRanks, selfGrowth);
  const findings = keyFindings(reports, selected);
  const verdictGenerating = verdictStatus === 'loading';
  const flaggedMoves = changes.filter(d => Math.abs(d.amount!) >= 30);
  const skillDepthModules = industryAttributionModules(selected.industry);
  const industryDepthMode = Boolean(skillDepthModules?.length);
  const depthModulePool = expandAttributionModulePool(skillDepthModules);
  // Prefer filled primary dims; if all primary empty/limited, surface secondary angles.
  const depthModuleDefs = selectDisplayAttributionModules(
    depthModulePool,
    verdict?.modules ?? [],
    { maxDisplay: 5 },
  );
  const compactModuleIds = new Set(
    industryDepthMode
      ? depthModulePool.map((m) => m.id)
      : ['business', 'attribution', 'anomalies'],
  );
  function aiModule(id: string) {
    const ai = verdict?.modules.find(m => m.id === id);
    if (!ai?.conclusion) return { text: '', sourceRef: [] as Citation[] };
    // Old payloads may still embed 【En】 or pile sourceRef chips; rewrite for inline [Pxx].
    const text = embedAttributionPageCites(ai.conclusion, ai.sourceRef);
    return { text, sourceRef: uniqueCitationsByPage(ai.sourceRef) };
  }
  function computedHeadline(id: string) {
    if (industryDepthMode) return { text: '', sourceRef: [] as Citation[] };
    if (id === 'attribution' && bridge) {
      const cite = metricCitation('net_profit');
      return { text: attributionConclusion(bridge), sourceRef: cite ? [cite] : [] };
    }
    if (id === 'anomalies') {
      const text = anomaliesConclusion(flaggedMoves.map(d => ({ metric: d.metric, amount: d.amount!, label: d.yoy?.label })), changes.length);
      if (text) {
        const cites = flaggedMoves.flatMap(d => { const c = metricCitation(d.metric); return c ? [c] : []; });
        return { text, sourceRef: cites };
      }
    }
    if (id === 'history') {
      const text = historyConclusion(history);
      if (text) return { text, sourceRef: [] as Citation[] };
    }
    if (id === 'peers') {
      const text = peersConclusion([
        ...(profitStanding ? [{ ...profitStanding, label: 'ROE' }] : []),
        ...(growthStanding ? [{ ...growthStanding, label: '营收同比' }] : []),
      ]);
      if (text) return { text, sourceRef: [] as Citation[] };
    }
    return { text: '', sourceRef: [] as Citation[] };
  }
  function moduleHeadline(id: string) {
    const ai = aiModule(id);
    const computed = computedHeadline(id);
    if (industryDepthMode || compactModuleIds.has(id)) return ai.text ? ai : computed;
    return computed.text ? computed : ai;
  }
  function moduleHasBody(id: string) {
    if (industryDepthMode) return false;
    if (id === 'history') return history.length >= 2;
    if (id === 'peers') return peerCodes.length > 0;
    return false;
  }
  function moduleLabel(id: string) {
    const fromSkill = depthModuleDefs.find((m) => m.id === id)?.title
      || depthModulePool.find((m) => m.id === id)?.title;
    if (fromSkill) return clampAttributionTitle(fromSkill);
    const fromVerdict = verdict?.modules.find((m) => m.id === id)?.title;
    return fromVerdict ? clampAttributionTitle(fromVerdict) : id;
  }
    function pickedCard(id: string) {
    return overviewPick?.cardId === id ? ' cd-focus-picked' : '';
  }
  // A single click only jumps inside the left column; enlarging stays explicit.
  /** Widen source pane for PDF reading (~40%). Gutters already allow manual tweak. */
  function widenSourceForPdf(targetPct = SOURCE_WIDE) {
    setSourceCollapsed(false);
    setMobilePane('sources');
    // Exit legacy drawer mode if somehow open — width resize replaces 展开/收起.
    if (sourceDrawerOpen) setSourceDrawerOpen(false);
    setColRatios((prev) => {
      const source = Math.min(52, Math.max(targetPct, prev.source));
      if (chatCollapsed) {
        return { source, middle: Math.max(28, 100 - source), chat: prev.chat };
      }
      const chat = Math.min(prev.chat, Math.max(18, 100 - source - 32));
      const middle = Math.max(28, 100 - source - chat);
      return { source, middle, chat: 100 - source - middle };
    });
  }

  function restoreSourceDefault() {
    setSourceCollapsed(false);
    if (sourceDrawerOpen) setSourceDrawerOpen(false);
    setColRatios((prev) => {
      const source = SOURCE_DEFAULT;
      if (chatCollapsed) {
        return { source, middle: Math.max(28, 100 - source), chat: prev.chat };
      }
      const chat = Math.min(Math.max(prev.chat, 18), Math.max(18, 100 - source - 32));
      const middle = Math.max(28, 100 - source - chat);
      return { source, middle, chat: 100 - source - middle };
    });
  }
  function toggleSourceWidth() {
    if (colRatios.source > SOURCE_DEFAULT + 2) restoreSourceDefault();
    else widenSourceForPdf(SOURCE_WIDE);
  }

  function clearPdfSearchHighlight() {
    setSearchHighlight(null);
    setPdfSearchOpen(false);
  }
  function runPdfSearch(raw: string) {
    setPdfSearch(raw);
    const needle = raw.trim();
    if (!needle) {
      setPdfSearchHits([]);
      setPdfSearchOpen(false);
      setSearchHighlight(null);
      return;
    }
    const norm = (s: string) => s.replace(/\s/g, '').toLowerCase();
    const n = norm(needle);
    const hits: { page: number; snippet: string }[] = [];
    for (const p of outline.pages) {
      const content = p.content || '';
      if (!content) continue;
      const matched = content.includes(needle) || norm(content).includes(n);
      if (!matched) continue;
      let snippet: string;
      const idx = content.indexOf(needle);
      if (idx >= 0) {
        const start = Math.max(0, idx - 18);
        const end = Math.min(content.length, idx + needle.length + 18);
        snippet = `${start > 0 ? '…' : ''}${content.slice(start, end).replace(/\s+/g, ' ').trim()}${end < content.length ? '…' : ''}`;
      } else {
        snippet = content.replace(/\s+/g, ' ').trim().slice(0, 42) + (content.length > 42 ? '…' : '');
      }
      hits.push({ page: p.page, snippet });
      if (hits.length >= 40) break;
    }
    setPdfSearchHits(hits);
    setPdfSearchOpen(true);
  }
  function goPdfSearchHit(hit: { page: number; snippet: string }) {
    const quote = pdfSearch.trim();
    if (!quote) return;
    readingPosition.current = null;
    scrollPageSync.current = false;
    // Search must not enter cite queue — clear cite paint only so blue search mark is visible.
    setHighlight('');
    setCitedMetric(null);
    setResolvedPage(null);
    setSourcePage(hit.page);
    setPdfJumpNonce((n) => n + 1);
    setSearchHighlight({ page: hit.page, quote });
    setPdfSearchOpen(false);
    widenSourceForPdf(SOURCE_WIDE);
    if (sourceMode === 'text') {
      window.setTimeout(() => sourceRef.current?.querySelector('mark')?.scrollIntoView({ block: 'center', behavior: 'smooth' }), 80);
    }
  }
  function cite(c: Citation, expand = false, metric: MetricName | null = null) {
    readingPosition.current = null; scrollPageSync.current = false;
    clearPdfSearchHighlight();
    setSourcePage(c.page); setPdfJumpNonce((n) => n + 1); setHighlight(c.quote); setResolvedPage(null); setCitedMetric(metric);
    widenSourceForPdf(SOURCE_WIDE);
    if (sourceMode === 'text' || !c.quote) {
      window.setTimeout(() => sourceRef.current?.scrollTo({ top: 0, behavior: 'smooth' }), 40);
    }
  }
  function metricCitation(m: MetricName, report = selected) { const item = report.metrics.find(x => x.metric === m); return item?.source_page ? { page: item.source_page, quote: item.source_label ?? labels[m] } : null; }
  function footnote(m: MetricName) { const c = metricCitation(m); return c && <button className="cd-cite" onClick={(e) => { e.stopPropagation(); cite(c, false, m); }} onDoubleClick={(e) => { e.stopPropagation(); cite(c, true, m); }} title={`单击定位原文，跳转PDF第 ${c.page} 页`}>[{pageChip(c.page)}]</button>; }
  function compareCite(cell: PeriodCompareCell, metric: MetricName) {
    if (cell.page == null || cell.value === undefined) return;
    const c: Citation = { reportId: cell.reportId, companyName: selected.company_name, period: cell.period ?? undefined, code: selected.code, page: cell.page, quote: cell.quote ?? labels[metric] };
    if (!c.reportId || c.reportId === selected.id) cite(c, false, metric);
    else jumpCitation(c);
  }
  function comparePageChip(cell: PeriodCompareCell) {
    if (cell.page == null) return '';
    if (!cell.reportId || cell.reportId === selected.id) return pageChip(cell.page);
    return `P${cell.page}`;
  }
  function periodCompareValue(cell: PeriodCompareCell, metric: MetricName) {
    if (cell.value === undefined) return <span className="cd-period-empty">暂无</span>;
    if (cell.page == null) return <span>{format(cell.value, metric)}</span>;
    const cross = Boolean(cell.reportId && cell.reportId !== selected.id);
    const hover = cross ? `打开 ${[cell.period, `第 ${cell.page} 页`].filter(Boolean).join(' ')} 原文` : `单击定位原文，跳转PDF第 ${cell.page} 页`;
    return <button type="button" className={`cd-period-value${cross ? ' cd-cite-cross' : ''}`} onClick={(e) => { e.stopPropagation(); compareCite(cell, metric); }} title={hover}>{format(cell.value, metric)}<span className="cd-cite">[{comparePageChip(cell)}]</span></button>;
  }
  const citedItem = citedMetric ? selected.metrics.find(m => m.metric === citedMetric) : undefined;
  // Low confidence or an unverified value must be visible before the reader trusts it.
  const citedCaveat = citedItem && (citedItem.confidence < 0.8 || !citedItem.verified)
    ? `${citedItem.confidence < 0.8 ? `解析置信度 ${(citedItem.confidence * 100).toFixed(0)}%，可能取到了相邻列或附注值。` : ''}${citedItem.verified ? '' : '该数值尚未经人工复核。'}`
    : '';
  async function sendFeedback(metric: MetricName, verdict: 'correct' | 'wrong') {
    if (feedbackBusy) return;
    setFeedbackBusy(true); setFeedbackError('');
    // Optimistic: the reader's own verdict is local state either way.
    setFeedback(prev => ({ ...prev, [metric]: verdict }));
    try {
      const response = await fetch(`/api/reports/${encodeURIComponent(selected.id)}/feedback`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ metric, verdict, note: verdict === 'wrong' ? `读者在${pageDescription(sourcePage)}标记有误` : null }),
      });
      if (!response.ok) throw new Error();
    } catch { setFeedback(prev => { const next = { ...prev }; delete next[metric]; return next; }); setError('核验反馈没能提交，请稍后再试。'); }
    finally { setFeedbackBusy(false); }
  }
  function printedPage(c: Citation) {
    return pageLabels.find(p => p.page === c.page)?.printed ?? c.page;
  }
  function citeSource(c: Citation) {
    return {
      companyName: c.companyName || selected.company_name,
      period: c.period || period(selected),
      page: printedPage(c),
    };
  }
  function askOpenFiling(href: string, detail: ReactNode) {
    setJumpBlocked(false);
    setJumpAsk({ href, title: '在新标签页打开这份财报？', detail });
  }
  function filingTarget(c: Citation) {
    if (!c.reportId || c.reportId === selected.id) return null;
    const local = reports.find(r => r.id === c.reportId);
    const peer = analysis.peers?.find(p => p.company_name === c.companyName);
    const code = (c.code && /^\d{6}$/.test(c.code) ? c.code : '')
      || local?.code
      || peer?.code
      || ((!c.companyName || c.companyName === selected.company_name) ? selected.code : '');
    const token = local ? period(local) : c.period;
    const href = filingPageHref(code, token, { page: c.page, quote: c.quote });
    if (!href) return null;
    const name = local?.company_name ?? c.companyName ?? (code === selected.code ? selected.company_name : code);
    const who = code === selected.code ? '本公司' : name;
    const target = [who, token].filter(Boolean).join(' ');
    const detail = <>将打开{code === selected.code ? null : ' '}{jumpTargetLabel(target)} 财报。当前页面保持不变。</>;
    return { href, detail };
  }
  function jumpCitation(c: Citation, expand = false) {
    if (!c.reportId || c.reportId === selected.id) {
      cite(c, expand);
      return;
    }
    const target = filingTarget(c);
    if (target) {
      askOpenFiling(target.href, target.detail);
      return;
    }
    setJumpBlocked(false);
    setJumpAsk({
      href: '',
      title: '暂时无法打开这份财报',
      detail: <>还找不到 {jumpTargetLabel([c.companyName ?? '该公司', c.period].filter(Boolean).join(' '))} 的页面链接。当前页面保持不变。</>,
    });
  }
  function citationLink(c: Citation, key: string | number) {
    const otherId = c.reportId && c.reportId !== selected.id ? c.reportId : undefined;
    const hover = citeHoverText(citeSource(c));
    return (
      <button
        type="button"
        className={`cd-cite cd-answer-ref${otherId ? ' cd-cite-cross' : ''}`}
        key={key}
        aria-label={hover}
        onClick={() => jumpCitation(c)}
        onDoubleClick={() => jumpCitation(c, true)}
        onPointerEnter={(event) => placeCiteTip(event.currentTarget)}
        onFocus={(event) => placeCiteTip(event.currentTarget)}
      >
        [{pageChip(c.page)}]
        <span className="cd-cite-tip" role="tooltip">{hover}</span>
      </button>
    );
  }
  function confirmJumpAsk() {
    if (!jumpAsk?.href) {
      setJumpAsk(null);
      setJumpBlocked(false);
      return;
    }
    // Do not pass noopener/noreferrer as windowFeatures: browsers then return
    // null even when the tab opened, which falsely keeps this dialog open.
    const opened = window.open(jumpAsk.href, '_blank');
    if (!opened) {
      setJumpBlocked(true);
      return;
    }
    opened.opener = null;
    setJumpAsk(null);
    setJumpBlocked(false);
  }
  function renderModuleCites(text: string, cites: Citation[]) {
    let prevPage: number | null = null;
    return tokenizeAnswerCites(text).map((token, i) => {
      if (token.kind === 'text') {
        if (!token.text) return null;
        prevPage = null;
        return <Fragment key={i}>{token.text}</Fragment>;
      }
      const c = matchAnswerCitation(token, cites, pageLabel);
      if (!c) return null;
      if (prevPage === c.page) return null;
      prevPage = c.page;
      return citationLink(c, i);
    });
  }
    function renderCiteChunk(message: Message) {
    let prevCiteId: string | null = null;
    return (chunk: string) => tokenizeAnswerCites(chunk).map((token, i) => {
      if (token.kind === 'text') {
        if (!token.text.trim()) return token.text ? <Fragment key={i}>{token.text}</Fragment> : null;
        prevCiteId = null;
        return <Fragment key={i}>{token.text}</Fragment>;
      }
      const c = matchAnswerCitation(token, message.citations, pageLabel);
      if (!c) { prevCiteId = null; return <span className="cd-note" key={i}>{token.raw}（待核验）</span>; }
      const citeKey = `${c.reportId ?? ''}:${c.page}`;
      if (citeKey === prevCiteId) return null;
      prevCiteId = citeKey;
      return citationLink(c, i);
    });
  }
  function answerSources(message: Message) {
    return uniqueAnswerSources(message.text, message.citations, pageLabel);
  }
  function focusModule(id: string) { if (sourceDrawerOpen) closeSource(); setFocused(id); setMobilePane('dashboard'); window.setTimeout(() => document.getElementById(`cd-${id}`)?.scrollIntoView({ behavior:'smooth', block:'center' }), 80); }
  useEffect(() => { sourcePageRef.current = sourcePage; }, [sourcePage]);
  useEffect(() => {
    return () => {
      /* Detail unmount must NOT end global voice — only abort local TTS and clear handler. */
      voiceTtsAbortRef.current?.abort();
      voiceTtsAbortRef.current = null;
      voiceSpeakRef.current = false;
      // Local barge-in ASR only (global listen lives in provider).
      pcmCaptureRef.current?.stop();
      pcmCaptureRef.current = null;
      asrSessionRef.current?.close();
      asrSessionRef.current = null;
      voice.setUtteranceHandler(null);
      // Mic/float may continue on home; chat messages stay on this report (unmounted).
      if (!voiceHandoffHomeRef.current) {
        // Soft page leave without handoff: do not force-end; provider keeps going if still active.
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => { outlineRef.current = outline; }, [outline]);
  // Only mirror ask busy into the voice session while voice is active.
  // Otherwise typed send (加入AI分析 → 发送) would set busy and used to pop the float.
  useEffect(() => {
    voice.setBusy(Boolean(voiceSession && asking));
  }, [asking, voiceSession, voice]);

  useLayoutEffect(() => {
    const wasActive = voiceApiRef.current.active;
    voiceApiRef.current = voice;
    if (wasActive && !voice.active) {
      voiceConvRef.current = false;
      abortInFlightAsk('user-stop');
      voiceRequestRef.current?.abort();
      voiceTtsAbortRef.current?.abort();
      voiceTtsAbortRef.current = null;
      releaseVoiceIo();
    }
  });

  // Current report only; same warning predicate as the red audit banner below.
  useLayoutEffect(() => {
    voice.setReportAuditRisk(hasReportAuditRisk(selected));
    return () => voice.setReportAuditRisk(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected.id, selected.audit_opinion_kind]);

  function onFeedbackState(open: boolean) {
    if (open) {
      abortInFlightAsk('user-stop');
      voiceTtsAbortRef.current?.abort();
      voiceTtsAbortRef.current = null;
      voiceSpeakRef.current = false;
      voiceGenRef.current += 1;
      stopVoiceSession();
      voice.stopMic();
      voice.setSpeaking(false);
      voice.setBusy(false);
      voice.setSuppressAutoListen(true);
      busyRef.current = false;
      setAsking(false);
      setJumpAsk(null);
    } else {
      voiceTtsAbortRef.current?.abort();
      voiceTtsAbortRef.current = null;
      voice.setSpeaking(false);
      voice.setSuppressAutoListen(false);
      if (voiceConvRef.current) resumeVoiceConversation();
    }
  }
  useLayoutEffect(() => { feedbackStateHandlerRef.current = onFeedbackState; });
  useEffect(() => subscribeFeedbackState(open => feedbackStateHandlerRef.current(open)), []);

  // ASR homophone lexicon from current report company / industry.
  useEffect(() => {
    voice.setAsrCorrectContext({
      companyName: selected.company_name,
      companyCode: selected.code,
      industry: selected.industry,
    });
    return () => {
      voice.setAsrCorrectContext(null);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected.company_name, selected.code, selected.industry]);

  // Register detail utterance handler with the GLOBAL voice session.
  useEffect(() => {
    const handler = async (text: string): Promise<VoiceUtteranceResult> => {
      voiceConvRef.current = true;
      voiceUtteranceHandledRef.current = false;
      await handleVoiceUtteranceRef.current(text);
      // Detail owns resume/end via resumeVoiceConversation / endVoiceConversation.
      return { action: 'hold' };
    };
    voice.setUtteranceHandler(handler);
    if (voice.active) {
      voiceConvRef.current = true;
      // Arrived from home with live session — ensure listening continues.
      if (!voice.listening && !voice.speaking && !voice.busy) {
        const t = window.setTimeout(() => voice.resumeListen(), 350);
        return () => {
          window.clearTimeout(t);
          voice.setUtteranceHandler(null);
        };
      }
    }
    return () => {
      voice.setUtteranceHandler(null);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!selected?.id) return;
    postClientAudit({
      eventType: 'visit',
      reportId: selected.id,
      companyCode: selected.code,
      conversationId: conversationIds.current.get(selected.id) ?? null,
      detail: { period: period(selected), reportType: selected.report_type ?? null },
    });
  }, [selected?.id]);
  useEffect(() => {
    if (!(voiceSession || voiceMode || voiceListening || voiceSpeaking)) return;
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key !== 'Escape') return;
      ev.preventDefault();
      endVoiceConversation();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [voiceSession, voiceMode, voiceListening, voiceSpeaking]);

  function resizeComposer() {
    const el = questionRef.current;
    if (!el) return;
    el.style.height = 'auto';
    const min = 40;
    const max = 180;
    el.style.height = `${Math.min(max, Math.max(min, el.scrollHeight))}px`;
  }

  function clearVoiceFinalTimer() {
    if (voiceFinalTimerRef.current != null) {
      window.clearTimeout(voiceFinalTimerRef.current);
      voiceFinalTimerRef.current = null;
    }
  }

  /** Per-turn listen timers: no-speech and waveform-silence endpoint. */
  function clearVoiceTurnTimers() {
    if (voiceNoSpeechTimerRef.current != null) {
      window.clearTimeout(voiceNoSpeechTimerRef.current);
      voiceNoSpeechTimerRef.current = null;
    }
    if (voiceEndpointTimerRef.current != null) {
      window.clearTimeout(voiceEndpointTimerRef.current);
      voiceEndpointTimerRef.current = null;
    }
    if (bargeArmTimerRef.current != null) {
      window.clearTimeout(bargeArmTimerRef.current);
      bargeArmTimerRef.current = null;
    }
    silenceEndpointRef.current?.stop();
  }

  /** Release mic / ASR / TTS without touching conversation state. */
  function releaseVoiceIo() {
    clearVoiceFinalTimer();
    clearVoiceTurnTimers();
    pcmCaptureRef.current?.stop();
    pcmCaptureRef.current = null;
    asrSessionRef.current?.close();
    asrSessionRef.current = null;
    const tts = voiceTtsAbortRef.current;
    voiceTtsAbortRef.current = null;
    tts?.abort();
  }

  /** Hard stop: release mic, close ASR, abort TTS, clear listening UI. Does not end the conversation by itself. */
  function endVoiceMode() {
    voiceGenRef.current += 1; // invalidate in-flight ASR callbacks / timers
    releaseVoiceIo();
    voice.setSuppressAutoListen(false);
    voiceSpeakRef.current = false;
    voicePartialRef.current = '';
    setVoicePartial('');
    setVoiceListening(false);
    setVoiceSpeaking(false);
    setVoiceMode(false);
  }

  /** End the continuous voice conversation (user stop, farewell, idle). */
  function endVoiceConversation(toast?: string) {
    voiceConvRef.current = false;
    voiceEmptyTurnsRef.current = 0;
    voiceEarlyJumpRef.current = false;
    voiceHandoffHomeRef.current = false;
    sectionReadRef.current = null;
    voiceAnswerStyleRef.current = null;
    endVoiceMode();
    voice.end(toast);
    if (toast) setQuietToast({ text: toast, at: Date.now() });
  }

  /** After a turn (answer read / nav / empty): listen again while the conversation is on. */
  function resumeVoiceConversation() {
    if (isFeedbackDrawerOpen()) return;
    if (!voiceConvRef.current || !voiceApiRef.current.active) {
      endVoiceMode();
      return;
    }
    voiceApiRef.current.resumeListen();
  }


  function stopVoiceSession(opts?: { finalize?: boolean }) {
    clearVoiceFinalTimer();
    clearVoiceTurnTimers();
    pcmCaptureRef.current?.stop();
    pcmCaptureRef.current = null;
    if (opts?.finalize) asrSessionRef.current?.stop();
    else asrSessionRef.current?.close();
    asrSessionRef.current = null;
    voice.setSuppressAutoListen(false);
    setVoiceListening(false);
  }

  /** Record the first voice citation. Jump only when the reader left auto-jump on, and only inside this report. */
  function offerVoiceJump(target: Citation) {
    lastVoiceCiteRef.current = target;
    setVoiceJumpHint(target);
    if (!readReaderPrefs().voiceCiteJump) return;
    if (target.reportId && target.reportId !== activeId.current) return;
    revealVoiceCitation(target);
  }

  /** Same path as clicking an in-answer [Pxx] / 参考来源 chip. */
  function revealVoiceCitation(c: Citation, allowCrossReport = false) {
    if (isFeedbackDrawerOpen()) return;
    if (c.reportId && c.reportId !== activeId.current && !allowCrossReport) {
      setVoiceJumpHint(c); // Automatic evidence may suggest a source, never open a cross-report dialog.
      return;
    }
    lastVoiceCiteRef.current = c;
    setSourceMode('pdf');
    setSourceCollapsed(false);
    setMobilePane('sources');
    jumpCitation(c);
  }

  function cancelSectionRead() {
    if (!sectionReadRef.current) {
      sectionReadRef.current = null;
      return;
    }
    sectionReadRef.current = null;
    const prior = voiceTtsAbortRef.current;
    voiceTtsAbortRef.current = null;
    prior?.abort();
    setVoiceSpeaking(false);
    stopVoiceSession();
  }

  /** Short confirm TTS that keeps the continuous voice session listening afterward. */
  function speakVoiceConfirm(line: string, opts?: { resume?: boolean; listen?: boolean }) {
    const resume = opts?.resume !== false;
    const prior = voiceTtsAbortRef.current;
    voiceTtsAbortRef.current = null;
    prior?.abort();
    const abort = new AbortController();
    voiceTtsAbortRef.current = abort;
    voiceSpeakRef.current = false;
    setVoiceSpeaking(true);
    if (voiceConvRef.current && opts?.listen !== false && !isFeedbackDrawerOpen()) {
      voice.stopMic();
      void armBargeInAsr('speaking');
    }
    void speakAnswer(line, abort.signal)
      .catch(() => undefined)
      .finally(() => {
        if (voiceTtsAbortRef.current !== abort) return;
        voiceTtsAbortRef.current = null;
        setVoiceSpeaking(false);
        stopVoiceSession(); // drop armed barge ASR before provider listen
        if (isFeedbackDrawerOpen()) { voice.setSuppressAutoListen(true); return; }
        if (resume && voiceConvRef.current) resumeVoiceConversation();
      });
  }

  function jumpToPageHighlight(page: number, quote: string, toast: string) {
    readingPosition.current = null;
    pageEnter.current = 'start';
    scrollPageSync.current = false;
    setSourceMode('pdf');
    setSourceCollapsed(false);
    setMobilePane('sources');
    sourcePageRef.current = page;
    setSourcePage(page);
    setPdfJumpNonce(n => n + 1);
    setHighlight(quote || '');
    setSearchHighlight(null);
    setVoiceJumpHint(null);
    setQuietToast({ text: toast, at: Date.now() });
  }

  function startSectionRead(chunks: { page: number; text: string }[], title: string) {
    if (!chunks.length) {
      speakVoiceConfirm('没找到这一节的正文');
      return;
    }
    const gen = voiceGenRef.current + 1;
    voiceGenRef.current = gen;
    sectionReadRef.current = { gen, chunks, index: 0 };
    const first = chunks[0]!;
    jumpToPageHighlight(first.page, title.slice(0, 24), `开始朗读 · 第 ${first.page} 页`);
    void runSectionReadStep(gen);
  }

  async function runSectionReadStep(gen: number) {
    const job = sectionReadRef.current;
    if (!job || job.gen !== gen) return;
    const chunk = job.chunks[job.index];
    if (!chunk) {
      cancelSectionRead();
      setQuietToast({ text: '本节朗读结束', at: Date.now() });
      if (voiceConvRef.current) resumeVoiceConversation();
      return;
    }
    jumpToPageHighlight(chunk.page, chunk.text.slice(0, 24), `朗读第 ${chunk.page} 页`);
    const prior = voiceTtsAbortRef.current;
    voiceTtsAbortRef.current = null;
    prior?.abort();
    const abort = new AbortController();
    voiceTtsAbortRef.current = abort;
    voiceSpeakRef.current = false;
    setVoiceSpeaking(true);
    if (voiceConvRef.current) {
      voice.stopMic();
      void armBargeInAsr('speaking');
    }
    try {
      await speakAnswer(chunk.text, abort.signal);
    } catch { /* ignore */ }
    if (voiceTtsAbortRef.current !== abort) return;
    voiceTtsAbortRef.current = null;
    setVoiceSpeaking(false);
    stopVoiceSession(); // natural chunk end: clear barge before next chunk / listen
    const latest = sectionReadRef.current;
    if (!latest || latest.gen !== gen) {
      if (voiceConvRef.current) resumeVoiceConversation();
      return;
    }
    latest.index += 1;
    if (latest.index >= latest.chunks.length) {
      cancelSectionRead();
      setQuietToast({ text: '本节朗读结束', at: Date.now() });
      if (voiceConvRef.current) resumeVoiceConversation();
      return;
    }
    await runSectionReadStep(gen);
  }

  /** Flip the PDF for next / prev / last / goto. Returns the confirmation line (never throws). */
  function applyPageNav(intent: PageNavCommand): string {
    const labels = outlineRef.current.pageLabels ?? [];
    const pages = (labels.length
      ? labels.map(p => p.page)
      : outlineRef.current.pages.map(p => p.page)).filter((p, i, arr) => arr.indexOf(p) === i).sort((a, b) => a - b);
    const cur = sourcePageRef.current;
    let target = cur;
    let line = '';
    if (intent.kind === 'next') {
      const nextPage = pages.find(p => p > cur);
      if (nextPage == null && pages.length) {
        lastVoicePageNavRef.current = { kind: 'next', at: Date.now() };
        return '已经是最后一页了';
      }
      target = nextPage ?? (cur + 1);
      lastVoicePageNavRef.current = { kind: 'next', at: Date.now() };
    } else if (intent.kind === 'prev') {
      const before = pages.filter(p => p < cur);
      if (!before.length && cur <= 1) {
        lastVoicePageNavRef.current = { kind: 'prev', at: Date.now() };
        return '已经是第一页了';
      }
      target = before.length ? before[before.length - 1]! : Math.max(1, cur - 1);
      lastVoicePageNavRef.current = { kind: 'prev', at: Date.now() };
    } else if (intent.kind === 'last') {
      if (!pages.length) return '还没有加载页面，稍后再试';
      target = pages[pages.length - 1]!;
    } else {
      // goto does not seed 「继续」 — only next/prev do.
      const res = resolveGotoPage(intent.page, { pdfPages: pages, printed: labels });
      if (res.page == null) return res.message;
      target = res.page;
      line = res.message;
    }
    readingPosition.current = null;
    pageEnter.current = 'start';
    scrollPageSync.current = false;
    sourcePageRef.current = target;
    setSourceMode('pdf');
    setSourceCollapsed(false);
    setMobilePane('sources');
    setSourcePage(target);
    setPdfJumpNonce(n => n + 1);
    setHighlight('');
    setSearchHighlight(null);
    setVoiceJumpHint(null);
    return line || `已跳到${pageLabel(target).startsWith('P') ? ` ${pageLabel(target)}` : `第 ${target} 页`}`;
  }

  /**
   * ONE dispatcher for the local command pack. Typed chat input and ASR transcripts
   * both land here (same parse in lib/voice/local-command, same handlers, same refs:
   * 12s 「继续」 window, zoom, style, …). Differences are only presentation:
   *  - typed: user line + short local reply in chat; never calls AI, never opens the
   *    voice float; speaks only when a voice session is already running.
   *  - voice: toast / spoken confirm, then resume listening (original behaviour).
   */
  function runLocalCommand(cmd: LocalCommand, text: string, source: LocalCommandSource) {
    const typed = source === 'typed';
    const inSession = voiceConvRef.current || voice.active;
    const canSpeak = !typed || inSession;
    if (!typed) { voicePartialRef.current = ''; setVoicePartial(''); }
    const toast = (t: string) => setQuietToast({ text: t, at: Date.now() });
    /** Echo into chat. Never while an answer streams / history restores (would corrupt the last message). */
    const chatEcho = (line: string) => {
      if (busyRef.current || !memoryReady.current) { toast(line); return; }
      setMessages(m => [...m, { role: 'user', text, ask: { question: text }, local: true }, { role: 'assistant', text: line, local: true }]);
    };
    if (typed) setQuestion('');
    const out = (line: string, o: { toast?: boolean; speak?: boolean; resume?: boolean; chat?: boolean } = {}) => {
      if (o.toast && !typed) toast(line);
      if (typed || o.chat) chatEcho(line);
      if (o.speak && canSpeak) speakVoiceConfirm(line);
      else if (o.resume && !typed) resumeVoiceConversation();
    };

    switch (cmd.kind) {
      case 'tts-pause': {
        const ok = pauseVoiceTts();
        const line = ok ? '已暂停朗读' : '现在没有在朗读';
        out(line, { toast: true });
        // Keep mic open — do not end session. If nothing was speaking, just resume listen.
        if (ok) setVoiceSpeaking(false);
        stopVoiceSession(); // clear local barge ASR before provider listen
        if (voiceConvRef.current) resumeVoiceConversation();
        return;
      }
      case 'tts-resume':
      case 'tts-resume-bare': {
        if (cmd.kind === 'tts-resume-bare') cancelSectionRead();
        // Prefer TTS resume; do not steal from page-nav (接着念 ≠ 继续).
        const can = isVoiceTtsPaused() || hasVoiceTtsPlayback();
        const ok = can && resumeVoiceTts();
        if (ok) {
          setVoiceSpeaking(true);
          if (voiceConvRef.current) {
            voice.stopMic();
            void armBargeInAsr('speaking');
          }
          out('继续朗读', { toast: true });
        } else {
          out('没有可继续的朗读', { toast: true });
          if (voiceConvRef.current) resumeVoiceConversation();
        }
        return;
      }
      case 'style': {
        cancelSectionRead();
        voiceAnswerStyleRef.current = cmd.style;
        const line = voiceStyleConfirmLine(cmd.style);
        // Spoken answers only — typed answers keep their normal length.
        if (typed && !inSession) { out(`${line}（对语音问答生效）`); return; }
        out(line, { toast: true, speak: true });
        return;
      }
      case 'layout': {
        let line: string;
        if (cmd.layout === 'collapse-mid') {
          const gate = paneCollapseGate({ source: sourceCollapsed, middle: middleCollapsed, chat: chatCollapsed });
          if (!middleCollapsed && gate.canCollapseMiddle) {
            middleShareRef.current = colRatios.middle;
            setMiddleCollapsed(true);
            setMobilePane(chatCollapsed ? 'sources' : 'chat');
            line = '已收起概览';
          } else if (middleCollapsed) {
            line = '概览已收起';
          } else {
            line = '至少保留一栏展开';
          }
        } else {
          setMiddleCollapsed(false);
          setMobilePane('dashboard');
          line = '已展开概览';
        }
        out(line, { toast: true, resume: true });
        return;
      }
      case 'zoom': {
        const prev = pdfZoomRef.current;
        const next = nextPdfZoom(prev, cmd.zoom);
        pdfZoomRef.current = next;
        setPdfZoom(next);
        const pct = Math.round(next * 100);
        const atLimit = next === prev && (cmd.zoom.kind === 'in' || cmd.zoom.kind === 'out');
        const line = atLimit ? (cmd.zoom.kind === 'in' ? `已经是最大了 · ${pct}%` : `已经是最小了 · ${pct}%`)
          : cmd.zoom.kind === 'in' ? `已放大到 ${pct}%`
          : cmd.zoom.kind === 'out' ? `已缩小到 ${pct}%`
          : cmd.zoom.kind === 'fit' ? '已适合宽度'
          : '已恢复实际大小';
        out(line, { toast: true, resume: true });
        return;
      }
      case 'cite': {
        const citeTarget = lastVoiceCiteRef.current ?? voiceJumpHint;
        if (citeTarget?.page) {
          revealVoiceCitation(citeTarget, true);
          out(`出处在第 ${citeTarget.page} 页`, { toast: true, resume: true });
        } else {
          out(VOICE_CITE_MISSING_LINE, { speak: true });
        }
        return;
      }
      case 'read-page-head': {
        cancelSectionRead();
        const page = sourcePageRef.current;
        const content = outlineRef.current.pages.find(p => p.page === page)?.content?.replace(/\s+/g, ' ').trim() ?? '';
        if (!content) { out('这一页没有可朗读的文字', { speak: true }); return; }
        const head = content.slice(0, 180);
        out(typed && !inSession ? `这一页开头：${head}` : head, { speak: true });
        return;
      }
      case 'read-section': {
        const hit = matchSection(cmd.query, outlineRef.current.outline, outlineRef.current.pages);
        if (!hit) { out('没找到这一节，没法朗读', { speak: true }); return; }
        if (!canSpeak) {
          // Typed, no voice session: no TTS — take the reader to the section instead.
          jumpToPageHighlight(hit.page, hit.highlight, `已跳到${hit.title}`.slice(0, 24));
          out(`已跳到${hit.title}（第 ${hit.page} 页）。要听朗读请用语音说「朗读${cmd.query}」`);
          return;
        }
        if (typed) chatEcho(`开始朗读：${hit.title}`);
        const chunks = buildSectionReadChunks(outlineRef.current.pages, hit);
        startSectionRead(chunks, hit.highlight || hit.title);
        return;
      }
      case 'toc-open': {
        const tocPage = findTocPage(outlineRef.current.pages);
        const first = outlineRef.current.outline[0];
        try {
          const details = document.querySelector('.cd-outline');
          if (details instanceof HTMLDetailsElement) details.open = true;
        } catch { /* ignore */ }
        let line: string;
        if (tocPage != null) {
          line = `已打开目录 · 第 ${tocPage} 页`;
          jumpToPageHighlight(tocPage, '目录', line);
        } else if (first) {
          line = `已打开提纲 · 第 ${first.page} 页`;
          jumpToPageHighlight(first.page, first.highlight || first.title, line);
        } else {
          line = '这份报告还没有目录';
          toast(line);
        }
        out(line, { resume: true });
        return;
      }
      case 'toc-jump': {
        cancelSectionRead();
        const hit = matchSection(cmd.query, outlineRef.current.outline, outlineRef.current.pages);
        if (!hit) { out('没找到这一节', { speak: true }); return; }
        const line = `已跳到${hit.title}`.slice(0, 24);
        jumpToPageHighlight(hit.page, hit.highlight, line);
        out(line, { resume: true });
        return;
      }
      case 'page-nav': {
        cancelSectionRead();
        const line = applyPageNav(cmd.nav);
        toast(line);
        out(line, { resume: true });
        return;
      }
      case 'home': {
        cancelSectionRead();
        const line = pickVoiceHomeLine();
        if (typed) { setClips([]); clearPendingSelection(); setPick(null); }
        setChatCollapsed(false);
        chatEcho(line);
        if (!canSpeak) { onBack(); return; }
        // Keep GLOBAL voice session; only leave the detail route.
        abortInFlightAsk('leave');
        const priorTts = voiceTtsAbortRef.current;
        voiceTtsAbortRef.current = null;
        priorTts?.abort();
        voice.stopMic();
        stopVoiceSession(); // local barge-in ASR only
        const abort = new AbortController();
        voiceTtsAbortRef.current = abort;
        voiceSpeakRef.current = false;
        setVoiceSpeaking(true);
        voiceHandoffHomeRef.current = true;
        // Keep mic session; conversational history stays with this report (not home).
        void speakAnswer(line, abort.signal)
          .catch(() => undefined)
          .finally(() => {
            if (voiceTtsAbortRef.current === abort) {
              voiceTtsAbortRef.current = null;
              setVoiceSpeaking(false);
            }
            onBack(); // provider float + session survive; home resumes listen
          });
        return;
      }
      case 'farewell': {
        cancelSectionRead();
        const line = pickVoiceFarewellLine();
        if (typed) { setClips([]); clearPendingSelection(); setPick(null); }
        setChatCollapsed(false);
        chatEcho(line);
        // Typed farewell outside a voice session is just a polite local reply — never opens the float.
        if (!canSpeak || !voiceConvRef.current) return;
        // Abort any in-flight ask / prior TTS so farewell is the last thing spoken.
        abortInFlightAsk('user-stop');
        const priorTts = voiceTtsAbortRef.current;
        voiceTtsAbortRef.current = null;
        priorTts?.abort();
        stopVoiceSession(); // mute mic — do not let TTS echo become another turn
        const abort = new AbortController();
        voiceTtsAbortRef.current = abort;
        voiceSpeakRef.current = false;
        setVoiceSpeaking(true);
        setVoiceMode(true);
        void speakAnswer(line, abort.signal)
          .catch(() => undefined)
          .finally(() => {
            if (voiceTtsAbortRef.current === abort) {
              voiceTtsAbortRef.current = null;
              setVoiceSpeaking(false);
            }
            // User-intent exit: no idle toast.
            endVoiceConversation();
          });
        return;
      }
    }
  }

  async function handleVoiceUtterance(raw: string) {
    if (voiceUtteranceHandledRef.current) return;
    voiceUtteranceHandledRef.current = true;
    clearVoiceTurnTimers();
    let text = raw.replace(/\s+/g, ' ').trim();
    text = correctAsrHomophones(text, {
      companyName: selected.company_name,
      companyCode: selected.code,
      industry: selected.industry,
    });
    voicePartialRef.current = text; setVoicePartial(text);
    if (!text) {
      if (!voiceConvRef.current) {
        endVoiceMode();
        return;
      }
      voiceEmptyTurnsRef.current += 1;
      if (voiceEmptyTurnsRef.current >= VOICE_IDLE_EMPTY_TURNS) {
        endVoiceConversation(VOICE_IDLE_EXIT_TOAST);
        return;
      }
      resumeVoiceConversation();
      return;
    }
    voiceEmptyTurnsRef.current = 0;

    // —— Shared local command pack (same dispatcher as typed input) ——
    if (isFeedbackDrawerOpen()) return;
    const cmd = parseLocalCommand(text, {
      lastPageNav: lastVoicePageNavRef.current,
      ttsPaused: isVoiceTtsPaused(),
    });
    if (cmd) {
      runLocalCommand(cmd, text, 'voice');
      return;
    }

    // New non-command utterance cancels continuous section read.
    cancelSectionRead();
    if (busyRef.current || !memoryReady.current) {
      // Previous answer still streaming / memory restoring: keep the conversation, listen again.
      setQuietToast({ text: '上一条还在处理，请稍后再说', at: Date.now() });
      resumeVoiceConversation();
      return;
    }
    voiceSpeakRef.current = true;
    voiceEarlyJumpRef.current = false;
    // Keep the float up (思考中…) for the whole conversation.
    setVoiceMode(voiceConvRef.current);
    voicePartialRef.current = ''; setVoicePartial('');
    setChatCollapsed(false);
    // Shared ask path: current-page focus + pre-highlight, same as typed send.
    void ask(text, { spoken: true });
    if (voiceConvRef.current) {
      voice.stopMic();
      void armBargeInAsr('asking');
    }
  }

  handleVoiceUtteranceRef.current = handleVoiceUtterance;

  /** Waveform button: start a continuous voice conversation (listen → ask → read → listen …). */
  async function startVoiceMode() {
    if (asking || memoryLoading || voiceListening) return;
    voiceConvRef.current = true;
    voiceEmptyTurnsRef.current = 0;
    voiceEarlyJumpRef.current = false;
    voiceHandoffHomeRef.current = false;
    await voice.start();
  }

  /**
   * Hard barge-in from the composer stop control: abort ask + TTS, then listen again.
   * Does not end the conversation — only 「结束语音」 / Escape does.
   */
  function bargeInFromVoice() {
    if (!voiceConvRef.current) {
      abortInFlightAsk('user-stop');
      endVoiceMode();
      return;
    }
    sectionReadRef.current = null;
    voiceSpeakRef.current = false; // ask()'s post-TTS path must not also resume
    abortInFlightAsk('user-stop');
    const tts = voiceTtsAbortRef.current;
    voiceTtsAbortRef.current = null;
    tts?.abort();
    stopVoiceSession(); // drop local barge ASR if any
    voice.setSpeaking(false);
    voice.resumeListen();
  }

  /**
   * While TTS is playing (and optionally while ask is streaming), keep a local ASR open.
   * Global provider mic stays stopped (speaking/busy); first meaningful partial aborts TTS/ask
   * and becomes the next utterance. Restores barge-in lost in the app-global session refactor.
   */
  async function armBargeInAsr(_mode: 'speaking' | 'asking') {
    if (!voiceConvRef.current || isFeedbackDrawerOpen() || voiceApiRef.current.micMuted) return;
    clearVoiceFinalTimer();
    clearVoiceTurnTimers();
    silenceEndpointRef.current?.reset();
    silenceEndpointRef.current = null;
    pcmCaptureRef.current?.stop();
    pcmCaptureRef.current = null;
    asrSessionRef.current?.close();
    asrSessionRef.current = null;
    voice.setSuppressAutoListen(true);

    const gen = ++voiceGenRef.current;
    voiceUtteranceHandledRef.current = false;
    voicePartialRef.current = '';
    setVoicePartial('');
    let barged = false;

    const takeOver = (seed: string) => {
      if (barged) return;
      barged = true;
      sectionReadRef.current = null;
      voiceSpeakRef.current = false;
      abortInFlightAsk('voice-takeover');
      const tts = voiceTtsAbortRef.current;
      voiceTtsAbortRef.current = null;
      tts?.abort();
      setVoiceSpeaking(false);
      if (seed.trim()) {
        voicePartialRef.current = seed;
        setVoicePartial(seed);
      }
      // After TTS stops, waveform silence decides when the next question is done.
      silenceEndpointRef.current?.markSpeechStarted();
      silenceEndpointRef.current?.setHasTranscript(Boolean(voicePartialRef.current.trim()));
      silenceEndpointRef.current?.start();
    };

    const finishBarge = (raw: string) => {
      clearVoiceFinalTimer();
      clearVoiceTurnTimers();
      silenceEndpointRef.current?.reset();
      silenceEndpointRef.current = null;
      pcmCaptureRef.current?.stop();
      pcmCaptureRef.current = null;
      asrSessionRef.current?.close();
      asrSessionRef.current = null;
      voice.setSuppressAutoListen(false);
      void handleVoiceUtterance(raw);
    };

    const armBargeSend = () => {
      if (gen !== voiceGenRef.current || !barged) return;
      if (!voicePartialRef.current.trim()) return;
      if (bargeArmTimerRef.current != null) return;
      bargeArmTimerRef.current = window.setTimeout(() => {
        bargeArmTimerRef.current = null;
        if (gen !== voiceGenRef.current || !barged) return;
        finishBarge(voicePartialRef.current);
      }, VOICE_SEND_COUNTDOWN_MS);
    };

    const cancelBargeArm = () => {
      if (bargeArmTimerRef.current != null) {
        window.clearTimeout(bargeArmTimerRef.current);
        bargeArmTimerRef.current = null;
      }
    };

    try {
      silenceEndpointRef.current = createSilenceEndpoint({
        // While TTS may still be winding down, ignore playback echo on the mic.
        echoAware: true,
        onSilence: () => {
          if (gen !== voiceGenRef.current || !barged) return;
          armBargeSend();
        },
        onSpeechResume: () => {
          if (gen !== voiceGenRef.current) return;
          cancelBargeArm();
        },
      });
      const session = openAsrSession((ev) => {
        if (gen !== voiceGenRef.current) return;
        if (ev.type === 'partial') {
          const raw = ev.text ?? '';
          voicePartialRef.current = raw;
          setVoicePartial(raw);
          if (!barged) {
            if (isMeaningfulBargePartial(raw)) {
              takeOver(raw);
            }
            return;
          }
          silenceEndpointRef.current?.setHasTranscript(Boolean(raw.trim()));
        }
        if (ev.type === 'final') {
          const raw = ev.text || voicePartialRef.current;
          if (!barged) {
            if (!isMeaningfulBargePartial(raw)) return;
            takeOver(raw);
            finishBarge(raw);
            return;
          }
          finishBarge(raw);
        }
        if (ev.type === 'error') {
          if (asrSessionRef.current === session) asrSessionRef.current = null;
          pcmCaptureRef.current?.stop();
          pcmCaptureRef.current = null;
          silenceEndpointRef.current?.reset();
          silenceEndpointRef.current = null;
          if (!barged) voice.setSuppressAutoListen(false);
        }
      });
      asrSessionRef.current = session;
      const capture = await startPcmCapture((chunk) => session.sendPcm(chunk));
      if (gen !== voiceGenRef.current || asrSessionRef.current !== session) {
        capture.stop();
        return;
      }
      pcmCaptureRef.current = capture;
      // If takeover already happened before capture resolved, ensure silence watch is running.
      if (barged) {
        silenceEndpointRef.current?.markSpeechStarted();
        silenceEndpointRef.current?.setHasTranscript(Boolean(voicePartialRef.current.trim()));
        silenceEndpointRef.current?.start();
      }
    } catch {
      silenceEndpointRef.current?.reset();
      silenceEndpointRef.current = null;
      voice.setSuppressAutoListen(false);
    }
  }

  const micMuteEdgeRef = useRef(false);
  useEffect(() => {
    const wasMuted = micMuteEdgeRef.current;
    micMuteEdgeRef.current = voice.micMuted;
    if (wasMuted === voice.micMuted) return;
    if (voice.micMuted) {
      stopVoiceSession();
      return;
    }
    if (!voice.active || !voiceConvRef.current) return;
    if (voice.speaking || voice.busy) void armBargeInAsr(voice.speaking ? 'speaking' : 'asking');
  });

  function draftAsk(text: string) {
    setQuestion(text);
    setChatCollapsed(false);
    setMobilePane('chat');
    window.requestAnimationFrame(() => {
      questionRef.current?.focus();
      resizeComposer();
    });
  }
  function trendFocusQuote() {
    const rows = trendHistory.slice(-8);
    const n = rows.length;
    const primary = rows.map(r => `${period(r)} ${format(value(r, metric), metric)}`).join('、');
    let quote = `指标趋势：${labels[metric]}近${n}期 ${primary}`;
    if (overlay && overlay !== metric) {
      const over = rows.map(r => `${period(r)} ${format(value(r, overlay), overlay)}`).join('、');
      quote += `；叠加${labels[overlay]} ${over}（指数化相对走势）`;
    }
    return quote;
  }
  function pinTrendFocus() {
    addFocus({ kind: 'metric', quote: trendFocusQuote(), title: '智析·趋势' });
  }
  function placeCardPick(e: { clientX: number; clientY: number }, item: { quote: string; kind: FocusKind; page?: number; title?: string; cardId?: string }) {
    const clean = item.quote.replace(/\s+/g, ' ').trim();
    if (clean.length < 4) return;
    window.getSelection()?.removeAllRanges();
    setPick(null);
    setOverviewPick({
      quote: clean,
      kind: item.kind,
      page: item.page,
      title: item.title,
      cardId: item.cardId,
      x: e.clientX,
      y: Math.max(8, e.clientY - 12),
    });
  }
  function onOverviewDblClick(e: ReactMouseEvent<HTMLElement>) {
    const t = e.target;
    if (!(t instanceof Element)) return;
    if (t.closest('a,select,input,textarea,button,.cd-pick-bar,.cd-cite')) return;
    const card = t.closest('[data-focus-card]');
    if (!(card instanceof HTMLElement)) return;
    e.preventDefault();
    const quote = (card.getAttribute('data-focus-quote') || card.innerText || '').replace(/\s+/g, ' ').trim();
    const kind = (card.getAttribute('data-focus-kind') || 'metric') as FocusKind;
    const title = card.getAttribute('data-focus-title') || undefined;
    const pageRaw = card.getAttribute('data-focus-page');
    const page = pageRaw ? Number(pageRaw) : undefined;
    const cardId = card.getAttribute('data-focus-id') || undefined;
    placeCardPick(e, { quote, kind, title, page: Number.isFinite(page) ? page : undefined, cardId });
  }
  async function loadFollowups(reportId: string, slot: number, question: string, answer: string, asked: string[]) {
    const patch = (value: Partial<Message>) => setMessages(m => activeId.current === reportId && m[slot]?.role === 'assistant' ? m.map((item,i) => i === slot ? { ...item, ...value } : item) : m);
    patch({ followups: undefined, followupBusy: true });
    try {
      const response = await fetch('/api/chat/followups', { method:'POST', headers:{ 'content-type':'application/json' }, body:JSON.stringify({ reportId, question, answer, asked }) });
      if (!response.ok) throw new Error();
      const payload = await response.json() as { questions?: string[] };
      patch({ followups: payload.questions?.slice(0, 3) ?? [], followupBusy: false });
    } catch { patch({ followups: [], followupBusy: false }); }
  }

  useEffect(() => {
    const root = overviewRef.current;
    if (!root) return;
    function onUp(e: globalThis.MouseEvent) {
      const t = e.target;
      if (e.detail >= 2) return;
      if (t instanceof Element && t.closest('button,a,select,input,textarea,.cd-pick-bar,.cd-cite')) return;
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed || !sel.rangeCount) { setOverviewPick(null); return; }
      const anchor = sel.anchorNode;
      if (!anchor || !root!.contains(anchor)) { setOverviewPick(null); return; }
      const raw = sel.toString().replace(/\s+/g, ' ').trim();
      if (raw.length < 4) { setOverviewPick(null); return; }
      const host = (anchor instanceof Element ? anchor : anchor.parentElement)?.closest('[data-metric]');
      const metricName = (host?.getAttribute('data-metric') || null) as MetricName | null;
      const finding = metricName ? findings.find(f => f.metric === metricName) : undefined;
      const cite = metricName ? metricCitation(metricName) : null;
      const range = sel.getRangeAt(0).getBoundingClientRect();
      setPick(null);
      setOverviewPick({
        quote: raw,
        kind: finding ? 'finding' : 'metric',
        page: cite?.page,
        title: finding?.headline ?? (metricName ? labels[metricName] : undefined),
        x: range.left + Math.min(range.width, 240) / 2,
        y: Math.max(8, range.top - 44),
      });
    }
    root.addEventListener('mouseup', onUp);
    return () => root.removeEventListener('mouseup', onUp);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- mouseup reads latest findings/citations
  }, [selected.id]);

  useEffect(() => {
    function onScroll() { setOverviewPick(null); }
    window.addEventListener('scroll', onScroll, { passive: true, capture: true });
    return () => window.removeEventListener('scroll', onScroll, true);
  }, [selected.id]);

  function flashClips(message: string) {
    setClipToast(message);
    setClipsFlash(true);
    window.setTimeout(() => setClipsFlash(false), 900);
    window.setTimeout(() => setClipToast(current => current === message ? null : current), 2200);
  }
  function makeClipId() {
    return clientUuid();
  }
  function addFocus(item: { kind: FocusKind; quote: string; page?: number; title?: string }) {
    const clean = item.quote.replace(/\s+/g, ' ').trim();
    if (clean.length < 4) return;
    const quote = clean.slice(0, FOCUS_QUOTE_MAX);
    let added = true;
    let capped = false;
    try {
      setClips(prev => {
        const dup = prev.some(c => c.kind === item.kind && c.quote === quote && c.page === item.page && c.title === item.title);
        if (dup) { added = false; return prev; }
        if (prev.length >= FOCUS_MAX_ITEMS) capped = true;
        return [...prev, { id: makeClipId(), kind: item.kind, quote, page: item.page, title: item.title }].slice(-FOCUS_MAX_ITEMS);
      });
    } catch (err) {
      console.error('addFocus failed', err);
      flashClips('加入AI分析失败，请重试');
      return;
    }
    clearPendingSelection();
    setPick(null);
    setOverviewPick(null);
    setChatCollapsed(false);
    // Do not force-switch mobilePane here: unmounting the PDF pane mid-interaction
    // (display:none) has crashed the tab when pdf.js still held the canvas.
    window.getSelection()?.removeAllRanges();
    if (!added) flashClips('这项已在AI分析列表里');
    else if (capped) flashClips(`已加入AI分析；最多 ${FOCUS_MAX_ITEMS} 项，已去掉最早的一项`);
    else flashClips('已加入AI分析');
  }
  function addClip(quote: string, page = resolvedPage ?? sourcePage) {
    addFocus({ kind: sourceMode === 'text' ? 'text' : 'pdf', quote, page });
  }
  function removeClip(id: string) { setClips(prev => prev.filter(c => c.id !== id)); }
  function clipChipLabel(c: Clip) {
    if (c.kind === 'pdf' || c.kind === 'text') {
      const prefix = c.page ? pageLabel(c.page) : '原文';
      const q = c.quote.trim();
      if (q.startsWith(prefix + ' ') || q === prefix) return q;
      return `${prefix} ${q}`;
    }
    const q = c.quote.trim();
    return q.startsWith('概览 ') ? q : `概览 ${q}`;
  }
  function rememberPendingSelection(quote: string, page: number, kind: 'pdf' | 'text' = sourceMode === 'text' ? 'text' : 'pdf') {
    const clean = quote.replace(/\s+/g, ' ').trim();
    if (clean.length < 2) return;
    pendingSelectionRef.current = { quote: clean.slice(0, FOCUS_QUOTE_MAX), page, kind };
  }
  function clearPendingSelection() {
    pendingSelectionRef.current = null;
  }
  function placePick(quote: string, page: number) {
    // .cd-pick-bar is position:fixed — use viewport coords, not scroll-container offsets.
    const kind = sourceMode === 'text' ? 'text' : 'pdf';
    rememberPendingSelection(quote, page, kind);
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount) { addClip(quote, page); return; }
    const range = sel.getRangeAt(0).getBoundingClientRect();
    if (range.width === 0 && range.height === 0) { addClip(quote, page); return; }
    setOverviewPick(null);
    setPick({
      quote,
      page,
      x: range.left + range.width / 2,
      y: Math.max(8, range.top - 8),
    });
  }
  function onSourceTextPick(text: string, page: number) { placePick(text, page); }

  function abortInFlightAsk(reason: 'user-stop' | 'voice-takeover' | 'leave') {
    askAbortReasonRef.current = reason;
    const controller = requestRef.current;
    if (!controller || controller.signal.aborted) return;
    if (reason === 'voice-takeover') {
      busyRef.current = false;
      setAsking(false);
      setThinking(false);
      setPreflightQuestion(null);
      setMessages(current => dropBlankInFlightTurn(current));
    }
    controller.abort();
  }

  function stopAsk() {
    abortInFlightAsk('user-stop');
  }

  function setAnswerVote(index: number, value: 'up' | 'down') {
    setMessages(m => m.map((item, i) => {
      if (i !== index || item.role !== 'assistant') return item;
      if (item.feedback === value) return { ...item, feedback: undefined, feedbackDone: false };
      return { ...item, feedback: value, feedbackDone: false };
    }));
  }

  function browserAuditBits() {
    if (typeof navigator === 'undefined') return {};
    return {
      language: navigator.language || null,
      languages: Array.isArray(navigator.languages) ? navigator.languages.slice(0, 5) : null,
      platform: navigator.platform || null,
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || null,
      screen: typeof screen !== 'undefined' ? { w: screen.width, h: screen.height, dpr: window.devicePixelRatio || 1 } : null,
    };
  }

  function postClientAudit(body: Record<string, unknown>) {
    void fetch('/api/audit', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...body, browser: browserAuditBits(), path: typeof window !== 'undefined' ? window.location.pathname : null }),
      keepalive: true,
    }).catch(() => undefined);
  }

  function submitAnswerFeedback(index: number, payload: AnswerFeedbackPayload) {
    const item = messages[index];
    setMessages(m => m.map((row, i) => i === index && row.role === 'assistant' ? { ...row, feedbackDone: true } : row));
    if (!item || item.role !== 'assistant') return;
    const prior = messages[index - 1];
    postClientAudit({
      eventType: 'answer_feedback',
      reportId: selected.id,
      companyCode: selected.code,
      conversationId: conversationIds.current.get(selected.id) ?? null,
      vote: item.feedback,
      tags: payload.tags,
      note: payload.note,
      question: prior?.role === 'user' ? (prior.ask?.question ?? prior.text) : null,
    });
  }

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const response = await fetch('/api/companies/watch', { cache: 'no-store', credentials: 'same-origin' });
        if (!response.ok) return;
        const payload = await response.json() as { companies?: Array<{ code: string }> };
        if (active) setWatching((payload.companies ?? []).some((item) => item.code === selected.code));
      } catch {
        /* guest or network */
      }
    })();
    return () => { active = false; };
  }, [selected.code]);

  async function toggleWatch() {
    if (watchBusy) return;
    if (requestLoginForRestricted()) return;
    setWatchBusy(true);
    try {
      if (watching) {
        const response = await fetch(`/api/companies/watch?code=${encodeURIComponent(selected.code)}`, { method: 'DELETE', credentials: 'same-origin' });
        if (response.status === 401) { requestLoginForRestricted(); return; }
        if (response.ok) setWatching(false);
      } else {
        const response = await fetch('/api/companies/watch', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ code: selected.code, name: selected.company_name }),
        });
        if (response.status === 401) { requestLoginForRestricted(); return; }
        if (response.ok) setWatching(true);
      }
    } finally {
      setWatchBusy(false);
    }
  }

  async function shareAnswerAt(index: number) {
    const message = messages[index];
    if (!message) return;
    const question = [...messages.slice(0, index)].reverse().find((item) => item.role === 'user')?.text ?? '';
    try {
      const url = await shareCurrentAnswer({
        question,
        answer: message.text,
        evidence: message.citations,
        code: selected.code,
        companyName: selected.company_name,
        period: period(selected),
        reportId: selected.id,
        conversationId: conversationIds.current.get(selected.id) ?? null,
      });
      if (!url) return;
      setSharedSlot(index);
      window.setTimeout(() => setSharedSlot((slot) => slot === index ? null : slot), 2000);
    } catch {
      setQuietToast({ text: '分享暂时无法完成，请稍后重试', at: Date.now() });
    }
  }

  async function copyAnswer(text: string, index: number) {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.left = '-9999px';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    }
    setCopiedSlot(index);
    window.setTimeout(() => setCopiedSlot(slot => slot === index ? null : slot), 1600);
  }

  async function exportAnswerAt(index: number) {
    const message = messages[index];
    if (!message) return;
    const question = [...messages.slice(0, index)].reverse().find((item) => item.role === 'user')?.text ?? '';
    const result = await copyAndDownloadAnswerExport({
      companyName: selected.company_name,
      code: selected.code,
      period: period(selected),
      question,
      answer: message.text,
      citations: message.citations,
    });
    if (result !== 'exported') {
      setQuietToast({ text: '导出暂时无法完成，请稍后重试', at: Date.now() });
      return;
    }
    setExportedSlot(index);
    window.setTimeout(() => setExportedSlot((slot) => slot === index ? null : slot), 2000);
  }

  function regenerate(index: number, rewrite: 'detailed' | 'brief' | 'retry') {
    const user = messages[index - 1];
    setRegenMenu(null);
    if (!user || user.role !== 'user' || busyRef.current) return;
    void ask(user.ask?.question ?? user.text, { replaceAt: index, focus: user.ask?.focus, rewrite });
  }

  async function ask(text: string, extra?: { replaceAt?: number; focus?: FocusItem[]; rewrite?: 'detailed' | 'brief' | 'retry'; spoken?: boolean; retried?: boolean }) {
    const replacing = extra?.replaceAt;
    const typed = text.trim();
    if (isFeedbackDrawerOpen()) return;
    // Typed input goes through the SAME local command dispatcher as voice (翻页 / 缩放 / 目录 /
    // 回首页 / 退下 …): no AI call, no TTS and no float unless a voice session is already running.
    // Runs before the busy guard so 翻页 / 缩放 still work mid-answer; leaving the page does not.
    if (replacing == null && typed && !extra?.spoken) {
      const cmd = parseLocalCommand(typed, {
        lastPageNav: lastVoicePageNavRef.current,
        ttsPaused: isVoiceTtsPaused(),
      });
      const leaves = cmd?.kind === 'home' || cmd?.kind === 'farewell';
      if (cmd && !(leaves && (busyRef.current || !memoryReady.current))) {
        runLocalCommand(cmd, typed, 'typed');
        return;
      }
    }
    if (replacing != null) {
      if (busyRef.current || !memoryReady.current) return;
    } else if ((!typed && !clips.length) || busyRef.current || !memoryReady.current) return;
    const controller = new AbortController(); requestRef.current = controller; askAbortReasonRef.current = null; busyRef.current = true;
    const id = selected.id;
    if (extra?.spoken || voiceConvRef.current) voiceRequestRef.current = controller;
    const releasePreflight = () => {
      if (requestRef.current === controller && activeId.current === id) { busyRef.current = false; setAsking(false); setThinking(false); setPreflightQuestion(null); }
    };
    const ownsTurn = () => requestRef.current === controller && activeId.current === id && !controller.signal.aborted && !isFeedbackDrawerOpen();
    setPreflightQuestion(replacing == null ? typed : null);
    setAsking(true);
    if (typed && replacing == null) {
      const guide = isReportReadingGuideQuestion(typed) || isHomeProductGuideQuestion(typed)
        ? REPORT_READING_GUIDE
        : isUnnamedPeerCompare(typed)
          ? UNNAMED_PEER_REPLY
          : isDataDoubtQuestion(typed)
            ? DATA_DOUBT_REPLY
            : '';
      if (guide && guestAiBlocked()) {
        openAccountDialog('register');
        releasePreflight();
        return;
      }
      if (guide) {
        setQuestion('');
        setMessages(current => [...current, { role: 'user', text: typed, local: true }, { role: 'assistant', text: guide, local: true }]);
        busyRef.current = false; setAsking(false); setThinking(false); setPreflightQuestion(null);
        setChatCollapsed(false);
        if (extra?.spoken || voiceConvRef.current) speakVoiceConfirm(guide);
        return;
      }
    }
    if (typed && replacing == null) {
      try {
        const turn = await requestAssistantTurn({ question: typed, surface: 'report', context: `${selected.company_name} ${period(selected)}`, history: messages.slice(-8).map(row => ({ role: row.role, content: row.text })) }, controller.signal);
        if (!ownsTurn()) { releasePreflight(); return; }
        if (turn.kind === 'login_required') {
          openAccountDialog('register');
          releasePreflight();
          return;
        }
        if (turn.kind !== 'domain') {
          const line = turn.kind === 'feedback' ? FEEDBACK_REVIEW_LINE : turn.kind === 'unavailable' ? assistantTurnFailureMessage(turn.reason) : turn.answer;
          setQuestion('');
          setMessages(current => [...current, { role: 'user', text: typed, local: true }, { role: 'assistant', text: line, local: true }]);
          busyRef.current = false; setAsking(false); setThinking(false); setPreflightQuestion(null);
          setChatCollapsed(false);
          if (turn.kind === 'feedback') {
            const opened = requestFeedbackDraft(turn.action, ownsTurn);
            if (opened && voiceConvRef.current) speakVoiceConfirm(line, { resume: false, listen: false });
          } else if (extra?.spoken || voiceConvRef.current) speakVoiceConfirm(line);
          return;
        }
      } catch (error) {
        if (!ownsTurn()) { releasePreflight(); return; }
        if (!extra?.retried && isTransientAskError(error)) {
          busyRef.current = false;
          setAsking(false);
          setThinking(false);
          setPreflightQuestion(null);
          setQuietToast({ text: '网络不稳定，正在重试', at: Date.now() });
          void ask(typed, { ...extra, retried: true, spoken: Boolean(extra?.spoken || voiceConvRef.current) });
          return;
        }
        setQuestion('');
        setMessages(current => [...current, { role: 'user', text: typed, local: true }, { role: 'assistant', text: assistantTurnFailureMessage('upstream'), local: true }]);
        releasePreflight();
        return; // Unknown intent is a service failure, not a financial-evidence refusal.
      }
    }
    if (!ownsTurn()) { releasePreflight(); return; }
    // Explicit clips / caller focus; live selections get a badge too, auto page text does not.
    const userFocus: FocusItem[] = extra?.focus ?? (replacing != null ? [] : clips.map(c => ({
      kind: c.kind,
      text: c.quote,
      ...(c.page !== undefined ? { page: c.page } : {}),
      ...(c.title ? { title: c.title } : {}),
    })));
    let focusPayload: FocusItem[] = [...userFocus];
    // Live PDF/text selection without 「加入AI分析」 — soft-merge as priority focus (voice + typed).
    const liveSel = replacing != null ? null
      : readSourceSelection(sourceRef.current, window.getSelection(), sourcePageRef.current) ?? pendingSelectionRef.current;
    if (liveSel) {
      focusPayload = mergeLiveSelectionFocus(focusPayload, liveSel);
    }
    // Soft-merge the page under the reader's eyes only when it looks relevant to the typed ask.
    // Blindly attaching whatever page is open (cover / KPI table) used to pollute focus context
    // and — before the chat-route fix — the retrieval planner itself.
    if (replacing == null && typed) {
      const page = sourcePageRef.current;
      const alreadyHasPage = focusPayload.some(f => f.page === page && (f.kind === 'pdf' || f.kind === 'text'));
      if (!alreadyHasPage && focusPayload.length < FOCUS_MAX_ITEMS) {
        const pageContent = outlineRef.current.pages.find(p => p.page === page)?.content?.replace(/\s+/g, ' ').trim() ?? '';
        const { numbers, terms } = extractQuestionTokens(typed);
        const needles = [...numbers, ...terms].filter(t => t.length >= 2);
        const pageHit = Boolean(pageContent) && (
          needles.length === 0
            ? false
            : needles.some(n => pageContent.includes(n))
        );
        if (pageHit) {
          const focusText = pageContent.slice(0, FOCUS_QUOTE_MAX);
          focusPayload = [...focusPayload, { kind: 'pdf', text: focusText, page, title: pageLabel(page) }];
        }
      }
    }
    // Pre-highlight: prefer live selection quote; else paint a quote on the page already in view.
    // Never jump away before the answer — adjacent/elsewhere matches wait for citations.
    if (replacing == null && liveSel && liveSel.quote.length >= 2) {
      clearPdfSearchHighlight();
      setCitedMetric(null);
      setResolvedPage(null);
      setHighlight(liveSel.quote);
      // Selection was made on this page — paint only; do not yank scroll via jumpNonce.
      if (liveSel.page === sourcePageRef.current) {
        widenSourceForPdf(SOURCE_WIDE);
      } else {
        // User selected on another page still open in the stack: jump so highlight is visible.
        sourcePageRef.current = liveSel.page;
        setSourcePage(liveSel.page);
        setPdfJumpNonce((n) => n + 1);
        widenSourceForPdf(SOURCE_WIDE);
      }
    } else if (replacing == null && typed && typed !== '怎么看待这些数据') {
      const current = sourcePageRef.current;
      const hit = findPageLocalHighlight(typed, outlineRef.current.pages, current, 1);
      if (hit && hit.page === current) {
        clearPdfSearchHighlight();
        setCitedMetric(null);
        setResolvedPage(null);
        setHighlight(hit.quote);
        // Paint only: do not setSourcePage / bump pdfJumpNonce (that yanked readers to p.1
        // when sourcePage was stale or a weak adjacent hit fired).
        widenSourceForPdf(SOURCE_WIDE);
      }
    }
    const question = typed || (userFocus.length ? '怎么看待这些数据' : '');
    const assembled = assembleFocusPrompt(question, focusPayload);
    // Bubble shows the typed question only — never append 「已带上 N 段原文」.
    // Auto soft-merged current page stays in focusPayload for the API, not in the visible text.
    const display = displayFocusPrompt(question, userFocus);
    const shownFocus = liveSel ? mergeLiveSelectionFocus(userFocus, liveSel) : userFocus;
    const attachNote = focusAttachNote(shownFocus);
    setRegenMenu(null);
    const prior = replacing != null ? messages.slice(0, replacing - 1) : messages;
    const asked = prior.filter(m => m.role === 'user' && !m.local).map(m => m.ask?.question ?? m.text);
    const slot = replacing != null ? replacing : messages.length + 1;
    setAsking(true); setThinking(false); setPreflightQuestion(null);
    chatStickRef.current = true;
    if (typewriterTimerRef.current != null) { window.clearInterval(typewriterTimerRef.current); typewriterTimerRef.current = null; }
    if (replacing == null) {
      setQuestion(''); setClips([]); clearPendingSelection(); setPick(null);
      setMessages(m => [...m, { role:'user', text:display, ask:{ question, ...(focusPayload.length ? { focus: focusPayload } : {}), ...(shownFocus.length ? { shownFocus } : {}), ...(attachNote ? { attachNote } : {}) } }, { role:'assistant', text:'' }]);
    } else {
      setMessages(m => [...m.slice(0, replacing), { role:'assistant', text:'' }]);
    }
    // Jump to the new question immediately (before first tokens arrive).
    window.requestAnimationFrame(() => {
      chatStickRef.current = true;
      pinChatToBottom(true);
      window.requestAnimationFrame(() => pinChatToBottom(true));
    });
    const targetModule = moduleForQuestion(assembled); if (targetModule) focusModule(targetModule);
    let answer = '';
    let revealed = '';
    let loginRequired = false;
    let lastEvidence: Citation[] | undefined;
    const clearTypewriter = () => {
      if (requestRef.current !== controller) return;
      if (typewriterTimerRef.current != null) {
        window.clearInterval(typewriterTimerRef.current);
        typewriterTimerRef.current = null;
      }
    };
    const paint = (citations?: Citation[], force = false) => {
      if (citations) lastEvidence = citations;
      if (requestRef.current !== controller || activeId.current !== id) return;
      if (!force && controller.signal.aborted) return;
      const cites = citations ?? lastEvidence;
      setMessages(m => m.map((item,i) => i === m.length-1 ? { ...item, text:revealed, ...(cites ? { citations: cites } : {}) } : item));
      if (chatStickRef.current) {
        window.requestAnimationFrame(() => pinChatToBottom());
      }
    };
    const ensureTypewriter = () => {
      if (typewriterTimerRef.current != null) return;
      // ~45 CJK chars/sec with small bursts — smoother than raw SSE chunk dumps.
      typewriterTimerRef.current = window.setInterval(() => {
        if (revealed.length >= answer.length) {
          clearTypewriter();
          return;
        }
        const lag = answer.length - revealed.length;
        const step = lag > 80 ? 6 : lag > 24 ? 3 : 1;
        revealed = answer.slice(0, revealed.length + step);
        paint();
      }, 22);
    };
    function update(citations?: Citation[]) {
      if (citations) lastEvidence = citations;
      if (requestRef.current !== controller || activeId.current !== id || controller.signal.aborted) return;
      // Voice: show full text immediately so TTS is not delayed. Typed chat uses typewriter rhythm.
      if (voiceSpeakRef.current || voiceConvRef.current) {
        revealed = answer;
        paint(citations);
      } else {
        ensureTypewriter();
        if (citations) paint(citations);
      }
      // Voice: offer the first citation as a click, never move the PDF on its own.
      if (
        citations
        && voiceSpeakRef.current
        && voiceConvRef.current
        && !voiceEarlyJumpRef.current
      ) {
        const fromMarks = uniqueAnswerSources(answer, citations, pageLabel);
        const withQuote = citations.find(e => e.page && (e.quote ?? '').trim());
        const target = fromMarks[0] ?? withQuote ?? citations[0];
        if (target?.page) {
          voiceEarlyJumpRef.current = true;
          offerVoiceJump(target);
        }
      }
    }
    try {
      if (replacing == null) reflectReaderMemory({ question: typed, context: selected.company_name });
      await ensureGuestCookie();
      const remember = readReaderPrefs().memory;
      let conversationId = remember ? conversationIds.current.get(id) : undefined;
      if (remember && !conversationId) {
        try {
          const created = await fetch('/api/conversations', { method: 'POST', signal: controller.signal, credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ reportId: id }) });
          const payload = await readContractJson(created, parseCreateConversationResponse);
          conversationId = payload.conversation.id; conversationIds.current.set(id, conversationId);
        } catch { /* ignore — anonymous users can ask without persisted memory */ }
      }
      const spoken = Boolean(extra?.spoken ?? voiceSpeakRef.current ?? voiceConvRef.current);
      const styleRewrite = spoken ? (voiceAnswerStyleRef.current ?? undefined) : undefined;
      const rewrite = extra?.rewrite ?? styleRewrite;
      const chatPrefs = readerChatFields(question);
      const response = await fetch('/api/chat', { method:'POST', signal:controller.signal, credentials:'same-origin', headers:{ 'content-type':'application/json' },body:JSON.stringify({ reportId:id, ...(conversationId ? { conversationId } : {}), requestId:clientUuid(), question, ...(focusPayload.length ? { focus: focusPayload } : {}), ...(rewrite ? { rewrite } : {}), ...(spoken ? { spoken: true } : {}), readingLevel: chatPrefs.readingLevel, ...(chatPrefs.modelId ? { modelId: chatPrefs.modelId } : {}), ...(chatPrefs.readerMemory ? { readerMemory: chatPrefs.readerMemory } : {}), stream:true }) });
      if (!response.ok || !response.body) { const failure = await response.json().catch(()=>({})) as { error?: string; code?: string; quota?: unknown }; if (response.status === 401 || failure.code === 'ai_login_required') { loginRequired = true; throw new Error('ai_login_required'); } if (handleQuotaFailure(failure)) throw new Error(failure.error ?? '已超过对话限额'); throw new Error(failure.error ?? '问答服务暂时不可用'); } else { void refreshAccount(); }
      const reader = response.body.getReader(), decoder = new TextDecoder(); let buffer = '';
      while (true) {
        const {done,value:chunk} = await reader.read();
        if (!ownsTurn()) { await reader.cancel().catch(() => undefined); break; }
        buffer += decoder.decode(chunk ?? new Uint8Array(), {stream:!done});
        const events = buffer.split('\n\n'); buffer = events.pop() ?? '';
        for (const event of events) { const raw = event.split('\n').find(l=>l.startsWith('data: '))?.slice(6); if (!raw || raw==='[DONE]') continue; const p = JSON.parse(raw) as ChatStreamEvent; if('status' in p && p.status==='reasoning') setThinking(true); if('content' in p||'result' in p) setThinking(false); answer = 'result' in p ? p.result.answer : answer + ('content' in p ? p.content : ''); if('error' in p) answer=p.error; update('result' in p ? p.result.evidence : 'evidence' in p ? p.evidence : undefined); }
        if(done) break;
      }
      if (!answer && !controller.signal.aborted) { answer='暂无法回答：未返回足够证据。可尝试询问本期营业收入或净利润。'; update(); }
    } catch (error) {
      const retryable = !controller.signal.aborted && !extra?.retried && isTransientAskError(error) && activeId.current === id && memoryReady.current && !isFeedbackDrawerOpen();
      if (retryable) {
        busyRef.current = false;
        setQuietToast({ text: '网络不稳定，正在重试', at: Date.now() });
        void ask(question, { ...extra, retried: true, replaceAt: slot, focus: focusPayload, spoken: Boolean(extra?.spoken || voiceConvRef.current) });
        return;
      }
      if (loginRequired) {
        // Guest asked: the register dialog is the only response. Drop the pending assistant placeholder.
        if (requestRef.current === controller && activeId.current === id) {
          setMessages(m => m.length && m[m.length - 1].role === 'assistant' && !m[m.length - 1].text ? m.slice(0, -1) : m);
        }
        openAccountDialog('register');
      } else if (!controller.signal.aborted) {
        answer = error instanceof Error ? error.message : '问答服务暂时不可用，请稍后重试。';
        update();
      }
    }
    finally {
      // Finish revealing any buffered tokens before leaving the streaming state.
      clearTypewriter();
      const stillOurs = requestRef.current === controller && activeId.current === id;
      if (stillOurs && controller.signal.aborted && askAbortReasonRef.current !== 'voice-takeover') {
        const text = answer.trim() ? answer : ASK_STOPPED_LINE;
        revealed = text;
        setMessages(m => m.map((item, i) => i === m.length - 1 && item.role === 'assistant' ? { ...item, text } : item));
      } else if (stillOurs && answer && revealed !== answer && !controller.signal.aborted) {
        revealed = answer;
        paint(lastEvidence, true);
      }
      if (stillOurs) { busyRef.current = false; setAsking(false); setThinking(false); setPreflightQuestion(null); }
    }
    if (requestRef.current === controller && activeId.current === id && !controller.signal.aborted && answer) void loadFollowups(id, slot, assembled, answer, asked);
    /* Typed ask: jump/highlight first in-report cite so「营收是多少」paints 营业收入 without a click. */
    if (
      requestRef.current === controller && activeId.current === id
      && !controller.signal.aborted
      && answer
      && lastEvidence?.length
      && !voiceSpeakRef.current
    ) {
      const fromMarks = uniqueAnswerSources(answer, lastEvidence, pageLabel);
      const local = lastEvidence.find(e => e.page && (e.quote ?? '').trim() && (!e.reportId || e.reportId === id));
      const target = (fromMarks[0] && (!fromMarks[0].reportId || fromMarks[0].reportId === id) ? fromMarks[0] : null) ?? local;
      if (target?.page) { lastVoiceCiteRef.current = target; jumpCitation(target); }
    }
    /* voice-after-ask: jump via the same path as clicking an answer [Pxx] chip */
    if (requestRef.current === controller && voiceSpeakRef.current) {
      voiceSpeakRef.current = false;
      if (requestRef.current === controller && activeId.current === id && !controller.signal.aborted && answer) {
        const fromMarks = uniqueAnswerSources(answer, lastEvidence, pageLabel);
        const withQuote = lastEvidence?.find(e => e.page && (e.quote ?? '').trim());
        const target = fromMarks[0] ?? withQuote ?? lastEvidence?.[0];
        if (target?.page) {
          if (voiceEarlyJumpRef.current) lastVoiceCiteRef.current = target;
          else offerVoiceJump(target);
        }
        const abort = new AbortController();
        voiceTtsAbortRef.current = abort;
        setVoiceSpeaking(true);
        setVoiceMode(true);
        if (voiceConvRef.current) {
          voice.stopMic();
          void armBargeInAsr('speaking');
        }
        void speakAnswer(answer, abort.signal)
          .catch(() => undefined)
          .finally(() => {
            // Superseded (barge-in / ended) turns were already handled by whoever aborted.
            if (voiceTtsAbortRef.current !== abort) return;
            voiceTtsAbortRef.current = null;
            setVoiceSpeaking(false);
            stopVoiceSession(); // natural end: clear armed barge before provider listen
            if (!voiceConvRef.current) {
              setVoiceMode(false);
              return;
            }
            // Barge-in aborts TTS (abort ref mismatch above). Do NOT gate on
            // voiceUtteranceHandledRef — that flag stays true for the whole ask turn
            // and used to permanently block resumeListen after every answer.
            voiceUtteranceHandledRef.current = false;
            resumeVoiceConversation();
          });
      } else if (voiceConvRef.current && !loginRequired) {
        // No answer / stopped / switched report: keep the conversation going.
        resumeVoiceConversation();
      }
    }
  }
  useEffect(() => {
    askRef.current = ask;
  });

  // Home deep-link: seed ONLY this utterance into a fresh report thread (no home history).
  useEffect(() => {
    if (!autoAskQuestion || !canStartHandoffAsk({ question: autoAskQuestion, sent: autoAskedRef.current, periodReady: periodBootstrapDone, memoryLoading, memoryReady: memoryReady.current, loading, asking, busy: busyRef.current, reportReady: canLoadReportData })) return;
    if (preferredPeriod) {
      const hint = parsePeriodHints(preferredPeriod);
      if (!hint.token && /^20\d{2}(FY|H1|Q[1-3])$/i.test(preferredPeriod)) hint.token = preferredPeriod.toUpperCase();
      const ok = reportMatchesPeriod(selected, hint)
        || selected.metrics.some(m => m.period === preferredPeriod)
        || selected.title.includes(preferredPeriod);
      // If no report matched the hint, still ask against the best available period.
      if (!ok && selected.metrics.length === 0 && !selected.parsed_at) return;
    }
    const questionText = autoAskQuestion;
    const timer = window.setTimeout(() => {
      if (autoAskedRef.current || busyRef.current || !memoryReady.current || activeId.current !== selected.id) return;
      autoAskedRef.current = true;
      setHandoffPending(false);
      homeAskHandoffRef.current = false;
      setChatCollapsed(false);
      setMobilePane('chat');
      setQuestion(questionText);
      // Drop `q` so refresh/back does not re-seed or look like shared home context.
      try {
        const url = new URL(window.location.href);
        if (url.searchParams.has('q')) {
          url.searchParams.delete('q');
          const next = url.pathname + (url.searchParams.toString() ? `?${url.searchParams}` : '');
          window.history.replaceState(null, '', next);
        }
      } catch { /* ignore */ }
      // Home→detail with live voice: speak the deep-link answer, then resumeListen.
      if (voice.active) {
        voiceConvRef.current = true;
        voiceSpeakRef.current = true;
        voice.stopMic();
      }
      void askRef.current(questionText);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [autoAskQuestion, preferredPeriod, periodBootstrapDone, memoryLoading, loading, asking, selected, canLoadReportData]);

  useEffect(() => {
    if (!preferredCite || deepCitedRef.current) return;
    if (!periodBootstrapDone) return;
    if (preferredPeriod) {
      const hint = parsePeriodHints(preferredPeriod);
      if (!hint.token && /^20\d{2}(FY|H1|Q[1-3])$/i.test(preferredPeriod)) hint.token = preferredPeriod.toUpperCase();
      const ok = reportMatchesPeriod(selected, hint)
        || selected.metrics.some(m => m.period === preferredPeriod)
        || selected.title.includes(preferredPeriod);
      if (!ok) return;
    }
    const target = preferredCite;
    const timer = window.setTimeout(() => {
      if (deepCitedRef.current) return;
      deepCitedRef.current = true;
      setSourceMode('pdf');
      cite({ page: target.page, quote: target.quote });
    }, 0);
    return () => window.clearTimeout(timer);
    // Deep-link cite is one-shot after the target period is selected.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [preferredCite, preferredPeriod, periodBootstrapDone, selected]);

  async function newConversation() {
    if (busyRef.current || !memoryReady.current) return;
    const id = selected.id;
    if (!readReaderPrefs().memory) {
      conversationIds.current.delete(id);
      if (activeId.current === id) { setMessages([]); setQuestion(''); setClips([]); setPick(null); setOverviewPick(null); }
      return;
    }
    busyRef.current = true; setAsking(true);
    try {
      await ensureGuestCookie();
      const response = await fetch('/api/conversations', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ reportId: id }) });
      const payload = await readContractJson(response, parseCreateConversationResponse);
      if (payload.conversation) {
        conversationIds.current.set(id, payload.conversation.id);
        if (activeId.current === id) { setMessages([]); setQuestion(''); setClips([]); setPick(null); setOverviewPick(null); }
      } else if (activeId.current === id) {
        conversationIds.current.delete(id);
        setMessages([]); setQuestion(''); setClips([]); setPick(null); setOverviewPick(null);
      }
    } catch { if (activeId.current === id) { conversationIds.current.delete(id); setMessages([]); setQuestion(''); setClips([]); setPick(null); setOverviewPick(null); } }
    finally { if (activeId.current === id) { busyRef.current = false; setAsking(false); } }
  }

  function onGutterDown(side: 'source' | 'chat', e: import('react').PointerEvent<HTMLDivElement>) {
    e.preventDefault();
    if (!columnsRef.current) return;
    // While overview is a rail, treat source flex as source+middle so chat width stays put.
    const src = middleCollapsed ? colRatios.source + colRatios.middle : colRatios.source;
    const mid = middleCollapsed ? 0 : colRatios.middle;
    dragRef.current = { side, startX: e.clientX, source: src, middle: mid, chat: colRatios.chat };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  }
  function onGutterMove(e: import('react').PointerEvent<HTMLDivElement>) {
    const drag = dragRef.current;
    const el = columnsRef.current;
    if (!drag || !el) return;
    const gutter = 7, rail = 46, pad = 24;
    // When middle is collapsed, at most one resize gutter remains (source↔chat).
    const nGutters = middleCollapsed
      ? ((!sourceCollapsed && !chatCollapsed) ? 1 : 0)
      : ((!sourceCollapsed && !chatCollapsed) ? 2 : ((!sourceCollapsed || !chatCollapsed) ? 1 : 0));
    const rails = (sourceCollapsed ? rail : 0) + (middleCollapsed ? rail : 0) + (chatCollapsed ? rail : 0);
    const usable = Math.max(el.clientWidth - pad - nGutters * gutter - rails, 1);
    const dxPct = (e.clientX - drag.startX) / usable * 100;
    const minS = Math.min(40, 200 / usable * 100), minC = Math.min(40, 220 / usable * 100), minM = Math.min(50, 360 / usable * 100);
    if (drag.side === 'source') {
      if (middleCollapsed) {
        // Source↔chat resize while overview is a rail. drag.source already includes middle share.
        let sourceEff = drag.source + dxPct;
        let chat = drag.chat - dxPct;
        if (sourceEff < minS) { chat -= (minS - sourceEff); sourceEff = minS; }
        if (chat < minC) { sourceEff -= (minC - chat); chat = minC; }
        const mid = middleShareRef.current || 48;
        setColRatios({ source: Math.max(8, sourceEff - mid), middle: mid, chat });
      } else {
        let source = drag.source + dxPct;
        let middle = drag.middle - dxPct;
        if (source < minS) { middle -= (minS - source); source = minS; }
        if (middle < minM) { source -= (minM - middle); middle = minM; }
        if (!chatCollapsed && source + middle + drag.chat > 100.01) {
          middle = 100 - source - drag.chat;
        }
        setColRatios({ source, middle, chat: drag.chat });
      }
    } else {
      let chat = drag.chat - dxPct;
      let middle = drag.middle + dxPct;
      if (chat < minC) { middle -= (minC - chat); chat = minC; }
      if (middle < minM) { chat -= (minM - middle); middle = minM; }
      setColRatios({ source: drag.source, middle, chat });
    }
  }
  function onGutterUp() { dragRef.current = null; }

  const sourceText = outline.pages.find(p => p.page === sourcePage)?.content;
  const textHighlight = highlight || (searchHighlight && searchHighlight.page === sourcePage ? searchHighlight.quote : '');
  const highlightRange = sourceText && textHighlight ? sourceRange(sourceText, textHighlight) : null;
  // Trailing control: send arrow as soon as there is typed text or any AI-analysis clip.
  const canSend = question.trim().length > 0 || clips.length > 0;
  const collapseGate = paneCollapseGate({ source: sourceCollapsed, middle: middleCollapsed, chat: chatCollapsed });
  const paneFlex = effectivePaneFlex(colRatios, { middleCollapsed });
  return <section className={`company-workspace ${sourceDrawerOpen?'cd-reading-open':''} ${chatCollapsed?'cd-chat-collapsed':''} ${sourceCollapsed&&!sourceDrawerOpen?'cd-source-collapsed':''} ${middleCollapsed?'cd-middle-collapsed':''}`} >
    <header className="cd-company-head"><div className="cd-company-identity"><button className="cd-back" onClick={onBack} aria-label="返回公司列表"><Icon name="arrowLeft" size={16} /></button><div className="cd-monogram">{selected.company_name.slice(0,1)}</div><div className="cd-company-meta"><h1>{selected.company_name}<span>{selected.code}</span></h1><p>{selected.industry}</p><div className="cd-period-wrap"><button type="button" className="cd-period-switch" aria-expanded={reportListOpen} aria-controls="cd-report-periods" onClick={()=>setReportListOpen(open=>!open)}>{period(selected)} {reportTypeLabel(selected)} <span className="cd-picker-chevron" aria-hidden="true"><Icon name={reportListOpen?'chevronUp':'chevronDown'} size={14} /></span></button>{reportListOpen && <div className="cd-report-list cd-report-popover" id="cd-report-periods" aria-label="选择报告期">{reports.map((r,i) => <button key={r.id} aria-pressed={r.id===selected.id} className={r.id===selected.id?'selected':''} onClick={()=>selectReport(r)}><span><b>{period(r)} {reportTypeLabel(r)}</b><small>{r.metrics.length} 项指标 · {r.parsed_at?'已解析':'解析中'}</small></span>{i===0 && <em>最新</em>}</button>)}</div>}</div></div></div><div className="cd-head-actions">{onApprove && selected.status !== 'online' && <button className="cd-button" onClick={() => onApprove(selected.id)}>复核上线</button>}<button type="button" className="cd-button" disabled={watchBusy} onClick={() => void toggleWatch()}>{watching ? '移出自选' : '加入自选'}</button><NotificationBell /><AccountMenu /><HomeOverflowMenu showSources={false} pageLabel={`${selected.company_name} ${period(selected)}`} /></div></header>
    {!selected.parsed_at || selected.metrics.length === 0 ? (
      <CollectStatusNote status={{ kind: 'running', label: '正在抓取并解析', detail: '完成后会通知你，无需反复刷新。' }} />
    ) : null}
    {hasReportAuditRisk(selected) ? (
      <button
        type="button"
        className="cd-audit-warn"
        role="alert"
        onClick={() => {
          const page = selected.audit_opinion_page;
          if (page == null || !Number.isFinite(page)) return;
          cite({
            page,
            quote: selected.audit_opinion_label || '审计意见',
          }, false, null);
        }}
        title={selected.audit_opinion_page != null ? '点击跳转原文' : '本期非标审计意见'}
      >
        <span className="cd-audit-warn-label">审计意见预警</span>
        <span className="cd-audit-warn-text">
          {selected.audit_opinion_label?.trim() || '非标意见'}
          {selected.audit_opinion_page != null ? ` · 原文 P${selected.audit_opinion_page}` : ''}
        </span>
        {selected.audit_opinion_page != null ? <span className="cd-audit-warn-go">查看原文</span> : null}
      </button>
    ) : null}
    {error && <div role="alert" className="cd-error">{error}</div>}
    <nav className="cd-mobile-tabs" aria-label="详情页分栏">{[['sources','来源'],['dashboard','数据概览'],['chat','对话']].map(([id,label]) => <button key={id} className={mobilePane===id?'active':''} onClick={()=>{setMobilePane(id);if(id==='chat')setChatCollapsed(false);if(id==='sources')setSourceCollapsed(false);if(id==='dashboard')setMiddleCollapsed(false);}}>{label}</button>)}</nav>
    <div className="cd-columns" ref={columnsRef}>
      <div id="cd-source-panel" className={`cd-source-slot ${mobilePane==='sources'?'mobile-active':''}`} style={!sourceCollapsed ? { flex: `${paneFlex.source} 1 0%`, minWidth: 200 } : undefined}>
      <aside className={`cd-sources cd-pane ${sourceDrawerOpen?'cd-source-drawer':''}`} role={sourceDrawerOpen?'dialog':undefined} aria-modal={sourceDrawerOpen?false:undefined} aria-label={sourceDrawerOpen?'财报原文阅读抽屉':'财报来源'} ref={sourcePaneRef}>
        <div className="cd-pane-head cd-source-head"><h2><span>◇</span> 来源</h2><div className="cd-pane-tools"><div className="cd-pdf-search"><input type="search" className="cd-pdf-search-input" value={pdfSearch} placeholder="搜原文" aria-label="页内搜索原文" aria-expanded={pdfSearchOpen} aria-controls="cd-pdf-search-results" onChange={e=>runPdfSearch(e.target.value)} onFocus={()=>{ if (pdfSearch.trim()) setPdfSearchOpen(true); }} onKeyDown={e=>{ if (e.key==='Enter' && pdfSearchHits[0]) { e.preventDefault(); goPdfSearchHit(pdfSearchHits[0]); } }} /><button type="button" className="cd-pdf-search-clear" hidden={!pdfSearch} aria-label="清空搜索" title="清空搜索" onClick={()=>{ setPdfSearch(''); setPdfSearchHits([]); setPdfSearchOpen(false); setSearchHighlight(null); }}>×</button>{pdfSearchOpen && pdfSearch.trim() ? <div id="cd-pdf-search-results" className="cd-pdf-search-results" role="listbox" aria-label="搜索命中页">{pdfSearchHits.length===0 ? <div className="cd-pdf-search-empty" role="status">无命中</div> : pdfSearchHits.map(hit=><button key={hit.page} type="button" role="option" className={searchHighlight?.page===hit.page?'is-active':''} onClick={()=>goPdfSearchHit(hit)}><b>{pageLabel(hit.page)}</b><small>{hit.snippet}</small></button>)}</div> : null}</div><button type="button" className="cd-dock cd-source-width" aria-label={colRatios.source > SOURCE_DEFAULT + 2 ? '恢复默认宽度' : '加宽来源栏'} title={colRatios.source > SOURCE_DEFAULT + 2 ? '快速回到默认宽度（约25%）' : '加宽到来源阅读宽度（约40%）'} onClick={toggleSourceWidth}><Icon name={colRatios.source > SOURCE_DEFAULT + 2 ? 'chevronsLeft' : 'chevronsRight'} size={16} /></button><button className="cd-dock" aria-label="收起来源栏" title={collapseGate.canCollapseSource ? '收起来源栏（可用中间分隔条再调宽）' : '至少保留一栏展开'} aria-controls="cd-source-panel" disabled={!collapseGate.canCollapseSource} onClick={()=>{if(!collapseGate.canCollapseSource)return;setSourceCollapsed(true);setMobilePane(middleCollapsed?'chat':'dashboard');}}><DockIcon side="left" /></button></div></div>
        <details className="cd-outline"><summary><svg className="cd-outline-chevron" viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path d="M6 3.5 10.5 8 6 12.5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"/></svg><b>提纲导航</b><span>{outline.outline.length} 个章节</span></summary><nav>{outline.outline.map(o=><button key={o.id} onClick={()=>cite({page:o.page,quote:o.highlight})}><b>{o.title}</b><span className="cd-outline-page">{pageLabel(o.page)}</span></button>)}</nav></details>
        <div className="cd-source-toolbar">
          <label><select aria-label="原文模式" value={sourceMode} onChange={e=>{const m=e.target.value as 'pdf'|'text';setSourceMode(m);if(m==='pdf')pageEnter.current='start';}}><option value="pdf">原始PDF</option><option value="text">原文文本</option></select></label>
          <label><select aria-label="跳转原文页码" value={sourcePage} onChange={e=>{readingPosition.current=null;pageEnter.current='start';scrollPageSync.current=false;setSourcePage(Number(e.target.value));setPdfJumpNonce((n)=>n+1);setHighlight('');setSearchHighlight(null);}}>{[...new Set([1,sourcePage,...(pageLabels.length?pageLabels:outline.pages).map(p=>p.page)])].sort((a,b)=>a-b).map(p=><option key={p} value={p}>{pageLabel(p)}</option>)}</select></label>
          {sourceMode==='pdf' && (
            <div className="cd-pdf-zoom" role="group" aria-label="PDF 缩放">
              <button type="button" className="cd-pdf-zoom-btn" aria-label="缩小" title="缩小" disabled={pdfZoom<=VOICE_PDF_ZOOM_MIN} onClick={()=>setPdfZoom(z=>nextPdfZoom(z,{kind:'out'}))}>−</button>
              <button type="button" className="cd-pdf-zoom-btn" aria-label="放大" title="放大" disabled={pdfZoom>=VOICE_PDF_ZOOM_MAX} onClick={()=>setPdfZoom(z=>nextPdfZoom(z,{kind:'in'}))}>+</button>
            </div>
          )}
          <div className="cd-source-toolbar-right">
            <span className="cd-pdf-pick-hint" tabIndex={0}>
              划词智析
              <span className="cd-pdf-pick-tip" role="tooltip">
                在 PDF 中划选一段文字，点「加入AI分析」，即可针对原文做智能解读。
              </span>
            </span>
          </div>
        </div>
        {!printedKnown && pageLabels.length>0 && !pageNoticeHidden && <p className="cd-page-notice"><span>这份 PDF 没能识别出正文页码，下面统一按 PDF 实际页数显示。</span><button type="button" className="cd-page-notice-close" aria-label="关闭页码提示" onClick={() => setPageNoticeHidden(true)}>×</button></p>}
        <div className="cd-source-scroll" ref={sourceRef} aria-live="polite">
          {pick && <div className="cd-pick-bar" style={{ top: pick.y, left: pick.x }}>
            <div className="cd-pick-actions">
              <button type="button" onMouseDown={e => e.preventDefault()} onClick={() => addClip(pick.quote, pick.page)}>加入AI分析</button>
              <button type="button" className="cd-pick-cancel" onMouseDown={e => e.preventDefault()} onClick={() => { clearPendingSelection(); setPick(null); window.getSelection()?.removeAllRanges(); }}>取消</button>
            </div>
          </div>}
          {highlight && <div className="cd-source-hit">已定位 · {pageDescription(sourcePage)}{resolvedPage!==null&&resolvedPage!==sourcePage?` · 已按引用原文校正至 PDF 第 ${resolvedPage} 页`:''}<small>{highlight.slice(0,100)}</small></div>}
          {!highlight && searchHighlight && <div className="cd-source-hit cd-source-hit-search">搜索定位 · {pageDescription(searchHighlight.page)}<small>{searchHighlight.quote}</small></div>}
          {citedMetric && <div className="cd-verify">
            <div><b>正在核验：{labels[citedMetric]}</b><small>{format(value(selected,citedMetric),citedMetric)}{citedCaveat?` · ${citedCaveat}`:' · 已通过人工复核'}</small></div>
            <div className="cd-verify-actions">
              <button className={feedback[citedMetric]==='correct'?'cd-verify-on':''} disabled={feedbackBusy} onClick={()=>void sendFeedback(citedMetric,'correct')}><Icon name="check" size={14} /> 与原文一致</button>
              <button className={feedback[citedMetric]==='wrong'?'cd-verify-off':''} disabled={feedbackBusy} onClick={()=>void sendFeedback(citedMetric,'wrong')}><Icon name="warn" size={14} /> 标记有误</button>
            </div>
            {feedbackError && <small className="cd-verify-hint cd-verify-error">{feedbackError}</small>}
            {feedback[citedMetric] && <small className="cd-verify-hint">{feedback[citedMetric]==='correct'?'已记录你的确认，累计确认会进入复核队列。':'已记录异议，该指标会被优先人工复核。'}</small>}
          </div>}
          {sourceMode==='pdf' ? <PdfEvidence key={selected.id} reportId={selected.id} page={sourcePage} quote={highlight} jumpNonce={pdfJumpNonce} searchQuote={searchHighlight?.quote ?? ''} searchPage={searchHighlight?.page ?? 0} zoom={pdfZoom} onResolvePage={(p)=>{ sourcePageRef.current = p; setSourcePage(p); setResolvedPage(p); }} onTextPick={onSourceTextPick} onVisiblePage={(p)=>{ if (p === sourcePage) return; scrollPageSync.current = true; userScrollAtRef.current = Date.now(); sourcePageRef.current = p; setSourcePage(p); setResolvedPage(null); /* toolbar only — jumpNonce unchanged so viewport stays put; ref synced eagerly for ask() */ }} /> : <article className="cd-source-text"><div>{pageDescription(sourcePage)} · 划词智析</div>{sourceText ? <p>{highlightRange ? <>{sourceText.slice(0,highlightRange[0])}<mark className={highlight?'':'cd-search-mark'}>{sourceText.slice(...highlightRange)}</mark>{sourceText.slice(highlightRange[1])}</> : sourceText}</p> : <p>{loading?'正在读取原文…':'这一页没有可检索的文字（可能是扫描图片或表格）。'}</p>}</article>}
        </div><div className="cd-source-footer"><a href={`/api/reports/${encodeURIComponent(selected.id)}/pdf`} target="_blank" rel="noreferrer">打开原始 PDF <Icon name="external" size={12} /></a><button onClick={()=>{draftAsk(`请解释${pageDescription(sourcePage)}的核心信息。`);}} disabled={asking}>追问本页</button></div>
      </aside>
      </div>
      {!sourceCollapsed && !middleCollapsed && <div className="cd-gutter" role="separator" aria-orientation="vertical" aria-label="调整来源栏宽度" onPointerDown={e=>onGutterDown('source', e)} onPointerMove={onGutterMove} onPointerUp={onGutterUp} onPointerCancel={onGutterUp} />}
      {!sourceCollapsed && middleCollapsed && !chatCollapsed && <div className="cd-gutter" role="separator" aria-orientation="vertical" aria-label="调整来源与对话栏宽度" onPointerDown={e=>onGutterDown('source', e)} onPointerMove={onGutterMove} onPointerUp={onGutterUp} onPointerCancel={onGutterUp} />}
      <main id="cd-dashboard-panel" className={`cd-dashboard cd-pane ${mobilePane==='dashboard'?'mobile-active':''}`} aria-label="概览" style={!middleCollapsed ? { flex: `${colRatios.middle} 1 0%`, minWidth: 360 } : undefined}>
        <div className="cd-pane-head"><h2><span>◫</span> 概览</h2><div className="cd-pane-tools"><span className="cd-pane-note">基于公开财报生成</span><button type="button" className="cd-dock" aria-label="收起概览栏" title={collapseGate.canCollapseMiddle ? '收起概览栏' : '至少保留一栏展开'} aria-controls="cd-dashboard-panel" disabled={!collapseGate.canCollapseMiddle} onClick={()=>{if(!collapseGate.canCollapseMiddle)return;middleShareRef.current=colRatios.middle;setMiddleCollapsed(true);setMobilePane(chatCollapsed?'sources':'chat');}}><DockIcon side="right" /></button></div></div>
        <div className="cd-dashboard-scroll" ref={overviewRef} onDoubleClick={onOverviewDblClick}>
          <div className="cd-overview-top">
          {overviewPick && <div className="cd-pick-bar" style={{ top: overviewPick.y, left: overviewPick.x }}>
            {overviewPick.title && <span className="cd-pick-title">{overviewPick.title}</span>}
            <div className="cd-pick-actions">
              <button type="button" onMouseDown={e => e.preventDefault()} onClick={() => addFocus({ kind: overviewPick.kind, quote: overviewPick.quote, page: overviewPick.page, title: overviewPick.title })}>加入AI分析</button>
              <button type="button" className="cd-pick-cancel" onMouseDown={e => e.preventDefault()} onClick={() => { setOverviewPick(null); window.getSelection()?.removeAllRanges(); }}>取消</button>
            </div>
          </div>}
          <section
            className={`cd-brief cd-verdict cd-focus-card${verdictStatus === 'ready' && verdict ? ` cd-verdict-${verdictTone(verdict.verdict.label)}` : ''}${pickedCard('verdict')}`}
            aria-label="财报速览"
            data-focus-card
            data-focus-id="verdict"
            data-focus-kind="finding"
            data-focus-title="财报速览"
            data-focus-quote={verdict ? `${verdict.verdict.label}。${verdict.verdict.summary}` : '财报速览暂未生成'}
          >
            <div className="cd-verdict-head">
              <p className="cd-brief-kicker">财报速览</p>
            </div>
            {verdictGenerating && <p className="cd-verdict-fallback">{reportIsParsed(selected) ? '正在生成本期概览…' : '正在解析本期财报…'}</p>}
            {!verdictGenerating && verdictStatus === 'unavailable' && (
              <p className="cd-verdict-fallback">
                {verdictError.trim() || 'AI 概览暂时无法生成，请稍后再试。'}
                <small className="cd-verdict-fallback-hint">可直接查看下方财务指标或使用右侧问答。</small>
              </p>
            )}
            {!verdictGenerating && verdictStatus === 'ready' && verdict && <>
              <h2 className="cd-brief-title"><i className="cd-verdict-dot" aria-hidden="true" />{verdict.verdict.label}</h2>
              <p className="cd-verdict-summary">{verdict.verdict.summary}</p>
            </>}
          </section>

          <div className="cd-metrics-block">
          {baselineOptions.length>0 && (
            <div className="cd-baseline-row">
              <span className="cd-baseline-label">对比基准</span>
              <select aria-label="选择同比对比基准" value={previous?.id ?? ''} onChange={e=>setBaselineId(e.target.value||null)}>
                <option value="">{defaultPrevious?period(defaultPrevious):'暂无'}</option>
                {baselineOptions.filter(r=>r.id!==defaultPrevious?.id).map(r=><option key={r.id} value={r.id}>{period(r)}</option>)}
              </select>
            </div>
          )}
          <div className="cd-metrics" aria-label="四项核心指标">{metricNames.map(m => {
            const row = deltas.find(x => x.metric === m);
            const yoy = row?.yoy;
            const tone = yoyTone(yoy);
            const pill = !yoy ? 'cd-pill-idle' : tone === 'down' ? 'cd-pill-down' : tone === 'up' ? 'cd-pill-up' : 'cd-pill-idle';
            const delta = yoyPillText(yoy, baselineIsDefault);
            const hover = yoyPillHover(row?.detail);
            const cite = metricCitation(m);
            const quote = [labels[m], `${amount(value(selected, m), m)}${unitOf(m)}`, delta, row?.detail].filter(Boolean).join(' · ');
            return <article
              key={m}
              data-metric={m}
              data-focus-card
              data-focus-id={m}
              data-focus-kind="metric"
              data-focus-title={labels[m]}
              data-focus-quote={quote}
              {...(cite?.page ? { 'data-focus-page': String(cite.page) } : {})}
              className={`cd-focusable-card cd-focus-card${pickedCard(m)}`}
              aria-label={labels[m]}
            >
              <div className="cd-metric-label">
                <span>{labels[m]}</span>
                <span className="cd-metric-tools">{footnote(m)}</span>
              </div>
              <strong>{amount(value(selected, m), m)}<i>{unitOf(m)}</i></strong>
              <span className={`cd-pill ${pill}`} title={hover}>{delta}</span>
            </article>;
          })}</div>
          <div className="cd-table-scroll cd-period-compare" aria-label="本期、上一期、去年同期">
            <table>
              <thead>
                <tr>
                  <th></th>
                  {([periodCompare.current, periodCompare.previous, periodCompare.lastYear] as const).map((col) => (
                    <th key={col.role} className={col.role === 'current' ? 'cd-period-primary' : undefined}>
                      {col.label}
                      <small>{col.period ?? '暂无'}</small>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {metricNames.map((m, i) => (
                  <tr key={m}>
                    <th>{labels[m]}</th>
                    <td className="cd-period-primary">{periodCompareValue(periodCompare.current.cells[i], m)}</td>
                    <td>{periodCompareValue(periodCompare.previous.cells[i], m)}</td>
                    <td>{periodCompareValue(periodCompare.lastYear.cells[i], m)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          </div>
          <MetricLinkage
            key={`${selected.id}:${previous?.id ?? "default"}`}
            result={metricRelationships}
            pageChip={pageChip}
            onCite={(c) => cite({ page: c.page, quote: c.quote }, false, c.metric ?? null)}
            pickedClass={pickedCard}
          />
          </div>

          <section
            className={`cd-card cd-trend-card cd-focus-card${pickedCard('trend')}`}
            id="cd-trend"
            data-focus-card
            data-focus-id="trend"
            data-focus-kind="metric"
            data-focus-title="指标趋势"
            data-focus-quote={trendFocusQuote()}
          >
            <div className="cd-card-head">
              <p className="cd-brief-kicker">指标趋势</p>
              <span>近 {Math.min(trendHistory.length,8)} 期 · 按报告时序</span>
              <button type="button" className="cd-trend-spark" disabled={asking||memoryLoading} onClick={pinTrendFocus} aria-label="智析" title="智析">✧</button>
            </div>
            <div className="cd-chart-tabs">{metricNames.map(m=><button key={m} className={metric===m?'active':''} onClick={()=>setMetric(m)}>{labels[m].split(' ')[0]}</button>)}<label className="cd-overlay">叠加 <select aria-label="叠加第二个指标" value={overlay??''} onChange={e=>setOverlay((e.target.value||null) as HeadlineMetric|null)}><option value="">不叠加</option>{metricNames.filter(m=>m!==metric).map(m=><option key={m} value={m}>{labels[m].split(' ')[0]}</option>)}</select></label></div>
            <Trend reports={trendHistory} metric={metric} compare={overlay===metric?null:overlay} onSelect={selectReport}/>
            {overlay&&overlay!==metric&&<p className="cd-note">虚线为{labels[overlay]}，已按首期指数化到与{labels[metric]}同一刻度，只反映相对变化速度，不能读绝对值。</p>}
          </section>

          <section className="cd-more-analysis" id="cd-more">
            <div className="cd-more-title">
              <div>
                <p className="cd-brief-kicker">深度归因</p>
              </div>
            </div>
            <div id="cd-more-body" className="cd-more-body">
            {depthModuleDefs.map((def,index)=>{
              const id = def.id;
              const label = moduleLabel(id);
              const headline = moduleHeadline(id);
              const hasBody = moduleHasBody(id);
              const compact = industryDepthMode || compactModuleIds.has(id);
              // Always expanded — no fold/collapse for 深度归因 modules.
              const moduleQuote = [label, headline.text].filter(Boolean).join('：') || label;
              return <section
                id={`cd-${id}`}
                className={`cd-module cd-focus-card ${focused===id?'cd-focused':''}${pickedCard(id)}${compact?' cd-module-compact':''}`}
                key={id}
                data-focus-card
                data-focus-id={id}
                data-focus-kind="finding"
                data-focus-title={label}
                data-focus-quote={moduleQuote}
              >
                {compact ? (
                  <div className="cd-module-static">
                    <span className="cd-module-number">0{index+1}</span>
                    <div>
                      <h3>{label}{headline.text ? <span className="cd-module-lead">{renderModuleCites(headline.text, headline.sourceRef)}</span> : null}</h3>
                      {!headline.text && <p className="cd-module-empty">本期该维度披露有限</p>}
                    </div>
                  </div>
                ) : (
                  <>
                    <div className="cd-module-static">
                      <span className="cd-module-number">0{index+1}</span>
                      <div>
                        <h3>{label}</h3>
                        {headline.text ? <p className="cd-module-conclusion">{renderModuleCites(headline.text, headline.sourceRef)}</p> : null}
                      </div>
                    </div>
                    <div className="cd-module-content" id={`cd-content-${id}`}>
                      {!hasBody && !headline.text && <p className="cd-module-empty">本期该维度披露有限</p>}
                      {!industryDepthMode && id==='history' && history.length >= 2 && <div className="cd-table-scroll"><table><thead><tr><th>报告期</th>{metricNames.map(m=><th key={m}>{labels[m]}</th>)}</tr></thead><tbody>{history.map(r=><tr key={r.id}><th><button onClick={()=>selectReport(r)}>{period(r)}</button></th>{metricNames.map(m=><td key={m}>{format(value(r,m),m)}</td>)}</tr>)}</tbody></table></div>}
                      {!industryDepthMode && id==='peers' && peerCodes.length > 0 && <><p className="cd-note">仅比较 {period(selected)} 同类型已入库报告，不是完整行业排名。</p><div className="cd-table-scroll"><table><thead><tr><th>公司</th>{metricNames.map(m=><th key={m}>{labels[m]}</th>)}</tr></thead><tbody>{peerCodes.map(code=><tr key={code} className={code===selected.code?'cd-self':''}><th>{peers.find(p=>p.code===code)?.company_name}{code===selected.code?' · 本公司':''}</th>{metricNames.map(m=><td key={m}>{format(peers.find(p=>p.code===code&&p.metric===m)?.value,m)}</td>)}</tr>)}</tbody></table></div></>}
                    </div>
                  </>
                )}
              </section>;
            })}
            </div>
          </section>

          <p className="cd-data-note">结论带原文，数据有出处</p>
          <nav className="cd-legal-foot" aria-label="法律与数据说明">
            <button type="button" onClick={() => setLegalSlug('disclaimer')}>投资免责声明</button>
            <button type="button" onClick={() => setLegalSlug('sources')}>数据来源</button>
            <button type="button" onClick={() => setLegalSlug('privacy')}>隐私政策</button>
          </nav>
        </div>
      </main>
      {middleCollapsed && <div className="cd-rail cd-rail-middle"><button type="button" aria-label="展开概览栏" title="展开概览栏" aria-expanded={false} aria-controls="cd-dashboard-panel" onClick={()=>{
        const mid = middleShareRef.current || 48;
        setColRatios((prev) => {
          // If a collapsed drag remapped source+chat≈100 with middle 0 in drag state only,
          // paneFlex still uses prev.middle from state — keep chat fixed, peel middle from source.
          const chat = prev.chat;
          const source = Math.max(18, prev.source);
          // When rendering collapsed we used source+middle; state still has original middle.
          if (prev.middle > 0) return prev;
          const nextSource = Math.max(18, source - mid);
          return { source: nextSource, middle: mid, chat };
        });
        setMiddleCollapsed(false);
        setMobilePane('dashboard');
      }}><DockIcon side="right" /></button><span>概览</span></div>}
      {!chatCollapsed && !middleCollapsed && <div className="cd-gutter" role="separator" aria-orientation="vertical" aria-label="调整对话栏宽度" onPointerDown={e=>onGutterDown('chat', e)} onPointerMove={onGutterMove} onPointerUp={onGutterUp} onPointerCancel={onGutterUp} />}
      <aside id="cd-chat-panel" className={`cd-chat cd-pane ${mobilePane==='chat'?'mobile-active':''}`} aria-label="财报对话" style={!chatCollapsed ? { flex: `${paneFlex.chat} 1 0%`, minWidth: 220 } : undefined}>
        <div className="cd-pane-head"><h2><span>✧</span> 追问</h2><div className="cd-chat-actions"><button aria-label="新建对话" title="新建对话" disabled={asking||memoryLoading} onClick={()=>void newConversation()}><Icon name="plus" size={16} /></button><button className="cd-dock" aria-label="收起对话" title={collapseGate.canCollapseChat ? '收起对话' : '至少保留一栏展开'} disabled={!collapseGate.canCollapseChat} onClick={()=>{if(!collapseGate.canCollapseChat)return;setChatCollapsed(true);setMobilePane(middleCollapsed?'sources':'dashboard');}}><DockIcon side="right" /></button></div></div>
        <div className="cd-chat-scroll" ref={chatScrollRef}>
          {messages.length === 0 && <div className="cd-ask-empty">
            <aside className="cd-ask-tips">
              <div className="cd-ask-tips-head">
                <strong>💡 高效追问技巧</strong>
              </div>
              <ul>
                <li><b>PDF 划词</b>：在左侧原文选中文本，快速发起定点追问</li>
                <li><b>卡片双击</b>：双击中间栏的指标卡片或结论，快捷带入上下文</li>
              </ul>
            </aside>
            <div className="cd-ask-starters" aria-label="快捷追问">
              {starterAsks.map(item => (
                <button type="button" key={item.label} disabled={asking || memoryLoading} onClick={() => void ask(item.question)}>{item.label}</button>
              ))}
            </div>
          </div>}
          {messages.map((m,i)=>{
            const waiting = m.role==='assistant' && asking && !m.text.trim() && i===messages.length-1;
            const streaming = m.role==='assistant' && asking && i===messages.length-1;
            const sources = m.role==='assistant' ? answerSources(m) : [];
            return <div key={i} className={`cd-message cd-message-${m.role}`}>
              {waiting
                ? <EvaAnalyzing phase={thinking ? 'reasoning' : 'retrieving'} />
                : m.role==='assistant'
                  ? <>
                      <b className="cd-answer-label">✧ Eva</b>
                      <AnswerMarkdown
                        text={m.text}
                        renderCites={renderCiteChunk(m)}
                        onFilingJump={(target) => {
                          const parsed = parseFilingHref(target.href);
                          const href = parsed
                            ? filingPageHref(parsed.code, parsed.period, { page: parsed.page, quote: parsed.quote })
                            : target.href;
                          askOpenFiling(href, <>将打开 {jumpTargetLabel(target.label)}。当前页面保持不变。</>);
                        }}
                      />
                      {sources.length > 0 && (
                          <details className="cd-answer-refs">
                            <summary><Icon name="chevronRight" size={12} className="cd-answer-refs-chevron" />参考来源 <small>References · {sources.length}</small></summary>
                            <ol>
                              {sources.map((c, n) => (
                                <li key={`${c.reportId ?? ''}:${c.page}:${n}`}>
                                  <button type="button" onClick={() => jumpCitation(c)}>
                                    <span className="cd-answer-refs-n">[{n + 1}]</span>
                                    {citeFilingLabel(citeSource(c))}
                                  </button>
                                </li>
                              ))}
                            </ol>
                          </details>
                        )}
                    </>
                  : <div className="cd-user-turn">
                      <p>{m.text}</p>
                      {m.ask?.attachNote ? <FocusShown note={m.ask.attachNote} items={m.ask.shownFocus ?? []} /> : null}
                    </div>}
              {m.role==='assistant' && m.text.trim() && !streaming && !m.local && <div className="cd-answer-tools">
                <div className="cd-actions">
                <button type="button" className={m.feedback==='up'?'on':''} aria-label="满意" title="满意" aria-pressed={m.feedback==='up'} aria-expanded={m.feedback==='up' && !m.feedbackDone} onClick={()=>setAnswerVote(i,'up')}>
                  <ActIcon><path d="M7 10v12" /><path d="M15 5.88 14 10h5.83a2 2 0 0 1 1.92 2.56l-2.33 8A2 2 0 0 1 17.5 22H4a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h2.76a2 2 0 0 0 1.79-1.11L12 2a3.13 3.13 0 0 1 3 3.88Z" /></ActIcon>
                </button>
                <button type="button" className={m.feedback==='down'?'on':''} aria-label="不满意" title="不满意" aria-pressed={m.feedback==='down'} aria-expanded={m.feedback==='down' && !m.feedbackDone} onClick={()=>setAnswerVote(i,'down')}>
                  <ActIcon><path d="M17 14V2" /><path d="M9 18.12 10 14H4.17a2 2 0 0 1-1.92-2.56l2.33-8A2 2 0 0 1 6.5 2H20a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-2.76a2 2 0 0 0-1.79 1.11L12 22a3.13 3.13 0 0 1-3-3.88Z" /></ActIcon>
                </button>
                <div className={`cd-regen${regenMenu===i?' open':''}`}>
                  <button type="button" aria-label="重新回答" title="重新回答" aria-haspopup="menu" aria-expanded={regenMenu===i} disabled={asking} onClick={()=>setRegenMenu(n=>n===i?null:i)}>
                    <ActIcon><path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" /><path d="M3 3v5h5" /></ActIcon>
                  </button>
                  {regenMenu===i && <div className="cd-regen-menu" role="menu">
                    <button type="button" role="menuitem" onClick={()=>regenerate(i,'detailed')}>详尽一点</button>
                    <button type="button" role="menuitem" onClick={()=>regenerate(i,'brief')}>简单一点</button>
                    <button type="button" role="menuitem" onClick={()=>regenerate(i,'retry')}>重试</button>
                  </div>}
                </div>
                <button type="button" aria-label="复制" title="复制" onClick={()=>void copyAnswer(m.text, i)}>
                  <ActIcon><rect x="9" y="9" width="13" height="13" rx="2" /><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" /></ActIcon>
                </button>
                <button type="button" aria-label="导出" title="导出" onClick={()=>void exportAnswerAt(i)}>
                  <ActIcon><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" /><polyline points="7 10 12 15 17 10" /><line x1="12" y1="15" x2="12" y2="3" /></ActIcon>
                </button>
                <button type="button" aria-label="分享" title="分享" onClick={()=>void shareAnswerAt(i)}>
                  <ActIcon><path d="M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8" /><polyline points="16 6 12 2 8 6" /><line x1="12" y1="2" x2="12" y2="15" /></ActIcon>
                </button>
                {copiedSlot===i && <span className="cd-copied" role="status">已复制</span>}
                {exportedSlot===i && <span className="cd-copied" role="status">已导出</span>}
                {sharedSlot===i && <span className="cd-copied" role="status">链接已复制</span>}
                </div>
                <AnswerFeedback
                  kind={m.feedback}
                  submitted={m.feedbackDone}
                  onSubmit={(payload)=>submitAnswerFeedback(i, payload)}
                />
                {m.followupBusy && !(m.followups && m.followups.length) && (
                  <div className="cd-followups" aria-label="正在生成追问">
                    <div className="cd-followup-list cd-followup-busy">正在根据本轮问答生成追问…</div>
                  </div>
                )}
                {m.followups && m.followups.length > 0 && (
                  <div className="cd-followups" aria-label="继续追问">
                    <div className="cd-followup-list">
                      {m.followups.slice(0, 3).map((q) => (
                        <button type="button" key={q} disabled={asking} onClick={() => void ask(q)}>{q}</button>
                      ))}
                    </div>
                  </div>
                )}
              </div>}
            </div>;
          })}
          {pendingDetailAskQuestion({ asking, preflight: preflightQuestion, handoffPending, handoff: autoAskQuestion }) && <>
            <div className="cd-message cd-message-user"><div className="cd-user-turn"><p>{pendingDetailAskQuestion({ asking, preflight: preflightQuestion, handoffPending, handoff: autoAskQuestion })}</p></div></div>
            <div className="cd-message cd-message-assistant">{!asking && (error || (!canLoadReportData && ['download_failed', 'parse_failed', 'parse_parked', 'auto_skipped'].includes(selected.status))) ? <p role="alert">{error || '当前报告暂不可用于问答。'} 问题已保留，请切换已解析报告或稍后重试。</p> : <EvaAnalyzing phase={thinking ? 'reasoning' : 'retrieving'} />}</div>
          </>}
          <div ref={chatEnd}/>
        </div><form className="cd-chat-input" onSubmit={e=>{e.preventDefault(); if (!asking) void ask(question);}}>
          {clipToast && <div className="cd-clip-toast" role="status">{clipToast}</div>}
          {clips.length>0 && <div className={`cd-clips ${clipsFlash?'cd-clips-flash':''}`} aria-label="AI分析关注">
            <ul>{clips.map(c => <li key={c.id}><span>{clipChipLabel(c)}</span><button type="button" aria-label="移除" onClick={()=>removeClip(c.id)}><Icon name="x" size={14} /></button></li>)}</ul>
          </div>}
          <div className="cd-composer">
            <textarea ref={questionRef} aria-label="向 Eva 提问" placeholder="随意划词，灵活追问" rows={1} value={question} onChange={e=>setQuestion(e.target.value)} onKeyDown={e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.nativeEvent.isComposing){e.preventDefault(); if(!asking) void ask(question);}}}/>
            {(() => {
              const stopGlyph = (
                <svg className="cd-composer-glyph" viewBox="0 0 24 24" width="14" height="14" aria-hidden="true" focusable="false">
                  <rect x="7" y="7" width="10" height="10" rx="2" fill="currentColor" />
                </svg>
              );
              const sendGlyph = (
                <svg className="cd-composer-glyph" viewBox="0 0 24 24" width="14" height="14" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M12 19V5" />
                  <path d="M6.5 10.5 12 5l5.5 5.5" />
                </svg>
              );
              const waveGlyph = (
                <svg className="cd-composer-glyph" viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" focusable="false">
                  <rect x="2.2" y="9" width="2.8" height="6" rx="1.4" fill="currentColor" />
                  <rect x="6.4" y="5.5" width="2.8" height="13" rx="1.4" fill="currentColor" />
                  <rect x="10.6" y="2" width="2.8" height="20" rx="1.4" fill="currentColor" />
                  <rect x="14.8" y="7.5" width="2.8" height="9" rx="1.4" fill="currentColor" />
                  <rect x="19" y="4.2" width="2.8" height="15.6" rx="1.4" fill="currentColor" />
                </svg>
              );
              // Grok-like: stop (asking/voice) > send (text/clips) > idle waveform
              if (asking && !voiceSession) {
                return (
                  <button type="button" className="cd-composer-btn cd-composer-stop" aria-label="停止生成" title="停止生成" onClick={stopAsk}>
                    {stopGlyph}
                  </button>
                );
              }
              if (asking || voiceListening || voiceSpeaking || voiceSession) {
                // Asking/speaking → barge in (keep session). Listening with words → send. Idle listen → end.
                const label = asking || voiceSpeaking
                  ? '打断并接着说'
                  : voiceListening
                    ? (voicePartial.trim() ? '结束并发送' : '结束语音')
                    : '结束语音';
                return (
                  <button
                    type="button"
                    className="cd-composer-btn cd-composer-stop"
                    aria-label={label}
                    title={label}
                    onClick={() => {
                      if (asking || voiceSpeaking) bargeInFromVoice();
                      else if (voiceListening) {
                        if (voicePartial.trim()) voice.finalizeListen({ userInitiated: true });
                        else endVoiceConversation();
                      } else endVoiceConversation();
                    }}
                  >
                    {stopGlyph}
                  </button>
                );
              }
              if (canSend) {
                return (
                  <button type="submit" className="cd-composer-btn cd-composer-send" aria-label="发送问题" title="发送问题" disabled={memoryLoading}>
                    {sendGlyph}
                  </button>
                );
              }
              return (
                <button
                  type="button"
                  className="cd-composer-btn cd-composer-voice"
                  aria-label="发起语音聊天"
                  title="发起语音聊天"
                  disabled={memoryLoading}
                  onClick={() => { void startVoiceMode(); }}
                >
                  {waveGlyph}
                </button>
              );
            })()}
          </div>
          {memoryLoading && <small>正在恢复历史会话…</small>}</form>
      </aside>
      {sourceCollapsed && <div className="cd-rail cd-rail-left"><button aria-label="展开来源栏" title="展开来源栏" aria-expanded={false} aria-controls="cd-source-panel" onClick={()=>{setSourceCollapsed(false);setMobilePane('sources');}}><DockIcon side="left" /></button><span>来源</span></div>}
      {chatCollapsed && <div className="cd-rail cd-rail-right"><button aria-label="展开对话" title="展开对话" aria-expanded={false} aria-controls="cd-chat-panel" onClick={()=>{setChatCollapsed(false);setMobilePane('chat');}}><DockIcon side="right" /></button><span>对话</span></div>}
    </div>
    {jumpAsk && (
      <div className="cd-jump-backdrop" role="presentation" onClick={() => { setJumpAsk(null); setJumpBlocked(false); }}>
        <div className="cd-jump-dialog" role="dialog" aria-modal="true" aria-labelledby="cd-jump-title" onClick={e => e.stopPropagation()}>
          <h3 id="cd-jump-title">{jumpAsk.title}</h3>
          <p>{jumpAsk.detail}</p>
          {jumpBlocked && <p className="cd-jump-warn">浏览器拦截了新标签页，请允许弹出窗口后重试。</p>}
          <div className="cd-jump-actions">
            <button type="button" className="cd-jump-cancel" onClick={() => { setJumpAsk(null); setJumpBlocked(false); }}>{jumpAsk.href ? '取消' : '知道了'}</button>
            {jumpAsk.href ? <button type="button" className="cd-jump-ok" onClick={confirmJumpAsk}>新标签页打开</button> : null}
          </div>
        </div>
      </div>
    )}
    {/* Realtime voice float is global (VoiceSessionProvider). */}

    {voiceJumpHint && (
      <button
        type="button"
        className="cd-voice-jump"
        onClick={() => {
          revealVoiceCitation(voiceJumpHint, true);
          setVoiceJumpHint(null);
        }}
      >
        答案在第 {voiceJumpHint.page} 页
      </button>
    )}
    {periodMiss && (
      <div className="cd-period-miss" role="status">
        <div>
          <b>未找到 {periodMiss.requested}</b>
          <span>链接期次不在库中。当前展示的是 {periodMiss.showing}，不是链接要的报告期。</span>
        </div>
        <button
          type="button"
          className="cd-button"
          onClick={() => setReportListOpen(true)}
        >
          选择已入库报告期
        </button>
      </div>
    )}
    {quietToast && (
      <div className="cd-quiet-toast" role="status" aria-live="polite">
        {quietToast.text}
      </div>
    )}
    {legalSlug ? (() => {
      const page = LEGAL_PAGES.find((item) => item.slug === legalSlug);
      if (!page) return null;
      return (
        <div className="cd-legal-backdrop" onClick={() => setLegalSlug(null)}>
          <div className="cd-legal-dialog" role="dialog" aria-modal="true" aria-label={page.title} onClick={(event) => event.stopPropagation()}>
            <h2>{page.title}</h2>
            {page.paragraphs.map((paragraph) => <p key={paragraph.slice(0, 24)}>{paragraph}</p>)}
            <div className="cd-legal-dialog-actions">
              <button type="button" className="cd-button" onClick={() => setLegalSlug(null)}>关闭</button>
            </div>
          </div>
        </div>
      );
    })() : null}
  </section>;
}
