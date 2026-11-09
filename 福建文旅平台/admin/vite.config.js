import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
const backend = process.env.TOURISM_API_PROXY || 'http://127.0.0.1:8081'
export default defineConfig({ plugins: [vue()], server: { proxy: { '/api': backend, '/actuator': backend } } })
