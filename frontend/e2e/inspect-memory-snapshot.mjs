import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const [file, target = 'B10 '] = process.argv.slice(2);
assert.ok(file, 'Supply a local synthetic Chrome heap snapshot.');
const { nodes, edges, strings, snapshot } = JSON.parse(await readFile(file, 'utf8'));
const { node_fields: nf, edge_fields: ef, node_types: nt, edge_types: et } = snapshot.meta;
const n = nodes.length / nf.length;
const childOffset = ef.indexOf('to_node');
const edgeType = ef.indexOf('type');
const edgeName = ef.indexOf('name_or_index');
const nodeName = nf.indexOf('name');
const nodeKind = nf.indexOf('type');
const sizeField = nf.indexOf('self_size');
const detachedField = nf.indexOf('detachedness');
const countField = nf.indexOf('edge_count');
const offsets = new Uint32Array(n + 1);
const parent = new Uint32Array(edges.length / ef.length);
const reverseHeads = new Int32Array(n).fill(-1);
const reverseNext = new Int32Array(parent.length).fill(-1);
const names = nt[nodeKind];
const edgeKinds = et[edgeType];

const name = node => strings[nodes[node * nf.length + nodeName]];
const kind = node => names[nodes[node * nf.length + nodeKind]];
const to = edge => edges[edge + childOffset] / nf.length;
function label(edge) {
  const type = edgeKinds[edges[edge + edgeType]];
  const id = edges[edge + edgeName];
  return type === 'element' || type === 'hidden' ? String(id) : strings[id];
}
for (let node = 0; node < n; node++) {
  const end = offsets[node] + nodes[node * nf.length + countField] * ef.length;
  offsets[node + 1] = end;
  for (let edge = offsets[node]; edge < end; edge += ef.length) {
    if (edgeKinds[edges[edge + edgeType]] === 'weak') continue;
    const slot = edge / ef.length;
    const child = to(edge);
    parent[slot] = node;
    reverseNext[slot] = reverseHeads[child];
    reverseHeads[child] = slot;
  }
}

function stringValue(node, level = 0) {
  if (kind(node) === 'string') return name(node);
  if (kind(node) !== 'concatenated string' || level > 8) return '';
  const parts = {};
  for (let edge = offsets[node]; edge < offsets[node + 1]; edge += ef.length) {
    const field = label(edge);
    if (field === 'first' || field === 'second') parts[field] = stringValue(to(edge), level + 1);
  }
  return (parts.first ?? '') + (parts.second ?? '');
}

function rootPath(node) {
  const path = new Int32Array(n).fill(-1);
  const queue = new Uint32Array(n);
  queue[0] = node;
  path[node] = -2;
  let tail = 1;
  for (let head = 0; head < tail; head++) {
    const child = queue[head];
    if (child === 0) {
      const result = [];
      let slot;
      for (let owner = 0; (slot = path[owner]) >= 0;) {
        const edge = slot * ef.length;
        result.push({ owner: name(owner), property: label(edge), edgeType: edgeKinds[edges[edge + edgeType]] });
        owner = to(edge);
      }
      return result;
    }
    for (let slot = reverseHeads[child]; slot !== -1; slot = reverseNext[slot]) {
      const owner = parent[slot];
      if (path[owner] !== -1) continue;
      path[owner] = slot;
      queue[tail++] = owner;
    }
  }
  return null;
}

function directOwners(node) {
  const owners = [];
  for (let slot = reverseHeads[node]; slot !== -1; slot = reverseNext[slot]) {
    const edge = slot * ef.length;
    const owner = parent[slot];
    if (kind(owner) !== 'object' || edgeKinds[edges[edge + edgeType]] !== 'property') continue;
    const fields = [];
    for (let field = offsets[owner]; field < offsets[owner + 1]; field += ef.length) {
      if (edgeKinds[edges[field + edgeType]] === 'property') fields.push(label(field));
    }
    owners.push({ property: label(edge), fields, path: rootPath(owner) });
  }
  return owners;
}

const found = [];
const detachedKinds = new Map();
let detached = 0;
let detachedBytes = 0;
for (let node = 0; node < n; node++) {
  if (kind(node) === 'native' && (name(node).startsWith('Detached ') ||
      detachedField !== -1 && nodes[node * nf.length + detachedField] === 2)) {
    detached++;
    detachedBytes += nodes[node * nf.length + sizeField];
    const type = name(node).match(/^(?:Detached )?<([\w-]+)/)?.[1] ?? name(node).split(' ')[0];
    const entry = detachedKinds.get(type);
    if (entry) entry.count++;
    else detachedKinds.set(type, { count: 1, node });
  }
  for (let edge = offsets[node]; edge < offsets[node + 1]; edge += ef.length) {
    if (label(edge) !== 'memoryProbeTag' || edgeKinds[edges[edge + edgeType]] !== 'property') continue;
    const tag = stringValue(to(edge));
    if (tag.startsWith(target)) found.push({ tag, node: name(node), shallow: nodes[node * nf.length + sizeField],
      path: rootPath(node), directOwners: directOwners(node) });
  }
}
const detachedSamples = [...detachedKinds].sort((a, b) => b[1].count - a[1].count).slice(0, 8)
  .map(([type, { count, node }]) => ({ type, count, sample: name(node), path: rootPath(node) }));
console.log(JSON.stringify({ nodeCount: n, detachedNativeNodes: detached, detachedNativeShallowBytes: detachedBytes,
  detachedSamples, found }, null, 2));
