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
