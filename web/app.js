import { edit } from '../editor/edit.js';
import { BOARD, keyOf, nodeKey } from '../model/draft.js';
import { symbols, variantImpact } from '../model/symbols.js';
import { drawBoard } from './board.js';
import { wireHits } from '../topology/geometry.js';

const $ = id => document.getElementById(id);
const surface = $('board');
let draft;
let pageId;
let revision;
let selected;
let pending;
// 挂接流程：tapMode 时在图上选导线（交叉处可能有多条候选），
// tapDraft 记住已选定的导线与投影点，再等待选择支路起点引脚。
let tapMode = false;
let tapDraft;
let tapCandidates = [];
let activeSignal;
let checked = null;
let dirty = false;
let saving = false;
let loading = false;
let generation = 0;

function html(tag, label) {
  const node = document.createElement(tag);
  if (label !== undefined) node.textContent = label;
  return node;
}

function input(type, value, label) {
  const node = html('input');
  node.type = type;
  node.value = value;
  node.setAttribute('aria-label', label);
  return node;
}

function button(label, handler, linked = false) {
  const item = html('button', label);
  item.type = 'button';
  if (linked) item.className = 'link';
  item.addEventListener('click', handler);
  return item;
}

function item(child) {
  const row = html('li');
  row.append(child);
  return row;
}

function setOptions(select, choices, selectedValue) {
  select.replaceChildren(...choices.map(([value, label]) => new Option(label, value)));
  if (choices.some(([value]) => value === selectedValue)) select.value = selectedValue;
}

