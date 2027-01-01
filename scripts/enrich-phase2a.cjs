#!/usr/bin/env node
/**
 * HEARTH Context Graph: threat actors and campaigns
 *
 * Writes public/context-graph-data.json from MITRE ATT&CK (STIX): every live
 * threat actor and campaign, the techniques each one uses, and who each
 * campaign is attributed to. The Actors page, the home page, the MCP server and
 * build_actor_mentions.py read this file too.
 *
 * It holds no hunts. Those are joined on from public/hunts-data.json when the
 * site is built (src/lib/context-graph.ts), so the graph can't fall behind the
 * library.
 *
 * The file is rewritten whole each time, so a run with unchanged ATT&CK data
 * changes nothing.
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const DATA_PATH = path.join(ROOT, 'public', 'context-graph-data.json');
const ATTACK_URL = 'https://raw.githubusercontent.com/mitre/cti/master/enterprise-attack/enterprise-attack.json';
const LOCAL_STIX = path.join(ROOT, 'data', 'enterprise-attack.json');

/** A download that loses more than this share of actors or campaigns is not trusted. */
const MAX_LOSS = 0.2;

// Prefer a locally-downloaded STIX bundle (e.g. fetched once by CI into
// data/enterprise-attack.json) to avoid a redundant ~45MB download and a second
// network failure point; fall back to the live URL when it's absent.
async function loadStix() {
  if (fs.existsSync(LOCAL_STIX)) {
    console.log(`Using local ATT&CK STIX bundle:\n  ${LOCAL_STIX}`);
    return JSON.parse(fs.readFileSync(LOCAL_STIX, 'utf-8'));
  }
  console.log(`Fetching ATT&CK STIX bundle from:\n  ${ATTACK_URL}`);
  const res = await fetch(ATTACK_URL);
  if (!res.ok) throw new Error(`HTTP ${res.status} fetching ATT&CK data`);
  return res.json();
}

function firstSentence(desc) {
  // Citation marks sit between a sentence and the space after it.
  const text = (desc || '').replace(/\s*\(Citation:[^)]*\)/g, '').trim();
  const m = text.match(/^(.*?\.)\s/s);
  const sentence = m ? m[1] : text;
  return sentence.length <= 600 ? sentence : `${sentence.slice(0, 600).replace(/\s+\S*$/, '')}…`;
}

function getAttackId(obj) {
  const ref = (obj.external_references || []).find(
    (r) => r.source_name === 'mitre-attack' && r.external_id,
  );
  return ref ? ref.external_id : null;
}

const isLive = (obj) => Boolean(obj) && !obj.revoked && !obj.x_mitre_deprecated;

/** Actors and campaigns in a STIX bundle, in ATT&CK ID order. */
function buildActorGraph(stix) {
  const objects = stix.objects || [];
  const byId = new Map(objects.map((o) => [o.id, o]));
  const techniques = new Map(); // STIX id of an actor or campaign -> Set of technique IDs
  const attribution = new Map(); // STIX id of a campaign -> Set of actor STIX ids
  const add = (map, key, value) => {
    if (!map.has(key)) map.set(key, new Set());
    map.get(key).add(value);
  };

  for (const rel of objects) {
    if (rel.type !== 'relationship' || !isLive(rel)) continue;
    const source = byId.get(rel.source_ref);
    const target = byId.get(rel.target_ref);
    if (!isLive(source) || !isLive(target)) continue;
    const isUser = source.type === 'intrusion-set' || source.type === 'campaign';
    if (rel.relationship_type === 'uses' && isUser && target.type === 'attack-pattern') {
      const id = getAttackId(target);
      if (id) add(techniques, source.id, id);
    }
    if (
      rel.relationship_type === 'attributed-to' &&
      source.type === 'campaign' &&
      target.type === 'intrusion-set'
    ) {
      add(attribution, source.id, target.id);
    }
  }

  const inIdOrder = (a, b) => (getAttackId(a) < getAttackId(b) ? -1 : 1);
  const techniquesOf = (obj) => [...(techniques.get(obj.id) || [])].sort();
  const mapped = (type) =>
    objects.filter((o) => o.type === type && isLive(o) && getAttackId(o)).sort(inIdOrder);

  const campaigns = mapped('campaign').filter((c) => techniques.has(c.id));
  const attributed = new Set(campaigns.flatMap((c) => [...(attribution.get(c.id) || [])]));
  // An actor with no techniques of its own stays if a campaign is attributed to it.
  const actors = mapped('intrusion-set').filter((a) => techniques.has(a.id) || attributed.has(a.id));
  const actorId = (obj) => `actor:${getAttackId(obj)}`;
  const campaignId = (obj) => `campaign:${getAttackId(obj)}`;

  const nodes = [
    ...actors.map((obj) => {
      const used = techniquesOf(obj);
      return {
        id: actorId(obj),
        type: 'threat_actor',
        label: obj.name,
        aliases: (obj.aliases || []).filter((a) => a !== obj.name).slice(0, 10),
        description: firstSentence(obj.description),
        // The full ATT&CK profile, whether or not a hunt covers it.
        mitre_techniques: used,
        mitre_technique_count: used.length,
        stix_id: obj.id,
        external_references: (obj.external_references || [])
          .filter((r) => r.url)
          .slice(0, 3)
          .map((r) => ({ source: r.source_name, url: r.url })),
      };
    }),
    ...campaigns.map((obj) => {
      const used = techniquesOf(obj);
      return {
        id: campaignId(obj),
        type: 'campaign',
        label: obj.name,
        description: firstSentence(obj.description),
        first_seen: obj.first_seen || null,
        last_seen: obj.last_seen || null,
        mitre_techniques: used,
        mitre_technique_count: used.length,
        stix_id: obj.id,
      };
    }),
  ];
  const edges = campaigns.flatMap((c) =>
    [...(attribution.get(c.id) || [])]
      .map((a) => actorId(byId.get(a)))
      .sort()
      .map((target) => ({ source: campaignId(c), target, type: 'ATTRIBUTED_TO' })),
  );
  return { nodes, edges };
}

const countOf = (graph, type) => graph.nodes.filter((n) => n.type === type).length;

/** Throws when `next` has lost so much against `previous` that the download must be broken. */
function assertNotTruncated(next, previous) {
  for (const type of ['threat_actor', 'campaign']) {
    const before = previous ? countOf(previous, type) : 0;
    const after = countOf(next, type);
    if (after === 0 || after < before * (1 - MAX_LOSS)) {
      throw new Error(
        `ATT&CK data has ${after} ${type} entries, and the current file has ${before}. Not writing it.`,
      );
    }
  }
}

async function main() {
  const graph = buildActorGraph(await loadStix());
  const previous = fs.existsSync(DATA_PATH)
    ? JSON.parse(fs.readFileSync(DATA_PATH, 'utf-8'))
    : null;
  assertNotTruncated(graph, previous);

  // No timestamp: this file is committed, and one would make every run a change.
  fs.writeFileSync(DATA_PATH, `${JSON.stringify(graph, null, 2)}\n`);
  console.log(
    `Wrote ${path.relative(ROOT, DATA_PATH)}: ` +
      `${countOf(graph, 'threat_actor')} threat actors, ${countOf(graph, 'campaign')} campaigns`,
  );
}

if (require.main === module) {
  main().catch((err) => {
    console.error('ERROR:', err.message);
    process.exit(1);
  });
}

module.exports = { assertNotTruncated, buildActorGraph };
