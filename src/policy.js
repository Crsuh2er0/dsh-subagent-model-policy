/**
 * Pure policy model shared by both halves of the plugin.
 *
 * The stored shape is deliberately JSON-only and versionless: a policy is an
 * exact allowlist of `provider/model` routes, and each route may narrow the
 * reasoning efforts a child may request on that route. Two "absent" answers
 * exist and mean different things:
 *
 *   - no policy at all  → the Session has never been configured, so a child may
 *     only reuse the parent's own route (DSH's shipped behaviour);
 *   - an empty allowlist → the user explicitly allowed nothing, so every
 *     explicit child route is refused.
 *
 * Keeping those apart is what makes "revoke everything" expressible without
 * silently falling back to the permissive default.
 */

/** Stable key for one provider/model pair. */
export function routeKey(route) {
  return `${route.provider}\u0000${route.model}`
}

/** Whether a value is a non-empty string. */
function isNonEmptyString(value) {
  return typeof value === 'string' && value.length > 0
}

/**
 * Reject malformed, duplicate, or inconsistent route entries.
 * @param input - candidate `{ provider, model, efforts? }` list.
 * @returns the normalized route list (`efforts` omitted when not supplied).
 * @throws when any entry is malformed or repeated.
 */
export function normalizeRoutes(input) {
  if (!Array.isArray(input)) throw new Error('allowedModels must be an array of provider/model routes')
  const seen = new Set()
  const routes = []
  for (const candidate of input) {
    if (candidate === null || typeof candidate !== 'object' || Array.isArray(candidate)) {
      throw new Error('each allowed model must be an object with provider and model')
    }
    const { provider, model, efforts } = candidate
    if (!isNonEmptyString(provider) || !isNonEmptyString(model)) {
      throw new Error('each allowed model needs a non-empty provider and model')
    }
    const key = routeKey({ provider, model })
    if (seen.has(key)) throw new Error(`duplicate model route: ${provider}/${model}`)
    seen.add(key)
    if (efforts === undefined) {
      routes.push({ provider, model })
      continue
    }
    if (!Array.isArray(efforts)) throw new Error(`efforts for ${provider}/${model} must be an array`)
    const unique = []
    for (const effort of efforts) {
      if (!isNonEmptyString(effort)) throw new Error(`efforts for ${provider}/${model} must be non-empty strings`)
      if (unique.includes(effort)) throw new Error(`duplicate reasoning effort "${effort}" for ${provider}/${model}`)
      unique.push(effort)
    }
    routes.push({ provider, model, efforts: unique })
  }
  return routes
}

/**
 * Detach a route list into a caller-owned value.
 *
 * Both halves keep route lists in long-lived places (the storage domain, the
 * editor's draft), so every hand-off copies the `efforts` arrays as well:
 * sharing one would let a caller's later edit rewrite durable state.
 *
 * @param routes - stored or incoming `{ provider, model, efforts? }` list.
 * @returns a new list with copied effort arrays.
 */
export function cloneRoutes(routes) {
  return routes.map(route => {
    if (route.efforts === undefined) return { provider: route.provider, model: route.model }
    // Fail closed on a malformed stored list: spreading a string would turn it
    // into one "effort" per character, which the guard would then accept.
    return {
      provider: route.provider,
      model: route.model,
      efforts: Array.isArray(route.efforts) ? [...route.efforts] : [],
    }
  })
}

/**
 * Detach a stored policy into a caller-owned value.
 * @param policy - stored or incoming policy; `null` means "never configured".
 * @returns a detached policy, or `null`.
 */
export function clonePolicy(policy) {
  if (policy === null || policy === undefined) return null
  return { allowedModels: cloneRoutes(policy.allowedModels) }
}

/** Whether two policies are the same value. */
export function samePolicy(left, right) {
  return JSON.stringify(left ?? null) === JSON.stringify(right ?? null)
}

/**
 * The allowed efforts recorded for one route.
 *
 * @returns `undefined` when the route is unconstrained (or absent), the exact
 *   list when it is constrained, and `[]` when a stored value is malformed:
 *   a corrupt record must fail closed, not silently lift the limit.
 */
