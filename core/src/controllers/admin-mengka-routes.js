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
        let qqAccounts = [];
        try {
            const snapshot = (provider && provider.getAccounts && provider.getAccounts()) || store.getAccounts() || {};
            const list = snapshot.accounts || [];
            qqAccounts = list
                .filter(a => String(a.platform || '') !== 'wx')
                .map(a => ({
                    uin: String(a.uin || a.qq || ''),
                    name: a.name || a.nick || String(a.uin || ''),
                    online: !!(a.running || a.workerAlive),
                    connected: a.online === true,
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
