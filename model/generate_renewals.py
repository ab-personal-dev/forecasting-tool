"""Create SYNTHETIC renewals, and the expansions offered inside them.

  python model/generate_renewals.py   writes data/<template>_renewal_history.csv,
                                      _expansion_history.csv and _renewal_open.json

Each customer renews or leaves. A customer can also have up to two expansions, each
with its own buyer and BANT: more products for the current buyer, or a new department.
The settings below decide what happens. The fitted models never see them.
"""
import csv
import json
import sys
from datetime import timedelta
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).parent))
import generate as G
import templates

N_RENEWALS = 2400
POC = 2  # the optional stage

# Effect on the log-odds of getting past EACH stage: (confirmed, missing) versus unknown.
TRUTH = {
    "generic_renewal": {
        "items": {
            "eb_contact": (0.60, -0.85), "value_restated": (0.75, -0.80), "budget": (0.15, -0.60),
            "authority": (0.10, -0.30), "need": (0.30, -0.70), "timeline": (0.15, -0.35),
            "champion": (0.35, -0.60), "adoption": (0.45, -0.75), "support": (0.10, -0.40),
            "rival": (0.15, -0.65), "paper_process": (0.05, -0.45), "terms": (0.45, -0.60), "eb_confirm": (0.80, -1.10)},
        "signals": {"shared_win": 0.50, "training_asked": 0.45, "sponsor_change": -0.55, "cost_cutting": -0.60, "export_asked": -0.90},
        "stage_base": [4.20, 3.55, 4.00, 2.70, 2.80], "stage_days": [35, 40, 25, 24, 9],
        "amount": (52000, 0.60)},
    "generic_expansion": {
        "items": {
            "budget": (0.20, -0.60), "authority": (0.10, -0.30), "need": (0.35, -0.65), "timeline": (0.20, -0.50),
            "econ_buyer": (0.65, -0.70), "champion": (0.60, -0.60), "poc": (0.80, -1.10), "quoted": (0.90, -1.00)},
        "signals": {"new_unit": -0.35, "core_value": 0.40, "intro_made": 0.50, "more_seats": 0.45, "has_tool": -0.55, "team_quiet": -0.75},
        "stage_base": [1.05, -0.15, 0.55, -0.30, 0.95]},
    "mse_ae_renewal": {
        "items": {
            "eb_contact": (0.75, -0.95), "value_restated": (0.85, -0.90), "budget": (0.20, -0.75),
            "authority": (0.10, -0.35), "need": (0.35, -0.70), "timeline": (0.15, -0.30),
            "champion": (0.25, -0.45), "adoption": (0.60, -0.90), "support": (0.05, -0.25),
            "rival": (0.10, -0.50), "paper_process": (0.05, -0.35), "terms": (0.40, -0.60), "eb_confirm": (0.80, -1.10)},
        "signals": {"shared_win": 0.60, "training_asked": 0.45, "sponsor_change": -0.75, "cost_cutting": -0.65, "export_asked": -0.80},
        "stage_base": [4.10, 3.45, 3.95, 2.60, 2.80], "stage_days": [30, 35, 18, 20, 7],
        "amount": (68000, 0.45)},
    "mse_ae_expansion": {
        "items": {
            "budget": (0.25, -0.70), "authority": (0.15, -0.35), "need": (0.40, -0.70), "timeline": (0.20, -0.45),
            "econ_buyer": (0.75, -0.75), "champion": (0.50, -0.55), "poc": (0.90, -1.10), "quoted": (0.90, -1.00)},
        "signals": {"new_unit": -0.45, "core_value": 0.50, "intro_made": 0.65, "more_seats": 0.40, "has_tool": -0.45, "team_quiet": -0.75},
        "stage_base": [1.00, -0.20, 0.45, -0.35, 0.95]},
}

