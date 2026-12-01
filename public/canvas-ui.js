'use strict';
// canvas-ui.js — SVG-based canvas UI for Factory Studio
// Requires canvas-model.js to be loaded first (sets window globals).

/**
 * Pure function: derive display text and CSS class from a /api/factory/check response.
 * @param {{ ok: boolean, output?: string }} data
 * @returns {{ text: string, className: string }}
 */
function formatCheckResult(data) {
  if (data.ok) {
    return { text: '\u2714 Accepted', className: 'ok' };
  }
  const detail = (data.output || '').trim();
  return {
    text: detail ? '\u2718 Not accepted: ' + detail : '\u2718 Not accepted',
    className: 'err'
  };
}

/**
 * Pure function: derive display text and CSS class from a factory run/stop response.
 * @param {string}  action   One of 'run', 'stop'
 * @param {{ ok: boolean, output?: string, error?: string }} data
 * @returns {{ text: string, className: string }}
 */
function formatRunStatus(action, data) {
  if (data && data.ok) {
    const labels = { run: 'Started \u2713', stop: 'Stopped \u2713' };
    return { text: labels[action] || 'OK \u2713', className: 'ok' };
  }
  const detail = (data && (data.error || data.output) || '').trim();
  const labels = { run: 'Run failed', stop: 'Stop failed' };
  const prefix = labels[action] || 'Failed';
  return {
    text: detail ? prefix + ': ' + detail : prefix,
    className: 'err'
  };
}

/* ── Node / connection colour palette (light mode) ─────────────────────────── */
const COLORS = {
  start:     { fill: '#dcfce7', stroke: '#16a34a', text: '#14532d' },
  finish:    { fill: '#fee2e2', stroke: '#dc2626', text: '#7f1d1d' },
  planner:   { fill: '#dbeafe', stroke: '#2563eb', text: '#1e3a8a' },
  doer:      { fill: '#f3e8ff', stroke: '#7c3aed', text: '#4c1d95' },
  validator: { fill: '#fef3c7', stroke: '#d97706', text: '#78350f' }
};

/* ── Export seam (Node.js / tests) ─────────────────────────────────────────── */
if (typeof module !== 'undefined' && module.exports) {
  module.exports = { formatCheckResult, formatRunStatus, COLORS };
}

