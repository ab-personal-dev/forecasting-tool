// Page code. All scoring is in engine.js.
const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const pct = (p) => (p > 0 && p < 0.01 ? "<1%" : p > 0.99 && p < 1 ? ">99%" : Math.round(p * 100) + "%");
const pts = (d) => { const n = Math.round(d * 100); return n === 0 ? "0" : (n > 0 ? "+" : "\u2212") + Math.abs(n); };
const usd = (n) => (n >= 999500 ? "$" + (n / 1e6).toFixed(2) + "M" : n >= 1000 ? "$" + Math.round(n / 1000) + "K" : "$" + Math.round(n));
const usdFull = (n) => "$" + Math.round(n).toLocaleString("en-US");
const shortDate = (iso) => new Date(iso + "T00:00:00Z").toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
const addDays = (iso, n) => new Date(Date.parse(iso + "T00:00:00Z") + n * 864e5).toISOString().slice(0, 10);
const copy = (x) => JSON.parse(JSON.stringify(x));
const an = (t) => (/^(8|11|18)/.test(pct(t.reference)) ? "an " : "a ") + pct(t.reference); // "an 80%"
const plural = (n, one, many = one + "s") => `${n} ${n === 1 ? one : many}`;
const STATES = [[1, "Confirmed", "\u2713"], [0, "Unknown", "?"], [-1, "Missing", "\u2715"]];
const stateName = Engine.stateName;
const CATS = ["Commit", "Probable", "Stretch", "Pipeline"];
const TABS = [["forecast", "Forecast"], ["deal", "New Business Deals"], ["renewals", "Renewals"], ["map", "Stage map"], ["analytics", "Prediction Analytics"]];
const KINDS = [["new", "New business"], ["renewal", "Renewals"], ["expansion", "Expansion"]];
const fromRef = (t, w) => Engine.sigmoid(Engine.logit(t.reference) + w); // "a 25% deal becomes..."

const books = {};
for (const [id, d] of Object.entries(DATA)) {
  books[id] = {};
  for (const kind of ["new", "renewal"]) books[id][kind] = { deals: copy(d[kind].open.deals), saved: copy(d[kind].open.deals), asOf: d[kind].open.as_of, own: false };
}
const ui = { template: "generic", tab: "forecast", deal: 0, renewal: null, play: null, kind: "new", open: null, state: "confirmed", dismissed: new Set() };
const M = (kind) => DATA[ui.template][kind];

// ---------- Saving: records and a log of every save, kept in this browser only ----------
const STORE = "deal-forecast-saves";
const mark = (text) => { let h = 5381; for (let i = 0; i < text.length; i++) h = (Math.imul(h, 33) ^ text.charCodeAt(i)) >>> 0; return h.toString(36); };
for (const [id, d] of Object.entries(DATA)) for (const kind of ["new", "renewal"]) books[id][kind].source = "demo-" + mark(JSON.stringify(d[kind].open));
let store = { log: [], books: {} }, storeError = "";
function readStore() {
  try {
    const s = JSON.parse(localStorage.getItem(STORE) || "null");
    if (s && Array.isArray(s.log) && s.books) store = s;
  } catch { storeError = "This browser is not keeping saves."; }
}
// Another tab may have saved since this one opened, so read first and change only what is ours.
function writeStore(change) {
  readStore(); change(store);
  try { localStorage.setItem(STORE, JSON.stringify(store)); storeError = ""; }
  catch { storeError = "This browser could not keep the save. It lasts only until you close this page, so download the log."; }
}
readStore();
for (const [id, kinds] of Object.entries(books)) for (const [kind, b] of Object.entries(kinds)) {
  const kept = store.books[`${id}|${kind}`];
  // Saves made on an older set of demo records no longer match it, so only the log is kept.
  if (kept && (kept.own || kept.source === b.source)) Object.assign(b, { deals: copy(kept.deals), saved: copy(kept.deals), own: kept.own, source: kept.source, asOf: kept.own ? kept.asOf : b.asOf });
}
const recordIndex = () => (ui.tab === "renewals" ? ui.renewal : ui.deal);
const unsaved = (kind, i, id = ui.template) => Engine.recordChanges(DATA[id][kind].tpl, DATA[id].expansion.tpl, books[id][kind].saved[i], books[id][kind].deals[i]);
const chanceOf = (kind, d) => Engine.winChance(M(kind).tpl, M(kind).model, d);
const logFor = (kind, name) => store.log.filter((e) => e.template === ui.template && e.kind === kind && e.record === name).reverse();
function saveRecord() {
  const kind = bookKind(), b = book(), i = recordIndex(), d = b.deals[i], changes = unsaved(kind, i);
  if (!changes.length) return;
  const entry = { at: new Date().toISOString(), template: ui.template, kind, record: d.name, changes, before: chanceOf(kind, b.saved[i]), after: chanceOf(kind, d) };
  b.saved[i] = copy(d);
  writeStore((s) => {
    const key = `${ui.template}|${kind}`, kept = s.books[key];
    if (kept && kept.source === b.source) kept.deals[i] = copy(d);
    else s.books[key] = { source: b.source, own: b.own, asOf: b.asOf, deals: copy(b.saved) };
    s.log.push(entry);
  });
}
const when = (iso) => new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });
const changeList = (e) => `<ul class="plain small">${e.changes.map((c) => `<li>${esc(c.item)}: ${c.from ? esc(c.from) + " \u2192 " : ""}<b>${esc(c.to)}</b></li>`).join("")}</ul>`;
const oddsLine = (e) => (e.before === undefined ? "" : `${e.kind === "renewal" ? "Chance to renew" : "Chance to win"} ${pct(e.before)} \u2192 ${pct(e.after)}`);
function saveBar(kind, d, i) {
  const n = unsaved(kind, i).length, last = logFor(kind, d.name)[0];
  return `<div class="savebar" id="savebar" tabindex="-1"><b>${esc(d.name)}</b><span class="sub" role="status">${n ? plural(n, "unsaved change") : last ? "Saved " + when(last.at) : "No changes yet"}</span><span class="grow"></span>
    <button class="btn" id="reset" ${n ? "" : "disabled"}>Reset</button><button class="btn main" id="save" ${n ? "" : "disabled"}>Save</button></div>${storeError ? `<div class="banner">${esc(storeError)}</div>` : ""}`;
}
function historyCard(kind, d) {
  const list = logFor(kind, d.name);
  return `<section class="card"><h2>Save history</h2>${list.slice(0, 5).map((e) => `<div class="note"><b>${when(e.at)}</b> <span class="sub">${oddsLine(e)}</span>${changeList(e)}</div>`).join("") || '<p class="sub">Each save is listed here with what changed.</p>'}
    <button class="btn" id="logOpen" style="margin-top:8px">All saves</button></section>`;
}
function logDialog(asking) {
  const names = Object.fromEntries(Object.entries(DATA).map(([id, d]) => [id, d.new.tpl.name])), list = [...store.log].reverse(), kept = Object.keys(store.books).some((k) => k.startsWith(ui.template + "|"));
  $("#log").innerHTML = `<h2>Save log</h2><p class="sub">Every save from this page, newest first. It is stored in this browser on this computer, so download a copy if you need to keep or share it.</p>${storeError ? `<div class="banner">${esc(storeError)}</div>` : ""}
    <div style="max-height:52vh;overflow:auto"><table><thead><tr><th>Saved</th><th>Record</th><th>What changed</th></tr></thead><tbody>${list.map((e) => `<tr><td style="vertical-align:top">${when(e.at)}</td><td style="vertical-align:top"><b>${esc(e.record)}</b><div class="sub small">${e.kind === "renewal" ? "Renewal" : e.kind === "new" ? "New business" : ""} ${esc(names[e.template] || e.template)}</div></td><td>${changeList(e)}<div class="sub small">${oddsLine(e)}</div></td></tr>`).join("") || '<tr><td colspan="3" class="sub">Nothing saved yet</td></tr>'}</tbody></table></div>
    <div class="actions">${kept ? `<button class="btn" id="${asking ? "restoreYes" : "restore"}">${asking ? "Confirm: remove saved changes for this template" : "Go back to the original demo data"}</button>` : ""}<button class="btn" id="logCSV" ${list.length ? "" : "disabled"}>Download log (CSV)</button><button class="btn main" id="cancel">Close</button></div>`;
}
function restoreDemo() {
  for (const kind of ["new", "renewal"]) {
    const open = M(kind).open;
    Object.assign(book(kind), { deals: copy(open.deals), saved: copy(open.deals), asOf: open.as_of, own: false, source: "demo-" + mark(JSON.stringify(open)) });
  }
  writeStore((s) => {
    delete s.books[`${ui.template}|new`]; delete s.books[`${ui.template}|renewal`];
    s.log.push({ at: new Date().toISOString(), template: ui.template, kind: "all", record: "All records", changes: [{ item: "Original demo data", from: "", to: "Restored" }] });
  });
}
function download(name, text) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob(["\uFEFF" + text], { type: "text/csv" }));
  a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
const logCSV = () => Engine.toCSV([["Saved at", "Template", "Type", "Record", "Item", "From", "To", "Chance before", "Chance after"],
  ...store.log.flatMap((e) => e.changes.map((c) => [e.at, e.template, e.kind, e.record, c.item, c.from, c.to, e.before === undefined ? "" : e.before.toFixed(3), e.after === undefined ? "" : e.after.toFixed(3)]))]);
