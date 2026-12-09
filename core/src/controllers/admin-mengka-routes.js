/**
 * 萌卡取码配置路由（仅管理员）。
 * GET/POST /api/admin/mengka-config  面板读写
 * POST /api/proxy/mengka/test      取码自检（不回显 code）
 */
const { requestQqMiniappCode } = require('../services/qq-code');
const { fetchWxCodeByOpenid } = require('../services/yyb-code');

function isAdminUser(user) {
    return !!user && (user.role === 'super_admin' || user.role === 'admin');
}
/** 从萌卡框架拉取账号列表（get_bot_list） */
async function fetchMengkaBots() {
    const store = require('../models/store');
    const cfg = (store.getMengkaConfig && store.getMengkaConfig()) || {};
    if (!cfg.enabled || !cfg.token || !cfg.base) return { enabled: false, bots: [] };
    const resp = await fetch(`${String(cfg.base).replace(/\/+$/, '')}/api/get_bot_list`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cfg.token}` },
        body: '{}',
        signal: AbortSignal.timeout(8000),
    });
    const json = await resp.json().catch(() => null);
    const list = Array.isArray(json && json.data) ? json.data : [];
    return { enabled: true, bots: list };
}

function registerAdminMengkaRoutes({ app, store, provider }) {
    app.get('/api/admin/mengka-config', (req, res) => {
        if (!isAdminUser(req.currentUser)) {
            return res.status(403).json({ ok: false, error: '需要管理员权限' });
        }
        try {
            return res.json({ ok: true, data: store.getMengkaConfig() });
        }
        catch (e) {
            return res.status(500).json({ ok: false, error: e?.message || String(e) });
        }
    });

    app.post('/api/admin/mengka-config', (req, res) => {
        if (!isAdminUser(req.currentUser)) {
            return res.status(403).json({ ok: false, error: '需要管理员权限' });
        }
        try {
            const data = store.setMengkaConfig(req.body || {});
            return res.json({ ok: true, data });
        }
        catch (e) {
            return res.status(500).json({ ok: false, error: e?.message || String(e) });
        }
    });

    // 取码自检：真正按面板配置取一次 code（只回显成功/失败与长度，不回显 code）
    app.post('/api/proxy/mengka/test', async (req, res) => {
        if (!isAdminUser(req.currentUser)) {
            return res.status(403).json({ ok: false, error: '需要管理员权限' });
        }
        try {
            const selfId = String(req.body?.selfId || '').trim();
            const result = await requestQqMiniappCode(selfId, { force: true });
            return res.json({ ok: true, data: { source: result.source, codeLength: String(result.code || '').length } });
        }
        catch (e) {
            return res.status(500).json({ ok: false, error: e?.message || String(e) });
        }
    });

    // QQ 快速取码（面板「快速取码」按钮用）：按 QQ 号取一个 Code
    app.post('/api/proxy/qq-code', async (req, res) => {
        if (!isAdminUser(req.currentUser)) {
            return res.status(403).json({ ok: false, error: '需要管理员权限' });
        }
        try {
            const account = String(req.body?.account || '').trim();
            const result = await requestQqMiniappCode(account, { force: true });
            return res.json({ ok: true, data: { code: result.code, source: result.source } });
        }
        catch (e) {
            return res.status(500).json({ ok: false, error: e?.message || String(e) });
        }
    });

    // 外接来源里可取的账号（萌卡=面板 QQ 账号；应用宝=外部服务账号列表），带在线状态
    app.get('/api/external-accounts', async (req, res) => {
        if (!isAdminUser(req.currentUser)) {
            return res.status(403).json({ ok: false, error: '需要管理员权限' });
        }
        const mengkaCfg = (store.getMengkaConfig && store.getMengkaConfig()) || {};
        const yybCfg = (store.getYYBConfig && store.getYYBConfig()) || {};
        // 萌卡分组：直接列萌卡框架里的 QQ 账号（不是面板账号），并标注是否已导入农场
        let qqAccounts = [];
        try {
            const snap = (provider && provider.getAccounts && provider.getAccounts()) || store.getAccounts() || {};
            const botList = snap.accounts || [];
            const importedSet = new Set(botList.map(a => String(a.uin || a.qq || '')).filter(Boolean));
            const { bots } = await fetchMengkaBots();
            qqAccounts = bots.map(b => ({
                uin: String(b.self_id || ''),
                name: b.nickname || String(b.self_id || ''),
                online: b.online === true,
                connected: b.online === true,
                imported: importedSet.has(String(b.self_id || '')),
            }));
        }
        catch { /* 忽略 */ }

        let yybAccounts = [];
        let yybError = '';
        try {
            if (yybCfg.url) {
                const resp = await fetch(`${String(yybCfg.url).replace(/\/+$/, '')}/accounts`, {
                    signal: AbortSignal.timeout(5000),
                });
                const data = await resp.json();
                const list = Array.isArray(data && data.data) ? data.data : [];
                yybAccounts = list.map(x => ({
                    openid: String(x.openid || ''),
                    name: x.nickname || x.alias || String(x.openid || ''),
                    status: String(x.status || ''),
                    online: String(x.status || '') === 'alive',
                }));
            }
        }
        catch (e) {
            yybError = e?.message || String(e);
        }

        return res.json({
            ok: true,
            data: {
                mengka: { enabled: !!mengkaCfg.enabled && !!mengkaCfg.token, accounts: qqAccounts },
                yyb: { enabled: !!yybCfg.url, accounts: yybAccounts, error: yybError },
            },
        });
    });

    // 从萌卡同步账号：把萌卡在线的 QQ 账号导入农场（已存在的跳过），可选顺带启动
    app.post('/api/mengka/sync-accounts', async (req, res) => {
        if (!isAdminUser(req.currentUser)) {
            return res.status(403).json({ ok: false, error: '需要管理员权限' });
        }
        try {
            const { enabled, bots } = await fetchMengkaBots();
            if (!enabled) return res.status(400).json({ ok: false, error: '萌卡未启用或未配置' });
            const snap = store.getAccounts() || {};
            const existing = Array.isArray(snap.accounts) ? snap.accounts : [];
            const existingUins = new Set(existing.map(a => String(a.uin || a.qq || '')).filter(Boolean));
            const autoStart = req.body?.autoStart === true;
            const added = [];
            for (const b of bots) {
                const uin = String(b.self_id || '').trim();
                if (!uin || existingUins.has(uin)) continue;
                const name = String(b.nickname || '').trim() || `QQ-${uin}`;
                // 归属到当前管理员，避免重启后因无主被清
                const ownerName = String((req.currentUser && (req.currentUser.username || req.currentUser.name)) || '').trim();
                store.addOrUpdateAccount({ name, platform: 'qq', uin, qq: uin, username: ownerName });
                existingUins.add(uin);
                added.push({ uin, name, online: b.online === true });
            }
            // 可选：导入后自动拉起（后台，不阻塞响应）
            if (autoStart && added.length && provider && typeof provider.getAccounts === 'function') {
                const after = (store.getAccounts() || {}).accounts || [];
                for (const a of added) {
                    const acc = after.find(x => String(x.uin || x.qq) === a.uin);
                    if (acc && typeof provider.startAccount === 'function') {
                        Promise.resolve(provider.startAccount(acc.id)).catch(() => {});
                    }
                }
            }
            return res.json({ ok: true, data: { total: bots.length, added: added.length, addedList: added } });
        }
        catch (e) {
            return res.status(500).json({ ok: false, error: e?.message || String(e) });
        }
    });

    // 应用宝一键取码：外部 yyb 服务里已登录的小程序账号，按 openid 直接换新 Code
    app.post('/api/proxy/yyb-code', async (req, res) => {
        if (!req.currentUser) {
            return res.status(401).json({ ok: false, error: '未登录' });
        }
        const openid = String(req.body?.openid || req.body?.ref || '').trim();
        if (!openid) {
            return res.status(400).json({ ok: false, error: '缺少 openid' });
        }
        try {
            const result = await fetchWxCodeByOpenid(openid);
            if (!result.ok) {
                return res.status(400).json({ ok: false, error: result.error, raw: result.raw || null });
            }
            return res.json({ ok: true, data: { code: result.code, openid: result.openid } });
        }
        catch (e) {
            return res.status(500).json({ ok: false, error: e?.message || String(e) });
        }
    });
}

module.exports = { registerAdminMengkaRoutes };
