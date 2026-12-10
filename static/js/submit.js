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

    function setStatus(kind, text) {
        els.status.className = `report-status is-${kind}`;
        els.status.textContent = text;
    }

    const STATUS_WORD = { pass: 'PASS', fail: 'FAIL', info: 'NOTE' };

    function renderChecks(checks) {
        const items = checks.map(item => {
            const li = document.createElement('li');
            const status = STATUS_WORD[item.status] ? item.status : 'info';
            li.className = `check-item is-${status}`;
            const badge = document.createElement('span');
            badge.className = 'check-badge';
            badge.textContent = STATUS_WORD[status];
            const label = document.createElement('strong');
            label.textContent = item.label;
            const detail = document.createElement('span');
            detail.className = 'check-detail';
            detail.textContent = item.detail;
            li.append(badge, label, detail);
            if (item.hint) {
                const hint = document.createElement('span');
                hint.className = 'check-hint';
                hint.textContent = item.hint;
                li.append(hint);
            }
            return li;
        });
        els.list.replaceChildren(...items);
    }

    function resetIssue(note) {
        els.issueNote.textContent = note;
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
            els.issueNote.textContent = 'Offline demo: this is what a passing submission produces. The issue link is disabled because the dataset is made up; run the pre-check on your own dataset to get a real link.';
        } else if (url && core.isSafeIssueUrl(url)) {
            els.issueLink.href = url;
            els.issueLink.classList.remove('is-disabled');
            els.issueLink.removeAttribute('aria-disabled');
            els.issueNote.textContent = bundle.form_url
                ? 'All checks passed. The link opens the official submission form on GitHub with your answers filled in; review it, tick the declarations there and submit.'
                : 'All checks passed. Your answers are too long for the form link, so this opens a plain issue with the same text and the leaderboard label.';
        } else {
            els.issueLink.removeAttribute('href');
            els.issueLink.classList.add('is-disabled');
            els.issueNote.textContent = 'All checks passed, but the issue text is too long for a link. Copy the issue text below and paste it into a new issue using the Leaderboard submission template.';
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
        els.runBtn.textContent = 'Checking…';
        setStatus('busy', options.demo ? 'Running the offline demo…' : 'Reading public Hugging Face metadata…');
        resetIssue('Waiting for the pre-check to finish.');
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
                setStatus('fail', 'Pre-check could not start.');
                resetIssue('Fix the failed items to get the issue link.');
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
                setStatus('pass', options.demo ? 'Demo passed (offline, nothing was fetched).' : 'All pre-checks passed.');
                showIssue(core.buildGithubIssueUrls(cleaned, manifest), Boolean(options.demo));
            } else {
                const failed = checks.filter(c => c.status === 'fail').length;
                setStatus('fail', `${failed} check${failed === 1 ? '' : 's'} failed. Fix ${failed === 1 ? 'it' : 'them'} and run the pre-check again.`);
                resetIssue('Fix the failed items above to get the pre-filled issue.');
            }
        } catch (exc) {
            renderChecks([{
                status: 'fail', label: 'Unexpected error',
                detail: 'The pre-check stopped unexpectedly. Nothing was submitted.',
                hint: 'Reload the page and try again; if it keeps failing, open an issue without the pre-check.',
            }]);
            setStatus('fail', 'Pre-check stopped.');
            resetIssue('Fix the failed items to get the issue link.');
            if (window.console) console.error(exc); // eslint-disable-line no-console
        } finally {
            busy = false;
            els.runBtn.disabled = false;
            els.runBtn.textContent = 'Run pre-check';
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
        setStatus('idle', 'Failing example loaded: it uses our own public baseline-video dataset. Run the pre-check to see the report.');
        els.list.replaceChildren(...initialReport.map(node => node.cloneNode(true)));
        resetIssue('When every check passes, a pre-filled submission issue appears here.');
    });
    els.clearBtn.addEventListener('click', () => {
        els.form.reset();
        els.candidates.value = '1';
        setStatus('idle', 'Ready. Fill in the form and run the pre-check.');
        els.list.replaceChildren(...initialReport.map(node => node.cloneNode(true)));
        resetIssue('When every check passes, a pre-filled submission issue appears here. Nothing is posted for you: you open and submit the issue yourself.');
    });
    els.copyBtn.addEventListener('click', async () => {
        const text = els.md.textContent;
        try {
            await navigator.clipboard.writeText(text);
            els.copyBtn.textContent = 'Copied';
        } catch (exc) {
            els.mdBox.open = true;
            const range = document.createRange();
            range.selectNodeContents(els.md);
            const selection = window.getSelection();
            selection.removeAllRanges();
            selection.addRange(range);
            els.copyBtn.textContent = 'Selected: press Ctrl+C';
        }
        setTimeout(() => { els.copyBtn.textContent = 'Copy issue text'; }, 2500);
    });

    // Warm the same-origin data so the first check is quick.
    loadSegments().catch(() => {});
    loadBoard().catch(() => {});
}());
