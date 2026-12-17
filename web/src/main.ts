import { createApp } from 'vue'
import { createPinia } from 'pinia'
import App from './App.vue'
import { router } from './router'
import { useThemeStore } from './stores/theme'
import './styles.css'

const app = createApp(App)
app.use(createPinia())
app.use(router)

// 在挂载前应用主题，避免浅色用户看到深色闪一下
useThemeStore().apply()

app.mount('#app')
