/** Scoped opaque surfaces; mobile panes share the whole available viewport. */
export const managerStyles = `
#loom_wbm_panel {
    position: fixed; top: calc(var(--wbm-vv-top, 0px) + 56px); right: 12px;
    width: min(960px, calc(100vw - 24px));
    height: calc(var(--wbm-vv-height, 100dvh) - 80px); max-height: calc(var(--wbm-vv-height, 100dvh) - 80px);
    z-index: 30001; display: flex; flex-direction: column; padding: 12px; gap: 10px;
    border: 1px solid var(--SmartThemeBorderColor, #777); border-radius: 12px;
    background: #202024; color: #f2f2f5; color-scheme: dark;
    box-shadow: 0 4px 24px #0007; box-sizing: border-box; overflow: hidden;
}
#loom_wbm_panel[hidden], #loom_wbm_panel [hidden] { display: none !important; }
#loom_wbm_panel * { box-sizing: border-box; min-width: 0; }
#loom_wbm_panel button, #loom_wbm_panel input, #loom_wbm_panel select, #loom_wbm_panel textarea {
    font: inherit; color: #f2f2f5; background: #2a2a30;
    border: 1px solid var(--SmartThemeBorderColor, #777); border-radius: 6px; padding: 8px;
}
#loom_wbm_panel button { cursor: pointer; }
#loom_wbm_panel button:disabled { opacity: .5; cursor: default; }
#loom_wbm_panel label { display: flex; flex-direction: column; gap: 4px; font-size: 13px; }
#loom_wbm_panel header, .loom-wbm-nav { display: flex; align-items: center; gap: 8px; flex-shrink: 0; }
#loom_wbm_panel header strong, .loom-wbm-nav strong { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.loom-wbm-layout { display: grid; grid-template-columns: minmax(245px,1.1fr) minmax(220px,1fr) minmax(270px,1.2fr); gap: 12px; flex: 1; min-height: 0; }
.loom-wbm-column { display: flex; flex-direction: column; gap: 8px; min-height: 0; }
.loom-wbm-filters { display: flex; flex-direction: column; gap: 8px; }
.loom-wbm-scroll { overflow: auto; min-height: 0; flex: 1; overscroll-behavior: contain; }
.loom-wbm-books button { display: block; width: 100%; text-align: left; margin-bottom: 4px; overflow-wrap: anywhere; }
#loom_wbm_panel .wbm-group-box { display: flex; flex-direction: column; gap: 7px; padding: 8px; border: 1px solid var(--SmartThemeBorderColor, #777); border-radius: 8px; flex: 0 1 52%; min-height: 0; overflow: auto; overscroll-behavior: contain; }
#loom_wbm_panel .wbm-group-box > * { flex-shrink: 0; }
#loom_wbm_panel .wbm-group-box textarea { min-height: 64px; max-height: 96px; resize: vertical; flex: none; }
#loom_wbm_panel .wbm-group-box > strong { font-size: 14px; }
#loom_wbm_panel .wbm-group-actions { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 5px; }
#loom_wbm_panel .wbm-group-actions button { width: 100%; text-align: center; margin: 0; padding: 6px 4px; font-size: 12px; }
#loom_wbm_panel .wbm-group-hint, #loom_wbm_panel .wbm-group-status { line-height: 1.4; overflow-wrap: anywhere; }
#loom_wbm_panel .wbm-missing-row { display: flex; align-items: center; justify-content: space-between; gap: 5px; }
#loom_wbm_panel .wbm-missing-row button { width: auto; flex-shrink: 0; }
#loom_wbm_panel .wbm-book-row { display: grid; grid-template-columns: minmax(0,1fr) auto auto; align-items: center; gap: 5px; padding: 3px 0; border-bottom: 1px solid var(--SmartThemeBorderColor,#555); }
#loom_wbm_panel .wbm-book-row > label { display: flex; flex-direction: row; align-items: center; gap: 7px; min-height: 44px; overflow-wrap: anywhere; }
#loom_wbm_panel .wbm-book-row > label span { flex: 1; overflow-wrap: anywhere; }
#loom_wbm_panel .wbm-book-row > label input { width: 22px; height: 22px; min-height: 22px; flex: none; padding: 0; }
#loom_wbm_panel .wbm-book-row > button { width: auto; margin: 0; font-size: 12px; }
#loom_wbm_panel .loom-wbm-entry-row { display: grid; grid-template-columns: minmax(0, 1fr) 44px; align-items: center; min-height: 58px; border-bottom: 1px solid var(--SmartThemeBorderColor, #555); }
#loom_wbm_panel .loom-wbm-entry { height: 56px; min-height: 56px; max-height: 56px; margin: 0; width: 100%; display: block; text-align: left; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
#loom_wbm_panel .loom-wbm-entry-toggle { display: grid; place-items: center; min-height: 44px; min-width: 44px; cursor: pointer; }
#loom_wbm_panel .loom-wbm-entry-toggle input { width: 22px; height: 22px; margin: 0; padding: 0; cursor: pointer; }
.loom-wbm-entry small { display: block; opacity: .75; }
.loom-wbm-selected { outline: 2px solid var(--SmartThemeQuoteColor,#8af); outline-offset: -2px; }
#loom_wbm_panel textarea { width: 100%; resize: vertical; min-height: 100px; flex: 1; }
#loom_wbm_panel .loom-wbm-editor { overflow: auto; overscroll-behavior: contain; padding: 2px 4px 8px 2px; }
#loom_wbm_panel .loom-wbm-editor > * { flex-shrink: 0; }
#loom_wbm_panel .loom-wbm-editor label:has(textarea) { flex: none; }
#loom_wbm_panel .loom-wbm-editor textarea { flex: none; min-height: 80px; }
#loom_wbm_panel .loom-wbm-editor textarea[data-field=content] { min-height: 180px; }
#loom_wbm_panel .loom-wbm-settings { border: 1px solid #666; border-radius: 6px; }
#loom_wbm_panel .loom-wbm-settings summary { padding: 10px; cursor: pointer; }
#loom_wbm_panel .loom-wbm-settings > div { display: flex; flex-direction: column; gap: 12px; padding: 0 10px 12px; }
#loom_wbm_panel .loom-wbm-settings small { line-height: 1.5; overflow-wrap: anywhere; }
#loom_wbm_panel .loom-wbm-field-error { color: #ffb4b4; }
#loom_wbm_panel .loom-wbm-field-error:empty { display: none; }
#loom_wbm_panel [aria-invalid=true] { border-color: #ffb4b4; }
#loom_wbm_panel footer { font-size: 13px; overflow-wrap: anywhere; max-height: 3em; overflow: auto; flex-shrink: 0; }
#loom_wbm_panel .loom-wbm-check { flex-direction: row; align-items: center; }
.loom-wbm-help { font-size: 13px; flex-shrink: 0; max-height: 25%; overflow: auto; }
.loom-wbm-help summary { cursor: pointer; }
@media (max-width: 650px) {
    #loom_wbm_panel { top: calc(var(--wbm-vv-top, 0px) + 8px); right: 8px; width: calc(100vw - 16px); height: calc(var(--wbm-vv-height, 100dvh) - 16px); max-height: calc(var(--wbm-vv-height, 100dvh) - 16px); padding: 8px; gap: 6px; }
    .loom-wbm-layout { display: flex; flex-direction: column; gap: 0; }
    .loom-wbm-column { width: 100%; flex: 1; overflow: auto; overscroll-behavior: contain; }
    .loom-wbm-column > * { flex-shrink: 0; }
    .loom-wbm-column > .loom-wbm-scroll { min-height: 116px; flex: 1 0 116px; }
    .loom-wbm-filters { flex-direction: row; gap: 6px; }
    .loom-wbm-filters select { width: 50%; }
    #loom_wbm_panel[data-compact=true] .loom-wbm-help { display: none; }
    #loom_wbm_panel button, #loom_wbm_panel input, #loom_wbm_panel select, #loom_wbm_panel summary { min-height: 44px; margin: 0; }
    #loom_wbm_panel input, #loom_wbm_panel textarea, #loom_wbm_panel select { font-size: 16px; }
    #loom_wbm_panel .loom-wbm-check { min-height: 44px; }
    #loom_wbm_panel .wbm-group-actions button, #loom_wbm_panel .wbm-book-row > button { min-height: 44px; font-size: 14px; }
    #loom_wbm_panel .wbm-book-row > label { min-height: 44px; }
    #loom_wbm_panel input[type=checkbox] { width: 24px; min-height: 24px; height: 24px; }
    #loom_wbm_panel .loom-wbm-editor { overflow: auto; overscroll-behavior: contain; }
    #loom_wbm_panel textarea { min-height: 120px; resize: vertical; }
    #loom_wbm_panel .loom-wbm-editor label:has(textarea) { flex: none; }
    #loom_wbm_panel .loom-wbm-editor > * { flex-shrink: 0; }
    .loom-wbm-help summary { display: flex; align-items: center; }
}
`;
