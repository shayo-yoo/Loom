import { createHelpDialog } from '../help-dialog.js';

/** Loom UI's installation panel; the package manager retains byte ownership. */
export function createImporterPanel(session) {
    const root = document.createElement('details');
    root.className = 'loom-local-importer';
    root.open = true;
    const summary = document.createElement('summary'); summary.textContent = '本地扩展导入'; root.append(summary);
    const style = document.createElement('style');
    style.textContent = `.loom-local-importer{margin:6px 0;padding:8px;border:1px solid var(--SmartThemeBorderColor,#555);border-radius:8px;overflow-wrap:anywhere}.loom-local-importer summary{font-weight:bold;cursor:pointer}.loom-local-importer .li-row{display:flex;gap:6px;flex-wrap:wrap;align-items:center;margin-top:6px}.loom-local-importer button{min-height:32px;padding:4px 9px;cursor:pointer}.loom-local-importer button:disabled{opacity:.55;cursor:default}.loom-local-importer input:not([type=file]){min-height:32px;padding:4px 8px}.loom-local-importer .li-hint{font-size:.8em;opacity:.8;white-space:pre-wrap;margin:5px 0}.loom-local-importer .li-status{white-space:pre-wrap;margin:5px 0}.loom-local-importer .li-error{color:var(--warning-color,#f99)}.loom-local-importer .li-preview,.loom-local-importer .li-package{border-top:1px solid var(--SmartThemeBorderColor,#555);padding-top:6px;margin-top:6px}.loom-local-importer .li-preview:empty{display:none}.loom-local-importer .li-files{max-height:100px;overflow:auto;white-space:pre-wrap;font-size:.8em}.loom-local-importer h4{margin:3px 0}.loom-local-importer .li-package-head{display:flex;align-items:baseline;justify-content:space-between;gap:8px}.loom-local-importer .li-name{font-weight:bold;min-width:0}.loom-local-importer .li-state{font-size:.8em;white-space:nowrap}.loom-local-importer .li-meta{margin-top:4px}.loom-local-importer .li-meta>summary,.loom-local-importer .li-more>summary{font-size:.85em;opacity:.85}.loom-local-importer .li-more{margin-top:5px}.loom-local-importer .li-repo{flex:1 1 12em;min-width:0}`;
    style.textContent += '.loom-local-importer [hidden]{display:none!important}@media (max-width:600px),(pointer:coarse){.loom-local-importer button{min-height:44px}.loom-local-importer input:not([type=file]){min-height:44px}.loom-local-importer summary{box-sizing:border-box;min-height:44px;padding:10px 0}.loom-local-importer .li-row{gap:7px}}';
    root.append(style);
    const help = createHelpDialog({ title: '扩展安装说明' });
    const helpText = ['确认安装后才执行代码；请只安装信任的扩展。包保存在当前浏览器。'];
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
    const chooserButtons = [];
    const unsupportedPickers = new Set();
    let busy = false;
    let preview = null;
    let legacy = [];
    const expanded = new Map();
    let message = '正在准备账户存储…';
    let isError = false;
    let disposed = false;
    const isLive = () => !disposed && !session.signal.aborted;
    function button(parent, text, action, handler) {
        const element = document.createElement('button'); element.type = 'button'; element.className = 'menu_button'; element.textContent = text; element.dataset.action = action;
        element.addEventListener('click', () => { if (isLive() && !element.disabled) handler(); }); parent.append(element); return element;
    }
    chooserButtons.push(button(pickers, '选择 ZIP（推荐）', 'choose-zip', () => { zip.value = ''; zip.click(); }));
    const helpButton = button(pickers, '使用说明', 'help', () => help.open(helpText, helpButton));
    const more = document.createElement('details'); more.className = 'li-more'; more.dataset.importMore = '';
    const moreSummary = document.createElement('summary'); moreSummary.textContent = '文件夹、GitHub 与旧包恢复'; more.append(moreSummary); root.append(more);
    const otherPickers = document.createElement('div'); otherPickers.className = 'li-row'; more.append(otherPickers);
    const chooseFolder = button(otherPickers, '选择文件夹', 'choose-folder', () => { folder.value = ''; folder.click(); });
    chooserButtons.push(chooseFolder);
    if (!supportsDirectory) unsupportedPickers.add(chooseFolder);
    const chooseFiles = button(otherPickers, '多选根目录文件', 'choose-files', () => { files.value = ''; files.click(); });
    chooserButtons.push(chooseFiles);
    if (!supportsMultiple) unsupportedPickers.add(chooseFiles);
    const folderHint = document.createElement('p'); folderHint.className = 'li-hint';
    folderHint.textContent = '手机文件管理器不一定支持目录或多选。目录未返回相对路径时会拒绝导入，不能自动压平目录；请改用 ZIP。根目录多选需同时选清单、入口和所需文件，含子目录请用 ZIP。支持 store/deflate ZIP，最多 512 项、单文件 5 MiB、合计 20 MiB。'
        + (supportsDirectory ? '' : '\n当前浏览器未提供文件夹选择，请使用完整 ZIP（不用解压）。')
        + (supportsMultiple ? '' : '\n当前浏览器未提供多文件选择，请使用 ZIP。');
    helpText.push(folderHint.textContent,
        '选择完整 ZIP 无需解压。包需包含 manifest.json、JavaScript 入口及全部依赖；仅选入口不会读取旁边文件。包仅存当前浏览器与账户，不写服务器目录；清除站点数据会删除包，请保留原始包。',
        'GitHub 检查只对比默认分支的提交，不会自动安装。请在确认前核对仓库和提交。',
        '单用户查找旧包仅适用于个人浏览器。旧库可能来自以前同名账户，仅恢复自己确认拥有且信任的包。');
    if (!supportsDirectory) text(more, '当前浏览器未提供文件夹选择，请使用完整 ZIP（不用解压）。', 'li-hint');
    if (!supportsMultiple) text(more, '当前浏览器未提供多文件选择，请使用 ZIP。', 'li-hint');
    const legacyBox = document.createElement('div'); legacyBox.dataset.localImport = 'legacy'; more.append(legacyBox);
    const checks = new Map();
    const source = document.createElement('div'); source.className = 'li-row'; more.append(source);
    const repo = document.createElement('input'); repo.type = 'text'; repo.className = 'text_pole li-repo';
    repo.dataset.localImport = 'github'; repo.placeholder = 'GitHub 公开仓库，如 owner/repo';
    repo.setAttribute('aria-label', 'GitHub 公开仓库'); source.append(repo);
    chooserButtons.push(button(source, '预览 GitHub', 'preview-github', () => {
        const input = repo.value.trim();
        if (!input) { preview = null; setMessage('请输入 GitHub 公开仓库。', true); return; }
        readSelection(value => session.previewGitHub(value), input, ' GitHub 扩展');
    }));
    const status = document.createElement('div'); status.className = 'li-status'; status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite'); status.dataset.localImport = 'status'; root.append(status);
    const previewBox = document.createElement('div'); previewBox.className = 'li-preview'; previewBox.dataset.localImport = 'preview'; root.append(previewBox);
    const list = document.createElement('div'); list.dataset.localImport = 'packages'; root.append(list);
    function setMessage(text, error = false) { if (!isLive()) return; message = text; isError = error; render(); }
    async function work(action) {
        if (busy || !isLive() || !session.ready || !session.manager) return;
        busy = true; render();
        try { await action(); }
        catch (error) { if (isLive()) setMessage(error.message, true); }
        finally { busy = false; render(); }
    }
    function readSelection(reader, selected, label) {
        void work(async () => {
            preview = null; setMessage(`正在校验${label}，尚未执行代码…`);
            const result = await reader(selected);
            if (!isLive()) return;
            preview = result;
            if (result.restoreDisabled) { setMessage('校验完成，确认后恢复为停用状态。'); return; }
            setMessage({
                track: '包内容相同，确认后仅绑定 GitHub 来源，不重新运行。',
                identical: '相同内容已安装，无需重复安装。',
                update: '校验完成。请查看包信息后确认更新。',
            }[result.action] ?? '校验完成。请查看包信息后确认安装并运行。');
        });
    }
    zip.addEventListener('change', () => {
        const file = zip.files?.[0]; if (!file) return;
        readSelection(file => session.previewZip(file), file, ' ZIP');
    });
    folder.addEventListener('change', () => {
        const selected = Array.from(folder.files ?? []); if (!selected.length) return;
        if (unsupportedPickers.has(chooseFolder)) { setMessage('当前浏览器未提供文件夹选择，请使用完整 ZIP（不用解压）。', true); return; }
        readSelection(files => session.previewDirectory(files), selected, '文件夹');
    });
    files.addEventListener('change', () => {
        const selected = Array.from(files.files ?? []); if (!selected.length) return;
        if (unsupportedPickers.has(chooseFiles)) { setMessage('当前浏览器未提供多文件选择，请使用完整 ZIP。', true); return; }
        readSelection(files => session.previewFiles(files), selected, '根目录文件');
    });
    function checkUpdates(entries) {
        void work(async () => {
            let changed = 0, failed = 0;
            setMessage('正在检查 GitHub 更新…');
            for (const { id, github } of entries) {
                try {
                    const head = await session.checkGitHub(github.repo);
                    if (!isLive()) return;
                    checks.set(id, { head });
                    if (head.sha !== github.sha) changed++;
                } catch (error) {
                    if (!isLive()) return;
                    checks.set(id, { error: error.message || '无法访问仓库' });
                    failed++;
                }
            }
            setMessage(`已检查 ${entries.length} 项，提交有变化 ${changed} 项，检查失败 ${failed} 项。`, failed > 0);
        });
    }
    function runtime(entry) {
        if (!entry.enabled) return '已停用';
        if (entry.state === 'active' && !entry.error) return '运行中';
        if (entry.errorCode === 'DEPENDENCY_MISSING') return '等待依赖';
        return entry.error || entry.state === 'failed' ? '加载失败' : '未运行';
    }
    function retryFailed(entries) {
        void work(async () => {
            const errors = [];
            for (const { id } of entries) {
                const current = session.manager.list().find(item => item.id === id);
                if (!current?.enabled || runtime(current) === '运行中') continue;
                try { await session.manager.reload(id); }
                catch (error) { errors.push(`${id}：${error.message}`); }
                if (!isLive()) return;
            }
            const remaining = session.manager.list().filter(item => item.enabled && runtime(item) !== '运行中').length;
            setMessage([`重试完成，仍有 ${remaining} 项未运行。`, ...errors].join('\n'), remaining > 0 || errors.length > 0);
        });
    }
    function reportRuntime(id, activeMessage, { pendingDependencies = false, disabledMessage = '包已保存在当前浏览器，扩展保持停用。' } = {}) {
        if (!isLive()) return;
        const entry = session.manager.list().find(item => item.id === id);
        if (!entry) { setMessage('未能确认本地包状态，请重新启用本地扩展导入后核对。', true); return; }
        if (!entry.enabled) { setMessage(disabledMessage); return; }
        if (entry.state === 'active' && !entry.error) { setMessage(activeMessage); return; }
        if (pendingDependencies) { setMessage('已安装到本机 Loom，等待依赖。包保存在当前浏览器；安装依赖后可点“重新载入”。'); return; }
        setMessage(`包已保存在当前浏览器，但扩展尚未运行（状态：${entry.state}）。${entry.error ? `\n${entry.error}` : ''}\n请检查依赖和包错误后重新载入。`, true);
    }
    function text(parent, value, className = '') { const element = document.createElement('div'); element.className = className; element.textContent = value; parent.append(element); return element; }
    function details(parent, label, key) {
        const element = document.createElement('details'); element.className = 'li-meta';
        element.dataset.importDetails = key; element.open = expanded.get(key) ?? false;
        const heading = document.createElement('summary'); heading.textContent = label; element.append(heading); parent.append(element);
        return element;
    }
    function render() {
        if (disposed) return;
        for (const element of root.querySelectorAll('[data-import-details]')) expanded.set(element.dataset.importDetails, element.open);
        const available = Boolean(session.manager) && session.ready && !session.signal.aborted;
        for (const item of chooserButtons) item.disabled = busy || !available || unsupportedPickers.has(item);
        repo.disabled = busy || !available;
        status.textContent = message + (session.manager?.warning ? `\n${session.manager.warning}` : '');
        status.classList.toggle('li-error', isError);
        root.setAttribute('aria-busy', String(busy || !session.ready));
        previewBox.replaceChildren();
        if (preview) {
            const manifest = preview.pkg.manifest;
            const title = document.createElement('h4'); title.textContent = `${manifest.name} · ${manifest.version}`; previewBox.append(title);
            text(previewBox, `ID：${manifest.id}　作者：${manifest.author ?? '未声明'}`);
            text(previewBox, `${preview.pkg.files.length} 个文件 · ${(preview.pkg.byteLength / 1024).toFixed(1)} KiB · 入口 ${manifest.entry}`);
            text(previewBox, `依赖：${manifest.dependencies.join('、') || '无'}\n声明权限：${manifest.permissions.join('、') || '无'}`, 'li-hint');
            const { github, previousGitHub } = preview;
            if (github) text(previewBox, `GitHub：${github.repo} @ ${github.sha}`, 'li-hint');
            if (previousGitHub && github && previousGitHub.repo !== github.repo) {
                text(previewBox, `确认后将更换 GitHub 来源：${previousGitHub.repo} → ${github.repo}`, 'li-error');
            } else if (previousGitHub && !github && preview.action === 'update') {
                text(previewBox, `本地更新将解绑 GitHub 来源：${previousGitHub.repo}`, 'li-error');
            }
            if (preview.plan.externalImports.length) text(previewBox, `外部模块：\n${preview.plan.externalImports.join('\n')}`, 'li-hint');
            if (preview.plan.notes?.length) text(previewBox, `包兼容提示：\n${preview.plan.notes.join('\n')}`, 'li-hint');
            const files = details(previewBox, '文件与 SHA-256 指纹', 'preview:' + preview.contentHash);
            text(files, preview.contentHash, 'li-hint');
            text(files, preview.pkg.files.map(file => file.path).join('\n'), 'li-files');
            const actions = document.createElement('div'); actions.className = 'li-row'; previewBox.append(actions);
            const label = {
                update: `更新 ${preview.previousVersion} → ${manifest.version}（保留数据）`,
                track: '仅绑定 GitHub 来源',
                identical: '相同内容已安装',
            }[preview.action] ?? (preview.restoreDisabled ? '恢复并保持停用' : '安装并运行');
            const selected = preview;
            const install = button(actions, label, 'install', () => {
                if (selected !== preview) return;
                void work(async () => {
                    const result = await session.manager.install(selected);
                    if (!isLive()) return;
                    preview = null;
                    const id = result.id ?? selected.pkg.manifest.id;
                    checks.delete(id);
                    if (selected.restoreDisabled) { setMessage('旧包已恢复，保持停用。'); return; }
                    if (result.tracked) { setMessage('已绑定 GitHub 来源，未重新安装或运行。'); return; }
                    if (result.identical) { setMessage('相同内容已安装，无需重复安装；运行状态请查看本地包列表。'); return; }
                    reportRuntime(id, selected.action === 'update' ? '已更新到本机 Loom 并运行，包保存在当前浏览器。' : '已安装到本机 Loom 并运行，包保存在当前浏览器。', {
                        pendingDependencies: result.pendingDependencies,
                        disabledMessage: '已更新到本机 Loom，扩展保持停用；包保存在当前浏览器。',
                    });
                });
            });
            install.disabled = busy || !available || preview.action === 'identical';
            const cancel = button(actions, '取消预览', 'cancel-preview', () => { preview = null; setMessage('已取消，未安装所选包。'); }); cancel.disabled = busy || !available;
        }
        list.replaceChildren();
        legacyBox.replaceChildren();
        const packages = session.manager?.list() ?? [];
        if (available && session.findLegacy) {
            button(legacyBox, '查找旧安装包', 'find-legacy', () => work(async () => {
                preview = null; legacy = [];
                const { items, failed } = await session.findLegacy();
                if (!isLive()) return;
                legacy = items;
                setMessage('找到 ' + items.length + ' 个旧包，未安装。' + (failed ? failed + ' 个库读取失败，请使用原 ZIP。' : ''), Boolean(failed));
            })).disabled = busy;
            for (const item of legacy) {
                if (packages.some(entry => entry.id === item.id)) continue;
                const label = [item.id, item.version, new Date(item.updatedAt).toLocaleString(), item.enabled ? '已启用' : '已停用'].join(' · ');
                text(legacyBox, label, 'li-hint');
                button(legacyBox, '预览旧包', 'preview-legacy', () => readSelection(session.previewLegacy, item, '旧包')).disabled = busy;
            }
        }
        if (available) {
            const running = packages.filter(entry => runtime(entry) === '运行中').length;
            const retryable = packages.filter(entry => entry.enabled && runtime(entry) !== '运行中');
            const tracked = packages.filter(entry => entry.github);
            text(list, `已安装 ${packages.length} · 运行中 ${running} · 已停用 ${packages.length - running - retryable.length} · 待重试 ${retryable.length}`).dataset.localImport = 'counts';
            const tools = document.createElement('div'); tools.className = 'li-row'; list.append(tools);
            tools.hidden = !packages.length;
            button(tools, '重试未运行项', 'retry-failed', () => retryFailed(retryable)).disabled = busy || !retryable.length;
            button(tools, '检查全部 GitHub 更新', 'check-all', () => checkUpdates(tracked)).disabled = busy || !tracked.length;
        }
        if (available && !packages.length) text(list, '尚未安装本地包。', 'li-hint');
        for (const entry of packages) {
            const item = document.createElement('div'); item.className = 'li-package'; item.dataset.packageId = entry.id; list.append(item);
            const header = document.createElement('div'); header.className = 'li-package-head'; item.append(header);
            text(header, `${entry.name} ${entry.version}`, 'li-name');
            const state = text(header, `已安装 · ${runtime(entry)}`, 'li-state' + (entry.enabled && runtime(entry) !== '运行中' ? ' li-error' : ''));
            state.setAttribute('aria-label', `安装状态：已安装，运行状态：${runtime(entry)}`);
            if (entry.error) text(item, entry.error, 'li-error');
            const metadata = details(item, '包详情', 'package:' + entry.id);
            text(metadata, `${entry.id} · ${entry.fileCount} 个文件`, 'li-hint');
            const actions = document.createElement('div'); actions.className = 'li-row'; item.append(actions);
            if (entry.github) {
                const { repo, sha } = entry.github;
                text(metadata, `GitHub：${repo} @ ${sha}`, 'li-hint');
                button(actions, '检查更新', 'check-update', () => checkUpdates([entry])).disabled = busy || !available;
                const check = checks.get(entry.id);
                if (check?.error) text(item, `检查失败：${check.error}`, 'li-error');
                else if (check?.head.sha === sha) text(item, '已是最新提交。');
                else if (check) {
                    text(item, `提交有变化：${check.head.sha}`);
                    button(actions, '预览更新', 'preview-update', () => {
                        readSelection(head => session.previewGitHub(head, entry.id), check.head, ' GitHub 更新');
                    }).disabled = busy || !available;
                }
            }
            const toggle = button(actions, entry.enabled ? '停用' : '启用', 'toggle', () => {
                void work(async () => {
                    await session.manager.setEnabled(entry.id, !entry.enabled);
                    reportRuntime(entry.id, '已启用并运行。', { disabledMessage: '已停用，包、数据和授权已保留。' });
                });
            });
            const reload = button(actions, entry.enabled && runtime(entry) !== '运行中' ? '重试（重新载入）' : '重新载入', 'reload', () => {
                void work(async () => { await session.manager.reload(entry.id); reportRuntime(entry.id, '已从本地保存的包重新载入并运行。'); });
            });
            const remove = button(actions, '移除（含数据）', 'remove', () => { void work(async () => { await session.manager.remove(entry.id); checks.delete(entry.id); preview = null; setMessage('包、扩展数据和授权已移除。'); }); });
            toggle.disabled = remove.disabled = busy || !available;
            reload.disabled = busy || !available || !entry.enabled;
        }
    }
    session.render = render;
    session.setMessage = setMessage;
    session.disposePanel = () => {
        if (disposed) return;
        preview = null;
        for (const item of root.querySelectorAll('button')) item.disabled = true;
        help.destroy();
        disposed = true; session.render = () => {}; session.setMessage = () => {};
    };
    render();
    return root;
}
