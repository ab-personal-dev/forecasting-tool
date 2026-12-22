"""Fit and test the win model from a history file.

  python model/fit.py                                  every model, synthetic history
  python model/fit.py --template generic --history my_deals.csv
  python model/fit.py --template generic_renewal --history my_renewals.csv

"Won" means won, renewed or bought, depending on the model. Expansion history holds only
customers who renewed, with an Account ID column linking expansions at the same customer.

Method
  Logistic regression on: stage, each item (confirmed / missing, versus unknown),
  and any note signals that survive screening.
  Expert estimates are Bayesian starting weights. History moves them.
  Confirming an item can never lower the odds, and a missing item can never raise them.
  Deals, not rows, are the unit for cross-validation, resampling and standard errors.
"""
import argparse
import csv
import json
import math
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).parent))
import templates

ROOT = templates.ROOT
# How firmly to hold the expert weights. 1 = as firmly as the expert stated.
# History may loosen that but never tighten it.
STRENGTHS = [0.125, 0.25, 0.5, 1]
DRAWS = 200
FALSE_ALARM_RATE = 0.10
SIGNAL_SPREAD = 0.7
VALUES = {"Confirmed": 1, "Unknown": 0, "Missing": -1, "": 0}


def logit(p):
    return math.log(p / (1 - p))


def sigmoid(v):
    return 1 / (1 + np.exp(-np.clip(v, -30, 30)))


# ---------- data ----------
def read_history(tpl, path):
    stage_no = {s["name"]: k for k, s in enumerate(tpl["stages"])}
    with open(path, newline="", encoding="utf-8-sig") as f:
        rows = list(csv.DictReader(f))
    if not rows:
        raise SystemExit(f"{path} has no rows.")
    needed = ["Deal ID", "Created", "Stage", "Won"] + [i["name"] for i in tpl["items"]]
    absent = [c for c in needed if c not in rows[0]]
    if absent:
        raise SystemExit(f"{path} is missing columns: {', '.join(absent)}")
    bad = sorted({r["Stage"] for r in rows} - set(stage_no))
    if bad:
        raise SystemExit(f"Stages not in the template: {', '.join(bad)}")
    rows.sort(key=lambda r: (r["Created"], r["Deal ID"], stage_no[r["Stage"]]))
    codes = {}
    deal = np.array([codes.setdefault(r["Deal ID"], len(codes)) for r in rows])
    # Rows that belong together when resampling: one deal, or one customer with several expansions.
    accounts = {}
    group = np.array([accounts.setdefault(r.get("Account ID") or r["Deal ID"], len(accounts)) for r in rows])
    won = np.array([int(r["Won"]) for r in rows])
    if won.min() == won.max():
        raise SystemExit("History needs both won and lost deals.")
    return {
        "deal": deal, "group": group, "won": won, "stage": np.array([stage_no[r["Stage"]] for r in rows]),
        "states": np.array([[VALUES[r[i["name"]]] for i in tpl["items"]] for r in rows]),
        "signals": np.array([[int(r.get(s["name"]) or 0) for s in tpl["signals"]] for r in rows]),
        "days_left": np.array([float(r.get("Days To Close") or "nan") for r in rows]),
    }


def subset(h, mask):
    return {k: v[mask] for k, v in h.items()}


def design(tpl, h, signal_idx):
    n_stage = len(tpl["stages"])
    return np.column_stack([
        np.eye(n_stage)[h["stage"]], (h["states"] == 1).astype(float), (h["states"] == -1).astype(float),
        h["signals"][:, signal_idx].astype(float)])


def facts(tpl):
    """Known facts, such as "this is a new department". Always in the model, never screened."""
    return [j for j, s in enumerate(tpl["signals"]) if s.get("fact")]


# ---------- expert starting weights ----------
def read_expert(tpl, path):
    """Turn 'a 25% deal becomes X%' answers into log-odds weights and spreads.
    The starting chance (25% here, 80% for renewals) is the template's "reference"."""
    with open(path, newline="", encoding="utf-8-sig") as f:
        table = {(r["item"], r["state"]): [float(r[c]) / 100 for c in ("low", "likely", "high")]
                 for r in csv.DictReader(f)}
    mean, sd = [], []
    for state in ("confirmed", "missing"):
        for it in tpl["items"]:
            low, likely, high = table[(it["id"], state)]
            if not 0 < low < likely < high < 1:
                raise SystemExit(f"Expert estimate for {it['id']} {state} must satisfy low < likely < high.")
            mean.append(logit(likely) - logit(tpl["reference"]))
            # People give ranges that are too narrow, so low-high is read as a 50% range.
            # Read as 80%, the model's own ranges were overconfident (see validate.py).
            sd.append((logit(high) - logit(low)) / 1.349)
    return np.array(mean), np.array(sd)


