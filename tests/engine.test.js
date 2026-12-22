// node --test tests/engine.test.js
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const E = require("../app/engine.js");
const root = path.join(__dirname, "..");
const read = (p) => JSON.parse(fs.readFileSync(path.join(root, p), "utf8"));
const all = JSON.parse(execFileSync("python", ["-c",
  "import sys,json;sys.path.insert(0,'model');import templates as t;print(json.dumps({i:t.load(i) for i in t.models()}))"], { cwd: root }));

const blankFor = (tpl) => Object.fromEntries(tpl.items.map((i) => [i.id, 0]));

for (const id of Object.keys(all)) {
  const tpl = all[id], model = read(`data/${id}_model.json`), ids = tpl.items.map((i) => i.id);

  test(`${id}: page scores match Python on ${model.parity.length} unseen rows`, () => {
    assert.equal(model.parity.length, 50);
    for (const c of model.parity) {
      const states = Object.fromEntries(ids.map((k, i) => [k, c.states[i]]));
      const signals = tpl.signals.filter((_, j) => c.signals[j]).map((s) => s.id);
      assert.ok(Math.abs(E.winChance(tpl, model, { stage: c.stage, states, signals }) - c.p) < 1e-9);
    }
  });
  test(`${id}: the shipped demo is labelled synthetic`, () => assert.equal(model.synthetic, true));
  test(`${id}: notes find each signal's examples and leave routine notes alone`, () => {
    for (const s of tpl.signals.filter((g) => !g.fact)) for (const text of s.examples) {
      assert.ok(E.readNotes(tpl, [{ source: "x", text }]).some((f) => f.id === s.id), `${s.id}: ${text}`);
    }
    for (const text of tpl.filler_notes) assert.deepEqual(E.readNotes(tpl, [{ source: "x", text }]), [], text);
  });
}

for (const id of ["generic", "mse_ae"]) {
  const tpl = all[id], model = read(`data/${id}_model.json`), open = read(`data/${id}_open.json`), blank = blankFor(tpl);
  const deal = (o) => ({ name: "t", stage: 3, amount: 100, close: "2026-12-01", days_in_stage: 5, status: "Open", states: blank, signals: [], ...o });

  test(`${id}: a negated phrase is not a signal`, () => {
    assert.ok(!E.readNotes(tpl, [{ source: "x", text: "There is no budget freeze." }]).some((f) => f.id === "budget_freeze"));
  });
  test(`${id}: every demo deal already obeys the economic buyer rule`, () => {
    for (const d of open.deals) assert.deepEqual(E.applyRules(tpl, d.states), d.states, d.name);
  });
  test(`${id}: economic buyer needs all of BANT`, () => {
    const up = E.setItem(tpl, blank, "econ_buyer", 1);
    for (const k of ["econ_buyer", "budget", "authority", "need", "timeline"]) assert.equal(up[k], 1);
    const down = E.setItem(tpl, E.setItem(tpl, blank, "eb_commit", 1), "budget", 0);
    assert.deepEqual([down.econ_buyer, down.eb_commit, down.need], [0, 0, 1]);
  });
  test(`${id}: categories follow the date, thresholds and commit gate`, () => {
    const sure = { ...model, days_left: model.days_left.map(() => [0, 1, 2]) };
    const force = (p, states) => ({ ...sure, weights: sure.weights.map((_, i) => (i < 6 ? E.logit(p) : 0)), states });
    const full = E.setItem(tpl, E.setItem(tpl, blank, "eb_commit", 1), "mutual_plan", 1);
    const cat = (p, o) => E.assess(tpl, force(p), deal({ days_in_stage: 0, ...o }), "2026-11-02").category;
    assert.equal(cat(0.9, { states: full }), "Commit");
    assert.equal(cat(0.9, {}), "Probable");
    assert.equal(cat(0.6, {}), "Probable");
    assert.equal(cat(0.3, {}), "Stretch");
    assert.equal(cat(0.1, {}), "Pipeline");
    assert.equal(cat(0.9, { states: full, close: "2027-01-15" }), "Pipeline");
    assert.equal(cat(0.9, { status: "Re-Engage" }), "Re-Engage");
  });
  test(`${id}: playbook calls BANT 4 of 4 Probable`, () => {
    const bant = { ...blank, budget: 1, authority: 1, need: 1, timeline: 1 };
    assert.equal(E.playbook(tpl, deal({ stage: 1, states: bant }), true), "Probable");
    assert.equal(E.playbook(tpl, deal({ stage: 1, states: { ...bant, need: 0 } }), true), "Stretch");
  });
  test(`${id}: top five are open items, ranked, with real gains`, () => {
    for (const d of open.deals) {
      const top = E.topActions(tpl, model, d);
      assert.ok(top.length <= 5);
      top.forEach((a, i) => {
        assert.notEqual(d.states[a.item.id], 1);
        assert.ok(a.ifYes > 0);
        if (i && top[i - 1].now === a.now) assert.ok(top[i - 1].priority >= a.priority);
        if (i) assert.ok(top[i - 1].now || !a.now);
        if (a.item.id === "eb_commit" && d.states.econ_buyer !== 1) assert.equal(a.now, false);
      });
    }
  });
  test(`${id}: forecast total is repeatable and inside its range`, () => {
    const a = E.forecast(tpl, model, open.deals, open.as_of), b = E.forecast(tpl, model, open.deals, open.as_of);
    assert.deepEqual(a, b);
    assert.ok(a.low <= a.expected && a.expected <= a.high);
  });
}