// Changing an item by hand replaces the old evidence, unless it goes back to the saved answer.
function setItem(c, id, value) {
  const old = c.d.states, i = recordIndex(), rec = book().saved[i], was = c.where === "new" || c.where === "ren" ? rec : rec.plays[+c.where];
  c.d.states = Engine.setItem(c.t, old, id, value);
  for (const it of c.t.items) if (c.d.states[it.id] !== old[it.id]) {
    if (was && was.states[it.id] === c.d.states[it.id]) { if (was.evidence[it.id]) c.d.evidence[it.id] = was.evidence[it.id]; else delete c.d.evidence[it.id]; }
    else c.d.evidence[it.id] = "Set by hand on this page";
  }
}
const bookKind = () => (ui.tab === "renewals" ? "renewal" : "new");
const book = (kind = bookKind()) => books[ui.template][kind];
const itemOf = (t, id) => t.items.find((i) => i.id === id);
const names = (t, ids) => ids.map((id) => itemOf(t, id).name).join(", ");

// What a checklist is about: a new deal ("new"), a renewal ("ren"), or an expansion inside it ("0", "1"...).
// d is the stored record. s is what the engine scores.
function at(where) {
  if (where === "new") { const d = book("new").deals[ui.deal]; return { where, ...parts("new"), d, s: d, key: `${ui.template}|new|${ui.deal}|` }; }
  const r = book("renewal").deals[ui.renewal], key = `${ui.template}|ren|${ui.renewal}|${where}|`;
  if (where === "ren") return { where, ...parts("renewal"), d: r, s: r, key };
  return { where, ...parts("expansion"), d: r.plays[+where], s: Engine.playDeal(r, r.plays[+where]), key };
}
const parts = (kind) => ({ t: M(kind).tpl, m: M(kind).model });

function rangeMark(low, mid, high) {
  return `<span class="range" aria-hidden="true"><i></i><b style="left:${low * 100}%;width:${Math.max(1, (high - low) * 100)}%"></b><u style="left:${mid * 100}%"></u></span>`;
}

// ---------- Forecast ----------
function viewForecast() {
  const { t, m } = parts("new"), b = book("new"), rb = book("renewal");
  const rows = b.deals.map((d, i) => ({ d, i, a: Engine.assess(t, m, d, b.asOf) }));
  const f = Engine.forecast(t, m, b.deals, b.asOf);
  const end = Engine.quarterEnd(b.asOf, t.fiscal_year_start_month);
  const inCat = (c) => rows.filter((r) => r.a.category === c).sort((x, y) => y.a.quarter - x.a.quarter || y.a.win - x.a.win);
  const total = (list) => list.reduce((s, r) => s + r.d.amount, 0);
  const all = CATS.reduce((s, c) => s + total(inCat(c)), 0);
  const cut = t.categories, r100 = (x) => Math.round(x * 100);
  const means = {
    Commit: `This quarter, ${r100(cut.commit)}% or more, with a verbal yes and a close plan`,
    Probable: `This quarter, ${r100(cut.probable)}\u2013${r100(cut.commit) - 1}%`, Stretch: `This quarter, ${r100(cut.stretch)}\u2013${r100(cut.probable) - 1}%`,
    Pipeline: `Closes in a later quarter, or under ${r100(cut.stretch)}% this quarter` };
  const line = (r) => {
    const top = Engine.topActions(t, m, r.d, 1)[0];
    const flags = [unsaved("new", r.i).length && "Unsaved changes", r.a.held && "Held out of Commit: needs " + ["eb_commit", "mutual_plan"].filter((g) => r.d.states[g] !== 1).map((g) => itemOf(t, g).name.toLowerCase()).join(" and "),
      r.a.time.stalled && "Longer in stage than 90% of won deals: consider Re-Engage", r.a.overdue && "Close date has passed"].filter(Boolean);
    return `<tr class="row" data-deal="${r.i}"><td><button class="link" data-deal="${r.i}">${esc(r.d.name)}</button>${flags.map((x) => `<div class="small sub">${esc(x)}</div>`).join("")}</td>
      <td>${esc(t.stages[r.d.stage].short)}</td><td class="num">${usdFull(r.d.amount)}</td><td class="num">${shortDate(r.d.close)}</td>
      <td class="num" data-tip="Likely between ${pct(r.a.range[0])} and ${pct(r.a.range[1])}">${pct(r.a.win)}${rangeMark(r.a.range[0], r.a.win, r.a.range[1])}</td>
      <td class="num">${pct(r.a.quarter)}</td><td class="${r.a.playbook !== r.a.category ? "differs" : ""}">${esc(r.a.playbook)}</td>
      <td>${top ? esc(top.item.name) : "Nothing open"}</td></tr>`;
  };
  const head = `<tr><th>Deal</th><th>Stage</th><th class="num">Amount</th><th class="num">Close date</th><th class="num">Chance to win</th><th class="num">Closes this quarter</th><th>Playbook says</th><th>Verify next</th></tr>`;
  const differ = rows.filter((r) => r.d.status === "Open" && r.a.playbook !== r.a.category).length;
  const outside = rows.filter((r) => r.d.status !== "Open");
  return `
  <section class="card">
    <h2>New business expected to close by ${shortDate(end)}</h2>
    <div class="hero">${usd(f.expected)}</div>
    <p class="sub">8 in 10 simulated quarters land between ${usd(f.low)} and ${usd(f.high)}. Based on ${f.count} open deal${f.count === 1 ? "" : "s"} due this quarter.</p>
    <div class="seg" role="img" aria-label="${CATS.map((c) => `${c} ${usd(total(inCat(c)))}`).join(", ")}">
      ${CATS.map((c) => { const v = total(inCat(c)), w = all ? v / all * 100 : 0; return v ? `<div data-cat="${c}" style="flex:${w} 0 0;background:var(--${c.toLowerCase()});color:${segInk(c)}" data-tip="${c}: ${usdFull(v)}, ${inCat(c).length} deals, ${Math.round(w)}% of open value">${w > 9 ? usd(v) : ""}</div>` : ""; }).join("")}
    </div>
    <div class="legend">${CATS.map((c) => `<span><span class="dot" style="background:var(--${c.toLowerCase()})"></span>${c}</span>`).join("")}<span>Full deal value, before odds are applied</span></div>
    ${rb.own === b.own ? (() => { const x = Engine.renewalForecast(M("renewal"), M("expansion"), rb.deals, rb.asOf, end); return `<p style="margin-top:12px">Not included above: ${plural(x.count, "renewal")} due by the same date, expected to keep ${usd(x.kept)} of ${usd(x.base)} and add ${usd(x.added)} in expansion. <button class="link" data-tab="renewals" style="text-decoration:underline">See Renewals</button></p>`; })() : ""}
  </section>
  <section class="card">
    <h2>Open new business deals</h2>
    <p class="sub">"Playbook says" applies your written rules, such as BANT 4 of 4 means Probable. The groups use the model. They disagree on ${differ} deal${differ === 1 ? "" : "s"}, marked \u2260.</p>
    <div class="scroll"><table><thead>${head}</thead><tbody>
      ${CATS.map((c) => { const l = inCat(c); return `<tr class="group"><td colspan="8"><span class="dot" style="background:var(--${c.toLowerCase()})"></span>${c} \u00b7 ${l.length} \u00b7 ${usd(total(l))} <span class="sub">${esc(means[c])}</span></td></tr>${l.map(line).join("") || `<tr><td colspan="8" class="sub">No deals</td></tr>`}`; }).join("")}
    </tbody></table></div>
  </section>
  ${outside.length ? `<section class="card"><h2>Not in the forecast</h2><p class="sub">Re-Engage deals may return at a better time in the budget cycle. Omitted deals are not real pipeline.</p>
    <div class="scroll"><table><thead><tr><th>Deal</th><th>Status</th><th>Stage</th><th class="num">Amount</th><th>Latest note</th></tr></thead><tbody>
    ${outside.map((r) => `<tr class="row" data-deal="${r.i}"><td><button class="link" data-deal="${r.i}">${esc(r.d.name)}</button></td><td>${esc(r.d.status)}</td><td>${esc(t.stages[r.d.stage].short)}</td><td class="num">${usdFull(r.d.amount)}</td><td>${esc(r.d.notes[0]?.text || "")}</td></tr>`).join("")}
    </tbody></table></div></section>` : ""}`;
}
const darkMode = matchMedia("(prefers-color-scheme: dark)");
const segInk = (c) => (darkMode.matches ? { Commit: "#0b0b0b", Probable: "#0b0b0b", Stretch: "#fff", Pipeline: "#fff" } : { Commit: "#fff", Probable: "#fff", Stretch: "#0b0b0b", Pipeline: "#0b0b0b" })[c];

