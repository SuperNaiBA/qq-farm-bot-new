/**
 * 萌卡取码配置路由（仅管理员）。
 * GET/POST /api/admin/mengka-config  面板读写
 * POST /api/proxy/mengka/test      取码自检（不回显 code）
 */
const { requestQqMiniappCode } = require('../services/qq-code');

function isAdminUser(user) {
    return !!user && (user.role === 'super_admin' || user.role === 'admin');
}

function registerAdminMengkaRoutes({ app, store }) {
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
}

module.exports = { registerAdminMengkaRoutes };
