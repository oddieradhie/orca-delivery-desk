import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { OrcaWorkerApi } from 'orca/worker'
import { countJsonObjects, measureJsonBytes, measurePanelPostBytes, measureStructuredCloneBytes } from '../../src/core/store'

const STORAGE_HOST_MAX_BYTES = 256 * 1024
const PANEL_POST_HOST_MAX_BYTES = 256 * 1024
const PANEL_RESULT_HOST_MAX_BYTES = 1024 * 1024
const PANEL_HOST_MAX_OBJECTS = 10_000

function tooLargeError(method: string, detail: string): Error {
  return Object.assign(new Error(`${method} refused: ${detail}`), { code: 'too_large' })
}

// Mirrors Orca's Zod v4 z.json() validation: rejects undefined object properties,
// non-finite numbers, sparse/undefined array items, functions, symbols, bigints,
// non-plain objects (Date, Map, Set, class instances, etc.), and cycles.
export function findNonJsonPath(value: unknown, path = '$', seen = new WeakSet<object>()): string | null {
  if (value === null) return null
  const t = typeof value
  if (t === 'boolean' || t === 'string') return null
  if (t === 'number') return Number.isFinite(value) ? null : `${path} (non-finite number)`
  if (t !== 'object') return `${path} (${t})`
  if (seen.has(value as object)) return `${path} (circular reference)`
  seen.add(value as object)
  try {
    if (Array.isArray(value)) {
      for (let i = 0; i < value.length; i += 1) {
        if (!(i in value)) return `${path}[${i}] (hole)`
        const bad = findNonJsonPath(value[i], `${path}[${i}]`, seen)
        if (bad) return bad
      }
      return null
    }
    const proto = Object.getPrototypeOf(value)
    if (proto !== Object.prototype && proto !== null) {
      return `${path} (non-plain object)`
    }
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      const bad = findNonJsonPath(v, `${path}.${k}`, seen)
      if (bad) return bad
    }
    return null
  } finally {
    seen.delete(value as object)
  }
}

export interface HostCallRecord {
  method: string
  params: unknown
}

export interface MockHostState {
  storage: Record<string, unknown>
  settings: Record<string, unknown>
  secrets: Record<string, string>
}

export interface MockWorkerHandle {
  calls: HostCallRecord[]
  refusals: Array<{ method: string; code: string }>
  logs: string[]
  posts: Array<{ event: string; payload: unknown }>
  data(): MockHostState
  callsOf(method: string): HostCallRecord[]
  request<T = unknown>(name: string, input?: unknown, options?: { signal?: AbortSignal; timeoutMs?: number }): Promise<T>
  command<T = unknown>(id: string, args?: unknown): Promise<T>
  deactivate(): Promise<void>
}

const WORKER_METHODS = new Map<string, string | null>([
  ['storage.get', 'storage:own'],
  ['storage.set', 'storage:own'],
  ['storage.delete', 'storage:own'],
  ['storage.keys', 'storage:own'],
  ['secrets.get', 'secrets:own'],
  ['secrets.set', 'secrets:own'],
  ['secrets.delete', 'secrets:own'],
  ['secrets.protection', 'secrets:own'],
  ['settings.get', 'settings:own'],
  ['settings.set', 'settings:own'],
  ['workspace.list', 'workspace:read'],
  ['agent.launch', 'agent:launch'],
  ['notifications.show', 'notifications:show'],
  ['statusBar.update', null]
])

