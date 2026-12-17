<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { RouterView, RouterLink, useRoute } from 'vue-router'
import {
  Disc3,
  Search,
  Music2,
  ArrowDownToLine,
  LayoutDashboard,
  Library,
  ListMusic,
  Users,
  Settings,
  LogOut,
  Command,
  Terminal,
  Sun,
  Moon,
  UserRound,
} from 'lucide-vue-next'
import { useAuthStore } from '@/stores/auth'
import { useAppStore } from '@/stores/app'
import { usePlayerStore } from '@/stores/player'
import { useThemeStore } from '@/stores/theme'
import { accountAvatar, handleAvatarError } from '@/lib/accountAvatar'
import Toaster from './Toaster.vue'
import DialogHost from './DialogHost.vue'
import GlobalLoadingBar from './GlobalLoadingBar.vue'
import PlayerBar from './PlayerBar.vue'
import CommandPalette from './CommandPalette.vue'
import LogPanel from './LogPanel.vue'

const route = useRoute()
const auth = useAuthStore()
const app = useAppStore()
const player = usePlayerStore()
const theme = useThemeStore()
const cmdk = ref<InstanceType<typeof CommandPalette> | null>(null)
const logOpen = ref(false)

const nav = [
  { name: 'dashboard', label: '首页', icon: LayoutDashboard, group: 0 },
  { name: 'search', label: '搜索', icon: Search, group: 0 },
  { name: 'apple', label: 'Apple Music', short: 'Apple', icon: Music2, group: 0 },
  { name: 'library', label: '媒体库', icon: Library, group: 1 },
  { name: 'playlists', label: '歌单', icon: ListMusic, group: 1 },
  { name: 'tasks', label: '下载', icon: ArrowDownToLine, group: 1 },
  { name: 'accounts', label: '账号', icon: Users, group: 2 },
  { name: 'profile', label: '个人中心', icon: UserRound, group: 2 },
  { name: 'settings', label: '设置', icon: Settings, group: 2 },
]
/** 移动端左侧胶囊的功能入口（搜索单独做成右侧圆球） */
const mobileCapsuleOrder = ['dashboard', 'playlists', 'tasks', 'library', 'apple', 'settings']
const mobileCapsuleNav = mobileCapsuleOrder
  .map((name) => nav.find((item) => item.name === name)!)
  .filter(Boolean)
const capsuleLabel = (item: { label: string; short?: string }) => item.short || item.label

/** 向下滚动时把左侧胶囊收成一个圆球；向上滚 / 回顶部时重新展开 */
const bottomCollapsed = ref(false)
const scroller = ref<HTMLElement | null>(null)
let lastScrollY = 0

/** 桌面端滚动发生在 main 内部容器，移动端是 window；两处都读 */
function currentScrollTop() {
  const el = scroller.value
  if (el && el.scrollTop > 0) return el.scrollTop
  return window.scrollY || document.documentElement.scrollTop || 0
}

function handleScrollY(y: number) {
  if (y <= 24) bottomCollapsed.value = false
  else if (y > lastScrollY + 4) bottomCollapsed.value = true
  else if (y < lastScrollY - 4) bottomCollapsed.value = false
  lastScrollY = y
}

function onWindowScroll() {
  handleScrollY(currentScrollTop())
}

watch(
  () => route.fullPath,
  () => {
    bottomCollapsed.value = false
    scroller.value?.scrollTo({ top: 0 })
    lastScrollY = 0
  },
)

/** 播放条出现时把悬浮胶囊上移，避免被挡住 */
const bottomOffset = computed(() =>
  player.track ? 'calc(env(safe-area-inset-bottom) + 82px)' : 'calc(env(safe-area-inset-bottom) + 14px)',
)

const active = computed(() => String(route.name || ''))
const activeNavItem = computed(() => nav.find((item) => item.name === active.value))
const collapsedIcon = computed(() => {
  if (activeNavItem.value) return activeNavItem.value.icon
  if (active.value === 'album') return Disc3
  if (active.value === 'artist') return Users
  return LayoutDashboard
})
const account = computed(() => app.defaultAccount)
const accountAvatarUrl = computed(() => accountAvatar(account.value))
const profileName = computed(() => app.profile?.displayName || app.profile?.username || '个人中心')
const profileAvatar = computed(() => app.profile?.avatar || '')
const activeTasks = computed(() => app.stats?.active || 0)
const titleMap: Record<string, string> = {
  dashboard: '首页',
  search: '搜索',
  apple: 'Apple Music',
  library: '媒体库',
  playlists: '歌单',
  tasks: '下载任务',
  accounts: '账号',
  settings: '设置',
  profile: '个人中心',
  album: '专辑',
  artist: '艺术家',
}
const pageTitle = computed(() => titleMap[active.value] || 'KMusic')

