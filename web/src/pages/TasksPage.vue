<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import {
  ArrowDownToLine,
  Loader2,
  RotateCcw,
  X,
  Music2,
  CheckCircle2,
  CircleSlash,
  Inbox,
  Trash2,
  CheckSquare,
  Square,
  Ban,
} from 'lucide-vue-next'
import { useTasksStore } from '@/stores/tasks'
import { formatBytes, STATUS_META, timeAgo } from '@/lib/format'
import { QUALITY_LABEL, type Quality } from '@/lib/api'
import { providerColor, providerShort } from '@/lib/providers'
import { useToast } from '@/stores/toast'
import PageHeader from '@/components/PageHeader.vue'

const store = useTasksStore()
const toast = useToast()
const route = useRoute()
const highlightId = computed(() => Number(route.query.task) || 0)

/** 平台徽标背景：品牌色 12% 透明度（与 TrackList 的平台标签一致） */
function providerBg(provider: string): string {
  const hex = providerColor(provider).replace('#', '')
  const r = parseInt(hex.slice(0, 2), 16)
  const g = parseInt(hex.slice(2, 4), 16)
  const b = parseInt(hex.slice(4, 6), 16)
  return `rgba(${r}, ${g}, ${b}, 0.12)`
}
const filter = ref<'all' | 'active' | 'done' | 'failed'>('all')
const providerFilter = ref('all')
const qualityFilter = ref('all')
const keyword = ref('')
const retryingAll = ref(false)
const clearing = ref(false)
const repairing = ref(false)

/** 多选模式 */
const selecting = ref(false)
const selected = ref<Set<number>>(new Set())
const batchBusy = ref(false)

const filters = [
  { key: 'all', label: '全部' },
  { key: 'active', label: '进行中' },
  { key: 'done', label: '已完成' },
  { key: 'failed', label: '失败' },
] as const

/** 切换筛选时清空选中，避免选到看不见的任务 */
watch([filter, providerFilter, qualityFilter, keyword], () => {
  selected.value = new Set()
})

const activeStatuses = ['queued', 'resolving', 'downloading', 'verifying', 'tagging']

/** 当前任务里出现过的平台（带数量） */
const providerOptions = computed(() => {
  const counts = new Map<string, number>()
  for (const t of store.tasks) counts.set(t.provider, (counts.get(t.provider) || 0) + 1)
  return [...counts.entries()].map(([id, count]) => ({ id, label: providerShort(id), count }))
})

/** 音质选项：四档 + 「自动」（task.quality 为空） */
const qualityOptions = computed(() => {
  const count = (q: string) => store.tasks.filter((t) => (q === 'auto' ? !t.quality : t.quality === q)).length
  return [
    { id: 'hires', label: QUALITY_LABEL.hires, count: count('hires') },
    { id: 'flac', label: QUALITY_LABEL.flac, count: count('flac') },
    { id: '320', label: QUALITY_LABEL['320'], count: count('320') },
    { id: '128', label: QUALITY_LABEL['128'], count: count('128') },
    { id: 'auto', label: '自动', count: count('auto') },
  ].filter((q) => q.count > 0)
})

const hasActiveFilter = computed(
  () => filter.value !== 'all' || providerFilter.value !== 'all' || qualityFilter.value !== 'all' || keyword.value.trim() !== '',
)

function resetFilters() {
  filter.value = 'all'
  providerFilter.value = 'all'
  qualityFilter.value = 'all'
  keyword.value = ''
}

const list = computed(() => {
  const rows = store.tasks
  const kw = keyword.value.trim().toLowerCase()
  return rows.filter((t) => {
    if (filter.value === 'active' && !activeStatuses.includes(t.status)) return false
    if (filter.value === 'done' && t.status !== 'done') return false
    if (filter.value === 'failed' && t.status !== 'failed') return false
    if (providerFilter.value !== 'all' && t.provider !== providerFilter.value) return false
    if (qualityFilter.value === 'auto' && t.quality) return false
    if (qualityFilter.value !== 'all' && qualityFilter.value !== 'auto' && t.quality !== qualityFilter.value) return false
    if (kw && ![t.title, t.artists, t.album].some((x) => (x || '').toLowerCase().includes(kw))) return false
    return true
  })
})

