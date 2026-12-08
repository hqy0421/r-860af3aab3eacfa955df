import { keyOf, pointOf } from '../model/draft.js';
import { terminals } from '../model/symbols.js';

function element(name, attributes = {}, content) {
  const node = document.createElementNS('http://www.w3.org/2000/svg', name);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
  if (content !== undefined) node.textContent = content;
  return node;
}

function button(node, label, callback) {
  node.setAttribute('tabindex', '0');
  node.setAttribute('role', 'button');
  node.setAttribute('aria-label', label);
  node.addEventListener('click', callback);
  node.addEventListener('keydown', event => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      callback();
    }
  });
}

function background() {
  const defs = element('defs');
  const grid = element('pattern', { id: 'paper-grid', width: 20, height: 20, patternUnits: 'userSpaceOnUse' });
  grid.append(element('circle', { cx: 1, cy: 1, r: 1, fill: '#d1dbcd' }));
  defs.append(grid);
  return [defs, element('rect', { width: '100%', height: '100%', fill: 'url(#paper-grid)' })];
}

function shape(node) {
  if (node.kind === 'symbol') {
    return element('rect', { class: 'shape', x: -40, y: -17, width: 80, height: 34, rx: 6 });
  }
  if (node.kind === 'bus') {
    const height = node.width * 14 + 8;
    return element('rect', { class: 'shape', x: -16, y: -height / 2, width: 32, height, rx: 4 });
  }
  if (node.kind === 'port') {
    return element('path', { class: 'shape', d: 'M -22 0 L 0 -14 L 22 0 L 0 14 Z' });
  }
  if (node.kind === 'tag') {
    return element('path', { class: 'shape', d: 'M -18 -13 H 18 V 7 H 5 L 0 13 L -5 7 H -18 Z' });
  }
  return element('circle', { class: 'shape', cx: 0, cy: 0, r: 9 });
}

export function drawBoard(svg, page, options) {
  const layer = [...background()];
  const nodes = new Map(page.nodes.map(node => [node.id, node]));
  const candidates = new Set(options.candidates ?? []);
  const toSvgPoint = event => {
    const matrix = svg.getScreenCTM();
    const point = svg.createSVGPoint();
    point.x = event.clientX;
    point.y = event.clientY;
    return point.matrixTransform(matrix.inverse());
  };
  const wireLabel = wire => {
    const name = end => (nodes.get(end.node)?.label ?? end.node) + '/' + end.pin;
    return '导线 ' + name(wire.a) + ' 至 ' + name(wire.b);
  };
  for (const wire of page.wires) {
    const a = pointOf(nodes.get(wire.a.node), wire.a.pin);
    const b = pointOf(nodes.get(wire.b.node), wire.b.pin);
    const attributes = { class: 'wire', x1: a.x, y1: a.y, x2: b.x, y2: b.y };
    if (options.pendingWireId === wire.id) attributes.class += ' picked';
    layer.push(element('line', attributes));
    // 挂接模式下，几何命中的候选导线提供一条加宽、可点选的透明热区。
    if (options.tapMode && candidates.has(wire.id)) {
      const hit = element('line', {
        class: 'wire-hit', x1: a.x, y1: a.y, x2: b.x, y2: b.y,
        'data-wire': wire.id, 'aria-label': wireLabel(wire),
      });
      button(hit, wireLabel(wire), event => {
        event.stopPropagation();
        options.onWirePick?.(wire.id);
      });
      layer.push(hit);
    }
  }
  for (const node of page.nodes) {
    const group = element('g', {
      class: node.id === options.selected ? 'symbol selected' : 'symbol',
      transform: 'translate(' + node.x + ' ' + node.y + ')',
    });
    const body = shape(node);
    button(body, '图元 ' + node.label + ' ' + node.id, () => options.onNode(node.id));
    const y = node.kind === 'bus' ? -(node.width * 14 + 8) / 2 - 7 : -24;
    group.append(body, element('text', { x: 0, y, 'text-anchor': 'middle', 'font-size': 13 }, node.label));
    for (const pin of terminals(node)) {
      const key = keyOf(page.id, node.id, pin.id);
      const state = options.pending === key ? ' pending' : options.active.has(key) ? ' active' : '';
      const dot = element('circle', { class: 'socket' + state, cx: pin.dx, cy: pin.dy, r: 5.4, 'data-key': key });
      const label = node.label + ' · ' + pin.id;
      dot.append(element('title', {}, label));
      button(dot, '端点 ' + label + ' ' + node.id, () => options.onTerminal(node.id, pin.id));
      group.append(dot);
      if (node.kind === 'bus') {
        group.append(element('text', { x: 5, y: pin.dy + 3, 'font-size': 9 }, pin.id));
      }
    }
    layer.push(group);
  }
  svg.replaceChildren(...layer);
  // 根元素在重绘间持久存在，用 onclick 单次赋值覆盖旧闭包，避免监听器累积。
  if (options.tapMode) {
    svg.classList.add('tap-mode');
    svg.onclick = event => {
      // 命中热区或图元端点时由各自的处理器负责，避免重复触发。
      if (event.target.closest('.wire-hit, .socket, .shape')) return;
      const p = toSvgPoint(event);
      options.onSurfaceTap?.({ x: p.x, y: p.y });
    };
  } else {
    svg.classList.remove('tap-mode');
    svg.onclick = null;
  }
}
