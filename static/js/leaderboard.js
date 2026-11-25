const leaderboardState = {
    rows: [],
    sortKey: 'overall_score_mean',
    direction: 'desc'
};

const lowerIsBetter = new Set(['ade_mean', 'fde_mean', 'miss_rate_mean']);

const linkLabels = { videos: 'videos', code: 'code', paper: 'paper', project: 'project' };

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
        return `<strong>${name}<span class="model-reference-label">ground-truth</span></strong>`;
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
                ? `<a class="model-tag" href="${source}" target="_blank" rel="noopener" title="As described by the submitter (opens the source)">${label}</a>`
                : `<span class="model-tag">${label}</span>`;
        })
        .join('');

    const details = [];
    if (row.organization) details.push(escapeHtml(row.organization));
    if (row.note) details.push(escapeHtml(row.note));
    Object.keys(linkLabels).forEach(key => {
        const url = safeUrl(links[key]);
        if (url) details.push(`<a href="${url}" target="_blank" rel="noopener">${linkLabels[key]}</a>`);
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
                <td ${reference ? 'class="reference-rank" aria-label="Unranked reference"' : ''}>${reference ? '' : `<span class="rank-medal rank-${rank}">${rank}</span>`}</td>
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
        const rankedModels = data.rows.filter(row => row.model !== 'gt_videos').length;
        const updated = data.updated ? `updated ${data.updated}` : data.generated_at;
        document.getElementById('leaderboard-meta').textContent =
            `${rankedModels} ranked models + ground-truth · ${data.num_segments} benchmark segments · ${updated}`;
        renderLeaderboard();
    })
    .catch(error => {
        console.error('Unable to load leaderboard:', error);
        document.getElementById('leaderboard-body').innerHTML =
            '<tr><td colspan="8" class="leaderboard-status">Evaluation is running. Results will appear here when complete.</td></tr>';
        document.getElementById('leaderboard-meta').textContent = 'Evaluation in progress';
    });
