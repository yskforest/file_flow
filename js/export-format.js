// FileFlow — index and metadata output
(function () {
    'use strict';
    const { formatBytes, csvEscape, bomTextBlob, dirnameOf } = FileFlow.utils;
    const {
        yamlFrontmatter, generatedMetadata, markdownText, markdownLink,
        MAX_OUTPUT_WORDS, OUTPUT_WORD_TARGET, CSV_MAX_WORDS, CSV_WORD_TARGET, CSV_MAX_BYTES, INDEX_SHARD_HEAD_EST_WORDS,
        countWords, _buildIndexShardHead, _getExtension
    } = FileFlow.exportCommon;

    // 末尾シャードが極端に小さい場合は直前と均す（結合可能なら結合、不可なら語数で均等2分割）
    function rebalanceTail(shards, wordTarget, canMerge) {
        if (shards.length < 2) return;
        const rowsWordsOf = (rows) => rows.reduce((s, r) => s + countWords(r) + 1, 0);
        if (rowsWordsOf(shards[shards.length - 1]) >= wordTarget * 0.5) return;
        const combined = shards[shards.length - 2].concat(shards[shards.length - 1]);
        if (canMerge(combined, shards.length - 1)) {
            shards.splice(shards.length - 2, 2, combined);
        } else if (combined.length > 2) {
            const total = rowsWordsOf(combined);
            let acc = 0, mid = Math.ceil(combined.length / 2);
            for (let i = 0; i < combined.length; i++) {
                acc += countWords(combined[i]) + 1;
                if (acc >= total / 2) { mid = i + 1; break; }
            }
            mid = Math.max(1, Math.min(combined.length - 1, mid));
            shards.splice(shards.length - 2, 2, combined.slice(0, mid), combined.slice(mid));
        }
    }
    function _shardCsvRows(headerLine, rowLines, baseName, maxBytes) {
        const encoder = new TextEncoder();
        const byteLimit = (maxBytes && maxBytes > 0) ? Math.min(maxBytes, CSV_MAX_BYTES) : CSV_MAX_BYTES;
        const target = CSV_WORD_TARGET;
        const maxWords = CSV_MAX_WORDS;
        const headerWords = countWords(headerLine) + 1;
        const headerBytes = encoder.encode(headerLine + '\n').length + 3; // +3 for UTF-8 BOM
        const shards = [];
        let cur = [];
        let curWords = headerWords;
        let curBytes = headerBytes;
        for (const row of rowLines) {
            const rw = countWords(row) + 1;
            const rb = encoder.encode(row + '\n').length;
            if (cur.length > 0 && (curWords + rw > target || curBytes + rb > byteLimit)) {
                shards.push(cur);
                cur = [];
                curWords = headerWords;
                curBytes = headerBytes;
            }
            cur.push(row);
            curWords += rw;
            curBytes += rb;
        }
        if (cur.length || shards.length === 0) shards.push(cur);

        rebalanceTail(shards, target, (combined) => {
            const mergedText = headerLine + '\n' + combined.join('\n') + '\n';
            return countWords(mergedText) < maxWords &&
                encoder.encode(mergedText).length + 3 <= byteLimit;
        });

        // 実測検証。単語数またはバイト数上限を超過するシャードは半分に再分割する。
        let guard = 0;
        while (guard++ < 1000) {
            let victim = -1;
            const texts = shards.map(rows => headerLine + '\n' + (rows.length ? rows.join('\n') + '\n' : '\n'));
            for (let i = 0; i < texts.length; i++) {
                const overWords = countWords(texts[i]) >= maxWords;
                const overBytes = encoder.encode(texts[i]).length + 3 > byteLimit;
                if ((overWords || overBytes) && shards[i].length > 1) { victim = i; break; }
            }
            if (victim === -1) break;
            const rows = shards[victim];
            const mid = Math.ceil(rows.length / 2);
            shards.splice(victim, 1, rows.slice(0, mid), rows.slice(mid));
        }

        const dot = baseName.lastIndexOf('.');
        const stem = dot > 0 ? baseName.slice(0, dot) : baseName;
        const ext = dot > 0 ? baseName.slice(dot) : '.csv';
        return shards.map((rows, si) => {
            const text = headerLine + '\n' + (rows.length ? rows.join('\n') + '\n' : '\n');
            if (countWords(text) >= MAX_OUTPUT_WORDS) throw new Error('CSV row exceeds the word limit: ' + baseName);
            if (shards.length === 1) {
                return { filename: baseName, blob: bomTextBlob(text, 'text/csv;charset=utf-8;') };
            }
            const num = String(si + 1).padStart(3, '0');
            const total = String(shards.length).padStart(3, '0');
            return { filename: `${stem}_${num}_of_${total}${ext}`, blob: bomTextBlob(text, 'text/csv;charset=utf-8;') };
        });
    }

    function _buildVcxprojCsvRows(projects) {
        const headers = ['Project Name', 'Project Path', 'Configurations', 'Sources', 'Headers', 'Resources', 'Preprocessor Defines', 'Include Directories'];
        const escape = csvEscape;
        const rows = projects.map(p => [
            escape(p.name),
            escape(p.path),
            escape(p.configurations.join('; ')),
            p.sourceFiles.length,
            p.headerFiles.length,
            p.resourceFiles.length,
            escape(p.defines.join('; ')),
            escape(p.includeDirs.join('; '))
        ].join(','));
        return { header: headers.join(','), rows };
    }

    function _buildFolderStructureCsvRows(fileItems) {
        const headers = ['Folder Path', 'Parent Folder', 'Depth', 'File Count', 'Total Size (Bytes)'];
        const escape = csvEscape;
        const folderMap = new Map();
        for (const item of fileItems) {
            const folderPath = dirnameOf(item.relativePath);
            if (!folderMap.has(folderPath)) {
                const parts = folderPath === '.' ? [] : folderPath.split('/');
                const parentFolder = parts.length > 1 ? parts.slice(0, -1).join('/') : (folderPath === '.' ? '' : '.');
                folderMap.set(folderPath, {
                    folderPath,
                    parentFolder,
                    depth: parts.length,
                    fileCount: 0,
                    totalSize: 0
                });
            }
            const info = folderMap.get(folderPath);
            info.fileCount++;
            info.totalSize += (item.size || 0);
        }
        const rows = [...folderMap.values()].map(f => [
            escape(f.folderPath),
            escape(f.parentFolder),
            f.depth,
            f.fileCount,
            f.totalSize
        ].join(','));
        return { header: headers.join(','), rows };
    }

    function _buildTargetFilesCsvRows(fileItems) {
        const headers = ['File Path', 'Project Name', 'Filter Path', 'Size (Bytes)', 'Extension'];
        const escape = csvEscape;
        const rows = fileItems.map(item => [
            escape(item.relativePath),
            escape(item.projectName || ''),
            escape(item.filter || ''),
            item.size || 0,
            escape(_getExtension(item.relativePath))
        ].join(','));
        return { header: headers.join(','), rows };
    }

    function _shardVcxprojCsv(projects, baseName = 'vcxproj_list.csv', maxBytes = Infinity) {
        const { header, rows } = _buildVcxprojCsvRows(projects);
        return _shardCsvRows(header, rows, baseName, maxBytes);
    }

    function _shardFolderStructureCsv(fileItems, baseName = 'folder_structure.csv', maxBytes = Infinity) {
        const { header, rows } = _buildFolderStructureCsvRows(fileItems);
        return _shardCsvRows(header, rows, baseName, maxBytes);
    }

    function _shardTargetFilesCsv(fileItems, baseName = 'target_files_list.csv', maxBytes = Infinity) {
        const { header, rows } = _buildTargetFilesCsvRows(fileItems);
        return _shardCsvRows(header, rows, baseName, maxBytes);
    }

    function _generateVcxprojCsv(projects) {
        const { header, rows } = _buildVcxprojCsvRows(projects);
        const csvText = header + '\n' + (rows.length ? rows.join('\n') + '\n' : '\n');
        return bomTextBlob(csvText, 'text/csv;charset=utf-8;');
    }

    function _generateFolderStructureCsv(fileItems) {
        const { header, rows } = _buildFolderStructureCsvRows(fileItems);
        const csvText = header + '\n' + (rows.length ? rows.join('\n') + '\n' : '\n');
        return bomTextBlob(csvText, 'text/csv;charset=utf-8;');
    }

    function _generateTargetFilesCsv(fileItems) {
        const { header, rows } = _buildTargetFilesCsvRows(fileItems);
        const csvText = header + '\n' + (rows.length ? rows.join('\n') + '\n' : '\n');
        return bomTextBlob(csvText, 'text/csv;charset=utf-8;');
    }

    // =====================================================================
    //  OKF v0.2 Navigation and Codebase Overview
    // =====================================================================

    function rollupDirStats(sortedDirs, maxDepth) {
        const rolled = new Map();
        for (const [dir, s] of sortedDirs) {
            const key = dir === '.' ? '.' : dir.split('/').slice(0, maxDepth).join('/');
            if (!rolled.has(key)) rolled.set(key, { files: 0, exported: 0, binary: 0, size: 0 });
            const t = rolled.get(key);
            t.files += s.files; t.exported += s.exported; t.binary += s.binary; t.size += s.size;
        }
        return [...rolled.entries()].sort((a, b) => a[0].localeCompare(b[0]));
    }

    function buildDirectoryShards({ rootName, fullDirRows, byteLimit, wordLimit, generatedAt, encoder }) {
        const dirTableHead = ['## Full Directory Structure', '', '| Directory | Files | Exported | Non-Exported | Size |', '|---|---|---|---|---|'].join('\n') + '\n';
        const makeHead = (num, total) => yamlFrontmatter({
            type: 'codebase_directory_shard',
            title: `${rootName} — Directory Structure (${num}/${total})`,
            description: 'Complete per-directory file counts and sizes.',
            generated: generatedMetadata(generatedAt),
            sources: [{ resource: '/codebase.md', title: 'Codebase overview' }],
            index_of: 'codebase.md', shard_number: num, total_shards: total
        }) + '\n# Full Directory Structure\n\n> Load ' + markdownLink('index.md', 'index.md') +
            ' first. See ' + markdownLink('Codebase overview', 'codebase.md') + ' for summary.\n\n';
        const headBytesEst = encoder.encode(makeHead(1, 999) + dirTableHead).length + 64;
        const headWordsEst = countWords(dirTableHead) + INDEX_SHARD_HEAD_EST_WORDS;
        const shards = [];
        let cur = [], curBytes = headBytesEst, curWords = headWordsEst;
        for (const row of fullDirRows) {
            const rb = encoder.encode(row + '\n').length;
            const rw = countWords(row) + 1;
            if (cur.length > 0 && (curBytes + rb > byteLimit || curWords + rw > wordLimit)) {
                shards.push(cur);
                cur = []; curBytes = headBytesEst; curWords = headWordsEst;
            }
            cur.push(row); curBytes += rb; curWords += rw;
        }
        if (cur.length) shards.push(cur);
        let guard = 0;
        while (guard++ < 1000) {
            let victim = -1;
            for (let i = 0; i < shards.length; i++) {
                const t = makeHead(i + 1, shards.length) + dirTableHead + shards[i].join('\n') + '\n';
                if ((countWords(t) >= MAX_OUTPUT_WORDS || (byteLimit !== Infinity && encoder.encode(t).length + 3 > byteLimit)) && shards[i].length > 1) {
                    victim = i; break;
                }
            }
            if (victim === -1) break;
            const mid = Math.ceil(shards[victim].length / 2);
            shards.splice(victim, 1, shards[victim].slice(0, mid), shards[victim].slice(mid));
        }
        return shards.map((rows, si) => {
            const num = String(si + 1).padStart(3, '0');
            const total = String(shards.length).padStart(3, '0');
            return {
                filename: `index_dirs_${num}_of_${total}.md`,
                blob: bomTextBlob(makeHead(si + 1, shards.length) + dirTableHead + rows.join('\n') + '\n', 'text/markdown;charset=utf-8'),
                isDirShard: true
            };
        });
    }

    /**
     * Generate OKF-compliant index file(s) — master table of contents.
     * All-Filesテーブルが上限を超える場合は `codebase.md` + `index_files_*` に分割する。
     * Directory Structure が巨大で `codebase.md` に収まらない場合は上位階層へ集約し、全件を `index_dirs_*` に分割出力する。
     * @returns {Array<{filename: string, blob: Blob}>} index.md, codebase.md, optional dir/catalogue shards
     */
    function _generateIndexMd({ rootName, mode, ext, allFilesInfo, fileItems, results, partFileList, projects, maxIndexBytes, generatedAt = new Date().toISOString() }) {
        const encoder = new TextEncoder();
        const byteLimit = (maxIndexBytes && maxIndexBytes > 0) ? maxIndexBytes : Infinity;
        const wordLimit = OUTPUT_WORD_TARGET;
        const totalFiles = allFilesInfo.length;
        const exportedFiles = allFilesInfo.filter(f => f.isExportTarget).length;
        const binaryFiles = totalFiles - exportedFiles;
        const totalSizeBytes = allFilesInfo.reduce((sum, f) => sum + f.size, 0);
        const exportedSizeBytes = fileItems.reduce((sum, f) => sum + f.size, 0);
        const totalParts = results.length;

        // Build directory stats
        const dirStats = new Map();
        for (const f of allFilesInfo) {
            const dir = dirnameOf(f.relativePath);
            if (!dirStats.has(dir)) {
                dirStats.set(dir, { files: 0, exported: 0, binary: 0, size: 0 });
            }
            const s = dirStats.get(dir);
            s.files++;
            s.size += f.size;
            if (f.isExportTarget) s.exported++;
            else s.binary++;
        }

        // Build file-to-part mapping（分割ファイルは複数パートに属する）
        const filePartMap = new Map();
        if (partFileList) {
            for (let i = 0; i < partFileList.length; i++) {
                for (const f of partFileList[i]) {
                    if (!filePartMap.has(f.path)) filePartMap.set(f.path, []);
                    const arr = filePartMap.get(f.path);
                    if (!arr.includes(i + 1)) arr.push(i + 1);
                }
            }
        }

        // Overview is a concept; the reserved root index is generated separately.
        const lines = [yamlFrontmatter({
            type: 'codebase_overview', title: `${rootName} — Codebase Overview`,
            description: 'Export scope, directory counts, source-part mapping and per-file inclusion status.',
            tags: ['codebase', 'overview'], generated: generatedMetadata(generatedAt),
            sources: [{ resource: 'Local directory snapshot: ' + rootName, title: rootName }],
            export_mode: mode, total_files: totalFiles, total_directories: dirStats.size,
            total_size_bytes: totalSizeBytes, exported_text_files: exportedFiles,
            non_exported_files: binaryFiles, export_parts: totalParts
        }), ''];

        // --- Summary ---
        lines.push(`# ${markdownText(rootName)} — Codebase Overview`);
        lines.push('');
        lines.push('> **Load this file first.** It provides the complete structural overview of the exported codebase.');
        lines.push('> ' + markdownLink('Bundle contents', 'index.md') + ' lists every document. Source parts contain embedded code; local input paths name the original snapshot.');
        lines.push('');
        lines.push('## Export Summary');
        lines.push('');
        lines.push('| Metric | Value |');
        lines.push('|---|---|');
        lines.push(`| Root Workspace | \`${rootName}\` |`);
        lines.push(`| Export Mode | ${mode === 'vcxproj' ? 'Visual Studio (vcxproj)' : 'Folder Structure'} |`);
        lines.push(`| Total Files | ${totalFiles.toLocaleString()} |`);
        lines.push(`| Exported (Text) Files | ${exportedFiles.toLocaleString()} |`);
        lines.push(`| Non-Exported Files | ${binaryFiles.toLocaleString()} |`);
        lines.push(`| Total Size | ${formatBytes(totalSizeBytes)} |`);
        lines.push(`| Exported Size | ${formatBytes(exportedSizeBytes)} |`);
        lines.push(`| Export Parts | ${totalParts} file(s) |`);
        lines.push('');

        // --- Build Units (vcxproj mode) ---
        if (mode === 'vcxproj' && projects && projects.length > 0) {
            lines.push('## Build Units (Visual Studio Projects)');
            lines.push('');
            lines.push('| Project | Sources | Headers | Resources | Configs |');
            lines.push('|---|---|---|---|---|');
            for (const p of projects) {
                const configs = p.configurations.length ? p.configurations.join(', ') : 'Default';
                lines.push(`| \`${p.name}\` | ${p.sourceFiles.length} | ${p.headerFiles.length} | ${p.resourceFiles.length} | ${configs} |`);
            }
            lines.push('');

            // Defines & Includes (compact)
            for (const p of projects) {
                if (p.defines.length || p.includeDirs.length) {
                    lines.push(`### ${p.name}`);
                    if (p.defines.length) {
                        lines.push(`- **Defines**: \`${p.defines.join('; ')}\``);
                    }
                    if (p.includeDirs.length) {
                        lines.push(`- **Include Dirs**: \`${p.includeDirs.join('; ')}\``);
                    }
                    lines.push('');
                }
            }
        }

        // --- Directory Structure Table ---
        lines.push('## Directory Structure');
        lines.push('');
        lines.push('| Directory | Files | Exported | Non-Exported | Size |');
        lines.push('|---|---|---|---|---|');

        const sortedDirs = [...dirStats.entries()].sort((a, b) => a[0].localeCompare(b[0]));
        for (const [dir, s] of sortedDirs) {
            lines.push(`| \`${dir}/\` | ${s.files} | ${s.exported} | ${s.binary} | ${formatBytes(s.size)} |`);
        }
        lines.push('');

        // --- Export Parts Map ---
        if (totalParts > 0) {
            lines.push('## Export Parts Map');
            lines.push('');
            lines.push(`| Part | Filename | Files | Primary Directories |`);
            lines.push('|---|---|---|---|');

            for (let i = 0; i < partFileList.length; i++) {
                const pFiles = partFileList[i];
                const filename = results[i].filename;

                // Aggregate directories
                const dirCounts = new Map();
                for (const f of pFiles) {
                    const dir = dirnameOf(f.path);
                    dirCounts.set(dir, (dirCounts.get(dir) || 0) + 1);
                }
                const topDirs = [...dirCounts.entries()]
                    .sort((a, b) => b[1] - a[1])
                    .slice(0, 5)
                    .map(([d, c]) => `\`${d}/\` (${c})`)
                    .join(', ');

                lines.push(`| ${i + 1} | ${markdownLink(filename, filename)} | ${pFiles.length} | ${topDirs} |`);
            }
            lines.push('');
        }

        // --- Full File List（上限超過時はシャード分割） ---
        const allRows = [];
        for (let i = 0; i < allFilesInfo.length; i++) {
            const f = allFilesInfo[i];
            const type = f.status || (f.excluded ? 'excluded' : (f.isExportTarget ? 'text' : 'non-target'));
            const partsHit = filePartMap.get(f.relativePath);
            const partStr = partsHit ? partsHit.map(part => markdownLink(String(part), results[part - 1].filename)).join(', ') : '—';
            allRows.push(`| ${i + 1} | \`${f.relativePath}\` | ${formatBytes(f.size)} | ${type} | ${partStr} |`);
        }

        let headText = lines.join('\n') + '\n';
        const tableHead = ['## All Files', '', '| # | Path | Size | Type | Part |', '|---|---|---|---|---|'];
        const tableHeadText = tableHead.join('\n') + '\n';

        // ヘッダ単体で上限超えの場合は、全ディレクトリを index_dirs_* へ損失なくシャード出力し、
        // codebase.md 側は上位階層へ集約（A〜Z全サブシステムを保持）する
        let dirShards = [];
        const headFits = (h) => countWords(h) + countWords(tableHeadText) < wordLimit &&
            (byteLimit === Infinity || encoder.encode(h).length + encoder.encode(tableHeadText).length < byteLimit);
        if (!headFits(headText)) {
            const dirHeaderIdx = lines.findIndex(l => l === '| Directory | Files | Exported | Non-Exported | Size |');
            if (dirHeaderIdx !== -1) {
                let start = dirHeaderIdx + 2;
                let end = start;
                while (end < lines.length && lines[end] !== '') end++;
                const fullDirRows = lines.slice(start, end);
                dirShards = buildDirectoryShards({ rootName, fullDirRows, byteLimit, wordLimit, generatedAt, encoder });
                const dirLinkList = dirShards.slice(0, 3).map(d => markdownLink(d.filename, d.filename)).join(', ') +
                    (dirShards.length > 3 ? ` … (${dirShards.length} files)` : '');

                let replaced = false;
                for (const depth of [3, 2, 1]) {
                    const rolled = rollupDirStats(sortedDirs, depth);
                    const rolledRows = rolled.map(([dir, s]) => `| \`${dir}/\` | ${s.files} | ${s.exported} | ${s.binary} | ${formatBytes(s.size)} |`);
                    const note = `> Rolled up to depth ≤ ${depth} (${rolled.length.toLocaleString()} of ${sortedDirs.length.toLocaleString()} directories). Full table: ${dirLinkList}`;
                    const candidate = lines.slice(0, start).join('\n') + '\n' + rolledRows.join('\n') + '\n\n' + note + '\n' + lines.slice(end).join('\n') + '\n';
                    if (headFits(candidate)) {
                        lines.splice(start, end - start, ...rolledRows, '', note);
                        headText = lines.join('\n') + '\n';
                        replaced = true;
                        break;
                    }
                }
                if (!replaced) {
                    const rolled = rollupDirStats(sortedDirs, 1);
                    const rolledRows = rolled.map(([dir, s]) => `| \`${dir}/\` | ${s.files} | ${s.exported} | ${s.binary} | ${formatBytes(s.size)} |`);
                    let keep = rolledRows.length;
                    while (keep > 0 && !headFits(lines.slice(0, start).join('\n') + '\n' +
                        rolledRows.slice(0, keep).join('\n') +
                        `\n\n> Full directory table (${sortedDirs.length.toLocaleString()} directories): ${dirLinkList}\n` +
                        lines.slice(end).join('\n') + '\n')) {
                        keep = Math.floor(keep / 2);
                    }
                    const kept = rolledRows.slice(0, keep);
                    kept.push('', `> Full directory table (${sortedDirs.length.toLocaleString()} directories): ${dirLinkList}`);
                    lines.splice(start, end - start, ...kept);
                    headText = lines.join('\n') + '\n';
                }
            }
        }
        const headBytes = encoder.encode(headText).length;
        const tableHeadBytes = encoder.encode(tableHeadText).length;

        // 行単位でシャード割付（バイト制限と単語数制限の厳しい方）
        const headWords = countWords(headText);
        const tableHeadWords = countWords(tableHeadText);
        const shards = [];
        let cur = [];
        let curBytes = headBytes + tableHeadBytes;
        let curWords = headWords + tableHeadWords;
        const nextShardHeadBytes = tableHeadBytes + 1200;
        const nextShardHeadWords = tableHeadWords + INDEX_SHARD_HEAD_EST_WORDS;
        for (const row of allRows) {
            const rb = encoder.encode(row + '\n').length;
            const rw = countWords(row) + 1;
            if (cur.length > 0 && (curBytes + rb > byteLimit || curWords + rw > wordLimit)) {
                shards.push(cur);
                cur = [];
                curBytes = nextShardHeadBytes;
                curWords = nextShardHeadWords;
            }
            cur.push(row);
            curBytes += rb;
            curWords += rw;
        }
        if (cur.length || shards.length === 0) shards.push(cur);

        rebalanceTail(shards, wordLimit, (combined, trialLen) => {
            const masterTrial = trialLen > 1
                ? headText.replace('| Export Parts |',
                    `| Index Shard Files | ${trialLen} file(s) (\`codebase.md\` + \`index_files_*\`) |\n| Export Parts |`)
                : headText;
            const mergedText = trialLen === 1
                ? masterTrial + tableHeadText + combined.join('\n') + '\n'
                : _buildIndexShardHead(rootName, trialLen, trialLen, generatedAt) + tableHeadText + combined.join('\n') + '\n';
            return countWords(mergedText) < MAX_OUTPUT_WORDS &&
                (byteLimit === Infinity || encoder.encode(mergedText).length <= byteLimit);
        });

        // 実測検証：各シャードの最終テキストが50万語未満になるまで半分に再分割する
        const buildShardTextForCheck = (rows, si, totalShards, masterHead) => {
            if (totalShards === 1) return masterHead + tableHeadText + rows.join('\n') + '\n';
            if (si === 0) return masterHead + tableHeadText + rows.join('\n') + '\n';
            const shardNum = si + 1;
            const shardHead = _buildIndexShardHead(rootName, shardNum, totalShards, generatedAt);
            return shardHead + tableHeadText + rows.join('\n') + '\n';
        };
        let guard = 0;
        while (guard++ < 1000) {
            let masterHeadTmp = headText;
            if (shards.length > 1) {
                masterHeadTmp = headText.replace('| Export Parts |',
                    `| Index Shard Files | ${shards.length} file(s) (\`codebase.md\` + \`index_files_*\`) |\n| Export Parts |`);
            }
            let victim = -1;
            for (let i = 0; i < shards.length; i++) {
                const t = buildShardTextForCheck(shards[i], i, shards.length, masterHeadTmp);
                if (countWords(t) >= MAX_OUTPUT_WORDS ||
                    (byteLimit !== Infinity && encoder.encode(t).length + 3 > byteLimit && shards[i].length > 1)) {
                    if (shards[i].length > 1) { victim = i; break; }
                }
            }
            if (victim === -1) break;
            const rows = shards[victim];
            const mid = Math.ceil(rows.length / 2);
            shards.splice(victim, 1, rows.slice(0, mid), rows.slice(mid));
        }

        let masterHeadText = headText;
        if (shards.length > 1) {
            masterHeadText = headText.replace('| Export Parts |',
                `| Index Shard Files | ${shards.length} file(s) (\`codebase.md\` + \`index_files_*\`) |\n| Export Parts |`);
        }

        const indexFiles = shards.map((rows, si) => {
            const shardNum = si + 1;
            if (shards.length === 1) {
                return { filename: 'codebase.md', blob: bomTextBlob(masterHeadText + tableHeadText + rows.join('\n') + '\n', 'text/markdown;charset=utf-8') };
            }
            if (si === 0) {
                return { filename: 'codebase.md', blob: bomTextBlob(masterHeadText + tableHeadText + rows.join('\n') + '\n', 'text/markdown;charset=utf-8') };
            }
            const shardHead = _buildIndexShardHead(rootName, shardNum, shards.length, generatedAt);
            const num = String(shardNum).padStart(3, '0');
            const totalNum = String(shards.length).padStart(3, '0');
            return { filename: `index_files_${num}_of_${totalNum}.md`, blob: bomTextBlob(shardHead + tableHeadText + rows.join('\n') + '\n', 'text/markdown;charset=utf-8') };
        });
        if (dirShards.length) {
            indexFiles.splice(1, 0, ...dirShards);
        }
        for (const output of indexFiles) {
            if (output.blob.size > byteLimit) throw new Error('Index size limit is too small for headers or a file row: ' + output.filename);
        }
        const navigation = [
            yamlFrontmatter({ okf_version: '0.2' }),
            '# ' + markdownText(rootName) + ' — Bundle Contents', '',
            '## Overview and file catalogues', '',
            ...indexFiles.map((file, i) => '* ' + markdownLink(file.filename, file.filename) +
                (i === 0 ? ' - Export scope, directory counts, source-part mapping and per-file inclusion status.'
                    : file.isDirShard ? ' - Complete per-directory file counts and sizes.'
                        : ' - Continuation of the per-file catalogue.')),
            '', '## Source code', '',
            ...results.map(file => '* ' + markdownLink(file.filename, file.filename) + ' - Source excerpts with paths and provenance.'),
            ''
        ].join('\n');
        if (encoder.encode(navigation).length + 3 > byteLimit || countWords(navigation) >= MAX_OUTPUT_WORDS) {
            throw new Error('Index size limit is too small for bundle navigation');
        }
        indexFiles.unshift({ filename: 'index.md', blob: bomTextBlob(navigation, 'text/markdown;charset=utf-8') });
        return indexFiles;
    }

    // =====================================================================
    //  Helper Functions
    // =====================================================================

    FileFlow.exportFormat = { _shardCsvRows, _shardTargetFilesCsv, _shardFolderStructureCsv, _shardVcxprojCsv, _generateTargetFilesCsv, _generateFolderStructureCsv, _generateVcxprojCsv, _generateIndexMd };
})();