for (const base of ["generic", "mse_ae"]) {
  const load = (kind) => ({ tpl: all[`${base}_${kind}`], model: read(`data/${base}_${kind}_model.json`) });
  const R = load("renewal"), X = load("expansion"), open = read(`data/${base}_renewal_open.json`);
  const blank = blankFor(R.tpl), clone = (x) => JSON.parse(JSON.stringify(x));
  const withPlays = open.deals.find((d) => d.plays.length > 1);

  test(`${base} renewals: stages run in the agreed order, with an optional POC`, () => {
    assert.deepEqual([...R.tpl.stages, R.tpl.won_stage].map((s) => s.name), ["Consultative Meeting(s)", "Value & Expansion", "Expansion POC",
      "Pricing/Quote/Legal", "Renewal Review & Confirmation", "Renewal Closed Won"]);
    assert.deepEqual(R.tpl.stages.filter((s) => s.optional).map((s) => s.id), ["exp_poc"]);
    assert.deepEqual(X.tpl.stages, R.tpl.stages);
  });
  test(`${base} renewals: demo data is sorted by date, obeys the rules, and only runs a POC for an expansion`, () => {
    assert.deepEqual(open.deals.map((d) => d.close), open.deals.map((d) => d.close).sort());
    for (const d of open.deals) {
      assert.deepEqual(E.applyRules(R.tpl, d.states), d.states, d.name);
      for (const p of d.plays) assert.deepEqual(E.applyRules(X.tpl, p.states), p.states, d.name);
      if (d.stage === 2) assert.ok(d.plays.length, d.name);
    }
  });
  test(`${base} renewals: paper process is assumed the same until it is marked changed`, () => {
    const d = { stage: 4, states: blank, signals: [] }, item = R.tpl.items.find((i) => i.id === "paper_process");
    assert.equal(E.isLate(item, d), false);
    assert.ok(!E.topActions(R.tpl, R.model, d, 99).some((a) => a.item.id === "paper_process"));
    const changed = { ...d, states: E.setItem(R.tpl, blank, "paper_process", -1) };
    assert.equal(E.isLate(item, changed), true);
    assert.ok(E.topActions(R.tpl, R.model, changed, 99).some((a) => a.item.id === "paper_process"));
    assert.ok(E.winChance(R.tpl, R.model, changed) < E.winChance(R.tpl, R.model, d));
  });
  test(`${base} renewals: value counts as restated only with buyer contact and all of BANT`, () => {
    const up = E.setItem(R.tpl, blank, "value_restated", 1);
    for (const k of ["eb_contact", "budget", "authority", "need", "timeline"]) assert.equal(up[k], 1);
    for (const k of ["eb_contact", "budget", "authority", "need", "timeline"]) assert.equal(E.setItem(R.tpl, up, k, 0).value_restated, 0);
  });
  test(`${base} renewals: each expansion has its own BANT, and depends on the renewal`, () => {
    const d = clone(withPlays), before = E.assessRenewal(R, X, d, open.as_of);
    d.plays[0].states = E.setItem(X.tpl, d.plays[0].states, "budget", -1);
    const after = E.assessRenewal(R, X, d, open.as_of);
    assert.ok(after.plays[0].ifRenewed < before.plays[0].ifRenewed);
    assert.equal(after.plays[1].ifRenewed, before.plays[1].ifRenewed);
    assert.equal(after.win, before.win);
    for (const p of after.plays) assert.ok(Math.abs(p.chance - after.win * p.ifRenewed) < 1e-12);
    assert.ok(after.expands <= after.win);
  });
  test(`${base} renewals: totals add up, repeat exactly and sit inside their range`, () => {
    const a = E.renewalForecast(R, X, open.deals, open.as_of, "2027-01-31"), due = open.deals.filter((d) => d.close <= "2027-01-31");
    assert.deepEqual(a, E.renewalForecast(R, X, open.deals, open.as_of, "2027-01-31"));
    assert.equal(a.count, due.length);
    assert.equal(a.base, due.reduce((s, d) => s + d.amount, 0));
    assert.ok(a.low <= a.kept + a.added && a.kept + a.added <= a.high && a.kept <= a.base && a.added <= a.potential);
  });
  test(`${base} renewals: a renewals CSV imports with its own stages and items`, () => {
    const csv = E.parseCSV("Account Name,Stage,ARR,Renewal Date,EB Contact,Paper Process\nAcme,Value & Expansion,50000,2027-01-15,Confirmed,Changed\nBeta,Pricing/Quote/Legal,20000,2027-02-01,,\nDone,Renewal Closed Won,1,2026-01-01,,\n");
    const { deals, problems } = E.toDeals(R.tpl, csv, E.guessColumns(R.tpl, csv.header));
    assert.deepEqual(deals.map((d) => [d.name, d.stage, d.states.eb_contact, d.states.paper_process]), [["Acme", 1, 1, -1], ["Beta", 3, 0, 0]]);
    assert.equal(problems.length, 1);
  });
}
test("a save lists every change, in a renewal and in its expansions", () => {
  const R = all.generic_renewal, X = all.generic_expansion;
  const before = read("data/generic_renewal_open.json").deals.find((d) => d.name === "Ashgrove Labs"), after = JSON.parse(JSON.stringify(before));
  assert.deepEqual(E.recordChanges(R, X, before, after), []);
  after.stage = 4;
  after.states.adoption = -1; after.states.support = 0; after.states.paper_process = -1;
  after.signals.push("cost_cutting");
  after.notes.unshift({ source: "Pasted", text: "Hello" });
  after.plays[0].states.need = -1;
  after.plays.push({ team: "Legal", product: "Core", amount: 5000, states: { ...blankFor(X), budget: 1 }, signals: [], notes: [] });
  assert.deepEqual(E.recordChanges(R, X, before, after).map((c) => [c.item, c.from, c.to]), [
    ["Stage", "Pricing/Quote/Legal", "Renewal Review & Confirmation"], ["Healthy usage", "Confirmed", "Missing"], ["Support issues settled", "Confirmed", "Unknown"],
    ["Paper process", "Assumed same", "Changed"], ["Note signal: Customer is cutting costs", "Not counted", "Counted"], ["Note added", "", "Hello"],
    ["Finance, Core platform: Need", "Confirmed", "Missing"], ["Expansion added", "", "Legal, Core, $5000"], ["Legal, Core: Budget", "Unknown", "Confirmed"]]);
});
test("the log CSV quotes text and disarms spreadsheet formulas", () => {
  assert.equal(E.toCSV([["a,b", 'say "hi"', "=1+1", "-2", "ok", 0.5]]), `"a,b","say ""hi""",'=1+1,'-2,ok,0.5\r\n`);
});
test("quarter ends, including a February fiscal year", () => {
  assert.equal(E.quarterEnd("2026-11-02", 1), "2026-12-31");
  assert.equal(E.quarterEnd("2026-01-31", 1), "2026-03-31");
  assert.equal(E.quarterEnd("2026-11-02", 2), "2027-01-31");
});
test("CSV: quotes, dates, unticked boxes, closed and broken rows", () => {
  const tpl = all.generic;
  const csv = E.parseCSV('\uFEFFOpportunity Name,StageName,Amount,CloseDate,Budget_Confirmed__c,Champion__c,Next Step\r\n' +
    '"Acme, Inc",POC,"$45,000",12/15/2026,TRUE,FALSE,"Said ""yes"""\r\nOld,Closed Won,1,2026-01-01,,,\nBad,POC,abc,2026-12-01,,,\nOdd,Mystery,5,2026-12-01,,,\n');
  const map = E.guessColumns(tpl, csv.header);
  const { deals, problems } = E.toDeals(tpl, csv, map);
  assert.equal(deals.length, 1);
  assert.equal(problems.length, 3);
  const d = deals[0];
  assert.deepEqual([d.name, d.stage, d.amount, d.close, d.states.budget, d.states.champion, d.notes[0].text],
    ["Acme, Inc", 2, 45000, "2026-12-15", 1, 0, 'Said "yes"']);
  assert.equal(E.toDeals(tpl, csv, map, { Mystery: 1 }).deals.length, 2);
  assert.equal(E.readDate("02/30/2026"), null);
});
