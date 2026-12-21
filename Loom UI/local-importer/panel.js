import { createHelpDialog } from '../help-dialog.js';

/** File and repository inputs for Loom UI's shared extension manager. */
export function createImporterTools(session) {
    const root = document.createElement('div');
    root.className = 'loom-import-tools loom-local-importer';
    const style = document.createElement('style');
    style.textContent = '.loom-import-tools .li-row{display:flex;gap:6px;flex-wrap:wrap;align-items:center;margin:6px 0}.loom-import-tools button{min-height:32px;padding:4px 9px;cursor:pointer}.loom-import-tools button:disabled{opacity:.55;cursor:default}.loom-import-tools input:not([type=file]){min-height:32px;padding:4px 8px}.loom-import-tools .li-status{white-space:pre-wrap;margin:5px 0}.loom-import-tools .li-error{color:var(--warning-color,#f99)}.loom-import-tools .li-preview{border-top:1px solid var(--SmartThemeBorderColor,#555);padding-top:6px;margin-top:6px}.loom-import-tools .li-files{max-height:100px;overflow:auto;white-space:pre-wrap;font-size:.8em}.loom-import-tools h4{margin:3px 0}.loom-import-tools .li-repo{flex:1 1 12em;min-width:0}@media (max-width:600px),(pointer:coarse){.loom-import-tools button,.loom-import-tools input:not([type=file]){min-height:44px}.loom-import-tools .li-row{gap:7px}}';
    root.append(style);
    const help = createHelpDialog({ title: '扩展安装说明' });
    root.append(help.element);
    const pickers = document.createElement('div'); pickers.className = 'li-row'; root.append(pickers);
    const zip = document.createElement('input'); zip.type = 'file'; zip.accept = '.zip,application/zip,application/x-zip-compressed'; zip.hidden = true; zip.dataset.localImport = 'zip';
    const folder = document.createElement('input'); folder.type = 'file';
    const supportsDirectory = 'webkitdirectory' in folder;
    folder.multiple = true; folder.setAttribute('webkitdirectory', ''); folder.hidden = true; folder.dataset.localImport = 'folder';
    const files = document.createElement('input'); files.type = 'file';
    const supportsMultiple = 'multiple' in files;
    files.multiple = true; files.hidden = true; files.dataset.localImport = 'files';
    root.append(zip, folder, files);
    const controls = [];
    const unavailable = new Set();
    let busy = false, preview = null, legacy = [], message = '正在准备账户存储…', isError = false, disposed = false;
    const isLive = () => !disposed && !session.signal.aborted;
    function button(parent, label, action, handler) {
        const element = document.createElement('button'); element.type = 'button'; element.className = 'menu_button';
        element.textContent = label; element.dataset.action = action;
        element.addEventListener('click', () => { if (isLive() && !element.disabled) handler(); });
        parent.append(element); return element;
    }
    controls.push(button(pickers, '选择 ZIP（推荐）', 'choose-zip', () => { zip.value = ''; zip.click(); }));
    const helpButton = button(pickers, '使用说明', 'help', () => help.open([
        '确认安装后才执行代码；请只安装信任的扩展。离线包保存在当前浏览器。',
        '选择完整 ZIP 无需解压。包需包含 manifest.json、JavaScript 入口及全部依赖。包仅存当前浏览器与账户，不写服务器目录；清除站点数据会删除包，请保留原始包。',
        'GitHub 预览会检查默认分支提交，确认后安装或更新。请在确认前核对仓库、作者、权限与版本。',
        '文件夹选择需提供真实相对路径；根目录多选不能读取未选择文件或压平子目录。支持 store/deflate ZIP，最多 512 项、单文件 5 MiB、总量 20 MiB。',
        '单用户查找旧包只适用于个人浏览器。旧库可能来自以前同名账户，仅恢复自己确认拥有且信任的包。',
    ], helpButton));

    const more = document.createElement('details'); more.className = 'li-more';
    const moreSummary = document.createElement('summary'); moreSummary.textContent = '文件夹、GitHub 与旧包恢复'; more.append(moreSummary); root.append(more);
    const secondary = document.createElement('div'); secondary.className = 'li-row'; more.append(secondary);
    const chooseFolder = button(secondary, '选择文件夹', 'choose-folder', () => { folder.value = ''; folder.click(); });
    controls.push(chooseFolder); if (!supportsDirectory) unavailable.add(chooseFolder);
    const chooseFiles = button(secondary, '多选根目录文件', 'choose-files', () => { files.value = ''; files.click(); });
    controls.push(chooseFiles); if (!supportsMultiple) unavailable.add(chooseFiles);
    const repo = document.createElement('input'); repo.type = 'text'; repo.className = 'text_pole li-repo';
    repo.dataset.localImport = 'github'; repo.placeholder = 'GitHub 公开仓库，如 owner/repo';
    repo.setAttribute('aria-label', 'GitHub 公开仓库'); secondary.append(repo);
    const githubButton = button(secondary, '预览 GitHub', 'preview-github', () => {
        const value = repo.value.trim();
        if (!value) { setMessage('请输入 GitHub 公开仓库。', true); return; }
        readSelection(input => session.previewGitHub(input), value, ' GitHub 扩展');
    }); controls.push(githubButton);
    if (!supportsDirectory) text(more, '当前浏览器未提供文件夹选择，请使用完整 ZIP。', 'li-hint');
    if (!supportsMultiple) text(more, '当前浏览器未提供多文件选择，请使用 ZIP。', 'li-hint');
    const legacyBox = document.createElement('div'); legacyBox.dataset.localImport = 'legacy'; more.append(legacyBox);
    const summary = document.createElement('div'); summary.className = 'li-hint'; summary.dataset.localImport = 'counts'; root.insertBefore(summary, more);
    const management = document.createElement('div'); management.className = 'li-row'; management.dataset.localImport = 'management'; root.insertBefore(management, more);
    const retryButton = button(management, '重试未运行项', 'retry-failed', () => work(async () => {
        const retryable = (session.manager?.list?.() ?? []).filter(entry => entry.enabled && entry.state !== 'active');
        let failed = 0;
        for (const entry of retryable) {
            try { await session.manager.reload(entry.id); } catch { failed++; }
        }
        setMessage(failed ? `已重试 ${retryable.length - failed} 个包，${failed} 个仍未运行。` : `已重试 ${retryable.length} 个包。`, failed > 0);
    }));
    const checkAllButton = button(management, '检查全部 GitHub 更新', 'check-all', () => work(async () => {
        const tracked = (session.manager?.list?.() ?? []).filter(entry => entry.github);
        let failed = 0;
        for (const entry of tracked) {
            try { await session.checkUpdate?.(entry.id); } catch { failed++; }
        }
        setMessage(failed ? `已检查 ${tracked.length - failed} 个 GitHub 包，${failed} 个检查失败。` : `已检查 ${tracked.length} 个 GitHub 包。`, failed > 0);
    }));
    const status = document.createElement('div'); status.className = 'li-status'; status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite'); status.dataset.localImport = 'status'; root.append(status);
    const previewBox = document.createElement('div'); previewBox.className = 'li-preview'; previewBox.dataset.localImport = 'preview'; root.append(previewBox);

    function text(parent, value, className = '') {
        const element = document.createElement('div'); element.className = className; element.textContent = value; parent.append(element); return element;
    }
    function setMessage(value, error = false) {
        if (!isLive()) return; message = value; isError = error; render();
    }
    async function work(action) {
        if (busy || !isLive() || !session.ready || !session.manager) return;
        busy = true; render();
        try { await action(); }
        catch (error) { if (isLive()) setMessage(error.message || String(error), true); }
        finally { busy = false; render(); }
    }
    function readSelection(reader, selected, label) {
        void work(async () => {
            preview = null; setMessage('正在校验' + label + '，尚未执行代码…');
            const result = await reader(selected);
            if (!isLive()) return;
            preview = result;
            setMessage(result.action === 'identical' ? '相同内容已安装，无需重复安装。' : '校验完成。请核对扩展信息后确认。');
        });
    }
    session.showPreview = (result, statusMessage) => {
        if (!isLive()) return;
        preview = result; legacy = []; setMessage(statusMessage);
        root.scrollIntoView?.({ block: 'nearest' });
    };
    zip.addEventListener('change', () => { const file = zip.files?.[0]; if (file) readSelection(value => session.previewZip(value), file, ' ZIP'); });
    folder.addEventListener('change', () => {
        const selected = Array.from(folder.files ?? []); if (!selected.length) return;
        if (unavailable.has(chooseFolder)) { setMessage('当前浏览器未提供文件夹选择，请使用完整 ZIP。', true); return; }
        readSelection(value => session.previewDirectory(value), selected, '文件夹');
    });
    files.addEventListener('change', () => {
        const selected = Array.from(files.files ?? []); if (!selected.length) return;
        if (unavailable.has(chooseFiles)) { setMessage('当前浏览器未提供多文件选择，请使用完整 ZIP。', true); return; }
        readSelection(value => session.previewFiles(value), selected, '根目录文件');
    });
    function render() {
        if (disposed) return;
        const available = Boolean(session.manager && session.ready && !session.signal.aborted);
        for (const item of controls) item.disabled = busy || !available || unavailable.has(item);
        repo.disabled = busy || !available;
        const packages = session.manager?.list?.() ?? [];
        const retryable = packages.filter(entry => entry.enabled && entry.state !== 'active');
        const tracked = packages.filter(entry => entry.github);
        const running = packages.filter(entry => entry.state === 'active').length;
        const disabled = packages.filter(entry => entry.enabled === false).length;
        summary.textContent = available
            ? `已安装 ${packages.length} · 运行中 ${running} · 已停用 ${disabled} · 待重试 ${retryable.length}`
            : '';
        management.hidden = !available || packages.length === 0;
        retryButton.disabled = busy || !available || retryable.length === 0;
        checkAllButton.disabled = busy || !available || tracked.length === 0 || typeof session.checkUpdate !== 'function';
        status.textContent = message + (session.manager?.warning ? '\n' + session.manager.warning : '');
        status.classList.toggle('li-error', isError);
        root.setAttribute('aria-busy', String(busy || !session.ready));
        previewBox.replaceChildren(); legacyBox.replaceChildren();
        if (preview) {
            const manifest = preview.pkg.manifest;
            text(previewBox, manifest.name + ' · ' + manifest.version, 'li-title');
            text(previewBox, 'ID：' + manifest.id + '　作者：' + (manifest.author ?? '未声明'));
            text(previewBox, preview.pkg.files.length + ' 个文件 · ' + (preview.pkg.byteLength / 1024).toFixed(1) + ' KiB · 入口 ' + manifest.entry);
            text(previewBox, '依赖：' + (manifest.dependencies.join('、') || '无') + '\n声明权限：' + (manifest.permissions.join('、') || '无'), 'li-hint');
            if (preview.github) text(previewBox, 'GitHub：' + preview.github.repo + ' @ ' + preview.github.sha, 'li-hint');
            if (preview.previousGitHub && preview.github && preview.previousGitHub.repo !== preview.github.repo) {
                text(previewBox, '确认后将更换 GitHub 来源：' + preview.previousGitHub.repo + ' → ' + preview.github.repo, 'li-error');
            } else if (preview.previousGitHub && !preview.github && preview.action === 'update') {
                text(previewBox, '本地更新将解绑 GitHub 来源：' + preview.previousGitHub.repo, 'li-error');
            }
            if (preview.plan.externalImports.length) text(previewBox, '外部模块：\n' + preview.plan.externalImports.join('\n'), 'li-hint');
            if (preview.plan.notes?.length) text(previewBox, '包兼容提示：\n' + preview.plan.notes.join('\n'), 'li-hint');
            const filesDetails = document.createElement('details'); filesDetails.className = 'li-meta';
            const fileSummary = document.createElement('summary'); fileSummary.textContent = '文件与 SHA-256 指纹'; filesDetails.append(fileSummary);
            text(filesDetails, preview.contentHash, 'li-hint'); text(filesDetails, preview.pkg.files.map(file => file.path).join('\n'), 'li-files');
            previewBox.append(filesDetails);
            const actions = document.createElement('div'); actions.className = 'li-row'; previewBox.append(actions);
            const label = preview.action === 'update'
                ? '更新 ' + (preview.previousVersion ?? '未知') + ' → ' + manifest.version + (preview.previousEnabled === false ? '（保持停用）' : '（保留数据）')
                : preview.action === 'track' ? '绑定 GitHub 来源' : preview.action === 'identical' ? '已安装相同内容' : preview.restoreDisabled ? '恢复并保持停用' : '安装并运行';
            const selected = preview;
            const install = button(actions, label, 'install', () => work(async () => {
                if (selected !== preview) return;
                const result = await session.manager.install(selected);
                if (!isLive()) return;
                preview = null;
                if (selected.restoreDisabled) setMessage('旧包已恢复，保持停用。');
                else if (result.tracked) setMessage('已绑定 GitHub 来源，未重新安装或运行。');
                else if (result.identical) setMessage('相同内容已安装，无需重复安装。');
                else if (result.enabled === false) setMessage('更新已保存，扩展保持停用，数据和授权已保留。');
                else if (result.pendingDependencies) setMessage('已安装到扩展管理器，等待依赖。');
                else setMessage(selected.action === 'update' ? '扩展已更新并运行。' : '扩展已安装并运行。');
            }));
            install.disabled = busy || !available || preview.action === 'identical';
            const cancel = button(actions, '取消预览', 'cancel-preview', () => { preview = null; setMessage('已取消，未安装所选包。'); });
            cancel.disabled = busy || !available;
        }
        if (available && session.findLegacy) {
            button(legacyBox, '查找旧安装包', 'find-legacy', () => work(async () => {
                preview = null;
                const result = await session.findLegacy();
                if (!isLive()) return;
                legacy = result.items;
                setMessage('找到 ' + result.items.length + ' 个旧包，未安装。' + (result.failed ? ' ' + result.failed + ' 个旧库读取失败。' : ''), Boolean(result.failed));
            }));
            const installed = new Set(session.manager.list().map(item => item.id));
            for (const item of legacy) {
                if (installed.has(item.id)) continue;
                text(legacyBox, [item.id, item.version, new Date(item.updatedAt).toLocaleString(), item.enabled ? '已启用' : '已停用'].join(' · '), 'li-hint');
                button(legacyBox, '预览旧包', 'preview-legacy', () => readSelection(session.previewLegacy, item, '旧包')).disabled = busy;
            }
        }
    }
    session.render = render;
    session.setMessage = setMessage;
    session.disposePanel = () => {
        if (disposed) return;
        preview = null; for (const item of root.querySelectorAll('button')) item.disabled = true;
        help.destroy(); disposed = true; session.render = () => {}; session.setMessage = () => {}; session.showPreview = () => {};
    };
    render();
    return root;
}
