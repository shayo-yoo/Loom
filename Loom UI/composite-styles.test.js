import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createCompositeStyle, prepareCompositeCss } from './composite-styles.js';
import { installDomFixture } from './dom-fixture.js';

let dom;
beforeEach(() => { dom = installDomFixture(); });
afterEach(() => { dom.uninstall(); });

// These tests cover validation and DOM resource lifetime, not the CSS cascade.
// Actual @scope/nesting/cascade behavior is exercised in the browser harness.
test('empty CSS works without CSSOM while unsupported runtimes reject non-empty CSS explicitly', () => {
    assert.deepEqual(prepareCompositeCss('  '), { source: '  ', cssText: '' });
    assert.throws(() => prepareCompositeCss(null), /css must be a string/);
    assert.throws(() => prepareCompositeCss('.loom-text { color: red; }'), /requires browser support/);
});

test('global and escaped at-rules are refused before CSSOM can silently discard them', () => {
    for (const css of [
        '@import "https://example.invalid/x.css";',
        '@font-face { font-family: x; src: url(x.woff); }',
        '@keyframes pulse { to { opacity: 0; } }',
        '@property --custom { syntax: "<color>"; inherits: false; initial-value: red; }',
        '@layer outer { .x { color: red; } }',
        '@scope (.outside) { .x { color: red; } }',
        '@' + String.fromCharCode(92) + '69mport "x.css";',
    ]) {
        assert.throws(() => prepareCompositeCss(css), /Unsupported composite CSS at-rule/, css);
    }
    assert.throws(() => prepareCompositeCss('/* unfinished'), /unterminated comment/);
    assert.throws(() => prepareCompositeCss('/* @import "ignored"; */ .x { content: "@font-face"; }'), /requires browser support/);
});

test('URL data, quoted escapes and comments do not become at-rules', () => {
    const slash = String.fromCharCode(92);
    for (const css of [
        '.x { background: url(/assets/icon@2x.png); }',
        '.x { background: URL( /assets/@font-face.png ); }',
        '.x { background: url("/assets/icon@2x.png"); }',
        ".x { background: url('/assets/icon@2x.png'); }",
        '.x { background: url("/assets/a' + slash + '"@2x.png"); }',
        '.x { background: url(/assets/a' + slash + ')@2x.png); }',
        '.x { background: url(/assets/a' + slash + '@2x.png); }',
        '/* @import url(/ignored@2x.png) */ .x { background: url(/assets/icon@2x.png); }',
        '.x { background: url(/*@import); } /* comment with ) and @font-face */',
    ]) {
        assert.throws(() => prepareCompositeCss(css), /requires browser support/, css);
    }
});

test('URL scanning never hides global or escaped at-rules following the URL', () => {
    const slash = String.fromCharCode(92);
    for (const css of [
        '.x { background: url(/assets/icon@2x.png); } @import "x.css";',
        '.x { background: url("/assets/icon@2x.png"); } @font-face { font-family: x; }',
        '.x { background: url(/assets/a' + slash + ')@2x.png); } @import "x.css";',
        '.x { background: url(/assets/@import.png); } /* ignored */ @' + slash + '69mport "x.css";',
        '.x { background: url(/*@import); } @import "x.css";',
    ]) {
        assert.throws(() => prepareCompositeCss(css), /Unsupported composite CSS at-rule/, css);
    }
});

test('CSSOM nested declarations are accepted without allowing arbitrary type-zero rules', () => {
    const names = ['CSSStyleSheet', 'CSSScopeRule', 'CSSNestedDeclarations'];
    const prior = names.map(name => Object.getOwnPropertyDescriptor(globalThis, name));
    class ScopeRule {}
    class NestedDeclarations { type = 0; cssText = 'color: blue;'; }
    const declaration = new NestedDeclarations();
    let children = [declaration];
    class StyleSheet {
        replaceSync(source) {
            this.cssRules = source.startsWith('@scope') ? [new ScopeRule()]
                : [{ type: 1, cssText: '.x { & .y { color: red; } color: blue; }', cssRules: children }];
        }
    }
    try {
        Object.assign(globalThis, { CSSStyleSheet: StyleSheet, CSSScopeRule: ScopeRule, CSSNestedDeclarations: NestedDeclarations });
        assert.match(prepareCompositeCss('.x { & .y { color: red; } color: blue; }').cssText, /color: blue/);
        children = [{ type: 0, cssText: 'unknown rule' }];
        assert.throws(() => prepareCompositeCss('.x {}'), /Unsupported composite CSS rule: unknown rule/);
        children = [declaration];
        delete globalThis.CSSNestedDeclarations;
        assert.throws(() => prepareCompositeCss('.x {}'), /Unsupported composite CSS rule: color: blue/);
    } finally {
        names.forEach((name, index) => {
            if (prior[index]) Object.defineProperty(globalThis, name, prior[index]);
            else delete globalThis[name];
        });
    }
});

test('each instance owns a unique style resource and nested boundary marker', () => {
    const first = document.createElement('div');
    const second = document.createElement('div');
    const empty = document.createElement('div');
    document.body.append(first, second, empty);
    const prepared = { cssText: '.loom-text { color: red; }' };
    const firstStyle = createCompositeStyle(first, prepared);
    const secondStyle = createCompositeStyle(second, prepared);
    const emptyStyle = createCompositeStyle(empty, { cssText: '' });
    assert.notEqual(first.dataset.loomScope, second.dataset.loomScope);
    assert.notEqual(first.dataset.loomScope, empty.dataset.loomScope);
    assert.ok(empty.hasAttribute('data-loom-scope'));
    let styles = document.documentElement.querySelectorAll('style[data-loom-composite-style]');
    assert.equal(styles.length, 2);
    assert.ok(styles[0].textContent.includes('to ([data-loom-scope])'));
    assert.ok(styles[0].textContent.includes(first.dataset.loomScope));
    firstStyle.update({ cssText: '.loom-text { color: blue; }' });
    styles = document.documentElement.querySelectorAll('style[data-loom-composite-style]');
    assert.equal(styles.length, 2, 'updates reuse their existing style node');
    assert.match(styles[0].textContent, /color: blue/);
    assert.match(styles[1].textContent, /color: red/);
    firstStyle.update({ cssText: '' });
    assert.equal(document.documentElement.querySelectorAll('style[data-loom-composite-style]').length, 1);
    assert.ok(first.hasAttribute('data-loom-scope'), 'clearing CSS still stops ancestor scopes');
    firstStyle.destroy();
    firstStyle.destroy();
    assert.equal(first.hasAttribute('data-loom-scope'), false);
    assert.throws(() => firstStyle.update(prepared), /has been destroyed/);
    secondStyle.destroy();
    emptyStyle.destroy();
    assert.equal(document.documentElement.querySelectorAll('style[data-loom-composite-style]').length, 0);
});

test('failed style insertion removes partially prepared resources and the scope marker', () => {
    const element = document.createElement('div');
    const priorAppend = document.documentElement.append;
    document.documentElement.append = () => { throw new Error('intentional style insertion failure'); };
    try {
        assert.throws(() => createCompositeStyle(element, { cssText: '.x { color: red; }' }), /intentional style insertion failure/);
        assert.equal(element.hasAttribute('data-loom-scope'), false);
        assert.equal(document.documentElement.querySelectorAll('style').length, 0);
    } finally {
        document.documentElement.append = priorAppend;
    }
});