async function api(path, method = 'GET', data) {
  const response = await fetch(path, {
    method,
    ...(data === undefined ? {} : {
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(data),
    }),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error);
  return result;
}

function note(message, error = false) {
  $('notice').textContent = message;
  $('notice').classList.toggle('error', error);
}

function currentPage() {
  return draft.pages.find(page => page.id === pageId);
}

function freshId() {
  return Date.now().toString(36) + '-' + Array.from(crypto.getRandomValues(new Uint32Array(2)),
    value => value.toString(36)).join('-');
}

function controls() {
  $('title').textContent = draft.title;
  $('revision').textContent = 'R' + revision + (dirty ? ' · 未保存' : '');
  $('save').disabled = !dirty || saving || loading;
  $('reload').disabled = saving || loading;
}

function apply(action) {
  if (loading) return false;
  try {
    draft = edit(draft, action);
    dirty = true;
    checked = null;
    $('readback').replaceChildren();
    note('');
    render();
    void review();
    return true;
  } catch (error) {
    note(error.message, true);
    return false;
  }
}

function selectTerminal(node, pin) {
  // 挂接模式下，选引脚意味着指定新支路的起点，而不是普通连线。
  if (tapMode) return chooseBranch(node, pin);
  const end = { node, pin };
  const key = keyOf(pageId, node, pin);
  if (!pending) {
    pending = { end, key };
  } else if (pending.key === key) {
    pending = undefined;
  } else {
    const previous = pending;
    pending = undefined;
    if (!apply({ type: 'connect', page: pageId, wire: { id: freshId(), a: previous.end, b: end } })) {
      pending = previous;
    }
  }
  renderBoard();
  [...surface.querySelectorAll('.socket')].find(dot => dot.dataset.key === key)?.focus();
}

function nodeMap() {
  return new Map(currentPage().nodes.map(node => [node.id, node]));
}

function startTap() {
  tapMode = true;
  tapDraft = undefined;
  tapCandidates = [];
  pending = undefined;
  renderBoard();
  renderInspector();
}

function exitTap() {
  tapMode = false;
  tapDraft = undefined;
  tapCandidates = [];
  renderBoard();
  renderInspector();
}

// 在图纸空白处点按：几何命中该处所有导线，交叉点会给出多条候选。
function handleSurfaceTap(point) {
  const hits = wireHits(currentPage(), nodeMap(), point);
  if (!hits.length) {
    note('这里没有可挂接的导线，请点在导线中段。', true);
    return;
  }
  if (hits.length === 1) return pickWire(hits[0]);
  tapCandidates = hits;
  tapDraft = undefined;
  note('交叉处有多条导线，请在高亮导线中点选要挂接的那一条。');
  renderBoard();
}

function pickWire(hit) {
  tapCandidates = [hit];
  tapDraft = {
    wireId: hit.wire.id,
    point: hit.point,
    branch: undefined,
  };
  note('已选定导线，接点将落在投影点。现在选择支路起点的引脚。');
  renderBoard();
}

function chooseBranch(node, pin) {
  if (!tapDraft) {
    note('请先在图上点选要挂接的导线。', true);
    return;
  }
  const key = keyOf(pageId, node, pin);
  tapDraft.branch = { node, pin };
  const chosen = tapDraft;
  tapMode = false;
  tapCandidates = [];
  tapDraft = undefined;
  const action = {
    type: 'tap-wire',
    page: pageId,
    wireId: chosen.wireId,
    point: chosen.point,
    branch: chosen.branch,
    junction: { id: freshId(), label: '接点 ' + key.split('/').at(-1) },
    segmentIds: { a: freshId(), b: freshId() },
    branchId: freshId(),
  };
  const ok = apply(action);
  if (!ok) {
    // 失败时恢复到挂接选择状态，原线与支路均未落盘，无半段残留。
    tapMode = true;
    tapDraft = chosen;
    tapCandidates = [{ wire: { id: chosen.wireId }, point: chosen.point }];
  }
  renderBoard();
  [...surface.querySelectorAll('.socket')].find(dot => dot.dataset.key === key)?.focus();
}

function renderBoard() {
  const signal = checked?.signals.find(row => row.id === activeSignal);
  drawBoard(surface, currentPage(), {
    selected, pending: pending?.key, active: new Set(signal?.members.map(member => member.key)),
    tapMode,
    candidates: tapCandidates.map(hit => hit.wire.id),
    pendingWireId: tapDraft?.wireId,
    onSurfaceTap: handleSurfaceTap,
    onWirePick: id => {
      const hit = tapCandidates.find(item => item.wire.id === id);
      if (hit) pickWire(hit);
    },
    onNode: id => {
      if (tapMode) return;
      selected = id;
      renderBoard();
      renderInspector();
      $('inspector').querySelector('input')?.focus();
    },
    onTerminal: selectTerminal,
  });
  const selection = $('selection');
  if (tapMode) {
    const text = tapDraft
      ? '已选定导线（橙色），请选择一个引脚作为新支路的起点。 '
      : tapCandidates.length > 1
        ? '交叉处有 ' + tapCandidates.length + ' 条候选导线，请点选要挂接的那一条。 '
        : '挂接模式：请在导线中段（交叉处）点按，选择要挂接的导线。 ';
    selection.replaceChildren(text, button('退出挂接', exitTap));
  } else if (pending) {
    const node = currentPage().nodes.find(node => node.id === pending.end.node);
    selection.replaceChildren('已选择 ' + node.label + '/' + pending.end.pin + '，请选另一端。 ',
      button('取消连线', () => { pending = undefined; renderBoard(); }));
  } else {
    selection.replaceChildren('选择两端以连线。相交的线只有共用端点才相连。 ',
      button('在导线上挂接支路', startTap));
  }
}

function renderInspector() {
  const page = currentPage();
  const node = page.nodes.find(item => item.id === selected);
  const panel = $('inspector');
  if (!node) {
    panel.textContent = '选择图上的图元查看设置。';
    return;
  }
  const form = html('form');
  const label = input('text', node.label, '图元名称');
  label.required = true;
  label.maxLength = 100;
  const rename = html('button', '改名');
  form.append(label, rename);
  form.addEventListener('submit', event => {
    event.preventDefault();
    apply({ type: 'rename-node', page: pageId, id: node.id, label: label.value.trim() });
  });

  const move = html('form');
  const x = input('number', node.x, '横坐标');
  const y = input('number', node.y, '纵坐标');
  for (const [field, max] of [[x, BOARD.width], [y, BOARD.height]]) {
    Object.assign(field, { min: '0', max: String(max), required: true, step: 'any' });
  }
  move.append(x, y, html('button', '移动'));
  move.addEventListener('submit', event => {
    event.preventDefault();
    apply({ type: 'move-node', page: pageId, id: node.id, x: Number(x.value), y: Number(y.value) });
  });
  panel.replaceChildren(html('p', node.label + ' · ' + node.id), form, move);

  if (node.kind === 'symbol') {
    const choices = Object.entries(symbols[node.family]).map(([key, info]) => [key, info.label]);
    const variant = html('select');
    variant.setAttribute('aria-label', '比较符号变体');
    setOptions(variant, choices, node.variant);
    const impact = html('p');
    const detach = input('checkbox', '', '允许拆除所列导线');
    const consent = html('label', '允许拆除所列导线');
    consent.className = 'inline';
    consent.prepend(detach);
    const switchButton = button('应用变体', () => {
      const previous = pending;
      pending = undefined;
      if (!apply({ type: 'switch-variant', page: pageId, id: node.id, variant: variant.value, detach: detach.checked })) {
        pending = previous;
      }
    });
    function compare() {
      const delta = variantImpact(page, node, variant.value);
      const describe = values => values.length ? values.join('、') : '无';
      impact.textContent = '保留 ' + describe(delta.retained) + ' · 新增 ' + describe(delta.added)
        + ' · 移除 ' + describe(delta.removed) + ' · 拆线 ' + describe(delta.detached);
      consent.hidden = delta.detached.length === 0;
      detach.checked = false;
      switchButton.disabled = variant.value === node.variant;
    }
    variant.addEventListener('change', compare);
    compare();
    panel.append(impact, variant, switchButton, consent);
  }
  panel.append(button('删除图元及其连接', () => {
    selected = undefined;
    pending = undefined;
    apply({ type: 'remove-node', page: pageId, id: node.id });
  }));
}

function renderWires() {
  const page = currentPage();
  const label = end => page.nodes.find(node => node.id === end.node).label + '/' + end.pin;
  $('wire-count').textContent = '(' + page.wires.length + ')';
  $('wires').replaceChildren(...page.wires.map(wire => {
    const row = item(label(wire.a) + ' ↔ ' + label(wire.b) + ' ');
    row.append(button('拆线 ' + wire.id, () => apply({ type: 'remove-wire', page: pageId, id: wire.id })));
    return row;
  }));
}

function renderAliases() {
  const choices = draft.pages.flatMap(page => page.nodes.filter(node => node.kind === 'bus')
    .map(node => [nodeKey(page.id, node.id), page.title + ' / ' + node.label + ' (' + node.width + ' 位)']));
  const form = $('alias-form');
  for (const name of ['left', 'right']) {
    const select = form.elements.namedItem(name);
    setOptions(select, choices, select.value);
  }
  form.querySelector('button').disabled = choices.length < 2;
  const labels = new Map(choices);
  $('aliases').replaceChildren(...draft.aliases.map(({ id, left, right }) => {
    const row = item(labels.get(nodeKey(left.page, left.node)) + ' ↔ ' + labels.get(nodeKey(right.page, right.node)) + ' ');
    row.append(button('解除 ' + id, () => apply({ type: 'remove-alias', id })));
    return row;
  }));
}

function locate(key) {
  const [page, node] = key.split('/');
  pageId = page;
  selected = node;
  pending = undefined;
  tapMode = false;
  tapDraft = undefined;
  tapCandidates = [];
  render();
  [...surface.querySelectorAll('.socket')].find(dot => dot.dataset.key === key)?.focus();
}

function renderMembers() {
  const signal = checked?.signals.find(row => row.id === activeSignal);
  const titles = new Map(draft.pages.map(page => [page.id, page.title]));
  $('members').replaceChildren(...(signal?.members ?? []).map(member => item(button(
    titles.get(member.page) + ' / ' + member.label + ' / ' + member.pin, () => locate(member.key), true))));
}

function renderReview() {
  const signals = checked?.signals ?? [];
  const issues = checked?.issues ?? [];
  $('issue-count').textContent = checked ? '(' + issues.length + ')' : '';
  $('issues').replaceChildren(...issues.map(issue => item(button(
    issue.message, () => locate(issue.members[0]), true))));
  setOptions($('signals'), signals.map(signal => [signal.id,
    signal.label + ' · ' + signal.members.length + ' 端 · ' + signal.id]), activeSignal);
  activeSignal = $('signals').value;
  renderMembers();
}

function render() {
  controls();
  setOptions($('pages'), draft.pages.map(page => [page.id, page.title]), pageId);
  renderReview();
  renderBoard();
  renderInspector();
  renderWires();
  renderAliases();
}

async function review() {
  const request = ++generation;
  try {
    const result = await api('/api/review', 'POST', draft);
    if (request !== generation) return;
    checked = result;
    renderReview();
    const focusKey = document.activeElement?.dataset.key;
    renderBoard();
    if (focusKey) {
      [...surface.querySelectorAll('.socket')].find(dot => dot.dataset.key === focusKey)?.focus();
    }
  } catch (error) {
    if (request === generation) note(error.message, true);
  }
}

async function open() {
  loading = true;
  try {
    const state = await api('/api/draft');
    ({ draft, revision } = state);
    if (!draft.pages.some(page => page.id === pageId)) pageId = draft.pages[0].id;
    selected = undefined;
    pending = undefined;
    tapMode = false;
    tapDraft = undefined;
    tapCandidates = [];
    checked = null;
    dirty = false;
    $('readback').replaceChildren();
    note('已打开 R' + revision);
    render();
    await review();
  } catch (error) {
    note(error.message, true);
  } finally {
    loading = false;
    if (draft) controls();
  }
}

$('reload').addEventListener('click', () => {
  if (!dirty || window.confirm('放弃尚未保存的修改并重开？')) {
    $('reload').disabled = true;
    $('save').disabled = true;
    void open();
  }
});
$('save').addEventListener('click', async () => {
  if (saving || !dirty) return;
  saving = true;
  controls();
  const submitted = draft;
  try {
    const state = await api('/api/draft', 'PUT', { draft: submitted, revision });
    revision = state.revision;
    dirty = draft !== submitted;
    $('readback').replaceChildren();
    note('已保存 R' + revision);
  } catch (error) {
    note(error.message, true);
  } finally {
    saving = false;
    controls();
  }
});
$('pages').addEventListener('change', event => {
  pageId = event.target.value;
  pending = undefined;
  selected = undefined;
  tapMode = false;
  tapDraft = undefined;
  tapCandidates = [];
  render();
});
$('signals').addEventListener('change', event => {
  activeSignal = event.target.value;
  renderMembers();
  renderBoard();
});
$('page-form').addEventListener('submit', event => {
  event.preventDefault();
  const form = event.currentTarget;
  const id = freshId();
  if (!draft || !apply({ type: 'add-page', id, title: new FormData(form).get('title').trim() })) return;
  form.reset();
  pageId = id;
  selected = undefined;
  pending = undefined;
  render();
});
$('node-form').addEventListener('change', event => {
  if (event.target.name === 'kind') $('width-field').hidden = event.target.value !== 'bus';
});
$('node-form').addEventListener('submit', event => {
  event.preventDefault();
  if (!draft) return;
  const fields = new FormData(event.currentTarget);
  const family = fields.get('kind');
  const isSymbol = Object.hasOwn(symbols, family);
  const offset = currentPage().nodes.length % 6;
  const node = {
    id: freshId(), kind: isSymbol ? 'symbol' : family, label: fields.get('label').trim(),
    x: 100 + offset * 115, y: 375,
    ...(isSymbol ? { family, variant: 'plain' } : {}),
    ...(family === 'bus' ? { width: Number(fields.get('width')) } : {}),
  };
  if (!apply({ type: 'add-node', page: pageId, node })) return;
  event.currentTarget.elements.namedItem('label').value = '';
  selected = node.id;
  render();
});
$('alias-form').addEventListener('submit', event => {
  event.preventDefault();
  if (!draft) return;
  const fields = new FormData(event.currentTarget);
  const [left, right] = ['left', 'right'].map(name => {
    const [page, node] = fields.get(name).split('/');
    return { page, node };
  });
  apply({ type: 'add-alias', alias: { id: freshId(), left, right } });
});
$('table-file').addEventListener('change', async event => {
  const picker = event.currentTarget;
  const file = picker.files[0];
  picker.value = '';
  if (!file) return;
  const target = $('readback');
  target.textContent = '正在回读…';
  try {
    if (file.size > 16 * 1024 * 1024) throw new Error('文件过大');
    const result = await api('/api/readback', 'POST', JSON.parse(await file.text()));
    target.replaceChildren(html('p', '文件 R' + result.importedRevision + ' 对已保存 R'
      + result.currentRevision + (result.matches ? ' · 信号与问题相符' : ' · 有差异')));
    const groups = [
      ['新增信号', result.added], ['移除信号', result.removed],
      ['改名或成员说明变化', result.changed.map(change => change.after)],
      ['新增问题', result.issuesAdded], ['解除问题', result.issuesRemoved],
    ];
    const rows = groups.flatMap(([label, list]) => list.map(entry =>
      item(label + ' · ' + (entry.id ? entry.label + ' / ' + entry.id : entry.message + ' / ' + entry.subject))));
    if (rows.length) {
      const list = html('ul');
      list.append(...rows);
      target.append(list);
    }
  } catch (error) {
    target.textContent = '回读失败 · ' + error.message;
  }
});
$('save').disabled = true;
$('reload').disabled = true;
void open();
