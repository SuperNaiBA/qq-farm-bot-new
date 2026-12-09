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
 * 从回包里抽出好友字段。文档（get_farm_friends）返回 data 为数组，每项：
 *   { open_id, nickname, uin, avatar_url }  —— 注意：没有 gid！
 * 兼容各种可能的包裹形状与 gid 变体。
 */
function extractFriends(payload) {
    let list = [];
    if (!payload || typeof payload !== 'object') return [];
    const d = payload.data !== undefined ? payload.data : payload;
    if (Array.isArray(d)) list = d;
    else if (d && typeof d === 'object') {
        for (const key of ['friends', 'game_friends', 'list', 'data']) {
            if (Array.isArray(d[key])) { list = d[key]; break; }
        }
    }
    const out = [];
    for (const item of list) {
        if (!item || typeof item !== 'object') continue;
        const openId = String(item.open_id || item.openId || item.openid || '').trim().toUpperCase();
        const uin = Number.parseInt(item.uin ?? item.user_id ?? item.qq, 10);
        const gid = Number.parseInt(item.gid ?? item.friend_gid, 10);
        const name = String(item.nickname || item.name || item.nick || '').trim();
        if (!openId && !Number.isFinite(gid)) continue;
        out.push({
            openId: /^[0-9A-F]{8,64}$/.test(openId) ? openId : '',
            uin: Number.isFinite(uin) && uin > 0 ? uin : 0,
            gid: Number.isFinite(gid) && gid > 0 ? gid : 0,
            name,
        });
    }
    return out;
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
        const friends = extractFriends(json);
        if (!friends.length) return [];

        // 文档实测：返回只有 open_id/uin，没有 gid。农场拜访要 gid，所以：
        //  1) 有 gid 的直接写 known_friend_gids；
        //  2) 只有 open_id 的，攒进 friend-openids，等账号连上后由游戏端 SyncAll 换回 gid。
        const directGids = friends.map(f => f.gid).filter(g => Number.isFinite(g) && g > 0);
        const openIds = friends.filter(f => f.openId).map(f => ({ openId: f.openId, name: f.name }));
        let gidCount = 0;
        if (directGids.length) {
            const store = require('../models/store');
            const existing = (typeof store.getKnownFriendGids === 'function' ? store.getKnownFriendGids(accountId) : []) || [];
            const merged = [...new Set([...existing.map(Number), ...directGids])].filter(n => Number.isFinite(n) && n > 0);
            store.setKnownFriendGids(accountId, merged);
            gidCount = directGids.length;
        }
        if (openIds.length) {
            try { require('./friend-openids').rememberOpenIds(openIds); }
            catch { /* 攒 open_id 失败不影响主流程 */ }
        }
        log('好友', `启动前从萌卡预取农场好友：${friends.length} 个（直接gid ${gidCount}，open_id ${openIds.length} 交由SyncAll补GID）`, {
            module: 'friend', event: '萌卡预取好友', result: 'ok', accountId,
        });
        return friends;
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
    extractFriends,
    DEFAULT_TIMEOUT_MS,
};
