/**
 * Server module for reading and writing assembly lines on disk.
 *
 * Layout:
 *   <target>/.assembly-lines/<line>/assembly-line.dot
 *   <target>/.assembly-lines/<line>/machines/<name>/AGENTS.md
 *   <target>/.assembly-lines/<line>/machines/<name>/machine.json
 *   <target>/.assembly-lines/<line>/machines/<name>/.gitignore
 */

const fs = require('fs');
const path = require('path');
const { linkPiLogin } = require('./auth');

const GITIGNORE_CONTENT = '*\n!.gitignore\n!AGENTS.md\n!machine.json\n';

/**
 * Validates that target is an absolute path so requests can't use relative
 * paths to reach arbitrary locations.
 * @param {string} target
 * @throws {Error} if target is not absolute
 */
function validateTarget(target) {
  if (!target || !path.isAbsolute(target)) {
    throw new Error(`target must be an absolute path, got: ${target}`);
  }
}

/**
 * Validates that name is a safe path component: starts with a letter or
 * digit, then only letters, digits, underscores or hyphens. Rejects any
 * value containing path separators or dots that could traverse directories.
 * @param {string} name
 * @throws {Error} if name is not a plain identifier
 */
function validateIdentifier(name) {
  if (!name || !/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(name)) {
    throw new Error(
      `name must be a plain identifier (letters, digits, _ or -, starting with letter or digit), got: ${name}`
    );
  }
}

/**
 * Returns the base path for a line.
 * @param {string} target
 * @param {string} line
 * @returns {string}
 */
function linePath(target, line) {
  return path.join(target, '.assembly-lines', line);
}

/**
 * Returns a DOT-safe identifier: plain if it matches \w+, quoted otherwise.
 * @param {string} name
 * @returns {string}
 */
function dotName(name) {
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(name) ? name : `"${name}"`;
}

/**
 * Builds a DOT graph string from an array of connections.
 * Names that are not plain word-character identifiers are quoted.
 * @param {Array<{from: string, to: string, label?: string}>} connections
 * @returns {string}
 */
function buildDot(connections) {
  const lines = connections.map((c) => {
    // Escape backslashes then double quotes so the label can't inject DOT syntax
    const escapedLabel = c.label
      ? c.label.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
      : '';
    const label = escapedLabel ? ` [label="${escapedLabel}"]` : '';
    return `  ${dotName(c.from)} -> ${dotName(c.to)}${label}`;
  });
  return `digraph assembly_line {\n${lines.join('\n')}\n}\n`;
}

/**
 * Parses a DOT graph string into an array of connections.
 * Handles both plain word-character names and double-quoted names.
 * @param {string} dot
 * @returns {Array<{from: string, to: string, label?: string}>}
 */
function parseDot(dot) {
  const connections = [];
  // Match lines like:
  //   word -> word
  //   word -> word [label="..."]
  //   "quoted" -> "quoted" [label="..."]
  // Groups: 1=from-quoted, 2=from-plain, 3=to-quoted, 4=to-plain, 5=label
  // Matches escaped sequences (\" etc.) inside label strings
  const lineRe =
    /^\s*(?:"([^"]+)"|(\w+))\s*->\s*(?:"([^"]+)"|(\w+))(?:\s*\[label="((?:[^"\\]|\\.)*)"\])?\s*;?\s*$/;
  for (const line of dot.split('\n')) {
    const m = line.match(lineRe);
    if (m) {
      const from  = m[1] !== undefined ? m[1] : m[2];
      const to    = m[3] !== undefined ? m[3] : m[4];
      const conn  = { from, to };
      if (m[5] !== undefined) {
        // Unescape \" → " and \\ → \
        conn.label = m[5].replace(/\\\"/g, '"').replace(/\\\\/g, '\\');
      }
      connections.push(conn);
    }
  }
  return connections;
}

/**
 * Reads an assembly line from disk.
 *
 * @param {string} target - root target folder
 * @param {string} line   - line name
 * @returns {{ connections: Array, machines: Object }}
 */
function readLine(target, line) {
  validateTarget(target);
  validateIdentifier(line);
  const base = linePath(target, line);

  const dotFile = path.join(base, 'assembly-line.dot');
  const dot = fs.readFileSync(dotFile, 'utf8');
  const connections = parseDot(dot);

  const machinesDir = path.join(base, 'machines');
  const machines = {};

  if (fs.existsSync(machinesDir)) {
    for (const name of fs.readdirSync(machinesDir)) {
      const mDir = path.join(machinesDir, name);
      if (!fs.statSync(mDir).isDirectory()) continue;

      const agentsFile = path.join(mDir, 'AGENTS.md');
      const machineFile = path.join(mDir, 'machine.json');

      const instructions = fs.existsSync(agentsFile)
        ? fs.readFileSync(agentsFile, 'utf8')
        : '';

      let model = '';
      if (fs.existsSync(machineFile)) {
        const json = JSON.parse(fs.readFileSync(machineFile, 'utf8'));
        model = json.model || '';
      }

      machines[name] = { instructions, model };
    }
  }

  // Read seed.md from the target root if it exists
  const seedFile = path.join(target, 'seed.md');
  const seed = fs.existsSync(seedFile) ? fs.readFileSync(seedFile, 'utf8') : '';

  return { connections, machines, seed };
}

/**
 * Writes an assembly line to disk.
 *
 * @param {string} target - root target folder
 * @param {string} line   - line name
 * @param {{ connections: Array, machines: Object, seed?: string }} data
 */
function writeLine(target, line, data) {
  validateTarget(target);
  validateIdentifier(line);
  const base = linePath(target, line);
  fs.mkdirSync(base, { recursive: true });

  const dotFile = path.join(base, 'assembly-line.dot');
  fs.writeFileSync(dotFile, buildDot(data.connections), 'utf8');

  const machinesDir = path.join(base, 'machines');

  // Write seed.md at the target root if provided
  if (typeof data.seed === 'string' && data.seed.length > 0) {
    fs.writeFileSync(path.join(target, 'seed.md'), data.seed, 'utf8');
  }

  for (const [name, machine] of Object.entries(data.machines)) {
    validateIdentifier(name);
    const mDir = path.join(machinesDir, name);
    fs.mkdirSync(mDir, { recursive: true });

    fs.writeFileSync(path.join(mDir, 'AGENTS.md'), machine.instructions || '', 'utf8');
    fs.writeFileSync(
      path.join(mDir, 'machine.json'),
      JSON.stringify({ harness: 'pi', model: machine.model || '' }, null, 0) + '\n',
      'utf8'
    );
    fs.writeFileSync(path.join(mDir, '.gitignore'), GITIGNORE_CONTENT, 'utf8');
    // A machine signs in with the pi login on this machine unless it was
    // given an API key: link the login in, as the factory expects to find
    // it beside the machine's configuration.
    if (machine.auth !== 'api-key') {
      try { linkPiLogin(mDir); } catch (_err) { /* no pi login here; the factory will say so */ }
    }
  }
}

/**
 * Returns the list of line names in a target folder.
 * @param {string} target
 * @returns {string[]}
 */
function listLines(target) {
  validateTarget(target);
  const linesDir = path.join(target, '.assembly-lines');
  if (!fs.existsSync(linesDir)) return [];
  return fs.readdirSync(linesDir).filter((name) => {
    return fs.statSync(path.join(linesDir, name)).isDirectory();
  });
}

module.exports = { readLine, writeLine, listLines, buildDot, parseDot, validateTarget, validateIdentifier };
