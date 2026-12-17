/** 平台标识。与后端 providers/registry.ts 的 id 保持一致。 */
export type ProviderId = 'qq' | 'netease' | 'qishui' | 'apple' | 'spotify' | 'kuwo' | 'migu' | 'kugou' | 'kugou_lite'

export interface ProviderMeta {
  id: ProviderId
  /** 搜索页标签用的短名 */
  short: string
  /** 完整名称 */
  full: string
  /** 品牌色，用于徽标 */
  color: string
  /** 是否支持「全部平台」合并搜索 */
  inAggregate: boolean
  /** 是否支持专辑/艺人维度 */
  hasAlbumArtist: boolean
  /** 登录方式；none 表示无需登录即可用 */
  login: 'qr' | 'cookie' | 'none'
}

export const PROVIDERS: ProviderMeta[] = [
  { id: 'qq', short: 'QQ音乐', full: 'QQ 音乐', color: '#31c27c', inAggregate: true, hasAlbumArtist: true, login: 'qr' },
  { id: 'netease', short: '网易云', full: '网易云音乐', color: '#c20c0c', inAggregate: true, hasAlbumArtist: true, login: 'qr' },
  { id: 'qishui', short: '汽水', full: '汽水音乐', color: '#fe2c55', inAggregate: true, hasAlbumArtist: false, login: 'qr' },
  { id: 'apple', short: 'Apple Music', full: 'Apple Music', color: '#fa243c', inAggregate: true, hasAlbumArtist: true, login: 'cookie' },
  { id: 'spotify', short: 'Spotify', full: 'Spotify', color: '#1db954', inAggregate: true, hasAlbumArtist: true, login: 'none' },
  { id: 'kuwo', short: '酷我', full: '酷我音乐', color: '#ffcd00', inAggregate: true, hasAlbumArtist: true, login: 'qr' },
  { id: 'migu', short: '咪咕', full: '咪咕音乐', color: '#ff6600', inAggregate: true, hasAlbumArtist: true, login: 'qr' },
  { id: 'kugou', short: '酷狗', full: '酷狗音乐', color: '#2fa8e6', inAggregate: true, hasAlbumArtist: true, login: 'qr' },
  { id: 'kugou_lite', short: '酷狗概念', full: '酷狗音乐概念版', color: '#2fa8e6', inAggregate: true, hasAlbumArtist: true, login: 'qr' },
]

export const PROVIDER_MAP: Record<string, ProviderMeta> = Object.fromEntries(
  PROVIDERS.map((p) => [p.id, p]),
) as Record<string, ProviderMeta>

/** 合并搜索时默认启用的平台 */
export const AGGREGATE_PROVIDERS = PROVIDERS.filter((p) => p.inAggregate).map((p) => p.id)

export function providerLabel(id: string): string {
  return PROVIDER_MAP[id]?.full || id
}

export function providerShort(id: string): string {
  return PROVIDER_MAP[id]?.short || id
}

export function providerColor(id: string): string {
  return PROVIDER_MAP[id]?.color || '#71717a'
}
