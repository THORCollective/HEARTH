---
category: Flames
title: "Service principal searching other users' mailboxes for credential keywords via Graph"
hypothesis: >-
  In Microsoft Graph activity logs, an application using an app-only token issues mailbox $search queries for password and secret terms against several users' mailboxes, then retrieves individual messages from those same mailboxes.
tactics:
  - Collection
  - Credential Access
techniques:
  - T1114.002
  - T1552
tags:
  - microsoft_graph
  - entra_id
  - service_principal
  - app_only_token
  - mailbox_search
  - credential_hunting
  - email_collection
  - third_party_integration
submitter:
  name: Joshua Strickland
  link: https://novasky.io
required_data_sources:
  - "Microsoft Graph activity logs exported through an Entra ID diagnostic setting (requires Entra ID P1 or P2 and is not collected by default)"
  - "Entra ID service principal sign-in logs, for the unique token identifier, source IP address and credential key ID"
  - "Entra ID audit logs for credential additions to applications and service principals (strengthening evidence)"
  - "Microsoft Purview audit MailItemsAccessed events for application access (Audit Premium; strengthening evidence)"
data_source_categories:
  - cloud
  - identity
  - email
false_positive_notes: |
  Closest benign: a helpdesk connector polling its support mailbox, or a backup or eDiscovery app reading many mailboxes. Connectors stay on one mailbox using `$filter` or delta queries; backup apps page all items without `$search`. The difference is credential-term `$search` across several users' mailboxes from one token, then single-message GETs into those same mailboxes.
notes: |
  Start: In Graph activity logs, keep app-only requests (empty `userId`, 2xx `responseStatusCode`) whose decoded `requestUri` runs `$search` against `/users/{id}/messages` for password, secret, VPN or key terms.
  Link: Group by `signInActivityId` and `appId`; require searches into two or more mailbox IDs, then later GETs of `/users/{id}/messages/{messageId}` with the same `appId` and mailbox ID. Try 60 minutes as a starting window.
  Check: Join `signInActivityId` to `uniqueTokenIdentifier`; a newly added `servicePrincipalCredentialKeyId` or `MailItemsAccessed` rows strengthen it, a single mailbox weakens it. Rows prove requests succeeded, not that secrets existed.
  Limit: Graph activity logs need a diagnostic setting and omit bodies; `$search` results can carry message bodies inline, so no follow-up GET does not prove nothing was exposed. EWS and `/search/query` POSTs need separate review.
---

# Service principal searching other users' mailboxes for credential keywords via Graph

Microsoft Defender Experts observed Storm-3429 sign in to Entra ID tenants as Ivanti ITSM integration apps using Ivanti-linked app secrets, search mailboxes through Microsoft Graph for passwords and secrets, and retrieve selected messages. Ivanti confirmed that a database of credentials customers shared with its ITSM service was accessed. The proposed test checks any app for the same search-then-retrieve sequence.

## Why

- Secrets found in mail, such as VPN, API or admin passwords, give access that survives rotating the stolen app secret.
- To find secrets the actor must search other users' mailboxes, whatever app, secret or source IP it uses next.
- A lone search may be a test; searches across several mailboxes followed by fetches from those same mailboxes show targeted retrieval.

## Next Steps

If supported, preserve the Graph, sign-in and audit rows, rotate every credential on the app, list searched mailboxes so exposed secrets get rotated, and escalate; if not, record the app, query shape and benign purpose.

## References

- [Storm-3429 uses AOFs and targets Ivanti integration credentials for Microsoft Graph reconnaissance and mailbox access](https://www.microsoft.com/en-us/security/blog/2026/12/22/storm-3429-aofs-targets-ivanti-integration-credentials-microsoft-graph-reconnaissance-mailbox-access/)
- [Ivanti IT Service Management Security Incident](https://hub.ivanti.com/s/article/Ivanti-IT-Service-Management-Security-Incident?language=en_US)
- [Access Microsoft Graph activity logs for tenant monitoring](https://learn.microsoft.com/en-us/graph/microsoft-graph-activity-logs-overview)
