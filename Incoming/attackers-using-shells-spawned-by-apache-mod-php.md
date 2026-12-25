---
category: Flames
hypothesis: Attackers are using shells spawned by Apache `mod_php` workers (`apache2` or `httpd` launching
  `sh -c`) to run `cat`, `grep`, or `find` against web application configuration files such as `wp-config.php`,
  `.env`, and `config.php` on Linux web servers, to harvest database passwords and API keys.
tactics:
- Credential Access
techniques:
- T1552.001
tags:
- credential_access
- apache
- mod_php
- linux
submitter:
  name: th3CyF0x
  link: https://x.com/th3cyf0x
notes: Based on ATT&CK technique [T1552.001](https://attack.mitre.org/techniques/T1552/001/). Generated
  by [hearth-auto-intel](https://github.com/THORCollective/HEARTH).
data_source_categories:
  - endpoint
  - application
---

## Why
- **Post-exploitation is where this is visible:** The PHP2Shell flaws (CVE-2026-109618 and CVE-2026-109619) allow unauthenticated command execution through PHP. The server can return a normal HTTP 200 response and application logs may show nothing unusual, but a command launched by an Apache worker can appear in process telemetry.
- **High impact:** The report identifies harvesting database and API credentials from configuration files as a standard use of this foothold, alongside web shell deployment and internal pivoting. Stolen credentials can remain usable after PHP is patched, so affected secrets need rotation.
- **What to hunt:** Look for process ancestry running from `apache2` or `httpd` to `sh` and then to file-reading or search utilities. Review command lines for configuration filenames or recursive searches for strings such as `DB_PASSWORD`, `api_key`, or `secret`. Include `sh -c` command lines on their own, since a shell built-in or short-lived command may leave no separate child event.
- **Tuning:** Web applications rarely need to search their own configuration files through a shell. Baseline legitimate deployment plug-ins, backup functions, and administrative panels by exact command line and host.
- **Corroboration:** Check the Apache error log around the process event for a PHP fatal error ending in `in Unknown on line 0`. It is a useful lead for startup-phase exploitation attempts, but it does not prove compromise, and its absence does not rule one out.
- **Coverage limit:** This hunt will not detect credentials read directly by PHP functions such as `file_get_contents()`, because no child process is created.
- **Scope:** The report describes CrowdStrike's verification that exploitation can launch a shell from an Apache `mod_php` worker. It does not document observed attackers reading configuration files this way, so this hunt tests an expected follow-on behavior.

## References
- [MITRE ATT&CK T1552.001: Unsecured Credentials: Credentials In Files](https://attack.mitre.org/techniques/T1552/001/)
- [Source CTI Report](https://www.crowdstrike.com/en-us/blog/crowdstrike-protects-customers-from-php-rce-zero-days/)
