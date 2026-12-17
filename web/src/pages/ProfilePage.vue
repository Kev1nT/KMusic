<script setup lang="ts">
import { onMounted, reactive, ref } from 'vue'
import { Camera, KeyRound, Loader2, LogOut, Save, UserRound } from 'lucide-vue-next'
import PageHeader from '@/components/PageHeader.vue'
import { api, type UserProfile } from '@/lib/api'
import { useAppStore } from '@/stores/app'
import { useAuthStore } from '@/stores/auth'
import { useToast } from '@/stores/toast'

const app = useAppStore()
const auth = useAuthStore()
const toast = useToast()

const form = reactive({ username: '', displayName: '', bio: '' })
const passwordForm = reactive({ oldPassword: '', newPassword: '', confirmPassword: '' })
const avatar = ref('')
const hasCustomPassword = ref(true)
const savingProfile = ref(false)
const savingPassword = ref(false)
const uploading = ref(false)
const fileInput = ref<HTMLInputElement | null>(null)

function apply(p: UserProfile) {
  form.username = p.username
  form.displayName = p.displayName
  form.bio = p.bio
  avatar.value = p.avatar
  hasCustomPassword.value = p.hasCustomPassword
}

async function refresh() {
  const p = await api<UserProfile>('/profile')
  apply(p)
  app.profile = p
}

onMounted(() => {
  refresh().catch((err) => toast.error(err instanceof Error ? err.message : '读取个人资料失败'))
})

async function saveProfile() {
  if (!form.username.trim()) return toast.error('登录账号不能为空')
  savingProfile.value = true
  try {
    const p = await api<UserProfile>('/profile', { method: 'PUT', body: JSON.stringify(form) })
    apply(p)
    app.profile = p
    toast.success('个人资料已保存')
  } catch (err) {
    toast.error(err instanceof Error ? err.message : '保存失败')
  } finally {
    savingProfile.value = false
  }
}

function pickAvatar() {
  fileInput.value?.click()
}

function fileToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(reader.error || new Error('图片读取失败'))
    reader.readAsDataURL(file)
  })
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error('图片解析失败'))
    img.src = src
  })
}

/** 把任意图片居中裁成 256x256 的 webp data URL，避免原图太大 */
async function squareAvatar(file: File): Promise<string> {
  const dataUrl = await fileToDataUrl(file)
  const img = await loadImage(dataUrl)
  const size = 256
  const canvas = document.createElement('canvas')
  canvas.width = size
  canvas.height = size
  const ctx = canvas.getContext('2d')!
  const side = Math.min(img.width, img.height)
  ctx.drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, size, size)
  return canvas.toDataURL('image/webp', 0.85)
}

async function saveAvatar(next: string) {
  const p = await api<UserProfile>('/profile', { method: 'PUT', body: JSON.stringify({ avatar: next }) })
  avatar.value = p.avatar
  app.profile = p
  return p
}

async function onAvatarFile(e: Event) {
  const input = e.target as HTMLInputElement
  const file = input.files?.[0]
  if (!file) return
  if (!file.type.startsWith('image/')) {
    toast.error('请选择图片文件（JPG / PNG / WebP）')
    input.value = ''
    return
  }
  if (file.size > 10 * 1024 * 1024) {
    toast.error('图片太大（最多 10MB）')
    input.value = ''
    return
  }
  uploading.value = true
  try {
    const data = await squareAvatar(file)
    await saveAvatar(data)
    toast.success('头像已更新')
  } catch (err) {
    toast.error(err instanceof Error ? err.message : '头像上传失败')
  } finally {
    uploading.value = false
    input.value = ''
  }
}

async function clearAvatar() {
  uploading.value = true
  try {
    await saveAvatar('')
    toast.success('已恢复默认头像')
  } catch (err) {
    toast.error(err instanceof Error ? err.message : '操作失败')
  } finally {
    uploading.value = false
  }
}

async function changePassword() {
  if (!passwordForm.oldPassword) return toast.error('请输入当前密码')
  if (passwordForm.newPassword.length < 6) return toast.error('新密码至少 6 位')
  if (passwordForm.newPassword !== passwordForm.confirmPassword) return toast.error('两次输入的新密码不一致')
  savingPassword.value = true
  try {
    await api<{ ok: boolean }>('/profile/password', {
      method: 'POST',
      body: JSON.stringify({
        oldPassword: passwordForm.oldPassword,
        newPassword: passwordForm.newPassword,
      }),
    })
    passwordForm.oldPassword = ''
    passwordForm.newPassword = ''
    passwordForm.confirmPassword = ''
    hasCustomPassword.value = true
    toast.success('密码已修改，下次登录请使用新密码')
  } catch (err) {
    toast.error(err instanceof Error ? err.message : '修改密码失败')
  } finally {
    savingPassword.value = false
  }
}
</script>

