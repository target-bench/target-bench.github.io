/*
 * Target-Bench submission pre-check: pure logic, no DOM.
 *
 * A line-by-line port of the reviewed Python reference (precheck.py and
 * issue_builder.py of the Target-Bench submission tool), which mirrors the
 * rules the maintainers' server applies before it downloads anything:
 *   - only the public Hugging Face HTTP API is used, without any token;
 *   - no video or archive bytes are downloaded, only the file list;
 *   - any revision is resolved to a full 40-character commit SHA;
 *   - layout, run numbering, size limits, checksums and the 125 official
 *     segment names are checked;
 *   - the GitHub issue text is sanitized so it cannot inject Markdown
 *     headings, ticked checkboxes, HTML or @mentions.
 *
 * Works in the browser (window.TBSubmitCore) and in Node (module.exports),
 * so the same code is tested against the Python reference.
 */
(function (root, factory) {
    'use strict';
    const api = factory();
    if (typeof module === 'object' && module.exports) {
        module.exports = api;
    } else {
        root.TBSubmitCore = api;
    }
}(typeof self !== 'undefined' ? self : this, function () {
    'use strict';

    // ------------------------------------------------------------------
    // Limits and patterns
    // ------------------------------------------------------------------
    const NUM_SEGMENTS = 125;
    const MAX_VIDEO_BYTES = 64 * 1024 * 1024;
    const MAX_RUN_BYTES = 4 * 1024 ** 3;
    const MAX_TOTAL_BYTES = 12 * 1024 ** 3;
    const MAX_RUNS = 3;

    const REFERENCE_MODEL = 'gt_videos';
    const SKIPPED_BY_EVALUATOR = ['backup', 'rebuilt', 'wrong'];
    const ENTRY_NAME = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,39}$/;

    const DEFAULT_ENDPOINT = 'https://huggingface.co';
    const HOSTS = new Set(['huggingface.co', 'hf-mirror.com', 'www.huggingface.co']);
    const ALLOWED_REDIRECT_HOSTS = new Set(['huggingface.co', 'www.huggingface.co', 'hf-mirror.com']);

    const NAME_PART = '[A-Za-z0-9][A-Za-z0-9._-]{0,95}';
    const DATASET_PATH = new RegExp(
        `^/datasets/(${NAME_PART})/(${NAME_PART})(?:/(?:tree|resolve|blob|commit)/([^/]+)(?:/.*)?)?/?$`, 's');
    const REVISION = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
    const SHA40 = /^[0-9a-f]{40}$/;
    const SHA64 = /^[0-9a-f]{64}$/;
    // Python re.IGNORECASE also lets [A-Za-z] match U+0130, U+0131, U+017F and U+212A.
    const RUN_MARK = /(?<![A-Za-z\u0130\u0131\u017f\u212a])run[-_ ]?([0-9]+)(?![0-9])/giu;
    const RUN_DIR = /^run([1-9][0-9]*)$/;

    const MAX_PAGES = 20;
    const MAX_API_BYTES = 8 * 1024 * 1024;
    const API_TIMEOUT_MS = 20000;
    const MAX_IGNORED_SAMPLE = 20;
    const MAX_ARCHIVE_ERRORS = 10;
    const MAX_DISPLAY_REASONS = 15;

    // Issue form
    const GITHUB_REPO = 'TUM-AVS/target-bench';
    const ISSUE_TEMPLATE = 'leaderboard_submission.yml';
    const ISSUE_LABEL = 'leaderboard';
    const ISSUE_TITLE_PREFIX = 'Leaderboard submission:';
    const ISSUE_URL_PREFIX = `https://github.com/${GITHUB_REPO}/issues/new?`;

    const TRAINING_OPTIONS = [
        'None (zero-shot)',
        'The released Target-Bench fine-tuning dataset',
        'Other (described under Method)',
    ];
    const DECLARATIONS = [
        'No ground-truth trajectories or ground-truth videos of the evaluation segments were used to generate the submitted videos or to choose among candidates.',
        'Each submitted run holds exactly one video per evaluation segment, no run was left out, and every selection step is described above.',
        'The maintainers may download and re-score the videos, keep a copy for verification, and publish the re-scored results per segment.',
    ];
    const MIN_CANDIDATES = 1;
    const MAX_CANDIDATES = 64;
    const MAX_ORG_LEN = 120;
    const MAX_RESULTS_LEN = 1500;
    const MAX_METHOD_LEN = 2000;
    const MAX_LINKS_LEN = 300;
    const MAX_GITHUB_URL_LEN = 7500;

    const CTRL_SINGLE = /[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g;
    const CTRL_MULTI = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g;
    const LEADING_HEADING = /(?<![^\n])([ \t]*)(#+)/g; // Python re.MULTILINE ^: start or after \n only
    const LEADING_CHECKBOX = /(?<![^\n])([ \t]*-[ \t]*\[)([ xX])(\])/g;
    const STANDALONE_MENTION = /(?<![A-Za-z0-9])@([A-Za-z0-9](?:[A-Za-z0-9-]{0,38})(?:\/[A-Za-z0-9_-]{1,39})?)/g;
    // Python str patterns: \d is any Unicode decimal digit and \b uses Unicode word characters.
    const PW = '[\\p{L}\\p{N}_]';
    const PB = `(?:(?<!${PW})(?=${PW})|(?<=${PW})(?!${PW}))`;
    const WO_LABELED = new RegExp(`${PB}(?:overall_score_mean|overall_score|WO)${PB}[^0-9\\n]{0,12}([01]?\\.\\p{Nd}+)`, 'iu');
    const FLOAT_TOKEN = new RegExp(`${PB}([01]?\\.\\p{Nd}+)${PB}`, 'u');

    class PrecheckError extends Error {}

    // ------------------------------------------------------------------
    // Python compatibility helpers (keep messages and limits identical)
    // ------------------------------------------------------------------

    /** Length in Unicode code points, like Python len(str). */
    function cpLen(text) {
        let n = 0;
        for (const _ of text) n += 1; // eslint-disable-line no-unused-vars
        return n;
    }

    /** First `n` code points, like Python text[:n]. */
    function cpSlice(text, n) {
        if (text.length <= n) return text; // UTF-16 length >= code points
        let out = '';
        let count = 0;
        for (const ch of text) {
            if (count >= n) break;
            out += ch;
            count += 1;
        }
        return out;
    }

    // Python str.strip()/split() whitespace set (str.isspace).
    const PY_SPACE = '\\t\\n\\x0b\\x0c\\r\\x1c-\\x20\\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000';
    const PY_STRIP = new RegExp(`^[${PY_SPACE}]+|[${PY_SPACE}]+$`, 'g');
    const PY_SPACE_RUN = new RegExp(`[${PY_SPACE}]+`, 'g');

    function pyStrip(text) {
        return text.replace(PY_STRIP, '');
    }

    function pyStripChars(text, chars) {
        let start = 0;
        let end = text.length;
        while (start < end && chars.includes(text[start])) start += 1;
        while (end > start && chars.includes(text[end - 1])) end -= 1;
        return text.slice(start, end);
    }

    /** Python repr() of a str, used inside error messages. */
    function pyRepr(text) {
        const s = String(text);
        const quote = s.includes("'") && !s.includes('"') ? '"' : "'";
        let out = quote;
        for (const ch of s) {
            const code = ch.codePointAt(0);
            if (ch === '\\') out += '\\\\';
            else if (ch === quote) out += '\\' + quote;
            else if (ch === '\t') out += '\\t';
            else if (ch === '\n') out += '\\n';
            else if (ch === '\r') out += '\\r';
            else if (code < 0x20 || code === 0x7f) out += '\\x' + code.toString(16).padStart(2, '0');
            else if (ch !== ' ' && /[\p{C}\p{Z}]/u.test(ch)) {
                if (code <= 0xff) out += '\\x' + code.toString(16).padStart(2, '0');
                else if (code <= 0xffff) out += '\\u' + code.toString(16).padStart(4, '0');
                else out += '\\U' + code.toString(16).padStart(8, '0');
            } else out += ch;
        }
        return out + quote;
    }

    /** Python float(str) acceptance rules (decimal, exponent, underscores, inf/nan). */
    const PY_FLOAT = /^[+-]?(?:(?:[0-9](?:_?[0-9])*(?:\.(?:[0-9](?:_?[0-9])*)?)?|\.[0-9](?:_?[0-9])*)(?:[eE][+-]?[0-9](?:_?[0-9])*)?|inf(?:inity)?|nan)$/i;

    /** Map every Unicode decimal digit to ASCII, as Python float()/int() accept them. */
    function asciiDigits(text) {
        return text.replace(/\p{Nd}/gu, ch => {
            const cp = ch.codePointAt(0);
            let start = cp;
            while (start > 0 && /\p{Nd}/u.test(String.fromCodePoint(start - 1))) start -= 1;
            return String((cp - start) % 10);
        });
    }

    function pyFloat(text) {
        const s = asciiDigits(pyStrip(String(text)));
        if (!PY_FLOAT.test(s)) return null;
        const lower = s.toLowerCase().replace(/_/g, '');
        if (lower.endsWith('nan')) return NaN;
        if (lower.endsWith('inf') || lower.endsWith('infinity')) return lower.startsWith('-') ? -Infinity : Infinity;
        return Number(lower);
    }

    /** Python int(x) for the values an API may send; null when Python would raise. */
    function pyInt(value) {
        if (typeof value === 'boolean') return value ? 1 : 0;
        if (typeof value === 'number') return Number.isFinite(value) ? Math.trunc(value) : null;
        if (typeof value === 'string') {
            const s = asciiDigits(pyStrip(value));
            if (!/^[+-]?[0-9](?:_?[0-9])*$/.test(s)) return null;
            return Number(s.replace(/_/g, ''));
        }
        return null;
    }

    /** Python str.isdigit() for the characters that can reach it here. */
    function pyIsDigit(text) {
        return text.length > 0 &&
            /^[\p{Nd}\u00b2\u00b3\u00b9\u1369-\u1371\u19da\u2070\u2074-\u2079\u2080-\u2089\u2460-\u2468\u2474-\u247c\u2488-\u2490\u24ea\u24f5-\u24fd\u24ff\u2776-\u277e\u2780-\u2788\u278a-\u2792\u{1f100}-\u{1f10a}]+$/u.test(text);
    }

    /** Python urllib.parse.urlsplit, the parts used here. */
    function urlsplit(url) {
        let rest = String(url).replace(/^[\x00-\x20]+/, '').replace(/[\t\r\n]/g, '');
        let scheme = '';
        const colon = rest.indexOf(':');
        if (colon > 0 && /^[A-Za-z][A-Za-z0-9+.-]*$/.test(rest.slice(0, colon))) {
            scheme = rest.slice(0, colon).toLowerCase();
            rest = rest.slice(colon + 1);
        }
        let netloc = '';
        if (rest.startsWith('//')) {
            const after = rest.slice(2);
            const cut = after.search(/[/?#]/);
            netloc = cut === -1 ? after : after.slice(0, cut);
            rest = cut === -1 ? '' : after.slice(cut);
        }
        const hash = rest.indexOf('#');
        if (hash !== -1) rest = rest.slice(0, hash);
        const query = rest.indexOf('?');
        const path = query === -1 ? rest : rest.slice(0, query);
        let username = null;
        let password = null;
        const at = netloc.lastIndexOf('@');
        if (at !== -1) {
            const userinfo = netloc.slice(0, at);
            const sep = userinfo.indexOf(':');
            username = sep === -1 ? userinfo : userinfo.slice(0, sep);
            password = sep === -1 ? null : userinfo.slice(sep + 1);
        }
        return { scheme, netloc, path, username, password };
    }

    /** Python urllib.parse.quote(s, safe=''), as used by urlencode(quote_via=quote). */
    function pyQuote(text) {
        return encodeURIComponent(text).replace(/[!'()*]/g,
            ch => '%' + ch.charCodeAt(0).toString(16).toUpperCase());
    }

    function utf8Length(text) {
        return new TextEncoder().encode(text).length;
    }

    function compareStr(a, b) {
        return a < b ? -1 : a > b ? 1 : 0;
    }

    // ------------------------------------------------------------------
    // precheck.py
    // ------------------------------------------------------------------

    function validateEntryName(name) {
        if (!ENTRY_NAME.test(name || '')) {
            throw new PrecheckError(
                `Entry name ${pyRepr(name)} is not allowed (use 1–40 chars: letters, digits, '.', '_', '+', '-', starting with letter/digit).`);
        }
        const lowered = name.toLowerCase();
        if (lowered === REFERENCE_MODEL || SKIPPED_BY_EVALUATOR.some(word => lowered.includes(word))) {
            throw new PrecheckError(
                `Entry name ${pyRepr(name)} is reserved or skipped by the evaluator (cannot be 'gt_videos' or contain 'backup', 'rebuilt', 'wrong').`);
        }
        return name;
    }

    function checkBoardCollision(entry, board) {
        const rows = (board && Array.isArray(board.rows)) ? board.rows : [];
        const existing = rows.find(r => isPlainObject(r) && ('model' in r ? pyStr(r.model) : '').toLowerCase() === entry.toLowerCase());
        if (existing === undefined) return [true, null];
        if (existing.model !== entry) {
            return [false, `Entry name ${pyRepr(entry)} conflicts in letter case with existing leaderboard model ${pyRepr(String(existing.model))}.`];
        }
        if (!truthy(existing.links)) {
            return [false, `Entry name ${pyRepr(entry)} belongs to an existing baseline model on the leaderboard. Choose a distinct name.`];
        }
        return [true,
            `Entry ${pyRepr(entry)} already exists as a community submission on the leaderboard. ` +
            'Updates must come from the original author on the original issue or undergo maintainer review.'];
    }

    function parseDatasetUrl(url) {
        const raw = pyStrip(url || '');
        if (cpLen(raw) > 300) throw new PrecheckError('Dataset URL exceeds the 300-character limit.');
        const parsed = urlsplit(raw);
        if (parsed.username || parsed.password) {
            throw new PrecheckError('Dataset URL must not contain userinfo or credentials.');
        }
        const match = DATASET_PATH.exec(parsed.path);
        if (parsed.scheme !== 'https' || !HOSTS.has(parsed.netloc.toLowerCase()) || !match) {
            throw new PrecheckError(
                'Not a valid public Hugging Face dataset URL (expected https://huggingface.co/datasets/<user>/<repo>).');
        }
        return [`${match[1]}/${match[2]}`, match[3] === undefined ? null : match[3]];
    }

    /**
     * Fetch JSON from the public HF API in a browser or Node 18+.
     * Never sends credentials; refuses non-whitelisted hosts, also after redirects.
     * Resolves to [payload, nextUrlOrNull].
     */
    async function getJson(url, fetchImpl) {
        const doFetch = fetchImpl || (typeof fetch === 'function' ? fetch.bind(globalThis) : null);
        const parsed = urlsplit(url);
        if (parsed.scheme !== 'https' || !ALLOWED_REDIRECT_HOSTS.has(parsed.netloc.toLowerCase())) {
            throw new PrecheckError(`Refused to request non-whitelisted host: ${pyRepr(parsed.netloc)}`);
        }
        const controller = typeof AbortController === 'function' ? new AbortController() : null;
        const timer = controller ? setTimeout(() => controller.abort(), API_TIMEOUT_MS) : null;
        let response;
        let body;
        try {
            response = await doFetch(url, {
                method: 'GET',
                headers: { Accept: 'application/json' },
                credentials: 'omit',
                cache: 'no-store',
                redirect: 'follow',
                referrerPolicy: 'no-referrer',
                signal: controller ? controller.signal : undefined,
            });
            if (response.url) {
                const final = urlsplit(response.url);
                if (final.scheme !== 'https' || !ALLOWED_REDIRECT_HOSTS.has(final.netloc.toLowerCase())) {
                    throw new PrecheckError(`Blocked unsafe redirect to host ${pyRepr(final.netloc)}`);
                }
            }
            if (!response.ok) {
                const code = response.status;
                let hint;
                if (code === 401 || code === 403) hint = 'Dataset appears private or gated; submissions must be public.';
                else if (code === 404) hint = 'Dataset or revision was not found on Hugging Face.';
                else if (code === 429) hint = 'Hugging Face API rate limit hit; please retry in a minute.';
                else hint = 'Unexpected error from the Hugging Face API.';
                throw new PrecheckError(`Hugging Face API answered HTTP ${code} (${hint})`);
            }
            const declared = Number(response.headers.get('Content-Length') || 0);
            if (declared > MAX_API_BYTES) {
                throw new PrecheckError('Hugging Face API response exceeded the 8 MiB limit.');
            }
            body = await response.arrayBuffer();
        } catch (exc) {
            if (exc instanceof PrecheckError) throw exc;
            const reason = exc && exc.name === 'AbortError' ? 'timed out' : String((exc && exc.message) || exc);
            throw new PrecheckError(`Cannot reach the Hugging Face API: ${reason}`);
        } finally {
            if (timer) clearTimeout(timer);
        }
        if (body.byteLength > MAX_API_BYTES) {
            throw new PrecheckError('Hugging Face API response exceeded the 8 MiB limit.');
        }
        let payload;
        try {
            payload = JSON.parse(new TextDecoder('utf-8').decode(body));
        } catch (exc) {
            throw new PrecheckError('Hugging Face API returned invalid JSON.');
        }
        const link = response.headers.get('Link') || '';
        const following = /<([^>]+)>\s*;\s*rel="next"/.exec(link);
        return [payload, following ? following[1] : null];
    }

    function isPlainObject(value) {
        return value !== null && typeof value === 'object' && !Array.isArray(value);
    }

    function truthy(value) {
        if (Array.isArray(value)) return value.length > 0;
        if (isPlainObject(value)) return Object.keys(value).length > 0;
        return Boolean(value);
    }

    async function resolveCommit(repo, revision, endpoint, getter) {
        endpoint = (endpoint || DEFAULT_ENDPOINT).replace(/\/+$/, '');
        const rev = pyStrip(revision || 'main');
        if (!REVISION.test(rev)) throw new PrecheckError(`Revision not allowed: ${pyRepr(rev)}`);
        const [info] = await getter(`${endpoint}/api/datasets/${repo}/revision/${rev}`);
        if (!isPlainObject(info)) throw new PrecheckError('Unexpected revision response from Hugging Face API.');
        if (truthy(info.private) || truthy(info.gated)) {
            throw new PrecheckError('Dataset is private or gated; leaderboard submissions must be publicly readable.');
        }
        const sha = 'sha' in info ? pyStr(info.sha) : '';
        if (!SHA40.test(sha)) {
            throw new PrecheckError('The Hugging Face API did not return a valid 40-character commit SHA.');
        }
        if (SHA40.test(rev) && rev !== sha) {
            throw new PrecheckError('The API returned a different commit SHA than the one requested.');
        }
        return sha;
    }

    async function listTree(repo, commit, endpoint, getter) {
        endpoint = (endpoint || DEFAULT_ENDPOINT).replace(/\/+$/, '');
        let url = `${endpoint}/api/datasets/${repo}/tree/${commit}?recursive=1`;
        const entries = [];
        for (let i = 0; i < MAX_PAGES; i += 1) {
            const [page, nextUrl] = await getter(url);
            if (!Array.isArray(page)) throw new PrecheckError('Unexpected file-tree response from the Hugging Face API.');
            entries.push(...page);
            if (!nextUrl) return entries;
            if (!nextUrl.startsWith(endpoint + '/')) throw new PrecheckError('The API pointed the next page to another host.');
            url = nextUrl;
        }
        throw new PrecheckError('The dataset file list exceeded the maximum page limit (20 pages).');
    }

    function classify(path) {
        const base = path.slice(path.lastIndexOf('/') + 1);
        const lowered = base.toLowerCase();
        if (base === '.gitattributes' || base.startsWith('README')) return 'doc';
        if (base.startsWith('.')) return 'ignored';
        if (lowered.endsWith('.mp4')) return 'video';
        if (lowered.endsWith('.tar') || lowered.endsWith('.zip')) return 'archive';
        return 'ignored';
    }

    function pyStr(value) {
        if (value === null || value === undefined) return 'None';
        if (value === true) return 'True';
        if (value === false) return 'False';
        return String(value);
    }

    function fileRecord(entry) {
        const path = entry.path === undefined ? '' : pyStr(entry.path);
        const parts = path.split('/');
        if (!path || path.startsWith('/') || parts.includes('..') || path.includes('\\') ||
            /[\x00-\x1f]/.test(path)) {
            throw new PrecheckError(`Unsafe path in dataset file list: ${pyRepr(path)}`);
        }
        const lfs = truthy(entry.lfs) && isPlainObject(entry.lfs) ? entry.lfs : {};
        const rawSize = 'size' in lfs ? lfs.size : ('size' in entry ? entry.size : -1);
        const size = pyInt(rawSize);
        if (size === null) throw new PrecheckError(`Invalid size for ${pyRepr(path)}`);
        const record = {
            path,
            size,
            sha256: lfs.oid === undefined ? null : lfs.oid,
            blob_oid: entry.oid === undefined ? null : entry.oid,
        };
        if (record.size < 0) throw new PrecheckError(`No size reported for ${pyRepr(path)}`);
        if (record.sha256 !== null && !SHA64.test(pyStr(record.sha256))) {
            throw new PrecheckError(`Bad LFS sha256 for ${pyRepr(path)}`);
        }
        if (record.sha256 === null && !SHA40.test(truthy(record.blob_oid) ? pyStr(record.blob_oid) : '')) {
            throw new PrecheckError(`No valid checksum for ${pyRepr(path)}`);
        }
        return record;
    }

    function runNumbers(path) {
        const numbers = new Set();
        for (const m of path.matchAll(RUN_MARK)) numbers.add(parseInt(m[1], 10));
        return numbers;
    }

    function groupArchives(archives, reasons) {
        if (archives.length === 1 && runNumbers(archives[0].path).size === 0) {
            return new Map([[1, [archives[0]]]]);
        }
        const runs = new Map();
        let errorCount = 0;
        let overflow = 0;
        for (const record of archives) {
            const numbers = runNumbers(record.path);
            if (numbers.size !== 1) {
                if (errorCount < MAX_ARCHIVE_ERRORS) {
                    reasons.push(`Cannot tell which run this archive belongs to (name it run1…run${MAX_RUNS}): ${record.path}`);
                    errorCount += 1;
                } else {
                    overflow += 1;
                }
                continue;
            }
            const number = [...numbers][0];
            if (runs.has(number)) {
                if (errorCount < MAX_ARCHIVE_ERRORS) {
                    reasons.push(`Two archives for run${number}: ${runs.get(number)[0].path} and ${record.path}`);
                    errorCount += 1;
                } else {
                    overflow += 1;
                }
                continue;
            }
            runs.set(number, [record]);
        }
        if (overflow > 0) reasons.push(`and ${overflow} more archive naming/duplicate issue(s) not shown`);
        return runs;
    }

    function sortedKeys(map) {
        return [...map.keys()].sort((a, b) => a - b);
    }

    function groupVideos(videos, reasons, knownSegments) {
        let runs = new Map();
        const other = [];
        for (const record of videos) {
            const slash = record.path.lastIndexOf('/');
            const parent = slash === -1 ? '' : record.path.slice(0, slash);
            const match = RUN_DIR.exec(parent);
            if (parent === '') {
                if (!runs.has(0)) runs.set(0, []);
                runs.get(0).push(record);
            } else if (match) {
                const n = parseInt(match[1], 10);
                if (!runs.has(n)) runs.set(n, []);
                runs.get(n).push(record);
            } else {
                other.push(record.path);
            }
        }
        if (other.length) {
            reasons.push(`${other.length} mp4 files are outside the top level and run1…run${MAX_RUNS}/ (e.g. ${other[0]})`);
        }
        if (runs.has(0)) {
            if (runs.size > 1) {
                reasons.push('mp4 files exist both at the top level and inside run folders; pick one layout');
            } else {
                runs = new Map([[1, runs.get(0)]]);
            }
        }
        for (const number of sortedKeys(runs)) {
            const files = runs.get(number);
            if (files.length !== NUM_SEGMENTS) {
                reasons.push(`run${number} has ${files.length} mp4 files, expected exactly ${NUM_SEGMENTS}`);
            }
            const basenames = files.map(r => r.path.slice(r.path.lastIndexOf('/') + 1));
            const lowered = basenames.map(n => n.toLowerCase());
            if (new Set(lowered).size !== lowered.length) reasons.push(`run${number} has duplicate file names`);
            const tooBig = files.filter(r => r.size > MAX_VIDEO_BYTES).map(r => r.path);
            if (tooBig.length) {
                reasons.push(`${tooBig.length} videos in run${number} exceed ${Math.floor(MAX_VIDEO_BYTES / (1024 * 1024))} MiB (e.g. ${tooBig[0]})`);
            }
            if (knownSegments) {
                const present = new Set(basenames.filter(n => n.endsWith('.mp4')).map(n => n.slice(0, -4)));
                const badExtCase = basenames.filter(n => !n.endsWith('.mp4'));
                if (badExtCase.length) {
                    reasons.push(`run${number} has ${badExtCase.length} files with non-lowercase .mp4 extension (e.g. ${badExtCase[0]})`);
                }
                const missing = [...knownSegments].filter(s => !present.has(s)).sort(compareStr);
                const extra = [...present].filter(s => !knownSegments.has(s)).sort(compareStr);
                if (missing.length) {
                    reasons.push(`run${number} is missing ${missing.length} official segment(s) (e.g. ${missing.slice(0, 3).join(', ')})`);
                }
                if (extra.length) {
                    reasons.push(`run${number} has ${extra.length} unrecognized video name(s) (e.g. ${extra.slice(0, 3).map(n => `${n}.mp4`).join(', ')})`);
                }
            }
        }
        return runs;
    }

    function buildManifest(repo, commit, tree, expectedSha256, knownSegments) {
        const reasons = [];
        const groups = { video: [], archive: [] };
        const ignored = [];
        for (const entry of tree) {
            if (!isPlainObject(entry) || entry.type !== 'file') continue;
            const record = fileRecord(entry);
            const kind = classify(record.path);
            if (kind in groups) groups[kind].push(record);
            else ignored.push(record.path);
        }

        let runs = new Map();
        let kind = null;
        if (groups.video.length && groups.archive.length) {
            reasons.push('The dataset contains both archives (.tar/.zip) and loose .mp4 files; use one layout only');
        } else if (groups.archive.length) {
            kind = 'archive';
            runs = groupArchives(groups.archive, reasons);
        } else if (groups.video.length) {
            kind = 'files';
            runs = groupVideos(groups.video, reasons, knownSegments);
        } else {
            reasons.push('No .mp4, .tar, or .zip files found in the dataset');
        }

        const keys = sortedKeys(runs);
        if (runs.size && keys.some((k, i) => k !== i + 1)) {
            reasons.push(`Run numbers must be contiguous 1…n without gaps, found [${keys.join(', ')}]`);
        }
        if (runs.size > MAX_RUNS) reasons.push(`Found ${runs.size} runs, at most ${MAX_RUNS} runs are allowed`);

        let total = 0;
        for (const number of keys) {
            const size = runs.get(number).reduce((acc, r) => acc + r.size, 0);
            total += size;
            if (size > MAX_RUN_BYTES) {
                reasons.push(`run${number} is ${formatBytes(size)}, over the ${formatBytes(MAX_RUN_BYTES)} limit`);
            }
        }
        if (total > MAX_TOTAL_BYTES) {
            reasons.push(`All runs together are ${formatBytes(total)}, over the ${formatBytes(MAX_TOTAL_BYTES)} limit`);
        }

        for (const expected of expectedSha256 || []) {
            const wanted = expected.toLowerCase();
            const found = keys.some(n => runs.get(n).some(r => pyStr(r.sha256 === null ? '' : r.sha256).startsWith(wanted)));
            if (cpLen(wanted) < 8 || !found) reasons.push(`The sha256 given does not match any submitted file: ${expected}`);
        }

        return {
            schema: 1,
            repo,
            commit,
            ok: reasons.length === 0,
            reasons,
            layout: kind,
            runs: keys.map(number => ({
                run: number,
                kind,
                files: runs.get(number).slice().sort((a, b) => compareStr(a.path, b.path)),
            })),
            total_bytes: total,
            ignored: ignored.slice().sort(compareStr).slice(0, MAX_IGNORED_SAMPLE),
            ignored_count: ignored.length,
        };
    }

    /** Python f"{value:.2f}" of n / 1024**k, computed exactly (round half to even). */
    function fixed2(numBytes, power) {
        const d = 1024n ** BigInt(power);
        const scaled = BigInt(numBytes) * 100n;
        let q = scaled / d;
        const r = scaled % d;
        if (2n * r > d || (2n * r === d && q % 2n === 1n)) q += 1n;
        const whole = q / 100n;
        const frac = (q % 100n).toString().padStart(2, '0');
        return `${whole}.${frac}`;
    }

    function formatBytes(numBytes) {
        const n = Math.max(0, Math.floor(numBytes));
        const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
        for (let k = 0; k < units.length; k += 1) {
            if (n < 1024 ** (k + 1) || units[k] === 'TiB') {
                return k === 0 ? `${n} B` : `${fixed2(n, k)} ${units[k]}`;
            }
        }
        return `${numBytes} B`;
    }

    // ------------------------------------------------------------------
    // Browser-side courtesy limits (protect the public HF API)
    // ------------------------------------------------------------------

    class SlidingWindowRateLimiter {
        constructor(limit = 6, windowMs = 60000) {
            this.limit = limit;
            this.windowMs = windowMs;
            this.hits = [];
        }

        allow(now = Date.now()) {
            const cutoff = now - this.windowMs;
            while (this.hits.length && this.hits[0] <= cutoff) this.hits.shift();
            if (this.hits.length >= this.limit) {
                return [false, Math.max(1, (this.windowMs - (now - this.hits[0])) / 1000)];
            }
            this.hits.push(now);
            return [true, 0];
        }
    }

    class MetadataCache {
        constructor(ttlMs = 60000, maxItems = 32) {
            this.ttlMs = ttlMs;
            this.maxItems = maxItems;
            this.store = new Map();
        }

        get(key, now = Date.now()) {
            const item = this.store.get(key);
            if (!item) return null;
            if (now >= item.expires) {
                this.store.delete(key);
                return null;
            }
            this.store.delete(key);
            this.store.set(key, item);
            return item.value;
        }

        set(key, value, now = Date.now()) {
            this.store.delete(key);
            this.store.set(key, { expires: now + this.ttlMs, value });
            while (this.store.size > this.maxItems) this.store.delete(this.store.keys().next().value);
        }
    }

    function hintForReason(reason) {
        const low = reason.toLowerCase();
        if (low.includes('both archives')) return 'Keep either .tar/.zip archive(s) OR loose .mp4 files, not both.';
        if (low.includes('no .mp4, .tar, or .zip') || low.includes('no mp4, tar or zip')) {
            return 'Upload 125 <segment>.mp4 files (top-level or run1/..run3/) or 1–3 .tar/.zip archives.';
        }
        if (low.includes('outside the top level')) {
            return 'Place loose .mp4 files directly at the repo root (1 run) or inside run1/, run2/, run3/.';
        }
        if (low.includes('expected exactly 125') || low.includes('missing') || low.includes('unrecognized')) {
            return 'Each run must contain exactly the 125 official benchmark videos named <segment>.mp4.';
        }
        if (low.includes('without gaps')) return 'Number runs sequentially starting from run1 (e.g. run1, run2, run3).';
        if (low.includes('at most 3')) return 'Submit at most 3 runs (1–3 independent seeds).';
        if (low.includes('which run') || low.includes('two archives')) {
            return 'For multiple archives, include run1, run2, run3 clearly in each archive filename.';
        }
        if (low.includes('over the') || low.includes('exceed')) {
            return 'Limits: <= 64 MiB per video, <= 4 GiB per run, <= 12 GiB total.';
        }
        return 'Fix the dataset structure on Hugging Face and re-run pre-check.';
    }

    function check(status, label, detail, hint) {
        return { status, label, detail, hint: hint || '' };
    }

    /**
     * Full metadata-only pre-check. Resolves to { manifest, checks }.
     * options: { getter, endpoint, knownSegments (Set), rateLimiter, cache }
     */
    async function runDatasetPrecheck(datasetUrl, revision, options = {}) {
        const getter = options.getter || (url => getJson(url));
        const checks = [];
        let repo;
        let urlRev;
        try {
            [repo, urlRev] = parseDatasetUrl(datasetUrl);
        } catch (exc) {
            if (!(exc instanceof PrecheckError)) throw exc;
            checks.push(check('fail', 'Hugging Face Dataset URL', exc.message,
                'Use a public URL such as https://huggingface.co/datasets/<user>/<repo>'));
            return { manifest: null, checks };
        }

        const revClean = pyStrip(revision || '') || null;
        if (revClean && cpLen(revClean) > 100) {
            checks.push(check('fail', 'Revision / Commit', 'Revision exceeds the 100-character limit.',
                'Provide a short branch/tag name or 40-character commit SHA.'));
            return { manifest: null, checks };
        }
        if (revClean && urlRev && revClean !== urlRev) {
            checks.push(check('fail', 'Revision / Commit',
                `URL revision (${urlRev}) conflicts with the Revision field (${revClean}).`,
                'Leave the Revision box empty or make both match.'));
            return { manifest: null, checks };
        }
        const targetRev = revClean || urlRev || 'main';
        if (!REVISION.test(targetRev)) {
            checks.push(check('fail', 'Revision / Commit', `Revision ${pyRepr(targetRev)} contains disallowed characters.`,
                "Use letters, digits, '.', '_', or '-' only."));
            return { manifest: null, checks };
        }
        checks.push(check('pass', 'Hugging Face Dataset URL',
            `Parsed public dataset repository: ${repo} (requested revision: ${targetRev})`));

        const cacheKey = `${repo}\n${targetRev}`;
        let manifest = options.cache ? options.cache.get(cacheKey) : null;
        const fromCache = manifest !== null;
        if (manifest === null) {
            if (options.rateLimiter) {
                const [allowed, retryAfter] = options.rateLimiter.allow();
                if (!allowed) {
                    checks.push(check('fail', 'Pre-Check Rate Limit',
                        `Too many Hugging Face API lookups; please retry in ${Math.floor(retryAfter)} s.`,
                        'Wait a moment before running another pre-check.'));
                    return { manifest: null, checks };
                }
            }
            try {
                const commit = await resolveCommit(repo, targetRev, options.endpoint, getter);
                const tree = await listTree(repo, commit, options.endpoint, getter);
                manifest = buildManifest(repo, commit, tree, [], options.knownSegments || null);
            } catch (exc) {
                if (!(exc instanceof PrecheckError)) throw exc;
                checks.push(check('fail', 'Public HF API Metadata Fetch', exc.message,
                    'Make sure the dataset is public (not private/gated) and the branch/commit exists.'));
                return { manifest: null, checks };
            }
            if (options.cache && manifest.ok) options.cache.set(cacheKey, { ...manifest, ignored: [] });
        }

        checks.push(check('pass', 'Pinned Commit SHA',
            `Resolved to 40-char commit ${manifest.commit}` + (fromCache ? ' (cached)' : '')));

        if (manifest.ok) {
            const nRuns = manifest.runs.length;
            const totalStr = formatBytes(manifest.total_bytes);
            if (manifest.layout === 'files') {
                checks.push(check('pass', 'Layout & 125 Benchmark Segments',
                    `${nRuns} run(s) of loose .mp4 files — all ${NUM_SEGMENTS} official segment names matched, ` +
                    `total ${totalStr} (within limits).`));
            } else {
                const archiveList = manifest.runs
                    .map(r => `run${r.run}: ${r.files[0].path} (${formatBytes(r.files[0].size)})`).join(', ');
                checks.push(check('pass', 'Archive Layout & Size Limits',
                    `${nRuns} run archive(s) verified (${archiveList}), total ${totalStr}.`));
                checks.push(check('info', 'Archive Contents (Checked on Reference Server)',
                    'Metadata-only pre-check does not download archives. Inside each .tar/.zip, ' +
                    'ensure exactly 125 videos named <segment>.mp4 (<= 64 MiB each, H.264/HEVC/VP9/AV1, <= 60 s).'));
            }
        } else {
            const shown = manifest.reasons.slice(0, MAX_DISPLAY_REASONS);
            for (const reason of shown) {
                checks.push(check('fail', 'Dataset Structure / Limit Rule', reason, hintForReason(reason)));
            }
            const hidden = manifest.reasons.length - shown.length;
            if (hidden > 0) {
                checks.push(check('fail', 'Additional Dataset Issues', `and ${hidden} more rule violation(s) not shown.`,
                    'Fix the dataset structure on Hugging Face and re-run pre-check.'));
            }
        }
        return { manifest, checks };
    }

    // ------------------------------------------------------------------
    // issue_builder.py
    // ------------------------------------------------------------------

    function neutralize(val) {
        return val
            .replace(LEADING_HEADING, '$1\\$2')
            .replace(LEADING_CHECKBOX, '$1\\$2$3');
    }

    function cleanSingleLine(text, maxLen) {
        let val = (text || '').replace(/\r/g, ' ').replace(/\n/g, ' ');
        val = val.replace(CTRL_SINGLE, '');
        val = pyStrip(val.replace(PY_SPACE_RUN, ' '));
        val = cpSlice(val, maxLen);
        val = val.replace(/</g, '&lt;').replace(/>/g, '&gt;');
        val = neutralize(val);
        return val.replace(STANDALONE_MENTION, '`@$1`');
    }

    function sanitizeMultilineProse(text, maxLen) {
        let val = (text || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
        val = pyStrip(val.replace(CTRL_MULTI, ''));
        val = cpSlice(val, maxLen);
        val = val.split('```').join("'''");
        val = val.replace(/</g, '&lt;').replace(/>/g, '&gt;');
        val = neutralize(val);
        return val.replace(STANDALONE_MENTION, '`@$1`');
    }

    /** Python str.splitlines() (line boundaries incl. \v \f \x1c-\x1e \x85 \u2028 \u2029). */
    function splitLines(text) {
        if (!text) return [];
        const parts = text.split(/\r\n|[\n\r\x0b\x0c\x1c\x1d\x1e\x85\u2028\u2029]/);
        if (parts.length && parts[parts.length - 1] === '' &&
            /(?:\r\n|[\n\r\x0b\x0c\x1c\x1d\x1e\x85\u2028\u2029])$/.test(text)) {
            parts.pop();
        }
        return parts;
    }

    function sanitizeResultsBlock(text, maxLen = MAX_RESULTS_LEN) {
        let val = (text || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
        val = pyStrip(val.replace(CTRL_MULTI, ''));
        val = cpSlice(val, maxLen);
        const lines = splitLines(val).filter(ln => !pyStrip(ln).startsWith('```'));
        let cleaned = pyStrip(lines.join('\n'));
        cleaned = cleaned.split('```').join("'''");
        return neutralize(cleaned);
    }

    function validateOptionalLinks(rawLinks) {
        let val = (rawLinks || '').replace(/\r\n/g, ' ').replace(/\n/g, ' ');
        val = pyStrip(val.replace(CTRL_SINGLE, ''));
        if (!val) return [null, null];
        if (cpLen(val) > MAX_LINKS_LEN) return [null, `Paper/code links exceed the ${MAX_LINKS_LEN}-character limit.`];
        const tokens = val.split(new RegExp(`[${PY_SPACE},]+`))
            .filter(tok => pyStripChars(tok, ' ,;'))
            .map(tok => pyStripChars(tok, ' ,;'));
        if (!tokens.length) return [null, null];
        if (tokens.length > 4) return [null, 'Provide at most 4 links (paper, code, project page).'];
        const clean = [];
        for (const tok of tokens) {
            const parsed = urlsplit(tok);
            if (parsed.scheme !== 'https' || !parsed.netloc || !parsed.netloc.includes('.')) {
                return [null, `Invalid link ${pyRepr(tok)}: only valid https:// URLs are accepted.`];
            }
            if (parsed.username || parsed.password || /[<>"'()[\]`]/.test(tok)) {
                return [null, `Link contains disallowed characters: ${pyRepr(tok)}`];
            }
            clean.push(tok);
        }
        return [clean.join(' '), null];
    }

    /**
     * Python csv.DictReader over "\n".join(lines) (excel dialect, strict=False):
     * quoted fields may span lines, "" is an escaped quote, text after a closing
     * quote is kept, an unterminated quote runs to the end of the data.
     * Returns rows as Maps with Python dict semantics (duplicate keys: last wins).
     */
    function csvDictRows(text) {
        const rows = [];
        let row = [];
        let field = '';
        let state = 'start'; // start | plain | quoted | after_quote
        const endField = () => { row.push(field); field = ''; state = 'start'; };
        const endRow = () => { endField(); rows.push(row); row = []; };
        for (let i = 0; i < text.length; i += 1) {
            const ch = text[i];
            if (state === 'quoted') {
                if (ch === '"') state = 'after_quote';
                else field += ch;
            } else if (state === 'after_quote') {
                if (ch === '"') { field += '"'; state = 'quoted'; }
                else if (ch === ',') endField();
                else if (ch === '\n') endRow();
                else { field += ch; state = 'plain'; }
            } else if (ch === ',') {
                endField();
            } else if (ch === '\n') {
                endRow();
            } else if (ch === '"' && state === 'start') {
                state = 'quoted';
            } else {
                field += ch;
                state = 'plain';
            }
        }
        if (field !== '' || row.length || state !== 'start') endRow();
        const header = rows.length ? rows[0] : [];
        const out = [];
        for (const values of rows.slice(1)) {
            if (!values.length) continue;
            const d = new Map();
            header.forEach((key, i) => { if (i < values.length) d.set(key, values[i]); });
            if (header.length < values.length) d.set(null, values.slice(header.length));
            else for (const key of header.slice(values.length)) d.set(key, null);
            out.push(d);
        }
        return out;
    }

    function parseWoFromResults(resultsText, entryHint) {
        const text = sanitizeResultsBlock(resultsText || '');
        if (!text) return null;
        const lines = splitLines(text).map(ln => pyStrip(ln)).filter(ln => ln);
        const csvLines = lines.filter(ln => ln.includes(',') && !ln.startsWith('|'));

        // 1. CSV with header containing overall_score_mean
        if (csvLines.length >= 2 && csvLines[0].toLowerCase().includes('overall_score_mean')) {
            outer:
            for (const d of csvDictRows(csvLines.join('\n'))) {
                for (const [key, valS] of d) {
                    if (key && pyStrip(key).toLowerCase() === 'overall_score_mean' && valS !== null) {
                        if (typeof valS !== 'string') break outer; // list value: AttributeError path -> ends step 1
                        const val = pyFloat(valS);
                        if (val === null) break outer; // ValueError ends step 1
                        if (val >= 0 && val <= 1) return val;
                    }
                }
            }
        }

        // 2. Headerless model_summary CSV row: model,125,125,<WO>,...
        for (const ln of csvLines) {
            const parts = ln.split(',').map(p => pyStrip(p));
            if (parts.length >= 4 && pyIsDigit(parts[1]) && pyIsDigit(parts[2])) {
                const val = pyFloat(parts[3]);
                if (val !== null && val >= 0 && val <= 1) return val;
            }
        }

        // 3. Markdown table with a WO / overall column
        const tableLines = lines.filter(ln => ln.startsWith('|') && ln.endsWith('|'));
        if (tableLines.length >= 3) {
            const header = pyStripChars(tableLines[0], '|').split('|').map(c => pyStrip(c).toLowerCase());
            const woCol = header.findIndex(col => col.includes('wo') || col.includes('overall'));
            if (woCol !== -1) {
                for (const strict of [true, false]) {
                    for (const rowLn of tableLines.slice(2)) {
                        const cols = pyStripChars(rowLn, '|').split('|').map(c => pyStrip(c));
                        if (cols.length <= woCol) continue;
                        if (strict && entryHint && !cols[0].toLowerCase().includes(entryHint.toLowerCase())) continue;
                        const match = FLOAT_TOKEN.exec(cols[woCol]);
                        if (match) {
                            const val = pyFloat(match[1]);
                            if (val >= 0 && val <= 1) return val;
                        }
                    }
                }
            }
        }

        // 4. Labeled text like "WO 0.5257" or "overall_score_mean: 0.5257"
        const match = WO_LABELED.exec(text);
        if (match) {
            const val = pyFloat(match[1]);
            if (val >= 0 && val <= 1) return val;
        }
        return null;
    }

    function formatVideosField(manifest) {
        const pinnedUrl = `https://huggingface.co/datasets/${manifest.repo}/tree/${manifest.commit}`;
        if (manifest.layout === 'archive') {
            const parts = [];
            for (const run of manifest.runs || []) {
                const files = run.files || [];
                if (files.length && files[0].sha256) parts.push(`run${run.run} SHA256: ${files[0].sha256}`);
            }
            if (parts.length) return `${pinnedUrl} (${parts.join('; ')})`;
        }
        return pinnedUrl;
    }

    /** Python f"{wo:.4f}" for a float in [0, 1]. */
    function fixed4(value) {
        // Doubles that sit exactly on a .xxxx5 tie are odd multiples of 1/32;
        // Python rounds those half to even, toFixed rounds them up.
        if (Number.isInteger(value * 32) && !Number.isInteger(value * 16)) {
            let q = Math.floor(value * 10000);
            if (q % 2 === 1) q += 1;
            return `${Math.floor(q / 10000)}.${String(q % 10000).padStart(4, '0')}`;
        }
        return value.toFixed(4);
    }

    function validateSubmissionForm(form, board) {
        const checks = [];
        let ok = true;

        const entryRaw = pyStrip(form.entryName || '');
        let entryClean = null;
        try {
            entryClean = validateEntryName(entryRaw);
            const [boardOk, boardNote] = checkBoardCollision(entryClean, board);
            if (!boardOk) {
                ok = false;
                checks.push(check('fail', 'Entry Name', boardNote || 'Conflicts with an existing leaderboard entry.',
                    'Pick a unique model name that does not match an existing baseline.'));
            } else if (boardNote) {
                checks.push(check('info', 'Entry Name (Update Notice)', boardNote));
            } else {
                checks.push(check('pass', 'Entry Name', `Valid leaderboard name: ${entryClean}`));
            }
        } catch (exc) {
            if (!(exc instanceof PrecheckError)) throw exc;
            ok = false;
            checks.push(check('fail', 'Entry Name', exc.message, 'Example: NovaWorld-v1 (1–40 chars, letters/digits/._+-).'));
        }

        const orgClean = cleanSingleLine(form.organization, MAX_ORG_LEN);
        if (!orgClean) {
            ok = false;
            checks.push(check('fail', 'Organization or Team', 'Organization or team name is required.',
                'Enter your lab, company, or team name (up to 120 characters).'));
        } else if (cpLen(pyStrip(form.organization || '')) > MAX_ORG_LEN) {
            ok = false;
            checks.push(check('fail', 'Organization or Team', `Organization exceeds the ${MAX_ORG_LEN}-character limit.`,
                'Shorten the organization name.'));
        } else {
            checks.push(check('pass', 'Organization or Team', orgClean));
        }

        const rawResults = pyStrip(form.resultsText || '');
        let resultsClean;
        let wo;
        if (cpLen(rawResults) > MAX_RESULTS_LEN) {
            ok = false;
            wo = null;
            resultsClean = sanitizeResultsBlock(rawResults);
            checks.push(check('fail', 'Self-Reported Results (WO)',
                `Self-reported results exceed the ${MAX_RESULTS_LEN}-character limit.`,
                'Paste only your model_summary_*.csv row (or a short summary table).'));
        } else {
            resultsClean = sanitizeResultsBlock(rawResults);
            wo = parseWoFromResults(resultsClean, entryClean);
            if (wo === null) {
                ok = false;
                checks.push(check('fail', 'Self-Reported Results (WO)', 'Could not parse a self-reported WO score (0.0–1.0).',
                    'Paste your model_summary_*.csv row or enter e.g. overall_score_mean: 0.5120.'));
            } else {
                checks.push(check('pass', 'Self-Reported Results (WO)', `Parsed self-reported WO = ${fixed4(wo)}`));
            }
        }

        const rawMethod = pyStrip(form.methodText || '');
        const methodClean = sanitizeMultilineProse(rawMethod, MAX_METHOD_LEN);
        if (cpLen(methodClean) < 10) {
            ok = false;
            checks.push(check('fail', 'Method Description', 'Please provide a brief method description (at least 10 characters).',
                'State base model/checkpoint, training data, and how videos/candidates were generated.'));
        } else if (cpLen(rawMethod) > MAX_METHOD_LEN) {
            ok = false;
            checks.push(check('fail', 'Method Description', `Method description exceeds the ${MAX_METHOD_LEN}-character limit.`,
                'Keep the issue summary concise (<= 2000 characters) and link to your paper/code for full details.'));
        } else {
            checks.push(check('pass', 'Method Description', `Accepted (${cpLen(methodClean)} chars, sanitized for Markdown).`));
        }

        if (!TRAINING_OPTIONS.includes(form.trainingChoice)) {
            ok = false;
            checks.push(check('fail', 'Target-Bench Training Data', 'Select one of the official training-data declarations.',
                'Pick one of the three dropdown options.'));
        } else {
            checks.push(check('pass', 'Target-Bench Training Data', form.trainingChoice));
        }

        let candInt = null;
        const rawCand = form.candidates;
        if (rawCand !== null && rawCand !== undefined && pyStrip(String(rawCand)) !== '') {
            const f = typeof rawCand === 'number' ? rawCand : pyFloat(String(rawCand));
            if (f !== null && Number.isFinite(f) && Number.isInteger(f)) candInt = f;
        }
        if (candInt === null || candInt < MIN_CANDIDATES || candInt > MAX_CANDIDATES) {
            ok = false;
            checks.push(check('fail', 'Candidates per Segment', `Must be an integer between ${MIN_CANDIDATES} and ${MAX_CANDIDATES}.`,
                'Use 1 for standard single-sample generation.'));
        } else {
            checks.push(check('pass', 'Candidates per Segment',
                `N = ${candInt}` + (candInt === 1 ? ' (single-sample)' : ' (multi-candidate)')));
        }

        const [linksClean, linksErr] = validateOptionalLinks(form.linksText);
        if (linksErr) {
            ok = false;
            checks.push(check('fail', 'Paper / Code / Project Link', linksErr,
                'Leave blank or enter https:// URL(s) separated by spaces.'));
        } else if (linksClean) {
            checks.push(check('pass', 'Paper / Code / Project Link', linksClean));
        }

        const decls = [form.declNoGt, form.declComplete, form.declAllowEval];
        const allDecls = decls.every(Boolean);
        if (!allDecls) {
            ok = false;
            const missing = decls.filter(x => !x).length;
            checks.push(check('fail', 'Mandatory Declarations', `${missing} of 3 mandatory declarations are unchecked.`,
                'Review and tick all three declaration boxes before opening a GitHub issue.'));
        } else {
            checks.push(check('pass', 'Mandatory Declarations', 'All 3 declarations confirmed.'));
        }

        const cleaned = {
            entry: entryClean,
            organization: orgClean,
            results: resultsClean,
            self_reported_wo: wo,
            method: methodClean,
            training: form.trainingChoice,
            candidates: candInt,
            links: linksClean,
            declarations_ok: allDecls,
        };
        return { ok, cleaned, checks };
    }

    function buildIssueMarkdown(cleaned, manifest) {
        const videosLine = formatVideosField(manifest);
        const linksValue = cleaned.links || '_No response_';
        const declsMd = DECLARATIONS.map(line => `- [x] ${line}`).join('\n');
        return `### Entry name\n\n${cleaned.entry}\n\n` +
            `### Organization or team\n\n${cleaned.organization}\n\n` +
            `### Videos\n\n${videosLine}\n\n` +
            `### Self-reported results\n\n\`\`\`text\n${cleaned.results}\n\`\`\`\n\n` +
            `### Method\n\n${cleaned.method}\n\n` +
            `### Target-Bench data used for training\n\n${cleaned.training}\n\n` +
            `### Candidates per segment\n\n${cleaned.candidates}\n\n` +
            `### Paper, code or project page\n\n${linksValue}\n\n` +
            `### Declarations\n\n${declsMd}\n`;
    }

    function encodeIssueUrl(params) {
        return `https://github.com/${GITHUB_REPO}/issues/new?` +
            params.map(([k, v]) => `${pyQuote(k)}=${pyQuote(v)}`).join('&');
    }

    function buildGithubIssueUrls(cleaned, manifest) {
        const title = `${ISSUE_TITLE_PREFIX} ${cleaned.entry}`;
        const videosLine = formatVideosField(manifest);
        const markdownBody = buildIssueMarkdown(cleaned, manifest);
        const formParams = [
            ['template', ISSUE_TEMPLATE],
            ['title', title],
            ['entry', cleaned.entry],
            ['organization', cleaned.organization],
            ['videos', videosLine],
            ['results', cleaned.results],
            ['method', cleaned.method],
            ['training', cleaned.training],
            ['candidates', String(cleaned.candidates)],
        ];
        if (cleaned.links) formParams.push(['links', cleaned.links]);
        const rawFormUrl = encodeIssueUrl(formParams);
        const formUrlBytes = utf8Length(rawFormUrl);
        const formTooLong = formUrlBytes > MAX_GITHUB_URL_LEN;

        const mdParams = [['title', title], ['labels', ISSUE_LABEL], ['body', markdownBody]];
        const rawMarkdownUrl = encodeIssueUrl(mdParams);
        const markdownUrlBytes = utf8Length(rawMarkdownUrl);
        const markdownTooLong = markdownUrlBytes > MAX_GITHUB_URL_LEN;

        return {
            title,
            videos_field: videosLine,
            form_url: formTooLong ? null : rawFormUrl,
            form_too_long: formTooLong,
            form_url_bytes: formUrlBytes,
            markdown_url: markdownTooLong ? null : rawMarkdownUrl,
            markdown_too_long: markdownTooLong,
            markdown_url_bytes: markdownUrlBytes,
            markdown_body: markdownBody,
        };
    }

    /** True only for links this page may put into an href. */
    function isSafeIssueUrl(url) {
        return typeof url === 'string' && url.startsWith(ISSUE_URL_PREFIX) && !/[\s"'<>`\\]/.test(url);
    }

    return {
        NUM_SEGMENTS, MAX_RUNS, TRAINING_OPTIONS, DECLARATIONS, GITHUB_REPO, ISSUE_TEMPLATE, ISSUE_URL_PREFIX,
        PrecheckError, SlidingWindowRateLimiter, MetadataCache,
        pyRepr, pyQuote, urlsplit, formatBytes,
        validateEntryName, checkBoardCollision, parseDatasetUrl, getJson, resolveCommit, listTree,
        classify, fileRecord, groupArchives, groupVideos, buildManifest, hintForReason, runDatasetPrecheck,
        cleanSingleLine, sanitizeMultilineProse, sanitizeResultsBlock, validateOptionalLinks,
        parseWoFromResults, formatVideosField, validateSubmissionForm, buildIssueMarkdown,
        buildGithubIssueUrls, isSafeIssueUrl,
    };
}));