# Chance a note signal first appears in each stage. The *_held and *_seen signals are
# decoys: no effect of their own, but common in stages that customers reach when things go well.
RATES = {
    "shared_win": [.08, .14, .08, .05, .03], "training_asked": [.08, .10, .08, .04, .03],
    "sponsor_change": [.05, .05, .03, .04, .03], "cost_cutting": [.05, .06, .03, .05, .03],
    "export_asked": [.03, .03, .02, .03, .02], "review_held": [.05, .20, .25, .45, .40],
    "price_asked": [.05, .10, .08, .30, .08], "invoice_question": [.05, .05, .05, .10, .08],
    "intro_made": [.12, .18, .06, .03, .01], "more_seats": [.10, .15, .10, .08, .02],
    "has_tool": [.08, .12, .05, .03, .01], "team_quiet": [.05, .12, .08, .08, .04],
    "demo_seen": [.03, .08, .60, .20, .05], "roadmap_asked": [.05, .10, .12, .05, .02],
    "rep_upbeat": [.20, .22, .18, .18, .12],
}
# Losses nothing in Salesforce would predict, such as an acquisition: this share at every stage.
SURPRISE = 0.015
PAPER_CHANGES = [.04, .05, .03, .09, .03]


def reveal(tpl, state, s, quality, here, rng):
    """At stage s some unknown items become confirmed or missing. Better accounts confirm more."""
    index = {it["id"]: k for k, it in enumerate(tpl["items"])}
    n = len(quality)
    # Items that need others go last, so a buyer can restate the value in the meeting that covers BANT.
    for it in sorted(tpl["items"], key=lambda i: len(i.get("requires", []))):
        k, bant = index[it["id"]], it["group"] == "bant"
        ready = np.ones(n, dtype=bool)
        for req in it.get("requires", []):
            ready &= state[:, index[req]] == 1
        if it.get("assumed"):  # paper process: unchanged unless the customer says otherwise
            changed = (state[:, k] != -1) & (rng.random(n) < PAPER_CHANGES[s])
            settled = (state[:, k] == -1) & (rng.random(n) < 0.35)
            same = (state[:, k] == 0) & (rng.random(n) < (0.20 if s >= it["confirm_by"] else 0.03))
            state[here & (same | settled), k] = 1
            state[here & changed & ~settled, k] = -1
            continue
        due = it["confirm_by"]
        if it["id"] == "poc":
            rate = 0.92 if s == POC else 0.0
        else:
            early, on_time, late = (0.45, 0.82, 0.45) if bant else (0.30, 0.62, 0.35)
            rate = 0.03 if s < due - 1 else early if s == due - 1 else on_time if s == due else late
        found = here & (state[:, k] == 0) & (rng.random(n) < rate)
        good = rng.random(n) < G.sigmoid((2.0 if bant else 1.5) + 0.9 * quality)
        recovered = here & (state[:, k] == -1) & (rng.random(n) < 0.18)
        state[found & good & ready, k] = 1
        state[found & ~good, k] = -1
        state[recovered & ready, k] = 1
        if it["id"] in ("eb_contact", "champion"):  # people leave
            state[here & (state[:, k] == 1) & (rng.random(n) < 0.03), k] = -1


def hear(tpl, truth, sig, s, quality, here, rng):
    for j, sg in enumerate(tpl["signals"]):
        if sg.get("fact"):
            continue
        lean = 0.35 * np.sign(truth["signals"].get(sg["id"], 0))
        sig[here & (rng.random(len(quality)) < RATES[sg["id"]][s] * np.exp(lean * quality)), j] = 1


def moves_on(tpl, truth, state, sig, s, quality, rng):
    score = truth["stage_base"][s] + 0.35 * quality
    for k, it in enumerate(tpl["items"]):
        up, down = truth["items"][it["id"]]
        score = score + up * (state[:, k] == 1) + down * (state[:, k] == -1)
    for j, sg in enumerate(tpl["signals"]):
        score = score + truth["signals"].get(sg["id"], 0) * sig[:, j]
    return rng.random(len(quality)) < G.sigmoid(score) * (1 - SURPRISE)


