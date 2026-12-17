import crypto from 'node:crypto'
import { fetchJson, HttpError, sleep, UA } from '../../util/http.js'
import { logEvent } from '../../logger.js'
import { resizeCover } from '../../util/covers.js'
import type { AlbumDetail, AlbumSummary, ArtistDetail, ArtistSummary, Quality, Track } from '../../types.js'

/**
 * 咪咕音乐 provider。
 *
 * 咪咕对外接口有两个域名分工：
 * - 搜索/元数据：pd.musicapp.migu.cn（MIGUM2.0）
 * - 取播放直链：app.pd.nf.migu.cn 的 listenSong.do
 *   注意：该接口**不返回 JSON**，而是对可播放曲目返回 302，Location 才是 CDN 直链。
 *   VIP 付费曲目返回 200 但没有 Location，此时视为无可用地址。
 *   所以取链必须用 redirect: 'manual'，绝不能跟随跳转。
 *
 * 老域名 app.c.nf.migu.cn 已失效（返回「PE参数格式错误」），不要用。
 */

const SEARCH_BASE = 'https://pd.musicapp.migu.cn/MIGUM2.0/v1.0/content'
const LISTEN_BASE = 'https://app.pd.nf.migu.cn/MIGUM2.0/v1.0/content/sub/listenSong.do'
const APP_HEADERS = { 'User-Agent': 'okhttp/3.4.1', channel: '0146951' }

/** 音质从低到高试：低音质免费覆盖最广，先保证能拿到地址 */
const TONE_ORDER: Quality[] = ['128', '320', 'flac', 'hires']
const TONE_PARAM: Record<Quality, { toneFlag: string; resourceType: string }> = {
  '128': { toneFlag: 'PQ', resourceType: '2' },
  '320': { toneFlag: 'HQ', resourceType: '2' },
  flac: { toneFlag: 'SQ', resourceType: 'E' },
  hires: { toneFlag: 'SQ', resourceType: 'E' },
}

function pickCover(item: any): string {
  const imgs = item?.imgItems || item?.albumImgs || []
  if (!Array.isArray(imgs) || !imgs.length) return ''
  for (const size of ['03', '3', '02', '2', '01', '1']) {
    for (const img of imgs) {
      if (img && String(img.imgSizeType || '') === size) {
        const url = img.img || img.url
        if (url) return resizeCover(url, 500)
      }
    }
  }
  for (const img of imgs) {
    const url = img?.img || img?.url
    if (url) return resizeCover(url, 500)
  }
  return ''
}

function joinNames(items: any): string[] {
  if (!Array.isArray(items)) return []
  return items.map((s: any) => String(s?.name || '').trim()).filter(Boolean)
}

function mapSong(item: any): Track {
  const singers = joinNames(item?.singers)
  const albums = Array.isArray(item?.albums) ? item.albums : []
  const album = albums[0] || {}
  const copyrightId = String(item?.copyrightId || '')
  const contentId = String(item?.contentId || '')
  return {
    provider: 'migu',
    // 咪咕取链要用 contentId，播放 id 直接存 contentId，copyrightId 放进 mediaMid 备用
    id: contentId || copyrightId,
    title: String(item?.name || item?.songName || '').trim(),
    artists: singers.length ? singers : ['未知歌手'],
    album: String(album?.name || '').trim(),
    albumId: String(album?.id || ''),
    durationMs: 0,
    cover: pickCover(item),
    qualities: ['flac', '320', '128'],
    vipOnly: false,
    mediaMid: copyrightId || undefined,
    // 搜索结果直接带歌词地址，存下来避免歌词接口再反查
    lyricUrl: String(item?.lyricUrl || '') || undefined,
  }
}

async function getJson(url: string, headers: Record<string, string> = {}, attempts = 3): Promise<any> {
  let lastError: unknown
  for (let i = 0; i < attempts; i++) {
    try {
      return await fetchJson<any>(url, { headers: { ...APP_HEADERS, ...headers }, timeoutMs: 15_000 })
    } catch (err) {
      lastError = err
      await sleep(200 * (i + 1))
    }
  }
  throw lastError
}

export async function searchSongs(keyword: string, page = 1, pageSize = 30): Promise<Track[]> {
  const url =
    `${SEARCH_BASE}/search_all.do?ua=Android_migu&version=5.0.1&text=${encodeURIComponent(keyword)}` +
    `&pageNo=${page}&pageSize=${pageSize}&searchSwitch=${encodeURIComponent('{"song":1}')}`
  const data = await getJson(url)
  const list = data?.songResultData?.result || []
  return list.map(mapSong).filter((t: Track) => t.id && t.title)
}

