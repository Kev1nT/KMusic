import { defineStore } from 'pinia'

export type ThemeMode = 'dark' | 'light' | 'system'

const STORAGE_KEY = 'km_theme'

function systemPrefersLight() {
  if (typeof window === 'undefined' || !window.matchMedia) return false
  return window.matchMedia('(prefers-color-scheme: light)').matches
}

function readStored(): ThemeMode {
  if (typeof localStorage === 'undefined') return 'dark'
  const v = localStorage.getItem(STORAGE_KEY)
  return v === 'light' || v === 'system' || v === 'dark' ? v : 'dark'
}

export const useThemeStore = defineStore('theme', {
  state: () => ({
    mode: readStored() as ThemeMode,
  }),
  getters: {
    /** 当前是否处于浅色外观（system 模式跟随系统） */
    isLight(state): boolean {
      return state.mode === 'light' || (state.mode === 'system' && systemPrefersLight())
    },
  },
  actions: {
    /** 把当前外观写到 <html> 上，浅色由 html.light 的变量覆盖层接管 */
    apply() {
      if (typeof document === 'undefined') return
      const light = this.isLight
      const root = document.documentElement
      root.classList.toggle('light', light)
      root.classList.toggle('dark', !light)
      root.style.colorScheme = light ? 'light' : 'dark'
      document.querySelector('meta[name="theme-color"]')?.setAttribute('content', light ? '#f5f6f8' : '#07080b')
    },
    setMode(mode: ThemeMode) {
      this.mode = mode
      try {
        localStorage.setItem(STORAGE_KEY, mode)
      } catch {
        /* 隐私模式下忽略 */
      }
      this.apply()
    },
    /** 在 深色 / 浅色 之间切换（system 视为当前实际外观的反面） */
    toggle() {
      this.setMode(this.isLight ? 'dark' : 'light')
    },
  },
})
