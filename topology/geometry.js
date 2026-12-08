import { pointOf } from '../model/draft.js';

// 图纸上的命中容差（与 SVG 同坐标单位）。导线本身较细，留出手选余量。
export const WIRE_TOLERANCE = 7;
// 挂接点必须落在线段内部，与端点至少保留这段距离，避免退化成零长度分段。
const INTERIOR_EPSILON = 1e-6;

function subtract(a, b) {
  return { x: a.x - b.x, y: a.y - b.y };
}

function dot(a, b) {
  return a.x * b.x + a.y * b.y;
}

// 点 p 到线段 a-b 的投影参数 t（裁剪到 [0,1]）、投影点与距离。
export function projectOnSegment(p, a, b) {
  const ab = subtract(b, a);
  const length2 = dot(ab, ab);
  if (length2 === 0) return { t: 0, point: { ...a }, distance: Math.hypot(p.x - a.x, p.y - a.y) };
  const t = Math.min(1, Math.max(0, dot(subtract(p, a), ab) / length2));
  const projected = { x: a.x + ab.x * t, y: a.y + ab.y * t };
  return {
    t,
    point: projected,
    distance: Math.hypot(p.x - projected.x, p.y - projected.y),
  };
}

export function pointOnSegment(p, a, b, tolerance = WIRE_TOLERANCE) {
  const hit = projectOnSegment(p, a, b);
  return hit.distance <= tolerance
    && hit.t >= -INTERIOR_EPSILON && hit.t <= 1 + INTERIOR_EPSILON;
}

// 投影点是否严格位于线段内部（不含两端）。挂接不允许落在端点上。
export function strictlyInside(projection) {
  return projection.t > INTERIOR_EPSILON && projection.t < 1 - INTERIOR_EPSILON;
}

function wireEndpoints(nodes, wire) {
  const aNode = nodes.get(wire.a.node);
  const bNode = nodes.get(wire.b.node);
  if (!aNode || !bNode) return undefined;
  return [pointOf(aNode, wire.a.pin), pointOf(bNode, wire.b.pin)];
}

// 返回所有落在命中容差内的导线，按距离从近到远排序，附带精确投影点。
// 交叉点附近会同时返回多根，交由调用方让用户明确选择实际挂接的一根。
export function wireHits(page, nodes, p, tolerance = WIRE_TOLERANCE) {
  const hits = [];
  for (const wire of page.wires) {
    const ends = wireEndpoints(nodes, wire);
    if (!ends) continue;
    const [a, b] = ends;
    const projection = projectOnSegment(p, a, b);
    if (projection.distance <= tolerance && strictlyInside(projection)) {
      hits.push({ wire, point: projection.point, distance: projection.distance, t: projection.t });
    }
  }
  return hits.sort((left, right) => left.distance - right.distance);
}

// 已有的接点是否就位于该投影点（坐标完全一致即复用，避免重复建点）。
export function junctionAt(nodes, p) {
  for (const node of nodes.values()) {
    if (node.kind === 'junction' && node.x === p.x && node.y === p.y) return node;
  }
  return undefined;
}
