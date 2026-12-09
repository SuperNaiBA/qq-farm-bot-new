import { useIntervalFn } from '@vueuse/core'
import { storeToRefs } from 'pinia'
import { computed, ref } from 'vue'
import { useRouter } from 'vue-router'
import api from '@/api'
import { useAccountStore } from '@/stores/account'
import { useUserStore } from '@/stores/user'

type AlertType = 'primary' | 'danger'

export function useAccountSettings(showAlert: (message: string, type?: AlertType) => void) {
  const router = useRouter()
  const accountStore = useAccountStore()
  const userStore = useUserStore()
  const { accounts, loading: accountsLoading, currentAccountId } = storeToRefs(accountStore)

  const showModal = ref(false)
  const pendingQuickCode = ref('')
  const pendingEditCode = ref('')
  const showDeleteConfirm = ref(false)
  const deleteLoading = ref(false)
  const editingAccount = ref<any>(null)
  const accountToDelete = ref<any>(null)
  const showClearStoppedConfirm = ref(false)
  const clearStoppedLoading = ref(false)
  const refreshWxCodesLoading = ref(false)

  const userIsAdmin = computed(() => userStore.isAdmin)
  const userIsSuperAdmin = computed(() => userStore.isSuperAdmin)
  const isAccountOpsDisabled = computed(() => !userStore.isAdmin && userStore.isExpired)
  const currentUserUsername = computed(() => String(userStore.username || '').trim())

  /** 账号是否归属当前登录用户（仅超级管理员视为全部归属，普通管理员不豁免）。其他人对非本人账号只读。 */
  function isAccountOwnedByCurrentUser(acc: any) {
    if (userIsSuperAdmin.value)
      return true
    const owner = String(acc?.owner || acc?.username || '').trim()
    return !!owner && owner === currentUserUsername.value
  }

  /** 当前用户自己添加的账号（账号列表对所有登录用户可见，额度只统计本人名下的） */
  const ownAccounts = computed(() => accounts.value.filter((acc: any) => {
    const owner = String(acc?.owner || acc?.username || '').trim()
    return !!owner && owner === currentUserUsername.value
  }))
  const quotaLimit = computed(() => {
    const limit = userStore.accountLimit
    if (limit === undefined || limit === null)
      return 1
    return limit
  })
  const isOverQuota = computed(() => {
    if (userStore.isAdmin)
      return false
    const limit = quotaLimit.value
    if (limit === -1)
      return false
    return ownAccounts.value.length >= limit
  })
  const isAddAccountDisabled = computed(() => isAccountOpsDisabled.value || isOverQuota.value)
  const addAccountDisabledReason = computed(() => {
    if (isAccountOpsDisabled.value)
      return '账号已到期，无法添加账号'
    if (isOverQuota.value)
      return '已超过配额，无法添加账号'
    return ''
  })

  // 一键清理只作用于当前用户可控制的账号（超管=全部，其他人=本人添加的）
  const stoppedAccounts = computed(() => accounts.value.filter((acc: any) => !acc.running && !acc.workerAlive && isAccountOwnedByCurrentUser(acc)))
  const stoppedAccountsCount = computed(() => stoppedAccounts.value.length)
  const currentAccountName = computed(() => {
    const acc = accounts.value.find((item: any) => item.id === currentAccountId.value)
    return acc ? (acc.name || acc.nick || acc.id) : null
  })

  useIntervalFn(() => {
    accountStore.fetchAccounts()
  }, 3000)

  async function fetchAccounts() {
    await accountStore.fetchAccounts()
  }

  function selectFirstAccountIfNeeded() {
    if (!currentAccountId.value && accounts.value.length > 0 && accounts.value[0]) {
      accountStore.selectAccount(String(accounts.value[0].id))
    }
  }

  function openSettings(account: any) {
    accountStore.selectAccount(account.id)
    router.push('/settings')
  }

  /** 快速取码：一键取 QQ Code，取到直接打开添加账号弹窗并预填 */
  async function quickFetchCode() {
    const qqAccount = accounts.value.find((a: any) => String(a.platform) === 'qq')
    const uin = String(qqAccount?.uin || qqAccount?.qq || '').trim()
    if (!uin) {
      showAlert('暂无可取码的 QQ 账号：请先添加一个 QQ 账号卡片', 'danger')
      return
    }
    try {
      const res = await api.post('/api/proxy/qq-code', { account: uin, force: true })
      const code = res.data?.data?.code || ''
      if (!res.data?.ok || !code) {
        showAlert(`取码失败：${String(res.data?.error || '未返回 Code')}`, 'danger')
        return
      }
      openAddModalWithCode(String(code))
    }
    catch (e: any) {
      showAlert(`取码失败：${String(e?.response?.data?.error || e?.message || '请求失败')}`, 'danger')
    }
  }

  function openAddModalWithCode(code: string) {
    pendingQuickCode.value = code
    openAddModal()
  }

  function openAddModal() {
    editingAccount.value = null
    showModal.value = true
  }

  /** 账号卡片「取码」：用萌卡给该 QQ 账号换新 Code，直接带进编辑弹窗 */
  async function fetchCodeFor(account: any) {
    const uin = String(account?.uin || account?.qq || '').trim()
    if (!uin) {
      showAlert('该账号缺少 QQ 号，无法取码', 'danger')
      return
    }
    try {
      const res = await api.post('/api/proxy/qq-code', { account: uin, force: true })
      const code = res.data?.data?.code || ''
      if (!res.data?.ok || !code) {
        showAlert(`取码失败：${String(res.data?.error || '未返回 Code')}`, 'danger')
        return
      }
      pendingEditCode.value = String(code)
      openEditModal(account)
    }
    catch (e: any) {
      showAlert(`取码失败：${String(e?.response?.data?.error || e?.message || '请求失败')}`, 'danger')
    }
  }

  function openEditModal(account: any) {
    editingAccount.value = { ...account }
    showModal.value = true
  }

  function handleDelete(account: any) {
    accountToDelete.value = account
    showDeleteConfirm.value = true
  }

  async function confirmDelete() {
    if (accountToDelete.value) {
      try {
        deleteLoading.value = true
        await accountStore.deleteAccount(accountToDelete.value.id)
        accountToDelete.value = null
        showDeleteConfirm.value = false
      }
      finally {
        deleteLoading.value = false
      }
    }
  }

  async function toggleAccount(account: any) {
    if (account.running || account.workerAlive) {
      await accountStore.stopAccount(account.id)
    }
    else {
      await accountStore.startAccount(account.id)
    }
  }

  async function syncMengkaAccounts() {
    try {
      const res = await api.post('/api/mengka/sync-accounts', { autoStart: false })
      if (res.data?.ok) {
        const d = res.data.data || {}
        await accountStore.fetchAccounts()
        showAlert(d.added > 0 ? `已从萌卡导入 ${d.added} 个账号（共 ${d.total} 个）；如需运行请单独点启动，注意同一号别在手机上同时登录` : `萌卡 ${d.total} 个账号均已在农场中，无需导入`, 'primary')
      }
      else {
        showAlert(`同步失败：${res.data?.error || '未知错误'}`, 'danger')
      }
    }
    catch (e: any) {
      showAlert(`同步失败：${e?.response?.data?.error || e?.message || '请求失败'}`, 'danger')
    }
  }

  async function refreshWxCodesNow() {
    if (refreshWxCodesLoading.value)
      return

    refreshWxCodesLoading.value = true
    try {
      const result = await accountStore.refreshWxCodes()
      const data = result.data
      if (!result.ok) {
        if (data && data.total > 0) {
          showAlert(`微信 Code 刷新完成：成功 ${data.success} 个，失败 ${data.failed} 个`, 'danger')
        }
        else {
          showAlert(result.error || '没有可刷新的微信账号', 'danger')
        }
        return
      }

      const skippedText = data && data.skipped > 0 ? `，跳过 ${data.skipped} 个非微信账号` : ''
      showAlert(`微信 Code 刷新完成：成功 ${data?.success || 0} 个${skippedText}`, 'primary')
    }
    catch (error: any) {
      showAlert(error.response?.data?.error || error.message || '刷新微信 Code 失败', 'danger')
    }
    finally {
      refreshWxCodesLoading.value = false
    }
  }

  function clearPendingCodes() {
    pendingQuickCode.value = ''
    pendingEditCode.value = ''
  }

  function handleSaved() {
    accountStore.fetchAccounts()
  }

  function selectAccount(account: any) {
    if (!account || !account.id)
      return
    accountStore.selectAccount(String(account.id))
  }

  function openClearStoppedConfirm() {
    if (stoppedAccountsCount.value === 0) {
      showAlert('没有已停止的账号需要清理', 'primary')
      return
    }
    showClearStoppedConfirm.value = true
  }

  async function confirmClearStopped() {
    clearStoppedLoading.value = true
    try {
      const stoppedIds = stoppedAccounts.value.map((acc: any) => acc.id)
      let deletedCount = 0
      for (const id of stoppedIds) {
        try {
          await accountStore.deleteAccount(id)
          deletedCount++
        }
        catch (e) {
          console.error(`删除账号 ${id} 失败:`, e)
        }
      }
      showClearStoppedConfirm.value = false
      showAlert(`成功清理 ${deletedCount} 个已停止的账号`, 'primary')
      await accountStore.fetchAccounts()
    }
    finally {
      clearStoppedLoading.value = false
    }
  }

  return {
    accounts,
    accountsLoading,
    currentAccountId,
    currentAccountName,
    userIsAdmin,
    userIsSuperAdmin,
    currentUserUsername,
    isAccountOwnedByCurrentUser,
    showModal,
    showDeleteConfirm,
    deleteLoading,
    editingAccount,
    accountToDelete,
    showClearStoppedConfirm,
    clearStoppedLoading,
    refreshWxCodesLoading,
    stoppedAccountsCount,
    isAddAccountDisabled,
    addAccountDisabledReason,
    isAccountOpsDisabled,
    fetchAccounts,
    selectFirstAccountIfNeeded,
    openSettings,
    openAddModal,
    pendingQuickCode,
    pendingEditCode,
    clearPendingCodes,
    quickFetchCode,
    syncMengkaAccounts,
    fetchCodeFor,
    openEditModal,
    handleDelete,
    confirmDelete,
    toggleAccount,
    refreshWxCodesNow,
    handleSaved,
    selectAccount,
    openClearStoppedConfirm,
    confirmClearStopped,
  }
}
