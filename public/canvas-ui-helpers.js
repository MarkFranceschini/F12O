'use strict';
// canvas-ui-helpers.js — DOM-free pure logic for the edit panel.
// No DOM, no globals other than the exports; can be required in Node.js for testing.

/**
 * Return the model list for a given provider key.
 * @param {object} providers  PROVIDERS map (e.g. from canvas-model.js)
 * @param {string} provider
 * @returns {string[]}
 */
function modelsForProvider(providers, provider) {
  const p = providers[provider];
  return p ? p.models.slice() : [];
}

/**
 * Return which edit-panel fields should be visible for a node type.
 * @param {string} nodeType
 * @returns {{ seed: boolean, instructions: boolean, providerModel: boolean, auth: boolean }}
 */
function panelFieldVisibility(nodeType) {
  return {
    seed:          nodeType === 'planner',
    // Planner instructions are preset and hidden; only seed is editable
    instructions:  nodeType !== 'planner',
    providerModel: true,
    auth:          true
  };
}

/**
 * When the provider changes, return the first model for the new provider,
 * or null if the provider is unknown.
 * @param {object} providers
 * @param {string} provider
 * @returns {string|null}
 */
function defaultModelForProvider(providers, provider) {
  const models = modelsForProvider(providers, provider);
  return models.length > 0 ? models[0] : null;
}

/**
 * Build the updates object for model.updateNode from panel field values.
 * The API key is intentionally NEVER included — it must not be stored in a node.
 *
 * @param {string} nodeType  Node type (e.g. 'planner', 'doer', 'validator')
 * @param {{ seed: string, instructions: string, provider: string, model: string, auth: string }} panelValues
 * @returns {object}  Safe updates to pass to CanvasModel.updateNode()
 */
function buildNodeUpdates(nodeType, panelValues) {
  const updates = {
    provider: panelValues.provider,
    model:    panelValues.model,
    auth:     panelValues.auth
  };
  if (nodeType === 'planner') {
    // Planner instructions are preset and not editable via the panel
    updates.seed = panelValues.seed;
  } else {
    updates.instructions = panelValues.instructions;
  }
  // apiKey is deliberately excluded — the secret must never reach the node model
  return updates;
}

/**
 * Should the API key input field be shown?
 * @param {string} auth  'pi-login' | 'api-key'
 * @returns {boolean}
 */
function showApiKeyField(auth) {
  return auth === 'api-key';
}

/**
 * When the auth mode changes, return the appropriate key field value.
 * Clears the key when switching away from api-key to prevent accidental retention.
 * @param {string} auth             New auth mode.
 * @param {string} currentKeyValue  Current value in the key input.
 * @returns {string}
 */
function apiKeyValueForAuth(auth, currentKeyValue) {
  return auth === 'api-key' ? currentKeyValue : '';
}

/**
 * Determine whether a connection label should be rendered as visible.
 * Labels are hidden by default and appear only when the pointer hovers over
 * the connection line or the line is selected. The label value is always
 * kept in the model and is saved/used for routing regardless of visibility.
 *
 * @param {boolean} isHovered   True when the pointer is over the connection line.
 * @param {boolean} isSelected  True when the connection line is selected.
 * @returns {boolean}  True means the label should be shown; false means hidden.
 */
function connectionLabelVisible(isHovered, isSelected) {
  return !!(isHovered || isSelected);
}

/**
 * Return the values that the settings panel should display for a given node.
 * Pure function — no DOM; can be required in Node.js for testing.
 *
 * @param {object} node  A node object from CanvasModel.nodes.
 * @returns {{ name: string, seed: string, instructions: string, provider: string, model: string, auth: string }}
 */
function panelValuesForNode(node) {
  return {
    name:         node.label        || '',
    seed:         node.seed         || '',
    instructions: node.instructions || '',
    provider:     node.provider     || '',
    model:        node.model        || '',
    auth:         node.auth         || ''
  };
}

/**
 * Determine whether a node type should open the settings panel on double-click
 * (or any settings-triggering action). Only machine nodes have a settings panel;
 * start and finish nodes do not.
 *
 * @param {string} nodeType  Node type (e.g. 'planner', 'doer', 'validator', 'start', 'finish')
 * @returns {boolean}
 */
