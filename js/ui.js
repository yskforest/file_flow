// FileFlow — UI Layer
(function () {
    const { $, formatBytes, Icons, Glob, FS, escapeHtml, escapeAttr, csvEscape, bomTextBlob, downloadBlob } = FileFlow.utils;
    const State = FileFlow.state;

    // =====================
    //  Status Toast
    // =====================

    let hideTimeout = null;
    let showToken = 0;
    const Status = {
        show(msg, isLoading = false) {
            clearTimeout(hideTimeout);
            const token = ++showToken;
            const toast = $('status-toast'), text = $('status-text');
            if (!toast || !text) return;
            text.textContent = msg;
            toast.classList.remove('hidden');
            const spinner = toast.querySelector('.spinner');
            if (spinner) spinner.style.display = isLoading ? 'block' : 'none';
            if (!isLoading) hideTimeout = setTimeout(() => { if (token === showToken) toast.classList.add('hidden'); }, 3000);
        },
        hide(delay = 0) {
            clearTimeout(hideTimeout);
            const token = showToken;
            const toast = $('status-toast');
            if (!toast) return;
            delay > 0 ? (hideTimeout = setTimeout(() => { if (token === showToken) toast.classList.add('hidden'); }, delay)) : toast.classList.add('hidden');
        },
        error(msg) { Status.show(`Error: ${msg}`); }
    };

    let operationActive = false;
    async function runOperation(task) {
        if (operationActive) return;
        operationActive = true;
        const controls = [...document.querySelectorAll('header button, .toolbar button, .toolbar input, #settings-modal input, #settings-modal textarea, #vcxproj-execute-btn')];
        const previous = controls.map(control => control.disabled);
        controls.forEach(control => { control.disabled = true; });
        try { return await task(); }
        finally {
            controls.forEach((control, index) => { control.disabled = previous[index]; });
            operationActive = false;
        }
    }

    // =====================
    //  Modal Factory
    // =====================

    let escBound = false;
    function createModal(id, title, bodyHTML) {
        const { escapeHtml } = FileFlow.utils;
        let modal = $(id);
        if (!modal) {
            modal = document.createElement('div');
            modal.id = id;
            modal.className = 'modal hidden';
            document.body.appendChild(modal);
        }
        modal.innerHTML = `
            <div class="modal-content">
                <div class="modal-header">
                    <h3>${escapeHtml(title)}</h3>
                    <button class="icon-btn close-modal-btn">${Icons.close}</button>
                </div>
                <div class="modal-body">${bodyHTML}</div>
            </div>`;
        const close = () => modal.classList.add('hidden');
        modal.querySelector('.close-modal-btn').addEventListener('click', close);
        modal.addEventListener('click', e => { if (e.target === modal) close(); });
        if (!escBound) {
            escBound = true;
            document.addEventListener('keydown', e => {
                if (e.key === 'Escape') {
                    document.querySelectorAll('.modal').forEach(m => m.classList.add('hidden'));
                    const gf = document.getElementById('grid-filter-menu');
                    if (gf) gf.classList.add('hidden');
                }
            });
        }
        return modal;
    }

    function initModals() {
        createModal('settings-modal', 'Settings', `
            <div class="setting-group">
                <h4>Action Mode</h4>
                <label class="setting-item radio"><input type="radio" name="action-mode" value="md" checked><span>Add .md extension</span></label>
                <label class="setting-item radio"><input type="radio" name="action-mode" value="txt"><span>Add .txt extension</span></label>
                <label class="setting-item radio"><input type="radio" name="action-mode" value="detect"><span>Detect Info (Encoding/EOL)</span></label>
            </div>
            <div class="setting-group">
                <h4>Filters &amp; Display</h4>
                <label class="setting-item"><input type="checkbox" id="exclude-dots-checkbox" checked><span>Exclude files/folders starting with "." (dotfiles)</span></label>
                <label class="setting-item"><input type="checkbox" id="show-fullpath-checkbox" checked><span>Show full path in List View</span></label>
            </div>
            <div class="setting-group">
                <h4>LLM Export Settings</h4>
                <div class="setting-item-block">
                    <label class="setting-label">Max part size (MB)</label>
                    <input type="number" id="llm-max-part-size" class="setting-input-sm" value="4" min="0.01" max="50" step="0.01">
                </div>
                <div class="setting-item-block">
                    <label class="setting-label">Max single file size (MB, 0 = unlimited / auto-split)</label>
                    <input type="number" id="llm-max-file-size" class="setting-input-sm" value="0" min="0" max="100" step="0.5">
                </div>
                <div class="setting-item-block">
                    <label class="setting-label">Max files per part (0 = unlimited)</label>
                    <input type="number" id="llm-max-files-per-part" class="setting-input-sm" value="1000" min="0" max="100000" step="50">
                </div>
                <div class="setting-item-block">
                    <label class="setting-label">Target extensions (optional; empty = all text files, exclude binaries)</label>
                    <textarea id="llm-extensions" class="setting-textarea" rows="2" placeholder="空欄 = バイナリ拡張子・Nullバイト以外をすべて対象（絞り込む場合のみ .cpp, .h 等を指定）"></textarea>
                </div>
                <div class="setting-item-block">
                    <label class="setting-label">Exclude patterns (optional, space separated)</label>
                    <textarea id="llm-excludes" class="setting-textarea" rows="2" placeholder="空欄 = 除外なし（例: **/node_modules/** **/dist/** **/*.min.js）"></textarea>
                </div>
            </div>`);
        createModal('stats-modal', 'Statistics', '<div id="stats-content"></div>');
        createModal('vcxproj-modal', 'Visual Studio Projects & LLM Export Preview', '<div id="vcxproj-preview-content"></div>');
    }

    // =====================
    //  Action Result Rendering (DOM反映の一元化・XSS安全)
    // =====================

    function renderBadgesInto(itemDiv, info) {
        itemDiv.querySelectorAll('.info-badge').forEach(b => b.remove());
        const nameSpan = itemDiv.querySelector('.file-name');
        if (!nameSpan || !info) return;
        const badge = (text, bg, color, ml) => {
            const s = document.createElement('span');
            s.className = 'info-badge';
            s.textContent = text;
            s.style.cssText = `background:${bg};color:${color};padding:2px 6px;border-radius:4px;font-size:.75rem;margin-left:${ml}px;font-family:monospace`;
            return s;
        };
        nameSpan.after(badge(info.eol, 'rgba(168,85,247,.2)', '#c084fc', 4));
        nameSpan.after(badge(info.encoding, 'rgba(56,189,248,.2)', '#38bdf8', 8));
    }

    function applyActionResult(entry, itemDiv, result) {
        if (!result || !result.applied || !itemDiv) return;
        if (result.newName) {
            const nameSpan = itemDiv.querySelector('.file-name');
            if (nameSpan) {
                if (State.appSettings.viewMode === 'list' && nameSpan.textContent.includes('/')) {
                    const parts = nameSpan.textContent.split('/');
                    parts[parts.length - 1] = result.newName;
                    nameSpan.textContent = parts.join('/');
                } else {
                    nameSpan.textContent = result.newName;
                }
            }
            itemDiv.classList.add('renamed');
            itemDiv.downloadName = result.newName;
        }
        if (result.encoding) renderBadgesInto(itemDiv, { encoding: result.encoding, eol: result.eol });
    }

    // ツリー遅延読込時から参照できる公開フック（views.js が遅延解決する）
    const TreeHooks = {
        renderBadges: renderBadgesInto,
        onFileClick: async (entry, div) => {
            if (operationActive) return;
            const action = FileFlow.actions.ActionManager.resolve(State.appSettings.actionMode);
            if (action && action.shouldApply(entry)) {
                applyActionResult(entry, div, await action.execute(entry));
            }
        }
    };

    // =====================
    //  Main Render
    // =====================

    function applyTreeFilter(listEl, matcher) {
        const rootNames = State.currentRootEntries.map(r => r.name || '');
        listEl.querySelectorAll('li').forEach(li => {
            const item = li.querySelector('.item');
            const entry = (item && item.entry) || li.entry;
            if (!entry || entry.isDirectory) return;
            const rel = FileFlow.utils.Entries.buildRelPath(entry, rootNames) || entry.name;
            li.classList.toggle('filtered-out', !matcher(entry.name, rel));
        });
    }

    let renderGeneration = 0;
    function cancelRender() { renderGeneration++; }

    async function renderFileList() {
        const generation = ++renderGeneration;
        const isCurrent = () => generation === renderGeneration;
        const list = $('file-list');
        if (!list) return;
        const matcher = Glob.createMatcher(State.searchQuery);
        const container = $('file-list-container'), dropZone = $('drop-zone');

        if (State.currentRootEntries.length > 0) {
            if (container) container.classList.remove('hidden');
            if (dropZone) dropZone.classList.add('hidden');

            if (State.appSettings.viewMode === 'tree') {
                list.innerHTML = '';
                list.classList.add('file-tree');
                list.classList.remove('file-grid');
                FileFlow.views.List.reset();
                const autoExpand = State.currentRootEntries.length === 1 && State.currentRootEntries[0].isDirectory;
                for (const entry of State.currentRootEntries) {
                    if (!FileFlow.views.Tree.shouldInclude(entry)) continue;
                    const el = FileFlow.views.Tree.createTreeElement(entry, TreeHooks);
                    list.appendChild(el);
                    if (!matcher && autoExpand) {
                        const toggle = el.querySelector('.item.folder-toggle');
                        if (toggle) await FileFlow.views.Tree.toggleFolder(toggle);
                    }
                }
                if (matcher) applyTreeFilter(list, matcher);
            } else {
                Status.show('Processing files...', true);
                try {
                    const items = await FileFlow.utils.Entries.collectFiles(State.currentRootEntries, {
                        matcher, excludeDots: State.appSettings.excludeDots
                    });
                    if (!isCurrent()) return;
                    Status.show('Finalizing UI...', true);
                    await FileFlow.views.List.renderFlatList(list, items, (done, total) => {
                        if (isCurrent()) Status.show(`Processing files... (${done} / ${total})`, true);
                    }, isCurrent);
                    if (isCurrent()) Status.hide(500);
                } catch (e) {
                    console.error(e);
                    if (isCurrent()) Status.error(e && e.message ? `List render failed: ${e.message}` : 'List render failed');
                }
            }
        } else {
            if (container) container.classList.add('hidden');
            if (dropZone) dropZone.classList.remove('hidden');
        }
    }

    // =====================
    //  Statistics
    // =====================

    async function calculateStats() {
        Status.show('Calculating statistics...', true);
        await new Promise(r => setTimeout(r, 10));

        let totalFiles = 0, totalFolders = 0, totalFileSize = 0;
        const extCounts = {}, ignoredFolders = {};
        const matcher = Glob.createMatcher(State.searchQuery);
        const roots = State.currentRootEntries || [];
        const rootNames = roots.map(r => r.name || '');
        const relOf = (entry) => FileFlow.utils.Entries.buildRelPath(entry, rootNames) || entry.name;

        // 単一走査（relパス追跡でGlobのパス対応を統計にも適用）
        async function walk(entries, prefix) {
            for (const entry of entries) {
                const rel = entry.fullPath ? relOf(entry) : (prefix ? `${prefix}/${entry.name}` : entry.name);
                if (State.appSettings.excludeDots && entry.name && entry.name.startsWith('.')) {
                    if (entry.isDirectory) ignoredFolders[entry.name] = (ignoredFolders[entry.name] || 0) + 1;
                    continue;
                }
                const isMatch = !matcher || matcher(entry.name, rel);
                if (entry.isDirectory) {
                    if (isMatch) totalFolders++;
                    await walk(await FS.readDir(entry), rel);
                } else if (isMatch) {
                    totalFiles++;
                    const ext = entry.name.includes('.') ? '.' + entry.name.split('.').pop().toLowerCase() : 'no-ext';
                    extCounts[ext] = (extCounts[ext] || 0) + 1;
                    const meta = State.getMeta(entry.fullPath || entry.name);
                    if (meta && meta.size !== undefined && meta.size !== '') { totalFileSize += Number(meta.size) || 0; }
                    else { try { totalFileSize += (await FileFlow.utils.readEntryFile(entry)).size || 0; } catch { /* skip */ } }
                }
            }
        }
        await walk(roots, '');

        Status.hide();
        return { totalFiles, totalFolders, extCounts, totalFileSize, ignoredFolders };
    }

    function renderStats(stats) {
        const totalIgnored = Object.values(stats.ignoredFolders).reduce((a, b) => a + b, 0);
        const extRows = Object.entries(stats.extCounts).sort((a, b) => b[1] - a[1])
            .map(([ext, n]) => `<tr><td>${escapeHtml(ext)}</td><td>${escapeHtml(String(n))}</td></tr>`).join('');

        let ignoredHTML = '';
        if (totalIgnored > 0) {
            const rows = Object.entries(stats.ignoredFolders).sort((a, b) => b[1] - a[1])
                .map(([name, n]) => `<tr><td>${escapeHtml(name)}</td><td>${escapeHtml(String(n))}</td></tr>`).join('');
            ignoredHTML = `
                <div style="flex:1">
                    <h3 style="color:var(--text-muted)">Ignored Details</h3>
                    <table class="stats-table" style="color:var(--text-muted)">
                        <thead><tr><th>Folder Name</th><th>Count</th></tr></thead>
                        <tbody>${rows}</tbody>
                    </table>
                </div>`;
        }

        $('stats-content').innerHTML = `
            <div class="stats-summary" style="margin-bottom:20px">
                <div class="stat-box"><div class="label">Total Size</div><div class="value">${formatBytes(stats.totalFileSize)}</div></div>
                <div class="stat-box"><div class="label">Files</div><div class="value">${stats.totalFiles}</div></div>
                <div class="stat-box"><div class="label">Folders</div><div class="value">${stats.totalFolders}</div></div>
                <div class="stat-box" style="border-left:1px solid var(--border-color);padding-left:15px">
                    <div class="label" style="color:var(--text-muted)">Ignored Folders</div>
                    <div class="value" style="color:var(--text-muted)">${totalIgnored}</div>
                </div>
            </div>
            <div style="display:flex;gap:20px;text-align:left">
                <div style="flex:1">
                    <h3>Extensions</h3>
                    <table class="stats-table">
                        <thead><tr><th>Extension</th><th>Count</th></tr></thead>
                        <tbody>${extRows}</tbody>
                    </table>
                </div>
                ${ignoredHTML}
            </div>`;
    }

    // =====================
    //  LLM Export & Preview Modal
    // =====================

    const VcxprojPreview = {
        show(data) {
            const container = $('vcxproj-preview-content');
            if (!container) return;

            const { projects, fileItems, allFilesInfo = [], totalSizeBytes, activeFilterLabel } = data;
            const config = FileFlow.llmExport.getExportConfig();

            // 除外対象ファイル一覧を理由別に集計（プレビュー確認専用・エクスポートには含めない）
            const REASON_LABELS = {
                'exclude-pattern': '除外パターン',
                'non-target': 'バイナリ/対象外拡張子',
                'single-file-size-limit': 'サイズ上限超過'
            };
            const excludedFiles = [];
            const reasonCounts = { 'exclude-pattern': 0, 'non-target': 0, 'single-file-size-limit': 0 };
            for (const f of allFilesInfo) {
                let reason = null;
                if (!f.isExportTarget) {
                    reason = f.excluded ? 'exclude-pattern' : 'non-target';
                } else if (config.maxSingleFileSizeBytes > 0 && f.size > config.maxSingleFileSizeBytes) {
                    reason = 'single-file-size-limit';
                }
                if (reason) {
                    excludedFiles.push({ path: f.relativePath, size: f.size || 0, reason });
                    reasonCounts[reason]++;
                }
            }

            // Default state
            let currentMode = projects.length > 0 ? 'vcxproj' : 'folder_structure';
            const currentExt = '.md';
            let currentPartSizeMB = config.maxPartSizeBytes
                ? config.maxPartSizeBytes / (1024 * 1024)
                : 4;
            let currentMaxFiles = Number.isFinite(config.maxFilesPerPart) ? config.maxFilesPerPart : 1000;

            const oversizedCount = config.maxSingleFileSizeBytes > 0
                ? fileItems.filter(f => f.size > config.maxSingleFileSizeBytes).length
                : 0;
            const oversizedNote = oversizedCount > 0
                ? `<div class="folder-preview-note" style="color:#fbbf24">※ ${oversizedCount.toLocaleString()} ファイルが単一ファイル上限 (${formatBytes(config.maxSingleFileSizeBytes)}) 超過のため除外されます（Settings で 0 にすると自動分割で出力）</div>`
                : '';

            // Render container shell
            container.innerHTML = `
                <div class="export-options-bar">
                    <div class="option-section">
                        <label class="option-label">解析モード (Export Mode)</label>
                        <div class="segmented-control" id="export-mode-toggle">
                            <button type="button" class="segment-btn ${currentMode === 'vcxproj' ? 'active' : ''}" data-mode="vcxproj" ${projects.length === 0 ? 'disabled title="vcxprojファイルが検出されませんでした"' : ''}>
                                📦 vcxproj モード ${projects.length > 0 ? `(${projects.length})` : ''}
                            </button>
                            <button type="button" class="segment-btn ${currentMode === 'folder_structure' ? 'active' : ''}" data-mode="folder_structure">
                                📁 フォルダ構造モード
                            </button>
                        </div>
                    </div>

                    <div class="option-section">
                        <label class="option-label">出力形式</label>
                        <span>OKF v0.2 / Markdown (.md)</span>
                    </div>
                </div>

                <div class="export-size-bar">
                    <label class="option-label">ファイル分割サイズ (Part Size Limit)</label>
                    <div class="size-presets">
                        <button type="button" class="size-preset-btn ${currentPartSizeMB === 1 ? 'active' : ''}" data-mb="1">1 MB</button>
                        <button type="button" class="size-preset-btn ${currentPartSizeMB === 2 ? 'active' : ''}" data-mb="2">2 MB</button>
                        <button type="button" class="size-preset-btn ${currentPartSizeMB === 4 ? 'active' : ''}" data-mb="4">4 MB (LLM)</button>
                        <button type="button" class="size-preset-btn ${currentPartSizeMB === 8 ? 'active' : ''}" data-mb="8">8 MB</button>
                        <button type="button" class="size-preset-btn ${currentPartSizeMB === 16 ? 'active' : ''}" data-mb="16">16 MB</button>
                        <button type="button" class="size-preset-btn ${currentPartSizeMB === 0 ? 'active' : ''}" data-mb="0">分割なし (一括)</button>
                        <div class="custom-size-wrapper">
                            <input type="number" id="custom-part-mb-input" class="custom-mb-input" placeholder="カスタム" min="1" max="500" value="${[1, 2, 4, 8, 16, 0].includes(currentPartSizeMB) ? '' : currentPartSizeMB}">
                            <span class="mb-unit">MB</span>
                        </div>
                    </div>
                </div>

                <div class="export-size-bar">
                    <label class="option-label">パートあたり上限ファイル数 (Max Files / Part)</label>
                    <div class="size-presets">
                        <button type="button" class="count-preset-btn ${currentMaxFiles === 100 ? 'active' : ''}" data-count="100">100</button>
                        <button type="button" class="count-preset-btn ${currentMaxFiles === 500 ? 'active' : ''}" data-count="500">500</button>
                        <button type="button" class="count-preset-btn ${currentMaxFiles === 1000 ? 'active' : ''}" data-count="1000">1000</button>
                        <button type="button" class="count-preset-btn ${currentMaxFiles === 2500 ? 'active' : ''}" data-count="2500">2500</button>
                        <button type="button" class="count-preset-btn ${currentMaxFiles === 0 ? 'active' : ''}" data-count="0">制限なし</button>
                        <div class="custom-size-wrapper">
                            <input type="number" id="custom-count-input" class="custom-mb-input" placeholder="カスタム" min="1" max="100000" value="${[100, 500, 1000, 2500, 0].includes(currentMaxFiles) ? '' : currentMaxFiles}">
                            <span class="mb-unit">件</span>
                        </div>
                    </div>
                </div>

                <div class="export-size-bar">
                    <div class="folder-preview-note">全出力ファイルは推定50万語未満に分割されます（本文・索引・CSV共通）。入力先の語数カウントとは異なる場合があります。</div>
                    ${oversizedNote}
                </div>

                <div class="stats-summary vcxproj-summary">
                    <div class="stat-box">
                        <div class="label">選択モード</div>
                        <div class="value" id="preview-mode-name" style="font-size:0.95rem;color:var(--accent-color)">
                            ${currentMode === 'vcxproj' ? 'vcxproj (VS Proj)' : 'フォルダ構造'}
                        </div>
                    </div>
                    <div class="stat-box">
                        <div class="label">対象ファイル</div>
                        <div class="value" id="preview-file-count">${fileItems.length.toLocaleString()}</div>
                    </div>
                    <div class="stat-box">
                        <div class="label">除外ファイル</div>
                        <div class="value" id="preview-excluded-count" style="color:var(--text-secondary)">${excludedFiles.length.toLocaleString()}</div>
                    </div>
                    <div class="stat-box">
                        <div class="label">元データ容量</div>
                        <div class="value" id="preview-total-size">${formatBytes(totalSizeBytes)}</div>
                    </div>
                    <div class="stat-box">
                        <div class="label">推定出力ファイル数</div>
                        <div class="value" id="preview-parts-count">1</div>
                    </div>
                    ${activeFilterLabel ? `
                    <div class="stat-box">
                        <div class="label">適用フィルタ</div>
                        <div class="value" style="font-size:0.8rem;color:var(--accent-color)">${escapeHtml(activeFilterLabel)}</div>
                    </div>` : ''}
                </div>

                <div id="export-mode-view-container"></div>

                ${excludedFiles.length > 0 ? `
                <details class="excluded-files-panel" id="excluded-files-panel">
                    <summary class="excluded-files-summary">
                        <span>除外ファイル一覧 (${excludedFiles.length.toLocaleString()} 件 — エクスポートには含まれません)</span>
                        <button type="button" class="text-btn outline excluded-csv-btn" id="download-excluded-csv-btn">CSV保存 (確認用)</button>
                    </summary>
                    <div class="excluded-files-controls">
                        <div class="excluded-reason-filters">
                            <button type="button" class="excluded-reason-btn active" data-reason="all">すべて (${excludedFiles.length.toLocaleString()})</button>
                            ${reasonCounts['exclude-pattern'] ? `<button type="button" class="excluded-reason-btn" data-reason="exclude-pattern">除外パターン (${reasonCounts['exclude-pattern'].toLocaleString()})</button>` : ''}
                            ${reasonCounts['non-target'] ? `<button type="button" class="excluded-reason-btn" data-reason="non-target">対象外拡張子 (${reasonCounts['non-target'].toLocaleString()})</button>` : ''}
                            ${reasonCounts['single-file-size-limit'] ? `<button type="button" class="excluded-reason-btn" data-reason="single-file-size-limit">サイズ上限超過 (${reasonCounts['single-file-size-limit'].toLocaleString()})</button>` : ''}
                        </div>
                        <input type="text" id="excluded-search-input" class="search-input excluded-search-input" placeholder="除外ファイルを検索 (例: build/, .dll)...">
                    </div>
                    <div class="excluded-files-list" id="excluded-files-list"></div>
                </details>` : ''}

                <div class="modal-actions-footer">
                    <button class="text-btn outline" id="vcxproj-cancel-btn">Cancel</button>
                    <button class="text-btn llm-export-btn" id="vcxproj-execute-btn">Execute Export for LLM</button>
                </div>`;

            const modal = $('vcxproj-modal');
            modal.classList.remove('hidden');

            // --- Inner Render Function ---
            const updatePreview = () => {
                const partsCountEl = modal.querySelector('#preview-parts-count');
                const modeNameEl = modal.querySelector('#preview-mode-name');
                const viewContainer = modal.querySelector('#export-mode-view-container');

                modeNameEl.textContent = currentMode === 'vcxproj' ? 'vcxproj (VS Proj)' : 'フォルダ構造';

                // Recalculate parts count（容量制限・単語数制限・件数制限の厳しい方）
                const partSizeBytes = currentPartSizeMB > 0 ? currentPartSizeMB * 1024 * 1024 : Infinity;
                const estBytes = totalSizeBytes + fileItems.length * 512;
                const estBySize = partSizeBytes === Infinity ? 1 : Math.max(1, Math.ceil(estBytes / partSizeBytes));
                const wordTarget = (FileFlow.llmExport && FileFlow.llmExport.OUTPUT_WORD_TARGET) || 400000;
                const estWords = Math.ceil(totalSizeBytes / 5) + fileItems.length * 100;
                const estByWords = Math.max(1, Math.ceil(estWords / wordTarget));
                const estByCount = currentMaxFiles > 0 ? Math.max(1, Math.ceil(fileItems.length / currentMaxFiles)) : 1;
                const estParts = fileItems.length === 0 ? 0 : Math.max(estBySize, estByWords, estByCount);
                const boundBy = estParts === estByWords && estByWords >= estBySize && estByWords >= estByCount ? '単語数制限 (50万語)' : estByCount > estBySize ? '件数制限' : '容量制限';

                partsCountEl.textContent = estParts > 1 ? `約${estParts} ファイル (${boundBy})` : `1 ファイル`;

                // Render mode content view
                if (currentMode === 'vcxproj') {
                    let projectListHTML = '';
                    if (projects.length === 0) {
                        projectListHTML = `
                            <div class="empty-vcxproj-notice">
                                <p>No Visual Studio (.vcxproj) project files detected in the loaded folder.</p>
                                <p class="sub-text">Switch to <strong>フォルダ構造モード</strong> above to export using disk directory structure.</p>
                            </div>`;
                    } else {
                        projectListHTML = projects.map(p => {
                            const srcCount = p.sourceFiles.length;
                            const hdrCount = p.headerFiles.length;
                            const resCount = p.resourceFiles.length;
                            const configs = p.configurations.length ? p.configurations.map(escapeHtml).join(', ') : 'Default';

                            const definesBadges = p.defines.slice(0, 10).map(d =>
                                `<span class="tag-badge define-tag" title="${escapeAttr(d)}">${escapeHtml(d)}</span>`
                            ).join('') + (p.defines.length > 10 ? `<span class="tag-badge define-tag">+${p.defines.length - 10} more</span>` : '');

                            const includeBadges = p.includeDirs.slice(0, 5).map(inc =>
                                `<span class="tag-badge inc-tag" title="${escapeAttr(inc)}">${escapeHtml(inc)}</span>`
                            ).join('') + (p.includeDirs.length > 5 ? `<span class="tag-badge inc-tag">+${p.includeDirs.length - 5} more</span>` : '');

                            return `
                                <div class="vcxproj-card">
                                    <div class="vcxproj-card-header">
                                        <label class="vcxproj-checkbox-label">
                                            <input type="checkbox" class="vcxproj-select-cb" data-proj-name="${escapeAttr(p.name)}" checked>
                                            <span class="vcxproj-name">${escapeHtml(p.name)}.vcxproj</span>
                                        </label>
                                        <span class="vcxproj-path" title="${escapeAttr(p.path)}">${escapeHtml(p.path)}</span>
                                    </div>
                                    <div class="vcxproj-card-body">
                                        <div class="vcxproj-stat-row">
                                            <span class="vstat"><strong>Sources:</strong> ${srcCount}</span>
                                            <span class="vstat"><strong>Headers:</strong> ${hdrCount}</span>
                                            <span class="vstat"><strong>Resources:</strong> ${resCount}</span>
                                            <span class="vstat"><strong>Configs:</strong> ${configs}</span>
                                        </div>
                                        ${p.defines.length ? `<div class="vcxproj-tags-row"><span class="tags-label">Defines:</span> <div class="tags-wrapper">${definesBadges}</div></div>` : ''}
                                        ${p.includeDirs.length ? `<div class="vcxproj-tags-row"><span class="tags-label">Includes:</span> <div class="tags-wrapper">${includeBadges}</div></div>` : ''}
                                    </div>
                                </div>`;
                        }).join('');
                    }

                    viewContainer.innerHTML = `
                        <div class="vcxproj-list-container">
                            <div class="vcxproj-list-header">
                                <h4>Visual Studio Projects (${projects.length})</h4>
                                ${projects.length > 0 ? `
                                <div class="vcxproj-bulk-actions">
                                    <a href="#" id="vcxproj-select-all">Select All</a> | 
                                    <a href="#" id="vcxproj-clear-all">Clear All</a>
                                </div>` : ''}
                            </div>
                            <div class="vcxproj-cards-scroll">
                                ${projectListHTML}
                            </div>
                        </div>`;

                    const selectAllBtn = viewContainer.querySelector('#vcxproj-select-all');
                    const clearAllBtn = viewContainer.querySelector('#vcxproj-clear-all');
                    if (selectAllBtn) {
                        selectAllBtn.addEventListener('click', e => {
                            e.preventDefault();
                            viewContainer.querySelectorAll('.vcxproj-select-cb').forEach(cb => cb.checked = true);
                        });
                    }
                    if (clearAllBtn) {
                        clearAllBtn.addEventListener('click', e => {
                            e.preventDefault();
                            viewContainer.querySelectorAll('.vcxproj-select-cb').forEach(cb => cb.checked = false);
                        });
                    }

                } else {
                    // Folder structure view
                    viewContainer.innerHTML = `
                        <div class="folder-structure-preview-box">
                            <div class="folder-preview-header">
                                <h4>📁 Physical Folder Structure Overview (OKF Format)</h4>
                                <span class="folder-preview-note">OKF Frontmatter &amp; ASCII Tree will be automatically prepended to the exported ${escapeHtml(currentExt)} files.</span>
                            </div>
                            <div class="folder-tree-box">
                                <pre class="ascii-tree-preview">${_buildTreeSnippet(fileItems)}</pre>
                            </div>
                        </div>`;
                }
            };

            // Initial render
            updatePreview();

            // --- Event Listeners ---
            modal.querySelector('#vcxproj-cancel-btn').addEventListener('click', () => modal.classList.add('hidden'));

            // Mode switch
            modal.querySelectorAll('#export-mode-toggle .segment-btn').forEach(btn => {
                btn.addEventListener('click', () => {
                    if (btn.hasAttribute('disabled')) return;
                    modal.querySelectorAll('#export-mode-toggle .segment-btn').forEach(b => b.classList.remove('active'));
                    btn.classList.add('active');
                    currentMode = btn.getAttribute('data-mode');
                    updatePreview();
                });
            });

            // Preset buttons + custom number input の共通バインド
            const bindPresetGroup = (btnSelector, attr, inputSelector, parse, onChange) => {
                const btns = modal.querySelectorAll(btnSelector);
                const input = modal.querySelector(inputSelector);
                btns.forEach(btn => {
                    btn.addEventListener('click', () => {
                        btns.forEach(b => b.classList.remove('active'));
                        btn.classList.add('active');
                        if (input) input.value = '';
                        onChange(parse(btn.getAttribute(attr)));
                        updatePreview();
                    });
                });
                if (input) {
                    input.addEventListener('input', () => {
                        const val = parse(input.value);
                        if (!isNaN(val) && val > 0) {
                            btns.forEach(b => b.classList.remove('active'));
                            onChange(val);
                            updatePreview();
                        }
                    });
                }
            };
            bindPresetGroup('.size-preset-btn', 'data-mb', '#custom-part-mb-input', parseFloat, v => { currentPartSizeMB = v; });
            bindPresetGroup('.count-preset-btn', 'data-count', '#custom-count-input', v => parseInt(v, 10), v => { currentMaxFiles = v; });

            // Excluded files panel (lazy-rendered, capped at 200 rows for 100k+ files)
            const excludedPanel = modal.querySelector('#excluded-files-panel');
            if (excludedPanel) {
                let excludedReason = 'all';
                let excludedQuery = '';
                const EXCLUDED_LIMIT = 200;
                const getFilteredExcluded = () => {
                    const q = excludedQuery.toLowerCase();
                    return excludedFiles.filter(item =>
                        (excludedReason === 'all' || item.reason === excludedReason) &&
                        (!q || item.path.toLowerCase().includes(q))
                    );
                };
                const renderExcludedList = () => {
                    const listEl = excludedPanel.querySelector('#excluded-files-list');
                    if (!listEl) return;
                    const matched = getFilteredExcluded();
                    if (!matched.length) {
                        listEl.innerHTML = '<div class="excluded-empty-note">一致する除外ファイルはありません</div>';
                        return;
                    }
                    const rows = matched.slice(0, EXCLUDED_LIMIT).map(item =>
                        `<div class="excluded-file-row">` +
                        `<span class="excluded-file-path" title="${escapeAttr(item.path)}">${escapeHtml(item.path)}</span>` +
                        `<span class="excluded-file-size">${formatBytes(item.size)}</span>` +
                        `<span class="tag-badge excluded-reason-badge">${escapeHtml(REASON_LABELS[item.reason] || item.reason)}</span>` +
                        `</div>`
                    );
                    if (matched.length > EXCLUDED_LIMIT) {
                        rows.push(`<div class="excluded-empty-note">先頭 ${EXCLUDED_LIMIT} 件を表示中（全 ${matched.length.toLocaleString()} 件）— 検索または理由フィルタで絞り込めます</div>`);
                    }
                    listEl.innerHTML = rows.join('');
                };

                excludedPanel.addEventListener('toggle', () => {
                    if (excludedPanel.open) renderExcludedList();
                });
                excludedPanel.querySelectorAll('.excluded-reason-btn').forEach(btn => {
                    btn.addEventListener('click', () => {
                        excludedPanel.querySelectorAll('.excluded-reason-btn').forEach(b => b.classList.remove('active'));
                        btn.classList.add('active');
                        excludedReason = btn.getAttribute('data-reason');
                        renderExcludedList();
                    });
                });
                const excludedSearch = excludedPanel.querySelector('#excluded-search-input');
                if (excludedSearch) {
                    excludedSearch.addEventListener('input', e => {
                        excludedQuery = e.target.value;
                        renderExcludedList();
                    });
                }
                const csvBtn = excludedPanel.querySelector('#download-excluded-csv-btn');
                if (csvBtn) {
                    csvBtn.addEventListener('click', e => {
                        e.preventDefault();
                        e.stopPropagation();
                        const matched = getFilteredExcluded();
                        const lines = ['Path,Size (Bytes),Reason'];
                        for (const item of matched) {
                            lines.push([item.path, item.size, item.reason].map(csvEscape).join(','));
                        }
                        downloadBlob(bomTextBlob(lines.join('\n') + '\n', 'text/csv;charset=utf-8;'), 'excluded_files_preview.csv');
                    });
                }
            }

            // Execute export button
            modal.querySelector('#vcxproj-execute-btn').addEventListener('click', async () => {
                const selectedCbs = [...modal.querySelectorAll('.vcxproj-select-cb:checked')];
                const selectedNames = (currentMode === 'vcxproj' && projects.length > 0)
                    ? selectedCbs.map(cb => cb.getAttribute('data-proj-name'))
                    : null;

                modal.classList.add('hidden');
                try {
                    await runOperation(() => FileFlow.llmExport.exportForLLM({
                        selectedProjectNames: selectedNames,
                        mode: currentMode,
                        ext: currentExt,
                        maxPartSizeBytes: currentPartSizeMB > 0 ? currentPartSizeMB * 1024 * 1024 : 0,
                        maxFilesPerPart: currentMaxFiles
                    }));
                } catch (err) {
                    console.error('Export error:', err);
                    Status.error('Export failed: ' + err.message);
                }
            });
        }
    };

    function _buildTreeSnippet(fileItems) {
        const paths = fileItems.slice(0, 80).map(item => item.relativePath);
        const tree = FileFlow.exportCommon._buildSubtree(paths, 3, 200);
        const suffix = fileItems.length > 80 ? `\n└── ... (total ${fileItems.length} files)` : '';
        return escapeHtml(tree + suffix);
    }

    // =====================
    //  Export
    // =====================

    FileFlow.ui.runOperation = runOperation;
    FileFlow.ui.Status = Status;
    FileFlow.ui.initModals = initModals;
    FileFlow.ui.applyActionResult = applyActionResult;
    FileFlow.ui.renderBadgesInto = renderBadgesInto;
    FileFlow.ui.TreeHooks = TreeHooks;
    FileFlow.ui.Render = {
        renderFileList, applyFilter: renderFileList, cancel: cancelRender,
        downloadCsv: (...args) => FileFlow.views.List.downloadCsv(...args)
    };
    FileFlow.ui.Stats = {
        async show() {
            renderStats(await calculateStats());
            $('stats-modal').classList.remove('hidden');
        }
    };
    FileFlow.ui.VcxprojPreview = VcxprojPreview;
})();
