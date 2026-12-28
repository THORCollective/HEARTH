---
category: Flames
title: "Integration engine process spawning discovery shells, then reading credential files"
hypothesis: >-
  On Mirth Connect, BridgeLink or Open Integration Engine servers, the engine service process spawns a shell that runs whoami or hostname, then shells under the same engine process read mirth.properties, SSH keys, AWS credentials or PowerShell history.
tactics:
  - Execution
  - Discovery
  - Credential Access
techniques:
  - T1059.001
  - T1059.003
  - T1059.004
  - T1033
  - T1082
  - T1552.001
  - T1552.004
tags:
  - mirth_connect
  - bridgelink
  - open_integration_engine
  - healthcare_integration
  - default_credentials
  - process_lineage
  - credential_files
  - server_application_shell
submitter:
  name: Joshua Strickland
  link: https://novasky.io
required_data_sources:
  - "Process creation events with parent image, command line, user and process GUID on integration engine hosts (Sysmon Event ID 1, Windows Security 4688 with command-line logging, Linux auditd execve, or EDR process events)"
  - "File-open telemetry on mirth.properties and service-account credential paths such as .ssh, .aws and PowerShell history (EDR file events, Windows Security 4663 with SACLs, or auditd read watches); auditing must already be in place before the activity"
  - "Mirth Connect, BridgeLink or Open Integration Engine server event log recording user, source IP address, and channel create or deploy events"
data_source_categories:
  - endpoint
  - application
false_positive_notes: |
  Legitimate channels may shell out to a converter, print or file-move utility, and the engine JVM reads mirth.properties itself at startup. Those show a fixed task binary acting on message files, or the java process as reader; they do not show an engine-spawned shell running identity discovery and then reading mirth.properties or SSH, AWS or PowerShell history.
notes: |
  Start: In process-creation events, find `parent_image` mcservice.exe, or java/javaw under the engine install path, launching cmd, powershell, sh or bash whose `command_line` runs discovery such as whoami, hostname or systeminfo.
  Link: Join later shell children and file reads on `host_id`, the engine `parent_process_guid` and `user`, targeting mirth.properties, .ssh, .aws or PowerShell history. A 7-day window after the first shell is a starting point.
  Check: A `channel deploy` event just before the first shell strengthens the lead; shells whose `command_line` runs only a converter on message files weaken it. Reads prove access attempts, not exfiltration.
  Limit: Without file-open auditing on credential paths, reads done inside the JVM by script code do not appear as shell activity, so a clean process tree does not clear the host.
---

# Integration engine process spawning discovery shells, then reading credential files

Unit 42, as summarized by Field Effect, reported exploitation of CVE-2026-128050 from December 2, 2026, with actors using unchanged default admin credentials on exposed management APIs to run commands through channel scripts. Reported follow-on activity included system enumeration, access to mirth.properties, credential-file searches and attempted connections to mining infrastructure. The lineage test below is proposed, not a reported detection.

## Why

- A confirmed chain means script execution as the engine service account on a clinical data hub, exposing its database and cloud credentials.
- Command text and destinations can change, but shell-based channel-script abuse still puts the engine process at the top of the discovery tree.
- An engine-spawned shell alone can be a legitimate converter; the same engine lineage then reading credential stores separates intrusion from integration work.

## Next Steps

If supported, preserve the process tree, channel export and engine event log, then escalate for rotation of secrets the shells touched. If not, record the engine children and channels reviewed and why each was benign.

## References

- [Critical Mirth Connect vulnerability exploited (Field Effect)](https://fieldeffect.com/blog/critical-mirth-connect-vulnerability-exploited)
- [Nextgen Healthcare Mirth Connect (Update A), CISA ICS Medical Advisory ICSMA-26-335-01](https://www.cisa.gov/news-events/ics-medical-advisories/icsma-26-335-01)
