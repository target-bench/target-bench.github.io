/*
 * Target-Bench submission page: wires the form to TBSubmitCore.
 *
 * Safety rules for this file (checked in review):
 *  - text from the user or from any API reaches the DOM only through
 *    textContent / createElement, never innerHTML;
 *  - the only href this script sets is a GitHub "new issue" URL that passes
 *    TBSubmitCore.isSafeIssueUrl;
 *  - network requests go only to the public Hugging Face API (no token) and to
 *    this site's own JSON files; the page CSP enforces the same.
 */
(function () {
    'use strict';

    const core = window.TBSubmitCore;
    const BOARD_URL = 'resources/results/vggt_omega_leaderboard.json';
    const SEGMENTS_URL = 'static/data/segments.json';
    const FAILING_EXAMPLE = {
        dataset: 'https://huggingface.co/datasets/target-bench/wm_videos',
        revision: '',
        entry: 'My-World-Model-v1',
        organization: 'Example Robotics Lab',
        results: 'model,num_segments,num_valid,overall_score_mean,ade_mean,fde_mean,miss_rate_mean,se_mean,ac_mean\nMy-World-Model-v1,125,125,0.5120,0.3800,0.8500,7.50,0.4200,0.8600',
        method: 'Example only: this public dataset holds the baseline videos of many models in one repository, so the layout check fails on purpose.',
        training: 'None (zero-shot)',
        candidates: '1',
        links: '',
        decl: [true, true, true],
    };
    const DEMO = {
        dataset: 'https://huggingface.co/datasets/example-user/my-world-model-videos',
        revision: '',
        entry: 'My-World-Model-v1',
        organization: 'Example Robotics Lab',
        results: 'model,num_segments,num_valid,overall_score_mean,ade_mean,fde_mean,miss_rate_mean,se_mean,ac_mean\nMy-World-Model-v1,125,125,0.5120,0.3800,0.8500,7.50,0.4200,0.8600',
        method: 'Fine-tuned from an open image-to-video model on our own navigation videos; one sample per segment with a fixed seed. (Offline demo text.)',
        training: 'None (zero-shot)',
        candidates: '1',
        links: 'https://arxiv.org/abs/0000.00000',
        decl: [true, true, true],
    };

    const rateLimiter = new core.SlidingWindowRateLimiter(6, 60000);
    const cache = new core.MetadataCache(60000, 32);

    const $ = id => document.getElementById(id);
    const els = {
        form: $('submit-form'),
        dataset: $('f-dataset'),
        revision: $('f-revision'),
        entry: $('f-entry'),
        org: $('f-org'),
        results: $('f-results'),
        method: $('f-method'),
        training: $('f-training'),
        candidates: $('f-candidates'),
        links: $('f-links'),
        declGt: $('f-decl-gt'),
        declComplete: $('f-decl-complete'),
        declEval: $('f-decl-eval'),
        runBtn: $('run-btn'),
        clearBtn: $('clear-btn'),
        demoPass: $('demo-pass'),
        demoFail: $('demo-fail'),
        status: $('report-status'),
        list: $('report-list'),
        issueNote: $('issue-note'),
        issueActions: $('issue-actions'),
        issueLink: $('issue-form-link'),
        copyBtn: $('copy-md'),
        mdBox: $('issue-md-box'),
        md: $('issue-md'),
    };
    const initialReport = Array.from(els.list.children).map(node => node.cloneNode(true));

    let segmentsPromise = null;
    let boardPromise = null;
    let busy = false;

    async function fetchSameOrigin(url) {
        const response = await fetch(url, { credentials: 'same-origin', cache: 'no-cache' });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return response.json();
    }

    function loadSegments() {
        if (!segmentsPromise) {
            segmentsPromise = fetchSameOrigin(SEGMENTS_URL).then(list => {
                if (!Array.isArray(list) || list.length !== core.NUM_SEGMENTS || !list.every(s => typeof s === 'string')) {
                    throw new Error('bad segment list');
                }
                return new Set(list);
            });
            segmentsPromise.catch(() => { segmentsPromise = null; });
        }
        return segmentsPromise;
    }

    function loadBoard() {
        if (!boardPromise) {
            boardPromise = fetchSameOrigin(BOARD_URL).then(board => {
                if (!board || typeof board !== 'object' || !Array.isArray(board.rows)) throw new Error('bad board');
                return board;
            });
            boardPromise.catch(() => { boardPromise = null; });
        }
        return boardPromise;
    }

    /** Lone UTF-16 surrogates cannot be URL-encoded; replace them like a well-formed string would. */
    function wellFormed(text) {
        const s = String(text || '');
        return typeof s.toWellFormed === 'function' ? s.toWellFormed() : s.replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, '\ufffd');
    }

    function readForm() {
        return {
            dataset: wellFormed(els.dataset.value),
            revision: wellFormed(els.revision.value),
            entryName: wellFormed(els.entry.value),
            organization: wellFormed(els.org.value),
            resultsText: wellFormed(els.results.value),
            methodText: wellFormed(els.method.value),
            trainingChoice: els.training.value,
            candidates: wellFormed(els.candidates.value),
            linksText: wellFormed(els.links.value),
            declNoGt: els.declGt.checked,
            declComplete: els.declComplete.checked,
            declAllowEval: els.declEval.checked,
        };
    }

    function fillForm(preset) {
        els.dataset.value = preset.dataset;
        els.revision.value = preset.revision;
        els.entry.value = preset.entry;
        els.org.value = preset.organization;
        els.results.value = preset.results;
        els.method.value = preset.method;
        els.training.value = preset.training;
        els.candidates.value = preset.candidates;
        els.links.value = preset.links;
        [els.declGt.checked, els.declComplete.checked, els.declEval.checked] = preset.decl;
    }

    // English / Chinese (static/js/lang.js). Texts are kept as [en, zh] and re-rendered when the
    // visitor switches. Check details from the pre-check core stay in English (they are the same
    // messages as in the issue); only their titles and this page's own texts are translated.
    const L = (en, zh) => (window.TBLang ? window.TBLang.t(en, zh) : en);
    const LABEL_ZH = {
        'Additional Dataset Issues': '数据集的其他问题',
        'Archive Contents (Checked on Reference Server)': '压缩包内容（在我们的参考机器上再查）',
        'Archive Layout & Size Limits': '压缩包结构和大小限制',
        'Candidates per Segment': '每个片段的候选数',
        'Dataset Structure / Limit Rule': '数据集结构 / 大小规则',
        'Entry Name (Update Notice)': '条目名称（更新已有条目）',
        'Entry Name': '条目名称',
        'Hugging Face Dataset URL': 'Hugging Face 数据集链接',
        'Layout & 125 Benchmark Segments': '目录结构和 125 个评测片段',
        'Mandatory Declarations': '三条声明',
        'Method Description': '方法说明',
        'Organization or Team': '机构或团队',
        'Paper / Code / Project Link': '论文 / 代码 / 主页链接',
        'Pinned Commit SHA': '固定的 commit',
        'Pre-Check Rate Limit': '预检次数限制',
        'Public HF API Metadata Fetch': '读取 Hugging Face 公开信息',
        'Revision / Commit': '版本 / commit',
        'Self-Reported Results (WO)': '自测结果（WO）',
        'Target-Bench Training Data': 'Target-Bench 训练数据',
        'Website data': '网站数据',
        'Offline demo': '离线演示',
        'Unexpected error': '意外出错',
    };
    // This page's own check texts (the core's messages are not listed and stay English)
    const TEXT_ZH = {
        'Could not load the segment list or the current leaderboard from this website.': '没能从本网站加载片段列表或当前排行榜。',
        'Reload the page and try again.': '刷新页面再试一次。',
        'Made-up dataset example-user/my-world-model-videos with the 125 official names; no request was sent.':
            '虚构的数据集 example-user/my-world-model-videos，里面是 125 个官方片段名；没有发出任何网络请求。',
        'The pre-check stopped unexpectedly. Nothing was submitted.': '预检意外中断了，什么都没有提交。',
        'Reload the page and try again; if it keeps failing, open an issue without the pre-check.':
            '刷新页面再试一次；如果一直不行，可以不预检，直接开 issue。',
    };
    const zhText = text => (TEXT_ZH[text] ? L(text, TEXT_ZH[text]) : text);
    let lastStatus = null;
    let lastNote = null;
    let lastChecks = null;

    function setStatus(kind, en, zh) {
        lastStatus = [kind, en, zh || en];
        els.status.className = `report-status is-${kind}`;
        els.status.textContent = L(en, zh || en);
    }

    const STATUS_WORD = { pass: ['PASS', '通过'], fail: ['FAIL', '没通过'], info: ['NOTE', '提示'] };

    function renderChecks(checks) {
        lastChecks = checks;
        const items = checks.map(item => {
            const li = document.createElement('li');
            const status = STATUS_WORD[item.status] ? item.status : 'info';
            li.className = `check-item is-${status}`;
            const badge = document.createElement('span');
            badge.className = 'check-badge';
            badge.textContent = L(...STATUS_WORD[status]);
            const label = document.createElement('strong');
            label.textContent = LABEL_ZH[item.label] ? L(item.label, LABEL_ZH[item.label]) : item.label;
            const detail = document.createElement('span');
            detail.className = 'check-detail';
            detail.textContent = zhText(item.detail);
            li.append(badge, label, detail);
            if (item.hint) {
                const hint = document.createElement('span');
                hint.className = 'check-hint';
                hint.textContent = zhText(item.hint);
                li.append(hint);
            }
            return li;
        });
        els.list.replaceChildren(...items);
    }

    function setNote(en, zh) {
        lastNote = [en, zh || en];
        els.issueNote.textContent = L(en, zh || en);
    }

    function resetIssue(en, zh) {
        setNote(en, zh);
        els.issueActions.hidden = true;
        els.issueLink.removeAttribute('href');
        els.mdBox.hidden = true;
        els.mdBox.open = false;
        els.md.textContent = '';
    }

    function showIssue(bundle, demo) {
        els.md.textContent = bundle.markdown_body;
        els.mdBox.hidden = false;
        els.issueActions.hidden = false;
        const url = bundle.form_url || bundle.markdown_url;
        if (demo) {
            els.issueLink.removeAttribute('href');
            els.issueLink.classList.add('is-disabled');
            els.issueLink.setAttribute('aria-disabled', 'true');
            setNote('Offline demo: this is what a passing submission produces. The issue link is disabled because the dataset is made up; run the pre-check on your own dataset to get a real link.',
                '离线演示：通过的投稿就会得到这样的结果。因为数据集是虚构的，issue 链接点不了；用你自己的数据集跑一遍预检，就能拿到真正的链接。');
        } else if (url && core.isSafeIssueUrl(url)) {
            els.issueLink.href = url;
            els.issueLink.classList.remove('is-disabled');
            els.issueLink.removeAttribute('aria-disabled');
            if (bundle.form_url) {
                setNote('All checks passed. The link opens the official submission form on GitHub with your answers filled in; review it, tick the declarations there and submit.',
                    '全部通过！点下面的按钮会打开 GitHub 上的官方投稿表单，你填的内容都已经带进去了；检查一遍，在那边勾上声明，再提交。');
            } else {
                setNote('All checks passed. Your answers are too long for the form link, so this opens a plain issue with the same text and the leaderboard label.',
                    '全部通过！你填的内容太长，放不进表单链接，所以会打开一个普通 issue，内容一样，也带着 leaderboard 标签。');
            }
        } else {
            els.issueLink.removeAttribute('href');
            els.issueLink.classList.add('is-disabled');
            setNote('All checks passed, but the issue text is too long for a link. Copy the issue text below and paste it into a new issue using the Leaderboard submission template.',
                '全部通过，但 issue 内容太长，没法放进链接。请复制下面的 issue 内容，在 GitHub 上用 Leaderboard submission 模板新建一个 issue 粘进去。');
        }
    }

    /** Offline demo: the real pipeline, fed with a made-up public dataset (no request is sent). */
    function offlineGetter(segments) {
        const commit = '0123456789abcdef0123456789abcdef01234567';
        const hex = (i, len) => (i.toString(16).padStart(8, '0') + 'a'.repeat(len)).slice(0, len);
        return async url => {
            if (url.includes('/revision/')) return [{ id: 'example-user/my-world-model-videos', sha: commit, private: false, gated: false }, null];
            const tree = [{ type: 'file', path: 'README.md', size: 812, oid: 'b'.repeat(40) }];
            [...segments].sort().forEach((seg, i) => {
                tree.push({
                    type: 'file', path: `${seg}.mp4`, size: 3_000_000 + i * 7919, oid: hex(i, 40),
                    lfs: { oid: hex(i + 1000, 64), size: 3_000_000 + i * 7919, pointerSize: 132 },
                });
            });
            return [tree, null];
        };
    }

    async function runPrecheck(options = {}) {
        if (busy) return;
        busy = true;
        els.runBtn.disabled = true;
        els.runBtn.textContent = L('Checking…', '检查中…');
        if (options.demo) setStatus('busy', 'Running the offline demo…', '正在跑离线演示…');
        else setStatus('busy', 'Reading public Hugging Face metadata…', '正在读取 Hugging Face 上的公开信息…');
        resetIssue('Waiting for the pre-check to finish.', '等预检跑完。');
        try {
            let segments;
            let board;
            try {
                [segments, board] = await Promise.all([loadSegments(), loadBoard()]);
            } catch (exc) {
                renderChecks([{
                    status: 'fail', label: 'Website data',
                    detail: 'Could not load the segment list or the current leaderboard from this website.',
                    hint: 'Reload the page and try again.',
                }]);
                setStatus('fail', 'Pre-check could not start.', '预检没能开始。');
                resetIssue('Fix the failed items to get the issue link.', '把没通过的项改好，才能拿到 issue 链接。');
                return;
            }
            const form = readForm();
            const precheckOptions = options.demo
                ? { getter: offlineGetter(segments), knownSegments: segments }
                : { knownSegments: segments, rateLimiter, cache };
            const { manifest, checks: dsChecks } = await core.runDatasetPrecheck(form.dataset, form.revision, precheckOptions);
            const { ok: formOk, cleaned, checks: formChecks } = core.validateSubmissionForm(form, board);
            const checks = dsChecks.concat(formChecks);
            if (options.demo) {
                checks.unshift({
                    status: 'info', label: 'Offline demo',
                    detail: 'Made-up dataset example-user/my-world-model-videos with the 125 official names; no request was sent.',
                    hint: '',
                });
            }
            renderChecks(checks);
            if (window.matchMedia && window.matchMedia('(max-width: 900px)').matches) {
                els.status.scrollIntoView({ behavior: 'smooth', block: 'start' });
            }
            const overallOk = Boolean(manifest && manifest.ok && formOk);
            if (overallOk) {
                if (options.demo) setStatus('pass', 'Demo passed (offline, nothing was fetched).', '演示通过（离线，没有联网）。');
                else setStatus('pass', 'All pre-checks passed.', '预检全部通过。');
                showIssue(core.buildGithubIssueUrls(cleaned, manifest), Boolean(options.demo));
            } else {
                const failed = checks.filter(c => c.status === 'fail').length;
                setStatus('fail', `${failed} check${failed === 1 ? '' : 's'} failed. Fix ${failed === 1 ? 'it' : 'them'} and run the pre-check again.`,
                    `有 ${failed} 项没通过，改好后再跑一次预检。`);
                resetIssue('Fix the failed items above to get the pre-filled issue.', '把上面没通过的项改好，就能拿到填好的 issue。');
            }
        } catch (exc) {
            renderChecks([{
                status: 'fail', label: 'Unexpected error',
                detail: 'The pre-check stopped unexpectedly. Nothing was submitted.',
                hint: 'Reload the page and try again; if it keeps failing, open an issue without the pre-check.',
            }]);
            setStatus('fail', 'Pre-check stopped.', '预检中断了。');
            resetIssue('Fix the failed items to get the issue link.', '把没通过的项改好，才能拿到 issue 链接。');
            if (window.console) console.error(exc); // eslint-disable-line no-console
        } finally {
            busy = false;
            els.runBtn.disabled = false;
            els.runBtn.textContent = L('Run pre-check', '开始预检');
        }
    }

    els.form.addEventListener('submit', event => {
        event.preventDefault();
        runPrecheck();
    });
    els.demoPass.addEventListener('click', () => {
        fillForm(DEMO);
        runPrecheck({ demo: true });
    });
    els.demoFail.addEventListener('click', () => {
        fillForm(FAILING_EXAMPLE);
        setStatus('idle', 'Failing example loaded: it uses our own public baseline-video dataset. Run the pre-check to see the report.',
            '已填好一个不通过的例子：用的是我们自己公开的基线视频数据集。点“开始预检”看报告。');
        els.list.replaceChildren(...initialReport.map(node => node.cloneNode(true)));
        lastChecks = null;
        resetIssue('When every check passes, a pre-filled submission issue appears here.', '所有检查都通过后，这里会出现一个已经填好的投稿 issue。');
    });
    els.clearBtn.addEventListener('click', () => {
        els.form.reset();
        els.candidates.value = '1';
        setStatus('idle', 'Ready. Fill in the form and run the pre-check.', '准备好了。填好表单，点“开始预检”。');
        els.list.replaceChildren(...initialReport.map(node => node.cloneNode(true)));
        lastChecks = null;
        resetIssue('When every check passes, a pre-filled submission issue appears here. Nothing is posted for you: you open and submit the issue yourself.',
            '所有检查都通过后，这里会出现一个已经填好的投稿 issue。我们不会替你发任何东西，issue 由你自己打开、自己提交。');
    });
    els.copyBtn.addEventListener('click', async () => {
        const text = els.md.textContent;
        try {
            await navigator.clipboard.writeText(text);
            els.copyBtn.textContent = L('Copied', '已复制');
        } catch (exc) {
            els.mdBox.open = true;
            const range = document.createRange();
            range.selectNodeContents(els.md);
            const selection = window.getSelection();
            selection.removeAllRanges();
            selection.addRange(range);
            els.copyBtn.textContent = L('Selected: press Ctrl+C', '已选中，按 Ctrl+C 复制');
        }
        setTimeout(() => { els.copyBtn.textContent = L('Copy issue text', '复制 issue 内容'); }, 2500);
    });

    // Re-render this page's dynamic texts when the visitor switches the language.
    if (window.TBLang) {
        window.TBLang.onChange(() => {
            if (lastStatus) setStatus(...lastStatus);
            if (lastNote) setNote(...lastNote);
            if (lastChecks) renderChecks(lastChecks);
            if (els.runBtn.childElementCount === 0) {
                els.runBtn.textContent = busy ? L('Checking…', '检查中…') : L('Run pre-check', '开始预检');
            }
            if (els.copyBtn.childElementCount === 0) els.copyBtn.textContent = L('Copy issue text', '复制 issue 内容');
        });
    }

    // Warm the same-origin data so the first check is quick.
    loadSegments().catch(() => {});
    loadBoard().catch(() => {});
}());