export async function searchAlbums(keyword: string): Promise<AlbumSummary[]> {
  const url =
    `${SEARCH_BASE}/search_all.do?ua=Android_migu&version=5.0.1&text=${encodeURIComponent(keyword)}` +
    `&pageNo=1&pageSize=30&searchSwitch=${encodeURIComponent('{"album":1}')}`
  const data = await getJson(url)
  const list = data?.albumResultData?.result || []
  return list
    .map((a: any) => ({
      id: String(a.id || ''),
      name: String(a.name || '').trim(),
      artist: joinNames(a.singers || a.singerList)[0] || '',
      cover: pickCover(a),
      trackCount: Number(a.songCount || 0) || undefined,
    }))
    .filter((a: AlbumSummary) => a.id && a.name)
}

export async function searchArtists(keyword: string): Promise<ArtistSummary[]> {
  const url =
    `${SEARCH_BASE}/search_all.do?ua=Android_migu&version=5.0.1&text=${encodeURIComponent(keyword)}` +
    `&pageNo=1&pageSize=30&searchSwitch=${encodeURIComponent('{"singer":1}')}`
  const data = await getJson(url)
  const list = data?.singerResultData?.result || []
  return list
    .map((s: any) => ({
      id: String(s.id || ''),
      name: String(s.name || '').trim(),
      avatar: resizeCover(s.imgs?.[0]?.img || s.image || '', 300),
      songCount: Number(s.songCount || 0) || undefined,
      albumCount: Number(s.albumCount || 0) || undefined,
    }))
    .filter((a: ArtistSummary) => a.id && a.name)
}

export async function getAlbumDetail(id: string): Promise<AlbumDetail> {
  const url = `${SEARCH_BASE}/albumInfo.do?ua=Android_migu&version=5.0.1&albumId=${encodeURIComponent(id)}`
  const data = await getJson(url)
  const album = data?.albumInfo || data?.data || {}
  const songs = album?.songs || album?.songList || []
  const tracks = songs.map(mapSong).filter((t: Track) => t.id)
  if (!tracks.length) throw new HttpError('专辑不存在或暂无曲目', 404)
  return {
    id,
    name: String(album.albumName || album.name || tracks[0].album || '未知专辑'),
    artist: joinNames(album.singers || album.singerList)[0] || tracks[0].artists[0] || '',
    cover: pickCover(album) || tracks[0].cover,
    company: album.company || undefined,
    genre: album.albumType || undefined,
    trackCount: tracks.length,
    tracks,
  }
}

export async function getArtistDetail(id: string): Promise<ArtistDetail> {
  const url =
    `${SEARCH_BASE}/singerInfo.do?ua=Android_migu&version=5.0.1&singerId=${encodeURIComponent(id)}&pageNo=1&pageSize=50`
  const data = await getJson(url).catch(() => null)
  const singer = data?.singerInfo || data?.data || {}
  const songs = (singer?.songs || singer?.songList || []).map(mapSong).filter((t: Track) => t.id)
  return {
    id,
    name: String(singer.singerName || singer.name || '未知歌手'),
    avatar: resizeCover(singer.imgs?.[0]?.img || singer.image || '', 300),
    brief: singer.brief || singer.intro || undefined,
    songs,
    albums: [],
  }
}

/**
 * 取播放直链。关键：必须手动处理 302，不能跟随重定向。
 * 可播放 → 302 + Location（CDN 直链）；VIP/不可播 → 200 且无 Location。
 */
export async function getUrl(id: string, quality: Quality, copyrightId?: string) {
  const cid = String(id || '').trim()
  if (!cid) return null
  const order = TONE_ORDER.slice(TONE_ORDER.indexOf(quality) >= 0 ? TONE_ORDER.indexOf(quality) : 0)
  for (const q of order.length ? order : TONE_ORDER) {
    const { toneFlag, resourceType } = TONE_PARAM[q]
    const params = new URLSearchParams({
      toneFlag,
      netType: '01',
      userId: '15548614588710179085069',
      ua: 'Android_migu',
      version: '5.1',
      copyrightId: copyrightId || '0',
      contentId: cid,
      resourceType,
      channel: '0',
    })
    try {
      const res = await fetch(`${LISTEN_BASE}?${params.toString()}`, {
        headers: { ...APP_HEADERS, 'User-Agent': 'okhttp/3.4.1' },
        redirect: 'manual',
      })
      const loc = res.headers.get('location')
      if ((res.status === 301 || res.status === 302 || res.status === 307 || res.status === 308) && loc?.startsWith('http')) {
        const ext = /\.flac(\?|$)/i.test(loc) ? 'flac' : 'mp3'
        const actual: Quality = ext === 'flac' ? (q === 'hires' ? 'hires' : 'flac') : q
        return { url: loc, ext, quality: actual }
      }
    } catch {
      continue
    }
  }
  return null
}

