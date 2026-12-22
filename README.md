# Deal forecast

Scores new business deals and renewals from BANT and MEDDPICC evidence, shows where each number came from, and lists what to verify next.

**All included deals and customers are synthetic.** They show the method works, not that these odds hold at a real company.

## Open it

Double-click `dist/forecast.html`. It works offline and uploads nothing. Pick a template at the top:

- **Generic B2B template:** the starting point for any sales team.
- **Midsize enterprise AE:** the same stage map, worded for selling research and advisory subscriptions to C-level leaders.

Tabs: **Forecast** (new business this quarter), **New Business Deals**, **Renewals**, **Stage map** and **Prediction Analytics**. The last two have a switch for new business, renewals and expansion.

## Three-minute demo (midsize enterprise AE template)

1. **Forecast.** "It expects $393K this quarter, most likely between $298K and $493K." Point out a ≠ row, where the written playbook and the model disagree.
2. **Open Beacon Valley Health.** It is at 62%, and the notes sound great. The economic buyer has never been contacted.
3. **Set Economic buyer to Confirmed.** It rises to 77%. **Set it to Missing.** It falls to 35%. "That one conversation matters more than the good mood in the notes."
4. **Select + beside Economic buyer.** Show the deal history, the expert's guess, the learned effect, and this deal's math.
5. **Prediction Analytics.** "It beats a stage-only forecast on deals it never saw. With 800 closed deals it only ties a good expert. With 2,400 it pulls ahead."

Select **Reset** before moving on. Do not select **Save** during a demo, or the starting numbers will change.

## Renewals add-on (one more minute)

1. **Renewals.** Soonest first, with what you expect to keep and to add over the next 90 days.
2. **Open Bayline Health Network.** It shows 88%, and the champion calls it "a formality". But nobody has heard from the economic buyer, and a new CIO is starting.
3. **Accept the "New CIO" note.** It falls to 82%. **Set Economic buyer contact to Missing.** It falls to 67%.
4. **Set Value restated by the economic buyer to Confirmed.** It rises to 93%. "So the next step is a conversation about value, not a quote." Then select **Reset**.
5. **Scroll to Expansion.** The human resources expansion has its own buyer and its own BANT.

## Save changes

Change any item, stage, note or expansion on a deal or renewal, then select **Save**. The bar at the top shows what is unsaved, and **Reset** goes back to the last save.

- **Log:** each save records the time, every item changed (from and to), and the odds before and after. See **Save history** on the record, or **Save log** at the top of the page for all of them, with a CSV download.
- **Where it is kept:** in this browser on this computer only. It is not written to Salesforce or to a file, and clearing browser data deletes it. Download the log to keep or share it.
- **Start over:** open **Save log** and choose **Go back to the original demo data**. This also removes saved imported records for that template. The log is kept.

## Put in your own judgment

Edit the six `model/expert_weights_*.csv` files: new business, renewal and expansion for each template. For each item, answer: "A deal has a 25% chance. Only this item changes. What is the new chance?" For renewals, start from 80% instead of 25%. Give a low, likely and high answer. **The current values are placeholders.** Then rebuild.

## Rebuild

Needs Python with numpy. The tests need Node.

```
python model/generate.py            # synthetic new business deals
python model/generate_renewals.py   # synthetic renewals and expansions
python model/fit.py                 # fit and test all six models
python model/validate.py            # repeat the test 100 times at two history sizes, about 7 minutes
python build.py              # writes dist/forecast.html
node --test tests/engine.test.js
```

## Use another company's Salesforce

1. **Open deals:** use Load Salesforce CSV. Columns and stages are matched on screen. On the Renewals tab the same button loads renewals. Expansions are then added by hand on each renewal.
2. **Stages, items and field names:** edit `templates/generic.json`, `generic_renewal.json` and `generic_expansion.json`, or copy the three `mse_ae` files to override only what differs. A new template also needs its own expert files and an entry in `available()` in `model/templates.py`.
3. **Real history:** `python model/fit.py --template generic --history my_deals.csv`, then `python build.py`. The file needs won and lost deals, with one row per deal per stage reached, showing only what was known at that time. `data/generic_history.csv` shows the format. For renewals use `--template generic_renewal`, and for expansions `--template generic_expansion`. Leave out `--history` for synthetic data, or the page will present it as real.

## Files

| Path | What it does |
|---|---|
| `templates/` | Stages, items, questions, categories, note phrases |
| `model/` | Synthetic deals, fitting, repeat testing, expert estimates |
| `app/` | Scoring engine and page |
| `docs/designs/` | Design and statistics decisions |
