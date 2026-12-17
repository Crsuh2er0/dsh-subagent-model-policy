/**
 * Host half: durable per-Session child-model policy, new-Session defaults, and
 * the guard that enforces both on every delegation.
 *
 * Design notes, all verified against the installed 0.2.2-rc.5 runtime:
 *
 * - DSH already ships `subagent/model-selection-policy`, but its projection
 *   stops folding after the first event and requires at least one route. That
 *   makes the shipped record unable to express "revoke everything" and unable
 *   to change during a Session, which is exactly what this plugin needs. The
 *   policy therefore lives in the plugin's own `storageDomain` row.
 * - A Host plugin loaded from a directory is a `linked` module layer: it does
 *   not receive the installation's package table. Importing `@deepseek-ai/*`
 *   host packages or a second copy of `zod` from here either fails to resolve
 *   or duplicates a class across the boundary. So this half uses only the
 *   JavaScript globals the runtime already provides (`Buffer`, `URL`,
 *   `setTimeout`) plus the local `./src/*` modules, and talks to storage
 *   through the same `{ parse, safeParse }` surface the domain actually calls.
 * - Enforcement is a `ctx.tools.guard()`: the only denial mechanism that holds
 *   regardless of listener order. It runs after every `tools/pre-execute`
 *   listener, so nothing can re-allow a call it refused.
 * - The guard only refuses; it never rewrites arguments, because a rewritten
 *   call would no longer match what the model was told it could send.
 * - Effort support still comes from the adapter: the stock tool body resolves
 *   the call config and reports its own diagnostic.
 */
import {
  allowsRoute,
  clonePolicy,
  cloneRoutes,
  describePolicy,
  normalizeRoutes,
  samePolicy,
  splitByCeiling,
  validateInherited,
  validateSelection,
} from './src/policy.js'
import { array, object, required, schema, string } from './src/schema.js'

export const name = 'subagent-model-policy'
export const inject = ['tools', 'agents', 'llm', 'systemPrompt', 'storageDomain']

/** Every delegation tool name this plugin guards. */
const DELEGATION_TOOLS = new Set(['subagent', 'subagent_fork'])

/** API prefix served to the browser half. */
const API_PREFIX = '/subagent-model-policy/api'

/** One allowed route. */
const routeNode = object({
  provider: required(string({ min: 1 })),
  model: required(string({ min: 1 })),
  efforts: array(string({ min: 1 })),
})

/** Stored per-Session record: the Session id is the table key. */
const policyRecord = schema(object({
  allowedModels: required(array(routeNode)),
}))

/**
 * Stored global defaults.
 *
 * A default route carries the same optional `efforts` narrowing as a Session
 * route: the defaults are copied into every new Session's policy, so an effort
 * limit set here has to survive that copy.
 */
const defaultsRecord = schema(object({
  defaultAllowedModels: required(array(routeNode)),
}))

/**
 * The domain declaration, in the exact shape `defineDomain` would return.
 *
 * `defineDomain` is a validation helper: it asserts the name matches
 * `/^[a-z][a-z0-9_]*$/`, the version is a non-negative integer, and a global
 * schema rejects `null`. Those invariants are asserted here instead, so the
 * plugin does not need to import the owning package.
 */
const POLICY_DOMAIN = (() => {
  const spec = {
    name: 'subagent_model_policy',
    version: 1,
    // One Session's write must not rewrite every other row.
    layout: 'per-record',
    // A row that no longer parses is moved aside instead of wedging the domain;
    // that Session simply falls back to "never configured".
    invalidRecords: 'backup-and-skip',
    tables: { sessions: { valueSchema: policyRecord } },
    global: { schema: defaultsRecord, initial: { defaultAllowedModels: [] } },
  }
  if (!/^[a-z][a-z0-9_]*$/.test(spec.name)) throw new Error(`invalid domain name ${spec.name}`)
  if (!Number.isInteger(spec.version) || spec.version < 0) throw new Error('domain version must be a non-negative integer')
  if (defaultsRecord.safeParse(null).success) throw new Error('a domain global schema must reject null')
  return spec
})()

/**
 * The delegating agent's effective route.
 *
 * Mirrors DSH's own `parentAgentOptionsForDelegation` exactly: once the Session
 * has a request header, it is the sole source of the route and its effort, so
 * an absent header effort means "no effort", not "fall back to the creation
 * options". Only a Session without a header falls back to the agent options.
 * Diverging here would validate a route the child never actually inherits.
 */