export async function getLyric(id: string, lyricUrl?: string): Promise<string | null> {
  // 优先用搜索结果里带的 lyricUrl（最可靠）；没有再按 contentId 反查
  const direct = String(lyricUrl || '').trim()
  if (direct) {
    try {
      const res = await fetch(direct, { headers: APP_HEADERS })
      if (res.ok) {
        const text = (await res.text()).trim()
        if (text) return text
      }
    } catch {
      /* 落到反查 */
    }
  }
  const url =
    `${SEARCH_BASE}/queryLyric.do?ua=Android_migu&version=5.0.1&contentId=${encodeURIComponent(id)}&resourceType=2`
  try {
    const data = await getJson(url, {}, 2)
    const lrc = data?.lyric || data?.data?.lyric || ''
    return String(lrc).trim() || null
  } catch {
    return null
  }
}

export async function getPlaylist(id: string) {
  const url = `${SEARCH_BASE}/playlistInfo.do?ua=Android_migu&version=5.0.1&playlistId=${encodeURIComponent(id)}&pageNo=1&pageSize=200`
  const data = await getJson(url)
  const pl = data?.playlistInfo || data?.data || {}
  const tracks = (pl?.songs || pl?.songList || []).map(mapSong).filter((t: Track) => t.id)
  return { name: String(pl.name || pl.playlistName || '咪咕歌单'), tracks }
}

export async function getUserPlaylists() {
  return [] as { id: string; name: string; cover: string; count: number }[]
}



// ===== 扫码登录 =====
// 咪咕扫码登录走 passport.migu.cn（不是 MIGUM2.0）：
//   1) POST https://passport.migu.cn/api/qrcWeb/qrcLogin
//        body: isAsync=true&sourceid=220001  → result.qrcUrl（data:image/jpeg;base64,...）
//                                              result.qrc_sessionid（轮询 key）
//   2) POST https://passport.migu.cn/api/qrcWeb/qrcquery
//        body: isAsync=true&sourceid=220001&qrc_sessionid=<key>
//        status: 4074 → 未扫码；4072 → 超时；2000 → 成功（result.token + result.redirectURL）
//   3) GET  <redirectURL>?token=<token>（不许跟随跳转）→ Set-Cookie 即登录态 Cookie
//   4) GET  https://app.c.nf.migu.cn/pc/user/h5/queryUserInfo/v1.0（带 Cookie）→ 昵称/头像/uid

const MIGU_PASSPORT = 'https://passport.migu.cn'
const MIGU_SOURCEID = '220001'
const MIGU_USERINFO_URL = 'https://app.c.nf.migu.cn/pc/user/h5/queryUserInfo/v1.0'
const MIGU_USERINFO_URL_ALT = 'https://app.u.nf.migu.cn/pc/user/h5/queryUserInfo/v1.0'
const MIGU_TOKEN_VALIDATE_URL = 'https://c.musicapp.migu.cn/user/h5/token-validate/v3.0'

export interface MiguQrCheck {
  status: 'waiting' | 'scanned' | 'expired' | 'confirmed'
  uid?: string
  nickname?: string
  avatar?: string
  vip?: number
  cookie?: string
}

function collectSetCookies(res: Response): Record<string, string> {
  const out: Record<string, string> = {}
  const list: string[] = typeof (res.headers as any).getSetCookie === 'function' ? (res.headers as any).getSetCookie() : []
  for (const raw of list) {
    const first = String(raw).split(';')[0]
    const idx = first.indexOf('=')
    if (idx > 0) out[first.slice(0, idx).trim()] = first.slice(idx + 1).trim()
  }
  return out
}

function joinCookies(parts: Record<string, string>[]): string {
  const merged: Record<string, string> = {}
  for (const p of parts) Object.assign(merged, p)
  return Object.entries(merged)
    .map(([k, v]) => `${k}=${v}`)
    .join('; ')
}

