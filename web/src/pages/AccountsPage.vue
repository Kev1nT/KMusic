<script setup lang="ts">
import PageHeader from '@/components/PageHeader.vue'
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import {
  UserPlus,
  ShieldCheck,
  Trash2,
  RefreshCw,
  Star,
  X,
  Loader2,
  Crown,
  Cookie,
  ExternalLink,
  Users,
  Pencil,
  QrCode,
  Smartphone,
  Folder,
} from 'lucide-vue-next'
import { api } from '@/lib/api'
import { useAppStore } from '@/stores/app'
import { useToast } from '@/stores/toast'
import { useDialogStore } from '@/stores/dialog'
import { timeAgo } from '@/lib/format'
import { accountAvatar, handleAvatarError } from '@/lib/accountAvatar'
import { PROVIDERS, PROVIDER_MAP, providerShort, type ProviderId } from '@/lib/providers'

const app = useAppStore()
const toast = useToast()
const dialog = useDialogStore()

const open = ref(false)
const mode = ref<'qr' | 'cookie'>('qr')
const provider = ref<ProviderId>('qq')

/** 可以添加账号的平台（login !== 'none' 的才需要账号） */
const loginProviders = PROVIDERS.filter((p) => p.login !== 'none')
const currentMeta = computed(() => PROVIDER_MAP[provider.value])

function selectProvider(id: ProviderId) {
  provider.value = id
  qr.value = null
  stopPoll()
  mode.value = PROVIDER_MAP[id]?.login === 'qr' ? 'qr' : 'cookie'
}
const qqLoginType = ref<'qq' | 'wx'>('qq')
const cookie = ref('')
const submitting = ref(false)
const error = ref('')
const checking = ref<number | null>(null)

/** 账号卡片上的平台标识：QQ 账号若是微信扫码登录的，显示「微信」，其余沿用平台短名 */
function accountLabel(account: { provider: string; loginType?: string }) {
  if (account.provider === 'qq' && account.loginType === 'weixin') return '微信'
  return providerShort(account.provider)
}

const qr = ref<{ id: string; status: string; qr: string; message?: string } | null>(null)
const qrLoading = ref(false)
let timer: ReturnType<typeof setInterval> | null = null

const QR_WAITING_HINT: Record<string, string> = {
  qishui: '请使用抖音 App 扫码',
  netease: '请使用网易云音乐 App 扫码',
  kuwo: '请使用酷我音乐 App 扫码',
  migu: '请使用咪咕音乐 App 扫码',
  kugou: '请使用酷狗音乐 App 扫码',
  kugou_lite: '请使用酷狗音乐概念版 App 扫码',
}

/** 后端有时把原始状态码（waiting / scanned…）塞进 message，直接显示英文很难看，这里过滤掉 */
function qrSubMessage(status: string, message?: string): string {
  const raw = String(message || '').trim()
  if (!raw) return '扫码后账号会自动出现在列表里'
  if (['waiting', 'scanned', 'confirmed', 'expired', 'error', 'ok'].includes(raw.toLowerCase())) {
    return status === 'expired' ? '请点击下方按钮刷新二维码' : '扫码后账号会自动出现在列表里'
  }
  return raw
}

function qrMessage(status: string): string {
  const common: Record<string, string> = {
    scanned: '已扫码，请在手机上确认',
    confirmed: '正在登录…',
    error: '登录失败',
    expired: '二维码已失效',
  }
  if (common[status]) return common[status]
  if (provider.value === 'qq') return qqLoginType.value === 'wx' ? '请使用微信扫码' : '请使用手机 QQ 扫码'
  return QR_WAITING_HINT[provider.value] || '请使用手机扫码'
}

function stopPoll() {
  if (timer) clearInterval(timer)
  timer = null
}

async function startQr() {
  qrLoading.value = true
  error.value = ''
  try {
    const endpoint = provider.value === 'qq' && qqLoginType.value === 'wx' ? '/accounts/qq/wx/qr' : `/accounts/${provider.value}/qr`
    qr.value = await api(endpoint, { method: 'POST' })
    stopPoll()
    timer = setInterval(pollQr, 2000)
  } catch (err) {
    error.value = err instanceof Error ? err.message : '获取二维码失败'
  } finally {
    qrLoading.value = false
  }
}

