import crypto from 'node:crypto'
import { HttpError, sleep } from '../../util/http.js'
import type { AlbumDetail, AlbumSummary, ArtistDetail, ArtistSummary, Quality, Track } from '../../types.js'
import * as kg from '../kugou/api.js'

/**
 * 酷狗音乐概念版（酷狗概念版 / Kugou Lite，appid 3116）provider。
 *
 * 概念版和标准版酷狗是两套账号体系，token 不通用：
 * - 搜索 / 专辑 / 艺人 / 歌词 / 歌单 可以直接复用标准版的匿名接口（曲库一样）
 * - 取播放直链要带概念版登录态，走 gateway.kugou.com/v5/url 的概念版签名参数
 * - 扫码登录用概念版身份（appid=3116 / clientver=11440 / 概念版签名盐）
 *
 * 参数/签名算法参考开源实现 kgmusicbot 的 concept_client（来自 MusicBot-Go）。
 */

const CONCEPT_APPID = '3116'
const CONCEPT_CLIENT_VER = '11440'
const CONCEPT_SRC_APPID = '2919'
const CONCEPT_QR_APPID = '1001'
const CONCEPT_UA = 'Android15-1070-11083-46-0-DiscoveryDRADProtocol-wifi'
const CONCEPT_QR_TEXT_URL = 'https://h5.kugou.com/apps/loginQRCode/html/index.html?appid=3116&'
const CONCEPT_ROUTE_TRACK = 'trackercdn.kugou.com'
const CONCEPT_KGT_HASH = '5d816a0'
const CONCEPT_KGRF = 'B9EDA08A64250DEFFBCADDEE00F8F25F'
const CONCEPT_PAGE_ID = '967177915'
const CONCEPT_PPAGE_ID = '356753938,823673182,967485191'
const CONCEPT_SIGN_SECRET = 'LnT6xpN3khm36zse0QzvmgTZ3waWdRSA'
const CONCEPT_PLAY_SECRET = '185672dd44712f60bb1736df5a377e82'
const CONCEPT_WEB_SALT = 'NVPh5oo715z5DIWAeQlhMDsWXXQV4hwt'
const CONCEPT_PUBLIC_KEY = "-----BEGIN PUBLIC KEY-----\nMIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQDECi0Np2UR87scwrvTr72L6oO01rBbbBPriSDFPxr3Z5syug0O24QyQO8bg27+0+4kBzTBTBOZ/WWU0WryL1JSXRTXLgFVxtzIY41Pe7lPOgsfTCn5kZcvKhYKJesKnnJDNr5/abvTGf+rHG3YRwsCHcQ08/q6ifSioBszvb3QiwIDAQAB\n-----END PUBLIC KEY-----"

const CONCEPT_HEADERS = {
  'User-Agent': CONCEPT_UA,
  'kg-rc': '1',
  'kg-thash': CONCEPT_KGT_HASH,
  'kg-rec': '1',
  'kg-rf': CONCEPT_KGRF,
}

function md5(s: string): string {
  return crypto.createHash('md5').update(s).digest('hex')
}

function conceptSignatureWeb(params: Record<string, string>): string {
  const s = Object.keys(params)
    .sort()
    .map((k) => `${k}=${params[k]}`)
    .join('')
  return md5(`${CONCEPT_WEB_SALT}${s}${CONCEPT_WEB_SALT}`)
}

function conceptSignatureAndroid(params: Record<string, string>, data = ''): string {
  const s = Object.keys(params)
    .sort()
    .map((k) => `${k}=${params[k]}`)
    .join('')
  return md5(`${CONCEPT_SIGN_SECRET}${s}${data}${CONCEPT_SIGN_SECRET}`)
}

function conceptSignKey(hash: string, mid: string, userid: string, appid: string): string {
  return md5(`${hash.trim().toLowerCase()}${CONCEPT_PLAY_SECRET}${appid.trim()}${mid.trim()}${userid.trim()}`)
}