export async function qrCreate(): Promise<{ key: string; qr: string }> {
  const res = await fetch(`${MIGU_PASSPORT}/api/qrcWeb/qrcLogin?sourceid=${MIGU_SOURCEID}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', 'User-Agent': UA },
    body: `isAsync=true&sourceid=${MIGU_SOURCEID}`,
  })
  const data = (await res.json()) as any
  const key = String(data?.result?.qrc_sessionid || '')
  const qr = String(data?.result?.qrcUrl || '')
  if (!key || !qr) throw new HttpError('获取咪咕二维码失败', 502)
  return { key, qr }
}

async function miguUserInfo(cookie: string) {
  for (const url of [MIGU_USERINFO_URL, MIGU_USERINFO_URL_ALT]) {
    try {
      const res = await fetch(url, {
        headers: {
          'User-Agent': UA,
          Cookie: cookie,
          channel: '014X031',
          Referer: 'https://music.migu.cn/',
        },
      })
      const data = (await res.json()) as any
      const u = data?.userInfoItem || data?.data?.userInfoItem || data?.data
      if (u?.userId) {
        return {
          uid: String(u.userId),
          nickname: String(u.nickName || '').trim() || `咪咕 ${u.userId}`,
          avatar: String(u.bigIcon || u.middleIcon || u.smallIcon || ''),
        }
      }
    } catch {
      /* 用户信息拿不到不影响登录，接着试下一个地址 */
    }
  }
  return null
}

/**
 * 扫码通过后 passport 返回的是一次性短 token，**不是**登录 Cookie。
 * 必须拿它去 token-validate 换 pacmtoken，后续所有咪咕接口才认。
 * 成功时 pacmtoken 在响应头（或 Set-Cookie / JSON data）里。
 */
async function exchangeLoginToken(loginToken: string): Promise<string> {
  const token = String(loginToken || '').trim().replace(/^Bearer\s+/i, '')
  if (!token) throw new HttpError('咪咕登录令牌为空', 502)
  const qs = new URLSearchParams({
    token,
    type: '2',
    sourceId: '220029',
    activityId: 'MUSIC-WWW',
  })
  const res = await fetch(`${MIGU_TOKEN_VALIDATE_URL}?${qs.toString()}`, {
    headers: {
      'User-Agent': UA,
      Accept: 'application/json, text/plain, */*',
      'Accept-Language': 'zh-CN,zh;q=0.9',
      Origin: 'https://music.migu.cn',
      Referer: 'https://music.migu.cn/',
      deviceId: crypto.randomUUID(),
      Cookie: 'idmpauth=true@passport.migu.cn',
    },
    signal: AbortSignal.timeout(15000),
  })
  let data: any = null
  try {
    data = await res.json()
  } catch {
    /* ignore */
  }
  if (data?.code && String(data.code) !== '000000') {
    throw new HttpError(`咪咕登录令牌校验失败：${data.info || data.code}`, 502)
  }
  const fromHeader = res.headers.get('pacmtoken') || ''
  const fromCookies = collectSetCookies(res)['pacmtoken'] || ''
  const fromBody = String(data?.data?.pacmtoken || data?.data?.pacToken || '')
  const pacmtoken = (fromHeader || fromCookies || fromBody).trim()
  if (!pacmtoken) throw new HttpError('咪咕登录成功但没有换来 pacmtoken', 502)
  return pacmtoken
}

export async function qrCheck(key: string): Promise<MiguQrCheck> {
  const res = await fetch(`${MIGU_PASSPORT}/api/qrcWeb/qrcquery`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', 'User-Agent': UA },
    body: `isAsync=true&sourceid=${MIGU_SOURCEID}&qrc_sessionid=${encodeURIComponent(key)}`,
  })
  const data = (await res.json()) as any
  const status = Number(data?.status)
  if (status === 4072) return { status: 'expired' }
  if (status === 2000 && data?.result?.token) {
    const token = String(data.result.token)
    const redirect = String(data.result.redirectURL || data.result.redirectUrl || '')
    const cookieParts: Record<string, string>[] = [collectSetCookies(res)]
    // 关键：passport 的 token 只是短时登录令牌，要换成 pacmtoken 才是登录态
    try {
      const pacmtoken = await exchangeLoginToken(token)
      cookieParts.push({ pacmtoken })
    } catch (err) {
      // 换 token 失败时仍试一下旧的 redirect 流程
      logEvent('warn', '咪咕', '登录令牌 token-validate 失败', err instanceof Error ? err.message : String(err))
    }
    if (redirect) {
      try {
        const target = redirect.includes('?')
          ? `${redirect}&token=${encodeURIComponent(token)}`
          : `${redirect}?token=${encodeURIComponent(token)}`
        const cr = await fetch(target, {
          headers: { 'User-Agent': UA, Referer: 'https://passport.migu.cn/' },
          redirect: 'manual',
        })
        cookieParts.push(collectSetCookies(cr))
      } catch {
        /* 忽略，下面用已有 cookie 继续 */
      }
    }
    const cookie = joinCookies(cookieParts)
    const info = await miguUserInfo(cookie)
    return {
      status: 'confirmed',
      uid: info?.uid || '',
      nickname: info?.nickname || '咪咕音乐',
      avatar: info?.avatar || '',
      vip: 0,
      cookie,
    }
  }
  // 4074 未扫码；其余（含未知）一律继续等待
  return { status: 'waiting' }
}

export async function getProfile(cookie: string) {
  const info = await miguUserInfo(cookie)
  if (info) return { nickname: info.nickname, avatar: info.avatar, vip: 0, uid: info.uid }
  return { nickname: '咪咕账号', avatar: '', vip: 0, uid: '' }
}