async function pollQr() {
  if (!qr.value) return
  try {
    const base = provider.value === 'qq' && qqLoginType.value === 'wx' ? '/accounts/qq/wx/qr' : `/accounts/${provider.value}/qr`
    const next: any = await api(`${base}/${qr.value.id}`)
    qr.value = { ...qr.value, ...next }
    if (next.status === 'ok') {
      stopPoll()
      await app.loadAccounts()
      toast.success(`已绑定 ${next.nickname || 'QQ 音乐账号'}`)
      open.value = false
    } else if (next.status === 'error' || next.status === 'expired') {
      stopPoll()
    }
  } catch (err) {
    stopPoll()
    error.value = err instanceof Error ? err.message : '轮询失败'
  }
}

watch(open, (value) => {
  if (!value) {
    stopPoll()
    qr.value = null
  }
})

onUnmounted(stopPoll)
onMounted(() => app.loadAccounts().catch(() => {}))

async function submitApple() {
  error.value = ''
  submitting.value = true
  try {
    const account = await api<Account>('/accounts/apple', { method: 'POST' })
    await app.loadAccounts()
    toast.success('Apple Wrapper 就绪，已启用 Apple Music')
    open.value = false
    void account
  } catch (err) {
    error.value = err instanceof Error ? err.message : '绑定失败'
  } finally {
    submitting.value = false
  }
}

async function submitCookie() {
  error.value = ''
  if (cookie.value.trim().length < 20) {
    error.value = '请粘贴完整的 Cookie'
    return
  }
  submitting.value = true
  try {
    const account = await app.addAccount(cookie.value.trim(), provider.value)
    toast.success(`已绑定 ${account.nickname}`)
    open.value = false
    cookie.value = ''
  } catch (err) {
    error.value = err instanceof Error ? err.message : '绑定失败'
  } finally {
    submitting.value = false
  }
}

async function rename(account: any) {
  const next = await dialog.prompt({ title: '修改备注名', message: '给这个账号起个名字（留空恢复昵称）', value: account.alias || account.nickname })
  if (next === null) return
  try {
    await app.renameAccount(account.id, next.trim())
    toast.success('已更新名称')
  } catch (err) {
    toast.error(err instanceof Error ? err.message : '重命名失败')
  }
}

async function setDirectory(account: any) {
  const next = await dialog.prompt({ title: '账号下载目录', message: '该账号的下载目录（留空则使用全局默认目录）', value: account.libraryPath || '' })
  if (next === null) return
  try {
    await api(`/accounts/${account.id}`, {
      method: 'PUT',
      body: JSON.stringify({ libraryPath: next.trim() }),
    })
    await app.loadAccounts()
    toast.success('下载目录已更新')
  } catch (err) {
    toast.error(err instanceof Error ? err.message : '更新失败')
  }
}

async function makeDefault(id: number) {
  try {
    await app.setDefault(id)
    toast.success('已设为统一下载账号')
  } catch (err) {
    toast.error(err instanceof Error ? err.message : '设置失败')
  }
}

async function openRelogin(account: any) {
  provider.value = account.provider as ProviderId
  mode.value = 'qr'
  qqLoginType.value = account.loginType === 'weixin' ? 'wx' : 'qq'
  qr.value = null
  cookie.value = ''
  error.value = ''
  open.value = true
  await startQr()
}

async function check(id: number) {
  checking.value = id
  try {
    await app.checkAccount(id)
    toast.success('登录态有效')
  } catch (err) {
    toast.error(err instanceof Error ? err.message : '登录态已失效')
  } finally {
    checking.value = null
  }
}

async function remove(id: number) {
  if (!(await dialog.confirm({ title: '移除账号', message: '确定要移除这个账号吗？已下载的文件不会受影响。', danger: true }))) return
  try {
    await app.removeAccount(id)
    toast.success('账号已移除')
  } catch (err) {
    toast.error(err instanceof Error ? err.message : '移除失败')
  }
}
</script>