export function effortsFor(policy, provider, model) {
  if (policy === null) return undefined
  const route = policy.allowedModels.find(item => item.provider === provider && item.model === model)
  if (route === undefined) return undefined
  if (route.efforts === undefined) return undefined
  return Array.isArray(route.efforts) ? route.efforts : []
}

/** Whether an exact route is on the allowlist. */
export function allowsRoute(policy, provider, model) {
  if (policy === null) return false
  return policy.allowedModels.some(route => route.provider === provider && route.model === model)
}

/**
 * Split routes into the ones a deployment ceiling still admits and the ones
 * it no longer does.
 *
 * A stored policy can outlive a ceiling edit: the global allowlist may be
 * narrowed after a Session policy was saved. The leftover route is already
 * unusable (DSH refuses an explicit selection of it before any tool body
 * runs), and refusing the whole write over it would make every unrelated
 * edit fail from an editor that no longer renders it at all. The write
 * boundary therefore drops it and reports it, which keeps a stored policy a
 * subset of the ceiling.
 *
 * @param routes - normalized routes.
 * @param global - deployment allowlist, or `undefined` when there is no ceiling.
 * @returns `{ kept, dropped }`; nothing is dropped without a ceiling.
 */
export function splitByCeiling(routes, global) {
  if (global === undefined) return { kept: routes, dropped: [] }
  const allowed = new Set(global.map(routeKey))
  const kept = []
  const dropped = []
  for (const route of routes) {
    if (allowed.has(routeKey(route))) kept.push(route)
    else dropped.push(route)
  }
  return { kept, dropped }
}

/**
 * Validate one model-facing delegation request against a policy.
 *
 * Two restrictions stack. The deployment-wide allowlist (`global`) is applied
 * by DSH itself before any tool body runs and is never widened here; this
 * function only *narrows* it further with the Session policy the user edited.
 * When `global` is supplied, a route outside it is reported as a deployment
 * restriction so the message does not look like a Session-policy bug.
 *
 * `null` Session policy (never configured) reproduces DSH's shipped rule: an
 * explicit route must equal the parent's own route. The effort is deliberately
 * not checked there, because the stock tool leaves it to the adapter's
 * `resolveCallConfig`, which rejects an effort the model does not support.
 * Adding a stricter rule here would silently change default behaviour.
 *
 * @param policy - Session policy, or `null` when never configured.
 * @param parent - the delegating agent's effective `{ provider, model, reasoningEffort }`.
 * @param request - the model-facing `provider` / `model` / `reasoning_effort` fields.
 * @param global - the deployment allowlist, when the Host can read it.
 * @returns `undefined` when the call selects nothing, otherwise the validated selection.
 * @throws when the selection is malformed or not permitted by either layer.
 */
export function validateSelection(policy, parent, request, global = undefined) {
  const wantsProvider = request.provider !== undefined
  const wantsModel = request.model !== undefined
  const wantsEffort = request.reasoning_effort !== undefined
  if (!wantsProvider && !wantsModel && !wantsEffort) return undefined
  if (!wantsProvider || !wantsModel) {
    throw new Error(wantsEffort
      ? 'child LLM `reasoning_effort` requires both `provider` and `model`'
      : 'child LLM `provider` and `model` must be supplied together')
  }
  if (!isNonEmptyString(request.provider) || !isNonEmptyString(request.model)) {
    throw new Error('child LLM `provider` and `model` must be non-empty')
  }
  if (wantsEffort && !isNonEmptyString(request.reasoning_effort)) {
    throw new Error('child LLM `reasoning_effort` must be a non-empty string')
  }
  const { provider, model } = request

  // Deployment restriction first: it is the outer bound and cannot be waived.
  // Naming the parent route explicitly earns no exemption here, because the
  // stock tool does not exempt it either: inheriting is always allowed, but
  // *selecting* a route is a request that the ceiling must admit.
  if (global !== undefined && global !== null) {
    if (global.allowedModels.length === 0) {
      throw new Error('this deployment authorizes no child LLM route for explicit selection')
    }
    if (!global.allowedModels.some(route => route.provider === provider && route.model === model)) {
      throw new Error(`child LLM route "${provider}/${model}" is not allowed by this deployment's subagent model selection`)
    }
  }

  const isParentRoute = parent?.provider === provider && parent?.model === model
  if (policy === null) {
    if (!isParentRoute) {
      throw new Error(`child LLM route "${provider}/${model}" is not allowed for this Session: `
        + 'no subagent model policy is configured, so explicit selection is limited to the parent route')
    }
    // No effort check: the stock tool validates an explicit effort through the
    // adapter, and a stricter rule here would change unconfigured behaviour.
    return { provider, model, ...(wantsEffort ? { reasoningEffort: request.reasoning_effort } : {}) }
  }
  if (!allowsRoute(policy, provider, model)) {
    throw new Error(`child LLM route "${provider}/${model}" is not allowed for this Session`)
  }
  if (wantsEffort) {
    const allowed = effortsFor(policy, provider, model)
    if (allowed !== undefined && !allowed.includes(request.reasoning_effort)) {
      throw new Error(allowed.length === 0
        ? `"${provider}/${model}" may not be given an explicit reasoning effort in this Session`
        : `reasoning effort "${request.reasoning_effort}" is not allowed for "${provider}/${model}"; `
          + `allowed: ${allowed.join(', ')}`)
    }
  }
  return { provider, model, ...(wantsEffort ? { reasoningEffort: request.reasoning_effort } : {}) }
}