export async function mountTestWorker(
  workerModule: { default: (orca: OrcaWorkerApi) => unknown; deactivate?: () => unknown },
  options: {
    secretProtection?: 'os-keyring' | 'unavailable'
    settings?: Record<string, unknown>
    storage?: Record<string, unknown>
    secrets?: Record<string, string>
    getSecret?: (key: string) => Promise<string | null>
    results?: Record<string, unknown>
  } = {}
): Promise<MockWorkerHandle> {
  const manifestPath = resolve(import.meta.dirname, '..', '..', 'orca-plugin.json')
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
    capabilities?: Array<{ kind: string }>
    contributes?: {
      settings?: Array<{
        key: string
        type: 'string' | 'boolean' | 'number' | 'integer'
        enum?: unknown[]
        minimum?: number
        maximum?: number
        maxLength?: number
      }>
    }
  }
  const caps = new Set((manifest.capabilities ?? []).map((c) => c.kind))
  const declaredSettings = new Map((manifest.contributes?.settings ?? []).map((s) => [s.key, s]))
  const store: MockHostState = {
    storage: { ...(options.storage ?? {}) },
    settings: { ...(options.settings ?? {}) },
    secrets: { ...(options.secrets ?? {}) }
  }
  const calls: HostCallRecord[] = []
  const refusals: Array<{ method: string; code: string }> = []
  const logs: string[] = []
  const posts: Array<{ event: string; payload: unknown }> = []
  const handlers = new Map<string, (input: unknown, ctx: unknown) => unknown>()
  const commands = new Map<string, (args: unknown, ctx: unknown) => unknown>()
  const settingsListeners = new Set<(ev: { key: string }) => void>()
  const storageListeners = new Set<(ev: { key: string }) => void>()

  const host = {
    has: (method: string) => WORKER_METHODS.has(method),
    call: async (method: string, params?: unknown): Promise<unknown> => {
      calls.push({ method, params })
      if (!WORKER_METHODS.has(method)) {
        refusals.push({ method, code: 'unknown_method' })
        throw Object.assign(new Error(`Unknown method ${method}`), { code: 'unknown_method' })
      }
      const reqCap = WORKER_METHODS.get(method)
      if (reqCap && !caps.has(reqCap)) {
        refusals.push({ method, code: 'capability_denied' })
        throw Object.assign(new Error(`Missing capability ${reqCap}`), { code: 'capability_denied' })
      }
      if (options.results && method in options.results) {
        return options.results[method]
      }
      const p = (params ?? {}) as Record<string, unknown>
      if (method === 'secrets.protection') {
        return { status: options.secretProtection ?? 'os-keyring' }
      }
      if (method === 'statusBar.update') return { ok: true }
      if (method === 'notifications.show') return { delivered: true }
      if (method === 'workspace.list') return { workspaces: [], truncated: false }
      if (method === 'agent.launch') return { terminalId: 'term-mock-1' }
      if (method === 'storage.get') return { value: store.storage[String(p.key)] ?? null }
      if (method === 'storage.set') {
        const badJson = findNonJsonPath(p.value)
        if (badJson) {
          refusals.push({ method: 'storage.set', code: 'non_json' })
          throw Object.assign(new Error(`storage.set refused: non-JSON value at ${badJson}`), { code: 'invalid_input' })
        }
        const serializedBytes = measureJsonBytes(p.value)
        if (serializedBytes > STORAGE_HOST_MAX_BYTES) {
          refusals.push({ method: 'storage.set', code: 'too_large' })
          throw tooLargeError('storage.set', `value is ${serializedBytes} bytes > ${STORAGE_HOST_MAX_BYTES}`)
        }
        store.storage[String(p.key)] = structuredClone(p.value)
        for (const fn of storageListeners) fn({ key: String(p.key) })
        return { ok: true }
      }
      if (method === 'storage.delete') {
        delete store.storage[String(p.key)]
        return { ok: true }
      }
      if (method === 'storage.keys') return { keys: Object.keys(store.storage) }
      if (method === 'settings.get') return { settings: { ...store.settings } }
      if (method === 'settings.set') {
        const key = String(p.key)
        const spec = declaredSettings.get(key)
        if (!spec) {
          refusals.push({ method: 'settings.set', code: 'invalid_input' })
          throw Object.assign(new Error(`the plugin declares no setting ${key}`), { code: 'invalid_input' })
        }
        const badJson = findNonJsonPath(p.value)
        if (badJson) {
          refusals.push({ method: 'settings.set', code: 'non_json' })
          throw Object.assign(new Error(`settings.set refused: non-JSON value at ${badJson}`), { code: 'invalid_input' })
        }
        const val = p.value
        const isNum = typeof val === 'number' && Number.isFinite(val)
        const typeOk =
          spec.type === 'string'
            ? typeof val === 'string'
            : spec.type === 'boolean'
              ? typeof val === 'boolean'
              : isNum && (spec.type === 'number' || Number.isInteger(val))
        if (!typeOk) {
          refusals.push({ method: 'settings.set', code: 'invalid_input' })
          throw Object.assign(new Error(`${key} must be a ${spec.type}`), { code: 'invalid_input' })
        }
        if (spec.enum && !spec.enum.some((allowed) => allowed === val)) {
          refusals.push({ method: 'settings.set', code: 'invalid_input' })
          throw Object.assign(new Error(`${key} must be one of ${spec.enum.map((a) => JSON.stringify(a)).join(', ')}`), { code: 'invalid_input' })
        }
        if (isNum && spec.minimum !== undefined && (val as number) < spec.minimum) {
          refusals.push({ method: 'settings.set', code: 'invalid_input' })
          throw Object.assign(new Error(`${key} must be at least ${spec.minimum}`), { code: 'invalid_input' })
        }
        if (isNum && spec.maximum !== undefined && (val as number) > spec.maximum) {
          refusals.push({ method: 'settings.set', code: 'invalid_input' })
          throw Object.assign(new Error(`${key} must be at most ${spec.maximum}`), { code: 'invalid_input' })
        }
        const maxLen = spec.maxLength ?? 10_000
        if (typeof val === 'string' && val.length > maxLen) {
          refusals.push({ method: 'settings.set', code: 'invalid_input' })
          throw Object.assign(new Error(`${key} must be at most ${maxLen} characters`), { code: 'invalid_input' })
        }
        store.settings[key] = val
        for (const fn of settingsListeners) fn({ key })
        return { ok: true }
      }
      if (method === 'secrets.get') {
        if (options.getSecret) return { value: await options.getSecret(String(p.key)) }
        return { value: store.secrets[String(p.key)] ?? null }
      }
      if (method === 'secrets.set') {
        if ((options.secretProtection ?? 'os-keyring') !== 'os-keyring') {
          throw Object.assign(new Error('OS keyring unavailable'), { code: 'action_failed' })
        }
        store.secrets[String(p.key)] = String(p.value)
        return { ok: true }
      }
      if (method === 'secrets.delete') {
        delete store.secrets[String(p.key)]
        return { ok: true }
      }
      return { ok: true }
    }
  }

  const orca = {
    api: { major: 1, minor: 10 },
    host,
    grantedCapabilities: Array.from(caps),
    log: (msg: string) => { logs.push(String(msg)) },
    commands: {
      register: (id: string, fn: (args: unknown, ctx: unknown) => unknown) => {
        commands.set(id, fn)
        return { dispose: () => { commands.delete(id) } }
      }
    },
    events: {
      on: () => ({ dispose: () => {} })
    },
    hooks: {
      on: () => ({ dispose: () => {} })
    },
    panels: {
      handle: (name: string, fn: (input: unknown, ctx: unknown) => unknown) => {
        handlers.set(name, fn)
        return { dispose: () => { handlers.delete(name) } }
      },
      post: (event: string, payload: unknown) => {
        const normalized = payload ?? null
        const badJson = findNonJsonPath(normalized)
        if (badJson) {
          refusals.push({ method: 'panels.post', code: 'non_json' })
          logs.push(`orca.panels.post("${event}") dropped: non-JSON value at ${badJson}`)
          return
        }
        const postBytes = measurePanelPostBytes(event, normalized, PANEL_POST_HOST_MAX_BYTES)
        if (postBytes > PANEL_POST_HOST_MAX_BYTES) {
          refusals.push({ method: 'panels.post', code: 'too_large' })
          return
        }
        if (countJsonObjects({ event, payload: normalized }, PANEL_HOST_MAX_OBJECTS) > PANEL_HOST_MAX_OBJECTS) {
          refusals.push({ method: 'panels.post', code: 'too_large' })
          return
        }
        posts.push({ event, payload: structuredClone(normalized) })
      }
    },
    storage: {
      get: async (key: string) => ((await host.call('storage.get', { key })) as { value: unknown }).value,
      set: async (key: string, value: unknown) => { await host.call('storage.set', { key, value }) },
      delete: async (key: string) => { await host.call('storage.delete', { key }) },
      keys: async () => ((await host.call('storage.keys', {})) as { keys: string[] }).keys,
      onDidChange: (fn: (ev: { key: string }) => void) => {
        storageListeners.add(fn)
        return { dispose: () => { storageListeners.delete(fn) } }
      }
    },
    settings: {
      get: async (key?: string) => {
        const all = ((await host.call('settings.get', {})) as { settings: Record<string, unknown> }).settings
        return key === undefined ? all : all[key]
      },
      set: async (key: string, value: unknown) => { await host.call('settings.set', { key, value }) },
      onDidChange: (fn: (ev: { key: string }) => void) => {
        settingsListeners.add(fn)
        return { dispose: () => { settingsListeners.delete(fn) } }
      }
    },
    secrets: {
      get: async (key: string) => ((await host.call('secrets.get', { key })) as { value: string | null }).value,
      set: async (key: string, value: string) => { await host.call('secrets.set', { key, value }) },
      delete: async (key: string) => { await host.call('secrets.delete', { key }) }
    }
  }

  await workerModule.default(orca as unknown as OrcaWorkerApi)

  return {
    calls,
    refusals,
    logs,
    posts,
    data: () => ({
      storage: structuredClone(store.storage),
      settings: structuredClone(store.settings),
      secrets: { ...store.secrets }
    }),
    callsOf: (method: string) => calls.filter((c) => c.method === method),
    request: async <T = unknown>(name: string, input?: unknown, options?: { signal?: AbortSignal; timeoutMs?: number }): Promise<T> => {
      const fn = handlers.get(name)
      if (!fn) throw Object.assign(new Error(`Unknown handler ${name}`), { code: 'unknown_method' })
      if (input !== undefined) {
        const badInput = findNonJsonPath(input)
        if (badInput) {
          refusals.push({ method: 'request', code: 'invalid_input' })
          throw Object.assign(new Error('input: Invalid input'), { code: 'invalid_input' })
        }
      }
      const result = (await fn(input, {
        panel: { id: 'inbox' },
        signal: options?.signal ?? new AbortController().signal
      })) as T
      const normalized = result ?? null
      const resultBytes = measureStructuredCloneBytes(normalized, PANEL_RESULT_HOST_MAX_BYTES)
      if (resultBytes > PANEL_RESULT_HOST_MAX_BYTES) {
        refusals.push({ method: 'request', code: 'too_large' })
        throw tooLargeError('plugin.request', `answer is ${resultBytes} bytes > ${PANEL_RESULT_HOST_MAX_BYTES}`)
      }
      if (countJsonObjects(normalized, PANEL_HOST_MAX_OBJECTS) > PANEL_HOST_MAX_OBJECTS) {
        refusals.push({ method: 'request', code: 'too_large' })
        throw tooLargeError('plugin.request', `answer has more than ${PANEL_HOST_MAX_OBJECTS} objects`)
      }
      const badJson = findNonJsonPath(normalized)
      if (badJson) {
        refusals.push({ method: 'request', code: 'non_json' })
        throw Object.assign(new Error(`${name} answered with a non-JSON value`), { code: 'action_failed' })
      }
      return normalized as T
    },
    command: async <T = unknown>(id: string, args?: unknown): Promise<T> => {
      const fn = commands.get(id)
      if (!fn) throw new Error(`Unknown command ${id}`)
      return (await fn(args, {})) as T
    },
    deactivate: async () => {
      if (workerModule.deactivate) await workerModule.deactivate()
    }
  }
}
