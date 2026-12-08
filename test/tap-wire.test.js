import test from 'node:test';
import assert from 'node:assert/strict';

import { edit } from '../editor/edit.js';
import { report } from '../review/report.js';
import { wireHits, projectOnSegment, pointOnSegment, junctionAt, WIRE_TOLERANCE } from '../topology/geometry.js';

// 构造两条几何交叉但不共用端点的导线：
// 横线 H1-H2 与竖线 V1-V2 在 (200,200) 相交，另有引脚 P 用于接出支路。
function crossingDraft() {
  return {
    schema: 1,
    id: 'tap-lab',
    title: '挂接实验',
    aliases: [],
    pages: [{
      id: 'p1',
      title: '第一页',
      nodes: [
        { id: 'H1', kind: 'symbol', family: 'marker', variant: 'plain', label: '横左', x: 100, y: 200 },
        { id: 'H2', kind: 'symbol', family: 'marker', variant: 'plain', label: '横右', x: 300, y: 200 },
        { id: 'V1', kind: 'symbol', family: 'marker', variant: 'plain', label: '竖上', x: 200, y: 100 },
        { id: 'V2', kind: 'symbol', family: 'marker', variant: 'plain', label: '竖下', x: 200, y: 300 },
        { id: 'P', kind: 'symbol', family: 'source', variant: 'plain', label: '支路源', x: 400, y: 350 },
      ],
      wires: [
        { id: 'h', a: { node: 'H1', pin: 'a' }, b: { node: 'H2', pin: 'a' } },
        { id: 'v', a: { node: 'V1', pin: 'a' }, b: { node: 'V2', pin: 'a' } },
      ],
    }],
  };
}

// marker.plain 的 a 引脚 dx=-46，据此推算导线的真实几何端点与交叉点。
const pin = (node, dx = -46) => ({ x: node.x + dx, y: node.y });
const CROSS = { x: 154, y: 200 };
const membersOf = (draft, endpoint) => report(draft).signals
  .find(signal => signal.members.some(end => end.key === endpoint)).members.map(end => end.key).sort();
const tapAction = overrides => ({
  type: 'tap-wire', page: 'p1', wireId: 'h',
  point: { ...CROSS },
  branch: { node: 'P', pin: 'out' },
  junction: { id: 'Jx', label: '新接点' },
  segmentIds: { a: 's1', b: 's2' }, branchId: 'br',
  ...overrides,
});

test('geometry finds both crossing wires at the intersection and projects exactly', () => {
  const draft = crossingDraft();
  const page = draft.pages[0];
  const nodes = new Map(page.nodes.map(node => [node.id, node]));
  const hits = wireHits(page, nodes, { ...CROSS });
  assert.deepEqual(hits.map(hit => hit.wire.id).sort(), ['h', 'v']);
  assert.deepEqual(hits[0].point, { ...CROSS });
  // 略微偏离交叉点但在容差内仍命中，且按距离排序。
  const near = wireHits(page, nodes, { x: CROSS.x, y: CROSS.y + WIRE_TOLERANCE - 1 });
  assert.ok(near.some(hit => hit.wire.id === 'v'));
  const a = pin(page.nodes[0]);
  const b = pin(page.nodes[1]);
  assert.equal(pointOnSegment({ ...CROSS }, a, b), true);
  assert.equal(projectOnSegment({ ...CROSS }, a, b).point.x, CROSS.x);
});

test('tap splits only the selected wire and keeps both sides connected through the junction', () => {
  const draft = crossingDraft();
  const next = edit(draft, tapAction());
  const page = next.pages[0];
  const junction = page.nodes.find(node => node.id === 'Jx');
  assert.ok(junction && junction.kind === 'junction');
  // 接点必须精确落在所选横线段上。
  const a = pin(page.nodes.find(n => n.id === 'H1'));
  const b = pin(page.nodes.find(n => n.id === 'H2'));
  assert.ok(pointOnSegment(junction, a, b, 0));
  const ids = page.wires.map(wire => wire.id).sort();
  assert.deepEqual(ids, ['br', 's1', 's2', 'v']);
  // 原横线两侧经接点仍相通，并与新支路源共信号。
  const group = membersOf(next, 'p1/H1/a');
  assert.deepEqual(group, ['p1/H1/a', 'p1/H2/a', 'p1/Jx/tap', 'p1/P/out']);
  // 未选中的竖线两侧仍是独立信号，没有被连进来。
  assert.deepEqual(membersOf(next, 'p1/V1/a'), ['p1/V1/a', 'p1/V2/a']);
});