// ---------- Checklist, trail, notes: shared by deals, renewals and expansions ----------
function checklist(c) {
  const { t, m, d, s } = c;
  const effects = Object.fromEntries(t.items.map((i) => [i.id, Engine.effect(t, m, s, i.id)]));
  const biggest = Math.max(0.05, ...t.items.map((i) => { const e = effects[i.id]; return e.state === 0 ? Math.max(e.ifYes, -e.ifNo) : Math.abs(e.effect); }));
  const mark = (v) => { const w = Math.min(50, Math.abs(v) / biggest * 50); return `<i style="${v >= 0 ? "left:50%" : `right:50%`};width:${w}%;background:var(--bar-${v >= 0 ? "good" : "bad"});border-radius:${v >= 0 ? "0 4px 4px 0" : "4px 0 0 4px"}"></i>`; };
  const row = (it) => {
    const e = effects[it.id], open = ui.open === c.where + it.id;
    const words = e.state === 0 ? `<span class="sub">if ${it.assumed ? "agreed" : "yes"}</span> ${pts(e.ifYes)} <span class="sub">/ ${it.assumed ? "changed" : "no"}</span> ${pts(e.ifNo)}` : `${pts(e.effect)} pts`;
    return `<div class="item"><div><span data-tip="${esc(it.confirmed)}">${esc(it.name)}</span>${Engine.isLate(it, s) ? `<span class="late">Due by ${esc(t.stages[it.confirm_by].short)}</span>` : ""}</div>
      <div class="pick" role="group" aria-label="${esc(it.name)}">${STATES.map(([v, , mk]) => `<button data-at="${c.where}" data-set="${it.id}" data-value="${v}" data-mark="${mk}" aria-pressed="${d.states[it.id] === v}">${esc(stateName(it, v))}</button>`).join("")}</div>
      <div class="eff">${words}<div class="track" ${e.state === 0 ? 'style="opacity:.45"' : ""}>${e.state === 0 ? mark(e.ifYes) + mark(e.ifNo) : mark(e.effect)}</div></div>
      <button class="more" data-at="${c.where}" data-trail="${it.id}" aria-expanded="${open}" aria-label="Show how ${esc(it.name)} was calculated">${open ? "\u2212" : "+"}</button></div>
      ${open ? trail(c, it, e) : ""}`;
  };
  return `${t.item_groups.map((g) => `<div class="groupHead"><h3>${esc(g.name)}</h3><span class="sub small">${esc(g.when)}</span></div>${t.items.filter((i) => i.group === g.id).map(row).join("")}`).join("")}${howTotal(c)}`;
}
function fitted(t, m, i, missing) {
  const k = (missing ? t.items.length : 0) + i, col = t.stages.length + k;
  const d = m.draws.map((w) => w[col]).sort((a, b) => a - b);
  return { w: m.weights[col], low: Engine.quantile(d, 0.1), high: Engine.quantile(d, 0.9), expert: m.expert[k] };
}
function trail({ t, m, d, s }, it, e) {
  const i = t.items.indexOf(it), missing = e.state === -1, f = fitted(t, m, i, missing), W = t.words, ref = pct(t.reference);
  const [yes, unk, no] = m.counts[s.stage][i], word = stateName(it, missing ? -1 : 1).toLowerCase();
  const rate = ([n, w]) => (n ? `${w} of ${n} ${W.won} (${Math.round(w / n * 100)}%)` : `no ${W.units}`);
  const thin = (missing ? no : yes)[0] < 20 || unk[0] < 20;
  const also = e.state === 0 ? e.alsoYes : e.alsoWithout;
  return `<div class="trail"><p>${esc(missing ? it.missing : it.confirmed)}</p>
    <p class="sub">${esc(d.evidence?.[it.id] ? "Evidence: " + d.evidence[it.id] + "." : it.assumed && e.state === 0 ? "Assumed the same as last time until the customer says otherwise." : "No evidence recorded.")}${it.source ? ` Salesforce source: ${esc(it.source.toLowerCase())}.` : ""}</p>
    <ol>
    <li><b>History at ${esc(t.stages[s.stage].short)}.</b> ${esc(stateName(it, 1))}: ${rate(yes)}. ${esc(stateName(it, 0))}: ${rate(unk)}. ${esc(stateName(it, -1))}: ${rate(no)}.${thin ? ` One of these groups has under 20 ${W.units}, so this number leans on the expert's guess.` : ""}</li>
    <li><b>Expert's starting guess.</b> When ${esc(word)}, ${an(t)} ${W.unit} becomes ${pct(fromRef(t, f.expert))}.</li>
    <li><b>After learning from history.</b> The same ${ref} ${W.unit} becomes ${pct(fromRef(t, f.w))}, likely ${pct(fromRef(t, f.low))} to ${pct(fromRef(t, f.high))}. This holds the other items fixed, so it can differ a lot from the raw gap in step 1.</li>
    <li><b>In this ${W.unit}.</b> ${e.state === 0 ? `${pct(e.now)} now, ${pct(e.now + e.ifYes)} if ${esc(stateName(it, 1).toLowerCase())}, ${pct(e.now + e.ifNo)} if ${esc(stateName(it, -1).toLowerCase())}.` : `${pct(e.now)} now, ${pct(e.without)} if this were ${esc(stateName(it, 0).toLowerCase())}.`}${also.length ? ` This also changes ${esc(names(t, also))}, because ${esc(t.rule_note)}.` : ""}</li>
    </ol><p class="sub small">Weight in the model: ${f.w >= 0 ? "+" : "\u2212"}${Math.abs(f.w).toFixed(2)} log-odds</p></div>`;
}
function howTotal({ t, m, s }) {
  const S = t.stages.length, K = t.items.length, w = m.weights;
  const list = [[`Stage: ${t.stages[s.stage].name}`, w[s.stage]]];
  t.items.forEach((it, i) => { const v = s.states[it.id]; if (v) list.push([`${it.name}: ${stateName(it, v).toLowerCase()}`, w[S + (v === 1 ? 0 : K) + i]]); });
  m.keep.forEach((id, j) => { if (s.signals.includes(id)) { const g = t.signals.find((x) => x.id === id); list.push([`${g.fact ? "Fact" : "Note"}: ${g.name}`, w[S + 2 * K + j]]); } });
  const sum = list.reduce((a, p) => a + p[1], 0), sign = (v) => (v >= 0 ? "+" : "\u2212") + Math.abs(v).toFixed(2);
  return `<details><summary>How the total is calculated</summary><p class="small" style="margin-top:8px">Weights in log-odds do add up. The sum is then converted to a percentage. ${t.items.some((i) => i.assumed) ? "Unknown and assumed items add nothing." : "Unknown items add nothing."}</p>
    <table><tbody>${list.map(([n, v]) => `<tr><td>${esc(n)}</td><td class="num">${sign(v)}</td></tr>`).join("")}<tr><td><b>Total</b></td><td class="num"><b>${sign(sum)} = ${pct(Engine.sigmoid(sum))}</b></td></tr></tbody></table></details>`;
}
const POINTS_NOTE = "Points show how much the chance changes when only that item changes. They overlap, so they do not add up to the total. Select + to see where a number comes from.";
function verifyNext({ t, m, s }) {
  return Engine.topActions(t, m, s).map((x, i) => `<div class="act"><b>${i + 1}</b><div><b>${esc(x.item.name)}</b> <span class="sub">with ${esc(x.item.who.toLowerCase())}</span><div><q>${esc(x.item.ask)}</q></div>
    <div class="small"><span class="up">${pts(x.ifYes)}</span> if confirmed${x.state === 0 ? `, <span class="down">${pts(x.ifNo)}</span> if the answer is bad` : ""}${x.alsoYes.length ? `. Includes confirming ${esc(names(t, x.alsoYes))}` : ""}${x.now ? "" : ". Later step"}</div></div></div>`).join("") || "<p>Every item is confirmed.</p>";
}
function notesBox(c) {
  const { t, m, d } = c, signalName = (id) => t.signals.find((x) => x.id === id).name;
  const found = Engine.readNotes(t, d.notes).filter((f) => !ui.dismissed.has(c.key + f.kind + f.id + f.value)
    && (f.kind === "signal" ? !d.signals.includes(f.id) : d.states[f.id] !== f.value));
  return `<p class="sub">Phrase matching flags possible evidence. Nothing counts until you accept it.</p>
    ${d.signals.length ? `<p class="small">Counted: ${d.signals.map((id) => `${esc(signalName(id))}${m.keep.includes(id) ? "" : " (no score effect)"} <button class="btn" style="padding:0 7px;font-size:12px" data-at="${c.where}" data-unsignal="${id}" aria-label="Remove ${esc(signalName(id))}">Remove</button>`).join(" ")}</p>` : ""}
    ${d.notes.map((n) => { const hits = found.filter((f) => f.text === n.text); return `<div class="note"><span class="sub">${esc(n.source)}</span> ${highlight(n.text, hits)}
      ${hits.map((f) => `<div class="found"><span class="small">${f.kind === "signal" ? `Signal: ${esc(signalName(f.id))}${m.keep.includes(f.id) ? "" : " (no score effect)"}` : `Suggests ${esc(itemOf(t, f.id).name)}: ${esc(stateName(itemOf(t, f.id), f.value))}`}</span>
        <span><button class="btn" data-at="${c.where}" data-accept="${f.kind}|${f.id}|${f.value}">Accept</button> <button class="btn" data-at="${c.where}" data-dismiss="${f.kind}${f.id}${f.value}">Dismiss</button></span></div>`).join("")}</div>`; }).join("")}
    <div style="margin-top:10px"><textarea id="newNote-${c.where}" placeholder="Paste a note" aria-label="Paste a note"></textarea><button class="btn" data-at="${c.where}" data-addnote="1">Check note</button></div>`;
}
function highlight(text, hits) {
  if (!hits.length) return esc(text);
  const i = text.indexOf(hits[0].phrase);
  return i < 0 ? esc(text) : esc(text.slice(0, i)) + "<mark>" + esc(hits[0].phrase) + "</mark>" + esc(text.slice(i + hits[0].phrase.length));
}
const changedLine = (now, was) => `<p><span class="${now >= was ? "up" : "down"}">${pts(now - was)} points</span> from the saved record (${pct(was)}).</p>`;

// ---------- New Business Deals ----------
function viewDeal() {
  const c = at("new"), { t, m, d } = c, b = book("new"), saved = b.saved[ui.deal];
  const a = Engine.assess(t, m, d, b.asOf), was = Engine.assess(t, m, saved, b.asOf);
  const changed = unsaved("new", ui.deal).length;
  return `${saveBar("new", d, ui.deal)}
  <div class="bar" style="padding-top:0"><label class="ctl">Deal <select id="dealPick">${b.deals.map((x, i) => `<option value="${i}" ${i === ui.deal ? "selected" : ""}>${esc(x.name)}</option>`).join("")}</select></label>
    <label class="ctl">Stage <select id="stagePick">${t.stages.map((s, i) => `<option value="${i}" ${i === d.stage ? "selected" : ""}>${esc(s.name)}</option>`).join("")}</select></label>
    <span class="sub">${[d.type, usdFull(d.amount), "closes " + shortDate(d.close), plural(d.days_in_stage, "day") + " in stage"].filter(Boolean).map(esc).join(" \u00b7 ")}</span></div>
  <div class="two">
    <section class="card"><h2>Qualification checklist</h2><p class="sub">${POINTS_NOTE}</p>${checklist(c)}</section>
    <div>
      <section class="card">
        <h2>Chance to win</h2>
        <div class="hero" id="chance">${pct(a.win)}</div>
        <p class="sub">Likely between ${pct(a.range[0])} and ${pct(a.range[1])}. The average deal at this stage is ${pct(a.stageAverage)}.</p>
        ${changed ? changedLine(a.win, was.win) : ""}
        <table><tbody>
          <tr><td>Closes by ${shortDate(a.end)}</td><td class="num">${a.thisQuarter ? pct(a.quarter) : `${pct(a.quarter)}, but dated later`}</td></tr>
          <tr><td>Forecast category</td><td class="num"><b>${esc(a.category)}</b></td></tr>
          <tr><td>Playbook says</td><td class="num">${esc(a.playbook)}</td></tr></tbody></table>
        ${a.held ? `<p class="small" style="margin-top:8px">The odds are high enough for Commit. It stays in Probable until the commit gate is met.</p>` : ""}
        ${a.time.stalled ? `<p class="small" style="margin-top:8px">This deal has been in stage longer than 90% of won deals. Consider Re-Engage.</p>` : ""}
      </section>
      <section class="card"><h2>Verify next</h2><p class="sub">Ranked by the gain if confirmed and how often deals like this get it confirmed.</p>${verifyNext(c)}</section>
      <section class="card"><h2>Chatter and Slack notes</h2>${notesBox(c)}</section>
      ${historyCard("new", d)}
    </div>
  </div>`;
}

// ---------- Renewals ----------
function viewRenewals() {
  if (ui.renewal !== null) return viewRenewal();
  const R = M("renewal"), X = M("expansion"), b = book("renewal");
  const rows = b.deals.map((d, i) => ({ d, i, a: Engine.assessRenewal(R, X, d, b.asOf) })).sort((x, y) => (x.d.close < y.d.close ? -1 : x.d.close > y.d.close ? 1 : x.a.win - y.a.win));
  const f = Engine.renewalForecast(R, X, b.deals, b.asOf, addDays(b.asOf, 90));
  const groups = [["Renewal date has passed", (n) => n < 0], ["Next 30 days", (n) => n >= 0 && n <= 30], ["31 to 60 days", (n) => n > 30 && n <= 60], ["61 to 90 days", (n) => n > 60 && n <= 90], ["Later", (n) => n > 90]];
  const key = (d, id) => { const v = d.states[id], s = STATES.find((x) => x[0] === v); return `<span class="${v === 1 ? "up" : v === -1 ? "down" : "sub"}">${s[2]} ${s[1]}</span>`; };
  const line = ({ d, i, a }) => {
    const top = Engine.topActions(R.tpl, R.model, d, 1)[0], days = R.model.days_left[d.stage];
    const flags = [unsaved("renewal", i).length && "Unsaved changes", d.states.eb_contact === -1 && "Economic buyer left or not replying", d.states.paper_process === -1 && "Paper process changed",
      a.late && `May sign late: usually ${Math.round(Engine.quantile(days, 0.5))} days from here`].filter(Boolean);
    return `<tr class="row" data-renewal="${i}"><td><button class="link" data-renewal="${i}">${esc(d.name)}</button>${flags.map((x) => `<div class="small sub">${esc(x)}</div>`).join("")}</td>
      <td class="num">${shortDate(d.close)}<div class="small sub">${a.daysLeft < 0 ? plural(-a.daysLeft, "day") + " ago" : plural(a.daysLeft, "day")}</div></td><td>${esc(R.tpl.stages[d.stage].short)}</td><td class="num">${usdFull(d.amount)}</td>
      <td class="num" data-tip="Likely between ${pct(a.range[0])} and ${pct(a.range[1])}">${pct(a.win)}${rangeMark(a.range[0], a.win, a.range[1])}</td>
      <td>${key(d, "eb_contact")}</td><td>${key(d, "value_restated")}</td>
      <td class="num">${d.plays.length ? `${usd(a.added)}<div class="small sub">of ${usd(a.potential)}</div>` : `<span class="sub">None yet</span>`}</td><td>${top ? esc(top.item.name) : "Nothing open"}</td></tr>`;
  };
  return `<p class="sub">${esc(R.tpl.blurb)} ${b.own ? "" : esc(R.tpl.synthetic_note)}</p>
  <div class="tiles">
    <section class="card"><h2>Up for renewal, next 90 days</h2><div class="hero">${usd(f.base)}</div><p class="sub">${plural(f.count, "customer")}, including any past their date</p></section>
    <section class="card"><h2>Expected to keep</h2><div class="hero">${usd(f.kept)}</div><p class="sub">${f.base ? pct(f.kept / f.base) : "0%"} of the value up for renewal (gross retention)</p></section>
    <section class="card"><h2>Expected expansion</h2><div class="hero">${usd(f.added)}</div><p class="sub">Of ${usd(f.potential)} under discussion. Net retention ${f.base ? pct((f.kept + f.added) / f.base) : "0%"}</p></section>
  </div>
  <section class="card"><h2>Upcoming renewals, soonest first</h2>
    <p class="sub">8 in 10 simulated outcomes for the next 90 days land between ${usd(f.low)} and ${usd(f.high)}, including expansion.</p>
    <div class="scroll"><table class="renewals"><thead><tr><th>Customer</th><th class="num">Renewal date</th><th>Stage</th><th class="num">Current value</th><th class="num">Chance to renew</th><th>Economic buyer contact</th><th>Value restated</th><th class="num">Expected expansion</th><th>Verify next</th></tr></thead><tbody>
    ${groups.map(([name, test]) => { const l = rows.filter((r) => test(r.a.daysLeft)); return l.length ? `<tr class="group"><td colspan="9">${name} \u00b7 ${l.length} \u00b7 ${usd(l.reduce((s, r) => s + r.d.amount, 0))}</td></tr>${l.map(line).join("")}` : ""; }).join("") || `<tr><td colspan="9" class="sub">No upcoming renewals</td></tr>`}
    </tbody></table></div></section>`;
}
function viewRenewal() {
  const c = at("ren"), { t, m, d } = c, X = M("expansion"), b = book("renewal"), saved = b.saved[ui.renewal];
  const a = Engine.assessRenewal(M("renewal"), X, d, b.asOf), was = Engine.assessRenewal(M("renewal"), X, saved, b.asOf);
  const kinds = X.tpl.kinds;
  const outcomes = [["Leaves", 1 - a.win, "axis"], ["Renews, no expansion", a.win - a.expands, "pipeline"], ["Renews and expands", a.expands, "probable"]];
  const card = (p, i) => {
    const pc = at(String(i)), x = a.plays[i], next = Engine.topActions(X.tpl, X.model, pc.s, 1)[0], open = ui.play === i;
    return `<div class="play"><div class="playHead"><div><b>${esc(p.team)}: ${esc(p.product)}</b><div class="sub small">${esc(kinds[p.kind])} \u00b7 buyer: ${esc(p.buyer)} \u00b7 ${usdFull(p.amount)}</div></div>
      <div class="playOdds"><b>${pct(x.ifRenewed)}</b> <span class="sub">if they renew</span><div class="small sub">${pct(x.chance)} overall, worth ${usd(x.chance * p.amount)}</div></div></div>
      ${next ? `<p class="small" style="margin:8px 0">Verify next: <b>${esc(next.item.name)}</b> with ${esc(next.item.who.toLowerCase())}. <span class="up">${pts(next.ifYes)}</span> if confirmed. <q>${esc(next.item.ask)}</q></p>` : ""}
      <button class="btn" data-play="${i}" aria-expanded="${open}">${open ? "Hide checklist" : "Show BANT checklist and notes"}</button>
      ${open ? `<div>${checklist(pc)}<h3 style="margin-top:16px">Notes about this expansion</h3>${notesBox(pc)}</div>` : ""}</div>`;
  };
  return `${saveBar("renewal", d, ui.renewal)}
  <div class="bar" style="padding-top:0"><button class="btn" id="back">\u2190 All renewals</button>
    <label class="ctl">Stage <select id="stagePick">${t.stages.map((s, i) => `<option value="${i}" ${i === d.stage ? "selected" : ""}>${esc(s.name)}${s.optional ? " (optional)" : ""}</option>`).join("")}</select></label>
    <span class="sub">${[usdFull(d.amount) + " today", "renews " + shortDate(d.close), a.overdue ? plural(-a.daysLeft, "day") + " overdue" : plural(a.daysLeft, "day") + " left", plural(d.days_in_stage, "day") + " in stage"].map(esc).join(" \u00b7 ")}</span></div>
  <div class="two">
    <div>
      <section class="card"><h2>Renewal checklist</h2><p class="sub">${POINTS_NOTE}</p>${checklist(c)}</section>
      <section class="card"><h2>Expansion</h2><p class="sub">Each possible expansion has its own economic buyer, champion and BANT. The POC is optional.</p>
        ${d.plays.map(card).join("") || "<p>No expansion under discussion yet.</p>"}
        <details><summary>Add an expansion</summary><div class="bar" style="padding-bottom:0"><label class="ctl">Team <input type="text" id="addTeam" placeholder="Finance"></label><label class="ctl">Economic buyer <input type="text" id="addBuyer" placeholder="CFO"></label><label class="ctl">Product <input type="text" id="addProduct"></label>
          <label class="ctl">Kind <select id="addKind">${Object.entries(kinds).map(([k, n]) => `<option value="${k}">${esc(n)}</option>`).join("")}</select></label><label class="ctl">Yearly value ($) <input type="number" id="addAmount" min="0" step="1000" value="10000"></label><button class="btn main" id="addPlay">Add</button></div></details>
      </section>
    </div>
    <div>
      <section class="card">
        <h2>Chance to renew</h2>
        <div class="hero" id="chance">${pct(a.win)}</div>
        <p class="sub">Likely between ${pct(a.range[0])} and ${pct(a.range[1])}. The average renewal at this stage is ${pct(a.stageAverage)}.</p>
        ${unsaved("renewal", ui.renewal).length ? changedLine(a.win, was.win) : ""}
        <div class="seg" role="img" aria-label="${outcomes.map(([n, v]) => `${n} ${pct(v)}`).join(", ")}">${outcomes.filter((o) => o[1] > 0.0005).map(([n, v, col]) => `<div style="flex:${v * 100} 0 0;background:var(--${col})" data-tip="${n}: ${pct(v)}"></div>`).join("")}</div>
        <table><tbody>${outcomes.map(([n, v, col]) => `<tr><td><span class="dot" style="background:var(--${col})"></span>${n}</td><td class="num"><b>${pct(v)}</b></td></tr>`).join("")}
          <tr><td>Expected value next year</td><td class="num">${usdFull(a.kept + a.added)}<div class="small sub">${usd(a.kept)} kept, ${usd(a.added)} added</div></td></tr>
          ${a.overdue || !a.time.known ? "" : `<tr><td>If they renew, signed by ${shortDate(d.close)}</td><td class="num">${pct(a.time.share)}</td></tr>`}</tbody></table>
        ${a.late ? `<p class="small" style="margin-top:8px">Running late. From the start of this stage, renewals usually take about ${Math.round(Engine.quantile(m.days_left[d.stage], 0.5))} days to sign.</p>` : ""}
      </section>
      <section class="card"><h2>Verify next for the renewal</h2><p class="sub">Ranked by the gain if confirmed and how often renewals like this get it confirmed.</p>${verifyNext(c)}</section>
      <section class="card"><h2>Chatter and Slack notes</h2>${notesBox(c)}</section>
      ${historyCard("renewal", d)}
    </div>
  </div>`;
}

// ---------- Stage map ----------
const RAMP = ["#cce3fd", "#9dc8f7", "#6aabf1", "#338ced", "#2370cd", "#1757ac", "#0e3d7e"];
const shade = (share) => { const step = Math.min(6, Math.floor(share * 7)); return `background:${RAMP[step]};color:${step > 3 ? "#fff" : "#0b0b0b"}`; };
const kindPicker = () => `<div class="bar" style="padding-top:0"><span class="sub">Show</span><div class="pick" role="group" aria-label="Show">${KINDS.map(([k, n]) => `<button data-kind="${k}" data-mark="\u2713" aria-pressed="${ui.kind === k}">${n}</button>`).join("")}</div>
  <span class="sub">${{ new: "Winning a new customer or deal", renewal: "Whether an existing customer renews", expansion: "Whether a renewing customer also buys more" }[ui.kind]}</span></div>`;
function viewMap() {
  const { t, m } = parts(ui.kind), W = t.words;
  const cell = (it, i, s) => {
    const [y, u, n] = m.counts[s][i], total = y[0] + u[0] + n[0], good = it.assumed ? y[0] + u[0] : y[0], share = total ? good / total : 0;
    const rate = ([k, w]) => (k ? Math.round(w / k * 100) + "% " + W.won : `no ${W.units}`);
    return `<td class="${s === it.confirm_by ? "due" : ""}" style="${shade(share)}" data-tip="${esc(it.name)} at ${esc(t.stages[s].short)}\n${it.assumed ? "Unchanged or agreed" : stateName(it, 1)} in ${good} of ${total} ${W.units}\n${STATES.map(([v], k) => `${stateName(it, v)}: ${rate([y, u, n][k])}`).join("\n")}">${Math.round(share * 100)}%</td>`;
  };
  const span = t.stages.length + 1;
  return `${kindPicker()}<section class="card"><h2>When each item gets confirmed</h2>
    <p class="sub">Share of past ${W.units} with the item confirmed at each stage. The outlined cell is when your playbook expects it.${ui.kind === "new" ? " MEDDPICC letters do not arrive in order." : ""}${t.items.some((i) => i.assumed) ? " Paper process shows the share unchanged or agreed, because it is assumed the same as last time." : ""}${t.stages.some((s) => s.optional) ? " The Expansion POC column covers only those that ran one." : ""}</p>
    <div class="scroll"><table class="heat"><thead><tr><th>Item</th>${t.stages.map((s) => `<th>${esc(s.short)}</th>`).join("")}</tr></thead><tbody>
    ${t.item_groups.map((g) => `<tr class="group"><td colspan="${span}">${esc(g.name)} <span class="sub">${esc(g.when)}</span></td></tr>${t.items.map((it, i) => (it.group === g.id ? `<tr><td>${esc(it.name)}</td>${t.stages.map((_, s) => cell(it, i, s)).join("")}</tr>` : "")).join("")}`).join("")}
    </tbody></table></div></section>
  <div class="half"><section class="card"><h2>Stages</h2><table><tbody>${[...t.stages, t.won_stage].map((s) => `<tr><td><b>${esc(s.name)}</b><div class="sub">${esc(s.exit)}</div></td></tr>`).join("")}</tbody></table></section>
  <section class="card"><h2>What counts as confirmed</h2><p class="sub">A rep's opinion without buyer evidence stays Unknown.</p><table><tbody>${t.items.map((it) => `<tr><td><b>${esc(it.name)}</b>${it.source ? ` <span class="sub small">${esc(it.source)}</span>` : ""}<div>${esc(it.confirmed)}</div><div class="sub">${esc(stateName(it, -1))}: ${esc(it.missing)}</div></td></tr>`).join("")}</tbody></table></section></div>`;
}