def simulate(tpl_r, tpl_x, n, rng):
    tr, tx = TRUTH[tpl_r["id"]], TRUTH[tpl_x["id"]]
    S = len(tpl_r["stages"])
    health = rng.normal(size=n)
    st, sig = np.zeros((n, len(tpl_r["items"])), np.int8), np.zeros((n, len(tpl_r["signals"])), np.int8)
    alive = np.ones(n, bool)
    # Two possible expansions per customer. Row 2i and 2i+1 belong to customer i.
    owner = np.repeat(np.arange(n), 2)
    exists = rng.random(2 * n) < np.tile([0.65, 0.45], n)
    exists[1::2] &= exists[::2]
    starts = (rng.random(2 * n) > 0.35).astype(int)  # known at the first meeting, or found at Value & Expansion
    new_unit = rng.random(2 * n) < np.tile([0.40, 0.75], n)
    fit_x = 0.45 * health[owner] + 0.90 * rng.normal(size=2 * n)
    xst, xsig = np.zeros((2 * n, len(tpl_x["items"])), np.int8), np.zeros((2 * n, len(tpl_x["signals"])), np.int8)
    fact = {sg["id"]: j for j, sg in enumerate(tpl_x["signals"])}
    value = [it["id"] for it in tpl_r["items"]].index("value_restated")
    xsig[:, fact["new_unit"]] = new_unit
    xalive = exists.copy()
    runs_poc = exists[::2] & (rng.random(n) < 0.45)
    days = np.zeros((n, S))
    snaps, xsnaps = [], []
    for s in range(S):
        here = alive & (runs_poc if s == POC else True)
        reveal(tpl_r, st, s, health, here, rng)
        hear(tpl_r, tr, sig, s, health, here, rng)
        days[:, s] = np.maximum(1, np.round(tr["stage_days"][s] * np.exp(rng.normal(0, 0.4, n)))) * (runs_poc if s == POC else 1)
        snaps.append((s, here.copy(), st.copy(), sig.copy()))
        xhere = here[owner] & xalive & (s >= starts)
        reveal(tpl_x, xst, s, fit_x, xhere, rng)
        hear(tpl_x, tx, xsig, s, fit_x, xhere, rng)
        xsig[:, fact["core_value"]] = st[owner, value] == 1
        xsnaps.append((s, xhere.copy(), xst.copy(), xsig.copy()))
        alive &= ~here | moves_on(tpl_r, tr, st, sig, s, health, rng)
        xalive &= ~xhere | moves_on(tpl_x, tx, xst, xsig, s, fit_x, rng)
    return {"snaps": snaps, "renewed": alive, "days": days, "xsnaps": xsnaps, "owner": owner,
            "new_unit": new_unit, "bought": exists & xalive & alive[owner]}


def expansion_rows(tpl_x, sim):
    """Only customers who renewed: the model answers "if they renew, will they also buy this?" """
    rows = G.to_rows(tpl_x, sim["xsnaps"], sim["bought"], sim["days"][sim["owner"]])
    rows["group"] = sim["owner"][rows["deal"]]  # two expansions at one customer are not independent
    keep = sim["renewed"][rows["group"]]
    return {k: v[keep] for k, v in rows.items()}


def rows_for(model_id, n, rng):
    """History rows for one of the two models, in the shape fit.py uses."""
    base, kind = model_id.rsplit("_", 1)
    tpl_r, tpl_x = templates.load(f"{base}_renewal"), templates.load(f"{base}_expansion")
    sim = simulate(tpl_r, tpl_x, n, rng)
    return G.to_rows(tpl_r, sim["snaps"], sim["renewed"], sim["days"]) if kind == "renewal" else expansion_rows(tpl_x, sim)


