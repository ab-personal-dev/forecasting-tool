# Design: MEDDPICC win-probability tool

Date: 2026-12-21
Status: APPROVED (built 2026-12-21, renewals added 2026-12-22)

## Problem Statement

Sales teams track BANT and MEDDPICC, but forecasts often rest on stage alone. This tool maps each item to the pipeline stage where it should be confirmed, then uses that evidence to estimate the chance a deal closes.

The tool takes one Salesforce opportunity export and returns:

1. A table of qualification items, each with its effect on this deal's odds.
2. A trail showing how each number was reached.
3. A total probability of closing, with a range.
4. The top five things to verify next, and with whom.

**Key terms.** BANT is Budget, Authority, Need, Timeline. MEDDPICC is Metrics, Economic Buyer, Decision Criteria, Decision Process, Paper Process, Identified Pain, Champion, Competition.

## What Makes This Cool

A user can change "Economic Buyer" from unknown to confirmed and watch the odds and the top five move. They can then click the number and see where it came from: the expert's starting guess, what the deal history said, and the weight that resulted.

## Constraints

- Opens offline as one HTML file, with no login or hosting.
- Two templates side by side: a generic one for any sales team, and one for a midsize enterprise account executive selling research and advisory subscriptions.
- No real deal data. All deals are synthetic, and the tool says so on screen.
- The first screen must make sense to a sales leader without statistics vocabulary.

## Premises (agreed)

1. The model learns from both won and lost deals.
2. Item percentages are never added together. One model weighs all items at once.
3. Expert judgment sets the starting weights, and deal history updates them.
4. Unknown is different from confirmed missing. Items are judged as of the deal's stage at the time. Results are associations, not proof of cause.

## Approaches Considered

- **Workbook:** rejected. Fast, but easier to break.
- **Live Salesforce app:** left for later. It needs access to a live org.
- **One-page tool with a model script:** chosen.

## Recommended Approach

### Flow

```mermaid
flowchart LR
  A[Salesforce opportunity CSV] --> B[Map columns to 14 items]
  B --> C[Checklist: confirmed / unknown / missing]
  C --> D[Scoring model]
  H[Won and lost deal history] --> F[Fit and test model]
  E[Expert starting weights] --> F
  F --> D
  D --> G1[Total probability and range]
  D --> G2[Item effects and trail]
  D --> G3[Top five to verify]
```

### Stage map

Opportunity stage alone is a loose predictor. MEDDPICC letters are not collected in order, each tends to be confirmed at a particular stage, and they overlap with BANT. The tool therefore scores the individual pieces of evidence and treats stage as one input.

| Confirm by stage | Items |
|---|---|
| Qualified | BANT: Budget, Authority, Need, Timeline |
| Qualified, expanded in the POC | Economic Buyer, Implicated Pain, Metrics, Champion, Competition |
| POC | Decision Criteria |
| Pricing/Quote, carried out in Legal/Procurement | Decision Process, Paper Process |
| Pricing/Quote (commit gate) | Verbal yes from the economic buyer, mutual close plan |

Stages: First Meeting Scheduled, Qualified, POC, Pricing/Quote, Legal/Procurement, Deal Review, Closed Won. "Discovery" is not a Salesforce stage, so its items are due by Qualified.

- **Economic Buyer includes BANT.** It counts as confirmed only when the economic buyer has verified all four BANT items. If one is lost, Economic Buyer goes back to unknown.
- **BANT stays as four items.** This replaces the earlier plan to fold Authority and Need into other items, because the playbook treats the economic buyer's verification as a further step.
- **Two commit-gate items were added** because the Pricing/Quote stage requires them before Commit.

