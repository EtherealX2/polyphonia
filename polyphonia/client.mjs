/* Polyphonia · 汇声 — 为 Folia 打造的自定义音源壳插件：六平台（网易云/QQ/酷狗/酷我/咪咕/汽水）发现页 + 聚合搜索 + 播放联动。
 * 网易云/酷狗搜索与歌词委托宿主内置平台（folium.omni），QQ 优先使用原始匿名搜索，酷我/咪咕/汽水由 main 进程直连接口；
 * 播放链接统一经 rpc 交给 main 里的 LX 脚本解析，失败时可自动在其他已启用平台换源重试。 */

const L = (zh, en) => ({ 'zh-CN': zh, en });

const PLATFORMS = {
    wy: { host: 'netease', label: '网易云音乐', short: '网易云' },
    tx: { host: 'qq', label: 'QQ音乐', short: 'QQ' },
    kg: { host: 'kugou', label: '酷狗音乐', short: '酷狗' },
    kw: { host: null, label: '酷我音乐', short: '酷我' },
    mg: { host: null, label: '咪咕音乐', short: '咪咕' },
    qs: { host: null, label: '汽水音乐', short: '汽水' },
};
const SRC_ORDER = ['wy', 'tx', 'kg', 'kw', 'mg', 'qs'];
const PROVIDER_SOURCE = 'folium.polyphonia.lx';
const QUALITY_CHAIN = ['master', 'hires', 'atmos_plus', 'atmos', 'spatial', 'flac24bit', 'flac', '320k', '192k', '128k'];

const lrcTime = (seconds) => {
    const s = Math.max(0, Number(seconds) || 0);
    const mm = String(Math.floor(s / 60)).padStart(2, '0');
    const ss = String(Math.floor(s % 60)).padStart(2, '0');
    const xx = String(Math.round((s % 1) * 100)).padStart(2, '0');
    return `[${mm}:${ss}.${xx}]`;
};
const fmtDuration = (sec) => {
    const s = Math.max(0, Math.round(Number(sec) || 0));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};