function shouldOpenSettings(nodeType) {
  return nodeType === 'planner' || nodeType === 'doer' || nodeType === 'validator';
}

/**
 * Determine whether a canvas background click should close the settings panel.
 * Returns false (keep panel open) when the click is part of a node-interaction
 * sequence: the user moused down on a node body, possibly dragged slightly, then
 * released. Without this guard the panel opens on mousedown and is immediately
 * closed by the click event that follows.
 *
 * @param {boolean} clickedInsideNode   True when the click target is inside a [data-id] element.
 * @param {boolean} clickedOnPort       True when the click target has the 'port' CSS class.
 * @param {boolean} mousedownWasOnNode  True when the most-recent mousedown was on a node body.
 * @returns {boolean}  true → close the panel; false → keep it open.
 */
function shouldCloseSettingsOnClick(clickedInsideNode, clickedOnPort, mousedownWasOnNode) {
  if (clickedInsideNode || clickedOnPort) return false;
  if (mousedownWasOnNode) return false;
  return true;
}

/**
 * Handle the logic triggered by a dblclick event on a node.
 * Pure function: given the node id, the canvas model, and a callback that
 * opens the settings panel, decides whether to open and calls the callback.
 * Returns true if the panel was opened, false otherwise.
 *
 * @param {string}      nodeId     Id of the node that was double-clicked.
 * @param {CanvasModel} model      The current canvas model.
 * @param {function}    openPanel  Callback(nodeId) that opens the settings panel.
 * @returns {boolean}
 */
function handleNodeDblClick(nodeId, model, openPanel) {
  if (!nodeId) return false;
  const node = model.nodes.get(nodeId);
  if (!node) return false;
  if (!shouldOpenSettings(node.type)) return false;
  openPanel(nodeId);
  return true;
}

/**
 * Determine whether a drag-to-connect gesture should create a connection.
 * Pure function — no side effects, no DOM; can be tested in Node.js.
 *
 * @param {string}      fromNodeId        Node id the drag started from.
 * @param {string|null} dropTargetNodeId  Node id the pointer was released over,
 *                                         or null / undefined if released on canvas.
 * @param {CanvasModel} model             The current canvas model.
 * @returns {{ create: boolean, toId: string|null, reason: string|null }}
 */
function resolveConnectionDrop(fromNodeId, dropTargetNodeId, model) {
  if (!dropTargetNodeId) {
    return { create: false, toId: null, reason: 'dropped on empty canvas' };
  }
  if (dropTargetNodeId === fromNodeId) {
    return { create: false, toId: null, reason: 'cannot connect to self' };
  }
  const from = model.nodes.get(fromNodeId);
  const to   = model.nodes.get(dropTargetNodeId);
  if (!from || !to) {
    return { create: false, toId: null, reason: 'node not found' };
  }
  if (from.type === 'finish') {
    return { create: false, toId: null, reason: 'finish node has no output port' };
  }
  if (to.type === 'start') {
    return { create: false, toId: null, reason: 'start node has no input port' };
  }
  return { create: true, toId: dropTargetNodeId, reason: null };
}

/* ── Export ───────────────────────────────────────────────────────────────── */
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    modelsForProvider,
    panelFieldVisibility,
    defaultModelForProvider,
    buildNodeUpdates,
    showApiKeyField,
    apiKeyValueForAuth,
    resolveConnectionDrop,
    shouldOpenSettings,
    connectionLabelVisible,
    handleNodeDblClick,
    shouldCloseSettingsOnClick,
    panelValuesForNode
  };
} else {
  window.PanelHelpers = {
    modelsForProvider,
    panelFieldVisibility,
    defaultModelForProvider,
    buildNodeUpdates,
    showApiKeyField,
    apiKeyValueForAuth,
    resolveConnectionDrop,
    shouldOpenSettings,
    connectionLabelVisible,
    handleNodeDblClick,
    shouldCloseSettingsOnClick,
    panelValuesForNode
  };
}