def prior_for(tpl, y, stage, expert, n_signals, strength):
    n_stage = len(tpl["stages"])
    mean = np.concatenate([np.full(n_stage, -1.5), expert[0], np.zeros(n_signals)])
    precision = np.concatenate([np.full(n_stage, 1 / 3.0 ** 2), strength / expert[1] ** 2,
                                np.full(n_signals, 1 / SIGNAL_SPREAD ** 2)])
    return mean, precision


# ---------- fitting ----------
def fit_free(X, y, mean, precision, weight=None, start=None, tol=1e-8):
    w = mean.copy() if start is None else start.copy()
    weight = np.ones(len(y)) if weight is None else weight

    def loss(v):
        z = X @ v
        return (weight * (np.logaddexp(0, z) - y * z)).sum() + 0.5 * (precision * (v - mean) ** 2).sum()

    current = loss(w)
    for _ in range(60):
        p = sigmoid(X @ w)
        grad = X.T @ (weight * (p - y)) + precision * (w - mean)
        hess = (X * (weight * p * (1 - p))[:, None]).T @ X + np.diag(precision)
        step = np.linalg.solve(hess, grad)
        size = 1.0
        while loss(w - size * step) > current + 1e-10 and size > 1e-6:
            size /= 2
        w = w - size * step
        current = loss(w)
        if np.abs(size * step).max() < tol:
            break
    return w


def fit(X, y, mean, precision, signs=None, **kw):
    """Fit, keeping confirmed weights at or above 0 and missing weights at or below 0.

    Playbook assumption: verifying an item never lowers the odds. With limited
    history, noise can suggest otherwise. Such weights are held at 0 and the rest refit.
    """
    w = fit_free(X, y, mean, precision, **kw)
    if signs is None:
        return w
    held = np.zeros(len(w), dtype=bool)
    while True:
        wrong = (w * signs < -1e-9) & ~held
        if not wrong.any():
            return w
        held |= wrong
        free = ~held
        w = np.zeros(len(mean))
        sub = {**kw, "start": kw["start"][free] if kw.get("start") is not None else None}
        w[free] = fit_free(X[:, free], y, mean[free], precision[free], **sub)


def sign_rule(tpl, n_signals):
    k = len(tpl["items"])
    return np.concatenate([np.zeros(len(tpl["stages"])), np.ones(k), -np.ones(k), np.zeros(n_signals)])


def log_loss(p, y):
    p = np.clip(p, 1e-9, 1 - 1e-9)
    return -(y * np.log(p) + (1 - y) * np.log(1 - p)).mean()


def choose_strength(tpl, X, h, expert, n_signals, rng, folds=5):
    groups = np.unique(h["group"])
    fold_of = dict(zip(groups, rng.permutation(len(groups)) % folds))
    fold = np.array([fold_of[g] for g in h["group"]])
    signs = sign_rule(tpl, n_signals)
    scores = []
    for strength in STRENGTHS:
        mean, prec = prior_for(tpl, h["won"], h["stage"], expert, n_signals, strength)
        out = np.zeros(len(h["won"]))
        for k in range(folds):
            tr = fold != k
            out[~tr] = sigmoid(X[~tr] @ fit(X[tr], h["won"][tr], mean, prec, signs, tol=1e-5))
        scores.append(log_loss(out, h["won"]))
    return STRENGTHS[int(np.argmin(scores))], scores


def resample_weights(X, h, mean, prec, signs, start, rng, draws=DRAWS):
    """Refit on resampled whole deals. The starting weights are jittered by their
    own spread too, so the range reflects doubt in the expert as well as the data."""
    _, code = np.unique(h["group"], return_inverse=True)
    n = code.max() + 1
    out = []
    for _ in range(draws):
        counts = np.bincount(rng.integers(0, n, n), minlength=n)
        jitter = mean + rng.normal(size=len(mean)) / np.sqrt(prec)
        out.append(fit(X, h["won"], jitter, prec, signs, weight=counts[code].astype(float), start=start, tol=1e-4))
    return np.array(out)