const counts = computed(() => ({
  active: store.tasks.filter((t) => activeStatuses.includes(t.status)).length,
  done: store.tasks.filter((t) => t.status === 'done').length,
  failed: store.tasks.filter((t) => t.status === 'failed').length,
}))

/** 当前筛选列表里可取消的（进行中）任务 id */
const activeIdsInList = computed(() => list.value.filter((t) => activeStatuses.includes(t.status)).map((t) => t.id))
/** 当前筛选列表里可清除的（非进行中）任务 id */
const removableIdsInList = computed(() => list.value.filter((t) => !activeStatuses.includes(t.status)).map((t) => t.id))

const selectedCount = computed(() => selected.value.size)
const selectedActiveCount = computed(() => list.value.filter((t) => selected.value.has(t.id) && activeStatuses.includes(t.status)).length)
const selectedRemovableCount = computed(() => list.value.filter((t) => selected.value.has(t.id) && !activeStatuses.includes(t.status)).length)
const allSelected = computed(() => list.value.length > 0 && list.value.every((t) => selected.value.has(t.id)))

function toggleSelect(id: number) {
  const next = new Set(selected.value)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  selected.value = next
}

function toggleSelectAll() {
  selected.value = allSelected.value ? new Set() : new Set(list.value.map((t) => t.id))
}

function exitSelecting() {
  selecting.value = false
  selected.value = new Set()
}

function selectActiveOnly() {
  selected.value = new Set(activeIdsInList.value)
}

/** 批量取消选中的进行中任务 */
async function batchCancel() {
  if (batchBusy.value) return
  const ids = list.value.filter((t) => selected.value.has(t.id) && activeStatuses.includes(t.status)).map((t) => t.id)
  if (!ids.length) {
    toast.error('选中的任务里没有进行中的任务')
    return
  }
  batchBusy.value = true
  try {
    const d = await store.cancelBatch(ids)
    toast.success(`已取消 ${d.canceled} 个任务${d.skipped ? `，跳过 ${d.skipped} 个` : ''}`)
    exitSelecting()
  } catch (err) {
    toast.error(err instanceof Error ? err.message : '批量取消失败')
  } finally {
    batchBusy.value = false
  }
}

/** 批量清除选中的已完成/失败/已取消记录 */
async function batchDelete() {
  if (batchBusy.value) return
  const ids = list.value.filter((t) => selected.value.has(t.id) && !activeStatuses.includes(t.status)).map((t) => t.id)
  if (!ids.length) {
    toast.error('选中的任务里没有可清除的记录（进行中的需先取消）')
    return
  }
  batchBusy.value = true
  try {
    const d = await store.deleteBatch(ids)
    toast.success(`已清除 ${d.removed} 条记录${d.skipped ? `，跳过 ${d.skipped} 条` : ''}`)
    exitSelecting()
  } catch (err) {
    toast.error(err instanceof Error ? err.message : '批量清除失败')
  } finally {
    batchBusy.value = false
  }
}

async function retryAllFailed() {
  if (!store.totalFailed || retryingAll.value) return
  retryingAll.value = true
  try {
    const d = await store.retryAllFailed()
    toast.success(`已重新排队 ${d.count} 个失败任务${d.remaining ? `（还剩 ${d.remaining} 个）` : ''}`)
  } catch (err) {
    toast.error(err instanceof Error ? err.message : '批量重试失败')
  } finally {
    retryingAll.value = false
  }
}

async function removeTask(id: number) {
  try {
    await store.remove(id)
    toast.push('已清除任务记录')
  } catch (err) {
    toast.error(err instanceof Error ? err.message : '清除失败')
  }
}