function conceptAesEncrypt(obj: unknown): { key: string; str: string } {
  const key = crypto.randomBytes(3).toString('hex')
  const ek = md5(key).slice(0, 16)
  const iv = md5(key).slice(16, 32)
  const cipher = crypto.createCipheriv('aes-128-cbc', Buffer.from(ek), Buffer.from(iv))
  const out = Buffer.concat([cipher.update(JSON.stringify(obj), 'utf8'), cipher.final()])
  return { key, str: out.toString('base64') }
}

function conceptAesDecrypt(str: string, key: string): any {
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

function randomAlpha(n: number): string {
  const letters = 'abcdefghijklmnopqrstuvwxyz'
  const bytes = crypto.randomBytes(n)
  return Array.from(bytes, (b) => letters[b % letters.length]).join('')
}

interface ConceptDevice {
  guid: string
  mid: string
  dfid: string
  dev: string
  mac: string
}

interface ConceptState {
  device: ConceptDevice
  token?: string
  userid?: string
}

const conceptSessions = new Map<string, ConceptState>()

function newConceptDevice(): ConceptDevice {
  const guid = md5(crypto.randomUUID())
  const mid = BigInt(`0x${md5(guid)}`).toString()
  return { guid, mid, dfid: '-', dev: randomAlpha(10).toUpperCase(), mac: '02:00:00:00:00:00' }
}

function defaultQuery(state: ConceptState, ts: number): Record<string, string> {
  const q: Record<string, string> = {
    dfid: state.device.dfid,
    mid: state.device.mid,
    uuid: '-',
    appid: CONCEPT_APPID,
    clientver: CONCEPT_CLIENT_VER,
    clienttime: String(ts),
  }
  if (state.token) q.token = state.token
  if (state.userid) q.userid = state.userid
  return q
}

async function getJson(url: string, headers: Record<string, string> = {}, attempts = 3): Promise<any> {
  let lastError: unknown
  for (let i = 0; i < attempts; i++) {
    try {
      const res = await fetch(url, { headers: { ...CONCEPT_HEADERS, ...headers } })
      if (!res.ok) throw new HttpError(`酷狗概念版返回 ${res.status}`, 502)
      const text = await res.text()
      if (!text.trim()) throw new HttpError('酷狗概念版返回空响应', 502)
      return JSON.parse(text)
    } catch (err) {
      lastError = err
      await sleep(200 * (i + 1))
    }
  }
  throw lastError
}

/** 设备注册（概念版 appid 的 r_register_dev v2），拿 dfid */
async function conceptRegisterDevice(device: ConceptDevice): Promise<ConceptDevice> {
  const state: ConceptState = { device }
  const query = defaultQuery(state, Math.floor(Date.now() / 1000))
  const aes = conceptAesEncrypt({
    availableRamSize: 4983533568,
    availableRomSize: 48114719,
    availableSDSize: 48114717,
    basebandVer: '',
    batteryLevel: 100,
    batteryStatus: 3,
    brand: 'Redmi',
    buildSerial: 'unknown',
    device: 'marble',
    imei: device.guid,
    imsi: '',
    manufacturer: 'Xiaomi',
    uuid: device.guid,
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
  })
  const p = crypto
    .publicEncrypt(
      { key: CONCEPT_PUBLIC_KEY, padding: crypto.constants.RSA_PKCS1_PADDING },
      Buffer.from(JSON.stringify({ aes: aes.key, uid: 0, token: '' })),
    )
    .toString('hex')
  query.part = '1'
  query.platid = '1'
  query.p = p
  query.signature = conceptSignatureAndroid(query, aes.str)
  try {
    const res = await fetch(`https://userservice.kugou.com/risk/v2/r_register_dev?${new URLSearchParams(query).toString()}`, {
      method: 'POST',
      headers: { ...CONCEPT_HEADERS, 'Content-Type': 'text/plain;charset=UTF-8' },
      body: aes.str,
    })
    const text = await res.text()
    let data: any = null
    try {
      data = JSON.parse(text)
    } catch {
      try {
        data = conceptAesDecrypt(text, aes.key)
      } catch {
        data = null
      }
    }
    const dfid = String(data?.data?.dfid || '')
    if (dfid) return { ...device, dfid }
  } catch {
    /* 注册失败用随机 dfid 也通常能用 */
  }
  return { ...device, dfid: device.dfid === '-' ? randomAlpha(24).toUpperCase() : device.dfid }
}

export async function qrCreate(): Promise<{ key: string; qr: string }> {
  let device = newConceptDevice()
  device = await conceptRegisterDevice(device)
  const q: Record<string, string> = {
    ...defaultQuery({ device }, Math.floor(Date.now() / 1000)),
    appid: CONCEPT_QR_APPID,
    type: '1',
    plat: '4',
    qrcode_txt: CONCEPT_QR_TEXT_URL,
    srcappid: CONCEPT_SRC_APPID,
  }
  q.signature = conceptSignatureWeb(q)
  const data = await getJson(`https://login-user.kugou.com/v2/qrcode?${new URLSearchParams(q).toString()}`)
  const key = String(data?.data?.qrcode || '')
  const img = String(data?.data?.qrcode_img || '')
  if (!key || !img) throw new HttpError('获取酷狗概念版二维码失败', 502)
  conceptSessions.set(key, { device })
  return { key, qr: img }
}

export interface KgLiteQrCheck {
  status: 'waiting' | 'scanned' | 'expired' | 'confirmed'
  uid?: string
  nickname?: string
  avatar?: string
  vip?: number
  cookie?: string
}

function buildConceptCookie(state: ConceptState, extra: any = {}): string {
  const pairs: string[] = []
  const push = (k: string, v: unknown) => {
    const s = String(v ?? '').trim()
    if (s) pairs.push(`${k}=${s}`)
  }
  push('token', state.token)
  push('userid', state.userid)
  push('t1', extra.t1)
  push('vip_token', extra.vip_token)
  push('vip_type', extra.vip_type ?? '6')
  push('dfid', state.device.dfid)
  push('KUGOU_API_MID', state.device.mid)
  push('KUGOU_API_GUID', state.device.guid)
  push('KUGOU_API_DEV', state.device.dev)
  push('KUGOU_API_MAC', state.device.mac)
  return pairs.join('; ')
}

export async function qrCheck(key: string): Promise<KgLiteQrCheck> {
  const state = conceptSessions.get(key)
  if (!state) return { status: 'expired' }
  const q: Record<string, string> = {
    ...defaultQuery(state, Math.floor(Date.now() / 1000)),
    plat: '4',
    appid: CONCEPT_APPID,
    srcappid: CONCEPT_SRC_APPID,
    qrcode: key,
  }
  q.signature = conceptSignatureWeb(q)
  const data = await getJson(`https://login-user.kugou.com/v2/get_userinfo_qrcode?${new URLSearchParams(q).toString()}`)
  const rd = data?.data || {}
  const st = Number(rd.status)
  if (st === 4) {
    state.token = String(rd.token || '')
    state.userid = String(rd.userid || '')
    conceptSessions.delete(key)
    return {
      status: 'confirmed',
      uid: state.userid,
      nickname: String(rd.nickname || '') || `酷狗概念版 ${state.userid}`,
      avatar: String(rd.avatar || ''),
      vip: Number(rd.vip_type || 0) || 0,
      cookie: buildConceptCookie(state, rd),
    }
  }
  if (st === 2) return { status: 'scanned' }
  if (st === 0) return { status: 'expired' }
  return { status: 'waiting' }
}

function parseCookie(cookie?: string): Record<string, string> {
  const out: Record<string, string> = {}
  if (!cookie) return out
  for (const part of cookie.split(';')) {
    const i = part.indexOf('=')
    if (i < 0) continue
    out[part.slice(0, i).trim().toLowerCase()] = part.slice(i + 1).trim()
  }
  return out
}

export function hasLogin(cookie?: string): boolean {
  const ck = parseCookie(cookie)
  return Boolean(ck.token && ck.userid)
}

/** 取播放直链：概念版 gateway /v5/url（pid 411 / page_id 967177915 / 概念版签名） */
export async function getUrl(track: Track, quality: Quality, cookie?: string) {
  const ck = parseCookie(cookie)
  if (!ck.token || !ck.userid) return null
  const hash = String(track.id || '').trim().toLowerCase()
  if (!hash) return null
  const all: Quality[] = ['hires', 'flac', '320', '128']
  const start = Math.max(0, all.indexOf(quality))
  const mid = ck.kugou_api_mid || ck.mid || ''
  const t = Math.floor(Date.now() / 1000)
  for (const q of all.slice(start)) {
    const qp = q === 'hires' ? 'high' : q
    const query: Record<string, string> = {
      dfid: ck.dfid || '-',
      mid,
      uuid: '-',
      appid: CONCEPT_APPID,
      clientver: CONCEPT_CLIENT_VER,
      clienttime: String(t),
      token: ck.token,
      userid: ck.userid,
      album_id: track.albumId || '0',
      area_code: '1',
      hash,
      ssa_flag: 'is_fromtrack',
      version: '11436',
      page_id: CONCEPT_PAGE_ID,
      quality: qp,
      album_audio_id: track.mediaMid || '0',
      behavior: 'play',
      pid: '411',
      cmd: '26',
      pidversion: '3001',
      IsFreePart: '0',
      ppage_id: CONCEPT_PPAGE_ID,
      cdnBackup: '1',
      kcard: '0',
      module: '',
    }
    query.key = conceptSignKey(hash, mid, ck.userid, CONCEPT_APPID)
    query.signature = conceptSignatureAndroid(query, '')
    try {
      const d = await getJson(`https://gateway.kugou.com/v5/url?${new URLSearchParams(query).toString()}`, {
        'x-router': CONCEPT_ROUTE_TRACK,
        Cookie: buildConceptCookie({ device: { guid: ck.kugou_api_guid || '', mid, dfid: ck.dfid || '-', dev: ck.kugou_api_dev || '', mac: ck.kugou_api_mac || '02:00:00:00:00:00' }, token: ck.token, userid: ck.userid }),
      })
      if (Number(d?.status) !== 1) continue
      const urls: string[] = Array.isArray(d?.url) ? d.url : []
      const pick = urls.find((u) => /^https?:\/\//i.test(u))
      if (!pick) continue
      const ext = String(d?.extName || '').toLowerCase().includes('flac') || /\.flac(\?|$)/i.test(pick) ? 'flac' : 'mp3'
      const actual: Quality = ext === 'flac' ? (q === 'hires' ? 'hires' : 'flac') : q
      return { url: pick, ext, quality: actual }
    } catch {
      continue
    }
  }
  return null
}

export async function unavailableReason(_track: Track, cookie?: string): Promise<string | null> {
  return hasLogin(cookie)
    ? '酷狗概念版已登录但取链失败（可能是会员曲目或该曲目已下架）'
    : '酷狗音乐概念版需要登录后才能取播放地址，请先在「账号」页扫码登录酷狗概念版'
}

// 搜索/专辑/艺人/歌词/歌单直接复用标准酷狗匿名接口，只把 provider 标成 kugou_lite
const asLite = (t: Track): Track => ({ ...t, provider: 'kugou_lite' })

export async function searchSongs(keyword: string, page = 1): Promise<Track[]> {
  return (await kg.searchSongs(keyword, page)).map(asLite)
}
export async function searchAlbums(keyword: string): Promise<AlbumSummary[]> {
  return kg.searchAlbums(keyword)
}
export async function searchArtists(keyword: string): Promise<ArtistSummary[]> {
  return kg.searchArtists(keyword)
}
export async function getAlbumDetail(id: string): Promise<AlbumDetail> {
  const a = await kg.getAlbumDetail(id)
  return { ...a, tracks: a.tracks.map(asLite) }
}
export async function getArtistDetail(id: string): Promise<ArtistDetail> {
  const a = await kg.getArtistDetail(id)
  return { ...a, songs: a.songs.map(asLite) }
}
export async function getLyric(id: string, albumAudioId?: string): Promise<string | null> {
  return kg.getLyric(id, albumAudioId)
}
export async function getPlaylist(id: string) {
  const p = await kg.getPlaylist(id)
  return { ...p, tracks: p.tracks.map(asLite) }
}
export async function getUserPlaylists() {
  return [] as { id: string; name: string; cover: string; count: number }[]
}
export async function getProfile(cookie: string) {
  const ck = parseCookie(cookie)
  return { nickname: ck.userid ? `酷狗概念版 ${ck.userid}` : '酷狗概念版', avatar: '', vip: 0, uid: ck.userid || '' }
}
