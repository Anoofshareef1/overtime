import { useState, useEffect } from "react";
import {
  Clock,
  Play,
  Square,
  Settings,
  History,
  LayoutDashboard,
  Moon,
  Sun,
  Sunrise,
  Coffee,
  Trash2,
  Timer,
  ChevronRight,
  Check,
  DollarSign,
  Calendar,
  BarChart2,
  Plus,
  Star,
  ChevronDown,
  ChevronUp,
} from "lucide-react";
import {
  isSupabaseConfigured,
  getSupabaseSession,
  subscribeToAuthChanges,
  signInWithEmail,
  signUpWithEmail,
  signOutUser,
  loadUserState,
  saveUserState,
} from "../lib/supabase";

// ─── Types ───────────────────────────────────────────────────────────────────

type ShiftType = "Morning" | "Evening" | "Night" | "Off";
type Page = "dashboard" | "log" | "history" | "report" | "settings";
type LogTab = "live" | "manual";

interface OvertimeEntry {
  id: string;
  date: string;
  normalShift: ShiftType;
  overtimeShift: ShiftType;
  startTime: string;
  endTime: string;
  durationMinutes: number;
  earnings: number;
  hourlyRate: number;
  source: "live" | "manual";
}

interface ActiveSession {
  normalShift: ShiftType;
  overtimeShift: ShiftType;
  startTime: string;
}

interface AppSettings {
  hourlyRate: number;
  currencySymbol: string;
  defaultNormalShift: ShiftType;
  offDayBonusAmount: number;
  offDayBonusEnabled: boolean;
}

// ─── Constants ────────────────────────────────────────────────────────────────

const DEFAULT_SETTINGS: AppSettings = {
  hourlyRate: 25,
  currencySymbol: "R",
  defaultNormalShift: "Morning",
  offDayBonusAmount: 100,
  offDayBonusEnabled: true,
};

const SHIFTS: ShiftType[] = ["Morning", "Evening", "Night", "Off"];

const SHIFT_CONFIG: Record<ShiftType, { color: string; bg: string; border: string; label: string; icon: JSX.Element }> = {
  Morning: { color: "text-amber-300",  bg: "bg-amber-500/10",  border: "border-amber-500/25",  label: "Morning",  icon: <Sunrise size={12} strokeWidth={1.75} /> },
  Evening: { color: "text-orange-300", bg: "bg-orange-500/10", border: "border-orange-500/25", label: "Evening",  icon: <Sun     size={12} strokeWidth={1.75} /> },
  Night:   { color: "text-violet-300", bg: "bg-violet-500/10", border: "border-violet-500/25", label: "Night",    icon: <Moon    size={12} strokeWidth={1.75} /> },
  Off:     { color: "text-slate-400",  bg: "bg-slate-500/10",  border: "border-slate-500/25",  label: "Off Duty", icon: <Coffee  size={12} strokeWidth={1.75} /> },
};

const OFF_DAY_THRESHOLD_MINUTES = 480; // 8 hours

// ─── Helpers ──────────────────────────────────────────────────────────────────

function pad(n: number) { return String(n).padStart(2, "0"); }
function fmtElapsed(s: number) { return `${pad(Math.floor(s / 3600))}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}`; }
function fmtDuration(min: number) {
  const h = Math.floor(min / 60), m = min % 60;
  if (h === 0) return `${m}m`;
  if (m === 0) return `${h}h`;
  return `${h}h ${m}m`;
}
function fmtTime(iso: string) { return new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }); }
function fmtDate(iso: string) { return new Date(iso).toLocaleDateString([], { weekday: "short", day: "numeric", month: "short", year: "numeric" }); }
function fmtDateShort(iso: string) { return new Date(iso).toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" }); }
function fmtMonthLabel(key: string) { const [y, m] = key.split("-"); return new Date(Number(y), Number(m) - 1).toLocaleDateString([], { month: "long", year: "numeric" }); }
function monthKey(iso: string) { const d = new Date(iso); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`; }
function dayKey(iso: string) { const d = new Date(iso); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }
function nowMonthKey() { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`; }
function todayDateStr() { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }
function firstOfMonthStr() { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-01`; }

function loadJSON<T>(key: string, fallback: T): T {
  try { const raw = localStorage.getItem(key); return raw ? (JSON.parse(raw) as T) : fallback; }
  catch { return fallback; }
}

// Build a full ISO string from a date string ("2024-08-15") and time string ("08:00")
function buildISO(dateStr: string, timeStr: string): string {
  return new Date(`${dateStr}T${timeStr}:00`).toISOString();
}

// Group entries by calendar day key, sorted newest first within each day
function groupByDay(entries: OvertimeEntry[]): { key: string; entries: OvertimeEntry[] }[] {
  const map = new Map<string, OvertimeEntry[]>();
  for (const e of [...entries].sort((a, b) => b.startTime.localeCompare(a.startTime))) {
    const k = dayKey(e.date);
    if (!map.has(k)) map.set(k, []);
    map.get(k)!.push(e);
  }
  return [...map.entries()]
    .sort((a, b) => b[0].localeCompare(a[0]))
    .map(([key, entries]) => ({ key, entries }));
}

// Off-duty bonus: R100 if normalShift=Off and total OT ≥ 8h that day
function calcDayBonus(dayEntries: OvertimeEntry[], settings: AppSettings): number {
  if (!settings.offDayBonusEnabled) return 0;
  if (!dayEntries.length) return 0;
  if (dayEntries[0].normalShift !== "Off") return 0;
  const totalMin = dayEntries.reduce((a, e) => a + e.durationMinutes, 0);
  return totalMin >= OFF_DAY_THRESHOLD_MINUTES ? settings.offDayBonusAmount : 0;
}

// Filter entries to a date range (inclusive)
function filterByRange(entries: OvertimeEntry[], from: string, to: string): OvertimeEntry[] {
  return entries.filter(e => {
    const k = dayKey(e.date);
    return k >= from && k <= to;
  });
}

// ─── Shared UI ────────────────────────────────────────────────────────────────

const MONO = { fontFamily: "'JetBrains Mono', monospace" };
const DISPLAY = { fontFamily: "'Rajdhani', sans-serif" };

function ShiftBadge({ shift }: { shift: ShiftType }) {
  const c = SHIFT_CONFIG[shift];
  return (
    <span className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded border text-xs ${c.color} ${c.bg} ${c.border}`} style={MONO}>
      {c.icon}{c.label}
    </span>
  );
}