def write_history(base, rng):
    tpl_r, tpl_x = templates.load(f"{base}_renewal"), templates.load(f"{base}_expansion")
    sim = simulate(tpl_r, tpl_x, N_RENEWALS, rng)
    created = np.sort(rng.integers(0, 900, N_RENEWALS))
    start = G.AS_OF - timedelta(days=900 + 240)
    opened = [start + timedelta(days=int(c)) for c in created]
    added = {k: np.bincount(sim["owner"], sim["bought"] & (sim["new_unit"] == k), N_RENEWALS) > 0 for k in (0, 1)}

    def write(tpl, rows, name, head, extra):
        with (G.DATA / name).open("w", newline="", encoding="utf-8") as f:
            w = csv.writer(f)
            w.writerow(["Deal ID", "Created", "Stage", "Won", "Days To Close"] + head
                       + [i["name"] for i in tpl["items"]] + [g["name"] for g in tpl["signals"]])
            for i in range(len(rows["deal"])):
                d, g = int(rows["deal"][i]), int(rows["group"][i])
                w.writerow([f"{'REN' if tpl is tpl_r else 'EXP'}-{d:04d}", opened[g], tpl["stages"][rows["stage"][i]]["name"],
                            rows["won"][i], int(rows["days_left"][i])] + extra(g)
                           + [G.WORDS[v] for v in rows["states"][i]] + list(rows["signals"][i]))
    rr = G.to_rows(tpl_r, sim["snaps"], sim["renewed"], sim["days"])
    write(tpl_r, rr, f"{base}_renewal_history.csv", ["Added Products", "Added Department"], lambda g: [int(added[0][g]), int(added[1][g])])
    rx = expansion_rows(tpl_x, sim)
    write(tpl_x, rx, f"{base}_expansion_history.csv", ["Account ID"], lambda g: [f"REN-{g:04d}"])
    by_stage = [round(float(rr["won"][rr["stage"] == s].mean()), 2) for s in range(5)]
    x_stage = [round(float(rx["won"][rx["stage"] == s].mean()), 2) for s in range(5)]
    print(f"{base}: {sim['renewed'].mean():.1%} renewed, by stage {by_stage}; {len(np.unique(rx['deal']))} expansions, bought by stage {x_stage}; "
          f"of all customers {added[0].mean():.1%} added products, {added[1].mean():.1%} added a department")


NAMES = {
    "generic": ["Ashgrove Labs", "Bellweather Books", "Calder Shipping", "Driftwood Hotels", "Elmstone Bank", "Foxglove Pharmacy",
                "Gannet Airports", "Hearthside Foods", "Islington Paper", "Jackdaw Games", "Kelpwood Resorts", "Lindenfield Schools",
                "Mossbank Dairies", "Nettleton Tools"],
    "mse_ae": ["Ashford Community Bank", "Bayline Health Network", "Crestmont Utilities", "Dunhill Fabrication", "Edgewater College",
               "Fairmont Title Insurance", "Greenfield Produce", "Hawthorne Freight Lines", "Ingleside Medical Devices", "Juniper Hills County",
               "Kensington Chemicals", "Longmeadow Credit Union", "Marbury Homebuilders", "Newcastle Paper Mills"],
}
# (team, its buyer, what they would add)
MORE = {"generic": [("Current team", "Current economic buyer", "Analytics add-on"), ("Current team", "Current economic buyer", "Premium support"),
                    ("Current team", "Current economic buyer", "25 more seats")],
        "mse_ae": [("Current team", "Current leader", "Added research seats"), ("Current team", "Current leader", "Executive advisory"),
                   ("Current team", "Current leader", "Peer network membership")]}
NEW = {"generic": [("Finance", "CFO", "Core platform"), ("Operations", "COO", "Core platform"), ("Customer support", "VP Support", "Core platform"),
                   ("European office", "Regional VP", "Core platform")],
       "mse_ae": [("Finance", "CFO", "Finance leader subscription"), ("Human resources", "CHRO", "HR leader subscription"),
                  ("Supply chain", "COO", "Supply chain subscription"), ("Security", "CISO", "Security leader subscription"),
                  ("Marketing", "CMO", "Marketing leader subscription")]}


def play(kind, who, amount, unknown=(), missing=(), signals=(), notes=()):
    return {"kind": kind, "who": who, "amount": amount, "unknown": unknown, "missing": missing, "signals": list(signals), "notes": notes}