function parentRoute(agent) {
  const header = agent.session?.requestHeader?.()?.config
  const options = agent.options ?? {}
  if (header === undefined) {
    return { provider: options.provider, model: options.model, reasoningEffort: options.reasoningEffort }
  }
  return { provider: header.provider, model: header.model, reasoningEffort: header.reasoningEffort }
}

/**
 * Read one Session's policy, or `null` when the Session was never configured.
 *
 * The record is copied out: `table.get` hands back the domain's own in-memory
 * value, and returning it directly would let any caller mutate durable state
 * by accident.
 */
function readPolicy(domain, sessionId) {
  const record = domain.table('sessions').get(sessionId)
  return record === undefined ? null : clonePolicy({ allowedModels: record.allowedModels })
}

/** Write one Session's policy; `null` clears the row. */
async function writePolicy(domain, sessionId, policy) {
  const table = domain.table('sessions')
  if (policy === null) {
    await table.delete(sessionId)
    return
  }
  await table.put(sessionId, { allowedModels: policy.allowedModels })
}

/** Read the new-Session defaults as a caller-owned value. */
const readDefaults = domain => cloneRoutes(domain.global.get().defaultAllowedModels)

/**
 * Read the deployment-wide allowlist that DSH applies before any tool body.
 *
 * The plugin never edits it: it is a global ceiling owned by the profile, and
 * this Session policy may only narrow it. Reading it lets the guard and the UI
 * report which layer refused a route, so a globally forbidden model is not
 * shown as if a Session setting could enable it.
 *
 * @param ctx - plugin context.
 * @returns `{ provider, model }[]`, or `undefined` when the setting is not
 *   present in this composition (or is disabled).
 */
function readGlobalAllowlist(ctx) {
  const editor = ctx.get('configEditor')
  if (editor === undefined) return undefined
  const entry = editor.entries().find(row => row.options.id === 'subagent-model-selection-settings')
  if (entry === undefined) return undefined
  const config = entry.options.config
  if (config === null || typeof config !== 'object') return undefined
  if (config.enabled !== true) return undefined
  const routes = config.allowedModels
  if (!Array.isArray(routes)) return undefined
  const out = []
  for (const route of routes) {
    if (route === null || typeof route !== 'object') continue
    if (typeof route.provider !== 'string' || typeof route.model !== 'string') continue
    out.push({ provider: route.provider, model: route.model })
  }
  return out
}

/**
 * The exact routes a Session may select explicitly: exactly the deployment
 * ceiling.
 *
 * The Session's own route gets no exemption. Inheriting it is always allowed
 * (the child simply reuses the parent's options), but *naming* it is an
 * explicit selection, which the stock tool subjects to the ceiling as well.
 * Offering it in the editor when the ceiling excludes it would let the user
 * save a route that the delegation then refuses.
 *
 * @param global - deployment allowlist.
 * @returns keys of the form `provider\0model`.
 */
function selectableRoutes(global) {
  return new Set(global.map(route => `${route.provider}\u0000${route.model}`))
}

/** Provider/model labels of a route list, for the editor's report. */
function routeLabels(routes) {
  return routes.map(route => ({ provider: route.provider, model: route.model }))
}

/**
 * Narrow a catalogue to the routes the deployment allows.
 * @param catalog - the full catalogue returned by {@link readCatalog}.
 * @param global - deployment allowlist, or `undefined` for no ceiling.
 */
function applyCeiling(catalog, global) {
  if (global === undefined) return catalog
  const allowed = selectableRoutes(global)
  return {
    ...catalog,
    groups: catalog.groups
      .map(group => ({
        ...group,
        models: group.models.filter(model => allowed.has(`${group.id}\u0000${model.id}`)),
      }))
      .filter(group => group.models.length > 0),
  }
}

/** Whether a parsed argument object selects any model field. */
function hasSelection(args) {
  return args !== null && typeof args === 'object' && !Array.isArray(args)
    && (args.provider !== undefined || args.model !== undefined || args.reasoning_effort !== undefined)
}

/**
 * Mount the plugin.
 * @param {object} ctx - owning Cordis context.
 */
