/** The importer owns this native component; no file-picker logic lives in Loom UI. */
export function createImporterPanel(session) {
    const root = document.createElement('details');
    root.className = 'loom-local-importer';
    root.open = true;
    const summary = document.createElement('summary'); summary.textContent = '本地扩展导入'; root.append(summary);
    const style = document.createElement('style');
    style.textContent = `.loom-local-importer{margin:12px 0;padding:12px;border:1px solid var(--SmartThemeBorderColor,#555);border-radius:8px;overflow-wrap:anywhere}.loom-local-importer summary{font-weight:bold;cursor:pointer}.loom-local-importer .li-row{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-top:8px}.loom-local-importer button{min-height:44px;padding:6px 12px;cursor:pointer}.loom-local-importer button:disabled{opacity:.55;cursor:default}.loom-local-importer .li-hint{font-size:.85em;opacity:.8;white-space:pre-wrap;margin:8px 0}.loom-local-importer .li-status{white-space:pre-wrap;margin:8px 0}.loom-local-importer .li-error{color:var(--warning-color,#f99)}.loom-local-importer .li-preview,.loom-local-importer .li-package{border-top:1px solid var(--SmartThemeBorderColor,#555);padding-top:8px;margin-top:8px}.loom-local-importer .li-files{max-height:120px;overflow:auto;white-space:pre-wrap;font-size:.8em}.loom-local-importer h4{margin:4px 0}`;
    root.append(style);
    const hint = document.createElement('p'); hint.className = 'li-hint';
    hint.textContent = '推荐直接选择完整 ZIP，不用解压。支持的设备也可选择文件夹；只有根目录文件的小包可多选文件。包需要 manifest.json、JavaScript 入口及全部依赖文件，仅选入口不会自动读取旁边文件。\n选择后先预览，点击“安装并运行”或更新按钮确认后才执行代码，请只安装你信任的扩展。包保存在当前浏览器、当前地址和酒馆账户中，并不写入服务端目录；不跨浏览器同步，清除站点数据会删除包，请保留原始包。'; root.append(hint);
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
    let message = '正在准备账户存储…';
    let isError = false;
    let disposed = false;
    const isLive = () => !disposed && !session.signal.aborted;
    function button(parent, text, action, handler) {
        const element = document.createElement('button'); element.type = 'button'; element.className = 'menu_button'; element.textContent = text; element.dataset.action = action;
        element.addEventListener('click', () => { if (isLive() && !element.disabled) handler(); }); parent.append(element); return element;
    }
    chooserButtons.push(button(pickers, '选择 ZIP（推荐）', 'choose-zip', () => { zip.value = ''; zip.click(); }));
    const chooseFolder = button(pickers, '选择文件夹', 'choose-folder', () => { folder.value = ''; folder.click(); });
    chooserButtons.push(chooseFolder);
    if (!supportsDirectory) unsupportedPickers.add(chooseFolder);
    const chooseFiles = button(pickers, '多选根目录文件', 'choose-files', () => { files.value = ''; files.click(); });
    chooserButtons.push(chooseFiles);
    if (!supportsMultiple) unsupportedPickers.add(chooseFiles);
    const folderHint = document.createElement('p'); folderHint.className = 'li-hint';
    folderHint.textContent = '手机文件管理器不一定支持目录或多选。目录未返回相对路径时会拒绝导入，不能自动压平目录；请改用 ZIP。根目录多选需同时选清单、入口和所需文件，含子目录请用 ZIP。支持 store/deflate ZIP，最多 512 项、单文件 5 MiB、合计 20 MiB。'
        + (supportsDirectory ? '' : '\n当前浏览器未提供文件夹选择，请使用完整 ZIP（不用解压）。')
        + (supportsMultiple ? '' : '\n当前浏览器未提供多文件选择，请使用 ZIP。'); root.append(folderHint);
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
            preview = result; setMessage('校验完成。请查看包信息后确认安装并运行。');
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
    function render() {
        if (disposed) return;
        const available = Boolean(session.manager) && session.ready && !session.signal.aborted;
        for (const item of chooserButtons) item.disabled = busy || !available || unsupportedPickers.has(item);
        status.textContent = message + (session.manager?.warning ? `\n${session.manager.warning}` : '');
        status.classList.toggle('li-error', isError);
        root.setAttribute('aria-busy', String(busy || !session.ready));
        previewBox.replaceChildren();
        if (preview) {
            const manifest = preview.pkg.manifest;
            const title = document.createElement('h4'); title.textContent = `${manifest.name} · ${manifest.version}`; previewBox.append(title);
            text(previewBox, `ID：${manifest.id}　作者：${manifest.author ?? '未声明'}`);
            text(previewBox, `${preview.pkg.files.length} 个文件 · ${(preview.pkg.byteLength / 1024).toFixed(1)} KiB · 入口 ${manifest.entry}`);
            text(previewBox, `依赖：${manifest.dependencies.join('、') || '无'}\n声明权限：${manifest.permissions.join('、') || '无'}\n${preview.contentHash}`, 'li-hint');
            if (preview.plan.externalImports.length) text(previewBox, `外部模块：\n${preview.plan.externalImports.join('\n')}`, 'li-hint');
            if (preview.plan.notes?.length) text(previewBox, `包兼容提示：\n${preview.plan.notes.join('\n')}`, 'li-hint');
            text(previewBox, preview.pkg.files.map(file => file.path).join('\n'), 'li-files');
            const actions = document.createElement('div'); actions.className = 'li-row'; previewBox.append(actions);
            const label = preview.action === 'update' ? `更新 ${preview.previousVersion} → ${manifest.version}（保留数据）` : preview.action === 'identical' ? '相同内容已安装' : '安装并运行';
            const install = button(actions, label, 'install', () => {
                const selected = preview;
                if (!selected) return;
                void work(async () => {
                    const result = await session.manager.install(selected);
                    if (!isLive()) return;
                    preview = null;
                    const id = result.id ?? selected.pkg.manifest.id;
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
        const packages = session.manager?.list() ?? [];
        if (available && !packages.length) text(list, '尚未安装本地包。', 'li-hint');
        for (const entry of packages) {
            const item = document.createElement('div'); item.className = 'li-package'; item.dataset.packageId = entry.id; list.append(item);
            text(item, `${entry.name} ${entry.version} · ${entry.enabled ? entry.state : '已停用'}`);
            text(item, `${entry.id} · ${entry.fileCount} 个文件`, 'li-hint');
            if (entry.error) text(item, entry.error, 'li-error');
            const actions = document.createElement('div'); actions.className = 'li-row'; item.append(actions);
            const toggle = button(actions, entry.enabled ? '停用' : '启用', 'toggle', () => {
                void work(async () => {
                    await session.manager.setEnabled(entry.id, !entry.enabled);
                    reportRuntime(entry.id, '已启用并运行。', { disabledMessage: '已停用，包、数据和授权已保留。' });
                });
            });
            const reload = button(actions, '重新载入', 'reload', () => {
                void work(async () => { await session.manager.reload(entry.id); reportRuntime(entry.id, '已从本地保存的包重新载入并运行。'); });
            });
            const remove = button(actions, '移除（含数据）', 'remove', () => { void work(async () => { await session.manager.remove(entry.id); preview = null; setMessage('包、扩展数据和授权已移除。'); }); });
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
        disposed = true; session.render = () => {}; session.setMessage = () => {};
    };
    render();
    return root;
}