BANT = ("budget", "authority", "need", "timeline")
CURATED = {
    "generic": [
        {"name": "Ashgrove Labs", "stage": 3, "amount": 96000, "close": 26, "days": 6, "missing": [], "unknown": ["eb_confirm", "terms", "paper_process"],
         "signals": ["shared_win", "review_held"],
         "notes": [("Chatter", "Ops lead said it saved them 12 hours a week."), ("Chatter", "Business review held with the core team.")],
         "plays": [play("new_unit", 0, 38000, ["econ_buyer", "quoted", "budget"], [], ["intro_made"], [("Slack", "Our champion introduced us to the head of finance.")]),
                   play("more_products", 0, 14000, ["quoted", "poc"], [], ["more_seats"], [("Chatter", "Asked about extra seats for the new office.")])]},
        {"name": "Bellweather Books", "stage": 1, "amount": 118000, "close": 47, "days": 22, "missing": [],
         "unknown": ["eb_contact", "value_restated", "budget", "authority", "need", "timeline", "adoption", "rival", "terms", "eb_confirm", "paper_process"], "signals": [],
         "notes": [("Slack", "Great meeting, they love us!"), ("Chatter", "Champion says renewal is a formality. Have not heard from the VP this year."),
                   ("Chatter", "There is a new CFO as of last week.")],
         "plays": [play("new_unit", 1, 45000, ["budget", "authority", "timeline", "econ_buyer", "champion", "poc", "quoted"])]},
        {"name": "Calder Shipping", "stage": 3, "amount": 64000, "close": 17, "days": 19, "missing": ["paper_process"],
         "unknown": ["terms", "eb_confirm"], "signals": [],
         "notes": [("Slack", "They moved to a new procurement portal, forms not sent yet."), ("Chatter", "Asked if the price increase is negotiable.")], "plays": []}],
    "mse_ae": [
        {"name": "Ashford Community Bank", "stage": 3, "amount": 104000, "close": 24, "days": 5, "missing": [], "unknown": ["eb_confirm", "terms", "paper_process"],
         "signals": ["shared_win", "review_held"],
         "notes": [("Chatter", "CIO said the contract review saved them $80K."), ("Chatter", "Business review held with the CIO's team.")],
         "plays": [play("new_unit", 0, 52000, ["econ_buyer", "quoted", "budget"], [], ["intro_made"], [("Slack", "CIO introduced us to the CFO.")]),
                   play("more_products", 0, 18000, ["quoted", "poc"], [], ["more_seats"], [("Chatter", "Asked about extra seats for two new directors.")])]},
        {"name": "Bayline Health Network", "stage": 1, "amount": 126000, "close": 45, "days": 20, "missing": [],
         "unknown": ["eb_contact", "value_restated", "budget", "authority", "need", "timeline", "adoption", "rival", "terms", "eb_confirm", "paper_process"], "signals": [],
         "notes": [("Slack", "Great meeting, the CISO's team loves the research!"), ("Chatter", "CISO says renewal is a formality. Have not heard from the CIO this year."),
                   ("Chatter", "New CIO starts in December.")],
         "plays": [play("new_unit", 1, 48000, ["budget", "authority", "timeline", "econ_buyer", "champion", "poc", "quoted"])]},
        {"name": "Crestmont Utilities", "stage": 3, "amount": 72000, "close": 16, "days": 17, "missing": ["paper_process"],
         "unknown": ["terms", "eb_confirm"], "signals": [],
         "notes": [("Slack", "They moved to a new procurement portal, forms not sent yet."), ("Chatter", "Asked if the price increase is negotiable.")], "plays": []}],
}


def make_play(base, kind, who, amount, states, signals, notes):
    team, buyer, product = (NEW if kind == "new_unit" else MORE)[base][who]
    return {"team": team, "buyer": buyer, "product": product, "kind": kind, "amount": amount, "states": states,
            "evidence": {i: G.EVIDENCE[v] for i, v in states.items() if v}, "signals": signals, "notes": notes}


