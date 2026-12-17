import type { FastifyInstance } from 'fastify'
import { getUserProfile, verifyUserPassword } from '../userProfile.js'

const attempts = new Map<string, { count: number; until: number }>()

export function registerAuthRoutes(app: FastifyInstance) {
  app.post('/api/auth/login', async (req, reply) => {
    const ip = req.ip
    const record = attempts.get(ip)
    if (record && record.until > Date.now()) {
      const wait = Math.ceil((record.until - Date.now()) / 1000)
      return reply.code(429).send({ error: `尝试次数过多，请 ${wait} 秒后再试` })
    }
    const body = (req.body || {}) as { username?: string; password?: string }
    const username = String(body.username ?? '').trim()
    const password = String(body.password || '')
    const account = getUserProfile()
    if ((username && username !== account.username) || !verifyUserPassword(password)) {
      const next = { count: (record?.count || 0) + 1, until: 0 }
      if (next.count >= 5) {
        next.until = Date.now() + 5 * 60_000
        next.count = 0
      }
      attempts.set(ip, next)
      return reply.code(401).send({ error: '账号或密码错误' })
    }
    attempts.delete(ip)
    const token = app.jwt.sign({ sub: account.username })
    return { token, username: account.username, displayName: account.displayName, avatar: account.avatar }
  })

  app.get('/api/auth/me', async () => ({ user: getUserProfile().username, ...getUserProfile() }))
}