# ---------- note signals ----------
def screen_signals(tpl, h, expert):
    """Test every candidate signal after accounting for stage and items.
    Standard errors are clustered by deal. Benjamini-Hochberg limits false alarms."""
    k = len(tpl["signals"])
    X = design(tpl, h, list(range(k)))
    mean, prec = prior_for(tpl, h["won"], h["stage"], expert, k, 1.0)
    prec[-k:] = 1e-4  # leave signals essentially unrestricted for the test
    w = fit(X, h["won"], mean, prec)
    p = sigmoid(X @ w)
    bread = np.linalg.inv((X * (p * (1 - p))[:, None]).T @ X + np.diag(prec))
    _, code = np.unique(h["group"], return_inverse=True)
    by_deal = np.zeros((code.max() + 1, X.shape[1]))
    np.add.at(by_deal, code, X * (h["won"] - p)[:, None])
    se = np.sqrt(np.diag(bread @ (by_deal.T @ by_deal) @ bread))[-k:]
    est = w[-k:]
    pval = np.array([math.erfc(abs(z) / math.sqrt(2)) for z in est / se])
    known = facts(tpl)
    order = np.array([j for j in np.argsort(pval) if j not in known])
    passed = pval[order] <= FALSE_ALARM_RATE * np.arange(1, len(order) + 1) / len(order)
    last = np.flatnonzero(passed).max() + 1 if passed.any() else 0
    keep = sorted([int(i) for i in order[:last]] + known)
    report = []
    for j, s in enumerate(tpl["signals"]):
        on = h["signals"][:, j] == 1
        report.append({
            "id": s["id"], "fact": j in known, "kept": j in keep, "weight": float(est[j]), "se": float(se[j]), "p": float(pval[j]),
            "rows_with": int(on.sum()), "deals_with": int(len(np.unique(h["deal"][on]))),
            "win_with": float(h["won"][on].mean()) if on.any() else None,
            "win_without": float(h["won"][~on].mean())})
    return keep, report


# ---------- lookups shown in the trail ----------
def history_tables(tpl, h):
    n_stage, n_item = len(tpl["stages"]), len(tpl["items"])
    counts = [[[[int(((h["stage"] == s) & (h["states"][:, i] == v)).sum()),
                 int(h["won"][(h["stage"] == s) & (h["states"][:, i] == v)].sum())] for v in (1, 0, -1)]
               for i in range(n_item)] for s in range(n_stage)]
    # Chance an open item is confirmed by the next stage. Deals lost first count as "no".
    nxt = np.full(len(h["deal"]), -1)
    same = h["deal"][1:] == h["deal"][:-1]
    nxt[:-1][same] = np.flatnonzero(same) + 1
    chance = np.zeros((n_stage, n_item, 2))
    for i in range(n_item):
        for v, slot in ((0, 0), (-1, 1)):
            open_ = (h["states"][:, i] == v) & (h["stage"] < n_stage - 1)
            hit = np.zeros(len(open_), dtype=bool)
            has = open_ & (nxt >= 0)
            hit[has] = h["states"][nxt[has], i] == 1
            pooled = (hit[open_].sum() + 1) / (open_.sum() + 5)
            for s in range(n_stage):
                m = open_ & (h["stage"] == s)
                chance[s, i, slot] = (hit[m].sum() + 10 * pooled) / (m.sum() + 10)
    days = []
    for s in range(n_stage):
        d = h["days_left"][(h["stage"] == s) & (h["won"] == 1)]
        d = d[~np.isnan(d)]
        days.append([round(float(q), 1) for q in np.quantile(d, np.linspace(0, 1, 51))] if len(d) else [])
    return counts, chance.round(4).tolist(), days


# ---------- accuracy ----------
def cluster_gap(sq_a, sq_b, deal, rng, draws=1000):
    """80% range for the difference in average squared error, resampling whole deals."""
    _, code = np.unique(deal, return_inverse=True)
    diff = np.bincount(code, sq_a - sq_b)
    size = np.bincount(code)
    pick = rng.integers(0, len(size), (draws, len(size)))
    gaps = diff[pick].sum(axis=1) / size[pick].sum(axis=1)
    return [float(q) for q in np.quantile(gaps, [0.1, 0.9])]


def rank_score(p, y):
    """Chance a random won row is scored above a random lost row."""
    pos, neg = p[y == 1], p[y == 0]
    return float((pos[:, None] > neg).mean() + 0.5 * (pos[:, None] == neg).mean())


