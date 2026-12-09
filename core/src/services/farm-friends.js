/**
 * 启动前从萌卡 farm-code 插件预取「农场好友 GID 列表」。
 *
 * 背景：QQ 渠道登录后，游戏端 GetGameFriends 只能按已知 GID 拉，而 GID 目前
 * 只能从访客列表凑，好友列表因此残缺。这里在账号连接前调用萌卡的
 * get_farm_friends(self_id, protocol_id) 直接把农场好友 GID 灌进 known_friend_gids，
 * 让后续 GetGameFriends 有完整花名册可用。
 *
 * 约束（按需求）：
 * - 8 秒超时；失败/超时静默跳过，保留原有访客兜底，绝不阻塞启动。
 * - 失败后对该账号做 30 分钟冷却，避免每次启动都白等 8 秒。
 * - 仅当萌卡取码已启用（有 base + token）且能拿到 self_id 时执行。
 * - 当前 Mengka 3.2.1 上该接口会 20s 超时（插件侧问题），所以实际上会走冷却跳过；
 *   等插件修好后本模块自动生效，无需再改代码。
 */
const DEFAULT_TIMEOUT_MS = 8000;
const FAIL_COOLDOWN_MS = 30 * 60 * 1000;

/** accountId -> 冷却到期时间戳 */
const failCooldownUntil = new Map();

const DEFAULT_MENGKA_BASE = 'http://127.0.0.1:7880';

function mengkaSettings() {
    try {
        const store = require('../models/store');
        if (typeof store.getMengkaConfig === 'function') return store.getMengkaConfig();
    }
    catch {
        // store 未就绪时退回环境变量
    }
    return {
        enabled: String(process.env.QQ_CODE_PROVIDER || '').toLowerCase() === 'mengka',
        base: String(process.env.MENKKA_BASE || process.env.MENGKA_BASE || DEFAULT_MENGKA_BASE).replace(/\/+$/, ''),
        token: String(process.env.MENKKA_TOKEN || process.env.MENGKA_TOKEN || '').trim(),
        protocolId: Number(process.env.MENKKA_PROTOCOL_ID || process.env.MENGKA_PROTOCOL_ID || 1),
        selfId: String(process.env.MENKKA_SELF_ID || process.env.MENGKA_SELF_ID || '').trim(),
    };
}

/**
 * 从任意可能的回包形状里抽出 gid 列表。
 * 兼容：{ok,data:{friends:[{gid}]}} / {data:[{gid}]} / {friends:[...]} / {gids:[...]} / 纯数组。
 */
function extractGids(payload) {
    const out = new Set();
    const pushList = (arr) => {
        if (!Array.isArray(arr)) return;
        for (const item of arr) {
            const raw = (item && typeof item === 'object')
                ? (item.gid ?? item.friend_gid ?? item.friendGid ?? item.id)
                : item;
            const gid = Number.parseInt(raw, 10);
            if (Number.isFinite(gid) && gid > 0) out.add(gid);
        }
    };
    if (!payload || typeof payload !== 'object') return [];
    const d = payload.data !== undefined ? payload.data : payload;
    if (Array.isArray(d)) {
        pushList(d);
    }
    else if (d && typeof d === 'object') {
        pushList(d.friends);
        pushList(d.game_friends);
        pushList(d.list);
        pushList(d.gids);
        if (Array.isArray(d.data)) pushList(d.data);
    }
    return [...out];
}

/**
 * 预取并写入 known_friend_gids。返回新增/命中的 gid 数组；失败返回 []。
 * @param {{id:string, uin?:string, qq?:string, platform?:string}} account
 * @param {{timeoutMs?:number, log?:(tag:string,msg:string,extra?:any)=>void}} options
 */
async function fetchFarmFriendGids(account, options = {}) {
    const accountId = String((account && account.id) || '');
    if (!accountId) return [];
    // 只服务 QQ 账号
    if (String((account && account.platform) || '') === 'wx') return [];
    // 冷却期内直接跳过
    if (Date.now() < Number(failCooldownUntil.get(accountId) || 0)) return [];

    const cfg = mengkaSettings();
    if (!cfg.enabled || !cfg.token || !cfg.base) return [];

    let selfId = String((account && (account.uin || account.qq)) || '').trim();
    if (!selfId) selfId = String(cfg.selfId || '').trim();
    if (!selfId) return [];

    const protocolId = Number(cfg.protocolId) > 0 ? Number(cfg.protocolId) : 1;
    const timeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : DEFAULT_TIMEOUT_MS;
    const log = typeof options.log === 'function' ? options.log : () => {};

    try {
        const response = await fetch(`${String(cfg.base).replace(/\/+$/, '')}/api/get_farm_friends`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cfg.token}` },
            body: JSON.stringify({ self_id: Number(selfId) || selfId, protocol_id: protocolId }),
            signal: AbortSignal.timeout(timeoutMs),
        });
        const text = await response.text();
        let json = {};
        try { json = text ? JSON.parse(text) : {}; }
        catch { json = {}; }
        if (!response.ok || !json || json.ok !== true) {
            throw new Error((json && (json.error || json.message)) || `HTTP ${response.status}`);
        }
        const gids = extractGids(json);
        if (!gids.length) return [];

        const store = require('../models/store');
        const existing = (typeof store.getKnownFriendGids === 'function' ? store.getKnownFriendGids(accountId) : []) || [];
        const merged = [...new Set([...existing.map(Number), ...gids])].filter(n => Number.isFinite(n) && n > 0);
        store.setKnownFriendGids(accountId, merged);

        log('好友', `启动前从萌卡预取 ${gids.length} 个农场好友GID（合并后共 ${merged.length} 个）`, {
            module: 'friend', event: '萌卡预取好友GID', result: 'ok', accountId,
        });
        return gids;
    }
    catch (e) {
        failCooldownUntil.set(accountId, Date.now() + FAIL_COOLDOWN_MS);
        log('系统', `萌卡预取农场好友GID失败（${e && e.message ? e.message : e}），保留访客兜底，30 分钟内不再重试`, {
            module: 'friend', event: '萌卡预取好友GID', result: 'error', accountId,
        });
        return [];
    }
}

module.exports = {
    fetchFarmFriendGids,
    extractGids,
    DEFAULT_TIMEOUT_MS,
};
