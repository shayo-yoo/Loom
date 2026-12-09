/** Component CSS scopes the cascade; it does not isolate trusted JavaScript. */
let scopeCounter = 0;
const SCOPE_ATTRIBUTE = 'data-loom-scope';

/**
 * replaceSync silently discards @import. Scan at-keywords outside comments and
 * strings and URL tokens first, conservatively rejecting escaped/unsupported at-rule names.
 * CSSOM, rather than this scan, parses and normalizes every applied rule.
 */
function checkAtRules(source) {
    let quote = null;
    for (let index = 0; index < source.length; index += 1) {
        const character = source[index];
        if (quote) {
            if (character === '\\') index += 1;
            else if (character === quote) quote = null;
        } else if (character === '"' || character === "'") {
            quote = character;
        } else if (character === '/' && source[index + 1] === '*') {
            const end = source.indexOf('*/', index + 2);
            if (end === -1) throw new TypeError('Composite CSS has an unterminated comment.');
            index = end + 1;
        } else if (character === '\\') {
            index += 1;
        } else if (source.slice(index, index + 4).toLowerCase() === 'url('
            && (index === 0 || !/[a-z0-9_\\\-\u0080-\uFFFF]/i.test(source[index - 1]))) {
            let cursor = index + 4;
            while (/[\t\n\f\r ]/.test(source[cursor] ?? '') && cursor < source.length) cursor += 1;
            if (source[cursor] === '"' || source[cursor] === "'") continue;
            // An unquoted URL (including a CSS bad-url token) ends at the first
            // unescaped ')'. Its @ characters are data, not at-keywords. Leave
            // the next character to the outer scan so later @import is still rejected.
            for (; cursor < source.length; cursor += 1) {
                if (source[cursor] === '\\') cursor += 1;
                else if (source[cursor] === ')') break;
            }
            index = cursor;
        } else if (character === '@') {
            const match = /^@([a-z-]+)(?![a-z0-9_\\-])/i.exec(source.slice(index));
            const name = match?.[1].toLowerCase();
            if (!['media', 'supports'].includes(name)) {
                throw new TypeError('Unsupported composite CSS at-rule: ' + (match?.[0] ?? '@escaped-or-invalid'));
            }
            index += match[0].length - 1;
        }
    }
}

function assertAllowedRules(rules) {
    for (const rule of rules) {
        // CSSNestedDeclarations has type 0; only accept the browser's actual
        // declaration rule, never an arbitrary future/global rule with that type.
        const nestedDeclarations = typeof globalThis.CSSNestedDeclarations === 'function'
            && rule instanceof globalThis.CSSNestedDeclarations;
        if (![1, 4, 12].includes(rule.type) && !nestedDeclarations) {
            throw new TypeError('Unsupported composite CSS rule: ' + rule.cssText);
        }
        if (rule.cssRules) assertAllowedRules(rule.cssRules);
    }
}

export function prepareCompositeCss(source = '') {
    if (typeof source !== 'string') throw new TypeError('Composite css must be a string.');
    if (source.trim() === '') return { source, cssText: '' };
    checkAtRules(source);
    if (typeof globalThis.CSSStyleSheet !== 'function' || typeof globalThis.CSSScopeRule !== 'function'
        || typeof globalThis.CSSStyleSheet.prototype.replaceSync !== 'function') {
        throw new Error('Composite CSS requires browser support for CSSStyleSheet.replaceSync and @scope (CSSScopeRule).');
    }
    const probe = new CSSStyleSheet();
    probe.replaceSync('@scope ([data-loom-scope]) {}');
    if (probe.cssRules.length !== 1 || !(probe.cssRules[0] instanceof CSSScopeRule)) {
        throw new Error('Composite CSS requires browser support for @scope (CSSScopeRule).');
    }
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(source);
    assertAllowedRules(sheet.cssRules);
    return { source, cssText: [...sheet.cssRules].map(rule => rule.cssText).join('\n') };
}

/** The marker exists even without CSS, so ancestor scopes stop at nested composites. */
export function createCompositeStyle(element, prepared) {
    const token = 'loom-composite-scope-' + (++scopeCounter);
    element.setAttribute(SCOPE_ATTRIBUTE, token);
    let style = null;
    let disposed = false;
    const api = {
        update(next) {
            if (disposed) throw new Error('Composite style has been destroyed.');
            if (!next.cssText) {
                style?.remove();
                style = null;
                return;
            }
            const text = '@scope ([' + SCOPE_ATTRIBUTE + '="' + token + '"]) to ([' + SCOPE_ATTRIBUTE + ']) {\n'
                + next.cssText + '\n}';
            if (style) {
                style.textContent = text;
            } else {
                const node = element.ownerDocument.createElement('style');
                node.dataset.loomCompositeStyle = token;
                node.textContent = text;
                try {
                    (element.ownerDocument.head ?? element.ownerDocument.documentElement).append(node);
                    style = node;
                } catch (error) {
                    node.remove();
                    throw error;
                }
            }
        },
        destroy() {
            if (disposed) return;
            disposed = true;
            style?.remove();
            style = null;
            element.removeAttribute(SCOPE_ATTRIBUTE);
        },
    };
    try {
        api.update(prepared);
    } catch (error) {
        api.destroy();
        throw error;
    }
    return api;
}
