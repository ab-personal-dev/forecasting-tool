"""Load a template. A template can extend another one and override parts of it."""
import copy
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def load(template_id):
    raw = json.loads((ROOT / "templates" / f"{template_id}.json").read_text(encoding="utf-8"))
    base_id = raw.pop("extends", None)
    if not base_id:
        return with_stages(raw)
    merged = copy.deepcopy(load(base_id))
    for key, value in raw.items():
        if key in ("stages", "items", "signals") and isinstance(value, dict):
            known = {entry["id"]: entry for entry in merged[key]}
            for entry_id, changes in value.items():
                known[entry_id].update(changes)  # KeyError means a typo in the template
        else:
            merged[key] = value
    return with_stages(merged)


def with_stages(tpl):
    """An expansion moves through the stages of the renewal it belongs to."""
    if "stages_from" in tpl:
        tpl["stages"] = load(tpl["stages_from"])["stages"]
    return tpl


def available():
    """Templates shown in the page's picker."""
    return ["generic", "mse_ae"]


def models():
    """Every fitted model: new business, renewals and expansions for each template."""
    return [t + kind for t in available() for kind in ("", "_renewal", "_expansion")]