const qishuiFailed = computed(() => store.tasks.filter((t) => t.provider === 'qishui' && t.status === 'failed').length)

async function repairQishui() {
  if (repairing.value) return
  repairing.value = true
  try {
    const d = await store.retryAllFailed('qishui')
    toast.success(
      `已重新排队 ${d.count} 个汽水任务，会自动匹配新曲目${d.remaining ? `（还剩 ${d.remaining} 个，再点一次继续）` : ''}`,
    )
  } catch (err) {
    toast.error(err instanceof Error ? err.message : '修复失败')
  } finally {
    repairing.value = false
  }
}

async function clearFailed() {
  if (clearing.value) return
  clearing.value = true
  try {
    const n = await store.clear('failed')
    toast.success(`已清除 ${n} 条失败记录`)
  } catch (err) {
    toast.error(err instanceof Error ? err.message : '清除失败')
  } finally {
    clearing.value = false
  }
}

async function retry(id: number) {
  try {
    await store.retry(id)
    toast.success('已重新加入队列')
  } catch (err) {
    toast.error(err instanceof Error ? err.message : '重试失败')
  }
}

async function cancel(id: number) {
  try {
    await store.cancel(id)
    toast.push('任务已取消')
  } catch (err) {
    toast.error(err instanceof Error ? err.message : '取消失败')
  }
}

watch(
  () => store.tasks.length,
  async () => {
    if (!highlightId.value) return
    await nextTick()
    document.getElementById(`task-${highlightId.value}`)?.scrollIntoView({ block: 'center', behavior: 'smooth' })
  },
  { immediate: true },
)

onMounted(() => store.startPolling())
onUnmounted(() => store.stopPolling())
</script>