export async function apply(ctx) {
  const domain = await ctx.storageDomain.open(POLICY_DOMAIN)
  ctx.effect(() => () => domain.close(), 'subagent-model-policy: close policy domain')

  // ── Enforcement ────────────────────────────────────────────────────────────
  // A guard is synchronous and reads the loaded domain state, which is what
  // makes a saved policy take effect on the next delegation in the same turn.
  ctx.tools.guard(execution => {
    if (!DELEGATION_TOOLS.has(execution.name)) return undefined
    const agent = execution.agent
    if (agent === undefined) return undefined
    // Every read is inside the try: a quarantined or closed domain throws, and
    // a guard that throws surfaces as a raw exception on the delegation call
    // instead of an explainable refusal.
    try {
      const policy = readPolicy(domain, agent.id)
      const parent = parentRoute(agent)
      if (!hasSelection(execution.arguments)) {
        // Inheriting the parent route is a model choice too: without this check
        // a policy would only ever bind calls that name a model explicitly.
        validateInherited(policy, parent)
        return undefined
      }
      const global = readGlobalAllowlist(ctx)
      validateSelection(
        policy,
        parent,
        execution.arguments,
        global === undefined ? undefined : { allowedModels: global },
      )
      return undefined
    } catch (error) {
      return { reason: error instanceof Error ? error.message : String(error) }
    }
  })

  // ── Seeding brand-new top-level Sessions ──────────────────────────────────
  // A subagent or fork Session reads through to its parent instead of keeping a
  // private copy, so a later parent edit is never shadowed by a stale snapshot.
  ctx.on('agent/created', async ({ agent }) => {
    const session = agent.session
    if (session.header.origin === 'subagent') return
    if (session.header.parentSession !== undefined) return
    if (session.firstLiveSeq !== 0) return
    // Seeding is a convenience: every domain read and write is guarded, because
    // a closed or quarantined domain throws and an async listener's rejection
    // would otherwise escape as an unhandled rejection on each Session creation.
    // The logger is reached defensively because a composition may not carry one.
    try {
      if (readPolicy(domain, session.id) !== null) return
      const defaults = readDefaults(domain)
      if (defaults.length === 0) return
      // `defaults` is already detached from the global record by readDefaults.
      await writePolicy(domain, session.id, { allowedModels: defaults })
    } catch (error) {
      ctx.logger?.warn?.('subagent-model-policy: could not seed the new Session policy', error)
    }
  })

  // ── Model-facing discovery ────────────────────────────────────────────────
  ctx.tools.register({
    name: 'list_subagent_model_policy',
    description:
      'List the models and reasoning efforts this Session allows a subagent to select explicitly. '
      + 'Call it before delegating with an explicit provider, model, or reasoning_effort. It takes no arguments.',
    parameters: {},
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: value }],
    },
    isConcurrencySafe: () => true,
    async execute(_args, execution) {
      const agent = execution.agent
      if (agent === undefined) throw new Error('list_subagent_model_policy requires a calling agent')
      const policy = readPolicy(domain, agent.id)
      const parent = parentRoute(agent)
      const global = readGlobalAllowlist(ctx)
      const lines = [`policy: ${describePolicy(policy)}`]
      if (global !== undefined) {
        lines.push(`deployment ceiling: ${global.length === 0
          ? 'no explicit child model selection is authorized'
          : global.map(route => `${route.provider}/${route.model}`).join(', ')}`)
      }
      if (parent.provider !== undefined && parent.model !== undefined) {
        lines.push(`parent route: ${parent.provider}/${parent.model}`
          + (parent.reasoningEffort === undefined ? '' : ` (effort ${parent.reasoningEffort})`))
        // State the consequence up front: a delegation that names no model
        // inherits this route, and that is refused when the policy excludes it.
        if (policy !== null && !allowsRoute(policy, parent.provider, parent.model)) {
          lines.push('note: the parent route is NOT allowed here, so a delegation that omits '
            + '`provider`/`model` is refused; pass an allowed route explicitly.')
        }
      }
      // Only routes both layers admit can actually be used; the helper keeps
      // this identical to what the catalogue and the write boundary allow.
      const ceiling = global === undefined ? undefined : selectableRoutes(global)
      for (const route of policy?.allowedModels ?? []) {
        const key = `${route.provider}\u0000${route.model}`
        if (ceiling !== undefined && !ceiling.has(key)) {
          lines.push(`- ${route.provider}/${route.model} — blocked by the deployment ceiling`)
          continue
        }
        let detail
        try {
          const info = await ctx.llm.resolveModelInfo(route.provider, route.model, execution.signal)
          const advertised = (info.reasoning?.efforts ?? []).map(effort => effort.id)
          const allowed = route.efforts === undefined
            ? advertised
            : advertised.filter(id => route.efforts.includes(id))
          detail = `${info.name}; reasoning: ${allowed.length === 0 ? 'provider default only' : allowed.join(', ')}`
        } catch (error) {
          detail = `unavailable: ${error instanceof Error ? error.message : String(error)}`
        }
        lines.push(`- ${route.provider}/${route.model} — ${detail}`)
      }
      return lines.join('\n')
    },
  })

  // ── Prompt guidance ───────────────────────────────────────────────────────
  ctx.systemPrompt.section({
    name: 'subagent-model-policy',
    order: ctx.systemPrompt.getSectionOrder('TOOL_SUBAGENT') + 1,
    text: ({ agent }) => {
      if (agent === undefined) return ''
      const policy = readPolicy(domain, agent.id)
      const global = readGlobalAllowlist(ctx)
      const ceiling = global === undefined
        ? ''
        : ` The deployment additionally authorizes only: ${global.length === 0
          ? '(no explicit child route)'
          : global.map(route => `${route.provider}/${route.model}`).join(', ')}.`
      if (policy === null) {
        return 'Explicit subagent model selection in this Session is limited to the current route: '
          + 'omit `provider`, `model`, and `reasoning_effort` unless the user allowed more.'
          + `${ceiling} Call \`list_subagent_model_policy\` to inspect the combined policy.`
      }
      return `Subagents in this Session may only select these models: ${describePolicy(policy)}.${ceiling} `
        + 'The two layers stack: a route must be allowed by both. '
        + 'Call `list_subagent_model_policy` for reasoning-effort detail; a refused route fails the delegation.'
    },
  })

  // ── Browser-facing API ────────────────────────────────────────────────────
  // The plugin's own prefix route over the shared web server: no generated
  // Remote code, and same-origin fetch carries the page's existing credential.
  ctx.inject(['webServer'], (scope) => {
    scope.effect(() => scope.webServer.register({
      kind: 'prefix',
      path: API_PREFIX,
      handler: (req, res) => handleApi(ctx, domain, req, res),
    }), 'subagent-model-policy: api route')
  })
}

