const leaderboardState = {
    rows: [],
    sortKey: 'overall_score_mean',
    direction: 'desc'
};

const lowerIsBetter = new Set(['ade_mean', 'fde_mean', 'miss_rate_mean']);

// English / Chinese (static/js/lang.js); falls back to English when the switch is not loaded
const lbText = (en, zh) => (window.TBLang ? window.TBLang.t(en, zh) : en);
const linkLabels = {
    videos: ['videos', '视频'], code: ['code', '代码'], paper: ['paper', '论文'], project: ['project', '主页'],
};
let leaderboardData = null;

function formatMetric(value, digits = 3) {
    const number = Number(value);
    return Number.isFinite(number) ? number.toFixed(digits) : '—';
}

// Entry names, organisations and links can come from community submissions,
// so nothing from the results file is inserted into the page unescaped.
function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, character => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[character]));
}

function safeUrl(value) {
    return typeof value === 'string' && /^https:\/\//.test(value) ? escapeHtml(value) : null;
}

function renderModelCell(row, reference) {
    const name = escapeHtml(row.model);
    if (reference) {
        return `<strong>${name}<span class="model-reference-label">${lbText('ground-truth', '真实视频')}</span></strong>`;
    }

    const links = row.links || {};
    const submission = safeUrl(links.submission);
    const title = submission
        ? `<a class="model-link" href="${submission}" target="_blank" rel="noopener"><strong>${name}</strong></a>`
        : `<strong>${name}</strong>`;
    // A tag is a plain label or { label, url }; the url points at the place where the
    // submitter describes the setting, so the tag can be traced to its source.
    const tags = (Array.isArray(row.tags) ? row.tags : [])
        .map(tag => {
            const label = escapeHtml(typeof tag === 'string' ? tag : tag.label);
            const source = typeof tag === 'string' ? null : safeUrl(tag.url);
            return source
                ? `<a class="model-tag" href="${source}" target="_blank" rel="noopener" title="${lbText('As described by the submitter (opens the source)', '投稿人自己写的说明（点开看出处）')}">${label}</a>`
                : `<span class="model-tag">${label}</span>`;
        })
        .join('');

    const details = [];
    if (row.organization) details.push(escapeHtml(row.organization));
    if (row.note) details.push(escapeHtml(row.note));
    Object.keys(linkLabels).forEach(key => {
        const url = safeUrl(links[key]);
        if (url) details.push(`<a href="${url}" target="_blank" rel="noopener">${lbText(...linkLabels[key])}</a>`);
    });
    const subline = details.length ? `<span class="model-sub">${details.join(' · ')}</span>` : '';

    return `${title}${tags}${subline}`;
}

function renderLeaderboard() {
    const body = document.getElementById('leaderboard-body');
    const { sortKey, direction } = leaderboardState;
    const referenceRow = leaderboardState.rows.find(row => row.model === 'gt_videos');
    const modelRows = leaderboardState.rows.filter(row => row.model !== 'gt_videos');
    const rankByModel = new Map(
        [...modelRows]
            .sort((a, b) => Number(b.overall_score_mean) - Number(a.overall_score_mean))
            .map((row, index) => [row.model, index + 1])
    );
    modelRows.sort((a, b) => {
        const left = sortKey === 'model' ? a[sortKey].toLowerCase() : Number(a[sortKey]);
        const right = sortKey === 'model' ? b[sortKey].toLowerCase() : Number(b[sortKey]);
        if (left === right) return 0;
        const comparison = left < right ? -1 : 1;
        return direction === 'asc' ? comparison : -comparison;
    });
    const rows = referenceRow ? [referenceRow, ...modelRows] : modelRows;

    body.innerHTML = rows.map(row => {
        const reference = row.model === 'gt_videos';
        const rank = rankByModel.get(row.model);
        return `
            <tr class="${reference ? 'is-reference' : ''}">
                <td ${reference ? `class="reference-rank" aria-label="${lbText('Unranked reference', '参照，不排名')}"` : ''}>${reference ? '' : `<span class="rank-medal rank-${rank}">${rank}</span>`}</td>
                <td>${renderModelCell(row, reference)}</td>
                <td><strong>${formatMetric(row.overall_score_mean)}</strong></td>
                <td>${formatMetric(row.ade_mean)}</td>
                <td>${formatMetric(row.fde_mean)}</td>
                <td>${formatMetric(row.miss_rate_mean, 1)}%</td>
                <td>${formatMetric(row.se_mean)}</td>
                <td>${formatMetric(row.ac_mean)}</td>
            </tr>`;
    }).join('');

    document.querySelectorAll('.leaderboard-table th button').forEach(button => {
        button.classList.toggle('active-sort', button.dataset.sort === sortKey);
    });
}

document.querySelectorAll('.leaderboard-table th button').forEach(button => {
    button.addEventListener('click', () => {
        const key = button.dataset.sort;
        if (leaderboardState.sortKey === key) {
            leaderboardState.direction = leaderboardState.direction === 'asc' ? 'desc' : 'asc';
        } else {
            leaderboardState.sortKey = key;
            leaderboardState.direction = lowerIsBetter.has(key) || key === 'model' ? 'asc' : 'desc';
        }
        renderLeaderboard();
    });
});

fetch('resources/results/vggt_omega_leaderboard.json')
    .then(response => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return response.json();
    })
    .then(data => {
        leaderboardState.rows = data.rows;
        leaderboardData = data;
        renderMeta();
        renderLeaderboard();
    })
    .catch(error => {
        console.error('Unable to load leaderboard:', error);
        leaderboardData = 'error';
        renderMeta();
    });

function renderMeta() {
    const meta = document.getElementById('leaderboard-meta');
    if (leaderboardData === 'error') {
        document.getElementById('leaderboard-body').innerHTML =
            `<tr><td colspan="8" class="leaderboard-status">${lbText('Evaluation is running. Results will appear here when complete.', '评测还在跑，跑完结果会显示在这里。')}</td></tr>`;
        meta.textContent = lbText('Evaluation in progress', '评测进行中');
        return;
    }
    if (!leaderboardData) return;
    const data = leaderboardData;
    const rankedModels = data.rows.filter(row => row.model !== 'gt_videos').length;
    const updated = data.updated ? lbText(`updated ${data.updated}`, `更新于 ${data.updated}`) : data.generated_at;
    meta.textContent = lbText(
        `${rankedModels} ranked models + ground-truth · ${data.num_segments} benchmark segments · ${updated}`,
        `${rankedModels} 个上榜模型 + 真实视频参照 · ${data.num_segments} 个评测片段 · ${updated}`,
    );
}

if (window.TBLang) {
    window.TBLang.onChange(() => {
        renderMeta();
        if (leaderboardData && leaderboardData !== 'error') renderLeaderboard();
    });
}