<template>
  <div class="space-y-5 pb-10">
    <PageHeader label="Profile" title="个人中心" desc="管理你的头像、昵称与登录账号密码" />

    <div class="grid gap-5 xl:grid-cols-[320px_1fr]">
      <section class="k-card rise flex flex-col items-center p-5 text-center">
        <div class="relative">
          <img v-if="avatar" :src="avatar" alt="头像" class="h-24 w-24 rounded-full object-cover ring-1 ring-white/15" />
          <div v-else class="grid h-24 w-24 place-items-center rounded-full bg-white/[0.06] text-zinc-500">
            <UserRound :size="38" />
          </div>
          <button
            class="absolute -bottom-1 -right-1 grid h-8 w-8 place-items-center rounded-full border border-white/15 bg-zinc-800 text-zinc-300 transition hover:text-white"
            title="更换头像"
            @click="pickAvatar"
          >
            <Loader2 v-if="uploading" :size="14" class="animate-spin" />
            <Camera v-else :size="14" />
          </button>
          <input ref="fileInput" type="file" accept="image/png,image/jpeg,image/webp,image/gif" class="hidden" @change="onAvatarFile" />
        </div>
        <p class="mt-3 text-base font-semibold">{{ form.displayName || form.username }}</p>
        <p class="mt-0.5 text-xs text-zinc-500">@{{ form.username }}</p>
        <div class="mt-4 flex gap-2">
          <button class="rounded-lg border border-white/10 bg-white/[0.04] px-3 py-1.5 text-[11px] text-zinc-300 transition hover:border-white/20 hover:text-white" @click="pickAvatar">更换头像</button>
          <button v-if="avatar" class="rounded-lg border border-white/10 bg-white/[0.04] px-3 py-1.5 text-[11px] text-zinc-400 transition hover:border-rose-400/30 hover:text-rose-300" @click="clearAvatar">清除</button>
        </div>
        <p class="mt-3 text-[11px] text-zinc-600">支持 JPG / PNG / WebP，自动居中裁成 256×256</p>
      </section>

      <div class="space-y-5">
        <section class="k-card rise p-5">
          <h2 class="flex items-center gap-2 text-sm font-semibold"><UserRound :size="16" class="text-violet-300" /> 基本资料</h2>
          <div class="mt-4 grid gap-3 sm:grid-cols-2">
            <label class="block text-[11px] text-zinc-500">昵称
              <input v-model="form.displayName" maxlength="40" class="mt-1 w-full rounded-xl border border-white/10 bg-black/40 px-3 py-2 text-xs text-zinc-200 outline-none focus:border-violet-400/40" placeholder="怎么称呼你" />
            </label>
            <label class="block text-[11px] text-zinc-500">登录账号
              <input v-model="form.username" maxlength="32" spellcheck="false" class="mt-1 w-full rounded-xl border border-white/10 bg-black/40 px-3 py-2 font-mono text-xs text-zinc-200 outline-none focus:border-violet-400/40" placeholder="admin" />
            </label>
          </div>
          <label class="mt-3 block text-[11px] text-zinc-500">个人简介
            <textarea v-model="form.bio" rows="3" maxlength="160" class="mt-1 w-full resize-none rounded-xl border border-white/10 bg-black/40 px-3 py-2 text-xs text-zinc-200 outline-none focus:border-violet-400/40" placeholder="写点什么介绍一下自己（可选）" />
          </label>
          <div class="mt-3 flex justify-end">
            <button :disabled="savingProfile" class="k-btn k-btn-primary flex items-center gap-2 rounded-lg px-4 py-2 text-xs disabled:opacity-50" @click="saveProfile">
              <Loader2 v-if="savingProfile" :size="14" class="animate-spin" />
              <Save v-else :size="14" />
              保存资料
            </button>
          </div>
        </section>

        <section class="k-card rise p-5">
          <h2 class="flex items-center gap-2 text-sm font-semibold"><KeyRound :size="16" class="text-amber-300" /> 修改密码</h2>
          <p class="mt-1 text-xs text-zinc-500">修改后下次登录请使用新密码（至少 6 位）</p>
          <p v-if="!hasCustomPassword" class="mt-3 rounded-xl border border-amber-400/20 bg-amber-400/[0.06] px-3 py-2 text-[11px] text-amber-200/90">
            当前仍在使用 ADMIN_PASSWORD 环境变量里的初始密码，建议立即修改。
          </p>
          <div class="mt-4 grid gap-3 sm:grid-cols-3">
            <label class="block text-[11px] text-zinc-500">当前密码
              <input v-model="passwordForm.oldPassword" type="password" autocomplete="current-password" class="mt-1 w-full rounded-xl border border-white/10 bg-black/40 px-3 py-2 text-xs text-zinc-200 outline-none focus:border-violet-400/40" />
            </label>
            <label class="block text-[11px] text-zinc-500">新密码
              <input v-model="passwordForm.newPassword" type="password" autocomplete="new-password" class="mt-1 w-full rounded-xl border border-white/10 bg-black/40 px-3 py-2 text-xs text-zinc-200 outline-none focus:border-violet-400/40" />
            </label>
            <label class="block text-[11px] text-zinc-500">确认新密码
              <input v-model="passwordForm.confirmPassword" type="password" autocomplete="new-password" class="mt-1 w-full rounded-xl border border-white/10 bg-black/40 px-3 py-2 text-xs text-zinc-200 outline-none focus:border-violet-400/40" />
            </label>
          </div>
          <div class="mt-3 flex justify-end">
            <button :disabled="savingPassword" class="k-btn k-btn-primary flex items-center gap-2 rounded-lg px-4 py-2 text-xs disabled:opacity-50" @click="changePassword">
              <Loader2 v-if="savingPassword" :size="14" class="animate-spin" />
              <KeyRound v-else :size="14" />
              修改密码
            </button>
          </div>
        </section>

        <section class="k-card rise p-5">
          <h2 class="text-sm font-semibold">登录状态</h2>
          <div class="mt-3 flex items-center justify-between gap-3">
            <p class="text-xs text-zinc-500">当前已登录为 <span class="font-mono text-zinc-300">{{ form.username }}</span>（管理员）</p>
            <button class="flex items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.04] px-3 py-1.5 text-[11px] text-zinc-300 transition hover:border-rose-400/30 hover:text-rose-300" @click="auth.logout()">
              <LogOut :size="13" /> 退出登录
            </button>
          </div>
        </section>
      </div>
    </div>
  </div>
</template>