<template>
  <div class="space-y-7">
    <PageHeader label="Accounts" title="账号与下载通道" desc="绑定多个音乐账号，指定其中一个 VIP 账号统一下载">
      <template #actions>
        <button class="k-btn k-btn-primary" @click="open = true; mode = 'qr'">
          <UserPlus :size="16" /> 添加账号
        </button>
      </template>
    </PageHeader>

    <div v-if="!app.accounts.length && !app.loadingAccounts" class="rise glass rounded-3xl p-8 text-center sm:p-12">
      <div class="mx-auto grid h-16 w-16 place-items-center rounded-3xl border border-white/10 bg-white/[0.03] text-zinc-500">
        <Users :size="26" />
      </div>
      <h2 class="mt-5 text-base font-medium">还没有绑定账号</h2>
      <p class="mx-auto mt-2 max-w-md text-sm leading-relaxed text-zinc-500">
        直接用手机扫码登录，或者从浏览器复制 Cookie 导入。Cookie 会加密保存在本地，不会上传到任何第三方。
      </p>
      <button class="mt-6 inline-flex items-center gap-2 rounded-2xl border border-white/10 bg-white/[0.05] px-4 py-2.5 text-sm text-zinc-200 transition hover:border-violet-400/40" @click="open = true; mode = 'qr'">
        <QrCode :size="16" /> 扫码登录
      </button>
    </div>

    <div v-else class="grid gap-3 sm:grid-cols-2">
      <article
        v-for="(account, index) in app.accounts"
        :key="account.id"
        class="rise glass group relative overflow-hidden rounded-3xl p-5 transition hover:border-white/15"
        :style="{ animationDelay: `${index * 50}ms` }"
      >
        <div class="flex items-start gap-4">
          <img v-if="accountAvatar(account)" :src="accountAvatar(account)" class="h-14 w-14 rounded-2xl object-cover ring-1 ring-white/10" alt="" @error="handleAvatarError(account, $event)" />
          <div v-else class="grid h-14 w-14 place-items-center rounded-2xl bg-gradient-to-br from-zinc-700 to-zinc-800 text-zinc-400">
            <Users :size="20" />
          </div>

          <div class="min-w-0 flex-1">
            <div class="flex flex-wrap items-center gap-1.5">
              <h3 class="truncate text-sm font-semibold text-zinc-100">{{ account.alias || account.nickname }}</h3>
              <button class="rounded p-1 text-zinc-500 transition hover:bg-white/5 hover:text-zinc-200" title="重命名" @click="rename(account)">
                <Pencil :size="11" />
              </button>
              <span class="rounded-md bg-white/[0.06] px-1.5 py-0.5 text-[10px] text-zinc-400">{{ accountLabel(account) }}</span>
              <span v-if="account.vip" class="inline-flex items-center gap-1 rounded-md bg-amber-400/10 px-1.5 py-0.5 text-[10px] font-semibold text-amber-300">
                <Crown :size="10" /> VIP
              </span>
              <span v-if="account.isDefault" class="rounded-md bg-violet-400/15 px-1.5 py-0.5 text-[10px] font-semibold text-violet-200">统一下载</span>
              <span v-if="account.status !== 'ok'" class="rounded-md bg-rose-400/10 px-1.5 py-0.5 text-[10px] font-semibold text-rose-300">登录态失效</span>
            </div>
            <p class="mt-1 text-xs text-zinc-500">{{ account.alias ? account.nickname + ' · ' : '' }}{{ accountLabel(account) }} {{ account.uid }}</p>
            <button class="mt-1 flex max-w-full items-center gap-1 text-[10px] text-zinc-600 transition hover:text-zinc-300" @click="setDirectory(account)">
              <Folder :size="10" class="shrink-0" />
              <span class="truncate">{{ account.libraryPath || '默认下载目录' }}</span>
            </button>
            <p class="mt-1 text-[11px] text-zinc-600">{{ account.lastCheckAt ? `最近校验 ${timeAgo(account.lastCheckAt)}` : '尚未校验' }}</p>
          </div>
        </div>

        <div class="mt-5 flex items-center gap-1.5 border-t border-white/[0.06] pt-3">
          <button v-if="!account.isDefault" class="flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[11px] text-zinc-400 transition hover:bg-white/5 hover:text-zinc-200" @click="makeDefault(account.id)">
            <Star :size="12" /> 设为下载账号
          </button>
          <span v-else class="flex items-center gap-1.5 px-2.5 py-1.5 text-[11px] text-violet-300"><ShieldCheck :size="12" /> 当前下载通道</span>
          <button class="flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[11px] text-violet-300 transition hover:bg-violet-500/10 hover:text-violet-200" @click="openRelogin(account)">
            <RefreshCw :size="12" /> 重新登录
          </button>
          <button class="ml-auto flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[11px] text-zinc-500 transition hover:bg-white/5 hover:text-zinc-200" :disabled="checking === account.id" @click="check(account.id)">
            <RefreshCw :size="12" :class="checking === account.id ? 'animate-spin' : ''" /> 检测
          </button>
          <button class="flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[11px] text-zinc-500 transition hover:bg-rose-500/10 hover:text-rose-300" @click="remove(account.id)">
            <Trash2 :size="12" /> 移除
          </button>
        </div>
      </article>
    </div>

    <Teleport to="body">
      <Transition name="fade">
        <div v-if="open" class="fixed inset-0 z-[70] flex items-end justify-center k-overlay-dark p-0 backdrop-blur-sm sm:items-center sm:p-6" @click.self="open = false">
          <div class="w-full max-w-2xl overflow-hidden rounded-t-3xl border border-white/10 k-panel-dark shadow-2xl sm:rounded-3xl">
            <div class="space-y-2.5 border-b border-white/[0.06] px-5 py-3.5">
              <div class="flex items-start justify-between gap-3">
                <div class="flex min-w-0 flex-1 flex-wrap gap-1 rounded-xl border border-white/[0.07] bg-white/[0.03] p-1">
                  <button
                    v-for="p in loginProviders"
                    :key="p.id"
                    class="whitespace-nowrap rounded-lg px-2.5 py-1.5 text-xs transition"
                    :class="provider === p.id ? 'k-chip-active' : 'text-zinc-500 hover:text-zinc-300'"
                    @click="selectProvider(p.id)"
                  >
                    {{ p.short }}
                  </button>
                </div>
                <button class="rounded-lg p-1.5 text-zinc-500 transition hover:bg-white/5 hover:text-zinc-200" @click="open = false">
                  <X :size="18" />
                </button>
              </div>
              <div class="flex gap-1 rounded-xl border border-white/[0.07] bg-white/[0.03] p-1">
                <button v-if="currentMeta?.login === 'qr'" class="flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs transition" :class="mode === 'qr' ? 'bg-white/[0.09] text-white' : 'text-zinc-500'" @click="mode = 'qr'">
                  <QrCode :size="13" /> 扫码登录
                </button>
                <button v-if="currentMeta?.login !== 'qr'" class="flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs transition" :class="mode === 'cookie' ? 'bg-white/[0.09] text-white' : 'text-zinc-500'" @click="mode = 'cookie'">
                  <Cookie :size="13" /> {{ provider === 'apple' ? '启用 Apple' : 'Cookie 导入' }}
                </button>
              </div>
            </div>

            <div class="max-h-[72vh] overflow-y-auto px-5 py-5">
              <template v-if="mode === 'qr'">
                <div class="flex flex-col items-center text-center">
                  <div v-if="provider === 'qq'" class="mb-3 flex rounded-xl border border-white/[0.07] bg-white/[0.03] p-1">
                    <button class="rounded-lg px-3 py-1.5 text-[11px] transition" :class="qqLoginType === 'qq' ? 'bg-white/[0.09] text-white' : 'text-zinc-500'" @click="qqLoginType = 'qq'; qr = null; stopPoll()">QQ 扫码</button>
                    <button class="rounded-lg px-3 py-1.5 text-[11px] transition" :class="qqLoginType === 'wx' ? 'bg-white/[0.09] text-white' : 'text-zinc-500'" @click="qqLoginType = 'wx'; qr = null; stopPoll()">微信扫码</button>
                  </div>
                  <div v-if="!qr" class="grid h-40 w-40 place-items-center rounded-2xl border border-white/10 bg-white/[0.03] text-zinc-600">
                    <Smartphone :size="30" />
                  </div>
                  <img v-else :src="qr.qr" class="k-keep-white h-40 w-40 rounded-2xl bg-white p-2" alt="QQ 登录二维码" />
                  <p class="mt-4 text-sm text-zinc-300">
                    {{ qr ? qrMessage(qr.status) : '点击下方按钮获取二维码' }}
                  </p>
                  <p class="mt-1 text-xs text-zinc-600">{{ qr ? qrSubMessage(qr.status, qr.message) : '扫码后账号会自动出现在列表里' }}</p>
                  <button
                    class="mt-4 flex items-center gap-2 rounded-xl border border-white/10 bg-white/[0.05] px-4 py-2 text-xs text-zinc-200 transition hover:border-violet-400/40 disabled:opacity-50"
                    :disabled="qrLoading"
                    @click="startQr"
                  >
                    <Loader2 v-if="qrLoading" :size="14" class="animate-spin" />
                    <RefreshCw v-else :size="14" />
                    {{ qr ? '刷新二维码' : '获取二维码' }}
                  </button>
                </div>
                <p class="mt-5 flex items-start gap-2 text-[11px] leading-relaxed text-zinc-600">
                  <ShieldCheck :size="13" class="mt-0.5 shrink-0" />
                  扫码由{{ provider === 'qq' ? '腾讯' : provider === 'netease' ? '网易云' : provider === 'kugou' || provider === 'kugou_lite' ? '酷狗' : provider === 'kuwo' ? '酷我' : provider === 'migu' ? '咪咕' : '抖音' }}官方登录页完成，我们只保存登录后的 Cookie，并加密存储在本机。
                </p>
              </template>

              <template v-else-if="provider === 'apple'">
                <p class="text-xs leading-relaxed text-zinc-400">
                  Apple Music 音频由 kmusic 内置引擎经 <b class="text-zinc-200">wrapper</b> 做 FairPlay 解密下载。
                  这里只做「连通性检查并启用」，真正的 Apple 账号登录在 wrapper 容器侧完成。
                </p>
                <div class="mt-4 rounded-xl border border-white/10 bg-black/30 px-3.5 py-3 text-[11px] leading-relaxed text-zinc-500">
                  <p>· 首次使用请在 NAS 上给 <code class="rounded bg-white/5 px-1 text-zinc-300">apple-wrapper</code> 配置 Apple ID 并完成 2FA；</p>
                  <p class="mt-1">· 验证码写入 <code class="rounded bg-white/5 px-1 text-zinc-300">/vol2/1000/Docker/kmusic/apple-wrapper/2fa.txt</code> 后重启该容器；</p>
                  <p class="mt-1">· 登录态缓存后会一直有效，之后点下方按钮即可启用。</p>
                </div>
              </template>

              <template v-else>
                <ol class="space-y-2 text-xs leading-relaxed text-zinc-400">
                  <li class="flex gap-2">
                    <span class="grid h-5 w-5 shrink-0 place-items-center rounded-full bg-white/5 text-[10px] text-zinc-400">1</span>
                    <span>
                      浏览器打开
                      <a :href="provider === 'qq' ? 'https://y.qq.com' : 'https://music.163.com'" target="_blank" rel="noreferrer" class="inline-flex items-center gap-0.5 text-violet-300 hover:underline">
                        {{ provider === 'qq' ? 'y.qq.com' : 'music.163.com' }} <ExternalLink :size="10" />
                      </a>
                      并登录
                    </span>
                  </li>
                  <li class="flex gap-2">
                    <span class="grid h-5 w-5 shrink-0 place-items-center rounded-full bg-white/5 text-[10px] text-zinc-400">2</span>
                    <span>F12 → Network → 刷新 → 任意请求 → 复制 Request Headers 里的 <code class="rounded bg-white/5 px-1 text-zinc-300">Cookie</code></span>
                  </li>
                  <li class="flex gap-2">
                    <span class="grid h-5 w-5 shrink-0 place-items-center rounded-full bg-white/5 text-[10px] text-zinc-400">3</span>
                    <span v-if="provider === 'qq'">粘贴到下面，必须包含 <code class="rounded bg-white/5 px-1 text-zinc-300">uin</code> 和 <code class="rounded bg-white/5 px-1 text-zinc-300">qm_keyst</code></span>
                    <span v-else>粘贴到下面，必须包含 <code class="rounded bg-white/5 px-1 text-zinc-300">MUSIC_U</code>（VIP 账号才有无损权限）</span>
                  </li>
                </ol>
                <textarea
                  v-model="cookie"
                  rows="6"
                  spellcheck="false"
                  class="mt-4 w-full resize-none rounded-2xl border border-white/10 bg-black/40 p-3.5 font-mono text-[11px] leading-relaxed text-zinc-300 outline-none transition placeholder:text-zinc-600 focus:border-violet-400/40 focus:ring-4 focus:ring-violet-500/10"
                  placeholder="uin=o1234567890; qm_keyst=...; qqmusic_key=...;"
                />
              </template>

              <p v-if="error" class="mt-3 rounded-xl border border-rose-500/20 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">{{ error }}</p>
            </div>

            <div class="flex justify-end gap-2 border-t border-white/[0.06] px-5 py-4">
              <button class="rounded-xl px-4 py-2 text-xs text-zinc-400 transition hover:text-zinc-200" @click="open = false">关闭</button>
              <button
                v-if="mode === 'cookie'"
                :disabled="submitting"
                class="k-btn k-btn-primary flex items-center gap-2 rounded-lg px-4 py-2 text-xs disabled:opacity-50"
                @click="provider === 'apple' ? submitApple() : submitCookie()"
              >
                <Loader2 v-if="submitting" :size="14" class="animate-spin" />
                {{ submitting ? '校验中' : '保存并校验' }}
              </button>
            </div>
          </div>
        </div>
      </Transition>
    </Teleport>
  </div>
</template>

<style scoped>
.fade-enter-active,
.fade-leave-active {
  transition: opacity 0.2s ease;
}
.fade-enter-from,
.fade-leave-to {
  opacity: 0;
}
</style>