def write_open(base, rng):
    tpl_r, tpl_x = templates.load(f"{base}_renewal"), templates.load(f"{base}_expansion")
    ids, xids = [i["id"] for i in tpl_r["items"]], [i["id"] for i in tpl_x["items"]]
    said = lambda pairs: [{"source": a, "text": b} for a, b in pairs]
    pick = lambda c, keys: {i: 0 if i in c["unknown"] else -1 if i in c["missing"] else 1 for i in keys}
    deals = []

    def add(name, stage, amount, close, days, states, signals, notes, plays):
        deals.append({"name": name, "type": "Renewal", "stage": stage, "amount": amount, "close": (G.AS_OF + timedelta(days=close)).isoformat(),
                      "days_in_stage": days, "status": "Open", "states": states, "evidence": {i: G.EVIDENCE[v] for i, v in states.items() if v},
                      "signals": signals, "notes": notes, "plays": plays})
    for c in CURATED[base]:
        add(c["name"], c["stage"], c["amount"], c["close"], c["days"], pick(c, ids), c["signals"], said(c["notes"]),
            [make_play(base, p["kind"], p["who"], p["amount"], pick(p, xids), p["signals"], said(p["notes"])) for p in c["plays"]])
    sim = simulate(tpl_r, tpl_x, 4000, rng)
    truth = TRUTH[tpl_r["id"]]
    used = set()

    def heard(tpl, row):
        on = [x for x, v in zip(tpl["signals"], row) if v and not x.get("fact")]
        notes = [{"source": str(rng.choice(["Chatter", "Slack"])), "text": str(rng.choice(x["examples"]))} for x in on]
        return [x["id"] for x in on], notes + [{"source": "Chatter", "text": str(rng.choice(tpl["filler_notes"]))}]
    plan = [(4, 0), (3, 1), (2, 1), (1, 0), (1, 1), (3, 0), (0, 1), (1, 1), (2, 1), (0, 0), (0, 0)]  # (stage, has an expansion)
    for name, (s, wants_play) in zip(NAMES[base][len(deals):], plan):
        _, here, st, sg = sim["snaps"][s]
        has_play = sim["xsnaps"][s][1].reshape(-1, 2).any(axis=1)
        here = here & (has_play == bool(wants_play))
        if s == 4:  # nobody reaches the final review without talking to the economic buyer
            here = here & (st[:, ids.index("eb_contact")] == 1)
        d = int(rng.choice([i for i in np.flatnonzero(here) if i not in used]))
        used.add(d)
        days_in = int(rng.integers(1, max(2, truth["stage_days"][s])))
        # Earlier stages are further from the renewal date. Some customers are running late.
        close = int(max(6, sim["days"][d, s:].sum() * rng.uniform(0.7, 1.5)))
        median, spread = truth["amount"]
        amount = int(round(median * np.exp(rng.normal(0, spread)), -3))
        plays, taken = [], set()
        for k in (2 * d, 2 * d + 1):
            _, xhere, xst, xsg = sim["xsnaps"][s]
            if not xhere[k]:
                continue
            kind = "new_unit" if sim["new_unit"][k] else "more_products"
            who = int(rng.choice([w for w in range(len((NEW if kind == "new_unit" else MORE)[base])) if (kind, w) not in taken]))
            taken.add((kind, who))
            share = rng.uniform(0.30, 0.60) if kind == "new_unit" else rng.uniform(0.10, 0.30)
            plays.append(make_play(base, kind, who, int(round(amount * share, -3)), {i: int(v) for i, v in zip(xids, xst[k])}, *heard(tpl_x, xsg[k])))
        add(name, s, amount, close, days_in, {i: int(v) for i, v in zip(ids, st[d])}, *heard(tpl_r, sg[d]), plays)
    deals.sort(key=lambda r: r["close"])
    (G.DATA / f"{base}_renewal_open.json").write_text(json.dumps({"as_of": G.AS_OF.isoformat(), "deals": deals}, indent=1), encoding="utf-8")
    print(f"  {len(deals)} upcoming renewals with {sum(len(d['plays']) for d in deals)} open expansions")


if __name__ == "__main__":
    for seed, base in enumerate(templates.available()):
        write_history(base, np.random.default_rng(6100 + seed))
        write_open(base, np.random.default_rng(7200 + seed))
