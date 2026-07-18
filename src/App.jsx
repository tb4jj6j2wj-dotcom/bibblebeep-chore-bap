import { useState, useEffect, useCallback, useMemo } from "react";
import { storage, CLOUD } from "./storage.js";

// ─────────────────────────────────────────────
// BIBBLE BOARD v2 — pink puffball chore economy
// Parent = Keeper of Snacks · Child = Fuzzlet
// ─────────────────────────────────────────────

const TIER_META = {
  common:    { label: "Nibble", icon: "🫧", color: "#ec4899", glow: "#ec489922" },
  rare:      { label: "Snack",  icon: "🧁", color: "#8b5cf6", glow: "#8b5cf622" },
  epic:      { label: "Feast",  icon: "🍰", color: "#0ea5e9", glow: "#0ea5e922" },
  legendary: { label: "Plumple Drop", icon: "🍇", color: "#f59e0b", glow: "#f59e0b33" },
};

const GIBBERISH = {
  submit: ["Bee dee bap!", "Ooo lala bap bap!", "Mip mip HOORAY!", "Babble babble YES!"],
  approve: ["BAP BAP BAP! Approved!", "Wiggle wiggle CORRECT!", "Snacks incoming, mip mip!"],
  deny: ["Boo bap... denied", "Sad babble noises...", "Mip... mip... no."],
};
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];

// Merge a saved blob over defaults (shared by initial load + realtime sync)
function hydrate(saved) {
  return {
    ...DEFAULT_STATE,
    ...saved,
    combo: { ...DEFAULT_STATE.combo, ...(saved.combo || {}) },
    streak: { ...DEFAULT_STATE.streak, ...(saved.streak || {}) },
    tierThresholds: { ...DEFAULT_STATE.tierThresholds, ...(saved.tierThresholds || {}) },
    cashouts: saved.cashouts || [],
    conditions: saved.conditions || [],
    grantedStreaks: saved.grantedStreaks || [],
  };
}

const DEFAULT_QUESTS = [
  { id: "q1", name: "Make Bed", value: 1, recurrence: "daily", multiplier: 1, multiplierExpiresAt: null },
  { id: "q2", name: "Feed Pets", value: 1, recurrence: "daily", multiplier: 1, multiplierExpiresAt: null },
  { id: "q3", name: "Take Out Trash", value: 2, recurrence: "daily", multiplier: 1, multiplierExpiresAt: null },
  { id: "q4", name: "Load / Unload Dishwasher", value: 3, recurrence: "daily", multiplier: 1, multiplierExpiresAt: null },
  { id: "q5", name: "Vacuum a Room", value: 3, recurrence: "weekly", multiplier: 1, multiplierExpiresAt: null },
  { id: "q6", name: "Fold & Put Away Laundry", value: 4, recurrence: "weekly", multiplier: 1, multiplierExpiresAt: null },
  { id: "q7", name: "Clean Entire Bathroom", value: 6, recurrence: "weekly", multiplier: 1, multiplierExpiresAt: null },
  { id: "q8", name: "Mow the Lawn", value: 8, recurrence: "weekly", multiplier: 1, multiplierExpiresAt: null },
  { id: "q9", name: "Wash the Car", value: 6, recurrence: "weekly", multiplier: 1, multiplierExpiresAt: null },
];

const DEFAULT_STATE = {
  pin: null,
  children: [{ id: "c1", name: "Fuzzlet", emoji: "🩷" }],
  quests: DEFAULT_QUESTS,
  popups: [],
  log: [],
  adjustments: [],
  cashouts: [],          // { id, childId, amount, status: pending|approved|rejected, requestedAt }
  conditions: [],        // { id, name, multiplier, active }
  combo: { enabled: false, count: 3, period: "day", multiplier: 1.5 },
  streak: { enabled: false, targetDays: 5, rewardText: "", rewardAmount: 0 },
  grantedStreaks: [],    // ["childId:dayKey"]
  tierThresholds: { nibbleMax: 2, snackMax: 4 },
  sortMode: "manual",    // manual | name | value-asc | value-desc
  weeklyCap: 60,
};