/** Largest accepted request body. */
const MAX_BODY_BYTES = 256 * 1024

/** Longest a client may take to deliver its request body. */
const BODY_TIMEOUT_MS = 15_000

/** Write one JSON envelope with no caching. */
function writeJson(res, payload, status = 200) {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  })
  res.end(JSON.stringify(payload))
}

/**
 * Refuse a browser request that did not originate from this origin.
 *
 * The route is reachable by any page that can talk to the Host's port, so a
 * cross-site page could otherwise make the user's browser POST a policy change
 * here (CSRF). Browsers label such requests: `Sec-Fetch-Site` is `cross-site`
 * or `same-site` instead of `same-origin`, and `Origin` names the other site.
 * A non-browser client sends neither header and is not a CSRF vector, so it is
 * left alone.
 *
 * @param req - the incoming request.
 * @throws when the request identifies itself as coming from another origin.
 */
function assertSameOrigin(req) {
  const site = req.headers['sec-fetch-site']
  if (typeof site === 'string' && site !== 'same-origin' && site !== 'none') {
    throw new Error(`cross-site request refused (sec-fetch-site: ${site})`)
  }
  const origin = req.headers.origin
  const host = req.headers.host
  if (typeof origin === 'string' && typeof host === 'string') {
    let originHost
    try {
      originHost = new URL(origin).host
    } catch {
      originHost = undefined
    }
    if (originHost !== undefined && originHost !== host) {
      throw new Error(`cross-origin request refused (origin: ${origin})`)
    }
  }
}

/** Read and parse one JSON request body. */
async function readBody(req) {
  // Refuse a declared oversize body before reading it, so a client cannot make
  // the Host stream an unbounded payload just to be rejected at the end.
  const declared = Number(req.headers['content-length'])
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
    throw new Error('request body is too large')
  }
  // A client that declares a small body and then keeps the stream open would
  // hold this request forever, so the read itself is bounded in time.
  const timer = setTimeout(() => {
    req.destroy(new Error(`request body was not delivered within ${BODY_TIMEOUT_MS} ms`))
  }, BODY_TIMEOUT_MS)
  const chunks = []
  let size = 0
  try {
    for await (const chunk of req) {
      size += chunk.length
      if (size > MAX_BODY_BYTES) throw new Error('request body is too large')
      chunks.push(chunk)
    }
  } finally {
    clearTimeout(timer)
  }
  const text = Buffer.concat(chunks).toString('utf8').trim()
  if (text.length === 0) return {}
  const parsed = JSON.parse(text)
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('request body must be a JSON object')
  }
  return parsed
}