def calibration(p, y, bins=6):
    out = []
    for idx in np.array_split(np.argsort(p, kind="stable"), bins):
        n, won = len(idx), int(y[idx].sum())
        rate, z = won / n, 1.2816
        mid = (rate + z * z / (2 * n)) / (1 + z * z / n)
        half = z * math.sqrt(rate * (1 - rate) / n + z * z / (4 * n * n)) / (1 + z * z / n)
        out.append({"predicted": float(p[idx].mean()), "actual": rate, "n": n,
                    "low": max(0, mid - half), "high": min(1, mid + half)})
    return out


def source_test(tpl, tr, te, m, expert, p_full, rng):
    """How much worse the forecast gets when everything from one Salesforce source is hidden."""
    y, out = te["won"], []
    full = (p_full - y) ** 2
    by_source = {}
    for i, it in enumerate(tpl["items"]):
        if "source" in it:
            by_source.setdefault(it["source"], ([], []))[0].append(i)
    if not by_source:
        return []
    notes = [j for j in m["keep"] if j not in facts(tpl)]
    if notes:
        by_source["Chatter and Slack notes"] = ([], notes)
    for name, (items, signals) in by_source.items():
        def hide(h):
            states, sig = h["states"].copy(), h["signals"].copy()
            states[:, items], sig[:, signals] = 0, 0
            return {**h, "states": states, "signals": sig}
        a, b = hide(tr), hide(te)
        w = fit(design(tpl, a, m["keep"]), a["won"], m["mean"], m["prec"], sign_rule(tpl, len(m["keep"])))
        worse = (sigmoid(design(tpl, b, m["keep"]) @ w) - y) ** 2
        low, high = cluster_gap(worse, full, te["group"], rng)
        out.append({"source": name, "fields": [tpl["items"][i]["name"] for i in items] + [tpl["signals"][j]["name"] for j in signals],
                    "increase": float((worse.mean() - full.mean()) / full.mean()), "low": low / float(full.mean()), "high": high / float(full.mean())})
    return sorted(out, key=lambda x: -x["increase"])


def outcome_table(tpl, path):
    """Renewals only: what happened to customers, by the two key indicators at Value & Expansion."""
    with open(path, newline="", encoding="utf-8-sig") as f:
        rows = [r for r in csv.DictReader(f) if r["Stage"] == tpl["stages"][1]["name"]]
    if not rows or "Added Products" not in rows[0]:
        return None
    name = {i["id"]: i["name"] for i in tpl["items"]}
    contact, value = name["eb_contact"], name["value_restated"]
    groups = [("Contact and value both confirmed", lambda r: r[contact] == "Confirmed" and r[value] == "Confirmed"),
              ("Contact only", lambda r: r[contact] == "Confirmed" and r[value] != "Confirmed"),
              ("No contact yet", lambda r: r[contact] in ("Unknown", "")),
              ("Buyer left or not replying", lambda r: r[contact] == "Missing")]
    out = []
    for label, test in groups:
        g = [r for r in rows if test(r)]
        added = [int(r["Added Products"]) or int(r["Added Department"]) for r in g]
        out.append({"group": label, "n": len(g), "renewed": sum(int(r["Won"]) for r in g), "expanded": sum(map(bool, added)),
                    "products": sum(int(r["Added Products"]) for r in g), "department": sum(int(r["Added Department"]) for r in g)})
    return out


def train(tpl, h, expert, rng, draws=DRAWS):
    keep, report = screen_signals(tpl, h, expert)
    X = design(tpl, h, keep)
    strength, cv = choose_strength(tpl, X, h, expert, len(keep), rng)
    mean, prec = prior_for(tpl, h["won"], h["stage"], expert, len(keep), strength)
    signs = sign_rule(tpl, len(keep))
    w = fit(X, h["won"], mean, prec, signs)
    boot = resample_weights(X, h, mean, prec, signs, w, rng, draws) if draws else None
    return {"keep": keep, "signal_report": report, "strength": strength, "cv": cv, "w": w, "boot": boot,
            "mean": mean, "prec": prec}


