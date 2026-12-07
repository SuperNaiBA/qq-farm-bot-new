/**
 * 应用宝（YYB）一键取码。
 *
 * 外部 yyb 服务里保存着已登录的小程序账号（openid），按 openid 换新 Code：
 *   POST {base}/wxapp/getCode
 *   body: { app_id, ref, openid, api_token? }
 *   成功: { code: 0, msg: "success", data: { openid, result: { code, errMsg } } }
 *
 * 与扫码取码的区别：这条链路不需要断网抓包，点一下就能拿到可用的 Code，
 * 微信/应用宝账号都适用。Code 仍然是一次性的，每次用前现取。
 *
 * 配置复用面板里的「应用宝配置」（store.getYYBConfig）：url 即服务地址、token 即 api_token。
 */
const axios = require('axios');

const DEFAULT_YYB_APP_ID = 'wx5306c5978fdb76e4';

function yybConfig() {
    try {
        const store = require('../models/store');
        const cfg = typeof store.getYYBConfig === 'function' ? store.getYYBConfig() : null;
        if (cfg) {
            return {
                apiBase: String(cfg.url || cfg.apiBase || '').trim().replace(/\/+$/, ''),
                apiToken: String(cfg.token || cfg.apiToken || '').trim(),
                appId: String(cfg.appId || DEFAULT_YYB_APP_ID).trim(),
            };
        }
    }
    catch {
        // store 尚未就绪
    }
    return {
        apiBase: String(process.env.YYB_API_URL || '').trim().replace(/\/+$/, ''),
        apiToken: String(process.env.YYB_API_KEY || '').trim(),
        appId: DEFAULT_YYB_APP_ID,
    };
}

/** 该账号能否用应用宝一键取码（有 openid 且配了应用宝地址） */
function canFetchWxCode(account) {
    if (!account || String(account.platform || '') !== 'wx')
        return false;
    const openid = String(account.uin || account.wxid || account.openid || '').trim();
    if (!openid)
        return false;
    return !!yybConfig().apiBase;
}

/** 按 openid 向外部应用宝服务换一个新 Code */
async function fetchWxCodeByOpenid(openid, options = {}) {
    const ref = String(openid || '').trim();
    if (!ref)
        return { ok: false, error: '缺少 openid' };

    const cfg = yybConfig();
    if (!cfg.apiBase)
        return { ok: false, error: '未配置应用宝接口地址（账号管理 → 应用宝配置）' };

    const payload = { app_id: cfg.appId, ref, openid: ref };
    if (cfg.apiToken)
        payload.api_token = cfg.apiToken;

    try {
        const resp = await axios.post(`${cfg.apiBase}/wxapp/getCode`, payload, {
            timeout: Number(options.timeout || 20000),
            validateStatus: () => true,
        });
        const data = resp.data;
        if (!data || Number(data.code) !== 0) {
            const message = (data && data.msg) || `HTTP ${resp.status}`;
            return { ok: false, error: `应用宝取码失败: ${message}`, raw: data };
        }
        const body = data.data && typeof data.data === 'object' ? data.data : {};
        const inner = body.result && typeof body.result === 'object' ? body.result : body;
        const code = String(inner.code || body.code || '').trim();
        if (!code)
            return { ok: false, error: '应用宝未返回 Code', raw: data };
        return { ok: true, code, openid: String(body.openid || ref), raw: data };
    }
    catch (e) {
        const message = e?.response?.data?.msg || e?.message || String(e);
        return { ok: false, error: `应用宝取码失败: ${message}` };
    }
}

module.exports = {
    DEFAULT_YYB_APP_ID,
    canFetchWxCode,
    yybConfig,
    fetchWxCodeByOpenid,
};
