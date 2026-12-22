"""Create SYNTHETIC closed and open new-business deals. Renewals are in generate_renewals.py.

The settings below decide which deals win. The fitted model never sees them, so
the tests can check whether fitting recovers them.

  python model/generate.py            writes data/<template>_history.csv and _open.json
"""
import csv
import json
import sys
from datetime import date, timedelta
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).parent))
import templates

DATA = templates.ROOT / "data"
AS_OF = date(2026, 11, 2)  # snapshot date for the demo pipeline
N_CLOSED = 2400

# Effect on the log-odds of surviving EACH stage: (confirmed, missing) versus unknown.
TRUTH = {
    "generic": {
        "items": {
            "budget": (0.10, -0.45), "authority": (0.10, -0.25), "need": (0.12, -0.45),
            "timeline": (0.20, -0.30), "econ_buyer": (0.55, -0.60), "pain": (0.40, -0.45),
            "metrics": (0.30, -0.25), "champion": (0.60, -0.75), "competition": (0.25, -0.50),
            "decision_criteria": (0.35, -0.35), "decision_process": (0.35, -0.40),
            "paper_process": (0.45, -0.45), "mutual_plan": (0.45, -0.40), "eb_commit": (0.55, -0.80),
        },
        "signals": {"exec_joined": 0.45, "redlines_back": 0.60, "champion_quiet": -0.75,
                    "budget_freeze": -0.60, "close_pushed": -0.45},
        "stage_base": [1.15, 0.05, -0.75, -1.45, -1.60, -1.00],
        "stage_days": [10, 21, 30, 16, 20, 7],
        "amount": (45000, 0.65),
    },
    "mse_ae": {
        "items": {
            "budget": (0.12, -0.50), "authority": (0.20, -0.35), "need": (0.15, -0.55),
            "timeline": (0.25, -0.30), "econ_buyer": (0.70, -0.70), "pain": (0.50, -0.50),
            "metrics": (0.22, -0.20), "champion": (0.45, -0.60), "competition": (0.20, -0.40),
            "decision_criteria": (0.30, -0.30), "decision_process": (0.35, -0.35),
            "paper_process": (0.30, -0.35), "mutual_plan": (0.45, -0.40), "eb_commit": (0.65, -0.85),
        },
        "signals": {"exec_joined": 0.55, "redlines_back": 0.50, "champion_quiet": -0.80,
                    "budget_freeze": -0.70, "close_pushed": -0.40},
        "stage_base": [0.95, 0.00, -0.70, -1.50, -1.55, -0.90],
        "stage_days": [8, 16, 18, 12, 14, 5],
        "amount": (62000, 0.50),
    },
}

# Chance a signal first appears in each stage. Every signal not in TRUTH has no
# effect. security_review is a deliberate decoy: it mostly shows up late, when
# win rates are higher anyway, so it looks predictive until stage is accounted for.
SIGNAL_RATE = {
    "exec_joined": [.03, .10, .12, .12, .08, .08], "redlines_back": [0, 0, .01, .08, .40, .15],
    "champion_quiet": [.04, .10, .10, .09, .07, .04], "budget_freeze": [.02, .05, .05, .05, .04, .02],
    "close_pushed": [.02, .06, .10, .14, .14, .08], "security_review": [0, .02, .15, .35, .35, .10],
    "pricing_asked": [.03, .10, .12, .25, .08, .03], "rival_named": [.08, .15, .12, .08, .03, .01],
    "rep_upbeat": [.20, .25, .22, .20, .15, .15], "many_attendees": [.03, .10, .20, .08, .05, .04],
}


def sigmoid(v):
    return 1 / (1 + np.exp(-v))


