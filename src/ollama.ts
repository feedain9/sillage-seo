import { request } from 'node:http'

type LocalTransport = (
  path: '/api/tags' | '/api/chat',
  signal: AbortSignal,
  body?: object,
) => Promise<unknown>

const local: LocalTransport = (path, signal, body) =>
  new Promise((resolve, reject) => {
    const req = request(
      {
        host: '127.0.0.1',
        port: 11434,
        path,
        signal,
        agent: false,
        method: body ? 'POST' : 'GET',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      },
      (res) => {
        res.once('error', reject)
        if (res.statusCode !== 200) {
          res.destroy()
          reject(new Error('Ollama ne répond pas. Vérifie le modèle et la mémoire disponible.'))
          return
        }
        const chunks: Buffer[] = []
        let bytes = 0
        res.on('data', (chunk: Buffer) => {
          bytes += chunk.length
          if (bytes > 1024 * 1024) return res.destroy(new Error('Réponse locale trop longue.'))
          chunks.push(chunk)
        })
        res.on('end', () => {
          try {
            resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')))
          } catch {
            reject(new Error('Réponse Ollama illisible.'))
          }
        })
      },
    )
    req.once('error', reject)
    req.end(body ? JSON.stringify(body) : undefined)
  })
const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object'
export async function ollamaModels(send: LocalTransport = local) {
  const payload = await send('/api/tags', AbortSignal.timeout(2500))
  if (!isObject(payload) || !Array.isArray(payload.models))
    throw new Error('Liste de modèles illisible.')
  const names = payload.models.flatMap((entry) => {
    if (!isObject(entry) || entry.remote_host || entry.remote_model) return []
    const name = entry.name
    if (
      typeof name !== 'string' ||
      name.length > 180 ||
      !/^[\w.\-/]+(?::[\w.-]+)?$/.test(name) ||
      /cloud/i.test(name) ||
      !isObject(entry.details) ||
      !entry.details.family ||
      !entry.details.format
    )
      return []
    return [name]
  })
  return [...new Set(names)].sort()
}
export async function askOllama(
  model: string,
  prompt: string,
  signal: AbortSignal,
  send: LocalTransport = local,
) {
  if (!model || !(await ollamaModels(send)).includes(model))
    throw new Error('Sélectionne un modèle local installé dans Ollama.')
  const payload = await send('/api/chat', AbortSignal.any([signal, AbortSignal.timeout(120000)]), {
    model,
    stream: false,
    keep_alive: '2m',
    options: { num_predict: 480, temperature: 0.2 },
    messages: [{ role: 'user', content: prompt }],
  })
  if (
    !isObject(payload) ||
    payload.done !== true ||
    !isObject(payload.message) ||
    typeof payload.message.content !== 'string' ||
    !payload.message.content.trim()
  )
    throw new Error('Aucune réponse complète du modèle local.')
  return payload.message.content.trim().slice(0, 12000)
}