function ShiftSelector({ label, value, onChange, disabled }: { label?: string; value: ShiftType; onChange: (s: ShiftType) => void; disabled?: boolean }) {
  return (
    <div>
      {label && <p className="text-xs text-muted-foreground mb-2">{label}</p>}
      <div className="grid grid-cols-4 gap-2">
        {SHIFTS.map(s => {
          const c = SHIFT_CONFIG[s];
          const active = value === s;
          return (
            <button key={s} onClick={() => !disabled && onChange(s)} disabled={disabled}
              className={`flex flex-col items-center gap-1.5 py-2.5 px-1 rounded border text-xs font-medium transition-all ${active ? `${c.bg} ${c.border} ${c.color}` : "bg-muted/40 border-border text-muted-foreground hover:bg-accent hover:text-foreground"} ${disabled ? "opacity-50 cursor-not-allowed" : "cursor-pointer"}`}>
              <span className={active ? c.color : "text-muted-foreground"}>{c.icon}</span>
              <span>{s}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

function StatCard({ label, value, icon: Icon, mono, accent }: { label: string; value: string; icon: React.ElementType; mono?: boolean; accent?: boolean }) {
  return (
    <div className={`rounded-lg border p-3 md:p-4 ${accent ? "border-primary/25 bg-primary/[0.06]" : "border-border bg-card"}`}>
      <div className="flex items-center gap-1.5 mb-2">
        <Icon size={12} className={accent ? "text-primary" : "text-muted-foreground"} />
        <p className={`text-xs ${accent ? "text-primary/70" : "text-muted-foreground"}`}>{label}</p>
      </div>
      <p className={`text-lg md:text-xl font-semibold ${accent ? "text-primary" : "text-foreground"}`} style={mono ? MONO : undefined}>
        {value}
      </p>
    </div>
  );
}

function InputField({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <label className="text-xs text-muted-foreground block mb-1.5">{label}</label>
      {children}
    </div>
  );
}

const inputCls = "w-full bg-muted border border-border rounded-md px-3 py-2 text-sm text-foreground focus:outline-none focus:border-primary/60 focus:ring-1 focus:ring-primary/30 transition-colors";

// ─── Dashboard ────────────────────────────────────────────────────────────────

function DashboardPage({ entries, activeSession, elapsed, settings, onNavigate }: {
  entries: OvertimeEntry[]; activeSession: ActiveSession | null; elapsed: number;
  settings: AppSettings; onNavigate: (p: Page) => void;
}) {
  const mk = nowMonthKey();
  const thisMonth = entries.filter(e => monthKey(e.date) === mk);
  const groups = groupByDay(thisMonth);
  const totalMin = thisMonth.reduce((a, e) => a + e.durationMinutes, 0);
  const totalBase = thisMonth.reduce((a, e) => a + e.earnings, 0);
  const totalBonus = groups.reduce((a, g) => a + calcDayBonus(g.entries, settings), 0);
  const totalEarn = totalBase + totalBonus;
  const recent = entries.slice(0, 5);

  return (
    <div className="p-4 md:p-8 max-w-3xl mx-auto space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-foreground" style={DISPLAY}>Dashboard</h1>
        <p className="text-sm text-muted-foreground mt-0.5">{new Date().toLocaleDateString([], { weekday: "long", day: "numeric", month: "long", year: "numeric" })}</p>
      </div>

      {activeSession && (
        <div className="rounded-lg border border-primary/30 bg-primary/[0.06] p-4">
          <div className="flex items-center justify-between gap-4">
            <div className="flex items-center gap-3 min-w-0">
              <span className="w-2.5 h-2.5 rounded-full bg-primary animate-pulse shrink-0" />
              <div className="min-w-0">
                <p className="text-sm font-medium text-primary">Session Running</p>
                <div className="flex items-center gap-1.5 mt-0.5 flex-wrap">
                  <ShiftBadge shift={activeSession.overtimeShift} />
                  <span className="text-xs text-muted-foreground">OT — started {fmtTime(activeSession.startTime)}</span>
                </div>
              </div>
            </div>
            <div className="text-right shrink-0">
              <p className="text-2xl font-semibold text-primary tracking-widest" style={MONO}>{fmtElapsed(elapsed)}</p>
              <p className="text-xs text-muted-foreground mt-0.5">{settings.currencySymbol}{((elapsed / 3600) * settings.hourlyRate).toFixed(2)} earned</p>
            </div>
          </div>
          <button onClick={() => onNavigate("log")} className="mt-3 text-xs text-primary/70 hover:text-primary transition-colors hover:underline underline-offset-2">
            Go to Log to stop session →
          </button>
        </div>
      )}

      <div className="grid grid-cols-3 gap-3">
        <StatCard label="Hours This Month" value={fmtDuration(totalMin)} icon={Timer} mono />
        <StatCard label="Earnings This Month" value={`${settings.currencySymbol}${totalEarn.toFixed(2)}`} icon={DollarSign} mono accent />
        <StatCard label="Sessions" value={String(thisMonth.length)} icon={Calendar} mono />
      </div>

      {totalBonus > 0 && (
        <div className="flex items-center gap-2 px-3 py-2 rounded-lg border border-amber-500/25 bg-amber-500/8 text-amber-300 text-xs">
          <Star size={12} className="shrink-0" />
          <span>Off Duty bonus included: <span style={MONO}>{settings.currencySymbol}{totalBonus.toFixed(2)}</span> this month for qualifying 8h+ sessions</span>
        </div>
      )}

      {recent.length > 0 && (
        <div>
          <div className="flex items-center justify-between mb-3">
            <h2 className="text-sm font-medium text-foreground">Recent Sessions</h2>
            <button onClick={() => onNavigate("history")} className="text-xs text-muted-foreground hover:text-foreground transition-colors flex items-center gap-0.5">
              View all <ChevronRight size={12} />
            </button>
          </div>
          <div className="space-y-2">
            {recent.map(e => (
              <div key={e.id} className="rounded-lg border border-border bg-card px-4 py-3 flex items-center justify-between gap-4">
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2">
                    <p className="text-sm font-medium text-foreground">{fmtDateShort(e.date)}</p>
                    {e.source === "manual" && <span className="text-xs text-muted-foreground border border-border rounded px-1">manual</span>}
                  </div>
                  <div className="flex items-center gap-1.5 mt-1 flex-wrap">
                    <ShiftBadge shift={e.normalShift} />
                    <ChevronRight size={10} className="text-muted-foreground" />
                    <ShiftBadge shift={e.overtimeShift} />
                  </div>
                </div>
                <div className="text-right shrink-0">
                  <p className="text-sm font-medium text-foreground" style={MONO}>{fmtDuration(e.durationMinutes)}</p>
                  <p className="text-xs text-primary mt-0.5" style={MONO}>{settings.currencySymbol}{e.earnings.toFixed(2)}</p>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {entries.length === 0 && !activeSession && (
        <div className="text-center py-16 border border-dashed border-border rounded-lg">
          <Clock size={32} className="mx-auto text-muted-foreground mb-3" />
          <p className="text-sm text-muted-foreground">No overtime logged yet.</p>
          <button onClick={() => onNavigate("log")} className="mt-3 text-sm text-primary hover:underline underline-offset-2">Log your first session →</button>
        </div>
      )}
    </div>
  );
}

// ─── Log Page (Live + Manual tabs) ───────────────────────────────────────────

function LogPage({ settings, activeSession, elapsed, onStart, onStop, onAddManual }: {
  settings: AppSettings; activeSession: ActiveSession | null; elapsed: number;
  onStart: (n: ShiftType, o: ShiftType) => void; onStop: () => void;
  onAddManual: (entry: Omit<OvertimeEntry, "id">) => void;
}) {
  const [tab, setTab] = useState<LogTab>("live");
  const [normalShift, setNormalShift] = useState<ShiftType>(settings.defaultNormalShift);
  const [overtimeShift, setOvertimeShift] = useState<ShiftType>("Morning");

  // Manual form state
  const [mDate, setMDate] = useState(todayDateStr());
  const [mNormal, setMNormal] = useState<ShiftType>(settings.defaultNormalShift);
  const [mOT, setMOT] = useState<ShiftType>("Morning");
  const [mStart, setMStart] = useState("08:00");
  const [mEnd, setMEnd] = useState("16:00");
  const [mError, setMError] = useState("");
  const [mSaved, setMSaved] = useState(false);

  function submitManual() {
    const startISO = buildISO(mDate, mStart);
    const endISO = buildISO(mDate, mEnd);
    const diff = new Date(endISO).getTime() - new Date(startISO).getTime();
    if (diff <= 0) { setMError("End time must be after start time."); return; }
    const durationMinutes = Math.floor(diff / 60000);
    const earnings = (durationMinutes / 60) * settings.hourlyRate;
    onAddManual({
      date: startISO,
      normalShift: mNormal,
      overtimeShift: mOT,
      startTime: startISO,
      endTime: endISO,
      durationMinutes,
      earnings,
      hourlyRate: settings.hourlyRate,
      source: "manual",
    });
    setMError("");
    setMSaved(true);
    setTimeout(() => setMSaved(false), 2500);
  }

  return (
    <div className="p-4 md:p-8 max-w-xl mx-auto space-y-5">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-foreground" style={DISPLAY}>Log Overtime</h1>
        <p className="text-sm text-muted-foreground mt-0.5">Start a live session or add a past entry manually.</p>
      </div>

      {/* Tabs */}
      <div className="flex rounded-lg border border-border bg-card p-1 gap-1">
        {(["live", "manual"] as LogTab[]).map(t => (
          <button key={t} onClick={() => setTab(t)}
            className={`flex-1 py-1.5 rounded text-sm font-medium transition-all capitalize ${tab === t ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground"}`}>
            {t === "live" ? "Live Timer" : "Add Past Entry"}
          </button>
        ))}
      </div>

      {tab === "live" ? (
        activeSession ? (
          <div className="space-y-4">
            <div className="rounded-lg border border-primary/30 bg-primary/[0.06] p-6 text-center">
              <div className="flex items-center justify-center gap-2 mb-5">
                <span className="w-2 h-2 rounded-full bg-primary animate-pulse" />
                <span className="text-sm font-medium text-primary">Overtime Running</span>
              </div>
              <p className="text-6xl font-bold text-primary tracking-widest leading-none" style={MONO}>{fmtElapsed(elapsed)}</p>
              <p className="text-sm text-muted-foreground mt-4">
                {settings.currencySymbol}{((elapsed / 3600) * settings.hourlyRate).toFixed(2)} earned at {settings.currencySymbol}{settings.hourlyRate.toFixed(2)}/hr
              </p>
            </div>
            <div className="rounded-lg border border-border bg-card divide-y divide-border">
              <div className="flex items-center justify-between px-4 py-3">
                <span className="text-sm text-muted-foreground">Normal Duty</span>
                <ShiftBadge shift={activeSession.normalShift} />
              </div>
              <div className="flex items-center justify-between px-4 py-3">
                <span className="text-sm text-muted-foreground">Overtime Shift</span>
                <ShiftBadge shift={activeSession.overtimeShift} />
              </div>
              <div className="flex items-center justify-between px-4 py-3">
                <span className="text-sm text-muted-foreground">Started</span>
                <span className="text-sm text-foreground" style={MONO}>{fmtTime(activeSession.startTime)}</span>
              </div>
            </div>
            <button onClick={onStop} className="w-full flex items-center justify-center gap-2 py-3.5 rounded-lg bg-destructive/10 border border-destructive/30 text-red-400 hover:bg-destructive/20 transition-colors font-medium">
              <Square size={14} fill="currentColor" />Stop &amp; Save Overtime
            </button>
          </div>
        ) : (
          <div className="space-y-5">
            <div className="rounded-lg border border-border bg-card p-4 space-y-5">
              <ShiftSelector label="Your Normal Duty Shift Today" value={normalShift} onChange={setNormalShift} />
              <div className="border-t border-border" />
              <ShiftSelector label="Overtime Shift You Are Taking" value={overtimeShift} onChange={setOvertimeShift} />
            </div>
            <div className="rounded-lg border border-border bg-card px-4 py-3 flex items-center justify-between">
              <span className="text-sm text-muted-foreground">OT Hourly Rate</span>
              <span className="text-sm font-semibold text-foreground" style={MONO}>{settings.currencySymbol}{settings.hourlyRate.toFixed(2)}/hr</span>
            </div>
            <button onClick={() => onStart(normalShift, overtimeShift)} className="w-full flex items-center justify-center gap-2 py-3.5 rounded-lg bg-primary text-primary-foreground hover:bg-primary/90 transition-colors font-semibold text-base">
              <Play size={16} fill="currentColor" />Start Overtime
            </button>
          </div>
        )
      ) : (
        /* Manual entry form */
        <div className="space-y-5">
          <div className="rounded-lg border border-border bg-card p-4 space-y-4">
            <InputField label="Date">
              <input type="date" value={mDate} onChange={e => setMDate(e.target.value)} max={todayDateStr()}
                className={inputCls} style={MONO} />
            </InputField>
            <div className="border-t border-border" />
            <ShiftSelector label="Normal Duty Shift" value={mNormal} onChange={setMNormal} />
            <div className="border-t border-border" />
            <ShiftSelector label="Overtime Shift Taken" value={mOT} onChange={setMOT} />
            <div className="border-t border-border" />
            <div className="grid grid-cols-2 gap-3">
              <InputField label="Start Time">
                <input type="time" value={mStart} onChange={e => { setMStart(e.target.value); setMError(""); }}
                  className={inputCls} style={MONO} />
              </InputField>
              <InputField label="End Time">
                <input type="time" value={mEnd} onChange={e => { setMEnd(e.target.value); setMError(""); }}
                  className={inputCls} style={MONO} />
              </InputField>
            </div>
            {/* Duration preview */}
            {(() => {
              const start = buildISO(mDate, mStart);
              const end = buildISO(mDate, mEnd);
              const diff = new Date(end).getTime() - new Date(start).getTime();
              const min = Math.floor(diff / 60000);
              if (min > 0) {
                const earn = (min / 60) * settings.hourlyRate;
                return (
                  <div className="flex justify-between text-xs text-muted-foreground border-t border-border pt-3">
                    <span>Duration: <span className="text-foreground" style={MONO}>{fmtDuration(min)}</span></span>
                    <span>Earnings: <span className="text-primary" style={MONO}>{settings.currencySymbol}{earn.toFixed(2)}</span></span>
                  </div>
                );
              }
              return null;
            })()}
          </div>
          {mError && <p className="text-xs text-red-400 px-1">{mError}</p>}
          <button onClick={submitManual}
            className={`w-full flex items-center justify-center gap-2 py-3.5 rounded-lg font-semibold transition-all ${mSaved ? "bg-emerald-500/15 border border-emerald-500/30 text-emerald-400" : "bg-primary text-primary-foreground hover:bg-primary/90"}`}>
            {mSaved ? <><Check size={15} />Entry Added!</> : <><Plus size={16} />Add Past Entry</>}
          </button>
        </div>
      )}
    </div>
  );
}

// ─── History Page (grouped by day, with Off-bonus notes) ─────────────────────

function HistoryPage({ entries, settings, onDelete }: {
  entries: OvertimeEntry[]; settings: AppSettings; onDelete: (id: string) => void;
}) {
  const allMonths = [...new Set(entries.map(e => monthKey(e.date)))].sort().reverse();
  const [selectedMonth, setSelectedMonth] = useState<string>(allMonths[0] || nowMonthKey());
  const [expandedDays, setExpandedDays] = useState<Set<string>>(new Set());
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);

  const filtered = entries.filter(e => monthKey(e.date) === selectedMonth);
  const groups = groupByDay(filtered);
  const totalMin = filtered.reduce((a, e) => a + e.durationMinutes, 0);
  const totalBase = filtered.reduce((a, e) => a + e.earnings, 0);
  const totalBonus = groups.reduce((a, g) => a + calcDayBonus(g.entries, settings), 0);

  function toggleDay(k: string) {
    setExpandedDays(prev => {
      const next = new Set(prev);
      next.has(k) ? next.delete(k) : next.add(k);
      return next;
    });
  }

  function handleDelete(id: string) {
    if (confirmDelete === id) { onDelete(id); setConfirmDelete(null); }
    else { setConfirmDelete(id); setTimeout(() => setConfirmDelete(null), 3000); }
  }

  return (
    <div className="p-4 md:p-8 max-w-3xl mx-auto space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-foreground" style={DISPLAY}>History</h1>
        <p className="text-sm text-muted-foreground mt-0.5">All logged overtime, grouped by day.</p>
      </div>

      {allMonths.length > 0 ? (
        <>
          <div className="flex gap-2 overflow-x-auto pb-1">
            {allMonths.map(m => (
              <button key={m} onClick={() => setSelectedMonth(m)}
                className={`shrink-0 px-3 py-1.5 rounded border text-xs transition-colors ${selectedMonth === m ? "bg-primary text-primary-foreground border-primary" : "border-border text-muted-foreground hover:text-foreground bg-card"}`}
                style={MONO}>
                {fmtMonthLabel(m)}
              </button>
            ))}
          </div>

          <div className="grid grid-cols-3 gap-3">
            <StatCard label="Total Hours" value={fmtDuration(totalMin)} icon={Timer} mono />
            <StatCard label="Base Earnings" value={`${settings.currencySymbol}${totalBase.toFixed(2)}`} icon={DollarSign} mono />
            <StatCard label="Total + Bonus" value={`${settings.currencySymbol}${(totalBase + totalBonus).toFixed(2)}`} icon={Star} mono accent />
          </div>

          {totalBonus > 0 && (
            <div className="flex items-center gap-2 px-3 py-2 rounded-lg border border-amber-500/25 bg-amber-500/8 text-amber-300 text-xs">
              <Star size={12} className="shrink-0" />
              <span>Off Duty bonus: <span style={MONO}>{settings.currencySymbol}{totalBonus.toFixed(2)}</span> — awarded for Off Duty days with 8h+ overtime</span>
            </div>
          )}

          {groups.length > 0 ? (
            <div className="space-y-2">
              {groups.map(({ key, entries: dayEntries }) => {
                const dayMin = dayEntries.reduce((a, e) => a + e.durationMinutes, 0);
                const dayBase = dayEntries.reduce((a, e) => a + e.earnings, 0);
                const dayBonus = calcDayBonus(dayEntries, settings);
                const isExpanded = expandedDays.has(key);
                const hasBonus = dayBonus > 0;

                return (
                  <div key={key} className={`rounded-lg border bg-card overflow-hidden transition-colors ${hasBonus ? "border-amber-500/25" : "border-border"}`}>
                    {/* Day header */}
                    <button className="w-full flex items-center justify-between px-4 py-3 hover:bg-accent/30 transition-colors" onClick={() => toggleDay(key)}>
                      <div className="flex items-center gap-3 min-w-0">
                        <div className="text-left min-w-0">
                          <div className="flex items-center gap-2">
                            <p className="text-sm font-medium text-foreground">{fmtDate(dayEntries[0].date)}</p>
                            {hasBonus && (
                              <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded border border-amber-500/25 bg-amber-500/10 text-amber-300 text-xs" style={MONO}>
                                <Star size={9} />+{settings.currencySymbol}{dayBonus}
                              </span>
                            )}
                          </div>
                          <div className="flex items-center gap-1.5 mt-1 flex-wrap">
                            <ShiftBadge shift={dayEntries[0].normalShift} />
                            <span className="text-xs text-muted-foreground">{dayEntries.length} session{dayEntries.length > 1 ? "s" : ""}</span>
                          </div>
                        </div>
                      </div>
                      <div className="flex items-center gap-4 shrink-0">
                        <div className="text-right">
                          <p className="text-sm font-semibold text-foreground" style={MONO}>{fmtDuration(dayMin)}</p>
                          <p className={`text-xs mt-0.5 font-medium ${hasBonus ? "text-amber-300" : "text-primary"}`} style={MONO}>
                            {settings.currencySymbol}{(dayBase + dayBonus).toFixed(2)}
                          </p>
                        </div>
                        {isExpanded ? <ChevronUp size={14} className="text-muted-foreground" /> : <ChevronDown size={14} className="text-muted-foreground" />}
                      </div>
                    </button>

                    {/* Expanded sessions */}
                    {isExpanded && (
                      <div className="border-t border-border divide-y divide-border">
                        {hasBonus && (
                          <div className="px-4 py-2 bg-amber-500/5 text-xs text-amber-300 flex items-center gap-1.5">
                            <Star size={11} />
                            Off Duty bonus of {settings.currencySymbol}{dayBonus} awarded — {fmtDuration(dayMin)} total OT exceeded 8h threshold
                          </div>
                        )}
                        {dayEntries.map(e => (
                          <div key={e.id} className="px-4 py-3 flex items-center justify-between gap-3 bg-muted/20">
                            <div className="flex-1 min-w-0">
                              <div className="flex items-center gap-2 flex-wrap">
                                <ShiftBadge shift={e.overtimeShift} />
                                <span className="text-xs text-muted-foreground" style={MONO}>{fmtTime(e.startTime)} → {fmtTime(e.endTime)}</span>
                                {e.source === "manual" && <span className="text-xs text-muted-foreground border border-border rounded px-1">manual</span>}
                              </div>
                            </div>
                            <div className="flex items-center gap-3 shrink-0">
                              <div className="text-right">
                                <p className="text-xs text-foreground" style={MONO}>{fmtDuration(e.durationMinutes)}</p>
                                <p className="text-xs text-primary mt-0.5" style={MONO}>{settings.currencySymbol}{e.earnings.toFixed(2)}</p>
                              </div>
                              <button onClick={() => handleDelete(e.id)}
                                className={`flex items-center gap-1 text-xs px-2 py-1 rounded border transition-all ${confirmDelete === e.id ? "bg-destructive/20 border-destructive/40 text-red-400" : "border-border text-muted-foreground hover:text-red-400 hover:border-red-500/30"}`}>
                                <Trash2 size={10} />
                                {confirmDelete === e.id ? "Confirm" : "Del"}
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          ) : (
            <p className="text-sm text-muted-foreground text-center py-10">No sessions for this month.</p>
          )}
        </>
      ) : (
        <div className="text-center py-16 border border-dashed border-border rounded-lg">
          <History size={32} className="mx-auto text-muted-foreground mb-3" />
          <p className="text-sm text-muted-foreground">No sessions logged yet.</p>
        </div>
      )}
    </div>
  );
}

// ─── Monthly Report Page ──────────────────────────────────────────────────────

function ReportPage({ entries, settings }: { entries: OvertimeEntry[]; settings: AppSettings }) {
  const [fromDate, setFromDate] = useState(firstOfMonthStr());
  const [toDate, setToDate] = useState(todayDateStr());

  function setQuick(preset: "thisMonth" | "lastMonth" | "thisYear") {
    const now = new Date();
    if (preset === "thisMonth") {
      setFromDate(`${now.getFullYear()}-${pad(now.getMonth() + 1)}-01`);
      setToDate(todayDateStr());
    } else if (preset === "lastMonth") {
      const lm = new Date(now.getFullYear(), now.getMonth() - 1, 1);
      const lme = new Date(now.getFullYear(), now.getMonth(), 0);
      setFromDate(`${lm.getFullYear()}-${pad(lm.getMonth() + 1)}-01`);
      setToDate(`${lme.getFullYear()}-${pad(lme.getMonth() + 1)}-${pad(lme.getDate())}`);
    } else {
      setFromDate(`${now.getFullYear()}-01-01`);
      setToDate(todayDateStr());
    }
  }

  const rangeEntries = filterByRange(entries, fromDate, toDate);
  const groups = groupByDay(rangeEntries).sort((a, b) => a.key.localeCompare(b.key));

  const totalMin = rangeEntries.reduce((a, e) => a + e.durationMinutes, 0);
  const totalBase = rangeEntries.reduce((a, e) => a + e.earnings, 0);
  const totalBonus = groups.reduce((a, g) => a + calcDayBonus(g.entries, settings), 0);
  const grandTotal = totalBase + totalBonus;

  const dateRangeValid = fromDate && toDate && fromDate <= toDate;

  return (
    <div className="p-4 md:p-8 max-w-3xl mx-auto space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-foreground" style={DISPLAY}>Monthly Report</h1>
        <p className="text-sm text-muted-foreground mt-0.5">Compiled totals for any date range.</p>
      </div>

      {/* Date range */}
      <div className="rounded-lg border border-border bg-card p-4 space-y-4">
        <div className="flex gap-2 flex-wrap">
          {([["thisMonth", "This Month"], ["lastMonth", "Last Month"], ["thisYear", "This Year"]] as const).map(([k, l]) => (
            <button key={k} onClick={() => setQuick(k)}
              className="px-3 py-1.5 rounded border border-border bg-muted text-xs text-muted-foreground hover:text-foreground hover:bg-accent transition-colors">
              {l}
            </button>
          ))}
        </div>
        <div className="grid grid-cols-2 gap-3">
          <InputField label="From">
            <input type="date" value={fromDate} onChange={e => setFromDate(e.target.value)} className={inputCls} style={MONO} />
          </InputField>
          <InputField label="To">
            <input type="date" value={toDate} onChange={e => setToDate(e.target.value)} className={inputCls} style={MONO} />
          </InputField>
        </div>
      </div>

      {!dateRangeValid && (
        <p className="text-sm text-red-400 text-center">Start date must be before end date.</p>
      )}

      {dateRangeValid && rangeEntries.length === 0 && (
        <div className="text-center py-12 border border-dashed border-border rounded-lg">
          <BarChart2 size={28} className="mx-auto text-muted-foreground mb-3" />
          <p className="text-sm text-muted-foreground">No overtime in this date range.</p>
        </div>
      )}

      {dateRangeValid && rangeEntries.length > 0 && (
        <>
          {/* Summary cards */}
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            <StatCard label="Total Hours" value={fmtDuration(totalMin)} icon={Timer} mono />
            <StatCard label="Days Worked OT" value={String(groups.length)} icon={Calendar} mono />
            <StatCard label="Base Pay" value={`${settings.currencySymbol}${totalBase.toFixed(2)}`} icon={DollarSign} mono />
            <StatCard label="Grand Total" value={`${settings.currencySymbol}${grandTotal.toFixed(2)}`} icon={Star} mono accent />
          </div>

          {totalBonus > 0 && (
            <div className="flex items-center gap-2 px-3 py-2 rounded-lg border border-amber-500/25 bg-amber-500/8 text-amber-300 text-xs">
              <Star size={12} className="shrink-0" />
              <span>Off Duty bonus total: <span style={MONO}>{settings.currencySymbol}{totalBonus.toFixed(2)}</span> ({groups.filter(g => calcDayBonus(g.entries, settings) > 0).length} qualifying day{groups.filter(g => calcDayBonus(g.entries, settings) > 0).length !== 1 ? "s" : ""})</span>
            </div>
          )}

          {/* Day-by-day table */}
          <div className="rounded-lg border border-border bg-card overflow-hidden">
            {/* Table header */}
            <div className="grid grid-cols-12 gap-2 px-4 py-2 border-b border-border text-xs text-muted-foreground" style={MONO}>
              <span className="col-span-4">Date</span>
              <span className="col-span-2 text-center">Shift</span>
              <span className="col-span-2 text-right">Hours</span>
              <span className="col-span-2 text-right">Base Pay</span>
              <span className="col-span-2 text-right">Total</span>
            </div>
            <div className="divide-y divide-border">
              {groups.map(({ key, entries: dayEntries }) => {
                const dayMin = dayEntries.reduce((a, e) => a + e.durationMinutes, 0);
                const dayBase = dayEntries.reduce((a, e) => a + e.earnings, 0);
                const dayBonus = calcDayBonus(dayEntries, settings);
                const dayTotal = dayBase + dayBonus;

                return (
                  <div key={key} className={`grid grid-cols-12 gap-2 px-4 py-3 items-center text-sm ${dayBonus > 0 ? "bg-amber-500/[0.04]" : ""}`}>
                    <div className="col-span-4">
                      <p className="text-sm text-foreground">{fmtDateShort(dayEntries[0].date)}</p>
                      {dayEntries.length > 1 && <p className="text-xs text-muted-foreground">{dayEntries.length} sessions</p>}
                    </div>
                    <div className="col-span-2 flex justify-center">
                      <ShiftBadge shift={dayEntries[0].normalShift} />
                    </div>
                    <p className="col-span-2 text-right text-foreground" style={MONO}>{fmtDuration(dayMin)}</p>
                    <p className="col-span-2 text-right text-muted-foreground" style={MONO}>{settings.currencySymbol}{dayBase.toFixed(2)}</p>
                    <div className="col-span-2 text-right">
                      <p className={`font-semibold ${dayBonus > 0 ? "text-amber-300" : "text-primary"}`} style={MONO}>
                        {settings.currencySymbol}{dayTotal.toFixed(2)}
                      </p>
                      {dayBonus > 0 && (
                        <p className="text-xs text-amber-400/70 mt-0.5" style={MONO}>+{settings.currencySymbol}{dayBonus} bonus</p>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
            {/* Grand total row */}
            <div className="grid grid-cols-12 gap-2 px-4 py-3 border-t-2 border-border bg-muted/30 items-center">
              <span className="col-span-4 text-sm font-semibold text-foreground">TOTAL</span>
              <span className="col-span-2" />
              <span className="col-span-2 text-right text-sm font-semibold text-foreground" style={MONO}>{fmtDuration(totalMin)}</span>
              <span className="col-span-2 text-right text-sm text-muted-foreground" style={MONO}>{settings.currencySymbol}{totalBase.toFixed(2)}</span>
              <span className="col-span-2 text-right text-sm font-bold text-primary" style={MONO}>{settings.currencySymbol}{grandTotal.toFixed(2)}</span>
            </div>
          </div>
        </>
      )}
    </div>
  );
}

// ─── Settings ─────────────────────────────────────────────────────────────────

function SettingsPage({ settings, onSave }: { settings: AppSettings; onSave: (s: AppSettings) => void }) {
  const [rate, setRate] = useState(String(settings.hourlyRate));
  const [symbol, setSymbol] = useState(settings.currencySymbol);
  const [defaultShift, setDefaultShift] = useState<ShiftType>(settings.defaultNormalShift);
  const [bonusAmount, setBonusAmount] = useState(String(settings.offDayBonusAmount));
  const [bonusEnabled, setBonusEnabled] = useState(settings.offDayBonusEnabled);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState("");

  function handleSave() {
    const parsedRate = parseFloat(rate);
    const parsedBonus = parseFloat(bonusAmount);
    if (isNaN(parsedRate) || parsedRate <= 0) { setError("Enter a valid rate greater than 0."); return; }
    if (bonusEnabled && (isNaN(parsedBonus) || parsedBonus < 0)) { setError("Enter a valid bonus amount."); return; }
    setError("");
    onSave({ hourlyRate: parsedRate, currencySymbol: symbol.trim() || "R", defaultNormalShift: defaultShift, offDayBonusAmount: parsedBonus || 0, offDayBonusEnabled: bonusEnabled });
    setSaved(true);
    setTimeout(() => setSaved(false), 2500);
  }

  const preview = parseFloat(rate);

  return (
    <div className="p-4 md:p-8 max-w-xl mx-auto space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-foreground" style={DISPLAY}>Settings</h1>
        <p className="text-sm text-muted-foreground mt-0.5">Configure your pay rate and preferences.</p>
      </div>

      <div className="space-y-4">
        <div className="rounded-lg border border-border bg-card p-4 space-y-4">
          <h2 className="text-sm font-semibold text-foreground">Pay Rate</h2>
          <div className="grid grid-cols-2 gap-3">
            <InputField label="Currency Symbol">
              <input type="text" value={symbol} onChange={e => setSymbol(e.target.value)} maxLength={3}
                className={inputCls} style={MONO} />
            </InputField>
            <InputField label="Hourly OT Rate">
              <input type="number" value={rate} onChange={e => { setRate(e.target.value); setError(""); }} min="0" step="0.5"
                className={inputCls} style={MONO} />
            </InputField>
          </div>
          {!isNaN(preview) && preview > 0 && (
            <p className="text-xs text-muted-foreground">
              You earn <span className="text-primary" style={MONO}>{symbol || "R"}{preview.toFixed(2)}/hr</span> for overtime.
            </p>
          )}
        </div>

        <div className="rounded-lg border border-border bg-card p-4 space-y-3">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-sm font-semibold text-foreground">Off Duty Day Bonus</h2>
              <p className="text-xs text-muted-foreground mt-0.5">Extra bonus when 8+ hours OT completed on an Off Duty day</p>
            </div>
            <button onClick={() => setBonusEnabled(v => !v)}
              className={`relative w-10 h-5 rounded-full transition-colors ${bonusEnabled ? "bg-primary" : "bg-muted"}`}>
              <span className={`absolute top-0.5 w-4 h-4 rounded-full bg-white transition-transform ${bonusEnabled ? "translate-x-5" : "translate-x-0.5"}`} />
            </button>
          </div>
          {bonusEnabled && (
            <InputField label="Bonus Amount">
              <input type="number" value={bonusAmount} onChange={e => { setBonusAmount(e.target.value); setError(""); }} min="0"
                className={inputCls} style={MONO} />
            </InputField>
          )}
        </div>

        <div className="rounded-lg border border-border bg-card p-4 space-y-3">
          <h2 className="text-sm font-semibold text-foreground">Default Normal Duty Shift</h2>
          <p className="text-xs text-muted-foreground">Pre-selected on the Log page.</p>
          <ShiftSelector value={defaultShift} onChange={setDefaultShift} />
        </div>
      </div>

      {error && <p className="text-xs text-red-400 px-1">{error}</p>}

      <button onClick={handleSave}
        className={`w-full flex items-center justify-center gap-2 py-3 rounded-lg font-semibold transition-all ${saved ? "bg-emerald-500/15 border border-emerald-500/30 text-emerald-400" : "bg-primary text-primary-foreground hover:bg-primary/90"}`}>
        {saved ? <><Check size={15} />Saved!</> : "Save Settings"}
      </button>
    </div>
  );
}

// ─── Root App ─────────────────────────────────────────────────────────────────

export default function App() {
  const [page, setPage] = useState<Page>("dashboard");
  const [entries, setEntries] = useState<OvertimeEntry[]>(() => loadJSON<OvertimeEntry[]>("ot_entries", []));
  const [settings, setSettings] = useState<AppSettings>(() => ({ ...DEFAULT_SETTINGS, ...loadJSON<Partial<AppSettings>>("ot_settings", {}) }));
  const [activeSession, setActiveSession] = useState<ActiveSession | null>(() => loadJSON<ActiveSession | null>("ot_active", null));
  const [elapsed, setElapsed] = useState(0);
  const [user, setUser] = useState<{ id: string; email?: string | null } | null>(null);
  const [authMode, setAuthMode] = useState<"signin" | "signup">("signin");
  const [authEmail, setAuthEmail] = useState("");
  const [authPassword, setAuthPassword] = useState("");
  const [authError, setAuthError] = useState("");
  const [authLoading, setAuthLoading] = useState(false);
  const [authReady, setAuthReady] = useState(!isSupabaseConfigured);

  useEffect(() => {
    if (!activeSession) { setElapsed(0); return; }
    const tick = () => setElapsed(Math.floor((Date.now() - new Date(activeSession.startTime).getTime()) / 1000));
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [activeSession]);

  useEffect(() => {
    if (!isSupabaseConfigured) {
      setAuthReady(true);
      return;
    }

    let active = true;

    getSupabaseSession().then(({ data }) => {
      if (!active) return;
      setUser(data.session?.user ? { id: data.session.user.id, email: data.session.user.email } : null);
      setAuthReady(true);
    });

    const subscription = subscribeToAuthChanges((sessionUser) => {
      if (!active) return;
      setUser(sessionUser ? { id: sessionUser.id, email: sessionUser.email ?? undefined } : null);
      setAuthReady(true);
    });

    return () => {
      active = false;
      subscription?.unsubscribe?.();
    };
  }, []);

  useEffect(() => {
    if (!isSupabaseConfigured || !user) {
      localStorage.setItem("ot_entries", JSON.stringify(entries));
      localStorage.setItem("ot_settings", JSON.stringify(settings));
      return;
    }

    saveUserState(user.id, { entries, settings, activeSession }).catch(() => undefined);
  }, [entries, settings, activeSession, user]);

  useEffect(() => {
    if (!isSupabaseConfigured || !user) {
      if (activeSession) localStorage.setItem("ot_active", JSON.stringify(activeSession));
      else localStorage.removeItem("ot_active");
      return;
    }

    if (activeSession) localStorage.setItem("ot_active", JSON.stringify(activeSession));
    else localStorage.removeItem("ot_active");
  }, [activeSession, user]);

  useEffect(() => {
    if (!isSupabaseConfigured || !user) return;

    let active = true;

    loadUserState(user.id).then(({ data }) => {
      if (!active || !data) return;
      if (Array.isArray(data.entries)) setEntries(data.entries);
      if (data.settings) setSettings({ ...DEFAULT_SETTINGS, ...data.settings });
      if (data.activeSession) setActiveSession(data.activeSession);
    });

    return () => {
      active = false;
    };
  }, [user]);

  async function handleAuthSubmit() {
    if (!authEmail.trim() || !authPassword.trim()) {
      setAuthError("Enter both email and password.");
      return;
    }

    setAuthLoading(true);
    setAuthError("");

    const action = authMode === "signup" ? signUpWithEmail(authEmail.trim(), authPassword) : signInWithEmail(authEmail.trim(), authPassword);
    const result = await action;

    if (result.error) {
      setAuthError(result.error.message || "Authentication failed.");
    }

    setAuthLoading(false);
  }

  async function handleSignOut() {
    await signOutUser();
    setUser(null);
    setAuthEmail("");
    setAuthPassword("");
  }

  function startSession(normalShift: ShiftType, overtimeShift: ShiftType) {
    setActiveSession({ normalShift, overtimeShift, startTime: new Date().toISOString() });
  }

  function stopSession() {
    if (!activeSession) return;
    const endTime = new Date().toISOString();
    const durationMinutes = Math.max(1, Math.floor((new Date(endTime).getTime() - new Date(activeSession.startTime).getTime()) / 60000));
    const entry: OvertimeEntry = {
      id: Date.now().toString(),
      date: activeSession.startTime,
      normalShift: activeSession.normalShift,
      overtimeShift: activeSession.overtimeShift,
      startTime: activeSession.startTime,
      endTime,
      durationMinutes,
      earnings: (durationMinutes / 60) * settings.hourlyRate,
      hourlyRate: settings.hourlyRate,
      source: "live",
    };
    setEntries(prev => [entry, ...prev]);
    setActiveSession(null);
  }

  function addManualEntry(entry: Omit<OvertimeEntry, "id">) {
    setEntries(prev => [{ ...entry, id: Date.now().toString() }, ...prev].sort((a, b) => b.startTime.localeCompare(a.startTime)));
  }

  function deleteEntry(id: string) {
    setEntries(prev => prev.filter(e => e.id !== id));
  }

  const NAV: { id: Page; label: string; shortLabel: string; Icon: React.ElementType }[] = [
    { id: "dashboard", label: "Dashboard", shortLabel: "Home",    Icon: LayoutDashboard },
    { id: "log",       label: "Log OT",    shortLabel: "Log",     Icon: Timer },
    { id: "history",   label: "History",   shortLabel: "History", Icon: History },
    { id: "report",    label: "Report",    shortLabel: "Report",  Icon: BarChart2 },
    { id: "settings",  label: "Settings",  shortLabel: "Config",  Icon: Settings },
  ];

  if (isSupabaseConfigured && !user && authReady) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background px-4">
        <div className="w-full max-w-md rounded-2xl border border-border bg-card p-6 shadow-lg">
          <div className="mb-6">
            <p className="text-xs uppercase tracking-[0.2em] text-muted-foreground">Overtime tracker</p>
            <h1 className="mt-2 text-2xl font-semibold text-foreground">{authMode === "signin" ? "Welcome back" : "Create account"}</h1>
          </div>

          <div className="space-y-4">
            <div>
              <label className="mb-1.5 block text-xs text-muted-foreground">Email</label>
              <input
                type="email"
                value={authEmail}
                onChange={(e) => setAuthEmail(e.target.value)}
                className={inputCls}
                placeholder="you@example.com"
              />
            </div>

            <div>
              <label className="mb-1.5 block text-xs text-muted-foreground">Password</label>
              <input
                type="password"
                value={authPassword}
                onChange={(e) => setAuthPassword(e.target.value)}
                className={inputCls}
                placeholder="••••••••"
              />
            </div>

            {authError && <p className="text-xs text-red-400">{authError}</p>}

            <button
              onClick={handleAuthSubmit}
              disabled={authLoading}
              className="w-full rounded-lg bg-primary px-3 py-3 text-sm font-semibold text-primary-foreground hover:bg-primary/90 disabled:opacity-60"
            >
              {authLoading ? "Please wait..." : authMode === "signin" ? "Sign in" : "Create account"}
            </button>

            <button
              type="button"
              onClick={() => setAuthMode((prev) => (prev === "signin" ? "signup" : "signin"))}
              className="w-full text-center text-sm text-muted-foreground hover:text-foreground"
            >
              {authMode === "signin" ? "Need an account? Sign up" : "Already have an account? Sign in"}
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-screen bg-background text-foreground overflow-hidden">
      {/* Desktop sidebar */}
      <nav className="hidden md:flex flex-col w-52 border-r border-border bg-card px-3 py-6 shrink-0">
        <div className="flex items-center gap-2 px-3 mb-8">
          <div className="w-7 h-7 rounded bg-primary/15 border border-primary/30 flex items-center justify-center">
            <Clock size={14} className="text-primary" />
          </div>
          <span className="text-base font-semibold text-foreground tracking-wide" style={DISPLAY}>OT Tracker</span>
        </div>

        {isSupabaseConfigured && user && (
          <div className="mx-3 mb-4 rounded border border-border bg-background/60 p-2">
            <p className="text-[10px] uppercase tracking-[0.2em] text-muted-foreground">Signed in</p>
            <div className="mt-1 flex items-center justify-between gap-2">
              <span className="truncate text-xs text-foreground">{user.email || "Account"}</span>
              <button onClick={handleSignOut} className="text-[10px] text-primary hover:underline">Sign out</button>
            </div>
          </div>
        )}

        {activeSession && (
          <div className="mx-3 mb-4 px-2.5 py-2 rounded bg-primary/10 border border-primary/20">
            <div className="flex items-center gap-1.5 mb-0.5">
              <span className="w-1.5 h-1.5 rounded-full bg-primary animate-pulse" />
              <span className="text-xs text-primary font-medium">Live</span>
            </div>
            <p className="text-sm font-semibold text-primary" style={MONO}>{fmtElapsed(elapsed)}</p>
            <p className="text-xs text-primary/60 mt-0.5" style={MONO}>{settings.currencySymbol}{((elapsed / 3600) * settings.hourlyRate).toFixed(2)}</p>
          </div>
        )}

        <div className="flex flex-col gap-0.5">
          {NAV.map(({ id, label, Icon }) => (
            <button key={id} onClick={() => setPage(id)}
              className={`flex items-center gap-2.5 px-3 py-2 rounded text-sm transition-all ${page === id ? "bg-primary/15 text-primary border border-primary/20" : "text-muted-foreground hover:text-foreground hover:bg-accent border border-transparent"}`}>
              <Icon size={14} />{label}
            </button>
          ))}
        </div>
      </nav>

      <div className="flex-1 flex flex-col overflow-hidden">
        {/* Mobile header */}
        <header className="md:hidden flex items-center justify-between px-4 py-3 border-b border-border bg-card shrink-0">
          <div className="flex items-center gap-2">
            <div className="w-6 h-6 rounded bg-primary/15 border border-primary/30 flex items-center justify-center">
              <Clock size={12} className="text-primary" />
            </div>
            <span className="text-sm font-semibold text-foreground" style={DISPLAY}>OT Tracker</span>
          </div>
          {activeSession && (
            <div className="flex items-center gap-1.5 px-2 py-1 rounded bg-primary/10 border border-primary/20">
              <span className="w-1.5 h-1.5 rounded-full bg-primary animate-pulse" />
              <span className="text-xs text-primary font-semibold" style={MONO}>{fmtElapsed(elapsed)}</span>
            </div>
          )}
        </header>

        <main className="flex-1 overflow-y-auto">
          {page === "dashboard" && <DashboardPage entries={entries} activeSession={activeSession} elapsed={elapsed} settings={settings} onNavigate={setPage} />}
          {page === "log"       && <LogPage settings={settings} activeSession={activeSession} elapsed={elapsed} onStart={startSession} onStop={stopSession} onAddManual={addManualEntry} />}
          {page === "history"   && <HistoryPage entries={entries} settings={settings} onDelete={deleteEntry} />}
          {page === "report"    && <ReportPage entries={entries} settings={settings} />}
          {page === "settings"  && <SettingsPage settings={settings} onSave={setSettings} />}
        </main>

        {/* Mobile bottom nav */}
        <nav className="md:hidden flex border-t border-border bg-card shrink-0">
          {NAV.map(({ id, shortLabel, Icon }) => (
            <button key={id} onClick={() => setPage(id)}
              className={`flex-1 flex flex-col items-center gap-0.5 py-2 text-xs transition-colors ${page === id ? "text-primary" : "text-muted-foreground"}`}>
              <Icon size={16} />
              <span>{shortLabel}</span>
            </button>
          ))}
        </nav>
      </div>
    </div>
  );
}
