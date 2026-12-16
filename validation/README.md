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
