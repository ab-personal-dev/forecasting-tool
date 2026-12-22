// Scoring logic. No page code here, so the tests can run it on its own.
const Engine = (() => {
  const sigmoid = (v) => 1 / (1 + Math.exp(-v));
  const logit = (p) => Math.log(p / (1 - p));
  const quantile = (sorted, q) => {
    const at = (sorted.length - 1) * q, lo = Math.floor(at), hi = Math.ceil(at);
    return sorted[lo] + (sorted[hi] - sorted[lo]) * (at - lo);
  };

  // An item with requirements (economic buyer needs all of BANT) only counts as
  // confirmed while every requirement is confirmed.
  function applyRules(tpl, states) {
    const out = { ...states };
    for (let changed = true; changed;) {
      changed = false;
      for (const it of tpl.items) {
        if (out[it.id] === 1 && (it.requires || []).some((r) => out[r] !== 1)) { out[it.id] = 0; changed = true; }
      }
    }
    return out;
  }

  // Set one item. Confirming an item also confirms what it requires.
  function setItem(tpl, states, id, value) {
    const out = { ...states };
    const confirm = (key) => {
      out[key] = 1;
      (tpl.items.find((i) => i.id === key).requires || []).forEach(confirm);
    };
    if (value === 1) confirm(id); else out[id] = value;
    return applyRules(tpl, out);
  }

  const alsoChanged = (tpl, before, after, id) =>
    tpl.items.filter((i) => i.id !== id && before[i.id] !== after[i.id]).map((i) => i.id);

  function score(tpl, model, weights, deal) {
    const S = tpl.stages.length, K = tpl.items.length;
    let z = weights[deal.stage];
    tpl.items.forEach((it, i) => {
      if (deal.states[it.id] === 1) z += weights[S + i];
      else if (deal.states[it.id] === -1) z += weights[S + K + i];
    });
    model.keep.forEach((id, j) => { if (deal.signals.includes(id)) z += weights[S + 2 * K + j]; });
    return z;
  }
  const winChance = (tpl, model, deal) => sigmoid(score(tpl, model, model.weights, deal));
  const winDraws = (tpl, model, deal) => model.draws.map((w) => sigmoid(score(tpl, model, w, deal)));
  function winRange(tpl, model, deal) {
    const d = winDraws(tpl, model, deal).sort((a, b) => a - b);
    return [quantile(d, 0.1), quantile(d, 0.9)];
  }

  // ---- timing ----
  const day = (iso) => Math.round(Date.parse(iso + "T00:00:00Z") / 864e5);
  function quarterEnd(asOf, fiscalStart) {
    const [y, m] = asOf.split("-").map(Number);
    const into = (m - fiscalStart + 12) % 3;
    return new Date(Date.UTC(y, m + 2 - into, 0)).toISOString().slice(0, 10);
  }
  // Share of won deals that had closed within t days of entering this stage.
  function closedWithin(days, t) {
    if (!days.length) return null;
    if (t <= days[0]) return t < days[0] ? 0 : 1 / days.length;
    if (t >= days[days.length - 1]) return 1;
    const i = days.findIndex((d) => d > t);
    return (i - 1 + (t - days[i - 1]) / (days[i] - days[i - 1])) / (days.length - 1);
  }
  // If the deal is won, the chance it closes by quarter end, given the time already spent.
  function timing(model, deal, asOf, end) {
    const days = model.days_left[deal.stage];
    const left = day(end) - day(asOf);
    const spent = closedWithin(days, deal.days_in_stage);
    if (spent === null) return { share: 1, stalled: false, known: false };
    const stalled = spent >= 0.9;
    const base = Math.min(spent, 0.9);
    const start = stalled ? quantile(days, 0.9) : deal.days_in_stage;
    return { share: Math.max(0, Math.min(1, (closedWithin(days, start + left) - base) / (1 - base))), stalled, known: true };
  }

  // ---- categories ----
  const GATES = ["eb_commit", "mutual_plan"];
  const gatesMet = (tpl, deal) => GATES.filter((g) => tpl.items.some((i) => i.id === g)).every((g) => deal.states[g] === 1);
  function assess(tpl, model, deal, asOf) {
    const end = quarterEnd(asOf, tpl.fiscal_year_start_month);
    const win = winChance(tpl, model, deal), range = winRange(tpl, model, deal);
    const time = timing(model, deal, asOf, end);
    const thisQuarter = deal.close <= end;
    const chance = win * time.share, cut = tpl.categories;
    let category = "Pipeline", held = false;
    if (deal.status !== "Open") category = deal.status;
    else if (thisQuarter) {
      if (chance >= cut.commit) { held = !gatesMet(tpl, deal); category = held ? "Probable" : "Commit"; }
      else if (chance >= cut.probable) category = "Probable";
      else if (chance >= cut.stretch) category = "Stretch";
    }
    return { win, range, time, end, thisQuarter, quarter: chance, category, held, overdue: deal.close < asOf,
             playbook: playbook(tpl, deal, thisQuarter), stageAverage: model.stage_rate[deal.stage] };
  }
  // The written rules alone, with no history: BANT 4 of 4 at Qualified means Probable.
  function playbook(tpl, deal, thisQuarter) {
    if (deal.status !== "Open") return deal.status;
    if (!thisQuarter || deal.stage < 1) return "Pipeline";
    if (gatesMet(tpl, deal) && deal.stage >= 3) return "Commit";
    return tpl.items.filter((i) => i.group === "bant").every((i) => deal.states[i.id] === 1) ? "Probable" : "Stretch";
  }

  // Overdue for confirmation. Assumed items count only once they change, optional ones never.
  const isLate = (it, deal) => deal.states[it.id] !== 1 && deal.stage >= it.confirm_by && !it.optional && !(it.assumed && deal.states[it.id] === 0);

  // ---- item effects ----
  function effect(tpl, model, deal, id) {
    const now = winChance(tpl, model, deal), state = deal.states[id];
    const at = (value) => {
      const states = setItem(tpl, deal.states, id, value);
      return { p: winChance(tpl, model, { ...deal, states }), also: alsoChanged(tpl, deal.states, states, id) };
    };
    const unknown = at(0), yes = at(1), no = at(-1);
    return { state, now, without: unknown.p, effect: state === 0 ? 0 : now - unknown.p,
             ifYes: yes.p - now, ifNo: no.p - now, alsoYes: yes.also, alsoNo: no.also, alsoWithout: unknown.also };
  }
  // Ranked by (gain if confirmed) x (how often deals like this get it confirmed next).
  // Steps that are realistic now come first. Later steps only fill leftover places.
  function topActions(tpl, model, deal, count = 5) {
    const byId = Object.fromEntries(tpl.items.map((i) => [i.id, i]));
    const list = tpl.items.map((it, i) => {
      if (deal.states[it.id] === 1) return null;
      if (it.assumed && deal.states[it.id] === 0) return null; // assumed fine unless told otherwise
      const e = effect(tpl, model, deal, it.id);
      const chance = model.next_chance[deal.stage][i][deal.states[it.id] === 0 ? 0 : 1];
      // A verbal yes is not a next step until the economic buyer is confirmed.
      const blocked = (it.requires || []).some((r) => deal.states[r] !== 1 && byId[r].requires);
      return { item: it, ...e, chance, priority: e.ifYes * chance, late: isLate(it, deal),
               now: !blocked && it.confirm_by <= deal.stage + 1 };
    }).filter((a) => a && a.ifYes > 0);
    return list.sort((a, b) => b.now - a.now || b.priority - a.priority).slice(0, count);
  }

  // ---- quarter total ----
  function random(seed) {
    return () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function forecast(tpl, model, deals, asOf) {
    const live = deals.map((d) => ({ d, a: assess(tpl, model, d, asOf) })).filter((x) => x.d.status === "Open" && x.a.thisQuarter);
    const expected = live.reduce((sum, x) => sum + x.a.quarter * x.d.amount, 0);
    const next = random(7), totals = [];
    const draws = live.map((x) => winDraws(tpl, model, x.d));
    for (let k = 0; k < model.draws.length; k++) for (let r = 0; r < 20; r++) {
      totals.push(live.reduce((sum, x, i) => sum + (next() < draws[i][k] * x.a.time.share ? x.d.amount : 0), 0));
    }
    totals.sort((a, b) => a - b);
    return { expected, low: quantile(totals, 0.1), high: quantile(totals, 0.9), count: live.length };
  }

  // ---- renewals ----
  // R and X are { tpl, model } for renewals and for expansions. An expansion ("play") sits
  // inside a renewal and has its own buyer and BANT, but shares the renewal's stage.
  const playDeal = (renewal, play) => ({
    stage: renewal.stage, states: play.states,
    signals: [...play.signals, ...(play.kind === "new_unit" ? ["new_unit"] : []), ...(renewal.states.value_restated === 1 ? ["core_value"] : [])] });
  function assessRenewal(R, X, renewal, asOf) {
    const win = winChance(R.tpl, R.model, renewal), time = timing(R.model, renewal, asOf, renewal.close);
    const daysLeft = day(renewal.close) - day(asOf);
    const plays = renewal.plays.map((p) => { const ifRenewed = winChance(X.tpl, X.model, playDeal(renewal, p)); return { ifRenewed, chance: win * ifRenewed, amount: p.amount }; });
    const none = plays.reduce((s, p) => s * (1 - p.ifRenewed), 1);
    return { win, range: winRange(R.tpl, R.model, renewal), daysLeft, time, late: daysLeft >= 0 && time.known && time.share < 0.5, overdue: daysLeft < 0,
             plays, expands: win * (1 - none), kept: win * renewal.amount, added: plays.reduce((s, p) => s + p.chance * p.amount, 0),
             potential: plays.reduce((s, p) => s + p.amount, 0), stageAverage: R.model.stage_rate[renewal.stage] };
  }
  // Kept and added value for renewals dated on or before `until`.
  function renewalForecast(R, X, renewals, asOf, until) {
    const due = renewals.filter((r) => r.status === "Open" && r.close <= until).map((r) => ({ r, a: assessRenewal(R, X, r, asOf) }));
    const sum = (f) => due.reduce((s, x) => s + f(x), 0), next = random(11), totals = [];
    const draws = due.map(({ r }) => ({ win: winDraws(R.tpl, R.model, r), plays: r.plays.map((p) => winDraws(X.tpl, X.model, playDeal(r, p))) }));
    for (let k = 0; k < R.model.draws.length; k++) for (let n = 0; n < 20; n++) {
      let total = 0;
      due.forEach(({ r }, i) => {
        const renewed = next() < draws[i].win[k];
        if (renewed) total += r.amount;
        r.plays.forEach((p, j) => { if (next() < draws[i].plays[j][k] && renewed) total += p.amount; });
      });
      totals.push(total);
    }
    totals.sort((a, b) => a - b);
    return { count: due.length, base: sum((x) => x.r.amount), kept: sum((x) => x.a.kept), added: sum((x) => x.a.added),
             potential: sum((x) => x.a.potential), low: quantile(totals, 0.1), high: quantile(totals, 0.9) };
  }

  // ---- what a save changed ----
  const stateName = (it, v) => it.labels?.[v] || { 1: "Confirmed", 0: "Unknown", "-1": "Missing" }[v];
  // Lists every difference between two versions of a record as { item, from, to }.
  // xtpl describes expansions and is only needed for renewals.
  function recordChanges(tpl, xtpl, before, after) {
    const out = [], add = (item, from, to) => out.push({ item, from, to });
    const compare = (t, a, b, prefix) => {
      for (const it of t.items) if (a.states[it.id] !== b.states[it.id]) add(prefix + it.name, stateName(it, a.states[it.id]), stateName(it, b.states[it.id]));
      for (const s of t.signals) {
        const had = a.signals.includes(s.id), has = b.signals.includes(s.id);
        if (had !== has) add(`${prefix}Note signal: ${s.name}`, had ? "Counted" : "Not counted", has ? "Counted" : "Not counted");
      }
      for (const n of b.notes.slice(0, b.notes.length - a.notes.length)) add(prefix + "Note added", "", n.text); // new notes go first
    };
    if (before.stage !== after.stage) add("Stage", tpl.stages[before.stage].name, tpl.stages[after.stage].name);
    compare(tpl, before, after, "");
    (after.plays || []).forEach((p, i) => {
      const old = before.plays[i], prefix = `${p.team}, ${p.product}: `;
      if (!old) add("Expansion added", "", `${p.team}, ${p.product}, $${p.amount}`);
      compare(xtpl, old || { states: Object.fromEntries(xtpl.items.map((it) => [it.id, 0])), signals: [], notes: [] }, p, prefix);
    });
    return out;
  }
  // Text that a spreadsheet would run as a formula is made plain first.
  const toCSV = (rows) => rows.map((r) => r.map((v) => {
    const s = String(v ?? ""), safe = /^[=+\-@\t\r]/.test(s) ? "'" + s : s;
    return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
  }).join(",") + "\r\n").join("");

  // ---- notes ----
  const NEGATION = /\b(no|not|never|without|isn't|wasn't|hasn't|haven't|didn't|don't|doesn't|no sign of)\W+(\w+\W+){0,2}$/i;
  function find(text, phrases, allowNegated) {
    for (const p of phrases || []) {
      const m = new RegExp(p, "i").exec(text);
      if (m && (allowNegated || !NEGATION.test(text.slice(0, m.index)))) return m[0];
    }
    return null;
  }
  // Suggestions only. Nothing changes the score until someone accepts it.
  function readNotes(tpl, notes) {
    const out = [], seen = new Set();
    const add = (kind, id, value, note, phrase) => {
      const key = kind + id + value;
      if (!seen.has(key)) { seen.add(key); out.push({ kind, id, value, source: note.source, text: note.text, phrase }); }
    };
    for (const note of notes) {
      for (const s of tpl.signals) { const hit = find(note.text, s.phrases); if (hit) add("signal", s.id, 1, note, hit); }
      for (const it of tpl.items) {
        const no = find(note.text, it.no, true);
        const yes = no ? null : find(note.text, it.yes);
        if (no) add("item", it.id, -1, note, no); else if (yes) add("item", it.id, 1, note, yes);
      }
    }
    return out;
  }

  // ---- Salesforce CSV ----
  function parseCSV(text) {
    const rows = []; let row = [], cell = "", quoted = false;
    text = text.replace(/^\uFEFF/, "");
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (quoted) { if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else quoted = false; } else cell += c; }
      else if (c === '"') quoted = true;
      else if (c === ",") { row.push(cell); cell = ""; }
      else if (c === "\n" || c === "\r") { if (c === "\r" && text[i + 1] === "\n") i++; row.push(cell); rows.push(row); row = []; cell = ""; }
      else cell += c;
    }
    if (cell || row.length) { row.push(cell); rows.push(row); }
    const kept = rows.filter((r) => r.some((c) => c.trim()));
    return { header: (kept[0] || []).map((h) => h.trim()), rows: kept.slice(1) };
  }
  const plain = (s) => String(s).toLowerCase().replace(/__c$/, "").replace(/[^a-z0-9]+/g, " ").trim();
  const BASIC = [
    { id: "name", name: "Opportunity name", aliases: ["opportunity name", "name", "account name", "opportunity"], required: true },
    { id: "stage", name: "Stage", aliases: ["stage", "stagename", "stage name"], required: true },
    { id: "amount", name: "Amount", aliases: ["amount", "acv", "arr", "contract value", "renewal amount"], required: true },
    { id: "close", name: "Close date", aliases: ["close date", "closedate", "expected close date", "renewal date", "contract end date"], required: true },
    { id: "days_in_stage", name: "Days in stage", aliases: ["days in stage", "stage duration", "age in stage"] },
    { id: "type", name: "Type", aliases: ["type", "opportunity type"] },
    { id: "status", name: "Forecast status", aliases: ["forecast status", "forecast category", "forecastcategoryname"] },
    { id: "notes", name: "Notes", aliases: ["notes", "chatter", "next step", "description"] }];
  function guessColumns(tpl, header) {
    const names = header.map(plain), map = {}, used = new Set();
    for (const f of [...BASIC, ...tpl.items.map((i) => ({ id: "item:" + i.id, aliases: [i.name, i.field, ...i.aliases] }))]) {
      const at = f.aliases.map(plain).map((a) => names.indexOf(a)).find((i) => i >= 0 && !used.has(i));
      map[f.id] = at === undefined ? -1 : at;
      if (at !== undefined) used.add(at);
    }
    return map;
  }
  function readStatus(text) {
    const t = plain(text);
    if (["confirmed", "verified", "yes", "true", "complete", "completed", "validated", "agreed", "1"].includes(t)) return { value: 1, sure: true };
    if (["missing", "no", "negative", "blocked", "confirmed missing", "at risk", "changed"].includes(t)) return { value: -1, sure: true };
    // An unticked Salesforce checkbox means "not recorded", not "checked and absent".
    if (["", "unknown", "false", "0", "tbd", "n a", "not started", "rep opinion", "assumed", "assumed same"].includes(t)) return { value: 0, sure: true };
    return { value: 0, sure: false };
  }
  function readDate(text) {
    const t = text.trim();
    let m = /^(\d{4})-(\d{2})-(\d{2})/.exec(t), y, mo, d;
    if (m) [, y, mo, d] = m.map(Number);
    else if ((m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(t))) [, mo, d, y] = m.map(Number);
    else return null;
    const date = new Date(Date.UTC(y, mo - 1, d));
    return date.getUTCMonth() === mo - 1 && date.getUTCDate() === d ? date.toISOString().slice(0, 10) : null;
  }
  const matchStage = (tpl, text) => tpl.stages.findIndex((s) => [s.name, s.short, s.id].map(plain).includes(plain(text)));
  function toDeals(tpl, csv, map, stageMap = {}) {
    const deals = [], problems = [], odd = new Set();
    csv.rows.forEach((r, n) => {
      const get = (id) => (map[id] >= 0 ? (r[map[id]] || "").trim() : "");
      const label = get("name") || `Row ${n + 2}`;
      const statusText = plain(get("status")), stageText = get("stage");
      if (/closed/.test(plain(stageText))) { problems.push(`${label}: skipped, already closed.`); return; }
      const stage = stageMap[stageText] !== undefined ? stageMap[stageText] : matchStage(tpl, stageText);
      const amountText = get("amount").replace(/[^0-9.\-]/g, "");
      const amount = amountText === "" ? NaN : Number(amountText), close = readDate(get("close"));
      if (stage < 0) { problems.push(`${label}: skipped, stage "${stageText}" is not matched.`); return; }
      if (!Number.isFinite(amount) || amount < 0) { problems.push(`${label}: skipped, amount "${get("amount")}" is not a number.`); return; }
      if (!close) { problems.push(`${label}: skipped, close date "${get("close")}" is not YYYY-MM-DD or MM/DD/YYYY.`); return; }
      const states = {};
      for (const it of tpl.items) {
        const s = readStatus(get("item:" + it.id));
        states[it.id] = s.value;
        if (!s.sure) odd.add(get("item:" + it.id));
      }
      const notes = get("notes");
      deals.push({
        name: label, stage, amount, close, type: get("type"), days_in_stage: Math.max(0, parseInt(get("days_in_stage"), 10) || 0),
        status: /re ?engage/.test(statusText) ? "Re-Engage" : /omit|exclude/.test(statusText) ? "Omitted" : "Open",
        states: applyRules(tpl, states), evidence: {}, signals: [], notes: notes ? [{ source: "Import", text: notes }] : [] });
    });
    if (odd.size) problems.push(`Read as Unknown: ${[...odd].slice(0, 6).map((o) => `"${o}"`).join(", ")}. Use Confirmed, Unknown or Missing.`);
    return { deals, problems };
  }

  return { sigmoid, logit, quantile, applyRules, setItem, winChance, winRange, quarterEnd, closedWithin, timing, assess, playbook, isLate, playDeal, assessRenewal, renewalForecast, stateName, recordChanges, toCSV,
           effect, topActions, forecast, readNotes, parseCSV, guessColumns, matchStage, toDeals, readStatus, readDate, plain, BASIC, day };
})();
if (typeof module !== "undefined") module.exports = Engine;