def simulate(tpl, n, rng):
    """Walk n deals through the stages. Returns one snapshot per deal per stage reached."""
    truth = TRUTH[tpl["id"]]
    items, signals = tpl["items"], tpl["signals"]
    index = {it["id"]: k for k, it in enumerate(items)}
    n_stage = len(tpl["stages"])
    quality = rng.normal(size=n)  # hidden deal quality: makes items move together
    state = np.zeros((n, len(items)), dtype=np.int8)  # 1 confirmed, 0 unknown, -1 missing
    sig = np.zeros((n, len(signals)), dtype=np.int8)
    alive = np.ones(n, dtype=bool)
    days = np.zeros((n, n_stage))
    snaps = []
    for s in range(n_stage):
        for k, it in enumerate(items):
            due = it["confirm_by"]
            early, on_time, late = (0.35, 0.75, 0.40) if it["group"] == "bant" else (0.18, 0.52, 0.32)
            rate = 0.03 if s < due - 1 else early if s == due - 1 else on_time if s == due else late
            found = (state[:, k] == 0) & (rng.random(n) < rate)
            good = rng.random(n) < sigmoid((1.7 if it["group"] == "bant" else 1.1) + 0.9 * quality)
            recovered = (state[:, k] == -1) & (rng.random(n) < 0.15)
            ready = np.ones(n, dtype=bool)
            for req in it.get("requires", []):
                ready &= state[:, index[req]] == 1
            state[found & good & ready, k] = 1
            state[found & ~good, k] = -1
            state[recovered & ready, k] = 1
        left = (state[:, index["champion"]] == 1) & (rng.random(n) < 0.03)
        state[left, index["champion"]] = -1
        for j, sg in enumerate(signals):
            lean = 0.35 * np.sign(truth["signals"].get(sg["id"], 0))
            p = SIGNAL_RATE[sg["id"]][s] * np.exp(lean * quality)
            sig[rng.random(n) < p, j] = 1
        spread = 0.45 + 0.05 * (s == 2)
        days[:, s] = np.maximum(1, np.round(truth["stage_days"][s] * np.exp(rng.normal(0, spread, n))))
        snaps.append((s, alive.copy(), state.copy(), sig.copy()))
        score = truth["stage_base"][s] + 0.35 * quality
        for it in items:
            up, down = truth["items"][it["id"]]
            col = state[:, index[it["id"]]]
            score = score + up * (col == 1) + down * (col == -1)
        for j, sg in enumerate(signals):
            score = score + truth["signals"].get(sg["id"], 0) * sig[:, j]
        alive &= rng.random(n) < sigmoid(score)
    return snaps, alive, days


def to_rows(tpl, snaps, won, days):
    """Flatten to arrays: deal number, stage, item states, signals, won, days left to close."""
    deal, stage, states, sigs, left = [], [], [], [], []
    for s, reached, st, sg in snaps:
        idx = np.flatnonzero(reached)
        deal.append(idx)
        stage.append(np.full(len(idx), s))
        states.append(st[idx])
        sigs.append(sg[idx])
        left.append(days[idx, s:].sum(axis=1))
    deal = np.concatenate(deal)
    order = np.lexsort((np.concatenate(stage), deal))
    return {
        "deal": deal[order], "group": deal[order], "stage": np.concatenate(stage)[order],
        "states": np.concatenate(states)[order], "signals": np.concatenate(sigs)[order],
        "won": won[deal][order].astype(int), "days_left": np.concatenate(left)[order],
    }


WORDS = {1: "Confirmed", 0: "Unknown", -1: "Missing"}


