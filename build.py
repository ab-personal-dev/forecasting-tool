"""Combine templates, models, demo deals and code into one offline file: dist/forecast.html"""
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT / "model"))
import templates


def read(name):
    return json.loads((ROOT / "data" / name).read_text(encoding="utf-8"))


def bundle(model_id):
    model = read(f"{model_id}_model.json")
    model.pop("parity")
    # The 100-repeat check describes the synthetic setup, so it is left out for real history.
    check = read(f"{model_id}_validation.json") if model["synthetic"] else None
    return {"tpl": templates.load(model_id), "model": model, "check": check}


payload = {}
for tid in templates.available():
    payload[tid] = {"new": {**bundle(tid), "open": read(f"{tid}_open.json")},
                    "renewal": {**bundle(f"{tid}_renewal"), "open": read(f"{tid}_renewal_open.json")},
                    "expansion": bundle(f"{tid}_expansion")}
page = (ROOT / "app" / "template.html").read_text(encoding="utf-8")
data = json.dumps(payload, separators=(",", ":")).replace("<", "\\u003c")
for mark, text in (("/*ENGINE*/", (ROOT / "app" / "engine.js").read_text(encoding="utf-8")),
                   ("/*PAGE*/", (ROOT / "app" / "page.js").read_text(encoding="utf-8")),
                   ("/*DATA*/", f"const DATA = {data};")):
    assert page.count(mark) == 1, mark
    page = page.replace(mark, text)
out = ROOT / "dist" / "forecast.html"
out.parent.mkdir(exist_ok=True)
out.write_text(page, encoding="utf-8")
print(f"{out} ({out.stat().st_size / 1024:.0f} KB)")