<template>
  <div class="space-y-7">
    <PageHeader label="Downloads" title="下载队列" desc="任务会自动重试并校验音频完整性">
      <template #actions>
        <div class="flex flex-wrap items-center gap-4 text-xs text-zinc-500">
          <span>进行中 <b class="text-violet-300">{{ counts.active }}</b></span>
          <span>完成 <b class="text-emerald-300">{{ counts.done }}</b></span>
          <span>失败 <b class="text-rose-300">{{ store.totalFailed }}</b></span>
          <button
            v-if="store.totalFailed"
            :disabled="retryingAll"
            class="flex items-center gap-1.5 rounded-full border border-rose-400/20 bg-rose-500/10 px-3 py-1.5 font-medium text-rose-200 transition hover:border-rose-400/40 hover:bg-rose-500/15 disabled:opacity-50"
            @click="retryAllFailed"
          >
            <Loader2 v-if="retryingAll" :size="12" class="animate-spin" />
            <RotateCcw v-else :size="12" />
            {{ retryingAll ? '正在重试' : `重试全部失败（${store.totalFailed}）` }}
          </button>
          <button
            v-if="qishuiFailed"
            :disabled="repairing"
            class="flex items-center gap-1.5 rounded-full border border-cyan-400/25 bg-cyan-500/10 px-3 py-1.5 font-medium text-cyan-200 transition hover:border-cyan-400/50 hover:bg-cyan-500/20 disabled:opacity-50"
            title="按歌名+歌手自动匹配汽水新曲目并重新下载"
            @click="repairQishui"
          >
            <Loader2 v-if="repairing" :size="12" class="animate-spin" />
            <RotateCcw v-else :size="12" />
            自动修复汽水曲目（{{ qishuiFailed }}）
          </button>
          <button
            v-if="store.totalFailed"
            :disabled="clearing"
            class="flex items-center gap-1.5 rounded-full border border-white/10 bg-white/[0.04] px-3 py-1.5 font-medium text-zinc-300 transition hover:border-white/20 hover:text-white disabled:opacity-50"
            @click="clearFailed"
          >
            <Loader2 v-if="clearing" :size="12" class="animate-spin" />
            <Trash2 v-else :size="12" />
            清除失败记录
          </button>
          <button
            v-if="list.length"
            class="flex items-center gap-1.5 rounded-full border px-3 py-1.5 font-medium transition"
            :class="
              selecting
                ? 'k-chip-active'
                : 'border-white/10 bg-white/[0.04] text-zinc-300 hover:border-violet-400/40 hover:text-white'
            "
            @click="selecting ? exitSelecting() : (selecting = true)"
          >
            <CheckSquare :size="12" />
            {{ selecting ? '退出多选' : '多选' }}
          </button>
        </div>
      </template>
    </PageHeader>

    <!-- 多选操作栏 -->
    <div
      v-if="selecting"
      class="k-card rise sticky top-2 z-20 flex flex-wrap items-center gap-2 px-3.5 py-2.5"
    >
      <button
        class="flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium text-zinc-200 transition hover:bg-white/10"
        @click="toggleSelectAll"
      >
        <CheckSquare v-if="allSelected" :size="14" />
        <Square v-else :size="14" />
        {{ allSelected ? '取消全选' : '全选' }}
      </button>
      <button
        v-if="activeIdsInList.length"
        class="rounded-lg px-2.5 py-1.5 text-xs font-medium text-zinc-300 transition hover:bg-white/10 hover:text-white"
        @click="selectActiveOnly"
      >
        只选进行中（{{ activeIdsInList.length }}）
      </button>
      <span class="text-xs text-zinc-500">已选 <b class="text-violet-200">{{ selectedCount }}</b> 项</span>
      <div class="ml-auto flex flex-wrap items-center gap-2">
        <button
          :disabled="batchBusy || !selectedActiveCount"
          class="flex items-center gap-1.5 rounded-full border border-rose-400/30 bg-rose-500/15 px-3 py-1.5 text-xs font-medium text-rose-100 transition hover:border-rose-400/50 hover:bg-rose-500/25 disabled:opacity-40"
          :title="selectedActiveCount ? `取消选中的 ${selectedActiveCount} 个进行中任务` : '没有选中进行中的任务'"
          @click="batchCancel"
        >
          <Loader2 v-if="batchBusy" :size="12" class="animate-spin" />
          <Ban v-else :size="12" />
          停止下载{{ selectedActiveCount ? `（${selectedActiveCount}）` : '' }}
        </button>
        <button
          :disabled="batchBusy || !selectedRemovableCount"
          class="flex items-center gap-1.5 rounded-full border border-white/10 bg-white/[0.04] px-3 py-1.5 text-xs font-medium text-zinc-300 transition hover:border-white/25 hover:text-white disabled:opacity-40"
          :title="selectedRemovableCount ? `清除选中的 ${selectedRemovableCount} 条记录` : '没有选中可清除的记录'"
          @click="batchDelete"
        >
          <Trash2 :size="12" />
          清除记录{{ selectedRemovableCount ? `（${selectedRemovableCount}）` : '' }}
        </button>
      </div>
    </div>

    <div class="rise k-seg">
      <button
        v-for="f in filters"
        :key="f.key"
        class="k-seg-item"
        :class="filter === f.key ? 'k-seg-active' : ''"
        @click="filter = f.key"
      >
        {{ f.label }}
      </button>
    </div>

    <!-- 平台 / 音质 / 关键词 筛选 -->
    <div class="rise glass flex flex-wrap items-center gap-x-5 gap-y-2.5 rounded-2xl px-3.5 py-2.5">
      <div class="flex flex-wrap items-center gap-1.5">
        <span class="text-[11px] text-zinc-600">平台</span>
        <button
          class="rounded-full border px-2.5 py-1 text-[11px] transition"
          :class="providerFilter === 'all' ? 'k-chip-active' : 'border-white/[0.07] bg-white/[0.03] text-zinc-400 hover:text-zinc-200'"
          @click="providerFilter = 'all'"
        >
          全部
        </button>
        <button
          v-for="p in providerOptions"
          :key="p.id"
          class="rounded-full border px-2.5 py-1 text-[11px] transition"
          :class="providerFilter === p.id ? 'k-chip-active' : 'border-white/[0.07] bg-white/[0.03] text-zinc-400 hover:text-zinc-200'"
          @click="providerFilter = p.id"
        >
          {{ p.label }} <span class="text-[10px] opacity-60">{{ p.count }}</span>
        </button>
      </div>
      <div class="flex flex-wrap items-center gap-1.5">
        <span class="text-[11px] text-zinc-600">音质</span>
        <button
          class="rounded-full border px-2.5 py-1 text-[11px] transition"
          :class="qualityFilter === 'all' ? 'k-chip-active' : 'border-white/[0.07] bg-white/[0.03] text-zinc-400 hover:text-zinc-200'"
          @click="qualityFilter = 'all'"
        >
          全部
        </button>
        <button
          v-for="q in qualityOptions"
          :key="q.id"
          class="rounded-full border px-2.5 py-1 text-[11px] transition"
          :class="qualityFilter === q.id ? 'k-chip-active' : 'border-white/[0.07] bg-white/[0.03] text-zinc-400 hover:text-zinc-200'"
          @click="qualityFilter = q.id"
        >
          {{ q.label }} <span class="text-[10px] opacity-60">{{ q.count }}</span>
        </button>
      </div>
      <div class="ml-auto flex items-center gap-2">
        <input v-model="keyword" class="k-input !w-52 !py-1.5 !text-xs" placeholder="搜索歌名 / 歌手 / 专辑" />
        <button
          v-if="hasActiveFilter"
          class="rounded-full border border-white/10 px-2.5 py-1 text-[11px] text-zinc-400 transition hover:border-white/25 hover:text-white"
          @click="resetFilters"
        >
          清空筛选
        </button>
      </div>
    </div>

    <p v-if="store.tasks.length" class="px-1 text-[11px] text-zinc-600">共 {{ store.tasks.length }} 条 · 当前显示 {{ list.length }} 条</p>

    <div v-if="!list.length" class="rise glass flex flex-col items-center justify-center rounded-3xl py-20 text-center">
      <div class="grid h-14 w-14 place-items-center rounded-2xl border border-white/10 bg-white/[0.03] text-zinc-600">
        <Inbox :size="24" />
      </div>
      <p class="mt-4 text-sm text-zinc-400">{{ store.tasks.length === 0 ? '还没有下载任务' : '没有符合筛选条件的任务' }}</p>
      <RouterLink to="/search" class="mt-4 rounded-full border border-white/10 bg-white/[0.04] px-4 py-2 text-xs text-zinc-300 transition hover:border-violet-400/40">
        去搜索音乐
      </RouterLink>
    </div>

    <div v-else class="space-y-2.5">
      <article
        v-for="task in list"
        :id="`task-${task.id}`"
        :key="task.id"
        class="rise glass rounded-2xl p-3.5 transition hover:border-white/[0.12] sm:p-4"
        :class="[highlightId === task.id ? 'ring-1 ring-violet-400/60' : '', selecting && selected.has(task.id) ? 'border-violet-400/40 bg-violet-500/[0.06]' : '']"
        @click="selecting ? toggleSelect(task.id) : undefined"
      >
        <div class="flex items-center gap-3.5">
          <button
            v-if="selecting"
            class="grid h-8 w-8 shrink-0 place-items-center rounded-lg text-zinc-400 transition hover:bg-white/10 hover:text-white"
            :title="selected.has(task.id) ? '取消选择' : '选择'"
            @click="toggleSelect(task.id)"
          >
            <CheckSquare v-if="selected.has(task.id)" :size="16" class="text-violet-300" />
            <Square v-else :size="16" />
          </button>
          <div class="relative h-12 w-12 shrink-0 overflow-hidden rounded-xl bg-gradient-to-br from-zinc-800 to-zinc-900">
            <img v-if="task.cover" :src="task.cover" class="h-full w-full object-cover" alt="" loading="lazy" />
            <div v-else class="grid h-full w-full place-items-center text-zinc-600"><Music2 :size="17" /></div>
          </div>

          <div class="min-w-0 flex-1">
            <div class="flex items-center gap-2">
              <h3 class="truncate text-sm font-medium text-zinc-100">{{ task.title }}</h3>
              <span
                class="shrink-0 rounded-md px-1.5 py-0.5 text-[10px] font-semibold"
                :style="{ backgroundColor: providerBg(task.provider), color: providerColor(task.provider) }"
              >
                {{ providerShort(task.provider) }}
              </span>
              <span class="shrink-0 rounded-md bg-white/[0.06] px-1.5 py-0.5 text-[10px] text-zinc-400">
                {{ task.quality ? QUALITY_LABEL[task.quality as Quality] : '自动' }}
              </span>
            </div>
            <p class="mt-0.5 truncate text-[11px] text-zinc-500">
              {{ task.artists }}<span v-if="task.album"> · {{ task.album }}</span>
            </p>
          </div>

          <div class="hidden shrink-0 text-right sm:block">
            <span class="rounded-full px-2.5 py-1 text-[10px] font-medium" :class="STATUS_META[task.status]?.tone || 'text-zinc-400 bg-white/5'">
              {{ STATUS_META[task.status]?.label || task.status }}
            </span>
            <p class="mt-1 text-[10px] text-zinc-600">{{ timeAgo(task.updated_at) }}</p>
          </div>

          <div class="flex shrink-0 items-center gap-1">
            <button
              v-if="task.status === 'failed'"
              class="grid h-8 w-8 place-items-center rounded-lg text-zinc-500 transition hover:bg-white/5 hover:text-zinc-200"
              title="重试"
              @click.stop="retry(task.id)"
            >
              <RotateCcw :size="14" />
            </button>
            <button
              v-if="activeStatuses.includes(task.status)"
              class="grid h-8 w-8 place-items-center rounded-lg text-zinc-500 transition hover:bg-rose-500/10 hover:text-rose-300"
              title="取消"
              @click.stop="cancel(task.id)"
            >
              <X :size="14" />
            </button>
            <CheckCircle2 v-if="task.status === 'done'" :size="16" class="text-emerald-400/70" />
            <CircleSlash v-if="task.status === 'canceled'" :size="16" class="text-zinc-600" />
            <button
              v-if="!activeStatuses.includes(task.status)"
              class="grid h-8 w-8 place-items-center rounded-lg text-zinc-600 transition hover:bg-rose-500/10 hover:text-rose-300"
              title="清除这条记录"
              @click.stop="removeTask(task.id)"
            >
              <Trash2 :size="14" />
            </button>
          </div>
        </div>

        <div v-if="activeStatuses.includes(task.status)" class="mt-3 space-y-1.5">
          <div class="h-1.5 overflow-hidden rounded-full bg-white/[0.06]">
            <div
              class="h-full rounded-full bg-zinc-300 transition-all duration-500"
              :style="{ width: `${Math.max(3, task.progress)}%` }"
            />
          </div>
          <div class="flex justify-between text-[10px] text-zinc-600">
            <span class="flex items-center gap-1"><Loader2 :size="10" class="animate-spin" /> {{ task.progress }}%</span>
            <span>{{ task.total_bytes ? formatBytes(task.total_bytes) : '计算中' }}</span>
          </div>
        </div>

        <div v-else-if="task.status === 'done'" class="mt-2.5 flex items-center justify-between gap-3 border-t border-white/[0.05] pt-2.5">
          <p class="truncate font-mono text-[10px] text-zinc-600">{{ task.file_path }}</p>
          <span class="shrink-0 text-[10px] text-zinc-500">{{ formatBytes(task.received_bytes) }}</span>
        </div>

        <p v-else-if="task.error" class="mt-2.5 rounded-lg bg-rose-500/[0.07] px-2.5 py-2 text-[11px] leading-relaxed text-rose-300/90">
          {{ task.error }}
        </p>
      </article>
    </div>
  </div>
</template>
