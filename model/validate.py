"""Does the method work? Repeat it on 100 fresh synthetic datasets with known answers.

  python model/validate.py                        every model
  python model/validate.py generic mse_ae         only these

"True" weights come from fitting 60,000 simulated deals with almost no starting
weights. That is what the model is trying to recover.
"""
import json
import os
import sys
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

for name in ("OPENBLAS_NUM_THREADS", "OMP_NUM_THREADS", "MKL_NUM_THREADS"):
    os.environ.setdefault(name, "1")  # one thread per worker process

import numpy as np

sys.path.insert(0, str(Path(__file__).parent))
import fit as F
import generate as G
import generate_renewals as R
import templates

REPEATS = 100
DRAWS = 80
SIZES = [800, 2400]  # closed deals of history. Three quarters train, the newest quarter tests


def make_rows(tid, size, rng):
    if tid in G.TRUTH:
        tpl = templates.load(tid)
        return G.to_rows(tpl, *G.simulate(tpl, size, rng))
    return R.rows_for(tid, size, rng)


def one_batch(job):
    """Run some of the repeats for one template. Each batch has its own random stream."""
    tid, repeats, seed, true_items, size = job
    tpl = templates.load(tid)
    rng = np.random.default_rng(seed)
    expert = F.read_expert(tpl, F.ROOT / "model" / f"expert_weights_{tid}.csv")
    n_item, n_stage = len(tpl["items"]), len(tpl["stages"])
    items = slice(n_stage, n_stage + 2 * n_item)
    out = []
    for _ in range(repeats):
        h = make_rows(tid, size, rng)
        tr, te = F.subset(h, h["group"] < size * 3 // 4), F.subset(h, h["group"] >= size * 3 // 4)
        m = F.train(tpl, tr, expert, rng, draws=DRAWS)
        lo, hi = np.quantile(m["boot"][:, items], [0.1, 0.9], axis=0)
        y, st = te["won"], tr["stage"]
        p = F.sigmoid(F.design(tpl, te, m["keep"]) @ m["w"])
        rate = np.array([(tr["won"][st == s].sum() + .5) / ((st == s).sum() + 1) for s in range(n_stage)])
        mean0, prec0 = F.prior_for(tpl, tr["won"], st, expert, 0, 1e6)
        pe = F.sigmoid(F.design(tpl, te, []) @ F.fit(F.design(tpl, tr, []), tr["won"], mean0, prec0))
        err = ((p - y) ** 2).mean()
        out.append(((lo <= true_items) & (true_items <= hi), m["w"][items], m["keep"],
                    err - ((rate[te["stage"]] - y) ** 2).mean(), err - ((pe - y) ** 2).mean()))
    return out


def true_weights(tid):
    tpl = templates.load(tid)
    big = make_rows(tid, 60000, np.random.default_rng(9))
    X = F.design(tpl, big, list(range(len(tpl["signals"]))))
    return F.fit(X, big["won"], np.zeros(X.shape[1]), np.full(X.shape[1], 1e-4))


def main():
    workers = max(1, min(8, (os.cpu_count() or 2) - 2))
    with ProcessPoolExecutor(workers) as pool:
        ids = sys.argv[1:] or templates.models()
        refs = dict(zip(ids, pool.map(true_weights, ids)))
        jobs = []
        for t, tid in enumerate(ids):
            n_stage, n_item = len(templates.load(tid)["stages"]), len(templates.load(tid)["items"])
            jobs += [(tid, 5, 10000 * (t + 1) + 1000 * k + b, refs[tid][n_stage:n_stage + 2 * n_item], size)
                     for k, size in enumerate(SIZES) for b in range(REPEATS // 5)]
        jobs.sort(key=lambda j: -j[4])  # long jobs first keeps every core busy
        batches = list(pool.map(one_batch, jobs))
    for tid in ids:
        by_size = {size: summarize(tid, refs[tid], [r for j, b in zip(jobs, batches) if j[0] == tid and j[4] == size for r in b])
                   for size in SIZES}
        out = by_size[SIZES[-1]]
        out["by_size"] = [{"deals": z, **{k: o[k] for k in ("coverage", "beats_stage", "beats_expert", "real_kept", "false_kept")}}
                          for z, o in by_size.items()]
        (F.ROOT / "data" / f"{tid}_validation.json").write_text(json.dumps(out, indent=1), encoding="utf-8")
        for z in out["by_size"]:
            print(tid, {k: round(v, 3) for k, v in z.items()})
        print("  lowest coverage", out["lowest_coverage"][:2], "weight error", out["weight_error"])
        for x in out["most_wrong_expert"]:
            print(f"  {x['name']}: expert {x['expert']:+.2f} -> fitted {x['fitted']:+.2f} (true {x['true']:+.2f})")


def summarize(tid, ref, runs):
    tpl = templates.load(tid)
    expert = F.read_expert(tpl, F.ROOT / "model" / f"expert_weights_{tid}.csv")
    real = {**G.TRUTH, **R.TRUTH}[tid]["signals"]
    known = F.facts(tpl)
    n_item, n_sig, n_stage = len(tpl["items"]), len(tpl["signals"]), len(tpl["stages"])
    true_items = ref[n_stage:n_stage + 2 * n_item]
    inside, est, kept_sets, gap_stage, gap_expert = map(list, zip(*runs))
    kept = np.zeros(n_sig)
    for k in kept_sets:
        kept[k] += 1
    est, inside = np.array(est), np.array(inside)
    err_fit = np.abs(est - true_items).mean()
    err_expert = np.abs(expert[0] - true_items).mean()
    names = [f"{i['id']} {s}" for s in ("confirmed", "missing") for i in tpl["items"]]
    off = np.argsort(-np.abs(expert[0] - true_items))[:4]
    out = {
        "repeats": REPEATS, "coverage": float(inside.mean()),
        "lowest_coverage": [[names[i], float(inside[:, i].mean())] for i in np.argsort(inside.mean(axis=0))[:4]],
        "weight_error": {"expert": float(err_expert), "fitted": float(err_fit)},
        "beats_stage": float((np.array(gap_stage) < 0).mean()), "beats_expert": float((np.array(gap_expert) < 0).mean()),
        "avg_gap_stage": float(np.mean(gap_stage)), "avg_gap_expert": float(np.mean(gap_expert)),
        "true_weights": true_items.tolist(), "true_signals": ref[-n_sig:].tolist(),
        "most_wrong_expert": [{"name": names[i], "true": float(true_items[i]), "expert": float(expert[0][i]),
                               "fitted": float(est[:, i].mean())} for i in off],
        "signals": [{"id": s["id"], "real": s["id"] in real, "kept": float(kept[j] / REPEATS)}
                    for j, s in enumerate(tpl["signals"]) if j not in known]}
    out["real_kept"] = float(np.mean([s["kept"] for s in out["signals"] if s["real"]]))
    out["false_kept"] = float(np.mean([s["kept"] for s in out["signals"] if not s["real"]]))
    return out


if __name__ == "__main__":
    main()