/* istanbul ignore next */
if (typeof document !== 'undefined') (function () {
  /* ── constants ─────────────────────────────────────────────────────────── */
  const PORT_R = 6; // port circle radius

  const NODE_RX = { start: 22, finish: 22, planner: 8, doer: 8, validator: 8 };

  /* ── model & DOM refs ──────────────────────────────────────────────────── */
  const model = new CanvasModel();
  const svg   = document.getElementById('canvas');
  const connLayer = document.getElementById('connections-layer');
  const nodeLayer = document.getElementById('nodes-layer');
  const tempLine  = document.getElementById('temp-connection');

  /* ── interaction state ─────────────────────────────────────────────────── */
  let draggingNode       = null;   // { id, offsetX, offsetY } — single-node drag (or primary in group)
  let draggingGroup      = null;   // { startPos: {x,y}, snapshots: Map<id, {x,y}> } — group move
  let connectingFrom     = null;   // { nodeId, x, y }
  let selectedNodeId     = null;
  let selectedNodeIds    = new Set();  // multi-selection from rubber-band
  let selectedConnId     = null;
  let hoveredConnId      = null;   // the connection under the pointer, whose label shows
  let mousedownWasOnNode = false;  // set by onNodeMousedown; cleared after the subsequent click
  let justRubberBanded   = false;  // a rubber band just ended; its click must not deselect
  let mousedownWasOnConn = false;  // set when a line is pressed; its click must not deselect
  let lastMousedown      = { id: null, at: 0 }; // for telling a double click on a node
  // Rubber-band selection state
  let rubberBand         = null;   // null | { startX, startY, x, y, w, h }

  /* ── geometry helpers ──────────────────────────────────────────────────── */
  function outPortPos(node) {
    const w = NODE_W[node.type] || 150;
    return { x: node.x + w, y: node.y + NODE_H / 2 };
  }

  function inPortPos(node) {
    return { x: node.x, y: node.y + NODE_H / 2 };
  }

  function clientToSVG(cx, cy) {
    const r = svg.getBoundingClientRect();
    return { x: cx - r.left, y: cy - r.top };
  }

  /* ── SVG element factory ───────────────────────────────────────────────── */
  function el(tag, attrs = {}) {
    const e = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
    return e;
  }

  /* ── connection geometry ───────────────────────────────────────────────── */
  // A forward connection (target to the right) is a cubic bezier between the
  // ports that bows gently. A loop back (target to the left, as from a
  // validator to the planner) leaves the port, turns down, runs straight back
  // under the nodes and comes up into the target from below; a longer way
  // back runs deeper, so two loops from one node stay apart.
  function isBackwards(x1, x2) {
    return x2 < x1;
  }

  function loopDepth(x1, x2) {
    return NODE_H + 40 + Math.min(120, Math.abs(x1 - x2) * 0.15);
  }

  // route gives a connection's path and the point to hang its label on.
  // op is the source's out port, ip the target's in port, to the target.
  function route(op, ip, to) {
    if (!isBackwards(op.x, ip.x)) {
      // Half the gap, so a short hop between neighbours stays a short hop
      const dx  = Math.max(Math.min(Math.abs(ip.x - op.x) * 0.5, 80), 10);
      const P1x = op.x + dx, P2x = ip.x - dx;
      return {
        d:   `M ${op.x} ${op.y} C ${P1x} ${op.y}, ${P2x} ${ip.y}, ${ip.x} ${ip.y}`,
        mid: { x: (op.x + 3 * P1x + 3 * P2x + ip.x) / 8, y: (op.y + ip.y) / 2 }
      };
    }
    const w   = NODE_W[to.type] || 150;
    const ex  = to.x + w / 2;            // up into the target's bottom edge
    const ey  = to.y + NODE_H;
    const d   = op.y + loopDepth(op.x, ip.x);
    const r   = 40;
    return {
      d: `M ${op.x} ${op.y} C ${op.x + r} ${op.y}, ${op.x + r} ${d}, ${op.x} ${d} ` +
         `L ${ex + r} ${d} Q ${ex} ${d}, ${ex} ${d - r} L ${ex} ${ey}`,
      mid: { x: (op.x + ex) / 2, y: d }
    };
  }

  /* ── render ────────────────────────────────────────────────────────────── */
  function render() {
    renderConnections();
    renderNodes();
  }

  function renderNodes() {
    nodeLayer.innerHTML = '';
    for (const node of model.nodes.values()) {
      nodeLayer.appendChild(buildNodeEl(node));
    }
    // Draw rubber-band rectangle
    if (rubberBand) {
      const rx = rubberBand.w >= 0 ? rubberBand.x : rubberBand.x + rubberBand.w;
      const ry = rubberBand.h >= 0 ? rubberBand.y : rubberBand.y + rubberBand.h;
      nodeLayer.appendChild(el('rect', {
        x: rx, y: ry,
        width:  Math.abs(rubberBand.w),
        height: Math.abs(rubberBand.h),
        fill: 'rgba(59,130,246,0.08)',
        stroke: '#3b82f6',
        'stroke-width': 1,
        'stroke-dasharray': '4,3',
        'pointer-events': 'none'
      }));
    }
  }

  function renderConnections() {
    connLayer.innerHTML = '';
    for (const conn of model.connections.values()) {
      const from = model.nodes.get(conn.from);
      const to   = model.nodes.get(conn.to);
      if (!from || !to) continue;
      connLayer.appendChild(buildConnEl(conn, outPortPos(from), inPortPos(to), to));
    }
  }

  /* ── build node SVG group ──────────────────────────────────────────────── */
  function buildNodeEl(node) {
    const g  = el('g', { 'data-id': node.id, class: 'node-group' });
    const w  = NODE_W[node.type] || 150;
    const c  = COLORS[node.type] || COLORS.doer;
    const rx = NODE_RX[node.type] || 8;

    // Selection ring (single or multi-select)
    const isSelected = node.id === selectedNodeId || selectedNodeIds.has(node.id);
    if (isSelected) {
      g.appendChild(el('rect', {
        x: node.x - 3, y: node.y - 3,
        width: w + 6, height: NODE_H + 6,
        rx: rx + 3, ry: rx + 3,
        fill: 'none', stroke: '#3b82f6', 'stroke-width': 2,
        'stroke-dasharray': '4,3', 'pointer-events': 'none'
      }));
    }

    // Body
    const body = el('rect', {
      x: node.x, y: node.y, width: w, height: NODE_H,
      rx, ry: rx,
      fill: c.fill, stroke: c.stroke, 'stroke-width': 1.5,
      cursor: 'grab'
    });
    g.appendChild(body);

    // Label
    const label = node.label || node.subtype || node.type;
    const txt = el('text', {
      x: node.x + w / 2, y: node.y + NODE_H / 2 + 5,
      'text-anchor': 'middle',
      fill: c.text,
      'font-size': '13',
      'font-family': 'system-ui, sans-serif',
      'pointer-events': 'none'
    });
    txt.textContent = label;
    g.appendChild(txt);

    // Input port (all except start)
    if (node.type !== 'start') {
      const ip = inPortPos(node);
      g.appendChild(el('circle', {
        cx: ip.x, cy: ip.y, r: PORT_R,
        fill: '#ffffff', stroke: c.stroke, 'stroke-width': 2,
        class: 'port in-port', 'data-node': node.id, 'data-port': 'in',
        cursor: 'crosshair'
      }));
    }

    // Output port (all except finish)
    if (node.type !== 'finish') {
      const op = outPortPos(node);
      const outPort = el('circle', {
        cx: op.x, cy: op.y, r: PORT_R,
        fill: '#ffffff', stroke: c.stroke, 'stroke-width': 2,
        class: 'port out-port', 'data-node': node.id, 'data-port': 'out',
        cursor: 'crosshair'
      });
      const startConnecting = e => {
        if (e.button !== 0) return;
        e.stopPropagation();
        e.preventDefault();
        const p = outPortPos(node);
        connectingFrom = { nodeId: node.id };
        tempLine.setAttribute('x1', p.x);
        tempLine.setAttribute('y1', p.y);
        tempLine.setAttribute('x2', p.x);
        tempLine.setAttribute('y2', p.y);
        tempLine.setAttribute('visibility', 'visible');
      };
      outPort.addEventListener('mousedown', startConnecting);
      g.appendChild(outPort);
      // An invisible, larger target around the port, so dragging a
      // connection out does not need pixel-perfect aim
      const grab = el('circle', {
        cx: op.x, cy: op.y, r: PORT_R * 2.5,
        fill: 'transparent', class: 'port', 'data-node': node.id, 'data-port': 'out',
        cursor: 'crosshair'
      });
      grab.addEventListener('mousedown', startConnecting);
      g.appendChild(grab);
    }

    // Drag — mousedown on body or label
    body.addEventListener('mousedown', e => onNodeMousedown(e, node.id));

    return g;
  }

  /* ── start group drag ──────────────────────────────────────────────────── */
  function startGroupDrag(nodeIds, pointerPos) {
    const snapshots = new Map();
    for (const id of nodeIds) {
      const n = model.nodes.get(id);
      if (n) snapshots.set(id, { x: n.x, y: n.y });
    }
    draggingGroup = { startPos: { x: pointerPos.x, y: pointerPos.y }, snapshots };
  }

  /* ── build connection SVG group ────────────────────────────────────────── */
  function buildConnEl(conn, op, ip, to) {
    const g    = el('g', { 'data-cid': conn.id, class: 'conn-group' });
    const sel  = conn.id === selectedConnId;
    const { d, mid } = route(op, ip, to);

    g.appendChild(el('path', {
      d, stroke: sel ? '#3b82f6' : '#94a3b8',
      'stroke-width': sel ? 2.5 : 2,
      fill: 'none', 'marker-end': 'url(#arrowhead)',
      'pointer-events': 'none'
    }));

    // Wide invisible hit area
    const hit = el('path', {
      d, stroke: 'transparent', 'stroke-width': 14, fill: 'none', cursor: 'pointer',
      'pointer-events': 'stroke'
    });
    g.appendChild(hit);

    // Label: only while the pointer is over the line or the line is selected
    if (conn.label && connectionLabelVisible(conn.id === hoveredConnId, sel)) {
      const lw    = Math.min(Math.max(conn.label.length * 7 + 16, 60), 160);
      g.appendChild(el('rect', {
        x: mid.x - lw / 2, y: mid.y - 10,
        width: lw, height: 20, rx: 4,
        fill: '#f1f5f9', stroke: '#cbd5e1', 'stroke-width': 1,
        'pointer-events': 'none'
      }));
      const lt = el('text', {
        x: mid.x, y: mid.y + 5,
        'text-anchor': 'middle',
        fill: '#334155', 'font-size': '11',
        'font-family': 'system-ui, sans-serif',
        'pointer-events': 'none'
      });
      lt.textContent = conn.label;
      g.appendChild(lt);
    }

    hit.addEventListener('mouseenter', () => { hoveredConnId = conn.id; renderConnections(); });
    hit.addEventListener('mouseleave', () => { if (hoveredConnId === conn.id) { hoveredConnId = null; renderConnections(); } });
    // Select on the press, not the click: a real click moves a pixel or two
    // between press and release, and a redraw in between would take the
    // line out from under the pointer before the click arrives.
    hit.addEventListener('mousedown', e => {
      if (e.button !== 0) return;
      e.stopPropagation();
      e.preventDefault();
      mousedownWasOnConn = true;
      selectedConnId  = conn.id;
      selectedNodeId  = null;
      selectedNodeIds = new Set();
      closeEditPanel();
      render();
      // Show inline label editor where the label hangs on this connection
      showConnLabelInput(conn.id, mid.x, mid.y);
    });
    hit.addEventListener('click', e => e.stopPropagation());

    return g;
  }

  /* ── node drag ─────────────────────────────────────────────────────────── */
  function onNodeMousedown(e, nodeId) {
    if (e.button !== 0) return;
    if (connectingFrom) return; // connecting mode takes priority
    e.stopPropagation();
    e.preventDefault();
    mousedownWasOnNode = true;
    selectedConnId = null;
    const pos  = clientToSVG(e.clientX, e.clientY);

    // A second press on the same node within 400ms is a double click: open
    // its settings. The nodes are redrawn on every press, so the browser's
    // own dblclick event cannot be relied on to land on the node.
    const now = Date.now();
    const isDouble = lastMousedown.id === nodeId && now - lastMousedown.at < 400;
    lastMousedown = { id: nodeId, at: now };
    if (isDouble) {
      selectedNodeIds = new Set();
      selectedNodeId = nodeId;
      render();
      openEditPanel(nodeId);
      return;
    }

    // If the clicked node is part of the multi-selection, start a group drag
    if (selectedNodeIds.has(nodeId) && selectedNodeIds.size > 1) {
      // Keep multi-selection; mark this node as primary for single-node selection fallback
      selectedNodeId = nodeId;
      startGroupDrag(selectedNodeIds, pos);
    } else {
      // Single node click: clear multi-selection, select this node
      selectedNodeIds = new Set();
      selectedNodeId = nodeId;
      const node = model.nodes.get(nodeId);
      draggingNode = { id: nodeId, offsetX: pos.x - node.x, offsetY: pos.y - node.y };
    }
    render();
  }

  svg.addEventListener('mousemove', e => {
    const pos = clientToSVG(e.clientX, e.clientY);
    if (draggingNode) {
      model.moveNode(draggingNode.id, pos.x - draggingNode.offsetX, pos.y - draggingNode.offsetY);
      render();
    } else if (draggingGroup) {
      const dx = pos.x - draggingGroup.startPos.x;
      const dy = pos.y - draggingGroup.startPos.y;
      for (const [id, snap] of draggingGroup.snapshots) {
        model.moveNode(id, snap.x + dx, snap.y + dy);
      }
      render();
    } else if (rubberBand) {
      rubberBand.w = pos.x - rubberBand.x;
      rubberBand.h = pos.y - rubberBand.y;
      render();
    }
    if (connectingFrom) {
      tempLine.setAttribute('x2', pos.x);
      tempLine.setAttribute('y2', pos.y);
    }
  });

  svg.addEventListener('mouseup', e => {
    if (connectingFrom) {
      const target = e.target.closest && e.target.closest('[data-id]');
      const dropNodeId = target ? target.getAttribute('data-id') : null;
      const result = resolveConnectionDrop(connectingFrom.nodeId, dropNodeId, model);
      if (result.create) {
        try {
          model.addConnection(connectingFrom.nodeId, result.toId);
        } catch (_err) {
          // addConnection validates; ignore invalid attempts
        }
      }
      connectingFrom = null;
      tempLine.setAttribute('visibility', 'hidden');
    }
    if (rubberBand) {
      // Finalise rubber-band: select nodes whose centre is inside the rect
      const ids = model.nodesInRect(rubberBand.x, rubberBand.y, rubberBand.w, rubberBand.h);
      if (ids.length > 0) {
        selectedNodeIds = new Set(ids);
        selectedNodeId  = null;
        selectedConnId  = null;
        justRubberBanded = true;
      }
      rubberBand = null;
    }
    draggingNode  = null;
    draggingGroup = null;
    render();
  });

  /* ── rubber-band start (canvas background mousedown) ──────────────────── */
  svg.addEventListener('mousedown', e => {
    if (e.button !== 0) return;
    const isPort     = e.target.classList && e.target.classList.contains('port');
    const insideNode = e.target.closest && e.target.closest('[data-id]');
    const onConn     = e.target.closest && e.target.closest('.conn-group');
    // Only start rubber-band when pressing on empty canvas (not on a node, port or line)
    if (!insideNode && !isPort && !onConn && !connectingFrom) {
      const pos = clientToSVG(e.clientX, e.clientY);
      rubberBand = { x: pos.x, y: pos.y, w: 0, h: 0 };
      selectedNodeId  = null;
      selectedNodeIds = new Set();
      selectedConnId  = null;
    }
  });

  /* ── unified click handler ─────────────────────────────────────────────── */
  // The nodes are redrawn between mousedown and click, so the click's target
  // may no longer be the node that was pressed: mousedownWasOnNode says so.
  svg.addEventListener('click', e => {
    const isPort     = e.target.classList && e.target.classList.contains('port');
    const insideNode = (e.target.closest && e.target.closest('[data-id]')) || mousedownWasOnNode;
    mousedownWasOnNode = false;
    if (justRubberBanded) { justRubberBanded = false; return; }
    if (mousedownWasOnConn) { mousedownWasOnConn = false; return; }

    // Port clicks are handled via the mousedown/mouseup drag gesture — skip here.
    if (isPort) return;

    // Background click (not on a port, connection, or node body) → deselect
    if (!insideNode) {
      selectedNodeId  = null;
      selectedNodeIds = new Set();
      selectedConnId  = null;
      hideConnLabelInput();
      closeEditPanel();
      render();
    }
  });

  /* ── keyboard ──────────────────────────────────────────────────────────── */
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') {
      connectingFrom = null;
      tempLine.setAttribute('visibility', 'hidden');
    }
    if (e.key === 'Delete' || e.key === 'Backspace') {
      // Don't fire when typing in an input/textarea
      if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA' || e.target.isContentEditable) return;
      if (selectedNodeIds.size > 0) {
        model.removeNodes(Array.from(selectedNodeIds));
        selectedNodeIds = new Set();
        selectedNodeId  = null;
        closeEditPanel();
        render();
      } else if (selectedNodeId) {
        model.removeNode(selectedNodeId);
        selectedNodeId = null;
        closeEditPanel();
        render();
      } else if (selectedConnId) {
        model.removeConnection(selectedConnId);
        selectedConnId = null;
        render();
      }
    }
  });

  /* ── palette drag & drop ───────────────────────────────────────────────── */
  document.querySelectorAll('.palette-item').forEach(item => {
    item.addEventListener('dragstart', e => {
      e.dataTransfer.setData('text/plain', item.dataset.type);
      e.dataTransfer.effectAllowed = 'copy';
    });
  });

  const container = document.getElementById('canvas-container');

  container.addEventListener('dragover', e => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  });

  container.addEventListener('drop', e => {
    e.preventDefault();
    const type = e.dataTransfer.getData('text/plain');
    if (!type || !NODE_TYPES.includes(type)) return;
    // start and finish are not placed manually; they are added automatically on Save
    if (type === 'start' || type === 'finish') return;
    const pos = clientToSVG(e.clientX, e.clientY);
    const w   = NODE_W[type] || 150;
    try {
      model.addNode(type, pos.x - w / 2, pos.y - NODE_H / 2);
    } catch (err) {
      showStatus(err.message, true);
      return;
    }
    render();
  });

  /* ── inline connection-label editor ─────────────────────────────────────── */
  const connLabelWrap = document.createElement('div');
  connLabelWrap.style.cssText = [
    'position:absolute',
    'display:none',
    'z-index:10',
    'transform:translate(-50%,-50%)',
    'background:#fff',
    'border:1px solid #94a3b8',
    'border-radius:4px',
    'box-shadow:0 2px 6px rgba(0,0,0,0.12)',
    'padding:2px 4px'
  ].join(';');

  const connLabelInput = document.createElement('input');
  connLabelInput.type = 'text';
  connLabelInput.placeholder = 'label (empty = any result)';
  connLabelInput.style.cssText = [
    'border:none',
    'outline:none',
    'font-size:11px',
    'font-family:system-ui,sans-serif',
    'color:#334155',
    'width:160px',
    'background:transparent'
  ].join(';');
  connLabelWrap.appendChild(connLabelInput);
  // A button to remove the connection, beside its label
  const connDelete = document.createElement('button');
  connDelete.type = 'button';
  connDelete.textContent = '\u2715';
  connDelete.title = 'Remove this connection';
  connDelete.style.cssText = 'border:none;background:transparent;color:#64748b;cursor:pointer;font-size:12px;padding:0 2px 0 6px';
  connLabelWrap.appendChild(connDelete);

  function removeSelectedConnection() {
    if (selectedConnId && model.connections.has(selectedConnId)) {
      model.removeConnection(selectedConnId);
    }
    selectedConnId = null;
    hideConnLabelInput();
    render();
  }

  connDelete.addEventListener('mousedown', e => e.preventDefault()); // keep the input's blur from firing first
  connDelete.addEventListener('click', removeSelectedConnection);
  container.appendChild(connLabelWrap);

  function showConnLabelInput(connId, svgX, svgY) {
    const conn = model.connections.get(connId);
    if (!conn) return;
    connLabelInput.value = conn.label || '';
    connLabelInput._connId = connId;
    connLabelWrap.style.left = svgX + 'px';
    connLabelWrap.style.top  = svgY + 'px';
    connLabelWrap.style.display = 'block';
    connLabelInput.focus();
    connLabelInput.select();
  }

  function hideConnLabelInput() {
    connLabelWrap.style.display = 'none';
    connLabelInput._connId = null;
  }

  connLabelInput.addEventListener('input', () => {
    const cid = connLabelInput._connId;
    if (!cid || !model.connections.has(cid)) return;
    model.updateConnectionLabel(cid, connLabelInput.value);
    renderConnections();
  });

  // Commit on Enter or Escape; label was already updated live on each keystroke
  // Enter or Escape closes the editor and leaves the line selected, so
  // Delete removes it; Delete or Backspace on an empty label removes it too.
  connLabelInput.addEventListener('keydown', e => {
    if (e.key === 'Enter' || e.key === 'Escape') {
      hideConnLabelInput();
      render();
      svg.focus && svg.focus();
      e.preventDefault();
      e.stopPropagation();
    } else if ((e.key === 'Delete' || e.key === 'Backspace') && connLabelInput.value === '') {
      removeSelectedConnection();
      e.preventDefault();
      e.stopPropagation();
    }
  });

  connLabelInput.addEventListener('blur', () => {
    hideConnLabelInput();
  });

  /* ── template buttons ──────────────────────────────────────────────────── */
  for (const [name, title] of Object.entries(TEMPLATES)) {
    const button = document.getElementById('tpl-' + name);
    if (!button) continue;
    button.addEventListener('click', () => {
      if (model.nodes.size > 0) {
        if (!confirm(`Replace the current canvas with the ${title.toLowerCase()} template?`)) return;
      }
      // Centre the template in the visible canvas
      const rect = svg.getBoundingClientRect();
      const canvasW = rect.width  || 800;
      const canvasH = rect.height || 600;
      const spx = 200;
      const spy = 110;
      const totalW = 4 * spx + (NODE_W.finish || 100);
      const startX = Math.max(40, (canvasW - totalW) / 2);
      const startY = Math.max(40, (canvasH - spy - NODE_H) / 2);
      selectedNodeId = null;
      selectedConnId = null;
      connectingFrom = null;
      tempLine.setAttribute('visibility', 'hidden');
      model.loadTemplate(name, { startX, startY, spacingX: spx, spacingY: spy });
      render();
    });
  }

  /* ── edit panel ──────────────────────────────────────── */
  const editPanel       = document.getElementById('edit-panel');
  const epTitle         = document.getElementById('ep-title');
  const epClose         = document.getElementById('ep-close');
  const epName          = document.getElementById('ep-name');
  const epSeedField     = document.getElementById('ep-seed-field');
  const epSeed          = document.getElementById('ep-seed');
  const epInstrField    = document.getElementById('ep-instructions-field');
  const epInstr         = document.getElementById('ep-instructions');
  const epProvider      = document.getElementById('ep-provider');
  const epModel         = document.getElementById('ep-model');
  const epAuthPi        = document.getElementById('ep-auth-pi');
  const epAuthKey       = document.getElementById('ep-auth-key');
  const epApiKey        = document.getElementById('ep-api-key');

  const MACHINE_TYPES = ['planner', 'doer', 'validator'];

  // Pure helpers from canvas-ui-helpers.js (loaded as window.PanelHelpers)
  const {
    modelsForProvider,
    panelFieldVisibility,
    defaultModelForProvider,
    buildNodeUpdates,
    showApiKeyField,
    apiKeyValueForAuth,
    shouldOpenSettings,
    handleNodeDblClick,
    connectionLabelVisible,
    panelValuesForNode,
    resolveConnectionDrop
  } = PanelHelpers;

  function populateModels(provider) {
    epModel.innerHTML = '';
    for (const m of modelsForProvider(PROVIDERS, provider)) {
      const opt = document.createElement('option');
      opt.value = m;
      opt.textContent = m;
      epModel.appendChild(opt);
    }
  }

  function openEditPanel(nodeId) {
    const node = model.nodes.get(nodeId);
    if (!node || !MACHINE_TYPES.includes(node.type)) return;

    epTitle.textContent = `Edit ${node.type}`;

    // Name / label field (all machine nodes)
    const vals = panelValuesForNode(node);
    epName.value = vals.name;

    // Field visibility driven by pure helper
    const vis = panelFieldVisibility(node.type);
    epSeedField.style.display  = vis.seed ? '' : 'none';
    epSeed.value = node.seed || '';

    // Instructions (hidden for planner — it has preset instructions; only seed is editable)
    epInstrField.style.display = vis.instructions ? '' : 'none';
    epInstr.value = node.instructions || '';

    // Provider / model
    const provider = node.provider || DEFAULT_PROVIDER;
    epProvider.value = provider;
    populateModels(provider);
    epModel.value = node.model || '';

    // Auth — never pre-fill the key field
    const auth = node.auth || DEFAULT_AUTH;
    epAuthPi.checked  = (auth === 'pi-login');
    epAuthKey.checked = (auth === 'api-key');
    epApiKey.style.display = showApiKeyField(auth) ? '' : 'none';
    epApiKey.value = '';

    editPanel.classList.remove('hidden');
    editPanel._nodeId = nodeId;
  }

  function closeEditPanel() {
    editPanel.classList.add('hidden');
    editPanel._nodeId = null;
  }

  function flushEditPanel() {
    const nodeId = editPanel._nodeId;
    if (!nodeId || editPanel.classList.contains('hidden')) return;
    const node = model.nodes.get(nodeId);
    if (!node) return;

    // buildNodeUpdates deliberately excludes apiKey
    const updates = buildNodeUpdates(node.type, {
      seed:         epSeed.value,
      instructions: epInstr.value,
      provider:     epProvider.value,
      model:        epModel.value,
      auth:         epAuthPi.checked ? 'pi-login' : 'api-key'
    });
    model.updateNode(nodeId, updates);
  }

  epClose.addEventListener('click', () => {
    flushEditPanel();
    closeEditPanel();
    selectedNodeId = null;
    render();
  });

  // Name field: rename on blur or Enter
  function applyNameChange() {
    const nodeId = editPanel._nodeId;
    if (!nodeId || editPanel.classList.contains('hidden')) return;
    const node = model.nodes.get(nodeId);
    if (!node) return;
    const newName = epName.value.trim();
    if (!newName || newName === node.label) return;
    try {
      model.renameNode(nodeId, newName);
      render(); // Update the canvas label
    } catch (err) {
      showStatus(err.message, true);
      epName.value = node.label; // revert to previous valid name
    }
  }

  epName.addEventListener('blur', applyNameChange);
  epName.addEventListener('keydown', e => {
    if (e.key === 'Enter') {
      applyNameChange();
      epName.blur();
      e.preventDefault();
    }
  });

  // Live updates as the user types / picks
  epSeed.addEventListener('input', flushEditPanel);
  epInstr.addEventListener('input', flushEditPanel);

  epProvider.addEventListener('change', () => {
    const prov = epProvider.value;
    populateModels(prov);
    // Pick first model for the new provider via pure helper
    const firstModel = defaultModelForProvider(PROVIDERS, prov);
    if (firstModel) epModel.value = firstModel;
    flushEditPanel();
  });

  epModel.addEventListener('change', flushEditPanel);

  document.querySelectorAll('input[name="ep-auth"]').forEach(radio => {
    radio.addEventListener('change', () => {
      const auth = epAuthPi.checked ? 'pi-login' : 'api-key';
      epApiKey.style.display = showApiKeyField(auth) ? '' : 'none';
      epApiKey.value = apiKeyValueForAuth(auth, epApiKey.value);
      flushEditPanel();
    });
  });

  // The browser's dblclick, as a fallback to the press-twice detection in
  // onNodeMousedown: the node pressed last is the one meant, since the
  // event's own target may have been redrawn.
  nodeLayer.addEventListener('dblclick', e => {
    const g = e.target.closest && e.target.closest('[data-id]');
    const nodeId = g ? g.getAttribute('data-id') : lastMousedown.id;
    if (handleNodeDblClick(nodeId, model, openEditPanel)) {
      e.stopPropagation();
    }
  });

  /* ── Save / Open / Check wiring ──────────────────────────────────────── */
  const hdrTarget   = document.getElementById('hdr-target');
  const hdrSave     = document.getElementById('hdr-save');
  const hdrOpen     = document.getElementById('hdr-open');
  const hdrCheck    = document.getElementById('hdr-check');
  const ioStatus    = document.getElementById('io-status');
  const checkResult = document.getElementById('check-result');

  function showStatus(msg, isErr) {
    ioStatus.textContent = msg;
    ioStatus.className   = isErr ? 'err' : 'ok';
    clearTimeout(ioStatus._timer);
    ioStatus._timer = setTimeout(() => { ioStatus.className = ''; }, 4000);
  }

  function getTargetAndLine() {
    const target = (hdrTarget.value || '').trim();
    if (!target) { showStatus('Enter a target folder path', true); return null; }
    return { target, line: StudioIO.DEFAULT_LINE_NAME };
  }

  /**
   * For Open: list lines in the target, let the user pick one.
   * Returns the chosen line name, or null if cancelled / no lines.
   */
  async function pickLineToOpen(target) {
    let lines;
    try {
      lines = await StudioIO.listLineNames(target);
    } catch (err) {
      showStatus(err.message, true);
      return null;
    }
    if (lines.length === 0) {
      showStatus('No lines found in target', true);
      return null;
    }
    if (lines.length === 1) return lines[0];
    // Multiple lines: show a picker
    const chosen = window.prompt(
      'Choose a line to open:\n' + lines.map((l, i) => `${i + 1}. ${l}`).join('\n'),
      lines[0]
    );
    if (!chosen) return null;
    const trimmed = chosen.trim();
    if (!lines.includes(trimmed)) {
      showStatus(`Unknown line: ${trimmed}`, true);
      return null;
    }
    return trimmed;
  }

  if (hdrSave) {
    hdrSave.addEventListener('click', async () => {
      const tl = getTargetAndLine();
      if (!tl) return;
      hdrSave.disabled = true;
      try {
        await StudioIO.saveLine(tl.target, tl.line, model.toJSON());
        showStatus('Saved ✓', false);
      } catch (err) {
        showStatus(err.message, true);
      } finally {
        hdrSave.disabled = false;
      }
    });
  }

  if (hdrOpen) {
    hdrOpen.addEventListener('click', async () => {
      const target = (hdrTarget.value || '').trim();
      if (!target) { showStatus('Enter a target folder path', true); return; }
      if (model.nodes.size > 0) {
        if (!confirm('Replace the current canvas with the saved line?')) return;
      }
      hdrOpen.disabled = true;
      try {
        const lineName = await pickLineToOpen(target);
        if (!lineName) return;
        const snapshot = await StudioIO.openLine(target, lineName, VALIDATOR_SUBTYPES);
        selectedNodeId = null;
        selectedConnId = null;
        connectingFrom = null;
        tempLine.setAttribute('visibility', 'hidden');
        closeEditPanel();
        model.fromJSON(snapshot);
        render();
        showStatus('Opened ✓', false);
      } catch (err) {
        showStatus(err.message, true);
      } finally {
        hdrOpen.disabled = false;
      }
    });
  }

  if (hdrCheck) {
    hdrCheck.addEventListener('click', async () => {
      const tl = getTargetAndLine();
      if (!tl) return;
      hdrCheck.disabled = true;
      if (checkResult) { checkResult.textContent = ''; checkResult.className = ''; checkResult.style.display = 'none'; }
      try {
        const resp = await fetch('/api/factory/check', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ target: tl.target, line: tl.line })
        });
        const data = await resp.json();
        if (!resp.ok) {
          showStatus((data && data.error) || `Check failed (${resp.status})`, true);
          return;
        }
        const fmt = formatCheckResult(data);
        if (checkResult) {
          checkResult.textContent = fmt.text;
          checkResult.className   = fmt.className;
          checkResult.style.display = 'inline-block';
        } else {
          showStatus(fmt.text, fmt.className === 'err');
        }
      } catch (err) {
        showStatus(err.message, true);
      } finally {
        hdrCheck.disabled = false;
      }
    });
  }

  /* ── Run / Stop wiring ────────────────────────────────────────────── */
  const hdrRunName   = document.getElementById('hdr-run-name');
  const hdrRun       = document.getElementById('hdr-run');
  const hdrStop      = document.getElementById('hdr-stop');

  function getRunName() {
    const name = (hdrRunName ? hdrRunName.value : '').trim();
    if (!name) { showStatus('Enter a run name', true); return null; }
    return name;
  }

  /** Get the seed from the planner node on the canvas, if any. */
  function getPlannerSeed() {
    for (const node of model.nodes.values()) {
      if (node.type === 'planner') return node.seed || '';
    }
    return '';
  }

  if (hdrRun) {
    hdrRun.addEventListener('click', async () => {
      const tl   = getTargetAndLine();
      if (!tl) return;
      const name = getRunName();
      if (!name) return;
      const seed = getPlannerSeed();
      hdrRun.disabled = true;
      try {
        const resp = await fetch('/api/factory/run', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name, target: tl.target, line: tl.line, seed })
        });
        const data = await resp.json();
        const fmt  = formatRunStatus('run', resp.ok ? data : { ok: false, error: data.error });
        showStatus(fmt.text, fmt.className === 'err');
      } catch (err) {
        showStatus(err.message, true);
      } finally {
        hdrRun.disabled = false;
      }
    });
  }

  if (hdrStop) {
    hdrStop.addEventListener('click', async () => {
      const tl   = getTargetAndLine();
      if (!tl) return;
      const name = getRunName();
      if (!name) return;
      hdrStop.disabled = true;
      try {
        const resp = await fetch('/api/factory/stop', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name, target: tl.target })
        });
        const data = await resp.json();
        const fmt  = formatRunStatus('stop', resp.ok ? data : { ok: false, error: data.error });
        showStatus(fmt.text, fmt.className === 'err');
      } catch (err) {
        showStatus(err.message, true);
      } finally {
        hdrStop.disabled = false;
      }
    });
  }

  /* ── expose model for debugging & save/load wiring ──────────────────── */
  window._studioModel      = model;
  window._studioRender     = render;
  window._openEditPanel    = openEditPanel;
  window._closeEditPanel   = closeEditPanel;

  /* ── initial render ──────────────────────────────────────── */
  render();
}()); // end browser-only IIFE