Each item is **confirmed** (buyer evidence), **unknown** (no evidence, or only the rep's opinion) or **missing** (checked, and the answer is bad).

### Forecast categories

| Category | Rule in the tool |
|---|---|
| Commit | Closes this quarter, 80% or more, and both commit-gate items confirmed |
| Probable | Closes this quarter, 50-79%, or 80%+ with the gate not met |
| Stretch | Closes this quarter, 26-49% |
| Pipeline | Close date in a later quarter, or under 26% this quarter |
| Re-Engage, Omitted | Shown separately and left out of every total |

- **The percentage is the chance to close this quarter,** not just to win: chance to win, times the share of won deals that historically closed in the time left.
- **"BANT 4 of 4 means Probable" is tested, not assumed.** The page shows the written playbook's category beside the model's and marks disagreements. In the synthetic data, full BANT at Qualified won 31% (generic) and 37% (midsize), below the 50% line. Only real history can settle this.
- **Playbook gap filled by assumption:** a deal due this quarter at Qualified or later without full BANT is called Stretch.

### Input

One CSV row per open opportunity: name, stage, amount, close date, optional days in stage, type, status and notes, plus a column per item. Salesforce has no standard MEDDPICC fields, so names vary. The tool guesses the matches and the user confirms them. An unticked checkbox is read as unknown, not missing.

**Chatter and Slack notes.** Phrase matching suggests signals (for example, "champion went quiet") and item evidence, quoting the source text. Nothing counts until someone accepts it. Candidate signals are tested against history after accounting for stage and items, and only those that pass affect scores. Phrase matching misses unusual wording. Direct Slack or Salesforce connections are not built.

### Statistical method

**Model.** Logistic regression, which predicts won or lost from all items together. Inputs are the deal's stage plus two yes/no flags per item (confirmed, missing). Unknown is the reference point. That gives 34 weights (6 stages and 28 item flags), plus any note signals that pass screening.

**Expert starting weights.** For each item, a sales expert answers: "A deal has a 25% chance. Everything else stays the same, and this item goes from unknown to confirmed. What is the new chance? Give a low, likely and high answer." Repeat for missing. The likely answer becomes the starting weight, and the low-high spread sets how firmly it is held. These are Bayesian priors. People's ranges are usually too narrow, so low-high is read as a 50% range. Cross-validation may loosen the priors but never tighten them. The values in the files are placeholders until a sales expert replaces them.

**Training data.** 2,400 synthetic closed deals per template, about 15% won from first meeting. The oldest 1,800 train the model and the newest 600 are held back for testing. Each deal has one row for every stage it reached, showing only what was known then.

**Bias traps, and how each is handled:**

| Trap | Handling |
|---|---|
| Learning only from wins | Lost deals are always included |
| Double-counting linked items | One joint model with regularisation, not added percentages |
| Fields filled in after the deal closed | Stage-by-stage snapshots only |
| Several rows from one deal treated as independent | Rows from a deal stay together in cross-validation, and ranges come from resampling whole deals |
| Keeping one random row per deal | Not done, because it over-represents losses in early stages |
| Too few deals for 34 weights | Expert starting weights pull noisy estimates toward sensible values |
| Rep optimism | Rep opinion without buyer evidence counts as unknown |
| Circular proof | The synthetic deals' true effects are set separately from the expert weights, and several deliberately disagree |
| Noise making a good item look harmful | Playbook assumption: confirming an item never lowers the odds. No measurable benefit shows as 0 |
| Testing many note signals until one looks good | False-alarm limit (Benjamini-Hochberg, 10%), with errors grouped by deal |
| A signal that only marks late stages | Tested after accounting for stage. One decoy signal is planted to check this |

**Item effect shown in the table.** This is the change in this deal's probability when only that item changes:

- Confirmed or missing items: current probability minus the probability if the item were unknown.
- Unknown items: the probability if confirmed, and the probability if missing.

These effects do not sum to the total, and the page says so.

**Range.** Refit on 200 resamples of whole deals, also varying the expert weights within their spread, score this deal with each, and show the middle 80%. This covers uncertainty in the weights only. It is not a promise about any single deal.

**Top five.** For each unconfirmed item:

`priority = (probability if confirmed - probability now) x chance it gets confirmed by the next stage`

The second part comes from deal history, separately for unknown and missing items, so a big but unlikely gain does not crowd out an achievable one. Items that are realistic at the current stage come first. Each entry shows the item, who to ask, a question to ask, the upside and the downside. If fewer than five items are open, the list is shorter.

### Trail for one item

Clicking an effect opens:

1. Raw history at this stage: win rate and deal count when confirmed, unknown and missing.
2. The expert's starting weight.
3. The fitted weight and its range.
4. This deal's probability with and without the item.

If step 1 has fewer than 20 deals in a group, the trail says the number leans on expert judgment.

### Saving

Edits are a draft until the user selects Save. Each save stores the record and adds a log entry: time, record, every item changed (from and to), and the odds before and after. Both are kept in the browser's local storage, because the page has no server. The log can be downloaded as CSV. If the synthetic demo data is regenerated, old saved records are dropped but the log is kept. Saves do not go back to Salesforce, and the log does not record who made a change.

### Files

See the README.

## Renewals and expansion (added 2026-12-22)

Renewals have their own tab, stages, checklist and model. They are listed by renewal date, soonest first.

**Stages:** Consultative Meeting(s) → Value & Expansion → Expansion POC (optional) → Pricing/Quote/Legal → Renewal Review & Confirmation → Renewal Closed Won.

| Playbook rule | How the tool applies it |
|---|---|
| Economic buyer contact is a key indicator | Its own item, due at Consultative Meeting(s) |
| Value must be restated in BANT terms | "Value restated" counts only with economic buyer contact and all four BANT items confirmed |
| Paper process stays the same unless acknowledged | Starts as "Assumed same", adds nothing to the score, and is never flagged until marked "Changed" |
| Other buyers and departments each have their own BANT | Each expansion is scored on its own BANT, buyer and champion |
| Expansion POC is optional | Never flagged as overdue. Customers without one skip the stage |

**Two linked models per template.** The first gives the chance to renew. The second gives the chance that each expansion is bought, assuming the customer renews. The page multiplies them. Expansions are either more products for the current buyer, or a new department.

**Assumed, and not from the playbook:** the account health items (champion, usage, support, rivals), price and terms, and the economic buyer's final confirmation. Every renewal rate, contract value and time in stage is also assumed.

**Historical sources.** Each item names the Salesforce source it comes from. Prediction Analytics hides one source at a time and shows how much accuracy is lost.

**Not modelled:** renewing for less money, and expansion without a renewal.

| Check (synthetic data) | Generic renewal | MSE renewal | Generic expansion | MSE expansion |
|---|---|---|---|---|
| Prediction error (Brier) vs stage alone, unseen data | 13% lower | 24% lower | 21% lower | 24% lower |
| Beat stage alone, 100 repeats, 800 / 2,400 renewals | 100% / 100% | 99% / 100% | 99% / 100% | 100% / 100% |
| Beat the expert alone, 800 / 2,400 | 67% / 95% | 62% / 95% | 65% / 97% | 62% / 97% |
| 80% range held the true weight, 2,400 | 78% | 79% | 78% | 78% |
| Real / false note signals kept, 2,400 | 69% / 8% | 73% / 7% | 95% / 6% | 91% / 7% |

- At Value & Expansion in the midsize data, customers with contact and value both confirmed renewed 95% of the time and 36% expanded. Where the buyer had left or stopped replying, 61% renewed and 16% expanded.
- Renewals are lost less often than new deals, so there is less to learn from. With 800 past renewals, only about 1 in 5 real note signals is detected.
- The first version showed several renewals above 99%, which was not believable. The synthetic customers now sometimes leave for reasons nothing in Salesforce would show.

## Results (new business)

| Check | Generic | Midsize enterprise AE |
|---|---|---|
| Error on 600 unseen deals: model / expert only / stage only (Brier, lower is better) | 0.126 / 0.130 / 0.156 | 0.141 / 0.142 / 0.174 |
| Beat stage-only, 100 repeats, 800 / 2,400 deals | 99% / 100% | 100% / 100% |
| Beat the expert alone, 800 / 2,400 deals | 51% / 92% | 51% / 89% |
| 80% range held the true weight, 2,400 deals | 79% | 79% |
| Real / false note signals kept, 2,400 deals | 88% / 6% | 87% / 7% |

- Page scores match Python to within 0.000000001 on 50 unseen rows per template.
- An early version held the expert's guesses too firmly, and its 80% ranges held the truth only 60% of the time. That is why the ranges are now read more loosely.
- In the generic demo data, one kept note signal is a false alarm. The page labels it as one.
- **Success test:** a new user can load a sample deal, change one item, explain the resulting number from its trail, and name the top action in under three minutes.

## What the demo proves

It proves the method works when the truth is known. It does not prove these weights hold at any real company. Using it for real requires that company's own won and lost deals with stage history.

## Distribution Plan

One HTML file, opened locally or emailed. No pipeline is needed.

## Open Questions

- What are a sales expert's low, likely and high estimates for each item?
- How well does the stage map hold up on a real team's deal history?

## Next Steps

1. Replace the placeholder expert estimates, then rebuild.
2. Later: Salesforce and Slack connections, and refitting on real history.
