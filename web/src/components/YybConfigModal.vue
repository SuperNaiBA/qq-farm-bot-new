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
const error = ref('')

const form = ref({
  url: '',
  token: '',
  enabled: false,
})

async function load() {
  loading.value = true
  error.value = ''
  try {
    const res = await api.get('/api/user/yyb-config')
    if (res.data?.ok && res.data.config) {
      form.value = {
        url: res.data.config.url || '',
        token: res.data.config.token || '',
        enabled: res.data.config.enabled === true,
      }
    }
  }
  catch (e: any) {
    error.value = String(e?.response?.data?.error || e?.message || '读取配置失败')
  }
  finally {
    loading.value = false
  }
}

async function save() {
  saving.value = true
  error.value = ''
  try {
    const res = await api.post('/api/user/yyb-config', {
      url: String(form.value.url || '').trim(),
      token: String(form.value.token || '').trim(),
      enabled: form.value.enabled === true,
    })
    if (res.data?.ok) {
      toast.success('应用宝配置已保存')
      emit('close')
    }
    else {
      error.value = res.data?.error || '保存失败'
    }
  }
  catch (e: any) {
    error.value = String(e?.response?.data?.error || e?.message || '保存失败')
  }
  finally {
    saving.value = false
  }
}

watch(() => props.show, (v) => { if (v) void load() })
</script>

<template>
  <NModal :show="show" @update:show="v => !v && emit('close')">
    <div class="mx-3 max-h-[90vh] w-[calc(100vw-1.5rem)] overflow-y-auto rounded-2xl bg-white p-4 shadow-xl dark:bg-gray-800 sm:w-auto sm:max-w-lg sm:p-5">
      <h3 class="mb-1 text-lg font-bold">应用宝配置</h3>
      <p class="mb-4 text-xs opacity-60">
        外部应用宝（YY-GO）服务地址与 Token，用于按 openid 一键取微信 Code。
      </p>
      <div v-if="error" class="mb-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-600 dark:bg-red-900/30 dark:text-red-400">
        {{ error }}
      </div>
      <div class="space-y-3">
        <BaseSwitch v-model="form.enabled" label="启用应用宝取码" />
        <BaseInput v-model="form.url" label="接口地址" placeholder="http://10.0.0.88:8000" />
        <BaseInput v-model="form.token" label="API Token" type="password" placeholder="api_token（可留空）" />
      </div>
      <div class="mt-4 flex justify-end gap-2">
        <BaseButton variant="outline" @click="emit('close')">
          取消
        </BaseButton>
        <BaseButton variant="primary" :loading="saving" @click="save">
          保存
        </BaseButton>
      </div>
    </div>
  </NModal>
</template>