test('a junction already at the projection point is reused rather than duplicated', () => {
  const draft = crossingDraft();
  const existing = { id: 'Jold', kind: 'junction', label: '已有接点', x: CROSS.x, y: CROSS.y };
  draft.pages[0].nodes.push(existing);
  // 让已有接点已经挂在竖线上（与本次横线挂接共点），验证复用且不新建。
  draft.pages[0].wires = draft.pages[0].wires.flatMap(wire =>
    wire.id === 'v'
      ? [
          { id: 'v1', a: wire.a, b: { node: 'Jold', pin: 'tap' } },
          { id: 'v2', a: { node: 'Jold', pin: 'tap' }, b: wire.b },
        ]
      : [wire]);
  const next = edit(draft, tapAction({ junction: { id: 'Jnew', label: '不该出现' } }));
  const page = next.pages[0];
  assert.ok(!page.nodes.some(node => node.id === 'Jnew'));
  assert.ok(page.nodes.some(node => node.id === 'Jold'));
  assert.ok(page.wires.some(wire => wire.a.node === 'Jold' || wire.b.node === 'Jold'));
  // 复用后横线与竖线在该明确接点处连通。
  const group = membersOf(next, 'p1/H1/a');
  assert.ok(group.includes('p1/V1/a') && group.includes('p1/V2/a'));
  const found = junctionAt(new Map(page.nodes.map(n => [n.id, n])), { ...CROSS });
  assert.equal(found.id, 'Jold');
});

test('invalid geometry or references reject atomically with no half segments', () => {
  const cases = [
    ['点不在所选导线上', tapAction({ point: { x: 200, y: 333 } })],
    ['落在导线端点上', tapAction((() => {
      const d = crossingDraft();
      const end = pin(d.pages[0].nodes[0]);
      return { point: end };
    })())],
    ['引用了已拆除的导线', tapAction({ wireId: 'gone' })],
    ['支路引脚未知', tapAction({ branch: { node: 'P', pin: 'nope' } })],
    ['支路图元未知', tapAction({ branch: { node: 'XYZ', pin: 'out' } })],
    ['接点编号非法', tapAction({ junction: { id: 'bad id!', label: 'x' } })],
    ['新导线编号重复', tapAction({ branchId: 's1' })],
  ];
  for (const [name, action] of cases) {
    const draft = crossingDraft();
    const before = JSON.stringify(draft);
    assert.throws(() => edit(draft, action), undefined, name);
    // 原稿保持完全不变，没有半段线或孤立接点。
    assert.equal(JSON.stringify(draft), before, name + ' 应保持原子性');
    assert.deepEqual(draft.pages[0].wires.map(w => w.id), ['h', 'v'], name);
    assert.equal(draft.pages[0].nodes.length, 5, name);
  }
});

test('slanted wire junction lands exactly on the segment, not on the raw click', () => {
  const draft = {
    schema: 1, id: 'slant', title: '斜线', aliases: [],
    pages: [{
      id: 'p1', title: '页',
      nodes: [
        { id: 'A', kind: 'symbol', family: 'marker', variant: 'plain', label: 'A', x: 100, y: 100 },
        { id: 'B', kind: 'symbol', family: 'marker', variant: 'plain', label: 'B', x: 300, y: 300 },
        { id: 'P', kind: 'symbol', family: 'source', variant: 'plain', label: '源', x: 400, y: 120 },
      ],
      wires: [{ id: 'diag', a: { node: 'A', pin: 'a' }, b: { node: 'B', pin: 'a' } }],
    }],
  };
  const page = draft.pages[0];
  const aNode = page.nodes[0];
  const bNode = page.nodes[1];
  const a = pin(aNode);
  const b = pin(bNode);
  // 点击点靠近斜线但不在线上；服务端应投影到真正的线段点。
  const near = { x: ((a.x + b.x) / 2) + 4, y: (a.y + b.y) / 2 };
  const next = edit(draft, {
    type: 'tap-wire', page: 'p1', wireId: 'diag', point: near,
    branch: { node: 'P', pin: 'out' },
    junction: { id: 'Jd', label: '斜接点' },
    segmentIds: { a: 'd1', b: 'd2' }, branchId: 'db',
  });
  const junction = next.pages[0].nodes.find(node => node.id === 'Jd');
  assert.ok(pointOnSegment(junction, a, b, 0), '接点必须落在斜线段上');
  assert.deepEqual(membersOf(next, 'p1/A/a'), ['p1/A/a', 'p1/B/a', 'p1/Jd/tap', 'p1/P/out']);
});