// ---------- Prediction Analytics ----------
function viewAnalytics() {
  const { t, m } = parts(ui.kind), check = M(ui.kind).check, x = m.test, W = t.words, U = W.units;
  const gain = 1 - x.error.model / x.error.stage, tested = m.signal_report.filter((s) => !s.fact);
  const best = t.items.map((it, i) => ({ it, ...fitted(t, m, i, false) })).sort((a, b) => b.w - a.w)[0], worst = t.items.map((it, i) => ({ it, ...fitted(t, m, i, true) })).sort((a, b) => a.w - b.w)[0];
  return `${kindPicker()}
  <div class="tiles">
    <section class="card"><h2>Accuracy compared with stage alone</h2><div class="hero">${Math.round(Math.abs(gain) * 100)}% ${gain >= 0 ? "less" : "more"} error</div><p class="sub">Stage alone gives every ${W.unit} in a stage the same odds: that stage's past ${W.rate}. This model also weighs the checklist and notes. On ${x.deals} newer ${U} it had never seen, its odds landed ${gain >= 0 ? "closer to" : "further from"} what happened.</p></section>
    <section class="card"><h2>Helps most when confirmed</h2><div class="tile">${esc(best.it.name)}</div><p class="sub">From ${an(t)} chance to ${pct(fromRef(t, best.w))}</p></section>
    <section class="card"><h2>Hurts most when missing</h2><div class="tile">${esc(worst.it.name)}</div><p class="sub">From ${an(t)} chance to ${pct(fromRef(t, worst.w))}</p></section>
  </div>
  ${itemEffects(t, m)}${ui.kind === "renewal" ? outcomesCard(m) : bantCard(t, m)}${sourcesCard(m)}${signalsCard(t, m, check, tested)}${accuracyCards(t, m, check)}`;
}
function itemEffects(t, m) {
  const missing = ui.state === "missing", ref = t.reference, W = t.words;
  const rows = t.items.map((it, i) => ({ it, ...fitted(t, m, i, missing) })).sort((a, b) => Math.abs(b.w) - Math.abs(a.w));
  const seen = rows.flatMap((r) => [r.low, r.high, r.w, r.expert].map((w) => fromRef(t, w))).concat(ref);
  const lo = Math.max(0, Math.floor((Math.min(...seen) - .01) * 10) / 10), hi = Math.min(1, Math.ceil((Math.max(...seen) + .01) * 10) / 10), step = hi - lo > .35 ? .1 : .05;
  const ticks = Array.from({ length: Math.round((hi - lo) / step) + 1 }, (_, i) => lo + i * step);
  const w = 760, L = 285, R = 30, rowH = 30, H = rows.length * rowH + 44, px = (p) => L + (p - lo) / (hi - lo) * (w - L - R);
  const chart = `<svg viewBox="0 0 ${w} ${H}" width="100%" role="img" aria-label="Expert guess and fitted effect for each item. Values are in the table below.">
    ${ticks.map((v) => `<line x1="${px(v)}" x2="${px(v)}" y1="4" y2="${H - 36}" stroke="var(--line)"/><text x="${px(v)}" y="${H - 20}" text-anchor="middle">${Math.round(v * 100)}%</text>`).join("")}
    <line x1="${px(ref)}" x2="${px(ref)}" y1="4" y2="${H - 36}" stroke="var(--ink2)" stroke-width="1.5" stroke-dasharray="6 4"/><text x="${px(ref)}" y="${H - 4}" text-anchor="middle">No effect: ${pct(ref)}</text>
    ${rows.map((r, k) => { const y = 4 + rowH * k + rowH / 2, P = (v) => px(fromRef(t, v)); return `<g data-tip="${esc(r.it.name)}\nExpert: ${pct(ref)} becomes ${pct(fromRef(t, r.expert))}\nAfter history: ${pct(fromRef(t, r.w))}, likely ${pct(fromRef(t, r.low))} to ${pct(fromRef(t, r.high))}"><rect x="0" y="${y - rowH / 2}" width="${w}" height="${rowH}" fill="transparent"/>
      <text class="k" x="${L - 12}" y="${y + 4}" text-anchor="end">${esc(r.it.name)}</text><line x1="${P(r.low)}" x2="${P(r.high)}" y1="${y}" y2="${y}" stroke="var(--s1)" stroke-width="2" stroke-linecap="round"/>
      <circle cx="${P(r.w)}" cy="${y}" r="5" fill="var(--s1)" stroke="var(--card)" stroke-width="2"/><rect x="${P(r.expert) - 4.5}" y="${y - 4.5}" width="9" height="9" transform="rotate(45 ${P(r.expert)} ${y})" fill="var(--s2)" stroke="var(--card)" stroke-width="1.5"/></g>`; }).join("")}</svg>`;
  return `<section class="card"><h2>What each item does to the odds</h2>
    <p class="sub">Picture ${ref >= .5 ? "a customer" : "a " + W.unit} with ${an(t)} chance. This shows what it becomes when only this item changes from unknown${t.items.some((i) => i.assumed) ? " (or, for paper process, from assumed the same)" : ""}.</p>
    <div class="pick" role="group" aria-label="Show items when" style="margin:6px 0 10px">${["confirmed", "missing"].map((s) => `<button data-state="${s}" data-mark="\u2713" aria-pressed="${ui.state === s}">When ${s}</button>`).join("")}</div>
    <div class="legend"><span><span class="dot" style="background:var(--s2);transform:rotate(45deg) scale(.85)"></span>Expert's starting guess</span><span><span class="dot" style="background:var(--s1);border-radius:50%"></span>After learning from ${m.training.deals.toLocaleString("en-US")} past ${W.units}, with likely range</span></div>
    <div class="scroll"><div style="min-width:560px;max-width:860px">${chart}</div></div>
    <p class="small">These are links, not proof of cause. A strong ${W.unit} tends to have a champion and also tends to go well.</p>
    <details><summary>Show as a table</summary><table><thead><tr><th>Item</th><th class="num">Expert</th><th class="num">After history</th><th class="num">Likely range</th></tr></thead><tbody>${rows.map((r) => `<tr><td>${esc(r.it.name)}</td><td class="num">${pct(fromRef(t, r.expert))}</td><td class="num">${pct(fromRef(t, r.w))}</td><td class="num">${pct(fromRef(t, r.low))} to ${pct(fromRef(t, r.high))}</td></tr>`).join("")}</tbody></table></details></section>`;
}
function bantCard(t, m) {
  const [fn, fw] = m.bant_rule.full, [pn, pw] = m.bant_rule.partial, U = t.words.units, won = t.words.won;
  if (!fn || !pn) return "";
  const base = `<p>At ${esc(t.stages[1].short)}, ${U} with all four BANT items confirmed ${won} <b>${fw} of ${fn} (${pct(fw / fn)})</b>. Others ${won} ${pw} of ${pn} (${pct(pw / pn)}).</p>`;
  if (!t.categories) return `<section class="card"><h2>How much a new buyer's BANT matters</h2>${base}</section>`;
  const bar = t.categories.probable, holds = fw / fn >= bar;
  return `<section class="card"><h2>Testing the rule "BANT 4 of 4 means Probable"</h2>${base}
    <p class="sub">Probable means ${pct(bar)} or higher. ${holds ? "In this data the rule holds." : "In this data full BANT helps, but does not reach Probable alone."}${m.synthetic ? " This data is synthetic, so real deal history is needed to judge the rule." : ""}</p></section>`;
}
function outcomesCard(m) {
  if (!m.outcomes) return "";
  const cols = [["renewed", "Renewed"], ["expanded", "Expanded at all"], ["products", "Added products for the current buyer"], ["department", "Added a new department"]];
  return `<section class="card"><h2>What the key indicators lead to</h2><p class="sub">Past customers grouped by what was known at Value & Expansion, and how each group turned out. A customer can expand in both ways.</p>
    <div class="scroll"><table class="heat"><thead><tr><th>At Value & Expansion</th><th>Customers</th>${cols.map((c) => `<th>${c[1]}</th>`).join("")}</tr></thead><tbody>
    ${m.outcomes.map((o) => `<tr><td>${esc(o.group)}</td><td>${o.n}</td>${cols.map(([k, n]) => (o.n ? `<td style="${shade(o[k] / o.n)}" data-tip="${n}: ${o[k]} of ${o.n}">${pct(o[k] / o.n)}</td>` : "<td>\u2013</td>")).join("")}</tr>`).join("")}</tbody></table></div>
    <p class="small" style="margin-top:8px">These are raw rates. Customers with a restated value are also healthier in other ways, so the chart above is the fairer measure of each item alone.</p></section>`;
}
function sourcesCard(m) {
  if (!m.sources?.length) return "";
  const signed = (v) => (v >= 0 ? "+" : "\u2212") + Math.abs(v * 100).toFixed(1) + "%";
  return `<section class="card"><h2>Which Salesforce data earns its place</h2><p class="sub">Each source is hidden in turn, and the model is refit. A bigger rise in prediction error means the source matters more.</p>
    <div class="scroll"><table><thead><tr><th>Source hidden</th><th class="num">Change in error</th><th class="num">Likely range</th><th>Result</th></tr></thead><tbody>${m.sources.map((s) => `<tr><td><b>${esc(s.source)}</b><div class="sub small">${esc(s.fields.join(", "))}</div></td><td class="num">${signed(s.increase)}</td><td class="num">${signed(s.low)} to ${signed(s.high)}</td><td>${s.low > .001 ? "<b>Adds accuracy</b>" : "No clear gain here"}</td></tr>`).join("")}</tbody></table></div></section>`;
}
function signalsCard(t, m, check, tested) {
  const W = t.words, ref = pct(t.reference), real = check && Object.fromEntries(check.signals.map((s) => [s.id, s.real]));
  const name = (id) => t.signals.find((g) => g.id === id).name, sig = [...tested].sort((a, b) => b.kept - a.kept || a.p - b.p), known = m.signal_report.filter((s) => s.fact);
  const S = t.stages.length + 2 * t.items.length;
  return `<section class="card"><h2>Signals found in Chatter and Slack notes</h2>
    <p class="sub">Each signal is tested after accounting for stage and checklist items, with a limit on false alarms. Only kept signals affect scores. ${sig.filter((s) => s.kept).length} of ${sig.length} were kept.</p>
    <div class="scroll"><table><thead><tr><th>Signal</th><th class="num">${W.won[0].toUpperCase() + W.won.slice(1)} when present</th><th class="num">When absent</th><th class="num">${ref} becomes</th><th class="num">p-value</th><th>Result</th>${real ? "<th>True effect in the synthetic data?</th>" : ""}</tr></thead><tbody>
    ${sig.map((s) => `<tr><td>${esc(name(s.id))}<div class="sub small">${s.deals_with} ${W.units}</div></td><td class="num">${s.win_with === null ? "\u2013" : pct(s.win_with)}</td><td class="num">${pct(s.win_without)}</td><td class="num">${pct(fromRef(t, s.weight))}</td><td class="num">${s.p < .001 ? "<0.001" : s.p.toFixed(3)}</td><td>${s.kept ? "<b>Kept</b>" : "Not enough evidence"}</td>${real ? `<td>${real[s.id] ? "Yes" : "No"}${s.kept !== real[s.id] ? (s.kept ? " (false alarm)" : " (missed)") : ""}</td>` : ""}</tr>`).join("")}</tbody></table></div>
    ${known.length ? `<p class="small" style="margin-top:10px">Always counted, because they are facts and not guesses: ${known.map((s) => `${esc(name(s.id).toLowerCase())} (${ref} becomes ${pct(fromRef(t, m.weights[S + m.keep.indexOf(s.id)]))})`).join(", ")}.</p>` : ""}
    <p class="small" style="margin-top:10px">${esc(t.decoy_note)}</p></section>`;
}
function accuracyCards(t, m, c) {
  const x = m.test, W = t.words, U = W.units, ref = pct(t.reference);
  const bars = [["Stage only", x.error.stage], ["Expert only", x.error.expert], ["This model", x.error.model]], top = Math.max(...bars.map((b) => b[1])) * 1.15;
  const barChart = `<svg viewBox="0 0 480 130" width="100%" role="img" aria-label="${bars.map((b) => `${b[0]} ${b[1].toFixed(3)}`).join(", ")}">${bars.map(([n, v], i) => { const w = v / top * 320, y = 10 + i * 38; return `<g data-tip="${n}: ${v.toFixed(4)}"><rect x="0" y="${y - 6}" width="480" height="34" fill="transparent"/><text class="k" x="92" y="${y + 15}" text-anchor="end">${n}</text><path d="M100 ${y}h${w - 4}a4 4 0 0 1 4 4v14a4 4 0 0 1 -4 4h-${w - 4}z" fill="${i === 2 ? "var(--s1)" : "var(--axis)"}"/><text class="k" x="${108 + w}" y="${y + 15}">${v.toFixed(3)}</text></g>`; }).join("")}<line x1="100" x2="100" y1="2" y2="116" stroke="var(--axis)"/></svg>`;
  const S = 400, P = 58, q = (v) => P + v * (S - P - 14), r = (v) => S - P - v * (S - P - 14);
  const cal = `<svg viewBox="0 0 ${S} ${S}" width="100%" style="max-width:430px" role="img" aria-label="Predicted against actual rate. Values are in the table below.">
    ${[0, .25, .5, .75, 1].map((v) => `<line x1="${P}" x2="${S - 14}" y1="${r(v)}" y2="${r(v)}" stroke="var(--line)"/><text x="${P - 8}" y="${r(v) + 4}" text-anchor="end">${v * 100}%</text><text x="${q(v)}" y="${S - P + 18}" text-anchor="middle">${v * 100}%</text>`).join("")}
    <line x1="${q(0)}" y1="${r(0)}" x2="${q(1)}" y2="${r(1)}" stroke="var(--ink2)" stroke-width="1.5" stroke-dasharray="6 4"/><text x="${q(.36)}" y="${r(.28)}">Perfect match</text>
    ${x.calibration.map((b) => `<g data-tip="Predicted ${pct(b.predicted)}\nActually ${W.won}: ${pct(b.actual)} of ${b.n}\nLikely true rate ${pct(b.low)} to ${pct(b.high)}"><circle cx="${q(b.predicted)}" cy="${r(b.actual)}" r="14" fill="transparent"/><line x1="${q(b.predicted)}" x2="${q(b.predicted)}" y1="${r(b.low)}" y2="${r(b.high)}" stroke="var(--s1)" stroke-width="2"/><circle cx="${q(b.predicted)}" cy="${r(b.actual)}" r="5" fill="var(--s1)" stroke="var(--card)" stroke-width="2"/></g>`).join("")}
    <text x="${(S + P) / 2}" y="${S - 6}" text-anchor="middle">Predicted ${W.chance.toLowerCase()}</text><text transform="translate(12 ${S / 2 - 20}) rotate(-90)" text-anchor="middle">Actually ${W.won}</text></svg>`;
  const [, hi] = x.gap_vs_stage, gain = 1 - x.error.model / x.error.stage;
  const verdict = hi < 0 ? "The gain over stage alone holds up when the test data is resampled." : "The gain is small enough that it could be luck in this one test.";
  const example = ui.kind === "renewal" ? 90 : 30;
  return `<div class="half"><section class="card"><h2>Does it beat using stage alone?</h2>
      <p class="sub">Prediction error is how far the predicted chances were from what happened, on ${x.deals} newer ${U} the model never saw. 0 is perfect, and lower is better. (Brier score: the average squared gap.)</p>${barChart}
      <p>${gain > 0 ? `The model's prediction error is ${Math.round(gain * 100)}% lower than stage alone. That does not mean it gets ${Math.round(gain * 100)}% more ${U} right.` : "The model does not beat stage alone here."} ${verdict}</p>
      <p>Another way to see it: compare ${W.pair}. The model gave the first one higher odds ${pct(x.rank.model)} of the time, and stage alone ${pct(x.rank.stage)} (ties count as half).</p>
      <p class="sub">${x.error.model < x.error.expert ? "It also beats the expert's guesses alone." : "The expert's guesses alone did slightly better here."} It was trained on ${m.training.deals.toLocaleString("en-US")} older ${U}, and ${m.training.won.toLocaleString("en-US")} of them ${W.did}.</p></section>
    <section class="card"><h2>When it says ${example}%, does it happen ${example}% of the time?</h2><p class="sub">Test ${U} grouped by predicted chance. Dots near the dashed line are good.</p>${cal}
      <details><summary>Show as a table</summary><table><thead><tr><th class="num">Predicted</th><th class="num">Actual</th><th class="num">Snapshots</th></tr></thead><tbody>${x.calibration.map((b) => `<tr><td class="num">${pct(b.predicted)}</td><td class="num">${pct(b.actual)}</td><td class="num">${b.n}</td></tr>`).join("")}</tbody></table></details></section></div>
  ${c ? `<section class="card"><h2>Repeating the whole test ${c.repeats} times</h2><p class="sub">One test can be lucky. These are fresh synthetic datasets where the right answers are known.</p>
    <div class="scroll"><table><thead><tr><th>${{ new: "Closed deals", renewal: "Past renewals", expansion: "Past renewals" }[ui.kind]} in the history</th>${c.by_size.map((z) => `<th class="num">${z.deals.toLocaleString("en-US")}</th>`).join("")}</tr></thead><tbody>
    ${[["Beat a stage-only forecast", "beats_stage"], ["Beat the expert's guesses alone", "beats_expert"], ["80% range held the true weight (80% is ideal)", "coverage"], ["Real note signals kept", "real_kept"], ["False note signals kept", "false_kept"]].map(([n, k]) => `<tr><td>${n}</td>${c.by_size.map((z) => `<td class="num">${pct(z[k])}</td>`).join("")}</tr>`).join("")}</tbody></table></div>
    <h3 style="margin-top:16px">Where the expert was most wrong</h3><p class="sub">History pulls bad guesses toward the truth. "${ref} becomes" for each:</p>
    <table><thead><tr><th>Item</th><th class="num">Expert</th><th class="num">Model, on average</th><th class="num">Truth</th></tr></thead><tbody>${c.most_wrong_expert.map((e) => { const [, id, st] = /^(\w+) (\w+)$/.exec(e.name); return `<tr><td>${esc(itemOf(t, id).name)}, ${st}</td><td class="num">${pct(fromRef(t, e.expert))}</td><td class="num">${pct(fromRef(t, e.fitted))}</td><td class="num">${pct(fromRef(t, e.true))}</td></tr>`; }).join("")}</tbody></table></section>` : ""}
  <section class="card"><h2>What this does and does not show</h2><ul class="plain">
    ${m.synthetic ? `<li>All ${U} here are synthetic. This shows the method works, not that these odds hold at a real company. ${esc(t.synthetic_note)}</li><li>The expert guesses are placeholders until a real sales expert fills them in.</li>` : ""}
    ${ui.kind === "renewal" ? "<li>A customer who renews for less money counts as renewed. Smaller renewals are not modelled.</li>" : ""}
    ${ui.kind === "expansion" ? "<li>These odds assume the customer renews. The Renewals tab multiplies them by the chance to renew.</li>" : ""}
    <li>It learns from good and bad outcomes, using only what was known at each stage.</li>
    <li>It assumes that confirming an item never lowers the odds. An item with no measurable benefit shows 0.</li>
    <li>Ranges cover doubt about the weights. They cannot promise what one ${W.unit} will do.</li>
    <li>Totals treat ${U} as independent. A bad quarter for everyone would fall below the range.</li>
    <li>Refit it when your product, market or stage definitions change.</li></ul></section>`;
}

// ---------- CSV import ----------
let pending = null;
function importStep1(error) {
  $("#import").innerHTML = `<h2>Load Salesforce CSV</h2><p class="sub">The file stays in this browser. Nothing is uploaded.</p>${error ? `<div class="banner">${esc(error)}</div>` : ""}
    <p>Export a report with one row per ${bookKind() === "renewal" ? "upcoming renewal. Add expansions on each renewal after importing" : "open opportunity"}. Item columns should say Confirmed, Unknown or Missing. A ticked box counts as Confirmed, and an unticked box as Unknown.</p>
    <input type="file" id="file" accept=".csv,text/csv" aria-label="CSV file"><div class="actions"><button class="btn" id="blank">Download a blank CSV</button><button class="btn" id="cancel">Cancel</button></div>`;
}
function importStep2() {
  const t = M(bookKind()).tpl, { csv, map } = pending;
  const pick = (id) => `<select data-col="${id}"><option value="-1">Not in file</option>${csv.header.map((h, i) => `<option value="${i}" ${map[id] === i ? "selected" : ""}>${esc(h)}</option>`).join("")}</select>`;
  const names = map.stage >= 0 ? [...new Set(csv.rows.map((r) => (r[map.stage] || "").trim()))].filter((s) => s && !/closed/i.test(s) && Engine.matchStage(t, s) < 0) : [];
  const { deals, problems } = Engine.toDeals(t, csv, map, pending.stages);
  const lacking = Engine.BASIC.filter((f) => f.required && map[f.id] < 0).map((f) => f.name);
  const row = (id, name) => `<tr><td>${esc(name)}</td><td>${pick(id)}</td></tr>`;
  $("#import").innerHTML = `<h2>Match your columns</h2><p class="sub">Best guesses are filled in. Check them before importing.</p>
    <div style="max-height:48vh;overflow:auto"><table><tbody>${Engine.BASIC.map((f) => row(f.id, f.name + (f.required ? " (required)" : ""))).join("")}${t.items.map((i) => row("item:" + i.id, i.name)).join("")}</tbody></table>
    ${names.length ? `<h3 style="margin-top:14px">Match your stages</h3><table><tbody>${names.map((n) => `<tr><td>${esc(n)}</td><td><select data-stage="${esc(n)}"><option value="">Skip these</option>${t.stages.map((s, i) => `<option value="${i}" ${pending.stages[n] === i ? "selected" : ""}>${esc(s.name)}</option>`).join("")}</select></td></tr>`).join("")}</tbody></table>` : ""}
    ${problems.length ? `<h3 style="margin-top:14px">Check these</h3><ul class="plain small">${problems.slice(0, 8).map((p) => `<li>${esc(p)}</li>`).join("")}${problems.length > 8 ? `<li>${problems.length - 8} more</li>` : ""}</ul>` : ""}</div>
    ${lacking.length ? `<div class="banner" style="margin:12px 0 0">Choose a column for: ${esc(lacking.join(", "))}.</div>` : ""}
    <div class="actions"><button class="btn" id="cancel">Cancel</button><button class="btn main" id="confirm" ${deals.length && !lacking.length ? "" : "disabled"}>Import ${plural(deals.length, bookKind() === "renewal" ? "renewal" : "deal")}</button></div>`;
}
function downloadBlank() {
  const t = M(bookKind()).tpl;
  const head = [...Engine.BASIC.map((f) => f.name), ...t.items.map((i) => i.name)];
  const renewal = bookKind() === "renewal";
  const sample = ["Example Co", t.stages[1].name, "45000", book().asOf, "12", renewal ? "Renewal" : "New logo", "", renewal ? "Usage is up this quarter." : "CFO joined the call.", ...t.items.map((i) => (i.group === "bant" ? "Confirmed" : stateName(i, 0)))];
  download(`${t.id}-${renewal ? "open" : "deals"}.csv`, Engine.toCSV([head, sample]));
}

// ---------- drawing and events ----------
const VIEWS = { forecast: viewForecast, deal: viewDeal, renewals: viewRenewals, map: viewMap, analytics: viewAnalytics };
function draw() {
  const b = book(), m = M(ui.tab === "map" || ui.tab === "analytics" ? ui.kind : bookKind()).model;
  $("#tip").style.display = "none";
  $("#template").innerHTML = Object.values(DATA).map(({ new: d }) => `<option value="${d.tpl.id}" ${d.tpl.id === ui.template ? "selected" : ""}>${esc(d.tpl.name)}</option>`).join("");
  $("#asof").value = b.asOf;
  $("#logTop").textContent = store.log.length ? `Save log (${store.log.length})` : "Save log";
  $("#load").textContent = ui.tab === "renewals" ? "Load renewals CSV" : "Load Salesforce CSV";
  const listTab = ["forecast", "deal", "renewals"].includes(ui.tab);
  $("#source").textContent = m.synthetic ? (b.own && listTab ? "Your data, synthetic model" : "Synthetic data") : "";
  $("#source").hidden = !m.synthetic;
  $("#tabs").innerHTML = TABS.map(([id, n]) => `<button role="tab" data-tab="${id}" aria-selected="${ui.tab === id}">${n}</button>`).join("");
  const warn = b.own && m.synthetic && listTab ? `<div class="banner">These are your records, scored with weights learned from synthetic data. Treat the odds as a demo until the model is refit on your own history.</div>` : "";
  const t = M("new").tpl;
  $("#view").innerHTML = warn + (ui.tab === "forecast" ? `<p class="sub">${esc(t.blurb)} ${b.own ? "" : esc(t.synthetic_note)}</p>` : "") + VIEWS[ui.tab]();
}
// Redraw without losing the keyboard position.
function redraw() {
  const el = document.activeElement, key = el && ["at", "set", "value", "trail", "state", "kind", "play", "tab"].filter((k) => el.dataset?.[k] !== undefined).map((k) => `[data-${k}="${el.dataset[k]}"]`).join("");
  const id = el?.id;
  draw();
  const back = key ? $(`button${key}`) : id ? document.getElementById(id) : null;
  back?.focus({ preventScroll: true });
}
const show = (change) => { Object.assign(ui, { open: null, play: null }, change); draw(); scrollTo(0, 0); };
document.addEventListener("click", (ev) => {
  const el = ev.target.closest("button, tr.row"); if (!el) return;
  const s = el.dataset, b = book(), c = s.at !== undefined ? at(s.at) : null;
  if (s.tab) { show({ tab: s.tab, renewal: null }); $(`#tabs [data-tab="${s.tab}"]`).focus(); }
  else if (s.deal !== undefined) show({ deal: +s.deal, tab: "deal" });
  else if (s.renewal !== undefined) show({ renewal: +s.renewal });
  else if (el.id === "back") { const from = ui.renewal; show({ renewal: null }); $(`button[data-renewal="${from}"]`)?.focus(); }
  else if (s.play !== undefined) { ui.play = ui.play === +s.play ? null : +s.play; ui.open = null; redraw(); }
  else if (s.set) { setItem(c, s.set, +s.value); redraw(); }
  else if (s.trail) { ui.open = ui.open === s.at + s.trail ? null : s.at + s.trail; redraw(); }
  else if (s.state) { ui.state = s.state; redraw(); }
  else if (s.kind) { ui.kind = s.kind; redraw(); }
  else if (s.accept) { const [kind, id, v] = s.accept.split("|"); if (kind === "signal") c.d.signals.push(id); else { setItem(c, id, +v); c.d.evidence[id] = "Accepted from a note"; } draw(); }
  else if (s.dismiss) { ui.dismissed.add(c.key + s.dismiss); draw(); }
  else if (s.unsignal) { c.d.signals = c.d.signals.filter((x) => x !== s.unsignal); draw(); }
  else if (s.addnote) { const text = $(`#newNote-${s.at}`).value.trim(); if (text) { c.d.notes.unshift({ source: "Pasted", text }); draw(); } }
  else if (el.id === "save") { saveRecord(); draw(); $("#savebar").focus({ preventScroll: true }); }
  else if (el.id === "reset") { const i = recordIndex(); b.deals[i] = copy(b.saved[i]); ui.play = null; draw(); $("#savebar").focus({ preventScroll: true }); }
  else if (el.id === "logOpen" || el.id === "logTop") { readStore(); logDialog(); $("#log").showModal(); }
  else if (el.id === "logCSV") download("deal-forecast-save-log.csv", logCSV());
  else if (el.id === "restore") { logDialog(true); $("#restoreYes").focus(); }
  else if (el.id === "restoreYes") { restoreDemo(); $("#log").close(); show({ deal: 0, renewal: null }); }
  else if (el.id === "addPlay") {
    const X = M("expansion").tpl, amount = Number($("#addAmount").value);
    if (!(amount >= 0)) return;
    b.deals[ui.renewal].plays.push({ team: $("#addTeam").value.trim() || "New team", buyer: $("#addBuyer").value.trim() || "not named yet", product: $("#addProduct").value.trim() || "Product to be agreed", kind: $("#addKind").value, amount,
      states: Object.fromEntries(X.items.map((i) => [i.id, 0])), evidence: {}, signals: [], notes: [] });
    ui.play = b.deals[ui.renewal].plays.length - 1; ui.open = null; draw();
  }
  else if (el.id === "load") { importStep1(); $("#import").showModal(); }
  else if (el.id === "cancel") el.closest("dialog").close();
  else if (el.id === "blank") downloadBlank();
  else if (el.id === "confirm") {
    const { deals } = Engine.toDeals(M(bookKind()).tpl, pending.csv, pending.map, pending.stages);
    if (bookKind() === "renewal") deals.forEach((d) => { d.plays = []; });
    Object.assign(b, { deals, saved: copy(deals), own: true, source: "import-" + Date.now(), asOf: new Date().toLocaleDateString("en-CA") });
    ui.dismissed.clear(); $("#import").close(); show({ deal: 0, renewal: null, tab: ui.tab === "renewals" ? "renewals" : "forecast" });
  }
});
document.addEventListener("change", async (ev) => {
  const el = ev.target, b = book();
  if (el.id === "template") show({ template: el.value, deal: 0, renewal: null });
  else if (el.id === "asof") {
    if (el.value) for (const x of Object.values(books[ui.template])) if (x.own === b.own) x.asOf = el.value;
    redraw();
  }
  else if (el.id === "dealPick") { ui.deal = +el.value; ui.open = null; redraw(); }
  else if (el.id === "stagePick") { b.deals[recordIndex()].stage = +el.value; redraw(); }
  else if (el.id === "file" && el.files[0]) {
    const csv = Engine.parseCSV(await el.files[0].text());
    if (!csv.rows.length) return importStep1("That file has no data rows. Choose a CSV with a header row and at least one record.");
    pending = { csv, map: Engine.guessColumns(M(bookKind()).tpl, csv.header), stages: {} }; importStep2();
  }
  else if (el.dataset.col) { pending.map[el.dataset.col] = +el.value; importStep2(); }
  else if (el.dataset.stage !== undefined) { if (el.value === "") delete pending.stages[el.dataset.stage]; else pending.stages[el.dataset.stage] = +el.value; importStep2(); }
});
document.addEventListener("pointermove", (ev) => {
  const el = ev.target.closest?.("[data-tip]"), tip = $("#tip");
  if (!el) { tip.style.display = "none"; return; }
  tip.textContent = el.dataset.tip; tip.style.display = "block";
  tip.style.left = Math.min(ev.clientX + 14, innerWidth - tip.offsetWidth - 8) + "px";
  tip.style.top = (ev.clientY + 18 + tip.offsetHeight > innerHeight ? ev.clientY - tip.offsetHeight - 10 : ev.clientY + 18) + "px";
});
addEventListener("beforeunload", (ev) => {
  const open = Object.entries(books).some(([id, kinds]) => Object.entries(kinds).some(([kind, b]) => b.deals.some((_, i) => unsaved(kind, i, id).length)));
  if (open) ev.preventDefault();
});
darkMode.addEventListener("change", draw);
draw();