// ── helpers ──
function dayKey(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
function weekKey(d = new Date()) {
  const dt = new Date(d);
  const day = dt.getDay();
  const diff = dt.getDate() - day + (day === 0 ? -6 : 1);
  dt.setDate(diff);
  return dayKey(dt);
}
function prevDayKey(k) {
  const [y, m, d] = k.split("-").map(Number);
  const dt = new Date(y, m - 1, d);
  dt.setDate(dt.getDate() - 1);
  return dayKey(dt);
}
function timeLeft(expiresAt) {
  const ms = new Date(expiresAt) - new Date();
  if (ms <= 0) return null;
  const h = Math.floor(ms / 3600000);
  const m = Math.floor((ms % 3600000) / 60000);
  if (h >= 24) return `${Math.floor(h / 24)}d ${h % 24}h`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}
function fmtMoney(n) {
  return n % 1 === 0 ? `$${n}` : `$${n.toFixed(2)}`;
}
function fmtWhen(iso) {
  const d = new Date(iso);
  return d.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" }) +
    " " + d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
}
function tierFor(value, th) {
  if (value <= th.nibbleMax) return "common";
  if (value <= th.snackMax) return "rare";
  return "epic";
}
function questMultNow(q) {
  if (!q.multiplier || q.multiplier <= 1) return 1;
  if (q.multiplierExpiresAt && new Date(q.multiplierExpiresAt) <= new Date()) return 1;
  return q.multiplier;
}
function sortQuests(quests, mode) {
  const arr = [...quests];
  if (mode === "name") arr.sort((a, b) => a.name.localeCompare(b.name));
  if (mode === "value-asc") arr.sort((a, b) => a.value - b.value);
  if (mode === "value-desc") arr.sort((a, b) => b.value - a.value);
  return arr; // manual = stored order
}
const MULT_BADGE = (m) => (m > 1 ? `✨${m}×` : null);

export default function BibbleBoard() {
  const [state, setState] = useState(DEFAULT_STATE);
  const [loading, setLoading] = useState(true);
  const [screen, setScreen] = useState("profiles");
  const [activeChild, setActiveChild] = useState(null);
  const [pinInput, setPinInput] = useState("");
  const [pinError, setPinError] = useState("");
  const [pinSetup, setPinSetup] = useState(false);
  const [toast, setToast] = useState(null);
  const [parentTab, setParentTab] = useState("review");
  const [now, setNow] = useState(Date.now());
  const [cashoutModal, setCashoutModal] = useState(false);
  const [cashoutAmt, setCashoutAmt] = useState("");

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30000);
    return () => clearInterval(t);
  }, []);

  const notify = useCallback((msg, warn = false) => {
    setToast({ msg, warn });
    setTimeout(() => setToast(null), 2400);
  }, []);

  // ── load / save / live sync ──
  useEffect(() => {
    (async () => {
      try {
        const res = await storage.get("bibble-board-v1");
        if (res?.value) setState(hydrate(JSON.parse(res.value)));
      } catch (e) { /* first run */ }
      setLoading(false);
    })();

    // When another device writes (kid turns in a chore, other parent approves),
    // apply it here live. storage.subscribe is a no-op in local-only mode.
    const unsubscribe = storage.subscribe("bibble-board-v1", (value) => {
      try {
        setState(hydrate(JSON.parse(value)));
      } catch (e) { console.error("bad sync payload", e); }
    });
    return unsubscribe;
  }, []);

  const persist = useCallback(async (next) => {
    setState(next);
    try {
      await storage.set("bibble-board-v1", JSON.stringify(next));
    } catch (e) { console.error("save failed", e); }
  }, []);

  const update = useCallback((patch) => {
    persist({ ...state, ...patch });
  }, [state, persist]);

  // ── derived per-child ──
  const childStats = useMemo(() => {
    const map = {};
    for (const c of state.children) {
      const entries = state.log.filter((e) => e.childId === c.id);
      const approved = entries.filter((e) => e.status === "approved");
      const adj = state.adjustments.filter((a) => a.childId === c.id);
      const earnedAllTime = approved.reduce((s, e) => s + e.payout, 0) + adj.reduce((s, a) => s + a.amount, 0);
      const wk = weekKey();
      const earnedThisWeek = approved.filter((e) => e.weekKey === wk).reduce((s, e) => s + e.payout, 0);
      const pending = entries.filter((e) => e.status === "pending");
      const dk = dayKey();
      const doneToday = entries.filter((e) => e.dayKey === dk && e.status !== "rejected").length;
      const doneThisWeek = entries.filter((e) => e.weekKey === wk && e.status !== "rejected").length;
      const pendingCashouts = state.cashouts.filter((x) => x.childId === c.id && x.status === "pending");
      const availableBalance = earnedAllTime - pendingCashouts.reduce((s, x) => s + x.amount, 0);

      // daily streak: consecutive days (ending today or yesterday) with >=1 non-rejected submission
      const activeDays = new Set(entries.filter((e) => e.status !== "rejected").map((e) => e.dayKey));
      let streakDays = 0;
      let cursor = activeDays.has(dk) ? dk : prevDayKey(dk);
      while (activeDays.has(cursor)) {
        streakDays++;
        cursor = prevDayKey(cursor);
      }
      const streakAliveToday = activeDays.has(dk);

      map[c.id] = {
        entries, approved, pending, earnedAllTime, earnedThisWeek, doneToday, doneThisWeek,
        adjustments: adj, pendingCashouts, availableBalance, streakDays, streakAliveToday,
      };
    }
    return map;
  }, [state]);

  function comboActiveFor(childId) {
    if (!state.combo.enabled) return false;
    const s = childStats[childId];
    if (!s) return false;
    const done = state.combo.period === "day" ? s.doneToday : s.doneThisWeek;
    return done >= state.combo.count;
  }

  const activeConditionMult = useMemo(
    () => state.conditions.filter((c) => c.active).reduce((m, c) => m * c.multiplier, 1),
    [state.conditions]
  );

  function payoutFor(quest, childId) {
    const qm = questMultNow(quest);
    const cm = comboActiveFor(childId) ? state.combo.multiplier : 1;
    return Math.round(quest.value * qm * cm * activeConditionMult * 100) / 100;
  }

  // ── streak reward granting ──
  function maybeGrantStreak(nextState, childId) {
    const st = nextState.streak;
    if (!st.enabled || st.targetDays < 2) return nextState;
    // recompute streak from nextState.log
    const entries = nextState.log.filter((e) => e.childId === childId && e.status !== "rejected");
    const activeDays = new Set(entries.map((e) => e.dayKey));
    const dk = dayKey();
    if (!activeDays.has(dk)) return nextState;
    let streakDays = 0, cursor = dk;
    while (activeDays.has(cursor)) { streakDays++; cursor = prevDayKey(cursor); }
    const grantKey = `${childId}:${dk}`;
    if (streakDays > 0 && streakDays % st.targetDays === 0 && !nextState.grantedStreaks.includes(grantKey)) {
      const granted = [...nextState.grantedStreaks, grantKey];
      const adjustments = st.rewardAmount > 0
        ? [...nextState.adjustments, {
            id: "a" + Date.now(),
            childId,
            amount: st.rewardAmount,
            note: `${streakDays}-day streak reward${st.rewardText ? ` — ${st.rewardText}` : ""}`,
            date: new Date().toISOString(),
          }]
        : nextState.adjustments;
      return { ...nextState, grantedStreaks: granted, adjustments, _streakHit: { days: streakDays, text: st.rewardText, amt: st.rewardAmount } };
    }
    return nextState;
  }

  // ── child actions ──
  function questAvailability(quest, childId) {
    const s = childStats[childId];
    const entries = s.entries.filter((e) => e.questId === quest.id && e.status !== "rejected");
    if (quest.recurrence === "once" && entries.length > 0) return { ok: false, why: "Completed" };
    if (quest.recurrence === "daily" && entries.some((e) => e.dayKey === dayKey())) return { ok: false, why: "Done today" };
    if (quest.recurrence === "weekly" && entries.some((e) => e.weekKey === weekKey())) return { ok: false, why: "Done this week" };
    return { ok: true };
  }

  async function acceptQuest(quest, isPopup = false) {
    const childId = activeChild.id;
    const comboOn = comboActiveFor(childId);
    const qm = questMultNow(quest);
    const cm = comboOn ? state.combo.multiplier : 1;
    const payout = Math.round(quest.value * qm * cm * activeConditionMult * 100) / 100;

    const s = childStats[childId];
    if (s.earnedThisWeek + payout > state.weeklyCap) {
      notify(`Mip mip! That passes the ${fmtMoney(state.weeklyCap)} weekly snack limit`, true);
      return;
    }

    const entry = {
      id: Date.now(),
      questId: quest.id,
      name: quest.name,
      baseValue: quest.value,
      multiplier: qm,
      comboMult: cm,
      conditionMult: activeConditionMult,
      payout,
      childId,
      status: "pending",
      submittedAt: new Date().toISOString(),
      dayKey: dayKey(),
      weekKey: weekKey(),
      isPopup,
    };
    let next = { ...state, log: [entry, ...state.log] };
    if (isPopup) next.popups = state.popups.filter((p) => p.id !== quest.id);
    next = maybeGrantStreak(next, childId);
    const hit = next._streakHit;
    delete next._streakHit;
    await persist(next);
    if (hit) {
      notify(`🔥 ${hit.days}-DAY STREAK!! ${hit.amt > 0 ? `+${fmtMoney(hit.amt)} ` : ""}${hit.text || "Bap bap bap!!"}`);
    } else {
      notify(`${pick(GIBBERISH.submit)} ${fmtMoney(payout)} pending`);
    }
  }

  async function requestCashout() {
    const amt = Math.round(Number(cashoutAmt) * 100) / 100;
    const s = childStats[activeChild.id];
    if (!amt || amt <= 0) return;
    if (amt > s.availableBalance) {
      notify("Boo bap — that's more than your snack fund", true);
      return;
    }
    await update({
      cashouts: [...state.cashouts, {
        id: "w" + Date.now(),
        childId: activeChild.id,
        amount: amt,
        status: "pending",
        requestedAt: new Date().toISOString(),
      }],
    });
    setCashoutModal(false);
    setCashoutAmt("");
    notify(`Cash out request sent — ${fmtMoney(amt)}, mip mip`);
  }

  // ── parent actions ──
  async function reviewEntry(id, status) {
    await update({
      log: state.log.map((e) => (e.id === id ? { ...e, status, reviewedAt: new Date().toISOString() } : e)),
    });
    notify(status === "approved" ? pick(GIBBERISH.approve) : pick(GIBBERISH.deny), status === "rejected");
  }

  async function reviewCashout(id, status) {
    const req = state.cashouts.find((x) => x.id === id);
    if (!req) return;
    let next = {
      ...state,
      cashouts: state.cashouts.map((x) => (x.id === id ? { ...x, status } : x)),
    };
    if (status === "approved") {
      next.adjustments = [...state.adjustments, {
        id: "a" + Date.now(),
        childId: req.childId,
        amount: -req.amount,
        note: "Cashed out (paid in real money)",
        date: new Date().toISOString(),
      }];
    }
    await persist(next);
    notify(status === "approved" ? `Paid out ${fmtMoney(req.amount)} — bap bap!` : "Cash out denied", status === "rejected");
  }

  async function parentCashout(childId, amount, note = "Cashed out by Keeper") {
    const amt = Math.round(Number(amount) * 100) / 100;
    if (!amt || amt <= 0) return;
    await update({
      adjustments: [...state.adjustments, {
        id: "a" + Date.now(),
        childId,
        amount: -amt,
        note,
        date: new Date().toISOString(),
      }],
    });
    notify(`Paid out ${fmtMoney(amt)}`);
  }

  if (loading) {
    return <div style={S.app}><div style={{ ...S.container, textAlign: "center", paddingTop: 80, color: "#a855f7" }}>Fluffing up… bap bap…</div></div>;
  }

  return (
    <div style={S.app}>
      <div style={S.container}>
        {toast && <div style={{ ...S.toast, background: toast.warn ? "#db2777" : "#7c3aed" }}>{toast.msg}</div>}

        {screen === "profiles" && (
          <ProfileScreen
            state={state}
            childStats={childStats}
            onChild={(c) => { setActiveChild(c); setScreen("child"); }}
            onParent={() => {
              if (!state.pin) { setPinSetup(true); setPinInput(""); }
              else { setScreen("pin"); setPinInput(""); setPinError(""); }
            }}
          />
        )}

        {pinSetup && (
          <Modal>
            <h3 style={S.modalTitle}>Set the Snack Keeper PIN</h3>
            <p style={S.modalSub}>4 digits. Guards the snack vault.</p>
            <input style={S.pinInput} type="password" inputMode="numeric" maxLength={4} value={pinInput}
              onChange={(e) => setPinInput(e.target.value.replace(/\D/g, ""))} autoFocus />
            <div style={S.row8}>
              <button style={S.btnGhost} onClick={() => setPinSetup(false)}>Cancel</button>
              <button style={S.btnPink} disabled={pinInput.length !== 4}
                onClick={async () => { await update({ pin: pinInput }); setPinSetup(false); setScreen("parent"); }}>
                Set PIN
              </button>
            </div>
          </Modal>
        )}

        {screen === "pin" && (
          <Modal>
            <h3 style={S.modalTitle}>Snack Keeper PIN</h3>
            <input style={S.pinInput} type="password" inputMode="numeric" maxLength={4} value={pinInput}
              onChange={(e) => { setPinInput(e.target.value.replace(/\D/g, "")); setPinError(""); }}
              onKeyDown={(e) => { if (e.key === "Enter" && pinInput === state.pin) { setScreen("parent"); } }}
              autoFocus />
            {pinError && <p style={{ color: "#db2777", fontSize: 13, margin: "6px 0 0" }}>Boo bap. Wrong PIN.</p>}
            <div style={S.row8}>
              <button style={S.btnGhost} onClick={() => setScreen("profiles")}>Back</button>
              <button style={S.btnPink} disabled={pinInput.length !== 4}
                onClick={() => { if (pinInput === state.pin) setScreen("parent"); else setPinError("wrong"); }}>
                Enter
              </button>
            </div>
          </Modal>
        )}

        {cashoutModal && activeChild && (
          <Modal>
            <h3 style={S.modalTitle}>💸 Cash Out</h3>
            <p style={S.modalSub}>
              Snack fund: <b>{fmtMoney(childStats[activeChild.id].availableBalance)}</b> available.
              The Keeper of Snacks approves and pays you in real money.
            </p>
            <input style={{ ...S.input, width: "100%", boxSizing: "border-box", fontSize: 18, textAlign: "center" }}
              type="number" min="0.5" step="0.5" placeholder="$ amount"
              value={cashoutAmt} onChange={(e) => setCashoutAmt(e.target.value)} autoFocus />
            <div style={S.row8}>
              <button style={S.btnGhost} onClick={() => { setCashoutModal(false); setCashoutAmt(""); }}>Cancel</button>
              <button style={S.btnGhost} onClick={() => setCashoutAmt(String(childStats[activeChild.id].availableBalance))}>
                All of it
              </button>
              <button style={S.btnPink} onClick={requestCashout}>Request</button>
            </div>
          </Modal>
        )}

        {screen === "child" && activeChild && (
          <ChildDashboard
            state={state}
            child={activeChild}
            stats={childStats[activeChild.id]}
            comboActive={comboActiveFor(activeChild.id)}
            activeConditionMult={activeConditionMult}
            questAvailability={questAvailability}
            payoutFor={payoutFor}
            onAccept={acceptQuest}
            onCashout={() => setCashoutModal(true)}
            onBack={() => setScreen("profiles")}
            now={now}
          />
        )}

        {screen === "parent" && (
          <ParentDashboard
            state={state}
            childStats={childStats}
            tab={parentTab}
            setTab={setParentTab}
            update={update}
            reviewEntry={reviewEntry}
            reviewCashout={reviewCashout}
            parentCashout={parentCashout}
            notify={notify}
            onBack={() => setScreen("profiles")}
            now={now}
          />
        )}
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────
function ProfileScreen({ state, childStats, onChild, onParent }) {
  return (
    <div style={{ textAlign: "center", paddingTop: 40 }}>
      <div style={{ fontSize: 44, marginBottom: 2 }}>🩷</div>
      <h1 style={S.gameTitle}>BIBBLE BOARD</h1>
      <p style={S.tagline}>do chores · get snack money · bee dee bap</p>
      <p style={{ fontSize: 11, color: CLOUD ? "#059669" : "#c084fc", margin: "4px 0 0", fontWeight: 700 }}>
        {CLOUD ? "☁️ synced across devices" : "📱 this device only"}
      </p>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 14, justifyContent: "center", marginTop: 28 }}>
        {state.children.map((c) => (
          <button key={c.id} style={S.profileCard} onClick={() => onChild(c)}>
            <span style={{ fontSize: 40 }}>{c.emoji}</span>
            <span style={{ fontWeight: 800, fontSize: 15 }}>{c.name}</span>
            <span style={{ color: "#db2777", fontSize: 13, fontWeight: 700 }}>
              {fmtMoney(childStats[c.id]?.earnedAllTime ?? 0)} snack fund
            </span>
            {(childStats[c.id]?.streakDays ?? 0) > 0 && (
              <span style={{ fontSize: 12, color: "#d97706", fontWeight: 700 }}>
                🔥 {childStats[c.id].streakDays}-day streak
              </span>
            )}
          </button>
        ))}
        <button style={{ ...S.profileCard, borderColor: "#c4b5fd" }} onClick={onParent}>
          <span style={{ fontSize: 40 }}>🗝️</span>
          <span style={{ fontWeight: 800, fontSize: 15 }}>Keeper of Snacks</span>
          <span style={{ color: "#8b5cf6", fontSize: 13 }}>Parent</span>
        </button>
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────
function ChildDashboard({ state, child, stats, comboActive, activeConditionMult, questAvailability, payoutFor, onAccept, onCashout, onBack, now }) {
  const livePopups = state.popups.filter((p) => new Date(p.expiresAt) > new Date());
  const capPct = Math.min((stats.earnedThisWeek / state.weeklyCap) * 100, 100);
  const combo = state.combo;
  const doneCount = combo.period === "day" ? stats.doneToday : stats.doneThisWeek;
  const th = state.tierThresholds;
  const sorted = sortQuests(state.quests, state.sortMode);
  const streakCfg = state.streak;
  const activeConditions = state.conditions.filter((c) => c.active);
  const inactiveConditions = state.conditions.filter((c) => !c.active);

  return (
    <div>
      <div style={S.childHeader}>
        <button style={S.backBtn} onClick={onBack}>←</button>
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <span style={{ fontSize: 30 }}>{child.emoji}</span>
          <div>
            <div style={{ fontWeight: 800, fontSize: 17 }}>{child.name}</div>
            <div style={{ fontSize: 12, color: "#a855f7" }}>Certified Fuzzlet</div>
          </div>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
          <div style={S.snackPill}>
            <span style={{ fontSize: 16 }}>🍬</span>
            <span style={{ fontWeight: 800 }}>{fmtMoney(stats.earnedAllTime)}</span>
          </div>
          <button style={S.cashoutBtn} onClick={onCashout} title="Cash out your snack fund">💸</button>
        </div>
      </div>

      {/* daily streak */}
      {streakCfg.enabled && (
        <div style={S.streakCard}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 4 }}>
            <span style={{ fontWeight: 800, fontSize: 14 }}>
              🔥 {stats.streakDays}-day streak{!stats.streakAliveToday && stats.streakDays > 0 ? " — do a chore today to keep it!" : ""}
            </span>
            <span style={{ fontSize: 12, color: "#d97706", fontWeight: 700 }}>
              {stats.streakDays % streakCfg.targetDays === 0 && stats.streakDays > 0 && stats.streakAliveToday
                ? "REWARD DAY!!"
                : `${streakCfg.targetDays - (stats.streakDays % streakCfg.targetDays)} days to reward`}
            </span>
          </div>
          {(streakCfg.rewardText || streakCfg.rewardAmount > 0) && (
            <div style={{ fontSize: 12, color: "#92400e", marginTop: 4 }}>
              Every {streakCfg.targetDays} days: {streakCfg.rewardAmount > 0 ? `+${fmtMoney(streakCfg.rewardAmount)}` : ""}
              {streakCfg.rewardAmount > 0 && streakCfg.rewardText ? " + " : ""}{streakCfg.rewardText}
            </div>
          )}
          <div style={S.streakDots}>
            {Array.from({ length: streakCfg.targetDays }).map((_, i) => (
              <span key={i} style={{
                ...S.streakDot,
                background: i < (stats.streakDays % streakCfg.targetDays || (stats.streakDays > 0 && stats.streakAliveToday ? streakCfg.targetDays : 0)) ? "#f59e0b" : "#fde68a",
              }} />
            ))}
          </div>
        </div>
      )}

      {/* weekly snack meter */}
      <div style={S.capCard}>
        <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12, color: "#a855f7", marginBottom: 6 }}>
          <span>SNACK METER · THIS WEEK{activeConditionMult > 1 ? ` · BOOSTED ${activeConditionMult}×` : ""}</span>
          <span style={{ color: "#581c87", fontWeight: 800 }}>
            {fmtMoney(stats.earnedThisWeek)} / {fmtMoney(state.weeklyCap)}
          </span>
        </div>
        <div style={S.meterTrack}><div style={{ ...S.meterFill, width: `${capPct}%` }} /></div>
        {stats.pending.length > 0 && (
          <div style={{ fontSize: 12, color: "#db2777", marginTop: 6 }}>
            ⏳ {fmtMoney(stats.pending.reduce((s, e) => s + e.payout, 0))} waiting on the Keeper of Snacks
          </div>
        )}
        {stats.pendingCashouts.length > 0 && (
          <div style={{ fontSize: 12, color: "#7c3aed", marginTop: 4 }}>
            💸 {fmtMoney(stats.pendingCashouts.reduce((s, x) => s + x.amount, 0))} cash out requested
          </div>
        )}
      </div>

      {/* special condition boosts */}
      {activeConditions.length > 0 && (
        <div style={{ ...S.comboBanner, ...S.conditionActive }}>
          {activeConditions.map((c) => (
            <div key={c.id}>🌟 <b>{c.name}</b> — verified! Everything pays <b>{c.multiplier}×</b></div>
          ))}
        </div>
      )}
      {inactiveConditions.length > 0 && (
        <div style={S.comboBanner}>
          {inactiveConditions.map((c) => (
            <div key={c.id}>🎯 <b>{c.name}</b> → unlocks <b>{c.multiplier}×</b> on everything (Keeper verifies)</div>
          ))}
        </div>
      )}

      {/* sugar rush */}
      {combo.enabled && (
        <div style={{ ...S.comboBanner, ...(comboActive ? S.comboActive : {}) }}>
          {comboActive ? (
            <>🍭 <b>SUGAR RUSH!!</b> bap bap bap — everything pays <b>{combo.multiplier}×</b> right now</>
          ) : (
            <>🍬 <b>{combo.count - doneCount}</b> more chore{combo.count - doneCount !== 1 ? "s" : ""} {combo.period === "day" ? "today" : "this week"} until <b>SUGAR RUSH</b> ({combo.multiplier}× on everything)</>
          )}
        </div>
      )}

      {/* plumple drops */}
      {livePopups.length > 0 && (
        <div style={{ marginBottom: 20 }}>
          <h3 style={{ ...S.sectionH, color: TIER_META.legendary.color }}>🍇 PLUMPLE DROPS — EAT FAST</h3>
          {livePopups.map((p) => (
            <QuestCard
              key={p.id}
              quest={p}
              tier="legendary"
              comboActive={comboActive}
              comboMult={state.combo.multiplier}
              conditionMult={activeConditionMult}
              payout={payoutFor(p, child.id)}
              sub={`Gone in ${timeLeft(p.expiresAt) ?? "…"}`}
              onAccept={() => onAccept(p, true)}
            />
          ))}
        </div>
      )}

      {/* chores by tier (auto-tiered by value) */}
      {["common", "rare", "epic"].map((tier) => {
        const list = sorted.filter((q) => tierFor(q.value, th) === tier);
        if (!list.length) return null;
        const t = TIER_META[tier];
        return (
          <div key={tier} style={{ marginBottom: 20 }}>
            <h3 style={{ ...S.sectionH, color: t.color }}>
              {t.icon} {t.label.toUpperCase()} CHORES
            </h3>
            {list.map((q) => {
              const avail = questAvailability(q, child.id);
              return (
                <QuestCard
                  key={q.id}
                  quest={q}
                  tier={tier}
                  comboActive={comboActive}
                  comboMult={state.combo.multiplier}
                  conditionMult={activeConditionMult}
                  payout={payoutFor(q, child.id)}
                  sub={q.recurrence === "daily" ? "Daily" : q.recurrence === "weekly" ? "Weekly" : "One-time"}
                  disabled={!avail.ok}
                  disabledWhy={avail.why}
                  onAccept={() => onAccept(q, false)}
                />
              );
            })}
          </div>
        );
      })}

      {/* the babble log */}
      {(stats.entries.length > 0 || stats.pendingCashouts.length > 0) && (
        <div style={{ marginBottom: 30 }}>
          <h3 style={S.sectionH}>📖 THE BABBLE LOG</h3>
          {stats.pendingCashouts.map((x) => (
            <div key={x.id} style={S.logRow}>
              <div>
                <div style={{ fontSize: 14, fontWeight: 700 }}>💸 Cash out request</div>
                <div style={{ fontSize: 11, color: "#c084fc" }}>{fmtWhen(x.requestedAt)}</div>
              </div>
              <div style={{ textAlign: "right" }}>
                <div style={{ fontWeight: 800, color: "#7c3aed" }}>{fmtMoney(x.amount)}</div>
                <div style={{ fontSize: 10, fontWeight: 800, color: "#d97706" }}>PENDING</div>
              </div>
            </div>
          ))}
          {stats.entries.slice(0, 10).map((e) => (
            <div key={e.id} style={S.logRow}>
              <div>
                <div style={{ fontSize: 14, fontWeight: 700 }}>{e.name}</div>
                <div style={{ fontSize: 11, color: "#c084fc" }}>{fmtWhen(e.submittedAt)}</div>
              </div>
              <div style={{ textAlign: "right" }}>
                <div style={{ fontWeight: 800, color: "#db2777" }}>{fmtMoney(e.payout)}</div>
                <div style={{
                  fontSize: 10, fontWeight: 800, textTransform: "uppercase", letterSpacing: 0.5,
                  color: e.status === "approved" ? "#059669" : e.status === "rejected" ? "#db2777" : "#d97706",
                }}>{e.status}</div>
              </div>
            </div>
          ))}
          {stats.adjustments.map((a) => (
            <div key={a.id} style={S.logRow}>
              <div>
                <div style={{ fontSize: 14, fontWeight: 700 }}>{a.amount < 0 ? "💸" : "🎁"} {a.note || (a.amount < 0 ? "Deduction" : "Bonus")}</div>
                <div style={{ fontSize: 11, color: "#c084fc" }}>{fmtWhen(a.date)}</div>
              </div>
              <div style={{ fontWeight: 800, color: a.amount < 0 ? "#db2777" : "#059669" }}>
                {a.amount < 0 ? "−" : "+"}{fmtMoney(Math.abs(a.amount))}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function QuestCard({ quest, tier, comboActive, comboMult, conditionMult, payout, sub, disabled, disabledWhy, onAccept }) {
  const t = TIER_META[tier];
  const qm = questMultNow(quest);
  const multExpiry = qm > 1 && quest.multiplierExpiresAt ? timeLeft(quest.multiplierExpiresAt) : null;
  const hasBoost = qm > 1 || comboActive || conditionMult > 1;
  return (
    <div style={{
      ...S.questCard,
      borderColor: t.color + "55",
      boxShadow: `0 2px 5px rgba(139,92,246,0.12)${hasBoost ? `, 0 0 14px ${t.glow}` : ""}`,
      opacity: disabled ? 0.45 : 1,
    }}>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
          <span style={{ fontWeight: 800, fontSize: 15 }}>{quest.name}</span>
          {qm > 1 && (
            <span style={S.multBadge}>
              {MULT_BADGE(qm)}{multExpiry ? ` · ${multExpiry}` : ""}
            </span>
          )}
          {comboActive && (
            <span style={{ ...S.multBadge, background: "#fbcfe8", borderColor: "#ec4899", color: "#9d174d" }}>🍭{comboMult}× rush</span>
          )}
          {conditionMult > 1 && (
            <span style={{ ...S.multBadge, background: "#ede9fe", borderColor: "#8b5cf6", color: "#5b21b6" }}>🌟{conditionMult}×</span>
          )}
        </div>
        <div style={{ fontSize: 12, color: "#a855f7", marginTop: 2 }}>
          {sub}{disabled && disabledWhy ? ` · ${disabledWhy}` : ""}
        </div>
      </div>
      <div style={{ textAlign: "right", marginLeft: 10 }}>
        <div style={{ fontWeight: 800, fontSize: 17, color: "#db2777" }}>
          🍬 {fmtMoney(payout)}
        </div>
        {hasBoost && (
          <div style={{ fontSize: 11, color: "#c084fc", textDecoration: "line-through" }}>{fmtMoney(quest.value)}</div>
        )}
        <button style={{ ...S.acceptBtn, opacity: disabled ? 0.4 : 1 }} disabled={disabled} onClick={onAccept}>
          Bap It In
        </button>
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────
function ParentDashboard({ state, childStats, tab, setTab, update, reviewEntry, reviewCashout, parentCashout, notify, onBack, now }) {
  const pendingAll = state.log.filter((e) => e.status === "pending");
  const pendingCash = state.cashouts.filter((x) => x.status === "pending");
  const badge = pendingAll.length + pendingCash.length;

  return (
    <div>
      <div style={S.childHeader}>
        <button style={S.backBtn} onClick={onBack}>←</button>
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <span style={{ fontSize: 28 }}>🗝️</span>
          <div style={{ fontWeight: 800, fontSize: 17 }}>Keeper of Snacks</div>
        </div>
        <div style={{ width: 36 }} />
      </div>

      <div style={S.tabBar}>
        {[
          ["review", `Review${badge ? ` (${badge})` : ""}`],
          ["quests", "Chores"],
          ["popups", "Plumples"],
          ["boosts", "Boosts"],
          ["children", "Fuzzlets"],
          ["rules", "Rules"],
        ].map(([id, label]) => (
          <button key={id} style={{ ...S.tab, ...(tab === id ? S.tabActive : {}) }} onClick={() => setTab(id)}>
            {label}
          </button>
        ))}
      </div>

      {tab === "review" && <ReviewTab state={state} childStats={childStats} reviewEntry={reviewEntry} reviewCashout={reviewCashout} />}
      {tab === "quests" && <QuestsTab state={state} update={update} notify={notify} />}
      {tab === "popups" && <PopupsTab state={state} update={update} notify={notify} now={now} />}
      {tab === "boosts" && <BoostsTab state={state} update={update} notify={notify} />}
      {tab === "children" && <ChildrenTab state={state} childStats={childStats} update={update} parentCashout={parentCashout} notify={notify} />}
      {tab === "rules" && <RulesTab state={state} update={update} notify={notify} />}
    </div>
  );
}

function ReviewTab({ state, childStats, reviewEntry, reviewCashout }) {
  const pending = state.log.filter((e) => e.status === "pending");
  const pendingCash = state.cashouts.filter((x) => x.status === "pending");
  const childName = (id) => state.children.find((c) => c.id === id)?.name ?? "?";
  const childEmoji = (id) => state.children.find((c) => c.id === id)?.emoji ?? "🙂";

  return (
    <div>
      {pendingCash.length > 0 && (
        <>
          <h3 style={S.sectionH}>💸 CASH OUT REQUESTS</h3>
          {pendingCash.map((x) => (
            <div key={x.id} style={{ ...S.reviewCard, borderColor: "#ddd6fe" }}>
              <div style={{ flex: 1 }}>
                <div style={{ fontWeight: 800, fontSize: 14 }}>
                  {childEmoji(x.childId)} {childName(x.childId)} wants to cash out
                </div>
                <div style={{ fontSize: 11, color: "#c084fc" }}>{fmtWhen(x.requestedAt)} · balance {fmtMoney(childStats[x.childId]?.earnedAllTime ?? 0)}</div>
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                <span style={{ fontWeight: 800, color: "#7c3aed", marginRight: 4 }}>{fmtMoney(x.amount)}</span>
                <button style={S.approveBtn} onClick={() => reviewCashout(x.id, "approved")}>✓</button>
                <button style={S.denyBtn} onClick={() => reviewCashout(x.id, "rejected")}>✕</button>
              </div>
            </div>
          ))}
          <div style={{ height: 14 }} />
        </>
      )}

      <h3 style={S.sectionH}>WAITING FOR THE VERDICT</h3>
      {pending.length === 0 && <p style={S.mutedP}>All quiet. Bibble naps.</p>}
      {pending.map((e) => (
        <div key={e.id} style={S.reviewCard}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontWeight: 800, fontSize: 14 }}>
              {childEmoji(e.childId)} {childName(e.childId)} — {e.name} {e.isPopup ? "🍇" : ""}
            </div>
            <div style={{ fontSize: 11, color: "#c084fc" }}>
              {fmtWhen(e.submittedAt)}
              {(e.multiplier > 1 || e.comboMult > 1 || (e.conditionMult || 1) > 1) &&
                ` · base ${fmtMoney(e.baseValue)}${e.multiplier > 1 ? ` × ${e.multiplier}` : ""}${e.comboMult > 1 ? ` × ${e.comboMult} rush` : ""}${(e.conditionMult || 1) > 1 ? ` × ${e.conditionMult} boost` : ""}`}
            </div>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <span style={{ fontWeight: 800, color: "#db2777", marginRight: 4 }}>{fmtMoney(e.payout)}</span>
            <button style={S.approveBtn} onClick={() => reviewEntry(e.id, "approved")}>✓</button>
            <button style={S.denyBtn} onClick={() => reviewEntry(e.id, "rejected")}>✕</button>
          </div>
        </div>
      ))}

      <h3 style={{ ...S.sectionH, marginTop: 24 }}>SNACK FUNDS BY FUZZLET</h3>
      {state.children.map((c) => {
        const s = childStats[c.id];
        return (
          <div key={c.id} style={S.statRow}>
            <span style={{ fontWeight: 700 }}>
              {c.emoji} {c.name}{s.streakDays > 0 ? ` 🔥${s.streakDays}` : ""}
            </span>
            <span style={{ fontSize: 13, color: "#a855f7" }}>
              week <b style={{ color: "#581c87" }}>{fmtMoney(s.earnedThisWeek)}</b> · all-time <b style={{ color: "#db2777" }}>{fmtMoney(s.earnedAllTime)}</b>
            </span>
          </div>
        );
      })}
    </div>
  );
}

function QuestsTab({ state, update, notify }) {
  const [form, setForm] = useState({ name: "", value: "", recurrence: "daily", multiplier: 1, multHours: "" });
  const th = state.tierThresholds;

  const addQuest = () => {
    if (!form.name.trim() || !form.value) return;
    const mult = Number(form.multiplier);
    update({
      quests: [...state.quests, {
        id: "q" + Date.now(),
        name: form.name.trim(),
        value: Number(form.value),
        recurrence: form.recurrence,
        multiplier: mult,
        multiplierExpiresAt: mult > 1 && form.multHours
          ? new Date(Date.now() + Number(form.multHours) * 3600000).toISOString()
          : null,
      }],
    });
    setForm({ name: "", value: "", recurrence: "daily", multiplier: 1, multHours: "" });
    notify("Chore added, bap bap");
  };

  const patchQuest = (id, patch) => {
    update({ quests: state.quests.map((q) => (q.id === id ? { ...q, ...patch } : q)) });
  };

  const setQuestMult = (id, mult, hours) => {
    patchQuest(id, {
      multiplier: mult,
      multiplierExpiresAt: mult > 1 && hours
        ? new Date(Date.now() + hours * 3600000).toISOString()
        : null,
    });
  };

  const move = (idx, dir) => {
    const arr = [...state.quests];
    const j = idx + dir;
    if (j < 0 || j >= arr.length) return;
    [arr[idx], arr[j]] = [arr[j], arr[idx]];
    update({ quests: arr, sortMode: "manual" });
  };

  const sorted = sortQuests(state.quests, state.sortMode);

  return (
    <div>
      <h3 style={S.sectionH}>ADD CHORE</h3>
      <p style={S.mutedP}>
        Tier is automatic from the dollar amount: 🫧 Nibble ≤ {fmtMoney(th.nibbleMax)} · 🧁 Snack ≤ {fmtMoney(th.snackMax)} · 🍰 Feast above.
        Change the cutoffs in Rules.
      </p>
      <div style={S.formCard}>
        <input style={S.input} placeholder="Chore name" value={form.name}
          onChange={(e) => setForm({ ...form, name: e.target.value })} />
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <input style={{ ...S.input, width: 70, flex: "none" }} type="number" min="0.5" step="0.5" placeholder="$"
            value={form.value} onChange={(e) => setForm({ ...form, value: e.target.value })} />
          <select style={S.input} value={form.recurrence} onChange={(e) => setForm({ ...form, recurrence: e.target.value })}>
            <option value="daily">Daily</option>
            <option value="weekly">Weekly</option>
            <option value="once">One-time</option>
          </select>
          <select style={S.input} value={form.multiplier} onChange={(e) => setForm({ ...form, multiplier: e.target.value })}>
            <option value={1}>No multiplier</option>
            <option value={1.5}>✨1.5×</option>
            <option value={2}>✨2×</option>
            <option value={3}>✨3×</option>
          </select>
          {Number(form.multiplier) > 1 && (
            <input style={{ ...S.input, width: 110, flex: "none" }} type="number" min="1" step="1"
              placeholder="Timer (hrs)" title="Multiplier expires after this many hours. Blank = never."
              value={form.multHours} onChange={(e) => setForm({ ...form, multHours: e.target.value })} />
          )}
        </div>
        <button style={S.btnPink} onClick={addQuest}>Add Chore</button>
      </div>

      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: 20, marginBottom: 8 }}>
        <h3 style={{ ...S.sectionH, margin: 0 }}>THE MENU ({state.quests.length})</h3>
        <select style={{ ...S.input, flex: "none", width: 130, padding: "6px 8px" }} value={state.sortMode}
          onChange={(e) => update({ sortMode: e.target.value })}>
          <option value="manual">Manual order</option>
          <option value="name">Name A–Z</option>
          <option value="value-asc">$ low → high</option>
          <option value="value-desc">$ high → low</option>
        </select>
      </div>

      {sorted.map((q, idx) => {
        const tier = tierFor(q.value, th);
        const qm = questMultNow(q);
        const expiry = q.multiplier > 1 && q.multiplierExpiresAt ? timeLeft(q.multiplierExpiresAt) : null;
        const expired = q.multiplier > 1 && q.multiplierExpiresAt && !expiry;
        return (
          <div key={q.id} style={{ ...S.reviewCard, flexWrap: "wrap" }}>
            <div style={{ flex: 1, minWidth: 140 }}>
              <div style={{ fontWeight: 800, fontSize: 14, color: TIER_META[tier].color }}>
                {TIER_META[tier].icon} {q.name}{" "}
                {qm > 1 && <span style={S.multBadge}>{MULT_BADGE(qm)}{expiry ? ` · ${expiry}` : ""}</span>}
                {expired && <span style={{ ...S.multBadge, background: "#f3e8ff", borderColor: "#c4b5fd", color: "#7c3aed" }}>⏱ expired</span>}
              </div>
              <div style={{ fontSize: 11, color: "#c084fc" }}>{q.recurrence} · {TIER_META[tier].label}</div>
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
              {state.sortMode === "manual" && (
                <>
                  <button style={S.moveBtn} onClick={() => move(idx, -1)}>↑</button>
                  <button style={S.moveBtn} onClick={() => move(idx, 1)}>↓</button>
                </>
              )}
              <input style={{ ...S.input, width: 60, padding: "6px 8px" }} type="number" min="0.5" step="0.5"
                value={q.value} onChange={(e) => patchQuest(q.id, { value: Number(e.target.value) || 0 })} />
              <select style={{ ...S.input, padding: "6px 8px" }} value={q.multiplier}
                onChange={(e) => {
                  const m = Number(e.target.value);
                  const hrs = m > 1 ? prompt("Multiplier timer in hours? (blank = no expiry)") : null;
                  setQuestMult(q.id, m, hrs ? Number(hrs) : null);
                }}>
                <option value={1}>1×</option>
                <option value={1.5}>1.5×</option>
                <option value={2}>2×</option>
                <option value={3}>3×</option>
              </select>
              <select style={{ ...S.input, padding: "6px 8px" }} value={q.recurrence}
                onChange={(e) => patchQuest(q.id, { recurrence: e.target.value })}>
                <option value="daily">Daily</option>
                <option value="weekly">Weekly</option>
                <option value="once">Once</option>
              </select>
              <button style={S.denyBtn} onClick={() => update({ quests: state.quests.filter((x) => x.id !== q.id) })}>✕</button>
            </div>
          </div>
        );
      })}
    </div>
  );
}

function PopupsTab({ state, update, notify, now }) {
  const [form, setForm] = useState({ name: "", value: "", hours: "", multiplier: 1 });

  const addPopup = () => {
    if (!form.name.trim() || !form.value || !form.hours || Number(form.hours) <= 0) return;
    const expiresAt = new Date(Date.now() + Number(form.hours) * 3600000).toISOString();
    update({
      popups: [...state.popups, {
        id: "p" + Date.now(),
        name: form.name.trim(),
        value: Number(form.value),
        multiplier: Number(form.multiplier),
        multiplierExpiresAt: null,
        expiresAt,
      }],
    });
    setForm({ name: "", value: "", hours: "", multiplier: 1 });
    notify("Plumple dropped! Mip mip!");
  };

  const live = state.popups.filter((p) => new Date(p.expiresAt) > new Date());
  const expired = state.popups.filter((p) => new Date(p.expiresAt) <= new Date());

  return (
    <div>
      <h3 style={S.sectionH}>DROP A PLUMPLE</h3>
      <p style={S.mutedP}>A limited-time chore with a countdown — grab it fast or Bibble eats it. Set how many hours it stays fresh (decimals fine, 0.5 = 30 min).</p>
      <div style={S.formCard}>
        <input style={S.input} placeholder="e.g. Help unload groceries" value={form.name}
          onChange={(e) => setForm({ ...form, name: e.target.value })} />
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <input style={{ ...S.input, width: 70, flex: "none" }} type="number" min="0.5" step="0.5" placeholder="$"
            value={form.value} onChange={(e) => setForm({ ...form, value: e.target.value })} />
          <input style={{ ...S.input, width: 90, flex: "none" }} type="number" min="0.25" step="0.25" placeholder="Hours"
            value={form.hours} onChange={(e) => setForm({ ...form, hours: e.target.value })} />
          <select style={S.input} value={form.multiplier} onChange={(e) => setForm({ ...form, multiplier: e.target.value })}>
            <option value={1}>No multiplier</option>
            <option value={1.5}>✨1.5×</option>
            <option value={2}>✨2×</option>
            <option value={3}>✨3×</option>
          </select>
        </div>
        <button style={S.btnPink} onClick={addPopup}>Drop It</button>
      </div>

      {live.length > 0 && (
        <>
          <h3 style={{ ...S.sectionH, marginTop: 20 }}>STILL FRESH ({live.length})</h3>
          {live.map((p) => (
            <div key={p.id} style={S.reviewCard}>
              <div style={{ flex: 1 }}>
                <div style={{ fontWeight: 800, fontSize: 14, color: TIER_META.legendary.color }}>
                  🍇 {p.name} {p.multiplier > 1 && <span style={S.multBadge}>{MULT_BADGE(p.multiplier)}</span>}
                </div>
                <div style={{ fontSize: 11, color: "#c084fc" }}>gone in {timeLeft(p.expiresAt)}</div>
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <span style={{ fontWeight: 800, color: "#db2777" }}>{fmtMoney(p.value)}</span>
                <button style={S.denyBtn} onClick={() => update({ popups: state.popups.filter((x) => x.id !== p.id) })}>✕</button>
              </div>
            </div>
          ))}
        </>
      )}
      {expired.length > 0 && (
        <button style={{ ...S.btnGhost, marginTop: 12 }}
          onClick={() => update({ popups: live })}>
          Clear {expired.length} eaten by Bibble
        </button>
      )}
    </div>
  );
}

function BoostsTab({ state, update, notify }) {
  const [form, setForm] = useState({ name: "", multiplier: 1.25 });

  const addCondition = () => {
    if (!form.name.trim()) return;
    update({
      conditions: [...state.conditions, {
        id: "b" + Date.now(),
        name: form.name.trim(),
        multiplier: Number(form.multiplier),
        active: false,
      }],
    });
    setForm({ name: "", multiplier: 1.25 });
    notify("Boost created");
  };

  const toggle = (id) => {
    update({ conditions: state.conditions.map((c) => (c.id === id ? { ...c, active: !c.active } : c)) });
  };

  return (
    <div>
      <h3 style={S.sectionH}>🌟 SPECIAL CONDITION BOOSTS</h3>
      <p style={S.mutedP}>
        Create a condition — like "everything ready for Dad's house by 5pm" — with a multiplier.
        The fuzzlet sees it as a goal. When you verify it's met, flip it ON and every chore payout
        gets multiplied while it's active. Flip it OFF when the boost should end. Multiple active boosts stack.
      </p>
      <div style={S.formCard}>
        <input style={S.input} placeholder="Condition (e.g. Ready for Dad's house by 5pm)" value={form.name}
          onChange={(e) => setForm({ ...form, name: e.target.value })} />
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <select style={S.input} value={form.multiplier} onChange={(e) => setForm({ ...form, multiplier: e.target.value })}>
            <option value={1.25}>🌟1.25×</option>
            <option value={1.5}>🌟1.5×</option>
            <option value={2}>🌟2×</option>
          </select>
          <button style={S.btnPink} onClick={addCondition}>Create Boost</button>
        </div>
      </div>

      {state.conditions.length > 0 && (
        <>
          <h3 style={{ ...S.sectionH, marginTop: 20 }}>BOOSTS</h3>
          {state.conditions.map((c) => (
            <div key={c.id} style={{ ...S.reviewCard, borderColor: c.active ? "#c4b5fd" : "#f3e8ff" }}>
              <div style={{ flex: 1 }}>
                <div style={{ fontWeight: 800, fontSize: 14, color: c.active ? "#7c3aed" : "#581c87" }}>
                  🌟 {c.name} — {c.multiplier}×
                </div>
                <div style={{ fontSize: 11, color: "#c084fc" }}>{c.active ? "ACTIVE — multiplying all payouts" : "waiting for verification"}</div>
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                <button style={c.active ? S.btnBerry : S.btnPink} onClick={() => toggle(c.id)}>
                  {c.active ? "Turn Off" : "Verify ✓"}
                </button>
                <button style={S.denyBtn} onClick={() => update({ conditions: state.conditions.filter((x) => x.id !== c.id) })}>✕</button>
              </div>
            </div>
          ))}
        </>
      )}
    </div>
  );
}

function ChildrenTab({ state, childStats, update, parentCashout, notify }) {
  const [name, setName] = useState("");
  const [emoji, setEmoji] = useState("🩷");
  const [adj, setAdj] = useState({ childId: state.children[0]?.id ?? "", amount: "", note: "", type: "deduct" });
  const [cashChild, setCashChild] = useState(state.children[0]?.id ?? "");
  const [cashAmt, setCashAmt] = useState("");
  const [confirmFull, setConfirmFull] = useState(null); // childId awaiting confirmation

  const EMOJIS = ["🩷", "💜", "🦄", "🧚", "🐙", "🫧", "🍓", "🌈", "⭐", "🐡"];

  const addChild = () => {
    if (!name.trim()) return;
    update({ children: [...state.children, { id: "c" + Date.now(), name: name.trim(), emoji }] });
    setName("");
    notify("New fuzzlet! Bap bap!");
  };

  const applyAdjustment = () => {
    const amt = Math.abs(Number(adj.amount));
    if (!adj.childId || !amt) return;
    update({
      adjustments: [...state.adjustments, {
        id: "a" + Date.now(),
        childId: adj.childId,
        amount: adj.type === "deduct" ? -amt : amt,
        note: adj.note.trim(),
        date: new Date().toISOString(),
      }],
    });
    setAdj({ ...adj, amount: "", note: "" });
    notify(adj.type === "deduct" ? "Snack tax applied" : "Bonus snack granted!");
  };

  const confirmChild = confirmFull ? state.children.find((c) => c.id === confirmFull) : null;
  const confirmBalance = confirmChild ? (childStats[confirmChild.id]?.earnedAllTime ?? 0) : 0;

  return (
    <div>
      {confirmChild && (
        <Modal>
          <h3 style={S.modalTitle}>⚠️ Cash out everything?</h3>
          <p style={S.modalSub}>
            This pays out <b>{fmtMoney(confirmBalance)}</b> — {confirmChild.emoji} {confirmChild.name}'s entire snack fund —
            and sets their balance to $0. There's no undo button. Are you sure?
          </p>
          <div style={S.row8}>
            <button style={S.btnGhost} onClick={() => setConfirmFull(null)}>Cancel</button>
            <button style={S.btnBerry} onClick={async () => {
              await parentCashout(confirmChild.id, confirmBalance, "Full balance cashed out by Keeper");
              setConfirmFull(null);
            }}>
              Yes — Pay It All Out
            </button>
          </div>
        </Modal>
      )}

      <h3 style={S.sectionH}>THE FUZZLETS</h3>
      {state.children.map((c) => (
        <div key={c.id} style={S.reviewCard}>
          <span style={{ fontWeight: 800 }}>{c.emoji} {c.name}</span>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <span style={{ color: "#db2777", fontWeight: 800 }}>{fmtMoney(childStats[c.id]?.earnedAllTime ?? 0)}</span>
            {state.children.length > 1 && (
              <button style={S.denyBtn} onClick={() => update({ children: state.children.filter((x) => x.id !== c.id) })}>✕</button>
            )}
          </div>
        </div>
      ))}

      <div style={{ ...S.formCard, marginTop: 10 }}>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <input style={S.input} placeholder="New fuzzlet name" value={name} onChange={(e) => setName(e.target.value)} />
          <select style={{ ...S.input, width: 70, flex: "none" }} value={emoji} onChange={(e) => setEmoji(e.target.value)}>
            {EMOJIS.map((e) => <option key={e} value={e}>{e}</option>)}
          </select>
          <button style={S.btnPink} onClick={addChild}>Add</button>
        </div>
      </div>

      <h3 style={{ ...S.sectionH, marginTop: 24 }}>💸 CASH OUT (PAY REAL MONEY)</h3>
      <p style={S.mutedP}>Record a payout when you hand over cash. Choose an amount, or pay out the whole balance in one tap.</p>
      <div style={S.formCard}>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <select style={S.input} value={cashChild} onChange={(e) => setCashChild(e.target.value)}>
            {state.children.map((c) => (
              <option key={c.id} value={c.id}>{c.emoji} {c.name} — {fmtMoney(childStats[c.id]?.earnedAllTime ?? 0)}</option>
            ))}
          </select>
          <input style={{ ...S.input, width: 80, flex: "none" }} type="number" min="0.5" step="0.5" placeholder="$"
            value={cashAmt} onChange={(e) => setCashAmt(e.target.value)} />
        </div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <button style={S.btnPink} onClick={async () => {
            const bal = childStats[cashChild]?.earnedAllTime ?? 0;
            const amt = Number(cashAmt);
            if (!amt || amt <= 0) return;
            if (amt > bal) { notify("That's more than their balance", true); return; }
            await parentCashout(cashChild, amt);
            setCashAmt("");
          }}>
            Pay Out Amount
          </button>
          <button style={S.btnBerry} onClick={() => setConfirmFull(cashChild)}>
            Cash Out Full Balance
          </button>
        </div>
      </div>

      <h3 style={{ ...S.sectionH, marginTop: 24 }}>SNACK TAX & BONUS SNACKS</h3>
      <p style={S.mutedP}>Deduct any amount, or grant a flat bonus. It's written in their Babble Log with your reason.</p>
      <div style={S.formCard}>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <select style={S.input} value={adj.childId} onChange={(e) => setAdj({ ...adj, childId: e.target.value })}>
            {state.children.map((c) => <option key={c.id} value={c.id}>{c.emoji} {c.name}</option>)}
          </select>
          <select style={S.input} value={adj.type} onChange={(e) => setAdj({ ...adj, type: e.target.value })}>
            <option value="deduct">Snack tax −</option>
            <option value="bonus">Bonus +</option>
          </select>
          <input style={{ ...S.input, width: 80, flex: "none" }} type="number" min="0.5" step="0.5" placeholder="$"
            value={adj.amount} onChange={(e) => setAdj({ ...adj, amount: e.target.value })} />
        </div>
        <input style={S.input} placeholder="Reason (shows in their log)" value={adj.note}
          onChange={(e) => setAdj({ ...adj, note: e.target.value })} />
        <button style={adj.type === "deduct" ? S.btnBerry : S.btnPink} onClick={applyAdjustment}>
          {adj.type === "deduct" ? "Apply Snack Tax" : "Grant Bonus"}
        </button>
      </div>
    </div>
  );
}

function RulesTab({ state, update, notify }) {
  const c = state.combo;
  const st = state.streak;
  const th = state.tierThresholds;

  return (
    <div>
      <h3 style={S.sectionH}>WEEKLY SNACK LIMIT</h3>
      <div style={{ ...S.formCard, flexDirection: "row", alignItems: "center", gap: 10 }}>
        <span style={{ fontSize: 14 }}>Max earnable per fuzzlet per week:</span>
        <input style={{ ...S.input, width: 80, flex: "none" }} type="number" min="5" step="5"
          value={state.weeklyCap}
          onChange={(e) => update({ weeklyCap: Number(e.target.value) || 0 })} />
      </div>

      <h3 style={{ ...S.sectionH, marginTop: 24 }}>TIER CUTOFFS</h3>
      <p style={S.mutedP}>Chores sort themselves into tiers by dollar amount. You set where the lines are.</p>
      <div style={S.formCard}>
        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <span style={{ fontSize: 13 }}>🫧 Nibble: up to $</span>
          <input style={{ ...S.input, width: 60, flex: "none" }} type="number" min="0.5" step="0.5"
            value={th.nibbleMax}
            onChange={(e) => update({ tierThresholds: { ...th, nibbleMax: Number(e.target.value) || 0.5 } })} />
        </div>
        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <span style={{ fontSize: 13 }}>🧁 Snack: up to $</span>
          <input style={{ ...S.input, width: 60, flex: "none" }} type="number" min="1" step="0.5"
            value={th.snackMax}
            onChange={(e) => update({ tierThresholds: { ...th, snackMax: Number(e.target.value) || 1 } })} />
        </div>
        <div style={{ fontSize: 13, color: "#a855f7" }}>🍰 Feast: everything above {fmtMoney(th.snackMax)}</div>
      </div>

      <h3 style={{ ...S.sectionH, marginTop: 24 }}>🔥 DAILY STREAK</h3>
      <p style={S.mutedP}>At least one chore a day keeps the streak alive. Every time it hits the target, the reward triggers automatically and shows up in their Babble Log.</p>
      <div style={S.formCard}>
        <label style={S.checkRow}>
          <input type="checkbox" checked={st.enabled}
            onChange={(e) => update({ streak: { ...st, enabled: e.target.checked } })} />
          <span>Enable daily streaks</span>
        </label>
        {st.enabled && (
          <>
            <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
              <span style={{ fontSize: 13, color: "#a855f7" }}>Reward every</span>
              <input style={{ ...S.input, width: 55, flex: "none" }} type="number" min="2" max="30"
                value={st.targetDays} onChange={(e) => update({ streak: { ...st, targetDays: Number(e.target.value) || 2 } })} />
              <span style={{ fontSize: 13, color: "#a855f7" }}>days</span>
            </div>
            <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
              <span style={{ fontSize: 13, color: "#a855f7" }}>Cash bonus: $</span>
              <input style={{ ...S.input, width: 70, flex: "none" }} type="number" min="0" step="0.5"
                value={st.rewardAmount} onChange={(e) => update({ streak: { ...st, rewardAmount: Number(e.target.value) || 0 } })} />
              <span style={{ fontSize: 12, color: "#c084fc" }}>(0 = no cash, prize only)</span>
            </div>
            <input style={S.input} placeholder="Prize / incentive (e.g. pick Friday's movie, ice cream run)"
              value={st.rewardText} onChange={(e) => update({ streak: { ...st, rewardText: e.target.value } })} />
          </>
        )}
      </div>

      <h3 style={{ ...S.sectionH, marginTop: 24 }}>🍭 SUGAR RUSH</h3>
      <p style={S.mutedP}>Complete enough chores in the window and everything after pays extra while the rush is live.</p>
      <div style={S.formCard}>
        <label style={S.checkRow}>
          <input type="checkbox" checked={c.enabled}
            onChange={(e) => update({ combo: { ...c, enabled: e.target.checked } })} />
          <span>Enable sugar rushes</span>
        </label>
        {c.enabled && (
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
            <span style={{ fontSize: 13, color: "#a855f7" }}>Complete</span>
            <input style={{ ...S.input, width: 55, flex: "none" }} type="number" min="2" max="10"
              value={c.count} onChange={(e) => update({ combo: { ...c, count: Number(e.target.value) || 2 } })} />
            <span style={{ fontSize: 13, color: "#a855f7" }}>chores per</span>
            <select style={{ ...S.input, flex: "none", width: 90 }} value={c.period}
              onChange={(e) => update({ combo: { ...c, period: e.target.value } })}>
              <option value="day">day</option>
              <option value="week">week</option>
            </select>
            <span style={{ fontSize: 13, color: "#a855f7" }}>→ unlock</span>
            <select style={{ ...S.input, flex: "none", width: 80 }} value={c.multiplier}
              onChange={(e) => update({ combo: { ...c, multiplier: Number(e.target.value) } })}>
              <option value={1.25}>1.25×</option>
              <option value={1.5}>1.5×</option>
              <option value={2}>2×</option>
            </select>
          </div>
        )}
      </div>

      <h3 style={{ ...S.sectionH, marginTop: 24 }}>RESET PIN</h3>
      <button style={S.btnGhost} onClick={() => { update({ pin: null }); notify("PIN cleared — set a new one next time"); }}>
        Clear Snack Keeper PIN
      </button>
    </div>
  );
}

// ─────────────────────────────────────────────
function Modal({ children }) {
  return (
    <div style={S.modalOverlay}>
      <div style={S.modalBox}>{children}</div>
    </div>
  );
}

// ── styles ──
const S = {
  app: {
    minHeight: "100vh",
    background: "linear-gradient(160deg, #fdf2f8 0%, #f3e8ff 45%, #e0f2fe 100%)",
    color: "#581c87",
    fontFamily: '"Comic Sans MS", "Chalkboard SE", "Marker Felt", -apple-system, sans-serif',
  },
  container: { maxWidth: 560, margin: "0 auto", padding: "16px 14px 60px", position: "relative" },
  gameTitle: {
    fontSize: 30, fontWeight: 900, letterSpacing: 3, margin: 0,
    background: "linear-gradient(180deg, #ec4899, #8b5cf6)",
    WebkitBackgroundClip: "text", WebkitTextFillColor: "transparent",
  },
  tagline: { color: "#a855f7", fontSize: 13, margin: "6px 0 0", fontStyle: "italic" },
  profileCard: {
    display: "flex", flexDirection: "column", alignItems: "center", gap: 6,
    background: "#ffffff", border: "3px solid #fbcfe8", borderRadius: 20,
    padding: "20px 24px", cursor: "pointer", color: "#581c87", minWidth: 120,
    fontFamily: "inherit",
    boxShadow: "0 4px 12px rgba(236,72,153,0.15)",
  },
  childHeader: {
    display: "flex", justifyContent: "space-between", alignItems: "center",
    marginBottom: 16, gap: 8, flexWrap: "wrap",
  },
  backBtn: {
    width: 36, height: 36, borderRadius: 12, border: "2px solid #fbcfe8",
    background: "#fff", color: "#db2777", fontSize: 16, cursor: "pointer",
  },
  snackPill: {
    display: "flex", alignItems: "center", gap: 6, background: "#fff",
    border: "2px solid #fbcfe8", borderRadius: 20, padding: "6px 12px",
    color: "#db2777", fontSize: 14,
  },
  cashoutBtn: {
    width: 36, height: 36, borderRadius: 12, border: "2px solid #ddd6fe",
    background: "#fff", fontSize: 16, cursor: "pointer",
  },
  streakCard: {
    background: "#fffbeb", border: "2px solid #fde68a", borderRadius: 16,
    padding: "10px 14px", marginBottom: 10, color: "#92400e",
  },
  streakDots: { display: "flex", gap: 5, marginTop: 8 },
  streakDot: { width: 14, height: 14, borderRadius: "50%", border: "1.5px solid #f59e0b" },
  capCard: {
    background: "#fff", border: "2px solid #e9d5ff", borderRadius: 16,
    padding: "12px 14px", marginBottom: 14,
    boxShadow: "0 2px 8px rgba(139,92,246,0.1)",
  },
  meterTrack: { height: 12, background: "#f3e8ff", borderRadius: 8, overflow: "hidden", border: "1px solid #e9d5ff" },
  meterFill: { height: "100%", background: "linear-gradient(90deg, #f472b6, #a855f7)", transition: "width 0.4s ease", borderRadius: 8 },
  comboBanner: {
    background: "#fff", border: "2px dashed #d8b4fe", borderRadius: 14,
    padding: "10px 14px", fontSize: 13, color: "#7e22ce", marginBottom: 10,
    lineHeight: 1.6,
  },
  comboActive: {
    border: "2px solid #ec4899", background: "#fdf2f8", color: "#9d174d",
    boxShadow: "0 0 16px #ec489933",
  },
  conditionActive: {
    border: "2px solid #8b5cf6", background: "#f5f3ff", color: "#5b21b6",
    boxShadow: "0 0 16px #8b5cf633",
  },
  sectionH: {
    fontSize: 12, fontWeight: 900, letterSpacing: 1.5, color: "#a855f7",
    margin: "0 0 8px",
  },
  questCard: {
    display: "flex", alignItems: "center", background: "#fff",
    border: "2px solid", borderRadius: 16, padding: "12px 14px", marginBottom: 8,
  },
  multBadge: {
    fontSize: 11, fontWeight: 800, background: "#fef3c7", border: "1.5px solid #f59e0b",
    color: "#92400e", borderRadius: 8, padding: "1px 6px", whiteSpace: "nowrap",
  },
  acceptBtn: {
    marginTop: 6, padding: "5px 14px", borderRadius: 12, border: "2px solid #ec4899",
    background: "transparent", color: "#db2777", fontWeight: 800, fontSize: 12,
    cursor: "pointer", fontFamily: "inherit",
  },
  logRow: {
    display: "flex", justifyContent: "space-between", alignItems: "center",
    padding: "9px 4px", borderBottom: "1px solid #f3e8ff",
  },
  tabBar: { display: "flex", gap: 4, marginBottom: 18, flexWrap: "wrap" },
  tab: {
    padding: "7px 12px", borderRadius: 12, border: "2px solid #fbcfe8",
    background: "#fff", color: "#a855f7", fontSize: 12, fontWeight: 700,
    cursor: "pointer", fontFamily: "inherit",
  },
  tabActive: { background: "#ec4899", color: "#fff", borderColor: "#ec4899" },
  reviewCard: {
    display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8,
    background: "#fff", border: "2px solid #f3e8ff", borderRadius: 14,
    padding: "10px 12px", marginBottom: 6,
  },
  statRow: {
    display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 4,
    padding: "10px 4px", borderBottom: "1px solid #f3e8ff", fontSize: 14,
  },
  approveBtn: {
    width: 32, height: 32, borderRadius: 10, border: "none",
    background: "#059669", color: "#ecfdf5", fontWeight: 800, cursor: "pointer",
  },
  denyBtn: {
    width: 32, height: 32, borderRadius: 10, border: "2px solid #db2777",
    background: "transparent", color: "#db2777", fontWeight: 800, cursor: "pointer",
  },
  moveBtn: {
    width: 28, height: 28, borderRadius: 8, border: "2px solid #e9d5ff",
    background: "#fff", color: "#8b5cf6", fontWeight: 800, cursor: "pointer",
  },
  formCard: {
    display: "flex", flexDirection: "column", gap: 8, background: "#fff",
    border: "2px solid #e9d5ff", borderRadius: 16, padding: 12, flexWrap: "wrap",
  },
  input: {
    background: "#fdf2f8", border: "2px solid #fbcfe8", color: "#581c87",
    borderRadius: 10, padding: "9px 10px", fontSize: 14, flex: 1, minWidth: 0,
    fontFamily: "inherit",
  },
  checkRow: { display: "flex", alignItems: "center", gap: 8, fontSize: 14, cursor: "pointer" },
  btnPink: {
    padding: "9px 16px", borderRadius: 12, border: "none",
    background: "linear-gradient(180deg, #f472b6, #db2777)", color: "#fff",
    fontWeight: 800, fontSize: 13, cursor: "pointer", fontFamily: "inherit",
  },
  btnBerry: {
    padding: "9px 16px", borderRadius: 12, border: "none",
    background: "#7e22ce", color: "#faf5ff", fontWeight: 800, fontSize: 13,
    cursor: "pointer", fontFamily: "inherit",
  },
  btnGhost: {
    padding: "9px 16px", borderRadius: 12, border: "2px solid #e9d5ff",
    background: "transparent", color: "#a855f7", fontWeight: 700, fontSize: 13,
    cursor: "pointer", fontFamily: "inherit",
  },
  mutedP: { color: "#c084fc", fontSize: 13, margin: "0 0 10px", lineHeight: 1.5 },
  toast: {
    position: "fixed", top: 18, left: "50%", transform: "translateX(-50%)",
    color: "#fff", padding: "10px 20px", borderRadius: 14, fontSize: 14,
    fontWeight: 700, zIndex: 1000, boxShadow: "0 6px 20px rgba(139,92,246,0.35)", maxWidth: "88vw",
  },
  modalOverlay: {
    position: "fixed", inset: 0, background: "rgba(88,28,135,0.45)",
    display: "flex", alignItems: "center", justifyContent: "center", zIndex: 999, padding: 16,
  },
  modalBox: {
    background: "#fff", border: "2px solid #fbcfe8", borderRadius: 18,
    padding: 22, width: "min(360px, 92vw)",
  },
  modalTitle: { margin: "0 0 6px", fontSize: 17 },
  modalSub: { margin: "0 0 12px", color: "#a855f7", fontSize: 13, lineHeight: 1.5 },
  pinInput: {
    width: "100%", boxSizing: "border-box", background: "#fdf2f8",
    border: "2px solid #fbcfe8", color: "#581c87", borderRadius: 12,
    padding: 12, fontSize: 24, textAlign: "center", letterSpacing: 12,
  },
  row8: { display: "flex", gap: 8, marginTop: 14, justifyContent: "flex-end", flexWrap: "wrap" },
};
