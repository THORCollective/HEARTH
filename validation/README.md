# Hunt validation

A hunt is **validated** when a Sigma rule written from it fires on a recorded
attack and stays silent on recordings of normal activity. Validated hunts show a
badge on the site.

Each rule is `validation/<HUNT_ID>.yml`: ordinary Sigma plus a `hearth:` block
naming recordings from [splunk/attack_data](https://github.com/splunk/attack_data).
The recordings are pinned to one commit in `scripts/validate_hunts.py`.

```yaml
hearth:
  hunt: H560
  fires_on: # recordings of the hunted behaviour: the rule must match each one
    - emerging_threats/nemesiis/iis.log
  silent_on: # recordings of normal activity: the rule must match none of them
    - suspicious_behaviour/exchange_2016_iis/exchange_2016_iis.log
```

`silent_on` is required. Without it, a rule broad enough to match everything
would pass.

## Run it

```bash
pip install -r requirements.txt
python scripts/validate_hunts.py                          # replay every rule
python scripts/validate_hunts.py validation/H560.yml --write  # mark the hunt validated
```

CI runs the replay on every PR. It fails if a rule stops passing, or if a hunt
is marked `validated` without a rule at `validation/<ID>.yml`.

## Supported recordings

Windows event XML (Sysmon and others), Splunk's Windows Security key-value
export, and IIS W3C logs. For IIS, the script adds a `cs-uri-stem-decoded`
field: the path percent-decoded up to three times, with Unicode quotes folded
to ASCII.

Write the rule from the hunt text before you look at the recording. A rule
tuned to a log you've already read proves less.

## Automated attempts

`scripts/auto_validate.py` tries new hunts automatically. The **Auto-validate
New Hunts** workflow runs it daily on hunts added in the last 14 days that have
no `validation` status yet, and opens one PR with the results.

For each hunt:

1. It lists recordings filed under the hunt's ATT&CK parent techniques, in a
   log format the replay can parse (Sysmon, Security XML, IIS).
2. Claude writes a rule from the hunt text and picks `fires_on` recordings by
   path. It never sees a recording's contents.
3. The script picks `silent_on` itself: recordings of unrelated attacks in the
   same log type.

| Outcome   | What lands in the PR                                                             |
| --------- | -------------------------------------------------------------------------------- |
| validated | `validation/<ID>.yml` and `status: validated`                                    |
| untested  | `status: untested` (no usable recording, the model declined, or the rule failed replay) |
| error     | nothing, so the hunt is retried next run                                         |

Before merging, check that each rule tests the hunt's own logic, not just its
ATT&CK technique. To retry an `untested` hunt, delete its `validation` block.

### Backfill

To work through older hunts, run the workflow by hand with **backfill**
ticked. Each run takes the next 50 hunts with no `validation` status, in ID
order, and opens one PR. It stops starting new hunts after 90 minutes; the
rest wait for the next run. Only one auto-validation PR is open at a time, so
merge (or close) a batch before starting the next. The daily run also waits.

```bash
python scripts/auto_validate.py H548 --report /tmp/report.md  # needs ANTHROPIC_API_KEY
python scripts/auto_validate.py --backfill --limit 50 --time-budget 90
```
