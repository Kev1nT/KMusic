import crypto from 'node:crypto'
import { HttpError, sleep } from '../../util/http.js'
import { resizeCover } from '../../util/covers.js'
import type { AlbumDetail, AlbumSummary, ArtistDetail, ArtistSummary, Quality, Track } from '../../types.js'

/**
 * 酷狗音乐 provider。
 *
 * 酷狗的现实情况（2026-12 实测）：
 * - 搜索 / 歌单 / 歌词：匿名可用（mobilecdn / lyrics.kugou.com）
 * - 取播放直链：**必须登录态**。匿名通道（getSongInfo.php、trackercdn/i/v2）已全部失效，
 *   登录后要走 tracker 网关（v5/v6）并带 token + userid + 设备指纹。
 *
 * 因此这里：
 * - 搜索/专辑/艺人/歌词 走匿名接口，立即可用
 * - getUrl 走 tracker v5，带上账号 cookie 里的 token/userid；没有登录态时返回 null，
 *   上层会提示「需要登录」，不会伪装成「无版权」。
 *
 * 设备指纹（mid/dfid）一旦生成就固定复用，酷狗对频繁变更指纹的请求会触发风控。
 */

const SEARCH_BASE = 'http://mobilecdn.kugou.com/api/v3'
const LYRIC_BASE = 'https://lyrics.kugou.com'
const TRACKER_BASE = 'https://trackercdn.kugou.com/i/v2/'
/** tracker 取链 signKey 盐（标准版） */
const SIGNKEY_SALT = '57ae12eb6890223e355ccfcb74edf70d'
const APPID = '1005'

const KG_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'

function md5(s: string): string {
  return crypto.createHash('md5').update(s).digest('hex')
}

/**
 * 设备 mid：由固定 GUID 派生的大整数（30+ 位十进制）。
 * 全程按字符串处理，绝不能过 Number()，否则精度丢失。
 */
function deriveMid(guid: string): string {
  const hex = md5(guid)
  return BigInt(`0x${hex}`).toString()
}

interface KgCookie {
  token?: string
  userid?: string
  mid?: string
  dfid?: string
}

function parseCookie(cookie?: string): KgCookie {
  const out: KgCookie = {}
  if (!cookie) return out
  for (const part of cookie.split(';')) {
    const idx = part.indexOf('=')
    if (idx < 0) continue
    const k = part.slice(0, idx).trim().toLowerCase()
    const v = part.slice(idx + 1).trim()
    if (k === 'token') out.token = v
    else if (k === 'userid' || k === 'user_id') out.userid = v
    else if (k === 'kugou_api_mid' || k === 'mid') out.mid = v
    else if (k === 'dfid') out.dfid = v
  }
  return out
}

/** 固定设备指纹：同一进程内复用，避免风控 */
let cachedMid = ''
function deviceMid(): string {
  if (!cachedMid) {
    cachedMid = deriveMid(process.env.KG_GUID || 'dsh-kmusic-fixed-device-guid')
  }
  return cachedMid
}

async function getJson(url: string, headers: Record<string, string> = {}, attempts = 3): Promise<any> {
  let lastError: unknown
  for (let i = 0; i < attempts; i++) {
    try {
      const res = await fetch(url, { headers: { 'User-Agent': KG_UA, ...headers } })
      if (!res.ok) throw new HttpError(`酷狗返回 ${res.status}`, 502)
      const text = await res.text()
      if (!text.trim()) throw new HttpError('酷狗返回空响应', 502)
      return JSON.parse(text)
    } catch (err) {
      lastError = err
      await sleep(200 * (i + 1))
    }
  }
  throw lastError
}

/** 酷狗图片地址里的 {size} 占位符要替换成实际尺寸 */
function coverUrl(raw: string, size = 480): string {
  const v = String(raw || '').trim()
  if (!v) return ''
  return resizeCover(v.replace(/\{size\}/g, String(size)), 500)
}

function stripEm(s: string): string {
  return String(s || '').replace(/<[^>]+>/g, '').trim()
}

/** 酷狗搜索返回的音频档位 hash 字段名 → 音质 */
const HASH_FIELD: Record<Quality, string> = {
  hires: 'ResFileHash',
  flac: 'SQFileHash',
  '320': 'HQFileHash',
  '128': 'FileHash',
}

