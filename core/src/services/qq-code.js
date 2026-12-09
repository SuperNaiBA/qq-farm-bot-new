/**
 * QQ 取码：只支持萌卡 NT 直连。
 *
 *   POST {base}/api/get_qq_classic_farm_code
 *   Authorization: Bearer <token>
 *   body: { self_id, protocol_id }
 *
 * 配置来自面板（data/mengka-config.json），环境变量 MENKKA_* 只作为默认值。
 * 微信 Code 是一次性的，只能由扫码 / 登录拦截取得；本模块只服务 QQ。
 */
const DEFAULT_QQ_MINIAPP_APPID = '1112386029';
const DEFAULT_MENGKA_BASE = 'http://127.0.0.1:7880';

function mengkaSettings() {
    try {
        const store = require('../models/store');
        if (typeof store.getMengkaConfig === 'function') return store.getMengkaConfig();
    }
    catch {
        // store 尚未就绪时退回环境变量
    }
    return {
        enabled: String(process.env.QQ_CODE_PROVIDER || '').toLowerCase() === 'mengka',
        base: String(process.env.MENKKA_BASE || process.env.MENGKA_BASE || DEFAULT_MENGKA_BASE).replace(/\/+$/, ''),
        token: String(process.env.MENKKA_TOKEN || process.env.MENGKA_TOKEN || '').trim(),
        protocolId: Number(process.env.MENKKA_PROTOCOL_ID || process.env.MENKKA_PROTOCOL_ID || 1),
        selfId: String(process.env.MENKKA_SELF_ID || process.env.MENKKA_SELF_ID || '').trim(),
    };
}

function isMengkaProvider() {
    const settings = mengkaSettings();
    return !!settings.enabled && !!settings.token;
}

function resolveSelfId(account) {
    const settings = mengkaSettings();
    // 优先用账号自身的 QQ 号；只有账号没填时才回退到全局默认 selfId。
    // （之前是 selfId 优先，导致所有号都取到全局那个号的码，全登成同一个账号互踢。）
    const raw = account || settings.selfId;
    const num = Number(raw);
    if (!Number.isFinite(num) || num < 10000) throw new Error('萌卡取码缺少有效的 self_id（QQ 号）');
    return num;
}

/** 直接向萌卡取一个 QQ 经典农场 Code */
async function requestQqMiniappCode(accountOrId, options = {}) {
    const settings = mengkaSettings();
    if (!settings.enabled || !settings.token) {
        throw new Error('未启用萌卡取码：请在账号管理 → 取码来源里填好萌卡地址与 Token');
    }

    const account = String((options.account || accountOrId || '')).trim();
    if (!account) throw new Error('缺少 QQ 账号 ID');

    const selfId = resolveSelfId(account);
    const response = await fetch(`${settings.base}/api/get_qq_classic_farm_code`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${settings.token}` },
        body: JSON.stringify({ self_id: selfId, protocol_id: settings.protocolId }),
        signal: AbortSignal.timeout(Number(options.timeout || 30000)),
    });
    const text = await response.text();
    let data = {};
    try { data = text ? JSON.parse(text) : {}; }
    catch { data = { raw: text }; }

    if (!response.ok || !data || data.ok !== true) {
        const message = (data && (data.error || data.message)) || `HTTP ${response.status}`;
        const error = new Error(`萌卡取码失败: ${message}`);
        error.status = response.status;
        error.raw = data;
        throw error;
    }

    const code = String((data.data && data.data.code) || data.code || '');
    if (!code) throw new Error('萌卡未返回 code');

    return {
        ok: true,
        account: String(selfId),
        appid: String(options.appid || DEFAULT_QQ_MINIAPP_APPID),
        code,
        source: 'mengka',
        raw: data,
    };
}

/** 萌卡连通性：直接按 selfId 取一次码（只用于面板自检） */
async function checkMengkaHealth(selfId) {
    const settings = mengkaSettings();
    if (!settings.enabled || !settings.token) {
        return { ok: false, source: 'mengka', base: settings.base, error: '未启用或未填 Token' };
    }
    try {
        await requestQqMiniappCode(selfId || settings.selfId, { force: true });
        return { ok: true, source: 'mengka', base: settings.base, protocolId: settings.protocolId };
    }
    catch (e) {
        return { ok: false, source: 'mengka', base: settings.base, error: e?.message || String(e) };
    }
}

module.exports = {
    DEFAULT_QQ_MINIAPP_APPID,
    DEFAULT_MENGKA_BASE,
    mengkaSettings,
    isMengkaProvider,
    requestQqMiniappCode,
    checkMengkaHealth,
};