def run(template_id, history_path, synthetic):
    tpl = templates.load(template_id)
    rng = np.random.default_rng(77)
    h = read_history(tpl, history_path)
    expert = read_expert(tpl, ROOT / "model" / f"expert_weights_{template_id}.csv")
    cut = int(round((h["group"].max() + 1) * 0.75))
    tr, te = subset(h, h["group"] < cut), subset(h, h["group"] >= cut)
    n_train, n_test = len(np.unique(tr["deal"])), len(np.unique(te["deal"]))
    m = train(tpl, tr, expert, rng)

    y, stage = te["won"], te["stage"]
    p_model = sigmoid(design(tpl, te, m["keep"]) @ m["w"])
    stage_rate = np.array([(tr["won"][tr["stage"] == s].sum() + 0.5) / ((tr["stage"] == s).sum() + 1)
                           for s in range(len(tpl["stages"]))])
    p_stage = stage_rate[stage]
    # Expert only: item weights fixed at the expert's answers, only stage levels learned.
    X0 = design(tpl, tr, [])
    mean0, prec0 = prior_for(tpl, tr["won"], tr["stage"], expert, 0, 1e6)
    p_expert = sigmoid(design(tpl, te, []) @ fit(X0, tr["won"], mean0, prec0))
    sq = {k: (p - y) ** 2 for k, p in (("model", p_model), ("stage", p_stage), ("expert", p_expert))}

    ids = [i["id"] for i in tpl["items"]]
    bant = [ids.index(i) for i in ("budget", "authority", "need", "timeline")] if "budget" in ids else []
    at_q = tr["stage"] == 1
    full = (tr["states"][:, bant] == 1).all(axis=1) if bant else np.zeros(len(at_q), bool)
    counts, chance, days = history_tables(tpl, tr)
    result = {
        "synthetic": synthetic, "keep": [tpl["signals"][j]["id"] for j in m["keep"]],
        "weights": m["w"].tolist(), "draws": m["boot"].round(4).tolist(),
        "expert": expert[0].tolist(), "expert_sd": expert[1].tolist(), "strength": m["strength"],
        "stage_rate": stage_rate.tolist(), "counts": counts, "next_chance": chance, "days_left": days,
        "signal_report": m["signal_report"],
        "sources": source_test(tpl, tr, te, m, expert, p_model, rng), "outcomes": outcome_table(tpl, history_path),
        "bant_rule": {"full": [int((at_q & full).sum()), int(tr["won"][at_q & full].sum())],
                      "partial": [int((at_q & ~full).sum()), int(tr["won"][at_q & ~full].sum())]},
        "training": {"deals": n_train, "rows": len(tr["won"]), "won": int(len(np.unique(tr["deal"][tr["won"] == 1])))},
        "test": {
            "deals": n_test, "rows": len(y), "won": int(len(np.unique(te["deal"][y == 1]))),
            "error": {k: float(v.mean()) for k, v in sq.items()},
            "gap_vs_stage": cluster_gap(sq["model"], sq["stage"], te["group"], rng),
            "gap_vs_expert": cluster_gap(sq["model"], sq["expert"], te["group"], rng),
            "rank": {"model": rank_score(p_model, y), "stage": rank_score(p_stage, y), "expert": rank_score(p_expert, y)},
            "calibration": calibration(p_model, y),
            "by_stage": [{"n": int((stage == s).sum()),
                          "model": float(sq["model"][stage == s].mean()) if (stage == s).any() else None,
                          "stage": float(sq["stage"][stage == s].mean()) if (stage == s).any() else None}
                         for s in range(len(tpl["stages"]))]},
    }
    # Cases for the check that the dashboard scores exactly as Python does.
    pick = rng.choice(len(y), min(50, len(y)), replace=False)
    result["parity"] = [{"stage": int(stage[i]), "states": te["states"][i].tolist(),
                         "signals": te["signals"][i].tolist(), "p": float(p_model[i])} for i in pick]
    (ROOT / "data" / f"{template_id}_model.json").write_text(json.dumps(result), encoding="utf-8")
    e, g = result["test"]["error"], result["test"]["gap_vs_stage"]
    print(f"{template_id}: strength {m['strength']}, signals kept: {', '.join(result['keep']) or 'none'}")
    print(f"  error on {result['test']['deals']} unseen deals: model {e['model']:.4f}, stage only {e['stage']:.4f}, "
          f"expert only {e['expert']:.4f}; gap vs stage 80% range {g[0]:.4f} to {g[1]:.4f}")
    print(f"  ranking: {result['test']['rank']}")
    for x in result["sources"]:
        print(f"  without {x['source']}: prediction error {x['increase']:+.1%} ({x['low']:+.1%} to {x['high']:+.1%})")
    return tpl, result


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--template", choices=templates.models())
    ap.add_argument("--history", help="your own history CSV (needs --template)")
    a = ap.parse_args()
    if a.history and not a.template:
        ap.error("--history needs --template")
    for tid in [a.template] if a.template else templates.models():
        run(tid, a.history or ROOT / "data" / f"{tid}_history.csv", synthetic=not a.history)
