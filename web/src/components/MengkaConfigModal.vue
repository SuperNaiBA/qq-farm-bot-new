<script setup lang="ts">
import { NModal } from 'naive-ui/es/modal'
import { ref, watch } from 'vue'
import api from '@/api'
import BaseButton from '@/components/ui/BaseButton.vue'
import BaseInput from '@/components/ui/BaseInput.vue'
import BaseSwitch from '@/components/ui/BaseSwitch.vue'
import { useToastStore } from '@/stores/toast'

const toast = useToastStore()

const props = defineProps<{ show: boolean }>()
const emit = defineEmits(['close'])

const loading = ref(false)
const saving = ref(false)
const testing = ref(false)
const error = ref('')
const testResult = ref('')

const form = ref({
  enabled: false,
  base: 'http://127.0.0.1:7880',
  token: '',
  protocolId: 1,
  selfId: '',
})

function apiError(e: any, fallback: string) {
  return String(e?.response?.data?.error || e?.response?.data?.message || e?.message || fallback)
}

async function load() {
  loading.value = true
  error.value = ''
  try {
    const res = await api.get('/api/admin/mengka-config')
    if (res.data?.ok && res.data.data)
      form.value = { ...form.value, ...res.data.data }
  }
  catch (e: any) {
    error.value = apiError(e, '读取配置失败')
  }
  finally {
    loading.value = false
  }
}

async function save() {
  saving.value = true
  error.value = ''
  try {
    const res = await api.post('/api/admin/mengka-config', form.value)
    if (res.data?.ok) {
      form.value = { ...form.value, ...res.data.data }
      toast.success('萌卡配置已保存')
      emit('close')
    }
    else {
      error.value = res.data?.error || '保存失败'
    }
  }
  catch (e: any) {
    error.value = apiError(e, '保存失败')
  }
  finally {
    saving.value = false
  }
}

async function testCode() {
  testing.value = true
  testResult.value = ''
  try {
    // 先保存再测，避免测的是旧配置
    await api.post('/api/admin/mengka-config', form.value)
    const res = await api.post('/api/proxy/mengka/test', { selfId: form.value.selfId })
    testResult.value = res.data?.ok
      ? `取码成功（${res.data.data?.source || 'mengka'}，code 长度 ${res.data.data?.codeLength}）`
      : `取码失败：${res.data?.error || '未知错误'}`
  }
  catch (e: any) {
    testResult.value = `取码失败：${apiError(e, '请求失败')}`
  }
  finally {
    testing.value = false
  }
}

watch(() => props.show, (v) => { if (v) void load() })
</script>

<template>
  <NModal :show="show" @update:show="v => !v && emit('close')">
    <div class="mengka-modal mx-3 max-h-[90vh] w-[calc(100vw-1.5rem)] overflow-y-auto rounded-2xl bg-white p-4 shadow-xl dark:bg-gray-800 sm:w-auto sm:max-w-lg sm:p-5">
      <h3 class="mb-4 text-lg font-bold">萌卡配置（QQ 取码来源）</h3>
      <div v-if="error" class="mb-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-600 dark:bg-red-900/30 dark:text-red-400">
        {{ error }}
      </div>
      <div class="space-y-3">
        <BaseSwitch v-model="form.enabled" label="启用萌卡取码" />
        <BaseInput v-model="form.base" label="萌卡地址" placeholder="http://127.0.0.1:7880" />
        <BaseInput v-model="form.token" label="Token" type="password" placeholder="插件 Token" />
        <BaseInput v-model="form.protocolId" label="协议号" type="number" />
        <BaseInput v-model="form.selfId" label="默认 QQ 号（可选）" placeholder="824325312" />
      </div>
      <div class="mt-4 flex justify-end gap-2">
        <BaseButton variant="outline" :loading="testing" @click="testCode">
          测试取码
        </BaseButton>
        <BaseButton variant="primary" :loading="saving" @click="save">
          保存
        </BaseButton>
      </div>
      <p v-if="testResult" class="mt-3 rounded-lg bg-gray-50 px-3 py-2 text-sm dark:bg-gray-700/50">
        {{ testResult }}
      </p>
    </div>
  </NModal>
</template>