function mapSong(item: any): Track {
  // 酷狗 mobilecdn 返回的字段是**全小写**（songname / singername / album_name / hash ...）
  const artists: string[] = []
  const singerRaw = item.singername || item.SingerName || ''
  if (singerRaw) {
    for (const a of String(singerRaw).split(/[、,&]/)) {
      const n = a.trim()
      if (n) artists.push(n)
    }
  }
  const qualities: Quality[] = []
  if (item.sqhash || item.SQFileHash) qualities.push('flac')
  if (item['320hash'] || item.HQFileHash) qualities.push('320')
  qualities.push('128')

  const albumId = String(item.album_id || item.AlbumID || '')
  const hash = String(item.hash || item.FileHash || '')
  return {
    provider: 'kugou',
    id: hash,
    title: stripEm(item.songname || item.SongName || ''),
    artists: artists.length ? artists : ['未知歌手'],
    album: stripEm(item.album_name || item.AlbumName || ''),
    albumId,
    durationMs: Number(item.duration || item.Duration || 0) * 1000,
    // mobilecdn 搜索不返回专辑封面，用 hash 走专辑图接口成本太高；留空由上层跨平台兜底刮削
    cover: coverUrl(item.image || item.Image || ''),
    qualities,
    vipOnly: Number(item.pay_type || item.PayType || 0) > 0,
    mediaMid: String(item.album_audio_id || item.AlbumAudioID || '') || undefined,
  }
}

export async function searchSongs(keyword: string, page = 1, pageSize = 30): Promise<Track[]> {
  const url = `${SEARCH_BASE}/search/song?keyword=${encodeURIComponent(keyword)}&page=${page}&pagesize=${pageSize}&format=json`
  const data = await getJson(url)
  const list = data?.data?.info || []
  return list.map(mapSong).filter((t: Track) => t.id)
}

export async function searchAlbums(keyword: string): Promise<AlbumSummary[]> {
  const url = `${SEARCH_BASE}/search/album?keyword=${encodeURIComponent(keyword)}&page=1&pagesize=30&format=json`
  const data = await getJson(url).catch(() => null)
  const list = data?.data?.info || []
  return list
    .map((a: any) => ({
      id: String(a.albumid || a.AlbumID || ''),
      name: stripEm(a.albumname || a.AlbumName || ''),
      artist: stripEm(a.singername || a.SingerName || ''),
      cover: coverUrl(a.imgurl || a.Image || ''),
      trackCount: Number(a.songcount || 0) || undefined,
    }))
    .filter((a: AlbumSummary) => a.id && a.name)
}

export async function searchArtists(keyword: string): Promise<ArtistSummary[]> {
  const url = `${SEARCH_BASE}/search/singer?keyword=${encodeURIComponent(keyword)}&page=1&pagesize=30&format=json`
  const data = await getJson(url).catch(() => null)
  // 艺人搜索的列表直接在 data 上，不是 data.info
  const list = Array.isArray(data?.data) ? data.data : data?.data?.info || []
  return list
    .map((a: any) => ({
      id: String(a.singerid || a.SingerId || ''),
      name: stripEm(a.singername || a.SingerName || ''),
      avatar: coverUrl(a.imgurl || a.Image || '', 300),
      songCount: Number(a.songcount || 0) || undefined,
      albumCount: Number(a.albumcount || 0) || undefined,
    }))
    .filter((a: ArtistSummary) => a.id && a.name)
}

export async function getAlbumDetail(id: string): Promise<AlbumDetail> {
  const url = `${SEARCH_BASE}/album/song?albumid=${encodeURIComponent(id)}&page=1&pagesize=200&format=json`
  const data = await getJson(url)
  const info = data?.data?.info || []
  const tracks = info.map(mapSong).filter((t: Track) => t.id)
  if (!tracks.length) throw new HttpError('专辑不存在或暂无曲目', 404)
  return {
    id,
    name: tracks[0].album || '未知专辑',
    artist: tracks[0].artists[0] || '',
    cover: tracks[0].cover,
    trackCount: tracks.length,
    tracks,
  }
}

export async function getArtistDetail(id: string): Promise<ArtistDetail> {
  const url = `${SEARCH_BASE}/singer/song?singerid=${encodeURIComponent(id)}&page=1&pagesize=50&format=json`
  const data = await getJson(url).catch(() => null)
  const info = data?.data?.info || []
  const songs = info.map(mapSong).filter((t: Track) => t.id)
  return {
    id,
    name: songs[0]?.artists[0] || '未知歌手',
    avatar: '',
    songs,
    albums: [],
  }
}

