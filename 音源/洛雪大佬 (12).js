/**
 * @name 六音音源（Plus版）
 * @description 基于 LX 自定义音源模型，兼容六音 @netease / @tencent 头部槽位
 * @version v1.2.2
 * @author（融合怪）
 * @homepage https://github.com/Miao-moe/Lumen-Music-Source
 * @netease MUSIC_U=;
 * @tencent ts_last=y.qq.com/n/ryqq/album;
 * @tx_cookie null
 * @wy_cookie null
 * @hyw_key null
 * @canxiang_token null
 * @wanfeng_key null
 * @yunmge_token null
 * @apizero_key null
 * @migu_wen_key null
 */

(() => {
  const { EVENT_NAMES, on, send, request, utils } = globalThis.lx || {};
  if (!on || !send || !EVENT_NAMES) return;

  const COOLDOWN_MS = 10 * 60 * 1000;
  const REQUEST_BUDGET_MS = 7000;
  const SUPPORTED_SOURCES = ['wy', 'tx', 'kw', 'kg', 'mg'];
  const SUPPORTED_QUALITIES = {
    wy: ['128k', '320k', 'flac', 'flac24bit'],
    tx: ['128k', '320k', 'flac', 'flac24bit'],
    kw: ['128k', '320k', 'flac'],
    kg: ['128k', '320k', 'flac'],
    mg: ['128k', '320k', 'flac'],
  };

  const logs = [];
  const cooldownMap = new Map();

  const pushLog = (level, msg, extra) => {
    const entry = {
      time: new Date().toISOString(),
      level,
      msg,
      extra: extra ?? null,
    };
    logs.push(entry);
    if (logs.length > 200) logs.shift();
  };

  globalThis.__coconutLog = {
    last(n = 20) {
      return logs.slice(-Math.max(1, Number(n) || 20));
    },
    dump() {
      return logs.slice();
    },
    clear() {
      logs.length = 0;
    },
  };

  const getScriptText = () => {
    if (typeof globalThis.__LX_SCRIPT_SOURCE__ === 'string') {
      return globalThis.__LX_SCRIPT_SOURCE__;
    }
    return '';
  };

  const parseHeaderConfig = (scriptText) => {
    const cfg = {};
    const re = /\*\s*@([a-zA-Z0-9_]+)\s+([^\r\n]+)/g;
    let match;
    while ((match = re.exec(scriptText)) !== null) {
      const key = match[1].trim();
      const val = match[2].trim();
      cfg[key] = val === 'null' ? '' : val;
    }
    return cfg;
  };

  const extractCookieVal = (raw, key) => {
    if (!raw) return '';
    const m = new RegExp('(?:^|;\\s*)' + key + '=([^;]*)').exec(raw);
    return m ? m[1].trim() : '';
  };

  const buildRuntimeConfig = () => {
    const header = parseHeaderConfig(getScriptText());
    const legacyWy = extractCookieVal(header.netease || '', 'MUSIC_U');
    const legacyTx = header.tencent || '';

    const txCookie =
      header.tx_cookie ||
      (legacyTx && !legacyTx.startsWith('ts_last=y.qq.com/n/ryqq/album') ? legacyTx : '');
    const wyCookie = header.wy_cookie || (legacyWy ? `MUSIC_U=${legacyWy}` : '');

    return {
      txCookie,
      wyCookie,
      hasTxCookie: Boolean(txCookie),
      hasWyCookie: Boolean(wyCookie),
      keys: {
        hyw: header.hyw_key || '',
        canxiang: header.canxiang_token || '',
        wanfeng: header.wanfeng_key || '',
        yunmge: header.yunmge_token || '',
        apizero: header.apizero_key || '',
        miguWen: header.migu_wen_key || '',
      },
    };
  };

  const runtimeConfig = buildRuntimeConfig();

  const isCoolingDown = (source, quality) => {
    const key = `${source}:${quality}`;
    const until = cooldownMap.get(key) || 0;
    return Date.now() < until;
  };

  const markCooldown = (source, quality) => {
    cooldownMap.set(`${source}:${quality}`, Date.now() + COOLDOWN_MS);
  };

  const requestWithBudget = (url, options = {}) =>
    new Promise((resolve, reject) => {
      if (typeof request !== 'function') {
        reject(new Error('LX request API unavailable'));
        return;
      }
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        reject(new Error(`Request timeout after ${REQUEST_BUDGET_MS}ms`));
      }, REQUEST_BUDGET_MS);

      request(url, options, (err, resp) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (err) {
          reject(err);
          return;
        }
        resolve(resp);
      });
    });

  // 在此处接入可用后端；未配置或失效的槽位会自动跳过并走冷却/报错兜底
  const SOURCE_HANDLERS = {
    // async wy({ musicInfo, quality, config, requestWithBudget }) { return ''; },
    // async tx({ musicInfo, quality, config, requestWithBudget }) { return ''; },
  };

  const resolveMusicUrl = async ({ source, musicInfo, quality }) => {
    if (!SUPPORTED_SOURCES.includes(source)) {
      throw new Error(`Unsupported source: ${source}`);
    }
    const allowed = SUPPORTED_QUALITIES[source] || ['128k', '320k'];
    const targetQuality = allowed.includes(quality) ? quality : allowed[allowed.length - 1];

    if (isCoolingDown(source, targetQuality)) {
      throw new Error(`Source in cooldown: ${source}:${targetQuality}`);
    }

    const handler = SOURCE_HANDLERS[source];
    if (typeof handler !== 'function') {
      throw new Error(`No active handler configured for ${source}`);
    }

    try {
      const url = await handler({
        source,
        musicInfo,
        quality: targetQuality,
        config: runtimeConfig,
        requestWithBudget,
        utils,
      });
      if (!url || typeof url !== 'string') {
        throw new Error('Empty playback URL');
      }
      return url;
    } catch (err) {
      markCooldown(source, targetQuality);
      pushLog('error', 'musicUrl failed', {
        source,
        quality: targetQuality,
        songId: musicInfo?.songmid ?? musicInfo?.id ?? null,
        reason: err?.message || String(err),
      });
      throw err;
    }
  };

  on(EVENT_NAMES.request, ({ action, source, info }) => {
    if (action !== 'musicUrl') {
      return Promise.reject(new Error(`Unsupported action: ${action}`));
    }
    return resolveMusicUrl({
      source,
      musicInfo: info?.musicInfo,
      quality: info?.type,
    });
  });

  const sourceMap = {};
  for (const source of SUPPORTED_SOURCES) {
    sourceMap[source] = {
      name: source,
      type: 'music',
      actions: ['musicUrl'],
      qualitys: SUPPORTED_QUALITIES[source],
    };
  }

  send(EVENT_NAMES.inited, {
    openDevTools: false,
    sources: sourceMap,
  });
})();