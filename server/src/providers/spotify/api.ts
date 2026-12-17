import { getSettings } from '../../settings.js'
import { HttpError } from '../../util/http.js'
import type { AlbumDetail, AlbumSummary, ArtistDetail, ArtistSummary, Quality, Track } from '../../types.js'

/**
 * Spotify 曲库 provider。
 *
 * 用 Spotify Web API 的 Client Credentials 流程（只需要在 developer.spotify.com 建一个
 * 免费应用拿 Client ID / Client Secret，不需要用户登录）。支持：
 * - 单曲 / 专辑 / 艺人搜索，专辑 / 艺人详情，公开歌单读取
 * - 曲目自带 30s preview_url 可用于试听
 *
 * Spotify 的音频是 DRM 保护的，没有可下载的直链，所以 getUrl 永远返回 null；
 * 下载走通用管线的「跨平台严格匹配兜底」（歌名 + 艺人 + 时长），
 * 由 QQ/酷我/咪咕/酷狗/汽水/网易云 里能拿到的那份音频来下。
 */

const API = 'https://api.spotify.com/v1'
const TOKEN_URL = 'https://accounts.spotify.com/api/token'
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36'

interface SpotifyImage {
  url?: string
  width?: number | null
  height?: number | null
}

let tokenCache: { key: string; token: string; expiresAt: number } | null = null

function credentials() {
  const s = getSettings()
  return {
    clientId: (s.spotifyClientId || process.env.SPOTIFY_CLIENT_ID || '').trim(),
    clientSecret: (s.spotifyClientSecret || process.env.SPOTIFY_CLIENT_SECRET || '').trim(),
    market: (s.spotifyMarket || process.env.SPOTIFY_MARKET || 'US').trim().toUpperCase() || 'US',
  }
}

/** 是否已经配好 Spotify 的客户端凭据（设置页或环境变量） */
export function spotifyConfigured(): boolean {
  const c = credentials()
  return Boolean(c.clientId && c.clientSecret)
}