/**
 * 取播放直链（tracker v5）。
 *
 * 酷狗匿名取链已完全失效（getSongInfo.php 返回空 url、trackercdn 返回 Bad key），
 * 必须带登录态 token + userid。没有登录时返回 null，上层会给出「需要登录酷狗」的提示。
 *
 * signKey = md5(hash + salt + appid + mid + userid)
 */
export async function getUrl(id: string, quality: Quality, cookie?: string) {
  const ck = parseCookie(cookie)
  if (!ck.token || !ck.userid) return null

  const hash = String(id || '').trim()
  if (!hash) return null
  const mid = ck.mid || deviceMid()

  // 从高到低依次尝试：hires → flac → 320 → 128
  const order: Quality[] = (['hires', 'flac', '320', '128'] as Quality[]).slice(
    Math.max(0, (['hires', 'flac', '320', '128'] as Quality[]).indexOf(quality)),
  )
  for (const q of order) {
    const qualityParam = q === 'hires' ? 'high' : q === 'flac' ? 'flac' : q
    const key = md5(`${hash}${SIGNKEY_SALT}${APPID}${mid}${ck.userid}`)
    const params = new URLSearchParams({
      key,
      hash,
      appid: APPID,
      pid: '2',
      cmd: '25',
      behavior: 'play',
      mid,
      userid: ck.userid,
      token: ck.token,
      quality: qualityParam,
    })
    try {
      const data = await getJson(`${TRACKER_BASE}?${params.toString()}`, { Referer: 'https://www.kugou.com/' })
      const urls: string[] = Array.isArray(data?.url) ? data.url : []
      const pick = urls.find((u) => /^https?:\/\//i.test(u))
      if (!pick) continue
      const ext = /\.flac(\?|$)/i.test(pick) ? 'flac' : 'mp3'
      const actual: Quality = ext === 'flac' ? (q === 'hires' ? 'hires' : 'flac') : q
      return { url: pick, ext, quality: actual }
    } catch {
      continue
    }
  }
  return null
}

/** 给上层用：判断酷狗当前是否有可用登录态 */
export function hasLogin(cookie?: string): boolean {
  const ck = parseCookie(cookie)
  return Boolean(ck.token && ck.userid)
}

/**
 * 歌词：先搜候选，再下载 LRC。
 * 酷狗的歌词接口匿名可用，hash 是必需的（用歌曲 FileHash 定位最准）。
 */
export async function getLyric(id: string, albumAudioId?: string): Promise<string | null> {
  const hash = String(id || '').trim()
  if (!hash) return null
  const searchUrl =
    `${LYRIC_BASE}/search?ver=1&man=yes&client=mobi&keyword=&duration=&hash=${encodeURIComponent(hash)}` +
    (albumAudioId ? `&album_audio_id=${encodeURIComponent(albumAudioId)}` : '')
  try {
    const found = await getJson(searchUrl, {}, 2)
    const cand = found?.candidates?.[0]
    if (!cand?.id || !cand?.accesskey) return null
    const dlUrl = `${LYRIC_BASE}/download?ver=1&client=mobi&fmt=lrc&charset=utf8&id=${encodeURIComponent(cand.id)}&accesskey=${encodeURIComponent(cand.accesskey)}`
    const dl = await getJson(dlUrl, {}, 2)
    const content = dl?.content
    if (!content) return null
    const text = Buffer.from(String(content), 'base64').toString('utf8').trim()
    return text || null
  } catch {
    return null
  }
}

export async function getPlaylist(id: string) {
  const url = `${SEARCH_BASE}/special/song?specialid=${encodeURIComponent(id)}&page=1&pagesize=300&format=json`
  const data = await getJson(url)
  const info = data?.data?.info || []
  const tracks = info.map(mapSong).filter((t: Track) => t.id)
  return { name: String(data?.data?.specialname || '酷狗歌单'), tracks }
}

export async function getUserPlaylists() {
  return [] as { id: string; name: string; cover: string; count: number }[]
}

export async function getProfile(cookie: string) {
  const ck = parseCookie(cookie)
  return {
    nickname: ck.userid ? `酷狗 ${ck.userid}` : '酷狗账号',
    avatar: '',
    vip: 0,
    uid: ck.userid || '',
  }
}

// ===== 扫码登录 =====
// 酷狗扫码登录链路（都要签名，必须先做设备注册拿 dfid）：
//   1) POST https://userservice.kugou.com/risk/v3/r_register_dev  → data.dfid
//      （AES-128-CBC + RSA 公钥加密，签名走 android 盐）
//   2) GET  https://login-user.kugou.com/v2/qrcode                → data.qrcode（key）+ data.qrcode_img
//   3) GET  https://login-user.kugou.com/v2/get_userinfo_qrcode   → data.status
//        0 = 过期, 1 = 等待扫码, 2 = 已扫码待确认, 4 = 授权成功（data.token / data.userid）

const KG_WEB_SALT = 'NVPh5oo715z5DIWAeQlhMDsWXXQV4hwt'
const KG_ANDROID_SALT = 'OIlwieks28dk2k092lksi2UIkp'
const KG_CLIENTVER = '20489'
const KG_ANDROID_UA = 'Android15-1070-11083-46-0-DiscoveryDRADProtocol-wifi'
const KG_RSA_PUBLIC_KEY = `-----BEGIN PUBLIC KEY-----
MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQDIAG7QOELSYoIJvTFJhMpe1s/gbjDJX51HBNnEl5HXqTW6lQ7LC8jr9fWZTwusknp+sVGzwd40MwP6U5yDE27M/X1+UR4tvOGOqp94TJtQ1EPnWGWXngpeIW5GxoQGao1rmYWAu6oi1z9XkChrsUdC6DJE5E221wf/4WLFxwAtRQIDAQAB
-----END PUBLIC KEY-----`

interface KgQrDevice {
  guid: string
  mid: string
  dfid: string
}

const kgQrSessions = new Map<string, KgQrDevice>()

/** 酷狗 web 签名：md5(盐 + 按 key 排序的 "k=v" 拼接 + 盐) */
function kgWebSign(params: Record<string, string>): string {
  const s = Object.keys(params)
    .map((k) => `${k}=${params[k]}`)
    .sort()
    .join('')
  return md5(`${KG_WEB_SALT}${s}${KG_WEB_SALT}`)
}

/** 酷狗 android 签名：md5(盐 + 按 key 排序的 "k=v" 拼接 + body + 盐) */
function kgAndroidSign(params: Record<string, string>, data = ''): string {
  const s = Object.keys(params)
    .sort()
    .map((k) => `${k}=${params[k]}`)
    .join('')
  return md5(`${KG_ANDROID_SALT}${s}${data}${KG_ANDROID_SALT}`)
}

/** 酷狗 playlistAesEncrypt：随机 6 位 key → md5 前16为 key、后16为 iv，AES-128-CBC+PKCS7 */
function kgAesEncrypt(obj: unknown): { key: string; str: string } {
  const key = crypto.randomBytes(3).toString('hex')
  const ek = md5(key).slice(0, 16)
  const iv = md5(key).slice(16, 32)
  const cipher = crypto.createCipheriv('aes-128-cbc', Buffer.from(ek), Buffer.from(iv))
  const out = Buffer.concat([cipher.update(JSON.stringify(obj), 'utf8'), cipher.final()])
  return { key, str: out.toString('base64') }
}

function kgAesDecrypt(str: string, key: string): any {
  const ek = md5(key).slice(0, 16)
  const iv = md5(key).slice(16, 32)
  const decipher = crypto.createDecipheriv('aes-128-cbc', Buffer.from(ek), Buffer.from(iv))
  const out = Buffer.concat([decipher.update(Buffer.from(str, 'base64')), decipher.final()]).toString('utf8')
  try {
    return JSON.parse(out)
  } catch {
    return out
  }
}

/** 设备注册：拿 dfid（后续出码 / 轮询都要带） */
async function kgRegisterDev(): Promise<KgQrDevice> {
  const guid = crypto.randomUUID()
  const mid = BigInt(`0x${md5(guid)}`).toString()
  const dataMap = {
    availableRamSize: 4983533568,
    availableRomSize: 48114719,
    availableSDSize: 48114717,
    basebandVer: '',
    batteryLevel: 100,
    batteryStatus: 3,
    brand: 'Redmi',
    buildSerial: 'unknown',
    device: 'marble',
    imei: guid,
    imsi: '',
    manufacturer: 'Xiaomi',
    uuid: guid,
    accelerometer: false,
    accelerometerValue: '',
    gravity: false,
    gravityValue: '',
    gyroscope: false,
    gyroscopeValue: '',
    light: false,
    lightValue: '',
    magnetic: false,
    magneticValue: '',
    orientation: false,
    orientationValue: '',
    pressure: false,
    pressureValue: '',
    step_counter: false,
    step_counterValue: '',
    temperature: false,
    temperatureValue: '',
  }
  const enc = kgAesEncrypt(dataMap)
  const p = crypto
    .publicEncrypt(
      { key: KG_RSA_PUBLIC_KEY, padding: crypto.constants.RSA_PKCS1_PADDING },
      Buffer.from(JSON.stringify({ aes: enc.key, uid: 0, token: '' })),
    )
    .toString('hex')

  const clienttime = String(Math.floor(Date.now() / 1000))
  const params: Record<string, string> = {
    dfid: '-',
    mid,
    uuid: '-',
    appid: '1005',
    clientver: KG_CLIENTVER,
    clienttime,
    part: '1',
    platid: '1',
    p,
  }
  params.signature = kgAndroidSign(params, enc.str)
  const qs = new URLSearchParams(params).toString()
  const res = await fetch(`https://userservice.kugou.com/risk/v3/r_register_dev?${qs}`, {
    method: 'POST',
    headers: { 'User-Agent': KG_ANDROID_UA, 'Content-Type': 'application/json' },
    body: enc.str,
  })
  const buf = Buffer.from(await res.arrayBuffer())
  let dec: any = null
  try {
    dec = kgAesDecrypt(buf.toString('base64'), enc.key)
  } catch {
    dec = null
  }
  const dfid = String(dec?.data?.dfid || '')
  if (!dfid) throw new HttpError('酷狗设备注册失败', 502)
  return { guid, mid, dfid }
}

export interface KgQrCheck {
  status: 'waiting' | 'scanned' | 'expired' | 'confirmed'
  uid?: string
  nickname?: string
  avatar?: string
  vip?: number
  cookie?: string
}

export async function qrCreate(): Promise<{ key: string; qr: string }> {
  const dev = await kgRegisterDev()
  const clienttime = String(Math.floor(Date.now() / 1000))
  const params: Record<string, string> = {
    dfid: dev.dfid,
    mid: dev.mid,
    uuid: '-',
    appid: '1001',
    clientver: KG_CLIENTVER,
    clienttime,
    type: '1',
    plat: '4',
    qrcode_txt: 'https://h5.kugou.com/apps/loginQRCode/html/index.html?appid=1001&',
    srcappid: '2919',
  }
  params.signature = kgWebSign(params)
  const url = `https://login-user.kugou.com/v2/qrcode?${new URLSearchParams(params).toString()}`
  const res = await fetch(url, { headers: { 'User-Agent': KG_UA } })
  const data = (await res.json()) as any
  const key = String(data?.data?.qrcode || '')
  const qr = String(data?.data?.qrcode_img || '')
  if (!key || !qr) throw new HttpError('获取酷狗二维码失败', 502)
  kgQrSessions.set(key, dev)
  return { key, qr }
}

export async function qrCheck(key: string): Promise<KgQrCheck> {
  const dev = kgQrSessions.get(key)
  if (!dev) return { status: 'expired' }
  const clienttime = String(Math.floor(Date.now() / 1000))
  const params: Record<string, string> = {
    dfid: dev.dfid,
    mid: dev.mid,
    uuid: '-',
    appid: '1005',
    clientver: KG_CLIENTVER,
    clienttime,
    plat: '4',
    srcappid: '2919',
    qrcode: key,
    dev: '',
  }
  params.signature = kgWebSign(params)
  const url = `https://login-user.kugou.com/v2/get_userinfo_qrcode?${new URLSearchParams(params).toString()}`
  const res = await fetch(url, { headers: { 'User-Agent': KG_UA } })
  const data = (await res.json()) as any
  const st = Number(data?.data?.status)
  if (st === 4) {
    const token = String(data?.data?.token || '')
    const userid = String(data?.data?.userid || '')
    const cookie = `token=${token}; userid=${userid}; KUGOU_API_MID=${dev.mid}; dfid=${dev.dfid}; KUGOU_API_GUID=${dev.guid}`
    kgQrSessions.delete(key)
    return { status: 'confirmed', uid: userid, nickname: `酷狗 ${userid}`, avatar: '', vip: 0, cookie }
  }
  if (st === 2) return { status: 'scanned' }
  if (st === 0) return { status: 'expired' }
  return { status: 'waiting' }
}
