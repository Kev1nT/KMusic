import crypto from 'node:crypto'
import { config } from './config.js'
import { getSetting, setSetting } from './db.js'

/**
 * 单用户（管理员）的账号资料。
 * 存在 settings 表的 `user.account` 键下；初始密码仍来自 ADMIN_PASSWORD 环境变量，
 * 在个人中心改过密码后以这里的 scrypt 哈希为准（环境变量仅作初始值）。
 */
export interface UserAccountRecord {
  username: string
  displayName: string
  bio: string
  avatar: string
  passwordHash: string
  passwordSalt: string
}

export interface UserProfilePublic {
  username: string
  displayName: string
  bio: string
  avatar: string
  /** 是否已设置过自己的密码（false = 仍在使用 ADMIN_PASSWORD 初始密码） */
  hasCustomPassword: boolean
}

const KEY = 'user.account'
const DEFAULTS: UserAccountRecord = {
  username: 'admin',
  displayName: '管理员',
  bio: '',
  avatar: '',
  passwordHash: '',
  passwordSalt: '',
}

function readRecord(): UserAccountRecord {
  const stored = getSetting<Partial<UserAccountRecord>>(KEY, {})
  return { ...DEFAULTS, ...stored }
}

function writeRecord(rec: UserAccountRecord) {
  setSetting(KEY, rec)
}

export function getUserProfile(): UserProfilePublic {
  const r = readRecord()
  return {
    username: r.username || DEFAULTS.username,
    displayName: r.displayName,
    bio: r.bio,
    avatar: r.avatar,
    hasCustomPassword: Boolean(r.passwordHash && r.passwordSalt),
  }
}

export function updateUserProfile(patch: { username?: string; displayName?: string; bio?: string; avatar?: string }) {
  const rec = readRecord()
  if (patch.username !== undefined) rec.username = patch.username
  if (patch.displayName !== undefined) rec.displayName = patch.displayName
  if (patch.bio !== undefined) rec.bio = patch.bio
  if (patch.avatar !== undefined) rec.avatar = patch.avatar
  writeRecord(rec)
  return getUserProfile()
}

function hashPassword(password: string, salt: string): Buffer {
  return crypto.scryptSync(password, salt, 64)
}

export function verifyUserPassword(password: string): boolean {
  const rec = readRecord()
  if (rec.passwordHash && rec.passwordSalt) {
    try {
      const got = hashPassword(password, rec.passwordSalt)
      const want = Buffer.from(rec.passwordHash, 'hex')
      return want.length === got.length && crypto.timingSafeEqual(got, want)
    } catch {
      return false
    }
  }
  // 还没改过密码：沿用 ADMIN_PASSWORD（sha256 定长比较避免时序泄露）
  const a = crypto.createHash('sha256').update(password).digest()
  const b = crypto.createHash('sha256').update(config.adminPassword).digest()
  return crypto.timingSafeEqual(a, b)
}

export function setUserPassword(password: string) {
  const rec = readRecord()
  const salt = crypto.randomBytes(16).toString('hex')
  rec.passwordSalt = salt
  rec.passwordHash = hashPassword(password, salt).toString('hex')
  writeRecord(rec)
}
