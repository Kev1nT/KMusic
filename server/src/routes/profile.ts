import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { getUserProfile, setUserPassword, updateUserProfile, verifyUserPassword } from '../userProfile.js'

const profileSchema = z.object({
  username: z
    .string()
    .trim()
    .min(2, '账号至少 2 个字符')
    .max(32, '账号最多 32 个字符')
    .regex(/^[\w\u4e00-\u9fa5.-]+$/, '账号只能包含字母、数字、中文、点、下划线和连字符')
    .optional(),
  displayName: z.string().trim().max(40, '昵称最多 40 个字符').optional(),
  bio: z.string().trim().max(160, '个人简介最多 160 个字符').optional(),
  avatar: z.string().max(3_000_000, '头像太大，请换一张小一些的图片').optional(),
})

const passwordSchema = z.object({
  oldPassword: z.string().min(1, '请输入当前密码'),
  newPassword: z.string().min(6, '新密码至少 6 位').max(128, '新密码太长'),
})

const AVATAR_RE = /^data:image\/(?:png|jpeg|jpg|webp|gif);base64,/i

export function registerProfileRoutes(app: FastifyInstance) {
  app.get('/api/profile', async () => getUserProfile())

  app.put('/api/profile', { bodyLimit: 4 * 1024 * 1024 }, async (req, reply) => {
    const parsed = profileSchema.safeParse(req.body || {})
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.issues[0]?.message || '参数错误' })
    const patch = parsed.data
    if (patch.avatar && patch.avatar.length > 0 && !AVATAR_RE.test(patch.avatar)) {
      return reply.code(400).send({ error: '头像必须是图片（data URL）' })
    }
    return updateUserProfile(patch)
  })

  app.post('/api/profile/password', async (req, reply) => {
    const parsed = passwordSchema.safeParse(req.body || {})
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.issues[0]?.message || '参数错误' })
    const { oldPassword, newPassword } = parsed.data
    if (!verifyUserPassword(oldPassword)) return reply.code(400).send({ error: '当前密码不正确' })
    if (oldPassword === newPassword) return reply.code(400).send({ error: '新密码不能和当前密码相同' })
    setUserPassword(newPassword)
    return { ok: true, message: '密码已修改，下次登录请使用新密码' }
  })
}