/** Resolve the live Agent for one Session id. */
function requireAgent(ctx, sessionId) {
  if (typeof sessionId !== 'string' || sessionId.length === 0) {
    throw new Error('sessionId must be a non-empty string')
  }
  const agent = ctx.agents.get(sessionId)
  if (agent === undefined) throw new Error(`Session "${sessionId}" is not live in this Host`)
  return agent
}

/** Catalogue of selectable routes: providers, models, and advertised efforts. */
async function readCatalog(ctx) {
  const groups = await Promise.all(ctx.llm.listProviders().map(async (provider) => {
    try {
      const models = await ctx.llm.listModels(provider.id)
      return {
        id: provider.id,
        name: provider.name,
        models: await Promise.all(models.map(async (model) => {
          try {
            const info = await ctx.llm.resolveModelInfo(provider.id, model.id)
            const reasoning = info.reasoning
            return {
              id: model.id,
              name: model.name,
              ...(model.description === undefined ? {} : { description: model.description }),
              ...(reasoning === undefined ? {} : {
                efforts: reasoning.efforts.map(effort => ({ id: effort.id, name: effort.name })),
                ...(reasoning.defaultEffort === undefined ? {} : { defaultEffort: reasoning.defaultEffort }),
              }),
            }
          } catch (error) {
            return {
              id: model.id,
              name: model.name,
              unavailable: error instanceof Error ? error.message : String(error),
            }
          }
        })),
      }
    } catch (error) {
      return {
        id: provider.id,
        name: provider.name,
        models: [],
        error: error instanceof Error ? error.message : String(error),
      }
    }
  }))
  return { groups }
}

/** Reject effort ids the selected model does not advertise. */
async function assertEffortsSupported(ctx, routes) {
  for (const route of routes) {
    if (route.efforts === undefined) continue
    let info
    try {
      info = await ctx.llm.resolveModelInfo(route.provider, route.model)
    } catch (error) {
      // A route the catalogue no longer serves is a user-facing condition, not
      // an internal failure: name it instead of leaking the adapter's error.
      throw new Error(`cannot configure "${route.provider}/${route.model}": `
        + `${error instanceof Error ? error.message : String(error)}`)
    }
    const advertised = new Set((info.reasoning?.efforts ?? []).map(effort => effort.id))
    for (const effort of route.efforts) {
      if (!advertised.has(effort)) {
        throw new Error(`"${route.provider}/${route.model}" does not offer reasoning effort "${effort}"`)
      }
    }
  }
}

/** One Session's policy plus the context the editor shows. */
function policyView(ctx, domain, agent) {
  const session = agent.session
  const parent = parentRoute(agent)
  const global = readGlobalAllowlist(ctx)
  return {
    sessionId: session.id,
    policy: readPolicy(domain, session.id),
    isSubagent: session.header.origin === 'subagent',
    parentSession: session.header.parentSession ?? null,
    // The deployment ceiling is reported so the editor can grey out routes the
    // user cannot enable from here; it is never editable from this plugin.
    ...(global === undefined ? {} : { ceiling: global }),
    parentRoute: {
      ...(parent.provider === undefined ? {} : { provider: parent.provider }),
      ...(parent.model === undefined ? {} : { model: parent.model }),
      ...(parent.reasoningEffort === undefined ? {} : { reasoningEffort: parent.reasoningEffort }),
    },
  }
}

/**
 * Dispatch one API call.
 * @param {object} ctx - plugin context.
 * @param {object} domain - the open policy domain.
 * @param {string} method - endpoint name after the prefix.
 * @param {object} body - parsed request body.
 * @returns the response value for a `{ ok: true, value }` envelope.
 */