/**
 * Validate the route a child would inherit when the call selects nothing.
 *
 * DSH's shipped rule lets a child always inherit its parent's route, which
 * would make a Session policy meaningless for the common case of a call that
 * names no model. This Session therefore treats inheritance as a selection
 * too: the inherited route, and the inherited reasoning effort when the policy
 * narrows it, must both be allowed. A `null` policy is unconfigured and keeps
 * the shipped behaviour, because the parent route is then the only usable one
 * by definition.
 *
 * @param policy - Session policy, or `null` when never configured.
 * @param parent - the delegating agent's effective `{ provider, model, reasoningEffort }`.
 * @throws when the inherited route or effort is outside the policy.
 */
export function validateInherited(policy, parent) {
  if (policy === null) return
  if (parent?.provider === undefined || parent?.model === undefined) return
  const listed = policy.allowedModels
    .map(route => `${route.provider}/${route.model}`)
    .join(', ') || 'none'
  if (!allowsRoute(policy, parent.provider, parent.model)) {
    throw new Error(`a subagent would inherit "${parent.provider}/${parent.model}", which this Session's policy `
      + (policy.allowedModels.length === 0
        ? 'does not allow any model; configure the policy before delegating'
        : `does not allow; pass \`provider\` and \`model\` explicitly (allowed here: ${listed})`))
  }
  if (parent.reasoningEffort === undefined) return
  const allowed = effortsFor(policy, parent.provider, parent.model)
  if (allowed !== undefined && !allowed.includes(parent.reasoningEffort)) {
    // An empty list is a limit, not a missing setting: naming an effort
    // explicitly cannot succeed on this route, so do not suggest it.
    if (allowed.length === 0) {
      const alternative = policy.allowedModels.some(route => (
        (route.provider !== parent.provider || route.model !== parent.model)
        && (route.efforts === undefined || route.efforts.length > 0)
      ))
      throw new Error(`a subagent would inherit reasoning effort "${parent.reasoningEffort}" for `
        + `"${parent.provider}/${parent.model}", but this Session's policy allows no explicit reasoning `
        + `effort on that route; ${alternative
          ? 'select another allowed route explicitly, or clear the policy'
          : 'clear the policy or allow an effort on it'}`)
    }
    throw new Error(`a subagent would inherit reasoning effort "${parent.reasoningEffort}" for `
      + `"${parent.provider}/${parent.model}", which this Session's policy does not allow; `
      + `pass \`reasoning_effort\` explicitly (allowed here: ${allowed.join(', ')})`)
  }
}

/** Human-readable one-line summary of a policy. */
export function describePolicy(policy) {
  if (policy === null) return 'not configured (children may reuse only the parent route)'
  if (policy.allowedModels.length === 0) return 'no model allowed (explicit child model selection is refused)'
  return policy.allowedModels.map(route => (
    route.efforts === undefined
      ? `${route.provider}/${route.model}`
      : `${route.provider}/${route.model} [${route.efforts.length === 0 ? 'no explicit effort' : route.efforts.join(', ')}]`
  )).join('; ')
}
