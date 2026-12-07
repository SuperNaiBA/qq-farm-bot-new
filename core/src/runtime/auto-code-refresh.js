const { createScheduler } = require('../services/scheduler');
const wxLoginAdapter = require('../services/wx-login-adapter');
const kickGuard = require('../services/kick-guard');

// 掉线后的重登阶梯：先快后慢。前四次在 5 分钟内试完，
// 超过阶梯再退回用户配置的定时间隔，避免拿凭证猛砸服务器。
const RELOGIN_LADDER_MS = [10 * 1000, 30 * 1000, 90 * 1000, 300 * 1000];

function reloginDelayMs(attempt, intervalMinutes = 60) {
  const index = Math.max(0, (Number(attempt) || 1) - 1);
  if (index < RELOGIN_LADDER_MS.length) return RELOGIN_LADDER_MS[index];
  return Math.max(1, Number(intervalMinutes) || 60) * 60000;
}

function createAutoCodeRefreshService(deps) {
  const {
    store,
    getAccounts,
    addOrUpdateAccount,
    resolveWorkerControls,
    log,
    addAccountLog,
  } = deps;

  const scheduler = (deps.createScheduler || createScheduler)('auto_code_refresh');
  const recoveryState = new Map();
  const stopped = new Set();
  const generations = new Map();
  const reloginStreak = new Map();
  const inFlight = new Map();
  // 掉线重登用独立定时器（与 li 版一致）：调度器会被 stopAccount/场景切换清掉，
  // 重登这种「一次性、必须执行」的动作不适合挂在周期调度上。
  const reloginTimers = new Map();
  const MAX_DAILY_RECOVERIES = 8;
  const MAX_CONSECUTIVE_FAILURES = 3;

  function getRecoveryState(accountId) {
    const date = new Date().toISOString().slice(0, 10);
    const current = recoveryState.get(String(accountId));
    if (!current || current.date !== date) {
      const fresh = { date, attempts: 0, failures: 0 };
      recoveryState.set(String(accountId), fresh);
      return fresh;
    }
    return current;
  }

  function isRecoveryReason(reason) {
    return ['ws_400', 'kickout:', 'ws_reconnect_failed:', 'refresh_failed', 'session_closed:', 'offline']
      .some(prefix => String(reason || '').includes(prefix));
  }

  function getTaskName(accountId) {
    return `refresh_${  String(accountId || '')}`;
  }

  function getKeepaliveTaskName(accountId) {
    return `wx_keepalive_${String(accountId || '')}`;
  }

  function findAccount(accountId) {
    const data = getAccounts();
    const accounts = Array.isArray(data && data.accounts) ? data.accounts : [];
    return accounts.find(acc => String(acc.id) === String(accountId));
  }

  function normalizeConfig(accountId) {
    const cfg = store.getAutoCodeRefresh ? store.getAutoCodeRefresh(accountId) : null;
    return {
      enabled: cfg && cfg.enabled === true,
      intervalMinutes: Math.max(1, Math.min(1440, Number(cfg && cfg.intervalMinutes) || 60)),
    };
  }

  async function requestFarmCode(account) {
    const wxid = String(account && account.wxid || '').trim();
    if (!wxid) throw new Error('账号缺少 wxid，无法自动刷新 Code');

    if (!account.loginBuffer) throw new Error('账号缺少应用宝登录凭据，请重新扫码登录');
    if (account.refreshtoken) {
      const keepalive = await wxLoginAdapter.keepWxCredentialAlive(account);
      if (!keepalive.Success) throw new Error(keepalive.Message || '微信凭证续期失败');
    }
    const local = await wxLoginAdapter.getFarmCode(wxid, { accountId: account.id });
    if (local.Success && local.Data && local.Data.code) return String(local.Data.code);
    throw new Error(local.Message || '进程内获取 Code 失败');
  }

  function refreshAccountCode(accountId, reason = 'timer') {
    const key = String(accountId);
    if (inFlight.has(key)) return inFlight.get(key);
    const task = executeRefresh(accountId, reason).finally(() => {
      if (inFlight.get(key) === task) inFlight.delete(key);
    });
    inFlight.set(key, task);
    return task;
  }

  async function executeRefresh(accountId, reason) {
    const key = String(accountId);
    if (stopped.has(key)) return false;
    const generation = generations.get(key) || 0;
    const cancelled = () => stopped.has(key) || (generations.get(key) || 0) !== generation;
    const account = findAccount(accountId);
    if (!account) return false;

    if (account.platform !== 'wx') {
      addAccountLog('auto_code_refresh_skipped', 'QQ 账号没有可再生凭证，需要重新扫码登录',
        account.id, account.name, { reason });
      log('警告', `QQ 账号无法自动刷新 Code，请重新扫码: ${account.name}`, {
        accountId: String(account.id), accountName: account.name,
      });
      return false;
    }

    const recovery = isRecoveryReason(reason) ? getRecoveryState(accountId) : null;
    if (recovery && (recovery.attempts >= MAX_DAILY_RECOVERIES
      || recovery.failures >= MAX_CONSECUTIVE_FAILURES)) {
      addAccountLog('auto_relogin_blocked', '自动重登已熔断，请检查网络或重新扫码',
        account.id, account.name, { reason, ...recovery });
      return false;
    }
    if (recovery) recovery.attempts += 1;

    try {
      const code = await requestFarmCode(account);
      const latestAccount = findAccount(accountId);
      if (cancelled() || !latestAccount) return false;
      const nextAccount = { ...latestAccount, code };
      addOrUpdateAccount(nextAccount);

      const controls = typeof resolveWorkerControls === 'function' ? (resolveWorkerControls() || {}) : {};
      if (typeof controls.restartWorker === 'function') {
        await controls.restartWorker(nextAccount, { canStart: () => !cancelled() });
      }
      if (cancelled()) return false;

      addAccountLog('auto_code_refresh', `自动刷新 Code 成功，已重启账号: ${  account.name}`,
        account.id, account.name, { reason });
      log('系统', `自动刷新 Code 成功: ${  account.name}`, {
        accountId: String(account.id),
        accountName: account.name,
      });
      if (recovery) recovery.failures = 0;
      reloginStreak.delete(String(accountId));
      return true;
    } catch (err) {
      if (cancelled()) return false;
      if (recovery) recovery.failures += 1;
      addAccountLog('auto_code_refresh_failed', `自动刷新 Code 失败: ${  err.message}`,
        account.id, account.name, { reason });
      log('错误', `自动刷新 Code 失败: ${  account.name  } - ${  err.message}`, {
        accountId: String(account.id),
        accountName: account.name,
      });
      return false;
    }
  }

  function scheduleAccount(accountId) {
    stopped.delete(String(accountId));
    const cfg = normalizeConfig(accountId);
    const taskName = getTaskName(accountId);
    scheduler.clear(taskName);
    scheduler.clear(getKeepaliveTaskName(accountId));

    const account = findAccount(accountId);
    if (!account || account.platform !== 'wx') return;

    if (!String(account.wxid || '').trim()) {
      log('系统', '自动刷新 Code 未启动: 账号缺少 wxid', {
        accountId: String(accountId),
        accountName: account.name || '',
      });
      return;
    }

    if (account.loginBuffer && account.refreshtoken) {
      scheduler.setIntervalTask(getKeepaliveTaskName(accountId), 30 * 60000, async () => {
        const latest = findAccount(accountId);
        if (!latest) return;
        const result = await wxLoginAdapter.keepWxCredentialAlive(latest);
        if (!result.Success) {
          log('错误', `微信凭证保活失败: ${latest.name} - ${result.Message || '未知错误'}`, {
            accountId: String(accountId), accountName: latest.name,
          });
        }
      }, { preventOverlap: true });
    }

    if (!cfg.enabled) return;

    scheduler.setIntervalTask(taskName, cfg.intervalMinutes * 60000, () => {
      // 刚被其他终端顶号时先让路：刷完重启只会再被顶一次，白白耗掉一次凭证
      if (kickGuard.isRecentlyKicked(accountId)) {
        const latest = findAccount(accountId);
        log('系统', `跳过本轮自动刷新：账号 ${latest ? latest.name : accountId} 刚被其他终端顶号，先让路`, {
          accountId: String(accountId),
          accountName: latest ? latest.name : '',
        });
        return;
      }
      refreshAccountCode(accountId, 'timer');
    }, { preventOverlap: true });

    log('系统', `自动刷新 Code 已启用: ${  account.name  }，间隔 ${  cfg.intervalMinutes  } 分钟`, {
      accountId: String(accountId),
      accountName: account.name,
    });
  }

  function rescheduleAll() {
    scheduler.clearAll();
    const data = getAccounts();
    const accounts = Array.isArray(data && data.accounts) ? data.accounts : [];
    for (const account of accounts) {
      if (!stopped.has(String(account.id))) scheduleAccount(account.id);
    }
  }

  function cancelRelogin(accountId) {
    const key = String(accountId);
    generations.set(key, (generations.get(key) || 0) + 1);
    reloginStreak.delete(key);
    scheduler.clear(`relogin_${key}`);
    const timer = reloginTimers.get(key);
    if (timer) { clearTimeout(timer); reloginTimers.delete(key); }
  }

  function stopAccount(accountId) {
    const key = String(accountId);
    stopped.add(key);
    cancelRelogin(accountId);
    scheduler.clear(getTaskName(accountId));
    scheduler.clear(getKeepaliveTaskName(accountId));
    scheduler.clear(`relogin_${String(accountId || '')}`);
  }

  /** QQ 账号自动重连：萌卡取新 Code 后重启 Worker（与微信的凭证刷新等价） */
  async function reloginQq(accountId, reason) {
    const key = String(accountId);
    if (stopped.has(key)) return;
    const account = findAccount(accountId);
    if (!account) return;
    const controls = typeof resolveWorkerControls === 'function' ? (resolveWorkerControls() || {}) : {};
    try {
      const qqCode = require('../services/qq-code');
      let uin = String(account.uin || account.qq || '').trim();
      if (!uin) {
        const mengkaCfg = (store.getMengkaConfig && store.getMengkaConfig()) || {};
        uin = String(mengkaCfg.selfId || '').trim();
        if (uin) addOrUpdateAccount({ id: account.id, uin, qq: uin });
      }
      if (uin && qqCode.isMengkaProvider()) {
        const result = await qqCode.requestQqMiniappCode(uin);
        if (result && result.code) {
          addOrUpdateAccount({ id: account.id, code: result.code });
          account.code = result.code;
        }
      }
    }
    catch (e) {
      addAccountLog('auto_relogin_code_failed',
        `账号 ${account.name} 自动重连取码失败：${e && e.message ? e.message : e}`,
        accountId, account.name, { reason });
    }
    const latest = findAccount(accountId) || account;
    const recovery = getRecoveryState(accountId);
    try {
      if (typeof controls.restartWorker === 'function') controls.restartWorker(latest);
      else if (typeof controls.startWorker === 'function') controls.startWorker(latest);
      recovery.attempts += 1;
      log('系统', `账号 ${latest.name} 自动重连：已重新拉起 Worker`, {
        accountId: key, accountName: latest.name, reason,
      });
      addAccountLog('auto_reconnect', `账号 ${latest.name} 掉线后自动重连`, accountId, latest.name, { reason });
    }
    catch (e) {
      recovery.failures += 1;
      addAccountLog('auto_reconnect_failed',
        `账号 ${latest.name} 自动重连失败：${e && e.message ? e.message : e}`,
        accountId, latest.name, { reason });
    }
  }

  /** 微信账号没有 loginBuffer 时的重登：应用宝按 openid 现取 Code 再拉起 */
  async function reloginWxByYyb(accountId, reason) {
    const key = String(accountId);
    if (stopped.has(key)) return;
    const account = findAccount(accountId);
    if (!account) return;
    const controls = typeof resolveWorkerControls === 'function' ? (resolveWorkerControls() || {}) : {};
    try {
      const yyb = require('../services/yyb-code');
      const openid = String(account.uin || account.openid || account.wxid || '').trim();
      if (openid && yyb.yybConfig().apiBase) {
        const result = await yyb.fetchWxCodeByOpenid(openid);
        if (result.ok && result.code) {
          addOrUpdateAccount({ id: account.id, code: result.code });
          account.code = result.code;
        }
        else {
          addAccountLog('auto_relogin_code_failed',
            `账号 ${account.name} 应用宝取码失败：${result.error || '未知错误'}`,
            accountId, account.name, { reason });
        }
      }
    }
    catch (e) {
      addAccountLog('auto_relogin_code_failed',
        `账号 ${account.name} 应用宝取码异常：${e && e.message ? e.message : e}`,
        accountId, account.name, { reason });
    }
    const latest = findAccount(accountId) || account;
    const recovery = getRecoveryState(accountId);
    try {
      if (typeof controls.restartWorker === 'function') controls.restartWorker(latest);
      else if (typeof controls.startWorker === 'function') controls.startWorker(latest);
      recovery.attempts += 1;
      log('系统', `账号 ${latest.name} 自动重连：已重新拉起 Worker（应用宝取码）`, {
        accountId: key, accountName: latest.name, reason,
      });
      addAccountLog('auto_reconnect', `账号 ${latest.name} 掉线后自动重连（应用宝取码）`, accountId, latest.name, { reason });
    }
    catch (e) {
      recovery.failures += 1;
      addAccountLog('auto_reconnect_failed',
        `账号 ${latest.name} 自动重连失败：${e && e.message ? e.message : e}`,
        accountId, latest.name, { reason });
    }
  }

  function scheduleRelogin(accountId, reason = 'offline') {
    if (stopped.has(String(accountId))) {
      log('系统', `账号 ${accountId} 已被手动停止，跳过自动重登`, { accountId: String(accountId), reason });
      return false;
    }
    // 掉线重连是「恢复」而不是「定时刷新」，不受自动刷新 Code 开关限制，
    // 否则没开自动刷新的账号掉线后永远不会自己回来。
    const cfg = normalizeConfig(accountId);
    const account = findAccount(accountId);
    if (!account) {
      log('警告', `自动重登失败：找不到账号 ${accountId}`, { accountId: String(accountId), reason });
      return false;
    }
    // 微信需要免扫码凭证；QQ 走萌卡取码，不需要 loginBuffer
    // 微信账号：有 loginBuffer 走凭证续期；没有则用应用宝按 openid 现取 Code 重登

    const recovery = getRecoveryState(accountId);
    if (recovery.attempts >= MAX_DAILY_RECOVERIES
      || recovery.failures >= MAX_CONSECUTIVE_FAILURES) {
      addAccountLog('auto_relogin_blocked', '自动重登次数已达上限，请检查网络或重新扫码',
        account.id, account.name, { reason, ...recovery });
      return false;
    }
    const key = String(accountId);
    const previous = reloginTimers.get(key);
    if (previous) { clearTimeout(previous); reloginTimers.delete(key); }
    const attempt = (reloginStreak.get(key) || 0) + 1;
    reloginStreak.set(key, attempt);
    const delayMs = reloginDelayMs(attempt, cfg.intervalMinutes);
    const isWx = account.platform === 'wx';
    const hasWxCredential = isWx && !!String(account.loginBuffer || '').trim();
    const timer = setTimeout(() => {
      reloginTimers.delete(key);
      log('系统', `自动重登任务触发：${account.name}（${reason}）`, { accountId: key, accountName: account.name, reason });
      if (stopped.has(key)) {
        log('系统', `账号 ${account.name} 已被停止，放弃自动重登`, { accountId: key, reason });
        return;
      }
      const run = hasWxCredential
        ? Promise.resolve(refreshAccountCode(accountId, reason))
        : isWx
          ? reloginWxByYyb(accountId, reason)
          : reloginQq(accountId, reason);
      Promise.resolve(run).catch(() => null);
    }, delayMs);
    reloginTimers.set(key, timer);
    const human = delayMs >= 60000 ? `${Math.round(delayMs / 60000)} 分钟` : `${Math.round(delayMs / 1000)} 秒`;
    log('系统', `账号 ${account.name} 将在 ${human}后自动刷新凭证并重登（第 ${attempt} 次）`, {
      accountId: String(accountId), accountName: account.name, reason, attempt, delayMs,
    });
    return true;
  }

  return {
    refreshAccountCode,
    scheduleAccount,
    rescheduleAll,
    stopAccount,
    scheduleRelogin,
    reloginDelayMs,
  };
}

module.exports = { createAutoCodeRefreshService, reloginDelayMs };
