/**
 * A dependency-free stand-in for the zod schemas the storage domain accepts.
 *
 * Why this exists: a Host plugin installed from a directory is loaded from a
 * `linked` module layer, which does not receive the installation's package
 * table. Importing `zod` from such a plugin therefore needs a second copy in
 * the plugin's own `node_modules`, and a second copy can break `instanceof`
 * checks across the boundary. The domain layer only ever calls
 * `schema.parse(value)` and `schema.safeParse(value)`, so this module
 * implements exactly those two methods over plain JSON. The plugin stays free
 * of runtime dependencies while satisfying the real contract.
 *
 * Two shapes are used, deliberately kept separate:
 *
 *   - a **node** describes a value (`kind`, plus per-kind fields);
 *   - a **schema** wraps a node with `parse` and `safeParse`.
 *
 * `object()` and `array()` take nodes for their children. `required()`
 * annotates a node as mandatory inside a parent object.
 *
 * Every validator throws a plain `Error` with a readable `message`; the domain
 * wraps a thrown error into its `invalid-record` diagnostic.
 */

/**
 * Validate a JSON value against one node.
 * @param {object} node - a node built below.
 * @param {unknown} value - candidate value.
 * @returns {unknown} the accepted value.
 */
function parseNode(node, value) {
  if (node.kind === 'array') {
    if (!Array.isArray(value)) throw new Error('expected an array')
    return value.map((entry, index) => {
      try {
        return parseNode(node.item, entry)
      } catch (error) {
        throw new Error(`[${index}]: ${error instanceof Error ? error.message : String(error)}`)
      }
    })
  }
  if (node.kind === 'object') {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error('expected an object')
    const out = {}
    for (const [key, child] of Object.entries(node.fields)) {
      const present = Object.hasOwn(value, key) && value[key] !== undefined
      if (!present) {
        if (child.required === true) throw new Error(`missing required "${key}"`)
        continue
      }
      try {
        out[key] = parseNode(child, value[key])
      } catch (error) {
        throw new Error(`${key}: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
    return out
  }
  if (node.kind === 'string') {
    if (typeof value !== 'string') throw new Error('expected a string')
    if (node.min !== undefined && value.length < node.min) {
      throw new Error(`expected at least ${node.min} character${node.min === 1 ? '' : 's'}`)
    }
    return value
  }
  throw new Error(`unsupported schema node "${String(node.kind)}"`)
}

/**
 * Wrap one node as the `{ parse, safeParse }` pair the domain calls.
 * @param {object} node - a node built below.
 * @returns a schema object accepted by `defineDomain`'s consumers.
 */
function schemaOf(node) {
  return {
    parse: value => parseNode(node, value),
    safeParse(value) {
      try {
        return { success: true, data: parseNode(node, value) }
      } catch (error) {
        return { success: false, error }
      }
    },
  }
}

/** A string node, optionally with a minimum length. */
export function string(options = {}) {
  return { kind: 'string', ...(options.min === undefined ? {} : { min: options.min }) }
}

/**
 * An array node over one item node.
 * @param {object} item - the item node.
 */
export function array(item) {
  return { kind: 'array', item }
}

/**
 * An object node over per-key nodes.
 * @param {Record<string, object>} fields - each value is a node; mark a field
 *   mandatory with {@link required}.
 */
export function object(fields) {
  return { kind: 'object', fields }
}

/**
 * Mark a field node as mandatory inside its parent object. Fields are optional
 * unless marked.
 * @param {object} node - the field node.
 */
export function required(node) {
  return { ...node, required: true }
}

/**
 * Wrap a node as a schema, which is what `defineDomain` expects for a table
 * value and for the global value.
 * @param {object} node - the node to wrap.
 */
export function schema(node) {
  return schemaOf(node)
}