/** 展开状态下再次点击当前页面入口 → 回到页面顶部 */
function onCapsuleItemClick(name: string, e: MouseEvent) {
  if (name !== active.value) return
  e.preventDefault()
  scroller.value?.scrollTo({ top: 0, behavior: 'smooth' })
  window.scrollTo({ top: 0, behavior: 'smooth' })
}

onMounted(() => {
  app.loadAccounts().catch(() => {})
  app.loadStats().catch(() => {})
  app.loadProfile().catch(() => {})
  lastScrollY = currentScrollTop()
  window.addEventListener('scroll', onWindowScroll, { passive: true })
  scroller.value?.addEventListener('scroll', onWindowScroll, { passive: true })
})

onUnmounted(() => {
  window.removeEventListener('scroll', onWindowScroll)
  scroller.value?.removeEventListener('scroll', onWindowScroll)
})
</script>

<template>
  <div class="relative min-h-full lg:h-screen lg:overflow-hidden" :style="{ '--mobile-nav-bottom': bottomOffset }">
    <!-- 极淡的网格纹理（无彩色光晕） -->
    <div class="pointer-events-none fixed inset-0 -z-10 overflow-hidden k-app-backdrop">
      <div class="absolute inset-0 bg-[radial-gradient(circle_at_1px_1px,rgba(255,255,255,0.035)_1px,transparent_0)] [background-size:32px_32px] opacity-40" />
    </div>

    <!-- 桌面外壳：左侧 rail 与顶栏同底色连成一体，右侧内容为独立圆角卡片 -->
    <div class="lg:flex lg:h-full">
    <!-- 桌面图标 rail -->
    <aside class="hidden w-[76px] shrink-0 flex-col items-center py-5 lg:flex">
      <nav class="flex flex-1 flex-col items-center gap-1.5">
        <template v-for="(item, i) in nav" :key="item.name">
          <div v-if="i > 0 && nav[i - 1].group !== item.group" class="my-2 h-px w-8 bg-white/[0.07]" />
          <RouterLink
            :to="{ name: item.name }"
            class="group relative grid h-11 w-11 place-items-center rounded-xl transition-all duration-200"
            :class="active === item.name ? 'bg-white/[0.09] text-white' : 'text-zinc-500 hover:bg-white/[0.05] hover:text-zinc-200'"
          >
            <span
              v-if="active === item.name"
              class="absolute -left-[18px] h-6 w-1 rounded-full bg-gradient-to-b from-violet-400 to-cyan-400"
            />
            <component :is="item.icon" :size="20" :class="active === item.name ? 'text-white' : ''" />
            <span
              v-if="item.name === 'tasks' && activeTasks"
              class="absolute right-1.5 top-1.5 grid h-4 min-w-4 place-items-center rounded-full bg-violet-500 px-1 text-[9px] font-bold text-white"
            >{{ activeTasks }}</span>
            <span class="pointer-events-none absolute left-full z-50 ml-3 whitespace-nowrap rounded-lg border border-white/10 k-panel-dark px-2.5 py-1 text-xs text-zinc-200 opacity-0 shadow-xl transition-opacity group-hover:opacity-100">
              {{ item.label }}
            </span>
          </RouterLink>
        </template>
      </nav>

      <div class="mt-auto flex flex-col items-center gap-2">
        <button class="group relative grid h-10 w-10 place-items-center rounded-full transition hover:bg-white/5" @click="auth.logout()">
          <LogOut :size="18" class="text-zinc-600 transition group-hover:text-zinc-300" />
          <span class="pointer-events-none absolute left-full z-50 ml-3 whitespace-nowrap rounded-lg border border-white/10 k-panel-dark px-2.5 py-1 text-xs text-zinc-200 opacity-0 transition-opacity group-hover:opacity-100">退出登录</span>
        </button>
      </div>
    </aside>

    <div class="flex min-w-0 flex-1 flex-col lg:h-full lg:pb-3 lg:pr-3">
    <!-- 移动端顶栏 -->
    <header class="sticky top-0 z-30 flex items-center justify-between border-b border-white/[0.06] k-panel-dark px-4 py-3 backdrop-blur-xl lg:hidden">
      <div class="flex items-center gap-2">
        <img src="/logo.webp" alt="KMusic" class="h-8 w-8 shrink-0 rounded-xl object-cover" />
        <span class="text-[17px] font-semibold tracking-tight">{{ pageTitle }}</span>
      </div>
      <div class="flex items-center gap-2">
        <button class="grid h-8 w-8 place-items-center rounded-full border border-white/10 bg-white/5 text-zinc-400" @click="cmdk?.show()">
          <Search :size="15" />
        </button>
        <button class="grid h-8 w-8 place-items-center rounded-full border border-white/10 bg-white/5 text-zinc-400" :title="theme.isLight ? '切换到深色' : '切换到浅色'" @click="theme.toggle()">
          <Sun v-if="theme.isLight" :size="15" />
          <Moon v-else :size="15" />
        </button>
        <button class="grid h-8 w-8 place-items-center rounded-full border border-white/10 bg-white/5 text-zinc-400" title="程序日志" @click="logOpen = true">
          <Terminal :size="15" />
        </button>
        <RouterLink to="/profile" class="grid h-8 w-8 place-items-center overflow-hidden rounded-full border border-white/10 bg-white/5">
          <img v-if="profileAvatar" :src="profileAvatar" class="h-8 w-8 rounded-full object-cover" alt="" />
          <UserRound v-else :size="15" class="text-zinc-400" />
        </RouterLink>
        <RouterLink to="/accounts" class="grid h-8 w-8 place-items-center rounded-full border border-white/10 bg-white/5">
          <img v-if="accountAvatarUrl" :src="accountAvatarUrl" class="h-8 w-8 rounded-full object-cover" alt="" @error="handleAvatarError(account, $event)" />
          <Users v-else :size="15" class="text-zinc-400" />
        </RouterLink>
      </div>
    </header>

    <!-- 桌面顶栏：与左侧 rail 同底色、无分隔，连成一体 -->
    <header class="z-30 hidden shrink-0 items-center gap-3 px-5 py-2.5 lg:flex">
      <RouterLink to="/" class="flex shrink-0 items-center gap-2" aria-label="KMusic 首页">
        <img src="/logo.webp" alt="KMusic" class="h-9 w-9 rounded-xl object-cover" />
        <h2 class="text-[18px] font-semibold tracking-tight text-zinc-300">{{ pageTitle }}</h2>
      </RouterLink>
      <button
        class="ml-auto flex w-72 items-center gap-2 rounded-xl border border-white/[0.08] bg-white/[0.03] px-3 py-2 text-xs text-zinc-500 transition hover:border-white/15 hover:bg-white/[0.05]"
        @click="cmdk?.show()"
      >
        <Search :size="14" />
        <span class="flex-1 text-left">搜索或跳转…</span>
        <kbd class="flex items-center gap-0.5 rounded-md border border-white/10 bg-white/5 px-1.5 py-0.5 text-[10px]"><Command :size="10" />K</kbd>
      </button>
      <button
        class="grid h-9 w-9 place-items-center rounded-xl border border-white/10 bg-white/[0.03] text-zinc-400 transition hover:text-white"
        :title="theme.isLight ? '切换到深色' : '切换到浅色'"
        @click="theme.toggle()"
      >
        <Sun v-if="theme.isLight" :size="16" />
        <Moon v-else :size="16" />
      </button>
      <button
        class="grid h-9 w-9 place-items-center rounded-xl border border-white/10 bg-white/[0.03] text-zinc-400 transition hover:text-white"
        title="程序日志"
        @click="logOpen = true"
      >
        <Terminal :size="16" />
      </button>
      <RouterLink to="/tasks" class="relative grid h-9 w-9 place-items-center rounded-xl border border-white/10 bg-white/[0.03] text-zinc-400 transition hover:text-white">
        <ArrowDownToLine :size="16" />
        <span v-if="activeTasks" class="absolute -right-1 -top-1 grid h-4 min-w-4 place-items-center rounded-full bg-violet-500 px-1 text-[9px] font-bold text-white">{{ activeTasks }}</span>
      </RouterLink>
      <RouterLink to="/profile" class="flex items-center gap-2 rounded-xl border border-white/10 bg-white/[0.03] px-2 py-1.5 transition hover:border-white/20">
        <img v-if="profileAvatar" :src="profileAvatar" class="h-6 w-6 rounded-full object-cover ring-1 ring-white/15" alt="" />
        <div v-else class="grid h-6 w-6 place-items-center rounded-full bg-zinc-800 text-zinc-400"><UserRound :size="13" /></div>
        <span class="max-w-24 truncate text-[11px] text-zinc-300">{{ profileName }}</span>
      </RouterLink>
    </header>

    <!-- 桌面：右侧圆角内容卡片 -->
    <div class="lg:flex lg:min-h-0 lg:flex-1 lg:flex-col lg:overflow-hidden lg:rounded-3xl lg:border lg:border-white/[0.08] k-frame-card lg:backdrop-blur-2xl">
    <main ref="scroller" class="lg:min-h-0 lg:flex-1 lg:overflow-y-auto">
      <div class="mx-auto w-full max-w-7xl px-4 pt-6 pb-28 sm:px-6 lg:px-6 lg:pt-6 lg:pb-28">
        <RouterView />
      </div>
    </main>
    </div>
    </div>
    </div>

    <!-- 移动端底部悬浮胶囊（iOS 27 风格）：左侧功能胶囊 + 右侧搜索圆球；下滑收起成当前页图标 -->
    <div
      class="pointer-events-none fixed inset-x-0 z-40 flex items-end justify-between gap-5 px-4 lg:hidden"
      :style="{ bottom: bottomOffset }"
    >
      <Transition name="capsule" mode="out-in">
        <nav
          v-if="!bottomCollapsed"
          key="capsule"
          class="k-mobile-capsule pointer-events-auto flex h-14 flex-1 items-center justify-between gap-0.5 rounded-full border border-white/15 bg-white/[0.08] p-1 shadow-[0_16px_40px_-14px_rgba(0,0,0,0.9)] backdrop-blur-2xl"
        >
          <RouterLink
            v-for="item in mobileCapsuleNav"
            :key="item.name"
            :to="{ name: item.name }"
            class="relative flex h-12 min-w-0 flex-1 flex-col items-center justify-center gap-0.5 rounded-full text-[8px] leading-[1.05] transition-colors"
            :class="active === item.name ? 'bg-white/[0.16] text-white' : 'text-zinc-400'"
            :aria-label="item.label"
            @click="onCapsuleItemClick(item.name, $event)"
          >
            <component :is="item.icon" :size="18" />
            <span class="max-w-full truncate">{{ capsuleLabel(item) }}</span>
            <span v-if="item.name === 'tasks' && activeTasks" class="absolute right-2 top-2 h-1.5 w-1.5 rounded-full bg-violet-400" />
          </RouterLink>
        </nav>
        <button
          v-else
          key="ball"
          type="button"
          class="k-mobile-capsule pointer-events-auto grid h-14 w-14 shrink-0 place-items-center rounded-full border border-white/15 bg-white/[0.08] text-white shadow-[0_16px_40px_-14px_rgba(0,0,0,0.9)] backdrop-blur-2xl"
          :aria-label="`展开导航：${activeNavItem?.label || '当前页面'}`"
          @click="bottomCollapsed = false"
        >
          <component :is="collapsedIcon" :size="20" />
        </button>
      </Transition>

      <RouterLink
        :to="{ name: 'search' }"
        class="k-mobile-capsule pointer-events-auto grid h-14 w-14 shrink-0 place-items-center rounded-full border border-white/15 bg-white/[0.08] text-zinc-200 shadow-[0_16px_40px_-14px_rgba(0,0,0,0.9)] backdrop-blur-2xl"
        aria-label="搜索"
      >
        <Search :size="20" />
      </RouterLink>
    </div>

    <CommandPalette ref="cmdk" />
    <LogPanel v-model:open="logOpen" />
    <Toaster />
    <DialogHost />
    <GlobalLoadingBar />
    <PlayerBar />
  </div>
</template>