def write_history(tpl, rng, path):
    snaps, won, days = simulate(tpl, N_CLOSED, rng)
    rows = to_rows(tpl, snaps, won, days)
    created = np.sort(rng.integers(0, 900, N_CLOSED))  # deal number follows creation date
    start = AS_OF - timedelta(days=900 + 240)
    with path.open("w", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        w.writerow(["Deal ID", "Created", "Stage", "Won", "Days To Close"]
                   + [it["name"] for it in tpl["items"]] + [sg["name"] for sg in tpl["signals"]])
        for i in range(len(rows["deal"])):
            d = rows["deal"][i]
            w.writerow([f"SYN-{d:04d}", start + timedelta(days=int(created[d])),
                        tpl["stages"][rows["stage"][i]]["name"], rows["won"][i], int(rows["days_left"][i])]
                       + [WORDS[v] for v in rows["states"][i]] + list(rows["signals"][i]))
    return won.mean(), len(rows["deal"])


NAMES = {
    "generic": ["Alder Freight", "Birchline Foods", "Copperfield Labs", "Dunmore Energy", "Eastgate Health",
                "Fennel Retail", "Granite Mutual", "Harborview Hotels", "Inkwell Media", "Juniper Dental Group",
                "Kestrel Robotics", "Lakeshore Credit", "Marlowe Textiles", "Northfork Dairy", "Orchard Learning",
                "Pinecrest Senior Living", "Quarry Materials", "Redwing Outfitters", "Saltbox Homes", "Tidewater Marine",
                "Umber Coffee"],
    "mse_ae": ["Arbor Regional Bank", "Beacon Valley Health", "Cedar Ridge Utilities", "Delmar Components",
               "Evergreen County Schools", "Foxhall Insurance", "Glenrock Logistics", "Hollis Manufacturing",
               "Ironbridge Credit Union", "Jasper Medical Supply", "Kingsford Foods", "Larkspur Pharma Services",
               "Millbrook University", "Norwood Packaging", "Oakhurst Realty Trust", "Pemberton Aerospace Parts",
               "Quincy Water Authority", "Ridgeway Auto Group", "Summit Trail Apparel", "Thornton Legal Group",
               "Upland Agriculture"],
}

EVIDENCE = {1: "Buyer confirmed on a call", -1: "Buyer told us directly"}

CURATED = {
    "generic": [
        {"name": "Alder Freight", "stage": 4, "amount": 84000, "close": 24, "days": 9, "type": "New logo",
         "missing": [], "unknown": ["competition"], "signals": ["exec_joined", "redlines_back"],
         "notes": [("Chatter", "CFO joined the pricing call and confirmed the amount."),
                   ("Slack", "Redlines came back from their counsel, only two edits."),
                   ("Chatter", "Close plan agreed. Signature planned for the week of November 23.")]},
        {"name": "Birchline Foods", "stage": 3, "amount": 126000, "close": 38, "days": 11, "type": "New logo",
         "missing": [], "unknown": ["econ_buyer", "decision_process", "paper_process", "mutual_plan", "eb_commit"],
         "signals": [],
         "notes": [("Slack", "Great call today, they loved the POC results!"),
                   ("Chatter", "Champion says the VP will be fine with the price. Have not spoken to the VP yet."),
                   ("Chatter", "They are also evaluating Northbeam.")]},
        {"name": "Copperfield Labs", "stage": 2, "amount": 58000, "close": 45, "days": 66, "type": "New logo",
         "missing": ["timeline"], "unknown": ["econ_buyer", "metrics", "competition", "decision_criteria",
                                              "decision_process", "paper_process", "mutual_plan", "eb_commit"],
         "signals": ["close_pushed"],
         "notes": [("Chatter", "Close date slipped out again, now December."),
                   ("Slack", "No reply from our champion in two weeks."),
                   ("Slack", "Heard there is a spending freeze until next quarter.")]},
    ],
    "mse_ae": [
        {"name": "Arbor Regional Bank", "stage": 4, "amount": 78000, "close": 18, "days": 6, "type": "New logo",
         "missing": [], "unknown": ["competition"], "signals": ["exec_joined", "redlines_back"],
         "notes": [("Chatter", "CFO joined to hear how the CIO would use the research."),
                   ("Slack", "Redlines came back on the service agreement, two small edits."),
                   ("Chatter", "Close plan agreed with the CIO's deputy.")]},
        {"name": "Beacon Valley Health", "stage": 3, "amount": 112000, "close": 32, "days": 8, "type": "New logo",
         "missing": [], "unknown": ["econ_buyer", "decision_process", "paper_process", "mutual_plan", "eb_commit"],
         "signals": [],
         "notes": [("Slack", "Great meeting, the CISO loved the value session!"),
                   ("Chatter", "CISO says the CIO will approve it. Have not met the CIO yet."),
                   ("Chatter", "Also considering a boutique consulting firm.")]},
        {"name": "Cedar Ridge Utilities", "stage": 2, "amount": 54000, "close": 40, "days": 48, "type": "New logo",
         "missing": ["timeline"], "unknown": ["econ_buyer", "metrics", "competition", "decision_criteria",
                                              "decision_process", "paper_process", "mutual_plan", "eb_commit"],
         "signals": ["close_pushed"],
         "notes": [("Chatter", "They moved the value session back two weeks."),
                   ("Slack", "No response from the CIO since the first session."),
                   ("Slack", "Spending freeze on new subscriptions until January.")]},
    ],
}


def write_open(tpl, rng, path):
    truth = TRUTH[tpl["id"]]
    ids = [it["id"] for it in tpl["items"]]
    sig_ids = [x["id"] for x in tpl["signals"]]
    deals = []
    for c in CURATED[tpl["id"]]:
        states = {i: 0 if i in c["unknown"] else -1 if i in c["missing"] else 1 for i in ids}
        deals.append({
            "name": c["name"], "type": c["type"], "stage": c["stage"], "amount": c["amount"],
            "close": (AS_OF + timedelta(days=c["close"])).isoformat(), "days_in_stage": c["days"], "status": "Open",
            "states": states, "evidence": {i: EVIDENCE[v] for i, v in states.items() if v},
            "signals": c["signals"], "notes": [{"source": s, "text": t} for s, t in c["notes"]]})
    snaps, _, days = simulate(tpl, 4000, rng)
    names = NAMES[tpl["id"]][len(deals):]
    plan = [0, 0, 1, 1, 1, 1, 2, 2, 2, 3, 3, 4, 5, 1, 2, 3, 2, 1]
    for n, (name, s) in enumerate(zip(names, plan)):
        _, reached, st, sg = snaps[s]
        status = "Re-Engage" if n in (13, 14, 15) else "Omitted" if n in (16, 17) else "Open"
        pool = reached
        if status == "Re-Engage":  # stalled for a reason: budget freeze or a date that moved
            pool = reached & ((sg[:, sig_ids.index("budget_freeze")] == 1) | (sg[:, sig_ids.index("close_pushed")] == 1))
        elif status == "Omitted":  # nobody inside is arguing for it
            pool = reached & (st[:, ids.index("champion")] == -1)
        d = int(rng.choice(np.flatnonzero(pool)))
        remaining = days[d, s:].sum()
        median, spread = truth["amount"]
        states = {i: int(v) for i, v in zip(ids, st[d])}
        signals = [x["id"] for x, on in zip(tpl["signals"], sg[d]) if on]
        notes = [{"source": str(rng.choice(["Chatter", "Slack"])), "text": str(rng.choice(x["examples"]))}
                 for x in tpl["signals"] if x["id"] in signals]
        notes.append({"source": "Chatter", "text": str(rng.choice(tpl["filler_notes"]))})
        close = AS_OF + timedelta(days=int(max(5, remaining * rng.uniform(0.6, 1.3))))
        rng.random()  # unused draw: keeps the demo deals the same as before renewals were split out
        deals.append({
            "name": name, "type": "New logo",
            "stage": s, "amount": int(round(median * np.exp(rng.normal(0, spread)), -3)),
            "close": close.isoformat(), "days_in_stage": int(rng.integers(1, max(2, truth["stage_days"][s]))),
            "status": status, "states": states,
            "evidence": {i: EVIDENCE[v] for i, v in states.items() if v}, "signals": signals, "notes": notes})
    path.write_text(json.dumps({"as_of": AS_OF.isoformat(), "deals": deals}, indent=1), encoding="utf-8")
    return len(deals)


if __name__ == "__main__":
    DATA.mkdir(exist_ok=True)
    for seed, tid in enumerate(templates.available()):
        tpl = templates.load(tid)
        rng = np.random.default_rng(4100 + seed)
        rate, n = write_history(tpl, rng, DATA / f"{tid}_history.csv")
        k = write_open(tpl, np.random.default_rng(5200 + seed), DATA / f"{tid}_open.json")
        print(f"{tid}: {N_CLOSED} closed deals, {n} stage snapshots, {rate:.1%} won, {k} open deals")