const fmtCount = (n) => {
    const v = Number(n) || 0;
    if (v >= 100000000) return `${(v / 100000000).toFixed(1)}亿`;
    if (v >= 10000) return `${(v / 10000).toFixed(1)}万`;
    return String(v);
};
const normText = (s) => String(s || '').toLowerCase().replace(/[\s()（）\[\]【】{}'’"“”,.，!！?？·\-_/\\|&:：;；]/g, '');
const splitArtistNames = (value) => String(value || '')
    .split(/\s*、\s*|\s+\/\s+|\s+(?:&|×|\*)\s+|\s+(?:feat\.?|ft\.?)\s+/i)
    .map(s => s.trim()).filter(Boolean);
const dedupeKey = (title, artists) => `${normText(title)}|${(artists || []).map(a => normText(a)).sort().join(',')}`;
const tokenize = (q) => String(q || '').split(/[\s　]+/).map(t => t.trim()).filter(Boolean).slice(0, 6);
// 多关键词时按「命中词数 → 标题/歌手匹配强度」排序，支持「歌名 歌手」任意顺序
const songScore = (song, tokens) => {
    const title = normText(song.title);
    const artist = normText((song.artists || []).join(' '));
    const album = normText(song.album || '');
    let score = 0, matched = 0;
    for (const t of tokens) {
        const n = normText(t);
        if (!n) continue;
        if (title === n) { score += 4; matched++; }
        else if (title.includes(n)) { score += 2; matched++; }
        else if (artist === n) { score += 3; matched++; }
        else if (artist.includes(n)) { score += 2; matched++; }
        else if (album.includes(n)) { score += 0.5; }
    }
    return matched * 10 + score;
};

// 主题色可能是任意明度（dark 主题 primary 常为纯白），按钮文字按底色亮度取反色
const colorLum = (c) => {
    const s = String(c || '').trim();
    let r, g, b;
    let m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(s);
    if (m) {
        let h = m[1];
        if (h.length === 3) h = h.split('').map(x => x + x).join('');
        r = parseInt(h.slice(0, 2), 16); g = parseInt(h.slice(2, 4), 16); b = parseInt(h.slice(4, 6), 16);
    } else {
        m = /^rgba?\(([^)]+)\)$/i.exec(s);
        if (!m) return 0.5;
        const p = m[1].split(/[\s,/]+/).filter(Boolean).map(Number);
        [r, g, b] = p;
    }
    const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
};

export default function activate(folium) {
    if (!folium.sources) {
        folium.log.error('需要 Folium 2.0+（Folia 0.8.0+）');
        return;
    }

    const scriptOptionsOf = (list) => list.length
        ? list.map(s => ({ value: s.file, label: L(`${s.name}${s.version ? ` v${s.version}` : ''}`, s.name) }))
        : [{ value: '', label: L('未找到脚本（到「汇声管理」页或命令面板导入本地 .js）', 'No script found') }];

    const QUALITY_OPTIONS = [
        { value: '128k', label: '128k' },
        { value: '320k', label: '320k' },
        { value: 'flac', label: L('FLAC 无损', 'FLAC') },
        { value: 'flac24bit', label: 'FLAC 24bit' },
        { value: 'hires', label: 'Hi-Res' },
        { value: 'master', label: L('母带', 'Master') },
    ];
    const SETTING_DEFAULTS = {
        enabled: true, script: '',
        searchWy: true, searchTx: true, searchKg: true, searchKw: true, searchMg: true, searchQs: true,
        autoSwitch: true, originalPriority: true, quality: 'flac',
    };

    let scriptOptions = scriptOptionsOf([]);
    let settingValues = { ...SETTING_DEFAULTS };
    const settingCbs = new Set();
    const settings = {
        get: () => settingValues,
        set: (patch) => {
            settingValues = { ...settingValues, ...patch };
            void folium.rpc.call('settingsSet', patch).catch(e => folium.log.error(`保存设置失败：${e && e.message}`));
            for (const cb of [...settingCbs]) cb();
        },
        onChange: (cb) => { settingCbs.add(cb); return () => settingCbs.delete(cb); },
    };

    let status = null;
    let initDone = false;
    let sourceHandle = null;
    let uiRerender = null;

    // 「未选择脚本」是全新安装的预期状态，记 error 会被 Folium 2 当成界面出错弹红条
    const logScriptStatus = (s) => {
        if (!s || !s.error) return;
        if (s.error === '未选择脚本') folium.log.info(`脚本加载：${s.error}`);
        else folium.log.error(`脚本加载：${s.error}`);
    };
    const notifySourceChanged = () => {
        if (sourceHandle) {
            try { sourceHandle.changed(); } catch { /* 卸载中 */ }
        }
    };
    const onSettingsChange = () => {
        const values = settings.get();
        void (async () => {
            if (values.script !== (status && status.scriptFile)) {
                status = await folium.rpc.call('reload', { script: values.script }).catch(e => ({ error: String(e) }));
                logScriptStatus(status);
            }
            notifySourceChanged();
            if (uiRerender) uiRerender();
        })();
    };
    const disposeSettings = settings.onChange(onSettingsChange);

    const refreshScriptOptions = async () => {
        const list = await folium.rpc.call('listScripts').catch(() => []);
        scriptOptions = scriptOptionsOf(list);
        return list;
    };

    const hostToast = (msg) => { try { folium.ui.toast(msg); } catch { /* 旧宿主无 ui.toast */ } };

    // myId = `${lxSource}:${platformMediaId}`
    const songCache = new Map();   // myId → {key, hostSong|null, song, txMid}
    const metaCache = new Map();   // myId → 平台歌曲完整元数据（含平台专有字段）
    const searchSessions = new Map();

    const splitId = (id) => {
        const i = String(id).indexOf(':');
        return i > 0 ? { src: String(id).slice(0, i), hostId: String(id).slice(i + 1) } : null;
    };

    const enabledSrcs = () => {
        const v = settings.get();
        const on = SRC_ORDER.filter(s => v[`search${s[0].toUpperCase()}${s.slice(1)}`] !== false);
        return on.length ? on : [];
    };

    const toProviderSong = (src, hostSong) => {
        const id = `${src}:${hostSong.id}`;
        const details = folium.omni.describeSong(hostSong);
        const song = {
            id,
            title: hostSong.title,
            artists: splitArtistNames(hostSong.artist),
            ...(hostSong.album ? { album: hostSong.album } : {}),
            ...(details && details.coverUrl ? { coverUrl: details.coverUrl } : {}),
            ...(details && details.durationMs ? { durationMs: details.durationMs } : {}),
        };
        let txMid = null;
        if (src === 'tx' && details && details.pageUrl) {
            const m = /songDetail\/([A-Za-z0-9]+)/.exec(details.pageUrl);
            if (m) txMid = m[1];
        }
        songCache.set(id, { key: { source: hostSong.source, id: hostSong.id }, hostSong, song, txMid });
        return song;
    };

    const platformToProviderSong = (src, s) => {
        const id = `${src}:${s.id}`;
        const song = {
            id,
            title: s.name,
            artists: splitArtistNames(s.singer),
            ...(s.albumName ? { album: s.albumName } : {}),
            ...(s.picUrl ? { coverUrl: s.picUrl } : {}),
            ...(s.intervalSec ? { durationMs: s.intervalSec * 1000 } : {}),
        };
        metaCache.set(id, s);
        const host = PLATFORMS[src].host;
        songCache.set(id, { key: { source: host || src, id: s.id }, hostSong: null, song, txMid: (s.meta && s.meta.songmid) || null });
        return song;
    };

    const originalPriorityOn = () => settings.get().originalPriority !== false;
    const hardVariantRules = [
        { reason: 'cover', label: '翻唱/Cover', re: /(?:翻唱|翻版|高仿|covered\s+by|(?:^|[\s([（【{·\-_/])cover(?:版|版本)?(?:$|[\s)\]）】}]))/i },
        { reason: 'remix', label: 'DJ/Remix/变速', re: /(?:dj(?:版|版本|remix|mix|edit|抖音|热榜|串烧)|(?:^|[\s([（【{·\-_/])dj(?:$|[\s)\]）】}])|remix|bootleg|3d(?:环绕)?(?:版)?|环绕(?:版)?|串烧|变速|变调|降调|升调|加速版|慢速版)/i },
        { reason: 'instrumental', label: '伴奏/纯音乐', re: /(?:伴奏|纯音乐|无人声|instrumental|karaoke|阿卡贝拉|(?:^|[\s([（【{·\-_/])beat(?:版)?(?:$|[\s)\]）】}]))/i },
        { reason: 'ugc', label: 'UGC/改编', re: /(?:网友|网络歌手|改编|改词|二创|二次创作|鬼畜|恶搞|搞笑|整活|短视频|抖音热歌|快手热歌)/i },
        { reason: 'excerpt', label: '片段/铃声', re: /(?:手机铃声|铃声|片段|节选|副歌|高潮版|试听|preview|clip|snippet)/i },
    ];
    const filterReasonLabels = {
        cover: '翻唱/Cover', remix: 'DJ/Remix/变速', instrumental: '伴奏/纯音乐',
        ugc: 'UGC/改编', excerpt: '片段/铃声', artist: '歌手不匹配', thirdParty: '第三方翻唱',
    };
    const liveVariantRe = /(?:live|现场|演唱会|音乐节|晚会|跨年|春晚|cctv|音乐频道|不插电|unplugged)/i;
    const softVariantRe = /(?:single(?:\s+version)?|demo|acoustic|piano|guitar|女声版|男声版|日语版|英语版|粤语版|国语版|钢琴|吉他|重录|重制|remaster)/i;
    const officialVariantRe = /(?:原唱|原版|官方版|官方音频|录音室|studio|专辑版|album\s+version)/i;
    const songMeta = (song) => {
        const cached = metaCache.get(song.id) || {};
        return cached.meta || cached;
    };
    const songArtists = (song) => (song.artists || []).map(normText).filter(Boolean);
    const isTrustedOriginal = (song) => {
        const meta = songMeta(song);
        const version = Number(meta.qqVersion) || 0;
        if (version === 0 && meta.qqPayPlay === 1 && Number(meta.qqProtect) >= 8) return true;
        if (Number(meta.mgCopyright) === 1 || Number(meta.mgCopyrightType) === 1) return true;
        return Number(meta.kwOriginalSongType) === 1;
    };
    const variantInfo = (song, tokens = [], originalHints = null) => {
        if (!originalPriorityOn()) return { excluded: false, kind: 'original', label: '' };
        const title = String(song.title || '');
        const album = String(song.album || '');
        const meta = songMeta(song);
        const rawTitle = String(meta.kwSongName || '');
        const text = `${title} ${album} ${rawTitle}`;
        for (const rule of hardVariantRules) {
            if (rule.re.test(title) || rule.re.test(album) || rule.re.test(rawTitle)) return { excluded: true, kind: 'hard', reason: rule.reason, label: rule.label };
        }
        const qqVersion = Number(meta.qqVersion) || 0;
        if (qqVersion === 28) return { excluded: true, kind: 'hard', reason: 'remix', label: 'DJ/Remix/变速' };
        if (qqVersion === 35) return { excluded: true, kind: 'hard', reason: 'cover', label: '翻唱/Cover' };
        const artists = songArtists(song);
        if (tokens.length === 2) {
            const artistHit = tokens.some(t => artists.some(a => a.includes(normText(t))));
            const titleHit = tokens.some(t => normText(title).includes(normText(t)) || normText(album).includes(normText(t)));
            if (titleHit && !artistHit) return { excluded: true, kind: 'hard', reason: 'artist', label: '歌手不匹配' };
        }
        const hintedArtists = originalHints && originalHints.get(normText(title));
        if (hintedArtists && hintedArtists.size && artists.length && !artists.some(a => hintedArtists.has(a)) && !isTrustedOriginal(song)) {
            return { excluded: true, kind: 'hard', reason: 'thirdParty', label: '第三方翻唱' };
        }
        if (liveVariantRe.test(text)) return { excluded: false, kind: 'live', label: '现场版本' };
        if (softVariantRe.test(text)) return { excluded: false, kind: 'alternate', label: '改编/重录版本' };
        return { excluded: false, kind: 'original', label: '' };
    };
    const originalityScore = (song, tokens) => {
        if (!originalPriorityOn()) return 0;
        const meta = songMeta(song);
        const artists = songArtists(song);
        const text = `${song.title || ''} ${song.album || ''} ${meta.kwSongName || ''}`;
        let score = song.album ? 8 : -12;
        if (!artists.length) score -= 10;
        if (isTrustedOriginal(song)) score += 28;
        if (officialVariantRe.test(text)) score += 16;
        for (const token of tokens) {
            const n = normText(token);
            if (!n) continue;
            if (artists[0] === n) score += 40;
            else if (artists.includes(n)) score += 12;
            else if (artists.some(a => a.includes(n))) score += 24;
        }
        const version = Number(meta.qqVersion) || 0;
        if (version) score -= Math.min(60, 20 + version);
        if (meta.qqPayPlay != null) score += meta.qqPayPlay === 1 ? 12 : -28;
        if (meta.qqProtect != null) score += meta.qqProtect >= 8 ? 8 : -8;
        if (meta.qqName && meta.qqTitle && normText(meta.qqName) !== normText(meta.qqTitle)) score -= 4;
        if (liveVariantRe.test(text)) score -= 70;
        else if (softVariantRe.test(text)) score -= 35;
        return score;
    };

    const searchSource = async (src, query, limit, cursor) => {
        let resetCursor = false;
        if (src === 'tx' && originalPriorityOn()) {
            try {
                const page = Math.max(1, Number(cursor) || 1);
                const r = await folium.rpc.call('platformSearch', { source: 'tx', str: query, page, limit });
                if (!(r.songs || []).length) throw new Error('QQ匿名搜索暂无结果');
                return { items: r.songs.map(s => platformToProviderSong(src, s)), nextCursor: r.hasMore ? String(page + 1) : null };
            } catch { resetCursor = true; /* 匿名搜索不可用时从宿主首页重新回退 */ }
        }
        if (PLATFORMS[src].host) {
            const r = await folium.omni.searchSongs(query, { providerId: PLATFORMS[src].host, limit, ...(!resetCursor && cursor ? { cursor } : {}) });
            return { items: (r.items || []).filter(x => x.id != null).map(x => toProviderSong(src, x)), nextCursor: r.nextCursor || null };
        }
        const page = Math.max(1, Number(cursor) || 1);
        const r = await folium.rpc.call('platformSearch', { source: src, str: query, page, limit });
        return { items: (r.songs || []).map(s => platformToProviderSong(src, s)), nextCursor: r.hasMore ? String(page + 1) : null };
    };

    const resolveHostSong = async (parsed) => {
        const host = PLATFORMS[parsed.src] && PLATFORMS[parsed.src].host;
        if (!host) return null;
        const resolutions = await folium.omni.resolveSongs([{ source: host, id: parsed.hostId }]).catch(() => null);
        const r = resolutions && resolutions[0];
        return r && r.status === 'found' ? r.song : null;
    };

    const artistNamesOf = (artists) => (Array.isArray(artists) ? artists : [])
        .map(a => (typeof a === 'string' ? a : (a && a.name) || '')).filter(Boolean);
    const albumNameOf = (album) => (typeof album === 'string' ? album : (album && album.name) || '');

    const buildMusicInfo = async (parsed, providerSong) => {
        const cached = songCache.get(providerSong.id);
        const chart = metaCache.get(providerSong.id);
        const data = (providerSong && providerSong.data) || {};
        const durationMs = providerSong.durationMs || (cached && cached.song.durationMs) || 0;
        const base = chart ? {
            name: chart.name,
            singer: chart.singer,
            albumName: chart.albumName,
            albumId: chart.albumId || '',
            interval: chart.intervalSec || Math.round(durationMs / 1000),
            picUrl: chart.picUrl || '',
        } : {
            name: providerSong.title,
            singer: artistNamesOf(providerSong.artists).join(' / '),
            albumName: albumNameOf(providerSong.album),
            interval: Math.round(durationMs / 1000),
            albumId: data.albumId || '',
            picUrl: providerSong.coverUrl || '',
        };
        if (parsed.src === 'wy') {
            const numeric = Number(parsed.hostId);
            return { ...base, id: Number.isFinite(numeric) && String(numeric) === parsed.hostId ? numeric : parsed.hostId, songmid: parsed.hostId };
        }
        if (parsed.src === 'tx') {
            let mid = (chart && chart.meta && chart.meta.songmid) || data.songmid || (cached && cached.txMid) || (/^[A-Za-z0-9]{10,}$/.test(parsed.hostId) ? parsed.hostId : null);
            if (!mid) mid = await folium.rpc.call('txMid', { id: parsed.hostId }).catch(() => null);
            const strMediaMid = (chart && chart.meta && chart.meta.strMediaMid) || data.strMediaMid || mid || '';
            return { ...base, songmid: mid || parsed.hostId, strMediaMid, id: data.songId || parsed.hostId };
        }
        if (parsed.src === 'kg') {
            const m = (chart && chart.meta) || {};
            return {
                ...base,
                hash: parsed.hostId,
                album_audio_id: m.album_audio_id || data.album_audio_id || '',
                albumAudioId: m.album_audio_id || data.album_audio_id || '',
                mixsongid: m.audio_id || data.audio_id || '',
                songmid: m.audio_id || data.audio_id || '',
            };
        }
        if (parsed.src === 'kw') {
            return { ...base, id: parsed.hostId, songmid: parsed.hostId, hash: parsed.hostId };
        }
        if (parsed.src === 'mg') {
            const m = (chart && chart.meta) || {};
            return { ...base, id: parsed.hostId, songmid: parsed.hostId, copyrightId: m.copyrightId || data.copyrightId || '', meta: m };
        }
        if (parsed.src === 'qs') {
            return { ...base, id: parsed.hostId, songmid: parsed.hostId, interval: String(base.interval || '') };
        }
        return { ...base, id: parsed.hostId };
    };

    const FOLIA_QUALITY_MAP = { standard: '128k', high: '320k', ultra: 'flac', lossless: 'flac', hires: 'hires' };
    const pickQuality = (src, hostQuality) => {
        const wanted = String((hostQuality && FOLIA_QUALITY_MAP[hostQuality]) || settings.get().quality || 'flac');
        const supported = (status && status.sources && status.sources[src] && status.sources[src].qualitys) || [];
        const start = Math.max(0, QUALITY_CHAIN.indexOf(wanted));
        for (let i = start; i < QUALITY_CHAIN.length; i++) {
            if (!supported.length || supported.includes(QUALITY_CHAIN[i])) return QUALITY_CHAIN[i];
        }
        return supported[0] || '128k';
    };

    const requestUrl = async (src, providerSong, hostQuality) => {
        const parsed = splitId(providerSong.id);
        const url = await folium.rpc.call('musicUrl', {
            source: src,
            type: pickQuality(src, hostQuality),
            musicInfo: await buildMusicInfo(parsed, providerSong),
        });
        return url || null;
    };

    // 自动换源：在其他已启用平台按 标题+歌手 找同一首歌，原唱候选优先
    const baseTitleForSearch = (value) => String(value || '')
        .replace(/\s*[（(\[【{][^）)\]】}]*[）)\]】}]\s*$/g, '')
        .replace(/\s+(?:live|现场版?|dj版?|remix|cover)$/i, '').trim();
    const findAlternative = async (failedSrc, song) => {
        const title = song.title || (metaCache.get(song.id) || {}).name || '';
        const artists = artistNamesOf(song.artists);
        if (!title) return null;
        const searchTitle = baseTitleForSearch(title) || title;
        const q = `${searchTitle} ${artists[0] || ''}`.trim();
        const tokens = tokenize(q);
        const nt = normText(searchTitle);
        const na = artists.map(normText).filter(Boolean);
        let skipped = 0, sawAlternate = false;
        for (const src of enabledSrcs()) {
            if (src === failedSrc) continue;
            let candidates = [];
            try { candidates = (await searchSource(src, q, 8)).items; } catch { continue; }
            const scored = candidates.map(c => {
                const ct = normText(c.title);
                const titleHit = ct === nt || (nt.length >= 2 && (ct.includes(nt) || nt.includes(ct)));
                if (!titleHit) return null;
                const variant = variantInfo(c, tokens);
                if (variant.excluded) { skipped++; return null; }
                if (variant.kind !== 'original') sawAlternate = true;
                const ca = songArtists(c);
                const artistHit = na.length && ca.some(a => na.includes(a));
                const primaryHit = na.length && ca[0] && na.includes(ca[0]);
                return { c, variant, score: songScore(c, tokens) + originalityScore(c, tokens) + (primaryHit ? 10 : artistHit ? 3 : 0) };
            }).filter(Boolean).sort((a, b) => b.score - a.score);
            for (const { c, variant } of scored.slice(0, 3)) {
                try {
                    const url = await requestUrl(src, c);
                    if (url) {
                        const msg = variant.kind === 'original'
                            ? `播放失败，已自动换源到${PLATFORMS[src].short}${skipped ? `，跳过 ${skipped} 个翻唱/DJ/伴奏版本` : ''}`
                            : `未找到可播放原唱，已使用${variant.label}（${PLATFORMS[src].short}）`;
                        folium.log.info(`自动换源：${PLATFORMS[failedSrc].short} → ${PLATFORMS[src].short}「${title}」${skipped ? `；跳过 ${skipped} 个杂乱版本` : ''}`);
                        hostToast(msg);
                        return url;
                    }
                } catch { /* 尝试下一个候选 */ }
            }
        }
        if (skipped || sawAlternate) hostToast('自动换源未找到可播放原唱，已跳过翻唱、DJ、伴奏等杂乱版本');
        return null;
    };

    // ---- 多平台聚合搜索：每平台独立游标，结果按 标题+歌手 去重后合并 ----
    const mergedSearch = async (query, page) => {
        const srcs = enabledSrcs();
        const q = String(query || '').trim().slice(0, 200);
        if (!q || !srcs.length) return { items: [], hasMore: false, filteredCount: 0, demotedCount: 0, filterReasons: {} };
        const limit = Math.min(Math.max(1, page.limit || 30), 50);
        const offset = Math.max(0, page.offset || 0);
        const key = `${q}|${srcs.join(',')}|${originalPriorityOn() ? 'orig' : 'all'}`;
        const tokens = tokenize(q);
        let session = searchSessions.get(key);
        if (!session) {
            session = {
                items: [], seen: new Set(), counted: new Set(), stalled: 0,
                originalHints: new Map(), filteredCount: 0, demotedCount: 0, filterReasons: {},
                perSrc: Object.fromEntries(srcs.map(s => [s, { cursor: undefined, done: false }])),
            };
            searchSessions.set(key, session);
            if (searchSessions.size > 20) searchSessions.delete(searchSessions.keys().next().value);
        }
        while (session.items.length < offset + limit && srcs.some(s => !session.perSrc[s].done)) {
            const batches = await Promise.all(srcs.filter(s => !session.perSrc[s].done).map(async (s) => {
                const st = session.perSrc[s];
                try {
                    const r = await searchSource(s, q, limit, st.cursor);
                    st.cursor = r.nextCursor || undefined;
                    st.done = !r.nextCursor;
                    return r.items;
                } catch (e) {
                    folium.log.error(`搜索 ${PLATFORMS[s].label} 失败：${e && e.message}`);
                    st.done = true;
                    return [];
                }
            }));
            const batchItems = batches.flat();
            if (originalPriorityOn()) {
                for (const song of batchItems) {
                    const info = variantInfo(song, tokens);
                    if (info.excluded || info.kind !== 'original' || !isTrustedOriginal(song)) continue;
                    const titleKey = normText(song.title);
                    if (!session.originalHints.has(titleKey)) session.originalHints.set(titleKey, new Set());
                    const hint = session.originalHints.get(titleKey);
                    for (const artist of songArtists(song)) hint.add(artist);
                }
            }
            let added = 0;
            for (const song of batchItems) {
                const info = variantInfo(song, tokens, session.originalHints);
                if (!session.counted.has(song.id)) {
                    session.counted.add(song.id);
                    if (info.excluded) {
                        session.filteredCount++;
                        session.filterReasons[info.reason] = (session.filterReasons[info.reason] || 0) + 1;
                    } else if (info.kind !== 'original') session.demotedCount++;
                }
                if (info.excluded) continue;
                const dk = dedupeKey(song.title, song.artists);
                if (session.seen.has(dk)) continue;
                session.seen.add(dk);
                session.items.push(song);
                added++;
            }
            if (tokens.length) session.items.sort((a, b) => (songScore(b, tokens) + originalityScore(b, tokens)) - (songScore(a, tokens) + originalityScore(a, tokens)));
            session.stalled = added ? 0 : session.stalled + 1;
            if (session.stalled >= 3) {
                for (const s of srcs) session.perSrc[s].done = true;
                break;
            }
            if (srcs.every(s => session.perSrc[s].done)) break;
        }
        const items = session.items.slice(offset, offset + limit);
        const hasMore = session.items.length > offset + limit || srcs.some(s => !session.perSrc[s].done);
        return { items, hasMore, filteredCount: session.filteredCount, demotedCount: session.demotedCount, filterReasons: { ...session.filterReasons } };
    };

    // ---- Folium v2 音源数据转换与本地曲库/探索/电台/收藏能力 ----
    let listsGetter = null, listsSync = null;
    const readLists = async () => {
        if (listsGetter) {
            const cur = listsGetter();
            if (Array.isArray(cur) && cur.length) return cur;
        }
        const v = await folium.rpc.call('myLists').catch(() => []);
        return Array.isArray(v) ? v : [];
    };
    const refreshLists = async () => {
        const v = await folium.rpc.call('myLists').catch(() => []);
        const lists = Array.isArray(v) ? v : [];
        if (listsSync) listsSync(lists);
        return lists;
    };
    const shownTotalOf = (item) => Array.isArray(item.songs) ? (item.total || 0)
        : Math.max(0, (item.total || 0) - (item.removed || []).length) + (item.added || []).length;

    const toSourceSong = (providerSong) => {
        if (!providerSong || !providerSong.id) return null;
        const parsed = splitId(providerSong.id);
        const src = parsed ? parsed.src : 'wy';
        const meta = metaCache.get(providerSong.id);
        const cached = songCache.get(providerSong.id);
        const artists = artistNamesOf(providerSong.artists).map((name, idx) => ({
            id: `${src}:ar:${idx}:${name}`,
            name,
            ref: false,
        }));
        const albumName = albumNameOf(providerSong.album);
        const albumId = (meta && meta.albumId) || (providerSong.data && providerSong.data.albumId) || '';
        const album = albumName ? {
            id: albumId ? `${src}:a:${albumId}` : `${src}:a:name:${albumName}`,
            name: albumName,
            ref: Boolean(albumId),
            ...(providerSong.coverUrl ? { coverUrl: providerSong.coverUrl } : {}),
        } : undefined;
        const data = { src };
        if (albumId) data.albumId = String(albumId);
        const txMid = (meta && meta.meta && meta.meta.songmid) || (cached && cached.txMid) || (providerSong.data && providerSong.data.songmid);
        if (txMid) data.songmid = String(txMid);
        const strMediaMid = (meta && meta.meta && meta.meta.strMediaMid) || (providerSong.data && providerSong.data.strMediaMid);
        if (strMediaMid) data.strMediaMid = String(strMediaMid);
        if (meta && meta.meta && meta.meta.album_audio_id) data.album_audio_id = String(meta.meta.album_audio_id);
        if (meta && meta.meta && meta.meta.audio_id) data.audio_id = String(meta.meta.audio_id);
        if (meta && meta.meta && meta.meta.copyrightId) data.copyrightId = String(meta.meta.copyrightId);
        if (providerSong.data && providerSong.data.songId) data.songId = String(providerSong.data.songId);
        const lyricIds = {};
        if (parsed && PLATFORMS[parsed.src] && PLATFORMS[parsed.src].host) {
            lyricIds[PLATFORMS[parsed.src].host] = parsed.src === 'kg' ? String(parsed.hostId).toUpperCase() : String(parsed.hostId);
        }
        return {
            id: String(providerSong.id),
            title: String(providerSong.title || ''),
            artists,
            ...(album ? { album } : {}),
            ...(providerSong.durationMs ? { durationMs: providerSong.durationMs } : {}),
            ...(providerSong.coverUrl ? { coverUrl: providerSong.coverUrl } : {}),
            ...(Object.keys(lyricIds).length ? { lyricIds } : {}),
            data,
        };
    };

    const rawSongToSourceSong = (src, s) => toSourceSong(platformToProviderSong(src, s));

    const sourceSongToRaw = (songOrId) => {
        const id = typeof songOrId === 'string' ? songOrId : (songOrId && songOrId.id);
        if (!id) return null;
        const parsed = splitId(id);
        if (!parsed || !PLATFORMS[parsed.src]) return null;
        const cached = metaCache.get(id);
        if (cached) return { ...cached, source: parsed.src };
        const obj = typeof songOrId === 'object' && songOrId ? songOrId : (songCache.get(id) && songCache.get(id).song);
        return {
            id: parsed.hostId,
            name: (obj && obj.title) || parsed.hostId,
            singer: artistNamesOf(obj && obj.artists).join(' / '),
            picUrl: (obj && obj.coverUrl) || '',
            intervalSec: obj && obj.durationMs ? Math.round(obj.durationMs / 1000) : 0,
            albumName: albumNameOf(obj && obj.album),
            source: parsed.src,
        };
    };

    const HOST_TO_LX = { netease: 'wy', qq: 'tx', kugou: 'kg' };
    const collectionCache = new Map();
    const rememberCollection = (col) => {
        if (col && col.id) {
            collectionCache.set(col.id, col);
            if (collectionCache.size > 400) collectionCache.delete(collectionCache.keys().next().value);
        }
        return col;
    };

    const myEntryToCollection = (entry) => {
        const isAlbum = entry.kind === 'album';
        const firstPic = Array.isArray(entry.songs) && entry.songs[0] ? entry.songs[0].picUrl : '';
        return rememberCollection({
            id: `my:${entry.key}`,
            type: isAlbum ? 'album' : 'playlist',
            name: entry.name || entry.id,
            ...(entry.picUrl || firstPic ? { coverUrl: entry.picUrl || firstPic } : {}),
            trackCount: shownTotalOf(entry),
            isOwned: ['like', 'local', 'merged'].includes(entry.kind),
            isLiked: true,
            ...(entry.addedAt ? { updatedAt: entry.addedAt } : {}),
            data: { myKey: entry.key, kind: entry.kind, source: entry.source, rawId: entry.id },
        });
    };

    const resolveCollectionSongs = async (id) => {
        const sid = String(id || '');
        if (sid.startsWith('my:')) {
            const key = sid.slice(3);
            const lists = await readLists();
            const entry = lists.find(x => x.key === key);
            if (!entry) return { songs: [], collection: null };
            if (Array.isArray(entry.songs)) {
                const songs = entry.songs.map(s => rawSongToSourceSong(s.source || 'wy', s)).filter(Boolean);
                return { songs, collection: myEntryToCollection(entry) };
            }
            const r = await folium.rpc.call('discoverSongs', { source: entry.source, kind: entry.kind, id: entry.id }).catch(() => ({ songs: [] }));
            const rem = new Set(Array.isArray(entry.removed) ? entry.removed : []);
            const base = (r.songs || []).filter(s => !rem.has(`${entry.source}:${s.id}`));
            const have = new Set(base.map(s => `${entry.source}:${s.id}`));
            for (const s of Array.isArray(entry.added) ? entry.added : []) {
                const k = `${s.source}:${s.id}`;
                if (!have.has(k)) { have.add(k); base.push(s); }
            }
            const songs = base.map(s => rawSongToSourceSong(s.source || entry.source, s)).filter(Boolean);
            return { songs, collection: myEntryToCollection(entry) };
        }
        if (sid.startsWith('chart:')) {
            const rest = sid.slice(6);
            const idx = rest.indexOf(':');
            if (idx <= 0) return { songs: [], collection: null };
            const src = rest.slice(0, idx), boardId = rest.slice(idx + 1);
            const r = await folium.rpc.call('chartSongs', { source: src, boardId }).catch(() => ({ songs: [] }));
            const songs = (r.songs || []).map(s => rawSongToSourceSong(src, s)).filter(Boolean);
            return { songs, collection: collectionCache.get(sid) || null };
        }
        if (sid.startsWith('discover:')) {
            const parts = sid.split(':');
            if (parts.length < 4) return { songs: [], collection: null };
            const src = parts[1], kind = parts[2], rawId = parts.slice(3).join(':');
            const r = await folium.rpc.call('discoverSongs', { source: src, kind, id: rawId }).catch(() => ({ songs: [] }));
            const songs = (r.songs || []).map(s => rawSongToSourceSong(src, s)).filter(Boolean);
            const cached = collectionCache.get(sid);
            const col = cached ? { ...cached, trackCount: songs.length || cached.trackCount } : rememberCollection({
                id: sid,
                type: kind === 'album' ? 'album' : 'playlist',
                name: (r.info && r.info.name) || rawId,
                ...(r.info && r.info.picUrl ? { coverUrl: r.info.picUrl } : {}),
                ...(r.info && r.info.desc ? { description: r.info.desc } : {}),
                trackCount: songs.length,
                data: { source: src, kind, rawId },
            });
            return { songs, collection: col };
        }
        const mAlbum = /^([a-z]+):a:(.+)$/.exec(sid);
        if (mAlbum && PLATFORMS[mAlbum[1]] && !mAlbum[2].startsWith('name:')) {
            const src = mAlbum[1], rawId = mAlbum[2];
            const r = await folium.rpc.call('discoverSongs', { source: src, kind: 'album', id: rawId }).catch(() => ({ songs: [] }));
            const songs = (r.songs || []).map(s => rawSongToSourceSong(src, s)).filter(Boolean);
            const col = rememberCollection({
                id: sid,
                type: 'album',
                name: (r.info && r.info.name) || rawId,
                ...(r.info && r.info.picUrl ? { coverUrl: r.info.picUrl } : {}),
                ...(r.info && r.info.desc ? { description: r.info.desc } : {}),
                trackCount: songs.length,
                data: { source: src, kind: 'album', rawId },
            });
            return { songs, collection: col };
        }
        return { songs: [], collection: collectionCache.get(sid) || null };
    };

    const pageSlice = (all, limit, offset) => {
        const off = Math.max(0, Number(offset) || 0);
        const lim = Math.max(1, Number(limit) || 50);
        const items = all.slice(off, off + lim);
        return { items, total: all.length, hasMore: off + items.length < all.length, nextOffset: off + items.length };
    };

    let readyPromise = Promise.resolve();

    const getSongById = async (id) => {
        await readyPromise;
        const cached = songCache.get(id);
        if (cached) return toSourceSong(cached.song);
        const parsed = splitId(id);
        if (!parsed || !PLATFORMS[parsed.src]) return null;
        const hostSong = await resolveHostSong(parsed);
        if (hostSong) return toSourceSong(toProviderSong(parsed.src, hostSong));
        const lists = await readLists();
        for (const entry of lists) {
            const pool = [...(entry.songs || []), ...(entry.added || [])];
            const hit = pool.find(s => `${s.source || entry.source}:${s.id}` === id);
            if (hit) return rawSongToSourceSong(hit.source || parsed.src, hit);
        }
        return null;
    };

    const discoveryCache = new Map();
    const cachedDiscover = (cacheKey, ttlMs, loader) => {
        const hit = discoveryCache.get(cacheKey);
        if (hit && Date.now() - hit.at < ttlMs) return hit.promise;
        const promise = Promise.resolve().then(loader).catch(() => []);
        discoveryCache.set(cacheKey, { at: Date.now(), promise });
        return promise;
    };

    const albumArtistsOf = (src, item) => {
        const raw = (item && (item.singer || item.desc)) || '';
        const names = splitArtistNames(raw);
        return names.length ? names.map((n, i) => ({ id: `${src}:ar:${i}:${n}`, name: n, ref: false })) : undefined;
    };
    const albumPublishedAtOf = (item) => {
        const tag = String((item && item.tag) || '').trim();
        if (!/^\d{4}-\d{2}-\d{2}$/.test(tag)) return undefined;
        const ms = Date.parse(tag);
        return Number.isFinite(ms) ? ms : undefined;
    };

    const fetchPlatformAlbums = () => {
        const srcs = enabledSrcs();
        return cachedDiscover(`alb:${srcs.join(',')}`, 10 * 60 * 1000, async () => {
            const out = [], seen = new Set();
            const batches = await Promise.all(srcs.map(async (src) => {
                const r = await folium.rpc.call('discoverLists', { source: src, kind: 'album', cat: '', page: 1 }).catch(() => null);
                return ((r && r.items) || []).slice(0, 12).map(item => ({ src, item }));
            }));
            for (const { src, item } of batches.flat()) {
                const id = `discover:${src}:album:${item.id}`;
                if (seen.has(id)) continue;
                seen.add(id);
                const artists = albumArtistsOf(src, item);
                const publishedAt = albumPublishedAtOf(item);
                out.push(rememberCollection({
                    id,
                    type: 'album',
                    name: item.name || String(item.id),
                    ...(item.picUrl ? { coverUrl: item.picUrl } : {}),
                    ...(artists ? { artists } : {}),
                    ...(publishedAt ? { publishedAt } : {}),
                    ...(item.total ? { trackCount: Number(item.total) || undefined } : {}),
                    description: `${PLATFORMS[src].label} · 专辑`,
                    data: { source: src, kind: 'album', rawId: String(item.id) },
                }));
            }
            return out;
        });
    };

    const sourceDef = {
        id: 'lx',
        displayName: L('Polyphonia · 汇声', 'Polyphonia'),
        shortName: L('汇声', 'Polyphonia'),
        mark: { letter: '汇', color: '#4f8ef7' },
        getAvailability: () => {
            if (!initDone) return { configured: true };
            if (!settings.get().enabled) {
                return { configured: false, reason: 'not-configured', message: L('已在插件设置中停用汇声自定义源', 'Polyphonia custom source is disabled in settings') };
            }
            return { configured: true };
        },
        capabilities: {
            'search@1': {
                searchSongs: async (query, limit, offset) => {
                    await readyPromise;
                    const r = await mergedSearch(query, { limit, offset });
                    const items = (r.items || []).map(toSourceSong).filter(Boolean);
                    return { items, hasMore: Boolean(r.hasMore), nextOffset: Math.max(0, Number(offset) || 0) + items.length };
                },
                searchPlaylists: async (query, limit, offset) => {
                    await readyPromise;
                    const q = String(query || '').trim();
                    if (!q || !enabledSrcs().includes('qs')) return { items: [], hasMore: false, nextOffset: offset };
                    const page = Math.floor(Math.max(0, Number(offset) || 0) / Math.max(1, Number(limit) || 20)) + 1;
                    const r = await folium.rpc.call('discoverLists', { source: 'qs', kind: 'playlist', cat: q, page }).catch(() => null);
                    const items = ((r && r.items) || []).map(item => rememberCollection({
                        id: `discover:qs:playlist:${item.id}`,
                        type: 'playlist',
                        name: item.name || String(item.id),
                        ...(item.picUrl ? { coverUrl: item.picUrl } : {}),
                        ...(item.total ? { trackCount: Number(item.total) || undefined } : {}),
                        data: { source: 'qs', kind: 'playlist', rawId: String(item.id) },
                    }));
                    return { items, hasMore: Boolean(r && r.hasMore), nextOffset: Math.max(0, Number(offset) || 0) + items.length };
                },
            },
            'songs@1': {
                getSong: getSongById,
                getSongs: async (ids) => Promise.all((ids || []).map(getSongById)),
                get counterpartSources() {
                    const enabled = new Set(enabledSrcs());
                    const supported = (status && status.sources) || null;
                    return Object.keys(HOST_TO_LX).filter(hostId => {
                        const lx = HOST_TO_LX[hostId];
                        if (!enabled.has(lx)) return false;
                        if (supported && !supported[lx]) return false;
                        return true;
                    });
                },
                getCounterparts: async (foreignSongs) => {
                    await readyPromise;
                    const enabled = new Set(enabledSrcs());
                    const supported = (status && status.sources) || null;
                    return (foreignSongs || []).map(fs => {
                        const lx = HOST_TO_LX[fs.sourceId];
                        if (!lx || !enabled.has(lx)) return null;
                        if (supported && !supported[lx]) return null;
                        const rawId = lx === 'kg' ? String(fs.id || '').toLowerCase() : String(fs.id || '');
                        if (!rawId) return null;
                        const id = `${lx}:${rawId}`;
                        const artists = (fs.artists || []).map((name, idx) => ({ id: `${lx}:ar:${idx}:${name}`, name, ref: false }));
                        const data = { src: lx };
                        if (lx === 'tx') {
                            if (/^[A-Za-z0-9]{10,}$/.test(rawId)) data.songmid = rawId;
                            if (fs.publicId) data.songId = String(fs.publicId);
                        }
                        return {
                            id,
                            title: fs.title || '',
                            artists,
                            ...(fs.album ? { album: { id: `${lx}:a:name:${fs.album}`, name: fs.album, ref: false } } : {}),
                            ...(fs.durationMs ? { durationMs: fs.durationMs } : {}),
                            ...(fs.coverUrl ? { coverUrl: fs.coverUrl } : {}),
                            data,
                        };
                    });
                },
            },
            'playback.audio@1': {
                audioQualityLevels: ['standard', 'high', 'lossless', 'hires'],
                getAudioSource: async (song, quality) => {
                    await readyPromise;
                    if (!settings.get().enabled) {
                        throw folium.sources.error('unavailable', '汇声自定义源未启用');
                    }
                    if (!status || !status.ready) {
                        throw folium.sources.error('unavailable', '未导入自定义音源脚本，请通过命令面板或「汇声管理」页导入 .js 脚本');
                    }
                    const parsed = splitId(song.id);
                    if (!parsed || !PLATFORMS[parsed.src]) return null;
                    try {
                        const url = await requestUrl(parsed.src, song, quality);
                        if (url) return { url };
                    } catch (e) {
                        folium.log.error(`解析 ${PLATFORMS[parsed.src].short}「${song.title}」失败：${e && e.message}`);
                    }
                    if (settings.get().autoSwitch !== false) {
                        const alt = await findAlternative(parsed.src, song).catch(() => null);
                        if (alt) return { url: alt };
                    }
                    return null;
                },
            },
            'lyrics@1': {
                getLyrics: async (song) => {
                    await readyPromise;
                    const parsed = splitId(song.id);
                    if (!parsed || !PLATFORMS[parsed.src]) return null;
                    if (PLATFORMS[parsed.src].host) {
                        try {
                            let hostSong = (songCache.get(song.id) || {}).hostSong || null;
                            if (!hostSong) {
                                hostSong = await resolveHostSong(parsed);
                                if (hostSong) {
                                    const cached = songCache.get(song.id);
                                    if (cached) cached.hostSong = hostSong;
                                }
                            }
                            const lyrics = hostSong ? await folium.omni.getLyrics(hostSong).catch(() => null) : null;
                            if (lyrics) {
                                if (lyrics.isPureMusic) return { isPureMusic: true };
                                const lines = lyrics.lines || [];
                                if (lines.length) {
                                    const text = lines.map(l => `${lrcTime(l.startTime)}${l.fullText}`).join('\n');
                                    const translated = lines.filter(l => l.translation);
                                    const romanized = lines.filter(l => l.romanization);
                                    return {
                                        main: {
                                            format: 'lrc',
                                            text,
                                            ...(translated.length ? { translationText: translated.map(l => `${lrcTime(l.startTime)}${l.translation}`).join('\n') } : {}),
                                            ...(romanized.length ? { romanizationText: romanized.map(l => `${lrcTime(l.startTime)}${l.romanization}`).join('\n') } : {}),
                                        },
                                    };
                                }
                            }
                        } catch { /* 宿主音源未启用或查询失败时回退直连歌词接口 */ }
                    }
                    try {
                        const r = await folium.rpc.call('platformLyric', { source: parsed.src, musicInfo: await buildMusicInfo(parsed, song) });
                        if (r && r.lrc) {
                            return {
                                main: {
                                    format: 'lrc',
                                    text: r.lrc,
                                    ...(r.tlyric ? { translationText: r.tlyric } : {}),
                                    ...(r.romalrc ? { romanizationText: r.romalrc } : {}),
                                },
                                ...(r.yrc ? { wordByWord: { format: 'yrc', text: r.yrc } } : {}),
                            };
                        }
                    } catch { /* 无歌词 */ }
                    return null;
                },
            },
            'auth@1': {
                getLoginStatus: async () => {
                    await readyPromise;
                    if (!settings.get().enabled) return null;
                    const suffix = status && status.ready
                        ? (status.scriptName || status.scriptFile || '已就绪')
                        : '未导入脚本';
                    return {
                        id: 'polyphonia-local',
                        nickname: `汇声 · ${suffix}`,
                    };
                },
                logout: async () => {
                    hostToast('汇声使用本地虚拟会话，如需停用请前往「设置 → 音源」');
                },
            },
            'library@1': {
                getUserPlaylists: async (_userId, limit, offset) => {
                    await readyPromise;
                    await folium.rpc.call('ensureLikeList').catch(() => null);
                    const lists = await readLists();
                    const own = lists.filter(x => x.kind !== 'album');
                    own.sort((a, b) => (a.kind === 'like' ? -1 : b.kind === 'like' ? 1 : 0));
                    return pageSlice(own.map(myEntryToCollection), limit, offset);
                },
                getUserAlbums: async (_userId, limit, offset) => {
                    await readyPromise;
                    const [lists, platformAlbums] = await Promise.all([
                        readLists(),
                        fetchPlatformAlbums(),
                    ]);
                    const own = lists.filter(x => x.kind === 'album');
                    const ownKeys = new Set(own.map(x => `${x.source}:album:${x.id}`));
                    const merged = [
                        ...own.map(myEntryToCollection),
                        ...platformAlbums.filter(c => !ownKeys.has(`${c.data.source}:album:${c.data.rawId}`)),
                    ];
                    return pageSlice(merged, limit, offset);
                },
                getLikedSongIds: async () => {
                    await readyPromise;
                    const lists = await readLists();
                    const like = lists.find(x => x.kind === 'like');
                    const ids = (like && Array.isArray(like.songs) ? like.songs : []).map(s => `${s.source}:${s.id}`);
                    return { ids, whole: true };
                },
                getLikedSongCount: async () => {
                    await readyPromise;
                    const lists = await readLists();
                    const like = lists.find(x => x.kind === 'like');
                    return like && Array.isArray(like.songs) ? like.songs.length : 0;
                },
                areSongsLiked: async (ids) => {
                    await readyPromise;
                    const lists = await readLists();
                    const like = lists.find(x => x.kind === 'like');
                    const set = new Set((like && Array.isArray(like.songs) ? like.songs : []).map(s => `${s.source}:${s.id}`));
                    const out = {};
                    for (const id of ids || []) out[id] = set.has(String(id));
                    return out;
                },
            },
            'catalog@1': {
                canResolveSongCatalogRefs: (song) => Boolean(song && song.album && song.album.ref),
                resolveSongCatalogRefs: async (song) => song,
                getPlaylistTracks: async (id, limit, offset) => {
                    await readyPromise;
                    const { songs } = await resolveCollectionSongs(id);
                    return pageSlice(songs, limit, offset);
                },
                getPlaylistDetail: async (id, collection) => {
                    await readyPromise;
                    if (collection) return collection;
                    const { collection: col } = await resolveCollectionSongs(id);
                    return col;
                },
                getAlbumTracks: async (id, limit = 50, offset = 0) => {
                    await readyPromise;
                    const { songs } = await resolveCollectionSongs(id);
                    return pageSlice(songs, limit, offset);
                },
                getAlbumDetail: async (id, collection) => {
                    await readyPromise;
                    if (collection) return collection;
                    const { collection: col } = await resolveCollectionSongs(id);
                    return col;
                },
                getSubscriptionStatus: async (type, id) => {
                    await readyPromise;
                    const sid = String(id || '');
                    if (sid.startsWith('my:')) return true;
                    const lists = await readLists();
                    if (sid.startsWith('discover:')) {
                        const parts = sid.split(':');
                        const key = `${parts[1]}:${parts[2] === 'album' ? 'album' : 'playlist'}:${parts.slice(3).join(':')}`;
                        return lists.some(x => x.key === key);
                    }
                    const mAlbum = /^([a-z]+):a:(.+)$/.exec(sid);
                    if (mAlbum && type === 'album') {
                        return lists.some(x => x.key === `${mAlbum[1]}:album:${mAlbum[2]}`);
                    }
                    return false;
                },
            },
            'explore@1': {
                getFeed: async (cursor) => {
                    await readyPromise;
                    const srcs = enabledSrcs();
                    if (!srcs.length) return { sections: [] };
                    const pageIdx = Math.max(0, Number(cursor) || 0);
                    const batchSize = 2;
                    const batch = srcs.slice(pageIdx * batchSize, (pageIdx + 1) * batchSize);
                    if (!batch.length) return { sections: [] };
                    const sections = [];
                    await Promise.all(batch.map(async (src) => {
                        const label = PLATFORMS[src].label;
                        const plCat = src === 'qs' ? '热门' : '';
                        const [boards, rcm, pls, alb, feed] = await Promise.all([
                            folium.rpc.call('chartLists', { source: src }).catch(() => []),
                            folium.rpc.call('discoverLists', { source: src, kind: 'recommend', cat: '', page: 1 }).catch(() => null),
                            folium.rpc.call('discoverLists', { source: src, kind: 'playlist', cat: plCat, page: 1 }).catch(() => null),
                            folium.rpc.call('discoverLists', { source: src, kind: 'album', cat: '', page: 1 }).catch(() => null),
                            src === 'qs' ? folium.rpc.call('qsFeed', { count: 24 }).catch(() => null) : Promise.resolve(null),
                        ]);
                        const toPlaylistItem = (item) => ({
                            kind: 'collection',
                            collection: rememberCollection({
                                id: `discover:${src}:playlist:${item.id}`,
                                type: 'playlist',
                                name: item.name || String(item.id),
                                ...(item.picUrl ? { coverUrl: item.picUrl } : {}),
                                ...(item.total ? { trackCount: Number(item.total) || undefined } : {}),
                                ...(item.playCount ? { playCount: Number(item.playCount) || undefined } : {}),
                                data: { source: src, kind: 'playlist', rawId: String(item.id) },
                            }),
                        });
                        const toAlbumItem = (item) => {
                            const artists = albumArtistsOf(src, item);
                            const publishedAt = albumPublishedAtOf(item);
                            return {
                                kind: 'collection',
                                collection: rememberCollection({
                                    id: `discover:${src}:album:${item.id}`,
                                    type: 'album',
                                    name: item.name || String(item.id),
                                    ...(item.picUrl ? { coverUrl: item.picUrl } : {}),
                                    ...(artists ? { artists } : {}),
                                    ...(publishedAt ? { publishedAt } : {}),
                                    ...(item.total ? { trackCount: Number(item.total) || undefined } : {}),
                                    data: { source: src, kind: 'album', rawId: String(item.id) },
                                }),
                            };
                        };
                        if (Array.isArray(boards) && boards.length) {
                            sections.push({
                                id: `${src}:charts`,
                                title: `${label} · 排行榜`,
                                items: boards.slice(0, 20).map(b => ({
                                    kind: 'collection',
                                    collection: rememberCollection({
                                        id: `chart:${src}:${b.id}`,
                                        type: 'playlist',
                                        name: b.name || String(b.id),
                                        ...(b.picUrl ? { coverUrl: b.picUrl } : {}),
                                        ...(b.updateFreq ? { description: b.updateFreq } : {}),
                                        data: { source: src, boardId: String(b.id) },
                                    }),
                                })),
                            });
                        }
                        const rcmIds = new Set();
                        if (rcm && Array.isArray(rcm.items) && rcm.items.length) {
                            for (const item of rcm.items) rcmIds.add(String(item.id));
                            sections.push({
                                id: `${src}:recommend`,
                                title: `${label} · 推荐歌单`,
                                items: rcm.items.slice(0, 18).map(toPlaylistItem),
                                ...(rcm.hasMore ? { moreCursor: `discover:${src}:recommend::2` } : {}),
                            });
                        }
                        if (pls && Array.isArray(pls.items) && pls.items.length) {
                            const uniquePls = pls.items.filter(item => !rcmIds.has(String(item.id)));
                            if (uniquePls.length) {
                                sections.push({
                                    id: `${src}:playlist`,
                                    title: `${label} · 热门歌单`,
                                    items: uniquePls.slice(0, 18).map(toPlaylistItem),
                                    ...(pls.hasMore ? { moreCursor: `discover:${src}:playlist:${encodeURIComponent(plCat)}:2` } : {}),
                                });
                            }
                        }
                        if (alb && Array.isArray(alb.items) && alb.items.length) {
                            sections.push({
                                id: `${src}:album`,
                                title: `${label} · 热门专辑`,
                                items: alb.items.slice(0, 18).map(toAlbumItem),
                                ...(alb.hasMore ? { moreCursor: `discover:${src}:album::2` } : {}),
                            });
                        }
                        if (feed && Array.isArray(feed.songs) && feed.songs.length) {
                            sections.push({
                                id: 'qs:feed',
                                title: `${label} · 推荐歌曲`,
                                changesWithRead: true,
                                items: feed.songs.slice(0, 24).map(s => ({
                                    kind: 'song',
                                    song: rawSongToSourceSong('qs', s),
                                })).filter(x => x.song),
                            });
                        }
                    }));
                    const nextStart = (pageIdx + 1) * batchSize;
                    return {
                        sections,
                        ...(nextStart < srcs.length ? { nextCursor: String(pageIdx + 1) } : {}),
                        refreshReadsAnew: true,
                    };
                },
                getSectionItems: async (cursor) => {
                    await readyPromise;
                    const parts = String(cursor || '').split(':');
                    if (parts[0] !== 'discover' || parts.length < 5) return { items: [] };
                    const src = parts[1], kind = parts[2], cat = decodeURIComponent(parts[3] || ''), page = Math.max(1, Number(parts[4]) || 2);
                    const r = await folium.rpc.call('discoverLists', { source: src, kind, cat, page }).catch(() => null);
                    if (!r || !Array.isArray(r.items) || !r.items.length) return { items: [] };
                    const isAlbum = kind === 'album';
                    const items = r.items.map(item => {
                        const artists = isAlbum ? albumArtistsOf(src, item) : undefined;
                        const publishedAt = isAlbum ? albumPublishedAtOf(item) : undefined;
                        return {
                            kind: 'collection',
                            collection: rememberCollection({
                                id: `discover:${src}:${isAlbum ? 'album' : 'playlist'}:${item.id}`,
                                type: isAlbum ? 'album' : 'playlist',
                                name: item.name || String(item.id),
                                ...(item.picUrl ? { coverUrl: item.picUrl } : {}),
                                ...(artists ? { artists } : {}),
                                ...(publishedAt ? { publishedAt } : {}),
                                ...(item.total ? { trackCount: Number(item.total) || undefined } : {}),
                                data: { source: src, kind: isAlbum ? 'album' : 'playlist', rawId: String(item.id) },
                            }),
                        };
                    });
                    return {
                        items,
                        ...(r.hasMore ? { moreCursor: `discover:${src}:${kind}:${encodeURIComponent(cat)}:${page + 1}` } : {}),
                    };
                },
            },
            'recommendations@1': {
                getDailySongs: async () => {
                    await readyPromise;
                    const srcs = enabledSrcs();
                    if (!srcs.length) return [];
                    if (srcs.includes('qs')) {
                        const r = await folium.rpc.call('qsFeed', { count: 30 }).catch(() => null);
                        if (r && Array.isArray(r.songs) && r.songs.length) {
                            return r.songs.map(s => rawSongToSourceSong('qs', s)).filter(Boolean);
                        }
                    }
                    const src = srcs[0];
                    const boards = await folium.rpc.call('chartLists', { source: src }).catch(() => []);
                    if (!Array.isArray(boards) || !boards.length) return [];
                    const r = await folium.rpc.call('chartSongs', { source: src, boardId: String(boards[0].id) }).catch(() => ({ songs: [] }));
                    return (r.songs || []).slice(0, 30).map(s => rawSongToSourceSong(src, s)).filter(Boolean);
                },
                getPersonalFm: async () => {
                    await readyPromise;
                    const srcs = enabledSrcs();
                    if (!srcs.length) return [];
                    if (srcs.includes('qs')) {
                        const r = await folium.rpc.call('qsFeed', { count: 20 }).catch(() => null);
                        if (r && Array.isArray(r.songs) && r.songs.length) {
                            return r.songs.map(s => rawSongToSourceSong('qs', s)).filter(Boolean);
                        }
                    }
                    const src = srcs[Math.floor(Math.random() * srcs.length)];
                    const boards = await folium.rpc.call('chartLists', { source: src }).catch(() => []);
                    if (!Array.isArray(boards) || !boards.length) return [];
                    const pick = boards[Math.floor(Math.random() * Math.min(boards.length, 5))];
                    const r = await folium.rpc.call('chartSongs', { source: src, boardId: String(pick.id) }).catch(() => ({ songs: [] }));
                    const pool = (r.songs || []).slice(0, 60);
                    for (let i = pool.length - 1; i > 0; i--) {
                        const j = Math.floor(Math.random() * (i + 1));
                        [pool[i], pool[j]] = [pool[j], pool[i]];
                    }
                    return pool.slice(0, 15).map(s => rawSongToSourceSong(src, s)).filter(Boolean);
                },
                getRecommendedCollections: async (limit = 16) => {
                    await readyPromise;
                    const srcs = enabledSrcs().slice(0, 3);
                    const out = [];
                    for (const src of srcs) {
                        const r = await folium.rpc.call('discoverLists', { source: src, kind: 'recommend', cat: '', page: 1 }).catch(() => null);
                        for (const item of (r && r.items) || []) {
                            out.push(rememberCollection({
                                id: `discover:${src}:playlist:${item.id}`,
                                type: 'playlist',
                                name: item.name || String(item.id),
                                ...(item.picUrl ? { coverUrl: item.picUrl } : {}),
                                ...(item.total ? { trackCount: Number(item.total) || undefined } : {}),
                                data: { source: src, kind: 'playlist', rawId: String(item.id) },
                            }));
                            if (out.length >= limit) return out;
                        }
                    }
                    return out;
                },
            },
            'mutations@1': {
                canAddToPlaylist: (playlist) => Boolean(playlist && String(playlist.id || '').startsWith('my:')),
                canEditPlaylistTracks: (playlist) => Boolean(playlist && String(playlist.id || '').startsWith('my:')),
                canSubscribe: (collection) => {
                    const id = String((collection && collection.id) || '');
                    return id.startsWith('discover:') || /^([a-z]+):a:(?!name:)/.test(id);
                },
                likeSong: async (songOrId, liked) => {
                    await readyPromise;
                    const raw = sourceSongToRaw(songOrId);
                    if (!raw) return;
                    const like = await folium.rpc.call('ensureLikeList');
                    const k = `${raw.source}:${raw.id}`;
                    if (liked) {
                        await folium.rpc.call('addSongToList', { key: like.key, song: raw });
                    } else {
                        const next = (like.songs || []).filter(s => `${s.source}:${s.id}` !== k);
                        await folium.rpc.call('updateMyList', { key: like.key, songs: next });
                    }
                    await refreshLists();
                },
                updatePlaylistTracks: async (operation, playlistOrId, tracks) => {
                    await readyPromise;
                    const pid = typeof playlistOrId === 'string' ? playlistOrId : (playlistOrId && playlistOrId.id);
                    if (!pid || !String(pid).startsWith('my:')) return;
                    const key = String(pid).slice(3);
                    const lists = await readLists();
                    const entry = lists.find(x => x.key === key);
                    if (!entry) return;
                    const raws = (tracks || []).map(sourceSongToRaw).filter(Boolean);
                    if (!raws.length) return;
                    if (operation === 'add') {
                        for (const raw of raws) {
                            await folium.rpc.call('addSongToList', { key, song: raw }).catch(() => null);
                        }
                    } else if (operation === 'del') {
                        const delSet = new Set(raws.map(r => `${r.source}:${r.id}`));
                        if (['merged', 'local', 'like'].includes(entry.kind)) {
                            const next = (entry.songs || []).filter(s => !delSet.has(`${s.source}:${s.id}`));
                            await folium.rpc.call('updateMyList', { key, songs: next });
                        } else {
                            const nextAdded = (entry.added || []).filter(s => !delSet.has(`${s.source}:${s.id}`));
                            const nextRemoved = [...new Set([...(entry.removed || []), ...delSet])];
                            await folium.rpc.call('updateMyList', { key, added: nextAdded, removed: nextRemoved });
                        }
                    }
                    await refreshLists();
                },
                createPlaylist: async (name) => {
                    await readyPromise;
                    const entry = await folium.rpc.call('createMyList', { name });
                    await refreshLists();
                    return myEntryToCollection(entry);
                },
                subscribePlaylist: async (playlistOrId, subscribed) => {
                    await readyPromise;
                    const pid = typeof playlistOrId === 'string' ? playlistOrId : (playlistOrId && playlistOrId.id);
                    const col = (typeof playlistOrId === 'object' && playlistOrId) || collectionCache.get(pid);
                    const sid = String(pid || '');
                    if (!sid.startsWith('discover:')) return;
                    const parts = sid.split(':');
                    const src = parts[1], kind = parts[2] === 'album' ? 'album' : 'playlist', rawId = parts.slice(3).join(':');
                    const key = `${src}:${kind}:${rawId}`;
                    if (subscribed) {
                        await folium.rpc.call('saveMyList', {
                            source: src, kind, id: rawId,
                            name: (col && col.name) || rawId,
                            picUrl: (col && col.coverUrl) || '',
                            total: (col && col.trackCount) || 0,
                        });
                    } else {
                        await folium.rpc.call('removeMyList', { key });
                    }
                    await refreshLists();
                },
                subscribeAlbum: async (id, subscribed) => {
                    await readyPromise;
                    const sid = String(id || '');
                    const col = collectionCache.get(sid);
                    let src = '', rawId = '';
                    if (sid.startsWith('discover:')) {
                        const parts = sid.split(':');
                        src = parts[1]; rawId = parts.slice(3).join(':');
                    } else {
                        const m = /^([a-z]+):a:(.+)$/.exec(sid);
                        if (m) { src = m[1]; rawId = m[2]; }
                    }
                    if (!src || !rawId || rawId.startsWith('name:')) return;
                    const key = `${src}:album:${rawId}`;
                    if (subscribed) {
                        await folium.rpc.call('saveMyList', {
                            source: src, kind: 'album', id: rawId,
                            name: (col && col.name) || rawId,
                            picUrl: (col && col.coverUrl) || '',
                            total: (col && col.trackCount) || 0,
                        });
                    } else {
                        await folium.rpc.call('removeMyList', { key });
                    }
                    await refreshLists();
                },
            },
        },
    };

    // Folium 2 约定：必须在 activate 首次 await 之前同步注册音源
    sourceHandle = folium.sources.register(sourceDef);
    const syncProvider = () => notifySourceChanged();

    readyPromise = (async () => {
        try {
            const scripts = await folium.rpc.call('listScripts').catch(() => []);
            scriptOptions = scriptOptionsOf(scripts);
            const ownSettings = await folium.rpc.call('settingsGet').catch(() => null);
            if (ownSettings && typeof ownSettings === 'object') {
                settingValues = { ...SETTING_DEFAULTS, ...ownSettings };
            }
            status = await folium.rpc.call('reload', { script: settingValues.script }).catch(e => ({ error: String(e) }));
            logScriptStatus(status);
            if (status && status.dataDir) folium.log.info(`脚本目录：${status.dataDir}`);
        } finally {
            initDone = true;
            notifySourceChanged();
            if (uiRerender) uiRerender();
        }
    })();

    // ---- 汇声管理（仅保留原生「汇声」曲库无法替代的音源脚本管理、偏好设置与歌单导入/合并/导出工具）----
    let renderImpl = null;
    let uiState = null;
    let uiInited = false;
    let uiScroll = [];

    const mountHome = (container, ctx) => {
        const state = uiState || (uiState = {
            view: 'sources',
            importText: '', importing: false,
            myLists: [], myMerge: false, mySel: [], merging: false, renamingKey: '', renameText: '',
            scripts: [], scriptsLoading: false, editor: null,
        });
        state.importing = false; state.scriptsLoading = false; state.merging = false;
        if (state.editor) state.editor.saving = false;
        if (state.view !== 'sources' && state.view !== 'tools') state.view = 'sources';
        listsGetter = () => state.myLists;
        listsSync = (l) => { state.myLists = l; render(); };

        const root = document.createElement('div');
        root.className = 'lx-root';
        const style = document.createElement('style');
        style.textContent = `
.lx-root{position:relative;display:flex;flex-direction:column;height:100%;min-height:0;box-sizing:border-box;padding:14px 20px 18px;gap:12px;font-family:inherit;color:var(--lx-text);background:var(--lx-bg,transparent);overflow:hidden}
.lx-head{display:flex;align-items:center;gap:12px;flex-wrap:wrap}
.lx-title{font-size:20px;font-weight:700;letter-spacing:.3px}
.lx-chip{font-size:12px;padding:3px 9px;border-radius:999px;background:var(--lx-surface);opacity:.85}
.lx-chip.bad{background:rgba(220,60,60,.18);color:#ff6b6b;opacity:1}
.lx-tabs{display:flex;gap:6px;margin-left:auto;flex-wrap:wrap}
.lx-tab{border:none;cursor:pointer;padding:6px 16px;border-radius:8px;background:transparent;color:var(--lx-text);opacity:.65;font-size:14px}
.lx-tab.on{background:var(--lx-accent,#4f8ef7);color:var(--lx-on-accent,#fff);opacity:1}
.lx-banner{font-size:12px;padding:8px 12px;border-radius:10px;background:var(--lx-surface);opacity:.82;line-height:1.5}
.lx-main{flex:1;min-width:0;min-height:0;display:flex;flex-direction:column;gap:10px;overflow:hidden}
.lx-toolbar{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.lx-boardname{font-size:16px;font-weight:600}
.lx-count{font-size:12px;opacity:.55}
.lx-btn{border:none;cursor:pointer;padding:6px 14px;border-radius:8px;background:var(--lx-accent,#4f8ef7);color:var(--lx-on-accent,#fff);font-size:13px;white-space:nowrap}
.lx-btn.ghost{background:var(--lx-surface);color:var(--lx-text)}
.lx-btn.sm{padding:4px 10px;font-size:12px}
.lx-btn:disabled{opacity:.4;cursor:default}
.lx-list{flex:1;min-height:0;overflow:auto;display:flex;flex-direction:column;gap:4px;padding-right:4px}
.lx-acts{display:flex;gap:4px;align-items:center}
.lx-src{font-size:11px;padding:2px 6px;border-radius:4px;background:var(--lx-surface);opacity:.7;white-space:nowrap}
.lx-import{display:flex;gap:8px}
.lx-input{flex:1;min-width:0;padding:8px 12px;border-radius:8px;border:1px solid var(--lx-border);background:var(--lx-surface);color:var(--lx-text);font-size:14px;outline:none}
.lx-input:focus{border-color:var(--lx-accent,#4f8ef7)}
.lx-note{font-size:12px;opacity:.6;line-height:1.5}
.lx-msg{padding:36px 0;text-align:center;opacity:.6;font-size:14px}
.lx-script{display:flex;align-items:center;gap:10px;padding:10px 12px;border-radius:10px;background:var(--lx-surface)}
.lx-scriptmeta{flex:1;min-width:0}
.lx-scriptname{font-size:14px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.lx-scriptsub{font-size:12px;opacity:.6;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;margin-top:2px}
.lx-editor{flex:1;min-height:240px;width:100%;box-sizing:border-box;padding:10px 12px;border-radius:8px;border:1px solid var(--lx-border);background:var(--lx-surface);color:var(--lx-text);font-family:ui-monospace,Consolas,monospace;font-size:12.5px;line-height:1.5;resize:none;outline:none}
.lx-editor:focus{border-color:var(--lx-accent,#4f8ef7)}
.lx-select{padding:5px 10px;border-radius:8px;border:1px solid var(--lx-border);background:var(--lx-surface);color:var(--lx-text);font-size:13px;outline:none;cursor:pointer}
.lx-select option{background:var(--lx-bg-solid,#222);color:var(--lx-text)}
.lx-toast{position:absolute;left:50%;bottom:20px;transform:translateX(-50%);padding:8px 16px;border-radius:10px;background:rgba(20,20,24,.92);color:#fff;font-size:13px;pointer-events:none;opacity:0;transition:opacity .2s;max-width:80%;text-align:center;z-index:5}
.lx-toast.show{opacity:1}
`;
        root.appendChild(style);
        const toastEl = document.createElement('div');
        toastEl.className = 'lx-toast';
        let toastTimer = null;
        const toast = (msg) => {
            toastEl.textContent = msg;
            toastEl.classList.add('show');
            clearTimeout(toastTimer);
            toastTimer = setTimeout(() => toastEl.classList.remove('show'), 2800);
        };

        const applyTheme = () => {
            const t = (ctx && ctx.getTheme && ctx.getTheme()) || {};
            const dark = t.isDark !== false;
            const accent = t.primary || '#4f8ef7';
            root.style.setProperty('--lx-text', t.text || (dark ? '#f2f2f4' : '#18181b'));
            root.style.setProperty('--lx-bg', 'transparent');
            root.style.setProperty('--lx-bg-solid', dark ? '#1f1f24' : '#ffffff');
            root.style.setProperty('--lx-accent', accent);
            root.style.setProperty('--lx-on-accent', colorLum(accent) > 0.55 ? '#111' : '#fff');
            root.style.setProperty('--lx-surface', dark ? 'rgba(255,255,255,.07)' : 'rgba(0,0,0,.055)');
            root.style.setProperty('--lx-border', dark ? 'rgba(255,255,255,.14)' : 'rgba(0,0,0,.14)');
        };
        applyTheme();
        const offTheme = ctx && ctx.onChange ? ctx.onChange(applyTheme) : null;

        const el = (tag, cls, text) => {
            const n = document.createElement(tag);
            if (cls) n.className = cls;
            if (text !== undefined) n.textContent = text;
            return n;
        };

        const loadScripts = async () => {
            state.scriptsLoading = true; render();
            try { state.scripts = await refreshScriptOptions(); }
            finally { state.scriptsLoading = false; render(); }
        };

        const loadMyLists = async () => {
            const v = await folium.rpc.call('myLists').catch(() => []);
            state.myLists = Array.isArray(v) ? v : [];
            render();
        };

        const doImport = async () => {
            const text = state.importText.trim();
            if (!text || state.importing) return;
            state.importing = true; render();
            try {
                const r = await folium.rpc.call('importPlaylist', { url: text });
                const entry = await folium.rpc.call('saveMyList', {
                    source: r.source, kind: r.kind, id: r.id,
                    name: r.info.name || r.id, picUrl: r.info.picUrl || '', total: (r.songs || []).length,
                });
                state.myLists = [entry].concat(state.myLists.filter(x => x.key !== entry.key));
                state.importText = '';
                notifySourceChanged();
                toast(`已导入「${entry.name}」（${(r.songs || []).length} 首），已同步到顶部「汇声」曲库`);
            } catch (e) {
                toast(`导入失败：${(e && e.message) || e}`);
            } finally {
                state.importing = false; render();
            }
        };

        const doMerge = async () => {
            if (state.merging || state.mySel.length < 2) return;
            const picked = state.mySel.map(k => state.myLists.find(x => x.key === k)).filter(Boolean);
            if (picked.length < 2) return;
            state.merging = true; render();
            try {
                const songs = [], seen = new Set();
                let dup = 0, fail = 0;
                for (const entry of picked) {
                    let list = [];
                    if (Array.isArray(entry.songs)) {
                        list = entry.songs;
                    } else {
                        try {
                            const r = await folium.rpc.call('discoverSongs', { source: entry.source, kind: entry.kind, id: entry.id });
                            const rem = new Set(Array.isArray(entry.removed) ? entry.removed : []);
                            list = (r.songs || []).filter(s => !rem.has(`${entry.source}:${s.id}`)).map(s => ({ ...s, source: entry.source }));
                            const have = new Set(list.map(s => `${s.source}:${s.id}`));
                            for (const s of Array.isArray(entry.added) ? entry.added : []) {
                                const k = `${s.source}:${s.id}`;
                                if (!have.has(k)) { have.add(k); list.push(s); }
                            }
                        } catch { fail++; continue; }
                    }
                    for (const s of list) {
                        const dk = dedupeKey(s.name, splitArtistNames(s.singer));
                        if (seen.has(dk)) { dup++; continue; }
                        seen.add(dk);
                        songs.push(s);
                    }
                }
                if (!songs.length) throw new Error('选中的收藏里没有可用歌曲');
                const names = picked.map(x => x.name || x.id);
                const title = names.length <= 2 ? `合并：${names.join(' + ')}` : `合并：${names[0]} 等 ${names.length} 个`;
                const picUrl = (picked.find(x => x.picUrl) || {}).picUrl || (songs[0] && songs[0].picUrl) || '';
                const entry = await folium.rpc.call('saveMergedList', { name: title, picUrl, songs });
                state.myLists = [entry].concat(state.myLists.filter(x => x.key !== entry.key));
                state.myMerge = false; state.mySel = [];
                notifySourceChanged();
                toast(`已合并 ${songs.length} 首${dup ? `（去重 ${dup} 首）` : ''}${fail ? `，${fail} 个读取失败` : ''}，已同步到「汇声」曲库`);
            } catch (e) {
                toast(`合并失败：${(e && e.message) || e}`);
            } finally {
                state.merging = false; render();
            }
        };

        const commitRename = async (key) => {
            const name = state.renameText.trim();
            if (!name) { toast('名称不能为空'); return; }
            try {
                const entry = await folium.rpc.call('updateMyList', { key, name });
                state.myLists = state.myLists.map(x => x.key === key ? entry : x);
                state.renamingKey = '';
                notifySourceChanged();
                toast('已改名');
            } catch (e) { toast(`改名失败：${e && e.message}`); }
            render();
        };

        const enterView = async () => {
            if (state.view === 'sources') { await loadScripts(); return; }
            if (state.view === 'tools') { await loadMyLists(); }
        };

        const renderNow = () => {
            for (const n of Array.from(root.children)) if (n !== style && n !== toastEl) n.remove();

            const head = el('div', 'lx-head');
            head.appendChild(el('span', 'lx-title', 'Polyphonia · 汇声管理'));
            const ready = Boolean(settings.get().enabled) && Boolean(status && status.ready);
            head.appendChild(el('span', `lx-chip${ready ? '' : ' bad'}`, ready ? `脚本：${status.scriptName || status.scriptFile || '就绪'}` : '脚本未就绪'));
            const tabs = el('div', 'lx-tabs');
            for (const [v, label] of [['sources', '音源与设置'], ['tools', '歌单工具']]) {
                const b = el('button', `lx-tab${state.view === v ? ' on' : ''}`, label);
                b.onclick = () => { if (state.view === v) return; state.view = v; void enterView(); };
                tabs.appendChild(b);
            }
            head.appendChild(tabs);
            root.appendChild(head);

            root.appendChild(el('div', 'lx-banner', '榜单、推荐、热门歌单、热门专辑、电台、聚合搜索与红心收藏均已整合至顶部原生「汇声」曲库；此页仅保留音源脚本管理、偏好设置及链接导入/合并/导出工具。'));

            const main = el('div', 'lx-main');
            if (state.view === 'sources') {
                if (state.editor) {
                    const tb = el('div', 'lx-toolbar');
                    const bCancel = el('button', 'lx-btn ghost', '取消');
                    bCancel.onclick = () => { state.editor = null; render(); };
                    tb.appendChild(bCancel);
                    tb.appendChild(el('span', 'lx-boardname', `编辑：${state.editor.file}`));
                    const sp = el('span'); sp.style.flex = '1'; tb.appendChild(sp);
                    const bSave = el('button', 'lx-btn', state.editor.saving ? '保存中…' : '保存');
                    bSave.disabled = state.editor.saving;
                    bSave.onclick = async () => {
                        state.editor.saving = true; render();
                        try {
                            const r = await folium.rpc.call('saveScript', { file: state.editor.file, content: state.editor.content });
                            if (r.status) { status = r.status; syncProvider(); }
                            state.editor = null;
                            state.scripts = await refreshScriptOptions();
                            toast(r.status ? '已保存并重载当前音源' : '已保存');
                        } catch (e) {
                            toast(`保存失败：${e && e.message}`);
                            if (state.editor) state.editor.saving = false;
                        }
                        render();
                    };
                    tb.appendChild(bSave);
                    main.appendChild(tb);
                    const ta = el('textarea', 'lx-editor');
                    ta.value = state.editor.content;
                    ta.spellcheck = false;
                    ta.oninput = () => { if (state.editor) state.editor.content = ta.value; };
                    main.appendChild(ta);
                } else {
                    const tb = el('div', 'lx-toolbar');
                    tb.appendChild(el('span', 'lx-boardname', '音源脚本'));
                    tb.appendChild(el('span', 'lx-count', state.scripts.length ? `${state.scripts.length} 个脚本` : ''));
                    const sp = el('span'); sp.style.flex = '1'; tb.appendChild(sp);
                    const fileInput = el('input');
                    fileInput.type = 'file';
                    fileInput.accept = '.js,.txt,text/javascript';
                    fileInput.style.display = 'none';
                    fileInput.onchange = () => {
                        const f = fileInput.files && fileInput.files[0];
                        fileInput.value = '';
                        if (!f) return;
                        const reader = new FileReader();
                        reader.onload = async () => {
                            try {
                                const r = await folium.rpc.call('importScript', { fileName: f.name, content: String(reader.result) });
                                state.scripts = await refreshScriptOptions();
                                toast(`已导入音源：${r.file}，点「设为当前」启用`);
                            } catch (e) { toast(`导入失败：${e && e.message}`); }
                            render();
                        };
                        reader.onerror = () => toast('读取文件失败');
                        reader.readAsText(f);
                    };
                    const bImport = el('button', 'lx-btn', '导入本地脚本');
                    bImport.onclick = () => fileInput.click();
                    tb.appendChild(bImport);
                    main.appendChild(tb);
                    main.appendChild(fileInput);

                    const list = el('div', 'lx-list');
                    if (state.scriptsLoading && !state.scripts.length) list.appendChild(el('div', 'lx-msg', '加载中…'));
                    else if (!state.scripts.length) list.appendChild(el('div', 'lx-msg', '还没有音源脚本：点右上角「导入本地脚本」选择 .js 文件（也可在 Ctrl+K 命令面板直接导入）'));
                    else for (const s of state.scripts) {
                        const row = el('div', 'lx-script');
                        const meta = el('div', 'lx-scriptmeta');
                        meta.appendChild(el('div', 'lx-scriptname', `${s.name}${s.version ? ` v${s.version}` : ''}`));
                        meta.appendChild(el('div', 'lx-scriptsub', `${s.file}${s.author ? ` · ${s.author}` : ''}${s.description ? ` · ${s.description}` : ''}`));
                        row.appendChild(meta);
                        const isCurrent = Boolean(status && status.scriptFile === s.file);
                        if (isCurrent) row.appendChild(el('span', 'lx-src', '当前'));
                        const acts = el('div', 'lx-acts');
                        const bUse = el('button', 'lx-btn sm', isCurrent ? '使用中' : '设为当前');
                        bUse.disabled = isCurrent;
                        bUse.onclick = () => { settings.set({ script: s.file }); toast(`已切换音源：${s.name}`); };
                        const bEdit = el('button', 'lx-btn sm ghost', '编辑');
                        bEdit.onclick = async () => {
                            try {
                                const r = await folium.rpc.call('readScript', { file: s.file });
                                state.editor = { file: r.file, content: r.content, saving: false };
                                render();
                            } catch (e) { toast(`读取失败：${e && e.message}`); }
                        };
                        const bDel = el('button', 'lx-btn sm ghost', '删除');
                        bDel.onclick = async () => {
                            if (!confirm(`删除音源「${s.name}」（${s.file}）？此操作不可恢复。`)) return;
                            try {
                                const r = await folium.rpc.call('deleteScript', { file: s.file });
                                if (r.status) { status = r.status; syncProvider(); }
                                if (settings.get().script === s.file) settings.set({ script: '' });
                                state.scripts = await refreshScriptOptions();
                                toast('已删除');
                            } catch (e) { toast(`删除失败：${e && e.message}`); }
                            render();
                        };
                        acts.appendChild(bUse);
                        acts.appendChild(bEdit);
                        acts.appendChild(bDel);
                        row.appendChild(acts);
                        list.appendChild(row);
                    }
                    main.appendChild(list);

                    const stb = el('div', 'lx-toolbar');
                    stb.appendChild(el('span', 'lx-boardname', '偏好设置'));
                    main.appendChild(stb);
                    const slist = el('div', 'lx-list');
                    const settingRow = (name, sub, control) => {
                        const r = el('div', 'lx-script');
                        const meta = el('div', 'lx-scriptmeta');
                        meta.appendChild(el('div', 'lx-scriptname', name));
                        if (sub) meta.appendChild(el('div', 'lx-scriptsub', sub));
                        r.appendChild(meta);
                        const acts = el('div', 'lx-acts');
                        acts.appendChild(control);
                        r.appendChild(acts);
                        slist.appendChild(r);
                    };
                    const toggle = (key) => {
                        const on = settings.get()[key] !== false;
                        const b = el('button', `lx-btn sm${on ? '' : ' ghost'}`, on ? '开' : '关');
                        b.onclick = () => settings.set({ [key]: !on });
                        return b;
                    };
                    const selOf = (key, options) => {
                        const sel = el('select', 'lx-select');
                        for (const o of options) {
                            const opt = el('option');
                            opt.value = o.value;
                            opt.textContent = o.label && typeof o.label === 'object' ? (o.label['zh-CN'] || o.label.en || '') : String(o.label);
                            sel.appendChild(opt);
                        }
                        sel.value = settings.get()[key];
                        sel.onchange = () => settings.set({ [key]: sel.value });
                        return sel;
                    };
                    settingRow('启用自定义源', '关闭后不再参与搜索、曲库展示与播放解析', toggle('enabled'));
                    settingRow('首选音质', '脚本不支持时自动降档：母带 → Hi-Res → FLAC 24bit → FLAC → 320k → 128k', selOf('quality', QUALITY_OPTIONS));
                    settingRow('播放失败自动换源', '当前平台解析失败时，自动在其他已启用平台搜索同名歌曲重试', toggle('autoSwitch'));
                    settingRow('原唱优先', '六平台搜索与自动换源统一过滤翻唱、DJ/Remix、伴奏、UGC、片段及歌手不匹配', toggle('originalPriority'));
                    for (const s of SRC_ORDER) settingRow(`启用${PLATFORMS[s].label}`, '控制该平台是否出现在原生「汇声」探索与聚合搜索中', toggle(`search${s[0].toUpperCase()}${s.slice(1)}`));
                    main.appendChild(slist);
                }
            } else {
                const imp = el('div', 'lx-import');
                const input = el('input', 'lx-input');
                input.placeholder = '粘贴歌单/专辑链接或分享口令（网易云/QQ/酷狗/酷我/咪咕/汽水）';
                input.value = state.importText;
                input.oninput = () => { state.importText = input.value; };
                input.onkeydown = (e) => { if (e.key === 'Enter') void doImport(); };
                const bImp = el('button', 'lx-btn', state.importing ? '导入中…' : '导入到汇声曲库');
                bImp.disabled = state.importing;
                bImp.onclick = () => void doImport();
                imp.appendChild(input);
                imp.appendChild(bImp);
                main.appendChild(imp);

                const mt = el('div', 'lx-toolbar');
                mt.appendChild(el('span', 'lx-boardname', '已同步歌单 / 专辑'));
                mt.appendChild(el('span', 'lx-count', `${state.myLists.length} 项`));
                const sp = el('span'); sp.style.flex = '1'; mt.appendChild(sp);
                const bMerge = el('button', `lx-btn sm${state.myMerge ? '' : ' ghost'}`, state.myMerge ? '退出合并' : '合并歌单');
                bMerge.onclick = () => { state.myMerge = !state.myMerge; state.mySel = []; state.renamingKey = ''; render(); };
                mt.appendChild(bMerge);
                if (state.myMerge) {
                    const bDo = el('button', 'lx-btn sm', state.merging ? '合并中…' : `合并所选（${state.mySel.length}）`);
                    bDo.disabled = state.merging || state.mySel.length < 2;
                    bDo.onclick = () => void doMerge();
                    mt.appendChild(bDo);
                }
                main.appendChild(mt);

                const list = el('div', 'lx-list');
                if (!state.myLists.length) {
                    list.appendChild(el('div', 'lx-msg', '暂无本地或导入的歌单，请在上方粘贴链接导入，或在原生「汇声」曲库中收藏'));
                } else {
                    for (const item of state.myLists) {
                        const row = el('div', 'lx-script');
                        if (state.myMerge) {
                            const cb = el('input');
                            cb.type = 'checkbox';
                            cb.checked = state.mySel.includes(item.key);
                            cb.onchange = () => {
                                state.mySel = cb.checked ? state.mySel.concat(item.key) : state.mySel.filter(k => k !== item.key);
                                render();
                            };
                            row.appendChild(cb);
                        }
                        const meta = el('div', 'lx-scriptmeta');
                        if (state.renamingKey === item.key) {
                            const inp = el('input', 'lx-input');
                            inp.value = state.renameText;
                            inp.oninput = () => { state.renameText = inp.value; };
                            inp.onkeydown = (e) => {
                                if (e.key === 'Enter') void commitRename(item.key);
                                if (e.key === 'Escape') { state.renamingKey = ''; render(); }
                            };
                            meta.appendChild(inp);
                        } else {
                            meta.appendChild(el('div', 'lx-scriptname', item.name || item.id));
                            const tag = item.kind === 'like' ? '我喜欢' : item.kind === 'local' ? '本地歌单' : item.kind === 'merged' ? '合并歌单' : `${(PLATFORMS[item.source] && PLATFORMS[item.source].short) || item.source} · ${item.kind === 'album' ? '专辑' : '歌单'}`;
                            meta.appendChild(el('div', 'lx-scriptsub', `${tag} · ${shownTotalOf(item)} 首`));
                        }
                        row.appendChild(meta);
                        const acts = el('div', 'lx-acts');
                        if (state.renamingKey === item.key) {
                            const bOk = el('button', 'lx-btn sm', '确定');
                            bOk.onclick = () => void commitRename(item.key);
                            const bNo = el('button', 'lx-btn sm ghost', '取消');
                            bNo.onclick = () => { state.renamingKey = ''; render(); };
                            acts.appendChild(bOk);
                            acts.appendChild(bNo);
                        } else {
                            const bExp = el('button', 'lx-btn sm ghost', '导出');
                            bExp.onclick = async () => {
                                try {
                                    const r = await folium.rpc.call('exportMyList', { key: item.key });
                                    toast(`已导出 ${r.total} 首到 ${r.file}`);
                                } catch (e) { toast(`导出失败：${e && e.message}`); }
                            };
                            acts.appendChild(bExp);
                            if (item.kind !== 'like') {
                                const bRen = el('button', 'lx-btn sm ghost', '改名');
                                bRen.onclick = () => { state.renamingKey = item.key; state.renameText = item.name || ''; render(); };
                                const bDel = el('button', 'lx-btn sm ghost', '删除');
                                bDel.onclick = async () => {
                                    await folium.rpc.call('removeMyList', { key: item.key }).catch(() => {});
                                    state.myLists = state.myLists.filter(x => x.key !== item.key);
                                    notifySourceChanged();
                                    toast('已删除');
                                    render();
                                };
                                acts.appendChild(bRen);
                                acts.appendChild(bDel);
                            }
                        }
                        row.appendChild(acts);
                        list.appendChild(row);
                    }
                }
                main.appendChild(list);
            }
            root.appendChild(main);
            root.appendChild(toastEl);
            if (uiScroll.length) {
                const applyScroll = (n) => {
                    for (const s of uiScroll) if (n.className === s.cls) n.scrollTop = s.top;
                    for (const c of n.children || []) applyScroll(c);
                };
                applyScroll(root);
                uiScroll = [];
            }
        };
        renderImpl = renderNow;
        const render = () => { if (renderImpl) renderImpl(); };

        container.appendChild(root);
        uiRerender = render;
        render();
        void folium.rpc.call('myLists').then(v => { state.myLists = Array.isArray(v) ? v : []; render(); }).catch(() => {});
        if (!uiInited) { uiInited = true; void enterView(); }

        return () => {
            uiScroll = [];
            listsGetter = null; listsSync = null;
            const collect = (n) => {
                if (n.scrollTop > 0) uiScroll.push({ cls: n.className, top: n.scrollTop });
                for (const c of n.children || []) collect(c);
            };
            collect(root);
            if (typeof offTheme === 'function') offTheme();
            renderImpl = null;
            uiRerender = null;
            clearTimeout(toastTimer);
            root.remove();
        };
    };

    // ---- 精简管理入口（脚本管理 / 链接导入 / 设置）与命令面板快捷指令 ----
    const homeTabHandle = folium.registries.homeTabs.register({
        id: 'lx-home',
        label: L('汇声管理', 'Polyphonia'),
        order: 90,
        mount: mountHome,
    });

    const commandHandles = [];
    if (folium.registries.commands) {
        commandHandles.push(folium.registries.commands.register({
            id: 'open-manager',
            label: L('打开汇声管理（音源脚本 / 链接导入 / 设置）', 'Open Polyphonia Manager'),
            run: () => {
                try { folium.ui.openHomeTab('lx-home'); } catch { /* ignore */ }
            },
        }));
        commandHandles.push(folium.registries.commands.register({
            id: 'import-script',
            label: L('汇声：导入自定义音源脚本…', 'Polyphonia: Import custom source script...'),
            run: async () => {
                try {
                    const res = await folium.rpc.call('pickAndImportScript');
                    if (!res || res.cancelled) return;
                    if (res.list) scriptOptions = scriptOptionsOf(res.list);
                    if (res.status) {
                        status = res.status;
                        logScriptStatus(status);
                    }
                    settings.set({ script: res.file, enabled: true });
                    notifySourceChanged();
                    if (uiRerender) uiRerender();
                    hostToast(`已导入并启用脚本：${res.file}`);
                } catch (e) {
                    hostToast(`导入脚本失败：${e && e.message}`);
                }
            },
        }));
        commandHandles.push(folium.registries.commands.register({
            id: 'reload-script',
            label: L('汇声：重载当前自定义音源脚本', 'Polyphonia: Reload current source script'),
            run: async () => {
                try {
                    status = await folium.rpc.call('reload', { script: settings.get().script });
                    logScriptStatus(status);
                    notifySourceChanged();
                    if (uiRerender) uiRerender();
                    hostToast(status && status.ready ? `已重载脚本：${status.scriptName || status.scriptFile}` : `重载失败：${(status && status.error) || '未选择脚本'}`);
                } catch (e) {
                    hostToast(`重载失败：${e && e.message}`);
                }
            },
        }));
    }

    return () => {
        disposeSettings();
        if (sourceHandle) sourceHandle.unregister();
        homeTabHandle.unregister();
        for (const h of commandHandles) h.unregister();
    };
}