/** Internal native help overlay. No HTML from packages is interpreted. */
export function createHelpDialog({ title = '使用说明' } = {}) {
    const element = document.createElement('dialog');
    element.className = 'loom_help_dialog';
    element.setAttribute('aria-label', title);
    const heading = document.createElement('h3'); heading.textContent = title;
    const content = document.createElement('div'); content.className = 'loom_help_content';
    const close = document.createElement('button'); close.type = 'button'; close.className = 'menu_button'; close.textContent = '关闭说明';
    element.append(heading, content, close);
    let opener = null;
    function dismiss() { if (element.open) element.close(); }
    close.addEventListener('click', dismiss);
    element.addEventListener('click', event => {
        if (event.target === element || event.target === content) dismiss();
    });
    element.addEventListener('close', () => { if (opener?.isConnected) opener.focus(); });
    return {
        element,
        open(paragraphs, source) {
            opener = source;
            content.replaceChildren();
            for (const text of paragraphs) { const p = document.createElement('p'); p.textContent = text; content.append(p); }
            if (!element.open) element.showModal();
            close.focus();
        },
        destroy() { dismiss(); element.remove(); opener = null; },
    };
}
