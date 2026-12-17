# Subagent model policy

An installable DeepSeek Harness bundle that decides, per Session, exactly which models and reasoning efforts a subagent may select — and which defaults every new Session starts from.

## Features

- **Per-Session allowlist.** A compact policy button sits in the Session header utilities, beside the sandbox-allowlist control, and in the right-aligned options row of the blank New Session page (the header utilities are hidden there). It lists every registered provider, its advertised models, and each model's reasoning efforts.
- **Editable while the Session runs.** A saved policy is consulted on the next delegation, so a change applies immediately. Subagents that are already running keep the route they started with.
- **New-Session defaults.** A **Subagent model policy** page under Settings chooses the allowlist a brand-new Session is seeded with, including each route's reasoning-effort list, and validates an effort against what the model advertises before saving. Existing Sessions are never rewritten.
- **Model-facing discovery.** `list_subagent_model_policy` reports the current policy and, per allowed route, the reasoning efforts that route actually offers.
- **Two distinct "nothing allowed" answers.** A Session with no policy may only reuse its own model; a Session with an *empty* policy refuses every explicit child route. Both are expressible, so "revoke everything" does not silently fall back to the permissive default.
- **Inheritance counts as a choice.** With a policy set, a delegation that names no model inherits the parent route, and that inheritance is validated too: if the parent route (or its reasoning effort) is not allowed, the call is refused with a message listing the allowed routes. Otherwise a policy would only bind calls that happen to name a model. A Session with no policy keeps DSH's shipped behaviour, where the parent route is the only usable one by definition.

## How enforcement works

The plugin registers a `ctx.tools.guard()`. A guard is the only denial mechanism in DSH that holds regardless of listener order, and it runs after every `tools/pre-execute` listener, so no other plugin can re-allow a call this plugin refused. The guard only refuses; it never rewrites arguments, because a rewritten call would no longer match what the model was told it could send.

Effort validation has two layers. With no Session policy configured, it is left to `ctx.llm.resolveCallConfig()` inside the stock delegation tool, so an adapter that rejects an effort still produces its own diagnostic. With a policy configured, the guard additionally enforces the per-route effort allowlist before the call starts.

### The deployment ceiling is never widened

DSH's `subagent-model-selection-settings` row is a deployment-wide allowlist that the stock delegation tool enforces before any tool body runs. This plugin treats it as a read-only ceiling: it is read from the `configEditor` entry, never written, and the Session policy may only narrow it.

The two layers stack. A route must be admitted by **both** the deployment ceiling and the Session policy, so a globally forbidden model cannot be enabled from a Session's header button. The editor says so: the catalogue is filtered to what both layers admit, the discovery tool marks such routes `blocked by the deployment ceiling`, and a refusal from the ceiling names the deployment rather than the Session.

A ceiling can also be narrowed *after* a policy was stored. The leftover route is already unusable, and it is no longer even rendered by the editor, so refusing the whole write over it would make every unrelated edit fail. Both `setPolicy` and `saveDefaults` therefore drop such routes and return them as `dropped`; the editor lists them before the save (a draft route the ceiling no longer admits) and after it (what was removed).

Inheriting the parent route is the one path that stays open regardless of the ceiling, because DSH itself always allows a child to reuse its parent's route. That is what keeps a Session usable when its own model is outside the ceiling. Naming that route *explicitly* is a different matter: it is an explicit selection and is subject to the ceiling, so with an empty ceiling it is refused just like any other explicit route.

## Storage

Policies live in a plugin-owned `storageDomain` (`subagent_model_policy`, one record per Session, `per-record` layout), not in a Session event. DSH's shipped `subagent/model-selection-policy` record stops folding after its first event and requires at least one route, so it can express neither "revoke everything" nor a mid-Session change. Keeping the policy in the domain also means a read and a write always observe the same store the guard consults.

A stored record that no longer parses is backed up and skipped rather than wedging the domain; that Session simply falls back to "never configured".

## No runtime dependencies

Both halves ship with **no** runtime dependencies, and that is deliberate.

A Host plugin installed from a directory is a `linked` module layer: it does not receive the installation's package table. Importing `@deepseek-ai/*` host packages or a second copy of `zod` from such a plugin either fails to resolve at activation, or duplicates a class across the module boundary. So:

- `index.js` uses only the JavaScript globals the runtime provides (`Buffer`, `URL`, `setTimeout`) and the local `./src/*` modules;
- `src/schema.js` implements the exact `{ parse, safeParse }` surface the storage domain calls;
- the tool definition is a plain object rather than a `defineTool()` result, which is only a validating wrapper over the same fields;
- the host packages this plugin consumes are reached through `ctx.*` services, never by importing them.

## Data channel

The browser half talks to the Host through the plugin's own prefix route under `/subagent-model-policy/api`, using same-origin `POST` and a `{ ok, value }` envelope. That needs no generated Remote code and rides the page's existing authenticated origin.

## Endpoints

| Method | Purpose |
|---|---|
| `catalog` | Models and advertised efforts, already narrowed to the deployment ceiling. |
| `storedPolicy` | One Session's stored policy by id. Needs no live Agent. |
| `policy` | The editor's full context: the stored policy, whether it is a subagent Session, its parent route, and the deployment ceiling. Needs a live Agent. |
| `setPolicy` | Replace or clear (`null`) one Session's policy. Drops routes outside the current ceiling and returns them as `dropped`. Needs no live Agent. |
| `defaults` / `saveDefaults` | Read or write the new-Session defaults, effort lists included; a default outside the ceiling is dropped and returned as `dropped`. |

Every read the editor depends on for rendering is Agent-independent. The catalogue is global, and a stored policy is addressed by Session id, so a Session the Host has not entered — a just-closed page, a fork it restarted away from, an id handed out before the Agent is entered — still shows a populated editor. Only `policy`, which exists to decorate the editor, requires a live Agent; the Client requests it separately and drops the route line when it fails instead of blanking the list.

## Install

In DSH open **Plugins** → **Add plugin**, select this package directory, then enable the **Subagent model policy** bundle for the active profile.

## Limitations

- The UI half targets the Web GUI.
- **The API route has no login of its own.** It is a plain web-server handler, so it inherits whatever reach the listener has rather than the page's session. Cross-site browser requests are refused (a request whose `Sec-Fetch-Site` is not `same-origin`/`none`, or whose `Origin` disagrees with `Host`, never reaches an endpoint), which closes the CSRF path; a non-browser client that can reach the port can still read and rewrite a Session's policy. The damage stays bounded because a policy can only *narrow* the deployment ceiling, never widen it. Bind DSH to loopback if that reach is not intended.
- The guard covers the stock `subagent` and `subagent_fork` tool names. A third-party delegation tool needs its own guard.
- Per-child model routing requires a provider whose `capabilities.agentOptions` is set; a provider without it can still inherit the default route but cannot run an explicit override.
- An effort list records what the model advertised when it was saved, and it is only checked at save time. If a provider later removes an effort, the editor no longer renders it, so the next save is refused with a message naming it; remove and re-add the model to rebuild the list from what the model now advertises. Until then the guard enforces the stored ids literally: a removed effort is still admitted (the adapter may reject it later), while a newly added effort is refused.
- Stored policy records are not pruned when a Session is archived, so the domain keeps one small row per Session that ever had a policy.
