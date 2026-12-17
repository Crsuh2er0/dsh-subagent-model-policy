/**
 * Browser half: the per-Session policy button in the Session header, and the
 * new-Session defaults page under Settings.
 *
 * Data channel: the plugin's own prefix route under `/subagent-model-policy/api`
 * (see the Host half). Every call is a same-origin `POST` returning
 * `{ ok: true, value }` or `{ ok: false, error }`, so the browser half needs no
 * generated Remote code while still riding the page's authenticated origin.
 *
 * Visible text goes through `ctx.locale`, and colors come from `--dsw-alias-*`
 * theme tokens so both surfaces follow the active locale and light/dark mode.
 * The single literal is the modal scrim, which has to darken the page in
 * either theme and therefore cannot be a theme color.
 */
window.__ModuleLoader__.load({
  id: 'dsh-subagent-model-policy',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useCallback, useEffect, useMemo, useState, useSyncExternalStore } = React

    /** Locale namespace and API prefix. */
    const NS = 'subagent-model-policy'
    const API = '/subagent-model-policy/api'

    const COPY = {
      zh: {
        button: '子代理模型策略',
        title: '子代理可用模型',
        subtitle: '只影响本会话之后发起的子代理；已经运行的子代理不受影响。',
        note: '按提供商与模型精确允许。取消某个模型上的全部思考强度，等于不允许它指定强度。',
        inherited: '这是子代理会话：默认沿用父会话的策略，也可以在这里单独覆盖。',
        parentOnly: '当前未设置策略：子代理只能沿用本会话自己的模型。',
        emptyPolicy: '策略已设置但没有允许任何模型：子代理的显式模型选择会被拒绝。',
        inheritBlocked: '注意：本会话当前模型不在策略内，因此不指定模型的委派会被直接拒绝。请让子代理显式选择上面允许的模型。',
        ceilingNote: '此部署只授权下列模型，本会话只能在其中再收窄：',
        current: '本会话模型',
        parent: '父会话',
        loading: '正在加载…',
        loadError: '加载失败：',
        retry: '重试',
        save: '保存',
        cancel: '取消',
        reset: '清除策略',
        close: '关闭',
        saved: '已保存，之后的子代理调用立即生效。',
        noCatalog: '没有可用模型。部署上限可能过窄，或没有注册任何提供商。',
        pickerEmpty: '没有可用的提供商/模型行。',
        defaultsTitle: '新会话默认子代理模型',
        defaultsHint: '为新建会话设置初始允许的模型与思考强度；已有会话不受影响，也不会被覆盖。新勾选的模型默认允许它的全部思考强度，取消勾选某个强度后才会写入明确的强度列表；全部取消等于不允许它指定强度。',
        defaultsSaved: '默认值已保存。',
        defaultsError: '默认值保存失败：',
        defaultsEmpty: '未设置默认值：新会话沿用「仅本会话模型」。',
        sectionLabel: '子代理模型策略',
        droppedModels: '以下模型已不再被部署授权，已从策略中移除：',
        staleModels: '以下已选模型当前不在部署授权范围内，保存时会自动移除：',
        saveError: '保存失败：',
        defaultsLoadError: '默认值加载失败：',
      },
      en: {
        button: 'Subagent model policy',
        title: 'Models available to subagents',
        subtitle: 'Applies to subagents started later in this Session; running children are unchanged.',
        note: 'Routes match an exact provider and model. Clearing every effort on a model means it may not be given an explicit effort.',
        inherited: 'This is a subagent Session: it inherits the parent policy by default and can be overridden here.',
        parentOnly: 'No policy is set: subagents may only reuse this Session\'s own model.',
        emptyPolicy: 'A policy is set with no allowed model: explicit child model selection is refused.',
        inheritBlocked: 'Heads-up: this Session\'s own model is not on the policy, so a delegation that omits the model is refused. Have the subagent select one of the allowed models above.',
        ceilingNote: 'This deployment authorizes only the models below; this Session can narrow that list further:',
        current: 'This Session\'s model',
        parent: 'Parent Session',
        loading: 'Loading…',
        loadError: 'Could not load: ',
        retry: 'Retry',
        save: 'Save',
        cancel: 'Cancel',
        reset: 'Clear policy',
        close: 'Close',
        saved: 'Saved. Later subagent calls use this policy immediately.',
        noCatalog: 'No models are available. The deployment ceiling may be too narrow, or no provider is registered.',
        pickerEmpty: 'No provider/model row is available.',
        defaultsTitle: 'Default subagent models for new Sessions',
        defaultsHint: 'Set the initial allowed models and reasoning efforts for new Sessions. Existing Sessions are untouched. A newly checked model allows all of its efforts until one is unchecked, which starts an explicit list; clearing every effort means it may not be given an explicit effort.',
        defaultsSaved: 'Defaults saved.',
        defaultsError: 'Could not save defaults: ',
        defaultsEmpty: 'No defaults set: new Sessions start with "this Session\'s model only".',
        sectionLabel: 'Subagent model policy',
        droppedModels: 'These models are no longer authorized by this deployment and were removed from the policy: ',
        staleModels: 'These selected models are not authorized by this deployment right now; saving removes them: ',
        saveError: 'Could not save: ',
        defaultsLoadError: 'Could not load defaults: ',
      },
    }

    const CSS = `
.smpm-button{appearance:none;border:1px solid transparent;border-radius:8px;width:30px;height:30px;background:transparent;color:var(--dsw-alias-label-tertiary);display:inline-flex;align-items:center;justify-content:center;cursor:pointer;padding:0}
.smpm-button:hover:not(:disabled){color:var(--dsw-alias-label-primary);background:var(--dsw-alias-interactive-bg-hover)}
.smpm-button:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}
.smpm-button:disabled{opacity:.45;cursor:default}
.smpm-button svg{width:16px;height:16px}
.smpm-backdrop{position:fixed;inset:0;z-index:90;background:rgba(0,0,0,.45);display:flex;align-items:center;justify-content:center;padding:20px}
.smpm-dialog{box-sizing:border-box;width:min(720px,100%);height:min(560px,calc(100vh - 128px));display:flex;flex-direction:column;gap:10px;padding:14px 16px;border:1px solid var(--dsw-alias-border-l2);border-radius:12px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);box-shadow:var(--dsw-shadow-lv2);font-size:13px}
.smpm-dialog *{box-sizing:border-box}
.smpm-head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;flex:none}
.smpm-head h2{margin:0;font-size:15px;font-weight:600;line-height:1.4}
.smpm-head p{margin:4px 0 0;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:1.5}
.smpm-close{appearance:none;font:inherit;border:1px solid transparent;border-radius:6px;width:22px;height:22px;display:inline-flex;align-items:center;justify-content:center;background:transparent;color:var(--dsw-alias-label-tertiary);font-size:18px;line-height:1;cursor:pointer;padding:0;flex:none}
.smpm-close:hover{color:var(--dsw-alias-label-primary);background:var(--dsw-alias-interactive-bg-hover)}
.smpm-note{margin:0;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:1.6;flex:none}
.smpm-scroll{flex:1 1 auto;overflow:auto;min-height:120px;border:1px solid var(--dsw-alias-border-l1);border-radius:8px;background:var(--dsw-alias-bg-layer-3);padding:4px 12px}
.smpm-group h3{font-size:12px;font-weight:500;margin:10px 0 2px;color:var(--dsw-alias-label-tertiary);line-height:1.5}
.smpm-route{padding:7px 0;border-bottom:1px solid var(--dsw-alias-border-l1)}
.smpm-route:last-child{border-bottom:0}
.smpm-check{display:flex;align-items:center;gap:8px;font-size:13px;line-height:1.5;cursor:pointer}
.smpm-check input{accent-color:var(--dsw-alias-brand-primary);margin:0;flex:none}
.smpm-check code{margin-left:auto;font-family:ui-monospace,"Cascadia Code",Consolas,"Courier New",monospace;font-size:11px;color:var(--dsw-alias-label-tertiary);overflow-wrap:anywhere}
.smpm-efforts{display:flex;flex-wrap:wrap;gap:6px;padding:7px 0 0 24px}
.smpm-effort{display:inline-flex;align-items:center;gap:5px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2);border-radius:6px;padding:3px 7px;color:var(--dsw-alias-label-secondary);font-size:11px;line-height:1.6;cursor:pointer}
.smpm-effort input{accent-color:var(--dsw-alias-brand-primary);margin:0}
.smpm-actions{display:flex;justify-content:flex-end;gap:8px;flex-wrap:wrap;align-items:center;flex:none}
.smpm-primary,.smpm-secondary{appearance:none;font:inherit;border-radius:8px;padding:6px 14px;border:1px solid var(--dsw-alias-border-l2);background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer;font-size:13px;line-height:1.5}
.smpm-secondary:hover:not(:disabled){color:var(--dsw-alias-label-primary);background:var(--dsw-alias-interactive-bg-hover)}
.smpm-primary{background:var(--dsw-alias-label-primary);color:var(--dsw-alias-bg-base);border-color:transparent}
.smpm-primary:hover:not(:disabled){filter:brightness(1.08)}
.smpm-primary:disabled,.smpm-secondary:disabled{opacity:.45;cursor:default}
.smpm-spacer{flex:1}
.smpm-error{color:var(--dsw-alias-state-error-primary);font-size:12px;margin:0;line-height:1.6}
.smpm-error-block{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.smpm-error-block .smpm-error{flex:1 1 auto}
.smpm-success{color:var(--dsw-alias-state-success-primary);font-size:12px;margin:0;line-height:1.6}
.smpm-warn{color:var(--dsw-alias-state-warn-primary);font-size:12px;margin:0;line-height:1.6;flex:none}
.smpm-settings{display:flex;flex-direction:column;gap:10px;padding:4px 0;color:var(--dsw-alias-label-primary);font-size:13px}
.smpm-settings h3{margin:0;font-size:15px;font-weight:600;line-height:1.4}
.smpm-settings p{margin:0;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:1.6}
.smpm-settings .smpm-scroll{flex:none;min-height:0;max-height:min(420px,50vh)}
@media(max-width:520px){.smpm-dialog{padding:12px}.smpm-check code{font-size:10px}}
`

    /** Key of one route. */
    const keyOf = route => `${route.provider}\u0000${route.model}`

    /** Provider/model routes from an API field, tolerating a missing or odd value. */
    function routeList(value) {
      return Array.isArray(value)
        ? value.filter(route => route !== null && typeof route === 'object'
          && typeof route.provider === 'string' && typeof route.model === 'string')
        : []
    }

    /** Detached editor draft from stored routes. */
    function draftOf(routes) {
      return routes.map(route => ({
        provider: route.provider,
        model: route.model,
        ...(route.efforts === undefined ? {} : { efforts: [...route.efforts] }),
      }))
    }

    /**
     * Flip one effort in a draft.
     *
     * A route stored without an effort list means "no extra limit", and the
     * picker shows every advertised effort as checked for it. Toggling must
     * start from that effective set: starting from [] would turn one uncheck
     * into "allow only this one".
     */
    function toggleDraftEffort(draft, route, effort, supported) {
      return draft.map(item => {
        if (keyOf(item) !== keyOf(route)) return item
        const permitted = item.efforts ?? supported
        return {
          ...item,
          efforts: permitted.includes(effort)
            ? permitted.filter(value => value !== effort)
            : [...permitted, effort],
        }
      })
    }

    /** The advertised effort ids of one catalogue model. */
    const effortsOf = model => (model?.efforts ?? []).map(effort => effort.id)

    /** Flatten the catalogue into one entry per provider/model. */
    function groupModels(catalog) {
      const groups = []
      for (const group of catalog?.groups ?? []) {
        const rows = group.models.map(model => ({ provider: group.id, model }))
        if (rows.length > 0) groups.push({ id: group.id, name: group.name || group.id, rows })
      }
      return groups
    }

    /** Total models across every provider. */
    const modelCount = catalog => (catalog?.groups ?? []).reduce((total, group) => total + group.models.length, 0)

    /**
     * One same-origin API call, unwrapping the `{ ok, value }` envelope.
     *
     * `API` is root-absolute and the Host registers the same root-absolute
     * prefix, so resolving it against the document's own base URL only supplies
     * the origin: the request always lands on `<origin>/subagent-model-policy/api`.
     * (A reverse proxy that mounts the GUI below a sub-path would need both
     * halves to switch to a base-relative prefix; this plugin does not.)
     */
    async function call(method, body) {
      const response = await fetch(new URL(API + '/' + method, document.baseURI), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body ?? {}),
      })
      let envelope
      try {
        envelope = await response.json()
      } catch {
        throw new Error(`HTTP ${response.status}`)
      }
      if (envelope?.ok !== true) throw new Error(envelope?.error?.message ?? `HTTP ${response.status}`)
      return envelope.value
    }

    /** Subscribe to locale changes so visible text follows the active language. */
    function useTranslate(ctx) {
      useSyncExternalStore(
        listener => ctx.locale.subscribe(listener),
        () => ctx.locale.getSnapshot(),
      )
      const translate = useMemo(() => ctx.locale.bind(NS), [ctx])
      return useCallback(key => translate(key), [translate])
    }

    /**
     * Contain a failure inside this plugin's own surface.
     *
     * A slot entry that throws is replaced by nothing at all — the host logs
     * `slot entry crashed in '<slot>'` and leaves a hole in the header. Wrapping
     * the editor keeps a bug in one panel from erasing the entry, and shows the
     * message instead of a blank box.
     */
    class SurfaceBoundary extends React.Component {
      constructor(props) {
        super(props)
        this.state = { failure: null }
      }

      static getDerivedStateFromError(error) {
        return { failure: error }
      }

      componentDidCatch(error) {
        // Console only: the panel already renders the message.
        console.error('[subagent-model-policy]', error)
      }

      render() {
        if (this.state.failure !== null) {
          return h('p', { className: 'smpm-error', role: 'alert' },
            `${NS}: ${this.state.failure instanceof Error ? this.state.failure.message : String(this.state.failure)}`)
        }
        return this.props.children
      }
    }

    /** Injected stylesheet, removed when the plugin unloads. */
    function Styles() {
      return h('style', { 'data-plugin': NS }, CSS)
    }

    /** The shared provider/model picker. */
    function RouteList({ catalog, draft, onToggle, onToggleEffort, disabled, emptyText }) {
      const groups = useMemo(() => groupModels(catalog), [catalog])
      const selected = useMemo(() => new Map(draft.map(route => [keyOf(route), route])), [draft])
      if (groups.length === 0) {
        // Never vanish silently: an empty picker states why it has nothing.
        return h('p', { className: 'smpm-note', role: 'status' }, emptyText ?? '')
      }
      return h('div', null, groups.map(group => h('section', { key: group.id, className: 'smpm-group' },
        h('h3', null, group.name),
        group.rows.map(({ provider, model }) => {
          const route = selected.get(`${provider}\u0000${model.id}`)
          const supported = effortsOf(model)
          const permitted = route?.efforts === undefined ? supported : route.efforts
          return h('div', { key: model.id, className: 'smpm-route' },
            h('label', { className: 'smpm-check' },
              h('input', {
                type: 'checkbox',
                checked: route !== undefined,
                disabled,
                onChange: event => onToggle(provider, model, event.target.checked),
              }),
              h('span', null, model.name || model.id),
              h('code', null, `${provider}/${model.id}`)),
            route === undefined || supported.length === 0 ? null : h('div', { className: 'smpm-efforts' },
              supported.map(effort => h('label', { key: effort, className: 'smpm-effort' },
                h('input', {
                  type: 'checkbox',
                  checked: permitted.includes(effort),
                  disabled,
                  onChange: () => onToggleEffort(route, effort, supported),
                }),
                effort))))
        }))))
    }

    /**
     * Draft routes the deployment ceiling no longer admits.
     *
     * This mirrors the Host's write boundary exactly: a route is dropped only
     * when the ceiling does not list it. A route missing from the catalogue
     * for another reason (a provider that is temporarily unavailable, a
     * retired model) is not stale, because the write keeps it.
     *
     * @param ceiling - the ceiling the Host last reported, or `undefined`.
     * @param draft - routes currently selected in the editor.
     */
    function staleRoutesOf(ceiling, draft) {
      if (!Array.isArray(ceiling)) return []
      // The ceiling crosses the same network boundary as `dropped`, so it is
      // filtered the same way before a malformed entry can poison a key.
      const offered = new Set(routeList(ceiling).map(route => keyOf(route)))
      return draft.filter(route => !offered.has(keyOf(route)))
    }

    /**
     * Warn about draft routes the deployment ceiling no longer admits.
     *
     * A stored policy can outlive a ceiling edit: the global allowlist changed
     * after it was saved, so the route is already unusable and the editor no
     * longer renders it. Naming them here, before the save drops them, keeps
     * an invisible entry from being a surprise.
     */
    function StaleRoutes({ ceiling, draft, text }) {
      const stale = useMemo(() => staleRoutesOf(ceiling, draft), [ceiling, draft])
      if (stale.length === 0) return null
      return h('p', { className: 'smpm-warn', role: 'status' },
        `${text}${stale.map(route => `${route.provider}/${route.model}`).join(', ')}`)
    }

    /** The header button and its dialog. */
    function PolicyButton({ sessionId, ctx }) {
      const t = useTranslate(ctx)
      const [open, setOpen] = useState(false)
      const [loading, setLoading] = useState(false)
      const [busy, setBusy] = useState(false)
      const [loadError, setLoadError] = useState('')
      const [saveError, setSaveError] = useState('')
      const [dropped, setDropped] = useState([])
      const [saved, setSaved] = useState(false)
      const [view, setView] = useState(null)
      // The policy as stored, read by Session id. Kept apart from `view` because
      // it survives a failed `policy` call: without it the dialog would claim
      // "no policy" while the editor held a real one, and Save could then wipe it.
      const [stored, setStored] = useState(null)
      const [catalog, setCatalog] = useState(null)
      const [draft, setDraft] = useState([])
      // Whether `draft` reflects what is stored. Save stays disabled until it
      // does: writing a draft that was never read back could silently replace a
      // real policy with an empty one after a failed read.
      const [policyKnown, setPolicyKnown] = useState(false)

      const load = useCallback(async () => {
        setLoading(true)
        setLoadError('')
        setSaveError('')
        setDropped([])
        setPolicyKnown(false)
        try {
          // The catalogue is what the editor renders from, so it is fetched on
          // its own: a failure in the optional Session context must never blank
          // the model list. Each failure is reported with its own message so a
          // blank panel always says why.
          let catalogView
          try {
            catalogView = await call('catalog', { sessionId })
          } catch (cause) {
            setCatalog(null)
            setLoadError(`catalog: ${cause instanceof Error ? cause.message : String(cause)}`)
            return
          }
          setCatalog(catalogView)
          try {
            const storedView = await call('storedPolicy', { sessionId })
            setStored(storedView.policy)
            setDraft(storedView.policy === null ? [] : draftOf(storedView.policy.allowedModels))
            // Only now does `draft` provably mirror the stored policy.
            setPolicyKnown(true)
          } catch (cause) {
            // Keep the previous draft: clearing it here would let a later Save
            // overwrite a policy that was merely unreadable for a moment.
            setLoadError(`storedPolicy: ${cause instanceof Error ? cause.message : String(cause)}`)
          }
          try {
            setView(await call('policy', { sessionId }))
          } catch {
            // Session context is decoration; `stored` still describes the policy.
            setView(null)
          }
        } finally {
          setLoading(false)
        }
      }, [sessionId])

      useEffect(() => {
        if (open) void load()
      }, [open, load])

      useEffect(() => {
        if (!open) return undefined
        const onKey = event => { if (event.key === 'Escape') setOpen(false) }
        window.addEventListener('keydown', onKey)
        return () => window.removeEventListener('keydown', onKey)
      }, [open])

      const toggleRoute = useCallback((provider, model, checked) => {
        setSaved(false)
        setDraft(previous => {
          const key = `${provider}\u0000${model.id}`
          if (!checked) return previous.filter(route => keyOf(route) !== key)
          if (previous.some(route => keyOf(route) === key)) return previous
          const supported = effortsOf(model)
          return [...previous, {
            provider,
            model: model.id,
            ...(supported.length === 0 ? {} : { efforts: supported }),
          }]
        })
      }, [])

      const toggleEffort = useCallback((route, effort, supported) => {
        setSaved(false)
        setDraft(previous => toggleDraftEffort(previous, route, effort, supported))
      }, [])

      const save = useCallback(async policy => {
        setBusy(true)
        setSaveError('')
        setDropped([])
        setSaved(false)
        try {
          const result = await call('setPolicy', { sessionId, policy })
          // The write response always carries the stored policy, but the Session
          // context around it only exists when the Host could resolve the Agent.
          setStored(result.policy)
          setDraft(result.policy === null ? [] : draftOf(result.policy.allowedModels))
          setPolicyKnown(true)
          // The route line can only be refreshed when the Host still resolves
          // the Agent, but the policy part must always follow the write: keeping
          // the old one would show a stale policy (and a stale warning) next to a
          // successful save.
          setView(previous => {
            if (result.parentRoute !== undefined) return result
            return previous === null ? null : { ...previous, policy: result.policy }
          })
          setDropped(routeList(result.dropped))
          setSaved(true)
        } catch (cause) {
          setSaveError(cause instanceof Error ? cause.message : String(cause))
        } finally {
          setBusy(false)
        }
      }, [sessionId])

      // This plugin's own API is a plain same-origin route, not a Remote namespace,
// so the slot's `useAccess` predicate does not describe it. Gating the editor
// on it would disable every control for a principal the predicate never knew
// about; the Host refuses an unauthorized write on its own instead.
      const disabled = busy

      const trigger = h('button', {
        type: 'button',
        className: 'smpm-button',
        title: t('button'),
        'aria-label': t('button'),
        onClick: () => { setSaved(false); setOpen(true) },
      }, h('svg', { viewBox: '0 0 16 16', 'aria-hidden': 'true' },
        h('path', {
          d: 'M2 4.5h12M2 8h12M2 11.5h12',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: '1.4',
          strokeLinecap: 'round',
        }),
        h('circle', { cx: '5.5', cy: '4.5', r: '1.7', fill: 'currentColor' }),
        h('circle', { cx: '10', cy: '8', r: '1.7', fill: 'currentColor' }),
        h('circle', { cx: '6.5', cy: '11.5', r: '1.7', fill: 'currentColor' })))

      if (!open) return h(React.Fragment, null, h(Styles, null), trigger)

      const policy = view?.policy ?? stored
      const isSubagent = view?.isSubagent === true
      const parentRoute = view?.parentRoute
      const status = policy === null
        ? (isSubagent ? t('inherited') : t('parentOnly'))
        : policy.allowedModels.length === 0 ? t('emptyPolicy') : null
      const hasModels = modelCount(catalog) > 0

      return h(React.Fragment, null,
        h(Styles, null),
        trigger,
        h('div', {
          className: 'smpm-backdrop',
          onMouseDown: event => { if (event.target === event.currentTarget) setOpen(false) },
        }, h('section', {
          className: 'smpm-dialog',
          role: 'dialog',
          'aria-modal': 'true',
          'aria-label': t('title'),
        },
        h('header', { className: 'smpm-head' },
          h('div', null, h('h2', null, t('title')), h('p', null, t('subtitle'))),
          h('button', { type: 'button', className: 'smpm-close', onClick: () => setOpen(false), 'aria-label': t('close') }, '×')),
        h('p', { className: 'smpm-note' }, t('note')),
        status === null ? null : h('p', { className: 'smpm-note' }, status),
        parentRoute?.provider === undefined ? null : h('p', { className: 'smpm-note' },
          `${isSubagent ? t('parent') : t('current')}: ${parentRoute.provider}/${parentRoute.model}`
          + (parentRoute.reasoningEffort === undefined ? '' : ` (${parentRoute.reasoningEffort})`)),
        // Warn before the user discovers it by a failing delegation: a call that
        // omits the model inherits this route, and the policy now refuses that.
        policy !== null && parentRoute?.provider !== undefined
          && !policy.allowedModels.some(route => route.provider === parentRoute.provider && route.model === parentRoute.model)
          ? h('p', { className: 'smpm-warn', role: 'status' }, t('inheritBlocked'))
          : null,
        // The deployment ceiling is read-only here: this plugin may only narrow
        // it, and the list below is already filtered to what both layers admit.
        Array.isArray(view?.ceiling)
          ? h('p', { className: 'smpm-note' },
            `${t('ceilingNote')} ${view.ceiling.length === 0
              ? '—'
              : view.ceiling.map(route => `${route.provider}/${route.model}`).join(', ')}`)
          : null,
        loading ? h('p', { className: 'smpm-note', role: 'status' }, t('loading')) : null,
        loadError === '' ? null : h('div', { className: 'smpm-error-block' },
          h('p', { className: 'smpm-error', role: 'alert' }, `${t('loadError')}${loadError}`),
          h('button', { type: 'button', className: 'smpm-secondary', onClick: () => { void load() } }, t('retry'))),
        saveError === '' ? null : h('p', { className: 'smpm-error', role: 'alert' }, `${t('saveError')}${saveError}`),
        dropped.length === 0 ? null : h('p', { className: 'smpm-warn', role: 'status' },
          `${t('droppedModels')}${dropped.map(route => `${route.provider}/${route.model}`).join(', ')}`),
        // Until the stored policy is read back, the draft may still belong to
        // the previous Session, so it is not compared against this ceiling.
        h(StaleRoutes, { ceiling: catalog?.ceiling, draft: policyKnown ? draft : [], text: t('staleModels') }),
        h('div', { className: 'smpm-scroll' },
          catalog === null
            ? h('p', { className: 'smpm-note', role: 'status' },
              loading ? t('loading') : (loadError === '' ? t('noCatalog') : t('loadError')))
            : hasModels
              ? h(RouteList, { catalog, draft, onToggle: toggleRoute, onToggleEffort: toggleEffort, disabled, emptyText: t('pickerEmpty') })
              : h('p', { className: 'smpm-note', role: 'status' }, t('noCatalog'))),
        saved ? h('p', { className: 'smpm-success', role: 'status' }, t('saved')) : null,
        h('footer', { className: 'smpm-actions' },
          // Clearing writes `null`, which is as destructive as an empty save, so
          // it needs the same guard: never clear a policy that was not read.
          h('button', { type: 'button', className: 'smpm-secondary', disabled: disabled || !policyKnown, onClick: () => { void save(null) } }, t('reset')),
          h('span', { className: 'smpm-spacer' }),
          h('button', { type: 'button', className: 'smpm-secondary', disabled: busy, onClick: () => setOpen(false) }, t('cancel')),
          // Save stays enabled whenever a catalogue was loaded at all: a route
          // the user already picked must remain writable even if a later reload
          // of the catalogue failed. It is held back only when the stored policy
          // was never read, since then the draft could be an empty stand-in.
          h('button', {
            type: 'button',
            className: 'smpm-primary',
            disabled: disabled || !policyKnown,
            onClick: () => { void save({ allowedModels: draft }) },
          }, t('save'))))))
    }

    /** Settings page for the new-Session defaults. */
    function DefaultsPage({ ctx }) {
      const t = useTranslate(ctx)
      const [loading, setLoading] = useState(true)
      const [busy, setBusy] = useState(false)
      const [loadError, setLoadError] = useState('')
      const [saveError, setSaveError] = useState('')
      const [dropped, setDropped] = useState([])
      const [saved, setSaved] = useState(false)
      const [catalog, setCatalog] = useState(null)
      const [draft, setDraft] = useState([])

      const load = useCallback(async () => {
        setLoading(true)
        setLoadError('')
        setSaveError('')
        setDropped([])
        try {
          const [defaults, catalogView] = await Promise.all([call('defaults'), call('catalog')])
          setCatalog(catalogView)
          setDraft(draftOf(defaults.defaultAllowedModels))
        } catch (cause) {
          setLoadError(cause instanceof Error ? cause.message : String(cause))
        } finally {
          setLoading(false)
        }
      }, [])

      useEffect(() => { void load() }, [load])

      const toggleRoute = useCallback((provider, model, checked) => {
        setSaved(false)
        setDraft(previous => {
          const key = `${provider}\u0000${model.id}`
          if (!checked) return previous.filter(route => keyOf(route) !== key)
          if (previous.some(route => keyOf(route) === key)) return previous
          // No effort list on check: an absent list means "no extra limit", so
          // a default does not pin today's advertised efforts into every new
          // Session. Unchecking one effort creates the explicit list.
          return [...previous, { provider, model: model.id }]
        })
      }, [])

      const toggleEffort = useCallback((route, effort, supported) => {
        setSaved(false)
        setDraft(previous => toggleDraftEffort(previous, route, effort, supported))
      }, [])

      const save = useCallback(async () => {
        setBusy(true)
        setSaveError('')
        setDropped([])
        setSaved(false)
        try {
          const result = await call('saveDefaults', { allowedModels: draft })
          setDraft(draftOf(result.defaultAllowedModels))
          setDropped(routeList(result.dropped))
          // A successful write proves the data the failed load could not read,
          // so a load error must not sit next to a success message.
          setLoadError('')
          setSaved(true)
        } catch (cause) {
          setSaveError(cause instanceof Error ? cause.message : String(cause))
        } finally {
          setBusy(false)
        }
      }, [draft])

      const hasModels = modelCount(catalog) > 0

      return h('div', { className: 'smpm-settings' },
        h(Styles, null),
        h('h3', null, t('defaultsTitle')),
        h('p', null, t('defaultsHint')),
        loadError === '' ? null : h('p', { className: 'smpm-error', role: 'alert' }, `${t('defaultsLoadError')}${loadError}`),
        saveError === '' ? null : h('p', { className: 'smpm-error', role: 'alert' }, `${t('defaultsError')}${saveError}`),
        dropped.length === 0 ? null : h('p', { className: 'smpm-warn', role: 'status' },
          `${t('droppedModels')}${dropped.map(route => `${route.provider}/${route.model}`).join(', ')}`),
        h(StaleRoutes, { ceiling: catalog?.ceiling, draft, text: t('staleModels') }),
        draft.length === 0 ? h('p', null, t('defaultsEmpty')) : null,
        // The same scrollable panel the dialog uses keeps a 23-provider
        // catalogue from pushing the Save button off the page.
        h('div', { className: 'smpm-scroll' },
          loading
            ? h('p', { className: 'smpm-note', role: 'status' }, t('loading'))
            : hasModels
              ? h(RouteList, { catalog, draft, onToggle: toggleRoute, onToggleEffort: toggleEffort, disabled: busy, emptyText: t('pickerEmpty') })
              : h('p', { className: 'smpm-note' }, t('noCatalog'))),
        h('div', { className: 'smpm-actions' },
          h('button', {
            type: 'button',
            className: 'smpm-primary',
            disabled: busy || loading || catalog === null,
            onClick: () => { void save() },
          }, t('save'))),
        saved ? h('p', { className: 'smpm-success', role: 'status' }, t('defaultsSaved')) : null)
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { zh: COPY.zh, en: COPY.en }), 'subagent-model-policy: dictionaries')
        const t = ctx.locale.bind(NS)

        ctx.slots.inject('conversation.session.header.utilities', () => ctx.slots.register({
          name: 'conversation.session.header.utilities',
          id: 'subagent-model-policy',
          order: 92,
          label: () => t('button'),
        }, props => h(SurfaceBoundary, null, h(PolicyButton, {
          sessionId: props.sessionId,
          ctx,
        }))))

        // The blank New Session page hides the header utilities, so the same
        // editor is offered from the Hero's right-aligned options row instead.
        // The header's true corner is a single-occupant slot already taken by
        // the right-sidebar opener, so it is not an extension point here.
        ctx.slots.inject('conversation.hero.options', () => ctx.slots.register({
          name: 'conversation.hero.options',
          id: 'subagent-model-policy',
          order: 92,
          label: () => t('button'),
        }, props => h(SurfaceBoundary, null, h(PolicyButton, {
          sessionId: props.sessionId,
          ctx,
        }))))

        ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section',
          id: 'subagent-model-policy',
          order: 33,
          label: () => t('sectionLabel'),
        }, () => h(SurfaceBoundary, null, h(DefaultsPage, { ctx }))))
      },
    }
  },
})
