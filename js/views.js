// FileFlow — Views (TreeView + ListView)
// DOM生成に専念。状態更新は行わない。表示文字列は必ず escape する。
(function () {
    'use strict';

    var FF = window.FileFlow;

    function U() { return FF.utils; }
    function S() { return FF.state; }

    function shouldInclude(entry) {
        return !(S().appSettings.excludeDots && entry.name && entry.name.charAt(0) === '.');
    }

    // =====================
    // TreeView
    // =====================

    function createTreeElement(entry, hooks) {
        hooks = hooks || FF.ui.TreeHooks || {};
        var li = document.createElement('li');
        var div = document.createElement('div');
        div.className = 'item';
        div.entry = entry;

        var icon = document.createElement('i');
        icon.className = entry.isDirectory ? 'fas fa-folder folder-icon' : 'far fa-file file-icon';
        div.appendChild(icon);

        var name = document.createElement('span');
        name.className = 'file-name';
        name.textContent = entry.name; // textContent はXSS安全
        div.appendChild(name);
        li.appendChild(div);

        if (entry.isDirectory) {
            div.classList.add('folder-toggle');
            var arrow = document.createElement('span');
            arrow.className = 'arrow';
            arrow.innerHTML = '&#9656;';
            div.prepend(arrow);
            var nested = document.createElement('ul');
            nested.className = 'nested';
            li.appendChild(nested);
            li.dataset.loaded = 'false';
            li.entry = entry;
            div.addEventListener('click', function (e) { e.stopPropagation(); toggleFolder(div); });
        } else {
            div.classList.add('file-item');
            var meta = S().getMeta(entry.fullPath || entry.name);
            if (meta) {
                if (meta.newFilename) {
                    name.textContent = meta.newFilename;
                    div.classList.add('renamed');
                    div.downloadName = meta.newFilename;
                }
                if (meta.detectionInfo && hooks.renderBadges) hooks.renderBadges(div, meta.detectionInfo);
            }
            div.addEventListener('click', function (e) {
                e.stopPropagation();
                if (hooks.onFileClick) hooks.onFileClick(entry, div);
            });
        }
        if (!entry.isDirectory) {
            var matcher = U().Glob.createMatcher(S().searchQuery);
            var rel = U().Entries.buildRelPath(entry, S().currentRootEntries.map(function (r) { return r.name; })) || entry.name;
            if (matcher && !matcher(entry.name, rel)) li.classList.add('filtered-out');
        }
        return li;
    }

    function toggleFolder(div) {
        var li = div.parentElement;
        if (!li) return Promise.resolve();
        var arrow = li.querySelector('.arrow');
        var nested = li.querySelector('.nested');
        if (!nested) return Promise.resolve();
        if (nested.classList.contains('expanded')) {
            nested.classList.remove('expanded');
            div.classList.remove('open');
            if (arrow) arrow.style.transform = 'rotate(0deg)';
            return Promise.resolve();
        }
        var load = li.loading || ((li.dataset.loaded === 'false')
            ? (li.loading = loadChildren(li.entry, nested).then(function () { li.dataset.loaded = 'true'; li.loading = null; }))
            : Promise.resolve());
        return load.then(function () {
            nested.classList.add('expanded');
            div.classList.add('open');
            if (arrow) arrow.style.transform = 'rotate(90deg)';
        });
    }

    function loadChildren(dirEntry, container) {
        container.innerHTML = '';
        return U().FS.readDir(dirEntry).then(function (entries) {
            entries.sort(function (a, b) {
                if (a.isDirectory === b.isDirectory) return a.name.localeCompare(b.name);
                return a.isDirectory ? -1 : 1;
            });
            entries.forEach(function (child) {
                if (shouldInclude(child)) container.appendChild(createTreeElement(child));
            });
        });
    }

    // =====================
    // ListView (Grid.js)
    // =====================

    var gridInstance = null;
    var originalGridData = [];
    var currentGridData = [];
    var activeFilters = { 0: [], 1: [], 2: [], 3: [], 4: [], 5: [] };
    var currentSort = { colIndex: null, direction: 'asc' };
    var currentFilterColIndex = null;
    var filterMenuState = { unique: [], matched: [], selected: new Set() };
    var FILTER_RENDER_LIMIT = 200;
    var fastCollator = (typeof Intl !== 'undefined' && Intl.Collator) ? new Intl.Collator(undefined, { sensitivity: 'base' }) : null;

    function compareStrings(a, b) {
        if (a === b) return 0;
        if (fastCollator) return fastCollator.compare(a, b);
        return a < b ? -1 : 1;
    }

    function getColValue(row, col) {
        if (col === 1) return U().formatBytes(row[col]);
        if (col === 2) return U().formatDate(row[col]);
        var v = row[col];
        return String(v === null || v === undefined || v === '' ? '(None)' : v);
    }

    function renderFilterOptions() {
        var list = document.getElementById('grid-checkbox-list');
        if (!list) return;
        var matched = filterMenuState.matched;
        var selected = filterMenuState.selected;
        var limit = Math.min(matched.length, FILTER_RENDER_LIMIT);
        var parts = [];
        for (var i = 0; i < limit; i++) {
            var val = matched[i];
            var checked = selected.has(val) ? ' checked' : '';
            parts.push(
                '<label class="filter-checkbox-item">' +
                '<input type="checkbox" data-opt-idx="' + i + '"' + checked + '>' +
                '<span class="type-label" title="' + U().escapeAttr(val) + '">' + U().escapeHtml(val) + '</span></label>'
            );
        }
        if (matched.length > FILTER_RENDER_LIMIT) {
            parts.push(
                '<div class="filter-more-note" style="padding:4px 6px;font-size:0.75rem;color:var(--text-secondary)">' +
                'Showing ' + FILTER_RENDER_LIMIT + ' of ' + matched.length.toLocaleString() + ' items. Use search to narrow down.</div>'
            );
        }
        list.innerHTML = parts.join('');
    }

    function toggleFilterMenu(btn, colIndex, colName) {
        var menu = document.getElementById('grid-filter-menu');
        if (!menu) {
            menu = document.createElement('div');
            menu.id = 'grid-filter-menu';
            menu.className = 'filter-popover hidden';
            document.body.appendChild(menu);
            document.addEventListener('click', function (e) {
                if (!menu.contains(e.target) && !(e.target.closest && e.target.closest('.filter-icon-btn'))) {
                    menu.classList.add('hidden');
                }
            }, true);
        }
        if (!menu.classList.contains('hidden') && currentFilterColIndex === colIndex) {
            menu.classList.add('hidden');
            return;
        }
        currentFilterColIndex = colIndex;

        var base = originalGridData;
        for (var c = 0; c < 6; c++) {
            if (c !== colIndex && activeFilters[c] && activeFilters[c].length) {
                var filterSet = new Set(activeFilters[c]);
                base = base.filter(function (row) { return filterSet.has(getColValue(row, c)); });
            }
        }
        var seen = new Set();
        for (var r = 0; r < base.length; r++) {
            seen.add(getColValue(base[r], colIndex));
        }
        var unique = Array.from(seen);
        unique.sort(function (a, b) {
            if (a === '(None)') return b === '(None)' ? 0 : 1;
            if (b === '(None)') return -1;
            if (unique.length > 5000) return a < b ? -1 : a > b ? 1 : 0;
            return compareStrings(a, b);
        });

        var active = activeFilters[colIndex] || [];
        var allSelected = !active.length || active.length === unique.length;
        var selected = allSelected ? new Set(unique) : new Set(active.filter(function (v) { return seen.has(v); }));
        filterMenuState = { unique: unique, matched: unique, selected: selected };

        menu.innerHTML =
            '<div class="filter-actions">' +
            '<button class="text-btn outline sort-asc-btn">Sort Ascending</button>' +
            '<button class="text-btn outline sort-desc-btn">Sort Descending</button></div>' +
            '<hr class="filter-divider">' +
            '<div class="filter-search-container">' +
            '<input type="text" id="grid-filter-search" class="search-input full-width search-input-field" placeholder="Search ' + U().escapeAttr(colName) + '..."></div>' +
            '<div class="filter-bulk-actions"><a href="#" class="select-all-btn">Select All</a> - ' +
            '<a href="#" class="clear-all-btn">Clear</a></div>' +
            '<div class="filter-options-list" id="grid-checkbox-list"></div>' +
            '<div class="filter-footer"><button class="text-btn outline cancel-btn">Cancel</button>' +
            '<button class="text-btn apply-btn">Apply</button></div>';

        renderFilterOptions();

        menu.querySelector('#grid-checkbox-list').addEventListener('change', function (e) {
            if (e.target && e.target.type === 'checkbox') {
                var idx = parseInt(e.target.getAttribute('data-opt-idx'), 10);
                var val = filterMenuState.matched[idx];
                if (val !== undefined) {
                    if (e.target.checked) filterMenuState.selected.add(val);
                    else filterMenuState.selected.delete(val);
                }
            }
        });
        menu.querySelector('.sort-asc-btn').addEventListener('click', function () { sortGridByColumn(colIndex, 'asc'); });
        menu.querySelector('.sort-desc-btn').addEventListener('click', function () { sortGridByColumn(colIndex, 'desc'); });
        menu.querySelector('.search-input-field').addEventListener('input', function (e) { filterCheckboxes(e.target.value); });
        menu.querySelector('.select-all-btn').addEventListener('click', function (e) { e.preventDefault(); toggleAllCheckboxes(true); });
        menu.querySelector('.clear-all-btn').addEventListener('click', function (e) { e.preventDefault(); toggleAllCheckboxes(false); });
        menu.querySelector('.cancel-btn').addEventListener('click', function () { menu.classList.add('hidden'); });
        menu.querySelector('.apply-btn').addEventListener('click', function () { applyColumnFilter(); });

        var rect = btn.getBoundingClientRect();
        var left = rect.left + window.scrollX - 200 + rect.width;
        var maxLeft = Math.max(8, window.innerWidth - 252);
        menu.style.top = (rect.bottom + window.scrollY + 8) + 'px';
        menu.style.left = Math.max(8, Math.min(left, maxLeft)) + 'px';
        menu.classList.remove('hidden');
        setTimeout(function () {
            var s = document.getElementById('grid-filter-search');
            if (s) s.focus();
        }, 50);
    }

    function toggleAllCheckboxes(check) {
        var matched = filterMenuState.matched;
        var selected = filterMenuState.selected;
        for (var i = 0; i < matched.length; i++) {
            if (check) selected.add(matched[i]);
            else selected.delete(matched[i]);
        }
        renderFilterOptions();
    }

    function filterCheckboxes(query) {
        var q = String(query || '').toLowerCase();
        if (!q) {
            filterMenuState.matched = filterMenuState.unique;
        } else {
            filterMenuState.matched = filterMenuState.unique.filter(function (val) {
                return val.toLowerCase().indexOf(q) >= 0;
            });
        }
        renderFilterOptions();
    }

    function applyFiltersAndSort() {
        if (!gridInstance) return;
        var data = originalGridData.slice();
        for (var c = 0; c < 6; c++) {
            if (activeFilters[c] && activeFilters[c].length) {
                var filterSet = new Set(activeFilters[c]);
                data = data.filter(function (row) { return filterSet.has(getColValue(row, c)); });
            }
        }
        if (currentSort.colIndex !== null && currentSort.colIndex !== undefined) {
            (function () {
                var col = currentSort.colIndex, dir = currentSort.direction;
                var large = data.length > 5000;
                data.sort(function (a, b) {
                    var va = a[col], vb = b[col];
                    if (col === 1 || col === 2) {
                        va = Number(va) || 0; vb = Number(vb) || 0;
                        return dir === 'asc' ? va - vb : vb - va;
                    }
                    va = String(va === null || va === undefined ? '' : va);
                    vb = String(vb === null || vb === undefined ? '' : vb);
                    var cmp = large ? (va < vb ? -1 : va > vb ? 1 : 0) : compareStrings(va, vb);
                    return dir === 'asc' ? cmp : -cmp;
                });
            })();
        }
        currentGridData = data;
        gridInstance.updateConfig({ data: data }).forceRender();
        setTimeout(function () {
            document.querySelectorAll('.filter-icon-btn').forEach(function (btn, c) {
                var isActive = !!(activeFilters[c] && activeFilters[c].length);
                btn.classList.toggle('active', isActive);
                btn.style.color = isActive ? 'var(--accent-color)' : '';
                btn.style.backgroundColor = isActive ? 'rgba(var(--accent-color-rgb), 0.1)' : '';
            });
        }, 50);
    }

    function applyColumnFilter() {
        var menu = document.getElementById('grid-filter-menu');
        if (!menu || currentFilterColIndex === null) return;
        var selected = filterMenuState.selected;
        var total = filterMenuState.unique.length;
        activeFilters[currentFilterColIndex] = (selected.size === total || selected.size === 0) ? [] : Array.from(selected);
        menu.classList.add('hidden');
        applyFiltersAndSort();
    }

    function sortGridByColumn(colIndex, direction) {
        var menu = document.getElementById('grid-filter-menu');
        if (menu) menu.classList.add('hidden');
        currentSort = { colIndex: colIndex, direction: direction };
        applyFiltersAndSort();
    }

    function buildCsvText() {
        var headers = ['Name', 'Size (Bytes)', 'Date (Timestamp)', 'Type', 'Encode', 'EOL'];
        var lines = [headers.join(',')];
        currentGridData.forEach(function (row) {
            lines.push(row.map(U().csvEscape).join(','));
        });
        return lines.join('\n') + '\n';
    }

    function downloadCsv() {
        var Status = FF.ui.Status;
        if (!gridInstance || !currentGridData.length) {
            if (Status) Status.error('No data to export');
            return false;
        }
        var blob = U().bomTextBlob(buildCsvText(), 'text/csv;charset=utf-8;');
        var roots = S().currentRootEntries;
        var name = roots.length === 1 ? roots[0].name + '_export.csv' : 'file_flow_export.csv';
        U().downloadBlob(blob, name);
        return true;
    }

    // fileEntries: [{entry, relPath}]（モデル層から受領）
    function renderFlatList(listEl, fileEntries, onProgress, isCurrent) {
        isCurrent = isCurrent || function () { return true; };
        FF.views.List.reset();
        if (!window.gridjs) return Promise.reject(new Error('Grid.js is not loaded. Run setup.sh.'));
        listEl.innerHTML = '';
        listEl.classList.remove('file-tree');
        listEl.classList.add('file-grid');

        var gridData = [];
        var CHUNK = 32;
        var showFull = S().appSettings.showFullPath;
        var i = 0;

        function processChunk() {
            if (!isCurrent()) return Promise.resolve();
            var chunk = fileEntries.slice(i, i + CHUNK);
            var jobs = chunk.map(function (item, offset) {
                var pathKey = item.entry.fullPath || item.relPath;
                var meta = S().getMeta(pathKey);
                var displayPath = U().outputPath(item);
                var displayName = displayPath.split('/').pop();
                var type = displayName.indexOf('.') >= 0 ? displayName.split('.').pop().toLowerCase() : '';
                var rowIndex = i + offset;
                if (meta && meta.size !== undefined && meta.size !== '') {
                    var det = meta.detectionInfo || {};
                    var dn = meta.newFilename || item.entry.name;
                    gridData[rowIndex] = [
                        showFull ? displayPath : dn,
                        meta.size,
                        (meta.date === undefined || meta.date === null) ? '' : meta.date,
                        type,
                        det.encoding || meta.encoding || '-',
                        det.eol || meta.eol || '-'
                    ];
                    return Promise.resolve();
                }
                return U().readEntryFile(item.entry).then(function (file) {
                    var size = file.size;
                    var date = file.lastModified;
                    return U().Detect.detectFileInfo(file).then(function (info) {
                        if (!isCurrent()) return;
                        S().updateMeta(pathKey, { size: size, date: date, encoding: info.encoding, eol: info.eol });
                        var m2 = S().getMeta(pathKey) || {};
                        var name2 = m2.newFilename || item.entry.name;
                        gridData[rowIndex] = [
                            showFull ? displayPath : name2,
                            size, date, type, info.encoding, info.eol
                        ];
                    });
                }).catch(function () {
                    gridData[rowIndex] = [showFull ? displayPath : displayName, '', '', type, '-', '-'];
                });
            });
            return Promise.all(jobs).then(function () {
                i += CHUNK;
                if (onProgress) onProgress(Math.min(i, fileEntries.length), fileEntries.length);
                if (i < fileEntries.length) {
                    return new Promise(function (r) { setTimeout(r, 0); }).then(processChunk);
                }
            });
        }

        return processChunk().then(function () {
            if (!isCurrent()) return;
            originalGridData = gridData;
            currentGridData = gridData;
            activeFilters = { 0: [], 1: [], 2: [], 3: [], 4: [], 5: [] };
            currentSort = { colIndex: null, direction: 'asc' };

            var wrapper = document.createElement('div');
            wrapper.style.height = '100%';
            listEl.appendChild(wrapper);

            // Grid.js 6.2 の <th> はクリック時に必ず stopPropagation() を呼ぶため、capture フェーズで捕捉する
            wrapper.addEventListener('click', function (e) {
                var filterBtn = e.target.closest ? e.target.closest('.filter-icon-btn') : null;
                if (filterBtn) {
                    e.stopPropagation();
                    toggleFilterMenu(
                        filterBtn,
                        parseInt(filterBtn.getAttribute('data-col-index'), 10),
                        filterBtn.getAttribute('data-col-name')
                    );
                }
            }, true);

            var headerHTML = function (name, idx) {
                return '<div style="display:flex;align-items:center;justify-content:space-between;position:relative">' +
                    U().escapeHtml(name) +
                    '<button class="filter-icon-btn" title="Filter / Sort by ' + U().escapeAttr(name) + '"' +
                    ' data-col-index="' + idx + '" data-col-name="' + U().escapeAttr(name) + '">' +
                    U().Icons.filter + '</button></div>';
            };

            var cols = [
                { name: 'Name', id: 'Name', formatter: function (c) { return window.gridjs.html('<span class="grid-filename" title="' + U().escapeAttr(c) + '">' + U().escapeHtml(c) + '</span>'); } },
                { name: 'Size', id: 'Size', width: '120px', formatter: function (c) { return U().formatBytes(c); } },
                { name: 'Date', id: 'Date', width: '180px', formatter: function (c) { return U().escapeHtml(U().formatDate(c === '' ? null : c)); } },
                { name: 'Type', id: 'Type', width: '90px' },
                { name: 'Encode', id: 'Encode', width: '120px' },
                { name: 'EOL', id: 'EOL', width: '90px' }
            ].map(function (col, idx) {
                return Object.assign({}, col, { name: window.gridjs.html(headerHTML(col.name, idx)), sort: false });
            });

            if (!window.gridjs) throw new Error('Grid.js is not loaded (CDN required)');
            gridInstance = new window.gridjs.Grid({
                columns: cols,
                data: gridData,
                search: false, sort: false, resizable: true,
                pagination: { limit: 500 },
                fixedHeader: true, height: '100%',
                style: {
                    th: { 'background-color': 'var(--bg-secondary)', 'color': 'var(--text-primary)', 'border': '1px solid var(--border-color)' },
                    td: { 'background-color': 'var(--bg-primary)', 'color': 'var(--text-secondary)', 'border': '1px solid var(--border-color)' }
                },
                className: { table: 'custom-grid-table', th: 'custom-grid-th', td: 'custom-grid-td' }
            }).render(wrapper);
        });
    }

    FF.views.Tree = { createTreeElement: createTreeElement, toggleFolder: toggleFolder, loadChildren: loadChildren, shouldInclude: shouldInclude };
    FF.views.List = {
        renderFlatList: renderFlatList,
        downloadCsv: downloadCsv,
        buildCsvText: buildCsvText,
        getCurrentData: function () { return currentGridData; },
        reset: function () {
            if (gridInstance) gridInstance.destroy();
            var menu = document.getElementById('grid-filter-menu');
            if (menu) menu.classList.add('hidden');
            gridInstance = null; originalGridData = []; currentGridData = [];
            activeFilters = { 0: [], 1: [], 2: [], 3: [], 4: [], 5: [] };
            currentSort = { colIndex: null, direction: 'asc' };
            currentFilterColIndex = null;
            filterMenuState = { unique: [], matched: [], selected: new Set() };
        }
    };
})();
