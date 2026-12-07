/**
 * 萌卡（mengka NT）直连取码配置。
 *
 * 面板可直接改，落盘 data/mengka-config.json，环境变量作为默认值（只补空字段）。
 *
 *   base       萌卡 HTTP 插件地址
 *   token      插件 Token（Authorization: Bearer）
 *   protocolId 协议号，默认 1
 *   selfId     默认取的 QQ 号（账号自身 uin 优先）
 */
const { getDataFile } = require('../config/runtime-paths');
const { readJsonFile, writeJsonFileAtomic } = require('../services/json-db');

const MENKKA_CONFIG_FILE = getDataFile('mengka-config.json');

function envFallback() {
    return {
        enabled: String(process.env.QQ_CODE_PROVIDER || '').toLowerCase() === 'mengka',
        base: String(process.env.MENKKA_BASE || process.env.MENGKA_BASE || 'http://127.0.0.1:7880').trim().replace(/\/+$/, ''),
        token: String(process.env.MENKKA_TOKEN || process.env.MENGKA_TOKEN || '').trim(),
        protocolId: Number(process.env.MENKKA_PROTOCOL_ID || process.env.MENKKA_PROTOCOL_ID || 1),
        selfId: String(process.env.MENKKA_SELF_ID || process.env.MENKKA_SELF_ID || '').trim(),
    };
}

function readStored() {
    try {
        return readJsonFile(MENKKA_CONFIG_FILE);
    }
    catch {
        return null;
    }
}

/** 面板配置优先，缺字段用环境变量补全（不写盘） */
function getMengkaConfig() {
    const env = envFallback();
    const stored = readStored();
    if (!stored || typeof stored !== 'object') return env;
    return {
        enabled: stored.enabled !== undefined ? stored.enabled !== false : env.enabled,
        base: String(stored.base || env.base || '').trim().replace(/\/+$/, ''),
        token: String(stored.token || env.token || '').trim(),
        protocolId: Number(stored.protocolId) > 0 ? Number(stored.protocolId) : env.protocolId,
        selfId: String(stored.selfId || env.selfId || '').trim(),
    };
}

function setMengkaConfig(patch) {
    const storedRaw = readStored() || {};
    // 表单保存常带 token: ''（用户没重输密码框），直接落盘会把已存 Token 抹掉，
    // 导致取码从「能用」变「未启用」。空 Token 视为「未改动」，保留已存值。
    const patchObj = (patch && typeof patch === 'object') ? patch : {};
    if (String(patchObj.token || '').trim() === '' && String(storedRaw.token || '').trim() !== '') {
        patchObj.token = storedRaw.token;
    }
    const next = {
        enabled: patchObj.enabled !== undefined ? patchObj.enabled !== false : getMengkaConfig().enabled,
        base: String(patchObj.base !== undefined ? patchObj.base : getMengkaConfig().base || '').trim().replace(/\/+$/, ''),
        token: String(patchObj.token !== undefined ? patchObj.token : getMengkaConfig().token || '').trim(),
        protocolId: Number(patchObj.protocolId) > 0 ? Number(patchObj.protocolId) : getMengkaConfig().protocolId,
        selfId: String(patchObj.selfId !== undefined ? patchObj.selfId : getMengkaConfig().selfId || '').trim(),
    };
    writeJsonFileAtomic(MENKKA_CONFIG_FILE, next);
    return next;
}

/** 是否走萌卡直连（启用且有 Token） */
function isMengkaEnabled() {
    const config = getMengkaConfig();
    return !!config.enabled && !!config.token;
}

module.exports = {
    MENKKA_CONFIG_FILE,
    getMengkaConfig,
    setMengkaConfig,
    isMengkaEnabled,
};