async function getToken(force = false): Promise<string> {
  const { clientId, clientSecret } = credentials()
  if (!clientId || !clientSecret) {
    throw new HttpError('Spotify 未配置：请在 设置 → Spotify 填写 Client ID / Client Secret（developer.spotify.com 免费建应用）', 400)
  }
  const key = `${clientId}:${clientSecret}`
  if (!force && tokenCache && tokenCache.key === key && Date.now() < tokenCache.expiresAt) return tokenCache.token

  let res: Response
  try {
    res = await fetch(TOKEN_URL, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${Buffer.from(key).toString('base64')}`,
        'Content-Type': 'application/x-www-form-urlencoded',
        'User-Agent': UA,
      },
      body: 'grant_type=client_credentials',
      signal: AbortSignal.timeout(15000),
    })
  } catch (err) {
    throw new HttpError(`Spotify 授权请求失败：${err instanceof Error ? err.message : String(err)}`, 502)
  }
  if (!res.ok) {
    throw new HttpError(`Spotify 授权失败（${res.status}）：请检查 Client ID / Client Secret 是否正确`, 502)
  }
  const data = (await res.json()) as { access_token?: string; expires_in?: number }
  if (!data.access_token) throw new HttpError('Spotify 授权响应缺少 access_token', 502)
  const ttl = Math.max(60, (data.expires_in ?? 3600) - 60)
  tokenCache = { key, token: data.access_token, expiresAt: Date.now() + ttl * 1000 }
  return data.access_token
}

async function apiGet<T = any>(pathOrUrl: string, params: Record<string, string | number | undefined> = {}, retry = true): Promise<T> {
  const url = pathOrUrl.startsWith('http') ? new URL(pathOrUrl) : new URL(API + pathOrUrl)
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== '') url.searchParams.set(k, String(v))
  }
  let res: Response
  try {
    res = await fetch(url, {
      headers: { Authorization: `Bearer ${await getToken()}`, 'User-Agent': UA, Accept: 'application/json' },
      signal: AbortSignal.timeout(20000),
    })
  } catch (err) {
    if (err instanceof HttpError) throw err
    throw new HttpError(`Spotify 接口请求失败：${err instanceof Error ? err.message : String(err)}`, 502)
  }
  if (res.status === 401 && retry) {
    tokenCache = null
    return apiGet<T>(pathOrUrl, params, false)
  }
  if (!res.ok) {
    let detail = ''
    try {
      const body = (await res.json()) as any
      detail = body?.error?.message || ''
    } catch {
      /* ignore */
    }
    if (res.status === 429) throw new HttpError('Spotify 接口限流（429），请稍后再试', 429)
    throw new HttpError(`Spotify API ${res.status}${detail ? `：${detail}` : ''}`, 502)
  }
  return (await res.json()) as T
}

function imageUrl(images: SpotifyImage[] | undefined): string {
  if (!Array.isArray(images) || !images.length) return ''
  return String(images[0]?.url || '')
}

function mapArtistRefs(artists: any): { names: string[]; ids: string[] } {
  const list = Array.isArray(artists) ? artists : []
  return {
    names: list.map((a: any) => String(a?.name || '')).filter(Boolean),
    ids: list.map((a: any) => String(a?.id || '')).filter(Boolean),
  }
}

function mapTrack(item: any, fallbackAlbum?: any): Track {
  const album = item?.album || fallbackAlbum || {}
  const { names, ids } = mapArtistRefs(item?.artists)
  const year = String(album?.release_date || item?.release_date || '').slice(0, 4)
  return {
    provider: 'spotify',
    id: String(item.id),
    title: String(item.name || ''),
    artists: names,
    artistMids: ids,
    album: String(album?.name || ''),
    albumId: String(album?.id || ''),
    durationMs: Number(item.duration_ms || 0),
    cover: imageUrl(album?.images),
    trackNo: item.track_number ? Number(item.track_number) : undefined,
    year: year || undefined,
    previewUrl: item.preview_url || undefined,
    qualities: ['flac', '320', '128'] as Quality[],
  }
}

function mapAlbumSummary(item: any): AlbumSummary {
  const { names, ids } = mapArtistRefs(item?.artists)
  return {
    id: String(item.id),
    name: String(item.name || ''),
    artist: names.join(' / '),
    artistId: ids[0],
    cover: imageUrl(item?.images),
    year: String(item?.release_date || '').slice(0, 4) || undefined,
    trackCount: item?.total_tracks,
  }
}

export async function searchSongs(keyword: string, page = 1): Promise<Track[]> {
  const limit = 30
  const data = await apiGet('/search', {
    q: keyword,
    type: 'track',
    limit,
    offset: Math.max(0, (page - 1) * limit),
    market: credentials().market,
  })
  return (data?.tracks?.items || []).filter((x: any) => x?.id).map((x: any) => mapTrack(x))
}

export async function searchAlbums(keyword: string): Promise<AlbumSummary[]> {
  const data = await apiGet('/search', { q: keyword, type: 'album', limit: 20, market: credentials().market })
  return (data?.albums?.items || []).filter((x: any) => x?.id).map(mapAlbumSummary)
}

export async function searchArtists(keyword: string): Promise<ArtistSummary[]> {
  const data = await apiGet('/search', { q: keyword, type: 'artist', limit: 20, market: credentials().market })
  return (data?.artists?.items || []).filter((x: any) => x?.id).map((a: any) => ({
    id: String(a.id),
    name: String(a.name || ''),
    avatar: imageUrl(a.images),
    albumCount: undefined,
    songCount: undefined,
  }))
}

export async function getAlbumDetail(id: string): Promise<AlbumDetail> {
  const data = await apiGet(`/albums/${encodeURIComponent(id)}`, { market: credentials().market })
  const items: any[] = [...(data?.tracks?.items || [])]
  let next: string | null = data?.tracks?.next || null
  let guard = 0
  while (next && guard < 20) {
    const page = await apiGet(next)
    items.push(...(page?.items || []))
    next = page?.next || null
    guard += 1
  }
  return {
    ...mapAlbumSummary(data),
    url: `https://open.spotify.com/album/${id}`,
    tracks: items.filter((x: any) => x?.id).map((x: any) => mapTrack(x, data)),
  }
}

export async function getArtistDetail(id: string): Promise<ArtistDetail> {
  const [artist, top, albums] = await Promise.all([
    apiGet(`/artists/${encodeURIComponent(id)}`),
    apiGet(`/artists/${encodeURIComponent(id)}/top-tracks`, { market: credentials().market }).catch(() => null),
    apiGet(`/artists/${encodeURIComponent(id)}/albums`, {
      include_groups: 'album,single',
      limit: 30,
      market: credentials().market,
    }).catch(() => null),
  ])
  const genres = Array.isArray(artist?.genres) ? artist.genres : []
  return {
    id: String(artist.id),
    name: String(artist.name || ''),
    avatar: imageUrl(artist.images),
    brief: genres.length ? genres.join(' / ') : undefined,
    songs: (top?.tracks || []).filter((x: any) => x?.id).map((x: any) => mapTrack(x)),
    albums: (albums?.items || []).filter((x: any) => x?.id).map(mapAlbumSummary),
  }
}

export async function getPlaylist(id: string): Promise<{ name: string; tracks: Track[] }> {
  const data = await apiGet(`/playlists/${encodeURIComponent(id)}`, { market: credentials().market })
  const tracks: Track[] = []
  let page: any = data?.tracks
  let guard = 0
  while (page && guard < 50) {
    for (const it of page.items || []) {
      const raw = it?.track || it?.item || null
      if (!raw?.id || raw?.type === 'episode') continue
      tracks.push(mapTrack(raw))
    }
    if (!page.next) break
    page = await apiGet(page.next)
    guard += 1
  }
  return { name: String(data?.name || 'Spotify 歌单'), tracks }
}

export async function getUserPlaylists(): Promise<{ id: string; name: string; cover: string; count: number }[]> {
  // Client Credentials 拿不到用户私人数据，Spotify 不提供「我的歌单」列表
  return []
}

export async function getProfile(): Promise<{ nickname: string; avatar: string; vip: number }> {
  return { nickname: 'Spotify', avatar: '', vip: 1 }
}

export async function unavailableReason(): Promise<string | null> {
  return 'Spotify 只提供曲库搜索与 30 秒试听，不提供音频直链（DRM 保护）；已尝试其它平台按歌名 + 艺人 + 时长严格匹配下载'
}
