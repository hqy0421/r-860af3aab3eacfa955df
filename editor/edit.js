import { indexDraft, pointOf } from '../model/draft.js';
import { variantImpact, terminals } from '../model/symbols.js';
import { projectOnSegment, pointOnSegment, strictlyInside, junctionAt } from '../topology/geometry.js';

function pageFor(draft, pageId) {
  const page = draft.pages.find(item => item.id === pageId);
  if (!page) throw new Error('图页不存在');
  return page;
}

function nodeFor(page, nodeId) {
  const node = page.nodes.find(item => item.id === nodeId);
  if (!node) throw new Error('图元不存在');
  return node;
}

function endpointOf(page, end) {
  if (!end || typeof end.node !== 'string' || typeof end.pin !== 'string') {
    throw new Error('端点引用无效');
  }
  const node = page.nodes.find(item => item.id === end.node);
  if (!node) throw new Error('端点引用了未知图元：' + end.node);
  if (!terminals(node).some(pin => pin.id === end.pin)) {
    throw new Error('端点引用了未知引脚：' + end.node + '/' + end.pin);
  }
  return { node, point: pointOf(node, end.pin) };
}

function pairKey(left, right) {
  return [left, right].map(end => end.node + '/' + end.pin).sort().join('|');
}

export function edit(draft, action) {
  const next = structuredClone(draft);
  switch (action.type) {
    case 'add-page':
      next.pages.push({ id: action.id, title: action.title, nodes: [], wires: [] });
      break;
    case 'add-alias':
      next.aliases.push(structuredClone(action.alias));
      break;
    case 'remove-alias':
      next.aliases = next.aliases.filter(alias => alias.id !== action.id);
      break;
    default:
      editPage(next, pageFor(next, action.page), action);
  }
  indexDraft(next);
  return next;
}

function editPage(draft, page, action) {
  switch (action.type) {
    case 'add-node':
      page.nodes.push(structuredClone(action.node));
      break;
    case 'move-node':
      Object.assign(nodeFor(page, action.id), { x: action.x, y: action.y });
      break;
    case 'rename-node':
      nodeFor(page, action.id).label = action.label;
      break;
    case 'connect':
      page.wires.push(structuredClone(action.wire));
      break;
    case 'tap-wire':
      tapWire(page, action);
      break;
    case 'remove-wire':
      page.wires = page.wires.filter(wire => wire.id !== action.id);
      break;
    case 'remove-node':
      nodeFor(page, action.id);
      page.nodes = page.nodes.filter(node => node.id !== action.id);
      page.wires = page.wires.filter(wire => wire.a.node !== action.id && wire.b.node !== action.id);
      draft.aliases = draft.aliases.filter(({ left, right }) =>
        ![left, right].some(end => end.page === page.id && end.node === action.id));
      break;
    case 'switch-variant': {
      const node = nodeFor(page, action.id);
      if (node.kind !== 'symbol') throw new Error('只有符号有变体');
      const impact = variantImpact(page, node, action.variant);
      if (impact.detached.length && !action.detach) {
        throw new Error('换版会拆除导线：' + impact.detached.join('、'));
      }
      node.variant = action.variant;
      page.wires = page.wires.filter(wire => !impact.detached.includes(wire.id));
      break;
    }
    default:
      throw new Error('未知编辑操作：' + action.type);
  }
}

const identifier = /^[A-Za-z0-9_-]{1,64}$/;

// 在用户明确选定的导线上挂接一个接点，并从该点接出一条新支路。
// 原导线被替换成经由接点的两段，因此原线两侧仍经这个点相通；
// 交叉处未被选中的另一条导线不引用该接点，保持独立。
// 任一引用或几何校验失败都抛出异常，调用方持有的原稿不会出现半段线。
function tapWire(page, action) {
  const click = action.point;
  if (!click || !Number.isFinite(click.x) || !Number.isFinite(click.y)) {
    throw new Error('挂接点坐标无效');
  }
  const target = page.wires.find(wire => wire.id === action.wireId);
  if (!target) throw new Error('要挂接的导线不存在或已被拆除：' + action.wireId);

  const source = endpointOf(page, target.a);
  const sink = endpointOf(page, target.b);
  const branchEnd = endpointOf(page, action.branch);

  // 由服务端重新投影，确保接点严格落在线段上，而不是直接采信点击坐标。
  const projection = projectOnSegment(click, source.point, sink.point);
  if (!pointOnSegment(click, source.point, sink.point)) {
    throw new Error('挂接点不在所选导线上');
  }
  if (!strictlyInside(projection)) {
    throw new Error('挂接点必须位于导线中部，不能落在端点上');
  }
  const junctionPoint = projection.point;

  const tap = { node: undefined, pin: 'tap' };
  let junction = junctionAt(new Map(page.nodes.map(node => [node.id, node])), junctionPoint);
  if (junction) {
    tap.node = junction.id;
  } else {
    if (!action.junction || !identifier.test(action.junction.id)) {
      throw new Error('新接点编号无效');
    }
    if (page.nodes.some(node => node.id === action.junction.id)) {
      throw new Error('接点编号重复：' + action.junction.id);
    }
    const label = action.junction.label;
    if (typeof label !== 'string' || label.trim() !== label || label.length < 1 || label.length > 100) {
      throw new Error('接点名称无效');
    }
    junction = {
      id: action.junction.id, kind: 'junction', label,
      x: junctionPoint.x, y: junctionPoint.y,
    };
    tap.node = junction.id;
  }

  const segmentIds = action.segmentIds ?? {};
  const newIds = [segmentIds.a, segmentIds.b, action.branchId];
  if (newIds.some(id => typeof id !== 'string' || !identifier.test(id))) {
    throw new Error('新导线编号无效');
  }
  if (new Set(newIds).size !== newIds.length) {
    throw new Error('新导线编号重复');
  }
  const knownIds = new Set(page.wires.map(wire => wire.id));
  if (newIds.some(id => knownIds.has(id))) throw new Error('导线编号已存在：' + newIds.find(id => knownIds.has(id)));

  const segmentA = { id: segmentIds.a, a: { ...target.a }, b: { ...tap } };
  const segmentB = { id: segmentIds.b, a: { ...tap }, b: { ...target.b } };
  const branchWire = { id: action.branchId, a: { ...tap }, b: { node: branchEnd.node.id, pin: action.branch.pin } };
  const existingPairs = new Set(page.wires
    .filter(wire => wire.id !== target.id)
    .map(wire => pairKey(wire.a, wire.b)));
  for (const wire of [segmentA, segmentB, branchWire]) {
    const key = pairKey(wire.a, wire.b);
    if (wire.a.node === wire.b.node && wire.a.pin === wire.b.pin) {
      throw new Error('导线不能自连');
    }
    if (existingPairs.has(key)) throw new Error('导线重复：' + wire.id);
    existingPairs.add(key);
  }

  // 全部校验通过后才一次性改写克隆稿。
  page.wires = page.wires.filter(wire => wire.id !== target.id);
  if (!page.nodes.some(node => node.id === junction.id)) page.nodes.push(junction);
  page.wires.push(segmentA, segmentB, branchWire);
}