async function dispatch(ctx, domain, method, body) {
  if (method === 'catalog') {
    // The catalogue is global: it must render even when this page's session id
    // is unknown to the Host (a just-closed Session, a fork the Host restarted
    // away from, or an id the slot hands out before the Agent is entered).
    // It therefore carries no Session-specific route; the parent route is
    // served separately by the `policy` endpoint.
    const global = readGlobalAllowlist(ctx)
    const catalog = await readCatalog(ctx)
    return { ...applyCeiling(catalog, global), ...(global === undefined ? {} : { ceiling: global }) }
  }

  if (method === 'defaults') return { defaultAllowedModels: readDefaults(domain) }

  if (method === 'saveDefaults') {
    // The defaults seed new Sessions, so they obey the same ceiling as a
    // Session policy. A route the ceiling no longer authorizes is dropped and
    // reported instead of failing the whole save: the ceiling can be narrowed
    // after the defaults were stored, and the stale entry is already unusable.
    const { kept: next, dropped } = splitByCeiling(normalizeRoutes(body.allowedModels), readGlobalAllowlist(ctx))
    await assertEffortsSupported(ctx, next)
    // Efforts are part of a default, not decoration: a new Session is seeded
    // with this exact narrowing, so dropping them here would silently widen
    // every Session created afterwards.
    const current = readDefaults(domain)
    if (samePolicy({ allowedModels: next }, { allowedModels: current })) {
      return { updated: false, defaultAllowedModels: current, dropped: routeLabels(dropped) }
    }
    await domain.global.set({ defaultAllowedModels: next })
    // Read back instead of echoing `next`: the response must be caller-owned,
    // exactly like the read and seed paths, or a consumer could mutate the
    // durable defaults through it.
    return { updated: true, defaultAllowedModels: readDefaults(domain), dropped: routeLabels(dropped) }
  }

  if (method === 'policy') {
    return policyView(ctx, domain, requireAgent(ctx, body.sessionId))
  }

  // Reading a stored policy never needs the Agent to be live: the record is
  // keyed by Session id and the editor can still show (and edit) it for a
  // Session the Host has not entered yet in this process.
  if (method === 'storedPolicy') {
    if (typeof body.sessionId !== 'string' || body.sessionId.length === 0) {
      throw new Error('sessionId must be a non-empty string')
    }
    return { sessionId: body.sessionId, policy: readPolicy(domain, body.sessionId) }
  }

  if (method === 'setPolicy') {
    // Writing needs the Session id and the deployment ceiling, not a live
    // Agent: the record is durable and the guard reads it by id at the next
    // delegation. A live Agent is used only to enrich the response.
    if (typeof body.sessionId !== 'string' || body.sessionId.length === 0) {
      throw new Error('sessionId must be a non-empty string')
    }
    const sessionId = body.sessionId
    const liveAgent = ctx.agents.get(sessionId)
    // `null` clears the row and restores DSH's "parent route only" default.
    let policy = body.policy === null
      ? null
      : { allowedModels: normalizeRoutes(body.policy?.allowedModels) }
    let dropped = []
    if (policy !== null) {
      // Reconcile against the ceiling as it is now, not as it was when the
      // editor loaded: the global allowlist can change while the editor is
      // open, and a route it no longer admits must not block the rest.
      const split = splitByCeiling(policy.allowedModels, readGlobalAllowlist(ctx))
      policy = { allowedModels: split.kept }
      dropped = split.dropped
      // Only the surviving routes are validated: a dropped route is gone, so
      // its provider cannot fail the write for a reason the user cannot act on.
      await assertEffortsSupported(ctx, policy.allowedModels)
    }
    const current = readPolicy(domain, sessionId)
    if (samePolicy(current, policy)) {
      return {
        updated: false,
        sessionId,
        policy: current,
        dropped: routeLabels(dropped),
        ...(liveAgent === undefined ? {} : policyView(ctx, domain, liveAgent)),
      }
    }
    await writePolicy(domain, sessionId, policy)
    return {
      updated: true,
      sessionId,
      policy: readPolicy(domain, sessionId),
      dropped: routeLabels(dropped),
      ...(liveAgent === undefined ? {} : policyView(ctx, domain, liveAgent)),
    }
  }

  throw new Error(`unknown endpoint "${method}"`)
}

/** HTTP adapter for the prefix route. */
async function handleApi(ctx, domain, req, res) {
  try {
    if (req.method !== 'POST') {
      writeJson(res, { ok: false, error: { code: 'bad-method', message: 'only POST is supported' } }, 405)
      return
    }
    // Every state change goes through here, so the origin check sits in front
    // of all of them rather than in each endpoint.
    assertSameOrigin(req)
    const url = new URL(req.url ?? '/', 'http://localhost')
    const method = url.pathname.slice(API_PREFIX.length).replace(/^\/+|\/+$/g, '')
    if (!/^[A-Za-z][A-Za-z0-9]*$/.test(method)) {
      writeJson(res, { ok: false, error: { code: 'bad-endpoint', message: `unknown endpoint "${method}"` } })
      return
    }
    const value = await dispatch(ctx, domain, method, await readBody(req))
    writeJson(res, { ok: true, value })
  } catch (error) {
    writeJson(res, {
      ok: false,
      error: { code: 'request-failed', message: error instanceof Error ? error.message : String(error) },
    })
  }
}
